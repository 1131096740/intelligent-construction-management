import { createHmac } from "node:crypto";
import {
  ForbiddenException,
  ServiceUnavailableException,
  UnauthorizedException
} from "@nestjs/common";
import {
  JXC_INTEGRATION_ALLOWED_ROLE_KEYS,
  ROLE_KEYS,
  type RoleKey
} from "@jiangkong/shared-domain";
import { AuditService } from "../../audit/audit.service";
import { JxcSsoService } from "./jxc-sso.service";

const VALID_SECRET = "track2-test-jxc-sso-secret-2026";
const VALID_BASE_URL = "https://jxc.jgzg.site/";

function createMockPrisma(options: {
  user?: { id: string; name: string; isActive: boolean } | null;
  globalRoles?: RoleKey[];
  projectPositionRoles?: Array<{ projectId: string; role: RoleKey }>;
  projectMemberRoles?: RoleKey[];
}) {
  const userPositions: Array<{ positionId: string; projectId: string | null }> = [];
  const positions: Array<{ id: string; key: string }> = [];
  let idx = 1;

  for (const role of options.globalRoles ?? []) {
    const id = `pos-global-${idx++}`;
    userPositions.push({ positionId: id, projectId: null });
    positions.push({ id, key: role });
  }
  for (const entry of options.projectPositionRoles ?? []) {
    const id = `pos-proj-${idx++}`;
    userPositions.push({ positionId: id, projectId: entry.projectId });
    positions.push({ id, key: entry.role });
  }

  const projectMembers = (options.projectMemberRoles ?? []).map((role, index) => ({
    id: `pm-${index + 1}`,
    positionKey: role
  }));

  const auditCreate = jest.fn().mockResolvedValue({ id: "audit-1" });

  return {
    prisma: {
      user: {
        findUnique: jest.fn().mockResolvedValue(
          options.user === undefined
            ? { id: "user-1", name: "测试用户", isActive: true }
            : options.user
        )
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue(userPositions)
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue(projectMembers)
      },
      position: {
        findMany: jest.fn().mockResolvedValue(positions)
      },
      auditLog: {
        create: auditCreate
      }
    },
    auditCreate
  };
}

describe("JxcSsoService", () => {
  const originalSecret = process.env.JXC_SSO_SECRET;
  const originalBaseUrl = process.env.JXC_BASE_URL;

  beforeEach(() => {
    process.env.JXC_SSO_SECRET = VALID_SECRET;
    process.env.JXC_BASE_URL = VALID_BASE_URL;
  });

  afterAll(() => {
    if (originalSecret === undefined) delete process.env.JXC_SSO_SECRET;
    else process.env.JXC_SSO_SECRET = originalSecret;
    if (originalBaseUrl === undefined) delete process.env.JXC_BASE_URL;
    else process.env.JXC_BASE_URL = originalBaseUrl;
  });

  it.each([
    "super_admin",
    "chairman",
    "general_manager",
    "deputy_general_manager",
    "finance_director",
    "finance_staff",
    "material_director"
  ] as const)("issues a valid signed ticket and audit log for global allowed role %s", async (role) => {
    const { prisma, auditCreate } = createMockPrisma({
      user: { id: `u-${role}`, name: `用户-${role}`, isActive: true },
      globalRoles: [role]
    });
    const service = new JxcSsoService(prisma as never, new AuditService(prisma as never));

    const result = await service.issueTicket(
      { id: `u-${role}`, name: `用户-${role}`, phone: null },
      1_796_493_000_000
    );

    expect(result.expiresInSeconds).toBe(30);
    const parsedUrl = new URL(result.launchUrl);
    expect(parsedUrl.origin).toBe("https://jxc.jgzg.site");
    expect(parsedUrl.pathname).toBe("/api/v1/sso/callback");

    const ticket = parsedUrl.searchParams.get("ticket");
    expect(ticket).toBeTruthy();
    const [payloadB64Url, sigB64Url] = ticket!.split(".");
    const expectedSig = createHmac("sha256", VALID_SECRET)
      .update(payloadB64Url)
      .digest("base64url");
    expect(sigB64Url).toBe(expectedSig);

    const payload = JSON.parse(Buffer.from(payloadB64Url, "base64url").toString("utf8"));
    expect(payload).toMatchObject({
      v: 1,
      iss: "jiangkong-api",
      aud: "jiancai-jinxiaocun",
      iat: 1_796_493_000,
      exp: 1_796_493_030,
      sub: `u-${role}`,
      name: `用户-${role}`,
      roleKeys: [role],
      globalRoleKeys: [role]
    });
    expect(typeof payload.jti).toBe("string");
    expect(payload.jti.length).toBeGreaterThan(0);

    expect(auditCreate).toHaveBeenCalledTimes(1);
    const auditArg = auditCreate.mock.calls[0][0];
    expect(auditArg.data).toMatchObject({
      actorUserId: `u-${role}`,
      action: "integration.jxc.sso_ticket",
      businessType: "jxc_integration",
      businessId: payload.jti,
      metadata: {
        jti: payload.jti,
        target: "jiancai-jinxiaocun",
        roleKeys: [role],
        globalRoleKeys: [role]
      }
    });

    const serializedAudit = JSON.stringify(auditArg);
    expect(serializedAudit).not.toContain(ticket!);
    expect(serializedAudit).not.toContain(sigB64Url);
    expect(serializedAudit).not.toContain(result.launchUrl);
    expect(serializedAudit).not.toContain(VALID_SECRET);
  });

  it("issues a ticket for project-scoped material_staff (via projectMember and userPosition)", async () => {
    for (const source of ["projectMember", "userPosition"] as const) {
      const { prisma, auditCreate } = createMockPrisma(
        source === "projectMember"
          ? {
              user: { id: "u-mat-staff", name: "物资员甲", isActive: true },
              projectMemberRoles: ["material_staff"]
            }
          : {
              user: { id: "u-mat-staff", name: "物资员甲", isActive: true },
              projectPositionRoles: [{ projectId: "proj-1", role: "material_staff" }]
            }
      );
      const service = new JxcSsoService(prisma as never, new AuditService(prisma as never));
      const result = await service.issueTicket(
        { id: "u-mat-staff", name: "物资员甲", phone: null },
        1_796_493_100_000
      );

      const ticket = new URL(result.launchUrl).searchParams.get("ticket")!;
      const payload = JSON.parse(Buffer.from(ticket.split(".")[0], "base64url").toString("utf8"));
      expect(payload.roleKeys).toEqual(["material_staff"]);
      expect(payload.globalRoleKeys).toEqual([]);
      expect(auditCreate).toHaveBeenCalledTimes(1);
    }
  });

  it("rejects all 13 unauthorized roles with 403 and writes no audit log", async () => {
    const allowedSet = new Set<RoleKey>(JXC_INTEGRATION_ALLOWED_ROLE_KEYS);
    const forbiddenRoles = ROLE_KEYS.filter((role) => !allowedSet.has(role));
    expect(forbiddenRoles).toHaveLength(13);

    for (const role of forbiddenRoles) {
      const { prisma, auditCreate } = createMockPrisma({
        user: { id: `u-${role}`, name: `禁止-${role}`, isActive: true },
        globalRoles: [role],
        projectMemberRoles: [role]
      });
      const service = new JxcSsoService(prisma as never, new AuditService(prisma as never));

      await expect(
        service.issueTicket({ id: `u-${role}`, name: `禁止-${role}`, phone: null })
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(auditCreate).not.toHaveBeenCalled();
    }
  });

  it("does not allow a corrupt project-scoped super_admin assignment to escalate", async () => {
    const { prisma, auditCreate } = createMockPrisma({
      user: { id: "u-corrupt", name: "异常角色", isActive: true },
      projectPositionRoles: [{ projectId: "proj-1", role: "super_admin" }],
      projectMemberRoles: ["super_admin"]
    });
    const service = new JxcSsoService(prisma as never, new AuditService(prisma as never));

    await expect(
      service.issueTicket({ id: "u-corrupt", name: "异常角色", phone: null })
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(auditCreate).not.toHaveBeenCalled();
  });

  it("rejects disabled or missing users with 401 and writes no audit log", async () => {
    for (const user of [{ id: "u-disabled", name: "已停用", isActive: false }, null]) {
      const { prisma, auditCreate } = createMockPrisma({
        user,
        globalRoles: ["finance_director"]
      });
      const service = new JxcSsoService(prisma as never, new AuditService(prisma as never));

      await expect(
        service.issueTicket({ id: "u-disabled", name: "已停用", phone: null })
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(auditCreate).not.toHaveBeenCalled();
    }
  });

  it("fails closed with 503 when JXC_SSO_SECRET is missing or shorter than 16 chars", async () => {
    for (const secret of [undefined, "", "too-short-15chr"]) {
      if (secret === undefined) delete process.env.JXC_SSO_SECRET;
      else process.env.JXC_SSO_SECRET = secret;

      const { prisma, auditCreate } = createMockPrisma({
        globalRoles: ["finance_director"]
      });
      const service = new JxcSsoService(prisma as never, new AuditService(prisma as never));

      await expect(
        service.issueTicket({ id: "user-1", name: "测试用户", phone: null })
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(auditCreate).not.toHaveBeenCalled();
    }
  });

  it("fails closed with 503 when JXC_BASE_URL is missing or invalid", async () => {
    for (const baseUrl of [undefined, "", "not-a-url", "ftp://jxc.jgzg.site", "javascript:alert(1)", "http://jxc.jgzg.site"]) {
      if (baseUrl === undefined) delete process.env.JXC_BASE_URL;
      else process.env.JXC_BASE_URL = baseUrl;

      const { prisma, auditCreate } = createMockPrisma({
        globalRoles: ["chairman"]
      });
      const service = new JxcSsoService(prisma as never, new AuditService(prisma as never));

      await expect(
        service.issueTicket({ id: "user-1", name: "测试用户", phone: null })
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(auditCreate).not.toHaveBeenCalled();
    }
  });

  it("enforces https JXC_BASE_URL in production while allowing loopback http in non-production", async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = "test";
      process.env.JXC_BASE_URL = "http://127.0.0.1:18732";
      const devFixture = createMockPrisma({ globalRoles: ["chairman"] });
      const devService = new JxcSsoService(devFixture.prisma as never, new AuditService(devFixture.prisma as never));
      const devResult = await devService.issueTicket({ id: "user-1", name: "测试用户", phone: null });
      expect(devResult.launchUrl.startsWith("http://127.0.0.1:18732/api/v1/sso/callback?")).toBe(true);

      process.env.NODE_ENV = "production";
      for (const httpUrl of ["http://127.0.0.1:18732", "http://localhost:18732", "http://jxc.jgzg.site"]) {
        process.env.JXC_BASE_URL = httpUrl;
        const prodFixture = createMockPrisma({ globalRoles: ["chairman"] });
        const prodService = new JxcSsoService(prodFixture.prisma as never, new AuditService(prodFixture.prisma as never));
        await expect(
          prodService.issueTicket({ id: "user-1", name: "测试用户", phone: null })
        ).rejects.toBeInstanceOf(ServiceUnavailableException);
        expect(prodFixture.auditCreate).not.toHaveBeenCalled();
      }
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
    }
  });
});
