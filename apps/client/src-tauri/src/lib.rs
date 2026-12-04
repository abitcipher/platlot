//! Desktop and mobile shell. The app itself is the web client in apps/client:
//! it keeps its data in PGlite (IndexedDB inside the webview's profile), so
//! the shell needs no commands of its own yet. Sync will talk to the server
//! over HTTP from the web code, the same way the browser version does.

use tauri::plugin::{Builder as PluginBuilder, TauriPlugin};
use tauri::{Runtime, Url};
use tauri_plugin_log::{Target, TargetKind};

/// Whether `url` belongs to the app itself: its pages (tauri://localhost,
/// http://tauri.localhost on Windows, the dev server on localhost), IPC, and
/// in-page documents such as the offer preview (about:srcdoc, data:, blob:).
fn is_app_url(url: &Url) -> bool {
    match url.scheme() {
        "tauri" | "asset" | "ipc" | "about" | "data" | "blob" => true,
        "http" | "https" => matches!(
            url.host_str(),
            Some(
                "localhost" | "127.0.0.1" | "tauri.localhost" | "ipc.localhost" | "asset.localhost"
            )
        ),
        _ => false,
    }
}

/// The window never leaves the app: a link the web code did not catch (see
/// apps/client/src/lib/external-links.ts) would otherwise replace the app with
/// a blank "URL can't be shown" page and no way back. Such links open in the
/// system's browser, dialer or mail client instead.
fn keep_app_in_window<R: Runtime>() -> TauriPlugin<R> {
    PluginBuilder::new("app-navigation")
        .on_navigation(|_, url| {
            if is_app_url(url) {
                return true;
            }
            if let Err(err) = tauri_plugin_opener::open_url(url.as_str(), None::<&str>) {
                log::warn!("cannot open {url}: {err}");
            }
            false
        })
        .build()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // External links (maps, phones, mail) open in the system's own apps.
        .plugin(tauri_plugin_opener::init())
        .plugin(keep_app_in_window())
        // Logs from Rust and from the webview (see src/lib/desktop-log.ts) go to
        // stdout and to platlot.log in the app's log directory.
        .plugin(
            tauri_plugin_log::Builder::new()
                .targets([
                    Target::new(TargetKind::Stdout),
                    Target::new(TargetKind::LogDir {
                        file_name: Some("platlot".into()),
                    }),
                ])
                .level(log::LevelFilter::Info)
                .build(),
        )
        .run(tauri::generate_context!())
        .expect("error while running the Platlot desktop app");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app(url: &str) -> bool {
        is_app_url(&Url::parse(url).unwrap())
    }

    #[test]
    fn app_pages_stay_and_everything_else_leaves() {
        for url in [
            "tauri://localhost/",
            "http://tauri.localhost/",
            "http://localhost:5173/",
            "about:srcdoc",
            "blob:http://localhost:5173/x",
        ] {
            assert!(app(url), "{url} should stay in the window");
        }
        for url in [
            "tel:+380504629382",
            "mailto:a@b.ua",
            "https://maps.google.com/?q=1",
            "http://example.com/",
        ] {
            assert!(!app(url), "{url} should open outside the app");
        }
    }
}
