import * as bcrypt from "bcryptjs";
import { createHmac } from "node:crypto";
import { SmsVerificationService } from "./sms-verification.service";
import { AuthRateLimitService } from "./auth-rate-limit.service";
import { BadRequestException, HttpException, UnauthorizedException } from "@nestjs/common";
import { SENSITIVE_ACTION_ERROR_CODES } from "@jiangkong/shared-domain";
import { randomUUID } from "node:crypto";
import { createApiValidationPipe } from "../validation/api-validation";
import { AuthService } from "./auth.service";
import { ChangePasswordDto } from "./dto/change-password.dto";
import { LoginDto } from "./dto/login.dto";
import { LogoutDto } from "./dto/logout.dto";
import { RefreshTokenDto } from "./dto/refresh-token.dto";
import { UpdateMyProfileDto } from "./dto/update-my-profile.dto";
import { JwtTokenService } from "./jwt-token.service";

const bodyMetadata = (metatype: new () => object) => ({
  type: "body" as const,
  metatype,
  data: undefined
});

async function getValidationResponse(
  value: unknown,
  metatype: new () => object
): Promise<Record<string, unknown>> {
  try {
    await createApiValidationPipe().transform(value, bodyMetadata(metatype));
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    return (error as BadRequestException).getResponse() as Record<string, unknown>;
  }
  throw new Error("Expected authentication DTO validation to reject the request");
}

describe("authentication request validation", () => {
  it("rejects an empty login body through the API validation pipe", async () => {
    const response = await getValidationResponse({}, LoginDto);

    expect(response).toEqual({
      message: "提交内容格式不正确，请检查后重试",
      errors: expect.arrayContaining(["请输入手机号", "请输入登录密码"])
    });
  });

  it("rejects invalid login field types without implicit conversion", async () => {
    const response = await getValidationResponse(
      { phone: 13800000001, password: 12345678 },
      LoginDto
    );

    expect(response).toEqual({
      message: "提交内容格式不正确，请检查后重试",
      errors: expect.arrayContaining(["手机号必须是字符串", "密码必须是字符串"])
    });
  });

  it("rejects unknown authentication fields without exposing their values", async () => {
    const response = await getValidationResponse(
      { phone: "13800000001", password: "current-password", internalSecret: "TOP-SECRET" },
      LoginDto
    );

    expect(response.errors).toEqual(["提交内容包含系统暂不支持的字段，请刷新页面后重试"]);
    expect(JSON.stringify(response)).not.toContain("TOP-SECRET");
  });

  it.each([
    {
      metatype: LoginDto,
      value: { phone: "13800000001", password: "current-password" }
    },
    {
      metatype: LoginDto,
      value: {
        phone: "13800000001",
        password: "current-password",
        emergencyEscapeToken: "payload.signature-123456"
      }
    },
    { metatype: RefreshTokenDto, value: { refreshToken: "refresh-token" } },
    { metatype: LogoutDto, value: { refreshToken: "refresh-token" } },
    {
      metatype: ChangePasswordDto,
      value: { oldPassword: "old-password", newPassword: "new-password", name: "李明" }
    },
    {
      metatype: UpdateMyProfileDto,
      value: { name: "李明", phone: "13800000001", currentPassword: "current-password" }
    }
  ])("accepts a valid $metatype.name request", async ({ metatype, value }) => {
    const result = await createApiValidationPipe().transform(value, bodyMetadata(metatype));

    expect(result).toBeInstanceOf(metatype);
    expect(result).toEqual(value);
  });

  it.each([
    {
      metatype: RefreshTokenDto,
      field: "refreshToken",
      value: "",
      expectedMessage: "登录凭证不能为空，请重新登录"
    },
    {
      metatype: LogoutDto,
      field: "refreshToken",
      value: "",
      expectedMessage: "登录凭证不能为空，请重新登录"
    },
    {
      metatype: ChangePasswordDto,
      field: "oldPassword",
      value: "",
      expectedMessage: "请输入当前密码"
    },
    {
      metatype: ChangePasswordDto,
      field: "newPassword",
      value: "",
      expectedMessage: "请输入新密码"
    }
  ])(
    "rejects an empty $metatype.name.$field",
    async ({ metatype, field, value, expectedMessage }) => {
      const response = await getValidationResponse({ [field]: value }, metatype);

      expect(response.message).toBe("提交内容格式不正确，请检查后重试");
      expect(response.errors).toEqual(expect.arrayContaining([expectedMessage]));
    }
  );

  it("rejects a whitespace-only new password through the API validation pipe", async () => {
    const response = await getValidationResponse(
      { oldPassword: "old-password", newPassword: "        " },
      ChangePasswordDto
    );

    expect(response.errors).toContain("新密码不能全为空白字符");
  });

  it("keeps internal password spaces unchanged through the API validation pipe", async () => {
    const value = { oldPassword: "old-password", newPassword: "abcd efgh" };
    const result = await createApiValidationPipe().transform(
      value,
      bodyMetadata(ChangePasswordDto)
    );

    expect(result).toBeInstanceOf(ChangePasswordDto);
    expect(result).toEqual(value);
  });

  it("rejects an invalid self-service login phone", async () => {
    const response = await getValidationResponse(
      { name: "李明", phone: "123", currentPassword: "current-password" },
      UpdateMyProfileDto
    );

    expect(response.errors).toContain("请输入正确的中国大陆手机号");
  });
});

describe("AuthService", () => {
  let prisma: {
    $transaction: jest.Mock;
    $executeRaw: jest.Mock;
    employeeRegistration: { findFirst: jest.Mock };
    personnelChange: { findFirst: jest.Mock; create: jest.Mock };
    user: {
      findUnique: jest.Mock;
      update: jest.Mock;
    };
    refreshToken: {
      create: jest.Mock;
      findUnique: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
    };
    userPosition: {
      findMany: jest.Mock;
    };
    projectMember: {
      findMany: jest.Mock;
    };
    position: {
      findMany: jest.Mock;
    };
    auditLog: {
      create: jest.Mock;
    };
  };
  let service: AuthService;
  let tokens: JwtTokenService;

  beforeEach(() => {
    process.env.JWT_ACCESS_SECRET = "test-access-secret";
    process.env.JWT_REFRESH_SECRET = "test-refresh-secret";
    prisma = {
      $transaction: jest.fn(),
      $executeRaw: jest.fn().mockResolvedValue(0),
      employeeRegistration: { findFirst: jest.fn().mockResolvedValue(null) },
      personnelChange: { findFirst: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue({}) },
      user: {
        findUnique: jest.fn(),
        update: jest.fn()
      },
      refreshToken: {
        create: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn()
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      },
      auditLog: {
        create: jest.fn()
      }
    };
    prisma.$transaction.mockImplementation(async (callback) => callback(prisma));
    tokens = new JwtTokenService();
    service = new AuthService(prisma as never, tokens);
  });

  function useVerifiedNewPhone() {
    const originalEnvironment = { ...process.env };
    const code = "000000";
    const secret = "synthetic-profile-sms-signing-key-only";
    for (const key of ["SMS_SECRET_ID", "SMS_SECRET_KEY", "SMS_SDK_APP_ID", "SMS_SIGN_NAME", "SMS_TEMPLATE_ID"]) process.env[key] = "synthetic";
    process.env.SMS_ENABLED = "true"; process.env.SMS_CODE_SECRET = secret;
    const challenge = { id: "synthetic-profile-challenge", phone: "13900000001", purpose: "change_phone", binding: "user:user-1:0",
      delivered: true, consumedAt: null, attempts: 0, expiresAt: new Date(Date.now() + 300_000),
      codeHash: createHmac("sha256", secret).update("synthetic-profile-challenge:13900000001:change_phone:000000").digest("hex") };
    const persistence = { ...prisma, $queryRaw: async () => [], smsChallenge: { findUnique: async () => challenge, update: async () => ({}) } };
    persistence.$transaction = jest.fn(async callback => callback(persistence));
    const sms = new SmsVerificationService(persistence as never, new AuthRateLimitService(persistence as never), { send: async () => {} } as never);
    service = new AuthService(prisma as never, tokens, undefined, sms);
    return { code, restore: () => { process.env = originalEnvironment; } };
  }

  it("logs in with phone and password, records audit, and stores refresh token hash", async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: "user-1",
      name: "合同部 李工",
      phone: "13800000001",
      passwordHash: await bcrypt.hash("Jgzg@2026", 10),
      mustChangePassword: true,
      isActive: true
    });
    prisma.user.update.mockResolvedValue({});
    prisma.refreshToken.create.mockResolvedValue({});
    prisma.auditLog.create.mockResolvedValue({});
    prisma.userPosition.findMany.mockResolvedValue([
      { positionId: "pos-finance-director", projectId: null },
      { positionId: "pos-project-manager", projectId: "project-1" },
      { positionId: "pos-super-admin", projectId: "project-1" },
      { positionId: "pos-invalid", projectId: null }
    ]);
    prisma.position.findMany.mockResolvedValue([
      { id: "pos-finance-director", key: "finance_director" },
      { id: "pos-project-manager", key: "project_manager" },
      { id: "pos-super-admin", key: "super_admin" },
      { id: "pos-invalid", key: "legacy_unknown_role" }
    ]);
    prisma.projectMember.findMany.mockResolvedValue([
      { positionKey: "project_manager" },
      { positionKey: "finance_staff" },
      { positionKey: "super_admin" }
    ]);

    const result = await service.login({
      phone: "13800000001",
      password: "Jgzg@2026"
    });

    expect(result.user).toMatchObject({
      id: "user-1",
      mustChangePassword: true,
      roleKeys: [
        "finance_director",
        "project_manager",
        "super_admin",
        "legacy_unknown_role",
        "finance_staff"
      ],
      globalRoleKeys: ["finance_director"]
    });
    expect(result.tokens.accessToken).toEqual(expect.any(String));
    expect(result.tokens.refreshToken).toEqual(expect.any(String));
    expect(prisma.refreshToken.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: "user-1",
        tokenHash: expect.any(String),
        familyId: expect.any(String)
      })
    });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: "user-1",
        action: "auth.login"
      })
    });
  });

  it("登录账号或密码错误时返回固定中文提示", async () => {
    prisma.user.findUnique.mockResolvedValue(null);

    await expect(
      service.login({ phone: "13800000001", password: "wrong-password" })
    ).rejects.toMatchObject({ status: 401, message: "手机号或密码不正确" });
  });

  it("rotates refresh tokens", async () => {
    const refreshToken = tokens.signRefreshToken({
      id: "user-1",
      name: "合同部 李工",
      phone: "13800000001"
    });
    prisma.refreshToken.findUnique.mockResolvedValue({
      id: "refresh-1",
      userId: "user-1",
      tokenHash: tokens.hashToken(refreshToken),
      expiresAt: new Date(Date.now() + 60_000),
      revokedAt: null
    });
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
    prisma.refreshToken.create.mockResolvedValue({});
    prisma.user.findUnique.mockResolvedValue({
      id: "user-1",
      name: "合同部 李工",
      phone: "13800000001",
      isActive: true
    });

    const result = await service.refresh({ refreshToken });

    expect(result.tokens.accessToken).toEqual(expect.any(String));
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: {
        id: "refresh-1",
        revokedAt: null,
        expiresAt: { gt: expect.any(Date) }
      },
      data: { revokedAt: expect.any(Date) }
    });
    expect(prisma.refreshToken.create).toHaveBeenCalledTimes(1);
    expect(prisma.refreshToken.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: "user-1",
        familyId: "refresh-1",
        tokenHash: expect.any(String)
      })
    });
  });

  it("preserves stored familyId across refresh rotations", async () => {
    const refreshToken = tokens.signRefreshToken({
      id: "user-1",
      name: "合同部 李工",
      phone: "13800000001"
    });
    prisma.refreshToken.findUnique.mockResolvedValue({
      id: "refresh-2",
      familyId: "family-origin-1",
      userId: "user-1",
      tokenHash: tokens.hashToken(refreshToken),
      expiresAt: new Date(Date.now() + 60_000),
      revokedAt: null
    });
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
    prisma.refreshToken.create.mockResolvedValue({});
    prisma.user.findUnique.mockResolvedValue({
      id: "user-1",
      name: "合同部 李工",
      phone: "13800000001",
      isActive: true
    });

    await service.refresh({ refreshToken });

    expect(prisma.refreshToken.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: "user-1",
        familyId: "family-origin-1"
      })
    });
  });

  it("detects replay of a revoked refresh token, commits full-family revocation & audit before throwing 401", async () => {
    const familyId = randomUUID();
    const replayedToken = tokens.signRefreshToken({
      id: "user-1",
      name: "合同部 李工",
      phone: "13800000001",
      sessionVersion: 0
    });
    const activeToken = tokens.signRefreshToken({
      id: "user-1",
      name: "合同部 李工",
      phone: "13800000001",
      sessionVersion: 0
    });
    const rows = [
      {
        id: "sid-old",
        familyId,
        userId: "user-1",
        tokenHash: tokens.hashToken(replayedToken),
        expiresAt: new Date(Date.now() + 60_000),
        revokedAt: new Date(Date.now() - 1_000)
      },
      {
        id: "sid-active",
        familyId,
        userId: "user-1",
        tokenHash: tokens.hashToken(activeToken),
        expiresAt: new Date(Date.now() + 60_000),
        revokedAt: null as Date | null
      },
      {
        id: "sid-other-device",
        familyId: randomUUID(),
        userId: "user-1",
        tokenHash: tokens.hashToken("other-device-token"),
        expiresAt: new Date(Date.now() + 60_000),
        revokedAt: null as Date | null
      }
    ];
    const markers = new Map<
      string,
      {
        key: string;
        markerType: string;
        userId: string | null;
        subjectId: string;
        expiresAt: Date;
        invalidatedAt: Date | null;
      }
    >([
      [
        "session-rotated:sid-old",
        {
          key: "session-rotated:sid-old",
          markerType: "session_rotated",
          userId: "user-1",
          subjectId: "sid-old",
          expiresAt: new Date(Date.now() + 20_000),
          invalidatedAt: null
        }
      ],
      [
        "session-rotated:sid-active",
        {
          key: "session-rotated:sid-active",
          markerType: "session_rotated",
          userId: "user-1",
          subjectId: "sid-active",
          expiresAt: new Date(Date.now() + 20_000),
          invalidatedAt: null
        }
      ]
    ]);
    const rateLimitUpsertSpy = jest.fn();
    const rateLimitDeleteSpy = jest.fn();
    const committedAudits: Array<Record<string, unknown>> = [];
    const txDb = {
      refreshToken: {
        findUnique: jest.fn(async ({ where }: { where: { tokenHash: string } }) =>
          rows.find((row) => row.tokenHash === where.tokenHash) ?? null
        ),
        findMany: jest.fn(async ({ where }: { where: { userId: string; OR: Array<{ familyId?: string; id?: string }> } }) =>
          rows.filter(
            (row) =>
              row.userId === where.userId &&
              where.OR.some((cond) => (cond.familyId && row.familyId === cond.familyId) || (cond.id && row.id === cond.id))
          )
        ),
        updateMany: jest.fn(async ({ where, data }: {
          where: { userId: string; OR: Array<{ familyId?: string; id?: string }>; revokedAt: null };
          data: { revokedAt: Date };
        }) => {
          let count = 0;
          for (const row of rows) {
            const matchesFamily = where.OR.some(
              (cond) => (cond.familyId && row.familyId === cond.familyId) || (cond.id && row.id === cond.id)
            );
            if (row.userId === where.userId && matchesFamily && row.revokedAt === null) {
              row.revokedAt = data.revokedAt;
              count += 1;
            }
          }
          return { count };
        })
      },
      authRateLimit: {
        deleteMany: rateLimitDeleteSpy,
        upsert: rateLimitUpsertSpy
      },
      authSecurityMarker: {
        updateMany: jest.fn(async ({ where, data }: {
          where: { key: string; invalidatedAt?: null };
          data: { invalidatedAt: Date };
        }) => {
          const existing = markers.get(where.key);
          if (!existing || (where.invalidatedAt === null && existing.invalidatedAt !== null)) {
            return { count: 0 };
          }
          markers.set(where.key, { ...existing, invalidatedAt: data.invalidatedAt });
          return { count: 1 };
        }),
        upsert: jest.fn(async ({ where, create }: {
          where: { key: string };
          create: {
            key: string;
            markerType: string;
            userId: string | null;
            subjectId: string;
            expiresAt: Date;
            invalidatedAt: Date | null;
          };
        }) => {
          markers.set(where.key, { ...create });
          return create;
        })
      },
      auditLog: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          committedAudits.push(data);
          return data;
        }),
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const transactionalPrisma = {
      ...txDb,
      $transaction: jest.fn(async (cb: (tx: typeof txDb) => Promise<unknown>) => {
        const snapshotRows = rows.map((row) => ({ ...row }));
        const snapshotMarkers = new Map(markers);
        const snapshotAuditCount = committedAudits.length;
        try {
          return await cb(txDb);
        } catch (error) {
          // Simulate real DB transaction rollback if callback throws!
          rows.splice(0, rows.length, ...snapshotRows);
          markers.clear();
          for (const [k, v] of snapshotMarkers) markers.set(k, v);
          committedAudits.length = snapshotAuditCount;
          throw error;
        }
      })
    };
    const txService = new AuthService(transactionalPrisma as never, tokens);

    await expect(txService.refresh({ refreshToken: replayedToken })).rejects.toBeInstanceOf(
      UnauthorizedException
    );

    expect(rows.find((row) => row.id === "sid-active")?.revokedAt).toBeInstanceOf(Date);
    expect(rows.find((row) => row.id === "sid-other-device")?.revokedAt).toBeNull();
    expect(markers.get("session-rotated:sid-old")?.invalidatedAt).toBeInstanceOf(Date);
    expect(markers.get("session-rotated:sid-active")?.invalidatedAt).toBeInstanceOf(Date);
    expect(markers.get("session-revoked:sid-old")).toMatchObject({
      markerType: "session_revoked",
      userId: "user-1",
      subjectId: "sid-old",
      invalidatedAt: null
    });
    expect(markers.get("session-revoked:sid-active")).toMatchObject({
      markerType: "session_revoked",
      userId: "user-1",
      subjectId: "sid-active",
      invalidatedAt: null
    });
    expect(rateLimitUpsertSpy).not.toHaveBeenCalled();
    expect(rateLimitDeleteSpy).not.toHaveBeenCalled();
    expect(committedAudits).toHaveLength(1);
    expect(committedAudits[0]).toMatchObject({
      actorUserId: "user-1",
      action: "auth.session.replay_detected",
      businessType: "user",
      businessId: "user-1",
      metadata: expect.objectContaining({
        sessionId: "sid-old",
        familyId,
        revokedCount: 1
      })
    });
  });

  it("ignores body refreshToken across refresh, logout, and revokeOtherSessions when AUTH_COOKIE_REFRESH_ONLY=true", async () => {
    const previousMode = process.env.AUTH_COOKIE_REFRESH_ONLY;
    process.env.AUTH_COOKIE_REFRESH_ONLY = "true";
    try {
      const bodyToken = tokens.signRefreshToken({
        id: "user-1",
        name: "合同部 李工",
        phone: "13800000001"
      });
      const cookieToken = tokens.signRefreshToken({
        id: "user-1",
        name: "合同部 李工",
        phone: "13800000001"
      });
      const cookieHash = tokens.hashToken(cookieToken);

      // 1. refresh without cookie must fail even with valid body token
      await expect(service.refresh({ refreshToken: bodyToken })).rejects.toBeInstanceOf(
        UnauthorizedException
      );
      expect(prisma.refreshToken.findUnique).not.toHaveBeenCalled();

      // 2. refresh with both body and cookie MUST query only cookieHash
      prisma.refreshToken.findUnique.mockResolvedValueOnce({
        id: "sid-cookie",
        familyId: "fam-cookie",
        userId: "user-1",
        tokenHash: cookieHash,
        expiresAt: new Date(Date.now() + 60_000),
        revokedAt: null
      });
      prisma.refreshToken.updateMany.mockResolvedValueOnce({ count: 1 });
      prisma.refreshToken.create.mockResolvedValueOnce({});
      prisma.user.findUnique.mockResolvedValueOnce({
        id: "user-1",
        name: "合同部 李工",
        phone: "13800000001",
        isActive: true
      });
      await service.refresh({ refreshToken: bodyToken }, cookieToken);
      expect(prisma.refreshToken.findUnique).toHaveBeenCalledWith({
        where: { tokenHash: cookieHash }
      });

      // 3. logout without cookie must NOT look up or revoke body token
      prisma.refreshToken.findUnique.mockClear();
      await expect(service.logout({ refreshToken: bodyToken })).resolves.toEqual({ ok: true });
      expect(prisma.refreshToken.findUnique).not.toHaveBeenCalled();

      // 4. logout with both body and cookie revokes only cookie token
      prisma.refreshToken.findUnique.mockResolvedValueOnce({
        id: "sid-cookie",
        userId: "user-1",
        tokenHash: cookieHash,
        revokedAt: null
      });
      await service.logout({ refreshToken: bodyToken }, cookieToken);
      expect(prisma.refreshToken.findUnique).toHaveBeenCalledWith({
        where: { tokenHash: cookieHash }
      });

      // 5. revokeOtherSessions without sid/cookie ignores bodyRefreshToken and rejects
      prisma.refreshToken.findUnique.mockClear();
      await expect(
        service.revokeOtherSessions(
          { id: "user-1", name: "合同部 李工", phone: "13800000001" },
          { bodyRefreshToken: bodyToken }
        )
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.refreshToken.findUnique).not.toHaveBeenCalled();

      // 6. revokeOtherSessions with both body and cookie resolves cookie session only
      prisma.refreshToken.findUnique.mockResolvedValueOnce({
        id: "sid-cookie",
        userId: "user-1",
        tokenHash: cookieHash,
        expiresAt: new Date(Date.now() + 60_000),
        revokedAt: null
      });
      prisma.refreshToken.updateMany.mockResolvedValueOnce({ count: 2 });
      const revokedOthers = await service.revokeOtherSessions(
        { id: "user-1", name: "合同部 李工", phone: "13800000001" },
        { bodyRefreshToken: bodyToken, cookieRefreshToken: cookieToken }
      );
      expect(revokedOthers).toEqual({
        ok: true,
        revokedCount: 2,
        keptSessionId: "sid-cookie"
      });
      expect(prisma.refreshToken.findUnique).toHaveBeenCalledWith({
        where: { tokenHash: cookieHash }
      });
    } finally {
      if (previousMode === undefined) {
        delete process.env.AUTH_COOKIE_REFRESH_ONLY;
      } else {
        process.env.AUTH_COOKIE_REFRESH_ONLY = previousMode;
      }
    }
  });

  it("allows only one successor when the same refresh token is consumed concurrently", async () => {
    const refreshToken = tokens.signRefreshToken({
      id: "user-1",
      name: "合同部 李工",
      phone: "13800000001"
    });
    prisma.refreshToken.findUnique.mockResolvedValue({
      id: "refresh-1",
      userId: "user-1",
      tokenHash: tokens.hashToken(refreshToken),
      expiresAt: new Date(Date.now() + 60_000),
      revokedAt: null
    });
    prisma.refreshToken.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    prisma.refreshToken.create.mockResolvedValue({});
    prisma.user.findUnique.mockResolvedValue({
      id: "user-1",
      name: "合同部 李工",
      phone: "13800000001",
      isActive: true
    });

    const results = await Promise.allSettled([
      service.refresh({ refreshToken }),
      service.refresh({ refreshToken })
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(prisma.refreshToken.create).toHaveBeenCalledTimes(1);
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledTimes(2);
    expect(prisma.auditLog.create).toHaveBeenCalledTimes(1);
  });

  it("identifies currentSessionId from cookieRefreshToken via timingSafeDigestEqual when sessionId is omitted", async () => {
    const cookieToken = tokens.signRefreshToken({
      id: "user-1",
      name: "合同部 李工",
      phone: "13800000001"
    });
    const sessionPrisma = {
      ...prisma,
      refreshToken: {
        ...prisma.refreshToken,
        findMany: jest.fn().mockResolvedValue([
          {
            id: "sid-other",
            userId: "user-1",
            tokenHash: tokens.hashToken("other-token"),
            createdAt: new Date(),
            expiresAt: new Date(Date.now() + 60_000),
            revokedAt: null
          },
          {
            id: "sid-current",
            userId: "user-1",
            tokenHash: tokens.hashToken(cookieToken),
            createdAt: new Date(),
            expiresAt: new Date(Date.now() + 60_000),
            revokedAt: null
          }
        ])
      },
      auditLog: {
        ...prisma.auditLog,
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const sessionService = new AuthService(sessionPrisma as never, tokens);

    const matched = await sessionService.listActiveSessions(
      { id: "user-1", name: "合同部 李工", phone: "13800000001" },
      cookieToken
    );
    expect(matched.currentSessionId).toBe("sid-current");

    const unmatched = await sessionService.listActiveSessions(
      { id: "user-1", name: "合同部 李工", phone: "13800000001" },
      "unknown-refresh-token"
    );
    expect(unmatched.currentSessionId).toBeNull();
  });

  it("changes password and clears mustChangePassword", async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: "user-1",
      name: "合同部 李工",
      phone: "13800000001",
      sessionVersion: 0,
      passwordHash: await bcrypt.hash("old-password", 10),
      mustChangePassword: false,
      isActive: true
    });
    prisma.user.update.mockResolvedValue({
      id: "user-1",
      name: "合同部 李工",
      phone: "13800000001",
      mustChangePassword: false
    });
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
    prisma.refreshToken.create.mockResolvedValue({});
    prisma.auditLog.create.mockResolvedValue({});

    await expect(
      service.changePassword(
        { id: "user-1", name: "合同部 李工", phone: "13800000001" },
        { oldPassword: "old-password", newPassword: "new-password" }
      )
    ).resolves.toEqual(expect.objectContaining({ ok: true }));
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-1", isActive: true, passwordHash: expect.any(String), sessionVersion: 0 },
      data: {
        passwordHash: expect.any(String),
        sessionVersion: { increment: 1 },
        temporaryPasswordExpiresAt: null,
        mustChangePassword: false
      }
    });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: "user-1",
        action: "auth.password.change"
      })
    });
  });

  it("rejects an incorrect old password as a business validation error", async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: "user-1",
      name: "合同部 李工",
      phone: "13800000001",
      sessionVersion: 0,
      passwordHash: await bcrypt.hash("old-password", 10),
      mustChangePassword: false,
      isActive: true
    });

    await expect(
      service.changePassword(
        { id: "user-1", name: "合同部 李工", phone: "13800000001" },
        { oldPassword: "wrong-password", newPassword: "new-password" }
      )
    ).rejects.toMatchObject({ status: 400, message: "当前密码不正确，请重新输入" });

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it("requires and saves the employee's real name on the first password change", async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: "user-1",
      name: "试运行员工",
      phone: "13800000001",
      sessionVersion: 0,
      passwordHash: await bcrypt.hash("old-password", 10),
      mustChangePassword: true,
      isActive: true
    });

    await expect(
      service.changePassword(
        { id: "user-1", name: "试运行员工", phone: "13800000001" },
        { oldPassword: "old-password", newPassword: "new-password" }
      )
    ).rejects.toMatchObject({ status: 400, message: "首次登录时请输入真实姓名" });

    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("saves the real name and rotates refresh tokens with the first password change", async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: "user-1",
      name: "试运行员工",
      phone: "13800000001",
      sessionVersion: 0,
      passwordHash: await bcrypt.hash("old-password", 10),
      mustChangePassword: true,
      isActive: true
    });
    prisma.user.update.mockResolvedValue({
      id: "user-1",
      name: "李明",
      phone: "13800000001",
      mustChangePassword: false
    });
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
    prisma.refreshToken.create.mockResolvedValue({});
    prisma.auditLog.create.mockResolvedValue({});

    const result = await service.changePassword(
      { id: "user-1", name: "试运行员工", phone: "13800000001" },
      { oldPassword: "old-password", newPassword: "new-password", name: "  李明  " }
    );

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-1", isActive: true, passwordHash: expect.any(String), sessionVersion: 0 },
      data: {
        name: "李明",
        passwordHash: expect.any(String),
        sessionVersion: { increment: 1 },
        temporaryPasswordExpiresAt: null,
        mustChangePassword: false
      }
    });
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: "user-1", revokedAt: null },
      data: { revokedAt: expect.any(Date) }
    });
    expect(result).toMatchObject({
      ok: true,
      user: { name: "李明", phone: "13800000001", mustChangePassword: false },
      tokens: { accessToken: expect.any(String), refreshToken: expect.any(String) }
    });
  });

  it("updates the signed-in user's real name and login phone after password confirmation", async () => {
    const verified = useVerifiedNewPhone();
    try {
    prisma.user.findUnique.mockResolvedValue({
      id: "user-1",
      name: "旧姓名",
      phone: "13800000001",
      passwordHash: await bcrypt.hash("current-password", 10),
      sessionVersion: 0,
      mustChangePassword: false,
      isActive: true
    });
    prisma.user.update.mockResolvedValue({
      id: "user-1",
      name: "杨济旭",
      phone: "13900000001",
      mustChangePassword: false
    });
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
    prisma.refreshToken.create.mockResolvedValue({});
    prisma.auditLog.create.mockResolvedValue({});

    const result = await service.updateMyProfile(
      { id: "user-1", name: "旧姓名", phone: "13800000001" },
      { name: " 杨济旭 ", phone: "13900000001", currentPassword: "current-password", code: verified.code }
    );

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-1", isActive: true, passwordHash: expect.any(String), sessionVersion: 0 },
      data: { name: "杨济旭", phone: "13900000001", sessionVersion: { increment: 1 } }
    });
    expect(result).toMatchObject({
      user: { name: "杨济旭", phone: "13900000001" },
      tokens: { accessToken: expect.any(String), refreshToken: expect.any(String) }
    });
    } finally { verified.restore(); }
  });

  it("rejects a duplicate self-service login phone with a fixed Chinese conflict", async () => {
    const verified = useVerifiedNewPhone();
    try {
    prisma.user.findUnique.mockResolvedValue({
      id: "user-1",
      name: "旧姓名",
      phone: "13800000001",
      passwordHash: await bcrypt.hash("current-password", 10),
      sessionVersion: 0,
      mustChangePassword: false,
      isActive: true
    });
    prisma.user.update.mockRejectedValue({ code: "P2002", meta: { target: ["phone"] } });

    await expect(
      service.updateMyProfile(
        { id: "user-1", name: "旧姓名", phone: "13800000001" },
        { name: "杨济旭", phone: "13900000001", currentPassword: "current-password", code: verified.code }
      )
    ).rejects.toMatchObject({ status: 409, message: "该手机号已被其他账号使用" });

    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
    } finally { verified.restore(); }
  });

  it("rejects an invalid profile confirmation password without writing", async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: "user-1",
      name: "旧姓名",
      phone: "13800000001",
      passwordHash: await bcrypt.hash("current-password", 10),
      sessionVersion: 0,
      mustChangePassword: false,
      isActive: true
    });

    await expect(
      service.updateMyProfile(
        { id: "user-1", name: "旧姓名", phone: "13800000001" },
        { name: "杨济旭", phone: "13900000001", currentPassword: "wrong-password" }
      )
    ).rejects.toMatchObject({ status: 400, message: "当前密码不正确，请重新输入" });

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("keeps the existing service rule for a password shorter than eight characters", async () => {
    await expect(
      service.changePassword(
        { id: "user-1", name: "合同部 李工", phone: "13800000001" },
        { oldPassword: "old-password", newPassword: "1234567" }
      )
    ).rejects.toMatchObject({
      status: 400,
      message: "新密码至少需要 8 个字符"
    });

    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it("rejects a whitespace-only new password in the service without updating or auditing", async () => {
    await expect(
      service.changePassword(
        { id: "user-1", name: "合同部 李工", phone: "13800000001" },
        { oldPassword: "old-password", newPassword: "        " }
      )
    ).rejects.toMatchObject({
      status: 400,
      message: "新密码不能全为空白字符"
    });

    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it("preserves internal spaces when hashing a valid new password", async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: "user-1",
      sessionVersion: 0,
      isActive: true,
      passwordHash: await bcrypt.hash("old-password", 10)
    });
    prisma.user.update.mockResolvedValue({});
    prisma.auditLog.create.mockResolvedValue({});

    await service.changePassword(
      { id: "user-1", name: "合同部 李工", phone: "13800000001" },
      { oldPassword: "old-password", newPassword: "abcd efgh" }
    );

    const passwordHash = prisma.user.update.mock.calls[0][0].data.passwordHash as string;
    await expect(bcrypt.compare("abcd efgh", passwordHash)).resolves.toBe(true);
    await expect(bcrypt.compare("abcdefgh", passwordHash)).resolves.toBe(false);
  });

  it("reuses the existing password policy when hashing a temporary password", async () => {
    await expect(service.hashPassword("1234567")).rejects.toThrow("新密码至少需要 8 个字符");
    await expect(service.hashPassword("        ")).rejects.toThrow("新密码不能全为空白字符");
    const hash = await service.hashPassword(" temporary-password ");
    await expect(bcrypt.compare(" temporary-password ", hash)).resolves.toBe(true);
    await expect(bcrypt.compare("temporary-password", hash)).resolves.toBe(false);
  });

  it("confirms the current password for sensitive actions", async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: "user-1",
      passwordHash: await bcrypt.hash("current-password", 10),
      sessionVersion: 0,
      isActive: true
    });

    await expect(service.confirmPassword("user-1", "current-password")).resolves.toEqual({
      ok: true
    });
  });

  it("can confirm a sensitive action password through the caller transaction", async () => {
    const transactionUser = {
      findUnique: jest.fn().mockResolvedValue({
        id: "user-1",
        passwordHash: await bcrypt.hash("current-password", 10),
      sessionVersion: 0,
        isActive: true
      })
    };

    await expect(service.confirmPassword(
      "user-1",
      "current-password",
      { user: transactionUser } as never
    )).resolves.toEqual({ ok: true });

    expect(transactionUser.findUnique).toHaveBeenCalledWith({
      where: { id: "user-1" }
    });
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("rejects an invalid sensitive action confirmation password", async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: "user-1",
      passwordHash: await bcrypt.hash("current-password", 10),
      sessionVersion: 0,
      isActive: true
    });

    await expect(service.confirmPassword("user-1", "wrong-password")).rejects.toMatchObject({
      status: 400,
      message: "当前密码不正确，请重新输入"
    });
  });

  it("enforces 72-byte UTF-8 limit uniformly across confirmPassword, preparePasswordConfirmation, changePassword, updateMyProfile, and login", async () => {
    const over72Ascii = "a".repeat(73);
    const over72Chinese = "汉".repeat(25); // 75 bytes in UTF-8
    const exact72Chinese = "汉".repeat(24); // 72 bytes in UTF-8

    for (const badPassword of [over72Ascii, over72Chinese]) {
      await expect(service.confirmPassword("user-1", badPassword)).rejects.toMatchObject({
        status: 400,
        message: "密码不能超过72个英文字符或24个汉字"
      });
      await expect(service.preparePasswordConfirmation("user-1", badPassword)).rejects.toMatchObject({
        status: 400,
        message: "密码不能超过72个英文字符或24个汉字"
      });
      await expect(
        service.changePassword(
          { id: "user-1", name: "测试", phone: "13800000001" },
          { oldPassword: badPassword, newPassword: "valid-new-password" }
        )
      ).rejects.toMatchObject({
        status: 400,
        message: "密码不能超过72个英文字符或24个汉字"
      });
      await expect(
        service.changePassword(
          { id: "user-1", name: "测试", phone: "13800000001" },
          { oldPassword: "old-password", newPassword: badPassword }
        )
      ).rejects.toMatchObject({
        status: 400,
        message: "密码不能超过72个英文字符或24个汉字"
      });
      await expect(
        service.updateMyProfile(
          { id: "user-1", name: "测试", phone: "13800000001" },
          { name: "测试", phone: "13800000001", currentPassword: badPassword }
        )
      ).rejects.toMatchObject({
        status: 400,
        message: "密码不能超过72个英文字符或24个汉字"
      });
    }

    expect(prisma.user.findUnique).not.toHaveBeenCalled();

    prisma.user.findUnique.mockResolvedValue({
      id: "user-1",
      name: "测试",
      phone: "13800000001",
      passwordHash: await bcrypt.hash(exact72Chinese, 10),
      isActive: true,
      sessionVersion: 0
    });
    await expect(service.confirmPassword("user-1", exact72Chinese)).resolves.toEqual({ ok: true });
    await expect(
      service.login({ phone: "13800000001", password: over72Ascii })
    ).rejects.toMatchObject({ status: 401, message: "手机号或密码不正确" });
  });

  it("rate-limits per-user password confirmation across confirmPassword, preparePasswordConfirmation, changePassword, and updateMyProfile when AuthRateLimitService is injected", async () => {
    const rateLimitMap = new Map<string, { hits: number; expiresAt: Date }>();
    const rlPrisma = {
      ...prisma,
      authRateLimit: {
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        upsert: jest.fn(async ({ where, create, update }: {
          where: { key: string };
          create: { key: string; hits: number; expiresAt: Date };
          update: { hits: { increment: number } };
        }) => {
          const existing = rateLimitMap.get(where.key);
          if (existing) {
            existing.hits += update.hits.increment;
            return { ...existing };
          }
          const created = { hits: create.hits, expiresAt: create.expiresAt };
          rateLimitMap.set(where.key, created);
          return { ...created };
        })
      }
    };
    rlPrisma.$transaction.mockImplementation(async (callback) => callback(rlPrisma));
    rlPrisma.user.findUnique.mockResolvedValue({
      id: "user-rl",
      name: "测试",
      phone: "13800000001",
      passwordHash: await bcrypt.hash("correct-password", 10),
      isActive: true,
      mustChangePassword: false,
      sessionVersion: 0
    });
    const rlService = new AuthService(
      rlPrisma as never,
      tokens,
      undefined,
      undefined,
      new AuthRateLimitService(rlPrisma as never)
    );

    // Exhaust 20 attempts across the 4 confirmation methods
    for (let i = 0; i < 5; i++) {
      await expect(rlService.confirmPassword("user-rl", "wrong")).rejects.toBeInstanceOf(BadRequestException);
      await expect(rlService.preparePasswordConfirmation("user-rl", "wrong")).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        rlService.changePassword(
          { id: "user-rl", name: "测试", phone: "13800000001" },
          { oldPassword: "wrong", newPassword: "new-password-123" }
        )
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        rlService.updateMyProfile(
          { id: "user-rl", name: "测试", phone: "13800000001" },
          { name: "测试", phone: "13800000001", currentPassword: "wrong" }
        )
      ).rejects.toBeInstanceOf(BadRequestException);
    }

    // 21st attempt across any of the 4 methods hits 429 Too Many Requests
    await expect(rlService.confirmPassword("user-rl", "correct-password")).rejects.toMatchObject({ status: 429 });
    await expect(rlService.preparePasswordConfirmation("user-rl", "correct-password")).rejects.toMatchObject({ status: 429 });
    await expect(
      rlService.changePassword(
        { id: "user-rl", name: "测试", phone: "13800000001" },
        { oldPassword: "correct-password", newPassword: "new-password-123" }
      )
    ).rejects.toMatchObject({ status: 429 });
    await expect(
      rlService.updateMyProfile(
        { id: "user-rl", name: "测试", phone: "13800000001" },
        { name: "测试", phone: "13800000001", currentPassword: "correct-password" }
      )
    ).rejects.toMatchObject({ status: 429 });
  });

  it("skips real AuthRateLimitService gracefully when synthetic test prisma omits authRateLimit delegates", async () => {
    const hash = await bcrypt.hash("Synthetic@2026", 10);
    const syntheticPrisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ isActive: true, passwordHash: hash })
      },
      $transaction: jest.fn()
    };
    const realRateLimiter = new AuthRateLimitService(syntheticPrisma as never);
    const serviceWithSyntheticDb = new AuthService(
      syntheticPrisma as never,
      tokens,
      undefined,
      undefined,
      realRateLimiter
    );

    await expect(
      serviceWithSyntheticDb.preparePasswordConfirmation("user-synth", "Synthetic@2026")
    ).resolves.toEqual({ passwordHash: hash });
    expect(syntheticPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("attaches structured SENSITIVE_ACTION_ERROR_CODES on password confirmation failures without altering status or message (#920)", async () => {
    const hash = await bcrypt.hash("Correct@2026", 10);
    prisma.user.findUnique.mockResolvedValue({
      id: "user-code-1",
      name: "复核人",
      phone: "13800000099",
      passwordHash: hash,
      sessionVersion: 0,
      mustChangePassword: false,
      isActive: true
    });

    const captureError = async (fn: () => Promise<unknown>): Promise<HttpException> => {
      try {
        await fn();
      } catch (err) {
        return err as HttpException;
      }
      throw new Error("Expected exception");
    };

    const badConfirm = await captureError(() => service.confirmPassword("user-code-1", "wrong-pass"));
    expect(badConfirm).toBeInstanceOf(BadRequestException);
    expect(badConfirm.message).toBe("当前密码不正确，请重新输入");
    expect(badConfirm.getResponse()).toMatchObject({
      message: "当前密码不正确，请重新输入",
      code: SENSITIVE_ACTION_ERROR_CODES.INVALID_CONFIRMATION_PASSWORD
    });

    const badPrepare = await captureError(() => service.preparePasswordConfirmation("user-code-1", "wrong-pass"));
    expect(badPrepare).toBeInstanceOf(BadRequestException);
    expect(badPrepare.getResponse()).toMatchObject({
      message: "当前密码不正确，请重新输入",
      code: SENSITIVE_ACTION_ERROR_CODES.INVALID_CONFIRMATION_PASSWORD
    });

    const badTx = await captureError(() =>
      service.assertConfirmedPasswordInTransaction(prisma as never, "user-code-1", "stale-hash")
    );
    expect(badTx).toBeInstanceOf(UnauthorizedException);
    expect(badTx.getResponse()).toMatchObject({
      message: "当前密码不正确，请重新输入",
      code: SENSITIVE_ACTION_ERROR_CODES.INVALID_CONFIRMATION_PASSWORD
    });

    const tooLong = await captureError(() =>
      service.preparePasswordConfirmation("user-code-1", "a".repeat(73))
    );
    expect(tooLong).toBeInstanceOf(BadRequestException);
    expect(tooLong.getResponse()).toMatchObject({
      message: "密码不能超过72个英文字符或24个汉字",
      code: SENSITIVE_ACTION_ERROR_CODES.PASSWORD_CONFIRMATION_TOO_LONG
    });

    const rateLimitedService = new AuthService(
      prisma as never,
      tokens,
      undefined,
      undefined,
      {
        take: jest.fn().mockRejectedValue(new HttpException("操作过于频繁，请稍后再试或联系管理员", 429))
      } as never
    );
    const rateLimited = await captureError(() =>
      rateLimitedService.confirmPassword("user-code-1", "Correct@2026")
    );
    expect(rateLimited.getStatus()).toBe(429);
    expect(rateLimited.getResponse()).toMatchObject({
      message: "操作过于频繁，请稍后再试或联系管理员",
      code: SENSITIVE_ACTION_ERROR_CODES.PASSWORD_CONFIRMATION_RATE_LIMITED
    });
  });
});
