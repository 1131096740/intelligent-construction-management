import { CONTRACT_SIGNED_CHANGE_SOURCE_TYPE } from "../operating-ledger/contract-signed-change-operating-source.adapter";
import { EXPENSE_CLAIM_APPROVAL_SOURCE_TYPE } from "../expense-claim/expense-claim-operating-source.adapter";
import { CONTRACT_WORK_COMPLETION_SOURCE } from "../contract/contract-work-completion-operating-source.adapter";
import { SIGNED_SETTLEMENT_OPERATING_SOURCE_TYPE as SIGNED_SETTLEMENT_SOURCE } from "../settlement/signed-settlement-operating-source.adapter";
import {
  settlementDedupKey,
  settlementEconomicIdentity
} from "../operating-ledger/settlement-source-dedup";
import type {CompanyTransferBalance} from "../company-transfer/company-transfer-summary";
import {
  CONTRACT_RELATIONSHIP_LABELS,
  chinaDateOnly,
  normalizeBusinessAmount, businessAmountFromLegacyCents, businessAmountToLegacyCents, sumBusinessAmounts,
  operatingContractRelationship,
  type ContractRelationship,
  EVIDENCE_LEVELS,
  OPERATING_FACT_KIND_LABELS,
  OPERATING_IMPACT_KINDS,
  OPERATING_IMPACT_KIND_LABELS,
  type EvidenceLevel,
  type OperatingFactKind,
  type OperatingImpactKind
} from "@jiangkong/shared-domain";

const NECESSARY_EXPENSE_RESERVE_SOURCE_TYPE = "project_necessary_expense_reserve_entry" as const;
const PROJECT_FUND_DISPUTE_SOURCE_TYPE = "project_fund_dispute_entry" as const;

const YUAN_PROJECTION_SCALE = 10_000n;
const PROJECTION_YUAN_TEXT = /^(-?)(0|[1-9]\d*)(?:\.(\d{1,4}))?$/u;

// Report totals can exceed the storage range of any single fact or impact.
function formatProjectionYuan(units: bigint): string {
  const magnitude = units < 0n ? -units : units;
  return `${units < 0n ? "-" : ""}${magnitude / YUAN_PROJECTION_SCALE}.${(magnitude % YUAN_PROJECTION_SCALE).toString().padStart(4, "0")}`;
}

function projectionYuanFromCents(cents: string | bigint | null): string | null {
  return cents === null ? null : formatProjectionYuan(BigInt(cents) * 100n);
}

function sumProjectionYuan(values: readonly (string | null)[]): string | null {
  let units = 0n;
  for (const value of values) {
    if (value === null) return null;
    const match = PROJECTION_YUAN_TEXT.exec(value);
    if (!match) throw new Error("经营汇总金额格式不正确，请核对原始资料");
    const [, sign, integer, fraction = ""] = match;
    units += BigInt(`${sign}${integer}${fraction.padEnd(4, "0")}`);
  }
  return formatProjectionYuan(units);
}

export interface ConfirmedCostBearingSlice {
  companyEntityVersionId: string;
  companyName: string;
  amountCents: bigint;
}

export interface ProjectionImpactInput {
  numericProtocolVersion?: 1;
  id: string;
  impactKind: string;
  amountCents: bigint;
  direction: string;
  subjectRole?: string | null;
  subjectKind?: string | null;
  subjectId?: string | null;
  costCategoryCode?: string | null;
  fundPurpose?: string | null;
  description?: string | null;
  impactSnapshot?: unknown;
  costBearingSlices?: ConfirmedCostBearingSlice[];
  publicCashCostAmountCents?: bigint;
  cashAttributionNeedsReview?: boolean;
}

export interface ProjectionFactInput {
  numericProtocolVersion?: 1;
  id: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  sourceType: string;
  sourceBusinessId: string;
  sourceVersion: number;
  sourceBusinessCode: string;
  occurredAt: string;
  confirmedAt: string;
  affiliateBusinessPartyVersionId: string;
  affiliateNameSnapshot: string;
  factKind: string;
  operatingLevel: string;
  evidenceLevel: string;
  amountCents: bigint;
  direction: string;
  sourceSnapshot: unknown;
  entryKind: string;
  adjustsFactId?: string | null;
  debtorSubject?: { kind: string; id: string } | null;
  creditorSubject?: { kind: string; id: string } | null;
  /** FND-22：成本承担公司（可空表示分账未明，读侧归入待归属）。 */
  costBearingCompanySubject?: { kind: string; id: string; name?: string | null } | null;
  actualPayerSubject?: { kind: string; id: string } | null;
  subjectReferences?: Array<{ kind: string; id: string }>;
  /** Internal read-side proof for a refund received by a registered company account. */
  syntheticRefundOwner?: { companyEntityId: string };
  impacts: ProjectionImpactInput[];
}

export interface ProjectionFilters {
  contractRelationship?: ContractRelationship;
  constructionEnterpriseId?: string;
  companyEntityId?: string;
  counterpartyId?: string;
  costCategoryCode?: string;
  sourceType?: string;
}

export interface ProjectionScopeInput {
  kind: "project" | "company" | "projects";
  projectIds: string[];
  projectId?: string;
  companyEntityId?: string;
  filters?: ProjectionFilters;
}

export interface ProjectionRiskInput {
  projectId: string;
  projectCode?: string;
  projectName?: string;
  relationshipCompleteness:
    | "complete"
    | "coverage_incomplete"
    | "legacy_unmodeled"
    | "integrity_conflict";
  openPendingGrossCents: bigint | null;
  openCoveredCents: bigint | null;
  openUncoveredCents: bigint | null;
  continuedWithheldRetainedCents: bigint | null;
  coveredWithheldSources: ReadonlyArray<{
    openCoveredCents: bigint;
    continuedRetainedCents: bigint;
  }>;
  items: ReadonlyArray<{
    openAmountCents: bigint;
    openCoveredCents: bigint;
    openUncoveredCents: bigint;
    status: "open" | "partially_resolved" | "resolved" | "definition_reversed_error";
  }>;
  breakdownConsistent?: boolean;
  riskItemCount?: number;
  riskItemGrossCents?: bigint;
  retainedSourceCount?: number;
  retainedSourceCents?: bigint;
}

export interface ProjectionHolderAliasInput {
  projectId: string;
  kind: "construction_enterprise" | "participating_company";
  id: string;
  canonicalId: string;
}

export interface ProjectionRestrictionSourceInput {
  sourceType: typeof NECESSARY_EXPENSE_RESERVE_SOURCE_TYPE | typeof PROJECT_FUND_DISPUTE_SOURCE_TYPE;
  entryId: string;
  projectId: string;
  status: string;
  sourceVersion: number;
  entryKind: string;
  adjustsEntryId?: string | null;
  amountCents: bigint;
  evidenceLevel: string;
  fingerprint: string;
  confirmedAt: string | null;
  rootId: string;
  businessCode: string;
  economicIdentityKey: string;
  sourceIdentityKey: string;
  fundHolderKind: string;
  fundHolderId: string;
  replacements: Array<{
    operatingImpactEntryId: string;
    amountCents: bigint;
  }>;
}

export interface ReduceOperatingProjectionInput {
  scope: ProjectionScopeInput;
  readAt: string;
  cutoffAt: string;
  facts: ProjectionFactInput[];
  riskByProject: ProjectionRiskInput[];
  constructionEnterpriseSubjectIds?: string[];
  companyEntityVersionIds?: string[];
  holderAliases?: ProjectionHolderAliasInput[];
  restrictionSources?: ProjectionRestrictionSourceInput[];
  aggregateSeed?: ProjectionAggregateSeed;
  /** Refund rows are checked against the selected payment and read timestamps. */
  paymentRefunds?: Array<{ id: string; projectId: string | null; paymentExecutionId: string | null; amountCents: bigint; receivedAt: Date; createdAt: Date }>;
  refundOriginalExecutions?: Array<[string, { projectId: string; amountCents: bigint }]>;
  /** Restores payable / contract paid balance when a downstream payment execution is refunded. */
  refundPayableRestorations?: ReadonlyArray<{ contractKey: string | null; relationship?: ContractRelationship; amountCents: bigint }>;
  publicCashRefundInflowCents?: bigint;
  cashReturnExternalPaidOffsetCents?: bigint;
  projectExternalPaymentBasisAdjustmentCents?: bigint;
  integrityFacts?: ProjectionFactInput[];
  restrictionCashContext?: {
    conflict: boolean;
    notices: string[];
    holderCashBalances: Array<[string, bigint]>;
  };
}

const OWNER_SETTLEMENT_SOURCE = "project_owner_settlement_entry";

interface DecimalOwnerSettlementTotals {
  incomeYuan: string;
  receivableYuan: string;
}

export interface ProjectionDecimalSeed {
  sourceGroups: Partial<Record<"contract_version" | typeof CONTRACT_SIGNED_CHANGE_SOURCE_TYPE | "contract_economic_review" | typeof CONTRACT_WORK_COMPLETION_SOURCE | typeof EXPENSE_CLAIM_APPROVAL_SOURCE_TYPE | typeof SIGNED_SETTLEMENT_SOURCE, ProjectionYuanSummary & { count: number; impactCount?: number }>>;
  count: number; retroactiveFactCount: number; commitment: ProjectionYuanSummary;
  ownerSettlement?: DecimalOwnerSettlementTotals;
  signedSettlement?: SignedSettlementTotals;
  confirmedCostYuan?: string;
  reimbursementPayableCents?: bigint;
  reimbursementAttribution?: ExactCostAttribution;
  relationships: Partial<Record<ContractRelationship, ProjectionYuanSummary>>;
  evidence: Record<EvidenceLevel, { count: number; knownSubtotalYuan: string; unknownCount: number }>;
}
export interface ProjectionAggregateSeed {
  decimalSummary?: ProjectionDecimalSeed;
  relationshipTotals?: Array<[string, bigint]>;
  totals: Partial<Record<OperatingImpactKind, bigint>>;
  evidence: Record<EvidenceLevel, { factCount: number; amountCents: bigint }>;
  sourceGroups: Array<{
    sourceType: string;
    factCount: number;
    impactCount: number;
    signedImpactCents: bigint;
  }>;
  selectedHolderCashBalances: Array<[string, bigint]>;
  confirmedProjectInflowsCents: bigint;
  confirmedProjectOutflowsCents: bigint;
  historicalOpeningPaidCents?: bigint;
  historicalOpeningExternalPaidCents?: bigint;
  historicalOpeningOwnerReceiptsCents?: bigint;
  historicalOpeningAffiliateRemittanceOffsetCents?: bigint;
  outboundLoanOffsetPaidCents?: bigint;
  constructionEnterprisePaidCents: bigint;
  projectExternalPaidCents: bigint;
  paymentExecutionOutflows?: Array<[string, { projectId: string; amountCents: bigint }]>;
  sourceReferenceOutflows: Array<[string, bigint]>;
  frozenFundsCents?: bigint;
  retroactiveFactCount: number;
  crossSourceDedupedFactCount?: number;
  settlementUncertainty?: SettlementProjectionUncertainty;
  costByBearingCompany?: Array<{ kind: string; id: string; name: string | null; costCents: bigint }>;
  unattributedCostCents?: bigint;
  publicCashCostCents?: bigint;
  contractDrilldown?: Array<{ contractKey: string; settledCents: bigint; paidCents: bigint }>;
  moneyComplete: boolean;
  notices: string[];
}

export class ProjectionResourceBudgetExceededError extends Error {
  constructor() {
    super("operating projection resource budget exceeded");
    this.name = "ProjectionResourceBudgetExceededError";
  }
}

type ApiMoney = string | null;

export interface OperatingProjectionDetail {
  factId: string;
  impactId: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  sourceType: string;
  sourceTypeLabel: string;
  sourceBusinessId: string;
  sourceBusinessCode: string;
  factKind: string;
  factKindLabel: string;
  contractRelationshipLabel?: string;
  evidenceLevel: string;
  occurredAt: string;
  confirmedAt: string;
  confirmedAfterAsOf: boolean;
  impactKind: string;
  impactKindLabel: string;
  direction: string;
  signedImpactCents: string | null;
  subjectRole: string | null;
  subjectKind: string | null;
  subjectId: string | null;
  costCategoryCode: string | null;
  fundPurpose: string | null;
  description: string | null;
  sourceReferenceIds: string[];
}

export interface OperatingProjectionReadModel {
  companyTransferBalances?:CompanyTransferBalance[];
  schema: "operating_projection/V1";
  scope: ProjectionScopeInput;
  asOf: {
    basis: "occurred_at";
    businessDate: string;
    cutoffAt: string;
    readAt: string;
    retroactiveFactCount: number;
    crossSourceDedupedFactCount?: number;
  };
  integrity: {
    status: "complete" | "incomplete";
    moneyComplete: boolean;
    notices: string[];
  };
  commitments: { contractCommitmentCents: string };
  relationshipTotals?: Array<{ relationship: ContractRelationship; label: string; contractCommitmentCents: string; confirmedCostCents: ApiMoney; receivableCents: ApiMoney; payableCents: ApiMoney; interSubjectBalanceCents: string; interSubjectReceivableCents: string; interSubjectPayableCents: string }>;
  operating: {
    confirmedIncomeCents: string;
    nonOperatingIncomeCents: string;
    confirmedCostCents: ApiMoney;
    internalReceivableCents?: ApiMoney;
    receivableCents: ApiMoney;
    payableCents: ApiMoney;
  };
  /** FND-22 成本主体归属读侧：已确认成本按承担公司汇总，未明承担公司单列待归属。 */
  costAttribution: {
    byBearingCompany: Array<{
      kind: string;
      id: string;
      name: string | null;
      costCents: ApiMoney;
    }>;
    unattributedCostCents: ApiMoney;
    publicCashCostCents: ApiMoney;
    needsReview?: true;
  };
  /** OPS-14：下游已结算/已付按合同汇总；待审批与已批待付由 API 层补充，不在此相加。 */
  contractDrilldown: Array<{
    contractKey: string;
    settledCents: ApiMoney;
    paidCents: string;
    unpaidCents: ApiMoney;
  }>;
  actualFunds: {
    constructionEnterpriseFundsCents: string;
    companyProjectFundsCents: string;
    netProjectCashPositionCents: string;
    nonNegativeUsableCashStartCents: string;
    confirmedProjectInflowsCents: string;
    confirmedProjectOutflowsCents: string;
    /** 全周期历史期初已付（无资金流出分录的历史接管/已含期初已付事实，不重扣当前银行余额）。 */
    historicalOpeningPaidCents: ApiMoney;
    /** 全周期累计已实付 = 上线后财务已记出账 + 历史期初已付。 */
    cumulativePaidCents: ApiMoney;
    /** OPS-12：施工企业直接付下游 + 转我方；与 projectExternalPaidCents 成对定义，禁止相加。 */
    constructionEnterprisePaidCents: string;
    /** OPS-12：项目整体对外支付 = 施工企业直接付下游 + 我方直接付下游；不含内部转款与扣费。 */
    projectExternalPaidCents: string;
    companyAdvanceForProjectCents: string;
    companyReturnableToProjectCents: string;
    interSubjectBalanceCents: string;
  };
  restrictions: {
    estimatedClearingExpenseCents: string;
    necessaryExpenseReserveCents: string;
    projectDisputedFundsCents: string;
    constructionEnterpriseFrozenFundsCents: string;
    openPendingReconciliationGrossCents: ApiMoney;
    openCoveredReconciliationCents: ApiMoney;
    openUncoveredReconciliationCents: ApiMoney;
    continuedWithheldRetainedCents: ApiMoney;
    relationshipCompleteness: ProjectionRiskInput["relationshipCompleteness"];
    temporaryProfitDistributionCents: string;
  };
  profitAndLoss: {
    currentOperatingProfitCents: ApiMoney;
    estimatedClearingExpenseCents: string;
    currentEstimatedProfitCents: ApiMoney;
    finalConfirmedProfitCents: ApiMoney;
    finalConfirmable: boolean;
  };
  distribution: {
    cashCeilingCents: ApiMoney;
    projectedProfitCeilingCents: ApiMoney;
    currentDistributableProfitCents: ApiMoney;
  };
  evidence: Record<EvidenceLevel, { factCount: number; amountCents: string }> & {
    gapFactCount: number;
    gapAmountCents: string;
  };
  impactTotalsByKind: Partial<Record<OperatingImpactKind, ApiMoney>>;
  companyProjectFundsByCompanyCents?: Readonly<Record<string, ApiMoney>>;
  details: OperatingProjectionDetail[];
  clearingRiskDetails: Array<{
    projectId: string;
    projectCode: string;
    projectName: string;
    sourceBusinessCode: string;
    impactKindLabel: string;
    amountCents: string;
    openPendingGrossCents: string | null;
    openCoveredCents: string;
    openUncoveredCents: string | null;
    continuedWithheldRetainedCents: string;
    statusLabel: string;
  }>;
  sourceDrilldown: Array<{
    projectId: string;
    sourceType: string;
    sourceTypeLabel: string;
    sourceBusinessId: string;
    sourceBusinessCode: string;
    factCount: number;
    impactCount: number;
    signedImpactCents: string;
  }>;
  clearingRiskSourceDrilldown: Array<{
    projectId: string;
    sourceType:
      | "clearing_reconciliation_pending_risk"
      | "clearing_reconciliation_retained_risk";
    sourceTypeLabel: string;
    sourceBusinessCode: string;
    factCount: 0;
    impactCount: 0;
    riskItemCount: number;
    signedImpactCents: string;
  }>;
  sourceReferenceTotals: Array<{
    sourceReferenceId: string;
    confirmedProjectOutflowCents: string;
  }>;
}

export interface OperatingProjectionAggregateView {
  companyTransferBalances?:CompanyTransferBalance[];
  scope: { label: string; projectCount: number };
  asOf: {
    businessDate: string;
    readAt: string;
    retroactiveFactCount: number;
    crossSourceDedupedFactCount?: number;
  };
  integrity: {
    statusLabel: string;
    moneyComplete: boolean;
    notices: string[];
  };
  commitments: OperatingProjectionReadModel["commitments"];
  relationshipTotals?: OperatingProjectionReadModel["relationshipTotals"];
  operating: OperatingProjectionReadModel["operating"];
  costAttribution: OperatingProjectionReadModel["costAttribution"];
  contractDrilldown: OperatingProjectionReadModel["contractDrilldown"];
  actualFunds: OperatingProjectionReadModel["actualFunds"];
  restrictions: Omit<OperatingProjectionReadModel["restrictions"], "relationshipCompleteness"> & {
    relationshipCompletenessLabel: string;
  };
  profitAndLoss: OperatingProjectionReadModel["profitAndLoss"];
  distribution: OperatingProjectionReadModel["distribution"];
  evidence: OperatingProjectionReadModel["evidence"];
  sources: Array<{
    sourceTypeLabel: string;
    factCount: number;
    impactCount: number;
    riskItemCount?: number;
    signedImpactCents: string;
  }>;
}

export interface OperatingProjectionDetailedView extends OperatingProjectionAggregateView {
  details: Array<{
    /** 成本来源可追溯键：事实、影响、来源类型与源业务 ID 一起构成唯一定位。 */
    factId: string;
    impactId: string;
    sourceType: string;
    sourceBusinessId: string;
    projectId: string;
    projectCode: string;
    projectName: string;
    sourceTypeLabel: string;
    sourceBusinessCode: string;
    factKindLabel: string;
    contractRelationshipLabel?: string;
    evidenceLevel: string | null;
    occurredAt: string | null;
    confirmedAt: string | null;
    confirmedAfterAsOf: boolean;
    impactKindLabel: string;
    directionLabel: string;
    signedImpactCents: string | null;
    costCategoryCode: string | null;
    fundPurpose: string | null;
    reconciliationRisk?: {
      openCoveredCents: string;
      openUncoveredCents: string | null;
      openPendingGrossCents: string | null;
      continuedWithheldRetainedCents: string;
      statusLabel: string;
    };
  }>;
  sourceDrilldown: Array<{
    projectId: string;
    sourceType: string;
    sourceBusinessId: string;
    sourceTypeLabel: string;
    sourceBusinessCode: string;
    factCount: number;
    impactCount: number;
    riskItemCount?: number;
    signedImpactCents: string;
  }>;
}

export type OperatingProjectionV2AggregateView = Omit<OperatingProjectionAggregateView, "commitments" | "relationshipTotals" | "evidence" | "sources" | "operating" | "profitAndLoss" | "costAttribution"> & {
  schema: "operating_projection/V2"; numericProtocolVersion: 2;
  commitments: OperatingProjectionV2ReadModel["commitments"];
  relationshipTotals: OperatingProjectionV2ReadModel["relationshipTotals"];
  evidence: OperatingProjectionV2ReadModel["evidence"];
  operating: OperatingProjectionV2ReadModel["operating"];
  profitAndLoss: OperatingProjectionV2ReadModel["profitAndLoss"];
  costAttribution: OperatingProjectionV2ReadModel["costAttribution"];
  sources: Array<ProjectionYuanSummary & { sourceTypeLabel: string; factCount: number; impactCount: number; riskItemCount: number; signedImpactCents: string | null }>;
};
function toV2Aggregate(projection: OperatingProjectionV2ReadModel): OperatingProjectionV2AggregateView {
  const groups = new Map<string, OperatingProjectionV2AggregateView["sources"][number]>();
  for (const row of [...projection.sourceDrilldown, ...projection.clearingRiskSourceDrilldown]) {
    const current = groups.get(row.sourceType) ?? { sourceTypeLabel: row.sourceTypeLabel, factCount: 0, impactCount: 0, riskItemCount: 0, signedImpactCents: "0", amountYuan: "0.0000", knownSubtotalYuan: "0.0000", unknownCount: 0 };
    current.factCount += row.factCount;
    current.impactCount += row.impactCount;
    current.riskItemCount += "riskItemCount" in row ? row.riskItemCount : 0;
    current.signedImpactCents = row.signedImpactCents === null || current.signedImpactCents === null ? null : (BigInt(current.signedImpactCents) + BigInt(row.signedImpactCents)).toString();
    current.knownSubtotalYuan = sumProjectionYuan([current.knownSubtotalYuan, "knownSubtotalYuan" in row ? row.knownSubtotalYuan : projectionYuanFromCents(row.signedImpactCents)])!;
    current.unknownCount += "unknownCount" in row ? row.unknownCount : 0;
    current.amountYuan = current.unknownCount ? null : current.knownSubtotalYuan;
    groups.set(row.sourceType, current);
  }
  const { relationshipCompleteness, ...restrictions } = projection.restrictions;
  return { schema: "operating_projection/V2", numericProtocolVersion: 2, companyTransferBalances: projection.companyTransferBalances,
    scope: { label: projection.scope.kind === "project" ? "单项目口径" : projection.scope.kind === "company" ? "公司归属口径" : "多项目汇总口径", projectCount: projection.scope.projectIds.length },
    asOf: { businessDate: projection.asOf.businessDate, readAt: projection.asOf.readAt, retroactiveFactCount: projection.asOf.retroactiveFactCount, crossSourceDedupedFactCount: projection.asOf.crossSourceDedupedFactCount },
    integrity: {
      statusLabel: projection.integrity.moneyComplete ? "已确认收支及资金金额完整" : "已确认收支及资金金额不完整",
      moneyComplete: projection.integrity.moneyComplete,
      notices: [...projection.integrity.notices, ...(projection.commitments.unknownContractCommitmentCount > 0
        ? [`合同参考金额含未知项（${projection.commitments.unknownContractCommitmentCount}项）；已知小计为${projection.commitments.knownContractCommitmentYuan}元。`]
        : [])]
    },
    commitments: projection.commitments, relationshipTotals: projection.relationshipTotals, operating: projection.operating, costAttribution: projection.costAttribution, contractDrilldown: projection.contractDrilldown, actualFunds: projection.actualFunds,
    restrictions: { ...restrictions, relationshipCompletenessLabel: relationshipCompletenessLabel(relationshipCompleteness) }, profitAndLoss: projection.profitAndLoss, distribution: projection.distribution, evidence: projection.evidence,
    sources: [...groups.values()].sort((a, b) => a.sourceTypeLabel.localeCompare(b.sourceTypeLabel, "zh-CN")) };
}

export function toOperatingProjectionAggregate(projection: OperatingProjectionV2ReadModel): OperatingProjectionV2AggregateView;
export function toOperatingProjectionAggregate(projection: OperatingProjectionReadModel): OperatingProjectionAggregateView;
export function toOperatingProjectionAggregate(projection: OperatingProjectionReadModel | OperatingProjectionV2ReadModel): OperatingProjectionAggregateView | OperatingProjectionV2AggregateView {
  if (projection.schema === "operating_projection/V2") return toV2Aggregate(projection);
  const sources = new Map<string, {
    sourceTypeLabel: string;
    factCount: number;
    impactCount: number;
    riskItemCount: number;
    signedImpactCents: bigint;
  }>();
  for (const row of [
    ...projection.sourceDrilldown,
    ...projection.clearingRiskSourceDrilldown
  ]) {
    const current = sources.get(row.sourceType) ?? {
      sourceTypeLabel: row.sourceTypeLabel,
      factCount: 0,
      impactCount: 0,
      riskItemCount: 0,
      signedImpactCents: 0n
    };
    current.factCount += row.factCount;
    current.impactCount += row.impactCount;
    current.riskItemCount += "riskItemCount" in row ? row.riskItemCount : 0;
    current.signedImpactCents += BigInt(row.signedImpactCents);
    sources.set(row.sourceType, current);
  }
  return {
    companyTransferBalances:projection.companyTransferBalances,
    scope: {
      label: projection.scope.kind === "project"
        ? "单项目口径"
        : projection.scope.kind === "company"
          ? "公司归属口径"
          : "多项目汇总口径",
      projectCount: projection.scope.projectIds.length
    },
    asOf: {
      businessDate: projection.asOf.businessDate,
      readAt: projection.asOf.readAt,
      retroactiveFactCount: projection.asOf.retroactiveFactCount,
      crossSourceDedupedFactCount: projection.asOf.crossSourceDedupedFactCount
    },
    integrity: {
      statusLabel: projection.integrity.moneyComplete ? "金额完整" : "金额不完整",
      moneyComplete: projection.integrity.moneyComplete,
      notices: projection.integrity.notices
    },
    commitments: projection.commitments,
    relationshipTotals: projection.relationshipTotals,
    operating: projection.operating,
    costAttribution: projection.costAttribution,
    contractDrilldown: projection.contractDrilldown,
    actualFunds: projection.actualFunds,
    restrictions: {
      estimatedClearingExpenseCents:
        projection.restrictions.estimatedClearingExpenseCents,
      necessaryExpenseReserveCents:
        projection.restrictions.necessaryExpenseReserveCents,
      projectDisputedFundsCents:
        projection.restrictions.projectDisputedFundsCents,
      constructionEnterpriseFrozenFundsCents:
        projection.restrictions.constructionEnterpriseFrozenFundsCents,
      openPendingReconciliationGrossCents:
        projection.restrictions.openPendingReconciliationGrossCents,
      openCoveredReconciliationCents:
        projection.restrictions.openCoveredReconciliationCents,
      openUncoveredReconciliationCents:
        projection.restrictions.openUncoveredReconciliationCents,
      continuedWithheldRetainedCents:
        projection.restrictions.continuedWithheldRetainedCents,
      temporaryProfitDistributionCents:
        projection.restrictions.temporaryProfitDistributionCents,
      relationshipCompletenessLabel: relationshipCompletenessLabel(
        projection.restrictions.relationshipCompleteness
      )
    },
    profitAndLoss: projection.profitAndLoss,
    distribution: projection.distribution,
    evidence: projection.evidence,
    sources: Array.from(sources.values())
      .map((value) => ({
        sourceTypeLabel: value.sourceTypeLabel,
        factCount: value.factCount,
        impactCount: value.impactCount,
        ...(value.riskItemCount > 0
          ? { riskItemCount: value.riskItemCount }
          : {}),
        signedImpactCents: apiMoney(value.signedImpactCents)
      }))
      .sort((left, right) => left.sourceTypeLabel.localeCompare(right.sourceTypeLabel, "zh-CN"))
  };
}

export function toOperatingProjectionDetailedView(
  projection: OperatingProjectionReadModel
): OperatingProjectionDetailedView {
  return {
    ...toOperatingProjectionAggregate(projection),
    details: [
      ...projection.details.map((detail) => ({
        factId: detail.factId,
        impactId: detail.impactId,
        sourceType: detail.sourceType,
        sourceBusinessId: detail.sourceBusinessId,
        projectId: detail.projectId,
        projectCode: detail.projectCode,
        projectName: detail.projectName,
        sourceTypeLabel: detail.sourceTypeLabel,
        sourceBusinessCode: detail.sourceBusinessCode,
        factKindLabel: detail.factKindLabel,
        contractRelationshipLabel: detail.contractRelationshipLabel,
        evidenceLevel: detail.evidenceLevel,
        occurredAt: detail.occurredAt,
        confirmedAt: detail.confirmedAt,
        confirmedAfterAsOf: detail.confirmedAfterAsOf,
        impactKindLabel: detail.impactKindLabel,
        directionLabel: directionLabel(detail.direction),
        signedImpactCents: detail.signedImpactCents,
        costCategoryCode: detail.costCategoryCode,
        fundPurpose: detail.fundPurpose
      })),
      ...projection.clearingRiskDetails.map((detail) => ({
        factId: "",
        impactId: "",
        sourceType: "clearing_reconciliation",
        sourceBusinessId: "",
        projectId: detail.projectId,
        projectCode: detail.projectCode,
        projectName: detail.projectName,
        sourceTypeLabel: "施工企业清分",
        sourceBusinessCode: detail.sourceBusinessCode,
        factKindLabel: "待核对关系",
        evidenceLevel: null,
        occurredAt: null,
        confirmedAt: null,
        confirmedAfterAsOf: false,
        impactKindLabel: detail.impactKindLabel,
        directionLabel: "限制",
        signedImpactCents: detail.amountCents,
        costCategoryCode: "construction_enterprise_deduction",
        fundPurpose: null,
        reconciliationRisk: {
          openPendingGrossCents: detail.openPendingGrossCents,
          openCoveredCents: detail.openCoveredCents,
          openUncoveredCents: detail.openUncoveredCents,
          continuedWithheldRetainedCents:
            detail.continuedWithheldRetainedCents,
          statusLabel: detail.statusLabel
        }
      }))
    ],
    sourceDrilldown: [
      ...projection.sourceDrilldown,
      ...projection.clearingRiskSourceDrilldown
    ].map((row) => ({
      projectId: row.projectId,
      sourceType: row.sourceType,
      sourceBusinessId: "sourceBusinessId" in row ? row.sourceBusinessId : "",
      sourceTypeLabel: row.sourceTypeLabel,
      sourceBusinessCode: row.sourceBusinessCode,
      factCount: row.factCount,
      impactCount: row.impactCount,
      ...( "riskItemCount" in row
        ? { riskItemCount: row.riskItemCount }
        : {}),
      signedImpactCents: row.signedImpactCents
    }))
  };
}

const CASH_ATTRIBUTION_REVIEW_NOTICE = "原公共现金费用已有归属确认，后续退款或更正影响承担关系的范围待核对。";

function canonicalCostBearingCompanyId(
  projectId: string,
  kind: string,
  id: string,
  holderAliasByKey?: ReadonlyMap<string, string>
): string {
  if (kind !== "participating_company" || !holderAliasByKey) return id;
  const canonicalKey = holderAliasByKey.get(holderAliasKey(projectId, kind, id));
  if (!canonicalKey) return id;
  const prefix = `${projectId}\u0000${kind}\u0000`;
  return canonicalKey.startsWith(prefix) ? canonicalKey.slice(prefix.length) : id;
}

function foldCostBearing(
  byCompany: Map<string, { kind: string; id: string; name: string | null; costCents: bigint }>,
  fact: ProjectionFactInput,
  impact: ProjectionImpactInput,
  signed: bigint,
  uncertainCompanies?: Set<string>,
  holderAliasByKey?: ReadonlyMap<string, string>
) {
  const slices = impact.costBearingSlices ?? [];
  const assigned = slices.reduce((sum, slice) => sum + slice.amountCents, 0n);
  const portions = slices.map(slice => ({
    kind: "participating_company",
    id: canonicalCostBearingCompanyId(
      fact.projectId,
      "participating_company",
      slice.companyEntityVersionId,
      holderAliasByKey
    ),
    name: slice.companyName,
    amount: slice.amountCents
  }));
  const bearing = fact.costBearingCompanySubject;
  if (bearing) portions.push({
    kind: bearing.kind,
    id: canonicalCostBearingCompanyId(
      fact.projectId,
      bearing.kind,
      bearing.id,
      holderAliasByKey
    ),
    name: bearing.name ?? "",
    amount: signed - assigned
  });
  for (const { kind, id, name, amount } of portions) {
    const key = `${kind}\u0000${id}`;
    const row = byCompany.get(key) ?? { kind, id, name: name || null, costCents: 0n };
    if (!row.name && name) row.name = name;
    row.costCents += amount;
    byCompany.set(key, row);
    uncertainCompanies?.add(key);
  }
  return {
    unassigned: bearing ? 0n : signed - assigned,
    cash: impact.publicCashCostAmountCents ?? (fact.actualPayerSubject?.kind === "public_cash" ? signed : 0n)
  };
}

export function toOperatingProjectionPublicDetail(
  fact: ProjectionFactInput | ProjectionV2FactInput,
  impact: ProjectionImpactInput | ProjectionV2ImpactInput,
  cutoffAt: string
) {
  if (fact.numericProtocolVersion === 2 || impact.numericProtocolVersion === 2) {
    if (fact.numericProtocolVersion !== 2 || impact.numericProtocolVersion !== 2) throw new Error("经营明细事实与影响使用了不同金额协议");
    const amountYuan = normalizeBusinessAmount([EXPENSE_CLAIM_APPROVAL_SOURCE_TYPE, SIGNED_SETTLEMENT_SOURCE].includes(fact.sourceType)
      ? impact.projectedCostYuan ?? impact.amountYuan : fact.amountYuan);
    if (fact.sourceType === "contract_economic_review" && (amountYuan === null || amountYuan === "0.0000")) throw new Error("履约复核调整必须保留已确认非零金额");
    if (fact.sourceType === CONTRACT_SIGNED_CHANGE_SOURCE_TYPE && (amountYuan === null || amountYuan === "0.0000")) throw new Error("合同补充协议调整必须保留已确认非零金额");
    if (fact.sourceType === OWNER_SETTLEMENT_SOURCE) {
      signedOwnerSettlementImpact(fact, impact);
    } else if (fact.sourceType === CONTRACT_WORK_COMPLETION_SOURCE) {
      contractWorkCompletionCost(fact, impact);
    } else if (fact.sourceType === EXPENSE_CLAIM_APPROVAL_SOURCE_TYPE) {
      exactReimbursementImpact(fact, impact);
    } else if (fact.sourceType === SIGNED_SETTLEMENT_SOURCE) {
      validateSignedSettlementImpact(fact, impact, signedSettlementSource(fact));
    } else if (!["contract_version", CONTRACT_SIGNED_CHANGE_SOURCE_TYPE, "contract_economic_review"].includes(fact.sourceType) || fact.factKind !== "downstream_contract" || fact.amountCents !== null || impact.amountCents !== null || impact.amountYuan !== amountYuan || impact.impactKind !== "contract_commitment_reference" || (amountYuan === null ? impact.direction !== "notice" : !["increase", "decrease"].includes(impact.direction))) {
      throw new Error("新版合同参考明细金额与状态不一致");
    }
    return { numericProtocolVersion: 2 as const, projectCode: fact.projectCode, projectName: fact.projectName, sourceTypeLabel: sourceTypeLabel(fact.sourceType), sourceBusinessCode: fact.sourceBusinessCode, factKindLabel: factKindLabel(fact.factKind), contractRelationshipLabel: CONTRACT_RELATIONSHIP_LABELS[operatingContractRelationship(fact.sourceType, fact.sourceSnapshot)], evidenceLevel: fact.evidenceLevel, occurredAt: fact.occurredAt, confirmedAt: fact.confirmedAt, confirmedAfterAsOf: fact.confirmedAt > cutoffAt, impactKindLabel: impactKindLabel(impact.impactKind), directionLabel: directionLabel(impact.direction), signedImpactCents: null, amountYuan, signedImpactYuan: amountYuan === null ? null : impact.direction === "decrease" && amountYuan !== "0.0000" ? `-${amountYuan}` : amountYuan, amountState: amountYuan === null ? "unknown" as const : "known" as const, costCategoryCode: impact.costCategoryCode ?? null, fundPurpose: null };
  }
  const kindKnown = IMPACT_KIND_SET.has(impact.impactKind);
  const directionKnown = IMPACT_DIRECTIONS.has(impact.direction);
  const signed = signedAmount(impact);
  const financialSigned = kindKnown && directionKnown && signed !== null &&
    impact.direction !== "notice" && fact.evidenceLevel !== "C"
      ? signed
      : null;
  const rawProjectionSigned = kindKnown &&
    impact.impactKind === "contract_commitment_reference" &&
    impact.direction === "notice" && fact.evidenceLevel !== "C"
      ? impact.amountCents
      : financialSigned;
  const projectionSigned = rawProjectionSigned === null
    ? null
    : normalizedProjectionSigned(fact, impact, rawProjectionSigned);
  return {
    projectCode: fact.projectCode,
    projectName: fact.projectName,
    sourceTypeLabel: sourceTypeLabel(fact.sourceType),
    sourceBusinessCode: fact.sourceBusinessCode,
    factKindLabel: factKindLabel(fact.factKind),
    contractRelationshipLabel: CONTRACT_RELATIONSHIP_LABELS[operatingContractRelationship(fact.sourceType, fact.sourceSnapshot)],
    evidenceLevel: fact.evidenceLevel,
    occurredAt: fact.occurredAt,
    confirmedAt: fact.confirmedAt,
    confirmedAfterAsOf: fact.confirmedAt > cutoffAt,
    impactKindLabel: impactKindLabel(impact.impactKind),
    directionLabel: directionLabel(impact.direction),
    signedImpactCents: projectionSigned === null ? null : apiMoney(projectionSigned),
    costCategoryCode: impact.costCategoryCode ?? null,
    fundPurpose: impact.fundPurpose ?? null,
    ...(impact.costBearingSlices?.length ? { costBearingSlices: impact.costBearingSlices.map(slice => ({
      companyName: slice.companyName, amountCents: apiMoney(slice.amountCents)
    })) } : {})
  };
}

export function projectionFactMatchesFilters(
  fact: ProjectionFactInput | ProjectionV2FactInput,
  impact: ProjectionImpactInput | ProjectionV2ImpactInput,
  filters: ProjectionFilters | undefined,
  constructionEnterpriseSubjectIds?: string[],
  companyEntityVersionIds?: string[]
): boolean {
  return matchesFilters(
    fact,
    impact,
    filters,
    constructionEnterpriseSubjectIds,
    companyEntityVersionIds
  );
}

type ReducerImpactKind = OperatingImpactKind | "public_cash_funds_increase";
const EVIDENCE_LEVEL_SET = new Set<string>(EVIDENCE_LEVELS);
const IMPACT_KIND_SET = new Set<string>([...OPERATING_IMPACT_KINDS, "public_cash_funds_increase"]);
const IMPACT_DIRECTIONS = new Set(["increase", "decrease", "notice"]);
const NOTICE_IMPACT_KINDS = new Set<OperatingImpactKind>([
  "contract_commitment_reference",
  "invoice_reference",
  "evidence_gap_notice"
]);
const CASH_IMPACT_KINDS = new Set<OperatingImpactKind>([
  "construction_enterprise_funds_increase",
  "construction_enterprise_funds_decrease",
  "company_project_funds_increase",
  "company_project_funds_decrease"
]);
/** OPS-12 项目对外支付只看真实对外付款腿，公共现金实付也属于项目对外支付。 */
const PROJECT_EXTERNAL_PAYMENT_KINDS = new Set<ReducerImpactKind>([
  "construction_enterprise_funds_increase",
  "construction_enterprise_funds_decrease",
  "company_project_funds_increase",
  "company_project_funds_decrease",
  "public_cash_funds_increase",
  "public_cash_funds_decrease"
]);
function isExternalPaymentRefundFact(
  fact: Pick<ProjectionFactInput, "sourceType" | "sourceSnapshot">
): boolean {
  return (
    fact.sourceType === "spot_procurement_refund" ||
    (fact.sourceType === "temporary_contract_advance_event" &&
      jsonRecord(fact.sourceSnapshot).eventKind === "refund")
  );
}
function tracksProjectExternalPaid(
  fact: Pick<ProjectionFactInput, "factKind" | "sourceType" | "sourceSnapshot">
): boolean {
  return (
    fact.factKind === "downstream_payment" ||
    (fact.sourceType === "offline_paid_backfill" && fact.factKind !== "employee_loan") ||
    isExternalPaymentRefundFact(fact)
  );
}
const SOURCE_TYPE_LABELS: Readonly<Record<string, string>> = {
  payment_execution_refund: "付款退款",
  project_cash_return: "项目现金回流",
  contract_legacy_debt_offset: "抵扣老项目旧欠冲减原成本",
  offline_paid_backfill: "线下已付补录",
  non_operating_income: "营业外收入",
  owner_settlement: "业主结算",
  project_upstream_settlement: "对上结算",
  project_owner_settlement_entry: "业主结算登记",
  project_upstream_fund_fact: "对上资金事实",
  construction_enterprise_fee: "施工企业扣费",
  project_affiliate_contract_fact: "表外合同（施工企业签约）",
  project_affiliate_settlement_fact: "施工企业—我方结算事实",
  project_affiliate_payment_fact: "施工企业—我方付款事实",
  project_proxy_payment: "项目代付",
  contract_version: "下游合同",
  [CONTRACT_SIGNED_CHANGE_SOURCE_TYPE]: "合同补充协议",
  contract_proxy_execution: "受控代付及往来归还",
  company_transfer_event: "公司互转资金",
  company_transfer_debt_correction: "公司代付款归还原债更正",
  contract_economic_review: "履约范围复核调整",
  [CONTRACT_WORK_COMPLETION_SOURCE]: "其他合同履约确认",
  settlement: "下游结算",
  signed_contract_settlement: "已签结算",
  payment_execution: "合同付款执行",
  expense_claim_approval: "费用报销审批",
  expense_claim_payment_execution: "费用报销付款执行",
  employee_project_loan_entry: "员工项目借款事实",
  spot_procurement_receipt_review: "零星采购收货复核",
  spot_procurement_payment_approval: "零星材料付款确认成本",
  spot_procurement_payment_execution: "零星材料付款执行",
  spot_procurement_refund: "零星采购退款",
  spot_procurement_invoice_record: "零星采购发票记录",
  contract_takeover_historical_payment: "历史合同付款事实",
  project_expense_execution: "项目费用付款执行",
  expense_claim: "费用事实",
  expense_claim_execution: "费用付款执行",
  history_expense_batch: "历史费用批次",
  history_expense_correction: "历史费用更正",
  wage_statement_version: "工资承担事实",
  fund_movement: "项目资金调度",
  fund_execution: "资金执行",
  fund_execution_counterparty:"银行到账施工企业资金视角",
  clearing_event_version: "施工企业清分",
  [NECESSARY_EXPENSE_RESERVE_SOURCE_TYPE]: "必要费用准备",
  [PROJECT_FUND_DISPUTE_SOURCE_TYPE]: "一般争议资金",
  operating_takeover: "历史经营接管",
  temporary_contract_advance_event: "待补合同暂付款",
  outbound_loan_write_off: "对外出借坏账核销"
};

function directionLabel(direction: string): string {
  if (direction === "increase") return "增加";
  if (direction === "decrease") return "减少";
  if (direction === "notice") return "仅提示";
  return "未知方向";
}

function apiMoney(value: bigint): string {
  return value.toString();
}

function chinaBusinessDate(value: string): string {
  return new Date(Date.parse(value) + 8 * 60 * 60 * 1_000)
    .toISOString()
    .slice(0, 10);
}

function nonNegative(value: bigint): bigint {
  return value > 0n ? value : 0n;
}

function signedCashFlowDelta(
  netCents: bigint,
  entryKind: string
): { inflowCents: bigint; outflowCents: bigint } {
  if (entryKind === "reversal") {
    return {
      inflowCents: -nonNegative(-netCents),
      outflowCents: -nonNegative(netCents)
    };
  }
  return {
    inflowCents: nonNegative(netCents),
    outflowCents: nonNegative(-netCents)
  };
}

function signedAmount(impact: ProjectionImpactInput): bigint | null {
  if (impact.amountCents < 0n) return null;
  if (impact.direction === "increase") return impact.amountCents;
  if (impact.direction === "decrease") return -impact.amountCents;
  if (impact.direction === "notice") return 0n;
  return null;
}

/**
 * 兼容存量反向 owner_payment_to_affiliate 事实：
 * 旧适配器曾将 receivable_decrease 的 direction 写成与 effectDirection 同向（original 写 increase / reversal 写 decrease），
 * 此处按真实收款冲减应收方向幂等纠偏，对已正确写方向的事实不重复反转。
 */
function normalizedProjectionSigned(
  fact: Pick<ProjectionFactInput, "sourceType" | "entryKind" | "sourceSnapshot">,
  impact: Pick<ProjectionImpactInput, "impactKind" | "direction" | "amountCents">,
  projectionSigned: bigint
): bigint {
  if (
    fact.sourceType === "project_upstream_fund_fact" &&
    impact.impactKind === "receivable_decrease" &&
    jsonText(jsonRecord(fact.sourceSnapshot).factType) === "owner_payment_to_affiliate"
  ) {
    const effectDirection = jsonText(jsonRecord(fact.sourceSnapshot).effectDirection);
    if (effectDirection === "increase") return -impact.amountCents;
    if (effectDirection === "decrease") return impact.amountCents;
    if (fact.entryKind === "original" && impact.direction === "increase") return -impact.amountCents;
    if (fact.entryKind === "reversal" && impact.direction === "decrease") return impact.amountCents;
  }
  return projectionSigned;
}

function isAnyCashImpactKind(impactKind: string): boolean {
  return (
    CASH_IMPACT_KINDS.has(impactKind as OperatingImpactKind) ||
    impactKind === "public_cash_funds_decrease" ||
    impactKind === "public_cash_funds_increase"
  );
}

function isCompanyFundsImpactKind(impactKind: string): boolean {
  return (
    impactKind === "company_project_funds_increase" ||
    impactKind === "company_project_funds_decrease"
  );
}

function jsonYuanAsCents(value: unknown): bigint | null {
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

function isExcludedFromConstructionEnterprisePaid(
  fact: Pick<ProjectionFactInput, "sourceType" | "factKind" | "sourceSnapshot"> | undefined
): boolean {
  if (!fact) return false;
  if (fact.factKind === "construction_enterprise_deduction") return true;
  if (fact.factKind === "owner_payment") {
    const source = jsonRecord(fact.sourceSnapshot);
    if (
      fact.sourceType === "operating_takeover" &&
      jsonText(source.sceneKey) === "construction_enterprise_company_payment"
    ) {
      return false;
    }
    return true;
  }
  return false;
}

function signedOpeningFactAmount(
  fact: Pick<ProjectionFactInput, "amountCents" | "entryKind" | "direction">
): bigint {
  return fact.entryKind === "reversal" || fact.direction === "inflow"
    ? -fact.amountCents
    : fact.amountCents;
}

function isEmployeeProjectLoanFact(
  fact: Pick<ProjectionFactInput, "sourceType" | "factKind">
): boolean {
  return (
    fact.sourceType === "employee_project_loan_entry" ||
    fact.factKind === "employee_loan"
  );
}

function isInternalTransferCashImpact(
  fact: Pick<ProjectionFactInput, "sourceType">,
  impact: Pick<ProjectionImpactInput, "impactKind" | "impactSnapshot">
): boolean {
  return (
    fact.sourceType === "company_transfer_event" &&
    CASH_IMPACT_KINDS.has(impact.impactKind as OperatingImpactKind) &&
    jsonRecord(impact.impactSnapshot).internalTransfer === true
  );
}

function internalTransferPairingKey(
  fact: Pick<ProjectionFactInput, "projectId" | "sourceSnapshot">
): string {
  const source = jsonRecord(fact.sourceSnapshot);
  const group = jsonText(source.executionId) ?? jsonText(source.transferId) ?? "";
  return `${fact.projectId}\u0000${group}`;
}

function isProjectConsolidatedScope(scope: ProjectionScopeInput): boolean {
  return (
    scope.kind !== "company" &&
    !scope.filters?.companyEntityId &&
    !scope.filters?.constructionEnterpriseId
  );
}

function pairedInternalTransferOffset(
  flowsByKey: ReadonlyMap<string, { inflowCents: bigint; outflowCents: bigint }>
): bigint {
  let paired = 0n;
  for (const entry of flowsByKey.values()) {
    const inflow = nonNegative(entry.inflowCents);
    const outflow = nonNegative(entry.outflowCents);
    paired += inflow < outflow ? inflow : outflow;
  }
  return paired;
}

function outboundLoanOffsetPaidDelta(params: {
  fact: Pick<
    ProjectionFactInput,
    "sourceType" | "factKind" | "evidenceLevel" | "entryKind" | "amountCents" | "sourceSnapshot"
  >;
  payableImpactCount: number;
}): bigint {
  const { fact, payableImpactCount } = params;
  if (
    fact.evidenceLevel === "C" ||
    fact.sourceType !== "payment_execution" ||
    fact.factKind !== "downstream_payment" ||
    payableImpactCount <= 0
  ) {
    return 0n;
  }
  const source = jsonRecord(fact.sourceSnapshot);
  if (jsonText(jsonRecord(source.registeredFunding).openingTreatment) === "included") {
    return 0n;
  }
  const offset = jsonRecord(source.outboundLoanOffset);
  if (jsonText(offset.status) === "reversed") {
    return 0n;
  }
  const offsetAmountCents = jsonMoney(offset.offsetAmountCents);
  if (
    offsetAmountCents === null ||
    offsetAmountCents <= 0n ||
    offsetAmountCents > fact.amountCents
  ) {
    return 0n;
  }
  return fact.entryKind === "reversal" ? -offsetAmountCents : offsetAmountCents;
}

function includesOpeningPaidInSourceReferenceOutflow(sourceType: string): boolean {
  return (
    sourceType === "expense_claim_payment_execution" ||
    sourceType === "expense_claim_execution" ||
    sourceType === "spot_procurement_payment_execution" ||
    sourceType === "payment_execution"
  );
}

function classifyFactOpeningAdjustments(params: {
  fact: ProjectionFactInput;
  scope: ProjectionScopeInput;
  factHasCashImpact: boolean;
  factHasCompanyFundsImpact: boolean;
  matchingImpactCount: number;
  cashNetCents: bigint;
  publicCashNetCents: bigint;
  constructionEnterpriseFundsNetCents: bigint;
  payableSignedCents: bigint;
  payableImpactCount: number;
  confirmedCostSignedCents: bigint;
  confirmedCostImpactCount: number;
  receivableDecreaseSignedCents: bigint;
  receivableDecreaseImpactCount: number;
}): {
  historicalOpeningPaidCents: bigint;
  historicalOpeningExternalPaidCents: bigint;
  historicalOpeningOwnerReceiptsCents: bigint;
  historicalOpeningAffiliateRemittanceOffsetCents: bigint;
  suppressOpeningRemittanceCashOutflow: boolean;
} {
  const zero = {
    historicalOpeningPaidCents: 0n,
    historicalOpeningExternalPaidCents: 0n,
    historicalOpeningOwnerReceiptsCents: 0n,
    historicalOpeningAffiliateRemittanceOffsetCents: 0n,
    suppressOpeningRemittanceCashOutflow: false
  };
  const { fact, scope } = params;
  if (fact.evidenceLevel === "C") return zero;
  const source = jsonRecord(fact.sourceSnapshot);

  // 项目汇总视角（未筛选单一公司或施工企业）下，已含期初的施工企业转我方属于内部调拨：
  // 绝不计入 confirmedProjectOutflowsCents，并记录抵消额以防单边施工企业资金减少导致可用现金蒸发。
  const isProjectConsolidatedScope =
    scope.kind !== "company" &&
    !scope.filters?.companyEntityId &&
    !scope.filters?.constructionEnterpriseId;
  if (
    isProjectConsolidatedScope &&
    fact.sourceType === "project_upstream_fund_fact" &&
    jsonText(source.factType) === "affiliate_remittance_to_company" &&
    jsonText(source.fundOpeningTreatment) === "included_in_opening" &&
    !params.factHasCompanyFundsImpact &&
    params.constructionEnterpriseFundsNetCents !== 0n
  ) {
    return {
      ...zero,
      historicalOpeningAffiliateRemittanceOffsetCents: -params.constructionEnterpriseFundsNetCents,
      suppressOpeningRemittanceCashOutflow: true
    };
  }

  // 其余期初收付归集严格要求该事实本身无任何现金分录且匹配现金净额为 0（避免与物理银行账双扣/双计）。
  if (params.factHasCashImpact || params.cashNetCents !== 0n || params.publicCashNetCents !== 0n) {
    return zero;
  }

  // 自营总包项目期初业主直收（included_in_opening）：对称计入项目累计实收与可用现金基数。
  if (
    fact.sourceType === "project_upstream_fund_fact" &&
    jsonText(source.factType) === "owner_payment_to_company" &&
    jsonText(source.fundOpeningTreatment) === "included_in_opening" &&
    params.receivableDecreaseImpactCount > 0
  ) {
    return {
      ...zero,
      historicalOpeningOwnerReceiptsCents: -params.receivableDecreaseSignedCents
    };
  }

  let openingPaid = 0n;
  // ① 历史合同付款事实（含 4 步简易接管及通用类历史成本，严格排除对上收款）
  if (fact.sourceType === "contract_takeover_historical_payment") {
    const simpleMode =
      jsonText(source.simpleOpeningPaidMode) ??
      jsonText(source.simpleOpeningPaidCorrectionMode) ??
      jsonText(source.mode);
    const isUpward =
      fact.factKind === "fund_movement" ||
      simpleMode === "upward_receivable_offset" ||
      jsonText(source.contractRelationship) === "upward";
    if (!isUpward) {
      if (fact.factKind === "downstream_payment") {
        if (simpleMode === "settlement_payable_offset") {
          let effectiveFact = fact;
          if (fact.entryKind === "original") {
            const totalHistoricalPaidCents = jsonMoney(source.totalHistoricalPaidCents);
            if (
              totalHistoricalPaidCents !== null &&
              totalHistoricalPaidCents > fact.amountCents
            ) {
              effectiveFact = { ...fact, amountCents: totalHistoricalPaidCents };
            }
          }
          openingPaid = signedOpeningFactAmount(effectiveFact);
        } else if (params.payableImpactCount > 0) {
          openingPaid = -params.payableSignedCents;
        } else {
          openingPaid = signedOpeningFactAmount(fact);
        }
      } else if (fact.factKind === "expense" && simpleMode === "generic_historical_cost") {
        if (params.confirmedCostImpactCount > 0) {
          openingPaid = params.confirmedCostSignedCents;
        }
      }
    }
  }
  // ② 费用报销 / 无合同付款执行（已含期初）
  else if (
    (fact.sourceType === "expense_claim_payment_execution" ||
      fact.sourceType === "expense_claim_execution") &&
    (jsonText(source.openingTreatment) === "included_in_opening" ||
      jsonText(jsonRecord(source.registeredFunding).openingTreatment) === "included_in_opening")
  ) {
    openingPaid =
      params.payableImpactCount > 0
        ? -params.payableSignedCents
        : signedOpeningFactAmount(fact);
  }
  // ③ 零星采购付款执行（已含期初）
  else if (
    fact.sourceType === "spot_procurement_payment_execution" &&
    (jsonText(source.openingTreatment) === "included_in_opening" ||
      jsonText(jsonRecord(source.registeredFunding).openingTreatment) === "included_in_opening")
  ) {
    openingPaid =
      params.payableImpactCount > 0
        ? -params.payableSignedCents
        : signedOpeningFactAmount(fact);
  }
  // ④ 线下已付补录（非员工借款且非 post_opening_deduct，即 included_in_opening）
  else if (
    fact.sourceType === "offline_paid_backfill" &&
    fact.factKind !== "employee_loan" &&
    jsonText(source.openingTreatment) !== "post_opening_deduct"
  ) {
    openingPaid =
      params.confirmedCostImpactCount > 0
        ? params.confirmedCostSignedCents
        : signedOpeningFactAmount(fact);
  }
  // ⑤ 历史费用批次 / 历史费用更正（明确已付或部分已付且无资金分录）
  else if (
    fact.sourceType === "history_expense_batch" ||
    fact.sourceType === "history_expense_correction"
  ) {
    const factMeta = jsonRecord(source.fact);
    const valuesMeta = jsonRecord(source.values);
    const originalValuesMeta = jsonRecord(source.originalValues);
    const paymentStatus =
      jsonText(factMeta.paymentStatus) ??
      jsonText(valuesMeta.paymentStatus) ??
      jsonText(originalValuesMeta.paymentStatus) ??
      jsonText(source.paymentStatus);
    if (paymentStatus === "paid") {
      openingPaid =
        params.confirmedCostImpactCount > 0
          ? params.confirmedCostSignedCents
          : (fact.entryKind === "reversal" ? -fact.amountCents : fact.amountCents);
    } else if (paymentStatus === "partially_paid") {
      const explicitPaid =
        jsonMoney(factMeta.paidAmountCents) ??
        jsonMoney(source.paidAmountCents) ??
        jsonYuanAsCents(valuesMeta.paidAmountYuan) ??
        jsonYuanAsCents(originalValuesMeta.paidAmountYuan) ??
        jsonYuanAsCents(source.paidAmountYuan);
      if (explicitPaid !== null) {
        const isNegative =
          params.confirmedCostImpactCount > 0
            ? params.confirmedCostSignedCents < 0n
            : fact.entryKind === "reversal";
        openingPaid = isNegative ? -explicitPaid : explicitPaid;
      } else if (params.confirmedCostImpactCount > 0) {
        openingPaid = params.confirmedCostSignedCents - params.payableSignedCents;
      }
    }
  }
  // ⑥ 历史经营接管下游已付（无资金分录）
  else if (
    fact.sourceType === "operating_takeover" &&
    fact.factKind === "downstream_payment"
  ) {
    openingPaid =
      params.payableImpactCount > 0
        ? -params.payableSignedCents
        : signedOpeningFactAmount(fact);
  }
  // ⑦ 合同付款执行（已含期初，无资金分录；需有匹配分录以排除更正移出截止日后的空分录事实）
  else if (
    fact.sourceType === "payment_execution" &&
    jsonText(jsonRecord(source.registeredFunding).openingTreatment) === "included" &&
    params.matchingImpactCount > 0
  ) {
    openingPaid =
      params.payableImpactCount > 0
        ? -params.payableSignedCents
        : signedOpeningFactAmount(fact);
  }
  // ⑧ 待补合同暂付款执行（已含期初，无现金分录；仅产生 receivable_increase）
  else if (
    fact.sourceType === "temporary_contract_advance_event" &&
    jsonText(source.eventKind) === "execution" &&
    (jsonText(source.openingTreatment) === "included_in_opening" ||
      jsonText(jsonRecord(source.registeredFunding).openingTreatment) === "included_in_opening") &&
    params.matchingImpactCount > 0
  ) {
    openingPaid = signedOpeningFactAmount(fact);
  }

  return {
    ...zero,
    historicalOpeningPaidCents: openingPaid,
    historicalOpeningExternalPaidCents: openingPaid
  };
}

type RestrictionSourceConfig = {
  schema: string;
  rootKey: "reserveId" | "disputeId";
  increaseKind: "necessary_expense_reserve_increase" | "project_disputed_funds_increase";
  decreaseKind: "necessary_expense_reserve_decrease" | "project_disputed_funds_decrease";
  replacementPairs: ReadonlySet<string>;
};

function signedFrozenFundsImpact(
  sourceType: string,
  impactKind: ReducerImpactKind,
  amountCents: bigint,
  projectionSigned: bigint
): bigint {
  if (impactKind === "construction_enterprise_funds_freeze") {
    return sourceType === "clearing_event_version" ? -projectionSigned : amountCents;
  }
  if (impactKind === "construction_enterprise_funds_release") {
    return sourceType === "clearing_event_version" ? -projectionSigned : -amountCents;
  }
  return 0n;
}

const RESTRICTION_SOURCE_CONFIG = new Map<string, RestrictionSourceConfig>([
  [NECESSARY_EXPENSE_RESERVE_SOURCE_TYPE, {
    schema: "project_necessary_expense_reserve_entry/V1",
    rootKey: "reserveId",
    increaseKind: "necessary_expense_reserve_increase",
    decreaseKind: "necessary_expense_reserve_decrease",
    replacementPairs: new Set([
      "confirmed_cost:increase",
      "payable_increase:increase",
      "estimated_clearing_expense:increase",
      "construction_enterprise_funds_freeze:increase",
      "construction_enterprise_funds_freeze:decrease",
      "project_disputed_funds_increase:increase"
    ])
  }],
  [PROJECT_FUND_DISPUTE_SOURCE_TYPE, {
    schema: "project_fund_dispute_entry/V1",
    rootKey: "disputeId",
    increaseKind: "project_disputed_funds_increase",
    decreaseKind: "project_disputed_funds_decrease",
    replacementPairs: new Set([
      "confirmed_cost:increase",
      "payable_increase:increase",
      "estimated_clearing_expense:increase",
      "necessary_expense_reserve_increase:increase",
      "construction_enterprise_funds_freeze:increase",
      "construction_enterprise_funds_freeze:decrease",
      "construction_enterprise_funds_decrease:decrease",
      "company_project_funds_decrease:decrease",
      "inter_subject_balance_increase:increase",
      "inter_subject_balance_decrease:decrease"
    ])
  }]
]);

type RestrictionIntegrity = {
  conflict: boolean;
  notices: string[];
  holderCashBalances: Map<string, bigint>;
  holderByImpactId: Map<string, string>;
};

function validateRestrictionIntegrity(
  input: ReduceOperatingProjectionInput
): RestrictionIntegrity {
  const facts = input.integrityFacts ?? input.facts;
  const notices = new Set<string>(input.restrictionCashContext?.notices ?? []);
  let conflict = input.restrictionCashContext?.conflict ?? false;
  const holderAliasByKey = canonicalHolderAliasMap(input.holderAliases ?? []);
  const validateActiveHolder = input.holderAliases !== undefined;
  const factBySource = new Map(
    facts.map((fact) => [sourceCoordinate(fact.sourceType, fact.sourceBusinessId), fact])
  );
  const restrictionSourceByCoordinate = input.restrictionSources === undefined
    ? null
    : new Map(input.restrictionSources.map((source) => [
        sourceCoordinate(source.sourceType, source.entryId),
        source
      ]));
  const impactById = new Map<string, { fact: ProjectionFactInput; impact: ProjectionImpactInput }>();
  for (const fact of facts) {
    for (const impact of fact.impacts) impactById.set(impact.id, { fact, impact });
  }
  const selectedImpactsByFactId = new Map<string, ProjectionImpactInput[]>();
  const integrityFilters: ProjectionFilters = {
    ...(input.scope.filters?.constructionEnterpriseId
      ? { constructionEnterpriseId: input.scope.filters.constructionEnterpriseId }
      : {}),
    ...(input.scope.filters?.companyEntityId
      ? { companyEntityId: input.scope.filters.companyEntityId }
      : {}),
    ...(input.scope.filters?.counterpartyId
      ? { counterpartyId: input.scope.filters.counterpartyId }
      : {})
  };
  for (const fact of facts) {
    const selected = selectFactImpacts({
      ...input,
      scope: { ...input.scope, filters: integrityFilters }
    }, fact);
    if (selected.factSelected) {
      selectedImpactsByFactId.set(fact.id, selected.matchingImpacts);
    }
  }
  const holderCashBalances = new Map<string, bigint>(
    input.restrictionCashContext?.holderCashBalances ?? []
  );
  const holderByImpactId = new Map<string, string>();
  const restrictionByHolder = new Map<string, bigint>();
  const restrictionByProject = new Map<string, bigint>();
  const adjustedByOriginal = new Map<string, bigint>();
  const replacementByTarget = new Map<string, bigint>();

  const mark = (notice: string) => {
    conflict = true;
    notices.add(notice);
  };
  const canonicalHolder = (fact: ProjectionFactInput, impact: ProjectionImpactInput,
    expectedKind: "construction_enterprise" | "participating_company") =>
    resolveCanonicalHolder(fact, impact, expectedKind, holderAliasByKey, validateActiveHolder);

  if (!input.restrictionCashContext) for (const fact of facts) {
    for (const impact of fact.impacts) {
      if (fact.evidenceLevel === "C") continue;
      const signed = signedAmount(impact);
      if (signed === null) continue;
      const expectedKind = impact.impactKind === "construction_enterprise_funds_increase" ||
        impact.impactKind === "construction_enterprise_funds_decrease"
        ? "construction_enterprise" as const
        : impact.impactKind === "company_project_funds_increase" ||
            impact.impactKind === "company_project_funds_decrease"
          ? "participating_company" as const
          : null;
      if (!expectedKind) continue;
      const holder = canonicalHolder(fact, impact, expectedKind);
      if (!holder) {
        mark("实际项目资金缺少可核验的持有主体，资金完整性冲突。");
        continue;
      }
      holderByImpactId.set(impact.id, holder);
      holderCashBalances.set(holder, (holderCashBalances.get(holder) ?? 0n) + signed);
    }
  }

  for (const fact of facts) {
    const selectedImpacts = selectedImpactsByFactId.get(fact.id);
    if (!selectedImpacts) continue;
    const config = RESTRICTION_SOURCE_CONFIG.get(fact.sourceType);
    if (!config) continue;
    const source = jsonRecord(fact.sourceSnapshot);
    const impacts = selectedImpacts.filter((impact) =>
      impact.impactKind === config.increaseKind || impact.impactKind === config.decreaseKind
    );
    const impact = impacts.length === 1 ? impacts[0]! : null;
    const entryKind = jsonText(source.entryKind);
    const sourceAmount = jsonMoney(source.amountCents);
    const holder = jsonRecord(source.fundHolder);
    const holderKind = jsonText(holder.kind);
    const holderId = jsonText(holder.id);
    const sourceFingerprint = jsonText(source.fingerprint);
    const sourceEntryId = jsonText(source.entryId);
    const rootId = jsonText(source[config.rootKey]);
    const sourceVersion = jsonText(source.sourceVersion);
    const expectedDirection = entryKind === "establish" || entryKind === "increase"
      ? "increase"
      : entryKind === "release" || entryKind === "technical_reversal"
        ? "decrease"
        : null;
    const expectedKind = entryKind === "release" ? config.decreaseKind : config.increaseKind;
    const snapshot = jsonRecord(impact?.impactSnapshot);
    const expectedImpactEntryId = entryKind === "technical_reversal"
      ? jsonText(source.adjustsEntryId)
      : sourceEntryId;
    const expectedImpactFingerprint = entryKind === "technical_reversal"
      ? jsonText(source.adjustsEntryFingerprint)
      : sourceFingerprint;
    const holderType = holderKind === "construction_enterprise" || holderKind === "participating_company"
      ? holderKind
      : null;
    const canonical = impact && holderType
      ? canonicalHolder(fact, impact, holderType)
      : null;
    const authoritativeSource = restrictionSourceByCoordinate?.get(
      sourceCoordinate(fact.sourceType, fact.sourceBusinessId)
    );
    const sourceReplacements = replacementSnapshot(source.replacementImpacts);
    const authoritativeContractValid = restrictionSourceByCoordinate === null || Boolean(
      authoritativeSource &&
      authoritativeSource.projectId === fact.projectId &&
      authoritativeSource.status === "confirmed" &&
      authoritativeSource.confirmedAt !== null &&
      authoritativeSource.confirmedAt === fact.confirmedAt &&
      jsonText(source.confirmedAt) === authoritativeSource.confirmedAt &&
      authoritativeSource.sourceVersion === fact.sourceVersion &&
      authoritativeSource.entryKind === entryKind &&
      (authoritativeSource.adjustsEntryId ?? null) === (jsonText(source.adjustsEntryId) ?? null) &&
      authoritativeSource.amountCents === fact.amountCents &&
      authoritativeSource.evidenceLevel === fact.evidenceLevel &&
      authoritativeSource.fingerprint === sourceFingerprint &&
      authoritativeSource.rootId === rootId &&
      authoritativeSource.businessCode === fact.sourceBusinessCode &&
      authoritativeSource.economicIdentityKey === source.economicIdentityKey &&
      authoritativeSource.sourceIdentityKey === source.sourceIdentityKey &&
      authoritativeSource.fundHolderKind === holderKind &&
      authoritativeSource.fundHolderId === holderId &&
      sourceReplacements !== null &&
      sameReplacementSet(authoritativeSource.replacements, sourceReplacements)
    );
    const ledgerContractValid = Boolean(
      impact &&
      rootId &&
      sourceEntryId === fact.sourceBusinessId &&
      source.schema === config.schema &&
      source.businessCode === fact.sourceBusinessCode &&
      sourceVersion === String(fact.sourceVersion) &&
      sourceAmount !== null &&
      sourceAmount === fact.amountCents &&
      sourceAmount === impact.amountCents &&
      source.evidenceLevel === fact.evidenceLevel &&
      sourceFingerprint &&
      expectedDirection &&
      impact.direction === expectedDirection &&
      impact.impactKind === expectedKind &&
      impact.subjectRole === "fund_holder" &&
      impact.subjectKind === holderKind &&
      impact.subjectId === holderId &&
      snapshot.entryId === expectedImpactEntryId &&
      snapshot.fingerprint === expectedImpactFingerprint &&
      snapshot.economicIdentityKey === source.economicIdentityKey &&
      snapshot.sourceIdentityKey === source.sourceIdentityKey &&
      fact.entryKind === (entryKind === "technical_reversal" ? "reversal" : "original") &&
      authoritativeContractValid
    );
    if (!ledgerContractValid) {
      mark("必要费用准备或一般争议资金的来源快照与经营账记录不一致，限制金额完整性冲突。");
      continue;
    }
    if (!canonical) {
      mark("资金限制的持有主体在基准日无有效档案，限制金额完整性冲突。");
      continue;
    }
    const signed = signedAmount(impact!);
    if (signed === null) {
      mark("资金限制方向无法核验，限制金额完整性冲突。");
      continue;
    }
    const holderRestrictionKey = `${fact.sourceType}\u0000${canonical}`;
    restrictionByHolder.set(
      holderRestrictionKey,
      (restrictionByHolder.get(holderRestrictionKey) ?? 0n) + signed
    );
    const projectRestrictionKey = `${fact.sourceType}\u0000${fact.projectId}`;
    restrictionByProject.set(
      projectRestrictionKey,
      (restrictionByProject.get(projectRestrictionKey) ?? 0n) + signed
    );

    const adjustsEntryId = jsonText(source.adjustsEntryId);
    if (entryKind === "release" || entryKind === "technical_reversal") {
      const original = adjustsEntryId
        ? factBySource.get(sourceCoordinate(fact.sourceType, adjustsEntryId))
        : null;
      const originalSource = jsonRecord(original?.sourceSnapshot);
      const originalFingerprint = jsonText(originalSource.fingerprint);
      if (
        !original ||
        original.projectId !== fact.projectId ||
        jsonText(originalSource[config.rootKey]) !== rootId ||
        !["establish", "increase"].includes(jsonText(originalSource.entryKind) ?? "") ||
        (entryKind === "technical_reversal" && (
          original.amountCents !== fact.amountCents ||
          fact.adjustsFactId !== original.id ||
          jsonText(source.adjustsEntryFingerprint) !== originalFingerprint
        ))
      ) {
        mark("资金限制的释放或技术冲销未与原确认分录闭合，限制金额完整性冲突。");
      } else {
        const adjustedKey = `${fact.sourceType}\u0000${adjustsEntryId}`;
        adjustedByOriginal.set(
          adjustedKey,
          (adjustedByOriginal.get(adjustedKey) ?? 0n) + fact.amountCents
        );
        if ((adjustedByOriginal.get(adjustedKey) ?? 0n) > original.amountCents) {
          mark("资金限制的累计释放或冲销超过原确认金额，限制金额完整性冲突。");
        }
      }
    }

    const replacements = replacementSnapshot(source.replacementImpacts);
    if (replacements === null || (replacements.length > 0 && entryKind !== "release")) {
      mark("资金限制的替代关系格式或生命周期不正确，限制金额完整性冲突。");
      continue;
    }
    const replacementTotal = replacements.reduce((sum, replacement) => sum + replacement.amountCents, 0n);
    if (replacementTotal > fact.amountCents) {
      mark("资金限制的替代金额超过释放金额，限制金额完整性冲突。");
    }
    for (const replacement of replacements) {
      const target = impactById.get(replacement.operatingImpactEntryId);
      if (
        !target ||
        target.fact.projectId !== fact.projectId ||
        target.fact.sourceType === fact.sourceType ||
        !config.replacementPairs.has(`${target.impact.impactKind}:${target.impact.direction}`) ||
        replacement.amountCents > target.impact.amountCents
      ) {
        mark("资金限制引用的替代正式影响不合格，限制金额完整性冲突。");
        continue;
      }
      replacementByTarget.set(
        replacement.operatingImpactEntryId,
        (replacementByTarget.get(replacement.operatingImpactEntryId) ?? 0n) + replacement.amountCents
      );
      if ((replacementByTarget.get(replacement.operatingImpactEntryId) ?? 0n) > target.impact.amountCents) {
        mark("同一正式影响被重复或超额用于解除资金限制，限制金额完整性冲突。");
      }
    }
  }

  if ([...restrictionByHolder.values(), ...restrictionByProject.values()].some((value) => value < 0n)) {
    mark("资金限制在持有主体或项目口径出现负余额，限制金额完整性冲突。");
  }
  const activeRestrictionByCanonicalHolder = new Map<string, bigint>();
  for (const [key, amount] of restrictionByHolder) {
    const canonicalHolderKey = key.slice(key.indexOf("\u0000") + 1);
    activeRestrictionByCanonicalHolder.set(
      canonicalHolderKey,
      (activeRestrictionByCanonicalHolder.get(canonicalHolderKey) ?? 0n) + amount
    );
  }
  for (const [holderKey, amount] of activeRestrictionByCanonicalHolder) {
    if (amount > nonNegative(holderCashBalances.get(holderKey) ?? 0n)) {
      mark("基准日有效资金限制超过同一持有主体可证明的项目现金，限制金额完整性冲突。");
    }
  }
  return { conflict, notices: [...notices], holderCashBalances, holderByImpactId };
}

function holderAliasKey(projectId: string, kind: string, id: string): string {
  return `${projectId}\u0000${kind}\u0000${id}`;
}

function resolveCanonicalHolder(
  fact: ProjectionFactInput,
  impact: ProjectionImpactInput,
  expectedKind: "construction_enterprise" | "participating_company",
  aliases: ReadonlyMap<string, string>,
  validateHolder: boolean
): string | null {
  if (fact.sourceType === "payment_execution_refund" && expectedKind === "participating_company" &&
      fact.syntheticRefundOwner?.companyEntityId && impact.subjectKind === expectedKind &&
      impact.subjectId === fact.syntheticRefundOwner.companyEntityId) {
    return holderAliasKey(fact.projectId, expectedKind, fact.syntheticRefundOwner.companyEntityId);
  }
  const resolve = (id: string) => {
    const raw = holderAliasKey(fact.projectId, expectedKind, id);
    return aliases.get(raw) ?? (validateHolder ? null : raw);
  };
  if (impact.subjectKind || impact.subjectId) {
    return impact.subjectKind === expectedKind && impact.subjectId ? resolve(impact.subjectId) : null;
  }
  const candidates = new Set<string>();
  for (const subject of fact.subjectReferences ?? []) {
    if (subject.kind !== expectedKind || !subject.id) continue;
    const holder = resolve(subject.id);
    if (holder) candidates.add(holder);
  }
  if (expectedKind === "construction_enterprise" && fact.affiliateBusinessPartyVersionId) {
    const holder = resolve(fact.affiliateBusinessPartyVersionId);
    if (holder) candidates.add(holder);
  }
  return candidates.size === 1 ? [...candidates][0]! : null;
}

function canonicalHolderAliasMap(
  aliases: ProjectionHolderAliasInput[],
  maxAliases = Infinity
): Map<string, string> {
  const canonical = new Map<string, string>();
  const ordered = [...aliases].sort((left, right) => {
    const leftKey = holderAliasKey(left.projectId, left.kind, left.id);
    const rightKey = holderAliasKey(right.projectId, right.kind, right.id);
    return leftKey.localeCompare(rightKey) || left.canonicalId.localeCompare(right.canonicalId);
  });
  for (const alias of ordered) {
    const aliasKey = holderAliasKey(alias.projectId, alias.kind, alias.id);
    const canonicalKey = holderAliasKey(alias.projectId, alias.kind, alias.canonicalId);
    const existing = canonical.get(aliasKey);
    if (existing && existing !== canonicalKey) {
      throw new ProjectionResourceBudgetExceededError();
    }
    canonical.set(aliasKey, canonicalKey);
  }
  if (canonical.size > maxAliases) {
    throw new ProjectionResourceBudgetExceededError();
  }
  return canonical;
}

function sourceCoordinate(sourceType: string, sourceBusinessId: string): string {
  return `${sourceType}\u0000${sourceBusinessId}`;
}

function jsonRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export function contractKeyFromSnapshot(snapshot: unknown): string | null {
  const source = jsonRecord(snapshot);
  return (
    jsonText(source.contractId) ??
    jsonText(source.contractLedgerId) ??
    jsonText(source.affiliateCompanyContractId)
  );
}

function jsonText(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function jsonMoney(value: unknown): bigint | null {
  if (typeof value !== "string" || !/^(0|[1-9]\d*)$/.test(value)) return null;
  return BigInt(value);
}

function replacementSnapshot(value: unknown): Array<{
  operatingImpactEntryId: string;
  amountCents: bigint;
}> | null {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const parsed = value.map((item) => {
    const record = jsonRecord(item);
    const operatingImpactEntryId = jsonText(record.operatingImpactEntryId);
    const amountCents = jsonMoney(record.amountCents);
    return operatingImpactEntryId && amountCents !== null && amountCents > 0n
      ? { operatingImpactEntryId, amountCents }
      : null;
  });
  return parsed.every((item): item is NonNullable<typeof item> => item !== null)
    ? parsed
    : null;
}

function sameReplacementSet(
  left: Array<{ operatingImpactEntryId: string; amountCents: bigint }>,
  right: Array<{ operatingImpactEntryId: string; amountCents: bigint }>
): boolean {
  const coordinate = (value: { operatingImpactEntryId: string; amountCents: bigint }) =>
    `${value.operatingImpactEntryId}\u0000${value.amountCents.toString()}`;
  const leftCoordinates = left.map(coordinate).sort();
  const rightCoordinates = right.map(coordinate).sort();
  return leftCoordinates.length === rightCoordinates.length &&
    leftCoordinates.every((value, index) => value === rightCoordinates[index]);
}

function sourceTypeLabel(sourceType: string): string {
  return SOURCE_TYPE_LABELS[sourceType] ?? "其他正式来源";
}

function factKindLabel(factKind: string): string {
  return OPERATING_FACT_KIND_LABELS[factKind as OperatingFactKind] ?? "其他经营事实";
}

function impactKindLabel(impactKind: string): string {
  if (impactKind === "public_cash_funds_increase") return "公共现金项目资金增加";
  return OPERATING_IMPACT_KIND_LABELS[impactKind as OperatingImpactKind] ?? "未知经营影响";
}

function sourceReferenceIds(snapshot: unknown): string[] {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return [];
  const record = snapshot as Record<string, unknown>;
  const keys = [
    "paymentRequestId",
    "paymentId",
    "expenseClaimId",
    "sourceExpenseClaimId",
    "projectExpenseRequestId",
    "fundMovementId",
    "reserveId",
    "disputeId"
  ];
  return Array.from(new Set(keys
    .map((key) => record[key])
    .filter((value): value is string => typeof value === "string" && value.length > 0)));
}

function factMatchesSubject(
  fact: ProjectionFactInput | ProjectionV2FactInput,
  impact: ProjectionImpactInput | ProjectionV2ImpactInput,
  kind: string,
  id: string
): boolean {
  if (impact.subjectKind || impact.subjectId) {
    if (impact.subjectKind === kind && impact.subjectId === id) return true;
    if (!["counterparty", "downstream_counterparty", "owner"].includes(kind)) {
      return false;
    }
  }
  if (kind === "construction_enterprise" && fact.affiliateBusinessPartyVersionId === id) {
    return true;
  }
  return fact.subjectReferences?.some((subject) => subject.kind === kind && subject.id === id) ?? false;
}

function matchesFilters(
  fact: ProjectionFactInput | ProjectionV2FactInput,
  impact: ProjectionImpactInput | ProjectionV2ImpactInput,
  filters: ProjectionFilters | undefined,
  constructionEnterpriseSubjectIds: string[] | undefined,
  companyEntityVersionIds: string[] | undefined
): boolean {
  if (impact.numericProtocolVersion === 2 && impact.projectedCostYuan === null) return false;
  if (!filters) return true;
  // 应付按原债务人筛选。公共现金成本切片按获确认的承担公司筛选。
  const selectedCostCompany = impact.numericProtocolVersion === 2 && impact.projectedCostYuan !== undefined
    ? impact.costBearingSlices?.[0]?.companyEntityVersionId : undefined;
  const ownershipImpact = ["payable_increase", "payable_decrease"].includes(impact.impactKind) && fact.debtorSubject
    ? { ...impact, subjectKind: fact.debtorSubject.kind, subjectId: fact.debtorSubject.id }
    : selectedCostCompany ? { ...impact, subjectKind: "participating_company", subjectId: selectedCostCompany } : impact;
  if (
    (impact.impactKind === "public_cash_funds_decrease" ||
      impact.impactKind === "public_cash_funds_increase") &&
    (filters.companyEntityId || filters.constructionEnterpriseId)
  ) {
    return false;
  }
  if (filters.contractRelationship && operatingContractRelationship(fact.sourceType, fact.sourceSnapshot) !== filters.contractRelationship) return false;
  if (filters.sourceType && fact.sourceType !== filters.sourceType &&
      !(filters.sourceType === "payment_execution" && fact.sourceType === "payment_execution_refund")) return false;
  if (filters.costCategoryCode && impact.costCategoryCode !== filters.costCategoryCode) return false;
  if (filters.constructionEnterpriseId && ![
    filters.constructionEnterpriseId,
    ...(constructionEnterpriseSubjectIds ?? [])
  ].some((enterpriseSubjectId) =>
    factMatchesSubject(fact, ownershipImpact, "construction_enterprise", enterpriseSubjectId)
  )) {
    return false;
  }
  if (filters.companyEntityId && ![
    filters.companyEntityId,
    ...(companyEntityVersionIds ?? [])
  ].some((companySubjectId) =>
    factMatchesSubject(fact, ownershipImpact, "participating_company", companySubjectId) ||
    (["inter_subject_balance_increase","inter_subject_balance_decrease"].includes(impact.impactKind) && fact.debtorSubject?.kind === "participating_company" && fact.debtorSubject.id === companySubjectId)
  )) {
    return false;
  }
  if (filters.companyEntityId) {
    const ids = [filters.companyEntityId, ...(companyEntityVersionIds ?? [])];
    if (["payable_increase", "payable_decrease"].includes(impact.impactKind) && fact.debtorSubject &&
      (fact.debtorSubject.kind !== "participating_company" || !ids.includes(fact.debtorSubject.id))) return false;
    if (["receivable_increase", "receivable_decrease"].includes(impact.impactKind) && impact.subjectKind &&
      (impact.subjectKind !== "participating_company" || !ids.includes(impact.subjectId ?? ""))) return false;
  }
  if (filters.counterpartyId &&
      !factMatchesSubject(fact, impact, "downstream_counterparty", filters.counterpartyId) &&
      !factMatchesSubject(fact, impact, "owner", filters.counterpartyId) &&
      !factMatchesSubject(fact, impact, "counterparty", filters.counterpartyId)) {
    return false;
  }
  return true;
}

function selectFactImpacts(
  input: ReduceOperatingProjectionInput,
  fact: ProjectionFactInput
): { factSelected: boolean; matchingImpacts: ProjectionImpactInput[] } {
  const matchingImpacts = fact.impacts.filter((impact) =>
    matchesFilters(
      fact,
      impact,
      input.scope.filters,
      input.constructionEnterpriseSubjectIds,
      input.companyEntityVersionIds
    )
  );
  const hasImpactFilter = Boolean(
    input.scope.filters?.costCategoryCode ||
    input.scope.filters?.constructionEnterpriseId ||
    input.scope.filters?.companyEntityId ||
    input.scope.filters?.counterpartyId
  );
  return {
    matchingImpacts,
    factSelected: matchingImpacts.length > 0 || (
      !hasImpactFilter &&
      (!input.scope.filters?.sourceType || input.scope.filters.sourceType === fact.sourceType)
    )
  };
}

function riskCompleteness(risks: ProjectionRiskInput[]): ProjectionRiskInput["relationshipCompleteness"] {
  if (risks.some((risk) => risk.relationshipCompleteness === "integrity_conflict")) {
    return "integrity_conflict";
  }
  if (risks.some((risk) => risk.relationshipCompleteness === "legacy_unmodeled")) {
    return "legacy_unmodeled";
  }
  if (risks.some((risk) => risk.relationshipCompleteness === "coverage_incomplete")) {
    return "coverage_incomplete";
  }
  return "complete";
}

function relationshipCompletenessLabel(
  value: ProjectionRiskInput["relationshipCompleteness"]
): string {
  if (value === "complete") return "对账关系完整";
  if (value === "coverage_incomplete") return "仍有未覆盖待核对关系";
  if (value === "legacy_unmodeled") return "存在旧制未建模关系";
  return "对账或限制关系完整性冲突";
}

function clearingRiskStatusLabel(
  value: ProjectionRiskInput["items"][number]["status"]
): string {
  if (value === "open") return "待核对";
  if (value === "partially_resolved") return "部分已核定";
  if (value === "resolved") return "已核定";
  return "定义反向待纠正";
}

type StreamingFactState = {
  fact: ProjectionFactInput;
  selected: boolean;
  integritySelected: boolean;
  factHasCashImpact: boolean;
  factHasCompanyFundsImpact: boolean;
  hasInternalTransferCashImpact: boolean;
  matchingImpactCount: number;
  matchingSignedImpactCents: bigint;
  cashNetCents: bigint;
  publicCashNetCents: bigint;
  constructionEnterpriseFundsNetCents: bigint;
  downstreamExternalCashNetCents: bigint;
  payableSignedCents: bigint;
  payableImpactCount: number;
  confirmedCostSignedCents: bigint;
  confirmedCostImpactCount: number;
  receivableDecreaseSignedCents: bigint;
  receivableDecreaseImpactCount: number;
  crossSourceDuplicate: boolean;
  restrictionImpacts: ProjectionImpactInput[];
};

type SettlementProjectionCandidate = Pick<
  ProjectionFactInput, "id" | "projectId" | "sourceType" | "sourceSnapshot"
> & { amountCents: bigint | null; amountYuan?: string | null };

interface SettlementProjectionDeduplication {
  suppressedFactIds: ReadonlySet<string>;
  uncertainFactIds: ReadonlySet<string>;
  notices: readonly string[];
  moneyComplete: boolean;
}

/** Keeps only the coordinates needed to decide a whole contract/period bucket. */
export class SettlementProjectionCandidates {
  private readonly buckets = new Map<string, {
    first: { sourceType: string; signedAmountUnits: bigint | null };
    ids: string[];
    otherSource?: { signedAmountUnits: bigint | null; period: string };
  }>();

  add(fact: SettlementProjectionCandidate): void {
    const identity = settlementEconomicIdentity(fact.sourceType, fact.sourceSnapshot);
    if (!identity) return;
    const snapshot = jsonRecord(fact.sourceSnapshot);
    const decreasing = snapshot.effectDirection === "decrease" ||
      (typeof snapshot.amountCents === "string" && /^-\d+$/.test(snapshot.amountCents));
    const amountYuan = fact.amountYuan;
    const signedAmountUnits = fact.amountCents !== null
      ? (decreasing ? -fact.amountCents : fact.amountCents) * 100n
      : typeof amountYuan === "string" && /^\d+\.\d{4}$/u.test(amountYuan) &&
          (snapshot.signedAmountYuan === amountYuan || snapshot.signedAmountYuan === `-${amountYuan}`)
        ? BigInt(snapshot.signedAmountYuan.replace(".", ""))
        : null;
    const key = `${fact.projectId}\u0000${settlementDedupKey(identity)}`;
    const bucket = this.buckets.get(key);
    if (!bucket) {
      this.buckets.set(key, {
        first: { sourceType: fact.sourceType, signedAmountUnits },
        ids: [fact.id]
      });
      return;
    }
    bucket.ids.push(fact.id);
    if (bucket.first.sourceType !== fact.sourceType && !bucket.otherSource) {
      bucket.otherSource = { signedAmountUnits, period: identity.period };
    }
  }

  resolve(): SettlementProjectionDeduplication {
    const suppressedFactIds = new Set<string>();
    const uncertainFactIds = new Set<string>();
    const notices = new Set<string>();
    for (const { first, ids, otherSource } of this.buckets.values()) {
      if (!otherSource) continue;
      if (ids.length > 2) {
        for (const id of ids) uncertainFactIds.add(id);
        notices.add("同一合同期次存在多来源且有多笔结算，无法确定对应关系。请核对原结算单后确认金额汇总。");
      } else if (first.signedAmountUnits === null || first.signedAmountUnits !== otherSource.signedAmountUnits) {
        for (const id of ids) uncertainFactIds.add(id);
        notices.add("同一合同期次的多来源结算金额不一致或缺失，请核对原结算单后确认金额汇总。");
      } else {
        suppressedFactIds.add(ids[1]!);
        notices.add(
          `同一合同期次「${otherSource.period}」存在多来源结算，已按一次计入成本；请核对原结算单。`
        );
      }
    }
    return { suppressedFactIds, uncertainFactIds, notices: [...notices], moneyComplete: uncertainFactIds.size === 0 };
  }
}

class SettlementProjectionUncertainty {
  readonly impactKinds = new Set<OperatingImpactKind>();
  readonly relationshipImpacts = new Set<string>();
  readonly contractSettlements = new Set<string>();
  readonly costCompanies = new Set<string>();
  unattributedCost = false;
  publicCashCost = false;

  addImpact(fact: ProjectionFactInput | ProjectionV2FactInput, kind: OperatingImpactKind): void {
    this.impactKinds.add(kind);
    const relationship = operatingContractRelationship(fact.sourceType, fact.sourceSnapshot);
    this.relationshipImpacts.add(`${relationship}:${kind}`);
    if (fact.factKind === "downstream_settlement" && (kind === "payable_increase" || kind === "payable_decrease")) {
      const contractKey = contractKeyFromSnapshot(fact.sourceSnapshot);
      if (contractKey) this.contractSettlements.add(contractKey);
    }
  }

  addCostBearing(bearing: ReturnType<typeof foldCostBearing>): void {
    this.unattributedCost ||= bearing.unassigned !== 0n;
    this.publicCashCost ||= bearing.cash !== 0n;
  }
}

/**
 * Bounded aggregate reducer used by the authenticated API reader. A database
 * fact page is registered, its impact pages are folded immediately, and the
 * page is then released. Only aggregate values and the minimum restriction
 * coordinates needed for fail-closed validation survive between pages.
 */
export class OperatingProjectionStreamAccumulator {
  private readonly decimalFacts = new Map<string, {
    fact: ProjectionV2FactInput;
    impactCount: number;
    selected: boolean;
    reimbursement?: { source: ExactReimbursementSource; seen: Set<string> };
    signedSettlement?: { source: SignedSettlementSource; seen: Set<string> };
  }>();
  private readonly decimalSeed: ProjectionDecimalSeed = { sourceGroups: {}, count: 0, retroactiveFactCount: 0, commitment: { amountYuan: "0.0000", knownSubtotalYuan: "0.0000", unknownCount: 0 }, relationships: {}, evidence: { A: { count: 0, knownSubtotalYuan: "0.0000", unknownCount: 0 }, B: { count: 0, knownSubtotalYuan: "0.0000", unknownCount: 0 }, C: { count: 0, knownSubtotalYuan: "0.0000", unknownCount: 0 } } };

  private addDecimalImpact(fact: ProjectionV2FactInput, impact: ProjectionV2ImpactInput) {
    if (fact.sourceType === SIGNED_SETTLEMENT_SOURCE) {
      const state = this.decimalFacts.get(fact.id)!;
      const { source, seen } = state.signedSettlement!;
      const value = validateSignedSettlementImpact(fact, impact, source, seen);
      state.impactCount += 1;
      if (this.context.settlementDeduplication?.suppressedFactIds.has(fact.id) ||
        !matchesFilters(fact, impact, this.context.scope.filters, this.context.constructionEnterpriseSubjectIds, this.context.companyEntityVersionIds)) return;
      foldSignedSettlementImpact(this.decimalSeed.signedSettlement ??= newSignedSettlementTotals(), fact, impact, source, value,
        this.context.settlementDeduplication?.uncertainFactIds.has(fact.id) ? this.settlementUncertainty : undefined,
        this.holderAliasByKey);
      const group = this.decimalSeed.sourceGroups[SIGNED_SETTLEMENT_SOURCE] ?? { count: 0, impactCount: 0, amountYuan: "0.0000", knownSubtotalYuan: "0.0000", unknownCount: 0 };
      if (!state.selected) group.count += 1;
      state.selected = true;
      group.impactCount = (group.impactCount ?? 0) + 1;
      group.knownSubtotalYuan = sumProjectionYuan([group.knownSubtotalYuan, value.signedAmountYuan])!;
      group.amountYuan = group.knownSubtotalYuan;
      this.decimalSeed.sourceGroups[SIGNED_SETTLEMENT_SOURCE] = group;
      return;
    }
    if (fact.sourceType === OWNER_SETTLEMENT_SOURCE) {
      const signed = signedOwnerSettlementImpact(fact, impact);
      const state = this.decimalFacts.get(fact.id)!;
      state.impactCount += 1;
      if (!matchesFilters(fact, impact, this.context.scope.filters, this.context.constructionEnterpriseSubjectIds, this.context.companyEntityVersionIds)) return;
      state.selected = true;
      this.decimalSeed.ownerSettlement ??= { incomeYuan: "0.0000", receivableYuan: "0.0000" };
      addOwnerSettlementImpact(this.decimalSeed.ownerSettlement, impact, signed);
      return;
    }
    if (fact.sourceType === EXPENSE_CLAIM_APPROVAL_SOURCE_TYPE) {
      const state = this.decimalFacts.get(fact.id)!;
      const reimbursement = state.reimbursement!;
      const value = exactReimbursementImpact(fact, impact, reimbursement.source, reimbursement.seen);
      state.impactCount += 1;
      if (!matchesFilters(fact, impact, this.context.scope.filters, this.context.constructionEnterpriseSubjectIds, this.context.companyEntityVersionIds)) return;
      const group = this.decimalSeed.sourceGroups[EXPENSE_CLAIM_APPROVAL_SOURCE_TYPE] ?? { count: 0, impactCount: 0, amountYuan: "0.0000", knownSubtotalYuan: "0.0000", unknownCount: 0 };
      if (!state.selected) group.count += 1;
      state.selected = true;
      group.impactCount = (group.impactCount ?? 0) + 1;
      group.knownSubtotalYuan = sumProjectionYuan([group.knownSubtotalYuan, impact.projectedCostYuan ?? impact.amountYuan])!;
      group.amountYuan = group.knownSubtotalYuan;
      this.decimalSeed.sourceGroups[EXPENSE_CLAIM_APPROVAL_SOURCE_TYPE] = group;
      if ("costYuan" in value) {
        this.decimalSeed.confirmedCostYuan = sumProjectionYuan([this.decimalSeed.confirmedCostYuan ?? "0.0000", value.costYuan])!;
        foldExactCostAttribution(this.decimalSeed.reimbursementAttribution ??= newExactCostAttribution(), fact, impact, value.costYuan, this.holderAliasByKey);
      } else {
        this.decimalSeed.reimbursementPayableCents = (this.decimalSeed.reimbursementPayableCents ?? 0n) + value.payableCents;
      }
      return;
    }
    if (fact.sourceType === CONTRACT_WORK_COMPLETION_SOURCE) {
      const amount = contractWorkCompletionCost(fact, impact);
      const state = this.decimalFacts.get(fact.id)!;
      state.impactCount += 1;
      if (!matchesFilters(fact, impact, this.context.scope.filters, this.context.constructionEnterpriseSubjectIds, this.context.companyEntityVersionIds)) return;
      state.selected = true;
      this.decimalSeed.confirmedCostYuan = sumProjectionYuan([this.decimalSeed.confirmedCostYuan ?? "0.0000", amount])!;
      const group = this.decimalSeed.sourceGroups[CONTRACT_WORK_COMPLETION_SOURCE] ?? { count: 0, amountYuan: "0.0000", knownSubtotalYuan: "0.0000", unknownCount: 0 };
      const total = sumProjectionYuan([group.knownSubtotalYuan, amount])!;
      this.decimalSeed.sourceGroups[CONTRACT_WORK_COMPLETION_SOURCE] = { ...group, count: group.count + 1, amountYuan: total, knownSubtotalYuan: total };
      return;
    }
    const amount = normalizeBusinessAmount(fact.amountYuan);
    if (fact.sourceType === "contract_economic_review" && (amount === null || amount === "0.0000")) throw new Error("履约复核调整必须保留已确认非零金额");
    if (fact.sourceType === CONTRACT_SIGNED_CHANGE_SOURCE_TYPE && (amount === null || amount === "0.0000")) throw new Error("合同补充协议调整必须保留已确认非零金额");
    if (!["contract_version", CONTRACT_SIGNED_CHANGE_SOURCE_TYPE, "contract_economic_review"].includes(fact.sourceType) || fact.factKind !== "downstream_contract" || fact.amountCents !== null || impact.numericProtocolVersion !== 2 || impact.amountCents !== null || impact.amountYuan !== amount || impact.impactKind !== "contract_commitment_reference" || !EVIDENCE_LEVEL_SET.has(fact.evidenceLevel) || (amount === null ? impact.direction !== "notice" : !["increase", "decrease"].includes(impact.direction))) throw new Error("分页经营读取遇到不一致的新版合同承诺");
    const state = this.decimalFacts.get(fact.id)!;
    state.impactCount += 1;
    if (state.impactCount !== 1) throw new Error("新版合同承诺存在重复影响");
    if (!matchesFilters(fact, impact, this.context.scope.filters, this.context.constructionEnterpriseSubjectIds, this.context.companyEntityVersionIds)) return;
    state.selected = true;
    const signed = amount === null ? null : impact.direction === "decrease" && amount !== "0.0000" ? `-${amount}` : amount;
    const add = (target: ProjectionYuanSummary, value: string | null) => { if (value === null) target.unknownCount += 1; else target.knownSubtotalYuan = sumProjectionYuan([target.knownSubtotalYuan, value])!; target.amountYuan = target.unknownCount ? null : target.knownSubtotalYuan; };
    add(this.decimalSeed.commitment, signed);
    const sourceType = fact.sourceType === "contract_economic_review"
      ? "contract_economic_review"
      : fact.sourceType === CONTRACT_SIGNED_CHANGE_SOURCE_TYPE
        ? CONTRACT_SIGNED_CHANGE_SOURCE_TYPE
        : "contract_version";
    const group = this.decimalSeed.sourceGroups[sourceType] ?? { count: 0, amountYuan: "0.0000", knownSubtotalYuan: "0.0000", unknownCount: 0 };
    group.count += 1;
    add(group, signed);
    this.decimalSeed.sourceGroups[sourceType] = group;
    const relationship = operatingContractRelationship(fact.sourceType, fact.sourceSnapshot);
    const relation = this.decimalSeed.relationships[relationship] ?? { amountYuan: "0.0000", knownSubtotalYuan: "0.0000", unknownCount: 0 };
    add(relation, signed);
    this.decimalSeed.relationships[relationship] = relation;
  }

  private readonly relationshipTotals = new Map<string, bigint>();
  private readonly totals = new Map<ReducerImpactKind, bigint>();
  private readonly evidence = {
    A: { factCount: 0, amountCents: 0n },
    B: { factCount: 0, amountCents: 0n },
    C: { factCount: 0, amountCents: 0n }
  } satisfies Record<EvidenceLevel, { factCount: number; amountCents: bigint }>;
  private readonly sourceGroups = new Map<string, {
    factCount: number;
    impactCount: number;
    signedImpactCents: bigint;
  }>();
  private readonly selectedHolderCashBalances = new Map<string, bigint>();
  private readonly holderCashBalances = new Map<string, bigint>();
  private readonly sourceReferenceOutflows = new Map<string, bigint>();
  private readonly integrityFacts: ProjectionFactInput[] = [];
  private readonly stateByFactId = new Map<string, StreamingFactState>();
  private readonly notices = new Set<string>();
  private readonly holderAliasByKey: Map<string, string>;
  private moneyComplete = true;
  private readonly settlementUncertainty = new SettlementProjectionUncertainty();
  private restrictionConflict = false;
  private confirmedProjectInflowsCents = 0n;
  private confirmedProjectOutflowsCents = 0n;
  private historicalOpeningPaidCents = 0n;
  private historicalOpeningExternalPaidCents = 0n;
  private historicalOpeningOwnerReceiptsCents = 0n;
  private historicalOpeningAffiliateRemittanceOffsetCents = 0n;
  private outboundLoanOffsetPaidCents = 0n;
  private readonly internalTransferFlows = new Map<string, { inflowCents: bigint; outflowCents: bigint }>();
  private constructionEnterprisePaidCents = 0n;
  private projectExternalPaidCents = 0n;
  private frozenFundsCents = 0n;
  private readonly paymentExecutionOutflows = new Map<string, { projectId: string; amountCents: bigint }>();
  private readonly costByBearingCompany = new Map<string, { kind: string; id: string; name: string | null; costCents: bigint }>();
  private unattributedCostCents = 0n;
  private publicCashCostCents = 0n;
  private readonly contractDrilldown = new Map<string, { settledCents: bigint; paidCents: bigint }>();
  private retroactiveFactCount = 0;
  private integrityFactCount = 0;
  private integrityImpactCount = 0;

  constructor(private readonly context: {
    numericProtocolVersion?: 1 | 2;
    scope: ProjectionScopeInput;
    cutoffAt: string;
    collectSourceReferenceTotals?: boolean;
    settlementDeduplication?: SettlementProjectionDeduplication;
    maxIntegrityFacts?: number;
    maxIntegrityImpacts?: number;
    maxHolderAliases?: number;
    maxHolderCoordinates?: number;
    maxSourceReferenceTotals?: number;
    collectPaymentExecutionOutflows?: boolean;
    constructionEnterpriseSubjectIds?: string[];
    companyEntityVersionIds?: string[];
    holderAliases?: ProjectionHolderAliasInput[];
  }) {
    this.holderAliasByKey = canonicalHolderAliasMap(
      context.holderAliases ?? [],
      context.maxHolderAliases
    );
    const settlements = context.settlementDeduplication;
    if (settlements) {
      this.moneyComplete = settlements.moneyComplete;
      for (const notice of settlements.notices) this.notices.add(notice);
    }
  }

  startFacts(facts: Array<ProjectionFactInput | ProjectionV2FactInput>): void {
    for (const rawFact of facts) {
      const fact=this.context.numericProtocolVersion===2&&rawFact.numericProtocolVersion!==2&&projectionLegacyContractAmountUnknown(rawFact)?unknownLegacyContractView(rawFact):rawFact;
      if (fact.numericProtocolVersion === 2) {
        if (this.context.numericProtocolVersion !== 2) throw new Error("此经营读取协议不能表达新版四位金额，请使用新版经营读取入口");
        if (this.decimalFacts.has(fact.id) || this.stateByFactId.has(fact.id)) throw new Error("经营投影事实页重复");
        this.decimalFacts.set(fact.id, {
          fact: { ...fact, impacts: [] }, impactCount: 0, selected: false,
          ...(fact.sourceType === EXPENSE_CLAIM_APPROVAL_SOURCE_TYPE
            ? { reimbursement: { source: exactReimbursementSource(fact), seen: new Set<string>() } } : {}),
          ...(fact.sourceType === SIGNED_SETTLEMENT_SOURCE
            ? { signedSettlement: { source: signedSettlementSource(fact), seen: new Set<string>() } } : {})
        });
        continue;
      }
      if (this.stateByFactId.has(fact.id)) throw new Error("经营投影事实页重复");
      const noImpactFilter = !(
        this.context.scope.filters?.costCategoryCode ||
        this.context.scope.filters?.constructionEnterpriseId ||
        this.context.scope.filters?.companyEntityId ||
        this.context.scope.filters?.counterpartyId
      );
      const sourceSelected = (!this.context.scope.filters?.sourceType ||
        this.context.scope.filters.sourceType === fact.sourceType) && (!this.context.scope.filters?.contractRelationship ||
          operatingContractRelationship(fact.sourceType, fact.sourceSnapshot) === this.context.scope.filters.contractRelationship);
      const integrityFilters = subjectOnlyFilters(this.context.scope.filters);
      const integritySelected = Object.keys(integrityFilters).length === 0 ||
        projectionFactMatchesFilters(
          fact,
          {
            id: "",
            impactKind: "evidence_gap_notice",
            amountCents: 0n,
            direction: "notice"
          },
          integrityFilters,
          this.context.constructionEnterpriseSubjectIds,
          this.context.companyEntityVersionIds
        );
      const crossSourceDuplicate = this.context.settlementDeduplication?.suppressedFactIds.has(fact.id) ?? false;
      this.stateByFactId.set(fact.id, {
        fact: { ...fact, impacts: [] },
        selected: !crossSourceDuplicate && noImpactFilter && sourceSelected,
        integritySelected,
        factHasCashImpact: false,
        factHasCompanyFundsImpact: false,
        hasInternalTransferCashImpact: false,
        matchingImpactCount: 0,
        matchingSignedImpactCents: 0n,
        cashNetCents: 0n,
        publicCashNetCents: 0n,
        constructionEnterpriseFundsNetCents: 0n,
        downstreamExternalCashNetCents: 0n,
        payableSignedCents: 0n,
        payableImpactCount: 0,
        confirmedCostSignedCents: 0n,
        confirmedCostImpactCount: 0,
        receivableDecreaseSignedCents: 0n,
        receivableDecreaseImpactCount: 0,
        crossSourceDuplicate,
        restrictionImpacts: []
      });
    }
  }

  addImpacts(impacts: Array<(ProjectionImpactInput | ProjectionV2ImpactInput) & { factId: string }>): void {
    for (const impact of impacts) {
      const decimal = this.decimalFacts.get(impact.factId);
      if (decimal) {
        if(decimal.fact.sourceNumericProtocolVersion===1&&impact.numericProtocolVersion!==2){
          this.addDecimalImpact(decimal.fact,unknownLegacyImpactView(impact));
          continue;
        }
        if (!("numericProtocolVersion" in impact) || impact.numericProtocolVersion !== 2) throw new Error("新版事实不能混用原分影响");
        this.addDecimalImpact(decimal.fact, impact as ProjectionV2ImpactInput);
        continue;
      }
      if ("numericProtocolVersion" in impact && impact.numericProtocolVersion === 2) throw new Error("新版影响缺少同协议事实");
      const state = this.stateByFactId.get(impact.factId);
      if (!state) throw new Error("经营投影影响缺少当前事实页坐标");
      const fact = state.fact;
      if (state.crossSourceDuplicate) continue;
      if (fact.evidenceLevel !== "C" && impact.direction !== "notice") {
        if (isAnyCashImpactKind(impact.impactKind)) state.factHasCashImpact = true;
        if (isCompanyFundsImpactKind(impact.impactKind)) state.factHasCompanyFundsImpact = true;
      }
      const integritySelected = matchesFilters(
        fact,
        impact,
        subjectOnlyFilters(this.context.scope.filters),
        this.context.constructionEnterpriseSubjectIds,
        this.context.companyEntityVersionIds
      );
      if (integritySelected) state.integritySelected = true;
      // A displayed restriction must be checked against the complete same-project,
      // same-as-of holder ledger. Display filters must never remove its cash support.
      this.foldCashContext(fact, impact);

      if (RESTRICTION_SOURCE_CONFIG.has(fact.sourceType) && integritySelected) {
        this.integrityImpactCount += 1;
        if (this.integrityImpactCount > (this.context.maxIntegrityImpacts ?? Infinity)) {
          throw new ProjectionResourceBudgetExceededError();
        }
        state.restrictionImpacts.push(impact);
      }
      if (!matchesFilters(
        fact,
        impact,
        this.context.scope.filters,
        this.context.constructionEnterpriseSubjectIds,
        this.context.companyEntityVersionIds
      )) continue;

      state.selected = true;
      state.matchingImpactCount += 1;
      const kindKnown = IMPACT_KIND_SET.has(impact.impactKind);
      const directionKnown = IMPACT_DIRECTIONS.has(impact.direction);
      const signed = signedAmount(impact);
      if (!kindKnown || !directionKnown || signed === null) {
        this.markMoneyIncomplete("存在未识别的经营记录类型、方向或金额，金额汇总已暂停展示。");
      }
      if (impact.direction === "notice" &&
          !NOTICE_IMPACT_KINDS.has(impact.impactKind as OperatingImpactKind)) {
        this.markMoneyIncomplete("金额记录被错误标记为仅提示，金额汇总已暂停展示。");
      }
      const financialSigned = kindKnown && directionKnown && signed !== null &&
        impact.direction !== "notice" && fact.evidenceLevel !== "C"
          ? signed
          : null;
      const rawProjectionSigned = kindKnown &&
        impact.impactKind === "contract_commitment_reference" &&
        impact.direction === "notice" && fact.evidenceLevel !== "C"
          ? impact.amountCents
          : financialSigned;
      if (rawProjectionSigned === null) continue;
      const projectionSigned = normalizedProjectionSigned(fact, impact, rawProjectionSigned);
      const kind = impact.impactKind as ReducerImpactKind;
      const uncertainSettlement = this.context.settlementDeduplication?.uncertainFactIds.has(fact.id);
      if (uncertainSettlement && kind !== "public_cash_funds_increase") this.settlementUncertainty.addImpact(fact, kind);
      this.totals.set(kind, (this.totals.get(kind) ?? 0n) + projectionSigned);
      this.frozenFundsCents += signedFrozenFundsImpact(fact.sourceType, kind, impact.amountCents, projectionSigned);
      foldRelationship(this.relationshipTotals, fact, kind, projectionSigned, this.context.scope.filters?.companyEntityId);
      state.matchingSignedImpactCents += projectionSigned;
      if (kind === "payable_increase" || kind === "payable_decrease") {
        state.payableSignedCents += projectionSigned;
        state.payableImpactCount += 1;
      } else if (kind === "confirmed_cost") {
        state.confirmedCostSignedCents += projectionSigned;
        state.confirmedCostImpactCount += 1;
      } else if (kind === "receivable_decrease") {
        state.receivableDecreaseSignedCents += projectionSigned;
        state.receivableDecreaseImpactCount += 1;
      }
      if (CASH_IMPACT_KINDS.has(kind as OperatingImpactKind)) {
        state.cashNetCents += projectionSigned;
        if (isInternalTransferCashImpact(fact, impact)) {
          state.hasInternalTransferCashImpact = true;
        }
        const holder = this.canonicalHolder(fact, impact, cashHolderKind(kind as OperatingImpactKind));
        if (holder) {
          this.addBoundedCoordinate(
            this.selectedHolderCashBalances,
            holder,
            projectionSigned,
            this.context.maxHolderCoordinates
          );
        }
      } else if (
        kind === "public_cash_funds_decrease" ||
        kind === "public_cash_funds_increase"
      ) {
        state.publicCashNetCents += projectionSigned;
      }
      if (kind === "confirmed_cost") {
        const bearing = foldCostBearing(this.costByBearingCompany, fact, impact, projectionSigned,
          uncertainSettlement ? this.settlementUncertainty.costCompanies : undefined,
          this.holderAliasByKey);
        if (uncertainSettlement) this.settlementUncertainty.addCostBearing(bearing);
        this.unattributedCostCents += bearing.unassigned;
        this.publicCashCostCents += bearing.cash;
        if (impact.cashAttributionNeedsReview) this.notices.add(CASH_ATTRIBUTION_REVIEW_NOTICE);
      }
      if (
        fact.factKind === "downstream_settlement" ||
        fact.factKind === "downstream_payment"
      ) {
        const contractKey = contractKeyFromSnapshot(fact.sourceSnapshot);
        if (contractKey) {
          const row = this.contractDrilldown.get(contractKey) ?? {
            settledCents: 0n,
            paidCents: 0n
          };
          const payableKind =
            kind === "payable_increase" || kind === "payable_decrease";
          if (payableKind && fact.factKind === "downstream_settlement") {
            row.settledCents += projectionSigned;
          }
          if (payableKind && fact.factKind === "downstream_payment") {
            // 付款减少应付，signed 为负；已付按正数累计。
            row.paidCents -= projectionSigned;
          }
          this.contractDrilldown.set(contractKey, row);
        }
      }
      if (kind === "construction_enterprise_funds_increase" || kind === "construction_enterprise_funds_decrease") {
        state.constructionEnterpriseFundsNetCents += projectionSigned;
      }
      if (tracksProjectExternalPaid(fact) && PROJECT_EXTERNAL_PAYMENT_KINDS.has(kind)) {
        state.downstreamExternalCashNetCents += projectionSigned;
      }
    }
  }

  finishFacts(): void {
    for (const { fact, impactCount, selected, reimbursement, signedSettlement } of this.decimalFacts.values()) {
      const expectedImpactCount = reimbursement?.source.impactCount ?? signedSettlement?.source.impactCount ??
        (fact.sourceType === OWNER_SETTLEMENT_SOURCE ? 2 : 1);
      if (impactCount !== expectedImpactCount) throw new Error("四位经营事实缺少对应影响分录");
      if (!selected) continue;
      this.decimalSeed.count += 1;
      if (fact.confirmedAt > this.context.cutoffAt) this.decimalSeed.retroactiveFactCount += 1;
      const level = fact.evidenceLevel as EvidenceLevel;
      const evidence = this.decimalSeed.evidence[level];
      evidence.count += 1;
      if (fact.amountYuan === null) evidence.unknownCount += 1;
      else evidence.knownSubtotalYuan = sumProjectionYuan([evidence.knownSubtotalYuan, fact.amountYuan])!;
    }
    this.decimalFacts.clear();
    for (const state of this.stateByFactId.values()) {
      const fact = state.fact;
      if (state.selected) {
        if (!EVIDENCE_LEVEL_SET.has(fact.evidenceLevel)) {
          this.markMoneyIncomplete("经营记录存在未识别的凭证等级，金额汇总已暂停展示。");
        } else {
          const level = fact.evidenceLevel as EvidenceLevel;
          this.evidence[level].factCount += 1;
          this.evidence[level].amountCents += fact.amountCents;
        }
        if (fact.confirmedAt > this.context.cutoffAt) this.retroactiveFactCount += 1;
        if (state.matchingImpactCount > 0) {
          const group = this.sourceGroups.get(fact.sourceType) ?? {
            factCount: 0,
            impactCount: 0,
            signedImpactCents: 0n
          };
          group.factCount += 1;
          group.impactCount += state.matchingImpactCount;
          group.signedImpactCents += state.matchingSignedImpactCents;
          this.sourceGroups.set(fact.sourceType, group);
        }
        const openingAdjustments = classifyFactOpeningAdjustments({
          fact,
          scope: this.context.scope,
          factHasCashImpact: state.factHasCashImpact,
          factHasCompanyFundsImpact: state.factHasCompanyFundsImpact,
          matchingImpactCount: state.matchingImpactCount,
          cashNetCents: state.cashNetCents,
          publicCashNetCents: state.publicCashNetCents,
          constructionEnterpriseFundsNetCents: state.constructionEnterpriseFundsNetCents,
          payableSignedCents: state.payableSignedCents,
          payableImpactCount: state.payableImpactCount,
          confirmedCostSignedCents: state.confirmedCostSignedCents,
          confirmedCostImpactCount: state.confirmedCostImpactCount,
          receivableDecreaseSignedCents: state.receivableDecreaseSignedCents,
          receivableDecreaseImpactCount: state.receivableDecreaseImpactCount
        });
        this.historicalOpeningPaidCents += openingAdjustments.historicalOpeningPaidCents;
        this.historicalOpeningExternalPaidCents += openingAdjustments.historicalOpeningExternalPaidCents;
        this.historicalOpeningOwnerReceiptsCents += openingAdjustments.historicalOpeningOwnerReceiptsCents;
        this.historicalOpeningAffiliateRemittanceOffsetCents +=
          openingAdjustments.historicalOpeningAffiliateRemittanceOffsetCents;
        const outboundLoanOffsetDelta = outboundLoanOffsetPaidDelta({
          fact,
          payableImpactCount: state.payableImpactCount
        });
        this.outboundLoanOffsetPaidCents += outboundLoanOffsetDelta;
        const cashDelta = openingAdjustments.suppressOpeningRemittanceCashOutflow
          ? { inflowCents: 0n, outflowCents: 0n }
          : signedCashFlowDelta(state.cashNetCents, fact.entryKind);
        const publicCashDelta = signedCashFlowDelta(state.publicCashNetCents, fact.entryKind);
        if (!isEmployeeProjectLoanFact(fact)) {
          this.confirmedProjectInflowsCents +=
            cashDelta.inflowCents + publicCashDelta.inflowCents;
          this.confirmedProjectOutflowsCents +=
            cashDelta.outflowCents + publicCashDelta.outflowCents;
          if (
            state.hasInternalTransferCashImpact &&
            isProjectConsolidatedScope(this.context.scope)
          ) {
            const pairKey = internalTransferPairingKey(fact);
            const current = this.internalTransferFlows.get(pairKey) ?? {
              inflowCents: 0n,
              outflowCents: 0n
            };
            current.inflowCents += cashDelta.inflowCents;
            current.outflowCents += cashDelta.outflowCents;
            this.internalTransferFlows.set(pairKey, current);
          }
        }
        if (!isExcludedFromConstructionEnterprisePaid(fact)) {
          this.constructionEnterprisePaidCents += nonNegative(-state.constructionEnterpriseFundsNetCents);
        }
        if (tracksProjectExternalPaid(fact)) {
          const netOutflow = -state.downstreamExternalCashNetCents;
          this.projectExternalPaidCents += netOutflow;
          const positiveOutflow = nonNegative(netOutflow);
          if (this.context.collectPaymentExecutionOutflows && fact.sourceType === "payment_execution" && positiveOutflow > 0n) {
            const previous = this.paymentExecutionOutflows.get(fact.sourceBusinessId);
            if (previous && previous.projectId !== fact.projectId) throw new Error("付款经营事实项目不一致");
            if (!previous && this.paymentExecutionOutflows.size >= (this.context.maxSourceReferenceTotals ?? Infinity)) throw new ProjectionResourceBudgetExceededError();
            this.paymentExecutionOutflows.set(fact.sourceBusinessId, { projectId: fact.projectId, amountCents: (previous?.amountCents ?? 0n) + positiveOutflow });
          }
        }
        if (this.context.collectSourceReferenceTotals) {
          const openingSourceOutflow = includesOpeningPaidInSourceReferenceOutflow(fact.sourceType)
            ? openingAdjustments.historicalOpeningPaidCents
            : 0n;
          const sourceOutflowDelta =
            nonNegative(-state.cashNetCents) +
            nonNegative(-state.publicCashNetCents) +
            openingSourceOutflow +
            outboundLoanOffsetDelta;
          for (const sourceReferenceId of sourceReferenceIds(fact.sourceSnapshot)) {
            this.addBoundedCoordinate(
              this.sourceReferenceOutflows,
              sourceReferenceId,
              sourceOutflowDelta,
              this.context.maxSourceReferenceTotals
            );
          }
        }
      }
      if (RESTRICTION_SOURCE_CONFIG.has(fact.sourceType) && state.integritySelected) {
        this.integrityFactCount += 1;
        if (this.integrityFactCount > (this.context.maxIntegrityFacts ?? Infinity)) {
          throw new ProjectionResourceBudgetExceededError();
        }
        this.integrityFacts.push(compactRestrictionIntegrityFact(
          fact,
          state.restrictionImpacts
        ));
      }
    }
    this.stateByFactId.clear();
  }

  result() {
    if (this.stateByFactId.size || this.decimalFacts.size) throw new Error("经营投影事实页尚未归并完成");
    const pairedInternalTransfer = pairedInternalTransferOffset(this.internalTransferFlows);
    return {
      aggregateSeed: {
        ...(this.context.numericProtocolVersion === 2 ? { decimalSummary: this.decimalSeed } : {}),
        totals: Object.fromEntries(this.totals),
        relationshipTotals: [...this.relationshipTotals],
        evidence: this.evidence,
        sourceGroups: Array.from(this.sourceGroups, ([sourceType, group]) => ({
          sourceType,
          ...group
        })),
        selectedHolderCashBalances: Array.from(this.selectedHolderCashBalances.entries()),
        confirmedProjectInflowsCents: this.confirmedProjectInflowsCents - pairedInternalTransfer,
        confirmedProjectOutflowsCents: this.confirmedProjectOutflowsCents - pairedInternalTransfer,
        historicalOpeningPaidCents: this.historicalOpeningPaidCents,
        historicalOpeningExternalPaidCents: this.historicalOpeningExternalPaidCents,
        historicalOpeningOwnerReceiptsCents: this.historicalOpeningOwnerReceiptsCents,
        historicalOpeningAffiliateRemittanceOffsetCents: this.historicalOpeningAffiliateRemittanceOffsetCents,
        outboundLoanOffsetPaidCents: this.outboundLoanOffsetPaidCents,
        crossSourceDedupedFactCount: this.context.settlementDeduplication?.suppressedFactIds.size ?? 0,
        costByBearingCompany: Array.from(this.costByBearingCompany.values()),
        unattributedCostCents: this.unattributedCostCents,
        publicCashCostCents: this.publicCashCostCents,
        contractDrilldown: Array.from(this.contractDrilldown, ([contractKey, row]) => ({
          contractKey,
          ...row
        })),
        constructionEnterprisePaidCents: this.constructionEnterprisePaidCents,
        projectExternalPaidCents: this.projectExternalPaidCents,
        ...(this.context.collectPaymentExecutionOutflows ? { paymentExecutionOutflows: [...this.paymentExecutionOutflows] } : {}),
        sourceReferenceOutflows: Array.from(this.sourceReferenceOutflows.entries()),
        frozenFundsCents: this.frozenFundsCents,
        retroactiveFactCount: this.retroactiveFactCount,
        settlementUncertainty: this.settlementUncertainty,
        moneyComplete: this.moneyComplete,
        notices: [...this.notices]
      } satisfies ProjectionAggregateSeed,
      suppressedSettlementFactIds: this.context.settlementDeduplication?.suppressedFactIds ?? new Set<string>(),
      paymentExecutionOutflows: this.paymentExecutionOutflows,
      integrityFacts: this.integrityFacts,
      restrictionCashContext: {
        conflict: this.restrictionConflict,
        notices: [...this.notices].filter((notice) => notice.includes("资金完整性冲突")),
        holderCashBalances: Array.from(this.holderCashBalances.entries())
      }
    };
  }

  private foldCashContext(fact: ProjectionFactInput, impact: ProjectionImpactInput): void {
    if (fact.evidenceLevel === "C") return;
    const signed = signedAmount(impact);
    if (signed === null) return;
    const kind = IMPACT_KIND_SET.has(impact.impactKind)
      ? impact.impactKind as OperatingImpactKind
      : null;
    if (!kind || !CASH_IMPACT_KINDS.has(kind)) return;
    const holder = this.canonicalHolder(fact, impact, cashHolderKind(kind));
    if (!holder) {
      this.restrictionConflict = true;
      this.notices.add("实际项目资金缺少可核验的持有主体，资金完整性冲突。");
      return;
    }
    this.addBoundedCoordinate(
      this.holderCashBalances,
      holder,
      signed,
      this.context.maxHolderCoordinates
    );
  }

  private addBoundedCoordinate(
    target: Map<string, bigint>,
    key: string,
    amount: bigint,
    maxCoordinates: number | undefined
  ): void {
    if (!target.has(key) && target.size >= (maxCoordinates ?? Infinity)) {
      throw new ProjectionResourceBudgetExceededError();
    }
    target.set(key, (target.get(key) ?? 0n) + amount);
  }

  private canonicalHolder(
    fact: ProjectionFactInput, impact: ProjectionImpactInput,
    expectedKind: "construction_enterprise" | "participating_company"
  ): string | null {
    return resolveCanonicalHolder(fact, impact, expectedKind, this.holderAliasByKey,
      Boolean(this.context.holderAliases));
  }

  private markMoneyIncomplete(notice: string): void {
    this.moneyComplete = false;
    this.notices.add(notice);
  }
}

function compactRestrictionIntegrityFact(
  fact: ProjectionFactInput,
  impacts: ProjectionImpactInput[]
): ProjectionFactInput {
  const source = jsonRecord(fact.sourceSnapshot);
  const holder = jsonRecord(source.fundHolder);
  const compactSource = Object.fromEntries(Object.entries({
    schema: source.schema,
    entryId: source.entryId,
    reserveId: source.reserveId,
    disputeId: source.disputeId,
    sourceVersion: source.sourceVersion,
    businessCode: source.businessCode,
    entryKind: source.entryKind,
    adjustsEntryId: source.adjustsEntryId,
    adjustsEntryFingerprint: source.adjustsEntryFingerprint,
    amountCents: source.amountCents,
    evidenceLevel: source.evidenceLevel,
    fingerprint: source.fingerprint,
    confirmedAt: source.confirmedAt,
    economicIdentityKey: source.economicIdentityKey,
    sourceIdentityKey: source.sourceIdentityKey,
    replacementImpacts: source.replacementImpacts,
    fundHolder: Object.fromEntries(Object.entries({
      kind: holder.kind,
      id: holder.id
    }).filter(([, value]) => value !== undefined))
  }).filter(([, value]) => value !== undefined));
  return {
    id: fact.id,
    projectId: fact.projectId,
    projectCode: "",
    projectName: "",
    sourceType: fact.sourceType,
    sourceBusinessId: fact.sourceBusinessId,
    sourceVersion: fact.sourceVersion,
    sourceBusinessCode: fact.sourceBusinessCode,
    occurredAt: fact.occurredAt,
    confirmedAt: fact.confirmedAt,
    affiliateBusinessPartyVersionId: fact.affiliateBusinessPartyVersionId,
    affiliateNameSnapshot: "",
    factKind: fact.factKind,
    operatingLevel: fact.operatingLevel,
    evidenceLevel: fact.evidenceLevel,
    amountCents: fact.amountCents,
    direction: fact.direction,
    sourceSnapshot: compactSource,
    entryKind: fact.entryKind,
    adjustsFactId: fact.adjustsFactId,
    subjectReferences: fact.subjectReferences,
    impacts: impacts.map((impact) => ({
      id: impact.id,
      impactKind: impact.impactKind,
      amountCents: impact.amountCents,
      direction: impact.direction,
      subjectRole: impact.subjectRole,
      subjectKind: impact.subjectKind,
      subjectId: impact.subjectId,
      impactSnapshot: Object.fromEntries(Object.entries({
        entryId: jsonRecord(impact.impactSnapshot).entryId,
        fingerprint: jsonRecord(impact.impactSnapshot).fingerprint,
        economicIdentityKey: jsonRecord(impact.impactSnapshot).economicIdentityKey,
        sourceIdentityKey: jsonRecord(impact.impactSnapshot).sourceIdentityKey
      }).filter(([, value]) => value !== undefined))
    }))
  };
}

function cashHolderKind(
  kind: OperatingImpactKind
): "construction_enterprise" | "participating_company" {
  return kind === "construction_enterprise_funds_increase" ||
    kind === "construction_enterprise_funds_decrease"
    ? "construction_enterprise"
    : "participating_company";
}

function subjectOnlyFilters(filters: ProjectionFilters | undefined): ProjectionFilters {
  return {
    ...(filters?.constructionEnterpriseId
      ? { constructionEnterpriseId: filters.constructionEnterpriseId }
      : {}),
    ...(filters?.companyEntityId ? { companyEntityId: filters.companyEntityId } : {}),
    ...(filters?.counterpartyId ? { counterpartyId: filters.counterpartyId } : {})
  };
}

export type ProjectionV2ImpactInput = Omit<ProjectionImpactInput, "amountCents" | "numericProtocolVersion"> & {
  numericProtocolVersion: 2; amountCents: null; amountYuan: string | null;
  sourceNumericProtocolVersion?:1; sourceAmountCents?:bigint;
  /** A company filter can select a cash-allocation slice without changing the committed line. */
  projectedCostYuan?: string | null;
};
export type ProjectionV2FactInput = Omit<ProjectionFactInput, "amountCents" | "impacts" | "numericProtocolVersion"> & {
  numericProtocolVersion: 2; amountCents: null; amountYuan: string | null; impacts: ProjectionV2ImpactInput[];
  sourceNumericProtocolVersion?:1; sourceAmountCents?:bigint;
};
/** Read-only semantic normalization. The persisted v1 protocol and raw cents are retained explicitly. */
export function projectionLegacyContractAmountUnknown(fact:Pick<ProjectionFactInput,"sourceType"|"factKind"|"sourceSnapshot">):boolean {
 return fact.sourceType==="contract_version"&&fact.factKind==="downstream_contract"&&Boolean(fact.sourceSnapshot&&typeof fact.sourceSnapshot==="object"&&!Array.isArray(fact.sourceSnapshot)&&(fact.sourceSnapshot as Record<string,unknown>).amountNature==="uncapped");
}
function unknownLegacyImpactView(impact:ProjectionImpactInput):ProjectionV2ImpactInput {
 if(impact.impactKind!=="contract_commitment_reference")throw new Error("未定价原合同包含非承诺影响，不能推断经营金额");
 return {...impact,numericProtocolVersion:2,amountCents:null,amountYuan:null,direction:"notice",sourceNumericProtocolVersion:1,sourceAmountCents:impact.amountCents};
}
function unknownLegacyContractView(fact:ProjectionFactInput):ProjectionV2FactInput {
 return {...fact,numericProtocolVersion:2,amountCents:null,amountYuan:null,sourceNumericProtocolVersion:1,sourceAmountCents:fact.amountCents,impacts:fact.impacts.map(unknownLegacyImpactView)};
}
export type ReduceOperatingProjectionV2Input = Omit<ReduceOperatingProjectionInput, "facts"> & {
  numericProtocolVersion: 2; facts: Array<ProjectionFactInput | ProjectionV2FactInput>;
};
export interface ProjectionYuanSummary {
  amountYuan: string | null; knownSubtotalYuan: string; unknownCount: number;
}
export type OperatingProjectionV2ReadModel = Omit<OperatingProjectionReadModel,
  "schema" | "commitments" | "evidence" | "relationshipTotals" | "impactTotalsByKind" | "details" | "sourceDrilldown" | "operating" | "profitAndLoss" | "costAttribution"> & {
  schema: "operating_projection/V2"; numericProtocolVersion: 2;
  commitments: { contractCommitmentCents: string | null; contractCommitmentYuan: string | null; knownContractCommitmentYuan: string; unknownContractCommitmentCount: number };
  evidence: Record<EvidenceLevel, ProjectionYuanSummary & { factCount: number; amountCents: string | null }> & { gapFactCount: number; gapAmountCents: string };
  relationshipTotals: Array<Omit<NonNullable<OperatingProjectionReadModel["relationshipTotals"]>[number], "contractCommitmentCents"> & { contractCommitmentCents: string | null; contractCommitmentYuan: string | null; knownContractCommitmentYuan: string; unknownContractCommitmentCount: number; confirmedCostYuan: ApiMoney; receivableYuan?: ApiMoney }>;
  operating: Omit<OperatingProjectionReadModel["operating"], "confirmedIncomeCents" | "receivableCents" | "confirmedCostCents"> & {
    confirmedIncomeCents: string | null;
    receivableCents: string | null;
    confirmedIncomeYuan: string;
    nonOperatingIncomeYuan: string;
    confirmedCostCents: string | null;
    confirmedCostYuan: ApiMoney;
    receivableYuan: ApiMoney;
    internalReceivableYuan?: ApiMoney;
  };
  profitAndLoss: Omit<OperatingProjectionReadModel["profitAndLoss"], "currentOperatingProfitCents" | "currentEstimatedProfitCents"> & {
    currentOperatingProfitCents: string | null;
    currentOperatingProfitYuan: ApiMoney;
    currentEstimatedProfitCents: string | null;
    currentEstimatedProfitYuan: ApiMoney;
  };
  costAttribution: Omit<OperatingProjectionReadModel["costAttribution"], "byBearingCompany"> & {
    byBearingCompany: Array<OperatingProjectionReadModel["costAttribution"]["byBearingCompany"][number] & { costYuan: ApiMoney }>;
    unattributedCostYuan: ApiMoney;
  };
  impactTotalsByKind: Partial<Record<OperatingImpactKind, string | null>>;
  details: Array<OperatingProjectionDetail & { signedImpactYuan: string | null; amountState: "known" | "unknown"; numericProtocolVersion?:1|2; sourceNumericProtocolVersion?:1;sourceAmountCents?:string }>;
  sourceDrilldown: Array<Omit<OperatingProjectionReadModel["sourceDrilldown"][number], "signedImpactCents"> & ProjectionYuanSummary & { signedImpactCents: string | null }>;
};

function contractWorkCompletionCost(fact: ProjectionV2FactInput, impact: ProjectionV2ImpactInput): string {
  const amount = normalizeBusinessAmount(fact.amountYuan);
  if (fact.factKind !== "expense" || fact.evidenceLevel !== "A" || !amount || amount === "0.0000" ||
    impact.numericProtocolVersion !== 2 || impact.amountYuan !== amount || impact.impactKind !== "confirmed_cost" ||
    impact.direction !== "increase" || impact.costCategoryCode !== "other_project_cost") {
    throw new Error("其他合同履约成本明细与正式四位事实不一致");
  }
  return amount;
}

interface ExactReimbursementSource {
  lines: Map<string, string>;
  payableCents: bigint;
  impactCount: number;
}

function exactReimbursementSource(fact: ProjectionV2FactInput): ExactReimbursementSource {
  const source = jsonRecord(fact.sourceSnapshot);
  const amount = normalizeBusinessAmount(fact.amountYuan);
  const payable = source.companyPayableAmountCents;
  if (fact.factKind !== "expense" || fact.entryKind !== "original" || fact.direction !== "outflow" ||
    fact.evidenceLevel !== "A" || fact.amountCents !== null || amount === null || amount === "0.0000" ||
    operatingContractRelationship(fact.sourceType, fact.sourceSnapshot) !== "non_contract" ||
    source.claimType !== "reimbursement" || source.requestedAmountYuan !== amount ||
    !Array.isArray(source.reimbursementLines) || !source.reimbursementLines.length ||
    typeof payable !== "string" || !/^(?:0|[1-9]\d*)$/u.test(payable)) {
    throw new Error("报销经营事实缺少原费用金额或待付口径");
  }
  const lines = new Map<string, string>();
  for (const rawLine of source.reimbursementLines) {
    const line = jsonRecord(rawLine);
    const lineAmount = typeof line.amountYuan === "string" ? normalizeBusinessAmount(line.amountYuan) : null;
    if (typeof line.id !== "string" || !line.id || lines.has(line.id) || lineAmount === null || lineAmount === "0.0000") {
      throw new Error("报销经营事实包含无效或重复的原费用明细");
    }
    lines.set(line.id, lineAmount);
  }
  const payableCents = BigInt(payable);
  if (sumBusinessAmounts([...lines.values()]) !== amount || payableCents > BigInt(businessAmountToLegacyCents(amount)!)) {
    throw new Error("报销经营事实的原费用合计或待付金额不一致");
  }
  return { lines, payableCents, impactCount: lines.size + (payableCents > 0n ? 1 : 0) };
}

function exactReimbursementImpact(
  fact: ProjectionV2FactInput,
  impact: ProjectionV2ImpactInput,
  source = exactReimbursementSource(fact),
  seen?: Set<string>
): { costYuan: string } | { payableCents: bigint } {
  const amount = impact.amountYuan;
  const lineId = jsonRecord(impact.impactSnapshot).lineId;
  let key: string;
  let result: { costYuan: string } | { payableCents: bigint };
  if (impact.numericProtocolVersion !== 2 || impact.amountCents !== null || impact.direction !== "increase" ||
    amount === null || amount === "0.0000") {
    throw new Error("报销经营分录与原费用明细或待付金额不一致");
  }
  if (impact.impactKind === "confirmed_cost" && impact.costCategoryCode === "project_daily_expense" &&
    typeof lineId === "string" && source.lines.get(lineId) === amount) {
    key = `cost:${lineId}`;
    const costYuan = impact.projectedCostYuan ?? amount;
    if (impact.projectedCostYuan != null) {
      const assignedCents = (impact.costBearingSlices ?? []).reduce((sum, slice) => sum + slice.amountCents, 0n);
      if (assignedCents <= 0n || businessAmountFromLegacyCents(assignedCents) !== costYuan ||
        assignedCents * 100n > BigInt(amount.replace(".", ""))) {
        throw new Error("公共现金归属切片与确认金额不一致");
      }
    }
    result = { costYuan };
  } else if (impact.impactKind === "payable_increase" && impact.subjectRole === "payee" &&
    impact.projectedCostYuan === undefined && amount === businessAmountFromLegacyCents(source.payableCents)) {
    key = "payable";
    result = { payableCents: source.payableCents };
  } else {
    throw new Error("报销经营分录与原费用明细或待付金额不一致");
  }
  if (seen?.has(key)) throw new Error("报销经营分录包含重复的原费用明细或待付金额");
  seen?.add(key);
  return result;
}

interface ExactCostAttribution {
  byCompany: Map<string, { kind: string; id: string; name: string | null; amountYuan: string }>;
  totalYuan: string | null;
  unassignedYuan: string;
  publicCashCents: bigint;
  needsReview: boolean;
}

function newExactCostAttribution(): ExactCostAttribution {
  return { byCompany: new Map(), totalYuan: null, unassignedYuan: "0.0000", publicCashCents: 0n, needsReview: false };
}

function foldExactCostAttribution(
  totals: ExactCostAttribution,
  fact: ProjectionV2FactInput,
  impact: ProjectionV2ImpactInput,
  costYuan: string,
  holderAliasByKey?: ReadonlyMap<string, string>
) {
  const slices = impact.costBearingSlices ?? [];
  const assigned = slices.reduce((sum, slice) => sum + slice.amountCents, 0n);
  const cash = impact.publicCashCostAmountCents ?? 0n;
  const costUnits = BigInt(costYuan.replace(".", ""));
  if (slices.some(slice => slice.amountCents <= 0n) || cash < 0n || assigned > cash || (cash > 0n && cash * 100n > costUnits)) {
    throw new Error("公共现金归属金额超过原确认费用");
  }
  const unallocated = sumBusinessAmounts([costYuan, businessAmountFromLegacyCents(-assigned)])!;
  const portions = slices.map((slice) => ({
    kind: "participating_company",
    id: canonicalCostBearingCompanyId(
      fact.projectId,
      "participating_company",
      slice.companyEntityVersionId,
      holderAliasByKey
    ),
    name: slice.companyName,
    amountYuan: businessAmountFromLegacyCents(slice.amountCents)!
  }));
  const bearing = fact.costBearingCompanySubject;
  if (bearing) portions.push({
    kind: bearing.kind,
    id: canonicalCostBearingCompanyId(
      fact.projectId,
      bearing.kind,
      bearing.id,
      holderAliasByKey
    ),
    name: bearing.name ?? "",
    amountYuan: unallocated
  });
  else totals.unassignedYuan = sumProjectionYuan([totals.unassignedYuan, unallocated])!;
  for (const portion of portions) {
    const key = `${portion.kind}\u0000${portion.id}`;
    const prior = totals.byCompany.get(key);
    totals.byCompany.set(key, { ...portion, name: portion.name || prior?.name || null,
      amountYuan: sumProjectionYuan([prior?.amountYuan ?? "0.0000", portion.amountYuan])! });
  }
  totals.totalYuan = sumProjectionYuan([totals.totalYuan ?? "0.0000", costYuan])!;
  totals.publicCashCents += cash;
  totals.needsReview ||= Boolean(impact.cashAttributionNeedsReview);
}

function versionedCostAttribution(
  legacy: OperatingProjectionReadModel["costAttribution"],
  uncertainCompanies: ReadonlySet<string>,
  ...contributions: ExactCostAttribution[]
): OperatingProjectionV2ReadModel["costAttribution"] {
  const byCompany = new Map(legacy.byBearingCompany.map(row => [
    `${row.kind}\u0000${row.id}`, { ...row, costYuan: projectionYuanFromCents(row.costCents) }
  ]));
  for (const contribution of contributions) {
    for (const [key, row] of contribution.byCompany) {
      const prior = byCompany.get(key);
      byCompany.set(key, { kind: row.kind, id: row.id, name: row.name ?? prior?.name ?? null, costCents: null,
        costYuan: uncertainCompanies.has(key) ? null : sumProjectionYuan([prior ? prior.costYuan : "0.0000", row.amountYuan]) });
    }
  }
  const unassignedYuan = sumProjectionYuan(contributions.map(row => row.unassignedYuan))!;
  const publicCashCents = contributions.reduce((total, row) => total + row.publicCashCents, 0n);
  return {
    ...legacy,
    byBearingCompany: [...byCompany.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id)),
    unattributedCostCents: unassignedYuan === "0.0000" ? legacy.unattributedCostCents : null,
    unattributedCostYuan: sumProjectionYuan([projectionYuanFromCents(legacy.unattributedCostCents), unassignedYuan]),
    publicCashCostCents: legacy.publicCashCostCents === null ? null : (BigInt(legacy.publicCashCostCents) + publicCashCents).toString(),
    ...(contributions.some(row => row.needsReview) ? { needsReview: true } : {})
  };
}

function distributionWithExactOperatingAmounts(
  base: OperatingProjectionReadModel,
  payableCents: ApiMoney,
  estimatedProfitYuan: ApiMoney,
  rawCashCeilingCents: bigint | null
): OperatingProjectionReadModel["distribution"] {
  const oldPayable = base.operating.payableCents;
  const oldCashCeiling = base.distribution.cashCeilingCents;
  const cashCeiling = oldPayable === null || payableCents === null || oldCashCeiling === null || rawCashCeilingCents === null
    ? null
    : nonNegative(rawCashCeilingCents - nonNegative(BigInt(payableCents)) + nonNegative(BigInt(oldPayable)));
  const remainingProfit = sumProjectionYuan([
    estimatedProfitYuan, projectionYuanFromCents(-BigInt(base.restrictions.temporaryProfitDistributionCents))
  ]);
  // A whole-cent transfer must fit under the exact business ceiling.
  const units = remainingProfit === null ? null : BigInt(remainingProfit.replace(".", ""));
  const profitCeiling = units === null ? null : (units < 0n ? units - 99n : units) / 100n;
  return {
    cashCeilingCents: cashCeiling?.toString() ?? null,
    projectedProfitCeilingCents: profitCeiling?.toString() ?? null,
    currentDistributableProfitCents: cashCeiling === null || profitCeiling === null ? null
      : nonNegative(cashCeiling < profitCeiling ? cashCeiling : profitCeiling).toString()
  };
}

function signedOwnerSettlementImpact(fact: ProjectionV2FactInput, impact: ProjectionV2ImpactInput): string {
  const abs = normalizeBusinessAmount(fact.amountYuan);
  const reduction = fact.direction === "outflow";
  if (fact.factKind !== "owner_settlement" || fact.amountCents !== null || !abs || abs === "0.0000" ||
    (fact.direction !== "inflow" && !reduction) || impact.numericProtocolVersion !== 2 ||
    impact.amountCents !== null || impact.amountYuan !== abs ||
    impact.direction !== (reduction ? "decrease" : "increase") ||
    !["confirmed_income", reduction ? "receivable_decrease" : "receivable_increase"].includes(impact.impactKind)) {
    throw new Error("业主结算金额与收入或应收分录不一致");
  }
  return reduction ? `-${abs}` : abs;
}

function addOwnerSettlementImpact(totals: DecimalOwnerSettlementTotals, impact: ProjectionV2ImpactInput, signed: string) {
  const bucket = impact.impactKind === "confirmed_income" ? "incomeYuan" : "receivableYuan";
  totals[bucket] = sumProjectionYuan([totals[bucket], signed])!;
}

type SignedSettlementSource = {
  relationship: "inside" | "outside" | "upward";
  signedAmountYuan: string;
  payableDeltaCents: bigint;
  impactCount: number;
};

type SignedSettlementImpact = {
  kind: "confirmed_cost" | "receivable_increase" | "payable_increase" | "payable_decrease";
  signedAmountYuan: string;
};

interface SignedSettlementTotals {
  costYuan: string | null;
  internalReceivableYuan: string | null;
  payableCents: bigint;
  payableByKind: Map<string, bigint>;
  payableByContract: Map<string, bigint>;
  payableByRelationship: Map<ContractRelationship, bigint>;
  costByRelationship: Map<ContractRelationship, string>;
  attribution: ExactCostAttribution;
}

function newSignedSettlementTotals(): SignedSettlementTotals {
  return {
    costYuan: null, internalReceivableYuan: null, payableCents: 0n,
    payableByKind: new Map(), payableByContract: new Map(), payableByRelationship: new Map(),
    costByRelationship: new Map(), attribution: newExactCostAttribution()
  };
}

function signedSettlementSource(fact: ProjectionV2FactInput): SignedSettlementSource {
  const snapshot = jsonRecord(fact.sourceSnapshot);
  const frozen = jsonRecord(snapshot.operatingNumericFacts);
  const relationship = operatingContractRelationship(fact.sourceType, fact.sourceSnapshot);
  const signedAmountYuan = snapshot.signedAmountYuan;
  if (fact.factKind !== "downstream_settlement" || fact.amountCents !== null || fact.direction !== "neutral" ||
    fact.evidenceLevel !== "A" || snapshot.formalStatus !== "confirmed" || frozen.protocolVersion !== 2 ||
    (relationship !== "inside" && relationship !== "outside" && relationship !== "upward") ||
    typeof signedAmountYuan !== "string" || !/^-?\d+\.\d{4}$/u.test(signedAmountYuan) ||
    normalizeBusinessAmount(signedAmountYuan, { allowNegative: true }) !== signedAmountYuan ||
    signedAmountYuan === "0.0000" || signedAmountYuan.replace(/^-/, "") !== fact.amountYuan ||
    typeof frozen.payableDeltaCents !== "string" || !/^(?:0|-?[1-9]\d*)$/u.test(frozen.payableDeltaCents)) {
    throw new Error("已签结算四位经营金额与冻结来源不一致");
  }
  const payableDeltaCents = BigInt(frozen.payableDeltaCents);
  if (relationship === "upward" && payableDeltaCents !== 0n) throw new Error("对上已签结算不能产生应付分录");
  return { relationship, signedAmountYuan, payableDeltaCents, impactCount: payableDeltaCents === 0n ? 1 : 2 };
}

function validateSignedSettlementImpact(
  fact: ProjectionV2FactInput,
  impact: ProjectionV2ImpactInput,
  source: SignedSettlementSource,
  seen?: Set<string>
): SignedSettlementImpact {
  const upward = source.relationship === "upward";
  const primaryKind = upward ? "receivable_increase" : "confirmed_cost";
  const payableKind = source.payableDeltaCents < 0n ? "payable_decrease" : "payable_increase";
  const kind = impact.impactKind;
  const signedAmountYuan = kind === primaryKind ? source.signedAmountYuan
    : kind === payableKind && source.payableDeltaCents !== 0n
      ? businessAmountFromLegacyCents(source.payableDeltaCents) : null;
  if (impact.numericProtocolVersion !== 2 || impact.amountCents !== null || !signedAmountYuan ||
    impact.amountYuan !== signedAmountYuan.replace(/^-/, "") ||
    impact.direction !== (signedAmountYuan.startsWith("-") ? "decrease" : "increase") ||
    (upward && (fact.creditorSubject?.kind !== "participating_company" ||
      fact.debtorSubject?.kind !== "construction_enterprise" ||
      impact.subjectKind !== fact.creditorSubject.kind || impact.subjectId !== fact.creditorSubject.id ||
      jsonRecord(impact.impactSnapshot).projectConsolidation !== "exclude_internal")) ||
    seen?.has(kind)) {
    throw new Error("已签结算四位成本、内部应收或原分应付分录不一致");
  }
  seen?.add(kind);
  return { kind: kind === primaryKind ? primaryKind : payableKind, signedAmountYuan };
}

function foldSignedSettlementImpact(
  totals: SignedSettlementTotals,
  fact: ProjectionV2FactInput,
  impact: ProjectionV2ImpactInput,
  source: SignedSettlementSource,
  value: SignedSettlementImpact,
  uncertainty?: SettlementProjectionUncertainty,
  holderAliasByKey?: ReadonlyMap<string, string>
) {
  const { kind, signedAmountYuan } = value;
  uncertainty?.addImpact(fact, kind);
  if (kind === "receivable_increase") {
    totals.internalReceivableYuan = sumProjectionYuan([totals.internalReceivableYuan ?? "0.0000", signedAmountYuan]);
    return;
  }
  const contractKey = contractKeyFromSnapshot(fact.sourceSnapshot);
  if (contractKey && !totals.payableByContract.has(contractKey)) totals.payableByContract.set(contractKey, 0n);
  if (kind === "confirmed_cost") {
    totals.costYuan = sumProjectionYuan([totals.costYuan ?? "0.0000", signedAmountYuan]);
    totals.costByRelationship.set(source.relationship,
      sumProjectionYuan([totals.costByRelationship.get(source.relationship) ?? "0.0000", signedAmountYuan])!);
    foldExactCostAttribution(totals.attribution, fact, impact, signedAmountYuan, holderAliasByKey);
    if (uncertainty) {
      const bearing = fact.costBearingCompanySubject;
      if (bearing) {
        const canonicalId = canonicalCostBearingCompanyId(
          fact.projectId,
          bearing.kind,
          bearing.id,
          holderAliasByKey
        );
        uncertainty.costCompanies.add(`${bearing.kind}\u0000${canonicalId}`);
      } else {
        uncertainty.unattributedCost = true;
      }
    }
    return;
  }
  const payable = source.payableDeltaCents;
  totals.payableCents += payable;
  totals.payableByKind.set(kind, (totals.payableByKind.get(kind) ?? 0n) + payable);
  totals.payableByRelationship.set(source.relationship, (totals.payableByRelationship.get(source.relationship) ?? 0n) + payable);
  if (contractKey) totals.payableByContract.set(contractKey, (totals.payableByContract.get(contractKey) ?? 0n) + payable);
}

/** V1 never silently consumes decimal facts. V2 preserves the source precision. */
export function reduceOperatingProjection(input: ReduceOperatingProjectionV2Input): OperatingProjectionV2ReadModel;
export function reduceOperatingProjection(input: ReduceOperatingProjectionInput): OperatingProjectionReadModel;
export function reduceOperatingProjection(input: ReduceOperatingProjectionInput | ReduceOperatingProjectionV2Input): OperatingProjectionReadModel | OperatingProjectionV2ReadModel {
  const decimalFacts: ProjectionV2FactInput[] = [];
  const legacyFacts: ProjectionFactInput[] = [];
  for (const fact of input.facts) {
    if ("numericProtocolVersion" in fact && fact.numericProtocolVersion === 2) decimalFacts.push(fact as ProjectionV2FactInput);
    else if("numericProtocolVersion" in input&&input.numericProtocolVersion===2&&projectionLegacyContractAmountUnknown(fact))decimalFacts.push(unknownLegacyContractView(fact as ProjectionFactInput));
    else legacyFacts.push(fact as ProjectionFactInput);
  }
  if (!("numericProtocolVersion" in input) || input.numericProtocolVersion !== 2) {
    if (decimalFacts.length || (input.aggregateSeed?.decimalSummary?.count ?? 0) > 0) throw new Error("此经营读取协议不能表达新版四位金额，请使用新版经营读取入口");
    return reduceLegacyOperatingProjection({ ...input, facts: legacyFacts }).model;
  }
  const decimalSeed = input.aggregateSeed?.decimalSummary;
  const v2HolderAliasByKey = canonicalHolderAliasMap(input.holderAliases ?? []);
  let signedSettlement = decimalSeed?.signedSettlement;
  const settlementCandidates = new SettlementProjectionCandidates();
  const directSigned = decimalFacts.filter(fact => fact.sourceType === SIGNED_SETTLEMENT_SOURCE);
  if (directSigned.length) {
    for (const fact of input.facts) settlementCandidates.add(fact);
  }
  const signedDeduplication = directSigned.length ? settlementCandidates.resolve() : undefined;
  const signedUncertainty = input.aggregateSeed?.settlementUncertainty ?? new SettlementProjectionUncertainty();
  const signedDetails: Array<{ fact: ProjectionV2FactInput; impacts: ProjectionV2ImpactInput[]; signedAmounts: string[] }> = [];
  for (const fact of directSigned) {
    const source = signedSettlementSource(fact);
    if (fact.impacts.length !== source.impactCount) throw new Error("已签结算四位经营事实缺少对应影响分录");
    const seen = new Set<string>();
    const detail = { fact, impacts: [] as ProjectionV2ImpactInput[], signedAmounts: [] as string[] };
    for (const impact of fact.impacts) {
      const value = validateSignedSettlementImpact(fact, impact, source, seen);
      if (signedDeduplication!.suppressedFactIds.has(fact.id) ||
        !matchesFilters(fact, impact, input.scope.filters, input.constructionEnterpriseSubjectIds, input.companyEntityVersionIds)) continue;
      foldSignedSettlementImpact(signedSettlement ??= newSignedSettlementTotals(), fact, impact, source, value,
        signedDeduplication!.uncertainFactIds.has(fact.id) ? signedUncertainty : undefined,
        v2HolderAliasByKey);
      detail.impacts.push(impact);
      detail.signedAmounts.push(value.signedAmountYuan);
    }
    if (detail.impacts.length) signedDetails.push(detail);
  }
  const { model: result, rawCashCeilingCents } = reduceLegacyOperatingProjection(
    { ...input, facts: legacyFacts },
    signedDeduplication,
    signedUncertainty,
    signedSettlement?.payableCents
  );
  const summary = (known: string, unknownCount = 0): ProjectionYuanSummary => ({ amountYuan: unknownCount ? null : known, knownSubtotalYuan: known, unknownCount });
  const add = (target: ProjectionYuanSummary, value: string | null) => {
    if (value === null) target.unknownCount += 1;
    else target.knownSubtotalYuan = sumProjectionYuan([target.knownSubtotalYuan, value])!;
    target.amountYuan = target.unknownCount ? null : target.knownSubtotalYuan;
  };
  const commitment = summary(projectionYuanFromCents(result.commitments.contractCommitmentCents)!);
  if (decimalSeed) {
    add(commitment, decimalSeed.commitment.knownSubtotalYuan);
    commitment.unknownCount += decimalSeed.commitment.unknownCount;
    commitment.amountYuan = commitment.unknownCount ? null : commitment.knownSubtotalYuan;
  }
  const relationships = new Map((result.relationshipTotals ?? []).map(row => [row.relationship, { row, value: summary(projectionYuanFromCents(row.contractCommitmentCents)!), hasDecimal: false }]));
  const evidenceRow = (level: EvidenceLevel): ProjectionYuanSummary & { factCount: number; amountCents: string | null } => ({ ...result.evidence[level], ...summary(projectionYuanFromCents(result.evidence[level].amountCents)!) });
  const evidence: OperatingProjectionV2ReadModel["evidence"] = { A: evidenceRow("A"), B: evidenceRow("B"), C: evidenceRow("C"), gapFactCount: result.evidence.gapFactCount, gapAmountCents: result.evidence.gapAmountCents };
  const details: OperatingProjectionV2ReadModel["details"] = result.details.map(row => ({ ...row, signedImpactYuan: businessAmountFromLegacyCents(row.signedImpactCents), amountState: row.signedImpactCents === null ? "unknown" : "known" }));
  const sourceDrilldown: OperatingProjectionV2ReadModel["sourceDrilldown"] = result.sourceDrilldown.map(row => ({ ...row, ...summary(projectionYuanFromCents(row.signedImpactCents)!) }));
  let selectedDecimalCount = (decimalSeed?.sourceGroups.contract_version?.count ?? 0) + (decimalSeed?.sourceGroups[CONTRACT_SIGNED_CHANGE_SOURCE_TYPE]?.count ?? 0) + (decimalSeed?.sourceGroups.contract_economic_review?.count ?? 0);
  let confirmedCostYuan = decimalSeed?.confirmedCostYuan;
  let reimbursementPayableCents = decimalSeed?.reimbursementPayableCents ?? 0n;
  const reimbursementAttribution = decimalSeed?.reimbursementAttribution ?? newExactCostAttribution();
  let ownerSettlement = decimalSeed?.ownerSettlement ? { ...decimalSeed.ownerSettlement } : undefined;
  if (decimalSeed) {
    result.asOf.retroactiveFactCount += decimalSeed.retroactiveFactCount;
    for (const level of EVIDENCE_LEVELS) {
      const row = decimalSeed.evidence[level];
      if (!row.count) continue;
      evidence[level].factCount += row.count;
      evidence[level].amountCents = null;
      add(evidence[level], row.knownSubtotalYuan);
      evidence[level].unknownCount += row.unknownCount;
      evidence[level].amountYuan = evidence[level].unknownCount ? null : evidence[level].knownSubtotalYuan;
    }
    for (const [relationship, value] of Object.entries(decimalSeed.relationships)) {
      const row = relationships.get(relationship as ContractRelationship);
      if (!row || !value) continue;
      add(row.value, value.knownSubtotalYuan);
      row.value.unknownCount += value.unknownCount;
      row.value.amountYuan = row.value.unknownCount ? null : row.value.knownSubtotalYuan;
      row.hasDecimal = true;
    }
    for (const sourceType of ["contract_version", CONTRACT_SIGNED_CHANGE_SOURCE_TYPE, "contract_economic_review", CONTRACT_WORK_COMPLETION_SOURCE, EXPENSE_CLAIM_APPROVAL_SOURCE_TYPE, SIGNED_SETTLEMENT_SOURCE] as const) {
      const group = decimalSeed.sourceGroups[sourceType];
      if (group?.count) sourceDrilldown.push({ projectId: input.scope.projectIds[0] ?? "", sourceType, sourceTypeLabel: sourceTypeLabel(sourceType), sourceBusinessId: "", sourceBusinessCode: "", factCount: group.count, impactCount: group.impactCount ?? group.count, signedImpactCents: null, amountYuan: group.amountYuan, knownSubtotalYuan: group.knownSubtotalYuan, unknownCount: group.unknownCount });
    }
  }
  for (const { fact, impacts, signedAmounts } of signedDetails) {
    if (fact.confirmedAt > input.cutoffAt) result.asOf.retroactiveFactCount += 1;
    evidence.A.factCount += 1;
    evidence.A.amountCents = null;
    add(evidence.A, fact.amountYuan);
    sourceDrilldown.push({ projectId: fact.projectId, sourceType: fact.sourceType, sourceTypeLabel: sourceTypeLabel(fact.sourceType),
      sourceBusinessId: fact.sourceBusinessId, sourceBusinessCode: fact.sourceBusinessCode, factCount: 1, impactCount: impacts.length,
      signedImpactCents: null, ...summary(sumProjectionYuan(signedAmounts)!) });
    for (const impact of impacts) {
      details.push({
        ...toOperatingProjectionPublicDetail(fact, impact, input.cutoffAt),
        factId: fact.id, impactId: impact.id, projectId: fact.projectId, sourceType: fact.sourceType,
        sourceBusinessId: fact.sourceBusinessId, factKind: fact.factKind, impactKind: impact.impactKind,
        direction: impact.direction, signedImpactYuan: impact.direction === "decrease" ? `-${impact.amountYuan}` : impact.amountYuan,
        amountState: "known", subjectRole: impact.subjectRole ?? null, subjectKind: impact.subjectKind ?? null,
        subjectId: impact.subjectId ?? null, description: impact.description ?? null, sourceReferenceIds: sourceReferenceIds(fact.sourceSnapshot)
      });
    }
  }
  for (const fact of decimalFacts) {
    if (fact.sourceType === SIGNED_SETTLEMENT_SOURCE) continue;
    if (fact.sourceType === EXPENSE_CLAIM_APPROVAL_SOURCE_TYPE) {
      const source = exactReimbursementSource(fact);
      if (fact.impacts.length !== source.impactCount) throw new Error("报销确认成本或应付分录数量不一致");
      const seen = new Set<string>();
      const selected = fact.impacts.filter(impact => {
        const value = exactReimbursementImpact(fact, impact, source, seen);
        if (!matchesFilters(fact, impact, input.scope.filters, input.constructionEnterpriseSubjectIds, input.companyEntityVersionIds)) return false;
        if ("costYuan" in value) {
          confirmedCostYuan = sumProjectionYuan([confirmedCostYuan ?? "0.0000", value.costYuan])!;
          foldExactCostAttribution(reimbursementAttribution, fact, impact, value.costYuan, v2HolderAliasByKey);
        } else reimbursementPayableCents += value.payableCents;
        return true;
      });
      if (!selected.length) continue;
      if (fact.confirmedAt > input.cutoffAt) result.asOf.retroactiveFactCount += 1;
      evidence.A.factCount += 1;
      evidence.A.amountCents = null;
      add(evidence.A, fact.amountYuan);
      sourceDrilldown.push({ projectId: fact.projectId, sourceType: fact.sourceType, sourceTypeLabel: sourceTypeLabel(fact.sourceType),
        sourceBusinessId: fact.sourceBusinessId, sourceBusinessCode: fact.sourceBusinessCode, factCount: 1, impactCount: selected.length,
        signedImpactCents: null, ...summary(sumProjectionYuan(selected.map(impact => impact.projectedCostYuan ?? impact.amountYuan))!) });
      for (const impact of selected) {
        details.push({
          ...toOperatingProjectionPublicDetail(fact, impact, input.cutoffAt),
          factId: fact.id, impactId: impact.id, projectId: fact.projectId,
          sourceType: fact.sourceType, sourceBusinessId: fact.sourceBusinessId, factKind: fact.factKind,
          impactKind: impact.impactKind, direction: impact.direction, signedImpactCents: null,
          signedImpactYuan: impact.projectedCostYuan ?? impact.amountYuan, amountState: "known",
          subjectRole: impact.subjectRole ?? null, subjectKind: impact.subjectKind ?? null,
          subjectId: impact.subjectId ?? null, description: impact.description ?? null,
          sourceReferenceIds: sourceReferenceIds(fact.sourceSnapshot)
        });
      }
      continue;
    }
    if (fact.sourceType === OWNER_SETTLEMENT_SOURCE) {
      if (fact.impacts.length !== 2 || new Set(fact.impacts.map(impact => impact.impactKind)).size !== 2) {
        throw new Error("业主结算须同时包含收入与应收分录");
      }
      let selected = false;
      for (const impact of fact.impacts) {
        const signed = signedOwnerSettlementImpact(fact, impact);
        if (!matchesFilters(fact, impact, input.scope.filters, input.constructionEnterpriseSubjectIds, input.companyEntityVersionIds)) continue;
        selected = true;
        ownerSettlement ??= { incomeYuan: "0.0000", receivableYuan: "0.0000" };
        addOwnerSettlementImpact(ownerSettlement, impact, signed);
      }
      if (selected) {
        if (fact.confirmedAt > input.cutoffAt) result.asOf.retroactiveFactCount += 1;
        const level = fact.evidenceLevel as EvidenceLevel;
        evidence[level].factCount += 1;
        evidence[level].amountCents = null;
        add(evidence[level], fact.amountYuan);
      }
      continue;
    }
    if (fact.sourceType === CONTRACT_WORK_COMPLETION_SOURCE) {
      if (fact.impacts.length !== 1) throw new Error("履约成本须且仅须一条分录");
      const impact = fact.impacts[0];
      const amount = contractWorkCompletionCost(fact, impact);
      if (!matchesFilters(fact, impact, input.scope.filters, input.constructionEnterpriseSubjectIds, input.companyEntityVersionIds)) continue;
      confirmedCostYuan = sumProjectionYuan([confirmedCostYuan ?? "0.0000", amount])!;
      if (fact.confirmedAt > input.cutoffAt) result.asOf.retroactiveFactCount += 1;
      evidence.A.factCount += 1;
      evidence.A.amountCents = null;
      add(evidence.A, amount);
      sourceDrilldown.push({ projectId: fact.projectId, sourceType: fact.sourceType, sourceTypeLabel: sourceTypeLabel(fact.sourceType),
        sourceBusinessId: fact.sourceBusinessId, sourceBusinessCode: fact.sourceBusinessCode, factCount: 1, impactCount: 1,
        signedImpactCents: null, ...summary(amount) });
      continue;
    }
    if (!["contract_version", CONTRACT_SIGNED_CHANGE_SOURCE_TYPE, "contract_economic_review"].includes(fact.sourceType) || fact.factKind !== "downstream_contract" || fact.amountCents !== null || fact.impacts.length !== 1 || !EVIDENCE_LEVEL_SET.has(fact.evidenceLevel)) throw new Error("新版经营读取仅支持合法合同承诺事实");
    const impact = fact.impacts[0];
    const amountYuan = normalizeBusinessAmount(fact.amountYuan);
    if (fact.sourceType === "contract_economic_review" && (amountYuan === null || amountYuan === "0.0000")) throw new Error("履约复核调整必须保留已确认非零金额");
    if (fact.sourceType === CONTRACT_SIGNED_CHANGE_SOURCE_TYPE && (amountYuan === null || amountYuan === "0.0000")) throw new Error("合同补充协议调整必须保留已确认非零金额");
    if (impact.numericProtocolVersion !== 2 || impact.amountCents !== null || impact.amountYuan !== amountYuan || impact.impactKind !== "contract_commitment_reference" || (amountYuan === null ? impact.direction !== "notice" : !["increase", "decrease"].includes(impact.direction))) throw new Error("合同承诺影响与事实金额或待确定状态不一致");
    if (!matchesFilters(fact, impact, input.scope.filters, input.constructionEnterpriseSubjectIds, input.companyEntityVersionIds)) continue;
    selectedDecimalCount += 1;
    if(fact.confirmedAt>input.cutoffAt)result.asOf.retroactiveFactCount+=1;
    const signedYuan = amountYuan === null ? null : impact.direction === "decrease" && amountYuan !== "0.0000" ? `-${amountYuan}` : amountYuan;
    add(commitment, signedYuan);
    const relation = relationships.get(operatingContractRelationship(fact.sourceType, fact.sourceSnapshot));
    if (relation) { add(relation.value, signedYuan); relation.hasDecimal = true; }
    const level = fact.evidenceLevel as EvidenceLevel;
    evidence[level].factCount += 1;
    evidence[level].amountCents = null;
    add(evidence[level], amountYuan);
    sourceDrilldown.push({ projectId: fact.projectId, sourceType: fact.sourceType, sourceTypeLabel: sourceTypeLabel(fact.sourceType), sourceBusinessId: fact.sourceBusinessId, sourceBusinessCode: fact.sourceBusinessCode, factCount: 1, impactCount: 1, signedImpactCents: null, ...summary(signedYuan ?? "0.0000", signedYuan === null ? 1 : 0) });
    details.push({ factId: fact.id, impactId: impact.id, projectId: fact.projectId, projectCode: fact.projectCode, projectName: fact.projectName, sourceType: fact.sourceType, sourceTypeLabel: sourceTypeLabel(fact.sourceType), sourceBusinessId: fact.sourceBusinessId, sourceBusinessCode: fact.sourceBusinessCode, factKind: fact.factKind, factKindLabel: factKindLabel(fact.factKind), contractRelationshipLabel: CONTRACT_RELATIONSHIP_LABELS[operatingContractRelationship(fact.sourceType, fact.sourceSnapshot)], evidenceLevel: fact.evidenceLevel, occurredAt: fact.occurredAt, confirmedAt: fact.confirmedAt, confirmedAfterAsOf: fact.confirmedAt > input.cutoffAt, impactKind: impact.impactKind, impactKindLabel: impactKindLabel(impact.impactKind), direction: impact.direction, signedImpactCents: null, ...(fact.sourceNumericProtocolVersion===1?{numericProtocolVersion:1 as const,sourceNumericProtocolVersion:1 as const,sourceAmountCents:fact.sourceAmountCents!.toString()}:{numericProtocolVersion:2 as const}), signedImpactYuan: signedYuan, amountState: signedYuan === null ? "unknown" : "known", subjectRole: impact.subjectRole ?? null, subjectKind: impact.subjectKind ?? null, subjectId: impact.subjectId ?? null, costCategoryCode: null, fundPurpose: null, description: impact.description ?? null, sourceReferenceIds: sourceReferenceIds(fact.sourceSnapshot) });
  }
  if (signedSettlement?.costYuan != null) {
    confirmedCostYuan = sumProjectionYuan([confirmedCostYuan ?? "0.0000", signedSettlement.costYuan])!;
  }
  const exactInternalReceivable = signedSettlement?.internalReceivableYuan;
  const includeInternalReceivable = input.scope.kind === "company" || Boolean(input.scope.filters?.companyEntityId);
  const addCents = (base: ApiMoney, delta: bigint): ApiMoney => base === null ? null : (BigInt(base) + delta).toString();
  const operating = {
    ...result.operating,
    payableCents: addCents(result.operating.payableCents, reimbursementPayableCents),
    confirmedIncomeCents: ownerSettlement ? null : result.operating.confirmedIncomeCents,
    receivableCents: ownerSettlement || (includeInternalReceivable && exactInternalReceivable != null) ? null : result.operating.receivableCents,
    ...(exactInternalReceivable != null ? {
      internalReceivableCents: null,
      internalReceivableYuan: sumProjectionYuan([projectionYuanFromCents(result.operating.internalReceivableCents ?? null), exactInternalReceivable])
    } : {}),
    confirmedCostCents: confirmedCostYuan === undefined ? result.operating.confirmedCostCents : null,
    confirmedCostYuan: sumProjectionYuan([projectionYuanFromCents(result.operating.confirmedCostCents),
      confirmedCostYuan ?? "0.0000"]),
    confirmedIncomeYuan: sumProjectionYuan([
      projectionYuanFromCents(result.operating.confirmedIncomeCents), ownerSettlement?.incomeYuan ?? "0.0000"
    ])!,
    nonOperatingIncomeCents: result.operating.nonOperatingIncomeCents,
    nonOperatingIncomeYuan: projectionYuanFromCents(result.operating.nonOperatingIncomeCents)!,
    receivableYuan: sumProjectionYuan([
      projectionYuanFromCents(result.operating.receivableCents), ownerSettlement?.receivableYuan ?? "0.0000",
      includeInternalReceivable ? exactInternalReceivable ?? "0.0000" : "0.0000"
    ])
  };
  const costDecrease = confirmedCostYuan?.startsWith("-") ? confirmedCostYuan.slice(1) : `-${confirmedCostYuan ?? "0.0000"}`;
  const profitAndLoss = {
    ...result.profitAndLoss,
    currentOperatingProfitCents: ownerSettlement || confirmedCostYuan !== undefined ? null : result.profitAndLoss.currentOperatingProfitCents,
    currentOperatingProfitYuan: sumProjectionYuan([
      projectionYuanFromCents(result.profitAndLoss.currentOperatingProfitCents), ownerSettlement?.incomeYuan ?? "0.0000", costDecrease
    ]),
    currentEstimatedProfitCents: ownerSettlement || confirmedCostYuan !== undefined ? null : result.profitAndLoss.currentEstimatedProfitCents,
    currentEstimatedProfitYuan: sumProjectionYuan([
      projectionYuanFromCents(result.profitAndLoss.currentEstimatedProfitCents), ownerSettlement?.incomeYuan ?? "0.0000", costDecrease
    ])
  };
  const contractDrilldown = new Map(result.contractDrilldown.map(row => [row.contractKey, row]));
  for (const [contractKey, delta] of signedSettlement?.payableByContract ?? []) {
    const prior = contractDrilldown.get(contractKey) ?? { contractKey, settledCents: "0", paidCents: "0", unpaidCents: "0" };
    const settledCents = signedUncertainty.contractSettlements.has(contractKey) ? null : addCents(prior.settledCents, delta);
    contractDrilldown.set(contractKey, { ...prior, settledCents, unpaidCents: settledCents === null
      ? null : nonNegative(BigInt(settledCents) - BigInt(prior.paidCents)).toString() });
  }
  const impactTotalsByKind = { ...result.impactTotalsByKind,
    ...(selectedDecimalCount ? { contract_commitment_reference: null } : {}),
    ...(confirmedCostYuan !== undefined ? { confirmed_cost: null } : {}),
    ...(exactInternalReceivable != null ? { receivable_increase: null } : {})
  };
  const payableIncrease = reimbursementPayableCents + (signedSettlement?.payableByKind.get("payable_increase") ?? 0n);
  const payableDecrease = signedSettlement?.payableByKind.get("payable_decrease") ?? 0n;
  for (const [kind, delta] of [["payable_increase", payableIncrease], ["payable_decrease", payableDecrease]] as const) {
    if (delta !== 0n) impactTotalsByKind[kind] = signedUncertainty.impactKinds.has(kind) ? null
      : addCents(impactTotalsByKind[kind] === undefined ? "0" : impactTotalsByKind[kind], delta);
  }
  return { ...result, schema: "operating_projection/V2", numericProtocolVersion: 2, operating, profitAndLoss,
    contractDrilldown: [...contractDrilldown.values()].sort((left, right) => left.contractKey.localeCompare(right.contractKey)),
    costAttribution: versionedCostAttribution(result.costAttribution, signedUncertainty.costCompanies, reimbursementAttribution,
      ...(signedSettlement ? [signedSettlement.attribution] : [])),
    distribution:
      !ownerSettlement &&
      confirmedCostYuan === undefined &&
      reimbursementAttribution.totalYuan === null &&
      reimbursementPayableCents === 0n &&
      signedSettlement?.costYuan == null
        ? result.distribution
        : distributionWithExactOperatingAmounts(
            result,
            operating.payableCents,
            profitAndLoss.currentEstimatedProfitYuan,
            rawCashCeilingCents
          ),
    commitments: { contractCommitmentCents: selectedDecimalCount ? null : result.commitments.contractCommitmentCents, contractCommitmentYuan: commitment.amountYuan, knownContractCommitmentYuan: commitment.knownSubtotalYuan, unknownContractCommitmentCount: commitment.unknownCount },
    relationshipTotals: [...relationships.values()].map(({ row, value, hasDecimal }) => {
      const expense = row.relationship === "non_contract" ? reimbursementAttribution.totalYuan : null;
      const signedCost = signedSettlement?.costByRelationship.get(row.relationship);
      const signedPayable = signedSettlement?.payableByRelationship.get(row.relationship) ?? 0n;
      return { ...row,
        contractCommitmentCents: hasDecimal ? null : row.contractCommitmentCents,
        contractCommitmentYuan: value.amountYuan, knownContractCommitmentYuan: value.knownSubtotalYuan,
        unknownContractCommitmentCount: value.unknownCount,
        confirmedCostCents: expense === null && signedCost === undefined ? row.confirmedCostCents : null,
        confirmedCostYuan: sumProjectionYuan([projectionYuanFromCents(row.confirmedCostCents), expense ?? "0.0000", signedCost ?? "0.0000"]),
        payableCents: addCents(row.payableCents, signedPayable + (row.relationship === "non_contract" ? reimbursementPayableCents : 0n)),
        ...(row.relationship === "upward" && exactInternalReceivable != null ? {
          receivableCents: null,
          receivableYuan: sumProjectionYuan([projectionYuanFromCents(row.receivableCents), exactInternalReceivable])
        } : {})
      };
    }),
    evidence, details, sourceDrilldown, impactTotalsByKind
  };
}

function reduceLegacyOperatingProjection(
  input: ReduceOperatingProjectionInput,
  signedDeduplication?: SettlementProjectionDeduplication,
  signedUncertainty?: SettlementProjectionUncertainty,
  signedPayableCents = 0n
): { model: OperatingProjectionReadModel; rawCashCeilingCents: bigint | null } {
  const restrictionIntegrity = validateRestrictionIntegrity(input);
  const holderAliasByKey = canonicalHolderAliasMap(input.holderAliases ?? []);
  const notices: string[] = [
    ...(input.aggregateSeed?.notices ?? []),
    ...restrictionIntegrity.notices
  ];
  let moneyComplete = (input.aggregateSeed?.moneyComplete ?? true) &&
    !restrictionIntegrity.conflict;
  const relationshipTotals = new Map<string, bigint>(input.aggregateSeed?.relationshipTotals ?? []);
  const totals = new Map<ReducerImpactKind, bigint>(
    Object.entries(input.aggregateSeed?.totals ?? {}) as Array<[ReducerImpactKind, bigint]>
  );
  const evidence = input.aggregateSeed?.evidence ?? {
    A: { factCount: 0, amountCents: 0n },
    B: { factCount: 0, amountCents: 0n },
    C: { factCount: 0, amountCents: 0n }
  } satisfies Record<EvidenceLevel, { factCount: number; amountCents: bigint }>;
  const details: OperatingProjectionDetail[] = [];
  const sourceGroups = new Map<string, {
    projectId: string;
    sourceType: string;
    sourceBusinessId: string;
    sourceBusinessCode: string;
    factCount: number;
    impactCount: number;
    signedImpactCents: bigint;
  }>();
  for (const group of input.aggregateSeed?.sourceGroups ?? []) {
    sourceGroups.set(`stream\u0000${group.sourceType}`, {
      projectId: input.scope.projectIds[0] ?? "",
      sourceType: group.sourceType,
      sourceBusinessId: "",
      sourceBusinessCode: "",
      factCount: group.factCount,
      impactCount: group.impactCount,
      signedImpactCents: group.signedImpactCents
    });
  }
  const cashNetByFact = new Map<string, bigint>();
  const publicCashNetByFact = new Map<string, bigint>();
  const settlements = new SettlementProjectionCandidates();
  if (!input.aggregateSeed) {
    for (const fact of input.facts) settlements.add(fact);
  }
  const settlementDeduplication = signedDeduplication ?? settlements.resolve();
  const settlementUncertainty = input.aggregateSeed?.settlementUncertainty ?? signedUncertainty ?? new SettlementProjectionUncertainty();
  moneyComplete &&= settlementDeduplication.moneyComplete;
  notices.push(...settlementDeduplication.notices);
  const costByBearingCompany = new Map<string, { kind: string; id: string; name: string | null; costCents: bigint }>();
  let unattributedCostCents = 0n;
  let publicCashCostCents = 0n;
  const contractDrilldown = new Map<string, { settledCents: bigint; paidCents: bigint }>();
  const constructionEnterpriseFundsNetByFact = new Map<string, bigint>();
  const downstreamExternalCashNetByFact = new Map<string, bigint>();
  const suppressedOpeningRemittanceFactIds = new Set<string>();
  const internalTransferCashFactIds = new Set<string>();
  const directSourceReferenceBonusByFact = new Map<string, bigint>();
  let directHistoricalOpeningPaid = 0n;
  let directHistoricalOpeningExternalPaid = 0n;
  let directHistoricalOpeningOwnerReceipts = 0n;
  let directHistoricalOpeningAffiliateRemittanceOffset = 0n;
  let directOutboundLoanOffsetPaid = 0n;
  const selectedHolderCashBalances = new Map<string, bigint>(
    input.aggregateSeed?.selectedHolderCashBalances ?? []
  );
  const sourceReferencesByFact = new Map<string, string[]>();
  let frozenFundsFromFacts = 0n;
  let retroactiveFactCount = input.aggregateSeed?.retroactiveFactCount ?? 0;

  for (const fact of input.aggregateSeed ? [] : input.facts) {
    if (settlementDeduplication.suppressedFactIds.has(fact.id)) continue;
    const { factSelected, matchingImpacts } = selectFactImpacts(input, fact);
    if (!factSelected) continue;
    const evidenceKnown = EVIDENCE_LEVEL_SET.has(fact.evidenceLevel);
    if (!evidenceKnown) {
      moneyComplete = false;
      notices.push("经营记录存在未识别的凭证等级，金额汇总已暂停展示。");
    }

    if (evidenceKnown) {
      const level = fact.evidenceLevel as EvidenceLevel;
      evidence[level].factCount += 1;
      evidence[level].amountCents += fact.amountCents;
    }
    const confirmedAfterAsOf = fact.confirmedAt > input.cutoffAt;
    sourceReferencesByFact.set(fact.id, sourceReferenceIds(fact.sourceSnapshot));
    if (confirmedAfterAsOf) retroactiveFactCount += 1;

    let sourceGroup: {
      projectId: string;
      sourceType: string;
      sourceBusinessId: string;
      sourceBusinessCode: string;
      factCount: number;
      impactCount: number;
      signedImpactCents: bigint;
    } | null = null;
    if (matchingImpacts.length > 0) {
      const groupKey = `${fact.projectId}\u0000${fact.sourceType}\u0000${fact.sourceBusinessId}`;
      sourceGroup = sourceGroups.get(groupKey) ?? {
        projectId: fact.projectId,
        sourceType: fact.sourceType,
        sourceBusinessId: fact.sourceBusinessId,
        sourceBusinessCode: fact.sourceBusinessCode,
        factCount: 0,
        impactCount: 0,
        signedImpactCents: 0n
      };
      sourceGroup.factCount += 1;
      sourceGroups.set(groupKey, sourceGroup);
    }
    const factHasCashImpact =
      fact.evidenceLevel !== "C" &&
      fact.impacts.some(
        (impact) => impact.direction !== "notice" && isAnyCashImpactKind(impact.impactKind)
      );
    const factHasCompanyFundsImpact =
      fact.evidenceLevel !== "C" &&
      fact.impacts.some(
        (impact) => impact.direction !== "notice" && isCompanyFundsImpactKind(impact.impactKind)
      );
    let factPayableSigned = 0n;
    let factPayableImpactCount = 0;
    let factConfirmedCostSigned = 0n;
    let factConfirmedCostImpactCount = 0;
    let factReceivableDecreaseSigned = 0n;
    let factReceivableDecreaseImpactCount = 0;
    for (const impact of matchingImpacts) {
      const kindKnown = IMPACT_KIND_SET.has(impact.impactKind);
      const directionKnown = IMPACT_DIRECTIONS.has(impact.direction);
      const signed = signedAmount(impact);
      if (!kindKnown || !directionKnown || signed === null) {
        moneyComplete = false;
        notices.push("存在未识别的经营记录类型、方向或金额，金额汇总已暂停展示。");
      }
      if (impact.direction === "notice" &&
          !NOTICE_IMPACT_KINDS.has(impact.impactKind as OperatingImpactKind)) {
        moneyComplete = false;
        notices.push("金额记录被错误标记为仅提示，金额汇总已暂停展示。");
      }
      const financialSigned = kindKnown && directionKnown && signed !== null &&
        impact.direction !== "notice" && fact.evidenceLevel !== "C"
          ? signed
          : null;
      const rawProjectionSigned = kindKnown &&
        impact.impactKind === "contract_commitment_reference" &&
        impact.direction === "notice" &&
        fact.evidenceLevel !== "C"
          ? impact.amountCents
          : financialSigned;
      const projectionSigned = rawProjectionSigned === null
        ? null
        : normalizedProjectionSigned(fact, impact, rawProjectionSigned);
      if (projectionSigned !== null) {
        const kind = impact.impactKind as ReducerImpactKind;
        const uncertainSettlement = settlementDeduplication.uncertainFactIds.has(fact.id);
        if (uncertainSettlement && kind !== "public_cash_funds_increase") settlementUncertainty.addImpact(fact, kind);
        totals.set(kind, (totals.get(kind) ?? 0n) + projectionSigned);
        frozenFundsFromFacts += signedFrozenFundsImpact(fact.sourceType, kind, impact.amountCents, projectionSigned);
        foldRelationship(relationshipTotals, fact, kind, projectionSigned, input.scope.filters?.companyEntityId);
        if (kind === "payable_increase" || kind === "payable_decrease") {
          factPayableSigned += projectionSigned;
          factPayableImpactCount += 1;
        } else if (kind === "confirmed_cost") {
          factConfirmedCostSigned += projectionSigned;
          factConfirmedCostImpactCount += 1;
        } else if (kind === "receivable_decrease") {
          factReceivableDecreaseSigned += projectionSigned;
          factReceivableDecreaseImpactCount += 1;
        }
        if (CASH_IMPACT_KINDS.has(kind as OperatingImpactKind)) {
          cashNetByFact.set(fact.id, (cashNetByFact.get(fact.id) ?? 0n) + projectionSigned);
          if (isInternalTransferCashImpact(fact, impact)) {
            internalTransferCashFactIds.add(fact.id);
          }
          const holder = restrictionIntegrity.holderByImpactId.get(impact.id);
          if (holder) {
            selectedHolderCashBalances.set(
              holder,
              (selectedHolderCashBalances.get(holder) ?? 0n) + projectionSigned
            );
          }
        } else if (
          kind === "public_cash_funds_decrease" ||
          kind === "public_cash_funds_increase"
        ) {
          publicCashNetByFact.set(fact.id, (publicCashNetByFact.get(fact.id) ?? 0n) + projectionSigned);
        }
        if (kind === "confirmed_cost") {
          const bearing = foldCostBearing(costByBearingCompany, fact, impact, projectionSigned,
            uncertainSettlement ? settlementUncertainty.costCompanies : undefined,
            holderAliasByKey);
          if (uncertainSettlement) settlementUncertainty.addCostBearing(bearing);
          unattributedCostCents += bearing.unassigned;
          publicCashCostCents += bearing.cash;
          if (impact.cashAttributionNeedsReview) notices.push(CASH_ATTRIBUTION_REVIEW_NOTICE);
        }
        if (
          fact.factKind === "downstream_settlement" ||
          fact.factKind === "downstream_payment"
        ) {
          const contractKey = contractKeyFromSnapshot(fact.sourceSnapshot);
          if (contractKey) {
            const row = contractDrilldown.get(contractKey) ?? {
              settledCents: 0n,
              paidCents: 0n
            };
            const payableKind =
              kind === "payable_increase" || kind === "payable_decrease";
            if (payableKind && fact.factKind === "downstream_settlement") {
              row.settledCents += projectionSigned;
            }
            if (payableKind && fact.factKind === "downstream_payment") {
              row.paidCents -= projectionSigned;
            }
            contractDrilldown.set(contractKey, row);
          }
        }
        if (kind === "construction_enterprise_funds_increase" || kind === "construction_enterprise_funds_decrease") {
          constructionEnterpriseFundsNetByFact.set(
            fact.id,
            (constructionEnterpriseFundsNetByFact.get(fact.id) ?? 0n) + projectionSigned
          );
        }
        if (tracksProjectExternalPaid(fact) && PROJECT_EXTERNAL_PAYMENT_KINDS.has(kind)) {
          downstreamExternalCashNetByFact.set(
            fact.id,
            (downstreamExternalCashNetByFact.get(fact.id) ?? 0n) + projectionSigned
          );
        }
      }
      sourceGroup!.impactCount += 1;
      sourceGroup!.signedImpactCents += projectionSigned ?? 0n;
      details.push({
        factId: fact.id,
        impactId: impact.id,
        projectId: fact.projectId,
        projectCode: fact.projectCode,
        projectName: fact.projectName,
        sourceType: fact.sourceType,
        sourceTypeLabel: sourceTypeLabel(fact.sourceType),
        sourceBusinessId: fact.sourceBusinessId,
        sourceBusinessCode: fact.sourceBusinessCode,
        factKind: fact.factKind,
        factKindLabel: factKindLabel(fact.factKind),
        contractRelationshipLabel: CONTRACT_RELATIONSHIP_LABELS[operatingContractRelationship(fact.sourceType, fact.sourceSnapshot)],
        evidenceLevel: fact.evidenceLevel,
        occurredAt: fact.occurredAt,
        confirmedAt: fact.confirmedAt,
        confirmedAfterAsOf,
        impactKind: impact.impactKind,
        impactKindLabel: impactKindLabel(impact.impactKind),
        direction: impact.direction,
        signedImpactCents: projectionSigned === null ? null : apiMoney(projectionSigned),
        subjectRole: impact.subjectRole ?? null,
        subjectKind: impact.subjectKind ?? null,
        subjectId: impact.subjectId ?? null,
        costCategoryCode: impact.costCategoryCode ?? null,
        fundPurpose: impact.fundPurpose ?? null,
        description: impact.description ?? null,
        sourceReferenceIds: sourceReferencesByFact.get(fact.id) ?? []
      });
    }
    const openingAdjustments = classifyFactOpeningAdjustments({
      fact,
      scope: input.scope,
      factHasCashImpact,
      factHasCompanyFundsImpact,
      matchingImpactCount: matchingImpacts.length,
      cashNetCents: cashNetByFact.get(fact.id) ?? 0n,
      publicCashNetCents: publicCashNetByFact.get(fact.id) ?? 0n,
      constructionEnterpriseFundsNetCents: constructionEnterpriseFundsNetByFact.get(fact.id) ?? 0n,
      payableSignedCents: factPayableSigned,
      payableImpactCount: factPayableImpactCount,
      confirmedCostSignedCents: factConfirmedCostSigned,
      confirmedCostImpactCount: factConfirmedCostImpactCount,
      receivableDecreaseSignedCents: factReceivableDecreaseSigned,
      receivableDecreaseImpactCount: factReceivableDecreaseImpactCount
    });
    directHistoricalOpeningPaid += openingAdjustments.historicalOpeningPaidCents;
    directHistoricalOpeningExternalPaid += openingAdjustments.historicalOpeningExternalPaidCents;
    directHistoricalOpeningOwnerReceipts += openingAdjustments.historicalOpeningOwnerReceiptsCents;
    directHistoricalOpeningAffiliateRemittanceOffset +=
      openingAdjustments.historicalOpeningAffiliateRemittanceOffsetCents;
    const factOutboundLoanOffsetDelta = outboundLoanOffsetPaidDelta({
      fact,
      payableImpactCount: factPayableImpactCount
    });
    directOutboundLoanOffsetPaid += factOutboundLoanOffsetDelta;
    const sourceRefBonus =
      (includesOpeningPaidInSourceReferenceOutflow(fact.sourceType)
        ? openingAdjustments.historicalOpeningPaidCents
        : 0n) + factOutboundLoanOffsetDelta;
    if (sourceRefBonus !== 0n) {
      directSourceReferenceBonusByFact.set(fact.id, sourceRefBonus);
    }
    if (openingAdjustments.suppressOpeningRemittanceCashOutflow) {
      suppressedOpeningRemittanceFactIds.add(fact.id);
    }
  }

  const total = (kind: ReducerImpactKind) => totals.get(kind) ?? 0n;
  const sumKinds = (...kinds: ReducerImpactKind[]) =>
    kinds.reduce((sum, kind) => sum + total(kind), 0n);
  const contractCommitment = total("contract_commitment_reference");
  const confirmedIncome = total("confirmed_income");
  const nonOperatingIncome = total("non_operating_income");
  const confirmedCost = total("confirmed_cost");
  const internalReceivable = (relationshipTotals.get("upward:receivable_increase") ?? 0n) + (relationshipTotals.get("upward:receivable_decrease") ?? 0n);
  const receivable = sumKinds("receivable_increase", "receivable_decrease") - (input.scope.kind === "company" || input.scope.filters?.companyEntityId ? 0n : internalReceivable);
  // Include the whole-cent settlement delta and refund-restored payables before clamping available cash.
  const refundRestoredPayableCents = (input.refundPayableRestorations ?? []).reduce(
    (sum, item) => sum + item.amountCents,
    0n
  );
  const refundPaidOffsetsByContract = new Map<string, bigint>();
  for (const item of input.refundPayableRestorations ?? []) {
    if (item.contractKey) {
      refundPaidOffsetsByContract.set(
        item.contractKey,
        (refundPaidOffsetsByContract.get(item.contractKey) ?? 0n) + item.amountCents
      );
    }
    if (item.relationship) {
      const key = `${item.relationship}:payable_increase`;
      relationshipTotals.set(key, (relationshipTotals.get(key) ?? 0n) + item.amountCents);
    }
  }
  const payable = sumKinds("payable_increase", "payable_decrease") + signedPayableCents + refundRestoredPayableCents;
  const constructionEnterpriseFunds = sumKinds(
    "construction_enterprise_funds_increase",
    "construction_enterprise_funds_decrease"
  );
  const companyProjectFunds = sumKinds(
    "company_project_funds_increase",
    "company_project_funds_decrease"
  );
  const companyAdvance = sumKinds(
    "company_advance_for_project_increase",
    "company_advance_for_project_decrease"
  );
  const companyReturnable = sumKinds(
    "company_returnable_to_project_increase",
    "company_returnable_to_project_decrease"
  );
  const interSubject = sumKinds(
    "inter_subject_balance_increase",
    "inter_subject_balance_decrease"
  );
  const estimatedClearing = total("estimated_clearing_expense");
  const necessaryReserve = sumKinds(
    "necessary_expense_reserve_increase",
    "necessary_expense_reserve_decrease"
  );
  const disputedFunds = sumKinds(
    "project_disputed_funds_increase",
    "project_disputed_funds_decrease"
  );
  const frozenFunds = input.aggregateSeed
    ? (input.aggregateSeed.frozenFundsCents ?? sumKinds(
        "construction_enterprise_funds_freeze",
        "construction_enterprise_funds_release"
      ))
    : frozenFundsFromFacts;
  const temporaryDistribution = total("temporary_profit_distribution");
  const riskBreakdownConsistent = input.riskByProject.every((risk) => {
    if (risk.breakdownConsistent !== undefined) return risk.breakdownConsistent;
    if (
      risk.openPendingGrossCents === null ||
      risk.openCoveredCents === null ||
      risk.openUncoveredCents === null ||
      risk.continuedWithheldRetainedCents === null
    ) {
      return risk.items.length === 0 && risk.coveredWithheldSources.length === 0;
    }
    const itemTotals = risk.items.reduce((totals, item) => ({
      gross: totals.gross + item.openAmountCents,
      covered: totals.covered + item.openCoveredCents,
      uncovered: totals.uncovered + item.openUncoveredCents,
      itemConsistent: totals.itemConsistent &&
        item.openAmountCents === item.openCoveredCents + item.openUncoveredCents
    }), { gross: 0n, covered: 0n, uncovered: 0n, itemConsistent: true });
    const retained = risk.coveredWithheldSources.reduce(
      (sum, source) => sum + source.continuedRetainedCents,
      0n
    );
    const covered = risk.coveredWithheldSources.reduce(
      (sum, source) => sum + source.openCoveredCents,
      0n
    );
    return itemTotals.itemConsistent &&
      itemTotals.gross === risk.openPendingGrossCents &&
      itemTotals.covered === risk.openCoveredCents &&
      itemTotals.uncovered === risk.openUncoveredCents &&
      covered === risk.openCoveredCents &&
      retained === risk.continuedWithheldRetainedCents;
  });
  if (!riskBreakdownConsistent) {
    moneyComplete = false;
    notices.push("待核对风险汇总与逐项明细不一致，风险敏感金额不得展示。");
  }
  const relationshipCompleteness = restrictionIntegrity.conflict || !riskBreakdownConsistent
    ? "integrity_conflict"
    : riskCompleteness(input.riskByProject);
  const riskMoneyKnown = riskBreakdownConsistent && input.riskByProject.every((risk) =>
    risk.relationshipCompleteness !== "legacy_unmodeled" &&
    risk.relationshipCompleteness !== "integrity_conflict" &&
    risk.openPendingGrossCents !== null &&
    risk.openCoveredCents !== null &&
    risk.openUncoveredCents !== null &&
    risk.continuedWithheldRetainedCents !== null
  );
  if (!riskMoneyKnown) {
    moneyComplete = false;
    notices.push("待核对关系存在旧制未建模或完整性冲突，风险敏感金额不得按零展示。");
  }
  const sumRisk = (field: keyof Pick<ProjectionRiskInput,
    "openPendingGrossCents" | "openCoveredCents" | "openUncoveredCents" | "continuedWithheldRetainedCents">) =>
    riskMoneyKnown
      ? input.riskByProject.reduce((sum, risk) => sum + (risk[field] ?? 0n), 0n)
      : null;
  const openGross = sumRisk("openPendingGrossCents");
  const openCovered = sumRisk("openCoveredCents");
  const openUncovered = sumRisk("openUncoveredCents");
  const continuedRetained = sumRisk("continuedWithheldRetainedCents");
  const currentOperatingProfit = confirmedIncome + nonOperatingIncome - confirmedCost;
  const currentEstimatedProfit = currentOperatingProfit - estimatedClearing;
  const companyProjectFundsByCompanyMap = new Map<string, bigint>();
  for (const [holderKey, balance] of selectedHolderCashBalances.entries()) {
    const parts = holderKey.split("\u0000");
    if (parts.length === 3 && parts[1] === "participating_company" && parts[2]) {
      companyProjectFundsByCompanyMap.set(
        parts[2],
        (companyProjectFundsByCompanyMap.get(parts[2]) ?? 0n) + balance
      );
    }
  }
  const companyProjectFundsByCompanyCents = Object.fromEntries(
    Array.from(companyProjectFundsByCompanyMap.entries())
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([companyId, amount]) => [companyId, apiMoney(amount)])
  );
  const publicCashNetFunds =
    (input.publicCashRefundInflowCents ?? 0n) +
    total("public_cash_funds_increase") +
    total("public_cash_funds_decrease");
  const nonNegativeUsableCashStart = Array.from(
    selectedHolderCashBalances.values()
  ).reduce((sum, balance) => sum + nonNegative(balance), 0n) + nonNegative(publicCashNetFunds);
  const negativeHolderDeficit = Array.from(
    selectedHolderCashBalances.values()
  ).reduce((sum, balance) => sum + nonNegative(-balance), 0n) + nonNegative(-publicCashNetFunds);
  const effectiveAdvanceOrDeficit =
    nonNegative(companyAdvance) >= negativeHolderDeficit
      ? nonNegative(companyAdvance)
      : negativeHolderDeficit;
  let directCashInflows = 0n;
  let directCashOutflows = 0n;
  if (!input.aggregateSeed) {
    const factById = new Map(input.facts.map((row) => [row.id, row]));
    const directInternalTransferFlows = new Map<
      string,
      { inflowCents: bigint; outflowCents: bigint }
    >();
    const consolidatedScope = isProjectConsolidatedScope(input.scope);
    for (const [factId, value] of cashNetByFact.entries()) {
      if (suppressedOpeningRemittanceFactIds.has(factId)) continue;
      const fact = factById.get(factId);
      if (fact && isEmployeeProjectLoanFact(fact)) continue;
      const delta = signedCashFlowDelta(value, fact?.entryKind ?? "original");
      directCashInflows += delta.inflowCents;
      directCashOutflows += delta.outflowCents;
      if (fact && consolidatedScope && internalTransferCashFactIds.has(factId)) {
        const pairKey = internalTransferPairingKey(fact);
        const current = directInternalTransferFlows.get(pairKey) ?? {
          inflowCents: 0n,
          outflowCents: 0n
        };
        current.inflowCents += delta.inflowCents;
        current.outflowCents += delta.outflowCents;
        directInternalTransferFlows.set(pairKey, current);
      }
    }
    for (const [factId, value] of publicCashNetByFact.entries()) {
      const fact = factById.get(factId);
      if (fact && isEmployeeProjectLoanFact(fact)) continue;
      const delta = signedCashFlowDelta(value, fact?.entryKind ?? "original");
      directCashInflows += delta.inflowCents;
      directCashOutflows += delta.outflowCents;
    }
    const pairedDirectInternalTransfer = pairedInternalTransferOffset(directInternalTransferFlows);
    directCashInflows -= pairedDirectInternalTransfer;
    directCashOutflows -= pairedDirectInternalTransfer;
  }
  const historicalOpeningPaid =
    input.aggregateSeed?.historicalOpeningPaidCents ?? directHistoricalOpeningPaid;
  const historicalOpeningExternalPaid =
    input.aggregateSeed?.historicalOpeningExternalPaidCents ?? directHistoricalOpeningExternalPaid;
  const historicalOpeningOwnerReceipts =
    input.aggregateSeed?.historicalOpeningOwnerReceiptsCents ?? directHistoricalOpeningOwnerReceipts;
  const historicalOpeningAffiliateRemittanceOffset =
    input.aggregateSeed?.historicalOpeningAffiliateRemittanceOffsetCents ??
    directHistoricalOpeningAffiliateRemittanceOffset;
  const outboundLoanOffsetPaid =
    input.aggregateSeed?.outboundLoanOffsetPaidCents ?? directOutboundLoanOffsetPaid;
  const confirmedProjectInflows =
    (input.aggregateSeed?.confirmedProjectInflowsCents ?? directCashInflows) +
    (input.publicCashRefundInflowCents ?? 0n) +
    historicalOpeningOwnerReceipts;
  const confirmedProjectOutflows =
    input.aggregateSeed?.confirmedProjectOutflowsCents ?? directCashOutflows;
  const cumulativePaid =
    confirmedProjectOutflows + historicalOpeningPaid + outboundLoanOffsetPaid;
  const constructionEnterprisePaid = input.aggregateSeed?.constructionEnterprisePaidCents ??
    Array.from(constructionEnterpriseFundsNetByFact.entries())
      .reduce((sum, [factId, value]) => {
        const matchedFact = input.facts.find((row) => row.id === factId);
        return isExcludedFromConstructionEnterprisePaid(matchedFact)
          ? sum
          : sum + nonNegative(-value);
      }, 0n);
  const grossProjectExternalPaid = input.aggregateSeed?.projectExternalPaidCents ??
    Array.from(downstreamExternalCashNetByFact.entries())
      .reduce((sum, [factId, value]) => {
        const fact = input.facts.find((row) => row.id === factId);
        return fact && tracksProjectExternalPaid(fact) ? sum + (-value) : sum;
      }, 0n);
  const executionOutflows = new Map(input.refundOriginalExecutions ?? input.aggregateSeed?.paymentExecutionOutflows ?? []);
  if (!input.aggregateSeed && !input.refundOriginalExecutions) {
    for (const fact of input.facts) {
      if (fact.sourceType !== "payment_execution" || fact.factKind !== "downstream_payment") continue;
      const amountCents = nonNegative(-(downstreamExternalCashNetByFact.get(fact.id) ?? 0n));
      if (amountCents === 0n) continue;
      const previous = executionOutflows.get(fact.sourceBusinessId);
      if (previous && previous.projectId !== fact.projectId) throw new Error("付款经营事实项目不一致");
      executionOutflows.set(fact.sourceBusinessId, { projectId: fact.projectId, amountCents: (previous?.amountCents ?? 0n) + amountCents });
    }
  }
  const seenRefunds = new Set<string>();
  const refunded = new Map<string, bigint>();
  for (const refund of input.paymentRefunds ?? []) {
    const receivedAt = refund.receivedAt.getTime(), createdAt = refund.createdAt.getTime();
    const cutoffAt = Date.parse(input.cutoffAt), readAt = Date.parse(input.readAt);
    if (!Number.isFinite(receivedAt) || !Number.isFinite(createdAt) || !Number.isFinite(cutoffAt) || !Number.isFinite(readAt) || chinaDateOnly(refund.receivedAt) > chinaDateOnly(new Date(cutoffAt)) || createdAt > readAt) {
      throw new Error("退款超出投影读取时间");
    }
    const original = refund.paymentExecutionId && executionOutflows.get(refund.paymentExecutionId);
    if (!original || original.projectId !== refund.projectId || seenRefunds.has(refund.id)) throw new Error("退款关联的原付款不一致");
    seenRefunds.add(refund.id);
    const total = (refunded.get(refund.paymentExecutionId!) ?? 0n) + refund.amountCents;
    if (refund.amountCents <= 0n || total > original.amountCents) throw new Error("退款超出纳入的原付款");
    refunded.set(refund.paymentExecutionId!, total);
  }
  const selectedRefunds = [...refunded.values()].reduce((sum, amount) => sum + amount, 0n);
  const projectExternalPaid =
    grossProjectExternalPaid +
    historicalOpeningExternalPaid +
    outboundLoanOffsetPaid +
    (input.projectExternalPaymentBasisAdjustmentCents ?? 0n) -
    selectedRefunds -
    (input.cashReturnExternalPaidOffsetCents ?? 0n);
  if (input.scope.filters?.sourceType === "payment_execution_refund") {
    notices.push("当前仅筛选付款退款，对外支付为筛选结果的净变化，负数表示退款流入，不代表项目全部对外净支付。");
  }
  if (input.scope.filters?.sourceType === "payment_execution_correction") {
    notices.push("当前仅筛选付款更正，对外支付为筛选结果的调整额，不代表项目全部对外净支付。");
  }
  if (selectedRefunds > 0n) notices.push("项目对外支付已扣除关联退款；原付款和退款分别保留，其他收支和资金余额按各自口径显示。");
  const sourceReferenceOutflows = new Map<string, bigint>(
    input.aggregateSeed?.sourceReferenceOutflows ?? []
  );
  for (const [factId, netCash] of cashNetByFact) {
    for (const sourceReferenceId of sourceReferencesByFact.get(factId) ?? []) {
      sourceReferenceOutflows.set(
        sourceReferenceId,
        (sourceReferenceOutflows.get(sourceReferenceId) ?? 0n) + nonNegative(-netCash)
      );
    }
  }
  for (const [factId, netCash] of publicCashNetByFact) {
    for (const sourceReferenceId of sourceReferencesByFact.get(factId) ?? []) {
      sourceReferenceOutflows.set(
        sourceReferenceId,
        (sourceReferenceOutflows.get(sourceReferenceId) ?? 0n) + nonNegative(-netCash)
      );
    }
  }
  for (const [factId, bonus] of directSourceReferenceBonusByFact) {
    for (const sourceReferenceId of sourceReferencesByFact.get(factId) ?? []) {
      sourceReferenceOutflows.set(
        sourceReferenceId,
        (sourceReferenceOutflows.get(sourceReferenceId) ?? 0n) + bonus
      );
    }
  }
  const projectedProfitCeiling = currentEstimatedProfit - temporaryDistribution;
  const projectDistributionAvailable = input.scope.kind === "project";
  const cashStartForCeiling = projectDistributionAvailable
    ? nonNegative(
        nonNegativeUsableCashStart -
        effectiveAdvanceOrDeficit +
        historicalOpeningOwnerReceipts +
        historicalOpeningAffiliateRemittanceOffset -
        historicalOpeningPaid
      )
    : nonNegativeUsableCashStart - nonNegative(companyAdvance);
  const rawCashCeilingCents = moneyComplete && openUncovered !== null
    ? (
        cashStartForCeiling -
        nonNegative(payable) -
        nonNegative(estimatedClearing) -
        nonNegative(necessaryReserve) -
        nonNegative(disputedFunds) -
        nonNegative(frozenFunds) -
        nonNegative(openUncovered) -
        nonNegative(temporaryDistribution)
      )
    : null;
  const cashCeiling = rawCashCeilingCents === null ? null : nonNegative(rawCashCeilingCents);
  const distributable = cashCeiling === null
    ? null
    : nonNegative(cashCeiling < projectedProfitCeiling ? cashCeiling : projectedProfitCeiling);
  if (!projectDistributionAvailable) {
    notices.push("跨项目或公司视角只展示归属金额；项目可分配利润请进入单项目经营总览查看。");
  }
  const { impactKinds, relationshipImpacts, contractSettlements, costCompanies } = settlementUncertainty;
  const costUncertain = impactKinds.has("confirmed_cost");
  const payableUncertain = impactKinds.has("payable_increase") || impactKinds.has("payable_decrease");
  const receivableUncertainFor = (relationship: string) =>
    relationshipImpacts.has(`${relationship}:receivable_increase`) || relationshipImpacts.has(`${relationship}:receivable_decrease`);
  // On the consolidated project view, the upward receivable is cancelled out.
  const receivableUncertain = Object.keys(CONTRACT_RELATIONSHIP_LABELS).some(relationship =>
    receivableUncertainFor(relationship) &&
    (relationship !== "upward" || input.scope.kind === "company" || input.scope.filters?.companyEntityId));
  const impactTotalsByKind = Object.fromEntries(
    Array.from(totals.entries())
      .filter((entry): entry is [OperatingImpactKind, bigint] => entry[0] !== "public_cash_funds_increase")
      .map(([kind, value]) => [kind, impactKinds.has(kind) ? null : apiMoney(value)])
  ) as Partial<Record<OperatingImpactKind, ApiMoney>>;
  const clearingRiskDetails = riskMoneyKnown ? input.riskByProject.flatMap((risk) => [
    ...risk.items.map((item) => ({
      projectId: risk.projectId,
      projectCode: risk.projectCode ?? "未知项目",
      projectName: risk.projectName ?? "未知项目",
      sourceBusinessCode: "待核对清分风险",
      impactKindLabel: "待核对未结金额",
      amountCents: apiMoney(item.openAmountCents),
      openPendingGrossCents: apiMoney(item.openAmountCents),
      openCoveredCents: apiMoney(item.openCoveredCents),
      openUncoveredCents: apiMoney(item.openUncoveredCents),
      continuedWithheldRetainedCents: "0",
      statusLabel: clearingRiskStatusLabel(item.status)
    })),
    ...risk.coveredWithheldSources
      .filter((source) => source.continuedRetainedCents > 0n)
      .map((source) => ({
        projectId: risk.projectId,
        projectCode: risk.projectCode ?? "未知项目",
        projectName: risk.projectName ?? "未知项目",
        sourceBusinessCode: "继续暂扣风险",
        impactKindLabel: "继续暂扣保留金额",
        amountCents: apiMoney(source.continuedRetainedCents),
        openPendingGrossCents: null,
        openCoveredCents: apiMoney(source.openCoveredCents),
        openUncoveredCents: null,
        continuedWithheldRetainedCents: apiMoney(source.continuedRetainedCents),
        statusLabel: "继续暂扣"
      }))
  ]) : [];
  const clearingRiskSourceDrilldown = riskMoneyKnown ? input.riskByProject.flatMap((risk) => [
    ...((risk.riskItemCount ?? risk.items.length) > 0 ? [{
      projectId: risk.projectId,
      sourceType: "clearing_reconciliation_pending_risk" as const,
      sourceTypeLabel: "施工企业清分",
      sourceBusinessCode: "待核对清分风险",
      factCount: 0 as const,
      impactCount: 0 as const,
      riskItemCount: risk.riskItemCount ?? risk.items.length,
      signedImpactCents: apiMoney(risk.riskItemGrossCents ??
        risk.items.reduce((sum, item) => sum + item.openAmountCents, 0n))
    }] : []),
    ...((risk.retainedSourceCount ?? risk.coveredWithheldSources.filter(
      (source) => source.continuedRetainedCents > 0n
    ).length) > 0
      ? [{
          projectId: risk.projectId,
          sourceType: "clearing_reconciliation_retained_risk" as const,
          sourceTypeLabel: "施工企业清分",
          sourceBusinessCode: "继续暂扣风险",
          factCount: 0 as const,
          impactCount: 0 as const,
          riskItemCount: risk.retainedSourceCount ?? risk.coveredWithheldSources.filter(
            (source) => source.continuedRetainedCents > 0n
          ).length,
          signedImpactCents: apiMoney(risk.retainedSourceCents ??
            risk.coveredWithheldSources.reduce(
              (sum, source) => sum + source.continuedRetainedCents,
              0n
            ))
        }]
      : [])
  ]) : [];

  return {
    rawCashCeilingCents: projectDistributionAvailable ? rawCashCeilingCents : null,
    model: {
      schema: "operating_projection/V1",
    scope: input.scope,
    asOf: {
      basis: "occurred_at",
      businessDate: chinaBusinessDate(input.cutoffAt),
      cutoffAt: input.cutoffAt,
      readAt: input.readAt,
      retroactiveFactCount,
      crossSourceDedupedFactCount:
        input.aggregateSeed?.crossSourceDedupedFactCount ??
        settlementDeduplication.suppressedFactIds.size
    },
    integrity: {
      status: moneyComplete ? "complete" : "incomplete",
      moneyComplete,
      notices: Array.from(new Set(notices))
    },
    commitments: { contractCommitmentCents: apiMoney(contractCommitment) },
    operating: {
      confirmedIncomeCents: apiMoney(confirmedIncome),
      nonOperatingIncomeCents: apiMoney(nonOperatingIncome),
      confirmedCostCents: costUncertain ? null : apiMoney(confirmedCost),
      internalReceivableCents: receivableUncertainFor("upward") ? null : apiMoney(internalReceivable),
      receivableCents: receivableUncertain ? null : apiMoney(receivable),
      payableCents: payableUncertain ? null : apiMoney(payable)
    },
    contractDrilldown: (
      input.aggregateSeed?.contractDrilldown ??
      Array.from(contractDrilldown, ([contractKey, row]) => ({
        contractKey,
        ...row
      }))
    )
      .map((row) => {
        const paidCents = row.paidCents - (refundPaidOffsetsByContract.get(row.contractKey) ?? 0n);
        return {
          contractKey: row.contractKey,
          settledCents: contractSettlements.has(row.contractKey) ? null : apiMoney(row.settledCents),
          paidCents: apiMoney(paidCents),
          unpaidCents: contractSettlements.has(row.contractKey) ? null : apiMoney(
            nonNegative(row.settledCents - paidCents)
          )
        };
      })
      .sort((left, right) => left.contractKey.localeCompare(right.contractKey)),
    costAttribution: {
      byBearingCompany: (
        input.aggregateSeed?.costByBearingCompany ??
        Array.from(costByBearingCompany.values())
      )
        .map((row) => ({
          kind: row.kind,
          id: row.id,
          name: row.name,
          costCents: costCompanies.has(`${row.kind}\u0000${row.id}`) ? null : apiMoney(row.costCents)
        }))
        .sort(
          (left, right) =>
            left.kind.localeCompare(right.kind) || left.id.localeCompare(right.id)
        ),
      unattributedCostCents: settlementUncertainty.unattributedCost ? null : apiMoney(
        input.aggregateSeed?.unattributedCostCents ?? unattributedCostCents
      ),
      publicCashCostCents: settlementUncertainty.publicCashCost ? null : apiMoney(
        input.aggregateSeed?.publicCashCostCents ?? publicCashCostCents
      ),
      ...(notices.includes(CASH_ATTRIBUTION_REVIEW_NOTICE) ? { needsReview: true as const } : {})
    },
    actualFunds: {
      constructionEnterpriseFundsCents: apiMoney(constructionEnterpriseFunds),
      companyProjectFundsCents: apiMoney(companyProjectFunds),
      netProjectCashPositionCents: apiMoney(constructionEnterpriseFunds + companyProjectFunds + publicCashNetFunds),
      nonNegativeUsableCashStartCents: apiMoney(nonNegativeUsableCashStart),
      confirmedProjectInflowsCents: apiMoney(confirmedProjectInflows),
      confirmedProjectOutflowsCents: apiMoney(confirmedProjectOutflows),
      historicalOpeningPaidCents: apiMoney(historicalOpeningPaid),
      cumulativePaidCents: apiMoney(cumulativePaid),
      constructionEnterprisePaidCents: apiMoney(constructionEnterprisePaid),
      projectExternalPaidCents: apiMoney(projectExternalPaid),
      companyAdvanceForProjectCents: apiMoney(companyAdvance),
      companyReturnableToProjectCents: apiMoney(companyReturnable),
      interSubjectBalanceCents: apiMoney(interSubject)
    },
    restrictions: {
      estimatedClearingExpenseCents: apiMoney(estimatedClearing),
      necessaryExpenseReserveCents: apiMoney(necessaryReserve),
      projectDisputedFundsCents: apiMoney(disputedFunds),
      constructionEnterpriseFrozenFundsCents: apiMoney(frozenFunds),
      openPendingReconciliationGrossCents: openGross === null ? null : apiMoney(openGross),
      openCoveredReconciliationCents: openCovered === null ? null : apiMoney(openCovered),
      openUncoveredReconciliationCents: openUncovered === null ? null : apiMoney(openUncovered),
      continuedWithheldRetainedCents: continuedRetained === null ? null : apiMoney(continuedRetained),
      relationshipCompleteness,
      temporaryProfitDistributionCents: apiMoney(temporaryDistribution)
    },
    profitAndLoss: {
      currentOperatingProfitCents: costUncertain ? null : apiMoney(currentOperatingProfit),
      estimatedClearingExpenseCents: apiMoney(estimatedClearing),
      currentEstimatedProfitCents: costUncertain ? null : apiMoney(currentEstimatedProfit),
      finalConfirmedProfitCents: null,
      finalConfirmable: false
    },
    distribution: {
      cashCeilingCents: projectDistributionAvailable && cashCeiling !== null
        ? apiMoney(cashCeiling)
        : null,
      projectedProfitCeilingCents: costUncertain ? null : apiMoney(projectedProfitCeiling),
      currentDistributableProfitCents:
        projectDistributionAvailable && distributable !== null
          ? apiMoney(distributable)
          : null
    },
    evidence: {
      A: { factCount: evidence.A.factCount, amountCents: apiMoney(evidence.A.amountCents) },
      B: { factCount: evidence.B.factCount, amountCents: apiMoney(evidence.B.amountCents) },
      C: { factCount: evidence.C.factCount, amountCents: apiMoney(evidence.C.amountCents) },
      gapFactCount: evidence.C.factCount,
      gapAmountCents: apiMoney(evidence.C.amountCents)
    },
    relationshipTotals: Object.entries(CONTRACT_RELATIONSHIP_LABELS).map(([relationship, label]) => ({
      relationship: relationship as ContractRelationship, label,
      contractCommitmentCents: (relationshipTotals.get(`${relationship}:contract_commitment_reference`) ?? 0n).toString(),
      confirmedCostCents: relationshipImpacts.has(`${relationship}:confirmed_cost`) ? null : (relationshipTotals.get(`${relationship}:confirmed_cost`) ?? 0n).toString(),
      receivableCents: receivableUncertainFor(relationship) ? null : ((relationshipTotals.get(`${relationship}:receivable_increase`) ?? 0n) + (relationshipTotals.get(`${relationship}:receivable_decrease`) ?? 0n)).toString(),
      payableCents: relationshipImpacts.has(`${relationship}:payable_increase`) || relationshipImpacts.has(`${relationship}:payable_decrease`) ? null : ((relationshipTotals.get(`${relationship}:payable_increase`) ?? 0n) + (relationshipTotals.get(`${relationship}:payable_decrease`) ?? 0n)).toString(),
      interSubjectReceivableCents: (relationshipTotals.get(`${relationship}:inter_subject_receivable`) ?? 0n).toString(),
      interSubjectPayableCents: (relationshipTotals.get(`${relationship}:inter_subject_payable`) ?? 0n).toString(),
      interSubjectBalanceCents: ((relationshipTotals.get(`${relationship}:inter_subject_balance_increase`) ?? 0n) + (relationshipTotals.get(`${relationship}:inter_subject_balance_decrease`) ?? 0n)).toString()
    })),
    impactTotalsByKind,
    companyProjectFundsByCompanyCents,
    clearingRiskDetails,
    details: details.sort((left, right) =>
      right.occurredAt.localeCompare(left.occurredAt) ||
      left.impactId.localeCompare(right.impactId)
    ),
    sourceDrilldown: Array.from(sourceGroups.values())
      .map((group) => ({
        projectId: group.projectId,
        sourceType: group.sourceType,
        sourceTypeLabel: sourceTypeLabel(group.sourceType),
        sourceBusinessId: group.sourceBusinessId,
        sourceBusinessCode: group.sourceBusinessCode,
        factCount: group.factCount,
        impactCount: group.impactCount,
        signedImpactCents: apiMoney(group.signedImpactCents)
      }))
      .sort((left, right) =>
        left.projectId.localeCompare(right.projectId) ||
        left.sourceType.localeCompare(right.sourceType) ||
        left.sourceBusinessCode.localeCompare(right.sourceBusinessCode)
      ),
    clearingRiskSourceDrilldown,
    sourceReferenceTotals: Array.from(sourceReferenceOutflows.entries())
      .map(([sourceReferenceId, amount]) => ({
        sourceReferenceId,
        confirmedProjectOutflowCents: apiMoney(nonNegative(amount))
      }))
      .sort((left, right) =>
        left.sourceReferenceId.localeCompare(right.sourceReferenceId)
      )
    }
  };
}

function foldRelationship(totals: Map<string, bigint>, fact: ProjectionFactInput, kind: string, amount: bigint, companyId?: string) {
  if (!["contract_commitment_reference", "confirmed_cost", "receivable_increase", "receivable_decrease", "payable_increase", "payable_decrease", "inter_subject_balance_increase", "inter_subject_balance_decrease"].includes(kind)) return;
  const key = `${operatingContractRelationship(fact.sourceType, fact.sourceSnapshot)}:${kind}`;
  totals.set(key, (totals.get(key) ?? 0n) + amount);
  if(kind.startsWith("inter_subject_balance_")){
    const prefix=operatingContractRelationship(fact.sourceType,fact.sourceSnapshot);
    const side=companyId && fact.debtorSubject?.kind==="participating_company" && fact.debtorSubject.id===companyId?"inter_subject_payable":"inter_subject_receivable";
    totals.set(`${prefix}:${side}`,(totals.get(`${prefix}:${side}`)??0n)+amount);
  }
}
