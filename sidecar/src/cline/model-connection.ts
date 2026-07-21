import type { StartTaskPayload } from "@testcline/protocol";

export interface ResolvedModelConnection {
  providerId: string;
  modelId: string;
  apiKey: string;
  baseUrl?: string;
}

export function resolveModelConnection(
  payload: StartTaskPayload,
): ResolvedModelConnection {
  const providerId = clean(payload.providerId);
  const modelId = clean(payload.modelId);
  const apiKey = clean(payload.apiKey);
  const baseUrl = clean(payload.baseUrl);
  const missing = [
    !providerId && "provider",
    !modelId && "model",
    !apiKey && "API key",
  ].filter(Boolean);

  if (!providerId || !modelId || !apiKey) {
    throw new Error(
      `Missing model configuration: ${missing.join(", ")}. Configure it in the app.`,
    );
  }

  if (baseUrl && !isHttpUrl(baseUrl)) {
    throw new Error("Model Base URL must be a valid HTTP or HTTPS URL.");
  }

  return {
    providerId,
    modelId,
    apiKey,
    baseUrl,
  };
}

function clean(value: string | undefined): string | undefined {
  const result = value?.trim();
  return result || undefined;
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}
