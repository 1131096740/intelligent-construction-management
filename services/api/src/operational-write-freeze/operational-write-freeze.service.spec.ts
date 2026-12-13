import type { AuditService } from "../audit/audit.service";
import type { PrismaService } from "../database/prisma.service";
import { OperationalWriteFreezeService } from "./operational-write-freeze.service";

interface StoredAuditRow {
  action: string;
  businessType: string | null;
  actorUserId: string | null;
  metadata: Record<string, unknown>;
}

function createServiceHarness(initialRows: StoredAuditRow[] = []) {
  const rows = [...initialRows];
  const findFirst = jest.fn(async ({ where }: { where: { action: string } }) => {
    const matching = rows.filter((row) => row.action === where.action);
    return matching.length > 0 ? matching[matching.length - 1] : null;
  });
  const create = jest.fn(
    async ({
      data
    }: {
      data: {
        action: string;
        businessType?: string | null;
        actorUserId?: string | null;
        metadata?: Record<string, unknown>;
      };
    }) => {
      const stored: StoredAuditRow = {
        action: data.action,
        businessType: data.businessType ?? null,
        actorUserId: data.actorUserId ?? null,
        metadata: (data.metadata ?? {}) as Record<string, unknown>
      };
      rows.push(stored);
      return stored;
    }
  );
  const prisma = {
    auditLog: { findFirst, create }
  } as unknown as PrismaService;
  const audit = {
    record: jest.fn(
      async (
        _client: unknown,
        input: {
          actorUserId?: string | null;
          action: string;
          businessType?: string | null;
          metadata?: Record<string, unknown>;
        }
      ) =>
        create({
          data: {
            actorUserId: input.actorUserId ?? null,
            action: input.action,
            businessType: input.businessType ?? null,
            metadata: input.metadata
          }
        })
    )
  } as unknown as AuditService;

  const service = new OperationalWriteFreezeService(prisma, audit);
  return { service, prisma, audit, rows, findFirst, create };
}

describe("OperationalWriteFreezeService (startup audit & state helpers)", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.restoreAllMocks();
  });

  it("skips writing an audit record on first startup when freeze mode is off", async () => {
    delete process.env.OPERATIONAL_WRITE_FREEZE_MODE;
    delete process.env.OPERATIONAL_WRITE_FREEZE_MODULES;
    delete process.env.SKIP_DATABASE_CONNECT;

    const { service, rows, audit } = createServiceHarness();
    const wrote = await service.recordFreezeStateAuditIfChanged();
    expect(wrote).toBe(false);
    expect(audit.record).not.toHaveBeenCalled();
    expect(rows).toHaveLength(0);
  });

  it("writes system.write_freeze.state on first startup when freeze mode is non-off and stays idempotent on repeat", async () => {
    process.env.OPERATIONAL_WRITE_FREEZE_MODE = "modules";
    process.env.OPERATIONAL_WRITE_FREEZE_MODULES = "settlement,payment";
    delete process.env.SKIP_DATABASE_CONNECT;

    const { service, rows, audit } = createServiceHarness();
    const firstWrite = await service.recordFreezeStateAuditIfChanged();
    expect(firstWrite).toBe(true);
    expect(audit.record).toHaveBeenCalledTimes(1);
    expect(rows[0]).toEqual({
      action: "system.write_freeze.state",
      businessType: "operational_write_freeze",
      actorUserId: null,
      metadata: {
        previousMode: null,
        previousModules: [],
        mode: "modules",
        modules: ["payment", "settlement"],
        source: "runtime_startup"
      }
    });

    // Re-running with the same active configuration (even in different order) must NOT spam AuditLog.
    process.env.OPERATIONAL_WRITE_FREEZE_MODULES = "payment,settlement";
    const repeatWrite = await service.recordFreezeStateAuditIfChanged();
    expect(repeatWrite).toBe(false);
    expect(rows).toHaveLength(1);
  });

  it("records state transitions across all -> modules -> off and stops repeating once off", async () => {
    delete process.env.SKIP_DATABASE_CONNECT;
    const { service, rows } = createServiceHarness();

    process.env.OPERATIONAL_WRITE_FREEZE_MODE = "all";
    delete process.env.OPERATIONAL_WRITE_FREEZE_MODULES;
    expect(await service.recordFreezeStateAuditIfChanged()).toBe(true);
    expect(rows[0].metadata).toEqual({
      previousMode: null,
      previousModules: [],
      mode: "all",
      modules: [],
      source: "runtime_startup"
    });

    process.env.OPERATIONAL_WRITE_FREEZE_MODE = "modules";
    process.env.OPERATIONAL_WRITE_FREEZE_MODULES = "finance";
    expect(await service.recordFreezeStateAuditIfChanged()).toBe(true);
    expect(rows[1].metadata).toEqual({
      previousMode: "all",
      previousModules: [],
      mode: "modules",
      modules: ["finance"],
      source: "runtime_startup"
    });

    process.env.OPERATIONAL_WRITE_FREEZE_MODE = "off";
    delete process.env.OPERATIONAL_WRITE_FREEZE_MODULES;
    expect(await service.recordFreezeStateAuditIfChanged()).toBe(true);
    expect(rows[2].metadata).toEqual({
      previousMode: "modules",
      previousModules: ["finance"],
      mode: "off",
      modules: [],
      source: "runtime_startup"
    });

    expect(await service.recordFreezeStateAuditIfChanged()).toBe(false);
    expect(rows).toHaveLength(3);
  });

  it("only runs startup audit in non-test, non-SKIP_DATABASE_CONNECT environments and swallows errors safely", async () => {
    process.env.OPERATIONAL_WRITE_FREEZE_MODE = "all";
    delete process.env.OPERATIONAL_WRITE_FREEZE_MODULES;

    const { service, rows, findFirst } = createServiceHarness();

    process.env.NODE_ENV = "test";
    delete process.env.SKIP_DATABASE_CONNECT;
    await service.onModuleInit();
    expect(findFirst).not.toHaveBeenCalled();
    expect(rows).toHaveLength(0);

    process.env.NODE_ENV = "production";
    process.env.SKIP_DATABASE_CONNECT = "true";
    await service.onModuleInit();
    expect(findFirst).not.toHaveBeenCalled();
    expect(rows).toHaveLength(0);

    delete process.env.SKIP_DATABASE_CONNECT;
    await service.onModuleInit();
    expect(findFirst).toHaveBeenCalledTimes(1);
    expect(rows).toHaveLength(1);

    // Invalid configuration or DB outage never blocks service startup.
    process.env.OPERATIONAL_WRITE_FREEZE_MODE = "broken";
    await expect(service.onModuleInit()).resolves.toBeUndefined();

    process.env.OPERATIONAL_WRITE_FREEZE_MODE = "all";
    findFirst.mockRejectedValueOnce(new Error("db offline"));
    await expect(service.onModuleInit()).resolves.toBeUndefined();
  });

  it("exposes isAllFrozen and isAnyFrozen helpers", () => {
    const service = new OperationalWriteFreezeService();

    delete process.env.OPERATIONAL_WRITE_FREEZE_MODE;
    delete process.env.OPERATIONAL_WRITE_FREEZE_MODULES;
    expect(service.isAllFrozen()).toBe(false);
    expect(service.isAnyFrozen(["payment", "contract"])).toBe(false);

    process.env.OPERATIONAL_WRITE_FREEZE_MODE = "modules";
    process.env.OPERATIONAL_WRITE_FREEZE_MODULES = "finance";
    expect(service.isAllFrozen()).toBe(false);
    expect(service.isAnyFrozen(["payment", "finance"])).toBe(true);
    expect(service.isAnyFrozen(["payment", "contract"])).toBe(false);

    process.env.OPERATIONAL_WRITE_FREEZE_MODE = "all";
    delete process.env.OPERATIONAL_WRITE_FREEZE_MODULES;
    expect(service.isAllFrozen()).toBe(true);
    expect(service.isAnyFrozen([])).toBe(true);
    expect(service.isAnyFrozen(["contract"])).toBe(true);
  });
});
