import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { OPERATING_IMPACT_KINDS } from "@jiangkong/shared-domain";
import { Prisma } from "@prisma/client";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ExpenseClaimService } from "./expense-claim.service";

function buildExpenseReversalFixture(options?: {
  claimType?: string;
  claimStatus?: string;
  projectId?: string | null;
  companyPayableAmountCents?: bigint;
  fundedAmountCents?: bigint;
  executionAmountCents?: bigint;
  executionStatus?: "confirmed" | "reversed";
  accountKind?: "company" | "public_cash";
  openingTreatment?: "not_included" | "included_in_opening";
  actorRoles?: string[];
  custodianId?: string | null;
  existingRefundCount?: number;
  hasSubsequentCorrection?: boolean;
  hasPendingReview?: boolean;
  remainingConfirmedExecutions?: Array<{ id: string; amountCents: bigint }>;
  existingOperatingFact?: boolean;
}) {
  const actorRoles = options?.actorRoles ?? ["finance_director"];
  const accountKind = options?.accountKind ?? "company";
  const openingTreatment = options?.openingTreatment ?? "not_included";
  const execAmountCents = options?.executionAmountCents ?? 15000n;
  const claim = {
    id: "claim-1",
    code: "BX-2026-001",
    claimType: options?.claimType ?? "reimbursement",
    status: options?.claimStatus ?? "paid",
    projectId: options?.projectId === undefined ? "proj-1" : options.projectId,
    companyEntityId: "co-a",
    companyPayableAmountCents: options?.companyPayableAmountCents ?? 15000n,
    fundedAmountCents: options?.fundedAmountCents ?? 15000n
  };

  const execution = {
    id: "exec-1",
    expenseClaimId: "claim-1",
    amountCents: execAmountCents,
    status: options?.executionStatus ?? "confirmed",
    reversedAt: options?.executionStatus === "reversed" ? new Date("2026-12-17T08:00:00Z") : null,
    reversedByUserId: options?.executionStatus === "reversed" ? "u-fd" : null,
    reversalReason: options?.executionStatus === "reversed" ? "已冲销原因" : null,
    reversalRegistrationId: options?.executionStatus === "reversed" ? "reg-rev-existing" : null,
    reversalIdempotencyKey: options?.executionStatus === "reversed" ? "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" : null,
    registeredOperationalPayment: {
      id: "op-1",
      accountId: "acc-1",
      registrationId: openingTreatment === "included_in_opening" ? null : "reg-2",
      openingTreatment,
      actualPayerCompanyId: accountKind === "public_cash" ? null : "co-a",
      allocations:
        openingTreatment === "included_in_opening"
          ? []
          : [
              { paymentId: "op-1", sourceBatchId: "sb-v1-a", amountCents: 10000n },
              { paymentId: "op-1", sourceBatchId: "sb-v1-b", amountCents: 5000n }
            ],
      registration: openingTreatment === "included_in_opening" ? null : { id: "reg-2", version: 2 },
      account: {
        id: "acc-1",
        kind: accountKind,
        publicCashCustody:
          accountKind === "public_cash"
            ? { currentCustodianId: options?.custodianId ?? "u-comp" }
            : null
      },
      repayments: [],
      expensePublicCashCosts: []
    }
  };

  const createdRegs: Array<Record<string, unknown>> = [];
  let createdBatches: Array<Record<string, unknown>> = [];
  let updatedExec: Record<string, unknown> | null = null;
  let updatedClaim: Record<string, unknown> | null = null;

  const currentConfirmedReg = {
    id: "reg-3",
    accountId: "acc-1",
    version: 3,
    status: "confirmed",
    asOfDate: "2026-12-10",
    balanceYuan: new Prisma.Decimal("850.0000"),
    coveredExecutionIds: [],
    sources: [
      {
        id: "sb-v3-a",
        lineNo: 1,
        sourceStatus: "known",
        sourceName: "自有资金A",
        projectStatus: "project",
        projectId: "proj-1",
        amountYuan: new Prisma.Decimal("500.0000")
      },
      {
        id: "sb-v3-b",
        lineNo: 2,
        sourceStatus: "known",
        sourceName: "自有资金B",
        projectStatus: "company_daily",
        projectId: null,
        amountYuan: new Prisma.Decimal("350.0000")
      }
    ]
  };

  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([claim]),
    $executeRaw: jest.fn().mockResolvedValue(1),
    user: {
      findUnique: jest.fn().mockResolvedValue({ isActive: true })
    },
    userPosition: {
      findMany: jest.fn().mockResolvedValue(actorRoles.map((_, idx) => ({ positionId: `pos-${idx}` })))
    },
    position: {
      findMany: jest.fn().mockResolvedValue(actorRoles.map((role, idx) => ({ id: `pos-${idx}`, key: role })))
    },
    expenseClaimPaymentExecution: {
      findFirst: jest.fn().mockResolvedValue(execution),
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
        updatedExec = { ...execution, ...data };
        return updatedExec;
      }),
      findMany: jest.fn().mockResolvedValue(options?.remainingConfirmedExecutions ?? [])
    },
    paymentExecutionRefund: {
      count: jest.fn().mockResolvedValue(options?.existingRefundCount ?? 0),
      aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 0n } })
    },
    registeredFundAccount: {
      update: jest.fn().mockResolvedValue({ id: "acc-1" })
    },
    fundAccountBalanceRegistration: {
      findFirst: jest.fn().mockImplementation(async ({ where }: { where?: { status?: string; kind?: string } }) => {
        if (where?.status === "pending_review") {
          return options?.hasPendingReview ? { id: "reg-pending" } : null;
        }
        if (where?.kind === "correction") {
          return options?.hasSubsequentCorrection ? { id: "reg-corr" } : null;
        }
        return currentConfirmedReg;
      }),
      findFirstOrThrow: jest.fn().mockResolvedValue({ id: "reg-3", version: 3 }),
      create: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
        const rec = { id: "reg-exp-rev-1", ...data };
        createdRegs.push(rec);
        return rec;
      })
    },
    fundAccountSourceBatch: {
      findMany: jest.fn().mockImplementation(async ({ where }: { where?: { registrationId?: string } }) => {
        if (where?.registrationId === "reg-2") {
          return [
            { id: "sb-v2-a", previousSourceBatchId: "sb-v1-a" },
            { id: "sb-v2-b", previousSourceBatchId: "sb-v1-b" }
          ];
        }
        return [
          { id: "sb-v2-a", previousSourceBatchId: "sb-v1-a" },
          { id: "sb-v2-b", previousSourceBatchId: "sb-v1-b" },
          { id: "sb-v3-a", previousSourceBatchId: "sb-v2-a" },
          { id: "sb-v3-b", previousSourceBatchId: "sb-v2-b" }
        ];
      }),
      createMany: jest.fn().mockImplementation(async ({ data }: { data: Array<Record<string, unknown>> }) => {
        createdBatches = data;
        return { count: data.length };
      })
    },
    expenseClaim: {
      update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
        updatedClaim = { ...claim, ...data };
        return updatedClaim;
      })
    },
    operatingFact: {
      findUnique: jest.fn().mockImplementation(async ({ where }: { where: { sourceType_sourceBusinessId: { sourceBusinessId: string } } }) => {
        if (!options?.existingOperatingFact) return null;
        if (where.sourceType_sourceBusinessId.sourceBusinessId === "exec-1") {
          return {
            id: "fact-orig-1",
            amountCents: execAmountCents,
            affiliateAssignmentId: "aff-1",
            affiliateBusinessPartyVersionId: "bpv-1",
            affiliateNameSnapshot: "施工企业甲",
            affiliateCreditCodeSnapshot: "91000000000000001X",
            operatingLedgerEffectiveDateSnapshot: new Date("2026-01-01T00:00:00Z"),
            impacts: [
              {
                sourceImpactKey: "payable:claim-1",
                impactKind: "payable_decrease",
                amountCents: execAmountCents,
                direction: "decrease",
                subjectRole: "payee",
                subjectKind: "employee",
                subjectId: "emp-1"
              },
              {
                sourceImpactKey:
                  accountKind === "public_cash"
                    ? "public_cash_funds_decrease"
                    : "company_project_funds_decrease",
                impactKind:
                  accountKind === "public_cash"
                    ? "public_cash_funds_decrease"
                    : "company_project_funds_decrease",
                amountCents: execAmountCents,
                direction: "decrease",
                subjectRole: "actual_payer",
                subjectKind: accountKind === "public_cash" ? "public_cash" : "participating_company",
                subjectId: accountKind === "public_cash" ? "public_cash" : "co-a"
              }
            ]
          };
        }
        return null;
      })
    }
  };

  const prisma = {
    $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx))
  };
  const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const operatingLedger = { appendConfirmedSourceInTransaction: jest.fn().mockResolvedValue({ id: "fact-rev-1" }) };

  const service = new ExpenseClaimService(
    prisma as never,
    {} as never,
    audit as never,
    auth as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    operatingLedger as never
  );

  return {
    service,
    tx,
    auth,
    audit,
    operatingLedger,
    getCreatedRegs: () => createdRegs,
    getCreatedBatches: () => createdBatches,
    getUpdatedExec: () => updatedExec,
    getUpdatedClaim: () => updatedClaim
  };
}

describe("ExpenseClaimService - reversePaymentExecution", () => {
  it("reverses a company-paid reimbursement execution, restores balance/descendant batches, reverts claim status, appends operating reversal, and records audit", async () => {
    const fixture = buildExpenseReversalFixture({
      actorRoles: ["finance_director"],
      accountKind: "company",
      openingTreatment: "not_included",
      existingOperatingFact: true
    });

    const result = await fixture.service.reversePaymentExecution("claim-1", "exec-1", "u-fd", {
      reason: "付款账户录错需重新付款",
      confirmationPassword: "secret",
      expectedRegistrationId: "reg-3",
      idempotencyKey: "11111111-1111-4111-8111-111111111111"
    });

    expect(result).toEqual({
      executionId: "exec-1",
      expenseClaimId: "claim-1",
      paidAmountCents: "0",
      status: "approved_pending_payment",
      reversalRegistrationId: "reg-exp-rev-1",
      replayed: false
    });
    expect(fixture.auth.confirmPassword).toHaveBeenCalledWith("u-fd", "secret");
    expect(fixture.getCreatedRegs()).toHaveLength(1);
    expect(fixture.getCreatedRegs()[0]).toMatchObject({
      kind: "expense_payment_reversal",
      status: "confirmed",
      accountId: "acc-1",
      previousRegistrationId: "reg-3",
      version: 4
    });
    expect((fixture.getCreatedRegs()[0]!.balanceYuan as Prisma.Decimal).toFixed(4)).toBe("1000.0000");
    expect((fixture.getCreatedBatches()[0]!.amountYuan as Prisma.Decimal).toFixed(4)).toBe("600.0000");
    expect((fixture.getCreatedBatches()[1]!.amountYuan as Prisma.Decimal).toFixed(4)).toBe("400.0000");
    expect(fixture.getUpdatedExec()).toMatchObject({
      status: "reversed",
      reversedByUserId: "u-fd",
      reversalReason: "付款账户录错需重新付款",
      reversalRegistrationId: "reg-exp-rev-1"
    });
    expect(fixture.getUpdatedClaim()).toMatchObject({
      fundedAmountCents: 0n,
      status: "approved_pending_payment"
    });
    expect(fixture.operatingLedger.appendConfirmedSourceInTransaction).toHaveBeenCalledWith(
      fixture.tx,
      expect.objectContaining({
        adjustsFactId: "fact-orig-1",
        direction: "inflow",
        amountCents: 15000n,
        impacts: [
          expect.objectContaining({
            sourceImpactKey: "payable:claim-1",
            impactKind: "payable_decrease",
            amountCents: 15000n,
            direction: "increase"
          }),
          expect.objectContaining({
            sourceImpactKey: "company_project_funds_decrease",
            impactKind: "company_project_funds_decrease",
            amountCents: 15000n,
            direction: "increase"
          })
        ]
      }),
      "u-fd",
      "reversal"
    );
    expect(fixture.audit.record).toHaveBeenCalledWith(
      fixture.tx,
      expect.objectContaining({
        action: "expense_claim.reimbursement.payment.reverse",
        businessId: "claim-1"
      })
    );
  });

  it("reverses included_in_opening reimbursement execution without touching fund account balance", async () => {
    const fixture = buildExpenseReversalFixture({
      actorRoles: ["finance_director"],
      accountKind: "company",
      openingTreatment: "included_in_opening"
    });

    const result = await fixture.service.reversePaymentExecution("claim-1", "exec-1", "u-fd", {
      reason: "历史补登重复冲销",
      confirmationPassword: "secret",
      idempotencyKey: "22222222-2222-4222-8222-222222222222"
    });

    expect(result).toMatchObject({
      status: "approved_pending_payment",
      paidAmountCents: "0",
      reversalRegistrationId: null
    });
    expect(fixture.getCreatedRegs()).toHaveLength(0);
    expect(fixture.tx.fundAccountBalanceRegistration.create).not.toHaveBeenCalled();
    expect(fixture.getUpdatedExec()).toMatchObject({
      status: "reversed",
      reversalRegistrationId: null
    });
  });

  it("reverts claim to partially_paid when another confirmed execution remains", async () => {
    const fixture = buildExpenseReversalFixture({
      actorRoles: ["finance_director"],
      companyPayableAmountCents: 30000n,
      fundedAmountCents: 30000n,
      executionAmountCents: 15000n,
      remainingConfirmedExecutions: [{ id: "exec-2", amountCents: 15000n }]
    });

    const result = await fixture.service.reversePaymentExecution("claim-1", "exec-1", "u-fd", {
      reason: "第二笔录错冲销",
      confirmationPassword: "secret",
      idempotencyKey: "33333333-3333-4333-8333-333333333333"
    });

    expect(result).toMatchObject({
      paidAmountCents: "15000",
      status: "partially_paid"
    });
  });

  it("allows active comprehensive_director custodian to reverse public_cash reimbursement payment", async () => {
    const fixture = buildExpenseReversalFixture({
      actorRoles: ["comprehensive_director"],
      accountKind: "public_cash",
      custodianId: "u-comp"
    });

    const result = await fixture.service.reversePaymentExecution("claim-1", "exec-1", "u-comp", {
      reason: "公共现金录重冲销",
      confirmationPassword: "secret",
      idempotencyKey: "44444444-4444-4444-8444-444444444444"
    });

    expect(result.reversalRegistrationId).toBe("reg-exp-rev-1");
    expect(fixture.getCreatedRegs()[0]).toMatchObject({ kind: "expense_payment_reversal" });
  });

  it("emits valid canonical impactKind public_cash_funds_decrease with inverted direction (never undefined public_cash_funds_increase) on public_cash operating reversal", async () => {
    const fixture = buildExpenseReversalFixture({
      actorRoles: ["comprehensive_director"],
      accountKind: "public_cash",
      custodianId: "u-comp",
      existingOperatingFact: true
    });

    await fixture.service.reversePaymentExecution("claim-1", "exec-1", "u-comp", {
      reason: "公共现金实付冲销校验",
      confirmationPassword: "secret",
      expectedRegistrationId: "reg-3",
      idempotencyKey: "44444444-4444-4444-8444-444444444445"
    });

    expect(fixture.operatingLedger.appendConfirmedSourceInTransaction).toHaveBeenCalledTimes(1);
    const [, reversalInput, , entryKind] =
      fixture.operatingLedger.appendConfirmedSourceInTransaction.mock.calls[0];
    expect(entryKind).toBe("reversal");
    expect(reversalInput.impacts).toEqual([
      expect.objectContaining({
        sourceImpactKey: "payable:claim-1",
        impactKind: "payable_decrease",
        amountCents: 15000n,
        direction: "increase",
        subjectRole: "payee",
        subject: { kind: "employee", id: "emp-1" }
      }),
      expect.objectContaining({
        sourceImpactKey: "public_cash_funds_decrease",
        impactKind: "public_cash_funds_decrease",
        amountCents: 15000n,
        direction: "increase",
        subjectRole: "actual_payer",
        subject: { kind: "public_cash", id: "public_cash" }
      })
    ]);
    const validKinds = new Set<string>(OPERATING_IMPACT_KINDS);
    for (const impact of reversalInput.impacts) {
      expect(validKinds.has(impact.impactKind)).toBe(true);
      expect(impact.impactKind).not.toBe("public_cash_funds_increase");
    }
  });

  it("enforces strict account boundary: blocks finance_director on public_cash and blocks comprehensive_director on company account", async () => {
    const fdOnCash = buildExpenseReversalFixture({
      actorRoles: ["finance_director"],
      accountKind: "public_cash",
      custodianId: "u-comp"
    });
    await expect(
      fdOnCash.service.reversePaymentExecution("claim-1", "exec-1", "u-fd", {
        reason: "财务主管不能冲公共现金",
        confirmationPassword: "secret",
        idempotencyKey: "55555555-5555-4555-8555-555555555555"
      })
    ).rejects.toThrow(ForbiddenException);

    const compOnCompany = buildExpenseReversalFixture({
      actorRoles: ["comprehensive_director"],
      accountKind: "company"
    });
    await expect(
      compOnCompany.service.reversePaymentExecution("claim-1", "exec-1", "u-comp", {
        reason: "综合部主管不能冲对公户",
        confirmationPassword: "secret",
        idempotencyKey: "66666666-6666-4666-8666-666666666666"
      })
    ).rejects.toThrow(ForbiddenException);
  });

  it("blocks reversal for incidental_expense, executions with active refunds, and executions crossed by confirmed correction", async () => {
    const incidental = buildExpenseReversalFixture({ claimType: "incidental_expense" });
    await expect(
      incidental.service.reversePaymentExecution("claim-1", "exec-1", "u-fd", {
        reason: "非报销单测试",
        confirmationPassword: "secret",
        idempotencyKey: "77777777-7777-4777-8777-777777777777"
      })
    ).rejects.toThrow(BadRequestException);

    const withRefund = buildExpenseReversalFixture({ existingRefundCount: 1 });
    await expect(
      withRefund.service.reversePaymentExecution("claim-1", "exec-1", "u-fd", {
        reason: "已有退款测试",
        confirmationPassword: "secret",
        idempotencyKey: "88888888-8888-4888-8888-888888888888"
      })
    ).rejects.toThrow(ConflictException);

    const afterCorrection = buildExpenseReversalFixture({ hasSubsequentCorrection: true });
    await expect(
      afterCorrection.service.reversePaymentExecution("claim-1", "exec-1", "u-fd", {
        reason: "跨核对更正测试",
        confirmationPassword: "secret",
        idempotencyKey: "99999999-9999-4999-8999-999999999999"
      })
    ).rejects.toThrow(ConflictException);
    expect(afterCorrection.tx.fundAccountBalanceRegistration.create).not.toHaveBeenCalled();
  });

  it("replays idempotently when the same actor resubmits an already reversed execution with identical key and reason", async () => {
    const fixture = buildExpenseReversalFixture({
      executionStatus: "reversed",
      claimStatus: "approved_pending_payment",
      fundedAmountCents: 0n
    });

    const result = await fixture.service.reversePaymentExecution("claim-1", "exec-1", "u-fd", {
      reason: "已冲销原因",
      confirmationPassword: "secret",
      idempotencyKey: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    });

    expect(result).toEqual({
      executionId: "exec-1",
      expenseClaimId: "claim-1",
      paidAmountCents: "0",
      status: "approved_pending_payment",
      reversalRegistrationId: "reg-rev-existing",
      replayed: true
    });
  });
});

describe("Migration #410 SQL invariants", () => {
  const migrationPath = join(
    __dirname,
    "../../prisma/migrations/20261218040000_phase3_principal_return_and_expense_reversal/migration.sql"
  );
  const sql = readFileSync(migrationPath, "utf8");

  it("registers principal_return_reversal and expense_payment_reversal kinds while preserving prior kinds", () => {
    expect(sql).toContain("'principal_return_reversal'");
    expect(sql).toContain("'expense_payment_reversal'");
    expect(sql).toContain("'company_pool_receipt_reversal'");
    expect(sql).toContain("'temporary_contract_advance_refund'");
  });

  it("enforces least-privilege column grants and PUBLIC-execute leak verification without touching FileObject triggers", () => {
    expect(sql).toContain("REVOKE ALL ON FUNCTION");
    expect(sql).toContain("GRANT UPDATE");
    expect(sql).toContain("DO $privilege_verify$");
    expect(sql).toContain("MIGRATION_410_PUBLIC_EXECUTE_LEAK");
    expect(sql).not.toContain("CREATE OR REPLACE FUNCTION public.jg_file_business_binding_columns");
  });
});
