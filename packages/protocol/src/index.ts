export const PROTOCOL_VERSION = 14;

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export type ApprovalMode = "ask-first" | "auto" | "full-access";

export interface StartTaskPayload {
  taskId: string;
  prompt: string;
  workspace: string;
  approvalMode?: ApprovalMode;
  providerId?: string;
  modelId?: string;
  apiKey?: string;
  baseUrl?: string;
}

export interface SendTaskPayload {
  taskId: string;
  prompt: string;
  workspace?: string;
  approvalMode?: ApprovalMode;
  providerId?: string;
  modelId?: string;
  apiKey?: string;
  baseUrl?: string;
}

export interface SaveTaskConfigurationPayload {
  taskId: string;
  workspace: string;
  approvalMode: ApprovalMode;
  providerId?: string;
  modelId?: string;
  apiKey?: string;
  baseUrl?: string;
}

export interface ConnectionCredentialPayload {
  providerId: string;
  modelId: string;
  baseUrl: string;
}

export interface WorkspaceFilesPayload {
  workspace: string;
  relativePath?: string;
  query?: string;
}

export interface WorkspaceFileEntry {
  name: string;
  relativePath: string;
  kind: "directory" | "file";
}

export interface WorkspaceFilesResult {
  entries: WorkspaceFileEntry[];
  truncated: boolean;
}

export interface WorkspaceFileReadPayload {
  workspace: string;
  relativePath: string;
}

export interface WorkspaceFileReadResult {
  relativePath: string;
  content: string;
}

export interface WorkspaceFileWritePayload extends WorkspaceFileReadPayload {
  content: string;
}

export interface WorkspaceFileBinaryResult {
  relativePath: string;
  contentBase64: string;
  mimeType: string;
  size: number;
}

export interface WorkspaceFileBinaryWritePayload extends WorkspaceFileReadPayload {
  contentBase64: string;
}

export interface StoredTaskConfiguration {
  taskId: string;
  title: string;
  workspace: string;
  approvalMode: ApprovalMode;
  providerId?: string;
  modelId?: string;
  baseUrl?: string;
  createdAt: string;
  updatedAt: string;
  lastStatus: "running" | "idle" | "failed";
  started: boolean;
}

/**
 * UI-facing conversation projection. Model context remains authoritative in
 * Cline's persisted session messages; these records are produced on read.
 */
export type StoredConversationRecord =
  | {
      type: "user.message";
      timestamp: string;
      content: string;
    }
  | {
      type: "assistant.message";
      timestamp: string;
      content: string;
    }
  | {
      type: "task.notice";
      timestamp: string;
      tone: "warn" | "error";
      message: string;
    };

export interface StoredTask {
  configuration: StoredTaskConfiguration;
  conversation: StoredConversationRecord[];
}

export type HostCommand =
  | {
      id: string;
      type: "system.ping";
    }
  | {
      id: string;
      type: "task.start";
      payload: StartTaskPayload;
    }
  | {
      id: string;
      type: "task.send";
      payload: SendTaskPayload;
    }
  | {
      id: string;
      type: "task.list";
    }
  | {
      id: string;
      type: "task.delete";
      payload: {
        taskId: string;
      };
    }
  | {
      id: string;
      type: "task.config.save";
      payload: SaveTaskConfigurationPayload;
    }
  | {
      id: string;
      type: "connection.credential.available";
      payload: ConnectionCredentialPayload;
    }
  | {
      id: string;
      type: "workspace.files.list";
      payload: WorkspaceFilesPayload;
    }
  | {
      id: string;
      type: "workspace.file.read";
      payload: WorkspaceFileReadPayload;
    }
  | {
      id: string;
      type: "workspace.file.write";
      payload: WorkspaceFileWritePayload;
    }
  | {
      id: string;
      type: "workspace.file.binary.read";
      payload: WorkspaceFileReadPayload;
    }
  | {
      id: string;
      type: "workspace.file.binary.write";
      payload: WorkspaceFileBinaryWritePayload;
    }
  | {
      id: string;
      type: "task.abort";
      payload: {
        taskId?: string;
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
      type: "task.status";
      taskId: string;
      status: "running" | "idle" | "failed";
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
      taskId?: string;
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
      taskId?: string;
    };

export function isHostCommand(value: unknown): value is HostCommand {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.type !== "string") {
    return false;
  }

  switch (value.type) {
    case "system.ping":
      return true;
    case "task.start":
      return isStartTaskPayload(value.payload);
    case "task.send":
      return isSendTaskPayload(value.payload);
    case "task.list":
      return true;
    case "task.delete":
      return (
        isRecord(value.payload) &&
        typeof value.payload.taskId === "string"
      );
    case "task.config.save":
      return isSaveTaskConfigurationPayload(value.payload);
    case "connection.credential.available":
      return isConnectionCredentialPayload(value.payload);
    case "workspace.files.list":
      return isWorkspaceFilesPayload(value.payload);
    case "workspace.file.read":
      return isWorkspaceFileReadPayload(value.payload);
    case "workspace.file.write":
      return isWorkspaceFileWritePayload(value.payload);
    case "workspace.file.binary.read":
      return isWorkspaceFileReadPayload(value.payload);
    case "workspace.file.binary.write":
      return isWorkspaceFileBinaryWritePayload(value.payload);
    case "task.abort":
      return (
        isRecord(value.payload) &&
        (value.payload.taskId === undefined || typeof value.payload.taskId === "string") &&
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

function isWorkspaceFileReadPayload(
  value: unknown,
): value is WorkspaceFileReadPayload {
  return (
    isRecord(value) &&
    typeof value.workspace === "string" &&
    typeof value.relativePath === "string"
  );
}

function isWorkspaceFileWritePayload(
  value: unknown,
): value is WorkspaceFileWritePayload {
  return (
    isRecord(value) &&
    typeof value.workspace === "string" &&
    typeof value.relativePath === "string" &&
    typeof value.content === "string"
  );
}

function isWorkspaceFileBinaryWritePayload(
  value: unknown,
): value is WorkspaceFileBinaryWritePayload {
  return (
    isRecord(value) &&
    typeof value.workspace === "string" &&
    typeof value.relativePath === "string" &&
    typeof value.contentBase64 === "string"
  );
}

function isWorkspaceFilesPayload(
  value: unknown,
): value is WorkspaceFilesPayload {
  return (
    isRecord(value) &&
    typeof value.workspace === "string" &&
    optionalString(value.relativePath) &&
    optionalString(value.query)
  );
}

function isConnectionCredentialPayload(
  value: unknown,
): value is ConnectionCredentialPayload {
  return (
    isRecord(value) &&
    typeof value.providerId === "string" &&
    typeof value.modelId === "string" &&
    typeof value.baseUrl === "string"
  );
}

function isSaveTaskConfigurationPayload(
  value: unknown,
): value is SaveTaskConfigurationPayload {
  return (
    isRecord(value) &&
    typeof value.taskId === "string" &&
    typeof value.workspace === "string" &&
    optionalString(value.providerId) &&
    optionalString(value.modelId) &&
    optionalString(value.apiKey) &&
    optionalString(value.baseUrl) &&
    (value.approvalMode === "ask-first" ||
      value.approvalMode === "auto" ||
      value.approvalMode === "full-access")
  );
}

function isSendTaskPayload(value: unknown): value is SendTaskPayload {
  return (
    isRecord(value) &&
    typeof value.taskId === "string" &&
    typeof value.prompt === "string" &&
    optionalString(value.workspace) &&
    optionalString(value.providerId) &&
    optionalString(value.modelId) &&
    optionalString(value.apiKey) &&
    optionalString(value.baseUrl) &&
    (value.approvalMode === undefined ||
      value.approvalMode === "ask-first" ||
      value.approvalMode === "auto" ||
      value.approvalMode === "full-access")
  );
}

function isStartTaskPayload(value: unknown): value is StartTaskPayload {
  return (
    isRecord(value) &&
    typeof value.taskId === "string" &&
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

function optionalString(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
