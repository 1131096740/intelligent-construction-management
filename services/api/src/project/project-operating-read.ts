import { mergeContractDrilldown } from "./project-operating-drilldown";
import { readProjectOwnerBalance } from "./project-owner-balance";
import { BadRequestException, NotFoundException, PayloadTooLargeException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { timingSafeEqual } from "node:crypto";
import { moneyCentsToApi } from "../money/decimal-money";
import {
  listConstructionEnterprisePaid,
  readConstructionEnterprisePaid
} from "./project-construction-enterprise-paid";
import { type ProjectUpstreamFundFactCursorPosition } from "./project-upstream-fund-fact-cursor";
import { type ProjectDependencies } from "./project-common";
import { toUpstreamFundFactReadModel } from "./project-upstream-fund";

const DEFAULT_UPSTREAM_FUND_FACT_PAGE_SIZE = 50;

const MAX_UPSTREAM_FUND_FACT_PAGE_SIZE = 200;

const MAX_UPSTREAM_FUND_FACT_RESPONSE_BYTES = 8 * 1024 * 1024;

const PROJECT_READ_TRANSACTION_TIMEOUT_MS = 30_000;

const PROJECT_READ_TRANSACTION_MAX_WAIT_MS = 5_000;

const PROJECT_READ_STATEMENT_TIMEOUT_MS = 15_000;

const UPSTREAM_FUND_FACT_SNAPSHOT_DOMAIN = "project-upstream-fund-fact-snapshot/V2";

type UpstreamFundFactSnapshot = {
  snapshotRowCount: string;
  snapshotStateFingerprint: string;
};

export function upstreamFundFactSnapshotQuery(projectId: string, readAt: Date): Prisma.Sql {
  return Prisma.sql`
    WITH row_digests AS NOT MATERIALIZED (
      SELECT encode(
        digest(convert_to(to_jsonb(fact)::text, 'UTF8'), 'sha256'),
        'hex'
      ) AS "rowDigest"
      FROM "ProjectUpstreamFundFact" AS fact
      WHERE fact."projectId" = ${projectId}
        AND fact."createdAt" <= ${readAt}
    ), snapshot AS (
      SELECT
        COUNT(*)::bigint AS "rowCount",
        COALESCE(
          bit_xor(('x' || substring("rowDigest" FROM 1 FOR 16))::bit(64)),
          B'0'::bit(64)
        ) AS "lane0",
        COALESCE(
          bit_xor(('x' || substring("rowDigest" FROM 17 FOR 16))::bit(64)),
          B'0'::bit(64)
        ) AS "lane1",
        COALESCE(
          bit_xor(('x' || substring("rowDigest" FROM 33 FOR 16))::bit(64)),
          B'0'::bit(64)
        ) AS "lane2",
        COALESCE(
          bit_xor(('x' || substring("rowDigest" FROM 49 FOR 16))::bit(64)),
          B'0'::bit(64)
        ) AS "lane3"
      FROM row_digests
    )
    SELECT
      snapshot."rowCount"::text AS "snapshotRowCount",
      encode(digest(
        convert_to(${UPSTREAM_FUND_FACT_SNAPSHOT_DOMAIN}, 'UTF8') || decode('00', 'hex') ||
        convert_to(snapshot."rowCount"::text, 'UTF8') || decode('00', 'hex') ||
        convert_to(snapshot."lane0"::text, 'UTF8') || decode('00', 'hex') ||
        convert_to(snapshot."lane1"::text, 'UTF8') || decode('00', 'hex') ||
        convert_to(snapshot."lane2"::text, 'UTF8') || decode('00', 'hex') ||
        convert_to(snapshot."lane3"::text, 'UTF8'),
        'sha256'
      ), 'hex') AS "snapshotStateFingerprint"
    FROM snapshot
  `;
}

async function readUpstreamFundFactSnapshot(
  tx: Prisma.TransactionClient,
  projectId: string,
  readAt: Date
): Promise<UpstreamFundFactSnapshot> {
  const snapshot = (await tx.$queryRaw<UpstreamFundFactSnapshot[]>(
    upstreamFundFactSnapshotQuery(projectId, readAt)
  ))[0];
  if (
    !snapshot ||
    !/^(?:0|[1-9][0-9]*)$/u.test(snapshot.snapshotRowCount) ||
    !/^[0-9a-f]{64}$/u.test(snapshot.snapshotStateFingerprint)
  ) {
    throw new BadRequestException("数据库未返回有效的上游资金明细快照");
  }
  return snapshot;
}

function sameUpstreamFundFactFingerprint(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, "hex");
  const rightBytes = Buffer.from(right, "hex");
  return leftBytes.length === 32 &&
    rightBytes.length === 32 &&
    timingSafeEqual(leftBytes, rightBytes);
}

function upstreamFundFactCursorWhere(
  position: ProjectUpstreamFundFactCursorPosition
): Prisma.ProjectUpstreamFundFactWhereInput {
  const occurredAt = new Date(position.occurredAt);
  const createdAt = new Date(position.createdAt);
  return {
    OR: [
      { occurredAt: { lt: occurredAt } },
      { occurredAt, createdAt: { lt: createdAt } },
      { occurredAt, createdAt, id: { gt: position.id } }
    ]
  };
}

function upstreamFundFactCursorPredicate(
  position: ProjectUpstreamFundFactCursorPosition
): Prisma.Sql {
  const occurredAt = new Date(position.occurredAt);
  const createdAt = new Date(position.createdAt);
  return Prisma.sql`(
    fact."occurredAt" < ${occurredAt}
    OR (fact."occurredAt" = ${occurredAt} AND fact."createdAt" < ${createdAt})
    OR (
      fact."occurredAt" = ${occurredAt}
      AND fact."createdAt" = ${createdAt}
      AND fact.id > ${position.id}
    )
  )`;
}

export async function getOperatingFundsOverview(deps: Pick<ProjectDependencies, "operatingProjection">, projectId: string, actorUserId: string) {
  if (!deps.operatingProjection) {
    throw new Error("经营投影服务未完成装配");
  }
  const { projection, additional, canExportDetail } =
    await deps.operatingProjection.readProjectCompatibilitySnapshot(
      actorUserId,
      { projectId },
      async (tx, _projectIds, context) => {
        const [
          project,
          writtenCount,
          oralCount,
          contracts,
          settlements,
          payments,
          ownerBalance,
          constructionEnterprisePaid,
          contractRows,
          affiliateContractRows,
          companyContractRows,
          paymentRequestRows
        ] = await Promise.all([
            tx.project.findFirst({
              where: { id: projectId, isActive: true },
              select: { id: true, code: true, name: true }
            }),
            tx.projectUpstreamFundFact.count({
              where: { projectId, basisType: "written" }
            }),
            tx.projectUpstreamFundFact.count({
              where: { projectId, basisType: "oral" }
            }),
            tx.contract.count({ where: { projectId, voidedAt: null } }),
            tx.settlement.count({ where: { projectId } }),
            tx.paymentRequest.count({ where: { projectId } }),
            context.moneyComplete ? readProjectOwnerBalance(tx, projectId, context.cutoffAt, context.readAt) : null,
            readConstructionEnterprisePaid(tx, projectId),
            tx.contract.findMany({
              where: { projectId, voidedAt: null },
              select: { id: true, code: true, name: true }
            }),
            tx.projectAffiliateContractFact.findMany({
              where: { projectId, status: "confirmed" },
              select: { ledgerId: true, externalContractReference: true }
            }),
            tx.projectAffiliateCompanyContract.findMany({
              where: { projectId, status: "confirmed" },
              select: { id: true, contractName: true }
            }),
            tx.paymentRequest.findMany({
              where: { projectId },
              select: {
                contractId: true,
                status: true,
                requestedAmountCents: true,
                approvedAmountCents: true,
                paidAmountCents: true
              }
            })
          ]);
        return {
          project,
          writtenCount,
          oralCount,
          contracts,
          settlements,
          payments,
          ownerBalance,
          constructionEnterprisePaid,
          contractDrilldownContracts: contractRows,
          contractDrilldownAffiliateContracts: affiliateContractRows,
          contractDrilldownCompanyContracts: companyContractRows,
          contractDrilldownPaymentRequests: paymentRequestRows
        };
      }
    );
  const {
    project,
    writtenCount,
    oralCount,
    contracts,
    settlements,
    payments,
    ownerBalance,
    constructionEnterprisePaid,
    contractDrilldownContracts,
    contractDrilldownAffiliateContracts,
    contractDrilldownCompanyContracts,
    contractDrilldownPaymentRequests
  } = additional;
  const constructionEnterprisePaidSummary = {
    paidCents: moneyCentsToApi(constructionEnterprisePaid.summary.paidCents),
    downstreamCents: moneyCentsToApi(
      constructionEnterprisePaid.summary.downstreamCents
    ),
    remittanceCents: moneyCentsToApi(
      constructionEnterprisePaid.summary.remittanceCents
    ),
    overpaidCents: moneyCentsToApi(
      constructionEnterprisePaid.summary.overpaidCents
    ),
    // 与 #418「项目对外支付」成对定义、口径不同，禁止相加。
    externalPaymentMetric: "project_external_payment" as const
  };
  if (!project) {
    throw new NotFoundException("项目不存在或已停用，请刷新后重试");
  }
  const compatibilityGap =
    "旧经营总览仅保留导航兼容；正式金额统一取自经营投影，待审批金额不再用业务表二次拼装。";
  return {
    projectionAsOf: projection.asOf,
    projectionIntegrity: projection.integrity,
    project,
    cash: {
      actualReceiptsCents: null,
      legacyReceiptsCents: null,
      affiliateRemittanceCents: null,
      supplierRefundsCents: null,
      availableFundsCents: projection.distribution.cashCeilingCents,
      actualPaidCents: projection.actualFunds.confirmedProjectOutflowsCents,
      approvalPendingOccupancyCents: null,
      approvedPendingPaymentCents: null,
      financeRecordedOutflowCents: null
    },
    business: {
      effectiveContractAmountCents:
        projection.commitments.contractCommitmentCents,
      effectiveSettlementAmountCents: null,
      payableSettlementAmountCents: null,
      operatingIncomeCents: projection.operating.confirmedIncomeCents,
      operatingIncomeYuan: projection.operating.confirmedIncomeYuan,
      affiliateDownstreamPaymentCents:
        constructionEnterprisePaidSummary.downstreamCents,
      // OPS-12 成对口径：施工企业已付与项目对外支付定义不同，禁止相加。
      constructionEnterprisePaidCents:
        projection.actualFunds.constructionEnterprisePaidCents,
      projectExternalPaidCents: projection.actualFunds.projectExternalPaidCents,
      operatingCostCents: projection.operating.confirmedCostCents,
      operatingCostYuan: projection.operating.confirmedCostYuan,
      grossProfitCents: projection.profitAndLoss.currentOperatingProfitCents,
      grossProfitYuan: projection.profitAndLoss.currentOperatingProfitYuan
    },
    ownerBalance,
    constructionEnterprisePaid: constructionEnterprisePaidSummary,
    contractDrilldown: mergeContractDrilldown({
      projectionRows: projection.contractDrilldown ?? [],
      contracts: contractDrilldownContracts,
      affiliateContracts: contractDrilldownAffiliateContracts,
      companyContracts: contractDrilldownCompanyContracts,
      paymentRequests: contractDrilldownPaymentRequests
    }),
    upstreamFunds: {
      ownerPaymentCents: null,
      affiliateRemittanceCents: null,
      affiliateDeductionCents: null,
      unreconciledReceiptDifferenceCents:
        projection.restrictions.openUncoveredReconciliationCents,
      writtenCount,
      oralCount
    },
    counts: { contracts, settlements, payments },
    dataGaps: [
      compatibilityGap,
      ...projection.integrity.notices,
      ...(projection.evidence.gapFactCount > 0
        ? [`存在 ${projection.evidence.gapFactCount} 条 C 级历史资料缺口，未进入正式金额。`]
        : [])
    ],
    operatingProjection: projection,
    canExportOperatingProjection: canExportDetail
  };
}

export async function listUpstreamFundFacts(
  deps: Pick<ProjectDependencies, "operatingProjection" | "prisma" | "upstreamFundFactCursor">,
  projectId: string,
  actorUserId: string,
  input: { cursor?: string; pageSize?: number } = {}
) {
  const pageSize = input.pageSize ?? DEFAULT_UPSTREAM_FUND_FACT_PAGE_SIZE;
  if (
    !Number.isInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > MAX_UPSTREAM_FUND_FACT_PAGE_SIZE
  ) {
    throw new BadRequestException("上游资金明细每页条数必须是 1 到 200 的整数");
  }
  if (!deps.operatingProjection) {
    throw new Error("经营投影服务未完成装配");
  }
  const releaseReadSlot = deps.operatingProjection.acquireCompatibilityReadSlot(actorUserId);
  try {
    const cursor = input.cursor
      ? deps.upstreamFundFactCursor.read(input.cursor, {
          actorUserId,
          projectId,
          pageSize
        })
      : null;
    return await deps.prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
      const databaseReadAt = (await tx.$queryRaw<Array<{ readAt: Date }>>(Prisma.sql`
          SELECT CURRENT_TIMESTAMP AS "readAt",
            set_config('statement_timeout', ${String(PROJECT_READ_STATEMENT_TIMEOUT_MS)}, true)
        `))[0]?.readAt;
      if (!databaseReadAt) {
        throw new BadRequestException("数据库未返回上游资金明细读取时点");
      }
      const readAt = cursor ? new Date(cursor.readAt) : databaseReadAt;
      if (readAt.getTime() > databaseReadAt.getTime()) {
        throw new BadRequestException("上游资金明细游标读取时点晚于当前数据库时点");
      }
      const project = await tx.project.findFirst({
        where: { id: projectId, isActive: true },
        select: { id: true }
      });
      if (!project) {
        throw new NotFoundException("项目不存在或已停用，请刷新后重试");
      }
      const snapshot = await readUpstreamFundFactSnapshot(tx, projectId, readAt);
      if (
        cursor &&
        (
          cursor.snapshotRowCount !== snapshot.snapshotRowCount ||
          !sameUpstreamFundFactFingerprint(
            cursor.snapshotStateFingerprint,
            snapshot.snapshotStateFingerprint
          )
        )
      ) {
        throw new BadRequestException("上游资金明细快照已变化，请刷新后重新读取");
      }
      const position = cursor?.position;
      const cursorWhere = position ? upstreamFundFactCursorWhere(position) : undefined;
      const cursorPredicate = position
        ? upstreamFundFactCursorPredicate(position)
        : Prisma.sql`TRUE`;
      const preflightRows = await tx.$queryRaw<Array<{
        id: string;
        logicalBytes: bigint;
      }>>(Prisma.sql`
          SELECT fact.id,
            GREATEST(
              pg_column_size(fact),
              octet_length(to_jsonb(fact)::text)
            )::bigint AS "logicalBytes"
          FROM "ProjectUpstreamFundFact" AS fact
          WHERE fact."projectId" = ${projectId}
            AND fact."createdAt" <= ${readAt}
            AND ${cursorPredicate}
          ORDER BY fact."occurredAt" DESC, fact."createdAt" DESC, fact.id ASC
          LIMIT ${pageSize + 1}
        `);
      const preflightBytes = preflightRows.reduce(
        (total, row) => total + row.logicalBytes,
        0n
      );
      if (preflightBytes > BigInt(MAX_UPSTREAM_FUND_FACT_RESPONSE_BYTES)) {
        throw new PayloadTooLargeException(
          "上游资金明细单页超出安全预算，请联系管理员处理异常大字段"
        );
      }
      const rows = await tx.projectUpstreamFundFact.findMany({
        where: {
          projectId,
          createdAt: { lte: readAt },
          ...(cursorWhere ? { AND: [cursorWhere] } : {})
        },
        orderBy: [
          { occurredAt: "desc" },
          { createdAt: "desc" },
          { id: "asc" }
        ],
        take: pageSize + 1
      });
      const pageRows = rows.slice(0, pageSize);
      const last = pageRows.at(-1);
      const nextCursor = rows.length > pageSize && last
        ? deps.upstreamFundFactCursor.issue({
            actorUserId,
            projectId,
            pageSize,
            readAt: readAt.toISOString(),
            snapshotRowCount: snapshot.snapshotRowCount,
            snapshotStateFingerprint: snapshot.snapshotStateFingerprint,
            position: {
              occurredAt: last.occurredAt.toISOString(),
              createdAt: last.createdAt.toISOString(),
              id: last.id
            }
          })
        : null;
      const response = {
        items: pageRows.map((fact) => toUpstreamFundFactReadModel(fact)),
        page: { pageSize, readAt: readAt.toISOString(), nextCursor }
      };
      if (
        Buffer.byteLength(JSON.stringify(response), "utf8") >
        MAX_UPSTREAM_FUND_FACT_RESPONSE_BYTES
      ) {
        throw new PayloadTooLargeException(
          "上游资金明细单页响应超出安全预算，请联系管理员处理异常大字段"
        );
      }
      return response;
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      maxWait: PROJECT_READ_TRANSACTION_MAX_WAIT_MS,
      timeout: PROJECT_READ_TRANSACTION_TIMEOUT_MS
    });
  } finally {
    releaseReadSlot();
  }
}

export async function listConstructionEnterprisePaidFacts(
  deps: Pick<ProjectDependencies, "prisma">,
  projectId: string,
  input: { cursor?: string; pageSize?: number } = {}
) {
  const project = await deps.prisma.project.findFirst({
    where: { id: projectId, isActive: true },
    select: { id: true }
  });
  if (!project) {
    throw new NotFoundException("项目不存在或已停用，请刷新后重试");
  }
  const page = await listConstructionEnterprisePaid(deps.prisma, projectId, {
    cursor: input.cursor,
    pageSize: input.pageSize
  });
  return {
    projectId,
    items: page.items.map((item) => ({
      id: item.id,
      sourceType: item.sourceType,
      kind: item.kind,
      counterpartyName: item.counterpartyName,
      occurredAt: item.occurredAt.toISOString(),
      amountCents: moneyCentsToApi(
        item.effectDirection === "decrease" ? -item.amountCents : item.amountCents
      ),
      direction: item.effectDirection,
      settlementLedgerId: item.settlementLedgerId,
      paymentKind: item.paymentKind ?? null,
      overpaidCents: moneyCentsToApi(item.ledgerOverpaidCents)
    })),
    summary: {
      paidCents: moneyCentsToApi(page.summary.paidCents),
      downstreamCents: moneyCentsToApi(page.summary.downstreamCents),
      remittanceCents: moneyCentsToApi(page.summary.remittanceCents),
      overpaidCents: moneyCentsToApi(page.summary.overpaidCents)
    },
    nextCursor: page.nextCursor
  };
}

export async function getUpstreamFundReferenceOptions(deps: Pick<ProjectDependencies, "prisma">, projectId: string) {
  const project = await deps.prisma.project.findFirst({
    where: { id: projectId, isActive: true },
    select: { id: true }
  });
  if (!project) {
    throw new NotFoundException("项目不存在或已停用，请刷新后重试");
  }
  const [
    affiliateCompanyContracts,
    affiliateSettlements,
    invoices,
    upstreamSettlements,
    affiliatePaymentRequests
  ] = await Promise.all([
      deps.prisma.projectAffiliateCompanyContract.findMany({
        where: { projectId, status: "confirmed" },
        select: {
          id: true,
          contractReference: true,
          contractName: true,
          companyEntityId: true,
          companyEntityNameSnapshot: true
        },
        orderBy: [{ signedAt: "desc" }, { id: "asc" }]
      }),
      deps.prisma.projectAffiliateSettlementFact.findMany({
        where: {
          projectId,
          status: "confirmed",
          affiliateCompanyContractId: { not: null }
        },
        select: {
          id: true,
          ledgerId: true,
          affiliateCompanyContractId: true,
          periodLabel: true,
          counterpartyName: true,
          effectDirection: true,
          amountCents: true
        },
        orderBy: [{ settledAt: "desc" }, { id: "asc" }]
      }),
      deps.prisma.invoiceRecord.findMany({
        where: { projectId, status: "active", invalidatedAt: null },
        select: {
          id: true,
          invoiceCode: true,
          invoiceNumber: true,
          externalIdentifier: true,
          issueDate: true,
          sellerName: true,
          buyerName: true,
          totalAmountCents: true
        },
        orderBy: [{ issueDate: "desc" }, { id: "asc" }]
      }),
      deps.prisma.projectUpstreamSettlement.findMany({
        where: { projectId, status: "confirmed", voidedAt: null },
        select: {
          id: true,
          periodLabel: true,
          approvingPartyName: true,
          approvedAmountCents: true,
          settledAt: true
        },
        orderBy: [{ settledAt: "desc" }, { id: "asc" }]
      }),
      // OPS-04：有系统申请可选带出；施工企业付款申请由既有审批链产生，
      // 本票只读取候选，不新增审批。
      deps.prisma.paymentRequest.findMany({
        where: {
          projectId,
          paymentSubjectType: "affiliate",
          status: { in: ["approved_pending_payment", "partially_paid"] }
        },
        select: {
          id: true,
          code: true,
          sourceType: true,
          status: true,
          contractId: true,
          contractVersionId: true,
          settlementId: true,
          requestedAmountCents: true,
          approvedAmountCents: true,
          paidAmountCents: true
        },
        orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
        take: 200
      })
    ]);
  return {
    projectId,
    affiliateCompanyContracts,
    affiliateSettlements: affiliateSettlements.map((settlement) => ({
      ...settlement,
      amountCents: moneyCentsToApi(settlement.amountCents)
    })),
    invoices: invoices.map((invoice) => ({
      ...invoice,
      issueDate: invoice.issueDate.toISOString(),
      totalAmountCents: moneyCentsToApi(invoice.totalAmountCents)
    })),
    upstreamSettlements: upstreamSettlements.map((settlement) => ({
      ...settlement,
      settledAt: settlement.settledAt.toISOString(),
      approvedAmountCents: moneyCentsToApi(settlement.approvedAmountCents)
    })),
    affiliatePaymentRequests: affiliatePaymentRequests.map((request) => {
      const approvedAmountCents =
        request.approvedAmountCents ?? request.requestedAmountCents;
      return {
        ...request,
        requestedAmountCents: moneyCentsToApi(request.requestedAmountCents),
        approvedAmountCents: moneyCentsToApi(approvedAmountCents),
        paidAmountCents: moneyCentsToApi(request.paidAmountCents),
        remainingAmountCents: moneyCentsToApi(
          approvedAmountCents > request.paidAmountCents
            ? approvedAmountCents - request.paidAmountCents
            : 0n
        )
      };
    })
  };
}
