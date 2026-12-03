//! Desktop and mobile shell. The app itself is the web client in apps/client:
//! it keeps its data in PGlite (IndexedDB inside the webview's profile), so
//! the shell needs no commands of its own yet. Sync will talk to the server
//! over HTTP from the web code, the same way the browser version does.

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running the Platlot desktop app");
}
