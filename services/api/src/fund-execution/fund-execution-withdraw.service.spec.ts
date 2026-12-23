import { ConflictException, ForbiddenException } from "@nestjs/common";
import { FundExecutionService } from "./fund-execution.service";

const CASE_ID = "case-withdraw-1";
const EXECUTION_ID = "exec-withdraw-1";
const APPROVAL_ID = "approval-withdraw-1";
const IDEMPOTENCY_KEY = "11111111-1111-4111-8111-111111111111";

function createWithdrawalFixture(options?: {
  submittedByUserId?: string;
  approvalApplicantUserId?: string;
  approvalStatus?: string;
  currentNodeIndex?: number;
  frozenNodes?: unknown;
  approveLogs?: Array<{ id: string; action: string }>;
}) {
  const submittedByUserId = options?.submittedByUserId ?? "user-initiator";
  const approvalApplicantUserId =
    options?.approvalApplicantUserId ?? submittedByUserId;
  const approvalStatus = options?.approvalStatus ?? "in_progress";
  const currentNodeIndex = options?.currentNodeIndex ?? 0;
  const frozenNodes = options?.frozenNodes ?? [
    { name: "财务主管", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: [] },
    { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"], approvedRoleKeys: [] }
  ];

  const createdCases: Array<Record<string, unknown>> = [];
  const createdSelections: Array<Record<string, unknown>> = [];
  const approvalUpdates: Array<Record<string, unknown>> = [];
  const actionLogs: Array<Record<string, unknown>> = [];
  const receipts: Array<Record<string, unknown>> = [];
  const audits: Array<Record<string, unknown>> = [];

  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    $executeRawUnsafe: jest.fn().mockResolvedValue(0),
    $queryRaw: jest.fn().mockImplementation((query: { strings?: readonly string[] }) => {
      const sql = (query.strings ?? []).join(" ");
      if (sql.includes('FROM "FundExecutionCase"') && sql.includes("FOR UPDATE")) {
        return Promise.resolve([
          {
            id: "case-row-rev-2",
            caseKey: CASE_ID,
            fundExecutionId: EXECUTION_ID,
            revision: 2,
            status: "submitted",
            reason: "待认领流水资金执行",
            approvalInstanceId: APPROVAL_ID,
            createdByUserId: "user-initiator",
            submittedByUserId,
            submittedAt: new Date("2026-12-23T08:00:00.000Z"),
            executionKind: "quarantine",
            direction: "inflow",
            amountCents: 100000n,
            currencyCode: "CNY"
          }
        ]);
      }
      if (sql.includes('FROM "ApprovalInstance"') && sql.includes("FOR UPDATE")) {
        return Promise.resolve([
          {
            id: APPROVAL_ID,
            status: approvalStatus,
            currentNodeIndex,
            frozenNodes,
            applicantUserId: approvalApplicantUserId,
            flowType: "fund_execution_case.approve",
            businessType: "fund_execution_case",
            businessId: CASE_ID
          }
        ]);
      }
      return Promise.resolve([]);
    }),
    fundExecutionCommandReceipt: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation(({ data }) => {
        receipts.push(data);
        return Promise.resolve(data);
      })
    },
    approvalActionLog: {
      findFirst: jest.fn().mockResolvedValue(options?.approveLogs?.[0] ?? null),
      create: jest.fn().mockImplementation(({ data }) => {
        actionLogs.push(data);
        return Promise.resolve({ id: "log-1", ...data });
      })
    },
    approvalInstance: {
      update: jest.fn().mockImplementation(({ where, data }) => {
        approvalUpdates.push({ where, data });
        return Promise.resolve({ id: where.id, ...data });
      })
    },
    fundExecutionCaseAxisSelection: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: "sel-1",
          fundExecutionCaseId: "case-row-rev-2",
          allocationLineNo: 1,
          axis: "payable",
          status: "applied",
          amountCents: 100000n,
          axisIdentity: "payable:1",
          optionSnapshot: { axis: "payable" },
          optionFingerprint: "a".repeat(64),
          consequencePlanSnapshot: [{ sequence: 1, amountCents: "100000" }],
          consequencePlanFingerprint: "b".repeat(64),
          originalAxisEffectId: null
        }
      ]),
      createMany: jest.fn().mockImplementation(({ data }) => {
        createdSelections.push(...data);
        return Promise.resolve({ count: data.length });
      })
    },
    fundExecutionCase: {
      create: jest.fn().mockImplementation(({ data }) => {
        createdCases.push(data);
        return Promise.resolve(data);
      })
    }
  };

  const prisma = {
    $transaction: jest.fn().mockImplementation((fn: (client: typeof tx) => Promise<unknown>) => fn(tx))
  };
  const audit = {
    record: jest.fn().mockImplementation((_tx, payload) => {
      audits.push(payload);
      return Promise.resolve();
    })
  };
  const service = new FundExecutionService(
    prisma as never,
    audit as never,
    {} as never,
    {} as never
  );

  return {
    service,
    createdCases,
    createdSelections,
    approvalUpdates,
    actionLogs,
    receipts,
    audits
  };
}

describe("FundExecutionService.withdrawCase", () => {
  const prevSecret = process.env.OPERATING_LEDGER_DB_WRITE_SECRET;
  beforeEach(() => {
    process.env.OPERATING_LEDGER_DB_WRITE_SECRET = "test-operating-ledger-secret";
  });
  afterAll(() => {
    if (prevSecret === undefined) {
      delete process.env.OPERATING_LEDGER_DB_WRITE_SECRET;
    } else {
      process.env.OPERATING_LEDGER_DB_WRITE_SECRET = prevSecret;
    }
  });
  it("withdraws submitted case back to draft revision for initiator before first approval", async () => {
    const fixture = createWithdrawalFixture();

    const response = await fixture.service.withdrawCase("user-initiator", {
      caseId: CASE_ID,
      expectedRevision: 2,
      idempotencyKey: IDEMPOTENCY_KEY,
      reason: "分类科目需重新核对"
    });

    expect(response).toEqual({
      caseId: CASE_ID,
      fundExecutionId: EXECUTION_ID,
      status: "draft",
      revision: 3,
      approvalInstanceId: null
    });
    expect(fixture.approvalUpdates).toEqual([
      { where: { id: APPROVAL_ID }, data: { status: "withdrawn" } }
    ]);
    expect(fixture.actionLogs).toEqual([
      expect.objectContaining({
        approvalInstanceId: APPROVAL_ID,
        action: "withdraw",
        actorUserId: "user-initiator",
        representedUserId: "user-initiator",
        comment: "分类科目需重新核对"
      })
    ]);
    expect(fixture.createdCases).toHaveLength(1);
    expect(fixture.createdCases[0]).toEqual(
      expect.objectContaining({
        caseKey: CASE_ID,
        revision: 3,
        status: "draft",
        auditAction: "withdraw_case",
        predecessorCaseId: "case-row-rev-2",
        returnedFromCaseId: null,
        approvalInstanceId: null,
        submittedByUserId: null,
        submittedAt: null,
        returnedByUserId: null,
        returnedAt: null,
        returnReason: "分类科目需重新核对",
        commandActorUserId: "user-initiator"
      })
    );
    expect(fixture.createdSelections).toHaveLength(1);
    expect(fixture.receipts).toHaveLength(1);
    expect(fixture.audits).toEqual([
      expect.objectContaining({
        action: "fund_execution.withdraw_case",
        businessType: "fund_execution_case",
        businessId: CASE_ID
      })
    ]);
  });

  it("forbids non-initiator from withdrawing the case", async () => {
    const fixture = createWithdrawalFixture({ submittedByUserId: "user-initiator" });

    await expect(
      fixture.service.withdrawCase("user-other", {
        caseId: CASE_ID,
        expectedRevision: 2,
        idempotencyKey: IDEMPOTENCY_KEY
      })
    ).rejects.toThrow(ForbiddenException);
    expect(fixture.approvalUpdates).toHaveLength(0);
    expect(fixture.createdCases).toHaveLength(0);
  });

  it("rejects withdrawal with 409 once first approver has approved or after return_to_previous", async () => {
    const fixture = createWithdrawalFixture({
      currentNodeIndex: 0,
      approveLogs: [{ id: "approve-log-1", action: "approve" }]
    });

    await expect(
      fixture.service.withdrawCase("user-initiator", {
        caseId: CASE_ID,
        expectedRevision: 2,
        idempotencyKey: IDEMPOTENCY_KEY
      })
    ).rejects.toThrow(ConflictException);
    expect(fixture.approvalUpdates).toHaveLength(0);
    expect(fixture.createdCases).toHaveLength(0);
  });

  it("reports canWithdrawApproval accurately in listCases before and after first approval", async () => {
    const makeListTx = (approveLogFound: boolean) => ({
      user: {
        findUnique: jest.fn().mockResolvedValue({ isActive: true }),
        findMany: jest.fn().mockResolvedValue([{ id: "user-initiator", name: "发起人" }])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([
          { position: { key: "finance_staff" } }
        ])
      },
      approvalDelegation: {
        findMany: jest.fn().mockResolvedValue([])
      },
      approvalActionLog: {
        findMany: jest
          .fn()
          .mockResolvedValue(
            approveLogFound
              ? [{ approvalInstanceId: APPROVAL_ID, action: "approve" }]
              : []
          )
      },
      $queryRaw: jest.fn().mockImplementation((query: { strings?: readonly string[] }) => {
        const sql = (query.strings ?? []).join(" ");
        if (sql.includes('FROM "UserPosition"')) {
          return Promise.resolve([{ key: "finance_staff" }]);
        }
        return Promise.resolve([
          {
            internalCaseId: "case-row-rev-2",
            caseId: CASE_ID,
            status: "submitted",
            auditAction: "submit_case",
            revision: 2,
            reason: "资金执行待审",
            executionKind: "quarantine",
            direction: "inflow",
            amountCents: 100000n,
            currencyCode: "CNY",
            occurredAt: new Date("2026-12-23T08:00:00.000Z"),
            approvalStatus: "in_progress",
            approvalInstanceId: APPROVAL_ID,
            approvalApplicantUserId: "user-initiator",
            approvalCurrentNodeIndex: 0,
            approvalFrozenNodes: [
              { name: "财务主管", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: [] }
            ],
            lastApprovalActorUserId: null,
            holderNameSnapshot: "测试公司",
            classificationLineCount: 1,
            createdByUserId: "user-initiator",
            submittedByUserId: "user-initiator",
            createdAt: new Date("2026-12-23T08:00:00.000Z")
          }
        ]);
      })
    });

    const prismaBefore = {
      $transaction: jest.fn().mockImplementation((fn: (client: unknown) => Promise<unknown>) =>
        fn(makeListTx(false))
      )
    };
    const serviceBefore = new FundExecutionService(
      prismaBefore as never,
      {} as never,
      {} as never,
      {} as never
    );
    const listBefore = await serviceBefore.listCases("user-initiator");
    expect(listBefore[0]?.canWithdrawApproval).toBe(true);
    expect(
      listBefore[0]?.actions.find((action) => action.key === "withdraw_case")?.enabled
    ).toBe(true);

    const listOther = await serviceBefore.listCases("user-other");
    expect(listOther[0]?.canWithdrawApproval).toBe(false);

    const prismaAfter = {
      $transaction: jest.fn().mockImplementation((fn: (client: unknown) => Promise<unknown>) =>
        fn(makeListTx(true))
      )
    };
    const serviceAfter = new FundExecutionService(
      prismaAfter as never,
      {} as never,
      {} as never,
      {} as never
    );
    const listAfter = await serviceAfter.listCases("user-initiator");
    expect(listAfter[0]?.canWithdrawApproval).toBe(false);
    expect(
      listAfter[0]?.actions.find((action) => action.key === "withdraw_case")?.enabled
    ).toBe(false);
  });
});
