import { generalRequestEstimateText } from "./general-procurement-request-facts";
import { GeneralProcurementRequestService, loadGeneralProcurementCloseAttachments } from "./general-procurement-request.service";
import { GENERAL_PROCUREMENT_ENTRY_DEFINITION, GENERAL_PROCUREMENT_REQUEST_ENTRY_DEFINITION } from "./general-procurement-entry.definition";
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional } from "@nestjs/common";
import { Prisma, type GeneralProcurement } from "@prisma/client";
import type { RoleKey } from "@jiangkong/shared-domain";
import { AuthService } from "../auth/auth.service";
import { isActiveSuperAdmin } from "../auth/super-admin-check";
import { loadActiveApprovalSummaries } from "../approval/active-approval-summary";
import { resolveRoleHolderNamesBatch } from "../approval/pending-handler-display";
import { loadLatestApprovalRejections } from "../approval/latest-approval-rejection";
import { resolveApprovalReviewIdentity, type FrozenApprovalNode } from "../approval/approval-review-identity";
import { snapshotApprovalSignature , withApprovalIdentity } from "../approval/approval-signature-snapshot";
import {
  assertCanWithdrawApprovalInstanceBeforeFirstApproval,
  canWithdrawBeforeFirstApprovalFromLoaded
} from "../approval/approval-withdrawal-guard";
import { FileService } from "../file/file.service";
import { GENERAL_PROCUREMENT_CATEGORIES, GENERAL_PROCUREMENT_STATUS_LABELS, LEGACY_GENERAL_PROCUREMENT_CATEGORIES } from "@jiangkong/shared-domain";
import { AuditService } from "../audit/audit.service";
import { DownloadAnomalyMonitorService } from "../security/download-anomaly-monitor.service";
import { exportBusinessLedger } from "../core-flow/business-ledger-export";
import {
  LEDGER_DATE_FORMAT,
  LEDGER_MONEY_FORMAT,
  type LedgerExcelColumn
} from "../core-flow/ledger-excel";
import {
  normalizeLedgerExportQuery,
  type NormalizedLedgerExportQuery
} from "../core-flow/ledger-export-query";
import {
  effectiveLinkedClaimNetPaidAmountCents,
  effectiveLinkedClaimOccupiedAmountCents,
  loadClaimRefundedCentsMap,
  loadGeneralProcurementLinkedClaims,
  loadProcurementInvoiceAttachmentsForClaims
} from "../expense-claim/expense-claim-procurement-links";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { BusinessNumberingService } from "../business-number/business-numbering.service";
import { PrismaService } from "../database/prisma.service";
import { lockMasterDataRow } from "../master-data/master-data-lifecycle";
import { formatMoneyCentsAsPlainYuan, parseMoneyCentsInput } from "../money/decimal-money";
import { canReadGeneralProcurement, generalProcurementActor } from "./general-procurement-access";
import type { AbandonGeneralProcurementDto, CloseGeneralProcurementDto, ListGeneralProcurementDto, CreateGeneralProcurementDto, ReviewGeneralProcurementDto, UpdateGeneralProcurementDto, WithdrawGeneralProcurementDto, ArchiveGeneralProcurementDto } from "./general-procurement.dto";

@Injectable()
export class GeneralProcurementService {
  constructor(private readonly prisma: PrismaService, private readonly visibility: ProjectVisibilityService,
    _numbering: BusinessNumberingService, private readonly audit: AuditService, private readonly auth: AuthService, private readonly files: FileService, private readonly requests: GeneralProcurementRequestService, @Optional() private readonly downloadAnomalyMonitor?: DownloadAnomalyMonitorService) {}

  async options(actorUserId: string) {
    await this.listRoles(actorUserId);
    const visible = await this.visibility.visibleProjectIds(actorUserId);
    const [projects, companies] = await Promise.all([
      this.prisma.project.findMany({ where: { id: { in: visible }, isActive: true }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
      this.prisma.companyEntity.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: "asc" } })
    ]);
    return { entryDefinition: GENERAL_PROCUREMENT_ENTRY_DEFINITION, requestEntryDefinition: GENERAL_PROCUREMENT_REQUEST_ENTRY_DEFINITION, projects, companies, categories: GENERAL_PROCUREMENT_CATEGORIES,
      canCreate: true, canCreateCompanyDaily: true };
  }

  private async listRoles(actorUserId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: actorUserId }, select: { isActive: true } });
    if (!user?.isActive) throw new ForbiddenException("当前账号不存在或已停用");
    const [assignments, members] = await Promise.all([
      this.prisma.userPosition.findMany({ where: { userId: actorUserId }, select: { positionId: true, projectId: true } }),
      this.prisma.projectMember.findMany({ where: { userId: actorUserId }, select: { positionKey: true, projectId: true } })
    ]);
    const positions = await this.prisma.position.findMany({ where: { id: { in: assignments.map((item) => item.positionId) } }, select: { id: true, key: true } });
    return [...assignments.map((item) => ({ key: positions.find((position) => position.id === item.positionId)?.key ?? "", projectId: item.projectId })),
      ...members.map((item) => ({ key: item.positionKey, projectId: item.projectId }))];
  }

  async list(actorUserId: string, query: ListGeneralProcurementDto) {
    const normalized = normalizeLedgerExportQuery(query as unknown as Record<string, unknown>);
    const where = await this.ledgerWhere(actorUserId, query, normalized);
    const orderBy = this.ledgerOrderBy(normalized);
    const rows = await this.prisma.generalProcurement.findMany({
      where,
      orderBy,
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize
    });
    const items = await this.toLedgerItems(rows, actorUserId);
    return {
      items,
      total: await this.prisma.generalProcurement.count({ where }),
      page: query.page,
      pageSize: query.pageSize,
      filters: {
        projectId: normalized.projectId ?? null,
        dateFrom: normalized.dateFrom ?? null,
        dateTo: normalized.dateTo ?? null,
        status: normalized.status ?? null,
        keyword: normalized.keyword ?? null,
        sort: normalized.sortField
          ? `${normalized.sortField}:${normalized.sortDirection}`
          : null
      },
      columns: GENERAL_PROCUREMENT_LEDGER_COLUMNS.map((column) => ({
        key: String(column.key),
        header: column.header,
        required: Boolean(column.required)
      }))
    };
  }

  /**
   * 综合采购台账导出：与列表共用 `ledgerWhere`（同一访问范围）与
   * `toLedgerItems`，导出全部筛选后的可见记录；不是当前页。
   */
  async exportLedger(
    actorUserId: string,
    rawQuery?: Record<string, unknown>
  ): Promise<{ buffer: Buffer; fileName: string }> {
    const normalized = normalizeLedgerExportQuery(rawQuery);
    const rawScope =
      typeof rawQuery?.scope === "string" ? rawQuery.scope.trim() : undefined;
    const scope =
      rawScope === "project" || rawScope === "company_daily" || rawScope === "all"
        ? rawScope
        : undefined;
    const query = {
      page: 1,
      pageSize: 1,
      search: normalized.keyword,
      status: normalized.status ?? "all",
      ...(scope ? { scope } : {})
    } as ListGeneralProcurementDto;
    const where = await this.ledgerWhere(actorUserId, query, normalized);
    const rows = await this.prisma.generalProcurement.findMany({
      where,
      orderBy: this.ledgerOrderBy(normalized)
    });
    const items = await this.toLedgerItems(rows, actorUserId);
    return exportBusinessLedger({
      prisma: this.prisma,
      audit: this.audit,
      downloadAnomalyMonitor: this.downloadAnomalyMonitor,
      actorUserId,
      action: "general_procurement.ledger.export",
      businessType: "general_procurement_ledger",
      scope: "all_filtered_visible_general_procurements",
      sheetName: "综合采购台账",
      fileNamePrefix: "综合采购台账",
      columns: GENERAL_PROCUREMENT_LEDGER_COLUMNS,
      rows: items.map((item) => {
        const mergedNotes = (item.mergedReimbursements ?? [])
          .filter((entry) => entry.linkedProcurementCount > 1)
          .map(
            (entry) =>
              `合并报销（共${entry.linkedProcurementCount}单合计¥${formatMoneyCentsAsPlainYuan(BigInt(entry.totalAmountCents))}，单号${entry.claimCode}）`
          );
        return {
          ...item,
          projectName: item.projectName,
          estimatedAmountYuan: generalLedgerAmountYuan(item),
          actualAmountYuan:
            item.actualAmountCents === null
              ? null
              : formatMoneyCentsAsPlainYuan(BigInt(item.actualAmountCents)),
          mergedReimbursementNote: mergedNotes.length ? mergedNotes.join("；") : "—",
          updatedAtIso: item.updatedAt,
          createdAtIso: item.createdAt
        };
      }),
      totals: { label: "合计", note: "不含待确定金额及合并报销整单金额" },
      columnKeys: normalized.columnKeys,
      filters: normalized,
      visibleProjectCount: 0
    });
  }

  private async ledgerWhere(
    actorUserId: string,
    query: ListGeneralProcurementDto,
    normalized: NormalizedLedgerExportQuery
  ): Promise<Prisma.GeneralProcurementWhereInput> {
    const roles = await this.listRoles(actorUserId);
    const all = roles.some((role) => !role.projectId && ["chairman", "general_manager", "deputy_general_manager", "comprehensive_director", "comprehensive_staff", "super_admin"].includes(role.key));
    const financeGlobal = roles.some((role) => !role.projectId && ["general_manager", "deputy_general_manager", "finance_director", "finance_staff", "finance_accountant"].includes(role.key));
    const managedProjects = roles.filter((role) => role.key === "project_manager" && role.projectId).map((role) => role.projectId!);
    const comprehensiveProjects = roles.filter(role => ["comprehensive_director", "comprehensive_staff"].includes(role.key) && role.projectId).map(role => role.projectId!);
    const financeProjects = roles.filter((role) => ["finance_director", "finance_staff", "finance_accountant"].includes(role.key) && role.projectId).map((role) => role.projectId!);
    const access: Prisma.GeneralProcurementWhereInput = all ? {} : { OR: [
      { applicantUserId: actorUserId }, { projectId: { in: managedProjects } }, { projectId: { in: comprehensiveProjects } },
      ...(financeGlobal ? [{ requestProtocolVersion: 2 }] : financeProjects.length ? [{ requestProtocolVersion: 2, projectId: { in: financeProjects } }] : []),
      { status: { in: ["archived", "closed"] }, ...(financeGlobal ? {} : { projectId: { in: financeProjects } }) }
    ] };
    // 草稿与退回草稿严格仅创建人本人可见（含 super_admin 在内无豁免）
    const draftOwnerGuard: Prisma.GeneralProcurementWhereInput = {
      OR: [
        { status: { notIn: ["draft", "returned"] } },
        { applicantUserId: actorUserId }
      ]
    };
    const search = normalized.keyword?.trim() ?? query.search?.trim();
    const [matchedProjects, matchedPayeeClaims, matchedLinkClaims] = search
      ? await Promise.all([
          this.prisma.project.findMany({ where: { name: { contains: search, mode: "insensitive" } }, select: { id: true } }),
          typeof this.prisma.expenseClaim?.findMany === "function"
            ? this.prisma.expenseClaim.findMany({
                where: {
                  generalProcurementId: { not: null },
                  AND: [
                    { OR: [{ status: { not: "draft" } }, { handledByUserId: actorUserId }] },
                    {
                      OR: [
                        { code: { contains: search, mode: "insensitive" } },
                        { payeeNameSnapshot: { contains: search, mode: "insensitive" } },
                        { applicantNameSnapshot: { contains: search, mode: "insensitive" } },
                        { handledByNameSnapshot: { contains: search, mode: "insensitive" } }
                      ]
                    }
                  ]
                },
                select: { generalProcurementId: true }
              })
            : Promise.resolve([]),
          typeof this.prisma.expenseClaimProcurementLink?.findMany === "function"
            ? this.prisma.expenseClaimProcurementLink.findMany({
                where: {
                  generalProcurementId: { not: null },
                  isActive: true,
                  expenseClaim: {
                    AND: [
                      { OR: [{ status: { not: "draft" } }, { handledByUserId: actorUserId }] },
                      {
                        OR: [
                          { code: { contains: search, mode: "insensitive" } },
                          { payeeNameSnapshot: { contains: search, mode: "insensitive" } },
                          { applicantNameSnapshot: { contains: search, mode: "insensitive" } },
                          { handledByNameSnapshot: { contains: search, mode: "insensitive" } }
                        ]
                      }
                    ]
                  }
                },
                select: { generalProcurementId: true }
              })
            : Promise.resolve([])
        ])
      : [[], [], []];
    const matchedClaimProcurementIds = [
      ...new Set([
        ...matchedPayeeClaims.map((claim) => claim.generalProcurementId),
        ...matchedLinkClaims.map((link) => link.generalProcurementId)
      ].filter((id): id is string => Boolean(id)))
    ];
    const status = query.status && query.status !== "all" ? query.status : undefined;
    const scopeFilter = query.scope && query.scope !== "all" ? query.scope : undefined;
    const statusClause: Prisma.GeneralProcurementWhereInput[] = !status
      ? [{ status: { not: "abandoned" } }]
      : status === "drafts"
        ? [{ status: { in: ["draft", "returned"] } }]
        : status === "ended" || status === "abandoned"
          ? [{ status: "abandoned" }]
          : [{ status }];
    return {
      AND: [
        access,
        draftOwnerGuard,
        ...(scopeFilter ? [{ scope: scopeFilter }] : []),
        ...(normalized.projectId ? [{ projectId: normalized.projectId }] : []),
        ...statusClause,
        ...(normalized.dateFrom || normalized.dateTo
          ? [{
              updatedAt: {
                ...(normalized.dateFrom
                  ? { gte: new Date(`${normalized.dateFrom}T00:00:00+08:00`) }
                  : {}),
                ...(normalized.dateTo
                  ? { lte: new Date(`${normalized.dateTo}T23:59:59.999+08:00`) }
                  : {})
              }
            }]
          : []),
        ...(search
          ? [{
              OR: [
                { code: { contains: search, mode: "insensitive" as const } },
                { reason: { contains: search, mode: "insensitive" as const } },
                { applicantNameSnapshot: { contains: search, mode: "insensitive" as const } },
                { companyNameSnapshot: { contains: search, mode: "insensitive" as const } },
                { projectId: { in: matchedProjects.map((project) => project.id) } },
                ...(matchedClaimProcurementIds.length ? [{ id: { in: matchedClaimProcurementIds } }] : [])
              ]
            }]
          : [])
      ]
    };
  }

  private ledgerOrderBy(
    normalized: NormalizedLedgerExportQuery
  ): Prisma.GeneralProcurementOrderByWithRelationInput[] {
    const direction = normalized.sortDirection;
    switch (normalized.sortField) {
      case "createdAt":
        return [{ createdAt: direction }, { id: "desc" }];
      case "updatedAt":
        return [{ updatedAt: direction }, { id: "desc" }];
      case "estimatedAmount":
        return [{ estimatedAmount: direction }, { id: "desc" }];
      case "code":
        return [{ code: direction }, { id: "desc" }];
      default:
        return [{ createdAt: "desc" }, { id: "desc" }];
    }
  }

  private async toLedgerItems(rows: GeneralProcurement[], actorUserId?: string) {
    if (!rows.length) return [];
    const projectIds = rows.flatMap((row) => row.projectId ? [row.projectId] : []);
    const pendingApprovalIds = rows
      .filter((row) => row.status === "approval_pending")
      .map((row) => row.id);
    const rejectionCandidateIds = rows
      .filter((row) => row.status === "returned" || row.status === "draft")
      .map((row) => row.id);
    const [projects, batches, linkedClaims, linkedProcurementLinks, activeApprovals, latestRejections, procurementHandlers] = await Promise.all([
      this.prisma.project.findMany({
        where: { id: { in: projectIds } },
        select: { id: true, name: true }
      }),
      this.prisma.actualPurchaseBatch.findMany({
        where: { kind: "general", procurementId: { in: rows.map((row) => row.id) } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: {
          procurementId: true,
          supplierName: true,
          effectiveTotalAmountCents: true
        }
      }),
      typeof this.prisma.expenseClaim?.findMany === "function"
        ? this.prisma.expenseClaim.findMany({
            where: {
              generalProcurementId: { in: rows.map((row) => row.id) },
              status: { notIn: ["rejected", "voided", "withdrawn", "abandoned"] }
            },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            select: {
              id: true,
              code: true,
              claimType: true,
              status: true,
              handledByUserId: true,
              generalProcurementId: true,
              payeeNameSnapshot: true,
              applicantNameSnapshot: true,
              requestedAmountCents: true,
              companyPayableAmountCents: true,
              voidedRemainingAmountCents: true,
              fundedAmountCents: true,
              createdAt: true
            }
          })
        : Promise.resolve([]),
      typeof this.prisma.expenseClaimProcurementLink?.findMany === "function"
        ? this.prisma.expenseClaimProcurementLink.findMany({
            where: {
              generalProcurementId: { in: rows.map((row) => row.id) },
              isActive: true
            },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            select: {
              generalProcurementId: true,
              expenseClaimId: true,
              expenseClaim: {
                select: {
                  id: true,
                  code: true,
                  claimType: true,
                  status: true,
                  handledByUserId: true,
                  payeeNameSnapshot: true,
                  applicantNameSnapshot: true,
                  requestedAmountCents: true,
                  companyPayableAmountCents: true,
                  voidedRemainingAmountCents: true,
                  fundedAmountCents: true,
                  createdAt: true
                }
              }
            }
          })
        : Promise.resolve([]),
      loadActiveApprovalSummaries(this.prisma, "general_procurement", pendingApprovalIds, {
        projectIdByBusinessId: new Map(rows.map((row) => [row.id, row.projectId])),
        prioritizeUserId: actorUserId
      }),
      loadLatestApprovalRejections(this.prisma, "general_procurement", rejectionCandidateIds),
      resolveRoleHolderNamesBatch(
        this.prisma,
        rows.flatMap((row) =>
          row.status === "approved_pending_procurement"
            ? [{
                key: row.id,
                roleKeys: ["comprehensive_director", "comprehensive_staff"] as const,
                scope: "global" as const
              }]
            : []
        )
      )
    ]);
    const linkedReimbursementClaimIds = [
      ...new Set(linkedProcurementLinks.map((link) => link.expenseClaimId))
    ];
    const fundedLinkedClaimIds = [
      ...new Set(
        [
          ...linkedClaims,
          ...linkedProcurementLinks.map((link) => link.expenseClaim)
        ]
          .filter((claim) => (claim.fundedAmountCents ?? 0n) > 0n)
          .map((claim) => claim.id)
      )
    ];
    const [allSiblingLinks, refundedByClaimId] = await Promise.all([
      linkedReimbursementClaimIds.length > 0 &&
      typeof this.prisma.expenseClaimProcurementLink?.findMany === "function"
        ? this.prisma.expenseClaimProcurementLink.findMany({
            where: { expenseClaimId: { in: linkedReimbursementClaimIds }, isActive: true },
            select: { expenseClaimId: true }
          })
        : Promise.resolve([]),
      loadClaimRefundedCentsMap(this.prisma, fundedLinkedClaimIds)
    ]);
    const linkedCountByClaimId = new Map<string, number>();
    for (const s of allSiblingLinks) {
      linkedCountByClaimId.set(s.expenseClaimId, (linkedCountByClaimId.get(s.expenseClaimId) ?? 0) + 1);
    }
    const projectNameById = new Map(projects.map((project) => [project.id, project.name]));
    const batchByProcurementId = new Map<string, (typeof batches)[number]>();
    for (const batch of batches) {
      if (!batchByProcurementId.has(batch.procurementId)) {
        batchByProcurementId.set(batch.procurementId, batch);
      }
    }
    const claimsByProcurementId = new Map<string, Array<{
      id: string;
      code: string;
      claimType: string;
      status: string;
      handledByUserId?: string;
      payeeNameSnapshot: string | null;
      applicantNameSnapshot: string;
      requestedAmountCents: bigint;
      effectiveAmountCents: bigint;
      fundedAmountCents: bigint;
      netPaidAmountCents: bigint;
      linkedProcurementCount: number;
      viaProcurementLink: boolean;
      createdAtMs: number;
    }>>();
    for (const claim of linkedClaims) {
      if (!claim.generalProcurementId) continue;
      const bucket = claimsByProcurementId.get(claim.generalProcurementId) ?? [];
      const funded = claim.fundedAmountCents ?? 0n;
      bucket.push({
        ...claim,
        effectiveAmountCents: effectiveLinkedClaimOccupiedAmountCents(claim),
        fundedAmountCents: funded,
        netPaidAmountCents: effectiveLinkedClaimNetPaidAmountCents({
          fundedAmountCents: funded,
          refundedAmountCents: refundedByClaimId.get(claim.id) ?? 0n
        }),
        linkedProcurementCount: 1,
        viaProcurementLink: false,
        createdAtMs: claim.createdAt instanceof Date ? claim.createdAt.getTime() : 0
      });
      claimsByProcurementId.set(claim.generalProcurementId, bucket);
    }
    for (const link of linkedProcurementLinks) {
      if (!link.generalProcurementId) continue;
      const bucket = claimsByProcurementId.get(link.generalProcurementId) ?? [];
      const existingIdx = bucket.findIndex((c) => c.id === link.expenseClaim.id);
      const funded = link.expenseClaim.fundedAmountCents ?? 0n;
      const item = {
        ...link.expenseClaim,
        effectiveAmountCents: effectiveLinkedClaimOccupiedAmountCents(link.expenseClaim),
        fundedAmountCents: funded,
        netPaidAmountCents: effectiveLinkedClaimNetPaidAmountCents({
          fundedAmountCents: funded,
          refundedAmountCents: refundedByClaimId.get(link.expenseClaim.id) ?? 0n
        }),
        linkedProcurementCount: linkedCountByClaimId.get(link.expenseClaim.id) ?? 1,
        viaProcurementLink: true,
        createdAtMs:
          link.expenseClaim.createdAt instanceof Date
            ? link.expenseClaim.createdAt.getTime()
            : 0
      };
      if (existingIdx === -1) {
        bucket.push(item);
      } else {
        bucket[existingIdx] = item;
      }
      claimsByProcurementId.set(link.generalProcurementId, bucket);
    }
    return rows.map((row) => {
      const batch = batchByProcurementId.get(row.id);
      const rowClaims = (claimsByProcurementId.get(row.id) ?? []).filter(
        (claim) => claim.status !== "draft" || claim.handledByUserId === actorUserId
      );
      // 台账实际请款额与联单笔数排除草稿及无效态，避免退回重开草稿重复计入
      const effectiveRowClaims = rowClaims.filter(
        (claim) => !["draft", "rejected", "voided", "withdrawn", "abandoned"].includes(claim.status)
      );
      const orderedReimbursementClaims = effectiveRowClaims
        .filter((claim) => claim.viaProcurementLink || claim.claimType === "reimbursement")
        .sort((a, b) => a.createdAtMs - b.createdAtMs || a.id.localeCompare(b.id));
      const nonMergedClaims = effectiveRowClaims.filter((claim) => claim.linkedProcurementCount <= 1);
      const linkedTotalCents = nonMergedClaims.reduce(
        (sum, claim) => sum + claim.effectiveAmountCents,
        0n
      );
      const newestEffectiveClaims = [...effectiveRowClaims].sort(
        (a, b) => b.createdAtMs - a.createdAtMs || b.id.localeCompare(a.id)
      );
      const newestRowClaims = [...rowClaims].sort(
        (a, b) => b.createdAtMs - a.createdAtMs || b.id.localeCompare(a.id)
      );
      const latestClaimPayee =
        newestEffectiveClaims.find((claim) => claim.payeeNameSnapshot)?.payeeNameSnapshot ??
        newestEffectiveClaims.find((claim) => claim.applicantNameSnapshot)?.applicantNameSnapshot ??
        newestRowClaims.find((claim) => claim.payeeNameSnapshot)?.payeeNameSnapshot ??
        newestRowClaims.find((claim) => claim.applicantNameSnapshot)?.applicantNameSnapshot ??
        null;
      const primaryReimbursement = selectPrimaryGeneralReimbursement(
        orderedReimbursementClaims
      );
      const mergedReimbursements = orderedReimbursementClaims.map((claim) => ({
        claimId: claim.id,
        claimCode: claim.code,
        claimStatus: claim.status,
        applicantName: claim.applicantNameSnapshot,
        payeeName: claim.payeeNameSnapshot ?? claim.applicantNameSnapshot,
        totalAmountCents: claim.effectiveAmountCents.toString(),
        fundedAmountCents: claim.netPaidAmountCents.toString(),
        linkedProcurementCount: claim.linkedProcurementCount,
        isMergedReimbursement: claim.linkedProcurementCount > 1
      }));
      const mergedLinkClaim = orderedReimbursementClaims.find(
        (claim) => claim.viaProcurementLink && claim.linkedProcurementCount > 1
      );
      const advanceReimburseEligibleStatus =
        (row.requestProtocolVersion === 2 && row.status === "approved_pending_procurement") ||
        (row.requestProtocolVersion === 1 && row.status === "archived");
      const advanceReimburseBlockedReason = !advanceReimburseEligibleStatus
        ? "当前采购申请状态不可发起垫付报销"
        : batch
          ? "已登记实际采购批次，请走对应批次报销"
          : null;
      const canAdvanceReimburse = advanceReimburseBlockedReason === null;
      const activeApproval = activeApprovals.get(row.id) ?? null;
      const latestRejection = latestRejections.get(row.id) ?? null;
      const currentNodeName = generalProcurementCurrentNodeLabel(
        row.status,
        Boolean(latestRejection),
        activeApproval?.currentNodeName
      );
      const pendingApproverNames = generalProcurementPendingOwnerLabel(
        row.status,
        row.applicantNameSnapshot,
        activeApproval?.pendingApproverNames
      );
      const returnReason = latestRejection
        ? `${latestRejection.actorName}：${latestRejection.comment || "已退回，请修改后重新提交"}`
        : "—";
      return {
        id: row.id,
        code: row.code,
        scope: row.scope,
        projectId: row.projectId,
        projectName: row.projectId
          ? projectNameById.get(row.projectId) ?? "待确定"
          : "公司日常",
        companyName: row.companyNameSnapshot ?? "待确定",
        applicantName: row.applicantNameSnapshot,
        categoryLabel:
          GENERAL_PROCUREMENT_CATEGORIES.find((item) => item.key === row.category)?.label ??
          "其他物资或服务",
        reason: row.reason,
        requestProtocolVersion: row.requestProtocolVersion,
        estimatedAmount: generalRequestEstimateText(row.estimatedAmount),
        requestedAmountCents: row.requestedAmountCents?.toString() ?? null,
        supplierName: latestClaimPayee ?? batch?.supplierName ?? "待确定",
        actualAmountCents: nonMergedClaims.length
          ? linkedTotalCents.toString()
          : mergedLinkClaim
            ? null
            : batch
              ? batch.effectiveTotalAmountCents.toString()
              : null,
        linkedPaymentCount: effectiveRowClaims.length,
        linkedProcurementCount: primaryReimbursement?.linkedProcurementCount ?? null,
        canAdvanceReimburse,
        advanceReimburseBlockedReason,
        mergedReimbursement: primaryReimbursement
          ? {
              claimId: primaryReimbursement.id,
              claimCode: primaryReimbursement.code,
              claimStatus: primaryReimbursement.status,
              applicantName: primaryReimbursement.applicantNameSnapshot,
              payeeName:
                primaryReimbursement.payeeNameSnapshot ??
                primaryReimbursement.applicantNameSnapshot,
              totalAmountCents: primaryReimbursement.effectiveAmountCents.toString(),
              fundedAmountCents: primaryReimbursement.netPaidAmountCents.toString(),
              linkedProcurementCount: primaryReimbursement.linkedProcurementCount,
              isMergedReimbursement: primaryReimbursement.linkedProcurementCount > 1
            }
          : null,
        mergedReimbursements,
        status: row.status,
        statusLabel: GENERAL_PROCUREMENT_STATUS_LABELS[row.status],
        currentNodeName,
        pendingApproverNames,
        ...(row.status === "approval_pending" && activeApproval
          ? {
              currentHandlerNames: activeApproval.currentHandlerNames,
              currentHandlerMode: activeApproval.currentHandlerMode,
              currentHandlerSubtitle: activeApproval.currentHandlerSubtitle,
              ...(activeApproval.myApprovalTurnState !== undefined
                ? {
                    myApprovalTurnState: activeApproval.myApprovalTurnState,
                    nodesAheadCount: activeApproval.nodesAheadCount ?? null,
                    myUpcomingNodeName: activeApproval.myUpcomingNodeName ?? null
                  }
                : {})
            }
          : row.status === "returned" || row.status === "rejected"
            ? {
                currentHandlerNames: row.applicantNameSnapshot ? [row.applicantNameSnapshot] : [],
                currentHandlerMode: "single" as const,
                currentHandlerSubtitle: latestRejection ? `${latestRejection.nodeName}已退回` : "已退回待修改"
              }
            : row.status === "draft"
              ? {
                  currentHandlerNames: row.applicantNameSnapshot ? [row.applicantNameSnapshot] : [],
                  currentHandlerMode: "single" as const,
                  currentHandlerSubtitle: "草稿待提交"
                }
              : row.status === "approved_pending_procurement"
                ? {
                    currentHandlerNames: procurementHandlers.get(row.id) ?? [],
                    currentHandlerMode: (procurementHandlers.get(row.id)?.length ?? 0) > 1 ? ("any" as const) : ("single" as const),
                    currentHandlerSubtitle: "待综合部采购"
                  }
                : {}),
        returnReason,
        latestRejection,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString()
      };
    });
  }

  async create(actorUserId: string, input: CreateGeneralProcurementDto) {
    return this.requests.create(actorUserId, input);
  }

  async deleteUnsubmittedDraft(id: string, actorUserId: string, revision: number) {
    const current = await this.prisma.generalProcurement.findUnique({ where: { id } });
    if (current?.requestProtocolVersion === 2) return this.requests.deleteUnsubmittedDraft(id, actorUserId, revision);
    return this.prisma.$transaction(async (tx) => {
      // Same parent lock order as creation: an old create retry cannot resurrect deletion.
      const source = await tx.generalProcurement.findUnique({ where: { id }, select: { projectId: true, companyEntityId: true } });
      if (!source) throw new NotFoundException("采购草稿不存在或已删除");
      if (source.projectId) await lockMasterDataRow(tx, "Project", source.projectId);
      if (source.companyEntityId) await lockMasterDataRow(tx, "CompanyEntity", source.companyEntityId);
      const row = await this.lock(tx, id, revision);
      await generalProcurementActor(tx, this.visibility, actorUserId, row.projectId);
      if (row.applicantUserId !== actorUserId) throw new ForbiddenException("只有申请人可以删除采购草稿");
      const [result] = await tx.$queryRaw<Array<{ deleted: boolean }>>(Prisma.sql`
        SELECT public.jg_delete_unsubmitted_general_procurement(${id}, ${actorUserId}, ${revision}::integer) AS deleted
      `);
      if (!result?.deleted) throw new ConflictException("只能删除从未提交审批的采购草稿，请刷新后核对状态");
      return { id, deleted: true };
    });
  }

  async abandonReturnedRequest(id: string, actorUserId: string, input: AbandonGeneralProcurementDto) {
    const reason = input.reason.trim();
    if (!reason) throw new BadRequestException("请填写放弃原因");
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "GeneralProcurement" WHERE "id" = ${id} FOR UPDATE`);
      const row = await tx.generalProcurement.findUnique({ where: { id } });
      if (!row) throw new NotFoundException("采购申请不存在或当前账号无权查看");
      const actor = await tx.user.findUnique({ where: { id: actorUserId }, select: { isActive: true } });
      if (!actor?.isActive) throw new ForbiddenException("当前账号不存在或已停用");
      const isSuperAdmin = await isActiveSuperAdmin(tx, actorUserId);
      const isOwner = row.applicantUserId === actorUserId;
      if (!isOwner && !isSuperAdmin) {
        throw new ForbiddenException("只有申请人或系统管理员可以放弃已退回的采购申请");
      }
      if (row.status === "abandoned") {
        return { id: row.id, status: "abandoned", revision: row.revision, alreadyEnded: true };
      }
      if (row.revision !== input.revision) {
        throw new ConflictException("申请已被更新，请刷新页面后重试");
      }
      const hasSubmittedHistory =
        Boolean(row.approvalInstanceId) ||
        (Array.isArray(row.submissions) && row.submissions.length > 0);
      const isReturnedOrSubmittedDraft =
        row.status === "returned" || (row.status === "draft" && hasSubmittedHistory);
      if (!isReturnedOrSubmittedDraft) {
        if (row.status === "draft" && !hasSubmittedHistory) {
          if (!isSuperAdmin) {
            throw new ConflictException("从未提交审批的采购草稿请直接使用「删除草稿」");
          }
        } else {
          throw new ConflictException("当前采购申请状态不允许放弃，仅退回修改的单据可放弃");
        }
      }
      const [activeBatchCount, activePaymentCount, activeProcurementLinkCount] = await Promise.all([
        typeof tx.actualPurchaseBatch?.count === "function"
          ? tx.actualPurchaseBatch.count({
              where: { procurementId: row.id }
            })
          : Promise.resolve(0),
        typeof tx.expenseClaim?.count === "function"
          ? tx.expenseClaim.count({
              where: {
                generalProcurementId: row.id,
                status: { notIn: ["voided", "rejected", "withdrawn"] }
              }
            })
          : Promise.resolve(0),
        typeof (tx as unknown as {
          expenseClaimProcurementLink?: {
            count?: (args: {
              where: {
                generalProcurementId: string;
                isActive: boolean;
                expenseClaim: { status: { notIn: string[] } };
              };
            }) => Promise<number>;
          };
        }).expenseClaimProcurementLink?.count === "function"
          ? (tx as unknown as {
              expenseClaimProcurementLink: {
                count: (args: {
                  where: {
                    generalProcurementId: string;
                    isActive: boolean;
                    expenseClaim: { status: { notIn: string[] } };
                  };
                }) => Promise<number>;
              };
            }).expenseClaimProcurementLink.count({
              where: {
                generalProcurementId: row.id,
                isActive: true,
                expenseClaim: {
                  status: { notIn: ["voided", "rejected", "withdrawn", "abandoned"] }
                }
              }
            })
          : Promise.resolve(0)
      ]);
      if (activeBatchCount > 0 || activePaymentCount > 0 || activeProcurementLinkCount > 0) {
        throw new ConflictException("该采购申请已关联实际采购或付款单据，不可放弃");
      }
      const updated = await tx.generalProcurement.update({
        where: { id: row.id },
        data: { status: "abandoned", revision: { increment: 1 } }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "general_procurement.application.abandon",
        businessType: "general_procurement",
        businessId: row.id,
        metadata: {
          code: row.code,
          fromStatus: row.status,
          reason,
          revision: updated.revision,
          bySuperAdmin: isSuperAdmin && !isOwner
        }
      });
      return { id: updated.id, status: updated.status, revision: updated.revision, alreadyEnded: false };
    });
  }

  async submit(id: string, actorUserId: string, revision: number) {
    const source = await this.prisma.generalProcurement.findUnique({ where: { id } });
    if (source?.requestProtocolVersion === 2) return this.requests.submit(id, actorUserId, revision);
    return this.prisma.$transaction(async (tx) => {
      const row = await this.lock(tx, id, revision);
      await generalProcurementActor(tx, this.visibility, actorUserId, row.projectId);
      if (row.applicantUserId !== actorUserId) throw new ForbiddenException("只有申请人可以提交采购申请");
      if (!["draft", "returned"].includes(row.status)) throw new ConflictException("当前申请不能提交，请刷新页面");
      const visible = await this.visibility.visibleRequestedProjectIdsInTransaction(tx, actorUserId, [row.projectId]);
      if (!visible.includes(row.projectId)) throw new ForbiddenException("项目已停用或当前账号无权申请");
      const company = await tx.companyEntity.findFirst({ where: { id: row.companyEntityId, isActive: true, dataStatus: "complete" } });
      if (!company) throw new BadRequestException("费用承担公司已停用或资料未补齐");
      const nodes = await this.freezeNodes(tx, row.projectId);
      const instance = await tx.approvalInstance.create({ data: { flowType: "general_procurement.approve", businessType: "general_procurement", businessId: row.id,
        status: "in_progress", currentNodeIndex: 0, applicantUserId: actorUserId, frozenNodes: nodes as unknown as Prisma.InputJsonValue } });
      const snapshots = Array.isArray(row.submissions) ? row.submissions : [];
      const submittedAt = new Date().toISOString();
      const updated = await tx.generalProcurement.update({ where: { id }, data: { status: "approval_pending", revision: { increment: 1 }, approvalInstanceId: instance.id,
        companyNameSnapshot: company.name, submissions: [...snapshots, { approvalInstanceId: instance.id, submittedAt, definitionSnapshot: GENERAL_PROCUREMENT_ENTRY_DEFINITION as unknown as Prisma.InputJsonValue, category: row.category, reason: row.reason,
          requestedAmountCents: row.requestedAmountCents?.toString() ?? null, projectId: row.projectId, companyEntityId: row.companyEntityId, companyName: company.name }] as Prisma.InputJsonValue } });
      await this.audit.record(tx, { actorUserId, action: "general_procurement.submit", businessType: "general_procurement", businessId: id, metadata: { approvalInstanceId: instance.id, revision: updated.revision } });
      return { id, status: updated.status, revision: updated.revision };
    });
  }

  async review(id: string, actorUserId: string, input: ReviewGeneralProcurementDto) {
    const source = await this.prisma.generalProcurement.findUnique({ where: { id } });
    if (source?.requestProtocolVersion === 2) return this.requests.review(id, actorUserId, input);
    return this.prisma.$transaction(async (tx) => {
      const row = await this.lock(tx, id, input.revision);
      const actor = await generalProcurementActor(tx, this.visibility, actorUserId, row.projectId);
      if (row.status !== "approval_pending" || !row.approvalInstanceId) throw new ConflictException("当前申请不在审批中，请刷新页面");
      const instance = await tx.approvalInstance.findUnique({ where: { id: row.approvalInstanceId } });
      if (!instance || instance.status !== "in_progress" || !Array.isArray(instance.frozenNodes)) throw new ConflictException("审批状态已变化，请刷新页面");
      const nodes = instance.frozenNodes as unknown as ProcurementNode[];
      const node = nodes[instance.currentNodeIndex];
      const identity = node && resolveApprovalReviewIdentity({ node, actorUserId, actorRoleKeys: [...actor.globalRoleKeys, ...actor.projectRoleKeys], actorRoleScopes: actor });
      if (!identity || identity.viaAssignment) throw new ForbiddenException("尚未轮到你审批，或当前岗位不符合要求");
      const selfReview = row.applicantUserId === actorUserId;
      if (selfReview) {
        if (!input.selfReviewReason?.trim() || !input.confirmationPassword) throw new BadRequestException("审批自己的申请时，请填写自审原因并输入当前密码");
        await this.auth.confirmPassword(actorUserId, input.confirmationPassword);
      }
      if (input.decision === "return_to_previous" || input.decision === "reject_previous") {
        throw new BadRequestException("旧版采购申请不支持退回上一审批节点，请选择退回申请人修改");
      }
      if (input.decision === "return" || input.decision === "return_to_applicant") {
        const reason = input.comment?.trim();
        if (!reason) throw new BadRequestException("退回时请写明需要补充或修改的内容");
        await tx.approvalInstance.update({ where: { id: instance.id }, data: { status: "returned" } });
        await tx.approvalActionLog.create({ data: { approvalInstanceId: instance.id, action: "return_to_applicant", actorUserId, approvedRoleKey: identity.approvedRoleKey,
          representedUserId: actorUserId, comment: reason, metadata: { nodeName: node.name, selfReview, ...(selfReview ? { selfReviewReason: input.selfReviewReason!.trim() } : {}) } } });
        const updated = await tx.generalProcurement.update({ where: { id }, data: { status: "returned", revision: { increment: 1 } } });
        await this.audit.record(tx, { actorUserId, action: "general_procurement.return", businessType: "general_procurement", businessId: id, metadata: { reason, revision: updated.revision } });
        return { id, status: updated.status, revision: updated.revision };
      }
      if (input.decision !== "approve") {
        throw new BadRequestException("不支持的审批操作类型");
      }
      const signature = await snapshotApprovalSignature(tx, actorUserId, { required: true });
      const index = instance.currentNodeIndex + 1;
      const completed = index === nodes.length;
      nodes[instance.currentNodeIndex] = { ...node, approvedRoleKeys: [identity.approvedRoleKey] };
      await tx.approvalInstance.update({ where: { id: instance.id }, data: { currentNodeIndex: index, status: completed ? "approved" : "in_progress", frozenNodes: nodes as unknown as Prisma.InputJsonValue } });
      await tx.approvalActionLog.create({ data: await withApprovalIdentity(tx, { approvalInstanceId: instance.id, action: "approve", actorUserId, approvedRoleKey: identity.approvedRoleKey,
        representedUserId: actorUserId, comment: input.comment?.trim() || null,
        signatureFileIdSnapshot: signature.fileId, signatureSha256Snapshot: signature.sha256, signatureVersionIdSnapshot: signature.versionId,
        metadata: { nodeName: node.name, selfReview, ...(selfReview ? { selfReviewReason: input.selfReviewReason!.trim() } : {}) } }, signature) });
      const updated = await tx.generalProcurement.update({ where: { id }, data: { status: completed ? "approved_pending_archive" : "approval_pending", revision: { increment: 1 } } });
      await this.audit.record(tx, { actorUserId, action: "general_procurement.approve", businessType: "general_procurement", businessId: id, metadata: { nodeName: node.name, completed, revision: updated.revision } });
      return { id, status: updated.status, revision: updated.revision };
    });
  }

  async updateDraft(id: string, actorUserId: string, input: UpdateGeneralProcurementDto) {
    const source = await this.prisma.generalProcurement.findUnique({ where: { id } });
    if (source?.requestProtocolVersion === 2) return this.requests.updateDraft(id, actorUserId, input);
    assertLegacyDraft(input);
    if (!LEGACY_GENERAL_PROCUREMENT_CATEGORIES.some(item => item.key === input.category)) throw new BadRequestException("此历史申请请沿用原费用类别");
    const amount = parseMoneyCentsInput(input.requestedAmountCents, "申请金额格式不正确");
    if (amount <= 0n) throw new BadRequestException("申请金额必须大于零");
    return this.prisma.$transaction(async (tx) => {
      await lockMasterDataRow(tx, "Project", input.projectId);
      await lockMasterDataRow(tx, "CompanyEntity", input.companyEntityId);
      const row = await this.lock(tx, id, input.revision);
      await generalProcurementActor(tx, this.visibility, actorUserId, input.projectId);
      if (row.applicantUserId !== actorUserId) throw new ForbiddenException("只有申请人可以修改采购申请");
      if (!["draft", "returned"].includes(row.status)) throw new ConflictException("申请已提交，不可修改");
      const visible = await this.visibility.visibleRequestedProjectIdsInTransaction(tx, actorUserId, [input.projectId]);
      if (!visible.includes(input.projectId)) throw new ForbiddenException("当前账号无权为该项目申请采购");
      const company = await tx.companyEntity.findFirst({ where: { id: input.companyEntityId, isActive: true, dataStatus: "complete" } });
      if (!company) throw new BadRequestException("费用承担公司不存在、已停用或资料未补齐");
      const updated = await tx.generalProcurement.update({ where: { id }, data: { projectId: input.projectId, companyEntityId: company.id,
        companyNameSnapshot: company.name, category: input.category, reason: input.reason.trim(), requestedAmountCents: amount, revision: { increment: 1 } } });
      await this.audit.record(tx, { actorUserId, action: "general_procurement.update", businessType: "general_procurement", businessId: id, metadata: { revision: updated.revision } });
      return { id, status: updated.status, revision: updated.revision };
    });
  }

  async withdraw(id: string, actorUserId: string, input: WithdrawGeneralProcurementDto) {
    const source = await this.prisma.generalProcurement.findUnique({ where: { id } });
    if (source?.requestProtocolVersion === 2) return this.requests.withdraw(id, actorUserId, input);
    return this.prisma.$transaction(async (tx) => {
      const row = await this.lock(tx, id, input.revision);
      await generalProcurementActor(tx, this.visibility, actorUserId, row.projectId);
      if (row.applicantUserId !== actorUserId) throw new ForbiddenException("只有申请人可以撤回采购申请");
      if (row.status !== "approval_pending" || !row.approvalInstanceId) throw new ConflictException("当前申请不可撤回");
      const instance = await tx.approvalInstance.findUnique({ where: { id: row.approvalInstanceId } });
      if (!instance || instance.status !== "in_progress") throw new ConflictException("审批状态已变化，请刷新页面");
      await assertCanWithdrawApprovalInstanceBeforeFirstApproval(tx, instance);
      const withdrawReason = input.reason?.trim() || "申请人主动撤回";
      await tx.approvalInstance.update({ where: { id: row.approvalInstanceId }, data: { status: "withdrawn" } });
      await tx.approvalActionLog.create({ data: { approvalInstanceId: row.approvalInstanceId, action: "withdraw", actorUserId, comment: withdrawReason } });
      const updated = await tx.generalProcurement.update({ where: { id }, data: { status: "draft", revision: { increment: 1 } } });
      await this.audit.record(tx, { actorUserId, action: "general_procurement.withdraw", businessType: "general_procurement", businessId: id, metadata: { reason: withdrawReason, revision: updated.revision } });
      return { id, status: updated.status, revision: updated.revision };
    });
  }

  async close(id: string, actorUserId: string, input: CloseGeneralProcurementDto) {
    return this.requests.close(id, actorUserId, input);
  }

  async archive(id: string, actorUserId: string, input: ArchiveGeneralProcurementDto) {
    return this.prisma.$transaction(async (tx) => {
      const row = await this.lock(tx, id, input.revision);
      const actor = await generalProcurementActor(tx, this.visibility, actorUserId, row.projectId);
      if (!actor.globalRoleKeys.some((role) => ["comprehensive_director", "comprehensive_staff"].includes(role))) throw new ForbiddenException("只有综合部主管或综合部综合员可以归档采购申请");
      if (row.status !== "approved_pending_archive") throw new ConflictException("请先完成综合部主管、项目经理、董事长/总经理或签审批");
      const file = await this.files.assertFileHasNoBusinessBinding(tx, input.fileId, undefined, {
        procurementId: row.id, projectId: row.projectId, actorUserId, revision: row.revision
      });
      if (file.uploadedByUserId !== actorUserId) throw new ForbiddenException("请使用本人上传的归档依据");
      const updated = await tx.generalProcurement.update({ where: { id }, data: { status: "archived", archiveFileId: file.id, archivedAt: new Date(),
        archivedByUserId: actorUserId, archiveNote: input.note.trim(), revision: { increment: 1 } } });
      await this.audit.record(tx, { actorUserId, action: "general_procurement.archive", businessType: "general_procurement", businessId: id, metadata: { fileId: file.id, note: input.note.trim(), revision: updated.revision } });
      return { id, status: updated.status, revision: updated.revision };
    });
  }

  async cancelPayment(id: string, claimId: string, actorUserId: string, reason: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "GeneralProcurement" WHERE "id" = ${id} FOR UPDATE`);
      const source = await tx.generalProcurement.findUnique({ where: { id } });
      if (!source) throw new NotFoundException("采购申请不存在");
      assertLegacyProcurement(source);
      const actor = await generalProcurementActor(tx, this.visibility, actorUserId, source.projectId);
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ExpenseClaim" WHERE "id" = ${claimId} FOR UPDATE`);
      const claim = await tx.expenseClaim.findUnique({ where: { id: claimId } });
      if (!claim || claim.generalProcurementId !== id) throw new NotFoundException("此付款申请不属于当前采购申请");
      const isComprehensiveDirector =
        actor.globalRoleKeys.includes("comprehensive_director") ||
        actor.projectRoleKeys.includes("comprehensive_director");
      const isClaimOwner =
        claim.handledByUserId === actorUserId || claim.applicantUserId === actorUserId;
      if (!isComprehensiveDirector && !isClaimOwner) {
        throw new ForbiddenException("只有综合部主管或该付款草稿经办人可以撤销付款草稿");
      }
      if (claim.claimType !== "incidental_expense") {
        throw new ConflictException("员工垫付报销草稿请由垫付人本人在报销单详情页删除");
      }
      if (claim.status !== "draft") throw new ConflictException("付款已提交或已撤销，不能撤销草稿");
      const now = new Date();
      await tx.expenseClaim.update({
        where: { id: claimId },
        data: {
          status: "voided",
          voidedAt: now,
          voidedByUserId: actorUserId,
          voidReason: reason.trim()
        }
      });
      await this.audit.record(tx, { actorUserId, action: "general_procurement.payment_draft.cancel", businessType: "expense_claim", businessId: claimId, metadata: { generalProcurementId: id, reason: reason.trim() } });
      return { id: claimId, status: "voided" };
    });
  }

  private async lock(tx: Prisma.TransactionClient, id: string, revision: number): Promise<LegacyProcurement> {
    await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "GeneralProcurement" WHERE "id" = ${id} FOR UPDATE`);
    const row = await tx.generalProcurement.findUnique({ where: { id } });
    if (!row) throw new NotFoundException("采购申请不存在或当前账号无权查看");
    if (row.revision !== revision) throw new ConflictException("申请已被更新，请刷新页面后重试");
    assertLegacyProcurement(row);
    return row;
  }

  private async freezeNodes(tx: Prisma.TransactionClient, projectId: string): Promise<ProcurementNode[]> {
    const definitions: Array<{ name: string; roles: RoleKey[]; scope: "global" | "project" }> = [
      { name: "综合部主管", roles: ["comprehensive_director"], scope: "global" },
      { name: "项目经理", roles: ["project_manager"], scope: "project" },
      { name: "董事长/总经理", roles: ["chairman", "general_manager"], scope: "global" }
    ];
    const nodes: ProcurementNode[] = [];
    for (const definition of definitions) {
      const candidateUserIdsByRole: Partial<Record<RoleKey, string[]>> = {};
      for (const role of definition.roles) {
        const position = await tx.position.findUnique({ where: { key: role }, select: { id: true } });
        const assignments = position ? await tx.userPosition.findMany({ where: { positionId: position.id, projectId: definition.scope === "global" ? null : projectId }, select: { userId: true } }) : [];
        const members = definition.scope === "project" ? await tx.projectMember.findMany({ where: { projectId, positionKey: role }, select: { userId: true } }) : [];
        const users = await tx.user.findMany({ where: { id: { in: [...assignments, ...members].map(item => item.userId) }, isActive: true }, select: { id: true } });
        candidateUserIdsByRole[role] = users.map(user => user.id).sort();
      }
      const ids = [...new Set(Object.values(candidateUserIdsByRole).flat())].sort();
      if (!ids.length) throw new BadRequestException(`尚未配置有效${definition.name}，请先在组织管理中设置岗位`);
      nodes.push({ name: definition.name, mode: "any", roleKeys: definition.roles, candidateUserIds: ids,
        candidateUserIdsByRole, roleScopesByRole: Object.fromEntries(definition.roles.map(role => [role, definition.scope])) });
    }
    return nodes;
  }

  async detail(id: string, actorUserId: string) {
    const current = await this.prisma.generalProcurement.findUnique({ where: { id } });
    if (current?.requestProtocolVersion === 2) return this.requests.detail(current, actorUserId);
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.generalProcurement.findUnique({ where: { id } });
      if (!row) throw new NotFoundException("采购申请不存在或当前账号无权查看");
      assertLegacyProcurement(row);
      const actor = await generalProcurementActor(tx, this.visibility, actorUserId, row.projectId);
      if (!canReadGeneralProcurement(row, actor)) throw new ForbiddenException("当前账号无权查看该采购申请");
      const project = await tx.project.findUnique({ where: { id: row.projectId }, select: { name: true } });
      const instances = await tx.approvalInstance.findMany({ where: { businessType: "general_procurement", businessId: id }, orderBy: { createdAt: "asc" } });
      const actions = await tx.approvalActionLog.findMany({ where: { approvalInstanceId: { in: instances.map((item) => item.id) } }, orderBy: { createdAt: "asc" } });
      const userIds = [
        ...new Set([
          ...actions.map((item) => item.actorUserId),
          ...(row.closedByUserId ? [row.closedByUserId] : [])
        ])
      ];
      const users = userIds.length
        ? await tx.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } })
        : [];
      const names = new Map(users.map((item) => [item.id, item.name]));
      const current = instances.find((item) => item.id === row.approvalInstanceId && item.status === "in_progress");
      const nodes = current?.frozenNodes as unknown as ProcurementNode[] | undefined;
      const node = nodes?.[current!.currentNodeIndex];
      const identity = node && resolveApprovalReviewIdentity({ node, actorUserId, actorRoleKeys: [...actor.globalRoleKeys, ...actor.projectRoleKeys], actorRoleScopes: actor });
      const archiveFile = row.archiveFileId ? await tx.fileObject.findUnique({ where: { id: row.archiveFileId }, select: { id: true, originalName: true } }) : null;
      const [{ claims: payments }, activeBatch, closeAttachments] = await Promise.all([
        loadGeneralProcurementLinkedClaims(tx, id),
        typeof tx.actualPurchaseBatch?.findFirst === "function"
          ? tx.actualPurchaseBatch.findFirst({
              where: { kind: "general", procurementId: id },
              select: { id: true }
            })
          : Promise.resolve(null),
        loadGeneralProcurementCloseAttachments(tx, row.id)
      ]);
      const visiblePayments = payments.filter(
        (payment) => payment.status !== "draft" || payment.handledByUserId === actorUserId
      );
      const invoiceAttachments = await loadProcurementInvoiceAttachmentsForClaims(
        tx,
        visiblePayments.map((payment) => ({ id: payment.id, code: payment.code, status: payment.status }))
      );
      const nonTerminalPayments = payments.filter(
        (payment) => !["rejected", "voided", "withdrawn", "abandoned"].includes(payment.status)
      );
      const visibleNonTerminalPayments = visiblePayments.filter(
        (payment) => !["rejected", "voided", "withdrawn", "abandoned"].includes(payment.status)
      );
      // 金额汇总严格排除草稿（含退回/撤回重开的草稿），避免重复计入申请总额
      const activePayments = nonTerminalPayments.filter(
        (payment) => payment.status !== "draft"
      );
      // 草稿汇总仅计入当前登录人本人经办的草稿，隔离他人草稿
      const draftPayments = visibleNonTerminalPayments.filter(
        (payment) => payment.status === "draft"
      );
      const singlePayments = activePayments.filter((payment) => payment.linkedProcurementCount <= 1);
      const totalRequestedAmountCents = singlePayments.reduce(
        (sum, payment) => sum + payment.effectiveAmountCents,
        0n
      );
      const totalPaidAmountCents = singlePayments.reduce(
        (sum, payment) => sum + payment.netPaidAmountCents,
        0n
      );
      const directActivePayments = activePayments.filter((p) => p.claimType === "incidental_expense");
      const reimbursementActivePayments = activePayments.filter((p) => p.claimType === "reimbursement");
      const directPaymentRequestedAmountCents = directActivePayments
        .filter((p) => p.linkedProcurementCount <= 1)
        .reduce((sum, p) => sum + p.effectiveAmountCents, 0n);
      const directPaymentPaidAmountCents = directActivePayments
        .filter((p) => p.linkedProcurementCount <= 1)
        .reduce((sum, p) => sum + p.netPaidAmountCents, 0n);
      const singleReimbursementActivePayments = reimbursementActivePayments.filter(
        (p) => p.linkedProcurementCount <= 1
      );
      const mergedReimbursementActivePayments = reimbursementActivePayments.filter(
        (p) => p.linkedProcurementCount > 1
      );
      const reimbursementAmountCents = singleReimbursementActivePayments.reduce(
        (sum, p) => sum + p.effectiveAmountCents,
        0n
      );
      const reimbursementPaidAmountCents = singleReimbursementActivePayments.reduce(
        (sum, p) => sum + p.netPaidAmountCents,
        0n
      );
      const mergedReimbursementTotalAmountCents = mergedReimbursementActivePayments.reduce(
        (sum, p) => sum + p.effectiveAmountCents,
        0n
      );
      const mergedReimbursementPaidAmountCents = mergedReimbursementActivePayments.reduce(
        (sum, p) => sum + p.netPaidAmountCents,
        0n
      );
      const totalOccupiedAmountCents = directPaymentRequestedAmountCents + reimbursementAmountCents;
      const estimatedAmountCents = row.requestedAmountCents ?? null;
      const remainingAmountCents =
        estimatedAmountCents !== null
          ? (estimatedAmountCents > totalOccupiedAmountCents ? estimatedAmountCents - totalOccupiedAmountCents : 0n)
          : null;
      const draftDirectPayments = draftPayments.filter((p) => p.claimType === "incidental_expense");
      const draftReimbursementPayments = draftPayments.filter((p) => p.claimType === "reimbursement");
      const draftAmountCents = draftPayments
        .filter((p) => p.linkedProcurementCount <= 1)
        .reduce((sum, p) => sum + p.requestedAmountCents, 0n);
      const inProgressCount = activePayments.filter((p) =>
        ["approval_pending", "approved_pending_payment", "partially_paid"].includes(p.status)
      ).length;
      const settlementSummary = {
        estimatedAmountCents: estimatedAmountCents !== null ? estimatedAmountCents.toString() : null,
        remainingAmountCents: remainingAmountCents !== null ? remainingAmountCents.toString() : null,
        directPaymentCount: directActivePayments.length,
        directPaymentRequestedAmountCents: directPaymentRequestedAmountCents.toString(),
        directPaymentPaidAmountCents: directPaymentPaidAmountCents.toString(),
        reimbursementCount: reimbursementActivePayments.length,
        reimbursementAmountCents: reimbursementAmountCents.toString(),
        reimbursementPaidAmountCents: reimbursementPaidAmountCents.toString(),
        mergedReimbursementCount: mergedReimbursementActivePayments.length,
        mergedReimbursementTotalAmountCents: mergedReimbursementTotalAmountCents.toString(),
        mergedReimbursementPaidAmountCents: mergedReimbursementPaidAmountCents.toString(),
        totalOccupiedAmountCents: totalOccupiedAmountCents.toString(),
        overEstimated: estimatedAmountCents !== null && totalOccupiedAmountCents > estimatedAmountCents,
        inProgressCount,
        hasActiveDirectPayment: directActivePayments.length > 0,
        hasActiveReimbursement: reimbursementActivePayments.length > 0,
        draftPaymentCount: draftDirectPayments.length,
        draftReimbursementCount: draftReimbursementPayments.length,
        draftTotalCount: draftPayments.length,
        draftAmountCents: draftAmountCents.toString()
      };
      const hasPendingApprovalPayments = activePayments.some((payment) => payment.status === "approval_pending");
      const visibleReimbursementPayments = visibleNonTerminalPayments.filter(
        (payment) => payment.viaProcurementLink || payment.claimType === "reimbursement"
      );
      const mergedReimbursementClaim = selectPrimaryGeneralReimbursement(
        visibleReimbursementPayments
      );
      const canEdit = row.applicantUserId === actorUserId && ["draft", "returned"].includes(row.status);
      const isSuperAdmin = actor.globalRoleKeys.includes("super_admin");
      const hasSubmittedHistory = Boolean(row.approvalInstanceId) || instances.length > 0 || (Array.isArray(row.submissions) && row.submissions.length > 0);
      const hasActivePayments = nonTerminalPayments.length > 0 || Boolean(activeBatch);
      const canAbandon = !hasActivePayments && (
        ((row.status === "returned" || (row.status === "draft" && hasSubmittedHistory)) &&
          (row.applicantUserId === actorUserId || isSuperAdmin)) ||
        (isSuperAdmin && row.status === "draft" && row.applicantUserId !== actorUserId)
      );
      const isComprehensiveActor =
        actor.globalRoleKeys.some((role) => ["comprehensive_director", "comprehensive_staff"].includes(role)) ||
        actor.projectRoleKeys.some((role) => ["comprehensive_director", "comprehensive_staff"].includes(role));
      const isComprehensiveDirector =
        actor.globalRoleKeys.includes("comprehensive_director") ||
        actor.projectRoleKeys.includes("comprehensive_director");
      const canOpenAnyLinkedClaim =
        actor.globalRoleKeys.some((role) =>
          [
            "chairman",
            "general_manager",
            "deputy_general_manager",
            "comprehensive_director",
            "comprehensive_staff",
            "finance_staff",
            "finance_accountant",
            "finance_director"
          ].includes(role)
        ) ||
        actor.projectRoleKeys.some((role) =>
          [
            "project_manager",
            "comprehensive_director",
            "comprehensive_staff",
            "finance_staff",
            "finance_accountant",
            "finance_director"
          ].includes(role)
        );
      const mappedPayments = visiblePayments.map((payment) => ({
        id: payment.id,
        code: payment.code,
        claimType: payment.claimType,
        status: payment.status,
        payeeName: payment.payeeNameSnapshot ?? payment.applicantNameSnapshot ?? null,
        applicantName: payment.applicantNameSnapshot ?? null,
        requestedAmountCents: payment.requestedAmountCents.toString(),
        fundedAmountCents: payment.fundedAmountCents.toString(),
        createdAt: payment.createdAt,
        canOpen:
          payment.status === "draft"
            ? payment.handledByUserId === actorUserId
            : canOpenAnyLinkedClaim ||
              payment.handledByUserId === actorUserId ||
              payment.applicantUserId === actorUserId,
        canCancel:
          !payment.viaProcurementLink &&
          payment.claimType === "incidental_expense" &&
          payment.status === "draft" &&
          (isComprehensiveDirector ||
            payment.handledByUserId === actorUserId ||
            payment.applicantUserId === actorUserId),
        linkedProcurementCount: payment.linkedProcurementCount,
        linkedProcurementCodes: payment.linkedProcurementCodes,
        isMergedReimbursement: payment.linkedProcurementCount > 1
      }));
      const canRequestPayment =
        row.status === "archived" &&
        (row.applicantUserId === actorUserId || isComprehensiveActor);
      const advanceReimburseBlockedReason = row.status !== "archived"
        ? "当前采购申请状态不可发起垫付报销"
        : activeBatch
          ? "已登记实际采购批次，请走对应批次报销"
          : null;
      const canAdvanceReimburse = advanceReimburseBlockedReason === null;
      const canClose =
        row.status === "archived" &&
        !hasPendingApprovalPayments &&
        (row.applicantUserId === actorUserId ||
          isComprehensiveActor ||
          actor.projectRoleKeys.includes("project_manager"));
      return { id: row.id, code: row.code, requestProtocolVersion: 1, scope: "project" as const, projectId: row.projectId, projectName: project?.name ?? "所属项目",
        companyEntityId: row.companyEntityId, companyName: row.companyNameSnapshot, applicantName: row.applicantNameSnapshot,
        category: row.category, categoryLabel: GENERAL_PROCUREMENT_CATEGORIES.find((item) => item.key === row.category)?.label ?? "其他物资或服务",
        reason: row.reason, requestedAmountCents: row.requestedAmountCents?.toString() ?? null, status: row.status,
        statusLabel: GENERAL_PROCUREMENT_STATUS_LABELS[row.status], revision: row.revision,
        closedAt: row.closedAt ?? null,
        closedByName: row.closedByUserId ? names.get(row.closedByUserId) ?? null : null,
        closeNote: row.closeNote ?? null,
        closeAttachments,
        archive: archiveFile ? { fileId: archiveFile.id, fileName: archiveFile.originalName, note: row.archiveNote, archivedAt: row.archivedAt } : null,
        canDeleteDraft: canEdit && row.status === "draft" && !row.approvalInstanceId && instances.length === 0 && Array.isArray(row.submissions) && row.submissions.length === 0,
        canAbandon,
        canCancelPayment: mappedPayments.some((payment) => payment.canCancel), canEdit, canSubmit: canEdit, canReview: Boolean(identity && !identity.viaAssignment), canWithdraw: row.applicantUserId === actorUserId && row.status === "approval_pending" && current?.status === "in_progress" && canWithdrawBeforeFirstApprovalFromLoaded(current, actions),
        canArchive: row.status === "approved_pending_archive" && actor.globalRoleKeys.some((role) => ["comprehensive_director", "comprehensive_staff"].includes(role)),
        payments: mappedPayments,
        mergedReimbursement: mergedReimbursementClaim
          ? {
              claimId: mergedReimbursementClaim.id,
              claimCode: mergedReimbursementClaim.code,
              claimStatus: mergedReimbursementClaim.status,
              applicantName: mergedReimbursementClaim.applicantNameSnapshot,
              payeeName:
                mergedReimbursementClaim.payeeNameSnapshot ??
                mergedReimbursementClaim.applicantNameSnapshot,
              totalAmountCents: mergedReimbursementClaim.requestedAmountCents.toString(),
              fundedAmountCents: mergedReimbursementClaim.fundedAmountCents.toString(),
              linkedProcurementCount: mergedReimbursementClaim.linkedProcurementCount,
              linkedProcurementCodes: mergedReimbursementClaim.linkedProcurementCodes,
              isMergedReimbursement: mergedReimbursementClaim.linkedProcurementCount > 1,
              canOpen:
                mergedReimbursementClaim.status === "draft"
                  ? mergedReimbursementClaim.handledByUserId === actorUserId
                  : canOpenAnyLinkedClaim ||
                    mergedReimbursementClaim.handledByUserId === actorUserId ||
                    mergedReimbursementClaim.applicantUserId === actorUserId
            }
          : null,
        mergedReimbursements: visibleReimbursementPayments.map((claim) => ({
          claimId: claim.id,
          claimCode: claim.code,
          claimStatus: claim.status,
          applicantName: claim.applicantNameSnapshot,
          payeeName: claim.payeeNameSnapshot ?? claim.applicantNameSnapshot,
          totalAmountCents: claim.requestedAmountCents.toString(),
          fundedAmountCents: claim.fundedAmountCents.toString(),
          linkedProcurementCount: claim.linkedProcurementCount,
          linkedProcurementCodes: claim.linkedProcurementCodes,
          isMergedReimbursement: claim.linkedProcurementCount > 1,
          canOpen:
            claim.status === "draft"
              ? claim.handledByUserId === actorUserId
              : canOpenAnyLinkedClaim ||
                claim.handledByUserId === actorUserId ||
                claim.applicantUserId === actorUserId
        })),
        invoiceAttachments,
        paymentSummary: {
          paymentCount: activePayments.length,
          totalRequestedAmountCents: totalRequestedAmountCents.toString(),
          totalPaidAmountCents: totalPaidAmountCents.toString(),
          reservedAmountCents: totalRequestedAmountCents.toString(),
          availableAmountCents: null
        },
        settlementSummary,
        canRequestPayment,
        canAdvanceReimburse,
        advanceReimburseBlockedReason,
        canClose,
        currentNodeName: node?.name ?? null, requiresSelfReviewConfirmation: Boolean(identity && row.applicantUserId === actorUserId), submissions: row.submissions,
        approvals: instances.map((item) => ({ id: item.id, status: item.status, nodes: (item.frozenNodes as unknown as ProcurementNode[]).map((entry) => ({ name: entry.name, approved: Boolean(entry.approvedRoleKeys?.length) })),
          actions: actions.filter((action) => action.approvalInstanceId === item.id).map((action) => ({ action: action.action, actorName: names.get(action.actorUserId) ?? "原审批人", comment: action.comment, createdAt: action.createdAt })) })),
        createdAt: row.createdAt, updatedAt: row.updatedAt };
    });
  }
}

interface ProcurementNode extends FrozenApprovalNode {
  name: string;
  mode: "any";
  roleKeys: RoleKey[];
  candidateUserIds: string[];
  candidateUserIdsByRole: Partial<Record<RoleKey, string[]>>;
  roleScopesByRole: Partial<Record<RoleKey, "global" | "project">>;
  approvedRoleKeys?: RoleKey[];
}

type LegacyProcurement = GeneralProcurement & { projectId: string; companyEntityId: string; companyNameSnapshot: string; requestedAmountCents: bigint };
function assertLegacyProcurement(row: GeneralProcurement): asserts row is LegacyProcurement {
  if (row.requestProtocolVersion !== 1 || row.projectId == null || row.companyEntityId == null || row.companyNameSnapshot == null || row.requestedAmountCents == null)
    throw new ConflictException("请从当前综合采购申请入口办理");
}

function assertLegacyDraft(input: UpdateGeneralProcurementDto): asserts input is UpdateGeneralProcurementDto & { projectId: string; companyEntityId: string; reason: string; requestedAmountCents: string } {
  if (!input.projectId || !input.companyEntityId || !input.reason?.trim() || input.requestedAmountCents == null) throw new BadRequestException("请填齐项目、费用承担公司、用途和申请金额");
}


const GENERAL_PROCUREMENT_LEDGER_COLUMNS: LedgerExcelColumn<Record<string, unknown>>[] = [
  { header: "采购编号", key: "code", width: 18, required: true },
  { header: "项目", key: "projectName", width: 24, required: true },
  { header: "采购单位", key: "companyName", width: 24, required: true },
  { header: "申请人", key: "applicantName", width: 14 },
  { header: "费用类别", key: "categoryLabel", width: 16 },
  { header: "采购内容与用途", key: "reason", width: 32 },
  { header: "供应商", key: "supplierName", width: 22 },
  {
    header: "预计金额（元）",
    key: "estimatedAmountYuan",
    width: 18,
    kind: "number",
    numFmt: LEDGER_MONEY_FORMAT,
    align: "right",
    total: "sum"
  },
  {
    header: "实际采购金额（元）",
    key: "actualAmountYuan",
    width: 18,
    kind: "number",
    numFmt: LEDGER_MONEY_FORMAT,
    align: "right",
    total: "sum"
  },
  { header: "合并报销说明", key: "mergedReimbursementNote", width: 34 },
  { header: "状态", key: "statusLabel", width: 16 },
  { header: "当前节点", key: "currentNodeName", width: 18 },
  { header: "当前处理人", key: "pendingApproverNames", width: 16 },
  { header: "退回原因", key: "returnReason", width: 28 },
  { header: "更新时间", key: "updatedAtIso", width: 16, kind: "date", numFmt: LEDGER_DATE_FORMAT }
];

function selectPrimaryGeneralReimbursement<
  T extends {
    status: string;
    linkedProcurementCount: number;
    viaProcurementLink: boolean;
  }
>(claims: readonly T[]): T | null {
  if (!claims.length) return null;
  const nonDraft = claims.filter((claim) => claim.status !== "draft");
  const pool = nonDraft.length ? nonDraft : claims;
  return (
    pool.find((claim) => claim.linkedProcurementCount > 1) ??
    pool.find((claim) => claim.viaProcurementLink) ??
    pool[0] ??
    null
  );
}

function generalProcurementCurrentNodeLabel(
  status: string,
  hasRejection: boolean,
  activeNodeName?: string
): string {
  if (status === "approval_pending") return activeNodeName ?? "审批中";
  if (status === "returned" || (status === "draft" && hasRejection)) return "已退回修改";
  if (status === "draft") return "草稿填写";
  if (status === "approved_pending_procurement") return "综合部采购";
  if (status === "closed") return "已完成";
  if (status === "approved_pending_archive") return "待综合部处理";
  if (status === "archived") return "待付款/报销";
  if (status === "abandoned") return "已结束";
  return "—";
}

function generalProcurementPendingOwnerLabel(
  status: string,
  applicantName: string,
  pendingApproverNames?: string
): string {
  if (status === "approval_pending") return pendingApproverNames ?? "审批人";
  if (status === "draft" || status === "returned") return applicantName || "申请人";
  if (status === "approved_pending_procurement" || status === "approved_pending_archive") return "综合部";
  return "—";
}

/** 预计金额采用业务协议原值，历史申请按原整数分转换。 */
function generalLedgerAmountYuan(item: {
  estimatedAmount: string | null;
  requestedAmountCents: string | null;
  requestProtocolVersion: number;
}): string | null {
  if (item.requestProtocolVersion === 2) return item.estimatedAmount;
  return item.requestedAmountCents === null
    ? null
    : formatMoneyCentsAsPlainYuan(BigInt(item.requestedAmountCents));
}
