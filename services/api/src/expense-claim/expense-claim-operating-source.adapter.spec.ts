import {
  EmployeeProjectLoanEntryOperatingSourceAdapter,
  ExpenseClaimApprovalOperatingSourceAdapter,
  ExpenseClaimPaymentExecutionOperatingSourceAdapter
} from "./expense-claim-operating-source.adapter";
import type { OperatingSourceSnapshot } from "../operating-ledger/operating-source-adapter";

jest.mock("../fund-account/registered-operational-payment", () => ({
  observeRegisteredOperationalPaymentSource: jest.fn().mockResolvedValue(null)
}));

describe("POL-06 expense operating source adapters", () => {
  it("creates cost and employee payable only when reimbursement approval is confirmed", () => {
    const mapped = new ExpenseClaimApprovalOperatingSourceAdapter().toOperatingFactInput(
      snapshot("expense_claim_approval", "claim-1", {
        claimType: "reimbursement",
        companyEntityId: "company-1",
        applicantUserId: "employee-1",
        applicantNameSnapshot: "张三",
        applicantPhoneSnapshot: "13800000001",
        requestedAmountCents: "3000",
        companyPayableAmountCents: "3000",
        approvedAt: "2026-08-15T01:00:00.000Z",
        confirmedAt: "2026-08-15T02:00:00.000Z",
        confirmedByUserId: "general-manager-1",
        reimbursementLines: [
          {
            id: "line-1",
            sortOrder: "1",
            expenseCategory: "现场交通",
            occurredOn: "2026-08-14T00:00:00.000Z",
            purpose: "项目现场交通",
            amountCents: "3000"
          }
        ]
      })
    );

    expect(mapped.entryKind).toBe("original");
    expect(mapped.input.impacts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          impactKind: "confirmed_cost",
          amountCents: 3000n,
          costCategoryCode: "project_daily_expense"
        }),
        expect.objectContaining({
          impactKind: "payable_increase",
          amountCents: 3000n,
          subject: { kind: "employee", id: "employee-1" }
        })
      ])
    );
    expect(mapped.input.impacts).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ impactKind: "company_project_funds_decrease" })
      ])
    );
  });

  it("preserves both reimbursement costs while booking the payable amount in whole cents", () => {
    const approved = snapshot("expense_claim_approval", "claim-precision", {
      claimType: "reimbursement",
      companyEntityId: "company-1",
      applicantUserId: "employee-1",
      applicantNameSnapshot: "合成报销人",
      requestedAmountCents: "1",
      requestedAmountYuan: "0.0100",
      companyPayableAmountCents: "1",
      approvedAt: "2026-08-15T01:00:00.000Z",
      confirmedAt: "2026-08-15T02:00:00.000Z",
      confirmedByUserId: "approver",
      reimbursementLines: ["1", "2"].map((sortOrder, index) => ({
        id: "line-" + sortOrder, sortOrder, expenseCategory: "办公费",
        occurredOn: "2026-08-14T00:00:00.000Z", purpose: "验收",
        amountYuan: "0.0050", amountCents: index === 0 ? "1" : "0"
      }))
    });
    const { input } = new ExpenseClaimApprovalOperatingSourceAdapter().toOperatingFactInput(approved);
    expect(input).toMatchObject({ numericProtocolVersion: 2, amountCents: null, amountYuan: "0.0100" });
    expect(input.impacts).toMatchObject([
      { impactKind: "confirmed_cost", amountYuan: "0.0050", amountCents: null },
      { impactKind: "confirmed_cost", amountYuan: "0.0050", amountCents: null },
      { impactKind: "payable_increase", amountYuan: "0.0100", amountCents: null }
    ]);
  });

  it("retains the established cash-link cents protocol when each exact-input line is cent-exact", () => {
    const approved = snapshot("expense_claim_approval", "claim-exact-cent", {
      claimType: "reimbursement",
      companyEntityId: "company-1",
      applicantUserId: "employee-1",
      applicantNameSnapshot: "合成报销人",
      requestedAmountCents: "1234",
      requestedAmountYuan: "12.3400",
      companyPayableAmountCents: "1234",
      approvedAt: "2026-08-15T01:00:00.000Z",
      confirmedAt: "2026-08-15T02:00:00.000Z",
      confirmedByUserId: "approver",
      reimbursementLines: [{ id: "line-1", sortOrder: "1", expenseCategory: "办公费",
        occurredOn: "2026-08-14T00:00:00.000Z", purpose: "验收", amountYuan: "12.3400", amountCents: "1234" }]
    });
    const { input } = new ExpenseClaimApprovalOperatingSourceAdapter().toOperatingFactInput(approved);
    expect(input.amountCents).toBe(1234n);
    expect(input.impacts).toMatchObject([
      { impactKind: "confirmed_cost", amountCents: 1234n },
      { impactKind: "payable_increase", amountCents: 1234n }
    ]);
  });

  it.each([undefined, null, "bearing-company"])("confirms the cost once with the bearing decision %s", companyId => {
    const mapped = new ExpenseClaimApprovalOperatingSourceAdapter().toOperatingFactInput(
      snapshot("expense_claim_approval", "claim-bearing", {
        companyEntityId: "original-company",
        ...(companyId !== undefined ? { costBearingCompanyEntityId: companyId } : {}),
        claimType: "incidental_expense",
        incidentalExpenseCategory: "temporary_service",
        payeeNameSnapshot: "服务方",
        requestedAmountCents: "800",
        companyPayableAmountCents: "800",
        approvedAt: "2026-08-15T03:00:00.000Z",
        confirmedAt: "2026-08-15T03:00:00.000Z",
        confirmedByUserId: "approver"
      })
    );
    const impacts = mapped.input.impacts.filter(impact => impact.impactKind === "confirmed_cost");
    expect(impacts).toHaveLength(1);
    expect(impacts[0].amountCents).toBe(800n);
    const resolved = companyId === undefined ? "original-company" : companyId;
    const expected = resolved === null ? undefined : { kind: "participating_company", id: resolved };
    expect(mapped.input.subjects.costBearingCompany).toEqual(expected);
    expect(impacts[0].subject).toEqual(expected);
    expect(mapped.input.subjects.actualPayer).toBeUndefined();
  });

  it("uses actual expense payment only to clear payable and project funds", () => {
    const mapped = new ExpenseClaimPaymentExecutionOperatingSourceAdapter().toOperatingFactInput(
      snapshot("expense_claim_payment_execution", "payment-1", {
        expenseClaimId: "claim-1",
        claimType: "reimbursement",
        paymentSubjectCompanyEntityId: "company-1",
        applicantUserId: "employee-1",
        applicantNameSnapshot: "张三",
        applicantPhoneSnapshot: "13800000001",
        amountCents: "3000",
        paidAt: "2026-08-15T03:00:00.000Z",
        confirmedAt: "2026-08-15T03:00:00.000Z",
        recordedByUserId: "finance-1",
        voucherFileId: "voucher-1"
      })
    );

    expect(mapped.input.impacts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          impactKind: "payable_decrease",
          amountCents: 3000n,
          subject: { kind: "employee", id: "employee-1" }
        }),
        expect.objectContaining({
          impactKind: "company_project_funds_decrease",
          amountCents: 3000n,
          subject: { kind: "participating_company", id: "company-1" }
        })
      ])
    );
    expect(mapped.input.impacts).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ impactKind: "confirmed_cost" })])
    );
  });

  it("clears the payable and public cash once without adding an expense cost", () => {
    const mapped = new ExpenseClaimPaymentExecutionOperatingSourceAdapter().toOperatingFactInput(
      snapshot("expense_claim_payment_execution", "cash-execution", {
        expenseClaimId: "claim-1",
        claimType: "reimbursement",
        registeredFunding: { actualPayerCompanyId: null, actualPayerName: "公共现金" },
        applicantUserId: "employee-1",
        applicantNameSnapshot: "张三",
        applicantPhoneSnapshot: "13800000001",
        amountCents: "3000",
        paidAt: "2026-08-15T03:00:00.000Z",
        confirmedAt: "2026-08-15T03:00:00.000Z",
        recordedByUserId: "cash-keeper",
        voucherFileId: "voucher-1"
      })
    );
    expect(mapped.input.impacts).toMatchObject([
      { impactKind: "payable_decrease", amountCents: 3000n },
      { impactKind: "public_cash_funds_decrease", amountCents: 3000n, subject: { kind: "public_cash", id: "public_cash" } }
    ]);
  });

  it("uses each frozen registered payer without creating a second cost impact", () => {
    const adapter = new ExpenseClaimPaymentExecutionOperatingSourceAdapter();
    for (const [executionId, companyId] of [["payment-1", "company-2"], ["payment-2", "company-3"]]) {
      const mapped = adapter.toOperatingFactInput(snapshot("expense_claim_payment_execution", executionId, {
        expenseClaimId: "claim-1",
        claimType: "reimbursement",
        paymentSubjectCompanyEntityId: "later-claim-payer",
        registeredFunding: { actualPayerCompanyId: companyId },
        applicantUserId: "employee-1",
        applicantNameSnapshot: "张三",
        applicantPhoneSnapshot: "13800000001",
        amountCents: "3000",
        paidAt: "2026-08-15T03:00:00.000Z",
        confirmedAt: "2026-08-15T03:00:00.000Z",
        recordedByUserId: "finance-1",
        voucherFileId: "voucher-1"
      }));
      expect(mapped.input.impacts).toMatchObject([
        { impactKind: "payable_decrease", idempotencyKey: `expense_claim_payment_execution:${executionId}:payable` },
        {
          impactKind: "company_project_funds_decrease",
          idempotencyKey: `expense_claim_payment_execution:${executionId}:funds`,
          subject: { kind: "participating_company", id: companyId }
        }
      ]);
    }
  });

  it("maps only a linked employee repayment reversal as a reversal against its original fact", () => {
    const mapped = new EmployeeProjectLoanEntryOperatingSourceAdapter().toOperatingFactInput(
      snapshot("employee_project_loan_entry", "loan-entry-reversal-1", {
        employeeUserId: "employee-1",
        companyEntityId: "company-1",
        entryType: "reversal",
        amountCents: "3000",
        balanceDeltaCents: "3000",
        sourceRepaymentId: "repayment-1",
        reversalOfEntryId: "loan-entry-repayment-1",
        adjustsFactId: "operating-fact-repayment-1",
        occurredAt: "2026-08-15T04:00:00.000Z",
        confirmedAt: "2026-08-15T04:00:00.000Z",
        confirmedByUserId: "finance-director-1"
      })
    );

    expect(mapped.entryKind).toBe("reversal");
    expect(mapped.input.adjustsFactId).toBe("operating-fact-repayment-1");
    expect(mapped.input.impacts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ impactKind: "receivable_decrease", direction: "increase" }),
        expect.objectContaining({
          impactKind: "company_project_funds_increase",
          direction: "decrease",
          subjectRole: "payee"
        })
      ])
    );
  });

  it("reads a repayment reversal only when its original repayment fact is already formal", async () => {
    const adapter = new EmployeeProjectLoanEntryOperatingSourceAdapter();
    const tx = {
      employeeProjectLoanEntry: {
        findUnique: jest
          .fn()
          .mockResolvedValueOnce({
            id: "loan-entry-reversal-1",
            loanAccountId: "loan-account-1",
            entryType: "reversal",
            amountCents: 3000n,
            balanceDeltaCents: 3000n,
            sourceExpenseClaimId: null,
            sourceRepaymentId: null,
            reversalOfEntryId: "loan-entry-repayment-1",
            voucherFileId: null,
            paymentMethod: null,
            occurredAt: new Date("2026-08-15T04:00:00.000Z"),
            createdByUserId: "finance-director-1",
            note: "录入更正",
            createdAt: new Date("2026-08-15T04:00:00.000Z")
          })
          .mockResolvedValueOnce({
            id: "loan-entry-repayment-1",
            loanAccountId: "loan-account-1",
            entryType: "repayment",
            sourceRepaymentId: "repayment-1",
            amountCents: 3000n,
            balanceDeltaCents: -3000n
          })
      },
      employeeProjectLoanAccount: {
        findUnique: jest.fn().mockResolvedValue({
          id: "loan-account-1",
          projectId: "project-1",
          userId: "employee-1",
          companyEntityId: "company-1"
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({
          operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
        })
      },
      projectAffiliateAssignment: {
        findFirst: jest.fn().mockResolvedValue({
          id: "affiliate-assignment-1",
          businessPartyVersionId: "affiliate-version-1",
          affiliateNameSnapshot: "施工企业",
          affiliateCreditCodeSnapshot: null
        })
      },
      operatingFact: { findUnique: jest.fn().mockResolvedValue({ id: "fact-1" }) }
    };

    await expect(
      adapter.readSourceSnapshot(tx as never, {
        projectId: "project-1",
        sourceType: "employee_project_loan_entry",
        sourceBusinessId: "loan-entry-reversal-1"
      })
    ).resolves.toMatchObject({
      sourceSnapshot: expect.objectContaining({
        sourceRepaymentId: "repayment-1",
        adjustsFactId: "fact-1"
      })
    });
  });

  it("does not record a second cost when the expense claim belongs to an actual purchase batch", () => {
    const mapped = new ExpenseClaimApprovalOperatingSourceAdapter().toOperatingFactInput(
      snapshot("expense_claim_approval", "claim-batch-1", {
        claimType: "incidental_expense",
        incidentalExpenseCategory: "procurement_office_supplies",
        actualPurchaseBatchId: "batch-1",
        companyEntityId: "company-1",
        applicantUserId: "buyer-1",
        applicantNameSnapshot: "采购经办",
        applicantPhoneSnapshot: "13800000002",
        payeeNameSnapshot: "合成供应商",
        requestedAmountCents: "300000",
        companyPayableAmountCents: "300000",
        approvedAt: "2026-11-20T01:00:00.000Z",
        confirmedAt: "2026-11-20T02:00:00.000Z",
        confirmedByUserId: "finance-director-1"
      })
    );

    expect(mapped.input.impacts).toEqual([
      expect.objectContaining({
        impactKind: "payable_increase",
        amountCents: 300000n,
        subject: { kind: "downstream_counterparty", id: "downstream_counterparty:合成供应商" }
      })
    ]);
    expect(mapped.input.impacts).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ impactKind: "confirmed_cost" })])
    );
  });

  it("skips funds_decrease while retaining payable_decrease when expense payment execution is included_in_opening (#704)", () => {
    const publicCashMapped = new ExpenseClaimPaymentExecutionOperatingSourceAdapter().toOperatingFactInput(
      snapshot("expense_claim_payment_execution", "exec-lxfy-opening-1", {
        expenseClaimId: "claim-lxfy-1",
        claimType: "incidental_expense",
        openingTreatment: "included_in_opening",
        registeredFunding: {
          id: "op-1",
          actualPayerCompanyId: null,
          actualPayerName: "公共现金",
          originalDebtorCompanyId: "company-1"
        },
        applicantUserId: "user-1",
        applicantNameSnapshot: "经办人",
        applicantPhoneSnapshot: "13800000001",
        payeeNameSnapshot: "保洁供应商",
        amountCents: "60000",
        paidAt: "2026-11-03T00:00:00.000Z",
        confirmedAt: "2026-12-10T01:00:00.000Z",
        paymentMethod: "现金",
        voucherFileId: "voucher-1",
        recordedByUserId: "keeper-1",
        note: "12月7日前已付"
      })
    );
    expect(publicCashMapped.input.impacts).toEqual([
      expect.objectContaining({
        impactKind: "payable_decrease",
        amountCents: 60000n
      })
    ]);

    const companyMapped = new ExpenseClaimPaymentExecutionOperatingSourceAdapter().toOperatingFactInput(
      snapshot("expense_claim_payment_execution", "exec-bx-opening-1", {
        expenseClaimId: "claim-bx-1",
        claimType: "reimbursement",
        openingTreatment: "included_in_opening",
        registeredFunding: {
          id: "op-2",
          actualPayerCompanyId: "company-1",
          actualPayerName: "甲公司",
          originalDebtorCompanyId: "company-1"
        },
        applicantUserId: "emp-1",
        applicantNameSnapshot: "报销人",
        applicantPhoneSnapshot: "13800000002",
        payeeNameSnapshot: null,
        amountCents: "150000",
        paidAt: "2026-10-27T00:00:00.000Z",
        confirmedAt: "2026-12-10T01:05:00.000Z",
        paymentMethod: "银行转账",
        voucherFileId: "voucher-2",
        recordedByUserId: "finance-1",
        note: "核对前已付"
      })
    );
    expect(companyMapped.input.impacts).toEqual([
      expect.objectContaining({
        impactKind: "payable_decrease",
        amountCents: 150000n
      })
    ]);

    const loanMapped = new EmployeeProjectLoanEntryOperatingSourceAdapter().toOperatingFactInput(
      snapshot("employee_project_loan_entry", "loan-disb-opening-1", {
        loanAccountId: "loan-acc-1",
        employeeUserId: "emp-1",
        companyEntityId: "company-1",
        entryType: "disbursement",
        openingTreatment: "included_in_opening",
        amountCents: "200000",
        balanceDeltaCents: "200000",
        sourceExpenseClaimId: "claim-jk-1",
        sourceExpenseClaimCode: "JK-20261101-001",
        sourceRepaymentId: null,
        reversalOfEntryId: null,
        voucherFileId: "voucher-3",
        paymentMethod: "银行转账",
        note: "核对前已放款",
        occurredAt: "2026-11-01T00:00:00.000Z",
        confirmedByUserId: "finance-1",
        confirmedAt: "2026-12-10T01:10:00.000Z"
      })
    );
    expect(loanMapped.input.impacts).toEqual([
      expect.objectContaining({
        impactKind: "receivable_increase",
        amountCents: 200000n
      })
    ]);
  });

  it("reads and projects external borrower petty cash entries when loanAccount.userId is null", async () => {
    const adapter = new EmployeeProjectLoanEntryOperatingSourceAdapter();
    const tx = {
      employeeProjectLoanEntry: {
        findUnique: jest.fn().mockResolvedValue({
          id: "loan-entry-ext-1",
          loanAccountId: "loan-account-ext-1",
          entryType: "disbursement",
          amountCents: 150000n,
          balanceDeltaCents: 150000n,
          sourceExpenseClaimId: "claim-loan-ext-1",
          sourceRepaymentId: null,
          sourceReservationId: null,
          reversalOfEntryId: null,
          voucherFileId: "voucher-ext-1",
          paymentMethod: "银行转账",
          fundingChannel: "company",
          fundAccountId: null,
          occurredAt: new Date("2026-12-10T00:00:00.000Z"),
          createdByUserId: "cashier-1",
          note: "外部施工队长暂支",
          createdAt: new Date("2026-12-10T01:00:00.000Z")
        })
      },
      employeeProjectLoanAccount: {
        findUnique: jest.fn().mockResolvedValue({
          id: "loan-account-ext-1",
          projectId: "project-1",
          userId: null,
          borrowerKind: "external_person",
          borrowerKey: "external:张师傅",
          borrowerNameSnapshot: "张师傅",
          companyEntityId: "company-1"
        })
      },
      expenseClaim: {
        findUnique: jest.fn().mockResolvedValue({
          id: "claim-loan-ext-1",
          code: "JK-20261210-001",
          projectId: "project-1",
          applicantUserId: null,
          applicantNameSnapshot: "  张师傅 "
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({
          operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
        })
      },
      projectAffiliateAssignment: {
        findFirst: jest.fn().mockResolvedValue({
          id: "affiliate-assignment-1",
          businessPartyVersionId: "affiliate-version-1",
          affiliateNameSnapshot: "施工企业",
          affiliateCreditCodeSnapshot: null
        })
      }
    };

    const snap = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: "employee_project_loan_entry",
      sourceBusinessId: "loan-entry-ext-1"
    });
    expect(snap).not.toBeNull();
    expect(snap?.sourceSnapshot).toMatchObject({
      loanAccountId: "loan-account-ext-1",
      employeeUserId: "external:张师傅",
      entryType: "disbursement",
      amountCents: "150000"
    });

    const fact = adapter.toOperatingFactInput(snap!);
    expect(fact.input.subjects).toMatchObject({
      debtor: { kind: "employee", id: "external:张师傅" },
      payee: { kind: "employee", id: "external:张师傅" },
      creditor: { kind: "participating_company", id: "company-1" }
    });

    // Rejects when claim's external borrower does not match the loan account's borrowerKey
    tx.expenseClaim.findUnique.mockResolvedValueOnce({
      id: "claim-loan-ext-1",
      code: "JK-20261210-001",
      projectId: "project-1",
      applicantUserId: null,
      applicantNameSnapshot: "李师傅"
    });
    await expect(
      adapter.readSourceSnapshot(tx as never, {
        projectId: "project-1",
        sourceType: "employee_project_loan_entry",
        sourceBusinessId: "loan-entry-ext-1"
      })
    ).rejects.toThrow("员工借款分录与费用申请的项目或员工不一致");
  });

  it("filters reversed ExpenseClaimPaymentExecution rows out during project replay and source lookup", async () => {
    const adapter = new ExpenseClaimPaymentExecutionOperatingSourceAdapter();
    const findMany = jest.fn().mockResolvedValue([]);
    const findUnique = jest.fn().mockResolvedValue({
      id: "exec-reversed-1",
      expenseClaimId: "claim-1",
      status: "reversed",
      amountCents: 15000n,
      paidAt: new Date("2026-12-10T00:00:00.000Z")
    });
    const tx = {
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([{ id: "claim-1" }]),
        findUnique: jest.fn()
      },
      expenseClaimPaymentExecution: { findMany, findUnique }
    };

    const projectSnaps = await adapter.readProjectSnapshots(tx as never, "project-1");
    expect(projectSnaps).toEqual([]);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          expenseClaimId: { in: ["claim-1"] },
          status: "confirmed"
        }
      })
    );

    const singleSnap = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: "expense_claim_payment_execution",
      sourceBusinessId: "exec-reversed-1"
    });
    expect(singleSnap).toBeNull();
    expect(tx.expenseClaim.findUnique).not.toHaveBeenCalled();
  });

  it("skips offline-backfilled employee loan entries in readProjectSnapshots, readSourceSnapshot, and funds_decrease (T-08)", async () => {
    const adapter = new EmployeeProjectLoanEntryOperatingSourceAdapter();
    const findMany = jest.fn().mockResolvedValue([
      {
        id: "loan-backfill-1",
        loanAccountId: "loan-acc-1",
        entryType: "disbursement",
        amountCents: 80000n,
        balanceDeltaCents: 80000n,
        sourceExpenseClaimId: null,
        sourceOfflineBackfillId: "offline-backfill-1",
        sourceRepaymentId: null,
        sourceReservationId: null,
        reversalOfEntryId: null,
        voucherFileId: null,
        paymentMethod: null,
        fundingChannel: "company",
        fundAccountId: "fund-acc-1",
        occurredAt: new Date("2026-12-10T00:00:00.000Z"),
        createdByUserId: "cashier-1",
        note: "线下补录暂支",
        createdAt: new Date("2026-12-10T01:00:00.000Z")
      }
    ]);
    const findUnique = jest.fn().mockResolvedValue({
      id: "loan-backfill-1",
      loanAccountId: "loan-acc-1",
      entryType: "disbursement",
      amountCents: 80000n,
      balanceDeltaCents: 80000n,
      sourceOfflineBackfillId: "offline-backfill-1"
    });
    const tx = {
      employeeProjectLoanAccount: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "loan-acc-1",
            projectId: "project-1",
            userId: "emp-1",
            companyEntityId: "company-1"
          }
        ]),
        findUnique: jest.fn()
      },
      employeeProjectLoanEntry: { findMany, findUnique }
    };

    await expect(adapter.readProjectSnapshots(tx as never, "project-1")).resolves.toEqual([]);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          sourceOfflineBackfillId: null
        })
      })
    );
    await expect(
      adapter.readSourceSnapshot(tx as never, {
        projectId: "project-1",
        sourceType: "employee_project_loan_entry",
        sourceBusinessId: "loan-backfill-1"
      })
    ).resolves.toBeNull();
    expect(tx.employeeProjectLoanAccount.findUnique).not.toHaveBeenCalled();

    // Defense-in-depth: direct snapshot with sourceOfflineBackfillId never emits funds_decrease
    const mapped = adapter.toOperatingFactInput(
      snapshot("employee_project_loan_entry", "loan-backfill-direct-1", {
        loanAccountId: "loan-acc-1",
        employeeUserId: "emp-1",
        companyEntityId: "company-1",
        entryType: "disbursement",
        sourceOfflineBackfillId: "offline-backfill-1",
        amountCents: "80000",
        balanceDeltaCents: "80000",
        occurredAt: "2026-12-10T00:00:00.000Z",
        confirmedByUserId: "cashier-1",
        confirmedAt: "2026-12-10T01:00:00.000Z"
      })
    );
    expect(mapped.input.impacts).toEqual([
      expect.objectContaining({
        impactKind: "receivable_increase",
        amountCents: 80000n
      })
    ]);
    expect(mapped.input.impacts.some((i) => i.impactKind.includes("funds_decrease"))).toBe(false);
  });

  it("replays upward-corrected incidental_expense without throwing BadRequestException and keeps original approved payable", async () => {
    const adapter = new ExpenseClaimApprovalOperatingSourceAdapter();
    const tx = {
      expenseClaim: {
        findUnique: jest.fn().mockResolvedValue({
          id: "claim-inc-up-1",
          code: "LXFY-2026-001",
          claimType: "incidental_expense",
          incidentalExpenseCategory: "temporary_service",
          actualPurchaseBatchId: null,
          projectId: "project-1",
          companyEntityId: "company-1",
          costBearingCompanySpecified: false,
          costBearingCompanyEntityId: null,
          applicantUserId: "user-1",
          applicantNameSnapshot: "综合主管",
          applicantPhoneSnapshot: "13800000001",
          payeeNameSnapshot: "临时服务商",
          requestedAmountCents: 1000000n,
          requestedAmountYuan: null,
          companyPayableAmountCents: 1200000n,
          status: "partially_paid",
          approvedAt: new Date("2026-12-01T00:00:00.000Z")
        })
      },
      expenseClaimLine: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findFirst: jest.fn().mockResolvedValue({ id: "inst-1" }) },
      approvalActionLog: {
        findFirst: jest.fn().mockResolvedValue({
          actorUserId: "gm-1",
          createdAt: new Date("2026-12-01T01:00:00.000Z")
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({
          operatingLedgerEffectiveDate: new Date("2026-01-01T00:00:00.000Z")
        })
      },
      projectAffiliateAssignment: {
        findFirst: jest.fn().mockResolvedValue({
          id: "aff-1",
          businessPartyVersionId: "bpv-1",
          affiliateNameSnapshot: "施工企业甲",
          affiliateCreditCodeSnapshot: null
        })
      }
    };

    const dbSnap = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: "expense_claim_approval",
      sourceBusinessId: "claim-inc-up-1"
    });
    expect(dbSnap).not.toBeNull();
    expect(dbSnap!.sourceSnapshot).toMatchObject({
      requestedAmountCents: "1000000",
      companyPayableAmountCents: "1000000"
    });
    const mappedFromDb = adapter.toOperatingFactInput(dbSnap!);
    expect(mappedFromDb.input.impacts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ impactKind: "confirmed_cost", amountCents: 1000000n }),
        expect.objectContaining({ impactKind: "payable_increase", amountCents: 1000000n })
      ])
    );

    // Also handles a direct snapshot whose companyPayableAmountCents > requestedAmountCents
    const directMapped = adapter.toOperatingFactInput(
      snapshot("expense_claim_approval", "claim-inc-up-2", {
        claimType: "incidental_expense",
        incidentalExpenseCategory: "temporary_service",
        companyEntityId: "company-1",
        applicantUserId: "user-1",
        applicantNameSnapshot: "综合主管",
        payeeNameSnapshot: "临时服务商",
        requestedAmountCents: "1000000",
        companyPayableAmountCents: "1250000",
        approvedAt: "2026-12-01T00:00:00.000Z",
        confirmedAt: "2026-12-01T01:00:00.000Z",
        confirmedByUserId: "gm-1"
      })
    );
    expect(directMapped.input.impacts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ impactKind: "confirmed_cost", amountCents: 1000000n }),
        expect.objectContaining({ impactKind: "payable_increase", amountCents: 1000000n })
      ])
    );

    // Still rejects invalid reimbursement where payable > requested
    expect(() =>
      adapter.toOperatingFactInput(
        snapshot("expense_claim_approval", "claim-reimb-bad", {
          claimType: "reimbursement",
          companyEntityId: "company-1",
          applicantUserId: "emp-1",
          applicantNameSnapshot: "员工",
          requestedAmountCents: "1000",
          companyPayableAmountCents: "1500",
          approvedAt: "2026-12-01T00:00:00.000Z",
          confirmedAt: "2026-12-01T01:00:00.000Z",
          confirmedByUserId: "gm-1",
          reimbursementLines: [
            {
              id: "l-1",
              sortOrder: "1",
              expenseCategory: "交通费",
              occurredOn: "2026-12-01T00:00:00.000Z",
              purpose: "出差",
              amountCents: "1000"
            }
          ]
        })
      )
    ).toThrow("费用确认金额或待付金额不正确");
  });

  it("Wave 3B: writes debtor subject on ExpenseClaimApproval and ExpenseClaimPaymentExecution for company subledger payables while preserving unattributed proxy safety", () => {
    const approvalAdapter = new ExpenseClaimApprovalOperatingSourceAdapter();
    const paymentAdapter = new ExpenseClaimPaymentExecutionOperatingSourceAdapter();

    // 1. Approval with positive payable writes debtor = costBearingCompany
    const approved = approvalAdapter.toOperatingFactInput(
      snapshot("expense_claim_approval", "claim-debtor-1", {
        claimType: "reimbursement",
        companyEntityId: "company-1",
        costBearingCompanyEntityId: "company-bearing",
        applicantUserId: "emp-1",
        applicantNameSnapshot: "张三",
        requestedAmountCents: "5000",
        companyPayableAmountCents: "5000",
        approvedAt: "2026-12-01T00:00:00.000Z",
        confirmedAt: "2026-12-01T01:00:00.000Z",
        confirmedByUserId: "gm-1",
        reimbursementLines: [
          {
            id: "line-d1",
            sortOrder: "1",
            expenseCategory: "交通费",
            occurredOn: "2026-12-01T00:00:00.000Z",
            purpose: "现场通勤",
            amountCents: "5000"
          }
        ]
      })
    );
    expect(approved.input.subjects.debtor).toEqual({
      kind: "participating_company",
      id: "company-bearing"
    });
    expect(approved.input.subjects.costBearingCompany).toEqual({
      kind: "participating_company",
      id: "company-bearing"
    });

    // 2. Approval with 0 payable (e.g. fully offset against loan) omits debtor
    const zeroPayable = approvalAdapter.toOperatingFactInput(
      snapshot("expense_claim_approval", "claim-debtor-zero", {
        claimType: "reimbursement",
        companyEntityId: "company-1",
        applicantUserId: "emp-1",
        applicantNameSnapshot: "张三",
        requestedAmountCents: "5000",
        companyPayableAmountCents: "0",
        approvedAt: "2026-12-01T00:00:00.000Z",
        confirmedAt: "2026-12-01T01:00:00.000Z",
        confirmedByUserId: "gm-1",
        reimbursementLines: [
          {
            id: "line-d0",
            sortOrder: "1",
            expenseCategory: "交通费",
            occurredOn: "2026-12-01T00:00:00.000Z",
            purpose: "冲抵借款",
            amountCents: "5000"
          }
        ]
      })
    );
    expect(zeroPayable.input.subjects.debtor).toBeUndefined();

    // 3. Cross-company registered payment uses originalDebtorCompanyId as debtor (and actualPayerCompanyId as actualPayer)
    const proxyPaid = paymentAdapter.toOperatingFactInput(
      snapshot("expense_claim_payment_execution", "exec-debtor-proxy", {
        expenseClaimId: "claim-debtor-1",
        claimType: "reimbursement",
        companyEntityId: "company-1",
        costBearingCompanyEntityId: "company-bearing",
        registeredFunding: {
          actualPayerCompanyId: "company-payer-b",
          actualPayerName: "乙公司",
          originalDebtorCompanyId: "company-bearing"
        },
        applicantUserId: "emp-1",
        applicantNameSnapshot: "张三",
        amountCents: "5000",
        paidAt: "2026-12-02T00:00:00.000Z",
        confirmedAt: "2026-12-02T01:00:00.000Z",
        recordedByUserId: "cashier-1",
        voucherFileId: "voucher-d1"
      })
    );
    expect(proxyPaid.input.subjects.actualPayer).toEqual({
      kind: "participating_company",
      id: "company-payer-b"
    });
    expect(proxyPaid.input.subjects.debtor).toEqual({
      kind: "participating_company",
      id: "company-bearing"
    });

    // 4. Unattributed registered funding (explicit originalDebtorCompanyId: null) MUST NOT assign non-participating payer as debtor
    const unattributedProxy = paymentAdapter.toOperatingFactInput(
      snapshot("expense_claim_payment_execution", "exec-debtor-unattributed", {
        expenseClaimId: "claim-debtor-1",
        claimType: "reimbursement",
        registeredFunding: {
          actualPayerCompanyId: "company-non-participating",
          actualPayerName: "非参与代付公司",
          originalDebtorCompanyId: null
        },
        applicantUserId: "emp-1",
        applicantNameSnapshot: "张三",
        amountCents: "5000",
        paidAt: "2026-12-02T00:00:00.000Z",
        confirmedAt: "2026-12-02T01:00:00.000Z",
        recordedByUserId: "cashier-1",
        voucherFileId: "voucher-d2"
      })
    );
    expect(unattributedProxy.input.subjects.debtor).toBeUndefined();

    // 5. Legacy payment without registeredFunding falls back to costBearingCompanyEntityId / companyEntityId / payer
    const legacyPaid = paymentAdapter.toOperatingFactInput(
      snapshot("expense_claim_payment_execution", "exec-debtor-legacy", {
        expenseClaimId: "claim-debtor-1",
        claimType: "reimbursement",
        companyEntityId: "company-1",
        paymentSubjectCompanyEntityId: "company-1",
        applicantUserId: "emp-1",
        applicantNameSnapshot: "张三",
        amountCents: "5000",
        paidAt: "2026-12-02T00:00:00.000Z",
        confirmedAt: "2026-12-02T01:00:00.000Z",
        recordedByUserId: "cashier-1",
        voucherFileId: "voucher-d3"
      })
    );
    expect(legacyPaid.input.subjects.debtor).toEqual({
      kind: "participating_company",
      id: "company-1"
    });
  });

  it("reconstructs original approval payable and emits :void_remaining correction for short-closed and approved-then-voided claims", async () => {
    const adapter = new ExpenseClaimApprovalOperatingSourceAdapter();
    const approvedAt = new Date("2026-12-20T01:00:00.000Z");
    const closedShortAt = new Date("2026-12-29T02:00:00.000Z");
    const effectiveDate = new Date("2026-01-01T00:00:00.000Z");
    const claimRow = {
      id: "claim-voided-1",
      code: "FY-20261229-V1",
      claimType: "reimbursement",
      incidentalExpenseCategory: null,
      actualPurchaseBatchId: null,
      projectId: "project-1",
      companyEntityId: "company-1",
      costBearingCompanySpecified: true,
      costBearingCompanyEntityId: null,
      applicantUserId: "employee-1",
      applicantNameSnapshot: "张三",
      applicantPhoneSnapshot: "13800000001",
      payeeNameSnapshot: "张三",
      requestedAmountCents: 10000n,
      requestedAmountYuan: null,
      companyPayableAmountCents: 0n,
      voidedRemainingAmountCents: 10000n,
      closedShortAt,
      closedShortByUserId: "u-custodian",
      closedShortReason: "取消报销整单作废",
      approvedAt,
      status: "voided"
    };
    const tx = {
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([claimRow]),
        findUnique: jest.fn().mockResolvedValue(claimRow)
      },
      expenseClaimLine: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "line-1",
            sortOrder: 1,
            expenseCategory: "现场交通",
            occurredOn: new Date("2026-12-19T00:00:00.000Z"),
            purpose: "交通",
            amountCents: 10000n,
            amountYuan: null
          }
        ])
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({ id: "inst-1" })
      },
      approvalActionLog: {
        findFirst: jest.fn().mockResolvedValue({
          actorUserId: "gm-1",
          createdAt: new Date("2026-12-20T01:30:00.000Z")
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({ operatingLedgerEffectiveDate: effectiveDate })
      },
      projectAffiliateAssignment: {
        findFirst: jest.fn().mockResolvedValue({
          id: "aff-1",
          businessPartyVersionId: "bpv-1",
          affiliateNameSnapshot: "施工企业甲",
          affiliateCreditCodeSnapshot: null
        })
      },
      operatingFact: {
        findUnique: jest.fn().mockResolvedValue({
          id: "fact-orig-v1",
          operatingLedgerEffectiveDateSnapshot: effectiveDate,
          affiliateAssignmentId: "aff-1",
          affiliateBusinessPartyVersionId: "bpv-1",
          affiliateNameSnapshot: "施工企业甲",
          affiliateCreditCodeSnapshot: null
        })
      }
    };

    const snapshots = await adapter.readProjectSnapshots(tx as never, "project-1");
    expect(snapshots).toHaveLength(2);

    const originalMapped = adapter.toOperatingFactInput(snapshots[0]!);
    expect(originalMapped.entryKind).toBe("original");
    expect(originalMapped.input.sourceBusinessId).toBe("claim-voided-1");
    expect(originalMapped.input.impacts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ impactKind: "payable_increase", amountCents: 10000n })
      ])
    );

    const correctionMapped = adapter.toOperatingFactInput(snapshots[1]!);
    expect(correctionMapped.entryKind).toBe("correction");
    expect(correctionMapped.input).toMatchObject({
      sourceBusinessId: "claim-voided-1:void_remaining",
      adjustsFactId: "fact-orig-v1",
      amountCents: 10000n,
      direction: "inflow",
      subjects: { payee: { kind: "employee", id: "employee-1" } }
    });
    expect(correctionMapped.input.subjects.costBearingCompany).toBeUndefined();
    expect(correctionMapped.input.impacts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ impactKind: "confirmed_cost", direction: "decrease", amountCents: 10000n }),
        expect.objectContaining({ impactKind: "payable_decrease", direction: "decrease", amountCents: 10000n })
      ])
    );

    const singleCorrection = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: "expense_claim_approval",
      sourceBusinessId: "claim-voided-1:void_remaining"
    });
    expect(singleCorrection?.sourceBusinessId).toBe("claim-voided-1:void_remaining");
  });

  it("includes debtor: company on company-borne :void_remaining operating correction for company subledger payable conservation", async () => {
    const adapter = new ExpenseClaimApprovalOperatingSourceAdapter();
    const closedShortAt = new Date("2026-12-29T02:00:00.000Z");
    const effectiveDate = new Date("2026-01-01T00:00:00.000Z");
    const claimRow = {
      id: "claim-company-void-1",
      code: "FY-20261229-CV1",
      claimType: "reimbursement",
      incidentalExpenseCategory: null,
      actualPurchaseBatchId: null,
      projectId: "project-1",
      companyEntityId: "company-1",
      costBearingCompanySpecified: true,
      costBearingCompanyEntityId: "company-1",
      applicantUserId: "employee-1",
      applicantNameSnapshot: "张三",
      applicantPhoneSnapshot: "13800000001",
      payeeNameSnapshot: "张三",
      requestedAmountCents: 10000n,
      requestedAmountYuan: null,
      companyPayableAmountCents: 6000n,
      voidedRemainingAmountCents: 4000n,
      closedShortAt,
      closedShortByUserId: "u-cashier",
      closedShortReason: "按实结清余款作废",
      approvedAt: new Date("2026-12-20T01:00:00.000Z"),
      status: "paid"
    };
    const tx = {
      expenseClaim: {
        findUnique: jest.fn().mockResolvedValue(claimRow)
      },
      operatingFact: {
        findUnique: jest.fn().mockResolvedValue({
          id: "fact-orig-cv1",
          operatingLedgerEffectiveDateSnapshot: effectiveDate,
          affiliateAssignmentId: "aff-1",
          affiliateBusinessPartyVersionId: "bpv-1",
          affiliateNameSnapshot: "施工企业甲",
          affiliateCreditCodeSnapshot: null
        })
      }
    };
    const correctionSnapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: "expense_claim_approval",
      sourceBusinessId: "claim-company-void-1:void_remaining"
    });
    expect(correctionSnapshot).not.toBeNull();
    const mapped = adapter.toOperatingFactInput(correctionSnapshot!);
    expect(mapped.entryKind).toBe("correction");
    expect(mapped.input.subjects).toEqual({
      costBearingCompany: { kind: "participating_company", id: "company-1" },
      debtor: { kind: "participating_company", id: "company-1" },
      payee: { kind: "employee", id: "employee-1" }
    });
  });

  it("P0-9: prioritizes explicit costBearingCompanyEntityId (including null) over stale claim.companyEntityId in payment execution adapter and matches approval replay", () => {
    const approvalAdapter = new ExpenseClaimApprovalOperatingSourceAdapter();
    const paymentAdapter = new ExpenseClaimPaymentExecutionOperatingSourceAdapter();

    // Case 1: Project-borne claim (costBearingCompanyEntityId: null) with stale companyEntityId: "company-a"
    const projectApproval = approvalAdapter.toOperatingFactInput(
      snapshot("expense_claim_approval", "claim-p09-proj", {
        claimType: "reimbursement",
        companyEntityId: "company-a",
        costBearingCompanyEntityId: null,
        applicantUserId: "emp-1",
        applicantNameSnapshot: "张三",
        requestedAmountCents: "5000",
        companyPayableAmountCents: "5000",
        approvedAt: "2026-12-01T00:00:00.000Z",
        confirmedAt: "2026-12-01T01:00:00.000Z",
        confirmedByUserId: "gm-1",
        reimbursementLines: [
          {
            id: "line-p09-1",
            sortOrder: "1",
            expenseCategory: "交通费",
            occurredOn: "2026-12-01T00:00:00.000Z",
            purpose: "项目公共现金报销",
            amountCents: "5000"
          }
        ]
      })
    );
    const projectPublicCashPayment = paymentAdapter.toOperatingFactInput(
      snapshot("expense_claim_payment_execution", "exec-p09-cash", {
        expenseClaimId: "claim-p09-proj",
        claimType: "reimbursement",
        companyEntityId: "company-a",
        costBearingCompanyEntityId: null,
        registeredFunding: {
          actualPayerCompanyId: null,
          actualPayerName: "公共现金",
          originalDebtorCompanyId: null
        },
        applicantUserId: "emp-1",
        applicantNameSnapshot: "张三",
        amountCents: "5000",
        paidAt: "2026-12-02T00:00:00.000Z",
        confirmedAt: "2026-12-02T01:00:00.000Z",
        recordedByUserId: "custodian-1",
        voucherFileId: "voucher-p09-1"
      })
    );
    const projectBankPayment = paymentAdapter.toOperatingFactInput(
      snapshot("expense_claim_payment_execution", "exec-p09-bank-on-proj", {
        expenseClaimId: "claim-p09-proj",
        claimType: "reimbursement",
        companyEntityId: "company-a",
        costBearingCompanyEntityId: null,
        registeredFunding: {
          actualPayerCompanyId: "company-b",
          actualPayerName: "乙公司",
          // Even if a legacy funding row mistakenly stored company-a, explicit costBearingCompanyEntityId=null wins!
          originalDebtorCompanyId: "company-a"
        },
        applicantUserId: "emp-1",
        applicantNameSnapshot: "张三",
        amountCents: "5000",
        paidAt: "2026-12-02T00:00:00.000Z",
        confirmedAt: "2026-12-02T01:00:00.000Z",
        recordedByUserId: "cashier-1",
        voucherFileId: "voucher-p09-2"
      })
    );
    expect(projectApproval.input.subjects.debtor).toBeUndefined();
    expect(projectPublicCashPayment.input.subjects.debtor).toBeUndefined();
    expect(projectPublicCashPayment.input.subjects.actualPayer).toEqual({
      kind: "public_cash",
      id: "public_cash"
    });
    expect(projectBankPayment.input.subjects.debtor).toBeUndefined();
    expect(projectBankPayment.input.subjects.actualPayer).toEqual({
      kind: "participating_company",
      id: "company-b"
    });

    // Case 2: Claim switched to company B (costBearingCompanyEntityId: "company-b") with stale companyEntityId: "company-a"
    const switchedCompanyApproval = approvalAdapter.toOperatingFactInput(
      snapshot("expense_claim_approval", "claim-p09-co-b", {
        claimType: "reimbursement",
        companyEntityId: "company-a",
        costBearingCompanyEntityId: "company-b",
        applicantUserId: "emp-1",
        applicantNameSnapshot: "张三",
        requestedAmountCents: "6000",
        companyPayableAmountCents: "6000",
        approvedAt: "2026-12-01T00:00:00.000Z",
        confirmedAt: "2026-12-01T01:00:00.000Z",
        confirmedByUserId: "gm-1",
        reimbursementLines: [
          {
            id: "line-p09-2",
            sortOrder: "1",
            expenseCategory: "交通费",
            occurredOn: "2026-12-01T00:00:00.000Z",
            purpose: "改由乙公司承担",
            amountCents: "6000"
          }
        ]
      })
    );
    const switchedCompanyPayment = paymentAdapter.toOperatingFactInput(
      snapshot("expense_claim_payment_execution", "exec-p09-co-b", {
        expenseClaimId: "claim-p09-co-b",
        claimType: "reimbursement",
        companyEntityId: "company-a",
        costBearingCompanyEntityId: "company-b",
        registeredFunding: {
          actualPayerCompanyId: "company-b",
          actualPayerName: "乙公司",
          originalDebtorCompanyId: "company-b"
        },
        applicantUserId: "emp-1",
        applicantNameSnapshot: "张三",
        amountCents: "6000",
        paidAt: "2026-12-02T00:00:00.000Z",
        confirmedAt: "2026-12-02T01:00:00.000Z",
        recordedByUserId: "cashier-1",
        voucherFileId: "voucher-p09-3"
      })
    );
    expect(switchedCompanyApproval.input.subjects.debtor).toEqual({
      kind: "participating_company",
      id: "company-b"
    });
    expect(switchedCompanyPayment.input.subjects.debtor).toEqual({
      kind: "participating_company",
      id: "company-b"
    });
    expect(switchedCompanyPayment.input.subjects.actualPayer).toEqual({
      kind: "participating_company",
      id: "company-b"
    });
  });
})

function snapshot(
  sourceType: string,
  sourceBusinessId: string,
  sourceSnapshot: Record<string, unknown>
): OperatingSourceSnapshot {
  return {
    projectId: "project-1",
    sourceType,
    sourceBusinessId,
    sourceBusinessCode: sourceBusinessId,
    sourceVersion: 1,
    status: "confirmed",
    sourceSnapshot: {
      formalStatus: "confirmed",
      operatingLedgerEffectiveDate: "2026-08-01T00:00:00.000Z",
      affiliate: {
        assignmentId: "affiliate-assignment-1",
        businessPartyVersionId: "affiliate-version-1",
        name: "施工企业",
        creditCode: null
      },
      ...sourceSnapshot
    } as never
  };
}
