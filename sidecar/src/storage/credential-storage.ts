import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

interface ConnectionConfiguration {
  providerId?: string;
  modelId?: string;
  baseUrl?: string;
}

interface CredentialConfiguration extends ConnectionConfiguration {
  apiKey?: string;
}

interface NormalizedConnection {
  providerId: string;
  modelId: string;
  baseUrl: string;
}

const CREATE_CREDENTIAL_TABLE = `
  CREATE TABLE IF NOT EXISTS funcode_connection_credentials (
    provider_id TEXT NOT NULL,
    model_id TEXT NOT NULL,
    base_url TEXT NOT NULL,
    api_key TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (provider_id, model_id, base_url)
  )
`;

export class CredentialStorage {
  private readonly root: string;
  private database: DatabaseSync | undefined;
  private initializePromise: Promise<void> | undefined;

  constructor(root = resolveStorageRoot()) {
    this.root = root;
  }

  async initialize(): Promise<void> {
    if (!this.initializePromise) {
      this.initializePromise = this.open();
    }
    await this.initializePromise;
  }

  async resolve(configuration: CredentialConfiguration): Promise<string | undefined> {
    await this.initialize();
    const supplied = clean(configuration.apiKey);
    const connection = normalizeConnection(configuration);

    if (supplied) {
      if (!connection) {
        throw new Error(
          "Provider and model are required before an API key can be saved.",
        );
      }
      this.save(connection, supplied);
      return supplied;
    }

    return connection ? this.load(connection) : undefined;
  }

  async has(configuration: ConnectionConfiguration): Promise<boolean> {
    await this.initialize();
    const connection = normalizeConnection(configuration);
    return connection ? this.load(connection) !== undefined : false;
  }

  close(): void {
    this.database?.close();
    this.database = undefined;
    this.initializePromise = undefined;
  }

  private async open(): Promise<void> {
    const databaseDirectory = join(this.root, "cline", "db");
    await mkdir(databaseDirectory, { recursive: true });
    this.database = new DatabaseSync(join(databaseDirectory, "sessions.db"));
    this.database.exec("PRAGMA busy_timeout = 5000");
    this.database.exec(CREATE_CREDENTIAL_TABLE);
    await this.migrateLegacyTaskCredentials();
  }

  private save(connection: NormalizedConnection, apiKey: string): void {
    this.requireDatabase()
      .prepare(
        `
          INSERT INTO funcode_connection_credentials (
            provider_id,
            model_id,
            base_url,
            api_key,
            updated_at
          )
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(provider_id, model_id, base_url) DO UPDATE SET
            api_key = excluded.api_key,
            updated_at = excluded.updated_at
        `,
      )
      .run(
        connection.providerId,
        connection.modelId,
        connection.baseUrl,
        apiKey,
        new Date().toISOString(),
      );
  }

  private load(connection: NormalizedConnection): string | undefined {
    const row = this.requireDatabase()
      .prepare(
        `
          SELECT api_key
          FROM funcode_connection_credentials
          WHERE provider_id = ? AND model_id = ? AND base_url = ?
        `,
      )
      .get(
        connection.providerId,
        connection.modelId,
        connection.baseUrl,
      ) as { api_key?: unknown } | undefined;
    return typeof row?.api_key === "string" && row.api_key
      ? row.api_key
      : undefined;
  }

  private async migrateLegacyTaskCredentials(): Promise<void> {
    const tasksDirectory = join(this.root, "tasks");
    const entries = await readdir(tasksDirectory, { withFileTypes: true }).catch(
      (error: unknown) => {
        if (isFileNotFound(error)) {
          return [];
        }
        throw error;
      },
    );

    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const path = join(tasksDirectory, entry.name, "task.json");
      let task: Record<string, unknown>;
      try {
        const value: unknown = JSON.parse(await readFile(path, "utf8"));
        if (!isRecord(value)) {
          continue;
        }
        task = value;
      } catch (error) {
        if (isFileNotFound(error)) {
          continue;
        }
        throw error;
      }

      const apiKey = cleanString(task.apiKey);
      if (!apiKey) {
        continue;
      }
      const connection = normalizeConnection({
        providerId: cleanString(task.providerId),
        modelId: cleanString(task.modelId),
        baseUrl: cleanString(task.baseUrl),
      });
      if (!connection) {
        continue;
      }

      this.save(connection, apiKey);
      delete task.apiKey;
      await writeJsonAtomically(path, task);
    }
  }

  private requireDatabase(): DatabaseSync {
    if (!this.database) {
      throw new Error("Credential database is not initialized.");
    }
    return this.database;
  }
}

function normalizeConnection(
  configuration: ConnectionConfiguration,
): NormalizedConnection | undefined {
  const providerId = clean(configuration.providerId)?.toLowerCase();
  const modelId = clean(configuration.modelId);
  if (!providerId || !modelId) {
    return undefined;
  }
  return {
    providerId,
    modelId,
    baseUrl: clean(configuration.baseUrl)?.replace(/\/+$/, "") ?? "",
  };
}

function resolveStorageRoot(): string {
  const configured = clean(process.env.TESTCLINE_STORAGE);
  return configured ? resolve(configured) : resolve(process.cwd(), "storage");
}

async function writeJsonAtomically(
  path: string,
  value: Record<string, unknown>,
): Promise<void> {
  const temporary = `${path}.${process.pid}.${Date.now()}.credential-migration`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await rename(temporary, path);
}

function clean(value: string | undefined): string | undefined {
  const cleaned = value?.trim();
  return cleaned || undefined;
}

function cleanString(value: unknown): string | undefined {
  return typeof value === "string" ? clean(value) : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFileNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}
