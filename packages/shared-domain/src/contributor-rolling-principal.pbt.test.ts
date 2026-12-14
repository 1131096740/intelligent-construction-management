import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  normalizeContributorName,
  previewPrincipalRepaymentBackfillImpact,
  projectContributorRollingPrincipal,
  type RollingPrincipalBackfillInput,
  type RollingPrincipalFormalApplicationInput,
  type RollingPrincipalOriginInput
} from "./contributor-rolling-principal";

const toScaled4 = (yuan: string): bigint => {
  const [integer, fraction = ""] = yuan.split(".");
  return BigInt(integer) * 10_000n + BigInt(fraction.padEnd(4, "0"));
};

const unitsToYuan = (units: bigint): string =>
  `${units / 10_000n}.${(units % 10_000n).toString().padStart(4, "0")}`;

describe("contributor-rolling-principal property invariants", () => {
  it("conserves principal, formal reservations, backfill allocations, and over-repayment under arbitrary shuffling", () => {
    const dayArb = fc.integer({ min: 1, max: 28 }).map((d) => `2026-11-${String(d).padStart(2, "0")}`);
    const scenarioArb = fc.record({
      originsRaw: fc.array(
        fc.record({
          day: dayArb,
          tsOffset: fc.integer({ min: 0, max: 86_400_000 }),
          kind: fc.constantFrom("advance_receipt" as const, "payment_advance" as const),
          principalUnits: fc.integer({ min: 1, max: 500_000_000 }), // up to 50,000.0000
          formalRequestedUnits: fc.integer({ min: 0, max: 500_000_000 }),
          formalStatus: fc.constantFrom("none", "pending", "approved", "partially_paid", "paid", "rejected", "withdrawn")
        }),
        { minLength: 0, maxLength: 10 }
      ),
      backfillsRaw: fc.array(
        fc.record({
          amountUnits: fc.integer({ min: 1, max: 500_000_000 }),
          status: fc.constantFrom("confirmed", "pending_review", "returned", "cancelled", "reversed")
        }),
        { minLength: 0, maxLength: 10 }
      ),
      proposedUnits: fc.integer({ min: 1, max: 200_000_000 })
    });

    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        const origins: RollingPrincipalOriginInput[] = [];
        const applications: RollingPrincipalFormalApplicationInput[] = [];

        scenario.originsRaw.forEach((item, index) => {
          const sourceId = `src-${index}`;
          origins.push({
            sourceKind: item.kind,
            sourceId,
            projectId: index % 2 === 0 ? `proj-${index % 3}` : null,
            occurredOn: item.day,
            createdAt: new Date(1_700_000_000_000 + item.tsOffset).toISOString(),
            effectivePrincipalYuan: unitsToYuan(BigInt(item.principalUnits))
          });

          if (item.formalStatus !== "none") {
            const cappedReq = Math.min(item.principalUnits, item.formalRequestedUnits);
            if (cappedReq > 0) {
              const reqYuan = unitsToYuan(BigInt(cappedReq));
              const paidUnits =
                item.formalStatus === "paid"
                  ? BigInt(cappedReq)
                  : item.formalStatus === "partially_paid"
                    ? BigInt(Math.floor(cappedReq / 2))
                    : 0n;
              applications.push({
                id: `app-${index}`,
                sourceKind: item.kind,
                sourceId,
                status: item.formalStatus,
                requestedYuan: reqYuan,
                approvedYuan: ["approved", "partially_paid", "paid"].includes(item.formalStatus)
                  ? reqYuan
                  : item.formalStatus === "withdrawn"
                    ? "0.0000"
                    : null,
                paidYuan: unitsToYuan(paidUnits)
              });
            }
          }
        });

        const backfills: RollingPrincipalBackfillInput[] = scenario.backfillsRaw.map((bf, idx) => ({
          id: `bf-${idx}`,
          amountYuan: unitsToYuan(BigInt(bf.amountUnits)),
          status: bf.status,
          reversedAt: bf.status === "reversed" ? "2026-12-12T00:00:00.000Z" : null
        }));

        const ledger = projectContributorRollingPrincipal({
          contributorKey: "company:cmp-pbt",
          origins,
          applications,
          backfills
        });

        // Reversed input order must yield identical projection
        const reversedLedger = projectContributorRollingPrincipal({
          contributorKey: "company:cmp-pbt",
          origins: [...origins].reverse(),
          applications: [...applications].reverse(),
          backfills: [...backfills].reverse()
        });
        expect(reversedLedger).toEqual(ledger);

        // Conservation invariants
        const s = ledger.summary;
        expect(
          toScaled4(s.totalBackfillAllocatedYuan) + toScaled4(s.excessRepaidYuan)
        ).toBe(toScaled4(s.totalBackfillRepaidYuan));

        expect(
          toScaled4(s.netRemainingPrincipalYuan) +
            toScaled4(s.totalFormalPaidYuan) +
            toScaled4(s.totalBackfillAllocatedYuan)
        ).toBe(toScaled4(s.totalPrincipalYuan));

        expect(
          toScaled4(s.totalAvailableForFormalApplyYuan) + toScaled4(s.totalFormalReservedYuan)
        ).toBe(toScaled4(s.netRemainingPrincipalYuan));

        // Per-origin safety: formalOccupied + backfillAllocated <= effectivePrincipal
        for (const origin of ledger.origins) {
          expect(
            toScaled4(origin.formalOccupiedYuan) + toScaled4(origin.backfillAllocatedYuan)
          ).toBeLessThanOrEqual(toScaled4(origin.effectivePrincipalYuan));
        }

        // Preview conservation: newlyAllocated + newlyExcess === proposedAmountYuan
        const preview = previewPrincipalRepaymentBackfillImpact({
          contributorKey: "company:cmp-pbt",
          origins,
          applications,
          backfills,
          proposedAmountYuan: unitsToYuan(BigInt(scenario.proposedUnits))
        });
        expect(
          toScaled4(preview.newlyAllocatedYuan) + toScaled4(preview.newlyExcessYuan)
        ).toBe(toScaled4(preview.proposedAmountYuan));
      }),
      { numRuns: 100 }
    );
  });

  it("normalizeContributorName is idempotent", () => {
    fc.assert(
      fc.property(fc.string(), (raw) => {
        const once = normalizeContributorName(raw);
        expect(normalizeContributorName(once)).toBe(once);
      })
    );
  });
});
