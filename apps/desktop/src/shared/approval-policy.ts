import type { ApprovalRequest } from "./domain";

export const agentProfileApproval = { manualOnly: true, approvalSource: "agent_profile" } as const;

export function acceptsFullAccess(request: ApprovalRequest): boolean {
  return (
    typeof request.toolName === "string" &&
    request.toolName.length > 0 &&
    !request.toolName.startsWith("hook:") &&
    (!request.manualOnly ||
      request.approvalSource === "agent_profile" ||
      request.approvalSource === "user_policy")
  );
}
