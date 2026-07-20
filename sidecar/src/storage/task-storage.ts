import {
  appendFile,
  mkdir,
  readFile,
  readdir,
  rename,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import type {
  JsonValue,
  SaveTaskConfigurationPayload,
  StartTaskPayload,
  StoredConversationRecord,
  StoredTask,
  StoredTaskConfiguration,
} from "@testcline/protocol";

const STORAGE_VERSION = 1;
const TASK_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

interface StoredTaskFile extends StoredTaskConfiguration {
  version: number;
}

export class TaskStorage {
  readonly root: string;
  private readonly tasksRoot: string;
  private readonly queues = new Map<string, Promise<void>>();
  private initializePromise: Promise<void> | undefined;

  constructor(root = resolveStorageRoot()) {
    this.root = root;
    this.tasksRoot = join(root, "tasks");
  }

  async initialize(): Promise<void> {
    if (!this.initializePromise) {
      this.initializePromise = Promise.all([
        mkdir(this.tasksRoot, { recursive: true }),
        mkdir(join(this.root, "cline"), { recursive: true }),
      ]).then(() => undefined);
    }
    await this.initializePromise;
  }

  async createTask(payload: StartTaskPayload): Promise<void> {
    const now = new Date().toISOString();

    await this.enqueue(payload.taskId, async () => {
      await this.ensureTaskDirectory(payload.taskId);
      const existing = await this.loadTaskFile(payload.taskId);
      await this.writeTaskFile({
        version: STORAGE_VERSION,
        taskId: payload.taskId,
        title: titleFromPrompt(payload.prompt),
        workspace: payload.workspace,
        approvalMode: payload.approvalMode ?? "auto",
        providerId: clean(payload.providerId),
        modelId: clean(payload.modelId),
        baseUrl: clean(payload.baseUrl),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        lastStatus: "running",
        started: true,
      });
      await this.appendRecordFile(payload.taskId, {
        type: "user.message",
        timestamp: now,
        prompt: payload.prompt,
      });
    });
  }

  async saveTaskConfiguration(
    payload: SaveTaskConfigurationPayload,
  ): Promise<void> {
    const now = new Date().toISOString();
    await this.enqueue(payload.taskId, async () => {
      await this.ensureTaskDirectory(payload.taskId);
      const existing = await this.loadTaskFile(payload.taskId);
      await this.writeTaskFile({
        version: STORAGE_VERSION,
        taskId: payload.taskId,
        title: existing?.title ?? "Untitled task",
        workspace: payload.workspace,
        approvalMode: payload.approvalMode,
        providerId: clean(payload.providerId),
        modelId: clean(payload.modelId),
        baseUrl: clean(payload.baseUrl),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        lastStatus: existing?.lastStatus ?? "idle",
        started: existing?.started ?? false,
      });
    });
  }

  async appendUserMessage(taskId: string, prompt: string): Promise<void> {
    const timestamp = new Date().toISOString();
    await this.enqueue(taskId, async () => {
      const task = await this.requireTask(taskId);
      await this.appendRecordFile(taskId, {
        type: "user.message",
        timestamp,
        prompt,
      });
      await this.writeTaskFile({
        ...task,
        updatedAt: timestamp,
        lastStatus: "running",
      });
    });
  }

  async appendAgentEvent(taskId: string, event: JsonValue): Promise<void> {
    await this.enqueue(taskId, async () => {
      await this.ensureTaskDirectory(taskId);
      await this.appendRecordFile(taskId, {
        type: "agent.event",
        timestamp: new Date().toISOString(),
        event,
      });
    });
  }

  async appendNotice(
    taskId: string,
    message: string,
    tone: "warn" | "error",
  ): Promise<void> {
    await this.enqueue(taskId, async () => {
      await this.ensureTaskDirectory(taskId);
      await this.appendRecordFile(taskId, {
        type: "task.notice",
        timestamp: new Date().toISOString(),
        tone,
        message,
      });
    });
  }

  async updateStatus(
    taskId: string,
    status: StoredTaskConfiguration["lastStatus"],
  ): Promise<void> {
    await this.enqueue(taskId, async () => {
      const task = await this.loadTaskFile(taskId);
      if (!task) {
        return;
      }
      await this.writeTaskFile({
        ...task,
        updatedAt: new Date().toISOString(),
        lastStatus: status,
      });
    });
  }

  async getTask(taskId: string): Promise<StoredTask | undefined> {
    await this.initialize();
    validateTaskId(taskId);
    await this.queues.get(taskId);
    const configuration = await this.loadTaskFile(taskId);
    if (!configuration) {
      return undefined;
    }
    return {
      configuration,
      conversation: await this.loadConversation(taskId),
    };
  }

  async listTasks(): Promise<StoredTask[]> {
    await this.initialize();
    await this.flush();
    const entries = await readdir(this.tasksRoot, { withFileTypes: true });
    const tasks = await Promise.all(
      entries
        .filter((entry) => entry.isDirectory() && TASK_ID_PATTERN.test(entry.name))
        .map(async (entry) => {
          try {
            return await this.getTask(entry.name);
          } catch (error) {
            console.error(
              `Skipped unreadable stored task ${entry.name}: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
            return undefined;
          }
        }),
    );

    return tasks
      .filter((task): task is StoredTask => task !== undefined)
      .sort((left, right) =>
        right.configuration.updatedAt.localeCompare(left.configuration.updatedAt),
      );
  }

  async flush(): Promise<void> {
    while (this.queues.size > 0) {
      await Promise.all(this.queues.values());
    }
  }

  private async ensureTaskDirectory(taskId: string): Promise<void> {
    await this.initialize();
    validateTaskId(taskId);
    await mkdir(this.taskDirectory(taskId), { recursive: true });
  }

  private async requireTask(taskId: string): Promise<StoredTaskFile> {
    const task = await this.loadTaskFile(taskId);
    if (!task) {
      throw new Error(`Stored task ${taskId} was not found.`);
    }
    return task;
  }

  private async loadTaskFile(taskId: string): Promise<StoredTaskFile | undefined> {
    validateTaskId(taskId);
    try {
      const value: unknown = JSON.parse(
        await readFile(join(this.taskDirectory(taskId), "task.json"), "utf8"),
      );
      return parseTaskFile(value);
    } catch (error) {
      if (isFileNotFound(error)) {
        return undefined;
      }
      throw new Error(
        `Unable to read stored task ${taskId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private async loadConversation(
    taskId: string,
  ): Promise<StoredConversationRecord[]> {
    let source: string;
    try {
      source = await readFile(
        join(this.taskDirectory(taskId), "conversation.jsonl"),
        "utf8",
      );
    } catch (error) {
      if (isFileNotFound(error)) {
        return [];
      }
      throw error;
    }

    const records: StoredConversationRecord[] = [];
    for (const line of source.split(/\r?\n/)) {
      if (!line.trim()) {
        continue;
      }
      try {
        const record = parseConversationRecord(JSON.parse(line));
        if (record) {
          records.push(record);
        }
      } catch {
        // Ignore an incomplete final record after an interrupted write.
      }
    }
    return records;
  }

  private async writeTaskFile(task: StoredTaskFile): Promise<void> {
    const directory = this.taskDirectory(task.taskId);
    const destination = join(directory, "task.json");
    const temporary = join(
      directory,
      `.task.${process.pid}.${Date.now()}.tmp`,
    );
    await writeFile(temporary, `${JSON.stringify(task, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(temporary, destination);
  }

  private async appendRecordFile(
    taskId: string,
    record: StoredConversationRecord,
  ): Promise<void> {
    await appendFile(
      join(this.taskDirectory(taskId), "conversation.jsonl"),
      `${JSON.stringify(record)}\n`,
      { encoding: "utf8", mode: 0o600 },
    );
  }

  private taskDirectory(taskId: string): string {
    return join(this.tasksRoot, taskId);
  }

  private async enqueue(taskId: string, operation: () => Promise<void>): Promise<void> {
    validateTaskId(taskId);
    const previous = this.queues.get(taskId) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(operation);
    const settled = current.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(taskId, settled);
    try {
      await current;
    } finally {
      if (this.queues.get(taskId) === settled) {
        this.queues.delete(taskId);
      }
    }
  }
}

function resolveStorageRoot(): string {
  const configured = clean(process.env.TESTCLINE_STORAGE);
  return configured ? resolve(configured) : resolve(process.cwd(), "storage");
}

function validateTaskId(taskId: string): void {
  if (!TASK_ID_PATTERN.test(taskId)) {
    throw new Error("Task ID contains unsupported characters.");
  }
}

function titleFromPrompt(prompt: string): string {
  const firstLine = prompt.split(/\r?\n/, 1)[0]?.trim() || "Untitled task";
  return firstLine.length > 46
    ? `${firstLine.slice(0, 45).trimEnd()}…`
    : firstLine;
}

function clean(value: string | undefined): string | undefined {
  const cleaned = value?.trim();
  return cleaned || undefined;
}

function parseTaskFile(value: unknown): StoredTaskFile {
  if (!isRecord(value) || value.version !== STORAGE_VERSION) {
    throw new Error("Unsupported task storage format.");
  }
  if (
    typeof value.taskId !== "string" ||
    typeof value.title !== "string" ||
    typeof value.workspace !== "string" ||
    typeof value.createdAt !== "string" ||
    typeof value.updatedAt !== "string"
  ) {
    throw new Error("Stored task configuration is invalid.");
  }
  if (
    value.approvalMode !== "ask-first" &&
    value.approvalMode !== "auto" &&
    value.approvalMode !== "full-access"
  ) {
    throw new Error("Stored task approval mode is invalid.");
  }
  if (
    value.lastStatus !== "running" &&
    value.lastStatus !== "idle" &&
    value.lastStatus !== "failed"
  ) {
    throw new Error("Stored task status is invalid.");
  }
  if (value.started !== undefined && typeof value.started !== "boolean") {
    throw new Error("Stored task started flag is invalid.");
  }

  return {
    version: STORAGE_VERSION,
    taskId: value.taskId,
    title: value.title,
    workspace: value.workspace,
    approvalMode: value.approvalMode,
    providerId: optionalString(value.providerId),
    modelId: optionalString(value.modelId),
    baseUrl: optionalString(value.baseUrl),
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    lastStatus: value.lastStatus,
    started: value.started === undefined ? true : value.started === true,
  };
}

function parseConversationRecord(
  value: unknown,
): StoredConversationRecord | undefined {
  if (!isRecord(value) || typeof value.timestamp !== "string") {
    return undefined;
  }
  if (value.type === "user.message" && typeof value.prompt === "string") {
    return {
      type: "user.message",
      timestamp: value.timestamp,
      prompt: value.prompt,
    };
  }
  if (value.type === "agent.event" && isJsonValue(value.event)) {
    return {
      type: "agent.event",
      timestamp: value.timestamp,
      event: value.event,
    };
  }
  if (
    value.type === "task.notice" &&
    (value.tone === "warn" || value.tone === "error") &&
    typeof value.message === "string"
  ) {
    return {
      type: "task.notice",
      timestamp: value.timestamp,
      tone: value.tone,
      message: value.message,
    };
  }
  return undefined;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function isJsonValue(value: unknown): value is JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.every(isJsonValue);
  }
  return isRecord(value) && Object.values(value).every(isJsonValue);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFileNotFound(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}
