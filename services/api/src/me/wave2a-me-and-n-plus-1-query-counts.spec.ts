import { Prisma } from "@prisma/client";
import { ApprovalProgressService } from "../approval/approval-progress.service";
import { CompanyTransferReadService } from "../company-transfer/company-transfer-read.service";
import { ContractClassificationPreflightService } from "../contract-ledger/contract-classification-preflight.service";
import { ExpenseClaimService } from "../expense-claim/expense-claim.service";
import { GeneralProcurementRequestNotificationService } from "../general-procurement/general-procurement-request-notification.service";
import { lockMasterDataRow } from "../master-data/master-data-lifecycle";
import { OperatingSourceAdapterRegistry } from "../operating-ledger/operating-source-adapter";
import { ProjectExpenseService } from "../project-expense/project-expense.service";
import { enableMeReadCacheForClient, invalidateMeReadCache } from "./me-read-cache";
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
            status: { notIn: ["withdrawn", "rejected", "voided"] }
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
    });
  });
});
