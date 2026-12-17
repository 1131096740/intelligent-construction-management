import { ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { appendRegisteredOperationalPayment } from "./registered-operational-payment";

jest.mock("../payment/registered-payment-funding", () => ({
  assertRegisteredPaymentActor: jest.fn().mockResolvedValue(["finance_staff"]),
  availableRegisteredBalance: jest.fn(),
  RegisteredBalanceDecimal: Prisma.Decimal
}));

jest.mock("./registered-company-owned-fund-source", () => ({
  readRegisteredCompanyOwnedSources: jest.fn().mockResolvedValue(new Map())
}));

import {
  assertRegisteredPaymentActor,
  availableRegisteredBalance
} from "../payment/registered-payment-funding";
import { readRegisteredCompanyOwnedSources } from "./registered-company-owned-fund-source";

function buildTx(params: {
  companyId: string;
  companyName: string;
  sources: Array<{
    id: string;
    lineNo: number;
    amountYuan: string;
    sourceStatus: "pending" | "known";
    sourceName: string | null;
    projectStatus: "pending" | "project" | "company_daily";
    projectId: string | null;
  }>;
}) {
  const account = {
    id: "acc-1",
    scopeKey: `company:${params.companyId}`,
    kind: "company",
    companyEntityId: params.companyId,
    writeRevision: 1,
    company: {
      id: params.companyId,
      name: params.companyName,
      isActive: true,
      unifiedSocialCreditCode: "91530100MA6K000001"
    }
  };
  const totalBalance = params.sources.reduce(
    (sum, source) => sum.plus(new Prisma.Decimal(source.amountYuan)),
    new Prisma.Decimal(0)
  );
  const current = {
    id: "reg-1",
    accountId: account.id,
    version: 1,
    status: "confirmed",
    balanceYuan: totalBalance,
    coveredExecutionIds: [],
    asOfDate: "2026-12-07",
    sources: params.sources.map(source => ({
      ...source,
      amountYuan: new Prisma.Decimal(source.amountYuan)
    }))
  };
  jest.mocked(availableRegisteredBalance).mockResolvedValue({
    ...current,
    pendingAllocations: [],
    heldTransferAllocations: [],
    sources: current.sources
  } as never);

  const createdRegistrations: unknown[] = [];
  const createdOperationalPayments: unknown[] = [];
  const tx = {
    registeredFundAccount: {
      findUnique: jest.fn().mockResolvedValue(account),
      update: jest.fn().mockResolvedValue({ ...account, writeRevision: 2 })
    },
    fundAccountBalanceRegistration: {
      findFirst: jest.fn().mockResolvedValue(current),
      findFirstOrThrow: jest.fn().mockResolvedValue({ version: 1 }),
      create: jest.fn().mockImplementation(async ({ data }) => {
        createdRegistrations.push(data);
        return { id: "reg-2", ...data };
      })
    },
    fundAccountSourceBatch: {
      createMany: jest.fn().mockResolvedValue({ count: params.sources.length })
    },
    registeredOperationalPayment: {
      create: jest.fn().mockImplementation(async ({ data }) => {
        createdOperationalPayments.push(data);
        return {
          id: data.id,
          actualPayerCompanyId: data.actualPayerCompanyId,
          originalDebtorCompanyId: data.originalDebtorCompanyId
        };
      })
    },
    $queryRaw: jest.fn().mockResolvedValue([{ id: account.id }]),
    $executeRaw: jest.fn().mockResolvedValue(0)
  };
  return { tx, createdRegistrations, createdOperationalPayments };
}

describe("appendRegisteredOperationalPayment same-company basic pool rules", () => {
  beforeEach(() => {
    jest.mocked(readRegisteredCompanyOwnedSources).mockResolvedValue(new Map());
  });

  it("allows same-company payment from pending (basic-account commingled) source", async () => {
    const { tx } = buildTx({
      companyId: "co-shushun",
      companyName: "云南署舜建筑有限公司",
      sources: [
        {
          id: "batch-pending",
          lineNo: 1,
          amountYuan: "4132.7800",
          sourceStatus: "pending",
          sourceName: null,
          projectStatus: "pending",
          projectId: null
        }
      ]
    });

    const res = await appendRegisteredOperationalPayment(tx as never, {
      sourceType: "expense_claim_payment_execution",
      executionId: "exec-1",
      actorUserId: "finance-1",
      projectId: "proj-caohai-1",
      originalDebtorCompanyId: "co-shushun",
      amountCents: 378400n,
      paidAt: new Date("2026-12-08T04:00:00.000Z"),
      funding: {
        scopeKey: "company:co-shushun",
        expectedRegistrationId: "reg-1",
        sourceAllocations: [{ sourceBatchId: "batch-pending", amountCents: "378400" }]
      }
    });

    expect(res).toEqual({
      actualPayerCompanyId: "co-shushun",
      relationshipEntryId: null
    });
    expect(tx.fundAccountSourceBatch.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          previousSourceBatchId: "batch-pending",
          sourceStatus: "pending",
          projectStatus: "pending",
          amountYuan: new Prisma.Decimal("348.7800")
        })
      ]
    });
  });

  it("allows same-company payment from company_daily source", async () => {
    const { tx } = buildTx({
      companyId: "co-shushun",
      companyName: "云南署舜建筑有限公司",
      sources: [
        {
          id: "batch-daily",
          lineNo: 1,
          amountYuan: "2500.0000",
          sourceStatus: "known",
          sourceName: "公司自有资金",
          projectStatus: "company_daily",
          projectId: null
        }
      ]
    });

    const res = await appendRegisteredOperationalPayment(tx as never, {
      sourceType: "expense_claim_payment_execution",
      executionId: "exec-2",
      actorUserId: "finance-1",
      projectId: "proj-caohai-2",
      originalDebtorCompanyId: "co-shushun",
      amountCents: 200000n,
      paidAt: new Date("2026-12-08T04:00:00.000Z"),
      funding: {
        scopeKey: "company:co-shushun",
        expectedRegistrationId: "reg-1",
        sourceAllocations: [{ sourceBatchId: "batch-daily", amountCents: "200000" }]
      }
    });

    expect(res).toEqual({
      actualPayerCompanyId: "co-shushun",
      relationshipEntryId: null
    });
  });

  it("Phase 2: allows same-company intra-account cross-project debit and auto-allocation while still blocking cross-company cross-project debit", async () => {
    const { tx } = buildTx({
      companyId: "co-shushun",
      companyName: "云南署舜建筑有限公司",
      sources: [
        {
          id: "batch-other-proj",
          lineNo: 1,
          amountYuan: "4000.0000",
          sourceStatus: "known",
          sourceName: "二标段专款",
          projectStatus: "project",
          projectId: "proj-caohai-2"
        }
      ]
    });

    const settled: string[][] = [];
    const sameCoAuto = await appendRegisteredOperationalPayment(tx as never, {
      sourceType: "expense_claim_payment_execution",
      executionId: "exec-3",
      actorUserId: "finance-1",
      projectId: "proj-caohai-1",
      originalDebtorCompanyId: "co-shushun",
      amountCents: 100000n,
      paidAt: new Date("2026-12-08T04:00:00.000Z"),
      funding: {
        scopeKey: "company:co-shushun",
        expectedRegistrationId: "reg-1",
        autoAllocateSources: true
      },
      onSettled: (meta) => {
        settled.push(meta.allocatedSourceBatchIds);
      }
    });
    expect(sameCoAuto).toEqual({
      actualPayerCompanyId: "co-shushun",
      relationshipEntryId: null
    });
    expect(settled).toEqual([["batch-other-proj"]]);

    // Cross-company proxy MUST still block another project's earmarked source
    const { tx: proxyTx } = buildTx({
      companyId: "co-xiongcheng",
      companyName: "云南雄程商贸有限公司",
      sources: [
        {
          id: "batch-other-proj-xiong",
          lineNo: 1,
          amountYuan: "4000.0000",
          sourceStatus: "known",
          sourceName: "二标段专款",
          projectStatus: "project",
          projectId: "proj-caohai-2"
        }
      ]
    });
    await expect(
      appendRegisteredOperationalPayment(proxyTx as never, {
        sourceType: "expense_claim_payment_execution",
        executionId: "exec-3-proxy-blocked",
        actorUserId: "finance-1",
        projectId: "proj-caohai-1",
        originalDebtorCompanyId: "co-shushun",
        amountCents: 100000n,
        paidAt: new Date("2026-12-08T04:00:00.000Z"),
        funding: {
          scopeKey: "company:co-xiongcheng",
          expectedRegistrationId: "reg-1",
          autoAllocateSources: true
        }
      })
    ).rejects.toThrow(ConflictException);
  });

  it("still blocks cross-company proxy payment from unproven pending/company_daily source", async () => {
    const { tx } = buildTx({
      companyId: "co-xiongcheng",
      companyName: "云南雄程商贸有限公司",
      sources: [
        {
          id: "batch-pending",
          lineNo: 1,
          amountYuan: "4000.0000",
          sourceStatus: "pending",
          sourceName: null,
          projectStatus: "pending",
          projectId: null
        }
      ]
    });

    await expect(
      appendRegisteredOperationalPayment(tx as never, {
        sourceType: "expense_claim_payment_execution",
        executionId: "exec-4",
        actorUserId: "finance-1",
        projectId: "proj-caohai-1",
        originalDebtorCompanyId: "co-shushun",
        amountCents: 100000n,
        paidAt: new Date("2026-12-08T04:00:00.000Z"),
        funding: {
          scopeKey: "company:co-xiongcheng",
          expectedRegistrationId: "reg-1",
          sourceAllocations: [{ sourceBatchId: "batch-pending", amountCents: "100000" }]
        }
      })
    ).rejects.toThrow(ConflictException);
  });
});

describe("appendRegisteredOperationalPayment public cash & project-borne batch 1 rules", () => {
  beforeEach(() => {
    jest.mocked(readRegisteredCompanyOwnedSources).mockResolvedValue(new Map());
    jest.mocked(assertRegisteredPaymentActor).mockResolvedValue(["finance_staff"] as never);
  });

  function buildPublicCashTx(params: {
    custodianId: string;
    sources: Array<{
      id: string;
      lineNo: number;
      amountYuan: string;
      sourceStatus: "pending" | "known";
      sourceName: string | null;
      projectStatus: "pending" | "project" | "company_daily";
      projectId: string | null;
    }>;
  }) {
    const account = {
      id: "acc-public-cash",
      scopeKey: "public_cash",
      kind: "public_cash",
      companyEntityId: null,
      writeRevision: 3,
      company: null,
      publicCashCustody: { currentCustodianId: params.custodianId }
    };
    const current = {
      id: "reg-cash-1",
      accountId: account.id,
      version: 1,
      status: "confirmed",
      balanceYuan: new Prisma.Decimal("10000.0000"),
      coveredExecutionIds: [],
      asOfDate: "2026-12-07",
      sources: params.sources.map(source => ({
        ...source,
        amountYuan: new Prisma.Decimal(source.amountYuan)
      }))
    };
    jest.mocked(availableRegisteredBalance).mockResolvedValue({
      ...current,
      pendingAllocations: [],
      heldTransferAllocations: [],
      sources: current.sources
    } as never);

    const createdOperationalPayments: unknown[] = [];
    const tx = {
      registeredFundAccount: {
        findUnique: jest.fn().mockResolvedValue(account),
        update: jest.fn().mockResolvedValue({ ...account, writeRevision: 4 })
      },
      publicCashCustody: {
        findUnique: jest.fn().mockResolvedValue({ currentCustodianId: params.custodianId })
      },
      fundAccountBalanceRegistration: {
        findFirst: jest.fn().mockResolvedValue(current),
        findFirstOrThrow: jest.fn().mockResolvedValue({ version: 1 }),
        create: jest.fn().mockImplementation(async ({ data }) => ({ id: "reg-cash-2", ...data }))
      },
      fundAccountSourceBatch: {
        createMany: jest.fn().mockResolvedValue({ count: params.sources.length })
      },
      registeredOperationalPayment: {
        create: jest.fn().mockImplementation(async ({ data }) => {
          createdOperationalPayments.push(data);
          return {
            id: data.id,
            actualPayerCompanyId: data.actualPayerCompanyId,
            originalDebtorCompanyId: data.originalDebtorCompanyId
          };
        })
      },
      $queryRaw: jest.fn().mockResolvedValue([{ id: account.id }]),
      $executeRaw: jest.fn().mockResolvedValue(0)
    };
    return { tx, createdOperationalPayments };
  }

  it("allows spot_procurement_payment_execution payment from public_cash by active custodian", async () => {
    jest.mocked(assertRegisteredPaymentActor).mockResolvedValue(["comprehensive_director"] as never);
    const { tx, createdOperationalPayments } = buildPublicCashTx({
      custodianId: "director-yang",
      sources: [
        {
          id: "cash-batch-proj",
          lineNo: 1,
          amountYuan: "8000.0000",
          sourceStatus: "known",
          sourceName: "项目现金垫资",
          projectStatus: "project",
          projectId: "proj-caohai-1"
        }
      ]
    });

    const res = await appendRegisteredOperationalPayment(tx as never, {
      sourceType: "spot_procurement_payment_execution",
      executionId: "spot-exec-1",
      actorUserId: "director-yang",
      projectId: "proj-caohai-1",
      originalDebtorCompanyId: null,
      amountCents: 150000n,
      paidAt: new Date("2026-12-08T04:00:00.000Z"),
      funding: {
        scopeKey: "public_cash",
        expectedRegistrationId: "reg-cash-1",
        sourceAllocations: [{ sourceBatchId: "cash-batch-proj", amountCents: "150000" }]
      }
    });

    expect(res).toEqual({
      actualPayerCompanyId: null,
      actualPayerKind: "public_cash",
      relationshipEntryId: null
    });
    expect(createdOperationalPayments[0]).toEqual(
      expect.objectContaining({
        spotExecutionId: "spot-exec-1",
        projectId: "proj-caohai-1",
        originalDebtorCompanyId: null,
        actualPayerCompanyId: null
      })
    );
    expect(createdOperationalPayments[0]).not.toHaveProperty("expenseExecutionId");
  });

  it("blocks spot_procurement_payment_execution public_cash payment for non-custodian", async () => {
    jest.mocked(assertRegisteredPaymentActor).mockResolvedValue(["finance_staff"] as never);
    const { tx } = buildPublicCashTx({
      custodianId: "director-yang",
      sources: [
        {
          id: "cash-batch-proj",
          lineNo: 1,
          amountYuan: "8000.0000",
          sourceStatus: "known",
          sourceName: "项目现金垫资",
          projectStatus: "project",
          projectId: "proj-caohai-1"
        }
      ]
    });

    await expect(
      appendRegisteredOperationalPayment(tx as never, {
        sourceType: "spot_procurement_payment_execution",
        executionId: "spot-exec-2",
        actorUserId: "finance-1",
        projectId: "proj-caohai-1",
        originalDebtorCompanyId: null,
        amountCents: 150000n,
        paidAt: new Date("2026-12-08T04:00:00.000Z"),
        funding: {
          scopeKey: "public_cash",
          expectedRegistrationId: "reg-cash-1",
          sourceAllocations: [{ sourceBatchId: "cash-batch-proj", amountCents: "150000" }]
        }
      })
    ).rejects.toThrow(ForbiddenException);
  });

  it("allows project-borne expense (null originalDebtorCompanyId) to debit company basic pool without proxy debt", async () => {
    const { tx, createdOperationalPayments } = buildTx({
      companyId: "co-xiongcheng",
      companyName: "云南雄程商贸有限公司",
      sources: [
        {
          id: "batch-pending",
          lineNo: 1,
          amountYuan: "6000.0000",
          sourceStatus: "pending",
          sourceName: null,
          projectStatus: "pending",
          projectId: null
        }
      ]
    });

    const res = await appendRegisteredOperationalPayment(tx as never, {
      sourceType: "expense_claim_payment_execution",
      executionId: "exec-project-borne-1",
      actorUserId: "finance-1",
      projectId: "proj-caohai-1",
      originalDebtorCompanyId: null,
      amountCents: 548100n,
      paidAt: new Date("2026-12-08T04:00:00.000Z"),
      funding: {
        scopeKey: "company:co-xiongcheng",
        expectedRegistrationId: "reg-1",
        sourceAllocations: [{ sourceBatchId: "batch-pending", amountCents: "548100" }]
      }
    });

    expect(res).toEqual({
      actualPayerCompanyId: "co-xiongcheng",
      relationshipEntryId: null
    });
    expect(createdOperationalPayments[0]).toEqual(
      expect.objectContaining({
        originalDebtorCompanyId: null,
        actualPayerCompanyId: "co-xiongcheng",
        projectId: "proj-caohai-1"
      })
    );
  });

  it("Phase 2: allows non-project daily expense (projectId = null) in public_cash unified pool to auto-allocate from project-earmarked batch", async () => {
    jest.mocked(assertRegisteredPaymentActor).mockResolvedValue(["comprehensive_director"] as never);
    const { tx } = buildPublicCashTx({
      custodianId: "director-yang",
      sources: [
        {
          id: "cash-batch-proj-only",
          lineNo: 1,
          amountYuan: "5000.0000",
          sourceStatus: "known",
          sourceName: "一标段专款现金",
          projectStatus: "project",
          projectId: "proj-caohai-1"
        }
      ]
    });

    const settled: string[][] = [];
    const res = await appendRegisteredOperationalPayment(tx as never, {
      sourceType: "expense_claim_payment_execution",
      executionId: "exec-daily-1",
      actorUserId: "director-yang",
      projectId: null,
      originalDebtorCompanyId: null,
      amountCents: 50000n,
      paidAt: new Date("2026-12-08T04:00:00.000Z"),
      funding: {
        scopeKey: "public_cash",
        expectedRegistrationId: "reg-cash-1"
      },
      onSettled: (meta) => {
        settled.push(meta.allocatedSourceBatchIds);
      }
    });
    expect(res).toEqual({
      actualPayerKind: "public_cash",
      actualPayerCompanyId: null,
      relationshipEntryId: null
    });
    expect(settled).toEqual([["cash-batch-proj-only"]]);
  });

  it("allows public_cash project and non-project operational payments from company_daily and unified pool", async () => {
    jest.mocked(assertRegisteredPaymentActor).mockResolvedValue(["comprehensive_director"] as never);
    const { tx: projTx } = buildPublicCashTx({
      custodianId: "director-yang",
      sources: [
        {
          id: "cash-batch-daily",
          lineNo: 1,
          amountYuan: "10738.2600",
          sourceStatus: "known",
          sourceName: "杨颖个卡",
          projectStatus: "company_daily",
          projectId: null
        },
        {
          id: "cash-batch-other-proj",
          lineNo: 2,
          amountYuan: "3000.0000",
          sourceStatus: "known",
          sourceName: "二标段专款现金",
          projectStatus: "project",
          projectId: "proj-caohai-2"
        }
      ]
    });

    const projectRes = await appendRegisteredOperationalPayment(projTx as never, {
      sourceType: "expense_claim_payment_execution",
      executionId: "exec-cash-daily-proj",
      actorUserId: "director-yang",
      projectId: "proj-caohai-1",
      originalDebtorCompanyId: null,
      amountCents: 548100n,
      paidAt: new Date("2026-12-09T04:00:00.000Z"),
      funding: {
        scopeKey: "public_cash",
        expectedRegistrationId: "reg-cash-1",
        sourceAllocations: [{ sourceBatchId: "cash-batch-daily", amountCents: "548100" }]
      }
    });
    expect(projectRes).toEqual({
      actualPayerKind: "public_cash",
      actualPayerCompanyId: null,
      relationshipEntryId: null
    });

    const { tx: nonProjTx } = buildPublicCashTx({
      custodianId: "director-yang",
      sources: [
        {
          id: "cash-batch-daily",
          lineNo: 1,
          amountYuan: "10738.2600",
          sourceStatus: "known",
          sourceName: "杨颖个卡",
          projectStatus: "company_daily",
          projectId: null
        }
      ]
    });

    const dailyRes = await appendRegisteredOperationalPayment(nonProjTx as never, {
      sourceType: "expense_claim_payment_execution",
      executionId: "exec-cash-daily-nonproj",
      actorUserId: "director-yang",
      projectId: null,
      originalDebtorCompanyId: null,
      amountCents: 50000n,
      paidAt: new Date("2026-12-09T04:00:00.000Z"),
      funding: {
        scopeKey: "public_cash",
        expectedRegistrationId: "reg-cash-1",
        sourceAllocations: [{ sourceBatchId: "cash-batch-daily", amountCents: "50000" }]
      }
    });
    expect(dailyRes).toEqual({
      actualPayerKind: "public_cash",
      actualPayerCompanyId: null,
      relationshipEntryId: null
    });

    const { tx: spotTx } = buildPublicCashTx({
      custodianId: "director-yang",
      sources: [
        {
          id: "cash-batch-daily",
          lineNo: 1,
          amountYuan: "10738.2600",
          sourceStatus: "known",
          sourceName: "杨颖个卡",
          projectStatus: "company_daily",
          projectId: null
        }
      ]
    });

    const spotRes = await appendRegisteredOperationalPayment(spotTx as never, {
      sourceType: "spot_procurement_payment_execution",
      executionId: "spot-cash-daily-1",
      actorUserId: "director-yang",
      projectId: "proj-caohai-1",
      originalDebtorCompanyId: null,
      amountCents: 120000n,
      paidAt: new Date("2026-12-09T04:00:00.000Z"),
      funding: {
        scopeKey: "public_cash",
        expectedRegistrationId: "reg-cash-1",
        sourceAllocations: [{ sourceBatchId: "cash-batch-daily", amountCents: "120000" }]
      }
    });
    expect(spotRes).toEqual({
      actualPayerKind: "public_cash",
      actualPayerCompanyId: null,
      relationshipEntryId: null
    });

    const { tx: crossProjCashTx } = buildPublicCashTx({
      custodianId: "director-yang",
      sources: [
        {
          id: "cash-batch-other-proj",
          lineNo: 2,
          amountYuan: "3000.0000",
          sourceStatus: "known",
          sourceName: "二标段专款现金",
          projectStatus: "project",
          projectId: "proj-caohai-2"
        }
      ]
    });
    const crossProjRes = await appendRegisteredOperationalPayment(crossProjCashTx as never, {
      sourceType: "expense_claim_payment_execution",
      executionId: "exec-cash-other-proj-allowed",
      actorUserId: "director-yang",
      projectId: "proj-caohai-1",
      originalDebtorCompanyId: null,
      amountCents: 50000n,
      paidAt: new Date("2026-12-09T04:00:00.000Z"),
      funding: {
        scopeKey: "public_cash",
        expectedRegistrationId: "reg-cash-1",
        sourceAllocations: [{ sourceBatchId: "cash-batch-other-proj", amountCents: "50000" }]
      }
    });
    expect(crossProjRes).toEqual({
      actualPayerKind: "public_cash",
      actualPayerCompanyId: null,
      relationshipEntryId: null
    });
  });
});
