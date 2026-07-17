import { readFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { StartSessionPayload } from "@testcline/protocol";

interface ModelConfig {
  providerId?: string;
  modelId?: string;
  apiKey?: string;
  apiKeyEnv?: string;
  baseUrl?: string;
}

interface TestClineConfig {
  model?: ModelConfig;
}

export interface ResolvedModelConnection {
  providerId: string;
  modelId: string;
  apiKey: string;
  baseUrl?: string;
}

export async function resolveModelConnection(
  overrides: StartSessionPayload,
): Promise<ResolvedModelConnection> {
  const config = await loadConfig();
  const model = config?.model ?? {};
  const providerId = firstValue(overrides.providerId, model.providerId);
  const modelId = firstValue(overrides.modelId, model.modelId);
  const configuredApiKey = firstValue(overrides.apiKey, model.apiKey);
  const apiKeyEnvironment = clean(model.apiKeyEnv);
  const apiKey =
    configuredApiKey ??
    (apiKeyEnvironment ? clean(process.env[apiKeyEnvironment]) : undefined);
  const baseUrl = firstValue(overrides.baseUrl, model.baseUrl);

  const missing = [
    !providerId && "providerId",
    !modelId && "modelId",
    !apiKey && `apiKey${apiKeyEnvironment ? ` or env ${apiKeyEnvironment}` : ""}`,
  ].filter(Boolean);

  if (!providerId || !modelId || !apiKey) {
    throw new Error(
      `Missing model configuration: ${missing.join(
        ", ",
      )}. Fill testcline.config.json or override it in the app.`,
    );
  }

  if (baseUrl && !isHttpUrl(baseUrl)) {
    throw new Error("Model baseUrl must be a valid HTTP or HTTPS URL.");
  }

  return {
    providerId,
    modelId,
    apiKey,
    baseUrl,
  };
}

async function loadConfig(): Promise<TestClineConfig | undefined> {
  const explicitPath = clean(process.env.TESTCLINE_CONFIG);
  const configPath = explicitPath ? resolve(explicitPath) : await findDefaultConfig();

  if (!configPath) {
    return undefined;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(configPath, "utf8"));
  } catch (error) {
    throw new Error(
      `Unable to read model config at ${configPath}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  return validateConfig(parsed, configPath);
}

async function findDefaultConfig(): Promise<string | undefined> {
  const cwd = process.cwd();
  const candidates = [join(cwd, "testcline.config.json")];
  if (basename(cwd) === "src-tauri") {
    candidates.push(join(dirname(cwd), "testcline.config.json"));
  }

  for (const candidate of candidates) {
    try {
      await readFile(candidate, "utf8");
      return candidate;
    } catch {
      // Continue to the next conventional location.
    }
  }
  return undefined;
}

function validateConfig(value: unknown, configPath: string): TestClineConfig {
  if (!isRecord(value)) {
    throw new Error(`Model config must be a JSON object: ${configPath}`);
  }

  if (value.model === undefined) {
    return {};
  }
  if (!isRecord(value.model)) {
    throw new Error(`"model" must be a JSON object: ${configPath}`);
  }

  const keys = ["providerId", "modelId", "apiKey", "apiKeyEnv", "baseUrl"] as const;
  for (const key of keys) {
    const field = value.model[key];
    if (field !== undefined && typeof field !== "string") {
      throw new Error(`"model.${key}" must be a string: ${configPath}`);
    }
  }

  return {
    model: {
      providerId: value.model.providerId as string | undefined,
      modelId: value.model.modelId as string | undefined,
      apiKey: value.model.apiKey as string | undefined,
      apiKeyEnv: value.model.apiKeyEnv as string | undefined,
      baseUrl: value.model.baseUrl as string | undefined,
    },
  };
}

function firstValue(...values: Array<string | undefined>): string | undefined {
  for (const value of values) {
    const result = clean(value);
    if (result) {
      return result;
    }
  }
  return undefined;
}

function clean(value: string | undefined): string | undefined {
  const result = value?.trim();
  return result ? result : undefined;
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
