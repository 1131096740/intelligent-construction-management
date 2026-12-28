import { PrismaClient } from "@prisma/client";
import { GLOBAL_BUSINESS_ROLE_KEYS, type RoleKey } from "@jiangkong/shared-domain";
import type { PrismaService } from "../database/prisma.service";
import { APPROVAL_PDF_ROLE_LABELS } from "./approval-pdf-labels";
import { frozenCandidateUserIds, type FrozenApprovalNode } from "./approval-review-identity";
import {
  activeApprovalNodeIndexes,
  isApprovalDutyComplete,
  isParallelApprovalRound
} from "./parallel-approval-protocol";

export type PendingHandlerMode = "single" | "any" | "all";
export type MyApprovalTurnState = "current" | "upcoming" | "none";

export interface PendingHandlerFields {
  currentHandlerNames?: string[];
  currentHandlerMode?: PendingHandlerMode;
  currentHandlerSubtitle?: string;
  myApprovalTurnState?: MyApprovalTurnState;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
}

export interface FrozenApprovalNodeLike extends FrozenApprovalNode {
  name?: unknown;
  mode?: unknown;
  roleKeys?: unknown;
  approvedRoleKeys?: unknown;
  assignments?: unknown;
  roleScopesByRole?: unknown;
  candidatePolicy?: unknown;
}

export interface ApprovalInstanceForPendingHandlers {
  id: string;
  businessId: string;
  businessType?: string;
  projectId?: string | null;
  applicantUserId?: string | null;
  status: string;
  currentNodeIndex: number;
  frozenNodes: unknown;
}

export interface ResolvedApprovalPendingHandlers extends PendingHandlerFields {
  approvalInstanceId: string;
  currentNodeName: string;
  pendingApproverNames: string;
  currentHandlerNames: string[];
  currentHandlerMode: PendingHandlerMode;
  currentHandlerSubtitle: string;
}

export function pickPendingHandlerFields(
  resolved: PendingHandlerFields | null | undefined
): PendingHandlerFields {
  if (!resolved) return {};
  return {
    ...(resolved.currentHandlerNames !== undefined
      ? { currentHandlerNames: resolved.currentHandlerNames }
      : {}),
    ...(resolved.currentHandlerMode !== undefined
      ? { currentHandlerMode: resolved.currentHandlerMode }
      : {}),
    ...(resolved.currentHandlerSubtitle !== undefined
      ? { currentHandlerSubtitle: resolved.currentHandlerSubtitle }
      : {}),
    ...(resolved.myApprovalTurnState !== undefined
      ? { myApprovalTurnState: resolved.myApprovalTurnState }
      : {}),
    ...(resolved.nodesAheadCount !== undefined
      ? { nodesAheadCount: resolved.nodesAheadCount }
      : {}),
    ...(resolved.myUpcomingNodeName !== undefined
      ? { myUpcomingNodeName: resolved.myUpcomingNodeName }
      : {})
  };
}

const GLOBAL_ROLE_SET = new Set<string>(GLOBAL_BUSINESS_ROLE_KEYS);

const SORTED_ROLE_ENTRIES = Object.entries(APPROVAL_PDF_ROLE_LABELS).sort(
  (a, b) => b[0].length - a[0].length
);

const ROLE_KEY_PATTERN = new RegExp(
  `\\b(${SORTED_ROLE_ENTRIES.map(([key]) => key).join("|")})\\b`,
  "gu"
);

const RAW_SNAKE_ENUM_PATTERN = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/u;
const RAW_LOWER_WORD_PATTERN = /^[a-z]{3,}$/u;
const ACTION_SUFFIX_PATTERN =
  /(审批|复核|审核|确认|终审|核对|批准|签认|办理|签证|验收|用章|归档|付款|放款|采购|修改|提交|处理|重提)$/u;

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter((item) => item.length > 0)
    : [];
}

function asNodeArray(value: unknown): FrozenApprovalNodeLike[] {
  return Array.isArray(value)
    ? value.filter(
        (item): item is FrozenApprovalNodeLike =>
          Boolean(item && typeof item === "object" && !Array.isArray(item))
      )
    : [];
}

function roleScopeMap(node: FrozenApprovalNodeLike): Record<string, "global" | "project"> {
  if (
    !node.roleScopesByRole ||
    typeof node.roleScopesByRole !== "object" ||
    Array.isArray(node.roleScopesByRole)
  ) {
    return {};
  }
  const result: Record<string, "global" | "project"> = {};
  for (const [key, value] of Object.entries(node.roleScopesByRole as Record<string, unknown>)) {
    if (value === "global" || value === "project") {
      result[key] = value;
    }
  }
  return result;
}

/**
 * 将岗位英文枚举映射为规范中文名称；未知英文代号统一降级为「审批岗位」，绝不输出英文 roleKey。
 */
export function approvalRoleLabel(roleKey: string | null | undefined): string {
  const normalized = roleKey?.trim();
  if (!normalized) return "审批岗位";
  if (Object.hasOwn(APPROVAL_PDF_ROLE_LABELS, normalized)) {
    return APPROVAL_PDF_ROLE_LABELS[normalized]!;
  }
  if (RAW_SNAKE_ENUM_PATTERN.test(normalized) || RAW_LOWER_WORD_PATTERN.test(normalized)) {
    return "审批岗位";
  }
  return normalized;
}

/**
 * 清洗审批/待办展示文案：
 * - 替换任何泄露的英文岗位代号为中文岗位名
 * - 将技术/系统术语改写为通俗中文（或签 -> 任一人审批、并联审批 -> 多人审批、工作项 -> 待办事项、事实确认 -> 信息确认、事实链 -> 业务记录）
 * - 保留业务单号（BX-...、CJ...）、¥ 金额及用户填写文本。
 */
export function sanitizeApprovalDisplayText(
  raw: string | null | undefined,
  fallback = "审批环节"
): string {
  const trimmed = raw?.trim();
  if (!trimmed) return fallback;

  const hadEnglishRoleKey = ROLE_KEY_PATTERN.test(trimmed);
  ROLE_KEY_PATTERN.lastIndex = 0;

  let text = trimmed.replace(
    ROLE_KEY_PATTERN,
    (match) => APPROVAL_PDF_ROLE_LABELS[match] ?? "审批岗位"
  );

  // 常见技术术语替换（按更长短语优先，避免重复拼接）
  text = text
    .replace(/二选一或签/gu, "任一人审批")
    .replace(/（或签）/gu, "（任一人审批）")
    .replace(/\(或签\)/gu, "（任一人审批）")
    .replace(/或签终审/gu, "任一人审批")
    .replace(/或签审批/gu, "任一人审批")
    .replace(/或签节点/gu, "任一人审批节点")
    .replace(/或签/gu, "任一人审批")
    .replace(/并联审批/gu, "多人审批")
    .replace(/工作项/gu, "待办事项")
    .replace(/事实确认/gu, "信息确认")
    .replace(/业务事实链/gu, "业务记录")
    .replace(/事实链/gu, "业务记录")
    .replace(/税务事实/gu, "税务信息")
    .replace(/合同侧事实/gu, "合同侧信息")
    .replace(/财务侧事实/gu, "财务侧信息");

  // 规范英文角色键替换后的「总经理 / 董事长」等文本
  if (
    hadEnglishRoleKey &&
    /^(?:总经理\s*[/、或]\s*董事长|董事长\s*[/、或]\s*总经理)$/u.test(text)
  ) {
    text = "董事长或总经理";
  }

  // 若清洗后仍是裸 snake_case 英文枚举，兜底为中文
  if (RAW_SNAKE_ENUM_PATTERN.test(text) || RAW_LOWER_WORD_PATTERN.test(text)) {
    return fallback;
  }

  return text;
}

export function pendingRoleKeysOfNode(node: FrozenApprovalNodeLike): string[] {
  const allRoles = asStringArray(node.roleKeys);
  if (!allRoles.length) return [];
  const approved = new Set(asStringArray(node.approvedRoleKeys));
  const pending = allRoles.filter((role) => !approved.has(role));
  return pending.length ? pending : allRoles;
}

export function formatRolesLabel(roleKeys: readonly string[], mode?: unknown): string {
  const labels = [...new Set(roleKeys.map((role) => approvalRoleLabel(role)))];
  if (!labels.length) return "";
  if (labels.length === 2 && labels.includes("董事长") && labels.includes("总经理")) {
    return mode === "all" ? "董事长、总经理" : "董事长或总经理";
  }
  if (labels.length === 1) {
    return labels[0]!;
  }
  return mode === "all" ? labels.join("、") : labels.join("或");
}

/**
 * 格式化审批节点展示名：
 * - 优先使用冻结节点上的中文 name（经过英文与术语清洗）
 * - 历史无 name 节点（如早期 outbound_loan / principal_return）按 roleKeys 映射中文名称，绝不输出英文 roleKey
 */
export function formatApprovalNodeName(node: unknown): string {
  if (!node || typeof node !== "object" || Array.isArray(node)) return "审批环节";
  const record = node as FrozenApprovalNodeLike;
  if (typeof record.name === "string" && record.name.trim()) {
    return sanitizeApprovalDisplayText(record.name.trim(), "审批环节");
  }
  const pendingRoles = pendingRoleKeysOfNode(record);
  if (!pendingRoles.length) return "审批环节";
  const roleText = formatRolesLabel(pendingRoles, record.mode);
  if (pendingRoles.length > 1) {
    return record.mode === "all" ? `${roleText}共同审批` : `${roleText}任一人审批`;
  }
  return `${roleText}审批`;
}

export function formatPendingApprovalSubtitle(params: {
  activeNodes: readonly FrozenApprovalNodeLike[];
  isParallel: boolean;
  completedCount: number;
  totalCount: number;
  resolvedNameCount: number;
  roleLookupPerformed: boolean;
}): string {
  const {
    activeNodes,
    isParallel,
    completedCount,
    totalCount,
    resolvedNameCount,
    roleLookupPerformed
  } = params;

  if (!activeNodes.length) {
    return "审批中";
  }

  // 真实查库确认当前岗位无人配置
  if (resolvedNameCount === 0 && roleLookupPerformed) {
    if (activeNodes.length === 1) {
      const node = activeNodes[0]!;
      const pendingRoles = pendingRoleKeysOfNode(node);
      const roleText = formatRolesLabel(pendingRoles, node.mode);
      return roleText ? `待配置${roleText}` : "待配置审批人";
    }
    const missingRoles = [
      ...new Set(
        activeNodes.flatMap((node) => pendingRoleKeysOfNode(node).map((role) => approvalRoleLabel(role)))
      )
    ];
    return missingRoles.length ? `待配置${missingRoles.join("、")}` : "待配置审批人";
  }

  if (activeNodes.length > 1) {
    if (isParallel && totalCount > 1) {
      return `多人审批（已批 ${completedCount}/${totalCount}）`;
    }
    return "多人审批";
  }

  const node = activeNodes[0]!;
  const pendingRoles = pendingRoleKeysOfNode(node);
  if (pendingRoles.length > 1 && node.mode !== "all") {
    const roleText = formatRolesLabel(pendingRoles, "any");
    return `${roleText}任一人审批`;
  }
  if (pendingRoles.length > 1 && node.mode === "all") {
    const roleText = formatRolesLabel(pendingRoles, "all");
    return `待${roleText}共同审批`;
  }

  const cleanName = formatApprovalNodeName(node);
  if (cleanName.includes("任一人审批")) {
    return cleanName;
  }
  if (cleanName.startsWith("待")) {
    return cleanName;
  }
  if (ACTION_SUFFIX_PATTERN.test(cleanName)) {
    return `待${cleanName}`;
  }
  return `待${cleanName}审批`;
}

function explicitCandidateUserIds(node: FrozenApprovalNodeLike): string[] {
  const ids = new Set<string>(frozenCandidateUserIds(node));
  if (Array.isArray(node.assignments)) {
    for (const assignment of node.assignments) {
      if (assignment && typeof assignment === "object" && !Array.isArray(assignment)) {
        const toUserId = (assignment as { toUserId?: unknown }).toUserId;
        if (typeof toUserId === "string" && toUserId.trim()) {
          ids.add(toUserId.trim());
        }
      }
    }
  }
  return [...ids];
}

function addToSetMap<K>(map: Map<K, Set<string>>, key: K, value: string): void {
  const set = map.get(key) ?? new Set<string>();
  set.add(value);
  map.set(key, set);
}

/**
 * 批量解析一组审批中实例的当前待办人姓名、模式与阶段副标题。
 * 全程批量查询，杜绝 N+1；单测缺少 position/userPosition 桩时安全降级。
 */
export async function resolvePendingHandlersForInstances(
  prisma: Partial<Pick<PrismaService, "user" | "position" | "userPosition" | "projectMember">>,
  instances: readonly ApprovalInstanceForPendingHandlers[],
  options?: { prioritizeUserId?: string }
): Promise<Map<string, ResolvedApprovalPendingHandlers>> {
  const result = new Map<string, ResolvedApprovalPendingHandlers>();
  if (!instances.length) return result;

  const parsed = instances.map((instance) => {
    const allNodes = asNodeArray(instance.frozenNodes);
    const parallel = isParallelApprovalRound(instance.frozenNodes);
    const activeIndexes = activeApprovalNodeIndexes(
      instance.frozenNodes,
      instance.currentNodeIndex
    ).filter((index) => index >= 0 && index < allNodes.length);
    const activeNodes = activeIndexes.map((index) => allNodes[index]!);
    const completedCount = parallel
      ? allNodes.filter((node) => isApprovalDutyComplete(node as Record<string, unknown>)).length
      : Math.max(0, Math.min(instance.currentNodeIndex, allNodes.length));
    const explicitByNode = activeNodes.map((node) => explicitCandidateUserIds(node));
    return {
      instance,
      allNodes,
      parallel,
      activeIndexes,
      activeNodes,
      completedCount,
      totalCount: allNodes.length,
      explicitByNode
    };
  });

  const prioritizeUserId = options?.prioritizeUserId?.trim() || undefined;

  // 收集缺少冻结候选人 ID、需要按岗位批量反查在任人员的节点（含串联后续节点用于计算 upcoming 轮次）
  const neededGlobalRoles = new Set<string>();
  const neededProjectRoles = new Set<string>();
  const neededProjectIds = new Set<string>();

  const collectNodeRolesForLookup = (
    node: FrozenApprovalNodeLike,
    projectId: string | null | undefined
  ) => {
    const scopes = roleScopeMap(node);
    for (const role of pendingRoleKeysOfNode(node)) {
      const scope = scopes[role];
      if (scope === "global") {
        neededGlobalRoles.add(role);
      } else if (scope === "project") {
        if (projectId) {
          neededProjectRoles.add(role);
          neededProjectIds.add(projectId);
        }
      } else {
        if (GLOBAL_ROLE_SET.has(role)) {
          neededGlobalRoles.add(role);
        }
        if (projectId) {
          neededProjectRoles.add(role);
          neededProjectIds.add(projectId);
        }
      }
    }
  };

  for (const entry of parsed) {
    const applicantId = entry.instance.applicantUserId?.trim() || undefined;
    entry.activeNodes.forEach((node, idx) => {
      const explicit = entry.explicitByNode[idx]!;
      if (explicit.length === 0 || (applicantId && explicit.includes(applicantId))) {
        collectNodeRolesForLookup(node, entry.instance.projectId);
      }
    });
    if (prioritizeUserId && !entry.parallel) {
      for (let idx = entry.instance.currentNodeIndex + 1; idx < entry.allNodes.length; idx += 1) {
        const node = entry.allNodes[idx]!;
        if (isApprovalDutyComplete(node as Record<string, unknown>)) continue;
        if (typeof node.selectedUserId === "string") {
          if (applicantId && applicantId === prioritizeUserId && node.selectedUserId === applicantId) {
            collectNodeRolesForLookup(node, entry.instance.projectId);
          }
          continue;
        }
        const explicit = explicitCandidateUserIds(node);
        const allowRoleFallback =
          explicit.length === 0 ||
          node.candidatePolicy === "current_role_scope" ||
          entry.instance.businessType === "contract_version" ||
          Boolean(applicantId && applicantId === prioritizeUserId && explicit.includes(applicantId));
        if (allowRoleFallback) {
          collectNodeRolesForLookup(node, entry.instance.projectId);
        }
      }
    }
  }

  const allNeededRoles = [...new Set([...neededGlobalRoles, ...neededProjectRoles])];
  if (allNeededRoles.length > 0) {
    neededGlobalRoles.add("super_admin");
  }
  const queryRoles = [...new Set([...neededGlobalRoles, ...neededProjectRoles])];
  const projectIdList = [...neededProjectIds];

  const globalUsersByRole = new Map<string, Set<string>>();
  const projectUsersByKey = new Map<string, Set<string>>();
  let roleLookupPerformed = false;

  if (
    queryRoles.length > 0 &&
    typeof prisma.position?.findMany === "function" &&
    typeof prisma.userPosition?.findMany === "function"
  ) {
    try {
      const rawPositions = await prisma.position.findMany({
        where: { key: { in: queryRoles } },
        select: { id: true, key: true }
      });
      const positions = Array.isArray(rawPositions) ? rawPositions : [];
      roleLookupPerformed = Array.isArray(rawPositions);
      const positionKeyById = new Map(positions.map((pos) => [pos.id, pos.key]));
      const positionIds = positions.map((pos) => pos.id);

      const projectFilterOr: Array<{ projectId: null } | { projectId: { in: string[] } }> = [];
      if (neededGlobalRoles.size > 0) {
        projectFilterOr.push({ projectId: null });
      }
      if (projectIdList.length > 0 && neededProjectRoles.size > 0) {
        projectFilterOr.push({ projectId: { in: projectIdList } });
      }

      const [rawUserPositions, rawProjectMembers] = await Promise.all([
        positionIds.length && projectFilterOr.length
          ? prisma.userPosition.findMany({
              where: {
                positionId: { in: positionIds },
                OR: projectFilterOr
              },
              select: { userId: true, positionId: true, projectId: true }
            })
          : Promise.resolve([]),
        projectIdList.length &&
        neededProjectRoles.size > 0 &&
        typeof prisma.projectMember?.findMany === "function"
          ? prisma.projectMember.findMany({
              where: {
                projectId: { in: projectIdList },
                positionKey: { in: [...neededProjectRoles] }
              },
              select: { userId: true, projectId: true, positionKey: true }
            })
          : Promise.resolve([])
      ]);
      const userPositions = Array.isArray(rawUserPositions) ? rawUserPositions : [];
      const projectMembers = Array.isArray(rawProjectMembers) ? rawProjectMembers : [];

      for (const row of userPositions) {
        const roleKey = positionKeyById.get(row.positionId);
        if (!roleKey || !row.userId) continue;
        if (row.projectId === null) {
          if (GLOBAL_ROLE_SET.has(roleKey) || roleKey === "super_admin") {
            addToSetMap(globalUsersByRole, roleKey, row.userId);
          }
        } else {
          addToSetMap(projectUsersByKey, `${row.projectId}\u0000${roleKey}`, row.userId);
        }
      }
      for (const member of projectMembers) {
        if (!member.userId || !member.projectId || !member.positionKey) continue;
        addToSetMap(
          projectUsersByKey,
          `${member.projectId}\u0000${member.positionKey}`,
          member.userId
        );
      }
    } catch (error) {
      if (prisma instanceof PrismaClient || !(error instanceof TypeError)) {
        throw error;
      }
      // 兼容仅桩了 where.id.in 的历史单元测试 mock，真实 PrismaClient 绝不吞错。
      roleLookupPerformed = false;
    }
  }

  const userMatchesFutureNode = (
    node: FrozenApprovalNodeLike,
    projectId: string | null | undefined,
    businessType: string | undefined,
    userId: string
  ): boolean => {
    if (typeof node.selectedUserId === "string") {
      if (node.selectedUserId === userId) return true;
      if (Array.isArray(node.assignments)) {
        return node.assignments.some(
          (a) =>
            Boolean(a && typeof a === "object" && !Array.isArray(a)) &&
            (a as { toUserId?: unknown }).toUserId === userId
        );
      }
      return false;
    }
    const scopes = roleScopeMap(node);
    const pendingRoles = pendingRoleKeysOfNode(node);
    if (businessType === "contract_version" && roleLookupPerformed && pendingRoles.length > 0) {
      const liveIds = new Set<string>();
      for (const role of pendingRoles) {
        const scope = scopes[role];
        if (scope !== "project") {
          for (const id of globalUsersByRole.get(role) ?? []) liveIds.add(id);
        }
        if (scope !== "global" && projectId) {
          for (const id of projectUsersByKey.get(`${projectId}\u0000${role}`) ?? []) liveIds.add(id);
        }
      }
      if (liveIds.size > 0) {
        return liveIds.has(userId);
      }
    }
    const explicit = explicitCandidateUserIds(node);
    if (explicit.includes(userId)) return true;
    const allowRoleFallback =
      explicit.length === 0 ||
      node.candidatePolicy === "current_role_scope" ||
      businessType === "contract_version";
    if (!allowRoleFallback) return false;
    for (const role of pendingRoles) {
      const scope = scopes[role];
      if (scope !== "project" && globalUsersByRole.get(role)?.has(userId)) {
        return true;
      }
      if (scope !== "global" && projectId && projectUsersByKey.get(`${projectId}\u0000${role}`)?.has(userId)) {
        return true;
      }
    }
    return false;
  };

  const isApplicantBlockedFromSelfReviewOnNode = (
    entry: (typeof parsed)[number],
    node: FrozenApprovalNodeLike,
    nodeIndex: number,
    userId: string
  ): boolean => {
    const applicantId = entry.instance.applicantUserId?.trim();
    if (!applicantId || applicantId !== userId) return false;
    const businessType = entry.instance.businessType;
    if (businessType === "company_transfer") return true;
    if (
      businessType === "fund_execution_case" ||
      businessType === "project_settlement_exception_quota"
    ) {
      return false;
    }

    const directFrozen = frozenCandidateUserIds(node);
    const inDirectFrozen = directFrozen.includes(userId);
    const inAssignments =
      Array.isArray(node.assignments) &&
      node.assignments.some(
        (assignment) =>
          Boolean(assignment && typeof assignment === "object" && !Array.isArray(assignment)) &&
          (assignment as { toUserId?: unknown }).toUserId === userId
      );
    const pendingRoles = pendingRoleKeysOfNode(node);
    const scopes = roleScopeMap(node);
    const holdsDirectRole = (role: string): boolean => {
      const scope = scopes[role];
      if (scope !== "project" && globalUsersByRole.get(role)?.has(userId)) return true;
      if (
        scope !== "global" &&
        entry.instance.projectId &&
        projectUsersByKey.get(`${entry.instance.projectId}\u0000${role}`)?.has(userId)
      ) {
        return true;
      }
      return false;
    };
    const matchedDirectRoles = pendingRoles.filter(
      (role) => role !== "super_admin" && holdsDirectRole(role)
    );

    if (businessType === "project_financing_quota") {
      if (nodeIndex !== 0 || !pendingRoles.includes("finance_director")) return true;
      if (roleLookupPerformed && !holdsDirectRole("finance_director")) return true;
      if (inAssignments && !inDirectFrozen && !holdsDirectRole("finance_director")) return true;
      return false;
    }

    if (inAssignments && !inDirectFrozen && matchedDirectRoles.length === 0) {
      return true;
    }
    if (roleLookupPerformed && pendingRoles.length > 0 && matchedDirectRoles.length === 0) {
      return true;
    }
    return false;
  };

  // 合并每个实例的所有待办候选人 ID，并一次性查询姓名
  const rawCandidateIdsByEntry = parsed.map((entry) => {
    const orderedIds = new Set<string>();
    entry.activeNodes.forEach((node, idx) => {
      const nodeIndex = entry.activeIndexes[idx]!;
      const explicit = entry.explicitByNode[idx]!;
      if (explicit.length > 0) {
        for (const id of explicit) {
          if (!isApplicantBlockedFromSelfReviewOnNode(entry, node, nodeIndex, id)) {
            orderedIds.add(id);
          }
        }
        return;
      }
      const scopes = roleScopeMap(node);
      for (const role of pendingRoleKeysOfNode(node)) {
        const scope = scopes[role];
        if (scope !== "project") {
          for (const id of globalUsersByRole.get(role) ?? []) {
            if (!isApplicantBlockedFromSelfReviewOnNode(entry, node, nodeIndex, id)) {
              orderedIds.add(id);
            }
          }
        }
        if (scope !== "global" && entry.instance.projectId) {
          for (const id of projectUsersByKey.get(`${entry.instance.projectId}\u0000${role}`) ?? []) {
            if (!isApplicantBlockedFromSelfReviewOnNode(entry, node, nodeIndex, id)) {
              orderedIds.add(id);
            }
          }
        }
      }
    });
    return [...orderedIds];
  });

  const upcomingMatchByEntry = parsed.map((entry, entryIdx) => {
    if (!prioritizeUserId || entry.parallel) return null;
    if (rawCandidateIdsByEntry[entryIdx]!.includes(prioritizeUserId)) return null;
    for (let idx = entry.instance.currentNodeIndex + 1; idx < entry.allNodes.length; idx += 1) {
      const node = entry.allNodes[idx]!;
      if (isApprovalDutyComplete(node as Record<string, unknown>)) continue;
      if (
        userMatchesFutureNode(node, entry.instance.projectId, entry.instance.businessType, prioritizeUserId) &&
        !isApplicantBlockedFromSelfReviewOnNode(entry, node, idx, prioritizeUserId)
      ) {
        return {
          index: idx,
          nodesAheadCount: idx - entry.instance.currentNodeIndex,
          nodeName: formatApprovalNodeName(node)
        };
      }
    }
    return null;
  });

  const prioritizedMatchedAny = Boolean(
    prioritizeUserId &&
      (rawCandidateIdsByEntry.some((ids) => ids.includes(prioritizeUserId)) ||
        upcomingMatchByEntry.some(Boolean))
  );
  const superAdminCheckIds = [
    ...new Set([
      ...rawCandidateIdsByEntry.flat(),
      ...(prioritizeUserId && prioritizedMatchedAny ? [prioritizeUserId] : [])
    ])
  ];
  if (
    allNeededRoles.length === 0 &&
    superAdminCheckIds.length > 0 &&
    typeof prisma.position?.findMany === "function" &&
    typeof prisma.userPosition?.findMany === "function"
  ) {
    try {
      const rawSuperAdminPositions = await prisma.position.findMany({
        where: { key: { in: ["super_admin"] } },
        select: { id: true, key: true }
      });
      const superAdminPositionIds = (
        Array.isArray(rawSuperAdminPositions) ? rawSuperAdminPositions : []
      )
        .filter((pos) => pos.key === "super_admin")
        .map((pos) => pos.id);
      if (superAdminPositionIds.length > 0) {
        const superAdminPositionIdSet = new Set(superAdminPositionIds);
        const otherCheckIds = prioritizeUserId
          ? superAdminCheckIds.filter((id) => id !== prioritizeUserId)
          : superAdminCheckIds;
        const queries: Array<Promise<Array<{ userId: string; positionId: string; projectId: string | null }>>> = [];
        if (prioritizeUserId && superAdminCheckIds.includes(prioritizeUserId)) {
          queries.push(
            prisma.userPosition.findMany({
              where: {
                userId: prioritizeUserId,
                positionId: { in: superAdminPositionIds },
                projectId: null
              },
              select: { userId: true, positionId: true, projectId: true }
            })
          );
        }
        if (otherCheckIds.length === 1) {
          queries.push(
            prisma.userPosition.findMany({
              where: {
                userId: otherCheckIds[0]!,
                positionId: { in: superAdminPositionIds },
                projectId: null
              },
              select: { userId: true, positionId: true, projectId: true }
            })
          );
        } else if (otherCheckIds.length > 1) {
          queries.push(
            prisma.userPosition.findMany({
              where: {
                userId: { in: otherCheckIds },
                positionId: { in: superAdminPositionIds },
                projectId: null
              },
              select: { userId: true, positionId: true, projectId: true }
            })
          );
        }
        const queryResults = await Promise.all(queries);
        const superAdminCheckSet = new Set(superAdminCheckIds);
        for (const rows of queryResults) {
          for (const row of Array.isArray(rows) ? rows : []) {
            if (
              row.userId &&
              superAdminCheckSet.has(row.userId) &&
              (row.projectId === null || row.projectId === undefined) &&
              superAdminPositionIdSet.has(row.positionId)
            ) {
              addToSetMap(globalUsersByRole, "super_admin", row.userId);
            }
          }
        }
      }
    } catch (error) {
      if (prisma instanceof PrismaClient || !(error instanceof TypeError)) {
        throw error;
      }
    }
  }

  const superAdminUserIds = globalUsersByRole.get("super_admin") ?? new Set<string>();
  const candidateIdsByEntry = rawCandidateIdsByEntry.map((ids) =>
    ids.filter((id) => !superAdminUserIds.has(id))
  );

  const allUserIds = [
    ...new Set([
      ...candidateIdsByEntry.flat(),
      ...(prioritizeUserId && upcomingMatchByEntry.some(Boolean) ? [prioritizeUserId] : [])
    ])
  ];
  const rawUsers =
    allUserIds.length && typeof prisma.user?.findMany === "function"
      ? await prisma.user.findMany({
          where: { id: { in: allUserIds } },
          select: { id: true, name: true, isActive: true }
        })
      : [];
  const users = Array.isArray(rawUsers) ? rawUsers : [];
  const activeUserNameById = new Map<string, string>();
  const inactiveUserIds = new Set<string>();
  for (const user of users) {
    const isActive = (user as { isActive?: boolean }).isActive;
    if (isActive === false) {
      inactiveUserIds.add(user.id);
      continue;
    }
    const cleanName = typeof user.name === "string" ? user.name.trim() : "";
    if (cleanName) {
      activeUserNameById.set(user.id, cleanName);
    }
  }

  const isPrioritizedSuperAdmin = Boolean(
    prioritizeUserId && globalUsersByRole.get("super_admin")?.has(prioritizeUserId)
  );
  const isPrioritizedInactive = Boolean(
    prioritizeUserId && inactiveUserIds.has(prioritizeUserId)
  );

  parsed.forEach((entry, entryIdx) => {
    const candidateIds = candidateIdsByEntry[entryIdx]!;
    const orderedIds =
      prioritizeUserId && candidateIds.includes(prioritizeUserId)
        ? [prioritizeUserId, ...candidateIds.filter((id) => id !== prioritizeUserId)]
        : candidateIds;

    const currentHandlerNames = [
      ...new Set(
        orderedIds
          .map((id) => activeUserNameById.get(id))
          .filter((name): name is string => Boolean(name))
      )
    ];

    let currentHandlerMode: PendingHandlerMode = "single";
    if (entry.activeNodes.length > 1) {
      currentHandlerMode = "all";
    } else if (entry.activeNodes.length === 1) {
      const onlyNode = entry.activeNodes[0]!;
      const pendingRoles = pendingRoleKeysOfNode(onlyNode);
      if (
        onlyNode.mode === "all" &&
        (pendingRoles.length > 1 || currentHandlerNames.length > 1)
      ) {
        currentHandlerMode = "all";
      } else if (
        onlyNode.mode !== "all" &&
        (pendingRoles.length > 1 || currentHandlerNames.length > 1)
      ) {
        currentHandlerMode = "any";
      } else {
        currentHandlerMode = "single";
      }
    }

    const currentHandlerSubtitle = formatPendingApprovalSubtitle({
      activeNodes: entry.activeNodes,
      isParallel: entry.parallel,
      completedCount: entry.completedCount,
      totalCount: entry.totalCount,
      resolvedNameCount: currentHandlerNames.length,
      roleLookupPerformed
    });

    const nodeNames = [
      ...new Set(entry.activeNodes.map((node) => formatApprovalNodeName(node)).filter(Boolean))
    ];
    const currentNodeName = nodeNames.length ? nodeNames.join("、") : "审批中";

    const fallbackRoles = [
      ...new Set(
        entry.activeNodes.flatMap((node) =>
          pendingRoleKeysOfNode(node).map((role) => approvalRoleLabel(role))
        )
      )
    ];
    const pendingList = currentHandlerNames.length ? currentHandlerNames : fallbackRoles;
    const pendingApproverNames = pendingList.length ? pendingList.join("、") : "待指定审批人";

    let turnMetadata: Pick<
      ResolvedApprovalPendingHandlers,
      "myApprovalTurnState" | "nodesAheadCount" | "myUpcomingNodeName"
    > = {};
    if (prioritizeUserId) {
      if (isPrioritizedSuperAdmin || isPrioritizedInactive) {
        turnMetadata = {
          myApprovalTurnState: "none",
          nodesAheadCount: null,
          myUpcomingNodeName: null
        };
      } else if (candidateIds.includes(prioritizeUserId)) {
        turnMetadata = {
          myApprovalTurnState: "current",
          nodesAheadCount: null,
          myUpcomingNodeName: null
        };
      } else {
        const upcoming = upcomingMatchByEntry[entryIdx];
        if (upcoming) {
          turnMetadata = {
            myApprovalTurnState: "upcoming",
            nodesAheadCount: upcoming.nodesAheadCount,
            myUpcomingNodeName: upcoming.nodeName
          };
        } else {
          turnMetadata = {
            myApprovalTurnState: "none",
            nodesAheadCount: null,
            myUpcomingNodeName: null
          };
        }
      }
    }

    result.set(entry.instance.id, {
      approvalInstanceId: entry.instance.id,
      currentNodeName,
      pendingApproverNames,
      currentHandlerNames,
      currentHandlerMode,
      currentHandlerSubtitle,
      ...turnMetadata
    });
  });

  return result;
}

export interface RoleHolderLookupRequest {
  key: string;
  roleKeys: readonly RoleKey[];
  projectId?: string | null;
  scope?: "global" | "project" | "any";
}

/**
 * 批量解析非审批阶段（如待出纳付款、待合同部主管确认归档等）在任岗位持有人姓名。
 * 最多执行 3 次批量查询，零 N+1；单测缺少相关表桩时安全返回空 Map。
 */
export async function resolveRoleHolderNamesBatch(
  prisma: Partial<Pick<PrismaService, "user" | "position" | "userPosition" | "projectMember">>,
  requests: readonly RoleHolderLookupRequest[]
): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>();
  if (
    !requests.length ||
    typeof prisma.position?.findMany !== "function" ||
    typeof prisma.userPosition?.findMany !== "function" ||
    typeof prisma.user?.findMany !== "function"
  ) {
    return result;
  }

  const neededGlobalRoles = new Set<string>();
  const neededProjectRoles = new Set<string>();
  const neededProjectIds = new Set<string>();

  for (const req of requests) {
    const scope = req.scope ?? "any";
    for (const role of req.roleKeys) {
      if (scope !== "project" && GLOBAL_ROLE_SET.has(role)) {
        neededGlobalRoles.add(role);
      }
      if (scope !== "global" && req.projectId) {
        neededProjectRoles.add(role);
        neededProjectIds.add(req.projectId);
      }
    }
  }

  const allRoles = [...new Set([...neededGlobalRoles, ...neededProjectRoles])];
  if (!allRoles.length) return result;

  try {
    const rawPositions = await prisma.position.findMany({
      where: { key: { in: allRoles } },
      select: { id: true, key: true }
    });
    const positions = Array.isArray(rawPositions) ? rawPositions : [];
    const positionKeyById = new Map(positions.map((pos) => [pos.id, pos.key]));
    const positionIds = positions.map((pos) => pos.id);
    const projectIdList = [...neededProjectIds];

    const orFilters: Array<{ projectId: null } | { projectId: { in: string[] } }> = [];
    if (neededGlobalRoles.size > 0) orFilters.push({ projectId: null });
    if (projectIdList.length > 0 && neededProjectRoles.size > 0) {
      orFilters.push({ projectId: { in: projectIdList } });
    }

    const [rawUserPositions, rawProjectMembers] = await Promise.all([
      positionIds.length && orFilters.length
        ? prisma.userPosition.findMany({
            where: { positionId: { in: positionIds }, OR: orFilters },
            select: { userId: true, positionId: true, projectId: true }
          })
        : Promise.resolve([]),
      projectIdList.length &&
      neededProjectRoles.size > 0 &&
      typeof prisma.projectMember?.findMany === "function"
        ? prisma.projectMember.findMany({
            where: {
              projectId: { in: projectIdList },
              positionKey: { in: [...neededProjectRoles] }
            },
            select: { userId: true, projectId: true, positionKey: true }
          })
        : Promise.resolve([])
    ]);
    const userPositions = Array.isArray(rawUserPositions) ? rawUserPositions : [];
    const projectMembers = Array.isArray(rawProjectMembers) ? rawProjectMembers : [];

    const globalUsersByRole = new Map<string, Set<string>>();
    const projectUsersByKey = new Map<string, Set<string>>();
    for (const row of userPositions) {
      const role = positionKeyById.get(row.positionId);
      if (!role || !row.userId) continue;
      if (row.projectId === null) {
        if (GLOBAL_ROLE_SET.has(role)) addToSetMap(globalUsersByRole, role, row.userId);
      } else {
        addToSetMap(projectUsersByKey, `${row.projectId}\u0000${role}`, row.userId);
      }
    }
    for (const member of projectMembers) {
      if (!member.userId || !member.projectId || !member.positionKey) continue;
      addToSetMap(projectUsersByKey, `${member.projectId}\u0000${member.positionKey}`, member.userId);
    }

    const userIdsByKey = new Map<string, string[]>();
    const allUserIds = new Set<string>();
    for (const req of requests) {
      const scope = req.scope ?? "any";
      const ids = new Set<string>();
      for (const role of req.roleKeys) {
        if (scope !== "project") {
          for (const id of globalUsersByRole.get(role) ?? []) ids.add(id);
        }
        if (scope !== "global" && req.projectId) {
          for (const id of projectUsersByKey.get(`${req.projectId}\u0000${role}`) ?? []) ids.add(id);
        }
      }
      const list = [...ids];
      userIdsByKey.set(req.key, list);
      for (const id of list) allUserIds.add(id);
    }

    if (!allUserIds.size) {
      for (const req of requests) result.set(req.key, []);
      return result;
    }

    const rawUsers = await prisma.user.findMany({
      where: { id: { in: [...allUserIds] } },
      select: { id: true, name: true, isActive: true }
    });
    const users = Array.isArray(rawUsers) ? rawUsers : [];
    const activeNameById = new Map<string, string>();
    for (const user of users) {
      if ((user as { isActive?: boolean }).isActive === false) continue;
      const name = typeof user.name === "string" ? user.name.trim() : "";
      if (name) activeNameById.set(user.id, name);
    }

    for (const req of requests) {
      const ids = userIdsByKey.get(req.key) ?? [];
      const names = [
        ...new Set(ids.map((id) => activeNameById.get(id)).filter((n): n is string => Boolean(n)))
      ];
      result.set(req.key, names);
    }
  } catch (error) {
    if (prisma instanceof PrismaClient || !(error instanceof TypeError)) {
      throw error;
    }
  }

  return result;
}
