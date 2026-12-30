import {
  Injectable,
  NotFoundException,
  UnauthorizedException,
  BadRequestException,
  ConflictException,
  HttpException,
  Optional,
  ServiceUnavailableException,
  type OnApplicationShutdown
} from "@nestjs/common";
import { randomUUID } from "node:crypto";
import {
  ROLE_KEYS,
  SENSITIVE_ACTION_ERROR_CODES,
  type RoleKey
} from "@jiangkong/shared-domain";
import { Prisma, type User } from "@prisma/client";
import { AuditService } from "../audit/audit.service";
import { formatUserAgentLabel, getCurrentRequestContext } from "../common/request-id";
import { PrismaService } from "../database/prisma.service";
import type { AuthenticatedUser, AuthTokens } from "./auth.types";
import {
  isRefreshCookieOnlyMode,
  isTopRoleTwoFactorEnabled,
  maskPhoneForTwoFactor,
  requiresTopRoleTwoFactor,
  signTrustedDeviceToken,
  signTwoFactorChallengeToken,
  type TrustedDevicePayload,
  verifyRecoveryEscapeToken,
  verifyTrustedDeviceToken,
  verifyTwoFactorChallengeToken
} from "./auth-cookies";
import {
  type AuthSecurityMarkerDescriptor,
  recoveryEscapeActiveKey,
  SESSION_REVOKED_TTL_MS,
  SESSION_ROTATED_TTL_MS,
  sessionRevokedMarker,
  sessionRotatedKey,
  sessionRotatedMarker,
  TRUSTED_DEVICE_TTL_MS,
  trustedDeviceActiveKey,
  trustedDeviceActiveMarker,
  trustedDeviceExemptKey,
  trustedDeviceExemptMarker,
  trustedDeviceRevokedBeforeKey,
  trustedDeviceRevokedBeforeMarker,
  trustedDeviceRevokedKey,
  trustedDeviceRevokedMarker,
  USER_REVOKE_OTHERS_TTL_MS,
  userRevokeOthersMarker
} from "./auth-session-markers";
import type { ChangePasswordDto } from "./dto/change-password.dto";
import type { LoginDto } from "./dto/login.dto";
import type { LogoutDto } from "./dto/logout.dto";
import type { RefreshTokenDto } from "./dto/refresh-token.dto";
import type { UpdateMyProfileDto } from "./dto/update-my-profile.dto";
import type { ResendTwoFactorLoginDto, VerifyTwoFactorLoginDto } from "./dto/verify-two-factor.dto";
import { JwtTokenService } from "./jwt-token.service";
import {
  bcryptCompareAsync,
  bcryptHashAsync,
  shutdownPasswordCryptoWorkers
} from "./password-crypto";
import { AuthRateLimitService } from "./auth-rate-limit.service";
import { SmsVerificationService } from "./sms-verification.service";
import { timingSafeDigestEqual } from "./token-digest";
import { recordPersonnelFact } from "../organization/personnel-fact";

export interface LoginSecurityContext {
  trustedDeviceToken?: string;
  emergencyEscapeToken?: string;
  clientIp?: string;
}

export interface LoginSuccessResponse {
  requiresTwoFactor?: false;
  user: {
    id: string;
    name: string;
    phone: string | null;
    mustChangePassword: boolean;
    roleKeys: RoleKey[];
    globalRoleKeys: RoleKey[];
  };
  tokens: AuthTokens;
  trustedDeviceToken?: string;
}

export interface LoginTwoFactorChallengeResponse {
  requiresTwoFactor: true;
  challengeToken: string;
  maskedPhone: string;
  retryAfterSeconds: number;
}

export type LoginSecurityResponse = LoginSuccessResponse | LoginTwoFactorChallengeResponse;

export interface ActiveSessionView {
  id: string;
  deviceLabel: string;
  ipAddress: string;
  loginAt: string;
  lastActiveAt: string;
  expiresAt: string;
  isCurrent: boolean;
}

const ROLE_KEY_SET = new Set<string>(ROLE_KEYS);

function isRoleKey(value: string): value is RoleKey {
  return ROLE_KEY_SET.has(value);
}

type RefreshTokenPersistence = Pick<PrismaService, "refreshToken">;
type PasswordConfirmationPersistence = {
  user: { findUnique(args: { where: { id: string } }): Promise<Pick<User, "isActive" | "passwordHash"> | null> };
};

@Injectable()
export class AuthService implements OnApplicationShutdown {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: JwtTokenService,
    private readonly audit: AuditService = new AuditService(),
    @Optional() private readonly sms?: SmsVerificationService,
    @Optional() private readonly rateLimits?: AuthRateLimitService
  ) {}

  async onApplicationShutdown(): Promise<void> {
    await shutdownPasswordCryptoWorkers();
  }

  async login(input: LoginDto): Promise<LoginSuccessResponse> {
    const { user, roleScopes } = await this.authenticatePasswordCredentials(input);
    return this.completeAuthenticatedLogin(user, roleScopes, "auth.login");
  }

  async loginWithSecurity(
    input: LoginDto,
    context: LoginSecurityContext = {}
  ): Promise<LoginSecurityResponse> {
    const { user, roleScopes } = await this.authenticatePasswordCredentials(input);
    const allRoles = Array.from(new Set([...roleScopes.roleKeys, ...roleScopes.globalRoleKeys]));

    if (isTopRoleTwoFactorEnabled() && requiresTopRoleTwoFactor(allRoles)) {
      const now = new Date();
      const trusted = await this.verifyTrustedDeviceOnServer(
        user.id,
        user.sessionVersion ?? 0,
        context.trustedDeviceToken,
        now
      );
      if (trusted) {
        return this.completeAuthenticatedLogin(user, roleScopes, "auth.login", {
          trustedDeviceUsed: true,
          trustedDeviceId: trusted.did
        });
      }

      const escapeToken = context.emergencyEscapeToken?.trim() || input.emergencyEscapeToken?.trim();
      if (escapeToken) {
        await this.consumeRecoveryEscapeToken(user, roleScopes, escapeToken, now);
        return this.completeAuthenticatedLogin(user, roleScopes, "auth.login.recovery_escape", {
          recoveryEscapeUsed: true
        });
      }

      if (!user.phone?.trim()) {
        throw new ServiceUnavailableException("当前高权限账号未绑定手机号，无法完成短信二次验证，请联系管理员");
      }
      if (!this.sms) {
        throw new ServiceUnavailableException("短信二次验证服务暂未开通，请联系管理员");
      }
      const challenge = signTwoFactorChallengeToken({
        userId: user.id,
        sessionVersion: user.sessionVersion ?? 0,
        phone: user.phone
      });
      const binding = this.twoFactorBinding(user.id, user.sessionVersion ?? 0, challenge.nonce);
      const clientIp = context.clientIp ?? getCurrentRequestContext()?.ipAddress ?? "unknown";
      const smsResult = await this.sms.send(user.phone, "login_2fa", clientIp, binding, true);
      const maskedPhone = maskPhoneForTwoFactor(user.phone);
      await this.audit.record(this.prisma, {
        actorUserId: user.id,
        action: "auth.login.2fa_challenged",
        businessType: "user",
        businessId: user.id,
        metadata: { maskedPhone }
      });
      return {
        requiresTwoFactor: true,
        challengeToken: challenge.token,
        maskedPhone,
        retryAfterSeconds: smsResult.retryAfterSeconds
      };
    }

    return this.completeAuthenticatedLogin(user, roleScopes, "auth.login");
  }

  async verifyTwoFactorLogin(input: VerifyTwoFactorLoginDto): Promise<LoginSuccessResponse> {
    const challenge = verifyTwoFactorChallengeToken(input.challengeToken);
    if (!challenge) {
      throw new UnauthorizedException("二次验证会话已失效，请重新输入手机号和密码登录");
    }
    const limiter = this.resolveRateLimiter();
    if (limiter) {
      await limiter.take([
        {
          scope: "login-2fa-verify-nonce",
          value: `${challenge.sub}:${challenge.nonce}`,
          seconds: 900,
          max: 10
        }
      ]);
    }
    const user = await this.prisma.user.findUnique({ where: { id: challenge.sub } });
    if (
      !user?.isActive ||
      !user.phone ||
      user.phone !== challenge.phone ||
      (user.sessionVersion ?? 0) !== challenge.ver ||
      (user.temporaryPasswordExpiresAt && user.temporaryPasswordExpiresAt <= new Date())
    ) {
      throw new UnauthorizedException("二次验证会话已失效，请重新登录");
    }
    if (!this.sms) {
      throw new ServiceUnavailableException("短信二次验证服务暂未开通，请联系管理员");
    }
    const binding = this.twoFactorBinding(user.id, user.sessionVersion ?? 0, challenge.nonce);
    await this.sms.verify(user.phone, "login_2fa", input.code, binding);

    const roleScopes = await this.loadUserRoleScopes(user.id);
    const nowMs = Date.now();
    const nowSeconds = Math.floor(nowMs / 1000);
    const deviceId = randomUUID();
    const trustedDeviceToken = signTrustedDeviceToken({
      userId: user.id,
      sessionVersion: user.sessionVersion ?? 0,
      deviceId,
      nowSeconds
    });
    await this.setSecurityMarker(
      this.prisma,
      trustedDeviceActiveMarker(user.id, deviceId),
      new Date(nowMs + TRUSTED_DEVICE_TTL_MS)
    );
    const result = await this.completeAuthenticatedLogin(user, roleScopes, "auth.login.2fa_verified", {
      trustedDeviceIssued: true,
      trustedDeviceId: deviceId
    });
    return {
      ...result,
      trustedDeviceToken
    };
  }

  async resendTwoFactorLogin(
    input: ResendTwoFactorLoginDto,
    clientIp?: string
  ): Promise<{ ok: true; maskedPhone: string; retryAfterSeconds: number }> {
    const challenge = verifyTwoFactorChallengeToken(input.challengeToken);
    if (!challenge) {
      throw new UnauthorizedException("二次验证会话已失效，请重新输入手机号和密码登录");
    }
    const limiter = this.resolveRateLimiter();
    if (limiter) {
      await limiter.take([
        {
          scope: "login-2fa-resend-nonce",
          value: `${challenge.sub}:${challenge.nonce}`,
          seconds: 900,
          max: 5
        }
      ]);
    }
    const user = await this.prisma.user.findUnique({ where: { id: challenge.sub } });
    if (
      !user?.isActive ||
      !user.phone ||
      user.phone !== challenge.phone ||
      (user.sessionVersion ?? 0) !== challenge.ver ||
      (user.temporaryPasswordExpiresAt && user.temporaryPasswordExpiresAt <= new Date())
    ) {
      throw new UnauthorizedException("二次验证会话已失效，请重新登录");
    }
    if (!this.sms) {
      throw new ServiceUnavailableException("短信二次验证服务暂未开通，请联系管理员");
    }
    const binding = this.twoFactorBinding(user.id, user.sessionVersion ?? 0, challenge.nonce);
    const resolvedIp = clientIp ?? getCurrentRequestContext()?.ipAddress ?? "unknown";
    const smsResult = await this.sms.send(user.phone, "login_2fa", resolvedIp, binding, true);
    return {
      ok: true,
      maskedPhone: maskPhoneForTwoFactor(user.phone),
      retryAfterSeconds: smsResult.retryAfterSeconds
    };
  }

  private resolveRateLimiter(): AuthRateLimitService | undefined {
    return this.rateLimits ?? this.sms?.rateLimiter;
  }

  private twoFactorBinding(userId: string, sessionVersion: number, nonce: string): string {
    return `login2fa:${userId}:${sessionVersion}:${nonce}`;
  }

  private async recordFailedLoginAudit(
    user: Pick<User, "id"> | null,
    phone: string,
    reason:
      | "user_not_found"
      | "user_inactive"
      | "no_password"
      | "temporary_password_expired"
      | "invalid_password"
  ): Promise<void> {
    if (typeof this.prisma.auditLog?.create !== "function") {
      return;
    }
    try {
      await this.audit.record(this.prisma, {
        actorUserId: user?.id ?? null,
        action: "auth.login.failed",
        businessType: "user",
        businessId: user?.id ?? null,
        metadata: {
          maskedPhone: maskPhoneForTwoFactor(phone),
          reason
        }
      });
    } catch {
      // 审计写入异常不得泄露内部细节或影响统一认证错误返回
    }
  }

  private async authenticatePasswordCredentials(input: LoginDto) {
    const user = await this.prisma.user.findUnique({
      where: { phone: input.phone }
    });

    if (!user) {
      await this.recordFailedLoginAudit(null, input.phone, "user_not_found");
      throw new UnauthorizedException("手机号或密码不正确");
    }

    if (!user.isActive) {
      await this.recordFailedLoginAudit(user, input.phone, "user_inactive");
      throw new UnauthorizedException("手机号或密码不正确");
    }

    if (!user.passwordHash) {
      await this.recordFailedLoginAudit(user, input.phone, "no_password");
      throw new UnauthorizedException("手机号或密码不正确");
    }

    if (user.temporaryPasswordExpiresAt && user.temporaryPasswordExpiresAt <= new Date()) {
      await this.recordFailedLoginAudit(user, input.phone, "temporary_password_expired");
      throw new UnauthorizedException("手机号或密码不正确");
    }

    if (Buffer.byteLength(input.password, "utf8") > 72) {
      await this.recordFailedLoginAudit(user, input.phone, "invalid_password");
      throw new UnauthorizedException("手机号或密码不正确");
    }

    const passwordMatched = await bcryptCompareAsync(input.password, user.passwordHash);

    if (!passwordMatched) {
      await this.recordFailedLoginAudit(user, input.phone, "invalid_password");
      throw new UnauthorizedException("手机号或密码不正确");
    }

    const roleScopes = await this.loadUserRoleScopes(user.id);
    return { user, roleScopes };
  }

  private async completeAuthenticatedLogin(
    user: User,
    roleScopes: { roleKeys: RoleKey[]; globalRoleKeys: RoleKey[] },
    auditAction: "auth.login" | "auth.login.2fa_verified" | "auth.login.recovery_escape",
    extraAuditMetadata: Record<string, unknown> = {}
  ): Promise<LoginSuccessResponse> {
    const now = new Date();
    await this.prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: now }
    });

    const sessionId = randomUUID();
    const familyId = randomUUID();
    const requestContext = getCurrentRequestContext();
    const deviceLabel = formatUserAgentLabel(requestContext?.userAgent);
    const tokens = await this.issueTokens(
      {
        id: user.id,
        name: user.name,
        phone: user.phone,
        sessionVersion: user.sessionVersion,
        sessionId
      },
      this.prisma,
      sessionId,
      familyId
    );

    await this.audit.record(this.prisma, {
      actorUserId: user.id,
      action: auditAction,
      businessType: "user",
      businessId: user.id,
      metadata: {
        phone: user.phone,
        sessionId,
        familyId,
        loginAt: now.toISOString(),
        deviceLabel,
        ...extraAuditMetadata
      }
    });

    return {
      user: {
        id: user.id,
        name: user.name,
        phone: user.phone,
        mustChangePassword: user.mustChangePassword,
        roleKeys: roleScopes.roleKeys,
        globalRoleKeys: roleScopes.globalRoleKeys
      },
      tokens
    };
  }

  private async loadUserRoleScopes(userId: string) {
    const [userPositions, projectMembers] = await Promise.all([
      this.prisma.userPosition.findMany({ where: { userId } }),
      this.prisma.projectMember.findMany({ where: { userId } })
    ]);
    const positionIds = Array.from(new Set(userPositions.map((position) => position.positionId)));
    const positions = positionIds.length
      ? await this.prisma.position.findMany({ where: { id: { in: positionIds } } })
      : [];

    const roleKeys = Array.from(
      new Set([
        ...positions.map((position) => position.key as RoleKey),
        ...projectMembers.map((member) => member.positionKey as RoleKey)
      ])
    );
    const globalPositionIds = new Set(
      userPositions
        .filter((assignment) => assignment.projectId === null)
        .map((assignment) => assignment.positionId)
    );
    const globalRoleKeys = Array.from(
      new Set(
        positions
          .filter((position) => globalPositionIds.has(position.id))
          .map((position) => position.key)
          .filter(isRoleKey)
      )
    );

    return { roleKeys, globalRoleKeys };
  }

  private userSummary(user: {
    id: string;
    name: string;
    phone: string | null;
    mustChangePassword: boolean;
  }, roleScopes: { roleKeys: RoleKey[]; globalRoleKeys: RoleKey[] }) {
    return {
      id: user.id,
      name: user.name,
      phone: user.phone,
      mustChangePassword: user.mustChangePassword,
      roleKeys: roleScopes.roleKeys,
      globalRoleKeys: roleScopes.globalRoleKeys
    };
  }

  async refresh(input: RefreshTokenDto, cookieRefreshToken?: string) {
    const refreshToken = this.resolveRefreshToken(input.refreshToken, cookieRefreshToken);
    if (!refreshToken) {
      throw new UnauthorizedException("刷新登录凭证无效，请重新登录");
    }
    const payload = this.tokens.verifyRefreshToken(refreshToken);
    const tokenHash = this.tokens.hashToken(refreshToken);
    const nextSessionId = randomUUID();
    const requestContext = getCurrentRequestContext();
    const outcome = await this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const stored = await tx.refreshToken.findUnique({
        where: { tokenHash }
      });

      if (
        !stored ||
        !timingSafeDigestEqual(stored.tokenHash, tokenHash) ||
        stored.userId !== payload.sub
      ) {
        return { status: "invalid" as const };
      }

      const familyId = stored.familyId ?? stored.id;

      if (stored.revokedAt) {
        await this.revokeRefreshTokenFamilyOnReplay(tx, stored, familyId, now);
        return { status: "replay" as const };
      }

      if (stored.expiresAt < now) {
        return { status: "invalid" as const };
      }

      const user = await tx.user.findUnique({
        where: { id: payload.sub }
      });

      if (!user?.isActive || (user.sessionVersion ?? 0) !== (payload.ver ?? 0) ||
        (user.temporaryPasswordExpiresAt && user.temporaryPasswordExpiresAt <= now)) {
        return { status: "invalid" as const };
      }

      const consumed = await tx.refreshToken.updateMany({
        where: {
          id: stored.id,
          revokedAt: null,
          expiresAt: { gt: now }
        },
        data: { revokedAt: now }
      });

      if (consumed.count !== 1) {
        return { status: "invalid" as const };
      }

      await this.setSecurityMarker(
        tx,
        sessionRotatedMarker(stored.id, user.id),
        new Date(now.getTime() + SESSION_ROTATED_TTL_MS)
      );

      const issued = await this.issueTokens(
        {
          id: user.id,
          name: user.name,
          phone: user.phone,
          sessionVersion: user.sessionVersion,
          sessionId: nextSessionId
        },
        tx,
        nextSessionId,
        familyId
      );

      if (typeof tx.auditLog?.create === "function") {
        await this.audit.record(tx, {
          actorUserId: user.id,
          action: "auth.session.refresh",
          businessType: "user",
          businessId: user.id,
          metadata: {
            sessionId: nextSessionId,
            previousSessionId: stored.id,
            familyId,
            deviceLabel: formatUserAgentLabel(requestContext?.userAgent)
          }
        });
      }

      return { status: "rotated" as const, tokens: issued };
    });

    if (outcome.status !== "rotated") {
      throw new UnauthorizedException("刷新登录凭证无效，请重新登录");
    }

    return { tokens: outcome.tokens };
  }

  async logout(input: LogoutDto, cookieRefreshToken?: string, trustedDeviceToken?: string) {
    const refreshToken = this.resolveRefreshToken(input.refreshToken, cookieRefreshToken);
    if (!refreshToken) {
      await this.revokeTrustedDeviceByCookie(trustedDeviceToken);
      return { ok: true };
    }
    const tokenHash = this.tokens.hashToken(refreshToken);
    const now = new Date();
    let foundValidStored = false;
    const runLogout = async (tx: Prisma.TransactionClient | PrismaService) => {
      const stored = await tx.refreshToken.findUnique({
        where: { tokenHash }
      });

      if (!stored || !timingSafeDigestEqual(stored.tokenHash, tokenHash)) {
        return;
      }
      foundValidStored = true;

      if (!stored.revokedAt) {
        await tx.refreshToken.update({
          where: { id: stored.id },
          data: { revokedAt: now }
        });
      }

      const familyId = stored.familyId ?? stored.id;
      const familyActiveSessions =
        typeof tx.refreshToken?.findMany === "function"
          ? await tx.refreshToken.findMany({
              where: {
                userId: stored.userId,
                familyId,
                revokedAt: null
              },
              select: { id: true }
            })
          : [];
      const sessionIdsToRevoke = [
        ...new Set([stored.id, ...familyActiveSessions.map((item) => item.id)])
      ];
      const rotatedChildIds = sessionIdsToRevoke.filter((id) => id !== stored.id);
      if (rotatedChildIds.length > 0 && typeof tx.refreshToken?.updateMany === "function") {
        await tx.refreshToken.updateMany({
          where: {
            id: { in: rotatedChildIds },
            userId: stored.userId,
            revokedAt: null
          },
          data: { revokedAt: now }
        });
      }
      if (!stored.revokedAt || rotatedChildIds.length > 0) {
        await this.audit.record(tx, {
          actorUserId: stored.userId,
          action: "auth.logout",
          businessType: "user",
          businessId: stored.userId,
          metadata: {
            sessionId: stored.id,
            ...(rotatedChildIds.length > 0 ? { revokedFamilySessionIds: rotatedChildIds } : {})
          }
        });
      }

      await this.markSessionsExplicitlyRevoked(tx, stored.userId, sessionIdsToRevoke, now);

      const deviceIds = await this.findAuditTrustedDeviceIdsForSessions(
        tx,
        stored.userId,
        new Set(sessionIdsToRevoke)
      );
      if (trustedDeviceToken) {
        const verifiedDid = await this.verifyTrustedDeviceIdForUser(tx, stored.userId, trustedDeviceToken);
        if (verifiedDid) {
          deviceIds.push(verifiedDid);
        }
      }
      await this.revokeTrustedDeviceIds(tx, stored.userId, deviceIds, now);
    };

    if (typeof this.prisma.$transaction === "function") {
      await this.prisma.$transaction((tx) => runLogout(tx));
    } else {
      await runLogout(this.prisma);
    }

    if (!foundValidStored) {
      await this.revokeTrustedDeviceByCookie(trustedDeviceToken);
    }

    return { ok: true };
  }

  async listActiveSessions(
    user: AuthenticatedUser,
    cookieRefreshToken?: string
  ): Promise<{
    sessions: ActiveSessionView[];
    currentSessionId: string | null;
    availableActions: Array<"revoke_session" | "revoke_other_sessions">;
  }> {
    const now = new Date();
    const activeTokens = await this.prisma.refreshToken.findMany({
      where: {
        userId: user.id,
        revokedAt: null,
        expiresAt: { gt: now }
      },
      orderBy: { createdAt: "desc" }
    });

    const currentSessionId = await this.resolveCurrentSessionId(user, cookieRefreshToken, activeTokens);
    const logs = typeof this.prisma.auditLog?.findMany === "function"
      ? await this.prisma.auditLog.findMany({
          where: {
            actorUserId: user.id,
            action: {
              in: [
                "auth.login",
                "auth.login.2fa_verified",
                "auth.login.recovery_escape",
                "auth.session.refresh"
              ]
            }
          },
          orderBy: { createdAt: "desc" },
          take: 200
        })
      : [];

    const metadataBySessionId = new Map<
      string,
      { deviceLabel: string; ipAddress: string; loginAt: string; previousSessionId?: string }
    >();
    for (const log of logs) {
      const meta =
        log.metadata && typeof log.metadata === "object" && !Array.isArray(log.metadata)
          ? (log.metadata as Record<string, unknown>)
          : {};
      const sessionId = typeof meta.sessionId === "string" ? meta.sessionId : undefined;
      if (!sessionId || metadataBySessionId.has(sessionId)) continue;
      const uaLabel = formatUserAgentLabel(log.userAgent);
      const deviceLabel =
        uaLabel !== "—"
          ? uaLabel
          : typeof meta.deviceLabel === "string" && meta.deviceLabel.trim()
            ? meta.deviceLabel.trim()
            : "浏览器会话";
      const ipAddress = log.ipAddress?.trim() || "—";
      const loginAt =
        typeof meta.loginAt === "string" && meta.loginAt.trim()
          ? meta.loginAt.trim()
          : log.createdAt.toISOString();
      const previousSessionId =
        typeof meta.previousSessionId === "string" ? meta.previousSessionId : undefined;
      metadataBySessionId.set(sessionId, { deviceLabel, ipAddress, loginAt, previousSessionId });
    }

    const resolveLoginAt = (sessionId: string, fallbackIso: string): string => {
      const visited = new Set<string>();
      let cursor: string | undefined = sessionId;
      let earliest = fallbackIso;
      while (cursor && !visited.has(cursor)) {
        visited.add(cursor);
        const entry = metadataBySessionId.get(cursor);
        if (!entry) break;
        earliest = entry.loginAt;
        cursor = entry.previousSessionId;
      }
      return earliest;
    };

    const sessions: ActiveSessionView[] = activeTokens.map((row) => {
      const meta = metadataBySessionId.get(row.id);
      const createdIso = row.createdAt.toISOString();
      return {
        id: row.id,
        deviceLabel: meta?.deviceLabel ?? "浏览器会话",
        ipAddress: meta?.ipAddress ?? "—",
        loginAt: resolveLoginAt(row.id, createdIso),
        lastActiveAt: createdIso,
        expiresAt: row.expiresAt.toISOString(),
        isCurrent: Boolean(currentSessionId && row.id === currentSessionId)
      };
    });

    return {
      sessions,
      currentSessionId,
      availableActions: ["revoke_session", "revoke_other_sessions"]
    };
  }

  async revokeSession(
    user: AuthenticatedUser,
    sessionId: string,
    cookieRefreshToken?: string,
    trustedDeviceToken?: string
  ): Promise<{ ok: true; revokedSessionId: string; revokedCurrent: boolean }> {
    const currentSessionId = await this.resolveCurrentSessionId(user, cookieRefreshToken);
    if (user.sessionId && !currentSessionId) {
      throw new UnauthorizedException("当前登录会话已失效，请重新登录");
    }

    const now = new Date();

    const runRevoke = async (tx: Prisma.TransactionClient | PrismaService) => {
      const existing = await tx.refreshToken.findFirst({
        where: {
          id: sessionId,
          userId: user.id
        }
      });
      if (!existing) {
        throw new NotFoundException("未找到对应的在线设备会话");
      }

      if (!existing.revokedAt) {
        await tx.refreshToken.update({
          where: { id: existing.id },
          data: { revokedAt: now }
        });
      }

      const familyId = existing.familyId ?? existing.id;
      const familyActiveSessions =
        typeof tx.refreshToken?.findMany === "function"
          ? await tx.refreshToken.findMany({
              where: {
                userId: user.id,
                familyId,
                revokedAt: null
              },
              select: { id: true }
            })
          : [];
      const sessionIdsToRevoke = [
        ...new Set([existing.id, ...familyActiveSessions.map((item) => item.id)])
      ];
      const revokedCurrent = Boolean(
        currentSessionId && sessionIdsToRevoke.includes(currentSessionId)
      );
      const rotatedChildIds = sessionIdsToRevoke.filter((id) => id !== existing.id);
      if (rotatedChildIds.length > 0 && typeof tx.refreshToken?.updateMany === "function") {
        await tx.refreshToken.updateMany({
          where: {
            id: { in: rotatedChildIds },
            userId: user.id,
            revokedAt: null
          },
          data: { revokedAt: now }
        });
      }
      if (!existing.revokedAt || rotatedChildIds.length > 0) {
        await this.audit.record(tx, {
          actorUserId: user.id,
          action: "auth.session.revoke",
          businessType: "user",
          businessId: user.id,
          metadata: {
            sessionId: existing.id,
            revokedCurrent,
            ...(rotatedChildIds.length > 0 ? { revokedFamilySessionIds: rotatedChildIds } : {})
          }
        });
      }

      await this.markSessionsExplicitlyRevoked(tx, user.id, sessionIdsToRevoke, now);

      const deviceIds = await this.findAuditTrustedDeviceIdsForSessions(
        tx,
        user.id,
        new Set(sessionIdsToRevoke)
      );
      if (revokedCurrent && trustedDeviceToken) {
        const verifiedDid = await this.verifyTrustedDeviceIdForUser(tx, user.id, trustedDeviceToken, user.sessionVersion);
        if (verifiedDid) {
          deviceIds.push(verifiedDid);
        }
      }
      await this.revokeTrustedDeviceIds(tx, user.id, deviceIds, now);
      return {
        ok: true as const,
        revokedSessionId: existing.id,
        revokedCurrent
      };
    };

    if (typeof this.prisma.$transaction === "function") {
      return this.prisma.$transaction((tx) => runRevoke(tx));
    }
    return runRevoke(this.prisma);
  }

  async revokeOtherSessions(
    user: AuthenticatedUser,
    options: { bodyRefreshToken?: string; cookieRefreshToken?: string; trustedDeviceToken?: string } = {}
  ): Promise<{ ok: true; revokedCount: number; keptSessionId: string }> {
    const refreshToken = this.resolveRefreshToken(options.bodyRefreshToken, options.cookieRefreshToken);
    const currentSessionId = await this.resolveCurrentSessionId(user, refreshToken);
    if (!currentSessionId) {
      if (user.sessionId || refreshToken) {
        throw new UnauthorizedException("当前登录会话已失效，请重新登录");
      }
      throw new BadRequestException("无法识别当前设备会话，请重新登录后再执行下线其他设备");
    }

    const now = new Date();
    const runRevokeOthers = async (tx: Prisma.TransactionClient | PrismaService) => {
      const otherTokens = typeof tx.refreshToken?.findMany === "function"
        ? await tx.refreshToken.findMany({
            where: {
              userId: user.id,
              revokedAt: null,
              id: { not: currentSessionId }
            },
            select: { id: true }
          })
        : [];

      const result = await tx.refreshToken.updateMany({
        where: {
          userId: user.id,
          revokedAt: null,
          id: { not: currentSessionId }
        },
        data: { revokedAt: now }
      });

      const otherSessionIds = otherTokens.map((row) => row.id);
      if (otherSessionIds.length > 0) {
        await this.markSessionsExplicitlyRevoked(tx, user.id, otherSessionIds, now);
      }
      await this.setSecurityMarker(
        tx,
        userRevokeOthersMarker(user.id),
        new Date(now.getTime() + USER_REVOKE_OTHERS_TTL_MS)
      );

      let keptDid: string | undefined;
      if (options.trustedDeviceToken) {
        keptDid = (await this.verifyTrustedDeviceIdForUser(
          tx,
          user.id,
          options.trustedDeviceToken,
          user.sessionVersion
        )) ?? undefined;
      }
      if (!keptDid) {
        const currentDids = await this.findAuditTrustedDeviceIdsForSessions(
          tx,
          user.id,
          new Set([currentSessionId])
        );
        keptDid = currentDids[0];
      }

      const allAuditDids = await this.findAllAuditTrustedDeviceIds(tx, user.id);
      const otherDids = allAuditDids.filter((did) => did !== keptDid);
      await this.revokeTrustedDeviceIds(tx, user.id, otherDids, now);

      const trustedCutoffExpiresAt = new Date(now.getTime() + TRUSTED_DEVICE_TTL_MS);
      await this.setSecurityMarker(
        tx,
        trustedDeviceRevokedBeforeMarker(user.id),
        trustedCutoffExpiresAt
      );
      if (keptDid) {
        await this.setSecurityMarker(
          tx,
          trustedDeviceExemptMarker(user.id, keptDid),
          trustedCutoffExpiresAt
        );
      }

      await this.audit.record(tx, {
        actorUserId: user.id,
        action: "auth.session.revoke_others",
        businessType: "user",
        businessId: user.id,
        metadata: {
          keptSessionId: currentSessionId,
          revokedCount: result.count
        }
      });

      return result.count;
    };

    const revokedCount = typeof this.prisma.$transaction === "function"
      ? await this.prisma.$transaction((tx) => runRevokeOthers(tx))
      : await runRevokeOthers(this.prisma);

    return {
      ok: true,
      revokedCount,
      keptSessionId: currentSessionId
    };
  }

  async verifyScreenUnlockPassword(user: AuthenticatedUser, password: string): Promise<{ ok: true }> {
    await this.confirmPassword(user.id, password);
    await this.audit.record(this.prisma, {
      actorUserId: user.id,
      action: "auth.screen.unlock",
      businessType: "user",
      businessId: user.id,
      metadata: { sessionId: user.sessionId ?? null }
    });
    return { ok: true };
  }

  private async resolveCurrentSessionId(
    user: AuthenticatedUser,
    refreshToken?: string,
    activeTokens?: Array<{ id: string; tokenHash: string }>
  ): Promise<string | null> {
    const now = new Date();
    if (user.sessionId) {
      if (activeTokens) {
        return activeTokens.some((row) => row.id === user.sessionId) ? user.sessionId : null;
      }
      if (typeof this.prisma.refreshToken?.findFirst === "function") {
        const active = await this.prisma.refreshToken.findFirst({
          where: {
            id: user.sessionId,
            userId: user.id,
            revokedAt: null,
            expiresAt: { gt: now }
          },
          select: { id: true }
        });
        return active?.id ?? null;
      }
      return null;
    }
    const candidate = refreshToken?.trim();
    if (!candidate) return null;
    const tokenHash = this.tokens.hashToken(candidate);
    if (activeTokens) {
      return activeTokens.find((row) => timingSafeDigestEqual(row.tokenHash, tokenHash))?.id ?? null;
    }
    const stored = await this.prisma.refreshToken.findUnique({ where: { tokenHash } });
    if (
      !stored ||
      !timingSafeDigestEqual(stored.tokenHash, tokenHash) ||
      stored.userId !== user.id ||
      stored.revokedAt ||
      stored.expiresAt <= now
    ) {
      return null;
    }
    return stored.id;
  }

  async changePassword(user: AuthenticatedUser, input: ChangePasswordDto) {
    this.assertPasswordPolicy(input.newPassword);
    await this.enforcePasswordConfirmationGuard(user.id, input.oldPassword);

    const storedUser = await this.prisma.user.findUnique({
      where: { id: user.id }
    });

    if (!storedUser?.isActive || !storedUser.passwordHash) {
      throw new UnauthorizedException("当前账号无效，请重新登录");
    }

    const oldPasswordMatched = await bcryptCompareAsync(input.oldPassword, storedUser.passwordHash);

    if (!oldPasswordMatched) {
      throw new BadRequestException({
        message: "当前密码不正确，请重新输入",
        code: SENSITIVE_ACTION_ERROR_CODES.INVALID_CONFIRMATION_PASSWORD
      });
    }

    if (await bcryptCompareAsync(input.newPassword, storedUser.passwordHash)) {
      throw new BadRequestException("新密码不能与当前密码相同，请设置本人新密码");
    }

    const name = input.name?.trim();
    if (storedUser.mustChangePassword && !name) {
      throw new BadRequestException("首次登录时请输入真实姓名");
    }

    const passwordHash = await this.hashPassword(input.newPassword);
    const updatedUser = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id: user.id, passwordHash: storedUser.passwordHash,
          sessionVersion: storedUser.sessionVersion, isActive: true },
        data: {
          ...(name ? { name } : {}),
          passwordHash,
          mustChangePassword: false,
          temporaryPasswordExpiresAt: null,
          sessionVersion: { increment: 1 }
        }
      });
      await tx.refreshToken.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() }
      });
      await this.audit.record(tx, {
        actorUserId: user.id,
        action: "auth.password.change",
        businessType: "user",
        businessId: user.id,
        metadata: { nameUpdated: Boolean(name) }
      });
      if (name && name !== storedUser.name) await recordPersonnelFact(tx, {
        actorUserId: user.id, userId: user.id, action: "profile_adjust", reason: "本人确认真实姓名",
        before: { name: storedUser.name }, after: { name }
      });
      return updated;
    }).catch((error: unknown) => {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "P2025") {
        throw new ConflictException("账号状态已变化，请重新登录后修改密码");
      }
      throw error;
    });

    return {
      ok: true,
      user: this.userSummary(updatedUser, await this.loadUserRoleScopes(user.id)),
      tokens: await this.issueTokens(updatedUser)
    };
  }

  async updateMyProfile(user: AuthenticatedUser, input: UpdateMyProfileDto) {
    await this.enforcePasswordConfirmationGuard(user.id, input.currentPassword);

    const storedUser = await this.prisma.user.findUnique({ where: { id: user.id } });
    if (!storedUser?.isActive || !storedUser.passwordHash) {
      throw new UnauthorizedException("当前账号无效，请重新登录");
    }

    const passwordMatched = await bcryptCompareAsync(input.currentPassword, storedUser.passwordHash);
    if (!passwordMatched) {
      throw new BadRequestException({
        message: "当前密码不正确，请重新输入",
        code: SENSITIVE_ACTION_ERROR_CODES.INVALID_CONFIRMATION_PASSWORD
      });
    }

    const name = input.name.trim();
    if (input.phone !== storedUser.phone) {
      const pending = await this.prisma.employeeRegistration.findFirst({ where: { phone: input.phone, status: { not: "approved" } }, select: { userId: true } });
      if (pending && pending.userId !== user.id) throw new ConflictException("该手机号已有入职申请，请联系综合部或董事长核对");
      if (!this.sms) throw new ServiceUnavailableException("短信验证暂未开通，请联系管理员");
      await this.sms.verify(input.phone, "change_phone", input.code, `user:${storedUser.id}:${storedUser.sessionVersion}`);
    }
    let updatedUser;
    try {
      updatedUser = await this.prisma.$transaction(async (tx) => {
        if (input.phone !== storedUser.phone) {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`employee-phone:${input.phone}`}))`;
          const application = await tx.employeeRegistration.findFirst({ where: { phone: input.phone, status: { not: "approved" } }, select: { userId: true } });
          if (application && application.userId !== user.id) {
            throw new ConflictException("该手机号已有入职申请，请联系综合部或董事长核对");
          }
        }
        const updated = await tx.user.update({
          where: { id: user.id, passwordHash: storedUser.passwordHash,
            sessionVersion: storedUser.sessionVersion, isActive: true },
          data: { name, phone: input.phone, sessionVersion: { increment: 1 } }
        });
        await tx.refreshToken.updateMany({
          where: { userId: user.id, revokedAt: null },
          data: { revokedAt: new Date() }
        });
        await this.audit.record(tx, {
          actorUserId: user.id,
          action: "auth.profile.update",
          businessType: "user",
          businessId: user.id,
          metadata: {
            changedFields: [
              ...(name !== storedUser.name ? ["name"] : []),
              ...(input.phone !== storedUser.phone ? ["phone"] : [])
            ]
          }
        });
        await recordPersonnelFact(tx, { actorUserId: user.id, userId: user.id, action: "profile_adjust", reason: "本人修改资料",
          before: { name: storedUser.name, phone: storedUser.phone }, after: { name, phone: input.phone } });
        return updated;
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
        throw new ConflictException("该手机号已被其他账号使用");
      }
      if (typeof error === "object" && error !== null && "code" in error && ["P2025", "P2034"].includes(String(error.code))) {
        throw new ConflictException("账号状态已变化，请重新登录后修改资料");
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2010" && error.meta?.code === "40001") {
        throw new ConflictException("手机号状态已变化，请刷新后重试");
      }
      throw error;
    }

    return {
      user: this.userSummary(updatedUser, await this.loadUserRoleScopes(user.id)),
      tokens: await this.issueTokens(updatedUser)
    };
  }

  /**
   * Verifies password OUTSIDE any DB transaction (off-thread bcrypt) and returns the verified
   * passwordHash so the subsequent DB transaction only performs a sub-millisecond equality check.
   */
  async preparePasswordConfirmation(
    userId: string,
    password: string
  ): Promise<{ passwordHash: string }> {
    await this.enforcePasswordConfirmationGuard(userId, password);

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { isActive: true, passwordHash: true }
    });

    if (!user?.isActive || !user.passwordHash) {
      throw new UnauthorizedException({
        message: "当前密码不正确，请重新输入",
        code: SENSITIVE_ACTION_ERROR_CODES.INVALID_CONFIRMATION_PASSWORD
      });
    }

    const passwordMatched = await bcryptCompareAsync(password, user.passwordHash);
    if (!passwordMatched) {
      throw new BadRequestException({
        message: "当前密码不正确，请重新输入",
        code: SENSITIVE_ACTION_ERROR_CODES.INVALID_CONFIRMATION_PASSWORD
      });
    }

    return { passwordHash: user.passwordHash };
  }

  /**
   * Re-verifies inside a DB transaction that the user is still active and passwordHash has not
   * changed since `preparePasswordConfirmation` ran — zero bcrypt CPU while holding DB locks.
   */
  async assertConfirmedPasswordInTransaction(
    persistence: PasswordConfirmationPersistence,
    userId: string,
    verifiedPasswordHash: string
  ): Promise<{ ok: true }> {
    const user = await persistence.user.findUnique({
      where: { id: userId }
    });
    if (!user?.isActive || !user.passwordHash || !timingSafeDigestEqual(user.passwordHash, verifiedPasswordHash)) {
      throw new UnauthorizedException({
        message: "当前密码不正确，请重新输入",
        code: SENSITIVE_ACTION_ERROR_CODES.INVALID_CONFIRMATION_PASSWORD
      });
    }
    return { ok: true };
  }

  async confirmPassword(
    userId: string,
    password: string,
    persistence: PasswordConfirmationPersistence = this.prisma
  ) {
    await this.enforcePasswordConfirmationGuard(userId, password);

    const user = await persistence.user.findUnique({
      where: { id: userId }
    });

    if (!user?.isActive || !user.passwordHash) {
      throw new UnauthorizedException({
        message: "当前密码不正确，请重新输入",
        code: SENSITIVE_ACTION_ERROR_CODES.INVALID_CONFIRMATION_PASSWORD
      });
    }

    const passwordMatched = await bcryptCompareAsync(password, user.passwordHash);

    if (!passwordMatched) {
      throw new BadRequestException({
        message: "当前密码不正确，请重新输入",
        code: SENSITIVE_ACTION_ERROR_CODES.INVALID_CONFIRMATION_PASSWORD
      });
    }

    return { ok: true };
  }

  async hashPassword(password: string) {
    this.assertPasswordPolicy(password);
    return bcryptHashAsync(password, 10);
  }

  private assertPasswordByteLength(password: string) {
    if (typeof password === "string" && Buffer.byteLength(password, "utf8") > 72) {
      throw new BadRequestException({
        message: "密码不能超过72个英文字符或24个汉字",
        code: SENSITIVE_ACTION_ERROR_CODES.PASSWORD_CONFIRMATION_TOO_LONG
      });
    }
  }

  private resolvePasswordConfirmationRateLimiter(): AuthRateLimitService | undefined {
    const hasRateLimitDelegates = (candidate: unknown) => {
      const repo = (
        candidate as { authRateLimit?: { upsert?: unknown; deleteMany?: unknown } } | undefined
      )?.authRateLimit;
      return typeof repo?.upsert === "function" && typeof repo?.deleteMany === "function";
    };
    if (this.rateLimits) {
      const rateLimitPrisma = (this.rateLimits as unknown as { prisma?: unknown }).prisma;
      if (rateLimitPrisma !== undefined) {
        return hasRateLimitDelegates(rateLimitPrisma) ? this.rateLimits : undefined;
      }
      return this.rateLimits;
    }
    if (hasRateLimitDelegates(this.prisma)) {
      return this.sms?.rateLimiter;
    }
    return undefined;
  }

  private async takePasswordConfirmationRateLimit(userId: string): Promise<void> {
    const limiter = this.resolvePasswordConfirmationRateLimiter();
    if (!limiter) return;
    try {
      await limiter.take([
        {
          scope: "password-confirm-user",
          value: userId,
          seconds: 900,
          max: 20
        }
      ]);
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === 429) {
        const response = error.getResponse();
        const message =
          typeof response === "string"
            ? response
            : typeof response === "object" &&
                response !== null &&
                "message" in response &&
                typeof (response as { message?: unknown }).message === "string"
              ? (response as { message: string }).message
              : error.message;
        throw new HttpException(
          {
            statusCode: 429,
            message,
            code: SENSITIVE_ACTION_ERROR_CODES.PASSWORD_CONFIRMATION_RATE_LIMITED
          },
          429
        );
      }
      throw error;
    }
  }

  private async enforcePasswordConfirmationGuard(userId: string, password: string): Promise<void> {
    this.assertPasswordByteLength(password);
    await this.takePasswordConfirmationRateLimit(userId);
  }

  private assertPasswordPolicy(password: string) {
    if (!password.trim()) throw new BadRequestException("新密码不能全为空白字符");
    if (Buffer.byteLength(password, "utf8") > 72) {
      throw new BadRequestException("密码不能超过72个英文字符或24个汉字");
    }
    if (password.length < 8) {
      throw new BadRequestException("新密码至少需要 8 个字符");
    }
    if (!/\S/u.test(password)) {
      throw new BadRequestException("新密码不能全为空白字符");
    }
  }

  private async setSecurityMarker(
    client: Prisma.TransactionClient | PrismaService,
    marker: AuthSecurityMarkerDescriptor,
    expiresAt: Date
  ): Promise<void> {
    if (typeof client.authSecurityMarker?.upsert !== "function") return;
    await client.authSecurityMarker.upsert({
      where: { key: marker.key },
      create: {
        key: marker.key,
        markerType: marker.markerType,
        userId: marker.userId,
        subjectId: marker.subjectId,
        expiresAt,
        invalidatedAt: null
      },
      update: {
        markerType: marker.markerType,
        userId: marker.userId,
        subjectId: marker.subjectId,
        expiresAt,
        invalidatedAt: null
      }
    });
  }

  private async invalidateSecurityMarker(
    client: Prisma.TransactionClient | PrismaService,
    key: string,
    now: Date
  ): Promise<void> {
    if (typeof client.authSecurityMarker?.updateMany !== "function") return;
    await client.authSecurityMarker.updateMany({
      where: { key, invalidatedAt: null },
      data: { invalidatedAt: now }
    });
  }

  private async findActiveSecurityMarkers(
    keys: string[],
    now: Date,
    client: Prisma.TransactionClient | PrismaService = this.prisma
  ): Promise<Array<{ key: string; expiresAt: Date; invalidatedAt?: Date | null }> | null> {
    const repo = client.authSecurityMarker;
    if (!repo) return null;
    if (typeof repo.findMany === "function") {
      const rows = await repo.findMany({
        where: {
          key: { in: keys },
          invalidatedAt: null,
          expiresAt: { gt: now }
        }
      });
      return rows.filter((row) => !row.invalidatedAt && row.expiresAt > now);
    }
    if (typeof repo.findUnique === "function") {
      const results = await Promise.all(keys.map((key) => repo.findUnique({ where: { key } })));
      return results.filter(
        (row): row is NonNullable<typeof row> => Boolean(row && !row.invalidatedAt && row.expiresAt > now)
      );
    }
    return null;
  }

  private async verifyTrustedDeviceOnServer(
    userId: string,
    sessionVersion: number,
    token: string | undefined,
    now: Date
  ): Promise<TrustedDevicePayload | null> {
    const parsed = verifyTrustedDeviceToken(token, { userId, sessionVersion });
    if (!parsed) return null;

    const activeKey = trustedDeviceActiveKey(userId, parsed.did);
    const revokedKey = trustedDeviceRevokedKey(userId, parsed.did);
    const revokedBeforeKey = trustedDeviceRevokedBeforeKey(userId);
    const exemptKey = trustedDeviceExemptKey(userId, parsed.did);

    const rows = await this.findActiveSecurityMarkers(
      [activeKey, revokedKey, revokedBeforeKey, exemptKey],
      now
    );
    if (!rows) {
      return null;
    }

    const byKey = new Map(rows.map((row) => [row.key, row]));
    const revokedRow = byKey.get(revokedKey);
    if (revokedRow && revokedRow.expiresAt > now) {
      return null;
    }

    const activeRow = byKey.get(activeKey);
    if (!activeRow || activeRow.expiresAt <= now) {
      return null;
    }

    const revokedBeforeRow = byKey.get(revokedBeforeKey);
    if (revokedBeforeRow && revokedBeforeRow.expiresAt > now) {
      const revokedBeforeAtMs = revokedBeforeRow.expiresAt.getTime() - TRUSTED_DEVICE_TTL_MS;
      const activeIssuedAtMs = activeRow.expiresAt.getTime() - TRUSTED_DEVICE_TTL_MS;
      if (activeIssuedAtMs <= revokedBeforeAtMs) {
        const exemptRow = byKey.get(exemptKey);
        if (
          !exemptRow ||
          exemptRow.expiresAt <= now ||
          exemptRow.expiresAt.getTime() < revokedBeforeRow.expiresAt.getTime()
        ) {
          return null;
        }
      }
    }

    return parsed;
  }

  private async consumeRecoveryEscapeToken(
    user: User,
    roleScopes: { roleKeys: RoleKey[]; globalRoleKeys: RoleKey[] },
    escapeToken: string,
    now: Date
  ): Promise<void> {
    const parsed = verifyRecoveryEscapeToken(escapeToken, {
      userId: user.id,
      sessionVersion: user.sessionVersion ?? 0
    });
    if (!parsed || !roleScopes.globalRoleKeys.includes("chairman")) {
      throw new UnauthorizedException("应急逃生凭证无效或已失效，请重新使用恢复码或短信二次验证");
    }

    const repo = this.prisma.authSecurityMarker;
    if (typeof repo?.updateMany !== "function") {
      throw new UnauthorizedException("应急逃生凭证无效或已失效，请重新使用恢复码或短信二次验证");
    }

    const consumed = await repo.updateMany({
      where: {
        key: recoveryEscapeActiveKey(user.id, parsed.nonce),
        invalidatedAt: null,
        expiresAt: { gt: now }
      },
      data: {
        invalidatedAt: now
      }
    });
    if (consumed.count !== 1) {
      throw new UnauthorizedException("应急逃生凭证无效或已失效，请重新使用恢复码或短信二次验证");
    }
  }

  private async markSessionsExplicitlyRevoked(
    tx: Prisma.TransactionClient | PrismaService,
    userId: string,
    seedSessionIds: readonly string[],
    now: Date
  ): Promise<void> {
    const allIds = new Set(seedSessionIds);
    const auditLogRepo = tx.auditLog;

    if (typeof auditLogRepo?.findMany === "function") {
      const recentRefreshes = await auditLogRepo.findMany({
        where: {
          actorUserId: userId,
          action: "auth.session.refresh",
          createdAt: { gte: new Date(now.getTime() - 35_000) }
        },
        orderBy: { createdAt: "desc" },
        take: 30
      });
      const parentByChild = new Map<string, string>();
      for (const row of recentRefreshes) {
        const meta = this.readAuditMetadata(row.metadata);
        if (typeof meta.sessionId === "string" && typeof meta.previousSessionId === "string") {
          parentByChild.set(meta.sessionId, meta.previousSessionId);
        }
      }
      for (const seedId of seedSessionIds) {
        let cursor: string | undefined = seedId;
        for (let depth = 0; depth < 10 && cursor; depth++) {
          const prev = parentByChild.get(cursor);
          if (!prev || allIds.has(prev)) break;
          allIds.add(prev);
          cursor = prev;
        }
      }
    }

    const revokedExpiresAt = new Date(now.getTime() + SESSION_REVOKED_TTL_MS);
    for (const id of allIds) {
      await this.invalidateSecurityMarker(tx, sessionRotatedKey(id), now);
      await this.setSecurityMarker(tx, sessionRevokedMarker(id, userId), revokedExpiresAt);
    }
  }

  private readAuditMetadata(metadata: unknown): Record<string, unknown> {
    return metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>)
      : {};
  }

  private async findAuditTrustedDeviceIdsForSessions(
    tx: Prisma.TransactionClient | PrismaService,
    userId: string,
    sessionIds: ReadonlySet<string>
  ): Promise<string[]> {
    const auditLogRepo = tx.auditLog;
    if (typeof auditLogRepo?.findMany !== "function" || sessionIds.size === 0) {
      return [];
    }

    const logs = await auditLogRepo.findMany({
      where: {
        actorUserId: userId,
        action: { in: ["auth.login", "auth.login.2fa_verified", "auth.session.refresh"] }
      },
      orderBy: { createdAt: "desc" },
      take: 200
    });

    const parentBySession = new Map<string, string>();
    const trustedDidBySession = new Map<string, string>();
    for (const row of logs) {
      const meta = this.readAuditMetadata(row.metadata);
      const sid = typeof meta.sessionId === "string" ? meta.sessionId : undefined;
      if (!sid) continue;
      if (typeof meta.previousSessionId === "string" && !parentBySession.has(sid)) {
        parentBySession.set(sid, meta.previousSessionId);
      }
      if (typeof meta.trustedDeviceId === "string" && !trustedDidBySession.has(sid)) {
        trustedDidBySession.set(sid, meta.trustedDeviceId);
      }
    }

    const found = new Set<string>();
    for (const targetSid of sessionIds) {
      let cursor: string | undefined = targetSid;
      const visited = new Set<string>();
      while (cursor && !visited.has(cursor)) {
        visited.add(cursor);
        const did = trustedDidBySession.get(cursor);
        if (did) {
          found.add(did);
          break;
        }
        cursor = parentBySession.get(cursor);
      }
    }
    return Array.from(found);
  }

  private async findAllAuditTrustedDeviceIds(
    tx: Prisma.TransactionClient | PrismaService,
    userId: string
  ): Promise<string[]> {
    const auditLogRepo = tx.auditLog;
    if (typeof auditLogRepo?.findMany !== "function") {
      return [];
    }

    const logs = await auditLogRepo.findMany({
      where: {
        actorUserId: userId,
        action: { in: ["auth.login", "auth.login.2fa_verified"] }
      },
      orderBy: { createdAt: "desc" },
      take: 200
    });
    const found = new Set<string>();
    for (const row of logs) {
      const meta = this.readAuditMetadata(row.metadata);
      if (typeof meta.trustedDeviceId === "string" && meta.trustedDeviceId.trim()) {
        found.add(meta.trustedDeviceId.trim());
      }
    }
    return Array.from(found);
  }

  private async verifyTrustedDeviceIdForUser(
    client: Prisma.TransactionClient | PrismaService,
    userId: string,
    trustedDeviceToken: string,
    knownSessionVersion?: number
  ): Promise<string | null> {
    let sessionVersion = knownSessionVersion;
    if (sessionVersion === undefined) {
      if (typeof client.user?.findUnique === "function") {
        const storedUser = await client.user.findUnique({
          where: { id: userId },
          select: { sessionVersion: true }
        });
        sessionVersion = storedUser?.sessionVersion ?? 0;
      } else {
        sessionVersion = 0;
      }
    }
    const parsed = verifyTrustedDeviceToken(trustedDeviceToken, { userId, sessionVersion });
    return parsed?.did ?? null;
  }

  private async revokeTrustedDeviceByCookie(trustedDeviceToken: string | undefined): Promise<void> {
    if (!trustedDeviceToken) return;
    const segments = trustedDeviceToken.split(".");
    if (segments.length !== 2 || !segments[0]) return;
    let candidateUid: string | undefined;
    try {
      const parsed = JSON.parse(Buffer.from(segments[0], "base64url").toString("utf8")) as { uid?: unknown };
      if (typeof parsed?.uid === "string" && parsed.uid.trim()) {
        candidateUid = parsed.uid.trim();
      }
    } catch {
      return;
    }
    if (!candidateUid) return;

    const user = await this.prisma.user.findUnique({
      where: { id: candidateUid },
      select: { id: true, sessionVersion: true }
    });
    if (!user) return;
    const parsed = verifyTrustedDeviceToken(trustedDeviceToken, {
      userId: user.id,
      sessionVersion: user.sessionVersion ?? 0
    });
    if (!parsed) return;
    await this.revokeTrustedDeviceIds(this.prisma, user.id, [parsed.did], new Date());
  }

  private async revokeTrustedDeviceIds(
    tx: Prisma.TransactionClient | PrismaService,
    userId: string,
    deviceIds: readonly string[],
    now: Date
  ): Promise<void> {
    const uniqueIds = Array.from(new Set(deviceIds.filter((id) => Boolean(id?.trim()))));
    if (uniqueIds.length === 0) return;
    const revokedExpiresAt = new Date(now.getTime() + TRUSTED_DEVICE_TTL_MS);
    for (const did of uniqueIds) {
      await this.invalidateSecurityMarker(tx, trustedDeviceActiveKey(userId, did), now);
      await this.invalidateSecurityMarker(tx, trustedDeviceExemptKey(userId, did), now);
      await this.setSecurityMarker(tx, trustedDeviceRevokedMarker(userId, did), revokedExpiresAt);
    }
  }

  private resolveRefreshToken(
    bodyRefreshToken?: string,
    cookieRefreshToken?: string
  ): string | undefined {
    if (isRefreshCookieOnlyMode()) {
      return cookieRefreshToken?.trim() || undefined;
    }
    return bodyRefreshToken?.trim() || cookieRefreshToken?.trim() || undefined;
  }

  private async revokeRefreshTokenFamilyOnReplay(
    tx: Prisma.TransactionClient | PrismaService,
    stored: { id: string; userId: string; familyId?: string | null },
    familyId: string,
    now: Date
  ): Promise<void> {
    const familyWhere: Prisma.RefreshTokenWhereInput = {
      userId: stored.userId,
      OR: [{ familyId }, { id: familyId }]
    };

    const familyRows = typeof tx.refreshToken?.findMany === "function"
      ? (await tx.refreshToken.findMany({
          where: familyWhere,
          select: { id: true }
        })) ?? []
      : [];

    const revokedResult = await tx.refreshToken.updateMany({
      where: {
        userId: stored.userId,
        OR: [{ familyId }, { id: familyId }],
        revokedAt: null
      },
      data: { revokedAt: now }
    });

    const sessionIds = Array.from(
      new Set([stored.id, ...familyRows.map((row) => row.id)])
    );
    await this.markSessionsExplicitlyRevoked(tx, stored.userId, sessionIds, now);

    if (typeof tx.auditLog?.create === "function") {
      const requestContext = getCurrentRequestContext();
      await this.audit.record(tx, {
        actorUserId: stored.userId,
        action: "auth.session.replay_detected",
        businessType: "user",
        businessId: stored.userId,
        metadata: {
          sessionId: stored.id,
          familyId,
          revokedCount: revokedResult?.count ?? 0,
          deviceLabel: formatUserAgentLabel(requestContext?.userAgent)
        }
      });
    }
  }

  async issueTokens(
    user: AuthenticatedUser,
    persistence: RefreshTokenPersistence = this.prisma,
    sessionId?: string,
    familyId?: string
  ): Promise<AuthTokens> {
    const resolvedSessionId = sessionId ?? user.sessionId ?? randomUUID();
    const resolvedFamilyId = familyId ?? randomUUID();
    const accessToken = this.tokens.signAccessToken({
      ...user,
      sessionId: resolvedSessionId
    });
    const refreshToken = this.tokens.signRefreshToken(user);
    const expiresAt = new Date(Date.now() + this.tokens.refreshTokenTtlSeconds() * 1000);

    await persistence.refreshToken.create({
      data: {
        id: resolvedSessionId,
        familyId: resolvedFamilyId,
        userId: user.id,
        tokenHash: this.tokens.hashToken(refreshToken),
        expiresAt
      }
    });

    return {
      accessToken,
      refreshToken,
      expiresIn: this.tokens.accessTokenTtlSeconds()
    };
  }
}
