import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { TemporaryContractAdvanceService } from "./temporary-contract-advance.service";

describe("TemporaryContractAdvanceService RBAC & pagination (P1-9)", () => {
  function createFixture() {
    const prisma = {
      temporaryContractAdvance: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn()
      },
      project: { findMany: jest.fn().mockResolvedValue([]), findUnique: jest.fn() },
      user: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findFirst: jest.fn(), findMany: jest.fn() },
      fileObject: { findMany: jest.fn() }
    };
    const projectVisibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["project-a", "project-b"]),
      effectiveRoleKeysByProject: jest.fn(),
      effectiveRoleScopes: jest.fn()
    };
    const service = new TemporaryContractAdvanceService(
      prisma as never,
      { record: jest.fn() } as never,
      {} as never,
      {} as never,
      projectVisibility as never,
      {} as never,
      {} as never
    );
    return { service, prisma, projectVisibility };
  }

  it.each(["employee", "super_admin"] as const)(
    "blocks %s from listing temporary contract advances even on visible projects",
    async (role) => {
      const { service, prisma, projectVisibility } = createFixture();
      projectVisibility.effectiveRoleKeysByProject.mockResolvedValue(
        new Map([
          ["project-a", [role]],
          ["project-b", [role]]
        ])
      );

      const result = await service.list("actor-1");
      expect(result.items).toEqual([]);
      expect(result.summary.totalCount).toBe(0);
      expect(prisma.temporaryContractAdvance.findMany).not.toHaveBeenCalled();

      await expect(
        service.list("actor-1", { projectId: "project-a" })
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
  );

  it("filters list to readable projects only and enforces default/max take=200", async () => {
    const { service, prisma, projectVisibility } = createFixture();
    projectVisibility.effectiveRoleKeysByProject.mockResolvedValue(
      new Map([
        ["project-a", ["contract_staff"]],
        ["project-b", ["employee"]]
      ])
    );

    await service.list("staff-1", { limit: "9999" });

    expect(prisma.temporaryContractAdvance.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { projectId: { in: ["project-a"] } },
        take: 200
      })
    );

    await service.list("staff-1", { limit: "25" });
    expect(prisma.temporaryContractAdvance.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { projectId: { in: ["project-a"] } },
        take: 25
      })
    );

    await expect(
      service.list("staff-1", { projectId: "project-b" })
    ).rejects.toBeInstanceOf(ForbiddenException);

    await expect(
      service.list("staff-1", { limit: "0" })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each([
    { label: "employee", globalRoleKeys: ["employee"], projectRoleKeys: ["employee"] },
    { label: "super_admin", globalRoleKeys: ["super_admin"], projectRoleKeys: [] }
  ])(
    "blocks $label from reading temporary contract advance detail",
    async ({ globalRoleKeys, projectRoleKeys }) => {
      const { service, prisma, projectVisibility } = createFixture();
      prisma.temporaryContractAdvance.findFirst.mockResolvedValue({
        id: "adv-1",
        code: "TBF-001",
        projectId: "project-a",
        attachments: [],
        executions: [],
        contractConversions: [],
        refunds: [],
        expenseConversions: []
      });
      projectVisibility.effectiveRoleScopes.mockResolvedValue({
        globalRoleKeys,
        projectRoleKeys
      });

      await expect(service.detail("adv-1", "actor-1")).rejects.toBeInstanceOf(
        ForbiddenException
      );
      expect(prisma.approvalInstance.findFirst).not.toHaveBeenCalled();
      expect(prisma.fileObject.findMany).not.toHaveBeenCalled();
    }
  );

  it("blocks unauthorized/replayed calls on reviewApproval, recordExecution, recordRefund & reviewExpenseConversion before bcrypt", async () => {
    const now = new Date("2026-12-10T00:00:00.000Z");
    const preparePasswordConfirmation = jest.fn();
    const confirmPassword = jest.fn();
    const auth = { preparePasswordConfirmation, assertConfirmedPasswordInTransaction: jest.fn(), confirmPassword };
    const prisma = {
      temporaryContractAdvance: {
        findUnique: jest.fn().mockResolvedValue({
          id: "adv-1",
          projectId: "proj-1",
          status: "approval_pending",
          requestedAmountCents: 1000n,
          approvedAmountCents: 1000n,
          paidAmountCents: 0n,
          updatedAt: now
        })
      },
      temporaryContractAdvanceExecution: {
        findUnique: jest.fn().mockResolvedValue({
          id: "exec-1",
          temporaryAdvanceId: "adv-1",
          amountCents: 500n,
          paidAt: now
        })
      },
      temporaryContractAdvanceRefund: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      temporaryContractAdvanceExpenseConversion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "conv-1",
          temporaryAdvanceId: "adv-1",
          status: "approval_pending",
          updatedAt: now
        })
      },
      approvalInstance: {
        findUnique: jest.fn().mockResolvedValue({
          id: "app-1",
          businessType: "temporary_contract_advance",
          businessId: "adv-1",
          status: "in_progress",
          currentNodeIndex: 0,
          applicantUserId: "maker",
          updatedAt: now,
          frozenNodes: [{ roleKeys: ["chairman"], candidateUserIdsByRole: { chairman: ["chair-1"] } }]
        })
      },
      $transaction: jest.fn()
    };
    const projectVisibility = {
      effectiveRoleScopesInTransaction: jest.fn().mockResolvedValue({
        globalRoleKeys: ["employee"],
        projectRoleKeys: ["employee"]
      })
    };
    const service = new TemporaryContractAdvanceService(
      prisma as never,
      { record: jest.fn() } as never,
      {} as never,
      {} as never,
      projectVisibility as never,
      {} as never,
      auth as never
    );

    // 1. reviewApproval unauthorized -> 403 before bcrypt
    await expect(
      service.reviewApproval("adv-1", "outsider", {
        decision: "approve",
        expectedUpdatedAt: now.toISOString(),
        expectedApprovalInstanceId: "app-1",
        expectedNodeIndex: 0,
        expectedApprovalUpdatedAt: now.toISOString(),
        confirmationPassword: "wrong"
      } as never)
    ).rejects.toBeInstanceOf(ForbiddenException);

    // 2. recordExecution idempotent replay -> returns early before bcrypt
    await expect(
      service.recordExecution("adv-1", "outsider", {
        idempotencyKey: "k-replay",
        amountCents: "500",
        paidAt: "2026-12-10",
        voucherFileId: "file-1",
        expectedUpdatedAt: now.toISOString(),
        confirmationPassword: "wrong"
      } as never)
    ).resolves.toMatchObject({ id: "exec-1", idempotent: true });

    // 3. recordExecution unauthorized (new key) -> 403 before bcrypt
    prisma.temporaryContractAdvanceExecution.findUnique.mockResolvedValueOnce(null);
    await expect(
      service.recordExecution("adv-1", "outsider", {
        idempotencyKey: "k-new",
        amountCents: "500",
        paidAt: "2026-12-10",
        voucherFileId: "file-1",
        expectedUpdatedAt: now.toISOString(),
        confirmationPassword: "wrong"
      } as never)
    ).rejects.toBeInstanceOf(ForbiddenException);

    // 4. recordRefund unauthorized -> 403 before bcrypt
    await expect(
      service.recordRefund("adv-1", "outsider", {
        idempotencyKey: "k-ref",
        executionId: "exec-1",
        amountCents: "500",
        receivedAt: "2026-12-10",
        voucherFileId: "file-2",
        expectedUpdatedAt: now.toISOString(),
        confirmationPassword: "wrong"
      } as never)
    ).rejects.toBeInstanceOf(ForbiddenException);

    // 5. reviewExpenseConversion unauthorized -> 403 before bcrypt
    prisma.approvalInstance.findUnique.mockResolvedValueOnce({
      id: "app-conv-1",
      businessType: "temporary_contract_advance_expense_conversion",
      businessId: "conv-1",
      status: "in_progress",
      currentNodeIndex: 0,
      applicantUserId: "maker",
      updatedAt: now,
      frozenNodes: [{ roleKeys: ["finance_director"], candidateUserIdsByRole: { finance_director: ["fin-1"] } }]
    });
    await expect(
      service.reviewExpenseConversion("adv-1", "conv-1", "outsider", {
        decision: "approve",
        expectedConversionUpdatedAt: now.toISOString(),
        expectedApprovalInstanceId: "app-conv-1",
        expectedNodeIndex: 0,
        expectedApprovalUpdatedAt: now.toISOString(),
        confirmationPassword: "wrong"
      } as never)
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(preparePasswordConfirmation).not.toHaveBeenCalled();
    expect(confirmPassword).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("blocks comprehensive_director (403) and finance_director without directorProxyReason (400) on recordExecution before password confirmation", async () => {
    const now = new Date("2026-12-10T00:00:00Z");
    const prisma = {
      temporaryContractAdvance: {
        findUnique: jest.fn().mockResolvedValue({
          id: "adv-1",
          code: "ZF-20261210-001",
          projectId: "proj-1",
          payerCompanyEntityId: "comp-1",
          status: "approved_pending_payment",
          approvedAmountCents: 1000n,
          requestedAmountCents: 1000n,
          paidAmountCents: 0n,
          updatedAt: now
        })
      },
      temporaryContractAdvanceExecution: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      $transaction: jest.fn()
    };
    const projectVisibility = {
      effectiveRoleScopesInTransaction: jest.fn()
    };
    const auth = {
      preparePasswordConfirmation: jest.fn(),
      confirmPassword: jest.fn()
    };
    const service = new TemporaryContractAdvanceService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      projectVisibility as never,
      {} as never,
      {} as never,
      auth as never
    );

    const basePayload = {
      idempotencyKey: "44444444-4444-4444-8444-444444444444",
      amountCents: "500",
      paidAt: "2026-12-10",
      voucherFileId: "file-1",
      expectedUpdatedAt: now.toISOString(),
      confirmationPassword: "Password123!"
    };

    projectVisibility.effectiveRoleScopesInTransaction.mockResolvedValueOnce({
      globalRoleKeys: ["comprehensive_director"],
      projectRoleKeys: []
    });
    await expect(
      service.recordExecution("adv-1", "keeper-1", basePayload as never)
    ).rejects.toBeInstanceOf(ForbiddenException);

    projectVisibility.effectiveRoleScopesInTransaction.mockResolvedValueOnce({
      globalRoleKeys: ["finance_director"],
      projectRoleKeys: []
    });
    await expect(
      service.recordExecution("adv-1", "director-1", basePayload as never)
    ).rejects.toThrow("财务主管代出纳办理对公实付必须填写代办原因（2-500字）");

    expect(auth.preparePasswordConfirmation).not.toHaveBeenCalled();
    expect(auth.confirmPassword).not.toHaveBeenCalled();
  });
});
