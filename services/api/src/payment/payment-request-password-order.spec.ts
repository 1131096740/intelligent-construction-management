import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { PaymentAmountService } from "./payment-amount.service";
import { PaymentRequestService } from "./payment-request.service";

describe("PaymentRequest password verification order", () => {
  it("checks payment existence, finance role, and state before bcrypt on recordExecution and recordFinance", async () => {
    const auth = {
      preparePasswordConfirmation: jest.fn(),
      assertConfirmedPasswordInTransaction: jest.fn(),
      confirmPassword: jest.fn()
    };
    const prisma = {
      paymentExecution: { findUnique: jest.fn().mockResolvedValue(null) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          projectId: "project-1",
          paymentSubjectType: "our_company",
          signingSubjectType: "our_company",
          contractId: "contract-1",
          contractVersionId: "cv-1",
          updatedAt: new Date("2026-11-01T00:00:00.000Z"),
          remainingWithdrawnCents: null,
          status: "approved_pending_payment",
          paidAmountCents: 0n
        })
      },
      financeRecord: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findUnique: jest.fn().mockResolvedValue({ id: "unauthorized-user", isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn()
    };
    const service = new PaymentRequestService(
      new PaymentAmountService(),
      prisma as never,
      { record: jest.fn() } as never,
      {} as never,
      auth as never,
      undefined,
      undefined,
      { lockFundingContext: jest.fn(), allocateExecution: jest.fn() } as never
    );

    await expect(
      service.recordExecution("payment-1", "unauthorized-user", {
        amountCents: "1000",
        paidAt: "2026-11-01",
        expectedPaymentUpdatedAt: "2026-11-01T00:00:00.000Z",
        idempotencyKey: "11111111-1111-4111-8111-111111111111",
        voucherFileId: "file-1",
        confirmationPassword: "wrong"
      } as never)
    ).rejects.toThrow(ForbiddenException);

    await expect(
      service.recordFinance("payment-1", "finance-1", {
        amountCents: "1000",
        occurredAt: "2026-11-01T00:00:00.000Z",
        confirmationPassword: "wrong"
      })
    ).rejects.toThrow("付款尚未登记实付，不能做财务入账");

    expect(auth.preparePasswordConfirmation).not.toHaveBeenCalled();
    expect(auth.confirmPassword).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(new BadRequestException()).toBeInstanceOf(BadRequestException);
  });
});
