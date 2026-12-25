import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

describe("Phase 3 regular expense claim payment execution reversal frontend", () => {
  it("ExpenseClaimDetailPage.vue wires *WithCapability guard and controlled reversal dialog", () => {
    const detailSource = readFileSync(
      resolve(__dirname, "./ExpenseClaimDetailPage.vue"),
      "utf8"
    );
    expect(detailSource).toContain("reverseExpenseClaimPaymentExecutionWithCapability");
    expect(detailSource).toContain("冲销报销实付记录");
    expect(detailSource).toContain("本人登录密码二次确认");
    expect(detailSource).toContain("@reverse-payment=\"openReversePaymentExecutionDialog\"");
  });

  it("ExpenseClaimNonLoanFundsCard.vue renders reversed badge, blocked reason, and reversePayment action", () => {
    const cardSource = readFileSync(
      resolve(__dirname, "./components/ExpenseClaimNonLoanFundsCard.vue"),
      "utf8"
    );
    expect(cardSource).toContain("payment.status === 'reversed'");
    expect(cardSource).toContain("payment.canReverse");
    expect(cardSource).toContain("payment.reverseBlockedReason");
    expect(cardSource).toContain("emit('reversePayment', payment)");
    expect(cardSource).toContain("冲销实付");
  });

  it("expense-claim.api.ts posts to /expense-claims/:claimId/payment-executions/:executionId/reverse", async () => {
    setActiveStoreRegistry(createStoreRegistry());
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          executionId: "exec-1",
          expenseClaimId: "claim-1",
          paidAmountCents: "0",
          status: "approved_pending_payment",
          reversalRegistrationId: "reg-exp-rev-1",
          replayed: false
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { reverseExpenseClaimPaymentExecution } = await import(
        "../../api/expense-claim.api"
      );
      const res = await reverseExpenseClaimPaymentExecution("claim-1", "exec-1", {
        reason: "录错金额重付",
        confirmationPassword: "secret",
        expectedRegistrationId: "reg-3",
        idempotencyKey: "11111111-1111-4111-8111-111111111111"
      });
      expect(res).toMatchObject({
        executionId: "exec-1",
        expenseClaimId: "claim-1",
        status: "approved_pending_payment",
        reversalRegistrationId: "reg-exp-rev-1"
      });
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toContain("/expense-claims/claim-1/payment-executions/exec-1/reverse");
      expect(init.method).toBe("POST");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
