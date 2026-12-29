import { readLegacyTransferDebt, transferRepaymentUsage } from './company-transfer-legacy';
import { legacyRepaymentSnapshot } from './company-transfer-legacy-operating';
import { CompanyTransferOperatingSourceAdapter } from './company-transfer-operating-source.adapter';

describe('已有往来归还核算', () => {
  it('历史未清只扣截至日到账，当前可申请包含全部审批占用并释放退回', async () => {
    const tx = {
      companyTransfer: { findMany: jest.fn().mockResolvedValue([{ id: 'r', amountCents: 100n }]) },
      companyTransferEvent: { findMany: jest.fn().mockResolvedValue([
        { kind: 'incoming', amountCents: 60n, occurredAt: new Date('2026-09-01') },
        { kind: 'returned', amountCents: 40n, occurredAt: new Date('2026-10-01') }
      ]) }
    };
    expect(await transferRepaymentUsage(tx as never, { originalTransferId: 'loan' }, new Date('2026-08-31'))).toEqual({ received: 0n, reserved: 60n });
    expect(await transferRepaymentUsage(tx as never, { originalTransferId: 'loan' })).toEqual({ received: 60n, reserved: 60n });
  });
  it('按实结清（作废剩余额度）的公司互转归还单会从占用额中释放已作废部分', async () => {
    const tx = {
      companyTransfer: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'r-short', amountCents: 10000n, voidedRemainingAmountCents: 4000n }
        ])
      },
      companyTransferEvent: { findMany: jest.fn().mockResolvedValue([]) },
      registeredCompanyTransferExecution: {
        findMany: jest.fn().mockResolvedValue([
          { transferId: 'r-short', amountCents: 6000n, paidOn: '2026-12-28' }
        ])
      }
    };
    expect(await transferRepaymentUsage(tx as never, { originalTransferId: 'loan' })).toEqual({
      received: 6000n,
      reserved: 6000n
    });
  });
  it('原资金往来冻结归还双方及项目并按截止日扣减', async () => {
    const until = new Date('2026-08-31');
    const tx = { fundMovementRelationshipEntry: {
      findUnique: jest.fn().mockResolvedValue({ id: 'root', status: 'confirmed', direction: 'increase', debtorCompanyEntityId: 'b', creditorCompanyEntityId: 'a', beneficiaryProjectId: 'pb', sourceProjectId: 'pa', amountCents: 100n, createdAt: new Date('2026-08-01') }),
      aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 20n } })
    } };
    expect(await readLegacyTransferDebt(tx as never, { originalFundMovementRelationshipId: 'root' }, until)).toMatchObject({ sourceCompanyId: 'b', destinationCompanyId: 'a', sourceProjectId: 'pb', destinationProjectId: 'pa', remainingCents: 80n });
    expect(tx.fundMovementRelationshipEntry.aggregate).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ confirmedAt: { lte: until } }) }));
  });
  it('原往来核销仅反向原债务影响，不重复现金、成本或供应商应付', async () => {
    const tx = {
      companyTransferEvent: { findUnique: jest.fn().mockResolvedValue({ id: 'event', transferId: 'repay', kind: 'incoming', amountCents: 25n, occurredAt: new Date('2026-08-10'), createdAt: new Date('2026-08-10'), recordedByUserId: 'finance' }) },
      companyTransfer: { findUniqueOrThrow: jest.fn().mockResolvedValue({ code: 'HZ', originalFundMovementRelationshipId: 'root', sourceProjectId: 'pb', destinationProjectId: 'pa', destinationCompanyId: 'a' }) },
      fundMovementRelationshipEntry: { findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'root', movementId: 'movement' }) },
      fundMovementLeg: { findUnique: jest.fn().mockResolvedValue({ id: 'leg', movementId: 'movement', projectId: 'pa', operatingFactId: 'fact' }) },
      operatingFact: { findUniqueOrThrow: jest.fn().mockResolvedValue({ subjectSnapshot: { creditor: { kind: 'participating_company', id: 'a' } }, impacts: [{ id: 'impact', factId: 'fact', sourceImpactKey: 'internal_relationship', direction: 'increase', impactKind: 'internal_receivable_increase', subjectRole: 'creditor', subjectKind: 'participating_company', subjectId: 'a' }] }) },
      project: { findUnique: jest.fn().mockResolvedValue({ operatingLedgerEffectiveDate: new Date('2026-01-01') }) },
      projectAffiliateAssignment: { findFirst: jest.fn().mockResolvedValue({ id: 'assignment', businessPartyVersionId: 'av', affiliateNameSnapshot: '总包' }) }
    };
    const snapshot = await legacyRepaymentSnapshot(tx as never, 'event', 'leg', 'pa');
    expect(tx.operatingFact.findUniqueOrThrow).toHaveBeenCalledWith(expect.objectContaining({ include: { impacts: { where: { sourceImpactKey: { in: ['internal_relationship', 'company_advance_payable'] } } } } }));
    const fact = new CompanyTransferOperatingSourceAdapter().toOperatingFactInput(snapshot!).input;
    expect(fact.impacts).toHaveLength(1);
    expect(fact.impacts[0]).toMatchObject({ impactKind: 'internal_receivable_decrease', amountCents: 25n, direction: 'decrease', subject: { kind: 'participating_company', id: 'a' } });
  });
});

describe('旧公司代付与新互转余额同源', () => {
  it('按原项目和双方分列旧债，只有到账归还减少余额，未来到账不倒灌', async () => {
    const { appendLegacyProxyBalances } = await import('./company-transfer-legacy-balances');
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ delta: 0n }]),
      registeredOperationalPayment: { findMany: jest.fn().mockResolvedValue([]) },
      interEntityRelationshipEntry: { findMany: jest.fn().mockResolvedValue([{ id: 'root', projectId: 'p', originalDebtorCompanyId: 'b', creditorCompanyId: 'a', amountCents: 100n }]), aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 10n } }) },
      companyEntity: { findMany: jest.fn().mockResolvedValue([{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }]) },
      companyTransfer: { findMany: jest.fn().mockResolvedValue([{ id: 'repay', amountCents: 40n }]) },
      companyTransferEvent: { findMany: jest.fn().mockResolvedValue([{ kind: 'incoming', amountCents: 40n, occurredAt: new Date('2026-09-01') }]) }
    };
    const earlier = await appendLegacyProxyBalances(tx as never, [], new Date('2026-08-31'), { projectIds: ['p'] });
    expect(tx.interEntityRelationshipEntry.findMany.mock.calls[0][0].select).not.toHaveProperty('evidenceFileId');
    expect(tx.interEntityRelationshipEntry.findMany.mock.calls[0][0].select).not.toHaveProperty('idempotencyKey');
    expect(tx.interEntityRelationshipEntry.findMany.mock.calls[0][0].select).not.toHaveProperty('debtorSnapshot');
    expect(tx.companyTransfer.findMany.mock.calls[0][0].select).toEqual({ id: true, amountCents: true, voidedRemainingAmountCents: true });
    expect(tx.companyTransferEvent.findMany.mock.calls[0][0].select).toEqual({ transferId: true, kind: true, amountCents: true, occurredAt: true, returnedIncomingEventId: true });
    expect(earlier.find(b => b.companyId === 'a')).toMatchObject({ cashChangeCents: '0', legacyReceivableCents: '90', legacyPayableCents: '0' });
    expect(earlier.find(b => b.companyId === 'b')).toMatchObject({ legacyReceivableCents: '0', legacyPayableCents: '90' });
    const later = await appendLegacyProxyBalances(tx as never, [], new Date('2026-09-30'), { projectIds: ['p'], companyId: 'a' });
    expect(later).toHaveLength(1); expect(later[0].legacyReceivableCents).toBe('50');
  });
  it('旧代付根按原项目结算到账和已确认更正，不读取互转凭证或账号', async () => {
    const { appendLegacyProxyBalances } = await import('./company-transfer-legacy-balances');
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ delta: 5n }]),
      registeredOperationalPayment: { findMany: jest.fn().mockResolvedValue([]) },
      interEntityRelationshipEntry: { findMany: jest.fn().mockResolvedValue([{ id: 'root', projectId: 'p', originalDebtorCompanyId: 'b', creditorCompanyId: 'a', amountCents: 100n }]), aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 10n } }) },
      companyEntity: { findMany: jest.fn().mockResolvedValue([{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }]) },
      companyTransfer: { findMany: jest.fn().mockResolvedValue([{ id: 'repay', amountCents: 40n }]) },
      companyTransferEvent: { findMany: jest.fn().mockResolvedValue([{ transferId: 'repay', kind: 'incoming', amountCents: 40n, occurredAt: new Date('2026-09-01'), returnedIncomingEventId: null }]) }
    };
    const result = await appendLegacyProxyBalances(tx as never, [], new Date('2026-09-30'), { projectIds: ['p'] });
    expect(result.find(b => b.companyId === 'a')).toMatchObject({ legacyReceivableCents: '45' });
    expect(result.find(b => b.companyId === 'b')).toMatchObject({ legacyPayableCents: '45' });
    expect(tx.companyTransfer.findMany.mock.calls[0][0]).toMatchObject({ where: { originalInterEntityRelationshipId: 'root' }, select: { id: true, amountCents: true } });
    expect(tx.companyTransferEvent.findMany.mock.calls[0][0].select).not.toHaveProperty('idempotencyKey');
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
  });

  it('打通跨公司合同抵扣借款欠条（outbound_loan_offset）读取、余额汇总与冲销（outbound_loan_offset_reversal）严格抵消', async () => {
    const { appendLegacyProxyBalances } = await import('./company-transfer-legacy-balances');
    const createdAt = new Date('2026-12-10T02:00:00Z');
    const offsetRoot = {
      id: 'offset-rel-1',
      status: 'confirmed',
      entryKind: 'outbound_loan_offset',
      direction: 'increase',
      adjustsEntryId: null,
      originalDebtorCompanyId: 'co-debtor',
      creditorCompanyId: 'co-creditor',
      projectId: 'proj-1',
      amountCents: 50000n,
      createdAt,
      confirmedAt: createdAt
    };

    // 1. Active outbound_loan_offset is readable by readLegacyTransferDebt and included in appendLegacyProxyBalances
    const txActive = {
      $queryRaw: jest.fn().mockResolvedValue([{ delta: 0n }]),
      registeredOperationalPayment: { findMany: jest.fn().mockResolvedValue([]) },
      interEntityRelationshipEntry: {
        findUnique: jest.fn().mockResolvedValue(offsetRoot),
        findMany: jest.fn().mockResolvedValue([offsetRoot]),
        aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: null } })
      },
      companyEntity: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'co-debtor', name: '乙合同公司' },
          { id: 'co-creditor', name: '甲出借公司' }
        ])
      },
      companyTransfer: { findMany: jest.fn().mockResolvedValue([]) },
      companyTransferEvent: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const debtActive = await readLegacyTransferDebt(txActive as never, { originalInterEntityRelationshipId: 'offset-rel-1' });
    expect(debtActive).toMatchObject({
      id: 'offset-rel-1',
      reference: '原跨公司抵扣往来 2026-12-10',
      sourceCompanyId: 'co-debtor',
      destinationCompanyId: 'co-creditor',
      sourceProjectId: 'proj-1',
      destinationProjectId: 'proj-1',
      amountCents: 50000n,
      remainingCents: 50000n,
      kind: 'outbound_loan_offset',
      legacyType: 'inter_entity'
    });

    const balancesActive = await appendLegacyProxyBalances(txActive as never, [], new Date('2026-12-15T23:59:59+08:00'), { projectIds: ['proj-1'] });
    expect(txActive.interEntityRelationshipEntry.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          entryKind: { in: ['proxy_payment', 'outbound_loan_offset'] }
        })
      })
    );
    expect(balancesActive.find(b => b.companyId === 'co-creditor')).toMatchObject({ legacyReceivableCents: '50000', legacyPayableCents: '0' });
    expect(balancesActive.find(b => b.companyId === 'co-debtor')).toMatchObject({ legacyReceivableCents: '0', legacyPayableCents: '50000' });

    // 2. After outbound_loan_offset_reversal (direction: decrease), remainingCents nets strictly to 0 and no ghost balance remains
    const txReversed = {
      ...txActive,
      interEntityRelationshipEntry: {
        ...txActive.interEntityRelationshipEntry,
        aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 50000n } })
      }
    };
    const debtReversed = await readLegacyTransferDebt(txReversed as never, { originalInterEntityRelationshipId: 'offset-rel-1' });
    expect(debtReversed?.remainingCents).toBe(0n);

    const balancesReversed = await appendLegacyProxyBalances(txReversed as never, [], new Date('2026-12-15T23:59:59+08:00'), { projectIds: ['proj-1'] });
    expect(balancesReversed).toEqual([]);
  });
});
