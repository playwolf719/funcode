import "./styles.css";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  ApprovalMode,
  JsonValue,
  SidecarEvent,
  StartTaskPayload,
} from "@testcline/protocol";
import {
  AgentClient,
  type DefaultConfigSummary,
} from "./services/agent-client";
import {
  appendAgentEvent,
  appendNotice,
  appendUserMessage,
} from "./features/chat/event-view";
import { renderApproval } from "./features/approvals/approval-view";

interface TaskConfiguration {
  workspace: string;
  provider: string;
  model: string;
  baseUrl: string;
  apiKey: string;
  approvalMode: ApprovalMode;
}

interface TaskRecord {
  key: string;
  renderKey: object;
  content: HTMLElement;
  taskId?: string;
  title: string;
  running: boolean;
  lastRunFailed: boolean;
  workspace?: string;
  configuration?: TaskConfiguration;
  emptyState: HTMLElement;
  scrollTop: number;
}

const client = new AgentClient();
let defaultConfigAvailable = false;
let defaultConfigLoadError: string | undefined;
let nextTaskKey = 1;

const transcript = requireElement<HTMLElement>("#transcript");
const emptyState = requireElement<HTMLElement>("#empty-state");
const emptyStateTemplate = emptyState.cloneNode(true) as HTMLElement;
const form = requireElement<HTMLFormElement>("#task-form");
const composerLabel = requireElement<HTMLLabelElement>("#composer-label");
const promptInput = requireElement<HTMLTextAreaElement>("#prompt");
const newTaskButton = requireElement<HTMLButtonElement>("#new-task-button");
const taskList = requireElement<HTMLElement>("#task-list");
const workspaceInput = requireElement<HTMLInputElement>("#workspace");
const chooseWorkspaceButton =
  requireElement<HTMLButtonElement>("#choose-workspace");
const providerInput = requireElement<HTMLSelectElement>("#provider");
const defaultConfigOption =
  requireElement<HTMLOptionElement>("#default-config-option");
const modelConnectionNote =
  requireElement<HTMLElement>("#model-connection-note");
const defaultConfigSummary =
  requireElement<HTMLElement>("#default-config-summary");
const defaultConfigProvider =
  requireElement<HTMLElement>("#default-config-provider");
const defaultConfigModel =
  requireElement<HTMLElement>("#default-config-model");
const defaultConfigBaseUrl =
  requireElement<HTMLElement>("#default-config-base-url");
const defaultConfigCredential =
  requireElement<HTMLElement>("#default-config-credential");
const defaultConfigPath =
  requireElement<HTMLElement>("#default-config-path");
const openAiCompatibleFields =
  requireElement<HTMLElement>("#openai-compatible-fields");
const modelInput = requireElement<HTMLInputElement>("#model");
const baseUrlInput = requireElement<HTMLInputElement>("#base-url");
const apiKeyInput = requireElement<HTMLInputElement>("#api-key");
const approvalModeInput = requireElement<HTMLSelectElement>("#approval-mode");
const approvalModeNote = requireElement<HTMLElement>("#approval-mode-note");
const runButton = requireElement<HTMLButtonElement>("#run-button");
const stopButton = requireElement<HTMLButtonElement>("#stop-button");
const statusDot = requireElement<HTMLElement>("#status-dot");
const statusLabel = requireElement<HTMLElement>("#status-label");
const activityLabel = requireElement<HTMLElement>("#activity-label");

let currentTask = createTask(emptyState);
const tasks: TaskRecord[] = [currentTask];
let pendingTranscriptScroll: number | undefined;
transcript.replaceChildren(currentTask.content);
renderTaskList();

window.addEventListener("DOMContentLoaded", () => {
  void initialize();
});

window.addEventListener("beforeunload", () => {
  void client.disconnect();
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  void submitTaskPrompt();
});

providerInput.addEventListener("change", syncProviderFields);
approvalModeInput.addEventListener("change", syncApprovalModeNote);
chooseWorkspaceButton.addEventListener("click", () => {
  void chooseWorkspace();
});
newTaskButton.addEventListener("click", startNewTask);

stopButton.addEventListener("click", () => {
  const taskId = currentTask.taskId;
  if (!currentTask.running || !taskId) {
    return;
  }

  const task = currentTask;
  void client
    .abortTask(taskId)
    .then(() => {
      mutateTaskTranscript(task, (container) => {
        appendNotice(
          container,
          "Cancellation requested.",
          "warn",
          task.renderKey,
        );
      });
    })
    .catch((error: unknown) => showError(error, task));
});

promptInput.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
    event.preventDefault();
    form.requestSubmit();
  }
});

async function initialize(): Promise<void> {
  syncApprovalModeNote();
  setStatus("starting", "Starting agent");
  client.subscribe(handleSidecarEvent);

  try {
    const context = await client.getAppContext();
    workspaceInput.value = context.currentDirectory;
    configureDefaultConfig(context.defaultConfig, context.defaultConfigError);
    await client.connect();
  } catch (error) {
    configureDefaultConfig(undefined, "Default config could not be loaded.");
    showError(error);
    setStatus("stopped", "Agent unavailable");
  }
}

async function submitTaskPrompt(): Promise<void> {
  if (currentTask.running) {
    appendNotice(
      currentTask.content,
      "This task is already running. Stop it before sending another message.",
      "warn",
      currentTask.renderKey,
    );
    return;
  }

  const usesCustomBaseUrl = providerInput.value === "openai-compatible";
  const modelId = usesCustomBaseUrl ? optionalValue(modelInput.value) : undefined;
  const apiKey = usesCustomBaseUrl ? optionalValue(apiKeyInput.value) : undefined;
  const baseUrl = usesCustomBaseUrl ? optionalValue(baseUrlInput.value) : undefined;
  const existingTaskId = currentTask.taskId;
  const payload: StartTaskPayload = {
    taskId: existingTaskId ?? crypto.randomUUID(),
    prompt: promptInput.value.trim(),
    workspace: workspaceInput.value.trim(),
    approvalMode: approvalModeInput.value as ApprovalMode,
    providerId: usesCustomBaseUrl ? "openai-compatible" : undefined,
    modelId,
    apiKey,
    baseUrl,
  };

  if (!payload.prompt || !payload.workspace) {
    appendNotice(
      currentTask.content,
      "Add a task and workspace before starting.",
      "warn",
      currentTask.renderKey,
    );
    return;
  }

  if (usesCustomBaseUrl && (!modelId || !baseUrl || !apiKey)) {
    appendNotice(
      currentTask.content,
      "Add a model, Base URL, and API key for OpenAI compatible.",
      "warn",
      currentTask.renderKey,
    );
    const firstMissingInput = [
      [modelId, modelInput],
      [baseUrl, baseUrlInput],
      [apiKey, apiKeyInput],
    ].find(([value]) => !value)?.[1];
    if (firstMissingInput instanceof HTMLInputElement) {
      firstMissingInput.focus();
    }
    return;
  }

  if (baseUrl && !isHttpUrl(baseUrl)) {
    appendNotice(
      transcript,
      "Base URL must be a valid HTTP or HTTPS URL.",
      "warn",
      currentTask.renderKey,
    );
    baseUrlInput.focus();
    return;
  }

  if (
    currentTask.taskId &&
    currentTask.workspace &&
    payload.workspace !== currentTask.workspace
  ) {
    appendNotice(
      currentTask.content,
      "This task belongs to another workspace. Create a new task to switch.",
      "warn",
      currentTask.renderKey,
    );
    return;
  }

  const submittedTask = currentTask;
  submittedTask.emptyState.hidden = true;
  if (!existingTaskId) {
    submittedTask.title = taskTitleFrom(payload.prompt);
    submittedTask.configuration = readTaskConfiguration();
    submittedTask.taskId = payload.taskId;
  }
  submittedTask.lastRunFailed = false;
  appendUserMessage(
    submittedTask.content,
    payload.prompt,
    submittedTask.renderKey,
  );
  setTaskRunning(submittedTask, true);

  try {
    if (existingTaskId) {
      await client.sendTask(existingTaskId, payload.prompt);
    } else {
      const result = await client.startTask(payload);
      if (
        !isRecord(result) ||
        typeof result.taskId !== "string" ||
        result.taskId !== payload.taskId
      ) {
        throw new Error("Sidecar returned an invalid task identifier.");
      }
      submittedTask.workspace = payload.workspace;
    }

    if (submittedTask === currentTask) {
      promptInput.value = "";
    }
  } catch (error) {
    submittedTask.lastRunFailed = true;
    if (!existingTaskId) {
      submittedTask.taskId = undefined;
    }
    setTaskRunning(submittedTask, false);
    showError(error, submittedTask);
  }
}

function handleSidecarEvent(event: SidecarEvent): void {
  switch (event.type) {
    case "system.ready":
      setStatus("ready", "Ready");
      break;
    case "system.status":
      setStatus(event.status, event.detail ?? labelForStatus(event.status));
      if (event.status === "stopped") {
        for (const task of tasks) {
          task.taskId = undefined;
          task.running = false;
        }
        syncTaskControls();
        renderTaskList();
      }
      break;
    case "task.status": {
      const task = tasks.find((candidate) => candidate.taskId === event.taskId);
      if (!task) {
        break;
      }
      task.running = event.status === "running";
      if (event.status === "failed") {
        task.lastRunFailed = true;
      }
      if (task === currentTask) {
        syncTaskControls();
      }
      renderTaskList();
      break;
    }
    case "agent.event": {
      const task = taskForAgentEvent(event.taskId);
      if (!task) {
        break;
      }
      const shouldAutoScroll =
        task === currentTask && isTranscriptNearBottom();
      mutateTaskTranscript(task, (container) => {
        const result = appendAgentEvent(container, event.event, task.renderKey);
        if (result?.failed) {
          task.lastRunFailed = true;
          renderTaskList();
        }
      });
      if (shouldAutoScroll) {
        scheduleTranscriptScrollToEnd(task);
      }
      break;
    }
    case "approval.requested": {
      const task = taskForApproval(event.request) ?? currentTask;
      const shouldAutoScroll =
        task === currentTask && isTranscriptNearBottom();
      task.emptyState.hidden = true;
      mutateTaskTranscript(task, (container) => {
        renderApproval(container, event, (approved) => {
          void client
            .resolveApproval(event.approvalId, approved)
            .catch((error: unknown) => showError(error, task));
        });
      });
      if (shouldAutoScroll) {
        scheduleTranscriptScrollToEnd(task);
      }
      renderTaskList();
      break;
    }
    case "sidecar.log":
      if (event.level === "error") {
        const task =
          (event.taskId
            ? tasks.find((candidate) => candidate.taskId === event.taskId)
            : undefined) ?? currentTask;
        mutateTaskTranscript(task, (container) => {
          appendNotice(container, event.message, "error", task.renderKey);
        });
        task.lastRunFailed = true;
        renderTaskList();
      }
      activityLabel.textContent = event.message;
      break;
    case "command.result":
      break;
  }
}

function setTaskRunning(task: TaskRecord, running: boolean): void {
  task.running = running;
  if (task === currentTask) {
    syncTaskControls();
  }
  renderTaskList();
}

function syncTaskControls(): void {
  runButton.disabled = currentTask.running;
  runButton.textContent = currentTask.running
    ? "Agent running"
    : currentTask.taskId
      ? "Send follow-up"
      : "Start task";
  composerLabel.textContent = currentTask.taskId ? "Follow up" : "New task";
  promptInput.placeholder = currentTask.taskId
    ? "Ask a follow-up…"
    : "Describe the outcome you want…";
  stopButton.hidden = !currentTask.running;
  promptInput.disabled = currentTask.running;
  newTaskButton.disabled = false;
  syncConfigurationLock();
}

function startNewTask(): void {
  cancelPendingTranscriptScroll();
  saveCurrentTask();
  const nextEmptyState = emptyStateTemplate.cloneNode(true) as HTMLElement;
  const task = createTask(nextEmptyState, readTaskConfiguration());
  tasks.unshift(task);
  currentTask.content.hidden = true;
  currentTask = task;
  promptInput.value = "";
  transcript.append(task.content);
  transcript.scrollTop = 0;
  syncTaskControls();
  renderTaskList();
  promptInput.focus();
}

function switchTask(task: TaskRecord): void {
  if (task === currentTask) {
    return;
  }

  cancelPendingTranscriptScroll();
  saveCurrentTask();
  currentTask.content.hidden = true;
  currentTask = task;
  task.content.hidden = false;
  promptInput.value = "";
  if (task.configuration) {
    applyTaskConfiguration(task.configuration);
  }
  transcript.scrollTop = task.scrollTop;
  syncTaskControls();
  renderTaskList();
  promptInput.focus();
}

function saveCurrentTask(): void {
  currentTask.scrollTop = transcript.scrollTop;
  currentTask.configuration = readTaskConfiguration();
}

function taskForAgentEvent(taskId: string | undefined): TaskRecord | undefined {
  return taskId
    ? tasks.find((task) => task.taskId === taskId)
    : undefined;
}

function taskForApproval(request: JsonValue): TaskRecord | undefined {
  const approval = isRecord(request) ? request : undefined;
  const taskId =
    typeof approval?.sessionId === "string" ? approval.sessionId : undefined;
  return taskId ? tasks.find((task) => task.taskId === taskId) : undefined;
}

function mutateTaskTranscript(
  task: TaskRecord,
  mutate: (container: HTMLElement) => void,
): void {
  mutate(task.content);
  if (task === currentTask) {
    task.scrollTop = transcript.scrollTop;
  }
}

function isTranscriptNearBottom(): boolean {
  return (
    transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop <
    80
  );
}

function scheduleTranscriptScrollToEnd(task: TaskRecord): void {
  if (pendingTranscriptScroll !== undefined) {
    return;
  }

  pendingTranscriptScroll = window.requestAnimationFrame(() => {
    pendingTranscriptScroll = undefined;
    if (task !== currentTask) {
      return;
    }
    transcript.scrollTop = transcript.scrollHeight;
    task.scrollTop = transcript.scrollTop;
  });
}

function cancelPendingTranscriptScroll(): void {
  if (pendingTranscriptScroll === undefined) {
    return;
  }
  window.cancelAnimationFrame(pendingTranscriptScroll);
  pendingTranscriptScroll = undefined;
}

async function chooseWorkspace(): Promise<void> {
  try {
    const selected = await open({
      directory: true,
      multiple: false,
      defaultPath: optionalValue(workspaceInput.value),
      title: "Choose workspace directory",
    });

    if (typeof selected === "string") {
      workspaceInput.value = selected;
      workspaceInput.dispatchEvent(new Event("change"));
    }
  } catch (error) {
    showError(error);
  }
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

function showError(error: unknown, task: TaskRecord = currentTask): void {
  const message = error instanceof Error ? error.message : String(error);
  task.lastRunFailed = true;
  mutateTaskTranscript(task, (container) => {
    appendNotice(container, message, "error", task.renderKey);
  });
  activityLabel.textContent = message;
  renderTaskList();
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
  if (!defaultConfigAvailable && providerInput.value !== "openai-compatible") {
    providerInput.value = "openai-compatible";
  }

  const usesCustomBaseUrl = providerInput.value === "openai-compatible";
  defaultConfigSummary.hidden = usesCustomBaseUrl || !defaultConfigAvailable;
  openAiCompatibleFields.hidden = !usesCustomBaseUrl;
  modelInput.required = usesCustomBaseUrl;
  modelInput.disabled = !usesCustomBaseUrl;
  baseUrlInput.required = usesCustomBaseUrl;
  baseUrlInput.disabled = !usesCustomBaseUrl;
  apiKeyInput.required = usesCustomBaseUrl;
  apiKeyInput.disabled = !usesCustomBaseUrl;

  if (usesCustomBaseUrl) {
    modelConnectionNote.textContent = defaultConfigAvailable
      ? "Enter an OpenAI-compatible endpoint. The default file remains unchanged."
      : defaultConfigLoadError ??
        "No readable default config was found. Enter the connection details below.";
  } else {
    modelConnectionNote.textContent =
      "Loaded from testcline.config.json. These values are read-only.";
  }

  syncConfigurationLock();
}

function configureDefaultConfig(
  config: DefaultConfigSummary | undefined,
  error: string | undefined,
): void {
  defaultConfigAvailable = config !== undefined;
  defaultConfigLoadError = error;
  defaultConfigOption.disabled = !defaultConfigAvailable;

  if (config) {
    defaultConfigProvider.textContent = config.providerId ?? "Not set";
    defaultConfigModel.textContent = config.modelId ?? "Not set";
    defaultConfigBaseUrl.textContent = config.baseUrl ?? "Not set";
    defaultConfigCredential.textContent = config.credential;
    defaultConfigPath.textContent = config.path;
  } else {
    providerInput.value = "openai-compatible";
  }

  syncProviderFields();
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

function syncConfigurationLock(): void {
  const locked = currentTask.taskId !== undefined;
  const usesCustomBaseUrl = providerInput.value === "openai-compatible";
  workspaceInput.disabled = locked;
  chooseWorkspaceButton.disabled = locked;
  providerInput.disabled = locked;
  modelInput.disabled = locked || !usesCustomBaseUrl;
  baseUrlInput.disabled = locked || !usesCustomBaseUrl;
  apiKeyInput.disabled = locked || !usesCustomBaseUrl;
  approvalModeInput.disabled = locked;
}

function readTaskConfiguration(): TaskConfiguration {
  return {
    workspace: workspaceInput.value,
    provider: providerInput.value,
    model: modelInput.value,
    baseUrl: baseUrlInput.value,
    apiKey: apiKeyInput.value,
    approvalMode: approvalModeInput.value as ApprovalMode,
  };
}

function applyTaskConfiguration(configuration: TaskConfiguration): void {
  workspaceInput.value = configuration.workspace;
  providerInput.value = configuration.provider;
  modelInput.value = configuration.model;
  baseUrlInput.value = configuration.baseUrl;
  apiKeyInput.value = configuration.apiKey;
  approvalModeInput.value = configuration.approvalMode;
  syncProviderFields();
  syncApprovalModeNote();
}

function createTask(
  taskEmptyState: HTMLElement,
  configuration?: TaskConfiguration,
): TaskRecord {
  const content = document.createElement("div");
  content.className = "task-transcript";
  content.append(taskEmptyState);

  return {
    key: String(nextTaskKey++),
    renderKey: {},
    content,
    title: "Untitled task",
    running: false,
    lastRunFailed: false,
    configuration,
    emptyState: taskEmptyState,
    scrollTop: 0,
  };
}

function renderTaskList(): void {
  const items = tasks.map((task) => {
    const button = document.createElement("button");
    button.className = "task-item";
    button.type = "button";
    button.dataset.active = String(task === currentTask);
    if (task === currentTask) {
      button.setAttribute("aria-current", "true");
    }

    const title = document.createElement("strong");
    title.textContent = task.title;
    const state = document.createElement("span");
    state.textContent =
      task.running
        ? "Agent working"
        : task.lastRunFailed
          ? "Failed — check response"
          : task.taskId
            ? "Ready for follow-up"
            : task.emptyState.hidden
              ? "Needs attention"
              : "Not started";

    button.append(title, state);
    button.addEventListener("click", () => switchTask(task));
    return button;
  });

  taskList.replaceChildren(...items);
}

function taskTitleFrom(prompt: string): string {
  const firstLine = prompt.split(/\r?\n/, 1)[0].trim();
  return firstLine.length > 46 ? `${firstLine.slice(0, 45).trimEnd()}…` : firstLine;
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
