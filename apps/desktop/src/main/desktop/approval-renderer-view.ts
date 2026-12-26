import type { ApprovalRequest, ApprovalState, ChatStreamEvent } from "../../shared/domain";

/**
 * reviewInput belongs to the main-process automatic reviewer. Renderer approval
 * panels intentionally receive the user-facing request without that replay payload.
 */
export function rendererApprovalRequest(request: ApprovalRequest): ApprovalRequest {
  if (request.reviewInput === undefined) return request;
  const { reviewInput: _reviewInput, ...rendererRequest } = request;
  return rendererRequest;
}

export function rendererApprovalState(state: ApprovalState): ApprovalState {
  if (!state.requests.some((request) => request.reviewInput !== undefined)) return state;
  return {
    ...state,
    requests: state.requests.map(rendererApprovalRequest),
  };
}

export function rendererApprovalEvent(event: ChatStreamEvent): ChatStreamEvent {
  if (event.type === "approval_state") {
    const state = rendererApprovalState(event.state);
    return state === event.state ? event : { ...event, state };
  }
  if (event.type === "approval_required") {
    const approval = rendererApprovalRequest(event.approval);
    return approval === event.approval ? event : { ...event, approval };
  }
  return event;
}
