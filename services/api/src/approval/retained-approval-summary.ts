import type { ApprovalInstance, Prisma } from "@prisma/client";
import { resolveExpensePayeeName } from "@jiangkong/shared-domain";
import type { ProjectVisibilityService } from "../auth/project-visibility.service";
import { sensitiveBusinessReadAllowed } from "../auth/sensitive-business-read";
import { contractRoundSubmissionSnapshot } from "../contract/contract-parallel-duty-access";
import { formatMoneyCentsAsYuan } from "../money/decimal-money";
import {
  evaluateContractAdvanceWarning,
  loadContractAdvanceCapacitySnapshot
} from "../payment/contract-advance-capacity";
import type { ApprovalBusinessFacts } from "./approval-business-facts";
import { approvalDutyTarget, approvalIndependentDutyTarget, companyTransferDutyTarget } from "./approval-duty-sms-intent";
import { approvalEvidenceMetadata as record } from "./approval-evidence";

export interface RetainedApprovalSummary {
  subject?: string;
  projectName?: string;
  contractTypeKey?: string;
  handlerName?: string;
  amount?: { label: string; value: string };
  details?: Array<{ label: string; value: string }>;
}

type Detail = NonNullable<RetainedApprovalSummary["details"]>[number];
const text = (value: unknown) => typeof value === "string" ? value.trim() || undefined : undefined;
const money = (cents: bigint, label: string) => ({ label, value: `${formatMoneyCentsAsYuan(cents)} 元` });
const details = (...fields: Array<[string, string | undefined]>) =>
  fields.flatMap<Detail>(([label, value]) => value ? [{ label, value }] : []);
const EXPENSE_CLAIM_TYPE_LABELS: Record<string, string> = {
  reimbursement: "费用报销",
  incidental_expense: "零星费用",
  loan: "项目借款"
};
const INDEPENDENT_REVIEW_KINDS = new Set([
  "contract_economic_review",
  "contract_bank_verification",
  "contract_proxy_execution",
  "upward_contract_amount_revision",
  "upward_receipt_match"
] as const);

export async function resolveRetainedApprovalTargetPath(
  prisma: Prisma.TransactionClient,
  businessType: string,
  businessId: string,
  facts: ApprovalBusinessFacts | null
): Promise<string | null> {
  if (!businessId) return null;
  const db = prisma as unknown as Record<string, { findUnique?: (args: unknown) => Promise<Record<string, unknown> | null> } | undefined>;

  if (businessType === "contract_version") {
    const version = await db.contractVersion?.findUnique?.({ where: { id: businessId }, select: { contractId: true } });
    const contractId = text(version?.contractId);
    return contractId ? approvalDutyTarget("contract", contractId) : null;
  }
  if (businessType === "settlement") {
    return approvalDutyTarget("settlement", businessId);
  }
  if (businessType === "payment_request") {
    return approvalDutyTarget("payment", businessId);
  }
  if (businessType === "spot_procurement_version") {
    const version = await db.spotProcurementVersion?.findUnique?.({ where: { id: businessId }, select: { procurementId: true } });
    const procurementId = text(version?.procurementId);
    return procurementId ? approvalDutyTarget("spotProcurement", procurementId) : null;
  }
  if (businessType === "spot_procurement_payment") {
    return approvalDutyTarget("spotPayment", businessId);
  }
  if (businessType === "expense_claim") {
    return approvalDutyTarget("expense", businessId);
  }
  if (businessType === "general_procurement") {
    return approvalDutyTarget("generalProcurement", businessId);
  }
  if (businessType === "company_transfer") {
    return companyTransferDutyTarget(businessId);
  }
  if (businessType === "outbound_loan") {
    return `/借款总台账/对外出借/${encodeURIComponent(businessId)}`;
  }
  if (businessType === "outbound_loan_write_off") {
    return `/借款总台账/坏账核销/${encodeURIComponent(businessId)}`;
  }
  if (businessType === "project_expense_request") {
    const projectId = text(facts?.projectId)
      ?? text((await db.projectExpenseRequest?.findUnique?.({ where: { id: businessId }, select: { projectId: true } }))?.projectId);
    return projectId ? `/项目支出/${encodeURIComponent(projectId)}/${encodeURIComponent(businessId)}` : null;
  }
  if (businessType === "contract_seal") {
    const seal = await db.contractSealTask?.findUnique?.({ where: { id: businessId }, select: { contractVersionId: true } });
    const versionId = text(seal?.contractVersionId);
    if (!versionId) return null;
    const version = await db.contractVersion?.findUnique?.({ where: { id: versionId }, select: { contractId: true } });
    const contractId = text(version?.contractId);
    return contractId ? approvalDutyTarget("contract", contractId) : null;
  }
  if (businessType === "spot_procurement_receipt") {
    const review = await db.spotProcurementReceiptReview?.findUnique?.({ where: { id: businessId }, select: { procurementId: true } });
    const procurementId = text(review?.procurementId);
    return procurementId ? approvalDutyTarget("spotReceipt", procurementId) : null;
  }
  if (businessType === "no_invoice_confirmation" || businessType === "invoice_exception_confirmation") {
    const row = businessType === "no_invoice_confirmation"
      ? await db.noInvoiceConfirmation?.findUnique?.({ where: { id: businessId }, select: { procurementId: true } })
      : await db.invoiceExceptionConfirmation?.findUnique?.({ where: { id: businessId }, select: { procurementId: true } });
    const procurementId = text(row?.procurementId);
    return procurementId ? approvalDutyTarget("spotProcurement", procurementId) : null;
  }
  if (businessType === "fund_execution_case") {
    return "/资金执行案件";
  }
  if (businessType === "project_financing_quota" || businessType === "project_settlement_exception_quota") {
    const projectId = text(facts?.projectId);
    return projectId ? `/项目经营?projectId=${encodeURIComponent(projectId)}` : "/项目经营";
  }
  if (businessType === "employee_registration") {
    return "/员工管理";
  }
  if (
    businessType === "contract_takeover_correction" ||
    businessType === "contract_company_correction" ||
    businessType === "contract_tax_fact_revision" ||
    businessType === "contract_takeover_batch"
  ) {
    return "/历史合同接管";
  }
  if (INDEPENDENT_REVIEW_KINDS.has(businessType as never)) {
    return approvalIndependentDutyTarget(
      businessType as "contract_economic_review" | "contract_bank_verification" | "contract_proxy_execution" | "upward_contract_amount_revision" | "upward_receipt_match",
      businessId
    );
  }
  return null;
}

function contractParties(snapshots: Array<Record<string, unknown>>) {
  const names = (role: string) => {
    const values = snapshots.flatMap(party => {
      const name = party.roleKey === role ? text(record(party.snapshot).name) : undefined;
      return name ? [name] : [];
    });
    return values.length ? [...new Set(values)].join("、") : undefined;
  };
  return { partyA: names("party_a"), partyB: names("party_b") };
}

async function loadContractParties(prisma: Prisma.TransactionClient, versionId: string) {
  return prisma.contractPartySnapshot.findMany({
    where: { contractVersionId: versionId, roleKey: { in: ["party_a", "party_b"] } },
    orderBy: [{ displayOrder: "asc" }, { id: "asc" }],
    select: { id: true, roleKey: true, snapshot: true }
  });
}

export async function retainedApprovalSummary(
  prisma: Prisma.TransactionClient,
  instance: Pick<ApprovalInstance, "businessType" | "businessId" | "applicantUserId" | "frozenNodes">,
  facts: ApprovalBusinessFacts | null,
  actorUserId: string,
  visibility?: ProjectVisibilityService
): Promise<RetainedApprovalSummary> {
  return (await retainedApprovalSummaryWithMeta(prisma, instance, facts, actorUserId, visibility)).summary;
}

export async function retainedApprovalSummaryWithMeta(
  prisma: Prisma.TransactionClient,
  instance: Pick<ApprovalInstance, "businessType" | "businessId" | "applicantUserId" | "frozenNodes">,
  facts: ApprovalBusinessFacts | null,
  actorUserId: string,
  visibility?: ProjectVisibilityService
): Promise<{
  summary: RetainedApprovalSummary;
  projectId: string | null;
  applicantName?: string;
  applicantUserId?: string | null;
}> {
  const { businessType, businessId } = instance;
  async function projectName(id: string | null | undefined) {
    if (!id) return undefined;
    return (await prisma.project.findUnique({ where: { id }, select: { name: true } }))?.name;
  }

  if (businessType === "contract_version") {
    const version = await prisma.contractVersion.findUnique({
      where: { id: businessId },
      select: { contractId: true, draftData: true, amountLimitType: true, amountCents: true, amountYuan: true,
        signingSubjectType: true, companyEntityNameSnapshot: true }
    });
    if (!version) return { summary: {}, projectId: null };
    const submission = contractRoundSubmissionSnapshot(instance.frozenNodes);
    const frozen = submission?.contractVersionId === businessId && submission.applicantUserId === instance.applicantUserId
      ? submission : null;
    const [contract, snapshots] = await Promise.all([
      prisma.contract.findUnique({ where: { id: version.contractId }, select: { name: true, projectId: true, contractTypeKey: true } }),
      frozen && Array.isArray(frozen.parties) ? frozen.parties.map(record) : loadContractParties(prisma, businessId)
    ]);
    const parties = contractParties(snapshots);
    const draft = record(frozen ? frozen.draftData : version.draftData);
    const legacyParties = record(draft.partyValues);
    const frozenVersion = record(frozen?.versionFacts);
    const company = record(record(frozen?.signingIdentity).company);
    const partyA = company.roleKey === "party_a" ? text(frozenVersion.companyEntityNameSnapshot)
      : parties.partyA ?? text(legacyParties.party_a) ??
        (version.signingSubjectType === "our_company" ? text(version.companyEntityNameSnapshot) : undefined);
    const yuan = frozen ? text(frozen.amountYuan) : version.amountYuan?.toFixed(Math.max(2, version.amountYuan.decimalPlaces()));
    const amountLimitType = frozen ? frozenVersion.amountLimitType : version.amountLimitType;
    const amount = amountLimitType === "uncapped" || amountLimitType === "unlimited"
      ? { label: "合同金额", value: "无固定总价" }
      : yuan ? { label: "合同金额", value: `${yuan} 元` }
      : frozen ? undefined : money(version.amountCents, "合同金额");
    return {
      projectId: text(contract?.projectId) ?? null,
      summary: {
        subject: text(draft.contractName) ?? (frozen ? undefined : text(contract?.name)),
        projectName: await projectName(contract?.projectId),
        contractTypeKey: text(record(draft.contractBasics).businessType) ?? (frozen ? undefined : text(contract?.contractTypeKey)),
        amount,
        details: details(["甲方", partyA], ["乙方", parties.partyB ?? text(legacyParties.party_b)])
      }
    };
  }

  if (businessType === "payment_request") {
    const payment = await prisma.paymentRequest.findUnique({
      where: { id: businessId },
      select: { projectId: true, contractVersionId: true, contractId: true, affiliateContractFactId: true, paymentSubjectType: true,
        requestedAmountCents: true, approvedAmountCents: true, paymentMatter: true, sourceType: true,
        paymentTermsStage: { select: { name: true } } }
    });
    if (!payment) return { summary: {}, projectId: null };
    const [project, version, snapshots, affiliateFact] = await Promise.all([
      projectName(payment.projectId),
      payment.contractVersionId
        ? prisma.contractVersion.findUnique({ where: { id: payment.contractVersionId },
            select: {
              id: true,
              contractId: true,
              amountCents: true,
              amountYuan: true,
              amountLimitType: true,
              numericProtocolVersion: true,
              draftData: true,
              readinessSnapshot: true,
              affiliateNameSnapshot: true,
              companyEntityNameSnapshot: true
            } })
        : Promise.resolve(null),
      payment.contractVersionId ? loadContractParties(prisma, payment.contractVersionId) : Promise.resolve([]),
      payment.affiliateContractFactId && typeof (prisma as unknown as { projectAffiliateContractFact?: { findUnique?: unknown } }).projectAffiliateContractFact?.findUnique === "function"
        ? (prisma as unknown as {
            projectAffiliateContractFact: {
              findUnique: (args: { where: { id: string } }) => Promise<{
                externalContractReference: string;
                counterpartyName: string;
                affiliateNameSnapshot: string;
              } | null>;
            };
          }).projectAffiliateContractFact.findUnique({ where: { id: payment.affiliateContractFactId } })
        : Promise.resolve(null)
    ]);
    const boundVersion = payment.contractId && version?.contractId === payment.contractId ? version : undefined;
    const draft = record(boundVersion?.draftData);
    const parties = contractParties(snapshots);
    const affiliate = payment.paymentSubjectType === "affiliate";
    const payer = affiliate
      ? text(boundVersion?.affiliateNameSnapshot) ?? text(affiliateFact?.affiliateNameSnapshot)
      : boundVersion && payment.paymentSubjectType === "our_company"
        ? text(boundVersion.companyEntityNameSnapshot) ?? parties.partyA : undefined;
    const identity = record(record(boundVersion?.readinessSnapshot).signingIdentity);
    const counterpartSlot = record(identity.downstream).partySnapshotId;
    const downstreamParty = typeof counterpartSlot === "string" ? snapshots.find(party => party.id === counterpartSlot) : undefined;
    const legacyCounterparts = [...new Set([parties.partyA, parties.partyB].filter(name => name && name !== payer))];
    const namedPayee = affiliate
      ? text(record(downstreamParty?.snapshot).name) ?? text(affiliateFact?.counterpartyName) ?? (payer && legacyCounterparts.length === 1 ? legacyCounterparts[0] : undefined)
      : parties.partyB ?? text(record(draft.partyValues).party_b);
    const contract = (text(draft.contractName) && namedPayee) || !payment.contractId
      ? null
      : await prisma.contract.findUnique({
          where: { id: payment.contractId }, select: { name: true, counterparty: true }
        });
    const payee = boundVersion
      ? namedPayee ?? (contract?.counterparty !== payer ? text(contract?.counterparty) : undefined)
      : affiliateFact
        ? text(affiliateFact.counterpartyName)
        : undefined;
    const purpose = text(payment.paymentMatter);
    let readablePurpose: string | undefined;
    if (purpose && visibility) {
      const visibleProjectIds = await visibility.visibleProjectIds(actorUserId);
      if (visibleProjectIds.includes(payment.projectId)) {
        const roleKeys = (await visibility.effectiveRoleKeysByProject(actorUserId, [payment.projectId])).get(payment.projectId) ?? [];
        if (await sensitiveBusinessReadAllowed(prisma, "payment_request", businessId, actorUserId, roleKeys)) readablePurpose = purpose;
      }
    }
    const kind = payment.sourceType === "contract_advance" ? "预付款" : payment.sourceType === "contract_due"
      ? text(payment.paymentTermsStage?.name) ?? "按合同付款"
      : payment.sourceType === "affiliate_direct_payment"
        ? "表外直接付款需求"
        : "结算付款";
    let advanceWarningDetail: string | undefined;
    if (
      payment.sourceType === "contract_advance" &&
      boundVersion &&
      payment.contractId &&
      payment.contractVersionId &&
      typeof prisma.paymentRequest?.findMany === "function"
    ) {
      const snapshot = await loadContractAdvanceCapacitySnapshot(
        prisma as unknown as Prisma.TransactionClient,
        {
          contractId: payment.contractId,
          projectId: payment.projectId,
          contractVersion: {
            id: boundVersion.id ?? payment.contractVersionId,
            contractId: boundVersion.contractId,
            amountCents: boundVersion.amountCents,
            amountYuan: boundVersion.amountYuan,
            amountLimitType: boundVersion.amountLimitType,
            numericProtocolVersion: boundVersion.numericProtocolVersion
          },
          excludePaymentRequestId: businessId
        }
      );
      const warning = evaluateContractAdvanceWarning({
        contractAmountCents: snapshot.contractAmountCents,
        existingAdvanceOccupiedCents: snapshot.existingAdvanceOccupiedCents,
        currentRequestAmountCents: payment.approvedAmountCents ?? payment.requestedAmountCents
      });
      if (warning.exceedsThreshold && warning.label) {
        advanceWarningDetail = warning.cumulativePercentText
          ? `${warning.label}（累计 ${warning.cumulativePercentText}）`
          : warning.label;
      }
    }
    const contractName = text(draft.contractName) ?? text(contract?.name);
    return {
      projectId: text(payment.projectId) ?? null,
      summary: {
        subject: contractName ? `${contractName} · ${kind}` : kind,
        projectName: project,
        amount: payment.approvedAmountCents == null ? money(payment.requestedAmountCents, "申请金额")
          : money(payment.approvedAmountCents, "批准金额"),
        details: details(
          ["预付预警", advanceWarningDetail],
          ["付款用途", readablePurpose],
          ["付款方", payer],
          ["收款方", payee]
        )
      }
    };
  }

  if (businessType === "spot_procurement_payment" || businessType === "spot_procurement_version") {
    const payment = businessType === "spot_procurement_payment" ? await prisma.spotProcurementPayment.findUnique({
      where: { id: businessId },
      select: { procurementVersionId: true, projectId: true, approvalAmountCents: true, paymentNote: true, payerCompanyNameSnapshot: true, merchantNameSnapshot: true, payeeNameSnapshot: true }
    }) : null;
    if (businessType === "spot_procurement_payment" && !payment) return { summary: {}, projectId: null };
    const version = await prisma.spotProcurementVersion.findUnique({
      where: { id: payment?.procurementVersionId ?? businessId },
      select: { procurementId: true, reason: true, totalAmountCents: true, purchaserNameSnapshot: true, supplierNameSnapshot: true }
    });
    if (payment) {
      const merchant = text(payment.merchantNameSnapshot);
      const payee = text(payment.payeeNameSnapshot);
      return {
        projectId: text(payment.projectId) ?? null,
        summary: {
          subject: text(version?.reason) ?? "零星材料采购付款",
          projectName: await projectName(payment.projectId),
          amount: money(payment.approvalAmountCents, "批准金额"),
          details: details(
            ["付款用途", text(payment.paymentNote)],
            ["付款方", text(payment.payerCompanyNameSnapshot)],
            ["收款方", payee],
            ["商户", merchant && merchant !== payee ? merchant : undefined]
          )
        }
      };
    }
    if (!version) return { summary: {}, projectId: null };
    const procurement = await prisma.spotProcurement.findUnique({ where: { id: version.procurementId }, select: { projectId: true } });
    const purchaserName = text(version.purchaserNameSnapshot);
    const spotDetails = details(
      ["采购人", purchaserName],
      ["供应商", text(version.supplierNameSnapshot)]
    );
    return {
      projectId: text(procurement?.projectId) ?? null,
      summary: {
        subject: text(version.reason),
        projectName: await projectName(procurement?.projectId),
        ...(purchaserName ? { handlerName: purchaserName } : {}),
        amount: version.totalAmountCents == null ? undefined : money(version.totalAmountCents, "采购金额"),
        ...(spotDetails.length ? { details: spotDetails } : {})
      }
    };
  }

  if (businessType === "settlement") {
    const settlement = await prisma.settlement.findUnique({
      where: { id: businessId }, select: { projectId: true, contractId: true, periodLabel: true, amountCents: true, contractVersionId: true }
    });
    if (!settlement) return { summary: {}, projectId: null };
    const [project, version, contract] = await Promise.all([
      projectName(settlement.projectId),
      prisma.contractVersion.findUnique({ where: { id: settlement.contractVersionId }, select: { draftData: true } }),
      settlement.contractId && typeof prisma.contract?.findUnique === "function"
        ? prisma.contract.findUnique({ where: { id: settlement.contractId }, select: { name: true, companyEntityName: true, counterparty: true } })
        : Promise.resolve(null)
    ]);
    const subject = [text(record(version?.draftData).contractName) ?? text(contract?.name), text(settlement.periodLabel)].filter(Boolean).join(" · ");
    const settlementDetails = details(
      ["甲方", text(contract?.companyEntityName)],
      ["乙方", text(contract?.counterparty)]
    );
    return {
      projectId: text(settlement.projectId) ?? null,
      summary: {
        subject: text(subject),
        projectName: project,
        amount: money(settlement.amountCents, "结算金额"),
        ...(settlementDetails.length ? { details: settlementDetails } : {})
      }
    };
  }

  if (businessType === "expense_claim") {
    const claim = await prisma.expenseClaim.findUnique({
      where: { id: businessId },
      select: {
        projectId: true,
        claimType: true,
        reason: true,
        requestedAmountCents: true,
        companyEntityNameSnapshot: true,
        applicantUserId: true,
        applicantNameSnapshot: true,
        payeeNameSnapshot: true,
        payeeAccountNameSnapshot: true,
        handledByNameSnapshot: true
      }
    });
    if (!claim) return { summary: {}, projectId: null };
    const claimTypeLabel = text(claim.claimType) ? EXPENSE_CLAIM_TYPE_LABELS[claim.claimType] : undefined;
    const handlerName = text(claim.handledByNameSnapshot);
    const applicantName = text(claim.applicantNameSnapshot);
    const payeeName = text(resolveExpensePayeeName(claim));
    const expenseDetails = details(
      ["类型", claimTypeLabel],
      ["承担公司", text(claim.companyEntityNameSnapshot)],
      ["收款对象", payeeName]
    );
    return {
      projectId: text(claim.projectId) ?? null,
      ...(applicantName ? { applicantName } : {}),
      ...(claim.applicantUserId !== undefined ? { applicantUserId: claim.applicantUserId } : {}),
      summary: {
        subject: text(claim.reason),
        projectName: await projectName(claim.projectId),
        ...(handlerName ? { handlerName } : {}),
        amount: money(claim.requestedAmountCents, "申请金额"),
        ...(expenseDetails.length ? { details: expenseDetails } : {})
      }
    };
  }

  if (!facts) return { summary: {}, projectId: null };
  const projectLabels = new Set(["项目名称", "所属项目", "项目"]);
  const subjectLabels = new Set(["采购内容及原因", "申请事由", "执行事由", "确认事由", "用章事项", "合同名称"]);
  const amountLabels = new Set(["批准金额", "批准额度", "金额", "申请预计金额", "申请金额"]);
  const project = facts.summary.find(row => projectLabels.has(row.label));
  const subject = facts.summary.find(row => subjectLabels.has(row.label));
  const amount = ["批准金额", "批准额度", "金额", "申请预计金额", "申请金额"]
    .flatMap(label => facts.summary.filter(row => row.label === label))[0];
  const extraDetails: Detail[] = [];
  const companyName = text(facts.companyName);
  if (companyName && companyName !== "待明确承担公司") {
    extraDetails.push({ label: "主体公司", value: companyName });
  }
  for (const row of facts.summary) {
    if (extraDetails.length >= 3) break;
    if (projectLabels.has(row.label) || subjectLabels.has(row.label) || amountLabels.has(row.label)) continue;
    const val = text(row.value);
    if (!val || extraDetails.some((existing) => existing.value === val)) continue;
    extraDetails.push({ label: row.label, value: val });
  }
  return {
    projectId: text(facts.projectId) ?? null,
    summary: {
      subject: text(subject?.value),
      projectName: text(project?.value) ?? await projectName(facts.projectId),
      amount,
      ...(extraDetails.length ? { details: extraDetails } : {})
    }
  };
}
