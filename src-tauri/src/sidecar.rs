use std::path::PathBuf;
use std::sync::Mutex;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_shell::{
    process::{CommandChild, CommandEvent},
    ShellExt,
};

const SIDECAR_NAME: &str = "testcline-agent";
const SIDECAR_EVENT: &str = "sidecar://event";

pub struct SidecarState {
    child: Mutex<Option<CommandChild>>,
}

impl Default for SidecarState {
    fn default() -> Self {
        Self {
            child: Mutex::new(None),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppContext {
    current_directory: String,
}

#[tauri::command]
pub fn app_context() -> AppContext {
    let current_directory = project_directory()
        .map(|path| path.to_string_lossy().into_owned())
        .unwrap_or_default();

    AppContext {
        current_directory,
    }
}

#[tauri::command]
pub fn sidecar_start(app: AppHandle, state: State<'_, SidecarState>) -> Result<(), String> {
    let mut child_guard = state
        .child
        .lock()
        .map_err(|_| "Sidecar state lock is poisoned.".to_string())?;

    if child_guard.is_some() {
        return Ok(());
    }

    let mut command = app
        .shell()
        .sidecar(SIDECAR_NAME)
        .map_err(|error| error.to_string())?;
    if let Some(config_path) = default_config_path() {
        command = command.env("TESTCLINE_CONFIG", config_path);
    }
    let (mut receiver, child) = command.spawn().map_err(|error| error.to_string())?;
    *child_guard = Some(child);
    drop(child_guard);

    let event_app = app.clone();
    tauri::async_runtime::spawn(async move {
        while let Some(event) = receiver.recv().await {
            match event {
                CommandEvent::Stdout(bytes) => {
                    let output = String::from_utf8_lossy(&bytes);
                    for line in output.lines().filter(|line| !line.trim().is_empty()) {
                        match serde_json::from_str::<Value>(line) {
                            Ok(payload) => emit_value(&event_app, payload),
                            Err(_) => emit_log(
                                &event_app,
                                "warn",
                                format!("Ignored non-JSON sidecar output: {line}"),
                            ),
                        }
                    }
                }
                CommandEvent::Stderr(bytes) => {
                    let output = String::from_utf8_lossy(&bytes);
                    for line in output.lines().filter(|line| !line.trim().is_empty()) {
                        emit_log(&event_app, "error", line.to_string());
                    }
                }
                CommandEvent::Error(error) => {
                    emit_log(&event_app, "error", error);
                }
                CommandEvent::Terminated(payload) => {
                    emit_value(
                        &event_app,
                        json!({
                            "type": "system.status",
                            "status": "stopped",
                            "detail": format!("Sidecar exited with code {:?}", payload.code),
                        }),
                    );
                    break;
                }
                _ => {}
            }
        }

        if let Ok(mut state) = event_app.state::<SidecarState>().child.lock() {
            *state = None;
        }
    });

    Ok(())
}

#[tauri::command]
pub fn sidecar_send(
    state: State<'_, SidecarState>,
    command: Value,
) -> Result<(), String> {
    let mut child_guard = state
        .child
        .lock()
        .map_err(|_| "Sidecar state lock is poisoned.".to_string())?;
    let child = child_guard
        .as_mut()
        .ok_or_else(|| "Sidecar is not running.".to_string())?;

    let mut bytes = serde_json::to_vec(&command).map_err(|error| error.to_string())?;
    bytes.push(b'\n');
    child.write(&bytes).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn sidecar_stop(state: State<'_, SidecarState>) -> Result<(), String> {
    let mut child_guard = state
        .child
        .lock()
        .map_err(|_| "Sidecar state lock is poisoned.".to_string())?;

    if let Some(child) = child_guard.take() {
        child.kill().map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn emit_value(app: &AppHandle, value: Value) {
    let _ = app.emit(SIDECAR_EVENT, value);
}

fn emit_log(app: &AppHandle, level: &str, message: String) {
    emit_value(
        app,
        json!({
            "type": "sidecar.log",
            "level": level,
            "message": message,
        }),
    );
}

fn project_directory() -> Option<PathBuf> {
    std::env::current_dir().ok().map(|path| {
        if path.file_name().is_some_and(|name| name == "src-tauri")
            && path
                .parent()
                .is_some_and(|parent| parent.join("package.json").is_file())
        {
            path.parent().unwrap_or(&path).to_path_buf()
        } else {
            path
        }
    })
}

fn default_config_path() -> Option<PathBuf> {
    if let Some(explicit_path) = std::env::var_os("TESTCLINE_CONFIG") {
        return Some(PathBuf::from(explicit_path));
    }

    let config_path = project_directory()?.join("testcline.config.json");
    config_path.is_file().then_some(config_path)
}
