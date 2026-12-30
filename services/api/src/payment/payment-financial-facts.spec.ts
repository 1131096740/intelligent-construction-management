import {
  correctionDeltaCents,
  effectiveApprovedPayableCents,
  netPaidAfterCorrection,
  netPaidAfterRefund,
  paymentStatusForNetPaid,
  remainingRefundableCents,
  settlementStatusForNetPaid
} from "./payment-financial-facts";

describe("payment financial facts", () => {
  it("shows original paid 10, refund 2 and net paid 8 without rewriting the original payment", () => {
    expect(netPaidAfterRefund(1000n, 200n)).toBe(800n);
    expect(remainingRefundableCents(1000n, 200n)).toBe(800n);
  });

  it("rejects refunds that exceed the original payment or the current net paid amount", () => {
    expect(remainingRefundableCents(1000n, 1000n)).toBe(0n);
    expect(remainingRefundableCents(1000n, 1001n)).toBe(-1n);
    expect(netPaidAfterRefund(800n, 900n)).toBe(-100n);
  });

  it("reopens the payment request after a refund while keeping paid status when still fully paid", () => {
    expect(paymentStatusForNetPaid(800n, 1000n)).toBe("partially_paid");
    expect(paymentStatusForNetPaid(1000n, 1000n)).toBe("paid");
    expect(paymentStatusForNetPaid(0n, 1000n)).toBe("approved_pending_payment");
    expect(paymentStatusForNetPaid(1200n, 1000n)).toBe("paid");
  });

  it("returns the settlement to effective when a refund removes all paid amount", () => {
    expect(settlementStatusForNetPaid(0n, 1000n)).toBe("effective");
    expect(settlementStatusForNetPaid(1n, 1000n)).toBe("partially_paid");
    expect(settlementStatusForNetPaid(1000n, 1000n)).toBe("paid");
  });

  it("accounts for extraCoveredCents (proxy payment / contract_due allocation) when resolving settlement status", () => {
    expect(settlementStatusForNetPaid(600n, 1000n, 400n)).toBe("paid");
    expect(settlementStatusForNetPaid(0n, 1000n, 1000n)).toBe("paid");
    expect(settlementStatusForNetPaid(0n, 1000n, 400n)).toBe("partially_paid");
    expect(settlementStatusForNetPaid(300n, 1000n, 400n)).toBe("partially_paid");
    expect(settlementStatusForNetPaid(0n, 1000n, 0n)).toBe("effective");
  });

  it("uses the signed corrected amount delta for reversal and re-registration", () => {
    expect(correctionDeltaCents(1000n, 800n)).toBe(-200n);
    expect(correctionDeltaCents(800n, 1000n)).toBe(200n);
    expect(netPaidAfterCorrection(1000n, 1000n, 800n)).toBe(800n);
    expect(netPaidAfterCorrection(1000n, 800n, 1000n)).toBe(1200n);
  });

  it("keeps a paid 10 with a 2 correction on a different execution independent", () => {
    // 1000 + 500 gross paid, correcting the first execution to 800 leaves 1300.
    const currentPaid = 1500n;
    expect(netPaidAfterCorrection(currentPaid, 1000n, 800n)).toBe(1300n);
  });

  describe("remainingWithdrawnCents handling", () => {
    it("computes effectiveApprovedPayableCents accurately and floors at 0n", () => {
      expect(effectiveApprovedPayableCents(1000n)).toBe(1000n);
      expect(effectiveApprovedPayableCents(1000n, null)).toBe(1000n);
      expect(effectiveApprovedPayableCents(1000n, 0n)).toBe(1000n);
      expect(effectiveApprovedPayableCents(1000n, 600n)).toBe(400n);
      expect(effectiveApprovedPayableCents(1000n, 1000n)).toBe(0n);
      expect(effectiveApprovedPayableCents(1000n, 1200n)).toBe(0n);
    });

    it("preserves normal status transitions when remainingWithdrawnCents is undefined, null, or 0n", () => {
      for (const withdrawn of [undefined, null, 0n] as const) {
        expect(paymentStatusForNetPaid(0n, 1000n, withdrawn)).toBe("approved_pending_payment");
        expect(paymentStatusForNetPaid(-1n, 1000n, withdrawn)).toBe("approved_pending_payment");
        expect(paymentStatusForNetPaid(1n, 1000n, withdrawn)).toBe("partially_paid");
        expect(paymentStatusForNetPaid(999n, 1000n, withdrawn)).toBe("partially_paid");
        expect(paymentStatusForNetPaid(1000n, 1000n, withdrawn)).toBe("paid");
        expect(paymentStatusForNetPaid(1200n, 1000n, withdrawn)).toBe("paid");
      }
    });

    it("never marks a remainder-withdrawn payment as paid across date-only correction, partial refund, full refund, or upward-to-cap correction", () => {
      // Approved 1000, paid 400, withdrew remaining 600 -> effective cap = 400.
      // 1) Date-only correction or restoration back to effective cap (netPaid = 400):
      //    must stay partially_paid (consistent with withdrawRemainder & F11 Invariant 4).
      expect(paymentStatusForNetPaid(400n, 1000n, 600n)).toBe("partially_paid");
      expect(paymentStatusForNetPaid(400n, 1000n, 600n)).toBe(paymentStatusForNetPaid(400n, 1000n));

      // 2) Partial refund (400 -> 300) or downward correction (400 -> 200):
      expect(paymentStatusForNetPaid(300n, 1000n, 600n)).toBe("partially_paid");
      expect(paymentStatusForNetPaid(200n, 1000n, 600n)).toBe("partially_paid");

      // 3) Full refund (400 -> 0): returns to approved_pending_payment (execution still blocked by remainingWithdrawnCents != null).
      expect(paymentStatusForNetPaid(0n, 1000n, 600n)).toBe("approved_pending_payment");

      // 4) Full withdrawal before any payment (approved 1000, withdrawn 1000, netPaid 0):
      //    must NEVER return "paid" even though netPaid === effectiveApproved (0 === 0).
      expect(paymentStatusForNetPaid(0n, 1000n, 1000n)).toBe("approved_pending_payment");

      // 5) Defensive check: negative netPaid always returns approved_pending_payment.
      expect(paymentStatusForNetPaid(-100n, 1000n, 600n)).toBe("approved_pending_payment");
    });
  });
});
