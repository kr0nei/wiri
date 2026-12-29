use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::Serialize;
use tokio_util::sync::CancellationToken;

use crate::history::{HistoryEntry, HistoryStore};
use crate::settings::{Provider, Settings};
use crate::usage::{TokenUsage, UsageProvider, UsageStore, UsageSummary};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ViewMode {
    Palette,
    Answer,
    Settings,
}

#[derive(Debug)]
pub struct ActiveRequest {
    pub id: String,
    pub token: CancellationToken,
}

/// Physical screen rectangle of the monitor the palette was summoned on. Reusing this anchor
/// while resizing means moving the mouse to another monitor mid-answer never teleports the card.
#[derive(Debug, Clone, Copy)]
pub struct MonitorAnchor {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale_factor: f64,
}

pub struct AppState {
    settings: Mutex<Settings>,
    history: Mutex<HistoryStore>,
    usage: Mutex<UsageStore>,
    mode: Mutex<ViewMode>,
    active: Mutex<Option<ActiveRequest>>,
    anchor: Mutex<Option<MonitorAnchor>>,
    hotkey_error: Mutex<Option<String>>,
    /// Short window after showing/focusing during which focus-loss events are ignored.
    /// Windows can emit transient blur events while foreground activation settles.
    focus_grace_until: Mutex<Option<Instant>>,
    /// When the palette hides because focus moved to the tray, the following tray click is
    /// the same gesture — not a request to re-summon. Recorded so the tray handler can tell.
    last_blur_hide: Mutex<Option<Instant>>,
    frontend_ready: AtomicBool,
    pending_show: AtomicBool,
    quitting: AtomicBool,
    pub http: reqwest::Client,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl AppState {
    pub fn new(
        settings: Settings,
        http: reqwest::Client,
        history: HistoryStore,
        usage: UsageStore,
    ) -> Self {
        Self {
            settings: Mutex::new(settings),
            history: Mutex::new(history),
            usage: Mutex::new(usage),
            mode: Mutex::new(ViewMode::Palette),
            active: Mutex::new(None),
            anchor: Mutex::new(None),
            hotkey_error: Mutex::new(None),
            focus_grace_until: Mutex::new(None),
            last_blur_hide: Mutex::new(None),
            frontend_ready: AtomicBool::new(false),
            pending_show: AtomicBool::new(false),
            quitting: AtomicBool::new(false),
            http,
        }
    }

    pub fn settings(&self) -> Settings {
        lock(&self.settings).clone()
    }

    pub fn replace_settings(&self, next: Settings) -> Settings {
        std::mem::replace(&mut *lock(&self.settings), next)
    }

    pub fn history_entries(&self) -> Vec<HistoryEntry> {
        lock(&self.history).entries()
    }

    /// Looks up a history entry by id, or returns the newest entry when no id is known.
    pub fn history_entry(&self, id: Option<&str>) -> Option<HistoryEntry> {
        let history = lock(&self.history);
        match id {
            Some(id) => history.get(id),
            None => history.latest(),
        }
    }

    pub fn record_history(
        &self,
        id: &str,
        query: &str,
        answer: &str,
        parent_id: Option<&str>,
        model: Option<&str>,
    ) -> Result<(), String> {
        lock(&self.history).record(id, query, answer, parent_id, model)
    }

    pub fn conversation_context(&self, parent_id: Option<&str>) -> Vec<(String, String)> {
        lock(&self.history).conversation_context(parent_id)
    }

    pub fn update_history_answer(&self, id: &str, answer: &str) -> Result<HistoryEntry, String> {
        lock(&self.history).update_answer(id, answer)
    }

    pub fn delete_history_entry(&self, id: &str) -> Result<Vec<HistoryEntry>, String> {
        lock(&self.history).delete(id)
    }

    pub fn clear_history(&self) -> Result<(), String> {
        lock(&self.history).clear()
    }

    pub fn usage_summary(&self) -> UsageSummary {
        lock(&self.usage).summary()
    }

    pub fn record_usage(&self, provider: Provider, usage: TokenUsage) -> Result<(), String> {
        lock(&self.usage).record(UsageProvider::from_api(provider), usage)
    }

    pub fn record_opencode_usage(&self, usage: TokenUsage) -> Result<(), String> {
        lock(&self.usage).record(UsageProvider::Opencode, usage)
    }

    pub fn reset_usage(&self) -> Result<UsageSummary, String> {
        lock(&self.usage).reset()
    }

    pub fn mode(&self) -> ViewMode {
        *lock(&self.mode)
    }

    pub fn set_mode(&self, mode: ViewMode) {
        *lock(&self.mode) = mode;
    }

    pub fn set_anchor(&self, anchor: Option<MonitorAnchor>) {
        *lock(&self.anchor) = anchor;
    }

    pub fn anchor(&self) -> Option<MonitorAnchor> {
        *lock(&self.anchor)
    }

    pub fn hotkey_error(&self) -> Option<String> {
        lock(&self.hotkey_error).clone()
    }

    pub fn set_hotkey_error(&self, error: Option<String>) {
        *lock(&self.hotkey_error) = error;
    }

    pub fn arm_focus_grace(&self, duration: Duration) {
        *lock(&self.focus_grace_until) = Some(Instant::now() + duration);
    }

    pub fn in_focus_grace(&self) -> bool {
        lock(&self.focus_grace_until).is_some_and(|until| Instant::now() < until)
    }

    pub fn mark_blur_hide(&self) {
        *lock(&self.last_blur_hide) = Some(Instant::now());
    }

    /// Consumes the blur marker if the palette was hidden by focus loss within `within`.
    pub fn take_recent_blur_hide(&self, within: Duration) -> bool {
        let mut last = lock(&self.last_blur_hide);
        let recent = last.is_some_and(|at| at.elapsed() <= within);
        *last = None;
        recent
    }

    pub fn mark_frontend_ready(&self) -> bool {
        self.frontend_ready.store(true, Ordering::SeqCst);
        self.pending_show.swap(false, Ordering::SeqCst)
    }

    pub fn set_pending_show(&self) {
        self.pending_show.store(true, Ordering::SeqCst);
    }

    pub fn set_quitting(&self) {
        self.quitting.store(true, Ordering::SeqCst);
    }

    pub fn is_quitting(&self) -> bool {
        self.quitting.load(Ordering::SeqCst)
    }

    /// Makes `id` the active request, cancelling any request that was still running.
    pub fn begin_request(&self, id: &str) -> CancellationToken {
        let token = CancellationToken::new();
        let previous = lock(&self.active).replace(ActiveRequest {
            id: id.to_string(),
            token: token.clone(),
        });
        if let Some(previous) = previous {
            previous.token.cancel();
        }
        token
    }

    /// Clears the active slot only if it still belongs to `id`.
    pub fn finish_request(&self, id: &str) {
        let mut active = lock(&self.active);
        if active.as_ref().is_some_and(|request| request.id == id) {
            active.take();
        }
    }

    pub fn cancel_request(&self, id: &str) -> bool {
        let mut active = lock(&self.active);
        if active.as_ref().is_some_and(|request| request.id == id) {
            if let Some(request) = active.take() {
                request.token.cancel();
            }
            true
        } else {
            false
        }
    }

    pub fn cancel_active(&self) {
        if let Some(request) = lock(&self.active).take() {
            request.token.cancel();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_state() -> AppState {
        AppState::new(
            Settings::default(),
            reqwest::Client::new(),
            HistoryStore::in_memory(),
            UsageStore::in_memory(),
        )
    }

    #[test]
    fn only_the_matching_request_is_cancelled() {
        let state = test_state();
        let first = state.begin_request("first");
        assert!(!first.is_cancelled());

        assert!(!state.cancel_request("someone-else"));
        assert!(!first.is_cancelled());

        assert!(state.cancel_request("first"));
        assert!(first.is_cancelled());
        // Slot was already cleared, so a second cancel is a no-op.
        assert!(!state.cancel_request("first"));
    }

    #[test]
    fn starting_a_new_request_cancels_the_old_one() {
        let state = test_state();
        let first = state.begin_request("first");
        let second = state.begin_request("second");
        assert!(first.is_cancelled());
        assert!(!second.is_cancelled());

        // A stale cleanup from the first request must not clear the second request's slot.
        state.finish_request("first");
        assert!(!second.is_cancelled());
        assert!(state.cancel_request("second"));
        assert!(second.is_cancelled());
    }

    #[test]
    fn cancel_active_stops_everything_running() {
        let state = test_state();
        let token = state.begin_request("ask-1");
        state.cancel_active();
        assert!(token.is_cancelled());
        state.finish_request("ask-1");
    }

    #[test]
    fn blur_hide_marker_is_consumed_once_and_expires() {
        let state = test_state();
        state.mark_blur_hide();
        assert!(state.take_recent_blur_hide(Duration::from_millis(500)));
        assert!(!state.take_recent_blur_hide(Duration::from_millis(500)));
        state.mark_blur_hide();
        std::thread::sleep(Duration::from_millis(5));
        assert!(!state.take_recent_blur_hide(Duration::from_millis(1)));
    }

    #[test]
    fn mode_and_settings_round_trip() {
        let state = test_state();
        assert_eq!(state.mode(), ViewMode::Palette);
        state.set_mode(ViewMode::Settings);
        assert_eq!(state.mode(), ViewMode::Settings);

        let mut next = state.settings();
        next.launch_at_login = true;
        let old = state.replace_settings(next.clone());
        assert!(!old.launch_at_login);
        assert!(state.settings().launch_at_login);
    }
}
