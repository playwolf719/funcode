import { randomUUID } from "node:crypto";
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
  "You are TestCline, a careful coding agent embedded in a Tauri desktop application.",
  "Work only inside the configured workspace.",
  "Explain potentially destructive actions and wait for approval when policy requires it.",
  "Prefer small, verifiable changes and report the result clearly.",
].join(" ");

export class ClineService {
  private core: ClineCore | undefined;
  private activeTaskId: string | undefined;
  private readonly approvals: ApprovalBridge;

  constructor(private readonly emit: (event: SidecarEvent) => void) {
    this.approvals = new ApprovalBridge(emit);
  }

  async initialize(): Promise<void> {
    if (this.core) {
      return;
    }

    this.emit({
      type: "system.status",
      status: "starting",
      detail: "Initializing ClineCore",
    });

    this.core = await ClineCore.create({
      clientName: "testcline-desktop",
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

    if (this.activeTaskId) {
      throw new Error("A task is already running. Stop it before starting another one.");
    }

    const workspace = resolve(payload.workspace);
    const model = await resolveModelConnection(payload);
    const taskId = randomUUID();
    this.activeTaskId = taskId;
    this.emit({
      type: "system.status",
      status: "busy",
      detail: "Working on task",
    });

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
        });
      })
      .catch((error: unknown) => {
        this.emit({
          type: "sidecar.log",
          level: "error",
          message: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        if (this.activeTaskId === taskId) {
          this.activeTaskId = undefined;
        }
        this.emit({ type: "system.status", status: "idle" });
      });

    return { taskId };
  }

  async sendToTask(taskId: string, prompt: string): Promise<void> {
    await this.initialize();
    if (this.activeTaskId) {
      throw new Error("A task is already running. Stop it before sending another prompt.");
    }

    this.activeTaskId = taskId;
    this.emit({
      type: "system.status",
      status: "busy",
      detail: "Working on task",
    });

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
        });
      })
      .catch((error: unknown) => {
        this.emit({
          type: "sidecar.log",
          level: "error",
          message: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        if (this.activeTaskId === taskId) {
          this.activeTaskId = undefined;
        }
        this.emit({ type: "system.status", status: "idle" });
      });
  }

  async abortTask(taskId?: string, reason?: string): Promise<void> {
    await this.initialize();
    const targetTaskId = taskId ?? this.activeTaskId;
    if (!targetTaskId) {
      throw new Error("No active task to abort.");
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
    await this.core?.dispose("TestCline sidecar shutdown");
    this.core = undefined;
    this.activeTaskId = undefined;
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
