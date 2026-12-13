import { lockMasterDataRow } from "../master-data/master-data-lifecycle";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { type RoleKey } from "@jiangkong/shared-domain";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import type { AssignProjectAffiliateDto } from "./dto/assign-project-affiliate.dto";
import {
  isUniqueConstraintError,
  type ProjectDependencies,
  requiredTrimmed,
  unique
} from "./project-common";
import { autoActivateProjectOperatingLedgerIfReadyInTransaction } from "./project-operating-activation";

const ROLE_LABELS: Record<RoleKey, string> = {
  chairman: "董事长",
  general_manager: "总经理",
  deputy_general_manager: "副总经理",
  project_manager: "项目经理",
  contract_director: "合同部主管",
  contract_staff: "合同员",
  budget_director: "预算部主管",
  budget_staff: "预算员",
  finance_director: "财务主管",
  finance_staff: "出纳",
  finance_accountant: "会计",
  material_director: "物资主管",
  material_staff: "物资员",
  engineering_department_member: "公司工程技术部成员",
  engineering_department_director: "公司工程技术部部长",
  engineering_director: "项目总工",
  engineering_foreman: "工长",
  engineering_tech: "工程技术部",
  comprehensive_director: "综合部主管",
  comprehensive_staff: "综合部综合员",
  employee: "员工",
  super_admin: "系统管理员"
};

export async function getAffiliateMappingReport(deps: Pick<ProjectDependencies, "prisma">) {
  const [projects, assignments] = await Promise.all([
    deps.prisma.project.findMany({
      where: { isActive: true },
      select: { id: true, code: true, name: true },
      orderBy: [{ code: "asc" }, { name: "asc" }]
    }),
    deps.prisma.projectAffiliateAssignment.findMany({
      where: { endedAt: null },
      select: {
        id: true,
        projectId: true,
        businessPartyVersionId: true,
        affiliateNameSnapshot: true,
        affiliateCreditCodeSnapshot: true,
        effectiveFrom: true
      },
      orderBy: [{ projectId: "asc" }, { effectiveFrom: "desc" }, { id: "asc" }]
    })
  ]);
  const assignmentsByProject = new Map<string, typeof assignments>();
  for (const assignment of assignments) {
    const rows = assignmentsByProject.get(assignment.projectId) ?? [];
    rows.push(assignment);
    assignmentsByProject.set(assignment.projectId, rows);
  }

  const rows = projects.map((project) => {
    const current = assignmentsByProject.get(project.id) ?? [];
    const ready = current.length === 1 ? current[0] : null;
    return {
      projectId: project.id,
      projectCode: project.code,
      projectName: project.name,
      status: current.length === 0 ? "missing" : current.length === 1 ? "ready" : "conflict",
      affiliateName: ready?.affiliateNameSnapshot ?? null,
      affiliateCreditCode: ready?.affiliateCreditCodeSnapshot ?? null,
      businessPartyVersionId: ready?.businessPartyVersionId ?? null,
      effectiveFrom: ready?.effectiveFrom.toISOString() ?? null,
      currentAssignmentIds: current.map((assignment) => assignment.id)
    };
  });

  return {
    generatedAt: new Date().toISOString(),
    rows,
    summary: {
      ready: rows.filter((row) => row.status === "ready").length,
      missing: rows.filter((row) => row.status === "missing").length,
      conflict: rows.filter((row) => row.status === "conflict").length
    }
  };
}

export async function assignAffiliate(
  deps: Pick<ProjectDependencies, "audit" | "masterDataAccess" | "prisma">,
  projectId: string,
  actorUserId: string,
  input: AssignProjectAffiliateDto
) {
  const businessPartyVersionId = requiredTrimmed(
    input.businessPartyVersionId,
    "施工企业版本不能为空"
  );
  const changeReason = requiredTrimmed(
    input.changeReason,
    "施工企业配置或变更原因不能为空"
  );
  const effectiveFrom = new Date(input.effectiveFrom);
  if (Number.isNaN(effectiveFrom.getTime())) {
    throw new BadRequestException("施工企业生效时间格式不正确");
  }
  if (effectiveFrom.getTime() > Date.now()) {
    throw new BadRequestException("施工企业生效时间不能晚于当前时间");
  }

  try {
    return await deps.prisma.$transaction(async (tx) => {
      await deps.masterDataAccess.assertCanMaintain(actorUserId, tx);
      const [project] = await tx.$queryRaw<Array<{
        id: string;
        isActive: boolean;
        constructionEnterpriseLockedAt: Date | null;
        operatingLedgerEffectiveDate: Date | null;
      }>>(Prisma.sql`
          SELECT "id", "isActive", "constructionEnterpriseLockedAt", "operatingLedgerEffectiveDate"
          FROM "Project"
          WHERE "id" = ${projectId}
          FOR UPDATE
        `);
      if (!project?.isActive) {
        throw new NotFoundException("项目不存在或已停用，不能配置施工企业");
      }

      const currentAssignments = await tx.$queryRaw<
        Array<{
          id: string;
          businessPartyId: string;
          businessPartyVersionId: string;
          effectiveFrom?: Date;
        }>
      >(Prisma.sql`
          SELECT "id", "businessPartyId", "businessPartyVersionId", "effectiveFrom"
          FROM "ProjectAffiliateAssignment"
          WHERE "projectId" = ${projectId} AND "endedAt" IS NULL
          ORDER BY "effectiveFrom" DESC, "id" ASC
          FOR UPDATE
        `);
      if (currentAssignments.length > 1) {
        throw new BadRequestException(
          "项目存在多个当前施工企业，不能直接覆盖；请先按人工清单消除冲突"
        );
      }
      const currentAssignment = currentAssignments[0];
      if (project.constructionEnterpriseLockedAt) {
        throw new BadRequestException(
          "项目已有正式经营事实，施工企业已经锁定，不能普通设置或更换"
        );
      }
      if (currentAssignment) {
        throw new BadRequestException("项目已绑定唯一施工企业，不能更换或重新绑定");
      }
      if (
        project.operatingLedgerEffectiveDate &&
        effectiveFrom.toISOString().slice(0, 10) >
          project.operatingLedgerEffectiveDate.toISOString().slice(0, 10)
      ) {
        throw new BadRequestException("施工企业生效日不得晚于经营账生效日");
      }

      const version = await tx.businessPartyVersion.findUnique({
        where: { id: businessPartyVersionId },
        select: { id: true, businessPartyId: true, snapshot: true }
      });
      if (!version) {
        throw new NotFoundException("所选施工企业版本不存在");
      }
      await lockMasterDataRow(tx, "BusinessParty", version.businessPartyId);
      const party = await tx.businessParty.findUnique({
        where: { id: version.businessPartyId },
        select: { id: true, status: true }
      });
      if (!party || party.status !== "active") {
        throw new BadRequestException("所选施工企业已停用，不能建立新的项目映射");
      }
      const snapshot = version.snapshot as {
        name?: unknown;
        unifiedSocialCreditCode?: unknown;
      };
      const affiliateNameSnapshot = requiredTrimmed(
        snapshot.name,
        "所选施工企业版本缺少企业名称，不能建立项目映射"
      );
      const affiliateCreditCodeSnapshot =
        typeof snapshot.unifiedSocialCreditCode === "string"
          ? snapshot.unifiedSocialCreditCode.trim() || null
          : null;

      const assignment = await tx.projectAffiliateAssignment.create({
        data: {
          projectId,
          businessPartyId: version.businessPartyId,
          businessPartyVersionId: version.id,
          affiliateNameSnapshot,
          affiliateCreditCodeSnapshot,
          effectiveFrom,
          changeReason,
          assignedByUserId: actorUserId
        }
      });
      await deps.audit.record(tx, {
        actorUserId,
        action: "project.affiliate_assignment.create",
        businessType: "project_affiliate_assignment",
        businessId: assignment.id,
        metadata: {
          projectId,
          previousAssignmentId: null,
          previousBusinessPartyVersionId: null,
          businessPartyId: version.businessPartyId,
          businessPartyVersionId: version.id,
          affiliateNameSnapshot,
          effectiveFrom: effectiveFrom.toISOString(),
          changeReason
        }
      });
      await autoActivateProjectOperatingLedgerIfReadyInTransaction(tx, {
        projectId,
        actorUserId,
        audit: deps.audit,
        triggerSource: "affiliate_assignment"
      });
      return assignment;
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new BadRequestException(
        "项目当前施工企业已被其他操作更新，请刷新项目经营档案后重试"
      );
    }
    throw error;
  }
}

const EXECUTIVE_PROTECTED_ROLES = new Set<RoleKey>([
  "chairman",
  "general_manager",
  "deputy_general_manager"
]);

const EXECUTIVE_PHONE_VIEWER_ROLES = new Set<RoleKey>([
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "comprehensive_director",
  "super_admin"
]);

function maskRosterPhone(phone: string | null | undefined): string {
  const trimmed = typeof phone === "string" ? phone.trim() : "";
  if (!trimmed) return "";
  if (trimmed.length >= 7) {
    return `${trimmed.slice(0, 3)}****${trimmed.slice(-4)}`;
  }
  if (trimmed.length >= 3) {
    return `${trimmed.slice(0, 1)}***${trimmed.slice(-1)}`;
  }
  return "***";
}

export async function listRoster(deps: Pick<ProjectDependencies, "prisma">, userId: string) {
  const visibility = new ProjectVisibilityService(deps.prisma);
  const visibleProjectIds = await visibility.visibleProjectIds(userId);
  if (!visibleProjectIds.length) return [];
  const projects = await deps.prisma.project.findMany({
    where: { isActive: true, id: { in: visibleProjectIds } },
    select: { id: true, code: true, name: true },
    orderBy: [{ code: "asc" }, { name: "asc" }]
  });
  const projectIds = projects.map((project) => project.id);
  if (!projectIds.length) return [];

  const [actorRolesByProject, memberRows, rosterRows, legacyRows] = await Promise.all([
    visibility.effectiveRoleKeysByProject(userId, projectIds),
    deps.prisma.projectMember.findMany({ where: { projectId: { in: projectIds } } }),
    deps.prisma.projectRosterMember.findMany({ where: { projectId: { in: projectIds } } }),
    deps.prisma.userPosition.findMany({ where: { projectId: { in: projectIds } } })
  ]);
  const rosterKeys = new Set([
    ...rosterRows.map((member) => `${member.projectId}:${member.userId}`),
    ...memberRows.map((member) => `${member.projectId}:${member.userId}`),
    ...legacyRows.map((member) => `${member.projectId}:${member.userId}`)
  ]);
  const userIds = unique([...rosterRows, ...memberRows, ...legacyRows].map((member) => member.userId));
  const users = userIds.length
    ? await deps.prisma.user.findMany({
        where: { id: { in: userIds }, isActive: true },
        select: { id: true, name: true, phone: true }
      })
    : [];
  const userById = new Map(users.map((user) => [user.id, user]));
  const projectById = new Map(projects.map((project) => [project.id, project]));
  const rolesByProjectUser = new Map<string, Set<RoleKey>>();
  const addRole = (projectId: string, rowUserId: string, roleKey: RoleKey | undefined) => {
    if (!roleKey) return;
    const key = `${projectId}:${rowUserId}`;
    const next = new Set(rolesByProjectUser.get(key));
    next.add(roleKey);
    rolesByProjectUser.set(key, next);
  };

  memberRows.forEach((member) => addRole(member.projectId, member.userId, member.positionKey as RoleKey));

  const globalAssignments = userIds.length
    ? await deps.prisma.userPosition.findMany({
        where: { userId: { in: userIds }, projectId: null }
      })
    : [];
  const globalPositionIds = unique([...globalAssignments, ...legacyRows].map((assignment) => assignment.positionId));
  const globalPositions = globalPositionIds.length
    ? await deps.prisma.position.findMany({ where: { id: { in: globalPositionIds } } })
    : [];
  const globalPositionById = new Map(
    globalPositions.map((position) => [position.id, { key: position.key as RoleKey, name: position.name }])
  );
  const globalRolesByUser = new Map<string, Array<{ key: RoleKey; name: string }>>();
  for (const assignment of globalAssignments) {
    const position = globalPositionById.get(assignment.positionId);
    if (!position) continue;
    const roles = globalRolesByUser.get(assignment.userId) ?? [];
    if (!roles.some((role) => role.key === position.key)) roles.push(position);
    globalRolesByUser.set(assignment.userId, roles);
  }
  const legacyByProjectUser = new Map<string, { keys: Set<RoleKey>; names: Set<string> }>();
  for (const assignment of legacyRows) {
    const key = `${assignment.projectId}:${assignment.userId}`;
    const legacy = legacyByProjectUser.get(key) ?? { keys: new Set<RoleKey>(), names: new Set<string>() };
    const position = globalPositionById.get(assignment.positionId);
    if (position && ROLE_LABELS[position.key]) legacy.keys.add(position.key);
    legacy.names.add(position?.name ?? "未识别旧岗位");
    legacyByProjectUser.set(key, legacy);
  }

  return Array.from(rosterKeys)
    .map((key) => {
      const [projectId, rowUserId] = key.split(":");
      const project = projectById.get(projectId);
      const user = userById.get(rowUserId);
      if (!project || !user) return null;
      const positions = Array.from(rolesByProjectUser.get(key) ?? []);
      const globalRoles = (globalRolesByUser.get(rowUserId) ?? []).sort((left, right) =>
        left.name.localeCompare(right.name, "zh-CN")
      );
      const projectPositionNames = positions.map((role) => ROLE_LABELS[role] ?? "未识别项目岗位");
      const legacy = legacyByProjectUser.get(key);
      const actorRoles = actorRolesByProject.get(project.id) ?? [];
      const isSelf = user.id === userId;
      const actorIsOrdinaryEmployee = actorRoles.every((role) => role === "employee");
      const targetIsExecutive =
        globalRoles.some((role) => EXECUTIVE_PROTECTED_ROLES.has(role.key)) ||
        positions.some((role) => EXECUTIVE_PROTECTED_ROLES.has(role));
      const actorCanViewExecutivePhone = actorRoles.some((role) =>
        EXECUTIVE_PHONE_VIEWER_ROLES.has(role)
      );
      const showPlainPhone =
        isSelf || (!actorIsOrdinaryEmployee && (!targetIsExecutive || actorCanViewExecutivePhone));
      return {
        projectId: project.id,
        projectCode: project.code,
        projectName: project.name,
        userId: user.id,
        name: user.name,
        phone: showPlainPhone ? (user.phone ?? "") : maskRosterPhone(user.phone),
        positionKeys: positions,
        positionNames: projectPositionNames,
        globalPositionNames: globalRoles.map((role) => role.name),
        projectPositionNames,
        ...(legacy ? { needsReconciliation: true as const, legacySource: "user_position" as const,
          legacyPositionKeys: [...legacy.keys].sort(), legacyPositionNames: [...legacy.names].sort() } : {})
      };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null)
    .sort((left, right) =>
      `${left.projectCode}-${left.name}`.localeCompare(
        `${right.projectCode}-${right.name}`,
        "zh-CN"
      )
    );
}
