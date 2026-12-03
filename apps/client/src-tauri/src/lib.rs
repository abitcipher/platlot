//! Desktop and mobile shell. The app itself is the web client in apps/client:
//! it keeps its data in PGlite (IndexedDB inside the webview's profile), so
//! the shell needs no commands of its own yet. Sync will talk to the server
//! over HTTP from the web code, the same way the browser version does.

use tauri_plugin_log::{Target, TargetKind};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Logs from Rust and from the webview (see src/lib/desktop-log.ts) go to
        // stdout and to platlot.log in the app's log directory.
        .plugin(
            tauri_plugin_log::Builder::new()
                .targets([
                    Target::new(TargetKind::Stdout),
                    Target::new(TargetKind::LogDir { file_name: Some("platlot".into()) }),
                ])
                .level(log::LevelFilter::Info)
                .build(),
        )
        .run(tauri::generate_context!())
        .expect("error while running the Platlot desktop app");
}
