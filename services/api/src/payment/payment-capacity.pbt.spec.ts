import fc from "fast-check";
import {
  calculateSignedSettlementPaymentCapacity,
  paymentRequestOutstandingCents
} from "./signed-settlement-payment-capacity";
import {
  allocateHistoricalTakeoverPayments,
  calculateSettlementPaymentCapacityBigInt
} from "./settlement-payment-capacity";

const SEED = 20261208;
const NUM_RUNS = 120;

const nonNegCentsArb = fc.bigInt({ min: 0n, max: 10_000_000_000n });
const signedCentsArb = fc.bigInt({ min: -1_000_000_000n, max: 10_000_000_000n });

describe("F6 PBT: signed-settlement & settlement payment capacity conservation", () => {
  it("calculateSignedSettlementPaymentCapacity satisfies exact algebraic conservation and monotonicity", () => {
    fc.assert(
      fc.property(
        signedCentsArb,
        nonNegCentsArb,
        nonNegCentsArb,
        nonNegCentsArb,
        nonNegCentsArb,
        nonNegCentsArb,
        fc.bigInt({ min: 0n, max: 1_000_000_000n }),
        (
          confirmedCents,
          paidCents,
          advancePaidCents,
          outstandingCents,
          proxyPaidCents,
          historicalOutstandingCents,
          extraConfirmed
        ) => {
          const cap = calculateSignedSettlementPaymentCapacity({
            confirmedCents,
            paidCents,
            advancePaidCents,
            outstandingCents,
            proxyPaidCents,
            historicalOutstandingCents
          });

          expect(cap.netPaidCents).toBe(paidCents + proxyPaidCents);
          expect(cap.occupiedCents).toBe(
            cap.netPaidCents + outstandingCents + historicalOutstandingCents
          );
          expect(cap.rawRemainingCents).toBe(confirmedCents - cap.occupiedCents);
          expect(cap.overpayCents).toBe(cap.unsettledAdvanceCents + cap.abnormalOverpayCents);
          expect(cap.remainingCents).toBe(cap.rawRemainingCents > 0n ? cap.rawRemainingCents : 0n);
          expect(cap.capacityShortfallCents).toBe(
            cap.rawRemainingCents < 0n ? -cap.rawRemainingCents : 0n
          );
          expect(cap.suspended).toBe(cap.rawRemainingCents < 0n);

          // Monotonicity: confirming additional positive settlement never decreases rawRemaining or increases overpay
          const higher = calculateSignedSettlementPaymentCapacity({
            confirmedCents: confirmedCents + extraConfirmed,
            paidCents,
            advancePaidCents,
            outstandingCents,
            proxyPaidCents,
            historicalOutstandingCents
          });
          expect(higher.rawRemainingCents).toBe(cap.rawRemainingCents + extraConfirmed);
          expect(higher.overpayCents).toBeLessThanOrEqual(cap.overpayCents);
        }
      ),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("paymentRequestOutstandingCents is always >= 0n and strictly 0n when remainingWithdrawnCents is present", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("approval_pending", "in_approval", "approved_pending_payment", "partially_paid", "paid"),
        nonNegCentsArb,
        fc.option(nonNegCentsArb, { nil: null }),
        nonNegCentsArb,
        fc.option(nonNegCentsArb, { nil: null }),
        (status, requestedAmountCents, approvedAmountCents, paidAmountCents, remainingWithdrawnCents) => {
          const out = paymentRequestOutstandingCents({
            status,
            requestedAmountCents,
            approvedAmountCents,
            paidAmountCents,
            remainingWithdrawnCents
          });
          expect(out).toBeGreaterThanOrEqual(0n);
          if (remainingWithdrawnCents !== null) {
            expect(out).toBe(0n);
          }
        }
      ),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("calculateSettlementPaymentCapacityBigInt conserves occupied + remaining === payableAmountCents", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 10_000_000n }),
        fc.bigInt({ min: 0n, max: 10_000_000n }),
        fc.bigInt({ min: 0n, max: 10_000_000n }),
        fc.array(
          fc.record({
            status: fc.constantFrom("approval_pending", "approved_pending_payment", "partially_paid"),
            requestedAmountCents: fc.bigInt({ min: 1n, max: 1_000_000n }),
            paidAmountCents: fc.bigInt({ min: 0n, max: 1_000_000n })
          }),
          { minLength: 0, maxLength: 6 }
        ),
        (payableAmountCents, actualPaidAmountCents, proxyPaidAmountCents, paymentRequests) => {
          const res = calculateSettlementPaymentCapacityBigInt({
            payableAmountCents,
            actualPaidAmountCents,
            proxyPaidAmountCents,
            paymentRequests
          });
          expect(res.occupiedCents).toBe(
            actualPaidAmountCents + proxyPaidAmountCents + res.outstandingPaymentCents
          );
          expect(res.occupiedCents + res.remainingCents).toBe(payableAmountCents);
        }
      ),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("allocateHistoricalTakeoverPayments conserves every cent across normal + excess allocations", () => {
    fc.assert(
      fc.property(
        fc.array(fc.bigInt({ min: 1n, max: 1_000_000n }), { minLength: 1, maxLength: 10 }),
        nonNegCentsArb,
        (amounts, capacityCents) => {
          const payments = amounts.map((amountCents, i) => ({ id: `p-${i}`, amountCents }));
          const res = allocateHistoricalTakeoverPayments({
            payments,
            capacityCents,
            excessTreatment: "historical_advance"
          });
          const expectedTotal = amounts.reduce((a, b) => a + b, 0n);
          expect(res.totalPaidCents).toBe(expectedTotal);
          expect(res.normalAllocatedCents + res.excessAllocatedCents).toBe(expectedTotal);
          expect(res.normalAllocatedCents).toBeLessThanOrEqual(capacityCents);
          res.payments.forEach((payment, idx) => {
            expect(payment.historicalPaymentId).toBe(payments[idx].id);
            const sum = payment.allocations.reduce((s, a) => s + a.amountCents, 0n);
            expect(sum).toBe(payments[idx].amountCents);
          });
        }
      ),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });
});
