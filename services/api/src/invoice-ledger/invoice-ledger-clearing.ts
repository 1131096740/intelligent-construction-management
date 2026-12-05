import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import type { ReverseInvoiceClearingAllocationDto } from "./dto/reverse-invoice-clearing-allocation.dto";
import type { CreateInvoiceClearingAllocationDto } from "./dto/create-invoice-clearing-allocation.dto";
import type { ResolveInvoiceEvidenceRepairDto } from "./dto/resolve-invoice-evidence-repair.dto";
import { requireClearingFinanceDirector } from "./invoice-ledger-access";
import {
  type InvoiceLedgerDependencies,
  requiredExpectedRevision,
  requiredId,
  requiredUuidV4,
  runSerializable,
  runWrite
} from "./invoice-ledger-common";
import {
  optionalText,
  positiveMoney,
  requiredText
} from "./invoice-ledger-records";

export async function resolveEvidenceRepairImpact(
  deps: Pick<InvoiceLedgerDependencies, "audit" | "companyRoles" | "prisma">,
  impactId: string,
  actorUserId: string,
  input: ResolveInvoiceEvidenceRepairDto
) {
  const normalizedImpactId = requiredId(
    impactId,
    "请选择需要修复的发票证据影响"
  );
  const replacementInvoiceRecordId = requiredId(
    input.replacementInvoiceRecordId,
    "请选择替代发票"
  );
  const replacementFileId = requiredId(
    input.replacementFileId,
    "请选择替代发票文件"
  );
  const reasonCode = requiredText(input.reasonCode, "证据修复原因", 100);
  const idempotencyKey = requiredUuidV4(input.idempotencyKey);
  const expectedRevision = requiredExpectedRevision(input.expectedRevision);
  const requestedDelegatorUserId = optionalText(input.delegatorUserId, 128);
  if (input.confirmRepair !== true) {
    throw new BadRequestException("请明确确认修复发票证据");
  }
  const requestFingerprint = createHash("sha256")
    .update(
      JSON.stringify([
        "invoice-evidence-repair-resolve",
        1,
        actorUserId,
        requestedDelegatorUserId,
        expectedRevision,
        normalizedImpactId,
        replacementInvoiceRecordId,
        replacementFileId,
        reasonCode,
        true
      ]),
      "utf8"
    )
    .digest("hex");

  return runWrite(() =>
    runSerializable(deps, async (tx) => {
      const impact = await tx.invoiceEvidenceRepairImpact.findUnique({
        where: { id: normalizedImpactId }
      });
      if (!impact) {
        throw new NotFoundException("待修复发票证据不存在");
      }
      const delegatorUserId = await requireClearingFinanceDirector(
        deps,
        tx,
        actorUserId,
        impact.projectId,
        impact.clearingCaseId,
        requestedDelegatorUserId
      );

      const replay = await tx.invoiceEvidenceRepairResolution.findUnique({
        where: { idempotencyKey }
      });
      if (replay) {
        if (replay.requestFingerprint !== requestFingerprint) {
          throw new ConflictException("幂等键已用于不同的发票证据修复请求");
        }
        return { id: replay.id, replayed: true };
      }
      const existingResolution =
        await tx.invoiceEvidenceRepairResolution.findUnique({
          where: { impactId: impact.id }
        });
      if (existingResolution) {
        throw new ConflictException("该发票证据修复已完成");
      }

      const invalidatedInvoice = await tx.invoiceRecord.findUnique({
        where: { id: impact.invoiceRecordId }
      });
      if (
        !invalidatedInvoice ||
        invalidatedInvoice.projectId !== null ||
        ![
          "global_clearing_invoice",
          "global_clearing_invoice_red",
          "global_clearing_invoice_reissue"
        ].includes(invalidatedInvoice.sourceBusinessType)
      ) {
        throw new ConflictException("失效原发票事实不存在或已变化");
      }
      if (invalidatedInvoice.revision !== expectedRevision) {
        throw new ConflictException("发票版本已变化，请刷新后重试");
      }

      const replacementRows = await tx.$queryRaw<
        Array<{
          id: string;
          projectId: string | null;
          owningCompanyEntityId: string | null;
          direction: string | null;
          totalAmountCents: bigint;
          fileId: string;
          sourceBusinessType: string;
        }>
      >(Prisma.sql`
          SELECT
            "id",
            "projectId",
            "owningCompanyEntityId",
            "direction",
            "totalAmountCents",
            "fileId",
            "sourceBusinessType"
          FROM "InvoiceRecord"
          WHERE "id" = ${replacementInvoiceRecordId}
          FOR UPDATE
        `);
      const replacement = replacementRows[0];
      if (
        !replacement ||
        replacement.id === invalidatedInvoice.id ||
        replacement.projectId !== null ||
        ![
          "global_clearing_invoice",
          "global_clearing_invoice_reissue"
        ].includes(replacement.sourceBusinessType)
      ) {
        throw new ConflictException("替代证据必须是有效的全局蓝字或重开发票");
      }
      if (
        replacement.owningCompanyEntityId !==
          invalidatedInvoice.owningCompanyEntityId ||
        replacement.direction !== invalidatedInvoice.direction
      ) {
        throw new ConflictException("替代发票必须保持归属公司和进销项方向");
      }
      if (replacement.fileId !== replacementFileId) {
        throw new ConflictException("替代文件必须是替代发票已绑定的文件快照");
      }
      const invalidatingReplacementEvent =
        await tx.invoiceLifecycleEvent.findFirst({
          where: {
            invoiceRecordId: replacement.id,
            kind: { in: ["void", "red"] }
          },
          select: { id: true }
        });
      if (invalidatingReplacementEvent) {
        throw new ConflictException("替代发票已失效，不能用于证据修复");
      }

      const siblingResolutions =
        await tx.invoiceEvidenceRepairResolution.findMany({
          where: { replacementInvoiceRecordId: replacement.id },
          select: { impactId: true }
        });
      const siblingImpacts = siblingResolutions.length
        ? await tx.invoiceEvidenceRepairImpact.findMany({
            where: {
              id: {
                in: siblingResolutions.map((resolution) => resolution.impactId)
              }
            },
            select: { invalidatedAmountCents: true }
          })
        : [];
      const resolvedAmountCents = siblingImpacts.reduce(
        (total, siblingImpact) =>
          total + siblingImpact.invalidatedAmountCents,
        0n
      );
      if (
        resolvedAmountCents + impact.invalidatedAmountCents >
        replacement.totalAmountCents
      ) {
        throw new ConflictException("替代发票累计修复金额超过票面含税额");
      }

      const claimedRevision = await tx.invoiceRecord.updateMany({
        where: { id: invalidatedInvoice.id, revision: expectedRevision },
        data: { revision: { increment: 1 } }
      });
      if (claimedRevision.count !== 1) {
        throw new ConflictException("发票版本已变化，请刷新后重试");
      }
      const resolution = await tx.invoiceEvidenceRepairResolution.create({
        data: {
          impactId: impact.id,
          invalidatedInvoiceRecordId: invalidatedInvoice.id,
          replacementInvoiceRecordId: replacement.id,
          replacementFileId,
          reasonCode,
          actualActorUserId: actorUserId,
          delegatorUserId,
          expectedRevision,
          idempotencyKey,
          requestFingerprint
        }
      });
      await deps.audit.record(tx, {
        actorUserId,
        action: "invoice.evidence.repair.resolve",
        businessType: "invoice_evidence_repair_resolution",
        businessId: resolution.id,
        metadata: {
          impactId: impact.id,
          invalidatedInvoiceRecordId: invalidatedInvoice.id,
          replacementInvoiceRecordId: replacement.id,
          replacementFileId,
          projectId: impact.projectId,
          clearingCaseId: impact.clearingCaseId,
          clearingEventVersionId: impact.clearingEventVersionId,
          invalidatedAmountCents: impact.invalidatedAmountCents.toString(),
          reasonCode,
          expectedRevision,
          actualActorUserId: actorUserId,
          delegatorUserId,
          explicitConfirmation: true
        }
      });
      return { id: resolution.id, replayed: false };
    })
  );
}

export async function createClearingAllocation(
  deps: Pick<InvoiceLedgerDependencies, "audit" | "companyRoles" | "prisma">,
  actorUserId: string,
  input: CreateInvoiceClearingAllocationDto
) {
  const invoiceRecordId = requiredId(input.invoiceRecordId, "请选择全局发票");
  const clearingCaseId = requiredId(input.clearingCaseId, "请选择清算案件");
  const clearingEventVersionId = requiredId(input.clearingEventVersionId, "请选择已确认清算版本");
  const amountCents = positiveMoney(input.amountCents, "发票清算分配金额");
  const idempotencyKey = requiredUuidV4(input.idempotencyKey);
  const expectedRevision = requiredExpectedRevision(input.expectedRevision);
  const requestedDelegatorUserId = optionalText(input.delegatorUserId, 128);
  const structuredReasonCode = optionalText(input.structuredReasonCode, 100);
  const requestFingerprint = createHash("sha256").update(JSON.stringify([
    "invoice-clearing-allocation", 2, actorUserId, requestedDelegatorUserId, expectedRevision,
    invoiceRecordId, clearingCaseId,
    clearingEventVersionId, amountCents.toString(), structuredReasonCode
  ]), "utf8").digest("hex");
  return runWrite(() => runSerializable(deps, async (tx) => {
    const replay = await tx.invoiceClearingAllocation.findUnique({ where: { idempotencyKey } });
    if (replay) {
      if (replay.requestFingerprint !== requestFingerprint) throw new ConflictException("幂等键已用于不同的发票清算请求");
      return { id: replay.id, replayed: true };
    }
    const [invoice, clearingCase, version] = await Promise.all([
      tx.invoiceRecord.findUnique({ where: { id: invoiceRecordId } }),
      tx.clearingCase.findUnique({ where: { id: clearingCaseId } }),
      tx.clearingEventVersion.findUnique({ where: { id: clearingEventVersionId }, include: { confirmation: true, attestation: true } })
    ]);
    if (!invoice?.owningCompanyEntityId) throw new ConflictException("发票缺少归属我方公司主体，不能用于清算");
    if (invoice.projectId !== null || !["global_clearing_invoice", "global_clearing_invoice_reissue"].includes(invoice.sourceBusinessType)) {
      throw new ConflictException("清分分配只能使用全局蓝字或重开发票");
    }
    if (invoice.revision !== expectedRevision) throw new ConflictException("发票版本已变化，请刷新后重试");
    const invalidatingEvent = await tx.invoiceLifecycleEvent.findFirst({
      where: { invoiceRecordId, kind: { in: ["void", "red"] } },
      select: { id: true }
    });
    if (invalidatingEvent) {
      throw new ConflictException("该发票证据已进入待修复状态，不能新增清分分配");
    }
    if (!clearingCase || !version?.confirmation || version.clearingCaseId !== clearingCase.id) throw new ConflictException("发票分配必须引用同一案件的已确认清算版本");
    if (version.amountCents !== amountCents && (!structuredReasonCode || version.evidenceLevel !== "B" || !version.attestation)) {
      throw new ConflictException("清算额差异必须填写结构化原因并引用已完成 B 级双人确认的清算版本");
    }
    const projectCompany = await tx.projectParticipatingCompany.findFirst({
      where: {
        projectId: clearingCase.projectId,
        companyEntityId: invoice.owningCompanyEntityId,
        effectiveFrom: { lte: new Date() },
        OR: [{ endedAt: null }, { endedAt: { gte: new Date() } }]
      },
      select: { id: true }
    });
    if (!projectCompany) throw new ConflictException("发票归属我方主体未在清算项目有效参与公司范围内");
    const delegatorUserId = await requireClearingFinanceDirector(
      deps,
      tx,
      actorUserId,
      clearingCase.projectId,
      clearingCase.id,
      requestedDelegatorUserId
    );
    const existingAllocations = await tx.invoiceClearingAllocation.findMany({
      where: { invoiceRecordId },
      select: { amountCents: true, reversesAllocationId: true }
    });
    const used = existingAllocations.reduce(
      (total, row) => total + (row.reversesAllocationId ? -row.amountCents : row.amountCents),
      0n
    );
    if (used + amountCents > invoice.totalAmountCents) throw new ConflictException("有效发票清算分配累计超过票面含税额");
    const claimedRevision = await tx.invoiceRecord.updateMany({
      where: { id: invoice.id, revision: expectedRevision },
      data: { revision: { increment: 1 } }
    });
    if (claimedRevision.count !== 1) throw new ConflictException("发票版本已变化，请刷新后重试");
    const allocation = await tx.invoiceClearingAllocation.create({ data: { invoiceRecordId, projectId: clearingCase.projectId, clearingCaseId, clearingEventVersionId, amountCents, structuredReasonCode, createdByUserId: actorUserId, delegatorUserId, idempotencyKey, requestFingerprint } });
    await deps.audit.record(tx, { actorUserId, action: "invoice.clearing.allocate", businessType: "invoice_clearing_allocation", businessId: allocation.id, metadata: { invoiceRecordId, clearingCaseId, clearingEventVersionId, amountCents: amountCents.toString(), expectedRevision, actualActorUserId: actorUserId, delegatorUserId } });
    return { id: allocation.id, replayed: false };
  }));
}

export async function reverseClearingAllocation(
  deps: Pick<InvoiceLedgerDependencies, "audit" | "companyRoles" | "prisma">,
  allocationId: string,
  actorUserId: string,
  input: ReverseInvoiceClearingAllocationDto
) {
  const normalizedAllocationId = requiredId(allocationId, "请选择需要反向的清算发票分配");
  const amountCents = positiveMoney(input.amountCents, "反向分配金额");
  const structuredReasonCode = requiredText(input.structuredReasonCode, "结构化更正原因", 100);
  const idempotencyKey = requiredUuidV4(input.idempotencyKey);
  const expectedRevision = requiredExpectedRevision(input.expectedRevision);
  const requestedDelegatorUserId = optionalText(input.delegatorUserId, 128);
  if (input.confirmReversal !== true) throw new BadRequestException("请明确确认反向清算发票分配");
  const requestFingerprint = createHash("sha256").update(JSON.stringify([
    "invoice-clearing-allocation-reversal", 2, actorUserId, requestedDelegatorUserId, expectedRevision,
    normalizedAllocationId, amountCents.toString(), structuredReasonCode, true
  ]), "utf8").digest("hex");
  return runWrite(() => runSerializable(deps, async (tx) => {
    const replay = await tx.invoiceClearingAllocation.findUnique({ where: { idempotencyKey } });
    if (replay) {
      if (replay.requestFingerprint !== requestFingerprint) throw new ConflictException("幂等键已用于不同的发票清算反向请求");
      return { id: replay.id, replayed: true };
    }
    const allocation = await tx.invoiceClearingAllocation.findUnique({ where: { id: normalizedAllocationId } });
    if (!allocation || allocation.reversesAllocationId) throw new NotFoundException("可反向的清算发票分配不存在");
    const invoice = await tx.invoiceRecord.findUnique({ where: { id: allocation.invoiceRecordId } });
    if (!invoice) throw new ConflictException("发票版本已变化，请刷新后重试");
    const priorVoid = await tx.invoiceLifecycleEvent.findFirst({
      where: { invoiceRecordId: invoice.id, kind: { in: ["void"] } },
      select: { id: true }
    });
    if (priorVoid) throw new ConflictException("已作废发票的清算分配不能反向");
    if (invoice.revision !== expectedRevision) throw new ConflictException("发票版本已变化，请刷新后重试");
    const delegatorUserId = await requireClearingFinanceDirector(
      deps,
      tx,
      actorUserId,
      allocation.projectId,
      allocation.clearingCaseId,
      requestedDelegatorUserId
    );
    const [reversed, redReferences] = await Promise.all([
      tx.invoiceClearingAllocation.aggregate({ where: { reversesAllocationId: allocation.id }, _sum: { amountCents: true } }),
      tx.invoiceRedAllocationReference.findMany({
        where: { blueInvoiceAllocationId: { in: [allocation.id] } },
        select: { amountCents: true }
      })
    ]);
    const redAmountCents = redReferences.reduce((sum, row) => sum + row.amountCents, 0n);
    if ((reversed._sum.amountCents ?? 0n) + redAmountCents + amountCents > allocation.amountCents) {
      throw new ConflictException(
        redAmountCents > 0n
          ? "反向分配与红字引用累计超过原清算发票分配金额"
          : "反向分配金额超过原清算发票分配的剩余有效金额"
      );
    }
    const claimedRevision = await tx.invoiceRecord.updateMany({
      where: { id: invoice.id, revision: expectedRevision },
      data: { revision: { increment: 1 } }
    });
    if (claimedRevision.count !== 1) throw new ConflictException("发票版本已变化，请刷新后重试");
    const reversal = await tx.invoiceClearingAllocation.create({ data: {
      invoiceRecordId: allocation.invoiceRecordId, projectId: allocation.projectId,
      clearingCaseId: allocation.clearingCaseId, clearingEventVersionId: allocation.clearingEventVersionId,
      amountCents, structuredReasonCode, reversesAllocationId: allocation.id,
      createdByUserId: actorUserId, delegatorUserId, idempotencyKey, requestFingerprint
    } });
    await deps.audit.record(tx, { actorUserId, action: "invoice.clearing.allocation.reverse", businessType: "invoice_clearing_allocation", businessId: reversal.id, metadata: { reversesAllocationId: allocation.id, amountCents: amountCents.toString(), structuredReasonCode, expectedRevision, actualActorUserId: actorUserId, delegatorUserId, explicitConfirmation: true } });
    return { id: reversal.id, replayed: false };
  }));
}
