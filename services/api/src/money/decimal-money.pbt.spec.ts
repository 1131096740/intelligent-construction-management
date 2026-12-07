import fc from "fast-check";
import {
  calculateBillRow,
  moneyCentsToApi,
  parseMoneyCents
} from "./decimal-money";
import { exactReimbursementAmounts } from "../expense-claim/expense-claim-amount";

const SEED = 20261208;
const NUM_RUNS = 120;

const nonNegDecimalArb = fc
  .bigInt({ min: 0n, max: 10n ** 8n })
  .map((units) => `${units / 100n}.${(units % 100n).toString().padStart(2, "0")}`);

const positiveScaled4Arb = fc
  .bigInt({ min: 1n, max: 10n ** 9n })
  .map((units) => `${units / 10_000n}.${(units % 10_000n).toString().padStart(4, "0")}`);

const taxRatePercentArb = fc
  .integer({ min: 0, max: 10_000 })
  .map((bps) => `${Math.floor(bps / 100)}.${String(bps % 100).padStart(2, "0")}`);

describe("F1b PBT: decimal-money & expense-claim-amount conservation", () => {
  it("calculateBillRow conserves taxExclusive + tax === taxInclusive across both pricing modes", () => {
    fc.assert(
      fc.property(
        nonNegDecimalArb,
        nonNegDecimalArb,
        taxRatePercentArb,
        fc.constantFrom<"tax_inclusive" | "tax_exclusive">("tax_inclusive", "tax_exclusive"),
        (quantity, unitPrice, taxRatePercent, pricingMode) => {
          const row = calculateBillRow({ quantity, unitPrice, taxRatePercent, pricingMode });
          expect(row.taxExclusiveAmountCents + row.taxAmountCents).toBe(row.taxInclusiveAmountCents);
          expect(row.taxInclusiveAmountCents).toBeGreaterThanOrEqual(0n);
          expect(row.taxExclusiveAmountCents).toBeGreaterThanOrEqual(0n);
          expect(row.taxAmountCents).toBeGreaterThanOrEqual(0n);
        }
      ),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("parseMoneyCents and moneyCentsToApi round-trip arbitrary non-negative 64-bit cents", () => {
    const safeNonNegBigIntArb = fc.bigInt({
      min: 0n,
      max: 9_223_372_036_854_775_807n
    });
    fc.assert(
      fc.property(safeNonNegBigIntArb, (cents) => {
        const apiText = moneyCentsToApi(cents);
        expect(parseMoneyCents(apiText, "测试金额")).toBe(cents);
      }),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("exactReimbursementAmounts allocates cumulative-rounded line cents summing exactly to total cents", () => {
    fc.assert(
      fc.property(fc.array(positiveScaled4Arb, { minLength: 1, maxLength: 15 }), (amounts) => {
        const lines = amounts.map((amountYuan) => ({ amountYuan })) as never;
        const result = exactReimbursementAmounts(lines);
        const lineCentsSum = result.lineAmounts.reduce((sum, line) => sum + line.amountCents, 0n);
        expect(lineCentsSum).toBe(result.requestedAmountCents);
        expect(exactReimbursementAmounts(lines, result.requestedAmountYuan).requestedAmountCents).toBe(
          result.requestedAmountCents
        );
      }),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });
});
