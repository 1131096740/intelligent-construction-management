import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  OWNER_SETTLEMENT_PAYMENT_RECORD_ROLES,
  businessAmountToLegacyCents,
  canPerform,
  normalizeBusinessAmount,
  operatingContractRelationship,
  requiredPastChinaDate,
  resolveEffectiveRoleKeys,
  type RoleKey
} from "@jiangkong/shared-domain";
import { snapshotApprovalSignature } from "../approval/approval-signature-snapshot";
import { prepareDeferredOutOfTxPasswordCheck } from "../auth/password-crypto";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { SIMPLE_TAKEOVER_OPENING_PAID_CORRECTION_ID_PREFIX } from "../contract-takeover/contract-takeover-operating-source.adapter";
import { lockMasterDataRow } from "../master-data/master-data-lifecycle";
import { moneyCentsToApi } from "../money/decimal-money";
import { stableNamedSubjectId } from "../operating-ledger/formal-operating-source.helpers";
import { SETTLEMENT_SOURCE_TYPES } from "../operating-ledger/settlement-source-dedup";
import {
  extractCoveredTakeoverIdFromFact,
  loadUncoveredHistoricalAdvanceTakeovers,
  uncoveredHistoricalAdvanceProjectionFact
} from "../operating-projection/historical-advance-takeover-fallback";
import {
  loadActiveOfflinePaidBackfills,
  offlinePaidBackfillProjectionFacts
} from "../operating-projection/offline-paid-backfill-projection";
import {
  SettlementProjectionCandidates,
  type ProjectionFactInput
} from "../operating-projection/operating-projection.reducer";
import { loadActiveProjectCashReturns } from "../operating-projection/project-cash-return-projection";
import { bumpProjectLedgerWatermarks } from "../operating-projection/projection-snapshot-cache";
import { resolveCorrectionState } from "../payment/payment-correction.service";
import type { FundReceiptOpeningTreatment } from "../fund-account/fund-receipt-opening-policy";
import type { RecordProjectOwnerPaymentDto } from "./dto/record-project-owner-payment.dto";
import type { RecordProjectOwnerSettlementDto } from "./dto/record-project-owner-settlement.dto";
import {
  isUniqueConstraintError,
  optionalTrimmed,
  requiredTrimmed,
  type ProjectDependencies
} from "./project-common";
import {
  PROJECT_OWNER_SETTLEMENT_ENTRY_SOURCE_TYPE,
  PROJECT_UPSTREAM_FUND_SOURCE_TYPE
} from "./project-operating-source.adapter";
import {
  readOwnerSettlementCumulative,
  resolveOwnerSettlementAdjustment
} from "./project-owner-balance";
import { ProjectUpstreamFundBusinessEntryService } from "./project-upstream-fund-business-entry.service";
import { upstreamFundRequestFingerprint } from "./project-upstream-fund";
import {
  assertUpwardRemittanceActorCanRecord,
  creditAccountForUpwardRemittance,
  enforceUpwardRemittanceConstraintsImmediate,
  lockCompanyFundAccountsInOrder,
  normalizeUpwardRemittanceOpeningTreatment,
  resolveUpwardRemittanceOpeningTreatment
} from "./project-upward-remittance-fund";

const YUAN4_SCALE = 10_000n;

const OWNER_PAYMENT_EXTERNAL_IMPACT_KINDS = new Set([
  "construction_enterprise_funds_increase",
  "construction_enterprise_funds_decrease",
  "company_project_funds_increase",
  "company_project_funds_decrease",
  "public_cash_funds_increase",
  "public_cash_funds_decrease"
]);

export interface OwnerSettlementPaymentSummary {
  ownerSettledTotalYuan: string;
  ownerPaidTotalYuan: string;
  ownerReceivableYuan: string;
  downstreamInBookSettledYuan: string;
  downstreamOffBookSettledYuan: string;
  downstreamTotalSettledYuan: string;
  settlementVarianceYuan: string;
  isOverSettled: boolean;
  downstreamInBookPaidYuan: string;
  downstreamOffBookPaidYuan: string;
  downstreamNonContractPaidYuan: string;
  downstreamTotalPaidYuan: string;
  paymentVarianceYuan: string;
  isOverPaid: boolean;
}

export interface OwnerSettlementLedgerItem {
  id: string;
  periodLabel: string | null;
  ownerName: string;
  settledAt: string;
  amountYuan: string;
  remark: string | null;
  voucherFileId: string | null;
  voucherFileName: string | null;
  recordedByUserId: string;
  recordedByName: string;
  recordedAt: string;
  isHistorical: boolean;
  sourceType: string;
}

export interface OwnerPaymentLedgerItem {
  id: string;
  periodLabel: string | null;
  ownerName: string;
  paidAt: string;
  amountYuan: string;
  remark: string | null;
  voucherFileId: string | null;
  voucherFileName: string | null;
  recordedByUserId: string;
  recordedByName: string;
  recordedAt: string;
  isHistorical: boolean;
  sourceType: string;
  status: "confirmed" | "pending_confirm";
}

export interface OwnerSettlementPaymentOverview {
  projectId: string;
  projectName: string;
  operatingLedgerEffectiveDate: string | null;
  defaultOwnerName: string | null;
  summary: OwnerSettlementPaymentSummary;
  settlements: OwnerSettlementLedgerItem[];
  payments: OwnerPaymentLedgerItem[];
  actions: {
    canRecordSettlement: boolean;
    canRecordPayment: boolean;
    canReverseSettlement: boolean;
  };
}

export interface OperatingControlImpactRow {
  factId?: string | null;
  projectId?: string | null;
  sourceBusinessId?: string | null;
  occurredAt?: Date | string | null;
  factKind: string;
  sourceType: string;
  entryKind?: string | null;
  factDirection?: string | null;
  factNumericProtocolVersion?: number | null;
  factAmountCents?: bigint | string | null;
  factAmountYuan?: { toString(): string; toFixed?: (dp?: number) => string } | string | null;
  sourceSnapshot?: unknown;
  impactKind: string;
  direction: string;
  numericProtocolVersion: number;
  amountCents: bigint | string | null;
  amountYuan: { toString(): string; toFixed?: (dp?: number) => string } | string | null;
  contractKind?: string | null;
  relationship?: string | null;
  projectConsolidation?: string | null;
  fundOpeningTreatment?: string | null;
}

export interface OwnerControlSyntheticAdjustments {
  inBookPaidDeltaUnits?: bigint;
  offBookPaidDeltaUnits?: bigint;
  nonContractPaidDeltaUnits?: bigint;
}

export interface OwnerSettlementPaymentDeps
  extends Pick<ProjectDependencies, "audit" | "auth" | "operatingSources" | "prisma"> {
  upstreamFundBusinessEntry?: ProjectUpstreamFundBusinessEntryService;
}

function dateOnly(value: Date): string {
  return value.toISOString().slice(0, 10);
}

export function formatYuan4Units(units: bigint): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  return `${negative ? "-" : ""}${(abs / YUAN4_SCALE).toString()}.${(abs % YUAN4_SCALE).toString().padStart(4, "0")}`;
}

export function formatCentsToYuan4(cents: bigint): string {
  return formatYuan4Units(cents * 100n);
}

export function parseYuan4Units(
  value: { toString(): string; toFixed?: (dp?: number) => string } | string | null | undefined
): bigint {
  if (value === null || value === undefined) return 0n;
  const raw =
    typeof value === "string"
      ? value.trim()
      : typeof value.toFixed === "function"
        ? value.toFixed(4).trim()
        : value.toString().trim();
  const match = /^(-?\d+)(?:\.(\d+))?$/u.exec(raw);
  if (!match) {
    throw new BadRequestException("经营台账金额格式不正确");
  }
  const [, rawWhole, rawFrac = ""] = match;
  if (rawFrac.length > 4) {
    throw new BadRequestException("经营台账金额最多支持四位小数");
  }
  const negative = rawWhole.startsWith("-");
  const wholeAbs = BigInt(negative ? rawWhole.slice(1) : rawWhole);
  const fracUnits = BigInt(rawFrac.padEnd(4, "0"));
  const total = wholeAbs * YUAN4_SCALE + fracUnits;
  return negative ? -total : total;
}

export function parsePositivePaymentAmountCents(raw: unknown): bigint {
  const text = typeof raw === "string" ? raw.trim() : "";
  const match = /^(0|[1-9][0-9]{0,17})(?:\.([0-9]{1,2}))?$/u.exec(text);
  if (!match) {
    throw new BadRequestException("业主付款金额须为大于零的有效金额，最多两位小数");
  }
  const whole = BigInt(match[1]!);
  const frac = BigInt((match[2] ?? "").padEnd(2, "0"));
  const cents = whole * 100n + frac;
  if (cents <= 0n) {
    throw new BadRequestException("业主付款金额必须大于零");
  }
  return cents;
}

function impactAmountYuan4Units(row: OperatingControlImpactRow): bigint {
  if (row.numericProtocolVersion === 2) {
    return parseYuan4Units(row.amountYuan);
  }
  if (row.amountCents === null || row.amountCents === undefined) return 0n;
  const cents = typeof row.amountCents === "bigint" ? row.amountCents : BigInt(row.amountCents);
  return cents * 100n;
}

function controlJsonRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function controlJsonText(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function controlNonNegBigInt(value: unknown): bigint | null {
  if (typeof value === "bigint") return value >= 0n ? value : null;
  if (typeof value === "string" && /^(?:0|[1-9]\d*)$/u.test(value.trim())) {
    return BigInt(value.trim());
  }
  return null;
}

function controlYuanAsCents(value: unknown): bigint | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value).trim();
  if (!text) return null;
  try {
    const normalized = normalizeBusinessAmount(text);
    const cents = normalized ? businessAmountToLegacyCents(normalized) : null;
    return cents !== null ? BigInt(cents) : null;
  } catch {
    return null;
  }
}

function controlFactAmountCents(row: OperatingControlImpactRow): bigint {
  if (row.factAmountCents !== undefined && row.factAmountCents !== null) {
    return typeof row.factAmountCents === "bigint"
      ? row.factAmountCents
      : BigInt(row.factAmountCents);
  }
  if (row.amountCents !== undefined && row.amountCents !== null) {
    return typeof row.amountCents === "bigint" ? row.amountCents : BigInt(row.amountCents);
  }
  return 0n;
}

function controlFactAmountYuan4Units(row: OperatingControlImpactRow): bigint {
  if (row.factNumericProtocolVersion === 2 && row.factAmountYuan !== undefined && row.factAmountYuan !== null) {
    return parseYuan4Units(row.factAmountYuan);
  }
  if (row.factAmountCents !== undefined && row.factAmountCents !== null) {
    const cents =
      typeof row.factAmountCents === "bigint"
        ? row.factAmountCents
        : BigInt(row.factAmountCents);
    return cents * 100n;
  }
  return impactAmountYuan4Units(row);
}

function signedControlOpeningUnits(
  amountUnits: bigint,
  entryKind: string | null | undefined,
  factDirection: string | null | undefined
): bigint {
  return entryKind === "reversal" || factDirection === "inflow" ? -amountUnits : amountUnits;
}

function effectiveControlSnapshot(row: OperatingControlImpactRow): Record<string, unknown> {
  if (row.sourceSnapshot && typeof row.sourceSnapshot === "object" && !Array.isArray(row.sourceSnapshot)) {
    return row.sourceSnapshot as Record<string, unknown>;
  }
  return {
    ...(row.relationship ? { relationship: row.relationship } : {}),
    ...(row.contractKind ? { contractKind: row.contractKind } : {}),
    ...(row.fundOpeningTreatment ? { fundOpeningTreatment: row.fundOpeningTreatment } : {})
  };
}

type DownstreamControlBucket = "inside" | "outside" | "non_contract";

function resolveDownstreamBucket(
  row: OperatingControlImpactRow,
  hasExcludeInternal: boolean
): DownstreamControlBucket | null {
  if (hasExcludeInternal) return null;
  const snapshot = effectiveControlSnapshot(row);
  const relationship = operatingContractRelationship(row.sourceType, snapshot);
  if (
    relationship === "upward" ||
    relationship === "owner" ||
    row.relationship === "upward" ||
    row.contractKind === "upward"
  ) {
    return null;
  }
  if (
    relationship === "outside" ||
    (row.sourceType === "signed_contract_settlement" && row.contractKind === "outside_fact")
  ) {
    return "outside";
  }
  if (relationship === "non_contract") {
    return "non_contract";
  }
  return "inside";
}

function isOwnerControlExternalRefundFact(
  sourceType: string,
  source: Record<string, unknown>
): boolean {
  return (
    sourceType === "spot_procurement_refund" ||
    (sourceType === "temporary_contract_advance_event" &&
      controlJsonText(source.eventKind) === "refund")
  );
}

function ownerControlOutboundLoanOffsetUnits(
  first: OperatingControlImpactRow,
  source: Record<string, unknown>
): bigint {
  if (first.sourceType !== "payment_execution" || first.factKind !== "downstream_payment") {
    return 0n;
  }
  if (controlJsonText(controlJsonRecord(source.registeredFunding).openingTreatment) === "included") {
    return 0n;
  }
  const offset = controlJsonRecord(source.outboundLoanOffset);
  if (controlJsonText(offset.status) === "reversed") {
    return 0n;
  }
  const offsetCents = controlNonNegBigInt(offset.offsetAmountCents);
  const factCents = controlFactAmountCents(first);
  if (offsetCents === null || offsetCents <= 0n || (factCents > 0n && offsetCents > factCents)) {
    return 0n;
  }
  const units = offsetCents * 100n;
  return first.entryKind === "reversal" ? -units : units;
}

function ownerControlZeroCashOpeningPaidUnits(params: {
  first: OperatingControlImpactRow;
  source: Record<string, unknown>;
  payableSignedUnits: bigint;
  payableImpactCount: number;
  confirmedCostSignedUnits: bigint;
  confirmedCostImpactCount: number;
  impactCount: number;
}): bigint {
  const {
    first,
    source,
    payableSignedUnits,
    payableImpactCount,
    confirmedCostSignedUnits,
    confirmedCostImpactCount,
    impactCount
  } = params;
  const factUnits = controlFactAmountYuan4Units(first);
  const factCents = controlFactAmountCents(first);

  // ① 历史合同付款事实（含简易接管、Pre-Wave-3A 超结预付、零结算纯预付及通用类历史成本）
  if (first.sourceType === "contract_takeover_historical_payment") {
    const simpleMode =
      controlJsonText(source.simpleOpeningPaidMode) ??
      controlJsonText(source.simpleOpeningPaidCorrectionMode) ??
      controlJsonText(source.mode);
    const isUpward =
      first.factKind === "fund_movement" ||
      simpleMode === "upward_receivable_offset" ||
      controlJsonText(source.contractRelationship) === "upward";
    if (isUpward) return 0n;
    if (first.factKind === "downstream_payment") {
      if (simpleMode === "settlement_payable_offset") {
        let effectiveUnits = factUnits;
        if ((first.entryKind ?? "original") === "original") {
          const totalHistoricalPaidCents = controlNonNegBigInt(source.totalHistoricalPaidCents);
          if (totalHistoricalPaidCents !== null && totalHistoricalPaidCents > factCents) {
            effectiveUnits = totalHistoricalPaidCents * 100n;
          }
        }
        return signedControlOpeningUnits(effectiveUnits, first.entryKind, first.factDirection);
      }
      if (payableImpactCount > 0) {
        return -payableSignedUnits;
      }
      return signedControlOpeningUnits(factUnits, first.entryKind, first.factDirection);
    }
    if (first.factKind === "expense" && simpleMode === "generic_historical_cost") {
      return confirmedCostImpactCount > 0 ? confirmedCostSignedUnits : 0n;
    }
    return 0n;
  }

  // ② 费用报销 / 无合同付款执行（已含期初）
  if (
    (first.sourceType === "expense_claim_payment_execution" ||
      first.sourceType === "expense_claim_execution") &&
    (controlJsonText(source.openingTreatment) === "included_in_opening" ||
      controlJsonText(controlJsonRecord(source.registeredFunding).openingTreatment) ===
        "included_in_opening")
  ) {
    return payableImpactCount > 0
      ? -payableSignedUnits
      : signedControlOpeningUnits(factUnits, first.entryKind, first.factDirection);
  }

  // ③ 零星采购付款执行（已含期初）
  if (
    first.sourceType === "spot_procurement_payment_execution" &&
    (controlJsonText(source.openingTreatment) === "included_in_opening" ||
      controlJsonText(controlJsonRecord(source.registeredFunding).openingTreatment) ===
        "included_in_opening")
  ) {
    return payableImpactCount > 0
      ? -payableSignedUnits
      : signedControlOpeningUnits(factUnits, first.entryKind, first.factDirection);
  }

  // ④ 线下已付补录（非员工借款且无资金分录，即 included_in_opening）
  if (first.sourceType === "offline_paid_backfill" && first.factKind !== "employee_loan") {
    return confirmedCostImpactCount > 0
      ? confirmedCostSignedUnits
      : signedControlOpeningUnits(factUnits, first.entryKind, first.factDirection);
  }

  // ⑤ 历史费用批次 / 历史费用更正（已付 / 部分已付且无资金分录）
  if (
    first.sourceType === "history_expense_batch" ||
    first.sourceType === "history_expense_correction"
  ) {
    const factMeta = controlJsonRecord(source.fact);
    const valuesMeta = controlJsonRecord(source.values);
    const originalValuesMeta = controlJsonRecord(source.originalValues);
    const paymentStatus =
      controlJsonText(factMeta.paymentStatus) ??
      controlJsonText(valuesMeta.paymentStatus) ??
      controlJsonText(originalValuesMeta.paymentStatus) ??
      controlJsonText(source.paymentStatus);
    if (paymentStatus === "paid") {
      return confirmedCostImpactCount > 0
        ? confirmedCostSignedUnits
        : first.entryKind === "reversal"
          ? -factUnits
          : factUnits;
    }
    if (paymentStatus === "partially_paid") {
      const explicitPaidCents =
        controlNonNegBigInt(factMeta.paidAmountCents) ??
        controlNonNegBigInt(source.paidAmountCents) ??
        controlYuanAsCents(valuesMeta.paidAmountYuan) ??
        controlYuanAsCents(originalValuesMeta.paidAmountYuan) ??
        controlYuanAsCents(source.paidAmountYuan);
      if (explicitPaidCents !== null) {
        const isNegative =
          confirmedCostImpactCount > 0
            ? confirmedCostSignedUnits < 0n
            : first.entryKind === "reversal";
        return (isNegative ? -explicitPaidCents : explicitPaidCents) * 100n;
      }
      if (confirmedCostImpactCount > 0) {
        return confirmedCostSignedUnits - payableSignedUnits;
      }
    }
    return 0n;
  }

  // ⑥ 历史经营接管下游已付（无资金分录）
  if (first.sourceType === "operating_takeover" && first.factKind === "downstream_payment") {
    return payableImpactCount > 0
      ? -payableSignedUnits
      : signedControlOpeningUnits(factUnits, first.entryKind, first.factDirection);
  }

  // ⑦ 合同付款执行（已含期初，无资金分录）
  if (
    first.sourceType === "payment_execution" &&
    controlJsonText(controlJsonRecord(source.registeredFunding).openingTreatment) === "included" &&
    impactCount > 0
  ) {
    return payableImpactCount > 0
      ? -payableSignedUnits
      : signedControlOpeningUnits(factUnits, first.entryKind, first.factDirection);
  }

  // ⑧ 待补合同暂付款执行（已含期初，无现金分录）
  if (
    first.sourceType === "temporary_contract_advance_event" &&
    controlJsonText(source.eventKind) === "execution" &&
    (controlJsonText(source.openingTreatment) === "included_in_opening" ||
      controlJsonText(controlJsonRecord(source.registeredFunding).openingTreatment) ===
        "included_in_opening") &&
    impactCount > 0
  ) {
    return signedControlOpeningUnits(factUnits, first.entryKind, first.factDirection);
  }

  return 0n;
}

function projectionFactToControlImpactRows(
  fact: ProjectionFactInput
): OperatingControlImpactRow[] {
  const source = controlJsonRecord(fact.sourceSnapshot);
  return fact.impacts.map((impact) => ({
    factId: fact.id,
    projectId: fact.projectId,
    sourceBusinessId: fact.sourceBusinessId,
    occurredAt: fact.occurredAt,
    factKind: fact.factKind,
    sourceType: fact.sourceType,
    entryKind: fact.entryKind,
    factDirection: fact.direction,
    factNumericProtocolVersion: 1,
    factAmountCents: fact.amountCents,
    factAmountYuan: null,
    sourceSnapshot: fact.sourceSnapshot,
    impactKind: impact.impactKind,
    direction: impact.direction,
    numericProtocolVersion: 1,
    amountCents: impact.amountCents,
    amountYuan: null,
    contractKind: controlJsonText(source.contractKind),
    relationship: controlJsonText(source.contractRelationship) ?? controlJsonText(source.relationship),
    projectConsolidation: controlJsonText(controlJsonRecord(impact.impactSnapshot).projectConsolidation),
    fundOpeningTreatment: controlJsonText(source.fundOpeningTreatment)
  }));
}

export function summarizeOwnerControlFromOperatingImpacts(
  rows: ReadonlyArray<OperatingControlImpactRow>,
  adjustments?: OwnerControlSyntheticAdjustments
): OwnerSettlementPaymentSummary {
  let ownerSettledUnits = 0n;
  let ownerPaidUnits = 0n;
  let downstreamInBookSettledUnits = 0n;
  let downstreamOffBookSettledUnits = 0n;
  let downstreamInBookPaidUnits = 0n;
  let downstreamOffBookPaidUnits = 0n;
  let downstreamNonContractPaidUnits = 0n;

  // ① 按 factId 分组，防止同一事实同时含资金分录与应付分录时双算
  const groups = new Map<string, OperatingControlImpactRow[]>();
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    const key =
      typeof row.factId === "string" && row.factId.trim().length > 0
        ? row.factId.trim()
        : `__row_${index}`;
    const list = groups.get(key);
    if (list) {
      list.push(row);
    } else {
      groups.set(key, [row]);
    }
  }

  // ⑤ 跨源结算去重（与 OperatingProjectionService 共用 settlement-source-dedup.ts 规则）
  const settlementCandidates = new SettlementProjectionCandidates();
  for (const [factKey, group] of groups.entries()) {
    const first = group[0]!;
    if (
      first.factKind === "downstream_settlement" &&
      (SETTLEMENT_SOURCE_TYPES as readonly string[]).includes(first.sourceType)
    ) {
      const snapshot = effectiveControlSnapshot(first);
      const isV2 =
        first.factNumericProtocolVersion === 2 ||
        (first.factNumericProtocolVersion == null && first.numericProtocolVersion === 2);
      const amountCents = isV2 ? null : controlFactAmountCents(first);
      const rawYuan = first.factAmountYuan ?? first.amountYuan;
      const amountYuan = isV2 && rawYuan !== null && rawYuan !== undefined
        ? formatYuan4Units(parseYuan4Units(rawYuan)).replace(/^-/, "")
        : null;
      settlementCandidates.add({
        id: factKey,
        projectId: first.projectId ?? "",
        sourceType: first.sourceType,
        sourceSnapshot: snapshot,
        amountCents,
        amountYuan
      });
    }
  }
  const { suppressedFactIds } = settlementCandidates.resolve();

  const addPaidToBucket = (bucket: DownstreamControlBucket, units: bigint) => {
    if (units === 0n) return;
    if (bucket === "outside") {
      downstreamOffBookPaidUnits += units;
    } else if (bucket === "non_contract") {
      downstreamNonContractPaidUnits += units;
    } else {
      downstreamInBookPaidUnits += units;
    }
  };

  for (const [factKey, group] of groups.entries()) {
    const first = group[0]!;
    const source = effectiveControlSnapshot(first);
    const hasExcludeInternal = group.some(
      (row) => row.projectConsolidation === "exclude_internal"
    );

    let factHasCashImpact = false;
    let cashNetUnits = 0n;
    let payableSignedUnits = 0n;
    let payableImpactCount = 0;
    let confirmedCostSignedUnits = 0n;
    let confirmedCostImpactCount = 0;

    for (const row of group) {
      if (row.direction !== "increase" && row.direction !== "decrease") continue;
      const absUnits = impactAmountYuan4Units(row);
      const signedUnits = row.direction === "decrease" ? -absUnits : absUnits;

      if (row.factKind === "owner_settlement" && row.impactKind === "confirmed_income") {
        ownerSettledUnits += signedUnits;
        continue;
      }

      if (
        row.factKind === "owner_payment" &&
        (row.impactKind === "construction_enterprise_funds_increase" ||
          row.impactKind === "company_project_funds_increase")
      ) {
        ownerPaidUnits += signedUnits;
        continue;
      }

      if (
        row.factKind === "owner_payment" &&
        row.impactKind === "receivable_decrease" &&
        (row.fundOpeningTreatment === "included_in_opening" ||
          controlJsonText(source.fundOpeningTreatment) === "included_in_opening")
      ) {
        ownerPaidUnits += -signedUnits;
        continue;
      }

      if (
        row.factKind === "downstream_settlement" &&
        (row.impactKind === "payable_increase" || row.impactKind === "payable_decrease") &&
        !suppressedFactIds.has(factKey) &&
        row.projectConsolidation !== "exclude_internal"
      ) {
        const bucket = resolveDownstreamBucket(row, false);
        if (bucket === "outside") {
          downstreamOffBookSettledUnits += signedUnits;
        } else if (bucket === "inside") {
          downstreamInBookSettledUnits += signedUnits;
        }
      }

      if (OWNER_PAYMENT_EXTERNAL_IMPACT_KINDS.has(row.impactKind)) {
        factHasCashImpact = true;
        cashNetUnits += signedUnits;
      } else if (row.impactKind === "payable_increase" || row.impactKind === "payable_decrease") {
        payableSignedUnits += signedUnits;
        payableImpactCount += 1;
      } else if (row.impactKind === "confirmed_cost") {
        confirmedCostSignedUnits += signedUnits;
        confirmedCostImpactCount += 1;
      }
    }

    const paidBucket = resolveDownstreamBucket(first, hasExcludeInternal);
    if (!paidBucket) continue;

    // ⑥ 对外出借抵扣实付额（同时覆盖部分抵扣与 100% 全额抵扣，不与 included_in_opening 重复）
    const outboundLoanOffsetUnits = ownerControlOutboundLoanOffsetUnits(first, source);

    if (factHasCashImpact) {
      const tracksCashPaid =
        first.factKind === "downstream_payment" ||
        (first.sourceType === "offline_paid_backfill" && first.factKind !== "employee_loan") ||
        isOwnerControlExternalRefundFact(first.sourceType, source);
      if (tracksCashPaid) {
        // 资金减少表示对外实付（+paid）；资金增加（含公共现金退款 public_cash_funds_increase）表示退回/冲销（-paid）
        addPaidToBucket(paidBucket, -cashNetUnits + outboundLoanOffsetUnits);
      }
    } else if (cashNetUnits === 0n) {
      // ① 零现金期初已付与 100% 出借抵扣实付（仅在 !factHasCashImpact 时生效，绝不双算）
      const openingPaidUnits = ownerControlZeroCashOpeningPaidUnits({
        first,
        source,
        payableSignedUnits,
        payableImpactCount,
        confirmedCostSignedUnits,
        confirmedCostImpactCount,
        impactCount: group.length
      });
      addPaidToBucket(paidBucket, openingPaidUnits + outboundLoanOffsetUnits);
    }
  }

  // ④ 合并 4 类合成投影源调整（退款 / 金额更正 / 现金回流冲减）
  if (adjustments) {
    downstreamInBookPaidUnits += adjustments.inBookPaidDeltaUnits ?? 0n;
    downstreamOffBookPaidUnits += adjustments.offBookPaidDeltaUnits ?? 0n;
    downstreamNonContractPaidUnits += adjustments.nonContractPaidDeltaUnits ?? 0n;
  }

  const ownerReceivableUnits = ownerSettledUnits - ownerPaidUnits;
  const downstreamTotalSettledUnits =
    downstreamInBookSettledUnits + downstreamOffBookSettledUnits;
  const settlementVarianceUnits = ownerSettledUnits - downstreamTotalSettledUnits;
  const downstreamTotalPaidUnits =
    downstreamInBookPaidUnits + downstreamOffBookPaidUnits + downstreamNonContractPaidUnits;
  const paymentVarianceUnits = ownerPaidUnits - downstreamTotalPaidUnits;

  return {
    ownerSettledTotalYuan: formatYuan4Units(ownerSettledUnits),
    ownerPaidTotalYuan: formatYuan4Units(ownerPaidUnits),
    ownerReceivableYuan: formatYuan4Units(ownerReceivableUnits),
    downstreamInBookSettledYuan: formatYuan4Units(downstreamInBookSettledUnits),
    downstreamOffBookSettledYuan: formatYuan4Units(downstreamOffBookSettledUnits),
    downstreamTotalSettledYuan: formatYuan4Units(downstreamTotalSettledUnits),
    settlementVarianceYuan: formatYuan4Units(settlementVarianceUnits),
    isOverSettled: settlementVarianceUnits < 0n,
    downstreamInBookPaidYuan: formatYuan4Units(downstreamInBookPaidUnits),
    downstreamOffBookPaidYuan: formatYuan4Units(downstreamOffBookPaidUnits),
    downstreamNonContractPaidYuan: formatYuan4Units(downstreamNonContractPaidUnits),
    downstreamTotalPaidYuan: formatYuan4Units(downstreamTotalPaidUnits),
    paymentVarianceYuan: formatYuan4Units(paymentVarianceUnits),
    isOverPaid: paymentVarianceUnits < 0n
  };
}

export function resolveDefaultOwnerName(candidates: {
  ownerContracts: ReadonlyArray<{ ownerName: string; status: string }>;
  latestSettlementOwnerName?: string | null;
  latestPaymentOwnerName?: string | null;
}): string | null {
  const confirmedContract = candidates.ownerContracts.find(
    (item) => (item.status === "effective" || item.status === "confirmed") && item.ownerName.trim()
  );
  if (confirmedContract) return confirmedContract.ownerName.trim();
  const activeContract = candidates.ownerContracts.find((item) => item.ownerName.trim());
  if (activeContract) return activeContract.ownerName.trim();
  if (candidates.latestSettlementOwnerName?.trim()) {
    return candidates.latestSettlementOwnerName.trim();
  }
  if (candidates.latestPaymentOwnerName?.trim()) {
    return candidates.latestPaymentOwnerName.trim();
  }
  return null;
}

function pickRecordedByRoleKey(activeRoles: readonly RoleKey[]): RoleKey | null {
  for (const role of OWNER_SETTLEMENT_PAYMENT_RECORD_ROLES) {
    if (activeRoles.includes(role)) return role;
  }
  return null;
}

async function resolveProjectAffiliateForDate(
  tx: Prisma.TransactionClient,
  projectId: string,
  occurredAt: Date,
  dateLabel: string
) {
  const assignment = await tx.projectAffiliateAssignment.findFirst({
    where: {
      projectId,
      assignmentKind: "external_affiliate",
      AND: [
        { effectiveFrom: { lte: occurredAt } },
        { OR: [{ endedAt: null }, { endedAt: { gt: occurredAt } }] }
      ]
    },
    select: {
      id: true,
      businessPartyId: true,
      businessPartyVersionId: true,
      affiliateNameSnapshot: true,
      affiliateCreditCodeSnapshot: true
    },
    orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }]
  });
  if (!assignment) {
    const activeAssignment = await tx.projectAffiliateAssignment.findFirst({
      where: {
        projectId,
        assignmentKind: "external_affiliate",
        endedAt: null
      },
      select: {
        effectiveFrom: true
      },
      orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }]
    });
    if (activeAssignment) {
      throw new BadRequestException(
        `该${dateLabel}早于项目施工企业当前生效日（${dateOnly(activeAssignment.effectiveFrom)}），请先在「项目设置」中将施工企业生效日向前调整至不晚于该日期`
      );
    }
    throw new BadRequestException(
      `项目尚未绑定施工企业档案，请先在「项目设置」中完成绑定后再登记${dateLabel}`
    );
  }
  return {
    assignmentId: assignment.id,
    businessPartyId: assignment.businessPartyId,
    businessPartyVersionId: assignment.businessPartyVersionId,
    name: assignment.affiliateNameSnapshot,
    unifiedSocialCreditCode: assignment.affiliateCreditCodeSnapshot
  };
}

function extractSnapshotText(
  snapshot: Prisma.JsonValue | null | undefined,
  keys: readonly string[]
): string | null {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return null;
  const record = snapshot as Record<string, unknown>;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function stripNamedSubjectPrefix(subjectId: string | null, prefix: string): string | null {
  if (!subjectId) return null;
  const fullPrefix = `${prefix}:`;
  if (subjectId.startsWith(fullPrefix)) {
    const stripped = subjectId.slice(fullPrefix.length).trim();
    return stripped || null;
  }
  return subjectId.trim() || null;
}

export async function recordProjectOwnerSettlement(
  deps: OwnerSettlementPaymentDeps,
  projectId: string,
  actorUserId: string,
  input: RecordProjectOwnerSettlementDto
) {
  const ownerName = requiredTrimmed(input.ownerName, "请填写业主名称");
  const ownerSubjectId = stableNamedSubjectId("owner", ownerName);
  const voucherFileId = requiredTrimmed(input.voucherFileId, "请上传业主结算凭证");
  const idempotencyKey = requiredTrimmed(input.idempotencyKey, "请提供业主结算登记编号");
  const periodLabel = optionalTrimmed(input.periodLabel) ?? null;
  const remark = optionalTrimmed(input.remark) ?? null;
  if (periodLabel && periodLabel.length > 100) {
    throw new BadRequestException("期次说明最多 100 字");
  }
  if (remark && remark.length > 500) {
    throw new BadRequestException("备注最多 500 字");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.settledAt)) {
    throw new BadRequestException("请选择有效的业主结算日期");
  }
  let settledAt: Date;
  try {
    requiredPastChinaDate(input.settledAt, "业主结算日期");
    settledAt = new Date(`${input.settledAt}T00:00:00.000Z`);
  } catch {
    throw new BadRequestException("请选择实际发生且不晚于今天的业主结算日期");
  }

  const hasPasswordInput = input.confirmationPassword !== undefined;
  const confirmationPassword = hasPasswordInput
    ? requiredTrimmed(input.confirmationPassword, "请输入当前登录密码")
    : undefined;
  if (confirmationPassword !== undefined && !deps.auth) {
    throw new Error("缺少身份认证服务，无法核验业主结算登录密码");
  }

  let skipPasswordForReplay = false;
  if (
    confirmationPassword !== undefined &&
    typeof (deps.prisma as unknown as { projectOwnerSettlementEntry?: { findUnique?: unknown } })
      ?.projectOwnerSettlementEntry?.findUnique === "function"
  ) {
    const existingPre = await deps.prisma.projectOwnerSettlementEntry.findUnique({
      where: { idempotencyKey }
    });
    if (existingPre) {
      if (
        existingPre.projectId !== projectId ||
        existingPre.recordedByUserId !== actorUserId ||
        existingPre.ownerSubjectId !== ownerSubjectId ||
        existingPre.voucherFileId !== voucherFileId ||
        existingPre.settledAt.getTime() !== settledAt.getTime() ||
        !existingPre.amountYuan.equals(input.amountYuan) ||
        (existingPre.periodLabel ?? null) !== periodLabel ||
        (existingPre.remark ?? null) !== remark
      ) {
        throw new ConflictException("业主结算登记编号已用于其他资料");
      }
      skipPasswordForReplay = true;
    }
  }

  const assertPasswordInTx =
    confirmationPassword !== undefined && !skipPasswordForReplay
      ? typeof (deps.auth as unknown as { preparePasswordConfirmation?: unknown })
          .preparePasswordConfirmation === "function" &&
        typeof (deps.auth as unknown as { assertConfirmedPasswordInTransaction?: unknown })
          .assertConfirmedPasswordInTransaction === "function"
        ? await prepareDeferredOutOfTxPasswordCheck(deps.auth!, actorUserId, confirmationPassword)
        : (await deps.auth!.confirmPassword(actorUserId, confirmationPassword), async () => undefined)
      : null;

  return deps.prisma.$transaction(async (tx) => {
    await lockMasterDataRow(tx, "Project", projectId);
    const scopes = await new ProjectVisibilityService(deps.prisma)
      .effectiveRoleScopesInTransaction(tx, actorUserId, projectId);
    const activeRoles = resolveEffectiveRoleKeys(scopes.globalRoleKeys, scopes.projectRoleKeys);
    if (!canPerform("project.owner_settlement.record", activeRoles)) {
      throw new ForbiddenException("当前岗位无权登记业主结算");
    }

    const project = await tx.project.findFirst({
      where: { id: projectId, isActive: true },
      select: {
        operatingLedgerEffectiveDate: true,
        contractingMode: true,
        generalContractorCompanyEntityId: true
      }
    });
    if (!project) throw new NotFoundException("项目不存在或已停用，请刷新后重试");

    const existing = await tx.projectOwnerSettlementEntry.findUnique({ where: { idempotencyKey } });
    if (existing) {
      if (
        existing.projectId !== projectId ||
        existing.recordedByUserId !== actorUserId ||
        existing.ownerSubjectId !== ownerSubjectId ||
        existing.voucherFileId !== voucherFileId ||
        existing.settledAt.getTime() !== settledAt.getTime() ||
        !existing.amountYuan.equals(input.amountYuan) ||
        (existing.periodLabel ?? null) !== periodLabel ||
        (existing.remark ?? null) !== remark
      ) {
        throw new ConflictException("业主结算登记编号已用于其他资料");
      }
      return {
        id: existing.id,
        amountYuan: existing.amountYuan.toFixed(4),
        periodLabel: existing.periodLabel ?? null,
        remark: existing.remark ?? null,
        settledAt: dateOnly(existing.settledAt),
        ownerName: existing.ownerName,
        isHistorical: project.operatingLedgerEffectiveDate
          ? dateOnly(existing.settledAt) < dateOnly(project.operatingLedgerEffectiveDate)
          : false
      };
    }

    if (assertPasswordInTx) {
      await assertPasswordInTx(tx);
    }

    if (!project.operatingLedgerEffectiveDate) {
      throw new BadRequestException("项目尚未启用经营账，请先在项目经营配置中启用经营账");
    }

    const isSelfOperated = project.contractingMode === "self_operated";
    let affiliateAssignmentId: string;
    let affiliateBusinessPartyVersionId: string;
    let ownerSettlementCounterpartyId: string;
    if (isSelfOperated) {
      if (!project.generalContractorCompanyEntityId) {
        throw new BadRequestException("项目缺少自营总包公司配置，请先在项目设置中完成绑定");
      }
      const anchor = await tx.projectAffiliateAssignment.findFirst({
        where: {
          projectId,
          endedAt: null,
          assignmentKind: "self_operated_anchor"
        },
        orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }],
        select: {
          id: true,
          businessPartyId: true,
          businessPartyVersionId: true
        }
      });
      if (!anchor) {
        throw new BadRequestException("项目缺少有效自营总包锚点，请联系管理员核对项目设置");
      }
      affiliateAssignmentId = anchor.id;
      affiliateBusinessPartyVersionId = anchor.businessPartyVersionId;
      ownerSettlementCounterpartyId = project.generalContractorCompanyEntityId;
    } else {
      const affiliate = await resolveProjectAffiliateForDate(
        tx,
        projectId,
        settledAt,
        "业主结算日期"
      );
      affiliateAssignmentId = affiliate.assignmentId;
      affiliateBusinessPartyVersionId = affiliate.businessPartyVersionId;
      ownerSettlementCounterpartyId = affiliate.businessPartyId;
    }
    const [voucher] = await tx.$queryRaw<
      Array<{
        uploadedByUserId: string | null;
        storageStatus: string;
        contentSha256: string | null;
      }>
    >`
      SELECT "uploadedByUserId", "storageStatus", "contentSha256" FROM "FileObject"
      WHERE id = ${voucherFileId} FOR SHARE
    `;
    if (
      !voucher ||
      voucher.uploadedByUserId !== actorUserId ||
      voucher.storageStatus !== "active" ||
      !voucher.contentSha256 ||
      voucher.contentSha256.length !== 64
    ) {
      throw new BadRequestException("请使用本人上传并已完成校验的业主结算凭证");
    }

    const cumulative = await readOwnerSettlementCumulative(
      tx,
      projectId,
      ownerSubjectId,
      ownerSettlementCounterpartyId
    );
    const { amountYuan } = resolveOwnerSettlementAdjustment(cumulative, input.amountYuan);
    const isHistorical = dateOnly(settledAt) < dateOnly(project.operatingLedgerEffectiveDate);

    const entry = await tx.projectOwnerSettlementEntry.create({
      data: {
        projectId,
        ownerName,
        ownerSubjectId,
        settledAt,
        amountYuan,
        affiliateAssignmentId,
        affiliateBusinessPartyVersionId,
        voucherFileId,
        voucherSha256: voucher.contentSha256,
        recordedByUserId: actorUserId,
        idempotencyKey,
        periodLabel,
        remark
      }
    });

    const booked = await deps.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
      tx,
      {
        projectId,
        sourceType: PROJECT_OWNER_SETTLEMENT_ENTRY_SOURCE_TYPE,
        sourceBusinessId: entry.id
      },
      actorUserId
    );
    if (!booked) throw new ConflictException("项目经营账尚未启用，请刷新后重试");

    await deps.audit.record(tx, {
      actorUserId,
      action: "project.owner_settlement.record",
      businessType: PROJECT_OWNER_SETTLEMENT_ENTRY_SOURCE_TYPE,
      businessId: entry.id,
      metadata: {
        projectId,
        ownerName,
        ownerSubjectId,
        settledAt: dateOnly(settledAt),
        amountYuan,
        periodLabel,
        remark,
        voucherFileId,
        isHistorical,
        passwordVerified: confirmationPassword !== undefined
      }
    });

    return {
      id: entry.id,
      amountYuan,
      periodLabel: entry.periodLabel ?? null,
      remark: entry.remark ?? null,
      settledAt: dateOnly(entry.settledAt),
      ownerName: entry.ownerName,
      isHistorical
    };
  });
}

export async function recordProjectOwnerPayment(
  deps: OwnerSettlementPaymentDeps,
  projectId: string,
  actorUserId: string,
  input: RecordProjectOwnerPaymentDto,
  now: Date = new Date()
) {
  const ownerName = requiredTrimmed(input.ownerName, "请填写业主名称");
  const voucherFileId = requiredTrimmed(input.voucherFileId, "请上传业主付款到账凭证");
  const idempotencyKey = requiredTrimmed(input.idempotencyKey, "请提供业主付款登记编号");
  const confirmationPassword = requiredTrimmed(input.confirmationPassword, "请输入当前登录密码");
  const periodLabel = optionalTrimmed(input.periodLabel) ?? null;
  const remark = optionalTrimmed(input.remark) ?? null;
  if (periodLabel && periodLabel.length > 100) {
    throw new BadRequestException("期次说明最多 100 字");
  }
  if (remark && remark.length > 500) {
    throw new BadRequestException("备注最多 500 字");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.paidAt)) {
    throw new BadRequestException("请选择有效的业主付款日期");
  }
  let paidAt: Date;
  try {
    requiredPastChinaDate(input.paidAt, "业主付款日期");
    paidAt = new Date(`${input.paidAt}T00:00:00.000Z`);
  } catch {
    throw new BadRequestException("请选择实际发生且不晚于今天的业主付款日期");
  }

  const amountCents = parsePositivePaymentAmountCents(input.amountYuan);
  const requestedEvidenceReference = optionalTrimmed(input.evidenceReference);
  const requestedOpeningTreatment = normalizeUpwardRemittanceOpeningTreatment(
    input.fundOpeningTreatment
  );
  if (!deps.auth) {
    throw new Error("缺少身份认证服务，无法核验业主付款登录密码");
  }

  const buildRequestFingerprint = (
    factType: "owner_payment_to_affiliate" | "owner_payment_to_company"
  ) =>
    upstreamFundRequestFingerprint({
      factType,
      basisType: "written",
      entryKind: "original",
      effectDirection: "increase",
      occurredAt: paidAt.toISOString(),
      amountCents: amountCents.toString(),
      counterpartyName: ownerName,
      evidenceFileId: voucherFileId,
      description: remark ?? undefined,
      ...(periodLabel ? { periodLabel } : {}),
      ...(requestedEvidenceReference ? { evidenceReference: requestedEvidenceReference } : {}),
      ...(requestedOpeningTreatment ? { fundOpeningTreatment: requestedOpeningTreatment } : {}),
      confirmedReceipt: true
    });

  let skipPasswordForReplay = false;
  if (
    typeof (deps.prisma as unknown as { projectUpstreamFundFact?: { findUnique?: unknown } })
      ?.projectUpstreamFundFact?.findUnique === "function"
  ) {
    const existingPre = await deps.prisma.projectUpstreamFundFact.findUnique({
      where: { idempotencyKey }
    });
    if (existingPre) {
      const preFactType =
        existingPre.factType === "owner_payment_to_company"
          ? "owner_payment_to_company"
          : "owner_payment_to_affiliate";
      if (
        existingPre.projectId !== projectId ||
        existingPre.recordedByUserId !== actorUserId ||
        existingPre.requestFingerprint !== buildRequestFingerprint(preFactType)
      ) {
        throw new ConflictException("业主付款登记编号已用于其他资料");
      }
      skipPasswordForReplay = true;
    }
  }

  const assertPasswordInTx = !skipPasswordForReplay
    ? typeof (deps.auth as unknown as { preparePasswordConfirmation?: unknown })
        .preparePasswordConfirmation === "function" &&
      typeof (deps.auth as unknown as { assertConfirmedPasswordInTransaction?: unknown })
        .assertConfirmedPasswordInTransaction === "function"
      ? await prepareDeferredOutOfTxPasswordCheck(deps.auth, actorUserId, confirmationPassword)
      : (await deps.auth.confirmPassword(actorUserId, confirmationPassword), async () => undefined)
    : null;

  let lastResolvedFactType: "owner_payment_to_affiliate" | "owner_payment_to_company" =
    "owner_payment_to_affiliate";
  try {
    return await deps.prisma.$transaction(async (tx) => {
      await lockMasterDataRow(tx, "Project", projectId);
      const scopes = await new ProjectVisibilityService(deps.prisma)
        .effectiveRoleScopesInTransaction(tx, actorUserId, projectId);
      const activeRoles = resolveEffectiveRoleKeys(scopes.globalRoleKeys, scopes.projectRoleKeys);

      const project = await tx.project.findFirst({
        where: { id: projectId, isActive: true },
        select: {
          id: true,
          operatingLedgerEffectiveDate: true,
          contractingMode: true,
          generalContractorCompanyEntityId: true
        }
      });
      if (!project) {
        throw new NotFoundException("项目不存在或已停用，请刷新后重试");
      }
      const isSelfOperated = project.contractingMode === "self_operated";
      const factType = isSelfOperated
        ? "owner_payment_to_company"
        : "owner_payment_to_affiliate";
      lastResolvedFactType = factType;
      const requestFingerprint = buildRequestFingerprint(factType);

      let recordedByRoleKey: RoleKey | null;
      if (isSelfOperated) {
        if (!canPerform("project.upstream_fund_fact.record", activeRoles)) {
          throw new ForbiddenException("当前岗位无权登记业主付款");
        }
        assertUpwardRemittanceActorCanRecord(activeRoles, {
          entryKind: "original",
          openingTreatment: requestedOpeningTreatment,
          factType: "owner_payment_to_company"
        });
        recordedByRoleKey = activeRoles.includes("finance_director")
          ? "finance_director"
          : "finance_staff";
      } else {
        recordedByRoleKey = canPerform("project.upstream_fund_fact.record", activeRoles)
          ? pickRecordedByRoleKey(activeRoles)
          : null;
        if (!recordedByRoleKey) {
          throw new ForbiddenException("当前岗位无权登记业主付款");
        }
      }

      const existing = await tx.projectUpstreamFundFact.findUnique({
        where: { idempotencyKey }
      });
      if (existing) {
        if (
          existing.projectId !== projectId ||
          existing.recordedByUserId !== actorUserId ||
          existing.requestFingerprint !== requestFingerprint
        ) {
          throw new ConflictException("业主付款登记编号已用于其他资料");
        }
        return {
          id: existing.id,
          ownerName: existing.counterpartyName,
          paidAt: dateOnly(existing.occurredAt),
          amountYuan: formatCentsToYuan4(existing.amountCents),
          periodLabel: existing.periodLabel ?? null,
          remark: existing.description ?? null,
          voucherFileId: existing.evidenceFileId!,
          status: "confirmed" as const,
          isHistorical: project.operatingLedgerEffectiveDate
            ? dateOnly(existing.occurredAt) < dateOnly(project.operatingLedgerEffectiveDate)
            : false,
          recordedAt: existing.createdAt.toISOString()
        };
      }

      if (assertPasswordInTx) {
        await assertPasswordInTx(tx);
      }

      if (!project.operatingLedgerEffectiveDate) {
        throw new BadRequestException("项目尚未启用经营账，请先在项目经营配置中启用经营账");
      }

      const evidence = await tx.fileObject.findUnique({
        where: { id: voucherFileId },
        select: {
          id: true,
          uploadedByUserId: true,
          storageStatus: true,
          contentSha256: true
        }
      });
      if (!evidence) {
        throw new NotFoundException("业主付款到账凭证不存在，请重新上传");
      }
      if (evidence.uploadedByUserId !== actorUserId) {
        throw new BadRequestException("只能使用本人上传的业主付款到账凭证");
      }
      if (
        evidence.storageStatus !== "active" ||
        typeof evidence.contentSha256 !== "string" ||
        evidence.contentSha256.length !== 64
      ) {
        throw new BadRequestException("业主付款到账凭证尚未完成有效性校验");
      }

      let affiliateAssignmentId: string;
      let affiliateBusinessPartyVersionId: string;
      let affiliateNameSnapshot: string;
      let companyEntityId: string | null = null;
      let fundLinkage: {
        evidenceReference: string | null;
        fundOpeningTreatment: FundReceiptOpeningTreatment | null;
        fundAnchorAsOfDate: string | null;
        fundAccountId: string | null;
        fundRegistrationId: string | null;
        fundSourceBatchId: string | null;
        fundBalanceSkippedReason: string | null;
      } = {
        evidenceReference: null,
        fundOpeningTreatment: null,
        fundAnchorAsOfDate: null,
        fundAccountId: null,
        fundRegistrationId: null,
        fundSourceBatchId: null,
        fundBalanceSkippedReason: null
      };

      if (isSelfOperated) {
        if (!project.generalContractorCompanyEntityId) {
          throw new BadRequestException("项目缺少自营总包公司配置，请先在项目设置中完成绑定");
        }
        const anchor = await tx.projectAffiliateAssignment.findFirst({
          where: {
            projectId,
            endedAt: null,
            assignmentKind: "self_operated_anchor"
          },
          orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }],
          select: {
            id: true,
            businessPartyVersionId: true,
            affiliateNameSnapshot: true
          }
        });
        if (!anchor) {
          throw new BadRequestException("项目缺少有效自营总包锚点，请联系管理员核对项目设置");
        }
        if (typeof tx.projectParticipatingCompany?.findFirst === "function") {
          const participant = await tx.projectParticipatingCompany.findFirst({
            where: {
              projectId,
              companyEntityId: project.generalContractorCompanyEntityId,
              effectiveFrom: { lte: paidAt },
              OR: [{ endedAt: null }, { endedAt: { gt: paidAt } }]
            },
            select: { companyEntityId: true }
          });
          if (!participant) {
            throw new BadRequestException("自营总包公司在业主付款日期未参与当前项目");
          }
        }
        affiliateAssignmentId = anchor.id;
        affiliateBusinessPartyVersionId = anchor.businessPartyVersionId;
        affiliateNameSnapshot = anchor.affiliateNameSnapshot;
        companyEntityId = project.generalContractorCompanyEntityId;

        const lockedAccounts = await lockCompanyFundAccountsInOrder(tx, [
          project.generalContractorCompanyEntityId
        ]);
        const accountState = lockedAccounts.get(project.generalContractorCompanyEntityId)!;
        const resolvedTreatment = resolveUpwardRemittanceOpeningTreatment({
          occurredAt: paidAt,
          asOfDate: accountState.currentReg.asOfDate,
          currentBalanceKnown: accountState.currentReg.balanceYuan !== null,
          pendingReview: accountState.pendingReview,
          requestedTreatment: requestedOpeningTreatment,
          requireExplicitSameDateChoice: true,
          factType: "owner_payment_to_company"
        });
        assertUpwardRemittanceActorCanRecord(activeRoles, {
          entryKind: "original",
          openingTreatment: resolvedTreatment,
          factType: "owner_payment_to_company"
        });
        const resolvedEvidenceReference =
          requestedEvidenceReference ??
          remark ??
          periodLabel ??
          `业主直接付款 · ${ownerName} · ${input.paidAt}`;
        if (resolvedTreatment === "post_opening_add") {
          const credited = await creditAccountForUpwardRemittance({
            tx,
            accountState,
            projectId,
            affiliateName: anchor.affiliateNameSnapshot,
            sourceCounterpartyName: ownerName,
            factType: "owner_payment_to_company",
            amountCents,
            evidenceReference: resolvedEvidenceReference,
            reason:
              remark ?? `业主直付我方收款（${ownerName} · ${resolvedEvidenceReference}）`,
            actorUserId,
            idempotencyKey,
            now
          });
          fundLinkage = {
            evidenceReference: resolvedEvidenceReference,
            fundOpeningTreatment: "post_opening_add",
            fundAnchorAsOfDate: credited.fundAnchorAsOfDate,
            fundAccountId: credited.fundAccountId,
            fundRegistrationId: credited.fundRegistrationId,
            fundSourceBatchId: credited.fundSourceBatchId,
            fundBalanceSkippedReason: null
          };
        } else {
          fundLinkage = {
            evidenceReference: resolvedEvidenceReference,
            fundOpeningTreatment: "included_in_opening",
            fundAnchorAsOfDate: accountState.currentReg.asOfDate,
            fundAccountId: accountState.accountId,
            fundRegistrationId: null,
            fundSourceBatchId: null,
            fundBalanceSkippedReason: null
          };
        }
      } else {
        const affiliate = await resolveProjectAffiliateForDate(
          tx,
          projectId,
          paidAt,
          "业主付款日期"
        );
        affiliateAssignmentId = affiliate.assignmentId;
        affiliateBusinessPartyVersionId = affiliate.businessPartyVersionId;
        affiliateNameSnapshot = affiliate.name;
      }

      const signature = await snapshotApprovalSignature(tx, actorUserId, {
        required: isSelfOperated
      });
      const hasSignature = Boolean(
        signature.versionId && signature.fileId && signature.sha256
      );
      const created = await tx.projectUpstreamFundFact.create({
        data: {
          projectId,
          factType,
          entryKind: "original",
          adjustsFactId: null,
          effectDirection: "increase",
          occurredAt: paidAt,
          amountCents,
          counterpartyName: ownerName,
          basisType: "written",
          deductionCategory: null,
          upstreamSettlementId: null,
          companyEntityId,
          affiliateCompanyContractId: null,
          affiliateSettlementFactId: null,
          invoiceRecordId: null,
          affiliateAssignmentId,
          affiliateBusinessPartyVersionId,
          affiliateNameSnapshot,
          periodLabel,
          description: remark,
          evidenceFileId: voucherFileId,
          ...(isSelfOperated
            ? {
                evidenceReference: fundLinkage.evidenceReference,
                fundOpeningTreatment: fundLinkage.fundOpeningTreatment,
                fundAnchorAsOfDate: fundLinkage.fundAnchorAsOfDate,
                fundAccountId: fundLinkage.fundAccountId,
                fundRegistrationId: fundLinkage.fundRegistrationId,
                fundSourceBatchId: fundLinkage.fundSourceBatchId,
                fundBalanceSkippedReason: fundLinkage.fundBalanceSkippedReason
              }
            : {}),
          documentVersion: 1,
          fileContentSha256Snapshot: evidence.contentSha256,
          idempotencyKey,
          requestFingerprint,
          recordedByUserId: actorUserId,
          recordedByRoleKey,
          status: "confirmed",
          confirmedByUserId: actorUserId,
          confirmedAt: now,
          confirmationActionId: idempotencyKey,
          confirmationSignatureVersionId: hasSignature ? signature.versionId : null,
          confirmationSignatureFileId: hasSignature ? signature.fileId : null,
          confirmationSignatureSha256: hasSignature ? signature.sha256 : null
        }
      });

      if (deps.upstreamFundBusinessEntry) {
        await deps.upstreamFundBusinessEntry.freeze(tx, actorUserId, created);
      }

      if (isSelfOperated) {
        await enforceUpwardRemittanceConstraintsImmediate(tx);
      }

      const booked = await deps.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
        tx,
        {
          projectId,
          sourceType: PROJECT_UPSTREAM_FUND_SOURCE_TYPE,
          sourceBusinessId: created.id
        },
        actorUserId
      );
      if (!booked) {
        throw new ConflictException("项目经营账尚未启用，请刷新后重试");
      }
      if (isSelfOperated) {
        await bumpProjectLedgerWatermarks(tx, [projectId]);
      }

      const isHistorical = dateOnly(paidAt) < dateOnly(project.operatingLedgerEffectiveDate);
      await deps.audit.record(tx, {
        actorUserId,
        action: "project.upstream_fund_fact.record",
        businessType: factType,
        businessId: created.id,
        metadata: {
          projectId,
          factType,
          entryKind: "original",
          effectDirection: "increase",
          ownerName,
          paidAt: dateOnly(paidAt),
          amountCents: moneyCentsToApi(amountCents),
          amountYuan: formatCentsToYuan4(amountCents),
          periodLabel,
          remark,
          voucherFileId,
          fileContentSha256Snapshot: evidence.contentSha256,
          ...(isSelfOperated
            ? {
                companyEntityId,
                fundOpeningTreatment: fundLinkage.fundOpeningTreatment,
                fundRegistrationId: fundLinkage.fundRegistrationId
              }
            : {}),
          confirmationActionId: idempotencyKey,
          ...(hasSignature ? { confirmationSignatureVersionId: signature.versionId } : {}),
          isHistorical,
          passwordVerified: true,
          status: "confirmed"
        }
      });

      return {
        id: created.id,
        ownerName: created.counterpartyName,
        paidAt: dateOnly(created.occurredAt),
        amountYuan: formatCentsToYuan4(created.amountCents),
        periodLabel: created.periodLabel ?? null,
        remark: created.description ?? null,
        voucherFileId: created.evidenceFileId!,
        status: "confirmed" as const,
        isHistorical,
        recordedAt: created.createdAt.toISOString()
      };
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      const existing = await deps.prisma.projectUpstreamFundFact.findUnique({
        where: { idempotencyKey }
      });
      if (
        existing &&
        existing.projectId === projectId &&
        existing.recordedByUserId === actorUserId &&
        existing.requestFingerprint ===
          buildRequestFingerprint(
            existing.factType === "owner_payment_to_company"
              ? "owner_payment_to_company"
              : lastResolvedFactType
          )
      ) {
        const project = await deps.prisma.project.findFirst({
          where: { id: projectId },
          select: { operatingLedgerEffectiveDate: true }
        });
        return {
          id: existing.id,
          ownerName: existing.counterpartyName,
          paidAt: dateOnly(existing.occurredAt),
          amountYuan: formatCentsToYuan4(existing.amountCents),
          periodLabel: existing.periodLabel ?? null,
          remark: existing.description ?? null,
          voucherFileId: existing.evidenceFileId!,
          status: "confirmed" as const,
          isHistorical: project?.operatingLedgerEffectiveDate
            ? dateOnly(existing.occurredAt) < dateOnly(project.operatingLedgerEffectiveDate)
            : false,
          recordedAt: existing.createdAt.toISOString()
        };
      }
      throw new ConflictException("业主付款登记编号已用于其他资料");
    }
    throw error;
  }
}

export async function getOwnerSettlementPaymentOverview(
  deps: Pick<ProjectDependencies, "prisma">,
  projectId: string,
  actorUserId: string
): Promise<OwnerSettlementPaymentOverview> {
  return deps.prisma.$transaction(async (tx) => {
    const project = await tx.project.findFirst({
      where: { id: projectId, isActive: true },
      select: {
        id: true,
        name: true,
        operatingLedgerEffectiveDate: true,
        contractingMode: true
      }
    });
    if (!project) {
      throw new NotFoundException("项目不存在或已停用，请刷新后重试");
    }

    const scopes = await new ProjectVisibilityService(deps.prisma)
      .effectiveRoleScopesInTransaction(tx, actorUserId, projectId);
    const activeRoles = resolveEffectiveRoleKeys(scopes.globalRoleKeys, scopes.projectRoleKeys);

    const [
      ownerContracts,
      settlementEntries,
      upstreamSettlements,
      paymentFacts,
      extraOperatingOwnerFacts,
      impactRows
    ] = await Promise.all([
      tx.projectOwnerContract.findMany({
        where: {
          projectId,
          status: { in: ["effective", "confirmed", "pending_confirm"] },
          voidedAt: null
        },
        orderBy: [{ signedAt: "desc" }, { createdAt: "desc" }],
        select: { ownerName: true, status: true },
        take: 10
      }),
      tx.projectOwnerSettlementEntry.findMany({
        where: { projectId },
        orderBy: [{ settledAt: "desc" }, { recordedAt: "desc" }]
      }),
      tx.projectUpstreamSettlement.findMany({
        where: { projectId, status: "confirmed", voidedAt: null },
        orderBy: [{ settledAt: "desc" }, { createdAt: "desc" }]
      }),
      tx.projectUpstreamFundFact.findMany({
        where: {
          projectId,
          factType: { in: ["owner_payment_to_affiliate", "owner_payment_to_company"] },
          status: { in: ["confirmed", "pending_confirm"] }
        },
        orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }]
      }),
      tx.operatingFact.findMany({
        where: {
          projectId,
          status: "confirmed",
          evidenceLevel: { in: ["A", "B"] },
          OR: [
            {
              factKind: "owner_settlement",
              sourceType: {
                notIn: [PROJECT_OWNER_SETTLEMENT_ENTRY_SOURCE_TYPE, "project_upstream_settlement"]
              }
            },
            {
              factKind: "owner_payment",
              sourceType: { not: PROJECT_UPSTREAM_FUND_SOURCE_TYPE }
            }
          ]
        },
        orderBy: [{ occurredAt: "desc" }, { confirmedAt: "desc" }],
        select: {
          id: true,
          factKind: true,
          sourceType: true,
          occurredAt: true,
          confirmedAt: true,
          recordedByUserId: true,
          numericProtocolVersion: true,
          amountCents: true,
          amountYuan: true,
          direction: true,
          isBeforeOperatingLedgerEffectiveDate: true,
          debtorSubjectId: true,
          actualPayerSubjectId: true,
          sourceSnapshot: true
        }
      }),
      tx.$queryRaw<OperatingControlImpactRow[]>`
        SELECT
          f."id" AS "factId",
          f."projectId" AS "projectId",
          f."sourceBusinessId" AS "sourceBusinessId",
          f."occurredAt" AS "occurredAt",
          f."factKind" AS "factKind",
          f."sourceType" AS "sourceType",
          f."entryKind" AS "entryKind",
          f."direction" AS "factDirection",
          f."numericProtocolVersion" AS "factNumericProtocolVersion",
          f."amountCents" AS "factAmountCents",
          f."amountYuan"::text AS "factAmountYuan",
          f."sourceSnapshot" AS "sourceSnapshot",
          i."impactKind" AS "impactKind",
          i."direction" AS "direction",
          i."numericProtocolVersion" AS "numericProtocolVersion",
          i."amountCents" AS "amountCents",
          i."amountYuan"::text AS "amountYuan",
          f."sourceSnapshot" ->> 'contractKind' AS "contractKind",
          f."sourceSnapshot" ->> 'relationship' AS "relationship",
          i."impactSnapshot" ->> 'projectConsolidation' AS "projectConsolidation",
          f."sourceSnapshot" ->> 'fundOpeningTreatment' AS "fundOpeningTreatment"
        FROM "OperatingFact" f
        JOIN "OperatingImpactEntry" i
          ON i."factId" = f."id"
         AND i."projectId" = f."projectId"
        WHERE f."projectId" = ${projectId}
          AND f."status" = 'confirmed'
          AND f."evidenceLevel" IN ('A', 'B')
          AND (
            f."factKind" IN (
              'owner_settlement',
              'owner_payment',
              'downstream_settlement',
              'downstream_payment',
              'expense'
            )
            OR f."sourceType" IN (
              'spot_procurement_refund',
              'temporary_contract_advance_event'
            )
          )
      `
    ]);

    const fileIds = new Set<string>();
    const userIds = new Set<string>();

    for (const row of settlementEntries) {
      fileIds.add(row.voucherFileId);
      userIds.add(row.recordedByUserId);
    }
    for (const row of upstreamSettlements) {
      fileIds.add(row.voucherFileId);
      userIds.add(row.recordedByUserId);
    }
    for (const row of paymentFacts) {
      if (row.evidenceFileId) fileIds.add(row.evidenceFileId);
      userIds.add(row.recordedByUserId);
    }
    for (const row of extraOperatingOwnerFacts) {
      userIds.add(row.recordedByUserId);
    }

    const [files, users] = await Promise.all([
      fileIds.size > 0
        ? tx.fileObject.findMany({
            where: { id: { in: Array.from(fileIds) } },
            select: { id: true, originalName: true }
          })
        : Promise.resolve([]),
      userIds.size > 0
        ? tx.user.findMany({
            where: { id: { in: Array.from(userIds) } },
            select: { id: true, name: true }
          })
        : Promise.resolve([])
    ]);

    const fileNameById = new Map(files.map((item) => [item.id, item.originalName]));
    const userNameById = new Map(users.map((item) => [item.id, item.name]));
    const effectiveDateText = project.operatingLedgerEffectiveDate
      ? dateOnly(project.operatingLedgerEffectiveDate)
      : null;

    const settlements: OwnerSettlementLedgerItem[] = [
      ...settlementEntries.map((row) => {
        const settledAtText = dateOnly(row.settledAt);
        return {
          id: row.id,
          periodLabel: row.periodLabel ?? null,
          ownerName: row.ownerName,
          settledAt: settledAtText,
          amountYuan: row.amountYuan.toFixed(4),
          remark: row.remark ?? null,
          voucherFileId: row.voucherFileId,
          voucherFileName: fileNameById.get(row.voucherFileId) ?? null,
          recordedByUserId: row.recordedByUserId,
          recordedByName: userNameById.get(row.recordedByUserId) ?? "未知用户",
          recordedAt: row.recordedAt.toISOString(),
          isHistorical: effectiveDateText !== null && settledAtText < effectiveDateText,
          sourceType: PROJECT_OWNER_SETTLEMENT_ENTRY_SOURCE_TYPE
        };
      }),
      ...upstreamSettlements.map((row) => {
        const settledAtText = dateOnly(row.settledAt);
        return {
          id: row.id,
          periodLabel: row.periodLabel,
          ownerName: row.approvingPartyName,
          settledAt: settledAtText,
          amountYuan: formatCentsToYuan4(row.approvedAmountCents),
          remark: row.description ?? null,
          voucherFileId: row.voucherFileId,
          voucherFileName: fileNameById.get(row.voucherFileId) ?? null,
          recordedByUserId: row.recordedByUserId,
          recordedByName: userNameById.get(row.recordedByUserId) ?? "未知用户",
          recordedAt: row.createdAt.toISOString(),
          isHistorical: effectiveDateText !== null && settledAtText < effectiveDateText,
          sourceType: "project_upstream_settlement"
        };
      }),
      ...extraOperatingOwnerFacts
        .filter((fact) => fact.factKind === "owner_settlement")
        .map((fact) => {
          const settledAtText = dateOnly(fact.occurredAt);
          const absUnits =
            fact.numericProtocolVersion === 2
              ? parseYuan4Units(fact.amountYuan)
              : (fact.amountCents ?? 0n) * 100n;
          const signedUnits = fact.direction === "outflow" ? -absUnits : absUnits;
          return {
            id: fact.id,
            periodLabel: extractSnapshotText(fact.sourceSnapshot, ["periodLabel", "period", "title"]),
            ownerName:
              extractSnapshotText(fact.sourceSnapshot, ["ownerName", "counterpartyName", "approvingPartyName"]) ??
              stripNamedSubjectPrefix(fact.debtorSubjectId, "owner") ??
              "业主",
            settledAt: settledAtText,
            amountYuan: formatYuan4Units(signedUnits),
            remark: extractSnapshotText(fact.sourceSnapshot, ["remark", "description", "note"]),
            voucherFileId: null,
            voucherFileName: null,
            recordedByUserId: fact.recordedByUserId,
            recordedByName: userNameById.get(fact.recordedByUserId) ?? "未知用户",
            recordedAt: fact.confirmedAt.toISOString(),
            isHistorical: fact.isBeforeOperatingLedgerEffectiveDate,
            sourceType: fact.sourceType
          };
        })
    ].sort((a, b) => {
      if (a.settledAt !== b.settledAt) return b.settledAt.localeCompare(a.settledAt);
      return b.recordedAt.localeCompare(a.recordedAt);
    });

    const payments: OwnerPaymentLedgerItem[] = [
      ...paymentFacts.map((row) => {
        const paidAtText = dateOnly(row.occurredAt);
        const signedCents = row.effectDirection === "decrease" ? -row.amountCents : row.amountCents;
        return {
          id: row.id,
          periodLabel: row.periodLabel ?? null,
          ownerName: row.counterpartyName,
          paidAt: paidAtText,
          amountYuan: formatCentsToYuan4(signedCents),
          remark: row.description ?? null,
          voucherFileId: row.evidenceFileId ?? null,
          voucherFileName: row.evidenceFileId ? (fileNameById.get(row.evidenceFileId) ?? null) : null,
          recordedByUserId: row.recordedByUserId,
          recordedByName: userNameById.get(row.recordedByUserId) ?? "未知用户",
          recordedAt: row.createdAt.toISOString(),
          isHistorical: effectiveDateText !== null && paidAtText < effectiveDateText,
          sourceType: PROJECT_UPSTREAM_FUND_SOURCE_TYPE,
          status: (row.status === "confirmed" ? "confirmed" : "pending_confirm") as
            | "confirmed"
            | "pending_confirm"
        };
      }),
      ...extraOperatingOwnerFacts
        .filter((fact) => fact.factKind === "owner_payment")
        .map((fact) => {
          const paidAtText = dateOnly(fact.occurredAt);
          const absUnits =
            fact.numericProtocolVersion === 2
              ? parseYuan4Units(fact.amountYuan)
              : (fact.amountCents ?? 0n) * 100n;
          const signedUnits = fact.direction === "outflow" ? -absUnits : absUnits;
          return {
            id: fact.id,
            periodLabel: extractSnapshotText(fact.sourceSnapshot, ["periodLabel", "period", "title"]),
            ownerName:
              extractSnapshotText(fact.sourceSnapshot, ["ownerName", "counterpartyName"]) ??
              stripNamedSubjectPrefix(fact.actualPayerSubjectId, "owner") ??
              "业主",
            paidAt: paidAtText,
            amountYuan: formatYuan4Units(signedUnits),
            remark: extractSnapshotText(fact.sourceSnapshot, ["remark", "description", "note"]),
            voucherFileId: null,
            voucherFileName: null,
            recordedByUserId: fact.recordedByUserId,
            recordedByName: userNameById.get(fact.recordedByUserId) ?? "未知用户",
            recordedAt: fact.confirmedAt.toISOString(),
            isHistorical: fact.isBeforeOperatingLedgerEffectiveDate,
            sourceType: fact.sourceType,
            status: "confirmed" as const
          };
        })
    ].sort((a, b) => {
      if (a.paidAt !== b.paidAt) return b.paidAt.localeCompare(a.paidAt);
      return b.recordedAt.localeCompare(a.recordedAt);
    });

    const now = new Date();
    const coveredTakeoverIds = new Set<string>();
    const coveredTakeoverCorrectionIds = new Set<string>();
    const coveredOfflineBackfillIds = new Set<string>();
    const excludedFactIds = new Set<string>();
    for (const row of impactRows) {
      if (row.projectConsolidation === "exclude_internal" && typeof row.factId === "string" && row.factId.trim()) {
        excludedFactIds.add(row.factId.trim());
      }
    }
    const paymentExecutionMetaById = new Map<
      string,
      { amountCents: bigint; paidAt: Date; bucket: DownstreamControlBucket }
    >();
    const expenseExecutionIds = new Set<string>();

    for (const row of impactRows) {
      if (row.sourceBusinessId) {
        const coveredTakeoverId = extractCoveredTakeoverIdFromFact({
          sourceType: row.sourceType,
          sourceBusinessId: row.sourceBusinessId,
          entryKind: row.entryKind ?? "original",
          evidenceLevel: "A",
          sourceSnapshot: row.sourceSnapshot
        });
        if (coveredTakeoverId) coveredTakeoverIds.add(coveredTakeoverId);
        if (
          row.sourceType === "contract_takeover_historical_payment" &&
          row.sourceBusinessId.startsWith(SIMPLE_TAKEOVER_OPENING_PAID_CORRECTION_ID_PREFIX)
        ) {
          const corrId = row.sourceBusinessId
            .slice(SIMPLE_TAKEOVER_OPENING_PAID_CORRECTION_ID_PREFIX.length)
            .trim();
          if (corrId) coveredTakeoverCorrectionIds.add(corrId);
        }
        if (row.sourceType === "offline_paid_backfill") {
          coveredOfflineBackfillIds.add(row.sourceBusinessId);
        }
        const factKey = typeof row.factId === "string" ? row.factId.trim() : "";
        const isExcludedFact =
          row.projectConsolidation === "exclude_internal" ||
          (factKey.length > 0 && excludedFactIds.has(factKey));
        if (
          row.sourceType === "payment_execution" &&
          row.factKind === "downstream_payment" &&
          (row.entryKind ?? "original") === "original" &&
          !paymentExecutionMetaById.has(row.sourceBusinessId)
        ) {
          const bucket = resolveDownstreamBucket(row, isExcludedFact);
          if (bucket) {
            const paidAt =
              row.occurredAt instanceof Date
                ? row.occurredAt
                : typeof row.occurredAt === "string" && row.occurredAt
                  ? new Date(row.occurredAt)
                  : now;
            paymentExecutionMetaById.set(row.sourceBusinessId, {
              amountCents: controlFactAmountCents(row),
              paidAt: Number.isFinite(paidAt.getTime()) ? paidAt : now,
              bucket
            });
          }
        }
        if (row.sourceType === "expense_claim_payment_execution" && !isExcludedFact) {
          expenseExecutionIds.add(row.sourceBusinessId);
        }
      }
    }

    const paymentExecutionIds = Array.from(paymentExecutionMetaById.keys());
    const txDelegates = tx as unknown as {
      paymentExecutionRefund?: Prisma.TransactionClient["paymentExecutionRefund"];
      paymentExecutionCorrection?: Prisma.TransactionClient["paymentExecutionCorrection"];
    };
    const [
      uncoveredAdvanceTakeovers,
      activeOfflineBackfills,
      activeCashReturns,
      paymentExecutionCorrections,
      paymentExecutionRefunds
    ] = await Promise.all([
      loadUncoveredHistoricalAdvanceTakeovers(
        tx,
        [projectId],
        now,
        now,
        coveredTakeoverIds,
        coveredTakeoverCorrectionIds
      ),
      loadActiveOfflinePaidBackfills(tx, [projectId], now, now),
      loadActiveProjectCashReturns(tx, [projectId], now, now),
      paymentExecutionIds.length > 0 &&
      typeof txDelegates.paymentExecutionCorrection?.findMany === "function"
        ? txDelegates.paymentExecutionCorrection.findMany({
            where: {
              paymentExecutionId: { in: paymentExecutionIds },
              status: "confirmed"
            },
            orderBy: [{ confirmedAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
            select: {
              paymentExecutionId: true,
              originalAmountCents: true,
              correctedAmountCents: true,
              amountDeltaCents: true,
              originalPaidAt: true,
              correctedPaidAt: true
            }
          })
        : Promise.resolve([]),
      typeof txDelegates.paymentExecutionRefund?.findMany === "function"
        ? txDelegates.paymentExecutionRefund.findMany({
            where: {
              projectId,
              executionType: {
                in: ["payment_execution", "expense_claim_payment_execution"]
              }
            },
            select: {
              id: true,
              executionType: true,
              paymentExecutionId: true,
              expenseClaimPaymentExecutionId: true,
              amountCents: true
            }
          })
        : Promise.resolve([])
    ]);

    let inBookPaidDeltaUnits = 0n;
    let offBookPaidDeltaUnits = 0n;
    let nonContractPaidDeltaUnits = 0n;
    const addSyntheticDelta = (bucket: DownstreamControlBucket, deltaUnits: bigint) => {
      if (deltaUnits === 0n) return;
      if (bucket === "outside") offBookPaidDeltaUnits += deltaUnits;
      else if (bucket === "non_contract") nonContractPaidDeltaUnits += deltaUnits;
      else inBookPaidDeltaUnits += deltaUnits;
    };

    const syntheticProjectMeta = { id: project.id, code: "", name: project.name };
    const syntheticImpactRows: OperatingControlImpactRow[] = [];
    for (const takeover of uncoveredAdvanceTakeovers) {
      syntheticImpactRows.push(
        ...projectionFactToControlImpactRows(
          uncoveredHistoricalAdvanceProjectionFact(takeover, syntheticProjectMeta)
        )
      );
    }
    for (const backfill of activeOfflineBackfills) {
      if (coveredOfflineBackfillIds.has(backfill.id)) continue;
      if (backfill.businessType === "employee_loan") {
        // 员工借款放款本身属往来暂支而非下游费用实付；仅已转费用冲抵的部分计入非合同实付
        if (backfill.loanOffsetAmountCents > 0n) {
          addSyntheticDelta("non_contract", backfill.loanOffsetAmountCents * 100n);
        }
        continue;
      }
      for (const fact of offlinePaidBackfillProjectionFacts(backfill, syntheticProjectMeta)) {
        syntheticImpactRows.push(...projectionFactToControlImpactRows(fact));
      }
    }

    const correctionsByExecId = new Map<string, typeof paymentExecutionCorrections>();
    for (const corr of paymentExecutionCorrections) {
      const list = correctionsByExecId.get(corr.paymentExecutionId) ?? [];
      list.push(corr);
      correctionsByExecId.set(corr.paymentExecutionId, list);
    }
    for (const [execId, meta] of paymentExecutionMetaById.entries()) {
      const corrs = correctionsByExecId.get(execId);
      if (!corrs?.length) continue;
      const resolved = resolveCorrectionState(
        { amountCents: meta.amountCents, paidAt: meta.paidAt },
        corrs
      );
      const deltaCents = resolved.amountCents - meta.amountCents;
      if (deltaCents !== 0n) {
        addSyntheticDelta(meta.bucket, deltaCents * 100n);
      }
    }

    for (const refund of paymentExecutionRefunds) {
      if (refund.amountCents <= 0n) continue;
      if (refund.executionType === "payment_execution" && refund.paymentExecutionId) {
        const meta = paymentExecutionMetaById.get(refund.paymentExecutionId);
        if (meta) {
          addSyntheticDelta(meta.bucket, -refund.amountCents * 100n);
        }
      } else if (
        refund.executionType === "expense_claim_payment_execution" &&
        refund.expenseClaimPaymentExecutionId &&
        expenseExecutionIds.has(refund.expenseClaimPaymentExecutionId)
      ) {
        addSyntheticDelta("non_contract", -refund.amountCents * 100n);
      }
    }

    for (const cashReturn of activeCashReturns) {
      if (
        !cashReturn.projectId ||
        cashReturn.attributionScope === "company_pool" ||
        cashReturn.openingTreatment === "included_in_opening" ||
        !cashReturn.reduceOriginalCost ||
        cashReturn.netCashReceivedCents <= 0n
      ) {
        continue;
      }
      const bucket: DownstreamControlBucket =
        cashReturn.sourceKind === "inside_contract"
          ? "inside"
          : cashReturn.sourceKind === "outside_contract"
            ? "outside"
            : "non_contract";
      addSyntheticDelta(bucket, -cashReturn.netCashReceivedCents * 100n);
    }

    const summary = summarizeOwnerControlFromOperatingImpacts(
      [...impactRows, ...syntheticImpactRows],
      {
        inBookPaidDeltaUnits,
        offBookPaidDeltaUnits,
        nonContractPaidDeltaUnits
      }
    );
    const defaultOwnerName = resolveDefaultOwnerName({
      ownerContracts,
      latestSettlementOwnerName: settlementEntries[0]?.ownerName ?? settlements[0]?.ownerName ?? null,
      latestPaymentOwnerName: paymentFacts[0]?.counterpartyName ?? payments[0]?.ownerName ?? null
    });

    const canRecordSettlement = canPerform("project.owner_settlement.record", activeRoles);
    const canRecordPayment =
      project.contractingMode === "self_operated"
        ? canPerform("project.upstream_fund_fact.record", activeRoles) &&
          (activeRoles.includes("finance_staff") || activeRoles.includes("finance_director"))
        : canPerform("project.upstream_fund_fact.record", activeRoles);

    return {
      projectId: project.id,
      projectName: project.name,
      operatingLedgerEffectiveDate: effectiveDateText,
      defaultOwnerName,
      summary,
      settlements,
      payments,
      actions: {
        canRecordSettlement,
        canRecordPayment,
        canReverseSettlement: canRecordSettlement
      }
    };
  });
}
