import {
  isDirectPaymentContract,
  normalizeContractTypeKey,
  type CanonicalContractTypeKey
} from "@jiangkong/shared-domain";
import type { BusinessSummaryTone } from "./business-status-summary.config";

export type ContractPickerRelationship = "inside" | "outside" | "upward";

export type ContractPrimaryCategoryKey =
  | "material_purchase"
  | "equipment_rental"
  | "labor_subcontract"
  | "professional_subcontract"
  | "other"
  | "change_supplement";

export type OtherContractSettlementChoiceValue = "other" | "general_direct_payment";

export interface ContractPrimaryCategoryOption {
  label: string;
  value: ContractPrimaryCategoryKey;
}

export interface OtherContractSettlementChoice {
  value: OtherContractSettlementChoiceValue;
  label: string;
  badge: string;
  badgeTone: BusinessSummaryTone;
  description: string;
}

export interface ContractSettlementBadgeView {
  label: string;
  shortLabel: string;
  tone: BusinessSummaryTone;
}

export interface ContractTypeDisplayBadges {
  categoryLabel: string;
  settlementBadge: ContractSettlementBadgeView | null;
  combinedLabel: string;
}

export const CONTRACT_PRIMARY_CATEGORY_OPTIONS: readonly ContractPrimaryCategoryOption[] = Object.freeze([
  { label: "材料采购合同", value: "material_purchase" },
  { label: "工程机械设备租赁合同", value: "equipment_rental" },
  { label: "劳务分包合同", value: "labor_subcontract" },
  { label: "专业分包合同", value: "professional_subcontract" },
  { label: "其他合同", value: "other" }
]);

export const CONTRACT_CHANGE_SUPPLEMENT_OPTION: ContractPrimaryCategoryOption = Object.freeze({
  label: "变更补充协议",
  value: "change_supplement"
});

export const OTHER_CONTRACT_SETTLEMENT_CHOICES: readonly OtherContractSettlementChoice[] = Object.freeze([
  {
    value: "other",
    label: "先办结算再付款（推荐）",
    badge: "需先结算后付款",
    badgeTone: "primary",
    description:
      "生效后登记简易已签结算（合同主管 1 岗复核即自动计入项目成本），支持合同预付款与负结算冲减"
  },
  {
    value: "general_direct_payment",
    label: "免结算按合同直接付款",
    badge: "免结算·按合同直付",
    badgeTone: "warning",
    description:
      "生效后按合同约定直接申请付款，不办结算、禁预付款；实付后须在合同详情另办 3 岗履约确认计入成本"
  }
]);

const PRIMARY_CATEGORY_LABELS: Readonly<Record<ContractPrimaryCategoryKey, string>> = Object.freeze({
  material_purchase: "材料采购合同",
  equipment_rental: "工程机械设备租赁合同",
  labor_subcontract: "劳务分包合同",
  professional_subcontract: "专业分包合同",
  other: "其他合同",
  change_supplement: "变更与补充协议"
});

export function getContractPrimaryCategoryOptions(options?: {
  allowChangeSupplement?: boolean;
  shortLabels?: boolean;
}): ContractPrimaryCategoryOption[] {
  const base = options?.shortLabels
    ? CONTRACT_PRIMARY_CATEGORY_OPTIONS.map((item) => ({
        value: item.value,
        label:
          item.value === "material_purchase"
            ? "材料采购"
            : item.value === "equipment_rental"
              ? "设备租赁"
              : item.value === "labor_subcontract"
                ? "劳务分包"
                : item.value === "professional_subcontract"
                  ? "专业分包"
                  : item.label
      }))
    : [...CONTRACT_PRIMARY_CATEGORY_OPTIONS];
  if (options?.allowChangeSupplement) {
    base.push(CONTRACT_CHANGE_SUPPLEMENT_OPTION);
  }
  return base;
}

export function resolvePickerStateFromModel(
  modelValue: string | null | undefined,
  relationship: ContractPickerRelationship = "inside"
): {
  primaryCategory: ContractPrimaryCategoryKey | "";
  otherMode: OtherContractSettlementChoiceValue | "";
} {
  const clean = typeof modelValue === "string" ? modelValue.trim() : "";
  if (!clean) {
    return { primaryCategory: "", otherMode: "" };
  }
  if (clean === "change_supplement") {
    return { primaryCategory: "change_supplement", otherMode: "" };
  }
  const normalized = normalizeContractTypeKey(clean, { relationship });
  if (!normalized) {
    if (isDirectPaymentContract(clean)) {
      return relationship === "upward"
        ? { primaryCategory: "other", otherMode: "other" }
        : { primaryCategory: "other", otherMode: "general_direct_payment" };
    }
    return { primaryCategory: "", otherMode: "" };
  }
  if (normalized === "general_direct_payment") {
    return relationship === "upward"
      ? { primaryCategory: "other", otherMode: "other" }
      : { primaryCategory: "other", otherMode: "general_direct_payment" };
  }
  if (normalized === "other") {
    return { primaryCategory: "other", otherMode: "other" };
  }
  return { primaryCategory: normalized, otherMode: "" };
}

export function resolvePickerEmissionOnCategoryChange(
  nextCategory: ContractPrimaryCategoryKey | "",
  relationship: ContractPickerRelationship = "inside"
): {
  primaryCategory: ContractPrimaryCategoryKey | "";
  otherMode: OtherContractSettlementChoiceValue | "";
  emittedValue: CanonicalContractTypeKey | "change_supplement" | "";
} {
  if (!nextCategory) {
    return { primaryCategory: "", otherMode: "", emittedValue: "" };
  }
  if (nextCategory === "other") {
    if (relationship === "upward") {
      return { primaryCategory: "other", otherMode: "other", emittedValue: "other" };
    }
    // Handfeel B: choosing "其他合同" forces an explicit choice between settlement vs direct payment.
    return { primaryCategory: "other", otherMode: "", emittedValue: "" };
  }
  return { primaryCategory: nextCategory, otherMode: "", emittedValue: nextCategory };
}

export function resolveContractTypeDisplayBadges(
  contractTypeKey: string | null | undefined,
  options?: {
    settlementMode?: string | null;
    relationship?: ContractPickerRelationship | null;
    canApplyContractDirectPayment?: boolean;
  }
): ContractTypeDisplayBadges {
  const clean = typeof contractTypeKey === "string" ? contractTypeKey.trim() : "";
  if (!clean) {
    return {
      categoryLabel: "未选择合同类型",
      settlementBadge: null,
      combinedLabel: "未选择合同类型"
    };
  }
  if (clean === "change_supplement") {
    return {
      categoryLabel: PRIMARY_CATEGORY_LABELS.change_supplement,
      settlementBadge: null,
      combinedLabel: PRIMARY_CATEGORY_LABELS.change_supplement
    };
  }
  const effectiveSettlementMode =
    options?.settlementMode ??
    (options?.canApplyContractDirectPayment ? "direct_payment" : null);
  const normalized = normalizeContractTypeKey(clean, {
    settlementMode: effectiveSettlementMode,
    relationship: options?.relationship ?? null
  });
  const isUpward = options?.relationship === "upward";
  const isDirect =
    !isUpward &&
    (options?.canApplyContractDirectPayment === true ||
      isDirectPaymentContract(clean, effectiveSettlementMode));

  const categoryKey: ContractPrimaryCategoryKey =
    normalized === "general_direct_payment" || normalized === "other" || !normalized
      ? "other"
      : normalized;
  const categoryLabel = PRIMARY_CATEGORY_LABELS[categoryKey];
  const settlementBadge: ContractSettlementBadgeView = isUpward
    ? { label: "对上结算", shortLabel: "对上结算", tone: "default" }
    : isDirect
      ? { label: "免结算·按合同直付", shortLabel: "免结算直付", tone: "warning" }
      : { label: "需先结算后付款", shortLabel: "需结算", tone: "primary" };

  return {
    categoryLabel,
    settlementBadge,
    combinedLabel: `${categoryLabel}（${settlementBadge.shortLabel}）`
  };
}

export function contractTypeSelectionIncompleteMessage(
  primaryCategory: ContractPrimaryCategoryKey | "",
  modelValue: string | null | undefined,
  relationship: ContractPickerRelationship = "inside"
): string {
  if (modelValue && modelValue.trim()) return "";
  if (primaryCategory === "other" && relationship !== "upward") {
    return "已选「其他合同」，请明确下方付款与结算方式（先办结算再付款 / 免结算直接付款）";
  }
  return "请先选择合同类型";
}
