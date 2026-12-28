import { buildSummaryTags, cleanSummaryText } from "../common/document-summary-metadata";
import { workItemNoticeAt } from "../me/work-item-notice-order";
import { chinaDateOnly } from "@jiangkong/shared-domain";
import type { Prisma } from "@prisma/client";
import { workItemApprovalInstanceId, type WorkItem } from "../me/me.service";
import type { ProjectVisibilityService } from "../auth/project-visibility.service";
import { formatMoneyCentsAsPlainYuan } from "../money/decimal-money";
import { companyTransferRoles } from "./company-transfer.access";
import {
  companyTransferFinalReviewer,
  companyTransferV2Approvals,
  currentCompanyTransferCashDuties,
  currentCompanyTransferV2CashDuty
} from "./company-transfer.domain";
import { isParallelApprovalRound, isSerialApprovalRound } from "../approval/parallel-approval-protocol";
import { companyTransferCorrectionDutyLabel, companyTransferCorrectionTarget, currentCompanyTransferCorrectionDuties } from "./company-transfer-correction-duty";
import { companyRepaymentApprovals } from "./company-transfer-repayment-approval";
async function hasCompanyTransferCashierAccess(
  tx: Prisma.TransactionClient,
  visibility: ProjectVisibilityService,
  actor: string,
  projects: Array<string | null>,
  globalRoles: readonly string[]
) {
  if (globalRoles.includes("finance_staff")) return true;
  if (projects.some((id) => !id)) return false;
  const ids = [...new Set(projects.filter((id): id is string => Boolean(id)))];
  const visible = await visibility.visibleProjectIdsInTransaction(tx, actor);
  if (ids.some((id) => !visible.includes(id))) return false;
  const byProject = await visibility.effectiveRoleKeysByProjectInTransaction(tx, actor, ids);
  return ids.every((id) => (byProject.get(id) ?? []).includes("finance_staff"));
}

async function loadUserNames(tx: Prisma.TransactionClient, userIds: Array<string | null | undefined>): Promise<Map<string, string>> {
  const unique = [...new Set(userIds.filter((id): id is string => typeof id === "string" && id.length > 0))];
  if (!unique.length || typeof tx.user?.findMany !== "function") return new Map();
  const users = await tx.user.findMany({ where: { id: { in: unique } }, select: { id: true, name: true } });
  return new Map(users.map(u => [u.id, u.name]));
}

function extractTransferPartyName(frozenParties: unknown, side: "source" | "destination"): string | null {
  if (!frozenParties || typeof frozenParties !== "object" || Array.isArray(frozenParties)) return null;
  const parties = frozenParties as Record<string, unknown>;
  const rawNested = side === "source"
    ? (parties.sourceCompany ?? parties.source ?? parties.fromCompany)
    : (parties.destinationCompany ?? parties.destination ?? parties.toCompany);
  const nested = rawNested && typeof rawNested === "object" && !Array.isArray(rawNested)
    ? (rawNested as Record<string, unknown>)
    : null;
  const nestedName = typeof nested?.name === "string" ? nested.name.trim() : "";
  if (nestedName) return nestedName;
  const keys = side === "source" ? ["sourceCompanyName", "fromCompanyName"] : ["destinationCompanyName", "toCompanyName"];
  for (const key of keys) {
    const val = typeof parties[key] === "string" ? (parties[key] as string).trim() : "";
    if (val) return val;
  }
  return null;
}

export async function companyTransferWorkItems(tx: Prisma.TransactionClient, actor: string, visibility: ProjectVisibilityService): Promise<WorkItem[]> {
  const roles = await companyTransferRoles(tx, actor);
  const projectRoles = await tx.$queryRaw<Array<{ projectId: string; roleKey: string }>>`SELECT DISTINCT up."projectId", p.key AS "roleKey" FROM "UserPosition" up JOIN "Position" p ON p.id=up."positionId" JOIN "User" u ON u.id=up."userId" WHERE u."isActive"=TRUE AND up."userId"=${actor} AND up."projectId" IS NOT NULL AND p.key IN ('finance_staff','finance_director','project_manager') UNION SELECT pm."projectId", pm."positionKey" AS "roleKey" FROM "ProjectMember" pm JOIN "User" u ON u.id=pm."userId" WHERE u."isActive"=TRUE AND pm."userId"=${actor} AND pm."positionKey" IN ('finance_staff','finance_director','project_manager')`;
  if (!projectRoles.length && !roles.some(r => ["comprehensive_director", "finance_staff", "finance_director", "chairman", "general_manager", "deputy_general_manager"].includes(r))) return [];
  const rows = await tx.companyTransfer.findMany({ where: { status: { in: ["submitted", "approved"] } } });
  const regExecDelegate = (tx as unknown as {
    registeredCompanyTransferExecution?: {
      findMany?: (args: Record<string, unknown>) => Promise<Array<{ status: string; amountCents: bigint }>>;
    };
  }).registeredCompanyTransferExecution;
  const ownBankVerifications = roles.includes("finance_director")
    ? await tx.contractBankVerificationRequest.findMany({ where: { projectId: null, status: "pending_confirm", recordedByUserId: { not: actor } } })
    : [];
  const userNameById = await loadUserNames(tx, [
    ...rows.map(r => r.applicantUserId),
    ...ownBankVerifications.map(r => r.recordedByUserId)
  ]);
  const items: WorkItem[] = [];
  for (const r of rows) {
    const isV2 = (r.protocolVersion ?? 1) === 2;
    const parallel = r.requiresParallelRepaymentApproval;
    const v2Path = `/公司互转台账?recordId=${encodeURIComponent(r.id)}`;
    const path = `/公司互转台账?transferId=${encodeURIComponent(r.id)}`;
    const applicantName = userNameById.get(r.applicantUserId) ?? "经办人";
    const payerName = extractTransferPartyName(r.frozenParties, "source");
    const payeeName = extractTransferPartyName(r.frozenParties, "destination");
    const transferSummary = cleanSummaryText(r.reason) ?? r.code;
    const transferBusinessTypeLabel = parallel ? "代付归还审批" : "公司互转审批";
    const hasProjectScope = Boolean(r.sourceProjectId || r.destinationProjectId);
    const transferSummaryTags = buildSummaryTags([
      parallel ? "代付归还" : "内部互转",
      hasProjectScope ? null : "公司自有资金"
    ]);
    if (isV2 && r.status === "submitted") {
      const approval = r.approvalInstanceId ? await tx.approvalInstance.findUnique({ where: { id: r.approvalInstanceId } }) : null;
      const amountText = `${formatMoneyCentsAsPlainYuan(r.amountCents)} 元`;
      if (approval?.status === "in_progress" && (isParallelApprovalRound(approval.frozenNodes) || isSerialApprovalRound(approval.frozenNodes))) {
        const nodes = approval.frozenNodes as Array<Record<string, unknown>>;
        for (const duty of await companyTransferV2Approvals(tx, actor, r.applicantUserId, nodes, approval.currentNodeIndex)) {
          const nodeName = String(nodes[duty.nodeIndex].name);
          const itemId = `company_transfer:${r.id}:${duty.nodeIndex}`;
          items.push({
            [workItemNoticeAt]: r.createdAt,
            [workItemApprovalInstanceId]: approval.id,
            id: itemId,
            type: "approval",
            actionGroup: "approval",
            businessType: "company_transfer",
            businessTypeLabel: transferBusinessTypeLabel,
            businessId: r.id,
            businessCode: r.code,
            businessStatus: r.status,
            nodeIndex: duty.nodeIndex,
            dutyStepKey: `${itemId}:${r.status}`,
            title: "公司间互转审批",
            summary: transferSummary,
            ...(transferSummaryTags?.length ? { summaryTags: transferSummaryTags } : {}),
            payerName,
            payeeName,
            projectId: r.sourceProjectId ?? undefined,
            projectName: r.sourceProjectId || r.destinationProjectId ? "项目资金" : "公司自有资金",
            amountText,
            currentNode: nodeName,
            stayedText: `申请于 ${chinaDateOnly(r.createdAt)}`,
            nextAction: "核对双方公司、金额及用途后审批",
            targetPath: v2Path,
            tone: "warning",
            applicantName,
            canHandle: true
          });
        }
      }
      continue;
    }
    if (isV2 && r.status === "approved") {
      // V2 实付待办仅推送给出纳（finance_staff），不推送给财务主管
      if (!roles.includes("finance_staff")) continue;
      const executions = regExecDelegate?.findMany
        ? await regExecDelegate.findMany({
            where: { transferId: r.id, status: "confirmed" },
            select: { status: true, amountCents: true }
          })
        : [];
      const duty = currentCompanyTransferV2CashDuty(r, executions);
      if (duty) {
        items.push({
          [workItemNoticeAt]: duty.createdAt,
          id: `company_transfer:${r.id}:${duty.key}`,
          type: "payment_execution",
          actionGroup: "payment",
          businessType: "company_transfer",
          businessId: r.id,
          businessCode: r.code,
          title: duty.label,
          payerName,
          payeeName,
          projectId: r.sourceProjectId ?? undefined,
          projectName: r.sourceProjectId || r.destinationProjectId ? "项目资金" : "公司自有资金",
          amountText: `${formatMoneyCentsAsPlainYuan(duty.amountCents)} 元`,
          currentNode: duty.label,
          stayedText: `申请于 ${chinaDateOnly(r.createdAt)}`,
          nextAction: "上传银行回单并登记实际转账",
          targetPath: v2Path,
          tone: "warning",
          applicantName,
          canHandle: true
        });
      }
      continue;
    }
    if (parallel && r.status === "submitted") {
      const approval = r.approvalInstanceId ? await tx.approvalInstance.findUnique({where:{id:r.approvalInstanceId}}) : null;
      const amountText = `${r.amountCents / 100n}.${(r.amountCents % 100n).toString().padStart(2, "0")} 元`;
      if (approval?.status === "in_progress" && r.sourceProjectId && (isParallelApprovalRound(approval.frozenNodes) || isSerialApprovalRound(approval.frozenNodes))) {
        const nodes = approval.frozenNodes as Array<Record<string, unknown>>;
        for (const duty of await companyRepaymentApprovals(tx, visibility, actor, r.sourceProjectId, r.applicantUserId, nodes, approval.currentNodeIndex)) {
          const nodeName = String(nodes[duty.nodeIndex].name);
          const itemId = `company_transfer:${r.id}:${duty.nodeIndex}`;
          items.push({ [workItemNoticeAt]:r.createdAt,[workItemApprovalInstanceId]: approval.id,id: itemId, type: "approval", actionGroup: "approval", businessType: "company_transfer",
            businessTypeLabel: transferBusinessTypeLabel,
            businessId: r.id, businessCode: r.code, businessStatus: r.status, nodeIndex: duty.nodeIndex, dutyStepKey: `${itemId}:${r.status}`,
            title: "公司代付款归还审批", summary: transferSummary, ...(transferSummaryTags?.length ? { summaryTags: transferSummaryTags } : {}), payerName, payeeName, projectId: r.sourceProjectId,
            projectName: "项目资金", amountText, currentNode: nodeName, stayedText: `申请于 ${chinaDateOnly(r.createdAt)}`,
            nextAction: "核对原代付、双方和付款依据", targetPath: path, tone: "warning", applicantName, canHandle: true });
        }
      }

      continue;
    }
    const comprehensiveOutgoing = parallel && roles.includes("comprehensive_director") && !!r.sourceProjectId &&
      (await visibility.visibleProjectIdsInTransaction(tx, actor)).includes(r.sourceProjectId);
    const base = {businessType:"company_transfer",businessTypeLabel:transferBusinessTypeLabel,businessId:r.id,businessCode:r.code,
      summary:transferSummary,...(transferSummaryTags?.length ? { summaryTags: transferSummaryTags } : {}),payerName,payeeName,
      projectId:r.sourceProjectId ?? undefined,projectName:r.sourceProjectId || r.destinationProjectId ? "项目资金" : "公司自有资金",
      stayedText:`申请于 ${chinaDateOnly(r.createdAt)}`,targetPath:"/公司互转台账",tone:"warning" as const,applicantName,canHandle:true};
    if (r.status === "submitted" && r.approvalInstanceId) {
      const approval=await tx.approvalInstance.findUnique({where:{id:r.approvalInstanceId}});
      if (companyTransferFinalReviewer(r,approval,actor,roles)) items.push({...base,
        type:"approval" as const,actionGroup:"approval" as const,
        [workItemNoticeAt]:r.createdAt,[workItemApprovalInstanceId]: approval!.id,id:`company_transfer:${r.id}`,businessStatus:r.status,dutyStepKey:`company_transfer:${r.id}:${r.status}`,title:"公司互转终审",
        amountText:`${formatMoneyCentsAsPlainYuan(r.amountCents)} 元`,
        currentNode:"董事长或总经理终审",nextAction:"核对双方、资金归属及依据后终审"});
    } else if (r.status === "approved") {
      const cashier = await hasCompanyTransferCashierAccess(tx, visibility, actor, [r.sourceProjectId, r.destinationProjectId], roles);
      const isCorrectionDirector = parallel && roles.includes("finance_director");
      if (!cashier && !comprehensiveOutgoing && !isCorrectionDirector) continue;
      const events=await tx.companyTransferEvent.findMany({where:{transferId:r.id},select:{
        id:true,kind:true,amountCents:true,outgoingEventId:true,returnedIncomingEventId:true,recordedByUserId:true,createdAt:true
      }});
      if (isCorrectionDirector) {
        for (const duty of await currentCompanyTransferCorrectionDuties(tx,r,events)) {
          items.push({...base,type:"approval" as const,actionGroup:"review" as const,[workItemNoticeAt]:duty.requestedAt,id:`company_transfer_correction:${duty.event.id}`,
            progressBusinessType:"company_transfer_original_debt_correction",
            progressBusinessId:duty.correctionId,
            businessStatus:r.status,dutyStepKey:`company_transfer_correction:${duty.event.id}:${r.status}`,
            title:companyTransferCorrectionDutyLabel,currentNode:companyTransferCorrectionDutyLabel,nextAction:companyTransferCorrectionDutyLabel,
            amountText:`${formatMoneyCentsAsPlainYuan(duty.event.amountCents)} 元`,targetPath:companyTransferCorrectionTarget(r.id,duty.event.id)});
        }
      }
      if (!cashier && !comprehensiveOutgoing) continue;
      for (const duty of currentCompanyTransferCashDuties(r,events,actor)) {
        if (!cashier && duty.key !== "outgoing") continue;
        items.push({...base,type:"payment_execution" as const,actionGroup:"payment" as const,[workItemNoticeAt]:duty.createdAt,id:`company_transfer:${r.id}:${duty.key}`,
          ...(parallel ? {targetPath:path} : {}),title:duty.label,currentNode:duty.label,nextAction:duty.label,amountText:`${formatMoneyCentsAsPlainYuan(duty.amountCents)} 元`});
      }
    }
  }
  for (const r of ownBankVerifications) items.push({ [workItemNoticeAt]: r.createdAt, id: `contract_bank_verification:${r.id}`, type: "approval", actionGroup: "review", businessType: "contract_bank_verification", businessId: r.id, businessCode: r.bankReference, businessStatus: r.status, dutyStepKey: `contract_bank_verification:${r.id}:${r.status}`, title: "自有资金银行流水独立核验", projectName: "公司自有资金", amountText: "详见核验依据", currentNode: "财务负责人核验", stayedText: `登记于 ${chinaDateOnly(r.createdAt)}`, nextAction: "核验真实开户公司和完整账号", targetPath: "/公司互转台账", tone: "warning", applicantName: userNameById.get(r.recordedByUserId) ?? "经办人", canHandle: true });
  return items;
}
