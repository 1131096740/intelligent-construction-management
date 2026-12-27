import { expenseCashCostAvailable, expenseCashCostEvidenceSelect } from "../operating-ledger/expense-cash-cost-attribution";
import { reconcileProjectOverviewIntegrity } from "./project-overview-integrity";
import { requireLegacyOperatingCents } from "../operating-ledger/operating-money-protocol";
import { SETTLEMENT_SOURCE_TYPES } from "../operating-ledger/settlement-source-dedup";
import { SIGNED_SETTLEMENT_OPERATING_SOURCE_TYPE as SIGNED_SETTLEMENT_SOURCE } from "../settlement/signed-settlement-operating-source.adapter";
import { CONTRACT_SIGNED_CHANGE_SOURCE_TYPE } from "../operating-ledger/contract-signed-change-operating-source.adapter";
import { CONTRACT_WORK_COMPLETION_SOURCE } from "../contract/contract-work-completion-operating-source.adapter";
import {readCompanyTransferBalances} from "../company-transfer/company-transfer-summary";
import { createReadStream } from "node:fs";
import { mkdtemp, open, rm, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
  Optional,
  PayloadTooLargeException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { DownloadAnomalyMonitorService } from "../security/download-anomaly-monitor.service";
import {
  canPerform,
  chinaDateOnly,
  businessAmountFromLegacyCents,
  CONTRACT_RELATIONSHIP_LABELS,
  normalizeBusinessAmount,
  operatingContractRelationship,
  operatingProjectionExportMatches,
  OPERATING_PROJECTION_ROW_STATUSES,
  OPERATING_PROJECTION_ROW_STATUS_LABELS,
  PRIMARY_COST_CATEGORY_LABELS,
  type OperatingProjectionExportFilters
} from "@jiangkong/shared-domain";

import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { preflightProjectionWork, projectionPaymentDateCutoff } from "./projection-work-budget";
import {
  buildProjectionCacheSlotKey,
  hasFastWatermarkDelegate,
  ProjectionSingleFlight,
  ProjectionSnapshotCache,
  readProjectionWatermarkState,
  type ProjectionSnapshotCacheStats,
  type ProjectionWatermarkState,
  type SingleFlightLeaderHandle
} from "./projection-snapshot-cache";
import {
  advanceExpiredProjectBoundaries,
  hasPersistedSnapshotDelegate,
  persistProjectSnapshot,
  readPersistedProjectSnapshot,
  type PersistProjectSnapshotInput
} from "./projection-persisted-snapshot";
import { fingerprint } from "../operating-takeover/operating-takeover.utils";
import { buildExpenseClaimRefundSnapshot, buildProjectionRefundSnapshot, companyRefundCashFact, mergeProjectionTimeline, projectionCorrectionDetail, projectionRefundDetail, summarizeProjectionRefunds, type OwnedProjectionRefund, type ProjectionCorrectionFact } from "./payment-refund-projection";
import {
  loadActiveProjectCashReturns,
  projectCashReturnProjectionFacts,
  summarizeProjectCashReturnExternalPaidOffset,
  summarizeProjectCashReturnPublicCashInflow
} from "./project-cash-return-projection";
import {
  contractLegacyDebtOffsetProjectionFacts,
  loadActiveContractLegacyDebtOffsets
} from "./contract-legacy-debt-offset-projection";
import {
  loadActiveNonOperatingIncomes,
  nonOperatingIncomeProjectionFacts,
  summarizeNonOperatingIncomeBypassInflow
} from "./non-operating-income-projection";
import {
  loadActiveOfflinePaidBackfills,
  offlinePaidBackfillProjectionFacts
} from "./offline-paid-backfill-projection";
import {
  type OperatingProjectionExportKind
} from "./dto/operating-projection-export.dto";
import {
  ProjectVisibilityBudgetExceededError,
  ProjectVisibilityService
} from "../auth/project-visibility.service";
import { PROJECT_OVERVIEW_READ_POSITION_KEYS } from "../auth/ledger-read-positions";
import { hasSensitiveLedgerReadRole } from "../auth/sensitive-business-read";
import { ClearingReconciliationReaderService } from "../clearing/clearing-reconciliation-reader.service";
import { PrismaService } from "../database/prisma.service";
import {
  contractKeyFromSnapshot,
  reduceOperatingProjection,
  ProjectionResourceBudgetExceededError,
  toOperatingProjectionAggregate,
  OperatingProjectionStreamAccumulator,
  SettlementProjectionCandidates,
  projectionFactMatchesFilters,
  projectionLegacyContractAmountUnknown,
  toOperatingProjectionPublicDetail,
  type OperatingProjectionAggregateView,
  type OperatingProjectionReadModel,
  type OperatingProjectionV2ReadModel,
  type OperatingProjectionV2AggregateView,
  type ConfirmedCostBearingSlice,
  type ProjectionV2FactInput,
  type ProjectionV2ImpactInput,
  type ProjectionFactInput,
  type ProjectionFilters,
  type ProjectionHolderAliasInput,
  type ProjectionRiskInput,
  type ProjectionRestrictionSourceInput,
  type ProjectionScopeInput
} from "./operating-projection.reducer";
import {
  OperatingProjectionCursorCodec,
  projectionContextFingerprint,
  projectionFingerprintsMatch,
  projectionScopeFingerprint,
  type OperatingProjectionCursorPosition
} from "./operating-projection-cursor";

const PROJECT_QUERY_BATCH_SIZE = 100;
const DATABASE_IN_BATCH_SIZE = 1_000;
const OPERATING_FACT_BATCH_SIZE = 500;
const OPERATING_IMPACT_BATCH_SIZE = 2_000;
const DETAIL_IMPACT_SCAN_BATCH_SIZE = 200;
const MAX_DETAIL_SCAN_SNAPSHOT_BYTES = 8 * 1024 * 1024;
const MAX_DETAIL_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_EXPORT_BYTES = 8 * 1024 * 1024;
const CLEARING_CASE_BATCH_SIZE = 25;
const MAX_RESTRICTION_INTEGRITY_FACTS = 20_000;
const MAX_RESTRICTION_INTEGRITY_IMPACTS = 40_000;
const MAX_RESTRICTION_SOURCE_SNAPSHOT_BYTES = 8 * 1024 * 1024;
const MAX_PROJECT_SCOPE_SIZE = 500;
const MAX_HOLDER_ALIAS_COORDINATES = 20_000;
const MAX_HOLDER_BALANCE_COORDINATES = 20_000;
const MAX_SOURCE_REFERENCE_TOTALS = 20_000;
const MAX_CONCURRENT_READS_PER_ACTOR = 2;
const MAX_READS_PER_ACTOR_PER_MINUTE = 60;
const TRANSACTION_TIMEOUT_MS = 30_000;
const TRANSACTION_MAX_WAIT_MS = 5_000;
const STATEMENT_TIMEOUT_MS = 15_000;
const CLEARING_SOURCE_TYPE = "clearing_event_version";
const CLEARING_COST_CATEGORY_CODE = "construction_enterprise_deduction";

type ProtocolReadModel<P extends 1 | 2> = P extends 2 ? OperatingProjectionV2ReadModel : OperatingProjectionReadModel;

export interface ProjectProjectionQuery extends ProjectionFilters {
  numericProtocolVersion?: 1 | 2;
  projectId: string;
  asOf?: string;
}

export interface CompanyProjectionQuery extends ProjectionFilters {
  numericProtocolVersion?: 1 | 2;
  companyEntityId: string;
  asOf?: string;
}

export interface AsOfProjectionQuery extends ProjectionFilters {
  numericProtocolVersion?: 1 | 2;
  scopeKind: "project" | "company" | "projects";
  projectId?: string;
  projectIds?: string[];
  companyEntityId?: string;
  asOf?: string;
}

export interface ProjectionDetailPageQuery {
  cursor?: string;
  pageSize?: number | string;
}

export interface AsOfProjectionDetailQuery extends ProjectionFilters, ProjectionDetailPageQuery {
  numericProtocolVersion?: 1 | 2;
  scopeKind: string;
  projectId?: string;
  projectIds?: string | string[];
  companyEntityId?: string;
  asOf?: string;
}

type ExpenseCashProjectionRow = {
  cashAmountCents: bigint;
  confirmedAttribution: ConfirmedCostBearingSlice | null;
  attributionNeedsReview: boolean;
};

type SyntheticFactImpactDetailEntry = {
  source: "cash_return" | "legacy_debt_offset" | "non_operating_income" | "offline_paid_backfill";
  id: string;
  occurredAt: string;
  fact: ProjectionFactInput;
  impact: ProjectionFactInput["impacts"][number];
  subjectLabels: string[];
};

type ProjectionReadContext = {
  numericProtocolVersion?: 1 | 2;
  readAt: Date;
  cutoffAt: Date;
  scope: ProjectionScopeInput;
  projectById: Map<string, { id: string; code: string; name: string }>;
  costAttributionByFactId?: Map<string, { companyEntityVersionId: string; companyName: string }>;
  projectBorneExpenseClaimIds?: ReadonlySet<string>;
  expenseCashByImpactId: Map<string, ExpenseCashProjectionRow[]>;
  suppressedSettlementFactIds: ReadonlySet<string>;
  uncertainSettlementFactIds: ReadonlySet<string>;
  constructionEnterpriseSubjectIds?: string[];
  companyEntityVersionIds?: string[];
  affiliateAssignments: Array<{
    id: string;
    projectId: string;
    businessPartyId: string;
    businessPartyVersionId: string;
  }>;
  riskDetailsAllowed: boolean;
  moneyComplete: boolean;
  sourceReferenceTotals: OperatingProjectionReadModel["sourceReferenceTotals"];
  projectionContextFingerprint: string;
  refundRows: Map<string, { refund: OwnedProjectionRefund; original: ProjectionFactInput; subjectLabel: string }>;
  correctionRows: Map<string, { correction: ProjectionCorrectionFact; original: ProjectionFactInput; subjectLabel: string; cashKind: "company" | "enterprise" | "public_cash" | "opening_basis"; leg: "original" | "corrected" }>;
  syntheticFactDetails: SyntheticFactImpactDetailEntry[];
};

export class OwnerSettlementBelowCentForCloseError extends ConflictException {
  constructor(source: "业主结算" | "报销成本" | "已签结算" | "其他合同履约确认" | "合同参考金额" = "业主结算") {
    super(`${source}含不足一分的金额，当前收口不能准确记账。本次操作已阻止，已冻结的历史仍可查看。`);
  }
}

export type OperatingProjectionTransactionProjectRead = Readonly<{
  projection: OperatingProjectionReadModel;
  aggregate: OperatingProjectionAggregateView;
  readAt: Date;
  cutoffAt: Date;
  fingerprint: string;
}>;

@Injectable()
export class OperatingProjectionService {
  private readonly detailCursor = new OperatingProjectionCursorCodec();
  private readonly readLimiter = new OperatingProjectionReadLimiter();
  private readonly snapshotCache = new ProjectionSnapshotCache<
    OperatingProjectionReadModel | OperatingProjectionV2ReadModel,
    ProjectionReadContext
  >();
  private readonly singleFlight = new ProjectionSingleFlight<{
    projection: OperatingProjectionReadModel | OperatingProjectionV2ReadModel;
    context: ProjectionReadContext;
  }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly projectVisibility: ProjectVisibilityService,
    private readonly clearingReconciliation: ClearingReconciliationReaderService,
    private readonly audit: AuditService,
    private readonly auth: AuthService,
    @Optional() private readonly downloadAnomalyMonitor?: DownloadAnomalyMonitorService
  ) {}

  clearSnapshotCache(): void {
    this.snapshotCache.clear();
  }

  getSnapshotCacheStats(): ProjectionSnapshotCacheStats {
    return this.snapshotCache.stats();
  }

  acquireCompatibilityReadSlot(actorUserId: string): () => void {
    return this.readLimiter.acquire(actorUserId);
  }

  async readProjectInTransaction(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    input: { projectId: string; fixedReadAt?: Date }
  ): Promise<OperatingProjectionTransactionProjectRead> {
    const projectId = required(input.projectId, "项目标识不能为空");
    const releaseReadSlot = this.readLimiter.acquire(actorUserId);
    try {
      const result = await this.readProjectionBundleWithAcquiredSlot({
        actorUserId,
        scope: { kind: "project", projectId, filters: {} },
        requireOverviewPermission: true,
        fixedReadAt: input.fixedReadAt,
        transactionClient: tx,
        allowExactCentsForClose: true
      }, async (_client, _projectIds, context) => ({
        readAt: context.readAt,
        cutoffAt: context.cutoffAt,
        fingerprint: context.projectionContextFingerprint
      }));
      return Object.freeze({
        projection: result.projection,
        aggregate: toOperatingProjectionAggregate(result.projection),
        readAt: result.additional.readAt,
        cutoffAt: result.additional.cutoffAt,
        fingerprint: result.additional.fingerprint
      });
    } finally {
      releaseReadSlot();
    }
  }

  async getProjectView(actorUserId: string, input: ProjectProjectionQuery & { numericProtocolVersion: 2 }): Promise<OperatingProjectionV2AggregateView>;
  async getProjectView(actorUserId: string, input: ProjectProjectionQuery & { numericProtocolVersion?: 1 }): Promise<OperatingProjectionAggregateView>;
  async getProjectView(
    actorUserId: string,
    input: ProjectProjectionQuery
  ): Promise<OperatingProjectionAggregateView | OperatingProjectionV2AggregateView> {
    const projectId = required(input.projectId, "项目标识不能为空");
    if (input.numericProtocolVersion === 2) {
      const aggregate = toOperatingProjectionAggregate(
        await this.readProjection({
          numericProtocolVersion: 2,
          actorUserId,
          scope: { kind: "project", projectId, filters: projectionFilters(input) },
          asOf: input.asOf
        })
      );
      const integrity = await reconcileProjectOverviewIntegrity(this.prisma, projectId, aggregate, {
        asOf: input.asOf,
        filterCompanyEntityId: input.companyEntityId,
        checkEvidenceGap: false
      });
      return integrity === aggregate.integrity ? aggregate : { ...aggregate, integrity };
    }
    if (input.numericProtocolVersion !== undefined && input.numericProtocolVersion !== 1) throw new BadRequestException("经营读取金额协议不正确");
    const aggregate = toOperatingProjectionAggregate(
      await this.readProjection({
        actorUserId,
        scope: {
          kind: "project",
          projectId,
          filters: projectionFilters(input)
        },
        asOf: input.asOf
      })
    );
    const integrity = await reconcileProjectOverviewIntegrity(this.prisma, projectId, aggregate, {
      asOf: input.asOf,
      filterCompanyEntityId: input.companyEntityId,
      checkEvidenceGap: false
    });
    return integrity === aggregate.integrity ? aggregate : { ...aggregate, integrity };
  }

  async getCompanyView(actorUserId: string, input: CompanyProjectionQuery & { numericProtocolVersion: 2 }): Promise<OperatingProjectionV2AggregateView>;
  async getCompanyView(actorUserId: string, input: CompanyProjectionQuery & { numericProtocolVersion?: 1 }): Promise<OperatingProjectionAggregateView>;
  async getCompanyView(
    actorUserId: string,
    input: CompanyProjectionQuery
  ): Promise<OperatingProjectionAggregateView | OperatingProjectionV2AggregateView> {
    const companyEntityId = required(input.companyEntityId, "公司主体标识不能为空");
    if (input.numericProtocolVersion === 2) return toOperatingProjectionAggregate(await this.readProjection({ numericProtocolVersion: 2, actorUserId, scope: { kind: "company", companyEntityId, filters: { ...projectionFilters(input), companyEntityId } }, asOf: input.asOf }));
    if (input.numericProtocolVersion !== undefined && input.numericProtocolVersion !== 1) throw new BadRequestException("经营读取金额协议不正确");
    return toOperatingProjectionAggregate(await this.readProjection({
      actorUserId,
      scope: {
        kind: "company",
        companyEntityId,
        filters: { ...projectionFilters(input), companyEntityId }
      },
      asOf: input.asOf
    }));
  }

  async getAsOfView(actorUserId: string, input: AsOfProjectionQuery & { numericProtocolVersion: 2 }): Promise<OperatingProjectionV2AggregateView>;
  async getAsOfView(actorUserId: string, input: AsOfProjectionQuery & { numericProtocolVersion?: 1 }): Promise<OperatingProjectionAggregateView>;
  async getAsOfView(actorUserId: string, input: AsOfProjectionQuery): Promise<OperatingProjectionAggregateView | OperatingProjectionV2AggregateView>;
  async getAsOfView(
    actorUserId: string,
    input: AsOfProjectionQuery
  ): Promise<OperatingProjectionAggregateView | OperatingProjectionV2AggregateView> {
    const { numericProtocolVersion, ...viewInput } = input;
    if (numericProtocolVersion !== undefined && numericProtocolVersion !== 1 && numericProtocolVersion !== 2) throw new BadRequestException("经营读取金额协议不正确");
    if (input.scopeKind === "project") {
      const request = { ...viewInput, projectId: required(input.projectId, "项目标识不能为空") };
      return numericProtocolVersion === 2 ? this.getProjectView(actorUserId, { ...request, numericProtocolVersion: 2 }) : this.getProjectView(actorUserId, request);
    }
    if (input.scopeKind === "company") {
      const request = { ...viewInput, companyEntityId: required(input.companyEntityId, "公司主体标识不能为空") };
      return numericProtocolVersion === 2 ? this.getCompanyView(actorUserId, { ...request, numericProtocolVersion: 2 }) : this.getCompanyView(actorUserId, request);
    }
    if (numericProtocolVersion === 2) return toOperatingProjectionAggregate(await this.readProjection({ numericProtocolVersion: 2, actorUserId, scope: { kind: "projects", projectIds: input.projectIds, filters: projectionFilters(input) }, asOf: input.asOf }));
    return toOperatingProjectionAggregate(await this.readProjection({
      actorUserId,
      scope: {
        kind: "projects",
        projectIds: input.projectIds,
        filters: projectionFilters(input)
      },
      asOf: input.asOf
    }));
  }

  async getProjectDetailPage(
    actorUserId: string,
    input: ProjectProjectionQuery & ProjectionDetailPageQuery
  ) {
    const releaseReadSlot = this.readLimiter.acquire(actorUserId);
    try {
      const projectId = required(input.projectId, "项目标识不能为空");
      return await this.readDetailPageWithAcquiredSlot(actorUserId, {
        scope: { kind: "project", projectId, filters: projectionFilters(input) },
        numericProtocolVersion: input.numericProtocolVersion,
        asOf: input.asOf,
        cursor: input.cursor,
        pageSize: input.pageSize
      });
    } finally {
      releaseReadSlot();
    }
  }

  async getCompanyDetailPage(
    actorUserId: string,
    input: CompanyProjectionQuery & ProjectionDetailPageQuery
  ) {
    const releaseReadSlot = this.readLimiter.acquire(actorUserId);
    try {
      const companyEntityId = required(input.companyEntityId, "公司主体标识不能为空");
      return await this.readDetailPageWithAcquiredSlot(actorUserId, {
        scope: {
          kind: "company",
          companyEntityId,
          filters: { ...projectionFilters(input), companyEntityId }
        },
        numericProtocolVersion: input.numericProtocolVersion,
        asOf: input.asOf,
        cursor: input.cursor,
        pageSize: input.pageSize
      });
    } finally {
      releaseReadSlot();
    }
  }

  async getAsOfDetailPage(
    actorUserId: string,
    input: AsOfProjectionDetailQuery
  ) {
    const releaseReadSlot = this.readLimiter.acquire(actorUserId);
    try {
      const normalizedInput = normalizeAsOfProjectionDetailQuery(input);
      return await this.readDetailPageWithAcquiredSlot(actorUserId, {
        ...asOfProjectionInput(actorUserId, normalizedInput),
        cursor: input.cursor,
        pageSize: input.pageSize
      });
    } finally {
      releaseReadSlot();
    }
  }

  private async readDetailPageWithAcquiredSlot(
    actorUserId: string,
    input: {
      scope: Omit<ProjectionScopeInput, "projectIds"> & { projectIds?: string[] };
      numericProtocolVersion?: 1 | 2;
      asOf?: string;
      cursor?: string;
      pageSize?: number | string;
    }
  ) {
    if (input.numericProtocolVersion !== undefined && input.numericProtocolVersion !== 1 && input.numericProtocolVersion !== 2) throw new BadRequestException("经营读取金额协议不正确");
    const pageSize = projectionDetailPageSize(input.pageSize);
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 200) {
      throw new BadRequestException("经营汇总明细每页条数必须是 1 到 200 的整数");
    }
    const requestScope = projectionCursorRequestScope(input.scope);
    const cursor = input.cursor
      ? this.detailCursor.read(input.cursor, {
          actorUserId,
          scope: requestScope,
          pageSize,
          asOf: input.asOf
        })
      : null;
    const bundle = await this.readProjectionBundleWithAcquiredSlot({
      actorUserId,
      numericProtocolVersion: input.numericProtocolVersion ?? 1,
      scope: input.scope,
      asOf: input.asOf,
      requireDetailPermission: true,
      fixedReadAt: cursor ? new Date(cursor.readAt) : undefined,
      fixedCutoffAt: cursor ? new Date(cursor.cutoffAt) : undefined
    }, async (tx, _projectIds, context, projection) => {
      if (cursor && cursor.scopeFingerprint !== projectionScopeFingerprint(context.scope)) {
        throw new BadRequestException("经营汇总明细游标范围与当前可见项目不一致");
      }
      if (
        cursor &&
        !projectionFingerprintsMatch(
          cursor.projectionContextFingerprint,
          context.projectionContextFingerprint
        )
      ) {
        throw new BadRequestException("经营汇总明细上下文已变化，请重新读取首屏");
      }
      const position = cursor?.position ?? null;
      let detailPage = position?.phase === "risks"
        ? await this.readRiskDetailPageInTransaction(tx, context, position, pageSize)
        : position?.phase === "done"
          ? { items: [], nextPosition: null }
          : await readMergedDetailPageInTransaction(tx, context, position, pageSize);
      if (
        detailPage.items.length === 0 &&
        detailPage.nextPosition?.phase === "risks"
      ) {
        detailPage = await this.readRiskDetailPageInTransaction(
          tx,
          context,
          detailPage.nextPosition,
          pageSize
        );
      }
      const nextCursor = detailPage.nextPosition
        ? this.detailCursor.issue({
            actorUserId,
            requestedAsOf: input.asOf?.trim() || null,
            requestScope,
            scope: context.scope,
            projectionContextFingerprint: context.projectionContextFingerprint,
            readAt: context.readAt.toISOString(),
            cutoffAt: context.cutoffAt.toISOString(),
            pageSize,
            position: detailPage.nextPosition
          })
        : null;
      const response = {
        projection: projection.schema === "operating_projection/V2" ? toOperatingProjectionAggregate(projection) : toOperatingProjectionAggregate(projection),
        items: detailPage.items,
        page: {
          pageSize,
          readAt: projection.asOf.readAt,
          nextCursor
        }
      };
      assertDetailResponseWithinBudget(response);
      return response;
    });
    return bundle.additional;
  }

  private async readRiskDetailPageInTransaction(
    tx: Prisma.TransactionClient,
    context: ProjectionReadContext,
    position: Extract<OperatingProjectionCursorPosition, { phase: "risks" }>,
    pageSize: number,
    includeExportMetadata = false
  ): Promise<{ items: Array<Record<string, unknown>>; nextPosition: OperatingProjectionCursorPosition | null }> {
    if (!context.riskDetailsAllowed) return { items: [], nextPosition: null };
    const filters = context.scope.filters;
    if (
      (filters?.sourceType && filters.sourceType !== CLEARING_SOURCE_TYPE) ||
      (filters?.costCategoryCode && filters.costCategoryCode !== CLEARING_COST_CATEGORY_CODE) ||
      filters?.companyEntityId ||
      filters?.counterpartyId
    ) {
      return { items: [], nextPosition: null };
    }
    const items: Array<Record<string, unknown>> = [];
    const projectIds = [...context.scope.projectIds].sort();
    const firstProjectIndex = position.projectId
      ? Math.max(0, projectIds.indexOf(position.projectId))
      : 0;
    for (let projectIndex = firstProjectIndex; projectIndex < projectIds.length; projectIndex += 1) {
      const projectId = projectIds[projectIndex]!;
      const assignmentIds = filters?.constructionEnterpriseId
        ? context.affiliateAssignments
            .filter((assignment) => assignment.projectId === projectId && [
              assignment.id,
              assignment.businessPartyId,
              assignment.businessPartyVersionId
            ].includes(filters.constructionEnterpriseId!))
            .map((assignment) => assignment.id)
        : undefined;
      if (filters?.constructionEnterpriseId && !assignmentIds?.length) continue;
      let afterCaseId = projectId === position.projectId ? position.clearingCaseId : undefined;
      let includeAfterCase = Boolean(afterCaseId && (position.itemOffset ?? 0) > 0);
      for (;;) {
        const cases = await tx.clearingCase.findMany({
          where: {
            projectId,
            ...(assignmentIds
              ? { constructionEnterpriseAssignmentId: { in: assignmentIds } }
              : {}),
            ...(afterCaseId
              ? { id: includeAfterCase ? { gte: afterCaseId } : { gt: afterCaseId } }
              : {})
          },
          select: { id: true },
          orderBy: { id: "asc" },
          take: CLEARING_CASE_BATCH_SIZE
        });
        includeAfterCase = false;
        if (!cases.length) break;
        for (const clearingCase of cases) {
          const risk = await this.clearingReconciliation
            .readClearingReconciliationRiskInTransaction(tx, {
              projectId,
              asOf: context.cutoffAt,
              readAt: context.readAt,
              clearingCaseIds: [clearingCase.id]
            });
          const rows = publicRiskDetailRows(
            projectId,
            context.projectById.get(projectId),
            risk,
            includeExportMetadata
          );
          const offset = projectId === position.projectId &&
            clearingCase.id === position.clearingCaseId
            ? position.itemOffset ?? 0
            : 0;
          for (let index = offset; index < rows.length; index += 1) {
            if (items.length === pageSize) {
              return {
                items,
                nextPosition: {
                  phase: "risks",
                  projectId,
                  clearingCaseId: clearingCase.id,
                  itemOffset: index
                }
              };
            }
            items.push(rows[index]!);
          }
          afterCaseId = clearingCase.id;
        }
        if (cases.length < CLEARING_CASE_BATCH_SIZE) break;
      }
    }
    return { items, nextPosition: null };
  }

  private async authorizeExportScopeBeforePassword(
    actorUserId: string,
    input: AsOfProjectionQuery & OperatingProjectionExportFilters
  ) {
    if (
      typeof (this.prisma as unknown as { project?: { findMany?: unknown } })?.project?.findMany !== "function" ||
      typeof this.projectVisibility?.effectiveRoleKeysByProjectInTransaction !== "function" ||
      typeof this.projectVisibility?.visibleRequestedProjectIdsInTransaction !== "function"
    ) {
      return;
    }
    const queryInput = asOfProjectionInput(actorUserId, input);
    const readAt = new Date();
    const cutoffAt = projectionCutoff(queryInput.asOf, readAt);
    const requestedProjectIds = queryInput.scope.kind === "project"
      ? [required(queryInput.scope.projectId, "项目标识不能为空")]
      : queryInput.scope.kind === "company"
        ? await this.readCompanyProjectIdsInTransaction(
            this.prisma,
            required(queryInput.scope.companyEntityId, "公司主体标识不能为空"),
            cutoffAt,
            readAt
          )
        : queryInput.scope.projectIds === undefined
          ? undefined
          : Array.from(new Set(queryInput.scope.projectIds));
    if (requestedProjectIds && requestedProjectIds.length > MAX_PROJECT_SCOPE_SIZE) {
      throw new ProjectionResourceBudgetExceededError();
    }
    const visibleProjectIds = requestedProjectIds
      ? await this.projectVisibility.visibleRequestedProjectIdsInTransaction(
          this.prisma,
          actorUserId,
          requestedProjectIds
        )
      : await this.projectVisibility.visibleProjectIdsWithinBudgetInTransaction(
          this.prisma,
          actorUserId,
          MAX_PROJECT_SCOPE_SIZE
        );
    const effectiveRequestedProjectIds = queryInput.scope.kind === "company"
      ? visibleProjectIds
      : requestedProjectIds ?? visibleProjectIds;
    const visibleProjectIdSet = new Set(visibleProjectIds);
    if (effectiveRequestedProjectIds.some((projectId) => !visibleProjectIdSet.has(projectId))) {
      throw new ForbiddenException(
        queryInput.scope.kind === "project"
          ? "无权查看该项目经营汇总"
          : "所选范围包含无权查看的项目经营汇总"
      );
    }
    const projectIds = queryInput.scope.kind === "company"
      ? effectiveRequestedProjectIds
      : await this.resolveProjectIdsInTransaction(
          this.prisma,
          { ...queryInput.scope, projectIds: effectiveRequestedProjectIds },
          cutoffAt,
          readAt
        );
    if (projectIds.length > MAX_PROJECT_SCOPE_SIZE) {
      throw new ProjectionResourceBudgetExceededError();
    }
    if (!projectIds.length && queryInput.scope.kind === "project") {
      throw new NotFoundException("项目不存在或已停用");
    }
    if (projectIds.length > 0) {
      const roleKeysByProject =
        await this.projectVisibility.effectiveRoleKeysByProjectInTransaction(
          this.prisma,
          actorUserId,
          projectIds
        );
      if (projectIds.some((projectId) =>
        !canPerform("operating_projection.detail.read", roleKeysByProject.get(projectId) ?? [])
      )) {
        throw new ForbiddenException("当前岗位无权查看经营汇总明细");
      }
    }
  }

  async exportView(
    actorUserId: string,
    input: AsOfProjectionQuery & OperatingProjectionExportFilters,
    confirmationPassword: string,
    exportKind: OperatingProjectionExportKind
  ) {
    const trimmedPassword = required(
      confirmationPassword,
      "导出经营汇总前必须输入当前登录密码"
    );
    await this.authorizeExportScopeBeforePassword(actorUserId, input);
    await this.auth.confirmPassword(actorUserId, trimmedPassword);
    const headers = [
      "项目编号",
      "项目名称",
      "来源类型",
      "来源业务编号",
      "事实类型",
      "合同分类",
      "证据等级",
      "金额口径",
      "业务状态",
      "业务发生时间",
      "确认时间",
      "经营影响",
      "方向",
      "金额（元）",
      "成本分类",
      "资金用途",
      "主体/往来方",
      "待核对状态",
      "历史接管来源"
    ];
    const output = await BoundedProjectionCsvFile.create(headers);
    try {
      const auditContext = await this.readExportProjection(
        actorUserId,
        input,
        exportKind,
        output
      );
      const fileName = `${EXPORT_KIND_FILE_NAMES[exportKind]}_${auditContext.businessDate}.csv`;
      const auditScope: Prisma.InputJsonObject = {
        kind: input.scopeKind,
        projectIds: auditContext.projectIds,
        ...(input.scopeKind === "project" && auditContext.projectIds[0]
          ? { projectId: auditContext.projectIds[0] }
          : {}),
        ...(input.scopeKind === "company" && input.companyEntityId
          ? { companyEntityId: input.companyEntityId.trim() }
          : {})
      };
      const auditFilters = Object.fromEntries(
        Object.entries({ ...projectionFilters(input), ...auditContext.exportFilters })
      ) as Prisma.InputJsonObject;
      await this.audit.record(this.prisma, {
        actorUserId,
        action: "operating_projection.export",
        businessType: "operating_projection",
        metadata: {
          exportKind,
          ...(input.numericProtocolVersion === 2 ? { numericProtocolVersion: 2 } : {}),
          scope: auditScope,
          filters: auditFilters,
          effectiveRoleKeysByProject: auditContext.effectiveRoleKeysByProject,
          businessDate: auditContext.businessDate,
          readAt: auditContext.readAt,
          rowCount: auditContext.rowCount,
          fileName
        }
      });
      await this.downloadAnomalyMonitor
        ?.recordDownloadAndInspect({
          actorUserId,
          fileCount: 1,
          totalBytes: output.totalBytes,
          source: "ledger_export",
          targetLabel: `${EXPORT_KIND_FILE_NAMES[exportKind]}（${auditContext.rowCount} 行）`
        })
        .catch(() => undefined);
      return {
        fileName,
        contentType: "text/csv; charset=utf-8",
        stream: await output.openReadStream()
      };
    } catch (error) {
      await output.dispose();
      throw error;
    }
  }

  private async readExportProjection(
    actorUserId: string,
    input: AsOfProjectionQuery & OperatingProjectionExportFilters,
    exportKind: OperatingProjectionExportKind,
    output: BoundedProjectionCsvFile
  ) {
    const bundle = await this.readProjectionBundle(
      { ...asOfProjectionInput(actorUserId, input), requireDetailPermission: true },
      async (tx, projectIds, context, projection) => {
        const exportFilters = normalizeProjectionExportFilters(input,
          projection.asOf.businessDate);
        const effectiveRoleKeysByProject =
          await this.projectVisibility.effectiveRoleKeysByProjectInTransaction(
            tx,
            actorUserId,
            projectIds
          );
        let rowCount = 0;
        let position: OperatingProjectionCursorPosition | null = null;
        for (;;) {
          const detailPage: ProjectionDetailPageResult = position?.phase === "risks"
            ? await this.readRiskDetailPageInTransaction(
                tx,
                context,
                position,
                DETAIL_IMPACT_SCAN_BATCH_SIZE,
                true
              )
            : position?.phase === "done"
              ? { items: [], nextPosition: null }
              : await readMergedDetailPageInTransaction(
                  tx,
                  context,
                  position,
                  DETAIL_IMPACT_SCAN_BATCH_SIZE,
                  true
                );
          for (const item of detailPage.items) {
            const csvRow = projectionExportCsvRow(item, exportKind, exportFilters);
            if (!csvRow) continue;
            await output.writeRow(csvRow);
            rowCount += 1;
          }
          if (!detailPage.nextPosition) break;
          position = detailPage.nextPosition;
        }
        return {
          projectIds,
          effectiveRoleKeysByProject: Object.fromEntries(
            Array.from(effectiveRoleKeysByProject.entries())
          ),
          businessDate: projection.asOf.businessDate,
          exportFilters,
          readAt: projection.asOf.readAt,
          rowCount
        };
      }
    );
    return bundle.additional;
  }

  async readProjectCompatibilitySnapshot<T>(
    actorUserId: string,
    input: ProjectProjectionQuery,
    readAdditional: (tx: Prisma.TransactionClient, projectIds: string[], context: ProjectionReadContext) => Promise<T>
  ): Promise<{
    projection: OperatingProjectionV2AggregateView;
    additional: T;
    canExportDetail: boolean;
  }> {
    const projectId = required(input.projectId, "项目标识不能为空");
    const bundle = await this.readProjectionBundle({
      actorUserId,
      numericProtocolVersion: 2,
      scope: {
        kind: "project",
        projectId,
        filters: projectionFilters(input)
      },
      asOf: input.asOf
    }, async (tx, projectIds, context) => {
      const effectiveRoleKeysByProject =
        await this.projectVisibility.effectiveRoleKeysByProjectInTransaction(
          tx,
          actorUserId,
          projectIds
        );
      const additional = await readAdditional(tx, projectIds, context);
      return {
        additional,
        canExportDetail: projectIds.every((currentProjectId) =>
          canPerform(
            "operating_projection.detail.read",
            effectiveRoleKeysByProject.get(currentProjectId) ?? []
          )
        )
      };
    });
    return {
      projection: toOperatingProjectionAggregate(bundle.projection),
      additional: bundle.additional.additional,
      canExportDetail: bundle.additional.canExportDetail
    };
  }

  async readFundsCompatibilitySnapshot<T>(
    actorUserId: string,
    input: { projectIds?: string[] },
    readAdditional: (
      tx: Prisma.TransactionClient,
      projectIds: string[],
      context: ProjectionReadContext
    ) => Promise<T>
  ): Promise<{
    integrity: OperatingProjectionReadModel["integrity"];
    sourceReferenceTotals: OperatingProjectionReadModel["sourceReferenceTotals"];
    additional: T;
  }> {
    const bundle = await this.readProjectionBundle({
      actorUserId,
      numericProtocolVersion: 2,
      scope: {
        kind: "projects",
        projectIds: input.projectIds,
        filters: {}
      },
      collectSourceReferenceTotals: true
    }, readAdditional);
    return {
      integrity: bundle.projection.integrity,
      sourceReferenceTotals: bundle.projection.sourceReferenceTotals,
      additional: bundle.additional
    };
  }

  private async readProjection<P extends 1 | 2 = 1>(input: {
    numericProtocolVersion?: P;
    actorUserId: string;
    scope: Omit<ProjectionScopeInput, "projectIds"> & { projectIds?: string[] };
    asOf?: string;
    requireDetailPermission?: boolean;
  }): Promise<ProtocolReadModel<P>> {
    return (await this.readProjectionBundle({
      ...input,
      requireOverviewPermission: true
    })).projection;
  }

  private async readProjectionBundle<T = undefined, P extends 1 | 2 = 1>(input: {
    numericProtocolVersion?: P;
    actorUserId: string;
    scope: Omit<ProjectionScopeInput, "projectIds"> & { projectIds?: string[] };
    asOf?: string;
    requireDetailPermission?: boolean;
    requireOverviewPermission?: boolean;
    collectSourceReferenceTotals?: boolean;
    fixedReadAt?: Date;
    fixedCutoffAt?: Date;
  }, readAdditional?: (
    tx: Prisma.TransactionClient,
    projectIds: string[],
    context: ProjectionReadContext,
    projection: ProtocolReadModel<P>
  ) => Promise<T>): Promise<{
    projection: ProtocolReadModel<P>;
    additional: T;
  }> {
    const releaseReadSlot = this.readLimiter.acquire(input.actorUserId);
    try {
      return await this.readProjectionBundleWithAcquiredSlot(input, readAdditional);
    } finally {
      releaseReadSlot();
    }
  }

  private async readProjectionBundleWithAcquiredSlot<T = undefined, P extends 1 | 2 = 1>(input: {
    numericProtocolVersion?: P;
    actorUserId: string;
    scope: Omit<ProjectionScopeInput, "projectIds"> & { projectIds?: string[] };
    asOf?: string;
    requireDetailPermission?: boolean;
    requireOverviewPermission?: boolean;
    collectSourceReferenceTotals?: boolean;
    fixedReadAt?: Date;
    fixedCutoffAt?: Date;
    transactionClient?: Prisma.TransactionClient;
    allowExactCentsForClose?: boolean;
  }, readAdditional?: (
    tx: Prisma.TransactionClient,
    projectIds: string[],
    context: ProjectionReadContext,
    projection: ProtocolReadModel<P>
  ) => Promise<T>): Promise<{
    projection: ProtocolReadModel<P>;
    additional: T;
  }> {
    try {
      const readWithinTransaction = async (tx: Prisma.TransactionClient) => {
      if (!input.transactionClient) {
        await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
      }
      const databaseReadAt = (await tx.$queryRaw<Array<{ readAt: Date }>>(Prisma.sql`
        SELECT CURRENT_TIMESTAMP AS "readAt",
          set_config('statement_timeout', ${String(STATEMENT_TIMEOUT_MS)}, true)
      `))[0]?.readAt;
      if (!databaseReadAt) throw new BadRequestException("数据库未返回经营汇总读取时点");
      if (input.fixedReadAt && input.fixedReadAt.getTime() > databaseReadAt.getTime()) {
        throw new BadRequestException("经营汇总游标读取时点晚于当前数据库时点");
      }
      const readAt = input.fixedReadAt ?? databaseReadAt;
      const cutoffAt = input.fixedCutoffAt ?? projectionCutoff(input.asOf, readAt);
      const requestedProjectIds = input.scope.kind === "project"
        ? [required(input.scope.projectId, "项目标识不能为空")]
        : input.scope.kind === "company"
          ? await this.readCompanyProjectIdsInTransaction(
              tx,
              required(input.scope.companyEntityId, "公司主体标识不能为空"),
              cutoffAt,
              readAt
            )
          : input.scope.projectIds === undefined
            ? undefined
            : Array.from(new Set(input.scope.projectIds));
      if (requestedProjectIds && requestedProjectIds.length > MAX_PROJECT_SCOPE_SIZE) {
        throw new ProjectionResourceBudgetExceededError();
      }
      const visibleProjectIds = requestedProjectIds
        ? await this.projectVisibility.visibleRequestedProjectIdsInTransaction(
            tx,
            input.actorUserId,
            requestedProjectIds
          )
        : await this.projectVisibility.visibleProjectIdsWithinBudgetInTransaction(
            tx,
            input.actorUserId,
            MAX_PROJECT_SCOPE_SIZE
          );
      const effectiveRequestedProjectIds = input.scope.kind === "company"
        ? visibleProjectIds
        : requestedProjectIds ?? visibleProjectIds;
      const visibleProjectIdSet = new Set(visibleProjectIds);
      if (effectiveRequestedProjectIds.some((projectId) => !visibleProjectIdSet.has(projectId))) {
        throw new ForbiddenException(
          input.scope.kind === "project"
            ? "无权查看该项目经营汇总"
            : "所选范围包含无权查看的项目经营汇总"
        );
      }
      const projectIds = input.scope.kind === "company"
        ? effectiveRequestedProjectIds
        : await this.resolveProjectIdsInTransaction(tx, {
            ...input.scope,
            projectIds: effectiveRequestedProjectIds
          }, cutoffAt, readAt);
      if (projectIds.length > MAX_PROJECT_SCOPE_SIZE) {
        throw new ProjectionResourceBudgetExceededError();
      }
      if (!projectIds.length && input.scope.kind === "project") {
        throw new NotFoundException("项目不存在或已停用");
      }
      let detailRolesByProject: Map<string, string[]> | undefined;
      if (input.requireDetailPermission || input.requireOverviewPermission) {
        const roleKeysByProject =
          await this.projectVisibility.effectiveRoleKeysByProjectInTransaction(
            tx,
            input.actorUserId,
            projectIds
          );
        if (input.requireDetailPermission) {
          detailRolesByProject = roleKeysByProject;
          if (projectIds.some((projectId) =>
            !canPerform(
              "operating_projection.detail.read",
              roleKeysByProject.get(projectId) ?? []
            )
          )) {
            throw new ForbiddenException("当前岗位无权查看经营汇总明细");
          }
        } else if (projectIds.some((projectId) =>
          !PROJECT_OVERVIEW_READ_POSITION_KEYS.some((position) =>
            (roleKeysByProject.get(projectId) ?? []).includes(position)
          )
        )) {
          throw new ForbiddenException("所选范围包含当前岗位无权查看概览的项目");
        }
      }
      const cacheEligible =
        !input.transactionClient &&
        projectIds.length > 0 &&
        projectIds.length <= MAX_PROJECT_SCOPE_SIZE;
      const cacheSlotKey = cacheEligible
        ? buildProjectionCacheSlotKey({
            scopeKind: input.scope.kind,
            projectIds,
            filters: input.scope.filters,
            numericProtocolVersion: input.numericProtocolVersion ?? 1,
            collectSourceReferenceTotals: Boolean(input.collectSourceReferenceTotals),
            allowExactCentsForClose: Boolean(input.allowExactCentsForClose),
            requireDetailPermission: Boolean(input.requireDetailPermission),
            detailRolesByProject,
            cutoffAt,
            readAt,
            hasExplicitCutoff: Boolean(input.fixedCutoffAt || input.asOf?.trim()),
            hasFixedReadAt: Boolean(input.fixedReadAt)
          })
        : null;
      const hasActiveFilters = Boolean(
        input.scope.filters &&
        Object.values(input.scope.filters).some(
          (value) => value !== undefined && value !== null && value !== ""
        )
      );
      const persistedEligible = Boolean(
        cacheEligible &&
        input.scope.kind === "project" &&
        projectIds.length === 1 &&
        !hasActiveFilters &&
        !input.requireDetailPermission &&
        !input.collectSourceReferenceTotals &&
        !input.allowExactCentsForClose &&
        !input.fixedCutoffAt &&
        !input.asOf?.trim() &&
        !input.fixedReadAt &&
        !readAdditional &&
        hasPersistedSnapshotDelegate(tx)
      );
      let precomputedWatermarkState: ProjectionWatermarkState | null = null;
      const shouldProbeWatermarkUpfront = Boolean(
        cacheSlotKey && (
          this.snapshotCache.hasCandidate(cacheSlotKey) ||
          hasFastWatermarkDelegate(tx) ||
          persistedEligible
        )
      );
      if (cacheSlotKey && shouldProbeWatermarkUpfront) {
        precomputedWatermarkState = await readProjectionWatermarkState(tx, {
          projectIds,
          cutoffAt,
          readAt,
          companyEntityId: input.scope.filters?.companyEntityId,
          includeDetailTables: Boolean(input.requireDetailPermission)
        });
        if (precomputedWatermarkState) {
          this.snapshotCache.recordWatermarkSource(precomputedWatermarkState.source);
          const hit = this.snapshotCache.match(cacheSlotKey, precomputedWatermarkState.digest, {
            requireFullContext: Boolean(readAdditional)
          });
          if (hit) {
            const companyTransferBalances = await readCompanyTransferBalances(
              tx,
              projectIds,
              cutoffAt,
              input.scope.filters?.companyEntityId
            );
            const cachedProjection = {
              ...(hit.projection as ProtocolReadModel<P>),
              asOf: {
                ...hit.projection.asOf,
                readAt: readAt.toISOString(),
                cutoffAt: cutoffAt.toISOString()
              },
              companyTransferBalances
            } as ProtocolReadModel<P>;
            const cachedContext: ProjectionReadContext = {
              ...hit.context,
              readAt,
              cutoffAt
            };
            const additional = readAdditional
              ? await readAdditional(tx, projectIds, cachedContext, cachedProjection)
              : undefined as T;
            return {
              kind: "resolved" as const,
              projection: cachedProjection,
              additional,
              expiredBoundaryProjectIds:
                !input.fixedReadAt && !input.fixedCutoffAt && !input.asOf?.trim()
                  ? precomputedWatermarkState.expiredBoundaryProjectIds
                  : undefined
            };
          }
          if (
            persistedEligible &&
            precomputedWatermarkState.source === "fast_watermark" &&
            precomputedWatermarkState.globalVersion !== null &&
            precomputedWatermarkState.projectMetadataDigest !== null
          ) {
            const projectId = projectIds[0]!;
            const projectWatermarkVersion =
              precomputedWatermarkState.projectVersions.get(projectId) ?? 0n;
            const persistedHit = await readPersistedProjectSnapshot<ProtocolReadModel<P>>(tx, {
              projectId,
              numericProtocolVersion: (input.numericProtocolVersion ?? 1) as 1 | 2,
              businessDate: chinaDateOnly(cutoffAt),
              projectWatermarkVersion,
              globalWatermarkVersion: precomputedWatermarkState.globalVersion,
              projectMetadataDigest: precomputedWatermarkState.projectMetadataDigest
            });
            if (
              persistedHit &&
              typeof persistedHit.projection.actualFunds?.historicalOpeningPaidCents === "string" &&
              typeof persistedHit.projection.actualFunds?.cumulativePaidCents === "string"
            ) {
              this.snapshotCache.recordPersistedHit();
              const companyTransferBalances = await readCompanyTransferBalances(
                tx,
                projectIds,
                cutoffAt,
                input.scope.filters?.companyEntityId
              );
              const hydratedProjection = {
                ...persistedHit.projection,
                asOf: {
                  ...persistedHit.projection.asOf,
                  readAt: readAt.toISOString(),
                  cutoffAt: cutoffAt.toISOString()
                },
                companyTransferBalances
              } as ProtocolReadModel<P>;
              const hydratedContext: ProjectionReadContext = {
                readAt,
                cutoffAt,
                numericProtocolVersion: input.numericProtocolVersion ?? 1,
                scope: { ...input.scope, projectIds },
                projectById: new Map(),
                expenseCashByImpactId: new Map(),
                suppressedSettlementFactIds: new Set(),
                uncertainSettlementFactIds: new Set(),
                affiliateAssignments: [],
                riskDetailsAllowed: false,
                moneyComplete: hydratedProjection.integrity.moneyComplete,
                sourceReferenceTotals: hydratedProjection.sourceReferenceTotals,
                projectionContextFingerprint: persistedHit.contextFingerprint,
                refundRows: new Map(),
                correctionRows: new Map(),
                syntheticFactDetails: []
              };
              this.snapshotCache.set(
                cacheSlotKey,
                precomputedWatermarkState.digest,
                hydratedProjection,
                hydratedContext,
                { contextHydrated: false }
              );
              return {
                kind: "resolved" as const,
                projection: hydratedProjection,
                additional: undefined as T
              };
            }
          }
        } else {
          this.snapshotCache.recordMiss();
        }
      } else if (cacheSlotKey) {
        this.snapshotCache.recordMiss();
      }
      const flightKey =
        cacheSlotKey && precomputedWatermarkState
          ? `${cacheSlotKey}:${precomputedWatermarkState.digest}`
          : null;
      let singleFlightLeader: SingleFlightLeaderHandle<{
        projection: OperatingProjectionReadModel | OperatingProjectionV2ReadModel;
        context: ProjectionReadContext;
      }> | null = null;
      if (flightKey) {
        const existingInflight = this.singleFlight.get(flightKey);
        if (existingInflight) {
          this.snapshotCache.recordSingleFlightCoalesced();
          return {
            kind: "joined" as const,
            joinPromise: existingInflight,
            projectIds,
            cutoffAt,
            readAt
          };
        }
        singleFlightLeader = this.singleFlight.begin(flightKey);
      }
      try {
      const projects = await collectInBatches(
        projectIds,
        PROJECT_QUERY_BATCH_SIZE,
        (ids) => tx.project.findMany({
          where: { id: { in: ids }, isActive: true },
          select: { id: true, code: true, name: true }
        })
      );
      const projectById = new Map(projects.map((project) => [project.id, project]));
      const attributionDelegate = (
        tx as unknown as {
          operatingCostAttributionConfirmation?: {
            findMany(args: {
              where: { projectId: { in: string[] }; status: string; expenseCashCostLinkId: null };
              select: {
                operatingFactId: true;
                companyEntityVersionId: true;
                companyNameSnapshot: true;
              };
            }): Promise<
              Array<{
                operatingFactId: string;
                companyEntityVersionId: string;
                companyNameSnapshot: string;
              }>
            >;
          };
        }
      ).operatingCostAttributionConfirmation;
      const attributionRows = attributionDelegate
        ? await attributionDelegate.findMany({
            where: { projectId: { in: projectIds }, status: "confirmed", expenseCashCostLinkId: null },
            select: {
              operatingFactId: true,
              companyEntityVersionId: true,
              companyNameSnapshot: true
            }
          })
        : [];
      const costAttributionByFactId = new Map(
        attributionRows.map((row) => [
          row.operatingFactId,
          {
            companyEntityVersionId: row.companyEntityVersionId,
            companyName: row.companyNameSnapshot
          }
        ])
      );
      const expenseClaimDelegate = (
        tx as unknown as {
          expenseClaim?: {
            findMany(args: {
              where: {
                projectId: { in: string[] };
                costBearingCompanySpecified: true;
                costBearingCompanyEntityId: null;
              };
              select: { id: true };
            }): Promise<Array<{ id: string }>>;
          };
        }
      ).expenseClaim;
      const projectBorneExpenseClaimIds = new Set(
        expenseClaimDelegate
          ? (
              await expenseClaimDelegate.findMany({
                where: {
                  projectId: { in: projectIds },
                  costBearingCompanySpecified: true,
                  costBearingCompanyEntityId: null
                },
                select: { id: true }
              })
            ).map((row) => row.id)
          : []
      );
      const expenseCashByImpactId = new Map<string, ExpenseCashProjectionRow[]>();
      const cashLinks = tx.expensePublicCashCostLink
        ? await tx.expensePublicCashCostLink.findMany({
            where: { operationalPayment: { projectId: { in: projectIds }, paidAt: { lte: cutoffAt },
              createdAt: { lte: readAt }, actualPayerCompanyId: null } },
            select: {
              ...expenseCashCostEvidenceSelect,
              costImpact: { select: { ...expenseCashCostEvidenceSelect.costImpact.select, fact: { select: {
                ...expenseCashCostEvidenceSelect.costImpact.select.fact.select,
                adjustments: { where: { status: "confirmed", occurredAt: { lte: cutoffAt }, confirmedAt: { lte: readAt } },
                  select: { id: true }, take: 1 }
              } } } },
              confirmations: {
                where: { status: "confirmed", reviewedAt: { lte: readAt } },
                select: { companyEntityVersionId: true, companyNameSnapshot: true, attributedAmountCents: true }
              }
            },
            take: MAX_HOLDER_ALIAS_COORDINATES + 1
          })
        : [];
      if (cashLinks.length > MAX_HOLDER_ALIAS_COORDINATES) throw new ProjectionResourceBudgetExceededError();
      for (const link of cashLinks) {
        const confirmation = link.confirmations[0];
        if (link.confirmations.length > 1 ||
            (confirmation && (!confirmation.attributedAmountCents || confirmation.attributedAmountCents > link.amountCents))) {
          throw new ConflictException("公共现金费用归属证据不完整，请核对原分摊");
        }
        const rows = expenseCashByImpactId.get(link.costImpact.id) ?? [];
        const cashAmountCents = expenseCashCostAvailable(link, cutoffAt);
        rows.push({
          cashAmountCents,
          attributionNeedsReview: Boolean(confirmation && (cashAmountCents < confirmation.attributedAmountCents! ||
            link.costImpact.fact.adjustments.length > 0)),
          confirmedAttribution: confirmation ? {
            companyEntityVersionId: confirmation.companyEntityVersionId, companyName: confirmation.companyNameSnapshot,
            amountCents: confirmation.attributedAmountCents!
          } : null
        });
        expenseCashByImpactId.set(link.costImpact.id, rows);
      }
      const companyEntityId = input.scope.filters?.companyEntityId;
      const companyEntityVersions = companyEntityId
        ? await tx.companyEntityVersion.findMany({
            where: { companyEntityId, createdAt: { lte: readAt } },
            select: {
              id: true,
              name: true,
              unifiedSocialCreditCode: true,
              isActive: true,
              action: true,
              createdAt: true
            },
            orderBy: { id: "asc" },
            take: MAX_HOLDER_ALIAS_COORDINATES + 1
          })
        : null;
      if ((companyEntityVersions?.length ?? 0) > MAX_HOLDER_ALIAS_COORDINATES) {
        throw new ProjectionResourceBudgetExceededError();
      }
      const companyEntityVersionIds = companyEntityVersions
        ? new Set(companyEntityVersions.map((version) => version.id))
        : null;
      const [affiliateAssignments, participatingCompanies] = await Promise.all([
        collectInBatchesWithBudget(
          projectIds,
          PROJECT_QUERY_BATCH_SIZE,
          MAX_HOLDER_ALIAS_COORDINATES,
          (ids, remaining) => tx.projectAffiliateAssignment.findMany({
            where: {
              projectId: { in: ids },
              assignmentKind: "external_affiliate",
              effectiveFrom: { lte: cutoffAt },
              createdAt: { lte: readAt },
              OR: [{ endedAt: null }, { endedAt: { gt: cutoffAt } }]
            },
            select: {
              id: true,
              projectId: true,
              businessPartyId: true,
              businessPartyVersionId: true,
              affiliateNameSnapshot: true,
              affiliateCreditCodeSnapshot: true,
              effectiveFrom: true,
              endedAt: true,
              createdAt: true
            },
            orderBy: { id: "asc" },
            take: remaining + 1
          })
        ),
        collectInBatchesWithBudget(
          projectIds,
          PROJECT_QUERY_BATCH_SIZE,
          MAX_HOLDER_ALIAS_COORDINATES,
          (ids, remaining) => tx.projectParticipatingCompany.findMany({
            where: {
              projectId: { in: ids },
              createdAt: { lte: readAt }
            },
            select: {
              id: true,
              projectId: true,
              companyEntityId: true,
              companyEntityVersionId: true,
              companyNameSnapshot: true,
              companyCreditCodeSnapshot: true,
              effectiveFrom: true,
              endedAt: true,
              createdAt: true
            },
            orderBy: { id: "asc" },
            take: remaining + 1
          })
        )
      ]);
      const filterAffiliateAssignments = input.scope.filters?.constructionEnterpriseId
        ? await collectInBatchesWithBudget(
            projectIds,
            PROJECT_QUERY_BATCH_SIZE,
            MAX_HOLDER_ALIAS_COORDINATES,
            (ids, remaining) => tx.projectAffiliateAssignment.findMany({
              where: {
                projectId: { in: ids },
                assignmentKind: "external_affiliate",
                effectiveFrom: { lte: cutoffAt },
                createdAt: { lte: readAt }
              },
              select: {
                id: true,
                projectId: true,
                businessPartyId: true,
                businessPartyVersionId: true,
                affiliateNameSnapshot: true,
                affiliateCreditCodeSnapshot: true,
                effectiveFrom: true,
                endedAt: true,
                createdAt: true
              },
              orderBy: { id: "asc" },
              take: remaining + 1
            })
          )
        : affiliateAssignments;
      const scope: ProjectionScopeInput = { ...input.scope, projectIds };
      const contextFingerprint = projectionContextFingerprint({
        numericProtocolVersion: input.numericProtocolVersion ?? 1,
        projects: projects
          .map((project) => ({ id: project.id, code: project.code, name: project.name }))
          .sort((left, right) => left.id.localeCompare(right.id)),
        companyEntityVersions: (companyEntityVersions ?? []).map((version) => ({
          ...version,
          createdAt: dateFingerprintCoordinate(version.createdAt)
        })),
        affiliateAssignments: canonicalAffiliateAssignments(affiliateAssignments),
        filterAffiliateAssignments: canonicalAffiliateAssignments(filterAffiliateAssignments),
        participatingCompanies: participatingCompanies.map((company) => ({
          ...company,
          effectiveFrom: dateFingerprintCoordinate(company.effectiveFrom),
          endedAt: dateFingerprintCoordinate(company.endedAt),
          createdAt: dateFingerprintCoordinate(company.createdAt)
        })).sort((left, right) => String(left.id).localeCompare(String(right.id)))
      });
      const holderAliases: ProjectionHolderAliasInput[] = [
        ...affiliateAssignments.flatMap((assignment) => [
          assignment.id,
          assignment.businessPartyId,
          assignment.businessPartyVersionId
        ].map((id) => ({
          projectId: assignment.projectId,
          kind: "construction_enterprise" as const,
          id,
          canonicalId: assignment.businessPartyVersionId
        }))),
        ...participatingCompanies.flatMap((company) => [
          {
            projectId: company.projectId,
            kind: "participating_company" as const,
            id: company.companyEntityId,
            canonicalId: company.companyEntityId
          },
          {
            projectId: company.projectId,
            kind: "participating_company" as const,
            id: company.companyEntityVersionId,
            canonicalId: company.companyEntityId
          }
        ])
      ];
      const constructionEnterpriseSubjectIds = input.scope.filters?.constructionEnterpriseId
        ? Array.from(new Set(filterAffiliateAssignments
            .filter((assignment) => [
              assignment.id,
              assignment.businessPartyId,
              assignment.businessPartyVersionId
            ].includes(input.scope.filters!.constructionEnterpriseId!))
            .flatMap((assignment) => [
              assignment.id,
              assignment.businessPartyId,
              assignment.businessPartyVersionId
            ])))
        : undefined;
      await preflightRestrictionResources(
        tx,
        projectIds,
        cutoffAt,
        readAt,
        input.scope.filters,
        constructionEnterpriseSubjectIds,
        companyEntityVersionIds ? Array.from(companyEntityVersionIds) : undefined
      );
      // Pairing may change when another row is found on a later fact page.
      // Read only settlement candidates before folding any impacts in this snapshot.
      const settlementDeduplication = await readSettlementDeduplication(tx, projectIds, cutoffAt, readAt);
      const refundSnapshot = await buildProjectionRefundSnapshot(tx, {
        projectIds, readAt, cutoffAt, filters: scope.filters,
        companySubjectIds: companyEntityVersionIds ? Array.from(companyEntityVersionIds) : undefined,
        constructionEnterpriseSubjectIds,
        memberships: participatingCompanies,
        maxFacts: MAX_RESTRICTION_INTEGRITY_FACTS,
        maxImpacts: MAX_RESTRICTION_INTEGRITY_IMPACTS,
        mapFact: (row, impacts) => projectionFactFromStored(row, projectById, impacts, costAttributionByFactId, projectBorneExpenseClaimIds)
      });
      const expenseClaimRefundSnapshot = await buildExpenseClaimRefundSnapshot(tx, {
        projectIds, readAt, cutoffAt, filters: scope.filters,
        memberships: participatingCompanies,
        maxFacts: MAX_RESTRICTION_INTEGRITY_FACTS,
        maxImpacts: MAX_RESTRICTION_INTEGRITY_IMPACTS,
        mapFact: (row, impacts) => projectionFactFromStored(row, projectById, impacts, costAttributionByFactId, projectBorneExpenseClaimIds)
      });
      const collectProjectIncludedExecutions = (scope.kind === "project" || scope.kind === "projects") &&
        !scope.filters?.companyEntityId && !scope.filters?.constructionEnterpriseId && scope.filters?.sourceType !== "payment_execution_correction";
      const collectRefunds = (scope.kind === "project" || scope.kind === "projects" || scope.kind === "company") &&
        !scope.filters?.constructionEnterpriseId && scope.filters?.sourceType !== "payment_execution_correction";
      const accumulator = new OperatingProjectionStreamAccumulator({
        numericProtocolVersion: input.numericProtocolVersion ?? 1,
        scope,
        cutoffAt: cutoffAt.toISOString(),
        collectSourceReferenceTotals: input.collectSourceReferenceTotals,
        settlementDeduplication,
        constructionEnterpriseSubjectIds,
        companyEntityVersionIds: companyEntityVersionIds
          ? Array.from(companyEntityVersionIds)
          : undefined,
        holderAliases,
        maxIntegrityFacts: MAX_RESTRICTION_INTEGRITY_FACTS,
        maxIntegrityImpacts: MAX_RESTRICTION_INTEGRITY_IMPACTS,
        maxHolderAliases: MAX_HOLDER_ALIAS_COORDINATES,
        maxHolderCoordinates: MAX_HOLDER_BALANCE_COORDINATES,
        maxSourceReferenceTotals: MAX_SOURCE_REFERENCE_TOTALS,
        collectPaymentExecutionOutflows: collectRefunds
      });
      const coveredOfflineBackfillKeys = new Set<string>();
      const coveredEmployeeLoanEntryKeys = new Set<string>();
      await readOperatingFactsInBatches(tx, projectIds, cutoffAt, readAt, {
        startFacts: (facts) => {
          for (const fact of facts) {
            if (fact.evidenceLevel === "C") continue;
            if (fact.sourceType === "offline_paid_backfill" && fact.sourceBusinessId) {
              coveredOfflineBackfillKeys.add(`${fact.projectId}\u0000${fact.sourceBusinessId}`);
            } else if (fact.sourceType === "employee_project_loan_entry") {
              if (fact.sourceBusinessId) {
                coveredEmployeeLoanEntryKeys.add(`${fact.projectId}\u0000${fact.sourceBusinessId}`);
              }
              const rawLinkedBackfillId = jsonRecord(fact.sourceSnapshot).sourceOfflineBackfillId;
              if (typeof rawLinkedBackfillId === "string" && rawLinkedBackfillId.trim()) {
                coveredOfflineBackfillKeys.add(
                  `${fact.projectId}\u0000${rawLinkedBackfillId.trim()}`
                );
              }
            }
          }
          const mapped = facts.map((fact) => versionedProjectionFactFromStored(
            input.allowExactCentsForClose ? projectCloseExactCentsRow(fact) : fact,
            projectById,
            input.numericProtocolVersion ?? 1,
            costAttributionByFactId,
            projectBorneExpenseClaimIds
          ));
          accumulator.startFacts(mapped);
        },
        addImpacts: (impacts) => accumulator.addImpacts(
          impacts.flatMap((impact) => {
            const projected = projectExpenseCashCostImpact(
              versionedProjectionImpactFromStored(
                input.allowExactCentsForClose ? projectCloseExactCentsRow(impact) : impact,
                input.numericProtocolVersion ?? 1,
                projectBorneExpenseClaimIds
              ),
              impact.sourceType, expenseCashByImpactId.get(impact.id), companyEntityId, companyEntityVersionIds
            );
            if (!projected) return [];
            const original = impact.sourceType === "payment_execution" ? refundSnapshot.originals.get(impact.sourceBusinessId) : undefined;
            const cashKind = ["company_project_funds_decrease", "construction_enterprise_funds_decrease", "public_cash_funds_decrease"].includes(projected.impactKind);
            if (original && cashKind) {
              const offsetCents = paymentExecutionOutboundLoanOffsetCents(original);
              const expectedCashCents = original.amountCents - offsetCents;
              if (projected.numericProtocolVersion === 2 || projected.amountCents !== expectedCashCents || projected.direction !== "decrease") {
                throw new ConflictException("原付款资金影响无法核对，请核对原付款记录");
              }
              const corrected = refundSnapshot.corrected.get(impact.sourceBusinessId);
              if (!corrected) return [];
              const correctedCashCents = corrected.amountCents - offsetCents;
              if (correctedCashCents < 0n) {
                throw new ConflictException("更正后付款金额低于对外出借抵扣额，请核对原付款记录");
              }
              return correctedCashCents > 0n ? [{ ...projected, amountCents: correctedCashCents, factId: impact.factId }] : [];
            }
            if (original && projected.numericProtocolVersion !== 2 && projected.impactKind === "inter_subject_balance_increase" && projected.direction === "increase") {
              const offsetCents = paymentExecutionOutboundLoanOffsetCents(original);
              const expectedCashCents = original.amountCents - offsetCents;
              if (projected.amountCents === expectedCashCents) {
                const corrected = refundSnapshot.corrected.get(impact.sourceBusinessId);
                if (!corrected) return [];
                const correctedCashCents = corrected.amountCents - offsetCents;
                if (correctedCashCents < 0n) {
                  throw new ConflictException("更正后付款金额低于对外出借抵扣额，请核对原付款记录");
                }
                return correctedCashCents > 0n ? [{ ...projected, amountCents: correctedCashCents, factId: impact.factId }] : [];
              }
            }
            if (original && projected.numericProtocolVersion !== 2 && projected.impactKind === "payable_decrease" && projected.direction === "decrease") {
              const corrected = refundSnapshot.corrected.get(impact.sourceBusinessId);
              if (!corrected) return [];
              if (corrected.amountCents === original.amountCents) {
                return [{ ...projected, factId: impact.factId }];
              }
              const payableImpacts = original.impacts.filter(
                (item) => item.impactKind === "payable_decrease" && item.direction === "decrease"
              );
              if (payableImpacts.length === 1 && projected.amountCents === original.amountCents) {
                return [{ ...projected, amountCents: corrected.amountCents, factId: impact.factId }];
              }
              if (payableImpacts.length > 0 && projected.id === payableImpacts[0].id) {
                const delta = corrected.amountCents - original.amountCents;
                return [
                  { ...projected, factId: impact.factId },
                  {
                    ...projected,
                    id: `${projected.id}:correction-delta`,
                    impactKind: delta > 0n ? "payable_decrease" : "payable_increase",
                    direction: delta > 0n ? "decrease" : "increase",
                    amountCents: delta > 0n ? delta : -delta,
                    factId: impact.factId
                  }
                ];
              }
              return [{ ...projected, factId: impact.factId }];
            }
            return [{ ...projected, factId: impact.factId }];
          })
        ),
        finishFacts: () => accumulator.finishFacts()
      });
      for (const [executionId, original] of refundSnapshot.originals) {
        const corrected = refundSnapshot.corrected.get(executionId);
        if (!corrected || Date.parse(original.occurredAt) <= projectionPaymentDateCutoff(cutoffAt).getTime()) continue;
        const offsetCents = paymentExecutionOutboundLoanOffsetCents(original);
        const expectedCashCents = original.amountCents - offsetCents;
        const cashImpacts = original.impacts.filter((impact) => ["company_project_funds_decrease", "construction_enterprise_funds_decrease", "public_cash_funds_decrease"].includes(impact.impactKind));
        if (
          cashImpacts.length > 1 ||
          (expectedCashCents === 0n && cashImpacts.length > 0) ||
          (cashImpacts.length === 1 && (cashImpacts[0].amountCents !== expectedCashCents || cashImpacts[0].direction !== "decrease"))
        ) {
          throw new ConflictException("原付款资金影响无法核对，请核对原付款记录");
        }
        const correctedCashCents = corrected.amountCents - offsetCents;
        if (correctedCashCents < 0n) {
          throw new ConflictException("更正后付款金额低于对外出借抵扣额，请核对原付款记录");
        }
        const payableImpacts = original.impacts.filter((impact) => impact.impactKind === "payable_decrease" && impact.direction === "decrease");
        const interSubjectImpacts = original.impacts.filter((impact) => impact.impactKind === "inter_subject_balance_increase" && impact.direction === "increase" && impact.amountCents === expectedCashCents);
        const movedImpacts = [
          ...(correctedCashCents > 0n ? cashImpacts.map((impact) => ({ ...impact, amountCents: correctedCashCents, factId: original.id })) : []),
          ...(correctedCashCents > 0n ? interSubjectImpacts.map((impact) => ({ ...impact, amountCents: correctedCashCents, factId: original.id })) : []),
          ...(payableImpacts.length === 1 && payableImpacts[0].amountCents === original.amountCents
            ? [{ ...payableImpacts[0], amountCents: corrected.amountCents, factId: original.id }]
            : payableImpacts.flatMap((impact, index) => {
                if (index !== 0 || corrected.amountCents === original.amountCents) {
                  return [{ ...impact, factId: original.id }];
                }
                const delta = corrected.amountCents - original.amountCents;
                return [
                  { ...impact, factId: original.id },
                  {
                    ...impact,
                    id: `${impact.id}:correction-delta`,
                    impactKind: delta > 0n ? "payable_decrease" as const : "payable_increase" as const,
                    direction: delta > 0n ? "decrease" as const : "increase" as const,
                    amountCents: delta > 0n ? delta : -delta,
                    factId: original.id
                  }
                ];
              }))
        ];
        if (!movedImpacts.length) continue;
        const moved = { ...original, occurredAt: corrected.paidAt.toISOString(), impacts: [] };
        accumulator.startFacts([moved]);
        accumulator.addImpacts(movedImpacts);
        accumulator.finishFacts();
      }
      const allRefunds = [...refundSnapshot.refunds, ...expenseClaimRefundSnapshot.refunds];
      const allRefundOriginals = new Map<string, ProjectionFactInput>([
        ...refundSnapshot.originals,
        ...expenseClaimRefundSnapshot.originals
      ]);
      for (const refund of allRefunds) {
        const original = refund.paymentExecutionId && allRefundOriginals.get(refund.paymentExecutionId);
        if (!original) throw new ConflictException("退款缺少原付款事实，请核对原付款记录");
        const cashFact = companyRefundCashFact(refund, original);
        if (!cashFact) continue;
        accumulator.startFacts([{ ...cashFact, impacts: [] }]);
        accumulator.addImpacts(cashFact.impacts.map((impact) => ({ ...impact, factId: cashFact.id })));
        accumulator.finishFacts();
      }
      const activeCashReturns = await loadActiveProjectCashReturns(tx, projectIds, cutoffAt, readAt);
      const syntheticFactDetails: SyntheticFactImpactDetailEntry[] = [];
      const companyVersionIdArray = companyEntityVersionIds
        ? Array.from(companyEntityVersionIds)
        : undefined;
      for (const cashReturn of activeCashReturns) {
        if (!cashReturn.projectId) continue;
        const project = projectById.get(cashReturn.projectId);
        if (!project) continue;
        for (const fact of projectCashReturnProjectionFacts(cashReturn, project)) {
          accumulator.startFacts([{ ...fact, impacts: [] }]);
          accumulator.addImpacts(fact.impacts.map((impact) => ({ ...impact, factId: fact.id })));
          accumulator.finishFacts();
          if (input.requireDetailPermission) {
            for (const impact of fact.impacts) {
              if (
                projectionFactMatchesFilters(
                  fact,
                  impact,
                  scope.filters,
                  constructionEnterpriseSubjectIds,
                  companyVersionIdArray
                )
              ) {
                syntheticFactDetails.push({
                  source: "cash_return",
                  id: impact.id,
                  occurredAt: fact.occurredAt,
                  fact,
                  impact,
                  subjectLabels: fact.costBearingCompanySubject?.name
                    ? [fact.costBearingCompanySubject.name]
                    : []
                });
              }
            }
          }
        }
      }
      const activeLegacyDebtOffsets = await loadActiveContractLegacyDebtOffsets(tx, projectIds, cutoffAt, readAt);
      for (const offset of activeLegacyDebtOffsets) {
        const project = projectById.get(offset.projectId);
        if (!project) continue;
        for (const fact of contractLegacyDebtOffsetProjectionFacts(offset, project)) {
          accumulator.startFacts([{ ...fact, impacts: [] }]);
          accumulator.addImpacts(fact.impacts.map((impact) => ({ ...impact, factId: fact.id })));
          accumulator.finishFacts();
          if (input.requireDetailPermission) {
            for (const impact of fact.impacts) {
              if (
                projectionFactMatchesFilters(
                  fact,
                  impact,
                  scope.filters,
                  constructionEnterpriseSubjectIds,
                  companyVersionIdArray
                )
              ) {
                syntheticFactDetails.push({
                  source: "legacy_debt_offset",
                  id: impact.id,
                  occurredAt: fact.occurredAt,
                  fact,
                  impact,
                  subjectLabels: [
                    ...(fact.costBearingCompanySubject?.name
                      ? [fact.costBearingCompanySubject.name]
                      : []),
                    `老项目：${offset.legacyProjectName}`,
                    offset.supplierName
                  ]
                });
              }
            }
          }
        }
      }
      const activeNonOperatingIncomes = await loadActiveNonOperatingIncomes(tx, projectIds, cutoffAt, readAt);
      for (const income of activeNonOperatingIncomes) {
        const project = projectById.get(income.projectId);
        if (!project) continue;
        for (const fact of nonOperatingIncomeProjectionFacts(income, project, participatingCompanies)) {
          accumulator.startFacts([{ ...fact, impacts: [] }]);
          accumulator.addImpacts(fact.impacts.map((impact) => ({ ...impact, factId: fact.id })));
          accumulator.finishFacts();
          if (input.requireDetailPermission) {
            for (const impact of fact.impacts) {
              if (
                projectionFactMatchesFilters(
                  fact,
                  impact,
                  scope.filters,
                  constructionEnterpriseSubjectIds,
                  companyVersionIdArray
                )
              ) {
                syntheticFactDetails.push({
                  source: "non_operating_income",
                  id: impact.id,
                  occurredAt: fact.occurredAt,
                  fact,
                  impact,
                  subjectLabels: [
                    income.accountKind === "company"
                      ? income.accountNameSnapshot
                      : "公共现金"
                  ]
                });
              }
            }
          }
        }
      }
      const activeOfflineBackfills = await loadActiveOfflinePaidBackfills(tx, projectIds, cutoffAt, readAt);
      for (const backfill of activeOfflineBackfills) {
        if (
          coveredOfflineBackfillKeys.has(`${backfill.projectId}\u0000${backfill.id}`) ||
          (backfill.loanEntryId &&
            coveredEmployeeLoanEntryKeys.has(`${backfill.projectId}\u0000${backfill.loanEntryId}`))
        ) {
          continue;
        }
        const project = projectById.get(backfill.projectId);
        if (!project) continue;
        for (const fact of offlinePaidBackfillProjectionFacts(backfill, project, participatingCompanies)) {
          accumulator.startFacts([{ ...fact, impacts: [] }]);
          accumulator.addImpacts(fact.impacts.map((impact) => ({ ...impact, factId: fact.id })));
          accumulator.finishFacts();
          if (input.requireDetailPermission) {
            for (const impact of fact.impacts) {
              if (
                projectionFactMatchesFilters(
                  fact,
                  impact,
                  scope.filters,
                  constructionEnterpriseSubjectIds,
                  companyVersionIdArray
                )
              ) {
                syntheticFactDetails.push({
                  source: "offline_paid_backfill",
                  id: impact.id,
                  occurredAt: fact.occurredAt,
                  fact,
                  impact,
                  subjectLabels: [
                    backfill.accountKind === "public_cash"
                      ? "公共现金"
                      : fact.costBearingCompanySubject?.name || backfill.accountNameSnapshot
                  ]
                });
              }
            }
          }
        }
      }
      const streamed = accumulator.result();
      const includedExecutions = collectProjectIncludedExecutions && scope.filters?.sourceType !== "payment_execution_refund"
        ? [...refundSnapshot.originals].filter(([, fact]) =>
            jsonRecord(jsonRecord(fact.sourceSnapshot).registeredFunding).openingTreatment === "included")
        : [];
      if (includedExecutions.length) {
        const mappings = await tx.historicalFinancialTakeoverRowMapping.findMany({
          where: { projectId: { in: projectIds }, kind: "payment_execution", evidenceLevel: "A", mappingDecision: "LINK",
            targetKind: "payment_execution", targetRef: { in: includedExecutions.map(([id]) => id) }, createdAt: { lte: readAt } },
          select: { targetRef: true, projectId: true, amountCents: true, targetFingerprint: true, targetSnapshot: true,
            legacyProjectProxyPaymentId: true, legacyProjectAffiliatePaymentFactId: true,
            batch: { select: { projectId: true, manifestFingerprint: true, activation: { select: { activatedAt: true, manifestFingerprint: true } }, compensation: { select: { compensatedAt: true } } } } },
          take: MAX_RESTRICTION_INTEGRITY_FACTS + 1
        });
        if (mappings.length > MAX_RESTRICTION_INTEGRITY_FACTS) throw new ProjectionResourceBudgetExceededError();
        const activeMappings = mappings.filter((mapping) => mapping.batch?.activation && mapping.batch.activation.activatedAt <= readAt &&
          (!mapping.batch.compensation || mapping.batch.compensation.compensatedAt > readAt));
        const legacyReferences = activeMappings.flatMap((mapping) => [
          ...(mapping.legacyProjectProxyPaymentId ? [{ projectId: mapping.projectId, sourceType: "project_proxy_payment", sourceBusinessId: mapping.legacyProjectProxyPaymentId }] : []),
          ...(mapping.legacyProjectAffiliatePaymentFactId ? [{ projectId: mapping.projectId, sourceType: "project_affiliate_payment_fact", sourceBusinessId: mapping.legacyProjectAffiliatePaymentFactId }] : [])
        ]);
        for (let i = 0; i < legacyReferences.length; i += DATABASE_IN_BATCH_SIZE) {
          const duplicates = await tx.operatingFact.findMany({ where: { OR: legacyReferences.slice(i, i + DATABASE_IN_BATCH_SIZE), status: "confirmed", occurredAt: { lte: cutoffAt },
            confirmedAt: { lte: readAt }, createdAt: { lte: readAt }, impacts: { some: { impactKind: { in: ["company_project_funds_decrease", "construction_enterprise_funds_decrease", "public_cash_funds_decrease"] }, createdAt: { lte: readAt } } } },
            select: { id: true }, take: 1 });
          if (duplicates.length) throw new ConflictException("付款与历史接管存在重复计入的同源支付，请先核对历史记录");
        }
        const linkedIds = [...new Set(activeMappings.flatMap((mapping) => mapping.targetRef ? [mapping.targetRef] : []))];
        const linkedExecutions = linkedIds.length ? await tx.paymentExecution.findMany({ where: { id: { in: linkedIds }, createdAt: { lte: readAt } },
          select: { id: true, paymentRequestId: true, idempotencyKey: true, voucherFileId: true, amountCents: true, paidAt: true,
            companyEntityIdSnapshot: true, registeredVoucher: { select: { fileId: true, createdAt: true } } } }) : [];
        const linkedById = new Map(linkedExecutions.map((execution) => [execution.id, execution]));
        for (const mapping of activeMappings) {
          const activation = mapping.batch?.activation;
          if (!activation) continue;
          const original = mapping.targetRef && refundSnapshot.originals.get(mapping.targetRef);
          const linked = mapping.targetRef ? linkedById.get(mapping.targetRef) : undefined;
          const voucher = linked?.voucherFileId ?? (linked?.registeredVoucher && linked.registeredVoucher.createdAt <= activation.activatedAt ? linked.registeredVoucher.fileId : null);
          const target = linked && voucher ? { id: linked.id, idempotencyKey: linked.idempotencyKey, voucherFileId: voucher,
            amountCents: linked.amountCents, paidAt: linked.paidAt, payerCompanyEntityId: linked.companyEntityIdSnapshot } : null;
          if (!original || mapping.batch.projectId !== original.projectId || mapping.projectId !== original.projectId ||
              activation.manifestFingerprint !== mapping.batch.manifestFingerprint || !mapping.targetFingerprint ||
              !linked || !target || fingerprint(mapping.targetSnapshot) !== mapping.targetFingerprint || fingerprint(target) !== mapping.targetFingerprint ||
              linked.paymentRequestId !== jsonRecord(original.sourceSnapshot).paymentRequestId ||
              linked.amountCents !== original.amountCents || mapping.amountCents !== original.amountCents ||
              linked.paidAt.getTime() !== Date.parse(original.occurredAt)) {
            throw new ConflictException("付款与历史接管存在同源关联但来源不一致，请先核对历史事实");
          }
          // LINK is an identity reference to the already-read payment execution;
          // the historical financial activation does not append a second fact.
        }
      }
      // Reducer already counts included payment executions that carry payable_decrease into
      // historicalOpeningExternalPaidCents; only add basis adjustment for unallocated rows without payable_decrease.
      const includedPaymentBasis = includedExecutions.reduce(
        (sum, [id, original]) =>
          original.impacts.some(
            (impact) => impact.impactKind === "payable_decrease" && impact.direction === "decrease"
          )
            ? sum
            : sum + (refundSnapshot.corrected.get(id)?.amountCents ?? 0n),
        0n
      );
      const correctionOnlyAdjustment = scope.filters?.sourceType === "payment_execution_correction" &&
        !scope.filters.companyEntityId && !scope.filters.constructionEnterpriseId
        ? refundSnapshot.corrections.reduce((sum, correction) => {
            const original = refundSnapshot.originals.get(correction.paymentExecutionId);
            const offsetCents = original ? paymentExecutionOutboundLoanOffsetCents(original) : 0n;
            const correctedCash = chinaDateOnly(correction.correctedPaidAt) <= chinaDateOnly(cutoffAt)
              ? (correction.correctedAmountCents > offsetCents ? correction.correctedAmountCents - offsetCents : 0n)
              : 0n;
            const originalCash = chinaDateOnly(correction.originalPaidAt) <= chinaDateOnly(cutoffAt)
              ? (correction.originalAmountCents > offsetCents ? correction.originalAmountCents - offsetCents : 0n)
              : 0n;
            return sum + correctedCash - originalCash;
          }, 0n)
        : 0n;
      // Project-wide and company-scoped external payments are net of refunds
      // attributed to the selected scope (company view only nets refunds received by that company).
      const paymentRefunds = collectRefunds
        ? scope.filters?.companyEntityId
          ? allRefunds.filter(
              (refund) =>
                refund.owner.kind === "company" &&
                refund.owner.companyEntityId === scope.filters?.companyEntityId
            )
          : allRefunds
        : [];
      const refundPayableRestorations =
        scope.filters?.sourceType !== "payment_execution_refund" &&
        scope.filters?.sourceType !== "payment_execution_correction" &&
        !scope.filters?.constructionEnterpriseId &&
        (collectRefunds || Boolean(scope.filters?.companyEntityId))
          ? allRefunds.flatMap((refund) => {
              const original = refund.paymentExecutionId && allRefundOriginals.get(refund.paymentExecutionId);
              if (
                !original ||
                !original.impacts.some(
                  (item) =>
                    item.impactKind === "payable_decrease" &&
                    item.direction === "decrease" &&
                    (!scope.filters?.companyEntityId ||
                      projectionFactMatchesFilters(
                        original,
                        item,
                        scope.filters,
                        constructionEnterpriseSubjectIds,
                        companyVersionIdArray
                      ))
                )
              ) {
                return [];
              }
              return [
                {
                  contractKey:
                    original.sourceType === "payment_execution"
                      ? contractKeyFromSnapshot(original.sourceSnapshot)
                      : null,
                  relationship: operatingContractRelationship(
                    original.sourceType,
                    original.sourceSnapshot
                  ),
                  amountCents: refund.amountCents
                }
              ];
            })
          : [];
      const reserveEntryIds = new Set(
        streamed.integrityFacts
          .filter((fact) => fact.sourceType === "project_necessary_expense_reserve_entry")
          .map((fact) => fact.sourceBusinessId)
      );
      const disputeEntryIds = new Set(
        streamed.integrityFacts
          .filter((fact) => fact.sourceType === "project_fund_dispute_entry")
          .map((fact) => fact.sourceBusinessId)
      );
      const [reserveSources, disputeSources] = await Promise.all([
        collectInBatches([...reserveEntryIds], DATABASE_IN_BATCH_SIZE, (ids) =>
          tx.projectNecessaryExpenseReserveEntry.findMany({
                  where: { id: { in: ids } },
                  select: {
                    id: true,
                    draftRevision: true,
                    entryKind: true,
                    adjustsEntryId: true,
                    amountCents: true,
                    evidenceLevel: true,
                    status: true,
                    fingerprint: true,
                    confirmedAt: true,
                    reserve: {
                      select: {
                        id: true,
                        projectId: true,
                        businessCode: true,
                        economicIdentityKey: true,
                        sourceIdentityKey: true,
                        fundHolderKind: true,
                        fundHolderId: true
                      }
                    }
                  }
                })
        ),
        collectInBatches([...disputeEntryIds], DATABASE_IN_BATCH_SIZE, (ids) =>
          tx.projectFundDisputeEntry.findMany({
                  where: { id: { in: ids } },
                  select: {
                    id: true,
                    draftRevision: true,
                    entryKind: true,
                    adjustsEntryId: true,
                    amountCents: true,
                    evidenceLevel: true,
                    status: true,
                    fingerprint: true,
                    confirmedAt: true,
                    dispute: {
                      select: {
                        id: true,
                        projectId: true,
                        businessCode: true,
                        economicIdentityKey: true,
                        sourceIdentityKey: true,
                        fundHolderKind: true,
                        fundHolderId: true
                      }
                    }
                  }
                })
        )
      ]);
      const reserveReplacements = await collectInBatchesWithBudget(
        [...reserveEntryIds],
        DATABASE_IN_BATCH_SIZE,
        MAX_RESTRICTION_INTEGRITY_IMPACTS,
        (ids, remaining) => tx.projectNecessaryExpenseReserveReplacement.findMany({
          where: { reserveEntryId: { in: ids } },
          select: {
            reserveEntryId: true,
            operatingImpactEntryId: true,
            amountCents: true
          },
          orderBy: { id: "asc" },
          take: remaining + 1
        })
      );
      const disputeReplacements = await collectInBatchesWithBudget(
        [...disputeEntryIds],
        DATABASE_IN_BATCH_SIZE,
        MAX_RESTRICTION_INTEGRITY_IMPACTS - reserveReplacements.length,
        (ids, remaining) => tx.projectFundDisputeReplacement.findMany({
          where: { disputeEntryId: { in: ids } },
          select: {
            disputeEntryId: true,
            operatingImpactEntryId: true,
            amountCents: true
          },
          orderBy: { id: "asc" },
          take: remaining + 1
        })
      );
      const reserveReplacementsByEntryId = groupReplacementRows(
        reserveReplacements,
        "reserveEntryId"
      );
      const disputeReplacementsByEntryId = groupReplacementRows(
        disputeReplacements,
        "disputeEntryId"
      );
      const riskByProject = (await this.readRiskByProjectInBatches(
        tx,
        projectIds,
        cutoffAt,
        readAt,
        input.scope.filters,
        filterAffiliateAssignments
      )).map((risk) => ({
        ...risk,
        projectCode: projectById.get(risk.projectId)?.code ?? "未知项目",
        projectName: projectById.get(risk.projectId)?.name ?? "未知项目"
      }));
      const restrictionSources: ProjectionRestrictionSourceInput[] = [
        ...reserveSources.map((entry) => ({
          sourceType: "project_necessary_expense_reserve_entry" as const,
          entryId: entry.id,
          projectId: entry.reserve.projectId,
          status: entry.status,
          sourceVersion: entry.draftRevision,
          entryKind: entry.entryKind,
          adjustsEntryId: entry.adjustsEntryId,
          amountCents: entry.amountCents,
          evidenceLevel: entry.evidenceLevel,
          fingerprint: entry.fingerprint,
          confirmedAt: entry.confirmedAt?.toISOString() ?? null,
          rootId: entry.reserve.id,
          businessCode: entry.reserve.businessCode,
          economicIdentityKey: entry.reserve.economicIdentityKey,
          sourceIdentityKey: entry.reserve.sourceIdentityKey,
          fundHolderKind: entry.reserve.fundHolderKind,
          fundHolderId: entry.reserve.fundHolderId,
          replacements: reserveReplacementsByEntryId.get(entry.id) ?? []
        })),
        ...disputeSources.map((entry) => ({
          sourceType: "project_fund_dispute_entry" as const,
          entryId: entry.id,
          projectId: entry.dispute.projectId,
          status: entry.status,
          sourceVersion: entry.draftRevision,
          entryKind: entry.entryKind,
          adjustsEntryId: entry.adjustsEntryId,
          amountCents: entry.amountCents,
          evidenceLevel: entry.evidenceLevel,
          fingerprint: entry.fingerprint,
          confirmedAt: entry.confirmedAt?.toISOString() ?? null,
          rootId: entry.dispute.id,
          businessCode: entry.dispute.businessCode,
          economicIdentityKey: entry.dispute.economicIdentityKey,
          sourceIdentityKey: entry.dispute.sourceIdentityKey,
          fundHolderKind: entry.dispute.fundHolderKind,
          fundHolderId: entry.dispute.fundHolderId,
          replacements: disputeReplacementsByEntryId.get(entry.id) ?? []
        }))
      ];
      const replacementImpactIds = Array.from(new Set(
        restrictionSources.flatMap((source) =>
          source.replacements.map((replacement) => replacement.operatingImpactEntryId)
        )
      ));
      if (replacementImpactIds.length > MAX_RESTRICTION_INTEGRITY_IMPACTS) {
        throw new ProjectionResourceBudgetExceededError();
      }
      const replacementImpacts = await collectInBatches(
        replacementImpactIds,
        DATABASE_IN_BATCH_SIZE,
        (ids) => tx.operatingImpactEntry.findMany({ where: { id: { in: ids } } })
      );
      const replacementFacts = await collectInBatches(
        Array.from(new Set(replacementImpacts.map((impact) => impact.factId))),
        DATABASE_IN_BATCH_SIZE,
        (ids) => tx.operatingFact.findMany({ where: { id: { in: ids } } })
      );
      const replacementImpactsByFactId = new Map<string, StoredOperatingImpact[]>();
      for (const impact of replacementImpacts) {
        const values = replacementImpactsByFactId.get(impact.factId) ?? [];
        values.push(impact);
        replacementImpactsByFactId.set(impact.factId, values);
      }
      const refundSummary = summarizeProjectionRefunds(allRefunds, scope.filters);
      const reduction = {
        scope,
        readAt: readAt.toISOString(),
        cutoffAt: cutoffAt.toISOString(),
        constructionEnterpriseSubjectIds,
        companyEntityVersionIds: companyEntityVersionIds
          ? Array.from(companyEntityVersionIds)
          : undefined,
        facts: [],
        aggregateSeed: streamed.aggregateSeed,
        paymentRefunds,
        refundOriginalExecutions: collectRefunds
          ? [
              ...[...refundSnapshot.originals].map(([id, fact]): [string, { projectId: string; amountCents: bigint }] => {
                const effectiveCents = refundSnapshot.effective.get(id)?.amountCents ?? fact.amountCents;
                const offsetCents = paymentExecutionOutboundLoanOffsetCents(fact);
                const maxRefundableCents = effectiveCents > offsetCents ? effectiveCents - offsetCents : 0n;
                return [id, { projectId: fact.projectId, amountCents: offsetCents > 0n ? maxRefundableCents : effectiveCents }];
              }),
              ...[...expenseClaimRefundSnapshot.originals].map(([id, fact]): [string, { projectId: string; amountCents: bigint }] => [id, { projectId: fact.projectId, amountCents: fact.amountCents }])
            ]
          : undefined,
        refundPayableRestorations,
        publicCashRefundInflowCents:
          refundSummary.publicCashInflowCents +
          summarizeProjectCashReturnPublicCashInflow(activeCashReturns, scope.filters) +
          summarizeNonOperatingIncomeBypassInflow(activeNonOperatingIncomes, participatingCompanies, scope.filters),
        cashReturnExternalPaidOffsetCents: summarizeProjectCashReturnExternalPaidOffset(activeCashReturns, scope.filters),
        projectExternalPaymentBasisAdjustmentCents: includedPaymentBasis + correctionOnlyAdjustment,
        integrityFacts: [
          ...streamed.integrityFacts,
          ...replacementFacts.map((fact) => projectionReplacementTargetFromStored(
            fact,
            replacementImpactsByFactId.get(fact.id) ?? []
          ))
        ],
        restrictionCashContext: streamed.restrictionCashContext,
        riskByProject,
        holderAliases,
        restrictionSources
      };
      const projection = (input.numericProtocolVersion === 2 ? reduceOperatingProjection({ ...reduction, numericProtocolVersion: 2 }) : reduceOperatingProjection(reduction)) as ProtocolReadModel<P>;
      projection.companyTransferBalances=await readCompanyTransferBalances(tx,projectIds,cutoffAt,scope.filters?.companyEntityId);
      const riskDetailsAllowed = projection.restrictions.relationshipCompleteness !==
          "integrity_conflict" &&
        projection.restrictions.relationshipCompleteness !== "legacy_unmodeled" &&
        projection.restrictions.openPendingReconciliationGrossCents !== null &&
        projection.restrictions.openCoveredReconciliationCents !== null &&
        projection.restrictions.openUncoveredReconciliationCents !== null &&
        projection.restrictions.continuedWithheldRetainedCents !== null;
      const unassignedCompanyIds = input.requireDetailPermission ? [...new Set(allRefunds.flatMap((refund) => {
        if (refund.owner.kind !== "company" || refund.owner.participates) return [];
        return [refund.owner.companyEntityId];
      }))] : [];
      const unassignedCompanyVersions = unassignedCompanyIds.length ? await tx.companyEntityVersion.findMany({
        where: { companyEntityId: { in: unassignedCompanyIds }, createdAt: { lte: readAt } },
        select: { companyEntityId: true, versionNo: true, name: true, createdAt: true },
        orderBy: [{ companyEntityId: "asc" }, { versionNo: "desc" }], take: MAX_HOLDER_ALIAS_COORDINATES + 1
      }) : [];
      if (unassignedCompanyVersions.length > MAX_HOLDER_ALIAS_COORDINATES) throw new ProjectionResourceBudgetExceededError();
      const refundRows = new Map<string, { refund: OwnedProjectionRefund; original: ProjectionFactInput; subjectLabel: string }>();
      if (input.requireDetailPermission) for (const refund of allRefunds) {
        if (scope.filters?.sourceType === "payment_execution_correction") continue;
        if (!refund.projectId || !hasSensitiveLedgerReadRole("payment_request", detailRolesByProject?.get(refund.projectId) ?? [])) {
          throw new ForbiddenException("当前岗位无权读取付款退款明细");
        }
        if (scope.filters?.constructionEnterpriseId) continue;
        if (scope.filters?.companyEntityId && (refund.owner.kind !== "company" || refund.owner.companyEntityId !== scope.filters.companyEntityId)) continue;
        const original = refund.paymentExecutionId && allRefundOriginals.get(refund.paymentExecutionId);
        if (!original) throw new ConflictException("退款缺少原付款事实，请核对原付款记录");
        const receivingCompanyId = refund.owner.kind === "company" ? refund.owner.companyEntityId : null;
        const membership = receivingCompanyId ? participatingCompanies.find((row) =>
          row.projectId === refund.projectId && row.companyEntityId === receivingCompanyId &&
          row.effectiveFrom <= refund.receivedAt && (!row.endedAt || row.endedAt > refund.receivedAt)) : undefined;
        const version = receivingCompanyId && !membership ? unassignedCompanyVersions.find((row) =>
          row.companyEntityId === receivingCompanyId && row.createdAt <= refund.createdAt) : undefined;
        const subjectLabel = refund.owner.kind === "public_cash" ? "公共现金" : membership?.companyNameSnapshot ?? version?.name;
        if (!subjectLabel) throw new ConflictException("退款收款公司名称待核对");
        refundRows.set(refund.id, { refund, original, subjectLabel });
      }
      const correctionRows = new Map<string, { correction: ProjectionCorrectionFact; original: ProjectionFactInput; subjectLabel: string; cashKind: "company" | "enterprise" | "public_cash" | "opening_basis"; leg: "original" | "corrected" }>();
      const openingAccountIds = input.requireDetailPermission && scope.filters?.sourceType !== "payment_execution_refund"
        ? [...new Set(refundSnapshot.corrections.flatMap((correction) => {
            const original = refundSnapshot.originals.get(correction.paymentExecutionId);
            const funding = jsonRecord(jsonRecord(original?.sourceSnapshot).registeredFunding);
            return funding.openingTreatment === "included" && typeof funding.accountId === "string" ? [funding.accountId] : [];
          }))] : [];
      const openingAccounts = openingAccountIds.length ? await tx.registeredFundAccount.findMany({ where: { id: { in: openingAccountIds } },
        select: { id: true, kind: true, companyEntityId: true, createdAt: true } }) : [];
      const openingAccountById = new Map(openingAccounts.map((account) => [account.id, account]));
      if (input.requireDetailPermission && scope.filters?.sourceType !== "payment_execution_refund") for (const correction of refundSnapshot.corrections) {
        const original = refundSnapshot.originals.get(correction.paymentExecutionId);
        if (!original || !hasSensitiveLedgerReadRole("payment_request", detailRolesByProject?.get(original.projectId) ?? [])) {
          throw new ForbiddenException("当前岗位无权读取付款更正明细");
        }
        const offsetCents = paymentExecutionOutboundLoanOffsetCents(original);
        const expectedCashCents = original.amountCents - offsetCents;
        const cashImpacts = original.impacts.filter((impact) => ["company_project_funds_decrease", "construction_enterprise_funds_decrease", "public_cash_funds_decrease"].includes(impact.impactKind));
        if (!cashImpacts.length && jsonRecord(jsonRecord(original.sourceSnapshot).registeredFunding).openingTreatment === "included") {
          const source = jsonRecord(original.sourceSnapshot);
          const registered = jsonRecord(source.registeredFunding);
          const payer = original.actualPayerSubject;
          if (!payer || !["participating_company", "public_cash"].includes(payer.kind)) throw new ConflictException("期初付款的实际付款主体待核对");
          const company = payer.kind === "participating_company" ? participatingCompanies.find((row) => row.projectId === original.projectId &&
            (row.companyEntityId === payer.id || row.companyEntityVersionId === payer.id)) : undefined;
          const account = typeof registered.accountId === "string" ? openingAccountById.get(registered.accountId) : undefined;
          if (!account || account.createdAt > readAt || account.createdAt > new Date(original.confirmedAt) ||
              (payer.kind === "public_cash" ? account.kind !== "public_cash" || account.companyEntityId !== null || source.actualPayerType !== "public_cash" :
                !company || account.kind !== "company" || account.companyEntityId !== company.companyEntityId || source.actualPayerType !== "our_company" || source.actualPayerId !== company.companyEntityId)) {
            throw new ConflictException("期初付款账户与实际付款主体不一致，请核对原付款记录");
          }
          const subjectLabel = payer.kind === "public_cash" ? "公共现金" : company?.companyNameSnapshot;
          if (!subjectLabel) throw new ConflictException("期初付款的实际付款主体待核对");
          const subjectFilters = { ...scope.filters, sourceType: undefined };
          const matchingImpact = original.impacts.find((impact) => projectionFactMatchesFilters(original, {
            ...impact, impactKind: payer.kind === "public_cash" ? "public_cash_funds_decrease" : "company_project_funds_decrease",
            subjectKind: payer.kind, subjectId: payer.id
          }, subjectFilters, constructionEnterpriseSubjectIds, companyEntityVersionIds ? Array.from(companyEntityVersionIds) : undefined));
          if (!matchingImpact) continue;
          for (const leg of ["original", "corrected"] as const) {
            const occurredAt = leg === "original" ? correction.originalPaidAt : correction.correctedPaidAt;
            if (chinaDateOnly(occurredAt) <= chinaDateOnly(cutoffAt)) correctionRows.set(`${correction.id}:${leg}`, { correction, original, subjectLabel, cashKind: "opening_basis", leg });
          }
          continue;
        }
        if (!cashImpacts.length && expectedCashCents === 0n && offsetCents > 0n) {
          continue;
        }
        if (!cashImpacts.length) throw new ConflictException("期初付款更正的原资金依据待核对，请核对原付款记录");
        if (cashImpacts.length !== 1 || cashImpacts[0].amountCents !== expectedCashCents) throw new ConflictException("付款更正的原资金影响无法核对");
        const cash = cashImpacts[0];
        const subjectFilters = { ...scope.filters, sourceType: undefined };
        if (!projectionFactMatchesFilters(original, cash, subjectFilters, constructionEnterpriseSubjectIds,
          companyEntityVersionIds ? Array.from(companyEntityVersionIds) : undefined)) continue;
        const cashKind = cash.impactKind === "public_cash_funds_decrease" ? "public_cash" :
          cash.impactKind === "construction_enterprise_funds_decrease" ? "enterprise" : "company";
        const company = cashKind === "company" ? participatingCompanies.find((row) => row.projectId === original.projectId &&
          (row.companyEntityId === cash.subjectId || row.companyEntityVersionId === cash.subjectId)) : undefined;
        const enterprise = cashKind === "enterprise" ? affiliateAssignments.find((row) => row.projectId === original.projectId &&
          [row.id, row.businessPartyId, row.businessPartyVersionId].includes(cash.subjectId ?? "")) : undefined;
        const subjectLabel = cashKind === "public_cash" ? "公共现金" : company?.companyNameSnapshot ?? enterprise?.affiliateNameSnapshot;
        if (!subjectLabel) throw new ConflictException("付款更正的实际付款主体待核对");
        const cashAdjustedCorrection = offsetCents > 0n
          ? {
              ...correction,
              originalAmountCents: correction.originalAmountCents - offsetCents,
              correctedAmountCents: correction.correctedAmountCents - offsetCents
            }
          : correction;
        if (cashAdjustedCorrection.originalAmountCents < 0n || cashAdjustedCorrection.correctedAmountCents < 0n) {
          throw new ConflictException("更正后付款金额低于对外出借抵扣额，请核对原付款记录");
        }
        for (const leg of ["original", "corrected"] as const) {
          const occurredAt = leg === "original" ? correction.originalPaidAt : correction.correctedPaidAt;
          const legAmount = leg === "original" ? cashAdjustedCorrection.originalAmountCents : cashAdjustedCorrection.correctedAmountCents;
          if (legAmount > 0n && chinaDateOnly(occurredAt) <= chinaDateOnly(cutoffAt)) {
            correctionRows.set(`${correction.id}:${leg}`, { correction: cashAdjustedCorrection, original, subjectLabel, cashKind, leg });
          }
        }
      }
      const detailContextFingerprint = projectionContextFingerprint({ base: contextFingerprint,
        refunds: [...refundRows].map(([id, row]) => ({ id, owner: row.refund.owner, accountId: row.refund.accountId, subjectLabel: row.subjectLabel })),
        corrections: [...correctionRows].map(([id, row]) => ({ id, subjectLabel: row.subjectLabel,
          originalPaidAt: row.correction.originalPaidAt.toISOString(), correctedPaidAt: row.correction.correctedPaidAt.toISOString(), chainDigest: row.correction.chainDigest ?? null })),
        cashReturns: activeCashReturns.map((row) => ({
          id: row.id,
          openingTreatment: row.openingTreatment,
          receivedOn: row.receivedOn,
          grossReturnedAmountCents: row.grossReturnedAmountCents.toString(),
          handlingFeeAmountCents: row.handlingFeeAmountCents.toString(),
          netCashReceivedCents: row.netCashReceivedCents.toString(),
          reduceOriginalCost: row.reduceOriginalCost,
          confirmedAt: row.confirmedAt.toISOString()
        })),
        nonOperatingIncomes: activeNonOperatingIncomes.map((row) => ({
          id: row.id,
          openingTreatment: row.openingTreatment,
          accountKind: row.accountKind,
          companyEntityId: row.companyEntityId,
          receivedOn: row.receivedOn,
          amountCents: row.amountCents.toString(),
          confirmedAt: row.confirmedAt.toISOString()
        })),
        offlinePaidBackfills: activeOfflineBackfills.map((row) => ({
          id: row.id,
          businessType: row.businessType,
          openingTreatment: row.openingTreatment,
          accountKind: row.accountKind,
          companyEntityId: row.companyEntityId,
          paidOn: row.paidOn,
          paidAmountCents: row.paidAmountCents.toString(),
          loanOffsetAmountCents: row.loanOffsetAmountCents.toString(),
          confirmedAt: row.confirmedAt.toISOString()
        })) });
      const readContext: ProjectionReadContext = {
        readAt,
        cutoffAt,
        numericProtocolVersion: input.numericProtocolVersion ?? 1,
        scope,
        projectById,
        costAttributionByFactId,
        projectBorneExpenseClaimIds,
        expenseCashByImpactId,
        suppressedSettlementFactIds: streamed.suppressedSettlementFactIds,
        uncertainSettlementFactIds: settlementDeduplication.uncertainFactIds,
        constructionEnterpriseSubjectIds,
        companyEntityVersionIds: companyEntityVersionIds
          ? Array.from(companyEntityVersionIds)
          : undefined,
        affiliateAssignments: filterAffiliateAssignments,
        riskDetailsAllowed,
        moneyComplete: projection.integrity.moneyComplete,
        sourceReferenceTotals: projection.sourceReferenceTotals,
        projectionContextFingerprint: detailContextFingerprint,
        refundRows,
        correctionRows,
        syntheticFactDetails
      };
      let pendingPersist: PersistProjectSnapshotInput | undefined;
      let expiredBoundaryProjectIds: readonly string[] | undefined =
        !input.fixedReadAt && !input.fixedCutoffAt && !input.asOf?.trim()
          ? precomputedWatermarkState?.expiredBoundaryProjectIds
          : undefined;
      if (cacheSlotKey) {
        const watermarkState =
          precomputedWatermarkState ??
          (await readProjectionWatermarkState(tx, {
            projectIds,
            cutoffAt,
            readAt,
            companyEntityId: input.scope.filters?.companyEntityId,
            includeDetailTables: Boolean(input.requireDetailPermission)
          }));
        if (watermarkState) {
          if (!precomputedWatermarkState) {
            this.snapshotCache.recordWatermarkSource(watermarkState.source);
            if (!input.fixedReadAt && !input.fixedCutoffAt && !input.asOf?.trim()) {
              expiredBoundaryProjectIds = watermarkState.expiredBoundaryProjectIds;
            }
          }
          this.snapshotCache.set(cacheSlotKey, watermarkState.digest, projection, readContext, {
            contextHydrated: true
          });
          if (
            persistedEligible &&
            watermarkState.source === "fast_watermark" &&
            watermarkState.globalVersion !== null &&
            watermarkState.projectMetadataDigest !== null
          ) {
            const projectId = projectIds[0]!;
            pendingPersist = {
              projectId,
              numericProtocolVersion: (input.numericProtocolVersion ?? 1) as 1 | 2,
              businessDate: chinaDateOnly(cutoffAt),
              projectWatermarkVersion: watermarkState.projectVersions.get(projectId) ?? 0n,
              globalWatermarkVersion: watermarkState.globalVersion,
              projectMetadataDigest: watermarkState.projectMetadataDigest,
              contextFingerprint: detailContextFingerprint,
              projection,
              computedAt: readAt
            };
          }
        }
      }
      singleFlightLeader?.resolve({ projection, context: readContext });
      const additional = readAdditional
        ? await readAdditional(tx, projectIds, readContext, projection)
        : undefined as T;
      return {
        kind: "resolved" as const,
        projection,
        additional,
        pendingPersist,
        expiredBoundaryProjectIds
      };
      } catch (rebuildError) {
        singleFlightLeader?.reject(rebuildError);
        throw rebuildError;
      } finally {
        singleFlightLeader?.finish();
      }
      };
      const outcome = input.transactionClient
        ? await readWithinTransaction(input.transactionClient)
        : await this.prisma.$transaction(readWithinTransaction, {
            isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
            maxWait: TRANSACTION_MAX_WAIT_MS,
            timeout: TRANSACTION_TIMEOUT_MS
          });
      if (outcome.kind === "joined") {
        const joined = await outcome.joinPromise;
        // Always refresh live cross-project companyTransferBalances for joined followers
        // (and share the single READ ONLY snapshot tx with readAdditional when present).
        const { companyTransferBalances, additional } = await this.prisma.$transaction(
          async (tx) => {
            await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
            const liveTransferBalances = await readCompanyTransferBalances(
              tx,
              outcome.projectIds,
              outcome.cutoffAt,
              input.scope.filters?.companyEntityId
            );
            const joinedProjectionForAdditional = {
              ...(joined.projection as ProtocolReadModel<P>),
              asOf: {
                ...joined.projection.asOf,
                readAt: outcome.readAt.toISOString(),
                cutoffAt: outcome.cutoffAt.toISOString()
              },
              companyTransferBalances: liveTransferBalances
            } as ProtocolReadModel<P>;
            if (!readAdditional) {
              return {
                companyTransferBalances: liveTransferBalances,
                additional: undefined as T
              };
            }
            const joinedContext: ProjectionReadContext = {
              ...joined.context,
              readAt: outcome.readAt,
              cutoffAt: outcome.cutoffAt
            };
            const extra = await readAdditional(
              tx,
              outcome.projectIds,
              joinedContext,
              joinedProjectionForAdditional
            );
            return {
              companyTransferBalances: liveTransferBalances,
              additional: extra
            };
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
            maxWait: TRANSACTION_MAX_WAIT_MS,
            timeout: TRANSACTION_TIMEOUT_MS
          }
        );
        const joinedProjection = {
          ...(joined.projection as ProtocolReadModel<P>),
          asOf: {
            ...joined.projection.asOf,
            readAt: outcome.readAt.toISOString(),
            cutoffAt: outcome.cutoffAt.toISOString()
          },
          companyTransferBalances
        } as ProtocolReadModel<P>;
        return { projection: joinedProjection, additional };
      }
      if (outcome.expiredBoundaryProjectIds?.length) {
        await advanceExpiredProjectBoundaries(this.prisma, outcome.expiredBoundaryProjectIds);
      }
      if (outcome.pendingPersist) {
        await persistProjectSnapshot(this.prisma, outcome.pendingPersist);
      }
      return {
        projection: outcome.projection,
        additional: outcome.additional
      };
    } catch (error) {
      if (
        error instanceof ProjectionResourceBudgetExceededError ||
        error instanceof ProjectVisibilityBudgetExceededError
      ) {
        throw new PayloadTooLargeException(
          "经营汇总核验数据量超出安全上限，请收窄项目或主体筛选"
        );
      }
      throw error;
    }
  }

  private async readRiskByProjectInBatches(
    tx: Prisma.TransactionClient,
    projectIds: string[],
    cutoffAt: Date,
    readAt: Date,
    filters: ProjectionFilters | undefined,
    affiliateAssignments: Array<{
      id: string;
      projectId: string;
      businessPartyId: string;
      businessPartyVersionId: string;
    }>
  ): Promise<ProjectionRiskInput[]> {
    if (
      (filters?.sourceType && filters.sourceType !== CLEARING_SOURCE_TYPE) ||
      (filters?.costCategoryCode &&
        filters.costCategoryCode !== CLEARING_COST_CATEGORY_CODE) ||
      filters?.companyEntityId ||
      filters?.counterpartyId
    ) {
      return projectIds.map(zeroClearingRisk);
    }
    const assignmentIdsByProject = filters?.constructionEnterpriseId
      ? new Map(
          projectIds.map((projectId) => [
            projectId,
            affiliateAssignments
              .filter(
                (assignment) =>
                  assignment.projectId === projectId &&
                  [
                    assignment.id,
                    assignment.businessPartyId,
                    assignment.businessPartyVersionId
                  ].includes(filters.constructionEnterpriseId!)
              )
              .map((assignment) => assignment.id)
          ])
        )
      : null;

    if (projectIds.length > 1) {
      const eligibleProjectIds = assignmentIdsByProject
        ? projectIds.filter((projectId) => (assignmentIdsByProject.get(projectId)?.length ?? 0) > 0)
        : projectIds;
      const casesByProject = new Map<string, string[]>();
      let batchPrefetchUsable = true;

      for (const projectBatch of batches(eligibleProjectIds, PROJECT_QUERY_BATCH_SIZE)) {
        const allowedAssignments = assignmentIdsByProject
          ? Array.from(
              new Set(projectBatch.flatMap((projectId) => assignmentIdsByProject.get(projectId) ?? []))
            )
          : null;
        let afterCaseId: string | undefined;
        for (;;) {
          const rows = await tx.clearingCase.findMany({
            where: {
              projectId: { in: projectBatch },
              ...(allowedAssignments
                ? { constructionEnterpriseAssignmentId: { in: allowedAssignments } }
                : {}),
              ...(afterCaseId ? { id: { gt: afterCaseId } } : {})
            },
            select: {
              id: true,
              projectId: true,
              ...(assignmentIdsByProject ? { constructionEnterpriseAssignmentId: true } : {})
            },
            orderBy: { id: "asc" },
            take: DATABASE_IN_BATCH_SIZE
          });
          if (!rows.length) break;
          for (const row of rows as Array<{
            id: string;
            projectId?: string;
            constructionEnterpriseAssignmentId?: string;
          }>) {
            if (typeof row.projectId !== "string") {
              batchPrefetchUsable = false;
              break;
            }
            if (assignmentIdsByProject) {
              const allowedForProject = assignmentIdsByProject.get(row.projectId);
              if (
                !allowedForProject ||
                typeof row.constructionEnterpriseAssignmentId !== "string" ||
                !allowedForProject.includes(row.constructionEnterpriseAssignmentId)
              ) {
                continue;
              }
            }
            const bucket = casesByProject.get(row.projectId) ?? [];
            bucket.push(row.id);
            casesByProject.set(row.projectId, bucket);
          }
          if (!batchPrefetchUsable) break;
          afterCaseId = rows.at(-1)!.id;
          if (rows.length < DATABASE_IN_BATCH_SIZE) break;
        }
        if (!batchPrefetchUsable) break;
      }

      if (batchPrefetchUsable) {
        const batchedResults: ProjectionRiskInput[] = [];
        for (const projectId of projectIds) {
          const projectCaseIds = casesByProject.get(projectId);
          if (!projectCaseIds?.length) {
            batchedResults.push(zeroClearingRisk(projectId));
            continue;
          }
          let summary = zeroClearingRisk(projectId);
          for (const caseBatch of batches(projectCaseIds, CLEARING_CASE_BATCH_SIZE)) {
            const risk = await this.clearingReconciliation
              .readClearingReconciliationRiskInTransaction(tx, {
                projectId,
                asOf: cutoffAt,
                readAt,
                clearingCaseIds: caseBatch
              });
            summary = mergeRiskSummary(summary, summarizeRisk(projectId, risk));
          }
          batchedResults.push(summary);
        }
        return batchedResults;
      }
    }

    const results: ProjectionRiskInput[] = [];
    for (const projectId of projectIds) {
      const assignmentIds = assignmentIdsByProject?.get(projectId);
      if (filters?.constructionEnterpriseId && !assignmentIds?.length) {
        results.push(zeroClearingRisk(projectId));
        continue;
      }
      let summary = zeroClearingRisk(projectId);
      let afterCaseId: string | undefined;
      let caseCount = 0;
      for (;;) {
        const cases = await tx.clearingCase.findMany({
          where: {
            projectId,
            ...(assignmentIds
              ? { constructionEnterpriseAssignmentId: { in: assignmentIds } }
              : {}),
            ...(afterCaseId ? { id: { gt: afterCaseId } } : {})
          },
          select: { id: true },
          orderBy: { id: "asc" },
          take: CLEARING_CASE_BATCH_SIZE
        });
        if (!cases.length) break;
        caseCount += cases.length;
        const risk = await this.clearingReconciliation
          .readClearingReconciliationRiskInTransaction(tx, {
            projectId,
            asOf: cutoffAt,
            readAt,
            clearingCaseIds: cases.map((item) => item.id)
          });
        summary = mergeRiskSummary(summary, summarizeRisk(projectId, risk));
        afterCaseId = cases.at(-1)!.id;
        if (cases.length < CLEARING_CASE_BATCH_SIZE) break;
      }
      if (caseCount === 0) {
        results.push(zeroClearingRisk(projectId));
        continue;
      }
      results.push(summary);
    }
    return results;
  }

  private async resolveProjectIdsInTransaction(
    tx: Prisma.TransactionClient,
    scope: ProjectionScopeInput,
    cutoffAt: Date,
    readAt: Date
  ): Promise<string[]> {
    if (scope.kind !== "company") return scope.projectIds;
    const rows = await collectInBatches(
      scope.projectIds,
      PROJECT_QUERY_BATCH_SIZE,
      (ids) => tx.projectParticipatingCompany.findMany({
        where: {
          projectId: { in: ids },
          companyEntityId: scope.companyEntityId,
          effectiveFrom: { lte: cutoffAt },
          createdAt: { lte: readAt },
          OR: [{ endedAt: null }, { endedAt: { gt: cutoffAt } }]
        },
        select: { projectId: true }
      })
    );
    return Array.from(new Set(rows.map((row) => row.projectId)));
  }

  private async readCompanyProjectIdsInTransaction(
    tx: Prisma.TransactionClient,
    companyEntityId: string,
    cutoffAt: Date,
    readAt: Date
  ): Promise<string[]> {
    const projects = await tx.$queryRaw<Array<{ projectId: string }>>(Prisma.sql`
      SELECT DISTINCT candidate."projectId"
      FROM (
        SELECT membership."projectId"
        FROM "ProjectParticipatingCompany" AS membership
        WHERE membership."companyEntityId" = ${companyEntityId}
          AND membership."effectiveFrom" <= ${chinaDateOnly(cutoffAt)}::date
          AND membership."createdAt" <= ${readAt}
          AND (membership."endedAt" IS NULL OR membership."endedAt" > ${chinaDateOnly(cutoffAt)}::date)
        UNION
        SELECT request."projectId"
        FROM "PaymentExecutionRefund" refund
        JOIN "RegisteredFundAccount" account ON account.id = refund."accountId"
        JOIN "PaymentExecution" execution ON execution.id = refund."paymentExecutionId"
        JOIN "PaymentRequest" request ON request.id = execution."paymentRequestId"
        WHERE account.kind = 'company' AND account."companyEntityId" = ${companyEntityId}
          AND account."createdAt" <= ${readAt} AND account."createdAt" <= refund."createdAt"
          AND refund."executionType" = 'payment_execution' AND refund."receivedAt" <= ${chinaDateOnly(cutoffAt)}::date
          AND refund."createdAt" <= ${readAt} AND execution."createdAt" <= ${readAt} AND request."createdAt" <= ${readAt}
        UNION
        SELECT income."projectId"
        FROM "NonOperatingIncomeRegistration" income
        WHERE income."projectId" IS NOT NULL
          AND income."accountKind" = 'company'
          AND income."companyEntityId" = ${companyEntityId}
          AND income."status" IN ('confirmed', 'reversed')
          AND income."receivedOn" <= ${chinaDateOnly(cutoffAt)}
          AND income."confirmedAt" <= ${readAt}
          AND (income."reversedAt" IS NULL OR income."reversedAt" > ${readAt})
        UNION
        SELECT backfill."projectId"
        FROM "OfflinePaidBackfillRecord" backfill
        WHERE backfill."projectId" IS NOT NULL
          AND backfill."accountKind" = 'company'
          AND backfill."companyEntityId" = ${companyEntityId}
          AND backfill."status" IN ('confirmed', 'reversed')
          AND backfill."paidOn" <= ${chinaDateOnly(cutoffAt)}
          AND backfill."confirmedAt" <= ${readAt}
          AND (backfill."reversedAt" IS NULL OR backfill."reversedAt" > ${readAt})
      ) candidate
      INNER JOIN "Project" project
        ON project.id = candidate."projectId"
       AND project."isActive" = TRUE
      ORDER BY candidate."projectId" ASC
      LIMIT ${MAX_PROJECT_SCOPE_SIZE + 1}
    `);
    if (projects.length > MAX_PROJECT_SCOPE_SIZE) {
      throw new ProjectionResourceBudgetExceededError();
    }
    return projects.map((project) => project.projectId);
  }
}

type StoredOperatingFact = Prisma.OperatingFactGetPayload<Record<string, never>>;
type StoredOperatingImpact = Prisma.OperatingImpactEntryGetPayload<Record<string, never>>;
type DetailStoredFact = Pick<StoredOperatingFact,
  "id" |
  "projectId" |
  "sourceType" |
  "sourceBusinessId" |
  "sourceVersion" |
  "sourceBusinessCode" |
  "occurredAt" |
  "confirmedAt" |
  "affiliateBusinessPartyVersionId" |
  "affiliateNameSnapshot" |
  "factKind" |
  "operatingLevel" |
  "evidenceLevel" |
  "amountCents" |
  "numericProtocolVersion" |
  "amountYuan" |
  "direction" |
  "entryKind" |
  "adjustsFactId" |
  "debtorSubjectKind" |
  "debtorSubjectId" |
  "creditorSubjectKind" |
  "creditorSubjectId" |
  "approvedPayerSubjectKind" |
  "approvedPayerSubjectId" |
  "actualPayerSubjectKind" |
  "actualPayerSubjectId" |
  "payeeSubjectKind" |
  "payeeSubjectId" |
  "costBearingCompanySubjectKind" |
  "costBearingCompanySubjectId"
> & Partial<Pick<StoredOperatingFact, "sourceSnapshot" | "subjectSnapshot">>;
type DetailStoredImpact = Pick<StoredOperatingImpact,
  "id" |
  "impactKind" |
  "amountCents" |
  "numericProtocolVersion" |
  "amountYuan" |
  "direction" |
  "subjectKind" |
  "subjectId" |
  "costCategoryCode" |
  "fundPurpose"
>;
type ProjectionExportMetadata = {
  sourceType: string;
  factKind: string;
  impactKind: string;
  subjectLabels: string[];
  legacyContractAmountUnknown?:true;
  settlementPendingReconciliation?: true;
} & ({ numericProtocolVersion?: 1; factAmountCents: string } | { numericProtocolVersion: 2; factAmountCents: null; factAmountYuan: string | null });
type ProjectionDetailPageResult = {
  items: Array<Record<string, unknown>>;
  nextPosition: OperatingProjectionCursorPosition | null;
};
type ProjectionStoredFact = Omit<DetailStoredFact, "sourceSnapshot" | "subjectSnapshot"> &
  Pick<StoredOperatingFact, "sourceSnapshot" | "subjectSnapshot">;

type ReplacementCoordinate = {
  operatingImpactEntryId: string;
  amountCents: bigint;
};

function groupReplacementRows<
  K extends "reserveEntryId" | "disputeEntryId",
  T extends ReplacementCoordinate & Record<K, string>
>(rows: T[], key: K): Map<string, ReplacementCoordinate[]> {
  const result = new Map<string, ReplacementCoordinate[]>();
  for (const row of rows) {
    const values = result.get(row[key]) ?? [];
    values.push({
      operatingImpactEntryId: row.operatingImpactEntryId,
      amountCents: row.amountCents
    });
    result.set(row[key], values);
  }
  return result;
}

async function preflightRestrictionResources(
  tx: Prisma.TransactionClient,
  projectIds: string[],
  cutoffAt: Date,
  readAt: Date,
  filters: ProjectionFilters | undefined,
  constructionEnterpriseSubjectIds: string[] | undefined,
  companyEntityVersionIds: string[] | undefined
): Promise<void> {
  if (!projectIds.length) return;
  const impactFilterSql = restrictionPreflightFilterSql(
    filters,
    constructionEnterpriseSubjectIds,
    companyEntityVersionIds
  );
  const factFilterSql = restrictionPreflightFactFilterSql(
    filters,
    constructionEnterpriseSubjectIds,
    companyEntityVersionIds
  );
  const hasSubjectFilter = Boolean(
    filters?.constructionEnterpriseId ||
    filters?.companyEntityId ||
    filters?.counterpartyId
  );
  // Bound the complete read set before inspecting restriction snapshots or replacements.
  await preflightProjectionWork(tx, projectIds, cutoffAt, readAt,
    hasSubjectFilter ? Prisma.sql`((${factFilterSql}) OR EXISTS (
      SELECT 1 FROM "OperatingImpactEntry" impact WHERE impact."factId" = fact.id
        AND impact."createdAt" <= ${readAt} AND ${impactFilterSql}
    ))` : Prisma.sql`TRUE`);
  const [budget] = await tx.$queryRaw<Array<{
    replacementCount: bigint;
    snapshotBytes: bigint;
    maxSnapshotBytes: number;
  }>>(Prisma.sql`
    WITH candidate_ids AS MATERIALIZED (
      SELECT
        fact.id
      FROM "OperatingFact" AS fact
      WHERE fact."projectId" IN (${Prisma.join(projectIds)})
        AND fact.status = 'confirmed'
        AND fact."occurredAt" <= ${cutoffAt}
        AND fact."confirmedAt" <= ${readAt}
        AND fact."createdAt" <= ${readAt}
        AND fact."sourceType" IN (
          'project_necessary_expense_reserve_entry',
          'project_fund_dispute_entry'
        )
        AND ${hasSubjectFilter
          ? Prisma.sql`(
              (${factFilterSql}) OR EXISTS (
                SELECT 1
                FROM "OperatingImpactEntry" AS impact
                WHERE impact."factId" = fact.id
                  AND impact."createdAt" <= ${readAt}
                  AND ${impactFilterSql}
              )
            )`
          : Prisma.sql`TRUE`}
      ORDER BY fact.id LIMIT ${MAX_RESTRICTION_INTEGRITY_FACTS + 1}
    ), candidate_facts AS MATERIALIZED (
      SELECT fact.id, fact."sourceType", fact."sourceBusinessId",
        GREATEST(pg_column_size(fact."sourceSnapshot"),
          octet_length(fact."sourceSnapshot"::text)) AS "snapshotBytes"
      FROM candidate_ids candidate JOIN "OperatingFact" fact ON fact.id = candidate.id
    ), candidate_sources AS MATERIALIZED (
      SELECT DISTINCT "sourceType", "sourceBusinessId"
      FROM candidate_facts
    ), replacement_rows AS MATERIALIZED (
      (SELECT replacement.id
      FROM "ProjectNecessaryExpenseReserveReplacement" AS replacement
      JOIN candidate_sources AS fact
        ON fact."sourceType" = 'project_necessary_expense_reserve_entry'
       AND fact."sourceBusinessId" = replacement."reserveEntryId"
      LIMIT ${MAX_RESTRICTION_INTEGRITY_IMPACTS + 1})
      UNION ALL
      (SELECT replacement.id
      FROM "ProjectFundDisputeReplacement" AS replacement
      JOIN candidate_sources AS fact
        ON fact."sourceType" = 'project_fund_dispute_entry'
       AND fact."sourceBusinessId" = replacement."disputeEntryId"
      LIMIT ${MAX_RESTRICTION_INTEGRITY_IMPACTS + 1})
    )
    SELECT
      (SELECT COUNT(*) FROM replacement_rows)::bigint AS "replacementCount",
      COALESCE((SELECT SUM("snapshotBytes") FROM candidate_facts), 0)::bigint AS "snapshotBytes",
      COALESCE((SELECT MAX("snapshotBytes") FROM candidate_facts), 0)::integer AS "maxSnapshotBytes"
  `);
  const replacementCount = BigInt(budget?.replacementCount ?? 0);
  const snapshotBytes = BigInt(budget?.snapshotBytes ?? 0);
  const maxSnapshotBytes = BigInt(budget?.maxSnapshotBytes ?? 0);
  if (
    replacementCount > BigInt(MAX_RESTRICTION_INTEGRITY_IMPACTS) ||
    snapshotBytes > BigInt(MAX_RESTRICTION_SOURCE_SNAPSHOT_BYTES) ||
    maxSnapshotBytes > BigInt(MAX_RESTRICTION_SOURCE_SNAPSHOT_BYTES)
  ) {
    throw new ProjectionResourceBudgetExceededError();
  }
}

function restrictionPreflightFilterSql(
  filters: ProjectionFilters | undefined,
  constructionEnterpriseSubjectIds: string[] | undefined,
  companyEntityVersionIds: string[] | undefined
): Prisma.Sql {
  const predicates: Prisma.Sql[] = [];
  if (filters?.constructionEnterpriseId) {
    predicates.push(restrictionSubjectSql(
      "construction_enterprise",
      [filters.constructionEnterpriseId, ...(constructionEnterpriseSubjectIds ?? [])],
      false
    ));
  }
  if (filters?.companyEntityId) {
    predicates.push(restrictionSubjectSql(
      "participating_company",
      [filters.companyEntityId, ...(companyEntityVersionIds ?? [])],
      false
    ));
  }
  if (filters?.counterpartyId) {
    predicates.push(restrictionSubjectSql(
      "counterparty",
      [filters.counterpartyId],
      true
    ));
  }
  return predicates.length ? Prisma.join(predicates, " AND ") : Prisma.sql`TRUE`;
}

function restrictionPreflightFactFilterSql(
  filters: ProjectionFilters | undefined,
  constructionEnterpriseSubjectIds: string[] | undefined,
  companyEntityVersionIds: string[] | undefined
): Prisma.Sql {
  const predicates: Prisma.Sql[] = [];
  if (filters?.constructionEnterpriseId) {
    predicates.push(restrictionFactSubjectSql(
      "construction_enterprise",
      [filters.constructionEnterpriseId, ...(constructionEnterpriseSubjectIds ?? [])],
      false
    ));
  }
  if (filters?.companyEntityId) {
    predicates.push(restrictionFactSubjectSql(
      "participating_company",
      [filters.companyEntityId, ...(companyEntityVersionIds ?? [])],
      false
    ));
  }
  if (filters?.counterpartyId) {
    predicates.push(restrictionFactSubjectSql(
      "counterparty",
      [filters.counterpartyId],
      true
    ));
  }
  return predicates.length ? Prisma.join(predicates, " AND ") : Prisma.sql`TRUE`;
}

function restrictionSubjectSql(
  kind: string,
  rawIds: string[],
  includeCounterpartyAliases: boolean
): Prisma.Sql {
  const ids = Array.from(new Set(rawIds.filter(Boolean)));
  if (!ids.length) return Prisma.sql`FALSE`;
  const kinds = includeCounterpartyAliases
    ? ["counterparty", "downstream_counterparty", "owner"]
    : [kind];
  const impactMatch = Prisma.sql`
    impact."subjectKind" IN (${Prisma.join(kinds)})
    AND impact."subjectId" IN (${Prisma.join(ids)})
  `;
  const directFactMatch = Prisma.sql`
    (fact."debtorSubjectKind" IN (${Prisma.join(kinds)}) AND fact."debtorSubjectId" IN (${Prisma.join(ids)})) OR
    (fact."creditorSubjectKind" IN (${Prisma.join(kinds)}) AND fact."creditorSubjectId" IN (${Prisma.join(ids)})) OR
    (fact."approvedPayerSubjectKind" IN (${Prisma.join(kinds)}) AND fact."approvedPayerSubjectId" IN (${Prisma.join(ids)})) OR
    (fact."actualPayerSubjectKind" IN (${Prisma.join(kinds)}) AND fact."actualPayerSubjectId" IN (${Prisma.join(ids)})) OR
    (fact."payeeSubjectKind" IN (${Prisma.join(kinds)}) AND fact."payeeSubjectId" IN (${Prisma.join(ids)})) OR
    (fact."costBearingCompanySubjectKind" IN (${Prisma.join(kinds)}) AND fact."costBearingCompanySubjectId" IN (${Prisma.join(ids)}))
  `;
  const frozenSubjectMatch = Prisma.sql`
    EXISTS (
      SELECT 1
      FROM jsonb_each(
        CASE WHEN jsonb_typeof(fact."subjectSnapshot") = 'object'
          THEN fact."subjectSnapshot" ELSE '{}'::jsonb END
      ) AS frozen_subject
      WHERE frozen_subject.value ->> 'kind' IN (${Prisma.join(kinds)})
        AND (
          frozen_subject.value ->> 'id' IN (${Prisma.join(ids)}) OR
          frozen_subject.value ->> 'businessPartyId' IN (${Prisma.join(ids)}) OR
          frozen_subject.value ->> 'businessPartyVersionId' IN (${Prisma.join(ids)}) OR
          frozen_subject.value ->> 'companyEntityId' IN (${Prisma.join(ids)}) OR
          frozen_subject.value ->> 'companyEntityVersionId' IN (${Prisma.join(ids)})
        )
    )
  `;
  const constructionEnterpriseMatch = kind === "construction_enterprise"
    ? Prisma.sql`OR fact."affiliateBusinessPartyVersionId" IN (${Prisma.join(ids)})`
    : Prisma.empty;
  const frozenCounterpartyMatch = includeCounterpartyAliases
    ? Prisma.sql`OR (
        fact."sourceType" = 'project_fund_dispute_entry'
        AND fact."sourceSnapshot" ->> 'schema' = 'project_fund_dispute_entry/V1'
        AND fact."sourceSnapshot" ->> 'entryId' = fact."sourceBusinessId"
        AND fact."sourceSnapshot" ->> 'counterpartyId' IN (${Prisma.join(ids)})
      )`
    : Prisma.empty;
  const fallbackGuard = includeCounterpartyAliases
    ? Prisma.sql`TRUE`
    : Prisma.sql`impact."subjectKind" IS NULL AND impact."subjectId" IS NULL`;
  return Prisma.sql`(
    (${impactMatch}) OR (
      ${fallbackGuard} AND (
        ${directFactMatch} OR ${frozenSubjectMatch}
        ${constructionEnterpriseMatch}
        ${frozenCounterpartyMatch}
      )
    )
  )`;
}

function restrictionFactSubjectSql(
  kind: string,
  rawIds: string[],
  includeCounterpartyAliases: boolean
): Prisma.Sql {
  const ids = Array.from(new Set(rawIds.filter(Boolean)));
  if (!ids.length) return Prisma.sql`FALSE`;
  const kinds = includeCounterpartyAliases
    ? ["counterparty", "downstream_counterparty", "owner"]
    : [kind];
  const directFactMatch = Prisma.sql`
    (fact."debtorSubjectKind" IN (${Prisma.join(kinds)}) AND fact."debtorSubjectId" IN (${Prisma.join(ids)})) OR
    (fact."creditorSubjectKind" IN (${Prisma.join(kinds)}) AND fact."creditorSubjectId" IN (${Prisma.join(ids)})) OR
    (fact."approvedPayerSubjectKind" IN (${Prisma.join(kinds)}) AND fact."approvedPayerSubjectId" IN (${Prisma.join(ids)})) OR
    (fact."actualPayerSubjectKind" IN (${Prisma.join(kinds)}) AND fact."actualPayerSubjectId" IN (${Prisma.join(ids)})) OR
    (fact."payeeSubjectKind" IN (${Prisma.join(kinds)}) AND fact."payeeSubjectId" IN (${Prisma.join(ids)})) OR
    (fact."costBearingCompanySubjectKind" IN (${Prisma.join(kinds)}) AND fact."costBearingCompanySubjectId" IN (${Prisma.join(ids)}))
  `;
  const frozenSubjectMatch = Prisma.sql`
    EXISTS (
      SELECT 1
      FROM jsonb_each(
        CASE WHEN jsonb_typeof(fact."subjectSnapshot") = 'object'
          THEN fact."subjectSnapshot" ELSE '{}'::jsonb END
      ) AS frozen_subject
      WHERE frozen_subject.value ->> 'kind' IN (${Prisma.join(kinds)})
        AND (
          frozen_subject.value ->> 'id' IN (${Prisma.join(ids)}) OR
          frozen_subject.value ->> 'businessPartyId' IN (${Prisma.join(ids)}) OR
          frozen_subject.value ->> 'businessPartyVersionId' IN (${Prisma.join(ids)}) OR
          frozen_subject.value ->> 'companyEntityId' IN (${Prisma.join(ids)}) OR
          frozen_subject.value ->> 'companyEntityVersionId' IN (${Prisma.join(ids)})
        )
    )
  `;
  const constructionEnterpriseMatch = kind === "construction_enterprise"
    ? Prisma.sql`OR fact."affiliateBusinessPartyVersionId" IN (${Prisma.join(ids)})`
    : Prisma.empty;
  const frozenCounterpartyMatch = includeCounterpartyAliases
    ? Prisma.sql`OR (
        fact."sourceType" = 'project_fund_dispute_entry'
        AND fact."sourceSnapshot" ->> 'schema' = 'project_fund_dispute_entry/V1'
        AND fact."sourceSnapshot" ->> 'entryId' = fact."sourceBusinessId"
        AND fact."sourceSnapshot" ->> 'counterpartyId' IN (${Prisma.join(ids)})
      )`
    : Prisma.empty;
  return Prisma.sql`(
    ${directFactMatch} OR ${frozenSubjectMatch}
    ${constructionEnterpriseMatch}
    ${frozenCounterpartyMatch}
  )`;
}

async function preflightDetailSnapshotPageResources(
  tx: Prisma.TransactionClient,
  context: ProjectionReadContext,
  after: Extract<OperatingProjectionCursorPosition, { phase: "facts" }> | null
): Promise<void> {
  if (!context.scope.projectIds.length) return;
  const afterSource = after?.source ?? "fact";
  const afterSql = after
    ? Prisma.sql`AND (
        fact."occurredAt" < ${new Date(after.occurredAt)} OR
        (${afterSource < "fact"} AND fact."occurredAt" = ${new Date(after.occurredAt)}) OR
        (${afterSource === "fact"} AND fact."occurredAt" = ${new Date(after.occurredAt)} AND impact.id > ${after.impactId})
      )`
    : Prisma.empty;
  const result = (await tx.$queryRaw<Array<{ snapshotBytes: bigint }>>(Prisma.sql`
    SELECT COALESCE(SUM(candidate."snapshotBytes"), 0)::bigint AS "snapshotBytes"
    FROM (
      SELECT
        COALESCE(octet_length(fact."sourceSnapshot"::text), 0) +
        COALESCE(octet_length(fact."subjectSnapshot"::text), 0)
        ${context.numericProtocolVersion === 2 ? Prisma.sql`+ COALESCE(octet_length(impact."impactSnapshot"::text), 0)` : Prisma.empty}
        AS "snapshotBytes"
      FROM "OperatingImpactEntry" impact
      INNER JOIN "OperatingFact" fact ON fact.id = impact."factId"
      WHERE impact."createdAt" <= ${context.readAt}
        AND fact."projectId" IN (${Prisma.join(context.scope.projectIds)})
        AND fact.status = 'confirmed'
        AND (fact."occurredAt" <= ${context.cutoffAt} OR (fact."sourceType" = 'payment_execution' AND fact."occurredAt" <= ${projectionPaymentDateCutoff(context.cutoffAt)}))
        AND fact."confirmedAt" <= ${context.readAt}
        AND fact."createdAt" <= ${context.readAt}
        ${afterSql}
      ORDER BY fact."occurredAt" DESC, impact.id ASC
      LIMIT ${DETAIL_IMPACT_SCAN_BATCH_SIZE}
    ) candidate
  `))[0];
  if ((result?.snapshotBytes ?? 0n) > BigInt(MAX_DETAIL_SCAN_SNAPSHOT_BYTES)) {
    throw new ProjectionResourceBudgetExceededError();
  }
}

async function readFactDetailPageInTransaction(
  tx: Prisma.TransactionClient,
  context: ProjectionReadContext,
  position: Extract<OperatingProjectionCursorPosition, { phase: "facts" }> | null,
  pageSize: number,
  includeExportMetadata = false,
  retainCursor = false
): Promise<{ items: Array<Record<string, unknown>>; nextPosition: OperatingProjectionCursorPosition | null }> {
  const items: Array<Record<string, unknown>> = [];
  const needsSubjectSnapshots = context.numericProtocolVersion === 2 || includeExportMetadata || Boolean(
    context.scope.filters?.constructionEnterpriseId ||
      context.scope.filters?.companyEntityId ||
      context.scope.filters?.counterpartyId
  );
  let after = position;
  const companyVersionIds = new Set(context.companyEntityVersionIds);
  for (;;) {
    if (needsSubjectSnapshots) {
      await preflightDetailSnapshotPageResources(tx, context, after);
    }
    const rows = await tx.operatingImpactEntry.findMany({
      where: {
        createdAt: { lte: context.readAt },
        fact: {
          projectId: { in: context.scope.projectIds },
          status: "confirmed",
          ...(projectionPaymentDateCutoff(context.cutoffAt) > context.cutoffAt
            ? { OR: [{ occurredAt: { lte: context.cutoffAt } }, { sourceType: "payment_execution", occurredAt: { lte: projectionPaymentDateCutoff(context.cutoffAt) } }] }
            : { occurredAt: { lte: context.cutoffAt } }),
          confirmedAt: { lte: context.readAt },
          createdAt: { lte: context.readAt }
        },
        ...(after ? {
          OR: [
            { fact: { occurredAt: { lt: new Date(after.occurredAt) } } },
            ...((after.source ?? "fact") < "fact"
              ? [{ fact: { occurredAt: new Date(after.occurredAt) } }]
              : (after.source ?? "fact") === "fact"
                ? [{ fact: { occurredAt: new Date(after.occurredAt) }, id: { gt: after.impactId } }]
                : [])
          ]
        } : {})
      },
      select: {
        id: true,
        impactKind: true,
        amountCents: true,
        numericProtocolVersion: true,
        amountYuan: true,
        direction: true,
        subjectKind: true,
        subjectId: true,
        costCategoryCode: true,
        fundPurpose: true,
        ...(context.numericProtocolVersion === 2 ? { subjectRole: true, impactSnapshot: true } : {}),
        fact: {
          select: {
            id: true,
            projectId: true,
            sourceType: true,
            sourceBusinessId: true,
            sourceVersion: true,
            sourceBusinessCode: true,
            occurredAt: true,
            confirmedAt: true,
            affiliateBusinessPartyVersionId: true,
            affiliateNameSnapshot: true,
            factKind: true,
            operatingLevel: true,
            evidenceLevel: true,
            amountCents: true,
            numericProtocolVersion: true,
            amountYuan: true,
            direction: true,
            entryKind: true,
            adjustsFactId: true,
            debtorSubjectKind: true,
            debtorSubjectId: true,
            creditorSubjectKind: true,
            creditorSubjectId: true,
            approvedPayerSubjectKind: true,
            approvedPayerSubjectId: true,
            actualPayerSubjectKind: true,
            actualPayerSubjectId: true,
            payeeSubjectKind: true,
            payeeSubjectId: true,
            costBearingCompanySubjectKind: true,
            costBearingCompanySubjectId: true,
            ...(needsSubjectSnapshots
              ? { sourceSnapshot: true, subjectSnapshot: true }
              : {})
          }
        }
      },
      orderBy: [{ fact: { occurredAt: "desc" } }, { id: "asc" }],
      take: DETAIL_IMPACT_SCAN_BATCH_SIZE
    });
    if (!rows.length) break;
    for (const row of rows) {
      const fact = context.numericProtocolVersion === 2
        ? versionedProjectionFactFromStored({ ...row.fact, sourceSnapshot: row.fact.sourceSnapshot ?? {}, subjectSnapshot: row.fact.subjectSnapshot ?? {} }, context.projectById, 2, context.costAttributionByFactId, context.projectBorneExpenseClaimIds)
        : projectionFactFromDetailStored(row.fact, context.projectById, context.costAttributionByFactId, context.projectBorneExpenseClaimIds);
      if (row.numericProtocolVersion === 2 && row.amountCents !== null) throw new BadRequestException("新版经营明细混用了原分金额，请核对原资料");
      const clearProjectBorneCostSubject =
        row.fact.sourceType === "expense_claim_approval" &&
        row.impactKind === "confirmed_cost" &&
        Boolean(context.projectBorneExpenseClaimIds?.has(row.fact.sourceBusinessId));
      const storedImpact: ProjectionFactInput["impacts"][number] | ProjectionV2ImpactInput = row.numericProtocolVersion === 2
        ? { id: row.id, impactKind: row.impactKind, numericProtocolVersion: 2, amountCents: null,
          amountYuan: row.amountYuan === null ? null : row.amountYuan.toFixed(4), direction: row.direction,
          subjectRole: clearProjectBorneCostSubject ? null : row.subjectRole,
          subjectKind: clearProjectBorneCostSubject ? null : row.subjectKind,
          subjectId: clearProjectBorneCostSubject ? null : row.subjectId,
          costCategoryCode: row.costCategoryCode, fundPurpose: row.fundPurpose, impactSnapshot: row.impactSnapshot }
        : projectionImpactFromDetailStored(row, clearProjectBorneCostSubject);
      after = {
        phase: "facts",
        occurredAt: fact.occurredAt,
        impactId: storedImpact.id
      };
      if (context.suppressedSettlementFactIds.has(fact.id)) continue;
      const impact = projectExpenseCashCostImpact(storedImpact, fact.sourceType, context.expenseCashByImpactId.get(storedImpact.id),
        context.scope.filters?.companyEntityId, companyVersionIds);
      if (!impact || !projectionFactMatchesFilters(
        fact,
        impact,
        context.scope.filters,
        context.constructionEnterpriseSubjectIds,
        context.companyEntityVersionIds
      )) continue;
      if (items.length === pageSize) {
        const lastReturned = items.at(-1) as Record<string, unknown> & {
          _cursor?: { occurredAt: string; impactId: string };
        };
        const nextPosition = lastReturned._cursor;
        if (!retainCursor) for (const item of items) delete item._cursor;
        return {
          items,
          nextPosition: nextPosition
            ? { phase: "facts", ...nextPosition }
            : { phase: "risks" }
        };
      }
      const publicDetail = toOperatingProjectionPublicDetail(
        fact,
        impact,
        context.cutoffAt.toISOString()
      );
      const legacyUnknown=context.numericProtocolVersion===2&&fact.numericProtocolVersion!==2&&projectionLegacyContractAmountUnknown(fact);
      if(legacyUnknown&&impact.impactKind!=="contract_commitment_reference")throw new ConflictException("未定价原合同包含非承诺影响，不能推断经营金额");
      items.push({
        ...publicDetail,
        ...(context.numericProtocolVersion === 2 && fact.numericProtocolVersion !== 2 ? { numericProtocolVersion: 1, amountYuan: businessAmountFromLegacyCents(fact.amountCents), signedImpactYuan: businessAmountFromLegacyCents(publicDetail.signedImpactCents), amountState: publicDetail.signedImpactCents === null ? "unknown" : "known" } : {}),
        ...(legacyUnknown?{numericProtocolVersion:1,sourceAmountCents:requireLegacyOperatingCents(fact).toString(),sourceSignedImpactCents:publicDetail.signedImpactCents,amountYuan:null,signedImpactCents:null,signedImpactYuan:null,amountState:"unknown"}:{}),
        ...(includeExportMetadata ? {
          _export: {
            sourceType: fact.sourceType,
            factKind: fact.factKind,
            impactKind: impact.impactKind,
            ...(legacyUnknown?{legacyContractAmountUnknown:true as const}:{}),
            ...(context.uncertainSettlementFactIds.has(fact.id) ? { settlementPendingReconciliation: true as const } : {}),
            ...(fact.numericProtocolVersion === 2
              ? { numericProtocolVersion: 2 as const, factAmountCents: null, factAmountYuan: fact.amountYuan }
              : { factAmountCents: requireLegacyOperatingCents(fact).toString() }),
            subjectLabels: exportSubjectDisplayLabels(row.fact.subjectSnapshot)
          } satisfies ProjectionExportMetadata
        } : {}),
        _cursor: { occurredAt: fact.occurredAt, impactId: impact.id }
      });
    }
    if (rows.length < DETAIL_IMPACT_SCAN_BATCH_SIZE) break;
  }
  if (!retainCursor) for (const item of items) delete item._cursor;
  return {
    items,
    nextPosition: riskFiltersEligible(context.scope.filters)
      ? { phase: "risks" }
      : null
  };
}

async function readMergedDetailPageInTransaction(
  tx: Prisma.TransactionClient,
  context: ProjectionReadContext,
  position: Extract<OperatingProjectionCursorPosition, { phase: "facts" }> | null,
  pageSize: number,
  includeExportMetadata = false
): Promise<ProjectionDetailPageResult> {
  const factPage = await readFactDetailPageInTransaction(tx, context, position, pageSize, includeExportMetadata, true);
  const facts = factPage.items.map((item) => {
    const cursor = item._cursor as { occurredAt: string; impactId: string };
    delete item._cursor;
    return { source: "fact" as const, occurredAt: cursor.occurredAt, id: cursor.impactId, item };
  });
  const refundIds = [...context.refundRows.keys()];
  const correctionDates = [...context.correctionRows].map(([id, row]) => ({ id,
    occurredAt: (row.leg === "original" ? row.correction.originalPaidAt : row.correction.correctedPaidAt).toISOString() }));
  const correctionJson = JSON.stringify(correctionDates);
  if (Buffer.byteLength(correctionJson, "utf8") > MAX_DETAIL_SCAN_SNAPSHOT_BYTES) throw new ProjectionResourceBudgetExceededError();
  const branches: Prisma.Sql[] = [];
  if (refundIds.length) branches.push(Prisma.sql`SELECT 'refund'::text AS source, id::text AS id, "receivedAt"::timestamp AT TIME ZONE 'UTC' AS "occurredAt" FROM "PaymentExecutionRefund" WHERE id IN (${Prisma.join(refundIds)})`);
  if (correctionDates.length) branches.push(Prisma.sql`SELECT 'correction'::text AS source, id, "occurredAt"
    FROM jsonb_to_recordset(${correctionJson}::jsonb) AS verified(id text, "occurredAt" timestamptz)`);
  const afterSource = position?.source ?? "fact";
  const afterSql = position ? Prisma.sql`WHERE ("occurredAt" < ${new Date(position.occurredAt)} OR
    ("occurredAt" = ${new Date(position.occurredAt)} AND (source COLLATE "C" > ${afterSource} OR
      (source = ${afterSource} AND id COLLATE "C" > ${position.impactId}))))` : Prisma.empty;
  const syntheticRows = branches.length ? await tx.$queryRaw<Array<{ source: "refund" | "correction"; id: string; occurredAt: Date }>>(Prisma.sql`
    SELECT source, id, "occurredAt" FROM (${Prisma.join(branches, " UNION ALL ")}) synthetic
    ${afterSql} ORDER BY "occurredAt" DESC, source COLLATE "C" ASC, id COLLATE "C" ASC LIMIT ${pageSize + 1}
  `) : [];
  const refunds = syntheticRows.slice(0, pageSize).map((row) => {
    if (row.source === "refund") {
      const entry = context.refundRows.get(row.id);
      if (!entry || row.occurredAt.getTime() !== entry.refund.receivedAt.getTime()) throw new ConflictException("退款明细与读取快照不一致，请刷新第一页");
      const relationship = operatingContractRelationship(entry.original.sourceType, entry.original.sourceSnapshot);
      return { source: "refund" as const, occurredAt: row.occurredAt.toISOString(), id: row.id,
        item: projectionRefundDetail(entry.refund, { projectCode: entry.original.projectCode, projectName: entry.original.projectName,
          sourceBusinessCode: entry.original.sourceBusinessCode, contractRelationshipLabel: CONTRACT_RELATIONSHIP_LABELS[relationship] },
        context.cutoffAt, context.numericProtocolVersion ?? 1, entry.subjectLabel, includeExportMetadata) };
    }
    const entry = context.correctionRows.get(row.id);
    if (row.source !== "correction" || !entry) throw new ConflictException("付款更正明细与读取快照不一致，请刷新第一页");
    const expectedDate = entry.leg === "original" ? entry.correction.originalPaidAt : entry.correction.correctedPaidAt;
    if (row.occurredAt.getTime() !== expectedDate.getTime()) throw new ConflictException("付款更正日期与读取快照不一致，请刷新第一页");
    const relationship = operatingContractRelationship(entry.original.sourceType, entry.original.sourceSnapshot);
    return { source: "correction" as const, occurredAt: row.occurredAt.toISOString(), id: row.id,
      item: projectionCorrectionDetail(entry.correction, entry.leg, { projectCode: entry.original.projectCode, projectName: entry.original.projectName,
        sourceBusinessCode: entry.original.sourceBusinessCode, contractRelationshipLabel: CONTRACT_RELATIONSHIP_LABELS[relationship] },
      entry.cashKind, context.cutoffAt, context.numericProtocolVersion ?? 1, entry.subjectLabel, includeExportMetadata) };
  });
  const after = position ? { occurredAt: position.occurredAt, source: position.source ?? "fact", id: position.impactId } : null;
  const compareTimeline = (
    left: { occurredAt: string; source: string; id: string },
    right: { occurredAt: string; source: string; id: string }
  ) => {
    const byDate = Date.parse(right.occurredAt) - Date.parse(left.occurredAt);
    if (byDate) return byDate;
    if (left.source !== right.source) return left.source < right.source ? -1 : 1;
    return left.id === right.id ? 0 : left.id < right.id ? -1 : 1;
  };
  const syntheticFacts = (context.syntheticFactDetails ?? [])
    .filter((entry) => !after || compareTimeline(entry, after) > 0)
    .sort(compareTimeline);
  const formattedSyntheticFacts = syntheticFacts.slice(0, pageSize).map((entry) => {
    const publicDetail = toOperatingProjectionPublicDetail(
      entry.fact,
      entry.impact,
      context.cutoffAt.toISOString()
    );
    return {
      source: entry.source,
      occurredAt: entry.occurredAt,
      id: entry.id,
      item: {
        ...publicDetail,
        ...(context.numericProtocolVersion === 2
          ? {
              numericProtocolVersion: 1,
              amountYuan: businessAmountFromLegacyCents(entry.fact.amountCents),
              signedImpactYuan: businessAmountFromLegacyCents(publicDetail.signedImpactCents),
              amountState: publicDetail.signedImpactCents === null ? "unknown" : "known"
            }
          : {}),
        ...(includeExportMetadata
          ? {
              _export: {
                sourceType: entry.fact.sourceType,
                factKind: entry.fact.factKind,
                impactKind: entry.impact.impactKind,
                factAmountCents: entry.fact.amountCents.toString(),
                subjectLabels: entry.subjectLabels
              } satisfies ProjectionExportMetadata
            }
          : {})
      }
    };
  });
  const mergedSynthetic = [...refunds, ...formattedSyntheticFacts].sort(compareTimeline);
  const syntheticPageRows = mergedSynthetic.slice(0, pageSize);
  const syntheticHasMore =
    mergedSynthetic.length > pageSize ||
    syntheticRows.length > pageSize ||
    syntheticFacts.length > pageSize;
  const merged = mergeProjectionTimeline(
    { rows: facts, hasMore: factPage.nextPosition?.phase === "facts" },
    { rows: syntheticPageRows, hasMore: syntheticHasMore }, after, pageSize
  );
  return {
    items: merged.items.map((row) => row.item),
    nextPosition: merged.next ? { phase: "facts", occurredAt: merged.next.occurredAt, impactId: merged.next.id, source: merged.next.source }
      : riskFiltersEligible(context.scope.filters) ? { phase: "risks" } : null
  };
}

function riskFiltersEligible(filters: ProjectionFilters | undefined): boolean {
  return !(
    (filters?.sourceType && filters.sourceType !== CLEARING_SOURCE_TYPE) ||
    (filters?.costCategoryCode && filters.costCategoryCode !== CLEARING_COST_CATEGORY_CODE) ||
    filters?.companyEntityId ||
    filters?.counterpartyId
  );
}

function publicRiskDetailRows(
  projectId: string,
  project: { code: string; name: string } | undefined,
  risk: Pick<ProjectionRiskInput,
    "relationshipCompleteness" |
    "openPendingGrossCents" |
    "openCoveredCents" |
    "openUncoveredCents" |
    "continuedWithheldRetainedCents" |
    "coveredWithheldSources" |
    "items">,
  includeExportMetadata = false
): Array<Record<string, unknown>> {
  const summary = summarizeRisk(projectId, risk);
  const moneyKnown = summary.breakdownConsistent &&
    !["legacy_unmodeled", "integrity_conflict"].includes(risk.relationshipCompleteness) &&
    risk.openPendingGrossCents !== null &&
    risk.openCoveredCents !== null &&
    risk.openUncoveredCents !== null &&
    risk.continuedWithheldRetainedCents !== null;
  if (!moneyKnown) return [];
  const base = {
    projectCode: project?.code ?? "未知项目",
    projectName: project?.name ?? "未知项目",
    sourceTypeLabel: "施工企业清分",
    factKindLabel: "待核对关系",
    evidenceLevel: null,
    occurredAt: null,
    confirmedAt: null,
    confirmedAfterAsOf: false,
    directionLabel: "限制",
    costCategoryCode: CLEARING_COST_CATEGORY_CODE,
    fundPurpose: null
  };
  return [
    ...risk.items.map((item) => ({
      ...base,
      sourceBusinessCode: "待核对清分风险",
      impactKindLabel: "待核对未结金额",
      signedImpactCents: item.openAmountCents.toString(),
      reconciliationRisk: {
        openPendingGrossCents: item.openAmountCents.toString(),
        openCoveredCents: item.openCoveredCents.toString(),
        openUncoveredCents: item.openUncoveredCents.toString(),
        continuedWithheldRetainedCents: "0",
        statusLabel: riskStatusLabel(item.status)
      },
      ...(includeExportMetadata ? {
        _export: {
          sourceType: CLEARING_SOURCE_TYPE,
          factKind: "clearing_reconciliation_risk",
          impactKind: "clearing_open_reconciliation_risk",
          factAmountCents: item.openAmountCents.toString(),
          subjectLabels: []
        } satisfies ProjectionExportMetadata
      } : {})
    })),
    ...risk.coveredWithheldSources
      .filter((source) => source.continuedRetainedCents > 0n)
      .map((source) => ({
        ...base,
        sourceBusinessCode: "继续暂扣风险",
        impactKindLabel: "继续暂扣保留金额",
        signedImpactCents: source.continuedRetainedCents.toString(),
        reconciliationRisk: {
          openPendingGrossCents: null,
          openCoveredCents: source.openCoveredCents.toString(),
          openUncoveredCents: null,
          continuedWithheldRetainedCents: source.continuedRetainedCents.toString(),
          statusLabel: "继续暂扣"
        },
        ...(includeExportMetadata ? {
          _export: {
            sourceType: CLEARING_SOURCE_TYPE,
            factKind: "clearing_reconciliation_risk",
            impactKind: "clearing_continued_withheld_risk",
            factAmountCents: source.continuedRetainedCents.toString(),
            subjectLabels: []
          } satisfies ProjectionExportMetadata
        } : {})
      }))
  ];
}

function riskStatusLabel(value: ProjectionRiskInput["items"][number]["status"]): string {
  if (value === "open") return "待核对";
  if (value === "partially_resolved") return "部分已核定";
  if (value === "resolved") return "已核定";
  return "定义反向待纠正";
}
async function* operatingFactPages<Fact extends { id: string }>(
  projectIds: string[],
  cutoffAt: Date,
  readAt: Date,
  readPage: (args: Prisma.OperatingFactFindManyArgs & {
    where: Prisma.OperatingFactWhereInput;
  }) => Promise<Fact[]>
): AsyncGenerator<Fact[]> {
  for (const projectBatch of batches(projectIds, PROJECT_QUERY_BATCH_SIZE)) {
    let cursorId: string | undefined;
    for (;;) {
      const page = await readPage({
        where: {
          projectId: { in: projectBatch },
          status: "confirmed",
          ...(projectionPaymentDateCutoff(cutoffAt) > cutoffAt
            ? { OR: [{ occurredAt: { lte: cutoffAt } }, { sourceType: "payment_execution", occurredAt: { lte: projectionPaymentDateCutoff(cutoffAt) } }] }
            : { occurredAt: { lte: cutoffAt } }),
          confirmedAt: { lte: readAt },
          createdAt: { lte: readAt }
        },
        orderBy: { id: "asc" },
        take: OPERATING_FACT_BATCH_SIZE,
        ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {})
      });
      if (!page.length) break;
      yield page;
      if (page.length < OPERATING_FACT_BATCH_SIZE) break;
      cursorId = page.at(-1)!.id;
    }
  }
}

async function readSettlementDeduplication(
  tx: Prisma.TransactionClient,
  projectIds: string[],
  cutoffAt: Date,
  readAt: Date
) {
  const candidates = new SettlementProjectionCandidates();
  const pages = operatingFactPages(projectIds, cutoffAt, readAt, args =>
    tx.operatingFact.findMany({
      ...args,
      where: { ...args.where, sourceType: { in: [...SETTLEMENT_SOURCE_TYPES] } },
      select: { id: true, projectId: true, sourceType: true, sourceSnapshot: true, amountCents: true, amountYuan: true }
    })
  );
  for await (const page of pages) {
    for (const fact of page) candidates.add({ ...fact, amountYuan: fact.amountYuan?.toFixed(4) ?? null });
  }
  return candidates.resolve();
}

async function readOperatingFactsInBatches(
  tx: Prisma.TransactionClient,
  projectIds: string[],
  cutoffAt: Date,
  readAt: Date,
  consumer: {
    startFacts: (facts: StoredOperatingFact[]) => void;
    addImpacts: (impacts: StoredOperatingImpact[]) => void;
    finishFacts: () => void;
  }
): Promise<void> {
  const pages = operatingFactPages(projectIds, cutoffAt, readAt, args => tx.operatingFact.findMany(args));
  for await (const page of pages) {
    consumer.startFacts(page);
    for (const factBatch of batches(page.map((fact) => fact.id), DATABASE_IN_BATCH_SIZE)) {
      let impactCursorId: string | undefined;
      for (;;) {
        const impacts = await tx.operatingImpactEntry.findMany({
          where: { factId: { in: factBatch }, createdAt: { lte: readAt } },
          orderBy: { id: "asc" },
          take: OPERATING_IMPACT_BATCH_SIZE,
          ...(impactCursorId ? { cursor: { id: impactCursorId }, skip: 1 } : {})
        });
        consumer.addImpacts(impacts);
        if (impacts.length < OPERATING_IMPACT_BATCH_SIZE) break;
        impactCursorId = impacts.at(-1)!.id;
      }
    }
    consumer.finishFacts();
  }
}

const CONTRACT_COMMITMENT_V2_SOURCES = new Set<string>([
  "contract_version",
  CONTRACT_SIGNED_CHANGE_SOURCE_TYPE,
  "contract_economic_review"
]);

function projectCloseExactCentsRow<Row extends {
  sourceType: string; numericProtocolVersion: number; amountCents: bigint | null; amountYuan: Prisma.Decimal | null;
}>(row: Row): Row {
  if (row.numericProtocolVersion !== 2) return row;
  if (CONTRACT_COMMITMENT_V2_SOURCES.has(row.sourceType)) {
    if (row.amountCents !== null) {
      return { ...row, numericProtocolVersion: 1, amountYuan: null };
    }
    const amountYuan = row.amountYuan?.toFixed(4) ?? null;
    if (amountYuan === null) {
      return { ...row, numericProtocolVersion: 1, amountCents: 0n, amountYuan: null };
    }
    const match = /^(\d+)\.(\d{4})$/u.exec(amountYuan);
    if (!match) {
      throw new OwnerSettlementBelowCentForCloseError("合同参考金额");
    }
    const units = BigInt(`${match[1]}${match[2]}`);
    const roundedCents = (units + 50n) / 100n;
    return { ...row, numericProtocolVersion: 1, amountCents: roundedCents, amountYuan: null };
  }
  if (![
    "project_owner_settlement_entry",
    "expense_claim_approval",
    SIGNED_SETTLEMENT_SOURCE,
    CONTRACT_WORK_COMPLETION_SOURCE
  ].includes(row.sourceType)) return row;
  const amountYuan = row.amountYuan?.toFixed(4);
  if (row.amountCents !== null || !amountYuan || !/^\d+\.\d{2}00$/u.test(amountYuan)) {
    const label = row.sourceType === SIGNED_SETTLEMENT_SOURCE ? "已签结算"
      : row.sourceType === "expense_claim_approval" ? "报销成本"
      : row.sourceType === CONTRACT_WORK_COMPLETION_SOURCE ? "其他合同履约确认"
      : "业主结算";
    throw new OwnerSettlementBelowCentForCloseError(label);
  }
  return { ...row, numericProtocolVersion: 1, amountCents: BigInt(amountYuan.slice(0, -2).replace(".", "")), amountYuan: null };
}

function versionedProjectionFactFromStored(fact: ProjectionStoredFact, projectById: Map<string, { id: string; code: string; name: string }>, protocol: 1 | 2, costAttributionByFactId?: Map<string, { companyEntityVersionId: string; companyName: string }>, projectBorneExpenseClaimIds?: ReadonlySet<string>): ProjectionFactInput | ProjectionV2FactInput {
  if (fact.numericProtocolVersion !== 2) return projectionFactFromStored(fact, projectById, [], costAttributionByFactId, projectBorneExpenseClaimIds);
  if (protocol !== 2) throw new BadRequestException("此经营读取协议不能表达新版四位金额，请使用新版经营读取入口");
  if (fact.amountCents !== null) throw new BadRequestException("新版经营事实混用了旧分金额，请核对原资料");
  const project = projectById.get(fact.projectId);
  return { numericProtocolVersion: 2, amountCents: null, amountYuan: fact.amountYuan === null ? null : fact.amountYuan.toFixed(4),
    id: fact.id, projectId: fact.projectId, projectCode: project?.code ?? "未知项目", projectName: project?.name ?? "未知项目", sourceType: fact.sourceType, sourceBusinessId: fact.sourceBusinessId, sourceVersion: fact.sourceVersion, sourceBusinessCode: fact.sourceBusinessCode,
    occurredAt: fact.occurredAt.toISOString(), confirmedAt: fact.confirmedAt.toISOString(), affiliateBusinessPartyVersionId: fact.affiliateBusinessPartyVersionId, affiliateNameSnapshot: fact.affiliateNameSnapshot, factKind: fact.factKind, operatingLevel: fact.operatingLevel, evidenceLevel: fact.evidenceLevel, direction: fact.direction, sourceSnapshot: fact.sourceSnapshot, entryKind: fact.entryKind, adjustsFactId: fact.adjustsFactId,
    debtorSubject: fact.debtorSubjectKind && fact.debtorSubjectId ? { kind: fact.debtorSubjectKind, id: fact.debtorSubjectId } : null, creditorSubject: fact.creditorSubjectKind && fact.creditorSubjectId ? { kind: fact.creditorSubjectKind, id: fact.creditorSubjectId } : null, costBearingCompanySubject: costBearingSubject(fact, costAttributionByFactId, projectBorneExpenseClaimIds), actualPayerSubject: fact.actualPayerSubjectKind && fact.actualPayerSubjectId ? { kind: fact.actualPayerSubjectKind, id: fact.actualPayerSubjectId } : null, subjectReferences: projectionFactSubjectReferences(fact, projectBorneExpenseClaimIds), impacts: [] };
}
function versionedProjectionImpactFromStored(impact: StoredOperatingImpact, protocol: 1 | 2, projectBorneExpenseClaimIds?: ReadonlySet<string>): ProjectionFactInput["impacts"][number] | ProjectionV2ImpactInput {
  const clearProjectBorneCostSubject =
    impact.sourceType === "expense_claim_approval" &&
    impact.impactKind === "confirmed_cost" &&
    Boolean(projectBorneExpenseClaimIds?.has(impact.sourceBusinessId));
  if (impact.numericProtocolVersion !== 2) return projectionImpactFromStored(impact, clearProjectBorneCostSubject);
  if (protocol !== 2 || impact.amountCents !== null) throw new BadRequestException("此经营读取协议不能表达新版四位影响，请使用新版经营读取入口");
  return { numericProtocolVersion: 2, amountCents: null, amountYuan: impact.amountYuan === null ? null : impact.amountYuan.toFixed(4), id: impact.id, impactKind: impact.impactKind, direction: impact.direction, subjectRole: clearProjectBorneCostSubject ? null : impact.subjectRole, subjectKind: clearProjectBorneCostSubject ? null : impact.subjectKind, subjectId: clearProjectBorneCostSubject ? null : impact.subjectId, costCategoryCode: impact.costCategoryCode, fundPurpose: impact.fundPurpose, description: impact.description, impactSnapshot: impact.impactSnapshot };
}

function projectExpenseCashCostImpact(
  impact: ProjectionFactInput["impacts"][number] | ProjectionV2ImpactInput,
  sourceType: string,
  rows: ExpenseCashProjectionRow[] | undefined,
  companyEntityId?: string,
  companyEntityVersionIds?: Set<string> | null
) {
  if (!rows?.length) return impact;
  if (impact.impactKind !== "confirmed_cost" || impact.direction !== "increase" ||
      (impact.numericProtocolVersion === 2 && (sourceType !== "expense_claim_approval" || impact.amountYuan === null))) {
    throw new ConflictException("公共现金分摊没有对应的已确认原费用");
  }
  const slices = rows.flatMap(row => row.confirmedAttribution ? [row.confirmedAttribution] : []);
  const assigned = slices.reduce((sum, slice) => sum + slice.amountCents, 0n);
  const cash = rows.reduce((sum, row) => sum + row.cashAmountCents, 0n);
  const originalWholeCents = impact.numericProtocolVersion === 2
    ? BigInt(normalizeBusinessAmount(impact.amountYuan)!.replace(".", "")) / 100n
    : impact.amountCents;
  if (assigned > originalWholeCents || cash > originalWholeCents) {
    throw new ConflictException("公共现金归属金额超过原确认费用");
  }
  if (!companyEntityId || impact.subjectKind || !slices.length) {
    return { ...impact, costBearingSlices: slices, publicCashCostAmountCents: cash,
      cashAttributionNeedsReview: rows.some(row => row.attributionNeedsReview) };
  }
  const selected = rows.filter(row => {
    const version = row.confirmedAttribution?.companyEntityVersionId;
    return version && (version === companyEntityId || companyEntityVersionIds?.has(version));
  });
  if (!selected.length) return impact.numericProtocolVersion === 2 ? { ...impact, projectedCostYuan: null } : null;
  const selectedSlices = selected.map(row => row.confirmedAttribution!);
  const amountCents = selectedSlices.reduce((sum, slice) => sum + slice.amountCents, 0n);
  const selectedCash = selected.reduce((sum, row) => sum + row.cashAmountCents, 0n);
  const needsReview = selected.some(row => row.attributionNeedsReview);
  if (impact.numericProtocolVersion === 2) {
    return { ...impact, projectedCostYuan: businessAmountFromLegacyCents(amountCents), costBearingSlices: selectedSlices,
      publicCashCostAmountCents: selectedCash, cashAttributionNeedsReview: needsReview };
  }
  return {
    ...impact, amountCents, subjectKind: "participating_company", subjectId: selectedSlices[0].companyEntityVersionId,
    costBearingSlices: selectedSlices,
    cashAttributionNeedsReview: needsReview,
    publicCashCostAmountCents: selectedCash
  };
}

function projectionFactFromStored(
  fact: ProjectionStoredFact,
  projectById: Map<string, { id: string; code: string; name: string }>,
  impacts: StoredOperatingImpact[] = [],
  costAttributionByFactId?: Map<string, { companyEntityVersionId: string; companyName: string }>,
  projectBorneExpenseClaimIds?: ReadonlySet<string>
): ProjectionFactInput {
  const project = projectById.get(fact.projectId);
  return {
    id: fact.id,
    projectId: fact.projectId,
    projectCode: project?.code ?? "未知项目",
    projectName: project?.name ?? "未知项目",
    sourceType: fact.sourceType,
    sourceBusinessId: fact.sourceBusinessId,
    sourceVersion: fact.sourceVersion,
    sourceBusinessCode: fact.sourceBusinessCode,
    occurredAt: fact.occurredAt.toISOString(),
    confirmedAt: fact.confirmedAt.toISOString(),
    affiliateBusinessPartyVersionId: fact.affiliateBusinessPartyVersionId,
    affiliateNameSnapshot: fact.affiliateNameSnapshot,
    factKind: fact.factKind,
    operatingLevel: fact.operatingLevel,
    evidenceLevel: fact.evidenceLevel,
    amountCents: requireLegacyOperatingCents(fact),
    direction: fact.direction,
    sourceSnapshot: fact.sourceSnapshot,
    entryKind: fact.entryKind,
    adjustsFactId: fact.adjustsFactId,
    debtorSubject: fact.debtorSubjectKind && fact.debtorSubjectId ? { kind: fact.debtorSubjectKind, id: fact.debtorSubjectId } : null,
    creditorSubject: fact.creditorSubjectKind && fact.creditorSubjectId ? { kind: fact.creditorSubjectKind, id: fact.creditorSubjectId } : null,
    costBearingCompanySubject: costBearingSubject(fact, costAttributionByFactId, projectBorneExpenseClaimIds),
    actualPayerSubject: fact.actualPayerSubjectKind && fact.actualPayerSubjectId ? { kind: fact.actualPayerSubjectKind, id: fact.actualPayerSubjectId } : null,
    subjectReferences: projectionFactSubjectReferences(fact, projectBorneExpenseClaimIds),
    impacts: impacts.map((impact) => projectionImpactFromStored(
      impact,
      impact.sourceType === "expense_claim_approval" &&
        impact.impactKind === "confirmed_cost" &&
        Boolean(projectBorneExpenseClaimIds?.has(impact.sourceBusinessId))
    ))
  };
}

function projectionFactFromDetailStored(
  fact: DetailStoredFact,
  projectById: Map<string, { id: string; code: string; name: string }>,
  costAttributionByFactId?: Map<string, { companyEntityVersionId: string; companyName: string }>,
  projectBorneExpenseClaimIds?: ReadonlySet<string>
): ProjectionFactInput {
  return projectionFactFromStored({
    ...fact,
    sourceSnapshot: fact.sourceSnapshot ?? {},
    subjectSnapshot: fact.subjectSnapshot ?? {}
  }, projectById, [], costAttributionByFactId, projectBorneExpenseClaimIds);
}

function costBearingSubject(
  fact: {
    id?: string;
    sourceType?: string;
    sourceBusinessId?: string;
    factKind?: string;
    sourceSnapshot?: unknown;
    debtorSubjectKind?: string | null;
    debtorSubjectId?: string | null;
    costBearingCompanySubjectKind: string | null;
    costBearingCompanySubjectId: string | null;
    subjectSnapshot: unknown;
  },
  costAttributionByFactId?: Map<string, { companyEntityVersionId: string; companyName: string }>,
  projectBorneExpenseClaimIds?: ReadonlySet<string>
) {
  const attribution = costAttributionByFactId?.get(fact.id ?? "");
  if (
    fact.sourceType === "expense_claim_approval" &&
    fact.sourceBusinessId &&
    projectBorneExpenseClaimIds?.has(fact.sourceBusinessId)
  ) {
    return attribution
      ? {
          kind: "participating_company",
          id: attribution.companyEntityVersionId,
          name: attribution.companyName
        }
      : null;
  }
  if (fact.costBearingCompanySubjectKind && fact.costBearingCompanySubjectId) {
    return {
      kind: fact.costBearingCompanySubjectKind,
      id: fact.costBearingCompanySubjectId,
      name: projectionSubjectName(fact.subjectSnapshot, "costBearingCompany")
    };
  }
  if (attribution) {
    return {
      kind: "participating_company",
      id: attribution.companyEntityVersionId,
      name: attribution.companyName
    };
  }
  // #665 fix: for inside downstream settlements whose historical takeover / settlement fact
  // omitted explicit costBearingCompanySubject, derive the bearing company from debtorSubject
  // so inside-contract cash return offsets net cleanly against the same company instead of
  // splitting into "+X unattributed / -X company negative cost".
  if (
    fact.factKind === "downstream_settlement" &&
    fact.debtorSubjectKind === "participating_company" &&
    fact.debtorSubjectId &&
    fact.sourceType &&
    operatingContractRelationship(fact.sourceType, fact.sourceSnapshot) === "inside"
  ) {
    return {
      kind: "participating_company",
      id: fact.debtorSubjectId,
      name: projectionSubjectName(fact.subjectSnapshot, "debtor")
    };
  }
  return null;
}

function projectionReplacementTargetFromStored(
  fact: StoredOperatingFact,
  impacts: StoredOperatingImpact[]
): ProjectionFactInput {
  return {
    id: fact.id,
    projectId: fact.projectId,
    projectCode: "",
    projectName: "",
    sourceType: fact.sourceType,
    sourceBusinessId: fact.sourceBusinessId,
    sourceVersion: fact.sourceVersion,
    sourceBusinessCode: "",
    occurredAt: fact.occurredAt.toISOString(),
    confirmedAt: fact.confirmedAt.toISOString(),
    affiliateBusinessPartyVersionId: "",
    affiliateNameSnapshot: "",
    factKind: fact.factKind,
    operatingLevel: fact.operatingLevel,
    evidenceLevel: fact.evidenceLevel,
    amountCents: requireLegacyOperatingCents(fact),
    direction: fact.direction,
    sourceSnapshot: {},
    entryKind: fact.entryKind,
    adjustsFactId: fact.adjustsFactId,
    impacts: impacts.map((impact) => ({
      id: impact.id,
      impactKind: impact.impactKind,
      amountCents: requireLegacyOperatingCents(impact),
      direction: impact.direction
    }))
  };
}

function projectionImpactFromStored(
  impact: StoredOperatingImpact,
  clearCostBearingSubject = false
): ProjectionFactInput["impacts"][number] {
  return {
    id: impact.id,
    impactKind: impact.impactKind,
    amountCents: requireLegacyOperatingCents(impact),
    direction: impact.direction,
    subjectRole: clearCostBearingSubject ? null : impact.subjectRole,
    subjectKind: clearCostBearingSubject ? null : impact.subjectKind,
    subjectId: clearCostBearingSubject ? null : impact.subjectId,
    costCategoryCode: impact.costCategoryCode,
    fundPurpose: impact.fundPurpose,
    description: impact.description,
    impactSnapshot: impact.impactSnapshot
  };
}

function projectionImpactFromDetailStored(
  impact: DetailStoredImpact,
  clearCostBearingSubject = false
): ProjectionFactInput["impacts"][number] {
  return {
    id: impact.id,
    impactKind: impact.impactKind,
    amountCents: requireLegacyOperatingCents(impact),
    direction: impact.direction,
    subjectKind: clearCostBearingSubject ? null : impact.subjectKind,
    subjectId: clearCostBearingSubject ? null : impact.subjectId,
    costCategoryCode: impact.costCategoryCode,
    fundPurpose: impact.fundPurpose
  };
}

function batches<T>(values: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    result.push(values.slice(index, index + size));
  }
  return result;
}

async function collectInBatches<T, R>(
  values: readonly T[],
  size: number,
  read: (batch: T[]) => Promise<R[]>
): Promise<R[]> {
  const result: R[] = [];
  for (const batch of batches(values, size)) result.push(...await read(batch));
  return result;
}

async function collectInBatchesWithBudget<T, R>(
  values: readonly T[],
  size: number,
  maxRows: number,
  read: (batch: T[], remaining: number) => Promise<R[]>
): Promise<R[]> {
  const result: R[] = [];
  for (const batch of batches(values, size)) {
    const remaining = maxRows - result.length;
    const rows = await read(batch, remaining);
    if (rows.length > remaining) throw new ProjectionResourceBudgetExceededError();
    result.push(...rows);
  }
  return result;
}

export class OperatingProjectionReadLimiter {
  private readonly states = new Map<string, {
    active: number;
    startedAt: number[];
  }>();

  constructor(
    private readonly maxConcurrent = MAX_CONCURRENT_READS_PER_ACTOR,
    private readonly maxPerMinute = MAX_READS_PER_ACTOR_PER_MINUTE
  ) {}

  acquire(actorUserId: string, now = Date.now()): () => void {
    const cutoff = now - 60_000;
    let state = this.states.get(actorUserId);
    if (!state) {
      if (this.states.size >= 10_000) {
        for (const [userId, candidate] of this.states) {
          if (candidate.active === 0 && (candidate.startedAt.at(-1) ?? 0) <= cutoff) {
            this.states.delete(userId);
          }
        }
      }
      if (this.states.size >= 10_000) {
        throw new HttpException("经营汇总读取繁忙，请稍后重试", 429);
      }
      state = { active: 0, startedAt: [] };
      this.states.set(actorUserId, state);
    }
    state.startedAt = state.startedAt.filter((startedAt) => startedAt > cutoff);
    if (state.active >= this.maxConcurrent || state.startedAt.length >= this.maxPerMinute) {
      throw new HttpException("经营汇总读取过于频繁，请稍后重试", 429);
    }
    state.active += 1;
    state.startedAt.push(now);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      state!.active = Math.max(0, state!.active - 1);
    };
  }
}

function zeroClearingRisk(projectId: string): ProjectionRiskInput {
  return {
    projectId,
    relationshipCompleteness: "complete",
    openPendingGrossCents: 0n,
    openCoveredCents: 0n,
    openUncoveredCents: 0n,
    continuedWithheldRetainedCents: 0n,
    coveredWithheldSources: [],
    items: [],
    breakdownConsistent: true,
    riskItemCount: 0,
    riskItemGrossCents: 0n,
    retainedSourceCount: 0,
    retainedSourceCents: 0n
  };
}

function summarizeRisk(
  projectId: string,
  risk: Pick<ProjectionRiskInput,
    "relationshipCompleteness" |
    "openPendingGrossCents" |
    "openCoveredCents" |
    "openUncoveredCents" |
    "continuedWithheldRetainedCents" |
    "coveredWithheldSources" |
    "items">
): ProjectionRiskInput {
  const items = risk.items ?? [];
  const sources = risk.coveredWithheldSources ?? [];
  const itemTotals = items.reduce((totals, item) => ({
    gross: totals.gross + item.openAmountCents,
    covered: totals.covered + item.openCoveredCents,
    uncovered: totals.uncovered + item.openUncoveredCents,
    consistent: totals.consistent &&
      item.openAmountCents === item.openCoveredCents + item.openUncoveredCents
  }), { gross: 0n, covered: 0n, uncovered: 0n, consistent: true });
  const sourceCovered = sources.reduce((sum, source) => sum + source.openCoveredCents, 0n);
  const retained = sources.reduce((sum, source) => sum + source.continuedRetainedCents, 0n);
  const valuesKnown = risk.openPendingGrossCents !== null &&
    risk.openCoveredCents !== null &&
    risk.openUncoveredCents !== null &&
    risk.continuedWithheldRetainedCents !== null;
  const breakdownConsistent = valuesKnown
    ? itemTotals.consistent &&
      itemTotals.gross === risk.openPendingGrossCents &&
      itemTotals.covered === risk.openCoveredCents &&
      itemTotals.uncovered === risk.openUncoveredCents &&
      sourceCovered === risk.openCoveredCents &&
      retained === risk.continuedWithheldRetainedCents
    : items.length === 0 && sources.length === 0;
  const retainedSources = sources.filter((source) => source.continuedRetainedCents > 0n);
  return {
    projectId,
    relationshipCompleteness: risk.relationshipCompleteness,
    openPendingGrossCents: risk.openPendingGrossCents,
    openCoveredCents: risk.openCoveredCents,
    openUncoveredCents: risk.openUncoveredCents,
    continuedWithheldRetainedCents: risk.continuedWithheldRetainedCents,
    coveredWithheldSources: [],
    items: [],
    breakdownConsistent,
    riskItemCount: items.length,
    riskItemGrossCents: itemTotals.gross,
    retainedSourceCount: retainedSources.length,
    retainedSourceCents: retainedSources.reduce(
      (sum, source) => sum + source.continuedRetainedCents,
      0n
    )
  };
}

function mergeRiskSummary(
  left: ProjectionRiskInput,
  right: ProjectionRiskInput
): ProjectionRiskInput {
  const sumNullable = (a: bigint | null, b: bigint | null) =>
    a === null || b === null ? null : a + b;
  return {
    projectId: left.projectId,
    relationshipCompleteness: mergeRiskCompleteness(
      left.relationshipCompleteness,
      right.relationshipCompleteness
    ),
    openPendingGrossCents: sumNullable(
      left.openPendingGrossCents,
      right.openPendingGrossCents
    ),
    openCoveredCents: sumNullable(left.openCoveredCents, right.openCoveredCents),
    openUncoveredCents: sumNullable(left.openUncoveredCents, right.openUncoveredCents),
    continuedWithheldRetainedCents: sumNullable(
      left.continuedWithheldRetainedCents,
      right.continuedWithheldRetainedCents
    ),
    coveredWithheldSources: [],
    items: [],
    breakdownConsistent: (left.breakdownConsistent ?? false) &&
      (right.breakdownConsistent ?? false),
    riskItemCount: (left.riskItemCount ?? 0) + (right.riskItemCount ?? 0),
    riskItemGrossCents: (left.riskItemGrossCents ?? 0n) +
      (right.riskItemGrossCents ?? 0n),
    retainedSourceCount: (left.retainedSourceCount ?? 0) +
      (right.retainedSourceCount ?? 0),
    retainedSourceCents: (left.retainedSourceCents ?? 0n) +
      (right.retainedSourceCents ?? 0n)
  };
}

function mergeRiskCompleteness(
  left: ProjectionRiskInput["relationshipCompleteness"],
  right: ProjectionRiskInput["relationshipCompleteness"]
): ProjectionRiskInput["relationshipCompleteness"] {
  const order = ["complete", "coverage_incomplete", "legacy_unmodeled", "integrity_conflict"] as const;
  return order[Math.max(order.indexOf(left), order.indexOf(right))]!;
}

function canonicalAffiliateAssignments(assignments: Array<{
  id: string;
  projectId: string;
  businessPartyId: string;
  businessPartyVersionId: string;
  affiliateNameSnapshot?: string;
  affiliateCreditCodeSnapshot?: string | null;
  effectiveFrom?: Date;
  endedAt?: Date | null;
  createdAt?: Date;
}>) {
  return assignments.map((assignment) => ({
    ...assignment,
    effectiveFrom: dateFingerprintCoordinate(assignment.effectiveFrom),
    endedAt: dateFingerprintCoordinate(assignment.endedAt),
    createdAt: dateFingerprintCoordinate(assignment.createdAt)
  })).sort((left, right) => left.id.localeCompare(right.id));
}

function dateFingerprintCoordinate(value: Date | null | undefined): string | null {
  return value instanceof Date ? value.toISOString() : null;
}

function normalizeAsOfProjectionDetailQuery(
  input: AsOfProjectionDetailQuery
): AsOfProjectionQuery {
  if (!["project", "company", "projects"].includes(input.scopeKind)) {
    throw new BadRequestException("经营汇总范围必须是单项目、公司或多项目");
  }
  const projectIds = Array.isArray(input.projectIds)
    ? input.projectIds
    : input.projectIds
      ?.split(",")
      .map((value) => value.trim())
      .filter(Boolean);
  return {
    ...input,
    scopeKind: input.scopeKind as AsOfProjectionQuery["scopeKind"],
    projectIds
  };
}

function projectionDetailPageSize(value: number | string | undefined): number {
  if (typeof value === "string" && !/^(?:[1-9]|[1-9]\d|1\d\d|200)$/.test(value)) {
    throw new BadRequestException("经营汇总明细每页条数必须是 1 到 200 的十进制整数");
  }
  const pageSize = value === undefined ? 50 : Number(value);
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 200) {
    throw new BadRequestException("经营汇总明细每页条数必须是 1 到 200 的整数");
  }
  return pageSize;
}

function asOfProjectionInput(
  actorUserId: string,
  input: AsOfProjectionQuery
): {
  actorUserId: string;
  scope: Omit<ProjectionScopeInput, "projectIds"> & { projectIds?: string[] };
  numericProtocolVersion?: 1 | 2;
  asOf?: string;
} {
  if (input.numericProtocolVersion !== undefined && input.numericProtocolVersion !== 1 && input.numericProtocolVersion !== 2) throw new BadRequestException("经营读取金额协议不正确");
  if (input.scopeKind === "project") {
    return {
      actorUserId,
      ...(input.numericProtocolVersion === undefined ? {} : { numericProtocolVersion: input.numericProtocolVersion }),
      scope: {
        kind: "project",
        projectId: required(input.projectId, "项目标识不能为空"),
        filters: projectionFilters(input)
      },
      asOf: input.asOf
    };
  }
  if (input.scopeKind === "company") {
    const companyEntityId = required(input.companyEntityId, "公司主体标识不能为空");
    return {
      actorUserId,
      ...(input.numericProtocolVersion === undefined ? {} : { numericProtocolVersion: input.numericProtocolVersion }),
      scope: {
        kind: "company",
        companyEntityId,
        filters: { ...projectionFilters(input), companyEntityId }
      },
      asOf: input.asOf
    };
  }
  return {
    actorUserId,
    ...(input.numericProtocolVersion === undefined ? {} : { numericProtocolVersion: input.numericProtocolVersion }),
    scope: {
      kind: "projects",
      projectIds: input.projectIds,
      filters: projectionFilters(input)
    },
    asOf: input.asOf
  };
}

function projectionCursorRequestScope(
  scope: Omit<ProjectionScopeInput, "projectIds"> & { projectIds?: string[] }
): ProjectionScopeInput {
  return {
    ...scope,
    projectIds: scope.kind === "project"
      ? [required(scope.projectId, "项目标识不能为空")]
      : scope.kind === "projects"
        ? [...(scope.projectIds ?? [])].sort()
        : []
  };
}

function required(value: string | undefined, message: string): string {
  const normalized = value?.trim();
  if (!normalized) throw new BadRequestException(message);
  return normalized;
}

function projectionFilters(input: ProjectionFilters): ProjectionFilters {
  return Object.fromEntries(Object.entries({
    constructionEnterpriseId: input.constructionEnterpriseId?.trim(),
    companyEntityId: input.companyEntityId?.trim(),
    counterpartyId: input.counterpartyId?.trim(),
    costCategoryCode: input.costCategoryCode?.trim(),
    contractRelationship: input.contractRelationship,
    sourceType: input.sourceType?.trim()
  }).filter(([, value]) => Boolean(value)));
}

export function normalizeProjectionExportFilters(
  input: OperatingProjectionExportFilters,
  businessDate: string
): OperatingProjectionExportFilters {
  const result: OperatingProjectionExportFilters = {};
  for (const key of ["occurredFrom", "occurredTo"] as const) {
    const value = input[key];
    if (value === undefined) continue;
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw new BadRequestException("导出期间必须是 YYYY-MM-DD 日期");
    }
    // Validate the calendar independently of the query cutoff (from-only may yield no rows).
    projectionCutoff(value, new Date("9999-12-31T23:59:59.999Z"));
    result[key] = value;
  }
  if (result.occurredFrom && result.occurredTo && result.occurredFrom > result.occurredTo) {
    throw new BadRequestException("导出期间起日不得晚于止日");
  }
  if (result.occurredTo && result.occurredTo > businessDate) {
    throw new BadRequestException("导出期间止日不得晚于查询基准日");
  }
  if (input.rowStatus !== undefined) {
    if (typeof input.rowStatus !== "string" || !OPERATING_PROJECTION_ROW_STATUSES.includes(input.rowStatus)) {
      throw new BadRequestException("导出业务状态无效");
    }
    result.rowStatus = input.rowStatus;
  }
  return result;
}

function projectionCutoff(value: string | undefined, readAt: Date): Date {
  if (value === undefined) return readAt;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new BadRequestException("经营汇总日期必须是 YYYY-MM-DD");
  }
  const [year, month, day] = value.split("-").map(Number);
  const validation = new Date(Date.UTC(year!, month! - 1, day!));
  if (
    validation.getUTCFullYear() !== year ||
    validation.getUTCMonth() !== month! - 1 ||
    validation.getUTCDate() !== day
  ) {
    throw new BadRequestException("经营汇总日期不是有效日历日期");
  }
  const parsed = new Date(`${value}T23:59:59.999+08:00`);
  if (parsed.getTime() > readAt.getTime()) {
    const readBusinessDate = new Date(readAt.getTime() + 8 * 60 * 60 * 1_000)
      .toISOString()
      .slice(0, 10);
    if (value === readBusinessDate) return readAt;
    throw new BadRequestException("经营汇总日期不得晚于数据库读取时点");
  }
  return parsed;
}

function assertDetailResponseWithinBudget(response: unknown): void {
  if (Buffer.byteLength(JSON.stringify(response), "utf8") > MAX_DETAIL_RESPONSE_BYTES) {
    throw new PayloadTooLargeException("经营汇总明细响应超出 8 MiB 安全上限，请缩小每页条数或筛选范围");
  }
}

function projectionSubjectName(snapshot: unknown, role: string): string | null {
  const subject = jsonRecord(jsonRecord(snapshot)[role]);
  const name = typeof subject.name === "string" ? subject.name.trim() : "";
  return name || null;
}

export function projectionFactSubjectReferences(
  fact: {
  sourceType: string;
  sourceBusinessId: string;
  sourceSnapshot: unknown;
  debtorSubjectKind: string | null;
  debtorSubjectId: string | null;
  creditorSubjectKind: string | null;
  creditorSubjectId: string | null;
  approvedPayerSubjectKind: string | null;
  approvedPayerSubjectId: string | null;
  actualPayerSubjectKind: string | null;
  actualPayerSubjectId: string | null;
  payeeSubjectKind: string | null;
  payeeSubjectId: string | null;
  costBearingCompanySubjectKind: string | null;
  costBearingCompanySubjectId: string | null;
  subjectSnapshot: unknown;
},
  projectBorneExpenseClaimIds?: ReadonlySet<string>
) {
  const suppressCostBearingCompany =
    fact.sourceType === "expense_claim_approval" &&
    Boolean(fact.sourceBusinessId && projectBorneExpenseClaimIds?.has(fact.sourceBusinessId));
  const values = [
    [fact.debtorSubjectKind, fact.debtorSubjectId],
    [fact.creditorSubjectKind, fact.creditorSubjectId],
    [fact.approvedPayerSubjectKind, fact.approvedPayerSubjectId],
    [fact.actualPayerSubjectKind, fact.actualPayerSubjectId],
    [fact.payeeSubjectKind, fact.payeeSubjectId],
    ...(suppressCostBearingCompany ? [] : [[fact.costBearingCompanySubjectKind, fact.costBearingCompanySubjectId]])
  ];
  const direct = values
    .filter((value): value is [string, string] => Boolean(value[0] && value[1]))
    .map(([kind, id]) => ({ kind, id }));
  const snapshots = jsonRecord(fact.subjectSnapshot);
  const aliases = Object.entries(snapshots).flatMap(([key, value]) => {
    if (suppressCostBearingCompany && key === "costBearingCompany") return [];
    const snapshot = jsonRecord(value);
    const kind = typeof snapshot.kind === "string" ? snapshot.kind : null;
    if (!kind) return [];
    return [
      snapshot.id,
      snapshot.businessPartyId,
      snapshot.businessPartyVersionId,
      snapshot.companyEntityId,
      snapshot.companyEntityVersionId
    ].flatMap((id) => typeof id === "string" && id ? [{ kind, id }] : []);
  });
  const source = jsonRecord(fact.sourceSnapshot);
  const frozenCounterparty = fact.sourceType === "project_fund_dispute_entry" &&
    source.schema === "project_fund_dispute_entry/V1" &&
    source.entryId === fact.sourceBusinessId &&
    typeof source.counterpartyId === "string" && source.counterpartyId
      ? [{ kind: "counterparty", id: source.counterpartyId }]
      : [];
  return Array.from(
    new Map([...direct, ...aliases, ...frozenCounterparty]
      .map((value) => [`${value.kind}\u0000${value.id}`, value])).values()
  );
}

function jsonRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function paymentExecutionOutboundLoanOffsetCents(original: ProjectionFactInput): bigint {
  const source = jsonRecord(original.sourceSnapshot);
  const offset = jsonRecord(source.outboundLoanOffset);
  const parseNonNeg = (value: unknown): bigint | null =>
    typeof value === "string" && /^(0|[1-9]\d*)$/u.test(value) ? BigInt(value) : null;
  const rawOffset = parseNonNeg(offset.offsetAmountCents);
  const rawCash = parseNonNeg(offset.cashPaidCents);
  if (rawOffset === null && rawCash === null) return 0n;
  if (rawOffset !== null && rawCash !== null) {
    if (rawOffset + rawCash !== original.amountCents) {
      throw new ConflictException("原付款对外出借抵扣金额与实付现金不一致，请核对原付款记录");
    }
    return rawOffset;
  }
  const offsetCents = rawOffset ?? (original.amountCents - rawCash!);
  if (offsetCents < 0n || offsetCents > original.amountCents) {
    throw new ConflictException("原付款对外出借抵扣金额超出付款总额，请核对原付款记录");
  }
  return offsetCents;
}

type ProjectionCsvCell = string | { exactYuan: string };

const PURE_NEGATIVE_DECIMAL = /^-(?:0|[1-9]\d*)(?:\.\d+)?$/u;

function csvCell(value: ProjectionCsvCell): string {
  if (typeof value !== "string") return `"${value.exactYuan}"`;
  const formulaSafe =
    /^[=+\-@\t\r]/.test(value) && !PURE_NEGATIVE_DECIMAL.test(value)
      ? `'${value}`
      : value;
  return `"${formulaSafe.replaceAll('"', '""')}"`;
}

const EXPORT_KIND_FILE_NAMES: Record<OperatingProjectionExportKind, string> = {
  project_operating_ledger_detail: "项目经营台账明细",
  construction_enterprise_funds_reconciliation: "施工企业资金核对",
  company_project_funds_subledger: "公司项目资金分户账",
  receivable_payable_cashflow_detail: "应收应付现金流明细",
  takeover_coverage_evidence_gap: "历史接管覆盖与证据缺口"
};


function projectionExportCsvRow(
  item: Record<string, unknown>,
  exportKind: OperatingProjectionExportKind,
  filters: OperatingProjectionExportFilters
): ProjectionCsvCell[] | null {
  const metadata = jsonRecord(item._export) as Partial<ProjectionExportMetadata>;
  const sourceType = stringValue(metadata.sourceType);
  const factKind = stringValue(metadata.factKind);
  const impactKind = stringValue(metadata.impactKind);
  const evidenceLevel = stringValue(item.evidenceLevel);
  const matches = operatingProjectionExportMatches(exportKind, sourceType, factKind,
    impactKind, evidenceLevel);
  if (matches === null) {
    throw new ConflictException("经营汇总存在未识别的来源或业务记录，已拒绝导出");
  }
  if (!matches) return null;
  const risk = jsonRecord(item.reconciliationRisk);
  const rowStatus = item.confirmedAfterAsOf === true ? "retroactive_confirmation"
    : risk.statusLabel ? "pending_reconciliation" : "confirmed";
  if (filters.rowStatus && filters.rowStatus !== rowStatus) return null;
  if (filters.occurredFrom || filters.occurredTo) {
    const occurredAt = nullableStringValue(item.occurredAt);
    if (!occurredAt) return null;
    const time = new Date(occurredAt).getTime();
    if (!Number.isFinite(time)) throw new ConflictException("经营事实日期无效，已拒绝导出");
    if (filters.occurredFrom && time < new Date(`${filters.occurredFrom}T00:00:00.000+08:00`).getTime()) return null;
    if (filters.occurredTo && time > new Date(`${filters.occurredTo}T23:59:59.999+08:00`).getTime()) return null;
  }
  let amountYuan: string;
  let amountBasis: string;
  if(metadata.legacyContractAmountUnknown===true){
    if(metadata.sourceType!=="contract_version"||metadata.factKind!=="downstream_contract"||metadata.impactKind!=="contract_commitment_reference"||metadata.numericProtocolVersion===2||item.numericProtocolVersion!==1||item.sourceAmountCents!==metadata.factAmountCents||item.amountState!=="unknown"||item.signedImpactCents!==null||item.signedImpactYuan!==null)throw new ConflictException("原合同未知金额与冻结来源不一致，已拒绝导出");
    amountYuan="待确定";amountBasis="合同参考金额（待确定）";
  } else if (metadata.numericProtocolVersion === 2) {
    if (item.numericProtocolVersion !== 2 || metadata.factAmountCents !== null || item.signedImpactCents !== null) throw new ConflictException("新版经营导出混用了原分金额，请核对原资料");
    if (metadata.factAmountYuan === null) {
      if (item.amountState !== "unknown" || item.signedImpactYuan !== null) throw new ConflictException("合同参考金额未知状态与导出值不一致");
      amountYuan = "待确定";
    } else {
      if (item.amountState !== "known" || typeof metadata.factAmountYuan !== "string" || typeof item.signedImpactYuan !== "string") throw new ConflictException("经营金额缺少真实四位值，已拒绝导出");
      try { amountYuan = normalizeBusinessAmount(item.signedImpactYuan, { allowNegative: true })!; }
      catch { throw new ConflictException("经营金额超出可导出精度，请核对原资料"); }
    }
    amountBasis = "合同参考金额（四位元）";
    if (sourceType === SIGNED_SETTLEMENT_SOURCE) {
      if (impactKind === "confirmed_cost" && item.amountState === "known") {
        amountBasis = "正式成本（四位元）";
      } else if (impactKind === "receivable_increase" && item.amountState === "known") {
        amountBasis = "内部应收（四位元）";
      } else if (["payable_increase", "payable_decrease"].includes(impactKind) && /^-?\d+\.\d{2}00$/u.test(amountYuan)) {
        amountBasis = "正式事实";
      } else {
        throw new ConflictException("已签结算导出金额与经营影响不一致，请核对原资料");
      }
    } else if (sourceType === "expense_claim_approval") {
      if (impactKind === "confirmed_cost" && item.amountState === "known") {
        amountBasis = "正式成本（四位元）";
      } else if (impactKind === "payable_increase" && /^\d+\.\d{2}00$/u.test(amountYuan)) {
        amountYuan = amountYuan.slice(0, -2);
        amountBasis = "正式事实";
      } else {
        throw new ConflictException("报销导出金额与经营影响不一致，请核对原资料");
      }
    }
  } else {
  const signedImpactCents = nullableStringValue(item.signedImpactCents);
  const factAmountCents = stringValue(metadata.factAmountCents);
  const amountCents = signedImpactCents ?? (evidenceLevel === "C" ? factAmountCents : null);
    amountYuan = amountCents === null ? "不适用" : centsAsYuan(amountCents);
    amountBasis = evidenceLevel === "C"
    ? "C级证据缺口"
    : impactKind === "estimated_clearing_expense"
      ? "预计金额"
      : "正式事实";
  }
  const subjectLabels = Array.isArray(metadata.subjectLabels)
    ? metadata.subjectLabels.filter((value): value is string => typeof value === "string")
    : [];
  return [
    stringValue(item.projectCode),
    stringValue(item.projectName),
    stringValue(item.sourceTypeLabel),
    stringValue(item.sourceBusinessCode),
    stringValue(item.factKindLabel),
    stringValue(item.contractRelationshipLabel) || "非合同业务",
    evidenceLevel ?? "待核对",
    amountBasis,
    OPERATING_PROJECTION_ROW_STATUS_LABELS[rowStatus],
    nullableStringValue(item.occurredAt) ?? "",
    nullableStringValue(item.confirmedAt) ?? "",
    stringValue(item.impactKindLabel),
    stringValue(item.directionLabel),
    metadata.numericProtocolVersion === 2 && sourceType === SIGNED_SETTLEMENT_SOURCE ? { exactYuan: amountYuan } : amountYuan,
    projectionExportCostLabel(item.costCategoryCode),
    nullableStringValue(item.fundPurpose) ?? "",
    subjectLabels.join("；"),
    metadata.settlementPendingReconciliation ? "同一期次多来源结算待核对" : nullableStringValue(risk.statusLabel) ?? "",
    ["operating_takeover", "contract_takeover_historical_payment"].includes(sourceType)
      ? "是"
      : "否"
  ];
}

const EXTRA_EXPORT_COST_CATEGORY_LABELS: Readonly<Record<string, string>> = {
  bad_debt_loss: "坏账核销损失"
};

function projectionExportCostLabel(value: unknown): string {
  if (value === null || value === undefined || value === "") return "";
  if (typeof value !== "string") {
    throw new ConflictException("经营汇总存在未识别的成本分类，已拒绝导出");
  }
  if (Object.hasOwn(PRIMARY_COST_CATEGORY_LABELS, value)) {
    return PRIMARY_COST_CATEGORY_LABELS[value as keyof typeof PRIMARY_COST_CATEGORY_LABELS];
  }
  if (Object.hasOwn(EXTRA_EXPORT_COST_CATEGORY_LABELS, value)) {
    return EXTRA_EXPORT_COST_CATEGORY_LABELS[value];
  }
  throw new ConflictException("经营汇总存在未识别的成本分类，已拒绝导出");
}


function exportSubjectDisplayLabels(value: unknown): string[] {
  const roleLabels: Record<string, string> = {
    debtor: "债务主体",
    creditor: "债权主体",
    approvedPayer: "批准付款主体",
    actualPayer: "实际付款主体",
    payee: "收款主体",
    costBearingCompany: "成本承担公司",
    fundHolder: "资金持有主体"
  };
  const labels = Object.entries(jsonRecord(value)).flatMap(([role, snapshotValue]) => {
    const snapshot = jsonRecord(snapshotValue);
    const name = nullableStringValue(snapshot.name);
    return name ? [`${roleLabels[role] ?? "业务主体"}：${name}`] : [];
  });
  return Array.from(new Set(labels));
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function nullableStringValue(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

class BoundedProjectionCsvFile {
  private byteLength = 0;
  private handle: FileHandle | null;
  private disposed = false;

  private constructor(
    private readonly directory: string,
    private readonly path: string,
    handle: FileHandle
  ) {
    this.handle = handle;
  }

  static async create(headers: string[]): Promise<BoundedProjectionCsvFile> {
    const directory = await mkdtemp(join(tmpdir(), "jiangkong-pol108-export-"));
    const path = join(directory, "projection.csv");
    try {
      const handle = await open(path, "wx", 0o600);
      const file = new BoundedProjectionCsvFile(directory, path, handle);
      await file.writeChunk(`\uFEFF${headers.map(csvCell).join(",")}\n`);
      return file;
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
  }

  async writeRow(row: ProjectionCsvCell[]): Promise<void> {
    await this.writeChunk(`${row.map(csvCell).join(",")}\n`);
  }

  get totalBytes(): number {
    return this.byteLength;
  }

  async openReadStream() {
    if (!this.handle || this.disposed) throw new Error("经营汇总导出临时文件不可用");
    await this.handle.sync();
    await this.handle.close();
    this.handle = null;
    const stream = createReadStream(this.path);
    let cleaned = false;
    const cleanup = async () => {
      if (cleaned) return;
      cleaned = true;
      this.disposed = true;
      await rm(this.directory, { recursive: true, force: true });
    };
    stream.once("close", () => void cleanup());
    stream.once("error", () => void cleanup());
    return stream;
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    if (this.handle) {
      await this.handle.close();
      this.handle = null;
    }
    await rm(this.directory, { recursive: true, force: true });
  }

  private async writeChunk(chunk: string): Promise<void> {
    if (!this.handle || this.disposed) throw new Error("经营汇总导出临时文件不可用");
    const nextBytes = Buffer.byteLength(chunk, "utf8");
    if (this.byteLength + nextBytes > MAX_EXPORT_BYTES) {
      throw new PayloadTooLargeException("经营汇总导出文件超出 8 MiB 安全上限，请收窄项目或筛选范围");
    }
    await this.handle.write(chunk);
    this.byteLength += nextBytes;
  }
}

function centsAsYuan(cents: string): string {
  if (!/^-?(?:0|[1-9]\d*)$/.test(cents)) {
    throw new ConflictException("经营汇总存在无效金额，已拒绝导出");
  }
  const amount = BigInt(cents);
  const negative = amount < 0n;
  const absolute = negative ? -amount : amount;
  return `${negative ? "-" : ""}${absolute / 100n}.${(absolute % 100n).toString().padStart(2, "0")}`;
}
