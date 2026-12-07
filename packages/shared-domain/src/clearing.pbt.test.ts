import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  reduceClearingReconciliationRisk,
  type ClearingReconciliationCoverageProjection,
  type ClearingReconciliationResolutionLineProjection,
  type ClearingReconciliationResolutionProjection,
  type ClearingReconciliationRevisionProjection,
  type ClearingReconciliationRiskInput
} from "./clearing";

const SEED = 20261208;
const NUM_RUNS = 100;

describe("F4 PBT: clearing reconciliation temporal state machine & conservation", () => {
  it("conserves openPendingGrossCents === openCoveredCents + openUncoveredCents and is permutation-invariant", () => {
    const scenarioArb = fc.array(
      fc
        .record({
          gross: fc.bigInt({ min: 1n, max: 10_000_000n }),
          coverRatio: fc.integer({ min: 0, max: 100 }),
          resolveCoveredRatio: fc.integer({ min: 0, max: 100 }),
          resolveUncoveredRatio: fc.integer({ min: 0, max: 100 }),
          resultKind: fc.constantFrom<"final_confirmed" | "real_return" | "continued_withheld">(
            "final_confirmed",
            "real_return",
            "continued_withheld"
          )
        }),
      { minLength: 1, maxLength: 8 }
    );

    fc.assert(
      fc.property(scenarioArb, (specs) => {
        const revisions: ClearingReconciliationRevisionProjection[] = [];
        const coverages: ClearingReconciliationCoverageProjection[] = [];
        const resolutions: ClearingReconciliationResolutionProjection[] = [];
        const resolutionLines: ClearingReconciliationResolutionLineProjection[] = [];

        specs.forEach((spec, index) => {
          const itemId = `item-${index}`;
          const revId = `rev-${index}`;
          const covAmount = (spec.gross * BigInt(spec.coverRatio)) / 100n;
          const uncoveredAmount = spec.gross - covAmount;

          revisions.push({
            id: revId,
            itemId,
            decisionEventVersionId: `ev-${index}`,
            adoptsLegacyPendingEventVersionId: null,
            revisionNo: 1,
            kind: "open",
            amountCents: spec.gross,
            replacesRevisionId: null,
            confirmedAt: "2026-08-01T01:00:00.000Z",
            effectiveCaseRevision: 1
          });

          const covId = `cov-${index}`;
          if (covAmount > 0n) {
            coverages.push({
              id: covId,
              reconciliationRevisionId: revId,
              withheldEventVersionId: `withheld-${index % 3}`,
              amountCents: covAmount,
              confirmedAt: "2026-08-02T01:00:00.000Z",
              effectiveCaseRevision: 2
            });
          }

          const resCov = (covAmount * BigInt(spec.resolveCoveredRatio)) / 100n;
          const resUncov =
            spec.resultKind === "continued_withheld"
              ? 0n
              : (uncoveredAmount * BigInt(spec.resolveUncoveredRatio)) / 100n;
          const resTotal = resCov + resUncov;
          if (resTotal > 0n) {
            const resId = `res-${index}`;
            resolutions.push({
              id: resId,
              reconciliationRevisionId: revId,
              itemId,
              entryKind: "resolution",
              resultKind: spec.resultKind,
              amountCents: resTotal,
              reversesResolutionId: null,
              confirmedAt: "2026-08-03T01:00:00.000Z",
              effectiveCaseRevision: 3
            });
            if (resCov > 0n) {
              resolutionLines.push({
                id: `line-cov-${index}`,
                resolutionId: resId,
                sourceKind: "withheld_coverage",
                coverageId: covId,
                amountCents: resCov,
                reversesResolutionLineId: null
              });
            }
            if (resUncov > 0n) {
              resolutionLines.push({
                id: `line-uncov-${index}`,
                resolutionId: resId,
                sourceKind: "authority_cap",
                coverageId: null,
                amountCents: resUncov,
                reversesResolutionLineId: null
              });
            }
          }
        });

        const baseInput: ClearingReconciliationRiskInput = {
          asOf: "2026-08-10T00:00:00.000Z",
          legacyPendingEvents: [],
          revisions,
          coverages,
          resolutions,
          resolutionLines,
          definitionReversals: []
        };
        const result = reduceClearingReconciliationRisk(baseInput);
        expect(result.relationshipCompleteness).not.toBe("integrity_conflict");
        expect(result.openPendingGrossCents).not.toBeNull();
        expect(result.openCoveredCents).not.toBeNull();
        expect(result.openUncoveredCents).not.toBeNull();
        expect(result.openPendingGrossCents).toBe(
          result.openCoveredCents! + result.openUncoveredCents!
        );

        const itemSumGross = result.items.reduce((s, i) => s + i.openAmountCents, 0n);
        const itemSumCovered = result.items.reduce((s, i) => s + i.openCoveredCents, 0n);
        const itemSumUncovered = result.items.reduce((s, i) => s + i.openUncoveredCents, 0n);
        expect(itemSumGross).toBe(result.openPendingGrossCents);
        expect(itemSumCovered).toBe(result.openCoveredCents);
        expect(itemSumUncovered).toBe(result.openUncoveredCents);
        for (const item of result.items) {
          expect(item.openAmountCents).toBeGreaterThanOrEqual(0n);
          expect(item.openCoveredCents).toBeGreaterThanOrEqual(0n);
          expect(item.openUncoveredCents).toBeGreaterThanOrEqual(0n);
          expect(item.openAmountCents).toBe(item.openCoveredCents + item.openUncoveredCents);
        }

        // Reversing array ordering produces identical totals
        const reversedResult = reduceClearingReconciliationRisk({
          ...baseInput,
          revisions: [...revisions].reverse(),
          coverages: [...coverages].reverse(),
          resolutions: [...resolutions].reverse(),
          resolutionLines: [...resolutionLines].reverse()
        });
        expect(reversedResult.openPendingGrossCents).toBe(result.openPendingGrossCents);
        expect(reversedResult.openCoveredCents).toBe(result.openCoveredCents);
        expect(reversedResult.openUncoveredCents).toBe(result.openUncoveredCents);
        expect(reversedResult.continuedWithheldRetainedCents).toBe(
          result.continuedWithheldRetainedCents
        );
      }),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("technical reversal of a valid resolution restores exact pre-resolution open amounts", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 100n, max: 1_000_000n }),
        fc.integer({ min: 1, max: 100 }),
        fc.integer({ min: 1, max: 100 }),
        (gross, coverPct, resolvePct) => {
          const covAmount = (gross * BigInt(coverPct)) / 100n;
          const resCov = covAmount > 0n ? (covAmount * BigInt(resolvePct)) / 100n || 1n : 0n;
          const revision: ClearingReconciliationRevisionProjection = {
            id: "rev-1",
            itemId: "item-1",
            decisionEventVersionId: "ev-1",
            adoptsLegacyPendingEventVersionId: null,
            revisionNo: 1,
            kind: "open",
            amountCents: gross,
            replacesRevisionId: null,
            confirmedAt: "2026-08-01T01:00:00.000Z",
            effectiveCaseRevision: 1
          };
          const coverages: ClearingReconciliationCoverageProjection[] =
            covAmount > 0n
              ? [
                  {
                    id: "cov-1",
                    reconciliationRevisionId: "rev-1",
                    withheldEventVersionId: "wh-1",
                    amountCents: covAmount,
                    confirmedAt: "2026-08-02T01:00:00.000Z",
                    effectiveCaseRevision: 2
                  }
                ]
              : [];

          const before = reduceClearingReconciliationRisk({
            asOf: "2026-08-10T00:00:00.000Z",
            legacyPendingEvents: [],
            revisions: [revision],
            coverages,
            resolutions: [],
            resolutionLines: [],
            definitionReversals: []
          });
          if (resCov === 0n) return;

          const afterReverse = reduceClearingReconciliationRisk({
            asOf: "2026-08-10T00:00:00.000Z",
            legacyPendingEvents: [],
            revisions: [revision],
            coverages,
            resolutions: [
              {
                id: "res-1",
                reconciliationRevisionId: "rev-1",
                itemId: "item-1",
                entryKind: "resolution",
                resultKind: "final_confirmed",
                amountCents: resCov,
                reversesResolutionId: null,
                confirmedAt: "2026-08-03T01:00:00.000Z",
                effectiveCaseRevision: 3
              },
              {
                id: "rev-res-1",
                reconciliationRevisionId: "rev-1",
                itemId: "item-1",
                entryKind: "technical_reversal",
                resultKind: "final_confirmed",
                amountCents: resCov,
                reversesResolutionId: "res-1",
                confirmedAt: "2026-08-04T01:00:00.000Z",
                effectiveCaseRevision: 4
              }
            ],
            resolutionLines: [
              {
                id: "line-1",
                resolutionId: "res-1",
                sourceKind: "withheld_coverage",
                coverageId: "cov-1",
                amountCents: resCov,
                reversesResolutionLineId: null
              },
              {
                id: "line-rev-1",
                resolutionId: "rev-res-1",
                sourceKind: "withheld_coverage",
                coverageId: "cov-1",
                amountCents: resCov,
                reversesResolutionLineId: "line-1"
              }
            ],
            definitionReversals: []
          });

          expect(afterReverse.openPendingGrossCents).toBe(before.openPendingGrossCents);
          expect(afterReverse.openCoveredCents).toBe(before.openCoveredCents);
          expect(afterReverse.openUncoveredCents).toBe(before.openUncoveredCents);
        }
      ),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("over-covered revisions deterministically fail closed with integrity_conflict and null totals", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 1_000_000n }),
        fc.bigInt({ min: 1n, max: 1_000_000n }),
        (gross, excess) => {
          const result = reduceClearingReconciliationRisk({
            asOf: "2026-08-10T00:00:00.000Z",
            legacyPendingEvents: [],
            revisions: [
              {
                id: "rev-1",
                itemId: "item-1",
                decisionEventVersionId: "ev-1",
                adoptsLegacyPendingEventVersionId: null,
                revisionNo: 1,
                kind: "open",
                amountCents: gross,
                replacesRevisionId: null,
                confirmedAt: "2026-08-01T01:00:00.000Z",
                effectiveCaseRevision: 1
              }
            ],
            coverages: [
              {
                id: "cov-over",
                reconciliationRevisionId: "rev-1",
                withheldEventVersionId: "wh-1",
                amountCents: gross + excess,
                confirmedAt: "2026-08-02T01:00:00.000Z",
                effectiveCaseRevision: 2
              }
            ],
            resolutions: [],
            resolutionLines: [],
            definitionReversals: []
          });
          expect(result.relationshipCompleteness).toBe("integrity_conflict");
          expect(result.openPendingGrossCents).toBeNull();
          expect(result.openCoveredCents).toBeNull();
          expect(result.openUncoveredCents).toBeNull();
        }
      ),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });
});
