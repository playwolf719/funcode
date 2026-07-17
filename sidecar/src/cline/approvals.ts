import { randomUUID } from "node:crypto";
import type { ToolApprovalRequest, ToolApprovalResult } from "@cline/sdk";
import type { SidecarEvent } from "@testcline/protocol";
import { toJsonValue } from "../ipc/writer.js";

interface PendingApproval {
  resolve: (result: ToolApprovalResult) => void;
  timer: NodeJS.Timeout;
}

export class ApprovalBridge {
  private readonly pending = new Map<string, PendingApproval>();

  constructor(private readonly emit: (event: SidecarEvent) => void) {}

  request(request: ToolApprovalRequest): Promise<ToolApprovalResult> {
    const approvalId = randomUUID();

    this.emit({
      type: "approval.requested",
      approvalId,
      request: toJsonValue(request),
    });

    return new Promise<ToolApprovalResult>((resolve) => {
      const timer = setTimeout(
        () => {
          this.pending.delete(approvalId);
          resolve({
            approved: false,
            reason: "Approval request timed out.",
          });
        },
        5 * 60 * 1000,
      );

      this.pending.set(approvalId, { resolve, timer });
    });
  }

  resolve(approvalId: string, approved: boolean): boolean {
    const approval = this.pending.get(approvalId);
    if (!approval) {
      return false;
    }

    clearTimeout(approval.timer);
    this.pending.delete(approvalId);
    approval.resolve({
      approved,
      reason: approved ? "Approved in TestCline." : "Rejected in TestCline.",
    });
    return true;
  }

  rejectAll(reason: string): void {
    for (const [approvalId, approval] of this.pending) {
      clearTimeout(approval.timer);
      approval.resolve({ approved: false, reason });
      this.pending.delete(approvalId);
    }
  }
}
