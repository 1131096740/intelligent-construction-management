import { Prisma } from "@prisma/client";
import { CompanyTransferNotificationService } from "./company-transfer-notification.service";
import {
  CompanyTransferRegisteredExecutionService,
  decimalToCents
} from "./company-transfer-registered-execution.service";
import { CompanyTransferService } from "./company-transfer.service";
import { companyTransferWorkItems } from "./company-transfer-workitems";
import { companyTransferV2Duties } from "./company-transfer.domain";

describe("Company Transfer V2 workflow, fund linkage & duty boundaries", () => {
  it("allows finance_staff to create V2 transfer without bank account or evidence and freezes 2-node parallel duties", async () => {
    const captured: { approval: Record<string, unknown> | null; transfer: Record<string, unknown> | null } = {
      approval: null,
      transfer: null
    };
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([{ key: "finance_staff" }])
        .mockResolvedValueOnce([
          { id: "u-dir", key: "finance_director" },
          { id: "u-gm", key: "general_manager" }
        ]),
      $executeRaw: jest.fn().mockResolvedValue(0),
      companyTransfer: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation(({ data }) => {
          captured.transfer = data;
          return { ...data, status: "submitted" };
        })
      },
      companyEntity: {
        findUnique: jest.fn().mockImplementation(({ where }) => ({
          id: where.id,
          name: where.id === "comp-a" ? "甲公司" : "乙公司",
          isActive: true,
          unifiedSocialCreditCode: `91310000${where.id}`
        }))
      },
      approvalInstance: {
        create: jest.fn().mockImplementation(({ data }) => {
          captured.approval = data;
          return { ...data, id: "apr-v2-1" };
        })
      }
    };
    const prisma = {
      $transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)
    };
    const notifications = {
      queueParallelReview: jest.fn().mockResolvedValue(undefined),
      afterCommit: jest.fn().mockResolvedValue(undefined)
    };
    const service = new CompanyTransferService(
      prisma as never,
      {} as never,
      { confirmPassword: async () => undefined } as never,
      { record: async () => undefined } as never,
      { appendConfirmedSourceIfEnabledInTransaction: async () => undefined } as never,
      notifications as never
    );

    const res = await service.create("u-cashier", {
      kind: "loan",
      sourceCompanyId: "comp-a",
      destinationCompanyId: "comp-b",
      accountRemark: "工行基本户转农行专户",
      amountCents: "500000",
      reason: "工程临时周转调剂",
      confirmationPassword: "ok",
      idempotencyKey: "idem-v2-create-1"
    });

    expect(res.status).toBe("submitted");
    expect(captured.transfer).toMatchObject({
      protocolVersion: 2,
      requiresParallelRepaymentApproval: false,
      accountRemark: "工行基本户转农行专户",
      sourceAccountHash: null,
      destinationAccountHash: null,
      sourceAccountLast4: null,
      destinationAccountLast4: null,
      evidenceFileId: null,
      evidenceSha256: null
    });
    expect(captured.approval?.frozenNodes).toEqual(companyTransferV2Duties());
    expect(notifications.queueParallelReview).toHaveBeenCalledTimes(1);
  });

  it("enforces finance_director proxy reason (400 if missing/short) and blocks finance_accountant/comprehensive_director (403) on V2 execution", async () => {
    const buildService = (roles: string[]) => {
      const prisma = {
        $queryRaw: jest.fn().mockResolvedValue(roles.map((key) => ({ key }))),
        registeredCompanyTransferExecution: {
          findUnique: jest.fn().mockResolvedValue(null)
        },
        $transaction: jest.fn()
      };
      const auth = {
        preparePasswordConfirmation: jest.fn(),
        assertConfirmedPasswordInTransaction: jest.fn(),
        confirmPassword: jest.fn()
      };
      return {
        prisma,
        auth,
        service: new CompanyTransferRegisteredExecutionService(
          prisma as never,
          auth as never,
          { record: async () => undefined } as never,
          { appendConfirmedSourceIfEnabledInTransaction: async () => undefined } as never
        )
      };
    };

    const payload = {
      paidOn: "2026-12-14",
      amountCents: "100000",
      expectedSourceRegistrationId: "reg-src",
      expectedDestinationRegistrationId: "reg-dst",
      sourceAllocations: [{ sourceBatchId: "batch-1", amountCents: "100000" }],
      voucherFileId: "file-v-1",
      confirmationPassword: "pwd",
      idempotencyKey: "idem-exec-1"
    };

    // finance_accountant -> 403 before password
    const accountant = buildService(["finance_accountant"]);
    await expect(accountant.service.execute("u-acc", "tr-1", payload)).rejects.toMatchObject({ status: 403 });
    expect(accountant.auth.preparePasswordConfirmation).not.toHaveBeenCalled();

    // comprehensive_director -> 403 before password
    const compDir = buildService(["comprehensive_director"]);
    await expect(compDir.service.execute("u-comp", "tr-1", payload)).rejects.toMatchObject({ status: 403 });

    // finance_director without directorProxyReason -> 400 before password
    const director = buildService(["finance_director"]);
    await expect(director.service.execute("u-dir", "tr-1", payload)).rejects.toMatchObject({
      status: 400,
      message: "财务主管代出纳办理对公实付必须填写代办原因（2-500字）"
    });
    await expect(
      director.service.execute("u-dir", "tr-1", { ...payload, directorProxyReason: "短" })
    ).rejects.toMatchObject({ status: 400 });
    expect(director.auth.preparePasswordConfirmation).not.toHaveBeenCalled();
  });

  it("locks both fund accounts ordered by id ASC, executes atomically with director proxy audit metadata, and applies loan provenance", async () => {
    const auditRecord = jest.fn().mockResolvedValue(undefined);
    const createdDestBatches: Array<Record<string, unknown>> = [];
    let createdExecution: Record<string, unknown> | null = null;
    const lockSqlCalls: string[] = [];

    const tx = {
      $queryRaw: jest.fn().mockImplementation((query: Prisma.Sql) => {
        const sqlText = Array.isArray(query?.strings) ? query.strings.join("?") : String(query);
        if (sqlText.includes("UserPosition")) {
          return Promise.resolve([{ key: "finance_director" }]);
        }
        if (sqlText.includes("RegisteredFundAccount")) {
          lockSqlCalls.push(sqlText);
          return Promise.resolve([{ id: "acc-1" }, { id: "acc-2" }]);
        }
        if (sqlText.includes('FROM "Project"')) {
          lockSqlCalls.push(sqlText);
          return Promise.resolve([{ id: "proj-dst", isActive: true }]);
        }
        if (sqlText.includes('FROM "CompanyTransferEvent"')) {
          return Promise.resolve([{ amount: 0n }]);
        }
        return Promise.resolve([]);
      }),
      $executeRaw: jest.fn().mockResolvedValue(0),
      project: {
        findUnique: jest.fn().mockResolvedValue({ id: "proj-dst", isActive: true })
      },
      projectUpstreamFundFact: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contractProxyExecution: {
        findMany: jest.fn().mockResolvedValue([])
      },
      companyTransfer: {
        findUnique: jest.fn().mockResolvedValue({
          id: "tr-v2",
          code: "HZ-20261214-V2TEST01",
          kind: "loan",
          protocolVersion: 2,
          status: "approved",
          sourceCompanyId: "comp-a",
          destinationCompanyId: "comp-b",
          sourceProjectId: null,
          destinationProjectId: "proj-dst",
          amountCents: 300000n,
          reason: "周转借款",
          originalFundMovementRelationshipId: null,
          frozenParties: { source: { name: "甲公司" }, destination: { name: "乙公司" } }
        }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: "tr-v2",
          code: "HZ-20261214-V2TEST01",
          kind: "loan",
          protocolVersion: 2,
          status: "approved",
          sourceCompanyId: "comp-a",
          destinationCompanyId: "comp-b",
          sourceProjectId: null,
          destinationProjectId: "proj-dst",
          amountCents: 300000n,
          reason: "周转借款",
          originalFundMovementRelationshipId: null,
          frozenParties: { source: { name: "甲公司" }, destination: { name: "乙公司" } }
        })
      },
      registeredCompanyTransferExecution: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation(({ data }) => {
          createdExecution = data;
          return {
            ...data,
            reversedAt: null,
            reversedByUserId: null,
            reversalReason: null,
            sourceReversalRegistrationId: null,
            destinationReversalRegistrationId: null,
            createdAt: new Date("2026-12-14T08:00:00.000Z")
          };
        })
      },
      registeredCompanyTransferExecutionAllocation: {
        createMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      registeredFundAccount: {
        findFirst: jest.fn().mockImplementation(({ where }) =>
          where.companyEntityId === "comp-a"
            ? { id: "acc-1", scopeKey: "company:comp-a", kind: "company", companyEntityId: "comp-a", company: { id: "comp-a", name: "甲公司", isActive: true } }
            : { id: "acc-2", scopeKey: "company:comp-b", kind: "company", companyEntityId: "comp-b", company: { id: "comp-b", name: "乙公司", isActive: true } }
        ),
        update: jest.fn().mockResolvedValue({})
      },
      fundAccountBalanceRegistration: {
        findFirst: jest.fn().mockImplementation(({ where, select }) => {
          if (where.status === "pending_review") return Promise.resolve(null);
          if (select?.version) return Promise.resolve({ version: 1 });
          if (where.accountId === "acc-1") {
            return Promise.resolve({
              id: "reg-src-1",
              accountId: "acc-1",
              version: 1,
              status: "confirmed",
              balanceYuan: new Prisma.Decimal("5000.0000"),
              coveredExecutionIds: [],
              asOfDate: "2026-12-01",
              sources: [
                {
                  id: "batch-src-1",
                  registrationId: "reg-src-1",
                  lineNo: 1,
                  amountYuan: new Prisma.Decimal("5000.0000"),
                  sourceStatus: "known",
                  sourceName: "工程回款",
                  projectStatus: "pending",
                  projectId: null,
                  previousSourceBatchId: null
                }
              ]
            });
          }
          return Promise.resolve({
            id: "reg-dst-1",
            accountId: "acc-2",
            version: 1,
            status: "confirmed",
            balanceYuan: new Prisma.Decimal("1000.0000"),
            coveredExecutionIds: [],
            asOfDate: "2026-12-05",
            sources: []
          });
        }),
        findMany: jest.fn().mockResolvedValue([{ id: "reg-src-1" }]),
        create: jest.fn().mockImplementation(({ data }) => ({
          ...data,
          id: data.kind === "company_transfer_out" ? "reg-src-2" : "reg-dst-2"
        }))
      },
      registeredFundPaymentAllocation: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundTransferLine: { findMany: jest.fn().mockResolvedValue([]) },
      fundAccountSourceBatch: {
        findMany: jest.fn().mockResolvedValue([{ id: "batch-src-1", previousSourceBatchId: null }]),
        createMany: jest.fn().mockImplementation(({ data }) => {
          for (const row of data) {
            if (row.registrationId === "reg-dst-2") createdDestBatches.push(row);
          }
          return { count: data.length };
        })
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-voucher-1",
          uploadedByUserId: "u-dir",
          storageStatus: "active",
          contentSha256: "b".repeat(64),
          purgeReceiptId: null,
          supersedesFileObjectId: null
        })
      }
    };
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([{ key: "finance_director" }]),
      registeredCompanyTransferExecution: { findUnique: jest.fn().mockResolvedValue(null) },
      $transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)
    };
    const replay = { appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue(undefined) };
    const service = new CompanyTransferRegisteredExecutionService(
      prisma as never,
      { confirmPassword: async () => undefined } as never,
      { record: auditRecord } as never,
      replay as never
    );

    const result = await service.execute("u-dir", "tr-v2", {
      paidOn: "2026-12-14",
      amountCents: "200000",
      expectedSourceRegistrationId: "reg-src-1",
      expectedDestinationRegistrationId: "reg-dst-1",
      sourceAllocations: [{ sourceBatchId: "batch-src-1", amountCents: "200000" }],
      voucherFileId: "file-voucher-1",
      directorProxyReason: "出纳请假，财务主管紧急代办转账",
      confirmationPassword: "pwd",
      idempotencyKey: "idem-proxy-exec-1"
    });

    expect(result).toMatchObject({
      transferId: "tr-v2",
      status: "confirmed",
      amountCents: "200000",
      executedAsDirectorProxy: true,
      directorProxyReason: "出纳请假，财务主管紧急代办转账",
      sourceRegistrationId: "reg-src-2",
      destinationRegistrationId: "reg-dst-2"
    });
    expect(lockSqlCalls.some((s) => s.includes('ORDER BY "id" ASC FOR UPDATE'))).toBe(true);
    expect(createdExecution).toMatchObject({
      executedAsDirectorProxy: true,
      directorProxyReason: "出纳请假，财务主管紧急代办转账"
    });
    expect(createdDestBatches).toEqual([
      expect.objectContaining({
        sourceStatus: "known",
        sourceName: "公司互转借款（来源：甲公司）",
        projectStatus: "project",
        projectId: "proj-dst"
      })
    ]);
    expect(replay.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        projectId: "proj-dst",
        sourceType: "company_transfer_event",
        sourceBusinessId: `v2:${result.id}:in`
      }),
      "u-dir"
    );
    expect(auditRecord).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "company_transfer.registered_execution",
        metadata: expect.objectContaining({
          executedAsDirectorProxy: true,
          directorProxyReason: "出纳请假，财务主管紧急代办转账"
        })
      })
    );
  });

  it("blocks finance_staff from reversing V2 execution (403) and routes V2 execution workitems & SMS ONLY to finance_staff", async () => {
    const revPrisma = {
      $queryRaw: jest.fn().mockResolvedValue([{ key: "finance_staff" }]),
      registeredCompanyTransferExecution: { findUnique: jest.fn().mockResolvedValue(null) }
    };
    const revService = new CompanyTransferRegisteredExecutionService(
      revPrisma as never,
      { confirmPassword: jest.fn() } as never,
      { record: async () => undefined } as never,
      {} as never
    );
    await expect(
      revService.reverse("u-cashier", "tr-v2", "exec-1", {
        reason: "误录冲销",
        confirmationPassword: "pwd",
        idempotencyKey: "idem-rev-1"
      })
    ).rejects.toMatchObject({ status: 403 });

    // Workitems: approved V2 transfer appears for finance_staff, NEVER for finance_director!
    const buildWorkItemTx = (globalRoles: string[]) => ({
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce(globalRoles.map((key) => ({ key })))
        .mockResolvedValueOnce([]),
      companyTransfer: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "tr-v2-approved",
            code: "HZ-20261214-99999999",
            protocolVersion: 2,
            status: "approved",
            requiresParallelRepaymentApproval: false,
            amountCents: 100000n,
            sourceProjectId: null,
            destinationProjectId: null,
            createdAt: new Date("2026-12-14T01:00:00.000Z"),
            approvedAt: new Date("2026-12-14T02:00:00.000Z"),
            applicantUserId: "u-cashier",
            approvalInstanceId: "apr-1"
          }
        ])
      },
      registeredCompanyTransferExecution: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contractBankVerificationRequest: {
        findMany: jest.fn().mockResolvedValue([])
      }
    });

    const cashierItems = await companyTransferWorkItems(
      buildWorkItemTx(["finance_staff"]) as never,
      "u-cashier",
      {} as never
    );
    expect(cashierItems).toHaveLength(1);
    expect(cashierItems[0]).toMatchObject({
      id: "company_transfer:tr-v2-approved:registered_execution",
      title: "登记实际转账",
      targetPath: "/公司互转台账?recordId=tr-v2-approved"
    });

    const directorItems = await companyTransferWorkItems(
      buildWorkItemTx(["finance_director"]) as never,
      "u-director",
      {} as never
    );
    expect(directorItems).toHaveLength(0);

    // Notifications: queueCashDuty for V2 queues ONLY for finance_staff, never finance_director
    const queuedRows: unknown[] = [];
    const notifTx = {
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-cashier" }]) },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ userId: "u-cashier" }, { userId: "u-director" }])
      },
      registeredCompanyTransferExecution: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockImplementation((q: Prisma.Sql) => {
        const uid = q.values?.[0];
        return Promise.resolve(uid === "u-cashier" ? [{ key: "finance_staff" }] : [{ key: "finance_director" }]);
      }),
      auditLog: {
        createMany: jest.fn().mockImplementation(({ data }) => {
          queuedRows.push(...data);
          return { count: data.length };
        })
      }
    };
    const notifService = new CompanyTransferNotificationService({} as never, {} as never, {} as never);
    await notifService.queueCashDuty(
      notifTx as never,
      {
        id: "tr-v2-approved",
        protocolVersion: 2,
        status: "approved",
        amountCents: 100000n,
        approvedAt: new Date(),
        createdAt: new Date(),
        sourceProjectId: null,
        destinationProjectId: null,
        requiresParallelRepaymentApproval: false
      },
      "registered_execution",
      "u-gm"
    );
    expect(queuedRows).toHaveLength(1);
    expect(queuedRows[0]).toMatchObject({
      businessType: "company_transfer_cash_duty_notification",
      metadata: { recipientId: "u-cashier", key: "registered_execution" }
    });
  });

  it("returns non-null source and destination snapshots with amountCents on availableSources even if destination has no fund account yet", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ key: "finance_staff" }]),
      companyTransfer: {
        findUnique: jest.fn().mockResolvedValue({
          id: "tr-ctx-1",
          code: "HZ-20261214-CTX00001",
          kind: "storage",
          protocolVersion: 2,
          status: "approved",
          sourceCompanyId: "comp-a",
          destinationCompanyId: "comp-b",
          amountCents: 100000n,
          frozenParties: {
            source: { name: "甲建工" },
            destination: { name: "乙建工" }
          },
          registeredExecutions: []
        })
      },
      registeredFundAccount: {
        findFirst: jest.fn().mockImplementation(({ where }) =>
          where.companyEntityId === "comp-a"
            ? Promise.resolve({
                id: "acc-a",
                scopeKey: "company:comp-a",
                kind: "company",
                companyEntityId: "comp-a",
                company: { id: "comp-a", name: "甲建工" }
              })
            : Promise.resolve(null)
        )
      },
      companyEntity: {
        findUnique: jest.fn().mockResolvedValue({ name: "乙建工" })
      },
      fundAccountBalanceRegistration: {
        findFirst: jest.fn().mockImplementation(({ where }) => {
          if (where.status === "pending_review") return Promise.resolve(null);
          return Promise.resolve({
            id: "reg-a-1",
            accountId: "acc-a",
            version: 1,
            status: "confirmed",
            balanceYuan: new Prisma.Decimal("8000.0000"),
            coveredExecutionIds: [],
            asOfDate: "2026-12-01",
            sources: [
              {
                id: "batch-a-1",
                registrationId: "reg-a-1",
                lineNo: 1,
                amountYuan: new Prisma.Decimal("8000.0000"),
                sourceStatus: "known",
                sourceName: "自有资金",
                projectStatus: "pending",
                projectId: null,
                previousSourceBatchId: null
              }
            ]
          });
        }),
        findMany: jest.fn().mockResolvedValue([{ id: "reg-a-1" }])
      },
      registeredFundPaymentAllocation: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundTransferLine: { findMany: jest.fn().mockResolvedValue([]) },
      fundAccountSourceBatch: {
        findMany: jest.fn().mockResolvedValue([{ id: "batch-a-1", previousSourceBatchId: null }])
      },
      project: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const prisma = {
      $transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)
    };
    const service = new CompanyTransferRegisteredExecutionService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never
    );

    const ctx = await service.getContext("u-cashier", "tr-ctx-1");
    expect(ctx.source).toMatchObject({
      accountId: "acc-a",
      scopeKey: "company:comp-a",
      companyName: "甲建工",
      currentRegistrationId: "reg-a-1",
      asOfDate: "2026-12-01",
      balanceYuan: "8000.0000",
      hasPendingReview: false,
      availableSources: [
        expect.objectContaining({
          id: "batch-a-1",
          amountYuan: "8000.0000",
          amountCents: "800000",
          availableCents: "800000"
        })
      ]
    });
    expect(ctx.destination).toEqual({
      accountId: "",
      scopeKey: "",
      companyId: "comp-b",
      companyName: "乙建工",
      currentRegistrationId: null,
      asOfDate: null,
      balanceYuan: null,
      hasPendingReview: false,
      availableSources: [],
      availableSourceGroups: []
    });
  });

  it("groups same-project & pending batches in getContext, splits projectAllocations FIFO, merges destination batch into 1 row, and reverses merged batch accurately", async () => {
    const createdDestBatches: Array<{ id?: string; registrationId: string; amountYuan: Prisma.Decimal; sourceStatus: string; sourceName: string | null; projectStatus: string; projectId: string | null; previousSourceBatchId: string | null }> = [];
    const createdAllocRows: Array<{ executionId: string; sourceBatchId: string; receivedSourceBatchId: string; amountCents: bigint }> = [];

    const sourceCurrentBatches = [
      { id: "b-proj-1", lineNo: 1, amountYuan: new Prisma.Decimal("3000.0000"), sourceStatus: "known", sourceName: "期初结存", projectStatus: "project", projectId: "proj-1", previousSourceBatchId: null },
      { id: "b-proj-2", lineNo: 2, amountYuan: new Prisma.Decimal("4000.0000"), sourceStatus: "known", sourceName: "工程回款", projectStatus: "project", projectId: "proj-1", previousSourceBatchId: null },
      { id: "b-pend-1", lineNo: 3, amountYuan: new Prisma.Decimal("6000.0000"), sourceStatus: "known", sourceName: "统筹1", projectStatus: "pending", projectId: null, previousSourceBatchId: null },
      { id: "b-pend-2", lineNo: 4, amountYuan: new Prisma.Decimal("4000.0000"), sourceStatus: "known", sourceName: "统筹2", projectStatus: "pending", projectId: null, previousSourceBatchId: null }
    ];

    const tx = {
      userPosition: { findMany: jest.fn().mockResolvedValue([{ position: { key: "finance_staff" } }]) },
      companyTransfer: {
        findUnique: jest.fn().mockResolvedValue({
          id: "tr-merge-1",
          code: "HZ-20261229-MERGE",
          kind: "storage",
          protocolVersion: 2,
          status: "approved",
          sourceCompanyId: "comp-a",
          destinationCompanyId: "comp-b",
          sourceProjectId: "proj-1",
          destinationProjectId: null,
          amountCents: 1_500_000n,
          voidedRemainingAmountCents: 0n,
          reason: "资金转存合并测试",
          frozenParties: { source: { name: "甲建工" }, destination: { name: "乙建工" } },
          registeredExecutions: []
        }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: "tr-merge-1",
          code: "HZ-20261229-MERGE",
          kind: "storage",
          protocolVersion: 2,
          status: "approved",
          sourceCompanyId: "comp-a",
          destinationCompanyId: "comp-b",
          sourceProjectId: "proj-1",
          destinationProjectId: null,
          amountCents: 1_500_000n,
          voidedRemainingAmountCents: 0n,
          reason: "资金转存合并测试",
          frozenParties: { source: { name: "甲建工" }, destination: { name: "乙建工" } },
          originalFundMovementRelationshipId: null
        })
      },
      registeredFundAccount: {
        findFirst: jest.fn().mockImplementation(async (args: { where: { companyEntityId: string } }) => {
          if (args.where.companyEntityId === "comp-a") {
            return { id: "acc-a", scopeKey: "company:comp-a", kind: "company", companyEntityId: "comp-a", company: { id: "comp-a", name: "甲建工", isActive: true } };
          }
          return { id: "acc-b", scopeKey: "company:comp-b", kind: "company", companyEntityId: "comp-b", company: { id: "comp-b", name: "乙建工", isActive: true } };
        }),
        update: jest.fn().mockResolvedValue({})
      },
      fundAccountBalanceRegistration: {
        findFirst: jest.fn().mockImplementation(async (args: { where: { accountId: string; status?: string }; include?: unknown }) => {
          if (args.where.status === "pending_review") return null;
          if (args.where.accountId === "acc-a") {
            return {
              id: "reg-a-1",
              accountId: "acc-a",
              version: 1,
              asOfDate: "2026-12-01",
              balanceYuan: new Prisma.Decimal("17000.0000"),
              coveredExecutionIds: [],
              ...(args.include ? { sources: sourceCurrentBatches } : {})
            };
          }
          return {
            id: "reg-b-1",
            accountId: "acc-b",
            version: 1,
            asOfDate: "2026-12-01",
            balanceYuan: new Prisma.Decimal("2000.0000"),
            coveredExecutionIds: [],
            ...(args.include ? { sources: [] } : {})
          };
        }),
        findMany: jest.fn().mockResolvedValue([{ id: "reg-a-1" }]),
        create: jest.fn().mockImplementation(async (args: { data: { kind: string; balanceYuan: Prisma.Decimal } }) => ({
          id: args.data.kind === "company_transfer_out" ? "reg-a-2" : "reg-b-2",
          ...args.data
        }))
      },
      registeredFundPaymentAllocation: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundTransferLine: { findMany: jest.fn().mockResolvedValue([]) },
      fundAccountSourceBatch: {
        findMany: jest.fn().mockResolvedValue(sourceCurrentBatches.map((b) => ({ id: b.id, previousSourceBatchId: null }))),
        createMany: jest.fn().mockImplementation(async (args: { data: typeof createdDestBatches }) => {
          for (const row of args.data) {
            if (row.registrationId === "reg-b-2") createdDestBatches.push(row);
          }
          return { count: args.data.length };
        })
      },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "proj-1", name: "草海排水改造" }]),
        findUnique: jest.fn().mockResolvedValue({ id: "proj-1", isActive: true })
      },
      projectUpstreamFundFact: { findMany: jest.fn().mockResolvedValue([]) },
      contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
      registeredCompanyTransferExecution: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockImplementation(async (args: { data: Record<string, unknown> }) => ({
          ...args.data,
          reversedAt: null,
          reversedByUserId: null,
          reversalReason: null,
          sourceReversalRegistrationId: null,
          destinationReversalRegistrationId: null,
          createdAt: new Date("2026-12-29T00:00:00.000Z")
        }))
      },
      registeredCompanyTransferExecutionAllocation: {
        createMany: jest.fn().mockImplementation(async (args: { data: typeof createdAllocRows }) => {
          createdAllocRows.push(...args.data);
          return { count: args.data.length };
        })
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-voucher-merge",
          uploadedByUserId: "u-cashier",
          storageStatus: "active",
          contentSha256: "sha-merge",
          purgeReceiptId: null,
          supersedesFileObjectId: null
        })
      },
      $queryRaw: jest.fn().mockImplementation(async (query: { strings?: readonly string[] } | string) => {
        const sql = typeof query === "string" ? query : (query?.strings ?? []).join(" ");
        if (sql.includes("RegisteredFundAccount")) {
          return [{ id: "acc-a" }, { id: "acc-b" }];
        }
        if (sql.includes('FROM "Project"')) {
          return [{ id: "proj-1", isActive: true }];
        }
        if (sql.includes('FROM "CompanyTransferEvent"')) {
          return [{ amount: 0n }];
        }
        return [{ key: "finance_staff" }];
      }),
      $executeRaw: jest.fn().mockResolvedValue(1)
    };
    const prisma = {
      ...tx,
      $transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)
    };
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const replay = { appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue(undefined) };
    const service = new CompanyTransferRegisteredExecutionService(
      prisma as never,
      auth as never,
      audit as never,
      replay as never
    );

    const ctx = await service.getContext("u-cashier", "tr-merge-1");
    expect(ctx.source.availableSourceGroups).toEqual([
      expect.objectContaining({
        groupKey: "project:proj-1",
        projectStatus: "project",
        projectId: "proj-1",
        label: "草海排水改造",
        availableCents: "700000",
        batchCount: 2
      }),
      expect.objectContaining({
        groupKey: "pending",
        projectStatus: "pending",
        projectId: null,
        label: "公司统筹 / 待归属",
        availableCents: "1000000",
        batchCount: 2
      })
    ]);

    await service.execute("u-cashier", "tr-merge-1", {
      paidOn: "2026-12-29",
      amountCents: "500000",
      expectedSourceRegistrationId: "reg-a-1",
      expectedDestinationRegistrationId: "reg-b-1",
      projectAllocations: [
        { projectStatus: "project", projectId: "proj-1", amountCents: "500000" }
      ],
      voucherFileId: "file-voucher-merge",
      confirmationPassword: "pw",
      idempotencyKey: "idem-merge-1"
    });

    // FIFO split across b-proj-1 (3000) + b-proj-2 (2000)
    expect(createdAllocRows).toHaveLength(2);
    expect(createdAllocRows.map((r) => [r.sourceBatchId, r.amountCents])).toEqual([
      ["b-proj-1", 300_000n],
      ["b-proj-2", 200_000n]
    ]);
    // Both allocations share ONE single merged destination batch
    expect(new Set(createdAllocRows.map((r) => r.receivedSourceBatchId)).size).toBe(1);
    expect(createdDestBatches).toHaveLength(1);
    expect(createdDestBatches[0]).toMatchObject({
      projectStatus: "project",
      projectId: "proj-1",
      sourceStatus: "known"
    });
    expect(createdDestBatches[0].amountYuan.toFixed(4)).toBe("5000.0000");
    expect(createdDestBatches[0].sourceName).toContain("合并2笔");
  });

  it("floors 4dp sub-cent tails in decimalToCents() instead of HALF-UP rounding to prevent FIFO overdraw", () => {
    expect(decimalToCents(new Prisma.Decimal("100.0050"))).toBe(10000n);
    expect(decimalToCents(new Prisma.Decimal("100.0060"))).toBe(10000n);
    expect(decimalToCents(new Prisma.Decimal("100.0099"))).toBe(10000n);
    expect(decimalToCents(new Prisma.Decimal("100.0100"))).toBe(10001n);
    expect(decimalToCents(new Prisma.Decimal("0.0099"))).toBe(0n);
  });

  it("sets sourceStatus='pending' and sourceName=null when merging storage batches that contain any pending batch", async () => {
    const createdDestBatches: Array<{
      registrationId: string;
      sourceStatus: string;
      sourceName: string | null;
      amountYuan: Prisma.Decimal;
    }> = [];
    const sourceCurrentBatches = [
      { id: "b-known-1", lineNo: 1, amountYuan: new Prisma.Decimal("300.0060"), sourceStatus: "known", sourceName: "已知来款", projectStatus: "project", projectId: "proj-1", previousSourceBatchId: null },
      { id: "b-pend-1", lineNo: 2, amountYuan: new Prisma.Decimal("200.0000"), sourceStatus: "pending", sourceName: null, projectStatus: "project", projectId: "proj-1", previousSourceBatchId: null }
    ];
    const tx = {
      userPosition: { findMany: jest.fn().mockResolvedValue([{ position: { key: "finance_staff" } }]) },
      companyTransfer: {
        findUnique: jest.fn().mockResolvedValue({
          id: "tr-merge-pending",
          code: "HZ-20261229-PEND",
          kind: "storage",
          protocolVersion: 2,
          status: "approved",
          sourceCompanyId: "comp-a",
          destinationCompanyId: "comp-b",
          sourceProjectId: "proj-1",
          destinationProjectId: null,
          amountCents: 50000n,
          voidedRemainingAmountCents: 0n,
          reason: "含待核对来源合并转存",
          frozenParties: { source: { name: "甲建工" }, destination: { name: "乙建工" } },
          registeredExecutions: []
        }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: "tr-merge-pending",
          code: "HZ-20261229-PEND",
          kind: "storage",
          protocolVersion: 2,
          status: "approved",
          sourceCompanyId: "comp-a",
          destinationCompanyId: "comp-b",
          sourceProjectId: "proj-1",
          destinationProjectId: null,
          amountCents: 50000n,
          voidedRemainingAmountCents: 0n,
          reason: "含待核对来源合并转存",
          frozenParties: { source: { name: "甲建工" }, destination: { name: "乙建工" } },
          originalFundMovementRelationshipId: null
        })
      },
      registeredFundAccount: {
        findFirst: jest.fn().mockImplementation(async (args: { where: { companyEntityId: string } }) =>
          args.where.companyEntityId === "comp-a"
            ? { id: "acc-a", scopeKey: "company:comp-a", kind: "company", companyEntityId: "comp-a", company: { id: "comp-a", name: "甲建工", isActive: true } }
            : { id: "acc-b", scopeKey: "company:comp-b", kind: "company", companyEntityId: "comp-b", company: { id: "comp-b", name: "乙建工", isActive: true } }
        ),
        update: jest.fn().mockResolvedValue({})
      },
      fundAccountBalanceRegistration: {
        findFirst: jest.fn().mockImplementation(async (args: { where: { accountId: string; status?: string }; include?: unknown }) => {
          if (args.where.status === "pending_review") return null;
          if (args.where.accountId === "acc-a") {
            return {
              id: "reg-a-1",
              accountId: "acc-a",
              version: 1,
              asOfDate: "2026-12-01",
              balanceYuan: new Prisma.Decimal("500.0060"),
              coveredExecutionIds: [],
              ...(args.include ? { sources: sourceCurrentBatches } : {})
            };
          }
          return {
            id: "reg-b-1",
            accountId: "acc-b",
            version: 1,
            asOfDate: "2026-12-01",
            balanceYuan: new Prisma.Decimal("100.0000"),
            coveredExecutionIds: [],
            ...(args.include ? { sources: [] } : {})
          };
        }),
        findMany: jest.fn().mockResolvedValue([{ id: "reg-a-1" }]),
        create: jest.fn().mockImplementation(async (args: { data: { kind: string } }) => ({
          id: args.data.kind === "company_transfer_out" ? "reg-a-2" : "reg-b-2",
          ...args.data
        }))
      },
      registeredFundPaymentAllocation: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundTransferLine: { findMany: jest.fn().mockResolvedValue([]) },
      fundAccountSourceBatch: {
        findMany: jest.fn().mockResolvedValue(sourceCurrentBatches.map((b) => ({ id: b.id, previousSourceBatchId: null }))),
        createMany: jest.fn().mockImplementation(async (args: { data: typeof createdDestBatches }) => {
          for (const row of args.data) {
            if (row.registrationId === "reg-b-2") createdDestBatches.push(row);
          }
          return { count: args.data.length };
        })
      },
      registeredCompanyTransferExecution: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockImplementation(async (args: { data: Record<string, unknown> }) => ({
          ...args.data,
          reversedAt: null,
          reversedByUserId: null,
          reversalReason: null,
          sourceReversalRegistrationId: null,
          destinationReversalRegistrationId: null,
          createdAt: new Date("2026-12-29T00:00:00.000Z")
        }))
      },
      registeredCompanyTransferExecutionAllocation: {
        createMany: jest.fn().mockResolvedValue({ count: 2 })
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-voucher-pend",
          uploadedByUserId: "u-cashier",
          storageStatus: "active",
          contentSha256: "sha-pend",
          purgeReceiptId: null,
          supersedesFileObjectId: null
        })
      },
      project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", isActive: true }) },
      projectUpstreamFundFact: { findMany: jest.fn().mockResolvedValue([]) },
      contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockImplementation(async (query: { strings?: readonly string[] } | string) => {
        const sql = typeof query === "string" ? query : (query?.strings ?? []).join(" ");
        if (sql.includes("RegisteredFundAccount")) {
          return [{ id: "acc-a" }, { id: "acc-b" }];
        }
        if (sql.includes('FROM "Project"')) {
          return [{ id: "proj-1", isActive: true }];
        }
        if (sql.includes('FROM "CompanyTransferEvent"')) {
          return [{ amount: 0n }];
        }
        return [{ key: "finance_staff" }];
      }),
      $executeRaw: jest.fn().mockResolvedValue(1)
    };
    const prisma = { ...tx, $transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx) };
    const service = new CompanyTransferRegisteredExecutionService(
      prisma as never,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
      { record: jest.fn().mockResolvedValue(undefined) } as never,
      { appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue(undefined) } as never
    );

    await service.execute("u-cashier", "tr-merge-pending", {
      paidOn: "2026-12-29",
      amountCents: "50000",
      expectedSourceRegistrationId: "reg-a-1",
      expectedDestinationRegistrationId: "reg-b-1",
      projectAllocations: [{ projectStatus: "project", projectId: "proj-1", amountCents: "50000" }],
      voucherFileId: "file-voucher-pend",
      confirmationPassword: "pw",
      idempotencyKey: "idem-merge-pend"
    });

    expect(createdDestBatches).toHaveLength(1);
    expect(createdDestBatches[0]).toMatchObject({
      sourceStatus: "pending",
      sourceName: null
    });
    expect(createdDestBatches[0].amountYuan.toFixed(4)).toBe("500.0000");
  });

  it("releases voidedRemainingAmountCents on prior short-closed V2 repayments when creating a replacement repayment", async () => {
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([{ key: "finance_staff" }])
        .mockResolvedValueOnce([
          { id: "u-dir", key: "finance_director" },
          { id: "u-gm", key: "general_manager" }
        ]),
      $executeRaw: jest.fn().mockResolvedValue(0),
      companyTransfer: {
        findUnique: jest.fn().mockImplementation(async ({ where }: { where: { id?: string; idempotencyKey?: string } }) => {
          if (where.idempotencyKey) return null;
          if (where.id === "loan-1") {
            return {
              id: "loan-1",
              kind: "loan",
              status: "approved",
              sourceCompanyId: "comp-b",
              destinationCompanyId: "comp-a",
              sourceProjectId: null,
              destinationProjectId: null,
              amountCents: 100000n
            };
          }
          return null;
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "repay-short-closed",
            amountCents: 100000n,
            voidedRemainingAmountCents: 40000n
          }
        ]),
        create: jest.fn().mockImplementation(({ data }) => ({ ...data, status: "submitted" }))
      },
      companyTransferEvent: {
        findMany: jest.fn().mockResolvedValue([]),
        aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 0n } })
      },
      registeredCompanyTransferExecution: {
        findMany: jest.fn().mockResolvedValue([{ amountCents: 100000n }])
      },
      companyEntity: {
        findUnique: jest.fn().mockImplementation(({ where }) => ({
          id: where.id,
          name: where.id === "comp-a" ? "甲公司" : "乙公司",
          isActive: true,
          unifiedSocialCreditCode: `91310000${where.id}`
        }))
      },
      approvalInstance: {
        create: jest.fn().mockImplementation(({ data }) => ({ ...data, id: "apr-repay-2" }))
      }
    };
    const prisma = { $transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx) };
    const service = new CompanyTransferService(
      prisma as never,
      {} as never,
      { confirmPassword: async () => undefined } as never,
      { record: async () => undefined } as never,
      { appendConfirmedSourceIfEnabledInTransaction: async () => undefined } as never
    );

    const created = await service.create("u-cashier", {
      kind: "repayment",
      sourceCompanyId: "comp-a",
      destinationCompanyId: "comp-b",
      originalTransferId: "loan-1",
      amountCents: "40000",
      reason: "补还前单已作废剩余金额",
      confirmationPassword: "ok",
      idempotencyKey: "idem-repay-replace-1"
    });
    expect(created.status).toBe("submitted");
  });

  it("stops dispatching cashier SMS reminders in CompanyTransferNotificationService once V2 transfer is short-closed", async () => {
    const findUnique = jest.fn().mockResolvedValue({
      id: "tr-short-1",
      protocolVersion: 2,
      status: "approved",
      approvalInstanceId: "apr-1",
      applicantUserId: "u-app",
      code: "HZ-20261229-SHORT",
      amountCents: 100000n,
      voidedRemainingAmountCents: 40000n,
      frozenParties: { source: { name: "甲公司" }, destination: { name: "乙公司" } },
      sourceProjectId: null,
      destinationProjectId: null,
      approvedAt: new Date("2026-12-28T00:00:00Z"),
      createdAt: new Date("2026-12-28T00:00:00Z"),
      requiresParallelRepaymentApproval: false,
      originalTransferId: null,
      originalProxyId: null,
      originalFundMovementRelationshipId: null,
      originalInterEntityRelationshipId: null,
      originalOperationalPaymentId: null
    });
    const tx = {
      companyTransfer: { findUnique },
      registeredCompanyTransferExecution: {
        findMany: jest.fn().mockResolvedValue([{ status: "confirmed", amountCents: 60000n }])
      },
      $queryRaw: jest.fn().mockResolvedValue([{ key: "finance_staff" }])
    };
    const svc = new CompanyTransferNotificationService({} as never, { available: () => true } as never);
    const msg = await (
      svc as unknown as {
        currentCashMessage: (
          client: typeof tx,
          intent: { businessId: string; metadata: { recipientId: string; key: string } }
        ) => Promise<unknown>;
      }
    ).currentCashMessage(tx, {
      businessId: "tr-short-1",
      metadata: { recipientId: "u-cashier", key: "registered_execution" }
    });
    expect(findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ voidedRemainingAmountCents: true })
      })
    );
    expect(msg).toBeNull();
  });

  it("retries PostgreSQL 40P01 via withSerializableRetry on execute() and reverse() and maps exhausted conflicts to HTTP 409", async () => {
    const deadlock = { code: "P2010", meta: { code: "40P01", message: "deadlock detected" } };
    const execTx = jest.fn().mockRejectedValue(deadlock);
    const execPrisma = {
      $queryRaw: jest.fn().mockResolvedValue([{ key: "finance_staff" }]),
      registeredCompanyTransferExecution: { findUnique: jest.fn().mockResolvedValue(null) },
      $transaction: execTx
    };
    const execService = new CompanyTransferRegisteredExecutionService(
      execPrisma as never,
      { confirmPassword: async () => undefined } as never,
      { record: async () => undefined } as never,
      { appendConfirmedSourceIfEnabledInTransaction: async () => undefined } as never
    );

    await expect(
      execService.execute("u-cashier", "tr-v2", {
        paidOn: "2026-12-14",
        amountCents: "100000",
        expectedSourceRegistrationId: "reg-src",
        expectedDestinationRegistrationId: "reg-dst",
        sourceAllocations: [{ sourceBatchId: "batch-1", amountCents: "100000" }],
        voucherFileId: "file-v-1",
        confirmationPassword: "pwd",
        idempotencyKey: "idem-deadlock-exec-1"
      })
    ).rejects.toMatchObject({ status: 409, message: "公司互转实付遇到并发变化，请刷新后重试" });
    expect(execTx).toHaveBeenCalledTimes(3);

    const revTx = jest.fn().mockRejectedValue(deadlock);
    const revPrisma = {
      $queryRaw: jest.fn().mockResolvedValue([{ key: "finance_director" }]),
      registeredCompanyTransferExecution: { findUnique: jest.fn().mockResolvedValue(null) },
      $transaction: revTx
    };
    const revService = new CompanyTransferRegisteredExecutionService(
      revPrisma as never,
      { confirmPassword: async () => undefined } as never,
      { record: async () => undefined } as never,
      { appendConfirmedSourceIfEnabledInTransaction: async () => undefined } as never
    );

    await expect(
      revService.reverse("u-fd", "tr-v2", "exec-1", {
        reason: "测试冲销死锁重试",
        confirmationPassword: "pwd",
        idempotencyKey: "idem-deadlock-rev-1"
      })
    ).rejects.toMatchObject({ status: 409, message: "公司互转冲销遇到并发变化，请刷新后重试" });
    expect(revTx).toHaveBeenCalledTimes(3);
  });
});
