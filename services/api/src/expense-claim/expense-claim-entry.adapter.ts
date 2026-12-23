import { ConflictException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { EXPENSE_CLAIM_ENTRY_DEFINITION, REIMBURSEMENT_ENTRY_DEFINITION } from "./expense-claim-entry.definition";
import { assertExpenseClaimEntrySubmission } from "./expense-claim-entry.policy";
import { formatMoneyCentsAsYuan } from "../money/decimal-money";

export interface ExpenseClaimDraftOptionsSnapshot {
  allowGeneralLoanOffset?: boolean;
  closeProcurementOnApprove?: boolean;
}

export async function freezeExpenseClaimEntryInTransaction(
  tx: Prisma.TransactionClient,
  claimId: string,
  actorUserId: string,
  approvalInstanceId: string,
  draftOptions?: ExpenseClaimDraftOptionsSnapshot
) {
  const claim = await tx.expenseClaim.findUnique({ where: { id: claimId } });
  if (!claim) throw new ConflictException("费用申请不存在，请刷新后重试");
  assertExpenseClaimEntrySubmission(claim, actorUserId, approvalInstanceId);
  const lines = await tx.expenseClaimLine.findMany({ where: { expenseClaimId: claimId }, orderBy: { sortOrder: "asc" } });
  const attachments = await tx.expenseClaimAttachment.findMany({ where: { expenseClaimId: claimId, stage: "approval_frozen", removedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, fileId: true, category: true, expenseCategory: true } });
  const procurementLinks = typeof (tx as { expenseClaimProcurementLink?: { findMany?: unknown } }).expenseClaimProcurementLink?.findMany === "function"
    ? await tx.expenseClaimProcurementLink.findMany({
        where: { expenseClaimId: claimId, isActive: true },
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
        select: {
          procurementKind: true,
          generalProcurementId: true,
          spotProcurementId: true,
          generalProcurement: { select: { code: true } },
          spotProcurement: { select: { code: true } }
        }
      })
    : [];
  const linkedProcurementIds = procurementLinks
    .map((link) => link.generalProcurementId ?? link.spotProcurementId)
    .filter((value): value is string => Boolean(value));
  const linkedProcurementCodes = procurementLinks
    .map((link) => link.generalProcurement?.code ?? link.spotProcurement?.code ?? null)
    .filter((value): value is string => Boolean(value));
  const definition = claim.requestedAmountYuan == null ? EXPENSE_CLAIM_ENTRY_DEFINITION : REIMBURSEMENT_ENTRY_DEFINITION;
  return tx.expenseClaimEntrySnapshot.create({ data: {
    expenseClaimId: claimId, sceneKey: definition.key, businessAction: "expense_claim.submit", operationObjectType: "approval_instance", operationObjectId: approvalInstanceId, submissionRevision: approvalInstanceId,
    definitionVersion: definition.version, definitionSnapshot: definition as unknown as Prisma.InputJsonValue, frozenByUserId: actorUserId,
    valuesSnapshot: {
      generalProcurementId: claim.generalProcurementId,
      linkedProcurementKind: claim.linkedProcurementKind ?? null,
      ...(linkedProcurementIds.length > 0 ? { linkedProcurementIds, linkedProcurementCodes } : {}),
      claimType: claim.claimType, companyEntityId: claim.companyEntityId, companyEntityName: claim.companyEntityNameSnapshot,
      paymentSubject: claim.paymentSubject, paymentSubjectCompanyEntityId: claim.paymentSubjectCompanyEntityId, paymentSubjectName: claim.paymentSubjectNameSnapshot,
      projectId: claim.projectId,
      ...(claim.loanFundingChannel ? { loanFundingChannel: claim.loanFundingChannel } : {}),
      ...(claim.costBearingCompanySpecified ? { costBearingCompanyEntityId: claim.costBearingCompanyEntityId } : {}),
      applicantUserId: claim.applicantUserId, applicantName: claim.applicantNameSnapshot, applicantPhone: claim.applicantPhoneSnapshot, factWitnessUserId: claim.factWitnessUserId, factWitnessName: claim.factWitnessNameSnapshot,
      reason: claim.reason, requestedAmountCents: claim.requestedAmountCents.toString(), loanOffsetAmountCents: claim.loanOffsetAmountCents.toString(), companyPayableAmountCents: claim.companyPayableAmountCents.toString(),
      requestedAmountYuan: claim.requestedAmountYuan?.toFixed(4) ?? formatMoneyCentsAsYuan(claim.requestedAmountCents).replace(/,/g, ""),
      ...(claim.requestedAmountYuan == null ? {} : { numericProtocolVersion: 2 }),
      paymentMethod: claim.paymentMethod, payeeName: claim.payeeNameSnapshot, payeeAccountName: claim.payeeAccountNameSnapshot, payeeBankName: claim.payeeBankNameSnapshot, payeeBankAccount: claim.payeeBankAccountSnapshot, loanExpectedClearanceOn: claim.loanExpectedClearanceAt?.toISOString().slice(0, 10) ?? null, incidentalExpenseCategory: claim.incidentalExpenseCategory,
      ...(draftOptions?.allowGeneralLoanOffset !== undefined ? { allowGeneralLoanOffset: draftOptions.allowGeneralLoanOffset } : {}),
      ...(draftOptions?.closeProcurementOnApprove !== undefined ? { closeProcurementOnApprove: draftOptions.closeProcurementOnApprove } : {}),
      lines: lines.map((line) => ({ expenseCategory: line.expenseCategory, occurredOn: line.occurredOn.toISOString().slice(0, 10), purpose: line.purpose, quantity: line.quantity?.toFixed() ?? null, receiptCount: line.receiptCount, amountCents: line.amountCents.toString(), amountYuan: line.amountYuan?.toFixed(4) ?? formatMoneyCentsAsYuan(line.amountCents).replace(/,/g, ""), evidenceType: line.evidenceType, noEvidenceReason: line.noEvidenceReason, remark: line.remark })),
      attachments
    }
  } });
}
