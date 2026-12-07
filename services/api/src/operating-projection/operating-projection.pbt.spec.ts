import fc from "fast-check";
import {
  OperatingProjectionStreamAccumulator,
  reduceOperatingProjection,
  type ProjectionFactInput
} from "./operating-projection.reducer";
import {
  normalizeSettlementPeriod,
  settlementDedupKey,
  settlementEconomicIdentity
} from "../operating-ledger/settlement-source-dedup";

const SEED = 20261208;
const NUM_RUNS = 80;

function makeFact(params: {
  id: string;
  sourceType: "owner_settlement" | "settlement";
  factKind: "owner_settlement" | "downstream_settlement";
  impactKind: "confirmed_income" | "confirmed_cost";
  direction: "inflow" | "outflow";
  evidenceLevel: "A" | "B" | "C";
  amountCents: bigint;
}): ProjectionFactInput {
  return {
    id: params.id,
    projectId: "proj-1",
    projectCode: "P-01",
    projectName: "测试项目",
    sourceType: params.sourceType,
    sourceBusinessId: `biz-${params.id}`,
    sourceVersion: 1,
    sourceBusinessCode: `CODE-${params.id}`,
    occurredAt: "2026-08-05T04:00:00.000Z",
    confirmedAt: "2026-08-05T05:00:00.000Z",
    affiliateBusinessPartyVersionId: "aff-1",
    affiliateNameSnapshot: "施工企业甲",
    factKind: params.factKind,
    operatingLevel: "project",
    evidenceLevel: params.evidenceLevel,
    amountCents: params.amountCents,
    direction: params.direction,
    sourceSnapshot: { contractRelationship: "inside" },
    entryKind: "original",
    impacts: [
      {
        id: `imp-${params.id}`,
        impactKind: params.impactKind,
        amountCents: params.amountCents,
        direction: "increase"
      }
    ]
  };
}

const factSpecArb = fc.array(
  fc.record({
    kind: fc.constantFrom<"rev" | "cost">("rev", "cost"),
    evidenceLevel: fc.constantFrom<"A" | "B" | "C">("A", "B", "C"),
    amountCents: fc.bigInt({ min: 1n, max: 10_000_000n })
  }),
  { minLength: 0, maxLength: 14 }
);

function buildFacts(
  specs: ReadonlyArray<{ kind: "rev" | "cost"; evidenceLevel: "A" | "B" | "C"; amountCents: bigint }>
): ProjectionFactInput[] {
  return specs.map((spec, idx) =>
    spec.kind === "rev"
      ? makeFact({
          id: `f-${idx}`,
          sourceType: "owner_settlement",
          factKind: "owner_settlement",
          impactKind: "confirmed_income",
          direction: "inflow",
          evidenceLevel: spec.evidenceLevel,
          amountCents: spec.amountCents
        })
      : makeFact({
          id: `f-${idx}`,
          sourceType: "settlement",
          factKind: "downstream_settlement",
          impactKind: "confirmed_cost",
          direction: "outflow",
          evidenceLevel: spec.evidenceLevel,
          amountCents: spec.amountCents
        })
  );
}

describe("F2 PBT: operating-projection reducer equivalence, order invariance & C-level isolation", () => {
  it("streaming accumulator equals batch reduceOperatingProjection across arbitrary chunk sizes and fact orders", () => {
    fc.assert(
      fc.property(factSpecArb, fc.integer({ min: 1, max: 7 }), (specs, chunkSize) => {
        const facts = buildFacts(specs);
        const context = {
          numericProtocolVersion: 2 as const,
          scope: { kind: "project" as const, projectIds: ["proj-1"], projectId: "proj-1" },
          readAt: "2026-08-10T00:00:00.000Z",
          cutoffAt: "2026-08-10T00:00:00.000Z",
          riskByProject: []
        };

        const batch = reduceOperatingProjection({ ...context, facts });
        const reversed = reduceOperatingProjection({ ...context, facts: [...facts].reverse() });

        const stream = new OperatingProjectionStreamAccumulator(context);
        for (let i = 0; i < facts.length; i += chunkSize) {
          const slice = facts.slice(i, i + chunkSize);
          stream.startFacts(slice.map((row) => ({ ...row, impacts: [] })));
          stream.addImpacts(
            slice.flatMap((row) => row.impacts.map((impact) => ({ ...impact, factId: row.id })))
          );
          stream.finishFacts();
        }
        const streamed = reduceOperatingProjection({ ...context, facts: [], ...stream.result() });

        expect(streamed.operating).toEqual(batch.operating);
        expect(reversed.operating).toEqual(batch.operating);
      }),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("evidence-level C facts never perturb confirmed income, confirmed cost, or operating profit", () => {
    fc.assert(
      fc.property(factSpecArb, (specs) => {
        const allFacts = buildFacts(specs);
        const nonCFacts = allFacts.filter((f) => f.evidenceLevel !== "C");
        const context = {
          numericProtocolVersion: 2 as const,
          scope: { kind: "project" as const, projectIds: ["proj-1"], projectId: "proj-1" },
          readAt: "2026-08-10T00:00:00.000Z",
          cutoffAt: "2026-08-10T00:00:00.000Z",
          riskByProject: []
        };

        const withC = reduceOperatingProjection({ ...context, facts: allFacts });
        const withoutC = reduceOperatingProjection({ ...context, facts: nonCFacts });

        expect(withC.operating.confirmedIncomeYuan).toBe(withoutC.operating.confirmedIncomeYuan);
        expect(withC.operating.confirmedCostYuan).toBe(withoutC.operating.confirmedCostYuan);
        expect(withC.operating.receivableYuan).toBe(withoutC.operating.receivableYuan);
        expect(withC.operating.payableCents).toBe(withoutC.operating.payableCents);
      }),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("settlementEconomicIdentity and settlementDedupKey are invariant to whitespace & case in period labels", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2020, max: 2030 }),
        fc.integer({ min: 1, max: 12 }),
        fc.string({ unit: fc.constantFrom(" ", "\t"), minLength: 0, maxLength: 3 }),
        (year, month, pad) => {
          const period = `${year}-${String(month).padStart(2, "0")}`;
          expect(normalizeSettlementPeriod(`${pad}${period}${pad}`)).toBe(
            normalizeSettlementPeriod(period)
          );
          const id1 = settlementEconomicIdentity("settlement", {
            contractVersionId: "cv-1",
            periodLabel: period
          });
          const id2 = settlementEconomicIdentity("settlement", {
            contractVersionId: "cv-1",
            periodLabel: `${pad}${period}${pad}`
          });
          expect(id1).not.toBeNull();
          expect(id2).not.toBeNull();
          expect(settlementDedupKey(id1!)).toBe(settlementDedupKey(id2!));
        }
      ),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });
});
