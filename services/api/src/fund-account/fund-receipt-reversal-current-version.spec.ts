import { Prisma } from "@prisma/client";
import { FundAccountAdvanceService } from "./fund-account-advance.service";
import { FundAccountCashReturnService } from "./fund-account-cash-return.service";
import { NonOperatingIncomeService } from "./non-operating-income.service";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";

const d = (v: string) => new Prisma.Decimal(v);

describe("Wave 4A Item 1: Fund registration detail exposes currentAccountRegistrationId & reverse works after subsequent account activity", () => {
  const actorId = "user-fd-1";
  const accountId = "acc-company-1";
  const publicCashId = "acc-public-cash";
  const now = new Date("2026-12-20T08:00:00.000Z");

  function mockRoles(service: unknown, roles = ["finance_director"]) {
    jest
      .spyOn(
        (service as { roles: { resolveActiveRoleScopesInTransaction: unknown } }).roles,
        "resolveActiveRoleScopesInTransaction" as never
      )
      .mockResolvedValue(roles as never);
  }

  it("FundAccountAdvanceService.detail returns currentAccountRegistrationId (latest reg) distinct from origin registrationId", async () => {
    const receiptRow = {
      id: "adv-1",
      code: "DZJK-20261220-001",
      status: "confirmed",
      openingTreatment: "post_opening_add",
      anchorAsOfDate: "2026-12-10",
      revision: 1,
      accountId,
      registrationId: "reg-origin-v2",
      sourceBatchId: "batch-origin",
      companyOwned: false,
      contributorKind: "person",
      contributorKey: "person:张三",
      contributorId: "contrib-1",
      contributorNameSnapshot: "张三",
      projectId: null,
      project: null,
      amountYuan: d("10000.0000"),
      historicalRepaymentStatus: "unrepaid",
      historicalRepaidYuan: d("0.0000"),
      receivedOn: "2026-12-15",
      evidenceReference: "回单001",
      evidenceFile: null,
      note: null,
      createdByUserId: actorId,
      createdBy: { name: "财务主管" },
      createdAt: now,
      confirmedAt: now,
      confirmedBy: { name: "财务主管" },
      reviewNote: null,
      returnedAt: null,
      returnedBy: null,
      returnReason: null,
      cancelledAt: null,
      cancelledBy: null,
      cancelReason: null,
      reversedAt: null,
      reversedBy: null,
      reversalReason: null,
      registration: { id: "reg-origin-v2", version: 2 },
      account: {
        id: accountId,
        scopeKey: "company:c1",
        kind: "company",
        companyEntityId: "c1",
        company: { name: "建工一公司" }
      }
    };

    const tx = {
      registeredFundAdvanceReceipt: {
        findUnique: jest.fn().mockResolvedValue(receiptRow)
      },
      registeredFundAccount: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: accountId,
            kind: "company",
            publicCashCustody: null,
            registrations: [
              {
                id: "reg-latest-v5",
                version: 5,
                status: "confirmed",
                asOfDate: "2026-12-10",
                balanceYuan: d("35000.0000"),
                coveredExecutionIds: [],
                sources: [
                  {
                    id: "batch-descendant-v5",
                    lineNo: 1,
                    previousSourceBatchId: "batch-origin",
                    sourceStatus: "known",
                    sourceName: "张三",
                    projectStatus: "company_daily",
                    projectId: null,
                    amountYuan: d("10000.0000")
                  }
                ]
              }
            ]
          }
        ])
      },
      fundAccountBalanceRegistration: {
        count: jest.fn().mockResolvedValue(0),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([
          { id: "reg-origin-v2" },
          { id: "reg-latest-v5" }
        ])
      },
      fundAccountSourceBatch: {
        findMany: jest.fn().mockResolvedValue([
          { id: "batch-origin", previousSourceBatchId: null },
          { id: "batch-descendant-v5", previousSourceBatchId: "batch-origin" }
        ])
      },
      registeredPrincipalReturnApplication: {
        findMany: jest.fn().mockResolvedValue([])
      },
      registeredFundTransfer: {
        findMany: jest.fn().mockResolvedValue([])
      },
      registeredPaymentFunding: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([])
      },
      registeredFundTransferLine: {
        findMany: jest.fn().mockResolvedValue([])
      },
      registeredFundPaymentAllocation: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };

    const prisma = {
      $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(tx))
    };
    const service = new FundAccountAdvanceService(
      prisma as never,
      {} as AuditService,
      {} as AuthService
    );
    mockRoles(service);

    const detail = await service.detail(actorId, "adv-1");
    expect(detail.registrationId).toBe("reg-origin-v2");
    expect(detail.currentAccountRegistrationId).toBe("reg-latest-v5");
    expect(detail.reversible).toBe(true);
  });

  it("FundAccountCashReturnService.detail returns currentAccountRegistrationId (latest reg) distinct from origin registrationId", async () => {
    const row = {
      id: "cr-1",
      code: "XJHL-20261220-001",
      status: "confirmed",
      openingTreatment: "post_opening_add",
      anchorAsOfDate: "2026-12-10",
      revision: 1,
      accountId: publicCashId,
      registrationId: "reg-pc-origin-v2",
      sourceBatchId: "pc-batch-origin",
      attributionScope: "project",
      projectId: "proj-1",
      project: { id: "proj-1", code: "P01", name: "测试项目" },
      sourceKind: "other",
      contractId: null,
      affiliateContractFactId: null,
      contractCodeSnapshot: null,
      contractNameSnapshot: null,
      linkedCompanyEntityId: null,
      linkedCompanyNameSnapshot: null,
      counterpartyName: "退回单位",
      grossReturnedAmountCents: 500000n,
      handlingFeeAmountCents: 0n,
      netCashReceivedCents: 500000n,
      receivedOn: "2026-12-15",
      reduceOriginalCost: false,
      evidenceReference: "现金回流凭据",
      evidenceFile: null,
      note: null,
      createdByUserId: actorId,
      createdBy: { name: "综合部主管" },
      createdAt: now,
      confirmedAt: now,
      confirmedBy: { name: "综合部主管" },
      reviewNote: null,
      returnedAt: null,
      returnedBy: null,
      returnReason: null,
      cancelledAt: null,
      cancelledBy: null,
      cancelReason: null,
      reversedAt: null,
      reversedBy: null,
      reversalReason: null,
      registration: { id: "reg-pc-origin-v2", version: 2 }
    };

    const tx = {
      projectCashReturnRegistration: {
        findUnique: jest.fn().mockResolvedValue(row)
      },
      registeredFundAccount: {
        findUnique: jest.fn().mockResolvedValue({
          id: publicCashId,
          scopeKey: "public_cash",
          kind: "public_cash",
          publicCashCustody: { currentCustodianId: actorId },
          registrations: [
            {
              id: "reg-pc-latest-v7",
              version: 7,
              status: "confirmed",
              asOfDate: "2026-12-10",
              balanceYuan: d("20000.0000"),
              coveredExecutionIds: [],
              sources: [
                {
                  id: "pc-batch-v7",
                  lineNo: 1,
                  previousSourceBatchId: "pc-batch-origin",
                  sourceStatus: "known",
                  sourceName: "现金回流",
                  projectStatus: "project",
                  projectId: "proj-1",
                  amountYuan: d("5000.0000")
                }
              ]
            }
          ]
        })
      },
      fundAccountBalanceRegistration: {
        count: jest.fn().mockResolvedValue(0),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([
          { id: "reg-pc-origin-v2" },
          { id: "reg-pc-latest-v7" }
        ])
      },
      fundAccountSourceBatch: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pc-batch-origin", previousSourceBatchId: null },
          { id: "pc-batch-v7", previousSourceBatchId: "pc-batch-origin" }
        ])
      },
      registeredFundTransfer: { findMany: jest.fn().mockResolvedValue([]) },
      registeredPaymentFunding: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundTransferLine: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundPaymentAllocation: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const prisma = {
      $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(tx))
    };
    const service = new FundAccountCashReturnService(
      prisma as never,
      {} as AuditService,
      {} as AuthService
    );
    mockRoles(service, ["comprehensive_director"]);

    const detail = await service.detail(actorId, "cr-1");
    expect(detail.registrationId).toBe("reg-pc-origin-v2");
    expect(detail.currentAccountRegistrationId).toBe("reg-pc-latest-v7");
    expect(detail.reversible).toBe(true);
  });

  it("NonOperatingIncomeService.detail returns currentAccountRegistrationId (latest reg) distinct from origin registrationId", async () => {
    const row = {
      id: "noi-1",
      code: "YYW-20261220-001",
      status: "confirmed",
      openingTreatment: "post_opening_add",
      anchorAsOfDate: "2026-12-10",
      revision: 1,
      accountId,
      scopeKey: "company:c1",
      accountKind: "company",
      accountNameSnapshot: "建工一公司",
      companyEntityId: "c1",
      projectId: null,
      projectNameSnapshot: null,
      project: null,
      incomeCategory: "scrap_sale",
      payerName: "废钢回收厂",
      amountCents: 300000n,
      receivedOn: "2026-12-16",
      evidenceReference: "收款回单002",
      evidenceFile: null,
      note: null,
      registrationId: "reg-noi-origin-v3",
      sourceBatchId: "noi-batch-origin",
      createdByUserId: actorId,
      createdBy: { name: "财务主管" },
      createdAt: now,
      confirmedAt: now,
      confirmedBy: { name: "财务主管" },
      reviewNote: null,
      returnedAt: null,
      returnedBy: null,
      returnReason: null,
      cancelledAt: null,
      cancelledBy: null,
      cancelReason: null,
      reversedAt: null,
      reversedBy: null,
      reversalReason: null,
      registration: { id: "reg-noi-origin-v3", version: 3 }
    };

    const tx = {
      nonOperatingIncomeRegistration: {
        findUnique: jest.fn().mockResolvedValue(row)
      },
      registeredFundAccount: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: accountId,
            kind: "company",
            publicCashCustody: null,
            registrations: [
              {
                id: "reg-noi-latest-v9",
                version: 9,
                status: "confirmed",
                asOfDate: "2026-12-10",
                balanceYuan: d("50000.0000"),
                coveredExecutionIds: [],
                sources: [
                  {
                    id: "noi-batch-v9",
                    lineNo: 1,
                    previousSourceBatchId: "noi-batch-origin",
                    sourceStatus: "known",
                    sourceName: "废钢回收厂",
                    projectStatus: "company_daily",
                    projectId: null,
                    amountYuan: d("3000.0000")
                  }
                ]
              }
            ]
          }
        ])
      },
      fundAccountBalanceRegistration: {
        count: jest.fn().mockResolvedValue(0),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([
          { id: "reg-noi-origin-v3" },
          { id: "reg-noi-latest-v9" }
        ])
      },
      fundAccountSourceBatch: {
        findMany: jest.fn().mockResolvedValue([
          { id: "noi-batch-origin", previousSourceBatchId: null },
          { id: "noi-batch-v9", previousSourceBatchId: "noi-batch-origin" }
        ])
      },
      registeredFundTransfer: { findMany: jest.fn().mockResolvedValue([]) },
      registeredPaymentFunding: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundTransferLine: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundPaymentAllocation: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const prisma = {
      $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(tx))
    };
    const service = new NonOperatingIncomeService(
      prisma as never,
      {} as AuditService,
      {} as AuthService
    );
    mockRoles(service);

    const detail = await service.detail(actorId, "noi-1");
    expect(detail.registrationId).toBe("reg-noi-origin-v3");
    expect(detail.currentAccountRegistrationId).toBe("reg-noi-latest-v9");
    expect(detail.reversible).toBe(true);
  });
});
