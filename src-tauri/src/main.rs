use rfd::AsyncFileDialog;
use std::{io::Write, path::Path, sync::Mutex};
use tauri::{Manager, State};
use vault::{Document, Library, Snapshot, Tab, Vault};
mod export;
mod images;
mod library;
mod names;
mod runtime;
mod storage;
mod vault;

type Data<'a> = State<'a, Mutex<Vault>>;
fn data<'a>(state: &'a Data<'_>) -> Result<std::sync::MutexGuard<'a, Vault>, String> {
    state
        .lock()
        .map_err(|_| "文件服务已停止，请另存备份并重启".into())
}

fn check_path(path: &Path) -> Result<(), String> {
    match path.extension().and_then(|ext| ext.to_str()) {
        Some(ext) if ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("markdown") => {
            Ok(())
        }
        _ => Err("请选择 .md 或 .markdown 文件".into()),
    }
}

fn write_copy(path: &Path, text: &str) -> Result<(), String> {
    let _guard = storage::guard(path)?;
    publish_copy(path, text.as_bytes())
}

fn publish_copy(path: &Path, bytes: &[u8]) -> Result<(), String> {
    publish_with(path, |file| file.write_all(bytes))
}

fn publish_with(
    path: &Path,
    write: impl FnOnce(&mut std::fs::File) -> std::io::Result<()>,
) -> Result<(), String> {
    let parent = path.parent().ok_or("无效目录")?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    write(tmp.as_file_mut())
        .and_then(|_| tmp.as_file().sync_all())
        .map_err(|e| format!("写入临时文件失败：{e}"))?;
    tmp.persist_noclobber(path).map_err(|e| {
        if e.error.kind() == std::io::ErrorKind::AlreadyExists {
            "文件已存在。请使用新文件名，不会覆盖已有文件。".to_string()
        } else {
            format!("创建副本失败：{}", e.error)
        }
    })?;
    Ok(())
}

fn picker() -> AsyncFileDialog {
    AsyncFileDialog::new().add_filter("Markdown", &["md", "markdown"])
}

#[tauri::command]
async fn open_document(state: Data<'_>) -> Result<Option<Document>, String> {
    let Some(file) = picker().set_title("打开 Markdown 文件").pick_file().await else {
        return Ok(None);
    };
    data(&state)?.open_path(file.path()).map(Some)
}

#[tauri::command]
async fn save_copy(state: Data<'_>, text: String, bind: bool) -> Result<Option<Document>, String> {
    let Some(file) = picker()
        .set_title(if bind {
            "另存为 · 请使用新文件名"
        } else {
            "导出副本 · 请使用新文件名"
        })
        .set_file_name("笔记.md")
        .save_file()
        .await
    else {
        return Ok(None);
    };
    let mut vault = data(&state)?;
    write_copy(file.path(), &text)?;
    if bind {
        vault.open_path(file.path()).map(Some)
    } else {
        Ok(Some(Document::exported(file.file_name())))
    }
}

#[tauri::command]
async fn save_document(state: Data<'_>, handle: String, text: String) -> Result<(), String> {
    data(&state)?.save(&handle, &text)
}
#[tauri::command]
async fn disk_version(state: Data<'_>, handle: String) -> Result<String, String> {
    data(&state)?.external(&handle)
}
#[tauri::command]
async fn reload_document(
    state: Data<'_>,
    handle: String,
    expected: String,
) -> Result<Document, String> {
    data(&state)?.reload(&handle, &expected)
}
#[tauri::command]
async fn release_document(state: Data<'_>, handle: String) -> Result<(), String> {
    data(&state)?.release(&handle);
    Ok(())
}
#[tauri::command]
async fn recovery(state: Data<'_>) -> Result<Library, String> {
    data(&state)?.library()
}
#[tauri::command]
async fn recent_document(state: Data<'_>, key: String) -> Result<Document, String> {
    data(&state)?.reopen(&key)
}
#[tauri::command]
async fn remember_tabs(state: Data<'_>, tabs: Vec<Tab>) -> Result<(), String> {
    data(&state)?.tabs(tabs)
}
#[tauri::command]
async fn forget_recent(state: Data<'_>, key: String) -> Result<(), String> {
    data(&state)?.forget(&key)
}
#[tauri::command]
async fn checkpoint(
    state: Data<'_>,
    key: String,
    document: Option<String>,
    name: String,
    text: String,
    base: String,
    review: bool,
) -> Result<u64, String> {
    data(&state)?.checkpoint(&key, document, name, &text, &base, review)
}
#[tauri::command]
async fn discard_draft(state: Data<'_>, key: String) -> Result<(), String> {
    data(&state)?.discard(&key)
}
#[tauri::command]
async fn history(state: Data<'_>, key: String) -> Result<Vec<Snapshot>, String> {
    data(&state)?.history(&key)
}
#[tauri::command]
async fn clear_history(state: Data<'_>, key: String) -> Result<(), String> {
    data(&state)?.clear_history(&key)
}

#[cfg(test)]
fn oss_fixture() -> bool {
    std::env::var_os("OMV_OSS_READ_ONLY").is_some() || oss_write_fixture()
}

#[cfg(test)]
fn oss_write_fixture() -> bool {
    std::env::var_os("OMV_OSS_READ_ONLY").is_none()
        && matches!(
            std::env::var("OMV_OSS_TEST_WRITE").as_deref(),
            Ok("omv-test" | "omv-test-pair")
        )
}

fn main() {
    runtime::check();
    let builder = tauri::Builder::default();
    #[cfg(test)]
    let builder = builder.any_thread().on_page_load(|webview, payload| {
        if oss_fixture()
            && webview.label() == "main"
            && matches!(payload.event(), tauri::webview::PageLoadEvent::Finished)
        {
            let mode = if oss_write_fixture() { "true" } else { "false" };
            webview
                .eval(include_str!("../../tests/s3/oss-open.js").replace("/*write*/false", mode))
                .expect("open isolated settings");
        }
    });
    builder
        .setup(|app| {
            let dir = app.path().app_local_data_dir()?.join("recovery-v1");
            // The desktop harness runs with a unique private profile.
            let dir = match std::env::var("OMV_TEST_PROFILE")
                .ok()
                .and_then(|s| uuid::Uuid::parse_str(&s).ok())
            {
                Some(id) => std::env::temp_dir().join(format!("omv-test-{id}")),
                None => dir,
            };
            app.manage(library::exchange::Exchange::default());
            app.manage(library::Books::new(dir.clone()));
            app.manage(Mutex::new(Vault::new(dir).map_err(std::io::Error::other)?));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            library::exchange::ui::exchange,
            open_document,
            save_copy,
            export::layout,
            export::save_export,
            save_document,
            disk_version,
            reload_document,
            release_document,
            recovery,
            recent_document,
            remember_tabs,
            forget_recent,
            checkpoint,
            discard_draft,
            history,
            clear_history,
            library::begin_workspace_session,
            library::workspaces,
            library::git::git_runtime,
            library::dav::git_settings::git_settings,
            library::dav::git_settings::preview::git_preview,
            library::dav::webdav_settings,
            library::dav::s3::settings::s3_settings,
            library::dav::webdav_inspect,
            library::dav::workspace::webdav_sync,
            library::dav::workspace::webdav_signal,
            library::choose_library,
            library::manage_library,
            library::scan_library,
            library::cancel_scan,
            library::open_node,
            library::search_library,
            library::organize::organize,
            library::index::begin_index,
            library::index::sync_index,
            library::index::index_progress,
            library::joplin::link_report,
            library::citations::reference,
            library::operations::import_trash,
            library::remember_library,
            library::members::library_io,
            library::attachments::attachment,
            library::operations::plan_change,
            library::operations::apply_change,
            library::operations::list_trash,
            library::close_library
        ])
        .run(tauri::generate_context!())
        .expect("启动失败");
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn exact_bytes_and_no_overwrite() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("中文 副本.MD");
        let text = "\u{feff}# 测试\r\n\r\n**中文** $x$";
        write_copy(&path, text).unwrap();
        assert!(write_copy(&path, "覆盖").is_err());
        assert_eq!(storage::read(&path).unwrap().1, text);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn partial_export_denial_disk_full_and_target_race() {
        for ext in ["md", "png", "pdf", "html"] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join(format!("测试 副本.{ext}"));
            for code in [5, 112] {
                let result = publish_with(&path, |file| {
                    file.write_all(b"partial")?;
                    Err(std::io::Error::from_raw_os_error(code))
                });
                assert!(result.is_err());
                assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
            }
            let result = publish_with(&path, |file| {
                file.write_all(b"copy")?;
                fs::write(&path, b"concurrent")
            });
            assert!(result.is_err());
            assert_eq!(fs::read(&path).unwrap(), b"concurrent");
            assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        }
    }

    #[test]
    fn reject_non_markdown_and_invalid_utf8() {
        let dir = tempfile::tempdir().unwrap();
        assert!(write_copy(&dir.path().join("note.js"), "").is_err());
        let path = dir.path().join("bad.md");
        fs::write(&path, [0xff]).unwrap();
        assert!(storage::read(&path).is_err());
    }
}
