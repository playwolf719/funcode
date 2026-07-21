import "./styles.css";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  ApprovalMode,
  JsonValue,
  SidecarEvent,
  StartTaskPayload,
  StoredTask,
  WorkspaceFileEntry,
  WorkspaceFilesResult,
} from "@testcline/protocol";
import { AgentClient } from "./services/agent-client";
import {
  appendAgentEvent,
  appendAssistantMessage,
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

type ProjectFileMode = "text" | "pdf" | "image" | "docx" | "unsupported";
type DocxViewMode = "preview" | "edit";

type ModelConfiguration = Pick<
  TaskConfiguration,
  "provider" | "model" | "baseUrl"
>;

interface TaskRecord {
  key: string;
  renderKey: object;
  content: HTMLElement;
  taskId?: string;
  configurationId?: string;
  configurationSaved: boolean;
  configurationSaving: boolean;
  configurationSaveError?: string;
  pendingApiKey?: string;
  title: string;
  running: boolean;
  deleting: boolean;
  lastRunFailed: boolean;
  workspace?: string;
  configuration: TaskConfiguration;
  emptyState: HTMLElement;
  scrollTop: number;
}

const client = new AgentClient();
let nextTaskKey = 1;
const SAVED_CREDENTIAL_MASK = "••••••••••••";
const DEFAULT_API_KEY_PLACEHOLDER = "Enter once, or reuse saved key";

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
const activeTaskTitle =
  requireElement<HTMLElement>("#active-task-title");
const workspaceInput = requireElement<HTMLInputElement>("#workspace");
const workspaceShortcutLabel =
  requireElement<HTMLElement>("#workspace-shortcut-label");
const chooseWorkspaceButton =
  requireElement<HTMLButtonElement>("#choose-workspace");
const providerInput = requireElement<HTMLSelectElement>("#provider");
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
const activityLabel = requireElement<HTMLElement>("#activity-label");
const inspectorPanel = requireElement<HTMLElement>(".inspector");
const inspectorToggle =
  requireElement<HTMLButtonElement>("#inspector-toggle");
const inspectorReopen =
  requireElement<HTMLButtonElement>("#inspector-reopen");
const projectBrowserPanel =
  requireElement<HTMLElement>(".project-browser-panel");
const projectBrowserToggle =
  requireElement<HTMLButtonElement>("#project-browser-toggle");
const projectBrowserReopen =
  requireElement<HTMLButtonElement>("#project-browser-reopen");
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
const projectBrowserPath =
  requireElement<HTMLElement>("#project-browser-path");
const projectFileSearch =
  requireElement<HTMLInputElement>("#project-file-search");
const projectTree = requireElement<HTMLElement>("#project-tree");
const refreshProjectFilesButton =
  requireElement<HTMLButtonElement>("#refresh-project-files");
const projectAutoRefresh =
  requireElement<HTMLInputElement>("#project-auto-refresh");
const projectBrowserPanelTitle =
  requireElement<HTMLElement>("#project-browser-panel-title");
const projectBrowserView =
  requireElement<HTMLElement>("#project-browser-view");
const fileEditor = requireElement<HTMLElement>("#file-editor");
const closeFileEditorButton =
  requireElement<HTMLButtonElement>("#close-file-editor");
const fileEditorName = requireElement<HTMLElement>("#file-editor-name");
const fileEditorPath = requireElement<HTMLElement>("#file-editor-path");
const fileEditorState = requireElement<HTMLElement>("#file-editor-state");
const fileEditorContent =
  requireElement<HTMLTextAreaElement>("#file-editor-content");
const pdfPreview = requireElement<HTMLIFrameElement>("#pdf-preview");
const imagePreview = requireElement<HTMLElement>("#image-preview");
const imagePreviewContent =
  requireElement<HTMLImageElement>("#image-preview-content");
const docxEditor = requireElement<HTMLElement>("#docx-editor");
const docxPreview = requireElement<HTMLElement>("#docx-preview");
const docxEditorContent =
  requireElement<HTMLTextAreaElement>("#docx-editor-content");
const docxPreviewTab =
  requireElement<HTMLButtonElement>("#docx-preview-tab");
const docxEditTab = requireElement<HTMLButtonElement>("#docx-edit-tab");
const fileEditorStatus = requireElement<HTMLElement>("#file-editor-status");
const saveProjectFileButton =
  requireElement<HTMLButtonElement>("#save-project-file");

let apiKeyUsesSavedCredential = false;
let credentialLookupVersion = 0;
const savedModelConnections = new Map<string, boolean>();
let currentTask = createTask(
  emptyState,
  withoutCredential(readTaskConfiguration()),
);
const tasks: TaskRecord[] = [currentTask];
let pendingTranscriptScroll: number | undefined;
let newTaskConfirmationPending = false;
let configurationBeforeNewTask: TaskConfiguration | undefined;
let lastUsedModelConfiguration: ModelConfiguration | undefined;
let inspectorWasCollapsedBeforeNewTask = true;
let projectBrowserWorkspace = "";
let projectBrowserError = "";
let projectSearchResults: WorkspaceFilesResult | undefined;
let projectSearchTimer: number | undefined;
let projectAutoRefreshTimer: number | undefined;
let projectLoadVersion = 0;
const projectDirectoryCache = new Map<string, WorkspaceFilesResult>();
const expandedProjectDirectories = new Set<string>([""]);
const loadingProjectPaths = new Set<string>();
let openProjectFilePath: string | undefined;
let savedProjectFileContent = "";
let projectFileLoading = false;
let projectFileSaving = false;
let projectFileError = "";
let projectFileSaveError = "";
let projectFileLoadVersion = 0;
let projectFileMode: ProjectFileMode = "text";
let projectBinaryBytes: Uint8Array | undefined;
let projectBinaryObjectUrl: string | undefined;
let savedDocxText = "";
let docxViewMode: DocxViewMode = "preview";
transcript.replaceChildren(currentTask.content);
renderTaskList();

window.addEventListener("DOMContentLoaded", () => {
  void initialize();
});

window.addEventListener("beforeunload", (event) => {
  if (hasUnsavedProjectFile()) {
    event.preventDefault();
  }
  if (projectSearchTimer !== undefined) {
    window.clearTimeout(projectSearchTimer);
  }
  if (projectAutoRefreshTimer !== undefined) {
    window.clearInterval(projectAutoRefreshTimer);
  }
  void client.disconnect();
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  void submitTaskPrompt();
});

workspaceInput.addEventListener("input", () => {
  handleConfigurationChange();
  syncProjectBrowserWorkspace(false);
  scheduleProjectBrowserLoad();
});
providerInput.addEventListener("change", () => {
  syncProviderFields();
  handleConfigurationChange();
  void refreshSavedCredentialState();
});
modelInput.addEventListener("input", () => {
  handleConfigurationChange();
  void refreshSavedCredentialState();
});
baseUrlInput.addEventListener("input", () => {
  handleConfigurationChange();
  void refreshSavedCredentialState();
});
apiKeyInput.addEventListener("focus", () => {
  if (apiKeyUsesSavedCredential) {
    apiKeyInput.value = "";
  }
});
apiKeyInput.addEventListener("blur", () => {
  if (apiKeyUsesSavedCredential && !apiKeyInput.value) {
    apiKeyInput.value = SAVED_CREDENTIAL_MASK;
  }
});
apiKeyInput.addEventListener("input", () => {
  credentialLookupVersion += 1;
  if (apiKeyUsesSavedCredential) {
    setApiKeySavedState(false);
  }
  handleConfigurationChange();
});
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
transcript.addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) {
    return;
  }

  const button = event.target.closest<HTMLButtonElement>("[data-example]");
  if (!button) {
    return;
  }

  promptInput.value = button.dataset.example ?? "";
  promptInput.focus();
});
inspectorToggle.addEventListener("click", () => {
  setInspectorCollapsed(true);
});
inspectorReopen.addEventListener("click", () => {
  setInspectorCollapsed(appShell.dataset.inspectorCollapsed !== "true");
});
projectBrowserToggle.addEventListener("click", () => {
  setProjectBrowserCollapsed(true);
});
projectBrowserReopen.addEventListener("click", () => {
  setProjectBrowserCollapsed(
    appShell.dataset.projectBrowserCollapsed !== "true",
  );
});
projectFileSearch.addEventListener("input", () => {
  if (projectSearchTimer !== undefined) {
    window.clearTimeout(projectSearchTimer);
  }
  projectSearchTimer = window.setTimeout(() => {
    projectSearchTimer = undefined;
    void refreshProjectFiles();
  }, 260);
});
refreshProjectFilesButton.addEventListener("click", () => {
  void refreshProjectFiles(true);
});
projectAutoRefresh.addEventListener("change", scheduleProjectAutoRefresh);
closeFileEditorButton.addEventListener("click", () => {
  closeProjectFileEditor();
});
fileEditorContent.addEventListener("input", () => {
  projectFileSaveError = "";
  renderProjectFileEditor();
});
fileEditorContent.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLocaleLowerCase() === "s") {
    event.preventDefault();
    void saveProjectFile();
  }
});
docxEditorContent.addEventListener("input", () => {
  projectFileSaveError = "";
  renderProjectFileEditor();
});
docxEditorContent.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLocaleLowerCase() === "s") {
    event.preventDefault();
    void saveProjectFile();
  }
});
docxPreviewTab.addEventListener("click", () => {
  docxViewMode = "preview";
  renderProjectFileEditor();
});
docxEditTab.addEventListener("click", () => {
  docxViewMode = "edit";
  renderProjectFileEditor();
  docxEditorContent.focus();
});
saveProjectFileButton.addEventListener("click", () => {
  void saveProjectFile();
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
  syncProviderFields();
  syncApprovalModeNote();
  setStatus("Starting agent");
  client.subscribe(handleSidecarEvent);

  try {
    handleConfigurationChange();
    await client.connect();
    const storedTasks = await client.listTasks();
    await restoreStoredTasks(storedTasks);
    if (storedTasks.length === 0) {
      beginNewTaskConfirmation();
    }
  } catch (error) {
    if (!("__TAURI_INTERNALS__" in window)) {
      handleConfigurationChange();
      setStatus("Ready");
      beginNewTaskConfirmation();
      return;
    }
    handleConfigurationChange();
    showError(error);
    setStatus("Agent unavailable");
    beginNewTaskConfirmation();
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
  const apiKey = usesCustomBaseUrl
    ? optionalValue(readApiKeyValue()) ?? currentTask.pendingApiKey
    : undefined;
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

  const requiresCredential = !apiKey && !currentTask.configurationId;
  if (usesCustomBaseUrl && (!modelId || !baseUrl || requiresCredential)) {
    appendNotice(
      currentTask.content,
      "Add a model, Base URL, and API key for OpenAI compatible.",
      "warn",
      currentTask.renderKey,
    );
    const firstMissingInput = [
      [modelId, modelInput],
      [baseUrl, baseUrlInput],
      [requiresCredential ? undefined : "stored", apiKeyInput],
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
    submittedTask.pendingApiKey = undefined;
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
      setStatus("Ready");
      break;
    case "system.status":
      setStatus(event.detail ?? labelForStatus(event.status));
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
  configurationBeforeNewTask = withoutCredential(readTaskConfiguration());
  applyModelConfiguration(
    lastUsedModelConfiguration ??
      modelConfigurationFrom(configurationBeforeNewTask),
  );
  workspaceInput.value = "";
  syncWorkspaceShortcut("");
  inspectorWasCollapsedBeforeNewTask =
    appShell.dataset.inspectorCollapsed === "true";
  newTaskConfirmationPending = true;
  setNewTaskConfirmationError();
  newTaskConfirmation.hidden = false;
  taskConfigSave.hidden = true;
  syncTaskControls();
  renderTaskList();
  setInspectorCollapsed(false);
  workspaceInput.focus();
}

async function confirmNewTask(): Promise<void> {
  if (!newTaskConfirmationPending || !validateNewTaskConfiguration()) {
    return;
  }

  const configuration = readTaskConfiguration();
  confirmNewTaskButton.disabled = true;
  if (
    !currentTask.taskId &&
    !currentTask.configurationId &&
    !currentTask.emptyState.hidden
  ) {
    currentTask.configuration = withoutCredential(configuration);
    currentTask.configurationSaved = false;
    currentTask.configurationSaveError = undefined;
    syncWorkspaceShortcut(configuration.workspace);
    promptInput.value = "";
    syncTaskControls();
    renderTaskList();
  } else {
    cancelPendingTranscriptScroll();
    const nextEmptyState = emptyStateTemplate.cloneNode(true) as HTMLElement;
    const task = createTask(
      nextEmptyState,
      withoutCredential(configuration),
    );
    tasks.unshift(task);
    currentTask.content.hidden = true;
    currentTask = task;
    applyTaskConfiguration(task.configuration);
    promptInput.value = "";
    transcript.append(task.content);
    transcript.scrollTop = 0;
    syncTaskControls();
    renderTaskList();
  }

  const configurationSaved = await saveTaskConfiguration();
  finishNewTaskConfirmation();
  confirmNewTaskButton.disabled = false;
  syncTaskControls();

  if (configurationSaved) {
    restoreInspectorAfterNewTaskConfirmation();
    promptInput.focus();
  } else {
    setInspectorCollapsed(false);
    saveTaskConfigButton.focus();
  }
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
  renderTaskList();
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

async function saveTaskConfiguration(): Promise<boolean> {
  if (currentTask.configurationSaving || currentTask.running) {
    return false;
  }

  const validationError = taskConfigurationValidationError();
  if (validationError) {
    currentTask.configurationSaved = false;
    currentTask.configurationSaveError = validationError.message;
    syncConfigurationSaveState();
    validationError.input.focus();
    return false;
  }

  const task = currentTask;
  const configuration = readTaskConfiguration();
  const configurationId =
    task.taskId ?? task.configurationId ?? crypto.randomUUID();
  task.configuration = withoutCredential(configuration);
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
        apiKey:
          configuration.provider === "openai-compatible"
            ? optionalValue(configuration.apiKey)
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
    task.pendingApiKey = optionalValue(configuration.apiKey);
    if (configuration.provider === "openai-compatible") {
      savedModelConnections.set(
        modelConnectionKey(configuration),
        true,
      );
      setApiKeySavedState(true);
    } else {
      setApiKeySavedState(false);
    }
    rememberModelConfiguration(task.configuration);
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

  return task.configurationSaved;
}

function syncConfigurationSaveState(): void {
  const task = currentTask;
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
      ? "Configuration and credential saved for this task."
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
  setInspectorCollapsed(true, false);
  setProjectBrowserCollapsed(true, false);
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
  currentTask.configuration = withoutCredential(readTaskConfiguration());
}

function handleConfigurationChange(): void {
  if (newTaskConfirmationPending) {
    return;
  }

  currentTask.configuration = withoutCredential(readTaskConfiguration());
  currentTask.configurationSaved = false;
  currentTask.configurationSaveError = undefined;
  currentTask.pendingApiKey = undefined;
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
      syncProjectBrowserWorkspace(true);
    }
  } catch (error) {
    showError(error);
  }
}

function scheduleProjectBrowserLoad(): void {
  if (projectSearchTimer !== undefined) {
    window.clearTimeout(projectSearchTimer);
  }
  projectSearchTimer = window.setTimeout(() => {
    projectSearchTimer = undefined;
    syncProjectBrowserWorkspace(true);
  }, 360);
}

function syncProjectBrowserWorkspace(load: boolean): void {
  const workspace = workspaceInput.value.trim();
  const changed = workspace !== projectBrowserWorkspace;
  if (changed) {
    resetProjectFileEditor();
    projectBrowserWorkspace = workspace;
    projectBrowserError = "";
    projectSearchResults = undefined;
    projectLoadVersion += 1;
    projectDirectoryCache.clear();
    expandedProjectDirectories.clear();
    expandedProjectDirectories.add("");
    loadingProjectPaths.clear();
    projectFileSearch.value = "";
  }

  projectBrowserPath.textContent = workspace
    ? compactWorkspacePath(workspace)
    : "尚未选择项目文件夹";
  projectBrowserPath.title = workspace;
  projectFileSearch.disabled = !workspace;
  refreshProjectFilesButton.disabled = !workspace;
  renderProjectTree();
  scheduleProjectAutoRefresh();

  if (load && workspace && !projectDirectoryCache.has("")) {
    void refreshProjectFiles();
  }
}

async function refreshProjectFiles(force = false): Promise<void> {
  const workspace = projectBrowserWorkspace;
  if (!workspace) {
    renderProjectTree();
    return;
  }

  const query = projectFileSearch.value.trim();
  if (query) {
    await loadProjectSearch(workspace, query);
    return;
  }

  projectSearchResults = undefined;
  const paths = force
    ? [...expandedProjectDirectories]
    : [""];
  await Promise.all(paths.map((path) => loadProjectDirectory(path, true)));
}

async function loadProjectDirectory(
  relativePath: string,
  force = false,
): Promise<void> {
  if (
    !projectBrowserWorkspace ||
    loadingProjectPaths.has(relativePath) ||
    (!force && projectDirectoryCache.has(relativePath))
  ) {
    return;
  }

  const workspace = projectBrowserWorkspace;
  const version = projectLoadVersion;
  loadingProjectPaths.add(relativePath);
  projectBrowserError = "";
  updateProjectBrowserBusyState();
  renderProjectTree();

  try {
    const result = await requestWorkspaceFiles({ workspace, relativePath });
    if (version !== projectLoadVersion || workspace !== projectBrowserWorkspace) {
      return;
    }
    projectDirectoryCache.set(relativePath, result);
  } catch (error) {
    if (version === projectLoadVersion) {
      projectBrowserError =
        error instanceof Error ? error.message : String(error);
    }
  } finally {
    if (version === projectLoadVersion) {
      loadingProjectPaths.delete(relativePath);
      updateProjectBrowserBusyState();
      renderProjectTree();
    }
  }
}

async function loadProjectSearch(
  workspace: string,
  query: string,
): Promise<void> {
  const version = projectLoadVersion;
  const searchKey = "__search__";
  loadingProjectPaths.add(searchKey);
  projectBrowserError = "";
  projectSearchResults = undefined;
  updateProjectBrowserBusyState();
  renderProjectTree();

  try {
    const result = await requestWorkspaceFiles({ workspace, query });
    if (
      version !== projectLoadVersion ||
      workspace !== projectBrowserWorkspace ||
      query !== projectFileSearch.value.trim()
    ) {
      return;
    }
    projectSearchResults = result;
  } catch (error) {
    if (version === projectLoadVersion) {
      projectBrowserError =
        error instanceof Error ? error.message : String(error);
    }
  } finally {
    if (version === projectLoadVersion) {
      loadingProjectPaths.delete(searchKey);
      updateProjectBrowserBusyState();
      renderProjectTree();
    }
  }
}

async function requestWorkspaceFiles(payload: {
  workspace: string;
  relativePath?: string;
  query?: string;
}): Promise<WorkspaceFilesResult> {
  if ("__TAURI_INTERNALS__" in window) {
    return client.listWorkspaceFiles(payload);
  }
  return previewWorkspaceFiles(payload.relativePath ?? "", payload.query);
}

function previewWorkspaceFiles(
  relativePath: string,
  query?: string,
): WorkspaceFilesResult {
  const previewEntries: Record<string, WorkspaceFileEntry[]> = {
    "": [
      { name: "my", relativePath: "my", kind: "directory" },
      { name: "yzmx", relativePath: "yzmx", kind: "directory" },
      {
        name: "01_统一认证对接接口文档V4(2).pdf",
        relativePath: "01_统一认证对接接口文档V4(2).pdf",
        kind: "file",
      },
      {
        name: "成本会计期末复习重点.pdf",
        relativePath: "成本会计期末复习重点.pdf",
        kind: "file",
      },
      {
        name: "产品说明.docx",
        relativePath: "产品说明.docx",
        kind: "file",
      },
      {
        name: "界面预览.png",
        relativePath: "界面预览.png",
        kind: "file",
      },
    ],
    my: [
      {
        name: "Resume - Benjamin Deng.pdf",
        relativePath: "my/Resume - Benjamin Deng.pdf",
        kind: "file",
      },
      { name: "rds.pdf", relativePath: "my/rds.pdf", kind: "file" },
      { name: "tag.yaml", relativePath: "my/tag.yaml", kind: "file" },
    ],
    yzmx: [],
  };

  const normalizedQuery = query?.trim().toLocaleLowerCase();
  if (normalizedQuery) {
    return {
      entries: Object.values(previewEntries)
        .flat()
        .filter((entry) =>
          entry.name.toLocaleLowerCase().includes(normalizedQuery),
        ),
      truncated: false,
    };
  }

  return {
    entries: previewEntries[relativePath] ?? [],
    truncated: false,
  };
}

function renderProjectTree(): void {
  if (!projectBrowserWorkspace) {
    projectTree.replaceChildren(
      createProjectTreeState(
        "ph ph-folder-dashed",
        "选择项目文件夹后即可浏览目录结构。",
      ),
    );
    return;
  }

  if (projectBrowserError) {
    const state = createProjectTreeState(
      "ph ph-warning-circle",
      projectBrowserError,
    );
    state.dataset.tone = "error";
    projectTree.replaceChildren(state);
    return;
  }

  const query = projectFileSearch.value.trim();
  if (query) {
    renderProjectSearchResults(query);
    return;
  }

  const rootResult = projectDirectoryCache.get("");
  if (!rootResult) {
    projectTree.replaceChildren(
      createProjectTreeState("ph ph-spinner-gap", "正在读取项目文件…"),
    );
    return;
  }

  const fragment = document.createDocumentFragment();
  fragment.append(createProjectRootRow());
  for (const entry of rootResult.entries) {
    fragment.append(createProjectTreeEntry(entry, 1));
  }
  if (rootResult.truncated) {
    fragment.append(createProjectTreeLimitMessage(1));
  }
  if (rootResult.entries.length === 0) {
    fragment.append(createProjectTreeEmptyMessage(1));
  }
  projectTree.replaceChildren(fragment);
}

function renderProjectSearchResults(query: string): void {
  if (!projectSearchResults) {
    projectTree.replaceChildren(
      createProjectTreeState("ph ph-spinner-gap", `正在搜索“${query}”…`),
    );
    return;
  }

  if (projectSearchResults.entries.length === 0) {
    projectTree.replaceChildren(
      createProjectTreeState("ph ph-magnifying-glass", "未找到匹配的文件。"),
    );
    return;
  }

  const fragment = document.createDocumentFragment();
  for (const entry of projectSearchResults.entries) {
    const row = document.createElement(
      entry.kind === "file" ? "button" : "div",
    );
    row.className = "project-tree__row project-tree__search-result";
    row.setAttribute("role", "treeitem");
    row.title = entry.relativePath;
    if (row instanceof HTMLButtonElement) {
      row.type = "button";
      row.addEventListener("click", () => {
        void openProjectFile(entry.relativePath);
      });
    }

    const icon = document.createElement("i");
    icon.className = iconClassForProjectEntry(entry);
    icon.setAttribute("aria-hidden", "true");
    const copy = document.createElement("span");
    const name = document.createElement("strong");
    name.textContent = entry.name;
    const path = document.createElement("small");
    path.textContent = parentProjectPath(entry.relativePath);
    copy.append(name, path);
    row.append(icon, copy);
    fragment.append(row);
  }
  if (projectSearchResults.truncated) {
    fragment.append(createProjectTreeLimitMessage(0));
  }
  projectTree.replaceChildren(fragment);
}

function createProjectRootRow(): HTMLElement {
  const row = document.createElement("div");
  row.className = "project-tree__row project-tree__row--root";
  row.setAttribute("role", "treeitem");
  row.setAttribute("aria-expanded", "true");

  const caret = document.createElement("i");
  caret.className = "ph ph-caret-down project-tree__caret";
  caret.setAttribute("aria-hidden", "true");
  const icon = document.createElement("i");
  icon.className = "ph ph-folder-open project-tree__icon";
  icon.setAttribute("aria-hidden", "true");
  const label = document.createElement("strong");
  label.textContent = projectRootName(projectBrowserWorkspace);
  row.append(caret, icon, label);
  return row;
}

function createProjectTreeEntry(
  entry: WorkspaceFileEntry,
  depth: number,
): HTMLElement {
  const item = document.createElement("div");
  item.className = "project-tree__item";
  item.style.setProperty("--tree-depth", String(depth));

  if (entry.kind === "directory") {
    const expanded = expandedProjectDirectories.has(entry.relativePath);
    const button = document.createElement("button");
    button.className = "project-tree__row";
    button.type = "button";
    button.setAttribute("role", "treeitem");
    button.setAttribute("aria-expanded", String(expanded));
    button.title = entry.relativePath;

    const caret = document.createElement("i");
    caret.className = expanded
      ? "ph ph-caret-down project-tree__caret"
      : "ph ph-caret-right project-tree__caret";
    caret.setAttribute("aria-hidden", "true");
    const icon = document.createElement("i");
    icon.className = expanded
      ? "ph ph-folder-open project-tree__icon"
      : "ph ph-folder project-tree__icon";
    icon.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.textContent = entry.name;
    button.append(caret, icon, label);
    button.addEventListener("click", () => {
      if (expanded) {
        expandedProjectDirectories.delete(entry.relativePath);
        renderProjectTree();
      } else {
        expandedProjectDirectories.add(entry.relativePath);
        renderProjectTree();
        void loadProjectDirectory(entry.relativePath);
      }
      scheduleProjectAutoRefresh();
    });
    item.append(button);

    if (expanded) {
      const result = projectDirectoryCache.get(entry.relativePath);
      if (!result) {
        item.append(createProjectTreeLoadingMessage(depth + 1));
      } else if (result.entries.length === 0) {
        item.append(createProjectTreeEmptyMessage(depth + 1));
      } else {
        for (const child of result.entries) {
          item.append(createProjectTreeEntry(child, depth + 1));
        }
        if (result.truncated) {
          item.append(createProjectTreeLimitMessage(depth + 1));
        }
      }
    }
    return item;
  }

  const row = document.createElement("button");
  row.className = "project-tree__row project-tree__row--file";
  row.type = "button";
  row.setAttribute("role", "treeitem");
  row.title = entry.relativePath;
  const spacer = document.createElement("span");
  spacer.className = "project-tree__caret";
  const icon = document.createElement("i");
  icon.className = iconClassForProjectEntry(entry);
  icon.setAttribute("aria-hidden", "true");
  const label = document.createElement("span");
  label.textContent = entry.name;
  row.append(spacer, icon, label);
  row.addEventListener("click", () => {
    void openProjectFile(entry.relativePath);
  });
  item.append(row);
  return item;
}

async function openProjectFile(relativePath: string): Promise<void> {
  if (
    openProjectFilePath !== relativePath &&
    !confirmDiscardProjectFileChanges()
  ) {
    return;
  }

  const workspace = projectBrowserWorkspace;
  if (!workspace) {
    return;
  }

  const version = ++projectFileLoadVersion;
  releaseProjectBinaryPreview();
  openProjectFilePath = relativePath;
  projectFileMode = projectFileModeForPath(relativePath);
  projectBinaryBytes = undefined;
  savedProjectFileContent = "";
  savedDocxText = "";
  fileEditorContent.value = "";
  docxEditorContent.value = "";
  docxPreview.replaceChildren();
  docxViewMode = "preview";
  projectFileLoading = true;
  projectFileSaving = false;
  projectFileError = "";
  projectFileSaveError = "";
  setProjectFileEditorOpen(true);
  renderProjectFileEditor();

  try {
    if (projectFileMode === "unsupported") {
      throw new Error("暂不支持旧版 .doc 文件，请先转换为 .docx。");
    } else if (projectFileMode === "text") {
      const result = await requestWorkspaceFile(workspace, relativePath);
      if (
        version !== projectFileLoadVersion ||
        workspace !== projectBrowserWorkspace
      ) {
        return;
      }
      savedProjectFileContent = result.content;
      fileEditorContent.value = result.content;
    } else {
      const result = await requestWorkspaceFileBinary(workspace, relativePath);
      const bytes = base64ToBytes(result.contentBase64);
      const docxDocument =
        projectFileMode === "docx" ? await loadDocxDocument(bytes) : undefined;
      if (
        version !== projectFileLoadVersion ||
        workspace !== projectBrowserWorkspace
      ) {
        return;
      }
      projectBinaryBytes = bytes;
      if (projectFileMode === "pdf" || projectFileMode === "image") {
        projectBinaryObjectUrl = URL.createObjectURL(
          new Blob([bytes], { type: result.mimeType || "application/pdf" }),
        );
        if (projectFileMode === "pdf") {
          pdfPreview.src = projectBinaryObjectUrl;
        } else {
          imagePreviewContent.src = projectBinaryObjectUrl;
          imagePreviewContent.alt = `${relativePath} 预览`;
        }
      } else if (docxDocument) {
        savedDocxText = docxDocument.text;
        docxEditorContent.value = docxDocument.text;
        setDocxPreviewHtml(docxDocument.html);
      }
    }
  } catch (error) {
    if (version === projectFileLoadVersion) {
      projectFileError = error instanceof Error ? error.message : String(error);
    }
  } finally {
    if (version === projectFileLoadVersion) {
      projectFileLoading = false;
      renderProjectFileEditor();
      if (!projectFileError && projectFileMode === "text") {
        fileEditorContent.focus();
      }
    }
  }
}

async function requestWorkspaceFileBinary(
  workspace: string,
  relativePath: string,
): Promise<{ contentBase64: string; mimeType: string }> {
  if ("__TAURI_INTERNALS__" in window) {
    return client.readWorkspaceFileBinary({ workspace, relativePath });
  }
  if (projectFileMode === "pdf") {
    return {
      contentBase64: createPreviewPdfBase64(),
      mimeType: "application/pdf",
    };
  }
  if (projectFileMode === "docx") {
    return {
      contentBase64: await createPreviewDocxBase64(),
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    };
  }
  if (projectFileMode === "image") {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="760" viewBox="0 0 1200 760">' +
      '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#eef0ff"/><stop offset="1" stop-color="#dfe7ff"/></linearGradient></defs>' +
      '<rect width="1200" height="760" rx="32" fill="url(#g)"/><circle cx="320" cy="300" r="120" fill="#4058e8" opacity=".82"/>' +
      '<path d="M120 650 430 390l190 150 170-210 290 320Z" fill="#243565" opacity=".78"/>' +
      '<text x="600" y="130" text-anchor="middle" font-family="sans-serif" font-size="44" fill="#25345a">FunCode Image Preview</text></svg>';
    return {
      contentBase64: window.btoa(svg),
      mimeType: "image/svg+xml",
    };
  }
  throw new Error("此文件暂不支持二进制预览。");
}

async function requestWorkspaceFile(
  workspace: string,
  relativePath: string,
): Promise<{ relativePath: string; content: string }> {
  if ("__TAURI_INTERNALS__" in window) {
    return client.readWorkspaceFile({ workspace, relativePath });
  }
  return {
    relativePath,
    content: previewWorkspaceFileContent(relativePath),
  };
}

function previewWorkspaceFileContent(relativePath: string): string {
  const extension = relativePath.split(".").pop()?.toLocaleLowerCase();
  if (["pdf", "png", "jpg", "jpeg", "gif", "webp", "zip"].includes(extension ?? "")) {
    throw new Error("此文件不是可编辑的 UTF-8 文本文件。");
  }
  return `# ${relativePath}\n\n在桌面应用中，这里会显示文件的真实内容。\n`;
}

function projectFileModeForPath(relativePath: string): ProjectFileMode {
  const extension = relativePath.split(".").pop()?.toLocaleLowerCase();
  if (extension === "pdf") {
    return "pdf";
  }
  if (extension === "docx") {
    return "docx";
  }
  if (
    ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "avif"].includes(
      extension ?? "",
    )
  ) {
    return "image";
  }
  if (extension === "doc") {
    return "unsupported";
  }
  return "text";
}

function createPreviewPdfBase64(): string {
  const stream = "BT /F1 22 Tf 72 740 Td (FunCode PDF Preview) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (const offset of offsets.slice(1)) {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n`;
  pdf += `startxref\n${xrefOffset}\n%%EOF`;
  return window.btoa(pdf);
}

async function createPreviewDocxBase64(): Promise<string> {
  const { default: PizZip } = await import("pizzip");
  const zip = new PizZip();
  zip.file(
    "[Content_Types].xml",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      "</Types>",
  );
  zip.file(
    "_rels/.rels",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      "</Relationships>",
  );
  zip.file(
    "word/document.xml",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      `<w:document xmlns:w="${WORDPROCESSINGML_NAMESPACE}"><w:body>` +
      '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>FunCode DOCX Preview</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Switch to Edit Text to update these paragraphs.</w:t></w:r></w:p>' +
      '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>' +
      "</w:body></w:document>",
  );
  return zip.generate({ type: "base64", compression: "DEFLATE" });
}

async function saveProjectFile(): Promise<void> {
  const workspace = projectBrowserWorkspace;
  const relativePath = openProjectFilePath;
  if (
    !workspace ||
    !relativePath ||
    projectFileLoading ||
    projectFileSaving ||
    projectFileError ||
    !hasUnsavedProjectFile()
  ) {
    return;
  }

  projectFileSaving = true;
  projectFileSaveError = "";
  renderProjectFileEditor();
  try {
    if (projectFileMode === "docx") {
      if (!projectBinaryBytes) {
        throw new Error("DOCX 文件尚未加载完成。");
      }
      const content = docxEditorContent.value;
      const updatedBytes = await updateDocxParagraphText(
        projectBinaryBytes,
        content,
      );
      if ("__TAURI_INTERNALS__" in window) {
        await client.writeWorkspaceFileBinary({
          workspace,
          relativePath,
          contentBase64: bytesToBase64(updatedBytes),
        });
      }
      if (
        workspace !== projectBrowserWorkspace ||
        relativePath !== openProjectFilePath
      ) {
        return;
      }
      projectBinaryBytes = updatedBytes;
      savedDocxText = content;
      try {
        const updatedDocument = await loadDocxDocument(updatedBytes);
        setDocxPreviewHtml(updatedDocument.html);
      } catch (error) {
        projectFileSaveError = `文件已保存，但预览更新失败：${
          error instanceof Error ? error.message : String(error)
        }`;
      }
    } else {
      const content = fileEditorContent.value;
      if ("__TAURI_INTERNALS__" in window) {
        await client.writeWorkspaceFile({ workspace, relativePath, content });
      }
      if (
        workspace !== projectBrowserWorkspace ||
        relativePath !== openProjectFilePath
      ) {
        return;
      }
      savedProjectFileContent = content;
    }
  } catch (error) {
    projectFileSaveError = `保存失败：${
      error instanceof Error ? error.message : String(error)
    }`;
  } finally {
    projectFileSaving = false;
    renderProjectFileEditor();
    if (!projectFileSaveError) {
      fileEditorContent.focus();
    }
  }
}

function closeProjectFileEditor(): void {
  if (!confirmDiscardProjectFileChanges()) {
    return;
  }
  resetProjectFileEditor();
  projectFileSearch.focus();
}

function resetProjectFileEditor(): void {
  projectFileLoadVersion += 1;
  releaseProjectBinaryPreview();
  openProjectFilePath = undefined;
  projectFileMode = "text";
  projectBinaryBytes = undefined;
  savedProjectFileContent = "";
  savedDocxText = "";
  fileEditorContent.value = "";
  docxEditorContent.value = "";
  docxPreview.replaceChildren();
  docxViewMode = "preview";
  projectFileLoading = false;
  projectFileSaving = false;
  projectFileError = "";
  projectFileSaveError = "";
  setProjectFileEditorOpen(false);
}

function setProjectFileEditorOpen(open: boolean): void {
  projectBrowserView.hidden = open;
  fileEditor.hidden = !open;
  projectBrowserPanel.dataset.editorOpen = String(open);
  projectBrowserPanelTitle.textContent = open ? "编辑文件" : "项目文件";
}

function renderProjectFileEditor(): void {
  const relativePath = openProjectFilePath ?? "";
  const name = relativePath.split("/").pop() || "未选择文件";
  const dirty = hasUnsavedProjectFile();
  fileEditorName.textContent = dirty ? `${name} •` : name;
  fileEditorPath.textContent = parentProjectPath(relativePath);
  fileEditorPath.title = relativePath;

  const contentUnavailable = projectFileLoading || Boolean(projectFileError);
  fileEditorContent.disabled = contentUnavailable || projectFileSaving;
  fileEditorContent.hidden = contentUnavailable || projectFileMode !== "text";
  pdfPreview.hidden = contentUnavailable || projectFileMode !== "pdf";
  imagePreview.hidden = contentUnavailable || projectFileMode !== "image";
  docxEditor.hidden = contentUnavailable || projectFileMode !== "docx";
  docxEditorContent.disabled = contentUnavailable || projectFileSaving;
  docxPreviewTab.disabled = contentUnavailable || projectFileSaving;
  docxEditTab.disabled = contentUnavailable || projectFileSaving;
  docxPreviewTab.setAttribute(
    "aria-selected",
    String(docxViewMode === "preview"),
  );
  docxEditTab.setAttribute(
    "aria-selected",
    String(docxViewMode === "edit"),
  );
  docxPreview.hidden = docxViewMode !== "preview";
  docxEditorContent.hidden = docxViewMode !== "edit";
  fileEditorState.hidden = !projectFileLoading && !projectFileError;
  if (projectFileLoading) {
    fileEditorState.innerHTML = '<i class="ph ph-spinner-gap" aria-hidden="true"></i><span>正在读取文件…</span>';
  } else if (projectFileError) {
    fileEditorState.replaceChildren();
    const icon = document.createElement("i");
    icon.className = "ph ph-warning-circle";
    icon.setAttribute("aria-hidden", "true");
    const message = document.createElement("span");
    message.textContent = projectFileError;
    fileEditorState.append(icon, message);
  }

  saveProjectFileButton.disabled =
    projectFileMode === "pdf" ||
    projectFileMode === "image" ||
    !dirty ||
    projectFileLoading ||
    projectFileSaving ||
    Boolean(projectFileError);
  closeFileEditorButton.disabled = projectFileSaving;
  saveProjectFileButton.classList.toggle("is-saving", projectFileSaving);
  fileEditorStatus.textContent = projectFileSaving
    ? "正在保存…"
    : projectFileError
      ? "无法编辑"
      : projectFileSaveError
        ? projectFileSaveError
        : projectFileMode === "pdf"
          ? "PDF 预览模式"
          : projectFileMode === "image"
            ? "图片预览模式"
          : dirty
            ? "有未保存的更改"
            : "已保存";
}

function hasUnsavedProjectFile(): boolean {
  return (
    Boolean(openProjectFilePath) &&
    !projectFileLoading &&
    !projectFileError &&
    (projectFileMode === "docx"
      ? docxEditorContent.value !== savedDocxText
      : projectFileMode === "text" &&
        fileEditorContent.value !== savedProjectFileContent)
  );
}

function confirmDiscardProjectFileChanges(): boolean {
  return (
    !hasUnsavedProjectFile() ||
    window.confirm("当前文件有未保存的更改，确定要放弃吗？")
  );
}

const WORDPROCESSINGML_NAMESPACE =
  "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const XML_NAMESPACE = "http://www.w3.org/XML/1998/namespace";

async function loadDocxDocument(
  bytes: Uint8Array,
): Promise<{ text: string; html: string }> {
  const [{ default: PizZip }, { default: mammoth }] = await Promise.all([
    import("pizzip"),
    import("mammoth"),
  ]);
  const zip = new PizZip(bytes);
  const documentFile = zip.file("word/document.xml");
  if (!documentFile) {
    throw new Error("DOCX 文件缺少 word/document.xml，无法打开。");
  }
  const text = extractDocxParagraphText(documentFile.asText());
  const buffer = bytes.slice().buffer as ArrayBuffer;
  const result = await mammoth.convertToHtml(
    { arrayBuffer: buffer },
    { convertImage: mammoth.images.dataUri },
  );
  return { text, html: result.value };
}

function extractDocxParagraphText(xml: string): string {
  const documentXml = parseDocxXml(xml);
  return editableDocxParagraphs(documentXml)
    .map((paragraph) =>
      Array.from(
        paragraph.getElementsByTagNameNS(WORDPROCESSINGML_NAMESPACE, "t"),
      )
        .map((node) => node.textContent ?? "")
        .join(""),
    )
    .join("\n");
}

async function updateDocxParagraphText(
  sourceBytes: Uint8Array,
  content: string,
): Promise<Uint8Array> {
  const { default: PizZip } = await import("pizzip");
  const zip = new PizZip(sourceBytes);
  const documentFile = zip.file("word/document.xml");
  if (!documentFile) {
    throw new Error("DOCX 文件缺少 word/document.xml，无法保存。");
  }

  const documentXml = parseDocxXml(documentFile.asText());
  const paragraphs = editableDocxParagraphs(documentXml);
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  const existingLineCount = paragraphs.length;

  for (let index = 0; index < existingLineCount; index += 1) {
    setDocxParagraphText(paragraphs[index], lines[index] ?? "");
  }

  if (lines.length > existingLineCount) {
    const body = documentXml.getElementsByTagNameNS(
      WORDPROCESSINGML_NAMESPACE,
      "body",
    )[0];
    if (!body) {
      throw new Error("DOCX 文件缺少正文结构，无法新增段落。");
    }
    const sectionProperties = Array.from(body.childNodes).find(
      (node) => node instanceof Element && node.localName === "sectPr",
    );
    for (const line of lines.slice(existingLineCount)) {
      const paragraph = documentXml.createElementNS(
        WORDPROCESSINGML_NAMESPACE,
        "w:p",
      );
      const run = documentXml.createElementNS(
        WORDPROCESSINGML_NAMESPACE,
        "w:r",
      );
      const textNode = documentXml.createElementNS(
        WORDPROCESSINGML_NAMESPACE,
        "w:t",
      );
      setDocxTextNode(textNode, line);
      run.append(textNode);
      paragraph.append(run);
      body.insertBefore(paragraph, sectionProperties ?? null);
    }
  }

  zip.file(
    "word/document.xml",
    new XMLSerializer().serializeToString(documentXml),
  );
  return zip.generate({ type: "uint8array", compression: "DEFLATE" });
}

function parseDocxXml(xml: string): XMLDocument {
  const documentXml = new DOMParser().parseFromString(xml, "application/xml");
  if (documentXml.getElementsByTagName("parsererror").length > 0) {
    throw new Error("DOCX 正文 XML 已损坏，无法编辑。");
  }
  return documentXml;
}

function editableDocxParagraphs(documentXml: XMLDocument): Element[] {
  return Array.from(
    documentXml.getElementsByTagNameNS(WORDPROCESSINGML_NAMESPACE, "p"),
  ).filter(
    (paragraph) =>
      paragraph.getElementsByTagNameNS(WORDPROCESSINGML_NAMESPACE, "t")
        .length > 0,
  );
}

function setDocxParagraphText(paragraph: Element, value: string): void {
  const textNodes = Array.from(
    paragraph.getElementsByTagNameNS(WORDPROCESSINGML_NAMESPACE, "t"),
  );
  if (textNodes.length === 0) {
    return;
  }
  setDocxTextNode(textNodes[0], value);
  for (const textNode of textNodes.slice(1)) {
    setDocxTextNode(textNode, "");
  }
}

function setDocxTextNode(textNode: Element, value: string): void {
  textNode.textContent = value;
  if (/^\s|\s$/.test(value)) {
    textNode.setAttributeNS(XML_NAMESPACE, "xml:space", "preserve");
  } else {
    textNode.removeAttributeNS(XML_NAMESPACE, "space");
  }
}

function setDocxPreviewHtml(html: string): void {
  const template = document.createElement("template");
  template.innerHTML = html;
  template.content
    .querySelectorAll("script, style, iframe, object, embed, form, input, button")
    .forEach((element) => element.remove());
  template.content.querySelectorAll("*").forEach((element) => {
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLocaleLowerCase();
      if (name.startsWith("on") || name === "style") {
        element.removeAttribute(attribute.name);
      }
    }
    if (element instanceof HTMLAnchorElement) {
      const href = element.getAttribute("href") ?? "";
      if (!/^(https?:|mailto:)/i.test(href)) {
        element.removeAttribute("href");
      } else {
        element.target = "_blank";
        element.rel = "noreferrer noopener";
      }
    }
    if (element instanceof HTMLImageElement) {
      const source = element.getAttribute("src") ?? "";
      if (!source.startsWith("data:image/")) {
        element.removeAttribute("src");
      }
    }
  });
  const article = document.createElement("article");
  article.append(template.content.cloneNode(true));
  docxPreview.replaceChildren(article);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = window.atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 32_768;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return window.btoa(binary);
}

function releaseProjectBinaryPreview(): void {
  if (projectBinaryObjectUrl) {
    URL.revokeObjectURL(projectBinaryObjectUrl);
    projectBinaryObjectUrl = undefined;
  }
  pdfPreview.removeAttribute("src");
  imagePreviewContent.removeAttribute("src");
  imagePreviewContent.alt = "";
}

function createProjectTreeState(iconClass: string, message: string): HTMLElement {
  const state = document.createElement("div");
  state.className = "project-tree__state";
  const icon = document.createElement("i");
  icon.className = iconClass;
  icon.setAttribute("aria-hidden", "true");
  const copy = document.createElement("span");
  copy.textContent = message;
  state.append(icon, copy);
  return state;
}

function createProjectTreeLoadingMessage(depth: number): HTMLElement {
  const message = createProjectTreeState("ph ph-spinner-gap", "正在读取…");
  message.classList.add("project-tree__nested-message");
  message.style.setProperty("--tree-depth", String(depth));
  return message;
}

function createProjectTreeEmptyMessage(depth: number): HTMLElement {
  const message = document.createElement("p");
  message.className = "project-tree__nested-message";
  message.style.setProperty("--tree-depth", String(depth));
  message.textContent = "空文件夹";
  return message;
}

function createProjectTreeLimitMessage(depth: number): HTMLElement {
  const message = document.createElement("p");
  message.className = "project-tree__nested-message";
  message.style.setProperty("--tree-depth", String(depth));
  message.textContent = "结果较多，仅显示部分内容";
  return message;
}

function iconClassForProjectEntry(entry: WorkspaceFileEntry): string {
  if (entry.kind === "directory") {
    return "ph ph-folder project-tree__icon";
  }
  const extension = entry.name.split(".").pop()?.toLocaleLowerCase() ?? "";
  if (extension === "pdf") {
    return "ph ph-file-pdf project-tree__icon";
  }
  if (["png", "jpg", "jpeg", "gif", "webp", "svg"].includes(extension)) {
    return "ph ph-file-image project-tree__icon";
  }
  if (["zip", "tar", "gz", "rar", "7z"].includes(extension)) {
    return "ph ph-file-zip project-tree__icon";
  }
  if (
    ["js", "jsx", "ts", "tsx", "css", "html", "rs", "py", "go"].includes(
      extension,
    )
  ) {
    return "ph ph-file-code project-tree__icon";
  }
  if (["md", "txt", "yaml", "yml", "json", "toml", "docx"].includes(extension)) {
    return "ph ph-file-text project-tree__icon";
  }
  return "ph ph-file project-tree__icon";
}

function updateProjectBrowserBusyState(): void {
  const busy = loadingProjectPaths.size > 0;
  projectTree.setAttribute("aria-busy", String(busy));
  refreshProjectFilesButton.classList.toggle("is-refreshing", busy);
  refreshProjectFilesButton.disabled = !projectBrowserWorkspace || busy;
}

function scheduleProjectAutoRefresh(): void {
  if (projectAutoRefreshTimer !== undefined) {
    window.clearInterval(projectAutoRefreshTimer);
    projectAutoRefreshTimer = undefined;
  }
  if (!projectAutoRefresh.checked || !projectBrowserWorkspace) {
    return;
  }
  projectAutoRefreshTimer = window.setInterval(() => {
    if (projectBrowserPanel.getAttribute("aria-hidden") === "false") {
      void refreshProjectFiles(true);
    }
  }, 10_000);
}

function projectRootName(path: string): string {
  const normalized = path.replace(/[\\/]+$/, "");
  return normalized.split(/[\\/]/).pop() || normalized;
}

function parentProjectPath(path: string): string {
  const parts = path.split("/");
  parts.pop();
  return parts.join("/") || "项目根目录";
}

function syncApprovalModeNote(): void {
  const notes: Record<ApprovalMode, string> = {
    "ask-first": "Every tool call asks for approval before it runs.",
    auto: "Built-in workspace tools run automatically. External tools ask first.",
    "full-access": "All tool calls run automatically without approval prompts.",
  };

  approvalModeNote.textContent = notes[approvalModeInput.value as ApprovalMode];
}

function setStatus(label: string): void {
  activityLabel.textContent = label;
}

function setInspectorCollapsed(
  collapsed: boolean,
  transferFocus = true,
): void {
  if (!collapsed && appShell.dataset.projectBrowserCollapsed !== "true") {
    setProjectBrowserCollapsed(true, false);
  }
  if (collapsed) {
    appShell.dataset.inspectorCollapsed = "true";
  } else {
    delete appShell.dataset.inspectorCollapsed;
  }
  inspectorPanel.toggleAttribute("inert", collapsed);
  inspectorPanel.setAttribute("aria-hidden", String(collapsed));
  inspectorReopen.hidden = false;
  inspectorReopen.dataset.active = String(!collapsed);
  inspectorReopen.setAttribute("aria-expanded", String(!collapsed));
  if (transferFocus) {
    if (collapsed) {
      inspectorReopen.focus();
    } else {
      inspectorToggle.focus();
    }
  }
  scheduleProjectAutoRefresh();
}

function setProjectBrowserCollapsed(
  collapsed: boolean,
  transferFocus = true,
): void {
  if (!collapsed && appShell.dataset.inspectorCollapsed !== "true") {
    setInspectorCollapsed(true, false);
  }
  if (collapsed) {
    appShell.dataset.projectBrowserCollapsed = "true";
  } else {
    delete appShell.dataset.projectBrowserCollapsed;
  }
  projectBrowserPanel.toggleAttribute("inert", collapsed);
  projectBrowserPanel.setAttribute("aria-hidden", String(collapsed));
  projectBrowserReopen.hidden = false;
  projectBrowserReopen.dataset.active = String(!collapsed);
  projectBrowserReopen.setAttribute("aria-expanded", String(!collapsed));
  if (transferFocus) {
    if (collapsed) {
      projectBrowserReopen.focus();
    } else {
      projectBrowserToggle.focus();
    }
  }
  if (!collapsed) {
    syncProjectBrowserWorkspace(true);
  }
  scheduleProjectAutoRefresh();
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
  const usesCustomBaseUrl = providerInput.value === "openai-compatible";
  openAiCompatibleFields.hidden = !usesCustomBaseUrl;
  modelInput.required = usesCustomBaseUrl;
  modelInput.disabled = !usesCustomBaseUrl;
  baseUrlInput.required = usesCustomBaseUrl;
  baseUrlInput.disabled = !usesCustomBaseUrl;
  apiKeyInput.required = false;
  apiKeyInput.disabled = !usesCustomBaseUrl;

  syncConfigurationLock();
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
  const immutableFieldsLocked =
    (currentTask.taskId !== undefined && !newTaskConfirmationPending) ||
    currentTask.configurationSaving;
  const connectionFieldsLocked =
    (currentTask.running && !newTaskConfirmationPending) ||
    currentTask.configurationSaving;
  const usesCustomBaseUrl = providerInput.value === "openai-compatible";
  workspaceInput.disabled = immutableFieldsLocked;
  chooseWorkspaceButton.disabled = immutableFieldsLocked;
  providerInput.disabled = immutableFieldsLocked;
  modelInput.disabled = connectionFieldsLocked || !usesCustomBaseUrl;
  baseUrlInput.disabled = connectionFieldsLocked || !usesCustomBaseUrl;
  apiKeyInput.disabled = connectionFieldsLocked || !usesCustomBaseUrl;
  approvalModeInput.disabled = immutableFieldsLocked;
}

function readTaskConfiguration(): TaskConfiguration {
  return {
    workspace: workspaceInput.value,
    provider: providerInput.value,
    model: modelInput.value,
    baseUrl: baseUrlInput.value,
    apiKey: readApiKeyValue(),
    approvalMode: approvalModeInput.value as ApprovalMode,
  };
}

function modelConfigurationFrom(
  configuration: TaskConfiguration,
): ModelConfiguration {
  return {
    provider: configuration.provider,
    model: configuration.model,
    baseUrl: configuration.baseUrl,
  };
}

function rememberModelConfiguration(configuration: TaskConfiguration): void {
  lastUsedModelConfiguration = modelConfigurationFrom(configuration);
}

function applyModelConfiguration(configuration: ModelConfiguration): void {
  providerInput.value = configuration.provider;
  modelInput.value = configuration.model;
  baseUrlInput.value = configuration.baseUrl;
  setApiKeySavedState(false);
  syncProviderFields();
  void refreshSavedCredentialState();
}

function applyTaskConfiguration(configuration: TaskConfiguration): void {
  workspaceInput.value = configuration.workspace;
  providerInput.value = configuration.provider;
  modelInput.value = configuration.model;
  baseUrlInput.value = configuration.baseUrl;
  setApiKeySavedState(false);
  approvalModeInput.value = configuration.approvalMode;
  syncWorkspaceShortcut(configuration.workspace);
  syncProjectBrowserWorkspace(true);
  syncProviderFields();
  syncApprovalModeNote();
  void refreshSavedCredentialState();
}

function readApiKeyValue(): string {
  return apiKeyUsesSavedCredential ? "" : apiKeyInput.value;
}

function setApiKeySavedState(saved: boolean): void {
  apiKeyUsesSavedCredential = saved;
  apiKeyInput.dataset.saved = String(saved);
  apiKeyInput.placeholder = saved
    ? "Saved key will be reused"
    : DEFAULT_API_KEY_PLACEHOLDER;
  apiKeyInput.setAttribute(
    "aria-label",
    saved ? "API key, saved key will be reused" : "API key",
  );

  if (saved) {
    apiKeyInput.value =
      document.activeElement === apiKeyInput ? "" : SAVED_CREDENTIAL_MASK;
  } else if (apiKeyInput.value === SAVED_CREDENTIAL_MASK) {
    apiKeyInput.value = "";
  }
}

async function refreshSavedCredentialState(): Promise<void> {
  const lookupVersion = ++credentialLookupVersion;
  const configuration = readTaskConfiguration();
  if (
    configuration.provider !== "openai-compatible" ||
    !configuration.model.trim() ||
    !configuration.baseUrl.trim() ||
    (!apiKeyUsesSavedCredential && Boolean(configuration.apiKey.trim()))
  ) {
    if (configuration.provider !== "openai-compatible") {
      setApiKeySavedState(false);
    }
    return;
  }

  const connectionKey = modelConnectionKey(configuration);
  const cached = savedModelConnections.get(connectionKey);
  if (cached !== undefined) {
    setApiKeySavedState(cached);
    return;
  }

  if (!("__TAURI_INTERNALS__" in window)) {
    setApiKeySavedState(false);
    return;
  }

  try {
    const saved = await client.hasSavedCredential({
      providerId: configuration.provider,
      modelId: configuration.model.trim(),
      baseUrl: configuration.baseUrl.trim(),
    });
    savedModelConnections.set(connectionKey, saved);
    if (
      lookupVersion === credentialLookupVersion &&
      connectionKey === modelConnectionKey(readTaskConfiguration())
    ) {
      setApiKeySavedState(saved);
    }
  } catch {
    if (lookupVersion === credentialLookupVersion) {
      setApiKeySavedState(false);
    }
  }
}

function modelConnectionKey(
  configuration: ModelConfiguration,
): string {
  return [
    configuration.provider.trim().toLocaleLowerCase(),
    configuration.model.trim(),
    configuration.baseUrl.trim().replace(/\/+$/, ""),
  ].join("\u0000");
}

function withoutCredential(
  configuration: TaskConfiguration,
): TaskConfiguration {
  return {
    ...configuration,
    apiKey: "",
  };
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
    deleting: false,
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
        appendUserMessage(task.content, record.content, task.renderKey);
      } else if (record.type === "assistant.message") {
        appendAssistantMessage(task.content, record.content, task.renderKey);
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
  rememberModelConfiguration(currentTask.configuration);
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
    const item = document.createElement("div");
    item.className = "task-item-row";

    const button = document.createElement("button");
    button.className = "task-item";
    button.type = "button";
    button.disabled = task.deleting;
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

    const deleteButton = document.createElement("button");
    deleteButton.className = "task-item-delete";
    deleteButton.type = "button";
    deleteButton.disabled =
      task.running || task.deleting || newTaskConfirmationPending;
    deleteButton.setAttribute("aria-label", `Delete ${task.title}`);
    deleteButton.title = task.running
      ? "Stop this task before deleting it"
      : task.deleting
        ? "Deleting task"
        : "Delete task";
    const deleteIcon = document.createElement("i");
    deleteIcon.className = task.deleting
      ? "ph ph-spinner-gap"
      : "ph ph-trash";
    deleteIcon.setAttribute("aria-hidden", "true");
    deleteButton.append(deleteIcon);
    deleteButton.addEventListener("click", () => {
      void deleteTask(task);
    });

    item.append(button, deleteButton);
    return item;
  });

  taskList.replaceChildren(...items);
  taskListEmpty.hidden = visibleTasks.length > 0 || query.length > 0;
}

async function deleteTask(task: TaskRecord): Promise<void> {
  const taskId = task.configurationId ?? task.taskId;
  if (
    !taskId ||
    task.running ||
    task.deleting ||
    newTaskConfirmationPending
  ) {
    return;
  }

  const confirmed = window.confirm(
    `Delete “${task.title}”?\n\nThis permanently removes its conversation and saved configuration.`,
  );
  if (!confirmed) {
    return;
  }

  task.deleting = true;
  renderTaskList();

  try {
    await client.deleteTask(taskId);
  } catch (error) {
    task.deleting = false;
    showError(error, task);
    return;
  }

  const deletedIndex = tasks.indexOf(task);
  const wasCurrent = task === currentTask;
  if (deletedIndex >= 0) {
    tasks.splice(deletedIndex, 1);
  }
  task.content.remove();

  if (!wasCurrent) {
    renderTaskList();
    return;
  }

  cancelPendingTranscriptScroll();
  const replacement =
    tasks[Math.min(Math.max(deletedIndex, 0), tasks.length - 1)];
  if (replacement) {
    currentTask = replacement;
    replacement.content.hidden = false;
    promptInput.value = "";
    applyTaskConfiguration(replacement.configuration);
    transcript.scrollTop = replacement.scrollTop;
    syncTaskControls();
    renderTaskList();
    promptInput.focus();
    return;
  }

  const modelConfiguration =
    lastUsedModelConfiguration ?? modelConfigurationFrom(task.configuration);
  const configuration: TaskConfiguration = {
    workspace: "",
    provider: modelConfiguration.provider,
    model: modelConfiguration.model,
    baseUrl: modelConfiguration.baseUrl,
    apiKey: "",
    approvalMode: task.configuration.approvalMode,
  };
  const nextEmptyState = emptyStateTemplate.cloneNode(true) as HTMLElement;
  currentTask = createTask(nextEmptyState, configuration);
  tasks.push(currentTask);
  transcript.append(currentTask.content);
  promptInput.value = "";
  applyTaskConfiguration(configuration);
  syncTaskControls();
  renderTaskList();
  beginNewTaskConfirmation();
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
