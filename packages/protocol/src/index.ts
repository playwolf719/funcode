export const PROTOCOL_VERSION = 1;

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export type ApprovalMode = "ask-first" | "auto" | "full-access";

export interface StartSessionPayload {
  prompt: string;
  workspace: string;
  approvalMode?: ApprovalMode;
  providerId?: string;
  modelId?: string;
  apiKey?: string;
  baseUrl?: string;
}

export type HostCommand =
  | {
      id: string;
      type: "system.ping";
    }
  | {
      id: string;
      type: "session.start";
      payload: StartSessionPayload;
    }
  | {
      id: string;
      type: "session.send";
      payload: {
        sessionId: string;
        prompt: string;
      };
    }
  | {
      id: string;
      type: "session.abort";
      payload: {
        sessionId?: string;
        reason?: string;
      };
    }
  | {
      id: string;
      type: "approval.resolve";
      payload: {
        approvalId: string;
        approved: boolean;
      };
    };

export type SidecarEvent =
  | {
      type: "system.ready";
      protocolVersion: number;
      sdkVersion: string;
    }
  | {
      type: "system.status";
      status: "starting" | "ready" | "busy" | "idle" | "stopped";
      detail?: string;
    }
  | {
      type: "command.result";
      requestId: string;
      ok: boolean;
      payload?: JsonValue;
      error?: string;
    }
  | {
      type: "agent.event";
      sessionId?: string;
      event: JsonValue;
    }
  | {
      type: "approval.requested";
      approvalId: string;
      request: JsonValue;
    }
  | {
      type: "sidecar.log";
      level: "info" | "warn" | "error";
      message: string;
    };

export function isHostCommand(value: unknown): value is HostCommand {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.type !== "string") {
    return false;
  }

  switch (value.type) {
    case "system.ping":
      return true;
    case "session.start":
      return isStartSessionPayload(value.payload);
    case "session.send":
      return (
        isRecord(value.payload) &&
        typeof value.payload.sessionId === "string" &&
        typeof value.payload.prompt === "string"
      );
    case "session.abort":
      return (
        isRecord(value.payload) &&
        (value.payload.sessionId === undefined || typeof value.payload.sessionId === "string") &&
        (value.payload.reason === undefined || typeof value.payload.reason === "string")
      );
    case "approval.resolve":
      return (
        isRecord(value.payload) &&
        typeof value.payload.approvalId === "string" &&
        typeof value.payload.approved === "boolean"
      );
    default:
      return false;
  }
}

function isStartSessionPayload(value: unknown): value is StartSessionPayload {
  return (
    isRecord(value) &&
    typeof value.prompt === "string" &&
    typeof value.workspace === "string" &&
    (value.approvalMode === undefined ||
      value.approvalMode === "ask-first" ||
      value.approvalMode === "auto" ||
      value.approvalMode === "full-access") &&
    (value.providerId === undefined || typeof value.providerId === "string") &&
    (value.modelId === undefined || typeof value.modelId === "string") &&
    (value.apiKey === undefined || typeof value.apiKey === "string") &&
    (value.baseUrl === undefined || typeof value.baseUrl === "string")
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
