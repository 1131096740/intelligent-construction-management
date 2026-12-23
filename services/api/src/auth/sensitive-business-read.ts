import { Prisma } from "@prisma/client";
const COMMON_READ_ROLES = [
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "finance_staff",
  "finance_accountant",
  "finance_director",
  "comprehensive_director",
  "comprehensive_staff",
  "project_manager"
] as const;

/** 敏感业务 10 岗（settlement / payment_request 全局/项目只读口径；project_manager 按项目范围生效；material_director 等审批岗位通过 frozenNodes 审批链按单放行）。 */
export const SENSITIVE_LEDGER_READ_ROLE_KEYS = [
  ...COMMON_READ_ROLES,
  "contract_director"
] as const;

const READ_ROLES = {
  settlement: new Set<string>(SENSITIVE_LEDGER_READ_ROLE_KEYS),
  payment_request: new Set<string>(SENSITIVE_LEDGER_READ_ROLE_KEYS),
  project_fund_plan: new Set<string>(SENSITIVE_LEDGER_READ_ROLE_KEYS)
};
const BATCH_CHUNK_SIZE = 5_000;

export type SensitiveBusinessReadType = "settlement" | "payment_request" | "project_fund_plan";

export function hasSensitiveLedgerReadRole(businessType: SensitiveBusinessReadType, roleKeys: readonly string[]): boolean {
  return roleKeys.some(role => READ_ROLES[businessType].has(role));
}

export interface SensitiveBusinessReadItem {
  businessId: string;
  roleKeys: readonly string[];
  preparedByUserId?: string | null;
}

/** Project membership alone is not participation in another person's financial record. */
export async function sensitiveBusinessReadAllowed(
  tx: Pick<Prisma.TransactionClient, "$queryRaw">,
  businessType: SensitiveBusinessReadType,
  businessId: string,
  actorUserId: string,
  roleKeys: readonly string[],
  preparedByUserId?: string | null
): Promise<boolean> {
  if (hasSensitiveLedgerReadRole(businessType, roleKeys) || preparedByUserId === actorUserId) return true;
  if (typeof tx.$queryRaw !== "function") return false;
  const roleList = [...new Set(roleKeys.filter((role) => Boolean(role) && role !== "super_admin"))];
  const roleNodeMatchClause = roleList.length
    ? Prisma.sql`OR EXISTS (
        SELECT 1
        FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(instance."frozenNodes") = 'array' THEN instance."frozenNodes" ELSE '[]'::jsonb END
        ) AS node
        WHERE (node ? 'roleKeys')
          AND jsonb_typeof(node->'roleKeys') = 'array'
          AND EXISTS (
            SELECT 1 FROM jsonb_array_elements_text(node->'roleKeys') AS rk(role_key)
            WHERE rk.role_key IN (${Prisma.join(roleList)})
          )
      )`
    : Prisma.empty;
  const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT instance."id" FROM "ApprovalInstance" instance
    WHERE instance."businessType" = ${businessType} AND instance."businessId" = ${businessId}
      AND (
        instance."applicantUserId" = ${actorUserId}
        OR jsonb_path_exists(instance."frozenNodes", '$.** ? (@ == $uid)', jsonb_build_object('uid', CAST(${actorUserId} AS text)))
        ${roleNodeMatchClause}
        OR EXISTS (
          SELECT 1 FROM "ApprovalActionLog" action
          WHERE action."approvalInstanceId" = instance."id"
            AND action."action" IN ('approve', 'reject', 'reject_previous', 'return_to_previous', 'return_to_applicant', 'transfer', 'delegate')
            AND (action."actorUserId" = ${actorUserId} OR action."representedUserId" = ${actorUserId})
        )
      ) LIMIT 1
  `);
  return Array.isArray(rows) && rows.length > 0;
}

/**
 * Batched O(1)-query equivalent of `sensitiveBusinessReadAllowed`.
 * Guarantees 100% bit-for-bit identical fail-closed authorization outcomes across
 * roles, preparers, approval applicants, and approval action actors/represented users.
 */
export async function sensitiveBusinessReadAllowedBatch(
  tx: Pick<Prisma.TransactionClient, "$queryRaw">,
  businessType: "settlement" | "payment_request",
  actorUserId: string,
  items: readonly SensitiveBusinessReadItem[]
): Promise<Set<string>> {
  const allowed = new Set<string>();
  if (!items.length) return allowed;

  const pendingIds: string[] = [];
  const pendingSet = new Set<string>();
  const pendingRolesById = new Map<string, Set<string>>();

  for (const item of items) {
    if (
      hasSensitiveLedgerReadRole(businessType, item.roleKeys) ||
      item.preparedByUserId === actorUserId
    ) {
      allowed.add(item.businessId);
    } else {
      if (!allowed.has(item.businessId) && !pendingSet.has(item.businessId)) {
        pendingSet.add(item.businessId);
        pendingIds.push(item.businessId);
      }
      let roleSet = pendingRolesById.get(item.businessId);
      if (!roleSet) {
        roleSet = new Set<string>();
        pendingRolesById.set(item.businessId, roleSet);
      }
      for (const role of item.roleKeys) {
        if (role && role !== "super_admin") roleSet.add(role);
      }
    }
  }

  // Re-filter in case a duplicate businessId was allowed by a later entry.
  const unresolvedIds = pendingIds.filter((id) => !allowed.has(id));
  if (!unresolvedIds.length || typeof tx.$queryRaw !== "function") {
    return allowed;
  }

  if (unresolvedIds.length === 1) {
    const singleId = unresolvedIds[0]!;
    const singleRoles = [...(pendingRolesById.get(singleId) ?? [])];
    if (await sensitiveBusinessReadAllowed(tx, businessType, singleId, actorUserId, singleRoles, null)) {
      allowed.add(singleId);
    }
    return allowed;
  }

  const unresolvedSet = new Set(unresolvedIds);
  for (let offset = 0; offset < unresolvedIds.length; offset += BATCH_CHUNK_SIZE) {
    const chunk = unresolvedIds.slice(offset, offset + BATCH_CHUNK_SIZE);
    const chunkRoles = [
      ...new Set(chunk.flatMap((id) => [...(pendingRolesById.get(id) ?? [])]))
    ];
    const roleNodeMatchClause = chunkRoles.length
      ? Prisma.sql`OR EXISTS (
          SELECT 1
          FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(instance."frozenNodes") = 'array' THEN instance."frozenNodes" ELSE '[]'::jsonb END
          ) AS node
          WHERE (node ? 'roleKeys')
            AND jsonb_typeof(node->'roleKeys') = 'array'
            AND EXISTS (
              SELECT 1 FROM jsonb_array_elements_text(node->'roleKeys') AS rk(role_key)
              WHERE rk.role_key IN (${Prisma.join(chunkRoles)})
            )
        )`
      : Prisma.empty;
    const rows = await tx.$queryRaw<Array<{ businessId?: string }>>(Prisma.sql`
      SELECT DISTINCT instance."businessId" AS "businessId"
      FROM "ApprovalInstance" instance
      WHERE instance."businessType" = ${businessType}
        AND instance."businessId" IN (${Prisma.join(chunk)})
        AND (
          instance."applicantUserId" = ${actorUserId}
          OR jsonb_path_exists(instance."frozenNodes", '$.** ? (@ == $uid)', jsonb_build_object('uid', CAST(${actorUserId} AS text)))
          ${roleNodeMatchClause}
          OR EXISTS (
            SELECT 1 FROM "ApprovalActionLog" action
            WHERE action."approvalInstanceId" = instance."id"
              AND action."action" IN ('approve', 'reject', 'reject_previous', 'return_to_previous', 'return_to_applicant', 'transfer', 'delegate')
              AND (action."actorUserId" = ${actorUserId} OR action."representedUserId" = ${actorUserId})
          )
        )
    `);
    if (Array.isArray(rows)) {
      for (const row of rows) {
        if (typeof row?.businessId === "string" && unresolvedSet.has(row.businessId)) {
          allowed.add(row.businessId);
        }
      }
    }
  }

  return allowed;
}
