import type { PrismaService } from "../database/prisma.service";
import type { WorkItem } from "./me.service";
import { workItemNoticeAt } from "./work-item-notice-order";

export type MyNotificationCategory =
  | "reminder"
  | "returned_or_voided"
  | "overdue"
  | "result";

export interface MyNotificationItem {
  id: string;
  category: MyNotificationCategory;
  categoryLabel: string;
  title: string;
  summary: string;
  actorName: string | null;
  eventAt: string;
  targetPath: string;
  actionLabel: string;
  businessType: string;
  businessCode: string | null;
  projectName: string | null;
}

export interface MyNotificationsResponse {
  generatedAt: string;
  counts: {
    total: number;
    reminder: number;
    returned_or_voided: number;
    overdue: number;
    result: number;
  };
  items: MyNotificationItem[];
}

const MAX_NOTIFICATIONS = 60;
const RESULT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const CATEGORY_LABELS: Record<MyNotificationCategory, string> = {
  reminder: "催办",
  returned_or_voided: "退回作废",
  overdue: "超期",
  result: "审批结果"
};

const APPROVED_RESULT_BUSINESS_TYPES = [
  "expense_claim",
  "incidental_expense",
  "contract_version",
  "settlement",
  "payment_request",
  "project_fund_plan",
  "spot_procurement_version",
  "spot_procurement_payment",
  "company_transfer",
  "external_contract_application",
  "temporary_contract_advance",
  "temporary_contract_advance_expense_conversion",
  "contract_work_completion",
  "registered_principal_return",
  "fund_account_balance_registration",
  "outbound_loan",
  "outbound_loan_write_off",
  "general_procurement"
] as const;

const RESULT_AUDIT_ACTION_DESCRIPTIONS: Record<string, string> = {
  "payment.execution.record": "财务已登记实际付款",
  "expense_claim.reimbursement.payment.record": "财务已登记费用实付",
  "incidental_expense.payment.record": "财务已登记零星费用实付",
  "expense_claim.loan.disbursement.record": "财务已登记借款放款",
  "spot_procurement.payment.execution.record": "财务已登记零星采购实付",
  "temporary_contract_advance.execution.record": "财务已登记暂付款实付",
  "outbound_loan.disbursement.execute": "财务已登记对外出借放款",
  "company_transfer.registered_execution": "财务已登记公司互转实付",
  "contract.archive.confirm": "合同归档已确认生效",
  "settlement.archive.confirm": "结算归档已确认生效",
  "external_contract_application.archive.confirm": "表外/对上合同归档已确认生效"
};

const RESULT_AUDIT_ACTIONS = Object.keys(RESULT_AUDIT_ACTION_DESCRIPTIONS);

const RETURNED_WORK_ITEM_PATTERN = /已退回|已驳回|退回修改|退回待修改|驳回待修改|修改重提|修改并重新提交|补齐资料后提交复核/u;

export function isReturnedPendingWorkItem(item: WorkItem): boolean {
  if (
    item.id.startsWith("rejected-approval:") ||
    item.id.startsWith("contract-v2-archive-returned:") ||
    item.id.startsWith("external-contract-returned:")
  ) {
    return true;
  }
  const probe = `${item.currentNode ?? ""} ${item.nextAction ?? ""}`;
  return RETURNED_WORK_ITEM_PATTERN.test(probe);
}

function cleanOptionalText(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed ? trimmed : null;
}

function resolveWorkItemEventAt(item: WorkItem, fallback: Date): string {
  const inAppAt = item.latestInAppReminder?.remindedAt;
  if (inAppAt && !Number.isNaN(Date.parse(inAppAt))) {
    return new Date(inAppAt).toISOString();
  }
  const noticeAt = item[workItemNoticeAt];
  if (noticeAt instanceof Date && !Number.isNaN(noticeAt.getTime())) {
    return noticeAt.toISOString();
  }
  return fallback.toISOString();
}

interface ResolvedResultBusiness {
  title: string;
  businessType: string;
  businessCode: string | null;
  projectId: string | null;
  projectName: string | null;
  targetPath: string;
  ownerUserIds: string[];
}

type OptionalFindMany<T> = {
  findMany?: (args: Record<string, unknown>) => Promise<T[]>;
};

async function safeFindMany<T>(
  delegate: OptionalFindMany<T> | undefined,
  args: Record<string, unknown>
): Promise<T[]> {
  if (typeof delegate?.findMany !== "function") return [];
  try {
    const rows = await delegate.findMany(args);
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

async function resolveResultBusinesses(
  prisma: PrismaService,
  keys: Array<{ businessType: string; businessId: string }>,
  projectNameById: ReadonlyMap<string, string>
): Promise<Map<string, ResolvedResultBusiness>> {
  const byType = new Map<string, Set<string>>();
  for (const key of keys) {
    if (!key.businessType || !key.businessId) continue;
    const set = byType.get(key.businessType) ?? new Set<string>();
    set.add(key.businessId);
    byType.set(key.businessType, set);
  }
  const idsFor = (type: string) => [...(byType.get(type) ?? [])];
  const anyPrisma = prisma as unknown as Record<string, OptionalFindMany<Record<string, unknown>> | undefined>;

  const expenseIds = [...new Set([...idsFor("expense_claim"), ...idsFor("incidental_expense")])];
  const contractVersionIds = idsFor("contract_version");
  const contractIds = idsFor("contract");
  const settlementIds = idsFor("settlement");
  const paymentIds = idsFor("payment_request");
  const fundPlanIds = idsFor("project_fund_plan");
  const spotVersionIds = idsFor("spot_procurement_version");
  const spotPaymentIds = idsFor("spot_procurement_payment");
  const transferIds = idsFor("company_transfer");
  const externalAppIds = idsFor("external_contract_application");
  const tempAdvanceIds = idsFor("temporary_contract_advance");
  const tempConvIds = idsFor("temporary_contract_advance_expense_conversion");
  const completionIds = idsFor("contract_work_completion");
  const principalReturnIds = idsFor("registered_principal_return");
  const fundBalanceIds = idsFor("fund_account_balance_registration");
  const outboundLoanIds = idsFor("outbound_loan");
  const outboundWriteOffIds = idsFor("outbound_loan_write_off");
  const generalProcurementIds = idsFor("general_procurement");

  const [
    expenseClaims,
    contractVersions,
    directContracts,
    settlements,
    payments,
    fundPlans,
    spotVersions,
    spotPayments,
    transfers,
    externalApps,
    tempAdvances,
    tempConversions,
    completions,
    principalReturns,
    fundBalances,
    outboundLoans,
    outboundWriteOffs,
    generalProcurements
  ] = await Promise.all([
    expenseIds.length
      ? safeFindMany(anyPrisma.expenseClaim, {
          where: { id: { in: expenseIds } },
          select: {
            id: true,
            code: true,
            claimType: true,
            reason: true,
            projectId: true,
            applicantUserId: true,
            handledByUserId: true
          }
        })
      : Promise.resolve([]),
    contractVersionIds.length
      ? safeFindMany(anyPrisma.contractVersion, {
          where: { id: { in: contractVersionIds } },
          select: { id: true, contractId: true }
        })
      : Promise.resolve([]),
    contractIds.length
      ? safeFindMany(anyPrisma.contract, {
          where: { id: { in: contractIds } },
          select: { id: true, code: true, temporaryCode: true, name: true, projectId: true, ownerUserId: true }
        })
      : Promise.resolve([]),
    settlementIds.length
      ? safeFindMany(anyPrisma.settlement, {
          where: { id: { in: settlementIds } },
          select: {
            id: true,
            code: true,
            contractId: true,
            periodLabel: true,
            projectId: true,
            preparedByUserId: true
          }
        })
      : Promise.resolve([]),
    paymentIds.length
      ? safeFindMany(anyPrisma.paymentRequest, {
          where: { id: { in: paymentIds } },
          select: {
            id: true,
            code: true,
            projectId: true,
            contractId: true,
            paymentPlanId: true,
            paymentMatter: true
          }
        })
      : Promise.resolve([]),
    fundPlanIds.length
      ? safeFindMany(anyPrisma.paymentPlan, {
          where: { id: { in: fundPlanIds } },
          select: {
            id: true,
            code: true,
            title: true,
            projectId: true,
            createdByUserId: true,
            submittedByUserId: true
          }
        })
      : Promise.resolve([]),
    spotVersionIds.length
      ? safeFindMany(anyPrisma.spotProcurementVersion, {
          where: { id: { in: spotVersionIds } },
          select: { id: true, procurementId: true, reason: true }
        })
      : Promise.resolve([]),
    spotPaymentIds.length
      ? safeFindMany(anyPrisma.spotProcurementPayment, {
          where: { id: { in: spotPaymentIds } },
          select: {
            id: true,
            code: true,
            projectId: true,
            payeeNameSnapshot: true,
            handlerUserId: true,
            createdByUserId: true
          }
        })
      : Promise.resolve([]),
    transferIds.length
      ? safeFindMany(anyPrisma.companyTransfer, {
          where: { id: { in: transferIds } },
          select: {
            id: true,
            code: true,
            reason: true,
            sourceProjectId: true,
            applicantUserId: true
          }
        })
      : Promise.resolve([]),
    externalAppIds.length
      ? safeFindMany(anyPrisma.externalContractApplication, {
          where: { id: { in: externalAppIds } },
          select: {
            id: true,
            applicationCode: true,
            applicationType: true,
            contractName: true,
            projectId: true,
            applicantUserId: true
          }
        })
      : Promise.resolve([]),
    tempAdvanceIds.length
      ? safeFindMany(anyPrisma.temporaryContractAdvance, {
          where: { id: { in: tempAdvanceIds } },
          select: {
            id: true,
            code: true,
            projectId: true,
            payeeNameSnapshot: true,
            applicantUserId: true
          }
        })
      : Promise.resolve([]),
    tempConvIds.length
      ? safeFindMany(anyPrisma.temporaryContractAdvanceExpenseConversion, {
          where: { id: { in: tempConvIds } },
          select: {
            id: true,
            code: true,
            advance: {
              select: { id: true, projectId: true, payeeNameSnapshot: true, applicantUserId: true }
            }
          }
        })
      : Promise.resolve([]),
    completionIds.length
      ? safeFindMany(anyPrisma.contractWorkCompletionFact, {
          where: { id: { in: completionIds } },
          select: { id: true, contractVersionId: true, projectId: true, work: true }
        })
      : Promise.resolve([]),
    principalReturnIds.length
      ? safeFindMany(anyPrisma.registeredPrincipalReturnApplication, {
          where: { id: { in: principalReturnIds } },
          select: {
            id: true,
            projectId: true,
            contributorName: true,
            createdByUserId: true
          }
        })
      : Promise.resolve([]),
    fundBalanceIds.length
      ? safeFindMany(anyPrisma.fundAccountBalanceRegistration, {
          where: { id: { in: fundBalanceIds } },
          select: { id: true, reason: true, createdByUserId: true }
        })
      : Promise.resolve([]),
    outboundLoanIds.length
      ? safeFindMany(anyPrisma.outboundLoan, {
          where: { id: { in: outboundLoanIds } },
          select: {
            id: true,
            code: true,
            borrowerNameSnapshot: true,
            projectId: true,
            projectNameSnapshot: true,
            createdByUserId: true
          }
        })
      : Promise.resolve([]),
    outboundWriteOffIds.length
      ? safeFindMany(anyPrisma.outboundLoanWriteOff, {
          where: { id: { in: outboundWriteOffIds } },
          select: {
            id: true,
            code: true,
            borrowerNameSnapshot: true,
            projectId: true,
            projectNameSnapshot: true
          }
        })
      : Promise.resolve([]),
    generalProcurementIds.length
      ? safeFindMany(anyPrisma.generalProcurement, {
          where: { id: { in: generalProcurementIds } },
          select: {
            id: true,
            code: true,
            reason: true,
            projectId: true,
            applicantUserId: true
          }
        })
      : Promise.resolve([])
  ]);

  const completionVersionIds = completions
    .map((item) => item.contractVersionId)
    .filter((id): id is string => typeof id === "string" && !contractVersionIds.includes(id));
  const extraCompletionVersions = completionVersionIds.length
    ? await safeFindMany(anyPrisma.contractVersion, {
        where: { id: { in: completionVersionIds } },
        select: { id: true, contractId: true }
      })
    : [];
  const allContractVersions = [...contractVersions, ...extraCompletionVersions];

  const neededContractIds = new Set<string>(contractIds);
  for (const row of allContractVersions) {
    if (typeof row.contractId === "string") neededContractIds.add(row.contractId);
  }
  for (const row of settlements) {
    if (typeof row.contractId === "string") neededContractIds.add(row.contractId);
  }
  for (const row of payments) {
    if (typeof row.contractId === "string") neededContractIds.add(row.contractId);
  }
  const directContractById = new Map<string, Record<string, unknown>>();
  for (const c of directContracts) {
    if (typeof c.id === "string") directContractById.set(c.id, c);
  }
  const missingContractIds = [...neededContractIds].filter((id) => !directContractById.has(id));
  const extraContracts = missingContractIds.length
    ? await safeFindMany(anyPrisma.contract, {
        where: { id: { in: missingContractIds } },
        select: { id: true, code: true, temporaryCode: true, name: true, projectId: true, ownerUserId: true }
      })
    : [];
  const contractById = new Map<string, Record<string, unknown>>(directContractById);
  for (const c of extraContracts) {
    if (typeof c.id === "string") contractById.set(c.id, c);
  }

  const spotIds = [
    ...new Set(
      spotVersions
        .map((row) => row.procurementId)
        .filter((id): id is string => typeof id === "string")
    )
  ];
  const spotProcurements = spotIds.length
    ? await safeFindMany(anyPrisma.spotProcurement, {
        where: { id: { in: spotIds } },
        select: { id: true, code: true, projectId: true, applicantUserId: true, handlerUserId: true }
      })
    : [];
  const spotById = new Map<string, Record<string, unknown>>();
  for (const sp of spotProcurements) {
    if (typeof sp.id === "string") spotById.set(sp.id, sp);
  }

  const fundPlanById = new Map<string, Record<string, unknown>>();
  for (const plan of fundPlans) {
    if (typeof plan.id === "string") fundPlanById.set(plan.id, plan);
  }
  const missingPaymentPlanIds = [
    ...new Set(
      payments
        .map((row) => row.paymentPlanId)
        .filter((id): id is string => typeof id === "string" && id.length > 0 && !fundPlanById.has(id))
    )
  ];
  const extraPaymentPlans = missingPaymentPlanIds.length
    ? await safeFindMany(anyPrisma.paymentPlan, {
        where: { id: { in: missingPaymentPlanIds } },
        select: { id: true, createdByUserId: true, submittedByUserId: true }
      })
    : [];
  for (const plan of extraPaymentPlans) {
    if (typeof plan.id === "string") fundPlanById.set(plan.id, plan);
  }

  const versionToContractId = new Map<string, string>();
  for (const row of allContractVersions) {
    if (typeof row.id === "string" && typeof row.contractId === "string") {
      versionToContractId.set(row.id, row.contractId);
    }
  }

  const resolveProjectName = (projectId: string | null, fallback?: string | null): string | null => {
    if (projectId) {
      return projectNameById.get(projectId) ?? cleanOptionalText(fallback) ?? null;
    }
    return cleanOptionalText(fallback) ?? null;
  };
  const owners = (...ids: Array<unknown>): string[] =>
    ids.filter((id): id is string => typeof id === "string" && id.trim().length > 0);

  const result = new Map<string, ResolvedResultBusiness>();

  for (const claim of expenseClaims) {
    const id = String(claim.id);
    const code = cleanOptionalText(claim.code as string);
    const reason = cleanOptionalText(claim.reason as string);
    const prefix =
      claim.claimType === "loan"
        ? "员工暂支"
        : claim.claimType === "incidental_expense"
          ? "零星费用"
          : "费用报销";
    const projectId = cleanOptionalText(claim.projectId as string);
    const baseEntry: ResolvedResultBusiness = {
      title: `${prefix}：${reason ?? code ?? id}`,
      businessType: "expense_claim",
      businessCode: code,
      projectId,
      projectName: resolveProjectName(projectId, "公司日常"),
      targetPath: `/费用与报销/${encodeURIComponent(id)}`,
      ownerUserIds: owners(claim.applicantUserId, claim.handledByUserId)
    };
    result.set(`expense_claim:${id}`, baseEntry);
    result.set(`incidental_expense:${id}`, {
      ...baseEntry,
      businessType: "incidental_expense"
    });
  }

  for (const contract of contractById.values()) {
    const id = String(contract.id);
    const formalCode = cleanOptionalText(contract.code as string);
    const displayCode = formalCode ?? cleanOptionalText(contract.temporaryCode as string) ?? id;
    const routeKey = formalCode ?? id;
    const projectId = cleanOptionalText(contract.projectId as string);
    result.set(`contract:${id}`, {
      title: `合同：${cleanOptionalText(contract.name as string) ?? displayCode}`,
      businessType: "contract",
      businessCode: displayCode,
      projectId,
      projectName: resolveProjectName(projectId),
      targetPath: `/合同管理/${encodeURIComponent(routeKey)}`,
      ownerUserIds: owners(contract.ownerUserId)
    });
  }

  for (const version of contractVersions) {
    const id = String(version.id);
    const contract = typeof version.contractId === "string" ? contractById.get(version.contractId) : undefined;
    if (!contract) continue;
    const formalCode = cleanOptionalText(contract.code as string);
    const displayCode = formalCode ?? cleanOptionalText(contract.temporaryCode as string) ?? String(contract.id);
    const routeKey = formalCode ?? String(contract.id);
    const projectId = cleanOptionalText(contract.projectId as string);
    result.set(`contract_version:${id}`, {
      title: `合同审批：${cleanOptionalText(contract.name as string) ?? displayCode}`,
      businessType: "contract_version",
      businessCode: displayCode,
      projectId,
      projectName: resolveProjectName(projectId),
      targetPath: `/合同管理/${encodeURIComponent(routeKey)}`,
      ownerUserIds: owners(contract.ownerUserId)
    });
  }

  for (const settlement of settlements) {
    const id = String(settlement.id);
    const code = cleanOptionalText(settlement.code as string) ?? id;
    const contract = typeof settlement.contractId === "string" ? contractById.get(settlement.contractId) : undefined;
    const projectId = cleanOptionalText(settlement.projectId as string);
    result.set(`settlement:${id}`, {
      title: `结算审批：${cleanOptionalText(contract?.name as string) ?? cleanOptionalText(settlement.periodLabel as string) ?? code}`,
      businessType: "settlement",
      businessCode: code,
      projectId,
      projectName: resolveProjectName(projectId),
      targetPath: `/结算管理/${encodeURIComponent(code)}`,
      ownerUserIds: owners(settlement.preparedByUserId)
    });
  }

  for (const payment of payments) {
    const id = String(payment.id);
    const code = cleanOptionalText(payment.code as string) ?? id;
    const contract = typeof payment.contractId === "string" ? contractById.get(payment.contractId) : undefined;
    const linkedPlan =
      typeof payment.paymentPlanId === "string" ? fundPlanById.get(payment.paymentPlanId) : undefined;
    const projectId = cleanOptionalText(payment.projectId as string);
    const label = cleanOptionalText(contract?.name as string) ?? cleanOptionalText(payment.paymentMatter as string) ?? code;
    result.set(`payment_request:${id}`, {
      title: `付款申请：${label}`,
      businessType: "payment_request",
      businessCode: code,
      projectId,
      projectName: resolveProjectName(projectId),
      targetPath: `/付款管理/${encodeURIComponent(code)}`,
      ownerUserIds: owners(linkedPlan?.createdByUserId, linkedPlan?.submittedByUserId)
    });
  }

  for (const plan of fundPlans) {
    const id = String(plan.id);
    const code = cleanOptionalText(plan.code as string);
    const projectId = cleanOptionalText(plan.projectId as string);
    result.set(`project_fund_plan:${id}`, {
      title: `项目资金计划：${cleanOptionalText(plan.title as string) ?? code ?? id}`,
      businessType: "project_fund_plan",
      businessCode: code,
      projectId,
      projectName: resolveProjectName(projectId),
      targetPath: `/项目资金计划/${encodeURIComponent(id)}`,
      ownerUserIds: owners(plan.createdByUserId, plan.submittedByUserId)
    });
  }

  for (const version of spotVersions) {
    const id = String(version.id);
    const procurement = typeof version.procurementId === "string" ? spotById.get(version.procurementId) : undefined;
    if (!procurement) continue;
    const procId = String(procurement.id);
    const code = cleanOptionalText(procurement.code as string);
    const projectId = cleanOptionalText(procurement.projectId as string);
    result.set(`spot_procurement_version:${id}`, {
      title: `零星采购：${cleanOptionalText(version.reason as string) ?? code ?? procId}`,
      businessType: "spot_procurement_version",
      businessCode: code,
      projectId,
      projectName: resolveProjectName(projectId),
      targetPath: `/零星采购/${encodeURIComponent(procId)}`,
      ownerUserIds: owners(procurement.applicantUserId, procurement.handlerUserId)
    });
  }

  for (const payment of spotPayments) {
    const id = String(payment.id);
    const code = cleanOptionalText(payment.code as string);
    const projectId = cleanOptionalText(payment.projectId as string);
    result.set(`spot_procurement_payment:${id}`, {
      title: `零星材料付款：${cleanOptionalText(payment.payeeNameSnapshot as string) ?? code ?? id}`,
      businessType: "spot_procurement_payment",
      businessCode: code,
      projectId,
      projectName: resolveProjectName(projectId),
      targetPath: `/零星材料付款/${encodeURIComponent(id)}`,
      ownerUserIds: owners(payment.handlerUserId, payment.createdByUserId)
    });
  }

  for (const transfer of transfers) {
    const id = String(transfer.id);
    const code = cleanOptionalText(transfer.code as string);
    const projectId = cleanOptionalText(transfer.sourceProjectId as string);
    result.set(`company_transfer:${id}`, {
      title: `公司互转：${cleanOptionalText(transfer.reason as string) ?? code ?? id}`,
      businessType: "company_transfer",
      businessCode: code,
      projectId,
      projectName: resolveProjectName(projectId, "公司资金互转"),
      targetPath: `/公司互转台账?transferId=${encodeURIComponent(id)}`,
      ownerUserIds: owners(transfer.applicantUserId)
    });
  }

  for (const app of externalApps) {
    const id = String(app.id);
    const code = cleanOptionalText(app.applicationCode as string);
    const typeLabel = app.applicationType === "outside" ? "表外合同" : "对上合同";
    const projectId = cleanOptionalText(app.projectId as string);
    result.set(`external_contract_application:${id}`, {
      title: `${typeLabel}：${cleanOptionalText(app.contractName as string) ?? code ?? id}`,
      businessType: "external_contract_application",
      businessCode: code,
      projectId,
      projectName: resolveProjectName(projectId),
      targetPath: `/合同工作台/表外对上/${encodeURIComponent(id)}`,
      ownerUserIds: owners(app.applicantUserId)
    });
  }

  for (const advance of tempAdvances) {
    const id = String(advance.id);
    const code = cleanOptionalText(advance.code as string);
    const projectId = cleanOptionalText(advance.projectId as string);
    result.set(`temporary_contract_advance:${id}`, {
      title: `待补合同暂付款：${cleanOptionalText(advance.payeeNameSnapshot as string) ?? code ?? id}`,
      businessType: "temporary_contract_advance",
      businessCode: code,
      projectId,
      projectName: resolveProjectName(projectId),
      targetPath: `/待补合同暂付款/${encodeURIComponent(id)}`,
      ownerUserIds: owners(advance.applicantUserId)
    });
  }

  for (const conversion of tempConversions) {
    const id = String(conversion.id);
    const advance = conversion.advance as Record<string, unknown> | undefined;
    if (!advance || typeof advance.id !== "string") continue;
    const code = cleanOptionalText(conversion.code as string);
    const projectId = cleanOptionalText(advance.projectId as string);
    result.set(`temporary_contract_advance_expense_conversion:${id}`, {
      title: `暂付款转无合同费用：${cleanOptionalText(advance.payeeNameSnapshot as string) ?? code ?? id}`,
      businessType: "temporary_contract_advance_expense_conversion",
      businessCode: code,
      projectId,
      projectName: resolveProjectName(projectId),
      targetPath: `/待补合同暂付款/${encodeURIComponent(advance.id)}`,
      ownerUserIds: owners(advance.applicantUserId)
    });
  }

  for (const completion of completions) {
    const id = String(completion.id);
    const contractId = typeof completion.contractVersionId === "string"
      ? versionToContractId.get(completion.contractVersionId)
      : undefined;
    const contract = contractId ? contractById.get(contractId) : undefined;
    const formalCode = cleanOptionalText(contract?.code as string);
    const displayCode = formalCode ?? cleanOptionalText(contract?.temporaryCode as string) ?? id;
    const routeKey = formalCode ?? (contract ? String(contract.id) : null);
    const projectId = cleanOptionalText(contract?.projectId as string) ?? cleanOptionalText(completion.projectId as string);
    result.set(`contract_work_completion:${id}`, {
      title: `履约确认：${cleanOptionalText(completion.work as string) ?? displayCode}`,
      businessType: "contract_work_completion",
      businessCode: displayCode,
      projectId,
      projectName: resolveProjectName(projectId),
      targetPath: routeKey ? `/合同管理/${encodeURIComponent(routeKey)}` : "/合同工作台",
      ownerUserIds: owners(contract?.ownerUserId)
    });
  }

  for (const application of principalReturns) {
    const id = String(application.id);
    const projectId = cleanOptionalText(application.projectId as string);
    result.set(`registered_principal_return:${id}`, {
      title: `垫资本金归还：${cleanOptionalText(application.contributorName as string) ?? id}`,
      businessType: "registered_principal_return",
      businessCode: "垫资本金归还",
      projectId,
      projectName: resolveProjectName(projectId, "公司资金账户"),
      targetPath: `/垫资本金归还/${encodeURIComponent(id)}`,
      ownerUserIds: owners(application.createdByUserId)
    });
  }

  for (const reg of fundBalances) {
    const id = String(reg.id);
    result.set(`fund_account_balance_registration:${id}`, {
      title: `余额核对更正：${cleanOptionalText(reg.reason as string) ?? "资金账户余额核对"}`,
      businessType: "fund_account_balance_registration",
      businessCode: "余额核对更正",
      projectId: null,
      projectName: "公司资金账户",
      targetPath: `/资金余额复核/${encodeURIComponent(id)}`,
      ownerUserIds: owners(reg.createdByUserId)
    });
  }

  for (const loan of outboundLoans) {
    const id = String(loan.id);
    const code = cleanOptionalText(loan.code as string);
    const projectId = cleanOptionalText(loan.projectId as string);
    result.set(`outbound_loan:${id}`, {
      title: `对外出借：${cleanOptionalText(loan.borrowerNameSnapshot as string) ?? code ?? id}`,
      businessType: "outbound_loan",
      businessCode: code,
      projectId,
      projectName: resolveProjectName(projectId, cleanOptionalText(loan.projectNameSnapshot as string) ?? "公司层面出借"),
      targetPath: `/借款总台账/对外出借/${encodeURIComponent(id)}`,
      ownerUserIds: owners(loan.createdByUserId)
    });
  }

  for (const writeOff of outboundWriteOffs) {
    const id = String(writeOff.id);
    const code = cleanOptionalText(writeOff.code as string);
    const projectId = cleanOptionalText(writeOff.projectId as string);
    result.set(`outbound_loan_write_off:${id}`, {
      title: `坏账核销：${cleanOptionalText(writeOff.borrowerNameSnapshot as string) ?? code ?? id}`,
      businessType: "outbound_loan_write_off",
      businessCode: code,
      projectId,
      projectName: resolveProjectName(projectId, cleanOptionalText(writeOff.projectNameSnapshot as string) ?? "公司日常坏账损失"),
      targetPath: `/借款总台账/坏账核销/${encodeURIComponent(id)}`,
      ownerUserIds: []
    });
  }

  for (const proc of generalProcurements) {
    const id = String(proc.id);
    const code = cleanOptionalText(proc.code as string);
    const projectId = cleanOptionalText(proc.projectId as string);
    result.set(`general_procurement:${id}`, {
      title: `综合采购申请：${cleanOptionalText(proc.reason as string) ?? code ?? id}`,
      businessType: "general_procurement",
      businessCode: code,
      projectId,
      projectName: resolveProjectName(projectId, "公司日常"),
      targetPath: `/综合采购申请/${encodeURIComponent(id)}`,
      ownerUserIds: owners(proc.applicantUserId)
    });
  }

  return result;
}

async function collectRecentResultNotifications(
  prisma: PrismaService,
  userId: string,
  visibleProjectIdSet: ReadonlySet<string>,
  projectNameById: ReadonlyMap<string, string>,
  evaluatedAt: Date
): Promise<MyNotificationItem[]> {
  const since = new Date(evaluatedAt.getTime() - RESULT_WINDOW_MS);
  const anyPrisma = prisma as unknown as Record<string, OptionalFindMany<Record<string, unknown>> | undefined>;

  const [approvedInstances, resultAuditLogs] = await Promise.all([
    safeFindMany(anyPrisma.approvalInstance, {
      where: {
        applicantUserId: userId,
        status: "approved",
        flowType: { not: "formal_approval_evidence" },
        businessType: { in: [...APPROVED_RESULT_BUSINESS_TYPES] },
        updatedAt: { gte: since }
      },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      take: 30,
      select: {
        id: true,
        businessType: true,
        businessId: true,
        updatedAt: true
      }
    }),
    safeFindMany(anyPrisma.auditLog, {
      where: {
        action: { in: RESULT_AUDIT_ACTIONS },
        createdAt: { gte: since },
        actorUserId: { not: userId }
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 300,
      select: {
        id: true,
        action: true,
        businessType: true,
        businessId: true,
        actorUserId: true,
        createdAt: true
      }
    })
  ]);

  const filteredAuditLogs = resultAuditLogs.filter(
    (log) =>
      typeof log.businessType === "string" &&
      typeof log.businessId === "string" &&
      typeof log.action === "string" &&
      log.actorUserId !== userId &&
      RESULT_AUDIT_ACTION_DESCRIPTIONS[log.action] !== undefined
  );

  const approvedIds = approvedInstances
    .map((inst) => inst.id)
    .filter((id): id is string => typeof id === "string");

  const auditBusinessKeys = filteredAuditLogs.map((log) => ({
    businessType: String(log.businessType),
    businessId: String(log.businessId)
  }));

  const [approvalLogs, initiatedAuditInstances, resolvedBusinesses] = await Promise.all([
    approvedIds.length
      ? safeFindMany(anyPrisma.approvalActionLog, {
          where: {
            approvalInstanceId: { in: approvedIds },
            action: "approve"
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          select: {
            approvalInstanceId: true,
            actorUserId: true,
            createdAt: true
          }
        })
      : Promise.resolve([]),
    auditBusinessKeys.length
      ? safeFindMany(anyPrisma.approvalInstance, {
          where: {
            applicantUserId: userId,
            businessId: { in: [...new Set(auditBusinessKeys.map((k) => k.businessId))] }
          },
          select: {
            businessType: true,
            businessId: true
          }
        })
      : Promise.resolve([]),
    resolveResultBusinesses(
      prisma,
      [
        ...approvedInstances
          .filter(
            (inst): inst is { id: string; businessType: string; businessId: string; updatedAt: Date } =>
              typeof inst.businessType === "string" && typeof inst.businessId === "string"
          )
          .map((inst) => ({ businessType: inst.businessType, businessId: inst.businessId })),
        ...auditBusinessKeys
      ],
      projectNameById
    )
  ]);

  const latestApproveLogByInstanceId = new Map<string, { actorUserId: string | null; createdAt: Date }>();
  for (const log of approvalLogs) {
    const instId = typeof log.approvalInstanceId === "string" ? log.approvalInstanceId : "";
    if (!instId || latestApproveLogByInstanceId.has(instId)) continue;
    latestApproveLogByInstanceId.set(instId, {
      actorUserId: cleanOptionalText(log.actorUserId as string),
      createdAt: log.createdAt instanceof Date ? log.createdAt : evaluatedAt
    });
  }

  const initiatedBusinessKeySet = new Set<string>();
  for (const inst of initiatedAuditInstances) {
    if (typeof inst.businessType === "string" && typeof inst.businessId === "string") {
      initiatedBusinessKeySet.add(`${inst.businessType}:${inst.businessId}`);
    }
  }

  const actorIds = new Set<string>();
  for (const log of latestApproveLogByInstanceId.values()) {
    if (log.actorUserId) actorIds.add(log.actorUserId);
  }
  for (const log of filteredAuditLogs) {
    const actorId = cleanOptionalText(log.actorUserId as string);
    if (actorId) actorIds.add(actorId);
  }

  const actorNameById = new Map<string, string>();
  if (actorIds.size > 0) {
    const users = await safeFindMany(anyPrisma.user, {
      where: { id: { in: [...actorIds] } },
      select: { id: true, name: true }
    });
    for (const u of users) {
      const id = cleanOptionalText(u.id as string);
      const name = cleanOptionalText(u.name as string);
      if (id && name) actorNameById.set(id, name);
    }
  }

  const items: MyNotificationItem[] = [];

  for (const inst of approvedInstances) {
    const instId = String(inst.id);
    const businessType = String(inst.businessType);
    const businessId = String(inst.businessId);
    const finalLog = latestApproveLogByInstanceId.get(instId);
    // 排除仅本人自审自批的自我触发提醒。
    if (finalLog?.actorUserId && finalLog.actorUserId === userId) {
      continue;
    }
    const resolved = resolvedBusinesses.get(`${businessType}:${businessId}`);
    if (!resolved) continue;
    if (resolved.projectId && !visibleProjectIdSet.has(resolved.projectId)) {
      continue;
    }
    const actorName = finalLog?.actorUserId ? (actorNameById.get(finalLog.actorUserId) ?? null) : null;
    const eventDate = finalLog?.createdAt ?? (inst.updatedAt instanceof Date ? inst.updatedAt : evaluatedAt);
    items.push({
      id: `approved:${instId}`,
      category: "result",
      categoryLabel: CATEGORY_LABELS.result,
      title: resolved.title,
      summary: actorName ? `${actorName} 已完成审批，单据审批通过` : "您发起的单据已审批通过",
      actorName,
      eventAt: eventDate.toISOString(),
      targetPath: resolved.targetPath,
      actionLabel: "查看详情",
      businessType: resolved.businessType,
      businessCode: resolved.businessCode,
      projectName: resolved.projectName
    });
  }

  for (const log of filteredAuditLogs) {
    const logId = String(log.id);
    const action = String(log.action);
    const businessType = String(log.businessType);
    const businessId = String(log.businessId);
    const actorUserId = cleanOptionalText(log.actorUserId as string);
    if (actorUserId === userId) continue;

    const resolved = resolvedBusinesses.get(`${businessType}:${businessId}`);
    if (!resolved) continue;
    if (resolved.projectId && !visibleProjectIdSet.has(resolved.projectId)) {
      continue;
    }
    const isOwner =
      resolved.ownerUserIds.includes(userId) ||
      initiatedBusinessKeySet.has(`${businessType}:${businessId}`);
    if (!isOwner) continue;

    const actionText = RESULT_AUDIT_ACTION_DESCRIPTIONS[action] ?? "单据状态已更新";
    const actorName = actorUserId ? (actorNameById.get(actorUserId) ?? null) : null;
    const eventDate = log.createdAt instanceof Date ? log.createdAt : evaluatedAt;
    items.push({
      id: `result-audit:${logId}`,
      category: "result",
      categoryLabel: CATEGORY_LABELS.result,
      title: resolved.title,
      summary: actorName ? `${actorName}：${actionText}` : actionText,
      actorName,
      eventAt: eventDate.toISOString(),
      targetPath: resolved.targetPath,
      actionLabel: "查看详情",
      businessType: resolved.businessType,
      businessCode: resolved.businessCode,
      projectName: resolved.projectName
    });
  }

  return items;
}

export interface BuildMyNotificationsInput {
  prisma: PrismaService;
  userId: string;
  evaluatedAt: Date;
  visibleProjectIds: readonly string[];
  projectNameById: ReadonlyMap<string, string>;
  pending: readonly WorkItem[];
  noticeItems: readonly WorkItem[];
}

export async function buildMyNotifications(
  input: BuildMyNotificationsInput
): Promise<MyNotificationsResponse> {
  const { prisma, userId, evaluatedAt, visibleProjectIds, projectNameById, pending, noticeItems } = input;
  const visibleProjectIdSet = new Set(visibleProjectIds);

  const items: MyNotificationItem[] = [];
  const coveredPendingIds = new Set<string>();
  const seenNotificationIds = new Set<string>();

  const pushUnique = (entry: MyNotificationItem) => {
    if (seenNotificationIds.has(entry.id)) return;
    seenNotificationIds.add(entry.id);
    items.push(entry);
  };

  // 1. 催办提醒（24h 审批催办 + 独立复核催办）
  for (const item of pending) {
    if (!item.reminderId && !item.latestInAppReminder) continue;
    coveredPendingIds.add(item.id);
    const actorName = cleanOptionalText(item.latestInAppReminder?.actorName);
    const note = cleanOptionalText(item.latestInAppReminder?.note);
    const fallbackSummary = actorName
      ? `${actorName} 提醒您尽快处理（${item.currentNode || item.nextAction || "待办理"}）`
      : `同事催办，请尽快处理（${item.currentNode || item.nextAction || "待办理"}）`;
    pushUnique({
      id: `reminder:${item.reminderId ?? item.latestInAppReminder?.id ?? item.id}`,
      category: "reminder",
      categoryLabel: CATEGORY_LABELS.reminder,
      title: item.title,
      summary: note ?? fallbackSummary,
      actorName,
      eventAt: resolveWorkItemEventAt(item, evaluatedAt),
      targetPath: item.targetPath,
      actionLabel: "立即办理",
      businessType: item.businessType ?? item.type,
      businessCode: cleanOptionalText(item.businessCode),
      projectName: cleanOptionalText(item.projectName)
    });
  }

  for (const item of noticeItems) {
    if (!item.id.startsWith("independent-notice:")) continue;
    const actorName = cleanOptionalText(item.latestInAppReminder?.actorName);
    const note = cleanOptionalText(item.latestInAppReminder?.note);
    pushUnique({
      id: `reminder:${item.reminderId ?? item.id}`,
      category: "reminder",
      categoryLabel: CATEGORY_LABELS.reminder,
      title: item.title,
      summary:
        note ??
        (actorName
          ? `${actorName} 催办复核（${item.currentNode || "待核对"}）`
          : `同事催办复核（${item.currentNode || "待核对"}）`),
      actorName,
      eventAt: resolveWorkItemEventAt(item, evaluatedAt),
      targetPath: item.targetPath,
      actionLabel: "查看进度",
      businessType: item.businessType ?? item.type,
      businessCode: cleanOptionalText(item.businessCode),
      projectName: cleanOptionalText(item.projectName)
    });
  }

  // 2. 退回 / 作废提醒（被退回待改稿 + 近 7 天付款作废剩余/整单知会）
  for (const item of pending) {
    if (!isReturnedPendingWorkItem(item)) continue;
    coveredPendingIds.add(item.id);
    pushUnique({
      id: `returned:${item.id}`,
      category: "returned_or_voided",
      categoryLabel: CATEGORY_LABELS.returned_or_voided,
      title: item.title,
      summary:
        cleanOptionalText(item.summary) ??
        cleanOptionalText(item.nextAction) ??
        cleanOptionalText(item.currentNode) ??
        "单据已被退回，请修改后重新提交",
      actorName: null,
      eventAt: resolveWorkItemEventAt(item, evaluatedAt),
      targetPath: item.targetPath,
      actionLabel: "去修改重提",
      businessType: item.businessType ?? item.type,
      businessCode: cleanOptionalText(item.businessCode),
      projectName: cleanOptionalText(item.projectName)
    });
  }

  for (const item of noticeItems) {
    if (!item.id.startsWith("payment-void-notice:")) continue;
    pushUnique({
      id: `voided:${item.id}`,
      category: "returned_or_voided",
      categoryLabel: CATEGORY_LABELS.returned_or_voided,
      title: item.title,
      summary:
        cleanOptionalText(item.summary) ??
        cleanOptionalText(item.currentNode) ??
        "待付余款已作废",
      actorName: null,
      eventAt: resolveWorkItemEventAt(item, evaluatedAt),
      targetPath: item.targetPath,
      actionLabel: "查看详情",
      businessType: item.businessType ?? item.type,
      businessCode: cleanOptionalText(item.businessCode),
      projectName: cleanOptionalText(item.projectName)
    });
  }

  // 3. 超期预警（实时超期待办，已归入催办或退回的同单据不重复刷屏）
  for (const item of pending) {
    if (!item.overdue) continue;
    if (coveredPendingIds.has(item.id)) continue;
    const stayed = cleanOptionalText(item.stayedText);
    const stayedSummary = stayed
      ? /^(已停留|登记于)/u.test(stayed)
        ? stayed
        : `已停留 ${stayed}`
      : "已超期未处理";
    const parts = [
      cleanOptionalText(item.currentNode),
      stayedSummary
    ].filter((part): part is string => Boolean(part));
    pushUnique({
      id: `overdue:${item.id}`,
      category: "overdue",
      categoryLabel: CATEGORY_LABELS.overdue,
      title: item.title,
      summary: parts.join(" · "),
      actorName: null,
      eventAt: resolveWorkItemEventAt(item, evaluatedAt),
      targetPath: item.targetPath,
      actionLabel: "立即办理",
      businessType: item.businessType ?? item.type,
      businessCode: cleanOptionalText(item.businessCode),
      projectName: cleanOptionalText(item.projectName)
    });
  }

  // 4. 近 7 天审批通过 / 归档生效 / 实付放款结果通知
  const recentResults = await collectRecentResultNotifications(
    prisma,
    userId,
    visibleProjectIdSet,
    projectNameById,
    evaluatedAt
  );
  for (const resultItem of recentResults) {
    pushUnique(resultItem);
  }

  items.sort((left, right) => {
    const diff = Date.parse(right.eventAt) - Date.parse(left.eventAt);
    if (!Number.isNaN(diff) && diff !== 0) return diff;
    return left.id.localeCompare(right.id);
  });

  const cappedItems = items.slice(0, MAX_NOTIFICATIONS);
  const counts = {
    total: cappedItems.length,
    reminder: 0,
    returned_or_voided: 0,
    overdue: 0,
    result: 0
  };
  for (const item of cappedItems) {
    counts[item.category] += 1;
  }

  return {
    generatedAt: evaluatedAt.toISOString(),
    counts,
    items: cappedItems
  };
}
