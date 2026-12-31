use std::time::Duration;

use serde::Serialize;
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, Monitor, PhysicalPosition, PhysicalSize,
    WebviewWindow,
};
use tauri_plugin_autostart::ManagerExt as AutostartExt;

use crate::settings::Settings;
use crate::state::{AppState, MonitorAnchor, ViewMode};
use crate::EVENT_PALETTE_SUMMON;
use crate::EVENT_SHOW_ANSWER;
use crate::EVENT_VIEW_CHANGED;
use crate::EVENT_WINDOW_HIDDEN;

pub const WINDOW_LABEL: &str = "main";

/// Window width while in palette mode, including the transparent margin reserved for the shadow.
const PALETTE_WIDTH: f64 = 720.0;
/// Height used before the frontend reports the measured card height.
pub const PALETTE_INITIAL_HEIGHT: f64 = 112.0;
/// Initial height for a reopened answer; the frontend reports the real measured height right away.
const ANSWER_INITIAL_HEIGHT: f64 = 460.0;
/// Initial height for a history chat session; the frontend reports the real measured height.
const CHAT_INITIAL_HEIGHT: f64 = 620.0;
const PALETTE_MIN_HEIGHT: f64 = 96.0;
const PALETTE_MAX_HEIGHT: f64 = 840.0;

const SETTINGS_WIDTH: f64 = 1000.0;
const SETTINGS_HEIGHT: f64 = 760.0;
const SETTINGS_MIN_WIDTH: f64 = 760.0;
const SETTINGS_MIN_HEIGHT: f64 = 600.0;

const FOCUS_GRACE: Duration = Duration::from_millis(280);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ViewChangedPayload {
    view: ViewMode,
}

fn monitor_for_cursor(window: &WebviewWindow) -> Option<Monitor> {
    let monitors = window.available_monitors().unwrap_or_default();
    if let Ok(cursor) = window.cursor_position() {
        if let Some(found) = monitors.iter().find(|monitor| {
            let position = monitor.position();
            let size = monitor.size();
            let left = position.x as f64;
            let top = position.y as f64;
            cursor.x >= left
                && cursor.x < left + size.width as f64
                && cursor.y >= top
                && cursor.y < top + size.height as f64
        }) {
            return Some(found.clone());
        }
    }
    window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())
        .or_else(|| monitors.into_iter().next())
}

fn anchor_for_monitor(monitor: &Monitor) -> MonitorAnchor {
    let position = monitor.position();
    let size = monitor.size();
    let scale_factor = monitor.scale_factor();
    MonitorAnchor {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
        scale_factor: if scale_factor.is_finite() && scale_factor > 0.1 {
            scale_factor
        } else {
            1.0
        },
    }
}

/// Last-resort rectangle when the OS reports no monitors (headless/dev environments).
fn fallback_anchor(window: &WebviewWindow) -> MonitorAnchor {
    let scale_factor = window.scale_factor().unwrap_or(1.0);
    MonitorAnchor {
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
        scale_factor: if scale_factor.is_finite() && scale_factor > 0.1 {
            scale_factor
        } else {
            1.0
        },
    }
}

fn active_anchor(window: &WebviewWindow) -> MonitorAnchor {
    monitor_for_cursor(window)
        .map(|monitor| anchor_for_monitor(&monitor))
        .unwrap_or_else(|| fallback_anchor(window))
}

/// Computes the palette frame: fixed width, `logical_height` tall, horizontally centered and
/// anchored near the top of the monitor that was active when Wiri was summoned.
fn palette_frame(
    anchor: MonitorAnchor,
    logical_height: f64,
) -> (PhysicalSize<u32>, PhysicalPosition<i32>) {
    let scale = anchor.scale_factor;
    let width = (PALETTE_WIDTH * scale).round().max(1.0) as u32;
    let logical_height = if logical_height.is_finite() {
        logical_height.clamp(PALETTE_MIN_HEIGHT, PALETTE_MAX_HEIGHT)
    } else {
        PALETTE_INITIAL_HEIGHT
    };
    let height = (logical_height * scale).round().max(1.0) as u32;

    let gap = (anchor.height as f64 * 0.07).max(22.0 * scale);
    let max_y = anchor.y as i64 + (anchor.height as i64 - height as i64).max(0);
    let y = (anchor.y as f64 + gap).round() as i64;
    let y = y.clamp(anchor.y as i64, max_y.max(anchor.y as i64)) as i32;

    let centered = anchor.x as i64 + (anchor.width as i64 - width as i64) / 2;
    let max_x = anchor.x as i64 + (anchor.width as i64 - width as i64).max(0);
    let x = centered.clamp(anchor.x as i64, max_x.max(anchor.x as i64)) as i32;

    (
        PhysicalSize::new(width, height),
        PhysicalPosition::new(x, y),
    )
}

fn apply_palette_frame(window: &WebviewWindow, anchor: MonitorAnchor, logical_height: f64) {
    let (size, position) = palette_frame(anchor, logical_height);
    let _ = window.set_size(size);
    let _ = window.set_position(position);
}

#[cfg(windows)]
fn force_foreground(window: &WebviewWindow) {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        keybd_event, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP, VK_MENU,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, GetForegroundWindow, SetForegroundWindow, ShowWindow, SW_SHOW,
    };

    if let Ok(hwnd) = window.hwnd() {
        // WebView2 + global-hotkey activation can be blocked by the Windows foreground lock.
        // Tauri already calls SetForegroundWindow; tapping Alt satisfies the lock, then we
        // explicitly raise the palette and hand it foreground/focus.
        unsafe {
            if GetForegroundWindow() != hwnd {
                keybd_event(VK_MENU.0 as u8, 0, KEYBD_EVENT_FLAGS(0), 0);
                keybd_event(VK_MENU.0 as u8, 0, KEYEVENTF_KEYUP, 0);
            }
            let _ = ShowWindow(hwnd, SW_SHOW);
            let _ = BringWindowToTop(hwnd);
            let _ = SetForegroundWindow(hwnd);
        }
    }
}

#[cfg(not(windows))]
fn force_foreground(_window: &WebviewWindow) {}

fn bring_to_front(window: &WebviewWindow, app: &AppHandle, palette: bool) {
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
    force_foreground(window);
    if palette {
        app.state::<AppState>().arm_focus_grace(FOCUS_GRACE);
    }
}

/// Summons (or re-summons) the ask palette on the monitor containing the cursor.
/// Always switches to palette mode, resets the frame size and asks the frontend to reset.
pub fn summon_palette(app: &AppHandle) {
    let Some(window) = app.get_webview_window(WINDOW_LABEL) else {
        eprintln!("[wiri] main window is missing");
        return;
    };
    let state = app.state::<AppState>();
    // Any background answer request keeps running while the palette is open; submitting a new
    // question cancels the previous request when it starts.
    state.set_mode(ViewMode::Palette);

    let anchor = active_anchor(&window);
    state.set_anchor(Some(anchor));

    let _ = window.set_resizable(false);
    let _ = window.set_min_size(None::<LogicalSize<f64>>);
    let _ = window.set_always_on_top(true);
    let _ = window.set_skip_taskbar(true);
    apply_palette_frame(&window, anchor, PALETTE_INITIAL_HEIGHT);

    bring_to_front(&window, app, true);
    let _ = app.emit(EVENT_PALETTE_SUMMON, ());
}

/// Opens the answer card for a notification click. The answer is loaded from saved history by id
/// (captured in the toast payload); if no id is available the newest entry is used. If the entry
/// no longer exists (deleted or cleared), Settings opens so History is visible instead.
pub fn open_answer(app: &AppHandle, history_id: Option<&str>) {
    let state = app.state::<AppState>();
    let Some(entry) = state.history_entry(history_id) else {
        open_settings(app);
        return;
    };
    let Some(window) = app.get_webview_window(WINDOW_LABEL) else {
        eprintln!("[wiri] main window is missing");
        return;
    };

    // Answer mode ignores window blur so clicking away does not close the answer; the explicit X
    // (or Esc / the hotkey) dismisses it.
    state.set_mode(ViewMode::Answer);
    let anchor = active_anchor(&window);
    state.set_anchor(Some(anchor));

    let _ = window.set_resizable(false);
    let _ = window.set_min_size(None::<LogicalSize<f64>>);
    let _ = window.set_always_on_top(true);
    let _ = window.set_skip_taskbar(true);
    apply_palette_frame(&window, anchor, ANSWER_INITIAL_HEIGHT);

    bring_to_front(&window, app, true);
    let _ = app.emit(EVENT_SHOW_ANSWER, entry);
}

/// Opens the compact palette-sized window for a history chat session. Answer mode keeps it open
/// on focus loss, matching the answer card.
pub fn open_chat(app: &AppHandle) {
    let Some(window) = app.get_webview_window(WINDOW_LABEL) else {
        eprintln!("[wiri] main window is missing");
        return;
    };
    let state = app.state::<AppState>();
    state.set_mode(ViewMode::Answer);
    let anchor = active_anchor(&window);
    state.set_anchor(Some(anchor));

    let _ = window.set_resizable(false);
    let _ = window.set_min_size(None::<LogicalSize<f64>>);
    let _ = window.set_always_on_top(true);
    let _ = window.set_skip_taskbar(true);
    apply_palette_frame(&window, anchor, CHAT_INITIAL_HEIGHT);

    bring_to_front(&window, app, true);
}

/// Called by the frontend whenever the card's measured height changes.
pub fn resize_palette(app: &AppHandle, height: f64) {
    let state = app.state::<AppState>();
    if !matches!(state.mode(), ViewMode::Palette | ViewMode::Answer) {
        return;
    }
    let Some(window) = app.get_webview_window(WINDOW_LABEL) else {
        return;
    };
    if !window.is_visible().unwrap_or(false) {
        return;
    }
    let anchor = state.anchor().unwrap_or_else(|| active_anchor(&window));
    apply_palette_frame(&window, anchor, height);
}

/// Opens the larger, resizable settings view centered on the active monitor.
pub fn open_settings(app: &AppHandle) {
    let Some(window) = app.get_webview_window(WINDOW_LABEL) else {
        return;
    };
    let state = app.state::<AppState>();

    // Clicking tray → Settings while settings are already in front should just focus them
    // instead of discarding unsaved edits by reloading the view.
    if window.is_visible().unwrap_or(false) && state.mode() == ViewMode::Settings {
        bring_to_front(&window, app, false);
        return;
    }

    // Opening Settings does not cancel a pending background answer; it will still notify.
    state.set_mode(ViewMode::Settings);
    state.set_anchor(None);

    let anchor = active_anchor(&window);
    let scale = anchor.scale_factor;
    let width = (SETTINGS_WIDTH * scale).round() as u32;
    let height = (SETTINGS_HEIGHT * scale).round() as u32;
    let x = anchor.x as i64 + (anchor.width as i64 - width as i64) / 2;
    let y = anchor.y as i64 + ((anchor.height as i64 - height as i64) / 2).max(0);

    let _ = window.set_always_on_top(false);
    let _ = window.set_skip_taskbar(false);
    let _ = window.set_resizable(true);
    let _ = window.set_maximizable(false);
    let _ = window.set_min_size(Some(LogicalSize::new(
        SETTINGS_MIN_WIDTH,
        SETTINGS_MIN_HEIGHT,
    )));
    let _ = window.set_size(PhysicalSize::new(width, height));
    let _ = window.set_position(PhysicalPosition::new(
        x.clamp(i32::MIN as i64, i32::MAX as i64) as i32,
        y.clamp(i32::MIN as i64, i32::MAX as i64) as i32,
    ));

    bring_to_front(&window, app, false);
    let _ = app.emit(
        EVENT_VIEW_CHANGED,
        ViewChangedPayload {
            view: ViewMode::Settings,
        },
    );
}

/// Hides the window (never destroys it). Background answer requests are intentionally left
/// running: dismissing the palette is how a submitted question waits for its notification.
pub fn hide_window(app: &AppHandle) {
    let state = app.state::<AppState>();
    state.set_anchor(None);
    if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
        let _ = window.hide();
        // Keep the hidden window out of the taskbar/Alt+Tab; settings re-enable it on open.
        let _ = window.set_skip_taskbar(true);
    }
    let _ = app.emit(EVENT_WINDOW_HIDDEN, ());
}

/// Global hotkey: toggles the palette, or focuses settings when they're already open.
pub fn on_hotkey(app: &AppHandle) {
    let Some(window) = app.get_webview_window(WINDOW_LABEL) else {
        return;
    };
    let state = app.state::<AppState>();
    let visible = window.is_visible().unwrap_or(false);
    match (visible, state.mode()) {
        (true, ViewMode::Palette | ViewMode::Answer) => hide_window(app),
        (true, ViewMode::Settings) => bring_to_front(&window, app, false),
        (false, _) => summon_palette(app),
    }
}

/// Left-click on the tray icon: summon the palette, or hide the palette / focus settings.
pub fn on_tray_left_click(app: &AppHandle) {
    let Some(window) = app.get_webview_window(WINDOW_LABEL) else {
        return;
    };
    let state = app.state::<AppState>();
    let visible = window.is_visible().unwrap_or(false);
    if !visible && state.take_recent_blur_hide(Duration::from_millis(350)) {
        // The click that moved focus to the tray already hid the palette. Treat this as the
        // same toggle gesture instead of instantly re-summoning.
        return;
    }
    match (visible, state.mode()) {
        (true, ViewMode::Palette | ViewMode::Answer) => hide_window(app),
        (true, ViewMode::Settings) => bring_to_front(&window, app, false),
        (false, _) => summon_palette(app),
    }
}

/// Window focus loss = click outside. Only palette mode auto-hides; answer cards and settings stay
/// open until dismissed explicitly (X, Esc, hotkey/tray toggle).
pub fn on_window_blur(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.is_quitting() || state.mode() != ViewMode::Palette || state.in_focus_grace() {
        return;
    }
    let Some(window) = app.get_webview_window(WINDOW_LABEL) else {
        return;
    };
    if window.is_visible().unwrap_or(false) {
        state.mark_blur_hide();
        hide_window(app);
    }
}

pub fn quit_app(app: &AppHandle) {
    let state = app.state::<AppState>();
    state.set_quitting();
    state.cancel_active();
    app.exit(0);
}

pub fn apply_autostart(app: &AppHandle, enabled: bool) -> Result<(), String> {
    let launcher = app.autolaunch();
    let result = if enabled {
        launcher.enable()
    } else {
        launcher.disable()
    };
    result.map_err(|err| format!("Couldn't update “Start with Windows”: {err}"))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutostartChanged {
    pub enabled: bool,
    pub error: Option<String>,
}

/// Applies a launch-at-login change from the tray menu, persists it and keeps the tray
/// checkmark and any open Settings view in sync. Rolls back the OS setting if saving fails.
pub fn set_launch_at_login(app: &AppHandle, enabled: bool) -> Result<Settings, String> {
    let state = app.state::<AppState>();
    let current = state.settings();
    if current.launch_at_login == enabled {
        sync_autostart_check(app, enabled);
        return Ok(current);
    }

    let mut next = current.clone();
    next.launch_at_login = enabled;
    let next = next.validate()?;

    apply_autostart(app, enabled)?;
    if let Err(err) = next.save(app) {
        let _ = apply_autostart(app, current.launch_at_login);
        sync_autostart_check(app, current.launch_at_login);
        return Err(err);
    }

    state.replace_settings(next.clone());
    sync_autostart_check(app, enabled);
    Ok(next)
}

/// Writes the tray checkmark without firing its menu event.
pub fn sync_autostart_check(app: &AppHandle, enabled: bool) {
    if let Some(tray) = app.try_state::<crate::tray::TrayMenuState>() {
        let _ = tray.autostart_item.set_checked(enabled);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn anchor() -> MonitorAnchor {
        MonitorAnchor {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
            scale_factor: 1.0,
        }
    }

    #[test]
    fn palette_is_centered_near_the_top() {
        let (size, position) = palette_frame(anchor(), 400.0);
        assert_eq!(size.width, 720);
        assert_eq!(size.height, 400);
        assert_eq!(position.x, 600);
        assert!(position.y > 40 && position.y < 120);

        let (_, tiny) = palette_frame(anchor(), 10.0);
        assert!(tiny.y + 96 <= 200);
    }

    #[test]
    fn palette_frame_respects_scaling_and_secondary_monitors() {
        let secondary = MonitorAnchor {
            x: -2560,
            y: 180,
            width: 2560,
            height: 1440,
            scale_factor: 1.5,
        };
        let (size, position) = palette_frame(secondary, 300.0);
        assert_eq!(size.width, 1080);
        assert_eq!(size.height, 450);
        // Centered on x = -2560..0, below the monitor's top edge.
        assert_eq!(position.x, -2560 + (2560 - 1080) / 2);
        assert!(position.y > 180 && position.y < 300);
    }

    #[test]
    fn palette_frame_clamps_absurd_heights() {
        let (size, _) = palette_frame(anchor(), 50_000.0);
        assert_eq!(size.height, PALETTE_MAX_HEIGHT as u32);
        let (size, _) = palette_frame(anchor(), f64::NAN);
        assert_eq!(size.height, PALETTE_INITIAL_HEIGHT as u32);
    }
}
