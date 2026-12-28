import { Prisma } from "@prisma/client";
import {
  CONTRACT_DRAFT_PRIVATE_READ_ROLES,
  resolveEffectiveRoleKeys,
  type RoleKey
} from "@jiangkong/shared-domain";
import { resolveApprovalReviewOnFrozenNode } from "../approval/approval-node-access";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import {
  sensitiveBusinessReadAllowed,
  sensitiveBusinessReadAllowedBatch
} from "../auth/sensitive-business-read";
import { PrismaService } from "../database/prisma.service";
import { canReadGeneralProcurement } from "../general-procurement/general-procurement-access";
import { generalRequestCanRead } from "../general-procurement/general-procurement-request-access";
import { SpotProcurementAccessService } from "../spot-procurement/spot-procurement-access.service";

export interface ActorRoleScopes {
  globalRoleKeys: RoleKey[];
  projectRoleKeys: RoleKey[];
  effectiveRoleKeys: RoleKey[];
  isGlobalSuperAdmin: boolean;
}

const CONTRACT_FULL_NON_ADMIN_ROLES = new Set<RoleKey>([
  "chairman",
  "general_manager",
  "deputy_general_manager",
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
  "finance_director",
  "finance_staff",
  "finance_accountant",
  "comprehensive_director",
  "comprehensive_staff",
  "project_manager"
]);

const EXPENSE_GLOBAL_OVERSIGHT_ROLES = new Set<RoleKey>([
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "finance_director",
  "finance_accountant",
  "finance_staff",
  "comprehensive_director"
]);

const EXPENSE_PROJECT_OVERSIGHT_ROLES = new Set<RoleKey>([
  "project_manager",
  "finance_director",
  "finance_accountant",
  "finance_staff",
  "comprehensive_director"
]);

const SPOT_PROCUREMENT_GLOBAL_OVERSIGHT_ROLES = new Set<RoleKey>([
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "finance_director",
  "finance_accountant",
  "finance_staff",
  "comprehensive_director",
  "material_director"
]);

const SPOT_PAYMENT_GLOBAL_OVERSIGHT_ROLES = new Set<RoleKey>([
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "finance_director",
  "finance_accountant",
  "comprehensive_director",
  "material_director"
]);

const SPOT_PAYMENT_PROJECT_OVERSIGHT_ROLES = new Set<RoleKey>([
  "material_director",
  "comprehensive_director",
  "project_manager",
  "finance_director"
]);

const SPOT_PAYMENT_EXECUTOR_STATUSES = new Set([
  "approved_pending_payment",
  "partially_paid",
  "paid",
  "settled"
]);

const INVOICE_GLOBAL_READ_ROLES = new Set<RoleKey>([
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "finance_director",
  "finance_accountant",
  "finance_staff",
  "comprehensive_director"
]);

const INVOICE_PROJECT_READ_ROLES = new Set<RoleKey>([
  "project_manager",
  "finance_director",
  "finance_accountant",
  "finance_staff",
  "comprehensive_director",
  "contract_director"
]);

/**
 * Loads global and project-scoped role keys for an actor, guaranteeing that
 * `super_admin` is strictly global-only and never honored via `projectRoleKeys`.
 */
export async function loadActorRoleScopes(
  visibility: ProjectVisibilityService,
  actorUserId: string,
  projectId: string | null | undefined,
  cache?: Map<string, ActorRoleScopes>
): Promise<ActorRoleScopes> {
  const normalizedProjectId = projectId?.trim() || "";
  const cacheKey = `${actorUserId}\u0000${normalizedProjectId}`;
  const cached = cache?.get(cacheKey);
  if (cached) return cached;

  let rawGlobal: RoleKey[] = [];
  let rawProject: RoleKey[] = [];
  if (typeof visibility.effectiveRoleScopes === "function") {
    const raw = await visibility.effectiveRoleScopes(actorUserId, normalizedProjectId);
    rawGlobal = Array.isArray(raw?.globalRoleKeys) ? [...raw.globalRoleKeys] : [];
    rawProject = normalizedProjectId && Array.isArray(raw?.projectRoleKeys)
      ? raw.projectRoleKeys.filter((role) => role !== "super_admin")
      : [];
  }

  const effectiveRoleKeys = resolveEffectiveRoleKeys(rawGlobal, rawProject);
  const scopes: ActorRoleScopes = {
    globalRoleKeys: rawGlobal,
    projectRoleKeys: rawProject,
    effectiveRoleKeys,
    isGlobalSuperAdmin: rawGlobal.includes("super_admin")
  };
  cache?.set(cacheKey, scopes);
  return scopes;
}

export async function hasActiveApprovalReviewerAccess(
  prisma: PrismaService,
  businessType: string,
  businessId: string,
  actorUserId: string,
  scopes: ActorRoleScopes
): Promise<boolean> {
  const approvalClient = (prisma as unknown as {
    approvalInstance?: {
      findMany?: (args: {
        where: { businessType: string; businessId: string; status: { in: string[] } };
        select: { id: true; applicantUserId: true; frozenNodes: true; currentNodeIndex: true };
        take: number;
      }) => Promise<Array<{
        id: string;
        applicantUserId: string;
        frozenNodes: unknown;
        currentNodeIndex: number;
      }>>;
    };
  }).approvalInstance;
  if (typeof approvalClient?.findMany !== "function") {
    return false;
  }

  const instances = await approvalClient.findMany({
    where: { businessType, businessId, status: { in: ["in_progress", "approval_pending"] } },
    select: { id: true, applicantUserId: true, frozenNodes: true, currentNodeIndex: true },
    take: 4
  });
  if (!Array.isArray(instances) || !instances.length) return false;

  for (const instance of instances) {
    const review = resolveApprovalReviewOnFrozenNode(
      instance.frozenNodes,
      instance.currentNodeIndex,
      scopes.effectiveRoleKeys,
      actorUserId,
      instance.applicantUserId,
      false,
      false,
      { globalRoleKeys: scopes.globalRoleKeys, projectRoleKeys: scopes.projectRoleKeys }
    );
    if (review.access.canAct) return true;
  }
  return false;
}

export async function hasApprovalParticipationHistory(
  prisma: PrismaService,
  businessType: string,
  businessIds: readonly string[],
  actorUserId: string
): Promise<Set<string>> {
  const result = new Set<string>();
  const ids = [...new Set(businessIds.filter(Boolean))];
  if (!ids.length) return result;

  if (typeof (prisma as unknown as { $queryRaw?: unknown }).$queryRaw === "function") {
    const rows = await prisma.$queryRaw<Array<{ businessId?: string }>>(Prisma.sql`
      SELECT DISTINCT instance."businessId" AS "businessId"
      FROM "ApprovalInstance" instance
      WHERE instance."businessType" = ${businessType}
        AND instance."businessId" IN (${Prisma.join(ids)})
        AND (
          instance."applicantUserId" = ${actorUserId}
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
        if (typeof row?.businessId === "string") result.add(row.businessId);
      }
    }
  }
  return result;
}

export async function loadLatestApprovalMetaByBusinessIds(
  prisma: PrismaService,
  businessType: string,
  businessIds: readonly string[]
): Promise<Map<string, { applicantUserId: string | null }>> {
  const result = new Map<string, { applicantUserId: string | null }>();
  const ids = [...new Set(businessIds.filter(Boolean))];
  if (!ids.length) return result;

  const approvalClient = (prisma as unknown as {
    approvalInstance?: {
      findMany?: (args: {
        where: { businessType: string; businessId: { in: string[] } };
        orderBy: Array<{ createdAt: "desc" } | { id: "desc" }>;
        select: { businessId: true; applicantUserId: true };
      }) => Promise<Array<{ businessId?: string | null; applicantUserId?: string | null }>>;
      findFirst?: (args: {
        where: { businessType: string; businessId: string };
        orderBy: Array<{ createdAt: "desc" } | { id: "desc" }>;
        select: { id: true; applicantUserId: true };
      }) => Promise<{ id?: string; applicantUserId?: string | null } | null>;
    };
  }).approvalInstance;

  if (typeof approvalClient?.findMany === "function") {
    const rows = await approvalClient.findMany({
      where: { businessType, businessId: { in: ids } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { businessId: true, applicantUserId: true }
    });
    if (Array.isArray(rows)) {
      for (const row of rows) {
        const key = typeof row?.businessId === "string" ? row.businessId : ids.length === 1 ? ids[0] : null;
        if (key && !result.has(key)) {
          result.set(key, {
            applicantUserId: typeof row?.applicantUserId === "string" ? row.applicantUserId : null
          });
        }
      }
    }
    return result;
  }

  if (typeof approvalClient?.findFirst === "function") {
    await Promise.all(
      ids.map(async (businessId) => {
        const row = await approvalClient.findFirst!({
          where: { businessType, businessId },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          select: { id: true, applicantUserId: true }
        });
        if (row) {
          result.set(businessId, {
            applicantUserId: typeof row.applicantUserId === "string" ? row.applicantUserId : null
          });
        }
      })
    );
  }
  return result;
}

export async function hasAnyApprovalInstance(
  prisma: PrismaService,
  businessType: string,
  businessId: string
): Promise<boolean> {
  const map = await loadLatestApprovalMetaByBusinessIds(prisma, businessType, [businessId]);
  return map.has(businessId);
}

async function loadPaymentPlanOwnersById(
  prisma: PrismaService,
  planIds: readonly string[]
): Promise<Map<string, Set<string>>> {
  const owners = new Map<string, Set<string>>();
  const ids = [...new Set(planIds.filter(Boolean))];
  if (!ids.length) return owners;

  const planClient = (prisma as unknown as {
    paymentPlan?: {
      findMany?: (args: {
        where: { id: { in: string[] } };
        select: { id: true; createdByUserId: true; submittedByUserId: true };
      }) => Promise<Array<{ id: string; createdByUserId?: string | null; submittedByUserId?: string | null }>>;
      findUnique?: (args: {
        where: { id: string };
        select: { id: true; createdByUserId: true; submittedByUserId: true };
      }) => Promise<{ id: string; createdByUserId?: string | null; submittedByUserId?: string | null } | null>;
    };
  }).paymentPlan;

  const recordOwner = (row: { id: string; createdByUserId?: string | null; submittedByUserId?: string | null }) => {
    const set = new Set<string>();
    if (row.createdByUserId) set.add(row.createdByUserId);
    if (row.submittedByUserId) set.add(row.submittedByUserId);
    owners.set(row.id, set);
  };

  if (typeof planClient?.findMany === "function") {
    const rows = await planClient.findMany({
      where: { id: { in: ids } },
      select: { id: true, createdByUserId: true, submittedByUserId: true }
    });
    for (const row of rows ?? []) {
      if (row?.id) recordOwner(row);
    }
    return owners;
  }

  if (typeof planClient?.findUnique === "function") {
    await Promise.all(
      ids.map(async (id) => {
        const row = await planClient.findUnique!({
          where: { id },
          select: { id: true, createdByUserId: true, submittedByUserId: true }
        });
        if (row?.id) recordOwner(row);
      })
    );
  }
  return owners;
}

export async function canReadPaymentRequestRecord(
  prisma: PrismaService,
  visibility: ProjectVisibilityService,
  payment: {
    id: string;
    projectId: string;
    status: string;
    abandonedByUserId?: string | null;
    paymentPlanId?: string | null;
  },
  actorUserId: string,
  visibleProjectSet: ReadonlySet<string>,
  scopeCache?: Map<string, ActorRoleScopes>
): Promise<boolean> {
  if (payment.status === "draft" || payment.status === "abandoned") {
    const approvalMeta = await loadLatestApprovalMetaByBusinessIds(
      prisma,
      "payment_request",
      [payment.id]
    );
    const latestApproval = approvalMeta.get(payment.id);
    if (payment.status === "draft") {
      if (!visibleProjectSet.has(payment.projectId)) return false;
      if (latestApproval?.applicantUserId === actorUserId) return true;
      if (!latestApproval && payment.paymentPlanId) {
        const planOwners = await loadPaymentPlanOwnersById(prisma, [payment.paymentPlanId]);
        if (planOwners.get(payment.paymentPlanId)?.has(actorUserId)) return true;
      }
      return false;
    }
    // Never-submitted abandoned payment draft is strictly owner-only (no oversight or super_admin bypass).
    if (!latestApproval) {
      if (!visibleProjectSet.has(payment.projectId)) return false;
      if (payment.abandonedByUserId === actorUserId) return true;
      if (payment.paymentPlanId) {
        const planOwners = await loadPaymentPlanOwnersById(prisma, [payment.paymentPlanId]);
        if (planOwners.get(payment.paymentPlanId)?.has(actorUserId)) return true;
      }
      return false;
    }
  }

  const scopes = await loadActorRoleScopes(visibility, actorUserId, payment.projectId, scopeCache);
  const canActCurrent = await hasActiveApprovalReviewerAccess(
    prisma,
    "payment_request",
    payment.id,
    actorUserId,
    scopes
  );
  const sensitiveAllowed =
    canActCurrent ||
    (await sensitiveBusinessReadAllowed(
      prisma,
      "payment_request",
      payment.id,
      actorUserId,
      scopes.effectiveRoleKeys
    ));
  if (!sensitiveAllowed) return false;

  const ledgerVisible = visibleProjectSet.has(payment.projectId);
  const currentApprovalActor = payment.status === "approval_pending" && canActCurrent;
  return ledgerVisible || currentApprovalActor;
}

export async function filterReadablePaymentRequestIds(
  prisma: PrismaService,
  visibility: ProjectVisibilityService,
  payments: ReadonlyArray<{
    id: string;
    projectId: string;
    status: string;
    abandonedByUserId?: string | null;
    paymentPlanId?: string | null;
  }>,
  actorUserId: string,
  visibleProjectSet: ReadonlySet<string>,
  scopeCache?: Map<string, ActorRoleScopes>
): Promise<Set<string>> {
  const visiblePayments = payments.filter((p) => visibleProjectSet.has(p.projectId));
  if (!visiblePayments.length) return new Set();

  const draftOrAbandoned = visiblePayments.filter(
    (p) => p.status === "draft" || p.status === "abandoned"
  );
  const approvalMetaById = draftOrAbandoned.length
    ? await loadLatestApprovalMetaByBusinessIds(
        prisma,
        "payment_request",
        draftOrAbandoned.map((p) => p.id)
      )
    : new Map<string, { applicantUserId: string | null }>();
  const neededPlanIds = draftOrAbandoned
    .filter((p) => !approvalMetaById.has(p.id) && Boolean(p.paymentPlanId))
    .map((p) => p.paymentPlanId!);
  const planOwnersById = neededPlanIds.length
    ? await loadPaymentPlanOwnersById(prisma, neededPlanIds)
    : new Map<string, Set<string>>();

  const ownerAllowed = new Set<string>();
  const batchEligible: typeof visiblePayments = [];
  for (const payment of visiblePayments) {
    if (payment.status === "draft") {
      const latestApproval = approvalMetaById.get(payment.id);
      const isDraftOwner =
        latestApproval?.applicantUserId === actorUserId ||
        (!latestApproval &&
          Boolean(payment.paymentPlanId) &&
          planOwnersById.get(payment.paymentPlanId!)?.has(actorUserId) === true);
      if (isDraftOwner) ownerAllowed.add(payment.id);
      continue;
    }
    if (payment.status === "abandoned" && !approvalMetaById.has(payment.id)) {
      const isOwner =
        payment.abandonedByUserId === actorUserId ||
        (Boolean(payment.paymentPlanId) &&
          planOwnersById.get(payment.paymentPlanId!)?.has(actorUserId) === true);
      if (isOwner) ownerAllowed.add(payment.id);
      continue;
    }
    batchEligible.push(payment);
  }

  if (!batchEligible.length) {
    return ownerAllowed;
  }

  const items = await Promise.all(
    batchEligible.map(async (p) => {
      const scopes = await loadActorRoleScopes(visibility, actorUserId, p.projectId, scopeCache);
      return {
        businessId: p.id,
        roleKeys: scopes.effectiveRoleKeys
      };
    })
  );

  const allowed = await sensitiveBusinessReadAllowedBatch(
    prisma,
    "payment_request",
    actorUserId,
    items
  );
  for (const id of ownerAllowed) {
    allowed.add(id);
  }
  return allowed;
}

export async function canReadSettlementRecord(
  prisma: PrismaService,
  visibility: ProjectVisibilityService,
  settlement: { id: string; projectId: string; status?: string; preparedByUserId?: string | null },
  actorUserId: string,
  visibleProjectSet: ReadonlySet<string>,
  scopeCache?: Map<string, ActorRoleScopes>
): Promise<boolean> {
  if (!visibleProjectSet.has(settlement.projectId)) return false;
  if (settlement.status === "draft") {
    if (settlement.preparedByUserId) {
      return settlement.preparedByUserId === actorUserId;
    }
    const approvalMeta = await loadLatestApprovalMetaByBusinessIds(prisma, "settlement", [
      settlement.id
    ]);
    return approvalMeta.get(settlement.id)?.applicantUserId === actorUserId;
  }
  if (settlement.status === "abandoned") {
    const approvalMeta = await loadLatestApprovalMetaByBusinessIds(prisma, "settlement", [
      settlement.id
    ]);
    if (!approvalMeta.has(settlement.id)) {
      return Boolean(settlement.preparedByUserId && settlement.preparedByUserId === actorUserId);
    }
  }
  const scopes = await loadActorRoleScopes(visibility, actorUserId, settlement.projectId, scopeCache);
  if (
    await sensitiveBusinessReadAllowed(
      prisma,
      "settlement",
      settlement.id,
      actorUserId,
      scopes.effectiveRoleKeys,
      settlement.preparedByUserId
    )
  ) {
    return true;
  }
  return hasActiveApprovalReviewerAccess(prisma, "settlement", settlement.id, actorUserId, scopes);
}

export function canReadContractVersionDraft(
  version: { status: string; firstSubmittedAt?: Date | null },
  ownerUserId: string | null | undefined,
  actorUserId: string,
  scopes: ActorRoleScopes
): boolean {
  if (version.status !== "draft" || version.firstSubmittedAt) {
    return true;
  }
  if (ownerUserId === actorUserId) {
    return true;
  }
  return scopes.effectiveRoleKeys.some(
    (role) => role !== "super_admin" && CONTRACT_DRAFT_PRIVATE_READ_ROLES.has(role)
  );
}

export async function canReadContractFullRecord(
  prisma: PrismaService,
  visibility: ProjectVisibilityService,
  contract: {
    id: string;
    projectId: string;
    ownerUserId?: string | null;
    contractTypeKey?: string | null;
  },
  versions: ReadonlyArray<{ id: string; status: string }>,
  actorUserId: string,
  visibleProjectSet: ReadonlySet<string>,
  scopeCache?: Map<string, ActorRoleScopes>
): Promise<{ allowed: boolean; scopes: ActorRoleScopes }> {
  const scopes = await loadActorRoleScopes(visibility, actorUserId, contract.projectId, scopeCache);
  if (!visibleProjectSet.has(contract.projectId)) {
    return { allowed: false, scopes };
  }
  if (contract.ownerUserId === actorUserId) {
    return { allowed: true, scopes };
  }
  if (scopes.effectiveRoleKeys.some((role) => CONTRACT_FULL_NON_ADMIN_ROLES.has(role))) {
    return { allowed: true, scopes };
  }
  if (
    scopes.effectiveRoleKeys.includes("material_director") &&
    ["material_purchase", "equipment_rental"].includes(contract.contractTypeKey ?? "")
  ) {
    return { allowed: true, scopes };
  }

  const versionIds = versions.map((v) => v.id);
  if (versionIds.length) {
    const participated = await hasApprovalParticipationHistory(
      prisma,
      "contract_version",
      versionIds,
      actorUserId
    );
    if (participated.size > 0) {
      return { allowed: true, scopes };
    }
    for (const version of versions) {
      if (
        version.status === "in_approval" &&
        (await hasActiveApprovalReviewerAccess(prisma, "contract_version", version.id, actorUserId, scopes))
      ) {
        return { allowed: true, scopes };
      }
    }
  }

  return { allowed: false, scopes };
}

export async function canReadExpenseClaimRecord(
  prisma: PrismaService,
  visibility: ProjectVisibilityService,
  claim: {
    id: string;
    projectId: string | null;
    status: string;
    submittedAt?: Date | null;
    approvalInstanceId?: string | null;
    applicantUserId?: string | null;
    handledByUserId?: string | null;
    generalProcurementId?: string | null;
    linkedProcurementKind?: string | null;
    spotProcurementId?: string | null;
  },
  actorUserId: string,
  visibleProjectSet: ReadonlySet<string>,
  scopeCache?: Map<string, ActorRoleScopes>
): Promise<boolean> {
  const scopes = await loadActorRoleScopes(visibility, actorUserId, claim.projectId, scopeCache);
  const draftOwnerId = claim.handledByUserId ?? claim.applicantUserId;
  if (claim.status === "draft") {
    return draftOwnerId === actorUserId;
  }
  if (claim.status === "abandoned") {
    const isNeverSubmitted =
      !claim.submittedAt &&
      !claim.approvalInstanceId &&
      !(await hasAnyApprovalInstance(prisma, "expense_claim", claim.id));
    if (isNeverSubmitted) {
      return draftOwnerId === actorUserId;
    }
  }

  const isOwner = claim.applicantUserId === actorUserId || claim.handledByUserId === actorUserId;

  if (claim.projectId && !visibleProjectSet.has(claim.projectId) && !scopes.isGlobalSuperAdmin && !isOwner) {
    return false;
  }

  if (isOwner || scopes.isGlobalSuperAdmin) {
    return true;
  }

  const hasGlobalOversight = scopes.globalRoleKeys.some(
    (role) =>
      EXPENSE_GLOBAL_OVERSIGHT_ROLES.has(role) ||
      (Boolean(claim.generalProcurementId || claim.linkedProcurementKind || claim.spotProcurementId) && role === "comprehensive_staff") ||
      ((claim.linkedProcurementKind === "spot_material" || Boolean(claim.spotProcurementId)) &&
        (role === "material_director" || role === "material_staff"))
  );
  if (hasGlobalOversight) {
    return true;
  }

  if (claim.projectId && visibleProjectSet.has(claim.projectId)) {
    const hasProjectOversight = scopes.projectRoleKeys.some(
      (role) =>
        EXPENSE_PROJECT_OVERSIGHT_ROLES.has(role) ||
        (Boolean(claim.generalProcurementId || claim.linkedProcurementKind || claim.spotProcurementId) && role === "comprehensive_staff") ||
        ((claim.linkedProcurementKind === "spot_material" || Boolean(claim.spotProcurementId)) &&
          (role === "material_director" || role === "material_staff"))
    );
    if (hasProjectOversight) {
      return true;
    }
  }

  if (await hasActiveApprovalReviewerAccess(prisma, "expense_claim", claim.id, actorUserId, scopes)) {
    return true;
  }

  const history = await hasApprovalParticipationHistory(prisma, "expense_claim", [claim.id], actorUserId);
  return history.has(claim.id);
}

export async function canReadGeneralProcurementRecord(
  prisma: PrismaService,
  visibility: ProjectVisibilityService,
  procurement: {
    id: string;
    projectId: string | null;
    status: string;
    applicantUserId: string;
    requestProtocolVersion?: number | null;
  },
  actorUserId: string,
  visibleProjectSet: ReadonlySet<string>,
  scopeCache?: Map<string, ActorRoleScopes>
): Promise<boolean> {
  const scopes = await loadActorRoleScopes(visibility, actorUserId, procurement.projectId, scopeCache);
  const isOwner = procurement.applicantUserId === actorUserId;

  // Private drafts and returned editable drafts are strictly restricted to the owner (no super_admin bypass).
  if (procurement.status === "draft" || procurement.status === "returned") {
    return isOwner;
  }

  if (procurement.projectId && !visibleProjectSet.has(procurement.projectId) && !scopes.isGlobalSuperAdmin && !isOwner) {
    return false;
  }

  if (isOwner || scopes.isGlobalSuperAdmin) {
    return true;
  }

  const actor = {
    id: actorUserId,
    name: "",
    isActive: true,
    globalRoleKeys: scopes.globalRoleKeys,
    projectRoleKeys: procurement.projectId ? scopes.projectRoleKeys : []
  };

  if (procurement.requestProtocolVersion === 2) {
    if (generalRequestCanRead({ applicantUserId: procurement.applicantUserId, status: procurement.status }, actor)) {
      return true;
    }
  } else if (canReadGeneralProcurement({ applicantUserId: procurement.applicantUserId, status: procurement.status }, actor)) {
    return true;
  }

  if (await hasActiveApprovalReviewerAccess(prisma, "general_procurement", procurement.id, actorUserId, scopes)) {
    return true;
  }

  const history = await hasApprovalParticipationHistory(
    prisma,
    "general_procurement",
    [procurement.id],
    actorUserId
  );
  return history.has(procurement.id);
}

export async function canReadSpotProcurementRecord(
  prisma: PrismaService,
  visibility: ProjectVisibilityService,
  procurement: {
    id: string;
    projectId: string;
    status: string;
    applicantUserId?: string | null;
    handlerUserId?: string | null;
    currentVersionId?: string | null;
    submittedAt?: Date | null;
  },
  actorUserId: string,
  visibleProjectSet: ReadonlySet<string>,
  spotAccess?: SpotProcurementAccessService,
  scopeCache?: Map<string, ActorRoleScopes>
): Promise<boolean> {
  if (!visibleProjectSet.has(procurement.projectId)) return false;
  const isOwner =
    procurement.applicantUserId === actorUserId ||
    procurement.handlerUserId === actorUserId;
  if (procurement.status === "draft") {
    return isOwner;
  }
  if (procurement.status === "abandoned") {
    const targetApprovalId = procurement.currentVersionId ?? procurement.id;
    const isNeverSubmitted =
      !procurement.submittedAt &&
      !(await hasAnyApprovalInstance(prisma, "spot_procurement_version", targetApprovalId));
    if (isNeverSubmitted) {
      return isOwner;
    }
  }
  if (spotAccess) {
    const allowed = await spotAccess.accessibleProcurementIds([procurement.id], actorUserId);
    return allowed.has(procurement.id);
  }

  const scopes = await loadActorRoleScopes(visibility, actorUserId, procurement.projectId, scopeCache);
  if (isOwner || scopes.isGlobalSuperAdmin) {
    return true;
  }

  if (scopes.globalRoleKeys.some((role) => SPOT_PROCUREMENT_GLOBAL_OVERSIGHT_ROLES.has(role))) {
    return true;
  }
  if (
    scopes.projectRoleKeys.some((role) =>
      ["material_director", "project_manager", "comprehensive_director", "finance_director", "finance_accountant", "finance_staff"].includes(role)
    )
  ) {
    return true;
  }
  const targetApprovalId = procurement.currentVersionId ?? procurement.id;
  if (await hasActiveApprovalReviewerAccess(prisma, "spot_procurement_version", targetApprovalId, actorUserId, scopes)) {
    return true;
  }
  const history = await hasApprovalParticipationHistory(
    prisma,
    "spot_procurement_version",
    [targetApprovalId],
    actorUserId
  );
  return history.has(targetApprovalId);
}

export async function filterReadableSpotPaymentIds(
  prisma: PrismaService,
  visibility: ProjectVisibilityService,
  payments: ReadonlyArray<{
    id: string;
    projectId: string;
    status: string;
    handlerUserId?: string | null;
    submittedAt?: Date | null;
  }>,
  actorUserId: string,
  visibleProjectSet: ReadonlySet<string>,
  spotAccess?: SpotProcurementAccessService,
  scopeCache?: Map<string, ActorRoleScopes>
): Promise<Set<string>> {
  const visible = payments.filter((p) => visibleProjectSet.has(p.projectId));
  if (!visible.length) return new Set();

  const abandonedWithoutSubmittedAt = visible.filter(
    (p) => p.status === "abandoned" && !p.submittedAt
  );
  const abandonedApprovalMeta = abandonedWithoutSubmittedAt.length
    ? await loadLatestApprovalMetaByBusinessIds(
        prisma,
        "spot_procurement_payment",
        abandonedWithoutSubmittedAt.map((p) => p.id)
      )
    : new Map<string, { applicantUserId: string | null }>();

  const ownerOnlyAllowed = new Set<string>();
  const nonPrivate: typeof visible = [];
  for (const payment of visible) {
    const isOwner = payment.handlerUserId === actorUserId;
    if (payment.status === "draft") {
      if (isOwner) ownerOnlyAllowed.add(payment.id);
      continue;
    }
    if (
      payment.status === "abandoned" &&
      !payment.submittedAt &&
      !abandonedApprovalMeta.has(payment.id)
    ) {
      if (isOwner) ownerOnlyAllowed.add(payment.id);
      continue;
    }
    nonPrivate.push(payment);
  }

  if (!nonPrivate.length) {
    return ownerOnlyAllowed;
  }

  if (spotAccess) {
    const allowed = await spotAccess.accessiblePaymentIds(
      nonPrivate.map((p) => p.id),
      actorUserId
    );
    for (const id of ownerOnlyAllowed) allowed.add(id);
    return allowed;
  }

  const allowed = new Set<string>(ownerOnlyAllowed);
  const participating = await hasApprovalParticipationHistory(
    prisma,
    "spot_procurement_payment",
    nonPrivate.map((p) => p.id),
    actorUserId
  );

  for (const payment of nonPrivate) {
    const scopes = await loadActorRoleScopes(visibility, actorUserId, payment.projectId, scopeCache);
    if (
      payment.handlerUserId === actorUserId ||
      scopes.isGlobalSuperAdmin ||
      participating.has(payment.id)
    ) {
      allowed.add(payment.id);
      continue;
    }

    if (
      scopes.globalRoleKeys.some((role) => SPOT_PAYMENT_GLOBAL_OVERSIGHT_ROLES.has(role)) ||
      (SPOT_PAYMENT_EXECUTOR_STATUSES.has(payment.status) && scopes.effectiveRoleKeys.includes("finance_staff")) ||
      scopes.projectRoleKeys.some((role) => SPOT_PAYMENT_PROJECT_OVERSIGHT_ROLES.has(role))
    ) {
      allowed.add(payment.id);
      continue;
    }

    if (await hasActiveApprovalReviewerAccess(prisma, "spot_procurement_payment", payment.id, actorUserId, scopes)) {
      allowed.add(payment.id);
    }
  }

  return allowed;
}

export async function canReadInvoiceRecord(
  prisma: PrismaService,
  visibility: ProjectVisibilityService,
  invoice: {
    id: string;
    projectId: string | null;
    uploadedByUserId?: string | null;
    sourceBusinessType?: string | null;
    sourceBusinessId?: string | null;
  },
  actorUserId: string,
  visibleProjectSet: ReadonlySet<string>,
  scopeCache?: Map<string, ActorRoleScopes>
): Promise<boolean> {
  if (invoice.projectId && !visibleProjectSet.has(invoice.projectId)) {
    return false;
  }
  const scopes = await loadActorRoleScopes(visibility, actorUserId, invoice.projectId, scopeCache);
  if (invoice.uploadedByUserId === actorUserId || scopes.isGlobalSuperAdmin) {
    return true;
  }
  if (scopes.globalRoleKeys.some((role) => INVOICE_GLOBAL_READ_ROLES.has(role))) {
    return true;
  }
  if (
    invoice.projectId &&
    visibleProjectSet.has(invoice.projectId) &&
    scopes.projectRoleKeys.some((role) => INVOICE_PROJECT_READ_ROLES.has(role))
  ) {
    return true;
  }
  if (invoice.sourceBusinessType === "payment_request" && invoice.sourceBusinessId) {
    return sensitiveBusinessReadAllowed(
      prisma,
      "payment_request",
      invoice.sourceBusinessId,
      actorUserId,
      scopes.effectiveRoleKeys
    );
  }
  return false;
}
