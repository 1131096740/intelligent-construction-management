import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional
} from "@nestjs/common";
import {
  CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS,
  CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS,
  downstreamContractRelationship,
  resolveEffectiveRoleKeys,
  type RoleKey
} from "@jiangkong/shared-domain";
import { canReadContractDraftAsDirector } from "../common/draft-visibility";
import { Prisma } from "@prisma/client";
import { AuditService } from "../audit/audit.service";
import type { AuthenticatedUser } from "../auth/auth.types";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import {
  hasSensitiveLedgerReadRole,
  sensitiveBusinessReadAllowedBatch
} from "../auth/sensitive-business-read";
import { CONTRACT_BALANCE_SETTLED_STATUSES } from "../contract/contract-balance-warning";
import {
  isUpwardContractVersion,
  loadTakeoverRootDraftDataForContract
} from "../contract/contract-subject-guard";
import { recordValue } from "../contract-html-document/contract-html-document.types";
import { SIMPLE_FORM_KEY } from "../contract-html-document/contract-simple-workbench.types";
import { isBridgedChangeSupplementCarrier } from "../contract/contract-supplement-convergence";
import { normalizeSettlementPeriod } from "../operating-ledger/settlement-source-dedup";
import {
  formatUtcDateOnly,
  loadLegacyContractInvoicesByContractIds,
  summarizeContractInvoiceReceiptsByContractIds,
  toShanghaiDateOnlyUtc
} from "../contract-invoice-receipt/contract-invoice-receipt.summary";
import {
  allocatedProxyAmountForRefs,
  loadContractProxyExecutionsForSourceRefs
} from "../contract-ledger/contract-proxy-capacity";
import { PrismaService } from "../database/prisma.service";
import { formatMoneyCentsAsPlainYuan, formatMoneyCentsAsYuan } from "../money/decimal-money";
import { historicalAdvancePaymentBasis } from "../payment/contract-takeover-balance";
import { resolveCorrectionState } from "../payment/payment-correction.service";
import {
  COUNTERPARTY_STATEMENT_LEGAL_DECLARATIONS,
  renderCounterpartyStatementPdf
} from "./counterparty-statement-pdf";
export { COUNTERPARTY_STATEMENT_LEGAL_DECLARATIONS };
import { formatRmbUppercaseFromCents } from "./rmb-uppercase";

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/u;
const HUNDRED = new Prisma.Decimal(100);
const FULL_CONTRACT_GLOBAL_ROLES = new Set<string>(
  CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS.filter((role) => role !== "super_admin")
);
const FULL_CONTRACT_PROJECT_ROLES = new Set<string>(CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS);
const STATEMENT_FINANCE_READ_ROLES = new Set<string>([
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "finance_director",
  "finance_staff",
  "finance_accountant",
  "comprehensive_director",
  "contract_director",
  "project_manager"
]);

export interface CounterpartyStatementSupplementalItem {
  sequenceNo: number;
  summary: string;
  amountDeltaCents: string;
  amountDeltaYuan: string;
  amountDeltaDisplay: string;
  confirmedAt: string | null;
}

export interface CounterpartyStatementSettlementItem {
  id: string;
  code: string;
  periodLabel: string;
  source: "system" | "signed_settlement" | "historical_takeover";
  effectiveDate: string | null;
  amountCents: string;
  amountYuan: string;
  amountDisplay: string;
  payableAmountCents?: string;
  payableAmountYuan?: string;
  payableAmountDisplay?: string;
  retentionWithheldCents?: string;
  retentionWithheldYuan?: string;
  retentionWithheldDisplay?: string;
  deductionAmountCents?: string;
  deductionAmountYuan?: string;
  deductionAmountDisplay?: string;
}

export interface CounterpartyStatementPaymentItem {
  id: string;
  paidDate: string;
  payerCompanyName: string;
  paymentMethodSummary: string;
  amountCents: string;
  amountYuan: string;
  amountDisplay: string;
  source:
    | "payment_execution"
    | "project_proxy_payment"
    | "temporary_advance_conversion"
    | "historical_takeover"
    | "payment_refund";
  isRefund?: boolean;
  cashPaidCents?: string;
  cashPaidDisplay?: string;
  offsetAmountCents?: string;
  offsetAmountDisplay?: string;
}

export interface CounterpartyStatementInvoiceItem {
  id: string;
  issueDate: string;
  invoiceNumber: string;
  invoiceTypeLabel: string;
  taxRateDisplay: string;
  amountCents: string;
  amountYuan: string;
  amountDisplay: string;
}

export interface CounterpartyStatementReadModel {
  statementNo: string;
  asOfDate: string;
  generatedAt: string;
  projectId: string;
  projectName: string;
  projectCode: string | null;
  contractId: string;
  contractCode: string;
  contractName: string;
  contractRelationship: "downstream";
  partyA: string;
  partyB: string;
  hasRetentionWithheld: boolean;
  summary: {
    baseContractAmountCents: string;
    baseContractAmountYuan: string;
    baseContractAmountDisplay: string;
    supplementalTotalDeltaCents: string;
    supplementalTotalDeltaYuan: string;
    supplementalTotalDeltaDisplay: string;
    effectiveContractAmountCents: string;
    effectiveContractAmountYuan: string;
    effectiveContractAmountDisplay: string;
    cumulativeEffectiveSettlementCents: string;
    cumulativeEffectiveSettlementYuan: string;
    cumulativeEffectiveSettlementDisplay: string;
    cumulativePayableCents: string;
    cumulativePayableYuan: string;
    cumulativePayableDisplay: string;
    retentionWithheldCents: string;
    retentionWithheldYuan: string;
    retentionWithheldDisplay: string;
    cumulativePaidCents: string;
    cumulativePaidYuan: string;
    cumulativePaidDisplay: string;
    refundedCents: string;
    refundedYuan: string;
    refundedDisplay: string;
    receivedInvoiceCents: string;
    receivedInvoiceYuan: string;
    receivedInvoiceDisplay: string;
    missingInvoiceCents: string;
    missingInvoiceYuan: string;
    missingInvoiceDisplay: string;
    unbilledSettledCents: string;
    unbilledSettledYuan: string;
    unbilledSettledDisplay: string;
    payableUnpaidCents: string;
    payableUnpaidYuan: string;
    payableUnpaidDisplay: string;
    payableUnpaidUppercase: string;
    isOverpaid: boolean;
    remainingContractAmountCents: string;
    remainingContractAmountYuan: string;
    remainingContractAmountDisplay: string;
  };
  supplementalAgreements: CounterpartyStatementSupplementalItem[];
  settlements: CounterpartyStatementSettlementItem[];
  payments: CounterpartyStatementPaymentItem[];
  invoices: CounterpartyStatementInvoiceItem[];
  basisNote: string;
  legalDeclarations: string[];
}

function shanghaiDateOnly(date: Date): string {
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "00";
  return `${pick("year")}-${pick("month")}-${pick("day")}`;
}

export function resolveAsOfDateRange(raw?: string): { asOfDate: string; cutoffEnd: Date } {
  if (!raw || !raw.trim()) {
    const today = shanghaiDateOnly(new Date());
    return {
      asOfDate: today,
      cutoffEnd: new Date(`${today}T23:59:59.999+08:00`)
    };
  }
  const trimmed = raw.trim();
  const match = ISO_DATE_PATTERN.exec(trimmed);
  if (!match) {
    throw new BadRequestException("对账基准日格式不正确，请使用 YYYY-MM-DD 格式");
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    throw new BadRequestException("对账基准日不是有效日期，请检查后重试");
  }
  return {
    asOfDate: trimmed,
    cutoffEnd: new Date(`${trimmed}T23:59:59.999+08:00`)
  };
}

export function resolveIncludeInvoicesFlag(raw?: string | boolean): boolean {
  if (typeof raw === "boolean") return raw;
  if (raw === undefined || raw === null || raw.trim() === "") return true;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "false" || normalized === "0" || normalized === "no") return false;
  if (normalized === "true" || normalized === "1" || normalized === "yes") return true;
  throw new BadRequestException("是否附发票明细参数不正确，请重新选择是或否");
}

function decimalYuanToCents(value: Prisma.Decimal | string | number | null | undefined): bigint {
  if (value === null || value === undefined) return 0n;
  const decimal = value instanceof Prisma.Decimal ? value : new Prisma.Decimal(value);
  return BigInt(decimal.mul(HUNDRED).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP).toFixed(0));
}

function formatDisplayMoney(cents: bigint): string {
  return formatMoneyCentsAsYuan(cents);
}

function formatSignedDisplayMoney(cents: bigint): string {
  if (cents > 0n) return `+${formatMoneyCentsAsYuan(cents)}`;
  return formatMoneyCentsAsYuan(cents);
}

function maxZeroBigInt(value: bigint): bigint {
  return value > 0n ? value : 0n;
}

function formatInvoiceTypeLabel(rawType?: string | null): string {
  const normalized = rawType?.trim().toLowerCase() ?? "";
  if (!normalized) return "增值税发票";
  switch (normalized) {
    case "vat_special":
    case "special":
      return "增值税专用发票";
    case "vat_normal":
    case "vat_general":
    case "normal":
    case "general":
      return "增值税普通发票";
    case "electronic_special":
    case "digital_special":
      return "数电专票";
    case "electronic_normal":
    case "digital_normal":
      return "数电普票";
    case "receipt":
      return "合规收据";
    case "other_receipt":
    case "other":
      return "其他合规票据";
    default:
      return rawType?.trim() || "增值税发票";
  }
}

function formatTaxRateDisplay(raw?: Prisma.Decimal | string | number | null): string {
  if (raw === null || raw === undefined) return "—";
  const text = raw instanceof Prisma.Decimal ? raw.toString() : String(raw).trim();
  if (!text) return "—";
  const num = Number(text);
  if (!Number.isFinite(num) || num < 0) return "—";
  const percent = num > 0 && num < 1 ? num * 100 : num;
  const formatted = Number(percent.toFixed(4)).toString();
  return `${formatted}%`;
}

@Injectable()
export class CounterpartyStatementService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly projectVisibility: ProjectVisibilityService,
    @Optional() private readonly audit: AuditService = new AuditService()
  ) {}

  async getStatement(
    contractKey: string,
    actor: AuthenticatedUser,
    options: {
      asOfDate?: string;
      auditAction?: "contract.counterparty_statement.view" | "contract.counterparty_statement.pdf";
    } = {}
  ): Promise<CounterpartyStatementReadModel> {
    const key = contractKey.trim();
    if (!key) {
      throw new BadRequestException("请提供有效的合同编号或合同标识");
    }
    const { asOfDate, cutoffEnd } = resolveAsOfDateRange(options.asOfDate);
    const visibleProjectIds = await this.projectVisibility.visibleProjectIds(actor.id);
    if (!visibleProjectIds.length) {
      throw new NotFoundException("未找到有权查看的合同");
    }

    const contract = await this.prisma.contract.findFirst({
      where: {
        OR: [{ id: key }, { code: key }],
        projectId: { in: visibleProjectIds },
        voidedAt: null
      }
    });
    if (!contract) {
      throw new NotFoundException("未找到有权查看的合同");
    }

    const roleKeys = await this.loadEffectiveProjectRoles(actor.id, contract.projectId);
    const effectiveVersion = await this.prisma.contractVersion.findFirst({
      where: { contractId: contract.id, status: "effective" },
      orderBy: { versionNo: "desc" }
    });
    if (!effectiveVersion) {
      const canSeePrivateDraft =
        contract.ownerUserId === actor.id ||
        canReadContractDraftAsDirector(roleKeys);
      if (!canSeePrivateDraft) {
        throw new NotFoundException("未找到有权查看的合同");
      }
      const canViewFullContract = roleKeys.some(
        (role) => FULL_CONTRACT_GLOBAL_ROLES.has(role) || FULL_CONTRACT_PROJECT_ROLES.has(role)
      );
      const canReadStatementFinance = roleKeys.some((role) => STATEMENT_FINANCE_READ_ROLES.has(role));
      const canReadSettlements = hasSensitiveLedgerReadRole("settlement", roleKeys);
      const canReadPayments = hasSensitiveLedgerReadRole("payment_request", roleKeys);
      if (!canViewFullContract || !canReadStatementFinance || !canReadSettlements || !canReadPayments) {
        throw new ForbiddenException("当前账号无权生成该合同的《工程款对账单》");
      }
      throw new BadRequestException("仅已生效合同支持生成《工程款对账单》");
    }

    const canViewFullContract = roleKeys.some(
      (role) => FULL_CONTRACT_GLOBAL_ROLES.has(role) || FULL_CONTRACT_PROJECT_ROLES.has(role)
    );
    const canReadStatementFinance = roleKeys.some((role) => STATEMENT_FINANCE_READ_ROLES.has(role));
    const canReadSettlements = hasSensitiveLedgerReadRole("settlement", roleKeys);
    const canReadPayments = hasSensitiveLedgerReadRole("payment_request", roleKeys);
    if (!canViewFullContract || !canReadStatementFinance || !canReadSettlements || !canReadPayments) {
      throw new ForbiddenException("当前账号无权生成该合同的《工程款对账单》");
    }

    if (isBridgedChangeSupplementCarrier(contract, effectiveVersion)) {
      throw new BadRequestException(
        "已并入原合同的变更补充协议载体不支持单独生成《工程款对账单》，请使用原主合同生成"
      );
    }

    const takeoverRootDraftData = await loadTakeoverRootDraftDataForContract(
      this.prisma,
      contract.id
    );
    const resolvedRelationship = downstreamContractRelationship(
      {
        signingSubjectType: effectiveVersion.signingSubjectType,
        companyEntityIdSnapshot: effectiveVersion.companyEntityIdSnapshot,
        companyEntityVersionId: effectiveVersion.companyEntityVersionId,
        affiliateAssignmentId: effectiveVersion.affiliateAssignmentId,
        affiliateBusinessPartyVersionId: effectiveVersion.affiliateBusinessPartyVersionId,
        draftData: effectiveVersion.draftData,
        takeoverRootDraftData
      },
      takeoverRootDraftData
    );
    if (
      isUpwardContractVersion(effectiveVersion, takeoverRootDraftData) ||
      resolvedRelationship === "upward" ||
      resolvedRelationship === "owner"
    ) {
      throw new BadRequestException("当前仅支持下游分包/材料付款合同生成《工程款对账单》");
    }

    const [
      project,
      signedChanges,
      settlements,
      signedSettlements,
      paymentRequests,
      takeover
    ] = await Promise.all([
      this.prisma.project.findUnique({
        where: { id: contract.projectId },
        select: { id: true, name: true, code: true }
      }),
      typeof this.prisma.contractSignedChange?.findMany === "function"
        ? this.prisma.contractSignedChange.findMany({
            where: {
              contractId: contract.id,
              baseVersionId: effectiveVersion.id,
              status: "approved"
            },
            orderBy: { sequenceNo: "asc" }
          })
        : Promise.resolve([]),
      this.prisma.settlement.findMany({
        where: {
          contractId: contract.id,
          status: { in: [...CONTRACT_BALANCE_SETTLED_STATUSES] },
          sourceTakeoverId: null,
          NOT: { sourceType: "historical_takeover" }
        },
        orderBy: { createdAt: "asc" }
      }),
      typeof this.prisma.signedContractSettlement?.findMany === "function"
        ? this.prisma.signedContractSettlement.findMany({
            where: { contractId: contract.id, state: "confirmed" },
            orderBy: [{ reviewedAt: "asc" }, { createdAt: "asc" }],
            select: {
              id: true,
              number: true,
              amountYuan: true,
              settlementCategory: true,
              grossAmountYuan: true,
              deductionAmountYuan: true,
              retentionWithheldYuan: true,
              retentionReleasedYuan: true,
              payableAmountYuan: true,
              confirmationNo: true,
              reviewedAt: true,
              createdAt: true
            }
          })
        : Promise.resolve([]),
      this.prisma.paymentRequest.findMany({
        where: {
          contractId: contract.id,
          status: { notIn: ["voided", "abandoned"] }
        },
        orderBy: { createdAt: "asc" }
      }),
      typeof this.prisma.contractTakeover?.findFirst === "function"
        ? this.prisma.contractTakeover.findFirst({
            where: {
              contractId: contract.id,
              takeoverStatus: "confirmed",
              historicalBalanceConfirmedAt: { not: null }
            },
            select: {
              id: true,
              takeoverLevel: true,
              historicalInitialSettlementId: true,
              historicalSettledCents: true,
              historicalPaidCents: true,
              historicalAdvancePaidCents: true,
              historicalAdvanceDeductedCents: true,
              historicalRetentionWithheldCents: true,
              historicalRetentionReleasedCents: true,
              historicalProxyPaidCents: true,
              historicalInvoicedCents: true,
              historicalBalanceConfirmedAt: true
            }
          })
        : Promise.resolve(null)
    ]);

    // 历史接管期初结算（HT-OPEN-*）已通过 takeover.historicalSettledCents 单独计入，
    // 这里同时在 SQL 和内存层排除，防止期初结算双算以及 preparedByUserId=null 导致误报 403。
    const systemSettlements = settlements.filter(
      (row) => row.sourceType !== "historical_takeover" && !row.sourceTakeoverId
    );

    const [allowedSettlementIds, allowedPaymentIds] = await Promise.all([
      sensitiveBusinessReadAllowedBatch(
        this.prisma,
        "settlement",
        actor.id,
        systemSettlements.map((row) => ({
          businessId: row.id,
          roleKeys,
          preparedByUserId: row.preparedByUserId
        }))
      ),
      sensitiveBusinessReadAllowedBatch(
        this.prisma,
        "payment_request",
        actor.id,
        paymentRequests.map((row) => ({
          businessId: row.id,
          roleKeys
        }))
      )
    ]);

    if (
      systemSettlements.some((row) => !allowedSettlementIds.has(row.id)) ||
      paymentRequests.some((row) => !allowedPaymentIds.has(row.id))
    ) {
      throw new ForbiddenException("当前账号缺少查看该合同全部结算或付款记录的权限");
    }

    const paymentRequestIds = paymentRequests.map((row) => row.id);
    const settlementIds = [
      ...new Set(
        [
          ...systemSettlements.map((row) => row.id),
          takeover?.historicalInitialSettlementId ?? null
        ].filter((id): id is string => typeof id === "string" && id.length > 0)
      )
    ];

    const tempConversionClient = (this.prisma as unknown as {
      temporaryContractAdvanceContractConversion?: {
        findMany?: PrismaService["temporaryContractAdvanceContractConversion"]["findMany"];
      };
    }).temporaryContractAdvanceContractConversion;
    const contractProxySourceRefs = [
      ...new Set([
        `contract:${contract.id}`,
        `contract_version:${effectiveVersion.id}`,
        ...settlementIds.map((sid) => `settlement:${sid}`),
        ...signedSettlements.map((ss) => `signed_settlement:${ss.id}`)
      ])
    ];
    const [executions, proxyPayments, convertedTempAdvances, contractProxyExecutions] = await Promise.all([
      paymentRequestIds.length
        ? this.prisma.paymentExecution.findMany({
            where: { paymentRequestId: { in: paymentRequestIds } },
            orderBy: [{ paidAt: "asc" }, { createdAt: "asc" }]
          })
        : Promise.resolve([]),
      typeof this.prisma.projectProxyPayment?.findMany === "function"
        ? this.prisma.projectProxyPayment.findMany({
            where: {
              voidedAt: null,
              OR: [
                ...(settlementIds.length ? [{ settlementId: { in: settlementIds } }] : []),
                { contractId: contract.id, settlementId: null }
              ]
            },
            orderBy: { createdAt: "asc" }
          })
        : Promise.resolve([]),
      typeof tempConversionClient?.findMany === "function"
        ? tempConversionClient.findMany({
            where: { contractId: contract.id },
            orderBy: [{ convertedAt: "asc" }, { id: "asc" }],
            include: {
              advance: {
                select: {
                  id: true,
                  code: true,
                  payerCompanyNameSnapshot: true
                }
              }
            }
          })
        : Promise.resolve([]),
      loadContractProxyExecutionsForSourceRefs(
        this.prisma as unknown as Prisma.TransactionClient,
        contractProxySourceRefs,
        { includePending: false, unlinkedOnly: true }
      )
    ]);

    const executionIds = executions.map((row) => row.id);
    const correctionClient = (this.prisma as unknown as {
      paymentExecutionCorrection?: {
        findMany?: PrismaService["paymentExecutionCorrection"]["findMany"];
      };
    }).paymentExecutionCorrection;
    const offsetClient = (this.prisma as unknown as {
      paymentExecutionOutboundLoanOffset?: {
        findMany?: PrismaService["paymentExecutionOutboundLoanOffset"]["findMany"];
      };
    }).paymentExecutionOutboundLoanOffset;
    const sourceBusinessIdsByContractId = new Map<string, string[]>([
      [contract.id, [contract.id, ...settlementIds, ...paymentRequestIds, ...executionIds]]
    ]);
    const cutoffDateOnly = toShanghaiDateOnlyUtc(cutoffEnd);
    const invoiceReceiptClient = (this.prisma as unknown as {
      contractInvoiceReceipt?: {
        findMany?: PrismaService["contractInvoiceReceipt"]["findMany"];
      };
    }).contractInvoiceReceipt;
    const [
      refunds,
      confirmedCorrections,
      confirmedOffsets,
      invoiceSummaryMap,
      activeInvoiceReceipts,
      legacyInvoiceMap
    ] = await Promise.all([
      executionIds.length && typeof this.prisma.paymentExecutionRefund?.findMany === "function"
        ? this.prisma.paymentExecutionRefund.findMany({
            where: { paymentExecutionId: { in: executionIds } },
            orderBy: { receivedAt: "asc" }
          })
        : Promise.resolve([]),
      executionIds.length && typeof correctionClient?.findMany === "function"
        ? correctionClient.findMany({
            where: { paymentExecutionId: { in: executionIds }, status: "confirmed" },
            orderBy: [{ confirmedAt: "asc" }, { createdAt: "asc" }]
          })
        : Promise.resolve([]),
      executionIds.length && typeof offsetClient?.findMany === "function"
        ? offsetClient.findMany({
            where: { paymentExecutionId: { in: executionIds }, status: "confirmed" },
            select: {
              paymentExecutionId: true,
              cashPaidCents: true,
              offsetAmountCents: true,
              borrowerNameSnapshot: true,
              status: true
            }
          })
        : Promise.resolve([]),
      summarizeContractInvoiceReceiptsByContractIds(this.prisma, [contract.id], {
        cutoffEnd,
        sourceBusinessIdsByContractId
      }),
      typeof invoiceReceiptClient?.findMany === "function"
        ? invoiceReceiptClient.findMany({
            where: {
              contractId: contract.id,
              status: "active",
              invoiceDate: { lte: cutoffDateOnly }
            },
            orderBy: [{ invoiceDate: "asc" }, { createdAt: "asc" }],
            select: {
              id: true,
              entryKind: true,
              invoiceType: true,
              invoiceNumber: true,
              invoiceDate: true,
              amountCents: true,
              taxRateBps: true
            }
          })
        : Promise.resolve([]),
      loadLegacyContractInvoicesByContractIds(this.prisma, [contract.id], {
        cutoffEnd,
        sourceBusinessIdsByContractId
      })
    ]);

    const isAffiliateContract =
      effectiveVersion.signingSubjectType === "affiliate" || resolvedRelationship === "outside";
    const ourCompanyName = isAffiliateContract
      ? effectiveVersion.affiliateNameSnapshot?.trim() ||
        effectiveVersion.companyEntityNameSnapshot?.trim() ||
        contract.companyEntityName?.trim() ||
        "施工企业签约主体"
      : effectiveVersion.companyEntityNameSnapshot?.trim() ||
        contract.companyEntityName?.trim() ||
        "我方单位";
    const partyA = ourCompanyName;
    const partyB = contract.counterparty;

    const correctionsByExecId = new Map<string, typeof confirmedCorrections>();
    for (const corr of confirmedCorrections) {
      const list = correctionsByExecId.get(corr.paymentExecutionId) ?? [];
      list.push(corr);
      correctionsByExecId.set(corr.paymentExecutionId, list);
    }
    const offsetByExecId = new Map(
      confirmedOffsets.map((row) => [row.paymentExecutionId, row])
    );

    const filteredChanges = signedChanges.filter((change) => {
      const effectiveTime = change.reviewedAt ?? change.createdAt;
      return effectiveTime <= cutoffEnd;
    });
    const effectiveSimpleForm = recordValue(recordValue(effectiveVersion.draftData)[SIMPLE_FORM_KEY]);
    const isUncappedContract =
      effectiveVersion.amountLimitType === "unlimited" ||
      effectiveVersion.amountLimitType === "uncapped" ||
      effectiveSimpleForm.amountNature === "uncapped" ||
      (effectiveVersion.numericProtocolVersion === 2 &&
        (effectiveVersion.amountYuan === null || effectiveVersion.amountYuan === undefined));
    const baseContractAmountCents = isUncappedContract
      ? 0n
      : effectiveVersion.numericProtocolVersion === 2
        ? decimalYuanToCents(effectiveVersion.amountYuan)
        : effectiveVersion.amountCents;
    let supplementalTotalDeltaCents = 0n;
    const supplementalAgreements: CounterpartyStatementSupplementalItem[] = filteredChanges.map((change) => {
      const deltaCents = decimalYuanToCents(change.amountDeltaYuan);
      supplementalTotalDeltaCents += deltaCents;
      return {
        sequenceNo: change.sequenceNo,
        summary: change.summary,
        amountDeltaCents: deltaCents.toString(),
        amountDeltaYuan: formatMoneyCentsAsPlainYuan(deltaCents),
        amountDeltaDisplay: formatSignedDisplayMoney(deltaCents),
        confirmedAt: change.reviewedAt ? shanghaiDateOnly(change.reviewedAt) : null
      };
    });
    const effectiveContractAmountCents = isUncappedContract
      ? 0n
      : baseContractAmountCents + supplementalTotalDeltaCents;

    const settlementItems: CounterpartyStatementSettlementItem[] = [];
    let cumulativeEffectiveSettlementCents = 0n;
    let cumulativePayableCents = 0n;

    if (takeover) {
      const histSettledCents =
        takeover.historicalSettledCents > 0n ? takeover.historicalSettledCents : 0n;
      const histRetentionUnreleasedCents = maxZeroBigInt(
        (takeover.historicalRetentionWithheldCents ?? 0n) -
          (takeover.historicalRetentionReleasedCents ?? 0n)
      );
      const takeoverAt = takeover.historicalBalanceConfirmedAt ?? cutoffEnd;
      if ((histSettledCents > 0n || histRetentionUnreleasedCents > 0n) && takeoverAt <= cutoffEnd) {
        const histPayableCents = histSettledCents - histRetentionUnreleasedCents;
        cumulativeEffectiveSettlementCents += histSettledCents;
        cumulativePayableCents += histPayableCents;
        settlementItems.push({
          id: `takeover-settled-${takeover.id}`,
          code: "期初确认",
          periodLabel: "前期累计确认结算（期初）",
          source: "historical_takeover",
          effectiveDate: takeover.historicalBalanceConfirmedAt
            ? shanghaiDateOnly(takeover.historicalBalanceConfirmedAt)
            : null,
          amountCents: histSettledCents.toString(),
          amountYuan: formatMoneyCentsAsPlainYuan(histSettledCents),
          amountDisplay: formatDisplayMoney(histSettledCents),
          payableAmountCents: histPayableCents.toString(),
          payableAmountYuan: formatMoneyCentsAsPlainYuan(histPayableCents),
          payableAmountDisplay: formatDisplayMoney(histPayableCents),
          retentionWithheldCents: histRetentionUnreleasedCents.toString(),
          retentionWithheldYuan: formatMoneyCentsAsPlainYuan(histRetentionUnreleasedCents),
          retentionWithheldDisplay: formatDisplayMoney(histRetentionUnreleasedCents)
        });
      }
    }

    const legacySettlementKeys = new Set<string>();
    for (const row of systemSettlements) {
      const refDate = row.periodEnd ?? row.periodStart ?? row.createdAt;
      if (refDate > cutoffEnd) continue;
      if (row.code?.trim()) {
        legacySettlementKeys.add(normalizeSettlementPeriod(row.code.trim()));
      }
      if (row.periodLabel?.trim()) {
        legacySettlementKeys.add(normalizeSettlementPeriod(row.periodLabel.trim()));
      }
      // 修复旧负结算 payableAmountCents=0n 扭曲质保金：负结算按 amountCents 冲减应付款
      const rowPayableCents =
        row.amountCents < 0n
          ? row.payableAmountCents !== null &&
            row.payableAmountCents !== undefined &&
            row.payableAmountCents < 0n
            ? row.payableAmountCents
            : row.amountCents
          : (row.payableAmountCents ?? row.amountCents);
      const rowRetentionCents =
        row.amountCents > rowPayableCents ? row.amountCents - rowPayableCents : 0n;
      cumulativeEffectiveSettlementCents += row.amountCents;
      cumulativePayableCents += rowPayableCents;
      settlementItems.push({
        id: row.id,
        code: row.code,
        periodLabel: row.periodLabel,
        source: "system",
        effectiveDate: shanghaiDateOnly(refDate),
        amountCents: row.amountCents.toString(),
        amountYuan: formatMoneyCentsAsPlainYuan(row.amountCents),
        amountDisplay: formatDisplayMoney(row.amountCents),
        payableAmountCents: rowPayableCents.toString(),
        payableAmountYuan: formatMoneyCentsAsPlainYuan(rowPayableCents),
        payableAmountDisplay: formatDisplayMoney(rowPayableCents),
        retentionWithheldCents: rowRetentionCents.toString(),
        retentionWithheldYuan: formatMoneyCentsAsPlainYuan(rowRetentionCents),
        retentionWithheldDisplay: formatDisplayMoney(rowRetentionCents)
      });
    }

    // 仅与旧 Settlement 跨源按标准化编号/期次去重；SignedContractSettlement 表内严格按主键 id 去重，
    // 确保同号负向红冲结算不会被静默吞没。
    const seenSignedSettlementIds = new Set<string>();
    for (const row of signedSettlements) {
      if (row.id) {
        if (seenSignedSettlementIds.has(row.id)) continue;
        seenSignedSettlementIds.add(row.id);
      }
      const refDate = row.reviewedAt ?? row.createdAt;
      if (refDate > cutoffEnd) continue;
      const rawNumber = row.number?.trim() || "";
      const code = rawNumber || `YSJS-${row.confirmationNo?.toString() ?? row.id.slice(0, 6)}`;
      const normalizedKey = normalizeSettlementPeriod(rawNumber || code);
      if (normalizedKey && legacySettlementKeys.has(normalizedKey)) continue;
      const amountCents = decimalYuanToCents(row.amountYuan);
      const rowPayableCents =
        row.payableAmountYuan !== null && row.payableAmountYuan !== undefined
          ? decimalYuanToCents(row.payableAmountYuan)
          : decimalYuanToCents(
              new Prisma.Decimal(row.amountYuan ?? 0)
                .sub(new Prisma.Decimal(row.retentionWithheldYuan ?? 0))
                .add(new Prisma.Decimal(row.retentionReleasedYuan ?? 0))
            );
      const rowRetentionCents =
        amountCents > rowPayableCents ? amountCents - rowPayableCents : 0n;
      const rowDeductionCents = decimalYuanToCents(row.deductionAmountYuan);
      cumulativeEffectiveSettlementCents += amountCents;
      cumulativePayableCents += rowPayableCents;
      const periodLabel =
        row.settlementCategory === "final"
          ? "双方签认结算单（最终结算）"
          : row.settlementCategory === "progress"
            ? "双方签认结算单（进度结算）"
            : "双方签认结算单";
      settlementItems.push({
        id: row.id,
        code,
        periodLabel,
        source: "signed_settlement",
        effectiveDate: shanghaiDateOnly(refDate),
        amountCents: amountCents.toString(),
        amountYuan: formatMoneyCentsAsPlainYuan(amountCents),
        amountDisplay: formatDisplayMoney(amountCents),
        payableAmountCents: rowPayableCents.toString(),
        payableAmountYuan: formatMoneyCentsAsPlainYuan(rowPayableCents),
        payableAmountDisplay: formatDisplayMoney(rowPayableCents),
        retentionWithheldCents: rowRetentionCents.toString(),
        retentionWithheldYuan: formatMoneyCentsAsPlainYuan(rowRetentionCents),
        retentionWithheldDisplay: formatDisplayMoney(rowRetentionCents),
        ...(rowDeductionCents > 0n
          ? {
              deductionAmountCents: rowDeductionCents.toString(),
              deductionAmountYuan: formatMoneyCentsAsPlainYuan(rowDeductionCents),
              deductionAmountDisplay: formatDisplayMoney(rowDeductionCents)
            }
          : {})
      });
    }

    const sortablePayments: Array<{
      sortBucket: number;
      order: number;
      item: CounterpartyStatementPaymentItem;
    }> = [];
    let paymentOrder = 0;
    let grossPaidCents = 0n;

    if (takeover) {
      // 统一复用 historicalAdvancePaymentBasis 扣减 historicalAdvanceDeductedCents，
      // 且无等级接管（takeoverLevel === "NONE"）不重复叠加预付款。
      const advanceOutsidePaidCents = historicalAdvancePaymentBasis({
        takeoverLevel: takeover.takeoverLevel,
        historicalAdvancePaidCents: takeover.historicalAdvancePaidCents,
        historicalAdvanceDeductedCents: takeover.historicalAdvanceDeductedCents
      }).advanceOutsidePaidTotalCents;
      const historicalPaidTotal =
        takeover.historicalPaidCents +
        advanceOutsidePaidCents +
        takeover.historicalProxyPaidCents;
      const takeoverAt = takeover.historicalBalanceConfirmedAt ?? cutoffEnd;
      if (historicalPaidTotal > 0n && takeoverAt <= cutoffEnd) {
        grossPaidCents += historicalPaidTotal;
        sortablePayments.push({
          sortBucket: 0,
          order: paymentOrder++,
          item: {
            id: `takeover-paid-${takeover.id}`,
            paidDate: takeover.historicalBalanceConfirmedAt
              ? shanghaiDateOnly(takeover.historicalBalanceConfirmedAt)
              : asOfDate,
            payerCompanyName: ourCompanyName,
            paymentMethodSummary: "前期累计已付工程款（期初）",
            amountCents: historicalPaidTotal.toString(),
            amountYuan: formatMoneyCentsAsPlainYuan(historicalPaidTotal),
            amountDisplay: formatDisplayMoney(historicalPaidTotal),
            source: "historical_takeover"
          }
        });
      }
    }

    const payerByExecId = new Map<string, string>();
    for (const exec of executions) {
      const execCorrections = correctionsByExecId.get(exec.id) ?? [];
      const effective = execCorrections.length
        ? resolveCorrectionState(
            { amountCents: exec.amountCents, paidAt: exec.paidAt },
            execCorrections
          )
        : { amountCents: exec.amountCents, paidAt: exec.paidAt };
      const basePayerName =
        exec.companyEntityNameSnapshot?.trim() ||
        contract.companyEntityName?.trim() ||
        ourCompanyName;
      payerByExecId.set(exec.id, basePayerName);
      if (effective.paidAt > cutoffEnd) continue;

      const offset = offsetByExecId.get(exec.id) ?? null;
      const isZeroCashFullOffset = Boolean(offset && offset.cashPaidCents === 0n);
      let paymentMethodSummary = "银行转账";
      if (offset && offset.offsetAmountCents > 0n) {
        if (isZeroCashFullOffset) {
          paymentMethodSummary = `全额借款抵扣 ¥${formatDisplayMoney(offset.offsetAmountCents)}`;
        } else {
          paymentMethodSummary = `银行转账 ¥${formatDisplayMoney(offset.cashPaidCents)} ＋ 借款抵扣 ¥${formatDisplayMoney(offset.offsetAmountCents)}`;
        }
      }

      grossPaidCents += effective.amountCents;
      sortablePayments.push({
        sortBucket: 1,
        order: paymentOrder++,
        item: {
          id: exec.id,
          paidDate: shanghaiDateOnly(effective.paidAt),
          payerCompanyName: basePayerName,
          paymentMethodSummary,
          amountCents: effective.amountCents.toString(),
          amountYuan: formatMoneyCentsAsPlainYuan(effective.amountCents),
          amountDisplay: formatDisplayMoney(effective.amountCents),
          source: "payment_execution",
          ...(offset && offset.offsetAmountCents > 0n
            ? {
                cashPaidCents: offset.cashPaidCents.toString(),
                cashPaidDisplay: formatDisplayMoney(offset.cashPaidCents),
                offsetAmountCents: offset.offsetAmountCents.toString(),
                offsetAmountDisplay: formatDisplayMoney(offset.offsetAmountCents)
              }
            : {})
        }
      });
    }

    for (const proxy of proxyPayments) {
      const proxyRecord = proxy as {
        id: string;
        paidAt?: Date;
        createdAt: Date;
        amountCents: bigint;
        affiliateNameSnapshot?: string | null;
        generalContractorName?: string | null;
        description?: string | null;
      };
      const paidAt = proxyRecord.paidAt ?? proxyRecord.createdAt;
      if (paidAt > cutoffEnd) continue;
      const proxyPayerName =
        proxyRecord.affiliateNameSnapshot?.trim() ||
        proxyRecord.generalContractorName?.trim() ||
        ourCompanyName;
      const proxyDesc = proxyRecord.description?.trim();
      const paymentMethodSummary = proxyDesc ? `项目代付（${proxyDesc}）` : "项目代付";
      grossPaidCents += proxyRecord.amountCents;
      sortablePayments.push({
        sortBucket: 1,
        order: paymentOrder++,
        item: {
          id: proxyRecord.id,
          paidDate: shanghaiDateOnly(paidAt),
          payerCompanyName: proxyPayerName,
          paymentMethodSummary,
          amountCents: proxyRecord.amountCents.toString(),
          amountYuan: formatMoneyCentsAsPlainYuan(proxyRecord.amountCents),
          amountDisplay: formatDisplayMoney(proxyRecord.amountCents),
          source: "project_proxy_payment"
        }
      });
    }

    for (const proxyExec of contractProxyExecutions) {
      if (proxyExec.entryKind !== "payment") continue;
      const paidAt = proxyExec.occurredAt ?? proxyExec.createdAt ?? cutoffEnd;
      if (paidAt > cutoffEnd) continue;
      const allocatedCents = allocatedProxyAmountForRefs(proxyExec, contractProxySourceRefs);
      if (allocatedCents <= 0n) continue;
      const frozen = proxyExec.frozenSource as
        | { actualPayer?: { name?: string | null }; reference?: string | null }
        | null
        | undefined;
      const proxyPayerName = frozen?.actualPayer?.name?.trim() || ourCompanyName;
      const desc = proxyExec.reason?.trim() || frozen?.reference?.trim() || "";
      const paymentMethodSummary = desc ? `受控代付（${desc}）` : "受控代付";
      grossPaidCents += allocatedCents;
      sortablePayments.push({
        sortBucket: 1,
        order: paymentOrder++,
        item: {
          id: `contract-proxy-${proxyExec.id ?? paymentOrder}`,
          paidDate: shanghaiDateOnly(paidAt),
          payerCompanyName: proxyPayerName,
          paymentMethodSummary,
          amountCents: allocatedCents.toString(),
          amountYuan: formatMoneyCentsAsPlainYuan(allocatedCents),
          amountDisplay: formatDisplayMoney(allocatedCents),
          source: "project_proxy_payment"
        }
      });
    }

    for (const converted of convertedTempAdvances) {
      const convRecord = converted as {
        id: string;
        amountCents: bigint;
        convertedAt?: Date;
        createdAt?: Date;
        note?: string | null;
        advance?: { code?: string | null; payerCompanyNameSnapshot?: string | null } | null;
      };
      const convDate = convRecord.convertedAt ?? convRecord.createdAt ?? cutoffEnd;
      if (convDate > cutoffEnd) continue;
      if (convRecord.amountCents <= 0n) continue;
      grossPaidCents += convRecord.amountCents;
      const advCode = convRecord.advance?.code?.trim();
      sortablePayments.push({
        sortBucket: 1,
        order: paymentOrder++,
        item: {
          id: `temp-adv-conv-${convRecord.id}`,
          paidDate: shanghaiDateOnly(convDate),
          payerCompanyName: convRecord.advance?.payerCompanyNameSnapshot?.trim() || ourCompanyName,
          paymentMethodSummary: advCode
            ? `待补合同暂付转挂（${advCode}）`
            : "待补合同暂付转挂（预付款）",
          amountCents: convRecord.amountCents.toString(),
          amountYuan: formatMoneyCentsAsPlainYuan(convRecord.amountCents),
          amountDisplay: formatDisplayMoney(convRecord.amountCents),
          source: "temporary_advance_conversion"
        }
      });
    }

    let refundedCents = 0n;
    for (const refund of refunds) {
      if (refund.receivedAt > cutoffEnd) continue;
      refundedCents += refund.amountCents;
      const negativeCents = -refund.amountCents;
      const refundRecord = refund as {
        id: string;
        paymentExecutionId?: string | null;
        amountCents: bigint;
        receivedAt: Date;
        reason?: string | null;
      };
      const refundPayerName =
        (refundRecord.paymentExecutionId
          ? payerByExecId.get(refundRecord.paymentExecutionId)
          : undefined) || ourCompanyName;
      const cleanReason = refundRecord.reason?.trim();
      sortablePayments.push({
        sortBucket: 1,
        order: paymentOrder++,
        item: {
          id: `refund-${refundRecord.id}`,
          paidDate: shanghaiDateOnly(refundRecord.receivedAt),
          payerCompanyName: refundPayerName,
          paymentMethodSummary: cleanReason ? `款项退回（${cleanReason}）` : "款项退回",
          amountCents: negativeCents.toString(),
          amountYuan: formatMoneyCentsAsPlainYuan(negativeCents),
          amountDisplay: formatDisplayMoney(negativeCents),
          source: "payment_refund",
          isRefund: true
        }
      });
    }

    for (const proxyExec of contractProxyExecutions) {
      if (proxyExec.entryKind !== "refund") continue;
      const refundAt = proxyExec.occurredAt ?? proxyExec.createdAt ?? cutoffEnd;
      if (refundAt > cutoffEnd) continue;
      const allocatedCents = allocatedProxyAmountForRefs(proxyExec, contractProxySourceRefs);
      if (allocatedCents <= 0n) continue;
      refundedCents += allocatedCents;
      const negativeCents = -allocatedCents;
      const frozen = proxyExec.frozenSource as
        | { actualPayer?: { name?: string | null }; reference?: string | null }
        | null
        | undefined;
      const proxyPayerName = frozen?.actualPayer?.name?.trim() || ourCompanyName;
      const desc = proxyExec.reason?.trim() || frozen?.reference?.trim() || "";
      sortablePayments.push({
        sortBucket: 1,
        order: paymentOrder++,
        item: {
          id: `contract-proxy-refund-${proxyExec.id ?? paymentOrder}`,
          paidDate: shanghaiDateOnly(refundAt),
          payerCompanyName: proxyPayerName,
          paymentMethodSummary: desc ? `受控代付退回（${desc}）` : "受控代付退回",
          amountCents: negativeCents.toString(),
          amountYuan: formatMoneyCentsAsPlainYuan(negativeCents),
          amountDisplay: formatDisplayMoney(negativeCents),
          source: "payment_refund",
          isRefund: true
        }
      });
    }

    sortablePayments.sort((a, b) => {
      if (a.sortBucket !== b.sortBucket) return a.sortBucket - b.sortBucket;
      if (a.item.paidDate !== b.item.paidDate) return a.item.paidDate.localeCompare(b.item.paidDate);
      return a.order - b.order;
    });
    const paymentItems = sortablePayments.map((entry) => entry.item);

    const invoiceSummary = invoiceSummaryMap.get(contract.id);
    const takeoverInvoicedAt = takeover?.historicalBalanceConfirmedAt ?? cutoffEnd;
    const fallbackHistoricalInvoicedCents =
      invoiceSummary &&
      invoiceSummary.historicalInvoicedCents === 0n &&
      !invoiceSummary.confirmedTakeoverId &&
      takeoverInvoicedAt <= cutoffEnd &&
      typeof (this.prisma.contractTakeover as { findMany?: unknown } | undefined)?.findMany !==
        "function"
        ? BigInt(takeover?.historicalInvoicedCents ?? 0n)
        : 0n;
    const effectiveHistoricalInvoicedCents =
      (invoiceSummary?.historicalInvoicedCents ?? 0n) + fallbackHistoricalInvoicedCents;

    const invoiceItems: CounterpartyStatementInvoiceItem[] = [];
    if (effectiveHistoricalInvoicedCents > 0n) {
      invoiceItems.push({
        id: `takeover-invoiced-${invoiceSummary?.confirmedTakeoverId ?? takeover?.id ?? contract.id}`,
        issueDate: takeover?.historicalBalanceConfirmedAt
          ? shanghaiDateOnly(takeover.historicalBalanceConfirmedAt)
          : "期初",
        invoiceNumber: "期初确认",
        invoiceTypeLabel: "前期累计已收发票（期初）",
        taxRateDisplay: "—",
        amountCents: effectiveHistoricalInvoicedCents.toString(),
        amountYuan: formatMoneyCentsAsPlainYuan(effectiveHistoricalInvoicedCents),
        amountDisplay: formatDisplayMoney(effectiveHistoricalInvoicedCents)
      });
    }

    for (const row of activeInvoiceReceipts) {
      const amountCents = BigInt(row.amountCents);
      const isRed = row.entryKind === "red_offset" || amountCents < 0n;
      const baseTypeLabel = formatInvoiceTypeLabel(row.invoiceType);
      const taxRateDisplay =
        row.taxRateBps !== null && row.taxRateBps !== undefined
          ? `${Number((row.taxRateBps / 100).toFixed(2))}%`
          : "—";
      invoiceItems.push({
        id: `receipt-${row.id}`,
        issueDate: formatUtcDateOnly(row.invoiceDate),
        invoiceNumber: row.invoiceNumber?.trim() || "未填票号",
        invoiceTypeLabel: isRed ? `${baseTypeLabel}（红字冲减）` : baseTypeLabel,
        taxRateDisplay,
        amountCents: amountCents.toString(),
        amountYuan: formatMoneyCentsAsPlainYuan(amountCents),
        amountDisplay: formatDisplayMoney(amountCents)
      });
    }

    const legacyInvoiceRows = legacyInvoiceMap.get(contract.id) ?? [];
    for (const row of legacyInvoiceRows) {
      const baseTypeLabel = formatInvoiceTypeLabel(row.invoiceType);
      invoiceItems.push({
        id: row.id,
        issueDate: row.issueDate ? shanghaiDateOnly(row.issueDate) : "—",
        invoiceNumber:
          row.invoiceNumber?.trim() ||
          row.externalIdentifier?.trim() ||
          row.invoiceCode?.trim() ||
          "—",
        invoiceTypeLabel: row.isRedInvoice ? `${baseTypeLabel}（红字冲减）` : baseTypeLabel,
        taxRateDisplay: formatTaxRateDisplay(row.taxRateSnapshot),
        amountCents: row.signedAmountCents.toString(),
        amountYuan: formatMoneyCentsAsPlainYuan(row.signedAmountCents),
        amountDisplay: formatDisplayMoney(row.signedAmountCents)
      });
    }

    const cumulativePaidCents = grossPaidCents - refundedCents;
    const receivedInvoiceCents =
      (invoiceSummary?.totalInvoicedCents ?? 0n) + fallbackHistoricalInvoicedCents;
    const missingInvoiceCents =
      cumulativePaidCents > receivedInvoiceCents ? cumulativePaidCents - receivedInvoiceCents : 0n;
    const unbilledSettledCents =
      cumulativeEffectiveSettlementCents > receivedInvoiceCents
        ? cumulativeEffectiveSettlementCents - receivedInvoiceCents
        : 0n;
    const retentionWithheldCents = cumulativeEffectiveSettlementCents - cumulativePayableCents;
    const hasRetentionWithheld =
      retentionWithheldCents > 0n ||
      settlementItems.some((item) => BigInt(item.retentionWithheldCents ?? "0") > 0n);
    const payableUnpaidCents = cumulativePayableCents - cumulativePaidCents;
    const remainingContractAmountCents = isUncappedContract
      ? 0n
      : effectiveContractAmountCents - cumulativePaidCents;

    const contractCode = contract.code?.trim() || contract.temporaryCode?.trim() || contract.id.slice(0, 8);
    const statementNo = `DZD-${contractCode}-${asOfDate.replaceAll("-", "")}`;

    const statement: CounterpartyStatementReadModel = {
      statementNo,
      asOfDate,
      generatedAt: new Date().toISOString(),
      projectId: contract.projectId,
      projectName: project?.name ?? "未命名项目",
      projectCode: project?.code ?? null,
      contractId: contract.id,
      contractCode,
      contractName: contract.name,
      contractRelationship: "downstream",
      partyA,
      partyB,
      hasRetentionWithheld,
      summary: {
        baseContractAmountCents: baseContractAmountCents.toString(),
        baseContractAmountYuan: formatMoneyCentsAsPlainYuan(baseContractAmountCents),
        baseContractAmountDisplay: isUncappedContract
          ? "无固定总价"
          : formatDisplayMoney(baseContractAmountCents),
        supplementalTotalDeltaCents: supplementalTotalDeltaCents.toString(),
        supplementalTotalDeltaYuan: formatMoneyCentsAsPlainYuan(supplementalTotalDeltaCents),
        supplementalTotalDeltaDisplay: formatSignedDisplayMoney(supplementalTotalDeltaCents),
        effectiveContractAmountCents: effectiveContractAmountCents.toString(),
        effectiveContractAmountYuan: formatMoneyCentsAsPlainYuan(effectiveContractAmountCents),
        effectiveContractAmountDisplay: isUncappedContract
          ? "无固定总价"
          : formatDisplayMoney(effectiveContractAmountCents),
        cumulativeEffectiveSettlementCents: cumulativeEffectiveSettlementCents.toString(),
        cumulativeEffectiveSettlementYuan: formatMoneyCentsAsPlainYuan(cumulativeEffectiveSettlementCents),
        cumulativeEffectiveSettlementDisplay: formatDisplayMoney(cumulativeEffectiveSettlementCents),
        cumulativePayableCents: cumulativePayableCents.toString(),
        cumulativePayableYuan: formatMoneyCentsAsPlainYuan(cumulativePayableCents),
        cumulativePayableDisplay: formatDisplayMoney(cumulativePayableCents),
        retentionWithheldCents: retentionWithheldCents.toString(),
        retentionWithheldYuan: formatMoneyCentsAsPlainYuan(retentionWithheldCents),
        retentionWithheldDisplay: formatDisplayMoney(retentionWithheldCents),
        cumulativePaidCents: cumulativePaidCents.toString(),
        cumulativePaidYuan: formatMoneyCentsAsPlainYuan(cumulativePaidCents),
        cumulativePaidDisplay: formatDisplayMoney(cumulativePaidCents),
        refundedCents: refundedCents.toString(),
        refundedYuan: formatMoneyCentsAsPlainYuan(refundedCents),
        refundedDisplay: formatDisplayMoney(refundedCents),
        receivedInvoiceCents: receivedInvoiceCents.toString(),
        receivedInvoiceYuan: formatMoneyCentsAsPlainYuan(receivedInvoiceCents),
        receivedInvoiceDisplay: formatDisplayMoney(receivedInvoiceCents),
        missingInvoiceCents: missingInvoiceCents.toString(),
        missingInvoiceYuan: formatMoneyCentsAsPlainYuan(missingInvoiceCents),
        missingInvoiceDisplay: formatDisplayMoney(missingInvoiceCents),
        unbilledSettledCents: unbilledSettledCents.toString(),
        unbilledSettledYuan: formatMoneyCentsAsPlainYuan(unbilledSettledCents),
        unbilledSettledDisplay: formatDisplayMoney(unbilledSettledCents),
        payableUnpaidCents: payableUnpaidCents.toString(),
        payableUnpaidYuan: formatMoneyCentsAsPlainYuan(payableUnpaidCents),
        payableUnpaidDisplay: formatDisplayMoney(payableUnpaidCents),
        payableUnpaidUppercase: formatRmbUppercaseFromCents(payableUnpaidCents),
        isOverpaid: payableUnpaidCents < 0n,
        remainingContractAmountCents: remainingContractAmountCents.toString(),
        remainingContractAmountYuan: formatMoneyCentsAsPlainYuan(remainingContractAmountCents),
        remainingContractAmountDisplay: isUncappedContract
          ? "—"
          : formatDisplayMoney(remainingContractAmountCents)
      },
      supplementalAgreements,
      settlements: settlementItems,
      payments: paymentItems,
      invoices: invoiceItems,
      basisNote:
        `计算口径：应付款总额（扣除质保金）＝ 累计已生效结算金额 − 质保金扣留（未到期）；当期应付未付余额 ＝ 应付款总额（扣除质保金） − 累计已付工程款总额（负值表示多付/预付余额）；已付欠票 ＝ 累计已付工程款总额 − 累计已收发票金额，已结算未收票 ＝ 累计已生效结算金额 − 累计已收发票金额（以上负值均按 0.00 计）。`,
      legalDeclarations: [...COUNTERPARTY_STATEMENT_LEGAL_DECLARATIONS]
    };

    await this.audit.record(this.prisma, {
      actorUserId: actor.id,
      action: options.auditAction ?? "contract.counterparty_statement.view",
      businessType: "contract",
      businessId: contract.id,
      metadata: {
        contractCode,
        statementNo,
        asOfDate,
        payableUnpaidYuan: statement.summary.payableUnpaidYuan
      }
    });

    return statement;
  }

  async generateStatementPdf(
    contractKey: string,
    actor: AuthenticatedUser,
    options: {
      asOfDate?: string;
      includeInvoices?: boolean;
      renderHtmlToPdf?: (html: string) => Promise<Buffer>;
    } = {}
  ): Promise<{ buffer: Buffer; filename: string; statement: CounterpartyStatementReadModel }> {
    const statement = await this.getStatement(contractKey, actor, {
      asOfDate: options.asOfDate,
      auditAction: "contract.counterparty_statement.pdf"
    });
    const buffer = await renderCounterpartyStatementPdf(statement, {
      includeInvoices: options.includeInvoices ?? true,
      renderHtmlToPdf: options.renderHtmlToPdf
    });
    const safeCode = statement.contractCode.replace(/[^\w\u4e00-\u9fa5.-]+/gu, "_");
    const filename = `工程款对账单_${safeCode}_${statement.asOfDate}.pdf`;
    return { buffer, filename, statement };
  }

  private async loadEffectiveProjectRoles(actorUserId: string, projectId: string): Promise<RoleKey[]> {
    const [userPositions, projectMembers] = await Promise.all([
      this.prisma.userPosition.findMany({
        where: {
          userId: actorUserId,
          OR: [{ projectId: null }, { projectId }]
        }
      }),
      this.prisma.projectMember.findMany({
        where: { userId: actorUserId, projectId }
      })
    ]);
    const positionIds = Array.from(new Set(userPositions.map((row) => row.positionId)));
    const positions = positionIds.length
      ? await this.prisma.position.findMany({ where: { id: { in: positionIds } } })
      : [];
    const positionKeyById = new Map(positions.map((pos) => [pos.id, pos.key as RoleKey]));
    const globalRoleKeys = userPositions
      .filter((row) => row.projectId === null)
      .map((row) => positionKeyById.get(row.positionId))
      .filter((key): key is RoleKey => Boolean(key));
    const projectRoleKeys = [
      ...userPositions
        .filter((row) => row.projectId === projectId)
        .map((row) => positionKeyById.get(row.positionId))
        .filter((key): key is RoleKey => Boolean(key)),
      ...projectMembers.map((member) => member.positionKey as RoleKey)
    ];
    return resolveEffectiveRoleKeys(globalRoleKeys, projectRoleKeys);
  }
}
