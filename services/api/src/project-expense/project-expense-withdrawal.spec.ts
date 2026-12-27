import { ConflictException, ForbiddenException } from "@nestjs/common";
import { ProjectExpenseService } from "./project-expense.service";

interface WithdrawalInput {
  expectedExpenseUpdatedAt: string;
  expectedApprovalInstanceId: string;
  expectedNodeIndex: number;
  expectedApprovalUpdatedAt: string;
}

const expenseUpdatedAt = new Date("2026-07-31T01:00:00.000Z");
const approvalUpdatedAt = new Date("2026-07-31T01:00:01.000Z");

function withdrawalInput(
  overrides: Partial<WithdrawalInput> = {}
): WithdrawalInput {
  return {
    expectedExpenseUpdatedAt: expenseUpdatedAt.toISOString(),
    expectedApprovalInstanceId: "approval-instance-1",
    expectedNodeIndex: 0,
    expectedApprovalUpdatedAt: approvalUpdatedAt.toISOString(),
    ...overrides
  };
}

function approvalInstance(
  overrides: Partial<{
    id: string;
    status: string;
    currentNodeIndex: number;
    frozenNodes: unknown;
    applicantUserId: string;
    updatedAt: Date;
  }> = {}
) {
  return {
    id: "approval-instance-1",
    status: "in_progress",
    currentNodeIndex: 0,
    frozenNodes: [
      {
        name: "项目经理",
        mode: "any",
        roleKeys: ["project_manager"]
      },
      {
        name: "财务总监",
        mode: "any",
        roleKeys: ["finance_director"]
      }
    ],
    applicantUserId: "applicant-1",
    updatedAt: approvalUpdatedAt,
    ...overrides
  };
}

function approvalDetailPrisma(
  instances: ReturnType<typeof approvalInstance>[],
  options: {
    applicantUserId?: string;
    hasUsedFinancingQuota?: boolean;
  } = {}
) {
  return {
    projectExpenseRequest: {
      findFirst: jest.fn().mockResolvedValue({
        id: "expense-1",
        projectId: "project-1",
        code: "ZC-2026-001",
        expenseType: "reimbursement",
        expenseSubtype: "reimbursement",
        paymentSubject: "建工智管",
        reason: "现场费用报销",
        requestedAmountCents: 50_000n,
        approvedAmountCents: null,
        paidAmountCents: 0n,
        applicantUserId: options.applicantUserId ?? "applicant-1",
        status: "approval_pending",
        updatedAt: expenseUpdatedAt
      })
    },
    approvalInstance: {
      findFirst: jest.fn().mockResolvedValue(instances[0] ?? null),
      findMany: jest.fn().mockResolvedValue(instances)
    },
    approvalActionLog: {
      findMany: jest.fn().mockResolvedValue([])
    },
    projectExpenseFinancingQuotaUsage: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          options.hasUsedFinancingQuota ? { id: "used-usage-1" } : null
        )
    },
    user: {
      findUnique: jest.fn().mockResolvedValue({
        id: "applicant-1",
        isActive: true
      }),
      findMany: jest.fn().mockResolvedValue([])
    },
    userPosition: {
      findMany: jest.fn().mockResolvedValue([])
    },
    projectMember: {
      findMany: jest.fn().mockResolvedValue([])
    },
    position: {
      findMany: jest.fn().mockResolvedValue([])
    }
  };
}

function withdrawalServiceFixture(
  options: {
    applicantUserId?: string;
    approvedAmountCents?: bigint | null;
    paidAmountCents?: bigint;
    instances?: ReturnType<typeof approvalInstance>[];
    financingUsages?: Array<{
      amountCents: bigint;
      status: "occupied" | "used";
    }>;
  } = {}
) {
  const request = {
    id: "expense-1",
    projectId: "project-1",
    code: "ZC-2026-001",
    expenseType: "reimbursement",
    status: "approval_pending",
    requestedAmountCents: 50_000n,
    approvedAmountCents: options.approvedAmountCents ?? null,
    paidAmountCents: options.paidAmountCents ?? 0n,
    applicantUserId: options.applicantUserId ?? "applicant-1",
    purchaseExecutedAt: null,
    receiptConfirmedAt: null,
    updatedAt: expenseUpdatedAt
  };
  const instances =
    options.instances ?? [approvalInstance()];
  const tx = {
    $queryRaw: jest
      .fn()
      .mockResolvedValueOnce([request])
      .mockResolvedValueOnce(instances),
    projectExpenseRequest: {
      update: jest.fn().mockResolvedValue({
        ...request,
        status: "draft"
      })
    },
    approvalInstance: {
      update: jest.fn()
    },
    approvalActionLog: {
      create: jest.fn()
    },
    projectExpenseFinancingQuotaUsage: {
      findMany: jest
        .fn()
        .mockResolvedValue(options.financingUsages ?? [])
    }
  };
  const prisma = {
    $transaction: jest.fn(
      async (callback: (client: typeof tx) => unknown) =>
        callback(tx)
    )
  };
  const audit = { record: jest.fn() };
  const service = new ProjectExpenseService(
    prisma as never,
    audit as never
  );
  const withdraw = (input: WithdrawalInput, actorUserId = "applicant-1") =>
    (
      service as unknown as {
        withdrawApproval(
          projectId: string,
          expenseRequestId: string,
          actorUserId: string,
          input: WithdrawalInput
        ): Promise<unknown>;
      }
    ).withdrawApproval(
      "project-1",
      "expense-1",
      actorUserId,
      input
    );
  return { audit, prisma, service, tx, withdraw };
}

describe("ProjectExpenseService withdrawal authority", () => {
  it("publishes withdraw with four authoritative coordinates only for one exact in-progress instance", async () => {
    const prisma = approvalDetailPrisma([approvalInstance()]);
    const service = new ProjectExpenseService(prisma as never);

    const detail = await service.getApprovalDetail(
      "project-1",
      "expense-1",
      "applicant-1"
    );

    expect(prisma.approvalInstance.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          businessType: "project_expense_request",
          businessId: "expense-1",
          flowType: "project_expense.approve",
          status: "in_progress"
        }
      })
    );
    expect(
      detail.availableActions.filter((action) => action.key === "withdraw")
    ).toEqual([
      expect.objectContaining({ key: "withdraw", enabled: true })
    ]);
    expect(detail).toHaveProperty("withdrawalContext", {
      expectedExpenseUpdatedAt: expenseUpdatedAt.toISOString(),
      expectedApprovalInstanceId: "approval-instance-1",
      expectedNodeIndex: 0,
      expectedApprovalUpdatedAt: approvalUpdatedAt.toISOString()
    });
  });

  it("hides withdraw and blocks withdrawalContext once first approver has approved", async () => {
    const prisma = approvalDetailPrisma([approvalInstance({ currentNodeIndex: 1 })]);
    const service = new ProjectExpenseService(prisma as never);

    const detail = await service.getApprovalDetail(
      "project-1",
      "expense-1",
      "applicant-1"
    );

    expect(
      detail.availableActions.filter((action) => action.key === "withdraw")
    ).toEqual([]);
    expect(detail).toHaveProperty("withdrawalContext", null);
    expect(detail.blockedReasons).toContain(
      "已有审批人同意，当前不可自行撤回，请联系后续审批人退回"
    );
  });

  it.each([
    ["missing", []],
    [
      "duplicate",
      [
        approvalInstance(),
        approvalInstance({
          id: "approval-instance-2",
          updatedAt: new Date("2026-07-31T01:00:02.000Z")
        })
      ]
    ]
  ])(
    "fails closed when the in-progress approval instance is %s",
    async (_name, instances) => {
      const prisma = approvalDetailPrisma(instances);
      const service = new ProjectExpenseService(prisma as never);

      const detail = await service.getApprovalDetail(
        "project-1",
        "expense-1",
        "applicant-1"
      );

      expect(
        detail.availableActions.filter((action) => action.key === "withdraw")
      ).toEqual([]);
      expect(detail).toHaveProperty("withdrawalContext", null);
    }
  );

  it("does not publish withdraw when request and approval applicants disagree", async () => {
    const prisma = approvalDetailPrisma([
      approvalInstance({ applicantUserId: "other-applicant" })
    ]);
    const service = new ProjectExpenseService(prisma as never);

    const detail = await service.getApprovalDetail(
      "project-1",
      "expense-1",
      "applicant-1"
    );

    expect(
      detail.availableActions.filter((action) => action.key === "withdraw")
    ).toEqual([]);
    expect(detail).toHaveProperty("withdrawalContext", null);
  });

  it("does not publish withdraw when financing quota has already been used", async () => {
    const prisma = approvalDetailPrisma(
      [approvalInstance()],
      { hasUsedFinancingQuota: true }
    );
    const service = new ProjectExpenseService(prisma as never);

    const detail = await service.getApprovalDetail(
      "project-1",
      "expense-1",
      "applicant-1"
    );

    expect(
      detail.availableActions.filter((action) => action.key === "withdraw")
    ).toEqual([]);
    expect(detail).toHaveProperty("withdrawalContext", null);
    expect(detail.blockedReasons).toContain(
      "已有实付资金占用的项目支出不能撤回"
    );
  });

  it("does not query financing usage before detail authorization succeeds", async () => {
    const prisma = approvalDetailPrisma(
      [approvalInstance()],
      { applicantUserId: "other-applicant" }
    );
    const service = new ProjectExpenseService(prisma as never);

    await expect(
      service.getApprovalDetail(
        "project-1",
        "expense-1",
        "unauthorized-user"
      )
    ).rejects.toThrow("无权查看该项目支出审批详情");
    expect(
      prisma.projectExpenseFinancingQuotaUsage.findFirst
    ).not.toHaveBeenCalled();
  });

  it("checks applicant ownership before exposing withdrawal CAS facts", async () => {
    const { tx, withdraw } = withdrawalServiceFixture({
      applicantUserId: "other-applicant"
    });

    await expect(
      withdraw(
        withdrawalInput({
          expectedApprovalInstanceId: "forged-instance",
          expectedNodeIndex: 99
        })
      )
    ).rejects.toThrow("只有项目支出申请人可以撤回");
    expect(tx.projectExpenseRequest.update).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
  });

  it("rejects duplicate in-progress approval instances without any partial write", async () => {
    const { audit, tx, withdraw } = withdrawalServiceFixture({
      instances: [
        approvalInstance(),
        approvalInstance({
          id: "approval-instance-2",
          updatedAt: new Date("2026-07-31T01:00:02.000Z")
        })
      ]
    });

    await expect(withdraw(withdrawalInput())).rejects.toBeInstanceOf(
      ConflictException
    );
    expect(tx.projectExpenseRequest.update).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it.each([
    [
      "expense timestamp",
      withdrawalInput({
        expectedExpenseUpdatedAt: "2026-07-31T00:59:59.000Z"
      })
    ],
    [
      "approval id",
      withdrawalInput({
        expectedApprovalInstanceId: "approval-instance-old"
      })
    ],
    [
      "approval node",
      withdrawalInput({ expectedNodeIndex: 1 })
    ],
    [
      "approval timestamp",
      withdrawalInput({
        expectedApprovalUpdatedAt: "2026-07-31T00:59:59.000Z"
      })
    ]
  ])(
    "rejects stale %s coordinates without any partial write",
    async (_name, input) => {
      const { audit, tx, withdraw } =
        withdrawalServiceFixture();

      await expect(withdraw(input)).rejects.toBeInstanceOf(
        ConflictException
      );
      expect(tx.projectExpenseRequest.update).not.toHaveBeenCalled();
      expect(tx.approvalInstance.update).not.toHaveBeenCalled();
      expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    }
  );

  it.each([
    [
      "paid amount",
      { paidAmountCents: 1n },
      "已有实付的项目支出不能撤回"
    ],
    [
      "used financing quota",
      {
        financingUsages: [
          { amountCents: 1n, status: "used" as const }
        ]
      },
      "已有实付资金占用的项目支出不能撤回"
    ]
  ])(
    "fails closed for an approval-pending request with %s",
    async (_name, options, message) => {
      const { audit, tx, withdraw } =
        withdrawalServiceFixture(options);

      await expect(withdraw(withdrawalInput())).rejects.toThrow(
        message
      );
      expect(tx.projectExpenseRequest.update).not.toHaveBeenCalled();
      expect(tx.approvalInstance.update).not.toHaveBeenCalled();
      expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    }
  );

  it("withdraws the exact request and instance to draft while retaining action, funding, and audit facts", async () => {
    const { audit, tx, withdraw } =
      withdrawalServiceFixture();

    await expect(withdraw(withdrawalInput())).resolves.toEqual(
      expect.objectContaining({ status: "draft" })
    );

    expect(tx.projectExpenseRequest.update).toHaveBeenCalledWith({
      where: { id: "expense-1" },
      data: { status: "draft", approvedAmountCents: null }
    });
    expect(tx.approvalInstance.update).toHaveBeenCalledWith({
      where: { id: "approval-instance-1" },
      data: { status: "withdrawn" }
    });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: {
        approvalInstanceId: "approval-instance-1",
        action: "withdraw",
        actorUserId: "applicant-1"
      }
    });
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        actorUserId: "applicant-1",
        action: "project_expense.approval.withdraw",
        businessType: "project_expense_request",
        businessId: "expense-1",
        metadata: expect.objectContaining({
          projectId: "project-1",
          expectedExpenseUpdatedAt: expenseUpdatedAt.toISOString(),
          expectedApprovalInstanceId: "approval-instance-1",
          expectedNodeIndex: 0,
          expectedApprovalUpdatedAt: approvalUpdatedAt.toISOString()
        })
      })
    );
    const requestLockQuery = tx.$queryRaw.mock.calls[0]?.[0] as
      | { strings?: readonly string[] }
      | undefined;
    const requestLockSql =
      requestLockQuery?.strings?.join(" ") ?? "";
    const requestLockWhereSql = requestLockSql.split("WHERE")[1] ?? "";
    expect(requestLockWhereSql).toContain('"id" =');
    expect(requestLockWhereSql).not.toContain('"code" =');
  });

  it("clears approvedAmountCents when withdrawn before first approver approves", async () => {
    const { tx, withdraw } = withdrawalServiceFixture({
      approvedAmountCents: 42_000n
    });

    await withdraw(withdrawalInput());

    expect(tx.projectExpenseRequest.update).toHaveBeenCalledWith({
      where: { id: "expense-1" },
      data: { status: "draft", approvedAmountCents: null }
    });
  });

  it("rejects withdrawal after any approver has approved in the current round", async () => {
    const { audit, tx, withdraw } = withdrawalServiceFixture({
      instances: [approvalInstance({ currentNodeIndex: 1 })]
    });

    await expect(
      withdraw(withdrawalInput({ expectedNodeIndex: 1 }))
    ).rejects.toThrow("已有审批人同意，当前不可自行撤回，请联系后续审批人退回");
    expect(tx.projectExpenseRequest.update).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("exposes edit_draft, resubmit, and abandon_draft on draft detail for applicant/handler and blocks others", async () => {
    const prisma = approvalDetailPrisma([]);
    prisma.projectExpenseRequest.findFirst.mockResolvedValue({
      id: "expense-1",
      projectId: "project-1",
      code: "ZC-2026-001",
      expenseType: "reimbursement",
      expenseSubtype: "reimbursement",
      paymentSubject: "建工智管",
      reason: "撤回后修改草稿",
      paymentMethod: "bank_transfer",
      counterpartyName: "供应商A",
      counterpartyAccountName: "供应商A账户",
      counterpartyBankName: "建行",
      counterpartyBankAccount: "62220001",
      requestedAmountCents: 50_000n,
      approvedAmountCents: null,
      paidAmountCents: 0n,
      applicantUserId: "applicant-1",
      handlerUserId: "handler-1",
      status: "draft",
      updatedAt: expenseUpdatedAt
    });
    const service = new ProjectExpenseService(prisma as never);

    const detail = await service.getApprovalDetail("project-1", "expense-1", "handler-1");
    expect(detail.status).toBe("draft");
    expect(detail.draftContext).toEqual({
      expectedExpenseUpdatedAt: expenseUpdatedAt.toISOString(),
      paymentMethod: "bank_transfer",
      counterpartyName: "供应商A",
      counterpartyAccountName: "供应商A账户",
      counterpartyBankName: "建行",
      counterpartyBankAccount: "62220001"
    });
    expect(detail.availableActions.map((a) => a.key)).toEqual([
      "edit_draft",
      "resubmit",
      "abandon_draft"
    ]);
  });

  it("allows applicant/handler to edit draft, resubmit for new approval round, or abandon draft, while blocking non-owners", async () => {
    const baseDraft = {
      id: "expense-1",
      projectId: "project-1",
      code: "ZC-2026-001",
      expenseType: "reimbursement",
      expenseSubtype: "reimbursement",
      status: "draft",
      requestedAmountCents: 50_000n,
      approvedAmountCents: null,
      paidAmountCents: 0n,
      applicantUserId: "applicant-1",
      handlerUserId: "handler-1",
      purchaseExecutedAt: null,
      receiptConfirmedAt: null,
      updatedAt: expenseUpdatedAt
    };

    const makeDraftService = (rowOverrides: Record<string, unknown> = {}) => {
      const row = { ...baseDraft, ...rowOverrides };
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([row]),
        project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
        projectExpenseRequest: {
          update: jest.fn().mockImplementation(({ data }) =>
            Promise.resolve({ ...row, ...data })
          )
        },
        approvalInstance: {
          create: jest.fn().mockResolvedValue({ id: "approval-instance-2" })
        },
        approvalActionLog: {
          create: jest.fn().mockResolvedValue({ id: "log-resubmit-1" })
        },
        projectExpenseFinancingQuotaUsage: {
          findMany: jest.fn().mockResolvedValue([])
        }
      };
      const prisma = {
        $transaction: jest.fn((cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
      };
      const audit = { record: jest.fn() };
      const service = new ProjectExpenseService(prisma as never, audit as never);
      jest
        .spyOn(service as unknown as { freezeApprovalNodes: () => Promise<unknown[]> }, "freezeApprovalNodes")
        .mockResolvedValue([
          { name: "项目经理", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: [] }
        ]);
      return { service, tx, audit };
    };

    // Edit draft by handler succeeds
    const editFixture = makeDraftService();
    const edited = await editFixture.service.updateDraft("project-1", "expense-1", "handler-1", {
      expectedExpenseUpdatedAt: expenseUpdatedAt.toISOString(),
      paymentSubject: "更新后的付款主体",
      reason: "更新后的付款事由",
      requestedAmountCents: "68000",
      paymentMethod: "bank_transfer"
    });
    expect(edited).toEqual(
      expect.objectContaining({
        paymentSubject: "更新后的付款主体",
        requestedAmountCents: "68000"
      })
    );
    expect(editFixture.audit.record).toHaveBeenCalledWith(
      editFixture.tx,
      expect.objectContaining({ action: "project_expense.draft.update" })
    );

    // Edit draft by outsider fails with 403
    const outsiderFixture = makeDraftService();
    await expect(
      outsiderFixture.service.updateDraft("project-1", "expense-1", "outsider-1", {
        reason: "越权修改"
      })
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Resubmit draft opens a fresh approval round
    const resubmitFixture = makeDraftService();
    const resubmitted = await resubmitFixture.service.resubmitDraft(
      "project-1",
      "expense-1",
      "applicant-1",
      { expectedExpenseUpdatedAt: expenseUpdatedAt.toISOString() }
    );
    expect(resubmitted).toEqual(expect.objectContaining({ status: "approval_pending" }));
    expect(resubmitFixture.tx.approvalInstance.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          businessType: "project_expense_request",
          businessId: "expense-1",
          status: "in_progress",
          currentNodeIndex: 0
        })
      })
    );
    expect(resubmitFixture.tx.approvalActionLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          approvalInstanceId: "approval-instance-2",
          action: "resubmit",
          actorUserId: "applicant-1"
        })
      })
    );

    // Abandon draft transitions to voided
    const abandonFixture = makeDraftService();
    const abandoned = await abandonFixture.service.abandonDraft(
      "project-1",
      "expense-1",
      "applicant-1",
      { expectedExpenseUpdatedAt: expenseUpdatedAt.toISOString(), reason: "不再需要支出" }
    );
    expect(abandoned).toEqual(
      expect.objectContaining({ status: "voided", voidReason: "不再需要支出" })
    );
    expect(abandonFixture.audit.record).toHaveBeenCalledWith(
      abandonFixture.tx,
      expect.objectContaining({ action: "project_expense.draft.abandon" })
    );

    // Non-owner cannot resubmit or abandon
    await expect(
      makeDraftService().service.resubmitDraft("project-1", "expense-1", "outsider-1")
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      makeDraftService().service.abandonDraft("project-1", "expense-1", "outsider-1")
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("advertises edit_draft, resubmit, and abandon_draft in getActionCapability for both applicant and handler after withdrawal", async () => {
    const makeCapPrisma = () => ({
      projectExpenseRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "expense-draft-1",
          projectId: "project-1",
          expenseType: "other",
          expenseSubtype: null,
          status: "draft",
          applicantUserId: "applicant-1",
          handlerUserId: "handler-2",
          attachmentFileId: null,
          purchaseExecutedAt: null,
          receiptConfirmedAt: null,
          paidAmountCents: 0n,
          voidedAt: null
        })
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "u", isActive: true })
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([])
      },
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue(null)
      }
    });

    const applicantService = new ProjectExpenseService(makeCapPrisma() as never);
    const applicantCap = await applicantService.getActionCapability(
      "project-1",
      "expense-draft-1",
      "applicant-1"
    );
    expect(applicantCap.availableActions).toEqual(
      expect.arrayContaining(["edit_draft", "resubmit", "abandon_draft"])
    );

    const handlerService = new ProjectExpenseService(makeCapPrisma() as never);
    const handlerCap = await handlerService.getActionCapability(
      "project-1",
      "expense-draft-1",
      "handler-2"
    );
    expect(handlerCap.availableActions).toEqual(
      expect.arrayContaining(["edit_draft", "resubmit", "abandon_draft"])
    );

    const outsiderService = new ProjectExpenseService(makeCapPrisma() as never);
    await expect(
      outsiderService.getActionCapability("project-1", "expense-draft-1", "outsider-1")
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
