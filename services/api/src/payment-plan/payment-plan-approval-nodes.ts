import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  GLOBAL_BUSINESS_ROLE_KEYS,
  PAYMENT_PLAN_FINAL_OR_APPROVAL_ROLES,
  PAYMENT_PLAN_FIXED_SINGLE_APPROVAL_ROLES,
  resolvePaymentPlanConditionalApprovalRoles,
  type PaymentPlanApprovalRolePreviewItem,
  type RoleKey
} from "@jiangkong/shared-domain";
import { loadProjectApprovalAssignments } from "../approval/project-approval-assignments";

export interface PaymentPlanFrozenApprovalNode {
  name: string;
  mode: "any";
  roleKeys: RoleKey[];
  approvedRoleKeys?: RoleKey[];
  candidateUserIds: string[];
  candidateUserIdsByRole: Partial<Record<RoleKey, string[]>>;
  protocolVersion: 1;
  executionMode: "parallel" | "serial";
  paymentPlanParallel?: true;
}

const ROLE_NODE_LABELS: Readonly<Record<string, string>> = {
  project_manager: "项目经理",
  contract_director: "合同部主管",
  finance_director: "财务主管",
  deputy_general_manager: "副总经理",
  material_director: "物资部主管",
  comprehensive_director: "综合部主管",
  chairman: "董事长",
  general_manager: "总经理"
};

export interface PaymentPlanApprovalNodeTemplate {
  name: string;
  mode: "any";
  roleKeys: RoleKey[];
}

/**
 * 根据计划明细涉及的合同类型并集，生成 5–7 个串联审批节点模板（项目经理排第 1 棒）：
 * - 第 1 棒：项目经理（project_manager）
 * - 专业岗（按合同类型条件并入）：物资部主管（material_director）、综合部主管（comprehensive_director）
 * - 后续固定必经岗：合同部主管、财务主管、副总经理
 * - 终审或签 1 岗：董事长/总经理（OR-sign）
 */
export function buildPaymentPlanApprovalNodeTemplates(
  contractTypeKeys: readonly string[]
): PaymentPlanApprovalNodeTemplate[] {
  const conditionalRoles = resolvePaymentPlanConditionalApprovalRoles(contractTypeKeys);
  const templates: PaymentPlanApprovalNodeTemplate[] = [];

  if (PAYMENT_PLAN_FIXED_SINGLE_APPROVAL_ROLES.includes("project_manager")) {
    templates.push({
      name: ROLE_NODE_LABELS.project_manager ?? "project_manager",
      mode: "any",
      roleKeys: ["project_manager"]
    });
  }

  for (const role of conditionalRoles) {
    templates.push({
      name: ROLE_NODE_LABELS[role] ?? role,
      mode: "any",
      roleKeys: [role]
    });
  }

  for (const role of PAYMENT_PLAN_FIXED_SINGLE_APPROVAL_ROLES) {
    if (role === "project_manager") continue;
    templates.push({
      name: ROLE_NODE_LABELS[role] ?? role,
      mode: "any",
      roleKeys: [role]
    });
  }

  templates.push({
    name: "董事长/总经理",
    mode: "any",
    roleKeys: [...PAYMENT_PLAN_FINAL_OR_APPROVAL_ROLES]
  });

  return templates;
}

async function loadRoleCandidatesForProject(
  tx: Prisma.TransactionClient,
  projectId: string,
  roleKeys: readonly RoleKey[],
  lock: boolean
): Promise<Map<RoleKey, string[]>> {
  const uniqueRoles = [...new Set(roleKeys)];
  const globalRoles = uniqueRoles.filter((role) => GLOBAL_BUSINESS_ROLE_KEYS.includes(role));

  let members: Array<{ userId: string; roleKey: string }> = [];
  let globals: Array<{ userId: string; roleKey: string }> = [];

  if (typeof tx.$queryRaw === "function") {
    [members, globals] = await Promise.all([
      loadProjectApprovalAssignments(tx, projectId, uniqueRoles, undefined, lock),
      globalRoles.length > 0
        ? tx.$queryRaw<Array<{ userId: string; roleKey: string }>>(
            lock
              ? Prisma.sql`
                  SELECT up."userId", p."key" AS "roleKey"
                  FROM "UserPosition" up
                  INNER JOIN "Position" p ON p."id" = up."positionId"
                  INNER JOIN "User" u ON u."id" = up."userId"
                  WHERE up."projectId" IS NULL AND u."isActive" = TRUE
                    AND p."key" IN (${Prisma.join(globalRoles)})
                  FOR SHARE OF up, p, u
                `
              : Prisma.sql`
                  SELECT up."userId", p."key" AS "roleKey"
                  FROM "UserPosition" up
                  INNER JOIN "Position" p ON p."id" = up."positionId"
                  INNER JOIN "User" u ON u."id" = up."userId"
                  WHERE up."projectId" IS NULL AND u."isActive" = TRUE
                    AND p."key" IN (${Prisma.join(globalRoles)})
                `
          )
        : Promise.resolve([])
    ]);
  } else {
    // Fallback for lightweight unit-test Prisma doubles without `$queryRaw`
    const [positions, userPositions, projectMembers, users] = await Promise.all([
      tx.position.findMany({ where: { key: { in: uniqueRoles } }, select: { id: true, key: true } }),
      tx.userPosition.findMany({
        where: { OR: [{ projectId: null }, { projectId }] },
        select: { userId: true, positionId: true, projectId: true }
      }),
      tx.projectMember.findMany({
        where: { projectId, positionKey: { in: uniqueRoles } },
        select: { userId: true, positionKey: true }
      }),
      tx.user.findMany({ where: { isActive: true }, select: { id: true } })
    ]);
    const activeIds = new Set(users.map((u) => u.id));
    const keyByPosId = new Map(positions.map((p) => [p.id, p.key]));
    for (const pm of projectMembers) {
      if (activeIds.has(pm.userId)) {
        members.push({ userId: pm.userId, roleKey: pm.positionKey });
      }
    }
    for (const up of userPositions) {
      if (!activeIds.has(up.userId)) continue;
      const key = keyByPosId.get(up.positionId);
      if (!key) continue;
      if (up.projectId === null && globalRoles.includes(key as RoleKey)) {
        globals.push({ userId: up.userId, roleKey: key });
      } else if (up.projectId === projectId) {
        members.push({ userId: up.userId, roleKey: key });
      }
    }
  }

  const byRole = new Map<RoleKey, Set<string>>();
  for (const role of uniqueRoles) {
    byRole.set(role, new Set<string>());
  }
  for (const row of [...members, ...globals]) {
    const roleKey = row.roleKey as RoleKey;
    if (byRole.has(roleKey)) {
      byRole.get(roleKey)!.add(row.userId);
    }
  }

  const result = new Map<RoleKey, string[]>();
  for (const [role, ids] of byRole.entries()) {
    result.set(role, [...ids].sort());
  }
  return result;
}

/**
 * 构建带冻结候选人集合的并联审批节点；如任一必经岗位缺岗，立即抛出明确错误。
 */
export async function buildPaymentPlanFrozenNodes(
  tx: Prisma.TransactionClient,
  projectId: string,
  contractTypeKeys: readonly string[]
): Promise<PaymentPlanFrozenApprovalNode[]> {
  const templates = buildPaymentPlanApprovalNodeTemplates(contractTypeKeys);
  const allRoleKeys = templates.flatMap((t) => t.roleKeys);
  const candidatesByRole = await loadRoleCandidatesForProject(tx, projectId, allRoleKeys, true);

  const frozenNodes: PaymentPlanFrozenApprovalNode[] = [];
  for (const template of templates) {
    const candidateUserIdsByRole: Partial<Record<RoleKey, string[]>> = {};
    const unionIds = new Set<string>();
    for (const roleKey of template.roleKeys) {
      const ids = candidatesByRole.get(roleKey) ?? [];
      if (ids.length > 0) {
        candidateUserIdsByRole[roleKey] = ids;
        for (const id of ids) unionIds.add(id);
      }
    }
    if (unionIds.size === 0) {
      throw new BadRequestException(
        `${template.name}缺少当前有效审批人，请先完成该项目的组织配置后再提交`
      );
    }
    frozenNodes.push({
      name: template.name,
      mode: "any",
      roleKeys: [...template.roleKeys],
      approvedRoleKeys: [],
      candidateUserIds: [...unionIds].sort(),
      candidateUserIdsByRole,
      protocolVersion: 1,
      executionMode: "serial"
    });
  }
  return frozenNodes;
}

/**
 * 生成项目候选人接口中的全部 7 岗审批人配置预览（固定 5 岗 + 条件 2 岗）。
 */
export async function previewPaymentPlanApprovalRoles(
  tx: Prisma.TransactionClient,
  projectId: string
): Promise<PaymentPlanApprovalRolePreviewItem[]> {
  const allTemplates: PaymentPlanApprovalNodeTemplate[] = [
    ...PAYMENT_PLAN_FIXED_SINGLE_APPROVAL_ROLES.map((role) => ({
      name: ROLE_NODE_LABELS[role] ?? role,
      mode: "any" as const,
      roleKeys: [role] as RoleKey[]
    })),
    {
      name: "物资部主管",
      mode: "any",
      roleKeys: ["material_director"]
    },
    {
      name: "综合部主管",
      mode: "any",
      roleKeys: ["comprehensive_director"]
    },
    {
      name: "董事长/总经理",
      mode: "any",
      roleKeys: [...PAYMENT_PLAN_FINAL_OR_APPROVAL_ROLES]
    }
  ];

  const allRoleKeys = allTemplates.flatMap((t) => t.roleKeys);
  const candidatesByRole = await loadRoleCandidatesForProject(tx, projectId, allRoleKeys, false);

  return allTemplates.map((template) => {
    const union = new Set<string>();
    for (const role of template.roleKeys) {
      for (const id of candidatesByRole.get(role) ?? []) {
        union.add(id);
      }
    }
    const isOrSign = template.roleKeys.length > 1;
    return {
      roleKey: isOrSign ? "chairman_or_general_manager" : template.roleKeys[0],
      roleLabel: template.name,
      ...(isOrSign ? { isOrSign: true } : {}),
      candidateCount: union.size,
      missing: union.size === 0
    };
  });
}
