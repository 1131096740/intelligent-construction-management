import "reflect-metadata";
import type { ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { ALLOW_PASSWORD_CHANGE_KEY, AllowPasswordChange } from "../decorators/allow-password-change.decorator";
import { IS_PUBLIC_KEY } from "../decorators/public.decorator";
import { JwtAuthGuard } from "./jwt-auth.guard";

function contextWithRequest(request: unknown): ExecutionContext {
  return {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => request
    })
  } as ExecutionContext;
}

describe("JwtAuthGuard", () => {
  it("allows public routes", async () => {
    const guard = new JwtAuthGuard(
      { getAllAndOverride: jest.fn().mockReturnValue(true) } as never,
      { verifyAccessToken: jest.fn() } as never,
      { user: { findUnique: jest.fn() } } as never
    );

    await expect(guard.canActivate(contextWithRequest({ headers: {} }))).resolves.toBe(true);
  });

  it("attaches active users from bearer tokens", async () => {
    const request = {
      headers: {
        authorization: "Bearer access-token"
      }
    };
    const guard = new JwtAuthGuard(
      { getAllAndOverride: jest.fn().mockReturnValue(false) } as never,
      { verifyAccessToken: jest.fn().mockReturnValue({ sub: "user-1" }) } as never,
      {
        user: {
          findUnique: jest.fn().mockResolvedValue({
            id: "user-1",
            name: "合同部 李工",
            phone: "13800000001",
            isActive: true,
            mustChangePassword: false
          })
        }
      } as never
    );

    await expect(guard.canActivate(contextWithRequest(request))).resolves.toBe(true);
    expect(request).toMatchObject({
      user: {
        id: "user-1",
        name: "合同部 李工",
        phone: "13800000001"
      }
    });
  });

  it("rejects requests without bearer tokens", async () => {
    const guard = new JwtAuthGuard(
      { getAllAndOverride: jest.fn().mockReturnValue(false) } as never,
      { verifyAccessToken: jest.fn() } as never,
      { user: { findUnique: jest.fn() } } as never
    );

    await expect(guard.canActivate(contextWithRequest({ headers: {} }))).rejects.toThrow(
      "未提供登录凭证，请重新登录"
    );
  });

  it("blocks business routes until temporary-password users change password", async () => {
    const request = {
      headers: {
        authorization: "Bearer access-token"
      },
      route: { path: "/contracts" }
    };
    const guard = new JwtAuthGuard(
      { getAllAndOverride: jest.fn().mockReturnValue(false) } as never,
      { verifyAccessToken: jest.fn().mockReturnValue({ sub: "user-1" }) } as never,
      {
        user: {
          findUnique: jest.fn().mockResolvedValue({
            id: "user-1",
            name: "试运行账号",
            phone: "13800000001",
            isActive: true,
            mustChangePassword: true
          })
        }
      } as never
    );

    await expect(guard.canActivate(contextWithRequest(request))).rejects.toThrow(
      "请先修改初始密码后再继续操作"
    );
  });

  it("allows temporary-password users when handler carries @AllowPasswordChange metadata", async () => {
    const request = {
      headers: {
        authorization: "Bearer access-token"
      },
      route: { path: "/auth/change-password" }
    };
    const getAllAndOverride = jest.fn((key: string) =>
      key === ALLOW_PASSWORD_CHANGE_KEY ? true : false
    );
    const guard = new JwtAuthGuard(
      { getAllAndOverride } as never,
      { verifyAccessToken: jest.fn().mockReturnValue({ sub: "user-1" }) } as never,
      {
        user: {
          findUnique: jest.fn().mockResolvedValue({
            id: "user-1",
            name: "试运行账号",
            phone: "13800000001",
            isActive: true,
            mustChangePassword: true
          })
        }
      } as never
    );

    await expect(guard.canActivate(contextWithRequest(request))).resolves.toBe(true);
    expect(getAllAndOverride).toHaveBeenCalledWith(IS_PUBLIC_KEY, expect.any(Array));
    expect(getAllAndOverride).toHaveBeenCalledWith(ALLOW_PASSWORD_CHANGE_KEY, expect.any(Array));
  });

  it("reads @AllowPasswordChange() decorator metadata via Nest Reflector and ignores path-string spoofing", async () => {
    class PasswordChangeProbeController {
      @AllowPasswordChange()
      changePassword() {
        return { ok: true };
      }

      spoofedRoute() {
        return { ok: true };
      }
    }

    const activeForcedUser = {
      id: "user-1",
      name: "试运行账号",
      phone: "13800000001",
      isActive: true,
      mustChangePassword: true
    };
    const guard = new JwtAuthGuard(
      new Reflector(),
      { verifyAccessToken: jest.fn().mockReturnValue({ sub: "user-1" }) } as never,
      { user: { findUnique: jest.fn().mockResolvedValue(activeForcedUser) } } as never
    );

    const allowedContext = {
      getHandler: () => PasswordChangeProbeController.prototype.changePassword,
      getClass: () => PasswordChangeProbeController,
      switchToHttp: () => ({
        getRequest: () => ({ headers: { authorization: "Bearer access-token" } })
      })
    } as unknown as ExecutionContext;
    await expect(guard.canActivate(allowedContext)).resolves.toBe(true);

    const spoofedPathContext = {
      getHandler: () => PasswordChangeProbeController.prototype.spoofedRoute,
      getClass: () => PasswordChangeProbeController,
      switchToHttp: () => ({
        getRequest: () => ({
          headers: { authorization: "Bearer access-token" },
          route: { path: "/contracts?next=/auth/change-password" },
          path: "/auth/change-password",
          url: "/auth/change-password"
        })
      })
    } as unknown as ExecutionContext;
    await expect(guard.canActivate(spoofedPathContext)).rejects.toThrow(
      "请先修改初始密码后再继续操作"
    );
  });

  describe("live RefreshToken session validation & rotation grace", () => {
    const activeUser = {
      id: "user-1",
      name: "董事长",
      phone: "13800000001",
      isActive: true,
      sessionVersion: 0,
      mustChangePassword: false
    };

    function makeGuard(options: {
      session: Record<string, unknown> | null;
      markers?: Array<{ key: string; expiresAt: Date; invalidatedAt?: Date | null }>;
      rateLimitMarkers?: Array<{ key: string; expiresAt: Date }>;
      omitSecurityMarkerRepo?: boolean;
      sid?: string;
    }) {
      const markerList = (options.markers ?? []).map((row) => ({
        invalidatedAt: null,
        ...row
      }));
      const rateLimitList = options.rateLimitMarkers ?? [];
      const request: Record<string, unknown> = {
        headers: { authorization: "Bearer access-token" },
        route: { path: "/contracts" }
      };
      const authRateLimit = {
        findMany: jest.fn().mockResolvedValue(rateLimitList),
        findUnique: jest.fn().mockImplementation(async ({ where }: { where: { key: string } }) =>
          rateLimitList.find((row) => row.key === where.key) ?? null
        )
      };
      const guard = new JwtAuthGuard(
        { getAllAndOverride: jest.fn().mockReturnValue(false) } as never,
        {
          verifyAccessToken: jest.fn().mockReturnValue({
            sub: "user-1",
            ver: 0,
            sid: options.sid ?? "sid-1"
          })
        } as never,
        {
          user: { findUnique: jest.fn().mockResolvedValue(activeUser) },
          refreshToken: { findUnique: jest.fn().mockResolvedValue(options.session) },
          authRateLimit,
          ...(options.omitSecurityMarkerRepo
            ? {}
            : {
                authSecurityMarker: {
                  findMany: jest.fn().mockImplementation(
                    async ({
                      where
                    }: {
                      where?: { key?: { in?: string[] }; invalidatedAt?: null; expiresAt?: { gt?: Date } };
                    }) =>
                      markerList.filter((row) => {
                        const keyOk = !where?.key?.in || where.key.in.includes(row.key);
                        const activeOk = where?.invalidatedAt === null ? row.invalidatedAt === null : true;
                        const expOk = !where?.expiresAt?.gt || row.expiresAt > where.expiresAt.gt;
                        return keyOk && activeOk && expOk;
                      })
                  ),
                  findUnique: jest.fn().mockImplementation(async ({ where }: { where: { key: string } }) =>
                    markerList.find((row) => row.key === where.key) ?? null
                  )
                }
              })
        } as never
      );
      return { guard, request, authRateLimit };
    }

    it("allows active non-revoked session", async () => {
      const { guard, request } = makeGuard({
        session: {
          id: "sid-1",
          userId: "user-1",
          expiresAt: new Date(Date.now() + 60_000),
          revokedAt: null
        }
      });
      await expect(guard.canActivate(contextWithRequest(request))).resolves.toBe(true);
      expect(request.user).toMatchObject({ id: "user-1", sessionId: "sid-1" });
    });

    it.each([
      ["missing session", null],
      [
        "mismatched userId",
        { id: "sid-1", userId: "other-user", expiresAt: new Date(Date.now() + 60_000), revokedAt: null }
      ],
      [
        "expired session",
        { id: "sid-1", userId: "user-1", expiresAt: new Date(Date.now() - 1000), revokedAt: null }
      ]
    ])("rejects %s immediately with 401", async (_label, session) => {
      const { guard, request } = makeGuard({ session });
      await expect(guard.canActivate(contextWithRequest(request))).rejects.toThrow("登录会话已失效");
    });

    it("allows in-flight request within 20s only when session-rotated marker is active and no revocation marker exists", async () => {
      const now = Date.now();
      const { guard, request, authRateLimit } = makeGuard({
        session: {
          id: "sid-1",
          userId: "user-1",
          expiresAt: new Date(now + 60_000),
          revokedAt: new Date(now - 5_000)
        },
        markers: [{ key: "session-rotated:sid-1", expiresAt: new Date(now + 25_000) }]
      });
      await expect(guard.canActivate(contextWithRequest(request))).resolves.toBe(true);
      expect(authRateLimit.findMany).not.toHaveBeenCalled();
      expect(authRateLimit.findUnique).not.toHaveBeenCalled();
    });

    it("rejects rotated session immediately once 20s grace window has elapsed", async () => {
      const now = Date.now();
      const { guard, request } = makeGuard({
        session: {
          id: "sid-1",
          userId: "user-1",
          expiresAt: new Date(now + 60_000),
          revokedAt: new Date(now - 21_000)
        },
        markers: [{ key: "session-rotated:sid-1", expiresAt: new Date(now + 9_000) }]
      });
      await expect(guard.canActivate(contextWithRequest(request))).rejects.toThrow("登录会话已失效");
    });

    it("rejects at 0 seconds when revoked by logout / kick without rotation marker", async () => {
      const now = Date.now();
      const { guard, request } = makeGuard({
        session: {
          id: "sid-1",
          userId: "user-1",
          expiresAt: new Date(now + 60_000),
          revokedAt: new Date(now - 500)
        },
        markers: [{ key: "session-revoked:sid-1", expiresAt: new Date(now + 60_000) }]
      });
      await expect(guard.canActivate(contextWithRequest(request))).rejects.toThrow("登录会话已失效");
    });

    it("rejects at 0 seconds when session-revoked marker overrides a residual session-rotated marker", async () => {
      const now = Date.now();
      const { guard, request } = makeGuard({
        session: {
          id: "sid-1",
          userId: "user-1",
          expiresAt: new Date(now + 60_000),
          revokedAt: new Date(now - 1_000)
        },
        markers: [
          { key: "session-rotated:sid-1", expiresAt: new Date(now + 25_000) },
          { key: "session-revoked:sid-1", expiresAt: new Date(now + 60_000) }
        ]
      });
      await expect(guard.canActivate(contextWithRequest(request))).rejects.toThrow("登录会话已失效");
    });

    it("rejects at 0 seconds when user-revoke-others covers the revokedAt timestamp", async () => {
      const now = Date.now();
      const { guard, request } = makeGuard({
        session: {
          id: "sid-1",
          userId: "user-1",
          expiresAt: new Date(now + 60_000),
          revokedAt: new Date(now - 5_000)
        },
        markers: [
          { key: "session-rotated:sid-1", expiresAt: new Date(now + 25_000) },
          { key: "user-revoke-others:user-1", expiresAt: new Date(now + 59_000) }
        ]
      });
      await expect(guard.canActivate(contextWithRequest(request))).rejects.toThrow("登录会话已失效");
    });

    it("rejects when session-rotated marker is invalidated via invalidatedAt (zero-DELETE lifecycle)", async () => {
      const now = Date.now();
      const { guard, request } = makeGuard({
        session: {
          id: "sid-1",
          userId: "user-1",
          expiresAt: new Date(now + 60_000),
          revokedAt: new Date(now - 2_000)
        },
        markers: [
          {
            key: "session-rotated:sid-1",
            expiresAt: new Date(now + 25_000),
            invalidatedAt: new Date(now - 1_000)
          }
        ]
      });
      await expect(guard.canActivate(contextWithRequest(request))).rejects.toThrow("登录会话已失效");
    });

    it("fails closed when authSecurityMarker delegate is absent and ignores AuthRateLimit completely", async () => {
      const now = Date.now();
      const { guard, request, authRateLimit } = makeGuard({
        session: {
          id: "sid-1",
          userId: "user-1",
          expiresAt: new Date(now + 60_000),
          revokedAt: new Date(now - 2_000)
        },
        omitSecurityMarkerRepo: true,
        rateLimitMarkers: [{ key: "session-rotated:sid-1", expiresAt: new Date(now + 25_000) }]
      });
      await expect(guard.canActivate(contextWithRequest(request))).rejects.toThrow("登录会话已失效");
      expect(authRateLimit.findMany).not.toHaveBeenCalled();
      expect(authRateLimit.findUnique).not.toHaveBeenCalled();
    });
  });
});
