import { rejectedApprovalCorrectionWorkItems } from "./rejected-approval-work-items";

describe("rejectedApprovalCorrectionWorkItems", () => {
  const now = new Date("2026-12-08T08:30:00.000Z");

  function makePrisma(overrides: Record<string, unknown> = {}) {
    return {
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      contract: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementVersion: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurement: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      projectExpenseRequest: { findMany: jest.fn().mockResolvedValue([]) },
      companyTransfer: { findMany: jest.fn().mockResolvedValue([]) },
      fundExecutionCase: { findMany: jest.fn().mockResolvedValue([]) },
      ...overrides
    };
  }

  it("为费用报销、合同、付款等各类最新被驳回单据产出置顶红色待办，并带驳回人与驳回意见", async () => {
    const expenseRound = {
      id: "round-exp-1",
      applicantUserId: "user-applicant",
      flowType: "expense_claim.approve",
      businessType: "expense_claim",
      businessId: "claim-1",
      status: "returned",
      currentNodeIndex: 2,
      frozenNodes: [
        { name: "综合部主管", roleKeys: ["comprehensive_director"] },
        { name: "项目经理", roleKeys: ["project_manager"] },
        { name: "财务主管", roleKeys: ["finance_director"] }
      ],
      createdAt: new Date("2026-12-08T06:23:00.000Z"),
      updatedAt: new Date("2026-12-08T07:56:00.000Z")
    };
    const contractRound = {
      id: "round-con-1",
      applicantUserId: "user-applicant",
      flowType: "contract.approve",
      businessType: "contract_version",
      businessId: "ver-1",
      status: "returned_to_applicant",
      currentNodeIndex: 1,
      frozenNodes: [
        { name: "合同部主管", roleKeys: ["contract_director"] },
        { name: "董事长/总经理", roleKeys: ["chairman", "general_manager"] }
      ],
      createdAt: new Date("2026-12-08T05:00:00.000Z"),
      updatedAt: new Date("2026-12-08T07:10:00.000Z")
    };
    const paymentRound = {
      id: "round-pay-1",
      applicantUserId: "user-applicant",
      flowType: "payment.approve",
      businessType: "payment_request",
      businessId: "pay-1",
      status: "rejected",
      currentNodeIndex: 0,
      frozenNodes: [{ name: "财务主管", roleKeys: ["finance_director"] }],
      createdAt: new Date("2026-12-08T04:00:00.000Z"),
      updatedAt: new Date("2026-12-08T06:00:00.000Z")
    };

    const prisma = makePrisma({
      approvalInstance: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([expenseRound, contractRound, paymentRound])
          .mockResolvedValueOnce([expenseRound, contractRound, paymentRound])
      },
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "log-exp",
            approvalInstanceId: "round-exp-1",
            actorUserId: "user-finance",
            approvedRoleKey: "finance_director",
            action: "return_to_applicant",
            comment: "发票和报销金额不匹配，重新填，",
            metadata: null,
            createdAt: new Date("2026-12-08T07:56:21.000Z")
          },
          {
            id: "log-con",
            approvalInstanceId: "round-con-1",
            actorUserId: "user-chairman",
            approvedRoleKey: "chairman",
            action: "return_to_applicant",
            comment: "付款条款比例需调整",
            metadata: null,
            createdAt: new Date("2026-12-08T07:10:00.000Z")
          },
          {
            id: "log-pay",
            approvalInstanceId: "round-pay-1",
            actorUserId: "user-finance",
            approvedRoleKey: "finance_director",
            action: "reject",
            comment: "收款账号核对不通过",
            metadata: null,
            createdAt: new Date("2026-12-08T06:00:00.000Z")
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "user-finance", name: "桂丽" },
          { id: "user-chairman", name: "杨济旭" }
        ])
      },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "claim-1",
            code: "BX-20261208-002",
            claimType: "reimbursement",
            status: "draft",
            projectId: "proj-1",
            reason: "一标零星材料",
            handledByUserId: "user-applicant",
            applicantUserId: "user-applicant",
            requestedAmountCents: 30800n
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "ver-1", contractId: "con-1", status: "draft", amountCents: 1200000n }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "con-1", projectId: "proj-1", code: "HT-2026-001", temporaryCode: null, name: "混凝土采购合同" }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pay-1",
            code: "FK-2026-009",
            projectId: "proj-1",
            contractId: "con-1",
            status: "rejected",
            requestedAmountCents: 500000n
          }
        ])
      }
    });

    const items = await rejectedApprovalCorrectionWorkItems(
      prisma as never,
      "user-applicant",
      new Map([["proj-1", "草海一标"]]),
      now
    );

    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({
      id: "rejected-approval:round-exp-1",
      type: "draft",
      actionGroup: "supplement",
      tone: "danger",
      businessCode: "BX-20261208-002",
      title: "【已驳回】费用报销：一标零星材料",
      currentNode: "财务主管·桂丽已驳回：发票和报销金额不匹配，重新填，",
      targetPath: "/费用与报销/claim-1"
    });
    expect(items[1]).toMatchObject({
      id: "rejected-approval:round-con-1",
      tone: "danger",
      businessCode: "HT-2026-001",
      currentNode: "董事长/总经理·杨济旭已驳回：付款条款比例需调整",
      targetPath: "/合同管理/HT-2026-001"
    });
    expect(items[2]).toMatchObject({
      id: "rejected-approval:round-pay-1",
      tone: "danger",
      businessCode: "FK-2026-009",
      currentNode: "财务主管·桂丽已驳回：收款账号核对不通过",
      targetPath: "/付款管理/FK-2026-009"
    });
  });

  it("申请人重新提交产生新一轮审批后，旧驳回待办立即自动消失", async () => {
    const oldRejected = {
      id: "round-old",
      applicantUserId: "user-applicant",
      flowType: "expense_claim.approve",
      businessType: "expense_claim",
      businessId: "claim-1",
      status: "returned",
      currentNodeIndex: 2,
      frozenNodes: [],
      createdAt: new Date("2026-12-08T06:00:00.000Z"),
      updatedAt: new Date("2026-12-08T07:00:00.000Z")
    };
    const newerActive = {
      id: "round-new",
      flowType: "expense_claim.approve",
      businessType: "expense_claim",
      businessId: "claim-1",
      createdAt: new Date("2026-12-08T08:00:00.000Z")
    };
    const prisma = makePrisma({
      approvalInstance: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([oldRejected])
          .mockResolvedValueOnce([newerActive, oldRejected])
      }
    });

    const items = await rejectedApprovalCorrectionWorkItems(
      prisma as never,
      "user-applicant",
      new Map(),
      now
    );

    expect(items).toEqual([]);
  });
});
