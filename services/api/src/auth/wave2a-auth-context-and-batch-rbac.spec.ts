import type { ExecutionContext } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { ROLE_KEYS, type RoleKey } from "@jiangkong/shared-domain";
import { AuthRateLimitService } from "./auth-rate-limit.service";
import { CompanyRoleResolverService } from "./company-role-resolver.service";
import { REQUIRED_PROJECT_ACTION_KEY } from "./decorators/require-project-role.decorator";
import { JwtAuthGuard } from "./guards/jwt-auth.guard";
import { PermissionGuard } from "./guards/permission.guard";
import {
  enablePositionCatalogCacheForClient,
  invalidatePositionCatalogCache,
  loadAllPositionsCached,
  loadPositionByKeyCached,
  loadPositionsByIdsCached
} from "./position-catalog-cache";
import { ProjectVisibilityService } from "./project-visibility.service";
import {
  getRequestAuthContext,
  RequestAuthContextMiddleware,
  runWithRequestAuthContext
} from "./request-auth-context";
import {
  sensitiveBusinessReadAllowed,
  sensitiveBusinessReadAllowedBatch,
  type SensitiveBusinessReadItem
} from "./sensitive-business-read";
import { PaymentReadService } from "../payment/payment-read.service";
import { SettlementReadService } from "../settlement/settlement-read.service";
import { getMeCachedEntry, enableMeReadCacheForClient, setMeCachedEntry } from "../me/me-read-cache";

function httpContext(request: Record<string, unknown>): ExecutionContext {
  return {
    getHandler: () => ({ name: "handler" }),
    getClass: () => ({ name: "TestController" }),
    switchToHttp: () => ({ getRequest: () => request })
  } as unknown as ExecutionContext;
}

describe("Wave 2A (#661) Auth Request Context, Position Catalog Cache & Batch RBAC", () => {
  describe("Per-request RequestAuthContext reuse and strict cross-request isolation", () => {
    it("reuses user, global/project positions, and project members within one HTTP request", async () => {
      const prisma = {
        user: {
          findUnique: jest.fn().mockResolvedValue({
            id: "u1",
            name: "张财务",
            phone: "13800000001",
            isActive: true,
            sessionVersion: 1,
            mustChangePassword: false,
            temporaryPasswordExpiresAt: null
          })
        },
        userPosition: {
          findMany: jest.fn(async ({ where }: { where: { projectId: string | null } }) =>
            where.projectId === null
              ? [{ positionId: "pos-fin", projectId: null }]
              : [{ positionId: "pos-pm", projectId: "proj-1" }]
          )
        },
        projectMember: {
          findMany: jest.fn().mockResolvedValue([{ projectId: "proj-1", positionKey: "contract_staff" }])
        },
        position: {
          findMany: jest.fn().mockResolvedValue([
            { id: "pos-fin", key: "finance_director", name: "财务主管" },
            { id: "pos-pm", key: "project_manager", name: "项目经理" }
          ])
        }
      };
      enablePositionCatalogCacheForClient(prisma);

      const jwtGuard = new JwtAuthGuard(
        { getAllAndOverride: jest.fn().mockReturnValue(false) } as never,
        { verifyAccessToken: jest.fn().mockReturnValue({ sub: "u1", ver: 1 }) } as never,
        prisma as never
      );
      const companyRoles = new CompanyRoleResolverService(prisma as never);
      const visibility = new ProjectVisibilityService(prisma as never);
      const permissionGuard = new PermissionGuard(
        {
          getAllAndOverride: jest
            .fn()
            .mockReturnValueOnce(undefined)
            .mockReturnValueOnce("contract.create")
            .mockReturnValueOnce(false)
        } as never,
        prisma as never,
        undefined,
        companyRoles
      );

      await runWithRequestAuthContext(async () => {
        const req: Record<string, unknown> = {
          headers: { authorization: "Bearer token" },
          params: { projectId: "proj-1" }
        };
        await expect(jwtGuard.canActivate(httpContext(req))).resolves.toBe(true);
        await expect(permissionGuard.canActivate(httpContext(req))).resolves.toBe(true);
        await expect(companyRoles.resolveActiveRoleScopes("u1")).resolves.toEqual(["finance_director"]);
        await expect(visibility.effectiveRoleKeys("u1", "proj-1")).resolves.toEqual(
          expect.arrayContaining(["finance_director", "project_manager", "contract_staff"])
        );
        await expect(visibility.effectiveRoleScopes("u1", "proj-1")).resolves.toMatchObject({
          globalRoleKeys: ["finance_director"]
        });
      });

      // Verified user loaded ONCE (with narrow select stripping passwordHash)
      expect(prisma.user.findUnique).toHaveBeenCalledTimes(1);
      expect(prisma.user.findUnique).toHaveBeenCalledWith({
        where: { id: "u1" },
        select: {
          id: true,
          name: true,
          phone: true,
          isActive: true,
          sessionVersion: true,
          mustChangePassword: true,
          temporaryPasswordExpiresAt: true
        }
      });
      // Global UserPosition loaded ONCE, project UserPosition loaded ONCE, ProjectMember loaded ONCE
      expect(prisma.userPosition.findMany).toHaveBeenCalledTimes(2);
      expect(prisma.projectMember.findMany).toHaveBeenCalledTimes(1);
      // Static Position catalog loaded ONCE
      expect(prisma.position.findMany).toHaveBeenCalledTimes(1);
    });

    it("NEVER leaks auth context across sequential or concurrent HTTP requests (immediate revocation)", async () => {
      let currentRole = "finance_director";
      let currentActive = true;
      const prisma = {
        user: {
          findUnique: jest.fn(async () => ({
            id: "u-revoke",
            name: "李会计",
            phone: "13800000002",
            isActive: currentActive,
            sessionVersion: 0,
            mustChangePassword: false,
            temporaryPasswordExpiresAt: null
          }))
        },
        userPosition: {
          findMany: jest.fn(async ({ where }: { where: { projectId: string | null } }) =>
            where.projectId === null && currentRole ? [{ positionId: `pos-${currentRole}` }] : []
          )
        },
        position: {
          findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
            [
              { id: "pos-finance_director", key: "finance_director", name: "财务主管" },
              { id: "pos-contract_staff", key: "contract_staff", name: "合同经办" }
            ].filter((row) => where.id.in.includes(row.id))
          )
        }
      };

      const resolver = new CompanyRoleResolverService(prisma as never);

      // Request 1: user has finance_director
      const rolesReq1 = await runWithRequestAuthContext(() => resolver.resolveActiveRoleScopes("u-revoke"));
      expect(rolesReq1).toEqual(["finance_director"]);

      // Role changed before Request 2 -> must reflect immediately without stale cross-request cache
      currentRole = "contract_staff";
      const rolesReq2 = await runWithRequestAuthContext(() => resolver.resolveActiveRoleScopes("u-revoke"));
      expect(rolesReq2).toEqual(["contract_staff"]);

      // User deactivated before Request 3 -> fails closed immediately
      currentActive = false;
      await expect(
        runWithRequestAuthContext(() => resolver.resolveActiveRoleScopes("u-revoke"))
      ).rejects.toThrow("当前账号不可用或岗位数据异常");

      // Concurrent requests for two different users remain strictly isolated
      currentActive = true;
      const concurrentPrisma = {
        user: {
          findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
            id: where.id,
            isActive: true
          }))
        },
        userPosition: {
          findMany: jest.fn(async ({ where }: { where: { userId: string } }) => {
            await new Promise((resolve) => setTimeout(resolve, where.userId === "u-a" ? 15 : 5));
            return [{ positionId: where.userId === "u-a" ? "pos-a" : "pos-b" }];
          })
        },
        position: {
          findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
            where.id.in.map((id) => ({
              id,
              key: id === "pos-a" ? "chairman" : "contract_staff"
            }))
          )
        }
      };
      const concurrentResolver = new CompanyRoleResolverService(concurrentPrisma as never);
      const [resA, resB] = await Promise.all([
        runWithRequestAuthContext(() => concurrentResolver.resolveActiveRoleScopes("u-a")),
        runWithRequestAuthContext(() => concurrentResolver.resolveActiveRoleScopes("u-b"))
      ]);
      expect(resA).toEqual(["chairman"]);
      expect(resB).toEqual(["contract_staff"]);
    });

    it("never substitutes root RequestAuthContext inside an explicit DB transaction tx", async () => {
      const rootPrisma = {
        user: { findUnique: jest.fn().mockResolvedValue({ id: "u1", isActive: true }) },
        userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-1" }]) },
        position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-1", key: "chairman" }]) }
      };
      const tx = {
        user: { findUnique: jest.fn().mockResolvedValue({ id: "u1", isActive: false }) },
        userPosition: { findMany: jest.fn() },
        position: { findMany: jest.fn() }
      };
      const resolver = new CompanyRoleResolverService(rootPrisma as never);

      await runWithRequestAuthContext(async () => {
        await expect(resolver.resolveActiveRoleScopes("u1")).resolves.toEqual(["chairman"]);
        // Inside tx, user was deactivated concurrently -> MUST read from tx and fail closed!
        await expect(resolver.resolveActiveRoleScopesInTransaction(tx as never, "u1")).rejects.toThrow(
          "当前账号不可用或岗位数据异常"
        );
      });
      expect(tx.user.findUnique).toHaveBeenCalledTimes(1);
    });
  });

  describe("Static 22-row Position catalog cache", () => {
    it("serves repeated Position lookups from memory and invalidates immediately on demand", async () => {
      const rows = [
        { id: "p-1", key: "chairman", name: "董事长" },
        { id: "p-2", key: "finance_director", name: "财务主管" }
      ];
      const client = {
        position: {
          findMany: jest.fn(async () => [...rows])
        }
      };
      enablePositionCatalogCacheForClient(client);

      for (let i = 0; i < 20; i += 1) {
        const res = await loadPositionsByIdsCached(client, ["p-1", "p-2"]);
        expect(res).toHaveLength(2);
      }
      expect(await loadPositionByKeyCached(client, "chairman")).toMatchObject({ id: "p-1", key: "chairman" });
      expect(await loadAllPositionsCached(client)).toHaveLength(2);
      expect(client.position.findMany).toHaveBeenCalledTimes(1);

      rows.push({ id: "p-3", key: "contract_director", name: "合同部主管" });
      invalidatePositionCatalogCache(client);

      const refreshed = await loadPositionsByIdsCached(client, ["p-3"]);
      expect(refreshed).toEqual([{ id: "p-3", key: "contract_director", name: "合同部主管" }]);
      expect(client.position.findMany).toHaveBeenCalledTimes(2);
    });
  });

  describe("PermissionGuard single-JOIN extractProjectId & AuthRateLimitService low-frequency prune", () => {
    it("resolves contractVersionId, billId, and differenceId in 1 SQL JOIN instead of 2-5 serial queries", async () => {
      const $queryRaw = jest.fn().mockResolvedValue([{ projectId: "proj-join" }]);
      const prisma = Object.assign(Object.create(PrismaClient.prototype), {
        $queryRaw,
        contractVersion: { findUnique: jest.fn() },
        contract: { findUnique: jest.fn() },
        contractBill: { findUnique: jest.fn() },
        contractDocumentDifference: { findUnique: jest.fn() },
        userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "p1" }]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        position: { findMany: jest.fn().mockResolvedValue([{ id: "p1", key: "contract_director" }]) }
      });
      const guard = new PermissionGuard(
        {
          getAllAndOverride: jest.fn((key: string) =>
            key === REQUIRED_PROJECT_ACTION_KEY ? "contract.create" : undefined
          )
        } as never,
        prisma as never
      );

      for (const params of [
        { contractVersionId: "cv-1" },
        { billId: "bill-1" },
        { differenceId: "diff-1" }
      ]) {
        $queryRaw.mockClear();
        await runWithRequestAuthContext(async () => {
          await expect(guard.canActivate(httpContext({ user: { id: "u1" }, params }))).resolves.toBe(true);
          expect(getRequestAuthContext()?.extractedProjectId).toBe("proj-join");
        });
        expect($queryRaw).toHaveBeenCalledTimes(1);
      }
      expect(prisma.contractVersion.findUnique).not.toHaveBeenCalled();
      expect(prisma.contract.findUnique).not.toHaveBeenCalled();
      expect(prisma.contractBill.findUnique).not.toHaveBeenCalled();
      expect(prisma.contractDocumentDifference.findUnique).not.toHaveBeenCalled();
    });

    it("prunes expired AuthRateLimit rows once per interval instead of on every login transaction", async () => {
      const deleteMany = jest.fn().mockResolvedValue({ count: 0 });
      const upsert = jest.fn().mockResolvedValue({ hits: 1 });
      const prisma = {
        $transaction: jest.fn(async (cb: (tx: unknown) => Promise<unknown>) =>
          cb({ authRateLimit: { deleteMany, upsert } })
        )
      };
      const service = new AuthRateLimitService(prisma as never);
      const limits = [{ scope: "login-phone", value: "13800000001", seconds: 900, max: 30 }];

      await service.take(limits, {});
      await service.take(limits, {});
      await service.take(limits, {});

      expect(deleteMany).toHaveBeenCalledTimes(1);
      expect(upsert).toHaveBeenCalledTimes(3);
    });
  });

  describe("sensitiveBusinessReadAllowedBatch 100% equivalence & O(1) query count", () => {
    it("matches single-item sensitiveBusinessReadAllowed across ALL 22 roles, preparers, cross-project isolation, and participation records", async () => {
      const actorId = "actor-1";
      const participatingRecords = new Set([
        "settlement:s-applicant",
        "settlement:s-approver",
        "settlement:s-represented",
        "payment_request:p-applicant",
        "payment_request:p-delegated"
      ]);

      const mockDb = {
        $queryRaw: jest.fn(async (sql: { strings: readonly string[]; values: readonly unknown[] }) => {
          const text = sql.strings.join(" ");
          const businessType = String(sql.values[0]);
          if (text.includes('SELECT DISTINCT instance."businessId"')) {
            // Batched query: values = [businessType, ...chunkIds, actorId, actorId, actorId]
            const chunkIds = sql.values.slice(1, sql.values.length - 3).map(String);
            return chunkIds
              .filter((id) => participatingRecords.has(`${businessType}:${id}`))
              .map((businessId) => ({ businessId }));
          }
          const businessId = String(sql.values[1]);
          return participatingRecords.has(`${businessType}:${businessId}`)
            ? [{ id: `inst-${businessId}` }]
            : [];
        })
      };

      for (const businessType of ["settlement", "payment_request"] as const) {
        const items: SensitiveBusinessReadItem[] = [
          // Every single one of the 22 official RoleKeys
          ...ROLE_KEYS.map((roleKey) => ({
            businessId: `role-${roleKey}`,
            roleKeys: [roleKey] as RoleKey[],
            preparedByUserId: "someone-else"
          })),
          // Preparer ownership with non-privileged role
          { businessId: "own-prepared", roleKeys: ["employee"], preparedByUserId: actorId },
          // Empty roles (revoked user / cross-project stranger)
          { businessId: "revoked-no-roles", roleKeys: [], preparedByUserId: "someone-else" },
          // Participation records with non-privileged roles
          { businessId: businessType === "settlement" ? "s-applicant" : "p-applicant", roleKeys: ["employee"], preparedByUserId: "other" },
          { businessId: businessType === "settlement" ? "s-approver" : "p-delegated", roleKeys: ["contract_staff"], preparedByUserId: "other" },
          { businessId: businessType === "settlement" ? "s-represented" : "p-unrelated", roleKeys: ["super_admin"], preparedByUserId: "other" },
          // Unrelated stranger record (ordinary employee without participation)
          { businessId: "stranger-record", roleKeys: ["employee"], preparedByUserId: "other" }
        ];

        // Baseline: single-item check for every item
        const expected = new Set<string>();
        for (const item of items) {
          if (
            await sensitiveBusinessReadAllowed(
              mockDb as never,
              businessType,
              item.businessId,
              actorId,
              item.roleKeys,
              item.preparedByUserId
            )
          ) {
            expected.add(item.businessId);
          }
        }

        // Batched check: MUST be 100% bit-for-bit identical in 1 DB query!
        mockDb.$queryRaw.mockClear();
        const actual = await sensitiveBusinessReadAllowedBatch(
          mockDb as never,
          businessType,
          actorId,
          items
        );
        expect([...actual].sort()).toEqual([...expected].sort());
        expect(mockDb.$queryRaw).toHaveBeenCalledTimes(1);

        // Explicit spot checks on key security red lines
        expect(actual.has("role-super_admin")).toBe(false);
        expect(actual.has("role-employee")).toBe(false);
        expect(actual.has("revoked-no-roles")).toBe(false);
        expect(actual.has("stranger-record")).toBe(false);
        expect(actual.has("role-contract_director")).toBe(true);
        expect(actual.has("role-material_director")).toBe(false);
        expect(actual.has("role-chairman")).toBe(true);
        expect(actual.has("role-finance_director")).toBe(true);
        expect(actual.has("own-prepared")).toBe(true);
      }
    });

    it("fails closed when $queryRaw is unavailable", async () => {
      const result = await sensitiveBusinessReadAllowedBatch(
        {} as never,
        "payment_request",
        "actor-1",
        [
          { businessId: "ok-role", roleKeys: ["finance_staff"] },
          { businessId: "needs-db", roleKeys: ["employee"] }
        ]
      );
      expect([...result]).toEqual(["ok-role"]);
    });

    it("cuts PaymentReadService.listRecent & SettlementReadService.listRecent from O(N) to O(1) permission queries for 50 rows", async () => {
      const now = new Date("2026-12-10T00:00:00Z");
      const payments = Array.from({ length: 50 }, (_, idx) => ({
        id: `pay-${idx}`,
        projectId: `proj-${idx % 5}`,
        contractId: "c-1",
        contractVersionId: "cv-1",
        paymentTermsVersionId: "pt-1",
        settlementId: null,
        sourceType: "contract_due",
        code: `FK-${idx}`,
        status: "approval_pending",
        requestedAmountCents: 1000n,
        approvedAmountCents: null,
        paidAmountCents: 0n,
        updatedAt: now,
        createdAt: now
      }));
      const settlements = Array.from({ length: 50 }, (_, idx) => ({
        id: `set-${idx}`,
        projectId: `proj-${idx % 5}`,
        contractId: "c-1",
        contractVersionId: "cv-1",
        paymentTermsVersionId: "pt-1",
        code: `JS-${idx}`,
        status: "effective",
        amountCents: 1000n,
        paidAmountCents: 0n,
        preparedByUserId: idx === 0 ? "actor-emp" : "someone-else",
        periodLabel: "一期",
        updatedAt: now,
        createdAt: now
      }));
      const $queryRaw = jest.fn(async (sql: { values: readonly unknown[] }) => {
        const businessType = String(sql.values[0]);
        return businessType === "payment_request"
          ? [{ businessId: "pay-3" }, { businessId: "pay-17" }]
          : [{ businessId: "set-9" }];
      });
      const db = {
        paymentRequest: { findMany: jest.fn().mockResolvedValue(payments) },
        settlement: { findMany: jest.fn().mockResolvedValue(settlements) },
        contract: { findMany: jest.fn().mockResolvedValue([{ id: "c-1", code: "HT-1", name: "合同1" }]) },
        contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
        paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([]) },
        project: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
        approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
        $queryRaw
      };
      const visibility = {
        effectiveRoleKeys: jest.fn(),
        effectiveRoleKeysByProject: jest.fn(async (_u: string, pids: string[]) =>
          new Map(pids.map((pid) => [pid, ["employee"] as RoleKey[]]))
        )
      };

      const paymentService = new PaymentReadService(db as never, visibility as never);
      const settlementService = new SettlementReadService(db as never, visibility as never);

      const payResult = await paymentService.listRecent(50, undefined, { actorUserId: "actor-emp" });
      expect(payResult.rows.map((r) => r.id)).toEqual(["FK-3", "FK-17"]);
      expect(visibility.effectiveRoleKeysByProject).toHaveBeenCalledTimes(1);
      expect(visibility.effectiveRoleKeys).not.toHaveBeenCalled();
      expect($queryRaw).toHaveBeenCalledTimes(1);

      $queryRaw.mockClear();
      visibility.effectiveRoleKeysByProject.mockClear();

      const setResult = await settlementService.listRecent(50, undefined, { actorUserId: "actor-emp" });
      expect(setResult.rows.map((r) => r.id)).toEqual(["JS-0", "JS-9"]);
      expect(visibility.effectiveRoleKeysByProject).toHaveBeenCalledTimes(1);
      expect(visibility.effectiveRoleKeys).not.toHaveBeenCalled();
      expect($queryRaw).toHaveBeenCalledTimes(1);
    });
  });

  describe("RequestAuthContextMiddleware automatic me/ cache invalidation on mutations", () => {
    it("invalidates read-only me/ cache on non-GET responses <500 and preserves it on GET", () => {
      const client = {};
      enableMeReadCacheForClient(client);
      setMeCachedEntry(client, "summary", "u1", { cards: [] });
      expect(getMeCachedEntry(client, "summary", "u1")).toEqual({ cards: [] });

      const middleware = new RequestAuthContextMiddleware();
      const getListeners: Array<() => void> = [];
      middleware.use(
        { method: "GET" },
        { statusCode: 200, on: (_event, cb) => getListeners.push(cb) },
        () => undefined
      );
      getListeners.forEach((cb) => cb());
      expect(getMeCachedEntry(client, "summary", "u1")).toEqual({ cards: [] });

      const postListeners: Array<() => void> = [];
      middleware.use(
        { method: "POST" },
        { statusCode: 201, on: (_event, cb) => postListeners.push(cb) },
        () => undefined
      );
      postListeners.forEach((cb) => cb());
      expect(getMeCachedEntry(client, "summary", "u1")).toBeUndefined();
    });
  });

  describe("Wave 2A Round-2 Audit Regression Guards (Position Miss Refresh & Guard Difference CASE)", () => {
    it("observes a brand-new Position inserted out-of-band within 0ms and refreshes unknown IDs at most once per snapshot", async () => {
      const rows = [{ id: "pos-1", key: "employee", name: "普通员工" }];
      const prisma = {
        position: {
          findMany: jest.fn(async () => [...rows])
        }
      };
      enablePositionCatalogCacheForClient(prisma);

      expect(await loadPositionsByIdsCached(prisma as never, ["pos-1"])).toEqual([
        { id: "pos-1", key: "employee", name: "普通员工" }
      ]);
      expect(prisma.position.findMany).toHaveBeenCalledTimes(1);

      // Out-of-band insert immediately (0ms after initial snapshot load)
      rows.push({ id: "pos-new", key: "finance_director", name: "财务主管" });
      expect(await loadPositionsByIdsCached(prisma as never, ["pos-new"])).toEqual([
        { id: "pos-new", key: "finance_director", name: "财务主管" }
      ]);
      expect(prisma.position.findMany).toHaveBeenCalledTimes(2);

      // Permanently missing ID refreshes once on this snapshot, then does not spam DB
      expect(await loadPositionsByIdsCached(prisma as never, ["pos-missing"])).toEqual([]);
      expect(prisma.position.findMany).toHaveBeenCalledTimes(3);
      expect(await loadPositionsByIdsCached(prisma as never, ["pos-missing"])).toEqual([]);
      expect(prisma.position.findMany).toHaveBeenCalledTimes(3);
    });

    it("PermissionGuard uses fail-closed CASE WHEN offlineRevisionId IS NOT NULL for document differences", async () => {
      const rawQueries: string[] = [];
      const prisma = {
        $queryRaw: jest.fn(async (sql: { strings: readonly string[] }) => {
          rawQueries.push(sql.strings.join(" ? "));
          return [];
        })
      };
      const guard = new PermissionGuard(
        { getAllAndOverride: jest.fn() } as never,
        prisma as never
      );
      await expect(
        (guard as unknown as { extractProjectIdFromContractDocumentDifference(id: string): Promise<string> })
          .extractProjectIdFromContractDocumentDifference("diff-orphaned")
      ).rejects.toThrow("合同文档资源不存在或当前账号无权访问");

      expect(rawQueries).toHaveLength(1);
      expect(rawQueries[0]).toContain('CASE WHEN cmp."offlineRevisionId" IS NOT NULL THEN rev."contractVersionId" ELSE rnd."contractVersionId" END');
      expect(rawQueries[0]).not.toContain("COALESCE(");
    });
  });
});
