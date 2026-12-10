import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  GLOBAL_BUSINESS_ROLE_KEYS,
  GLOBAL_PROJECT_VISIBILITY_ROLE_KEYS,
  resolveEffectiveRoleKeys,
  type RoleKey
} from "@jiangkong/shared-domain";
import { PrismaService } from "../database/prisma.service";
import { loadPositionsByIdsCached } from "./position-catalog-cache";
import { getRequestAuthContext } from "./request-auth-context";

export interface EffectiveProjectRoleScopes {
  globalRoleKeys: RoleKey[];
  projectRoleKeys: RoleKey[];
}

export class ProjectVisibilityBudgetExceededError extends Error {
  constructor() {
    super("project visibility budget exceeded");
    this.name = "ProjectVisibilityBudgetExceededError";
  }
}

@Injectable()
export class ProjectVisibilityService {
  constructor(private readonly prisma: PrismaService) {}

  async visibleProjectIds(userId: string): Promise<string[]> {
    return this.visibleProjectIdsWithClient(this.prisma, userId);
  }

  async visibleProjectIdsInTransaction(
    tx: Prisma.TransactionClient,
    userId: string
  ): Promise<string[]> {
    return this.visibleProjectIdsWithClient(tx, userId);
  }

  async businessProjectIdsInTransaction(tx: Prisma.TransactionClient, userId: string): Promise<string[]> {
    return this.visibleProjectIdsWithClient(tx, userId, GLOBAL_BUSINESS_ROLE_KEYS);
  }

  async visibleProjectIdsWithinBudgetInTransaction(
    tx: Prisma.TransactionClient,
    userId: string,
    maxProjectCount: number
  ): Promise<string[]> {
    const globalPositions = await tx.userPosition.findMany({ where: { userId, projectId: null } });
    const positionIds = Array.from(new Set(
      globalPositions.map((position) => position.positionId)
    ));
    const positions = positionIds.length
      ? await loadPositionsByIdsCached(tx, positionIds)
      : [];
    const positionKeyById = new Map(
      positions.map((position) => [position.id, position.key as RoleKey])
    );
    const globalRoleKeys = globalPositions
      .map((position) => positionKeyById.get(position.positionId))
      .filter((role): role is RoleKey => Boolean(role));
    if (globalRoleKeys.some((role) => GLOBAL_PROJECT_VISIBILITY_ROLE_KEYS.includes(role))) {
      return this.activeProjectIdsWithClient(tx, maxProjectCount);
    }
    const activeProjects = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT visible."projectId" AS id FROM (
        (SELECT DISTINCT relation."projectId" FROM "UserPosition" relation
          JOIN "Project" project ON project.id = relation."projectId" AND project."isActive" = TRUE
          WHERE relation."userId" = ${userId}
          ORDER BY relation."projectId" LIMIT ${maxProjectCount + 1})
        UNION
        (SELECT DISTINCT relation."projectId" FROM "ProjectMember" relation
          JOIN "Project" project ON project.id = relation."projectId" AND project."isActive" = TRUE
          WHERE relation."userId" = ${userId}
          ORDER BY relation."projectId" LIMIT ${maxProjectCount + 1})
        UNION
        (SELECT DISTINCT relation."projectId" FROM "ProjectRosterMember" relation
          JOIN "Project" project ON project.id = relation."projectId" AND project."isActive" = TRUE
          WHERE relation."userId" = ${userId}
          ORDER BY relation."projectId" LIMIT ${maxProjectCount + 1})
      ) visible ORDER BY visible."projectId" LIMIT ${maxProjectCount + 1}
    `);
    if (activeProjects.length > maxProjectCount) {
      throw new ProjectVisibilityBudgetExceededError();
    }
    return activeProjects.map((project) => project.id);
  }

  async visibleRequestedProjectIdsInTransaction(
    tx: Prisma.TransactionClient,
    userId: string,
    rawProjectIds: string[]
  ): Promise<string[]> {
    const projectIds = Array.from(new Set(rawProjectIds.filter(Boolean)));
    if (!projectIds.length) return [];
    const [globalPositions, projectPositions, projectMembers, rosterMembers, activeProjects] =
      await Promise.all([
        tx.userPosition.findMany({ where: { userId, projectId: null } }),
        tx.userPosition.findMany({ where: { userId, projectId: { in: projectIds } } }),
        tx.projectMember.findMany({ where: { userId, projectId: { in: projectIds } } }),
        tx.projectRosterMember.groupBy({ by: ["projectId"], where: { userId, projectId: { in: projectIds } } }),
        tx.project.findMany({
          where: { id: { in: projectIds }, isActive: true },
          select: { id: true }
        })
      ]);
    const positionIds = Array.from(new Set(
      [...globalPositions, ...projectPositions].map((position) => position.positionId)
    ));
    const positions = positionIds.length
      ? await loadPositionsByIdsCached(tx, positionIds)
      : [];
    const positionKeyById = new Map(
      positions.map((position) => [position.id, position.key as RoleKey])
    );
    const globalRoleKeys = globalPositions
      .map((position) => positionKeyById.get(position.positionId))
      .filter((role): role is RoleKey => Boolean(role));
    const activeProjectIds = new Set(activeProjects.map((project) => project.id));
    if (globalRoleKeys.some((role) => GLOBAL_PROJECT_VISIBILITY_ROLE_KEYS.includes(role))) {
      return projectIds.filter((projectId) => activeProjectIds.has(projectId));
    }
    const scopedProjectIds = new Set<string>([
      ...projectPositions
        .map((position) => position.projectId)
        .filter((projectId): projectId is string => typeof projectId === "string"),
      ...projectMembers.map((member) => member.projectId),
      ...rosterMembers.map((member) => member.projectId)
    ]);
    return projectIds.filter((projectId) =>
      activeProjectIds.has(projectId) && scopedProjectIds.has(projectId)
    );
  }

  private async visibleProjectIdsWithClient(
    client: PrismaService | Prisma.TransactionClient,
    userId: string,
    globalVisibilityRoles: readonly RoleKey[] = GLOBAL_PROJECT_VISIBILITY_ROLE_KEYS
  ): Promise<string[]> {
    const requestCtx = getRequestAuthContext(client, this.prisma);
    const cacheKey = `${userId}\u0000${globalVisibilityRoles.join(",")}`;
    if (requestCtx) {
      return requestCtx.memoize(requestCtx.visibleProjectIds, cacheKey, () =>
        this.computeVisibleProjectIds(client, userId, globalVisibilityRoles, requestCtx)
      );
    }
    return this.computeVisibleProjectIds(client, userId, globalVisibilityRoles, undefined);
  }

  private async computeVisibleProjectIds(
    client: PrismaService | Prisma.TransactionClient,
    userId: string,
    globalVisibilityRoles: readonly RoleKey[],
    requestCtx: ReturnType<typeof getRequestAuthContext>
  ): Promise<string[]> {
    const globalPositions = requestCtx
      ? await requestCtx.memoize(requestCtx.globalUserPositions, userId, () =>
          client.userPosition.findMany({ where: { userId, projectId: null } })
        )
      : await client.userPosition.findMany({ where: { userId, projectId: null } });
    const globalPositionIds = Array.from(
      new Set(globalPositions.map((position) => position.positionId))
    );
    const globalPositionsMeta = globalPositionIds.length
      ? await loadPositionsByIdsCached(client, globalPositionIds)
      : [];
    const globalPositionKeyById = new Map(
      globalPositionsMeta.map((position) => [position.id, position.key as RoleKey])
    );
    const globalRoleKeys = globalPositions
      .map((position) => globalPositionKeyById.get(position.positionId))
      .filter((role): role is RoleKey => Boolean(role));

    if (globalRoleKeys.some((role) => globalVisibilityRoles.includes(role))) {
      return this.activeProjectIdsWithClient(client);
    }

    const [projectPositions, projectMembers, rosterMembers, activeProjectIds] =
      await Promise.all([
        requestCtx
          ? requestCtx.memoize(requestCtx.allProjectUserPositions, userId, () =>
              client.userPosition.findMany({ where: { userId, projectId: { not: null } } })
            )
          : client.userPosition.findMany({ where: { userId, projectId: { not: null } } }),
        requestCtx
          ? requestCtx.memoize(requestCtx.allProjectMembers, userId, () =>
              client.projectMember.findMany({ where: { userId } })
            )
          : client.projectMember.findMany({ where: { userId } }),
        client.projectRosterMember.groupBy({ by: ["projectId"], where: { userId } }),
        this.activeProjectIdsWithClient(client)
      ]);

    const scopedProjectIds = new Set<string>([
      ...projectPositions
        .map((position) => position.projectId)
        .filter((projectId): projectId is string => typeof projectId === "string"),
      ...projectMembers.map((member) => member.projectId),
      ...rosterMembers.map((member) => member.projectId)
    ]);

    return activeProjectIds.filter((projectId) => scopedProjectIds.has(projectId));
  }

  private async activeProjectIdsWithClient(
    client: PrismaService | Prisma.TransactionClient,
    maxProjectCount?: number
  ): Promise<string[]> {
    const projectIds: string[] = [];
    const pageSize = maxProjectCount === undefined
      ? 1_000
      : Math.min(1_000, maxProjectCount + 1);
    let cursorId: string | undefined;
    for (;;) {
      const page = await client.project.findMany({
        where: { isActive: true },
        select: { id: true },
        orderBy: { id: "asc" },
        take: pageSize,
        ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {})
      });
      projectIds.push(...page.map((project) => project.id));
      if (maxProjectCount !== undefined && projectIds.length > maxProjectCount) {
        throw new ProjectVisibilityBudgetExceededError();
      }
      if (page.length < pageSize) return projectIds;
      cursorId = page.at(-1)!.id;
    }
  }

  async effectiveRoleKeys(userId: string, projectId: string): Promise<RoleKey[]> {
    const roleKeysByProject = await this.effectiveRoleKeysByProject(userId, [projectId]);
    return roleKeysByProject.get(projectId) ?? [];
  }

  async effectiveRoleScopes(userId: string, projectId: string): Promise<EffectiveProjectRoleScopes> {
    return this.effectiveRoleScopesWithClient(this.prisma, userId, projectId);
  }

  async effectiveRoleScopesInTransaction(
    tx: Prisma.TransactionClient,
    userId: string,
    projectId: string
  ): Promise<EffectiveProjectRoleScopes> {
    return this.effectiveRoleScopesWithClient(tx, userId, projectId);
  }

  private async effectiveRoleScopesWithClient(
    client: PrismaService | Prisma.TransactionClient,
    userId: string,
    projectId: string
  ): Promise<EffectiveProjectRoleScopes> {
    const requestCtx = getRequestAuthContext(client, this.prisma);
    const [globalPositions, projectPositions, projectMembers] = await Promise.all([
      requestCtx
        ? requestCtx.memoize(requestCtx.globalUserPositions, userId, () =>
            client.userPosition.findMany({ where: { userId, projectId: null } })
          )
        : client.userPosition.findMany({ where: { userId, projectId: null } }),
      requestCtx
        ? requestCtx.memoize(requestCtx.projectUserPositions, `${userId}\u0000${projectId}`, () =>
            client.userPosition.findMany({ where: { userId, projectId } })
          )
        : client.userPosition.findMany({ where: { userId, projectId } }),
      requestCtx
        ? requestCtx.memoize(requestCtx.projectMembers, `${userId}\u0000${projectId}`, () =>
            client.projectMember.findMany({ where: { userId, projectId } })
          )
        : client.projectMember.findMany({ where: { userId, projectId } })
    ]);
    const positionIds = Array.from(
      new Set([...globalPositions, ...projectPositions].map((position) => position.positionId))
    );
    const positions = positionIds.length
      ? await loadPositionsByIdsCached(client, positionIds)
      : [];
    const positionKeyById = new Map(positions.map((position) => [position.id, position.key as RoleKey]));
    return {
      globalRoleKeys: globalPositions
        .map((position) => positionKeyById.get(position.positionId))
        .filter((roleKey): roleKey is RoleKey => Boolean(roleKey)),
      projectRoleKeys: [
        ...projectPositions
          .map((position) => positionKeyById.get(position.positionId))
          .filter((roleKey): roleKey is RoleKey => Boolean(roleKey)),
        ...projectMembers.map((member) => member.positionKey as RoleKey)
      ]
    };
  }

  async effectiveRoleKeysByProject(
    userId: string,
    rawProjectIds: string[]
  ): Promise<Map<string, RoleKey[]>> {
    return this.effectiveRoleKeysByProjectWithClient(
      this.prisma,
      userId,
      rawProjectIds
    );
  }

  async effectiveRoleKeysByProjectInTransaction(
    tx: Prisma.TransactionClient,
    userId: string,
    rawProjectIds: string[]
  ): Promise<Map<string, RoleKey[]>> {
    return this.effectiveRoleKeysByProjectWithClient(tx, userId, rawProjectIds);
  }

  private async effectiveRoleKeysByProjectWithClient(
    client: PrismaService | Prisma.TransactionClient,
    userId: string,
    rawProjectIds: string[]
  ): Promise<Map<string, RoleKey[]>> {
    const projectIds = Array.from(new Set(rawProjectIds.filter(Boolean)));
    if (!projectIds.length) return new Map();
    const requestCtx = getRequestAuthContext(client, this.prisma);
    const singleProjectId = projectIds.length === 1 ? projectIds[0]! : undefined;
    const [globalPositions, projectPositions, projectMembers] = await Promise.all([
      requestCtx
        ? requestCtx.memoize(requestCtx.globalUserPositions, userId, () =>
            client.userPosition.findMany({ where: { userId, projectId: null } })
          )
        : client.userPosition.findMany({ where: { userId, projectId: null } }),
      requestCtx && singleProjectId
        ? requestCtx.memoize(requestCtx.projectUserPositions, `${userId}\u0000${singleProjectId}`, () =>
            client.userPosition.findMany({ where: { userId, projectId: singleProjectId } })
          )
        : client.userPosition.findMany({
            where: { userId, projectId: { in: projectIds } }
          }),
      requestCtx && singleProjectId
        ? requestCtx.memoize(requestCtx.projectMembers, `${userId}\u0000${singleProjectId}`, () =>
            client.projectMember.findMany({ where: { userId, projectId: singleProjectId } })
          )
        : client.projectMember.findMany({
            where: { userId, projectId: { in: projectIds } }
          })
    ]);
    const positionIds = Array.from(
      new Set([...globalPositions, ...projectPositions].map((position) => position.positionId))
    );
    const positions = positionIds.length
      ? await loadPositionsByIdsCached(client, positionIds)
      : [];
    const positionKeyById = new Map(positions.map((position) => [position.id, position.key as RoleKey]));
    const globalRoleKeys = globalPositions
      .map((position) => positionKeyById.get(position.positionId))
      .filter((role): role is RoleKey => Boolean(role));
    const projectPositionsByProject = new Map<string, RoleKey[]>();
    for (const position of projectPositions) {
      if (!position.projectId) continue;
      const roleKey = positionKeyById.get(position.positionId);
      if (!roleKey) continue;
      const list = projectPositionsByProject.get(position.projectId);
      if (list) list.push(roleKey);
      else projectPositionsByProject.set(position.projectId, [roleKey]);
    }
    const projectMembersByProject = new Map<string, RoleKey[]>();
    for (const member of projectMembers) {
      const list = projectMembersByProject.get(member.projectId);
      if (list) list.push(member.positionKey as RoleKey);
      else projectMembersByProject.set(member.projectId, [member.positionKey as RoleKey]);
    }
    return new Map(projectIds.map((projectId) => {
      const projectRoleKeys = [
        ...(projectPositionsByProject.get(projectId) ?? []),
        ...(projectMembersByProject.get(projectId) ?? [])
      ];
      return [projectId, resolveEffectiveRoleKeys(globalRoleKeys, projectRoleKeys)];
    }));
  }
}
