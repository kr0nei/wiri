use tauri::AppHandle;
use tauri_plugin_notification::{ActionPerformed, NotificationExt};

use crate::llm::AskError;
use crate::windows;

pub const MAX_NOTIFICATION_CHARS: usize = 220;
pub const ANSWER_TITLE: &str = "Wiri · Answer ready";
pub const ERROR_TITLE: &str = "Wiri · Couldn't answer";
const HISTORY_ID_EXTRA: &str = "historyId";

/// Registers a Rust-only handler for notification clicks. Clicking an answer notification opens
/// the matching answer in Wiri's answer card; error notifications are informational only.
pub fn register_click_handler(app: &AppHandle) {
    let handle = app.clone();
    if let Err(err) = app.notification().on_action(move |performed| {
        handle_action(&handle, performed);
    }) {
        eprintln!("[wiri] Couldn't register notification click handler: {err}");
    }
}

/// Returns `Some(history_id)` for a click on an answer notification. `Some(None)` means the
/// answer notification was clicked but its payload couldn't identify an entry (show the latest);
/// `None` means this action should be ignored (other actions or error notifications).
fn action_target(performed: &ActionPerformed) -> Option<Option<String>> {
    if performed.action_id() != "tap" {
        return None;
    }
    let Some(notification) = performed.notification() else {
        // A tap with an unreadable payload can only come from one of our toasts; fall back to latest.
        return Some(None);
    };
    let history_id = notification
        .extra()
        .get(HISTORY_ID_EXTRA)
        .and_then(|value| value.as_str())
        .map(str::to_owned);
    if history_id.is_some() || notification.title() == Some(ANSWER_TITLE) {
        Some(history_id)
    } else {
        None
    }
}

fn handle_action(app: &AppHandle, performed: &ActionPerformed) {
    let Some(history_id) = action_target(performed) else {
        return;
    };
    let app_for_main = app.clone();
    if let Err(err) = app.run_on_main_thread(move || {
        windows::open_answer(&app_for_main, history_id.as_deref());
    }) {
        eprintln!("[wiri] Couldn't open the answer from its notification: {err}");
    }
}

/// Shows a desktop notification when a background answer completes. The history entry id rides
/// along in the notification payload so clicking it opens that exact answer.
pub fn notify_answer(app: &AppHandle, history_id: &str, answer: &str) {
    let preview = plain_preview(answer, MAX_NOTIFICATION_CHARS);
    let body = if preview.is_empty() {
        "Your answer is ready in History."
    } else {
        preview.as_str()
    };
    show(app, ANSWER_TITLE, body, Some(history_id));
}

/// Shows a desktop notification when a background request fails, since the palette is already
/// closed and there is nowhere else to surface the error immediately.
pub fn notify_error(app: &AppHandle, error: &AskError) {
    let body = truncate(&error.message, MAX_NOTIFICATION_CHARS);
    show(app, ERROR_TITLE, &body, None);
}

fn show(app: &AppHandle, title: &str, body: &str, history_id: Option<&str>) {
    let mut builder = app.notification().builder().title(title).body(body);
    if let Some(history_id) = history_id {
        builder = builder.extra(HISTORY_ID_EXTRA, history_id);
    }
    if let Err(err) = builder.show() {
        eprintln!("[wiri] Couldn't show notification: {err}");
    }
}

/// Converts the start of a Markdown answer into a short, plain-text notification preview.
pub fn plain_preview(markdown: &str, max_chars: usize) -> String {
    let mut pieces: Vec<String> = Vec::new();
    for raw_line in markdown.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with("```") {
            continue;
        }
        let line = line.trim_start_matches(['#', '>', ' ', '\t']);
        let line = line
            .strip_prefix("- ")
            .or_else(|| line.strip_prefix("* "))
            .or_else(|| line.strip_prefix("+ "))
            .unwrap_or(line);
        let cleaned = strip_inline_markdown(line);
        if !cleaned.is_empty() {
            pieces.push(cleaned);
        }
    }
    truncate(&pieces.join(" "), max_chars)
}

fn strip_inline_markdown(text: &str) -> String {
    let mut out = String::new();
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '*' | '`' => {
                // Drop emphasis/code markers; doubled markers collapse naturally.
                if chars.peek() == Some(&ch) {
                    chars.next();
                }
            }
            '[' => {
                // Turn [label](url) into just the label for a cleaner notification body.
                let mut label = String::new();
                for next in chars.by_ref() {
                    if next == ']' {
                        break;
                    }
                    label.push(next);
                }
                if chars.peek() == Some(&'(') {
                    chars.next();
                    let mut depth = 1usize;
                    for next in chars.by_ref() {
                        match next {
                            '(' => depth += 1,
                            ')' => {
                                depth -= 1;
                                if depth == 0 {
                                    break;
                                }
                            }
                            _ => {}
                        }
                    }
                }
                out.push_str(&label);
            }
            _ => out.push(ch),
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn truncate(text: &str, max_chars: usize) -> String {
    let normalized = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if normalized.chars().count() <= max_chars {
        return normalized;
    }
    let mut out: String = normalized
        .chars()
        .take(max_chars.saturating_sub(1))
        .collect();
    out = out.trim_end().to_string();
    out.push('…');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_strips_common_markdown_and_collapses_whitespace() {
        let markdown = "## The short version\n\nUse **bold** and `code` with [a link](https://example.com/path).\n\n- First item\n- Second   item\n\n```rust\nfn hidden_marker() {}\n```\n> A quoted line";
        let preview = plain_preview(markdown, 220);
        assert_eq!(
            preview,
            "The short version Use bold and code with a link. First item Second item fn hidden_marker() {} A quoted line"
        );
        assert!(!preview.contains("```"));
        assert!(!preview.contains("https://"));
    }

    #[test]
    fn preview_truncates_on_character_boundaries_with_an_ellipsis() {
        let preview = plain_preview("alpha beta gamma delta", 16);
        assert!(preview.ends_with('…'));
        assert!(preview.chars().count() <= 16);
        assert!(preview.starts_with("alpha beta"));

        let unicode = plain_preview("héllo 👋 world", 10);
        assert!(unicode.ends_with('…'));
        assert!(unicode.chars().count() <= 10);
    }

    #[test]
    fn preview_handles_empty_content_and_unclosed_links() {
        assert_eq!(plain_preview("", 50), "");
        assert_eq!(plain_preview("```\nonly code\n```", 50), "only code");
        assert_eq!(plain_preview("[unclosed label", 50), "unclosed label");
        assert_eq!(plain_preview("plain text", 50), "plain text");
    }

    fn performed(value: serde_json::Value) -> ActionPerformed {
        serde_json::from_value(value).expect("valid action payload")
    }

    #[test]
    fn answer_notification_taps_resolve_to_their_history_entry() {
        let with_id = performed(serde_json::json!({
            "actionId": "tap",
            "inputValue": null,
            "notification": {
                "id": 7,
                "title": ANSWER_TITLE,
                "body": "preview",
                "extra": { "historyId": "req-123" }
            }
        }));
        assert_eq!(action_target(&with_id), Some(Some("req-123".to_string())));

        let without_id = performed(serde_json::json!({
            "actionId": "tap",
            "inputValue": null,
            "notification": { "id": 8, "title": ANSWER_TITLE, "extra": {} }
        }));
        assert_eq!(action_target(&without_id), Some(None));

        let error_tap = performed(serde_json::json!({
            "actionId": "tap",
            "inputValue": null,
            "notification": { "id": 9, "title": ERROR_TITLE, "extra": {} }
        }));
        assert_eq!(action_target(&error_tap), None);

        let other_action = performed(serde_json::json!({
            "actionId": "dismiss",
            "inputValue": null,
            "notification": { "id": 10, "title": ANSWER_TITLE, "extra": { "historyId": "req-1" } }
        }));
        assert_eq!(action_target(&other_action), None);

        let unreadable = performed(serde_json::json!({
            "actionId": "tap",
            "inputValue": null,
            "notification": { "id": "not-a-number" }
        }));
        assert_eq!(action_target(&unreadable), Some(None));
    }
}
