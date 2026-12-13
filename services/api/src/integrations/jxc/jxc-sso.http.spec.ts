import { createHmac } from "node:crypto";
import { Reflector } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import type { RoleKey } from "@jiangkong/shared-domain";
import { AuditService } from "../../audit/audit.service";
import { JwtAuthGuard } from "../../auth/guards/jwt-auth.guard";
import { PermissionGuard } from "../../auth/guards/permission.guard";
import { JwtTokenService } from "../../auth/jwt-token.service";
import { OperationalWriteFreezeGuard } from "../../operational-write-freeze/operational-write-freeze.guard";
import { OperationalWriteFreezeService } from "../../operational-write-freeze/operational-write-freeze.service";
import { JxcSsoController } from "./jxc-sso.controller";
import { JxcSsoService } from "./jxc-sso.service";

const SSO_SECRET = "http-spec-jxc-sso-secret-2026-ok";
const JXC_BASE_URL = "https://jxc.jgzg.site";

interface FixtureActor {
  id: string;
  name: string;
  isActive: boolean;
  globalRoles?: RoleKey[];
  projectRoles?: RoleKey[];
}

describe("POST /integrations/jxc/sso-ticket (HTTP)", () => {
  const originalSecret = process.env.JXC_SSO_SECRET;
  const originalBaseUrl = process.env.JXC_BASE_URL;
  const originalJwtSecret = process.env.JWT_ACCESS_SECRET;

  beforeEach(() => {
    process.env.JXC_SSO_SECRET = SSO_SECRET;
    process.env.JXC_BASE_URL = JXC_BASE_URL;
    process.env.JWT_ACCESS_SECRET = "http-spec-jwt-access-secret-2026";
  });

  afterAll(() => {
    if (originalSecret === undefined) delete process.env.JXC_SSO_SECRET;
    else process.env.JXC_SSO_SECRET = originalSecret;
    if (originalBaseUrl === undefined) delete process.env.JXC_BASE_URL;
    else process.env.JXC_BASE_URL = originalBaseUrl;
    if (originalJwtSecret === undefined) delete process.env.JWT_ACCESS_SECRET;
    else process.env.JWT_ACCESS_SECRET = originalJwtSecret;
  });

  async function createHttpFixture(initialActor: FixtureActor) {
    let actor = initialActor;
    const auditLogs: Array<Record<string, unknown>> = [];

    const buildPositions = () => {
      const globalAssignments = (actor.globalRoles ?? []).map((role, index) => ({
        positionId: `g-${index}-${role}`,
        projectId: null,
        role
      }));
      const projectAssignments = (actor.projectRoles ?? []).map((role, index) => ({
        positionId: `p-${index}-${role}`,
        projectId: "proj-1",
        role
      }));
      return { globalAssignments, projectAssignments };
    };

    const db = {
      user: {
        findUnique: async ({ where }: { where: { id: string } }) =>
          where.id === actor.id
            ? {
                id: actor.id,
                name: actor.name,
                phone: "13800000001",
                isActive: actor.isActive,
                sessionVersion: 0,
                mustChangePassword: false,
                temporaryPasswordExpiresAt: null
              }
            : null
      },
      userPosition: {
        findMany: async ({ where }: { where: { userId: string; projectId?: unknown } }) => {
          if (where.userId !== actor.id) return [];
          const { globalAssignments, projectAssignments } = buildPositions();
          if (where.projectId === null) return globalAssignments;
          if (where.projectId && typeof where.projectId === "object") return projectAssignments;
          return [...globalAssignments, ...projectAssignments];
        }
      },
      projectMember: {
        findMany: async () => []
      },
      position: {
        findMany: async ({ where }: { where: { id: { in: string[] } } }) => {
          const { globalAssignments, projectAssignments } = buildPositions();
          const all = [...globalAssignments, ...projectAssignments];
          const requested = new Set(where.id.in);
          return all
            .filter((entry) => requested.has(entry.positionId))
            .map((entry) => ({ id: entry.positionId, key: entry.role }));
        }
      },
      auditLog: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          auditLogs.push(data);
          return { id: `audit-${auditLogs.length}` };
        }
      }
    };

    const tokens = new JwtTokenService();
    const reflector = new Reflector();
    const moduleRef = await Test.createTestingModule({
      controllers: [JxcSsoController],
      providers: [
        {
          provide: JxcSsoService,
          useValue: new JxcSsoService(db as never, new AuditService(db as never))
        }
      ]
    }).compile();

    const app = moduleRef.createNestApplication();
    app.useGlobalGuards(
      new JwtAuthGuard(reflector, tokens, db as never),
      new OperationalWriteFreezeGuard(new OperationalWriteFreezeService()),
      new PermissionGuard(reflector, db as never)
    );
    await app.listen(0, "127.0.0.1");
    const url = await app.getUrl();

    const issueAccessToken = () =>
      tokens.signAccessToken({
        id: actor.id,
        name: actor.name,
        phone: "13800000001",
        sessionVersion: 0
      });

    return {
      url,
      auditLogs,
      setActor(next: FixtureActor) {
        actor = next;
      },
      issueAccessToken,
      close: () => app.close()
    };
  }

  it("enforces auth, active user, role matrix, config fail-closed, signature and no-leak audit over HTTP", async () => {
    const fixture = await createHttpFixture({
      id: "u-1",
      name: "张总",
      isActive: true,
      globalRoles: ["general_manager"]
    });

    try {
      // 1. Missing bearer token -> 401
      const unauthRes = await fetch(`${fixture.url}/integrations/jxc/sso-ticket`, {
        method: "POST"
      });
      expect(unauthRes.status).toBe(401);

      // 2. Allowed global roles + project-scoped material_staff -> 201 + valid HMAC ticket
      const allowedCases: Array<FixtureActor> = [
        { id: "u-sa", name: "超管", isActive: true, globalRoles: ["super_admin"] },
        { id: "u-ch", name: "董事长", isActive: true, globalRoles: ["chairman"] },
        { id: "u-gm", name: "总经理", isActive: true, globalRoles: ["general_manager"] },
        { id: "u-dgm", name: "副总经理", isActive: true, globalRoles: ["deputy_general_manager"] },
        { id: "u-fd", name: "财务主管", isActive: true, globalRoles: ["finance_director"] },
        { id: "u-fs", name: "财务员", isActive: true, globalRoles: ["finance_staff"] },
        { id: "u-md", name: "物资主管", isActive: true, globalRoles: ["material_director"] },
        { id: "u-ms", name: "物资员", isActive: true, projectRoles: ["material_staff"] }
      ];

      for (const actor of allowedCases) {
        fixture.setActor(actor);
        const res = await fetch(`${fixture.url}/integrations/jxc/sso-ticket`, {
          method: "POST",
          headers: { Authorization: `Bearer ${fixture.issueAccessToken()}` }
        });
        expect(res.status).toBe(201);
        expect(res.headers.get("cache-control")).toBe("no-store");

        const body = (await res.json()) as { launchUrl: string; expiresInSeconds: number };
        expect(body.expiresInSeconds).toBe(30);
        const launch = new URL(body.launchUrl);
        expect(launch.origin).toBe(JXC_BASE_URL);
        expect(launch.pathname).toBe("/api/v1/sso/callback");

        const ticket = launch.searchParams.get("ticket")!;
        const [payloadB64Url, sigB64Url] = ticket.split(".");
        expect(sigB64Url).toBe(
          createHmac("sha256", SSO_SECRET).update(payloadB64Url).digest("base64url")
        );
        const decoded = JSON.parse(Buffer.from(payloadB64Url, "base64url").toString("utf8"));
        expect(decoded.sub).toBe(actor.id);
        expect(decoded.name).toBe(actor.name);
        expect(decoded.iss).toBe("jiangkong-api");
        expect(decoded.aud).toBe("jiancai-jinxiaocun");
        expect(decoded.exp - decoded.iat).toBe(30);

        const latestAudit = fixture.auditLogs[fixture.auditLogs.length - 1];
        expect(latestAudit.actorUserId).toBe(actor.id);
        expect(latestAudit.action).toBe("integration.jxc.sso_ticket");
        const serializedAudit = JSON.stringify(latestAudit);
        expect(serializedAudit).not.toContain(ticket);
        expect(serializedAudit).not.toContain(body.launchUrl);
        expect(serializedAudit).not.toContain(SSO_SECRET);
      }

      // 3. Forbidden roles -> 403 (even when secret is missing!)
      delete process.env.JXC_SSO_SECRET;
      for (const deniedRole of ["contract_staff", "employee", "project_manager"] as const) {
        fixture.setActor({
          id: `u-denied-${deniedRole}`,
          name: "无权用户",
          isActive: true,
          globalRoles: [deniedRole]
        });
        const res = await fetch(`${fixture.url}/integrations/jxc/sso-ticket`, {
          method: "POST",
          headers: { Authorization: `Bearer ${fixture.issueAccessToken()}` }
        });
        expect(res.status).toBe(403);
      }

      // 4. Missing secret for authorized role -> 503
      fixture.setActor({
        id: "u-fd",
        name: "财务主管",
        isActive: true,
        globalRoles: ["finance_director"]
      });
      const noSecretRes = await fetch(`${fixture.url}/integrations/jxc/sso-ticket`, {
        method: "POST",
        headers: { Authorization: `Bearer ${fixture.issueAccessToken()}` }
      });
      expect(noSecretRes.status).toBe(503);

      // 5. Invalid base URL for authorized role -> 503 (including http:// in production)
      process.env.JXC_SSO_SECRET = SSO_SECRET;
      process.env.JXC_BASE_URL = "ftp://invalid.example.com";
      const badUrlRes = await fetch(`${fixture.url}/integrations/jxc/sso-ticket`, {
        method: "POST",
        headers: { Authorization: `Bearer ${fixture.issueAccessToken()}` }
      });
      expect(badUrlRes.status).toBe(503);

      const previousNodeEnv = process.env.NODE_ENV;
      try {
        process.env.NODE_ENV = "production";
        process.env.JXC_BASE_URL = "http://127.0.0.1:18732";
        const prodHttpUrlRes = await fetch(`${fixture.url}/integrations/jxc/sso-ticket`, {
          method: "POST",
          headers: { Authorization: `Bearer ${fixture.issueAccessToken()}` }
        });
        expect(prodHttpUrlRes.status).toBe(503);
      } finally {
        if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = previousNodeEnv;
      }

      // 6. Disabled user -> 401
      process.env.JXC_BASE_URL = JXC_BASE_URL;
      fixture.setActor({
        id: "u-disabled",
        name: "停用用户",
        isActive: false,
        globalRoles: ["chairman"]
      });
      const disabledRes = await fetch(`${fixture.url}/integrations/jxc/sso-ticket`, {
        method: "POST",
        headers: { Authorization: `Bearer ${fixture.issueAccessToken()}` }
      });
      expect(disabledRes.status).toBe(401);
    } finally {
      await fixture.close();
    }
  });
});
