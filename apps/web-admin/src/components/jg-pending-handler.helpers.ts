import { sanitizeLedgerDisplayText } from "../lib/ledger-plain-text";

export type ApprovalTurnState = "current" | "upcoming" | "none";

export interface UpcomingApprovalTurnFields {
  myApprovalTurnState?: ApprovalTurnState | null;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
}

export function normalizeNodesAheadCount(
  value: number | null | undefined
): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : null;
}

export function hasUpcomingApprovalTurn(
  turn: Pick<UpcomingApprovalTurnFields, "myApprovalTurnState"> | null | undefined
): boolean {
  return turn?.myApprovalTurnState === "upcoming";
}

export function formatUpcomingTurnBadgeText(
  nodesAheadCount: number | null | undefined
): string {
  const count = normalizeNodesAheadCount(nodesAheadCount);
  return count !== null ? `排队待到你（差 ${count} 棒）` : "排队待到你";
}

export function formatUpcomingTurnTooltipText(
  nodesAheadCount: number | null | undefined,
  upcomingNodeName: string | null | undefined
): string {
  const count = normalizeNodesAheadCount(nodesAheadCount);
  const nodeName = sanitizeLedgerDisplayText(upcomingNodeName, "");
  if (count !== null && nodeName) {
    return `前方还有 ${count} 个节点，后续由你（${nodeName}）审批，点开单据可查看进度或催办`;
  }
  if (count !== null) {
    return `前方还有 ${count} 个节点，后续将轮到你审批，点开单据可查看进度或催办`;
  }
  if (nodeName) {
    return `后续由你（${nodeName}）审批，点开单据可查看进度或催办`;
  }
  return "后续将轮到你审批，点开单据可查看进度或催办";
}

export function formatUpcomingTurnMobileText(
  turn: UpcomingApprovalTurnFields | null | undefined
): string {
  if (!hasUpcomingApprovalTurn(turn)) return "";
  const badge = formatUpcomingTurnBadgeText(turn?.nodesAheadCount);
  const nodeName = sanitizeLedgerDisplayText(turn?.myUpcomingNodeName, "");
  return nodeName ? `${badge} · 轮到你：${nodeName}` : badge;
}

export function appendUpcomingTurnMobileText(
  baseText: string,
  turn: UpcomingApprovalTurnFields | null | undefined
): string {
  const upcomingText = formatUpcomingTurnMobileText(turn);
  if (!upcomingText) return baseText;
  const trimmed = baseText.trim();
  if (!trimmed || trimmed === "—" || trimmed === "-") return upcomingText;
  return `${trimmed} · ${upcomingText}`;
}
