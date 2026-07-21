import { createInterface } from "node:readline";
import { PROTOCOL_VERSION, isHostCommand } from "@testcline/protocol";
import type { HostCommand, JsonValue, SidecarEvent } from "@testcline/protocol";
import { ClineService } from "./cline/core.js";
import {
  listWorkspaceFiles,
  readWorkspaceFile,
  readWorkspaceFileBinary,
  writeWorkspaceFile,
  writeWorkspaceFileBinary,
} from "./workspace-files.js";
import {
  filterKnownAiSdkWarnings,
  redirectConsoleToStderr,
  sendEvent,
  toJsonValue,
} from "./ipc/writer.js";

const SDK_VERSION = "0.0.64";

redirectConsoleToStderr();
filterKnownAiSdkWarnings();

const service = new ClineService(sendEvent);
const reader = createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
  terminal: false,
});

sendEvent({
  type: "system.ready",
  protocolVersion: PROTOCOL_VERSION,
  sdkVersion: SDK_VERSION,
});

reader.on("line", (line) => {
  void handleLine(line);
});

reader.on("close", () => {
  void shutdown(0);
});

process.on("SIGINT", () => {
  void shutdown(0);
});

process.on("SIGTERM", () => {
  void shutdown(0);
});

process.on("uncaughtException", (error) => {
  sendEvent({
    type: "sidecar.log",
    level: "error",
    message: `Uncaught exception: ${error.message}`,
  });
});

process.on("unhandledRejection", (reason) => {
  sendEvent({
    type: "sidecar.log",
    level: "error",
    message: `Unhandled rejection: ${reason instanceof Error ? reason.message : String(reason)}`,
  });
});

async function handleLine(line: string): Promise<void> {
  let value: unknown;

  try {
    value = JSON.parse(line);
  } catch {
    sendEvent({
      type: "sidecar.log",
      level: "warn",
      message: "Ignored invalid JSON command.",
    });
    return;
  }

  if (!isHostCommand(value)) {
    const requestId =
      typeof value === "object" &&
      value !== null &&
      "id" in value &&
      typeof value.id === "string"
        ? value.id
        : "unknown";
    sendCommandResult(requestId, false, undefined, "Invalid command payload.");
    return;
  }

  try {
    const payload = await dispatch(value);
    sendCommandResult(value.id, true, payload);
  } catch (error) {
    sendCommandResult(
      value.id,
      false,
      undefined,
      error instanceof Error ? error.message : String(error),
    );
  }
}

async function dispatch(command: HostCommand): Promise<JsonValue | undefined> {
  switch (command.type) {
    case "system.ping":
      return {
        protocolVersion: PROTOCOL_VERSION,
        sdkVersion: SDK_VERSION,
      };
    case "task.start":
      return toJsonValue(await service.startTask(command.payload));
    case "task.send":
      await service.sendToTask(command.payload);
      return undefined;
    case "task.list":
      return toJsonValue(await service.listTasks());
    case "task.delete":
      await service.deleteTask(command.payload.taskId);
      return undefined;
    case "task.config.save":
      await service.saveTaskConfiguration(command.payload);
      return undefined;
    case "connection.credential.available":
      return service.hasSavedCredential(command.payload);
    case "workspace.files.list":
      return toJsonValue(await listWorkspaceFiles(command.payload));
    case "workspace.file.read":
      return toJsonValue(await readWorkspaceFile(command.payload));
    case "workspace.file.write":
      await writeWorkspaceFile(command.payload);
      return undefined;
    case "workspace.file.binary.read":
      return toJsonValue(await readWorkspaceFileBinary(command.payload));
    case "workspace.file.binary.write":
      await writeWorkspaceFileBinary(command.payload);
      return undefined;
    case "task.abort":
      await service.abortTask(command.payload.taskId, command.payload.reason);
      return undefined;
    case "approval.resolve":
      service.resolveApproval(command.payload.approvalId, command.payload.approved);
      return undefined;
  }
}

function sendCommandResult(
  requestId: string,
  ok: boolean,
  payload?: JsonValue,
  error?: string,
): void {
  const event: SidecarEvent = {
    type: "command.result",
    requestId,
    ok,
    payload,
    error,
  };
  sendEvent(event);
}

let shuttingDown = false;

async function shutdown(exitCode: number): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  await service.dispose();
  sendEvent({ type: "system.status", status: "stopped" });
  process.exit(exitCode);
}
