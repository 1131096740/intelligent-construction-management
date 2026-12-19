import "reflect-metadata";
import { ForbiddenException } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { FUND_ACCOUNT_READ_ROLE_KEYS } from "@jiangkong/shared-domain";
import { PrismaService } from "../database/prisma.service";
import { AuthService } from "../auth/auth.service";
import { AuditService } from "../audit/audit.service";
import {
  POSITION_SCOPE_KEY,
  REQUIRED_POSITIONS_KEY
} from "../auth/decorators/require-positions.decorator";
import { FundAccountController } from "./fund-account.controller";
import { FundAccountService } from "./fund-account.service";

function createCountMock(values: Record<string, number>) {
  return {
    offlinePaidBackfillRecord: {
      count: jest.fn(({ where }: { where: { status: string; createdByUserId?: string } }) =>
        Promise.resolve(
          where.status === "pending_review"
            ? (values.offlinePending ?? 0)
            : (values.offlineReturned ?? 0)
        )
      )
    },
    projectCashReturnRegistration: {
      count: jest.fn(({ where }: { where: { status: string } }) =>
        Promise.resolve(
          where.status === "pending_review"
            ? (values.cashReturnPending ?? 0)
            : (values.cashReturnReturned ?? 0)
        )
      )
    },
    registeredFundAdvanceReceipt: {
      count: jest.fn(({ where }: { where: { status: string; companyOwned?: null } }) =>
        Promise.resolve(
          where.status === "pending_review"
            ? (values.advancePending ?? 0)
            : (values.advanceReturned ?? 0)
        )
      )
    },
    nonOperatingIncomeRegistration: {
      count: jest.fn(({ where }: { where: { status: string } }) =>
        Promise.resolve(
          where.status === "pending_review"
            ? (values.nonOpPending ?? 0)
            : (values.nonOpReturned ?? 0)
        )
      )
    },
    companyPoolReceipt: {
      count: jest.fn(({ where }: { where: { status: string } }) =>
        Promise.resolve(
          where.status === "pending_review"
            ? (values.poolPending ?? 0)
            : (values.poolReturned ?? 0)
        )
      )
    },
    contractLegacyDebtOffset: {
      count: jest.fn(() => Promise.resolve(values.legacyPending ?? 0))
    },
    principalRepaymentBackfillRecord: {
      count: jest.fn(({ where }: { where: { status: string } }) =>
        Promise.resolve(
          where.status === "pending_review"
            ? (values.principalPending ?? 0)
            : (values.principalReturned ?? 0)
        )
      )
    },
    bankFeeRegistration: {
      count: jest.fn(({ where }: { where: { status: string } }) =>
        Promise.resolve(
          where.status === "pending_review"
            ? (values.bankFeePending ?? 0)
            : (values.bankFeeReturned ?? 0)
        )
      )
    },
    user: {
      findUnique: jest.fn(() => Promise.resolve({ id: "actor-1", isActive: true }))
    },
    userPosition: {
      findMany: jest.fn(() => Promise.resolve([]))
    },
    position: {
      findMany: jest.fn(() => Promise.resolve([]))
    }
  };
}

describe("FundAccount tab-badges endpoint & service", () => {
  it("registers GET /fund-accounts/tab-badges before :scopeKey with FUND_ACCOUNT_READ_ROLE_KEYS", () => {
    const proto = FundAccountController.prototype;
    const keys = Object.getOwnPropertyNames(proto);
    const tabBadgesIdx = keys.indexOf("tabBadges");
    const readAccountIdx = keys.indexOf("readAccount");
    expect(tabBadgesIdx).toBeGreaterThan(-1);
    expect(readAccountIdx).toBeGreaterThan(-1);
    expect(tabBadgesIdx).toBeLessThan(readAccountIdx);
    expect(Reflect.getMetadata("path", proto.tabBadges)).toBe("tab-badges");
    expect(Reflect.getMetadata(REQUIRED_POSITIONS_KEY, proto.tabBadges)).toEqual(
      [...FUND_ACCOUNT_READ_ROLE_KEYS]
    );
    expect(Reflect.getMetadata(POSITION_SCOPE_KEY, proto.tabBadges)).toBe("global");
  });

  it("returns pending and actor-scoped returned counts in one read-only transaction for operating roles", async () => {
    const tx = createCountMock({
      offlinePending: 2,
      offlineReturned: 1,
      cashReturnPending: 3,
      cashReturnReturned: 0,
      advancePending: 1,
      advanceReturned: 2,
      nonOpPending: 4,
      nonOpReturned: 1,
      poolPending: 0,
      poolReturned: 0,
      legacyPending: 5,
      principalPending: 2,
      principalReturned: 3,
      bankFeePending: 1,
      bankFeeReturned: 1
    });
    const prisma = {
      $transaction: jest.fn((cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [FundAccountController],
      providers: [
        FundAccountService,
        { provide: PrismaService, useValue: prisma },
        { provide: AuthService, useValue: {} },
        { provide: AuditService, useValue: {} }
      ]
    }).compile();

    const service = moduleRef.get(FundAccountService);
    jest
      .spyOn(
        (service as unknown as {
          roles: { resolveActiveRoleScopesInTransaction: () => Promise<string[]> };
        }).roles,
        "resolveActiveRoleScopesInTransaction"
      )
      .mockResolvedValue(["finance_director"]);

    const badges = await service.getTabBadges("actor-fd");
    expect(badges).toEqual({
      offlineBackfills: { pending: 2, returned: 1 },
      cashReturns: { pending: 3, returned: 0 },
      advances: { pending: 1, returned: 2 },
      nonOpIncomes: { pending: 4, returned: 1 },
      companyPoolReceipts: { pending: 0, returned: 0 },
      legacyDebtOffsets: { pending: 5 },
      principalBackfills: { pending: 2, returned: 3 },
      bankFees: { pending: 1, returned: 1 }
    });

    expect(tx.registeredFundAdvanceReceipt.count).toHaveBeenCalledWith({
      where: {
        status: "returned",
        createdByUserId: "actor-fd",
        companyOwned: null
      }
    });
    expect(tx.offlinePaidBackfillRecord.count).toHaveBeenCalledWith({
      where: { status: "returned", createdByUserId: "actor-fd" }
    });
  });

  it("skips returned counts (returns 0) for read-only finance_accountant", async () => {
    const tx = createCountMock({
      offlinePending: 2,
      offlineReturned: 9,
      advancePending: 1,
      advanceReturned: 9,
      bankFeePending: 3,
      bankFeeReturned: 9
    });
    const prisma = {
      $transaction: jest.fn((cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
    };
    const service = new FundAccountService(
      prisma as never,
      {} as never,
      {} as never
    );
    jest
      .spyOn(
        (service as unknown as {
          roles: { resolveActiveRoleScopesInTransaction: () => Promise<string[]> };
        }).roles,
        "resolveActiveRoleScopesInTransaction"
      )
      .mockResolvedValue(["finance_accountant"]);

    const badges = await service.getTabBadges("actor-acc");
    expect(badges.offlineBackfills).toEqual({ pending: 2, returned: 0 });
    expect(badges.advances).toEqual({ pending: 1, returned: 0 });
    expect(badges.bankFees).toEqual({ pending: 3, returned: 0 });
    expect(tx.offlinePaidBackfillRecord.count).toHaveBeenCalledTimes(1);
    expect(tx.registeredFundAdvanceReceipt.count).toHaveBeenCalledTimes(1);
    expect(tx.bankFeeRegistration.count).toHaveBeenCalledTimes(1);
  });

  it("rejects unauthorized roles with ForbiddenException", async () => {
    const tx = createCountMock({});
    const prisma = {
      $transaction: jest.fn((cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
    };
    const service = new FundAccountService(
      prisma as never,
      {} as never,
      {} as never
    );
    jest
      .spyOn(
        (service as unknown as {
          roles: { resolveActiveRoleScopesInTransaction: () => Promise<string[]> };
        }).roles,
        "resolveActiveRoleScopesInTransaction"
      )
      .mockResolvedValue(["contract_staff"]);

    await expect(service.getTabBadges("actor-contract")).rejects.toBeInstanceOf(
      ForbiddenException
    );
    expect(tx.offlinePaidBackfillRecord.count).not.toHaveBeenCalled();
  });
});
