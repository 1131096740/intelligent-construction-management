import { Prisma } from "@prisma/client";
import {
  buildProjectionCacheSlotKey,
  bumpProjectLedgerWatermarks,
  ProjectionSnapshotCache,
  readProjectionLedgerWatermark,
  readProjectionWatermarkState
} from "./projection-snapshot-cache";
import { OperatingProjectionService } from "./operating-projection.service";

function makeWatermarkRow(overrides: Partial<Record<string, string>> = {}) {
  return {
    watermarkSchema: "jg_proj_wm_v1",
    factWm: "1:2026-09-10:2026-09-10:1",
    impactWm: "2:2026-09-10",
    refundWm: "0:",
    attrWm: "0:",
    cashLinkWm: "0:",
    affiliateWm: "0::",
    companyWm: "0::",
    clearingWm: "0::0::0::0::0",
    reserveWm: "0:::0",
    disputeWm: "0:::0",
    takeoverWm: "0:::0",
    projectWm: "1:XM-1:测试项目",
    companyEntityVersionWm: "none",
    fundAccountWm: "none",
    cashReturnWm: "0:0:::",
    nonOperatingIncomeWm: "0:0:::",
    ...overrides
  };
}

describe("ProjectionSnapshotCache & watermark validation (#558)", () => {
  it("isolates cache slot keys across protocol, filters, roles, cutoff, and cursor readAt while normalizing project order", () => {
    const base = {
      scopeKind: "projects" as const,
      projectIds: ["p-2", "p-1"],
      filters: { sourceType: "payment_execution", costCategoryCode: "material" },
      numericProtocolVersion: 1 as const,
      collectSourceReferenceTotals: false,
      allowExactCentsForClose: false,
      requireDetailPermission: false,
      detailRolesByProject: undefined,
      cutoffAt: new Date("2026-09-11T01:02:03.000Z"),
      readAt: new Date("2026-09-11T01:02:03.000Z"),
      hasExplicitCutoff: false,
      hasFixedReadAt: false
    };

    expect(buildProjectionCacheSlotKey(base)).toBe(
      buildProjectionCacheSlotKey({ ...base, projectIds: ["p-1", "p-2"] })
    );
    expect(buildProjectionCacheSlotKey(base)).not.toBe(
      buildProjectionCacheSlotKey({ ...base, numericProtocolVersion: 2 })
    );
    expect(buildProjectionCacheSlotKey(base)).not.toBe(
      buildProjectionCacheSlotKey({ ...base, collectSourceReferenceTotals: true })
    );
    expect(buildProjectionCacheSlotKey(base)).not.toBe(
      buildProjectionCacheSlotKey({ ...base, filters: { sourceType: "payment_execution" } })
    );
    expect(buildProjectionCacheSlotKey(base)).not.toBe(
      buildProjectionCacheSlotKey({
        ...base,
        requireDetailPermission: true,
        detailRolesByProject: new Map([["p-1", ["finance_staff"]], ["p-2", ["finance_staff"]]])
      })
    );
    expect(
      buildProjectionCacheSlotKey({
        ...base,
        requireDetailPermission: true,
        detailRolesByProject: new Map([["p-1", ["finance_staff"]]])
      })
    ).not.toBe(
      buildProjectionCacheSlotKey({
        ...base,
        requireDetailPermission: true,
        detailRolesByProject: new Map([["p-1", ["project_manager"]]])
      })
    );
    expect(buildProjectionCacheSlotKey(base)).not.toBe(
      buildProjectionCacheSlotKey({
        ...base,
        hasExplicitCutoff: true,
        cutoffAt: new Date("2026-09-10T15:59:59.000Z")
      })
    );
  });

  it("deep-freezes cached payloads without structuredClone, invalidates immediately on watermark change, and enforces TTL & LRU bounds", () => {
    let nowMs = 1_000;
    const cache = new ProjectionSnapshotCache<{ amount: bigint; nested: { x: number } }, { ids: Set<string> }>(
      2,
      5_000,
      () => nowMs
    );

    const payload = { amount: 100n, nested: { x: 1 } };
    const context = { ids: new Set(["a"]) };
    cache.set("k1", "wm-a", payload, context);
    expect(cache.hasCandidate("k1")).toBe(true);

    const hit1 = cache.match("k1", "wm-a");
    expect(hit1).not.toBeNull();
    expect(hit1!.projection.amount).toBe(100n);
    // Zero-copy read-only frozen reference (no structuredClone overhead)
    expect(hit1!.projection).toBe(payload);
    expect(Object.isFrozen(hit1!.projection)).toBe(true);
    expect(Object.isFrozen(hit1!.projection.nested)).toBe(true);
    expect(() => {
      hit1!.projection.nested.x = 999;
    }).toThrow(TypeError);
    expect(() => {
      hit1!.context.ids.add("mutated");
    }).toThrow(TypeError);

    // Stored cache entry remains untouched by attempted caller mutations.
    const hit2 = cache.match("k1", "wm-a");
    expect(hit2!.projection.nested.x).toBe(1);
    expect([...hit2!.context.ids]).toEqual(["a"]);

    // Watermark mismatch invalidates immediately.
    expect(cache.match("k1", "wm-b")).toBeNull();
    expect(cache.hasCandidate("k1")).toBe(false);
    expect(cache.stats()).toMatchObject({ hits: 2, misses: 1, invalidations: 1 });

    // LRU eviction respects maxEntries=2.
    cache.set("k1", "wm-1", { amount: 1n, nested: { x: 1 } }, { ids: new Set() });
    cache.set("k2", "wm-2", { amount: 2n, nested: { x: 2 } }, { ids: new Set() });
    expect(cache.match("k1", "wm-1")).not.toBeNull(); // k1 promoted; k2 is oldest
    cache.set("k3", "wm-3", { amount: 3n, nested: { x: 3 } }, { ids: new Set() });
    expect(cache.hasCandidate("k2")).toBe(false);
    expect(cache.hasCandidate("k1")).toBe(true);
    expect(cache.hasCandidate("k3")).toBe(true);

    // TTL expiration evicts stale entries.
    nowMs += 5_001;
    expect(cache.hasCandidate("k1")).toBe(false);
    expect(cache.match("k3", "wm-3")).toBeNull();
  });

  it("changes watermark digest whenever any payment correction appears or updates", async () => {
    const readAt = new Date("2026-09-11T01:02:03.000Z");
    const makeTx = (correctionRows: Array<{ correction_id: string; original_amount: bigint; corrected_amount: bigint }>) => ({
      $queryRaw: jest.fn(async (query: Prisma.Sql) => {
        const sql = query.strings.join(" ");
        if (sql.includes('AS "watermarkSchema"')) return [makeWatermarkRow()];
        if (sql.includes("jg_find_payment_projection_correction_executions_v1")) {
          return correctionRows.length ? [{ execution_id: "exec-1" }] : [];
        }
        if (sql.includes("jg_read_payment_projection_corrections_v1")) {
          return correctionRows;
        }
        return [];
      })
    });

    const wmNone = await readProjectionLedgerWatermark(makeTx([]) as never, {
      projectIds: ["p-1"],
      cutoffAt: readAt,
      readAt,
      includeDetailTables: false
    });
    const wmOne = await readProjectionLedgerWatermark(
      makeTx([{ correction_id: "c-1", original_amount: 100n, corrected_amount: 80n }]) as never,
      { projectIds: ["p-1"], cutoffAt: readAt, readAt, includeDetailTables: false }
    );
    const wmTwo = await readProjectionLedgerWatermark(
      makeTx([
        { correction_id: "c-1", original_amount: 100n, corrected_amount: 80n },
        { correction_id: "c-2", original_amount: 80n, corrected_amount: 90n }
      ]) as never,
      { projectIds: ["p-1"], cutoffAt: readAt, readAt, includeDetailTables: false }
    );
    expect(wmNone).not.toBeNull();
    expect(wmOne).not.toBe(wmNone);
    expect(wmTwo).not.toBe(wmOne);
  });

  it("changes watermark digest whenever cashReturnWm or nonOperatingIncomeWm updates (#689)", async () => {
    const readAt = new Date("2026-12-10T10:00:00.000Z");
    const makeTx = (rowOverrides: Partial<Record<string, string>> = {}) => ({
      $queryRaw: jest.fn(async (query: Prisma.Sql) => {
        const sql = query.strings.join(" ");
        if (sql.includes('AS "watermarkSchema"')) {
          return [makeWatermarkRow(rowOverrides)];
        }
        return [];
      })
    });

    const base = await readProjectionLedgerWatermark(makeTx() as never, {
      projectIds: ["p-1"],
      cutoffAt: readAt,
      readAt,
      includeDetailTables: false
    });
    const afterCashReturnConfirm = await readProjectionLedgerWatermark(
      makeTx({ cashReturnWm: "1:1:2026-12-10T09:00:00Z:2026-12-10T09:00:00Z:" }) as never,
      { projectIds: ["p-1"], cutoffAt: readAt, readAt, includeDetailTables: false }
    );
    const afterCashReturnReverse = await readProjectionLedgerWatermark(
      makeTx({ cashReturnWm: "1:0:2026-12-10T09:05:00Z:2026-12-10T09:00:00Z:2026-12-10T09:05:00Z" }) as never,
      { projectIds: ["p-1"], cutoffAt: readAt, readAt, includeDetailTables: false }
    );
    const afterNonOperatingIncomeConfirm = await readProjectionLedgerWatermark(
      makeTx({ nonOperatingIncomeWm: "1:1:2026-12-10T09:10:00Z:2026-12-10T09:10:00Z:" }) as never,
      { projectIds: ["p-1"], cutoffAt: readAt, readAt, includeDetailTables: false }
    );

    expect(base).not.toBeNull();
    expect(afterCashReturnConfirm).not.toBe(base);
    expect(afterCashReturnReverse).not.toBe(afterCashReturnConfirm);
    expect(afterNonOperatingIncomeConfirm).not.toBe(base);
    expect(afterNonOperatingIncomeConfirm).not.toBe(afterCashReturnConfirm);
  });

  it("changes fast watermark digest and projectMetadataDigest when nonOperatingIncomeWm changes and bumps ProjectLedgerWatermark atomically (#689 + #663)", async () => {
    const readAt = new Date("2026-12-10T10:00:00.000Z");
    const makeFastTx = (nonOperatingIncomeWm: string) => ({
      projectLedgerWatermark: { findUnique: jest.fn() },
      $queryRaw: jest.fn(async () => [
        {
          watermarkSchema: "jg_proj_fast_wm_v2",
          globalVersion: 5n,
          projectRows: [
            {
              projectId: "p-1",
              code: "XM-1",
              name: "测试项目",
              version: "10",
              crossedBoundary: false
            }
          ],
          nonOperatingIncomeWm
        }
      ])
    });

    const before = await readProjectionWatermarkState(makeFastTx("0:0::::") as never, {
      projectIds: ["p-1"],
      cutoffAt: readAt,
      readAt,
      includeDetailTables: false
    });
    const after = await readProjectionWatermarkState(
      makeFastTx("1:1:2026-12-10T09:10:00Z:2026-12-10T09:10:00Z:2026-12-10T09:10:00Z:") as never,
      {
        projectIds: ["p-1"],
        cutoffAt: readAt,
        readAt,
        includeDetailTables: false
      }
    );

    expect(before?.source).toBe("fast_watermark");
    expect(after?.source).toBe("fast_watermark");
    expect(after?.digest).not.toBe(before?.digest);
    expect(after?.projectMetadataDigest).not.toBe(before?.projectMetadataDigest);

    const executeRaw = jest.fn().mockResolvedValue(2);
    await bumpProjectLedgerWatermarks(
      { projectLedgerWatermark: { findUnique: jest.fn() }, $executeRaw: executeRaw } as never,
      ["p-2", null, "p-1", "p-2", undefined]
    );
    expect(executeRaw).toHaveBeenCalledTimes(1);
    const sqlArg = executeRaw.mock.calls[0]?.[0] as Prisma.Sql;
    expect(sqlArg.strings.join(" ")).toContain('INSERT INTO public."ProjectLedgerWatermark"');
    expect(sqlArg.values).toEqual([["p-1", "p-2"]]);

    // Safe no-op when delegate is absent or projectIds empty
    const noopExecuteRaw = jest.fn();
    await bumpProjectLedgerWatermarks({ $executeRaw: noopExecuteRaw } as never, ["p-1"]);
    await bumpProjectLedgerWatermarks(
      { projectLedgerWatermark: { findUnique: jest.fn() }, $executeRaw: noopExecuteRaw } as never,
      [null, undefined]
    );
    expect(noopExecuteRaw).not.toHaveBeenCalled();
  });

  it("invalidates fast watermark digest and projectMetadataDigest whenever ClearingReconciliationDecisionSeal updates without POL-275 table triggers", async () => {
    const readAt = new Date("2026-12-10T10:00:00.000Z");
    const observedSql: string[] = [];
    const makeFastTx = (clearingReconciliationWm: string) => ({
      projectLedgerWatermark: { findUnique: jest.fn() },
      $queryRaw: jest.fn(async (query: Prisma.Sql) => {
        observedSql.push(query.strings.join(" "));
        return [
          {
            watermarkSchema: "jg_proj_fast_wm_v2",
            globalVersion: 2n,
            projectRows: [
              {
                projectId: "p-1",
                code: "XM-1",
                name: "测试项目",
                version: "10",
                crossedBoundary: false
              }
            ],
            nonOperatingIncomeWm: "0:0::::",
            clearingReconciliationWm
          }
        ];
      })
    });

    const before = await readProjectionWatermarkState(makeFastTx("0::") as never, {
      projectIds: ["p-1"],
      cutoffAt: readAt,
      readAt,
      includeDetailTables: false
    });
    const after = await readProjectionWatermarkState(
      makeFastTx("1:2026-12-10T10:00:00.000Z:ev-ver-1") as never,
      {
        projectIds: ["p-1"],
        cutoffAt: readAt,
        readAt,
        includeDetailTables: false
      }
    );

    expect(observedSql[0]).toContain('public."ClearingReconciliationDecisionSeal"');
    expect(observedSql[0]).toContain('AS "clearingReconciliationWm"');
    expect(before?.source).toBe("fast_watermark");
    expect(after?.source).toBe("fast_watermark");
    expect(after?.digest).not.toBe(before?.digest);
    expect(after?.projectMetadataDigest).not.toBe(before?.projectMetadataDigest);
  });

  it("serves warm OperatingProjectionService reads from verified watermark cache and immediately invalidates on ledger change", async () => {
    const readAt = new Date("2026-09-11T01:02:03.000Z");
    let currentFactWm = "0:::0";
    let preflightCalls = 0;

    const tx = {
      $executeRawUnsafe: jest.fn().mockResolvedValue(0),
      $queryRaw: jest.fn(async (query: Prisma.Sql) => {
        const sql = query.strings.join(" ");
        if (sql.includes("CURRENT_TIMESTAMP")) return [{ readAt }];
        if (sql.includes('AS "workFactCount"')) {
          preflightCalls += 1;
          return [{ workFactCount: 0n, workImpactCount: 0n, workBytes: 0n, targetCount: 0n }];
        }
        if (sql.includes('AS "maxSnapshotBytes"')) {
          return [{ replacementCount: 0n, snapshotBytes: 0n, maxSnapshotBytes: 0 }];
        }
        if (sql.includes('AS "watermarkSchema"')) {
          return [makeWatermarkRow({ factWm: currentFactWm })];
        }
        if (sql.includes("jg_find_payment_projection_correction_executions_v1")) return [];
        return [];
      }),
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p-1", code: "XM-1", name: "测试项目" }]) },
      projectAffiliateAssignment: { findMany: jest.fn().mockResolvedValue([]) },
      projectParticipatingCompany: { findMany: jest.fn().mockResolvedValue([]) },
      companyEntityVersion: { findMany: jest.fn().mockResolvedValue([]) },
      operatingFact: { findMany: jest.fn().mockResolvedValue([]) },
      operatingImpactEntry: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundAccount: { findMany: jest.fn().mockResolvedValue([]) },
      projectNecessaryExpenseReserveEntry: { findMany: jest.fn().mockResolvedValue([]) },
      projectNecessaryExpenseReserveReplacement: { findMany: jest.fn().mockResolvedValue([]) },
      projectFundDisputeEntry: { findMany: jest.fn().mockResolvedValue([]) },
      projectFundDisputeReplacement: { findMany: jest.fn().mockResolvedValue([]) },
      companyTransfer: { findMany: jest.fn().mockResolvedValue([]) },
      companyTransferEvent: { findMany: jest.fn().mockResolvedValue([]) },
      contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
      projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
      clearingCase: { findMany: jest.fn().mockResolvedValue([]) },
      interEntityRelationshipEntry: { findMany: jest.fn().mockResolvedValue([]) },
      registeredOperationalPayment: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const visibility = {
      visibleRequestedProjectIdsInTransaction: jest.fn().mockResolvedValue(["p-1"]),
      visibleProjectIdsWithinBudgetInTransaction: jest.fn().mockResolvedValue(["p-1"]),
      effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(new Map([["p-1", ["finance_director"]]]))
    };
    const clearing = {
      readClearingReconciliationRiskInTransaction: jest.fn().mockResolvedValue({
        projectId: "p-1",
        relationshipCompleteness: "modeled",
        openPendingReconciliationGrossCents: 0n,
        openCoveredReconciliationCents: 0n,
        openUncoveredReconciliationCents: 0n,
        continuedWithheldRetainedCents: 0n,
        cases: []
      })
    };

    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never,
      visibility as never,
      clearing as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );

    // 1) Cold miss: full computation + preflight + watermark capture.
    const first = await service.getProjectView("user-1", { projectId: "p-1" });
    expect(preflightCalls).toBe(1);
    expect(tx.operatingFact.findMany).toHaveBeenCalled();
    expect(service.getSnapshotCacheStats()).toMatchObject({ size: 1, hits: 0, misses: 1, invalidations: 0 });

    // 2) Warm hit: skips preflight, operatingFact scan, and clearing reconciliation completely!
    tx.operatingFact.findMany.mockClear();
    clearing.readClearingReconciliationRiskInTransaction.mockClear();
    const second = await service.getProjectView("user-1", { projectId: "p-1" });
    expect(second).toEqual(first);
    expect(preflightCalls).toBe(1);
    expect(tx.operatingFact.findMany).not.toHaveBeenCalled();
    expect(clearing.readClearingReconciliationRiskInTransaction).not.toHaveBeenCalled();
    expect(service.getSnapshotCacheStats()).toMatchObject({ size: 1, hits: 1, misses: 1, invalidations: 0 });

    // 3) After any ledger write changes watermark: invalidates immediately and recomputes fresh!
    currentFactWm = "1:2026-09-11:2026-09-11:1";
    const third = await service.getProjectView("user-1", { projectId: "p-1" });
    expect(third).toEqual(first);
    expect(preflightCalls).toBe(2);
    expect(tx.operatingFact.findMany).toHaveBeenCalled();
    expect(service.getSnapshotCacheStats()).toMatchObject({ size: 1, hits: 1, misses: 2, invalidations: 1 });
  });
});
