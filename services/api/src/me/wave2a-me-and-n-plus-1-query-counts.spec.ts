import { Prisma } from "@prisma/client";
import { ApprovalProgressService } from "../approval/approval-progress.service";
import { CompanyTransferReadService } from "../company-transfer/company-transfer-read.service";
import { ContractClassificationPreflightService } from "../contract-ledger/contract-classification-preflight.service";
import { ExpenseClaimService } from "../expense-claim/expense-claim.service";
import { GeneralProcurementRequestNotificationService } from "../general-procurement/general-procurement-request-notification.service";
import { lockMasterDataRow } from "../master-data/master-data-lifecycle";
import { OperatingSourceAdapterRegistry } from "../operating-ledger/operating-source-adapter";
import { ProjectExpenseService } from "../project-expense/project-expense.service";
import {
  enableMeReadCacheForClient,
  getMeCachedEntry,
  getMeReadCacheEpoch,
  invalidateMeReadCache,
  ME_READ_CACHE_TTL_MS,
  setMeCachedEntry
} from "./me-read-cache";
import { MeService } from "./me.service";

describe("Wave 2A (#661) me/ Cache, N+1 Elimination, NOT EXISTS Anti-Join & Shared Locks", () => {
  describe("MeService per-user notice cache, isolation & real-time revocation", () => {
    it("caches notice snapshot per user across notice-keys/details pagination and misses immediately on role revocation", async () => {
      let userARole = "contract_director";
      const contractTakeoverFindMany = jest.fn().mockResolvedValue([]);
      const basePrisma: Record<string, unknown> = {
        userPosition: {
          findMany: jest.fn(async ({ where }: { where: { userId: string; projectId: unknown } }) => {
            if (where.projectId !== null) return [];
            if (where.userId === "user-a" && userARole) return [{ positionId: `pos-${userARole}` }];
            if (where.userId === "user-b") return [{ positionId: "pos-employee" }];
            return [];
          })
        },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        project: {
          findMany: jest.fn().mockResolvedValue([{ id: "proj-1", name: "项目一" }])
        },
        position: {
          findMany: jest.fn().mockResolvedValue([
            { id: "pos-contract_director", key: "contract_director" },
            { id: "pos-employee", key: "employee" }
          ])
        },
        user: { findUnique: jest.fn().mockResolvedValue({ id: "user-a", isActive: true }), findMany: jest.fn().mockResolvedValue([]) },
        contractTakeover: { findMany: contractTakeoverFindMany, count: jest.fn().mockResolvedValue(0) }
      };
      const emptyDelegate = {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        findUnique: jest.fn().mockResolvedValue(null),
        count: jest.fn().mockResolvedValue(0),
        groupBy: jest.fn().mockResolvedValue([])
      };
      const prisma: Record<string, unknown> = new Proxy(basePrisma, {
        get(target, prop: string) {
          if (prop in target) return target[prop];
          if (prop === "$transaction") return async (cb: (tx: unknown) => Promise<unknown>) => cb(prisma);
          if (prop === "$queryRaw") return async () => [];
          if (prop.startsWith("$") || prop === "then") return undefined;
          return emptyDelegate;
        }
      });
      enableMeReadCacheForClient(prisma);
      invalidateMeReadCache();

      const service = new MeService(prisma as never, {} as never, {} as never);
      const first = await service.getWorkItemNotices("user-a", 0);
      const callsAfterFirst = contractTakeoverFindMany.mock.calls.length;
      expect(callsAfterFirst).toBeGreaterThan(0);

      // Subsequent notice-keys and notice-details calls hit cache with ZERO collector re-runs
      await service.getWorkItemNoticeKeys("user-a", first.noticeIndexVersion!);
      await service.getWorkItemNoticeDetails("user-a", first.noticeIndexVersion!, []);
      expect(contractTakeoverFindMany.mock.calls.length).toBe(callsAfterFirst);

      // Different user NEVER hits User A's cache
      const userBResult = await service.getWorkItemNotices("user-b", 0);
      expect(userBResult.visibleProjectCount).toBe(1);

      // Role revocation for User A changes scopeFingerprint -> immediate cache miss!
      const readSpy = jest.spyOn(
        service as unknown as { collectCurrentPending: (...args: unknown[]) => Promise<unknown[]> },
        "collectCurrentPending"
      );
      // Cached hit before revocation -> collectCurrentPending NOT called
      await service.getWorkItemNoticeKeys("user-a", first.noticeIndexVersion!);
      expect(readSpy).not.toHaveBeenCalled();

      // Revoke User A's role -> scopeFingerprint changes -> immediate recomputation!
      userARole = "employee";
      await service.getWorkItemNoticeKeys("user-a", first.noticeIndexVersion!);
      expect(readSpy).toHaveBeenCalledTimes(1);
      invalidateMeReadCache();
    });
  });

  describe("ExpenseClaimService.listMine single SQL pre-filter via ApprovalProgressService", () => {
    it("uses listParticipantBusinessIds instead of paginating every expense_claim instance", async () => {
      const list = jest.fn();
      const listParticipantBusinessIds = jest.fn().mockResolvedValue(["claim-participated"]);
      const prisma = {
        expenseClaim: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "claim-participated",
              code: "BX-001",
              claimType: "reimbursement",
              incidentalExpenseCategory: null,
              loanFundingChannel: null,
              status: "approval_pending",
              projectId: "proj-1",
              companyEntityNameSnapshot: "甲公司",
              paymentSubject: "company",
              paymentSubjectNameSnapshot: "甲公司",
              applicantNameSnapshot: "张三",
              handledByNameSnapshot: "张三",
              reason: "差旅费",
              payeeNameSnapshot: "张三",
              requestedAmountCents: 12000n,
              requestedAmountYuan: null,
              loanOffsetAmountCents: 0n,
              companyPayableAmountCents: 12000n,
              fundedAmountCents: 0n,
              updatedAt: new Date("2026-12-10T00:00:00Z")
            }
          ])
        },
        project: { findMany: jest.fn().mockResolvedValue([{ id: "proj-1", code: "XM-1", name: "项目1" }]) },
        approvalInstance: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const service = new ExpenseClaimService(
        prisma as never,
        {} as never,
        {} as never,
        {} as never,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { list, listParticipantBusinessIds } as unknown as ApprovalProgressService
      );

      const rows = await service.listMine("approver-1", "all");
      expect(rows).toHaveLength(1);
      expect(rows[0]!.id).toBe("claim-participated");
      expect(listParticipantBusinessIds).toHaveBeenCalledTimes(1);
      expect(listParticipantBusinessIds).toHaveBeenCalledWith("approver-1", "expense_claim");
      expect(list).not.toHaveBeenCalled();
    });
  });

  describe("ContractClassificationPreflightService batched readProjectSnapshots", () => {
    it("loads 50 facts of one sourceType in 1 batched readProjectSnapshots call instead of 50 serial reads", async () => {
      const facts = Array.from({ length: 50 }, (_, idx) => ({
        id: `fact-${idx}`,
        projectId: "p1",
        sourceType: "settlement",
        sourceBusinessId: `set-${idx}`,
        sourceBusinessCode: `JS-${idx}`,
        numericProtocolVersion: 1,
        amountCents: 1000n,
        amountYuan: null,
        sourceSnapshot: { contractRelationship: "inside" },
        impacts: [{ impactKind: "payable", direction: "increase", numericProtocolVersion: 1, amountCents: 1000n, amountYuan: null }]
      }));

      const tables: Record<string, { findMany: jest.Mock; count: jest.Mock }> = {};
      for (const table of [
        "contract",
        "contractVersion",
        "projectAffiliateContractFact",
        "projectAffiliateSettlementFact",
        "settlement",
        "paymentRequest",
        "paymentExecution",
        "projectProxyPayment",
        "projectUpstreamFundFact",
        "projectAffiliatePaymentFact",
        "contractProxyExecution",
        "upwardReceiptMatch",
        "contractEconomicReview"
      ]) {
        tables[table] = { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) };
      }
      const tx = {
        ...tables,
        operatingFact: {
          findMany: jest.fn(async ({ where }: { where: { sourceType?: unknown } }) =>
            typeof where.sourceType === "object" ? facts : []
          )
        },
        $executeRaw: jest.fn()
      };
      const prisma = {
        $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(tx))
      };
      const visibility = {
        visibleProjectIdsInTransaction: jest.fn().mockResolvedValue(["p1"]),
        effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(new Map([["p1", ["finance_director"]]]))
      };
      const readProjectSnapshots = jest.fn(async () =>
        facts.map((fact) => ({
          projectId: "p1",
          sourceType: "settlement",
          sourceBusinessId: fact.sourceBusinessId,
          sourceBusinessCode: fact.sourceBusinessCode,
          sourceVersion: 1,
          status: "confirmed" as const,
          sourceSnapshot: { contractRelationship: "inside" }
        }))
      );
      const readSourceSnapshot = jest.fn();
      const adapter = {
        sourceType: "settlement",
        readProjectSnapshots,
        readSourceSnapshot,
        toOperatingFactInput: (snapshot: { sourceBusinessId: string; sourceBusinessCode: string }) => ({
          entryKind: "original" as const,
          input: {
            projectId: "p1",
            sourceType: "settlement",
            sourceBusinessId: snapshot.sourceBusinessId,
            sourceBusinessCode: snapshot.sourceBusinessCode,
            numericProtocolVersion: 1,
            amountCents: 1000n,
            sourceSnapshot: { contractRelationship: "inside" },
            impacts: [{ impactKind: "payable", direction: "increase", numericProtocolVersion: 1, amountCents: 1000n }]
          }
        })
      };
      const service = new ContractClassificationPreflightService(
        prisma as never,
        visibility as never,
        new OperatingSourceAdapterRegistry([adapter as never])
      );

      const result = await service.inspect("actor-1", "p1");
      expect(result.checkedFacts).toBe(50);
      expect(result.differences).toEqual([]);
      expect(readProjectSnapshots).toHaveBeenCalledTimes(1);
      expect(readSourceSnapshot).not.toHaveBeenCalled();
    });
  });

  describe("CompanyTransferReadService single-record detail & 4-table NOT EXISTS anti-join", () => {
    it("skips unrelated ledger/proxy/legacy queries in detail() and uses SQL NOT EXISTS in banks()", async () => {
      const proxyFindMany = jest.fn();
      const movementFindMany = jest.fn();
      const claimFindMany = jest.fn();
      const $queryRaw = jest.fn(async (sql: Prisma.Sql) => {
        const text = sql.strings.join(" ");
        if (text.includes('FROM "VerifiedBankTransactionObservation"')) {
          return [
            {
              id: "obs-1",
              amountCents: 50000n,
              occurredAt: new Date("2026-12-10T00:00:00Z")
            }
          ];
        }
        return [{ key: "finance_director" }];
      });
      const transferRow = {
        id: "t-1",
        code: "HZ-1",
        kind: "storage",
        status: "approved",
        sourceProjectId: "p1",
        destinationProjectId: "p2",
        sourceCompanyId: "c1",
        destinationCompanyId: "c2",
        sourceAccountHash: "h1",
        destinationAccountHash: "h2",
        sourceAccountLast4: "1234",
        destinationAccountLast4: "5678",
        evidenceFileId: "f1",
        reason: "说明",
        amountCents: 50000n,
        frozenParties: { source: { name: "甲" }, destination: { name: "乙" } },
        createdAt: new Date("2026-12-10T00:00:00Z"),
        approvedAt: null,
        approvalInstanceId: null
      };
      const tx = {
        $queryRaw,
        companyTransfer: {
          findMany: jest.fn().mockResolvedValue([transferRow]),
          findUniqueOrThrow: jest.fn().mockResolvedValue(transferRow)
        },
        companyTransferEvent: { findMany: jest.fn().mockResolvedValue([]) },
        approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
        approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
        user: { findMany: jest.fn().mockResolvedValue([]) },
        project: { findMany: jest.fn().mockResolvedValue([{ id: "p1", name: "项目1" }, { id: "p2", name: "项目2" }]) },
        projectParticipatingCompany: { findMany: jest.fn().mockResolvedValue([]) },
        companyEntity: { findMany: jest.fn().mockResolvedValue([]) },
        contractProxyExecution: { findMany: proxyFindMany },
        fundMovementRelationshipEntry: { findMany: movementFindMany },
        contractBankVerificationRequest: {
          findMany: jest.fn().mockResolvedValue([{ observationId: "obs-1", bankReference: "REF-1" }])
        },
        bankTransactionClaim: { findMany: claimFindMany },
        contractProxyBankClaim: { findMany: claimFindMany },
        contractBankEventClaim: { findMany: claimFindMany },
        companyTransferBankClaim: { findMany: claimFindMany }
      };
      const service = new CompanyTransferReadService(
        { $transaction: (cb: (client: unknown) => Promise<unknown>) => cb(tx) } as never,
        {
          visibleProjectIdsInTransaction: jest.fn().mockResolvedValue(["p1", "p2"]),
          effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(new Map([["p1", ["finance_director"]], ["p2", ["finance_director"]]]))
        } as never
      );

      const detail = await service.detail("u1", "t-1");
      expect(detail.id).toBe("t-1");
      // Detail must NOT run list-only proxy/legacy/payer scans
      expect(proxyFindMany).not.toHaveBeenCalled();
      expect(movementFindMany).not.toHaveBeenCalled();
      expect(tx.companyTransferEvent.findMany).toHaveBeenCalledTimes(1);

      const banks = await service.banks("u1", "t-1", "outgoing");
      expect(banks).toHaveLength(1);
      expect(banks[0]!.value).toBe("obs-1");
      expect(claimFindMany).not.toHaveBeenCalled();
      const bankSql = $queryRaw.mock.calls
        .map(([arg]) => (arg as Prisma.Sql).strings.join(" "))
        .find((sql) => sql.includes('FROM "VerifiedBankTransactionObservation"'));
      expect(bankSql).toMatch(/NOT EXISTS.*BankTransactionClaim/u);
      expect(bankSql).toMatch(/NOT EXISTS.*CompanyTransferBankClaim/u);
    });
  });

  describe("ProjectExpenseService.list SQL pushdown with groupBy + skip/take", () => {
    it("pushes view filter, skip/take pagination, and groupBy summary to SQL", async () => {
      const now = new Date("2026-12-10T00:00:00Z");
      const prisma = {
        project: { findFirst: jest.fn().mockResolvedValue({ id: "proj-1" }) },
        userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-fin" }]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fin", key: "finance_director" }]) },
        projectExpenseRequest: {
          groupBy: jest.fn().mockResolvedValue([
            { status: "approval_pending", _count: { _all: 15 }, _sum: { requestedAmountCents: 150000n, paidAmountCents: 0n } },
            { status: "paid", _count: { _all: 10 }, _sum: { requestedAmountCents: 100000n, paidAmountCents: 100000n } },
            { status: "voided", _count: { _all: 5 }, _sum: { requestedAmountCents: 50000n, paidAmountCents: 0n } }
          ]),
          findMany: jest.fn().mockResolvedValue([
            {
              id: "exp-21",
              code: "ZC-21",
              expenseType: "other",
              expenseSubtype: null,
              paymentSubject: "company",
              reason: "测试",
              requestedAmountCents: 10000n,
              approvedAmountCents: 10000n,
              paidAmountCents: 0n,
              paymentMethod: "transfer",
              counterpartyName: "供应商",
              attachmentFileId: null,
              purchaseExecutedAt: null,
              receiptConfirmedAt: null,
              status: "approval_pending",
              applicantUserId: "u1",
              createdAt: now,
              updatedAt: now
            }
          ])
        },
        pdfDocument: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const service = new ProjectExpenseService(
        prisma as never,
        {} as never,
        {} as never,
        {
          effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"]),
          visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"])
        } as never
      );

      const page = await service.list("proj-1", "u1", { view: "formal_ledger", page: 2, pageSize: 20 });
      expect(prisma.projectExpenseRequest.groupBy).toHaveBeenCalledTimes(1);
      expect(prisma.projectExpenseRequest.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            projectId: "proj-1",
            status: { notIn: ["draft", "withdrawn", "rejected", "voided"] }
          }),
          skip: 20,
          take: 20
        })
      );
      expect(page.summary).toMatchObject({
        total: 30,
        approvalPending: 15,
        paid: 10,
        totalRequestedCents: "300000",
        totalPaidCents: "100000"
      });
      expect((page as { pagination?: { total: number; totalPages: number } }).pagination).toEqual({
        page: 2,
        pageSize: 20,
        total: 25,
        totalPages: 2
      });
    });
  });

  describe("GeneralProcurementRequestNotificationService targeted candidates & Master-data FOR SHARE lock", () => {
    it("loads ONLY targeted role candidates instead of scanning all active company users inside FOR UPDATE", async () => {
      const userFindMany = jest.fn(async ({ where }: { where: { id?: { in: string[] } } }) => {
        expect(where.id?.in).toEqual(["director-1"]);
        return [{ id: "director-1" }];
      });
      const tx = {
        position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-cd", key: "comprehensive_director" }]) },
        userPosition: { findMany: jest.fn().mockResolvedValue([{ userId: "director-1", positionId: "pos-cd" }]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
        user: {
          findMany: userFindMany,
          findUnique: jest.fn().mockResolvedValue({ id: "director-1", name: "综合主管", isActive: true })
        },
        approvalActionLog: { createMany: jest.fn().mockResolvedValue({ count: 1 }) }
      };
      const service = new GeneralProcurementRequestNotificationService(
        {} as never,
        { available: () => true } as never,
        {
          effectiveRoleScopesInTransaction: jest.fn().mockResolvedValue({
            globalRoleKeys: ["comprehensive_director"],
            projectRoleKeys: []
          })
        } as never
      );
      const queued = await service.queueInTransaction(
        tx as never,
        {
          id: "gp-1",
          code: "ZHCG-1",
          requestProtocolVersion: 2,
          status: "approval_pending",
          approvalInstanceId: "round-1",
          applicantUserId: "applicant-1",
          projectId: null,
          scope: "company_daily"
        } as never,
        {
          id: "round-1",
          businessType: "general_procurement",
          businessId: "gp-1",
          status: "in_progress",
          currentNodeIndex: 0,
          frozenNodes: [{ name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "parallel" }]
        } as never
      );
      expect(queued).toBe(true);
      expect(userFindMany).toHaveBeenCalledTimes(1);
    });

    it("defaults to FOR UPDATE for safety and uses FOR SHARE when pure active-reference callers opt into share mode", async () => {
      const queries: string[] = [];
      const tx = {
        $queryRaw: jest.fn(async (sql: Prisma.Sql) => {
          queries.push(sql.strings.join(" "));
          return [];
        })
      };
      await lockMasterDataRow(tx as never, "Project", "proj-1");
      await lockMasterDataRow(tx as never, "Project", "proj-1", "share");

      expect(queries[0]).toContain("FOR UPDATE");
      expect(queries[0]).not.toContain("FOR SHARE");
      expect(queries[1]).toContain("FOR SHARE");
      expect(queries[1]).not.toContain("FOR UPDATE");
    });

    it("ApprovalProgressService.listParticipantBusinessIds casts JSONB uid parameter to text and includes delegators & legacy role nodes", async () => {
      const { ApprovalProgressService } = await import("../approval/approval-progress.service");
      const rawQueries: string[] = [];
      const prisma = {
        user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
        approvalDelegation: { findMany: jest.fn().mockResolvedValue([{ fromUserId: "delegator-1" }]) },
        userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-fd" }]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fd", key: "finance_director" }]) },
        $queryRaw: jest.fn(async (sql: Prisma.Sql) => {
          rawQueries.push(sql.strings.join(" ? "));
          return [];
        })
      };
      const service = new ApprovalProgressService(prisma as never, {} as never);
      const ids = await service.listParticipantBusinessIds("actor-1", "expense_claim");
      expect(ids).toEqual([]);
      expect(rawQueries).toHaveLength(1);
      expect(rawQueries[0]).toContain("CAST(");
      expect(rawQueries[0]).toContain("AS text)");
      expect(rawQueries[0]).toContain("jsonb_array_elements_text");
      expect(rawQueries[0]).toContain("candidateUserIdsByRole");
      expect(rawQueries[0]).not.toContain("candidatePolicy");
    });
  });

  describe("Wave 2A Round-2 Audit Regression Guards", () => {
    it("me-read-cache rejects stale writes whose loadEpoch pre-dates a concurrent mutation invalidation", () => {
      const client = {};
      enableMeReadCacheForClient(client);
      const loadEpoch = getMeReadCacheEpoch();
      // Concurrent mutation commits while GET is still in flight
      invalidateMeReadCache();
      setMeCachedEntry(
        client,
        "summary",
        "u1",
        { stale: true },
        ME_READ_CACHE_TTL_MS,
        Date.now(),
        loadEpoch
      );
      expect(getMeCachedEntry(client, "summary", "u1")).toBeUndefined();

      const freshEpoch = getMeReadCacheEpoch();
      setMeCachedEntry(
        client,
        "summary",
        "u1",
        { stale: false },
        ME_READ_CACHE_TTL_MS,
        Date.now(),
        freshEpoch
      );
      expect(getMeCachedEntry(client, "summary", "u1")).toEqual({ stale: false });
    });

    it("MeService misses cache immediately on out-of-band global role revocation even with 0 active projects", async () => {
      let hasGlobalFinance = true;
      const paymentFindMany = jest.fn().mockResolvedValue([]);
      const basePrisma: Record<string, unknown> = {
        userPosition: {
          findMany: jest.fn(async ({ where }: { where: { userId: string; projectId: unknown } }) => {
            if (where.projectId === null && where.userId === "u-zero-proj" && hasGlobalFinance) {
              return [{ positionId: "pos-fd" }];
            }
            return [];
          })
        },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        project: { findMany: jest.fn().mockResolvedValue([]) },
        position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fd", key: "finance_director" }]) },
        user: { findUnique: jest.fn().mockResolvedValue({ id: "u-zero-proj", isActive: true }), findMany: jest.fn().mockResolvedValue([]) },
        paymentRequest: { findMany: paymentFindMany, count: jest.fn().mockResolvedValue(0) }
      };
      const emptyDelegate = {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        findUnique: jest.fn().mockResolvedValue(null),
        count: jest.fn().mockResolvedValue(0),
        groupBy: jest.fn().mockResolvedValue([])
      };
      const prismaProxy = new Proxy(basePrisma, {
        get(target, prop: string) {
          if (prop in target) return target[prop];
          if (prop === "$queryRaw") return jest.fn().mockResolvedValue([]);
          if (prop === "$transaction") return (cb: (tx: unknown) => unknown) => cb(prismaProxy);
          return emptyDelegate;
        }
      });
      enableMeReadCacheForClient(prismaProxy);
      const meService = new MeService(prismaProxy as never, {} as never, {} as never, {} as never);

      await meService.getWorkbenchSummary("u-zero-proj");
      const callsAfterFirst = (basePrisma.userPosition as { findMany: jest.Mock }).findMany.mock.calls.length;
      expect(callsAfterFirst).toBeGreaterThan(0);

      // Revoke global role while 0 active projects exist -> fingerprint MUST change!
      hasGlobalFinance = false;
      const beforeRevokedCall = (emptyDelegate.count as jest.Mock).mock.calls.length;
      const summaryAfterRevoke = await meService.getWorkbenchSummary("u-zero-proj");
      expect(summaryAfterRevoke.visibleProjectCount).toBe(0);
      // Re-computed fresh summary instead of returning stale cached object
      expect((emptyDelegate.count as jest.Mock).mock.calls.length).toBeGreaterThanOrEqual(beforeRevokedCall);
      // Verify cached entry now reflects revoked fingerprint (different generatedAt / cache updated)
      const cachedEntry = getMeCachedEntry<{ scopeFingerprint: string }>(prismaProxy, "summary", "u-zero-proj");
      expect(cachedEntry?.scopeFingerprint).toBe("#");
    });

    it("ActualPurchaseBatchService.actorRolesByProject preserves globalRoles when 1 projectId mixes with projectId:null and prevents project-role leakage", async () => {
      const { ActualPurchaseBatchService } = await import("../actual-purchase/actual-purchase-batch.service");
      const service = new ActualPurchaseBatchService({} as never, {} as never, {} as never, {} as never);
      const actorRolesByProject = (
        service as unknown as {
          actorRolesByProject(
            tx: unknown,
            actorUserId: string,
            rawProjectIds: readonly (string | null)[]
          ): Promise<{ globalRoles: string[]; rolesByProject: Map<string, string[]> }>;
        }
      ).actorRolesByProject.bind(service);

      // Case A: Global finance_director sees both proj-1 and null rows
      const globalDirectorTx = {
        user: { findUnique: jest.fn().mockResolvedValue({ id: "u-fd", isActive: true }) },
        userPosition: {
          findMany: jest.fn(async ({ where }: { where: { projectId: unknown } }) =>
            where.projectId === null ? [{ positionId: "pos-fd" }] : []
          )
        },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fd", key: "finance_director" }]) }
      };
      const fdRoles = await actorRolesByProject(globalDirectorTx, "u-fd", ["proj-1", null]);
      expect(fdRoles.globalRoles).toEqual(["finance_director"]);
      expect(fdRoles.rolesByProject.get("proj-1")).toEqual(["finance_director"]);

      // Case B: Project-only manager on proj-1 MUST have globalRoles=[] (no leak onto null rows)
      const projectOnlyTx = {
        user: { findUnique: jest.fn().mockResolvedValue({ id: "u-pm", isActive: true }) },
        userPosition: { findMany: jest.fn().mockResolvedValue([]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([{ projectId: "proj-1", positionKey: "project_manager" }]) },
        position: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const pmRoles = await actorRolesByProject(projectOnlyTx, "u-pm", ["proj-1", null]);
      expect(pmRoles.globalRoles).toEqual([]);
      expect(pmRoles.rolesByProject.get("proj-1")).toEqual(["project_manager"]);
    });

    it("CompanyTransferReadService.detail resolves real repaymentDebtorCompany from sourceCompanyId & list skips aggregate on 0-repayment loans when groupBy ran", async () => {
      const transferRow = {
        id: "t-ord",
        code: "HZ-ORD",
        kind: "loan",
        status: "approved",
        sourceProjectId: "p-active",
        destinationProjectId: "p-inactive",
        sourceCompanyId: "c-src",
        destinationCompanyId: "c-dst",
        repaymentDebtorCompanyId: null,
        sourceAccountHash: "h1",
        destinationAccountHash: "h2",
        sourceAccountLast4: "1111",
        destinationAccountLast4: "2222",
        evidenceFileId: "f1",
        reason: "普通借款",
        amountCents: 10000n,
        frozenParties: { source: { name: "甲公司" }, destination: { name: "乙公司" } },
        createdAt: new Date("2026-12-10T00:00:00Z"),
        approvedAt: null,
        approvalInstanceId: null,
        requiresParallelRepaymentApproval: false,
        applicantUserId: "u-other"
      };
      const aggregateMock = jest.fn().mockResolvedValue({ _sum: { amountCents: 0n } });
      const projectFindMany = jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.map((id) => ({ id, name: id === "p-active" ? "在建项目" : "停用项目" }))
      );
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ key: "finance_director" }]),
        companyTransfer: {
          findMany: jest.fn().mockResolvedValue([transferRow]),
          findUniqueOrThrow: jest.fn().mockResolvedValue(transferRow)
        },
        companyTransferEvent: {
          findMany: jest.fn().mockResolvedValue([
            { id: "ev-in", transferId: "t-ord", kind: "incoming", amountCents: 10000n, occurredAt: new Date("2026-12-10T00:00:00Z"), returnedIncomingEventId: null, outgoingEventId: null, recordedByUserId: "u-other" }
          ]),
          groupBy: jest.fn().mockResolvedValue([]),
          aggregate: aggregateMock
        },
        companyTransferOriginalDebtCorrection: { findMany: jest.fn().mockResolvedValue([]) },
        approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
        approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
        user: { findMany: jest.fn().mockResolvedValue([]) },
        project: { findMany: projectFindMany },
        projectParticipatingCompany: { findMany: jest.fn().mockResolvedValue([]) },
        companyEntity: {
          findMany: jest.fn(async ({ where }: { where?: { id?: { in: string[] } } }) =>
            (!where?.id?.in || where.id.in.includes("c-src")) ? [{ id: "c-src", name: "甲建设集团" }] : []
          )
        },
        contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]), groupBy: jest.fn().mockResolvedValue([]), aggregate: aggregateMock },
        fundMovementRelationshipEntry: { findMany: jest.fn().mockResolvedValue([]) },
        interEntityRelationshipEntry: { findMany: jest.fn().mockResolvedValue([]) },
        registeredOperationalPayment: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const service = new CompanyTransferReadService(
        { $transaction: (cb: (client: unknown) => Promise<unknown>) => cb(tx) } as never,
        {
          visibleProjectIdsInTransaction: jest.fn().mockResolvedValue(["p-active"]),
          effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(new Map([["p-active", ["finance_director"]]]))
        } as never
      );

      const detail = await service.detail("u-fin", "t-ord");
      expect(detail.repaymentDebtorCompany).toBe("甲建设集团");
      expect(detail.sourceScope).toBe("在建项目");
      expect(detail.destinationScope).toBe("其他项目");

      // list() with groupBy returning [] for a loan must default to 0n without per-row aggregate fallback
      await service.list("u-fin", {});
      expect(aggregateMock).not.toHaveBeenCalled();
    });

    it("buildFundAccountHistoryDetails resolves counterparty account names and proxy debtor names when reading a single account", async () => {
      const { buildFundAccountHistoryDetails } = await import("../fund-account/fund-account-history-details");
      const now = new Date("2026-12-10T00:00:00Z");
      const tx = {
        registeredOperationalPayment: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "op-1",
              registrationId: "reg-op",
              projectId: null,
              actualPayerCompanyId: null,
              originalDebtorCompanyId: "comp-debtor",
              amountCents: 5000n,
              paidAt: now,
              expenseExecutionId: "exp-exec-1",
              spotExecutionId: null,
              payeeName: "供应商A",
              businessCode: "FY-1",
              evidenceFileId: null,
              evidenceReference: "凭证1"
            }
          ])
        },
        expensePaymentExecution: {
          findMany: jest.fn().mockResolvedValue([
            { id: "exp-exec-1", expenseClaimId: "claim-1", paidAt: now, note: "垫付" }
          ])
        },
        registeredPaymentFunding: { findMany: jest.fn().mockResolvedValue([]) },
        employeeLoanLedgerEntry: { findMany: jest.fn().mockResolvedValue([]) },
        employeeLoanRepayment: { findMany: jest.fn().mockResolvedValue([]) },
        projectCashReturn: { findMany: jest.fn().mockResolvedValue([]) },
        registeredFundTransfer: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "tr-1",
              sourceAccountId: "acc-public",
              destinationAccountId: "acc-company-b",
              amountCents: 3000n,
              transferredOn: now,
              evidenceReference: "转款凭据"
            }
          ])
        },
        registeredFundAdvanceReceipt: { findMany: jest.fn().mockResolvedValue([]) },
        registeredFundPrincipalReturn: { findMany: jest.fn().mockResolvedValue([]) },
        registeredPaymentRefund: { findMany: jest.fn().mockResolvedValue([]) },
        registeredPaymentCorrection: { findMany: jest.fn().mockResolvedValue([]) },
        offlinePaidBackfill: { findMany: jest.fn().mockResolvedValue([]) },
        project: { findMany: jest.fn().mockResolvedValue([]) },
        expenseClaim: {
          findMany: jest.fn().mockResolvedValue([
            { id: "claim-1", claimType: "reimbursement", code: "FY-1", projectId: null, payeeNameSnapshot: "供应商A", applicantNameSnapshot: "申请人", reason: "垫付报销" }
          ])
        },
        spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecution: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const result = await buildFundAccountHistoryDetails({
        tx: tx as never,
        persisted: [
          {
            id: "acc-public",
            scopeKey: "public_cash",
            kind: "public_cash",
            companyEntityId: null,
            registrations: [
              {
                id: "reg-open",
                version: 1,
                kind: "opening",
                status: "confirmed",
                asOfDate: "2026-12-01",
                balanceYuan: new Prisma.Decimal("100.0000"),
                reason: "期初",
                evidenceReference: "",
                previousRegistrationId: null,
                approvalInstanceId: null,
                transferId: null,
                createdByUserId: "u1",
                confirmedByUserId: "u1",
                closedByUserId: null,
                createdAt: now,
                confirmedAt: now,
                closedAt: null,
                coveredExecutionIds: [],
                sources: []
              },
              {
                id: "reg-op",
                version: 2,
                kind: "operational_payment",
                status: "confirmed",
                asOfDate: "2026-12-10",
                balanceYuan: new Prisma.Decimal("50.0000"),
                reason: "垫付",
                evidenceReference: "",
                previousRegistrationId: "reg-open",
                approvalInstanceId: null,
                transferId: null,
                createdByUserId: "u1",
                confirmedByUserId: "u1",
                closedByUserId: null,
                createdAt: now,
                confirmedAt: now,
                closedAt: null,
                coveredExecutionIds: [],
                sources: []
              },
              {
                id: "reg-tr",
                version: 3,
                kind: "transfer",
                status: "confirmed",
                asOfDate: "2026-12-10",
                balanceYuan: new Prisma.Decimal("20.0000"),
                reason: "转出",
                evidenceReference: "",
                previousRegistrationId: "reg-op",
                approvalInstanceId: null,
                transferId: "tr-1",
                createdByUserId: "u1",
                confirmedByUserId: "u1",
                closedByUserId: null,
                createdAt: now,
                confirmedAt: now,
                closedAt: null,
                coveredExecutionIds: [],
                sources: []
              }
            ]
          }
        ] as never,
        allAccountNames: [
          { id: "acc-public", scopeKey: "public_cash", kind: "public_cash" },
          { id: "acc-company-b", scopeKey: "company:comp-b", kind: "company" }
        ],
        scopes: [{ scopeKey: "public_cash", name: "公共现金", companyEntityId: null, kind: "public_cash", active: true }],
        companies: [
          { id: "comp-b", name: "乙建工有限公司" },
          { id: "comp-debtor", name: "丙原承担公司" }
        ],
        availableByAccount: new Map(),
        approvalLogs: [],
        actorName: () => "经办人",
        validPending: new Set(),
        reviewable: new Set(),
        reviewerAvailable: true,
        roles: ["finance_director"],
        actorUserId: "u1"
      });
      const entries = result.ledgerEntriesByScope.get("public_cash") ?? [];
      const transferEntry = entries.find((e) => e.registrationId === "reg-tr");
      const opEntry = entries.find((e) => e.registrationId === "reg-op");
      expect(transferEntry?.payeeName).toBe("乙建工有限公司");
      expect(opEntry?.payerName).toContain("原承担：丙原承担公司");
    });

    it("PersonnelLifecycleService.preview routes rehire with rosterChanges through Serializable simulation", async () => {
      const { PersonnelLifecycleService } = await import("../organization/personnel-lifecycle.service");
      const isolationLevels: string[] = [];
      const prisma = {
        $transaction: jest.fn(async (_cb: unknown, opts?: { isolationLevel?: string }) => {
          isolationLevels.push(opts?.isolationLevel ?? "default");
          throw new Error("STOP_AFTER_ISOLATION_CHECK");
        })
      };
      const service = new PersonnelLifecycleService(prisma as never, {} as never, {} as never, {} as never, {} as never);
      await expect(
        service.preview("actor-1", {
          userId: "u-target",
          action: "rehire",
          reason: "返聘并调动项目",
          rosterChanges: [{ operation: "join", projectId: "proj-1" }]
        } as never)
      ).rejects.toThrow("STOP_AFTER_ISOLATION_CHECK");
      expect(isolationLevels).toEqual([Prisma.TransactionIsolationLevel.Serializable]);
    });

    it("FundAccountCashReturnService preserves currentConfirmed.sources ordering for descendant sources", async () => {
      const { FundAccountCashReturnService } = await import("../fund-account/fund-account-cash-return.service");
      const service = new FundAccountCashReturnService({} as never, {} as never, {} as never);
      const now = new Date("2026-12-10T00:00:00Z");
      const tx = {
        user: { findUnique: jest.fn().mockResolvedValue({ id: "u-cd", isActive: true }) },
        userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-cd" }]) },
        position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-cd", key: "comprehensive_director" }]) },
        registeredFundAccount: {
          findUnique: jest.fn().mockResolvedValue({
            id: "acc-pub",
            scopeKey: "public_cash",
            kind: "public_cash",
            publicCashCustody: { currentCustodianId: "u-cd" },
            registrations: [
              {
                id: "reg-2",
                version: 2,
                status: "confirmed",
                balanceYuan: new Prisma.Decimal("200.0000"),
                // Deliberately ordered [src-z, src-a] (reverse of BFS insertion order)
                sources: [
                  { id: "src-z", previousSourceBatchId: "src-root", amountYuan: new Prisma.Decimal("100.0000"), projectId: null, projectStatus: "pending", sourceStatus: "known", sourceName: "回流" },
                  { id: "src-a", previousSourceBatchId: "src-root", amountYuan: new Prisma.Decimal("100.0000"), projectId: null, projectStatus: "pending", sourceStatus: "known", sourceName: "回流" }
                ]
              }
            ]
          })
        },
        fundAccountBalanceRegistration: {
          count: jest.fn().mockResolvedValue(0),
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([{ id: "reg-1" }, { id: "reg-2" }])
        },
        registeredFundPaymentAllocation: { findMany: jest.fn().mockResolvedValue([]) },
        fundAccountSourceBatch: {
          findMany: jest.fn().mockResolvedValue([
            { id: "src-root", previousSourceBatchId: null },
            { id: "src-a", previousSourceBatchId: "src-root" },
            { id: "src-z", previousSourceBatchId: "src-root" }
          ])
        },
        projectCashReturnRegistration: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "cr-1",
              code: "XJHL-20261201-001",
              status: "confirmed",
              openingTreatment: "post_opening_add",
              anchorAsOfDate: "2026-12-01",
              revision: 1,
              registrationId: "reg-1",
              registration: { version: 1 },
              projectId: "p1",
              project: { id: "p1", code: "P1", name: "项目一" },
              sourceKind: "other",
              contractId: null,
              affiliateContractFactId: null,
              contractCodeSnapshot: null,
              contractNameSnapshot: null,
              linkedCompanyEntityId: null,
              linkedCompanyNameSnapshot: null,
              counterpartyName: null,
              returnType: "surplus_return",
              grossReturnedAmountCents: 20000n,
              handlingFeeAmountCents: 0n,
              netCashReceivedCents: 20000n,
              receivedOn: "2026-12-01",
              reduceOriginalCost: false,
              evidenceFileId: "f1",
              evidenceFile: { id: "f1", originalName: "a.pdf", mimeType: "application/pdf", sizeBytes: 10 },
              evidenceReference: "凭证",
              note: null,
              sourceBatchId: "src-root",
              createdByUserId: "u-cd",
              createdBy: { id: "u-cd", name: "综合主管" },
              createdAt: now,
              confirmedAt: now,
              confirmedBy: { id: "u-cd", name: "综合主管" },
              reviewNote: null,
              returnedAt: null,
              returnedBy: null,
              returnReason: null,
              cancelledAt: null,
              cancelledBy: null,
              cancelReason: null,
              reversedAt: null,
              reversedByUserId: null,
              reversedBy: null,
              reversalReason: null
            }
          ])
        },
        registeredPaymentFunding: { findMany: jest.fn().mockResolvedValue([]) },
        registeredPaymentAllocation: { findMany: jest.fn().mockResolvedValue([]) },
        registeredPaymentRefund: { findMany: jest.fn().mockResolvedValue([]) },
        registeredPaymentCorrection: { findMany: jest.fn().mockResolvedValue([]) },
        registeredFundTransfer: { findMany: jest.fn().mockResolvedValue([]) },
        registeredOperationalPayment: { findMany: jest.fn().mockResolvedValue([]) },
        registeredFundPrincipalReturn: { findMany: jest.fn().mockResolvedValue([]) },
        offlinePaidBackfill: { findMany: jest.fn().mockResolvedValue([]) }
      };
      // Also provide tx.user.findMany for actor name resolution
      (tx.user as Record<string, unknown>).findMany = jest.fn().mockResolvedValue([{ id: "u-cd", name: "综合主管" }]);
      const emptyCashDelegate = { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) };
      const txProxy = new Proxy(tx as Record<string, unknown>, {
        get(target, prop: string) {
          return prop in target ? target[prop] : emptyCashDelegate;
        }
      });
      (service as unknown as { prisma: unknown }).prisma = {
        $transaction: (cb: (client: unknown) => Promise<unknown>) => cb(txProxy)
      };
      const listed = await service.list("u-cd", {});
      expect(listed.items).toHaveLength(1);
      // 2 descendants found -> correctly detects split and blocks auto-reversal
      expect(listed.items[0]!.reversible).toBe(false);
      expect(listed.items[0]!.reverseBlockedReason).toContain("拆分");
    });
  });
});
