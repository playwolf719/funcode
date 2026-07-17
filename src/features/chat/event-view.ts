import type { JsonValue } from "@testcline/protocol";

let streamingMessage: HTMLElement | undefined;

export function appendUserMessage(container: HTMLElement, message: string): void {
  streamingMessage = undefined;
  const article = document.createElement("article");
  article.className = "message message--user";
  article.innerHTML = `
    <div class="message__meta">
      <span class="trace-node trace-node--user"></span>
      <span>You</span>
      <time>${formatTime()}</time>
    </div>
    <p></p>
  `;
  requireElement<HTMLParagraphElement>(article, "p").textContent = message;
  container.append(article);
}

export function appendAgentEvent(container: HTMLElement, value: JsonValue): void {
  const event = asRecord(value);
  if (!event) {
    return;
  }

  if (event.type === "chunk") {
    const payload = asRecord(event.payload);
    const stream = typeof payload?.stream === "string" ? payload.stream : "";
    const chunk = typeof payload?.chunk === "string" ? payload.chunk : "";

    // The SDK emits every structured agent event twice: once as `agent_event`
    // and once as a JSON-serialized `chunk` on the `agent` stream. Render the
    // structured event below so raw JSON is not mixed into the assistant text.
    if (stream !== "agent" && chunk) {
      appendAgentText(container, chunk);
    }
    return;
  }

  if (event.type === "ended") {
    streamingMessage = undefined;
    appendNotice(container, "Task finished.", "success");
    return;
  }

  if (event.type === "status") {
    const payload = asRecord(event.payload);
    if (typeof payload?.status === "string") {
      appendTrace(container, "status", payload.status);
    }
    return;
  }

  if (event.type === "hook") {
    const payload = asRecord(event.payload);
    const toolName = typeof payload?.toolName === "string" ? payload.toolName : "tool";
    const hookName =
      typeof payload?.hookEventName === "string" ? payload.hookEventName : "activity";
    appendTrace(container, hookName, toolName);
    return;
  }

  if (event.type === "agent_event") {
    const payload = asRecord(event.payload);
    const agentEvent = asRecord(payload?.event);
    if (!agentEvent) {
      return;
    }

    if (agentEvent.type === "content_start" && agentEvent.contentType === "text") {
      if (typeof agentEvent.text === "string" && agentEvent.text) {
        appendAgentText(container, agentEvent.text);
      }
      return;
    }

    // `content_end.text` and `done.text` contain the complete response. The
    // response has already been assembled from `content_start.text` deltas.
    if (
      (agentEvent.type === "content_end" && agentEvent.contentType === "text") ||
      agentEvent.type === "done"
    ) {
      return;
    }

    const name =
      typeof agentEvent.type === "string" ? agentEvent.type.replace(/_/g, " ") : "agent event";
    appendTrace(container, "agent", name);
  }
}

export function appendNotice(
  container: HTMLElement,
  message: string,
  tone: "success" | "warn" | "error",
): void {
  streamingMessage = undefined;
  const notice = document.createElement("div");
  notice.className = `notice notice--${tone}`;
  notice.textContent = message;
  container.append(notice);
}

function appendAgentText(container: HTMLElement, text: string): void {
  if (!streamingMessage) {
    const article = document.createElement("article");
    article.className = "message message--agent";
    article.innerHTML = `
      <div class="message__meta">
        <span class="trace-node trace-node--agent"></span>
        <span>TestCline</span>
        <time>${formatTime()}</time>
      </div>
      <div class="message__body"></div>
    `;
    streamingMessage = requireElement<HTMLElement>(article, ".message__body");
    container.append(article);
  }

  streamingMessage.textContent += text;
}

function appendTrace(container: HTMLElement, label: string, detail: string): void {
  streamingMessage = undefined;
  const item = document.createElement("div");
  item.className = "trace-event";
  item.innerHTML = `
    <span class="trace-node"></span>
    <span class="trace-event__label"></span>
    <span class="trace-event__detail"></span>
  `;
  requireElement<HTMLElement>(item, ".trace-event__label").textContent = label;
  requireElement<HTMLElement>(item, ".trace-event__detail").textContent = detail;
  container.append(item);
}

function asRecord(value: JsonValue | undefined): Record<string, JsonValue> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value
    : undefined;
}

function formatTime(): string {
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date());
}

function requireElement<T extends Element>(parent: ParentNode, selector: string): T {
  const element = parent.querySelector<T>(selector);
  if (!element) {
    throw new Error(`Missing element: ${selector}`);
  }
  return element;
}
