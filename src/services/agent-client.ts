import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { PROTOCOL_VERSION } from "@testcline/protocol";
import type {
  HostCommand,
  JsonValue,
  SaveTaskConfigurationPayload,
  SendTaskPayload,
  SidecarEvent,
  StartTaskPayload,
  StoredTask,
  WorkspaceFileBinaryResult,
  WorkspaceFileReadResult,
  WorkspaceFilesResult,
} from "@testcline/protocol";

interface PendingCommand {
  resolve: (value: JsonValue | undefined) => void;
  reject: (reason: Error) => void;
  timer: number;
}

export class AgentClient {
  private readonly listeners = new Set<(event: SidecarEvent) => void>();
  private readonly pending = new Map<string, PendingCommand>();
  private unlisten: UnlistenFn | undefined;

  subscribe(listener: (event: SidecarEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async connect(): Promise<void> {
    if (!this.unlisten) {
      this.unlisten = await listen<SidecarEvent>("sidecar://event", ({ payload }) => {
        this.handleEvent(payload);
      });
    }

    await invoke("sidecar_start");
    const handshake = await this.sendCommand({
      id: crypto.randomUUID(),
      type: "system.ping",
    });
    const actualVersion =
      isRecord(handshake) && typeof handshake.protocolVersion === "number"
        ? handshake.protocolVersion
        : undefined;
    if (actualVersion !== PROTOCOL_VERSION) {
      throw new Error(
        `Agent protocol mismatch (app ${PROTOCOL_VERSION}, sidecar ${
          actualVersion ?? "unknown"
        }). Rebuild the sidecar and restart FunCode.`,
      );
    }
  }

  async disconnect(): Promise<void> {
    this.unlisten?.();
    this.unlisten = undefined;
    await invoke("sidecar_stop").catch(() => undefined);
  }

  startTask(payload: StartTaskPayload): Promise<JsonValue | undefined> {
    return this.sendCommand({
      id: crypto.randomUUID(),
      type: "task.start",
      payload,
    });
  }

  sendTask(payload: SendTaskPayload): Promise<JsonValue | undefined> {
    return this.sendCommand({
      id: crypto.randomUUID(),
      type: "task.send",
      payload,
    });
  }

  async listTasks(): Promise<StoredTask[]> {
    const payload = await this.sendCommand({
      id: crypto.randomUUID(),
      type: "task.list",
    });
    if (!Array.isArray(payload)) {
      throw new Error("Sidecar returned an invalid stored task list.");
    }
    return payload as unknown as StoredTask[];
  }

  deleteTask(taskId: string): Promise<JsonValue | undefined> {
    return this.sendCommand({
      id: crypto.randomUUID(),
      type: "task.delete",
      payload: { taskId },
    });
  }

  saveTaskConfiguration(
    payload: SaveTaskConfigurationPayload,
  ): Promise<JsonValue | undefined> {
    return this.sendCommand({
      id: crypto.randomUUID(),
      type: "task.config.save",
      payload,
    });
  }

  hasSavedCredential(configuration: {
    providerId: string;
    modelId: string;
    baseUrl: string;
  }): Promise<boolean> {
    return this.sendCommand({
      id: crypto.randomUUID(),
      type: "connection.credential.available",
      payload: configuration,
    }).then((value) => value === true);
  }

  async listWorkspaceFiles(payload: {
    workspace: string;
    relativePath?: string;
    query?: string;
  }): Promise<WorkspaceFilesResult> {
    const value = await this.sendCommand({
      id: crypto.randomUUID(),
      type: "workspace.files.list",
      payload,
    });
    if (!isWorkspaceFilesResult(value)) {
      throw new Error("Sidecar returned an invalid workspace file list.");
    }
    return value as unknown as WorkspaceFilesResult;
  }

  async readWorkspaceFile(payload: {
    workspace: string;
    relativePath: string;
  }): Promise<WorkspaceFileReadResult> {
    const value = await this.sendCommand({
      id: crypto.randomUUID(),
      type: "workspace.file.read",
      payload,
    });
    if (!isWorkspaceFileReadResult(value)) {
      throw new Error("Sidecar returned invalid workspace file content.");
    }
    return value as unknown as WorkspaceFileReadResult;
  }

  writeWorkspaceFile(payload: {
    workspace: string;
    relativePath: string;
    content: string;
  }): Promise<JsonValue | undefined> {
    return this.sendCommand({
      id: crypto.randomUUID(),
      type: "workspace.file.write",
      payload,
    });
  }

  async readWorkspaceFileBinary(payload: {
    workspace: string;
    relativePath: string;
  }): Promise<WorkspaceFileBinaryResult> {
    const value = await this.sendCommand({
      id: crypto.randomUUID(),
      type: "workspace.file.binary.read",
      payload,
    });
    if (!isWorkspaceFileBinaryResult(value)) {
      throw new Error("Sidecar returned invalid binary file content.");
    }
    return value as unknown as WorkspaceFileBinaryResult;
  }

  writeWorkspaceFileBinary(payload: {
    workspace: string;
    relativePath: string;
    contentBase64: string;
  }): Promise<JsonValue | undefined> {
    return this.sendCommand({
      id: crypto.randomUUID(),
      type: "workspace.file.binary.write",
      payload,
    });
  }

  abortTask(taskId: string): Promise<JsonValue | undefined> {
    return this.sendCommand({
      id: crypto.randomUUID(),
      type: "task.abort",
      payload: {
        taskId,
        reason: "Cancelled in FunCode.",
      },
    });
  }

  resolveApproval(approvalId: string, approved: boolean): Promise<JsonValue | undefined> {
    return this.sendCommand({
      id: crypto.randomUUID(),
      type: "approval.resolve",
      payload: {
        approvalId,
        approved,
      },
    });
  }

  private async sendCommand(command: HostCommand): Promise<JsonValue | undefined> {
    const promise = new Promise<JsonValue | undefined>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(command.id);
        reject(new Error(`Command timed out: ${command.type}`));
      }, 15_000);

      this.pending.set(command.id, { resolve, reject, timer });
    });

    try {
      await invoke("sidecar_send", { command });
    } catch (error) {
      const pending = this.pending.get(command.id);
      if (pending) {
        clearTimeout(pending.timer);
        this.pending.delete(command.id);
        pending.reject(error instanceof Error ? error : new Error(String(error)));
      }
    }

    return promise;
  }

  private handleEvent(event: SidecarEvent): void {
    if (event.type === "command.result") {
      const pending = this.pending.get(event.requestId);
      if (pending) {
        clearTimeout(pending.timer);
        this.pending.delete(event.requestId);
        if (event.ok) {
          pending.resolve(event.payload);
        } else {
          pending.reject(new Error(event.error ?? "Sidecar command failed."));
        }
      }
    }

    for (const listener of this.listeners) {
      listener(event);
    }
  }
}

function isRecord(value: JsonValue | undefined): value is Record<string, JsonValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isWorkspaceFilesResult(
  value: JsonValue | undefined,
): boolean {
  return (
    isRecord(value) &&
    Array.isArray(value.entries) &&
    typeof value.truncated === "boolean" &&
    value.entries.every(isWorkspaceFileEntry)
  );
}

function isWorkspaceFileEntry(value: JsonValue): boolean {
  return (
    isRecord(value) &&
    typeof value.name === "string" &&
    typeof value.relativePath === "string" &&
    (value.kind === "directory" || value.kind === "file")
  );
}

function isWorkspaceFileReadResult(
  value: JsonValue | undefined,
): boolean {
  return (
    isRecord(value) &&
    typeof value.relativePath === "string" &&
    typeof value.content === "string"
  );
}

function isWorkspaceFileBinaryResult(
  value: JsonValue | undefined,
): boolean {
  return (
    isRecord(value) &&
    typeof value.relativePath === "string" &&
    typeof value.contentBase64 === "string" &&
    typeof value.mimeType === "string" &&
    typeof value.size === "number"
  );
}
