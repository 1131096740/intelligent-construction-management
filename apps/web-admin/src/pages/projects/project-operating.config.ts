import type { ContractBusinessOptionReadModel, MoneyCents } from "@jiangkong/shared-domain";
import type { PrimaryTableCol } from "tdesign-vue-next";
import type {
  OperatingProjectionAggregateReadModel,
  ProjectContractDrilldownRowReadModel,
  ProjectOperatingOverviewReadModel,
  ProjectSetOperatingProjectionV2,
  ProjectOptionReadModel
} from "../../api/core-flow-read.api";
import {
  formatCentsDisplay,
  formatYuanDisplay
} from "../../lib/money";

export type ProjectProxySettlementOption = ContractBusinessOptionReadModel["settlements"][number];

export interface ProjectBusinessEntry {
  label: string;
  description: string;
  path: string;
  count?: number;
}

export interface ProjectBusinessEntryCounts {
  contracts: number;
  settlements: number;
  payments: number;
}

export interface ExecutiveProjectOverviewRow {
  id: string;
  code: string;
  name: string;
}

export interface ExecutiveProjectOverviewSummary {
  projectCount: number;
  contractAmountCents: MoneyCents | null;
  contractAmountYuan?: string | null;
  knownContractAmountYuan?: string;
  unknownContractCount?: number;
  confirmedIncomeCents?: MoneyCents | null;
  confirmedIncomeYuan?: string | null;
  confirmedCostCents?: MoneyCents | null;
  confirmedCostYuan?: string | null;
  currentOperatingProfitCents?: MoneyCents | null;
  currentOperatingProfitYuan?: string | null;
  netProjectCashPositionCents?: MoneyCents | null;
  settlementAmountCents: MoneyCents | null;
  payableAmountCents: MoneyCents | null;
  actualReceiptsCents: MoneyCents | null;
  supplierRefundsCents: MoneyCents | null;
  actualPaidCents: MoneyCents;
  approvedPendingPaymentCents: MoneyCents | null;
  availableFundsCents: MoneyCents | null;
  dataGapCount: number;
  asOfDate?: string | null;
  integrityStatusLabel?: string | null;
}

export interface ExecutiveProjectOverview {
  summary: ExecutiveProjectOverviewSummary;
  rows: ExecutiveProjectOverviewRow[];
}

export interface V2ContractAmountInput {
  amountYuan?: string | null;
  knownAmountYuan?: string | null;
  unknownCount?: number | null;
  fallbackCents?: MoneyCents | null;
  emptyText?: string;
}

export interface OperatingEvidenceLevelEntry {
  factCount: number;
  amountCents: string | null;
  amountYuan?: string | null;
  knownSubtotalYuan?: string;
  unknownCount?: number;
}

export interface ContractDrilldownCategoryBadge {
  label: string;
  theme: "primary" | "warning" | "default";
  note?: string;
}

const YUAN_DECIMAL_PATTERN = /^(-?)(\d+)(?:\.(\d+))?$/u;
const SIGNED_CENTS_PATTERN = /^-?\d+$/u;
const DOWNSTREAM_CONTRACT_RELATIONSHIPS = new Set(["inside", "outside"]);

function parseSignedCentsBigInt(value: string | null | undefined): bigint | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!SIGNED_CENTS_PATTERN.test(trimmed)) return null;
  return BigInt(trimmed);
}

function parseYuanToMicroUnits(value: string | null | undefined): bigint | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const match = YUAN_DECIMAL_PATTERN.exec(trimmed);
  if (!match) return null;
  const [, rawSign, rawWhole, rawFrac = ""] = match;
  const whole = BigInt(rawWhole);
  const frac = BigInt(rawFrac.padEnd(4, "0").slice(0, 4));
  const magnitude = whole * 10_000n + frac;
  return rawSign === "-" && magnitude !== 0n ? -magnitude : magnitude;
}

function microUnitsToYuan4(value: bigint): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / 10_000n;
  const frac = (abs % 10_000n).toString().padStart(4, "0");
  return `${negative ? "-" : ""}${whole.toString()}.${frac}`;
}

function centsTextToMicroUnits(value: string | null | undefined): bigint | null {
  const cents = parseSignedCentsBigInt(value);
  return cents === null ? null : cents * 100n;
}

export function formatExecutiveMoneyCents(value: MoneyCents | null): string {
  return formatCentsDisplay(value);
}

export function formatNonOperatingIncome(
  input: { nonOperatingIncomeYuan?: string | null; nonOperatingIncomeCents?: string | null } | null | undefined
): string {
  if (input?.nonOperatingIncomeYuan != null) {
    return formatYuanDisplay(input.nonOperatingIncomeYuan, { emptyText: "¥0.00" });
  }
  if (input?.nonOperatingIncomeCents != null) {
    return formatCentsDisplay(input.nonOperatingIncomeCents, { emptyText: "¥0.00" });
  }
  return "¥0.00";
}

export function formatV2ContractAmount(input: V2ContractAmountInput): string {
  const emptyText = input.emptyText ?? "暂无数据";
  const unknownCount = input.unknownCount ?? 0;

  if (unknownCount > 0) {
    const knownText = input.knownAmountYuan ?? input.amountYuan ?? null;
    const knownMicro = parseYuanToMicroUnits(knownText);
    if (knownText !== null && knownMicro !== null) {
      return knownMicro === 0n
        ? `无固定总价（${unknownCount} 份）`
        : `${formatYuanDisplay(knownText)}（另含 ${unknownCount} 份无固定总价合同）`;
    }
    const fallbackCents = parseSignedCentsBigInt(input.fallbackCents);
    if (fallbackCents !== null && fallbackCents !== 0n) {
      return `${formatCentsDisplay(input.fallbackCents)}（另含 ${unknownCount} 份无固定总价合同）`;
    }
    return `无固定总价（${unknownCount} 份）`;
  }

  if (input.amountYuan != null) {
    return formatYuanDisplay(input.amountYuan, { emptyText });
  }
  if (input.knownAmountYuan != null) {
    return formatYuanDisplay(input.knownAmountYuan, { emptyText });
  }
  if (input.fallbackCents != null) {
    return formatCentsDisplay(input.fallbackCents, { emptyText });
  }
  return emptyText;
}

export function hasUpwardContractCommitment(
  business: ProjectOperatingOverviewReadModel["business"] | null | undefined
): boolean {
  if (!business) return false;
  if ((business.upwardUnknownContractCount ?? 0) > 0) return true;
  const knownMicro =
    parseYuanToMicroUnits(business.upwardKnownContractAmountYuan) ??
    parseYuanToMicroUnits(business.upwardContractAmountYuan);
  return knownMicro !== null && knownMicro > 0n;
}

export function formatOperatingEvidenceSummary(
  levels: ReadonlyArray<OperatingEvidenceLevelEntry | undefined>
): string {
  let factCount = 0;
  let hasV2Fields = false;
  for (const level of levels) {
    if (!level) continue;
    factCount += level.factCount;
    if (
      level.knownSubtotalYuan !== undefined ||
      level.amountYuan !== undefined ||
      level.unknownCount !== undefined
    ) {
      hasV2Fields = true;
    }
  }

  if (hasV2Fields) {
    let knownMicro = 0n;
    let unknownCount = 0;
    for (const level of levels) {
      if (!level) continue;
      unknownCount += level.unknownCount ?? 0;
      const subtotalMicro =
        parseYuanToMicroUnits(level.knownSubtotalYuan) ??
        parseYuanToMicroUnits(level.amountYuan) ??
        centsTextToMicroUnits(level.amountCents) ??
        0n;
      knownMicro += subtotalMicro;
    }
    const formattedKnown = formatYuanDisplay(microUnitsToYuan4(knownMicro));
    if (unknownCount > 0) {
      return knownMicro === 0n
        ? `${factCount} 笔 · 含 ${unknownCount} 项无固定总价`
        : `${factCount} 笔 · ${formattedKnown}（另含 ${unknownCount} 项无固定总价）`;
    }
    return `${factCount} 笔 · ${formattedKnown}`;
  }

  let totalCents = 0n;
  for (const level of levels) {
    const cents = parseSignedCentsBigInt(level?.amountCents);
    if (cents !== null) totalCents += cents;
  }
  return `${factCount} 笔 · ${formatCentsDisplay(totalCents.toString())}`;
}

export function isContractDrilldownUpward(row: ProjectContractDrilldownRowReadModel): boolean {
  return (
    row.isInternalUpward === true ||
    row.contractRelationship === "upward" ||
    row.contractKindLabel === "对上合同"
  );
}

export function contractDrilldownCategoryBadge(
  row: ProjectContractDrilldownRowReadModel
): ContractDrilldownCategoryBadge {
  if (isContractDrilldownUpward(row)) {
    return {
      label: "对上·内部往来",
      theme: "warning",
      note: "对上·内部往来（已结/已收/未收），项目合并自动抵销"
    };
  }
  if (row.contractRelationship === "inside" || row.contractKindLabel === "表内合同") {
    return { label: "表内合同", theme: "primary" };
  }
  if (row.contractRelationship === "outside" || row.contractKindLabel === "表外合同") {
    return { label: "表外合同", theme: "default" };
  }
  return { label: row.contractKindLabel || "下游合同", theme: "default" };
}

export function contractDrilldownSourceLabel(
  sourceMode: ProjectContractDrilldownRowReadModel["sourceMode"]
): string | null {
  if (sourceMode === "historical_takeover") return "历史接管";
  if (sourceMode === "post_sign_record") return "已签补录";
  return null;
}

export function formatContractDrilldownAmount(row: ProjectContractDrilldownRowReadModel): string {
  if (row.amountNature === "uncapped") return "无固定总价";
  if (row.contractAmountYuan != null) {
    return formatYuanDisplay(row.contractAmountYuan, { emptyText: "—" });
  }
  return "—";
}

export function contractDrilldownPaidHints(row: ProjectContractDrilldownRowReadModel): string[] {
  const hints: string[] = [];
  const advanceBalance = parseSignedCentsBigInt(row.historicalAdvanceBalanceCents);
  if (advanceBalance !== null && advanceBalance > 0n) {
    hints.push(`含预付余额 ${formatCentsDisplay(row.historicalAdvanceBalanceCents)}`);
  }
  const directCost = parseSignedCentsBigInt(row.historicalDirectCostCents);
  if (directCost !== null && directCost > 0n) {
    hints.push(`直付期初入成本 ${formatCentsDisplay(row.historicalDirectCostCents)}`);
  }
  return hints;
}

export function formatContractDrilldownMoneyCents(value: string | null): string {
  if (value === null) return "暂无数据";
  return formatCentsDisplay(value, { emptyText: "暂无数据" });
}

export const contractDrilldownTableColumns: PrimaryTableCol<ProjectContractDrilldownRowReadModel>[] = [
  { colKey: "contract", title: "合同名称 / 编号 / 甲乙方", minWidth: 260 },
  { colKey: "category", title: "分类", width: 176 },
  { colKey: "contractAmount", title: "合同额", width: 144, align: "right" },
  { colKey: "settled", title: "已结算 / 已结", width: 136, align: "right" },
  { colKey: "paid", title: "已付 / 已收", width: 176, align: "right" },
  { colKey: "unpaid", title: "未付 / 未收余额", width: 140, align: "right" },
  { colKey: "approvalPending", title: "审批中申请", width: 128, align: "right" },
  { colKey: "approvedPending", title: "已批准待付", width: 128, align: "right" },
  { colKey: "actions", title: "操作", width: 148 }
];

export function findProjectProxyContract(
  contracts: ContractBusinessOptionReadModel[],
  value: string
): ContractBusinessOptionReadModel | null {
  return contracts.find((contract) => (contract.contractVersionId ?? contract.contractId) === value) ?? null;
}

export function findProjectProxySettlement(
  contract: ContractBusinessOptionReadModel | null,
  settlementId: string
): ProjectProxySettlementOption | null {
  return contract?.settlements.find((settlement) => settlement.settlementId === settlementId) ?? null;
}

export function buildProxyPaymentLinkPayload(
  contract: ContractBusinessOptionReadModel | null,
  settlement: ProjectProxySettlementOption | null
) {
  return {
    ...(contract ? { contractId: contract.contractId } : {}),
    ...(settlement ? { settlementId: settlement.settlementId } : {})
  };
}

export function buildProjectBusinessEntries(
  projectName: string,
  counts: ProjectBusinessEntryCounts
): ProjectBusinessEntry[] {
  const projectQuery = `project=${encodeURIComponent(projectName)}`;
  return [
    {
      label: "合同",
      description: "查看当前项目合同、版本、归档与付款条款",
      path: `/合同管理?${projectQuery}`,
      count: counts.contracts
    },
    {
      label: "结算",
      description: "查看当前项目结算、生效状态与可付款来源",
      path: `/结算管理?${projectQuery}`,
      count: counts.settlements
    },
    {
      label: "付款",
      description: "查看当前项目付款申请、已批待付、实付与入账",
      path: `/付款管理?${projectQuery}`,
      count: counts.payments
    },
    {
      label: "资料",
      description: "查看当前项目合同原件、结算件、付款凭证和归档文件",
      path: `/资料库?${projectQuery}`
    },
    {
      label: "审批",
      description: "查看与当前项目相关的待办、已办和阻塞审批任务",
      path: `/审批中心?${projectQuery}`
    },
    {
      label: "审计",
      description: "追踪当前项目登录、审批、下载、付款和权限变更记录",
      path: `/审计日志?${projectQuery}`
    }
  ];
}

function summarizeExecutiveContractCommitments(
  projection: OperatingProjectionAggregateReadModel | ProjectSetOperatingProjectionV2
): Pick<
  ExecutiveProjectOverviewSummary,
  "contractAmountCents" | "contractAmountYuan" | "knownContractAmountYuan" | "unknownContractCount"
> {
  const relationshipTotals =
    "relationshipTotals" in projection && Array.isArray(projection.relationshipTotals)
      ? projection.relationshipTotals
      : undefined;

  if (relationshipTotals && relationshipTotals.length > 0) {
    const downstreamRows = relationshipTotals.filter((row) =>
      DOWNSTREAM_CONTRACT_RELATIONSHIPS.has(row.relationship)
    );
    const hasV2RelationshipCommitments = relationshipTotals.some(
      (row) =>
        row.knownContractCommitmentYuan !== undefined ||
        row.contractCommitmentYuan !== undefined ||
        row.unknownContractCommitmentCount !== undefined
    );

    if (hasV2RelationshipCommitments) {
      let knownMicro = 0n;
      let unknownCount = 0;
      for (const row of downstreamRows) {
        unknownCount += row.unknownContractCommitmentCount ?? 0;
        const rowMicro =
          parseYuanToMicroUnits(row.knownContractCommitmentYuan) ??
          parseYuanToMicroUnits(row.contractCommitmentYuan) ??
          centsTextToMicroUnits(row.contractCommitmentCents) ??
          0n;
        knownMicro += rowMicro;
      }
      const knownContractAmountYuan = microUnitsToYuan4(knownMicro);
      const contractAmountYuan = unknownCount > 0 ? null : knownContractAmountYuan;
      const contractAmountCents =
        unknownCount === 0 && knownMicro % 100n === 0n
          ? (knownMicro / 100n).toString()
          : null;
      return {
        contractAmountCents,
        contractAmountYuan,
        knownContractAmountYuan,
        unknownContractCount: unknownCount
      };
    }

    let totalCents: bigint | null = 0n;
    for (const row of downstreamRows) {
      const cents = parseSignedCentsBigInt(row.contractCommitmentCents);
      if (cents === null) {
        totalCents = null;
        break;
      }
      totalCents += cents;
    }
    return {
      contractAmountCents: totalCents === null ? null : totalCents.toString()
    };
  }

  const commitments = projection.commitments;
  const hasKnownYuan =
    "knownContractCommitmentYuan" in commitments &&
    commitments.knownContractCommitmentYuan !== undefined;
  const hasUnknownCount =
    "unknownContractCommitmentCount" in commitments &&
    commitments.unknownContractCommitmentCount !== undefined;
  const hasCommitmentYuan =
    "contractCommitmentYuan" in commitments &&
    commitments.contractCommitmentYuan !== undefined;

  return {
    contractAmountCents: commitments.contractCommitmentCents,
    ...(hasCommitmentYuan ? { contractAmountYuan: commitments.contractCommitmentYuan } : {}),
    ...(hasKnownYuan ? { knownContractAmountYuan: commitments.knownContractCommitmentYuan } : {}),
    ...(hasUnknownCount ? { unknownContractCount: commitments.unknownContractCommitmentCount } : {})
  };
}

export function buildExecutiveProjectOverview(
  projection: OperatingProjectionAggregateReadModel | ProjectSetOperatingProjectionV2,
  projects: ProjectOptionReadModel[]
): ExecutiveProjectOverview {
  const rows = projects
    .map(({ id, code, name }) => ({ id, code, name }))
    .sort((left, right) =>
      left.code.localeCompare(right.code, "zh-CN") ||
      left.name.localeCompare(right.name, "zh-CN")
    );

  const commitmentSummary = summarizeExecutiveContractCommitments(projection);
  const operating = "operating" in projection ? projection.operating : undefined;
  const profitAndLoss = "profitAndLoss" in projection ? projection.profitAndLoss : undefined;
  const payableAmountCents = operating ? operating.payableCents : null;
  const confirmedIncomeCents = operating ? operating.confirmedIncomeCents : null;
  const confirmedIncomeYuan =
    operating && "confirmedIncomeYuan" in operating ? operating.confirmedIncomeYuan : undefined;
  const confirmedCostCents = operating ? operating.confirmedCostCents : null;
  const confirmedCostYuan =
    operating && "confirmedCostYuan" in operating ? operating.confirmedCostYuan : undefined;
  const currentOperatingProfitCents = profitAndLoss ? profitAndLoss.currentOperatingProfitCents : null;
  const currentOperatingProfitYuan =
    profitAndLoss && "currentOperatingProfitYuan" in profitAndLoss
      ? profitAndLoss.currentOperatingProfitYuan
      : undefined;
  const netProjectCashPositionCents = projection.actualFunds.netProjectCashPositionCents ?? null;

  return {
    rows,
    summary: {
      projectCount: projection.scope.projectCount,
      ...commitmentSummary,
      confirmedIncomeCents,
      ...(confirmedIncomeYuan !== undefined ? { confirmedIncomeYuan } : {}),
      confirmedCostCents,
      ...(confirmedCostYuan !== undefined ? { confirmedCostYuan } : {}),
      currentOperatingProfitCents,
      ...(currentOperatingProfitYuan !== undefined ? { currentOperatingProfitYuan } : {}),
      netProjectCashPositionCents,
      settlementAmountCents: null,
      payableAmountCents,
      actualReceiptsCents: projection.actualFunds.confirmedProjectInflowsCents,
      supplierRefundsCents: null,
      actualPaidCents:
        "cumulativePaidCents" in projection.actualFunds &&
        projection.actualFunds.cumulativePaidCents != null
          ? projection.actualFunds.cumulativePaidCents
          : projection.actualFunds.confirmedProjectOutflowsCents,
      approvedPendingPaymentCents: null,
      availableFundsCents: projection.distribution.cashCeilingCents,
      dataGapCount: projection.evidence.gapFactCount + projection.integrity.notices.length,
      asOfDate: "asOf" in projection ? projection.asOf.businessDate : null,
      integrityStatusLabel: projection.integrity.statusLabel ?? null
    }
  };
}
