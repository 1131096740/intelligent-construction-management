import type { Prisma } from '@prisma/client';
import type { CompanyTransferBalance } from './company-transfer-summary';
import {
  ACTIVE_OPERATIONAL_PAYMENT_WHERE,
  INTER_ENTITY_TRANSFER_DEBT_ENTRY_KINDS,
  resolveOperationalPaymentDebtStatus,
  transferRepaymentUsage
} from './company-transfer-legacy';
/** Read direct proxy debt once from its original ledger or operational payment fact. */
export async function appendLegacyProxyBalances(tx: Prisma.TransactionClient, balances: CompanyTransferBalance[], until: Date, scope: { projectIds?: string[]; companyId?: string }) {
  const roots = await tx.interEntityRelationshipEntry.findMany({ where: { status: 'confirmed', entryKind: { in: [...INTER_ENTITY_TRANSFER_DEBT_ENTRY_KINDS] }, direction: 'increase', adjustsEntryId: null, projectId: scope.projectIds ? { in: scope.projectIds } : { not: null }, confirmedAt: { lte: until }, ...(scope.companyId ? { OR: [{ originalDebtorCompanyId: scope.companyId }, { creditorCompanyId: scope.companyId }] } : {}) }, select: { id: true, originalDebtorCompanyId: true, creditorCompanyId: true, projectId: true, amountCents: true } });
  const operational = await tx.registeredOperationalPayment.findMany({ where: {
    actualPayerCompanyId: { not: null },
    originalDebtorCompanyId: { not: null },
    projectId: scope.projectIds ? { in: scope.projectIds } : { not: null },
    paidAt: { lte: until },
    ...ACTIVE_OPERATIONAL_PAYMENT_WHERE,
    ...(scope.companyId ? { OR: [{ originalDebtorCompanyId: scope.companyId }, { actualPayerCompanyId: scope.companyId }] } : {}),
  }, select: {
    id: true,
    accountId: true,
    expenseExecutionId: true,
    spotExecutionId: true,
    originalDebtorCompanyId: true,
    actualPayerCompanyId: true,
    projectId: true,
    amountCents: true,
    expenseExecution: {
      select: {
        status: true,
        reversedAt: true,
        refunds: { select: { amountCents: true, accountId: true, receivedAt: true } }
      }
    },
    spotExecution: {
      select: {
        voidedAt: true,
        refunds: { select: { amountCents: true, accountId: true, receivedAt: true } }
      }
    }
  } });
  const refundAccountIds = [...new Set(
    operational.flatMap((row) => [
      ...(row.expenseExecution?.refunds ?? []),
      ...(row.spotExecution?.refunds ?? [])
    ]).flatMap((ref) => (ref.accountId ? [ref.accountId] : []))
  )];
  const refundAccountCompanyById = new Map<string, string | null>();
  if (refundAccountIds.length && typeof tx.registeredFundAccount?.findMany === 'function') {
    const accounts = await tx.registeredFundAccount.findMany({
      where: { id: { in: refundAccountIds } },
      select: { id: true, companyEntityId: true }
    });
    for (const acc of accounts) refundAccountCompanyById.set(acc.id, acc.companyEntityId);
  }
  const companyIds = [...new Set([
    ...roots.flatMap(row => [row.originalDebtorCompanyId, row.creditorCompanyId]),
    ...operational.flatMap(row => row.actualPayerCompanyId && row.originalDebtorCompanyId ? [row.originalDebtorCompanyId, row.actualPayerCompanyId] : []),
  ])];
  const companies = companyIds.length ? await tx.companyEntity.findMany({ where: { id: { in: companyIds } }, select: { id: true, name: true } }) : [];
  const result = balances.map(b => ({ ...b, legacyReceivableCents: '0', legacyPayableCents: '0' }));
  const debts = [
    ...roots.map(root => ({ ...root, legacy: true as const })),
    ...operational.flatMap(root => root.actualPayerCompanyId && root.originalDebtorCompanyId && root.projectId ? [{ ...root, originalDebtorCompanyId: root.originalDebtorCompanyId, creditorCompanyId: root.actualPayerCompanyId, projectId: root.projectId, legacy: false as const }] : []),
  ];
  for (const root of debts) {
    if (root.originalDebtorCompanyId === root.creditorCompanyId) continue;
    let effectiveAmountCents = root.amountCents;
    let adjustments: { _sum: { amountCents: bigint | null } } | null = null;
    if (root.legacy) {
      adjustments = await tx.interEntityRelationshipEntry.aggregate({
        where: { adjustsEntryId: root.id, status: 'confirmed', direction: 'decrease', confirmedAt: { lte: until } },
        _sum: { amountCents: true },
      });
    } else {
      const opStatus = await resolveOperationalPaymentDebtStatus(tx, root, until, refundAccountCompanyById);
      if (!opStatus.active) continue;
      effectiveAmountCents = opStatus.netAmountCents;
    }
    const usage = await transferRepaymentUsage(tx, root.legacy ? { originalInterEntityRelationshipId: root.id } : { originalOperationalPaymentId: root.id }, until);
    const remaining = effectiveAmountCents - (adjustments?._sum.amountCents ?? 0n) - usage.received;
    if (remaining <= 0n) continue;
    for (const [id, field] of [[root.originalDebtorCompanyId, 'legacyPayableCents'], [root.creditorCompanyId, 'legacyReceivableCents']] as const) {
      if (scope.companyId && scope.companyId !== id) continue;
      let row = result.find(b => b.companyId === id && b.projectId === root.projectId);
      if (!row) { row = { companyId: id, companyName: companies.find(c => c.id === id)?.name ?? '原公司', projectId: root.projectId, cashChangeCents: '0', inTransitCents: '0', receivableCents: '0', payableCents: '0', legacyReceivableCents: '0', legacyPayableCents: '0' }; result.push(row); }
      row[field] = String(BigInt(row[field]) + remaining);
    }
  }
  return result.sort((a,b) => `${a.projectId}:${a.companyId}`.localeCompare(`${b.projectId}:${b.companyId}`));
}
