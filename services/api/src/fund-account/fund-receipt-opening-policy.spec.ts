import {
  BadRequestException,
  ConflictException,
  ForbiddenException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { RoleKey } from "@jiangkong/shared-domain";
import {
  assertReceiptReversalAuthority,
  isActivePublicCashCustodian,
  resolvePublicCashCustodianFlag,
  resolveReceiptCreateGovernance,
  validateReceiptOpeningDatePolicy
} from "./fund-receipt-opening-policy";
import {
  evaluatePostOpeningReceiptReversal,
  findDescendantSourceBatchIds,
  POST_OPENING_CORRECTION_BLOCKED_MESSAGE
} from "./fund-source-batch-occupancy";
import { FundAccountAdvanceService } from "./fund-account-advance.service";
import { FundAccountService } from "./fund-account.service";
import { FundPrincipalReturnService } from "./fund-principal-return.service";

const D = (value: string) => new Prisma.Decimal(value);

describe("fund-receipt-opening-policy & fund-source-batch-occupancy (#688)", () => {
  describe("validateReceiptOpeningDatePolicy (three-state date guard)", () => {
    it("allows included_in_opening when receivedOn < or === anchorAsOfDate, including when balance is unknown", () => {
      expect(() =>
        validateReceiptOpeningDatePolicy({
          receivedOn: "2026-12-06",
          openingTreatment: "included_in_opening",
          anchorAsOfDate: "2026-12-07",
          currentBalanceKnown: false,
          receiptLabel: "项目现金回流"
        })
      ).not.toThrow();

      expect(() =>
        validateReceiptOpeningDatePolicy({
          receivedOn: "2026-12-07",
          openingTreatment: "included_in_opening",
          anchorAsOfDate: "2026-12-07",
          currentBalanceKnown: true,
          receiptLabel: "垫资/借款"
        })
      ).not.toThrow();
    });

    it("rejects included_in_opening when receivedOn > anchorAsOfDate", () => {
      expect(() =>
        validateReceiptOpeningDatePolicy({
          receivedOn: "2026-12-08",
          openingTreatment: "included_in_opening",
          anchorAsOfDate: "2026-12-07",
          currentBalanceKnown: true,
          receiptLabel: "项目现金回流"
        })
      ).toThrow(BadRequestException);
    });

    it("allows post_opening_add when receivedOn === or > anchorAsOfDate with known balance", () => {
      expect(() =>
        validateReceiptOpeningDatePolicy({
          receivedOn: "2026-12-07",
          openingTreatment: "post_opening_add",
          anchorAsOfDate: "2026-12-07",
          currentBalanceKnown: true,
          receiptLabel: "垫资/借款"
        })
      ).not.toThrow();

      expect(() =>
        validateReceiptOpeningDatePolicy({
          receivedOn: "2026-12-09",
          openingTreatment: "post_opening_add",
          anchorAsOfDate: "2026-12-07",
          currentBalanceKnown: true,
          receiptLabel: "项目现金回流"
        })
      ).not.toThrow();
    });

    it("rejects post_opening_add when receivedOn < anchorAsOfDate or when balance is unknown", () => {
      expect(() =>
        validateReceiptOpeningDatePolicy({
          receivedOn: "2026-12-06",
          openingTreatment: "post_opening_add",
          anchorAsOfDate: "2026-12-07",
          currentBalanceKnown: true,
          receiptLabel: "垫资/借款"
        })
      ).toThrow(BadRequestException);

      expect(() =>
        validateReceiptOpeningDatePolicy({
          receivedOn: "2026-12-08",
          openingTreatment: "post_opening_add",
          anchorAsOfDate: "2026-12-07",
          currentBalanceKnown: false,
          receiptLabel: "垫资/借款"
        })
      ).toThrow(ConflictException);
    });

    it("locks returned -> resubmit to included_in_opening and receivedOn <= latest anchorAsOfDate", () => {
      expect(() =>
        validateReceiptOpeningDatePolicy({
          receivedOn: "2026-12-07",
          openingTreatment: "post_opening_add",
          anchorAsOfDate: "2026-12-07",
          currentBalanceKnown: true,
          isResubmit: true,
          receiptLabel: "垫资/借款"
        })
      ).toThrow(BadRequestException);

      expect(() =>
        validateReceiptOpeningDatePolicy({
          receivedOn: "2026-12-08",
          openingTreatment: "included_in_opening",
          anchorAsOfDate: "2026-12-07",
          currentBalanceKnown: true,
          isResubmit: true,
          receiptLabel: "项目现金回流"
        })
      ).toThrow(BadRequestException);

      expect(() =>
        validateReceiptOpeningDatePolicy({
          receivedOn: "2026-12-06",
          openingTreatment: "included_in_opening",
          anchorAsOfDate: "2026-12-07",
          currentBalanceKnown: false,
          isResubmit: true,
          receiptLabel: "项目现金回流"
        })
      ).not.toThrow();
    });
  });

  describe("dual-track create & reversal governance matrix", () => {
    it("identifies active public_cash custodian strictly when custody row exists", () => {
      expect(isActivePublicCashCustodian(["comprehensive_director"], "u-keeper", "u-keeper")).toBe(true);
      expect(isActivePublicCashCustodian(["comprehensive_director"], "u-keeper", "u-other")).toBe(false);
      expect(isActivePublicCashCustodian(["comprehensive_director"], null, "u-keeper")).toBe(false);
      expect(isActivePublicCashCustodian(["finance_director"], "u-keeper", "u-keeper")).toBe(false);

      expect(resolvePublicCashCustodianFlag(["comprehensive_director"], null, "u-keeper", true)).toBe(true);
      expect(resolvePublicCashCustodianFlag(["comprehensive_director"], "u-other", "u-keeper", true)).toBe(false);
    });

    it("enforces public_cash dual-track permissions including dual-hat non-custodian", () => {
      // Active custodian: post_opening_add (no pwd) & included_in_opening (direct confirm + pwd)
      expect(
        resolveReceiptCreateGovernance({
          accountKind: "public_cash",
          openingTreatment: "post_opening_add",
          roles: ["comprehensive_director"],
          isCustodian: true,
          receiptLabel: "垫资/借款"
        })
      ).toEqual({ directConfirm: true, requiresPassword: false, actorTrack: "custodian" });

      expect(
        resolveReceiptCreateGovernance({
          accountKind: "public_cash",
          openingTreatment: "included_in_opening",
          roles: ["comprehensive_director"],
          isCustodian: true,
          receiptLabel: "垫资/借款"
        })
      ).toEqual({ directConfirm: true, requiresPassword: true, actorTrack: "custodian" });

      // Non-custodian comprehensive_director: denied both
      expect(() =>
        resolveReceiptCreateGovernance({
          accountKind: "public_cash",
          openingTreatment: "post_opening_add",
          roles: ["comprehensive_director"],
          isCustodian: false,
          receiptLabel: "垫资/借款"
        })
      ).toThrow(ForbiddenException);
      expect(() =>
        resolveReceiptCreateGovernance({
          accountKind: "public_cash",
          openingTreatment: "included_in_opening",
          roles: ["comprehensive_director"],
          isCustodian: false,
          receiptLabel: "垫资/借款"
        })
      ).toThrow(ForbiddenException);

      // Dual-hat non-custodian (comprehensive_director + finance_director):
      // denied post_opening_add on public_cash, ALLOWED included_in_opening via finance_director track!
      expect(() =>
        resolveReceiptCreateGovernance({
          accountKind: "public_cash",
          openingTreatment: "post_opening_add",
          roles: ["comprehensive_director", "finance_director"],
          isCustodian: false,
          receiptLabel: "项目现金回流"
        })
      ).toThrow(ForbiddenException);
      expect(
        resolveReceiptCreateGovernance({
          accountKind: "public_cash",
          openingTreatment: "included_in_opening",
          roles: ["comprehensive_director", "finance_director"],
          isCustodian: false,
          receiptLabel: "项目现金回流"
        })
      ).toEqual({ directConfirm: true, requiresPassword: true, actorTrack: "finance_director" });

      // finance_staff on public_cash: denied post_opening_add, allowed included_in_opening -> pending_review
      expect(() =>
        resolveReceiptCreateGovernance({
          accountKind: "public_cash",
          openingTreatment: "post_opening_add",
          roles: ["finance_staff"],
          isCustodian: false,
          receiptLabel: "项目现金回流"
        })
      ).toThrow(ForbiddenException);
      expect(
        resolveReceiptCreateGovernance({
          accountKind: "public_cash",
          openingTreatment: "included_in_opening",
          roles: ["finance_staff"],
          isCustodian: false,
          receiptLabel: "项目现金回流"
        })
      ).toEqual({ directConfirm: false, requiresPassword: false, actorTrack: "finance_staff" });
    });

    it("enforces company account permissions and reversal authority across public_cash and company", () => {
      expect(
        resolveReceiptCreateGovernance({
          accountKind: "company",
          openingTreatment: "post_opening_add",
          roles: ["finance_staff"],
          isCustodian: false,
          receiptLabel: "垫资/借款"
        })
      ).toEqual({ directConfirm: true, requiresPassword: false, actorTrack: "finance_staff" });

      expect(
        resolveReceiptCreateGovernance({
          accountKind: "company",
          openingTreatment: "included_in_opening",
          roles: ["finance_staff"],
          isCustodian: false,
          receiptLabel: "垫资/借款"
        })
      ).toEqual({ directConfirm: false, requiresPassword: false, actorTrack: "finance_staff" });

      expect(
        resolveReceiptCreateGovernance({
          accountKind: "company",
          openingTreatment: "included_in_opening",
          roles: ["finance_director"],
          isCustodian: false,
          receiptLabel: "垫资/借款"
        })
      ).toEqual({ directConfirm: true, requiresPassword: true, actorTrack: "finance_director" });

      // Reversal authority
      expect(() =>
        assertReceiptReversalAuthority({
          accountKind: "public_cash",
          roles: ["comprehensive_director"],
          isCustodian: true,
          receiptLabel: "项目现金回流"
        })
      ).not.toThrow();
      expect(() =>
        assertReceiptReversalAuthority({
          accountKind: "public_cash",
          roles: ["finance_director"],
          isCustodian: false,
          receiptLabel: "项目现金回流"
        })
      ).not.toThrow();
      expect(() =>
        assertReceiptReversalAuthority({
          accountKind: "public_cash",
          roles: ["finance_staff"],
          isCustodian: false,
          receiptLabel: "项目现金回流"
        })
      ).toThrow(ForbiddenException);
      expect(() =>
        assertReceiptReversalAuthority({
          accountKind: "public_cash",
          roles: ["comprehensive_director"],
          isCustodian: false,
          receiptLabel: "项目现金回流"
        })
      ).toThrow(ForbiddenException);
      expect(() =>
        assertReceiptReversalAuthority({
          accountKind: "company",
          roles: ["finance_staff"],
          isCustodian: false,
          receiptLabel: "垫资/借款"
        })
      ).toThrow(ForbiddenException);
      expect(() =>
        assertReceiptReversalAuthority({
          accountKind: "company",
          roles: ["finance_director"],
          isCustodian: false,
          receiptLabel: "垫资/借款"
        })
      ).not.toThrow();
    });
  });

  describe("evaluatePostOpeningReceiptReversal (cross-correction & 3-part occupancy)", () => {
    const baseSources = [
      {
        id: "batch-v2",
        lineNo: 1,
        amountYuan: D("500.0000"),
        sourceStatus: "known",
        sourceName: "来源A",
        projectStatus: "project",
        projectId: "proj-1"
      }
    ];
    const baseCurrent = {
      id: "reg-v2",
      version: 2,
      balanceYuan: D("500.0000"),
      sources: baseSources
    };
    const baseAvailable = {
      balanceYuan: D("500.0000"),
      sources: [{ id: "batch-v2", amountYuan: D("500.0000") }],
      pendingAllocations: [],
      heldTransferAllocations: []
    } as never;

    it("blocks post_opening_add reversal when a subsequent confirmed correction exists", () => {
      const result = evaluatePostOpeningReceiptReversal({
        currentConfirmed: baseCurrent,
        available: baseAvailable,
        pendingReview: false,
        lineageBatches: [
          { id: "batch-v1", previousSourceBatchId: null },
          { id: "batch-v2", previousSourceBatchId: "batch-v1" }
        ],
        originRegistrationVersion: 2,
        maxConfirmedCorrectionVersion: 3,
        sourceBatchId: "batch-v1",
        expectedDebitYuan: D("500.0000"),
        receiptLabel: "项目现金回流"
      });
      expect(result).toEqual({
        reversible: false,
        blockedReason: POST_OPENING_CORRECTION_BLOCKED_MESSAGE,
        targetBatchId: null
      });
    });

    it("blocks reversal when batch is partially consumed or ambiguously held", () => {
      const consumed = evaluatePostOpeningReceiptReversal({
        currentConfirmed: baseCurrent,
        available: {
          balanceYuan: D("300.0000"),
          sources: [{ id: "batch-v2", amountYuan: D("300.0000") }],
          pendingAllocations: [],
          heldTransferAllocations: []
        } as never,
        pendingReview: false,
        lineageBatches: [
          { id: "batch-v1", previousSourceBatchId: null },
          { id: "batch-v2", previousSourceBatchId: "batch-v1" }
        ],
        originRegistrationVersion: 2,
        maxConfirmedCorrectionVersion: null,
        sourceBatchId: "batch-v1",
        expectedDebitYuan: D("500.0000"),
        receiptLabel: "垫资/借款"
      });
      expect(consumed.reversible).toBe(false);

      const clean = evaluatePostOpeningReceiptReversal({
        currentConfirmed: baseCurrent,
        available: baseAvailable,
        pendingReview: false,
        lineageBatches: [
          { id: "batch-v1", previousSourceBatchId: null },
          { id: "batch-v2", previousSourceBatchId: "batch-v1" }
        ],
        originRegistrationVersion: 2,
        maxConfirmedCorrectionVersion: 1,
        sourceBatchId: "batch-v1",
        expectedDebitYuan: D("500.0000"),
        receiptLabel: "垫资/借款"
      });
      expect(clean).toEqual({
        reversible: true,
        blockedReason: null,
        targetBatchId: "batch-v2"
      });
      expect(
        findDescendantSourceBatchIds(
          "batch-v1",
          ["batch-v2", "batch-other"],
          [{ id: "batch-v2", previousSourceBatchId: "batch-v1" }]
        )
      ).toEqual(["batch-v2"]);
    });
  });

  describe("FundAccountService canRegisterAdvance non-custodian leak fix", () => {
    function buildService(actorRoles: RoleKey[], currentCustodianId: string | null) {
      const tx = {
        userPosition: {
          findMany: jest.fn().mockResolvedValue(actorRoles.map((_, i) => ({ positionId: `p-${i}` })))
        },
        position: {
          findMany: jest.fn().mockResolvedValue(actorRoles.map((key, i) => ({ id: `p-${i}`, key })))
        },
        companyEntity: { findMany: jest.fn().mockResolvedValue([]) },
        registeredFundAccount: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "acc-public",
              scopeKey: "public_cash",
              kind: "public_cash",
              companyEntityId: null,
              company: null,
              publicCashCustody: currentCustodianId ? { currentCustodianId } : null,
              registrations: [
                {
                  id: "reg-1",
                  version: 1,
                  kind: "opening",
                  status: "confirmed",
                  balanceYuan: D("1000.0000"),
                  asOfDate: "2026-12-07",
                  coveredExecutionIds: [],
                  evidenceReference: "盘点",
                  reconciliationNote: "核对",
                  reason: "期初",
                  createdByUserId: "u-keeper",
                  confirmedByUserId: "u-keeper",
                  confirmedAt: new Date("2026-12-07T00:00:00Z"),
                  createdAt: new Date("2026-12-07T00:00:00Z"),
                  sources: []
                }
              ]
            }
          ])
        },
        project: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
        fundAccountBalanceRegistration: { findMany: jest.fn().mockResolvedValue([{ id: "reg-1" }]) },
        fundAccountSourceBatch: { findMany: jest.fn().mockResolvedValue([]) },
        registeredFundTransfer: { findMany: jest.fn().mockResolvedValue([]) },
        registeredFundTransferLine: { findMany: jest.fn().mockResolvedValue([]) },
        registeredFundPaymentAllocation: { findMany: jest.fn().mockResolvedValue([]) },
        registeredPaymentFunding: { findMany: jest.fn().mockResolvedValue([]) },
        registeredFundAdvanceReceipt: { findMany: jest.fn().mockResolvedValue([]) },
        registeredFundCompanyOwnedReceipt: { findMany: jest.fn().mockResolvedValue([]) },
        registeredOperationalPayment: { findMany: jest.fn().mockResolvedValue([]) },
        projectCashReturnRegistration: { findMany: jest.fn().mockResolvedValue([]) },
        registeredPrincipalReturnPayment: { findMany: jest.fn().mockResolvedValue([]) },
        approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
        user: {
          findUnique: jest.fn().mockResolvedValue({ isActive: true }),
          findMany: jest.fn().mockResolvedValue([{ id: "u-keeper", name: "保管人" }]),
          findFirst: jest.fn().mockResolvedValue(null)
        }
      };
      const prisma = {
        $transaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(tx))
      };
      return new FundAccountService(
        prisma as never,
        {} as never,
        {} as never,
        undefined
      );
    }

    it("denies canRegisterAdvance to non-custodian comprehensive_director and allows dual-hat historical only", async () => {
      const nonCustodianSvc = buildService(["comprehensive_director"], "u-real-keeper");
      const nonCustodianRes = await nonCustodianSvc.list("u-other-dir");
      const pubNonCustodian = nonCustodianRes.accounts.find(a => a.scopeKey === "public_cash")!;
      expect(pubNonCustodian.isPublicCashCustodian).toBe(false);
      expect(pubNonCustodian.canRegisterPostOpeningAdvance).toBe(false);
      expect(pubNonCustodian.canRegisterHistoricalAdvance).toBe(false);
      expect(pubNonCustodian.canRegisterAdvance).toBe(false);

      const keeperSvc = buildService(["comprehensive_director"], "u-real-keeper");
      const keeperRes = await keeperSvc.list("u-real-keeper");
      const pubKeeper = keeperRes.accounts.find(a => a.scopeKey === "public_cash")!;
      expect(pubKeeper.isPublicCashCustodian).toBe(true);
      expect(pubKeeper.canRegisterPostOpeningAdvance).toBe(true);
      expect(pubKeeper.canRegisterHistoricalAdvance).toBe(true);
      expect(pubKeeper.canRegisterAdvance).toBe(true);

      const dualHatSvc = buildService(["comprehensive_director", "finance_director"], "u-real-keeper");
      const dualHatRes = await dualHatSvc.list("u-dual-hat");
      const pubDualHat = dualHatRes.accounts.find(a => a.scopeKey === "public_cash")!;
      expect(pubDualHat.isPublicCashCustodian).toBe(false);
      expect(pubDualHat.canRegisterPostOpeningAdvance).toBe(false);
      expect(pubDualHat.canRegisterHistoricalAdvance).toBe(true);
      expect(pubDualHat.canRegisterAdvance).toBe(true);
    });
  });

  describe("FundPrincipalReturnService read-only finance_accountant & historicalRepaidYuan cap", () => {
    it("allows finance_accountant read-only listing with all write flags false and deducts historicalRepaidYuan", async () => {
      const tx = {
        user: {
          findUnique: jest.fn().mockResolvedValue({ isActive: true })
        },
        userPosition: {
          findMany: jest.fn(async (args?: { where?: { projectId?: unknown } }) => {
            if (args?.where && args.where.projectId === null) {
              return [{ positionId: "p-acc" }];
            }
            return [];
          })
        },
        position: {
          findMany: jest.fn(async (args?: { where?: { key?: string } }) => {
            if (args?.where?.key === "project_manager") return [{ id: "p-pm" }];
            return [{ id: "p-acc", key: "finance_accountant" }];
          })
        },
        registeredFundAdvanceReceipt: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "adv-partial",
              code: "DZJK-20261201-001",
              openingTreatment: "included_in_opening",
              contributorKind: "person",
              contributorId: "bp-1",
              contributorNameSnapshot: "张三",
              projectId: "proj-1",
              amountYuan: D("1000.0000"),
              historicalRepaymentStatus: "partial",
              historicalRepaidYuan: D("400.0000"),
              receivedOn: "2026-12-01",
              evidenceReference: "历史垫资",
              companyOwned: null
            }
          ])
        },
        registeredPaymentProjectAdvance: { findMany: jest.fn().mockResolvedValue([]) },
        interEntityRelationshipEntry: { findMany: jest.fn().mockResolvedValue([]) },
        registeredPrincipalReturnApplication: { findMany: jest.fn().mockResolvedValue([]) },
        project: { findMany: jest.fn().mockResolvedValue([{ id: "proj-1", name: "一标段" }]) },
        approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
        fundAccountSourceBatch: { findMany: jest.fn().mockResolvedValue([]) },
        registeredFundAccount: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const prisma = {
        $transaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(tx))
      };
      const service = new FundPrincipalReturnService(
        prisma as never,
        {} as never,
        {} as never,
        undefined
      );

      const res = await service.list("u-accountant");
      expect(res.payableScopeKeys).toEqual([]);
      expect(res.items).toHaveLength(1);
      expect(res.items[0]).toMatchObject({
        sourceKind: "advance_receipt",
        sourceId: "adv-partial",
        principalYuan: "600.0000",
        originalAmountYuan: "1000.0000",
        historicalRepaidYuan: "400.0000",
        availableYuan: "600.0000",
        canApply: false
      });
      // Confirm query excluded full / non-confirmed / reversed
      expect(tx.registeredFundAdvanceReceipt.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: "confirmed",
            reversedAt: null,
            historicalRepaymentStatus: { not: "full" },
            companyOwned: null
          })
        })
      );
    });
  });

  describe("FundAccountAdvanceService filter, resubmit role guard, and company_owned date guard", () => {
    it("preserves explicit status filter when includeReversed=false and returns empty set for status=reversed&includeReversed=false", async () => {
      const findMany = jest.fn().mockResolvedValue([]);
      const tx = {
        user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
        userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "p-acc" }]) },
        position: { findMany: jest.fn().mockResolvedValue([{ id: "p-acc", key: "finance_accountant" }]) },
        registeredFundAdvanceReceipt: { findMany },
        registeredFundAccount: { findMany: jest.fn().mockResolvedValue([]) },
        registeredPrincipalReturnSource: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const prisma = {
        $transaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(tx))
      };
      const service = new FundAccountAdvanceService(prisma as never, {} as never, {} as never);

      await service.list("u-acc", { status: "pending_review", includeReversed: "false" });
      expect(findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ status: "pending_review" })
        })
      );

      await service.list("u-acc", { status: "reversed", includeReversed: "false" });
      expect(findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ status: { in: [] } })
        })
      );

      await service.list("u-acc", { includeReversed: "false" });
      expect(findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ status: { not: "reversed" } })
        })
      );
    });

    it("enforces target account.kind dual-track permissions in resubmit (blocks comprehensive_director on company and non-custodian on public_cash)", async () => {
      const makeResubmitTx = (targetAccount: {
        id: string;
        kind: "company" | "public_cash";
        company?: { isActive: boolean; name: string } | null;
        publicCashCustody?: { currentCustodianId: string } | null;
      }) => ({
        user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
        userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "p-comp" }]) },
        position: { findMany: jest.fn().mockResolvedValue([{ id: "p-comp", key: "comprehensive_director" }]) },
        registeredFundAdvanceReceipt: {
          findUnique: jest.fn().mockResolvedValue({
            id: "adv-ret-1",
            status: "returned",
            createdByUserId: "u-former-staff",
            revision: 1,
            companyOwned: null
          })
        },
        registeredFundAccount: {
          findUnique: jest.fn().mockResolvedValue(targetAccount)
        }
      });

      const companyTx = makeResubmitTx({
        id: "acc-co-1",
        kind: "company",
        company: { isActive: true, name: "甲公司" },
        publicCashCustody: null
      });
      const companyService = new FundAccountAdvanceService(
        { $transaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(companyTx)) } as never,
        {} as never,
        {} as never
      );
      await expect(
        companyService.resubmit("u-former-staff", "adv-ret-1", {
          expectedRevision: 1,
          scopeKey: "company:co-1",
          openingTreatment: "included_in_opening",
          contributorKind: "person",
          contributorName: "张三",
          amountYuan: "500",
          receivedOn: "2026-12-05",
          evidenceReference: "退回重提"
        })
      ).rejects.toThrow(ForbiddenException);

      const publicCashTx = makeResubmitTx({
        id: "acc-pub",
        kind: "public_cash",
        company: null,
        publicCashCustody: { currentCustodianId: "u-other-keeper" }
      });
      const publicCashService = new FundAccountAdvanceService(
        { $transaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(publicCashTx)) } as never,
        {} as never,
        {} as never
      );
      await expect(
        publicCashService.resubmit("u-former-staff", "adv-ret-1", {
          expectedRevision: 1,
          scopeKey: "public_cash",
          openingTreatment: "included_in_opening",
          contributorKind: "person",
          contributorName: "张三",
          amountYuan: "500",
          receivedOn: "2026-12-05",
          evidenceReference: "退回重提"
        })
      ).rejects.toThrow(ForbiddenException);
    });

    it("rejects company_owned advance receipt at Service layer with Chinese ConflictException when bank inflow predates account asOfDate", async () => {
      const tx = {
        user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
        userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "p-fd" }]) },
        position: { findMany: jest.fn().mockResolvedValue([{ id: "p-fd", key: "finance_director" }]) },
        registeredFundAccount: {
          findUnique: jest.fn().mockResolvedValue({
            id: "acc-co-1",
            scopeKey: "company:co-1",
            kind: "company",
            companyEntityId: "co-1",
            company: { isActive: true },
            publicCashCustody: null
          }),
          update: jest.fn()
        },
        registeredFundAdvanceReceipt: {
          findUnique: jest.fn().mockResolvedValue(null)
        },
        fundAccountBalanceRegistration: {
          findFirst: jest.fn().mockResolvedValue({
            id: "reg-co-1",
            version: 1,
            status: "confirmed",
            asOfDate: "2026-12-07",
            balanceYuan: D("10000.0000"),
            sources: []
          })
        },
        $queryRaw: jest.fn().mockResolvedValue([
          {
            id: "bank-inflow-early",
            occurredAt: new Date("2026-12-05T04:00:00.000Z"),
            amountCents: 500000n
          }
        ])
      };
      const prisma = {
        $transaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(tx))
      };
      const service = new FundAccountAdvanceService(prisma as never, {} as never, {} as never);

      await expect(
        service.registerCompanyOwned("u-fd", {
          scopeKey: "company:co-1",
          expectedRegistrationId: "reg-co-1",
          idempotencyKey: "key-co-early",
          observationReference: "contract-bank:bank-inflow-early",
          ownershipEvidence: "银行回单早于接管日"
        })
      ).rejects.toThrow(/公司自有本金银行入账日期.*早于该账户最近余额核对日期/u);
      expect(tx.registeredFundAccount.update).not.toHaveBeenCalled();
    });
  });
});
