import type { JsonValue, SidecarEvent } from "@testcline/protocol";

const stdoutWrite = process.stdout.write.bind(process.stdout);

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
