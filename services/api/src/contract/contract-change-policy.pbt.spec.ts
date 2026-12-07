import { BadRequestException } from "@nestjs/common";
import fc from "fast-check";
import { evaluateContractIncreaseLimit } from "./contract-change-limit-policy";
import { assertContractChangeContentAllowed } from "./contract-change-policy";

const SEED = 20261208;
const NUM_RUNS = 120;

describe("F7 PBT: contract 10% increase anti-splitting/anti-offsetting & clause whitelist policy", () => {
  it("negative proposed changes never offset historical positive increases", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 10_000_000_000n }),
        fc.bigInt({ min: 0n, max: 5_000_000_000n }),
        fc.bigInt({ min: -5_000_000_000n, max: 0n }),
        (originalAmountCents, historicalPositiveIncreaseCents, negativeDelta) => {
          const res = evaluateContractIncreaseLimit({
            originalAmountCents,
            historicalPositiveIncreaseCents,
            proposedChangeCents: negativeDelta
          });
          expect(res.positiveIncreaseAfterChangeCents).toBe(historicalPositiveIncreaseCents);
          expect(res.allowed).toBe(historicalPositiveIncreaseCents * 10n <= originalAmountCents);
        }
      ),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("splitting a positive increase a + b into two sequential changes enforces the exact same 10% cap", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 10_000_000_000n }),
        fc.bigInt({ min: 0n, max: 1_000_000_000n }),
        fc.bigInt({ min: 1n, max: 1_000_000_000n }),
        fc.bigInt({ min: 1n, max: 1_000_000_000n }),
        (original, hist, partA, partB) => {
          const singleStep = evaluateContractIncreaseLimit({
            originalAmountCents: original,
            historicalPositiveIncreaseCents: hist,
            proposedChangeCents: partA + partB
          });
          const step1 = evaluateContractIncreaseLimit({
            originalAmountCents: original,
            historicalPositiveIncreaseCents: hist,
            proposedChangeCents: partA
          });
          const step2 = evaluateContractIncreaseLimit({
            originalAmountCents: original,
            historicalPositiveIncreaseCents: step1.positiveIncreaseAfterChangeCents,
            proposedChangeCents: partB
          });
          expect(step2.positiveIncreaseAfterChangeCents).toBe(singleStep.positiveIncreaseAfterChangeCents);
          expect(step2.allowed).toBe(singleStep.allowed);
        }
      ),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("null or non-positive original amount always fails closed unless unlimitedFramework is true", () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.constant(null), fc.bigInt({ min: -1_000_000n, max: 0n })),
        fc.bigInt({ min: 0n, max: 1_000_000n }),
        fc.bigInt({ min: -1_000_000n, max: 1_000_000n }),
        (originalAmountCents, hist, delta) => {
          const closed = evaluateContractIncreaseLimit({
            originalAmountCents,
            historicalPositiveIncreaseCents: hist,
            proposedChangeCents: delta
          });
          expect(closed.allowed).toBe(false);

          const unlimited = evaluateContractIncreaseLimit({
            originalAmountCents,
            historicalPositiveIncreaseCents: hist,
            proposedChangeCents: delta,
            unlimitedFramework: true
          });
          expect(unlimited.allowed).toBe(true);
          expect(unlimited.skipped).toBe(true);
        }
      ),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("assertContractChangeContentAllowed always blocks myCompanyEntity or core clause mutations and permits whitelisted edits", () => {
    const template = {
      fieldSchema: [
        { key: "myCompanyEntity", label: "我方公司", type: "text" as const, required: true },
        { key: "deliveryAddress", label: "交货地点", type: "text" as const, required: false }
      ],
      clauseSchema: [
        { key: "core_liability", title: "违约责任", numberingMode: "automatic" as const, content: "", required: true, editable: false },
        { key: "delivery_note", title: "交货说明", numberingMode: "automatic" as const, content: "", required: false, editable: true }
      ],
      supplementChangePolicy: {
        version: 1 as const,
        editableFieldKeys: ["deliveryAddress"],
        editableClauseKeys: ["delivery_note"],
        coreClauseKeys: ["core_liability"]
      }
    };

    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 20 }),
        fc.string({ minLength: 1, maxLength: 20 }),
        (valA, valB) => {
          fc.pre(valA !== valB);
          const baseDraft = { fieldValues: { myCompanyEntity: valA, deliveryAddress: valA } };
          const baseClauses = [
            { key: "core_liability", content: valA },
            { key: "delivery_note", content: valA }
          ];

          // Whitelisted field + clause edits succeed
          expect(() =>
            assertContractChangeContentAllowed({
              baseDraftData: baseDraft,
              candidateDraftData: { fieldValues: { myCompanyEntity: valA, deliveryAddress: valB } },
              baseClauses,
              candidateClauses: [
                { key: "core_liability", content: valA },
                { key: "delivery_note", content: valB }
              ],
              template
            })
          ).not.toThrow();

          // Mutating myCompanyEntity always throws
          expect(() =>
            assertContractChangeContentAllowed({
              baseDraftData: baseDraft,
              candidateDraftData: { fieldValues: { myCompanyEntity: valB, deliveryAddress: valA } },
              baseClauses,
              candidateClauses: baseClauses,
              template
            })
          ).toThrow(BadRequestException);

          // Mutating core clause always throws
          expect(() =>
            assertContractChangeContentAllowed({
              baseDraftData: baseDraft,
              candidateDraftData: baseDraft,
              baseClauses,
              candidateClauses: [
                { key: "core_liability", content: valB },
                { key: "delivery_note", content: valA }
              ],
              template
            })
          ).toThrow(BadRequestException);
        }
      ),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });
});
