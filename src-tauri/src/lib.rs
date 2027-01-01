// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/

use std::path::{Path, PathBuf};

use tauri_plugin_sql::{Migration, MigrationKind};

// Must match `identifier` in tauri.conf.json — used only to locate the app
// data dir *before* the Tauri builder (and therefore the SQL plugin's
// preloaded stories.db connection) starts, so a staged restore can be
// swapped in underneath it. Desktop targets only.
const APP_IDENTIFIER: &str = "com.normanjames.storiesbynj";

fn manual_app_data_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    return std::env::var_os("APPDATA").map(|v| PathBuf::from(v).join(APP_IDENTIFIER));

    #[cfg(target_os = "macos")]
    return std::env::var_os("HOME").map(|v| {
        PathBuf::from(v)
            .join("Library/Application Support")
            .join(APP_IDENTIFIER)
    });

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
            if !xdg.is_empty() {
                return Some(PathBuf::from(xdg).join(APP_IDENTIFIER));
            }
        }
        return std::env::var_os("HOME")
            .map(|h| PathBuf::from(h).join(".local/share").join(APP_IDENTIFIER));
    }

    #[allow(unreachable_code)]
    None
}

/// If a previous session staged a restore (`stories.db.restore` beside the
/// live database), swap it in now — before any SQLite connection exists.
/// The live `-wal`/`-shm` sidecars are removed too: leaving them behind
/// would let SQLite replay the *old* database's recent transactions onto
/// the restored file (the failure seen in the manual restore test).
fn apply_staged_restore() {
    let Some(dir) = manual_app_data_dir() else {
        return;
    };
    let staged = dir.join("stories.db.restore");
    if !staged.is_file() {
        return;
    }
    for suffix in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(dir.join(format!("stories.db{suffix}")));
    }
    match std::fs::rename(&staged, dir.join("stories.db")) {
        Ok(()) => eprintln!("[stories] staged restore applied"),
        Err(e) => eprintln!("[stories] staged restore failed: {e}"),
    }
}

/// Stages a backup for restoration on next launch: copies
/// `$APPDATA/backups/<backup_name>` to `$APPDATA/stories.db.restore` after
/// strict basename validation, so the frontend can never point this at an
/// arbitrary path. The actual swap happens in `apply_staged_restore()`,
/// before the SQL pool opens — replacing a live database file under a
/// running pool is not safe, which is why restore always finishes with an
/// app restart.
#[tauri::command]
fn stage_restore(app: tauri::AppHandle, backup_name: String) -> Result<(), String> {
    use tauri::Manager;

    let is_basename = Path::new(&backup_name)
        .file_name()
        .and_then(|n| n.to_str())
        == Some(backup_name.as_str());
    if backup_name.is_empty() || !is_basename || !backup_name.ends_with(".db") {
        return Err("Invalid backup name".to_string());
    }

    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Could not resolve app data dir: {e}"))?;
    let source = dir.join("backups").join(&backup_name);
    if !source.is_file() {
        return Err(format!("Backup not found: {backup_name}"));
    }

    let staged = dir.join("stories.db.restore");
    let tmp = dir.join("stories.db.restore.tmp");
    std::fs::copy(&source, &tmp).map_err(|e| format!("Copying backup failed: {e}"))?;
    let _ = std::fs::remove_file(&staged);
    std::fs::rename(&tmp, &staged).map_err(|e| format!("Staging restore failed: {e}"))?;
    Ok(())
}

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
        Migration {
            version: 3,
            description: "project_document_management",
            sql: include_str!("../migrations/0003_project_document_management.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 4,
            description: "document_folders",
            sql: include_str!("../migrations/0004_document_folders.sql"),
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
    // Before Builder::default(): the SQL plugin preloads stories.db during
    // builder initialization, so a staged restore must land before this.
    apply_staged_restore();

    tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(
            tauri_plugin_sql::Builder::new()
                .add_migrations("sqlite:stories.db", migrations())
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![greet, stage_restore])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
