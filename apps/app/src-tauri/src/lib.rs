mod commands;

#[cfg(desktop)]
use tauri::Manager;

#[cfg(any(target_os = "macos", target_os = "windows"))]
use tauri::{
    Emitter,
    menu::{Menu, MenuItem, MenuItemKind},
};

#[cfg(any(target_os = "macos", target_os = "windows"))]
const QUIT_MENU_ID: &str = "lore-quit";
#[cfg(any(target_os = "macos", target_os = "windows"))]
const QUIT_REQUESTED_EVENT: &str = "lore://quit-requested";

/// Replace the native desktop Quit item with one that asks the WebView to flush first.
/// The predefined item calls `terminate:` on macOS and `PostQuitMessage` on Windows,
/// so it would bypass the guard. Both default menus put it at the end of their first
/// submenu (the application menu on macOS, File on Windows); Linux has no such item.
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn build_menu<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<Menu<R>> {
    let menu = Menu::default(app)?;
    let roots = menu.items()?;
    let Some(MenuItemKind::Submenu(quit_menu)) = roots.first() else {
        panic!("default menu has no submenu to inspect for the Quit item");
    };
    let items = quit_menu.items()?;
    let Some(MenuItemKind::Predefined(quit)) = items.last() else {
        panic!("default menu does not end with a predefined Quit item");
    };
    let label = quit.text()?;
    if !is_quit_label(&label) {
        panic!("default menu's last item is not the expected Quit label: {label}");
    }
    let index = items.len() - 1;
    quit_menu.remove_at(index)?;
    // Preserve the platform's native accelerator: Cmd+Q on macOS, none on Windows.
    #[cfg(target_os = "macos")]
    let accelerator = Some("CmdOrCtrl+Q");
    #[cfg(target_os = "windows")]
    let accelerator: Option<&str> = None;
    let item = MenuItem::with_id(app, QUIT_MENU_ID, label, true, accelerator)?;
    quit_menu.append(&item)?;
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
        .plugin(tauri_plugin_log::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init());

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

    builder
        .invoke_handler(tauri::generate_handler![
            commands::vault::scan_vault,
            commands::vault::open_file,
            commands::vault::save_file,
            commands::vault::dev_vault_dir,
            commands::library::create_book,
            commands::library::create_volume,
            commands::library::create_chapter,
            commands::library::create_directory,
            commands::library::create_document,
            commands::library::rename_entry,
            commands::library::rename_chapter_title,
            commands::library::delete_entry,
            commands::library::import_book_from_txt,
            commands::library::import_document,
            commands::mods::list_mods,
            commands::mods::read_mod_file
        ])
        .run(tauri::generate_context!())
        .expect("error while running Lore");
}
