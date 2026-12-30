import { ExpenseClaimCorrectionService } from "./expense-claim-correction.service";
import { ExpenseClaimPaymentRefundService } from "./expense-claim-payment-refund.service";
import { reopenAutoClosedProcurementsOnClaimFullVoid } from "./expense-claim-procurement-links";
import {
  analyzeEmployeeLoanAccountOperatingState,
  ExpenseClaimApprovalOperatingSourceAdapter,
  resolveIncidentalExpenseCostCategoryCode
} from "./expense-claim-operating-source.adapter";

describe("Audit 2D: ExpenseClaim correction, refund short-close reset, procurement category & loan state", () => {
  it("maps procurement_* incidental categories to exact primary cost categories instead of generic fallback", () => {
    expect(resolveIncidentalExpenseCostCategoryCode("procurement_equipment")).toBe(
      "machinery_and_rental"
    );
    expect(resolveIncidentalExpenseCostCategoryCode("procurement_construction_tools")).toBe(
      "site_construction_and_measures"
    );
    expect(resolveIncidentalExpenseCostCategoryCode("procurement_office_supplies")).toBe(
      "project_daily_expense"
    );
    expect(resolveIncidentalExpenseCostCategoryCode("procurement_services")).toBe(
      "site_construction_and_measures"
    );
    expect(resolveIncidentalExpenseCostCategoryCode("procurement_other")).toBe(
      "other_project_cost"
    );
    expect(resolveIncidentalExpenseCostCategoryCode("sporadic_labor")).toBe("crew_and_labor");
  });

  it("ExpenseClaimCorrectionService emits subjects.debtor, preserves original companyPayableAmountCents, uses procurement cost category, clears closedShortAt on reopen, and replays idempotently", async () => {
    const claimRow = {
      id: "claim-1",
      code: "LXFY-2026-12-01-001",
      claimType: "incidental_expense",
      status: "paid",
      projectId: "proj-1",
      companyEntityId: "company-old",
      costBearingCompanySpecified: true,
      costBearingCompanyEntityId: "company-bearer",
      incidentalExpenseCategory: "procurement_equipment",
      payeeNameSnapshot: "设备租赁商",
      companyPayableAmountCents: 100_000n,
      fundedAmountCents: 70_000n,
      voidedRemainingAmountCents: 30_000n,
      closedShortAt: new Date("2026-12-05T00:00:00.000Z"),
      handledByUserId: "handler-1",
      applicantUserId: "handler-1",
      approvedAt: new Date("2026-12-02T00:00:00.000Z")
    };
    const originalFact = {
      id: "fact-orig-1",
      projectId: "proj-1",
      sourceType: "expense_claim_approval",
      sourceBusinessId: claimRow.id,
      numericProtocolVersion: 1,
      operatingLedgerEffectiveDateSnapshot: new Date("2026-01-01T00:00:00.000Z"),
      affiliateAssignmentId: "aff-1",
      affiliateBusinessPartyVersionId: "bpv-aff-1",
      affiliateNameSnapshot: "挂靠施工企业",
      affiliateCreditCodeSnapshot: "91520100MA00000001",
      sourceSnapshot: {},
      basisSnapshot: {}
    };
    const claimUpdate = jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
      ...claimRow,
      ...data
    }));
    const append = jest.fn().mockResolvedValue({ id: "fact-corr-1" });
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([claimRow]),
      expenseClaim: { update: claimUpdate },
      expenseClaimPaymentExecution: {
        findMany: jest.fn().mockResolvedValue([{ id: "exec-1", amountCents: 70_000n }])
      },
      paymentExecutionRefund: {
        aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 0n } })
      },
      operatingFact: {
        findUnique: jest.fn().mockImplementation(
          async ({
            where
          }: {
            where: { sourceType_sourceBusinessId: { sourceBusinessId: string } };
          }) => {
            if (where.sourceType_sourceBusinessId.sourceBusinessId.includes(":correction:")) {
              return null;
            }
            return originalFact;
          }
        )
      }
    };
    const prisma = {
      $transaction: async (work: (c: typeof tx) => Promise<unknown>) => work(tx)
    };
    const service = new ExpenseClaimCorrectionService(
      prisma as never,
      { record: jest.fn().mockResolvedValue(undefined) } as never,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
      { appendConfirmedSourceInTransaction: append } as never
    );
    (service as unknown as { roles: { resolveActiveRoleScopesInTransaction: jest.Mock } }).roles = {
      resolveActiveRoleScopesInTransaction: jest.fn().mockResolvedValue(["finance_director"])
    };

    await service.correctConfirmedAmount(claimRow.id, "dir-1", {
      correctedAmountCents: "120000",
      reason: "补差调增",
      confirmationPassword: "pw1",
      idempotencyKey: "k-corr-1"
    });

    // 1. Updates current companyPayableAmountCents for payment capacity & clears closedShort* so reopened claim can be short-closed again
    expect(claimUpdate).toHaveBeenCalledWith({
      where: { id: "claim-1" },
      data: {
        companyPayableAmountCents: 120_000n,
        status: "partially_paid",
        closedShortAt: null,
        closedShortByUserId: null,
        closedShortReason: null
      }
    });

    // 2. Emits subjects.debtor = company-bearer & procurement_equipment -> machinery_and_rental
    expect(append).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        subjects: expect.objectContaining({
          costBearingCompany: { kind: "participating_company", id: "company-bearer" },
          debtor: { kind: "participating_company", id: "company-bearer" }
        }),
        impacts: expect.arrayContaining([
          expect.objectContaining({
            impactKind: "confirmed_cost",
            costCategoryCode: "machinery_and_rental",
            amountCents: 20_000n
          }),
          expect.objectContaining({
            impactKind: "payable_increase",
            amountCents: 20_000n
          })
        ])
      }),
      "dir-1",
      "correction"
    );

    // 3. Replaying the persisted correction snapshot via ExpenseClaimApprovalOperatingSourceAdapter yields identical debtor & category
    const adapter = new ExpenseClaimApprovalOperatingSourceAdapter();
    const emittedInput = append.mock.calls[0]![1];
    const replayed = adapter.toOperatingFactInput({
      projectId: "proj-1",
      sourceType: "expense_claim_approval",
      sourceBusinessId: emittedInput.sourceBusinessId,
      sourceBusinessCode: emittedInput.sourceBusinessCode,
      sourceVersion: emittedInput.sourceVersion,
      status: "confirmed",
      sourceSnapshot: emittedInput.sourceSnapshot
    });
    expect(replayed.entryKind).toBe("correction");
    expect(replayed.input.subjects.debtor).toEqual({
      kind: "participating_company",
      id: "company-bearer"
    });
    expect(replayed.input.impacts[0]).toEqual(
      expect.objectContaining({
        impactKind: "confirmed_cost",
        costCategoryCode: "machinery_and_rental"
      })
    );
  });

  it("ExpenseClaimPaymentRefundService clears closedShortAt when refund reopens remainingPayableCents > 0", async () => {
    const claim = {
      id: "claim-short-1",
      code: "LXFY-SHORT-1",
      claimType: "incidental_expense",
      status: "paid",
      projectId: "proj-1",
      companyEntityId: "company-1",
      companyEntityNameSnapshot: "我方公司",
      companyPayableAmountCents: 100_000n,
      fundedAmountCents: 60_000n,
      closedShortAt: new Date("2026-12-04T00:00:00.000Z"),
      handledByUserId: "handler-1",
      applicantUserId: "handler-1"
    };
    const execution = {
      id: "exec-1",
      expenseClaimId: claim.id,
      amountCents: 60_000n,
      paidAt: new Date("2026-12-01T00:00:00.000Z"),
      paymentMethod: "bank_transfer",
      voucherFileId: "v-1",
      recordedByUserId: "fin-1",
      note: null
    };
    const claimUpdate = jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
      ...claim,
      ...data
    }));
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([claim]),
      expenseClaim: {
        findUnique: jest.fn().mockResolvedValue(claim),
        update: claimUpdate
      },
      expenseClaimPaymentExecution: {
        findFirst: jest.fn().mockResolvedValue(execution),
        findMany: jest.fn().mockResolvedValue([{ id: execution.id, amountCents: execution.amountCents }])
      },
      paymentExecutionRefund: {
        findUnique: jest.fn().mockResolvedValue(null),
        aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 0n } }),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => data)
      }
    };
    const prisma = {
      $transaction: async (work: (c: typeof tx) => Promise<unknown>) => work(tx)
    };
    const service = new ExpenseClaimPaymentRefundService(
      prisma as never,
      { record: jest.fn().mockResolvedValue(undefined) } as never
    );
    (service as unknown as { roles: { resolveActiveRoleScopesInTransaction: jest.Mock } }).roles = {
      resolveActiveRoleScopesInTransaction: jest.fn().mockResolvedValue(["finance_staff"])
    };
    (service as unknown as { appendFunding: jest.Mock }).appendFunding = jest.fn().mockResolvedValue({
      accountId: "acct-1",
      registrationId: "reg-2"
    });

    await service.recordRefund(claim.id, execution.id, "fin-1", {
      amountCents: "10000",
      receivedAt: "2026-12-05",
      reason: "多付退回",
      accountId: "acct-1",
      evidenceReference: "REF-01",
      idempotencyKey: "k-ref-1"
    });

    expect(claimUpdate).toHaveBeenCalledWith({
      where: { id: claim.id },
      data: {
        status: "partially_paid",
        closedShortAt: null,
        closedShortByUserId: null,
        closedShortReason: null
      }
    });
  });

  it("analyzeEmployeeLoanAccountOperatingState isolates non-participating company & public_cash loans without throwing or going negative", async () => {
    const tx = {
      registeredFundAccount: {
        findMany: jest.fn().mockResolvedValue([
          { id: "acct-pub", kind: "public_cash", companyEntityId: null },
          { id: "acct-out", kind: "company", companyEntityId: "company-outside" },
          { id: "acct-a", kind: "company", companyEntityId: "company-a" }
        ])
      },
      projectParticipatingCompany: {
        findFirst: jest.fn().mockImplementation(async ({ where }: { where: { AND?: Array<{ OR?: Array<{ companyEntityId?: string }> }>; companyEntityId?: string } }) => {
          const cid = where.companyEntityId ?? where.AND?.[0]?.OR?.[0]?.companyEntityId;
          return cid === "company-a" ? { id: "ppc-a" } : null;
        })
      }
    };
    const account = { id: "la-1", projectId: "proj-1", companyEntityId: null };
    const entries = [
      {
        id: "e-pub",
        loanAccountId: "la-1",
        entryType: "disbursement",
        amountCents: 50_000n,
        sourceOfflineBackfillId: null,
        sourceReservationId: null,
        reversalOfEntryId: null,
        fundingChannel: "public_cash",
        fundAccountId: "acct-pub",
        occurredAt: new Date("2026-12-01T00:00:00.000Z"),
        sequenceNo: 1n
      },
      {
        id: "e-nonpart",
        loanAccountId: "la-1",
        entryType: "disbursement",
        amountCents: 40_000n,
        sourceOfflineBackfillId: null,
        sourceReservationId: null,
        reversalOfEntryId: null,
        fundingChannel: "company",
        fundAccountId: "acct-out",
        occurredAt: new Date("2026-12-02T00:00:00.000Z"),
        sequenceNo: 2n
      },
      {
        id: "e-offset-nonpart",
        loanAccountId: "la-1",
        entryType: "offset",
        amountCents: 30_000n,
        sourceOfflineBackfillId: null,
        sourceReservationId: null,
        reversalOfEntryId: null,
        fundingChannel: "company",
        fundAccountId: "acct-out",
        occurredAt: new Date("2026-12-03T00:00:00.000Z"),
        sequenceNo: 3n
      },
      {
        id: "e-repay-cross",
        loanAccountId: "la-1",
        entryType: "repayment",
        amountCents: 20_000n,
        sourceOfflineBackfillId: null,
        sourceReservationId: null,
        reversalOfEntryId: null,
        fundingChannel: "company",
        fundAccountId: "acct-a",
        occurredAt: new Date("2026-12-04T00:00:00.000Z"),
        sequenceNo: 4n
      }
    ];

    const state = await analyzeEmployeeLoanAccountOperatingState(tx as never, account, entries);
    expect(state.operatingCompanyByEntryId.get("e-pub")).toBeNull();
    expect(state.operatingCompanyByEntryId.get("e-nonpart")).toBeNull();
    expect(state.operatingCompanyByEntryId.get("e-offset-nonpart")).toBeNull();
    // Cross-channel repayment covered by non-operating open loans does NOT drive participating company-a negative
    expect(state.operatingCompanyByEntryId.get("e-repay-cross")).toBeNull();
    expect(state.operatingOpenByCompany.get("company-a") ?? 0n).toBe(0n);
    expect(state.nonOperatingOpenCents).toBe(40_000n);
  });

  it("reopenAutoClosedProcurementsOnClaimFullVoid clears closeNote on GeneralProcurement and unlocks locked SpotProcurementReceipt", async () => {
    const gpUpdate = jest.fn().mockResolvedValue({});
    const spUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
    const receiptUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
    const auditRecord = jest.fn().mockResolvedValue(undefined);
    const tx = {
      generalProcurement: {
        findMany: jest.fn().mockResolvedValue([
          { id: "gp-1", code: "CG-1", projectId: "proj-1", requestProtocolVersion: 1 }
        ]),
        update: gpUpdate
      },
      spotProcurement: {
        findMany: jest.fn().mockResolvedValue([
          { id: "sp-1", code: "LXCG-1", projectId: "proj-1", currentVersionId: "spv-1" }
        ]),
        updateMany: spUpdateMany
      },
      spotProcurementReceipt: {
        updateMany: receiptUpdateMany
      },
      spotProcurementPayment: {
        count: jest.fn().mockResolvedValue(0)
      },
      expenseClaim: {
        count: jest.fn().mockResolvedValue(0)
      },
      expenseClaimProcurementLink: {
        count: jest.fn().mockResolvedValue(0)
      }
    };

    const res = await reopenAutoClosedProcurementsOnClaimFullVoid(
      tx as never,
      { record: auditRecord } as never,
      {
        claimId: "ec-void-1",
        claimCode: "BX-VOID-1",
        actorUserId: "fin-1",
        activeLinks: [
          { procurementKind: "general", generalProcurementId: "gp-1", spotProcurementId: null },
          { procurementKind: "spot_material", generalProcurementId: null, spotProcurementId: "sp-1" }
        ]
      }
    );

    expect(res).toEqual({ reopenedGeneralIds: ["gp-1"], reopenedSpotIds: ["sp-1"] });
    expect(gpUpdate).toHaveBeenCalledWith({
      where: { id: "gp-1" },
      data: {
        status: "archived",
        closedAt: null,
        closedByUserId: null,
        closeNote: null,
        revision: { increment: 1 }
      }
    });
    expect(spUpdateMany).toHaveBeenCalledWith({
      where: { id: "sp-1", status: "closed" },
      data: {
        status: "approved_in_progress",
        closedAt: null,
        closedByUserId: null,
        closeNote: null
      }
    });
    expect(receiptUpdateMany).toHaveBeenCalledWith({
      where: { procurementId: "sp-1", status: "locked" },
      data: { status: "reviewed", lockedAt: null }
    });
  });
});
