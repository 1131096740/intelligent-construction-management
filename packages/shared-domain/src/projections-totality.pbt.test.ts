import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { reduceNecessaryExpenseReserveProjection } from "./necessary-expense-reserve-projection";
import { reduceProjectFundDisputeProjection } from "./project-fund-dispute-projection";

const SEED = 20261208;
const NUM_RUNS = 100;
const VALID_FP = "a".repeat(64);

const dirtyCashArb = fc.oneof(
  fc.string({ minLength: 0, maxLength: 16 }),
  fc.constant("-100"),
  fc.constant("12.34"),
  fc.constant("00010"),
  fc.constant(" 500 "),
  fc.constant("NaN")
);

describe("F5 PBT: necessary-expense-reserve & project-fund-dispute totality and conservation", () => {
  it("never throws on arbitrary dirty holder cash strings or invalid dates and reports integrity_conflict", () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.constant("2026-08-10"), fc.constant("2026-02-30"), fc.string({ maxLength: 12 })),
        dirtyCashArb,
        fc.boolean(),
        (asOf, dirtyCash, isValid) => {
          const holder = {
            holderKind: "participating_company" as const,
            holderId: "company-1",
            isValid,
            usableProjectCashCents: dirtyCash
          };
          const reserve = reduceNecessaryExpenseReserveProjection({
            asOf,
            holders: [holder],
            impacts: []
          });
          const dispute = reduceProjectFundDisputeProjection({
            asOf,
            holders: [holder],
            impacts: []
          });

          const isCleanValid =
            asOf === "2026-08-10" && isValid && /^(0|[1-9]\d*)$/u.test(dirtyCash);
          if (!isCleanValid) {
            expect(reserve.project.integrity).toBe("integrity_conflict");
            expect(reserve.project.necessaryReserveCents).toBeNull();
            expect(dispute.project.integrity).toBe("integrity_conflict");
            expect(dispute.project.disputedFundsCents).toBeNull();
          } else {
            expect(reserve.project.integrity).toBe("complete");
            expect(dispute.project.integrity).toBe("complete");
          }
        }
      ),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("conserves project total === sum(holder totals) and enforces holder capacity bounds", () => {
    const holderOpsArb = fc.array(
      fc.record({
        cash: fc.bigInt({ min: 0n, max: 5_000_000n }),
        inc: fc.bigInt({ min: 0n, max: 5_000_000n }),
        dec: fc.bigInt({ min: 0n, max: 5_000_000n })
      }),
      { minLength: 1, maxLength: 6 }
    );

    fc.assert(
      fc.property(holderOpsArb, (ops) => {
        const holders = ops.map((op, index) => ({
          holderKind:
            index % 2 === 0
              ? ("participating_company" as const)
              : ("construction_enterprise" as const),
          holderId: `holder-${index}`,
          isValid: true,
          usableProjectCashCents: op.cash.toString()
        }));

        const reserveImpacts: Parameters<typeof reduceNecessaryExpenseReserveProjection>[0]["impacts"] = [];
        const disputeImpacts: Parameters<typeof reduceProjectFundDisputeProjection>[0]["impacts"] = [];
        let shouldConflict = false;
        let expectedTotal = 0n;

        ops.forEach((op, index) => {
          const holderKind = holders[index].holderKind;
          const holderId = holders[index].holderId;
          if (op.inc > 0n) {
            reserveImpacts.push({
              id: `inc-${index}`,
              occurredAt: "2026-08-01",
              confirmedAt: "2026-08-01T01:00:00.000Z",
              impactKind: "necessary_expense_reserve_increase",
              direction: "increase",
              amountCents: op.inc.toString(),
              holderKind,
              holderId,
              sourceFingerprint: VALID_FP,
              ledgerFingerprint: VALID_FP,
              replacementWithinCapacity: true
            });
            disputeImpacts.push({
              id: `inc-${index}`,
              occurredAt: "2026-08-01",
              confirmedAt: "2026-08-01T01:00:00.000Z",
              impactKind: "project_disputed_funds_increase",
              direction: "increase",
              amountCents: op.inc.toString(),
              holderKind,
              holderId,
              sourceFingerprint: VALID_FP,
              ledgerFingerprint: VALID_FP,
              replacementWithinCapacity: true
            });
          }
          if (op.dec > 0n) {
            reserveImpacts.push({
              id: `dec-${index}`,
              occurredAt: "2026-08-02",
              confirmedAt: "2026-08-02T01:00:00.000Z",
              impactKind: "necessary_expense_reserve_decrease",
              direction: "decrease",
              amountCents: op.dec.toString(),
              holderKind,
              holderId,
              sourceFingerprint: VALID_FP,
              ledgerFingerprint: VALID_FP,
              replacementWithinCapacity: true
            });
            disputeImpacts.push({
              id: `dec-${index}`,
              occurredAt: "2026-08-02",
              confirmedAt: "2026-08-02T01:00:00.000Z",
              impactKind: "project_disputed_funds_decrease",
              direction: "decrease",
              amountCents: op.dec.toString(),
              holderKind,
              holderId,
              sourceFingerprint: VALID_FP,
              ledgerFingerprint: VALID_FP,
              replacementWithinCapacity: true
            });
          }
          const bal = op.inc - op.dec;
          if (bal < 0n || bal > op.cash) shouldConflict = true;
          expectedTotal += bal;
        });

        const reserve = reduceNecessaryExpenseReserveProjection({
          asOf: "2026-08-10",
          holders,
          impacts: reserveImpacts
        });
        const dispute = reduceProjectFundDisputeProjection({
          asOf: "2026-08-10",
          holders,
          impacts: disputeImpacts
        });

        if (shouldConflict) {
          expect(reserve.project.integrity).toBe("integrity_conflict");
          expect(reserve.project.necessaryReserveCents).toBeNull();
          expect(dispute.project.integrity).toBe("integrity_conflict");
          expect(dispute.project.disputedFundsCents).toBeNull();
        } else {
          expect(reserve.project.integrity).toBe("complete");
          expect(reserve.project.necessaryReserveCents).toBe(expectedTotal.toString());
          expect(
            reserve.holders.reduce((s, h) => s + BigInt(h.necessaryReserveCents!), 0n)
          ).toBe(expectedTotal);

          expect(dispute.project.integrity).toBe("complete");
          expect(dispute.project.disputedFundsCents).toBe(expectedTotal.toString());
          expect(
            dispute.holders.reduce((s, h) => s + BigInt(h.disputedFundsCents!), 0n)
          ).toBe(expectedTotal);
        }
      }),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });
});
