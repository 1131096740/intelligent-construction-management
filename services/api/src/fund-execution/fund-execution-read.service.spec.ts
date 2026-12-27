import { AuditService } from "../audit/audit.service";
import { FundExecutionCanonicalAdapterService } from "./fund-execution-canonical-adapter.service";
import { FundExecutionSelectionOptionsService } from "./fund-execution-selection-options.service";
import { FundExecutionService } from "./fund-execution.service";

describe("FundExecutionService read model", () => {
  it("详情读取不受列表前 100 条展示上限影响", async () => {
    const occurredAt = new Date("2026-09-01T01:00:00.000Z");
    const createdAt = new Date("2026-09-01T02:00:00.000Z");
    const queryRaw = jest
      .fn()
      .mockResolvedValueOnce([{ key: "finance_director" }])
      .mockResolvedValueOnce([{ key: "finance_director" }])
      .mockResolvedValueOnce([
        {
          internalCaseId: "internal-case-101",
          caseId: "case-101",
          status: "draft",
          auditAction: "create_case",
          revision: 1,
          reason: "第 101 条案件",
          executionKind: "bank_transaction",
          direction: "inflow",
          amountCents: 10_000n,
          currencyCode: "CNY",
          occurredAt,
          approvalStatus: null,
          approvalCurrentNodeIndex: null,
          approvalFrozenNodes: null,
          lastApprovalActorUserId: null,
          classificationLineCount: 0,
          returnReason: null,
          createdByUserId: "finance-director",
          createdAt
        }
      ]);
    const tx = {
      $queryRaw: queryRaw,
      user: {
        findUnique: jest.fn().mockResolvedValue({ isActive: true })
      },
      approvalDelegation: {
        findMany: jest.fn().mockResolvedValue([])
      },
      fundExecutionCaseAxisSelection: {
        findMany: jest.fn().mockResolvedValue([])
      },
      fundExecutionEntrySnapshot: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const prisma = {
      $transaction: jest.fn(
        (work: (transaction: typeof tx) => Promise<unknown>) => work(tx)
      )
    };
    const service = new FundExecutionService(
      prisma as never,
      {} as AuditService,
      {} as FundExecutionSelectionOptionsService,
      {} as FundExecutionCanonicalAdapterService
    );
    const listSpy = jest.spyOn(service, "listCases").mockResolvedValue([]);

    await expect(service.getCase("finance-director", "case-101")).resolves.toMatchObject({
      caseId: "case-101",
      status: "draft",
      revision: 1,
      amountCents: "10000",
      actions: expect.arrayContaining([
        expect.objectContaining({ key: "update_case", enabled: true })
      ])
    });
    expect(listSpy).not.toHaveBeenCalled();
    expect(queryRaw).toHaveBeenCalledTimes(3);
  });

  it("列表行补齐 summary、projectName、counterpartyName、handlerName、classificationDetail、targetPath 与 createdAt 且默认按 createdAt DESC 排序", async () => {
    const queryRaw = jest
      .fn()
      .mockResolvedValueOnce([{ key: "finance_director" }])
      .mockResolvedValueOnce([{ key: "finance_director" }])
      .mockResolvedValueOnce([
        {
          internalCaseId: "ic-old",
          caseId: "case-old",
          status: "confirmed",
          auditAction: "confirm_case",
          revision: 1,
          reason: "老案件",
          executionKind: "bank_transaction",
          direction: "outflow",
          amountCents: 10_000n,
          currencyCode: "CNY",
          occurredAt: new Date("2026-12-10T01:00:00.000Z"),
          approvalStatus: "approved",
          approvalCurrentNodeIndex: null,
          approvalFrozenNodes: null,
          lastApprovalActorUserId: null,
          holderNameSnapshot: "四川建工一公司",
          classificationLineCount: 0,
          createdByUserId: "u-1",
          submittedByUserId: null,
          createdAt: new Date("2026-12-10T02:00:00.000Z")
        },
        {
          internalCaseId: "ic-new",
          caseId: "case-new",
          status: "submitted",
          auditAction: "submit_case",
          revision: 1,
          reason: "钢材供应商尾款认领",
          executionKind: "bank_transaction",
          direction: "outflow",
          amountCents: 50_000n,
          currencyCode: "CNY",
          occurredAt: new Date("2026-12-15T01:00:00.000Z"),
          approvalStatus: "in_progress",
          approvalCurrentNodeIndex: 0,
          approvalFrozenNodes: null,
          lastApprovalActorUserId: null,
          holderNameSnapshot: "四川建工一公司",
          classificationLineCount: 1,
          createdByUserId: "u-1",
          submittedByUserId: "u-2",
          createdAt: new Date("2026-12-15T02:00:00.000Z")
        }
      ]);
    const tx = {
      $queryRaw: queryRaw,
      user: {
        findUnique: jest.fn().mockResolvedValue({ isActive: true }),
        findMany: jest.fn().mockResolvedValue([
          { id: "u-1", name: "出纳甲" },
          { id: "u-2", name: "财务主管乙" }
        ])
      },
      approvalDelegation: {
        findMany: jest.fn().mockResolvedValue([])
      },
      fundExecutionCaseAxisSelection: {
        findMany: jest.fn().mockResolvedValue([
          {
            fundExecutionCaseId: "ic-new",
            allocationLineNo: 1,
            axis: "payable",
            status: "applied",
            amountCents: 50_000n,
            optionSnapshot: {
              line: {
                projectId: "proj-1",
                businessType: "payment_request",
                businessId: "pay-req-1"
              },
              canonical: { counterpartyName: "成都钢材公司" }
            }
          },
          {
            fundExecutionCaseId: "ic-new",
            allocationLineNo: 1,
            axis: "operating",
            status: "applied",
            amountCents: 50_000n,
            optionSnapshot: {
              line: {
                projectId: "proj-1",
                businessType: "payment_request",
                businessId: "pay-req-1"
              },
              canonical: {}
            }
          }
        ])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "proj-1", name: "示范项目一" }])
      }
    };
    const prisma = {
      $transaction: jest.fn(
        (work: (transaction: typeof tx) => Promise<unknown>) => work(tx)
      )
    };
    const service = new FundExecutionService(
      prisma as never,
      {} as AuditService,
      {} as FundExecutionSelectionOptionsService,
      {} as FundExecutionCanonicalAdapterService
    );

    const list = await service.listCases("finance-director");
    expect(list.map((c) => c.caseRef)).toEqual(["case-new", "case-old"]);
    expect(list[0]).toMatchObject({
      caseRef: "case-new",
      summary: "钢材供应商尾款认领",
      projectIds: ["proj-1"],
      projectName: "示范项目一",
      counterpartyName: "成都钢材公司",
      handlerName: "财务主管乙",
      classificationDetail: "示范项目一 · 合同付款：应付/经营（CNY 500.00）",
      targetPath: "/付款管理/pay-req-1",
      createdAt: "2026-12-15T02:00:00.000Z"
    });
  });
});
