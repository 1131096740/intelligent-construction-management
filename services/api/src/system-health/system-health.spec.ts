import { ForbiddenException, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PermissionGuard } from "../auth/guards/permission.guard";
import { SystemHealthController } from "./system-health.controller";
import { SystemHealthService } from "./system-health.service";

function makeExecutionContext(
  handler: (...args: unknown[]) => unknown,
  controllerClass: new (...args: never[]) => unknown,
  userId: string
): ExecutionContext {
  const request = {
    user: { id: userId, name: "测试账号", phone: "13800000001" },
    params: {},
    query: {},
    body: {},
    headers: {}
  };
  return {
    getHandler: () => handler,
    getClass: () => controllerClass,
    switchToHttp: () => ({
      getRequest: () => request
    })
  } as unknown as ExecutionContext;
}

describe("SystemHealthController & SystemHealthService", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "jg-sys-health-test-"));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  describe("strict RBAC on GET /system-health/overview", () => {
    function buildGuardForRole(roleKey: string, isGlobal = true) {
      const prisma = {
        userPosition: {
          findMany: jest.fn().mockResolvedValue([
            { userId: "actor-1", positionId: "pos-1", projectId: isGlobal ? null : "proj-1" }
          ])
        },
        position: {
          findMany: jest.fn().mockResolvedValue([{ id: "pos-1", key: roleKey }])
        },
        projectMember: {
          findMany: jest.fn().mockResolvedValue([])
        }
      };
      const spotAccess = { canAccess: jest.fn().mockResolvedValue(false) };
      const companyRoles = { resolve: jest.fn().mockResolvedValue([]) };
      return new PermissionGuard(
        new Reflector(),
        prisma as never,
        spotAccess as never,
        companyRoles as never
      );
    }

    it.each(["chairman", "general_manager", "super_admin"])(
      "allows %s to access GET /system-health/overview",
      async (roleKey) => {
        const guard = buildGuardForRole(roleKey, true);
        const context = makeExecutionContext(
          SystemHealthController.prototype.overview,
          SystemHealthController,
          "actor-1"
        );
        await expect(guard.canActivate(context)).resolves.toBe(true);
      }
    );

    it.each([
      "finance_director",
      "contract_director",
      "project_manager",
      "finance_accountant",
      "finance_staff",
      "contract_staff",
      "employee"
    ])("rejects %s with 403 Forbidden", async (roleKey) => {
      const guard = buildGuardForRole(roleKey, true);
      const context = makeExecutionContext(
        SystemHealthController.prototype.overview,
        SystemHealthController,
        "actor-1"
      );
      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe("overview telemetry, receipt sanitization, and zero secret exposure", () => {
    it("returns structured health overview with allowlisted host receipts and strips secrets", async () => {
      const memSpy = jest.spyOn(process, "memoryUsage").mockReturnValue({
        rss: 180 * 1024 * 1024,
        heapTotal: 128 * 1024 * 1024,
        heapUsed: 92 * 1024 * 1024,
        external: 12 * 1024 * 1024,
        arrayBuffers: 4 * 1024 * 1024
      });
      try {
      const backupFile = join(tempDir, "backup-status.json");
      const drillFile = join(tempDir, "restore-drill-receipt.json");
      writeFileSync(
        backupFile,
        JSON.stringify({
          lastBackupAt: "2026-12-10T03:00:05.000Z",
          lastBackupStatus: "ok",
          lastBackupSizeBytes: 52_428_800,
          certDaysRemaining: 62,
          diskUsedPercent: 36,
          databaseUrl: "local-redacted-dsn-marker",
          cosSecretKey: "x".repeat(24)
        })
      );
      writeFileSync(
        drillFile,
        JSON.stringify({
          executedAt: "2026-12-01T04:10:00.000Z",
          status: "passed",
          summary: "月度 COS 恢复演练通过（385 项迁移、核心表行数与资金核对一致）",
          rawCommand: "should-not-leak"
        })
      );

      const prisma = {
        $queryRaw: jest
          .fn()
          .mockResolvedValueOnce([{ ready: 1 }])
          .mockResolvedValueOnce([{ appliedCount: 385, latestMigration: "20261210_baseline" }]),
        dutyNotificationOutbox: {
          count: jest.fn().mockResolvedValueOnce(2).mockResolvedValueOnce(0)
        },
        auditLog: {
          count: jest.fn().mockResolvedValueOnce(0).mockResolvedValueOnce(3)
        }
      };

      const service = new SystemHealthService(prisma as never);
      const overview = await service.getOverview({
        NODE_ENV: "test",
        BACKGROUND_WORKERS_ENABLED: "true",
        SYSTEM_HEALTH_BACKUP_STATUS_FILE: backupFile,
        SYSTEM_HEALTH_RESTORE_DRILL_RECEIPT_FILE: drillFile,
        DATABASE_URL: "local-env-dsn-marker"
      });

      expect(overview.overallStatus).toBe("healthy");
      expect(overview.database.status).toBe("ok");
      expect(overview.database.appliedMigrationCount).toBe(385);
      expect(overview.outbox).toEqual({ status: "ok", pendingCount: 2, failedCount: 0 });
      expect(overview.security).toEqual({
        status: "ok",
        windowDays: 7,
        massDownloadAlertCount: 0,
        failedLoginCount: 3
      });
      expect(overview.backupAndDrill.status).toBe("ok");
      expect(overview.backupAndDrill.diskUsedPercent).toBe(36);
      expect(overview.backupAndDrill.certDaysRemaining).toBe(62);

      const serialized = JSON.stringify(overview);
      expect(serialized).not.toContain("local-redacted-dsn-marker");
      expect(serialized).not.toContain("x".repeat(24));
      expect(serialized).not.toContain("should-not-leak");
      expect(serialized).not.toContain("local-env-dsn-marker");
      expect(serialized).not.toContain(backupFile);
      expect(serialized).not.toContain(drillFile);
      } finally {
        memSpy.mockRestore();
      }
    });

    it("ignores symlinked receipt files and degrades cleanly on DB outage or security alerts", async () => {
      const targetFile = join(tempDir, "real.json");
      const linkFile = join(tempDir, "link.json");
      writeFileSync(targetFile, JSON.stringify({ status: "ok", summary: "symlinked" }));
      symlinkSync(targetFile, linkFile);

      const prisma = {
        $queryRaw: jest.fn().mockRejectedValue(new Error("connection refused: local-db-marker")),
        dutyNotificationOutbox: {
          count: jest.fn().mockResolvedValueOnce(0).mockResolvedValueOnce(4)
        },
        auditLog: {
          count: jest.fn().mockResolvedValueOnce(2).mockResolvedValueOnce(12)
        }
      };

      const service = new SystemHealthService(prisma as never);
      const overview = await service.getOverview({
        SYSTEM_HEALTH_BACKUP_STATUS_FILE: linkFile
      });

      expect(overview.overallStatus).toBe("critical");
      expect(overview.database.status).toBe("error");
      expect(overview.backupAndDrill.status).toBe("unconfigured");
      expect(overview.security.status).toBe("warning");
      expect(overview.outbox.status).toBe("warning");
      expect(JSON.stringify(overview)).not.toContain("local-db-marker");
    });

    it("surfaces daily_reconciliation indicator when configured and escalates overallStatus on differences", async () => {
      const memSpy = jest.spyOn(process, "memoryUsage").mockReturnValue({
        rss: 180 * 1024 * 1024,
        heapTotal: 128 * 1024 * 1024,
        heapUsed: 92 * 1024 * 1024,
        external: 12 * 1024 * 1024,
        arrayBuffers: 4 * 1024 * 1024
      });
      try {
        const okReceipt = join(tempDir, "daily-reconciliation-ok.json");
        writeFileSync(
          okReceipt,
          JSON.stringify({
            executedAt: new Date().toISOString(),
            overallStatus: "healthy",
            runtimeHealthStatus: "ok",
            summary: "每日只读对账通过：6/6 个项目 0 差异",
            totals: {
              projectsScanned: 6,
              projectsConsistent: 6,
              totalDifferenceCount: 0,
              projectsWithErrors: 0,
              totalFacts: 29,
              criticalSqlViolations: 0,
              warningSqlViolations: 0
            },
            secretLeak: "should-never-appear"
          })
        );

        const makePrisma = () => ({
          $queryRaw: jest
            .fn()
            .mockResolvedValueOnce([{ ready: 1 }])
            .mockResolvedValueOnce([{ appliedCount: 387, latestMigration: "20261211_latest" }]),
          dutyNotificationOutbox: {
            count: jest.fn().mockResolvedValueOnce(0).mockResolvedValueOnce(0)
          },
          auditLog: {
            count: jest.fn().mockResolvedValueOnce(0).mockResolvedValueOnce(0)
          }
        });

        const serviceOk = new SystemHealthService(makePrisma() as never);
        const overviewOk = await serviceOk.getOverview({
          SYSTEM_HEALTH_RECONCILIATION_RECEIPT_FILE: okReceipt
        });
        const recOk = overviewOk.indicators.find((i) => i.key === "daily_reconciliation");
        expect(recOk).toBeDefined();
        expect(recOk?.status).toBe("ok");
        expect(recOk?.statusLabel).toBe("0 差异");
        expect(recOk?.value).toBe("6/6 项目 0 差异");
        expect(overviewOk.overallStatus).toBe("healthy");
        expect(JSON.stringify(overviewOk)).not.toContain("should-never-appear");
        expect(JSON.stringify(overviewOk)).not.toContain(okReceipt);

        const diffReceipt = join(tempDir, "daily-reconciliation-diff.json");
        writeFileSync(
          diffReceipt,
          JSON.stringify({
            executedAt: new Date().toISOString(),
            overallStatus: "critical",
            runtimeHealthStatus: "ok",
            summary: "发现 1 个项目存在经营账差异（共 2 处：JGXM-001(2处)）",
            totals: {
              projectsScanned: 6,
              projectsConsistent: 5,
              totalDifferenceCount: 2,
              projectsWithErrors: 0,
              totalFacts: 29,
              criticalSqlViolations: 0,
              warningSqlViolations: 0
            }
          })
        );
        const serviceDiff = new SystemHealthService(makePrisma() as never);
        const overviewDiff = await serviceDiff.getOverview({
          SYSTEM_HEALTH_RECONCILIATION_RECEIPT_FILE: diffReceipt
        });
        const recDiff = overviewDiff.indicators.find((i) => i.key === "daily_reconciliation");
        expect(recDiff?.status).toBe("error");
        expect(recDiff?.statusLabel).toBe("发现差异");
        expect(recDiff?.value).toBe("发现 2 处对账差异");
        expect(overviewDiff.overallStatus).toBe("critical");

        const staleReceipt = join(tempDir, "daily-reconciliation-stale.json");
        writeFileSync(
          staleReceipt,
          JSON.stringify({
            executedAt: new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString(),
            overallStatus: "healthy",
            runtimeHealthStatus: "ok",
            totals: {
              projectsScanned: 6,
              projectsConsistent: 6,
              totalDifferenceCount: 0
            }
          })
        );
        const serviceStale = new SystemHealthService(makePrisma() as never);
        const overviewStale = await serviceStale.getOverview({
          SYSTEM_HEALTH_RECONCILIATION_RECEIPT_FILE: staleReceipt
        });
        const recStale = overviewStale.indicators.find((i) => i.key === "daily_reconciliation");
        expect(recStale?.status).toBe("warning");
        expect(recStale?.statusLabel).toBe("回执过期");
        expect(overviewStale.overallStatus).toBe("warning");
      } finally {
        memSpy.mockRestore();
      }
    });
  });
});
