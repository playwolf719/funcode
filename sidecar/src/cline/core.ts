import { resolve } from "node:path";
import { ClineCore } from "@cline/sdk";
import type {
  AgentResult,
  CoreSessionEvent,
  MessageWithMetadata,
  StartSessionResult,
  ToolApprovalRequest,
  ToolPolicy,
} from "@cline/sdk";
import type {
  ApprovalMode,
  ConnectionCredentialPayload,
  SaveTaskConfigurationPayload,
  SendTaskPayload,
  SidecarEvent,
  StartTaskPayload,
  StoredConversationRecord,
  StoredTask,
} from "@testcline/protocol";
import { ApprovalBridge } from "./approvals.js";
import {
  mergeConversationRecords,
  projectConversationMessages,
} from "./message-projection.js";
import {
  resolveModelConnection,
  type ResolvedModelConnection,
} from "./model-connection.js";
import { toJsonValue } from "../ipc/writer.js";
import { CredentialStorage } from "../storage/credential-storage.js";
import { TaskStorage } from "../storage/task-storage.js";

const SYSTEM_PROMPT = [
  "You are FunCode, a careful coding agent embedded in a Tauri desktop application.",
  "Work only inside the configured workspace.",
  "Explain potentially destructive actions and wait for approval when policy requires it.",
  "Prefer small, verifiable changes and report the result clearly.",
].join(" ");

export class ClineService {
  private core: ClineCore | undefined;
  private initializePromise: Promise<void> | undefined;
  private readonly activeTaskIds = new Set<string>();
  private readonly hydratedTaskIds = new Set<string>();
  private readonly approvals: ApprovalBridge;
  private readonly credentials: CredentialStorage;
  private readonly storage: TaskStorage;

  constructor(private readonly emit: (event: SidecarEvent) => void) {
    this.approvals = new ApprovalBridge(emit);
    this.credentials = new CredentialStorage();
    this.storage = new TaskStorage();
  }

  async initialize(): Promise<void> {
    if (this.core) {
      return;
    }

    if (!this.initializePromise) {
      this.initializePromise = this.createCore();
    }

    try {
      await this.initializePromise;
    } finally {
      this.initializePromise = undefined;
    }
  }

  private async createCore(): Promise<void> {
    this.emit({
      type: "system.status",
      status: "starting",
      detail: "Initializing ClineCore",
    });

    await Promise.all([
      this.storage.initialize(),
      this.credentials.initialize(),
    ]);
    this.core = await ClineCore.create({
      clientName: "funcode-desktop",
      backendMode: "local",
      capabilities: {
        requestToolApproval: (request: ToolApprovalRequest) => this.approvals.request(request),
      },
    });

    this.core.subscribe((event: CoreSessionEvent) => {
      const taskId =
        "payload" in event &&
        typeof event.payload === "object" &&
        event.payload !== null &&
        "sessionId" in event.payload &&
        typeof event.payload.sessionId === "string"
          ? event.payload.sessionId
          : undefined;

      const value = toJsonValue(event);
      const failureNotice = failureNoticeFor(event);
      if (taskId && failureNotice) {
        void this.storage
          .appendNotice(taskId, failureNotice, "error")
          .catch((error: unknown) => {
            console.error(
              `Unable to persist failure notice for task ${taskId}: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          });
      }

      this.emit({
        type: "agent.event",
        taskId,
        event: value,
      });
    });

    this.emit({ type: "system.status", status: "ready" });
  }

  async startTask(payload: StartTaskPayload): Promise<{ taskId: string }> {
    await this.initialize();

    if (this.activeTaskIds.has(payload.taskId)) {
      throw new Error(`Task ${payload.taskId} is already running.`);
    }

    const workspace = resolve(payload.workspace);
    const preparedPayload = await this.withSavedCredential(payload);
    const model = resolveModelConnection(preparedPayload);
    const taskId = payload.taskId;
    await this.storage.createTask({
      ...preparedPayload,
      workspace,
    });
    this.hydratedTaskIds.add(taskId);
    this.markTaskRunning(taskId);

    void this.core!
      .start({
        prompt: preparedPayload.prompt,
        interactive: true,
        sessionMetadata: {
          title: titleFromPrompt(preparedPayload.prompt),
          funcode: {
            storageVersion: 1,
            workspace,
            approvalMode: preparedPayload.approvalMode ?? "auto",
            providerId: preparedPayload.providerId,
            modelId: preparedPayload.modelId,
            baseUrl: preparedPayload.baseUrl,
          },
        },
        config: sessionConfig(taskId, workspace, model),
        toolPolicies: toolPoliciesFor(preparedPayload.approvalMode ?? "auto"),
      })
      .then((result: StartSessionResult) => {
        this.emit({
          type: "sidecar.log",
          level: "info",
          message: `Task ${result.sessionId.slice(0, 8)} finished.`,
          taskId,
        });
        this.markTaskFinished(
          taskId,
          result.result?.finishReason === "error" ? "failed" : "idle",
        );
      })
      .catch((error: unknown) => {
        this.hydratedTaskIds.delete(taskId);
        const message = error instanceof Error ? error.message : String(error);
        void this.storage
          .appendNotice(taskId, message, "error")
          .catch(() => undefined);
        this.emit({
          type: "sidecar.log",
          level: "error",
          message,
          taskId,
        });
        this.markTaskFinished(taskId, "failed", message);
      });

    return { taskId };
  }

  async sendToTask(payload: SendTaskPayload): Promise<void> {
    await this.initialize();
    const { taskId, prompt } = payload;
    if (this.activeTaskIds.has(taskId)) {
      throw new Error(`Task ${taskId} is already running.`);
    }

    if (!this.hydratedTaskIds.has(taskId)) {
      await this.hydrateTask(payload);
    } else {
      const preparedPayload = await this.withSavedCredential(payload);
      await this.updateTaskConnection(preparedPayload);
    }
    this.markTaskRunning(taskId);

    void this.core!
      .send({
        sessionId: taskId,
        prompt,
        delivery: "steer",
      })
      .then((result: AgentResult | undefined) => {
        this.emit({
          type: "sidecar.log",
          level: "info",
          message: `Task ${taskId.slice(0, 8)} follow-up finished.`,
          taskId,
        });
        this.markTaskFinished(
          taskId,
          result?.finishReason === "error" ? "failed" : "idle",
        );
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        void this.storage
          .appendNotice(taskId, message, "error")
          .catch(() => undefined);
        this.emit({
          type: "sidecar.log",
          level: "error",
          message,
          taskId,
        });
        this.markTaskFinished(taskId, "failed", message);
      });
  }

  async listTasks(): Promise<StoredTask[]> {
    await this.initialize();
    const tasks = await this.storage.listTasks();

    return Promise.all(
      tasks.map(async (task) => {
        const taskId = task.configuration.taskId;
        let messages: MessageWithMetadata[] = [];

        try {
          messages = await this.core!.readMessages(taskId);
        } catch (error) {
          console.error(
            `Unable to read Cline messages for task ${taskId}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }

        const conversation: StoredConversationRecord[] =
          projectConversationMessages(
            messages,
            task.configuration.updatedAt,
          );

        return {
          configuration: task.configuration,
          conversation: mergeConversationRecords(
            conversation,
            task.conversation,
          ),
        };
      }),
    );
  }

  async deleteTask(taskId: string): Promise<void> {
    await this.initialize();
    if (this.activeTaskIds.has(taskId)) {
      throw new Error("Stop the running task before deleting it.");
    }

    await this.core!.delete(taskId);
    await this.storage.deleteTask(taskId);
    this.hydratedTaskIds.delete(taskId);
  }

  async saveTaskConfiguration(
    payload: SaveTaskConfigurationPayload,
  ): Promise<void> {
    await this.credentials.initialize();
    await this.withSavedCredential(payload);
    await this.storage.saveTaskConfiguration({
      ...payload,
      workspace: resolve(payload.workspace),
    });
  }

  async hasSavedCredential(
    configuration: ConnectionCredentialPayload,
  ): Promise<boolean> {
    return this.credentials.has(configuration);
  }

  async abortTask(taskId?: string, reason?: string): Promise<void> {
    await this.initialize();
    const targetTaskId =
      taskId ??
      (this.activeTaskIds.size === 1
        ? this.activeTaskIds.values().next().value
        : undefined);
    if (!targetTaskId) {
      throw new Error(
        this.activeTaskIds.size > 1
          ? "Specify which active task to abort."
          : "No active task to abort.",
      );
    }

    const abortReason = reason ?? "Cancelled by the user.";
    await this.storage.appendNotice(
      targetTaskId,
      "Cancellation requested.",
      "warn",
    );
    await this.core!.abort(targetTaskId, abortReason);
  }

  resolveApproval(approvalId: string, approved: boolean): void {
    if (!this.approvals.resolve(approvalId, approved)) {
      throw new Error("The approval request is no longer pending.");
    }
  }

  async dispose(): Promise<void> {
    this.approvals.rejectAll("Sidecar is shutting down.");
    await this.initializePromise?.catch(() => undefined);
    await this.core?.dispose("FunCode sidecar shutdown");
    await this.storage.flush();
    this.credentials.close();
    this.core = undefined;
    this.activeTaskIds.clear();
    this.hydratedTaskIds.clear();
  }

  private markTaskRunning(taskId: string): void {
    this.activeTaskIds.add(taskId);
    void this.storage.updateStatus(taskId, "running").catch(() => undefined);
    this.emit({ type: "task.status", taskId, status: "running" });
    this.emit({
      type: "system.status",
      status: "busy",
      detail:
        this.activeTaskIds.size === 1
          ? "Working on 1 task"
          : `Working on ${this.activeTaskIds.size} tasks`,
    });
  }

  private markTaskFinished(
    taskId: string,
    status: "idle" | "failed",
    detail?: string,
  ): void {
    this.activeTaskIds.delete(taskId);
    void this.storage.updateStatus(taskId, status).catch(() => undefined);
    this.emit({ type: "task.status", taskId, status, detail });
    this.emit(
      this.activeTaskIds.size === 0
        ? { type: "system.status", status: "idle" }
        : {
            type: "system.status",
            status: "busy",
            detail:
              this.activeTaskIds.size === 1
                ? "Working on 1 task"
                : `Working on ${this.activeTaskIds.size} tasks`,
          },
    );
  }

  private async hydrateTask(payload: SendTaskPayload): Promise<void> {
    const stored = await this.storage.getTask(payload.taskId);
    if (!stored) {
      throw new Error(`Stored task ${payload.taskId} was not found.`);
    }

    const workspace = resolve(payload.workspace ?? stored.configuration.workspace);
    const connectionPayload: StartTaskPayload = {
      taskId: payload.taskId,
      prompt: "",
      workspace,
      approvalMode: payload.approvalMode ?? stored.configuration.approvalMode,
      providerId: payload.providerId ?? stored.configuration.providerId,
      modelId: payload.modelId ?? stored.configuration.modelId,
      apiKey: payload.apiKey,
      baseUrl: payload.baseUrl ?? stored.configuration.baseUrl,
    };
    const preparedConnectionPayload = await this.withSavedCredential(
      connectionPayload,
    );
    const model = resolveModelConnection(preparedConnectionPayload);
    const messages = await this.core!.readMessages(payload.taskId);
    if (messages.length === 0) {
      throw new Error(`Task ${payload.taskId} has no saved model conversation.`);
    }

    await this.core!.start({
      interactive: true,
      initialMessages: messages,
      config: sessionConfig(payload.taskId, workspace, model),
      toolPolicies: toolPoliciesFor(
        preparedConnectionPayload.approvalMode ?? "auto",
      ),
    });
    this.hydratedTaskIds.add(payload.taskId);
  }

  private async updateTaskConnection(payload: SendTaskPayload): Promise<void> {
    const updates = {
      providerId: payload.providerId,
      modelId: payload.modelId,
      apiKey: payload.apiKey,
      baseUrl: payload.baseUrl,
    };
    if (Object.values(updates).every((value) => value === undefined)) {
      return;
    }

    await this.core!.updateSessionConnection(payload.taskId, updates);
  }

  private async withSavedCredential<
    T extends StartTaskPayload | SendTaskPayload | SaveTaskConfigurationPayload,
  >(payload: T): Promise<T> {
    const apiKey = await this.credentials.resolve(payload);
    if (
      payload.providerId?.trim().toLowerCase() === "openai-compatible" &&
      !apiKey
    ) {
      throw new Error(
        "No saved API key exists for this model connection. Enter it once to save and reuse it.",
      );
    }
    return apiKey ? { ...payload, apiKey } : payload;
  }
}

function sessionConfig(
  taskId: string,
  workspace: string,
  model: ResolvedModelConnection,
) {
  return {
    sessionId: taskId,
    providerId: model.providerId,
    modelId: model.modelId,
    apiKey: model.apiKey,
    baseUrl: model.baseUrl,
    systemPrompt: SYSTEM_PROMPT,
    cwd: workspace,
    workspaceRoot: workspace,
    enableTools: true,
    enableSpawnAgent: false,
    enableAgentTeams: false,
    checkpoint: {
      enabled: false,
    },
  };
}

function titleFromPrompt(prompt: string): string {
  const firstLine = prompt.split(/\r?\n/, 1)[0]?.trim() || "Untitled task";
  return firstLine.length > 46
    ? `${firstLine.slice(0, 45).trimEnd()}…`
    : firstLine;
}

function failureNoticeFor(event: CoreSessionEvent): string | undefined {
  if (event.type !== "agent_event" || event.payload.event.type !== "done") {
    return undefined;
  }
  const { reason, text } = event.payload.event;
  return reason === "error"
    ? text.trim() || "The model request failed."
    : undefined;
}

function toolPoliciesFor(mode: ApprovalMode): Record<string, ToolPolicy> {
  if (mode === "ask-first") {
    return {
      "*": { autoApprove: false },
    };
  }

  if (mode === "full-access") {
    return {
      "*": { autoApprove: true },
    };
  }

  return {
    "*": { autoApprove: false },
    read_files: { autoApprove: true },
    search_codebase: { autoApprove: true },
    fetch_web_content: { autoApprove: true },
    run_commands: { autoApprove: true },
    editor: { autoApprove: true },
    apply_patch: { autoApprove: true },
  };
}
