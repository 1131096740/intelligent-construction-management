import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { PrismaService } from "../database/prisma.service";
import type { CreateExpenseClaimDto } from "../expense-claim/dto/create-expense-claim.dto";
import { generalRequestActor } from "./general-procurement-request-access";
import { assertProcurementFreeOfActiveReimbursementLinks } from "../expense-claim/expense-claim-procurement-links";

export function procurementPaymentFingerprint(input: CreateExpenseClaimDto, actorUserId: string) {
  return createHash("sha256").update(JSON.stringify([actorUserId, input.generalProcurementId, input.actualPurchaseBatchId ?? null, input.claimType, input.incidentalExpenseCategory,
    input.projectId ?? null, input.paymentSubjectKind ?? null, input.companyEntityId ?? null, input.reason.trim(), input.requestedAmountCents,
    input.paymentMethod?.trim() || null, input.payeeName?.trim() || null, input.payeeAccountName?.trim() || null,
    input.payeeBankName?.trim() || null, input.payeeBankAccount?.trim() || null])).digest("hex");
}

export async function prepareProcurementPayment(
  tx: Prisma.TransactionClient,
  prisma: PrismaService,
  actorUserId: string,
  input: CreateExpenseClaimDto,
  amount: bigint,
  assertBatchCommit?: (tx: Prisma.TransactionClient, input: { batchId: string; amountCents: bigint }) => Promise<void>
) {
  const id = input.generalProcurementId;
  if (!id) {
    if (input.actualPurchaseBatchId) throw new BadRequestException("实际采购批次付款必须关联原综合采购申请");
    if (input.generalProcurementRequestKey || input.incidentalExpenseCategory?.startsWith("procurement_")) throw new BadRequestException("综合采购付款必须关联已审批通过的综合采购申请");
    return null;
  }
  if (input.actualPurchaseBatchId) {
    if (input.claimType !== "incidental_expense" || !input.projectId?.trim()) throw new BadRequestException("综合采购批次付款请使用零星费用并选择项目");
    if (!input.generalProcurementRequestKey) throw new BadRequestException("请从实际采购批次发起付款并携带请款提交标识");
    const batch = await tx.actualPurchaseBatch.findUnique({ where: { id: input.actualPurchaseBatchId } });
    if (!batch || batch.kind !== "general" || batch.procurementId !== id) throw new BadRequestException("实际采购批次不属于该综合采购申请");
    if (batch.status === "voided") throw new ConflictException("实际采购批次已作废，不能发起付款");
    const batchCompanyMismatch = input.paymentSubjectKind === undefined && batch.companyEntityId != null && batch.companyEntityId !== input.companyEntityId;
    if (batch.projectId !== input.projectId || batchCompanyMismatch) throw new BadRequestException("付款项目或费用承担公司必须与实际采购批次一致");
    if ((input.applicantUserId && input.applicantUserId !== actorUserId) || input.lines) throw new BadRequestException("综合采购批次付款请使用当前综合部经办人及采购原始资料");
    const position = await tx.position.findUnique({ where: { key: "comprehensive_director" }, select: { id: true } });
    const director = position
      ? await tx.userPosition.findFirst({ where: { userId: actorUserId, projectId: null, positionId: position.id }, select: { id: true } })
      : null;
    if (!director) throw new ForbiddenException("综合采购付款由公司综合部主管统一发起");
    const fingerprint = procurementPaymentFingerprint(input, actorUserId);
    const existingBatchClaim = await tx.expenseClaim.findUnique({ where: { generalProcurementRequestKey: input.generalProcurementRequestKey } });
    if (existingBatchClaim) {
      if (existingBatchClaim.generalProcurementFingerprint !== fingerprint) throw new ConflictException("重复请款内容不一致，请刷新后核对");
      return { fingerprint, existing: existingBatchClaim };
    }
    if (!assertBatchCommit) throw new ConflictException("实际采购批次容量校验未启用，请联系管理员核对");
    await assertBatchCommit(tx, { batchId: batch.id, amountCents: amount });
    return { fingerprint, existing: null };
  }
  if (input.claimType !== "incidental_expense" || !input.generalProcurementRequestKey) throw new BadRequestException("请从综合采购申请重新发起付款");
  if ((input.applicantUserId && input.applicantUserId !== actorUserId) || input.applicantName || input.applicantPhone || input.factWitnessUserId || input.loanExpectedClearanceOn || input.lines) {
    throw new BadRequestException("综合采购付款请使用当前经办人及采购原始资料");
  }
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "GeneralProcurement" WHERE "id" = ${id} FOR UPDATE`);
  const source = await tx.generalProcurement.findUnique({ where: { id } });
  if (!source) throw new ConflictException("关联的综合采购申请不存在");
  if (typeof (tx as { expenseClaimProcurementLink?: { findFirst?: unknown } }).expenseClaimProcurementLink?.findFirst === "function") {
    await assertProcurementFreeOfActiveReimbursementLinks(tx, {
      kind: "general",
      procurementId: source.id,
      actionLabel: "综合采购直付请款"
    });
  }

  if (source.requestProtocolVersion === 2) {
    if (source.status !== "approved_pending_procurement") {
      throw new ConflictException("只有审批通过并待采购办理的综合采购申请可以直接发起付款审批");
    }
    const actor = await generalRequestActor(
      tx,
      new ProjectVisibilityService(prisma),
      actorUserId,
      source.projectId
    );
    const canInitiate =
      source.applicantUserId === actorUserId ||
      actor.globalRoleKeys.some((role) =>
        ["comprehensive_director", "comprehensive_staff"].includes(role)
      ) ||
      actor.projectRoleKeys.some((role) =>
        ["comprehensive_director", "comprehensive_staff"].includes(role)
      );
    if (!canInitiate) {
      throw new ForbiddenException("只有综合部（综合主管/综合员）或原综合采购发起人可以直接发起综合采购付款审批");
    }
    const requestedProjectId = input.projectId?.trim() || null;
    if (source.scope === "project") {
      if (!source.projectId || requestedProjectId !== source.projectId) {
        throw new BadRequestException("请款项目必须与原综合采购申请所属项目一致");
      }
    } else if (requestedProjectId !== null) {
      throw new BadRequestException("公司日常综合采购付款不应填写项目");
    }
    if (`procurement_${source.category}` !== input.incidentalExpenseCategory) {
      throw new BadRequestException("请款费用类别必须与原综合采购申请类别一致");
    }
    const companyMismatch =
      input.paymentSubjectKind === undefined &&
      source.companyEntityId != null &&
      source.companyEntityId !== input.companyEntityId;
    if (companyMismatch) {
      throw new BadRequestException("请款费用承担公司必须与采购申请一致");
    }
    const fingerprint = procurementPaymentFingerprint(input, actorUserId);
    const deleted = await tx.auditLog.findFirst({
      where: {
        action: "expense_claim.draft.delete",
        metadata: { path: ["requestKey"], equals: input.generalProcurementRequestKey }
      },
      select: { id: true }
    });
    if (deleted) throw new ConflictException("此付款草稿已删除，请重新发起请款");
    const existing = await tx.expenseClaim.findUnique({
      where: { generalProcurementRequestKey: input.generalProcurementRequestKey }
    });
    if (existing) {
      if (existing.generalProcurementFingerprint !== fingerprint) {
        throw new ConflictException("重复请款内容不一致，请刷新后核对");
      }
      return { fingerprint, existing };
    }
    return { fingerprint, existing: null };
  }

  if (source.status === "closed") {
    throw new ConflictException("原综合采购申请已办结，不能继续发起付款审批");
  }
  if (source.status !== "archived") {
    throw new ConflictException("采购申请完成审批并由综合部归档后才能请款");
  }
  if (source.requestProtocolVersion !== 1 || source.projectId == null) {
    throw new ConflictException("请从实际采购记录办理后续付款");
  }
  const actor = await generalRequestActor(
    tx,
    new ProjectVisibilityService(prisma),
    actorUserId,
    source.projectId
  );
  const canInitiate =
    source.applicantUserId === actorUserId ||
    actor.globalRoleKeys.some((role) =>
      ["comprehensive_director", "comprehensive_staff"].includes(role)
    ) ||
    actor.projectRoleKeys.some((role) =>
      ["comprehensive_director", "comprehensive_staff"].includes(role)
    );
  if (!canInitiate) {
    throw new ForbiddenException("只有综合部（综合主管/综合员）或原综合采购发起人可以直接发起综合采购付款审批");
  }
  const requestedProjectId = input.projectId?.trim() || null;
  const companyMismatch =
    input.paymentSubjectKind === undefined &&
    source.companyEntityId != null &&
    source.companyEntityId !== input.companyEntityId;
  if (
    source.projectId !== requestedProjectId ||
    companyMismatch ||
    `procurement_${source.category}` !== input.incidentalExpenseCategory
  ) {
    throw new BadRequestException("请款项目、费用承担公司和类别必须与采购申请一致");
  }
  const fingerprint = procurementPaymentFingerprint(input, actorUserId);
  const deleted = await tx.auditLog.findFirst({
    where: {
      action: "expense_claim.draft.delete",
      metadata: { path: ["requestKey"], equals: input.generalProcurementRequestKey }
    },
    select: { id: true }
  });
  if (deleted) throw new ConflictException("此付款草稿已删除，请重新发起请款");
  const existing = await tx.expenseClaim.findUnique({
    where: { generalProcurementRequestKey: input.generalProcurementRequestKey }
  });
  if (existing) {
    if (existing.generalProcurementFingerprint !== fingerprint) {
      throw new ConflictException("重复请款内容不一致，请刷新后核对");
    }
    return { fingerprint, existing };
  }
  return { fingerprint, existing: null };
}
