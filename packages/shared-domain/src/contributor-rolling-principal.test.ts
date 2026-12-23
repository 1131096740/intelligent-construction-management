import { describe, expect, it } from "vitest";
import {
  buildContributorKey,
  buildPaymentAdvanceContributorKey,
  compareRollingPrincipalOrigins,
  findRollingPrincipalOrigin,
  normalizeContributorName,
  parseContributorKey,
  paymentAdvanceCentsToYuan,
  previewPrincipalRepaymentBackfillImpact,
  projectContributorRollingPrincipal,
  tryBuildContributorKey,
  type RollingPrincipalOriginInput
} from "./contributor-rolling-principal";

describe("contributor-rolling-principal", () => {
  describe("normalizeContributorName & canonical contributorKey", () => {
    it("normalizes ideographic spaces, outer whitespace, and repeated inner whitespace", () => {
      expect(normalizeContributorName("  张\u3000\u3000三  ")).toBe("张 三");
      expect(normalizeContributorName("\u3000王\t\n 五\u3000")).toBe("王 五");
      expect(normalizeContributorName("   \u3000  ")).toBe("");
      expect(normalizeContributorName(null)).toBe("");
      expect(normalizeContributorName(undefined)).toBe("");
    });

    it("builds canonical contributorKeys across company, construction_enterprise, person, and other", () => {
      expect(
        buildContributorKey({ contributorKind: "company", contributorId: " cmp-1 " })
      ).toBe("company:cmp-1");
      expect(buildPaymentAdvanceContributorKey("cmp-1")).toBe("company:cmp-1");
      expect(
        buildContributorKey({
          contributorKind: "construction_enterprise",
          contributorId: "bp-9"
        })
      ).toBe("construction_enterprise:bp-9");
      expect(
        buildContributorKey({ contributorKind: "person", contributorName: " 李\u3000四 " })
      ).toBe("person:李 四");
      expect(
        buildContributorKey({ contributorKind: "other", contributorName: "某\u3000合作伙伴  集团" })
      ).toBe("other:某 合作伙伴 集团");
    });

    it("rejects unknown or incomplete contributor inputs in buildContributorKey and returns null in tryBuildContributorKey", () => {
      expect(tryBuildContributorKey({ contributorKind: "unknown" })).toBeNull();
      expect(tryBuildContributorKey({ contributorKind: "company", contributorId: "   " })).toBeNull();
      expect(tryBuildContributorKey({ contributorKind: "person", contributorName: "\u3000" })).toBeNull();

      expect(() => buildContributorKey({ contributorKind: "unknown" })).toThrow();
      expect(() =>
        buildContributorKey({ contributorKind: "construction_enterprise", contributorId: null })
      ).toThrow();
      expect(() =>
        buildContributorKey({ contributorKind: "person", contributorName: "  " })
      ).toThrow();
    });

    it("parses valid contributorKeys including free-text names with colons and rejects malformed keys", () => {
      expect(parseContributorKey("company:cmp-1")).toEqual({
        contributorKind: "company",
        value: "cmp-1"
      });
      expect(parseContributorKey("person:张三:经办")).toEqual({
        contributorKind: "person",
        value: "张三:经办"
      });
      expect(() => parseContributorKey("person:张  三")).toThrow();
      expect(() => parseContributorKey("unknown:x")).toThrow();
      expect(() => parseContributorKey("company:")).toThrow();
      expect(() => parseContributorKey("no-colon")).toThrow();
    });
  });

  describe("deterministic origin ordering", () => {
    it("sorts by (occurredOn ASC, createdAt ASC, sourceKind ASC, sourceId ASC)", () => {
      const makeOrigin = (
        overrides: Partial<RollingPrincipalOriginInput>
      ): RollingPrincipalOriginInput => ({
        sourceKind: "advance_receipt",
        sourceId: "id-1",
        projectId: "proj-1",
        occurredOn: "2026-12-01",
        createdAt: "2026-12-01T10:00:00.000Z",
        effectivePrincipalYuan: "100.0000",
        ...overrides
      });

      const items: RollingPrincipalOriginInput[] = [
        makeOrigin({ sourceId: "b", occurredOn: "2026-12-02" }),
        makeOrigin({
          sourceKind: "payment_advance",
          sourceId: "a",
          occurredOn: "2026-12-01",
          createdAt: "2026-12-01T10:00:00.000Z"
        }),
        makeOrigin({
          sourceKind: "advance_receipt",
          sourceId: "z",
          occurredOn: "2026-12-01",
          createdAt: "2026-12-01T10:00:00.000Z"
        }),
        makeOrigin({
          sourceKind: "advance_receipt",
          sourceId: "a",
          occurredOn: "2026-12-01",
          createdAt: "2026-12-01T10:00:00.000Z"
        }),
        makeOrigin({
          sourceKind: "advance_receipt",
          sourceId: "early-ts",
          occurredOn: "2026-12-01",
          createdAt: "2026-12-01T09:59:59.999Z"
        })
      ];

      const sorted = [...items].sort(compareRollingPrincipalOrigins);
      expect(sorted.map((x) => `${x.occurredOn}|${x.sourceKind}|${x.sourceId}`)).toEqual([
        "2026-12-01|advance_receipt|early-ts",
        "2026-12-01|advance_receipt|a",
        "2026-12-01|advance_receipt|z",
        "2026-12-01|payment_advance|a",
        "2026-12-02|advance_receipt|b"
      ]);
    });
  });

  describe("FIFO cross-project rolling deduction", () => {
    it("merges advances and company payment advances across projects and company-daily chronologically", () => {
      const contributorKey = "company:cmp-a";
      const origins: RollingPrincipalOriginInput[] = [
        {
          sourceKind: "payment_advance",
          sourceId: "exec-2",
          projectId: "proj-b",
          projectName: "项目B",
          occurredOn: "2026-11-15",
          createdAt: new Date("2026-11-15T08:00:00Z"),
          effectivePrincipalYuan: paymentAdvanceCentsToYuan(500_000n) // 5000.0000
        },
        {
          sourceKind: "advance_receipt",
          sourceId: "adv-1",
          code: "DZJK-20261101-001",
          projectId: null, // 公司日常
          occurredOn: "2026-11-01",
          createdAt: new Date("2026-11-01T09:00:00Z"),
          effectivePrincipalYuan: "3000.1234",
          originalAmountYuan: "3000.1234",
          historicalRepaidYuan: "0"
        },
        {
          sourceKind: "advance_receipt",
          sourceId: "adv-3",
          code: "DZJK-20261120-001",
          projectId: "proj-a",
          projectName: "项目A",
          occurredOn: "2026-11-20",
          createdAt: new Date("2026-11-20T09:00:00Z"),
          effectivePrincipalYuan: "4000.0000"
        }
      ];

      const ledger = projectContributorRollingPrincipal({
        contributorKey,
        origins,
        backfills: [
          { id: "bf-1", amountYuan: "2000.0000", status: "confirmed", reversedAt: null },
          { id: "bf-2", amountYuan: "2500.1234", status: "confirmed", reversedAt: null },
          // pending_review, returned, cancelled, reversed must NOT deduct
          { id: "bf-pending", amountYuan: "9999.0000", status: "pending_review", reversedAt: null },
          { id: "bf-returned", amountYuan: "888.0000", status: "returned", reversedAt: null },
          { id: "bf-cancelled", amountYuan: "777.0000", status: "cancelled", reversedAt: null },
          {
            id: "bf-reversed",
            amountYuan: "666.0000",
            status: "reversed",
            reversedAt: "2026-12-05T00:00:00Z"
          }
        ]
      });

      expect(ledger.origins.map((o) => o.sourceId)).toEqual(["adv-1", "exec-2", "adv-3"]);
      expect(ledger.origins[0]).toMatchObject({
        backfillAllocatedYuan: "3000.1234",
        remainingPrincipalYuan: "0.0000",
        availableForFormalApplyYuan: "0.0000"
      });
      expect(ledger.origins[1]).toMatchObject({
        backfillAllocatedYuan: "1500.0000",
        remainingPrincipalYuan: "3500.0000",
        availableForFormalApplyYuan: "3500.0000"
      });
      expect(ledger.origins[2]).toMatchObject({
        backfillAllocatedYuan: "0.0000",
        remainingPrincipalYuan: "4000.0000",
        availableForFormalApplyYuan: "4000.0000"
      });
      expect(ledger.summary).toEqual({
        contributorKey: "company:cmp-a",
        totalPrincipalYuan: "12000.1234",
        totalFormalPaidYuan: "0.0000",
        totalFormalReservedYuan: "0.0000",
        totalFormalOccupiedYuan: "0.0000",
        totalBackfillRepaidYuan: "4500.1234",
        totalBackfillAllocatedYuan: "4500.1234",
        pendingBackfillYuan: "9999.0000",
        excessRepaidYuan: "0.0000",
        netRemainingPrincipalYuan: "7500.0000",
        totalAvailableForFormalApplyYuan: "7500.0000",
        originCount: 3,
        confirmedBackfillCount: 2,
        pendingBackfillCount: 1
      });
    });

    it("handles over-repayment before any borrowings and carries forward onto new & retroactive borrowings", () => {
      const contributorKey = "person:张三";
      const backfills = [{ id: "bf-1", amountYuan: "1000.0000", status: "confirmed" }];

      // 1. Repayment recorded before any borrowing exists
      const beforeBorrowing = projectContributorRollingPrincipal({
        contributorKey,
        origins: [],
        backfills
      });
      expect(beforeBorrowing.summary.totalPrincipalYuan).toBe("0.0000");
      expect(beforeBorrowing.summary.totalBackfillRepaidYuan).toBe("1000.0000");
      expect(beforeBorrowing.summary.excessRepaidYuan).toBe("1000.0000");
      expect(beforeBorrowing.summary.netRemainingPrincipalYuan).toBe("0.0000");

      // 2. A newer borrowing of 600 is entered first -> absorbs 600, excess = 400
      const newerOrigin: RollingPrincipalOriginInput = {
        sourceKind: "advance_receipt",
        sourceId: "adv-new",
        projectId: "proj-2",
        occurredOn: "2026-11-10",
        createdAt: "2026-11-10T10:00:00Z",
        effectivePrincipalYuan: "600.0000"
      };
      const withNewer = projectContributorRollingPrincipal({
        contributorKey,
        origins: [newerOrigin],
        backfills
      });
      expect(withNewer.summary.excessRepaidYuan).toBe("400.0000");
      expect(withNewer.summary.netRemainingPrincipalYuan).toBe("0.0000");
      expect(withNewer.origins[0]!.backfillAllocatedYuan).toBe("600.0000");

      // 3. Retroactively enter an OLDER historical borrowing of 700 -> FIFO shifts 700 to older, 300 to newer!
      const olderOrigin: RollingPrincipalOriginInput = {
        sourceKind: "advance_receipt",
        sourceId: "adv-old",
        projectId: "proj-1",
        occurredOn: "2026-10-01",
        createdAt: "2026-12-14T10:00:00Z", // created later, occurredOn earlier!
        effectivePrincipalYuan: "700.0000"
      };
      const withOlderRetro = projectContributorRollingPrincipal({
        contributorKey,
        origins: [newerOrigin, olderOrigin],
        backfills
      });
      expect(withOlderRetro.origins.map((o) => o.sourceId)).toEqual(["adv-old", "adv-new"]);
      expect(findRollingPrincipalOrigin(withOlderRetro, "advance_receipt", "adv-old")).toMatchObject({
        backfillAllocatedYuan: "700.0000",
        remainingPrincipalYuan: "0.0000",
        availableForFormalApplyYuan: "0.0000"
      });
      expect(findRollingPrincipalOrigin(withOlderRetro, "advance_receipt", "adv-new")).toMatchObject({
        backfillAllocatedYuan: "300.0000",
        remainingPrincipalYuan: "300.0000",
        availableForFormalApplyYuan: "300.0000"
      });
      expect(withOlderRetro.summary.excessRepaidYuan).toBe("0.0000");
      expect(withOlderRetro.summary.netRemainingPrincipalYuan).toBe("300.0000");
    });

    it("protects existing formal application reservations (pending/approved/partially_paid/paid) and ignores rejected/withdrawn", () => {
      const contributorKey = "construction_enterprise:bp-1";
      const origins: RollingPrincipalOriginInput[] = [
        {
          sourceKind: "advance_receipt",
          sourceId: "adv-1",
          projectId: "proj-1",
          occurredOn: "2026-10-01",
          createdAt: "2026-10-01T08:00:00Z",
          effectivePrincipalYuan: "1000.0000"
        },
        {
          sourceKind: "advance_receipt",
          sourceId: "adv-2",
          projectId: "proj-2",
          occurredOn: "2026-10-15",
          createdAt: "2026-10-15T08:00:00Z",
          effectivePrincipalYuan: "1000.0000"
        }
      ];

      const ledger = projectContributorRollingPrincipal({
        contributorKey,
        origins,
        applications: [
          // Pending formal app on adv-1 reserves 300
          {
            id: "app-pending",
            sourceKind: "advance_receipt",
            sourceId: "adv-1",
            status: "pending",
            requestedYuan: "300.0000",
            approvedYuan: null,
            paidYuan: "0.0000"
          },
          // Partially paid formal app on adv-1 approved 400, paid 150 (reserves 250 more)
          {
            id: "app-part",
            sourceKind: "advance_receipt",
            sourceId: "adv-1",
            status: "partially_paid",
            requestedYuan: "400.0000",
            approvedYuan: "400.0000",
            paidYuan: "150.0000"
          },
          // Rejected / withdrawn apps must not occupy quota
          {
            id: "app-rej",
            sourceKind: "advance_receipt",
            sourceId: "adv-1",
            status: "rejected",
            requestedYuan: "200.0000",
            approvedYuan: null,
            paidYuan: "0.0000"
          },
          {
            id: "app-wd",
            sourceKind: "advance_receipt",
            sourceId: "adv-2",
            status: "withdrawn",
            requestedYuan: "500.0000",
            approvedYuan: "0.0000",
            paidYuan: "0.0000"
          },
          // Paid formal app on adv-2 for 200
          {
            id: "app-paid",
            sourceKind: "advance_receipt",
            sourceId: "adv-2",
            status: "paid",
            requestedYuan: "200.0000",
            approvedYuan: "200.0000",
            paidYuan: "200.0000"
          }
        ],
        backfills: [
          { id: "bf-1", amountYuan: "1200.0000", status: "confirmed", reversedAt: null }
        ]
      });

      // adv-1: effective=1000, occupied=300+400=700, paid=150, maxBackfillOffset=300 -> absorbs 300
      expect(ledger.origins[0]).toMatchObject({
        formalPaidYuan: "150.0000",
        formalReservedYuan: "550.0000",
        formalOccupiedYuan: "700.0000",
        maxBackfillOffsetYuan: "300.0000",
        backfillAllocatedYuan: "300.0000",
        remainingPrincipalYuan: "550.0000", // 1000 - 150 - 300 (reserved for formal apps!)
        availableForFormalApplyYuan: "0.0000"
      });
      // adv-2: effective=1000, occupied=200, paid=200, maxBackfillOffset=800 -> absorbs remaining 800
      expect(ledger.origins[1]).toMatchObject({
        formalPaidYuan: "200.0000",
        formalReservedYuan: "0.0000",
        formalOccupiedYuan: "200.0000",
        maxBackfillOffsetYuan: "800.0000",
        backfillAllocatedYuan: "800.0000",
        remainingPrincipalYuan: "0.0000",
        availableForFormalApplyYuan: "0.0000"
      });
      // Remaining 1200 - 300 - 800 = 100 becomes excessRepaidYuan!
      expect(ledger.summary).toMatchObject({
        totalPrincipalYuan: "2000.0000",
        totalFormalPaidYuan: "350.0000",
        totalFormalReservedYuan: "550.0000",
        totalBackfillRepaidYuan: "1200.0000",
        totalBackfillAllocatedYuan: "1100.0000",
        excessRepaidYuan: "100.0000",
        netRemainingPrincipalYuan: "550.0000",
        totalAvailableForFormalApplyYuan: "0.0000"
      });
    });

    it("recalculates cleanly when a borrowing origin or a backfill record is reversed", () => {
      const contributorKey = "other:某施工合作方";
      const origin1: RollingPrincipalOriginInput = {
        sourceKind: "advance_receipt",
        sourceId: "adv-1",
        projectId: "proj-1",
        occurredOn: "2026-10-01",
        createdAt: "2026-10-01T08:00:00Z",
        effectivePrincipalYuan: "700.0000"
      };
      const origin2: RollingPrincipalOriginInput = {
        sourceKind: "advance_receipt",
        sourceId: "adv-2",
        projectId: "proj-2",
        occurredOn: "2026-10-10",
        createdAt: "2026-10-10T08:00:00Z",
        effectivePrincipalYuan: "600.0000"
      };

      // Case A: adv-1 is reversed -> excluded from origins, pool of 1000 flows onto adv-2 (600) + excess (400)
      const afterOriginReversal = projectContributorRollingPrincipal({
        contributorKey,
        origins: [origin2],
        backfills: [
          { id: "bf-1", amountYuan: "800.0000", status: "confirmed", reversedAt: null },
          { id: "bf-2", amountYuan: "200.0000", status: "confirmed", reversedAt: null }
        ]
      });
      expect(afterOriginReversal.origins[0]!.backfillAllocatedYuan).toBe("600.0000");
      expect(afterOriginReversal.summary.excessRepaidYuan).toBe("400.0000");
      expect(afterOriginReversal.summary.netRemainingPrincipalYuan).toBe("0.0000");

      // Case B: both origins exist, bf-1 is reversed -> pool shrinks to 200, adv-1 has 500 remaining, adv-2 has 600 remaining
      const afterBackfillReversal = projectContributorRollingPrincipal({
        contributorKey,
        origins: [origin1, origin2],
        backfills: [
          {
            id: "bf-1",
            amountYuan: "800.0000",
            status: "reversed",
            reversedAt: "2026-12-10T00:00:00Z"
          },
          { id: "bf-2", amountYuan: "200.0000", status: "confirmed", reversedAt: null }
        ]
      });
      expect(afterBackfillReversal.origins[0]).toMatchObject({
        backfillAllocatedYuan: "200.0000",
        remainingPrincipalYuan: "500.0000"
      });
      expect(afterBackfillReversal.origins[1]).toMatchObject({
        backfillAllocatedYuan: "0.0000",
        remainingPrincipalYuan: "600.0000"
      });
      expect(afterBackfillReversal.summary.excessRepaidYuan).toBe("0.0000");
      expect(afterBackfillReversal.summary.netRemainingPrincipalYuan).toBe("1100.0000");
    });

    it("previews proposed backfill impact with exact newlyAllocated + newlyExcess conservation", () => {
      const preview = previewPrincipalRepaymentBackfillImpact({
        contributorKey: "person:赵六",
        origins: [
          {
            sourceKind: "advance_receipt",
            sourceId: "adv-1",
            code: "DZJK-001",
            projectId: "proj-1",
            projectName: "甲项目",
            occurredOn: "2026-10-01",
            createdAt: "2026-10-01T00:00:00Z",
            effectivePrincipalYuan: "500.0000"
          },
          {
            sourceKind: "advance_receipt",
            sourceId: "adv-2",
            code: "DZJK-002",
            projectId: "proj-2",
            projectName: "乙项目",
            occurredOn: "2026-10-05",
            createdAt: "2026-10-05T00:00:00Z",
            effectivePrincipalYuan: "500.0000"
          }
        ],
        backfills: [{ id: "bf-1", amountYuan: "300.0000", status: "confirmed" }],
        proposedAmountYuan: "900.2500"
      });

      expect(preview.proposedAmountYuan).toBe("900.2500");
      expect(preview.before.netRemainingPrincipalYuan).toBe("700.0000");
      expect(preview.after.netRemainingPrincipalYuan).toBe("0.0000");
      expect(preview.newlyAllocatedYuan).toBe("700.0000");
      expect(preview.newlyExcessYuan).toBe("200.2500");
      expect(preview.allocationsByOrigin).toEqual([
        {
          sourceKind: "advance_receipt",
          sourceId: "adv-1",
          code: "DZJK-001",
          projectId: "proj-1",
          projectName: "甲项目",
          occurredOn: "2026-10-01",
          beforeAllocatedYuan: "300.0000",
          afterAllocatedYuan: "500.0000",
          deltaAllocatedYuan: "200.0000",
          beforeRemainingYuan: "200.0000",
          afterRemainingYuan: "0.0000"
        },
        {
          sourceKind: "advance_receipt",
          sourceId: "adv-2",
          code: "DZJK-002",
          projectId: "proj-2",
          projectName: "乙项目",
          occurredOn: "2026-10-05",
          beforeAllocatedYuan: "0.0000",
          afterAllocatedYuan: "500.0000",
          deltaAllocatedYuan: "500.0000",
          beforeRemainingYuan: "500.0000",
          afterRemainingYuan: "0.0000"
        }
      ]);
    });

    it("guards against duplicate origins/applications/backfills and invalid amounts", () => {
      const origin: RollingPrincipalOriginInput = {
        sourceKind: "advance_receipt",
        sourceId: "adv-1",
        projectId: null,
        occurredOn: "2026-10-01",
        createdAt: "2026-10-01T00:00:00Z",
        effectivePrincipalYuan: "100.0000"
      };

      expect(() =>
        projectContributorRollingPrincipal({
          contributorKey: "person:张三",
          origins: [origin, origin]
        })
      ).toThrow("重复");

      expect(() =>
        projectContributorRollingPrincipal({
          contributorKey: "person:张三",
          origins: [origin],
          applications: [
            {
              id: "a1",
              sourceKind: "advance_receipt",
              sourceId: "adv-1",
              status: "pending",
              requestedYuan: "10",
              approvedYuan: null,
              paidYuan: "0"
            },
            {
              id: "a1",
              sourceKind: "advance_receipt",
              sourceId: "adv-1",
              status: "pending",
              requestedYuan: "10",
              approvedYuan: null,
              paidYuan: "0"
            }
          ]
        })
      ).toThrow("重复");

      expect(() =>
        projectContributorRollingPrincipal({
          contributorKey: "person:张三",
          origins: [origin],
          backfills: [
            { id: "b1", amountYuan: "10", status: "confirmed" },
            { id: "b1", amountYuan: "10", status: "confirmed" }
          ]
        })
      ).toThrow("重复");

      expect(() =>
        previewPrincipalRepaymentBackfillImpact({
          contributorKey: "person:张三",
          origins: [origin],
          proposedAmountYuan: "0"
        })
      ).toThrow("必须大于 0");
    });

    it("treats draft and abandoned formal applications as zero occupancy", () => {
      const origin: RollingPrincipalOriginInput = {
        sourceKind: "advance_receipt",
        sourceId: "adv-draft-1",
        projectId: null,
        occurredOn: "2026-10-01",
        createdAt: "2026-10-01T00:00:00Z",
        effectivePrincipalYuan: "10000.0000"
      };

      const ledger = projectContributorRollingPrincipal({
        contributorKey: "person:张三",
        origins: [origin],
        applications: [
          {
            id: "app-draft",
            sourceKind: "advance_receipt",
            sourceId: "adv-draft-1",
            status: "draft",
            requestedYuan: "4000.0000",
            approvedYuan: null,
            paidYuan: "0.0000"
          },
          {
            id: "app-abandoned",
            sourceKind: "advance_receipt",
            sourceId: "adv-draft-1",
            status: "abandoned",
            requestedYuan: "3000.0000",
            approvedYuan: null,
            paidYuan: "0.0000"
          }
        ]
      });

      expect(ledger.summary.totalFormalReservedYuan).toBe("0.0000");
      expect(ledger.summary.totalFormalOccupiedYuan).toBe("0.0000");
      expect(ledger.summary.totalAvailableForFormalApplyYuan).toBe("10000.0000");
      expect(ledger.origins[0]?.availableForFormalApplyYuan).toBe("10000.0000");
    });
  });
});
