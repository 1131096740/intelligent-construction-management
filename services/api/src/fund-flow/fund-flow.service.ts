import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Optional
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { canPerform } from "@jiangkong/shared-domain";
import { AuditService } from "../audit/audit.service";
import { DownloadAnomalyMonitorService } from "../security/download-anomaly-monitor.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import {
  buildLedgerWorkbook,
  shanghaiDateStamp,
  streamLedgerWorkbook,
  type LedgerExcelColumn,
  type StreamedLedgerWorkbook
} from "../core-flow/ledger-excel";
import { watermarkExportedExcelBuffer } from "../common/export-watermark";
import { resolveStreamLedgerWatermark } from "../core-flow/business-ledger-export";
import { PrismaService } from "../database/prisma.service";

/**
 * FND-23 资金流水读取模型。
 *
 * 行来自正式经营事实的现金影响分录（与经营总览同一事实源），不另建影子流水。
 * 到账/付款/转入/转出/退款按来源与事实类型分类；余额变化按持有主体逐笔滚动。
 * 权限：财务、财务主管、综合主管、总经理、董事长看全部可见项目；
 * 项目经理只看自己项目相关资金。导出与列表同一筛选与权限。
 */
export const FUND_FLOW_TYPES = [
  "receipt",
  "payment",
  "transfer_in",
  "transfer_out",
  "refund"
] as const;
export type FundFlowType = (typeof FUND_FLOW_TYPES)[number];

const CASH_IMPACT_KINDS = [
  "construction_enterprise_funds_increase",
  "construction_enterprise_funds_decrease",
  "company_project_funds_increase",
  "company_project_funds_decrease",
  "public_cash_funds_decrease"
] as const;

const TYPE_LABELS: Record<FundFlowType, string> = {
  receipt: "到账",
  payment: "付款",
  transfer_in: "转入",
  transfer_out: "转出",
  refund: "退款"
};

export interface FundFlowRow {
  [key: string]: unknown;
  id: string;
  factId: string;
  impactId: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  occurredAt: string;
  holderKind: string;
  holderId: string;
  holderName: string;
  direction: "in" | "out";
  directionLabel: "流入" | "流出";
  type: FundFlowType;
  typeLabel: string;
  amountCents: string;
  balanceAfterCents: string;
  sourceType: string;
  sourceTypeLabel: string;
  sourceBusinessCode: string;
  paymentRequestId?: string | null;
  targetPath?: string | null;
  description: string | null;
}

export interface FundFlowPage {
  rows: FundFlowRow[];
  summary: {
    inflowCents: string;
    outflowCents: string;
    refundCents: string;
    rowCount: number;
  };
  meta: { page: number; pageSize: number; total: number; totalPages: number };
  filters: {
    projectId: string | null;
    companyEntityId: string | null;
    dateFrom: string | null;
    dateTo: string | null;
    type: FundFlowType | null;
  };
}

const SOURCE_LABELS: Record<string, string> = {
  payment_execution: "合同付款",
  expense_claim_payment_execution: "费用报销付款",
  employee_project_loan_entry: "员工暂支/借款",
  spot_procurement_payment_execution: "零星材料付款",
  fund_execution: "资金执行",
  fund_movement: "资金调度",
  company_transfer_event: "公司互转",
  project_upstream_fund_fact: "施工企业资金",
  project_affiliate_payment_fact: "施工企业付款",
  spot_procurement_refund: "零星材料退款",
  payment_refund: "付款退款",
  owner_settlement: "业主结算",
  project_owner_settlement_entry: "业主结算登记"
};

function yuanNumber(cents: string): string {
  const value = BigInt(cents);
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const yuan = absolute / 100n;
  const fraction = (absolute % 100n).toString().padStart(2, "0");
  return `${negative ? "-" : ""}${yuan}.${fraction}`;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function resolveFundFlowPaymentRequestId(
  sourceType: string,
  paymentRequestId: string | null | undefined,
  sourceSnapshot?: unknown
): string | null {
  if (sourceType !== "payment_execution") return null;
  return text(paymentRequestId) ?? text(record(sourceSnapshot).paymentRequestId);
}

function resolveFundFlowTargetPath(
  sourceType: string,
  paymentRequestId: string | null
): string | null {
  if (sourceType === "payment_execution" && paymentRequestId) {
    return `/付款管理/${paymentRequestId}`;
  }
  return null;
}

function classify(
  fact: { sourceType: string; factKind: string },
  direction: "in" | "out"
): FundFlowType {
  if (
    fact.sourceType.includes("refund") ||
    fact.factKind.includes("refund")
  ) {
    return "refund";
  }
  if (
    fact.factKind === "fund_movement" ||
    ["company_transfer_event", "fund_movement", "project_upstream_fund_fact"].includes(
      fact.sourceType
    )
  ) {
    return direction === "in" ? "transfer_in" : "transfer_out";
  }
  return direction === "in" ? "receipt" : "payment";
}

function holderName(
  fact: {
    affiliateNameSnapshot: string;
    subjectSnapshot: unknown;
  },
  kind: string,
  id: string
): string {
  if (kind === "construction_enterprise") return fact.affiliateNameSnapshot;
  if (kind === "public_cash") return "公共现金";
  const snapshot = record(fact.subjectSnapshot);
  for (const role of ["actualPayer", "debtor", "creditor", "payee"]) {
    const subject = record(snapshot[role]);
    if (
      (subject.id === id || subject.companyEntityId === id || subject.companyEntityVersionId === id) &&
      text(subject.name)
    ) {
      return text(subject.name)!;
    }
  }
  return "公司资料待核对";
}

type FundFlowSqlRow = {
  factId: string;
  impactId: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  occurredAt: Date;
  holderKind: string;
  holderId: string;
  affiliateNameSnapshot: string;
  subjectSnapshot: unknown;
  direction: "in" | "out";
  flowType: FundFlowType;
  amountCents: string;
  balanceAfterCents: string;
  sourceType: string;
  sourceBusinessId?: string | null;
  paymentExecutionId?: string | null;
  sourceSnapshot?: unknown;
  paymentRequestId?: string | null;
  sourceBusinessCode: string;
  description: string | null;
};

type FundFlowKeysetCursor = {
  occurredAt: Date;
  factId: string;
  impactId: string;
};

function compareCodePoints(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** 财务/综合/领导看全部可见项目；项目经理只保留自己项目。 */
export function allowedFundFlowProjectIds(
  visibleProjectIds: readonly string[],
  rolesByProject: ReadonlyMap<string, readonly string[]>
): string[] {
  return visibleProjectIds.filter((projectId) =>
    canPerform("fund_flow.read", (rolesByProject.get(projectId) ?? []) as never)
  );
}

@Injectable()
export class FundFlowService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly visibility: ProjectVisibilityService,
    private readonly audit: AuditService,
    @Optional() private readonly downloadAnomalyMonitor?: DownloadAnomalyMonitorService
  ) {}

  async list(projectId: string | null, actor: string, raw: Record<string, unknown>) {
    const page = this.page(raw.page);
    const pageSize = this.pageSize(raw.pageSize);
    const resolved = await this.resolveAuthorizedQuery(projectId, actor, raw);
    if (this.canUseSqlPushdown()) {
      return this.listViaSqlPushdown(resolved, page, pageSize);
    }
    const filtered = await this.readFromResolved(resolved);
    const total = filtered.rows.length;
    const start = (page - 1) * pageSize;
    return {
      rows: filtered.rows.slice(start, start + pageSize),
      summary: filtered.summary,
      meta: {
        page,
        pageSize,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / pageSize)
      },
      filters: filtered.filters
    } satisfies FundFlowPage;
  }

  private exportColumns(): LedgerExcelColumn<FundFlowRow>[] {
    return [
      { header: "项目编号", key: "projectCode", required: true, width: 16 },
      { header: "项目名称", key: "projectName", required: true, width: 24 },
      { header: "发生时间", key: "occurredAt", required: true, width: 20 },
      { header: "资金主体", key: "holderName", required: true, width: 22 },
      { header: "方向", key: "directionLabel", required: true, width: 8 },
      { header: "类型", key: "typeLabel", required: true, width: 10 },
      { header: "金额（元）", key: "amountCents", required: true, width: 16, kind: "number", numFmt: "#,##0.00", total: "sum" },
      { header: "余额（元）", key: "balanceAfterCents", required: true, width: 16, kind: "number", numFmt: "#,##0.00" },
      { header: "来源", key: "sourceTypeLabel", required: true, width: 18 },
      { header: "业务编号", key: "sourceBusinessCode", required: true, width: 24 },
      { header: "说明", key: "description", width: 30 }
    ];
  }

  private queryWindowedBatchSql(
    baseCtes: Prisma.Sql,
    pagination:
      | { mode: "offset"; limit: number; offset: number }
      | { mode: "keyset"; limit: number; cursor: FundFlowKeysetCursor | null }
  ): Prisma.Sql {
    const keysetWhereSql =
      pagination.mode === "keyset" && pagination.cursor
        ? Prisma.sql`
          WHERE (
            w."occurredAt" < ${pagination.cursor.occurredAt}
            OR (
              w."occurredAt" = ${pagination.cursor.occurredAt}
              AND (
                w."factId" COLLATE "C" < ${pagination.cursor.factId}
                OR (
                  w."factId" COLLATE "C" = ${pagination.cursor.factId}
                  AND w."impactId" COLLATE "C" < ${pagination.cursor.impactId}
                )
              )
            )
          )
        `
        : Prisma.empty;
    const limitOffsetSql =
      pagination.mode === "offset"
        ? Prisma.sql`LIMIT ${pagination.limit} OFFSET ${pagination.offset}`
        : Prisma.sql`LIMIT ${pagination.limit}`;

    return Prisma.sql`
      ${baseCtes},
      windowed AS (
        SELECT
          "factId",
          "impactId",
          "projectId",
          "occurredAt",
          "holderKind",
          "holderId",
          "affiliateNameSnapshot",
          "subjectSnapshot",
          "direction",
          "flowType",
          "amountCents"::text AS "amountCents",
          SUM(CASE WHEN "direction" = 'in' THEN "amountCents" ELSE -"amountCents" END)
            OVER (
              PARTITION BY "holderKind", "holderId"
              ORDER BY "occurredAt" ASC, "factId" COLLATE "C" ASC, "impactId" COLLATE "C" ASC
            )::text AS "balanceAfterCents",
          "sourceType",
          "sourceBusinessId",
          "paymentExecutionId",
          "sourceSnapshot",
          "sourceBusinessCode",
          "description"
        FROM filtered
      )
      SELECT
        w."factId",
        w."impactId",
        w."projectId",
        COALESCE(p."code", '') AS "projectCode",
        COALESCE(p."name", '项目资料待核对') AS "projectName",
        w."occurredAt",
        w."holderKind",
        w."holderId",
        w."affiliateNameSnapshot",
        w."subjectSnapshot",
        w."direction",
        w."flowType",
        w."amountCents",
        w."balanceAfterCents",
        w."sourceType",
        w."sourceBusinessId",
        w."paymentExecutionId",
        w."sourceSnapshot",
        pe."paymentRequestId" AS "paymentRequestId",
        w."sourceBusinessCode",
        w."description"
      FROM windowed w
      LEFT JOIN "Project" p ON p."id" = w."projectId"
      LEFT JOIN "PaymentExecution" pe
        ON w."sourceType" = 'payment_execution'
       AND pe."id" = COALESCE(w."paymentExecutionId", w."sourceBusinessId")
      ${keysetWhereSql}
      ORDER BY w."occurredAt" DESC, w."factId" COLLATE "C" DESC, w."impactId" COLLATE "C" DESC
      ${limitOffsetSql}
    `;
  }

  private async openSqlExportSnapshot(
    resolved: Awaited<ReturnType<FundFlowService["resolveAuthorizedQuery"]>>,
    signal?: AbortSignal,
    batchSize = 500
  ): Promise<{
    rowCount: number;
    rows: AsyncGenerator<FundFlowRow>;
    close: () => Promise<void>;
  }> {
    const baseCtes = this.buildSqlPushdownBaseCtes(resolved);
    let closed = Boolean(signal?.aborted);
    let txFinished = false;
    let countSettled = false;
    let resolveCount!: (count: number) => void;
    let rejectCount!: (error: unknown) => void;
    const countPromise = new Promise<number>((resolve, reject) => {
      resolveCount = resolve;
      rejectCount = reject;
    });

    let pendingPull: {
      resolve: (batch: FundFlowSqlRow[]) => void;
      reject: (error: unknown) => void;
    } | null = null;
    let wakeTx: (() => void) | null = null;
    const notifyTx = () => {
      const fn = wakeTx;
      wakeTx = null;
      fn?.();
    };
    const onAbort = () => {
      closed = true;
      if (pendingPull) {
        const pull = pendingPull;
        pendingPull = null;
        pull.resolve([]);
      }
      notifyTx();
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const txPromise = this.prisma
      .$transaction(
        async (tx) => {
          if (typeof tx.$executeRawUnsafe === "function") {
            await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
          }
          const queryClient = typeof tx.$queryRaw === "function" ? tx : this.prisma;
          const countRows = await queryClient.$queryRaw<Array<{ rowCount: number | bigint }>>(
            Prisma.sql`
              ${baseCtes}
              SELECT COUNT(*)::int AS "rowCount" FROM filtered
            `
          );
          const totalCount = Number(countRows[0]?.rowCount ?? 0);
          countSettled = true;
          resolveCount(totalCount);

          if (totalCount === 0 || closed || signal?.aborted) {
            return;
          }

          let cursor: FundFlowKeysetCursor | null = null;
          for (;;) {
            while (!pendingPull && !closed && !signal?.aborted) {
              await new Promise<void>((resolve) => {
                wakeTx = resolve;
              });
            }
            if (closed || signal?.aborted) {
              break;
            }
            const pull = pendingPull;
            pendingPull = null;
            if (!pull) continue;

            try {
              const batch: FundFlowSqlRow[] = await queryClient.$queryRaw<FundFlowSqlRow[]>(
                this.queryWindowedBatchSql(baseCtes, {
                  mode: "keyset",
                  limit: batchSize,
                  cursor
                })
              );
              pull.resolve(batch);

              if (batch.length < batchSize) {
                break;
              }
              const last = batch[batch.length - 1]!;
              cursor = {
                occurredAt:
                  last.occurredAt instanceof Date
                    ? last.occurredAt
                    : new Date(last.occurredAt),
                factId: last.factId,
                impactId: last.impactId
              };
            } catch (queryError) {
              pull.reject(queryError);
              throw queryError;
            }
          }
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
          maxWait: 10_000,
          timeout: 60_000
        }
      )
      .catch((error) => {
        if (!countSettled) {
          countSettled = true;
          rejectCount(error);
        }
        if (pendingPull) {
          const pull = pendingPull;
          pendingPull = null;
          pull.reject(error);
        }
      })
      .finally(() => {
        txFinished = true;
        signal?.removeEventListener("abort", onAbort);
        if (pendingPull) {
          const pull = pendingPull;
          pendingPull = null;
          pull.resolve([]);
        }
      });

    const close = async () => {
      closed = true;
      if (pendingPull) {
        const pull = pendingPull;
        pendingPull = null;
        pull.resolve([]);
      }
      notifyTx();
      await txPromise;
    };

    const rowCount = await countPromise;

    const requestNextBatch = (): Promise<FundFlowSqlRow[]> => {
      if (closed || txFinished || signal?.aborted) {
        return Promise.resolve([]);
      }
      return new Promise<FundFlowSqlRow[]>((resolve, reject) => {
        pendingPull = { resolve, reject };
        notifyTx();
      });
    };

    const rows = (async function* (self: FundFlowService): AsyncGenerator<FundFlowRow> {
      try {
        if (rowCount === 0) return;
        for (;;) {
          const batch = await requestNextBatch();
          if (!batch.length) break;
          for (const rawRow of batch) {
            const mapped = self.mapSqlRowToFundFlowRow(rawRow);
            yield {
              ...mapped,
              amountCents: yuanNumber(mapped.amountCents),
              balanceAfterCents: yuanNumber(mapped.balanceAfterCents)
            };
          }
          if (batch.length < batchSize) break;
        }
      } finally {
        await close();
      }
    })(this);

    return { rowCount, rows, close };
  }

  async exportStream(
    projectId: string | null,
    actor: string,
    raw: Record<string, unknown>,
    options: { signal?: AbortSignal } = {}
  ): Promise<{ file: StreamedLedgerWorkbook["file"]; fileName: string; done: StreamedLedgerWorkbook["done"] }> {
    const resolved = await this.resolveAuthorizedQuery(projectId, actor, raw);
    let rowCount: number;
    let rowsIterable: Iterable<FundFlowRow> | AsyncIterable<FundFlowRow>;
    let closeSnapshot: (() => Promise<void>) | null = null;

    if (this.canUseSqlPushdown()) {
      const snapshot = await this.openSqlExportSnapshot(resolved, options.signal);
      rowCount = snapshot.rowCount;
      rowsIterable = snapshot.rows;
      closeSnapshot = snapshot.close;
    } else {
      const filtered = await this.readFromResolved(resolved);
      rowCount = filtered.rows.length;
      rowsIterable = filtered.rows.map((row) => ({
        ...row,
        amountCents: yuanNumber(row.amountCents),
        balanceAfterCents: yuanNumber(row.balanceAfterCents)
      }));
    }

    try {
      await this.audit.record(this.prisma, {
        actorUserId: actor,
        action: "fund_flow.export",
        businessType: "fund_flow",
        businessId: projectId,
        metadata: {
          rowCount,
          type: resolved.filters.type
        }
      });
      await this.downloadAnomalyMonitor
        ?.recordDownloadAndInspect({
          actorUserId: actor,
          fileCount: 1,
          totalBytes: Math.max(4096, rowCount * 256),
          source: "ledger_export",
          targetLabel: `资金流水（${rowCount} 行）`
        })
        .catch(() => undefined);

      const watermark = await resolveStreamLedgerWatermark(this.prisma, actor);
      const streamed = await streamLedgerWorkbook({
        signal: options.signal,
        watermark,
        sheets: [
          {
            sheetName: "资金流水",
            columns: this.exportColumns(),
            rows: rowsIterable,
            totals: { label: "合计", note: "按当前筛选的全部可见流水" }
          }
        ]
      });

      const done = closeSnapshot
        ? streamed.done.finally(() => closeSnapshot?.())
        : streamed.done;
      // Attach a no-op rejection handler on the derived promise so mid-stream export
      // errors never trigger Node 20 UnhandledPromiseRejection when callers only pipe file.
      done.catch(() => undefined);

      return {
        file: streamed.file,
        fileName: `资金流水_${shanghaiDateStamp()}.xlsx`,
        done
      };
    } catch (error) {
      if (closeSnapshot) {
        await closeSnapshot();
      }
      throw error;
    }
  }

  async export(projectId: string | null, actor: string, raw: Record<string, unknown>) {
    const filtered = await this.read(projectId, actor, raw);
    const exportRows = filtered.rows.map((row) => ({
      ...row,
      amountCents: yuanNumber(row.amountCents),
      balanceAfterCents: yuanNumber(row.balanceAfterCents)
    }));
    const rawBuffer = await buildLedgerWorkbook({
      sheetName: "资金流水",
      columns: this.exportColumns(),
      rows: exportRows,
      totals: { label: "合计", note: "按当前筛选的全部可见流水" }
    });
    const buffer = await watermarkExportedExcelBuffer(this.prisma, actor, rawBuffer);
    await this.audit.record(this.prisma, {
      actorUserId: actor,
      action: "fund_flow.export",
      businessType: "fund_flow",
      businessId: projectId,
      metadata: {
        rowCount: filtered.rows.length,
        type: filtered.filters.type
      }
    });
    await this.downloadAnomalyMonitor
      ?.recordDownloadAndInspect({
        actorUserId: actor,
        fileCount: 1,
        totalBytes: buffer.length,
        source: "ledger_export",
        targetLabel: `资金流水（${filtered.rows.length} 行）`
      })
      .catch(() => undefined);
    return {
      buffer,
      fileName: `资金流水_${shanghaiDateStamp()}.xlsx`
    };
  }

  private canUseSqlPushdown(): boolean {
    return (
      typeof this.prisma.$queryRaw === "function" &&
      typeof (this.prisma.operatingFact as unknown as { aggregate?: unknown })?.aggregate === "function"
    );
  }

  private async resolveAuthorizedQuery(
    projectId: string | null,
    actor: string,
    raw: Record<string, unknown>
  ) {
    const filters = this.filters(raw);
    if (filters.projectId && projectId && filters.projectId !== projectId) {
      throw new BadRequestException("项目筛选不一致");
    }
    const selectedProjectId = projectId ?? filters.projectId;
    const allowedProjectIds = await this.prisma.$transaction(async (tx) => {
      const visible = await this.visibility.visibleProjectIdsInTransaction(tx, actor);
      if (!visible.length) throw new ForbiddenException("当前账号没有可见项目");
      const roles = await this.visibility.effectiveRoleKeysByProjectInTransaction(
        tx,
        actor,
        visible
      );
      return allowedFundFlowProjectIds(visible, roles);
    });
    if (selectedProjectId && !allowedProjectIds.includes(selectedProjectId)) {
      throw new ForbiddenException("无权读取该项目资金流水");
    }
    const projectIds = selectedProjectId ? [selectedProjectId] : allowedProjectIds;
    if (!projectIds.length) throw new ForbiddenException("当前岗位无权读取资金流水");
    return {
      selectedProjectId,
      projectIds,
      filters
    };
  }

  private buildSqlPushdownBaseCtes(resolved: {
    projectIds: readonly string[];
    filters: {
      companyEntityId: string | null;
      from: string | null;
      to: string | null;
      type: FundFlowType | null;
    };
  }) {
    const { projectIds, filters } = resolved;
    const dateFromSql = filters.from
      ? Prisma.sql`AND f."occurredAt" >= ${this.dayStart(filters.from)}`
      : Prisma.empty;
    const dateToSql = filters.to
      ? Prisma.sql`AND f."occurredAt" < ${this.dayEnd(filters.to)}`
      : Prisma.empty;
    const companyFilterSql = filters.companyEntityId
      ? Prisma.sql`AND i."subjectKind" = 'participating_company' AND i."subjectId" = ${filters.companyEntityId}`
      : Prisma.empty;
    const typeFilterSql = filters.type
      ? Prisma.sql`WHERE "flowType" = ${filters.type}`
      : Prisma.empty;

    return Prisma.sql`
      WITH classified AS (
        SELECT
          f."id" AS "factId",
          i."id" AS "impactId",
          f."projectId" AS "projectId",
          f."occurredAt" AS "occurredAt",
          i."subjectKind" AS "holderKind",
          i."subjectId" AS "holderId",
          f."affiliateNameSnapshot" AS "affiliateNameSnapshot",
          f."subjectSnapshot" AS "subjectSnapshot",
          CASE WHEN i."direction" = 'increase' THEN 'in' ELSE 'out' END AS "direction",
          CASE
            WHEN POSITION('refund' IN f."sourceType") > 0 OR POSITION('refund' IN f."factKind") > 0 THEN 'refund'
            WHEN f."factKind" = 'fund_movement'
              OR f."sourceType" IN ('company_transfer_event', 'fund_movement', 'project_upstream_fund_fact')
              THEN CASE WHEN i."direction" = 'increase' THEN 'transfer_in' ELSE 'transfer_out' END
            ELSE CASE WHEN i."direction" = 'increase' THEN 'receipt' ELSE 'payment' END
          END AS "flowType",
          COALESCE(i."amountCents", 0)::bigint AS "amountCents",
          f."sourceType" AS "sourceType",
          f."sourceBusinessId" AS "sourceBusinessId",
          f."paymentExecutionId" AS "paymentExecutionId",
          f."sourceSnapshot" AS "sourceSnapshot",
          f."sourceBusinessCode" AS "sourceBusinessCode",
          i."description" AS "description"
        FROM "OperatingImpactEntry" i
        INNER JOIN "OperatingFact" f ON f."id" = i."factId"
        WHERE f."projectId" IN (${Prisma.join(projectIds)})
          AND f."status" = 'confirmed'
          AND f."evidenceLevel" <> 'C'
          AND i."impactKind" IN (${Prisma.join([...CASH_IMPACT_KINDS])})
          AND NULLIF(i."subjectKind", '') IS NOT NULL
          AND NULLIF(i."subjectId", '') IS NOT NULL
          AND COALESCE(i."amountCents", 0) <> 0
          ${dateFromSql}
          ${dateToSql}
          ${companyFilterSql}
      ),
      filtered AS (
        SELECT * FROM classified
        ${typeFilterSql}
      )
    `;
  }

  private mapSqlRowToFundFlowRow(row: {
    factId: string;
    impactId: string;
    projectId: string;
    projectCode: string;
    projectName: string;
    occurredAt: Date | string;
    holderKind: string;
    holderId: string;
    affiliateNameSnapshot: string;
    subjectSnapshot: unknown;
    direction: "in" | "out";
    flowType: FundFlowType;
    amountCents: string;
    balanceAfterCents: string;
    sourceType: string;
    sourceBusinessId?: string | null;
    paymentExecutionId?: string | null;
    sourceSnapshot?: unknown;
    paymentRequestId?: string | null;
    sourceBusinessCode: string;
    description: string | null;
  }): FundFlowRow {
    const occurredAtIso =
      row.occurredAt instanceof Date
        ? row.occurredAt.toISOString()
        : new Date(row.occurredAt).toISOString();
    const paymentRequestId = resolveFundFlowPaymentRequestId(
      row.sourceType,
      row.paymentRequestId,
      row.sourceSnapshot
    );
    const targetPath = resolveFundFlowTargetPath(row.sourceType, paymentRequestId);
    return {
      id: `${row.factId}:${row.impactId}`,
      factId: row.factId,
      impactId: row.impactId,
      projectId: row.projectId,
      projectCode: row.projectCode ?? "",
      projectName: row.projectName || "项目资料待核对",
      occurredAt: occurredAtIso,
      holderKind: row.holderKind,
      holderId: row.holderId,
      holderName: holderName(
        {
          affiliateNameSnapshot: row.affiliateNameSnapshot,
          subjectSnapshot: row.subjectSnapshot
        },
        row.holderKind,
        row.holderId
      ),
      direction: row.direction,
      directionLabel: row.direction === "in" ? "流入" : "流出",
      type: row.flowType,
      typeLabel: TYPE_LABELS[row.flowType],
      amountCents: BigInt(row.amountCents).toString(),
      balanceAfterCents: BigInt(row.balanceAfterCents).toString(),
      sourceType: row.sourceType,
      sourceTypeLabel: SOURCE_LABELS[row.sourceType] ?? "其他资金事实",
      sourceBusinessCode: row.sourceBusinessCode,
      paymentRequestId,
      targetPath,
      description: row.description ?? null
    };
  }

  private async listViaSqlPushdown(
    resolved: Awaited<ReturnType<FundFlowService["resolveAuthorizedQuery"]>>,
    page: number,
    pageSize: number
  ): Promise<FundFlowPage> {
    const baseCtes = this.buildSqlPushdownBaseCtes(resolved);
    const offset = (page - 1) * pageSize;

    const { summaryRow, pageRows } = await this.prisma.$transaction(
      async (tx) => {
        if (typeof tx.$executeRawUnsafe === "function") {
          await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
        }
        const queryClient = typeof tx.$queryRaw === "function" ? tx : this.prisma;
        const summaryRows = await queryClient.$queryRaw<
          Array<{
            inflowCents: string;
            outflowCents: string;
            refundCents: string;
            rowCount: number | bigint;
          }>
        >(Prisma.sql`
          ${baseCtes}
          SELECT
            COALESCE(SUM(CASE WHEN "direction" = 'in' AND "flowType" <> 'refund' THEN "amountCents" ELSE 0 END), 0)::text AS "inflowCents",
            COALESCE(SUM(CASE WHEN "direction" = 'out' AND "flowType" <> 'refund' THEN "amountCents" ELSE 0 END), 0)::text AS "outflowCents",
            COALESCE(SUM(CASE WHEN "flowType" = 'refund' THEN "amountCents" ELSE 0 END), 0)::text AS "refundCents",
            COUNT(*)::int AS "rowCount"
          FROM filtered
        `);
        const rows = await queryClient.$queryRaw<FundFlowSqlRow[]>(
          this.queryWindowedBatchSql(baseCtes, {
            mode: "offset",
            limit: pageSize,
            offset
          })
        );
        return { summaryRow: summaryRows[0], pageRows: rows };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );

    const total = Number(summaryRow?.rowCount ?? 0);
    return {
      rows: pageRows.map((row) => this.mapSqlRowToFundFlowRow(row)),
      summary: {
        inflowCents: BigInt(summaryRow?.inflowCents ?? "0").toString(),
        outflowCents: BigInt(summaryRow?.outflowCents ?? "0").toString(),
        refundCents: BigInt(summaryRow?.refundCents ?? "0").toString(),
        rowCount: total
      },
      meta: {
        page,
        pageSize,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / pageSize)
      },
      filters: {
        projectId: resolved.selectedProjectId,
        companyEntityId: resolved.filters.companyEntityId,
        dateFrom: resolved.filters.from,
        dateTo: resolved.filters.to,
        type: resolved.filters.type
      }
    };
  }

  private async read(
    projectId: string | null,
    actor: string,
    raw: Record<string, unknown>
  ) {
    const resolved = await this.resolveAuthorizedQuery(projectId, actor, raw);
    return this.readFromResolved(resolved);
  }

  private async readFromResolved(
    resolved: Awaited<ReturnType<FundFlowService["resolveAuthorizedQuery"]>>
  ) {
    const { selectedProjectId, projectIds, filters } = resolved;
    const facts = await this.prisma.operatingFact.findMany({
      where: {
        projectId: { in: projectIds },
        status: "confirmed",
        evidenceLevel: { not: "C" },
        impacts: {
          some: { impactKind: { in: [...CASH_IMPACT_KINDS] } }
        },
        ...(filters.from || filters.to
          ? {
              occurredAt: {
                ...(filters.from ? { gte: this.dayStart(filters.from) } : {}),
                ...(filters.to ? { lt: this.dayEnd(filters.to) } : {})
              }
            }
          : {})
      },
      select: {
        id: true,
        projectId: true,
        sourceType: true,
        sourceBusinessId: true,
        paymentExecutionId: true,
        sourceSnapshot: true,
        sourceBusinessCode: true,
        factKind: true,
        occurredAt: true,
        affiliateNameSnapshot: true,
        subjectSnapshot: true,
        impacts: {
          where: { impactKind: { in: [...CASH_IMPACT_KINDS] } },
          orderBy: { id: "asc" },
          select: {
            id: true,
            impactKind: true,
            amountCents: true,
            direction: true,
            subjectKind: true,
            subjectId: true,
            description: true
          }
        }
      },
      orderBy: [{ occurredAt: "asc" }, { id: "asc" }]
    });
    const projects = await this.prisma.project.findMany({
      where: { id: { in: projectIds } },
      select: { id: true, code: true, name: true }
    });
    const projectById = new Map(projects.map((project) => [project.id, project]));
    const paymentExecutionIds = [
      ...new Set(
        facts
          .filter((fact) => fact.sourceType === "payment_execution")
          .map((fact) => text(fact.paymentExecutionId) ?? text(fact.sourceBusinessId))
          .filter((id): id is string => Boolean(id))
      )
    ];
    const paymentExecutions =
      paymentExecutionIds.length && typeof this.prisma.paymentExecution?.findMany === "function"
        ? await this.prisma.paymentExecution.findMany({
            where: { id: { in: paymentExecutionIds } },
            select: { id: true, paymentRequestId: true }
          })
        : [];
    const paymentRequestIdByExecutionId = new Map(
      paymentExecutions.map((execution) => [execution.id, execution.paymentRequestId])
    );
    const balances = new Map<string, bigint>();
    const rows: FundFlowRow[] = [];
    const orderedFacts = [...facts].sort(
      (left, right) =>
        left.occurredAt.getTime() - right.occurredAt.getTime() ||
        compareCodePoints(left.id, right.id)
    );
    for (const fact of orderedFacts) {
      const project = projectById.get(fact.projectId);
      const orderedImpacts = [...fact.impacts].sort((left, right) =>
        compareCodePoints(left.id, right.id)
      );
      for (const impact of orderedImpacts) {
        const kind = impact.subjectKind;
        const holderId = impact.subjectId;
        if (!kind || !holderId) continue;
        if (
          filters.companyEntityId &&
          !(
            kind === "participating_company" &&
            holderId === filters.companyEntityId
          )
        ) {
          continue;
        }
        const increase = impact.direction === "increase";
        const amount = impact.amountCents ?? 0n;
        if (amount === 0n) continue;
        const direction: "in" | "out" = increase ? "in" : "out";
        const type = classify(fact, direction);
        if (filters.type && filters.type !== type) continue;
        const holderKey = `${kind}\u0000${holderId}`;
        const balance =
          (balances.get(holderKey) ?? 0n) + (increase ? amount : -amount);
        balances.set(holderKey, balance);
        const executionLookupId = text(fact.paymentExecutionId) ?? text(fact.sourceBusinessId);
        const paymentRequestId = resolveFundFlowPaymentRequestId(
          fact.sourceType,
          executionLookupId ? paymentRequestIdByExecutionId.get(executionLookupId) : null,
          fact.sourceSnapshot
        );
        const targetPath = resolveFundFlowTargetPath(fact.sourceType, paymentRequestId);
        rows.push({
          id: `${fact.id}:${impact.id}`,
          factId: fact.id,
          impactId: impact.id,
          projectId: fact.projectId,
          projectCode: project?.code ?? "",
          projectName: project?.name ?? "项目资料待核对",
          occurredAt: fact.occurredAt.toISOString(),
          holderKind: kind,
          holderId,
          holderName: holderName(
            {
              affiliateNameSnapshot: fact.affiliateNameSnapshot,
              subjectSnapshot: fact.subjectSnapshot
            },
            kind,
            holderId
          ),
          direction,
          directionLabel: direction === "in" ? "流入" : "流出",
          type,
          typeLabel: TYPE_LABELS[type],
          amountCents: amount.toString(),
          balanceAfterCents: balance.toString(),
          sourceType: fact.sourceType,
          sourceTypeLabel: SOURCE_LABELS[fact.sourceType] ?? "其他资金事实",
          sourceBusinessCode: fact.sourceBusinessCode,
          paymentRequestId,
          targetPath,
          description: impact.description ?? null
        });
      }
    }
    rows.sort(
      (left, right) =>
        compareCodePoints(right.occurredAt, left.occurredAt) ||
        compareCodePoints(right.factId, left.factId) ||
        compareCodePoints(right.impactId, left.impactId)
    );
    const inflow = rows
      .filter((row) => row.direction === "in" && row.type !== "refund")
      .reduce((sum, row) => sum + BigInt(row.amountCents), 0n);
    const outflow = rows
      .filter((row) => row.direction === "out" && row.type !== "refund")
      .reduce((sum, row) => sum + BigInt(row.amountCents), 0n);
    const refund = rows
      .filter((row) => row.type === "refund")
      .reduce((sum, row) => sum + BigInt(row.amountCents), 0n);
    return {
      rows,
      summary: {
        inflowCents: inflow.toString(),
        outflowCents: outflow.toString(),
        refundCents: refund.toString(),
        rowCount: rows.length
      },
      filters: {
        projectId: selectedProjectId,
        companyEntityId: filters.companyEntityId,
        dateFrom: filters.from,
        dateTo: filters.to,
        type: filters.type
      }
    };
  }

  private filters(raw: Record<string, unknown>) {
    const type = text(raw.type);
    if (type && !(FUND_FLOW_TYPES as readonly string[]).includes(type)) {
      throw new BadRequestException("资金流水类型不正确");
    }
    const from = text(raw.dateFrom);
    const to = text(raw.dateTo);
    for (const [label, value] of [["开始日期", from], ["结束日期", to]] as const) {
      if (value && !/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
        throw new BadRequestException(`${label}须为 YYYY-MM-DD`);
      }
    }
    return {
      projectId: text(raw.projectId),
      companyEntityId: text(raw.companyEntityId),
      from,
      to,
      type: type as FundFlowType | null
    };
  }

  private dayStart(date: string) {
    return new Date(`${date}T00:00:00+08:00`);
  }

  private dayEnd(date: string) {
    const end = new Date(`${date}T00:00:00+08:00`);
    end.setUTCDate(end.getUTCDate() + 1);
    return end;
  }

  private page(value: unknown) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 1;
  }

  private pageSize(value: unknown) {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) return 100;
    return Math.min(parsed, 500);
  }
}
