import type { ApprovalInstance, Prisma } from "@prisma/client";
import type { ProjectVisibilityService } from "../auth/project-visibility.service";
import { sensitiveBusinessReadAllowed } from "../auth/sensitive-business-read";
import { contractRoundSubmissionSnapshot } from "../contract/contract-parallel-duty-access";
import { formatMoneyCentsAsYuan } from "../money/decimal-money";
import {
  evaluateContractAdvanceWarning,
  loadContractAdvanceCapacitySnapshot
} from "../payment/contract-advance-capacity";
import type { ApprovalBusinessFacts } from "./approval-business-facts";
import { approvalEvidenceMetadata as record } from "./approval-evidence";

export interface RetainedApprovalSummary {
  subject?: string;
  projectName?: string;
  contractTypeKey?: string;
  amount?: { label: string; value: string };
  details?: Array<{ label: string; value: string }>;
}

type Detail = NonNullable<RetainedApprovalSummary["details"]>[number];
const text = (value: unknown) => typeof value === "string" ? value.trim() || undefined : undefined;
const money = (cents: bigint, label: string) => ({ label, value: `${formatMoneyCentsAsYuan(cents)} 元` });
const details = (...fields: Array<[string, string | undefined]>) =>
  fields.flatMap<Detail>(([label, value]) => value ? [{ label, value }] : []);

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
    if (!version) return {};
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
    const amount = (frozen ? frozenVersion.amountLimitType : version.amountLimitType) === "uncapped"
      ? { label: "合同金额", value: "未约定总额" }
      : yuan ? { label: "合同金额", value: `${yuan} 元` }
      : frozen ? undefined : money(version.amountCents, "合同金额");
    return {
      subject: text(draft.contractName) ?? (frozen ? undefined : text(contract?.name)),
      projectName: await projectName(contract?.projectId),
      contractTypeKey: text(record(draft.contractBasics).businessType) ?? (frozen ? undefined : text(contract?.contractTypeKey)),
      amount,
      details: details(["甲方", partyA], ["乙方", parties.partyB ?? text(legacyParties.party_b)])
    };
  }

  if (businessType === "payment_request") {
    const payment = await prisma.paymentRequest.findUnique({
      where: { id: businessId },
      select: { projectId: true, contractVersionId: true, contractId: true, paymentSubjectType: true,
        requestedAmountCents: true, approvedAmountCents: true, paymentMatter: true, sourceType: true,
        paymentTermsStage: { select: { name: true } } }
    });
    if (!payment) return {};
    const [project, version, snapshots] = await Promise.all([
      projectName(payment.projectId),
      prisma.contractVersion.findUnique({ where: { id: payment.contractVersionId },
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
        } }),
      loadContractParties(prisma, payment.contractVersionId)
    ]);
    const boundVersion = version?.contractId === payment.contractId ? version : undefined;
    const draft = record(boundVersion?.draftData);
    const parties = contractParties(snapshots);
    const affiliate = payment.paymentSubjectType === "affiliate";
    const payer = affiliate ? text(boundVersion?.affiliateNameSnapshot)
      : boundVersion && payment.paymentSubjectType === "our_company"
        ? text(boundVersion.companyEntityNameSnapshot) ?? parties.partyA : undefined;
    const identity = record(record(boundVersion?.readinessSnapshot).signingIdentity);
    const counterpartSlot = record(identity.downstream).partySnapshotId;
    const downstreamParty = typeof counterpartSlot === "string" ? snapshots.find(party => party.id === counterpartSlot) : undefined;
    const legacyCounterparts = [...new Set([parties.partyA, parties.partyB].filter(name => name && name !== payer))];
    const namedPayee = affiliate
      ? text(record(downstreamParty?.snapshot).name) ?? (payer && legacyCounterparts.length === 1 ? legacyCounterparts[0] : undefined)
      : parties.partyB ?? text(record(draft.partyValues).party_b);
    const contract = text(draft.contractName) && namedPayee ? null : await prisma.contract.findUnique({
      where: { id: payment.contractId }, select: { name: true, counterparty: true }
    });
    const payee = boundVersion ? namedPayee ?? (contract?.counterparty !== payer ? text(contract?.counterparty) : undefined) : undefined;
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
      ? text(payment.paymentTermsStage?.name) ?? "按合同付款" : "结算付款";
    let advanceWarningDetail: string | undefined;
    if (
      payment.sourceType === "contract_advance" &&
      boundVersion &&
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
    };
  }

  if (businessType === "spot_procurement_payment" || businessType === "spot_procurement_version") {
    const payment = businessType === "spot_procurement_payment" ? await prisma.spotProcurementPayment.findUnique({
      where: { id: businessId },
      select: { procurementVersionId: true, projectId: true, approvalAmountCents: true, paymentNote: true, payerCompanyNameSnapshot: true, payeeNameSnapshot: true }
    }) : null;
    if (businessType === "spot_procurement_payment" && !payment) return {};
    const version = await prisma.spotProcurementVersion.findUnique({
      where: { id: payment?.procurementVersionId ?? businessId }, select: { procurementId: true, reason: true, totalAmountCents: true }
    });
    if (payment) return {
      subject: text(version?.reason) ?? "零星材料采购付款",
      projectName: await projectName(payment.projectId),
      amount: money(payment.approvalAmountCents, "批准金额"),
      details: details(["付款用途", text(payment.paymentNote)], ["付款方", text(payment.payerCompanyNameSnapshot)], ["收款方", text(payment.payeeNameSnapshot)])
    };
    if (!version) return {};
    const procurement = await prisma.spotProcurement.findUnique({ where: { id: version.procurementId }, select: { projectId: true } });
    return {
      subject: text(version.reason),
      projectName: await projectName(procurement?.projectId),
      amount: version.totalAmountCents == null ? undefined : money(version.totalAmountCents, "采购金额")
    };
  }

  if (businessType === "settlement") {
    const settlement = await prisma.settlement.findUnique({
      where: { id: businessId }, select: { projectId: true, periodLabel: true, amountCents: true, contractVersionId: true }
    });
    if (!settlement) return {};
    const [project, version] = await Promise.all([
      projectName(settlement.projectId),
      prisma.contractVersion.findUnique({ where: { id: settlement.contractVersionId }, select: { draftData: true } })
    ]);
    const subject = [text(record(version?.draftData).contractName), text(settlement.periodLabel)].filter(Boolean).join(" · ");
    return { subject: text(subject), projectName: project, amount: money(settlement.amountCents, "结算金额") };
  }

  if (businessType === "expense_claim") {
    const claim = await prisma.expenseClaim.findUnique({
      where: { id: businessId }, select: { projectId: true, reason: true, requestedAmountCents: true }
    });
    return claim ? {
      subject: text(claim.reason),
      projectName: await projectName(claim.projectId),
      amount: money(claim.requestedAmountCents, "申请金额")
    } : {};
  }

  if (!facts) return {};
  const project = facts.summary.find(row => ["项目名称", "所属项目", "项目"].includes(row.label));
  const subject = facts.summary.find(row => ["采购内容及原因", "申请事由", "执行事由", "确认事由", "用章事项", "合同名称"].includes(row.label));
  const amount = ["批准金额", "批准额度", "金额", "申请预计金额", "申请金额"]
    .flatMap(label => facts.summary.filter(row => row.label === label))[0];
  return { subject: text(subject?.value), projectName: text(project?.value) ?? await projectName(facts.projectId), amount };
}
