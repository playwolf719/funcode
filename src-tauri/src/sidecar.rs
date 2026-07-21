use std::path::PathBuf;
use std::sync::Mutex;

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
    let storage_directory = storage_directory(&app)?;
    std::fs::create_dir_all(storage_directory.join("tasks"))
        .map_err(|error| format!("Unable to create storage directory: {error}"))?;
    std::fs::create_dir_all(storage_directory.join("cline"))
        .map_err(|error| format!("Unable to create Cline storage directory: {error}"))?;
    command = command
        .env("TESTCLINE_STORAGE", &storage_directory)
        .env("CLINE_DATA_DIR", storage_directory.join("cline"));
    let (mut receiver, child) = command.spawn().map_err(|error| error.to_string())?;
    *child_guard = Some(child);
    drop(child_guard);

    let event_app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut stdout_buffer = Vec::new();
        while let Some(event) = receiver.recv().await {
            match event {
                CommandEvent::Stdout(bytes) => {
                    stdout_buffer.extend_from_slice(&bytes);
                    while let Some(newline) =
                        stdout_buffer.iter().position(|byte| *byte == b'\n')
                    {
                        let line: Vec<u8> = stdout_buffer.drain(..=newline).collect();
                        emit_sidecar_line(&event_app, &line[..line.len() - 1]);
                    }
                }
                CommandEvent::Stderr(bytes) => {
                    let output = String::from_utf8_lossy(&bytes);
                    for line in output.lines().filter(|line| {
                        !line.trim().is_empty() && !is_known_sqlite_warning(line)
                    }) {
                        emit_log(&event_app, "error", line.to_string());
                    }
                }
                CommandEvent::Error(error) => {
                    emit_log(&event_app, "error", error);
                }
                CommandEvent::Terminated(payload) => {
                    if !stdout_buffer.is_empty() {
                        emit_sidecar_line(&event_app, &stdout_buffer);
                        stdout_buffer.clear();
                    }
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

fn emit_sidecar_line(app: &AppHandle, bytes: &[u8]) {
    let line = String::from_utf8_lossy(bytes);
    let line = line.trim();
    if line.is_empty() {
        return;
    }

    match serde_json::from_str::<Value>(line) {
        Ok(payload) => emit_value(app, payload),
        Err(_) => emit_log(
            app,
            "warn",
            format!("Ignored non-JSON sidecar output: {line}"),
        ),
    }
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

fn is_known_sqlite_warning(line: &str) -> bool {
    line.contains("ExperimentalWarning: SQLite is an experimental feature")
        || (line.contains("--trace-warnings") && line.contains("warning was created"))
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

fn storage_directory(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(explicit_path) = std::env::var_os("TESTCLINE_STORAGE") {
        return Ok(PathBuf::from(explicit_path));
    }

    #[cfg(debug_assertions)]
    if let Some(project) = project_directory() {
        return Ok(project.join("storage"));
    }

    app.path()
        .app_data_dir()
        .map(|path| path.join("storage"))
        .map_err(|error| format!("Unable to resolve the application data directory: {error}"))
}
