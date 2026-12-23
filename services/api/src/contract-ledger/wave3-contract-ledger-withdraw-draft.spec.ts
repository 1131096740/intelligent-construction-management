import { ConflictException, ForbiddenException } from "@nestjs/common";
import { ContractBankVerificationService } from "./contract-bank-verification.service";
import { ContractEconomicReviewService } from "./contract-economic-review.service";
import { ContractProxyExecutionService } from "./contract-proxy-execution.service";
import { UpwardContractAmountService } from "./upward-contract-amount.service";
import { UpwardReceiptMatchService } from "./upward-receipt-match.service";

describe("Wave 3 F5 Contract Ledger 5-Class Withdraw & Draft Lifecycle", () => {
  describe("F5-1 ContractEconomicReviewService", () => {
    function fixture(status: "pending_review" | "pending_finance" | "confirmed" | "draft" = "pending_review") {
      let row = {
        id: "er-1",
        projectId: "proj-1",
        leftSourceRef: "contract:c1",
        rightSourceRef: "contract:c2",
        leftFingerprint: "fp-l",
        rightFingerprint: "fp-r",
        targetSourceRef: null as string | null,
        targetVersionId: null as string | null,
        supersedesReviewId: null as string | null,
        relation: "independent",
        coverage: [],
        reason: "原履约说明",
        status,
        revision: 1,
        preparedByUserId: "staff-1",
        contractReviewedById: status === "pending_finance" ? "dir-1" : null,
        financeReviewedById: null,
        financeRequired: false,
        idempotencyKey: "idem-1",
        requestFingerprint: "req-fp-1",
        frozenSources: null,
        returnReason: null as string | null,
        returnedAt: null as Date | null,
        confirmedAt: null as Date | null,
        createdAt: new Date("2026-12-20T00:00:00.000Z")
      };
      const audits: Array<Record<string, unknown>> = [];
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: "locked" }]),
        project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", isActive: true }) },
        contractEconomicReview: {
          findUnique: jest.fn().mockImplementation(async () => row),
          findUniqueOrThrow: jest.fn().mockImplementation(async () => row),
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockImplementation(async () => [row]),
          update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
            const nextRev = typeof data.revision === "object" ? row.revision + 1 : row.revision;
            row = { ...row, ...data, revision: nextRev } as typeof row;
            return row;
          })
        }
      };
      const prisma = { $transaction: jest.fn().mockImplementation(cb => cb(tx)) };
      const audit = { record: jest.fn().mockImplementation(async (_t: unknown, a: Record<string, unknown>) => audits.push(a)) };
      const service = new ContractEconomicReviewService(prisma as never, {} as never, {} as never, audit as never, {} as never);
      return { service, tx, audits };
    }

    it("withdraws pending_review to draft, blocks pending_finance/confirmed (409) & non-submitter (403), and abandons draft", async () => {
      const f = fixture("pending_review");
      const withdrawn = await f.service.withdraw("staff-1", "er-1", { reason: "需修改履约说明" });
      expect(withdrawn.status).toBe("draft");
      expect(withdrawn.returnReason).toBe("需修改履约说明");
      expect(f.audits.some(a => a.action === "contract.economic_review.withdraw")).toBe(true);

      const abandoned = await f.service.abandonDraft("staff-1", "er-1", { reason: "作废" });
      expect(abandoned.status).toBe("abandoned");
      expect(f.audits.some(a => a.action === "contract.economic_review.abandon_draft")).toBe(true);

      await expect(fixture("pending_review").service.withdraw("other-user", "er-1", {})).rejects.toBeInstanceOf(ForbiddenException);
      await expect(fixture("pending_finance").service.withdraw("staff-1", "er-1", {})).rejects.toBeInstanceOf(ConflictException);
      await expect(fixture("confirmed").service.withdraw("staff-1", "er-1", {})).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe("F5-2 ContractBankVerificationService", () => {
    function fixture(status: "pending_confirm" | "confirmed" | "draft" = "pending_confirm") {
      let row = {
        id: "bv-1",
        projectId: "proj-1",
        companyEntityId: "comp-1",
        companyName: "甲公司",
        companyCreditCode: "91110000123456789A",
        accountHash: "h1",
        accountLast4: "8888",
        bankReference: "REF-001",
        bankIdentity: "bi-1",
        direction: "outflow",
        amountCents: 50000n,
        occurredAt: new Date("2026-12-10T00:00:00.000Z"),
        evidenceFileId: "file-1",
        evidenceSha256: "sha-1",
        reason: "原核验说明",
        status,
        recordedByUserId: "fin-1",
        idempotencyKey: "idem-bv-1",
        requestFingerprint: "fp-1",
        createdAt: new Date("2026-12-20T00:00:00.000Z")
      };
      const audits: Array<Record<string, unknown>> = [];
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([]),
        $executeRaw: jest.fn().mockResolvedValue(1),
        position: { findUnique: jest.fn().mockResolvedValue({ id: "pos-fd" }) },
        userPosition: { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([{ positionKey: "finance_staff" }]) },
        project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", isActive: true }) },
        contract: { findMany: jest.fn().mockResolvedValue([]) },
        contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
        projectParticipatingCompany: { findMany: jest.fn().mockResolvedValue([{ companyEntityId: "comp-1", companyNameSnapshot: "甲公司", companyCreditCodeSnapshot: "91110000123456789A" }]) },
        projectAffiliateAssignment: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
        companyEntity: { findMany: jest.fn().mockResolvedValue([{ id: "comp-1", name: "甲公司", unifiedSocialCreditCode: "91110000123456789A" }]) },
        fileObject: { findUnique: jest.fn().mockResolvedValue({ id: "file-1", uploadedByUserId: "fin-1", storageStatus: "active", contentSha256: "sha-1" }) },
        contractBankVerificationRequest: {
          findUnique: jest.fn().mockImplementation(async () => row),
          findUniqueOrThrow: jest.fn().mockImplementation(async () => row),
          findMany: jest.fn().mockImplementation(async () => [row]),
          count: jest.fn().mockImplementation(async ({ where }: { where?: { status?: { in?: string[] } } }) => {
            if (where?.status?.in) return where.status.in.includes(row.status) ? 1 : 0;
            return 1;
          }),
          update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
            row = { ...row, ...data } as typeof row;
            return row;
          })
        }
      };
      const prisma = { $transaction: jest.fn().mockImplementation(cb => cb(tx)) };
      const visibility = {
        visibleProjectIdsInTransaction: jest.fn().mockResolvedValue(["proj-1"]),
        effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(new Map([["proj-1", ["finance_staff"]]]))
      };
      const audit = { record: jest.fn().mockImplementation(async (_t: unknown, a: Record<string, unknown>) => audits.push(a)) };
      const notifications = { queue: jest.fn().mockResolvedValue(undefined), afterCommit: jest.fn() };
      const service = new ContractBankVerificationService(prisma as never, visibility as never, {} as never, audit as never, notifications as never);
      return { service, tx, audits, notifications };
    }

    it("withdraws to draft releasing active bank identity check, edits, resubmits, abandons, and enforces 403/409", async () => {
      const f = fixture("pending_confirm");
      const withdrawn = await f.service.withdraw("fin-1", "bv-1", { reason: "流水号写错" });
      expect(withdrawn).toEqual({ id: "bv-1", status: "draft" });
      expect(f.audits.some(a => a.action === "contract.bank_verification.withdraw")).toBe(true);

      // Unique index check ignores draft rows so resubmit succeeds cleanly
      const edited = await f.service.updateDraft("fin-1", "bv-1", { bankReference: "REF-002", reason: "修正流水号" });
      expect(edited).toEqual({ id: "bv-1", status: "draft" });

      const resubmitted = await f.service.resubmitDraft("fin-1", "bv-1", {});
      expect(resubmitted).toEqual({ id: "bv-1", status: "pending_confirm" });
      expect(f.notifications.queue).toHaveBeenCalled();

      await f.service.withdraw("fin-1", "bv-1", {});
      const abandoned = await f.service.abandonDraft("fin-1", "bv-1", { reason: "不再核验" });
      expect(abandoned).toEqual({ id: "bv-1", status: "abandoned" });

      await expect(fixture("pending_confirm").service.withdraw("other-fin", "bv-1", {})).rejects.toBeInstanceOf(ForbiddenException);
      await expect(fixture("confirmed").service.withdraw("fin-1", "bv-1", {})).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe("F5-3 ContractProxyExecutionService", () => {
    function fixture(status: "pending_confirm" | "confirmed" = "pending_confirm") {
      let row = {
        id: "px-1",
        projectId: "proj-1",
        sourceRef: "settlement:s1",
        entryKind: "payment",
        originalId: null,
        amountCents: 10000n,
        occurredAt: new Date("2026-12-10T00:00:00.000Z"),
        actualPayerKey: "participating_company:c1",
        bankReference: "BK-001",
        evidenceFileId: "file-1",
        evidenceSha256: "sha-1",
        reason: "原代付说明",
        status,
        recordedByUserId: "acc-1",
        frozenSource: {},
        createdAt: new Date("2026-12-20T00:00:00.000Z")
      };
      const audits: Array<Record<string, unknown>> = [];
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: "locked" }]),
        contractProxyExecution: {
          findUnique: jest.fn().mockImplementation(async () => row),
          findUniqueOrThrow: jest.fn().mockImplementation(async () => row),
          update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
            row = { ...row, ...data } as typeof row;
            return row;
          })
        }
      };
      const prisma = { $transaction: jest.fn().mockImplementation(cb => cb(tx)) };
      const funding = { lockFundingContext: jest.fn().mockResolvedValue(undefined) };
      const audit = { record: jest.fn().mockImplementation(async (_t: unknown, a: Record<string, unknown>) => audits.push(a)) };
      const service = new ContractProxyExecutionService(prisma as never, {} as never, {} as never, audit as never, {} as never, funding as never);
      return { service, audits, funding };
    }

    it("withdraws pending_confirm to draft, abandons draft, and enforces 403/409", async () => {
      const f = fixture("pending_confirm");
      expect(await f.service.withdraw("acc-1", "px-1", { reason: "金额需调整" })).toEqual({ id: "px-1", status: "draft" });
      expect(f.funding.lockFundingContext).toHaveBeenCalled();
      expect(f.audits.some(a => a.action === "contract.proxy_execution.withdraw")).toBe(true);

      expect(await f.service.abandonDraft("acc-1", "px-1", { reason: "作废" })).toEqual({ id: "px-1", status: "abandoned" });
      expect(f.audits.some(a => a.action === "contract.proxy_execution.abandon_draft")).toBe(true);

      await expect(fixture("pending_confirm").service.withdraw("other-acc", "px-1", {})).rejects.toBeInstanceOf(ForbiddenException);
      await expect(fixture("confirmed").service.withdraw("acc-1", "px-1", {})).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe("F5-4 UpwardContractAmountService", () => {
    function fixture(status: "pending_confirm" | "confirmed" = "pending_confirm") {
      let row = {
        id: "ua-1",
        projectId: "proj-1",
        contractId: "aff-c1",
        supersedesId: null as string | null,
        amountNature: "fixed",
        amountCents: 200000n as bigint | null,
        effectiveAt: new Date("2026-12-15T00:00:00.000Z"),
        reason: "原金额修订",
        evidenceFileId: "file-1",
        evidenceSha256: "sha-1",
        status,
        recordedByUserId: "cs-1",
        idempotencyKey: "idem-ua-1",
        requestFingerprint: "fp-1",
        createdAt: new Date("2026-12-20T00:00:00.000Z")
      };
      const audits: Array<Record<string, unknown>> = [];
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: "locked" }]),
        userPosition: { findMany: jest.fn().mockResolvedValue([]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([{ positionKey: "contract_staff" }]) },
        projectAffiliateCompanyContract: {
          findFirst: jest.fn().mockResolvedValue({
            id: "aff-c1",
            projectId: "proj-1",
            status: "confirmed",
            signedAt: new Date("2026-01-01T00:00:00.000Z")
          }),
          findMany: jest.fn().mockResolvedValue([])
        },
        fileObject: {
          findUnique: jest.fn().mockResolvedValue({
            id: "file-1",
            uploadedByUserId: "cs-1",
            storageStatus: "active",
            contentSha256: "sha-1"
          })
        },
        upwardContractAmountRevision: {
          findUnique: jest.fn().mockImplementation(async () => row),
          findUniqueOrThrow: jest.fn().mockImplementation(async () => row),
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockImplementation(async () => [row]),
          count: jest.fn().mockImplementation(async ({ where }: { where: { status?: string } }) =>
            where.status === row.status ? 1 : 0
          ),
          update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
            row = { ...row, ...data } as typeof row;
            return row;
          })
        }
      };
      const prisma = { $transaction: jest.fn().mockImplementation(cb => cb(tx)) };
      const visibility = {
        visibleProjectIdsInTransaction: jest.fn().mockResolvedValue(["proj-1"]),
        effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(new Map([["proj-1", ["contract_staff"]]]))
      };
      const audit = { record: jest.fn().mockImplementation(async (_t: unknown, a: Record<string, unknown>) => audits.push(a)) };
      const notifications = { queue: jest.fn().mockResolvedValue(undefined), afterCommit: jest.fn() };
      const service = new UpwardContractAmountService(prisma as never, visibility as never, {} as never, audit as never, notifications as never);
      return { service, audits, notifications };
    }

    it("withdraws to draft, edits, resubmits, abandons, and enforces 403/409", async () => {
      const f = fixture("pending_confirm");
      expect(await f.service.withdraw("cs-1", "ua-1", { reason: "修订金额有误" })).toEqual({ id: "ua-1", status: "draft" });
      expect(f.audits.some(a => a.action === "contract.upward_amount.withdraw")).toBe(true);

      expect(await f.service.updateDraft("cs-1", "ua-1", { amountCents: "300000", reason: "更新为3000元" })).toEqual({ id: "ua-1", status: "draft" });
      expect(await f.service.resubmitDraft("cs-1", "ua-1", {})).toEqual({ id: "ua-1", status: "pending_confirm" });
      expect(f.notifications.queue).toHaveBeenCalled();

      await f.service.withdraw("cs-1", "ua-1", {});
      expect(await f.service.abandonDraft("cs-1", "ua-1", { reason: "放弃" })).toEqual({ id: "ua-1", status: "abandoned" });

      await expect(fixture("pending_confirm").service.withdraw("other-cs", "ua-1", {})).rejects.toBeInstanceOf(ForbiddenException);
      await expect(fixture("confirmed").service.withdraw("cs-1", "ua-1", {})).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe("F5-5 UpwardReceiptMatchService", () => {
    function fixture(status: "pending_confirm" | "confirmed" = "pending_confirm") {
      let row = {
        id: "rm-1",
        projectId: "proj-1",
        receiptFactId: "rf-1",
        settlementLedgerId: "sl-1",
        originalId: null,
        amountCents: 10000n,
        occurredAt: new Date("2026-12-15T00:00:00.000Z"),
        reason: "原核销说明",
        frozenSource: {},
        status,
        recordedByUserId: "fin-1",
        idempotencyKey: "idem-rm-1",
        requestFingerprint: "fp-1",
        createdAt: new Date("2026-12-20T00:00:00.000Z")
      };
      const audits: Array<Record<string, unknown>> = [];
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: "locked" }]),
        upwardReceiptMatch: {
          findUnique: jest.fn().mockImplementation(async () => row),
          findUniqueOrThrow: jest.fn().mockImplementation(async () => row),
          update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
            row = { ...row, ...data } as typeof row;
            return row;
          })
        }
      };
      const prisma = { $transaction: jest.fn().mockImplementation(cb => cb(tx)) };
      const audit = { record: jest.fn().mockImplementation(async (_t: unknown, a: Record<string, unknown>) => audits.push(a)) };
      const service = new UpwardReceiptMatchService(prisma as never, {} as never, {} as never, audit as never, {} as never);
      return { service, audits };
    }

    it("withdraws to draft, abandons draft, and enforces 403/409", async () => {
      const f = fixture("pending_confirm");
      expect(await f.service.withdraw("fin-1", "rm-1", { reason: "选错结算" })).toEqual({ id: "rm-1", status: "draft" });
      expect(f.audits.some(a => a.action === "contract.receipt_match.withdraw")).toBe(true);

      expect(await f.service.abandonDraft("fin-1", "rm-1", { reason: "取消核销" })).toEqual({ id: "rm-1", status: "abandoned" });
      expect(f.audits.some(a => a.action === "contract.receipt_match.abandon_draft")).toBe(true);

      await expect(fixture("pending_confirm").service.withdraw("other-fin", "rm-1", {})).rejects.toBeInstanceOf(ForbiddenException);
      await expect(fixture("confirmed").service.withdraw("fin-1", "rm-1", {})).rejects.toBeInstanceOf(ConflictException);
    });
  });
});
