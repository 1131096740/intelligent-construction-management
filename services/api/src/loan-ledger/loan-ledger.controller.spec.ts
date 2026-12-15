import "reflect-metadata";
import { ForbiddenException, RequestMethod } from "@nestjs/common";
import type { ExecutionContext } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { Reflector } from "@nestjs/core";
import type { RoleKey } from "@jiangkong/shared-domain";
import {
  POSITION_SCOPE_KEY,
  REQUIRED_POSITIONS_KEY
} from "../auth/decorators/require-positions.decorator";
import { PermissionGuard } from "../auth/guards/permission.guard";
import { LoanLedgerController } from "./loan-ledger.controller";
import type { LoanLedgerService } from "./loan-ledger.service";

const EXPECTED_D11_ROLES: RoleKey[] = [
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "finance_director",
  "finance_staff",
  "finance_accountant",
  "comprehensive_director"
];

const HANDLER_NAMES = [
  "summary",
  "outbound",
  "employeeLoans",
  "inbound",
  "companyTransfers"
] as const;

function buildGlobalRolePrisma(roleKey: string, isActive = true) {
  return {
    user: {
      findUnique: jest.fn().mockResolvedValue({ isActive })
    },
    userPosition: {
      findMany: jest
        .fn()
        .mockImplementation(({ where }: { where?: { projectId?: unknown } }) =>
          Promise.resolve(where?.projectId === null ? [{ positionId: "pos-1" }] : [])
        )
    },
    projectMember: {
      findMany: jest.fn().mockResolvedValue([])
    },
    position: {
      findMany: jest.fn().mockResolvedValue([{ id: "pos-1", key: roleKey }])
    }
  };
}

function buildProjectOnlyRolePrisma(roleKey: string) {
  return {
    user: {
      findUnique: jest.fn().mockResolvedValue({ isActive: true })
    },
    userPosition: {
      findMany: jest.fn().mockResolvedValue([])
    },
    projectMember: {
      findMany: jest.fn().mockResolvedValue([{ positionKey: roleKey }])
    },
    position: {
      findMany: jest.fn().mockResolvedValue([])
    }
  };
}

function makeContext(handlerName: (typeof HANDLER_NAMES)[number], userId = "user-1"): ExecutionContext {
  const proto = LoanLedgerController.prototype as unknown as Record<string, () => void>;
  return {
    getHandler: () => proto[handlerName]!,
    getClass: () => LoanLedgerController,
    switchToHttp: () => ({
      getRequest: () => ({
        user: { id: userId },
        params: {},
        query: {}
      })
    })
  } as unknown as ExecutionContext;
}

describe("LoanLedgerController D11 security, routing & delegation", () => {
  it("mounts on dedicated top-level /loan-ledgers route (never under /fund-accounts/*)", () => {
    const controllerPath = Reflect.getMetadata(PATH_METADATA, LoanLedgerController);
    expect(controllerPath).toBe("loan-ledgers");
    expect(String(controllerPath).startsWith("fund-accounts")).toBe(false);
  });

  it("exposes strictly read-only GET handlers with exact D11 7-role @RequireGlobalPositions", () => {
    const proto = LoanLedgerController.prototype as unknown as Record<string, object>;
    const methods = Object.getOwnPropertyNames(proto).filter(
      (name) => name !== "constructor" && typeof proto[name] === "function"
    );
    expect(methods.sort()).toEqual([...HANDLER_NAMES].sort());

    const expectedPaths: Record<(typeof HANDLER_NAMES)[number], string> = {
      summary: "summary",
      outbound: "outbound",
      employeeLoans: "employee-loans",
      inbound: "inbound",
      companyTransfers: "company-transfers"
    };

    for (const name of HANDLER_NAMES) {
      const fn = proto[name]!;
      expect(Reflect.getMetadata(METHOD_METADATA, fn)).toBe(RequestMethod.GET);
      expect(Reflect.getMetadata(PATH_METADATA, fn)).toBe(expectedPaths[name]);
      expect(Reflect.getMetadata(POSITION_SCOPE_KEY, fn)).toBe("global");
      expect(Reflect.getMetadata(REQUIRED_POSITIONS_KEY, fn)).toEqual(EXPECTED_D11_ROLES);
    }
  });

  it.each(EXPECTED_D11_ROLES)(
    "PermissionGuard allows global D11 role '%s' across all 5 read endpoints",
    async (roleKey) => {
      const reflector = new Reflector();
      for (const handlerName of HANDLER_NAMES) {
        const prisma = buildGlobalRolePrisma(roleKey);
        const guard = new PermissionGuard(reflector, prisma as never);
        await expect(guard.canActivate(makeContext(handlerName))).resolves.toBe(true);
      }
    }
  );

  it.each([
    "project_manager",
    "comprehensive_staff",
    "employee",
    "contract_director",
    "contract_staff",
    "budget_director",
    "super_admin"
  ])(
    "PermissionGuard rejects non-D11 role '%s' with 403 Forbidden across all 5 endpoints",
    async (roleKey) => {
      const reflector = new Reflector();
      for (const handlerName of HANDLER_NAMES) {
        const prisma = buildGlobalRolePrisma(roleKey);
        const guard = new PermissionGuard(reflector, prisma as never);
        await expect(guard.canActivate(makeContext(handlerName))).rejects.toThrow(
          ForbiddenException
        );
      }
    }
  );

  it("PermissionGuard rejects project-scoped finance_director (must hold global appointment)", async () => {
    const reflector = new Reflector();
    for (const handlerName of HANDLER_NAMES) {
      const prisma = buildProjectOnlyRolePrisma("finance_director");
      const guard = new PermissionGuard(reflector, prisma as never);
      await expect(guard.canActivate(makeContext(handlerName))).rejects.toThrow(
        ForbiddenException
      );
    }
  });

  it("delegates all 5 endpoints to LoanLedgerService with actor id and query params", async () => {
    const serviceMock = {
      summary: jest.fn().mockResolvedValue({ ok: "summary" }),
      outbound: jest.fn().mockResolvedValue({ ok: "outbound" }),
      employeeLoans: jest.fn().mockResolvedValue({ ok: "employeeLoans" }),
      inbound: jest.fn().mockResolvedValue({ ok: "inbound" }),
      companyTransfers: jest.fn().mockResolvedValue({ ok: "companyTransfers" })
    };
    const controller = new LoanLedgerController(serviceMock as unknown as LoanLedgerService);
    const actor = { id: "u-finance" } as never;

    await expect(controller.summary(actor)).resolves.toEqual({ ok: "summary" });
    expect(serviceMock.summary).toHaveBeenCalledWith("u-finance");

    await expect(
      controller.outbound(actor, { view: "by_loan", overdueOnly: "true", keyword: "张三" })
    ).resolves.toEqual({ ok: "outbound" });
    expect(serviceMock.outbound).toHaveBeenCalledWith("u-finance", {
      view: "by_loan",
      overdueOnly: "true",
      keyword: "张三"
    });

    await expect(
      controller.employeeLoans(actor, { onlyOutstanding: "true" })
    ).resolves.toEqual({ ok: "employeeLoans" });
    expect(serviceMock.employeeLoans).toHaveBeenCalledWith("u-finance", {
      onlyOutstanding: "true"
    });

    await expect(controller.inbound(actor, { keyword: "王五" })).resolves.toEqual({
      ok: "inbound"
    });
    expect(serviceMock.inbound).toHaveBeenCalledWith("u-finance", { keyword: "王五" });

    await expect(controller.companyTransfers(actor, { kind: "loan" })).resolves.toEqual({
      ok: "companyTransfers"
    });
    expect(serviceMock.companyTransfers).toHaveBeenCalledWith("u-finance", { kind: "loan" });
  });
});
