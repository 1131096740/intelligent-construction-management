import { Prisma } from "@prisma/client";
import {
  assertContractAdvanceCapacityForExistingPayment,
  assertContractAdvanceTotalCapacity,
  calculateContractAdvanceCapacitySummary,
  evaluateContractAdvanceWarning,
  resolveContractAdvanceLimitCents
} from "./contract-advance-capacity";

describe("contract-advance-capacity (#559)", () => {
  describe("evaluateContractAdvanceWarning", () => {
    it("does not trigger warning at or below exact 30% threshold", () => {
      const exactThirty = evaluateContractAdvanceWarning({
        contractAmountCents: 100_000_000n, // ¥1,000,000.00
        existingAdvanceOccupiedCents: 10_000_000n, // ¥100,000.00
        currentRequestAmountCents: 20_000_000n // ¥200,000.00 -> total 30.00%
      });
      expect(exactThirty.exceedsThreshold).toBe(false);
      expect(exactThirty.singleRequestExceedsThreshold).toBe(false);
      expect(exactThirty.cumulativeExceedsThreshold).toBe(false);
      expect(exactThirty.severity).toBe("none");
      expect(exactThirty.cumulativePercentText).toBe("30.00%");
      expect(exactThirty.label).toBeNull();
    });

    it("triggers red warning when single request exceeds 30% by even 1 cent", () => {
      const overByOneCent = evaluateContractAdvanceWarning({
        contractAmountCents: 100_000_000n,
        existingAdvanceOccupiedCents: 0n,
        currentRequestAmountCents: 30_000_001n
      });
      expect(overByOneCent.exceedsThreshold).toBe(true);
      expect(overByOneCent.singleRequestExceedsThreshold).toBe(true);
      expect(overByOneCent.cumulativeExceedsThreshold).toBe(true);
      expect(overByOneCent.severity).toBe("warning");
      expect(overByOneCent.label).toBe("预付超 30% 重点关注");
      // Never displays misleading "30.00%" when strictly exceeding 30%
      expect(overByOneCent.singleRequestPercentText).toBe("30.01%");
      expect(overByOneCent.message).toContain("30%");
    });

    it("triggers red warning when cumulative advances exceed 30% even if single request is <= 30%", () => {
      const cumulativeOver = evaluateContractAdvanceWarning({
        contractAmountCents: 100_000_000n,
        existingAdvanceOccupiedCents: 20_000_000n, // 20%
        currentRequestAmountCents: 15_000_000n // 15% -> cumulative 35%
      });
      expect(cumulativeOver.exceedsThreshold).toBe(true);
      expect(cumulativeOver.singleRequestExceedsThreshold).toBe(false);
      expect(cumulativeOver.cumulativeExceedsThreshold).toBe(true);
      expect(cumulativeOver.singleRequestPercentText).toBe("15.00%");
      expect(cumulativeOver.cumulativePercentText).toBe("35.00%");
      expect(cumulativeOver.message).toContain("累计预付占合同有效总额 35.00%");
    });

    it("returns info guidance without ratio threshold for unlimited-total contracts", () => {
      const unlimited = evaluateContractAdvanceWarning({
        contractAmountCents: null,
        existingAdvanceOccupiedCents: 50_000_000n,
        currentRequestAmountCents: 20_000_000n
      });
      expect(unlimited.unlimitedContractTotal).toBe(true);
      expect(unlimited.exceedsThreshold).toBe(false);
      expect(unlimited.severity).toBe("info");
      expect(unlimited.singleRequestPercentText).toBeNull();
      expect(unlimited.cumulativePercentText).toBeNull();
      expect(unlimited.label).toBe("无固定总价合同");
    });
  });

  describe("calculateContractAdvanceCapacitySummary", () => {
    it("counts all active payments, proxy payments, historical occupancy, and excludes rejected/abandoned/withdrawn remainder", () => {
      const summary = calculateContractAdvanceCapacitySummary({
        contractAmountCents: 100_000_000n,
        paymentRequests: [
          {
            id: "adv-paid",
            sourceType: "contract_advance",
            status: "paid",
            requestedAmountCents: 15_000_000n,
            approvedAmountCents: 15_000_000n,
            paidAmountCents: 15_000_000n
          },
          {
            id: "adv-pending",
            sourceType: "contract_advance",
            status: "approval_pending",
            requestedAmountCents: 5_000_000n,
            approvedAmountCents: null,
            paidAmountCents: 0n
          },
          {
            id: "settle-withdrawn-rem",
            sourceType: "signed_settlement",
            status: "partially_paid",
            requestedAmountCents: 30_000_000n,
            approvedAmountCents: 30_000_000n,
            paidAmountCents: 10_000_000n,
            remainingWithdrawnCents: 20_000_000n
          },
          {
            id: "rejected-adv",
            sourceType: "contract_advance",
            status: "approval_rejected",
            requestedAmountCents: 50_000_000n,
            approvedAmountCents: null,
            paidAmountCents: 0n
          }
        ],
        proxyPaidCents: 5_000_000n,
        historicalBalance: {
          takeoverLevel: "A",
          paidCents: 10_000_000n,
          advancePaidCents: 4_000_000n,
          advanceDeductedCents: 1_000_000n
        }
      });

      // Contract occupied: 15M (adv-paid) + 5M (adv-pending) + 10M (settle-withdrawn-rem paid only)
      // + 5M (proxy) + 10M (hist paid) + 4M (level-A full historical advance paid outside historicalPaidCents) = 49M
      // Unsettled historical advance warning still uses netAdvanceCents = 4M - 1M = 3M.
      expect(summary.contractOccupiedCents).toBe(49_000_000n);
      expect(summary.contractRemainingCents).toBe(51_000_000n);
      expect(summary.advancePaidCents).toBe(15_000_000n);
      expect(summary.advanceInFlightCents).toBe(5_000_000n);
      expect(summary.historicalUnsettledAdvanceCents).toBe(3_000_000n);
      expect(summary.existingAdvanceOccupiedCents).toBe(23_000_000n);
      expect(summary.warningThresholdAmountCents).toBe(30_000_000n);
    });

    it("P0-5: keeps fully-deducted takeoverLevel='A' historical advance in contract ceiling occupancy without double-counting NONE level", () => {
      const levelA = calculateContractAdvanceCapacitySummary({
        contractAmountCents: 1_000_000n,
        paymentRequests: [],
        proxyPaidCents: 0n,
        historicalBalance: {
          takeoverLevel: "A",
          paidCents: 0n,
          advancePaidCents: 400_000n,
          advanceDeductedCents: 400_000n
        }
      });
      expect(levelA.contractOccupiedCents).toBe(400_000n);
      expect(levelA.contractRemainingCents).toBe(600_000n);
      expect(levelA.historicalUnsettledAdvanceCents).toBe(0n);

      const levelNone = calculateContractAdvanceCapacitySummary({
        contractAmountCents: 1_000_000n,
        paymentRequests: [],
        proxyPaidCents: 0n,
        historicalBalance: {
          takeoverLevel: "NONE",
          paidCents: 400_000n,
          advancePaidCents: 400_000n,
          advanceDeductedCents: 400_000n
        }
      });
      expect(levelNone.contractOccupiedCents).toBe(400_000n);
      expect(levelNone.contractRemainingCents).toBe(600_000n);
      expect(levelNone.historicalUnsettledAdvanceCents).toBe(0n);
    });
  });

  describe("resolveContractAdvanceLimitCents & capacity assertions", () => {
    it("uses latest approved ContractSignedChange effectiveAmountYuan when present", async () => {
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ effectiveAmountYuan: new Prisma.Decimal("1200000.0000") }])
      };
      const limit = await resolveContractAdvanceLimitCents(
        tx,
        {
          id: "cv-1",
          contractId: "c-1",
          amountCents: 100_000_000n,
          amountYuan: new Prisma.Decimal("1000000.0000"),
          amountLimitType: "capped",
          numericProtocolVersion: 2
        },
        "p-1"
      );
      expect(limit).toBe(120_000_000n);
    });

    it("returns null for V2 open-ended contracts with null amountYuan and no signed change", async () => {
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([])
      };
      const limit = await resolveContractAdvanceLimitCents(
        tx,
        {
          id: "cv-1",
          contractId: "c-1",
          amountCents: 0n,
          amountYuan: null,
          amountLimitType: "capped",
          numericProtocolVersion: 2
        },
        "p-1"
      );
      expect(limit).toBeNull();
    });

    it("rejects advance exceeding remaining effective contract total and blocks existing payment if contract shrank", async () => {
      const tx = {
        $queryRaw: jest.fn((query: TemplateStringsArray | { strings?: readonly string[] }) => {
          const sql = Array.isArray(query)
            ? query.join(" ")
            : "strings" in query
              ? (query.strings ?? []).join(" ")
              : "";
          if (sql.includes("jg_read_effective_contract_change_amount_v1")) {
            return Promise.resolve([{ effectiveAmountYuan: new Prisma.Decimal("500000.0000") }]);
          }
          return Promise.resolve([{ id: "c-1" }]);
        }),
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "cv-1",
            contractId: "c-1",
            amountCents: 100_000_000n,
            amountYuan: new Prisma.Decimal("1000000.0000"),
            amountLimitType: "capped",
            numericProtocolVersion: 2
          })
        },
        paymentRequest: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "other-pay",
              sourceType: "signed_settlement",
              status: "paid",
              requestedAmountCents: 30_000_000n,
              approvedAmountCents: 30_000_000n,
              paidAmountCents: 30_000_000n
            }
          ])
        }
      };

      await expect(
        assertContractAdvanceTotalCapacity(tx as never, {
          contractId: "c-1",
          projectId: "p-1",
          contractVersion: {
            id: "cv-1",
            contractId: "c-1",
            amountCents: 100_000_000n,
            amountYuan: new Prisma.Decimal("1000000.0000"),
            amountLimitType: "capped",
            numericProtocolVersion: 2
          },
          proposedAmountCents: 25_000_000n
        })
      ).rejects.toThrow("合同预付款超过有效合同可申请总额，当前最多可申请 200,000.00 元");

      await expect(
        assertContractAdvanceCapacityForExistingPayment(
          tx as never,
          { id: "adv-1", contractId: "c-1", contractVersionId: "cv-1", projectId: "p-1" },
          25_000_000n,
          { errorPrefix: "合同预付款超过有效合同可批准总额", actionVerb: "批准" }
        )
      ).rejects.toThrow("合同预付款超过有效合同可批准总额，当前最多可批准 200,000.00 元");
    });

    it("blocks contract advance on uncapped contracts without a fixed advanceLimitYuan and enforces cap when configured (#627)", async () => {
      const tx = {
        paymentRequest: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "adv-paid-1",
              sourceType: "contract_advance",
              status: "paid",
              requestedAmountCents: 30_000_00n,
              approvedAmountCents: 30_000_00n,
              paidAmountCents: 30_000_00n
            }
          ])
        }
      };

      await expect(
        assertContractAdvanceTotalCapacity(tx as never, {
          contractId: "c-open",
          projectId: "p-1",
          contractVersion: {
            id: "cv-open",
            contractId: "c-open",
            amountCents: 0n,
            amountYuan: null,
            amountLimitType: "unlimited",
            numericProtocolVersion: 2,
            draftData: { simpleForm: { amountNature: "uncapped", amountYuan: null } }
          },
          proposedAmountCents: 10_000_00n
        })
      ).rejects.toThrow("无固定总价合同未约定固定预付款上限，禁止发起合同预付款申请");

      const allowed = await assertContractAdvanceTotalCapacity(tx as never, {
        contractId: "c-open",
        projectId: "p-1",
        contractVersion: {
          id: "cv-open",
          contractId: "c-open",
          amountCents: 0n,
          amountYuan: null,
          amountLimitType: "unlimited",
          numericProtocolVersion: 2,
          draftData: { simpleForm: { amountNature: "uncapped", amountYuan: null, advanceLimitYuan: 100000 } }
        },
        proposedAmountCents: 70_000_00n
      });
      expect(allowed.summary.unlimitedTotal).toBe(true);
      expect(allowed.warning.unlimitedContractTotal).toBe(true);

      await expect(
        assertContractAdvanceTotalCapacity(tx as never, {
          contractId: "c-open",
          projectId: "p-1",
          contractVersion: {
            id: "cv-open",
            contractId: "c-open",
            amountCents: 0n,
            amountYuan: null,
            amountLimitType: "unlimited",
            numericProtocolVersion: 2,
            draftData: { simpleForm: { amountNature: "uncapped", amountYuan: null, advanceLimitYuan: 100000 } }
          },
          proposedAmountCents: 70_000_01n
        })
      ).rejects.toThrow("无固定总价合同预付款超过合同约定的固定预付款上限，当前最多可申请 70,000.00 元");
    });

    it("converts advanceLimitYuan to cents using exact decimal rounding without float multiplication drift", async () => {
      const { readUncappedContractAdvanceLimitCents } = await import("./contract-advance-capacity");
      // 19.99 * 100 in IEEE-754 is 1998.9999999999998; 100.005 -> 10001 with ROUND_HALF_UP
      expect(
        readUncappedContractAdvanceLimitCents({
          amountLimitType: "unlimited",
          amountYuan: null,
          numericProtocolVersion: 2,
          draftData: { simpleForm: { advanceLimitYuan: 19.99 } }
        })
      ).toBe(1999n);
      expect(
        readUncappedContractAdvanceLimitCents({
          amountLimitType: "unlimited",
          amountYuan: null,
          numericProtocolVersion: 2,
          draftData: { simpleForm: { advanceLimitYuan: 100.005 } }
        })
      ).toBe(10001n);
    });
  });
});
