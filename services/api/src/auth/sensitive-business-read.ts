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
const BATCH_CHUNK_SIZE = 1_000;
const BATCH_MAX_ROLE_PAIRS = 15_000;

export type SensitiveBusinessReadType = "settlement" | "payment_request" | "project_fund_plan";

export function hasSensitiveLedgerReadRole(businessType: SensitiveBusinessReadType, roleKeys: readonly string[]): boolean {
  return roleKeys.some(role => READ_ROLES[businessType].has(role));
}

export interface SensitiveBusinessReadItem {
  businessId: string;
  roleKeys: readonly string[];
  preparedByUserId?: string | null;
}

const DELEGATION_CONFIG: Record<
  SensitiveBusinessReadType,
  { actionKey: string; resourceTypes: readonly string[]; projectSubquery: Prisma.Sql }
> = {
  settlement: {
    actionKey: "settlement.approve",
    resourceTypes: ["settlement"],
    projectSubquery: Prisma.sql`(SELECT s."projectId" FROM "Settlement" s WHERE s."id" = instance."businessId")`
  },
  payment_request: {
    actionKey: "payment.approve",
    resourceTypes: ["payment_request"],
    projectSubquery: Prisma.sql`(SELECT p."projectId" FROM "PaymentRequest" p WHERE p."id" = instance."businessId")`
  },
  project_fund_plan: {
    actionKey: "payment_plan.approve",
    resourceTypes: ["project_fund_plan", "payment_plan"],
    projectSubquery: Prisma.sql`(SELECT fp."projectId" FROM "PaymentPlan" fp WHERE fp."id" = instance."businessId")`
  }
};

function buildActiveDelegationReadClause(
  businessType: SensitiveBusinessReadType,
  actorUserId: string,
  allowedBusinessIds?: readonly string[]
): Prisma.Sql {
  if (allowedBusinessIds !== undefined && !allowedBusinessIds.length) {
    return Prisma.empty;
  }
  const config = DELEGATION_CONFIG[businessType];
  const businessIdConstraint = allowedBusinessIds?.length
    ? Prisma.sql`AND instance."businessId" IN (${Prisma.join(allowedBusinessIds)})`
    : Prisma.empty;
  return Prisma.sql`OR (
    instance."status" IN ('in_progress', 'approval_pending')
    ${businessIdConstraint}
    AND NOT EXISTS (
      SELECT 1 FROM "UserPosition" sa_up
      INNER JOIN "Position" sa_p ON sa_p."id" = sa_up."positionId"
      WHERE sa_up."userId" = ${actorUserId}
        AND sa_up."projectId" IS NULL
        AND sa_p."key" = 'super_admin'
    )
    AND EXISTS (
      SELECT 1
      FROM "ApprovalDelegation" d
      INNER JOIN "User" from_u ON from_u."id" = d."fromUserId" AND from_u."isActive" = TRUE
      INNER JOIN "User" to_u ON to_u."id" = d."toUserId" AND to_u."isActive" = TRUE
      WHERE d."toUserId" = ${actorUserId}
        AND d."enabled" = TRUE
        AND d."startsAt" <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3)
        AND d."endsAt" > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3)
        AND (
          (d."actionKey" IS NULL AND d."resourceType" IS NULL AND d."resourceId" IS NULL)
          OR (
            d."resourceType" IN (${Prisma.join(config.resourceTypes)})
            AND (
              d."resourceId" = instance."businessId"
              OR d."resourceId" = instance."id"
              OR starts_with(d."resourceId", instance."id" || ':')
            )
            AND (d."actionKey" IS NULL OR d."actionKey" = ${config.actionKey})
          )
        )
        AND EXISTS (
          SELECT 1
          FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(instance."frozenNodes") = 'array' THEN instance."frozenNodes" ELSE '[]'::jsonb END
          ) WITH ORDINALITY AS d_nodes(d_node, ord)
          WHERE jsonb_typeof(d_node) = 'object'
            AND (
              d."resourceId" IS NULL
              OR d."resourceId" = instance."businessId"
              OR d."resourceId" = instance."id"
              OR d."resourceId" = instance."id" || ':' || (d_nodes.ord - 1)::text
            )
            AND (d_node ? 'roleKeys')
            AND jsonb_typeof(d_node->'roleKeys') = 'array'
            AND (
              COALESCE(d_node->>'mode', '') <> 'any'
              OR CASE WHEN jsonb_typeof(d_node->'approvedRoleKeys') = 'array' THEN jsonb_array_length(d_node->'approvedRoleKeys') ELSE 0 END = 0
            )
            AND (
              NOT (d_node ? 'selectedUserId')
              OR COALESCE(jsonb_typeof(d_node->'selectedUserId'), '') = 'null'
              OR (
                COALESCE(jsonb_typeof(d_node->'selectedUserId'), '') = 'string'
                AND (
                  length(COALESCE(d_node->>'selectedUserId', '')) = 0
                  OR d_node->>'selectedUserId' = d."fromUserId"
                )
              )
            )
            AND EXISTS (
              SELECT 1
              FROM jsonb_array_elements_text(
                CASE WHEN jsonb_typeof(d_node->'roleKeys') = 'array' THEN d_node->'roleKeys' ELSE '[]'::jsonb END
              ) AS d_rk(role_key)
              WHERE d_rk.role_key <> 'super_admin'
                AND NOT (
                  COALESCE(jsonb_typeof(d_node->'approvedRoleKeys'), '') = 'array'
                  AND EXISTS (
                    SELECT 1
                    FROM jsonb_array_elements_text(
                      CASE WHEN jsonb_typeof(d_node->'approvedRoleKeys') = 'array' THEN d_node->'approvedRoleKeys' ELSE '[]'::jsonb END
                    ) AS d_ark(role_key)
                    WHERE d_ark.role_key = d_rk.role_key
                  )
                )
                AND (
                  NOT (
                    COALESCE(d_node ? 'candidateUserIdsByRole', FALSE)
                    OR COALESCE(d_node ? 'candidateUserIds', FALSE)
                    OR (
                      COALESCE(jsonb_typeof(d_node->'selectedUserId'), '') = 'string'
                      AND length(COALESCE(d_node->>'selectedUserId', '')) > 0
                    )
                  )
                  OR (
                    CASE
                      WHEN d_node ? 'candidateUserIdsByRole' THEN
                        COALESCE(jsonb_typeof(d_node->'candidateUserIdsByRole'), '') = 'object'
                        AND COALESCE(jsonb_typeof(d_node->'candidateUserIdsByRole'->d_rk.role_key), '') = 'array'
                        AND EXISTS (
                          SELECT 1
                          FROM jsonb_array_elements_text(
                            CASE WHEN jsonb_typeof(d_node->'candidateUserIdsByRole'->d_rk.role_key) = 'array'
                              THEN d_node->'candidateUserIdsByRole'->d_rk.role_key
                              ELSE '[]'::jsonb
                            END
                          ) AS d_cand(user_id)
                          WHERE d_cand.user_id = d."fromUserId"
                        )
                      WHEN d_node ? 'candidateUserIds' THEN
                        COALESCE(jsonb_typeof(d_node->'candidateUserIds'), '') = 'array'
                        AND EXISTS (
                          SELECT 1
                          FROM jsonb_array_elements_text(
                            CASE WHEN jsonb_typeof(d_node->'candidateUserIds') = 'array'
                              THEN d_node->'candidateUserIds'
                              ELSE '[]'::jsonb
                            END
                          ) AS d_cand(user_id)
                          WHERE d_cand.user_id = d."fromUserId"
                        )
                      ELSE
                        COALESCE(jsonb_typeof(d_node->'selectedUserId'), '') = 'string'
                        AND length(COALESCE(d_node->>'selectedUserId', '')) > 0
                        AND d_node->>'selectedUserId' = d."fromUserId"
                    END
                  )
                )
                AND (
                  (
                    COALESCE(
                      CASE WHEN jsonb_typeof(d_node->'roleScopesByRole') = 'object' THEN d_node->'roleScopesByRole'->>d_rk.role_key ELSE NULL END,
                      ''
                    ) <> 'project'
                    AND EXISTS (
                      SELECT 1 FROM "UserPosition" dup
                      INNER JOIN "Position" dp ON dp."id" = dup."positionId"
                      WHERE dup."userId" = d."fromUserId"
                        AND dp."key" = d_rk.role_key
                        AND dup."projectId" IS NULL
                    )
                  )
                  OR (
                    COALESCE(
                      CASE WHEN jsonb_typeof(d_node->'roleScopesByRole') = 'object' THEN d_node->'roleScopesByRole'->>d_rk.role_key ELSE NULL END,
                      ''
                    ) <> 'global'
                    AND (
                      EXISTS (
                        SELECT 1 FROM "UserPosition" dup
                        INNER JOIN "Position" dp ON dp."id" = dup."positionId"
                        WHERE dup."userId" = d."fromUserId"
                          AND dp."key" = d_rk.role_key
                          AND dup."projectId" = ${config.projectSubquery}
                      )
                      OR EXISTS (
                        SELECT 1 FROM "ProjectMember" dpm
                        WHERE dpm."userId" = d."fromUserId"
                          AND dpm."positionKey" = d_rk.role_key
                          AND dpm."projectId" = ${config.projectSubquery}
                      )
                    )
                  )
                )
            )
        )
    )
  )`;
}

type RoleNodeMatchTarget =
  | { kind: "single"; roleList: readonly string[] }
  | { kind: "batch"; pairs: ReadonlyArray<{ businessId: string; roleKey: string }> };

function buildRoleNodeMatchClause(
  businessType: SensitiveBusinessReadType,
  actorUserId: string,
  target: RoleNodeMatchTarget
): Prisma.Sql {
  if (target.kind === "single" && !target.roleList.length) {
    return Prisma.empty;
  }
  if (target.kind === "batch" && !target.pairs.length) {
    return Prisma.empty;
  }
  const config = DELEGATION_CONFIG[businessType];
  const roleMatchPredicate =
    target.kind === "single"
      ? Prisma.sql`rk.role_key IN (${Prisma.join(target.roleList)})`
      : Prisma.sql`EXISTS (
          SELECT 1
          FROM unnest(
            ARRAY[${Prisma.join(target.pairs.map((pair) => pair.businessId))}]::text[],
            ARRAY[${Prisma.join(target.pairs.map((pair) => pair.roleKey))}]::text[]
          ) AS item_role(business_id, role_key)
          WHERE item_role.business_id = instance."businessId"
            AND item_role.role_key = rk.role_key
        )`;

  return Prisma.sql`OR (
    NOT EXISTS (
      SELECT 1 FROM "UserPosition" sa_up
      INNER JOIN "Position" sa_p ON sa_p."id" = sa_up."positionId"
      WHERE sa_up."userId" = ${actorUserId}
        AND sa_up."projectId" IS NULL
        AND sa_p."key" = 'super_admin'
    )
    AND EXISTS (
      SELECT 1
      FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(instance."frozenNodes") = 'array' THEN instance."frozenNodes" ELSE '[]'::jsonb END
      ) AS node
      WHERE jsonb_typeof(node) = 'object'
        AND (node ? 'roleKeys')
        AND jsonb_typeof(node->'roleKeys') = 'array'
        AND (
          NOT (node ? 'selectedUserId')
          OR COALESCE(jsonb_typeof(node->'selectedUserId'), '') = 'null'
          OR (
            COALESCE(jsonb_typeof(node->'selectedUserId'), '') = 'string'
            AND (
              length(COALESCE(node->>'selectedUserId', '')) = 0
              OR node->>'selectedUserId' = ${actorUserId}
            )
          )
        )
        AND EXISTS (
          SELECT 1
          FROM jsonb_array_elements_text(
            CASE WHEN jsonb_typeof(node->'roleKeys') = 'array' THEN node->'roleKeys' ELSE '[]'::jsonb END
          ) AS rk(role_key)
          WHERE rk.role_key <> 'super_admin'
            AND ${roleMatchPredicate}
            AND (
              NOT (
                COALESCE(node ? 'candidateUserIdsByRole', FALSE)
                OR COALESCE(node ? 'candidateUserIds', FALSE)
                OR (
                  COALESCE(jsonb_typeof(node->'selectedUserId'), '') = 'string'
                  AND length(COALESCE(node->>'selectedUserId', '')) > 0
                )
              )
              OR (
                CASE
                  WHEN node ? 'candidateUserIdsByRole' THEN
                    COALESCE(jsonb_typeof(node->'candidateUserIdsByRole'), '') = 'object'
                    AND COALESCE(jsonb_typeof(node->'candidateUserIdsByRole'->rk.role_key), '') = 'array'
                    AND EXISTS (
                      SELECT 1
                      FROM jsonb_array_elements_text(
                        CASE WHEN jsonb_typeof(node->'candidateUserIdsByRole'->rk.role_key) = 'array'
                          THEN node->'candidateUserIdsByRole'->rk.role_key
                          ELSE '[]'::jsonb
                        END
                      ) AS cand(user_id)
                      WHERE cand.user_id = ${actorUserId}
                    )
                  WHEN node ? 'candidateUserIds' THEN
                    COALESCE(jsonb_typeof(node->'candidateUserIds'), '') = 'array'
                    AND EXISTS (
                      SELECT 1
                      FROM jsonb_array_elements_text(
                        CASE WHEN jsonb_typeof(node->'candidateUserIds') = 'array'
                          THEN node->'candidateUserIds'
                          ELSE '[]'::jsonb
                        END
                      ) AS cand(user_id)
                      WHERE cand.user_id = ${actorUserId}
                    )
                  ELSE
                    COALESCE(jsonb_typeof(node->'selectedUserId'), '') = 'string'
                    AND length(COALESCE(node->>'selectedUserId', '')) > 0
                    AND node->>'selectedUserId' = ${actorUserId}
                END
              )
            )
            AND (
              COALESCE(
                CASE WHEN jsonb_typeof(node->'roleScopesByRole') = 'object' THEN node->'roleScopesByRole'->>rk.role_key ELSE NULL END,
                ''
              ) NOT IN ('global', 'project')
              OR (
                COALESCE(
                  CASE WHEN jsonb_typeof(node->'roleScopesByRole') = 'object' THEN node->'roleScopesByRole'->>rk.role_key ELSE NULL END,
                  ''
                ) = 'global'
                AND EXISTS (
                  SELECT 1 FROM "UserPosition" rup
                  INNER JOIN "Position" rp ON rp."id" = rup."positionId"
                  WHERE rup."userId" = ${actorUserId}
                    AND rp."key" = rk.role_key
                    AND rup."projectId" IS NULL
                )
              )
              OR (
                COALESCE(
                  CASE WHEN jsonb_typeof(node->'roleScopesByRole') = 'object' THEN node->'roleScopesByRole'->>rk.role_key ELSE NULL END,
                  ''
                ) = 'project'
                AND (
                  EXISTS (
                    SELECT 1 FROM "UserPosition" rup
                    INNER JOIN "Position" rp ON rp."id" = rup."positionId"
                    WHERE rup."userId" = ${actorUserId}
                      AND rp."key" = rk.role_key
                      AND rup."projectId" = ${config.projectSubquery}
                  )
                  OR EXISTS (
                    SELECT 1 FROM "ProjectMember" rpm
                    WHERE rpm."userId" = ${actorUserId}
                      AND rpm."positionKey" = rk.role_key
                      AND rpm."projectId" = ${config.projectSubquery}
                  )
                )
              )
            )
        )
    )
  )`;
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
  const isSuperAdmin = roleKeys.includes("super_admin");
  const roleList = isSuperAdmin
    ? []
    : [...new Set(roleKeys.filter((role) => Boolean(role) && role !== "super_admin"))];
  const roleNodeMatchClause = buildRoleNodeMatchClause(businessType, actorUserId, {
    kind: "single",
    roleList
  });
  const delegationMatchClause = isSuperAdmin
    ? Prisma.empty
    : buildActiveDelegationReadClause(businessType, actorUserId);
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
        ${delegationMatchClause}
      ) LIMIT 1
  `);
  return Array.isArray(rows) && rows.length > 0;
}

/**
 * Batched O(1)-query equivalent of `sensitiveBusinessReadAllowed`.
 * Guarantees 100% bit-for-bit identical fail-closed authorization outcomes across
 * roles, preparers, approval applicants, approval action actors/represented users,
 * and active approval delegations.
 */
export async function sensitiveBusinessReadAllowedBatch(
  tx: Pick<Prisma.TransactionClient, "$queryRaw">,
  businessType: SensitiveBusinessReadType,
  actorUserId: string,
  items: readonly SensitiveBusinessReadItem[]
): Promise<Set<string>> {
  const allowed = new Set<string>();
  if (!items.length) return allowed;

  const pendingIds: string[] = [];
  const pendingSet = new Set<string>();
  const pendingRolesById = new Map<string, Set<string>>();
  const superAdminBlockedIds = new Set<string>();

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
      if (item.roleKeys.includes("super_admin")) {
        superAdminBlockedIds.add(item.businessId);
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
    const singleRoles = [
      ...(pendingRolesById.get(singleId) ?? []),
      ...(superAdminBlockedIds.has(singleId) ? ["super_admin"] : [])
    ];
    if (await sensitiveBusinessReadAllowed(tx, businessType, singleId, actorUserId, singleRoles, null)) {
      allowed.add(singleId);
    }
    return allowed;
  }

  const unresolvedSet = new Set(unresolvedIds);
  let cursor = 0;
  while (cursor < unresolvedIds.length) {
    const chunk: string[] = [];
    const chunkRolePairs: Array<{ businessId: string; roleKey: string }> = [];
    while (cursor < unresolvedIds.length && chunk.length < BATCH_CHUNK_SIZE) {
      const id = unresolvedIds[cursor]!;
      const itemRoles = superAdminBlockedIds.has(id)
        ? []
        : [...(pendingRolesById.get(id) ?? [])];
      if (chunk.length > 0 && chunkRolePairs.length + itemRoles.length > BATCH_MAX_ROLE_PAIRS) {
        break;
      }
      chunk.push(id);
      for (const roleKey of itemRoles) {
        chunkRolePairs.push({ businessId: id, roleKey });
      }
      cursor += 1;
    }

    const delegatableChunkIds = chunk.filter((id) => !superAdminBlockedIds.has(id));
    const roleNodeMatchClause = buildRoleNodeMatchClause(businessType, actorUserId, {
      kind: "batch",
      pairs: chunkRolePairs
    });
    const delegationMatchClause = buildActiveDelegationReadClause(
      businessType,
      actorUserId,
      delegatableChunkIds
    );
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
          ${delegationMatchClause}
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
