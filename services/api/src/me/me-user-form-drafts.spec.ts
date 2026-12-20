import { MeService } from "./me.service";

const DAY_MS = 86_400_000;

describe("MeService UserFormDraft aggregation into queues.drafts", () => {
  function createPrisma(draftRows: Array<{
    id: string;
    formKey: string;
    title: string;
    amountText: string | null;
    projectId: string | null;
    updatedAt: Date;
  }>) {
    const emptyFindMany = jest.fn().mockResolvedValue([]);
    return {
      contract: { findMany: emptyFindMany },
      contractVersion: { findMany: emptyFindMany },
      settlementDraft: { findMany: emptyFindMany },
      contractTakeover: { findMany: emptyFindMany },
      spotProcurement: { findMany: emptyFindMany },
      spotProcurementPayment: { findMany: emptyFindMany },
      contractBusinessTemplate: { findMany: emptyFindMany },
      contractBusinessTemplateVersion: { findMany: emptyFindMany },
      contractLayoutTemplate: { findMany: emptyFindMany },
      contractLayoutTemplateVersion: { findMany: emptyFindMany },
      standardClause: { findMany: emptyFindMany },
      standardClauseVersion: { findMany: emptyFindMany },
      settlementTemplate: { findMany: emptyFindMany },
      settlementTemplateVersion: { findMany: emptyFindMany },
      userFormDraft: {
        findMany: jest.fn().mockResolvedValue(draftRows)
      }
    };
  }

  it("maps all 6 Rhythm-A formKeys with exact targetPath, labels, and agingStatus", async () => {
    const now = Date.now();
    const prisma = createPrisma([
      {
        id: "d-cash",
        formKey: "fund_cash_return",
        title: "一号工程 · 项目现金回流",
        amountText: "¥12,000.00",
        projectId: "p-1",
        updatedAt: new Date(now - 2 * DAY_MS)
      },
      {
        id: "d-advance",
        formKey: "fund_advance",
        title: "一号工程 · 垫资借款",
        amountText: "¥30,000.00",
        projectId: "p-1",
        updatedAt: new Date(now - 5 * DAY_MS)
      },
      {
        id: "d-nonop",
        formKey: "non_operating_income",
        title: "营业外收入草稿",
        amountText: "¥8,800.00",
        projectId: null,
        updatedAt: new Date(now - 35 * DAY_MS)
      },
      {
        id: "d-backfill",
        formKey: "offline_paid_backfill",
        title: "线下已付补录单",
        amountText: "¥95,000.00",
        projectId: "p-1",
        updatedAt: new Date(now - 95 * DAY_MS)
      },
      {
        id: "d-payment",
        formKey: "payment_request",
        title: "混凝土付款申请",
        amountText: "¥45,000.00",
        projectId: "p-1",
        updatedAt: new Date(now - 1 * DAY_MS)
      },
      {
        id: "d-temp-adv",
        formKey: "temporary_contract_advance",
        title: "急付钢筋款",
        amountText: null,
        projectId: "p-1",
        updatedAt: new Date(now - 3 * DAY_MS)
      }
    ]);

    const service = new MeService(prisma as never, {} as never);
    const result = await (
      service as unknown as {
        myDraftWorkItems(
          userId: string,
          contractProjectIds: string[],
          visibleProjectIds: string[],
          projectNameById: ReadonlyMap<string, string>
        ): Promise<{ items: Array<Record<string, unknown>>; total: number }>;
      }
    ).myDraftWorkItems(
      "user-1",
      [],
      [],
      new Map([["p-1", "一号工程"]])
    );

    expect(result.total).toBe(6);
    const byId = new Map(result.items.map((item) => [item.id, item]));

    expect(byId.get("user-form-draft:d-cash")).toMatchObject({
      type: "draft",
      businessType: "user_form_draft",
      businessId: "d-cash",
      businessCode: "项目现金回流草稿",
      currentNode: "项目现金回流草稿",
      projectName: "一号工程",
      amountText: "¥12,000.00",
      targetPath: "/资金账户/项目现金回流/新建?draftId=d-cash",
      agingStatus: "current",
      tone: "default"
    });
    expect(byId.get("user-form-draft:d-advance")).toMatchObject({
      currentNode: "垫资与借款草稿",
      targetPath: "/资金账户/垫资借款/新建?draftId=d-advance",
      agingStatus: "current"
    });
    expect(byId.get("user-form-draft:d-nonop")).toMatchObject({
      currentNode: "营业外收入草稿",
      projectName: "未指定项目",
      targetPath: "/资金账户/营业外收入/新建?draftId=d-nonop",
      agingStatus: "long_running",
      tone: "warning"
    });
    expect(byId.get("user-form-draft:d-backfill")).toMatchObject({
      currentNode: "线下已付补录草稿",
      targetPath: "/线下已付补录/新建?draftId=d-backfill",
      agingStatus: "stale",
      tone: "warning"
    });
    expect(byId.get("user-form-draft:d-payment")).toMatchObject({
      currentNode: "付款申请草稿",
      targetPath: "/付款工作台?draftId=d-payment",
      agingStatus: "current"
    });
    expect(byId.get("user-form-draft:d-temp-adv")).toMatchObject({
      currentNode: "待补合同暂付款草稿",
      amountText: "—",
      targetPath: "/待补合同暂付款?draftId=d-temp-adv",
      agingStatus: "current"
    });
  });

  it("aggregates ExpenseClaim and GeneralProcurement drafts alongside UserFormDrafts", async () => {
    const now = Date.now();
    const prisma = {
      ...createPrisma([
        {
          id: "d-payment",
          formKey: "payment_request",
          title: "混凝土付款申请",
          amountText: "¥45,000.00",
          projectId: "p-1",
          updatedAt: new Date(now - 2 * DAY_MS)
        }
      ]),
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ec-draft-1",
            code: "BX-20260721-001",
            claimType: "reimbursement",
            generalProcurementId: null,
            projectId: "p-1",
            reason: "项目部差旅费",
            requestedAmountCents: 68_000n,
            applicantNameSnapshot: "张三",
            handledByNameSnapshot: "张三",
            payeeNameSnapshot: "张三",
            createdAt: new Date(now - 1 * DAY_MS),
            updatedAt: new Date(now - 1 * DAY_MS)
          }
        ])
      },
      generalProcurement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "gp-draft-1",
            code: "CG-20260721-001",
            projectId: null,
            reason: "打印纸与墨盒",
            requestedAmountCents: null,
            estimatedAmount: "320.0000",
            applicantNameSnapshot: "张三",
            createdAt: new Date(now - 3 * DAY_MS),
            updatedAt: new Date(now - 3 * DAY_MS)
          }
        ])
      }
    };

    const service = new MeService(prisma as never, {} as never);
    const result = await (
      service as unknown as {
        myDraftWorkItems(
          userId: string,
          contractProjectIds: string[],
          visibleProjectIds: string[],
          projectNameById: ReadonlyMap<string, string>
        ): Promise<{ items: Array<Record<string, unknown>>; total: number }>;
      }
    ).myDraftWorkItems(
      "user-1",
      [],
      [],
      new Map([["p-1", "一号工程"]])
    );

    expect(result.total).toBe(3);
    expect(result.items.map((item) => item.id)).toEqual([
      "expense-claim-draft:ec-draft-1",
      "user-form-draft:d-payment",
      "general-procurement-draft:gp-draft-1"
    ]);
    expect(result.items[0]).toMatchObject({
      type: "draft",
      businessType: "expense_claim",
      businessId: "ec-draft-1",
      projectName: "一号工程",
      amountText: "¥680.00",
      targetPath: "/费用与报销/ec-draft-1"
    });
    expect(result.items[2]).toMatchObject({
      type: "draft",
      businessType: "general_procurement",
      businessId: "gp-draft-1",
      projectName: "公司日常",
      amountText: "¥320.00",
      targetPath: "/综合采购申请/gp-draft-1"
    });
  });
});
