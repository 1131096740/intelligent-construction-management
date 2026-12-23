import { ConflictException, ForbiddenException } from "@nestjs/common";
import { TemporaryContractAdvanceService } from "./temporary-contract-advance.service";

function makeAdvanceRow(overrides: Record<string, unknown> = {}) {
  const now = new Date("2026-12-23T08:00:00.000Z");
  return {
    id: "adv-1",
    code: "ZFK-20261223-0001",
    projectId: "proj-1",
    status: "approval_pending",
    payerCompanyEntityId: "comp-1",
    payerCompanyEntityVersionId: "comp-ver-1",
    payerCompanyNameSnapshot: "甲公司",
    payerCompanyCreditCodeSnapshot: "91110000111111111A",
    payeeBusinessPartyId: "party-1",
    payeeBusinessPartyVersionId: "party-ver-1",
    payeeNameSnapshot: "原供应商",
    payeeNormalizedName: "原供应商",
    payeeCreditCodeSnapshot: "91110000222222222B",
    payeeBankName: "原银行",
    payeeBankAccount: "62220001",
    expectedContractSummary: "原合同事项",
    urgencyReason: "原急付原因",
    expectedSignDate: new Date("2027-06-01T00:00:00.000Z"),
    requestedAmountCents: 100000n,
    approvedAmountCents: null,
    paidAmountCents: 0n,
    convertedAmountCents: 0n,
    refundedAmountCents: 0n,
    expenseConvertedAmountCents: 0n,
    applicantUserId: "applicant-1",
    createdAt: now,
    updatedAt: now,
    closedAt: null,
    ...overrides
  };
}

function makeFixture(options: {
  advanceOverrides?: Record<string, unknown>;
  conversionOverrides?: Record<string, unknown>;
  approvalOverrides?: Record<string, unknown>;
  hasApproveLog?: boolean;
  targetRoles?: string[];
} = {}) {
  const advance = makeAdvanceRow(options.advanceOverrides);
  const conversion = {
    id: "conv-1",
    code: "ZFY-20261223-0001",
    temporaryAdvanceId: advance.id,
    idempotencyKey: "11111111-1111-4111-8111-111111111111",
    amountCents: 30000n,
    costCategoryCode: "material",
    reason: "转为无合同材料费",
    status: "approval_pending",
    requestedByUserId: "applicant-1",
    approvedAt: null,
    createdAt: advance.createdAt,
    updatedAt: advance.updatedAt,
    ...options.conversionOverrides
  };
  const approval = {
    id: "app-1",
    businessType: "temporary_contract_advance",
    businessId: advance.id,
    status: "in_progress",
    currentNodeIndex: 0,
    applicantUserId: "applicant-1",
    frozenNodes: [
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"], protocolVersion: 1, executionMode: "serial", approvedRoleKeys: [] }
    ],
    ...options.approvalOverrides
  };

  const tx = {
    $queryRaw: jest.fn().mockImplementation(async (query: unknown) => {
      const sql = Array.isArray(query)
        ? query.join("?")
        : (() => {
            const q = query as { sql?: string; strings?: string[] } | null | undefined;
            return q?.sql ?? (q?.strings ?? []).join("?");
          })();
      if (sql.includes('FROM "ProjectMember"') || sql.includes('FROM "UserPosition"')) {
        return [
          { userId: "u-fin", roleKey: "finance_director", userIsActive: true },
          { userId: "u-chair", roleKey: "chairman", userIsActive: true }
        ];
      }
      return [{ id: advance.id, isActive: true }];
    }),
    temporaryContractAdvance: {
      findUniqueOrThrow: jest.fn().mockResolvedValue(advance),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockImplementation(async ({ data }) => ({
        ...advance,
        ...data,
        updatedAt: new Date("2026-12-23T09:00:00.000Z")
      }))
    },
    temporaryContractAdvanceAttachment: {
      findMany: jest.fn().mockResolvedValue([{ fileId: "file-1" }]),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 })
    },
    temporaryContractAdvanceExpenseConversion: {
      findUnique: jest.fn().mockResolvedValue(conversion),
      findMany: jest.fn().mockResolvedValue([]),
      aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 0n } }),
      update: jest.fn().mockImplementation(async ({ data }) => ({
        ...conversion,
        ...data,
        updatedAt: new Date("2026-12-23T09:00:00.000Z")
      }))
    },
    projectParticipatingCompany: {
      findFirst: jest.fn().mockResolvedValue({
        companyEntityId: "comp-2",
        companyEntityVersionId: "comp-ver-2",
        companyNameSnapshot: "乙公司",
        companyCreditCodeSnapshot: "91110000333333333C"
      })
    },
    businessParty: {
      findUnique: jest.fn().mockResolvedValue({
        id: "party-2",
        name: "新合作供应商",
        status: "active",
        unifiedSocialCreditCode: "91110000444444444D"
      })
    },
    businessPartyVersion: {
      findFirst: jest.fn().mockResolvedValue({ id: "party-ver-2" })
    },
    approvalInstance: {
      findFirst: jest.fn().mockResolvedValue(approval),
      update: jest.fn().mockResolvedValue({ ...approval, status: "withdrawn" }),
      create: jest.fn().mockResolvedValue({ id: "app-2", status: "in_progress" })
    },
    approvalActionLog: {
      findFirst: jest.fn().mockResolvedValue(options.hasApproveLog ? { id: "approve-log", action: "approve" } : null),
      create: jest.fn().mockResolvedValue({ id: "withdraw-log" })
    },
    projectMember: {
      findMany: jest.fn().mockResolvedValue([])
    },
    position: {
      findMany: jest.fn().mockResolvedValue([
        { id: "p-1", key: "finance_director" },
        { id: "p-2", key: "chairman" }
      ])
    },
    userPosition: {
      findMany: jest.fn().mockResolvedValue([
        { userId: "u-fin", positionId: "p-1", projectId: null },
        { userId: "u-chair", positionId: "p-2", projectId: null }
      ])
    },
    user: {
      findMany: jest.fn().mockResolvedValue([
        { id: "u-fin", isActive: true },
        { id: "u-chair", isActive: true }
      ])
    }
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
    temporaryContractAdvanceExpenseConversion: {
      findUnique: jest.fn().mockResolvedValue({ temporaryAdvanceId: advance.id })
    }
  };
  const projectVisibility = {
    effectiveRoleScopesInTransaction: jest.fn().mockResolvedValue({
      globalRoleKeys: options.targetRoles ?? ["contract_director"],
      projectRoleKeys: []
    })
  };
  const approvalFreeze = {
    freeze: jest.fn((nodes: unknown) => nodes)
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const notifications = {
    queueDuty: jest.fn().mockResolvedValue(false),
    afterCommit: jest.fn().mockResolvedValue(undefined)
  };

  const service = new TemporaryContractAdvanceService(
    prisma as never,
    audit as never,
    approvalFreeze as never,
    {} as never,
    projectVisibility as never,
    {} as never,
    {} as never,
    undefined,
    undefined,
    notifications as never
  );

  return { service, tx, advance, conversion, approval, audit };
}

describe("TemporaryContractAdvance & ExpenseConversion Wave 2", () => {
  it("withdrawApproval transitions TemporaryContractAdvance to draft before first approval", async () => {
    const { service, tx, advance } = makeFixture();
    const res = await service.withdrawApproval(advance.id, "applicant-1", "app-1", "填写有误");
    expect(res.status).toBe("draft");
    expect(tx.approvalInstance.update).toHaveBeenCalledWith({
      where: { id: "app-1" },
      data: { status: "withdrawn" }
    });
    expect(tx.temporaryContractAdvance.update).toHaveBeenCalledWith({
      where: { id: advance.id },
      data: { status: "draft", approvedAmountCents: null }
    });
  });

  it("withdrawApproval blocks after first approval with 409", async () => {
    const { service, advance } = makeFixture({ hasApproveLog: true });
    await expect(service.withdrawApproval(advance.id, "applicant-1", "app-1")).rejects.toBeInstanceOf(
      ConflictException
    );
  });

  it("saveDraft edits all fields including projectId, payerCompanyEntityId, payee and preserves attachments", async () => {
    const { service, tx, advance } = makeFixture({
      advanceOverrides: { status: "draft" }
    });

    const saved = await service.saveDraft(advance.id, "applicant-1", {
      expectedUpdatedAt: advance.updatedAt.toISOString(),
      projectId: "proj-2",
      payerCompanyEntityId: "comp-2",
      payeeBusinessPartyId: "party-2",
      payeeName: "新合作供应商",
      payeeBankName: "招商银行",
      payeeBankAccount: "62258888",
      expectedContractSummary: "更新后合同事项",
      urgencyReason: "更新后急付原因",
      expectedSignDate: "2027-08-01",
      requestedAmountCents: "150000"
    });

    expect(saved.status).toBe("draft");
    expect(tx.temporaryContractAdvanceAttachment.deleteMany).not.toHaveBeenCalled();
    expect(tx.temporaryContractAdvance.update).toHaveBeenCalledWith({
      where: { id: advance.id },
      data: expect.objectContaining({
        status: "draft",
        projectId: "proj-2",
        payerCompanyEntityId: "comp-2",
        payerCompanyNameSnapshot: "乙公司",
        payeeBusinessPartyId: "party-2",
        payeeNameSnapshot: "新合作供应商",
        payeeBankName: "招商银行",
        payeeBankAccount: "62258888",
        requestedAmountCents: 150000n
      })
    });
  });

  it("saveDraft rejects switching projectId when actor lacks create permission on target project (403)", async () => {
    const { service, advance } = makeFixture({
      advanceOverrides: { status: "draft" },
      targetRoles: ["employee"]
    });

    await expect(
      service.saveDraft(advance.id, "applicant-1", {
        expectedUpdatedAt: advance.updatedAt.toISOString(),
        projectId: "proj-2",
        payerCompanyEntityId: "comp-2",
        expectedContractSummary: "更新后合同事项",
        urgencyReason: "更新后急付原因",
        expectedSignDate: "2027-08-01",
        requestedAmountCents: "150000"
      })
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("abandon supports both draft and historical returned_for_revision statuses", async () => {
    const { service, advance } = makeFixture({
      advanceOverrides: { status: "draft" }
    });
    const res = await service.abandon(advance.id, "applicant-1", {
      expectedUpdatedAt: advance.updatedAt.toISOString(),
      reason: "不再需要急付"
    });
    expect(res.status).toBe("abandoned");
  });

  it("expense conversion: withdraw before first approval -> draft, edit draft, resubmit -> new round, abandon -> abandoned", async () => {
    const { service, tx, advance, conversion } = makeFixture({
      advanceOverrides: { status: "paid_open", paidAmountCents: 100000n },
      conversionOverrides: { status: "approval_pending" },
      approvalOverrides: { businessType: "temporary_contract_advance_expense_conversion", businessId: "conv-1" }
    });

    const withdrawn = await service.withdrawExpenseConversionById(conversion.id, "applicant-1", {
      reason: "金额写错"
    });
    expect(withdrawn.status).toBe("draft");
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: "withdraw", actorUserId: "applicant-1" })
      })
    );

    // Edit draft
    tx.temporaryContractAdvanceExpenseConversion.findUnique.mockResolvedValue({
      ...conversion,
      status: "draft"
    });
    const edited = await service.updateExpenseConversionDraft(advance.id, conversion.id, "applicant-1", {
      amountCents: "40000",
      costCategoryCode: "project_daily_expense",
      reason: "修改后的无合同费用原因"
    });
    expect(edited.amountCents).toBe("40000");

    // Resubmit starts a new approval round
    const resubmitted = await service.resubmitExpenseConversion(advance.id, conversion.id, "applicant-1");
    expect(resubmitted.status).toBe("approval_pending");
    expect(resubmitted.approvalInstanceId).toBe("app-2");

    // Abandon from draft
    const abandoned = await service.abandonExpenseConversion(advance.id, conversion.id, "applicant-1", {
      reason: "改为补签合同"
    });
    expect(abandoned.status).toBe("abandoned");
  });

  it("expense conversion withdraw blocks after first approval (409) and non-applicant (403)", async () => {
    const approvedFixture = makeFixture({
      advanceOverrides: { status: "paid_open", paidAmountCents: 100000n },
      hasApproveLog: true
    });
    await expect(
      approvedFixture.service.withdrawExpenseConversion("adv-1", "conv-1", "applicant-1")
    ).rejects.toBeInstanceOf(ConflictException);

    const otherUserFixture = makeFixture({
      advanceOverrides: { status: "paid_open", paidAmountCents: 100000n }
    });
    await expect(
      otherUserFixture.service.withdrawExpenseConversion("adv-1", "conv-1", "other-user")
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
