import { resolve } from "node:path";
import { ClineCore } from "@cline/sdk";
import type {
  CoreSessionEvent,
  StartSessionResult,
  ToolApprovalRequest,
  ToolPolicy,
} from "@cline/sdk";
import type {
  ApprovalMode,
  SidecarEvent,
  StartTaskPayload,
} from "@testcline/protocol";
import { ApprovalBridge } from "./approvals.js";
import { resolveModelConnection } from "../config.js";
import { toJsonValue } from "../ipc/writer.js";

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
  private readonly approvals: ApprovalBridge;

  constructor(private readonly emit: (event: SidecarEvent) => void) {
    this.approvals = new ApprovalBridge(emit);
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

      this.emit({
        type: "agent.event",
        taskId,
        event: toJsonValue(event),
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
    const model = await resolveModelConnection(payload);
    const taskId = payload.taskId;
    this.markTaskRunning(taskId);

    void this.core!
      .start({
        prompt: payload.prompt,
        interactive: true,
        config: {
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
        },
        toolPolicies: toolPoliciesFor(payload.approvalMode ?? "auto"),
      })
      .then((result: StartSessionResult) => {
        this.emit({
          type: "sidecar.log",
          level: "info",
          message: `Task ${result.sessionId.slice(0, 8)} finished.`,
          taskId,
        });
        this.markTaskFinished(taskId, "idle");
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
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

  async sendToTask(taskId: string, prompt: string): Promise<void> {
    await this.initialize();
    if (this.activeTaskIds.has(taskId)) {
      throw new Error(`Task ${taskId} is already running.`);
    }

    this.markTaskRunning(taskId);

    void this.core!
      .send({
        sessionId: taskId,
        prompt,
        delivery: "steer",
      })
      .then(() => {
        this.emit({
          type: "sidecar.log",
          level: "info",
          message: `Task ${taskId.slice(0, 8)} follow-up finished.`,
          taskId,
        });
        this.markTaskFinished(taskId, "idle");
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        this.emit({
          type: "sidecar.log",
          level: "error",
          message,
          taskId,
        });
        this.markTaskFinished(taskId, "failed", message);
      });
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

    await this.core!.abort(targetTaskId, reason ?? "Cancelled by the user.");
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
    this.core = undefined;
    this.activeTaskIds.clear();
  }

  private markTaskRunning(taskId: string): void {
    this.activeTaskIds.add(taskId);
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
