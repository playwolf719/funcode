# TestCline

TestCline is a Tauri 2 desktop workbench that embeds the official Cline SDK in a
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

The current implementation uses `ClineCore` in local mode. Each session uses
one of three approval modes: Ask first prompts before every tool call, Auto
approves the built-in workspace tools while prompting for unknown or external
tools, and Full access runs all tools without approval prompts.

## Project structure

```text
.
├── packages/
│   └── protocol/                 Shared host/sidecar message contracts
├── sidecar/
│   ├── scripts/                  Bundle and platform binary build scripts
│   └── src/
│       ├── cline/                ClineCore sessions and approval bridge
│       ├── ipc/                  JSONL output and serialization
│       └── main.ts               Sidecar process entry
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
environment variable in `apiKeyEnv`. For an OpenAI-compatible endpoint, set
`providerId` to `openai-compatible` and fill `baseUrl`. Non-empty values entered
in the UI override the file for that task.

The real config is ignored by Git; `testcline.config.example.json` is the safe
template. To keep the config elsewhere, start Tauri with
`TESTCLINE_CONFIG=/absolute/path/to/config.json`.

## Protocol

Host commands include:

- `system.ping`
- `session.start`
- `session.send`
- `session.abort`
- `approval.resolve`

Sidecar events include:

- `system.ready` and `system.status`
- `command.result`
- `agent.event`
- `approval.requested`
- `sidecar.log`

The sidecar reserves stdout for JSONL protocol messages. Operational logs go to
stderr and are bridged to the desktop as structured log events.

## Security notes

- The frontend does not receive Tauri shell-plugin permissions.
- Rust owns sidecar start, write, stop, and event forwarding.
- API keys from the default config are read only by the Node sidecar and are not
  sent to the WebView. The local config is excluded from Git.
- Every session is scoped to the configured absolute workspace path.
- Approval behavior is selected per session with Ask first, Auto, or Full access.

For production, add OS-backed secret storage, native workspace selection,
workspace path canonicalization, signed release binaries, and per-platform CI.
