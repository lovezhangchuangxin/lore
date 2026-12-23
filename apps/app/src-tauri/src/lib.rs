mod commands;

#[cfg(desktop)]
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_log::Builder::new().build())
        .plugin(tauri_plugin_dialog::init());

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
            commands::vault::open_chapter,
            commands::vault::save_chapter,
            commands::vault::dev_vault_dir,
            commands::mods::list_mods,
            commands::mods::read_mod_file
        ])
        .run(tauri::generate_context!())
        .expect("error while running Lore");
}
