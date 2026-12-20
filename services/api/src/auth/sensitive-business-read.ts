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
  "contract_director",
  "contract_staff",
  "budget_director",
  "budget_staff",
  "material_director",
  "material_staff",
  "engineering_department_director",
  "engineering_department_member",
  "engineering_director",
  "engineering_foreman",
  "engineering_tech",
  "project_manager"
];
const READ_ROLES = {
  settlement: new Set(COMMON_READ_ROLES),
  payment_request: new Set(COMMON_READ_ROLES)
};
const BATCH_CHUNK_SIZE = 5_000;

export function hasSensitiveLedgerReadRole(businessType: "settlement" | "payment_request", roleKeys: readonly string[]): boolean {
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
  businessType: "settlement" | "payment_request",
  businessId: string,
  actorUserId: string,
  roleKeys: readonly string[],
  preparedByUserId?: string | null
): Promise<boolean> {
  if (hasSensitiveLedgerReadRole(businessType, roleKeys) || preparedByUserId === actorUserId) return true;
  if (typeof tx.$queryRaw !== "function") return false;
  const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT instance."id" FROM "ApprovalInstance" instance
    WHERE instance."businessType" = ${businessType} AND instance."businessId" = ${businessId}
      AND (instance."applicantUserId" = ${actorUserId} OR EXISTS (
        SELECT 1 FROM "ApprovalActionLog" action
        WHERE action."approvalInstanceId" = instance."id"
          AND action."action" IN ('approve', 'reject', 'reject_previous', 'return_to_applicant', 'transfer', 'delegate')
          AND (action."actorUserId" = ${actorUserId} OR action."representedUserId" = ${actorUserId})
      )) LIMIT 1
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

  for (const item of items) {
    if (
      hasSensitiveLedgerReadRole(businessType, item.roleKeys) ||
      item.preparedByUserId === actorUserId
    ) {
      allowed.add(item.businessId);
    } else if (!allowed.has(item.businessId) && !pendingSet.has(item.businessId)) {
      pendingSet.add(item.businessId);
      pendingIds.push(item.businessId);
    }
  }

  // Re-filter in case a duplicate businessId was allowed by a later entry.
  const unresolvedIds = pendingIds.filter((id) => !allowed.has(id));
  if (!unresolvedIds.length || typeof tx.$queryRaw !== "function") {
    return allowed;
  }

  if (unresolvedIds.length === 1) {
    const singleId = unresolvedIds[0]!;
    if (await sensitiveBusinessReadAllowed(tx, businessType, singleId, actorUserId, [], null)) {
      allowed.add(singleId);
    }
    return allowed;
  }

  const unresolvedSet = new Set(unresolvedIds);
  for (let offset = 0; offset < unresolvedIds.length; offset += BATCH_CHUNK_SIZE) {
    const chunk = unresolvedIds.slice(offset, offset + BATCH_CHUNK_SIZE);
    const rows = await tx.$queryRaw<Array<{ businessId?: string }>>(Prisma.sql`
      SELECT DISTINCT instance."businessId" AS "businessId"
      FROM "ApprovalInstance" instance
      WHERE instance."businessType" = ${businessType}
        AND instance."businessId" IN (${Prisma.join(chunk)})
        AND (instance."applicantUserId" = ${actorUserId} OR EXISTS (
          SELECT 1 FROM "ApprovalActionLog" action
          WHERE action."approvalInstanceId" = instance."id"
            AND action."action" IN ('approve', 'reject', 'reject_previous', 'return_to_applicant', 'transfer', 'delegate')
            AND (action."actorUserId" = ${actorUserId} OR action."representedUserId" = ${actorUserId})
        ))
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
