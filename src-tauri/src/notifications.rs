use tauri::AppHandle;
use tauri_plugin_notification::NotificationExt;

use crate::llm::AskError;

pub const MAX_NOTIFICATION_CHARS: usize = 220;

/// Shows a desktop notification when a background answer completes.
pub fn notify_answer(app: &AppHandle, answer: &str) {
    let preview = plain_preview(answer, MAX_NOTIFICATION_CHARS);
    let body = if preview.is_empty() {
        "Your answer is ready in History."
    } else {
        preview.as_str()
    };
    show(app, "Wiri · Answer ready", body);
}

/// Shows a desktop notification when a background request fails, since the palette is already
/// closed and there is nowhere else to surface the error immediately.
pub fn notify_error(app: &AppHandle, error: &AskError) {
    let body = truncate(&error.message, MAX_NOTIFICATION_CHARS);
    show(app, "Wiri · Couldn't answer", &body);
}

fn show(app: &AppHandle, title: &str, body: &str) {
    if let Err(err) = app.notification().builder().title(title).body(body).show() {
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
}
