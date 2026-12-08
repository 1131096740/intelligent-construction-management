import { ConflictException } from "@nestjs/common";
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

import { availableRegisteredBalance } from "../payment/registered-payment-funding";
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
  const current = {
    id: "reg-1",
    accountId: account.id,
    version: 1,
    status: "confirmed",
    balanceYuan: new Prisma.Decimal("5000.0000"),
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

  it("still blocks same-company debit from another project's earmarked source", async () => {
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

    await expect(
      appendRegisteredOperationalPayment(tx as never, {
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
          sourceAllocations: [{ sourceBatchId: "batch-other-proj", amountCents: "100000" }]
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
