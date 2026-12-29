use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

pub const HISTORY_FILE: &str = "history.json";
pub const HISTORY_VERSION: u32 = 1;
pub const MAX_HISTORY_ENTRIES: usize = 100;
pub const MAX_ANSWER_CHARS: usize = 200_000;
/// Conversation context limits for "Continue conversation" follow-ups.
pub const MAX_CONTEXT_TURNS: usize = 8;
pub const MAX_CONTEXT_CHARS: usize = 24_000;
pub const MAX_CONTEXT_QUERY_CHARS: usize = 4_000;
const MAX_ID_CHARS: usize = 80;
const MAX_MODEL_CHARS: usize = 200;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub id: String,
    /// Previous answer in the same continued conversation, if any.
    #[serde(default)]
    pub parent_id: Option<String>,
    pub query: String,
    pub answer: String,
    /// Model that generated this answer (added in v0.7.0; absent on older entries).
    #[serde(default)]
    pub model: Option<String>,
    pub created_at: u64,
    #[serde(default)]
    pub updated_at: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct HistoryFile {
    version: u32,
    entries: Vec<HistoryEntry>,
}

impl Default for HistoryFile {
    fn default() -> Self {
        Self {
            version: HISTORY_VERSION,
            entries: Vec::new(),
        }
    }
}

/// Local, newest-first history of completed query/answer pairs.
///
/// The store lives in memory while Wiri runs and is mirrored to `history.json` in the app data
/// directory after every change. `path: None` is an in-memory store used by tests.
#[derive(Debug)]
pub struct HistoryStore {
    path: Option<PathBuf>,
    entries: Vec<HistoryEntry>,
}

impl HistoryStore {
    pub fn in_memory() -> Self {
        Self {
            path: None,
            entries: Vec::new(),
        }
    }

    pub fn load(app: &AppHandle) -> Self {
        let path = match app.path().app_data_dir() {
            Ok(dir) => dir.join(HISTORY_FILE),
            Err(err) => {
                eprintln!("[wiri] Couldn't locate Wiri's history folder: {err}");
                return Self::in_memory();
            }
        };
        Self::load_from_path(path)
    }

    fn load_from_path(path: PathBuf) -> Self {
        let text = match fs::read_to_string(&path) {
            Ok(text) => text,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                return Self {
                    path: Some(path),
                    entries: Vec::new(),
                };
            }
            Err(err) => {
                eprintln!("[wiri] Couldn't read history at {}: {err}", path.display());
                return Self {
                    path: Some(path),
                    entries: Vec::new(),
                };
            }
        };

        match serde_json::from_str::<HistoryFile>(&text) {
            Ok(file) => {
                let entries = file
                    .entries
                    .into_iter()
                    .filter(valid_entry)
                    .take(MAX_HISTORY_ENTRIES)
                    .collect();
                Self {
                    path: Some(path),
                    entries,
                }
            }
            Err(err) => {
                eprintln!(
                    "[wiri] History at {} is invalid ({err}); starting with empty history.",
                    path.display()
                );
                Self {
                    path: Some(path),
                    entries: Vec::new(),
                }
            }
        }
    }

    pub fn entries(&self) -> Vec<HistoryEntry> {
        self.entries.clone()
    }

    pub fn get(&self, id: &str) -> Option<HistoryEntry> {
        self.entries.iter().find(|entry| entry.id == id).cloned()
    }

    pub fn latest(&self) -> Option<HistoryEntry> {
        self.entries.first().cloned()
    }

    /// Saves a completed answer at the top of history, replacing any entry with the same id.
    /// `parent_id` links a follow-up to the answer it continues; unknown/invalid parents are
    /// ignored so a conversation simply starts fresh instead of creating a dangling link.
    pub fn record(
        &mut self,
        id: &str,
        query: &str,
        answer: &str,
        parent_id: Option<&str>,
        model: Option<&str>,
    ) -> Result<(), String> {
        validate_id(id)?;
        let query = query.trim();
        let answer = answer.trim();
        if query.is_empty() {
            return Err("Can't save a history entry without a question.".into());
        }
        if answer.is_empty() {
            return Err("Can't save a history entry without an answer.".into());
        }
        validate_answer_length(answer)?;

        let parent_id = parent_id
            .filter(|parent| {
                validate_id(parent).is_ok()
                    && parent != &id
                    && self.entries.iter().any(|entry| entry.id == *parent)
            })
            .map(str::to_owned);
        let model = model
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(|value| truncate_chars(value, MAX_MODEL_CHARS));

        self.entries.retain(|entry| entry.id != id);
        self.entries.insert(
            0,
            HistoryEntry {
                id: id.to_string(),
                parent_id,
                query: query.to_string(),
                answer: answer.to_string(),
                model,
                created_at: now_ms(),
                updated_at: None,
            },
        );
        self.entries.truncate(MAX_HISTORY_ENTRIES);
        self.persist()
    }

    /// Returns the conversation turns leading up to `parent_id` (oldest first), bounded by both
    /// turn count and a total character budget so follow-up prompts stay a reasonable size.
    pub fn conversation_context(&self, parent_id: Option<&str>) -> Vec<(String, String)> {
        let Some(mut cursor) = parent_id.map(str::to_owned) else {
            return Vec::new();
        };
        let mut chain: Vec<&HistoryEntry> = Vec::new();
        let mut visited: HashSet<String> = HashSet::new();
        while chain.len() < MAX_CONTEXT_TURNS && visited.insert(cursor.clone()) {
            let Some(entry) = self.entries.iter().find(|entry| entry.id == cursor) else {
                break;
            };
            chain.push(entry);
            match &entry.parent_id {
                Some(parent) => cursor = parent.clone(),
                None => break,
            }
        }

        // `chain` is newest -> oldest. Spend the character budget on the newest turns first,
        // truncating a long answer if needed, then reverse into chronological order.
        let mut budget = MAX_CONTEXT_CHARS;
        let mut selected: Vec<(String, String)> = Vec::new();
        for entry in chain {
            if budget < 64 {
                break;
            }
            let query = truncate_chars(entry.query.trim(), MAX_CONTEXT_QUERY_CHARS.min(budget));
            if query.is_empty() {
                continue;
            }
            budget = budget.saturating_sub(query.chars().count());
            if budget < 32 {
                break;
            }
            let answer = truncate_chars(entry.answer.trim(), budget);
            budget = budget.saturating_sub(answer.chars().count());
            selected.push((query, answer));
        }
        selected.reverse();
        selected
    }

    pub fn update_answer(&mut self, id: &str, answer: &str) -> Result<HistoryEntry, String> {
        validate_id(id)?;
        let answer = answer.trim();
        if answer.is_empty() {
            return Err("Answer can't be empty.".into());
        }
        validate_answer_length(answer)?;

        let entry = self
            .entries
            .iter_mut()
            .find(|entry| entry.id == id)
            .ok_or_else(|| "That history entry no longer exists.".to_string())?;
        entry.answer = answer.to_string();
        entry.updated_at = Some(now_ms());
        let updated = entry.clone();
        self.persist()?;
        Ok(updated)
    }

    pub fn delete(&mut self, id: &str) -> Result<Vec<HistoryEntry>, String> {
        validate_id(id)?;
        let before = self.entries.len();
        let removed_parent = self
            .entries
            .iter()
            .find(|entry| entry.id == id)
            .and_then(|entry| entry.parent_id.clone());
        self.entries.retain(|entry| entry.id != id);
        if self.entries.len() != before {
            // Splice children over the deleted answer so conversations keep their earlier context.
            for entry in &mut self.entries {
                if entry.parent_id.as_deref() == Some(id) {
                    entry.parent_id = removed_parent.clone();
                }
            }
            self.persist()?;
        }
        Ok(self.entries.clone())
    }

    pub fn clear(&mut self) -> Result<(), String> {
        self.entries.clear();
        self.persist()
    }

    fn persist(&self) -> Result<(), String> {
        let Some(path) = &self.path else {
            return Ok(());
        };
        let dir = path
            .parent()
            .ok_or_else(|| "Couldn't locate Wiri's history folder.".to_string())?;
        fs::create_dir_all(dir)
            .map_err(|err| format!("Couldn't create Wiri's history folder: {err}"))?;

        let file = HistoryFile {
            version: HISTORY_VERSION,
            entries: self.entries.clone(),
        };
        let mut json = serde_json::to_string_pretty(&file)
            .map_err(|err| format!("Couldn't serialize history: {err}"))?;
        json.push('\n');

        let tmp = dir.join(format!("{HISTORY_FILE}.tmp"));
        fs::write(&tmp, json).map_err(|err| format!("Couldn't write history: {err}"))?;
        if let Err(first) = fs::rename(&tmp, path) {
            // Windows can refuse to replace an existing file in some edge cases (e.g. AV scan).
            let _ = fs::remove_file(path);
            fs::rename(&tmp, path).map_err(|_| {
                let _ = fs::remove_file(&tmp);
                format!("Couldn't save history: {first}")
            })?;
        }
        Ok(())
    }
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    if max_chars == 0 {
        return String::new();
    }
    let mut out: String = text.chars().take(max_chars.saturating_sub(1)).collect();
    out.push('…');
    out
}

fn valid_entry(entry: &HistoryEntry) -> bool {
    validate_id(&entry.id).is_ok()
        && !entry.query.trim().is_empty()
        && !entry.answer.trim().is_empty()
        && validate_answer_length(entry.answer.trim()).is_ok()
}

fn validate_id(id: &str) -> Result<(), String> {
    if id.is_empty()
        || id.len() > MAX_ID_CHARS
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        return Err("Invalid history entry identifier.".into());
    }
    Ok(())
}

fn validate_answer_length(answer: &str) -> Result<(), String> {
    if answer.chars().count() > MAX_ANSWER_CHARS {
        return Err(format!(
            "That answer is too long to save (maximum {MAX_ANSWER_CHARS} characters)."
        ));
    }
    Ok(())
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis().min(u64::MAX as u128) as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    fn temp_history_path(name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        std::env::temp_dir()
            .join(format!(
                "wiri-history-test-{name}-{}-{nanos}",
                std::process::id()
            ))
            .join(HISTORY_FILE)
    }

    fn cleanup(path: &Path) {
        if let Some(dir) = path.parent() {
            let _ = fs::remove_dir_all(dir);
        }
    }

    #[test]
    fn record_update_delete_clear_and_reload_round_trip() {
        let path = temp_history_path("round-trip");
        let mut store = HistoryStore::load_from_path(path.clone());
        assert!(store.entries().is_empty());

        store
            .record(
                "req-1",
                "  What is Wiri?  ",
                "  A desktop assistant.  ",
                None,
                Some("  gpt-4.1-mini  "),
            )
            .unwrap();
        store
            .record(
                "req-2",
                "Second question",
                "Second answer",
                Some("req-1"),
                Some("claude-sonnet-4-5"),
            )
            .unwrap();
        let entries = store.entries();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].id, "req-2");
        assert_eq!(entries[0].parent_id.as_deref(), Some("req-1"));
        assert_eq!(entries[0].query, "Second question");
        assert_eq!(entries[0].answer, "Second answer");
        assert_eq!(entries[0].model.as_deref(), Some("claude-sonnet-4-5"));
        assert_eq!(entries[0].updated_at, None);
        assert_eq!(entries[1].query, "What is Wiri?");
        assert_eq!(entries[1].answer, "A desktop assistant.");
        assert_eq!(entries[1].model.as_deref(), Some("gpt-4.1-mini"));

        let mut reloaded = HistoryStore::load_from_path(path.clone());
        assert_eq!(reloaded.entries(), entries);
        assert_eq!(
            reloaded.latest().map(|entry| entry.id),
            Some("req-2".into())
        );
        assert_eq!(
            reloaded.get("req-1").map(|entry| entry.answer),
            Some("A desktop assistant.".into())
        );
        assert!(reloaded.get("missing").is_none());
        assert_eq!(
            reloaded.conversation_context(Some("req-2")),
            vec![
                (
                    "What is Wiri?".to_string(),
                    "A desktop assistant.".to_string()
                ),
                ("Second question".to_string(), "Second answer".to_string()),
            ]
        );

        let updated = reloaded
            .update_answer("req-1", "  Edited answer  ")
            .unwrap();
        assert_eq!(updated.answer, "Edited answer");
        assert!(updated.updated_at.is_some());
        assert_eq!(reloaded.entries()[1].answer, "Edited answer");
        assert_eq!(
            reloaded.conversation_context(Some("req-2"))[0].1,
            "Edited answer"
        );
        assert!(reloaded.update_answer("missing", "x").is_err());

        let remaining = reloaded.delete("req-2").unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].id, "req-1");
        assert_eq!(
            HistoryStore::load_from_path(path.clone()).entries().len(),
            1
        );

        reloaded.clear().unwrap();
        assert!(reloaded.entries().is_empty());
        assert!(HistoryStore::load_from_path(path.clone())
            .entries()
            .is_empty());
        cleanup(&path);
    }

    #[test]
    fn caps_entries_and_rejects_invalid_input() {
        let mut store = HistoryStore::in_memory();
        for index in 0..(MAX_HISTORY_ENTRIES + 5) {
            store
                .record(
                    &format!("req-{index}"),
                    &format!("Question {index}"),
                    &format!("Answer {index}"),
                    None,
                    None,
                )
                .unwrap();
        }
        let entries = store.entries();
        assert_eq!(entries.len(), MAX_HISTORY_ENTRIES);
        assert_eq!(entries[0].id, format!("req-{}", MAX_HISTORY_ENTRIES + 4));
        assert_eq!(entries.last().unwrap().id, "req-5");

        assert!(store.record("bad id!", "q", "a", None, None).is_err());
        assert!(store.record("", "q", "a", None, None).is_err());
        assert!(store.record("req-x", "   ", "a", None, None).is_err());
        assert!(store.record("req-x", "q", "   ", None, None).is_err());
        assert!(store.update_answer("req-x", "   ").is_err());
        assert!(store.delete("bad id!").is_err());

        let too_long = "a".repeat(MAX_ANSWER_CHARS + 1);
        assert!(store
            .record("req-long", "q", &too_long, None, None)
            .is_err());
        assert_eq!(store.entries().len(), MAX_HISTORY_ENTRIES);
    }

    #[test]
    fn conversation_context_walks_chain_and_splices_on_delete() {
        let mut store = HistoryStore::in_memory();
        store.record("t1", "Q1", "A1", None, None).unwrap();
        store.record("t2", "Q2", "A2", Some("t1"), None).unwrap();
        store.record("t3", "Q3", "A3", Some("t2"), None).unwrap();
        store
            .record("t4", "Q4", "A4", Some("missing"), None)
            .unwrap();
        assert_eq!(store.get("t4").unwrap().parent_id, None);
        assert!(store.conversation_context(None).is_empty());
        assert!(store.conversation_context(Some("missing")).is_empty());
        assert_eq!(
            store.conversation_context(Some("t3")),
            vec![
                ("Q1".to_string(), "A1".to_string()),
                ("Q2".to_string(), "A2".to_string()),
                ("Q3".to_string(), "A3".to_string()),
            ]
        );

        // Deleting a middle answer keeps its child linked to the grandparent.
        store.delete("t2").unwrap();
        assert_eq!(store.get("t3").unwrap().parent_id.as_deref(), Some("t1"));
        assert_eq!(
            store.conversation_context(Some("t3")),
            vec![
                ("Q1".to_string(), "A1".to_string()),
                ("Q3".to_string(), "A3".to_string()),
            ]
        );
    }

    #[test]
    fn conversation_context_is_bounded_by_turns_and_budget() {
        let mut store = HistoryStore::in_memory();
        let long_answer = "x".repeat(10_000);
        let mut parent: Option<String> = None;
        for index in 0..12 {
            let id = format!("turn-{index}");
            store
                .record(
                    &id,
                    &format!("Question {index}"),
                    &long_answer,
                    parent.as_deref(),
                    None,
                )
                .unwrap();
            parent = Some(id);
        }

        let context = store.conversation_context(parent.as_deref());
        assert!(!context.is_empty());
        assert!(context.len() <= MAX_CONTEXT_TURNS);
        let total: usize = context
            .iter()
            .map(|(query, answer)| query.chars().count() + answer.chars().count())
            .sum();
        assert!(total <= MAX_CONTEXT_CHARS, "context chars: {total}");
        assert_eq!(context.last().unwrap().0, "Question 11");
        assert!(context.iter().any(|(_, answer)| answer.ends_with('…')));
        assert_ne!(context.first().unwrap().0, "Question 0");
    }

    #[test]
    fn corrupt_files_start_empty_and_invalid_entries_are_dropped() {
        let path = temp_history_path("corrupt");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, "{not json").unwrap();

        let mut store = HistoryStore::load_from_path(path.clone());
        assert!(store.entries().is_empty());

        // A new answer recovers the file with a clean, valid document.
        store.record("req-1", "q", "a", None, None).unwrap();
        assert_eq!(
            HistoryStore::load_from_path(path.clone()).entries().len(),
            1
        );

        let file = HistoryFile {
            version: HISTORY_VERSION,
            entries: vec![
                HistoryEntry {
                    id: "ok".into(),
                    parent_id: None,
                    query: "q".into(),
                    answer: "a".into(),
                    model: None,
                    created_at: 1,
                    updated_at: None,
                },
                HistoryEntry {
                    id: "bad id".into(),
                    parent_id: None,
                    query: "q".into(),
                    answer: "a".into(),
                    model: None,
                    created_at: 2,
                    updated_at: None,
                },
                HistoryEntry {
                    id: "blank".into(),
                    parent_id: None,
                    query: " ".into(),
                    answer: "a".into(),
                    model: None,
                    created_at: 3,
                    updated_at: None,
                },
            ],
        };
        fs::write(&path, serde_json::to_string(&file).unwrap()).unwrap();
        let loaded = HistoryStore::load_from_path(path.clone());
        assert_eq!(loaded.entries().len(), 1);
        assert_eq!(loaded.entries()[0].id, "ok");
        cleanup(&path);
    }
}
