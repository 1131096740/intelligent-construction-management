import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { tryBuildContributorKey } from "./contributor-rolling-principal";
import {
  diffChinaCalendarDays,
  evaluateOutboundLoanOverdue,
  parseOutboundLoanCounterpartyKey,
  planContractPaymentOutboundLoanOffsetSlices,
  previewOutboundLoanReductionImpact,
  projectOutboundLoanRollingLedger,
  tryBuildOutboundLoanCounterpartyKey,
  type OutboundLoanFundingChannel,
  type OutboundLoanOriginInput,
  type OutboundLoanReductionInput,
  type OutboundLoanWriteOffInput
} from "./outbound-loan-rolling-ledger";

const toScaled4 = (yuan: string): bigint => {
  const [integer, fraction = ""] = yuan.split(".");
  return BigInt(integer) * 10_000n + BigInt(fraction.padEnd(4, "0"));
};

const unitsToYuan = (units: bigint): string =>
  `${units / 10_000n}.${(units % 10_000n).toString().padStart(4, "0")}`;

describe("outbound-loan-rolling-ledger property invariants", () => {
  it("conserves principal, write-offs, FIFO reductions, excess, and cross-pocket contract offset slices under arbitrary shuffling", () => {
    const dayArb = fc
      .integer({ min: 1, max: 28 })
      .map((d) => `2026-11-${String(d).padStart(2, "0")}`);
    const companyIdArb = fc.constantFrom("cmp-a", "cmp-b", "cmp-c", "cmp-d");
    const channelArb = fc.constantFrom<OutboundLoanFundingChannel>(
      "company",
      "public_cash",
      "external_channel"
    );

    const scenarioArb = fc.record({
      originsRaw: fc.array(
        fc.record({
          day: dayArb,
          tsOffset: fc.integer({ min: 0, max: 86_400_000 }),
          originKind: fc.constantFrom(
            "approved_disbursement" as const,
            "backfill_loan" as const
          ),
          fundingChannel: channelArb,
          companyId: companyIdArb,
          principalUnits: fc.integer({ min: 1, max: 500_000_000 }),
          confirmedWriteOffRaw: fc.integer({ min: 0, max: 500_000_000 }),
          hasConfirmedWriteOff: fc.boolean(),
          pendingWriteOffUnits: fc.integer({ min: 0, max: 500_000_000 }),
          writeOffInactiveStatus: fc.constantFrom("none", "draft", "rejected", "withdrawn")
        }),
        { minLength: 0, maxLength: 10 }
      ),
      reductionsRaw: fc.array(
        fc.record({
          kind: fc.constantFrom(
            "repayment" as const,
            "contract_offset" as const,
            "bilateral_offset" as const
          ),
          amountUnits: fc.integer({ min: 1, max: 500_000_000 }),
          status: fc.constantFrom(
            "confirmed",
            "pending_review",
            "returned",
            "cancelled",
            "reversed"
          )
        }),
        { minLength: 0, maxLength: 12 }
      ),
      proposedUnits: fc.integer({ min: 1, max: 200_000_000 }),
      paymentCompanyId: fc.constantFrom("cmp-a", "cmp-b", "cmp-c", null),
      offsetRatioBps: fc.integer({ min: 1, max: 10_000 })
    });

    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        const origins: OutboundLoanOriginInput[] = [];
        const writeOffs: OutboundLoanWriteOffInput[] = [];

        scenario.originsRaw.forEach((item, index) => {
          const originId = `orig-${index}`;
          origins.push({
            originKind: item.originKind,
            originId,
            loanId: `loan-${Math.floor(index / 2)}`,
            projectId: index % 2 === 0 ? `proj-${index % 3}` : null,
            occurredOn: item.day,
            createdAt: new Date(1_700_000_000_000 + item.tsOffset).toISOString(),
            principalYuan: unitsToYuan(BigInt(item.principalUnits)),
            fundingChannel: item.fundingChannel,
            sourceCompanyEntityId:
              item.fundingChannel === "company" ? item.companyId : null,
            sourceCompanyEntityName:
              item.fundingChannel === "company" ? `公司-${item.companyId}` : null
          });

          if (item.hasConfirmedWriteOff) {
            const cappedConfirmed = Math.min(item.principalUnits, item.confirmedWriteOffRaw);
            if (cappedConfirmed > 0) {
              writeOffs.push({
                id: `wo-conf-${index}`,
                originKind: item.originKind,
                originId,
                amountYuan: unitsToYuan(BigInt(cappedConfirmed)),
                status: "approved"
              });
            }
          }

          if (item.pendingWriteOffUnits > 0) {
            writeOffs.push({
              id: `wo-pend-${index}`,
              originKind: item.originKind,
              originId,
              amountYuan: unitsToYuan(BigInt(item.pendingWriteOffUnits)),
              status: "approval_pending"
            });
          }

          if (item.writeOffInactiveStatus !== "none") {
            writeOffs.push({
              id: `wo-inact-${index}`,
              originKind: item.originKind,
              originId,
              amountYuan: unitsToYuan(BigInt(item.principalUnits)),
              status: item.writeOffInactiveStatus
            });
          }
        });

        const reductions: OutboundLoanReductionInput[] = scenario.reductionsRaw.map(
          (red, idx) => ({
            kind: red.kind,
            id: `red-${idx}`,
            amountYuan: unitsToYuan(BigInt(red.amountUnits)),
            status: red.status,
            reversedAt: red.status === "reversed" ? "2026-12-14T00:00:00.000Z" : null
          })
        );

        const ledger = projectOutboundLoanRollingLedger({
          counterpartyKey: "person:属性测试借款人",
          origins,
          writeOffs,
          reductions
        });

        // Order independence: reversed inputs must yield identical projection
        const reversedLedger = projectOutboundLoanRollingLedger({
          counterpartyKey: "person:属性测试借款人",
          origins: [...origins].reverse(),
          writeOffs: [...writeOffs].reverse(),
          reductions: [...reductions].reverse()
        });
        expect(reversedLedger).toEqual(ledger);

        // Summary conservation invariants
        const s = ledger.summary;
        expect(
          toScaled4(s.totalConfirmedWriteOffYuan) +
            toScaled4(s.totalCollectiblePrincipalYuan)
        ).toBe(toScaled4(s.totalPrincipalYuan));

        expect(
          toScaled4(s.totalAllocatedReductionYuan) +
            toScaled4(s.netRemainingPrincipalYuan)
        ).toBe(toScaled4(s.totalCollectiblePrincipalYuan));

        expect(
          toScaled4(s.totalConfirmedWriteOffYuan) +
            toScaled4(s.totalAllocatedReductionYuan) +
            toScaled4(s.netRemainingPrincipalYuan)
        ).toBe(toScaled4(s.totalPrincipalYuan));

        expect(
          toScaled4(s.totalConfirmedRepaymentYuan) +
            toScaled4(s.totalConfirmedContractOffsetYuan) +
            toScaled4(s.totalConfirmedBilateralOffsetYuan)
        ).toBe(toScaled4(s.totalReductionPoolYuan));

        expect(
          toScaled4(s.totalAllocatedReductionYuan) + toScaled4(s.excessReceivedYuan)
        ).toBe(toScaled4(s.totalReductionPoolYuan));

        // Per-origin FIFO monotonicity & write-off bounds
        let seenUnfilledOrigin = false;
        let sumAvailableForWriteOff = 0n;
        for (const origin of ledger.origins) {
          const principal = toScaled4(origin.principalYuan);
          const confirmedWo = toScaled4(origin.confirmedWriteOffYuan);
          const pendingWo = toScaled4(origin.pendingWriteOffYuan);
          const collectible = toScaled4(origin.collectiblePrincipalYuan);
          const allocated = toScaled4(origin.allocatedReductionYuan);
          const remaining = toScaled4(origin.remainingPrincipalYuan);
          const availableWo = toScaled4(origin.availableForWriteOffYuan);

          expect(confirmedWo + collectible).toBe(principal);
          expect(allocated + remaining).toBe(collectible);
          expect(availableWo).toBe(remaining > pendingWo ? remaining - pendingWo : 0n);

          if (seenUnfilledOrigin) {
            expect(allocated).toBe(0n);
          }
          if (remaining > 0n) {
            seenUnfilledOrigin = true;
          }
          sumAvailableForWriteOff += availableWo;
        }
        expect(sumAvailableForWriteOff).toBe(toScaled4(s.totalAvailableForWriteOffYuan));

        // Preview conservation
        const preview = previewOutboundLoanReductionImpact({
          counterpartyKey: "person:属性测试借款人",
          origins,
          writeOffs,
          reductions,
          proposedAmountYuan: unitsToYuan(BigInt(scenario.proposedUnits))
        });
        expect(
          toScaled4(preview.newlyAllocatedYuan) + toScaled4(preview.newlyExcessYuan)
        ).toBe(toScaled4(preview.proposedAmountYuan));

        // Cross-pocket contract payment offset slicing conservation
        // (tested with exact-cent amounts in dedicated property below; here we verify
        //  exact throw vs succeed behavior when arbitrary 4-decimal sub-cent amounts exist)
        const netRemainingUnits = toScaled4(s.netRemainingPrincipalYuan);
        if (netRemainingUnits > 0n) {
          const rawOffset =
            (netRemainingUnits * BigInt(scenario.offsetRatioBps)) / 10_000n;
          const offsetUnits = rawOffset > 0n ? rawOffset : 1n;
          const offsetYuan = unitsToYuan(offsetUnits);

          // Pre-compute expected cross-company creditor sums to determine whether any creditor has sub-cent remainder
          const expectedCreditorUnits = new Map<string, bigint>();
          let rem = offsetUnits;
          for (const origin of ledger.origins) {
            if (rem === 0n) break;
            const originRem = toScaled4(origin.remainingPrincipalYuan);
            if (originRem === 0n) continue;
            const take = rem < originRem ? rem : originRem;
            rem -= take;
            if (
              origin.fundingChannel === "company" &&
              scenario.paymentCompanyId !== null &&
              origin.sourceCompanyEntityId !== null &&
              origin.sourceCompanyEntityId !== scenario.paymentCompanyId
            ) {
              expectedCreditorUnits.set(
                origin.sourceCompanyEntityId,
                (expectedCreditorUnits.get(origin.sourceCompanyEntityId) ?? 0n) + take
              );
            }
          }
          const hasSubCentCrossCompany = [...expectedCreditorUnits.values()].some(
            (units) => units % 100n !== 0n
          );

          if (hasSubCentCrossCompany) {
            expect(() =>
              planContractPaymentOutboundLoanOffsetSlices({
                counterpartyKey: "person:属性测试借款人",
                paymentCompanyEntityId: scenario.paymentCompanyId,
                offsetAmountYuan: offsetYuan,
                origins,
                writeOffs,
                existingReductions: reductions
              })
            ).toThrow("跨公司抵扣汇总金额必须精确到分");
          } else {
            const plan = planContractPaymentOutboundLoanOffsetSlices({
              counterpartyKey: "person:属性测试借款人",
              paymentCompanyEntityId: scenario.paymentCompanyId,
              offsetAmountYuan: offsetYuan,
              origins,
              writeOffs,
              existingReductions: reductions
            });

            const reversedPlan = planContractPaymentOutboundLoanOffsetSlices({
              counterpartyKey: "person:属性测试借款人",
              paymentCompanyEntityId: scenario.paymentCompanyId,
              offsetAmountYuan: offsetYuan,
              origins: [...origins].reverse(),
              writeOffs: [...writeOffs].reverse(),
              existingReductions: [...reductions].reverse()
            });
            expect(reversedPlan).toEqual(plan);

            const sumObligationCents = plan.interEntityObligations.reduce(
              (acc, item) => acc + BigInt(item.amountCents),
              0n
            );
            expect(sumObligationCents * 100n).toBe(toScaled4(plan.crossCompanyOffsetYuan));
          }
        }
      }),
      { numRuns: 100 }
    );
  });

  it("conserves cross-pocket contract payment offset slices and exact integer cents across arbitrary cent-aligned multi-pocket ledgers", () => {
    const dayArb = fc
      .integer({ min: 1, max: 28 })
      .map((d) => `2026-11-${String(d).padStart(2, "0")}`);
    const companyIdArb = fc.constantFrom("cmp-a", "cmp-b", "cmp-c", "cmp-d");
    const channelArb = fc.constantFrom<OutboundLoanFundingChannel>(
      "company",
      "public_cash",
      "external_channel"
    );

    const centScenarioArb = fc.record({
      originsRaw: fc.array(
        fc.record({
          day: dayArb,
          tsOffset: fc.integer({ min: 0, max: 86_400_000 }),
          originKind: fc.constantFrom(
            "approved_disbursement" as const,
            "backfill_loan" as const
          ),
          fundingChannel: channelArb,
          companyId: companyIdArb,
          principalCents: fc.integer({ min: 1, max: 5_000_000 }),
          confirmedWriteOffCentsRaw: fc.integer({ min: 0, max: 5_000_000 }),
          hasConfirmedWriteOff: fc.boolean()
        }),
        { minLength: 1, maxLength: 10 }
      ),
      reductionsRaw: fc.array(
        fc.record({
          kind: fc.constantFrom(
            "repayment" as const,
            "contract_offset" as const,
            "bilateral_offset" as const
          ),
          amountCents: fc.integer({ min: 1, max: 2_000_000 }),
          status: fc.constantFrom("confirmed", "pending_review", "reversed")
        }),
        { minLength: 0, maxLength: 8 }
      ),
      paymentCompanyId: fc.constantFrom("cmp-a", "cmp-b", "cmp-c", null),
      offsetRatioBps: fc.integer({ min: 1, max: 10_000 })
    });

    fc.assert(
      fc.property(centScenarioArb, (scenario) => {
        const origins: OutboundLoanOriginInput[] = [];
        const writeOffs: OutboundLoanWriteOffInput[] = [];

        scenario.originsRaw.forEach((item, index) => {
          const originId = `cent-orig-${index}`;
          origins.push({
            originKind: item.originKind,
            originId,
            loanId: `loan-${index}`,
            projectId: index % 2 === 0 ? `proj-${index % 3}` : null,
            occurredOn: item.day,
            createdAt: new Date(1_700_000_000_000 + item.tsOffset).toISOString(),
            principalYuan: unitsToYuan(BigInt(item.principalCents) * 100n),
            fundingChannel: item.fundingChannel,
            sourceCompanyEntityId:
              item.fundingChannel === "company" ? item.companyId : null,
            sourceCompanyEntityName:
              item.fundingChannel === "company" ? `公司-${item.companyId}` : null
          });

          if (item.hasConfirmedWriteOff) {
            const cappedCents = Math.min(
              item.principalCents,
              item.confirmedWriteOffCentsRaw
            );
            if (cappedCents > 0) {
              writeOffs.push({
                id: `cent-wo-${index}`,
                originKind: item.originKind,
                originId,
                amountYuan: unitsToYuan(BigInt(cappedCents) * 100n),
                status: "approved"
              });
            }
          }
        });

        const reductions: OutboundLoanReductionInput[] = scenario.reductionsRaw.map(
          (red, idx) => ({
            kind: red.kind,
            id: `cent-red-${idx}`,
            amountYuan: unitsToYuan(BigInt(red.amountCents) * 100n),
            status: red.status,
            reversedAt: red.status === "reversed" ? "2026-12-14T00:00:00.000Z" : null
          })
        );

        const ledger = projectOutboundLoanRollingLedger({
          counterpartyKey: "person:分精度跨口袋测试",
          origins,
          writeOffs,
          reductions
        });

        const netRemainingUnits = toScaled4(ledger.summary.netRemainingPrincipalYuan);
        if (netRemainingUnits === 0n) return;
        const netRemainingCents = netRemainingUnits / 100n;
        const rawOffsetCents =
          (netRemainingCents * BigInt(scenario.offsetRatioBps)) / 10_000n;
        const offsetCents = rawOffsetCents > 0n ? rawOffsetCents : 1n;
        const offsetUnits = offsetCents * 100n;
        const offsetYuan = unitsToYuan(offsetUnits);

        const plan = planContractPaymentOutboundLoanOffsetSlices({
          counterpartyKey: "person:分精度跨口袋测试",
          paymentCompanyEntityId: scenario.paymentCompanyId,
          offsetAmountYuan: offsetYuan,
          origins,
          writeOffs,
          existingReductions: reductions
        });

        const reversedPlan = planContractPaymentOutboundLoanOffsetSlices({
          counterpartyKey: "person:分精度跨口袋测试",
          paymentCompanyEntityId: scenario.paymentCompanyId,
          offsetAmountYuan: offsetYuan,
          origins: [...origins].reverse(),
          writeOffs: [...writeOffs].reverse(),
          existingReductions: [...reductions].reverse()
        });
        expect(reversedPlan).toEqual(plan);

        // Exact slice sum conservation
        const sumSlices = plan.slices.reduce(
          (acc, slice) => acc + toScaled4(slice.sliceYuan),
          0n
        );
        expect(sumSlices).toBe(offsetUnits);
        expect(toScaled4(plan.totalSlicedYuan)).toBe(offsetUnits);

        // Channel partition conservation
        expect(
          toScaled4(plan.sameCompanyOffsetYuan) +
            toScaled4(plan.crossCompanyOffsetYuan) +
            toScaled4(plan.publicCashOffsetYuan) +
            toScaled4(plan.externalChannelOffsetYuan) +
            toScaled4(plan.unattributedCompanyOffsetYuan)
        ).toBe(offsetUnits);

        // Inter-entity obligations exact yuan & integer-cent conservation
        let sumObligationUnits = 0n;
        let sumObligationCents = 0n;
        for (const obligation of plan.interEntityObligations) {
          const obUnits = toScaled4(obligation.amountYuan);
          const obCents = BigInt(obligation.amountCents);
          expect(obCents).toBeGreaterThan(0n);
          expect(obCents * 100n).toBe(obUnits);
          expect(obligation.originalDebtorCompanyId).toBe(scenario.paymentCompanyId);
          expect(obligation.creditorCompanyId).not.toBe(scenario.paymentCompanyId);
          const sumRefs = obligation.originRefs.reduce(
            (acc, ref) => acc + toScaled4(ref.sliceYuan),
            0n
          );
          expect(sumRefs).toBe(obUnits);
          sumObligationUnits += obUnits;
          sumObligationCents += obCents;
        }
        expect(sumObligationUnits).toBe(toScaled4(plan.crossCompanyOffsetYuan));
        expect(sumObligationCents * 100n).toBe(toScaled4(plan.crossCompanyOffsetYuan));

        // Net remaining decreases by exact offset; excess stays 0
        expect(
          toScaled4(plan.beforeSummary.netRemainingPrincipalYuan) - offsetUnits
        ).toBe(toScaled4(plan.afterSummary.netRemainingPrincipalYuan));
        expect(plan.afterSummary.excessReceivedYuan).toBe("0.0000");

        // Every slice matches exact FIFO allocatedReduction delta between before and after ledgers
        const afterLedger = projectOutboundLoanRollingLedger({
          counterpartyKey: "person:分精度跨口袋测试",
          origins,
          writeOffs,
          reductions: [
            ...reductions,
            {
              kind: "contract_offset",
              id: "__pbt_verify_offset__",
              amountYuan: offsetYuan,
              status: "confirmed",
              reversedAt: null
            }
          ]
        });
        const sliceMap = new Map(
          plan.slices.map((sl) => [
            `${sl.originKind}\u0000${sl.originId}`,
            toScaled4(sl.sliceYuan)
          ])
        );
        const afterByKey = new Map(
          afterLedger.origins.map((o) => [`${o.originKind}\u0000${o.originId}`, o])
        );
        for (const beforeOrigin of ledger.origins) {
          const key = `${beforeOrigin.originKind}\u0000${beforeOrigin.originId}`;
          const afterOrigin = afterByKey.get(key)!;
          const delta =
            toScaled4(afterOrigin.allocatedReductionYuan) -
            toScaled4(beforeOrigin.allocatedReductionYuan);
          expect(sliceMap.get(key) ?? 0n).toBe(delta);
        }

        // Exceeding net remaining must throw
        expect(() =>
          planContractPaymentOutboundLoanOffsetSlices({
            counterpartyKey: "person:分精度跨口袋测试",
            paymentCompanyEntityId: scenario.paymentCompanyId,
            offsetAmountYuan: unitsToYuan(netRemainingUnits + 100n),
            origins,
            writeOffs,
            existingReductions: reductions
          })
        ).toThrow("超出借款人当前净待还本金");
      }),
      { numRuns: 100 }
    );
  });

  it("counterpartyKey matches contributorKey namespace strictly for all valid borrower kinds", () => {
    const kindArb = fc.constantFrom("construction_enterprise", "person", "other");
    fc.assert(
      fc.property(kindArb, fc.string(), (kind, raw) => {
        const outboundKey = tryBuildOutboundLoanCounterpartyKey({
          borrowerKind: kind,
          borrowerBusinessPartyId: kind === "construction_enterprise" ? raw : null,
          borrowerName: kind === "construction_enterprise" ? null : raw
        });
        const contributorKey = tryBuildContributorKey({
          contributorKind: kind,
          contributorId: kind === "construction_enterprise" ? raw : null,
          contributorName: kind === "construction_enterprise" ? null : raw
        });
        expect(outboundKey).toBe(contributorKey);
        if (outboundKey !== null) {
          const parsed = parseOutboundLoanCounterpartyKey(outboundKey);
          expect(parsed.borrowerKind).toBe(kind);
        }
      }),
      { numRuns: 200 }
    );
  });

  it("overdue evaluation and Beijing calendar day differences satisfy exact additivity & monotonicity", () => {
    const dateFromEpochDay = (dayIndex: number): string => {
      const d = new Date(Date.UTC(2020, 0, 1 + dayIndex));
      const y = String(d.getUTCFullYear()).padStart(4, "0");
      const m = String(d.getUTCMonth() + 1).padStart(2, "0");
      const day = String(d.getUTCDate()).padStart(2, "0");
      return `${y}-${m}-${day}`;
    };
    const dayIndexArb = fc.integer({ min: 0, max: 4000 }); // 2020..2030 incl. leap years

    fc.assert(
      fc.property(
        dayIndexArb,
        dayIndexArb,
        dayIndexArb,
        fc.integer({ min: 0, max: 10_000_000 }),
        (d1, d2, d3, remainingUnits) => {
          const s1 = dateFromEpochDay(d1);
          const s2 = dateFromEpochDay(d2);
          const s3 = dateFromEpochDay(d3);

          expect(diffChinaCalendarDays(s1, s2)).toBe(d2 - d1);
          expect(diffChinaCalendarDays(s1, s2) + diffChinaCalendarDays(s2, s1)).toBe(0);
          expect(diffChinaCalendarDays(s1, s3)).toBe(
            diffChinaCalendarDays(s1, s2) + diffChinaCalendarDays(s2, s3)
          );

          const result = evaluateOutboundLoanOverdue({
            expectedRepayOn: s1,
            remainingPrincipalYuan: unitsToYuan(BigInt(remainingUnits)),
            asOf: s2
          });
          const expectedOverdue = remainingUnits > 0 && d2 > d1;
          expect(result.isOverdue).toBe(expectedOverdue);
          expect(result.overdueDays).toBe(expectedOverdue ? d2 - d1 : 0);
        }
      ),
      { numRuns: 200 }
    );
  });
});
