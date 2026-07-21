import type { JsonValue } from "@testcline/protocol";

interface ChatRenderState {
  streamingMessage?: HTMLElement;
  latestAgentMessage?: HTMLElement;
  activityItem?: HTMLElement;
  activeToolName?: string;
  currentIterationText: string;
  hasAgentText: boolean;
  lastErrorMessage?: string;
}

const renderStates = new WeakMap<object, ChatRenderState>();

export interface AgentEventRenderResult {
  failed: boolean;
  error?: string;
}

export function appendUserMessage(
  container: HTMLElement,
  message: string,
  renderKey: object = container,
): void {
  const state = renderStateFor(renderKey);
  clearActivity(state);
  state.streamingMessage = undefined;
  state.latestAgentMessage = undefined;
  state.currentIterationText = "";
  state.hasAgentText = false;
  state.lastErrorMessage = undefined;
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

export function appendAssistantMessage(
  container: HTMLElement,
  message: string,
  renderKey: object = container,
): void {
  const state = renderStateFor(renderKey);
  clearActivity(state);
  state.streamingMessage = undefined;
  state.latestAgentMessage = undefined;
  state.currentIterationText = message;
  state.hasAgentText = message.length > 0;
  state.lastErrorMessage = undefined;
  if (!message) {
    return;
  }
  appendAgentText(container, message, state);
  finalizeAgentResponse(container, state);
  state.streamingMessage = undefined;
}

export function appendAgentEvent(
  container: HTMLElement,
  value: JsonValue,
  renderKey: object = container,
): AgentEventRenderResult | undefined {
  const state = renderStateFor(renderKey);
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
      appendAgentText(container, chunk, state);
    }
    return;
  }

  if (event.type === "ended") {
    const payload = asRecord(event.payload);
    const reason = typeof payload?.reason === "string" ? payload.reason : "";
    if (reason === "error" || reason === "failed") {
      return appendAgentError(
        container,
        state.lastErrorMessage ?? "The agent run failed without an error message.",
        state,
      );
    }
    finalizeAgentResponse(container, state);
    state.streamingMessage = undefined;
    clearActivity(state);
    return;
  }

  if (event.type === "status") {
    const payload = asRecord(event.payload);
    if (typeof payload?.status === "string") {
      updateStatusActivity(container, payload.status, state);
    }
    return;
  }

  if (event.type === "hook") {
    const payload = asRecord(event.payload);
    const toolName = typeof payload?.toolName === "string" ? payload.toolName : "tool";
    const hookName =
      typeof payload?.hookEventName === "string" ? payload.hookEventName : "activity";
    updateHookActivity(container, hookName, toolName, state);
    return;
  }

  if (event.type === "agent_event") {
    const payload = asRecord(event.payload);
    const agentEvent = asRecord(payload?.event);
    if (!agentEvent) {
      return;
    }

    if (agentEvent.type === "content_start") {
      if (agentEvent.contentType === "text") {
        if (typeof agentEvent.text === "string" && agentEvent.text) {
          if (!state.streamingMessage) {
            updateActivity(container, "Writing response", undefined, state);
          }
          state.currentIterationText += agentEvent.text;
          state.hasAgentText = true;
          appendAgentText(container, agentEvent.text, state);
        }
        return;
      }

      if (agentEvent.contentType === "reasoning") {
        updateActivity(container, "Thinking", "Choosing the next action", state);
        return;
      }

      if (agentEvent.contentType === "tool") {
        const toolName =
          typeof agentEvent.toolName === "string" ? agentEvent.toolName : "tool";
        state.activeToolName = toolName;
        const activity = describeTool(toolName, agentEvent.input);
        updateActivity(container, activity.title, activity.detail, state);
      }
      return;
    }

    if (agentEvent.type === "content_update" && agentEvent.contentType === "tool") {
      const toolName =
        typeof agentEvent.toolName === "string" ? agentEvent.toolName : state.activeToolName;
      if (toolName && toolName !== state.activeToolName) {
        state.activeToolName = toolName;
        const activity = describeTool(toolName);
        updateActivity(container, activity.title, activity.detail, state);
      }
      return;
    }

    if (agentEvent.type === "content_end") {
      if (agentEvent.contentType === "tool") {
        const toolName =
          typeof agentEvent.toolName === "string" ? agentEvent.toolName : state.activeToolName;
        state.activeToolName = undefined;
        if (typeof agentEvent.error === "string" && agentEvent.error) {
          updateActivity(
            container,
            "Operation failed",
            humanizeToolName(toolName ?? "tool"),
            state,
          );
        } else {
          updateActivity(
            container,
            "Reviewing results",
            humanizeToolName(toolName ?? "tool"),
            state,
          );
        }
      }
      if (agentEvent.contentType === "text" && typeof agentEvent.text === "string") {
        appendCompletedText(container, agentEvent.text, state);
      }
      return;
    }

    if (agentEvent.type === "iteration_start") {
      state.currentIterationText = "";
      updateActivity(container, "Thinking", "Planning the next step", state);
      return;
    }

    if (agentEvent.type === "iteration_end") {
      const hadToolCalls = agentEvent.hadToolCalls === true;
      updateActivity(
        container,
        hadToolCalls ? "Reviewing results" : "Preparing response",
        undefined,
        state,
      );
      return;
    }

    // Usage is useful for telemetry but not as a conversational event.
    if (agentEvent.type === "usage") {
      return;
    }

    if (agentEvent.type === "notice") {
      const message =
        typeof agentEvent.message === "string" ? agentEvent.message : "Updating context";
      if (agentEvent.reason === "api_error") {
        return appendAgentError(container, message, state);
      }
      updateActivity(container, message, undefined, state);
      return;
    }

    if (agentEvent.type === "done") {
      if (
        !state.hasAgentText &&
        typeof agentEvent.text === "string" &&
        agentEvent.text.trim()
      ) {
        state.hasAgentText = true;
        appendAgentText(container, agentEvent.text, state);
      }
      if (agentEvent.reason === "error") {
        return appendAgentError(
          container,
          typeof agentEvent.text === "string" && agentEvent.text.trim()
            ? agentEvent.text
            : state.lastErrorMessage ?? "The model request failed.",
          state,
        );
      }
      finalizeAgentResponse(container, state);
      state.streamingMessage = undefined;
      clearActivity(state);
      return;
    }

    if (agentEvent.type === "error") {
      state.streamingMessage = undefined;
      return appendAgentError(
        container,
        errorMessage(agentEvent.error) ?? "The model request failed.",
        state,
      );
    }
  }
}

export function appendNotice(
  container: HTMLElement,
  message: string,
  tone: "success" | "warn" | "error",
  renderKey: object = container,
): void {
  appendNoticeWithState(container, message, tone, renderStateFor(renderKey));
}

function appendNoticeWithState(
  container: HTMLElement,
  message: string,
  tone: "success" | "warn" | "error",
  state: ChatRenderState,
): void {
  if (tone === "error") {
    clearActivity(state);
  }
  state.streamingMessage = undefined;
  const notice = document.createElement("div");
  notice.className = `notice notice--${tone}`;
  notice.textContent = message;
  container.append(notice);
}

function appendAgentText(
  container: HTMLElement,
  text: string,
  state: ChatRenderState,
): void {
  if (!state.streamingMessage) {
    const article = document.createElement("article");
    article.className = "message message--agent";
    article.innerHTML = `
      <div class="message__meta">
        <span class="trace-node trace-node--agent"></span>
        <span>FunCode</span>
        <time>${formatTime()}</time>
      </div>
      <div class="message__body"></div>
    `;
    state.streamingMessage = requireElement<HTMLElement>(article, ".message__body");
    state.latestAgentMessage = article;
    container.append(article);
  }

  state.streamingMessage.textContent += text;
}

function appendCompletedText(
  container: HTMLElement,
  text: string,
  state: ChatRenderState,
): void {
  if (!text || text === state.currentIterationText) {
    return;
  }

  if (state.currentIterationText && text.startsWith(state.currentIterationText)) {
    const remainder = text.slice(state.currentIterationText.length);
    state.currentIterationText = text;
    if (remainder) {
      state.hasAgentText = true;
      appendAgentText(container, remainder, state);
    }
    return;
  }

  if (!state.currentIterationText) {
    state.currentIterationText = text;
    state.hasAgentText = true;
    appendAgentText(container, text, state);
  }
}

function appendAgentError(
  container: HTMLElement,
  message: string,
  state: ChatRenderState,
): AgentEventRenderResult {
  const normalized = message.trim() || "The agent run failed.";
  if (state.lastErrorMessage !== normalized) {
    appendNoticeWithState(container, normalized, "error", state);
    state.lastErrorMessage = normalized;
  } else {
    clearActivity(state);
  }
  state.streamingMessage = undefined;
  return { failed: true, error: normalized };
}

function errorMessage(value: JsonValue | undefined): string | undefined {
  if (typeof value === "string") {
    return value;
  }
  const error = asRecord(value);
  return typeof error?.message === "string" ? error.message : undefined;
}

function finalizeAgentResponse(
  container: HTMLElement,
  state: ChatRenderState,
): void {
  if (
    !state.latestAgentMessage ||
    state.latestAgentMessage.parentElement !== container ||
    state.latestAgentMessage.querySelector(".message__end")
  ) {
    return;
  }

  const endMarker = document.createElement("div");
  endMarker.className = "message__end";
  endMarker.setAttribute("role", "status");
  endMarker.setAttribute("aria-label", "Response complete");
  endMarker.innerHTML = `
    <span class="message__end-line" aria-hidden="true"></span>
    <span class="message__end-mark" aria-hidden="true"></span>
    <span>Response complete</span>
  `;
  state.latestAgentMessage.append(endMarker);
}

function updateStatusActivity(
  container: HTMLElement,
  status: string,
  state: ChatRenderState,
): void {
  switch (status.toLowerCase()) {
    case "running":
    case "busy":
      updateActivity(container, "Thinking", "Understanding the task", state);
      break;
    case "pending":
      updateActivity(container, "Waiting to continue", undefined, state);
      break;
    case "idle":
    case "completed":
    case "cancelled":
    case "failed":
    case "stopped":
      clearActivity(state);
      break;
  }
}

function updateHookActivity(
  container: HTMLElement,
  hookName: string,
  toolName: string,
  state: ChatRenderState,
): void {
  switch (hookName) {
    case "tool_call": {
      if (state.activeToolName === toolName && state.activityItem) {
        return;
      }
      state.activeToolName = toolName;
      const activity = describeTool(toolName);
      updateActivity(container, activity.title, activity.detail, state);
      break;
    }
    case "tool_result":
      state.activeToolName = undefined;
      updateActivity(container, "Reviewing results", humanizeToolName(toolName), state);
      break;
    case "agent_end":
      updateActivity(container, "Finishing up", undefined, state);
      break;
    case "agent_error":
    case "session_shutdown":
      state.activeToolName = undefined;
      clearActivity(state);
      break;
  }
}

function updateActivity(
  container: HTMLElement,
  title: string,
  detail: string | undefined,
  state: ChatRenderState,
): void {
  state.streamingMessage = undefined;
  if (!state.activityItem || state.activityItem.parentElement !== container) {
    state.activityItem = document.createElement("div");
    state.activityItem.className = "agent-activity";
    state.activityItem.setAttribute("role", "status");
    state.activityItem.setAttribute("aria-live", "polite");
    state.activityItem.setAttribute("aria-atomic", "true");
    state.activityItem.innerHTML = `
      <span class="trace-node trace-node--activity"></span>
      <span class="agent-activity__pulse" aria-hidden="true">
        <i></i><i></i><i></i>
      </span>
      <span class="agent-activity__copy">
        <span class="agent-activity__label">Working</span>
        <strong class="agent-activity__title"></strong>
        <span class="agent-activity__detail"></span>
      </span>
    `;
    container.append(state.activityItem);
  }

  requireElement<HTMLElement>(
    state.activityItem,
    ".agent-activity__title",
  ).textContent = title;
  const detailElement = requireElement<HTMLElement>(
    state.activityItem,
    ".agent-activity__detail",
  );
  detailElement.textContent = detail ?? "";
  detailElement.hidden = !detail;

  if (container.lastElementChild !== state.activityItem) {
    container.append(state.activityItem);
  }
}

function clearActivity(state: ChatRenderState): void {
  state.activityItem?.remove();
  state.activityItem = undefined;
  state.activeToolName = undefined;
}

function describeTool(toolName: string, input?: JsonValue): {
  title: string;
  detail?: string;
} {
  const normalizedName = toolName.toLowerCase().replace(/[-\s]/g, "_");

  switch (normalizedName) {
    case "read_files":
    case "read_file":
    case "readfile":
      return {
        title: "Reading files",
        detail: summarizeItems(extractFilePaths(input)),
      };
    case "search_codebase":
    case "search":
      return {
        title: "Searching code",
        detail: summarizeItems(extractStrings(input, ["queries", "query"]), true),
      };
    case "run_commands":
    case "run_command":
    case "bash":
    case "shell":
      return {
        title: "Running command",
        detail: summarizeItems(extractCommands(input)),
      };
    case "fetch_web_content":
    case "web_fetch":
    case "webfetch":
      return {
        title: "Fetching web content",
        detail: summarizeItems(extractUrls(input)),
      };
    case "editor":
    case "edit_file":
      return {
        title: "Editing file",
        detail: summarizeItems(extractFilePaths(input)),
      };
    case "apply_patch":
    case "applypatch":
      return {
        title: "Applying changes",
        detail: summarizeItems(extractPatchPaths(input)),
      };
    case "skills":
      return {
        title: "Loading skill",
        detail: summarizeItems(extractStrings(input, ["skill"])),
      };
    case "ask_question":
    case "ask_followup_question":
      return {
        title: "Waiting for your answer",
        detail: summarizeItems(extractStrings(input, ["question"])),
      };
    case "submit_and_exit":
    case "submit":
      return { title: "Finishing task" };
    default:
      return { title: `Using ${humanizeToolName(toolName)}` };
  }
}

function extractFilePaths(value: JsonValue | undefined): string[] {
  if (typeof value === "string") {
    return [shortenPath(value)];
  }
  if (Array.isArray(value)) {
    return value.flatMap(extractFilePaths);
  }

  const record = asRecord(value);
  if (!record) {
    return [];
  }

  const directPaths = ["path", "file_path", "filePath"]
    .map((key) => record[key])
    .filter((path): path is string => typeof path === "string")
    .map(shortenPath);
  const collections = ["files", "file_paths", "paths"].flatMap((key) =>
    extractFilePaths(record[key]),
  );
  return [...directPaths, ...collections];
}

function extractCommands(value: JsonValue | undefined): string[] {
  if (typeof value === "string") {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.flatMap(extractCommands);
  }

  const record = asRecord(value);
  if (!record) {
    return [];
  }

  const command =
    typeof record.command === "string"
      ? record.command
      : typeof record.cmd === "string"
        ? record.cmd
        : undefined;
  const args = Array.isArray(record.args)
    ? record.args.filter((arg): arg is string => typeof arg === "string")
    : [];
  const commands = extractCommands(record.commands);
  return command ? [`${command}${args.length ? ` ${args.join(" ")}` : ""}`, ...commands] : commands;
}

function extractUrls(value: JsonValue | undefined): string[] {
  if (Array.isArray(value)) {
    return value.flatMap(extractUrls);
  }
  const record = asRecord(value);
  if (!record) {
    return [];
  }

  const urls = typeof record.url === "string" ? [record.url] : [];
  return [...urls, ...extractUrls(record.requests)];
}

function extractPatchPaths(value: JsonValue | undefined): string[] {
  const patch =
    typeof value === "string"
      ? value
      : typeof asRecord(value)?.input === "string"
        ? asRecord(value)?.input
        : undefined;
  if (typeof patch !== "string") {
    return extractFilePaths(value);
  }

  return Array.from(
    patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm),
    (match) => shortenPath(match[1]),
  );
}

function extractStrings(value: JsonValue | undefined, keys: string[]): string[] {
  if (typeof value === "string") {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string");
  }

  const record = asRecord(value);
  if (!record) {
    return [];
  }

  return keys.flatMap((key) => extractStrings(record[key], []));
}

function summarizeItems(items: string[], quoted = false): string | undefined {
  const uniqueItems = Array.from(new Set(items.map((item) => item.trim()).filter(Boolean)));
  if (!uniqueItems.length) {
    return undefined;
  }

  const first = truncate(uniqueItems[0], 110);
  const formatted = quoted ? `“${first}”` : first;
  return uniqueItems.length > 1 ? `${formatted} +${uniqueItems.length - 1} more` : formatted;
}

function shortenPath(path: string): string {
  const segments = path.replace(/\\/g, "/").split("/").filter(Boolean);
  return segments.length > 3 ? segments.slice(-3).join("/") : path;
}

function humanizeToolName(toolName: string): string {
  return toolName
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

function truncate(value: string, maxLength: number): string {
  const singleLine = value.replace(/\s+/g, " ").trim();
  return singleLine.length > maxLength
    ? `${singleLine.slice(0, maxLength - 1)}…`
    : singleLine;
}

function asRecord(value: JsonValue | undefined): Record<string, JsonValue> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value
    : undefined;
}

function renderStateFor(key: object): ChatRenderState {
  let state = renderStates.get(key);
  if (!state) {
    state = {
      currentIterationText: "",
      hasAgentText: false,
    };
    renderStates.set(key, state);
  }
  return state;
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
