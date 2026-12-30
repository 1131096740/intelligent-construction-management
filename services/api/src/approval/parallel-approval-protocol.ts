export function hasRawVersionedApprovalNodes(nodes: unknown): boolean {
  return Array.isArray(nodes) && nodes.some(node => node && typeof node === "object" &&
    ("protocolVersion" in node || "executionMode" in node));
}

function hasValidApprovalNodeShape(node: unknown): node is Record<string, unknown> {
  return Boolean(
    node &&
    typeof node === "object" &&
    !Array.isArray(node) &&
    Array.isArray((node as Record<string, unknown>).roleKeys) &&
    ((node as Record<string, unknown>).roleKeys as unknown[]).length > 0 &&
    ((node as Record<string, unknown>).roleKeys as unknown[]).every((role: unknown) => typeof role === "string") &&
    ["any", "all"].includes(String((node as Record<string, unknown>).mode))
  );
}

/** Explicit serial protocol v1 (also heals legacy v1 nodes that omitted executionMode). */
export function isSerialApprovalRound(nodes: unknown): nodes is Array<Record<string, unknown>> {
  return Array.isArray(nodes) && nodes.length > 0 && nodes.every(node =>
    hasValidApprovalNodeShape(node) &&
    node.protocolVersion === 1 &&
    (node.executionMode === "serial" || node.executionMode === undefined));
}

/**
 * True for parallel protocol v1 or unsupported/malformed versioned nodes.
 * Valid serial protocol v1 rounds are intentionally treated identically to serial contract
 * so guards, evidence verifiers, and legacy serial readers keep full compatibility.
 */
export function hasVersionedApprovalNodes(nodes: unknown): boolean {
  return hasRawVersionedApprovalNodes(nodes) && !isSerialApprovalRound(nodes);
}

/** Versioned opt-in: unmarked frozen arrays and explicit serial v1 retain the serial contract. */
export function isParallelApprovalRound(nodes: unknown): nodes is Array<Record<string, unknown>> {
  return Array.isArray(nodes) && nodes.length > 0 && nodes.every(node =>
    hasValidApprovalNodeShape(node) &&
    node.protocolVersion === 1 && node.executionMode === "parallel");
}

export function executionModeOfApprovalRound(nodes: unknown): "parallel" | "serial" {
  return isParallelApprovalRound(nodes) ? "parallel" : "serial";
}

export function canReturnToPreviousApprovalNode(
  nodes: unknown,
  currentNodeIndex: number,
  status: string
): boolean {
  return (
    (status === "in_progress" || status === "approval_pending") &&
    !isParallelApprovalRound(nodes) &&
    !hasVersionedApprovalNodes(nodes) &&
    Array.isArray(nodes) &&
    Number.isInteger(currentNodeIndex) &&
    currentNodeIndex > 0 &&
    currentNodeIndex < nodes.length &&
    nodes
      .slice(0, currentNodeIndex)
      .some((node) => !(node && typeof node === "object" && (node as Record<string, unknown>).skipped === true))
  );
}

export function isApprovalDutyComplete(node: Record<string, unknown>): boolean {
  const roles = node.roleKeys as string[];
  const approved = Array.isArray(node.approvedRoleKeys) ? node.approvedRoleKeys : [];
  return node.mode === "all" ? roles.every(role => approved.includes(role)) : roles.some(role => approved.includes(role));
}

export function activeApprovalNodeIndexes(nodes: unknown, currentNodeIndex: number): number[] {
  if (isParallelApprovalRound(nodes)) {
    return nodes.flatMap((node, index) => isApprovalDutyComplete(node) ? [] : [index]);
  }
  if (hasVersionedApprovalNodes(nodes)) {
    return [];
  }
  if (!Array.isArray(nodes) || !Number.isInteger(currentNodeIndex) || currentNodeIndex < 0 || currentNodeIndex >= nodes.length) {
    return [];
  }
  return [currentNodeIndex];
}

export const SPOT_PARALLEL_NOTIFICATION_KIND = "spot_parallel_duty_notification_v1";
export const REGISTERED_PAYMENT_EXECUTION_NOTIFICATION_KIND = "registered_payment_execution_notification_v1";

export function isParallelDutyNotificationEvent(log: { action: string; metadata?: unknown }): boolean {
  const value = log.metadata && typeof log.metadata === "object" && !Array.isArray(log.metadata) ? log.metadata as Record<string, unknown> : {};
  return log.action === "system_notification" && [SPOT_PARALLEL_NOTIFICATION_KIND, "general_request_duty_notification_v2"].includes(String(value.kind)) &&
    ["queued", "dispatch_claimed", "accepted", "failed", "unknown", "cancelled"].includes(String(value.event)) &&
    typeof value.recipientId === "string" && value.recipientId.trim().length > 0 &&
    Number.isInteger(value.nodeIndex) && Number(value.nodeIndex) >= 0;
}

export function isSpotParallelPurchaseNotificationEvent(log: { action: string; metadata?: unknown }): boolean {
  const value = log.metadata && typeof log.metadata === "object" && !Array.isArray(log.metadata) ? log.metadata as Record<string, unknown> : {};
  return log.action === "system_notification" &&
    value.kind === SPOT_PARALLEL_NOTIFICATION_KIND &&
    value.phase === "purchase" &&
    ["queued", "dispatch_claimed", "accepted", "failed", "unknown", "cancelled"].includes(String(value.event)) &&
    typeof value.recipientId === "string" && value.recipientId.trim().length > 0 &&
    (value.nodeIndex === undefined || (Number.isInteger(value.nodeIndex) && Number(value.nodeIndex) >= 0));
}

export function isRegisteredPaymentExecutionNotificationEvent(log: { action: string; metadata?: unknown }): boolean {
  const value = log.metadata && typeof log.metadata === "object" && !Array.isArray(log.metadata) ? log.metadata as Record<string, unknown> : {};
  return log.action === "system_notification" &&
    value.kind === REGISTERED_PAYMENT_EXECUTION_NOTIFICATION_KIND &&
    ["approved_anchor", "queued", "dispatch_started", "dispatch_result", "cancelled"].includes(String(value.event)) &&
    typeof value.paymentId === "string" && value.paymentId.trim().length > 0 &&
    typeof value.roundId === "string" && value.roundId.trim().length > 0;
}
