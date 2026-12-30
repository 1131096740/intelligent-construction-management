import * as registeredPaymentDomain from "./registered-payment-domain";
import { RegisteredPaymentExecutionService } from "./registered-payment-execution.service";

describe("RegisteredPaymentExecutionService.recordedItems legacy compatibility (P0-22)", () => {
  it("returns legacy PaymentExecution records even when RegisteredPaymentFunding is empty", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      registeredPaymentFunding: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "exec-legacy-1",
            paymentRequestId: "pay-legacy-1",
            executedByUserId: "cashier-1",
            companyEntityNameSnapshot: "建工智管建设有限公司",
            amountCents: 12800000n,
            paidAt: new Date("2026-10-01T00:00:00.000Z"),
            createdAt: new Date("2026-10-01T02:00:00.000Z"),
            voucherFileId: "voucher-legacy-1",
            idempotencyKey: "legacy-key-1"
          }
        ])
      },
      paymentRequest: {
        findUnique: jest.fn().mockResolvedValue({
          id: "pay-legacy-1",
          code: "FK-2026-006",
          projectId: "proj-1",
          contractId: "c-1",
          paymentSubjectType: "our_company",
          sourceType: "settlement",
          paymentMatter: "历史进度款"
        })
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ name: "出纳甲" })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({ name: "示范项目" })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({ counterparty: "昆明供应商" })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx))
    };
    const service = new RegisteredPaymentExecutionService(prisma as never);
    jest.spyOn(service as never, "canRegister" as never).mockResolvedValue(true as never);
    jest
      .spyOn(registeredPaymentDomain, "currentRegisteredPaymentDomain")
      .mockResolvedValue({ supportedDomain: true } as never);

    const result = await service.recordedItems("cashier-1");
    expect(result.total).toBe(1);
    expect(result.items[0]).toMatchObject({
      executionId: "exec-legacy-1",
      code: "FK-2026-006",
      actualPayerName: "建工智管建设有限公司",
      voucherPending: false,
      canSupplementVoucher: false,
      amountCents: "12800000"
    });
  });

  it("short-circuits in a single execution query when no executions exist", async () => {
    const tx = {
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      registeredPaymentFunding: { findMany: jest.fn() },
      paymentRequest: { findMany: jest.fn(), findUnique: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx))
    };
    const service = new RegisteredPaymentExecutionService(prisma as never);
    jest.spyOn(service as never, "canRegister" as never).mockResolvedValue(true as never);

    const result = await service.recordedItems("cashier-1");
    expect(result).toEqual({ items: [], total: 0 });
    expect(tx.paymentExecution.findMany).toHaveBeenCalledTimes(1);
    expect(tx.registeredPaymentFunding.findMany).not.toHaveBeenCalled();
    expect(tx.paymentRequest.findMany).not.toHaveBeenCalled();
  });

  it("batches related lookups via IN filters with zero full-table scan and zero N+1 findUnique calls", async () => {
    const executions = [
      {
        id: "exec-1",
        paymentRequestId: "pr-1",
        executedByUserId: "u-1",
        companyEntityNameSnapshot: "公司A",
        amountCents: 10000n,
        paidAt: new Date("2026-10-01T00:00:00.000Z"),
        createdAt: new Date("2026-10-01T02:00:00.000Z"),
        voucherFileId: null,
        idempotencyKey: "k-1"
      },
      {
        id: "exec-2",
        paymentRequestId: "pr-2",
        executedByUserId: "u-2",
        companyEntityNameSnapshot: "公司B",
        amountCents: 20000n,
        paidAt: new Date("2026-10-02T00:00:00.000Z"),
        createdAt: new Date("2026-10-02T02:00:00.000Z"),
        voucherFileId: "v-2",
        idempotencyKey: "k-2"
      },
      {
        id: "exec-wage",
        paymentRequestId: "pr-wage",
        executedByUserId: "u-1",
        companyEntityNameSnapshot: "公司C",
        amountCents: 30000n,
        paidAt: new Date("2026-10-03T00:00:00.000Z"),
        createdAt: new Date("2026-10-03T02:00:00.000Z"),
        voucherFileId: null,
        idempotencyKey: "k-wage"
      }
    ];
    const tx = {
      paymentExecution: {
        findMany: jest.fn()
          .mockResolvedValueOnce(executions)
          .mockResolvedValueOnce([
            { id: "exec-1", paymentRequestId: "pr-1" },
            { id: "exec-2", paymentRequestId: "pr-2" },
            { id: "exec-wage", paymentRequestId: "pr-wage" }
          ])
      },
      registeredPaymentFunding: {
        findMany: jest.fn().mockResolvedValue([
          { executionId: "exec-1", actualPayerKind: "company", actualPayerSnapshot: { name: "实付公司A" } },
          { executionId: "exec-2", actualPayerKind: "public_cash", actualPayerSnapshot: null }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pr-1", code: "FK-1", projectId: "p-1", contractId: "c-1", affiliateContractFactId: null, contractVersionId: "cv-1", paymentSubjectType: "our_company", sourceType: "settlement", paymentMatter: "事项1" },
          { id: "pr-2", code: "FK-2", projectId: "p-2", contractId: null, affiliateContractFactId: "aff-2", contractVersionId: "cv-2", paymentSubjectType: "our_company", sourceType: "contract_due", paymentMatter: "事项2" },
          { id: "pr-wage", code: "FK-W", projectId: "p-1", contractId: "c-1", affiliateContractFactId: null, contractVersionId: "cv-1", paymentSubjectType: "our_company", sourceType: "settlement", paymentMatter: "工资" }
        ]),
        findUnique: jest.fn()
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "cv-1", signingSubjectType: "our_company" },
          { id: "cv-2", signingSubjectType: "our_company" }
        ])
      },
      paymentExecutionWagePayableBinding: {
        findMany: jest.fn().mockResolvedValue([{ paymentExecutionId: "exec-wage" }])
      },
      historicalWageSummaryPaymentExecutionLink: {
        findMany: jest.fn().mockResolvedValue([])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "u-1", name: "出纳一" },
          { id: "u-2", name: "出纳二" }
        ]),
        findUnique: jest.fn()
      },
      registeredPaymentVoucher: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn()
      },
      project: {
        findMany: jest.fn().mockResolvedValue([
          { id: "p-1", name: "项目一" },
          { id: "p-2", name: "项目二" }
        ]),
        findUnique: jest.fn()
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([{ id: "c-1", counterparty: "供应商一" }]),
        findUnique: jest.fn()
      },
      projectAffiliateContractFact: {
        findMany: jest.fn().mockResolvedValue([{ id: "aff-2", counterpartyName: "挂靠收款方" }]),
        findUnique: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx))
    };
    const service = new RegisteredPaymentExecutionService(prisma as never);
    jest.spyOn(service as never, "canRegister" as never).mockResolvedValue(true as never);

    const result = await service.recordedItems("cashier-1");
    expect(result.total).toBe(2);
    expect(result.items[0]).toMatchObject({
      executionId: "exec-1",
      projectName: "项目一",
      payeeName: "供应商一",
      registeredByName: "出纳一",
      actualPayerName: "实付公司A",
      voucherPending: true,
      canSupplementVoucher: true
    });
    expect(result.items[1]).toMatchObject({
      executionId: "exec-2",
      projectName: "项目二",
      payeeName: "挂靠收款方",
      registeredByName: "出纳二",
      actualPayerName: "公共现金",
      voucherPending: false,
      canSupplementVoucher: false
    });
    expect(tx.registeredPaymentFunding.findMany).toHaveBeenCalledWith({
      where: { executionId: { in: ["exec-1", "exec-2", "exec-wage"] } }
    });
    expect(tx.paymentRequest.findMany).toHaveBeenCalledTimes(1);
    expect(tx.user.findMany).toHaveBeenCalledTimes(1);
    expect(tx.project.findMany).toHaveBeenCalledTimes(1);
    expect(tx.contract.findMany).toHaveBeenCalledTimes(1);
    expect(tx.projectAffiliateContractFact.findMany).toHaveBeenCalledTimes(1);
    expect(tx.registeredPaymentVoucher.findMany).toHaveBeenCalledWith({
      where: { executionId: { in: ["exec-1"] } },
      select: { executionId: true, fileId: true }
    });
    expect(tx.paymentRequest.findUnique).not.toHaveBeenCalled();
    expect(tx.user.findUnique).not.toHaveBeenCalled();
    expect(tx.registeredPaymentVoucher.findUnique).not.toHaveBeenCalled();
    expect(tx.project.findUnique).not.toHaveBeenCalled();
    expect(tx.contract.findUnique).not.toHaveBeenCalled();
    expect(tx.projectAffiliateContractFact.findUnique).not.toHaveBeenCalled();
  });

  it("excludes #682 Option A and v2 takeover-root upward contracts from recordedItems and workItems", async () => {
    const upwardRootDraft = {
      historicalTakeover: true,
      relationship: "upward",
      simpleTakeover: { entry: "simple_takeover" },
      historicalUpwardAuthority: {
        companyEntityId: "comp-1",
        companyEntityVersionId: "comp-v1",
        companyName: "我方公司",
        affiliate: { assignmentId: "aff-1", businessPartyVersionId: "bp-v1", name: "总包方" }
      }
    };
    const now = new Date("2026-12-20T00:00:00.000Z");
    const executions = [
      {
        id: "exec-ok",
        paymentRequestId: "pr-ok",
        executedByUserId: "u-1",
        companyEntityNameSnapshot: "正常公司",
        amountCents: 10000n,
        paidAt: now,
        createdAt: now,
        voucherFileId: "v-1",
        idempotencyKey: "k-ok"
      },
      {
        id: "exec-opt-a",
        paymentRequestId: "pr-opt-a",
        executedByUserId: "u-1",
        companyEntityNameSnapshot: "我方公司",
        amountCents: 20000n,
        paidAt: now,
        createdAt: now,
        voucherFileId: "v-2",
        idempotencyKey: "k-opt-a"
      },
      {
        id: "exec-v2-up",
        paymentRequestId: "pr-v2-up",
        executedByUserId: "u-1",
        companyEntityNameSnapshot: "我方公司",
        amountCents: 30000n,
        paidAt: now,
        createdAt: now,
        voucherFileId: "v-3",
        idempotencyKey: "k-v2-up"
      }
    ];
    const requests = [
      {
        id: "pr-ok",
        code: "FK-OK-1",
        projectId: "p-1",
        contractId: "c-ok",
        affiliateContractFactId: null,
        contractVersionId: "cv-ok",
        paymentSubjectType: "our_company",
        sourceType: "settlement",
        status: "approved_pending_payment",
        requestedAmountCents: 10000n,
        approvedAmountCents: 10000n,
        paidAmountCents: 0n,
        remainingWithdrawnCents: null,
        createdAt: now,
        updatedAt: now,
        paymentMatter: "正常下游付款"
      },
      {
        id: "pr-opt-a",
        code: "FK-UP-A",
        projectId: "p-1",
        contractId: "c-up-a",
        affiliateContractFactId: null,
        contractVersionId: "cv-up-a",
        paymentSubjectType: "our_company",
        sourceType: "settlement",
        status: "approved_pending_payment",
        requestedAmountCents: 20000n,
        approvedAmountCents: 20000n,
        paidAmountCents: 0n,
        remainingWithdrawnCents: null,
        createdAt: now,
        updatedAt: now,
        paymentMatter: "误入OptionA对上"
      },
      {
        id: "pr-v2-up",
        code: "FK-UP-V2",
        projectId: "p-1",
        contractId: "c-up-v2",
        affiliateContractFactId: null,
        contractVersionId: "cv-up-v2",
        paymentSubjectType: "our_company",
        sourceType: "contract_due",
        status: "approved_pending_payment",
        requestedAmountCents: 30000n,
        approvedAmountCents: 30000n,
        paidAmountCents: 0n,
        remainingWithdrawnCents: null,
        createdAt: now,
        updatedAt: now,
        paymentMatter: "误入v2变更对上"
      }
    ];
    const versionsById = new Map<string, Record<string, unknown>>([
      ["cv-ok", { id: "cv-ok", contractId: "c-ok", signingSubjectType: "our_company", draftData: { relationship: "inside" } }],
      ["cv-up-a", { id: "cv-up-a", contractId: "c-up-a", signingSubjectType: "our_company", draftData: upwardRootDraft }],
      ["cv-up-v2", { id: "cv-up-v2", contractId: "c-up-v2", signingSubjectType: "our_company", draftData: {} }],
      ["cv-up-v1-root", { id: "cv-up-v1-root", contractId: "c-up-v2", signingSubjectType: "our_company", draftData: upwardRootDraft }]
    ]);
    const tx = {
      paymentExecution: {
        findMany: jest.fn(async (args?: { where?: { paymentRequestId?: string | { in: string[] } } }) => {
          if (args?.where?.paymentRequestId && typeof args.where.paymentRequestId === "object") {
            const set = new Set(args.where.paymentRequestId.in);
            return executions.filter((e) => set.has(e.paymentRequestId));
          }
          if (typeof args?.where?.paymentRequestId === "string") {
            return [];
          }
          return executions;
        })
      },
      registeredPaymentFunding: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue(requests),
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
          requests.find((r) => r.id === where.id) ?? null
        )
      },
      contractVersion: {
        findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
          where.id.in.map((id) => versionsById.get(id)).filter(Boolean)
        ),
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
          versionsById.get(where.id) ?? null
        )
      },
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([
          { contractId: "c-up-v2", contractVersionId: "cv-up-v1-root" }
        ])
      },
      paymentExecutionWagePayableBinding: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null)
      },
      historicalWageSummaryPaymentExecutionLink: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null)
      },
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ai-ok",
            businessType: "payment_request",
            businessId: "pr-ok",
            flowType: "payment.approve",
            status: "approved",
            applicantUserId: "u-app",
            createdAt: now,
            updatedAt: now
          }
        ])
      },
      user: { findMany: jest.fn().mockResolvedValue([{ id: "u-1", name: "出纳一" }]) },
      registeredPaymentVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "p-1", name: "项目一" }]),
        findUnique: jest.fn().mockResolvedValue({ name: "项目一" })
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([{ id: "c-ok", counterparty: "供应商一" }]),
        findUnique: jest.fn().mockResolvedValue({ counterparty: "供应商一" })
      },
      projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const prisma = {
      $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx))
    };
    const service = new RegisteredPaymentExecutionService(prisma as never);
    jest.spyOn(service as never, "canRegister" as never).mockResolvedValue(true as never);
    jest
      .spyOn((service as unknown as { roles: { resolveActiveRoleScopesInTransaction: unknown } }).roles, "resolveActiveRoleScopesInTransaction" as never)
      .mockResolvedValue(["finance_staff"] as never);

    const recorded = await service.recordedItems("cashier-1");
    expect(recorded.items.map((item) => item.paymentRequestId)).toEqual(["pr-ok"]);

    const pending = await service.workItems("cashier-1");
    expect(pending.items.map((item) => item.paymentRequestId)).toEqual(["pr-ok"]);
  });

  it("Wave 4A Item 6B: marks 0-yuan full outbound-loan offset as voucherPending=false and canSupplementVoucher=false while keeping cash executions pending", async () => {
    const now = new Date("2026-12-22T00:00:00.000Z");
    const executions = [
      {
        id: "exec-full-offset",
        paymentRequestId: "pr-full-offset",
        executedByUserId: "u-1",
        companyEntityNameSnapshot: null,
        amountCents: 800000n,
        paidAt: now,
        createdAt: now,
        voucherFileId: null,
        idempotencyKey: "k-full-offset"
      },
      {
        id: "exec-partial-cash",
        paymentRequestId: "pr-partial-cash",
        executedByUserId: "u-1",
        companyEntityNameSnapshot: "甲公司",
        amountCents: 1000000n,
        paidAt: now,
        createdAt: now,
        voucherFileId: null,
        idempotencyKey: "k-partial-cash"
      }
    ];
    const tx = {
      paymentExecution: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce(executions)
          .mockResolvedValueOnce([
            { id: "exec-full-offset", paymentRequestId: "pr-full-offset" },
            { id: "exec-partial-cash", paymentRequestId: "pr-partial-cash" }
          ])
      },
      registeredPaymentFunding: {
        findMany: jest.fn().mockResolvedValue([
          {
            executionId: "exec-partial-cash",
            actualPayerKind: "company",
            actualPayerSnapshot: { name: "甲公司对公户" }
          }
        ])
      },
      paymentExecutionOutboundLoanOffset: {
        findMany: jest.fn().mockResolvedValue([
          { paymentExecutionId: "exec-full-offset", cashPaidCents: 0n },
          { paymentExecutionId: "exec-partial-cash", cashPaidCents: 600000n }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pr-full-offset",
            code: "FK-OFF-001",
            projectId: "p-1",
            contractId: "c-1",
            affiliateContractFactId: null,
            contractVersionId: "cv-1",
            paymentSubjectType: "our_company",
            sourceType: "settlement",
            paymentMatter: "全额抵扣对外出借"
          },
          {
            id: "pr-partial-cash",
            code: "FK-OFF-002",
            projectId: "p-1",
            contractId: "c-1",
            affiliateContractFactId: null,
            contractVersionId: "cv-1",
            paymentSubjectType: "our_company",
            sourceType: "settlement",
            paymentMatter: "部分抵扣+现金打款"
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "cv-1", contractId: "c-1", signingSubjectType: "our_company", draftData: {} }
        ])
      },
      paymentExecutionWagePayableBinding: { findMany: jest.fn().mockResolvedValue([]) },
      historicalWageSummaryPaymentExecutionLink: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([{ id: "u-1", name: "出纳甲" }]) },
      registeredPaymentVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p-1", name: "示范项目" }]) },
      contract: { findMany: jest.fn().mockResolvedValue([{ id: "c-1", counterparty: "供应商A" }]) },
      projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const prisma = {
      $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx))
    };
    const service = new RegisteredPaymentExecutionService(prisma as never);
    jest.spyOn(service as never, "canRegister" as never).mockResolvedValue(true as never);

    const recorded = await service.recordedItems("cashier-1");
    expect(recorded.total).toBe(2);

    const fullOffsetItem = recorded.items.find((item) => item.executionId === "exec-full-offset");
    expect(fullOffsetItem).toMatchObject({
      voucherPending: false,
      canSupplementVoucher: false,
      actualPayerName: "对外出借全额抵扣（0元打款）"
    });

    const partialCashItem = recorded.items.find((item) => item.executionId === "exec-partial-cash");
    expect(partialCashItem).toMatchObject({
      voucherPending: true,
      canSupplementVoucher: true,
      actualPayerName: "甲公司对公户"
    });
  });

  it("B21: enforces visibleProjectIds isolation and reflects refunds, confirmed corrections, correctedPaidAt, and clears voucherPending on 100% refund", async () => {
    const paidAt = new Date("2026-12-01T00:00:00.000Z");
    const correctedPaidAt = new Date("2026-11-20T00:00:00.000Z");
    const tx = {
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "exec-visible-corr",
            paymentRequestId: "pr-visible-1",
            executedByUserId: "u-1",
            companyEntityNameSnapshot: "甲公司",
            amountCents: 100_000n,
            paidAt,
            createdAt: paidAt,
            voucherFileId: "v-1",
            idempotencyKey: "k-1"
          },
          {
            id: "exec-full-refund",
            paymentRequestId: "pr-visible-2",
            executedByUserId: "u-1",
            companyEntityNameSnapshot: "甲公司",
            amountCents: 50_000n,
            paidAt,
            createdAt: paidAt,
            voucherFileId: null,
            idempotencyKey: "k-2"
          },
          {
            id: "exec-hidden-proj",
            paymentRequestId: "pr-hidden",
            executedByUserId: "u-1",
            companyEntityNameSnapshot: "乙公司",
            amountCents: 99_000n,
            paidAt,
            createdAt: paidAt,
            voucherFileId: "v-2",
            idempotencyKey: "k-3"
          }
        ])
      },
      registeredPaymentFunding: {
        findMany: jest.fn().mockResolvedValue([
          { executionId: "exec-full-refund", actualPayerKind: "participating_company", actualPayerSnapshot: { name: "甲公司对公户" } }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pr-visible-1", code: "FK-1", projectId: "p-visible", contractId: "c-1", contractVersionId: "cv-1", paymentSubjectType: "our_company", sourceType: "settlement" },
          { id: "pr-visible-2", code: "FK-2", projectId: "p-visible", contractId: "c-1", contractVersionId: "cv-1", paymentSubjectType: "our_company", sourceType: "settlement" },
          { id: "pr-hidden", code: "FK-HIDDEN", projectId: "p-other", contractId: "c-1", contractVersionId: "cv-1", paymentSubjectType: "our_company", sourceType: "settlement" }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "cv-1", contractId: "c-1", signingSubjectType: "our_company", draftData: {} }
        ])
      },
      paymentExecutionWagePayableBinding: { findMany: jest.fn().mockResolvedValue([]) },
      historicalWageSummaryPaymentExecutionLink: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionOutboundLoanOffset: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionRefund: {
        findMany: jest.fn().mockResolvedValue([
          { paymentExecutionId: "exec-visible-corr", amountCents: 20_000n },
          { paymentExecutionId: "exec-full-refund", amountCents: 50_000n }
        ])
      },
      paymentExecutionCorrection: {
        findMany: jest.fn().mockResolvedValue([
          {
            paymentExecutionId: "exec-visible-corr",
            amountDeltaCents: -10_000n,
            correctedPaidAt,
            confirmedAt: new Date("2026-12-05T00:00:00.000Z"),
            createdAt: new Date("2026-12-05T00:00:00.000Z")
          }
        ])
      },
      user: { findMany: jest.fn().mockResolvedValue([{ id: "u-1", name: "出纳甲" }]) },
      registeredPaymentVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p-visible", name: "可见项目" }]) },
      contract: { findMany: jest.fn().mockResolvedValue([{ id: "c-1", counterparty: "供应商A" }]) },
      projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const prisma = {
      $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx))
    };
    const visibility = {
      visibleProjectIdsInTransaction: jest.fn().mockResolvedValue(["p-visible"])
    };
    const service = new RegisteredPaymentExecutionService(prisma as never, undefined, visibility as never);
    jest.spyOn(service as never, "canRegister" as never).mockResolvedValue(true as never);

    const recorded = await service.recordedItems("cashier-1");
    expect(recorded.items.map((i) => i.executionId)).toEqual(["exec-visible-corr", "exec-full-refund"]);
    expect(recorded.items.find((i) => i.executionId === "exec-visible-corr")).toMatchObject({
      amountCents: "70000",
      originalAmountCents: "100000",
      refundedAmountCents: "20000",
      paidAt: "2026-11-20"
    });
    expect(recorded.items.find((i) => i.executionId === "exec-full-refund")).toMatchObject({
      amountCents: "0",
      fullyRefunded: true,
      voucherPending: false,
      canSupplementVoucher: false
    });
    expect(tx.paymentExecutionOutboundLoanOffset.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: "confirmed",
          reversedAt: null
        })
      })
    );
    expect(tx.paymentExecutionCorrection.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ confirmedAt: "asc" }, { createdAt: "asc" }, { id: "asc" }]
      })
    );
  });
});
