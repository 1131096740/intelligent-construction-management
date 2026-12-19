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
});
