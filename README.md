# FunCode

FunCode is a Tauri 2 desktop workbench that embeds the official Cline SDK in a
Rust-managed Node.js sidecar. The WebView never receives direct shell access:
commands and events cross a small, versioned JSON-lines protocol.

## Architecture

```text
Tauri WebView
  └─ invoke / events
      └─ Rust host (process lifecycle and native boundary)
          └─ stdin / stdout JSONL
              └─ Node sidecar
                  └─ @cline/sdk / ClineCore
```

The current implementation uses `ClineCore` in local mode. Each task is an
independent chat with its own workspace and approval mode. Ask first prompts
before every tool call, Auto approves the built-in workspace tools while
prompting for unknown or external tools, and Full access runs all tools without
approval prompts.

## Project structure

```text
.
├── packages/
│   └── protocol/                 Shared host/sidecar message contracts
├── sidecar/
│   ├── scripts/                  Bundle and platform binary build scripts
│   └── src/
│       ├── cline/                ClineCore task runtime and approval bridge
│       ├── ipc/                  JSONL output and serialization
│       └── main.ts               Sidecar process entry
├── storage/                       Runtime task and conversation persistence
├── src/
│   ├── features/
│   │   ├── approvals/            Tool approval UI
│   │   └── chat/                 Agent event rendering
│   ├── services/                 Tauri IPC client
│   ├── main.ts                   Desktop UI coordinator
│   └── styles.css
└── src-tauri/
    ├── binaries/                 Generated target-specific sidecar binaries
    ├── capabilities/
    ├── src/
    │   ├── lib.rs                Tauri application setup
    │   └── sidecar.rs            Sidecar lifecycle and event bridge
    └── tauri.conf.json
```

## Requirements

- Node.js 22 LTS (`.nvmrc` pins the development runtime)
- Rust stable and Cargo
- Tauri's platform prerequisites

## Commands

```bash
# Web UI only
npm run dev

# Type-check the WebView and sidecar
npm run typecheck

# Generate the target-specific sidecar binary
npm run sidecar:build

# Run the complete desktop application
npm run tauri dev

# Build production frontend assets
npm run build
```

The `npm run tauri` wrapper prepares the sidecar before invoking Tauri, so Vite
can start immediately when Tauri begins waiting for its dev URL. Unchanged
sidecar sources reuse the existing binary. The generated binary follows Tauri's
required target-triple naming:

```text
src-tauri/binaries/testcline-agent-<target-triple>[.exe]
```

## Default model configuration

Configure the model once in the ignored project-root file
`testcline.config.json`. The app's model fields can then stay blank:

```json
{
  "model": {
    "providerId": "anthropic",
    "modelId": "claude-sonnet-4-6",
    "apiKey": "",
    "apiKeyEnv": "ANTHROPIC_API_KEY",
    "baseUrl": ""
  }
}
```

Set `apiKey` directly for local development, or leave it blank and name an
environment variable in `apiKeyEnv`. When this file is readable, the app shows
its model settings as a read-only summary; the API key itself stays outside the
WebView. If no readable file is found, the app switches to OpenAI-compatible
mode and asks for the model, Base URL, and API key.

The real config is ignored by Git; `testcline.config.example.json` is the safe
template. To keep the config elsewhere, start Tauri with
`TESTCLINE_CONFIG=/absolute/path/to/config.json`.

## Protocol

Host commands include:

- `system.ping`
- `task.start`
- `task.send`
- `task.list`
- `task.config.save`
- `task.abort`
- `approval.resolve`

Sidecar events include:

- `system.ready` and `system.status`
- `task.status` for per-task running, idle, and failed state
- `command.result`
- `agent.event`
- `approval.requested`
- `sidecar.log`

The sidecar reserves stdout for JSONL protocol messages. Operational logs go to
stderr and are bridged to the desktop as structured log events.

## Persistent storage

In development, FunCode creates the ignored `storage/` directory in the project
root. Packaged builds use the operating system's application-data directory.
Set `TESTCLINE_STORAGE=/absolute/path` to override either location.

```text
storage/
├── tasks/
│   └── <task-id>/
│       ├── task.json              Task workspace and model configuration
│       └── conversation.jsonl     Append-only user and agent event history
└── cline/                         Cline SDK session data used to resume chats
```

Task files deliberately exclude API keys. Default-config credentials are loaded
again when the app restarts; an OpenAI-compatible task asks for its API key
before the first resumed follow-up.

## Security notes

- The frontend does not receive Tauri shell-plugin permissions.
- Rust owns sidecar start, write, stop, and event forwarding.
- API keys from the default config are read only by the Node sidecar and are not
  sent to the WebView. The local config is excluded from Git.
- Every task is scoped to the configured absolute workspace path.
- Approval behavior is selected per task with Ask first, Auto, or Full access.

For production, add OS-backed secret storage, native workspace selection,
workspace path canonicalization, signed release binaries, and per-platform CI.
