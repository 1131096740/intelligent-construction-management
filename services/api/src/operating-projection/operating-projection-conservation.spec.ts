import { OperatingProjectionService } from "./operating-projection.service";

function makeBaseTx(readAt: Date, project: { id: string; code: string; name: string }) {
  const paidAt = new Date("2026-11-20T00:00:00.000Z");
  const accounts = [
    { id: "account-a", kind: "company", companyEntityId: "company-a", createdAt: paidAt },
    { id: "account-b", kind: "company", companyEntityId: "company-b", createdAt: paidAt },
    { id: "account-cash", kind: "public_cash", companyEntityId: null, createdAt: paidAt }
  ];
  const memberships = ["a", "b"].map((suffix) => ({
    id: `membership-${suffix}`,
    projectId: project.id,
    companyEntityId: `company-${suffix}`,
    companyEntityVersionId: `company-${suffix}-version`,
    companyNameSnapshot: `公司${suffix}`,
    companyCreditCodeSnapshot: `SYNTHETIC-${suffix}`,
    effectiveFrom: paidAt,
    endedAt: null,
    createdAt: paidAt
  }));

  const tx: Record<string, unknown> = {
    $queryRaw: jest.fn(),
    $executeRawUnsafe: jest.fn().mockResolvedValue(0),
    project: {
      findMany: jest.fn().mockResolvedValue([project])
    },
    projectParticipatingCompany: {
      findMany: jest.fn().mockResolvedValue(memberships)
    },
    companyEntityVersion: {
      findMany: jest.fn().mockImplementation(async ({ where }: { where: { companyEntityId?: string } }) =>
        memberships
          .filter((member) => !where.companyEntityId || member.companyEntityId === where.companyEntityId)
          .map((member) => ({
            id: member.companyEntityVersionId,
            companyEntityId: member.companyEntityId,
            versionNo: 1,
            name: member.companyNameSnapshot,
            unifiedSocialCreditCode: member.companyCreditCodeSnapshot,
            isActive: true,
            action: "create",
            createdAt: paidAt
          }))
      )
    },
    operatingFact: { findMany: jest.fn().mockResolvedValue([]) },
    operatingImpactEntry: { findMany: jest.fn().mockResolvedValue([]) },
    operatingCostAttribution: { findMany: jest.fn().mockResolvedValue([]) },
    expenseClaimCashCostAttribution: { findMany: jest.fn().mockResolvedValue([]) },
    projectNecessaryExpenseReserveEntry: { findMany: jest.fn().mockResolvedValue([]) },
    projectFundDisputeEntry: { findMany: jest.fn().mockResolvedValue([]) },
    clearingCase: { findMany: jest.fn().mockResolvedValue([]) },
    projectAffiliateAssignment: { findMany: jest.fn().mockResolvedValue([]) },
    interEntityRelationshipEntry: { findMany: jest.fn().mockResolvedValue([]) },
    registeredOperationalPayment: { findMany: jest.fn().mockResolvedValue([]) },
    companyTransfer: { findMany: jest.fn().mockResolvedValue([]) },
    companyTransferEvent: { findMany: jest.fn().mockResolvedValue([]) },
    historicalFinancialTakeoverRowMapping: { findMany: jest.fn().mockResolvedValue([]) },
    registeredFundAccount: {
      findMany: jest.fn().mockResolvedValue(accounts),
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
        accounts.find((account) => account.id === where.id) ?? null
      )
    },
    paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
    paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
    paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) },
    paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([]) },
    expenseClaimPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
    expenseClaim: { findMany: jest.fn().mockResolvedValue([]) }
  };

  const visibility = {
    visibleRequestedProjectIdsInTransaction: jest.fn().mockResolvedValue([project.id]),
    visibleProjectIdsInTransaction: jest.fn().mockResolvedValue([project.id]),
    effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(new Map([[project.id, ["finance_staff"]]])),
    assertProjectAccessInTransaction: jest.fn().mockResolvedValue(undefined)
  };
  const riskReader = {
    readClearingReconciliationRiskInTransaction: jest.fn().mockResolvedValue({
      projectId: project.id,
      projectCode: project.code,
      projectName: project.name,
      relationshipCompleteness: "complete",
      openPendingGrossCents: 0n,
      openCoveredCents: 0n,
      openUncoveredCents: 0n,
      continuedWithheldRetainedCents: 0n,
      items: [],
      coveredWithheldSources: []
    })
  };
  const service = new OperatingProjectionService(
    { $transaction: jest.fn((work: (client: unknown) => Promise<unknown>) => work(tx)) } as never,
    visibility as never,
    riskReader as never,
    { record: jest.fn() } as never,
    { confirmPassword: jest.fn() } as never
  );

  return { tx, service, paidAt, readAt, accounts, memberships };
}

describe("OperatingProjectionService conservation for corrections and refunds (#512)", () => {
  const project = { id: "proj-cons", code: "P-CONS", name: "守恒验证项目" };
  const readAt = new Date("2026-11-28T02:00:00.000Z");

  function makeFacts(paidAt: Date) {
    // 1) 200,000 opening cash inflow for company-a
    const inflowFact = {
      id: "fact-inflow",
      projectId: project.id,
      sourceType: "project_receipt",
      sourceBusinessId: "receipt-1",
      sourceVersion: 1,
      sourceBusinessCode: "REC-1",
      occurredAt: new Date("2026-11-10T00:00:00.000Z"),
      confirmedAt: new Date("2026-11-10T00:00:00.000Z"),
      affiliateBusinessPartyVersionId: null,
      affiliateNameSnapshot: null,
      factKind: "owner_payment",
      operatingLevel: "project",
      evidenceLevel: "A",
      amountCents: 20_000_000n,
      numericProtocolVersion: 1,
      direction: "inflow",
      sourceSnapshot: {},
      subjectSnapshot: {},
      entryKind: "original",
      actualPayerSubjectKind: null,
      actualPayerSubjectId: null,
      payeeSubjectKind: null,
      payeeSubjectId: null
    };
    const inflowImpact = {
      id: "imp-inflow",
      factId: inflowFact.id,
      sourceType: inflowFact.sourceType,
      sourceBusinessId: inflowFact.sourceBusinessId,
      impactKind: "company_project_funds_increase",
      amountCents: 20_000_000n,
      numericProtocolVersion: 1,
      direction: "increase",
      subjectKind: "participating_company",
      subjectId: "company-a-version"
    };

    // 2) 100,000 downstream contract settlement (payable +100,000)
    const settlementFact = {
      id: "fact-set",
      projectId: project.id,
      sourceType: "settlement",
      sourceBusinessId: "set-1",
      sourceVersion: 1,
      sourceBusinessCode: "SET-1",
      occurredAt: new Date("2026-11-15T00:00:00.000Z"),
      confirmedAt: new Date("2026-11-15T00:00:00.000Z"),
      affiliateBusinessPartyVersionId: null,
      affiliateNameSnapshot: null,
      factKind: "downstream_settlement",
      operatingLevel: "project",
      evidenceLevel: "A",
      amountCents: 10_000_000n,
      numericProtocolVersion: 1,
      direction: "neutral",
      sourceSnapshot: { contractId: "con-1", contractCode: "HT-001", contractRelationship: "inside" },
      subjectSnapshot: {},
      entryKind: "original",
      actualPayerSubjectKind: null,
      actualPayerSubjectId: null,
      payeeSubjectKind: "downstream_counterparty",
      payeeSubjectId: "supplier-1"
    };
    const settlementPayableImpact = {
      id: "imp-set-payable",
      factId: settlementFact.id,
      sourceType: settlementFact.sourceType,
      sourceBusinessId: settlementFact.sourceBusinessId,
      impactKind: "payable_increase",
      amountCents: 10_000_000n,
      numericProtocolVersion: 1,
      direction: "increase",
      subjectKind: "downstream_counterparty",
      subjectId: "supplier-1"
    };

    // 3) 60,000 payment execution (cash -60,000, payable -60,000, proxy inter-subject +60,000)
    const paymentFact = {
      id: "fact-pay",
      projectId: project.id,
      sourceType: "payment_execution",
      sourceBusinessId: "exec-1",
      sourceVersion: 1,
      sourceBusinessCode: "PAY-1",
      occurredAt: paidAt,
      confirmedAt: paidAt,
      affiliateBusinessPartyVersionId: null,
      affiliateNameSnapshot: null,
      factKind: "downstream_payment",
      operatingLevel: "project",
      evidenceLevel: "A",
      amountCents: 6_000_000n,
      numericProtocolVersion: 1,
      direction: "outflow",
      sourceSnapshot: { contractId: "con-1", contractCode: "HT-001", contractRelationship: "inside" },
      subjectSnapshot: {},
      entryKind: "original",
      actualPayerSubjectKind: "participating_company",
      actualPayerSubjectId: "company-a-version",
      payeeSubjectKind: "downstream_counterparty",
      payeeSubjectId: "supplier-1"
    };
    const paymentImpacts = [
      {
        id: "imp-pay-payable",
        factId: paymentFact.id,
        sourceType: paymentFact.sourceType,
        sourceBusinessId: paymentFact.sourceBusinessId,
        impactKind: "payable_decrease",
        amountCents: 6_000_000n,
        numericProtocolVersion: 1,
        direction: "decrease",
        subjectKind: "downstream_counterparty",
        subjectId: "supplier-1"
      },
      {
        id: "imp-pay-cash",
        factId: paymentFact.id,
        sourceType: paymentFact.sourceType,
        sourceBusinessId: paymentFact.sourceBusinessId,
        impactKind: "company_project_funds_decrease",
        amountCents: 6_000_000n,
        numericProtocolVersion: 1,
        direction: "decrease",
        subjectKind: "participating_company",
        subjectId: "company-a-version"
      },
      {
        id: "imp-pay-proxy",
        factId: paymentFact.id,
        sourceType: paymentFact.sourceType,
        sourceBusinessId: paymentFact.sourceBusinessId,
        impactKind: "inter_subject_balance_increase",
        amountCents: 6_000_000n,
        numericProtocolVersion: 1,
        direction: "increase",
        subjectKind: "participating_company",
        subjectId: "company-a-version"
      }
    ];

    return {
      inflowFact,
      inflowImpact,
      settlementFact,
      settlementPayableImpact,
      paymentFact,
      paymentImpacts
    };
  }

  it("conserves payable, contractDrilldown, interSubjectBalance, and cashCeiling after downward payment correction", async () => {
    const { tx, service, paidAt } = makeBaseTx(readAt, project);
    const { inflowFact, inflowImpact, settlementFact, settlementPayableImpact, paymentFact, paymentImpacts } =
      makeFacts(paidAt);

    // Original 60k -> corrected down to 40k (difference 20k)
    const correctionRow = {
      id: "corr-1",
      paymentExecutionId: "exec-1",
      originalAmountCents: 6_000_000n,
      correctedAmountCents: 4_000_000n,
      originalPaidAt: paidAt,
      correctedPaidAt: paidAt,
      confirmedAt: new Date("2026-11-22T00:00:00.000Z"),
      chainDigest: "a".repeat(64)
    };

    (tx.paymentExecution as { findMany: jest.Mock }).findMany.mockResolvedValue([
      { id: "exec-1", paymentRequestId: "req-1", amountCents: 6_000_000n, paidAt, createdAt: paidAt }
    ]);
    (tx.paymentRequest as { findMany: jest.Mock }).findMany.mockResolvedValue([
      { id: "req-1", projectId: project.id }
    ]);
    (tx.$queryRaw as jest.Mock).mockImplementation(async (query: { sql?: string }) => {
      const sql = query.sql ?? "";
      if (sql.includes("jg_find_payment_projection_correction_executions_v1")) return [{ execution_id: "exec-1" }];
      if (sql.includes('SELECT execution.id AS "paymentExecutionId"')) return [{ paymentExecutionId: "exec-1" }];
      if (sql.includes("jg_read_payment_projection_corrections_v1")) return [correctionRow];
      if (sql.includes('FROM "PaymentExecutionRefund"')) return [];
      if (sql.includes('"sourceSnapshot" #>>')) return [];
      if (sql.includes('AS "factCount"')) return [{ factCount: 1n, snapshotBytes: 0n }];
      if (sql.includes('AS "impactCount"')) return [{ impactCount: 3n, snapshotBytes: 0n }];
      return [{ readAt, workFactCount: 3n, workImpactCount: 5n, workBytes: 100n, targetCount: 0n, snapshotBytes: 0n }];
    });
    (tx.operatingFact as { findMany: jest.Mock }).findMany.mockImplementation(
      async (query: { where?: { sourceBusinessId?: unknown; sourceType?: unknown } }) => {
        if (query.where?.sourceBusinessId) return [paymentFact];
        if (query.where?.sourceType) return [];
        return [inflowFact, settlementFact, paymentFact];
      }
    );
    (tx.operatingImpactEntry as { findMany: jest.Mock }).findMany.mockImplementation(
      async (query: { where?: { factId?: { in: string[] } } }) => {
        const ids = new Set(query.where?.factId?.in ?? []);
        return [inflowImpact, settlementPayableImpact, ...paymentImpacts].filter((item) => ids.has(item.factId));
      }
    );

    const view = await service.getProjectView("finance", { projectId: project.id });

    // Cash = 200,000 - 40,000 = 160,000
    expect(view.actualFunds.companyProjectFundsCents).toBe("16000000");
    expect(view.actualFunds.projectExternalPaidCents).toBe("4000000");
    // Proxy inter-subject balance corrected from 60,000 -> 40,000
    expect(view.actualFunds.interSubjectBalanceCents).toBe("4000000");
    // Payable = 100,000 - 40,000 = 60,000 (NOT 40,000!)
    expect(view.operating.payableCents).toBe("6000000");
    // Contract drilldown: settled 100,000, paid 40,000, unpaid 60,000
    expect(view.contractDrilldown).toEqual([
      expect.objectContaining({
        settledCents: "10000000",
        paidCents: "4000000",
        unpaidCents: "6000000"
      })
    ]);
    // Cash ceiling = usableCash (160,000) - payable (60,000) = 100,000 (NOT falsely inflated to 120,000!)
    expect(view.distribution.cashCeilingCents).toBe("10000000");
  });

  it("conserves payable, contractDrilldown, and cashCeiling after contract payment refund", async () => {
    const { tx, service, paidAt } = makeBaseTx(readAt, project);
    const { inflowFact, inflowImpact, settlementFact, settlementPayableImpact, paymentFact, paymentImpacts } =
      makeFacts(paidAt);

    const refundRow = {
      id: "refund-1",
      projectId: project.id,
      paymentExecutionId: "exec-1",
      accountId: "account-a",
      amountCents: 2_000_000n,
      receivedAt: new Date("2026-11-24T00:00:00.000Z"),
      createdAt: new Date("2026-11-24T00:00:00.000Z")
    };

    (tx.paymentExecution as { findMany: jest.Mock }).findMany.mockResolvedValue([
      { id: "exec-1", paymentRequestId: "req-1", amountCents: 6_000_000n, paidAt, createdAt: paidAt }
    ]);
    (tx.paymentRequest as { findMany: jest.Mock }).findMany.mockResolvedValue([
      { id: "req-1", projectId: project.id }
    ]);
    (tx.$queryRaw as jest.Mock).mockImplementation(async (query: { sql?: string }) => {
      const sql = query.sql ?? "";
      if (sql.includes("jg_find_payment_projection_correction_executions_v1")) return [];
      if (sql.includes("jg_read_payment_projection_corrections_v1")) return [];
      if (sql.includes('SUM("amountCents")::text AS "totalCents"')) {
        return [{ paymentExecutionId: "exec-1", totalCents: "2000000", minimumCents: 2_000_000n, firstReceivedAt: refundRow.receivedAt }];
      }
      if (sql.includes('SELECT refund.id, refund."projectId"')) return [refundRow];
      if (sql.includes('FROM "PaymentExecutionRefund" refund')) return [{ paymentExecutionId: "exec-1" }];
      if (sql.includes('"sourceSnapshot" #>>')) return [];
      if (sql.includes('AS "factCount"')) return [{ factCount: 1n, snapshotBytes: 0n }];
      if (sql.includes('AS "impactCount"')) return [{ impactCount: 3n, snapshotBytes: 0n }];
      return [{ readAt, workFactCount: 3n, workImpactCount: 5n, workBytes: 100n, targetCount: 0n, snapshotBytes: 0n }];
    });
    (tx.operatingFact as { findMany: jest.Mock }).findMany.mockImplementation(
      async (query: { where?: { sourceBusinessId?: unknown; sourceType?: unknown } }) => {
        if (query.where?.sourceBusinessId) return [paymentFact];
        if (query.where?.sourceType) return [];
        return [inflowFact, settlementFact, paymentFact];
      }
    );
    (tx.operatingImpactEntry as { findMany: jest.Mock }).findMany.mockImplementation(
      async (query: { where?: { factId?: { in: string[] } } }) => {
        const ids = new Set(query.where?.factId?.in ?? []);
        return [inflowImpact, settlementPayableImpact, ...paymentImpacts].filter((item) => ids.has(item.factId));
      }
    );

    const view = await service.getProjectView("finance", { projectId: project.id });

    // Cash = 200,000 - 60,000 + 20,000 = 160,000
    expect(view.actualFunds.companyProjectFundsCents).toBe("16000000");
    expect(view.actualFunds.projectExternalPaidCents).toBe("4000000");
    // Payable restored: 100,000 - 60,000 + 20,000 = 60,000
    expect(view.operating.payableCents).toBe("6000000");
    // Contract drilldown: settled 100,000, paid 40,000, unpaid 60,000
    expect(view.contractDrilldown).toEqual([
      expect.objectContaining({
        settledCents: "10000000",
        paidCents: "4000000",
        unpaidCents: "6000000"
      })
    ]);
    // Cash ceiling = 160,000 - 60,000 = 100,000 (NOT falsely inflated to 120,000!)
    expect(view.distribution.cashCeilingCents).toBe("10000000");
  });

  it("includes other-project-payment (expense_claim_payment_execution) refunds in cash, externalPaid, payable, and cashCeiling", async () => {
    const { tx, service, paidAt } = makeBaseTx(readAt, project);

    const inflowFact = {
      id: "fact-inflow",
      projectId: project.id,
      sourceType: "project_receipt",
      sourceBusinessId: "receipt-1",
      sourceVersion: 1,
      sourceBusinessCode: "REC-1",
      occurredAt: new Date("2026-11-10T00:00:00.000Z"),
      confirmedAt: new Date("2026-11-10T00:00:00.000Z"),
      affiliateBusinessPartyVersionId: null,
      affiliateNameSnapshot: null,
      factKind: "owner_payment",
      operatingLevel: "project",
      evidenceLevel: "A",
      amountCents: 10_000_000n,
      numericProtocolVersion: 1,
      direction: "inflow",
      sourceSnapshot: {},
      subjectSnapshot: {},
      entryKind: "original",
      actualPayerSubjectKind: null,
      actualPayerSubjectId: null,
      payeeSubjectKind: null,
      payeeSubjectId: null
    };
    const inflowImpact = {
      id: "imp-inflow",
      factId: inflowFact.id,
      sourceType: inflowFact.sourceType,
      sourceBusinessId: inflowFact.sourceBusinessId,
      impactKind: "company_project_funds_increase",
      amountCents: 10_000_000n,
      numericProtocolVersion: 1,
      direction: "increase",
      subjectKind: "participating_company",
      subjectId: "company-a-version"
    };

    const claimApprovalFact = {
      id: "fact-claim-approval",
      projectId: project.id,
      sourceType: "expense_claim_approval",
      sourceBusinessId: "claim-1",
      sourceVersion: 1,
      sourceBusinessCode: "LX-001",
      occurredAt: new Date("2026-11-15T00:00:00.000Z"),
      confirmedAt: new Date("2026-11-15T00:00:00.000Z"),
      affiliateBusinessPartyVersionId: null,
      affiliateNameSnapshot: null,
      factKind: "expense",
      operatingLevel: "project",
      evidenceLevel: "A",
      amountCents: 3_000_000n,
      numericProtocolVersion: 1,
      direction: "neutral",
      sourceSnapshot: {},
      subjectSnapshot: {},
      entryKind: "original",
      actualPayerSubjectKind: null,
      actualPayerSubjectId: null,
      payeeSubjectKind: null,
      payeeSubjectId: null
    };
    const claimPayableImpact = {
      id: "imp-claim-payable",
      factId: claimApprovalFact.id,
      sourceType: claimApprovalFact.sourceType,
      sourceBusinessId: claimApprovalFact.sourceBusinessId,
      impactKind: "payable_increase",
      amountCents: 3_000_000n,
      numericProtocolVersion: 1,
      direction: "increase",
      subjectKind: "downstream_counterparty",
      subjectId: "vendor-1"
    };

    const claimPaymentFact = {
      id: "fact-claim-pay",
      projectId: project.id,
      sourceType: "expense_claim_payment_execution",
      sourceBusinessId: "exp-exec-1",
      sourceVersion: 1,
      sourceBusinessCode: "LX-001/实付/exp-exec-1",
      occurredAt: paidAt,
      confirmedAt: paidAt,
      affiliateBusinessPartyVersionId: null,
      affiliateNameSnapshot: null,
      factKind: "downstream_payment",
      operatingLevel: "project",
      evidenceLevel: "A",
      amountCents: 3_000_000n,
      numericProtocolVersion: 1,
      direction: "outflow",
      sourceSnapshot: { claimType: "incidental_expense" },
      subjectSnapshot: {},
      entryKind: "original",
      actualPayerSubjectKind: "participating_company",
      actualPayerSubjectId: "company-a-version",
      payeeSubjectKind: "downstream_counterparty",
      payeeSubjectId: "vendor-1"
    };
    const claimPaymentImpacts = [
      {
        id: "imp-claim-pay-payable",
        factId: claimPaymentFact.id,
        sourceType: claimPaymentFact.sourceType,
        sourceBusinessId: claimPaymentFact.sourceBusinessId,
        impactKind: "payable_decrease",
        amountCents: 3_000_000n,
        numericProtocolVersion: 1,
        direction: "decrease",
        subjectKind: "downstream_counterparty",
        subjectId: "vendor-1"
      },
      {
        id: "imp-claim-pay-cash",
        factId: claimPaymentFact.id,
        sourceType: claimPaymentFact.sourceType,
        sourceBusinessId: claimPaymentFact.sourceBusinessId,
        impactKind: "company_project_funds_decrease",
        amountCents: 3_000_000n,
        numericProtocolVersion: 1,
        direction: "decrease",
        subjectKind: "participating_company",
        subjectId: "company-a-version"
      }
    ];

    (tx.paymentExecutionRefund as { findMany: jest.Mock }).findMany.mockResolvedValue([
      {
        id: "exp-refund-1",
        projectId: project.id,
        expenseClaimPaymentExecutionId: "exp-exec-1",
        accountId: "account-a",
        amountCents: 1_000_000n,
        receivedAt: new Date("2026-11-24T00:00:00.000Z"),
        createdAt: new Date("2026-11-24T00:00:00.000Z")
      }
    ]);
    (tx.expenseClaimPaymentExecution as { findMany: jest.Mock }).findMany.mockResolvedValue([
      {
        id: "exp-exec-1",
        expenseClaimId: "claim-1",
        amountCents: 3_000_000n,
        paidAt,
        createdAt: paidAt
      }
    ]);
    (tx.expenseClaim as { findMany: jest.Mock }).findMany.mockResolvedValue([
      { id: "claim-1", projectId: project.id }
    ]);
    (tx.$queryRaw as jest.Mock).mockImplementation(async (query: { sql?: string }) => {
      const sql = query.sql ?? "";
      if (sql.includes("jg_find_payment_projection_correction_executions_v1")) return [];
      if (sql.includes('FROM "PaymentExecutionRefund"')) return [];
      if (sql.includes('"sourceSnapshot" #>>')) return [];
      return [{ readAt, workFactCount: 3n, workImpactCount: 4n, workBytes: 100n, targetCount: 0n, snapshotBytes: 0n }];
    });
    (tx.operatingFact as { findMany: jest.Mock }).findMany.mockImplementation(
      async (query: { where?: { sourceType?: unknown } }) => {
        if (query.where?.sourceType === "expense_claim_payment_execution") return [claimPaymentFact];
        if (query.where?.sourceType) return [];
        return [inflowFact, claimApprovalFact, claimPaymentFact];
      }
    );
    (tx.operatingImpactEntry as { findMany: jest.Mock }).findMany.mockImplementation(
      async (query: { where?: { factId?: { in: string[] } } }) => {
        const ids = new Set(query.where?.factId?.in ?? []);
        return [inflowImpact, claimPayableImpact, ...claimPaymentImpacts].filter((item) => ids.has(item.factId));
      }
    );

    const view = await service.getProjectView("finance", { projectId: project.id });

    // Cash = 100,000 - 30,000 + 10,000 = 80,000
    expect(view.actualFunds.companyProjectFundsCents).toBe("8000000");
    // External paid = 30,000 - 10,000 = 20,000
    expect(view.actualFunds.projectExternalPaidCents).toBe("2000000");
    // Payable restored = 30,000 - 30,000 + 10,000 = 10,000
    expect(view.operating.payableCents).toBe("1000000");
    // Cash ceiling = 80,000 - 10,000 = 70,000 (conserved!)
    expect(view.distribution.cashCeilingCents).toBe("7000000");
  });
});
