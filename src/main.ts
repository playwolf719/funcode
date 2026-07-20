import "./styles.css";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  ApprovalMode,
  JsonValue,
  SidecarEvent,
  StartTaskPayload,
  StoredTask,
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
  configurationId?: string;
  configurationSaved: boolean;
  configurationSaving: boolean;
  configurationSaveError?: string;
  title: string;
  running: boolean;
  lastRunFailed: boolean;
  workspace?: string;
  configuration: TaskConfiguration;
  emptyState: HTMLElement;
  scrollTop: number;
}

const client = new AgentClient();
let defaultConfigAvailable = false;
let defaultConfigLoadError: string | undefined;
let nextTaskKey = 1;

const appShell = requireElement<HTMLElement>(".app-shell");
const workspaceElement = requireElement<HTMLElement>(".workspace");
const transcript = requireElement<HTMLElement>("#transcript");
const emptyState = requireElement<HTMLElement>("#empty-state");
const emptyStateTemplate = emptyState.cloneNode(true) as HTMLElement;
const form = requireElement<HTMLFormElement>("#task-form");
const composerLabel = requireElement<HTMLLabelElement>("#composer-label");
const promptInput = requireElement<HTMLTextAreaElement>("#prompt");
const newTaskButton = requireElement<HTMLButtonElement>("#new-task-button");
const taskList = requireElement<HTMLElement>("#task-list");
const taskListEmpty = requireElement<HTMLElement>("#task-list-empty");
const taskSearchButton =
  requireElement<HTMLButtonElement>("#task-search-button");
const taskSearch = requireElement<HTMLElement>("#task-search");
const taskSearchInput =
  requireElement<HTMLInputElement>("#task-search-input");
const exampleButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>("[data-example]"),
);
const activeTaskTitle =
  requireElement<HTMLElement>("#active-task-title");
const workspaceInput = requireElement<HTMLInputElement>("#workspace");
const workspaceShortcutLabel =
  requireElement<HTMLElement>("#workspace-shortcut-label");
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
const runButtonLabel =
  requireElement<HTMLElement>("#run-button-label");
const stopButton = requireElement<HTMLButtonElement>("#stop-button");
const statusDot = requireElement<HTMLElement>("#status-dot");
const statusLabel = requireElement<HTMLElement>("#status-label");
const activityLabel = requireElement<HTMLElement>("#activity-label");
const inspectorPanel = requireElement<HTMLElement>(".inspector");
const inspectorToggle =
  requireElement<HTMLButtonElement>("#inspector-toggle");
const inspectorReopen =
  requireElement<HTMLButtonElement>("#inspector-reopen");
const newTaskConfirmation =
  requireElement<HTMLElement>("#new-task-confirmation");
const newTaskConfirmationError =
  requireElement<HTMLElement>("#new-task-confirmation-error");
const confirmNewTaskButton =
  requireElement<HTMLButtonElement>("#confirm-new-task");
const cancelNewTaskButton =
  requireElement<HTMLButtonElement>("#cancel-new-task");
const taskConfigSave = requireElement<HTMLElement>("#task-config-save");
const saveTaskConfigButton =
  requireElement<HTMLButtonElement>("#save-task-config");
const saveTaskConfigIcon =
  requireElement<HTMLElement>("#save-task-config-icon");
const saveTaskConfigLabel =
  requireElement<HTMLElement>("#save-task-config-label");
const taskConfigStatus =
  requireElement<HTMLElement>("#task-config-status");
const taskConfigStatusIcon =
  requireElement<HTMLElement>("#task-config-status-icon");

let currentTask = createTask(emptyState, readTaskConfiguration());
const tasks: TaskRecord[] = [currentTask];
let pendingTranscriptScroll: number | undefined;
let newTaskConfirmationPending = false;
let configurationBeforeNewTask: TaskConfiguration | undefined;
let inspectorWasCollapsedBeforeNewTask = true;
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

workspaceInput.addEventListener("input", handleConfigurationChange);
providerInput.addEventListener("change", () => {
  syncProviderFields();
  handleConfigurationChange();
});
modelInput.addEventListener("input", handleConfigurationChange);
baseUrlInput.addEventListener("input", handleConfigurationChange);
apiKeyInput.addEventListener("input", handleConfigurationChange);
approvalModeInput.addEventListener("change", () => {
  syncApprovalModeNote();
  handleConfigurationChange();
});
chooseWorkspaceButton.addEventListener("click", () => {
  void chooseWorkspace();
});
newTaskButton.addEventListener("click", beginNewTaskConfirmation);
confirmNewTaskButton.addEventListener("click", confirmNewTask);
cancelNewTaskButton.addEventListener("click", cancelNewTask);
saveTaskConfigButton.addEventListener("click", () => {
  void saveTaskConfiguration();
});
taskSearchButton.addEventListener("click", () => {
  const willOpen = taskSearch.hidden;
  taskSearch.hidden = !willOpen;
  taskSearchButton.setAttribute("aria-expanded", String(willOpen));
  if (willOpen) {
    taskSearchInput.focus();
  } else {
    taskSearchInput.value = "";
    renderTaskList();
  }
});
taskSearchInput.addEventListener("input", renderTaskList);
exampleButtons.forEach((button) => {
  button.addEventListener("click", () => {
    promptInput.value = button.dataset.example ?? "";
    promptInput.focus();
  });
});
inspectorToggle.addEventListener("click", () => {
  setInspectorCollapsed(true);
});
inspectorReopen.addEventListener("click", () => {
  setInspectorCollapsed(false);
});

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
    workspaceShortcutLabel.textContent = compactWorkspacePath(
      context.currentDirectory,
    );
    configureDefaultConfig(context.defaultConfig, context.defaultConfigError);
    handleConfigurationChange();
    await client.connect();
    await restoreStoredTasks(await client.listTasks());
  } catch (error) {
    if (!("__TAURI_INTERNALS__" in window)) {
      const previewWorkspace = "~/Projects/my-app";
      workspaceInput.value = previewWorkspace;
      workspaceShortcutLabel.textContent = previewWorkspace;
      configureDefaultConfig(
        {
          path: "testcline.config.json",
          providerId: "openai",
          modelId: "GPT-4.1",
          credential: "Configured by desktop host",
        },
        undefined,
      );
      handleConfigurationChange();
      setStatus("ready", "Ready");
      return;
    }
    configureDefaultConfig(undefined, "Default config could not be loaded.");
    handleConfigurationChange();
    showError(error);
    setStatus("stopped", "Agent unavailable");
  }
}

async function submitTaskPrompt(): Promise<void> {
  if (newTaskConfirmationPending) {
    setNewTaskConfirmationError(
      "Confirm or cancel the new task configuration before chatting.",
    );
    setInspectorCollapsed(false);
    confirmNewTaskButton.focus();
    return;
  }

  if (currentTask.running) {
    appendNotice(
      currentTask.content,
      "This task is already running. Stop it before sending another message.",
      "warn",
      currentTask.renderKey,
    );
    return;
  }

  if (!currentTask.configurationSaved) {
    appendNotice(
      currentTask.content,
      "Save the task configuration before starting.",
      "warn",
      currentTask.renderKey,
    );
    setInspectorCollapsed(false);
    saveTaskConfigButton.focus();
    return;
  }

  const usesCustomBaseUrl = providerInput.value === "openai-compatible";
  const modelId = usesCustomBaseUrl ? optionalValue(modelInput.value) : undefined;
  const apiKey = usesCustomBaseUrl ? optionalValue(apiKeyInput.value) : undefined;
  const baseUrl = usesCustomBaseUrl ? optionalValue(baseUrlInput.value) : undefined;
  const existingTaskId = currentTask.taskId;
  const payload: StartTaskPayload = {
    taskId:
      existingTaskId ??
      currentTask.configurationId ??
      crypto.randomUUID(),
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
      "Add a task description.",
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
    submittedTask.configurationId = payload.taskId;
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
      await client.sendTask({
        taskId: existingTaskId,
        prompt: payload.prompt,
        workspace: payload.workspace,
        approvalMode: payload.approvalMode,
        providerId: payload.providerId,
        modelId: payload.modelId,
        apiKey: payload.apiKey,
        baseUrl: payload.baseUrl,
      });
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
  const hasTask =
    currentTask.taskId !== undefined ||
    currentTask.configurationId !== undefined ||
    currentTask.emptyState.hidden;
  runButton.disabled = currentTask.running || newTaskConfirmationPending;
  runButtonLabel.textContent = currentTask.running
    ? "Agent running"
    : currentTask.taskId
      ? "Send follow-up"
      : "Start task";
  composerLabel.textContent = currentTask.taskId ? "Follow up" : "New task";
  promptInput.placeholder = currentTask.taskId
    ? "Ask a follow-up…"
    : "What would you like the agent to do?";
  stopButton.hidden = !currentTask.running;
  promptInput.disabled = currentTask.running || newTaskConfirmationPending;
  newTaskButton.disabled = newTaskConfirmationPending;
  workspaceElement.dataset.hasTask = String(hasTask);
  workspaceElement.dataset.awaitingTaskConfirmation = String(
    newTaskConfirmationPending,
  );
  appShell.dataset.awaitingTaskConfirmation = String(
    newTaskConfirmationPending,
  );
  activeTaskTitle.textContent = hasTask ? currentTask.title : "New task";
  syncConfigurationLock();
  syncConfigurationSaveState();
}

function beginNewTaskConfirmation(): void {
  if (newTaskConfirmationPending) {
    setInspectorCollapsed(false);
    confirmNewTaskButton.focus();
    return;
  }

  saveCurrentTask();
  configurationBeforeNewTask = readTaskConfiguration();
  inspectorWasCollapsedBeforeNewTask =
    appShell.dataset.inspectorCollapsed === "true";
  newTaskConfirmationPending = true;
  setNewTaskConfirmationError();
  newTaskConfirmation.hidden = false;
  taskConfigSave.hidden = true;
  syncTaskControls();
  setInspectorCollapsed(false);
  workspaceInput.focus();
}

function confirmNewTask(): void {
  if (!newTaskConfirmationPending || !validateNewTaskConfiguration()) {
    return;
  }

  const configuration = readTaskConfiguration();
  finishNewTaskConfirmation();

  if (
    !currentTask.taskId &&
    !currentTask.configurationId &&
    !currentTask.emptyState.hidden
  ) {
    currentTask.configuration = configuration;
    currentTask.configurationSaved = false;
    currentTask.configurationSaveError = undefined;
    syncWorkspaceShortcut(configuration.workspace);
    promptInput.value = "";
    syncTaskControls();
    renderTaskList();
    restoreInspectorAfterNewTaskConfirmation();
    promptInput.focus();
    return;
  }

  cancelPendingTranscriptScroll();
  const nextEmptyState = emptyStateTemplate.cloneNode(true) as HTMLElement;
  const task = createTask(nextEmptyState, configuration);
  tasks.unshift(task);
  currentTask.content.hidden = true;
  currentTask = task;
  applyTaskConfiguration(task.configuration);
  promptInput.value = "";
  transcript.append(task.content);
  transcript.scrollTop = 0;
  syncTaskControls();
  renderTaskList();
  restoreInspectorAfterNewTaskConfirmation();
  promptInput.focus();
}

function cancelNewTask(): void {
  if (!newTaskConfirmationPending) {
    return;
  }

  const previousConfiguration = configurationBeforeNewTask;
  finishNewTaskConfirmation();
  if (previousConfiguration) {
    applyTaskConfiguration(previousConfiguration);
  }
  syncTaskControls();
  restoreInspectorAfterNewTaskConfirmation();
  promptInput.focus();
}

function finishNewTaskConfirmation(): void {
  newTaskConfirmationPending = false;
  configurationBeforeNewTask = undefined;
  newTaskConfirmation.hidden = true;
  taskConfigSave.hidden = false;
  setNewTaskConfirmationError();
}

function restoreInspectorAfterNewTaskConfirmation(): void {
  setInspectorCollapsed(inspectorWasCollapsedBeforeNewTask);
}

function validateNewTaskConfiguration(): boolean {
  const error = taskConfigurationValidationError();
  if (error) {
    setNewTaskConfirmationError(error.message);
    error.input.focus();
    return false;
  }

  setNewTaskConfirmationError();
  return true;
}

function taskConfigurationValidationError():
  | { message: string; input: HTMLInputElement | HTMLSelectElement }
  | undefined {
  const workspace = workspaceInput.value.trim();
  if (!workspace) {
    return {
      message: "Choose a workspace for the task.",
      input: workspaceInput,
    };
  }

  if (providerInput.value === "openai-compatible") {
    const requiredFields: Array<{
      input: HTMLInputElement;
      label: string;
    }> = [
      { input: modelInput, label: "model" },
      { input: baseUrlInput, label: "Base URL" },
      { input: apiKeyInput, label: "API key" },
    ];
    const missingField = requiredFields.find(({ input }) => !input.value.trim());
    if (missingField) {
      return {
        message: `Add a ${missingField.label} for OpenAI compatible.`,
        input: missingField.input,
      };
    }

    if (!isHttpUrl(baseUrlInput.value.trim())) {
      return {
        message: "Base URL must be a valid HTTP or HTTPS URL.",
        input: baseUrlInput,
      };
    }
  }

  return undefined;
}

function setNewTaskConfirmationError(message?: string): void {
  newTaskConfirmationError.textContent = message ?? "";
  newTaskConfirmationError.hidden = !message;
}

async function saveTaskConfiguration(): Promise<void> {
  if (currentTask.configurationSaving || currentTask.running) {
    return;
  }

  const validationError = taskConfigurationValidationError();
  if (validationError) {
    currentTask.configurationSaved = false;
    currentTask.configurationSaveError = validationError.message;
    syncConfigurationSaveState();
    validationError.input.focus();
    return;
  }

  const task = currentTask;
  const configuration = readTaskConfiguration();
  const configurationId =
    task.taskId ?? task.configurationId ?? crypto.randomUUID();
  task.configuration = configuration;
  task.configurationSaving = true;
  task.configurationSaveError = undefined;
  syncConfigurationSaveState();
  syncConfigurationLock();

  try {
    if ("__TAURI_INTERNALS__" in window) {
      await client.saveTaskConfiguration({
        taskId: configurationId,
        workspace: configuration.workspace.trim(),
        approvalMode: configuration.approvalMode,
        providerId:
          configuration.provider === "openai-compatible"
            ? "openai-compatible"
            : undefined,
        modelId:
          configuration.provider === "openai-compatible"
            ? optionalValue(configuration.model)
            : undefined,
        baseUrl:
          configuration.provider === "openai-compatible"
            ? optionalValue(configuration.baseUrl)
            : undefined,
      });
    }
    task.configurationId = configurationId;
    task.configurationSaved = true;
    task.configurationSaveError = undefined;
  } catch (error) {
    task.configurationSaved = false;
    task.configurationSaveError =
      error instanceof Error ? error.message : String(error);
  } finally {
    task.configurationSaving = false;
    if (task === currentTask) {
      syncConfigurationSaveState();
      syncConfigurationLock();
    }
    renderTaskList();
  }
}

function syncConfigurationSaveState(): void {
  const task = currentTask;
  const needsRuntimeCredential =
    task.configurationSaved &&
    task.configuration.provider === "openai-compatible" &&
    !apiKeyInput.value.trim();
  const state = task.configurationSaveError
    ? "error"
    : task.configurationSaved
      ? "saved"
      : "dirty";
  taskConfigSave.dataset.state = state;
  taskConfigSave.toggleAttribute("aria-busy", task.configurationSaving);
  saveTaskConfigButton.disabled =
    task.configurationSaving ||
    task.running ||
    (task.configurationSaved && !task.configurationSaveError);

  saveTaskConfigIcon.className = task.configurationSaving
    ? "ph ph-spinner-gap"
    : task.configurationSaved
      ? "ph ph-check-circle"
      : task.configurationSaveError
        ? "ph ph-warning-circle"
        : "ph ph-floppy-disk";
  saveTaskConfigLabel.textContent = task.configurationSaving
    ? "Saving…"
    : task.configurationSaved
      ? "Saved"
      : "Save configuration";
  taskConfigStatus.textContent = task.configurationSaveError
    ? task.configurationSaveError
    : task.configurationSaved
      ? needsRuntimeCredential
        ? "Configuration saved. Enter the API key before running."
        : "Configuration saved for this task."
      : "Unsaved changes";
  taskConfigStatusIcon.className = task.configurationSaveError
    ? "ph ph-warning-circle"
    : task.configurationSaved
      ? "ph ph-check-circle"
      : "ph ph-warning-circle";
}

function switchTask(task: TaskRecord): void {
  if (task === currentTask) {
    return;
  }

  if (newTaskConfirmationPending) {
    setNewTaskConfirmationError(
      "Confirm or cancel the new task configuration before switching tasks.",
    );
    setInspectorCollapsed(false);
    confirmNewTaskButton.focus();
    return;
  }

  cancelPendingTranscriptScroll();
  saveCurrentTask();
  currentTask.content.hidden = true;
  currentTask = task;
  task.content.hidden = false;
  promptInput.value = "";
  applyTaskConfiguration(task.configuration);
  transcript.scrollTop = task.scrollTop;
  syncTaskControls();
  renderTaskList();
  promptInput.focus();
}

function saveCurrentTask(): void {
  currentTask.scrollTop = transcript.scrollTop;
  currentTask.configuration = readTaskConfiguration();
}

function handleConfigurationChange(): void {
  if (newTaskConfirmationPending) {
    return;
  }

  currentTask.configuration = readTaskConfiguration();
  currentTask.configurationSaved = false;
  currentTask.configurationSaveError = undefined;
  syncWorkspaceShortcut(currentTask.configuration.workspace);
  syncConfigurationSaveState();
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
      handleConfigurationChange();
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

function setInspectorCollapsed(collapsed: boolean): void {
  if (collapsed) {
    appShell.dataset.inspectorCollapsed = "true";
  } else {
    delete appShell.dataset.inspectorCollapsed;
  }
  inspectorPanel.toggleAttribute("inert", collapsed);
  inspectorPanel.setAttribute("aria-hidden", String(collapsed));
  inspectorReopen.hidden = !collapsed;
  if (collapsed) {
    inspectorReopen.focus();
  } else {
    inspectorToggle.focus();
  }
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
  defaultConfigSummary.hidden = true;
  openAiCompatibleFields.hidden = !usesCustomBaseUrl;
  modelInput.required = usesCustomBaseUrl;
  modelInput.disabled = !usesCustomBaseUrl;
  baseUrlInput.required = usesCustomBaseUrl;
  baseUrlInput.disabled = !usesCustomBaseUrl;
  apiKeyInput.required = usesCustomBaseUrl;
  apiKeyInput.disabled = !usesCustomBaseUrl;

  if (usesCustomBaseUrl) {
    modelConnectionNote.hidden = false;
    modelConnectionNote.textContent = defaultConfigAvailable
      ? "Enter an OpenAI-compatible endpoint. The default file remains unchanged."
      : defaultConfigLoadError ??
        "No readable default config was found. Enter the connection details below.";
  } else {
    modelConnectionNote.hidden = true;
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
    defaultConfigOption.textContent =
      config.modelId ?? config.providerId ?? "FunCode default";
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
  const locked =
    (currentTask.taskId !== undefined && !newTaskConfirmationPending) ||
    currentTask.configurationSaving;
  const usesCustomBaseUrl = providerInput.value === "openai-compatible";
  workspaceInput.disabled = locked;
  chooseWorkspaceButton.disabled = locked;
  providerInput.disabled = locked;
  modelInput.disabled = locked || !usesCustomBaseUrl;
  baseUrlInput.disabled = locked || !usesCustomBaseUrl;
  apiKeyInput.disabled =
    !usesCustomBaseUrl || (locked && apiKeyInput.value.trim().length > 0);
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
  syncWorkspaceShortcut(configuration.workspace);
  syncProviderFields();
  syncApprovalModeNote();
}

function createTask(
  taskEmptyState: HTMLElement,
  configuration: TaskConfiguration,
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
    configurationSaved: false,
    configurationSaving: false,
    configuration,
    emptyState: taskEmptyState,
    scrollTop: 0,
  };
}

async function restoreStoredTasks(storedTasks: StoredTask[]): Promise<void> {
  if (storedTasks.length === 0) {
    return;
  }

  cancelPendingTranscriptScroll();
  tasks.splice(0, tasks.length);
  transcript.replaceChildren();

  for (const stored of storedTasks) {
    const configuration: TaskConfiguration = {
      workspace: stored.configuration.workspace,
      provider: stored.configuration.providerId ?? "",
      model: stored.configuration.modelId ?? "",
      baseUrl: stored.configuration.baseUrl ?? "",
      apiKey: "",
      approvalMode: stored.configuration.approvalMode,
    };
    const restoredEmptyState = emptyStateTemplate.cloneNode(true) as HTMLElement;
    restoredEmptyState.hidden = stored.configuration.started;
    const task = createTask(restoredEmptyState, configuration);
    task.configurationId = stored.configuration.taskId;
    task.configurationSaved = true;
    if (stored.configuration.started) {
      task.taskId = stored.configuration.taskId;
    }
    task.title = stored.configuration.title;
    task.workspace = stored.configuration.workspace;
    task.lastRunFailed = stored.configuration.lastStatus === "failed";

    for (const record of stored.conversation) {
      if (record.type === "user.message") {
        appendUserMessage(task.content, record.prompt, task.renderKey);
      } else if (record.type === "agent.event") {
        const result = appendAgentEvent(task.content, record.event, task.renderKey);
        if (result?.failed) {
          task.lastRunFailed = true;
        }
      } else {
        appendNotice(task.content, record.message, record.tone, task.renderKey);
      }
    }
    task.content
      .querySelectorAll(".agent-activity")
      .forEach((activity) => activity.remove());

    task.content.hidden = tasks.length > 0;
    tasks.push(task);
    transcript.append(task.content);
  }

  currentTask = tasks[0];
  applyTaskConfiguration(currentTask.configuration);
  transcript.scrollTop = transcript.scrollHeight;
  currentTask.scrollTop = transcript.scrollTop;
  syncTaskControls();
  renderTaskList();
}

function renderTaskList(): void {
  const query = taskSearchInput?.value.trim().toLocaleLowerCase() ?? "";
  const visibleTasks = tasks.filter((task) => {
    const hasTask =
      task.taskId !== undefined ||
      task.configurationId !== undefined ||
      task.emptyState.hidden;
    if (!hasTask) {
      return false;
    }
    const matchesSearch =
      !query || task.title.toLocaleLowerCase().includes(query);
    return matchesSearch;
  });

  const items = visibleTasks.map((task) => {
    const button = document.createElement("button");
    button.className = "task-item";
    button.type = "button";
    button.dataset.active = String(task === currentTask);
    button.dataset.state = task.running
      ? "running"
      : task.lastRunFailed
        ? "failed"
        : "done";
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
            : task.configurationSaved
              ? "Configuration saved"
            : task.emptyState.hidden
              ? "Needs attention"
              : "Not started";

    button.append(title, state);
    button.addEventListener("click", () => switchTask(task));
    return button;
  });

  taskList.replaceChildren(...items);
  taskListEmpty.hidden = visibleTasks.length > 0 || query.length > 0;
}

function taskTitleFrom(prompt: string): string {
  const firstLine = prompt.split(/\r?\n/, 1)[0].trim();
  return firstLine.length > 46 ? `${firstLine.slice(0, 45).trimEnd()}…` : firstLine;
}

function isRecord(value: JsonValue | undefined): value is Record<string, JsonValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function compactWorkspacePath(path: string): string {
  const home = "/Users/";
  if (path.startsWith(home)) {
    const parts = path.split("/").filter(Boolean);
    return parts.length > 2 ? `~/${parts.slice(2).join("/")}` : "~";
  }
  return path;
}

function syncWorkspaceShortcut(workspace: string): void {
  workspaceShortcutLabel.textContent =
    compactWorkspacePath(workspace.trim()) || "No workspace selected";
}

function requireElement<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) {
    throw new Error(`Missing required element: ${selector}`);
  }
  return element;
}
