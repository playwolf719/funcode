import type { JsonValue, SidecarEvent } from "@testcline/protocol";

type ApprovalEvent = Extract<SidecarEvent, { type: "approval.requested" }>;

export function renderApproval(
  container: HTMLElement,
  event: ApprovalEvent,
  onDecision: (approved: boolean) => void,
): void {
  const request = asRecord(event.request);
  const toolName = typeof request?.toolName === "string" ? request.toolName : "Unknown tool";
  const input = request?.input ? JSON.stringify(request.input, null, 2) : "No input provided.";

  const article = document.createElement("article");
  article.className = "approval";
  article.innerHTML = `
    <header class="approval__header">
      <span class="trace-node trace-node--approval"></span>
      <div>
        <span class="eyebrow">Approval required</span>
        <h3></h3>
      </div>
    </header>
    <pre></pre>
    <footer>
      <button class="button button--quiet" type="button" data-decision="reject">Reject</button>
      <button class="button button--approve" type="button" data-decision="approve">Allow once</button>
    </footer>
  `;

  requireElement<HTMLElement>(article, "h3").textContent = toolName;
  requireElement<HTMLElement>(article, "pre").textContent = input;

  article.addEventListener(
    "click",
    (clickEvent) => {
      const button = (clickEvent.target as HTMLElement).closest<HTMLButtonElement>(
        "button[data-decision]",
      );
      if (!button || article.dataset.resolved) {
        return;
      }

      const approved = button.dataset.decision === "approve";
      for (const action of article.querySelectorAll<HTMLButtonElement>("button")) {
        action.disabled = true;
      }
      article.dataset.resolved = approved ? "approved" : "rejected";
      onDecision(approved);
    },
  );

  container.append(article);
}

function asRecord(value: JsonValue): Record<string, JsonValue> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value
    : undefined;
}

function requireElement<T extends Element>(parent: ParentNode, selector: string): T {
  const element = parent.querySelector<T>(selector);
  if (!element) {
    throw new Error(`Missing element: ${selector}`);
  }
  return element;
}
