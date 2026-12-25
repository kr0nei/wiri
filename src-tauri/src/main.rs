// Prevents an additional console window from appearing alongside Wiri on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    wiri_lib::run()
}
