// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/

use tauri_plugin_sql::{Migration, MigrationKind};

/// Migrations for the local-first vault.
///
/// Registered in Rust (not client-side) so they run atomically at startup,
/// before any frontend query. All migrations execute inside one transaction
/// and roll back together on failure.
fn migrations() -> Vec<Migration> {
    vec![
        Migration {
            version: 1,
            description: "core_text_engine",
            sql: include_str!("../migrations/0001_core.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 2,
            description: "storyboard",
            sql: include_str!("../migrations/0002_storyboard.sql"),
            kind: MigrationKind::Up,
        },
    ]
}

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(
            tauri_plugin_sql::Builder::new()
                .add_migrations("sqlite:stories.db", migrations())
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![greet])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
