/**
 * 全站业务草稿可见性收口辅助工具。
 *
 * 规则：
 * 1. 除普通合同草稿与简易已签结算草稿保留 `contract_director`（合同部主管）督办特例外，
 *    全站所有业务模块的未提交草稿（含按模块定义归入草稿态的撤回/退回待修改草稿）
 *    一律仅创建人/经办人本人可见。
 * 2. 所有业务列表、详情、统计汇总中一律不授予 `super_admin` 查看他人草稿的直通豁免。
 */

export const DEFAULT_DRAFT_STATUSES = ["draft"] as const;

export interface DraftVisibilityWhereOptions {
  statusField?: string;
  draftStatuses?: readonly string[];
  ownerFields?: readonly string[];
}

export interface DraftReadCheckOptions {
  status: string | null | undefined;
  actorUserId: string | null | undefined;
  ownerUserIds: readonly (string | null | undefined)[];
  draftStatuses?: readonly string[];
  allowOverride?: boolean;
}

export function isDraftStatus(
  status: string | null | undefined,
  draftStatuses: readonly string[] = DEFAULT_DRAFT_STATUSES
): boolean {
  if (!status) {
    return false;
  }
  return draftStatuses.includes(status);
}

export function isDraftOwner(
  actorUserId: string | null | undefined,
  ownerUserIds: readonly (string | null | undefined)[]
): boolean {
  if (!actorUserId) {
    return false;
  }
  return ownerUserIds.some((ownerId) => Boolean(ownerId) && ownerId === actorUserId);
}

/**
 * 仅允许合同部主管（`contract_director`）在普通合同草稿 / 简易已签结算草稿场景督办查看；
 * 严格不包含 `super_admin`。
 */
export function canReadContractDraftAsDirector(
  roleKeys: readonly string[]
): boolean {
  return roleKeys.includes("contract_director");
}

/**
 * 校验当前账号是否可读取某条记录（仅在记录处于草稿态时执行创建人隔离）。
 */
export function canReadDraftRecord(options: DraftReadCheckOptions): boolean {
  const {
    status,
    actorUserId,
    ownerUserIds,
    draftStatuses = DEFAULT_DRAFT_STATUSES,
    allowOverride = false
  } = options;
  if (!isDraftStatus(status, draftStatuses)) {
    return true;
  }
  if (allowOverride) {
    return true;
  }
  return isDraftOwner(actorUserId, ownerUserIds);
}

/**
 * 在内存中过滤列表记录，剔除非本人创建的草稿记录。
 */
export function filterVisibleDraftRecords<T>(
  records: readonly T[],
  options: {
    actorUserId: string | null | undefined;
    getStatus: (record: T) => string | null | undefined;
    getOwnerUserIds: (record: T) => readonly (string | null | undefined)[];
    draftStatuses?: readonly string[];
    allowOverride?: boolean;
  }
): T[] {
  const {
    actorUserId,
    getStatus,
    getOwnerUserIds,
    draftStatuses = DEFAULT_DRAFT_STATUSES,
    allowOverride = false
  } = options;
  return records.filter((record) =>
    canReadDraftRecord({
      status: getStatus(record),
      actorUserId,
      ownerUserIds: getOwnerUserIds(record),
      draftStatuses,
      allowOverride
    })
  );
}

/**
 * 构造 Prisma `where` 条件：非草稿放行，草稿仅匹配任一 `ownerFields === actorUserId`。
 */
export function draftOwnerOnlyWhere(
  actorUserId: string,
  options: DraftVisibilityWhereOptions = {}
): Record<string, unknown> {
  const statusField = options.statusField ?? "status";
  const draftStatuses = options.draftStatuses?.length
    ? options.draftStatuses
    : DEFAULT_DRAFT_STATUSES;
  const ownerFields = options.ownerFields?.length
    ? options.ownerFields
    : ["createdByUserId"];

  const nonDraftClause =
    draftStatuses.length === 1
      ? { [statusField]: { not: draftStatuses[0] } }
      : { [statusField]: { notIn: [...draftStatuses] } };

  const ownerClauses = ownerFields.map((field) => ({
    [field]: actorUserId
  }));

  return {
    OR: [nonDraftClause, ...ownerClauses]
  };
}

/**
 * 将草稿隔离条件安全合并到已有 Prisma `where`（通过 `AND` 避免覆盖已有 `OR` 或 `status` 筛选）。
 */
export function withDraftOwnerOnlyWhere<T extends Record<string, unknown>>(
  baseWhere: T,
  actorUserId: string,
  options: DraftVisibilityWhereOptions = {}
): T & { AND: Record<string, unknown>[] } {
  const clause = draftOwnerOnlyWhere(actorUserId, options);
  const existingAnd = baseWhere.AND;
  const nextAnd = Array.isArray(existingAnd)
    ? [...existingAnd, clause]
    : existingAnd
      ? [existingAnd as Record<string, unknown>, clause]
      : [clause];
  return {
    ...baseWhere,
    AND: nextAnd
  };
}
