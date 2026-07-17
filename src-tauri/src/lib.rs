mod sidecar;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(sidecar::SidecarState::default())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            sidecar::app_context,
            sidecar::sidecar_start,
            sidecar::sidecar_send,
            sidecar::sidecar_stop,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
