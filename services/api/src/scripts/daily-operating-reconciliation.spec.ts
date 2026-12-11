import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PrismaService } from "../database/prisma.service";
import type { OperatingConsistencyReport } from "../operating-ledger/operating-source-replay.service";
import {
  assertReadOnlySqlOnly,
  formatDailyReconciliationReport,
  GLOBAL_READONLY_SQL_INVARIANTS,
  parseDailyReconciliationCliArgs,
  runDailyOperatingReconciliation,
  writeReceiptAtomic
} from "./daily-operating-reconciliation";

function buildMockPrisma(options: {
  projects?: Array<{
    id: string;
    code: string;
    name: string;
    operatingLedgerEffectiveDate: Date | null;
  }>;
  membersByProject?: Record<string, Array<{ userId: string; positionKey: string }>>;
  activeUserIds?: string[];
  sqlRowsByIndex?: Array<Array<{ ref: string }>>;
}) {
  const executedRaw: unknown[] = [];
  const queriedRaw: string[] = [];
  let sqlIndex = 0;

  const tx = {
    $executeRaw: jest.fn().mockImplementation(async (query: unknown) => {
      executedRaw.push(query);
      return 0;
    }),
    $queryRawUnsafe: jest.fn().mockImplementation(async (sql: string) => {
      queriedRaw.push(sql);
      const rows = options.sqlRowsByIndex?.[sqlIndex] ?? [];
      sqlIndex += 1;
      return rows;
    })
  };

  const prisma = {
    project: {
      findMany: jest.fn().mockResolvedValue(options.projects ?? [])
    },
    projectMember: {
      findMany: jest.fn().mockImplementation(async ({ where }: { where: { projectId: string } }) => {
        return options.membersByProject?.[where.projectId] ?? [];
      })
    },
    userPosition: {
      findMany: jest.fn().mockResolvedValue([])
    },
    position: {
      findMany: jest.fn().mockResolvedValue([])
    },
    user: {
      findMany: jest.fn().mockImplementation(async () => {
        return (options.activeUserIds ?? ["u-fin-dir"]).map((id) => ({ id }));
      })
    },
    $transaction: jest
      .fn()
      .mockImplementation(async (callback: (client: typeof tx) => Promise<unknown>) =>
        callback(tx)
      )
  };

  return {
    prisma: prisma as unknown as PrismaService,
    tx,
    executedRaw,
    queriedRaw
  };
}

describe("daily-operating-reconciliation (read-only)", () => {
  it("validates every global SQL invariant is strictly read-only SELECT", () => {
    expect(GLOBAL_READONLY_SQL_INVARIANTS.length).toBe(5);
    for (const def of GLOBAL_READONLY_SQL_INVARIANTS) {
      expect(() => assertReadOnlySqlOnly(def.sql)).not.toThrow();
    }
    expect(() => assertReadOnlySqlOnly('DELETE FROM "OperatingFact";')).toThrow();
    expect(() => assertReadOnlySqlOnly('SELECT 1; UPDATE "Project" SET name = \'x\';')).toThrow();
  });

  it("queries DutyNotificationOutbox using dead status and nextAttemptAt overdue window (not failed/createdAt)", async () => {
    const outboxDef = GLOBAL_READONLY_SQL_INVARIANTS.find(
      (item) => item.key === "outbox_dead_letters"
    );
    expect(outboxDef).toBeDefined();
    const sql = outboxDef!.sql;

    expect(sql).toMatch(/"status"\s*=\s*'dead'/u);
    expect(sql).not.toMatch(/"status"\s*=\s*'failed'/u);
    expect(sql).toMatch(
      /"status"\s*=\s*'pending'\s+AND\s+"nextAttemptAt"\s*<\s*NOW\(\)\s*-\s*INTERVAL\s*'1 hour'/u
    );
    expect(sql).not.toMatch(/"createdAt"\s*<\s*NOW\(\)/u);
    expect(sql).toMatch(
      /ORDER BY\s+CASE WHEN "status" = 'dead' THEN 0 ELSE 1 END ASC,\s*"nextAttemptAt" ASC,\s*"id" ASC/u
    );

    const statusMatch = /WHERE\s+"status"\s*=\s*'([^']+)'/u.exec(sql);
    const overdueColMatch =
      /\("status"\s*=\s*'pending'\s+AND\s+"([^"]+)"\s*<\s*NOW\(\)\s*-\s*INTERVAL\s*'1 hour'\)/u.exec(
        sql
      );
    expect(statusMatch?.[1]).toBe("dead");
    expect(overdueColMatch?.[1]).toBe("nextAttemptAt");

    const now = new Date("2026-12-12T07:30:00.000Z");
    const cutoffMs = now.getTime() - 60 * 60 * 1000;
    const evaluateOutboxSql = (
      rows: Array<{ id: string; status: string; createdAt: Date; nextAttemptAt: Date }>
    ) => {
      const deadLiteral = statusMatch![1];
      const overdueColumn = overdueColMatch![1] as "createdAt" | "nextAttemptAt";
      return rows
        .filter(
          (row) =>
            row.status === deadLiteral ||
            (row.status === "pending" && row[overdueColumn].getTime() < cutoffMs)
        )
        .sort((a, b) => {
          const rankDiff = (a.status === "dead" ? 0 : 1) - (b.status === "dead" ? 0 : 1);
          if (rankDiff !== 0) return rankDiff;
          const timeDiff = a.nextAttemptAt.getTime() - b.nextAttemptAt.getTime();
          if (timeDiff !== 0) return timeDiff;
          return a.id.localeCompare(b.id);
        })
        .map((row) => ({ ref: row.id }));
    };

    // Legitimately deferred workday-digest pending rows (created >1h ago, nextAttemptAt in future)
    // and invalid/unused 'failed' rows must NOT trigger warning.
    const deferredOnlyRows = evaluateOutboxSql([
      {
        id: "ob-deferred-digest",
        status: "pending",
        createdAt: new Date("2026-12-11T07:48:35.000Z"),
        nextAttemptAt: new Date("2026-12-14T01:30:00.000Z")
      },
      {
        id: "ob-due-recently",
        status: "pending",
        createdAt: new Date("2026-12-12T04:00:00.000Z"),
        nextAttemptAt: new Date("2026-12-12T07:05:00.000Z")
      },
      {
        id: "ob-legacy-failed",
        status: "failed",
        createdAt: new Date("2026-12-10T01:00:00.000Z"),
        nextAttemptAt: new Date("2026-12-10T01:00:00.000Z")
      }
    ]);
    expect(deferredOnlyRows).toEqual([]);

    // Dead rows and pending rows whose nextAttemptAt is >1h in the past MUST trigger warning,
    // with 'dead' rows ordered first and oldest-overdue pending rows next.
    const flaggedRows = evaluateOutboxSql([
      {
        id: "ob-deferred-digest",
        status: "pending",
        createdAt: new Date("2026-12-11T07:48:35.000Z"),
        nextAttemptAt: new Date("2026-12-14T01:30:00.000Z")
      },
      {
        id: "ob-overdue-newer",
        status: "pending",
        createdAt: new Date("2026-12-12T01:00:00.000Z"),
        nextAttemptAt: new Date("2026-12-12T06:00:00.000Z")
      },
      {
        id: "ob-overdue-older",
        status: "pending",
        createdAt: new Date("2026-12-11T08:00:00.000Z"),
        nextAttemptAt: new Date("2026-12-12T04:00:00.000Z")
      },
      {
        id: "ob-dead",
        status: "dead",
        createdAt: new Date("2026-12-12T07:20:00.000Z"),
        nextAttemptAt: new Date("2026-12-12T08:20:00.000Z")
      }
    ]);
    expect(flaggedRows).toEqual([
      { ref: "ob-dead" },
      { ref: "ob-overdue-older" },
      { ref: "ob-overdue-newer" }
    ]);

    const { prisma } = buildMockPrisma({
      projects: [],
      sqlRowsByIndex: [[], [], [], [], flaggedRows]
    });
    const report = await runDailyOperatingReconciliation(
      prisma,
      { replayService: { compareProject: jest.fn() } },
      { now: () => now }
    );
    expect(report.overallStatus).toBe("warning");
    const outboxCheck = report.globalSqlChecks.find((c) => c.key === "outbox_dead_letters");
    expect(outboxCheck?.count).toBe(3);
    expect(outboxCheck?.sampleRefs).toEqual(["ob-dead", "ob-overdue-older", "ob-overdue-newer"]);
  });

  it("reports healthy when all enabled projects have 0 compareProject diffs and 0 SQL violations", async () => {
    const { prisma, tx } = buildMockPrisma({
      projects: [
        {
          id: "p1",
          code: "JGXM-001",
          name: "一号项目",
          operatingLedgerEffectiveDate: new Date("2026-10-16T00:00:00.000Z")
        },
        {
          id: "p2",
          code: "JGXM-002",
          name: "二号项目",
          operatingLedgerEffectiveDate: new Date("2026-10-16T00:00:00.000Z")
        }
      ],
      membersByProject: {
        p1: [
          { userId: "u-staff", positionKey: "finance_staff" },
          { userId: "u-dir", positionKey: "finance_director" }
        ],
        p2: [{ userId: "u-acc", positionKey: "finance_accountant" }]
      },
      activeUserIds: ["u-staff", "u-dir", "u-acc"]
    });

    const compareProject = jest.fn<Promise<OperatingConsistencyReport>, [string, string]>()
      .mockResolvedValueOnce({
        projectId: "p1",
        consistent: true,
        summary: {
          expectedFacts: 6,
          actualFacts: 6,
          expectedImpacts: 12,
          actualImpacts: 12,
          differenceCount: 0
        },
        differences: []
      })
      .mockResolvedValueOnce({
        projectId: "p2",
        consistent: true,
        summary: {
          expectedFacts: 8,
          actualFacts: 8,
          expectedImpacts: 16,
          actualImpacts: 16,
          differenceCount: 0
        },
        differences: []
      });

    const report = await runDailyOperatingReconciliation(
      prisma,
      { replayService: { compareProject } },
      { now: () => new Date("2026-12-11T07:30:00.000Z") }
    );

    expect(compareProject).toHaveBeenNthCalledWith(1, "p1", "u-dir");
    expect(compareProject).toHaveBeenNthCalledWith(2, "p2", "u-acc");
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(report.overallStatus).toBe("healthy");
    expect(report.totals).toEqual({
      projectsScanned: 2,
      projectsConsistent: 2,
      projectsWithDifferences: 0,
      projectsWithErrors: 0,
      totalFacts: 14,
      totalImpacts: 28,
      totalDifferenceCount: 0,
      criticalSqlViolations: 0,
      warningSqlViolations: 0
    });
    expect(report.summary).toContain("2/2 个启用经营账项目全部 0 差异");
    expect(formatDailyReconciliationReport(report)).toContain("JGXM-001 | consistent");
  });

  it("escalates to critical on compareProject differences and isolates per-project errors without aborting remaining projects", async () => {
    const { prisma } = buildMockPrisma({
      projects: [
        {
          id: "p1",
          code: "JGXM-001",
          name: "一号项目",
          operatingLedgerEffectiveDate: new Date("2026-10-16T00:00:00.000Z")
        },
        {
          id: "p2",
          code: "JGXM-002",
          name: "二号项目",
          operatingLedgerEffectiveDate: new Date("2026-10-16T00:00:00.000Z")
        },
        {
          id: "p3",
          code: "JGXM-003",
          name: "三号项目",
          operatingLedgerEffectiveDate: new Date("2026-10-16T00:00:00.000Z")
        }
      ],
      membersByProject: {
        p1: [{ userId: "u-dir", positionKey: "finance_director" }],
        p2: [],
        p3: [{ userId: "u-dir", positionKey: "finance_director" }]
      },
      activeUserIds: ["u-dir"],
      sqlRowsByIndex: [[{ ref: "JS-2026-009" }], [], [], [], [{ ref: "outbox-1" }]]
    });

    const compareProject = jest.fn<Promise<OperatingConsistencyReport>, [string, string]>()
      .mockResolvedValueOnce({
        projectId: "p1",
        consistent: false,
        summary: {
          expectedFacts: 7,
          actualFacts: 6,
          expectedImpacts: 14,
          actualImpacts: 12,
          differenceCount: 1
        },
        differences: [
          {
            kind: "missing_fact",
            sourceType: "expense_claim_payment",
            sourceBusinessId: "ec-1",
            sourceBusinessCode: "BX-2026-001",
            message: "缺少报销实付经营事实"
          }
        ]
      })
      .mockRejectedValueOnce(new Error("permission denied for table witness"));

    const report = await runDailyOperatingReconciliation(
      prisma,
      { replayService: { compareProject } }
    );

    expect(report.overallStatus).toBe("critical");
    expect(report.totals.projectsScanned).toBe(3);
    expect(report.totals.projectsWithDifferences).toBe(1);
    expect(report.totals.projectsWithErrors).toBe(2);
    expect(report.totals.totalDifferenceCount).toBe(1);
    expect(report.totals.criticalSqlViolations).toBe(1);
    expect(report.totals.warningSqlViolations).toBe(1);
    expect(report.projects.map((p) => p.status)).toEqual([
      "diff_detected",
      "missing_finance_actor",
      "error"
    ]);
    expect(report.summary).toContain("JGXM-001(1处)");
    expect(report.summary).toContain("JGXM-002、JGXM-003");
    expect(report.summary).toContain("结算已付金额超过应付上限(1条)");
  });

  it("marks warning when compareProject is 0 diffs and only warning SQL invariants fire", async () => {
    const { prisma } = buildMockPrisma({
      projects: [],
      sqlRowsByIndex: [[], [], [], [], [{ ref: "outbox-99" }]]
    });
    const report = await runDailyOperatingReconciliation(prisma, {
      replayService: { compareProject: jest.fn() }
    });
    expect(report.overallStatus).toBe("warning");
    expect(report.totals.warningSqlViolations).toBe(1);
    expect(report.totals.criticalSqlViolations).toBe(0);
  });

  it("parses CLI args and writes receipt atomically", () => {
    const parsed = parseDailyReconciliationCliArgs([
      "--project-code",
      "JGXM-001",
      "--actor-user-id=u-1",
      "--receipt-file",
      "/tmp/r.json",
      "--skip-sql-checks",
      "--json"
    ]);
    expect(parsed).toEqual({
      projectCode: "JGXM-001",
      actorUserId: "u-1",
      receiptFile: "/tmp/r.json",
      skipSqlChecks: true,
      jsonOnly: true,
      help: false
    });
    expect(() => parseDailyReconciliationCliArgs(["--unknown-flag"])).toThrow();

    const dir = mkdtempSync(join(tmpdir(), "jg-daily-rec-test-"));
    try {
      const target = join(dir, "nested", "receipt.json");
      writeReceiptAtomic(target, {
        schemaVersion: 1,
        mode: "readonly",
        executedAt: "2026-12-11T07:30:00.000Z",
        durationMs: 42,
        projectCodeFilter: null,
        overallStatus: "healthy",
        summary: "ok",
        totals: {
          projectsScanned: 1,
          projectsConsistent: 1,
          projectsWithDifferences: 0,
          projectsWithErrors: 0,
          totalFacts: 6,
          totalImpacts: 12,
          totalDifferenceCount: 0,
          criticalSqlViolations: 0,
          warningSqlViolations: 0
        },
        projects: [],
        globalSqlChecks: []
      });
      const content = JSON.parse(readFileSync(target, "utf8")) as { overallStatus: string };
      expect(content.overallStatus).toBe("healthy");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
