use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

use crate::state::AppState;
use crate::windows::{self, AutostartChanged};
use crate::EVENT_AUTOSTART_CHANGED;

pub const TRAY_ID: &str = "wiri-tray";

const MENU_ASK: &str = "ask";
const MENU_SETTINGS: &str = "settings";
const MENU_AUTOSTART: &str = "autostart";
const MENU_QUIT: &str = "quit";

/// Managed state holding the tray's check item so it can be updated from anywhere.
pub struct TrayMenuState {
    pub autostart_item: CheckMenuItem<tauri::Wry>,
}

pub fn create_tray(app: &AppHandle) -> tauri::Result<()> {
    let launch_enabled = app.state::<AppState>().settings().launch_at_login;

    let ask = MenuItem::with_id(app, MENU_ASK, "Ask Wiri", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, MENU_SETTINGS, "Settings…", true, None::<&str>)?;
    let autostart = CheckMenuItem::with_id(
        app,
        MENU_AUTOSTART,
        "Start with Windows",
        true,
        launch_enabled,
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, MENU_QUIT, "Quit Wiri", true, None::<&str>)?;
    let separator_one = PredefinedMenuItem::separator(app)?;
    let separator_two = PredefinedMenuItem::separator(app)?;

    let menu = Menu::with_items(
        app,
        &[
            &ask,
            &separator_one,
            &settings,
            &autostart,
            &separator_two,
            &quit,
        ],
    )?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Wiri — Ask anything")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            MENU_ASK => windows::summon_palette(app),
            MENU_SETTINGS => windows::open_settings(app),
            MENU_AUTOSTART => toggle_autostart(app),
            MENU_QUIT => windows::quit_app(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                windows::on_tray_left_click(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }
    builder.build(app)?;

    app.manage(TrayMenuState {
        autostart_item: autostart,
    });
    Ok(())
}

fn toggle_autostart(app: &AppHandle) {
    let current = app.state::<AppState>().settings().launch_at_login;
    let target = !current;
    match windows::set_launch_at_login(app, target) {
        Ok(saved) => {
            let _ = app.emit(
                EVENT_AUTOSTART_CHANGED,
                AutostartChanged {
                    enabled: saved.launch_at_login,
                    error: None,
                },
            );
        }
        Err(err) => {
            eprintln!("[wiri] {err}");
            // Restore the real state in case the OS or the tray toggled the checkmark.
            windows::sync_autostart_check(app, current);
            let _ = app.emit(
                EVENT_AUTOSTART_CHANGED,
                AutostartChanged {
                    enabled: current,
                    error: Some(err),
                },
            );
        }
    }
}
