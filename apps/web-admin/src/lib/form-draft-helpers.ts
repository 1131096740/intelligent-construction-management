import type { UserFormDraftAttachmentItem } from "../api/user-form-draft.api";

export interface DraftRestoredFileMeta {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
}

export function extractDraftAttachmentMeta(
  attachments: readonly UserFormDraftAttachmentItem[] | undefined,
  slotKey: string
): DraftRestoredFileMeta | null {
  if (!attachments?.length) return null;
  const hit = attachments.find(item => item.slotKey === slotKey && item.fileId);
  if (!hit) return null;
  return {
    id: hit.fileId,
    originalName: hit.originalName,
    mimeType: hit.mimeType,
    sizeBytes: hit.sizeBytes
  };
}

export function formatDraftAmountText(rawYuan: string | null | undefined): string | null {
  const trimmed = typeof rawYuan === "string" ? rawYuan.trim() : "";
  if (!trimmed || !/^\d+(?:\.\d{1,4})?$/u.test(trimmed)) return null;
  const [rawInt, rawFrac = ""] = trimmed.split(".");
  const normalizedInt = rawInt.replace(/^0+(?=\d)/u, "");
  const intPart = normalizedInt.replace(/\B(?=(\d{3})+(?!\d))/gu, ",");
  const frac4 = rawFrac.padEnd(4, "0");
  const hasSubFen = frac4.slice(2) !== "00";
  const frac = hasSubFen ? frac4 : frac4.slice(0, 2);
  return `¥${intPart}.${frac}`;
}

export function readDraftString(
  payload: Record<string, unknown>,
  key: string,
  fallback = ""
): string {
  const value = payload[key];
  return typeof value === "string" ? `${value}` : `${fallback}`;
}

export function readDraftBoolean(
  payload: Record<string, unknown>,
  key: string,
  fallback: boolean
): boolean {
  const value = payload[key];
  return typeof value === "boolean" ? value === true : fallback === true;
}

export function formatReceiptOpeningTreatmentLabel(value: string): string {
  if (value === "included_in_opening") return "已含当前核对余额（不动余额）";
  if (value === "post_opening_add") return "核对后实收（实时增加余额）";
  return value || "未知口径";
}

export function formatBackfillOpeningTreatmentLabel(value: string): string {
  if (value === "included_in_opening") return "已含在当前核对余额内（不动余额）";
  if (value === "post_opening_deduct") return "最近余额核对之后实付（扣减当前余额）";
  return value || "未知口径";
}
