import type { Prisma, SpotProcurementPayment } from "@prisma/client";
import { loadProjectApprovalAssignments } from "../approval/project-approval-assignments";
import type { SpotProcurementPilotService } from "./spot-procurement-pilot.service";

export const spotPaymentDutySelect = {
  id:true,projectId:true,procurementId:true,procurementVersionId:true,code:true,status:true,
  payerAccountKind:true,
  companyPaymentAmountCents:true,canceledCompanyPaymentAmountCents:true,paidAmountCents:true,updatedAt:true,
  handlerUserId:true,payeeNameSnapshot:true,payerCompanyNameSnapshot:true
} as const;
type Payment = Omit<Pick<SpotProcurementPayment,keyof typeof spotPaymentDutySelect>,"payerAccountKind"> & { payerAccountKind?: string | null };

export function effectiveSpotCompanyPaymentAmount(payment:Pick<Payment,"companyPaymentAmountCents"|"canceledCompanyPaymentAmountCents">) {
  const amount=payment.companyPaymentAmountCents-payment.canceledCompanyPaymentAmountCents;
  return amount>0n?amount:0n;
}

export function spotPaymentDutyAssignments(tx:Prisma.TransactionClient,projectId:string,actorId?:string) {
  return loadProjectApprovalAssignments(tx,projectId,["finance_staff"],actorId,false);
}

/** 精准确定零采待实付短信接收人：公共现金仅通知当前公共现金保管人（综合部主管），公司账户仅通知出纳（finance_staff）。 */
export async function spotPaymentNoticeRecipientIds(
  tx: Prisma.TransactionClient,
  projectId: string,
  payerAccountKind: string | null | undefined,
  actorId?: string
): Promise<string[]> {
  if (payerAccountKind === "public_cash") {
    if (typeof tx.registeredFundAccount?.findUnique !== "function") return [];
    const cash = await tx.registeredFundAccount.findUnique({
      where: { scopeKey: "public_cash" },
      select: { publicCashCustody: { select: { currentCustodianId: true } } }
    });
    const custodianId = cash?.publicCashCustody?.currentCustodianId ?? null;
    if (!custodianId || (actorId && custodianId !== actorId)) return [];
    const user = await tx.user.findUnique({ where: { id: custodianId }, select: { isActive: true } });
    if (!user?.isActive) return [];
    const positions = await tx.position.findMany({ where: { key: "comprehensive_director" }, select: { id: true } });
    if (!positions.length) return [];
    const assignment = await tx.userPosition.findFirst({
      where: { userId: custodianId, projectId: null, positionId: { in: positions.map(row => row.id) } },
      select: { id: true }
    });
    return assignment ? [custodianId] : [];
  }
  const assignments = await spotPaymentDutyAssignments(tx, projectId, actorId);
  return [...new Set(
    assignments
      .filter(row => row.userIsActive && row.projectId === projectId && row.roleKey === "finance_staff" && (!actorId || row.userId === actorId))
      .map(row => row.userId)
  )];
}

export async function currentSpotPaymentDuty(tx:Prisma.TransactionClient,pilot:SpotProcurementPilotService,payment:Payment) {
  const remaining=effectiveSpotCompanyPaymentAmount(payment)-payment.paidAmountCents;
  if (!["approved_pending_payment","partially_paid"].includes(payment.status) || remaining<=0n || !pilot.isEnabled(payment.projectId)) return null;
  const [root,version,discrepancy]=await Promise.all([
    tx.spotProcurement.findUnique({where:{id:payment.procurementId},select:{projectId:true,currentVersionId:true,status:true}}),
    tx.spotProcurementVersion.findUnique({where:{id:payment.procurementVersionId},select:{id:true,procurementId:true,status:true}}),
    tx.spotProcurementDiscrepancy.findFirst({where:{procurementId:payment.procurementId,status:"pending_resolution",invalidatedAt:null},select:{id:true}})
  ]);
  if (discrepancy || root?.projectId!==payment.projectId || root.currentVersionId!==version?.id ||
    !["approved_in_progress","closed"].includes(root.status) || version?.status!=="approved" || version.procurementId!==payment.procurementId) return null;
  return remaining;
}
