import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { PrismaService } from "../../database/prisma.service";
import type { AuthenticatedRequest } from "../auth.types";
import {
  REFRESH_ROTATION_GRACE_MS,
  sessionRevokedKey,
  sessionRotatedKey,
  USER_REVOKE_OTHERS_TTL_MS,
  userRevokeOthersKey
} from "../auth-session-markers";
import { IS_PUBLIC_KEY } from "../decorators/public.decorator";
import { JwtTokenService } from "../jwt-token.service";
import { getRequestAuthContext } from "../request-auth-context";

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: JwtTokenService,
    private readonly prisma: PrismaService
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass()
    ]);

    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = this.extractToken(request);
    const payload = this.tokens.verifyAccessToken(token);
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        name: true,
        phone: true,
        isActive: true,
        sessionVersion: true,
        mustChangePassword: true,
        temporaryPasswordExpiresAt: true
      }
    });

    const now = new Date();
    if (!user?.isActive || (user.sessionVersion ?? 0) !== (payload.ver ?? 0) ||
      (user.temporaryPasswordExpiresAt && user.temporaryPasswordExpiresAt <= now)) {
      throw new UnauthorizedException("登录凭证无效，请重新登录");
    }

    if (payload.sid && typeof this.prisma.refreshToken?.findUnique === "function") {
      const session = await this.prisma.refreshToken.findUnique({
        where: { id: payload.sid },
        select: {
          id: true,
          userId: true,
          expiresAt: true,
          revokedAt: true
        }
      });
      if (!session || session.userId !== user.id || session.expiresAt <= now) {
        throw new UnauthorizedException("登录会话已失效，请重新登录");
      }
      if (session.revokedAt) {
        const withinGrace = await this.isWithinRotationGrace(user.id, session.id, session.revokedAt, now);
        if (!withinGrace) {
          throw new UnauthorizedException("登录会话已失效，请重新登录");
        }
      }
    }

    if (user.mustChangePassword && !this.isPasswordChangeRequest(request)) {
      throw new ForbiddenException("请先修改初始密码后再继续操作");
    }

    request.user = {
      id: user.id,
      name: user.name,
      phone: user.phone,
      sessionVersion: user.sessionVersion,
      ...(payload.sid ? { sessionId: payload.sid } : {})
    };

    const requestCtx = getRequestAuthContext(this.prisma, this.prisma);
    if (requestCtx) {
      requestCtx.verifiedUser = {
        id: user.id,
        name: user.name,
        phone: user.phone ?? null,
        isActive: user.isActive,
        sessionVersion: user.sessionVersion ?? 0,
        mustChangePassword: Boolean(user.mustChangePassword),
        temporaryPasswordExpiresAt: user.temporaryPasswordExpiresAt ?? null
      };
    }

    return true;
  }

  private async isWithinRotationGrace(
    userId: string,
    sessionId: string,
    revokedAt: Date,
    now: Date
  ): Promise<boolean> {
    const elapsedMs = now.getTime() - revokedAt.getTime();
    if (elapsedMs < -2000 || elapsedMs > REFRESH_ROTATION_GRACE_MS) {
      return false;
    }

    const repo = this.prisma.authRateLimit;
    if (!repo) {
      return false;
    }

    const rotatedKey = sessionRotatedKey(sessionId);
    const revokedKey = sessionRevokedKey(sessionId);
    const revokeOthersKey = userRevokeOthersKey(userId);
    const keys = [rotatedKey, revokedKey, revokeOthersKey];

    let rows: Array<{ key: string; expiresAt: Date }> = [];
    if (typeof repo.findMany === "function") {
      rows = await repo.findMany({ where: { key: { in: keys } } });
    } else if (typeof repo.findUnique === "function") {
      const results = await Promise.all(keys.map((key) => repo.findUnique({ where: { key } })));
      rows = results.filter((row): row is NonNullable<typeof row> => Boolean(row));
    } else {
      return false;
    }

    const byKey = new Map(rows.map((row) => [row.key, row]));
    const revokedRow = byKey.get(revokedKey);
    if (revokedRow && revokedRow.expiresAt > now) {
      return false;
    }

    const revokeOthersRow = byKey.get(revokeOthersKey);
    if (revokeOthersRow && revokeOthersRow.expiresAt > now) {
      const revokedOthersAtMs = revokeOthersRow.expiresAt.getTime() - USER_REVOKE_OTHERS_TTL_MS;
      if (revokedAt.getTime() <= revokedOthersAtMs) {
        return false;
      }
    }

    const rotatedRow = byKey.get(rotatedKey);
    return Boolean(rotatedRow && rotatedRow.expiresAt > now);
  }

  private extractToken(request: AuthenticatedRequest) {
    const header = request.headers?.authorization;
    const authorization = Array.isArray(header) ? header[0] : header;

    if (!authorization?.startsWith("Bearer ")) {
      throw new UnauthorizedException("未提供登录凭证，请重新登录");
    }

    return authorization.slice("Bearer ".length);
  }

  private isPasswordChangeRequest(request: AuthenticatedRequest) {
    const httpRequest = request as AuthenticatedRequest & {
      path?: string;
      route?: { path?: string };
      url?: string;
    };
    const path = httpRequest.route?.path ?? httpRequest.path ?? httpRequest.url ?? "";
    return path.includes("/auth/change-password") || path.includes("auth/change-password");
  }
}
