import type { RoleKey } from "@jiangkong/shared-domain";
import { BadRequestException, ForbiddenException } from "@nestjs/common";
import {
  assertPaymentExecutionAuthority,
  DIRECTOR_PROXY_REASON_REQUIRED_MESSAGE,
  paymentExecutionAuditMetadata,
  resolveCompanyExecutionCapability
} from "./payment-execution-authority";

function createMockTx(options: {
  custodianId?: string | null;
  globalRoles?: readonly RoleKey[];
  isActive?: boolean;
}) {
  const roles = options.globalRoles ?? [];
  return {
    user: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ isActive: options.isActive ?? true })
    },
    userPosition: {
      findMany: jest
        .fn()
        .mockResolvedValue(roles.map((role, index) => ({ positionId: `pos-${index}-${role}` })))
    },
    position: {
      findMany: jest
        .fn()
        .mockResolvedValue(roles.map((role, index) => ({ id: `pos-${index}-${role}`, key: role })))
    },
    publicCashCustody: {
      findUnique: jest.fn().mockResolvedValue(
        options.custodianId === undefined || options.custodianId === null
          ? null
          : { currentCustodianId: options.custodianId }
      )
    },
    registeredFundAccount: {
      findUnique: jest.fn().mockResolvedValue({ id: "cash-account-1" })
    }
  };
}

describe("assertPaymentExecutionAuthority", () => {
  describe("public_cash account", () => {
    it("allows active global comprehensive_director who is the current custodian", async () => {
      const tx = createMockTx({ custodianId: "keeper-1" });
      await expect(
        assertPaymentExecutionAuthority(tx as never, {
          actorUserId: "keeper-1",
          accountKind: "public_cash",
          accountId: "cash-account-1",
          globalRoles: ["comprehensive_director"]
        })
      ).resolves.toEqual({
        mode: "public_cash_custodian",
        directorProxyReason: null
      });
    });

    it("rejects directorProxyReason on public_cash with 400", async () => {
      const tx = createMockTx({ custodianId: "keeper-1" });
      await expect(
        assertPaymentExecutionAuthority(tx as never, {
          actorUserId: "keeper-1",
          accountKind: "public_cash",
          accountId: "cash-account-1",
          directorProxyReason: "代办原因",
          globalRoles: ["comprehensive_director"]
        })
      ).rejects.toThrow(BadRequestException);
    });

    it("rejects non-custodian comprehensive_director with 403", async () => {
      const tx = createMockTx({ custodianId: "keeper-other" });
      await expect(
        assertPaymentExecutionAuthority(tx as never, {
          actorUserId: "keeper-1",
          accountKind: "public_cash",
          accountId: "cash-account-1",
          globalRoles: ["comprehensive_director"]
        })
      ).rejects.toThrow(ForbiddenException);
    });

    it("rejects public_cash when no custodian is assigned", async () => {
      const tx = createMockTx({ custodianId: null });
      await expect(
        assertPaymentExecutionAuthority(tx as never, {
          actorUserId: "keeper-1",
          accountKind: "public_cash",
          accountId: "cash-account-1",
          globalRoles: ["comprehensive_director"]
        })
      ).rejects.toThrow(ForbiddenException);
    });

    it.each([
      ["finance_staff"],
      ["finance_director"],
      ["finance_accountant"],
      ["super_admin"]
    ] as const)("strictly rejects %s on public_cash with 403", async (role) => {
      const tx = createMockTx({ custodianId: "actor-1", globalRoles: [role] });
      await expect(
        assertPaymentExecutionAuthority(tx as never, {
          actorUserId: "actor-1",
          accountKind: "public_cash",
          accountId: "cash-account-1",
          globalRoles: [role]
        })
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe("company account", () => {
    it("allows finance_staff directly as cashier without proxy reason", async () => {
      const tx = createMockTx({});
      await expect(
        assertPaymentExecutionAuthority(tx as never, {
          actorUserId: "cashier-1",
          accountKind: "company",
          accountId: "company-account-1",
          globalRoles: ["finance_staff"]
        })
      ).resolves.toEqual({
        mode: "cashier",
        directorProxyReason: null
      });
    });

    it("treats dual-role finance_staff + finance_director as cashier", async () => {
      const tx = createMockTx({});
      await expect(
        assertPaymentExecutionAuthority(tx as never, {
          actorUserId: "dual-1",
          accountKind: "company",
          accountId: "company-account-1",
          globalRoles: ["finance_staff", "finance_director"]
        })
      ).resolves.toEqual({
        mode: "cashier",
        directorProxyReason: null
      });
    });

    it("allows finance_director as director_proxy with valid 2..500 char reason", async () => {
      const tx = createMockTx({});
      const result = await assertPaymentExecutionAuthority(tx as never, {
        actorUserId: "director-1",
        accountKind: "company",
        accountId: "company-account-1",
        directorProxyReason: "  出纳请假，财务主管代为办理对公付款  ",
        globalRoles: ["finance_director"]
      });
      expect(result).toEqual({
        mode: "director_proxy",
        directorProxyReason: "出纳请假，财务主管代为办理对公付款"
      });
      expect(paymentExecutionAuditMetadata(result)).toEqual({
        executedAsDirectorProxy: true,
        directorProxyReason: "出纳请假，财务主管代为办理对公付款"
      });
    });

    it.each([
      ["missing", undefined],
      ["empty", ""],
      ["whitespace", "   "],
      ["too short (1 char)", "急"],
      ["too long (501 chars)", "代".repeat(501)]
    ])(
      "rejects finance_director on company account when directorProxyReason is %s with 400",
      async (_label, reason) => {
        const tx = createMockTx({});
        await expect(
          assertPaymentExecutionAuthority(tx as never, {
            actorUserId: "director-1",
            accountKind: "company",
            accountId: "company-account-1",
            directorProxyReason: reason,
            globalRoles: ["finance_director"]
          })
        ).rejects.toThrow(
          new BadRequestException(DIRECTOR_PROXY_REASON_REQUIRED_MESSAGE)
        );
      }
    );

    it.each([
      ["finance_accountant"],
      ["comprehensive_director"],
      ["chairman"],
      ["super_admin"]
    ] as const)("rejects %s on company account with 403", async (role) => {
      const tx = createMockTx({});
      await expect(
        assertPaymentExecutionAuthority(tx as never, {
          actorUserId: "actor-1",
          accountKind: "company",
          accountId: "company-account-1",
          directorProxyReason: "不应该放行",
          globalRoles: [role]
        })
      ).rejects.toThrow(ForbiddenException);
    });

    it("resolves global roles from transaction when not passed explicitly", async () => {
      const tx = createMockTx({ globalRoles: ["finance_director"] });
      await expect(
        assertPaymentExecutionAuthority(tx as never, {
          actorUserId: "director-1",
          accountKind: "company",
          accountId: "company-account-1",
          directorProxyReason: "出纳休假代办"
        })
      ).resolves.toEqual({
        mode: "director_proxy",
        directorProxyReason: "出纳休假代办"
      });
    });
  });

  describe("resolveCompanyExecutionCapability", () => {
    it("returns cashier for finance_staff, director_proxy for finance_director, false otherwise", () => {
      expect(resolveCompanyExecutionCapability(["finance_staff"])).toEqual({
        canExecute: true,
        executionMode: "cashier",
        requiresDirectorProxyReason: false
      });
      expect(resolveCompanyExecutionCapability(["finance_director"])).toEqual({
        canExecute: true,
        executionMode: "director_proxy",
        requiresDirectorProxyReason: true
      });
      expect(resolveCompanyExecutionCapability(["finance_accountant"])).toEqual({
        canExecute: false,
        executionMode: null,
        requiresDirectorProxyReason: false
      });
      expect(resolveCompanyExecutionCapability(["comprehensive_director"])).toEqual({
        canExecute: false,
        executionMode: null,
        requiresDirectorProxyReason: false
      });
    });
  });
});
