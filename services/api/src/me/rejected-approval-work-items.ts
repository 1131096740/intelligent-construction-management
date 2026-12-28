import { formatMoneyCentsAsPlainYuan } from "../money/decimal-money";
import {
  resolveActorNameFromRejectionLog,
  resolveRejectionNodeName
} from "../approval/latest-approval-rejection";
import { isRetiredProjectEmployeeLoan } from "../project-expense/project-employee-loan-retirement";
import { PrismaService } from "../database/prisma.service";
import type { WorkItem } from "./me.service";
import { workItemNoticeAt } from "./work-item-notice-order";

const REJECTED_STATUSES = ["rejected", "returned", "returned_to_applicant"] as const;
const REJECTION_LOG_ACTIONS = ["reject", "return_to_applicant"] as const;
const SUPPORTED_BUSINESS_TYPES = [
  "expense_claim",
  "contract_version",
  "settlement",
  "payment_request",
  "project_fund_plan",
  "spot_procurement_version",
  "spot_procurement_payment",
  "project_expense_request",
  "company_transfer",
  "fund_execution_case",
  "external_contract_application",
  "temporary_contract_advance",
  "temporary_contract_advance_expense_conversion",
  "contract_work_completion",
  "project_financing_quota",
  "project_settlement_exception_quota",
  "registered_principal_return",
  "fund_account_balance_registration",
  "actual_purchase_batch_correction",
  "outbound_loan",
  "outbound_loan_write_off"
] as const;

type SupportedBusinessType = (typeof SUPPORTED_BUSINESS_TYPES)[number];

interface ResolvedRejectedBusiness {
  businessId: string;
  businessCode: string;
  title: string;
  summary?: string | null;
  payerName?: string | null;
  payeeName?: string | null;
  applicantName?: string | null;
  handlerName?: string | null;
  submittedAt?: string | null;
  projectId: string | null;
  projectName?: string;
  amountText: string;
  targetPath: string;
  canResubmit: boolean;
}

function extractTransferPartyName(frozenParties: unknown, side: "source" | "destination"): string | null {
  if (!frozenParties || typeof frozenParties !== "object" || Array.isArray(frozenParties)) {
    return null;
  }
  const parties = frozenParties as Record<string, unknown>;
  const rawNested = side === "source"
    ? (parties.sourceCompany ?? parties.source ?? parties.fromCompany)
    : (parties.destinationCompany ?? parties.destination ?? parties.toCompany);
  const nested =
    rawNested && typeof rawNested === "object" && !Array.isArray(rawNested)
      ? (rawNested as Record<string, unknown>)
      : null;
  const nestedName = typeof nested?.name === "string" ? nested.name.trim() : "";
  if (nestedName) return nestedName;
  const directKeys = side === "source"
    ? ["sourceCompanyName", "fromCompanyName"]
    : ["destinationCompanyName", "toCompanyName"];
  for (const key of directKeys) {
    const val = typeof parties[key] === "string" ? (parties[key] as string).trim() : "";
    if (val) return val;
  }
  return null;
}

function truncateComment(comment: string | null | undefined, maxLength = 42): string {
  const clean = (comment ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  return clean.length > maxLength ? `${clean.slice(0, maxLength)}…` : clean;
}

function formatAmount(cents: bigint | null | undefined): string {
  if (cents == null) return "金额待核对";
  return `${formatMoneyCentsAsPlainYuan(cents)} 元`;
}

function formatStayed(actedAt: Date, now: Date): string {
  const diffMs = Math.max(0, now.getTime() - actedAt.getTime());
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 60) return `已驳回 ${Math.max(1, minutes)} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `已驳回 ${hours} 小时`;
  const days = Math.floor(hours / 24);
  return `已驳回 ${days} 天`;
}

/**
 * 全站统一「被驳回待申请人修改」待办聚合器。
 * 覆盖费用报销、合同、结算、付款、零星采购/付款、项目支出、公司互转、资金执行：
 * 仅在「最新一轮审批被驳回/退回」且「原业务仍处于待修改/已驳回（未重提、未通过、未作废）」时产出，
 * 申请人修改重提后自动从首页待办消失。
 * （综合采购已由 generalRequestWorkItems 单独产出，避免重复。）
 */
export async function rejectedApprovalCorrectionWorkItems(
  prisma: PrismaService,
  userId: string,
  projectNameById: ReadonlyMap<string, string>,
  evaluatedAt: Date
): Promise<WorkItem[]> {
  if (
    typeof prisma.approvalInstance?.findMany !== "function" ||
    typeof prisma.approvalActionLog?.findMany !== "function"
  ) {
    return [];
  }

  const rawCandidateRounds = await prisma.approvalInstance.findMany({
    where: {
      applicantUserId: userId,
      status: { in: [...REJECTED_STATUSES] },
      flowType: { not: "formal_approval_evidence" },
      businessType: { in: [...SUPPORTED_BUSINESS_TYPES] }
    },
    orderBy: { updatedAt: "desc" },
    take: 80,
    select: {
      id: true,
      applicantUserId: true,
      flowType: true,
      businessType: true,
      businessId: true,
      status: true,
      currentNodeIndex: true,
      frozenNodes: true,
      createdAt: true,
      updatedAt: true
    }
  });
  const candidateRounds = rawCandidateRounds.filter(
    (round) =>
      round.applicantUserId === userId &&
      round.flowType !== "formal_approval_evidence" &&
      (REJECTED_STATUSES as readonly string[]).includes(round.status) &&
      (SUPPORTED_BUSINESS_TYPES as readonly string[]).includes(round.businessType)
  );
  if (!candidateRounds.length) {
    return [];
  }

  // 每个 (businessType, businessId) 仅保留最新的一条已驳回轮次，再批量校验是否已有更新的后续轮次。
  const latestRejectedByKey = new Map<string, (typeof candidateRounds)[number]>();
  for (const round of candidateRounds) {
    const key = `${round.businessType}:${round.businessId}`;
    const existing = latestRejectedByKey.get(key);
    if (
      !existing ||
      round.createdAt > existing.createdAt ||
      (round.createdAt.getTime() === existing.createdAt.getTime() && round.id > existing.id)
    ) {
      latestRejectedByKey.set(key, round);
    }
  }

  const keys = [...latestRejectedByKey.values()].map((round) => ({
    businessType: round.businessType,
    businessId: round.businessId
  }));
  const allRoundsForKeys = await prisma.approvalInstance.findMany({
    where: {
      flowType: { not: "formal_approval_evidence" },
      OR: keys
    },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      flowType: true,
      businessType: true,
      businessId: true,
      createdAt: true
    }
  });
  const sortedOverallRounds = [...allRoundsForKeys]
    .filter((round) => round.flowType !== "formal_approval_evidence")
    .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime() || right.id.localeCompare(left.id));
  const latestOverallIdByKey = new Map<string, string>();
  for (const round of sortedOverallRounds) {
    const key = `${round.businessType}:${round.businessId}`;
    if (!latestOverallIdByKey.has(key)) {
      latestOverallIdByKey.set(key, round.id);
    }
  }

  const activeRejectedRounds = [...latestRejectedByKey.entries()]
    .filter(([key, round]) => latestOverallIdByKey.get(key) === round.id)
    .map(([, round]) => round);
  if (!activeRejectedRounds.length) {
    return [];
  }

  const byType = new Map<SupportedBusinessType, string[]>();
  for (const round of activeRejectedRounds) {
    const list = byType.get(round.businessType as SupportedBusinessType) ?? [];
    list.push(round.businessId);
    byType.set(round.businessType as SupportedBusinessType, list);
  }

  const [resolvedMap, rejectionLogs] = await Promise.all([
    resolveUnresolvedBusinesses(prisma, userId, byType),
    prisma.approvalActionLog.findMany({
      where: {
        approvalInstanceId: { in: activeRejectedRounds.map((round) => round.id) },
        action: { in: [...REJECTION_LOG_ACTIONS] }
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: {
        id: true,
        approvalInstanceId: true,
        actorUserId: true,
        approvedRoleKey: true,
        action: true,
        comment: true,
        metadata: true,
        createdAt: true
      }
    })
  ]);

  if (!resolvedMap.size) {
    return [];
  }

  const logByInstanceId = new Map<string, (typeof rejectionLogs)[number]>();
  for (const log of rejectionLogs) {
    if (!logByInstanceId.has(log.approvalInstanceId)) {
      logByInstanceId.set(log.approvalInstanceId, log);
    }
  }

  const missingProjectIds = [...new Set(
    [...resolvedMap.values()]
      .map((entry) => entry.projectId)
      .filter((id): id is string => typeof id === "string" && id.length > 0 && !projectNameById.has(id))
  )];
  const actorIds = [
    ...new Set([
      ...[...logByInstanceId.values()].map((log) => log.actorUserId),
      ...activeRejectedRounds.map((round) => round.applicantUserId)
    ].filter((id): id is string => typeof id === "string" && id.length > 0))
  ];
  const [extraProjects, actors] = await Promise.all([
    missingProjectIds.length && typeof prisma.project?.findMany === "function"
      ? prisma.project.findMany({ where: { id: { in: missingProjectIds } }, select: { id: true, name: true } })
      : Promise.resolve([]),
    actorIds.length && typeof prisma.user?.findMany === "function"
      ? prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true } })
      : Promise.resolve([])
  ]);
  const extraProjectNames = new Map(extraProjects.map((project) => [project.id, project.name]));
  const actorNameById = new Map(actors.map((user) => [user.id, user.name]));

  const items: WorkItem[] = [];
  for (const round of activeRejectedRounds) {
    const key = `${round.businessType}:${round.businessId}`;
    const resolved = resolvedMap.get(key);
    if (!resolved) continue;
    const log = logByInstanceId.get(round.id);
    const actedAt = log?.createdAt ?? round.updatedAt;
    const nodeName = log
      ? resolveRejectionNodeName(round.frozenNodes, round.currentNodeIndex, log.approvedRoleKey)
      : "审批环节";
    const actorName = log ? resolveActorNameFromRejectionLog(log, actorNameById) : "审批人";
    const commentText = truncateComment(log?.comment);
    const currentNode = commentText
      ? `${nodeName}·${actorName}已驳回：${commentText}`
      : `${nodeName}·${actorName}已驳回`;
    const projectName = resolved.projectId
      ? (projectNameById.get(resolved.projectId) ?? extraProjectNames.get(resolved.projectId) ?? "所属项目")
      : (resolved.projectName ?? "公司日常");

    const roundApplicantName = actorNameById.get(round.applicantUserId) ?? null;
    const resolvedApplicantName = resolved.applicantName ?? roundApplicantName ?? undefined;
    const resolvedHandlerName = resolved.handlerName ?? roundApplicantName ?? resolved.applicantName ?? null;
    const resolvedSubmittedAt =
      resolved.submittedAt ??
      (round.createdAt instanceof Date ? round.createdAt.toISOString() : actedAt.toISOString());

    const pendingOwnerName =
      (resolvedHandlerName && resolvedHandlerName !== "经办人" ? resolvedHandlerName : null) ??
      (resolvedApplicantName && resolvedApplicantName !== "经办人" ? resolvedApplicantName : null);

    items.push({
      id: `rejected-approval:${round.id}`,
      noticeKey: `rejected-approval:${round.id}`,
      [workItemNoticeAt]: actedAt,
      submittedAt: resolvedSubmittedAt,
      type: "draft",
      actionGroup: "supplement",
      title: `【已驳回】${resolved.title}`,
      summary: resolved.summary ?? resolved.title,
      payerName: resolved.payerName ?? null,
      payeeName: resolved.payeeName ?? null,
      applicantName: resolvedApplicantName,
      handlerName: resolvedHandlerName,
      projectName,
      projectId: resolved.projectId ?? undefined,
      businessCode: resolved.businessCode,
      businessType: round.businessType,
      businessId: resolved.businessId,
      amountText: resolved.amountText,
      currentNode,
      currentHandlerNames: pendingOwnerName ? [pendingOwnerName] : [],
      currentHandlerMode: "single",
      currentHandlerSubtitle: `${nodeName}已驳回`,
      stayedText: formatStayed(actedAt, evaluatedAt),
      nextAction: resolved.canResubmit ? "查看驳回意见并修改重提" : "查看驳回意见",
      targetPath: resolved.targetPath,
      tone: "danger"
    });
  }

  return items.sort((left, right) => {
    const rightTime = right[workItemNoticeAt]?.getTime() ?? 0;
    const leftTime = left[workItemNoticeAt]?.getTime() ?? 0;
    return rightTime - leftTime || left.id.localeCompare(right.id);
  });
}

async function resolveUnresolvedBusinesses(
  prisma: PrismaService,
  userId: string,
  byType: ReadonlyMap<SupportedBusinessType, string[]>
): Promise<Map<string, ResolvedRejectedBusiness>> {
  const result = new Map<string, ResolvedRejectedBusiness>();
  const expenseIds = byType.get("expense_claim") ?? [];
  const contractVersionIds = byType.get("contract_version") ?? [];
  const settlementIds = byType.get("settlement") ?? [];
  const paymentIds = byType.get("payment_request") ?? [];
  const paymentPlanIds = byType.get("project_fund_plan") ?? [];
  const spotVersionIds = byType.get("spot_procurement_version") ?? [];
  const spotPaymentIds = byType.get("spot_procurement_payment") ?? [];
  const projectExpenseIds = byType.get("project_expense_request") ?? [];
  const transferIds = byType.get("company_transfer") ?? [];
  const fundCaseKeys = byType.get("fund_execution_case") ?? [];
  const externalContractIds = byType.get("external_contract_application") ?? [];
  const tempAdvanceIds = byType.get("temporary_contract_advance") ?? [];
  const tempConversionIds = byType.get("temporary_contract_advance_expense_conversion") ?? [];
  const completionIds = byType.get("contract_work_completion") ?? [];
  const financingQuotaIds = byType.get("project_financing_quota") ?? [];
  const settlementQuotaIds = byType.get("project_settlement_exception_quota") ?? [];
  const principalReturnIds = byType.get("registered_principal_return") ?? [];
  const fundBalanceRegIds = byType.get("fund_account_balance_registration") ?? [];
  const batchCorrectionIds = byType.get("actual_purchase_batch_correction") ?? [];
  const outboundLoanIds = byType.get("outbound_loan") ?? [];
  const outboundLoanWriteOffIds = byType.get("outbound_loan_write_off") ?? [];

  const [
    claims,
    contractVersions,
    settlements,
    payments,
    paymentPlans,
    spotVersions,
    spotPayments,
    projectExpenses,
    transfers,
    fundCases,
    externalApps,
    tempAdvances,
    tempConversions,
    completions,
    financingQuotas,
    settlementQuotas,
    principalReturns,
    fundBalanceRegs,
    batchCorrections,
    outboundLoans,
    outboundLoanWriteOffs
  ] = await Promise.all([
    expenseIds.length && typeof prisma.expenseClaim?.findMany === "function"
      ? prisma.expenseClaim.findMany({
          where: {
            id: { in: expenseIds },
            voidedAt: null,
            status: { in: ["draft", "rejected"] }
          },
          select: {
            id: true,
            code: true,
            claimType: true,
            status: true,
            projectId: true,
            reason: true,
            handledByUserId: true,
            handledByNameSnapshot: true,
            applicantUserId: true,
            applicantNameSnapshot: true,
            paymentSubject: true,
            paymentSubjectNameSnapshot: true,
            loanFundingChannel: true,
            companyEntityNameSnapshot: true,
            payeeNameSnapshot: true,
            submittedAt: true,
            createdAt: true,
            requestedAmountCents: true,
            voidedAt: true
          }
        })
      : Promise.resolve([]),
    contractVersionIds.length && typeof prisma.contractVersion?.findMany === "function"
      ? prisma.contractVersion.findMany({
          where: {
            id: { in: contractVersionIds },
            status: { in: ["draft", "rejected", "approval_rejected"] }
          },
          select: {
            id: true,
            contractId: true,
            status: true,
            amountCents: true,
            signingSubjectType: true,
            companyEntityNameSnapshot: true,
            affiliateNameSnapshot: true
          }
        })
      : Promise.resolve([]),
    settlementIds.length && typeof prisma.settlement?.findMany === "function"
      ? prisma.settlement.findMany({
          where: {
            id: { in: settlementIds },
            status: { in: ["draft", "rejected", "approval_rejected"] }
          },
          select: {
            id: true,
            code: true,
            projectId: true,
            contractId: true,
            periodLabel: true,
            status: true,
            amountCents: true
          }
        })
      : Promise.resolve([]),
    paymentIds.length && typeof prisma.paymentRequest?.findMany === "function"
      ? prisma.paymentRequest.findMany({
          where: {
            id: { in: paymentIds },
            status: { in: ["draft", "rejected", "approval_rejected"] }
          },
          select: {
            id: true,
            code: true,
            projectId: true,
            contractId: true,
            affiliateContractFactId: true,
            paymentMatter: true,
            amountCalculationExplanation: true,
            status: true,
            requestedAmountCents: true
          }
        })
      : Promise.resolve([]),
    paymentPlanIds.length && typeof prisma.paymentPlan?.findMany === "function"
      ? prisma.paymentPlan.findMany({
          where: {
            id: { in: paymentPlanIds },
            status: "rejected"
          },
          select: {
            id: true,
            code: true,
            projectId: true,
            title: true,
            periodStartDate: true,
            periodEndDate: true,
            ourCompanyTotalCents: true,
            affiliateTotalCents: true,
            itemCount: true,
            status: true
          }
        })
      : Promise.resolve([]),
    spotVersionIds.length && typeof prisma.spotProcurementVersion?.findMany === "function"
      ? prisma.spotProcurementVersion.findMany({
          where: { id: { in: spotVersionIds } },
          select: {
            id: true,
            procurementId: true,
            reason: true,
            note: true,
            supplierNameSnapshot: true,
            applicationNameSnapshot: true,
            purchaserNameSnapshot: true,
            totalAmountCents: true
          }
        })
      : Promise.resolve([]),
    spotPaymentIds.length && typeof prisma.spotProcurementPayment?.findMany === "function"
      ? prisma.spotProcurementPayment.findMany({
          where: { id: { in: spotPaymentIds }, status: { in: ["draft", "rejected"] } },
          select: {
            id: true,
            code: true,
            projectId: true,
            procurementId: true,
            status: true,
            settlementAmountCents: true,
            payerCompanyNameSnapshot: true,
            payerAccountKind: true,
            originalDebtorCompanyName: true,
            payeeNameSnapshot: true
          }
        })
      : Promise.resolve([]),
    projectExpenseIds.length && typeof prisma.projectExpenseRequest?.findMany === "function"
      ? prisma.projectExpenseRequest.findMany({
          where: { id: { in: projectExpenseIds }, status: { in: ["draft", "rejected"] } },
          select: {
            id: true,
            code: true,
            projectId: true,
            expenseType: true,
            expenseSubtype: true,
            paymentSubject: true,
            counterpartyName: true,
            status: true,
            requestedAmountCents: true
          }
        })
      : Promise.resolve([]),
    transferIds.length && typeof prisma.companyTransfer?.findMany === "function"
      ? prisma.companyTransfer.findMany({
          where: { id: { in: transferIds }, status: { in: ["draft", "rejected", "returned"] } },
          select: {
            id: true,
            code: true,
            reason: true,
            status: true,
            amountCents: true,
            frozenParties: true,
            sourceProjectId: true
          }
        })
      : Promise.resolve([]),
    fundCaseKeys.length && typeof prisma.fundExecutionCase?.findMany === "function"
      ? prisma.fundExecutionCase.findMany({
          where: { caseKey: { in: fundCaseKeys } },
          orderBy: [{ revision: "desc" }],
          select: {
            id: true,
            caseKey: true,
            status: true,
            reason: true
          }
        })
      : Promise.resolve([]),
    externalContractIds.length && typeof prisma.externalContractApplication?.findMany === "function"
      ? prisma.externalContractApplication.findMany({
          where: {
            id: { in: externalContractIds },
            status: { in: ["draft", "rejected", "returned", "returned_for_revision"] }
          },
          select: {
            id: true,
            projectId: true,
            applicationCode: true,
            applicationType: true,
            contractName: true,
            affiliateNameSnapshot: true,
            companyEntityNameSnapshot: true,
            counterpartyName: true,
            amountCents: true,
            status: true
          }
        })
      : Promise.resolve([]),
    tempAdvanceIds.length && typeof prisma.temporaryContractAdvance?.findMany === "function"
      ? prisma.temporaryContractAdvance.findMany({
          where: {
            id: { in: tempAdvanceIds },
            status: { in: ["draft", "rejected", "returned", "returned_for_revision"] }
          },
          select: {
            id: true,
            code: true,
            projectId: true,
            payerCompanyNameSnapshot: true,
            payeeNameSnapshot: true,
            expectedContractSummary: true,
            urgencyReason: true,
            requestedAmountCents: true,
            status: true
          }
        })
      : Promise.resolve([]),
    tempConversionIds.length && typeof prisma.temporaryContractAdvanceExpenseConversion?.findMany === "function"
      ? prisma.temporaryContractAdvanceExpenseConversion.findMany({
          where: {
            id: { in: tempConversionIds },
            status: { in: ["draft", "rejected", "returned", "returned_for_revision"] }
          },
          select: {
            id: true,
            code: true,
            amountCents: true,
            status: true,
            advance: {
              select: { id: true, projectId: true, code: true, payerCompanyNameSnapshot: true, payeeNameSnapshot: true }
            }
          }
        })
      : Promise.resolve([]),
    completionIds.length && typeof prisma.contractWorkCompletion?.findMany === "function"
      ? prisma.contractWorkCompletion.findMany({
          where: {
            id: { in: completionIds },
            status: { in: ["draft", "rejected", "returned"] }
          },
          select: {
            id: true,
            contractVersionId: true,
            work: true,
            amountYuan: true,
            status: true
          }
        })
      : Promise.resolve([]),
    financingQuotaIds.length && typeof prisma.projectFinancingQuota?.findMany === "function"
      ? prisma.projectFinancingQuota.findMany({
          where: {
            id: { in: financingQuotaIds },
            status: { in: ["draft", "rejected", "returned"] }
          },
          select: {
            id: true,
            projectId: true,
            amountCents: true,
            reason: true,
            status: true
          }
        })
      : Promise.resolve([]),
    settlementQuotaIds.length && typeof prisma.projectSettlementExceptionQuota?.findMany === "function"
      ? prisma.projectSettlementExceptionQuota.findMany({
          where: {
            id: { in: settlementQuotaIds },
            status: { in: ["draft", "rejected", "returned"] }
          },
          select: {
            id: true,
            projectId: true,
            amountCents: true,
            reason: true,
            status: true
          }
        })
      : Promise.resolve([]),
    principalReturnIds.length && typeof prisma.registeredPrincipalReturnApplication?.findMany === "function"
      ? prisma.registeredPrincipalReturnApplication.findMany({
          where: {
            id: { in: principalReturnIds },
            status: { in: ["draft", "rejected", "returned"] }
          },
          select: {
            id: true,
            projectId: true,
            contributorName: true,
            requestedYuan: true,
            status: true
          }
        })
      : Promise.resolve([]),
    fundBalanceRegIds.length && typeof prisma.fundAccountBalanceRegistration?.findMany === "function"
      ? prisma.fundAccountBalanceRegistration.findMany({
          where: {
            id: { in: fundBalanceRegIds },
            status: { in: ["draft", "rejected", "returned"] }
          },
          select: {
            id: true,
            balanceYuan: true,
            reason: true,
            status: true
          }
        })
      : Promise.resolve([]),
    batchCorrectionIds.length && typeof prisma.actualPurchaseBatchCorrection?.findMany === "function"
      ? prisma.actualPurchaseBatchCorrection.findMany({
          where: {
            id: { in: batchCorrectionIds },
            status: { in: ["draft", "rejected", "returned"] }
          },
          select: {
            id: true,
            batchId: true,
            correctedTotalAmountCents: true,
            reason: true,
            status: true,
            batch: {
              select: { id: true, projectId: true, supplierName: true }
            }
          }
        })
      : Promise.resolve([]),
    outboundLoanIds.length && typeof prisma.outboundLoan?.findMany === "function"
      ? prisma.outboundLoan.findMany({
          where: {
            id: { in: outboundLoanIds },
            entryMode: "approval",
            status: { in: ["rejected", "returned"] }
          },
          select: {
            id: true,
            code: true,
            status: true,
            borrowerNameSnapshot: true,
            accountNameSnapshot: true,
            fundingChannel: true,
            preferredFundingChannel: true,
            externalChannelLabel: true,
            projectId: true,
            projectNameSnapshot: true,
            amountYuan: true
          }
        })
      : Promise.resolve([]),
    outboundLoanWriteOffIds.length &&
    typeof prisma.outboundLoanWriteOff?.findMany === "function"
      ? prisma.outboundLoanWriteOff.findMany({
          where: {
            id: { in: outboundLoanWriteOffIds },
            status: { in: ["draft", "rejected", "returned"] }
          },
          select: {
            id: true,
            code: true,
            status: true,
            borrowerNameSnapshot: true,
            fundingChannel: true,
            sourceCompanyEntity: { select: { name: true } },
            projectId: true,
            projectNameSnapshot: true,
            amountYuan: true
          }
        })
      : Promise.resolve([])
  ]);

  const completionVersionIds = [...new Set(completions.map((item) => item.contractVersionId))];
  const completionVersions = completionVersionIds.length && typeof prisma.contractVersion?.findMany === "function"
    ? await prisma.contractVersion.findMany({
        where: { id: { in: completionVersionIds } },
        select: { id: true, contractId: true }
      })
    : [];
  const completionContractByVersionId = new Map(completionVersions.map((v) => [v.id, v.contractId]));

  const contractIds = [...new Set([
    ...contractVersions.map((v) => v.contractId),
    ...completionVersions.map((v) => v.contractId),
    ...settlements.map((s) => s.contractId),
    ...payments.map((p) => p.contractId).filter((id): id is string => typeof id === "string" && id.length > 0)
  ])];
  const spotProcurementIds = [...new Set([
    ...spotVersions.map((v) => v.procurementId),
    ...spotPayments.map((p) => p.procurementId)
  ])];
  const affiliateFactIds = [...new Set(
    payments
      .filter((p) => !p.contractId && typeof p.affiliateContractFactId === "string" && p.affiliateContractFactId.length > 0)
      .map((p) => p.affiliateContractFactId!)
  )];
  const [contracts, spotProcurements, affiliateFacts] = await Promise.all([
    contractIds.length && typeof prisma.contract?.findMany === "function"
      ? prisma.contract.findMany({
          where: { id: { in: contractIds }, voidedAt: null },
          select: { id: true, projectId: true, code: true, temporaryCode: true, name: true, counterparty: true, companyEntityName: true }
        })
      : Promise.resolve([]),
    spotProcurementIds.length && typeof prisma.spotProcurement?.findMany === "function"
      ? prisma.spotProcurement.findMany({
          where: { id: { in: spotProcurementIds } },
          select: { id: true, projectId: true, code: true, status: true, supplierNameSnapshot: true }
        })
      : Promise.resolve([]),
    affiliateFactIds.length && typeof prisma.projectAffiliateContractFact?.findMany === "function"
      ? prisma.projectAffiliateContractFact.findMany({
          where: { id: { in: affiliateFactIds } },
          select: { id: true, externalContractReference: true, counterpartyName: true, affiliateNameSnapshot: true }
        })
      : Promise.resolve([])
  ]);
  const contractById = new Map(contracts.map((c) => [c.id, c]));
  const spotById = new Map(spotProcurements.map((s) => [s.id, s]));
  const affiliateFactById = new Map(affiliateFacts.map((f) => [f.id, f]));

  for (const claim of claims) {
    if (!["draft", "rejected"].includes(claim.status) || claim.voidedAt) continue;
    if (claim.handledByUserId !== userId && claim.applicantUserId !== userId) continue;
    const prefix =
      claim.claimType === "loan"
        ? "暂支备用金"
        : claim.claimType === "incidental_expense"
          ? "零星费用"
          : "费用报销";
    const applicantName = claim.applicantNameSnapshot?.trim() || null;
    const payerName =
      claim.paymentSubjectNameSnapshot?.trim() ||
      (claim.paymentSubject === "public_cash" || claim.loanFundingChannel === "public_cash"
        ? "公共现金"
        : claim.companyEntityNameSnapshot?.trim() || null);
    const payeeName =
      claim.payeeNameSnapshot?.trim() ||
      (claim.claimType === "reimbursement" || claim.claimType === "loan" ? applicantName : null);
    result.set(`expense_claim:${claim.id}`, {
      businessId: claim.id,
      businessCode: claim.code,
      title: `${prefix}：${claim.reason || claim.code}`,
      summary: claim.reason?.trim() || claim.code,
      payerName,
      payeeName,
      applicantName,
      handlerName: claim.handledByNameSnapshot?.trim() || applicantName,
      submittedAt: (claim.submittedAt ?? claim.createdAt) instanceof Date
        ? (claim.submittedAt ?? claim.createdAt)!.toISOString()
        : null,
      projectId: claim.projectId,
      amountText: formatAmount(claim.requestedAmountCents),
      targetPath: `/费用与报销/${encodeURIComponent(claim.id)}`,
      canResubmit: claim.status === "draft"
    });
  }

  for (const version of contractVersions) {
    if (!["draft", "rejected", "approval_rejected"].includes(version.status)) continue;
    const contract = contractById.get(version.contractId);
    if (!contract) continue;
    const code = contract.code ?? contract.temporaryCode ?? contract.id;
    const payerName =
      version.signingSubjectType === "affiliate" || version.signingSubjectType === "upward"
        ? (version.affiliateNameSnapshot?.trim() || contract.companyEntityName?.trim() || version.companyEntityNameSnapshot?.trim() || null)
        : (contract.companyEntityName?.trim() || version.companyEntityNameSnapshot?.trim() || null);
    result.set(`contract_version:${version.id}`, {
      businessId: version.id,
      businessCode: code,
      title: `合同审批：${contract.name}`,
      summary: contract.name,
      payerName,
      payeeName: contract.counterparty?.trim() || null,
      projectId: contract.projectId,
      amountText: formatAmount(version.amountCents),
      targetPath: `/合同管理/${encodeURIComponent(code)}`,
      canResubmit: version.status === "draft"
    });
  }

  for (const settlement of settlements) {
    if (!["draft", "rejected", "approval_rejected"].includes(settlement.status)) continue;
    const contract = contractById.get(settlement.contractId);
    result.set(`settlement:${settlement.id}`, {
      businessId: settlement.id,
      businessCode: settlement.code,
      title: `结算审批：${contract?.name ?? settlement.periodLabel}`,
      summary: [contract?.name?.trim(), settlement.periodLabel?.trim()].filter(Boolean).join(" · ") || settlement.periodLabel,
      payerName: contract?.companyEntityName?.trim() || null,
      payeeName: contract?.counterparty?.trim() || null,
      projectId: settlement.projectId,
      amountText: formatAmount(settlement.amountCents),
      targetPath: `/结算管理/${encodeURIComponent(settlement.code)}`,
      canResubmit: settlement.status === "draft"
    });
  }

  for (const payment of payments) {
    if (!["draft", "rejected", "approval_rejected"].includes(payment.status)) continue;
    const contract = payment.contractId ? contractById.get(payment.contractId) : undefined;
    const affiliateFact = !contract && payment.affiliateContractFactId
      ? affiliateFactById.get(payment.affiliateContractFactId)
      : undefined;
    const matter = payment.paymentMatter?.trim() || payment.amountCalculationExplanation?.trim() || null;
    const contractLabel = contract?.name?.trim() || affiliateFact?.externalContractReference?.trim() || null;
    result.set(`payment_request:${payment.id}`, {
      businessId: payment.id,
      businessCode: payment.code,
      title: `付款审批：${contractLabel ?? payment.code}`,
      summary: [contractLabel, matter].filter(Boolean).join(" · ") || contractLabel || payment.code,
      payerName: contract?.companyEntityName?.trim() || affiliateFact?.affiliateNameSnapshot?.trim() || null,
      payeeName: contract?.counterparty?.trim() || affiliateFact?.counterpartyName?.trim() || null,
      projectId: payment.projectId,
      amountText: formatAmount(payment.requestedAmountCents),
      targetPath: `/付款管理/${encodeURIComponent(payment.code)}`,
      canResubmit: payment.status === "draft" || payment.status === "approval_rejected"
    });
  }

  for (const plan of paymentPlans) {
    if (plan.status !== "rejected") continue;
    const displayAmount = plan.ourCompanyTotalCents > 0n ? plan.ourCompanyTotalCents : plan.affiliateTotalCents;
    result.set(`project_fund_plan:${plan.id}`, {
      businessId: plan.id,
      businessCode: plan.code,
      title: `项目资金计划：${plan.title}`,
      summary: `${plan.periodStartDate}~${plan.periodEndDate} · 共 ${plan.itemCount} 笔明细`,
      payeeName: null,
      projectId: plan.projectId,
      amountText: formatAmount(displayAmount),
      targetPath: `/项目资金计划/${encodeURIComponent(plan.id)}`,
      canResubmit: true
    });
  }

  for (const version of spotVersions) {
    const procurement = spotById.get(version.procurementId);
    if (!procurement || !["draft", "rejected"].includes(procurement.status)) continue;
    const spotSummary = version.reason?.trim() || version.note?.trim() || version.supplierNameSnapshot?.trim() || procurement.supplierNameSnapshot?.trim() || procurement.code;
    result.set(`spot_procurement_version:${version.id}`, {
      businessId: procurement.id,
      businessCode: procurement.code,
      title: version.reason?.trim() ? `零星采购：${version.reason.trim()}` : `零星采购：${procurement.code}`,
      summary: spotSummary,
      payeeName: version.supplierNameSnapshot?.trim() || procurement.supplierNameSnapshot?.trim() || null,
      applicantName: version.applicationNameSnapshot?.trim() || null,
      handlerName: version.purchaserNameSnapshot?.trim() || version.applicationNameSnapshot?.trim() || null,
      projectId: procurement.projectId,
      amountText: version.totalAmountCents != null ? formatAmount(version.totalAmountCents) : "待确定",
      targetPath: `/零星采购/${encodeURIComponent(procurement.id)}`,
      canResubmit: procurement.status === "draft"
    });
  }

  for (const payment of spotPayments) {
    if (!["draft", "rejected"].includes(payment.status)) continue;
    const procurement = spotById.get(payment.procurementId);
    const payer =
      payment.payerCompanyNameSnapshot?.trim() ||
      (payment.payerAccountKind === "public_cash"
        ? "公共现金"
        : payment.originalDebtorCompanyName?.trim() || null);
    const payee = payment.payeeNameSnapshot?.trim() || procurement?.supplierNameSnapshot?.trim() || null;
    result.set(`spot_procurement_payment:${payment.id}`, {
      businessId: payment.id,
      businessCode: payment.code,
      title: `零星材料付款：${payee || payment.code}`,
      summary: payee ? `零星材料付款（${payee}）` : payment.code,
      payerName: payer,
      payeeName: payee,
      projectId: payment.projectId,
      amountText: formatAmount(payment.settlementAmountCents),
      targetPath: `/零星材料付款/${encodeURIComponent(payment.id)}`,
      canResubmit: payment.status === "draft"
    });
  }

  for (const expense of projectExpenses) {
    if (isRetiredProjectEmployeeLoan(expense)) continue;
    const payer =
      expense.paymentSubject === "public_cash"
        ? "公共现金"
        : expense.paymentSubject === "company"
          ? null
          : expense.paymentSubject?.trim() || null;
    result.set(`project_expense_request:${expense.id}`, {
      businessId: expense.id,
      businessCode: expense.code,
      title: `项目支出：${expense.paymentSubject || expense.code}`,
      payerName: payer,
      payeeName: expense.counterpartyName?.trim() || null,
      projectId: expense.projectId,
      amountText: formatAmount(expense.requestedAmountCents),
      targetPath: `/项目支出/${encodeURIComponent(expense.projectId)}/${encodeURIComponent(expense.id)}`,
      canResubmit: expense.status === "draft"
    });
  }

  for (const transfer of transfers) {
    result.set(`company_transfer:${transfer.id}`, {
      businessId: transfer.id,
      businessCode: transfer.code,
      title: `公司互转：${transfer.reason || transfer.code}`,
      payerName: extractTransferPartyName(transfer.frozenParties, "source"),
      payeeName: extractTransferPartyName(transfer.frozenParties, "destination"),
      projectId: transfer.sourceProjectId,
      projectName: "公司资金互转",
      amountText: formatAmount(transfer.amountCents),
      targetPath: `/公司互转台账?transferId=${encodeURIComponent(transfer.id)}`,
      canResubmit: transfer.status !== "rejected"
    });
  }

  const latestFundCaseByKey = new Map<string, (typeof fundCases)[number]>();
  for (const item of fundCases) {
    if (!latestFundCaseByKey.has(item.caseKey)) {
      latestFundCaseByKey.set(item.caseKey, item);
    }
  }
  for (const [caseKey, item] of latestFundCaseByKey.entries()) {
    if (!["draft", "rejected", "returned", "submitted"].includes(item.status)) continue;
    result.set(`fund_execution_case:${caseKey}`, {
      businessId: caseKey,
      businessCode: "资金执行申请",
      title: `资金执行：${item.reason || "待修改资金执行申请"}`,
      projectId: null,
      projectName: "公司资金执行",
      amountText: "详见资金执行单",
      targetPath: `/资金执行案件?recordId=${encodeURIComponent(caseKey)}`,
      canResubmit: item.status !== "rejected"
    });
  }

  for (const app of externalApps) {
    if (!["draft", "rejected", "returned", "returned_for_revision"].includes(app.status)) continue;
    const typeLabel = app.applicationType === "outside" ? "表外合同" : "对上合同";
    result.set(`external_contract_application:${app.id}`, {
      businessId: app.id,
      businessCode: app.applicationCode,
      title: `${typeLabel}：${app.contractName}`,
      summary: app.contractName,
      payerName: app.affiliateNameSnapshot?.trim() || app.companyEntityNameSnapshot?.trim() || null,
      payeeName: app.counterpartyName?.trim() || null,
      projectId: app.projectId,
      amountText: app.amountCents != null ? formatAmount(app.amountCents) : "无固定总价",
      targetPath: `/合同工作台/表外对上/${encodeURIComponent(app.id)}`,
      canResubmit: app.status !== "rejected"
    });
  }

  for (const advance of tempAdvances) {
    if (!["draft", "rejected", "returned", "returned_for_revision"].includes(advance.status)) continue;
    result.set(`temporary_contract_advance:${advance.id}`, {
      businessId: advance.id,
      businessCode: advance.code,
      title: `待补合同暂付款：${advance.payeeNameSnapshot}`,
      summary: [advance.expectedContractSummary?.trim(), advance.urgencyReason?.trim()].filter(Boolean).join(" · ") || advance.payeeNameSnapshot,
      payerName: advance.payerCompanyNameSnapshot?.trim() || null,
      payeeName: advance.payeeNameSnapshot?.trim() || null,
      projectId: advance.projectId,
      amountText: formatAmount(advance.requestedAmountCents),
      targetPath: `/待补合同暂付款/${encodeURIComponent(advance.id)}`,
      canResubmit: advance.status !== "rejected"
    });
  }

  for (const conversion of tempConversions) {
    if (!["draft", "rejected", "returned", "returned_for_revision"].includes(conversion.status)) continue;
    result.set(`temporary_contract_advance_expense_conversion:${conversion.id}`, {
      businessId: conversion.id,
      businessCode: conversion.code,
      title: `暂付款转无合同费用：${conversion.advance.payeeNameSnapshot}`,
      payerName: conversion.advance.payerCompanyNameSnapshot?.trim() || null,
      payeeName: conversion.advance.payeeNameSnapshot?.trim() || null,
      projectId: conversion.advance.projectId,
      amountText: formatAmount(conversion.amountCents),
      targetPath: `/待补合同暂付款/${encodeURIComponent(conversion.advance.id)}`,
      canResubmit: conversion.status !== "rejected"
    });
  }

  for (const completion of completions) {
    if (!["draft", "rejected", "returned"].includes(completion.status)) continue;
    const contractId = completionContractByVersionId.get(completion.contractVersionId);
    const contract = contractId ? contractById.get(contractId) : undefined;
    const code = contract?.code ?? contract?.temporaryCode ?? completion.id;
    result.set(`contract_work_completion:${completion.id}`, {
      businessId: completion.id,
      businessCode: code,
      title: `履约确认：${completion.work}`,
      payerName: contract?.companyEntityName?.trim() || null,
      payeeName: contract?.counterparty?.trim() || null,
      projectId: contract?.projectId ?? null,
      amountText: `${completion.amountYuan.toFixed(2)} 元`,
      targetPath: contract?.code ? `/合同管理/${encodeURIComponent(contract.code)}` : "/合同工作台",
      canResubmit: completion.status !== "rejected"
    });
  }

  for (const quota of financingQuotas) {
    if (!["draft", "rejected", "returned"].includes(quota.status)) continue;
    result.set(`project_financing_quota:${quota.id}`, {
      businessId: quota.id,
      businessCode: "项目融资额度",
      title: `项目融资额度：${quota.reason || "临时融资额度申请"}`,
      projectId: quota.projectId,
      amountText: formatAmount(quota.amountCents),
      targetPath: `/项目经营?projectId=${encodeURIComponent(quota.projectId)}`,
      canResubmit: quota.status !== "rejected"
    });
  }

  for (const quota of settlementQuotas) {
    if (!["draft", "rejected", "returned"].includes(quota.status)) continue;
    result.set(`project_settlement_exception_quota:${quota.id}`, {
      businessId: quota.id,
      businessCode: "超结算例外额度",
      title: `超结算例外额度：${quota.reason || "超结算付款例外额度"}`,
      projectId: quota.projectId,
      amountText: formatAmount(quota.amountCents),
      targetPath: `/项目经营?projectId=${encodeURIComponent(quota.projectId)}`,
      canResubmit: quota.status !== "rejected"
    });
  }

  for (const application of principalReturns) {
    if (!["draft", "rejected", "returned"].includes(application.status)) continue;
    result.set(`registered_principal_return:${application.id}`, {
      businessId: application.id,
      businessCode: "垫资本金归还",
      title: `垫资本金归还：${application.contributorName}`,
      payeeName: application.contributorName?.trim() || null,
      projectId: application.projectId,
      projectName: "公司资金账户",
      amountText: `¥${application.requestedYuan.toFixed(4)}`,
      targetPath: `/垫资本金归还/${encodeURIComponent(application.id)}`,
      canResubmit: application.status !== "rejected"
    });
  }

  for (const reg of fundBalanceRegs) {
    if (!["draft", "rejected", "returned"].includes(reg.status)) continue;
    result.set(`fund_account_balance_registration:${reg.id}`, {
      businessId: reg.id,
      businessCode: "余额核对更正",
      title: `余额核对更正：${reg.reason || "资金账户余额核对"}`,
      projectId: null,
      projectName: "公司资金账户",
      amountText: reg.balanceYuan == null ? "余额待核对" : `¥${reg.balanceYuan.toFixed(4)}`,
      targetPath: `/资金余额复核/${encodeURIComponent(reg.id)}`,
      canResubmit: reg.status !== "rejected"
    });
  }

  for (const correction of batchCorrections) {
    if (!["draft", "rejected", "returned"].includes(correction.status)) continue;
    result.set(`actual_purchase_batch_correction:${correction.id}`, {
      businessId: correction.id,
      businessCode: "实际采购更正",
      title: `实际采购更正：${correction.batch?.supplierName || correction.reason}`,
      payeeName: correction.batch?.supplierName?.trim() || null,
      projectId: correction.batch?.projectId ?? null,
      projectName: "公司日常",
      amountText: formatAmount(correction.correctedTotalAmountCents),
      targetPath: "/零星采购工作台",
      canResubmit: correction.status !== "rejected"
    });
  }

  for (const loan of outboundLoans) {
    if (!["rejected", "returned"].includes(loan.status)) continue;
    const payerName =
      loan.accountNameSnapshot?.trim() ||
      (loan.fundingChannel === "public_cash" || loan.preferredFundingChannel === "public_cash"
        ? "公共现金"
        : loan.externalChannelLabel?.trim() || null);
    result.set(`outbound_loan:${loan.id}`, {
      businessId: loan.id,
      businessCode: loan.code,
      title: `对外出借：${loan.borrowerNameSnapshot}`,
      payerName,
      payeeName: loan.borrowerNameSnapshot?.trim() || null,
      projectId: loan.projectId,
      projectName: loan.projectId ? (loan.projectNameSnapshot ?? undefined) : "公司层面出借",
      amountText: `¥${loan.amountYuan.toFixed(4)}`,
      targetPath: `/借款总台账/对外出借/${encodeURIComponent(loan.id)}`,
      canResubmit: true
    });
  }

  for (const writeOff of outboundLoanWriteOffs) {
    if (!["draft", "rejected", "returned"].includes(writeOff.status)) continue;
    const payerName =
      writeOff.fundingChannel === "public_cash"
        ? "公共现金"
        : ((writeOff as { sourceCompanyEntity?: { name?: string | null } | null }).sourceCompanyEntity?.name?.trim() || null);
    result.set(`outbound_loan_write_off:${writeOff.id}`, {
      businessId: writeOff.id,
      businessCode: writeOff.code,
      title: `坏账核销：${writeOff.borrowerNameSnapshot}`,
      payerName,
      payeeName: writeOff.borrowerNameSnapshot?.trim() || null,
      projectId: writeOff.projectId,
      projectName: writeOff.projectId
        ? (writeOff.projectNameSnapshot ?? undefined)
        : "公司日常坏账损失",
      amountText: `¥${writeOff.amountYuan.toFixed(4)}`,
      targetPath: `/借款总台账/坏账核销/${encodeURIComponent(writeOff.id)}`,
      canResubmit: writeOff.status !== "rejected"
    });
  }

  return result;
}
