import { BadRequestException, ForbiddenException, Injectable, NotFoundException, Optional } from "@nestjs/common";
import type { RoleKey } from "@jiangkong/shared-domain";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { PrismaService } from "../database/prisma.service";
import { formatMoneyCentsAsYuan } from "../money/decimal-money";
import { SpotProcurementAccessService } from "../spot-procurement/spot-procurement-access.service";
import {
  canReadContractFullRecord,
  canReadContractVersionDraft,
  canReadExpenseClaimRecord,
  canReadGeneralProcurementRecord,
  canReadPaymentRequestRecord,
  canReadSettlementRecord,
  canReadSpotProcurementRecord,
  filterReadableSpotPaymentIds,
  hasActiveApprovalReviewerAccess,
  loadActorRoleScopes
} from "./approval-insights-access";
import type {
  ApprovalRiskSummaryResult,
  MetricTone,
  RiskLevel,
  RiskSummaryCounterparty,
  RiskSummaryFlag,
  RiskSummaryMetric
} from "./approval-insights.types";
import { DuplicateRadarService, normalizeCounterpartyName } from "./duplicate-radar.service";

const SUPPORTED_BUSINESS_TYPES = new Set([
  "contract",
  "contract_version",
  "settlement",
  "payment_request",
  "payment",
  "spot_procurement",
  "spot_procurement_payment",
  "general_procurement",
  "expense_claim"
]);

const PAYMENT_CONTRACT_OVERVIEW_ROLES = new Set<RoleKey>([
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "contract_director",
  "contract_staff",
  "finance_director",
  "finance_staff",
  "finance_accountant",
  "comprehensive_director",
  "project_manager"
]);

function recordObj(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readString(obj: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return null;
}

function calcPercent(current: bigint, total: bigint): number {
  if (total <= 0n) return 0;
  const pct = Number((current * 10000n) / total) / 100;
  return Math.max(0, Math.min(999, Math.round(pct * 10) / 10));
}

function overallRiskOf(flags: readonly RiskSummaryFlag[], hasDuplicates: boolean): RiskLevel {
  if (flags.some((f) => f.level === "danger")) return "danger";
  if (hasDuplicates || flags.some((f) => f.level === "warning")) return "warning";
  return "clear";
}

function buildCounterparty(input: {
  name: string | null;
  accountName: string | null;
  bankName: string | null;
  bankAccount: string | null;
}): RiskSummaryCounterparty | null {
  if (!input.name && !input.accountName && !input.bankName && !input.bankAccount) return null;
  const normName = normalizeCounterpartyName(input.name);
  const normAcc = normalizeCounterpartyName(input.accountName);
  const bankNameMismatch = Boolean(normName && normAcc && normName !== normAcc);
  return {
    ...input,
    bankNameMismatch
  };
}

@Injectable()
export class ApprovalRiskSummaryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly visibility: ProjectVisibilityService,
    private readonly duplicateRadar: DuplicateRadarService,
    @Optional()
    private readonly spotAccess?: SpotProcurementAccessService
  ) {}

  async getRiskSummary(
    actorUserId: string,
    rawBusinessType: string,
    businessId: string
  ): Promise<ApprovalRiskSummaryResult> {
    const businessType = rawBusinessType?.trim().toLowerCase();
    if (!businessType || !SUPPORTED_BUSINESS_TYPES.has(businessType) || !businessId?.trim()) {
      throw new BadRequestException("请提供有效的业务单据类型与标识");
    }

    const visibleProjectIds = await this.visibility.visibleProjectIds(actorUserId);
    const visibleProjectSet = new Set(visibleProjectIds);

    switch (businessType) {
      case "payment_request":
      case "payment":
        return this.buildPaymentRiskSummary(actorUserId, businessId.trim(), visibleProjectSet);
      case "contract":
      case "contract_version":
        return this.buildContractRiskSummary(actorUserId, businessType, businessId.trim(), visibleProjectSet);
      case "settlement":
        return this.buildSettlementRiskSummary(actorUserId, businessId.trim(), visibleProjectSet);
      case "spot_procurement":
      case "spot_procurement_payment":
        return this.buildSpotProcurementRiskSummary(actorUserId, businessType, businessId.trim(), visibleProjectSet);
      case "general_procurement":
        return this.buildGeneralProcurementRiskSummary(actorUserId, businessId.trim(), visibleProjectSet);
      case "expense_claim":
        return this.buildExpenseClaimRiskSummary(actorUserId, businessId.trim(), visibleProjectSet);
      default:
        throw new BadRequestException("暂不支持该业务类型的风控摘要");
    }
  }

  private async buildPaymentRiskSummary(
    actorUserId: string,
    paymentId: string,
    visibleProjectSet: Set<string>
  ): Promise<ApprovalRiskSummaryResult> {
    const payment = await this.prisma.paymentRequest.findUnique({
      where: { id: paymentId },
      select: {
        id: true,
        projectId: true,
        contractId: true,
        contractVersionId: true,
        settlementId: true,
        signedSettlementId: true,
        code: true,
        status: true,
        sourceType: true,
        requestedAmountCents: true,
        approvedAmountCents: true,
        paidAmountCents: true,
        paymentMatter: true
      }
    });
    if (!payment) throw new NotFoundException("未找到该付款申请");
    const canRead = await canReadPaymentRequestRecord(
      this.prisma,
      this.visibility,
      payment,
      actorUserId,
      visibleProjectSet
    );
    if (!canRead) {
      throw new ForbiddenException("当前账号无权查看该付款申请的风控摘要");
    }

    const scopes = await loadActorRoleScopes(this.visibility, actorUserId, payment.projectId);
    const isActiveReviewer =
      payment.status === "approval_pending" &&
      (await hasActiveApprovalReviewerAccess(
        this.prisma,
        "payment_request",
        payment.id,
        actorUserId,
        scopes
      ));
    const hasContractWideOverviewAccess =
      isActiveReviewer ||
      (visibleProjectSet.has(payment.projectId) &&
        scopes.effectiveRoleKeys.some((role) => PAYMENT_CONTRACT_OVERVIEW_ROLES.has(role)));

    const [project, contract, contractVersion, settlements, siblingPayments, invoices, duplicateRadar] = await Promise.all([
      this.prisma.project.findUnique({ where: { id: payment.projectId }, select: { name: true } }),
      payment.contractId
        ? this.prisma.contract.findUnique({
            where: { id: payment.contractId },
            select: { id: true, code: true, name: true, counterparty: true }
          })
        : Promise.resolve(null),
      hasContractWideOverviewAccess && payment.contractVersionId
        ? this.prisma.contractVersion.findUnique({
            where: { id: payment.contractVersionId },
            select: { id: true, amountCents: true, amountLimitType: true, status: true, draftData: true }
          })
        : Promise.resolve(null),
      hasContractWideOverviewAccess && payment.contractId
        ? this.prisma.settlement.findMany({
            where: { contractId: payment.contractId, status: "effective" },
            select: { amountCents: true, payableAmountCents: true }
          })
        : Promise.resolve([]),
      hasContractWideOverviewAccess && payment.contractId
        ? this.prisma.paymentRequest.findMany({
            where: {
              contractId: payment.contractId,
              abandonedAt: null,
              status: { notIn: ["voided", "abandoned", "rejected", "draft"] }
            },
            select: { id: true, status: true, requestedAmountCents: true, approvedAmountCents: true, paidAmountCents: true }
          })
        : Promise.resolve([]),
      this.prisma.invoiceRecord.findMany({
        where: { sourceBusinessId: payment.id, status: "active" },
        select: { id: true, totalAmountCents: true }
      }),
      this.duplicateRadar.check(actorUserId, {
        businessType: "payment_request",
        businessId: payment.id
      })
    ]);

    const partySnapshots = hasContractWideOverviewAccess && payment.contractVersionId
      ? await this.prisma.contractPartySnapshot.findMany({
          where: { contractVersionId: payment.contractVersionId },
          select: { roleKey: true, snapshot: true }
        })
      : [];

    const effectiveRequestCents = payment.approvedAmountCents ?? payment.requestedAmountCents;
    if (!hasContractWideOverviewAccess) {
      const restrictedFlags: RiskSummaryFlag[] = [];
      if (invoices.length === 0) {
        restrictedFlags.push({
          code: "missing_invoice",
          level: "warning",
          title: "暂未绑定发票",
          detail: "当前付款单尚未关联有效电子发票，审批通过后需跟进补票"
        });
      }
      if (duplicateRadar.hasDuplicates) {
        const totalHits = duplicateRadar.fileHashMatches.length + duplicateRadar.nearDuplicateMatches.length;
        restrictedFlags.push({
          code: "duplicate_warning",
          level: "warning",
          title: `防重雷达提示 ${totalHits} 项疑似重复记录`,
          detail: "请点开下方关联单号核对，确认非重复付款后再签批"
        });
      }
      return {
        businessType: "payment_request",
        businessId: payment.id,
        businessCode: payment.code,
        title: payment.paymentMatter || contract?.name || "付款申请",
        projectName: project?.name ?? null,
        amountCents: effectiveRequestCents.toString(),
        amountLabel: "本次付款申请金额",
        metrics: [
          {
            key: "current_requested",
            label: "本次申请金额",
            valueCents: effectiveRequestCents.toString()
          },
          {
            key: "current_paid",
            label: "本笔已付金额",
            valueCents: payment.paidAmountCents.toString()
          }
        ],
        progress: null,
        completeness: {
          archiveStatus: "not_required",
          archiveLabel: "仅限查看本笔付款范围",
          invoiceStatus: invoices.length > 0 ? "complete" : "missing",
          invoiceLabel: invoices.length > 0 ? `已关联 ${invoices.length} 张发票` : "暂未关联发票"
        },
        counterparty: buildCounterparty({
          name: contract?.counterparty ?? null,
          accountName: null,
          bankName: null,
          bankAccount: null
        }),
        riskFlags: restrictedFlags,
        overallRiskLevel: overallRiskOf(restrictedFlags, duplicateRadar.hasDuplicates),
        duplicateRadar
      };
    }
    const contractTotalCents = contractVersion?.amountCents ?? null;
    const isUnlimited = contractVersion?.amountLimitType === "unlimited";
    const cumulativeSettledCents = settlements.reduce((sum, s) => sum + s.amountCents, 0n);

    let cumulativePaidCents = 0n;
    let inFlightCents = 0n;
    for (const row of siblingPayments) {
      cumulativePaidCents += row.paidAmountCents;
      if (row.id !== payment.id) {
        const occupied = row.approvedAmountCents ?? row.requestedAmountCents;
        const unpaid = occupied > row.paidAmountCents ? occupied - row.paidAmountCents : 0n;
        if (["approval_pending", "in_approval", "approved_pending_payment", "partially_paid"].includes(row.status)) {
          inFlightCents += unpaid;
        }
      }
    }

    const projectedPaidCents = cumulativePaidCents + inFlightCents + (payment.status === "paid" ? 0n : effectiveRequestCents);
    const basisCapCents = cumulativeSettledCents > 0n
      ? cumulativeSettledCents
      : (!isUnlimited && contractTotalCents && contractTotalCents > 0n ? contractTotalCents : null);
    const remainingAfterCents = basisCapCents !== null ? basisCapCents - projectedPaidCents : null;

    // Extract counterparty bank info
    const partySnap = partySnapshots.find((s) => ["party_b", "counterparty", "supplier", "subcontractor", "payee"].includes(s.roleKey));
    const snapObj = recordObj(partySnap?.snapshot);
    const draftObj = recordObj(contractVersion?.draftData);
    const simpleForm = recordObj(draftObj.simpleForm);
    const counterparty = buildCounterparty({
      name: contract?.counterparty ?? readString(snapObj, "name", "partyName"),
      accountName: readString(snapObj, "bankAccountName", "accountName") ?? readString(simpleForm, "partyBAccountName", "payeeAccountName"),
      bankName: readString(snapObj, "bankName", "openBankName") ?? readString(simpleForm, "partyBBankName", "payeeBankName"),
      bankAccount: readString(snapObj, "bankAccount", "accountNo") ?? readString(simpleForm, "partyBBankAccount", "payeeBankAccount")
    });

    const flags: RiskSummaryFlag[] = [];
    if (remainingAfterCents !== null && remainingAfterCents < 0n) {
      flags.push({
        code: "over_budget",
        level: "danger",
        title: cumulativeSettledCents > 0n ? "累计付款将超出生效结算额" : "累计付款将超出合同总金额",
        detail: `本次批复后累计占用 ¥${formatMoneyCentsAsYuan(projectedPaidCents)}，超出控制基数 ¥${formatMoneyCentsAsYuan(-remainingAfterCents)}`
      });
    }
    if (
      contractTotalCents &&
      contractTotalCents > 0n &&
      !isUnlimited &&
      cumulativeSettledCents === 0n &&
      projectedPaidCents * 100n > contractTotalCents * 30n
    ) {
      flags.push({
        code: "prepayment_over_30pct",
        level: "warning",
        title: "无生效结算预付比例超 30%",
        detail: `尚未形成生效结算，本次累计占用已达合同总额的 ${calcPercent(projectedPaidCents, contractTotalCents)}%`
      });
    }
    if (contractVersion && contractVersion.status !== "effective") {
      flags.push({
        code: "contract_not_effective",
        level: "danger",
        title: "关联合同版本尚未归档生效",
        detail: "请核对合同双签归档确认状态后再办理付款"
      });
    }
    if (invoices.length === 0) {
      flags.push({
        code: "missing_invoice",
        level: "warning",
        title: "暂未绑定发票",
        detail: "当前付款单尚未关联有效电子发票，审批通过后需跟进补票"
      });
    }
    if (counterparty?.bankNameMismatch) {
      flags.push({
        code: "bank_account_mismatch",
        level: "warning",
        title: "收款户名与签约相对方不一致",
        detail: `签约方「${counterparty.name}」与银行户名「${counterparty.accountName}」不一致，请核实委托收款说明`
      });
    }
    if (duplicateRadar.hasDuplicates) {
      const totalHits = duplicateRadar.fileHashMatches.length + duplicateRadar.nearDuplicateMatches.length;
      flags.push({
        code: "duplicate_warning",
        level: "warning",
        title: `防重雷达提示 ${totalHits} 项疑似重复记录`,
        detail: "请点开下方关联单号核对，确认非重复付款后再签批"
      });
    }

    const metrics: RiskSummaryMetric[] = [
      {
        key: "contract_total",
        label: "合同总额",
        valueCents: isUnlimited ? null : contractTotalCents?.toString() ?? null,
        valueText: isUnlimited ? "无固定总价" : contractTotalCents === null ? "—" : null
      },
      {
        key: "cumulative_settled",
        label: "累计生效结算",
        valueCents: cumulativeSettledCents.toString()
      },
      {
        key: "cumulative_paid",
        label: "累计已付",
        valueCents: cumulativePaidCents.toString()
      },
      {
        key: "in_flight",
        label: "其他在途占用",
        valueCents: inFlightCents.toString(),
        tone: inFlightCents > 0n ? "warning" : "default"
      },
      {
        key: "remaining_after",
        label: "批后剩余可付",
        valueCents: remainingAfterCents?.toString() ?? null,
        valueText: remainingAfterCents === null ? "—" : null,
        tone: remainingAfterCents !== null && remainingAfterCents < 0n ? "danger" : "success"
      }
    ];

    const progressTotal = basisCapCents;
    const progressPercent = progressTotal ? calcPercent(projectedPaidCents, progressTotal) : 0;
    const progressTone: MetricTone = progressPercent > 100 ? "danger" : progressPercent >= 85 ? "warning" : "default";

    return {
      businessType: "payment_request",
      businessId: payment.id,
      businessCode: payment.code,
      title: payment.paymentMatter || contract?.name || "付款申请",
      projectName: project?.name ?? null,
      amountCents: effectiveRequestCents.toString(),
      amountLabel: "本次付款申请金额",
      metrics,
      progress: progressTotal
        ? {
            label: cumulativeSettledCents > 0n ? "累计付款占生效结算进度" : "累计付款占合同总额进度",
            currentCents: projectedPaidCents.toString(),
            totalCents: progressTotal.toString(),
            percent: progressPercent,
            tone: progressTone
          }
        : null,
      completeness: {
        archiveStatus: contractVersion?.status === "effective" ? "complete" : "pending",
        archiveLabel: contractVersion?.status === "effective" ? "合同已归档生效" : "合同归档待完成",
        invoiceStatus: invoices.length > 0 ? "complete" : "missing",
        invoiceLabel: invoices.length > 0 ? `已关联 ${invoices.length} 张发票` : "暂未关联发票"
      },
      counterparty,
      riskFlags: flags,
      overallRiskLevel: overallRiskOf(flags, duplicateRadar.hasDuplicates),
      duplicateRadar
    };
  }

  private async buildContractRiskSummary(
    actorUserId: string,
    businessType: string,
    id: string,
    visibleProjectSet: Set<string>
  ): Promise<ApprovalRiskSummaryResult> {
    let contractId = id;
    let targetVersionId: string | undefined;

    if (businessType === "contract_version") {
      const ver = await this.prisma.contractVersion.findUnique({
        where: { id },
        select: { id: true, contractId: true }
      });
      if (!ver) throw new NotFoundException("未找到该合同版本");
      contractId = ver.contractId;
      targetVersionId = ver.id;
    }

    const contract = await this.prisma.contract.findUnique({
      where: { id: contractId },
      select: {
        id: true,
        projectId: true,
        ownerUserId: true,
        contractTypeKey: true,
        code: true,
        temporaryCode: true,
        name: true,
        counterparty: true
      }
    });
    if (!contract) throw new NotFoundException("未找到该合同");
    if (!visibleProjectSet.has(contract.projectId)) {
      throw new ForbiddenException("当前账号无权查看该合同的风控摘要");
    }

    const versions = await this.prisma.contractVersion.findMany({
      where: { contractId: contract.id, status: { not: "deleting" } },
      orderBy: { versionNo: "desc" },
      select: {
        id: true,
        versionNo: true,
        status: true,
        firstSubmittedAt: true,
        amountCents: true,
        amountLimitType: true,
        changeType: true,
        taxFactStatus: true,
        draftData: true
      }
    });

    const contractAccess = await canReadContractFullRecord(
      this.prisma,
      this.visibility,
      contract,
      versions,
      actorUserId,
      visibleProjectSet
    );
    if (!contractAccess.allowed) {
      throw new ForbiddenException("当前账号无权查看该合同的风控摘要");
    }

    const readableVersions = versions.filter((v) =>
      canReadContractVersionDraft(v, contract.ownerUserId, actorUserId, contractAccess.scopes)
    );
    if (targetVersionId && !readableVersions.some((v) => v.id === targetVersionId)) {
      throw new ForbiddenException("当前账号无权查看该未提交合同草稿版本");
    }

    const currentVersion = (targetVersionId ? readableVersions.find((v) => v.id === targetVersionId) : readableVersions[0]) ?? readableVersions[0];
    if (!currentVersion) {
      if (versions.length > 0) {
        throw new ForbiddenException("当前账号无权查看该未提交合同草稿版本");
      }
      throw new NotFoundException("未找到该合同的有效版本");
    }

    const [project, settlements, payments] = await Promise.all([
      this.prisma.project.findUnique({ where: { id: contract.projectId }, select: { name: true } }),
      this.prisma.settlement.findMany({
        where: { contractId: contract.id, status: "effective" },
        select: { amountCents: true }
      }),
      this.prisma.paymentRequest.findMany({
        where: { contractId: contract.id, abandonedAt: null, status: { notIn: ["voided", "abandoned", "rejected"] } },
        select: { paidAmountCents: true }
      })
    ]);

    const [archiveFiles, partySnapshots] = await Promise.all([
      this.prisma.contractArchiveFile.findMany({
        where: { contractVersionId: currentVersion.id },
        select: { status: true }
      }),
      this.prisma.contractPartySnapshot.findMany({
        where: { contractVersionId: currentVersion.id },
        select: { roleKey: true, snapshot: true }
      })
    ]);

    const isUnlimited = currentVersion.amountLimitType === "unlimited";
    const cumulativeSettledCents = settlements.reduce((sum, s) => sum + s.amountCents, 0n);
    const cumulativePaidCents = payments.reduce((sum, p) => sum + p.paidAmountCents, 0n);
    const prevVersion = readableVersions.find((v) => v.versionNo < currentVersion.versionNo);
    const versionDeltaCents = prevVersion ? currentVersion.amountCents - prevVersion.amountCents : null;

    const partySnap = partySnapshots.find((s) => ["party_b", "counterparty", "supplier", "subcontractor", "payee"].includes(s.roleKey));
    const snapObj = recordObj(partySnap?.snapshot);
    const draftObj = recordObj(currentVersion.draftData);
    const simpleForm = recordObj(draftObj.simpleForm);
    const counterparty = buildCounterparty({
      name: contract.counterparty || readString(snapObj, "name", "partyName"),
      accountName: readString(snapObj, "bankAccountName", "accountName") ?? readString(simpleForm, "partyBAccountName"),
      bankName: readString(snapObj, "bankName", "openBankName") ?? readString(simpleForm, "partyBBankName"),
      bankAccount: readString(snapObj, "bankAccount", "accountNo") ?? readString(simpleForm, "partyBBankAccount")
    });

    const archiveConfirmed = currentVersion.status === "effective" || archiveFiles.some((a) => a.status === "confirmed");
    const flags: RiskSummaryFlag[] = [];
    if (isUnlimited) {
      flags.push({
        code: "unlimited_contract_total",
        level: "info",
        title: "无固定总价合同（按实结算）",
        detail: "请重点核对单价条款、付款比例及结算确认边界"
      });
    }
    if (versionDeltaCents !== null && prevVersion && prevVersion.amountCents > 0n) {
      const pct = Number((versionDeltaCents * 10000n) / prevVersion.amountCents) / 100;
      if (pct >= 10) {
        flags.push({
          code: "major_increase",
          level: "warning",
          title: `本次合同变更增额达 +${pct.toFixed(1)}%`,
          detail: `较 V${prevVersion.versionNo} 增加 ¥${formatMoneyCentsAsYuan(versionDeltaCents)}，建议对照下方红绿变更明细核验`
        });
      }
    }
    if (!archiveConfirmed && currentVersion.status !== "draft") {
      flags.push({
        code: "archive_pending",
        level: "warning",
        title: "双方盖章归档尚未确认生效",
        detail: "合同需完成盖章原件归档并由合同主管确认后才可进入结算与付款"
      });
    }
    if (counterparty?.bankNameMismatch) {
      flags.push({
        code: "bank_account_mismatch",
        level: "warning",
        title: "收款户名与签约相对方不一致",
        detail: `签约方「${counterparty.name}」与银行户名「${counterparty.accountName}」不一致`
      });
    }

    const metrics: RiskSummaryMetric[] = [
      { key: "version_no", label: "当前版本", valueText: `V${currentVersion.versionNo}` },
      { key: "cumulative_settled", label: "累计生效结算", valueCents: cumulativeSettledCents.toString() },
      { key: "cumulative_paid", label: "累计已付金额", valueCents: cumulativePaidCents.toString() },
      ...(versionDeltaCents !== null
        ? [{
            key: "version_delta",
            label: "较上版增减额",
            valueCents: versionDeltaCents.toString(),
            tone: (versionDeltaCents > 0n ? "warning" : "success") as MetricTone
          }]
        : [])
    ];

    const progress = !isUnlimited && currentVersion.amountCents > 0n && cumulativeSettledCents > 0n
      ? {
          label: "累计结算占合同总额进度",
          currentCents: cumulativeSettledCents.toString(),
          totalCents: currentVersion.amountCents.toString(),
          percent: calcPercent(cumulativeSettledCents, currentVersion.amountCents),
          tone: (cumulativeSettledCents > currentVersion.amountCents ? "danger" : "default") as MetricTone
        }
      : null;

    return {
      businessType: "contract",
      businessId: contract.id,
      businessCode: contract.code || contract.temporaryCode || contract.id.slice(0, 8),
      title: contract.name,
      projectName: project?.name ?? null,
      amountCents: isUnlimited ? null : currentVersion.amountCents.toString(),
      amountLabel: isUnlimited ? "合同金额（无固定总价）" : `V${currentVersion.versionNo} 合同金额`,
      metrics,
      progress,
      completeness: {
        archiveStatus: archiveConfirmed ? "complete" : "pending",
        archiveLabel: archiveConfirmed ? "已归档生效" : "待归档确认",
        invoiceStatus: currentVersion.taxFactStatus === "confirmed" ? "complete" : "partial",
        invoiceLabel: currentVersion.taxFactStatus === "confirmed" ? "税务口径已核定" : "税务口径待确认"
      },
      counterparty,
      riskFlags: flags,
      overallRiskLevel: overallRiskOf(flags, false),
      duplicateRadar: { hasDuplicates: false, fileHashMatches: [], nearDuplicateMatches: [] }
    };
  }

  private async buildSettlementRiskSummary(
    actorUserId: string,
    settlementId: string,
    visibleProjectSet: Set<string>
  ): Promise<ApprovalRiskSummaryResult> {
    const settlement = await this.prisma.settlement.findUnique({
      where: { id: settlementId },
      select: {
        id: true,
        projectId: true,
        contractId: true,
        contractVersionId: true,
        preparedByUserId: true,
        code: true,
        periodLabel: true,
        status: true,
        amountCents: true,
        payableAmountCents: true,
        paidAmountCents: true
      }
    });
    if (!settlement) throw new NotFoundException("未找到该结算单");
    const canRead = await canReadSettlementRecord(
      this.prisma,
      this.visibility,
      settlement,
      actorUserId,
      visibleProjectSet
    );
    if (!canRead) {
      throw new ForbiddenException("当前账号无权查看该结算单的风控摘要");
    }

    const [project, contract, version, priorSettlements, signedDocs] = await Promise.all([
      this.prisma.project.findUnique({ where: { id: settlement.projectId }, select: { name: true } }),
      this.prisma.contract.findUnique({ where: { id: settlement.contractId }, select: { code: true, name: true, counterparty: true } }),
      this.prisma.contractVersion.findUnique({
        where: { id: settlement.contractVersionId },
        select: { amountCents: true, amountLimitType: true }
      }),
      this.prisma.settlement.findMany({
        where: { contractId: settlement.contractId, status: "effective", id: { not: settlement.id } },
        select: { amountCents: true }
      }),
      this.prisma.settlementSignedDocument.findMany({
        where: { settlementId: settlement.id, status: "active" },
        select: { confirmedAt: true }
      })
    ]);

    const priorTotalCents = priorSettlements.reduce((sum, s) => sum + s.amountCents, 0n);
    const projectedTotalCents = priorTotalCents + settlement.amountCents;
    const isUnlimited = version?.amountLimitType === "unlimited";
    const contractTotalCents = version?.amountCents ?? 0n;
    const archived = settlement.status === "effective" || signedDocs.some((d) => Boolean(d.confirmedAt));

    const flags: RiskSummaryFlag[] = [];
    if (!isUnlimited && contractTotalCents > 0n && projectedTotalCents > contractTotalCents) {
      flags.push({
        code: "over_contract_cap",
        level: "danger",
        title: "累计结算将超出合同总金额",
        detail: `计入本期后累计结算 ¥${formatMoneyCentsAsYuan(projectedTotalCents)}，超出合同总额 ¥${formatMoneyCentsAsYuan(projectedTotalCents - contractTotalCents)}`
      });
    }
    if (!archived && settlement.status !== "draft") {
      flags.push({
        code: "settlement_archive_pending",
        level: "warning",
        title: "结算归档确认尚未完成",
        detail: "结算单审批通过后仍须归档确认方可生效并用于发起付款"
      });
    }

    const metrics: RiskSummaryMetric[] = [
      {
        key: "contract_total",
        label: "关联合同总额",
        valueCents: isUnlimited ? null : contractTotalCents.toString(),
        valueText: isUnlimited ? "无固定总价" : null
      },
      { key: "prior_settled", label: "往期累计生效结算", valueCents: priorTotalCents.toString() },
      {
        key: "projected_settled",
        label: "含本期预计累计",
        valueCents: projectedTotalCents.toString(),
        tone: !isUnlimited && contractTotalCents > 0n && projectedTotalCents > contractTotalCents ? "danger" : "default"
      },
      { key: "paid", label: "本单已付金额", valueCents: settlement.paidAmountCents.toString() }
    ];

    const progress = !isUnlimited && contractTotalCents > 0n
      ? {
          label: "累计结算占合同总额比例",
          currentCents: projectedTotalCents.toString(),
          totalCents: contractTotalCents.toString(),
          percent: calcPercent(projectedTotalCents, contractTotalCents),
          tone: (projectedTotalCents > contractTotalCents ? "danger" : projectedTotalCents * 100n >= contractTotalCents * 90n ? "warning" : "default") as MetricTone
        }
      : null;

    return {
      businessType: "settlement",
      businessId: settlement.id,
      businessCode: settlement.code,
      title: `${contract?.name ?? "合同结算"} · ${settlement.periodLabel}`,
      projectName: project?.name ?? null,
      amountCents: settlement.amountCents.toString(),
      amountLabel: "本期结算金额",
      metrics,
      progress,
      completeness: {
        archiveStatus: archived ? "complete" : "pending",
        archiveLabel: archived ? "已归档生效" : "待归档确认",
        invoiceStatus: "not_required",
        invoiceLabel: "随付款阶段核验发票"
      },
      counterparty: buildCounterparty({
        name: contract?.counterparty ?? null,
        accountName: null,
        bankName: null,
        bankAccount: null
      }),
      riskFlags: flags,
      overallRiskLevel: overallRiskOf(flags, false),
      duplicateRadar: { hasDuplicates: false, fileHashMatches: [], nearDuplicateMatches: [] }
    };
  }

  private async buildSpotProcurementRiskSummary(
    actorUserId: string,
    businessType: string,
    id: string,
    visibleProjectSet: Set<string>
  ): Promise<ApprovalRiskSummaryResult> {
    let procurementId = id;
    let spotPaymentAuthorized = false;
    if (businessType === "spot_procurement_payment") {
      const sp = await this.prisma.spotProcurementPayment.findUnique({
        where: { id },
        select: { id: true, procurementId: true, projectId: true, status: true, handlerUserId: true }
      });
      if (!sp) throw new NotFoundException("未找到该零采付款单");
      const allowedSpotPaymentIds = await filterReadableSpotPaymentIds(
        this.prisma,
        this.visibility,
        [sp],
        actorUserId,
        visibleProjectSet,
        this.spotAccess
      );
      if (!allowedSpotPaymentIds.has(sp.id)) {
        throw new ForbiddenException("当前账号无权查看该零采付款单的风控摘要");
      }
      spotPaymentAuthorized = true;
      procurementId = sp.procurementId;
    }

    const procurement = await this.prisma.spotProcurement.findUnique({
      where: { id: procurementId },
      select: {
        id: true,
        projectId: true,
        code: true,
        status: true,
        applicantUserId: true,
        handlerUserId: true,
        supplierNameSnapshot: true,
        approvedAmountCents: true,
        currentVersionId: true
      }
    });
    if (!procurement) throw new NotFoundException("未找到该零星采购单");
    const canReadProcurement = await canReadSpotProcurementRecord(
      this.prisma,
      this.visibility,
      procurement,
      actorUserId,
      visibleProjectSet,
      this.spotAccess
    );
    if (!spotPaymentAuthorized && !canReadProcurement) {
      throw new ForbiddenException("当前账号无权查看该零星采购单的风控摘要");
    }

    const [project, version, rawPayments, duplicateRadar] = await Promise.all([
      this.prisma.project.findUnique({ where: { id: procurement.projectId }, select: { name: true } }),
      procurement.currentVersionId
        ? this.prisma.spotProcurementVersion.findUnique({
            where: { id: procurement.currentVersionId },
            select: { id: true, applicationNameSnapshot: true, estimatedTotalAmount: true, reason: true }
          })
        : Promise.resolve(null),
      this.prisma.spotProcurementPayment.findMany({
        where: {
          procurementId: procurement.id,
          invalidatedAt: null,
          ...(businessType === "spot_procurement_payment"
            ? {
                OR: [
                  { status: { notIn: ["draft", "voided", "rejected", "abandoned"] } },
                  { id, status: "draft", handlerUserId: actorUserId }
                ]
              }
            : { status: { notIn: ["draft", "voided", "rejected", "abandoned"] } })
        },
        select: {
          id: true,
          projectId: true,
          procurementId: true,
          status: true,
          handlerUserId: true,
          settlementAmountCents: true,
          companyPaymentAmountCents: true,
          paidAmountCents: true,
          merchantNameSnapshot: true,
          payeeNameSnapshot: true,
          payeeAccountNameSnapshot: true,
          payeeBankNameSnapshot: true,
          payeeBankAccountSnapshot: true
        }
      }),
      this.duplicateRadar.check(actorUserId, { businessType, businessId: id })
    ]);

    const nonForeignDraftPayments = rawPayments.filter(
      (p) =>
        p.status !== "draft" ||
        (businessType === "spot_procurement_payment" && p.id === id && p.handlerUserId === actorUserId)
    );
    const allowedPaymentIds = nonForeignDraftPayments.length
      ? await filterReadableSpotPaymentIds(
          this.prisma,
          this.visibility,
          nonForeignDraftPayments,
          actorUserId,
          visibleProjectSet,
          this.spotAccess
        )
      : new Set<string>();
    const payments = nonForeignDraftPayments.filter((p) => {
      if (!allowedPaymentIds.has(p.id)) return false;
      if (businessType === "spot_procurement_payment" && !canReadProcurement) {
        return p.id === id;
      }
      return true;
    });

    const [attachments, invoices] = await Promise.all([
      version
        ? this.prisma.spotProcurementAttachment.findMany({
            where: { versionId: version.id },
            select: { id: true }
          })
        : Promise.resolve([]),
      payments.length
        ? this.prisma.spotProcurementPaymentInvoice.findMany({
            where: { paymentId: { in: payments.map((p) => p.id) }, status: "active" },
            select: { id: true }
          })
        : Promise.resolve([])
    ]);

    const estimatedCents = version?.estimatedTotalAmount !== null && version?.estimatedTotalAmount !== undefined
      ? BigInt(Math.round(Number(version.estimatedTotalAmount.toString()) * 100))
      : procurement.approvedAmountCents ?? null;
    const totalLinkedPaymentCents = payments.reduce((sum, p) => sum + (p.settlementAmountCents || p.companyPaymentAmountCents), 0n);
    const totalPaidCents = payments.reduce((sum, p) => sum + p.paidAmountCents, 0n);
    const primaryPayment = businessType === "spot_procurement_payment"
      ? payments.find((p) => p.id === id) ?? null
      : payments[0] ?? null;

    const counterparty = buildCounterparty({
      name: primaryPayment?.payeeNameSnapshot ?? primaryPayment?.merchantNameSnapshot ?? procurement.supplierNameSnapshot ?? null,
      accountName: primaryPayment?.payeeAccountNameSnapshot ?? null,
      bankName: primaryPayment?.payeeBankNameSnapshot ?? null,
      bankAccount: primaryPayment?.payeeBankAccountSnapshot ?? null
    });

    const flags: RiskSummaryFlag[] = [];
    if (attachments.length === 0) {
      flags.push({
        code: "missing_quotation",
        level: "warning",
        title: "暂未上传采购询价单或参考照片",
        detail: "建议核对现场材料需求与参考报价后再审批"
      });
    }
    if (estimatedCents !== null && estimatedCents > 0n && totalLinkedPaymentCents > estimatedCents) {
      flags.push({
        code: "over_budget",
        level: "danger",
        title: "关联付款金额已超出预估采购额",
        detail: `关联付款 ¥${formatMoneyCentsAsYuan(totalLinkedPaymentCents)} 超出预估 ¥${formatMoneyCentsAsYuan(estimatedCents)}`
      });
    }
    if (counterparty?.bankNameMismatch) {
      flags.push({
        code: "bank_account_mismatch",
        level: "warning",
        title: "收款户名与供应商/收款方不一致",
        detail: `收款方「${counterparty.name}」与账户户名「${counterparty.accountName}」不一致`
      });
    }
    if (duplicateRadar.hasDuplicates) {
      flags.push({
        code: "duplicate_warning",
        level: "warning",
        title: "防重雷达提示存在疑似重复单据或发票",
        detail: "请点击下方单号核对是否重复申报"
      });
    }

    return {
      businessType: "spot_procurement",
      businessId: procurement.id,
      businessCode: procurement.code,
      title: version?.applicationNameSnapshot || version?.reason || "零星材料采购申请",
      projectName: project?.name ?? null,
      amountCents: (estimatedCents ?? (totalLinkedPaymentCents > 0n ? totalLinkedPaymentCents : null))?.toString() ?? null,
      amountLabel: estimatedCents !== null ? "预估采购金额" : "关联采购金额",
      metrics: [
        { key: "linked_payments", label: "关联付款笔数", valueText: `${payments.length} 笔` },
        { key: "linked_amount", label: "关联付款总额", valueCents: totalLinkedPaymentCents.toString() },
        { key: "paid_amount", label: "累计已付", valueCents: totalPaidCents.toString() }
      ],
      progress: estimatedCents && estimatedCents > 0n && totalLinkedPaymentCents > 0n
        ? {
            label: "付款占用预估采购额进度",
            currentCents: totalLinkedPaymentCents.toString(),
            totalCents: estimatedCents.toString(),
            percent: calcPercent(totalLinkedPaymentCents, estimatedCents),
            tone: totalLinkedPaymentCents > estimatedCents ? "danger" : "default"
          }
        : null,
      completeness: {
        archiveStatus: attachments.length > 0 ? "complete" : "pending",
        archiveLabel: attachments.length > 0 ? `已附 ${attachments.length} 份申请资料` : "暂未附询价/现场资料",
        invoiceStatus: invoices.length > 0 ? "complete" : payments.length > 0 ? "missing" : "not_required",
        invoiceLabel: invoices.length > 0 ? `已传 ${invoices.length} 份发票` : payments.length > 0 ? "暂未上传发票" : "采购付款时补传发票"
      },
      counterparty,
      riskFlags: flags,
      overallRiskLevel: overallRiskOf(flags, duplicateRadar.hasDuplicates),
      duplicateRadar
    };
  }

  private async buildGeneralProcurementRiskSummary(
    actorUserId: string,
    procurementId: string,
    visibleProjectSet: Set<string>
  ): Promise<ApprovalRiskSummaryResult> {
    const procurement = await this.prisma.generalProcurement.findUnique({
      where: { id: procurementId },
      select: {
        id: true,
        code: true,
        projectId: true,
        applicantUserId: true,
        applicantNameSnapshot: true,
        companyNameSnapshot: true,
        category: true,
        reason: true,
        requestedAmountCents: true,
        estimatedAmount: true,
        requestProtocolVersion: true,
        status: true,
        archiveFileId: true
      }
    });
    if (!procurement) throw new NotFoundException("未找到该综合采购申请");
    const canRead = await canReadGeneralProcurementRecord(
      this.prisma,
      this.visibility,
      procurement,
      actorUserId,
      visibleProjectSet
    );
    if (!canRead) {
      throw new ForbiddenException("当前账号无权查看该综合采购申请的风控摘要");
    }

    const [project, linkedClaims, duplicateRadar] = await Promise.all([
      procurement.projectId
        ? this.prisma.project.findUnique({ where: { id: procurement.projectId }, select: { name: true } })
        : Promise.resolve(null),
      this.prisma.expenseClaim.findMany({
        where: {
          OR: [
            { generalProcurementId: procurement.id },
            { procurementLinks: { some: { generalProcurementId: procurement.id, isActive: true } } }
          ],
          voidedAt: null,
          status: { notIn: ["voided", "rejected", "withdrawn", "abandoned"] }
        },
        select: { requestedAmountCents: true, fundedAmountCents: true }
      }),
      this.duplicateRadar.check(actorUserId, { businessType: "general_procurement", businessId: procurement.id })
    ]);

    const amountCents = procurement.requestedAmountCents ??
      (procurement.estimatedAmount !== null && procurement.estimatedAmount !== undefined
        ? BigInt(Math.round(Number(procurement.estimatedAmount.toString()) * 100))
        : null);
    const linkedClaimTotalCents = linkedClaims.reduce((sum, c) => sum + c.requestedAmountCents, 0n);
    const linkedFundedCents = linkedClaims.reduce((sum, c) => sum + c.fundedAmountCents, 0n);

    const flags: RiskSummaryFlag[] = [];
    if (amountCents !== null && amountCents > 0n && linkedClaimTotalCents > amountCents) {
      flags.push({
        code: "over_budget",
        level: "danger",
        title: "关联付款/报销总额超出采购申请金额",
        detail: `关联请款 ¥${formatMoneyCentsAsYuan(linkedClaimTotalCents)} 超出申请额 ¥${formatMoneyCentsAsYuan(amountCents)}`
      });
    }
    if (!procurement.archiveFileId && ["approved_pending_archive", "approved_pending_procurement"].includes(procurement.status)) {
      flags.push({
        code: "archive_pending",
        level: "warning",
        title: "采购资料尚未归档",
        detail: "完成采购后请及时上传资料归档"
      });
    }
    if (duplicateRadar.hasDuplicates) {
      flags.push({
        code: "duplicate_warning",
        level: "warning",
        title: "防重雷达提示近 30 天内存在同金额相似采购单",
        detail: "请核对是否重复发起采购申请"
      });
    }

    return {
      businessType: "general_procurement",
      businessId: procurement.id,
      businessCode: procurement.code,
      title: procurement.reason || "综合采购申请",
      projectName: project?.name ?? procurement.companyNameSnapshot ?? null,
      amountCents: amountCents?.toString() ?? null,
      amountLabel: "申请/预估采购金额",
      metrics: [
        { key: "applicant", label: "申请人", valueText: procurement.applicantNameSnapshot },
        { key: "linked_claims", label: "关联付款/报销总额", valueCents: linkedClaimTotalCents.toString() },
        { key: "linked_funded", label: "累计已付", valueCents: linkedFundedCents.toString() }
      ],
      progress: amountCents && amountCents > 0n && linkedClaimTotalCents > 0n
        ? {
            label: "关联请款占申请额比例",
            currentCents: linkedClaimTotalCents.toString(),
            totalCents: amountCents.toString(),
            percent: calcPercent(linkedClaimTotalCents, amountCents),
            tone: linkedClaimTotalCents > amountCents ? "danger" : "default"
          }
        : null,
      completeness: {
        archiveStatus: procurement.archiveFileId ? "complete" : "pending",
        archiveLabel: procurement.archiveFileId ? "采购资料已归档" : "采购资料待归档",
        invoiceStatus: "not_required",
        invoiceLabel: "随关联报销/付款核验"
      },
      counterparty: null,
      riskFlags: flags,
      overallRiskLevel: overallRiskOf(flags, duplicateRadar.hasDuplicates),
      duplicateRadar
    };
  }

  private async buildExpenseClaimRiskSummary(
    actorUserId: string,
    claimId: string,
    visibleProjectSet: Set<string>
  ): Promise<ApprovalRiskSummaryResult> {
    const claim = await this.prisma.expenseClaim.findUnique({
      where: { id: claimId },
      select: {
        id: true,
        code: true,
        claimType: true,
        status: true,
        projectId: true,
        generalProcurementId: true,
        linkedProcurementKind: true,
        applicantUserId: true,
        handledByUserId: true,
        applicantNameSnapshot: true,
        companyEntityNameSnapshot: true,
        reason: true,
        requestedAmountCents: true,
        loanOffsetAmountCents: true,
        companyPayableAmountCents: true,
        fundedAmountCents: true,
        payeeNameSnapshot: true,
        payeeAccountNameSnapshot: true,
        payeeBankNameSnapshot: true,
        payeeBankAccountSnapshot: true
      }
    });
    if (!claim) throw new NotFoundException("未找到该费用与报销单");

    const canRead = await canReadExpenseClaimRecord(
      this.prisma,
      this.visibility,
      claim,
      actorUserId,
      visibleProjectSet
    );
    if (!canRead) {
      throw new ForbiddenException("当前账号无权查看该费用报销单的风控摘要");
    }

    const [project, lines, attachments, duplicateRadar] = await Promise.all([
      claim.projectId
        ? this.prisma.project.findUnique({ where: { id: claim.projectId }, select: { name: true } })
        : Promise.resolve(null),
      this.prisma.expenseClaimLine.findMany({
        where: { expenseClaimId: claim.id },
        select: { evidenceType: true, receiptCount: true, noEvidenceReason: true }
      }),
      this.prisma.expenseClaimAttachment.findMany({
        where: { expenseClaimId: claim.id, removedAt: null },
        select: { id: true, category: true }
      }),
      this.duplicateRadar.check(actorUserId, { businessType: "expense_claim", businessId: claim.id })
    ]);

    const hasMissingReceiptLines = lines.some((l) => l.evidenceType === "none" || l.receiptCount === 0);
    const counterparty = buildCounterparty({
      name: claim.payeeNameSnapshot ?? claim.applicantNameSnapshot ?? null,
      accountName: claim.payeeAccountNameSnapshot ?? null,
      bankName: claim.payeeBankNameSnapshot ?? null,
      bankAccount: claim.payeeBankAccountSnapshot ?? null
    });

    const flags: RiskSummaryFlag[] = [];
    if (attachments.length === 0) {
      flags.push({
        code: "missing_invoice",
        level: "warning",
        title: "暂未上传发票或报销凭证附件",
        detail: "请核对费用真实性或要求补充票据原件"
      });
    } else if (hasMissingReceiptLines) {
      flags.push({
        code: "partial_receipts",
        level: "warning",
        title: "存在无票据明细项",
        detail: "部分报销明细标注为无票/待补票，请审阅说明原因"
      });
    }
    if (counterparty?.bankNameMismatch) {
      flags.push({
        code: "bank_account_mismatch",
        level: "warning",
        title: "收款户名与报销收款人不一致",
        detail: `收款人「${counterparty.name}」与银行户名「${counterparty.accountName}」不一致，请核实代收说明`
      });
    }
    if (duplicateRadar.hasDuplicates) {
      flags.push({
        code: "duplicate_warning",
        level: "warning",
        title: `防重雷达提示 ${duplicateRadar.fileHashMatches.length + duplicateRadar.nearDuplicateMatches.length} 项疑似重复票据/报销`,
        detail: "请点击下方关联单号核对，避免同一张票据重复报销"
      });
    }

    const netPayable = claim.companyPayableAmountCents > 0n
      ? claim.companyPayableAmountCents
      : (claim.requestedAmountCents > claim.loanOffsetAmountCents
        ? claim.requestedAmountCents - claim.loanOffsetAmountCents
        : 0n);

    return {
      businessType: "expense_claim",
      businessId: claim.id,
      businessCode: claim.code,
      title: claim.reason || "费用与报销单",
      projectName: project?.name ?? claim.companyEntityNameSnapshot ?? null,
      amountCents: claim.requestedAmountCents.toString(),
      amountLabel: "本次申报金额",
      metrics: [
        { key: "loan_offset", label: "借款冲抵", valueCents: claim.loanOffsetAmountCents.toString() },
        { key: "company_payable", label: "公司应付净额", valueCents: netPayable.toString() },
        { key: "funded", label: "已实付金额", valueCents: claim.fundedAmountCents.toString() },
        { key: "line_count", label: "费用明细", valueText: `${lines.length} 笔 · ${attachments.length} 份附件` }
      ],
      progress: netPayable > 0n && claim.fundedAmountCents > 0n
        ? {
            label: "实付完成进度",
            currentCents: claim.fundedAmountCents.toString(),
            totalCents: netPayable.toString(),
            percent: calcPercent(claim.fundedAmountCents, netPayable),
            tone: claim.fundedAmountCents >= netPayable ? "success" : "default"
          }
        : null,
      completeness: {
        archiveStatus: "not_required",
        archiveLabel: "审批完自动留存电子审批单",
        invoiceStatus: attachments.length === 0 ? "missing" : hasMissingReceiptLines ? "partial" : "complete",
        invoiceLabel: attachments.length === 0 ? "未附票据附件" : hasMissingReceiptLines ? `已附 ${attachments.length} 份（含无票项）` : `已附 ${attachments.length} 份票据`
      },
      counterparty,
      riskFlags: flags,
      overallRiskLevel: overallRiskOf(flags, duplicateRadar.hasDuplicates),
      duplicateRadar
    };
  }
}
