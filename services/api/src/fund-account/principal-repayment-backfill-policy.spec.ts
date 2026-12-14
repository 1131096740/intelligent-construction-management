import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createApiValidationPipe } from "../validation/api-validation";
import {
  CancelPrincipalRepaymentBackfillDto,
  ConfirmPrincipalRepaymentBackfillDto,
  CreatePrincipalRepaymentBackfillDto,
  ListPrincipalRepaymentBackfillsQueryDto,
  ResubmitPrincipalRepaymentBackfillDto,
  ReturnPrincipalRepaymentBackfillDto,
  ReversePrincipalRepaymentBackfillDto
} from "./principal-repayment-backfill.dto";
import {
  allowedPrincipalBackfillExternalChannel,
  allowedPrincipalBackfillOptionsForAccount,
  assertPrincipalBackfillReversalAuthority,
  evaluatePostOpeningPrincipalBackfillReversal,
  normalizeContributorSelection,
  normalizePositivePrincipalAmountYuan,
  normalizePrincipalSourceAllocations,
  normalizeThirdPartyPayeeFields,
  resolvePrincipalBackfillConfirmGovernance,
  resolvePrincipalBackfillCreateGovernance,
  validatePrincipalBackfillChannelAndDatePolicy
} from "./principal-repayment-backfill-policy";
import { POST_OPENING_CORRECTION_BLOCKED_MESSAGE } from "./fund-source-batch-occupancy";

const D = (v: string) => new Prisma.Decimal(v);

describe("principal-repayment-backfill DTO & pure policy (#784)", () => {
  const pipe = createApiValidationPipe();

  describe("DTO validation via ApiValidationPipe", () => {
    const validCreatePayload = {
      idempotencyKey: "bf-idem-1",
      contributorKind: "person",
      contributorName: "张三",
      amountYuan: "1200.5000",
      paidOn: "2026-12-10",
      paymentChannel: "company",
      openingTreatment: "post_opening_deduct",
      scopeKey: "company:cmp-1",
      expectedRegistrationId: "reg-1",
      sourceAllocations: [{ sourceBatchId: "batch-1", amountYuan: "1200.5000" }],
      thirdPartyPayeeEnabled: false,
      evidenceReference: "银行转账回单号 20261210-88"
    };

    it("accepts valid create, resubmit, confirm, return, cancel, reverse, and query DTOs", async () => {
      await expect(
        pipe.transform(validCreatePayload, {
          type: "body",
          metatype: CreatePrincipalRepaymentBackfillDto
        })
      ).resolves.toBeInstanceOf(CreatePrincipalRepaymentBackfillDto);

      const resubmitPayload = {
        expectedRevision: 2,
        contributorKind: validCreatePayload.contributorKind,
        contributorName: validCreatePayload.contributorName,
        amountYuan: validCreatePayload.amountYuan,
        paidOn: validCreatePayload.paidOn,
        paymentChannel: validCreatePayload.paymentChannel,
        openingTreatment: validCreatePayload.openingTreatment,
        scopeKey: validCreatePayload.scopeKey,
        expectedRegistrationId: validCreatePayload.expectedRegistrationId,
        sourceAllocations: validCreatePayload.sourceAllocations,
        thirdPartyPayeeEnabled: validCreatePayload.thirdPartyPayeeEnabled,
        evidenceReference: validCreatePayload.evidenceReference
      };
      await expect(
        pipe.transform(
          resubmitPayload,
          { type: "body", metatype: ResubmitPrincipalRepaymentBackfillDto }
        )
      ).resolves.toBeInstanceOf(ResubmitPrincipalRepaymentBackfillDto);

      await expect(
        pipe.transform(
          {
            expectedRevision: 1,
            reviewNote: "核实无误同意生效",
            expectedRegistrationId: "reg-2",
            sourceAllocations: [{ sourceBatchId: "batch-2", amountYuan: "1200.5000" }],
            confirmationPassword: "pw"
          },
          { type: "body", metatype: ConfirmPrincipalRepaymentBackfillDto }
        )
      ).resolves.toBeInstanceOf(ConfirmPrincipalRepaymentBackfillDto);

      await expect(
        pipe.transform(
          { expectedRevision: 1, returnReason: "日期有误请重填" },
          { type: "body", metatype: ReturnPrincipalRepaymentBackfillDto }
        )
      ).resolves.toBeInstanceOf(ReturnPrincipalRepaymentBackfillDto);

      await expect(
        pipe.transform(
          { expectedRevision: 1, cancelReason: "口径需调整为扣余额" },
          { type: "body", metatype: CancelPrincipalRepaymentBackfillDto }
        )
      ).resolves.toBeInstanceOf(CancelPrincipalRepaymentBackfillDto);

      await expect(
        pipe.transform(
          {
            idempotencyKey: "rev-1",
            reason: "重录作废",
            confirmationPassword: "pw"
          },
          { type: "body", metatype: ReversePrincipalRepaymentBackfillDto }
        )
      ).resolves.toBeInstanceOf(ReversePrincipalRepaymentBackfillDto);

      await expect(
        pipe.transform(
          {
            status: "confirmed",
            paymentChannel: "external_channel",
            openingTreatment: "included_in_opening",
            includeReversed: "false"
          },
          { type: "query", metatype: ListPrincipalRepaymentBackfillsQueryDto }
        )
      ).resolves.toBeInstanceOf(ListPrincipalRepaymentBackfillsQueryDto);
    });

    it("rejects unknown contributorKind, non-whitelisted fields, and missing confirmation fields", async () => {
      await expect(
        pipe.transform(
          { ...validCreatePayload, contributorKind: "unknown" },
          { type: "body", metatype: CreatePrincipalRepaymentBackfillDto }
        )
      ).rejects.toThrow(BadRequestException);

      await expect(
        pipe.transform(
          { ...validCreatePayload, unexpectedExtraField: "hack" },
          { type: "body", metatype: CreatePrincipalRepaymentBackfillDto }
        )
      ).rejects.toThrow(BadRequestException);

      await expect(
        pipe.transform(
          { idempotencyKey: "rev-1", reason: "作废" },
          { type: "body", metatype: ReversePrincipalRepaymentBackfillDto }
        )
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe("amount, allocation, third-party payee, and contributor normalization", () => {
    it("normalizes 4-decimal positive amounts and enforces exact allocation sum without duplicate batches", () => {
      expect(normalizePositivePrincipalAmountYuan(" 100.5 ")).toBe("100.5000");
      expect(() => normalizePositivePrincipalAmountYuan("0")).toThrow(BadRequestException);
      expect(() => normalizePositivePrincipalAmountYuan("-5")).toThrow(BadRequestException);
      expect(() => normalizePositivePrincipalAmountYuan("1.00001")).toThrow(BadRequestException);

      const allocs = normalizePrincipalSourceAllocations(
        [
          { sourceBatchId: "b-2", amountYuan: "40.125" },
          { sourceBatchId: "b-1", amountYuan: "59.8750" }
        ],
        "100.0000"
      );
      expect(allocs).toEqual([
        { sourceBatchId: "b-1", amountYuan: "59.8750" },
        { sourceBatchId: "b-2", amountYuan: "40.1250" }
      ]);

      expect(() =>
        normalizePrincipalSourceAllocations(
          [
            { sourceBatchId: "b-1", amountYuan: "50" },
            { sourceBatchId: "b-1", amountYuan: "50" }
          ],
          "100.0000"
        )
      ).toThrow(BadRequestException);

      expect(() =>
        normalizePrincipalSourceAllocations(
          [{ sourceBatchId: "b-1", amountYuan: "99.9999" }],
          "100.0000"
        )
      ).toThrow(BadRequestException);
    });

    it("enforces third-party payee pair completeness and rejects contradictory input when disabled", () => {
      expect(
        normalizeThirdPartyPayeeFields({ thirdPartyPayeeEnabled: false })
      ).toEqual({
        thirdPartyPayeeEnabled: false,
        actualPayeeName: null,
        thirdPartyPayeeBasis: null
      });

      expect(() =>
        normalizeThirdPartyPayeeFields({
          thirdPartyPayeeEnabled: false,
          actualPayeeName: "王五"
        })
      ).toThrow(BadRequestException);

      expect(() =>
        normalizeThirdPartyPayeeFields({
          thirdPartyPayeeEnabled: true,
          actualPayeeName: "王五",
          thirdPartyPayeeBasis: "   "
        })
      ).toThrow(BadRequestException);

      expect(
        normalizeThirdPartyPayeeFields({
          thirdPartyPayeeEnabled: true,
          actualPayeeName: " 王五 ",
          thirdPartyPayeeBasis: " 原出资方微信委托转账至王五账户 "
        })
      ).toEqual({
        thirdPartyPayeeEnabled: true,
        actualPayeeName: "王五",
        thirdPartyPayeeBasis: "原出资方微信委托转账至王五账户"
      });
    });

    it("rejects unknown contributorKind and normalizes person/other names into canonical contributorKeys", () => {
      expect(() =>
        normalizeContributorSelection({ contributorKind: "unknown" })
      ).toThrow(BadRequestException);

      expect(
        normalizeContributorSelection({
          contributorKind: "person",
          contributorName: "  张\u3000三  "
        })
      ).toEqual({
        contributorKind: "person",
        contributorId: null,
        contributorName: "张 三",
        directContributorKey: "person:张 三"
      });

      expect(
        normalizeContributorSelection({
          contributorKind: "company",
          contributorId: "cmp-1"
        })
      ).toEqual({
        contributorKind: "company",
        contributorId: "cmp-1",
        contributorName: null,
        directContributorKey: "company:cmp-1"
      });
    });
  });

  describe("3-state date & channel validation (create & resubmit)", () => {
    const now = new Date("2026-12-14T06:00:00.000Z"); // 2026-12-14 14:00 Beijing

    it("enforces external_channel to included_in_opening without scopeKey or allocations", () => {
      expect(
        validatePrincipalBackfillChannelAndDatePolicy({
          paymentChannel: "external_channel",
          openingTreatment: "included_in_opening",
          paidOn: "2024-03-01",
          externalChannelLabel: "股东个人银行卡历史转账",
          amountYuan: "500.0000",
          now
        })
      ).toEqual({
        scopeKey: null,
        externalChannelLabel: "股东个人银行卡历史转账",
        expectedRegistrationId: null,
        normalizedAllocations: []
      });

      expect(() =>
        validatePrincipalBackfillChannelAndDatePolicy({
          paymentChannel: "external_channel",
          openingTreatment: "post_opening_deduct",
          paidOn: "2024-03-01",
          externalChannelLabel: "外部卡",
          amountYuan: "500.0000",
          now
        })
      ).toThrow(BadRequestException);

      expect(() =>
        validatePrincipalBackfillChannelAndDatePolicy({
          paymentChannel: "external_channel",
          openingTreatment: "included_in_opening",
          paidOn: "2026-12-15", // future Beijing date
          externalChannelLabel: "外部卡",
          amountYuan: "500.0000",
          now
        })
      ).toThrow(BadRequestException);
    });

    it("enforces 3-state date boundaries for system accounts", () => {
      // paidOn < asOfDate => only included_in_opening
      expect(() =>
        validatePrincipalBackfillChannelAndDatePolicy({
          paymentChannel: "company",
          openingTreatment: "post_opening_deduct",
          paidOn: "2026-12-06",
          scopeKey: "company:c1",
          expectedRegistrationId: "reg-1",
          sourceAllocations: [{ sourceBatchId: "b1", amountYuan: "100.0000" }],
          amountYuan: "100.0000",
          systemAccountKind: "company",
          anchorAsOfDate: "2026-12-07",
          currentBalanceKnown: true,
          hasPendingCorrection: false,
          now
        })
      ).toThrow(BadRequestException);

      // paidOn > asOfDate => only post_opening_deduct
      expect(() =>
        validatePrincipalBackfillChannelAndDatePolicy({
          paymentChannel: "public_cash",
          openingTreatment: "included_in_opening",
          paidOn: "2026-12-08",
          scopeKey: "public_cash",
          amountYuan: "100.0000",
          systemAccountKind: "public_cash",
          anchorAsOfDate: "2026-12-07",
          currentBalanceKnown: true,
          hasPendingCorrection: false,
          now
        })
      ).toThrow(BadRequestException);

      // paidOn === asOfDate => allows either
      expect(() =>
        validatePrincipalBackfillChannelAndDatePolicy({
          paymentChannel: "company",
          openingTreatment: "included_in_opening",
          paidOn: "2026-12-07",
          scopeKey: "company:c1",
          amountYuan: "100.0000",
          systemAccountKind: "company",
          anchorAsOfDate: "2026-12-07",
          currentBalanceKnown: false,
          hasPendingCorrection: false,
          now
        })
      ).not.toThrow();

      expect(() =>
        validatePrincipalBackfillChannelAndDatePolicy({
          paymentChannel: "company",
          openingTreatment: "post_opening_deduct",
          paidOn: "2026-12-07",
          scopeKey: "company:c1",
          expectedRegistrationId: "reg-1",
          sourceAllocations: [{ sourceBatchId: "b1", amountYuan: "100.0000" }],
          amountYuan: "100.0000",
          systemAccountKind: "company",
          anchorAsOfDate: "2026-12-07",
          currentBalanceKnown: true,
          hasPendingCorrection: false,
          now
        })
      ).not.toThrow();

      // unknown balance or pending correction blocks post_opening_deduct
      expect(() =>
        validatePrincipalBackfillChannelAndDatePolicy({
          paymentChannel: "company",
          openingTreatment: "post_opening_deduct",
          paidOn: "2026-12-08",
          scopeKey: "company:c1",
          expectedRegistrationId: "reg-1",
          sourceAllocations: [{ sourceBatchId: "b1", amountYuan: "100.0000" }],
          amountYuan: "100.0000",
          systemAccountKind: "company",
          anchorAsOfDate: "2026-12-07",
          currentBalanceKnown: false,
          hasPendingCorrection: false,
          now
        })
      ).toThrow(ConflictException);
    });

    it("locks openingTreatment on resubmit while supporting both included_in_opening and company post_opening_deduct", () => {
      // included_in_opening resubmit can switch to external_channel, cannot switch to post_opening_deduct
      expect(() =>
        validatePrincipalBackfillChannelAndDatePolicy({
          paymentChannel: "external_channel",
          openingTreatment: "included_in_opening",
          paidOn: "2026-12-01",
          externalChannelLabel: "外部付款",
          amountYuan: "100.0000",
          isResubmit: true,
          previousOpeningTreatment: "included_in_opening",
          now
        })
      ).not.toThrow();

      expect(() =>
        validatePrincipalBackfillChannelAndDatePolicy({
          paymentChannel: "company",
          openingTreatment: "post_opening_deduct",
          paidOn: "2026-12-09",
          scopeKey: "company:c1",
          expectedRegistrationId: "reg-1",
          sourceAllocations: [{ sourceBatchId: "b1", amountYuan: "100.0000" }],
          amountYuan: "100.0000",
          systemAccountKind: "company",
          anchorAsOfDate: "2026-12-07",
          currentBalanceKnown: true,
          hasPendingCorrection: false,
          isResubmit: true,
          previousOpeningTreatment: "included_in_opening",
          now
        })
      ).toThrow(BadRequestException);

      // company post_opening_deduct resubmit preserves post_opening_deduct and re-validates allocations
      expect(() =>
        validatePrincipalBackfillChannelAndDatePolicy({
          paymentChannel: "company",
          openingTreatment: "post_opening_deduct",
          paidOn: "2026-12-09",
          scopeKey: "company:c1",
          expectedRegistrationId: "reg-2",
          sourceAllocations: [{ sourceBatchId: "b2", amountYuan: "100.0000" }],
          amountYuan: "100.0000",
          systemAccountKind: "company",
          anchorAsOfDate: "2026-12-07",
          currentBalanceKnown: true,
          hasPendingCorrection: false,
          isResubmit: true,
          previousOpeningTreatment: "post_opening_deduct",
          now
        })
      ).not.toThrow();
    });
  });

  describe("dual-track permission matrix, password requirements, and reversal authority", () => {
    it("enforces exact Spec Section 4 governance across public_cash, company, and external_channel", () => {
      // public_cash + post_opening_deduct: ONLY active custodian, directConfirm + password
      expect(
        resolvePrincipalBackfillCreateGovernance({
          paymentChannel: "public_cash",
          openingTreatment: "post_opening_deduct",
          roles: ["comprehensive_director"],
          isCustodian: true
        })
      ).toEqual({ directConfirm: true, requiresPassword: true, actorTrack: "custodian" });

      for (const deniedCase of [
        { roles: ["finance_director"] as const, isCustodian: false },
        { roles: ["finance_staff"] as const, isCustodian: false },
        { roles: ["comprehensive_director", "finance_director"] as const, isCustodian: false },
        { roles: ["finance_accountant"] as const, isCustodian: false }
      ]) {
        expect(() =>
          resolvePrincipalBackfillCreateGovernance({
            paymentChannel: "public_cash",
            openingTreatment: "post_opening_deduct",
            roles: [...deniedCase.roles],
            isCustodian: deniedCase.isCustodian
          })
        ).toThrow(ForbiddenException);
      }

      // public_cash + included_in_opening: custodian/director directConfirm+pwd, staff pending_review
      expect(
        resolvePrincipalBackfillCreateGovernance({
          paymentChannel: "public_cash",
          openingTreatment: "included_in_opening",
          roles: ["comprehensive_director", "finance_director"],
          isCustodian: false
        })
      ).toEqual({ directConfirm: true, requiresPassword: true, actorTrack: "finance_director" });

      expect(
        resolvePrincipalBackfillCreateGovernance({
          paymentChannel: "public_cash",
          openingTreatment: "included_in_opening",
          roles: ["finance_staff"],
          isCustodian: false
        })
      ).toEqual({ directConfirm: false, requiresPassword: false, actorTrack: "finance_staff" });

      // company (both treatments): finance_director direct+pwd, finance_staff pending_review, custodian forbidden
      expect(
        resolvePrincipalBackfillCreateGovernance({
          paymentChannel: "company",
          openingTreatment: "post_opening_deduct",
          roles: ["finance_director"],
          isCustodian: false
        })
      ).toEqual({ directConfirm: true, requiresPassword: true, actorTrack: "finance_director" });

      expect(
        resolvePrincipalBackfillCreateGovernance({
          paymentChannel: "company",
          openingTreatment: "post_opening_deduct",
          roles: ["finance_staff"],
          isCustodian: false
        })
      ).toEqual({ directConfirm: false, requiresPassword: false, actorTrack: "finance_staff" });

      expect(() =>
        resolvePrincipalBackfillCreateGovernance({
          paymentChannel: "company",
          openingTreatment: "included_in_opening",
          roles: ["comprehensive_director"],
          isCustodian: true
        })
      ).toThrow(ForbiddenException);

      // external_channel: finance_director direct+pwd, finance_staff pending_review, accountant forbidden
      expect(
        resolvePrincipalBackfillCreateGovernance({
          paymentChannel: "external_channel",
          openingTreatment: "included_in_opening",
          roles: ["finance_director"],
          isCustodian: false
        })
      ).toEqual({ directConfirm: true, requiresPassword: true, actorTrack: "finance_director" });

      expect(
        resolvePrincipalBackfillCreateGovernance({
          paymentChannel: "external_channel",
          openingTreatment: "included_in_opening",
          roles: ["finance_staff"],
          isCustodian: false
        })
      ).toEqual({ directConfirm: false, requiresPassword: false, actorTrack: "finance_staff" });

      expect(() =>
        resolvePrincipalBackfillCreateGovernance({
          paymentChannel: "external_channel",
          openingTreatment: "included_in_opening",
          roles: ["finance_accountant"],
          isCustodian: false
        })
      ).toThrow(ForbiddenException);
    });

    it("computes UI options, confirm password requirement, and reversal authority accurately", () => {
      expect(
        allowedPrincipalBackfillOptionsForAccount({
          accountKind: "public_cash",
          roles: ["finance_director"],
          isCustodian: false,
          currentBalanceKnown: true,
          hasPendingCorrection: false
        })
      ).toEqual({
        allowedOpeningTreatments: ["included_in_opening"],
        canDeductPostOpening: false,
        canRecordHistorical: true,
        directConfirmForPostOpening: false,
        directConfirmForHistorical: true,
        requiresPasswordForPostOpening: false,
        requiresPasswordForHistorical: true
      });

      expect(allowedPrincipalBackfillExternalChannel(["finance_accountant"])).toEqual({
        allowed: false,
        directConfirm: false,
        requiresPassword: false
      });

      expect(
        resolvePrincipalBackfillConfirmGovernance({
          openingTreatment: "post_opening_deduct",
          roles: ["finance_director"]
        })
      ).toEqual({ requiresPassword: true });

      expect(
        resolvePrincipalBackfillConfirmGovernance({
          openingTreatment: "included_in_opening",
          roles: ["finance_director"]
        })
      ).toEqual({ requiresPassword: false });

      expect(() =>
        resolvePrincipalBackfillConfirmGovernance({
          openingTreatment: "included_in_opening",
          roles: ["finance_staff"]
        })
      ).toThrow(ForbiddenException);

      // Reversal authority
      expect(() =>
        assertPrincipalBackfillReversalAuthority({
          paymentChannel: "public_cash",
          roles: ["comprehensive_director"],
          isCustodian: true
        })
      ).not.toThrow();
      expect(() =>
        assertPrincipalBackfillReversalAuthority({
          paymentChannel: "public_cash",
          roles: ["finance_director"],
          isCustodian: false
        })
      ).not.toThrow();
      expect(() =>
        assertPrincipalBackfillReversalAuthority({
          paymentChannel: "public_cash",
          roles: ["comprehensive_director"],
          isCustodian: false
        })
      ).toThrow(ForbiddenException);
      expect(() =>
        assertPrincipalBackfillReversalAuthority({
          paymentChannel: "company",
          roles: ["comprehensive_director"],
          isCustodian: true
        })
      ).toThrow(ForbiddenException);
      expect(() =>
        assertPrincipalBackfillReversalAuthority({
          paymentChannel: "external_channel",
          roles: ["finance_director"],
          isCustodian: false
        })
      ).not.toThrow();
    });
  });

  describe("evaluatePostOpeningPrincipalBackfillReversal", () => {
    const baseCurrent = {
      id: "reg-3",
      version: 3,
      balanceYuan: D("1000.0000"),
      sources: [
        {
          id: "batch-a-v3",
          lineNo: 1,
          amountYuan: D("500.0000"),
          sourceStatus: "known",
          sourceName: "来源A",
          projectStatus: "pending",
          projectId: null
        },
        {
          id: "batch-b-v3",
          lineNo: 2,
          amountYuan: D("500.0000"),
          sourceStatus: "known",
          sourceName: "来源B",
          projectStatus: "pending",
          projectId: null
        }
      ]
    };

    const baseAvailable = {
      balanceYuan: D("1000.0000"),
      sources: [
        { id: "batch-a-v3", amountYuan: D("500.0000") },
        { id: "batch-b-v3", amountYuan: D("500.0000") }
      ],
      pendingAllocations: [],
      heldTransferAllocations: []
    } as never;

    it("blocks reversal when originRegistrationVersion is null (fail-closed)", () => {
      const result = evaluatePostOpeningPrincipalBackfillReversal({
        currentConfirmed: baseCurrent,
        available: baseAvailable,
        pendingReview: false,
        lineageBatches: [],
        originRegistrationVersion: null,
        maxConfirmedCorrectionVersion: 3,
        allocations: [{ sourceBatchId: "batch-a-v1", amountYuan: "100.0000" }]
      });

      expect(result).toEqual({
        reversible: false,
        blockedReason: "该笔扣余额补录缺少原余额登记版本，暂不可冲销",
        restoreCreditsByBatchId: null
      });
    });

    it("blocks reversal when a subsequent confirmed correction exists", () => {
      const result = evaluatePostOpeningPrincipalBackfillReversal({
        currentConfirmed: baseCurrent,
        available: baseAvailable,
        pendingReview: false,
        lineageBatches: [],
        originRegistrationVersion: 2,
        maxConfirmedCorrectionVersion: 3,
        allocations: [{ sourceBatchId: "batch-a-v1", amountYuan: "100.0000" }]
      });

      expect(result).toEqual({
        reversible: false,
        blockedReason: POST_OPENING_CORRECTION_BLOCKED_MESSAGE,
        restoreCreditsByBatchId: null
      });
    });

    it("blocks reversal if any debited batch cannot map to a unique current descendant", () => {
      const result = evaluatePostOpeningPrincipalBackfillReversal({
        currentConfirmed: baseCurrent,
        available: baseAvailable,
        pendingReview: false,
        lineageBatches: [
          { id: "batch-a-v3", previousSourceBatchId: "batch-a-v1" },
          { id: "batch-b-v3", previousSourceBatchId: "batch-a-v1" } // split into two!
        ],
        originRegistrationVersion: 2,
        maxConfirmedCorrectionVersion: null,
        allocations: [{ sourceBatchId: "batch-a-v1", amountYuan: "100.0000" }]
      });

      expect(result.reversible).toBe(false);
      expect(result.blockedReason).toContain("无法自动精确回补");
    });

    it("resolves multi-batch lineage descendants accurately", () => {
      const result = evaluatePostOpeningPrincipalBackfillReversal({
        currentConfirmed: baseCurrent,
        available: baseAvailable,
        pendingReview: false,
        lineageBatches: [
          { id: "batch-a-v2", previousSourceBatchId: "batch-a-v1" },
          { id: "batch-a-v3", previousSourceBatchId: "batch-a-v2" },
          { id: "batch-b-v2", previousSourceBatchId: "batch-b-v1" },
          { id: "batch-b-v3", previousSourceBatchId: "batch-b-v2" }
        ],
        originRegistrationVersion: 2,
        maxConfirmedCorrectionVersion: 2,
        allocations: [
          { sourceBatchId: "batch-a-v1", amountYuan: "120.5000" },
          { sourceBatchId: "batch-b-v1", amountYuan: "79.5000" }
        ]
      });

      expect(result.reversible).toBe(true);
      expect(result.restoreCreditsByBatchId).toEqual(
        new Map([
          ["batch-a-v3", "120.5000"],
          ["batch-b-v3", "79.5000"]
        ])
      );
    });
  });
});
