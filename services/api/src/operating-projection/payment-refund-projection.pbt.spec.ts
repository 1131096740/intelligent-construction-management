import { ConflictException } from "@nestjs/common";
import fc from "fast-check";
import {
  mergeProjectionTimeline,
  resolveProjectionExecutionSnapshot,
  validateProjectionRefundFacts,
  type ProjectionPaymentCorrection,
  type ProjectionTimelineCoordinate
} from "./payment-refund-projection";
import {
  correctionDeltaCents,
  netPaidAfterCorrection,
  netPaidAfterRefund,
  paymentStatusForNetPaid,
  remainingRefundableCents,
  settlementStatusForNetPaid
} from "../payment/payment-financial-facts";

const SEED = 20261208;
const NUM_RUNS = 100;

describe("F3 PBT: payment-refund-projection & payment-financial-facts invariants", () => {
  it("resolveProjectionExecutionSnapshot is permutation-invariant for arbitrary valid correction chains (including cycles)", () => {
    const chainArb = fc.array(
      fc.record({
        amountCents: fc.bigInt({ min: 1n, max: 1_000_000n }),
        dayOffset: fc.integer({ min: 0, max: 20 })
      }),
      { minLength: 1, maxLength: 8 }
    );

    fc.assert(
      fc.property(chainArb, (states) => {
        const baseMs = Date.UTC(2026, 7, 1, 4, 0, 0);
        const day = (offset: number) => new Date(baseMs + offset * 86_400_000);
        const execution = {
          amountCents: states[0].amountCents,
          paidAt: day(states[0].dayOffset),
          createdAt: new Date("2026-08-01T00:00:00.000Z")
        };
        const corrections: ProjectionPaymentCorrection[] = [];
        for (let i = 1; i < states.length; i++) {
          corrections.push({
            id: `corr-${i}`,
            originalAmountCents: states[i - 1].amountCents,
            originalPaidAt: day(states[i - 1].dayOffset),
            correctedAmountCents: states[i].amountCents,
            correctedPaidAt: day(states[i].dayOffset),
            confirmedAt: new Date(baseMs + (25 + i) * 86_400_000)
          });
        }
        const readAt = new Date("2026-09-30T00:00:00.000Z");
        const forward = resolveProjectionExecutionSnapshot(execution, corrections, readAt);
        const reversed = resolveProjectionExecutionSnapshot(execution, [...corrections].reverse(), readAt);
        const expected = states[states.length - 1];

        expect(forward?.amountCents).toBe(expected.amountCents);
        expect(reversed?.amountCents).toBe(expected.amountCents);
        expect(forward?.paidAt.getTime()).toBe(day(expected.dayOffset).getTime());
        expect(reversed?.paidAt.getTime()).toBe(day(expected.dayOffset).getTime());
      }),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("validateProjectionRefundFacts accepts total <= effectiveAmountCents and rejects any 1-cent overshoot", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 1_000_000n }),
        fc.array(fc.bigInt({ min: 1n, max: 300_000n }), { minLength: 1, maxLength: 6 }),
        (effectiveAmount, rawRefunds) => {
          const paidAt = new Date("2026-08-02T04:00:00.000Z");
          const createdAt = new Date("2026-08-02T05:00:00.000Z");
          const cutoffAt = new Date("2026-08-10T15:59:59.999Z");
          const readAt = new Date("2026-08-15T00:00:00.000Z");
          const executions = new Map([
            ["exec-1", { projectId: "proj-1", amountCents: effectiveAmount, paidAt, createdAt }]
          ]);
          const refunds = rawRefunds.map((amountCents, idx) => ({
            id: `ref-${idx}`,
            projectId: "proj-1",
            paymentExecutionId: "exec-1",
            accountId: "acc-1",
            amountCents,
            receivedAt: new Date("2026-08-05T04:00:00.000Z"),
            createdAt: new Date("2026-08-05T05:00:00.000Z")
          }));
          const sum = rawRefunds.reduce((a, b) => a + b, 0n);
          if (sum <= effectiveAmount) {
            expect(() => validateProjectionRefundFacts(refunds, executions, cutoffAt, readAt)).not.toThrow();
          } else {
            expect(() => validateProjectionRefundFacts(refunds, executions, cutoffAt, readAt)).toThrow(
              ConflictException
            );
          }
        }
      ),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("mergeProjectionTimeline pagination equals global sorted merge for arbitrary page sizes", () => {
    const compare = (a: ProjectionTimelineCoordinate, b: ProjectionTimelineCoordinate) => {
      const byDate = Date.parse(b.occurredAt) - Date.parse(a.occurredAt);
      if (byDate) return byDate;
      if (a.source !== b.source) return a.source < b.source ? -1 : 1;
      return a.id === b.id ? 0 : a.id < b.id ? -1 : 1;
    };

    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 30 }), { minLength: 0, maxLength: 15 }),
        fc.array(
          fc.record({
            dayOffset: fc.integer({ min: 0, max: 30 }),
            source: fc.constantFrom<"refund" | "correction">("refund", "correction")
          }),
          { minLength: 0, maxLength: 15 }
        ),
        fc.integer({ min: 1, max: 12 }),
        (factDays, synthSpecs, pageSize) => {
          const base = Date.UTC(2026, 7, 1, 0, 0, 0);
          const allFacts: ProjectionTimelineCoordinate[] = factDays
            .map((d, i) => ({
              occurredAt: new Date(base + d * 86_400_000).toISOString(),
              source: "fact" as const,
              id: `f-${String(i).padStart(2, "0")}`
            }))
            .sort(compare);
          const allSynth: ProjectionTimelineCoordinate[] = synthSpecs
            .map((s, i) => ({
              occurredAt: new Date(base + s.dayOffset * 86_400_000).toISOString(),
              source: s.source,
              id: `s-${String(i).padStart(2, "0")}`
            }))
            .sort(compare);

          const expected = [...allFacts, ...allSynth].sort(compare);
          const collected: ProjectionTimelineCoordinate[] = [];
          let after: ProjectionTimelineCoordinate | null = null;
          for (let guard = 0; guard < 100; guard++) {
            const factSlice = allFacts.filter((row) => !after || compare(row, after) > 0);
            const synthSlice = allSynth.filter((row) => !after || compare(row, after) > 0);
            const page: {
              items: ProjectionTimelineCoordinate[];
              next: ProjectionTimelineCoordinate | null;
            } = mergeProjectionTimeline(
              { rows: factSlice.slice(0, pageSize), hasMore: factSlice.length > pageSize },
              { rows: synthSlice.slice(0, pageSize), hasMore: synthSlice.length > pageSize },
              after,
              pageSize
            );
            collected.push(...page.items);
            if (!page.next) break;
            after = page.next;
          }
          expect(collected).toEqual(expected);
        }
      ),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("payment-financial-facts arithmetic & status thresholds satisfy exact conservation", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 10_000_000n }),
        fc.bigInt({ min: 0n, max: 10_000_000n }),
        fc.bigInt({ min: 1n, max: 10_000_000n }),
        (approved, paid, corrected) => {
          expect(remainingRefundableCents(approved, paid) + paid).toBe(approved);
          expect(netPaidAfterRefund(paid, approved) + approved).toBe(paid);
          expect(netPaidAfterCorrection(paid, approved, corrected) - paid).toBe(
            correctionDeltaCents(approved, corrected)
          );
          const payStatus = paymentStatusForNetPaid(paid, approved);
          if (paid <= 0n) expect(payStatus).toBe("approved_pending_payment");
          else if (paid >= approved) expect(payStatus).toBe("paid");
          else expect(payStatus).toBe("partially_paid");

          const setStatus = settlementStatusForNetPaid(paid, approved);
          if (paid <= 0n) expect(setStatus).toBe("effective");
          else if (paid >= approved) expect(setStatus).toBe("paid");
          else expect(setStatus).toBe("partially_paid");
        }
      ),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });
});
