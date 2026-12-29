mod commands;

#[cfg(target_os = "macos")]
mod macos_fullscreen;

#[cfg(desktop)]
use tauri::Manager;

#[cfg(any(target_os = "macos", target_os = "windows"))]
use tauri::{
    Emitter,
    menu::{Menu, MenuItem, MenuItemKind, Submenu},
};

#[cfg(any(target_os = "macos", target_os = "windows"))]
const QUIT_MENU_ID: &str = "lore-quit";
#[cfg(any(target_os = "macos", target_os = "windows"))]
const QUIT_REQUESTED_EVENT: &str = "lore://quit-requested";

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn find_quit_item<R: tauri::Runtime>(
    submenu: &Submenu<R>,
) -> tauri::Result<Option<(Submenu<R>, usize, String)>> {
    let items = submenu.items()?;
    for (index, item) in items.iter().enumerate().rev() {
        match item {
            MenuItemKind::Predefined(predefined) => {
                let label = predefined.text()?;
                if is_quit_label(&label) {
                    return Ok(Some((submenu.clone(), index, label)));
                }
            }
            MenuItemKind::Submenu(nested) => {
                if let Some(found) = find_quit_item(nested)? {
                    return Ok(Some(found));
                }
            }
            _ => {}
        }
    }
    Ok(None)
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn find_quit_in_menu<R: tauri::Runtime>(
    menu: &Menu<R>,
) -> tauri::Result<Option<(Submenu<R>, usize, String)>> {
    for item in menu.items()?.iter().rev() {
        if let MenuItemKind::Submenu(submenu) = item
            && let Some(found) = find_quit_item(submenu)?
        {
            return Ok(Some(found));
        }
    }
    Ok(None)
}

/// Swap the predefined Quit item for one that asks the WebView to flush first.
/// The predefined item calls `terminate:` on macOS and `PostQuitMessage` on
/// Windows, so it would bypass the guard. The default menu layout is discovered
/// at runtime instead of assumed; if no matching item exists the default menu
/// is kept and a warning is logged, so an upstream Tauri menu change degrades
/// the guard rather than crashing startup.
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn replace_quit_item<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    menu: &Menu<R>,
) -> tauri::Result<bool> {
    let Some((parent, index, label)) = find_quit_in_menu(menu)? else {
        return Ok(false);
    };
    // Preserve the platform's native accelerator: Cmd+Q on macOS, none on Windows.
    #[cfg(target_os = "macos")]
    let accelerator = Some("CmdOrCtrl+Q");
    #[cfg(target_os = "windows")]
    let accelerator: Option<&str> = None;
    let item = MenuItem::with_id(app, QUIT_MENU_ID, label, true, accelerator)?;
    let previous = parent.remove_at(index)?;
    if let Err(err) = parent.insert(&item, index) {
        if let Some(previous) = previous
            && let Err(restore_err) = parent.insert(&previous, index)
        {
            log::warn!("failed to restore native Quit menu item: {restore_err}");
        }
        return Err(err);
    }
    Ok(true)
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn build_menu<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<Menu<R>> {
    let menu = Menu::default(app)?;
    match replace_quit_item(app, &menu) {
        Ok(true) => {}
        Ok(false) => {
            log::warn!("default menu has no predefined Quit item; native Quit bypasses flush");
        }
        Err(err) => {
            log::warn!("failed to replace native Quit menu item: {err}");
        }
    }
    Ok(menu)
}

#[cfg(target_os = "macos")]
fn is_quit_label(label: &str) -> bool {
    label == "Quit" || label.starts_with("Quit ")
}

#[cfg(target_os = "windows")]
fn is_quit_label(label: &str) -> bool {
    matches!(label, "&Exit" | "Exit" | "&Quit" | "Quit")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .manage(commands::search::SearchState::default())
        .plugin(tauri_plugin_log::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init());
    #[cfg(not(saf_spike))]
    let builder = builder.manage(commands::data::WatchState::default());

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    let builder = builder.menu(build_menu).on_menu_event(|app, event| {
        if event.id() == QUIT_MENU_ID {
            let _ = app.emit(QUIT_REQUESTED_EVENT, ());
        }
    });

    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
    }));

    // Tauri 2 keeps a single setup hook per app; a later `.setup` call replaces this
    // one, so anything else that has to run at startup goes into the same closure.
    #[cfg(target_os = "macos")]
    let builder = builder.setup(|app| {
        macos_fullscreen::install(app.handle());
        Ok(())
    });

    #[cfg(saf_spike)]
    let builder = builder
        .plugin(commands::saf::android::plugin())
        .invoke_handler(tauri::generate_handler![
            commands::saf::android::pick_mobile_vault,
            commands::saf::android::saf_probe,
            commands::saf::android::pick_local_archive,
            commands::saf::android::keep_local_archive,
            commands::saf::android::release_local_preview,
            commands::saf::android::list_local_recovery,
            commands::saf::android::inspect_local_recovery,
            commands::saf::android::export_local_recovery,
            commands::saf::android::backup_local_archive,
            commands::saf::android::remove_local_archive,
            commands::search::search_query,
            commands::saf::android::scan_vault,
            commands::saf::android::open_file,
            commands::saf::android::read_document_image,
            commands::saf::android::save_file,
            commands::saf::android::register_vault,
            commands::saf::android::read_recovery,
            commands::saf::android::write_recovery,
            commands::saf::android::clear_recovery,
            commands::saf::android::source_token,
            commands::saf::android::mutate_vault,
            commands::saf::android::check_local_operation,
            commands::fonts::import_font,
            commands::fonts::read_font,
            commands::fonts::remove_font,
            commands::mods::list_mods,
            commands::mods::read_mod_file
        ]);

    #[cfg(not(saf_spike))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        #[cfg(target_os = "macos")]
        commands::discard_marked_text,
        commands::search::search_index,
        commands::search::search_query,
        commands::vault::scan_vault,
        commands::vault::open_file,
        commands::vault::read_document_image,
        commands::vault::save_file,
        commands::vault::pick_mobile_vault,
        commands::data::register_vault,
        commands::data::read_recovery,
        commands::data::write_recovery,
        commands::data::clear_recovery,
        commands::data::start_watching,
        commands::data::stop_watching,
        commands::library::source_token,
        commands::library::mutate_vault,
        commands::data::list_drafts,
        commands::data::inspect_draft,
        commands::data::pending_rename,
        commands::data::reconcile_rename,
        commands::data::abandon_rename,
        commands::data::list_rename_abandons,
        commands::fonts::import_font,
        commands::fonts::read_font,
        commands::fonts::remove_font,
        commands::mods::list_mods,
        commands::mods::read_mod_file
    ]);
    builder
        .run(tauri::generate_context!())
        .expect("error while running Lore");
}

#[cfg(all(test, any(target_os = "macos", target_os = "windows")))]
mod tests {
    use super::*;

    #[test]
    fn recognizes_platform_quit_labels() {
        #[cfg(target_os = "macos")]
        {
            assert!(is_quit_label("Quit"));
            assert!(is_quit_label("Quit Lore"));
            assert!(!is_quit_label("Close"));
        }
        #[cfg(target_os = "windows")]
        {
            assert!(is_quit_label("&Exit"));
            assert!(is_quit_label("Exit"));
            assert!(is_quit_label("&Quit"));
            assert!(is_quit_label("Quit"));
            assert!(!is_quit_label("Close"));
        }
    }
}
