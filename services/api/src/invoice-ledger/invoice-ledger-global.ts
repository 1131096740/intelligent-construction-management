import { ForbiddenException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import type { InvoiceLedgerDependencies } from "./invoice-ledger-common";

async function loadGlobalInvoiceRoles(
  tx: Prisma.TransactionClient | InvoiceLedgerDependencies["prisma"],
  actorUserId: string
) {
  const user = await tx.user.findUnique({
    where: { id: actorUserId },
    select: { id: true, isActive: true }
  });
  if (!user?.isActive) {
    throw new ForbiddenException("当前账号不存在或已停用");
  }
  const positions = await tx.userPosition.findMany({
    where: { userId: actorUserId, projectId: null },
    select: { positionId: true }
  });
  const positionIds = positions.map((position) => position.positionId);
  return positionIds.length
    ? await tx.position.findMany({ where: { id: { in: positionIds } }, select: { key: true } })
    : [];
}

export async function globalInvoiceCapabilities(
  deps: Pick<InvoiceLedgerDependencies, "prisma">,
  actorUserId: string
) {
  const roles = await loadGlobalInvoiceRoles(deps.prisma, actorUserId);
  const create = roles.some((role) => role.key === "finance_accountant" || role.key === "finance_director");
  const correct = roles.some((role) => role.key === "finance_director");
  const read = create || roles.some((role) => role.key === "chairman");
  return { create, correct, read };
}

export async function listGlobalInvoices(
  deps: Pick<InvoiceLedgerDependencies, "globalInvoiceCapabilities" | "prisma">,
  actorUserId: string
) {
  const capabilities = await deps.globalInvoiceCapabilities(actorUserId);
  if (!capabilities.create && !(capabilities as { read?: boolean }).read) {
    throw new ForbiddenException("当前账号无权查看全局发票");
  }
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

export async function listGlobalInvoiceEvidenceRepairImpacts(
  deps: Pick<InvoiceLedgerDependencies, "globalInvoiceCapabilities" | "prisma">,
  actorUserId: string
) {
  const capabilities = await deps.globalInvoiceCapabilities(actorUserId);
  if (!capabilities.create && !(capabilities as { read?: boolean }).read) {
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
