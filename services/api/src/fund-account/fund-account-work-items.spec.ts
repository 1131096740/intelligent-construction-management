import { Prisma } from "@prisma/client";
import type { PrismaService } from "../database/prisma.service";
import { workItemActionGroup } from "../me/work-item-action-group";
import { fundHistoricalReceiptWorkItems, fundReviewWorkItems } from "./fund-account-work-items";

it("lists correction duties using only fields in the base balance registration", async () => {
  const findMany = jest.fn().mockResolvedValue([]);
  const tx = { fundAccountBalanceRegistration: { findMany } };
  const prisma = {
    ...tx,
    $transaction: async (read: (connection: typeof tx) => Promise<unknown>) => read(tx)
  } as unknown as PrismaService;

  await expect(fundReviewWorkItems(prisma, "reviewer")).resolves.toEqual([]);
  expect(findMany).toHaveBeenCalledWith({
    where: { kind: "correction", status: "pending_review" },
    orderBy: { createdAt: "desc" },
    select: { id: true, approvalInstanceId: true, balanceYuan: true, createdByUserId: true, createdAt: true }
  });
});

describe("fundHistoricalReceiptWorkItems", () => {
  function buildMockPrisma(roles: string[], rows: {
    cashReturns?: unknown[];
    advances?: unknown[];
    nonOpIncomes?: unknown[];
    backfills?: unknown[];
    principalBackfills?: unknown[];
  }) {
    const now = new Date("2026-12-10T02:00:00.000Z");
    const tx = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "u-actor", isActive: true })
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue(
          roles.map((role) => ({ positionId: `pos-${role}` }))
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue(
          roles.map((role) => ({ id: `pos-${role}`, key: role }))
        )
      },
      projectCashReturnRegistration: {
        findMany: jest.fn().mockResolvedValue(rows.cashReturns ?? [])
      },
      registeredFundAdvanceReceipt: {
        findMany: jest.fn().mockResolvedValue(rows.advances ?? [])
      },
      nonOperatingIncomeRegistration: {
        findMany: jest.fn().mockResolvedValue(rows.nonOpIncomes ?? [])
      },
      offlinePaidBackfillRecord: {
        findMany: jest.fn().mockResolvedValue(rows.backfills ?? [])
      },
      principalRepaymentBackfillRecord: {
        findMany: jest.fn().mockResolvedValue(rows.principalBackfills ?? [])
      }
    };
    const prisma = {
      ...tx,
      $transaction: async (read: (connection: typeof tx) => Promise<unknown>) => read(tx)
    } as unknown as PrismaService;
    return { prisma, tx, now };
  }

  it("routes pending_review records for finance_director into review group across all 4 types", async () => {
    const now = new Date("2026-12-10T02:00:00.000Z");
    const { prisma, tx } = buildMockPrisma(["finance_director"], {
      cashReturns: [
        {
          id: "cr-1",
          code: "HL-20261205-001",
          status: "pending_review",
          revision: 1,
          netCashReceivedCents: 150000n,
          receivedOn: "2026-12-05",
          createdByUserId: "u-cashier",
          createdAt: now,
          returnedAt: null,
          updatedAt: now,
          project: { id: "p-1", name: "示范项目" },
          createdBy: { name: "梁出纳" }
        }
      ],
      advances: [
        {
          id: "adv-1",
          code: "DZ-20261204-001",
          status: "pending_review",
          revision: 1,
          amountYuan: new Prisma.Decimal("50000.0000"),
          receivedOn: "2026-12-04",
          contributorNameSnapshot: "张三",
          createdByUserId: "u-cashier",
          createdAt: now,
          returnedAt: null,
          updatedAt: now,
          account: { kind: "public_cash", company: null },
          project: { id: "p-1", name: "示范项目" },
          createdBy: { name: "梁出纳" }
        }
      ],
      nonOpIncomes: [
        {
          id: "noi-1",
          code: "YYW-20261203-001",
          status: "pending_review",
          revision: 1,
          amountCents: 88000n,
          receivedOn: "2026-12-03",
          accountNameSnapshot: "公共现金",
          projectId: "p-1",
          projectNameSnapshot: "示范项目",
          payerName: "废品站",
          createdByUserId: "u-cashier",
          createdAt: now,
          returnedAt: null,
          updatedAt: now,
          createdBy: { name: "梁出纳" }
        }
      ],
      backfills: [
        {
          id: "ob-1",
          code: "BL-20261202-001",
          status: "pending_review",
          revision: 1,
          paidAmountCents: 68000n,
          paidOn: "2026-12-02",
          accountNameSnapshot: "公共现金",
          projectId: null,
          projectNameSnapshot: null,
          summary: "历史快递费",
          createdByUserId: "u-cashier",
          createdByNameSnapshot: "梁出纳",
          createdAt: now,
          returnedAt: null,
          updatedAt: now
        }
      ],
      principalBackfills: [
        {
          id: "prbf-1",
          code: "HKBL-20261209-001",
          status: "pending_review",
          revision: 1,
          contributorNameSnapshot: "林总",
          amountYuan: new Prisma.Decimal("5000.0000"),
          paidOn: "2026-12-09",
          paymentChannel: "company",
          accountNameSnapshot: "甲建工公司",
          externalChannelLabel: null,
          thirdPartyPayeeEnabled: true,
          actualPayeeName: "第三方商贸公司",
          createdByUserId: "u-cashier",
          createdAt: now,
          returnedAt: null,
          updatedAt: now,
          createdBy: { name: "梁出纳" }
        }
      ]
    });

    const items = await fundHistoricalReceiptWorkItems(prisma, "u-fd");
    expect(items).toHaveLength(5);
    expect(items.map((item) => item.businessType)).toEqual([
      "project_cash_return",
      "fund_advance_receipt",
      "non_operating_income",
      "offline_paid_backfill",
      "principal_repayment_backfill"
    ]);
    expect(items.every((item) => item.actionGroup === "review")).toBe(true);
    expect(items.every((item) => workItemActionGroup({ ...item, actionGroup: undefined }) === "review")).toBe(true);
    expect(items.map((item) => item.targetPath)).toEqual([
      "/资金账户/项目现金回流/cr-1",
      "/资金账户/垫资借款/adv-1",
      "/资金账户/营业外收入/noi-1",
      "/线下已付补录/ob-1",
      "/资金账户/已归还本金补录/prbf-1"
    ]);
    expect(items[4]).toMatchObject({
      title: "甲建工公司已归还本金补录待复核（HKBL-20261209-001）",
      projectName: "冲抵出资方：林总（实际收款方：第三方商贸公司）",
      amountText: "¥5000.00"
    });
    expect(tx.projectCashReturnRegistration.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { OR: [{ status: "pending_review" }, { status: "returned", createdByUserId: "u-fd" }] }
      })
    );
  });

  it("routes returned records for finance_staff into supplement group and skips non-operator roles", async () => {
    const now = new Date("2026-12-10T03:00:00.000Z");
    const { prisma, tx } = buildMockPrisma(["finance_staff"], {
        nonOpIncomes: [
        {
          id: "noi-ret-1",
          code: "YYW-20261203-002",
          status: "returned",
          revision: 2,
          amountCents: 12000n,
          receivedOn: "2026-12-03",
          accountNameSnapshot: "公共现金",
          projectId: null,
          projectNameSnapshot: null,
          payerName: "保险公司",
          createdByUserId: "u-cashier",
          createdAt: now,
          returnedAt: now,
          updatedAt: now,
          createdBy: { name: "梁出纳" }
        }
      ],
      principalBackfills: [
        {
          id: "prbf-ret-1",
          code: "HKBL-20261209-002",
          status: "returned",
          revision: 2,
          contributorNameSnapshot: "华建施工",
          amountYuan: new Prisma.Decimal("2500.5000"),
          paidOn: "2026-12-05",
          paymentChannel: "external_channel",
          accountNameSnapshot: null,
          externalChannelLabel: "体外微信代付",
          thirdPartyPayeeEnabled: false,
          actualPayeeName: null,
          createdByUserId: "u-cashier",
          createdAt: now,
          returnedAt: now,
          updatedAt: now,
          createdBy: { name: "梁出纳" }
        }
      ]
    });

    const items = await fundHistoricalReceiptWorkItems(prisma, "u-cashier");
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      businessType: "non_operating_income",
      actionGroup: "supplement",
      type: "draft",
      targetPath: "/资金账户/营业外收入/noi-ret-1"
    });
    expect(items[1]).toMatchObject({
      businessType: "principal_repayment_backfill",
      actionGroup: "supplement",
      type: "draft",
      title: "体外微信代付已归还本金补录已退回待修改（HKBL-20261209-002）",
      amountText: "¥2500.5",
      targetPath: "/资金账户/已归还本金补录/prbf-ret-1"
    });
    expect(workItemActionGroup({ ...items[0]!, actionGroup: undefined })).toBe("supplement");
    expect(workItemActionGroup({ ...items[1]!, actionGroup: undefined })).toBe("supplement");
    expect(tx.nonOperatingIncomeRegistration.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: "returned", createdByUserId: "u-cashier" }
      })
    );

    const accountant = buildMockPrisma(["finance_accountant"], {
      cashReturns: [{ id: "should-not-query" }]
    });
    await expect(fundHistoricalReceiptWorkItems(accountant.prisma, "u-acc")).resolves.toEqual([]);
    expect(accountant.tx.projectCashReturnRegistration.findMany).not.toHaveBeenCalled();
  });
});
