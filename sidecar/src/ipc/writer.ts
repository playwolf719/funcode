import type { JsonValue, SidecarEvent } from "@testcline/protocol";

const stdoutWrite = process.stdout.write.bind(process.stdout);
const DEPRECATED_OPENAI_COMPATIBLE_OPTIONS_WARNING =
  "The 'openai-compatible' key in providerOptions is deprecated. Use 'openaiCompatible' instead.";

interface AiSdkWarning {
  type: string;
  feature?: string;
  details?: string;
  message?: string;
}

interface AiSdkWarningContext {
  warnings: AiSdkWarning[];
  provider: string;
  model: string;
}

interface AiSdkGlobal {
  AI_SDK_LOG_WARNINGS?: false | ((context: AiSdkWarningContext) => void);
}

export function sendEvent(event: SidecarEvent): void {
  stdoutWrite(`${JSON.stringify(event)}\n`);
}

export function toJsonValue(value: unknown): JsonValue {
  try {
    return JSON.parse(
      JSON.stringify(value, (_key, currentValue: unknown) => {
        if (currentValue instanceof Error) {
          return {
            name: currentValue.name,
            message: currentValue.message,
            stack: currentValue.stack,
          };
        }

        if (typeof currentValue === "bigint") {
          return currentValue.toString();
        }

        return currentValue;
      }),
    ) as JsonValue;
  } catch {
    return String(value);
  }
}

export function redirectConsoleToStderr(): void {
  const write = (level: string, values: unknown[]) => {
    const message = values
      .map((value) => (typeof value === "string" ? value : JSON.stringify(toJsonValue(value))))
      .join(" ");
    process.stderr.write(`[${level}] ${message}\n`);
  };

  console.log = (...values: unknown[]) => write("info", values);
  console.info = (...values: unknown[]) => write("info", values);
  console.warn = (...values: unknown[]) => write("warn", values);
  console.error = (...values: unknown[]) => write("error", values);
}

export function filterKnownAiSdkWarnings(): void {
  (globalThis as AiSdkGlobal).AI_SDK_LOG_WARNINGS = ({ warnings, provider, model }) => {
    for (const warning of warnings) {
      if (
        warning.type === "other" &&
        warning.message === DEPRECATED_OPENAI_COMPATIBLE_OPTIONS_WARNING
      ) {
        continue;
      }

      console.warn(formatAiSdkWarning(warning, provider, model));
    }
  };
}

function formatAiSdkWarning(warning: AiSdkWarning, provider: string, model: string): string {
  const prefix = `AI SDK Warning (${provider} / ${model}):`;

  if (warning.type === "unsupported") {
    const details = warning.details ? ` ${warning.details}` : "";
    return `${prefix} The feature "${warning.feature ?? "unknown"}" is not supported.${details}`;
  }

  if (warning.type === "compatibility") {
    const details = warning.details ? ` ${warning.details}` : "";
    return `${prefix} The feature "${warning.feature ?? "unknown"}" is used in a compatibility mode.${details}`;
  }

  if (warning.type === "other" && warning.message) {
    return `${prefix} ${warning.message}`;
  }

  return `${prefix} ${JSON.stringify(toJsonValue(warning), null, 2)}`;
}
