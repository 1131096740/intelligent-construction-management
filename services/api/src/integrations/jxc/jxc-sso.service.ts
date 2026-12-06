import {
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException
} from "@nestjs/common";
import {
  canAccessJxcIntegration,
  GLOBAL_USER_POSITION_ROLE_KEYS,
  ROLE_KEYS,
  type RoleKey
} from "@jiangkong/shared-domain";
import { AuditService } from "../../audit/audit.service";
import type { AuthenticatedUser } from "../../auth/auth.types";
import { PrismaService } from "../../database/prisma.service";
import {
  buildJxcSsoLaunchUrl,
  buildJxcSsoTicketPayload,
  JXC_SSO_AUDIENCE,
  JXC_SSO_TICKET_TTL_SECONDS,
  normalizeJxcBaseUrl,
  resolveJxcSsoSecret,
  signJxcSsoTicket,
  type JxcSsoLaunchResult
} from "./jxc-sso-ticket";

const ROLE_KEY_SET = new Set<string>(ROLE_KEYS);
const GLOBAL_ROLE_KEY_SET = new Set<string>(GLOBAL_USER_POSITION_ROLE_KEYS);

function isRoleKey(value: string): value is RoleKey {
  return ROLE_KEY_SET.has(value);
}

@Injectable()
export class JxcSsoService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService = new AuditService()
  ) {}

  async issueTicket(
    actor: AuthenticatedUser,
    nowMs = Date.now()
  ): Promise<JxcSsoLaunchResult> {
    const user = await this.prisma.user.findUnique({
      where: { id: actor.id },
      select: { id: true, name: true, isActive: true }
    });

    if (!user?.isActive) {
      throw new UnauthorizedException("当前账号已停用或不存在，无法访问建材进销存");
    }

    const { roleKeys, globalRoleKeys } = await this.loadEffectiveRoleScopes(user.id);
    if (!canAccessJxcIntegration(roleKeys)) {
      throw new ForbiddenException("当前账号岗位未获授权访问建材进销存");
    }

    const secret = resolveJxcSsoSecret(process.env.JXC_SSO_SECRET);
    if (!secret) {
      throw new ServiceUnavailableException("建材进销存免登服务尚未配置或密钥无效");
    }

    const baseUrl = normalizeJxcBaseUrl(process.env.JXC_BASE_URL);
    if (!baseUrl) {
      throw new ServiceUnavailableException("建材进销存访问地址未配置或格式无效");
    }

    const payload = buildJxcSsoTicketPayload({
      sub: user.id,
      name: user.name,
      roleKeys,
      globalRoleKeys,
      nowMs
    });
    const ticket = signJxcSsoTicket(payload, secret);
    const launchUrl = buildJxcSsoLaunchUrl(baseUrl, ticket);

    await this.audit.record(this.prisma, {
      actorUserId: user.id,
      action: "integration.jxc.sso_ticket",
      businessType: "jxc_integration",
      businessId: payload.jti,
      metadata: {
        jti: payload.jti,
        target: JXC_SSO_AUDIENCE,
        roleKeys: payload.roleKeys,
        globalRoleKeys: payload.globalRoleKeys,
        expiresAt: new Date(payload.exp * 1000).toISOString()
      }
    });

    return {
      launchUrl,
      expiresInSeconds: JXC_SSO_TICKET_TTL_SECONDS
    };
  }

  private async loadEffectiveRoleScopes(userId: string): Promise<{
    roleKeys: RoleKey[];
    globalRoleKeys: RoleKey[];
  }> {
    const [userPositions, projectMembers] = await Promise.all([
      this.prisma.userPosition.findMany({ where: { userId } }),
      this.prisma.projectMember.findMany({ where: { userId } })
    ]);

    const positionIds = Array.from(
      new Set(userPositions.map((assignment) => assignment.positionId))
    );
    const positions = positionIds.length
      ? await this.prisma.position.findMany({ where: { id: { in: positionIds } } })
      : [];
    const positionKeyById = new Map(positions.map((position) => [position.id, position.key]));

    const globalRoleKeys = Array.from(
      new Set<RoleKey>(
        userPositions
          .filter((assignment) => assignment.projectId === null)
          .map((assignment) => positionKeyById.get(assignment.positionId))
          .filter(
            (key): key is RoleKey =>
              typeof key === "string" && isRoleKey(key) && GLOBAL_ROLE_KEY_SET.has(key)
          )
      )
    );

    const projectRoleKeys = Array.from(
      new Set<RoleKey>([
        ...userPositions
          .filter((assignment) => assignment.projectId !== null)
          .map((assignment) => positionKeyById.get(assignment.positionId))
          .filter(
            (key): key is RoleKey =>
              typeof key === "string" && isRoleKey(key) && key !== "super_admin"
          ),
        ...projectMembers
          .map((member) => member.positionKey)
          .filter(
            (key): key is RoleKey =>
              typeof key === "string" && isRoleKey(key) && key !== "super_admin"
          )
      ])
    );

    const roleKeys = Array.from(new Set<RoleKey>([...globalRoleKeys, ...projectRoleKeys]));
    return { roleKeys, globalRoleKeys };
  }
}
