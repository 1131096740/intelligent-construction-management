import {
  normalizeNotionBill,
  normalizeSimpleForm,
  simpleText,
  type NotionBillDocument,
  type SimpleContractForm
} from "../contract-html-document/contract-simple-workbench.types";
import { recordValue } from "../contract-html-document/contract-html-document.types";

export const SIMPLE_TAKEOVER_KEY = "simpleTakeover";
export const SIMPLE_TAKEOVER_SIGNED_SCAN_LIMIT = 20;

export type SimpleTakeoverStatus =
  | "draft"
  | "pending_finance"
  | "pending_review"
  | "returned"
  | "confirmed"
  | "voided"
  | "abandoned";

export type SimpleTakeoverContractTypeKey =
  | "material_purchase"
  | "equipment_rental"
  | "labor_subcontract"
  | "professional_subcontract"
  | "generic";

export interface SimpleTakeoverMetadata {
  entry: "simple_takeover";
  historicalSettledYuan: number;
  historicalPaidYuan: number;
  signedScanIds: string[];
  originalContractTypeKey?: string;
}

export interface SimpleTakeoverFileRef {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
}

export function normalizeNonNegativeYuan(value: unknown, label: string): number {
  if (value === undefined || value === null || value === "") return 0;
  const parsed = typeof value === "number" ? value : Number(String(value).replace(/,/gu, "").trim());
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`${label}必须为大于或等于 0 的数字`);
  }
  const cents = Math.round(parsed * 100);
  if (!Number.isSafeInteger(cents)) {
    throw new Error(`${label}超出允许范围`);
  }
  return cents / 100;
}

export function normalizeSimpleTakeoverMetadata(raw: unknown): SimpleTakeoverMetadata {
  const value = recordValue(raw);
  const settled = typeof value.historicalSettledYuan === "number" && Number.isFinite(value.historicalSettledYuan) && value.historicalSettledYuan >= 0
    ? Math.round(value.historicalSettledYuan * 100) / 100
    : 0;
  const paid = typeof value.historicalPaidYuan === "number" && Number.isFinite(value.historicalPaidYuan) && value.historicalPaidYuan >= 0
    ? Math.round(value.historicalPaidYuan * 100) / 100
    : 0;
  const signedScanIds = Array.isArray(value.signedScanIds)
    ? Array.from(new Set(value.signedScanIds.map(simpleText).filter(Boolean)))
    : [];
  const originalContractTypeKey = simpleText(value.originalContractTypeKey) || undefined;
  return {
    entry: "simple_takeover",
    historicalSettledYuan: settled,
    historicalPaidYuan: paid,
    signedScanIds,
    ...(originalContractTypeKey ? { originalContractTypeKey } : {})
  };
}

export function toPersistedTakeoverContractTypeKey(formTypeKey: string): string {
  const clean = simpleText(formTypeKey);
  if (clean === "change_supplement") {
    throw new Error("历史合同接管暂不支持直接录入变更补充协议，请先接管原合同后再发起合同变更");
  }
  if (clean === "generic" || clean === "generic_contract") {
    return "generic_contract";
  }
  if (
    clean === "material_purchase" ||
    clean === "equipment_rental" ||
    clean === "labor_subcontract" ||
    clean === "professional_subcontract"
  ) {
    return clean;
  }
  return "generic_contract";
}

export function toSimpleFormContractTypeKey(
  persistedTypeKey: string | null | undefined
): SimpleTakeoverContractTypeKey {
  if (
    persistedTypeKey === "material_purchase" ||
    persistedTypeKey === "equipment_rental" ||
    persistedTypeKey === "labor_subcontract" ||
    persistedTypeKey === "professional_subcontract"
  ) {
    return persistedTypeKey;
  }
  return "generic";
}

export { normalizeNotionBill, normalizeSimpleForm, simpleText, type NotionBillDocument, type SimpleContractForm };
