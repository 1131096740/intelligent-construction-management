import { Prisma } from "@prisma/client";
import {
  assertOutboundLoanReversalAuthority,
  evaluatePostOpeningOutboundLoanDeductReversal,
  normalizeBorrowerSelectionInput,
  normalizeOptionalExpectedRepayOn,
  normalizeOutboundLoanSourceAllocations,
  normalizePositiveOutboundLoanAmountYuan,
  normalizeThirdPartyPayerFields,
  outboundLoanApprovalDuties,
  resolveOutboundLoanBackfillConfirmGovernance,
  resolveOutboundLoanBackfillCreateGovernance,
  resolveOutboundLoanRepaymentConfirmGovernance,
  resolveOutboundLoanRepaymentCreateGovernance,
  validateDisbursementDateAndTreatment,
  validateOutboundLoanBackfillChannelAndDatePolicy,
  validateOutboundLoanRepaymentChannelAndDatePolicy
} from "./outbound-loan-policy";

describe("outbound-loan-policy", () => {
  const fixedNow = new Date("2026-12-15T06:00:00Z"); // 2026-12-15 14:00 Beijing

  describe("outboundLoanApprovalDuties (D3 serial matrix)", () => {
    it("generates 4 serial nodes with project_manager first when projectId is present", () => {
      const duties = outboundLoanApprovalDuties("proj-1");
      expect(duties).toHaveLength(4);
      expect(duties.map((d) => d.roleKeys)).toEqual([
        ["project_manager"],
        ["comprehensive_director"],
        ["finance_director"],
        ["general_manager", "chairman"]
      ]);
      expect(duties[0].roleScopesByRole).toEqual({ project_manager: "project" });
      expect(duties[1].roleScopesByRole).toEqual({ comprehensive_director: "global" });
      expect(duties[2].roleScopesByRole).toEqual({ finance_director: "global" });
      expect(duties[3].roleScopesByRole).toEqual({
        general_manager: "global",
        chairman: "global"
      });
      for (const duty of duties) {
        expect(duty.executionMode).toBe("serial");
        expect(duty.mode).toBe("any");
        expect(duty.approvedRoleKeys).toEqual([]);
        expect(duty.name).toBeTruthy();
        expect(duty.name).not.toMatch(/general_manager|chairman|finance_director|project_manager|comprehensive_director/);
      }
      expect(duties.map((d) => d.name)).toEqual([
        "项目经理审批",
        "综合部主管审批",
        "财务主管审批",
        "董事长或总经理任一人审批"
      ]);
    });

    it("generates 3 serial nodes when projectId is null (company-level loan)", () => {
      const duties = outboundLoanApprovalDuties(null);
      expect(duties).toHaveLength(3);
      expect(duties.map((d) => d.roleKeys)).toEqual([
        ["comprehensive_director"],
        ["finance_director"],
        ["general_manager", "chairman"]
      ]);
    });
  });

  describe("borrower & amount normalization", () => {
    it("rejects internal company as outbound borrower", () => {
      expect(() =>
        normalizeBorrowerSelectionInput({
          borrowerKind: "company",
          borrowerName: "建工总公司"
        })
      ).toThrow("公司互转台账");
    });

    it("normalizes person, other, and construction_enterprise selections", () => {
      expect(
        normalizeBorrowerSelectionInput({
          borrowerKind: "construction_enterprise",
          borrowerBusinessPartyId: " bp-1 "
        })
      ).toEqual({
        borrowerKind: "construction_enterprise",
        borrowerBusinessPartyId: "bp-1",
        borrowerUserId: null,
        borrowerName: null
      });

      expect(
        normalizeBorrowerSelectionInput({
          borrowerKind: "person",
          borrowerName: " 张 三 "
        })
      ).toEqual({
        borrowerKind: "person",
        borrowerBusinessPartyId: null,
        borrowerUserId: null,
        borrowerName: "张 三"
      });

      expect(
        normalizeBorrowerSelectionInput({
          borrowerKind: "person",
          borrowerUserId: "user-1"
        })
      ).toEqual({
        borrowerKind: "person",
        borrowerBusinessPartyId: null,
        borrowerUserId: "user-1",
        borrowerName: null
      });
    });

    it("validates positive amounts, expectedRepayOn, and source allocations", () => {
      expect(normalizePositiveOutboundLoanAmountYuan("100.5")).toBe("100.5000");
      expect(() => normalizePositiveOutboundLoanAmountYuan("0")).toThrow("大于零");
      expect(() => normalizePositiveOutboundLoanAmountYuan("-10")).toThrow("有效正数");

      expect(normalizeOptionalExpectedRepayOn("2026-12-31")).toBe("2026-12-31");
      expect(normalizeOptionalExpectedRepayOn("")).toBeNull();
      expect(() => normalizeOptionalExpectedRepayOn("2026-02-30")).toThrow("YYYY-MM-DD");

      const lines = normalizeOutboundLoanSourceAllocations(
        [
          { sourceBatchId: "b2", amountYuan: "40" },
          { sourceBatchId: "b1", amountYuan: "60" }
        ],
        "100.0000"
      );
      expect(lines).toEqual([
        { sourceBatchId: "b1", amountYuan: "60.0000" },
        { sourceBatchId: "b2", amountYuan: "40.0000" }
      ]);

      expect(() =>
        normalizeOutboundLoanSourceAllocations(
          [{ sourceBatchId: "b1", amountYuan: "99" }],
          "100.0000"
        )
      ).toThrow("严格等于");
    });

    it("validates third-party payer fields strictly", () => {
      expect(normalizeThirdPartyPayerFields({ thirdPartyPayerEnabled: false })).toEqual({
        thirdPartyPayerEnabled: false,
        actualPayerName: null,
        thirdPartyPayerBasis: null
      });
      expect(() =>
        normalizeThirdPartyPayerFields({
          thirdPartyPayerEnabled: false,
          actualPayerName: "代还人"
        })
      ).toThrow("请勿填写");
      expect(() =>
        normalizeThirdPartyPayerFields({
          thirdPartyPayerEnabled: true,
          actualPayerName: "代还人",
          thirdPartyPayerBasis: ""
        })
      ).toThrow("第三方代还依据");
      expect(
        normalizeThirdPartyPayerFields({
          thirdPartyPayerEnabled: true,
          actualPayerName: "李四公司",
          thirdPartyPayerBasis: "借款人委托书编号2026-01"
        })
      ).toEqual({
        thirdPartyPayerEnabled: true,
        actualPayerName: "李四公司",
        thirdPartyPayerBasis: "借款人委托书编号2026-01"
      });
    });
  });

  describe("dynamic three-state date guard (disbursement, backfill, repayment)", () => {
    it("enforces disbursement 3-state date rules", () => {
      expect(() =>
        validateDisbursementDateAndTreatment({
          paidOn: "2026-12-09",
          openingTreatment: "post_opening_deduct",
          anchorAsOfDate: "2026-12-10",
          currentBalanceKnown: true,
          hasPendingCorrection: false,
          expectedRegistrationId: "reg-1",
          sourceAllocations: [{ sourceBatchId: "b1", amountYuan: "100" }],
          amountYuan: "100.0000",
          now: fixedNow
        })
      ).toThrow("早于该账户最近余额核对日期");

      expect(() =>
        validateDisbursementDateAndTreatment({
          paidOn: "2026-12-11",
          openingTreatment: "included_in_opening",
          anchorAsOfDate: "2026-12-10",
          currentBalanceKnown: true,
          hasPendingCorrection: false,
          amountYuan: "100.0000",
          now: fixedNow
        })
      ).toThrow("晚于该账户最近余额核对日期");

      // Same day allows either treatment
      expect(
        validateDisbursementDateAndTreatment({
          paidOn: "2026-12-10",
          openingTreatment: "included_in_opening",
          anchorAsOfDate: "2026-12-10",
          currentBalanceKnown: true,
          hasPendingCorrection: false,
          amountYuan: "100.0000",
          now: fixedNow
        }).normalizedAllocations
      ).toEqual([]);

      expect(
        validateDisbursementDateAndTreatment({
          paidOn: "2026-12-10",
          openingTreatment: "post_opening_deduct",
          anchorAsOfDate: "2026-12-10",
          currentBalanceKnown: true,
          hasPendingCorrection: false,
          expectedRegistrationId: "reg-1",
          sourceAllocations: [{ sourceBatchId: "b1", amountYuan: "100" }],
          amountYuan: "100.0000",
          now: fixedNow
        }).expectedRegistrationId
      ).toBe("reg-1");

      // Future date blocked
      expect(() =>
        validateDisbursementDateAndTreatment({
          paidOn: "2026-12-16",
          openingTreatment: "post_opening_deduct",
          anchorAsOfDate: "2026-12-10",
          currentBalanceKnown: true,
          hasPendingCorrection: false,
          expectedRegistrationId: "reg-1",
          sourceAllocations: [{ sourceBatchId: "b1", amountYuan: "100" }],
          amountYuan: "100.0000",
          now: fixedNow
        })
      ).toThrow();
    });

    it("locks external_channel to included_in_opening for both backfill and repayment", () => {
      expect(() =>
        validateOutboundLoanBackfillChannelAndDatePolicy({
          fundingChannel: "external_channel",
          openingTreatment: "post_opening_deduct",
          disbursedOn: "2026-12-01",
          externalChannelLabel: "老板个人历史垫出",
          amountYuan: "100.0000",
          now: fixedNow
        })
      ).toThrow("不动系统账户余额");

      expect(() =>
        validateOutboundLoanRepaymentChannelAndDatePolicy({
          receiptChannel: "external_channel",
          openingTreatment: "post_opening_add",
          receivedOn: "2026-12-01",
          externalChannelLabel: "历史外部账户收回",
          now: fixedNow
        })
      ).toThrow("不动系统账户余额");
    });

    it("blocks switching openingTreatment on resubmit", () => {
      expect(() =>
        validateOutboundLoanRepaymentChannelAndDatePolicy({
          receiptChannel: "company",
          openingTreatment: "post_opening_add",
          receivedOn: "2026-12-12",
          scopeKey: "company:c1",
          systemAccountKind: "company",
          anchorAsOfDate: "2026-12-10",
          currentBalanceKnown: true,
          hasPendingCorrection: false,
          isResubmit: true,
          previousOpeningTreatment: "included_in_opening",
          now: fixedNow
        })
      ).toThrow("不可切换");
    });
  });

  describe("5-state dual-track governance & reversal authority", () => {
    it("enforces public_cash post_opening_deduct/add custodian-only direct confirm with password", () => {
      expect(
        resolveOutboundLoanBackfillCreateGovernance({
          fundingChannel: "public_cash",
          openingTreatment: "post_opening_deduct",
          roles: ["comprehensive_director"],
          isCustodian: true
        })
      ).toEqual({ directConfirm: true, requiresPassword: true, actorTrack: "custodian" });

      expect(() =>
        resolveOutboundLoanBackfillCreateGovernance({
          fundingChannel: "public_cash",
          openingTreatment: "post_opening_deduct",
          roles: ["finance_director"],
          isCustodian: false
        })
      ).toThrow("公共现金保管人");

      expect(() =>
        resolveOutboundLoanRepaymentCreateGovernance({
          receiptChannel: "public_cash",
          openingTreatment: "post_opening_add",
          roles: ["finance_staff"],
          isCustodian: false
        })
      ).toThrow("公共现金保管人");
    });

    it("enforces company channel dual-track: finance_director direct confirm + password, finance_staff pending_review", () => {
      expect(
        resolveOutboundLoanBackfillCreateGovernance({
          fundingChannel: "company",
          openingTreatment: "post_opening_deduct",
          roles: ["finance_director"],
          isCustodian: false
        })
      ).toEqual({ directConfirm: true, requiresPassword: true, actorTrack: "finance_director" });

      expect(
        resolveOutboundLoanBackfillCreateGovernance({
          fundingChannel: "company",
          openingTreatment: "post_opening_deduct",
          roles: ["finance_staff"],
          isCustodian: false
        })
      ).toEqual({ directConfirm: false, requiresPassword: false, actorTrack: "finance_staff" });

      expect(
        resolveOutboundLoanBackfillConfirmGovernance({
          openingTreatment: "post_opening_deduct",
          roles: ["finance_director"]
        })
      ).toEqual({ requiresPassword: true });

      expect(
        resolveOutboundLoanRepaymentConfirmGovernance({
          openingTreatment: "post_opening_add",
          roles: ["finance_director"]
        })
      ).toEqual({ requiresPassword: true });
    });

    it("enforces reversal authority by channel", () => {
      expect(() =>
        assertOutboundLoanReversalAuthority({
          channel: "company",
          roles: ["comprehensive_director"],
          isCustodian: true,
          label: "对外出借放款"
        })
      ).toThrow("仅允许财务主管");

      expect(() =>
        assertOutboundLoanReversalAuthority({
          channel: "public_cash",
          roles: ["comprehensive_director"],
          isCustodian: true,
          label: "对外出借放款"
        })
      ).not.toThrow();
    });
  });

  describe("evaluatePostOpeningOutboundLoanDeductReversal", () => {
    it("blocks reversal across a confirmed balance correction", () => {
      const result = evaluatePostOpeningOutboundLoanDeductReversal({
        currentConfirmed: {
          id: "reg-3",
          version: 3,
          balanceYuan: new Prisma.Decimal("500.0000"),
          sources: [
            {
              id: "b-3",
              lineNo: 1,
              amountYuan: new Prisma.Decimal("500.0000"),
              sourceStatus: "known",
              sourceName: "期初",
              projectStatus: "pending",
              projectId: null
            }
          ]
        },
        available: {
          balanceYuan: new Prisma.Decimal("500.0000"),
          sources: [],
          pendingAllocations: [],
          heldTransferAllocations: []
        } as never,
        pendingReview: false,
        lineageBatches: [
          { id: "b-1", previousSourceBatchId: null },
          { id: "b-2", previousSourceBatchId: "b-1" },
          { id: "b-3", previousSourceBatchId: "b-2" }
        ],
        originRegistrationVersion: 2,
        maxConfirmedCorrectionVersion: 3,
        allocations: [{ sourceBatchId: "b-1", amountYuan: "100.0000" }]
      });

      expect(result.reversible).toBe(false);
      expect(result.blockedReason).toContain("余额核对更正");
    });

    it("resolves exact descendant restore credits when no subsequent correction exists", () => {
      const result = evaluatePostOpeningOutboundLoanDeductReversal({
        currentConfirmed: {
          id: "reg-3",
          version: 3,
          balanceYuan: new Prisma.Decimal("500.0000"),
          sources: [
            {
              id: "b-3",
              lineNo: 1,
              amountYuan: new Prisma.Decimal("500.0000"),
              sourceStatus: "known",
              sourceName: "期初",
              projectStatus: "pending",
              projectId: null
            }
          ]
        },
        available: {
          balanceYuan: new Prisma.Decimal("500.0000"),
          sources: [],
          pendingAllocations: [],
          heldTransferAllocations: []
        } as never,
        pendingReview: false,
        lineageBatches: [
          { id: "b-1", previousSourceBatchId: null },
          { id: "b-2", previousSourceBatchId: "b-1" },
          { id: "b-3", previousSourceBatchId: "b-2" }
        ],
        originRegistrationVersion: 2,
        maxConfirmedCorrectionVersion: null,
        allocations: [{ sourceBatchId: "b-1", amountYuan: "100.0000" }]
      });

      expect(result.reversible).toBe(true);
      expect(result.restoreCreditsByBatchId?.get("b-3")).toBe("100.0000");
    });
  });
});
