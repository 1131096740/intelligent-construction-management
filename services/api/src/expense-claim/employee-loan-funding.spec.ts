import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { RegisteredBalanceDecimal } from "../payment/registered-payment-funding";
import {
  creditFundAccountForLoanRepayment,
  debitFundAccountForLoanDisbursement,
  debitFundAccountForLoanRepaymentReversal
} from "./employee-loan-funding";

function makeAccountTx(options?: {
  scopeKey?: string;
  kind?: "public_cash" | "company";
  companyEntityId?: string | null;
  companyName?: string;
  custodianId?: string | null;
  asOfDate?: string;
  balanceYuan?: string | null;
  sources?: Array<{
    id: string;
    lineNo: number;
    sourceStatus: string;
    sourceName: string | null;
    projectStatus: string;
    projectId: string | null;
    amountYuan: string;
  }>;
}) {
  const kind = options?.kind ?? "company";
  const scopeKey = options?.scopeKey ?? (kind === "public_cash" ? "public_cash" : "company:company-1");
  const companyEntityId = kind === "public_cash" ? null : (options?.companyEntityId ?? "company-1");
  const sources = (options?.sources ?? [
    {
      id: "batch-daily",
      lineNo: 1,
      sourceStatus: "known",
      sourceName: "公司日常",
      projectStatus: "company_daily",
      projectId: null,
      amountYuan: "5000.0000"
    }
  ]).map((source) => ({
    ...source,
    amountYuan: new RegisteredBalanceDecimal(source.amountYuan)
  }));
  const hasExplicitBalance = options !== undefined && "balanceYuan" in options;
  const resolvedBalanceYuan = hasExplicitBalance
    ? options!.balanceYuan === null
      ? null
      : new RegisteredBalanceDecimal(options!.balanceYuan!)
    : sources.reduce((sum, s) => sum.plus(s.amountYuan), new RegisteredBalanceDecimal(0));
  const current = {
    id: "reg-1",
    accountId: "acc-1",
    version: 1,
    status: "confirmed",
    asOfDate: options?.asOfDate ?? "2026-12-01",
    balanceYuan: resolvedBalanceYuan,
    coveredExecutionIds: [],
    sources
  };

  const tx = {
    registeredFundAccount: {
      findUnique: jest.fn().mockResolvedValue({
        id: "acc-1",
        scopeKey,
        kind,
        companyEntityId,
        company: companyEntityId ? { id: companyEntityId, name: options?.companyName ?? "建工总公司", isActive: true } : null
      }),
      update: jest.fn().mockResolvedValue({ id: "acc-1" })
    },
    publicCashCustody: {
      findUnique: jest.fn().mockResolvedValue(
        kind === "public_cash"
          ? { currentCustodianId: options?.custodianId ?? "director-1" }
          : null
      )
    },
    fundAccountBalanceRegistration: {
      findFirst: jest.fn().mockImplementation(async ({ where }: { where: { status?: string } }) =>
        where.status === "confirmed" ? current : { version: current.version, status: "confirmed" }
      ),
      findMany: jest.fn().mockResolvedValue([{ id: "reg-1" }]),
      create: jest.fn().mockImplementation(async ({ data }: { data: { id: string } }) => ({ ...data }))
    },
    fundAccountSourceBatch: {
      findMany: jest.fn().mockResolvedValue(sources.map((s) => ({ ...s, previousSourceBatchId: null }))),
      createMany: jest.fn().mockResolvedValue({ count: sources.length })
    },
    registeredFundPaymentAllocation: {
      findMany: jest.fn().mockResolvedValue([])
    },
    registeredFundTransferLine: {
      findMany: jest.fn().mockResolvedValue([])
    },
    registeredFundTransfer: {
      findMany: jest.fn().mockResolvedValue([])
    },
    registeredFundPrincipalReturnApplication: {
      findMany: jest.fn().mockResolvedValue([])
    },
    $queryRaw: jest.fn().mockResolvedValue([{ id: "acc-1" }])
  };

  return { tx, current };
}

describe("employee-loan-funding atomic fund account linkage", () => {
  it("allows current public_cash custodian (comprehensive_director) to disburse and rejects non-custodians", async () => {
    const { tx } = makeAccountTx({
      kind: "public_cash",
      custodianId: "comp-director",
      sources: [
        {
          id: "cash-pool",
          lineNo: 1,
          sourceStatus: "known",
          sourceName: "现金备用金",
          projectStatus: "pending",
          projectId: null,
          amountYuan: "3000.0000"
        }
      ]
    });

    await expect(
      debitFundAccountForLoanDisbursement(tx as never, {
        claimId: "loan-1",
        claimCode: "JK-20261208-001",
        projectId: null,
        expectedChannel: "public_cash",
        amountCents: 100000n,
        paidAt: new Date("2026-12-08T00:00:00Z"),
        actorUserId: "other-director",
        actorRoles: ["comprehensive_director"],
        funding: {
          scopeKey: "public_cash",
          expectedRegistrationId: "reg-1",
          sourceAllocations: [{ sourceBatchId: "cash-pool", amountCents: "100000" }]
        }
      })
    ).rejects.toBeInstanceOf(ForbiddenException);

    const result = await debitFundAccountForLoanDisbursement(tx as never, {
      claimId: "loan-1",
      claimCode: "JK-20261208-001",
      projectId: null,
      expectedChannel: "public_cash",
      amountCents: 100000n,
      paidAt: new Date("2026-12-08T00:00:00Z"),
      actorUserId: "comp-director",
      actorRoles: ["comprehensive_director"],
      funding: {
        scopeKey: "public_cash",
        expectedRegistrationId: "reg-1",
        sourceAllocations: [{ sourceBatchId: "cash-pool", amountCents: "100000" }]
      }
    });

    expect(result).toMatchObject({
      fundingChannel: "public_cash",
      accountId: "acc-1",
      companyEntityId: null,
      accountName: "公共现金"
    });
    expect(tx.fundAccountBalanceRegistration.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        kind: "employee_loan_disbursement",
        status: "confirmed",
        asOfDate: "2026-12-01",
        balanceYuan: new RegisteredBalanceDecimal("2000.0000")
      })
    });
  });

  it("blocks non-project loan disbursement from drawing project-earmarked funds", async () => {
    const { tx } = makeAccountTx({
      kind: "company",
      sources: [
        {
          id: "batch-proj-a",
          lineNo: 1,
          sourceStatus: "known",
          sourceName: "项目A专款",
          projectStatus: "project",
          projectId: "project-a",
          amountYuan: "8000.0000"
        },
        {
          id: "batch-daily",
          lineNo: 2,
          sourceStatus: "known",
          sourceName: "公司日常",
          projectStatus: "company_daily",
          projectId: null,
          amountYuan: "2000.0000"
        }
      ]
    });

    await expect(
      debitFundAccountForLoanDisbursement(tx as never, {
        claimId: "loan-non-proj",
        claimCode: "JK-20261208-002",
        projectId: null,
        expectedChannel: "company",
        amountCents: 100000n,
        paidAt: new Date("2026-12-08T00:00:00Z"),
        actorUserId: "finance-1",
        actorRoles: ["finance_staff"],
        funding: {
          scopeKey: "company:company-1",
          expectedRegistrationId: "reg-1",
          sourceAllocations: [{ sourceBatchId: "batch-proj-a", amountCents: "100000" }]
        }
      })
    ).rejects.toThrow("无项目暂支不能挪用项目专款");

    // Project loan on project-b also cannot draw project-a earmarked batch
    await expect(
      debitFundAccountForLoanDisbursement(tx as never, {
        claimId: "loan-proj-b",
        claimCode: "JK-20261208-003",
        projectId: "project-b",
        expectedChannel: "company",
        amountCents: 100000n,
        paidAt: new Date("2026-12-08T00:00:00Z"),
        actorUserId: "finance-1",
        actorRoles: ["finance_staff"],
        funding: {
          scopeKey: "company:company-1",
          expectedRegistrationId: "reg-1",
          sourceAllocations: [{ sourceBatchId: "batch-proj-a", amountCents: "100000" }]
        }
      })
    ).rejects.toBeInstanceOf(ConflictException);

    // Non-project loan succeeds using company_daily pool
    const ok = await debitFundAccountForLoanDisbursement(tx as never, {
      claimId: "loan-non-proj",
      claimCode: "JK-20261208-002",
      projectId: null,
      expectedChannel: "company",
      amountCents: 100000n,
      paidAt: new Date("2026-12-08T00:00:00Z"),
      actorUserId: "finance-1",
      actorRoles: ["finance_staff"],
      funding: {
        scopeKey: "company:company-1",
        expectedRegistrationId: "reg-1",
        sourceAllocations: [{ sourceBatchId: "batch-daily", amountCents: "100000" }]
      }
    });
    expect(ok.fundingChannel).toBe("company");
    expect(ok.companyEntityId).toBe("company-1");
  });

  it("rejects mismatched channel scopeKey and non-later paidAt dates", async () => {
    const { tx } = makeAccountTx({ kind: "company", asOfDate: "2026-12-08" });

    await expect(
      debitFundAccountForLoanDisbursement(tx as never, {
        claimId: "loan-1",
        claimCode: "JK-1",
        projectId: null,
        expectedChannel: "company",
        amountCents: 10000n,
        paidAt: new Date("2026-12-09T00:00:00Z"),
        actorUserId: "finance-1",
        actorRoles: ["finance_staff"],
        funding: {
          scopeKey: "public_cash",
          expectedRegistrationId: "reg-1",
          sourceAllocations: [{ sourceBatchId: "batch-daily", amountCents: "10000" }]
        }
      })
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      debitFundAccountForLoanDisbursement(tx as never, {
        claimId: "loan-1",
        claimCode: "JK-1",
        projectId: null,
        expectedChannel: "company",
        amountCents: 10000n,
        paidAt: new Date("2026-12-07T00:00:00Z"),
        actorUserId: "finance-1",
        actorRoles: ["finance_staff"],
        funding: {
          scopeKey: "company:company-1",
          expectedRegistrationId: "reg-1",
          sourceAllocations: [{ sourceBatchId: "batch-daily", amountCents: "10000" }]
        }
      })
    ).rejects.toThrow("放款日期早于已核对余额基准日");
  });

  it("supports one-step cross-channel repayment crediting company account or public cash", async () => {
    const { tx } = makeAccountTx({ kind: "company", balanceYuan: "5000.0000" });

    await expect(
      creditFundAccountForLoanRepayment(tx as never, {
        claimId: "loan-1",
        claimCode: "JK-20261208-004",
        repaymentId: "rep-1",
        projectId: "project-a",
        accountScopeKey: "company:company-1",
        expectedRegistrationId: "reg-1",
        amountCents: 60000n,
        repaidAt: new Date("2026-12-08T00:00:00Z"),
        actorUserId: "comp-director",
        actorRoles: ["comprehensive_director"]
      })
    ).rejects.toBeInstanceOf(ForbiddenException);

    const credited = await creditFundAccountForLoanRepayment(tx as never, {
      claimId: "loan-1",
      claimCode: "JK-20261208-004",
      repaymentId: "rep-1",
      projectId: "project-a",
      accountScopeKey: "company:company-1",
      expectedRegistrationId: "reg-1",
      amountCents: 60000n,
      repaidAt: new Date("2026-12-08T00:00:00Z"),
      actorUserId: "finance-director",
      actorRoles: ["finance_director"]
    });

    expect(credited).toMatchObject({
      fundingChannel: "company",
      accountId: "acc-1",
      companyEntityId: "company-1"
    });
    expect(tx.fundAccountBalanceRegistration.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        kind: "employee_loan_repayment",
        asOfDate: "2026-12-01",
        balanceYuan: new RegisteredBalanceDecimal("5600.0000")
      })
    });
    expect(tx.fundAccountSourceBatch.createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({
          sourceName: "员工暂支退回（JK-20261208-004）",
          projectStatus: "project",
          projectId: "project-a",
          amountYuan: new RegisteredBalanceDecimal("600.0000")
        })
      ])
    });
  });

  it("reverses mistaken repayment from matching batch and never touches unrelated project funds", async () => {
    const { tx } = makeAccountTx({
      kind: "company",
      sources: [
        {
          id: "batch-other-proj",
          lineNo: 1,
          sourceStatus: "known",
          sourceName: "项目X专款",
          projectStatus: "project",
          projectId: "project-x",
          amountYuan: "9000.0000"
        },
        {
          id: "batch-repay",
          lineNo: 2,
          sourceStatus: "known",
          sourceName: "员工暂支退回（JK-20261208-005）",
          projectStatus: "company_daily",
          projectId: null,
          amountYuan: "300.0000"
        }
      ]
    });

    // Attempting to reverse 500 yuan when only 300 yuan is non-project and 9000 yuan belongs to project-x MUST fail!
    await expect(
      debitFundAccountForLoanRepaymentReversal(tx as never, {
        claimCode: "JK-20261208-005",
        repaymentId: "rep-too-large",
        accountId: "acc-1",
        projectId: null,
        amountCents: 50000n,
        reason: "金额录多",
        actorUserId: "finance-director"
      })
    ).rejects.toBeInstanceOf(ConflictException);

    // Reversing exact 300 yuan succeeds and keeps project-x untouched
    const reversed = await debitFundAccountForLoanRepaymentReversal(tx as never, {
      claimCode: "JK-20261208-005",
      repaymentId: "rep-ok",
      accountId: "acc-1",
      projectId: null,
      amountCents: 30000n,
      reason: "录入错误冲销",
      actorUserId: "finance-director"
    });
    expect(reversed.registrationId).toBeTruthy();
    expect(tx.fundAccountSourceBatch.createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({
          previousSourceBatchId: "batch-other-proj",
          amountYuan: new RegisteredBalanceDecimal("9000.0000")
        }),
        expect.objectContaining({
          previousSourceBatchId: "batch-repay",
          amountYuan: new RegisteredBalanceDecimal("0.0000")
        })
      ])
    });
  });

  it("supports included_in_opening loan disbursement without debiting balance and enforces 3-state date bounds", async () => {
    const { tx } = makeAccountTx({ kind: "public_cash", custodianId: "comp-director", asOfDate: "2026-12-07", balanceYuan: null });

    // Unknown balance rejects not_included even on asOfDate
    await expect(
      debitFundAccountForLoanDisbursement(tx as never, {
        claimId: "loan-hist-1",
        claimCode: "JK-20261105-001",
        projectId: "project-a",
        expectedChannel: "public_cash",
        amountCents: 200000n,
        paidAt: new Date("2026-12-07T00:00:00Z"),
        actorUserId: "comp-director",
        actorRoles: ["comprehensive_director"],
        funding: {
          scopeKey: "public_cash",
          expectedRegistrationId: "reg-1",
          openingTreatment: "not_included",
          sourceAllocations: [{ sourceBatchId: "batch-daily", amountCents: "200000" }]
        }
      })
    ).rejects.toThrow("余额待核对");

    // Non-empty sourceAllocations rejected for included_in_opening
    await expect(
      debitFundAccountForLoanDisbursement(tx as never, {
        claimId: "loan-hist-1",
        claimCode: "JK-20261105-001",
        projectId: "project-a",
        expectedChannel: "public_cash",
        amountCents: 200000n,
        paidAt: new Date("2026-11-05T00:00:00Z"),
        actorUserId: "comp-director",
        actorRoles: ["comprehensive_director"],
        funding: {
          scopeKey: "public_cash",
          expectedRegistrationId: "reg-1",
          openingTreatment: "included_in_opening",
          openingReason: "盘点前已放款",
          sourceAllocations: [{ sourceBatchId: "batch-daily", amountCents: "200000" }]
        }
      })
    ).rejects.toBeInstanceOf(BadRequestException);

    // Post-asOfDate rejected for included_in_opening
    await expect(
      debitFundAccountForLoanDisbursement(tx as never, {
        claimId: "loan-hist-1",
        claimCode: "JK-20261105-001",
        projectId: "project-a",
        expectedChannel: "public_cash",
        amountCents: 200000n,
        paidAt: new Date("2026-12-08T00:00:00Z"),
        actorUserId: "comp-director",
        actorRoles: ["comprehensive_director"],
        funding: {
          scopeKey: "public_cash",
          expectedRegistrationId: "reg-1",
          openingTreatment: "included_in_opening",
          openingReason: "盘点前已放款",
          sourceAllocations: []
        }
      })
    ).rejects.toThrow("放款日期晚于已核对余额基准日");

    // Pre-asOfDate included_in_opening succeeds even with null balanceYuan and writes zero registrations
    const settled = await debitFundAccountForLoanDisbursement(tx as never, {
      claimId: "loan-hist-1",
      claimCode: "JK-20261105-001",
      projectId: "project-a",
      expectedChannel: "public_cash",
      amountCents: 200000n,
      paidAt: new Date("2026-11-05T00:00:00Z"),
      actorUserId: "comp-director",
      actorRoles: ["comprehensive_director"],
      funding: {
        scopeKey: "public_cash",
        expectedRegistrationId: "reg-1",
        openingTreatment: "included_in_opening",
        openingReason: "12月7日前公共现金已放款",
        openingEvidence: "现金收条第08号",
        sourceAllocations: []
      }
    });
    expect(settled).toEqual({
      fundingChannel: "public_cash",
      accountId: "acc-1",
      companyEntityId: null,
      accountName: "公共现金",
      registrationId: null,
      previousRegistrationId: "reg-1",
      openingTreatment: "included_in_opening",
      openingReason: "12月7日前公共现金已放款",
      openingEvidence: "现金收条第08号",
      authority: {
        mode: "public_cash_custodian",
        directorProxyReason: null
      }
    });
    expect(tx.fundAccountBalanceRegistration.create).not.toHaveBeenCalled();
    expect(tx.fundAccountSourceBatch.createMany).not.toHaveBeenCalled();

    // Same-day paidAt === asOfDate allows not_included when balance is known
    const { tx: companyTx } = makeAccountTx({ kind: "company", asOfDate: "2026-12-07", balanceYuan: "5000.0000" });
    const sameDayDebit = await debitFundAccountForLoanDisbursement(companyTx as never, {
      claimId: "loan-same-day",
      claimCode: "JK-20261207-001",
      projectId: null,
      expectedChannel: "company",
      amountCents: 100000n,
      paidAt: new Date("2026-12-07T00:00:00Z"),
      actorUserId: "finance-1",
      actorRoles: ["finance_staff"],
      funding: {
        scopeKey: "company:company-1",
        expectedRegistrationId: "reg-1",
        openingTreatment: "not_included",
        sourceAllocations: [{ sourceBatchId: "batch-daily", amountCents: "100000" }]
      }
    });
    expect(sameDayDebit.openingTreatment).toBe("not_included");
    expect(sameDayDebit.registrationId).toBeTruthy();
  });

  it("enforces finance_director proxy reason on company loans and strictly blocks finance roles on public_cash loans", async () => {
    const { tx: companyTx1 } = makeAccountTx({ kind: "company", asOfDate: "2026-12-01", balanceYuan: "5000.0000" });
    await expect(
      debitFundAccountForLoanDisbursement(companyTx1 as never, {
        claimId: "loan-fd-missing",
        claimCode: "JK-20261207-002",
        projectId: null,
        expectedChannel: "company",
        amountCents: 100000n,
        paidAt: new Date("2026-12-07T00:00:00Z"),
        actorUserId: "director-1",
        actorRoles: ["finance_director"],
        funding: {
          scopeKey: "company:company-1",
          expectedRegistrationId: "reg-1",
          sourceAllocations: [{ sourceBatchId: "batch-daily", amountCents: "100000" }]
        }
      })
    ).rejects.toThrow("财务主管代出纳办理对公实付必须填写代办原因（2-500字）");

    const { tx: companyTx2 } = makeAccountTx({ kind: "company", asOfDate: "2026-12-01", balanceYuan: "5000.0000" });
    const proxyResult = await debitFundAccountForLoanDisbursement(companyTx2 as never, {
      claimId: "loan-fd-ok",
      claimCode: "JK-20261207-003",
      projectId: null,
      expectedChannel: "company",
      amountCents: 100000n,
      paidAt: new Date("2026-12-07T00:00:00Z"),
      actorUserId: "director-1",
      actorRoles: ["finance_director"],
      directorProxyReason: "出纳外出，财务主管代为放款",
      funding: {
        scopeKey: "company:company-1",
        expectedRegistrationId: "reg-1",
        sourceAllocations: [{ sourceBatchId: "batch-daily", amountCents: "100000" }]
      }
    });
    expect(proxyResult.authority).toEqual({
      mode: "director_proxy",
      directorProxyReason: "出纳外出，财务主管代为放款"
    });

    const { tx: cashTx } = makeAccountTx({ kind: "public_cash", custodianId: "director-1", asOfDate: "2026-12-01", balanceYuan: "5000.0000" });
    await expect(
      debitFundAccountForLoanDisbursement(cashTx as never, {
        claimId: "loan-cash-denied",
        claimCode: "JK-20261207-004",
        projectId: null,
        expectedChannel: "public_cash",
        amountCents: 100000n,
        paidAt: new Date("2026-12-07T00:00:00Z"),
        actorUserId: "director-1",
        actorRoles: ["finance_director"],
        directorProxyReason: "不应允许财务主管动公共现金",
        funding: {
          scopeKey: "public_cash",
          expectedRegistrationId: "reg-1",
          sourceAllocations: [{ sourceBatchId: "batch-daily", amountCents: "100000" }]
        }
      })
    ).rejects.toThrow(ForbiddenException);
  });
});
