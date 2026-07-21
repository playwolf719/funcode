import { formatDisplayUserInput } from "@cline/sdk";
import type {
  ContentBlock,
  MessageWithMetadata,
  TextContent,
} from "@cline/sdk";
import type { StoredConversationRecord } from "@testcline/protocol";

type MessageRecord = Extract<
  StoredConversationRecord,
  { type: "user.message" | "assistant.message" }
>;

export function projectConversationMessages(
  messages: readonly MessageWithMetadata[],
  fallbackTimestamp: string,
): MessageRecord[] {
  const records: MessageRecord[] = [];

  for (const message of messages) {
    const rawContent = displayText(message);
    const content =
      message.role === "user" && rawContent
        ? clean(formatDisplayUserInput(rawContent))
        : rawContent;
    if (!content) {
      continue;
    }

    records.push({
      type:
        message.role === "assistant"
          ? "assistant.message"
          : "user.message",
      timestamp: timestampFor(message.ts, fallbackTimestamp),
      content,
    });
  }

  return records;
}

export function mergeConversationRecords(
  ...groups: readonly StoredConversationRecord[][]
): StoredConversationRecord[] {
  return groups
    .flatMap((records, groupIndex) =>
      records.map((record, recordIndex) => ({
        record,
        order: `${groupIndex}:${String(recordIndex).padStart(12, "0")}`,
      })),
    )
    .sort(
      (left, right) =>
        left.record.timestamp.localeCompare(right.record.timestamp) ||
        left.order.localeCompare(right.order),
    )
    .map(({ record }) => record);
}

function displayText(message: MessageWithMetadata): string | undefined {
  if (typeof message.content === "string") {
    return clean(message.content);
  }

  const blocks: ContentBlock[] = message.content;
  const text = blocks
    .filter(
      (block): block is TextContent => block.type === "text",
    )
    .map((block) => block.text.trim())
    .filter(Boolean)
    .join("\n\n");

  return clean(text);
}

function timestampFor(value: number | undefined, fallback: string): string {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }

  const milliseconds = value < 1_000_000_000_000 ? value * 1_000 : value;
  const date = new Date(milliseconds);
  return Number.isNaN(date.getTime()) ? fallback : date.toISOString();
}

function clean(value: string): string | undefined {
  const cleaned = value.trim();
  return cleaned || undefined;
}
