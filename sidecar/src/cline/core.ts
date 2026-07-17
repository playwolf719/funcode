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
  StartSessionPayload,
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
  private activeSessionId: string | undefined;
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
      const sessionId =
        "payload" in event &&
        typeof event.payload === "object" &&
        event.payload !== null &&
        "sessionId" in event.payload &&
        typeof event.payload.sessionId === "string"
          ? event.payload.sessionId
          : undefined;

      this.emit({
        type: "agent.event",
        sessionId,
        event: toJsonValue(event),
      });
    });

    this.emit({ type: "system.status", status: "ready" });
  }

  async start(payload: StartSessionPayload): Promise<{ sessionId: string }> {
    await this.initialize();

    if (this.activeSessionId) {
      throw new Error("A session is already running. Stop it before starting another one.");
    }

    const workspace = resolve(payload.workspace);
    const model = await resolveModelConnection(payload);
    const sessionId = randomUUID();
    this.activeSessionId = sessionId;
    this.emit({
      type: "system.status",
      status: "busy",
      detail: `Session ${sessionId}`,
    });

    void this.core!
      .start({
        prompt: payload.prompt,
        interactive: true,
        config: {
          sessionId,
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
          message: `Session ${result.sessionId} finished.`,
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
        if (this.activeSessionId === sessionId) {
          this.activeSessionId = undefined;
        }
        this.emit({ type: "system.status", status: "idle" });
      });

    return { sessionId };
  }

  async send(sessionId: string, prompt: string): Promise<void> {
    await this.initialize();
    if (this.activeSessionId) {
      throw new Error("A session is already running. Stop it before sending another prompt.");
    }

    this.activeSessionId = sessionId;
    this.emit({
      type: "system.status",
      status: "busy",
      detail: `Session ${sessionId}`,
    });

    void this.core!
      .send({
        sessionId,
        prompt,
        delivery: "steer",
      })
      .then(() => {
        this.emit({
          type: "sidecar.log",
          level: "info",
          message: `Follow-up in session ${sessionId} finished.`,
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
        if (this.activeSessionId === sessionId) {
          this.activeSessionId = undefined;
        }
        this.emit({ type: "system.status", status: "idle" });
      });
  }

  async abort(sessionId?: string, reason?: string): Promise<void> {
    await this.initialize();
    const targetSessionId = sessionId ?? this.activeSessionId;
    if (!targetSessionId) {
      throw new Error("No active session to abort.");
    }

    await this.core!.abort(targetSessionId, reason ?? "Cancelled by the user.");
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
    this.activeSessionId = undefined;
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
