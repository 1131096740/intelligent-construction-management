import { enableMeReadCacheForClient, getMeCachedEntry, invalidateMeReadCache } from "./me-read-cache";
import { MeService } from "./me.service";
import type { WorkItem } from "./me.service";
import { buildMyNotifications } from "./my-notifications";
import { workItemNoticeAt } from "./work-item-notice-order";

describe("GET /me/notifications real notification aggregation (PR 7)", () => {
  const now = new Date("2026-12-30T05:00:00.000Z");

  function makeWorkItem(overrides: Partial<WorkItem> & { id: string }): WorkItem {
    return {
      type: "approval",
      businessType: "payment_request",
      businessId: "biz-1",
      title: "默认事项",
      projectName: "东区项目",
      businessCode: "FK-001",
      amountText: "¥10,000.00",
      currentNode: "财务主管审批",
      stayedText: "2 小时",
      nextAction: "处理审批",
      targetPath: "/付款管理/FK-001",
      tone: "primary",
      ...overrides
    };
  }

  function makeEmptyPrisma(overrides: Record<string, unknown> = {}) {
    return {
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([]) },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      contract: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      paymentPlan: { findMany: jest.fn().mockResolvedValue([]) },
      companyTransfer: { findMany: jest.fn().mockResolvedValue([]) },
      ...overrides
    };
  }

  it("aggregates the 4 real notification categories while strictly excluding ordinary pending todos", async () => {
    const ordinaryTodo = makeWorkItem({
      id: "approval:ordinary-1",
      title: "普通待审批单（绝不能进入消息铃铛）",
      businessCode: "FK-ORDINARY",
      overdue: false
    });

    const remindedAndOverdue = makeWorkItem({
      id: "approval:reminded-1",
      title: "急需审批的付款申请",
      businessCode: "FK-REMIND",
      overdue: true,
      reminderId: "rem-1",
      latestInAppReminder: {
        id: "rem-1",
        actorName: "李经理",
        remindedAt: "2026-12-30T04:30:00.000Z",
        note: "今天下午前需打款"
      }
    });

    const independentReminder = makeWorkItem({
      id: "independent-notice:ind-1",
      businessType: "no_invoice",
      title: "无票据确认催办",
      businessCode: "NP-001",
      currentNode: "财务核对",
      reminderId: "rem-ind-1",
      targetPath: "/审批中心?review=independent%3Ano_invoice%3Arec-1",
      [workItemNoticeAt]: new Date("2026-12-30T04:20:00.000Z")
    });

    const returnedItem = makeWorkItem({
      id: "rejected-approval:contract_version:ver-1",
      businessType: "contract_version",
      title: "合同审批：钢材采购合同",
      businessCode: "TEMP-001",
      summary: "财务主管退回：税率条款有误",
      currentNode: "已退回待修改",
      nextAction: "修改重提",
      targetPath: "/合同管理/contract-real-id",
      [workItemNoticeAt]: new Date("2026-12-30T04:10:00.000Z")
    });

    const paymentVoidNotice = makeWorkItem({
      id: "payment-void-notice:audit-void-1",
      type: "payment_execution",
      businessType: "company_transfer",
      title: "待付单已作废剩余未付（HZ-001）",
      businessCode: "HZ-001",
      summary: "尾差 0.02 元作废结清",
      currentNode: "余款已作废",
      targetPath: "/公司互转台账?transferId=ct-1",
      [workItemNoticeAt]: new Date("2026-12-30T04:00:00.000Z")
    });

    const overdueOnly = makeWorkItem({
      id: "approval:overdue-1",
      title: "超期结算审批",
      businessType: "settlement",
      businessCode: "JS-OVERDUE",
      currentNode: "合同主管审批",
      stayedText: "3 天",
      overdue: true,
      targetPath: "/结算管理/JS-OVERDUE",
      [workItemNoticeAt]: new Date("2026-12-29T10:00:00.000Z")
    });

    const prisma = makeEmptyPrisma({
      approvalInstance: {
        findMany: jest.fn().mockImplementation(async (args: { where: { status?: string } }) => {
          if (args.where.status === "approved") {
            return [
              {
                id: "inst-approved-1",
                businessType: "contract_version",
                businessId: "ver-approved-1",
                updatedAt: new Date("2026-12-30T03:00:00.000Z")
              }
            ];
          }
          return [{ businessType: "payment_request", businessId: "pay-1" }];
        })
      },
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            approvalInstanceId: "inst-approved-1",
            actorUserId: "boss-1",
            createdAt: new Date("2026-12-30T03:05:00.000Z")
          }
        ])
      },
      auditLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "audit-paid-1",
            action: "payment.execution.record",
            businessType: "payment_request",
            businessId: "pay-1",
            actorUserId: "cashier-1",
            createdAt: new Date("2026-12-30T04:45:00.000Z")
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([{ id: "ver-approved-1", contractId: "contract-1" }])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-1",
            code: null,
            temporaryCode: "TMP-DO-NOT-USE-IN-URL",
            name: "临建工程合同",
            projectId: "proj-1",
            ownerUserId: "user-1"
          }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pay-1",
            code: "FK-20261230-01",
            projectId: "proj-1",
            contractId: null,
            paymentMatter: "主楼进度款"
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "boss-1", name: "王董事长" },
          { id: "cashier-1", name: "张出纳" }
        ])
      }
    });

    const response = await buildMyNotifications({
      prisma: prisma as never,
      userId: "user-1",
      evaluatedAt: now,
      visibleProjectIds: ["proj-1"],
      projectNameById: new Map([["proj-1", "东区项目"]]),
      pending: [ordinaryTodo, remindedAndOverdue, returnedItem, overdueOnly],
      noticeItems: [
        ordinaryTodo,
        remindedAndOverdue,
        independentReminder,
        returnedItem,
        paymentVoidNotice,
        overdueOnly
      ]
    });

    expect(response.counts).toEqual({
      total: 7,
      reminder: 2,
      returned_or_voided: 2,
      overdue: 1, // remindedAndOverdue deduplicated out of overdue
      result: 2
    });

    // Ordinary todo MUST NOT appear
    expect(response.items.some((item) => item.businessCode === "FK-ORDINARY")).toBe(false);

    // Ordered by eventAt desc: paid (04:45) > reminded (04:30) > ind reminder (04:20) > returned (04:10) > voided (04:00) > approved (03:05) > overdue (12-29)
    expect(response.items.map((item) => item.id)).toEqual([
      "result-audit:audit-paid-1",
      "reminder:rem-1",
      "reminder:rem-ind-1",
      "returned:rejected-approval:contract_version:ver-1",
      "voided:payment-void-notice:audit-void-1",
      "approved:inst-approved-1",
      "overdue:approval:overdue-1"
    ]);

    // Contract approved result MUST use contract.id (never temporaryCode) for targetPath
    const approvedContract = response.items.find((item) => item.id === "approved:inst-approved-1");
    expect(approvedContract).toMatchObject({
      category: "result",
      categoryLabel: "审批结果",
      actorName: "王董事长",
      businessCode: "TMP-DO-NOT-USE-IN-URL",
      targetPath: "/合同管理/contract-1",
      projectName: "东区项目"
    });

    const paidResult = response.items.find((item) => item.id === "result-audit:audit-paid-1");
    expect(paidResult).toMatchObject({
      category: "result",
      actorName: "张出纳",
      targetPath: "/付款管理/FK-20261230-01",
      summary: "张出纳：财务已登记实际付款"
    });
  });

  it("excludes self-triggered events, other users' records, and revoked/invisible projects", async () => {
    const prisma = makeEmptyPrisma({
      approvalInstance: {
        findMany: jest.fn().mockImplementation(async (args: { where: { status?: string } }) => {
          if (args.where.status === "approved") {
            return [
              {
                id: "inst-self-approved",
                businessType: "expense_claim",
                businessId: "ec-self",
                updatedAt: new Date("2026-12-30T04:00:00.000Z")
              },
              {
                id: "inst-revoked-proj",
                businessType: "expense_claim",
                businessId: "ec-revoked",
                updatedAt: new Date("2026-12-30T03:00:00.000Z")
              }
            ];
          }
          return [];
        })
      },
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            approvalInstanceId: "inst-self-approved",
            actorUserId: "user-1", // self-approved!
            createdAt: new Date("2026-12-30T04:00:00.000Z")
          },
          {
            approvalInstanceId: "inst-revoked-proj",
            actorUserId: "boss-1",
            createdAt: new Date("2026-12-30T03:00:00.000Z")
          }
        ])
      },
      auditLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "audit-self",
            action: "expense_claim.reimbursement.payment.record",
            businessType: "expense_claim",
            businessId: "ec-visible-mine",
            actorUserId: "user-1", // self-triggered
            createdAt: new Date("2026-12-30T04:30:00.000Z")
          },
          {
            id: "audit-stranger",
            action: "expense_claim.reimbursement.payment.record",
            businessType: "expense_claim",
            businessId: "ec-stranger",
            actorUserId: "cashier-1",
            createdAt: new Date("2026-12-30T04:20:00.000Z")
          },
          {
            id: "audit-revoked-proj",
            action: "expense_claim.reimbursement.payment.record",
            businessType: "expense_claim",
            businessId: "ec-revoked",
            actorUserId: "cashier-1",
            createdAt: new Date("2026-12-30T04:10:00.000Z")
          },
          {
            id: "audit-reimbursement-mine",
            action: "expense_claim.reimbursement.payment.record",
            businessType: "expense_claim",
            businessId: "ec-visible-mine",
            actorUserId: "cashier-1",
            createdAt: new Date("2026-12-30T04:08:00.000Z")
          },
          {
            id: "audit-incidental-mine",
            action: "incidental_expense.payment.record",
            businessType: "incidental_expense",
            businessId: "ec-incidental-mine",
            actorUserId: "cashier-1",
            createdAt: new Date("2026-12-30T04:06:00.000Z")
          },
          {
            id: "audit-company-level-mine",
            action: "company_transfer.registered_execution",
            businessType: "company_transfer",
            businessId: "ct-mine",
            actorUserId: "cashier-1",
            createdAt: new Date("2026-12-30T04:05:00.000Z")
          }
        ])
      },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ec-self",
            code: "BX-SELF",
            claimType: "reimbursement",
            reason: "自审报销",
            projectId: "proj-visible",
            applicantUserId: "user-1",
            handledByUserId: "user-1"
          },
          {
            id: "ec-revoked",
            code: "BX-REVOKED",
            claimType: "reimbursement",
            reason: "已撤权项目报销",
            projectId: "proj-revoked",
            applicantUserId: "user-1",
            handledByUserId: "user-1"
          },
          {
            id: "ec-visible-mine",
            code: "BX-MINE",
            claimType: "reimbursement",
            reason: "差旅费报销",
            projectId: "proj-visible",
            applicantUserId: "user-1",
            handledByUserId: "user-1"
          },
          {
            id: "ec-incidental-mine",
            code: "LX-MINE",
            claimType: "incidental_expense",
            reason: "现场临时机械台班费",
            projectId: "proj-visible",
            applicantUserId: "user-1",
            handledByUserId: "user-1"
          },
          {
            id: "ec-stranger",
            code: "BX-OTHER",
            claimType: "reimbursement",
            reason: "他人报销",
            projectId: "proj-visible",
            applicantUserId: "other-user",
            handledByUserId: "other-user"
          }
        ])
      },
      companyTransfer: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ct-mine",
            code: "HZ-009",
            reason: "公司日常调拨",
            sourceProjectId: null,
            applicantUserId: "user-1"
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: "cashier-1", name: "张出纳" }])
      }
    });

    const response = await buildMyNotifications({
      prisma: prisma as never,
      userId: "user-1",
      evaluatedAt: now,
      visibleProjectIds: ["proj-visible"],
      projectNameById: new Map([["proj-visible", "可见项目"]]),
      pending: [],
      noticeItems: []
    });

    expect(response.items.map((item) => item.id)).toEqual([
      "result-audit:audit-reimbursement-mine",
      "result-audit:audit-incidental-mine",
      "result-audit:audit-company-level-mine"
    ]);
    expect(response.items[0]).toMatchObject({
      category: "result",
      businessType: "expense_claim",
      businessCode: "BX-MINE",
      targetPath: "/费用与报销/ec-visible-mine",
      summary: "张出纳：财务已登记费用实付",
      actorName: "张出纳"
    });
    expect(response.items[1]).toMatchObject({
      category: "result",
      businessType: "incidental_expense",
      businessCode: "LX-MINE",
      targetPath: "/费用与报销/ec-incidental-mine",
      summary: "张出纳：财务已登记零星费用实付",
      actorName: "张出纳"
    });
    expect(response.items[2]).toMatchObject({
      category: "result",
      targetPath: "/公司互转台账?transferId=ct-mine",
      businessCode: "HZ-009",
      actorName: "张出纳"
    });
  });

  it("resolves approved project_fund_plan results via prisma.paymentPlan and scans 300 result AuditLogs", async () => {
    const prisma = makeEmptyPrisma({
      approvalInstance: {
        findMany: jest.fn().mockImplementation(async (args: { where: { status?: string } }) => {
          if (args.where.status === "approved") {
            return [
              {
                id: "inst-fund-plan-1",
                businessType: "project_fund_plan",
                businessId: "plan-1",
                updatedAt: new Date("2026-12-30T04:15:00.000Z")
              }
            ];
          }
          return [];
        })
      },
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            approvalInstanceId: "inst-fund-plan-1",
            actorUserId: "boss-1",
            createdAt: new Date("2026-12-30T04:16:00.000Z")
          }
        ])
      },
      paymentPlan: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "plan-1",
            code: "ZJJH-202612-01",
            title: "2026年12月东区项目资金计划",
            projectId: "proj-1",
            createdByUserId: "user-1",
            submittedByUserId: "user-1"
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: "boss-1", name: "王董事长" }])
      }
    });

    const response = await buildMyNotifications({
      prisma: prisma as never,
      userId: "user-1",
      evaluatedAt: now,
      visibleProjectIds: ["proj-1"],
      projectNameById: new Map([["proj-1", "东区项目"]]),
      pending: [],
      noticeItems: []
    });

    expect(prisma.paymentPlan.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ["plan-1"] } }
      })
    );
    expect(prisma.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 300
      })
    );
    expect(response.counts).toEqual({
      total: 1,
      reminder: 0,
      returned_or_voided: 0,
      overdue: 0,
      result: 1
    });
    expect(response.items[0]).toMatchObject({
      id: "approved:inst-fund-plan-1",
      category: "result",
      categoryLabel: "审批结果",
      businessType: "project_fund_plan",
      businessCode: "ZJJH-202612-01",
      title: "项目资金计划：2026年12月东区项目资金计划",
      projectName: "东区项目",
      actorName: "王董事长",
      targetPath: "/项目资金计划/plan-1"
    });
  });

  it("caches getMyNotifications in the dedicated notifications bucket and bypasses on { fresh: true } or invalidation", async () => {
    const prisma = makeEmptyPrisma();
    enableMeReadCacheForClient(prisma);
    const service = new MeService(prisma as never, {} as never);

    const readNoticesSpy = jest
      .spyOn(
        service as unknown as {
          readAuthorizedNotices: (...args: unknown[]) => Promise<unknown>;
        },
        "readAuthorizedNotices"
      )
      .mockResolvedValue({
        scopeFingerprint: "fp-1",
        evaluatedAt: now,
        scopes: [{ projectId: "proj-1", roleKeys: ["employee"] }],
        pending: [],
        noticeItems: []
      });
    jest
      .spyOn(
        service as unknown as {
          projectNames: (...args: unknown[]) => Promise<Map<string, string>>;
        },
        "projectNames"
      )
      .mockResolvedValue(new Map([["proj-1", "东区项目"]]));

    const first = await service.getMyNotifications("user-cache-1");
    expect(first.counts.total).toBe(0);
    expect(prisma.approvalInstance.findMany).toHaveBeenCalledTimes(1);
    expect(getMeCachedEntry(prisma, "notifications", "user-cache-1")).toBeDefined();

    // Cache hit does not re-query ApprovalInstance / AuditLog
    await service.getMyNotifications("user-cache-1");
    expect(prisma.approvalInstance.findMany).toHaveBeenCalledTimes(1);

    // Explicit { fresh: true } bypasses cache
    await service.getMyNotifications("user-cache-1", { fresh: true });
    expect(prisma.approvalInstance.findMany).toHaveBeenCalledTimes(2);
    expect(readNoticesSpy).toHaveBeenLastCalledWith("user-cache-1", { fresh: true });

    // invalidateMeReadCache clears notifications bucket for the user
    invalidateMeReadCache({ client: prisma, userId: "user-cache-1" });
    expect(getMeCachedEntry(prisma, "notifications", "user-cache-1")).toBeUndefined();
    await service.getMyNotifications("user-cache-1");
    expect(prisma.approvalInstance.findMany).toHaveBeenCalledTimes(3);
  });

  it("P1-7: notifies fund-plan initiator when child payment_request is executed and prevents duplicate '已停留' overdue prefixes", async () => {
    const prisma = makeEmptyPrisma({
      auditLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "audit-plan-pay-exec",
            action: "payment.execution.record",
            businessType: "payment_request",
            businessId: "pr-plan-child-1",
            actorUserId: "cashier-1",
            createdAt: new Date("2026-12-30T04:20:00.000Z")
          }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pr-plan-child-1",
            code: "FK-PLAN-01",
            projectId: "proj-1",
            contractId: null,
            paymentPlanId: "plan-owner-1",
            paymentMatter: "资金计划材料款"
          }
        ])
      },
      paymentPlan: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "plan-owner-1",
            createdByUserId: "user-plan-creator",
            submittedByUserId: "user-plan-creator"
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: "cashier-1", name: "张出纳" }])
      }
    });

    const response = await buildMyNotifications({
      prisma: prisma as never,
      userId: "user-plan-creator",
      evaluatedAt: now,
      visibleProjectIds: ["proj-1"],
      projectNameById: new Map([["proj-1", "东区项目"]]),
      pending: [
        {
          id: "overdue-already-prefixed",
          type: "approval",
          title: "超期付款审批",
          projectId: "proj-1",
          projectName: "东区项目",
          businessCode: "FK-01",
          amountText: "¥1,000.00",
          tone: "warning",
          currentNode: "财务主管审批",
          stayedText: "已停留 3 天",
          nextAction: "请审批",
          targetPath: "/付款管理/FK-01",
          overdue: true
        },
        {
          id: "overdue-recorded-prefix",
          type: "approval",
          title: "履约复核待办",
          projectId: "proj-1",
          projectName: "东区项目",
          businessCode: "FH-01",
          amountText: "¥2,000.00",
          tone: "warning",
          currentNode: "合同主管复核",
          stayedText: "登记于 2026-12-20",
          nextAction: "请复核",
          targetPath: "/合同工作台/专项核对",
          overdue: true
        },
        {
          id: "overdue-plain-duration",
          type: "approval",
          title: "无前缀超期待办",
          projectId: "proj-1",
          projectName: "东区项目",
          businessCode: "HT-01",
          amountText: "¥3,000.00",
          tone: "warning",
          currentNode: "总经理审批",
          stayedText: "2 天",
          nextAction: "请审批",
          targetPath: "/合同管理/HT-01",
          overdue: true
        }
      ],
      noticeItems: []
    });

    const planExecNotice = response.items.find((i) => i.id === "result-audit:audit-plan-pay-exec");
    expect(planExecNotice).toMatchObject({
      category: "result",
      businessType: "payment_request",
      businessCode: "FK-PLAN-01",
      targetPath: "/付款管理/FK-PLAN-01",
      summary: "张出纳：财务已登记实际付款"
    });
    expect(response.items.find((i) => i.id === "overdue:overdue-already-prefixed")?.summary).toBe(
      "财务主管审批 · 已停留 3 天"
    );
    expect(response.items.find((i) => i.id === "overdue:overdue-recorded-prefix")?.summary).toBe(
      "合同主管复核 · 登记于 2026-12-20"
    );
    expect(response.items.find((i) => i.id === "overdue:overdue-plain-duration")?.summary).toBe(
      "总经理审批 · 已停留 2 天"
    );
  });
});
