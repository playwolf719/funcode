import "./styles.css";
import type {
  ApprovalMode,
  JsonValue,
  SidecarEvent,
  StartSessionPayload,
} from "@testcline/protocol";
import { AgentClient } from "./services/agent-client";
import { appendAgentEvent, appendNotice, appendUserMessage } from "./features/chat/event-view";
import { renderApproval } from "./features/approvals/approval-view";

const client = new AgentClient();
let activeSessionId: string | undefined;
let currentSessionId: string | undefined;
let sessionRunning = false;

const transcript = requireElement<HTMLElement>("#transcript");
const emptyState = requireElement<HTMLElement>("#empty-state");
const form = requireElement<HTMLFormElement>("#task-form");
const promptInput = requireElement<HTMLTextAreaElement>("#prompt");
const workspaceInput = requireElement<HTMLInputElement>("#workspace");
const providerInput = requireElement<HTMLSelectElement>("#provider");
const modelInput = requireElement<HTMLInputElement>("#model");
const baseUrlField = requireElement<HTMLElement>("#base-url-field");
const baseUrlInput = requireElement<HTMLInputElement>("#base-url");
const apiKeyInput = requireElement<HTMLInputElement>("#api-key");
const approvalModeInput = requireElement<HTMLSelectElement>("#approval-mode");
const approvalModeNote = requireElement<HTMLElement>("#approval-mode-note");
const runButton = requireElement<HTMLButtonElement>("#run-button");
const stopButton = requireElement<HTMLButtonElement>("#stop-button");
const statusDot = requireElement<HTMLElement>("#status-dot");
const statusLabel = requireElement<HTMLElement>("#status-label");
const activityLabel = requireElement<HTMLElement>("#activity-label");
const sessionLabel = requireElement<HTMLElement>("#session-label");

window.addEventListener("DOMContentLoaded", () => {
  void initialize();
});

window.addEventListener("beforeunload", () => {
  void client.disconnect();
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  void startSession();
});

providerInput.addEventListener("change", syncProviderFields);
approvalModeInput.addEventListener("change", syncApprovalModeNote);

stopButton.addEventListener("click", () => {
  if (!activeSessionId) {
    return;
  }

  void client
    .abortSession(activeSessionId)
    .then(() => appendNotice(transcript, "Cancellation requested.", "warn"))
    .catch((error: unknown) => showError(error));
});

promptInput.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
    event.preventDefault();
    form.requestSubmit();
  }
});

async function initialize(): Promise<void> {
  syncProviderFields();
  syncApprovalModeNote();
  setStatus("starting", "Starting agent");
  client.subscribe(handleSidecarEvent);

  try {
    const context = await client.getAppContext();
    workspaceInput.value = context.currentDirectory;
    await client.connect();
  } catch (error) {
    showError(error);
    setStatus("stopped", "Agent unavailable");
  }
}

async function startSession(): Promise<void> {
  if (sessionRunning) {
    appendNotice(transcript, "Stop the current task before starting another one.", "warn");
    return;
  }

  const usesCustomBaseUrl = providerInput.value === "openai-compatible";
  const baseUrl = usesCustomBaseUrl ? baseUrlInput.value.trim() : undefined;
  const payload: StartSessionPayload = {
    prompt: promptInput.value.trim(),
    workspace: workspaceInput.value.trim(),
    approvalMode: approvalModeInput.value as ApprovalMode,
    providerId: optionalValue(providerInput.value),
    modelId: optionalValue(modelInput.value),
    apiKey: optionalValue(apiKeyInput.value),
    baseUrl: optionalValue(baseUrl),
  };

  if (!payload.prompt || !payload.workspace) {
    appendNotice(
      transcript,
      "Add a task and workspace before starting.",
      "warn",
    );
    return;
  }

  if (usesCustomBaseUrl && !baseUrl) {
    appendNotice(transcript, "Add a Base URL for the selected provider.", "warn");
    return;
  }

  if (baseUrl && !isHttpUrl(baseUrl)) {
    appendNotice(transcript, "Base URL must be a valid HTTP or HTTPS URL.", "warn");
    baseUrlInput.focus();
    return;
  }

  emptyState.hidden = true;
  appendUserMessage(transcript, payload.prompt);
  activeSessionId = currentSessionId;
  setRunning(true);

  try {
    if (currentSessionId) {
      await client.sendSession(currentSessionId, payload.prompt);
    } else {
      const result = await client.startSession(payload);
      if (!isRecord(result) || typeof result.sessionId !== "string") {
        throw new Error("Sidecar returned an invalid session identifier.");
      }

      currentSessionId = result.sessionId;
      sessionLabel.textContent = shortId(currentSessionId);
      activeSessionId = sessionRunning ? currentSessionId : undefined;
    }

    promptInput.value = "";
    if (!sessionRunning) {
      setRunning(false);
    }
  } catch (error) {
    activeSessionId = undefined;
    setRunning(false);
    showError(error);
  }
}

function handleSidecarEvent(event: SidecarEvent): void {
  switch (event.type) {
    case "system.ready":
      setStatus("ready", `SDK ${event.sdkVersion}`);
      break;
    case "system.status":
      setStatus(event.status, event.detail ?? labelForStatus(event.status));
      if (event.status === "busy") {
        setRunning(true);
      } else if (event.status === "idle" || event.status === "stopped") {
        activeSessionId = undefined;
        if (event.status === "stopped") {
          currentSessionId = undefined;
          sessionLabel.textContent = "NO SESSION";
        }
        setRunning(false);
      }
      break;
    case "agent.event":
      if (event.sessionId) {
        currentSessionId = event.sessionId;
        activeSessionId = sessionRunning ? event.sessionId : undefined;
        sessionLabel.textContent = shortId(event.sessionId);
      }
      appendAgentEvent(transcript, event.event);
      transcript.scrollTop = transcript.scrollHeight;
      break;
    case "approval.requested":
      emptyState.hidden = true;
      renderApproval(transcript, event, (approved) => {
        void client
          .resolveApproval(event.approvalId, approved)
          .catch((error: unknown) => showError(error));
      });
      transcript.scrollTop = transcript.scrollHeight;
      break;
    case "sidecar.log":
      if (event.level === "error") {
        appendNotice(transcript, event.message, "error");
      }
      activityLabel.textContent = event.message;
      break;
    case "command.result":
      break;
  }
}

function setRunning(running: boolean): void {
  sessionRunning = running;
  runButton.disabled = running;
  runButton.textContent = running
    ? "Agent running"
    : currentSessionId
      ? "Send follow-up"
      : "Start task";
  stopButton.hidden = !running;
  promptInput.disabled = running;
  approvalModeInput.disabled = running || currentSessionId !== undefined;
}

function syncApprovalModeNote(): void {
  const notes: Record<ApprovalMode, string> = {
    "ask-first": "Every tool call asks for approval before it runs.",
    auto: "Built-in workspace tools run automatically. External tools ask first.",
    "full-access": "All tool calls run automatically without approval prompts.",
  };

  approvalModeNote.textContent = notes[approvalModeInput.value as ApprovalMode];
}

function setStatus(status: string, label: string): void {
  statusDot.dataset.status = status;
  statusLabel.textContent = label;
  activityLabel.textContent = label;
}

function showError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  appendNotice(transcript, message, "error");
  activityLabel.textContent = message;
}

function labelForStatus(status: string): string {
  const labels: Record<string, string> = {
    starting: "Starting agent",
    ready: "Ready",
    busy: "Working",
    idle: "Ready",
    stopped: "Stopped",
  };
  return labels[status] ?? status;
}

function syncProviderFields(): void {
  const usesCustomBaseUrl = providerInput.value === "openai-compatible";
  baseUrlField.hidden = !usesCustomBaseUrl;
  baseUrlInput.required = usesCustomBaseUrl;
  baseUrlInput.disabled = !usesCustomBaseUrl;
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function optionalValue(value: string | undefined): string | undefined {
  const result = value?.trim();
  return result ? result : undefined;
}

function shortId(value: string): string {
  return value.slice(0, 8).toUpperCase();
}

function isRecord(value: JsonValue | undefined): value is Record<string, JsonValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireElement<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) {
    throw new Error(`Missing required element: ${selector}`);
  }
  return element;
}
