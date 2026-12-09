//! Your Mac is all about you: a read-only desktop viewer for the personal knowledge
//! graph macOS keeps in `~/Library/IntelligencePlatform`.
//!
//! The web UI in `../web` calls the commands below. They only ever read, and
//! the app makes no network requests.

mod graph;

use graph::ViewerError;
use serde_json::Value;
use std::path::PathBuf;

/// The folder to read. `PERSONAL_GRAPH_ROOT` overrides it, for a copy or a backup.
fn root() -> PathBuf {
    if let Some(path) = std::env::var_os("PERSONAL_GRAPH_ROOT") {
        return PathBuf::from(path);
    }
    let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default();
    home.join("Library/IntelligencePlatform")
}

#[tauri::command(async)]
fn load_graph() -> Result<graph::Graph, ViewerError> {
    graph::load_graph(&root())
}

#[tauri::command(async)]
fn list_databases() -> Result<Value, ViewerError> {
    graph::list_databases(&root())
}

#[tauri::command(async)]
fn read_table(
    db: String,
    table: String,
    offset: Option<u32>,
    limit: Option<u32>,
    q: Option<String>,
) -> Result<Value, ViewerError> {
    graph::read_table(&root(), &db, &table, offset.unwrap_or(0), limit.unwrap_or(100), q.as_deref().unwrap_or(""))
}

/// Opens System Settings at Privacy & Security → Full Disk Access.
#[tauri::command]
fn open_privacy_settings() -> Result<(), String> {
    std::process::Command::new("/usr/bin/open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles")
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![load_graph, list_databases, read_table, open_privacy_settings])
        .run(tauri::generate_context!())
        .expect("error while running the app");
}
