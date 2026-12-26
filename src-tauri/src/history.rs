use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

pub const HISTORY_FILE: &str = "history.json";
pub const HISTORY_VERSION: u32 = 1;
pub const MAX_HISTORY_ENTRIES: usize = 100;
pub const MAX_ANSWER_CHARS: usize = 200_000;
const MAX_ID_CHARS: usize = 80;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub id: String,
    pub query: String,
    pub answer: String,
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
    pub fn record(&mut self, id: &str, query: &str, answer: &str) -> Result<(), String> {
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

        self.entries.retain(|entry| entry.id != id);
        self.entries.insert(
            0,
            HistoryEntry {
                id: id.to_string(),
                query: query.to_string(),
                answer: answer.to_string(),
                created_at: now_ms(),
                updated_at: None,
            },
        );
        self.entries.truncate(MAX_HISTORY_ENTRIES);
        self.persist()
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
        self.entries.retain(|entry| entry.id != id);
        if self.entries.len() != before {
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
            .record("req-1", "  What is Wiri?  ", "  A desktop assistant.  ")
            .unwrap();
        store
            .record("req-2", "Second question", "Second answer")
            .unwrap();
        let entries = store.entries();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].id, "req-2");
        assert_eq!(entries[0].query, "Second question");
        assert_eq!(entries[0].answer, "Second answer");
        assert_eq!(entries[0].updated_at, None);
        assert_eq!(entries[1].query, "What is Wiri?");
        assert_eq!(entries[1].answer, "A desktop assistant.");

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

        let updated = reloaded
            .update_answer("req-1", "  Edited answer  ")
            .unwrap();
        assert_eq!(updated.answer, "Edited answer");
        assert!(updated.updated_at.is_some());
        assert_eq!(reloaded.entries()[1].answer, "Edited answer");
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
                )
                .unwrap();
        }
        let entries = store.entries();
        assert_eq!(entries.len(), MAX_HISTORY_ENTRIES);
        assert_eq!(entries[0].id, format!("req-{}", MAX_HISTORY_ENTRIES + 4));
        assert_eq!(entries.last().unwrap().id, "req-5");

        assert!(store.record("bad id!", "q", "a").is_err());
        assert!(store.record("", "q", "a").is_err());
        assert!(store.record("req-x", "   ", "a").is_err());
        assert!(store.record("req-x", "q", "   ").is_err());
        assert!(store.update_answer("req-x", "   ").is_err());
        assert!(store.delete("bad id!").is_err());

        let too_long = "a".repeat(MAX_ANSWER_CHARS + 1);
        assert!(store.record("req-long", "q", &too_long).is_err());
        assert_eq!(store.entries().len(), MAX_HISTORY_ENTRIES);
    }

    #[test]
    fn corrupt_files_start_empty_and_invalid_entries_are_dropped() {
        let path = temp_history_path("corrupt");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, "{not json").unwrap();

        let mut store = HistoryStore::load_from_path(path.clone());
        assert!(store.entries().is_empty());

        // A new answer recovers the file with a clean, valid document.
        store.record("req-1", "q", "a").unwrap();
        assert_eq!(
            HistoryStore::load_from_path(path.clone()).entries().len(),
            1
        );

        let file = HistoryFile {
            version: HISTORY_VERSION,
            entries: vec![
                HistoryEntry {
                    id: "ok".into(),
                    query: "q".into(),
                    answer: "a".into(),
                    created_at: 1,
                    updated_at: None,
                },
                HistoryEntry {
                    id: "bad id".into(),
                    query: "q".into(),
                    answer: "a".into(),
                    created_at: 2,
                    updated_at: None,
                },
                HistoryEntry {
                    id: "blank".into(),
                    query: " ".into(),
                    answer: "a".into(),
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
