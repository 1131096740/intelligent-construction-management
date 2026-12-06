import { BadRequestException } from "@nestjs/common";
import { ExpenseClaimService } from "./expense-claim.service";

const payment = {
  amountCents: "100",
  paidAt: "2026-02-28",
  voucherFileId: "voucher-one",
  paymentMethod: "转账",
  confirmationPassword: ""
};

describe("Expense claim payment input boundaries", () => {
  it("rejects a nonexistent calendar date before starting a payment transaction", async () => {
    const prisma = { $transaction: jest.fn() };
    const service = new ExpenseClaimService(prisma as never, {} as never, {} as never);
    await expect(service.recordReimbursementPayment("claim-one", "actor-one", {
      ...payment, paidAt: "2026-02-30"
    })).rejects.toThrow("付款日期格式不正确");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each(["-1", "NaN", "9223372036854775808"])("rejects invalid payment amount %s", async (amountCents) => {
    const prisma = { $transaction: jest.fn() };
    const service = new ExpenseClaimService(prisma as never, {} as never, {} as never);
    await expect(service.recordReimbursementPayment("claim-one", "actor-one", { ...payment, amountCents }))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
