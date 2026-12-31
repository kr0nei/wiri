use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_opener::OpenerExt;

use crate::history::HistoryEntry;
use crate::hotkey;
use crate::llm::{self, AskError, AskResult};
use crate::notifications;
use crate::opencode::{self, OpenCodeInfo};
use crate::secrets;
use crate::settings::{Provider, Settings, Theme};
use crate::state::{AppState, ViewMode};
use crate::usage::UsageSummary;
use crate::windows::{self, AutostartChanged};
use crate::{EVENT_AUTOSTART_CHANGED, EVENT_THEME_CHANGED};

const MAX_CLIPBOARD_BYTES: usize = 2_000_000;
const MAX_EXTERNAL_URL_BYTES: usize = 2_048;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeysConfigured {
    pub openai: bool,
    pub anthropic: bool,
    pub openai_compatible: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsInfo {
    pub settings: Settings,
    pub keys_configured: KeysConfigured,
    pub opencode: OpenCodeInfo,
    pub keyring_available: bool,
    pub hotkey_error: Option<String>,
    pub version: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontendInit {
    pub view: ViewMode,
    pub theme: Theme,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemeChanged {
    pub theme: Theme,
}

fn build_settings_info(state: &AppState) -> SettingsInfo {
    SettingsInfo {
        settings: state.settings(),
        keys_configured: KeysConfigured {
            openai: secrets::has_key(Provider::Openai),
            anthropic: secrets::has_key(Provider::Anthropic),
            openai_compatible: secrets::has_key(Provider::OpenaiCompatible),
        },
        opencode: opencode::info(),
        keyring_available: secrets::is_available(),
        hotkey_error: state.hotkey_error(),
        version: env!("CARGO_PKG_VERSION").to_string(),
    }
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> SettingsInfo {
    build_settings_info(&state)
}

#[tauri::command]
pub fn save_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: Settings,
) -> Result<SettingsInfo, String> {
    save_settings_inner(&app, &state, settings)
}

fn save_settings_inner(
    app: &AppHandle,
    state: &AppState,
    incoming: Settings,
) -> Result<SettingsInfo, String> {
    let next = incoming.validate()?;
    let current = state.settings();
    let hotkey_changed = next.hotkey != current.hotkey;
    let previous_hotkey_error = state.hotkey_error();

    // 1. Swap the global shortcut first; it's the operation most likely to be refused.
    if hotkey_changed || previous_hotkey_error.is_some() {
        if let Err(err) = hotkey::swap_registration(app, &current.hotkey, &next.hotkey) {
            state.set_hotkey_error(Some(err.clone()));
            return Err(err);
        }
    }

    let rollback_hotkey = |state: &AppState| {
        if !hotkey_changed {
            return;
        }
        match hotkey::swap_registration(app, &next.hotkey, &current.hotkey) {
            Ok(()) => state.set_hotkey_error(previous_hotkey_error.clone()),
            Err(err) => state.set_hotkey_error(Some(err)),
        }
    };

    // 2. Apply launch-at-login if it changed.
    let autostart_changed = next.launch_at_login != current.launch_at_login;
    if autostart_changed {
        if let Err(err) = windows::apply_autostart(app, next.launch_at_login) {
            rollback_hotkey(state);
            return Err(err);
        }
    }

    // 3. Persist non-secret settings to the app config directory.
    if let Err(err) = next.save(app) {
        if autostart_changed {
            let _ = windows::apply_autostart(app, current.launch_at_login);
        }
        rollback_hotkey(state);
        return Err(err);
    }

    state.replace_settings(next.clone());
    state.set_hotkey_error(None);
    windows::sync_autostart_check(app, next.launch_at_login);

    if next.theme != current.theme {
        let _ = app.emit(EVENT_THEME_CHANGED, ThemeChanged { theme: next.theme });
    }

    if autostart_changed {
        let _ = app.emit(
            EVENT_AUTOSTART_CHANGED,
            AutostartChanged {
                enabled: next.launch_at_login,
                error: None,
            },
        );
    }

    Ok(build_settings_info(state))
}

#[tauri::command]
pub fn set_api_key(
    state: State<'_, AppState>,
    provider: String,
    api_key: String,
) -> Result<SettingsInfo, String> {
    let provider = Provider::parse(&provider)?;
    secrets::set_api_key(provider, &api_key).map_err(|err| err.to_string())?;
    Ok(build_settings_info(&state))
}

#[tauri::command]
pub fn clear_api_key(state: State<'_, AppState>, provider: String) -> Result<SettingsInfo, String> {
    let provider = Provider::parse(&provider)?;
    secrets::delete_api_key(provider).map_err(|err| err.to_string())?;
    Ok(build_settings_info(&state))
}

#[tauri::command]
pub fn get_history(state: State<'_, AppState>) -> Vec<HistoryEntry> {
    state.history_entries()
}

#[tauri::command]
pub fn update_history_answer(
    state: State<'_, AppState>,
    id: String,
    answer: String,
) -> Result<HistoryEntry, String> {
    state.update_history_answer(&id, &answer)
}

#[tauri::command]
pub fn delete_history_entry(
    state: State<'_, AppState>,
    id: String,
) -> Result<Vec<HistoryEntry>, String> {
    state.delete_history_entry(&id)
}

#[tauri::command]
pub fn clear_history(state: State<'_, AppState>) -> Result<(), String> {
    state.clear_history()
}

#[tauri::command]
pub fn get_usage(state: State<'_, AppState>) -> UsageSummary {
    state.usage_summary()
}

#[tauri::command]
pub fn reset_usage(state: State<'_, AppState>) -> Result<UsageSummary, String> {
    state.reset_usage()
}

#[tauri::command]
pub fn frontend_ready(app: AppHandle, state: State<'_, AppState>) -> FrontendInit {
    let should_show = state.mark_frontend_ready();
    if should_show {
        windows::summon_palette(&app);
    }
    FrontendInit {
        view: state.mode(),
        theme: state.settings().theme,
    }
}

#[tauri::command]
pub async fn ask(
    app: AppHandle,
    state: State<'_, AppState>,
    request_id: String,
    prompt: String,
    parent_id: Option<String>,
) -> Result<AskResult, AskError> {
    llm::ask(app, &state, request_id, prompt, parent_id).await
}

/// Starts an answer request in the background and returns immediately. The palette hides right
/// after this command returns; the spawned task saves history/usage and posts a desktop
/// notification when the answer arrives (or when the request fails). Cancelled requests do not
/// notify, so asking a new question silently supersedes a previous in-flight one.
#[tauri::command]
pub fn ask_in_background(
    app: AppHandle,
    request_id: String,
    prompt: String,
    parent_id: Option<String>,
) {
    let task_app = app.clone();
    tauri::async_runtime::spawn(async move {
        let llm_app = task_app.clone();
        let result = {
            let state = task_app.state::<AppState>();
            llm::ask(llm_app, &state, request_id, prompt, parent_id).await
        };
        match result {
            Ok(result) => {
                if !result.cancelled {
                    notifications::notify_answer(&task_app, &result.request_id, &result.text);
                }
            }
            Err(err) => notifications::notify_error(&task_app, &err),
        }
    });
}

#[tauri::command]
pub fn cancel_request(state: State<'_, AppState>, request_id: String) -> bool {
    state.cancel_request(&request_id)
}

/// Keeps the answer card open when focus moves to another window. Only active in answer mode, so
/// opening Settings (which sets its own mode) is never overwritten.
#[tauri::command]
pub fn set_answer_open(state: State<'_, AppState>, open: bool) {
    if open {
        state.set_mode(ViewMode::Answer);
    } else if state.mode() == ViewMode::Answer {
        state.set_mode(ViewMode::Palette);
    }
}

#[tauri::command]
pub fn hide_window(app: AppHandle) {
    windows::hide_window(&app);
}

#[tauri::command]
pub fn open_settings(app: AppHandle) {
    windows::open_settings(&app);
}

/// Return from Settings to a fresh, focused ask palette.
#[tauri::command]
pub fn close_settings(app: AppHandle) {
    windows::summon_palette(&app);
}

/// Resize and focus the compact window for a history chat session.
#[tauri::command]
pub fn open_chat_window(app: AppHandle) {
    windows::open_chat(&app);
}

#[tauri::command]
pub fn set_palette_height(app: AppHandle, height: f64) {
    windows::resize_palette(&app, height);
}

#[tauri::command]
pub fn copy_text(app: AppHandle, text: String) -> Result<(), String> {
    if text.len() > MAX_CLIPBOARD_BYTES {
        return Err("That's too much text to copy at once.".into());
    }
    app.clipboard()
        .write_text(text)
        .map_err(|err| format!("Couldn't copy to the clipboard: {err}"))
}

fn validate_external_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_EXTERNAL_URL_BYTES {
        return Err("That link isn't valid.".into());
    }
    let parsed = url::Url::parse(trimmed).map_err(|_| "That link isn't valid.".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("Only http and https links can be opened.".into());
    }
    if parsed.host_str().is_none() {
        return Err("That link isn't valid.".into());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Links containing login details can't be opened.".into());
    }
    Ok(parsed.to_string())
}

#[tauri::command]
pub fn open_external(app: AppHandle, url: String) -> Result<(), String> {
    let safe_url = validate_external_url(&url)?;
    app.opener()
        .open_url(safe_url, None::<&str>)
        .map_err(|err| format!("Couldn't open your browser: {err}"))
}

#[tauri::command]
pub fn start_dragging(window: WebviewWindow) -> Result<(), String> {
    window
        .start_dragging()
        .map_err(|err| format!("Couldn't start dragging the window: {err}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn external_urls_are_restricted_to_http_and_https() {
        assert_eq!(
            validate_external_url("  https://example.com/docs?q=1#top  ").unwrap(),
            "https://example.com/docs?q=1#top"
        );
        assert_eq!(
            validate_external_url("http://localhost:8080/").unwrap(),
            "http://localhost:8080/"
        );
        for bad in [
            "",
            "javascript:alert(1)",
            "file:///C:/Windows/System32/cmd.exe",
            "mailto:someone@example.com",
            "data:text/html,hi",
            "https://user:pass@example.com/",
            "not a url",
            "https://",
        ] {
            assert!(
                validate_external_url(bad).is_err(),
                "expected {bad:?} to fail"
            );
        }
        assert!(
            validate_external_url(&format!("https://example.com/{}", "a".repeat(3000))).is_err()
        );
    }
}
