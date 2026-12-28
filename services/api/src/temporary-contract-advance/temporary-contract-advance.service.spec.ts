import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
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
        where: {
          projectId: { in: ["project-a"] },
          AND: [
            {
              OR: [
                { status: { notIn: ["draft", "returned_for_revision"] } },
                { applicantUserId: "staff-1" }
              ]
            }
          ]
        },
        take: 200
      })
    );

    await service.list("staff-1", { limit: "25" });
    expect(prisma.temporaryContractAdvance.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          projectId: { in: ["project-a"] },
          AND: [
            {
              OR: [
                { status: { notIn: ["draft", "returned_for_revision"] } },
                { applicantUserId: "staff-1" }
              ]
            }
          ]
        },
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

describe("TemporaryContractAdvanceService registered fund account linkage (P0-4)", () => {
  const dec = (value: string) => new Prisma.Decimal(value);

  function createFundLinkageFixture(options?: {
    accountKind?: "company" | "public_cash";
    scopeKey?: string;
    asOfDate?: string;
    balanceYuan?: string;
    sources?: Array<{
      id: string;
      lineNo: number;
      sourceStatus: string;
      sourceName: string | null;
      projectStatus: string;
      projectId: string | null;
      amountYuan: string;
    }>;
    globalRoleKeys?: string[];
    custodianUserId?: string;
    advanceStatus?: string;
    paidAmountCents?: bigint;
    existingExecution?: {
      id: string;
      temporaryAdvanceId: string;
      amountCents: bigint;
      paidAt: Date;
      accountId: string | null;
    };
  }) {
    const now = new Date("2026-12-10T00:00:00.000Z");
    const accountKind = options?.accountKind ?? "company";
    const scopeKey = options?.scopeKey ?? (accountKind === "public_cash" ? "public_cash" : "company:comp-1");
    const accountRow = {
      id: accountKind === "public_cash" ? "acc-cash" : "acc-comp-1",
      scopeKey,
      kind: accountKind,
      companyEntityId: accountKind === "public_cash" ? null : "comp-1",
      writeRevision: 3,
      company: accountKind === "public_cash" ? null : { id: "comp-1", isActive: true }
    };
    const sources = (options?.sources ?? [
      {
        id: "src-proj-1",
        lineNo: 1,
        sourceStatus: "known",
        sourceName: "项目自有回款",
        projectStatus: "project",
        projectId: "proj-1",
        amountYuan: "600.0000"
      },
      {
        id: "src-pending-1",
        lineNo: 2,
        sourceStatus: "pending",
        sourceName: null,
        projectStatus: "pending",
        projectId: null,
        amountYuan: "400.0000"
      }
    ]).map((source) => ({
      ...source,
      registrationId: "reg-v1",
      previousSourceBatchId: null,
      receivedTransferLineId: null,
      amountYuan: dec(source.amountYuan)
    }));
    const currentReg = {
      id: "reg-v1",
      accountId: accountRow.id,
      version: 1,
      kind: "opening",
      status: "confirmed",
      previousRegistrationId: null,
      approvalInstanceId: null,
      balanceYuan: dec(options?.balanceYuan ?? "1000.0000"),
      coveredExecutionIds: [],
      asOfDate: options?.asOfDate ?? "2026-12-10",
      sources
    };
    const advanceRow = {
      id: "adv-1",
      code: "ZF-20261210-001",
      projectId: "proj-1",
      payerCompanyEntityId: "comp-1",
      payeeNameSnapshot: "顺达机械租赁部",
      status: options?.advanceStatus ?? "approved_pending_payment",
      requestedAmountCents: 100000n,
      approvedAmountCents: 100000n,
      paidAmountCents: options?.paidAmountCents ?? 0n,
      convertedAmountCents: 0n,
      refundedAmountCents: 0n,
      expenseConvertedAmountCents: 0n,
      expectedSignDate: new Date("2026-12-30T00:00:00.000Z"),
      updatedAt: now
    };

    const createdRegistrations: Array<Record<string, unknown> & { id: string; balanceYuan: Prisma.Decimal }> = [];
    const createdSourceBatches: Array<{ previousSourceBatchId: string | null; amountYuan: Prisma.Decimal }> = [];
    const createdExecutions: Array<Record<string, unknown>> = [];
    const createdRefunds: Array<Record<string, unknown>> = [];

    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: advanceRow.id }]),
      temporaryContractAdvance: {
        findUnique: jest.fn().mockResolvedValue(advanceRow),
        findUniqueOrThrow: jest.fn().mockResolvedValue(advanceRow),
        update: jest.fn().mockResolvedValue(advanceRow)
      },
      temporaryContractAdvanceExecution: {
        findUnique: jest.fn().mockResolvedValue(null),
        count: jest.fn().mockResolvedValue(0),
        findFirst: jest.fn().mockResolvedValue(
          options?.existingExecution ?? {
            id: "exec-1",
            temporaryAdvanceId: "adv-1",
            amountCents: 80000n,
            paidAt: new Date("2026-12-11T00:00:00.000Z"),
            accountId: accountRow.id
          }
        ),
        create: jest.fn().mockImplementation(async ({ data }) => {
          createdExecutions.push(data);
          return data;
        })
      },
      projectFundingAllocation: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      temporaryContractAdvanceRefund: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockImplementation(async ({ data }) => {
          createdRefunds.push(data);
          return data;
        })
      },
      temporaryContractAdvanceExpenseConversion: {
        findMany: jest.fn().mockResolvedValue([])
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-voucher-1",
          uploadedByUserId: "actor-1",
          businessType: "temporary_contract_advance_voucher",
          deletedAt: null
        })
      },
      registeredFundAccount: {
        findUnique: jest.fn().mockImplementation(async ({ where }: { where: { scopeKey?: string; id?: string } }) => {
          if (where.scopeKey === accountRow.scopeKey || where.id === accountRow.id) {
            return accountRow;
          }
          return null;
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      publicCashCustody: {
        findUnique: jest.fn().mockResolvedValue({
          currentCustodianId: options?.custodianUserId ?? "keeper-1"
        })
      },
      fundAccountBalanceRegistration: {
        findFirst: jest.fn().mockImplementation(async ({ where }: { where?: { status?: string } }) => {
          if (where?.status === "pending_review") return null;
          return currentReg;
        }),
        findFirstOrThrow: jest.fn().mockResolvedValue(currentReg),
        findMany: jest.fn().mockResolvedValue([currentReg]),
        create: jest.fn().mockImplementation(async ({ data }) => {
          createdRegistrations.push(data);
          return data;
        })
      },
      fundAccountSourceBatch: {
        findMany: jest.fn().mockResolvedValue(sources),
        createMany: jest.fn().mockImplementation(async ({ data }) => {
          createdSourceBatches.push(...data);
          return { count: data.length };
        })
      },
      registeredPaymentFunding: {
        findMany: jest.fn().mockResolvedValue([])
      },
      registeredFundPaymentAllocation: {
        findMany: jest.fn().mockResolvedValue([])
      },
      registeredFundTransfer: {
        findMany: jest.fn().mockResolvedValue([])
      },
      registeredFundTransferLine: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };

    const prisma = {
      ...tx,
      $transaction: jest.fn().mockImplementation(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx))
    };
    const projectVisibility = {
      effectiveRoleScopesInTransaction: jest.fn().mockResolvedValue({
        globalRoleKeys: options?.globalRoleKeys ?? ["finance_staff"],
        projectRoleKeys: []
      })
    };
    const projectFunding = {
      lockFundingContext: jest.fn().mockResolvedValue(undefined),
      allocateExecution: jest.fn().mockResolvedValue(undefined),
      reverseExecution: jest.fn().mockResolvedValue(undefined)
    };
    const operatingSources = {
      appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue(undefined)
    };
    const auth = {
      preparePasswordConfirmation: jest.fn().mockResolvedValue({ passwordHash: "hashed-pw" }),
      assertConfirmedPasswordInTransaction: jest.fn().mockResolvedValue(undefined),
      confirmPassword: jest.fn().mockResolvedValue(undefined)
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };

    const service = new TemporaryContractAdvanceService(
      prisma as never,
      audit as never,
      {} as never,
      {} as never,
      projectVisibility as never,
      projectFunding as never,
      operatingSources as never,
      auth as never
    );

    return {
      service,
      now,
      tx,
      prisma,
      projectFunding,
      operatingSources,
      projectVisibility,
      auth,
      audit,
      createdRegistrations,
      createdSourceBatches,
      createdExecutions,
      createdRefunds
    };
  }

  it("扣减登记公司资金账户（优先项目专款再统筹池），保留 asOfDate，并写入 temporary_contract_advance_payment 登记", async () => {
    const fixture = createFundLinkageFixture({
      asOfDate: "2026-12-10",
      balanceYuan: "1000.0000"
    });

    const result = await fixture.service.recordExecution("adv-1", "actor-1", {
      idempotencyKey: "11111111-1111-4111-8111-111111111111",
      amountCents: "80000",
      paidAt: "2026-12-11",
      voucherFileId: "file-voucher-1",
      expectedUpdatedAt: fixture.now.toISOString(),
      confirmationPassword: "Password123!"
    } as never);

    expect(result.idempotent).toBe(false);
    expect(fixture.createdRegistrations).toHaveLength(1);
    expect(fixture.createdRegistrations[0]).toMatchObject({
      kind: "temporary_contract_advance_payment",
      status: "confirmed",
      accountId: "acc-comp-1",
      previousRegistrationId: "reg-v1",
      version: 2,
      asOfDate: "2026-12-10"
    });
    expect(fixture.createdRegistrations[0].balanceYuan.toFixed(4)).toBe("200.0000");

    // 600 from project batch (reduced to 0) + 200 from pending pool (reduced from 400 to 200)
    expect(fixture.createdSourceBatches.map((b) => [b.previousSourceBatchId, b.amountYuan.toFixed(4)])).toEqual([
      ["src-proj-1", "0.0000"],
      ["src-pending-1", "200.0000"]
    ]);

    expect(fixture.createdExecutions).toHaveLength(1);
    expect(fixture.createdExecutions[0]).toMatchObject({
      accountId: "acc-comp-1",
      fundRegistrationId: fixture.createdRegistrations[0].id,
      openingTreatment: "not_included"
    });
    expect(fixture.projectFunding.lockFundingContext).not.toHaveBeenCalled();
    expect(fixture.projectFunding.allocateExecution).not.toHaveBeenCalled();
    expect(fixture.operatingSources.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenCalledTimes(1);
  });

  it("三态日期防错：晚于核对日拦截 included_in_opening，早于核对日拦截 not_included 且 included_in_opening 不扣实时余额", async () => {
    const afterFixture = createFundLinkageFixture({ asOfDate: "2026-12-10" });
    await expect(
      afterFixture.service.recordExecution("adv-1", "actor-1", {
        idempotencyKey: "22222222-2222-4222-8222-222222222222",
        amountCents: "50000",
        paidAt: "2026-12-11",
        openingTreatment: "included_in_opening",
        voucherFileId: "file-voucher-1",
        expectedUpdatedAt: afterFixture.now.toISOString(),
        confirmationPassword: "Password123!"
      } as never)
    ).rejects.toThrow("晚于该资金账户最近核对日期");
    expect(afterFixture.createdRegistrations).toHaveLength(0);

    const beforeBlocked = createFundLinkageFixture({ asOfDate: "2026-12-10" });
    await expect(
      beforeBlocked.service.recordExecution("adv-1", "actor-1", {
        idempotencyKey: "33333333-3333-4333-8333-333333333333",
        amountCents: "50000",
        paidAt: "2026-12-09",
        openingTreatment: "not_included",
        voucherFileId: "file-voucher-1",
        expectedUpdatedAt: beforeBlocked.now.toISOString(),
        confirmationPassword: "Password123!"
      } as never)
    ).rejects.toThrow("早于该资金账户最近核对日期");

    const beforeAllowed = createFundLinkageFixture({ asOfDate: "2026-12-10" });
    await beforeAllowed.service.recordExecution("adv-1", "actor-1", {
      idempotencyKey: "44444444-4444-4444-8444-444444444444",
      amountCents: "50000",
      paidAt: "2026-12-09",
      voucherFileId: "file-voucher-1",
      expectedUpdatedAt: beforeAllowed.now.toISOString(),
      confirmationPassword: "Password123!"
    } as never);
    expect(beforeAllowed.createdRegistrations).toHaveLength(0);
    expect(beforeAllowed.createdExecutions[0]).toMatchObject({
      accountId: "acc-comp-1",
      openingTreatment: "included_in_opening"
    });
    expect(beforeAllowed.createdExecutions[0].fundRegistrationId ?? null).toBeNull();
    expect(beforeAllowed.projectFunding.lockFundingContext).not.toHaveBeenCalled();
    expect(beforeAllowed.projectFunding.allocateExecution).not.toHaveBeenCalled();
  });

  it("公共现金暂付款：允许当前公共现金保管人办理并扣减公共现金账户，拦截财务人员操作公共现金", async () => {
    const financeBlocked = createFundLinkageFixture({
      accountKind: "public_cash",
      scopeKey: "public_cash",
      globalRoleKeys: ["finance_staff"],
      custodianUserId: "keeper-1"
    });
    await expect(
      financeBlocked.service.recordExecution("adv-1", "finance-1", {
        idempotencyKey: "55555555-5555-4555-8555-555555555555",
        scopeKey: "public_cash",
        amountCents: "30000",
        paidAt: "2026-12-11",
        voucherFileId: "file-voucher-1",
        expectedUpdatedAt: financeBlocked.now.toISOString(),
        confirmationPassword: "Password123!"
      } as never)
    ).rejects.toBeInstanceOf(ForbiddenException);

    const keeperAllowed = createFundLinkageFixture({
      accountKind: "public_cash",
      scopeKey: "public_cash",
      globalRoleKeys: ["comprehensive_director"],
      custodianUserId: "actor-1"
    });
    await keeperAllowed.service.recordExecution("adv-1", "actor-1", {
      idempotencyKey: "66666666-6666-4666-8666-666666666666",
      scopeKey: "public_cash",
      amountCents: "30000",
      paidAt: "2026-12-11",
      voucherFileId: "file-voucher-1",
      expectedUpdatedAt: keeperAllowed.now.toISOString(),
      confirmationPassword: "Password123!"
    } as never);
    expect(keeperAllowed.createdRegistrations).toHaveLength(1);
    expect(keeperAllowed.createdRegistrations[0]).toMatchObject({
      kind: "temporary_contract_advance_payment",
      accountId: "acc-cash"
    });
    expect(keeperAllowed.createdRegistrations[0].balanceYuan.toFixed(4)).toBe("700.0000");
  });

  it("暂付款退款回补资金账户余额（保留 asOfDate），并拦截早于核对日的退款防重", async () => {
    const blocked = createFundLinkageFixture({
      asOfDate: "2026-12-12",
      advanceStatus: "paid_pending_closure",
      paidAmountCents: 80000n,
      existingExecution: {
        id: "exec-1",
        temporaryAdvanceId: "adv-1",
        amountCents: 80000n,
        paidAt: new Date("2026-12-09T00:00:00.000Z"),
        accountId: "acc-comp-1"
      }
    });
    await expect(
      blocked.service.recordRefund("adv-1", "actor-1", {
        idempotencyKey: "77777777-7777-4777-8777-777777777777",
        executionId: "exec-1",
        amountCents: "30000",
        receivedAt: "2026-12-11",
        voucherFileId: "file-voucher-1",
        reason: "未签合同退回",
        expectedUpdatedAt: blocked.now.toISOString(),
        confirmationPassword: "Password123!"
      } as never)
    ).rejects.toThrow("早于该资金账户最近余额核对日期");

    const allowed = createFundLinkageFixture({
      asOfDate: "2026-12-10",
      balanceYuan: "200.0000",
      advanceStatus: "paid_pending_closure",
      paidAmountCents: 80000n
    });
    await allowed.service.recordRefund("adv-1", "actor-1", {
      idempotencyKey: "88888888-8888-4888-8888-888888888888",
      executionId: "exec-1",
      amountCents: "30000",
      receivedAt: "2026-12-12",
      voucherFileId: "file-voucher-1",
      reason: "对方协商取消退款",
      expectedUpdatedAt: allowed.now.toISOString(),
      confirmationPassword: "Password123!"
    } as never);
    expect(allowed.createdRegistrations).toHaveLength(1);
    expect(allowed.createdRegistrations[0]).toMatchObject({
      kind: "temporary_contract_advance_refund",
      accountId: "acc-comp-1",
      asOfDate: "2026-12-10"
    });
    expect(allowed.createdRegistrations[0].balanceYuan.toFixed(4)).toBe("500.0000");
    expect(allowed.createdRefunds[0]).toMatchObject({
      accountId: "acc-comp-1",
      fundRegistrationId: allowed.createdRegistrations[0].id
    });
    expect(allowed.projectFunding.lockFundingContext).not.toHaveBeenCalled();
    expect(allowed.projectFunding.reverseExecution).not.toHaveBeenCalled();
  });

  it("旧项目无 RegisteredFundAccount 时仍走旧版 projectFunding.lockFundingContext / allocateExecution 与 reverseExecution", async () => {
    const legacyExecFixture = createFundLinkageFixture({
      asOfDate: "2026-12-10",
      balanceYuan: "1000.0000"
    });
    legacyExecFixture.tx.registeredFundAccount.findUnique.mockResolvedValue(null);

    await legacyExecFixture.service.recordExecution("adv-1", "actor-1", {
      idempotencyKey: "12121212-1212-4121-8121-121212121212",
      amountCents: "50000",
      paidAt: "2026-12-11",
      voucherFileId: "file-voucher-1",
      expectedUpdatedAt: legacyExecFixture.now.toISOString(),
      confirmationPassword: "Password123!"
    } as never);

    expect(legacyExecFixture.createdRegistrations).toHaveLength(0);
    expect(legacyExecFixture.createdExecutions[0].accountId).toBeUndefined();
    expect(legacyExecFixture.projectFunding.lockFundingContext).toHaveBeenCalledWith(
      legacyExecFixture.tx,
      "proj-1"
    );
    expect(legacyExecFixture.projectFunding.allocateExecution).toHaveBeenCalledTimes(1);
    expect(legacyExecFixture.projectFunding.allocateExecution).toHaveBeenCalledWith(
      legacyExecFixture.tx,
      expect.objectContaining({
        projectId: "proj-1",
        executionType: "temporary_contract_advance_execution",
        businessId: "adv-1",
        amountCents: 50000n
      })
    );

    const legacyRefundFixture = createFundLinkageFixture({
      advanceStatus: "paid_open",
      paidAmountCents: 50000n,
      existingExecution: {
        id: "exec-legacy-1",
        temporaryAdvanceId: "adv-1",
        amountCents: 50000n,
        paidAt: new Date("2026-12-11T00:00:00.000Z"),
        accountId: null
      }
    });
    legacyRefundFixture.tx.registeredFundAccount.findUnique.mockResolvedValue(null);

    await legacyRefundFixture.service.recordRefund("adv-1", "actor-1", {
      idempotencyKey: "13131313-1313-4131-8131-131313131313",
      executionId: "exec-legacy-1",
      amountCents: "20000",
      receivedAt: "2026-12-12",
      voucherFileId: "file-voucher-1",
      reason: "旧项目无登记账户退款",
      expectedUpdatedAt: legacyRefundFixture.now.toISOString(),
      confirmationPassword: "Password123!"
    } as never);

    expect(legacyRefundFixture.createdRegistrations).toHaveLength(0);
    expect(legacyRefundFixture.projectFunding.lockFundingContext).toHaveBeenCalledWith(
      legacyRefundFixture.tx,
      "proj-1"
    );
    expect(legacyRefundFixture.projectFunding.reverseExecution).toHaveBeenCalledTimes(1);
    expect(legacyRefundFixture.projectFunding.reverseExecution).toHaveBeenCalledWith(
      legacyRefundFixture.tx,
      expect.objectContaining({
        projectId: "proj-1",
        executionType: "temporary_contract_advance_execution",
        executionId: "exec-legacy-1",
        amountCents: 20000n
      })
    );
  });

  it("历史双记实付（既有 accountId 又有旧 ProjectFundingAllocation debit）退款时同时回补登记账户与回冲 reverseExecution", async () => {
    const dualFixture = createFundLinkageFixture({
      asOfDate: "2026-12-10",
      balanceYuan: "200.0000",
      advanceStatus: "paid_open",
      paidAmountCents: 80000n,
      existingExecution: {
        id: "exec-dual-1",
        temporaryAdvanceId: "adv-1",
        amountCents: 80000n,
        paidAt: new Date("2026-12-11T00:00:00.000Z"),
        accountId: "acc-comp-1"
      }
    });
    dualFixture.tx.projectFundingAllocation.findFirst.mockResolvedValue({ id: "pfa-orig-1" });

    await dualFixture.service.recordRefund("adv-1", "actor-1", {
      idempotencyKey: "14141414-1414-4141-8141-141414141414",
      executionId: "exec-dual-1",
      amountCents: "30000",
      receivedAt: "2026-12-12",
      voucherFileId: "file-voucher-1",
      reason: "历史双记实付退款回冲",
      expectedUpdatedAt: dualFixture.now.toISOString(),
      confirmationPassword: "Password123!"
    } as never);

    expect(dualFixture.tx.projectFundingAllocation.findFirst).toHaveBeenCalledWith({
      where: {
        projectId: "proj-1",
        executionType: "temporary_contract_advance_execution",
        executionId: "exec-dual-1",
        direction: "debit",
        reversalKey: "original"
      },
      select: { id: true }
    });
    expect(dualFixture.createdRegistrations).toHaveLength(1);
    expect(dualFixture.createdRegistrations[0].balanceYuan.toFixed(4)).toBe("500.0000");
    expect(dualFixture.projectFunding.lockFundingContext).toHaveBeenCalledWith(
      dualFixture.tx,
      "proj-1"
    );
    expect(dualFixture.projectFunding.reverseExecution).toHaveBeenCalledTimes(1);
    expect(dualFixture.projectFunding.reverseExecution).toHaveBeenCalledWith(
      dualFixture.tx,
      expect.objectContaining({
        projectId: "proj-1",
        executionType: "temporary_contract_advance_execution",
        executionId: "exec-dual-1",
        amountCents: 30000n
      })
    );
  });

  it("supports open_unsettled view alias, rejects cross-counterparty contract binding, and records actual paying company snapshot", async () => {
    // 1. Cross-company execution records actual fundAccount.company snapshot
    const crossFixture = createFundLinkageFixture({
      asOfDate: "2026-12-10",
      balanceYuan: "1000.0000"
    });
    crossFixture.tx.registeredFundAccount.findUnique.mockResolvedValue({
      id: "acc-comp-2",
      scopeKey: "company:company-2",
      kind: "company",
      companyEntityId: "company-2",
      writeRevision: 1,
      company: {
        id: "company-2",
        name: "实际扣款关联公司",
        unifiedSocialCreditCode: "913100000000000099",
        isActive: true
      }
    });
    await crossFixture.service.recordExecution("adv-1", "actor-1", {
      idempotencyKey: "99999999-9999-4999-8999-999999999999",
      amountCents: "50000",
      paidAt: "2026-12-11",
      accountScopeKey: "company:company-2",
      voucherFileId: "file-voucher-1",
      expectedUpdatedAt: crossFixture.now.toISOString(),
      confirmationPassword: "Password123!"
    } as never);
    expect(crossFixture.createdExecutions[0]).toMatchObject({
      companyEntityIdSnapshot: "company-2",
      companyEntityNameSnapshot: "实际扣款关联公司",
      companyEntityCreditCodeSnapshot: "913100000000000099"
    });

    // 2. bindToContract blocks binding advance for Payee A to contract with Counterparty B
    const bindFixture = createFundLinkageFixture({
      advanceStatus: "paid_open",
      paidAmountCents: 80000n,
      globalRoleKeys: ["contract_director"]
    });
    const baseAdvance = await bindFixture.tx.temporaryContractAdvance.findUnique();
    const advanceWithPayee = {
      ...baseAdvance,
      payeeNormalizedName: "顺达机械租赁部",
      payeeBusinessPartyId: "bp-shunda",
      payeeCreditCodeSnapshot: "91000000000000000A"
    };
    bindFixture.tx.temporaryContractAdvance.findUnique.mockResolvedValue(advanceWithPayee);
    bindFixture.tx.temporaryContractAdvance.findUniqueOrThrow.mockResolvedValue(advanceWithPayee);
    Object.assign(bindFixture.tx, {
      $executeRaw: jest.fn().mockResolvedValue(1),
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "c-other",
          projectId: "proj-1",
          code: "HT-OTHER",
          name: "乙供应商合同",
          counterparty: "另一家完全不同的供应商",
          voidedAt: null
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "cv-other",
          contractId: "c-other",
          status: "effective",
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: "comp-1",
          amountCents: 500_000n,
          amountLimitType: "capped"
        })
      },
      contractPartySnapshot: {
        findFirst: jest.fn().mockResolvedValue({
          businessPartyVersionId: "bpv-other",
          snapshot: { name: "另一家完全不同的供应商", unifiedSocialCreditCode: "91000000000000000B" }
        })
      },
      businessPartyVersion: {
        findUnique: jest.fn().mockResolvedValue({ businessPartyId: "bp-other" })
      },
      temporaryContractAdvanceContractConversion: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn()
      },
      temporaryContractAdvanceExpenseConversion: {
        findMany: jest.fn().mockResolvedValue([]),
        aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 0n } })
      }
    });
    await expect(
      bindFixture.service.bindToContract("adv-1", "actor-1", {
        idempotencyKey: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        contractId: "c-other",
        contractVersionId: "cv-other",
        amountCents: "50000",
        note: "尝试错挂",
        expectedUpdatedAt: bindFixture.now.toISOString()
      } as never)
    ).rejects.toThrow("收款方（相对方）与原暂付款收款方不一致");

    // 3. list() treats open_unsettled identically to open
    const listPrisma = {
      project: { findMany: jest.fn().mockResolvedValue([{ id: "proj-1", code: "P1", name: "项目一" }]) },
      temporaryContractAdvance: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "adv-open",
            code: "ZFK-OPEN",
            projectId: "proj-1",
            status: "paid_pending_closure",
            requestedAmountCents: 10_000n,
            approvedAmountCents: 10_000n,
            paidAmountCents: 10_000n,
            convertedAmountCents: 0n,
            refundedAmountCents: 0n,
            expenseConvertedAmountCents: 0n,
            payeeNameSnapshot: "甲供应商",
            payerCompanyEntityId: "company-1",
            payerCompanyNameSnapshot: "我方公司",
            expectedContractSummary: "待补签",
            expectedSignDate: new Date("2026-12-30T00:00:00.000Z"),
            applicantUserId: "u-1",
            expenseConversions: [],
            createdAt: new Date("2026-12-01T00:00:00.000Z"),
            updatedAt: new Date("2026-12-01T00:00:00.000Z")
          },
          {
            id: "adv-closed",
            code: "ZFK-CLOSED",
            projectId: "proj-1",
            status: "closed",
            requestedAmountCents: 10_000n,
            approvedAmountCents: 10_000n,
            paidAmountCents: 10_000n,
            convertedAmountCents: 10_000n,
            refundedAmountCents: 0n,
            expenseConvertedAmountCents: 0n,
            payeeNameSnapshot: "甲供应商",
            payerCompanyEntityId: "company-1",
            payerCompanyNameSnapshot: "我方公司",
            expectedContractSummary: "已闭环",
            expectedSignDate: new Date("2026-12-30T00:00:00.000Z"),
            applicantUserId: "u-1",
            expenseConversions: [],
            createdAt: new Date("2026-12-01T00:00:00.000Z"),
            updatedAt: new Date("2026-12-01T00:00:00.000Z")
          }
        ])
      },
      temporaryContractAdvanceExpenseConversion: {
        groupBy: jest.fn().mockResolvedValue([])
      },
      user: { findMany: jest.fn().mockResolvedValue([{ id: "u-1", name: "经办人" }]) }
    };
    const listVisibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleKeysByProject: jest.fn().mockResolvedValue(new Map([["proj-1", ["contract_director"]]]))
    };
    const listService = new TemporaryContractAdvanceService(
      listPrisma as never,
      { record: jest.fn() } as never,
      {} as never,
      {} as never,
      listVisibility as never,
      {} as never,
      {} as never
    );
    const openResult = await listService.list("u-1", { view: "open_unsettled" });
    expect(openResult.items.map((item) => item.id)).toEqual(["adv-open"]);
  });

  it("rejects binding temporary advance to #682 Option A upward, v2 changed historical upward, and bridged change_supplement carrier", async () => {
    const buildBindFixture = (input: {
      contract: Record<string, unknown>;
      version: Record<string, unknown>;
      takeovers?: Array<{ contractId: string; contractVersionId: string }>;
      rootVersions?: Array<{ id: string; draftData: unknown }>;
    }) => {
      const fixture = createFundLinkageFixture({
        advanceStatus: "paid_open",
        paidAmountCents: 80_000n,
        globalRoleKeys: ["contract_director"]
      });
      const baseAdvance = {
        id: "adv-1",
        code: "ZFK-2026-001",
        projectId: "proj-1",
        status: "paid_open",
        requestedAmountCents: 80_000n,
        approvedAmountCents: 80_000n,
        paidAmountCents: 80_000n,
        convertedAmountCents: 0n,
        refundedAmountCents: 0n,
        expenseConvertedAmountCents: 0n,
        payerCompanyEntityId: "comp-1",
        payerCompanyNameSnapshot: "甲建工公司",
        payeeBusinessPartyId: "bp-1",
        payeeCreditCodeSnapshot: "910000000000000001",
        payeeNameSnapshot: "宏达建材有限公司",
        payeeNormalizedName: "宏达建材有限公司",
        expectedSignDate: new Date("2026-12-30T00:00:00.000Z"),
        updatedAt: fixture.now
      };
      fixture.tx.temporaryContractAdvance.findUnique.mockResolvedValue(baseAdvance);
      fixture.tx.temporaryContractAdvance.findUniqueOrThrow.mockResolvedValue(baseAdvance);
      Object.assign(fixture.tx, {
        $executeRaw: jest.fn().mockResolvedValue(1),
        contract: { findUnique: jest.fn().mockResolvedValue(input.contract) },
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue(input.version),
          findMany: jest.fn().mockResolvedValue(input.rootVersions ?? [])
        },
        contractTakeover: {
          findMany: jest.fn().mockResolvedValue(input.takeovers ?? [])
        },
        temporaryContractAdvanceContractConversion: {
          findUnique: jest.fn().mockResolvedValue(null),
          create: jest.fn()
        },
        temporaryContractAdvanceExpenseConversion: {
          findMany: jest.fn().mockResolvedValue([]),
          aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 0n } })
        }
      });
      return fixture;
    };

    // 1. #682 Option A historical upward contract
    const optAFixture = buildBindFixture({
      contract: {
        id: "c-up-a",
        projectId: "proj-1",
        code: "HT-UP-A",
        name: "历史对上总包合同",
        counterparty: "宏达建材有限公司",
        contractTypeKey: "construction_general",
        voidedAt: null
      },
      version: {
        id: "cv-up-a",
        contractId: "c-up-a",
        status: "effective",
        signingSubjectType: "our_company",
        companyEntityIdSnapshot: "comp-1",
        draftData: {
          historicalTakeover: true,
          relationship: "upward",
          historicalUpwardAuthority: { companyEntityId: "comp-1" }
        }
      }
    });
    await expect(
      optAFixture.service.bindToContract("adv-1", "actor-1", {
        idempotencyKey: "11111111-1111-4111-8111-111111111111",
        contractId: "c-up-a",
        contractVersionId: "cv-up-a",
        amountCents: "50000",
        expectedUpdatedAt: optAFixture.now.toISOString()
      } as never)
    ).rejects.toThrow("对上合同");

    // 2. v2 changed historical upward contract (wiped draftData on v2, upward flag on v1 takeover root)
    const v2Fixture = buildBindFixture({
      contract: {
        id: "c-up-v2",
        projectId: "proj-1",
        code: "HT-UP-V2",
        name: "变更后历史对上合同",
        counterparty: "宏达建材有限公司",
        contractTypeKey: "construction_general",
        voidedAt: null
      },
      version: {
        id: "cv-up-v2",
        contractId: "c-up-v2",
        versionNo: 2,
        status: "effective",
        signingSubjectType: "our_company",
        companyEntityIdSnapshot: "comp-1",
        draftData: {}
      },
      takeovers: [{ contractId: "c-up-v2", contractVersionId: "cv-up-v1" }],
      rootVersions: [
        {
          id: "cv-up-v1",
          draftData: {
            historicalTakeover: true,
            relationship: "upward",
            historicalUpwardAuthority: { companyEntityId: "comp-1" }
          }
        }
      ]
    });
    await expect(
      v2Fixture.service.bindToContract("adv-1", "actor-1", {
        idempotencyKey: "22222222-2222-4222-8222-222222222222",
        contractId: "c-up-v2",
        contractVersionId: "cv-up-v2",
        amountCents: "50000",
        expectedUpdatedAt: v2Fixture.now.toISOString()
      } as never)
    ).rejects.toThrow("对上合同");

    // 3. Bridged change_supplement carrier
    const bridgedFixture = buildBindFixture({
      contract: {
        id: "c-bridged",
        projectId: "proj-1",
        code: "HT-BC-1",
        name: "已并入原合同补充协议",
        counterparty: "宏达建材有限公司",
        contractTypeKey: "change_supplement",
        voidedAt: null
      },
      version: {
        id: "cv-bridged",
        contractId: "c-bridged",
        status: "effective",
        signingSubjectType: "our_company",
        companyEntityIdSnapshot: "comp-1",
        draftData: {
          simpleOriginalContractConvergence: {
            originalContractId: "c-valid",
            originalVersionId: "cv-valid",
            signedChangeId: "chg-1"
          }
        }
      }
    });
    await expect(
      bridgedFixture.service.bindToContract("adv-1", "actor-1", {
        idempotencyKey: "33333333-3333-4333-8333-333333333333",
        contractId: "c-bridged",
        contractVersionId: "cv-bridged",
        amountCents: "50000",
        expectedUpdatedAt: bridgedFixture.now.toISOString()
      } as never)
    ).rejects.toThrow("变更补充协议载体");
  });

  it("filters out #682 Option A upward, v2 changed historical upward, and bridged change_supplement carrier from bindable contract candidates", async () => {
    const versionFindMany = jest.fn(async (args: { where?: { id?: { in?: string[] } } }) => {
      if (args?.where?.id?.in) {
        return [
          {
            id: "cv-up-v1",
            draftData: {
              historicalTakeover: true,
              relationship: "upward",
              historicalUpwardAuthority: { companyEntityId: "comp-1" }
            }
          }
        ];
      }
      return [
        {
          id: "cv-valid",
          contractId: "c-valid",
          versionNo: 1,
          status: "effective",
          signingSubjectType: "our_company",
          draftData: {},
          changeType: null,
          templateSnapshot: null,
          amountCents: 200_000_00n,
          amountYuan: null,
          amountLimitType: "capped",
          settlementMode: "progress",
          companyEntityIdSnapshot: "comp-1",
          companyEntityNameSnapshot: "甲建工公司"
        },
        {
          id: "cv-up-a",
          contractId: "c-up-a",
          versionNo: 1,
          status: "effective",
          signingSubjectType: "our_company",
          draftData: {
            historicalTakeover: true,
            relationship: "upward",
            historicalUpwardAuthority: { companyEntityId: "comp-1" }
          },
          changeType: null,
          templateSnapshot: null,
          amountCents: 300_000_00n,
          amountYuan: null,
          amountLimitType: "capped",
          settlementMode: "progress",
          companyEntityIdSnapshot: "comp-1",
          companyEntityNameSnapshot: "甲建工公司"
        },
        {
          id: "cv-up-v2",
          contractId: "c-up-v2",
          versionNo: 2,
          status: "effective",
          signingSubjectType: "our_company",
          draftData: {},
          changeType: "major_change",
          templateSnapshot: null,
          amountCents: 350_000_00n,
          amountYuan: null,
          amountLimitType: "capped",
          settlementMode: "progress",
          companyEntityIdSnapshot: "comp-1",
          companyEntityNameSnapshot: "甲建工公司"
        },
        {
          id: "cv-bridged",
          contractId: "c-bridged",
          versionNo: 1,
          status: "effective",
          signingSubjectType: "our_company",
          draftData: {
            simpleOriginalContractConvergence: {
              originalContractId: "c-valid",
              originalVersionId: "cv-valid",
              signedChangeId: "chg-1"
            }
          },
          changeType: null,
          templateSnapshot: null,
          amountCents: 50_000_00n,
          amountYuan: null,
          amountLimitType: "capped",
          settlementMode: "progress",
          companyEntityIdSnapshot: "comp-1",
          companyEntityNameSnapshot: "甲建工公司"
        }
      ];
    });

    const prisma = {
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "c-valid",
            code: "HT-VALID",
            name: "正常下游分包合同",
            counterparty: "宏达建材有限公司",
            contractTypeKey: "labor_subcontract"
          },
          {
            id: "c-up-a",
            code: "HT-UP-A",
            name: "历史对上总包合同",
            counterparty: "宏达建材有限公司",
            contractTypeKey: "construction_general"
          },
          {
            id: "c-up-v2",
            code: "HT-UP-V2",
            name: "变更后历史对上合同",
            counterparty: "宏达建材有限公司",
            contractTypeKey: "construction_general"
          },
          {
            id: "c-bridged",
            code: "HT-BC-1",
            name: "已并入补充协议载体",
            counterparty: "宏达建材有限公司",
            contractTypeKey: "change_supplement"
          }
        ])
      },
      contractVersion: { findMany: versionFindMany },
      contractTakeover: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ contractId: "c-up-v2", contractVersionId: "cv-up-v1" }]),
        findFirst: jest.fn().mockResolvedValue(null)
      },
      contractPartySnapshot: { findMany: jest.fn().mockResolvedValue([]) },
      businessPartyVersion: { findMany: jest.fn().mockResolvedValue([]) },
      contractSignedChange: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
      temporaryContractAdvanceContractConversion: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const service = new TemporaryContractAdvanceService(
      prisma as never,
      { record: jest.fn() } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );

    const candidates = await (
      service as unknown as {
        loadBindableContractsForAdvance: (
          projectId: string,
          payerCompanyEntityId: string,
          counterparty?: {
            payeeBusinessPartyId?: string | null;
            payeeCreditCodeSnapshot?: string | null;
            payeeNormalizedName: string;
          }
        ) => Promise<Array<{ contractId: string; contractVersionId: string }>>;
      }
    ).loadBindableContractsForAdvance("proj-1", "comp-1", {
      payeeNormalizedName: "宏达建材有限公司"
    });

    expect(candidates.map((item) => item.contractId)).toEqual(["c-valid"]);
    expect(versionFindMany.mock.calls[0]?.[0]).toMatchObject({
      select: expect.objectContaining({
        draftData: true,
        changeType: true,
        templateSnapshot: true,
        signingSubjectType: true,
        status: true
      })
    });
  });
});

describe("TemporaryContractAdvanceService void approved unpaid & abandon compatibility", () => {
  function createAbandonFixture(options?: {
    status?: string;
    applicantUserId?: string;
    paidAmountCents?: bigint;
    convertedAmountCents?: bigint;
    refundedAmountCents?: bigint;
    expenseConvertedAmountCents?: bigint;
    executionCount?: number;
    globalRoleKeys?: string[];
    projectRoleKeys?: string[];
    actorActive?: boolean;
  }) {
    const now = new Date("2026-12-20T08:00:00.000Z");
    const advanceRow = {
      id: "adv-void-1",
      code: "ZFK-20261220-001",
      projectId: "proj-1",
      applicantUserId: options?.applicantUserId ?? "applicant-1",
      status: options?.status ?? "approved_pending_payment",
      requestedAmountCents: 500_000n,
      approvedAmountCents: 450_000n,
      paidAmountCents: options?.paidAmountCents ?? 0n,
      convertedAmountCents: options?.convertedAmountCents ?? 0n,
      refundedAmountCents: options?.refundedAmountCents ?? 0n,
      expenseConvertedAmountCents: options?.expenseConvertedAmountCents ?? 0n,
      updatedAt: now
    };
    const updatedCalls: Array<Record<string, unknown>> = [];
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: advanceRow.id }]),
      user: {
        findUnique: jest
          .fn()
          .mockResolvedValue(
            options?.actorActive === false ? { isActive: false } : { isActive: true }
          )
      },
      temporaryContractAdvance: {
        findUnique: jest.fn().mockResolvedValue(advanceRow),
        findUniqueOrThrow: jest.fn().mockResolvedValue(advanceRow),
        update: jest.fn().mockImplementation(async ({ data }) => {
          updatedCalls.push(data);
          return { ...advanceRow, ...data };
        })
      },
      temporaryContractAdvanceExecution: {
        count: jest.fn().mockResolvedValue(options?.executionCount ?? 0)
      }
    };
    const prisma = {
      ...tx,
      $transaction: jest
        .fn()
        .mockImplementation(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx))
    };
    const projectVisibility = {
      effectiveRoleScopesInTransaction: jest.fn().mockResolvedValue({
        globalRoleKeys: options?.globalRoleKeys ?? [],
        projectRoleKeys: options?.projectRoleKeys ?? []
      })
    };
    const auth = {
      preparePasswordConfirmation: jest.fn().mockResolvedValue({ passwordHash: "hashed-pw" }),
      assertConfirmedPasswordInTransaction: jest.fn().mockResolvedValue(undefined),
      confirmPassword: jest.fn().mockResolvedValue(undefined)
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const approvalForms = { tryRefreshLatestForBusiness: jest.fn().mockResolvedValue(undefined) };

    const service = new TemporaryContractAdvanceService(
      prisma as never,
      audit as never,
      {} as never,
      {} as never,
      projectVisibility as never,
      {} as never,
      {} as never,
      auth as never,
      undefined,
      undefined,
      approvalForms as never
    );

    return { service, now, tx, prisma, auth, audit, approvalForms, updatedCalls, advanceRow };
  }

  it.each([
    {
      label: "财务主管（finance_director）",
      actorUserId: "u-fin-dir",
      globalRoleKeys: ["finance_director"],
      projectRoleKeys: [],
      actedAsApplicant: false
    },
    {
      label: "出纳（finance_staff 全局）",
      actorUserId: "u-cashier",
      globalRoleKeys: ["finance_staff"],
      projectRoleKeys: [],
      actedAsApplicant: false
    },
    {
      label: "出纳（finance_staff 本项目）",
      actorUserId: "u-proj-cashier",
      globalRoleKeys: [],
      projectRoleKeys: ["finance_staff"],
      actedAsApplicant: false
    },
    {
      label: "综合部主管（comprehensive_director）",
      actorUserId: "u-comp-dir",
      globalRoleKeys: ["comprehensive_director"],
      projectRoleKeys: [],
      actedAsApplicant: false
    },
    {
      label: "原申请人（applicantUserId，即使岗位仅为项目经理/合同员）",
      actorUserId: "applicant-1",
      globalRoleKeys: [],
      projectRoleKeys: ["project_manager"],
      actedAsApplicant: true
    }
  ])(
    "允许 $label 作废已审批未实付急付单，校验原始登录密码并写入 temporary_contract_advance.void_approved 审计",
    async ({ actorUserId, globalRoleKeys, projectRoleKeys, actedAsApplicant }) => {
      const fixture = createAbandonFixture({
        globalRoleKeys,
        projectRoleKeys
      });
      const rawPasswordWithSpace = "  KeepExactPass123! ";

      const result = await fixture.service.abandon("adv-void-1", actorUserId, {
        expectedUpdatedAt: fixture.now.toISOString(),
        reason: "  重复提交且未打款，作废处理  ",
        confirmationPassword: rawPasswordWithSpace
      });

      expect(result).toEqual({
        id: "adv-void-1",
        code: "ZFK-20261220-001",
        status: "abandoned"
      });
      expect(fixture.updatedCalls).toEqual([{ status: "abandoned" }]);
      expect(fixture.auth.preparePasswordConfirmation).toHaveBeenCalledWith(
        actorUserId,
        rawPasswordWithSpace
      );
      expect(fixture.auth.assertConfirmedPasswordInTransaction).toHaveBeenCalledWith(
        fixture.tx,
        actorUserId,
        "hashed-pw"
      );
      expect(fixture.audit.record).toHaveBeenCalledWith(fixture.tx, {
        actorUserId,
        action: "temporary_contract_advance.void_approved",
        businessType: "temporary_contract_advance",
        businessId: "adv-void-1",
        metadata: expect.objectContaining({
          code: "ZFK-20261220-001",
          fromStatus: "approved_pending_payment",
          approvedAmountCents: "450000",
          reason: "重复提交且未打款，作废处理",
          actedAsApplicant
        })
      });
      expect(fixture.approvalForms.tryRefreshLatestForBusiness).toHaveBeenCalledTimes(1);
      expect(fixture.approvalForms.tryRefreshLatestForBusiness).toHaveBeenCalledWith(
        "temporary_contract_advance",
        "adv-void-1",
        actorUserId,
        "temporary_contract_advance.void_approved"
      );
      expect(fixture.prisma.$transaction.mock.invocationCallOrder[0]).toBeLessThan(
        fixture.approvalForms.tryRefreshLatestForBusiness.mock.invocationCallOrder[0]
      );
    }
  );

  it.each([
    { label: "super_admin（非申请人）", actorUserId: "u-sa", globalRoleKeys: ["super_admin"], projectRoleKeys: [] },
    { label: "pure super_admin（即便误标为申请人）", actorUserId: "applicant-1", globalRoleKeys: ["super_admin"], projectRoleKeys: [] },
    { label: "项目经理（非申请人）", actorUserId: "u-pm", globalRoleKeys: [], projectRoleKeys: ["project_manager"] },
    { label: "合同部主管（非申请人）", actorUserId: "u-cd", globalRoleKeys: ["contract_director"], projectRoleKeys: [] },
    { label: "董事长（非申请人）", actorUserId: "u-chair", globalRoleKeys: ["chairman"], projectRoleKeys: [] },
    { label: "总经理（非申请人）", actorUserId: "u-gm", globalRoleKeys: ["general_manager"], projectRoleKeys: [] },
    { label: "会计（finance_accountant）", actorUserId: "u-acc", globalRoleKeys: ["finance_accountant"], projectRoleKeys: [] },
    { label: "跨项目出纳（当前项目无有效角色）", actorUserId: "u-other-cashier", globalRoleKeys: [], projectRoleKeys: [] },
    { label: "已停用账号", actorUserId: "u-disabled", globalRoleKeys: ["finance_director"], projectRoleKeys: [], actorActive: false }
  ])(
    "拦截 $label 越权作废已批未付急付单（403）且不触发 bcrypt 与事务",
    async ({ actorUserId, globalRoleKeys, projectRoleKeys, actorActive }) => {
      const fixture = createAbandonFixture({
        globalRoleKeys,
        projectRoleKeys,
        actorActive
      });

      await expect(
        fixture.service.abandon("adv-void-1", actorUserId, {
          expectedUpdatedAt: fixture.now.toISOString(),
          reason: "尝试越权作废",
          confirmationPassword: "Password123!"
        })
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(fixture.auth.preparePasswordConfirmation).not.toHaveBeenCalled();
      expect(fixture.auth.confirmPassword).not.toHaveBeenCalled();
      expect(fixture.prisma.$transaction).not.toHaveBeenCalled();
      expect(fixture.updatedCalls).toHaveLength(0);
    }
  );

  it("已批未付作废缺少或空白密码时返回 400 且不触发 bcrypt 与事务", async () => {
    const fixture = createAbandonFixture({ globalRoleKeys: ["finance_director"] });

    for (const confirmationPassword of [undefined, "", "   "]) {
      await expect(
        fixture.service.abandon("adv-void-1", "u-fin-dir", {
          expectedUpdatedAt: fixture.now.toISOString(),
          reason: "取消付款",
          confirmationPassword
        })
      ).rejects.toBeInstanceOf(BadRequestException);
    }

    expect(fixture.auth.preparePasswordConfirmation).not.toHaveBeenCalled();
    expect(fixture.auth.confirmPassword).not.toHaveBeenCalled();
    expect(fixture.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("已实付、部分实付、已闭环、已放弃、存在实付明细、存在核销额或版本过时均返回 409 且不触发 bcrypt", async () => {
    for (const status of ["partially_paid", "paid_open", "closed", "abandoned", "approval_pending", "rejected"]) {
      const f = createAbandonFixture({ status, globalRoleKeys: ["finance_director"] });
      await expect(
        f.service.abandon("adv-void-1", "u-fin-dir", {
          expectedUpdatedAt: f.now.toISOString(),
          reason: "尝试作废不可作废单据",
          confirmationPassword: "Password123!"
        })
      ).rejects.toBeInstanceOf(ConflictException);
      expect(f.auth.preparePasswordConfirmation).not.toHaveBeenCalled();
      expect(f.auth.confirmPassword).not.toHaveBeenCalled();
    }

    // approved_pending_payment 但 paidAmountCents > 0 或三出口金额 > 0 或 executionCount > 0 或版本过时
    const dirtyPaid = createAbandonFixture({
      globalRoleKeys: ["finance_director"],
      paidAmountCents: 100n
    });
    await expect(
      dirtyPaid.service.abandon("adv-void-1", "u-fin-dir", {
        expectedUpdatedAt: dirtyPaid.now.toISOString(),
        reason: "尝试作废脏数据",
        confirmationPassword: "Password123!"
      })
    ).rejects.toBeInstanceOf(ConflictException);
    expect(dirtyPaid.auth.preparePasswordConfirmation).not.toHaveBeenCalled();

    const dirtyExit = createAbandonFixture({
      globalRoleKeys: ["finance_director"],
      refundedAmountCents: 100n
    });
    await expect(
      dirtyExit.service.abandon("adv-void-1", "u-fin-dir", {
        expectedUpdatedAt: dirtyExit.now.toISOString(),
        reason: "尝试作废存在退款额单据",
        confirmationPassword: "Password123!"
      })
    ).rejects.toBeInstanceOf(ConflictException);
    expect(dirtyExit.auth.preparePasswordConfirmation).not.toHaveBeenCalled();

    const dirtyExec = createAbandonFixture({
      globalRoleKeys: ["finance_director"],
      executionCount: 1
    });
    await expect(
      dirtyExec.service.abandon("adv-void-1", "u-fin-dir", {
        expectedUpdatedAt: dirtyExec.now.toISOString(),
        reason: "尝试作废存在实付记录单据",
        confirmationPassword: "Password123!"
      })
    ).rejects.toBeInstanceOf(ConflictException);
    expect(dirtyExec.auth.preparePasswordConfirmation).not.toHaveBeenCalled();

    const staleVersion = createAbandonFixture({ globalRoleKeys: ["finance_director"] });
    await expect(
      staleVersion.service.abandon("adv-void-1", "u-fin-dir", {
        expectedUpdatedAt: new Date("2026-12-19T00:00:00.000Z").toISOString(),
        reason: "过期版本尝试作废",
        confirmationPassword: "Password123!"
      })
    ).rejects.toBeInstanceOf(ConflictException);
    expect(staleVersion.auth.preparePasswordConfirmation).not.toHaveBeenCalled();
  });

  it("草稿与退回待修订放弃保持 100% 向后兼容：无需密码、仅原申请人、审计仍为 temporary_contract_advance.abandon", async () => {
    for (const status of ["draft", "returned_for_revision"]) {
      const f = createAbandonFixture({ status, applicantUserId: "applicant-1" });
      const res = await f.service.abandon("adv-void-1", "applicant-1", {
        expectedUpdatedAt: f.now.toISOString(),
        reason: "草稿不再需要"
      });
      expect(res.status).toBe("abandoned");
      expect(f.auth.preparePasswordConfirmation).not.toHaveBeenCalled();
      expect(f.auth.confirmPassword).not.toHaveBeenCalled();
      expect(f.audit.record).toHaveBeenCalledWith(f.tx, {
        actorUserId: "applicant-1",
        action: "temporary_contract_advance.abandon",
        businessType: "temporary_contract_advance",
        businessId: "adv-void-1",
        metadata: { code: "ZFK-20261220-001", reason: "草稿不再需要" }
      });
      expect(f.approvalForms.tryRefreshLatestForBusiness).not.toHaveBeenCalled();

      // 非原申请人（即使是财务主管）不能放弃草稿/退回单
      const other = createAbandonFixture({
        status,
        applicantUserId: "applicant-1",
        globalRoleKeys: ["finance_director"]
      });
      await expect(
        other.service.abandon("adv-void-1", "u-fin-dir", {
          expectedUpdatedAt: other.now.toISOString(),
          reason: "财务尝试放弃他人草稿"
        })
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
  });

  it("detail() 准确返回 capabilities.canVoidApproved（四类允许身份为 true，非授权/已实付/非待付为 false）", async () => {
    const buildDetailFixture = (options: {
      status?: string;
      paidAmountCents?: bigint;
      executions?: Array<Record<string, unknown>>;
      applicantUserId?: string;
      globalRoleKeys?: string[];
      projectRoleKeys?: string[];
    }) => {
      const now = new Date("2026-12-20T08:00:00.000Z");
      const row = {
        id: "adv-d1",
        code: "ZFK-20261220-009",
        projectId: "proj-1",
        status: options.status ?? "approved_pending_payment",
        payerCompanyEntityId: "comp-1",
        payerCompanyNameSnapshot: "甲建工公司",
        payeeBusinessPartyId: null,
        payeeNameSnapshot: "宏达建材",
        payeeNormalizedName: "宏达建材",
        payeeCreditCodeSnapshot: null,
        payeeBankName: null,
        payeeBankAccount: null,
        expectedContractSummary: "拟签钢材合同",
        urgencyReason: "抢工急付",
        expectedSignDate: new Date("2026-12-30T00:00:00.000Z"),
        requestedAmountCents: 100_000n,
        approvedAmountCents: 100_000n,
        paidAmountCents: options.paidAmountCents ?? 0n,
        convertedAmountCents: 0n,
        refundedAmountCents: 0n,
        expenseConvertedAmountCents: 0n,
        applicantUserId: options.applicantUserId ?? "applicant-1",
        createdAt: now,
        updatedAt: now,
        closedAt: null,
        attachments: [],
        executions: options.executions ?? [],
        contractConversions: [],
        refunds: [],
        expenseConversions: []
      };
      const prisma = {
        temporaryContractAdvance: {
          findFirst: jest.fn().mockResolvedValue(row),
          findMany: jest.fn().mockResolvedValue([])
        },
        project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", code: "P1", name: "项目一" }) },
        approvalInstance: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
        approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
        fileObject: { findMany: jest.fn().mockResolvedValue([]) },
        contract: { findMany: jest.fn().mockResolvedValue([]) },
        user: { findMany: jest.fn().mockResolvedValue([{ id: "applicant-1", name: "申请人" }]) }
      };
      const projectVisibility = {
        visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
        effectiveRoleScopes: jest.fn().mockResolvedValue({
          globalRoleKeys: options.globalRoleKeys ?? [],
          projectRoleKeys: options.projectRoleKeys ?? []
        })
      };
      return new TemporaryContractAdvanceService(
        prisma as never,
        { record: jest.fn() } as never,
        {} as never,
        {} as never,
        projectVisibility as never,
        {} as never,
        {} as never
      );
    };

    const finDirDetail = await buildDetailFixture({ globalRoleKeys: ["finance_director"] }).detail("adv-d1", "u-fd");
    expect(finDirDetail.capabilities.canVoidApproved).toBe(true);
    expect(finDirDetail.capabilities.canAbandon).toBe(false);

    const cashierDetail = await buildDetailFixture({ projectRoleKeys: ["finance_staff"] }).detail("adv-d1", "u-cashier");
    expect(cashierDetail.capabilities.canVoidApproved).toBe(true);

    const compDirDetail = await buildDetailFixture({ globalRoleKeys: ["comprehensive_director"] }).detail("adv-d1", "u-comp");
    expect(compDirDetail.capabilities.canVoidApproved).toBe(true);

    const applicantDetail = await buildDetailFixture({ projectRoleKeys: ["contract_staff"] }).detail("adv-d1", "applicant-1");
    expect(applicantDetail.capabilities.canVoidApproved).toBe(true);

    const contractDirDetail = await buildDetailFixture({ globalRoleKeys: ["contract_director"] }).detail("adv-d1", "u-cd");
    expect(contractDirDetail.capabilities.canVoidApproved).toBe(false);

    const accountantDetail = await buildDetailFixture({ globalRoleKeys: ["finance_accountant"] }).detail("adv-d1", "u-acc");
    expect(accountantDetail.capabilities.canVoidApproved).toBe(false);

    const chairmanDetail = await buildDetailFixture({ globalRoleKeys: ["chairman"] }).detail("adv-d1", "u-chair");
    expect(chairmanDetail.capabilities.canVoidApproved).toBe(false);

    const paidDetail = await buildDetailFixture({
      globalRoleKeys: ["finance_director"],
      status: "partially_paid",
      paidAmountCents: 10_000n
    }).detail("adv-d1", "u-fd");
    expect(paidDetail.capabilities.canVoidApproved).toBe(false);

    const draftDetail = await buildDetailFixture({
      projectRoleKeys: ["contract_staff"],
      status: "draft"
    }).detail("adv-d1", "applicant-1");
    expect(draftDetail.capabilities.canVoidApproved).toBe(false);
    expect(draftDetail.capabilities.canAbandon).toBe(true);
  });

  it("P2-6: 登记账户路径实付/退款与作废/放弃均校验项目启用状态，且作废/放弃校验原申请人项目可见性", async () => {
    // 1. abandon(approved_pending_payment) blocks inactive project without triggering bcrypt or tx
    const inactiveVoid = createAbandonFixture({ globalRoleKeys: ["finance_director"] });
    Object.assign(inactiveVoid.tx, {
      project: { findUnique: jest.fn().mockResolvedValue({ isActive: false }) }
    });
    Object.assign(inactiveVoid.prisma, {
      project: { findUnique: jest.fn().mockResolvedValue({ isActive: false }) }
    });
    await expect(
      inactiveVoid.service.abandon("adv-void-1", "u-fin-dir", {
        expectedUpdatedAt: inactiveVoid.now.toISOString(),
        reason: "尝试在停用项目作废",
        confirmationPassword: "Password123!"
      })
    ).rejects.toThrow(ConflictException);
    expect(inactiveVoid.auth.preparePasswordConfirmation).not.toHaveBeenCalled();
    expect(inactiveVoid.prisma.$transaction).not.toHaveBeenCalled();

    // 2. abandon(approved_pending_payment) blocks removed applicant without project visibility
    const removedApplicantVoid = createAbandonFixture({
      applicantUserId: "applicant-1",
      globalRoleKeys: [],
      projectRoleKeys: []
    });
    Object.assign(removedApplicantVoid.tx, {
      project: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) }
    });
    Object.assign(removedApplicantVoid.prisma, {
      project: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) }
    });
    const removedVisibility = (
      removedApplicantVoid.service as unknown as {
        projectVisibility: Record<string, jest.Mock>;
      }
    ).projectVisibility;
    removedVisibility.visibleProjectIdsInTransaction = jest.fn().mockResolvedValue(["other-proj"]);
    await expect(
      removedApplicantVoid.service.abandon("adv-void-1", "applicant-1", {
        expectedUpdatedAt: removedApplicantVoid.now.toISOString(),
        reason: "已移出项目的原申请人尝试作废",
        confirmationPassword: "Password123!"
      })
    ).rejects.toThrow(ForbiddenException);
    expect(removedApplicantVoid.auth.preparePasswordConfirmation).not.toHaveBeenCalled();
    expect(removedApplicantVoid.prisma.$transaction).not.toHaveBeenCalled();

    // 3. abandon(draft) blocks inactive project AND removed applicant
    const inactiveDraft = createAbandonFixture({ status: "draft", applicantUserId: "applicant-1" });
    Object.assign(inactiveDraft.tx, {
      project: { findUnique: jest.fn().mockResolvedValue({ isActive: false }) }
    });
    await expect(
      inactiveDraft.service.abandon("adv-void-1", "applicant-1", {
        expectedUpdatedAt: inactiveDraft.now.toISOString(),
        reason: "停用项目草稿放弃"
      })
    ).rejects.toThrow(ConflictException);

    const removedDraft = createAbandonFixture({ status: "draft", applicantUserId: "applicant-1" });
    Object.assign(removedDraft.tx, {
      project: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) }
    });
    (
      removedDraft.service as unknown as {
        projectVisibility: Record<string, jest.Mock>;
      }
    ).projectVisibility.visibleProjectIdsInTransaction = jest.fn().mockResolvedValue(["other-proj"]);
    await expect(
      removedDraft.service.abandon("adv-void-1", "applicant-1", {
        expectedUpdatedAt: removedDraft.now.toISOString(),
        reason: "已移出项目原申请人草稿放弃"
      })
    ).rejects.toThrow(ForbiddenException);

    // 4. recordExecution & recordRefund on registered fund account path block inactive project
    const execTx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "adv-exec-1" }]),
      project: { findUnique: jest.fn().mockResolvedValue({ isActive: false }) },
      temporaryContractAdvance: {
        findUnique: jest.fn().mockResolvedValue({
          id: "adv-exec-1",
          code: "ZFK-20261220-002",
          projectId: "proj-1",
          payerCompanyEntityId: "comp-1",
          status: "approved_pending_payment",
          requestedAmountCents: 100000n,
          approvedAmountCents: 100000n,
          paidAmountCents: 0n,
          convertedAmountCents: 0n,
          refundedAmountCents: 0n,
          expenseConvertedAmountCents: 0n,
          updatedAt: new Date("2026-12-20T08:00:00.000Z")
        }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: "adv-exec-1",
          code: "ZFK-20261220-002",
          projectId: "proj-1",
          payerCompanyEntityId: "comp-1",
          status: "approved_pending_payment",
          requestedAmountCents: 100000n,
          approvedAmountCents: 100000n,
          paidAmountCents: 0n,
          convertedAmountCents: 0n,
          refundedAmountCents: 0n,
          expenseConvertedAmountCents: 0n,
          updatedAt: new Date("2026-12-20T08:00:00.000Z")
        })
      },
      temporaryContractAdvanceExecution: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue({
          id: "exec-1",
          temporaryAdvanceId: "adv-exec-1",
          amountCents: 50000n,
          paidAt: new Date("2026-12-19T00:00:00.000Z"),
          accountId: "acc-comp-1"
        })
      },
      temporaryContractAdvanceRefund: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      temporaryContractAdvanceExpenseConversion: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectFundingAllocation: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      registeredFundAccount: {
        findUnique: jest.fn().mockResolvedValue({
          id: "acc-comp-1",
          scopeKey: "company:comp-1",
          kind: "company",
          companyEntityId: "comp-1",
          company: { id: "comp-1", isActive: true }
        })
      }
    };
    const execService = new TemporaryContractAdvanceService(
      {
        ...execTx,
        $transaction: jest.fn(async (fn: (client: typeof execTx) => unknown) => fn(execTx))
      } as never,
      { record: jest.fn() } as never,
      {} as never,
      {} as never,
      {
        effectiveRoleScopesInTransaction: jest.fn().mockResolvedValue({
          globalRoleKeys: ["finance_staff"],
          projectRoleKeys: []
        })
      } as never,
      { lockFundingContext: jest.fn() } as never,
      {} as never,
      {
        preparePasswordConfirmation: jest.fn().mockResolvedValue({ passwordHash: "h" }),
        assertConfirmedPasswordInTransaction: jest.fn().mockResolvedValue(undefined),
        confirmPassword: jest.fn().mockResolvedValue(undefined)
      } as never
    );

    await expect(
      execService.recordExecution("adv-exec-1", "actor-1", {
        idempotencyKey: "15151515-1515-4515-8515-151515151515",
        amountCents: "50000",
        paidAt: "2026-12-20",
        voucherFileId: "file-v1",
        expectedUpdatedAt: "2026-12-20T08:00:00.000Z",
        confirmationPassword: "Password123!"
      })
    ).rejects.toThrow("所属项目已停用");

    execTx.temporaryContractAdvance.findUnique.mockResolvedValue({
      id: "adv-exec-1",
      code: "ZFK-20261220-002",
      projectId: "proj-1",
      payerCompanyEntityId: "comp-1",
      status: "paid_open",
      requestedAmountCents: 100000n,
      approvedAmountCents: 100000n,
      paidAmountCents: 50000n,
      convertedAmountCents: 0n,
      refundedAmountCents: 0n,
      expenseConvertedAmountCents: 0n,
      updatedAt: new Date("2026-12-20T08:00:00.000Z")
    });
    await expect(
      execService.recordRefund("adv-exec-1", "actor-1", {
        idempotencyKey: "16161616-1616-4616-8616-161616161616",
        executionId: "exec-1",
        amountCents: "10000",
        receivedAt: "2026-12-20",
        voucherFileId: "file-v2",
        reason: "项目停用尝试退款",
        expectedUpdatedAt: "2026-12-20T08:00:00.000Z",
        confirmationPassword: "Password123!"
      })
    ).rejects.toThrow("所属项目已停用");
  });
});
