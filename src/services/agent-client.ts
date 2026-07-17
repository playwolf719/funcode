import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  HostCommand,
  JsonValue,
  SidecarEvent,
  StartSessionPayload,
} from "@testcline/protocol";

interface AppContext {
  currentDirectory: string;
}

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

  async getAppContext(): Promise<AppContext> {
    return invoke<AppContext>("app_context");
  }

  async connect(): Promise<void> {
    if (!this.unlisten) {
      this.unlisten = await listen<SidecarEvent>("sidecar://event", ({ payload }) => {
        this.handleEvent(payload);
      });
    }

    await invoke("sidecar_start");
    await this.sendCommand({
      id: crypto.randomUUID(),
      type: "system.ping",
    });
  }

  async disconnect(): Promise<void> {
    this.unlisten?.();
    this.unlisten = undefined;
    await invoke("sidecar_stop").catch(() => undefined);
  }

  startSession(payload: StartSessionPayload): Promise<JsonValue | undefined> {
    return this.sendCommand({
      id: crypto.randomUUID(),
      type: "session.start",
      payload,
    });
  }

  sendSession(sessionId: string, prompt: string): Promise<JsonValue | undefined> {
    return this.sendCommand({
      id: crypto.randomUUID(),
      type: "session.send",
      payload: {
        sessionId,
        prompt,
      },
    });
  }

  abortSession(sessionId: string): Promise<JsonValue | undefined> {
    return this.sendCommand({
      id: crypto.randomUUID(),
      type: "session.abort",
      payload: {
        sessionId,
        reason: "Cancelled in TestCline.",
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
