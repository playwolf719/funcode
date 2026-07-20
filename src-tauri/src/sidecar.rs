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
    storage_directory: String,
    default_config: Option<DefaultConfigSummary>,
    default_config_error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DefaultConfigSummary {
    path: String,
    provider_id: Option<String>,
    model_id: Option<String>,
    base_url: Option<String>,
    credential: String,
}

#[tauri::command]
pub fn app_context(app: AppHandle) -> Result<AppContext, String> {
    let current_directory = project_directory()
        .map(|path| path.to_string_lossy().into_owned())
        .unwrap_or_default();
    let storage_directory = storage_directory(&app)?;
    let (default_config, default_config_error) = match read_default_config_summary() {
        Ok(summary) => (summary, None),
        Err(error) => (None, Some(error)),
    };

    Ok(AppContext {
        current_directory,
        storage_directory: storage_directory.to_string_lossy().into_owned(),
        default_config,
        default_config_error,
    })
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
                    for line in output.lines().filter(|line| !line.trim().is_empty()) {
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

fn default_config_path() -> Option<PathBuf> {
    if let Some(explicit_path) = std::env::var_os("TESTCLINE_CONFIG") {
        return Some(PathBuf::from(explicit_path));
    }

    let config_path = project_directory()?.join("testcline.config.json");
    config_path.is_file().then_some(config_path)
}

fn read_default_config_summary() -> Result<Option<DefaultConfigSummary>, String> {
    let Some(path) = default_config_path() else {
        return Ok(None);
    };

    let source = std::fs::read_to_string(&path)
        .map_err(|error| format!("Unable to read {}: {error}", path.to_string_lossy()))?;
    let value: Value = serde_json::from_str(&source)
        .map_err(|error| format!("Unable to parse {}: {error}", path.to_string_lossy()))?;
    let model = value
        .as_object()
        .and_then(|config| config.get("model"))
        .and_then(Value::as_object)
        .ok_or_else(|| {
            format!(
                "Missing model configuration in {}",
                path.to_string_lossy()
            )
        })?;

    let provider_id = optional_config_string(model, "providerId", &path)?;
    let model_id = optional_config_string(model, "modelId", &path)?;
    let base_url = optional_config_string(model, "baseUrl", &path)?;
    let api_key = optional_config_string(model, "apiKey", &path)?;
    let api_key_env = optional_config_string(model, "apiKeyEnv", &path)?;
    let credential = if api_key.is_some() {
        "API key configured".to_string()
    } else if let Some(environment) = api_key_env {
        format!("Environment variable: {environment}")
    } else {
        "Not configured".to_string()
    };

    Ok(Some(DefaultConfigSummary {
        path: path.to_string_lossy().into_owned(),
        provider_id,
        model_id,
        base_url,
        credential,
    }))
}

fn optional_config_string(
    model: &serde_json::Map<String, Value>,
    key: &str,
    path: &std::path::Path,
) -> Result<Option<String>, String> {
    match model.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => {
            let value = value.trim();
            Ok((!value.is_empty()).then(|| value.to_string()))
        }
        Some(_) => Err(format!(
            "\"model.{key}\" must be a string: {}",
            path.to_string_lossy()
        )),
    }
}
