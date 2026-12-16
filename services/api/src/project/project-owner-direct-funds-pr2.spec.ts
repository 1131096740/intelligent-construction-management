import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { ProjectController } from "./project.controller";
import { ProjectService } from "./project.service";
import { ProjectConstructionPaymentCorrectionService } from "./project-construction-payment-correction.service";
import { ProjectOwnerContractService } from "./project-owner-contract.service";
import {
  ProjectUpstreamFundFactOperatingSourceAdapter,
  ProjectUpstreamSettlementOperatingSourceAdapter
} from "./project-operating-source.adapter";
import {
  readOwnerSettlementCumulative,
  readProjectOwnerBalance
} from "./project-owner-balance";
import {
  getOwnerSettlementPaymentOverview,
  recordProjectOwnerPayment,
  summarizeOwnerControlFromOperatingImpacts
} from "./project-owner-settlement-payment";
import {
  getOperatingFundsOverview,
  listUpstreamFundFacts
} from "./project-operating-read";
import { getProjectFinancingQuotaWorkbench } from "./project-financing-quota-read";
import {
  CROSS_CORRECTION_CONFIRMATION_REQUIRED_CODE,
  FUND_ACCOUNT_OPENING_REQUIRED_CODE
} from "./project-upward-remittance-fund";
import { SELF_OPERATED_NO_EXTERNAL_AFFILIATE_MESSAGE } from "./project-affiliate-subject";
import { ProjectUpstreamFundBusinessEntryService } from "./project-upstream-fund-business-entry.service";
import { ProjectUpstreamFundFactCursorCodec } from "./project-upstream-fund-fact-cursor";

jest.mock("../approval/approval-signature-snapshot", () => ({
  snapshotApprovalSignature: jest.fn(async () => ({
    versionId: "sig-ver-1",
    fileId: "sig-file-1",
    sha256: "s".repeat(64),
    actorName: "财务主管"
  }))
}));

jest.mock("../operating-projection/projection-snapshot-cache", () => ({
  bumpProjectLedgerWatermarks: jest.fn(async () => undefined)
}));

const SHA = "a".repeat(64);
const UUID_1 = "11111111-1111-4111-8111-111111111111";
const UUID_2 = "22222222-2222-4222-8222-222222222222";
const UUID_3 = "33333333-3333-4333-8333-333333333333";

function roleTables(
  roleKeys: Array<"finance_staff" | "finance_director" | "finance_accountant" | "comprehensive_director" | "contract_director" | "contract_staff">
) {
  const positions = roleKeys.map((key, idx) => ({ id: `pos-${idx}`, key }));
  return {
    userPosition: {
      findMany: jest.fn(async ({ where }: { where: { projectId: string | null } }) =>
        where.projectId === null
          ? positions.map((p) => ({ userId: "actor-1", positionId: p.id, projectId: null }))
          : []
      )
    },
    projectMember: { findMany: jest.fn().mockResolvedValue([]) },
    position: { findMany: jest.fn().mockResolvedValue(positions) }
  };
}

function makeFundingAccountMocks(options: {
  companyEntityId?: string;
  accountId?: string;
  asOfDate?: string;
  balanceYuan?: string | null;
  pendingReview?: boolean;
  hasOpening?: boolean;
  existingSources?: Array<{
    id: string;
    lineNo: number;
    amountYuan: Prisma.Decimal;
    sourceStatus: string;
    sourceName: string | null;
    projectStatus: string;
    projectId: string | null;
  }>;
  maxCorrectionVersion?: number | null;
  originRegVersion?: number;
} = {}) {
  const companyEntityId = options.companyEntityId ?? "company-gc-1";
  const accountId = options.accountId ?? "acc-gc-1";
  const asOfDate = options.asOfDate ?? "2026-08-10";
  const currentRegId = "reg-current-1";
  const existingSources = options.existingSources ?? [
    {
      id: "batch-existing-1",
      lineNo: 1,
      amountYuan: new Prisma.Decimal("50000.0000"),
      sourceStatus: "known",
      sourceName: "期初自有资金",
      projectStatus: "project",
      projectId: "project-1"
    }
  ];

  const createdRegistrations: Array<Record<string, unknown>> = [];
  const createdBatches: Array<Record<string, unknown>> = [];

  const delegates = {
    registeredFundAccount: {
      findMany: jest.fn().mockResolvedValue(
        options.hasOpening === false
          ? []
          : [{ id: accountId, scopeKey: `company:${companyEntityId}`, companyEntityId }]
      ),
      update: jest.fn().mockResolvedValue({ id: accountId, writeRevision: 2 })
    },
    fundAccountBalanceRegistration: {
      findFirst: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
        if (where.status === "pending_review") {
          return options.pendingReview ? { id: "reg-pending" } : null;
        }
        if (where.kind === "correction") {
          return options.maxCorrectionVersion
            ? { version: options.maxCorrectionVersion }
            : null;
        }
        if (options.hasOpening === false) return null;
        return {
          id: currentRegId,
          accountId,
          version: 3,
          kind: "opening",
          status: "confirmed",
          balanceYuan:
            options.balanceYuan === null
              ? null
              : new Prisma.Decimal(options.balanceYuan ?? "50000.0000"),
          coveredExecutionIds: [],
          asOfDate,
          sources: existingSources
        };
      }),
      findUnique: jest.fn().mockResolvedValue({
        version: options.originRegVersion ?? 2
      }),
      findMany: jest.fn().mockResolvedValue([{ id: currentRegId }]),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        createdRegistrations.push(data);
        return data;
      })
    },
    fundAccountSourceBatch: {
      findMany: jest.fn().mockResolvedValue(
        existingSources.map((s) => ({
          id: s.id,
          previousSourceBatchId: null,
          amountYuan: s.amountYuan
        }))
      ),
      createMany: jest.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => {
        createdBatches.push(...data);
        return { count: data.length };
      }),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `batch-new-${createdBatches.length + 1}`, ...data };
        createdBatches.push(row);
        return row;
      })
    },
    registeredFundTransferLine: { findMany: jest.fn().mockResolvedValue([]) },
    registeredFundPaymentAllocation: { findMany: jest.fn().mockResolvedValue([]) }
  };

  return { delegates, createdRegistrations, createdBatches };
}

describe("PR 2: self-operated owner direct funds, owner contract, owner balance, and read models", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("1. owner_payment_to_company receipt, 3-state policy, advance payment & firewalls", () => {
    function buildProjectServiceHarness(options: {
      roles?: Array<"finance_staff" | "finance_director" | "finance_accountant" | "comprehensive_director">;
      contractingMode?: "self_operated" | "external_construction_enterprise";
      asOfDate?: string;
      balanceYuan?: string | null;
      hasOpening?: boolean;
      existingTargetFact?: Record<string, unknown> | null;
      maxCorrectionVersion?: number | null;
      originRegVersion?: number;
      existingSources?: Array<{
        id: string;
        lineNo: number;
        amountYuan: Prisma.Decimal;
        sourceStatus: string;
        sourceName: string | null;
        projectStatus: string;
        projectId: string | null;
      }>;
    } = {}) {
      const accountMocks = makeFundingAccountMocks({
        asOfDate: options.asOfDate,
        balanceYuan: options.balanceYuan,
        hasOpening: options.hasOpening,
        maxCorrectionVersion: options.maxCorrectionVersion,
        originRegVersion: options.originRegVersion,
        existingSources: options.existingSources
      });
      const createdFacts: Array<Record<string, unknown>> = [];
      const tx = {
        ...roleTables(options.roles ?? ["finance_staff"]),
        ...accountMocks.delegates,
        $queryRaw: jest.fn().mockResolvedValue([{ id: "acc-gc-1", writeRevision: 1 }]),
        $executeRaw: jest.fn().mockResolvedValue(0),
        project: {
          findFirst: jest.fn().mockResolvedValue({
            id: "project-1",
            contractingMode: options.contractingMode ?? "self_operated",
            generalContractorCompanyEntityId:
              (options.contractingMode ?? "self_operated") === "self_operated"
                ? "company-gc-1"
                : null
          })
        },
        projectAffiliateAssignment: {
          findFirst: jest.fn().mockResolvedValue({
            id: "anchor-1",
            businessPartyVersionId: "company-gc-ver-1",
            affiliateNameSnapshot: "我方总包公司",
            affiliateCreditCodeSnapshot: "91530000GC0001"
          })
        },
        projectParticipatingCompany: {
          findFirst: jest.fn().mockResolvedValue({ companyEntityId: "company-gc-1" })
        },
        projectUpstreamFundFact: {
          findUnique: jest.fn().mockResolvedValue(null),
          findFirst: jest.fn().mockResolvedValue(options.existingTargetFact ?? null),
          findMany: jest.fn().mockResolvedValue([]),
          create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
            const row = {
              id: `fact-${createdFacts.length + 1}`,
              createdAt: new Date("2026-08-20T01:00:00.000Z"),
              ...data
            };
            createdFacts.push(row);
            return row;
          })
        },
        businessEntrySubmissionSnapshot: {
          create: jest.fn().mockResolvedValue({ id: "entry-snap-1" })
        }
      };

      const prisma = {
        $transaction: jest.fn(async (fn: (client: unknown) => unknown) => fn(tx)),
        ...roleTables(options.roles ?? ["finance_staff"]),
        projectUpstreamFundFact: tx.projectUpstreamFundFact
      };
      const audit = { record: jest.fn().mockResolvedValue(undefined) };
      const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
      const funding = {
        lockFundingContext: jest.fn().mockResolvedValue(undefined),
        assertPersistedProjectFundingLedgerCoverage: jest.fn().mockResolvedValue(undefined)
      };
      const operatingSources = {
        appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue({ id: "op-1" })
      };
      const entryService = new ProjectUpstreamFundBusinessEntryService(audit as never);

      const service = new ProjectService(
        prisma as never,
        audit as never,
        auth as never,
        funding as never,
        operatingSources as never,
        undefined,
        entryService
      );

      return {
        service,
        tx,
        audit,
        auth,
        funding,
        operatingSources,
        createdFacts,
        ...accountMocks
      };
    }

    it("records pre-settlement advance owner_payment_to_company with post_opening_add, auto-filled GC company, owner_direct_receipt kind, and owner source batch", async () => {
      const h = buildProjectServiceHarness({
        roles: ["finance_staff"],
        asOfDate: "2026-08-10",
        balanceYuan: "50000.0000"
      });

      const result = await h.service.recordUpstreamFundFact("project-1", "actor-1", {
        factType: "owner_payment_to_company",
        basisType: "written",
        occurredAt: "2026-08-15T00:00:00.000Z",
        amountCents: "30000000", // 300,000 yuan advance before any settlement
        counterpartyName: "某市水务局",
        evidenceReference: "工行回单 20260815-001（预付款）",
        confirmationPassword: "correct-pass",
        idempotencyKey: UUID_1
      });

      expect(result.factType).toBe("owner_payment_to_company");
      expect(result.factTypeLabel).toBe("业主向我方总包公司直接付款");
      expect(result.companyEntityId).toBe("company-gc-1");
      expect(result.cashEffectCents).toBe("30000000");
      expect(result.fundOpeningTreatment).toBe("post_opening_add");

      expect(h.createdRegistrations).toHaveLength(1);
      expect(h.createdRegistrations[0]).toMatchObject({
        kind: "owner_direct_receipt",
        status: "confirmed"
      });
      expect(String(h.createdRegistrations[0]?.balanceYuan)).toBe("350000");
      const newOwnerBatch = h.createdBatches.find((b) => b.previousSourceBatchId === null);
      expect(newOwnerBatch).toMatchObject({
        sourceStatus: "known",
        sourceName: "业主工程款 · 某市水务局",
        projectStatus: "project",
        projectId: "project-1"
      });
      expect(String(newOwnerBatch?.amountYuan)).toBe("300000");
      expect(h.createdFacts[0]).toMatchObject({
        factType: "owner_payment_to_company",
        companyEntityId: "company-gc-1",
        status: "confirmed"
      });
      expect(h.createdFacts[0]?.affiliateCompanyContractId ?? null).toBeNull();
      expect(h.createdFacts[0]?.affiliateSettlementFactId ?? null).toBeNull();
      expect(h.createdFacts[0]?.invoiceRecordId ?? null).toBeNull();
      expect(h.operatingSources.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenCalledTimes(1);
    });

    it("enforces 3-state policy: finance_director can record included_in_opening without changing balance, while finance_staff and finance_accountant are blocked", async () => {
      const directorHarness = buildProjectServiceHarness({
        roles: ["finance_director"],
        asOfDate: "2026-08-10",
        balanceYuan: null // unknown balance still allows historical included_in_opening
      });

      const res = await directorHarness.service.recordUpstreamFundFact("project-1", "actor-1", {
        factType: "owner_payment_to_company",
        basisType: "written",
        occurredAt: "2026-08-05T00:00:00.000Z",
        amountCents: "10000000",
        counterpartyName: "某市水务局",
        evidenceReference: "历史回单 20260805",
        confirmationPassword: "correct-pass",
        idempotencyKey: UUID_1
      });
      expect(res.fundOpeningTreatment).toBe("included_in_opening");
      expect(res.fundRegistrationId).toBeNull();
      expect(directorHarness.createdRegistrations).toHaveLength(0);

      // finance_staff cannot record pre-asOfDate included_in_opening
      const staffHarness = buildProjectServiceHarness({
        roles: ["finance_staff"],
        asOfDate: "2026-08-10"
      });
      await expect(
        staffHarness.service.recordUpstreamFundFact("project-1", "actor-1", {
          factType: "owner_payment_to_company",
          basisType: "written",
          occurredAt: "2026-08-05T00:00:00.000Z",
          amountCents: "10000000",
          counterpartyName: "某市水务局",
          evidenceReference: "历史回单",
          confirmationPassword: "correct-pass",
          idempotencyKey: UUID_2
        })
      ).rejects.toThrow(ForbiddenException);

      // finance_accountant is strictly read-only
      const accountantHarness = buildProjectServiceHarness({
        roles: ["finance_accountant"],
        asOfDate: "2026-08-10"
      });
      await expect(
        accountantHarness.service.recordUpstreamFundFact("project-1", "actor-1", {
          factType: "owner_payment_to_company",
          basisType: "written",
          occurredAt: "2026-08-15T00:00:00.000Z",
          amountCents: "10000000",
          counterpartyName: "某市水务局",
          evidenceReference: "回单",
          confirmationPassword: "correct-pass",
          idempotencyKey: UUID_3
        })
      ).rejects.toThrow(ForbiddenException);
    });

    it("throws generalized 409 FUND_ACCOUNT_OPENING_REQUIRED when GC company has no opening registration", async () => {
      const h = buildProjectServiceHarness({
        roles: ["finance_director"],
        hasOpening: false
      });
      try {
        await h.service.recordUpstreamFundFact("project-1", "actor-1", {
          factType: "owner_payment_to_company",
          basisType: "written",
          occurredAt: "2026-08-15T00:00:00.000Z",
          amountCents: "500000",
          counterpartyName: "某市水务局",
          evidenceReference: "回单",
          confirmationPassword: "correct-pass",
          idempotencyKey: UUID_1
        });
        throw new Error("expected ConflictException");
      } catch (err) {
        expect(err).toBeInstanceOf(ConflictException);
        expect((err as ConflictException).getResponse()).toMatchObject({
          code: FUND_ACCOUNT_OPENING_REQUIRED_CODE
        });
        expect(((err as ConflictException).getResponse() as { message: string }).message).not.toContain(
          "施工企业转我方"
        );
      }
    });

    it("enforces mode & field firewalls for owner_payment_to_company", async () => {
      // Non-self-operated rejects owner_payment_to_company
      const externalHarness = buildProjectServiceHarness({
        roles: ["finance_director"],
        contractingMode: "external_construction_enterprise"
      });
      await expect(
        externalHarness.service.recordUpstreamFundFact("project-1", "actor-1", {
          factType: "owner_payment_to_company",
          basisType: "written",
          occurredAt: "2026-08-15T00:00:00.000Z",
          amountCents: "500000",
          counterpartyName: "某市水务局",
          evidenceReference: "回单",
          confirmationPassword: "correct-pass",
          idempotencyKey: UUID_1
        })
      ).rejects.toThrow("非自营总包项目不支持登记业主向我方总包公司直接付款");

      // Self-operated rejects mismatched companyEntityId
      const selfHarness = buildProjectServiceHarness({ roles: ["finance_director"] });
      await expect(
        selfHarness.service.recordUpstreamFundFact("project-1", "actor-1", {
          factType: "owner_payment_to_company",
          basisType: "written",
          occurredAt: "2026-08-15T00:00:00.000Z",
          amountCents: "500000",
          counterpartyName: "某市水务局",
          companyEntityId: "company-other-2",
          evidenceReference: "回单",
          confirmationPassword: "correct-pass",
          idempotencyKey: UUID_2
        })
      ).rejects.toThrow("自营总包项目业主直付收款公司必须为项目绑定的自营总包公司");

      // Self-operated rejects affiliate contract/settlement/invoice fields on owner_payment_to_company
      await expect(
        selfHarness.service.recordUpstreamFundFact("project-1", "actor-1", {
          factType: "owner_payment_to_company",
          basisType: "written",
          occurredAt: "2026-08-15T00:00:00.000Z",
          amountCents: "500000",
          counterpartyName: "某市水务局",
          affiliateCompanyContractId: "aff-contract-1",
          evidenceReference: "回单",
          confirmationPassword: "correct-pass",
          idempotencyKey: UUID_3
        })
      ).rejects.toThrow(BadRequestException);

      // Self-operated rejects external fact types
      for (const forbiddenType of [
        "owner_payment_to_affiliate",
        "affiliate_remittance_to_company",
        "affiliate_deduction"
      ] as const) {
        await expect(
          selfHarness.service.recordUpstreamFundFact("project-1", "actor-1", {
            factType: forbiddenType,
            basisType: "written",
            occurredAt: "2026-08-15T00:00:00.000Z",
            amountCents: "500000",
            counterpartyName: "某市水务局",
            ...(forbiddenType === "affiliate_deduction" ? { deductionCategory: "tax" } : {}),
            ...(forbiddenType === "affiliate_remittance_to_company"
              ? {
                  companyEntityId: "company-gc-1",
                  affiliateCompanyContractId: "c1",
                  affiliateSettlementFactId: "s1",
                  invoiceRecordId: "i1",
                  evidenceReference: "回单"
                }
              : { evidenceFileId: "file-1" }),
            confirmationPassword: "correct-pass",
            confirmedReceipt: forbiddenType === "affiliate_remittance_to_company" ? true : undefined,
            idempotencyKey: UUID_3
          })
        ).rejects.toThrow(SELF_OPERATED_NO_EXTERNAL_AFFILIATE_MESSAGE);
      }
    });

    it("reverses post_opening_add owner_payment_to_company with owner_direct_reversal, funding ledger lock+coverage, and cross-correction guard", async () => {
      const baseFact = {
        id: "fact-orig-1",
        projectId: "project-1",
        factType: "owner_payment_to_company",
        entryKind: "original",
        adjustsFactId: null,
        status: "confirmed",
        amountCents: 1_000_000n,
        counterpartyName: "某市水务局",
        affiliateAssignmentId: "anchor-1",
        affiliateBusinessPartyVersionId: "company-gc-ver-1",
        upstreamSettlementId: null,
        companyEntityId: "company-gc-1",
        affiliateCompanyContractId: null,
        affiliateSettlementFactId: null,
        invoiceRecordId: null,
        evidenceReference: "回单 001",
        fundOpeningTreatment: "post_opening_add",
        fundAnchorAsOfDate: "2026-08-10",
        fundAccountId: "acc-gc-1",
        fundRegistrationId: "reg-orig-1",
        fundSourceBatchId: "batch-owner-1",
        fundBalanceSkippedReason: null,
        occurredAt: new Date("2026-08-15T00:00:00.000Z"),
        affiliateNameSnapshot: "我方总包公司"
      };

      const h = buildProjectServiceHarness({
        roles: ["finance_director"],
        existingTargetFact: baseFact,
        existingSources: [
          {
            id: "batch-owner-1",
            lineNo: 1,
            amountYuan: new Prisma.Decimal("10000.0000"),
            sourceStatus: "known",
            sourceName: "业主工程款 · 某市水务局",
            projectStatus: "project",
            projectId: "project-1"
          }
        ],
        balanceYuan: "10000.0000"
      });

      const reversed = await h.service.recordUpstreamFundFact("project-1", "actor-1", {
        factType: "owner_payment_to_company",
        basisType: "written",
        entryKind: "reversal",
        adjustsFactId: "fact-orig-1",
        effectDirection: "decrease",
        occurredAt: "2026-08-16T00:00:00.000Z",
        amountCents: "1000000",
        counterpartyName: "某市水务局",
        confirmationPassword: "correct-pass",
        idempotencyKey: UUID_1
      });

      expect(reversed.cashEffectCents).toBe("-1000000");
      expect(h.createdRegistrations).toHaveLength(1);
      expect(h.createdRegistrations[0]).toMatchObject({
        kind: "owner_direct_reversal"
      });
      expect(String(h.createdRegistrations[0]?.balanceYuan)).toBe("0");
      expect(h.funding.lockFundingContext).toHaveBeenCalledWith(h.tx, "project-1");
      expect(h.funding.assertPersistedProjectFundingLedgerCoverage).toHaveBeenCalledWith(
        h.tx,
        "project-1"
      );

      // Cross-correction guard
      const crossedHarness = buildProjectServiceHarness({
        roles: ["finance_director"],
        existingTargetFact: baseFact,
        originRegVersion: 2,
        maxCorrectionVersion: 4
      });
      try {
        await crossedHarness.service.recordUpstreamFundFact("project-1", "actor-1", {
          factType: "owner_payment_to_company",
          basisType: "written",
          entryKind: "reversal",
          adjustsFactId: "fact-orig-1",
          effectDirection: "decrease",
          occurredAt: "2026-08-16T00:00:00.000Z",
          amountCents: "1000000",
          counterpartyName: "某市水务局",
          confirmationPassword: "correct-pass",
          idempotencyKey: UUID_2
        });
        throw new Error("expected cross correction 409");
      } catch (err) {
        expect(err).toBeInstanceOf(ConflictException);
        expect((err as ConflictException).getResponse()).toMatchObject({
          code: CROSS_CORRECTION_CONFIRMATION_REQUIRED_CODE
        });
      }

      // Confirmed skip on cross correction succeeds without fund registration
      const skippedRes = await crossedHarness.service.recordUpstreamFundFact("project-1", "actor-1", {
        factType: "owner_payment_to_company",
        basisType: "written",
        entryKind: "reversal",
        adjustsFactId: "fact-orig-1",
        effectDirection: "decrease",
        occurredAt: "2026-08-16T00:00:00.000Z",
        amountCents: "1000000",
        counterpartyName: "某市水务局",
        skipFundBalanceOnCrossCorrection: true,
        fundBalanceSkippedReason: "已通过后续余额更正校准",
        confirmationPassword: "correct-pass",
        idempotencyKey: UUID_3
      });
      expect(skippedRes.fundRegistrationId).toBeNull();
      expect(skippedRes.fundBalanceSkippedReason).toBe("已通过后续余额更正校准");
      expect(crossedHarness.createdRegistrations).toHaveLength(0);
    });
  });

  describe("2. OPS-09 correction for owner_payment_to_company", () => {
    it("requests and confirms same-company net-decrease correction using owner_direct_correction + funding coverage check, and blocks company switching", async () => {
      const originalFact = {
        id: "fact-orig-1",
        projectId: "project-1",
        factType: "owner_payment_to_company",
        entryKind: "original",
        adjustsFactId: null as string | null,
        effectDirection: "increase",
        status: "confirmed",
        occurredAt: new Date("2026-08-15T00:00:00.000Z"),
        amountCents: 2_000_000n,
        counterpartyName: "某市水务局",
        basisType: "written",
        deductionCategory: null,
        upstreamSettlementId: null,
        companyEntityId: "company-gc-1",
        affiliateCompanyContractId: null,
        affiliateSettlementFactId: null,
        invoiceRecordId: null,
        affiliateAssignmentId: "anchor-1",
        affiliateBusinessPartyVersionId: "company-gc-ver-1",
        affiliateNameSnapshot: "我方总包公司",
        description: "第1期预付款",
        evidenceFileId: null,
        evidenceReference: "回单 001",
        fundOpeningTreatment: "post_opening_add",
        fundAnchorAsOfDate: "2026-08-10",
        fundAccountId: "acc-gc-1",
        fundRegistrationId: "reg-orig-1",
        fundSourceBatchId: "batch-owner-1",
        fundBalanceSkippedReason: null,
        documentVersion: 1,
        fileContentSha256Snapshot: null,
        bankObservationReference: null
      };

      const accountMocks = makeFundingAccountMocks({
        asOfDate: "2026-08-10",
        balanceYuan: "20000.0000",
        existingSources: [
          {
            id: "batch-owner-1",
            lineNo: 1,
            amountYuan: new Prisma.Decimal("20000.0000"),
            sourceStatus: "known",
            sourceName: "业主工程款 · 某市水务局",
            projectStatus: "project",
            projectId: "project-1"
          }
        ]
      });

      const createdPairs: Array<Record<string, unknown>> = [];
      const tx = {
        ...roleTables(["finance_director"]),
        ...accountMocks.delegates,
        $queryRaw: jest.fn(async (query: unknown) => {
          const sql = Array.isArray(query)
            ? query.join(" ")
            : Array.isArray((query as { strings?: readonly string[] } | null)?.strings)
              ? ((query as { strings: readonly string[] }).strings).join(" ")
              : "";
          if (sql.includes('FROM "Project"')) {
            return [
              {
                id: "project-1",
                contractingMode: "self_operated",
                generalContractorCompanyEntityId: "company-gc-1"
              }
            ];
          }
          if (sql.includes('FROM "RegisteredFundAccount"')) {
            return [{ id: "acc-gc-1", writeRevision: 1 }];
          }
          return [];
        }),
        $executeRaw: jest.fn().mockResolvedValue(0),
        projectParticipatingCompany: {
          findFirst: jest.fn().mockResolvedValue({ companyEntityId: "company-gc-1" })
        },
        projectAffiliatePaymentFact: {
          findFirst: jest.fn().mockResolvedValue(null)
        },
        projectUpstreamFundFact: {
          findFirst: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
            if (where.id === "fact-orig-1") return originalFact;
            if (where.entryKind === "reversal" && where.status === "pending_confirm") {
              return createdPairs.find((r) => r.entryKind === "reversal") ?? null;
            }
            if (where.entryKind === "correction" && where.status === "pending_confirm") {
              return createdPairs.find((r) => r.entryKind === "correction") ?? null;
            }
            if (where.id && createdPairs.some((r) => r.id === where.id)) {
              return createdPairs.find((r) => r.id === where.id) ?? null;
            }
            return null;
          }),
          findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
            createdPairs.find((r) => r.id === where.id) ?? null
          ),
          findMany: jest.fn().mockResolvedValue([]),
          create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
            createdPairs.push(data);
            return data;
          }),
          updateMany: jest.fn().mockResolvedValue({ count: 1 })
        }
      };

      const prisma = {
        $transaction: jest.fn(async (fn: (client: unknown) => unknown) => fn(tx)),
        ...roleTables(["finance_director"]),
        projectAffiliatePaymentFact: tx.projectAffiliatePaymentFact,
        projectUpstreamFundFact: tx.projectUpstreamFundFact
      };
      const audit = { record: jest.fn().mockResolvedValue(undefined) };
      const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
      const operatingSources = {
        appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue({ id: "op-1" })
      };
      const funding = {
        lockFundingContext: jest.fn().mockResolvedValue(undefined),
        assertPersistedProjectFundingLedgerCoverage: jest.fn().mockResolvedValue(undefined)
      };

      const correctionService = new ProjectConstructionPaymentCorrectionService(
        prisma as never,
        audit as never,
        auth as never,
        operatingSources as never,
        funding as never
      );

      // Cannot switch companyEntityId on self-operated owner direct payment
      await expect(
        correctionService.requestCorrection("project-1", "actor-1", {
          sourceType: "owner_payment_to_company",
          originalFactId: "fact-orig-1",
          correctionReason: "尝试换公司",
          idempotencyKey: UUID_1,
          companyEntityId: "company-other-2"
        })
      ).rejects.toThrow("自营总包项目业主直付更正不得变更收款总包公司");

      // Request net-decrease correction (20,000 -> 15,000)
      const requested = await correctionService.requestCorrection("project-1", "actor-1", {
        sourceType: "owner_payment_to_company",
        originalFactId: "fact-orig-1",
        correctionReason: "金额录入多计 5000 元",
        idempotencyKey: UUID_2,
        amountCents: "1500000"
      });
      expect(requested.sourceType).toBe("owner_payment_to_company");
      expect(createdPairs).toHaveLength(2);

      // Confirm via controller (also validates controller allows sourceType = "owner_payment_to_company")
      const controller = new ProjectController(
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        correctionService as never
      );
      await controller.confirmConstructionPaymentCorrection(
        "project-1",
        "owner_payment_to_company",
        "fact-orig-1",
        { id: "actor-1" } as never,
        {
          confirmationPassword: "correct-pass",
          confirmationActionId: UUID_3,
          selfReviewReason: "主管核对银行回单后确认调减"
        }
      );

      expect(accountMocks.createdRegistrations).toHaveLength(1);
      expect(accountMocks.createdRegistrations[0]).toMatchObject({
        kind: "owner_direct_correction"
      });
      expect(String(accountMocks.createdRegistrations[0]?.balanceYuan)).toBe("15000");
      expect(funding.lockFundingContext).toHaveBeenCalledWith(tx, "project-1");
      expect(funding.assertPersistedProjectFundingLedgerCoverage).toHaveBeenCalledWith(
        tx,
        "project-1"
      );
      expect(operatingSources.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenCalledTimes(2);
    });
  });

  describe("3. project-owner-settlement-payment.ts self-operated support (#840)", () => {
    it("records owner payment as owner_payment_to_company with owner_direct_receipt linkage and summarizes company_project_funds_increase", async () => {
      const accountMocks = makeFundingAccountMocks({
        asOfDate: "2026-08-10",
        balanceYuan: "10000.0000"
      });
      const createdFacts: Array<Record<string, unknown>> = [];
      const tx = {
        ...roleTables(["finance_staff"]),
        ...accountMocks.delegates,
        $queryRaw: jest.fn().mockResolvedValue([{ id: "acc-gc-1", writeRevision: 1 }]),
        $executeRaw: jest.fn().mockResolvedValue(0),
        project: {
          findFirst: jest.fn().mockResolvedValue({
            id: "project-1",
            name: "水务局运维项目",
            operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z"),
            contractingMode: "self_operated",
            generalContractorCompanyEntityId: "company-gc-1"
          })
        },
        projectAffiliateAssignment: {
          findFirst: jest.fn().mockResolvedValue({
            id: "anchor-1",
            businessPartyVersionId: "company-gc-ver-1",
            affiliateNameSnapshot: "我方总包公司"
          })
        },
        projectParticipatingCompany: {
          findFirst: jest.fn().mockResolvedValue({ companyEntityId: "company-gc-1" })
        },
        fileObject: {
          findUnique: jest.fn().mockResolvedValue({
            id: "voucher-1",
            uploadedByUserId: "actor-1",
            storageStatus: "active",
            contentSha256: SHA
          })
        },
        projectUpstreamFundFact: {
          findUnique: jest.fn().mockResolvedValue(null),
          create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
            const row = {
              id: "owner-direct-pay-1",
              createdAt: new Date("2026-08-15T08:00:00.000Z"),
              ...data
            };
            createdFacts.push(row);
            return row;
          })
        }
      };

      const prisma = {
        $transaction: jest.fn(async (fn: (client: unknown) => unknown) => fn(tx)),
        projectUpstreamFundFact: tx.projectUpstreamFundFact
      };
      const deps = {
        prisma: prisma as never,
        auth: { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
        audit: { record: jest.fn().mockResolvedValue(undefined) } as never,
        operatingSources: {
          appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue({ id: "op-1" })
        } as never
      };

      const res = await recordProjectOwnerPayment(deps, "project-1", "actor-1", {
        ownerName: "某市水务局",
        paidAt: "2026-08-15",
        amountYuan: "80000.00",
        periodLabel: "第1期预付款",
        remark: "银行到账已核对",
        voucherFileId: "voucher-1",
        confirmationPassword: "correct-pass",
        idempotencyKey: "owner-direct-idem-1"
      });

      expect(res).toMatchObject({
        id: "owner-direct-pay-1",
        ownerName: "某市水务局",
        amountYuan: "80000.0000",
        status: "confirmed"
      });
      expect(createdFacts[0]).toMatchObject({
        factType: "owner_payment_to_company",
        companyEntityId: "company-gc-1",
        fundOpeningTreatment: "post_opening_add",
        confirmationSignatureVersionId: "sig-ver-1"
      });
      expect(accountMocks.createdRegistrations[0]).toMatchObject({
        kind: "owner_direct_receipt"
      });
      expect(String(accountMocks.createdRegistrations[0]?.balanceYuan)).toBe("90000");

      // Summary accurately counts company_project_funds_increase for owner_payment
      const summary = summarizeOwnerControlFromOperatingImpacts([
        {
          factKind: "owner_settlement",
          sourceType: "project_owner_settlement_entry",
          impactKind: "confirmed_income",
          direction: "increase",
          numericProtocolVersion: 2,
          amountCents: null,
          amountYuan: "100000.0000",
          contractKind: null,
          relationship: null,
          projectConsolidation: null
        },
        {
          factKind: "owner_payment",
          sourceType: "project_upstream_fund_fact",
          impactKind: "company_project_funds_increase",
          direction: "increase",
          numericProtocolVersion: 1,
          amountCents: 8_000_000n,
          amountYuan: null,
          contractKind: null,
          relationship: null,
          projectConsolidation: null
        }
      ]);
      expect(summary).toMatchObject({
        ownerSettledTotalYuan: "100000.0000",
        ownerPaidTotalYuan: "80000.0000",
        ownerReceivableYuan: "20000.0000"
      });

      // Overview includes owner_payment_to_company and gates finance_accountant out of canRecordPayment
      const overviewTx = {
        ...roleTables(["finance_accountant"]),
        project: {
          findFirst: jest.fn().mockResolvedValue({
            id: "project-1",
            name: "水务局运维项目",
            operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z"),
            contractingMode: "self_operated"
          })
        },
        projectOwnerContract: { findMany: jest.fn().mockResolvedValue([]) },
        projectOwnerSettlementEntry: { findMany: jest.fn().mockResolvedValue([]) },
        projectUpstreamSettlement: { findMany: jest.fn().mockResolvedValue([]) },
        projectUpstreamFundFact: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "pay-1",
              projectId: "project-1",
              factType: "owner_payment_to_company",
              effectDirection: "increase",
              occurredAt: new Date("2026-08-15T00:00:00.000Z"),
              amountCents: 8_000_000n,
              counterpartyName: "某市水务局",
              periodLabel: "第1期",
              description: "直付到账",
              evidenceFileId: null,
              recordedByUserId: "u-1",
              createdAt: new Date("2026-08-15T08:00:00.000Z"),
              status: "confirmed"
            }
          ])
        },
        operatingFact: { findMany: jest.fn().mockResolvedValue([]) },
        $queryRaw: jest.fn().mockResolvedValue([]),
        fileObject: { findMany: jest.fn().mockResolvedValue([]) },
        user: { findMany: jest.fn().mockResolvedValue([{ id: "u-1", name: "出纳" }]) }
      };
      const overview = await getOwnerSettlementPaymentOverview(
        {
          prisma: {
            $transaction: jest.fn(async (fn: (client: unknown) => unknown) => fn(overviewTx))
          } as never
        },
        "project-1",
        "actor-1"
      );
      expect(overviewTx.projectUpstreamFundFact.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            factType: { in: ["owner_payment_to_affiliate", "owner_payment_to_company"] }
          })
        })
      );
      expect(overview.payments).toHaveLength(1);
      expect(overview.actions.canRecordPayment).toBe(false);
    });
  });

  describe("4. ProjectUpstreamFundFactOperatingSourceAdapter direction & zero construction_enterprise leaks", () => {
    it("emits company_project_funds_increase(increase) and receivable_decrease(decrease) on receipt, and flips both on reversal", async () => {
      const adapter = new ProjectUpstreamFundFactOperatingSourceAdapter();
      const baseRow = {
        id: "fact-gc-1",
        projectId: "project-1",
        factType: "owner_payment_to_company",
        entryKind: "original",
        adjustsFactId: null as string | null,
        effectDirection: "increase",
        occurredAt: new Date("2026-08-15T00:00:00.000Z"),
        amountCents: 30_000_000n,
        counterpartyName: "某市水务局",
        basisType: "written",
        deductionCategory: null,
        upstreamSettlementId: null,
        companyEntityId: "company-gc-1",
        affiliateCompanyContractId: null,
        affiliateSettlementFactId: null,
        invoiceRecordId: null,
        fundOpeningTreatment: "post_opening_add",
        affiliateAssignmentId: "anchor-1",
        affiliateBusinessPartyVersionId: "company-gc-ver-1",
        affiliateNameSnapshot: "我方总包公司",
        description: "预付款",
        evidenceFileId: null,
        documentVersion: 1,
        recordedByUserId: "u-1",
        confirmedByUserId: "u-1",
        confirmedAt: new Date("2026-08-15T01:00:00.000Z"),
        createdAt: new Date("2026-08-15T01:00:00.000Z")
      };

      const makeTx = (row: typeof baseRow) => ({
        project: {
          findUnique: jest.fn().mockResolvedValue({
            operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
          })
        },
        projectAffiliateAssignment: {
          findFirst: jest.fn().mockResolvedValue({
            id: "anchor-1",
            businessPartyVersionId: "company-gc-ver-1",
            affiliateNameSnapshot: "我方总包公司",
            affiliateCreditCodeSnapshot: "91530000GC0001"
          })
        },
        projectUpstreamFundFact: {
          findFirst: jest.fn().mockResolvedValue(row)
        }
      });

      const receiptSnapshot = await adapter.readSourceSnapshot(makeTx(baseRow) as never, {
        projectId: "project-1",
        sourceType: adapter.sourceType,
        sourceBusinessId: "fact-gc-1"
      });
      const receiptFact = adapter.toOperatingFactInput(receiptSnapshot!);
      expect(receiptFact.entryKind).toBe("original");
      expect(receiptFact.input).toMatchObject({
        factKind: "owner_payment",
        operatingLevel: "project",
        direction: "inflow",
        subjects: {
          actualPayer: { kind: "owner", id: "owner:某市水务局" },
          payee: { kind: "participating_company", id: "company-gc-1" }
        }
      });
      expect(receiptFact.input.impacts).toEqual([
        expect.objectContaining({
          impactKind: "company_project_funds_increase",
          direction: "increase",
          subjectRole: "payee",
          subject: { kind: "participating_company", id: "company-gc-1" },
          amountCents: 30_000_000n
        }),
        expect.objectContaining({
          impactKind: "receivable_decrease",
          direction: "decrease", // CRITICAL: NOT "increase"!
          subjectRole: "payee",
          subject: { kind: "participating_company", id: "company-gc-1" },
          amountCents: 30_000_000n
        })
      ]);
      expect(
        receiptFact.input.impacts.some((i) => i.impactKind.startsWith("construction_enterprise"))
      ).toBe(false);

      // Reversal flips both directions
      const reversalSnapshot = await adapter.readSourceSnapshot(
        makeTx({
          ...baseRow,
          id: "fact-gc-rev-1",
          entryKind: "reversal",
          adjustsFactId: "fact-gc-1",
          effectDirection: "decrease"
        }) as never,
        {
          projectId: "project-1",
          sourceType: adapter.sourceType,
          sourceBusinessId: "fact-gc-rev-1"
        }
      );
      const reversalFact = adapter.toOperatingFactInput(reversalSnapshot!);
      expect(reversalFact.entryKind).toBe("reversal");
      expect(reversalFact.input.impacts).toEqual([
        expect.objectContaining({
          impactKind: "company_project_funds_increase",
          direction: "decrease"
        }),
        expect.objectContaining({
          impactKind: "receivable_decrease",
          direction: "increase"
        })
      ]);

      // ProjectUpstreamSettlementOperatingSourceAdapter self-operated creditor
      const upstreamSettlementAdapter = new ProjectUpstreamSettlementOperatingSourceAdapter();
      const usSnap = await upstreamSettlementAdapter.readSourceSnapshot(
        {
          project: {
            findUnique: jest.fn().mockResolvedValue({
              operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z"),
              contractingMode: "self_operated",
              generalContractorCompanyEntityId: "company-gc-1"
            })
          },
          projectAffiliateAssignment: {
            findFirst: jest.fn().mockResolvedValue({
              id: "anchor-1",
              businessPartyVersionId: "company-gc-ver-1",
              affiliateNameSnapshot: "我方总包公司",
              affiliateCreditCodeSnapshot: null
            })
          },
          projectUpstreamSettlement: {
            findFirst: jest.fn().mockResolvedValue({
              id: "us-1",
              projectId: "project-1",
              settledAt: new Date("2026-08-15T00:00:00.000Z"),
              approvedAmountCents: 10_000_000n,
              approvingPartyName: "某市水务局",
              periodLabel: "第1期",
              isFinal: false,
              affiliateAssignmentId: "anchor-1",
              affiliateBusinessPartyVersionId: "company-gc-ver-1",
              description: null,
              voucherFileId: "file-1",
              documentVersion: 1,
              confirmedByUserId: "u-1",
              confirmedAt: new Date("2026-08-15T01:00:00.000Z")
            })
          }
        } as never,
        {
          projectId: "project-1",
          sourceType: upstreamSettlementAdapter.sourceType,
          sourceBusinessId: "us-1"
        }
      );
      const usFact = upstreamSettlementAdapter.toOperatingFactInput(usSnap!);
      expect(usFact.input.subjects.creditor).toEqual({
        kind: "participating_company",
        id: "company-gc-1"
      });
    });
  });

  describe("5. project-owner-balance.ts dual-mode queries", () => {
    it("queries self_operated owner balance with 'co:' key and company_project_funds_increase and computes advanceYuan", async () => {
      const capturedSql: string[] = [];
      const tx = {
        $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
          capturedSql.push(strings.join("?"));
          return [
            {
              kind: "receipt",
              ownerId: "owner:某市水务局",
              constructionEnterpriseId: "co:company-gc-1",
              amountYuan: "300000.0000"
            },
            {
              kind: "settlement",
              ownerId: "owner:某市水务局",
              constructionEnterpriseId: "co:company-gc-1",
              amountYuan: "200000.0000"
            }
          ];
        })
      };

      const balance = await readProjectOwnerBalance(
        tx as never,
        "project-1",
        new Date("2026-08-31T00:00:00.000Z"),
        new Date("2026-08-31T00:00:00.000Z")
      );
      expect(balance).toEqual({
        settlementYuan: "200000.0000",
        receivedYuan: "300000.0000",
        outstandingYuan: "0.0000",
        advanceYuan: "100000.0000"
      });
      expect(capturedSql[0]).toContain("company_project_funds_increase");
      expect(capturedSql[0]).toContain("'co:' || p.\"generalContractorCompanyEntityId\"");
      expect(capturedSql[0]).toContain("'ce:' || a.\"businessPartyId\"");

      const cumSql: string[] = [];
      const cumTx = {
        $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
          cumSql.push(strings.join("?"));
          return [{ amountYuan: "200000.0000" }];
        })
      };
      const cumulative = await readOwnerSettlementCumulative(
        cumTx as never,
        "project-1",
        "owner:某市水务局",
        "company-gc-1"
      );
      expect(cumulative).toBe("200000.0000");
      expect(cumSql[0]).toContain("p.\"contractingMode\" = 'self_operated'");
      expect(cumSql[0]).toContain("f.\"creditorSubjectKind\" = 'participating_company'");
    });
  });

  describe("6. Owner contract dual-mode write & read", () => {
    it("records owner contract on self_operated project with generalContractor* snapshots and null affiliate*", async () => {
      const createdContracts: Array<Record<string, unknown>> = [];
      const tx = {
        ...roleTables(["contract_staff"]),
        $queryRaw: jest.fn().mockResolvedValue([{ id: "project-1" }]),
        project: {
          findFirst: jest.fn().mockResolvedValue({
            id: "project-1",
            contractingMode: "self_operated",
            generalContractorCompanyEntityId: "company-gc-1",
            generalContractorCompanyEntityVersionId: "company-gc-ver-1"
          })
        },
        projectAffiliateAssignment: {
          findFirst: jest.fn().mockResolvedValue({
            affiliateNameSnapshot: "我方总包公司",
            affiliateCreditCodeSnapshot: "91530000GC0001"
          })
        },
        projectOwnerContract: {
          findFirst: jest.fn().mockResolvedValue(null),
          create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
            const row = {
              id: "oc-self-1",
              createdAt: new Date("2026-08-15T00:00:00.000Z"),
              updatedAt: new Date("2026-08-15T00:00:00.000Z"),
              ...data
            };
            createdContracts.push(row);
            return row;
          })
        },
        fileObject: {
          findUnique: jest.fn().mockResolvedValue({
            id: "file-oc-1",
            uploadedByUserId: "actor-1",
            storageStatus: "active",
            contentSha256: SHA
          })
        }
      };

      const service = new ProjectService(
        { $transaction: jest.fn(async (fn: (c: unknown) => unknown) => fn(tx)) } as never,
        { record: jest.fn().mockResolvedValue(undefined) } as never
      );

      const created = await service.recordOwnerContract("project-1", "actor-1", {
        ownerName: "某市水务局",
        contractName: "水务局运维总承包合同",
        contractCode: "SWJ-2026-001",
        signedAt: "2026-08-01",
        amountNature: "fixed",
        amountCents: "50000000",
        taxRateBps: 900,
        pricingMethod: "固定总价",
        paymentTermsSummary: "按季支付",
        retentionSummary: "3%质保金",
        fileId: "file-oc-1"
      });

      expect(createdContracts[0]).toMatchObject({
        affiliateAssignmentId: null,
        affiliateBusinessPartyVersionId: null,
        affiliateNameSnapshot: null,
        affiliateCreditCodeSnapshot: null,
        generalContractorCompanyEntityId: "company-gc-1",
        generalContractorCompanyEntityVersionId: "company-gc-ver-1",
        generalContractorNameSnapshot: "我方总包公司",
        generalContractorCreditCodeSnapshot: "91530000GC0001"
      });
      expect(created).toMatchObject({
        contractorPartyKind: "self_operated_company",
        contractorPartyName: "我方总包公司",
        generalContractorCompanyEntityId: "company-gc-1",
        affiliateAssignmentId: null
      });
    });

    it("lists project owner contracts in self_operated mode with generalContractorCompany, null constructionEnterprise, and unified contractorParty fields", async () => {
      const tx = {
        ...roleTables(["contract_director"]),
        project: {
          findUnique: jest.fn().mockResolvedValue({
            id: "project-1",
            name: "水务局运维项目",
            code: "SWJ-01",
            isActive: true,
            contractingMode: "self_operated",
            generalContractorCompanyEntityId: "company-gc-1",
            generalContractorCompanyEntityVersionId: "company-gc-ver-1"
          })
        },
        projectAffiliateAssignment: {
          findFirst: jest.fn(async ({ where }: { where: { assignmentKind: string } }) =>
            where.assignmentKind === "self_operated_anchor"
              ? {
                  sourceCompanyEntityId: "company-gc-1",
                  sourceCompanyEntityVersionId: "company-gc-ver-1",
                  affiliateNameSnapshot: "我方总包公司",
                  affiliateCreditCodeSnapshot: "91530000GC0001"
                }
              : null
          )
        },
        projectOwnerContract: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "oc-self-1",
              projectId: "project-1",
              ownerName: "某市水务局",
              contractName: "运维总包合同",
              contractCode: "SWJ-2026-001",
              signedAt: new Date("2026-08-01T00:00:00.000Z"),
              amountNature: "fixed",
              amountCents: 50_000_000n,
              estimatedAmountCents: null,
              taxRateBps: 900,
              pricingMethod: "固定总价",
              paymentTermsSummary: "按季支付",
              retentionSummary: "3%质保金",
              affiliateAssignmentId: null,
              affiliateBusinessPartyVersionId: null,
              affiliateNameSnapshot: null,
              affiliateCreditCodeSnapshot: null,
              generalContractorCompanyEntityId: "company-gc-1",
              generalContractorCompanyEntityVersionId: "company-gc-ver-1",
              generalContractorNameSnapshot: "我方总包公司",
              generalContractorCreditCodeSnapshot: "91530000GC0001",
              fileId: "file-oc-1",
              documentVersion: 1,
              fileContentSha256Snapshot: SHA,
              recordedByUserId: "actor-1",
              recordedByRoleKey: "contract_director",
              confirmedByUserId: "actor-1",
              confirmedAt: new Date("2026-08-02T00:00:00.000Z"),
              selfConfirmed: true,
              selfConfirmReason: "主管核验原件",
              status: "effective",
              returnReason: null,
              returnedByUserId: null,
              returnedAt: null,
              withdrawnByUserId: null,
              withdrawnAt: null,
              withdrawReason: null,
              voidedAt: null,
              voidedByUserId: null,
              voidReason: null,
              createdAt: new Date("2026-08-01T00:00:00.000Z"),
              updatedAt: new Date("2026-08-02T00:00:00.000Z")
            }
          ])
        },
        projectOwnerContractSupplement: { findMany: jest.fn().mockResolvedValue([]) },
        user: { findMany: jest.fn().mockResolvedValue([{ id: "actor-1", name: "合同主管" }]) }
      };

      const ownerContractService = new ProjectOwnerContractService(
        { $transaction: jest.fn(async (fn: (c: unknown) => unknown) => fn(tx)) } as never
      );
      const res = await ownerContractService.listByProject("project-1", "actor-1");
      expect(res.contractingMode).toBe("self_operated");
      expect(res.constructionEnterprise).toBeNull();
      expect(res.generalContractorCompany).toMatchObject({
        companyEntityId: "company-gc-1",
        companyEntityVersionId: "company-gc-ver-1",
        name: "我方总包公司"
      });
      expect(res.contracts[0]).toMatchObject({
        contractorPartyKind: "self_operated_company",
        contractorPartyName: "我方总包公司",
        generalContractorCompanyEntityId: "company-gc-1",
        affiliateAssignmentId: null
      });
    });
  });

  describe("7. Read models: project-operating-read & project-financing-quota-read", () => {
    it("exposes contractingMode and generalContractorCompany (null constructionEnterprise) in getOperatingFundsOverview", async () => {
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([]),
        project: {
          findFirst: jest.fn().mockResolvedValue({
            id: "project-1",
            code: "SWJ-01",
            name: "水务局运维项目",
            contractingMode: "self_operated",
            generalContractorCompanyEntityId: "company-gc-1",
            generalContractorCompanyEntityVersionId: "company-gc-ver-1",
            constructionEnterpriseLockedAt: new Date("2026-08-01T00:00:00.000Z"),
            operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
          })
        },
        projectAffiliateAssignment: {
          findFirst: jest.fn().mockResolvedValue({
            sourceCompanyEntityId: "company-gc-1",
            sourceCompanyEntityVersionId: "company-gc-ver-1",
            affiliateNameSnapshot: "我方总包公司",
            affiliateCreditCodeSnapshot: "91530000GC0001",
            effectiveFrom: new Date("2026-08-01T00:00:00.000Z")
          })
        },
        projectUpstreamFundFact: { count: jest.fn().mockResolvedValue(1), findMany: jest.fn().mockResolvedValue([]) },
        contract: { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
        settlement: { count: jest.fn().mockResolvedValue(0) },
        paymentRequest: { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
        projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([]) },
        projectAffiliateCompanyContract: { findMany: jest.fn().mockResolvedValue([]) },
        projectAffiliateSettlementFact: { findMany: jest.fn().mockResolvedValue([]) },
        projectAffiliatePaymentFact: { findMany: jest.fn().mockResolvedValue([]) }
      };

      const operatingProjection = {
        readProjectCompatibilitySnapshot: jest.fn(
          async (
            _actor: string,
            _filter: unknown,
            reader: (client: unknown, ids: string[], ctx: { moneyComplete: boolean; cutoffAt: Date; readAt: Date }) => Promise<unknown>
          ) => {
            const additional = await reader(tx, ["project-1"], {
              moneyComplete: true,
              cutoffAt: new Date("2026-08-31T00:00:00.000Z"),
              readAt: new Date("2026-08-31T00:00:00.000Z")
            });
            return {
              projection: {
                asOf: "2026-08-31T00:00:00.000Z",
                integrity: { notices: [] },
                commitments: {},
                distribution: { cashCeilingCents: "30000000" },
                actualFunds: {
                  confirmedProjectOutflowsCents: "0",
                  constructionEnterprisePaidCents: "0",
                  projectExternalPaidCents: "0"
                },
                operating: {
                  confirmedIncomeCents: "0",
                  confirmedIncomeYuan: "0.0000",
                  nonOperatingIncomeCents: "0",
                  nonOperatingIncomeYuan: "0.0000",
                  confirmedCostCents: "0",
                  confirmedCostYuan: "0.0000"
                },
                profitAndLoss: {
                  currentOperatingProfitCents: "0",
                  currentOperatingProfitYuan: "0.0000"
                },
                restrictions: { openUncoveredReconciliationCents: "0" },
                evidence: { gapFactCount: 0 },
                contractDrilldown: []
              },
              additional,
              canExportDetail: true
            };
          }
        )
      };

      const overview = await getOperatingFundsOverview(
        { operatingProjection: operatingProjection as never },
        "project-1",
        "actor-1"
      );

      expect(overview.contractingMode).toBe("self_operated");
      expect(overview.constructionEnterprise).toBeNull();
      expect(overview.generalContractorCompany).toMatchObject({
        companyEntityId: "company-gc-1",
        name: "我方总包公司",
        isLocked: true
      });
    });

    it("includes owner_payment_to_company in listUpstreamFundFacts and project-financing-quota-read cash pool", async () => {
      const readAt = new Date("2026-08-20T00:00:00.000Z");
      const listTx = {
        $executeRawUnsafe: jest.fn().mockResolvedValue(0),
        $queryRaw: jest
          .fn()
          .mockResolvedValueOnce([{ readAt }])
          .mockResolvedValueOnce([
            { snapshotRowCount: "1", snapshotStateFingerprint: "f".repeat(64) }
          ])
          .mockResolvedValueOnce([{ id: "fact-gc-1", logicalBytes: 256n }]),
        project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
        projectUpstreamFundFact: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "fact-gc-1",
              projectId: "project-1",
              factType: "owner_payment_to_company",
              entryKind: "original",
              adjustsFactId: null,
              effectDirection: "increase",
              occurredAt: new Date("2026-08-15T00:00:00.000Z"),
              amountCents: 30_000_000n,
              counterpartyName: "某市水务局",
              basisType: "written",
              deductionCategory: null,
              upstreamSettlementId: null,
              companyEntityId: "company-gc-1",
              affiliateCompanyContractId: null,
              affiliateSettlementFactId: null,
              invoiceRecordId: null,
              affiliateAssignmentId: "anchor-1",
              affiliateBusinessPartyVersionId: "company-gc-ver-1",
              affiliateNameSnapshot: "我方总包公司",
              description: "预付款",
              evidenceFileId: null,
              evidenceReference: "回单 001",
              fundOpeningTreatment: "post_opening_add",
              fundAnchorAsOfDate: "2026-08-10",
              fundAccountId: "acc-gc-1",
              fundRegistrationId: "reg-1",
              fundSourceBatchId: "batch-1",
              fundBalanceSkippedReason: null,
              documentVersion: 1,
              fileContentSha256Snapshot: null,
              idempotencyKey: UUID_1,
              recordedByUserId: "actor-1",
              recordedByRoleKey: "finance_staff",
              status: "confirmed",
              confirmedByUserId: "actor-1",
              confirmedAt: new Date("2026-08-15T01:00:00.000Z"),
              confirmationActionId: UUID_1,
              confirmationSignatureVersionId: "sig-ver-1",
              confirmationSignatureFileId: "sig-file-1",
              confirmationSignatureSha256: "s".repeat(64),
              createdAt: new Date("2026-08-15T01:00:00.000Z")
            }
          ])
        }
      };

      const page = await listUpstreamFundFacts(
        {
          operatingProjection: { acquireCompatibilityReadSlot: () => () => undefined } as never,
          prisma: { $transaction: jest.fn(async (fn: (c: unknown) => unknown) => fn(listTx)) } as never,
          upstreamFundFactCursor: new ProjectUpstreamFundFactCursorCodec()
        },
        "project-1",
        "actor-1"
      );
      expect(page.items).toHaveLength(1);
      expect(page.items[0]).toMatchObject({
        factType: "owner_payment_to_company",
        factTypeLabel: "业主向我方总包公司直接付款",
        cashEffectCents: "30000000"
      });

      // project-financing-quota-read includes owner_payment_to_company in cash pool query
      const quotaTx = {
        ...roleTables(["finance_director"]),
        project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1", code: "SWJ-01", name: "水务局运维项目" }) },
        projectFinancingQuota: { findMany: jest.fn().mockResolvedValue([]) },
        projectFundingAllocation: { findMany: jest.fn().mockResolvedValue([]) },
        projectReceipt: { findMany: jest.fn().mockResolvedValue([]) },
        projectUpstreamFundFact: {
          findMany: jest.fn().mockResolvedValue([
            { amountCents: 30_000_000n, effectDirection: "increase" },
            { amountCents: 5_000_000n, effectDirection: "decrease" }
          ])
        }
      };
      const assertFundingLedgerCoverage = jest.fn().mockReturnValue({
        allocationSummary: { netUsedBySource: new Map<string, bigint>() }
      });
      await getProjectFinancingQuotaWorkbench(
        {
          prisma: { $transaction: jest.fn(async (fn: (c: unknown) => unknown) => fn(quotaTx)) } as never,
          funding: { assertFundingLedgerCoverage } as never
        },
        "project-1",
        "actor-1"
      );
      expect(quotaTx.projectUpstreamFundFact.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            factType: {
              in: ["affiliate_remittance_to_company", "owner_payment_to_company"]
            }
          })
        })
      );
      expect(assertFundingLedgerCoverage).toHaveBeenCalledWith(
        expect.objectContaining({
          affiliateRemittances: [
            { amountCents: 30_000_000n, effectDirection: "increase" },
            { amountCents: 5_000_000n, effectDirection: "decrease" }
          ]
        })
      );
    });
  });
});
