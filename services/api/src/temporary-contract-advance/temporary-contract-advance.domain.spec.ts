import {
  computeOverdueDays,
  computeTemporaryAdvanceBalances,
  deriveStatusAfterPaymentOrClosure,
  matchesCounterpartyIdentity,
  TEMPORARY_CONTRACT_ADVANCE_OPERATING_SOURCE_TYPE
} from "./temporary-contract-advance.domain";
import { TemporaryContractAdvanceOperatingSourceAdapter } from "./temporary-contract-advance-operating-source.adapter";
import type { OperatingSourceSnapshot } from "../operating-ledger/operating-source-adapter";

function makeSnapshot(
  sourceBusinessId: string,
  extra: Record<string, unknown>
): OperatingSourceSnapshot {
  return {
    projectId: "project-1",
    sourceType: TEMPORARY_CONTRACT_ADVANCE_OPERATING_SOURCE_TYPE,
    sourceBusinessId,
    sourceBusinessCode: "ZFK-20261208-0001",
    sourceVersion: 1,
    status: "confirmed",
    sourceSnapshot: {
      temporaryAdvanceId: "adv-1",
      companyEntityId: "company-1",
      counterpartySubjectId: "party-ver-1",
      payeeNameSnapshot: "贵州恒兴建材有限公司",
      amountCents: "10000000",
      occurredAt: "2026-12-08T08:00:00.000Z",
      confirmedAt: "2026-12-08T08:00:00.000Z",
      confirmedByUserId: "user-fin-1",
      operatingLedgerEffectiveDate: "2026-01-01T00:00:00.000Z",
      affiliate: {
        assignmentId: "aff-assign-1",
        businessPartyVersionId: "aff-ver-1",
        name: "施工总包企业",
        creditCode: "91520100MA00000001"
      },
      ...extra
    }
  };
}

describe("temporary-contract-advance domain & operating adapter (#560)", () => {
  it("computes overdue days and open balances accurately", () => {
    const expected = new Date("2026-12-01T00:00:00.000Z");
    expect(computeOverdueDays(expected, new Date("2026-12-01T04:00:00.000Z"))).toBe(0);
    expect(computeOverdueDays(expected, new Date("2026-12-05T04:00:00.000Z"))).toBe(4);

    const openSnapshot = computeTemporaryAdvanceBalances(
      {
        status: "paid_open",
        paidAmountCents: 15_000_000n,
        convertedAmountCents: 10_000_000n,
        refundedAmountCents: 2_000_000n,
        expenseConvertedAmountCents: 0n,
        expectedSignDate: expected
      },
      1_000_000n,
      new Date("2026-12-05T04:00:00.000Z")
    );
    expect(openSnapshot.openBalanceCents).toBe(3_000_000n);
    expect(openSnapshot.availableForClosureCents).toBe(2_000_000n);
    expect(openSnapshot.isOverdue).toBe(true);
    expect(openSnapshot.overdueDays).toBe(4);

    const closedSnapshot = computeTemporaryAdvanceBalances(
      {
        status: "closed",
        paidAmountCents: 15_000_000n,
        convertedAmountCents: 10_000_000n,
        refundedAmountCents: 3_000_000n,
        expenseConvertedAmountCents: 2_000_000n,
        expectedSignDate: expected
      },
      0n,
      new Date("2026-12-20T04:00:00.000Z")
    );
    expect(closedSnapshot.openBalanceCents).toBe(0n);
    expect(closedSnapshot.isOverdue).toBe(false);
    expect(closedSnapshot.overdueDays).toBe(0);
  });

  it("derives status transitions across partial payment and mixed closure exits", () => {
    expect(
      deriveStatusAfterPaymentOrClosure({
        approvedAmountCents: 15_000_000n,
        requestedAmountCents: 15_000_000n,
        paidAmountCents: 0n,
        convertedAmountCents: 0n,
        refundedAmountCents: 0n,
        expenseConvertedAmountCents: 0n
      })
    ).toBe("approved_pending_payment");

    expect(
      deriveStatusAfterPaymentOrClosure({
        approvedAmountCents: 15_000_000n,
        requestedAmountCents: 15_000_000n,
        paidAmountCents: 5_000_000n,
        convertedAmountCents: 5_000_000n,
        refundedAmountCents: 0n,
        expenseConvertedAmountCents: 0n
      })
    ).toBe("partially_paid");

    expect(
      deriveStatusAfterPaymentOrClosure({
        approvedAmountCents: 15_000_000n,
        requestedAmountCents: 15_000_000n,
        paidAmountCents: 15_000_000n,
        convertedAmountCents: 10_000_000n,
        refundedAmountCents: 3_000_000n,
        expenseConvertedAmountCents: 0n
      })
    ).toBe("paid_open");

    expect(
      deriveStatusAfterPaymentOrClosure({
        approvedAmountCents: 15_000_000n,
        requestedAmountCents: 15_000_000n,
        paidAmountCents: 15_000_000n,
        convertedAmountCents: 10_000_000n,
        refundedAmountCents: 3_000_000n,
        expenseConvertedAmountCents: 2_000_000n
      })
    ).toBe("closed");
  });

  it("keeps partially_paid open for remaining approved disbursement even when already-paid portion is 100% settled via any exit, without overdue blocking", () => {
    const approvedAmountCents = 15_000_000n;
    const paidAmountCents = 5_000_000n;
    const expectedSignDate = new Date("2026-12-01T00:00:00.000Z");
    const afterExpectedDate = new Date("2026-12-10T04:00:00.000Z");

    const settlementCases = [
      { label: "contract_conversion", convertedAmountCents: 5_000_000n, refundedAmountCents: 0n, expenseConvertedAmountCents: 0n },
      { label: "refund", convertedAmountCents: 0n, refundedAmountCents: 5_000_000n, expenseConvertedAmountCents: 0n },
      { label: "expense_conversion", convertedAmountCents: 0n, refundedAmountCents: 0n, expenseConvertedAmountCents: 5_000_000n },
      { label: "mixed_exits", convertedAmountCents: 2_000_000n, refundedAmountCents: 2_000_000n, expenseConvertedAmountCents: 1_000_000n }
    ];

    for (const c of settlementCases) {
      const status = deriveStatusAfterPaymentOrClosure({
        approvedAmountCents,
        requestedAmountCents: approvedAmountCents,
        paidAmountCents,
        convertedAmountCents: c.convertedAmountCents,
        refundedAmountCents: c.refundedAmountCents,
        expenseConvertedAmountCents: c.expenseConvertedAmountCents
      });
      expect(status).toBe("partially_paid");

      const balances = computeTemporaryAdvanceBalances(
        {
          status,
          paidAmountCents,
          convertedAmountCents: c.convertedAmountCents,
          refundedAmountCents: c.refundedAmountCents,
          expenseConvertedAmountCents: c.expenseConvertedAmountCents,
          expectedSignDate
        },
        0n,
        afterExpectedDate
      );
      expect(balances.openBalanceCents).toBe(0n);
      expect(balances.availableForClosureCents).toBe(0n);
      expect(balances.isOverdue).toBe(false);
      expect(balances.overdueDays).toBe(0);
    }

    // Disbursing the remaining approved 10,000,000 transitions to paid_open with 10,000,000 open balance
    const afterFinalPaymentStatus = deriveStatusAfterPaymentOrClosure({
      approvedAmountCents,
      requestedAmountCents: approvedAmountCents,
      paidAmountCents: 15_000_000n,
      convertedAmountCents: 0n,
      refundedAmountCents: 5_000_000n,
      expenseConvertedAmountCents: 0n
    });
    expect(afterFinalPaymentStatus).toBe("paid_open");

    // Once the remaining 10,000,000 is also settled, status transitions to closed
    const afterFullClosureStatus = deriveStatusAfterPaymentOrClosure({
      approvedAmountCents,
      requestedAmountCents: approvedAmountCents,
      paidAmountCents: 15_000_000n,
      convertedAmountCents: 10_000_000n,
      refundedAmountCents: 5_000_000n,
      expenseConvertedAmountCents: 0n
    });
    expect(afterFullClosureStatus).toBe("closed");
  });

  it("matches same-project counterparty identity across party id, credit code, and normalized name", () => {
    expect(
      matchesCounterpartyIdentity(
        { payeeBusinessPartyId: "bp-1", payeeNormalizedName: "甲公司" },
        { payeeBusinessPartyId: "bp-1", payeeNormalizedName: "甲公司（改名）" }
      )
    ).toBe(true);

    expect(
      matchesCounterpartyIdentity(
        { payeeCreditCodeSnapshot: "91520100ma001", payeeNormalizedName: "乙公司" },
        { payeeCreditCodeSnapshot: " 91520100MA001 ", payeeNormalizedName: "乙公司分公司" }
      )
    ).toBe(true);

    expect(
      matchesCounterpartyIdentity(
        { payeeNormalizedName: "贵州 恒兴（建材）有限公司" },
        { payeeNormalizedName: "贵州恒兴(建材)有限公司" }
      )
    ).toBe(true);

    expect(
      matchesCounterpartyIdentity(
        { payeeNormalizedName: "贵州恒兴建材有限公司" },
        { payeeNormalizedName: "贵州华通机械租赁有限公司" }
      )
    ).toBe(false);
  });

  it("maps all 4 temporary advance operating events with zero premature cost and valid subject roles", () => {
    const adapter = new TemporaryContractAdvanceOperatingSourceAdapter();

    const exec = adapter.toOperatingFactInput(
      makeSnapshot("exec:e1", { eventKind: "execution" })
    );
    expect(exec.entryKind).toBe("original");
    expect(exec.input.factKind).toBe("downstream_payment");
    expect(exec.input.direction).toBe("outflow");
    expect(exec.input.subjects.debtor).toBeUndefined();
    expect(exec.input.impacts.map((i) => [i.impactKind, i.direction, i.subjectRole])).toEqual([
      ["company_project_funds_decrease", "decrease", "actual_payer"],
      ["receivable_increase", "increase", "creditor"]
    ]);

    const bind = adapter.toOperatingFactInput(
      makeSnapshot("bind:b1", {
        eventKind: "contract_bind",
        contractId: "contract-1",
        contractVersionId: "contract-ver-1"
      })
    );
    expect(bind.input.factKind).toBe("fund_movement");
    expect(bind.input.direction).toBe("neutral");
    expect(bind.input.subjects.debtor).toEqual({ kind: "participating_company", id: "company-1" });
    expect(bind.input.impacts.map((i) => [i.impactKind, i.direction, i.subjectRole])).toEqual([
      ["receivable_decrease", "decrease", "creditor"],
      ["payable_decrease", "decrease", "payee"]
    ]);
    expect(bind.input.impacts[1]).toEqual(
      expect.objectContaining({
        sourceImpactKey: "payable:contract-1",
        subject: { kind: "downstream_counterparty", id: "party-ver-1" },
        impactSnapshot: expect.objectContaining({
          contractId: "contract-1",
          contractVersionId: "contract-ver-1",
          temporaryAdvanceId: "adv-1"
        })
      })
    );

    // T-06: included_in_opening skips funds_decrease while keeping receivable_increase
    const execIncluded = adapter.toOperatingFactInput(
      makeSnapshot("exec:opening-1", {
        eventKind: "execution",
        openingTreatment: "included_in_opening"
      })
    );
    expect(execIncluded.input.impacts.map((i) => [i.impactKind, i.direction])).toEqual([
      ["receivable_increase", "increase"]
    ]);

    // T-06: public_cash channel emits public_cash_funds_decrease (never company_project_funds_decrease)
    const execPublicCash = adapter.toOperatingFactInput(
      makeSnapshot("exec:cash-1", {
        eventKind: "execution",
        fundingChannel: "public_cash"
      })
    );
    expect(execPublicCash.input.subjects.actualPayer).toEqual({
      kind: "public_cash",
      id: "public_cash"
    });
    expect(execPublicCash.input.impacts.map((i) => [i.impactKind, i.direction, i.subject])).toEqual([
      ["public_cash_funds_decrease", "decrease", { kind: "public_cash", id: "public_cash" }],
      ["receivable_increase", "increase", { kind: "participating_company", id: "company-1" }]
    ]);

    // T-06: public_cash + included_in_opening also skips public_cash_funds_decrease
    const execPublicCashOpening = adapter.toOperatingFactInput(
      makeSnapshot("exec:cash-opening-1", {
        eventKind: "execution",
        fundingChannel: "public_cash",
        openingTreatment: "included_in_opening"
      })
    );
    expect(execPublicCashOpening.input.impacts.map((i) => i.impactKind)).toEqual([
      "receivable_increase"
    ]);

    const refund = adapter.toOperatingFactInput(
      makeSnapshot("refund:r1", { eventKind: "refund" })
    );
    expect(refund.input.factKind).toBe("fund_movement");
    expect(refund.input.direction).toBe("inflow");
    expect(refund.input.subjects.actualPayer?.kind).toBe("participating_company");
    expect(refund.input.impacts.map((i) => [i.impactKind, i.direction, i.subjectRole])).toEqual([
      ["company_project_funds_increase", "increase", "payee"],
      ["receivable_decrease", "decrease", "creditor"]
    ]);

    const expense = adapter.toOperatingFactInput(
      makeSnapshot("expense:x1", {
        eventKind: "expense_conversion",
        costCategoryCode: "temporary_machinery_shift"
      })
    );
    expect(expense.input.factKind).toBe("expense");
    expect(expense.input.direction).toBe("neutral");
    expect(expense.input.impacts).toEqual([
      expect.objectContaining({
        impactKind: "confirmed_cost",
        direction: "increase",
        subjectRole: "cost_bearing_company",
        costCategoryCode: "machinery_and_rental"
      }),
      expect.objectContaining({
        impactKind: "receivable_decrease",
        direction: "decrease",
        subjectRole: "creditor"
      })
    ]);

    expect(() =>
      adapter.toOperatingFactInput(
        makeSnapshot("expense:bad", {
          eventKind: "expense_conversion",
          costCategoryCode: "unsupported_code"
        })
      )
    ).toThrow("不受支持");
  });

  it("extracts public_cash fundingChannel and openingTreatment from execution rows in readSourceSnapshot (T-06)", async () => {
    const adapter = new TemporaryContractAdvanceOperatingSourceAdapter();
    const tx = {
      project: {
        findUnique: jest.fn().mockResolvedValue({
          operatingLedgerEffectiveDate: new Date("2026-01-01T00:00:00.000Z")
        })
      },
      projectAffiliateAssignment: {
        findFirst: jest.fn().mockResolvedValue({
          id: "aff-assign-1",
          businessPartyVersionId: "aff-ver-1",
          affiliateNameSnapshot: "施工总包企业",
          affiliateCreditCodeSnapshot: "91520100MA00000001"
        })
      },
      temporaryContractAdvanceExecution: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce({
            id: "exec-pub-1",
            amountCents: 500_000n,
            paidAt: new Date("2026-12-08T08:00:00.000Z"),
            voucherFileId: "v-1",
            executedByUserId: "keeper-1",
            companyEntityIdSnapshot: "company-1",
            openingTreatment: "not_included",
            account: { kind: "public_cash", companyEntityId: null },
            createdAt: new Date("2026-12-08T08:00:00.000Z"),
            advance: {
              id: "adv-1",
              code: "ZFK-20261208-0001",
              projectId: "project-1",
              payeeBusinessPartyVersionId: "party-ver-1",
              payeeNameSnapshot: "贵州恒兴建材有限公司"
            }
          })
          .mockResolvedValueOnce({
            id: "exec-open-1",
            amountCents: 600_000n,
            paidAt: new Date("2026-11-01T08:00:00.000Z"),
            voucherFileId: "v-2",
            executedByUserId: "cashier-1",
            companyEntityIdSnapshot: "company-1",
            openingTreatment: "included_in_opening",
            account: { kind: "company", companyEntityId: "company-1" },
            createdAt: new Date("2026-12-08T08:00:00.000Z"),
            advance: {
              id: "adv-1",
              code: "ZFK-20261208-0001",
              projectId: "project-1",
              payeeBusinessPartyVersionId: "party-ver-1",
              payeeNameSnapshot: "贵州恒兴建材有限公司"
            }
          })
      }
    };

    const pubSnap = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: TEMPORARY_CONTRACT_ADVANCE_OPERATING_SOURCE_TYPE,
      sourceBusinessId: "exec:exec-pub-1"
    });
    expect(pubSnap?.sourceSnapshot).toMatchObject({
      fundingChannel: "public_cash"
    });
    expect(pubSnap?.sourceSnapshot).not.toHaveProperty("openingTreatment");
    const pubFact = adapter.toOperatingFactInput(pubSnap!);
    expect(pubFact.input.impacts.map((i) => i.impactKind)).toEqual([
      "public_cash_funds_decrease",
      "receivable_increase"
    ]);

    const openSnap = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: TEMPORARY_CONTRACT_ADVANCE_OPERATING_SOURCE_TYPE,
      sourceBusinessId: "exec:exec-open-1"
    });
    expect(openSnap?.sourceSnapshot).toMatchObject({
      openingTreatment: "included_in_opening"
    });
    const openFact = adapter.toOperatingFactInput(openSnap!);
    expect(openFact.input.impacts.map((i) => i.impactKind)).toEqual(["receivable_increase"]);
  });
});
