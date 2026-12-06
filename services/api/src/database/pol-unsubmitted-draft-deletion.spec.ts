import { readFileSync } from "node:fs";
import * as path from "node:path";
import {
  BadRequestException,
  ConflictException,
  NotFoundException
} from "@nestjs/common";
import { ClearingService } from "../clearing/clearing.service";
import { FundExecutionService } from "../fund-execution/fund-execution.service";
import { NecessaryExpenseReserveService } from "../necessary-expense-reserve/necessary-expense-reserve.service";
import { ProjectFundDisputeService } from "../project-fund-dispute/project-fund-dispute.service";

describe("POL-4 unsubmitted pristine draft deletion (#357/#358)", () => {
  const migrationsRoot = path.resolve(__dirname, "../../prisma/migrations");

  it("includes idempotent deputy_general_manager Position migration (#357)", () => {
    const sql = readFileSync(
      path.join(
        migrationsRoot,
        "20261207000000_deputy_general_manager_position/migration.sql"
      ),
      "utf8"
    );
    expect(sql).toContain("'deputy_general_manager'");
    expect(sql).toContain("ON CONFLICT (\"key\") DO NOTHING");
    expect(sql).toContain("'material_director'");
    expect(sql).toContain("物资部主管");
  });

  it("enforces SECURITY DEFINER, REVOKE FROM PUBLIC, AuditLog, and guard reset in migration #358", () => {
    const sql = readFileSync(
      path.join(
        migrationsRoot,
        "20261207010000_pol_unsubmitted_draft_deletion/migration.sql"
      ),
      "utf8"
    );
    for (const fn of [
      "jg_delete_unsubmitted_fund_execution_draft",
      "jg_delete_unsubmitted_clearing_event_draft",
      "jg_delete_unsubmitted_reserve_entry_draft",
      "jg_delete_unsubmitted_dispute_entry_draft"
    ]) {
      expect(sql).toContain(`CREATE FUNCTION public.${fn}(`);
      expect(sql).toContain(`REVOKE ALL ON FUNCTION public.${fn}(TEXT, TEXT, INTEGER) FROM PUBLIC;`);
    }
    expect(sql.match(/SECURITY DEFINER/gu)?.length).toBeGreaterThanOrEqual(4);
    expect(sql.match(/SET search_path = public, pg_temp/gu)?.length).toBeGreaterThanOrEqual(4);
    expect(sql.match(/INSERT INTO public\."AuditLog"/gu)?.length).toBe(4);
    expect(sql.match(/set_config\('app\.jg_pristine_draft_delete', '0', true\)/gu)?.length).toBeGreaterThanOrEqual(8);
  });

  it("FundExecutionService.deleteDraft validates revision and maps SQL boolean result", async () => {
    const queryRaw = jest.fn();
    const prisma = {
      $transaction: jest.fn(async (work: (tx: unknown) => Promise<unknown>) =>
        work({ $queryRaw: queryRaw })
      )
    };
    const service = new FundExecutionService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );

    await expect(service.deleteDraft("u1", "case-1", 0)).rejects.toBeInstanceOf(BadRequestException);

    queryRaw.mockResolvedValueOnce([{ deleted: false }]);
    await expect(service.deleteDraft("u1", "case-1", 1)).rejects.toBeInstanceOf(ConflictException);

    queryRaw.mockResolvedValueOnce([{ deleted: true }]);
    await expect(service.deleteDraft("u1", "case-1", 1)).resolves.toEqual({
      id: "case-1",
      deleted: true
    });
  });

  it("ClearingService.deleteEventDraft enforces revision, existence, authority, and SQL delete", async () => {
    const queryRaw = jest.fn();
    const findUnique = jest.fn();
    const prisma = {
      $transaction: jest.fn(async (work: (tx: unknown) => Promise<unknown>) =>
        work({
          clearingEvent: { findUnique },
          $queryRaw: queryRaw
        })
      )
    };
    const service = new ClearingService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );
    const resolveIdentity = jest
      .spyOn(service as unknown as { resolveIdentity: jest.Mock }, "resolveIdentity")
      .mockResolvedValue({ actualUserId: "u1", delegatorUserId: null } as never);

    await expect(service.deleteEventDraft("u1", "evt-1", -1)).rejects.toBeInstanceOf(BadRequestException);

    findUnique.mockResolvedValueOnce(null);
    await expect(service.deleteEventDraft("u1", "evt-missing", 1)).rejects.toBeInstanceOf(NotFoundException);

    findUnique.mockResolvedValueOnce({ id: "evt-1", clearingCase: { projectId: "proj-1" } });
    queryRaw.mockResolvedValueOnce([{ deleted: false }]);
    await expect(service.deleteEventDraft("u1", "evt-1", 1)).rejects.toBeInstanceOf(ConflictException);
    expect(resolveIdentity).toHaveBeenCalledWith("u1", undefined, "clearing.prepare", "clearing_project", "proj-1");

    findUnique.mockResolvedValueOnce({ id: "evt-1", clearingCase: { projectId: "proj-1" } });
    queryRaw.mockResolvedValueOnce([{ deleted: true }]);
    await expect(service.deleteEventDraft("u1", "evt-1", 1)).resolves.toEqual({
      id: "evt-1",
      deleted: true
    });
  });

  it("NecessaryExpenseReserveService.deleteDraft enforces revision, existence, permission, and SQL delete", async () => {
    const queryRaw = jest.fn();
    const findUnique = jest.fn();
    const prisma = {
      $transaction: jest.fn(async (work: (tx: unknown) => Promise<unknown>) =>
        work({
          projectNecessaryExpenseReserveEntry: { findUnique },
          $queryRaw: queryRaw
        })
      )
    };
    const service = new NecessaryExpenseReserveService(prisma as never, {} as never, {} as never);
    const requireAction = jest
      .spyOn(service as unknown as { requireAction: jest.Mock }, "requireAction")
      .mockResolvedValue(undefined as never);

    await expect(service.deleteDraft("e1", 0, { userId: "u1" })).rejects.toBeInstanceOf(BadRequestException);

    findUnique.mockResolvedValueOnce(null);
    await expect(service.deleteDraft("e-missing", 1, { userId: "u1" })).rejects.toBeInstanceOf(NotFoundException);

    findUnique.mockResolvedValueOnce({ id: "e1", reserve: { projectId: "p1" } });
    queryRaw.mockResolvedValueOnce([{ deleted: false }]);
    await expect(service.deleteDraft("e1", 1, { userId: "u1" })).rejects.toBeInstanceOf(ConflictException);
    expect(requireAction).toHaveBeenCalledWith(expect.anything(), "u1", "p1", "necessary_expense_reserve.prepare");

    findUnique.mockResolvedValueOnce({ id: "e1", reserve: { projectId: "p1" } });
    queryRaw.mockResolvedValueOnce([{ deleted: true }]);
    await expect(service.deleteDraft("e1", 1, { userId: "u1" })).resolves.toEqual({
      id: "e1",
      deleted: true
    });
  });

  it("ProjectFundDisputeService.deleteDraft enforces revision, existence, permission, and SQL delete", async () => {
    const queryRaw = jest.fn();
    const findUnique = jest.fn();
    const prisma = {
      $transaction: jest.fn(async (work: (tx: unknown) => Promise<unknown>) =>
        work({
          projectFundDisputeEntry: { findUnique },
          $queryRaw: queryRaw
        })
      )
    };
    const service = new ProjectFundDisputeService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );
    const requireAction = jest
      .spyOn(service as unknown as { requireAction: jest.Mock }, "requireAction")
      .mockResolvedValue(undefined as never);

    await expect(service.deleteDraft("d1", 0, { userId: "u1" })).rejects.toBeInstanceOf(BadRequestException);

    findUnique.mockResolvedValueOnce(null);
    await expect(service.deleteDraft("d-missing", 1, { userId: "u1" })).rejects.toBeInstanceOf(NotFoundException);

    findUnique.mockResolvedValueOnce({ id: "d1", dispute: { projectId: "p1" } });
    queryRaw.mockResolvedValueOnce([{ deleted: false }]);
    await expect(service.deleteDraft("d1", 1, { userId: "u1" })).rejects.toBeInstanceOf(ConflictException);
    expect(requireAction).toHaveBeenCalledWith(expect.anything(), "u1", "p1", "project_fund_dispute.prepare");

    findUnique.mockResolvedValueOnce({ id: "d1", dispute: { projectId: "p1" } });
    queryRaw.mockResolvedValueOnce([{ deleted: true }]);
    await expect(service.deleteDraft("d1", 1, { userId: "u1" })).resolves.toEqual({
      id: "d1",
      deleted: true
    });
  });
});
