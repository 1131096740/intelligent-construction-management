import { describe, expect, it } from "vitest";
import {
  buildContributorKey,
  parseContributorKey
} from "./contributor-rolling-principal";
import {
  buildOutboundLoanCounterpartyKey,
  compareOutboundLoanOrigins,
  compareOutboundLoanReductions,
  diffChinaCalendarDays,
  evaluateOutboundLoanOverdue,
  evaluateOutboundLoanOverdueFromOrigins,
  findOutboundLoanOrigin,
  parseOutboundLoanCounterpartyKey,
  planContractPaymentOutboundLoanOffsetSlices,
  previewOutboundLoanReductionImpact,
  projectOutboundLoanRollingLedger,
  tryBuildOutboundLoanCounterpartyKey,
  type OutboundLoanOriginInput
} from "./outbound-loan-rolling-ledger";

describe("outbound-loan-rolling-ledger", () => {
  describe("canonical counterpartyKey (co-namespaced with contributorKey)", () => {
    it("generates keys strictly matching contributorKey across construction_enterprise, person, and other", () => {
      const ceKey = buildOutboundLoanCounterpartyKey({
        borrowerKind: "construction_enterprise",
        borrowerBusinessPartyId: " bp-99 "
      });
      expect(ceKey).toBe("construction_enterprise:bp-99");
      expect(ceKey).toBe(
        buildContributorKey({
          contributorKind: "construction_enterprise",
          contributorId: " bp-99 "
        })
      );
      expect(parseContributorKey(ceKey)).toEqual({
        contributorKind: "construction_enterprise",
        value: "bp-99"
      });

      const personKey = buildOutboundLoanCounterpartyKey({
        borrowerKind: "person",
        borrowerName: "  张\u3000\u3000三\t "
      });
      expect(personKey).toBe("person:张 三");
      expect(personKey).toBe(
        buildContributorKey({
          contributorKind: "person",
          contributorName: "  张\u3000\u3000三\t "
        })
      );

      const otherKey = buildOutboundLoanCounterpartyKey({
        borrowerKind: "other",
        borrowerName: "\u3000某劳务\n  合作公司\u3000"
      });
      expect(otherKey).toBe("other:某劳务 合作公司");
      expect(otherKey).toBe(
        buildContributorKey({
          contributorKind: "other",
          contributorName: "\u3000某劳务\n  合作公司\u3000"
        })
      );
    });

    it("rejects internal company entities and incomplete inputs", () => {
      expect(
        tryBuildOutboundLoanCounterpartyKey({
          borrowerKind: "company",
          borrowerBusinessPartyId: "cmp-1"
        })
      ).toBeNull();
      expect(() =>
        buildOutboundLoanCounterpartyKey({
          borrowerKind: "company",
          borrowerBusinessPartyId: "cmp-1"
        })
      ).toThrow("公司互转台账");
      expect(() => parseOutboundLoanCounterpartyKey("company:cmp-1")).toThrow(
        "我方旗下公司归集键不适用于对外出借台账"
      );

      expect(
        tryBuildOutboundLoanCounterpartyKey({
          borrowerKind: "unknown",
          borrowerName: "张三"
        })
      ).toBeNull();
      expect(
        tryBuildOutboundLoanCounterpartyKey({
          borrowerKind: "person",
          borrowerName: " \u3000 "
        })
      ).toBeNull();
      expect(
        tryBuildOutboundLoanCounterpartyKey({
          borrowerKind: "construction_enterprise",
          borrowerBusinessPartyId: "   "
        })
      ).toBeNull();
      expect(() =>
        buildOutboundLoanCounterpartyKey({
          borrowerKind: "person",
          borrowerName: null
        })
      ).toThrow("借款人资料不完整");
    });

    it("parses valid counterpartyKeys including free-text colons and rejects malformed keys", () => {
      expect(parseOutboundLoanCounterpartyKey("construction_enterprise:bp-1")).toEqual({
        borrowerKind: "construction_enterprise",
        value: "bp-1"
      });
      expect(parseOutboundLoanCounterpartyKey("person:王五:包工头")).toEqual({
        borrowerKind: "person",
        value: "王五:包工头"
      });
      expect(parseOutboundLoanCounterpartyKey("other:甲乙合作社")).toEqual({
        borrowerKind: "other",
        value: "甲乙合作社"
      });

      expect(() => parseOutboundLoanCounterpartyKey("person:张  三")).toThrow("未规范化");
      expect(() => parseOutboundLoanCounterpartyKey("person:张\u3000三")).toThrow("未规范化");
      expect(() => parseOutboundLoanCounterpartyKey("construction_enterprise:")).toThrow();
      expect(() => parseOutboundLoanCounterpartyKey("unknown:123")).toThrow();
      expect(() => parseOutboundLoanCounterpartyKey("no-colon")).toThrow();
    });
  });

  describe("deterministic ordering", () => {
    it("sorts origins strictly by (occurredOn ASC, createdAt ASC, originKind ASC, originId ASC) including microsecond ties", () => {
      const makeOrigin = (
        overrides: Partial<OutboundLoanOriginInput>
      ): OutboundLoanOriginInput => ({
        originKind: "approved_disbursement",
        originId: "id-1",
        projectId: "proj-1",
        occurredOn: "2026-12-01",
        createdAt: "2026-12-01T10:00:00.123456Z",
        principalYuan: "100.0000",
        fundingChannel: "company",
        sourceCompanyEntityId: "cmp-a",
        ...overrides
      });

      const items: OutboundLoanOriginInput[] = [
        makeOrigin({ originId: "later-day", occurredOn: "2026-12-02" }),
        makeOrigin({
          originKind: "backfill_loan",
          originId: "a",
          occurredOn: "2026-12-01",
          createdAt: "2026-12-01T10:00:00.123456Z"
        }),
        makeOrigin({
          originKind: "approved_disbursement",
          originId: "z",
          occurredOn: "2026-12-01",
          createdAt: "2026-12-01T10:00:00.123456Z"
        }),
        makeOrigin({
          originKind: "approved_disbursement",
          originId: "a",
          occurredOn: "2026-12-01",
          createdAt: "2026-12-01T10:00:00.123456Z"
        }),
        makeOrigin({
          originKind: "approved_disbursement",
          originId: "sub-ms-earlier",
          occurredOn: "2026-12-01",
          createdAt: "2026-12-01T10:00:00.123455Z"
        })
      ];

      const sorted = [...items].sort(compareOutboundLoanOrigins);
      expect(sorted.map((x) => `${x.occurredOn}|${x.originKind}|${x.originId}`)).toEqual([
        "2026-12-01|approved_disbursement|sub-ms-earlier",
        "2026-12-01|approved_disbursement|a",
        "2026-12-01|approved_disbursement|z",
        "2026-12-01|backfill_loan|a",
        "2026-12-02|approved_disbursement|later-day"
      ]);
    });

    it("sorts reductions strictly by (occurredOn ASC, createdAt ASC, kind ASC, id ASC) and rejects invalid dates", () => {
      const items = [
        {
          occurredOn: "2026-12-05",
          createdAt: "2026-12-05T08:00:00Z",
          kind: "repayment" as const,
          id: "r1"
        },
        {
          occurredOn: "2026-12-01",
          createdAt: "2026-12-01T08:00:00Z",
          kind: "contract_offset" as const,
          id: "c1"
        },
        {
          occurredOn: "2026-12-01",
          createdAt: "2026-12-01T08:00:00Z",
          kind: "bilateral_offset" as const,
          id: "b1"
        }
      ];

      const sorted = [...items].sort(compareOutboundLoanReductions);
      expect(sorted.map((x) => `${x.kind}:${x.id}`)).toEqual([
        "bilateral_offset:b1",
        "contract_offset:c1",
        "repayment:r1"
      ]);

      expect(() =>
        compareOutboundLoanOrigins(
          {
            occurredOn: "2026-02-30",
            createdAt: "2026-02-28T00:00:00Z",
            originKind: "backfill_loan",
            originId: "x"
          },
          {
            occurredOn: "2026-03-01",
            createdAt: "2026-03-01T00:00:00Z",
            originKind: "backfill_loan",
            originId: "y"
          }
        )
      ).toThrow("YYYY-MM-DD");
    });
  });

  describe("multi-project FIFO rolling deduction", () => {
    it("merges approved disbursements and backfill loans across projects and company-level with 3 reduction kinds", () => {
      const counterpartyKey = "person:张三";
      const origins: OutboundLoanOriginInput[] = [
        {
          originKind: "approved_disbursement",
          originId: "disb-2",
          loanId: "loan-2",
          code: "DWCJ-20261115-001",
          projectId: "proj-b",
          projectName: "项目B",
          occurredOn: "2026-11-15",
          createdAt: new Date("2026-11-15T08:00:00Z"),
          principalYuan: "5000.0000",
          fundingChannel: "public_cash"
        },
        {
          originKind: "backfill_loan",
          originId: "bf-loan-1",
          loanId: "bf-loan-1",
          code: "DWCJ-20261101-001",
          projectId: null, // 公司层面出借
          occurredOn: "2026-11-01",
          createdAt: new Date("2026-11-01T09:00:00Z"),
          principalYuan: "3000.1234",
          fundingChannel: "company",
          sourceCompanyEntityId: "cmp-a",
          sourceCompanyEntityName: "甲公司"
        },
        {
          originKind: "approved_disbursement",
          originId: "disb-3",
          loanId: "loan-2",
          code: "DWCJ-20261120-001",
          projectId: "proj-a",
          projectName: "项目A",
          occurredOn: "2026-11-20",
          createdAt: new Date("2026-11-20T09:00:00Z"),
          principalYuan: "4000.0000",
          fundingChannel: "external_channel"
        }
      ];

      const ledger = projectOutboundLoanRollingLedger({
        counterpartyKey,
        origins,
        reductions: [
          { kind: "repayment", id: "rep-1", amountYuan: "2000.0000", status: "confirmed" },
          {
            kind: "contract_offset",
            id: "off-1",
            amountYuan: "1500.1234",
            status: "confirmed"
          },
          {
            kind: "bilateral_offset",
            id: "bil-1",
            amountYuan: "1000.0000",
            status: "confirmed"
          },
          // Non-confirmed or reversed reductions must NOT deduct
          {
            kind: "repayment",
            id: "rep-pending",
            amountYuan: "9999.0000",
            status: "pending_review"
          },
          {
            kind: "bilateral_offset",
            id: "bil-pending",
            amountYuan: "500.0000",
            status: "pending_review"
          },
          { kind: "repayment", id: "rep-ret", amountYuan: "888.0000", status: "returned" },
          {
            kind: "repayment",
            id: "rep-cancel",
            amountYuan: "777.0000",
            status: "cancelled"
          },
          {
            kind: "repayment",
            id: "rep-rev",
            amountYuan: "666.0000",
            status: "reversed",
            reversedAt: "2026-12-05T00:00:00Z"
          },
          {
            kind: "contract_offset",
            id: "off-rev-ts",
            amountYuan: "333.0000",
            status: "confirmed",
            reversedAt: "2026-12-06T00:00:00Z"
          }
        ]
      });

      expect(ledger.origins.map((o) => o.originId)).toEqual([
        "bf-loan-1",
        "disb-2",
        "disb-3"
      ]);
      expect(ledger.origins[0]).toMatchObject({
        collectiblePrincipalYuan: "3000.1234",
        allocatedReductionYuan: "3000.1234",
        remainingPrincipalYuan: "0.0000",
        availableForWriteOffYuan: "0.0000"
      });
      expect(ledger.origins[1]).toMatchObject({
        collectiblePrincipalYuan: "5000.0000",
        allocatedReductionYuan: "1500.0000",
        remainingPrincipalYuan: "3500.0000",
        availableForWriteOffYuan: "3500.0000"
      });
      expect(ledger.origins[2]).toMatchObject({
        collectiblePrincipalYuan: "4000.0000",
        allocatedReductionYuan: "0.0000",
        remainingPrincipalYuan: "4000.0000",
        availableForWriteOffYuan: "4000.0000"
      });

      expect(ledger.summary).toEqual({
        counterpartyKey: "person:张三",
        totalPrincipalYuan: "12000.1234",
        totalConfirmedWriteOffYuan: "0.0000",
        totalPendingWriteOffYuan: "0.0000",
        totalCollectiblePrincipalYuan: "12000.1234",
        totalConfirmedRepaymentYuan: "2000.0000",
        totalConfirmedContractOffsetYuan: "1500.1234",
        totalConfirmedBilateralOffsetYuan: "1000.0000",
        totalReductionPoolYuan: "4500.1234",
        totalAllocatedReductionYuan: "4500.1234",
        pendingReductionYuan: "10499.0000",
        excessReceivedYuan: "0.0000",
        netRemainingPrincipalYuan: "7500.0000",
        totalAvailableForWriteOffYuan: "7500.0000",
        originCount: 3,
        confirmedWriteOffCount: 0,
        pendingWriteOffCount: 0,
        confirmedRepaymentCount: 1,
        confirmedContractOffsetCount: 1,
        confirmedBilateralOffsetCount: 1,
        pendingReductionCount: 2
      });
    });
  });

  describe("single-origin bad-debt write-offs & pending reservation protection", () => {
    it("deducts confirmed write-offs before FIFO allocation and protects pending write-off quotas per origin", () => {
      const counterpartyKey = "construction_enterprise:bp-1";
      const origins: OutboundLoanOriginInput[] = [
        {
          originKind: "backfill_loan",
          originId: "loan-1",
          projectId: "proj-1",
          occurredOn: "2026-10-01",
          createdAt: "2026-10-01T08:00:00Z",
          principalYuan: "1000.0000",
          fundingChannel: "company",
          sourceCompanyEntityId: "cmp-a"
        },
        {
          originKind: "approved_disbursement",
          originId: "disb-2",
          projectId: "proj-2",
          occurredOn: "2026-10-15",
          createdAt: "2026-10-15T08:00:00Z",
          principalYuan: "1000.0000",
          fundingChannel: "public_cash"
        },
        {
          originKind: "approved_disbursement",
          originId: "disb-3",
          projectId: "proj-3",
          occurredOn: "2026-10-20",
          createdAt: "2026-10-20T08:00:00Z",
          principalYuan: "500.0000",
          fundingChannel: "company",
          sourceCompanyEntityId: "cmp-b"
        }
      ];

      const ledger = projectOutboundLoanRollingLedger({
        counterpartyKey,
        origins,
        writeOffs: [
          // Confirmed write-off on loan-1 (400) reduces collectible from 1000 to 600
          {
            id: "wo-approved",
            originKind: "backfill_loan",
            originId: "loan-1",
            amountYuan: "300.0000",
            status: "approved"
          },
          {
            id: "wo-confirmed-alias",
            originKind: "backfill_loan",
            originId: "loan-1",
            amountYuan: "100.0000",
            status: "confirmed"
          },
          // Pending write-off on disb-2 (600) reserves quota even if repayment shrinks remaining to 300
          {
            id: "wo-pending-1",
            originKind: "approved_disbursement",
            originId: "disb-2",
            amountYuan: "400.0000",
            status: "approval_pending"
          },
          {
            id: "wo-pending-2",
            originKind: "approved_disbursement",
            originId: "disb-2",
            amountYuan: "200.0000",
            status: "pending"
          },
          // Pending write-off on disb-3 (150) leaves 350 available for write-off
          {
            id: "wo-pending-3",
            originKind: "approved_disbursement",
            originId: "disb-3",
            amountYuan: "150.0000",
            status: "in_approval"
          },
          // Inactive write-offs must be ignored
          {
            id: "wo-rejected",
            originKind: "approved_disbursement",
            originId: "disb-3",
            amountYuan: "200.0000",
            status: "rejected"
          },
          {
            id: "wo-withdrawn",
            originKind: "approved_disbursement",
            originId: "disb-3",
            amountYuan: "100.0000",
            status: "withdrawn"
          },
          {
            id: "wo-draft",
            originKind: "approved_disbursement",
            originId: "disb-3",
            amountYuan: "50.0000",
            status: "draft"
          },
          {
            id: "wo-orphan",
            originKind: "backfill_loan",
            originId: "non-existent",
            amountYuan: "999.0000",
            status: "approved"
          }
        ],
        // Pool = 1300 -> absorbs 600 on loan-1 (collectible=600) and 700 on disb-2 (remaining=300)
        reductions: [
          { kind: "repayment", id: "rep-1", amountYuan: "1300.0000", status: "confirmed" }
        ]
      });

      expect(ledger.origins[0]).toMatchObject({
        originId: "loan-1",
        confirmedWriteOffYuan: "400.0000",
        pendingWriteOffYuan: "0.0000",
        collectiblePrincipalYuan: "600.0000",
        allocatedReductionYuan: "600.0000",
        remainingPrincipalYuan: "0.0000",
        availableForWriteOffYuan: "0.0000"
      });
      // disb-2: remaining=300, pendingWriteOff=600 -> availableForWriteOff clamps to 0 without bleeding into disb-3!
      expect(ledger.origins[1]).toMatchObject({
        originId: "disb-2",
        confirmedWriteOffYuan: "0.0000",
        pendingWriteOffYuan: "600.0000",
        collectiblePrincipalYuan: "1000.0000",
        allocatedReductionYuan: "700.0000",
        remainingPrincipalYuan: "300.0000",
        availableForWriteOffYuan: "0.0000"
      });
      // disb-3: remaining=500, pendingWriteOff=150 -> availableForWriteOff=350
      expect(ledger.origins[2]).toMatchObject({
        originId: "disb-3",
        confirmedWriteOffYuan: "0.0000",
        pendingWriteOffYuan: "150.0000",
        collectiblePrincipalYuan: "500.0000",
        allocatedReductionYuan: "0.0000",
        remainingPrincipalYuan: "500.0000",
        availableForWriteOffYuan: "350.0000"
      });

      expect(ledger.summary).toMatchObject({
        totalPrincipalYuan: "2500.0000",
        totalConfirmedWriteOffYuan: "400.0000",
        totalPendingWriteOffYuan: "750.0000",
        totalCollectiblePrincipalYuan: "2100.0000",
        totalReductionPoolYuan: "1300.0000",
        totalAllocatedReductionYuan: "1300.0000",
        excessReceivedYuan: "0.0000",
        netRemainingPrincipalYuan: "800.0000",
        totalAvailableForWriteOffYuan: "350.0000",
        confirmedWriteOffCount: 2,
        pendingWriteOffCount: 3
      });
    });
  });

  describe("excess received & retroactive / future automatic deduction", () => {
    it("parks over-repayment in excessReceivedYuan and auto-offsets future and retroactively entered loans", () => {
      const counterpartyKey = "person:李四";
      const reductions = [
        { kind: "repayment" as const, id: "rep-1", amountYuan: "1000.0000", status: "confirmed" }
      ];

      // 1. Repayment exists before any loan
      const beforeLoan = projectOutboundLoanRollingLedger({
        counterpartyKey,
        origins: [],
        reductions
      });
      expect(beforeLoan.summary.totalPrincipalYuan).toBe("0.0000");
      expect(beforeLoan.summary.excessReceivedYuan).toBe("1000.0000");
      expect(beforeLoan.summary.netRemainingPrincipalYuan).toBe("0.0000");

      // 2. New loan of 600 added -> auto-deducted by excess, leaving 400 excess
      const newerOrigin: OutboundLoanOriginInput = {
        originKind: "approved_disbursement",
        originId: "disb-new",
        projectId: "proj-2",
        occurredOn: "2026-11-10",
        createdAt: "2026-11-10T10:00:00Z",
        principalYuan: "600.0000",
        fundingChannel: "company",
        sourceCompanyEntityId: "cmp-a"
      };
      const withNewer = projectOutboundLoanRollingLedger({
        counterpartyKey,
        origins: [newerOrigin],
        reductions
      });
      expect(withNewer.origins[0]!.allocatedReductionYuan).toBe("600.0000");
      expect(withNewer.origins[0]!.remainingPrincipalYuan).toBe("0.0000");
      expect(withNewer.summary.excessReceivedYuan).toBe("400.0000");
      expect(withNewer.summary.netRemainingPrincipalYuan).toBe("0.0000");

      // 3. Earlier historical backfill loan of 700 entered retroactively -> FIFO shifts 700 to older, 300 to newer
      const olderOrigin: OutboundLoanOriginInput = {
        originKind: "backfill_loan",
        originId: "bf-old",
        projectId: "proj-1",
        occurredOn: "2026-10-01",
        createdAt: "2026-12-15T10:00:00Z",
        principalYuan: "700.0000",
        fundingChannel: "external_channel"
      };
      const withOlder = projectOutboundLoanRollingLedger({
        counterpartyKey,
        origins: [newerOrigin, olderOrigin],
        reductions
      });
      expect(withOlder.origins.map((o) => o.originId)).toEqual(["bf-old", "disb-new"]);
      expect(findOutboundLoanOrigin(withOlder, "backfill_loan", "bf-old")).toMatchObject({
        allocatedReductionYuan: "700.0000",
        remainingPrincipalYuan: "0.0000"
      });
      expect(
        findOutboundLoanOrigin(withOlder, "approved_disbursement", "disb-new")
      ).toMatchObject({
        allocatedReductionYuan: "300.0000",
        remainingPrincipalYuan: "300.0000"
      });
      expect(withOlder.summary.excessReceivedYuan).toBe("0.0000");
      expect(withOlder.summary.netRemainingPrincipalYuan).toBe("300.0000");
    });

    it("recalculates cleanly when an original loan or a reduction is reversed", () => {
      const counterpartyKey = "other:某劳务分包队";
      const origin1: OutboundLoanOriginInput = {
        originKind: "backfill_loan",
        originId: "loan-1",
        projectId: "proj-1",
        occurredOn: "2026-10-01",
        createdAt: "2026-10-01T08:00:00Z",
        principalYuan: "700.0000",
        fundingChannel: "company",
        sourceCompanyEntityId: "cmp-a"
      };
      const origin2: OutboundLoanOriginInput = {
        originKind: "approved_disbursement",
        originId: "disb-2",
        projectId: "proj-2",
        occurredOn: "2026-10-10",
        createdAt: "2026-10-10T08:00:00Z",
        principalYuan: "600.0000",
        fundingChannel: "public_cash"
      };

      // Case A: loan-1 reversed (removed from active origins) -> pool of 1000 cascades to disb-2 (600) + excess (400)
      const afterOriginReversal = projectOutboundLoanRollingLedger({
        counterpartyKey,
        origins: [origin2],
        reductions: [
          { kind: "repayment", id: "r1", amountYuan: "800.0000", status: "confirmed" },
          { kind: "bilateral_offset", id: "b1", amountYuan: "200.0000", status: "confirmed" }
        ]
      });
      expect(afterOriginReversal.origins[0]).toMatchObject({
        originId: "disb-2",
        allocatedReductionYuan: "600.0000",
        remainingPrincipalYuan: "0.0000"
      });
      expect(afterOriginReversal.summary.excessReceivedYuan).toBe("400.0000");
      expect(afterOriginReversal.summary.netRemainingPrincipalYuan).toBe("0.0000");

      // Case B: both origins active, r1 reversed -> pool shrinks to 200, loan-1 remaining=500, disb-2 remaining=600
      const afterReductionReversal = projectOutboundLoanRollingLedger({
        counterpartyKey,
        origins: [origin1, origin2],
        reductions: [
          {
            kind: "repayment",
            id: "r1",
            amountYuan: "800.0000",
            status: "reversed",
            reversedAt: "2026-12-10T00:00:00Z"
          },
          { kind: "bilateral_offset", id: "b1", amountYuan: "200.0000", status: "confirmed" }
        ]
      });
      expect(afterReductionReversal.origins[0]).toMatchObject({
        allocatedReductionYuan: "200.0000",
        remainingPrincipalYuan: "500.0000"
      });
      expect(afterReductionReversal.origins[1]).toMatchObject({
        allocatedReductionYuan: "0.0000",
        remainingPrincipalYuan: "600.0000"
      });
      expect(afterReductionReversal.summary.netRemainingPrincipalYuan).toBe("1100.0000");
    });

    it("previews proposed reduction impact with exact newlyAllocated + newlyExcess conservation", () => {
      const preview = previewOutboundLoanReductionImpact({
        counterpartyKey: "person:赵六",
        origins: [
          {
            originKind: "backfill_loan",
            originId: "o1",
            loanId: "o1",
            code: "DWCJ-001",
            projectId: "proj-1",
            projectName: "甲项目",
            occurredOn: "2026-10-01",
            createdAt: "2026-10-01T00:00:00Z",
            principalYuan: "500.0000",
            fundingChannel: "company",
            sourceCompanyEntityId: "cmp-a"
          },
          {
            originKind: "approved_disbursement",
            originId: "o2",
            loanId: "loan-2",
            code: "DWCJ-002",
            projectId: "proj-2",
            projectName: "乙项目",
            occurredOn: "2026-10-05",
            createdAt: "2026-10-05T00:00:00Z",
            principalYuan: "500.0000",
            fundingChannel: "public_cash"
          }
        ],
        reductions: [{ kind: "repayment", id: "r1", amountYuan: "300.0000", status: "confirmed" }],
        proposedAmountYuan: "900.2500",
        proposedKind: "repayment"
      });

      expect(preview.proposedAmountYuan).toBe("900.2500");
      expect(preview.before.netRemainingPrincipalYuan).toBe("700.0000");
      expect(preview.after.netRemainingPrincipalYuan).toBe("0.0000");
      expect(preview.newlyAllocatedYuan).toBe("700.0000");
      expect(preview.newlyExcessYuan).toBe("200.2500");
      expect(preview.allocationsByOrigin).toEqual([
        {
          originKind: "backfill_loan",
          originId: "o1",
          loanId: "o1",
          code: "DWCJ-001",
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
          originKind: "approved_disbursement",
          originId: "o2",
          loanId: "loan-2",
          code: "DWCJ-002",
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
  });

  describe("cross-pocket contract payment offset deterministic FIFO slicing", () => {
    it("slices across multiple pockets in FIFO order and aggregates cross-company obligations accurately", () => {
      const origins: OutboundLoanOriginInput[] = [
        // 1. Already fully consumed by earlier repayment (skipped in slices)
        {
          originKind: "backfill_loan",
          originId: "o0-paid",
          occurredOn: "2026-09-01",
          createdAt: "2026-09-01T00:00:00Z",
          projectId: "proj-1",
          principalYuan: "500.0000",
          fundingChannel: "company",
          sourceCompanyEntityId: "cmp-a",
          sourceCompanyEntityName: "甲公司"
        },
        // 2. Partially consumed by earlier repayment (remaining = 300.5000), funded by cmp-a -> cross-company
        {
          originKind: "approved_disbursement",
          originId: "o1-cmp-a",
          loanId: "loan-1",
          occurredOn: "2026-10-01",
          createdAt: "2026-10-01T00:00:00Z",
          projectId: "proj-1",
          principalYuan: "800.5000",
          fundingChannel: "company",
          sourceCompanyEntityId: "cmp-a",
          sourceCompanyEntityName: "甲公司"
        },
        // 3. Public cash (400.0000) -> no inter-company debt
        {
          originKind: "approved_disbursement",
          originId: "o2-cash",
          loanId: "loan-2",
          occurredOn: "2026-10-05",
          createdAt: "2026-10-05T00:00:00Z",
          projectId: "proj-2",
          principalYuan: "400.0000",
          fundingChannel: "public_cash"
        },
        // 4. Same company cmp-b (250.0000) -> no inter-company debt
        {
          originKind: "approved_disbursement",
          originId: "o3-cmp-b",
          loanId: "loan-3",
          occurredOn: "2026-10-10",
          createdAt: "2026-10-10T00:00:00Z",
          projectId: "proj-2",
          principalYuan: "250.0000",
          fundingChannel: "company",
          sourceCompanyEntityId: "cmp-b",
          sourceCompanyEntityName: "乙公司"
        },
        // 5. External channel (150.0000) -> no inter-company debt
        {
          originKind: "backfill_loan",
          originId: "o4-ext",
          occurredOn: "2026-10-12",
          createdAt: "2026-10-12T00:00:00Z",
          projectId: null,
          principalYuan: "150.0000",
          fundingChannel: "external_channel"
        },
        // 6. Second origin from cmp-a (200.2500) -> aggregated with o1-cmp-a!
        {
          originKind: "approved_disbursement",
          originId: "o5-cmp-a-2",
          loanId: "loan-4",
          occurredOn: "2026-10-15",
          createdAt: "2026-10-15T00:00:00Z",
          projectId: "proj-3",
          principalYuan: "200.2500",
          fundingChannel: "company",
          sourceCompanyEntityId: "cmp-a",
          sourceCompanyEntityName: "甲公司"
        },
        // 7. Origin from cmp-c (1000.0000) -> partially consumed (199.2500)
        {
          originKind: "approved_disbursement",
          originId: "o6-cmp-c",
          loanId: "loan-5",
          occurredOn: "2026-10-20",
          createdAt: "2026-10-20T00:00:00Z",
          projectId: "proj-3",
          principalYuan: "1000.0000",
          fundingChannel: "company",
          sourceCompanyEntityId: "cmp-c",
          sourceCompanyEntityName: "丙公司"
        }
      ];

      // Existing confirmed repayment = 1000 -> wipes o0-paid (500) and 500 of o1-cmp-a (leaving 300.5000)
      // Contract payment by cmp-b offsets 1500.0000:
      //   o1-cmp-a: 300.5000 (cross -> cmp-a)
      //   o2-cash:  400.0000 (public_cash)
      //   o3-cmp-b: 250.0000 (same -> cmp-b)
      //   o4-ext:   150.0000 (external_channel)
      //   o5-cmp-a: 200.2500 (cross -> cmp-a)
      //   o6-cmp-c: 199.2500 (cross -> cmp-c, remaining 800.7500)
      // Total = 300.50 + 400 + 250 + 150 + 200.25 + 199.25 = 1500.0000
      const plan = planContractPaymentOutboundLoanOffsetSlices({
        counterpartyKey: "person:王五",
        paymentCompanyEntityId: "cmp-b",
        offsetAmountYuan: "1500.00",
        origins,
        existingReductions: [
          { kind: "repayment", id: "rep-pre", amountYuan: "1000.0000", status: "confirmed" }
        ]
      });

      expect(plan.offsetAmountYuan).toBe("1500.0000");
      expect(plan.totalSlicedYuan).toBe("1500.0000");
      expect(plan.sameCompanyOffsetYuan).toBe("250.0000");
      expect(plan.crossCompanyOffsetYuan).toBe("700.0000");
      expect(plan.publicCashOffsetYuan).toBe("400.0000");
      expect(plan.externalChannelOffsetYuan).toBe("150.0000");
      expect(plan.unattributedCompanyOffsetYuan).toBe("0.0000");

      expect(
        plan.slices.map((s) => ({
          order: s.sliceOrder,
          id: s.originId,
          slice: s.sliceYuan,
          after: s.afterRemainingPrincipalYuan,
          cross: s.isCrossCompany
        }))
      ).toEqual([
        { order: 1, id: "o1-cmp-a", slice: "300.5000", after: "0.0000", cross: true },
        { order: 2, id: "o2-cash", slice: "400.0000", after: "0.0000", cross: false },
        { order: 3, id: "o3-cmp-b", slice: "250.0000", after: "0.0000", cross: false },
        { order: 4, id: "o4-ext", slice: "150.0000", after: "0.0000", cross: false },
        { order: 5, id: "o5-cmp-a-2", slice: "200.2500", after: "0.0000", cross: true },
        { order: 6, id: "o6-cmp-c", slice: "199.2500", after: "800.7500", cross: true }
      ]);

      expect(plan.interEntityObligations).toEqual([
        {
          originalDebtorCompanyId: "cmp-b",
          creditorCompanyId: "cmp-a",
          creditorCompanyName: "甲公司",
          amountYuan: "500.7500",
          amountCents: "50075",
          sliceCount: 2,
          originRefs: [
            {
              originKind: "approved_disbursement",
              originId: "o1-cmp-a",
              sliceYuan: "300.5000"
            },
            {
              originKind: "approved_disbursement",
              originId: "o5-cmp-a-2",
              sliceYuan: "200.2500"
            }
          ]
        },
        {
          originalDebtorCompanyId: "cmp-b",
          creditorCompanyId: "cmp-c",
          creditorCompanyName: "丙公司",
          amountYuan: "199.2500",
          amountCents: "19925",
          sliceCount: 1,
          originRefs: [
            {
              originKind: "approved_disbursement",
              originId: "o6-cmp-c",
              sliceYuan: "199.2500"
            }
          ]
        }
      ]);

      expect(plan.beforeSummary.netRemainingPrincipalYuan).toBe("2300.7500");
      expect(plan.afterSummary.netRemainingPrincipalYuan).toBe("800.7500");
      expect(plan.afterSummary.excessReceivedYuan).toBe("0.0000");
    });

    it("rejects contract offset exceeding net remaining principal or non-positive amounts", () => {
      const origin: OutboundLoanOriginInput = {
        originKind: "approved_disbursement",
        originId: "d1",
        projectId: "proj-1",
        occurredOn: "2026-10-01",
        createdAt: "2026-10-01T00:00:00Z",
        principalYuan: "500.0000",
        fundingChannel: "company",
        sourceCompanyEntityId: "cmp-a"
      };

      expect(() =>
        planContractPaymentOutboundLoanOffsetSlices({
          counterpartyKey: "person:张三",
          paymentCompanyEntityId: "cmp-b",
          offsetAmountYuan: "500.0001",
          origins: [origin]
        })
      ).toThrow("超出借款人当前净待还本金");

      expect(() =>
        planContractPaymentOutboundLoanOffsetSlices({
          counterpartyKey: "person:张三",
          paymentCompanyEntityId: "cmp-b",
          offsetAmountYuan: "0",
          origins: [origin]
        })
      ).toThrow("必须大于 0");

      // Already in excess -> net remaining is 0 -> any positive offset rejected
      expect(() =>
        planContractPaymentOutboundLoanOffsetSlices({
          counterpartyKey: "person:张三",
          paymentCompanyEntityId: "cmp-b",
          offsetAmountYuan: "1.0000",
          origins: [origin],
          existingReductions: [
            { kind: "repayment", id: "r1", amountYuan: "600.0000", status: "confirmed" }
          ]
        })
      ).toThrow("超出借款人当前净待还本金");
    });

    it("handles null paymentCompanyEntityId without creating invalid cross-company entries", () => {
      const plan = planContractPaymentOutboundLoanOffsetSlices({
        counterpartyKey: "person:张三",
        paymentCompanyEntityId: null,
        offsetAmountYuan: "100.0000",
        origins: [
          {
            originKind: "approved_disbursement",
            originId: "d1",
            projectId: "proj-1",
            occurredOn: "2026-10-01",
            createdAt: "2026-10-01T00:00:00Z",
            principalYuan: "100.0000",
            fundingChannel: "company",
            sourceCompanyEntityId: "cmp-a"
          }
        ]
      });

      expect(plan.interEntityObligations).toEqual([]);
      expect(plan.crossCompanyOffsetYuan).toBe("0.0000");
      expect(plan.unattributedCompanyOffsetYuan).toBe("100.0000");
      expect(plan.slices[0]!.isCrossCompany).toBe(false);
    });

    it("rejects cross-company aggregations with sub-cent remainders (including < 0.0050 yuan) and 64-bit bigint overflows", () => {
      // 1. Sub-cent < 0.0050 yuan must NOT silently round to "0" cents
      expect(() =>
        planContractPaymentOutboundLoanOffsetSlices({
          counterpartyKey: "person:张三",
          paymentCompanyEntityId: "cmp-b",
          offsetAmountYuan: "0.0040",
          origins: [
            {
              originKind: "approved_disbursement",
              originId: "d-tiny",
              projectId: "proj-1",
              occurredOn: "2026-10-01",
              createdAt: "2026-10-01T00:00:00Z",
              principalYuan: "10.0000",
              fundingChannel: "company",
              sourceCompanyEntityId: "cmp-a"
            }
          ]
        })
      ).toThrow("跨公司抵扣汇总金额必须精确到分");

      // 2. Two cross-company creditors each with 10.0040 yuan must NOT round 2000 vs 2001 cents
      expect(() =>
        planContractPaymentOutboundLoanOffsetSlices({
          counterpartyKey: "person:张三",
          paymentCompanyEntityId: "cmp-b",
          offsetAmountYuan: "20.0080",
          origins: [
            {
              originKind: "approved_disbursement",
              originId: "d-a",
              projectId: "proj-1",
              occurredOn: "2026-10-01",
              createdAt: "2026-10-01T00:00:00Z",
              principalYuan: "10.0040",
              fundingChannel: "company",
              sourceCompanyEntityId: "cmp-a"
            },
            {
              originKind: "approved_disbursement",
              originId: "d-c",
              projectId: "proj-1",
              occurredOn: "2026-10-02",
              createdAt: "2026-10-02T00:00:00Z",
              principalYuan: "10.0040",
              fundingChannel: "company",
              sourceCompanyEntityId: "cmp-c"
            }
          ]
        })
      ).toThrow("跨公司抵扣汇总金额必须精确到分");

      // 3. Two sub-cent slices to the SAME creditor summing to an exact cent (10.0040 + 10.0060 = 20.0100) succeed cleanly
      const exactSumPlan = planContractPaymentOutboundLoanOffsetSlices({
        counterpartyKey: "person:张三",
        paymentCompanyEntityId: "cmp-b",
        offsetAmountYuan: "20.0100",
        origins: [
          {
            originKind: "approved_disbursement",
            originId: "d-a1",
            projectId: "proj-1",
            occurredOn: "2026-10-01",
            createdAt: "2026-10-01T00:00:00Z",
            principalYuan: "10.0040",
            fundingChannel: "company",
            sourceCompanyEntityId: "cmp-a"
          },
          {
            originKind: "approved_disbursement",
            originId: "d-a2",
            projectId: "proj-1",
            occurredOn: "2026-10-02",
            createdAt: "2026-10-02T00:00:00Z",
            principalYuan: "10.0060",
            fundingChannel: "company",
            sourceCompanyEntityId: "cmp-a"
          }
        ]
      });
      expect(exactSumPlan.interEntityObligations).toHaveLength(1);
      expect(exactSumPlan.interEntityObligations[0]).toMatchObject({
        originalDebtorCompanyId: "cmp-b",
        creditorCompanyId: "cmp-a",
        amountYuan: "20.0100",
        amountCents: "2001",
        sliceCount: 2
      });

      // 4. Exceeding signed 64-bit integer cents max (92_233_720_368_547_758.07 yuan) throws
      expect(() =>
        planContractPaymentOutboundLoanOffsetSlices({
          counterpartyKey: "person:张三",
          paymentCompanyEntityId: "cmp-b",
          offsetAmountYuan: "92233720368547759.0000",
          origins: [
            {
              originKind: "approved_disbursement",
              originId: "d-huge",
              projectId: "proj-1",
              occurredOn: "2026-10-01",
              createdAt: "2026-10-01T00:00:00Z",
              principalYuan: "92233720368547759.0000",
              fundingChannel: "company",
              sourceCompanyEntityId: "cmp-a"
            }
          ]
        })
      ).toThrow("旧整数分兼容范围");
    });
  });

  describe("Beijing YYYY-MM-DD overdue determination & day diff", () => {
    it("evaluates before-due, exact due-date, 1-day-past, Beijing midnight UTC boundary, leap year, and paid-off cases", () => {
      // Before due date
      expect(
        evaluateOutboundLoanOverdue({
          expectedRepayOn: "2026-12-20",
          remainingPrincipalYuan: "1000.0000",
          asOf: "2026-12-15"
        })
      ).toEqual({
        isOverdue: false,
        overdueDays: 0,
        expectedRepayOn: "2026-12-20",
        asOfDate: "2026-12-15"
      });

      // Exact due date -> NOT overdue yet
      expect(
        evaluateOutboundLoanOverdue({
          expectedRepayOn: "2026-12-15",
          remainingPrincipalYuan: "1000.0000",
          asOf: "2026-12-15"
        })
      ).toEqual({
        isOverdue: false,
        overdueDays: 0,
        expectedRepayOn: "2026-12-15",
        asOfDate: "2026-12-15"
      });

      // UTC 15:59:59.999Z = Beijing 23:59:59.999 on 2026-12-15 -> NOT overdue
      expect(
        evaluateOutboundLoanOverdue({
          expectedRepayOn: "2026-12-15",
          remainingPrincipalYuan: "0.0001",
          asOf: new Date("2026-12-15T15:59:59.999Z")
        })
      ).toEqual({
        isOverdue: false,
        overdueDays: 0,
        expectedRepayOn: "2026-12-15",
        asOfDate: "2026-12-15"
      });

      // UTC 16:00:00.000Z = Beijing 00:00:00.000 on 2026-12-16 -> 1 day overdue!
      expect(
        evaluateOutboundLoanOverdue({
          expectedRepayOn: "2026-12-15",
          remainingPrincipalYuan: "0.0001",
          asOf: new Date("2026-12-15T16:00:00.000Z")
        })
      ).toEqual({
        isOverdue: true,
        overdueDays: 1,
        expectedRepayOn: "2026-12-15",
        asOfDate: "2026-12-16"
      });

      // Paid-off past due date -> NOT overdue
      expect(
        evaluateOutboundLoanOverdue({
          expectedRepayOn: "2026-10-01",
          remainingPrincipalYuan: "0.0000",
          asOf: "2026-12-15"
        })
      ).toEqual({
        isOverdue: false,
        overdueDays: 0,
        expectedRepayOn: "2026-10-01",
        asOfDate: "2026-12-15"
      });

      // No expectedRepayOn -> NOT overdue
      expect(
        evaluateOutboundLoanOverdue({
          expectedRepayOn: null,
          remainingPrincipalYuan: "500.0000",
          asOf: "2026-12-15"
        })
      ).toEqual({
        isOverdue: false,
        overdueDays: 0,
        expectedRepayOn: null,
        asOfDate: "2026-12-15"
      });

      // Leap year vs non-leap year & year boundary
      expect(diffChinaCalendarDays("2024-02-28", "2024-03-01")).toBe(2);
      expect(diffChinaCalendarDays("2026-02-28", "2026-03-01")).toBe(1);
      expect(diffChinaCalendarDays("2026-12-31", "2027-01-01")).toBe(1);
      expect(diffChinaCalendarDays("2026-12-15", "2026-12-10")).toBe(-5);
    });

    it("evaluates multi-disbursement loan overdue status from projected origins", () => {
      expect(
        evaluateOutboundLoanOverdueFromOrigins({
          expectedRepayOn: "2026-12-01",
          origins: [
            { remainingPrincipalYuan: "0.0000" },
            { remainingPrincipalYuan: "120.5000" }
          ],
          asOf: "2026-12-15"
        })
      ).toEqual({
        isOverdue: true,
        overdueDays: 14,
        expectedRepayOn: "2026-12-01",
        asOfDate: "2026-12-15",
        remainingPrincipalYuan: "120.5000"
      });

      expect(
        evaluateOutboundLoanOverdueFromOrigins({
          expectedRepayOn: "2026-12-01",
          origins: [
            { remainingPrincipalYuan: "0.0000" },
            { remainingPrincipalYuan: "0.0000" }
          ],
          asOf: "2026-12-15"
        })
      ).toEqual({
        isOverdue: false,
        overdueDays: 0,
        expectedRepayOn: "2026-12-01",
        asOfDate: "2026-12-15",
        remainingPrincipalYuan: "0.0000"
      });
    });

    it("rejects invalid calendar dates", () => {
      expect(() =>
        evaluateOutboundLoanOverdue({
          expectedRepayOn: "2026-02-29", // 2026 is not a leap year
          remainingPrincipalYuan: "100.0000",
          asOf: "2026-12-15"
        })
      ).toThrow("YYYY-MM-DD");

      expect(() => diffChinaCalendarDays("2026-13-01", "2026-12-15")).toThrow("YYYY-MM-DD");
    });
  });

  describe("input validation guards", () => {
    it("guards against duplicate IDs, channel/company mismatches, and unknown statuses", () => {
      const origin: OutboundLoanOriginInput = {
        originKind: "backfill_loan",
        originId: "o1",
        projectId: null,
        occurredOn: "2026-10-01",
        createdAt: "2026-10-01T00:00:00Z",
        principalYuan: "100.0000",
        fundingChannel: "company",
        sourceCompanyEntityId: "cmp-a"
      };

      expect(() =>
        projectOutboundLoanRollingLedger({
          counterpartyKey: "person:张三",
          origins: [origin, origin]
        })
      ).toThrow("重复");

      expect(() =>
        projectOutboundLoanRollingLedger({
          counterpartyKey: "person:张三",
          origins: [{ ...origin, sourceCompanyEntityId: null }]
        })
      ).toThrow("缺少所属公司主体");

      expect(() =>
        projectOutboundLoanRollingLedger({
          counterpartyKey: "person:张三",
          origins: [
            {
              ...origin,
              fundingChannel: "public_cash",
              sourceCompanyEntityId: "cmp-a"
            }
          ]
        })
      ).toThrow("不能绑定具体公司主体");

      expect(() =>
        projectOutboundLoanRollingLedger({
          counterpartyKey: "person:张三",
          origins: [origin],
          writeOffs: [
            {
              id: "w1",
              originKind: "backfill_loan",
              originId: "o1",
              amountYuan: "10",
              status: "approved"
            },
            {
              id: "w1",
              originKind: "backfill_loan",
              originId: "o1",
              amountYuan: "10",
              status: "approved"
            }
          ]
        })
      ).toThrow("重复");

      expect(() =>
        projectOutboundLoanRollingLedger({
          counterpartyKey: "person:张三",
          origins: [origin],
          reductions: [
            { kind: "repayment", id: "r1", amountYuan: "10", status: "confirmed" },
            { kind: "repayment", id: "r1", amountYuan: "10", status: "confirmed" }
          ]
        })
      ).toThrow("重复");

      expect(() =>
        projectOutboundLoanRollingLedger({
          counterpartyKey: "person:张三",
          origins: [origin],
          writeOffs: [
            {
              id: "w1",
              originKind: "backfill_loan",
              originId: "o1",
              amountYuan: "10",
              status: "bogus_status"
            }
          ]
        })
      ).toThrow("未知坏账核销状态");

      expect(() =>
        projectOutboundLoanRollingLedger({
          counterpartyKey: "person:张三",
          origins: [origin],
          reductions: [
            { kind: "repayment", id: "r1", amountYuan: "10", status: "bogus_status" }
          ]
        })
      ).toThrow("未知对外出借减债记录状态");

      expect(() =>
        previewOutboundLoanReductionImpact({
          counterpartyKey: "person:张三",
          origins: [origin],
          proposedAmountYuan: "0"
        })
      ).toThrow("必须大于 0");
    });
  });
});
