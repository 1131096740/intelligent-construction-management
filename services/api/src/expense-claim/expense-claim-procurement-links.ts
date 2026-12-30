import {
  BadRequestException,
  ConflictException,
  NotFoundException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { AuditService } from "../audit/audit.service";
import { formatMoneyCentsAsPlainYuan } from "../money/decimal-money";

export const MAX_MERGED_PROCUREMENT_LINKS = 20;

export type ProcurementLinkKind = "general" | "spot_material";

export type ExpenseClaimProcurementLinkReleaseReason =
  | "draft_removed"
  | "withdrawn"
  | "rejected"
  | "voided"
  | "claim_rejected"
  | "claim_voided"
  | "unsubmitted_deleted";

export interface NormalizedProcurementLinkInput {
  kind: ProcurementLinkKind;
  ids: string[];
}

export interface UntouchedSpotPaymentLike {
  status: string;
  draftOrigin?: string | null;
  paymentType?: string | null;
  merchantNameSnapshot?: string | null;
  payeeNameSnapshot?: string | null;
  settlementAmountCents: bigint;
  companyPaymentAmountCents: bigint;
  supplierBalanceAmountCents: bigint;
  approvalAmountCents: bigint;
  submittedAt?: Date | null;
  actualPurchaseBatchId?: string | null;
  paidAmountCents: bigint;
  executedSupplierBalanceAmountCents: bigint;
  canceledAmountCents: bigint;
  lineCount?: number;
  channelCount?: number;
  attachmentCount?: number;
  activeReservationCount?: number;
}

export interface LinkedProcurementSummary {
  linkId: string;
  procurementId: string;
  procurementKind: ProcurementLinkKind;
  sortOrder: number;
  code: string;
  scope: string;
  projectId: string | null;
  companyEntityId: string | null;
  companyName: string | null;
  category: string | null;
  categoryLabel: string | null;
  reason: string;
  estimatedAmount: string | null;
  applicantUserId: string;
  applicantName: string;
  handlerUserId: string | null;
  handlerName: string | null;
  status: string;
  requestProtocolVersion: number;
  attachments: Array<{
    fileId: string;
    originalName: string;
    mimeType: string;
    sizeBytes: string;
    category: string;
  }>;
}

export const UNTOUCHED_SPOT_PLACEHOLDER_SQL = Prisma.sql`(
  spp."draftOrigin" = 'auto_after_procurement_approval'
  AND spp."status" = 'draft'
  AND spp."paymentType" IS NULL
  AND spp."merchantNameSnapshot" IS NULL
  AND spp."payeeNameSnapshot" IS NULL
  AND spp."settlementAmountCents" = 0
  AND spp."companyPaymentAmountCents" = 0
  AND spp."supplierBalanceAmountCents" = 0
  AND spp."approvalAmountCents" = 0
  AND spp."submittedAt" IS NULL
  AND spp."actualPurchaseBatchId" IS NULL
  AND spp."paidAmountCents" = 0
  AND spp."executedSupplierBalanceAmountCents" = 0
  AND spp."canceledAmountCents" = 0
  AND NOT EXISTS (SELECT 1 FROM "SpotProcurementPaymentLine" l WHERE l."paymentId" = spp."id")
  AND NOT EXISTS (SELECT 1 FROM "SpotProcurementPaymentChannel" ch WHERE ch."paymentId" = spp."id")
  AND NOT EXISTS (SELECT 1 FROM "SpotProcurementPaymentAttachment" att WHERE att."paymentId" = spp."id")
  AND NOT EXISTS (SELECT 1 FROM "SupplierBalanceReservation" r WHERE r."paymentId" = spp."id" AND r."status" <> 'released')
)`;

export function isUntouchedSpotPlaceholderPayment(
  payment: UntouchedSpotPaymentLike
): boolean {
  return (
    payment.draftOrigin === "auto_after_procurement_approval" &&
    payment.status === "draft" &&
    payment.paymentType == null &&
    payment.merchantNameSnapshot == null &&
    payment.payeeNameSnapshot == null &&
    payment.settlementAmountCents === 0n &&
    payment.companyPaymentAmountCents === 0n &&
    payment.supplierBalanceAmountCents === 0n &&
    payment.approvalAmountCents === 0n &&
    payment.submittedAt == null &&
    payment.actualPurchaseBatchId == null &&
    payment.paidAmountCents === 0n &&
    payment.executedSupplierBalanceAmountCents === 0n &&
    payment.canceledAmountCents === 0n &&
    (payment.lineCount ?? 0) === 0 &&
    (payment.channelCount ?? 0) === 0 &&
    (payment.attachmentCount ?? 0) === 0 &&
    (payment.activeReservationCount ?? 0) === 0
  );
}

async function withSpotPlaceholderChildCounts<T extends UntouchedSpotPaymentLike & { id?: string }>(
  tx: TxLike,
  payments: readonly T[]
): Promise<T[]> {
  const candidateIds = payments
    .filter((p): p is T & { id: string } => Boolean(p.id) && isUntouchedSpotPlaceholderPayment(p))
    .map((p) => p.id);
  if (candidateIds.length === 0) {
    return [...payments];
  }
  const [lines, channels, attachments, reservations] = await Promise.all([
    typeof tx.spotProcurementPaymentLine?.findMany === "function"
      ? tx.spotProcurementPaymentLine.findMany({
          where: { paymentId: { in: candidateIds } },
          select: { paymentId: true }
        })
      : Promise.resolve([]),
    typeof tx.spotProcurementPaymentChannel?.findMany === "function"
      ? tx.spotProcurementPaymentChannel.findMany({
          where: { paymentId: { in: candidateIds } },
          select: { paymentId: true }
        })
      : Promise.resolve([]),
    typeof tx.spotProcurementPaymentAttachment?.findMany === "function"
      ? tx.spotProcurementPaymentAttachment.findMany({
          where: { paymentId: { in: candidateIds } },
          select: { paymentId: true }
        })
      : Promise.resolve([]),
    typeof tx.supplierBalanceReservation?.findMany === "function"
      ? tx.supplierBalanceReservation.findMany({
          where: { paymentId: { in: candidateIds }, status: { not: "released" } },
          select: { paymentId: true }
        })
      : Promise.resolve([])
  ]);
  const countBy = (rows: ReadonlyArray<{ paymentId: string }>) => {
    const map = new Map<string, number>();
    for (const row of rows) {
      map.set(row.paymentId, (map.get(row.paymentId) ?? 0) + 1);
    }
    return map;
  };
  const lineMap = countBy(lines);
  const channelMap = countBy(channels);
  const attMap = countBy(attachments);
  const resMap = countBy(reservations);
  return payments.map((p) =>
    p.id
      ? {
          ...p,
          lineCount: lineMap.get(p.id) ?? 0,
          channelCount: channelMap.get(p.id) ?? 0,
          attachmentCount: attMap.get(p.id) ?? 0,
          activeReservationCount: resMap.get(p.id) ?? 0
        }
      : p
  );
}

export function dedupeOrderedIds(ids: readonly string[] | null | undefined): string[] {
  if (!ids?.length) {
    return [];
  }
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const raw of ids) {
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    ordered.push(trimmed);
  }
  return ordered;
}

export function hasProcurementLinkPatch(input: {
  generalProcurementId?: string | null;
  spotProcurementId?: string | null;
  generalProcurementIds?: readonly string[] | null;
  spotProcurementIds?: readonly string[] | null;
}): boolean {
  return (
    input.generalProcurementId !== undefined ||
    input.spotProcurementId !== undefined ||
    input.generalProcurementIds !== undefined ||
    input.spotProcurementIds !== undefined
  );
}

export function normalizeProcurementLinkInput(input: {
  claimType?: string | null;
  generalProcurementId?: string | null;
  spotProcurementId?: string | null;
  generalProcurementIds?: readonly string[] | null;
  spotProcurementIds?: readonly string[] | null;
  actualPurchaseBatchId?: string | null;
}): NormalizedProcurementLinkInput | null {
  const claimType = input.claimType ?? "reimbursement";
  const hasGpArray = input.generalProcurementIds !== undefined;
  const hasSpArray = input.spotProcurementIds !== undefined;
  const gpIds = hasGpArray
    ? dedupeOrderedIds(input.generalProcurementIds)
    : input.generalProcurementId
      ? dedupeOrderedIds([input.generalProcurementId])
      : [];
  const spIds = hasSpArray
    ? dedupeOrderedIds(input.spotProcurementIds)
    : input.spotProcurementId
      ? dedupeOrderedIds([input.spotProcurementId])
      : [];

  if (claimType !== "reimbursement") {
    if (
      (hasGpArray && gpIds.length > 0) ||
      (hasSpArray && spIds.length > 0) ||
      spIds.length > 0
    ) {
      throw new BadRequestException(
        "只有员工报销单支持关联采购合并报销，请切换到员工报销或改走对应业务入口"
      );
    }
    return null;
  }

  if (gpIds.length > 0 && spIds.length > 0) {
    throw new BadRequestException(
      "综合采购单与零星材料采购单不能混合合并报销，请分单提交"
    );
  }

  const kind: ProcurementLinkKind | null =
    gpIds.length > 0 ? "general" : spIds.length > 0 ? "spot_material" : null;
  const ids = kind === "general" ? gpIds : spIds;

  if (!kind || ids.length === 0) {
    return null;
  }

  if (input.actualPurchaseBatchId) {
    throw new BadRequestException(
      "按采购单合并报销与按实际采购批次报销不能混用"
    );
  }

  if (ids.length > MAX_MERGED_PROCUREMENT_LINKS) {
    throw new BadRequestException(
      `单张合并报销单最多只能关联 ${MAX_MERGED_PROCUREMENT_LINKS} 笔同项目同类型采购单`
    );
  }

  return { kind, ids };
}

type RoleDbClient = {
  position: {
    findMany(args: {
      where: { key: { in: string[] } };
      select: { id: true; key: true };
    }): Promise<Array<{ id: string; key: string }>>;
  };
  userPosition: {
    findMany(args: {
      where: {
        userId: string;
        positionId: { in: string[] };
        projectId?: string | null | { in?: string[] };
        OR?: Array<{ projectId: string | null }>;
      };
      select: { positionId: true; projectId: true };
    }): Promise<Array<{ userId?: string; positionId: string; projectId: string | null }>>;
  };
  projectMember: {
    findMany(args: {
      where: {
        userId: string;
        projectId?: string;
        positionKey: { in: string[] };
      };
      select: { positionKey: true; projectId: true };
    }): Promise<Array<{ userId?: string; positionKey: string; projectId: string }>>;
  };
};

const COMPREHENSIVE_PROXY_ROLE_KEYS = [
  "comprehensive_director",
  "comprehensive_staff"
];

export async function hasComprehensiveProxyRole(
  db: RoleDbClient,
  userId: string,
  projectId: string | null | undefined
): Promise<boolean> {
  if (typeof db.position?.findMany !== "function") {
    return false;
  }
  const positions = await db.position.findMany({
    where: { key: { in: COMPREHENSIVE_PROXY_ROLE_KEYS } },
    select: { id: true, key: true }
  });
  const positionIds = positions
    .filter((item) => COMPREHENSIVE_PROXY_ROLE_KEYS.includes(item.key))
    .map((item) => item.id);
  const positionIdSet = new Set(positionIds);
  const [userPositions, projectRoles] = await Promise.all([
    positionIds.length
      ? db.userPosition.findMany({
          where: {
            userId,
            positionId: { in: positionIds },
            OR: [{ projectId: null }, ...(projectId ? [{ projectId }] : [])]
          },
          select: { positionId: true, projectId: true }
        })
      : Promise.resolve([]),
    projectId
      ? db.projectMember.findMany({
          where: {
            userId,
            projectId,
            positionKey: { in: COMPREHENSIVE_PROXY_ROLE_KEYS }
          },
          select: { positionKey: true, projectId: true }
        })
      : Promise.resolve([])
  ]);
  const matchedUserPositions = userPositions.filter(
    (up) =>
      positionIdSet.has(up.positionId) &&
      (!up.userId || up.userId === userId) &&
      (up.projectId === null || (projectId != null && up.projectId === projectId))
  );
  const matchedProjectRoles = projectRoles.filter(
    (pm) =>
      COMPREHENSIVE_PROXY_ROLE_KEYS.includes(pm.positionKey) &&
      (!pm.userId || pm.userId === userId) &&
      pm.projectId === projectId
  );
  return matchedUserPositions.length > 0 || matchedProjectRoles.length > 0;
}

export async function userHasAnyComprehensiveProxyRole(
  db: RoleDbClient,
  userId: string
): Promise<boolean> {
  if (typeof db.position?.findMany !== "function") {
    return false;
  }
  const positions = await db.position.findMany({
    where: { key: { in: COMPREHENSIVE_PROXY_ROLE_KEYS } },
    select: { id: true, key: true }
  });
  const positionIds = positions
    .filter((item) => COMPREHENSIVE_PROXY_ROLE_KEYS.includes(item.key))
    .map((item) => item.id);
  const positionIdSet = new Set(positionIds);
  const [userPositions, projectRoles] = await Promise.all([
    positionIds.length
      ? db.userPosition.findMany({
          where: {
            userId,
            positionId: { in: positionIds }
          },
          select: { positionId: true, projectId: true }
        })
      : Promise.resolve([]),
    db.projectMember.findMany({
      where: {
        userId,
        positionKey: { in: COMPREHENSIVE_PROXY_ROLE_KEYS }
      },
      select: { positionKey: true, projectId: true }
    })
  ]);
  const matchedUserPositions = userPositions.filter(
    (up) => positionIdSet.has(up.positionId) && (!up.userId || up.userId === userId)
  );
  const matchedProjectRoles = projectRoles.filter(
    (pm) =>
      COMPREHENSIVE_PROXY_ROLE_KEYS.includes(pm.positionKey) &&
      (!pm.userId || pm.userId === userId)
  );
  return matchedUserPositions.length > 0 || matchedProjectRoles.length > 0;
}

type TxLike = Prisma.TransactionClient;

export async function lockProcurementsInCanonicalOrder(
  tx: TxLike,
  kind: ProcurementLinkKind,
  procurementIds: readonly string[]
): Promise<void> {
  const sortedIds = [...new Set(procurementIds)].filter(Boolean).sort();
  if (sortedIds.length === 0) {
    return;
  }
  if (kind === "general") {
    await tx.$queryRaw(Prisma.sql`
      SELECT "id"
      FROM "GeneralProcurement"
      WHERE "id"::text = ANY(${sortedIds}::text[])
      ORDER BY "id" ASC
      FOR UPDATE
    `);
    return;
  }
  await tx.$queryRaw(Prisma.sql`
    SELECT "id"
    FROM "SpotProcurement"
    WHERE "id"::text = ANY(${sortedIds}::text[])
    ORDER BY "id" ASC
    FOR UPDATE
  `);
}

export async function readActiveProcurementLinksForClaim(
  tx: Pick<TxLike, "expenseClaimProcurementLink">,
  claimId: string
): Promise<
  Array<{
    id: string;
    procurementKind: ProcurementLinkKind;
    generalProcurementId: string | null;
    spotProcurementId: string | null;
    sortOrder: number;
  }>
> {
  const rows = typeof tx.expenseClaimProcurementLink?.findMany === "function"
    ? await tx.expenseClaimProcurementLink.findMany({
        where: { expenseClaimId: claimId, isActive: true },
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
        select: {
          id: true,
          procurementKind: true,
          generalProcurementId: true,
          spotProcurementId: true,
          sortOrder: true
        }
      })
    : [];
  return rows.map((row) => ({
    ...row,
    procurementKind: row.procurementKind as ProcurementLinkKind
  }));
}

export async function assertClaimProcurementLinksUnchangedAfterLock(
  tx: Pick<TxLike, "expenseClaimProcurementLink">,
  claimId: string,
  expectedKind: ProcurementLinkKind | null,
  preReadLockedIds: readonly string[]
): Promise<
  Array<{
    id: string;
    procurementKind: ProcurementLinkKind;
    generalProcurementId: string | null;
    spotProcurementId: string | null;
    sortOrder: number;
  }>
> {
  const activeLinks = await readActiveProcurementLinksForClaim(tx, claimId);
  const lockedSet = new Set(preReadLockedIds);
  for (const link of activeLinks) {
    const targetId = link.generalProcurementId ?? link.spotProcurementId;
    if (
      !targetId ||
      (expectedKind && link.procurementKind !== expectedKind) ||
      !lockedSet.has(targetId)
    ) {
      throw new ConflictException("关联采购单已发生变化，请刷新后重试");
    }
  }
  return activeLinks;
}

export async function validateEligibleProcurementsForReimbursement(
  tx: TxLike,
  params: {
    kind: ProcurementLinkKind;
    procurementIds: readonly string[];
    expectedProjectId: string | null;
    excludeClaimId?: string;
    allowSameScopeCompanyDaily?: boolean;
  }
): Promise<{
  resolvedProjectId: string | null;
  resolvedCompanyEntityId: string | null;
}> {
  const ids = dedupeOrderedIds(params.procurementIds);
  if (ids.length === 0) {
    throw new BadRequestException("请至少选择一笔关联采购单");
  }
  if (ids.length > MAX_MERGED_PROCUREMENT_LINKS) {
    throw new BadRequestException(
      `单张合并报销单最多只能关联 ${MAX_MERGED_PROCUREMENT_LINKS} 笔同项目同类型采购单`
    );
  }

  const claimExclusionWhere = params.excludeClaimId
    ? { not: params.excludeClaimId }
    : undefined;

  if (params.kind === "general") {
    const rows = typeof tx.generalProcurement?.findMany === "function"
      ? await tx.generalProcurement.findMany({
          where: { id: { in: ids } },
          select: {
            id: true,
            code: true,
            scope: true,
            projectId: true,
            companyEntityId: true,
            status: true,
            requestProtocolVersion: true
          }
        })
      : (
          await Promise.all(
            ids.map((id) =>
              tx.generalProcurement.findUnique({
                where: { id },
                select: {
                  id: true,
                  code: true,
                  scope: true,
                  projectId: true,
                  companyEntityId: true,
                  status: true,
                  requestProtocolVersion: true
                }
              })
            )
          )
        ).filter((row): row is NonNullable<typeof row> => Boolean(row));
    const rowById = new Map(rows.map((row) => [row.id, row]));
    for (const id of ids) {
      const gp = rowById.get(id);
      if (!gp) {
        throw new NotFoundException("关联的综合采购申请不存在");
      }
      const isV2Eligible =
        gp.requestProtocolVersion !== 1 &&
        gp.status === "approved_pending_procurement";
      const isV1Eligible =
        gp.requestProtocolVersion === 1 &&
        gp.status === "archived";
      if (!isV2Eligible && !isV1Eligible) {
        throw new ConflictException(
          `综合采购申请 ${gp.code} 当前状态不可发起采购合并报销`
        );
      }
    }

    const first = rowById.get(ids[0])!;
    const firstProjectId = first.projectId ?? null;
    const firstScope = first.scope;
    for (const row of rows) {
      if ((row.projectId ?? null) !== firstProjectId || row.scope !== firstScope) {
        throw new BadRequestException(
          "同一张合并报销单只能选择同一项目（或同为公司日常采购）下的采购单"
        );
      }
    }
    if (
      params.expectedProjectId !== undefined &&
      firstProjectId !== params.expectedProjectId
    ) {
      if (!(params.allowSameScopeCompanyDaily && firstProjectId === null && params.expectedProjectId === null)) {
        throw new BadRequestException("所选综合采购单与报销单所属项目不一致");
      }
    }

    const [activeBatch] = await Promise.all([
      typeof tx.actualPurchaseBatch?.findFirst === "function"
        ? tx.actualPurchaseBatch.findFirst({
            where: {
              kind: "general",
              procurementId: { in: ids },
              OR: [
                { status: "cost_confirmed" },
                {
                  expenseClaims: {
                    some: {
                      ...(claimExclusionWhere ? { id: claimExclusionWhere } : {}),
                      voidedAt: null,
                      status: { notIn: ["voided", "rejected", "withdrawn"] }
                    }
                  }
                }
              ]
            },
            select: { procurementId: true }
          })
        : Promise.resolve(null)
    ]);

    if (activeBatch) {
      const gp = rowById.get(activeBatch.procurementId);
      throw new ConflictException(
        `综合采购申请${gp?.code ? ` ${gp.code} ` : ""}已登记实际采购批次，不能重复报销`
      );
    }

    const distinctCompanyIds = [
      ...new Set(
        rows.map((row) => row.companyEntityId).filter((v): v is string => Boolean(v))
      )
    ];
    return {
      resolvedProjectId: firstProjectId,
      resolvedCompanyEntityId:
        distinctCompanyIds.length === 1 ? distinctCompanyIds[0] : null
    };
  }

  // kind === "spot_material"
  const rows = typeof tx.spotProcurement?.findMany === "function"
    ? await tx.spotProcurement.findMany({
        where: { id: { in: ids } },
        select: {
          id: true,
          code: true,
          projectId: true,
          status: true,
          currentVersionId: true,
          closedAt: true,
          abandonedAt: true,
          voidedAt: true
        }
      })
    : (
        await Promise.all(
          ids.map((id) =>
            tx.spotProcurement.findUnique({
              where: { id },
              select: {
                id: true,
                code: true,
                projectId: true,
                status: true,
                currentVersionId: true,
                closedAt: true,
                abandonedAt: true,
                voidedAt: true
              }
            })
          )
        )
      ).filter((row): row is NonNullable<typeof row> => Boolean(row));
  const rowById = new Map(rows.map((row) => [row.id, row]));
  for (const id of ids) {
    const sp = rowById.get(id);
    if (!sp) {
      throw new NotFoundException("关联的零星材料采购申请不存在");
    }
    if (
      sp.status !== "approved_in_progress" ||
      !sp.currentVersionId ||
      sp.closedAt != null ||
      sp.abandonedAt != null ||
      sp.voidedAt != null
    ) {
      throw new ConflictException(
        `零星材料采购申请 ${sp.code} 当前状态不可发起采购合并报销`
      );
    }
  }
  const versionIds = rows
    .map((r) => r.currentVersionId)
    .filter((v): v is string => Boolean(v));
  const spVersions =
    versionIds.length > 0 && typeof tx.spotProcurementVersion?.findMany === "function"
      ? await tx.spotProcurementVersion.findMany({
          where: { id: { in: versionIds } },
          select: { id: true, requestProtocolVersion: true, status: true }
        })
      : versionIds.length > 0 && typeof tx.spotProcurementVersion?.findUnique === "function"
        ? (
            await Promise.all(
              versionIds.map(async (id) => {
                const ver = await tx.spotProcurementVersion.findUnique({
                  where: { id },
                  select: { id: true, requestProtocolVersion: true, status: true }
                });
                return ver ? { ...ver, id: ver.id ?? id } : null;
              })
            )
          ).filter((v): v is NonNullable<typeof v> => Boolean(v))
        : [];
  const versionById = new Map(spVersions.map((v) => [v.id, v]));
  if (typeof tx.spotProcurementVersion?.findMany === "function" || typeof tx.spotProcurementVersion?.findUnique === "function") {
    for (const sp of rows) {
      const ver = sp.currentVersionId ? versionById.get(sp.currentVersionId) : null;
      const verWithStatus = ver as { id: string; requestProtocolVersion: number; status?: string } | null;
      if (
        !verWithStatus ||
        ![1, 2].includes(verWithStatus.requestProtocolVersion) ||
        (verWithStatus.status !== undefined && verWithStatus.status !== "approved")
      ) {
        throw new ConflictException(
          `关联的零星材料采购申请 ${sp.code ?? ""} 版本无效，请刷新后重试`
        );
      }
    }
  }

  const firstProjectId = rowById.get(ids[0])!.projectId;
  for (const row of rows) {
    if (row.projectId !== firstProjectId) {
      throw new BadRequestException("同一张合并报销单只能选择同一项目下的零星材料采购单");
    }
  }
  if (
    params.expectedProjectId !== undefined &&
    firstProjectId !== params.expectedProjectId
  ) {
    throw new BadRequestException("所选零星材料采购单与报销单所属项目不一致");
  }

  const [
    activeBatch,
    pendingRevision,
    activeReceipt
  ] =
    await Promise.all([
      typeof tx.actualPurchaseBatch?.findFirst === "function"
        ? tx.actualPurchaseBatch.findFirst({
            where: {
              kind: "spot_material",
              procurementId: { in: ids },
              OR: [
                { status: "cost_confirmed" },
                {
                  expenseClaims: {
                    some: {
                      ...(claimExclusionWhere ? { id: claimExclusionWhere } : {}),
                      voidedAt: null,
                      status: { notIn: ["voided", "rejected", "withdrawn"] }
                    }
                  }
                },
                {
                  spotPayments: {
                    some: {
                      status: { notIn: ["voided", "invalidated", "rejected", "withdrawn", "returned"] }
                    }
                  }
                }
              ]
            },
            select: { procurementId: true }
          })
        : Promise.resolve(null),
      typeof tx.spotProcurementVersion?.findFirst === "function"
        ? tx.spotProcurementVersion.findFirst({
            where: {
              procurementId: { in: ids },
              status: "approval_pending"
            },
            select: { procurementId: true }
          })
        : Promise.resolve(null),
      typeof tx.spotProcurementReceipt?.findFirst === "function"
        ? tx.spotProcurementReceipt.findFirst({
            where: {
              procurementId: { in: ids },
              invalidatedAt: null,
              OR: [
                { status: { in: ["submitted", "reviewed", "locked"] } },
                { actualCostCents: { gt: 0n } }
              ]
            },
            select: { procurementId: true }
          })
        : Promise.resolve(null)
    ]);

  if (pendingRevision) {
    const sp = rowById.get(pendingRevision.procurementId);
    throw new ConflictException(
      `零星材料采购申请 ${sp?.code ?? ""} 存在审批中的修订版本，不能发起采购合并报销`
    );
  }
  if (activeReceipt) {
    const sp = rowById.get(activeReceipt.procurementId);
    throw new ConflictException(
      `零星材料采购申请 ${sp?.code ?? ""} 已确认收货成本，不能再发起采购合并报销`
    );
  }

  if (activeBatch) {
    const sp = rowById.get(activeBatch.procurementId);
    throw new ConflictException(
      `零星材料采购申请${sp?.code ? ` ${sp.code} ` : ""}已登记实际采购批次，不能重复报销`
    );
  }

  return {
    resolvedProjectId: firstProjectId,
    resolvedCompanyEntityId: null
  };
}

export async function createProcurementLinksForClaim(
  tx: Pick<TxLike, "expenseClaimProcurementLink">,
  params: {
    claimId: string;
    kind: ProcurementLinkKind;
    procurementIds: readonly string[];
  }
): Promise<void> {
  const ids = dedupeOrderedIds(params.procurementIds);
  if (ids.length === 0 || typeof tx.expenseClaimProcurementLink?.createMany !== "function") {
    return;
  }
  await tx.expenseClaimProcurementLink.createMany({
    data: ids.map((procurementId, index) => ({
      expenseClaimId: params.claimId,
      procurementKind: params.kind,
      generalProcurementId: params.kind === "general" ? procurementId : null,
      spotProcurementId: params.kind === "spot_material" ? procurementId : null,
      sortOrder: index + 1,
      isActive: true
    }))
  });
}

export async function syncDraftProcurementLinksInTransaction(
  tx: TxLike,
  params: {
    claimId: string;
    actorUserId: string;
    targetLinks: NormalizedProcurementLinkInput | null;
    phase?: "all" | "release_removed" | "upsert_targets";
  }
): Promise<void> {
  const phase = params.phase ?? "all";
  const existingLinks = await readActiveProcurementLinksForClaim(tx, params.claimId);
  const now = new Date();
  const targetKind = params.targetLinks?.kind ?? null;
  const targetIds = params.targetLinks?.ids ?? [];
  const targetIdSet = new Set(targetIds);

  if (phase !== "upsert_targets") {
    // Release any removed or kind-switched links BEFORE ExpenseClaim.linkedProcurementKind changes
    const linkIdsToRelease = existingLinks
      .filter((link) => {
        if (!targetKind || link.procurementKind !== targetKind) {
          return true;
        }
        const targetId = link.generalProcurementId ?? link.spotProcurementId;
        return !targetId || !targetIdSet.has(targetId);
      })
      .map((link) => link.id);

    if (linkIdsToRelease.length > 0) {
      await tx.expenseClaimProcurementLink.updateMany({
        where: { id: { in: linkIdsToRelease }, isActive: true },
        data: {
          isActive: false,
          releasedAt: now,
          releasedByUserId: params.actorUserId,
          releaseReason: "draft_removed",
          updatedAt: now
        }
      });
    }
  }

  if (phase === "release_removed" || !targetKind || targetIds.length === 0) {
    return;
  }

  const keptByTargetId = new Map<string, (typeof existingLinks)[number]>();
  for (const link of existingLinks) {
    if (link.procurementKind !== targetKind) {
      continue;
    }
    const targetId = link.generalProcurementId ?? link.spotProcurementId;
    if (targetId && targetIdSet.has(targetId)) {
      keptByTargetId.set(targetId, link);
    }
  }

  const newRows: Array<{
    expenseClaimId: string;
    procurementKind: ProcurementLinkKind;
    generalProcurementId: string | null;
    spotProcurementId: string | null;
    sortOrder: number;
    isActive: boolean;
  }> = [];

  for (let index = 0; index < targetIds.length; index += 1) {
    const targetId = targetIds[index];
    const desiredOrder = index + 1;
    const existing = keptByTargetId.get(targetId);
    if (existing) {
      if (existing.sortOrder !== desiredOrder) {
        await tx.expenseClaimProcurementLink.update({
          where: { id: existing.id },
          data: { sortOrder: desiredOrder, updatedAt: now }
        });
      }
    } else {
      newRows.push({
        expenseClaimId: params.claimId,
        procurementKind: targetKind,
        generalProcurementId: targetKind === "general" ? targetId : null,
        spotProcurementId: targetKind === "spot_material" ? targetId : null,
        sortOrder: desiredOrder,
        isActive: true
      });
    }
  }

  if (newRows.length > 0) {
    await tx.expenseClaimProcurementLink.createMany({ data: newRows });
  }
}

export async function releaseActiveProcurementLinksInTransaction(
  tx: Pick<TxLike, "expenseClaimProcurementLink">,
  params: {
    claimId: string;
    actorUserId: string;
    reason: ExpenseClaimProcurementLinkReleaseReason;
  }
): Promise<void> {
  if (typeof tx.expenseClaimProcurementLink?.updateMany !== "function") {
    return;
  }
  const now = new Date();
  await tx.expenseClaimProcurementLink.updateMany({
    where: { expenseClaimId: params.claimId, isActive: true },
    data: {
      isActive: false,
      releasedAt: now,
      releasedByUserId: params.actorUserId,
      releaseReason: params.reason,
      updatedAt: now
    }
  });
}

export async function assertProcurementFreeOfActiveReimbursementLinks(
  tx: Pick<TxLike, "expenseClaimProcurementLink">,
  params: {
    kind: ProcurementLinkKind;
    procurementId: string;
    excludeClaimId?: string;
    actionLabel?: string;
  }
): Promise<void> {
  const existing = await tx.expenseClaimProcurementLink.findFirst({
    where: {
      ...(params.excludeClaimId
        ? { expenseClaimId: { not: params.excludeClaimId } }
        : {}),
      isActive: true,
      ...(params.kind === "general"
        ? { generalProcurementId: params.procurementId }
        : { spotProcurementId: params.procurementId })
    },
    select: {
      expenseClaim: {
        select: { code: true, status: true }
      }
    }
  });

  if (existing) {
    const label = params.actionLabel ?? "当前操作";
    throw new ConflictException(
      `该采购单已关联合并报销单 ${existing.expenseClaim.code}（状态：${existing.expenseClaim.status}），无法继续执行${label}`
    );
  }
}

export async function autoCloseLinkedProcurementsOnApproval(
  tx: TxLike,
  audit: Pick<AuditService, "record"> | undefined,
  params: {
    claimId: string;
    claimCode: string;
    actorUserId: string;
    linkedProcurementKind: ProcurementLinkKind;
  }
): Promise<{
  closedIds: string[];
  alreadyClosedIds: string[];
  invalidatedPlaceholderIds: string[];
}> {
  const links = await readActiveProcurementLinksForClaim(tx, params.claimId);
  if (links.length === 0) {
    throw new ConflictException("合并报销单缺少有效的关联采购单记录，无法自动完成关联采购");
  }

  const now = new Date();
  const closedIds: string[] = [];
  const alreadyClosedIds: string[] = [];
  const invalidatedPlaceholderIds: string[] = [];

  if (params.linkedProcurementKind === "general") {
    const gpIds = links
      .map((l) => l.generalProcurementId)
      .filter((v): v is string => Boolean(v));
    if (gpIds.length !== links.length) {
      throw new ConflictException("综合采购合并报销单存在无效的采购关联记录");
    }
    const gps = await tx.generalProcurement.findMany({
      where: { id: { in: gpIds } },
      select: {
        id: true,
        code: true,
        projectId: true,
        status: true,
        requestProtocolVersion: true,
        closedAt: true
      }
    });
    const gpById = new Map(gps.map((g) => [g.id, g]));
    for (const gpId of gpIds) {
      const gp = gpById.get(gpId);
      if (!gp) {
        throw new NotFoundException("关联的综合采购申请不存在");
      }
      if (["voided", "rejected", "withdrawn", "abandoned"].includes(gp.status)) {
        throw new ConflictException(
          `综合采购申请 ${gp.code} 已作废或终止，不能审批通过合并报销单`
        );
      }
      if (gp.status === "closed") {
        alreadyClosedIds.push(gp.id);
        continue;
      }
      if (
        (gp.requestProtocolVersion !== 1 &&
          gp.status === "approved_pending_procurement") ||
        (gp.requestProtocolVersion === 1 && gp.status === "archived")
      ) {
        const [otherPendingDirect, otherPendingLinked] = await Promise.all([
          typeof tx.expenseClaim?.count === "function"
            ? tx.expenseClaim.count({
                where: {
                  generalProcurementId: gp.id,
                  id: { not: params.claimId },
                  status: "approval_pending"
                }
              })
            : Promise.resolve(0),
          typeof tx.expenseClaimProcurementLink?.count === "function"
            ? tx.expenseClaimProcurementLink.count({
                where: {
                  generalProcurementId: gp.id,
                  expenseClaimId: { not: params.claimId },
                  isActive: true,
                  expenseClaim: { status: "approval_pending" }
                }
              })
            : Promise.resolve(0)
        ]);
        if (otherPendingDirect + otherPendingLinked > 0) {
          throw new ConflictException(
            `综合采购申请 ${gp.code} 仍有其他审批中的付款或报销，无法自动完成`
          );
        }
        await tx.generalProcurement.update({
          where: { id: gp.id },
          data: {
            status: "closed",
            closedAt: now,
            closedByUserId: params.actorUserId,
            revision: { increment: 1 }
          }
        });
        closedIds.push(gp.id);
        if (audit) {
          await audit.record(tx, {
            actorUserId: params.actorUserId,
            action: "general_procurement.close",
            businessType: "general_procurement",
            businessId: gp.id,
            metadata: {
              procurementId: gp.id,
              procurementCode: gp.code,
              projectId: gp.projectId,
              expenseClaimId: params.claimId,
              expenseClaimCode: params.claimCode,
              trigger: "expense_claim.approval.auto_close",
              closedAt: now.toISOString()
            }
          });
        }
        continue;
      }
      throw new ConflictException(
        `综合采购申请 ${gp.code} 当前状态 ${gp.status} 不支持自动完成`
      );
    }
    return { closedIds, alreadyClosedIds, invalidatedPlaceholderIds };
  }

  // spot_material
  const spIds = links
    .map((l) => l.spotProcurementId)
    .filter((v): v is string => Boolean(v));
  if (spIds.length !== links.length) {
    throw new ConflictException("零星材料采购合并报销单存在无效的采购关联记录");
  }

  const [sps, spPayments, spReceipts] = await Promise.all([
    tx.spotProcurement.findMany({
      where: { id: { in: spIds } },
      select: {
        id: true,
        code: true,
        projectId: true,
        currentVersionId: true,
        status: true,
        closedAt: true,
        abandonedAt: true,
        voidedAt: true
      }
    }),
    tx.spotProcurementPayment.findMany({
      where: {
        procurementId: { in: spIds },
        status: { notIn: ["voided", "invalidated", "rejected", "withdrawn", "returned"] }
      },
      select: {
        id: true,
        procurementId: true,
        code: true,
        status: true,
        draftOrigin: true,
        paymentType: true,
        merchantNameSnapshot: true,
        payeeNameSnapshot: true,
        settlementAmountCents: true,
        companyPaymentAmountCents: true,
        supplierBalanceAmountCents: true,
        approvalAmountCents: true,
        submittedAt: true,
        actualPurchaseBatchId: true,
        paidAmountCents: true,
        executedSupplierBalanceAmountCents: true,
        canceledAmountCents: true
      }
    }),
    tx.spotProcurementReceipt.findMany({
      where: { procurementId: { in: spIds } },
      select: { id: true, procurementId: true, status: true, lockedAt: true }
    })
  ]);

  const spPaymentsChecked = await withSpotPlaceholderChildCounts(tx, spPayments);
  const spById = new Map(sps.map((s) => [s.id, s]));
  const paymentsBySpId = new Map<string, typeof spPaymentsChecked>();
  for (const payment of spPaymentsChecked) {
    const list = paymentsBySpId.get(payment.procurementId) ?? [];
    list.push(payment);
    paymentsBySpId.set(payment.procurementId, list);
  }
  const receiptBySpId = new Map(spReceipts.map((r) => [r.procurementId, r]));

  for (const spId of spIds) {
    const sp = spById.get(spId);
    if (!sp) {
      throw new NotFoundException("关联的零星材料采购申请不存在");
    }
    if (
      sp.abandonedAt != null ||
      sp.voidedAt != null ||
      sp.status === "abnormally_terminated" ||
      sp.status === "voided" ||
      sp.status === "abandoned"
    ) {
      throw new ConflictException(
        `零星材料采购申请 ${sp.code} 已作废或异常终止，不能审批通过合并报销单`
      );
    }
    if (sp.status === "closed") {
      alreadyClosedIds.push(sp.id);
      continue;
    }
    if (sp.status !== "approved_in_progress" || sp.closedAt != null) {
      throw new ConflictException(
        `零星材料采购申请 ${sp.code} 当前状态 ${sp.status} 不支持自动完成`
      );
    }

    const activePayments = paymentsBySpId.get(sp.id) ?? [];
    if (activePayments.some((payment) => payment.status === "approval_pending")) {
      throw new ConflictException(
        `零星材料采购申请 ${sp.code} 仍有审批中的付款申请，无法自动完成`
      );
    }
    const [
      otherPendingDirectClaims,
      otherPendingLinkedClaims,
      pendingVersions,
      requestedTermination,
      unresolvedDiscrepancies
    ] = await Promise.all([
      typeof tx.expenseClaim?.count === "function"
        ? tx.expenseClaim.count({
            where: {
              spotProcurementId: sp.id,
              id: { not: params.claimId },
              status: "approval_pending"
            }
          })
        : Promise.resolve(0),
      typeof tx.expenseClaimProcurementLink?.count === "function"
        ? tx.expenseClaimProcurementLink.count({
            where: {
              spotProcurementId: sp.id,
              expenseClaimId: { not: params.claimId },
              isActive: true,
              expenseClaim: { status: "approval_pending" }
            }
          })
        : Promise.resolve(0),
      typeof tx.spotProcurementVersion?.count === "function"
        ? tx.spotProcurementVersion.count({
            where: {
              procurementId: sp.id,
              status: { in: ["draft", "approval_pending"] }
            }
          })
        : Promise.resolve(0),
      typeof tx.spotProcurementAbnormalTermination?.findFirst === "function"
        ? tx.spotProcurementAbnormalTermination.findFirst({
            where: { procurementId: sp.id, status: "requested" },
            select: { id: true }
          })
        : Promise.resolve(null),
      typeof tx.spotProcurementDiscrepancy?.count === "function"
        ? tx.spotProcurementDiscrepancy.count({
            where: {
              procurementId: sp.id,
              invalidatedAt: null,
              status: { not: "resolved" }
            }
          })
        : Promise.resolve(0)
    ]);
    if (otherPendingDirectClaims + otherPendingLinkedClaims > 0) {
      throw new ConflictException(
        `零星材料采购申请 ${sp.code} 仍有其他审批中的垫付报销，无法自动完成`
      );
    }
    if (pendingVersions > 0) {
      throw new ConflictException(
        `零星材料采购申请 ${sp.code} 存在待审批或草稿修订版，无法自动完成`
      );
    }
    if (requestedTermination) {
      throw new ConflictException(
        `零星材料采购申请 ${sp.code} 存在待确认的异常终止申请，无法自动完成`
      );
    }
    if (unresolvedDiscrepancies > 0) {
      throw new ConflictException(
        `零星材料采购申请 ${sp.code} 存在未处理完毕的收货差异，无法自动完成`
      );
    }
    for (const payment of activePayments) {
      if (!isUntouchedSpotPlaceholderPayment(payment)) {
        // 拍板 C：采购办结不阻断或互斥已生成的有效直付单（出纳待办与实付仍可正常执行）
        continue;
      }
      const invalidateReason = `已关联合并采购报销单 ${params.claimCode} 审批通过自动完成`;
      const invalidated = await tx.spotProcurementPayment.updateMany({
        where: {
          id: payment.id,
          status: "draft",
          invalidatedAt: null
        },
        data: {
          status: "invalidated",
          invalidatedAt: now,
          invalidatedByUserId: params.actorUserId,
          invalidatedReason: invalidateReason
        }
      });
      if (invalidated.count !== 1) {
        throw new ConflictException(
          `零星材料采购申请 ${sp.code} 的付款草稿状态已变化，请刷新后重试`
        );
      }
      invalidatedPlaceholderIds.push(payment.id);
      if (audit) {
        await audit.record(tx, {
          actorUserId: params.actorUserId,
          action: "spot_procurement.payment.draft.invalidate",
          businessType: "spot_procurement_payment",
          businessId: payment.id,
          metadata: {
            procurementId: sp.id,
            procurementCode: sp.code,
            paymentId: payment.id,
            paymentCode: payment.code,
            expenseClaimId: params.claimId,
            expenseClaimCode: params.claimCode,
            reason: invalidateReason,
            invalidatedAt: now.toISOString()
          }
        });
      }
    }

    const closedSp = await tx.spotProcurement.updateMany({
      where: {
        id: sp.id,
        status: "approved_in_progress",
        closedAt: null
      },
      data: { status: "closed", closedAt: now, closedByUserId: params.actorUserId }
    });
    if (closedSp.count !== 1) {
      throw new ConflictException(
        `零星材料采购申请 ${sp.code} 完成状态已变化，请刷新后重试`
      );
    }
    const receipt = receiptBySpId.get(sp.id);
    if (receipt && receipt.status === "reviewed" && receipt.lockedAt == null) {
      await tx.spotProcurementReceipt.updateMany({
        where: { id: receipt.id, status: "reviewed", lockedAt: null },
        data: { status: "locked", lockedAt: now }
      });
    }
    closedIds.push(sp.id);
    if (audit) {
      await audit.record(tx, {
        actorUserId: params.actorUserId,
        action: "spot_procurement.application.close",
        businessType: "spot_procurement_application",
        businessId: sp.currentVersionId ?? sp.id,
        metadata: {
          procurementId: sp.id,
          procurementCode: sp.code,
          projectId: sp.projectId,
          procurementVersionId: sp.currentVersionId ?? null,
          expenseClaimId: params.claimId,
          expenseClaimCode: params.claimCode,
          trigger: "expense_claim.approval.auto_close",
          closedAt: now.toISOString()
        }
      });
    }
  }

  return { closedIds, alreadyClosedIds, invalidatedPlaceholderIds };
}

export async function reopenAutoClosedProcurementsOnClaimFullVoid(
  tx: TxLike,
  audit: Pick<AuditService, "record"> | undefined,
  params: {
    claimId: string;
    claimCode: string;
    actorUserId: string;
    activeLinks: ReadonlyArray<{
      procurementKind: string;
      generalProcurementId: string | null;
      spotProcurementId: string | null;
    }>;
  }
): Promise<{ reopenedGeneralIds: string[]; reopenedSpotIds: string[] }> {
  const reopenedGeneralIds: string[] = [];
  const reopenedSpotIds: string[] = [];
  if (!params.activeLinks.length) {
    return { reopenedGeneralIds, reopenedSpotIds };
  }

  const gpIds = [
    ...new Set(
      params.activeLinks
        .filter((link) => link.procurementKind === "general" && link.generalProcurementId)
        .map((link) => link.generalProcurementId!)
    )
  ];
  const spIds = [
    ...new Set(
      params.activeLinks
        .filter((link) => link.procurementKind === "spot_material" && link.spotProcurementId)
        .map((link) => link.spotProcurementId!)
    )
  ];

  if (gpIds.length > 0 && typeof tx.generalProcurement?.findMany === "function") {
    const gps = await tx.generalProcurement.findMany({
      where: { id: { in: gpIds }, status: "closed" },
      select: { id: true, code: true, projectId: true, requestProtocolVersion: true }
    });
    for (const gp of gps) {
      const [otherDirect, otherLinked] = await Promise.all([
        typeof tx.expenseClaim?.count === "function"
          ? tx.expenseClaim.count({
              where: {
                generalProcurementId: gp.id,
                id: { not: params.claimId },
                status: { notIn: ["draft", "rejected", "voided", "withdrawn", "abandoned"] }
              }
            })
          : Promise.resolve(0),
        typeof tx.expenseClaimProcurementLink?.count === "function"
          ? tx.expenseClaimProcurementLink.count({
              where: {
                generalProcurementId: gp.id,
                expenseClaimId: { not: params.claimId },
                isActive: true
              }
            })
          : Promise.resolve(0)
      ]);
      if (otherDirect + otherLinked > 0) continue;
      const nextStatus =
        gp.requestProtocolVersion === 1 ? "archived" : "approved_pending_procurement";
      await tx.generalProcurement.update({
        where: { id: gp.id },
        data: {
          status: nextStatus,
          closedAt: null,
          closedByUserId: null,
          closeNote: null,
          revision: { increment: 1 }
        }
      });
      reopenedGeneralIds.push(gp.id);
      if (audit) {
        await audit.record(tx, {
          actorUserId: params.actorUserId,
          action: "general_procurement.reopen_after_claim_void",
          businessType: "general_procurement",
          businessId: gp.id,
          metadata: {
            procurementId: gp.id,
            procurementCode: gp.code,
            projectId: gp.projectId,
            expenseClaimId: params.claimId,
            expenseClaimCode: params.claimCode,
            reopenedStatus: nextStatus
          }
        });
      }
    }
  }

  if (spIds.length > 0 && typeof tx.spotProcurement?.findMany === "function") {
    const sps = await tx.spotProcurement.findMany({
      where: { id: { in: spIds }, status: "closed" },
      select: { id: true, code: true, projectId: true, currentVersionId: true }
    });
    for (const sp of sps) {
      const [otherLinked, otherPaidPayments] = await Promise.all([
        typeof tx.expenseClaimProcurementLink?.count === "function"
          ? tx.expenseClaimProcurementLink.count({
              where: {
                spotProcurementId: sp.id,
                expenseClaimId: { not: params.claimId },
                isActive: true
              }
            })
          : Promise.resolve(0),
        typeof tx.spotProcurementPayment?.count === "function"
          ? tx.spotProcurementPayment.count({
              where: {
                procurementId: sp.id,
                invalidatedAt: null,
                status: { in: ["partially_paid", "paid", "closed"] }
              }
            })
          : Promise.resolve(0)
      ]);
      if (otherLinked > 0 || otherPaidPayments > 0) continue;
      await tx.spotProcurement.updateMany({
        where: { id: sp.id, status: "closed" },
        data: {
          status: "approved_in_progress",
          closedAt: null,
          closedByUserId: null,
          closeNote: null
        }
      });
      if (typeof tx.spotProcurementReceipt?.updateMany === "function") {
        await tx.spotProcurementReceipt.updateMany({
          where: { procurementId: sp.id, status: "locked" },
          data: { status: "reviewed", lockedAt: null }
        });
      }
      reopenedSpotIds.push(sp.id);
      if (audit) {
        await audit.record(tx, {
          actorUserId: params.actorUserId,
          action: "spot_procurement.application.reopen_after_claim_void",
          businessType: "spot_procurement_application",
          businessId: sp.currentVersionId ?? sp.id,
          metadata: {
            procurementId: sp.id,
            procurementCode: sp.code,
            projectId: sp.projectId,
            expenseClaimId: params.claimId,
            expenseClaimCode: params.claimCode
          }
        });
      }
    }
  }

  return { reopenedGeneralIds, reopenedSpotIds };
}

const GENERAL_PROCUREMENT_CATEGORY_LABELS: Record<string, string> = {
  office_supplies: "办公用品",
  equipment_purchase: "设备采购",
  it_software: "IT及软件",
  labor_service: "劳务及服务",
  marketing_material: "宣传及物料",
  site_facility: "现场设施及临时工程",
  other: "其他物资或服务"
};

type ReadDbClient = Pick<
  TxLike,
  | "expenseClaimProcurementLink"
  | "generalProcurement"
  | "spotProcurement"
  | "spotProcurementVersion"
  | "spotProcurementAttachment"
  | "fileObject"
  | "user"
>;

export async function loadLinkedProcurementsForClaims(
  db: ReadDbClient,
  claimIds: readonly string[]
): Promise<Map<string, LinkedProcurementSummary[]>> {
  const result = new Map<string, LinkedProcurementSummary[]>();
  if (claimIds.length === 0 || typeof db.expenseClaimProcurementLink?.findMany !== "function") {
    return result;
  }

  const links = await db.expenseClaimProcurementLink.findMany({
    where: { expenseClaimId: { in: [...claimIds] }, isActive: true },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    select: {
      id: true,
      expenseClaimId: true,
      procurementKind: true,
      generalProcurementId: true,
      spotProcurementId: true,
      sortOrder: true
    }
  });
  if (links.length === 0) {
    return result;
  }

  const gpIds = [
    ...new Set(
      links
        .map((l) => l.generalProcurementId)
        .filter((v): v is string => Boolean(v))
    )
  ];
  const spIds = [
    ...new Set(
      links
        .map((l) => l.spotProcurementId)
        .filter((v): v is string => Boolean(v))
    )
  ];

  const [gps, sps] = await Promise.all([
    gpIds.length > 0
      ? db.generalProcurement.findMany({
          where: { id: { in: gpIds } },
          select: {
            id: true,
            code: true,
            scope: true,
            projectId: true,
            companyEntityId: true,
            companyNameSnapshot: true,
            category: true,
            reason: true,
            estimatedAmount: true,
            applicantUserId: true,
            applicantNameSnapshot: true,
            status: true,
            requestProtocolVersion: true,
            archiveFileId: true
          }
        })
      : Promise.resolve([]),
    spIds.length > 0
      ? db.spotProcurement.findMany({
          where: { id: { in: spIds } },
          select: {
            id: true,
            code: true,
            projectId: true,
            applicantUserId: true,
            handlerUserId: true,
            currentVersionId: true,
            status: true
          }
        })
      : Promise.resolve([])
  ]);

  const spVersionIds = sps
    .map((s) => s.currentVersionId)
    .filter((v): v is string => Boolean(v));
  const spUserIds = [
    ...new Set(sps.flatMap((s) => [s.applicantUserId, s.handlerUserId]))
  ];
  const gpArchiveFileIds = gps
    .map((g) => g.archiveFileId)
    .filter((v): v is string => Boolean(v));

  const [spVersions, spAttachments, spUsers] = await Promise.all([
    spVersionIds.length > 0
      ? db.spotProcurementVersion.findMany({
          where: { id: { in: spVersionIds } },
          select: {
            id: true,
            reason: true,
            estimatedTotalAmount: true,
            totalAmountCents: true,
            requestProtocolVersion: true,
            applicationNameSnapshot: true,
            purchaserNameSnapshot: true
          }
        })
      : Promise.resolve([]),
    spVersionIds.length > 0
      ? db.spotProcurementAttachment.findMany({
          where: { versionId: { in: spVersionIds } },
          select: { versionId: true, fileId: true, category: true }
        })
      : Promise.resolve([]),
    spUserIds.length > 0
      ? db.user.findMany({
          where: { id: { in: spUserIds } },
          select: { id: true, name: true }
        })
      : Promise.resolve([])
  ]);

  const allFileIds = [
    ...new Set([
      ...gpArchiveFileIds,
      ...spAttachments.map((a) => a.fileId)
    ])
  ];
  const files =
    allFileIds.length > 0
      ? await db.fileObject.findMany({
          where: { id: { in: allFileIds } },
          select: {
            id: true,
            originalName: true,
            mimeType: true,
            sizeBytes: true
          }
        })
      : [];

  const fileById = new Map(files.map((f) => [f.id, f]));
  const gpById = new Map(gps.map((g) => [g.id, g]));
  const spById = new Map(sps.map((s) => [s.id, s]));
  const spVerById = new Map(spVersions.map((v) => [v.id, v]));
  const spAttByVerId = new Map<string, typeof spAttachments>();
  for (const att of spAttachments) {
    const arr = spAttByVerId.get(att.versionId) ?? [];
    arr.push(att);
    spAttByVerId.set(att.versionId, arr);
  }
  const userNameById = new Map(spUsers.map((u) => [u.id, u.name]));

  for (const link of links) {
    const arr = result.get(link.expenseClaimId) ?? [];
    if (link.procurementKind === "general" && link.generalProcurementId) {
      const gp = gpById.get(link.generalProcurementId);
      if (gp) {
        const archiveFile = gp.archiveFileId ? fileById.get(gp.archiveFileId) : null;
        arr.push({
          linkId: link.id,
          procurementId: gp.id,
          procurementKind: "general",
          sortOrder: link.sortOrder,
          code: gp.code,
          scope: gp.scope,
          projectId: gp.projectId,
          companyEntityId: gp.companyEntityId,
          companyName: gp.companyNameSnapshot,
          category: gp.category,
          categoryLabel: GENERAL_PROCUREMENT_CATEGORY_LABELS[gp.category] ?? "其他物资或服务",
          reason: gp.reason,
          estimatedAmount: gp.estimatedAmount ? gp.estimatedAmount.toString() : null,
          applicantUserId: gp.applicantUserId,
          applicantName: gp.applicantNameSnapshot,
          handlerUserId: null,
          handlerName: null,
          status: gp.status,
          requestProtocolVersion: gp.requestProtocolVersion,
          attachments: archiveFile
            ? [
                {
                  fileId: archiveFile.id,
                  originalName: archiveFile.originalName,
                  mimeType: archiveFile.mimeType,
                  sizeBytes: archiveFile.sizeBytes.toString(),
                  category: "archive"
                }
              ]
            : []
        });
      }
    } else if (link.procurementKind === "spot_material" && link.spotProcurementId) {
      const sp = spById.get(link.spotProcurementId);
      if (sp) {
        const ver = sp.currentVersionId ? spVerById.get(sp.currentVersionId) : null;
        const verAttachments = sp.currentVersionId
          ? spAttByVerId.get(sp.currentVersionId) ?? []
          : [];
        const estimated =
          ver?.estimatedTotalAmount != null
            ? ver.estimatedTotalAmount.toString()
            : ver?.totalAmountCents != null
              ? formatMoneyCentsAsPlainYuan(ver.totalAmountCents)
              : null;
        arr.push({
          linkId: link.id,
          procurementId: sp.id,
          procurementKind: "spot_material",
          sortOrder: link.sortOrder,
          code: sp.code,
          scope: "project",
          projectId: sp.projectId,
          companyEntityId: null,
          companyName: null,
          category: null,
          categoryLabel: "零星材料采购",
          reason: ver?.reason ?? "",
          estimatedAmount: estimated,
          applicantUserId: sp.applicantUserId,
          applicantName:
            userNameById.get(sp.applicantUserId) ??
            ver?.applicationNameSnapshot ??
            "",
          handlerUserId: sp.handlerUserId,
          handlerName:
            userNameById.get(sp.handlerUserId) ??
            ver?.purchaserNameSnapshot ??
            "",
          status: sp.status,
          requestProtocolVersion: ver?.requestProtocolVersion ?? 2,
          attachments: verAttachments
            .map((att) => {
              const f = fileById.get(att.fileId);
              if (!f) return null;
              return {
                fileId: f.id,
                originalName: f.originalName,
                mimeType: f.mimeType,
                sizeBytes: f.sizeBytes.toString(),
                category: att.category
              };
            })
            .filter((item): item is NonNullable<typeof item> => item !== null)
        });
      }
    }
    result.set(link.expenseClaimId, arr);
  }

  return result;
}

export interface LinkedClaimInvoiceAttachment {
  attachmentId: string;
  fileId: string;
  originalName: string;
  mimeType: string;
  sizeBytes: string;
  expenseClaimId: string;
  expenseClaimCode: string;
}

export interface GeneralProcurementLinkedClaimItem {
  id: string;
  code: string;
  claimType: string;
  status: string;
  payeeNameSnapshot: string | null;
  applicantNameSnapshot: string;
  handledByNameSnapshot: string;
  handledByUserId: string;
  applicantUserId: string | null;
  requestedAmountCents: bigint;
  companyPayableAmountCents?: bigint;
  loanOffsetAmountCents?: bigint;
  voidedRemainingAmountCents: bigint;
  refundedAmountCents: bigint;
  effectiveAmountCents: bigint;
  fundedAmountCents: bigint;
  netPaidAmountCents: bigint;
  createdAt: Date;
  linkedProcurementCount: number;
  linkedProcurementCodes: string[];
  viaProcurementLink: boolean;
}

export function effectiveLinkedClaimOccupiedAmountCents(claim: {
  claimType: string;
  status: string;
  requestedAmountCents: bigint;
  companyPayableAmountCents?: bigint | null;
  voidedRemainingAmountCents?: bigint | null;
}): bigint {
  const voided = claim.voidedRemainingAmountCents ?? 0n;
  if (
    claim.claimType === "incidental_expense" &&
    ["approved_pending_payment", "partially_paid", "paid"].includes(claim.status) &&
    typeof claim.companyPayableAmountCents === "bigint"
  ) {
    return claim.companyPayableAmountCents >= 0n ? claim.companyPayableAmountCents : 0n;
  }
  return claim.requestedAmountCents > voided ? claim.requestedAmountCents - voided : 0n;
}

export function effectiveLinkedClaimNetPaidAmountCents(claim: {
  fundedAmountCents: bigint;
  refundedAmountCents?: bigint | null;
}): bigint {
  const refunded = claim.refundedAmountCents ?? 0n;
  return claim.fundedAmountCents > refunded ? claim.fundedAmountCents - refunded : 0n;
}

export async function loadClaimRefundedCentsMap(
  db: {
    expenseClaimPaymentExecution?: { findMany?: unknown };
    paymentExecutionRefund?: { findMany?: unknown };
  },
  claimIds: readonly string[]
): Promise<Map<string, bigint>> {
  const refundedByClaimId = new Map<string, bigint>();
  if (
    claimIds.length === 0 ||
    typeof db.expenseClaimPaymentExecution?.findMany !== "function" ||
    typeof db.paymentExecutionRefund?.findMany !== "function"
  ) {
    return refundedByClaimId;
  }
  const executions = await (
    db.expenseClaimPaymentExecution.findMany as (args: unknown) => Promise<
      Array<{ id: string; expenseClaimId: string }>
    >
  )({
    where: { expenseClaimId: { in: [...claimIds] }, status: "confirmed" },
    select: { id: true, expenseClaimId: true }
  });
  if (!executions.length) return refundedByClaimId;
  const claimIdByExecId = new Map(
    executions.map((item) => [item.id, item.expenseClaimId])
  );
  const refunds = await (
    db.paymentExecutionRefund.findMany as (args: unknown) => Promise<
      Array<{ expenseClaimPaymentExecutionId: string | null; amountCents: bigint }>
    >
  )({
    where: {
      executionType: "expense_claim_payment_execution",
      expenseClaimPaymentExecutionId: { in: executions.map((item) => item.id) }
    },
    select: { expenseClaimPaymentExecutionId: true, amountCents: true }
  });
  for (const refund of refunds) {
    if (!refund.expenseClaimPaymentExecutionId) continue;
    const claimId = claimIdByExecId.get(refund.expenseClaimPaymentExecutionId);
    if (!claimId) continue;
    refundedByClaimId.set(
      claimId,
      (refundedByClaimId.get(claimId) ?? 0n) + refund.amountCents
    );
  }
  return refundedByClaimId;
}

export async function loadProcurementInvoiceAttachmentsForClaims(
  db: {
    expenseClaimAttachment?: { findMany?: unknown };
    fileObject?: { findMany?: unknown };
  },
  claims: ReadonlyArray<{ id: string; code: string; status: string }>
): Promise<LinkedClaimInvoiceAttachment[]> {
  const nonDraftClaims = claims.filter((c) => c.status !== "draft");
  if (
    nonDraftClaims.length === 0 ||
    typeof db.expenseClaimAttachment?.findMany !== "function"
  ) {
    return [];
  }
  const claimIds = nonDraftClaims.map((c) => c.id);
  const claimCodeById = new Map(nonDraftClaims.map((c) => [c.id, c.code]));
  const attachments = await (
    db.expenseClaimAttachment.findMany as (args: unknown) => Promise<
      Array<{
        id: string;
        expenseClaimId: string;
        fileId: string;
      }>
    >
  )({
    where: {
      expenseClaimId: { in: claimIds },
      category: "invoice",
      removedAt: null
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, expenseClaimId: true, fileId: true }
  });
  if (attachments.length === 0) {
    return [];
  }
  const fileIds = [...new Set(attachments.map((a) => a.fileId))];
  const files =
    typeof db.fileObject?.findMany === "function"
      ? await (
          db.fileObject.findMany as (args: unknown) => Promise<
            Array<{
              id: string;
              originalName: string;
              mimeType: string;
              sizeBytes: bigint;
            }>
          >
        )({
          where: { id: { in: fileIds } },
          select: {
            id: true,
            originalName: true,
            mimeType: true,
            sizeBytes: true
          }
        })
      : [];
  const fileById = new Map(files.map((f) => [f.id, f]));
  return attachments.flatMap((att) => {
    const file = fileById.get(att.fileId);
    if (!file) return [];
    return [
      {
        attachmentId: att.id,
        fileId: file.id,
        originalName: file.originalName,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes.toString(),
        expenseClaimId: att.expenseClaimId,
        expenseClaimCode: claimCodeById.get(att.expenseClaimId) ?? ""
      }
    ];
  });
}

export async function loadGeneralProcurementLinkedClaims(
  db: {
    expenseClaim?: { findMany?: unknown };
    expenseClaimProcurementLink?: { findMany?: unknown };
    expenseClaimPaymentExecution?: { findMany?: unknown };
    paymentExecutionRefund?: { findMany?: unknown };
  },
  procurementId: string
): Promise<{
  claims: GeneralProcurementLinkedClaimItem[];
  activeBatchBlocked: boolean;
}> {
  const directClaims =
    typeof db.expenseClaim?.findMany === "function"
      ? await (
          db.expenseClaim.findMany as (args: unknown) => Promise<
            Array<{
              id: string;
              code: string;
              claimType: string;
              status: string;
              payeeNameSnapshot: string | null;
              applicantNameSnapshot: string;
              handledByNameSnapshot?: string | null;
              handledByUserId: string;
              applicantUserId: string | null;
              requestedAmountCents: bigint;
              companyPayableAmountCents?: bigint;
              loanOffsetAmountCents?: bigint;
              voidedRemainingAmountCents?: bigint;
              fundedAmountCents: bigint;
              createdAt: Date;
            }>
          >
        )({
          where: { generalProcurementId: procurementId },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: {
            id: true,
            code: true,
            claimType: true,
            status: true,
            payeeNameSnapshot: true,
            applicantNameSnapshot: true,
            handledByNameSnapshot: true,
            handledByUserId: true,
            applicantUserId: true,
            requestedAmountCents: true,
            companyPayableAmountCents: true,
            loanOffsetAmountCents: true,
            voidedRemainingAmountCents: true,
            fundedAmountCents: true,
            createdAt: true
          }
        })
      : [];

  const activeLinkRows =
    typeof db.expenseClaimProcurementLink?.findMany === "function"
      ? await (
          db.expenseClaimProcurementLink.findMany as (args: unknown) => Promise<
            Array<{
              expenseClaimId: string;
              expenseClaim: {
                id: string;
                code: string;
                claimType: string;
                status: string;
                payeeNameSnapshot: string | null;
                applicantNameSnapshot: string;
                handledByNameSnapshot?: string | null;
                handledByUserId: string;
                applicantUserId: string | null;
                requestedAmountCents: bigint;
                companyPayableAmountCents?: bigint;
                loanOffsetAmountCents?: bigint;
                voidedRemainingAmountCents?: bigint;
                fundedAmountCents: bigint;
                createdAt: Date;
              };
            }>
          >
        )({
          where: { generalProcurementId: procurementId, isActive: true },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: {
            expenseClaimId: true,
            expenseClaim: {
              select: {
                id: true,
                code: true,
                claimType: true,
                status: true,
                payeeNameSnapshot: true,
                applicantNameSnapshot: true,
                handledByNameSnapshot: true,
                handledByUserId: true,
                applicantUserId: true,
                requestedAmountCents: true,
                companyPayableAmountCents: true,
                loanOffsetAmountCents: true,
                voidedRemainingAmountCents: true,
                fundedAmountCents: true,
                createdAt: true
              }
            }
          }
        })
      : [];

  const linkClaimIds = [
    ...new Set(activeLinkRows.map((row) => row.expenseClaimId))
  ];
  const fundedClaimIds = [
    ...new Set(
      [...directClaims, ...activeLinkRows.map((row) => row.expenseClaim)]
        .filter((claim) => claim.fundedAmountCents > 0n)
        .map((claim) => claim.id)
    )
  ];
  const [siblingLinks, refundedByClaimId] = await Promise.all([
    linkClaimIds.length > 0 &&
    typeof db.expenseClaimProcurementLink?.findMany === "function"
      ? (
          db.expenseClaimProcurementLink.findMany as (args: unknown) => Promise<
            Array<{
              expenseClaimId: string;
              generalProcurement: { code: string } | null;
            }>
          >
        )({
          where: { expenseClaimId: { in: linkClaimIds }, isActive: true },
          orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
          select: {
            expenseClaimId: true,
            generalProcurement: { select: { code: true } }
          }
        })
      : Promise.resolve([]),
    loadClaimRefundedCentsMap(db, fundedClaimIds)
  ]);

  const codesByClaimId = new Map<string, string[]>();
  for (const s of siblingLinks) {
    const arr = codesByClaimId.get(s.expenseClaimId) ?? [];
    if (s.generalProcurement?.code) {
      arr.push(s.generalProcurement.code);
    }
    codesByClaimId.set(s.expenseClaimId, arr);
  }

  const byId = new Map<string, GeneralProcurementLinkedClaimItem>();
  for (const c of directClaims) {
    const voidedRemainingAmountCents = c.voidedRemainingAmountCents ?? 0n;
    const refundedAmountCents = refundedByClaimId.get(c.id) ?? 0n;
    byId.set(c.id, {
      ...c,
      handledByNameSnapshot: c.handledByNameSnapshot ?? c.applicantNameSnapshot,
      voidedRemainingAmountCents,
      refundedAmountCents,
      effectiveAmountCents: effectiveLinkedClaimOccupiedAmountCents({
        ...c,
        voidedRemainingAmountCents
      }),
      netPaidAmountCents: effectiveLinkedClaimNetPaidAmountCents({
        fundedAmountCents: c.fundedAmountCents,
        refundedAmountCents
      }),
      linkedProcurementCount: 1,
      linkedProcurementCodes: [],
      viaProcurementLink: false
    });
  }
  for (const row of activeLinkRows) {
    const c = row.expenseClaim;
    const codes = codesByClaimId.get(c.id) ?? [];
    const voidedRemainingAmountCents = c.voidedRemainingAmountCents ?? 0n;
    const refundedAmountCents = refundedByClaimId.get(c.id) ?? 0n;
    byId.set(c.id, {
      ...c,
      handledByNameSnapshot: c.handledByNameSnapshot ?? c.applicantNameSnapshot,
      voidedRemainingAmountCents,
      refundedAmountCents,
      effectiveAmountCents: effectiveLinkedClaimOccupiedAmountCents({
        ...c,
        voidedRemainingAmountCents
      }),
      netPaidAmountCents: effectiveLinkedClaimNetPaidAmountCents({
        fundedAmountCents: c.fundedAmountCents,
        refundedAmountCents
      }),
      linkedProcurementCount: codes.length || 1,
      linkedProcurementCodes: codes,
      viaProcurementLink: true
    });
  }

  const claims = [...byId.values()].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime()
  );
  return { claims, activeBatchBlocked: false };
}

export async function loadSpotProcurementLinkedClaims(
  db: {
    expenseClaim?: { findMany?: unknown };
    expenseClaimProcurementLink?: { findMany?: unknown };
    expenseClaimPaymentExecution?: { findMany?: unknown };
    paymentExecutionRefund?: { findMany?: unknown };
  },
  procurementId: string
): Promise<GeneralProcurementLinkedClaimItem[]> {
  const directClaims =
    typeof db.expenseClaim?.findMany === "function"
      ? await (
          db.expenseClaim.findMany as (args: unknown) => Promise<
            Array<{
              id: string;
              code: string;
              claimType: string;
              status: string;
              payeeNameSnapshot: string | null;
              applicantNameSnapshot: string;
              handledByNameSnapshot?: string | null;
              handledByUserId: string;
              applicantUserId: string | null;
              requestedAmountCents: bigint;
              companyPayableAmountCents?: bigint;
              loanOffsetAmountCents?: bigint;
              voidedRemainingAmountCents?: bigint;
              fundedAmountCents: bigint;
              createdAt: Date;
            }>
          >
        )({
          where: { spotProcurementId: procurementId },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: {
            id: true,
            code: true,
            claimType: true,
            status: true,
            payeeNameSnapshot: true,
            applicantNameSnapshot: true,
            handledByNameSnapshot: true,
            handledByUserId: true,
            applicantUserId: true,
            requestedAmountCents: true,
            companyPayableAmountCents: true,
            loanOffsetAmountCents: true,
            voidedRemainingAmountCents: true,
            fundedAmountCents: true,
            createdAt: true
          }
        })
      : [];

  const activeLinkRows =
    typeof db.expenseClaimProcurementLink?.findMany === "function"
      ? await (
          db.expenseClaimProcurementLink.findMany as (args: unknown) => Promise<
            Array<{
              expenseClaimId: string;
              expenseClaim: {
                id: string;
                code: string;
                claimType: string;
                status: string;
                payeeNameSnapshot: string | null;
                applicantNameSnapshot: string;
                handledByNameSnapshot?: string | null;
                handledByUserId: string;
                applicantUserId: string | null;
                requestedAmountCents: bigint;
                companyPayableAmountCents?: bigint;
                loanOffsetAmountCents?: bigint;
                voidedRemainingAmountCents?: bigint;
                fundedAmountCents: bigint;
                createdAt: Date;
              };
            }>
          >
        )({
          where: { spotProcurementId: procurementId, isActive: true },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: {
            expenseClaimId: true,
            expenseClaim: {
              select: {
                id: true,
                code: true,
                claimType: true,
                status: true,
                payeeNameSnapshot: true,
                applicantNameSnapshot: true,
                handledByNameSnapshot: true,
                handledByUserId: true,
                applicantUserId: true,
                requestedAmountCents: true,
                companyPayableAmountCents: true,
                loanOffsetAmountCents: true,
                voidedRemainingAmountCents: true,
                fundedAmountCents: true,
                createdAt: true
              }
            }
          }
        })
      : [];

  const linkClaimIds = [
    ...new Set(activeLinkRows.map((row) => row.expenseClaimId))
  ];
  const fundedClaimIds = [
    ...new Set(
      [...directClaims, ...activeLinkRows.map((row) => row.expenseClaim)]
        .filter((claim) => claim.fundedAmountCents > 0n)
        .map((claim) => claim.id)
    )
  ];
  const [siblingLinks, refundedByClaimId] = await Promise.all([
    linkClaimIds.length > 0 &&
    typeof db.expenseClaimProcurementLink?.findMany === "function"
      ? (
          db.expenseClaimProcurementLink.findMany as (args: unknown) => Promise<
            Array<{
              expenseClaimId: string;
              spotProcurement: { code: string } | null;
            }>
          >
        )({
          where: { expenseClaimId: { in: linkClaimIds }, isActive: true },
          orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
          select: {
            expenseClaimId: true,
            spotProcurement: { select: { code: true } }
          }
        })
      : Promise.resolve([]),
    loadClaimRefundedCentsMap(db, fundedClaimIds)
  ]);

  const codesByClaimId = new Map<string, string[]>();
  for (const s of siblingLinks) {
    const arr = codesByClaimId.get(s.expenseClaimId) ?? [];
    if (s.spotProcurement?.code) {
      arr.push(s.spotProcurement.code);
    }
    codesByClaimId.set(s.expenseClaimId, arr);
  }

  const byId = new Map<string, GeneralProcurementLinkedClaimItem>();
  for (const c of directClaims) {
    const voidedRemainingAmountCents = c.voidedRemainingAmountCents ?? 0n;
    const refundedAmountCents = refundedByClaimId.get(c.id) ?? 0n;
    byId.set(c.id, {
      ...c,
      handledByNameSnapshot: c.handledByNameSnapshot ?? c.applicantNameSnapshot,
      voidedRemainingAmountCents,
      refundedAmountCents,
      effectiveAmountCents: effectiveLinkedClaimOccupiedAmountCents({
        ...c,
        voidedRemainingAmountCents
      }),
      netPaidAmountCents: effectiveLinkedClaimNetPaidAmountCents({
        fundedAmountCents: c.fundedAmountCents,
        refundedAmountCents
      }),
      linkedProcurementCount: 1,
      linkedProcurementCodes: [],
      viaProcurementLink: false
    });
  }
  for (const row of activeLinkRows) {
    const c = row.expenseClaim;
    const codes = codesByClaimId.get(c.id) ?? [];
    const voidedRemainingAmountCents = c.voidedRemainingAmountCents ?? 0n;
    const refundedAmountCents = refundedByClaimId.get(c.id) ?? 0n;
    byId.set(c.id, {
      ...c,
      handledByNameSnapshot: c.handledByNameSnapshot ?? c.applicantNameSnapshot,
      voidedRemainingAmountCents,
      refundedAmountCents,
      effectiveAmountCents: effectiveLinkedClaimOccupiedAmountCents({
        ...c,
        voidedRemainingAmountCents
      }),
      netPaidAmountCents: effectiveLinkedClaimNetPaidAmountCents({
        fundedAmountCents: c.fundedAmountCents,
        refundedAmountCents
      }),
      linkedProcurementCount: codes.length || 1,
      linkedProcurementCodes: codes,
      viaProcurementLink: true
    });
  }

  return [...byId.values()].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime()
  );
}
