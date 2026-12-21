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
});
