mod commands;
mod history;
mod hotkey;
mod llm;
mod notifications;
mod opencode;
mod secrets;
mod settings;
mod state;
mod tray;
mod usage;
mod windows;

use tauri::{AppHandle, Manager, WindowEvent};
use tauri_plugin_global_shortcut::ShortcutState;

use crate::settings::Settings;
use crate::state::AppState;

pub const EVENT_ASK_CHUNK: &str = "ask-chunk";
pub const EVENT_ASK_ACTIVITY: &str = "ask-activity";
pub const EVENT_ASK_ENGINE: &str = "ask-engine";
pub const EVENT_SHOW_ANSWER: &str = "show-answer";
pub const EVENT_PALETTE_SUMMON: &str = "palette-summon";
pub const EVENT_VIEW_CHANGED: &str = "view-changed";
pub const EVENT_WINDOW_HIDDEN: &str = "window-hidden";
pub const EVENT_AUTOSTART_CHANGED: &str = "autostart-changed";
pub const EVENT_THEME_CHANGED: &str = "theme-changed";

fn show_on_start_requested() -> bool {
    std::env::args().any(|arg| arg == "--show")
        || std::env::var("WIRI_SHOW_ON_START")
            .map(|value| matches!(value.as_str(), "1" | "true" | "TRUE" | "yes"))
            .unwrap_or(false)
}

fn handle_second_instance(app: &AppHandle, args: Vec<String>) {
    if args.iter().any(|arg| arg == "--settings") {
        windows::open_settings(app);
    } else {
        windows::summon_palette(app);
    }
}

pub fn run() {
    tauri::Builder::default()
        // The single-instance plugin must be registered first so a second launch forwards
        // its arguments to the running instance instead of starting another tray icon.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            handle_second_instance(app, args);
        }))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state == ShortcutState::Pressed {
                        windows::on_hotkey(app);
                    }
                })
                .build(),
        )
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--hidden"]),
        ))
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![
            commands::get_settings,
            commands::save_settings,
            commands::set_api_key,
            commands::clear_api_key,
            commands::get_history,
            commands::update_history_answer,
            commands::delete_history_entry,
            commands::clear_history,
            commands::get_usage,
            commands::reset_usage,
            commands::frontend_ready,
            commands::ask,
            commands::ask_in_background,
            commands::cancel_request,
            commands::set_answer_open,
            commands::hide_window,
            commands::open_settings,
            commands::close_settings,
            commands::open_chat_window,
            commands::set_palette_height,
            commands::copy_text,
            commands::open_external,
            commands::start_dragging,
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            let loaded = Settings::load(&handle);
            let history = history::HistoryStore::load(&handle);
            let usage = usage::UsageStore::load(&handle);
            let http = llm::build_http_client().map_err(std::io::Error::other)?;

            app.manage(AppState::new(loaded.clone(), http, history, usage));

            // Register the persisted global shortcut. If another app already owns it, Wiri
            // still starts (tray works) and Settings shows the registration error.
            if let Err(err) = hotkey::register_initial(&handle, &loaded.hotkey) {
                eprintln!("[wiri] {err}");
                app.state::<AppState>().set_hotkey_error(Some(err));
            }

            // Refresh the autostart entry so upgrades pointing at a new executable path work.
            if loaded.launch_at_login {
                if let Err(err) = windows::apply_autostart(&handle, true) {
                    eprintln!("[wiri] {err}");
                }
            }

            tray::create_tray(&handle)?;
            // Registered after plugin setup so the notification state exists; clicking an answer
            // toast reopens that answer in the answer card.
            notifications::register_click_handler(&handle);

            let args: Vec<String> = std::env::args().collect();
            if args.iter().any(|arg| arg == "--settings") {
                windows::open_settings(&handle);
            } else if show_on_start_requested() {
                // Wait until the frontend has registered its listeners before showing.
                app.state::<AppState>().set_pending_show();
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != windows::WINDOW_LABEL {
                return;
            }
            let app = window.app_handle();
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    // Closing the window only hides it; tray → Quit is the only way to exit.
                    if !app.state::<AppState>().is_quitting() {
                        api.prevent_close();
                        windows::hide_window(app);
                    }
                }
                WindowEvent::Focused(false) => windows::on_window_blur(app),
                _ => {}
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running Wiri");
}
