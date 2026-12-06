import { lockMasterDataRow } from "../master-data/master-data-lifecycle";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException
} from "@nestjs/common";
import { createHash } from "node:crypto";
import type { CreateGlobalInvoiceDto } from "./dto/create-global-invoice.dto";
import type { VoidGlobalInvoiceDto } from "./dto/void-global-invoice.dto";
import type { CreateRedGlobalInvoiceDto } from "./dto/create-red-global-invoice.dto";
import type { CreateReissueGlobalInvoiceDto } from "./dto/create-reissue-global-invoice.dto";
import {
  loadGlobalInvoiceRoles,
  requireGlobalFinanceDirector,
  requireGlobalInvoiceManager
} from "./invoice-ledger-access";
import {
  type InvoiceLedgerDependencies,
  requiredExpectedRevision,
  requiredId,
  requiredUuidV4,
  runSerializable,
  runWrite,
  sumBigInt
} from "./invoice-ledger-common";
import {
  lockInvoiceByIdentity,
  positiveMoney,
  prepareInvoiceHeader,
  requiredText
} from "./invoice-ledger-records";

export async function globalInvoiceCapabilities(
  deps: Pick<InvoiceLedgerDependencies, "prisma">,
  actorUserId: string
) {
  const roles = await loadGlobalInvoiceRoles(deps.prisma, actorUserId);
  const create = roles.some((role) => role.key === "finance_staff" || role.key === "finance_director");
  const correct = roles.some((role) => role.key === "finance_director");
  return { create, correct };
}

export async function listGlobalInvoices(deps: Pick<InvoiceLedgerDependencies, "globalInvoiceCapabilities" | "prisma">, actorUserId: string) {
  const capabilities = await deps.globalInvoiceCapabilities(actorUserId);
  if (!capabilities.create) throw new ForbiddenException("当前账号无权查看全局发票");
  const invoices = await deps.prisma.invoiceRecord.findMany({
    where: {
      projectId: null,
      sourceBusinessType: { in: ["global_clearing_invoice", "global_clearing_invoice_red", "global_clearing_invoice_reissue"] }
    },
    select: {
      id: true, invoiceType: true, identityKind: true, invoiceCode: true,
      invoiceNumber: true, externalIdentifier: true, issueDate: true,
      sellerName: true, totalAmountCents: true, direction: true,
      sourceBusinessType: true, fileId: true, revision: true,
      taxRateSnapshot: true, status: true, owningCompanyEntityId: true
    },
    orderBy: [{ issueDate: "desc" }, { createdAt: "desc" }]
  });
  const allocations = await deps.prisma.invoiceClearingAllocation.findMany({
    where: { invoiceRecordId: { in: invoices.map((invoice) => invoice.id) } },
    select: { id: true, invoiceRecordId: true, amountCents: true, reversesAllocationId: true, createdAt: true },
    orderBy: { createdAt: "desc" }
  });
  return invoices.map((invoice) => ({
    ...invoice,
    totalAmountCents: invoice.totalAmountCents.toString(),
    taxRateSnapshot: invoice.taxRateSnapshot?.toFixed(6) ?? null,
    allocations: allocations.filter((allocation) => allocation.invoiceRecordId === invoice.id).map((allocation) => ({
      ...allocation,
      amountCents: allocation.amountCents.toString()
    }))
  }));
}

export async function listGlobalInvoiceEvidenceRepairImpacts(deps: Pick<InvoiceLedgerDependencies, "globalInvoiceCapabilities" | "prisma">, actorUserId: string) {
  const capabilities = await deps.globalInvoiceCapabilities(actorUserId);
  if (!capabilities.create) {
    throw new ForbiddenException("当前账号无权查看全局发票证据修复状态");
  }
  const impacts = await deps.prisma.invoiceEvidenceRepairImpact.findMany({
    orderBy: [{ createdAt: "desc" }, { id: "desc" }]
  });
  const resolutions = impacts.length
    ? await deps.prisma.invoiceEvidenceRepairResolution.findMany({
        where: { impactId: { in: impacts.map((impact) => impact.id) } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }]
      })
    : [];
  const invoiceIds = Array.from(new Set([
    ...impacts.map((impact) => impact.invoiceRecordId),
    ...resolutions.map((resolution) => resolution.replacementInvoiceRecordId)
  ]));
  const invoices = invoiceIds.length
    ? await deps.prisma.invoiceRecord.findMany({
        where: { id: { in: invoiceIds } },
        select: {
          id: true,
          revision: true,
          invoiceCode: true,
          invoiceNumber: true,
          externalIdentifier: true,
          sellerName: true,
          totalAmountCents: true,
          fileId: true
        }
      })
    : [];
  return impacts.map((impact) => {
    const resolution = resolutions.find((row) => row.impactId === impact.id) ?? null;
    const invalidatedInvoice = invoices.find((invoice) => invoice.id === impact.invoiceRecordId);
    const replacementInvoice = resolution
      ? invoices.find((invoice) => invoice.id === resolution.replacementInvoiceRecordId)
      : undefined;
    return {
      ...impact,
      invalidatedAmountCents: impact.invalidatedAmountCents.toString(),
      invalidatedInvoice: invalidatedInvoice ? {
        ...invalidatedInvoice,
        totalAmountCents: invalidatedInvoice.totalAmountCents.toString()
      } : null,
      resolution: resolution ? {
        ...resolution,
        replacementInvoice: replacementInvoice ? {
          ...replacementInvoice,
          totalAmountCents: replacementInvoice.totalAmountCents.toString()
        } : null
      } : null
    };
  });
}

export async function createGlobalInvoice(deps: Pick<InvoiceLedgerDependencies, "audit" | "files" | "prisma">, actorUserId: string, input: CreateGlobalInvoiceDto) {
  const header = prepareInvoiceHeader(input, true);
  const idempotencyKey = requiredUuidV4(input.idempotencyKey);
  const expectedRevision = requiredExpectedRevision(input.expectedRevision);
  if (expectedRevision !== 0) throw new ConflictException("新建发票的预期版本必须为 0");
  const fingerprint = createHash("sha256").update(JSON.stringify([
    "global-invoice", 2, actorUserId, null, expectedRevision,
    header.identityKey, header.identityKind,
    header.owningCompanyEntityId, header.direction, header.invoiceType, header.voucherType,
    header.invoiceCode, header.invoiceNumber, header.externalIdentifier,
    header.issueDate.toISOString(), header.sellerName, header.sellerTaxId,
    header.buyerName, header.buyerTaxId,
    header.taxExclusiveAmountCents.toString(), header.taxAmountCents.toString(),
    header.totalAmountCents.toString(), header.taxRateSnapshot?.toFixed(6),
    header.totalAmountCents.toString(), header.fileId
  ]), "utf8").digest("hex");
  await deps.files.assertCanDownloadFileById(header.fileId, actorUserId);
  return runWrite(() => runSerializable(deps, async (tx) => {
    await requireGlobalInvoiceManager(tx, actorUserId);
    const replay = await tx.invoiceRecord.findUnique({ where: { commandIdempotencyKey: idempotencyKey } });
    if (replay) {
      if (replay.commandFingerprint !== fingerprint) throw new ConflictException("幂等键已用于不同的全局发票请求");
      return { id: replay.id, replayed: true };
    }
    const existing = await lockInvoiceByIdentity(tx, header.identityKey);
    if (existing) throw new ConflictException("该发票身份已用于不同的发票事实");
    const file = await deps.files.assertFileHasNoBusinessBinding(tx, header.fileId);
    if (file.uploadedByUserId !== actorUserId) throw new ForbiddenException("只能登记本人上传且尚未绑定的发票文件");
    await lockMasterDataRow(tx, "CompanyEntity", header.owningCompanyEntityId);
    const owningCompany = await tx.companyEntity.findUnique({ where: { id: header.owningCompanyEntityId, isActive: true }, select: { id: true } });
    if (!owningCompany) throw new ConflictException("我方公司不存在或已停用，不能登记新发票");
    const invoice = await tx.invoiceRecord.create({ data: {
      projectId: null, identityKey: header.identityKey, identityKind: header.identityKind,
      owningCompanyEntityId: header.owningCompanyEntityId, direction: header.direction,
      invoiceType: header.invoiceType, voucherType: header.voucherType, invoiceCode: header.invoiceCode, invoiceNumber: header.invoiceNumber,
      externalIdentifier: header.externalIdentifier, issueDate: header.issueDate,
      sellerName: header.sellerName, sellerTaxId: header.sellerTaxId,
      buyerName: header.buyerName, buyerTaxId: header.buyerTaxId,
      taxExclusiveAmountCents: header.taxExclusiveAmountCents, taxAmountCents: header.taxAmountCents,
      taxRateSnapshot: header.taxRateSnapshot,
      totalAmountCents: header.totalAmountCents, allocatableAmountCents: header.totalAmountCents,
      fileId: header.fileId, uploadedByUserId: actorUserId,
      sourceBusinessType: "global_clearing_invoice", sourceBusinessId: header.identityKey,
      sourceProcurementId: null,
      commandIdempotencyKey: idempotencyKey, commandFingerprint: fingerprint,
      revision: expectedRevision
    } });
    await deps.audit.record(tx, { actorUserId, action: "invoice.global.create", businessType: "invoice_record", businessId: invoice.id, metadata: { owningCompanyEntityId: header.owningCompanyEntityId, direction: header.direction, totalAmountCents: header.totalAmountCents.toString(), expectedRevision } });
    return { id: invoice.id, replayed: false };
  }));
}

export async function voidGlobalInvoice(deps: Pick<InvoiceLedgerDependencies, "audit" | "prisma">, invoiceRecordId: string, actorUserId: string, input: VoidGlobalInvoiceDto) {
  const normalizedInvoiceRecordId = requiredId(invoiceRecordId, "请选择需要作废的全局发票");
  const reasonCode = requiredText(input.reasonCode, "作废原因", 100);
  const idempotencyKey = requiredUuidV4(input.idempotencyKey);
  const expectedRevision = requiredExpectedRevision(input.expectedRevision);
  if (input.confirmVoid !== true) throw new BadRequestException("请明确确认作废发票");
  const requestFingerprint = createHash("sha256").update(JSON.stringify([
    "global-invoice-void", 2, actorUserId, normalizedInvoiceRecordId, reasonCode,
    expectedRevision, true
  ]), "utf8").digest("hex");
  return runWrite(() => runSerializable(deps, async (tx) => {
    await requireGlobalFinanceDirector(tx, actorUserId);
    const replay = await tx.invoiceLifecycleEvent.findUnique({ where: { idempotencyKey } });
    if (replay) {
      if (replay.requestFingerprint !== requestFingerprint) throw new ConflictException("幂等键已用于不同的发票作废请求");
      return { id: replay.id, replayed: true };
    }
    const invoice = await tx.invoiceRecord.findUnique({ where: { id: normalizedInvoiceRecordId } });
    if (!invoice || invoice.projectId !== null || !["global_clearing_invoice", "global_clearing_invoice_red", "global_clearing_invoice_reissue"].includes(invoice.sourceBusinessType)) {
      throw new NotFoundException("可作废的全局发票不存在");
    }
    const priorVoid = await tx.invoiceLifecycleEvent.findFirst({
      where: { invoiceRecordId: invoice.id, kind: { in: ["void"] } },
      select: { id: true }
    });
    if (priorVoid) throw new ConflictException("发票已经作废");
    if (invoice.revision !== expectedRevision) throw new ConflictException("发票版本已变化，请刷新后重试");
    const allocationRows = await tx.invoiceClearingAllocation.findMany({
      where: { invoiceRecordId: invoice.id },
      orderBy: { id: "asc" }
    });
    const originalAllocations = allocationRows.filter((allocation) => !allocation.reversesAllocationId);
    const originalAllocationIds = originalAllocations.map((allocation) => allocation.id);
    const redReferences = originalAllocationIds.length
      ? await tx.invoiceRedAllocationReference.findMany({
          where: { blueInvoiceAllocationId: { in: originalAllocationIds } },
          select: { blueInvoiceAllocationId: true, amountCents: true }
        })
      : [];
    const impactPlans = originalAllocations.flatMap((allocation) => {
      const reversedAmountCents = allocationRows
        .filter((row) => row.reversesAllocationId === allocation.id)
        .reduce((sum, row) => sum + row.amountCents, 0n);
      const redAmountCents = redReferences
        .filter((reference) => reference.blueInvoiceAllocationId === allocation.id)
        .reduce((sum, reference) => sum + reference.amountCents, 0n);
      const invalidatedAmountCents = allocation.amountCents - reversedAmountCents - redAmountCents;
      return invalidatedAmountCents > 0n
        ? [{ allocation, invalidatedAmountCents }]
        : [];
    });
    const claimedRevision = await tx.invoiceRecord.updateMany({
      where: { id: invoice.id, revision: expectedRevision },
      data: { revision: { increment: 1 } }
    });
    if (claimedRevision.count !== 1) throw new ConflictException("发票版本已变化，请刷新后重试");
    const event = await tx.invoiceLifecycleEvent.create({ data: {
      invoiceRecordId: invoice.id, kind: "void", reasonCode, createdByUserId: actorUserId,
      idempotencyKey, requestFingerprint
    } });
    for (const plan of impactPlans) {
      await tx.invoiceEvidenceRepairImpact.create({
        data: {
          lifecycleEventId: event.id,
          invoiceRecordId: invoice.id,
          allocationId: plan.allocation.id,
          projectId: plan.allocation.projectId,
          clearingCaseId: plan.allocation.clearingCaseId,
          clearingEventVersionId: plan.allocation.clearingEventVersionId,
          invalidatedAmountCents: plan.invalidatedAmountCents,
          reasonCode,
          actualActorUserId: actorUserId,
          delegatorUserId: null
        }
      });
    }
    await deps.audit.record(tx, { actorUserId, action: "invoice.global.void", businessType: "invoice_lifecycle_event", businessId: event.id, metadata: { invoiceRecordId: invoice.id, reasonCode, expectedRevision } });
    return { id: event.id, replayed: false };
  }));
}

export async function createRedGlobalInvoice(deps: Pick<InvoiceLedgerDependencies, "audit" | "files" | "prisma">, actorUserId: string, input: CreateRedGlobalInvoiceDto) {
  const header = prepareInvoiceHeader(input, true);
  const blueInvoiceRecordId = requiredId(input.blueInvoiceRecordId, "请选择对应蓝字发票");
  const reasonCode = requiredText(input.reasonCode, "红字原因", 100);
  const idempotencyKey = requiredUuidV4(input.idempotencyKey);
  const expectedRevision = requiredExpectedRevision(input.expectedRevision);
  if (input.confirmRed !== true) throw new BadRequestException("请明确确认开具红字发票");
  const references = input.blueAllocationReferences.map((reference) => ({
    blueInvoiceAllocationId: requiredId(reference.blueInvoiceAllocationId, "请选择蓝字清算发票分配"),
    amountCents: positiveMoney(reference.amountCents, "红字引用金额")
  })).sort((left, right) => left.blueInvoiceAllocationId.localeCompare(right.blueInvoiceAllocationId));
  if (new Set(references.map((reference) => reference.blueInvoiceAllocationId)).size !== references.length) throw new BadRequestException("红字不能重复引用同一蓝字清算发票分配");
  if (sumBigInt(references.map((reference) => reference.amountCents)) !== header.totalAmountCents) throw new BadRequestException("红字逐笔引用金额之和必须等于红字价税合计金额");
  const requestFingerprint = createHash("sha256").update(JSON.stringify([
    "global-invoice-red", 2, actorUserId, null, expectedRevision, blueInvoiceRecordId,
    header.identityKey, header.identityKind, header.owningCompanyEntityId,
    header.direction, header.invoiceType, header.voucherType, header.invoiceCode, header.invoiceNumber,
    header.externalIdentifier, header.issueDate, header.sellerName, header.sellerTaxId,
    header.buyerName, header.buyerTaxId, header.taxExclusiveAmountCents.toString(),
    header.taxAmountCents.toString(), header.taxRateSnapshot?.toFixed(6),
    header.totalAmountCents.toString(), header.fileId,
    reasonCode, true,
    references.map((reference) => [reference.blueInvoiceAllocationId, reference.amountCents.toString()])
  ]), "utf8").digest("hex");
  await deps.files.assertCanDownloadFileById(header.fileId, actorUserId);
  return runWrite(() => runSerializable(deps, async (tx) => {
    await requireGlobalFinanceDirector(tx, actorUserId);
    const replay = await tx.invoiceLifecycleEvent.findUnique({ where: { idempotencyKey } });
    if (replay) {
      if (replay.requestFingerprint !== requestFingerprint) throw new ConflictException("幂等键已用于不同的红字发票请求");
      return { id: replay.relatedInvoiceRecordId, lifecycleEventId: replay.id, replayed: true };
    }
    const blue = await tx.invoiceRecord.findUnique({ where: { id: blueInvoiceRecordId } });
    if (!blue || blue.projectId !== null || blue.sourceBusinessType !== "global_clearing_invoice") throw new NotFoundException("对应蓝字全局发票不存在");
    const priorVoid = await tx.invoiceLifecycleEvent.findFirst({
      where: { invoiceRecordId: blue.id, kind: { in: ["void"] } },
      select: { id: true }
    });
    if (priorVoid) throw new ConflictException("已作废发票不能开具红字发票");
    if (blue.revision !== expectedRevision) throw new ConflictException("发票版本已变化，请刷新后重试");
    if (blue.owningCompanyEntityId !== header.owningCompanyEntityId || blue.direction !== header.direction) {
      throw new ConflictException("红字发票必须保持蓝字发票归属公司和进销项方向");
    }
    const existing = await lockInvoiceByIdentity(tx, header.identityKey);
    if (existing) throw new ConflictException("该发票身份已用于不同的发票事实");
    const allocations = await Promise.all(references.map((reference) => tx.invoiceClearingAllocation.findUnique({ where: { id: reference.blueInvoiceAllocationId } })));
    if (allocations.some((allocation, index) => !allocation || allocation.invoiceRecordId !== blue.id || allocation.reversesAllocationId || allocation.amountCents < references[index].amountCents)) throw new ConflictException("红字必须逐笔精确引用仍有效的蓝字清算发票分配");
    const existingRedReferences = await tx.invoiceRedAllocationReference.findMany({
      where: {
        blueInvoiceAllocationId: {
          in: references.map((reference) => reference.blueInvoiceAllocationId)
        }
      },
      select: { blueInvoiceAllocationId: true, amountCents: true }
    });
    const reversals = await tx.invoiceClearingAllocation.findMany({ where: { reversesAllocationId: { in: references.map((reference) => reference.blueInvoiceAllocationId) } }, select: { reversesAllocationId: true, amountCents: true } });
    const overAllocatedReference = references.find((reference, index) => {
      const redAmount = existingRedReferences
        .filter((row) => row.blueInvoiceAllocationId === reference.blueInvoiceAllocationId)
        .reduce((sum, row) => sum + row.amountCents, 0n);
      const reversedAmount = reversals
        .filter((row) => row.reversesAllocationId === reference.blueInvoiceAllocationId)
        .reduce((sum, row) => sum + row.amountCents, 0n);
      return redAmount + reversedAmount + reference.amountCents > allocations[index]!.amountCents;
    });
    if (overAllocatedReference) {
      if (existingRedReferences.some((row) => row.blueInvoiceAllocationId === overAllocatedReference.blueInvoiceAllocationId)) {
        throw new ConflictException("蓝字清算发票分配已被其他红字生命周期引用");
      }
      throw new ConflictException("红字引用与普通逆向累计超过原清算发票分配金额");
    }
    const file = await deps.files.assertFileHasNoBusinessBinding(tx, header.fileId);
    if (file.uploadedByUserId !== actorUserId) throw new ForbiddenException("只能登记本人上传且尚未绑定的发票文件");
    const claimedRevision = await tx.invoiceRecord.updateMany({
      where: { id: blue.id, revision: expectedRevision },
      data: { revision: { increment: 1 } }
    });
    if (claimedRevision.count !== 1) throw new ConflictException("发票版本已变化，请刷新后重试");
    const red = await tx.invoiceRecord.create({ data: { projectId: null, identityKey: header.identityKey, identityKind: header.identityKind, owningCompanyEntityId: header.owningCompanyEntityId, direction: header.direction, invoiceType: header.invoiceType, voucherType: header.voucherType, invoiceCode: header.invoiceCode, invoiceNumber: header.invoiceNumber, externalIdentifier: header.externalIdentifier, issueDate: header.issueDate, sellerName: header.sellerName, sellerTaxId: header.sellerTaxId, buyerName: header.buyerName, buyerTaxId: header.buyerTaxId, taxExclusiveAmountCents: header.taxExclusiveAmountCents, taxAmountCents: header.taxAmountCents, taxRateSnapshot: header.taxRateSnapshot, totalAmountCents: header.totalAmountCents, allocatableAmountCents: header.totalAmountCents, fileId: header.fileId, uploadedByUserId: actorUserId, sourceBusinessType: "global_clearing_invoice_red", sourceBusinessId: header.identityKey, sourceProcurementId: null, commandIdempotencyKey: idempotencyKey, commandFingerprint: requestFingerprint } });
    const event = await tx.invoiceLifecycleEvent.create({ data: { invoiceRecordId: blue.id, relatedInvoiceRecordId: red.id, kind: "red", reasonCode, createdByUserId: actorUserId, delegatorUserId: null, idempotencyKey, requestFingerprint } });
    for (const [index, reference] of references.entries()) {
      await tx.invoiceRedAllocationReference.create({ data: { lifecycleEventId: event.id, redInvoiceRecordId: red.id, blueInvoiceAllocationId: reference.blueInvoiceAllocationId, amountCents: reference.amountCents } });
      const allocation = allocations[index]!;
      await tx.invoiceEvidenceRepairImpact.create({ data: {
        lifecycleEventId: event.id,
        invoiceRecordId: blue.id,
        allocationId: allocation.id,
        projectId: allocation.projectId,
        clearingCaseId: allocation.clearingCaseId,
        clearingEventVersionId: allocation.clearingEventVersionId,
        invalidatedAmountCents: reference.amountCents,
        reasonCode,
        actualActorUserId: actorUserId,
        delegatorUserId: null
      } });
    }
    await deps.audit.record(tx, { actorUserId, action: "invoice.global.red.create", businessType: "invoice_lifecycle_event", businessId: event.id, metadata: { blueInvoiceRecordId: blue.id, redInvoiceRecordId: red.id, reasonCode, expectedRevision, explicitConfirmation: true } });
    return { id: red.id, lifecycleEventId: event.id, replayed: false };
  }));
}

export async function createReissueGlobalInvoice(deps: Pick<InvoiceLedgerDependencies, "audit" | "files" | "prisma">, actorUserId: string, input: CreateReissueGlobalInvoiceDto) {
  const header = prepareInvoiceHeader(input, true);
  const originalInvoiceRecordId = requiredId(input.originalInvoiceRecordId, "请选择需要重开的原发票");
  const reasonCode = requiredText(input.reasonCode, "重开原因", 100);
  const idempotencyKey = requiredUuidV4(input.idempotencyKey);
  const expectedRevision = requiredExpectedRevision(input.expectedRevision);
  if (input.confirmReissue !== true) throw new BadRequestException("请明确确认重开发票");
  const requestFingerprint = createHash("sha256").update(JSON.stringify([
    "global-invoice-reissue", 2, actorUserId, null, expectedRevision, originalInvoiceRecordId,
    header.identityKey, header.identityKind, header.owningCompanyEntityId,
    header.direction, header.invoiceType, header.voucherType, header.invoiceCode, header.invoiceNumber,
    header.externalIdentifier, header.issueDate.toISOString(), header.sellerName,
    header.sellerTaxId, header.buyerName, header.buyerTaxId,
    header.taxExclusiveAmountCents.toString(), header.taxAmountCents.toString(),
    header.taxRateSnapshot?.toFixed(6), header.totalAmountCents.toString(), header.fileId, reasonCode, true
  ]), "utf8").digest("hex");
  await deps.files.assertCanDownloadFileById(header.fileId, actorUserId);
  return runWrite(() => runSerializable(deps, async (tx) => {
    await requireGlobalFinanceDirector(tx, actorUserId);
    const replay = await tx.invoiceLifecycleEvent.findUnique({ where: { idempotencyKey } });
    if (replay) {
      if (replay.requestFingerprint !== requestFingerprint) throw new ConflictException("幂等键已用于不同的发票重开请求");
      return { id: replay.relatedInvoiceRecordId, lifecycleEventId: replay.id, replayed: true };
    }
    const original = await tx.invoiceRecord.findUnique({ where: { id: originalInvoiceRecordId } });
    if (!original || original.projectId !== null || !["global_clearing_invoice", "global_clearing_invoice_red", "global_clearing_invoice_reissue"].includes(original.sourceBusinessType)) throw new NotFoundException("需要重开的全局发票不存在");
    if (original.revision !== expectedRevision) throw new ConflictException("发票版本已变化，请刷新后重试");
    if (original.owningCompanyEntityId !== header.owningCompanyEntityId || original.direction !== header.direction) throw new ConflictException("重开发票必须保持原发票归属公司和进销项方向");
    const existing = await lockInvoiceByIdentity(tx, header.identityKey);
    if (existing) throw new ConflictException("该发票身份已用于不同的发票事实");
    const file = await deps.files.assertFileHasNoBusinessBinding(tx, header.fileId);
    if (file.uploadedByUserId !== actorUserId) throw new ForbiddenException("只能登记本人上传且尚未绑定的发票文件");
    const claimedRevision = await tx.invoiceRecord.updateMany({
      where: { id: original.id, revision: expectedRevision },
      data: { revision: { increment: 1 } }
    });
    if (claimedRevision.count !== 1) throw new ConflictException("发票版本已变化，请刷新后重试");
    const reissued = await tx.invoiceRecord.create({ data: { projectId: null, identityKey: header.identityKey, identityKind: header.identityKind, owningCompanyEntityId: header.owningCompanyEntityId, direction: header.direction, invoiceType: header.invoiceType, voucherType: header.voucherType, invoiceCode: header.invoiceCode, invoiceNumber: header.invoiceNumber, externalIdentifier: header.externalIdentifier, issueDate: header.issueDate, sellerName: header.sellerName, sellerTaxId: header.sellerTaxId, buyerName: header.buyerName, buyerTaxId: header.buyerTaxId, taxExclusiveAmountCents: header.taxExclusiveAmountCents, taxAmountCents: header.taxAmountCents, taxRateSnapshot: header.taxRateSnapshot, totalAmountCents: header.totalAmountCents, allocatableAmountCents: header.totalAmountCents, fileId: header.fileId, uploadedByUserId: actorUserId, sourceBusinessType: "global_clearing_invoice_reissue", sourceBusinessId: header.identityKey, sourceProcurementId: null, commandIdempotencyKey: idempotencyKey, commandFingerprint: requestFingerprint } });
    const event = await tx.invoiceLifecycleEvent.create({ data: { invoiceRecordId: original.id, relatedInvoiceRecordId: reissued.id, kind: "reissue", reasonCode, createdByUserId: actorUserId, idempotencyKey, requestFingerprint } });
    await deps.audit.record(tx, { actorUserId, action: "invoice.global.reissue.create", businessType: "invoice_lifecycle_event", businessId: event.id, metadata: { originalInvoiceRecordId: original.id, reissuedInvoiceRecordId: reissued.id, reasonCode, expectedRevision, explicitConfirmation: true } });
    return { id: reissued.id, lifecycleEventId: event.id, replayed: false };
  }));
}
