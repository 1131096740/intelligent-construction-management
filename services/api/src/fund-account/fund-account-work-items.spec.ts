import { Prisma } from "@prisma/client";
import type { PrismaService } from "../database/prisma.service";
import { workItemActionGroup } from "../me/work-item-action-group";
import { computeNavBadgeCounts } from "../me/navigation-badge-counts";
import {
  fundHistoricalReceiptWorkItems,
  fundReviewWorkItems,
  fundTransferWorkItems,
  outboundLoanDisbursementWorkItems
} from "./fund-account-work-items";
import { fundReviewNodes } from "./fund-account-duty";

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

it("links started fund balance correction review items directly to /资金余额复核/:id", async () => {
  const now = new Date("2026-12-28T03:00:00.000Z");
  const tx = {
    user: {
      findUnique: jest.fn().mockResolvedValue({ id: "u-staff", isActive: true }),
      findMany: jest.fn().mockResolvedValue([{ id: "u-staff", name: "梁出纳" }])
    },
    userPosition: {
      findMany: jest.fn().mockResolvedValue([{ positionId: "pos-fs" }])
    },
    position: {
      findMany: jest.fn().mockResolvedValue([{ id: "pos-fs", key: "finance_staff" }])
    },
    fundAccountBalanceRegistration: {
      findMany: jest
        .fn()
        .mockResolvedValueOnce([
          {
            id: "reg-started-1",
            approvalInstanceId: "ap-reg-1",
            balanceYuan: new Prisma.Decimal("1200.0000"),
            createdByUserId: "u-staff",
            createdAt: now
          }
        ])
        .mockResolvedValueOnce([{ id: "reg-prev-1" }]),
      findUnique: jest.fn().mockResolvedValue({
        id: "reg-started-1",
        accountId: "acc-1",
        kind: "correction",
        status: "pending_review",
        approvalInstanceId: "ap-reg-1",
        previousRegistrationId: "reg-prev-1",
        createdByUserId: "u-staff"
      })
    },
    approvalInstance: {
      findUnique: jest.fn().mockResolvedValue({
        id: "ap-reg-1",
        businessType: "fund_account_balance_registration",
        flowType: "fund_account_balance_correction",
        businessId: "reg-started-1",
        applicantUserId: "u-staff",
        status: "in_progress",
        currentNodeIndex: 0,
        frozenNodes: fundReviewNodes()
      })
    },
    registeredFundAccount: {
      findUnique: jest.fn().mockResolvedValue({
        id: "acc-1",
        kind: "company",
        companyEntityId: "co-1"
      })
    },
    companyEntity: {
      findUnique: jest.fn().mockResolvedValue({ name: "甲建工公司" })
    }
  };
  const prisma = {
    ...tx,
    $transaction: async (read: (connection: typeof tx) => Promise<unknown>) => read(tx)
  } as unknown as PrismaService;

  const items = await fundReviewWorkItems(prisma, "u-staff", "started");
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({
    businessId: "reg-started-1",
    targetPath: "/资金余额复核/reg-started-1",
    canHandle: false
  });
});

describe("fundHistoricalReceiptWorkItems", () => {
  function buildMockPrisma(roles: string[], rows: {
    cashReturns?: unknown[];
    advances?: unknown[];
    nonOpIncomes?: unknown[];
    backfills?: unknown[];
    principalBackfills?: unknown[];
    bankFees?: unknown[];
    outboundLoanBackfills?: unknown[];
    outboundLoanRepayments?: unknown[];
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
      },
      bankFeeRegistration: {
        findMany: jest.fn().mockResolvedValue(rows.bankFees ?? [])
      },
      outboundLoan: {
        findMany: jest.fn().mockResolvedValue(rows.outboundLoanBackfills ?? [])
      },
      outboundLoanRepayment: {
        findMany: jest.fn().mockResolvedValue(rows.outboundLoanRepayments ?? [])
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
      cashReturns: [{ id: "should-not-query" }],
      bankFees: [{ id: "should-not-query-bank-fee" }]
    });
    await expect(fundHistoricalReceiptWorkItems(accountant.prisma, "u-acc")).resolves.toEqual([]);
    expect(accountant.tx.projectCashReturnRegistration.findMany).not.toHaveBeenCalled();
    expect(accountant.tx.bankFeeRegistration.findMany).not.toHaveBeenCalled();
  });

  it("aggregates pending_review & returned bank_fee_registration items with company-daily attribution and keeps finance_accountant read-only", async () => {
    const now = new Date("2026-12-14T08:00:00.000Z");
    const directorMock = buildMockPrisma(["finance_director"], {
      bankFees: [
        {
          id: "bf-pending-1",
          code: "SXF20261214-001",
          status: "pending_review",
          revision: 1,
          feeCategory: "account_management_fee",
          accountNameSnapshot: "甲建工有限公司",
          amountCents: 3500n,
          occurredOn: "2026-12-01",
          createdByUserId: "u-cashier",
          createdAt: now,
          returnedAt: null,
          updatedAt: now,
          createdBy: { name: "陈出纳" }
        }
      ]
    });
    const directorItems = await fundHistoricalReceiptWorkItems(directorMock.prisma, "u-director");
    expect(directorItems).toHaveLength(1);
    expect(directorItems[0]).toMatchObject({
      id: "bank-fee:bf-pending-1:pending_review:1",
      type: "approval",
      actionGroup: "review",
      businessType: "bank_fee_registration",
      businessId: "bf-pending-1",
      businessCode: "SXF20261214-001",
      businessStatus: "pending_review",
      title: "甲建工有限公司账户管理月费待复核（SXF20261214-001）",
      projectName: "公司日常 / 财务费用",
      amountText: "¥35.00",
      targetPath: "/资金账户/银行扣费/bf-pending-1",
      applicantName: "陈出纳",
      canHandle: true
    });
    expect(workItemActionGroup({ ...directorItems[0]!, actionGroup: undefined })).toBe("review");

    const cashierMock = buildMockPrisma(["finance_staff"], {
      bankFees: [
        {
          id: "bf-ret-1",
          code: "SXF20261214-002",
          status: "returned",
          revision: 2,
          feeCategory: "online_banking_fee",
          accountNameSnapshot: "甲建工有限公司",
          amountCents: 12000n,
          occurredOn: "2026-12-02",
          createdByUserId: "u-cashier",
          createdAt: now,
          returnedAt: now,
          updatedAt: now,
          createdBy: { name: "陈出纳" }
        }
      ]
    });
    const cashierItems = await fundHistoricalReceiptWorkItems(cashierMock.prisma, "u-cashier");
    expect(cashierItems).toHaveLength(1);
    expect(cashierItems[0]).toMatchObject({
      id: "bank-fee:bf-ret-1:returned:2",
      type: "draft",
      actionGroup: "supplement",
      businessType: "bank_fee_registration",
      businessId: "bf-ret-1",
      title: "甲建工有限公司网银/U盾年费已退回待修改（SXF20261214-002）",
      projectName: "公司日常 / 财务费用",
      amountText: "¥120.00",
      targetPath: "/资金账户/银行扣费/bf-ret-1"
    });
    expect(workItemActionGroup({ ...cashierItems[0]!, actionGroup: undefined })).toBe("supplement");
  });

  it("aggregates pending_review & returned outbound_loan_backfill and outbound_loan_repayment items and keeps accountant/executives at 0", async () => {
    const now = new Date("2026-12-15T08:00:00.000Z");
    const directorMock = buildMockPrisma(["finance_director"], {
      outboundLoanBackfills: [
        {
          id: "ol-bf-1",
          code: "DWJBL-20261215-001",
          status: "pending_review",
          revision: 1,
          borrowerNameSnapshot: "赵包工头",
          amountYuan: new Prisma.Decimal("12000.0000"),
          disbursedOn: "2026-12-01",
          fundingChannel: "company",
          accountNameSnapshot: "甲建工有限公司",
          externalChannelLabel: null,
          projectId: "proj-1",
          projectNameSnapshot: "示范项目",
          createdByUserId: "u-cashier",
          createdAt: now,
          returnedAt: null,
          updatedAt: now,
          createdBy: { name: "陈出纳" }
        }
      ],
      outboundLoanRepayments: [
        {
          id: "olr-1",
          code: "DWJHK-20261215-001",
          status: "pending_review",
          revision: 1,
          borrowerNameSnapshot: "赵包工头",
          amountYuan: new Prisma.Decimal("3500.5000"),
          receivedOn: "2026-12-05",
          receiptChannel: "company",
          accountNameSnapshot: "甲建工有限公司",
          externalChannelLabel: null,
          thirdPartyPayerEnabled: true,
          actualPayerName: "云泰劳务有限公司",
          projectId: null,
          projectNameSnapshot: null,
          createdByUserId: "u-cashier",
          createdAt: now,
          returnedAt: null,
          updatedAt: now,
          createdBy: { name: "陈出纳" }
        }
      ]
    });

    const directorItems = await fundHistoricalReceiptWorkItems(directorMock.prisma, "u-director");
    expect(directorItems).toHaveLength(2);
    expect(directorItems[0]).toMatchObject({
      id: "outbound-loan-backfill:ol-bf-1:pending_review:1",
      type: "approval",
      actionGroup: "review",
      businessType: "outbound_loan_backfill",
      businessId: "ol-bf-1",
      businessCode: "DWJBL-20261215-001",
      title: "甲建工有限公司补录已出借待复核（DWJBL-20261215-001）",
      projectName: "示范项目 · 借款人：赵包工头",
      projectId: "proj-1",
      amountText: "¥12000.00",
      targetPath: "/借款总台账/补录已出借/ol-bf-1",
      applicantName: "陈出纳",
      canHandle: true
    });
    expect(directorItems[1]).toMatchObject({
      id: "outbound-loan-repayment:olr-1:pending_review:1",
      type: "approval",
      actionGroup: "review",
      businessType: "outbound_loan_repayment",
      businessId: "olr-1",
      businessCode: "DWJHK-20261215-001",
      title: "甲建工有限公司收回出借本金待复核（DWJHK-20261215-001）",
      projectName: "借款人：赵包工头（实际付款方：云泰劳务有限公司（第三方代还））",
      amountText: "¥3500.5",
      targetPath: "/借款总台账/收回本金/olr-1",
      applicantName: "陈出纳",
      canHandle: true
    });
    expect(directorMock.tx.outboundLoan.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          entryMode: "backfill",
          OR: [{ status: "pending_review" }, { status: "returned", createdByUserId: "u-director" }]
        }
      })
    );

    const cashierMock = buildMockPrisma(["finance_staff"], {
      outboundLoanBackfills: [
        {
          id: "ol-bf-ret",
          code: "DWJBL-20261215-002",
          status: "returned",
          revision: 2,
          borrowerNameSnapshot: "孙老板",
          amountYuan: new Prisma.Decimal("5000.0000"),
          disbursedOn: "2026-11-28",
          fundingChannel: "external_channel",
          accountNameSnapshot: null,
          externalChannelLabel: "老微信零钱",
          projectId: null,
          projectNameSnapshot: null,
          createdByUserId: "u-cashier",
          createdAt: now,
          returnedAt: now,
          updatedAt: now,
          createdBy: { name: "陈出纳" }
        }
      ],
      outboundLoanRepayments: [
        {
          id: "olr-ret",
          code: "DWJHK-20261215-002",
          status: "returned",
          revision: 2,
          borrowerNameSnapshot: "孙老板",
          amountYuan: new Prisma.Decimal("1000.0000"),
          receivedOn: "2026-12-06",
          receiptChannel: "external_channel",
          accountNameSnapshot: null,
          externalChannelLabel: "体外银行卡",
          thirdPartyPayerEnabled: false,
          actualPayerName: null,
          projectId: null,
          projectNameSnapshot: null,
          createdByUserId: "u-cashier",
          createdAt: now,
          returnedAt: now,
          updatedAt: now,
          createdBy: { name: "陈出纳" }
        }
      ]
    });
    const cashierItems = await fundHistoricalReceiptWorkItems(cashierMock.prisma, "u-cashier");
    expect(cashierItems).toHaveLength(2);
    expect(cashierItems[0]).toMatchObject({
      type: "draft",
      actionGroup: "supplement",
      businessType: "outbound_loan_backfill",
      title: "老微信零钱补录已出借已退回待修改（DWJBL-20261215-002）",
      targetPath: "/借款总台账/补录已出借/ol-bf-ret"
    });
    expect(cashierItems[1]).toMatchObject({
      type: "draft",
      actionGroup: "supplement",
      businessType: "outbound_loan_repayment",
      title: "体外银行卡收回出借本金已退回待修改（DWJHK-20261215-002）",
      targetPath: "/借款总台账/收回本金/olr-ret"
    });
    expect(workItemActionGroup({ ...cashierItems[0]!, actionGroup: undefined })).toBe("supplement");
    expect(workItemActionGroup({ ...cashierItems[1]!, actionGroup: undefined })).toBe("supplement");

    // 会计与高管始终 0 复核待办
    for (const blockedRole of ["finance_accountant", "chairman", "general_manager", "deputy_general_manager"]) {
      const blocked = buildMockPrisma([blockedRole], {
        outboundLoanBackfills: [{ id: "should-not-query" }],
        outboundLoanRepayments: [{ id: "should-not-query" }]
      });
      await expect(fundHistoricalReceiptWorkItems(blocked.prisma, "u-blocked")).resolves.toEqual([]);
      expect(blocked.tx.outboundLoan.findMany).not.toHaveBeenCalled();
      expect(blocked.tx.outboundLoanRepayment.findMany).not.toHaveBeenCalled();
    }
  });
});

describe("outboundLoanDisbursementWorkItems", () => {
  function buildDisbursementPrisma(params: {
    roles: string[];
    custodianId?: string | null;
    loans?: unknown[];
  }) {
    const tx = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "u-actor", isActive: true })
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue(
          params.roles.map((role) => ({ positionId: `pos-${role}` }))
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue(
          params.roles.map((role) => ({ id: `pos-${role}`, key: role }))
        )
      },
      registeredFundAccount: {
        findUnique: jest.fn().mockResolvedValue(
          params.custodianId !== undefined
            ? { publicCashCustody: params.custodianId ? { currentCustodianId: params.custodianId } : null }
            : null
        )
      },
      outboundLoan: {
        findMany: jest.fn().mockResolvedValue(params.loans ?? [])
      }
    };
    const prisma = {
      ...tx,
      $transaction: async (read: (connection: typeof tx) => Promise<unknown>) => read(tx)
    } as unknown as PrismaService;
    return { prisma, tx };
  }

  it("routes company channel only to finance_staff, public_cash only to active custodian comprehensive_director, and 0 to finance_director/accountant/executives", async () => {
    const now = new Date("2026-12-15T06:00:00.000Z");
    const companyLoan = {
      id: "ol-co-1",
      code: "DWJ-20261215-010",
      status: "partially_disbursed",
      revision: 2,
      borrowerNameSnapshot: "赵包工头",
      projectId: "proj-1",
      projectNameSnapshot: "昆明东站市政工程",
      amountYuan: new Prisma.Decimal("20000.0000"),
      disbursedYuan: new Prisma.Decimal("8000.0000"),
      preferredFundingChannel: "company",
      approvedAt: now,
      createdAt: now,
      updatedAt: now,
      createdBy: { name: "周项目经理" }
    };
    const cashLoan = {
      id: "ol-cash-1",
      code: "DWJ-20261215-011",
      status: "approved_pending_disbursement",
      revision: 1,
      borrowerNameSnapshot: "孙老板",
      projectId: null,
      projectNameSnapshot: null,
      amountYuan: new Prisma.Decimal("5000.0000"),
      disbursedYuan: new Prisma.Decimal("0.0000"),
      preferredFundingChannel: "public_cash",
      approvedAt: now,
      createdAt: now,
      updatedAt: now,
      createdBy: { name: "综合部小李" }
    };

    // 1. finance_staff -> 仅查 company 渠道
    const cashier = buildDisbursementPrisma({ roles: ["finance_staff"], loans: [companyLoan] });
    const cashierItems = await outboundLoanDisbursementWorkItems(cashier.prisma, "u-cashier");
    expect(cashier.tx.outboundLoan.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          entryMode: "approval",
          status: { in: ["approved_pending_disbursement", "partially_disbursed"] },
          preferredFundingChannel: { in: ["company"] }
        }
      })
    );
    expect(cashierItems).toHaveLength(1);
    expect(cashierItems[0]).toMatchObject({
      id: "outbound-loan-disbursement:ol-co-1:partially_disbursed:2",
      type: "payment_execution",
      actionGroup: "payment",
      businessType: "outbound_loan",
      businessId: "ol-co-1",
      businessCode: "DWJ-20261215-010",
      title: "赵包工头 · 对外出借待出纳放款（DWJ-20261215-010）",
      projectName: "昆明东站市政工程",
      amountText: "待放款 ¥12000.00",
      currentNode: "对公户放款登记",
      targetPath: "/借款总台账/对外出借/ol-co-1"
    });
    expect(workItemActionGroup({ ...cashierItems[0]!, actionGroup: undefined })).toBe("payment");

    // 2. 当前在任公共现金保管人 comprehensive_director -> 仅查 public_cash 渠道
    const custodian = buildDisbursementPrisma({
      roles: ["comprehensive_director"],
      custodianId: "u-comp-dir",
      loans: [cashLoan]
    });
    const custodianItems = await outboundLoanDisbursementWorkItems(custodian.prisma, "u-comp-dir");
    expect(custodian.tx.outboundLoan.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          entryMode: "approval",
          status: { in: ["approved_pending_disbursement", "partially_disbursed"] },
          preferredFundingChannel: { in: ["public_cash"] }
        }
      })
    );
    expect(custodianItems).toHaveLength(1);
    expect(custodianItems[0]).toMatchObject({
      type: "payment_execution",
      actionGroup: "payment",
      businessType: "outbound_loan",
      title: "孙老板 · 对外出借待公共现金放款（DWJ-20261215-011）",
      projectName: "公司层面出借",
      amountText: "待放款 ¥5000.00",
      currentNode: "公共现金放款登记",
      targetPath: "/借款总台账/对外出借/ol-cash-1"
    });

    // 3. 非当前保管人的 comprehensive_director -> 0 实付待办
    const nonCustodianComp = buildDisbursementPrisma({
      roles: ["comprehensive_director"],
      custodianId: "u-other-comp",
      loans: [cashLoan]
    });
    await expect(outboundLoanDisbursementWorkItems(nonCustodianComp.prisma, "u-comp-2")).resolves.toEqual([]);
    expect(nonCustodianComp.tx.outboundLoan.findMany).not.toHaveBeenCalled();

    // 4. finance_director / finance_accountant / 高管 -> 严格 0 实付待办（全站实付收口红线）
    for (const blockedRole of [
      "finance_director",
      "finance_accountant",
      "chairman",
      "general_manager",
      "deputy_general_manager"
    ]) {
      const blocked = buildDisbursementPrisma({
        roles: [blockedRole],
        custodianId: "u-comp-dir",
        loans: [companyLoan, cashLoan]
      });
      await expect(outboundLoanDisbursementWorkItems(blocked.prisma, "u-blocked")).resolves.toEqual([]);
      expect(blocked.tx.outboundLoan.findMany).not.toHaveBeenCalled();
    }
  });

  it("aggregates pending ContractLegacyDebtOffset and CompanyPoolReceipt for finance_director and routes returned legacy offset to contract_staff", async () => {
    const now = new Date("2026-12-18T02:00:00.000Z");
    const makeTx = (roles: string[]) => {
      const tx = {
        user: { findUnique: jest.fn().mockResolvedValue({ id: "u-actor", isActive: true }) },
        userPosition: {
          findMany: jest.fn().mockResolvedValue(roles.map(role => ({ positionId: `pos-${role}` })))
        },
        position: {
          findMany: jest.fn().mockResolvedValue(roles.map(role => ({ id: `pos-${role}`, key: role })))
        },
        projectCashReturnRegistration: { findMany: jest.fn().mockResolvedValue([]) },
        registeredFundAdvanceReceipt: { findMany: jest.fn().mockResolvedValue([]) },
        nonOperatingIncomeRegistration: { findMany: jest.fn().mockResolvedValue([]) },
        offlinePaidBackfillRecord: { findMany: jest.fn().mockResolvedValue([]) },
        principalRepaymentBackfillRecord: { findMany: jest.fn().mockResolvedValue([]) },
        bankFeeRegistration: { findMany: jest.fn().mockResolvedValue([]) },
        outboundLoan: { findMany: jest.fn().mockResolvedValue([]) },
        outboundLoanRepayment: { findMany: jest.fn().mockResolvedValue([]) },
        loanBilateralOffsetRecord: { findMany: jest.fn().mockResolvedValue([]) },
        contractLegacyDebtOffset: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "ld-1",
              code: "LD-20261218-001",
              status: roles.includes("finance_director") ? "pending_review" : "returned",
              revision: 1,
              supplierName: "昆明钢贸公司",
              legacyProjectName: "2020老高速",
              amountCents: 12_000_000n,
              occurredOn: "2026-12-18",
              createdByUserId: roles.includes("finance_director") ? "u-contract" : "u-actor",
              createdAt: now,
              returnedAt: roles.includes("finance_director") ? null : now,
              updatedAt: now,
              project: { id: "p-1", name: "新项目一号" },
              createdBy: { name: "王合同" }
            }
          ])
        },
        companyPoolReceipt: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "cpr-1",
              code: "TCRZ-20261218-001",
              status: "pending_review",
              revision: 1,
              accountNameSnapshot: "雄程商贸",
              sourceLabel: "老高速项目尾款",
              payerName: "老甲方",
              amountCents: 5_000_000n,
              receivedOn: "2026-12-18",
              createdByUserId: "u-cashier",
              createdAt: now,
              returnedAt: null,
              updatedAt: now,
              createdBy: { name: "梁出纳" }
            }
          ])
        }
      };
      return {
        tx,
        prisma: {
          ...tx,
          $transaction: async (read: (connection: typeof tx) => Promise<unknown>) => read(tx)
        } as unknown as PrismaService
      };
    };

    const fd = makeTx(["finance_director"]);
    const fdItems = await fundHistoricalReceiptWorkItems(fd.prisma, "u-actor");
    expect(fdItems.map(i => i.businessType)).toEqual(
      expect.arrayContaining(["contract_legacy_debt_offset", "company_pool_receipt"])
    );
    expect(fdItems.every(i => i.actionGroup === "review")).toBe(true);

    // contract_staff only receives their own returned contract_legacy_debt_offset (never queries fund tables)
    const staff = makeTx(["contract_staff"]);
    const staffItems = await fundHistoricalReceiptWorkItems(staff.prisma, "u-actor");
    expect(staffItems).toHaveLength(1);
    expect(staffItems[0]).toMatchObject({
      businessType: "contract_legacy_debt_offset",
      actionGroup: "supplement",
      targetPath: "/合同管理/老项目旧欠抵扣/ld-1"
    });
    expect(staff.tx.companyPoolReceipt.findMany).not.toHaveBeenCalled();
    expect(staff.tx.nonOperatingIncomeRegistration.findMany).not.toHaveBeenCalled();
  });
});

describe("fundTransferWorkItems", () => {
  it("routes rejected_held resolve_rejection to supplement/draft (/首页 badge) and keeps pending_receipt receive in review/approval (/审批中心 badge)", async () => {
    const now = new Date("2026-12-28T03:00:00.000Z");
    const tx = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "u-cashier", isActive: true }),
        findMany: jest.fn().mockResolvedValue([
          { id: "u-cashier", name: "梁出纳" },
          { id: "u-other", name: "陈出纳" }
        ])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "pos-fin-staff" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "pos-fin-staff", key: "finance_staff" }])
      },
      registeredFundAccount: {
        findUnique: jest.fn().mockResolvedValue({ id: "acc-cash" })
      },
      publicCashCustody: {
        findUnique: jest.fn().mockResolvedValue({ currentCustodianId: "u-keeper" })
      },
      publicCashHandover: {
        findMany: jest.fn().mockResolvedValue([])
      },
      registeredFundTransfer: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "tr-recv",
            status: "pending_receipt",
            revision: 1,
            amountYuan: new Prisma.Decimal("500.0000"),
            createdAt: now,
            createdByUserId: "u-other",
            sourceAccount: { kind: "company", company: { name: "甲公司" } },
            destinationAccount: { kind: "company", company: { name: "乙公司" } },
            actions: []
          },
          {
            id: "tr-rej",
            status: "rejected_held",
            revision: 2,
            amountYuan: new Prisma.Decimal("800.0000"),
            createdAt: now,
            createdByUserId: "u-cashier",
            sourceAccount: { kind: "company", company: { name: "甲公司" } },
            destinationAccount: { kind: "company", company: { name: "乙公司" } },
            actions: [{ createdAt: now }]
          }
        ])
      }
    };
    const prisma = {
      ...tx,
      $transaction: async (read: (connection: typeof tx) => Promise<unknown>) => read(tx)
    } as unknown as PrismaService;

    const items = await fundTransferWorkItems(prisma, "u-cashier");
    expect(items).toHaveLength(2);

    const receiveItem = items.find((item) => item.businessId === "tr-recv")!;
    const rejectItem = items.find((item) => item.businessId === "tr-rej")!;
    expect(receiveItem).toMatchObject({
      type: "approval",
      actionGroup: "review",
      tone: "warning",
      targetPath: "/资金账户?tab=transfers&transferId=tr-recv"
    });
    expect(rejectItem).toMatchObject({
      type: "draft",
      actionGroup: "supplement",
      tone: "danger",
      targetPath: "/资金账户?tab=transfers&transferId=tr-rej"
    });

    const pendingApproval = items.filter(
      (item) => item.actionGroup === "approval" || item.actionGroup === "review"
    );
    expect(computeNavBadgeCounts(items, pendingApproval)).toEqual({
      "/首页": 1,
      "/审批中心": 1
    });
  });
});
