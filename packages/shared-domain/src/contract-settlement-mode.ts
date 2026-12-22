export const CONTRACT_SETTLEMENT_MODES = [
  "settlement_required",
  "direct_payment"
] as const;

export type ContractSettlementMode = (typeof CONTRACT_SETTLEMENT_MODES)[number];

export type DirectPaymentAmountNature = "fixed_limit" | "unlimited_total";

export const SETTLEMENT_REQUIRED_CONTRACT_TYPE_KEYS = Object.freeze([
  "material_purchase",
  "equipment_rental",
  "labor_subcontract",
  "professional_subcontract",
  "other"
] as const);

export type SettlementRequiredContractTypeKey =
  (typeof SETTLEMENT_REQUIRED_CONTRACT_TYPE_KEYS)[number];

export const UPWARD_CONTRACT_TYPE_KEYS = Object.freeze([
  "material_purchase",
  "equipment_rental",
  "labor_subcontract",
  "professional_subcontract",
  "other"
] as const);

export type UpwardContractTypeKey = (typeof UPWARD_CONTRACT_TYPE_KEYS)[number];

export const DIRECT_PAYMENT_CONTRACT_TYPE_KEYS = Object.freeze([
  "general_direct_payment"
] as const);

export type DirectPaymentContractTypeKey =
  (typeof DIRECT_PAYMENT_CONTRACT_TYPE_KEYS)[number];

export const CANONICAL_CONTRACT_TYPE_KEYS = Object.freeze([
  "material_purchase",
  "equipment_rental",
  "labor_subcontract",
  "professional_subcontract",
  "other",
  "general_direct_payment"
] as const);

export type CanonicalContractTypeKey =
  (typeof CANONICAL_CONTRACT_TYPE_KEYS)[number];

export const LEGACY_OTHER_CONTRACT_TYPE_ALIASES = Object.freeze([
  "other",
  "general_settlement",
  "generic_contract",
  "generic"
] as const);

export const LEGACY_DIRECT_PAYMENT_CONTRACT_TYPE_ALIASES = Object.freeze([
  "general_direct_payment",
  "direct_payment"
] as const);

export const CANONICAL_CONTRACT_TYPE_LABELS: Readonly<
  Record<CanonicalContractTypeKey, string>
> = Object.freeze({
  material_purchase: "材料采购合同",
  equipment_rental: "工程机械设备租赁合同",
  labor_subcontract: "劳务分包合同",
  professional_subcontract: "专业分包合同",
  other: "其他合同",
  general_direct_payment: "直接付款合同"
});

export const CANONICAL_CONTRACT_TYPE_SHORT_LABELS: Readonly<
  Record<CanonicalContractTypeKey, string>
> = Object.freeze({
  material_purchase: "材料采购",
  equipment_rental: "设备租赁",
  labor_subcontract: "劳务分包",
  professional_subcontract: "专业分包",
  other: "其他合同",
  general_direct_payment: "直接付款合同"
});

const STANDARD_FOUR_TYPE_SET = new Set<string>([
  "material_purchase",
  "equipment_rental",
  "labor_subcontract",
  "professional_subcontract"
]);

const LEGACY_OTHER_ALIAS_SET = new Set<string>(LEGACY_OTHER_CONTRACT_TYPE_ALIASES);
const LEGACY_DIRECT_ALIAS_SET = new Set<string>(LEGACY_DIRECT_PAYMENT_CONTRACT_TYPE_ALIASES);
const CANONICAL_TYPE_SET = new Set<string>(CANONICAL_CONTRACT_TYPE_KEYS);
const UPWARD_TYPE_SET = new Set<string>(UPWARD_CONTRACT_TYPE_KEYS);

export function isCanonicalContractTypeKey(
  value: unknown
): value is CanonicalContractTypeKey {
  return typeof value === "string" && CANONICAL_TYPE_SET.has(value);
}

export function isUpwardContractTypeKey(
  value: unknown
): value is UpwardContractTypeKey {
  return typeof value === "string" && UPWARD_TYPE_SET.has(value);
}

export function isContractSettlementMode(value: unknown): value is ContractSettlementMode {
  return CONTRACT_SETTLEMENT_MODES.includes(value as ContractSettlementMode);
}

export const CONTRACT_SETTLEMENT_MODE_SOURCES = [
  "rule",
  "contract_director",
  "inherited",
  "backfill",
  "contract_takeover"
] as const;

export type ContractSettlementModeSource =
  (typeof CONTRACT_SETTLEMENT_MODE_SOURCES)[number];

/**
 * Evaluates whether a contract operates in direct-payment mode.
 *
 * `ContractVersion.settlementMode` always takes precedence when present so
 * pre-existing `Contract` rows persisted as `contractTypeKey="other"` with
 * `settlementMode="direct_payment"` remain direct-payment without mutating
 * historical rows.
 */
export function isDirectPaymentContract(
  contractTypeKey: string | null | undefined,
  settlementMode?: string | null
): boolean {
  if (isContractSettlementMode(settlementMode)) {
    return settlementMode === "direct_payment";
  }
  const clean = typeof contractTypeKey === "string" ? contractTypeKey.trim() : "";
  return LEGACY_DIRECT_ALIAS_SET.has(clean);
}

/**
 * Evaluates whether a contract is settlement-required (eligible for settlements).
 *
 * `ContractVersion.settlementMode` always takes precedence when present:
 * - `settlementMode === "direct_payment"` -> false (even if legacy `contractTypeKey === "other"`).
 * - `settlementMode === "settlement_required"` -> true for all 5 settlement types and legacy generic/other aliases.
 * - Without explicit `settlementMode` (outside facts / upward contracts) -> true for the 5 canonical types + legacy `general_settlement`.
 */
export function isSettlementRequiredContract(
  contractTypeKey: string | null | undefined,
  settlementMode?: string | null
): boolean {
  const clean = typeof contractTypeKey === "string" ? contractTypeKey.trim() : "";
  if (isContractSettlementMode(settlementMode)) {
    if (settlementMode === "direct_payment") return false;
    return STANDARD_FOUR_TYPE_SET.has(clean) || LEGACY_OTHER_ALIAS_SET.has(clean);
  }
  return (
    STANDARD_FOUR_TYPE_SET.has(clean) ||
    clean === "other" ||
    clean === "general_settlement"
  );
}

/**
 * Normalizes canonical and legacy contract type keys across inside, outside,
 * and upward surfaces into the unified 6-key canonical set.
 *
 * Returns `null` when input is empty, unknown, or `general_direct_payment` /
 * `direct_payment` is supplied for an `upward` contract (upward forbids direct-payment).
 */
export function normalizeContractTypeKey(
  raw: string | null | undefined,
  opts?: {
    settlementMode?: string | null;
    relationship?: "inside" | "outside" | "upward" | null;
  }
): CanonicalContractTypeKey | null {
  const clean = typeof raw === "string" ? raw.trim() : "";
  if (!clean) return null;
  if (STANDARD_FOUR_TYPE_SET.has(clean)) {
    return clean as CanonicalContractTypeKey;
  }
  if (LEGACY_DIRECT_ALIAS_SET.has(clean)) {
    return opts?.relationship === "upward" ? null : "general_direct_payment";
  }
  if (LEGACY_OTHER_ALIAS_SET.has(clean)) {
    if (opts?.relationship === "upward") {
      return "other";
    }
    if (opts?.settlementMode === "direct_payment") {
      return "general_direct_payment";
    }
    return "other";
  }
  return null;
}

export function canonicalContractTypeLabel(
  contractTypeKey: string | null | undefined,
  settlementMode?: string | null,
  opts?: {
    relationship?: "inside" | "outside" | "upward" | null;
    short?: boolean;
    fallback?: string;
  }
): string {
  const normalized = normalizeContractTypeKey(contractTypeKey, {
    settlementMode,
    relationship: opts?.relationship
  });
  if (normalized) {
    return opts?.short
      ? CANONICAL_CONTRACT_TYPE_SHORT_LABELS[normalized]
      : CANONICAL_CONTRACT_TYPE_LABELS[normalized];
  }
  return opts?.fallback ?? "未明确类型";
}

export function suggestedContractSettlementMode(input: {
  contractTypeKey: string | null | undefined;
  hasBill: boolean;
}): ContractSettlementMode {
  const clean =
    typeof input.contractTypeKey === "string" ? input.contractTypeKey.trim() : "";
  if (LEGACY_DIRECT_ALIAS_SET.has(clean)) {
    return "direct_payment";
  }
  return clean === "generic_contract" && !input.hasBill
    ? "direct_payment"
    : "settlement_required";
}

export function contractSettlementModeLabel(mode: ContractSettlementMode) {
  return mode === "direct_payment" ? "按合同直接付款" : "需要结算";
}

export function directPaymentAmountNature(input: {
  amountLimitType: string | null | undefined;
  amountCents?: bigint | string | number | null;
}): DirectPaymentAmountNature {
  return input.amountLimitType === "unlimited"
    ? "unlimited_total"
    : "fixed_limit";
}
