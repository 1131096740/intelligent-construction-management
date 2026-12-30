import { isBridgedChangeSupplementCarrier } from "../contract/contract-supplement-convergence";
import {
  buildProjectDirectPaymentUnconfirmedCostSummary,
  computePostTakeoverNetPaidCents,
  isDirectPaymentCostReminderCandidate,
  sumConfirmedWorkCompletionCents,
  type ProjectDirectPaymentCostEntryInput
} from "../contract/direct-payment-unconfirmed-cost";
import { isHistoricalUpwardDraft } from "../contract-takeover/historical-upward-authority";
import {
  mergeContractDrilldown,
  type ContractDrilldownAffiliateContractInput,
  type ContractDrilldownCompanyContractInput,
  type ContractDrilldownContractInput
} from "./project-operating-drilldown";
import { readProjectOwnerBalance } from "./project-owner-balance";
import { BadRequestException, NotFoundException, PayloadTooLargeException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  applyProjectOverviewIntegritySignals,
  readProjectOverviewIntegritySignals
} from "../operating-projection/project-overview-integrity";
import type {
  ProjectContractingMode,
  ProjectDirectPaymentUnconfirmedCostSummaryReadModel
} from "@jiangkong/shared-domain";
import { timingSafeEqual } from "node:crypto";
import { moneyCentsToApi } from "../money/decimal-money";
import {
  listConstructionEnterprisePaid,
  readConstructionEnterprisePaid
} from "./project-construction-enterprise-paid";
import { type ProjectUpstreamFundFactCursorPosition } from "./project-upstream-fund-fact-cursor";
import { type ProjectDependencies } from "./project-common";
import { toUpstreamFundFactReadModel } from "./project-upstream-fund";
import { listUpwardRemittanceReferences } from "./upward-remittance-lineage";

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

type ProjectionRelationshipTotalLike = {
  relationship: string;
  contractCommitmentCents?: string | null;
  contractCommitmentYuan?: string | null;
  knownContractCommitmentYuan?: string | null;
  unknownContractCommitmentCount?: number | null;
};

type ProjectionCommitmentsLike = {
  contractCommitmentCents?: string | null;
  contractCommitmentYuan?: string | null;
  knownContractCommitmentYuan?: string | null;
  unknownContractCommitmentCount?: number | null;
};

function parseYuan4Units(
  value: { toString(): string; toFixed?: (dp?: number) => string } | string | number | null | undefined
): bigint | null {
  if (value === null || value === undefined) return null;
  const raw =
    typeof value === "string"
      ? value.trim()
      : typeof value === "number"
        ? (Number.isFinite(value) ? value.toFixed(4) : "")
        : typeof value.toFixed === "function"
          ? value.toFixed(4).trim()
          : value.toString().trim();
  if (!raw) return null;
  const match = /^(-?\d+)(?:\.(\d+))?$/u.exec(raw);
  if (!match) return null;
  const [, rawWhole, rawFrac = ""] = match;
  if (rawFrac.length > 4) return null;
  const negative = rawWhole.startsWith("-");
  const wholeAbs = BigInt(negative ? rawWhole.slice(1) : rawWhole);
  const fracUnits = BigInt(rawFrac.padEnd(4, "0"));
  const total = wholeAbs * 10000n + fracUnits;
  return negative ? -total : total;
}

function formatYuan4Units(units: bigint): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  return `${negative ? "-" : ""}${(abs / 10000n).toString()}.${(abs % 10000n).toString().padStart(4, "0")}`;
}

function centsStringToYuan4Units(cents: string | null | undefined): bigint | null {
  if (typeof cents !== "string") return null;
  const trimmed = cents.trim();
  if (!/^-?\d+$/u.test(trimmed)) return null;
  return BigInt(trimmed) * 100n;
}

function exactWholeCentsFromYuan4Units(units: bigint): string | null {
  return units % 100n === 0n ? (units / 100n).toString() : null;
}

function summarizeContractCommitments(projection: {
  commitments: ProjectionCommitmentsLike;
  relationshipTotals?: ReadonlyArray<ProjectionRelationshipTotalLike> | null;
}) {
  const relationshipTotals = Array.isArray(projection.relationshipTotals)
    ? projection.relationshipTotals
    : [];
  if (relationshipTotals.length > 0) {
    let downstreamKnownUnits = 0n;
    let downstreamUnknownCount = 0;
    let upwardKnownUnits = 0n;
    let upwardUnknownCount = 0;

    for (const row of relationshipTotals) {
      const rowKnownUnits =
        parseYuan4Units(row.knownContractCommitmentYuan) ??
        parseYuan4Units(row.contractCommitmentYuan) ??
        centsStringToYuan4Units(row.contractCommitmentCents) ??
        0n;
      const rowUnknownCount =
        typeof row.unknownContractCommitmentCount === "number" &&
        Number.isFinite(row.unknownContractCommitmentCount) &&
        row.unknownContractCommitmentCount > 0
          ? Math.trunc(row.unknownContractCommitmentCount)
          : 0;
      if (row.relationship === "inside" || row.relationship === "outside") {
        downstreamKnownUnits += rowKnownUnits;
        downstreamUnknownCount += rowUnknownCount;
      } else if (row.relationship === "upward") {
        upwardKnownUnits += rowKnownUnits;
        upwardUnknownCount += rowUnknownCount;
      }
    }

    const knownEffectiveContractAmountYuan = formatYuan4Units(downstreamKnownUnits);
    const effectiveContractAmountYuan =
      downstreamUnknownCount === 0 ? knownEffectiveContractAmountYuan : null;
    const effectiveContractAmountCents =
      downstreamUnknownCount === 0
        ? exactWholeCentsFromYuan4Units(downstreamKnownUnits)
        : null;
    const upwardKnownContractAmountYuan = formatYuan4Units(upwardKnownUnits);
    const upwardContractAmountYuan =
      upwardUnknownCount === 0 ? upwardKnownContractAmountYuan : null;

    return {
      effectiveContractAmountCents,
      effectiveContractAmountYuan,
      knownEffectiveContractAmountYuan,
      unknownContractCount: downstreamUnknownCount,
      upwardContractAmountYuan,
      upwardKnownContractAmountYuan,
      upwardUnknownContractCount: upwardUnknownCount
    };
  }

  const commitments = projection.commitments ?? {};
  const fallbackUnknownCount =
    typeof commitments.unknownContractCommitmentCount === "number" &&
    Number.isFinite(commitments.unknownContractCommitmentCount) &&
    commitments.unknownContractCommitmentCount > 0
      ? Math.trunc(commitments.unknownContractCommitmentCount)
      : 0;
  const fallbackKnownUnits =
    parseYuan4Units(commitments.knownContractCommitmentYuan) ??
    parseYuan4Units(commitments.contractCommitmentYuan) ??
    centsStringToYuan4Units(commitments.contractCommitmentCents);
  const knownEffectiveContractAmountYuan =
    fallbackKnownUnits !== null ? formatYuan4Units(fallbackKnownUnits) : "0.0000";
  const effectiveContractAmountYuan =
    fallbackKnownUnits !== null && fallbackUnknownCount === 0
      ? knownEffectiveContractAmountYuan
      : null;
  const effectiveContractAmountCents =
    fallbackKnownUnits !== null && fallbackUnknownCount === 0
      ? (exactWholeCentsFromYuan4Units(fallbackKnownUnits) ??
          commitments.contractCommitmentCents ??
          null)
      : (commitments.contractCommitmentCents ?? null);

  return {
    effectiveContractAmountCents,
    effectiveContractAmountYuan,
    knownEffectiveContractAmountYuan,
    unknownContractCount: fallbackUnknownCount,
    upwardContractAmountYuan: "0.0000",
    upwardKnownContractAmountYuan: "0.0000",
    upwardUnknownContractCount: 0
  };
}

function isUndefinedFunctionError(error: unknown): boolean {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2010" &&
    error.meta?.code === "42883"
  ) {
    return true;
  }
  if (error && typeof error === "object") {
    const candidate = error as { code?: unknown; meta?: { code?: unknown }; message?: unknown };
    if (candidate.meta?.code === "42883" || candidate.code === "42883") return true;
    if (typeof candidate.message === "string" && candidate.message.includes("42883")) return true;
  }
  return false;
}

async function readApprovedSignedChangeDeltaUnitsByVersion(
  tx: Prisma.TransactionClient,
  targets: ReadonlyArray<{ versionId: string; contractId: string; projectId: string }>
): Promise<Map<string, bigint>> {
  const totals = new Map<string, bigint>();
  if (!targets.length) return totals;

  type SignedChangeRow = {
    contractId?: string;
    baseVersionId: string;
    status?: string;
    amountDeltaYuan: Prisma.Decimal | string | number;
    reviewedAt: Date | string | null;
  };
  const signedChangeClient = (
    tx as unknown as {
      contractSignedChange?: {
        findMany?: (args: {
          where: {
            baseVersionId: { in: string[] };
            status: "approved";
            reviewedAt: { not: null };
          };
          select: {
            contractId: true;
            baseVersionId: true;
            status: true;
            amountDeltaYuan: true;
            reviewedAt: true;
          };
        }) => Promise<SignedChangeRow[]>;
      };
    }
  ).contractSignedChange;

  const targetByVersionId = new Map(targets.map((target) => [target.versionId, target]));
  const versionIds = targets.map((target) => target.versionId);
  const projectIds = targets.map((target) => target.projectId);
  const contractIds = targets.map((target) => target.contractId);

  const readDirectTable = async (): Promise<SignedChangeRow[]> => {
    if (typeof signedChangeClient?.findMany !== "function") {
      return [];
    }
    return (
      (await signedChangeClient.findMany({
        where: {
          baseVersionId: { in: versionIds },
          status: "approved",
          reviewedAt: { not: null }
        },
        select: {
          contractId: true,
          baseVersionId: true,
          status: true,
          amountDeltaYuan: true,
          reviewedAt: true
        }
      })) ?? []
    );
  };

  let rows: SignedChangeRow[] = [];

  if (typeof tx.$queryRaw === "function") {
    const useSavepoint =
      typeof (tx as unknown as { $executeRawUnsafe?: unknown }).$executeRawUnsafe === "function";
    const savepointName = "jg_read_signed_changes_v1";
    if (useSavepoint) {
      await tx.$executeRawUnsafe(`SAVEPOINT ${savepointName}`);
    }
    let fallbackToDirectTable = false;
    try {
      rows =
        (await tx.$queryRaw<SignedChangeRow[]>`
          SELECT
            input."contractId" AS "contractId",
            change."baseVersionId" AS "baseVersionId",
            change."status" AS "status",
            change."amountDeltaYuan" AS "amountDeltaYuan",
            change."reviewedAt" AS "reviewedAt"
          FROM unnest(${versionIds}::text[], ${projectIds}::text[], ${contractIds}::text[])
            AS input("versionId", "projectId", "contractId")
          CROSS JOIN LATERAL public.jg_list_contract_signed_changes_v1(
            input."versionId",
            input."projectId",
            input."contractId"
          ) AS change
          WHERE change."baseVersionId" = input."versionId"
            AND change."status" = 'approved'
            AND change."reviewedAt" IS NOT NULL
        `) ?? [];
      if (useSavepoint) {
        await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${savepointName}`);
      }
    } catch (error) {
      if (useSavepoint) {
        await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${savepointName}`);
        await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${savepointName}`);
      }
      if (isUndefinedFunctionError(error) && typeof signedChangeClient?.findMany === "function") {
        fallbackToDirectTable = true;
      } else {
        throw error;
      }
    }
    if (fallbackToDirectTable) {
      rows = await readDirectTable();
    }
  } else {
    rows = await readDirectTable();
  }

  for (const row of rows ?? []) {
    const target = targetByVersionId.get(row.baseVersionId);
    if (!target) continue;
    if (row.contractId !== undefined && row.contractId !== target.contractId) continue;
    if (row.status !== undefined && row.status !== "approved") continue;
    if (!row.reviewedAt) continue;
    const deltaUnits = parseYuan4Units(row.amountDeltaYuan);
    if (deltaUnits === null || deltaUnits === 0n) continue;
    totals.set(row.baseVersionId, (totals.get(row.baseVersionId) ?? 0n) + deltaUnits);
  }
  return totals;
}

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
          affiliateDeductionRows,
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
              select: {
                id: true,
                code: true,
                name: true,
                contractingMode: true,
                generalContractorCompanyEntityId: true,
                generalContractorCompanyEntityVersionId: true,
                constructionEnterpriseLockedAt: true,
                operatingLedgerEffectiveDate: true
              }
            }),
            tx.projectUpstreamFundFact.count({
              where: { projectId, basisType: "written" }
            }),
            tx.projectUpstreamFundFact.count({
              where: { projectId, basisType: "oral" }
            }),
            typeof tx.projectUpstreamFundFact?.findMany === "function"
              ? tx.projectUpstreamFundFact.findMany({
                  where: {
                    projectId,
                    factType: "affiliate_deduction",
                    status: "confirmed",
                    occurredAt: { lte: context.cutoffAt },
                    confirmedAt: { lte: context.readAt }
                  },
                  select: {
                    amountCents: true,
                    effectDirection: true
                  }
                })
              : Promise.resolve([]),
            tx.contract.count({ where: { projectId, voidedAt: null } }),
            tx.settlement.count({ where: { projectId } }),
            tx.paymentRequest.count({ where: { projectId } }),
            context.moneyComplete ? readProjectOwnerBalance(tx, projectId, context.cutoffAt, context.readAt) : null,
            readConstructionEnterprisePaid(tx, projectId),
            tx.contract.findMany({
              where: { projectId, voidedAt: null },
              select: {
                id: true,
                code: true,
                name: true,
                companyEntityName: true,
                counterparty: true,
                source: true,
                contractTypeKey: true
              }
            }),
            tx.projectAffiliateContractFact.findMany({
              where: { projectId, status: "confirmed" },
              select: {
                ledgerId: true,
                entryKind: true,
                externalContractReference: true,
                affiliateNameSnapshot: true,
                counterpartyName: true,
                amountNature: true,
                amountCents: true,
                effectDirection: true,
                sourceMode: true,
                approvalApplicationId: true
              }
            }),
            tx.projectAffiliateCompanyContract.findMany({
              where: { projectId, status: "confirmed" },
              select: {
                id: true,
                contractType: true,
                contractReference: true,
                contractName: true,
                affiliateNameSnapshot: true,
                companyEntityNameSnapshot: true,
                amountNature: true,
                amountCents: true,
                sourceMode: true,
                approvalApplicationId: true
              }
            }),
            tx.paymentRequest.findMany({
              where: { projectId },
              select: {
                id: true,
                contractId: true,
                affiliateContractLedgerId: true,
                status: true,
                requestedAmountCents: true,
                approvedAmountCents: true,
                paidAmountCents: true,
                remainingWithdrawnCents: true,
                remainingVoidedAt: true
              }
            })
          ]);

        const contractIds = contractRows.map((row) => row.id);
        const [versionRows, takeoverRows] =
          contractIds.length > 0
            ? await Promise.all([
                typeof tx.contractVersion?.findMany === "function"
                  ? tx.contractVersion.findMany({
                      where: {
                        contractId: { in: contractIds },
                        effectiveAt: { not: null }
                      },
                      orderBy: [{ versionNo: "desc" }, { effectiveAt: "desc" }],
                      select: {
                        id: true,
                        contractId: true,
                        versionNo: true,
                        status: true,
                        settlementMode: true,
                        signingSubjectType: true,
                        companyEntityNameSnapshot: true,
                        affiliateNameSnapshot: true,
                        amountLimitType: true,
                        numericProtocolVersion: true,
                        amountCents: true,
                        amountYuan: true,
                        draftData: true
                      }
                    })
                  : Promise.resolve([]),
                typeof tx.contractTakeover?.findMany === "function"
                  ? tx.contractTakeover.findMany({
                      where: {
                        projectId,
                        contractId: { in: contractIds },
                        takeoverStatus: "confirmed",
                        activatedAt: { not: null }
                      },
                      orderBy: [
                        { activatedAt: "desc" },
                        { confirmedAt: "desc" },
                        { createdAt: "desc" }
                      ],
                      select: {
                        id: true,
                        contractId: true,
                        contractVersionId: true,
                        takeoverLevel: true,
                        historicalSettledCents: true,
                        historicalPaidCents: true,
                        historicalProxyPaidCents: true,
                        historicalAdvancePaidCents: true,
                        historicalAdvanceDeductedCents: true
                      }
                    })
                  : Promise.resolve([])
              ])
            : [[], []];

        const latestEffectiveVersionByContractId = new Map<
          string,
          (typeof versionRows)[number]
        >();
        for (const version of versionRows) {
          if (!latestEffectiveVersionByContractId.has(version.contractId)) {
            latestEffectiveVersionByContractId.set(version.contractId, version);
          }
        }

        const activeContractRows = contractRows.filter((contract) => {
          const version = latestEffectiveVersionByContractId.get(contract.id);
          return !(version && isBridgedChangeSupplementCarrier(contract, version));
        });

        const takeoverIds = takeoverRows.map((row) => row.id);
        const signedChangeTargets = activeContractRows
          .map((contract) => {
            const version = latestEffectiveVersionByContractId.get(contract.id);
            if (
              !version ||
              version.amountLimitType === "unlimited" ||
              version.amountLimitType === "uncapped"
            ) {
              return null;
            }
            return {
              versionId: version.id,
              contractId: contract.id,
              projectId
            };
          })
          .filter(
            (target): target is { versionId: string; contractId: string; projectId: string } =>
              target !== null
          );
        const upwardContractIds = activeContractRows
          .filter((contract) => {
            const version = latestEffectiveVersionByContractId.get(contract.id);
            return Boolean(
              version &&
                (version.signingSubjectType === "upward" ||
                  isHistoricalUpwardDraft(version.draftData))
            );
          })
          .map((contract) => contract.id);
        const companyContractIds = companyContractRows.map((row) => row.id);
        const upwardContractIdSet = new Set(upwardContractIds);
        const allUpwardReceiptContractIds = [
          ...new Set([...companyContractIds, ...upwardContractIds])
        ];

        const [
          advanceAccountRows,
          extraUpwardSettlementRows,
          upwardRevisionRows,
          companyUpwardSettlementRows,
          upwardReceiptRows
        ] = await Promise.all([
          takeoverIds.length > 0 &&
          typeof tx.contractTakeoverBalanceAccount?.findMany === "function"
            ? tx.contractTakeoverBalanceAccount.findMany({
                where: {
                  takeoverId: { in: takeoverIds },
                  balanceType: "historical_advance"
                },
                select: {
                  takeoverId: true,
                  balanceCents: true
                }
              })
            : Promise.resolve([]),
          upwardContractIds.length > 0 &&
          typeof tx.settlement?.findMany === "function"
            ? tx.settlement.findMany({
                where: {
                  projectId,
                  contractId: { in: upwardContractIds },
                  status: { in: ["effective", "partially_paid", "paid"] },
                  sourceType: { not: "historical_takeover" }
                },
                select: {
                  contractId: true,
                  amountCents: true
                }
              })
            : Promise.resolve([]),
          companyContractIds.length > 0 &&
          typeof tx.upwardContractAmountRevision?.findMany === "function"
            ? tx.upwardContractAmountRevision.findMany({
                where: {
                  contractId: { in: companyContractIds },
                  status: "confirmed"
                },
                orderBy: [{ effectiveAt: "desc" }, { confirmedAt: "desc" }, { id: "desc" }],
                select: {
                  contractId: true,
                  amountNature: true,
                  amountCents: true
                }
              })
            : Promise.resolve([]),
          companyContractIds.length > 0 &&
          typeof tx.projectAffiliateSettlementFact?.findMany === "function"
            ? tx.projectAffiliateSettlementFact.findMany({
                where: {
                  projectId,
                  status: "confirmed",
                  affiliateCompanyContractId: { in: companyContractIds }
                },
                select: {
                  affiliateCompanyContractId: true,
                  amountCents: true,
                  effectDirection: true
                }
              })
            : Promise.resolve([]),
          allUpwardReceiptContractIds.length > 0 &&
          typeof tx.projectUpstreamFundFact?.findMany === "function"
            ? tx.projectUpstreamFundFact.findMany({
                where: {
                  projectId,
                  status: "confirmed",
                  factType: "affiliate_remittance_to_company",
                  affiliateCompanyContractId: { in: allUpwardReceiptContractIds }
                },
                select: {
                  affiliateCompanyContractId: true,
                  amountCents: true,
                  effectDirection: true
                }
              })
            : Promise.resolve([])
        ]);

        // Run RPC-first signed-change query sequentially outside Promise.all so SAVEPOINT
        // rollback/release never interleaves with sibling queries on the same PG transaction.
        const signedChangeDeltaByVersionId =
          signedChangeTargets.length > 0
            ? await readApprovedSignedChangeDeltaUnitsByVersion(tx, signedChangeTargets)
            : new Map<string, bigint>();

        const directPaymentContracts = activeContractRows
          .map((contract) => {
            const version = latestEffectiveVersionByContractId.get(contract.id);
            if (!version || !isDirectPaymentCostReminderCandidate(contract, version)) {
              return null;
            }
            return { contract, version };
          })
          .filter(
            (
              entry
            ): entry is {
              contract: (typeof activeContractRows)[number];
              version: (typeof versionRows)[number];
            } => entry !== null
          );

        let directPaymentUnconfirmedCostSummary: ProjectDirectPaymentUnconfirmedCostSummaryReadModel = {
          count: 0,
          totalUnconfirmedPaidCents: "0",
          items: []
        };
        if (directPaymentContracts.length > 0) {
          const directContractIds = directPaymentContracts.map((entry) => entry.contract.id);
          const directContractIdSet = new Set(directContractIds);
          const contractIdByDirectVersionId = new Map<string, string>();
          for (const row of versionRows) {
            if (directContractIdSet.has(row.contractId)) {
              contractIdByDirectVersionId.set(row.id, row.contractId);
            }
          }
          for (const entry of directPaymentContracts) {
            contractIdByDirectVersionId.set(entry.version.id, entry.contract.id);
          }
          const directVersionIds = [...contractIdByDirectVersionId.keys()];
          const directPaymentRequests = paymentRequestRows.filter(
            (req) => Boolean(req.contractId && directContractIdSet.has(req.contractId))
          );
          const directPaymentRequestIds = directPaymentRequests
            .map((req) => (req as { id?: string }).id)
            .filter((id): id is string => typeof id === "string" && id.length > 0);

          const optionalTx = tx as unknown as {
            paymentExecution?: {
              findMany?: (args: {
                where: { paymentRequestId: { in: string[] } };
                select: { id: true; paymentRequestId: true; amountCents: true };
              }) => Promise<Array<{ id: string; paymentRequestId: string; amountCents: bigint }>>;
            };
            paymentExecutionRefund?: {
              findMany?: (args: {
                where: { paymentExecutionId: { in: string[] }; executionType: "payment_execution" };
                select: { paymentExecutionId: true; amountCents: true };
              }) => Promise<Array<{ paymentExecutionId: string | null; amountCents: bigint }>>;
            };
            paymentExecutionCorrection?: {
              findMany?: (args: {
                where: { paymentExecutionId: { in: string[] }; status: "confirmed" };
                select: { paymentExecutionId: true; amountDeltaCents: true };
              }) => Promise<Array<{ paymentExecutionId: string; amountDeltaCents: bigint }>>;
            };
            contractWorkCompletion?: {
              findMany?: (args: {
                where: { contractVersionId: { in: string[] }; status: "confirmed" };
                select: { contractVersionId: true; amountYuan: true };
              }) => Promise<Array<{ contractVersionId: string; amountYuan: Prisma.Decimal }>>;
            };
            temporaryContractAdvanceContractConversion?: {
              findMany?: (args: {
                where: { contractId: { in: string[] } };
                select: { contractId: true; amountCents: true };
              }) => Promise<Array<{ contractId: string; amountCents: bigint }>>;
            };
          };

          const [
            directExecutions,
            confirmedWorkCompletionRows,
            directTempAdvanceConversions
          ] = await Promise.all([
            directPaymentRequestIds.length > 0 &&
            typeof optionalTx.paymentExecution?.findMany === "function"
              ? optionalTx.paymentExecution.findMany({
                  where: { paymentRequestId: { in: directPaymentRequestIds } },
                  select: { id: true, paymentRequestId: true, amountCents: true }
                })
              : Promise.resolve([]),
            typeof optionalTx.contractWorkCompletion?.findMany === "function"
              ? optionalTx.contractWorkCompletion.findMany({
                  where: {
                    contractVersionId: { in: directVersionIds },
                    status: "confirmed"
                  },
                  select: { contractVersionId: true, amountYuan: true }
                })
              : Promise.resolve([]),
            typeof optionalTx.temporaryContractAdvanceContractConversion?.findMany ===
            "function"
              ? optionalTx.temporaryContractAdvanceContractConversion.findMany({
                  where: { contractId: { in: directContractIds } },
                  select: { contractId: true, amountCents: true }
                })
              : Promise.resolve([])
          ]);

          const directExecutionIds = directExecutions.map((row) => row.id);
          const [directRefunds, directCorrections] = await Promise.all([
            directExecutionIds.length > 0 &&
            typeof optionalTx.paymentExecutionRefund?.findMany === "function"
              ? optionalTx.paymentExecutionRefund.findMany({
                  where: {
                    paymentExecutionId: { in: directExecutionIds },
                    executionType: "payment_execution"
                  },
                  select: { paymentExecutionId: true, amountCents: true }
                })
              : Promise.resolve([]),
            directExecutionIds.length > 0 &&
            typeof optionalTx.paymentExecutionCorrection?.findMany === "function"
              ? optionalTx.paymentExecutionCorrection.findMany({
                  where: {
                    paymentExecutionId: { in: directExecutionIds },
                    status: "confirmed"
                  },
                  select: { paymentExecutionId: true, amountDeltaCents: true }
                })
              : Promise.resolve([])
          ]);

          const requestsByContractId = new Map<
            string,
            Array<{ id?: string; paidAmountCents: bigint }>
          >();
          const contractIdByRequestId = new Map<string, string>();
          for (const req of directPaymentRequests) {
            if (!req.contractId) continue;
            const reqId = (req as { id?: string }).id;
            if (reqId) contractIdByRequestId.set(reqId, req.contractId);
            const list = requestsByContractId.get(req.contractId);
            const item = { id: reqId, paidAmountCents: req.paidAmountCents };
            if (list) list.push(item);
            else requestsByContractId.set(req.contractId, [item]);
          }

          const executionsByContractId = new Map<
            string,
            Array<{ id: string; paymentRequestId: string; amountCents: bigint }>
          >();
          for (const exec of directExecutions) {
            const cid = contractIdByRequestId.get(exec.paymentRequestId);
            if (!cid) continue;
            const list = executionsByContractId.get(cid);
            if (list) list.push(exec);
            else executionsByContractId.set(cid, [exec]);
          }

          const workCompletionsByContractId = new Map<
            string,
            Array<{ amountYuan: Prisma.Decimal }>
          >();
          for (const wc of confirmedWorkCompletionRows) {
            const cid = contractIdByDirectVersionId.get(wc.contractVersionId);
            if (!cid) continue;
            const list = workCompletionsByContractId.get(cid);
            if (list) list.push(wc);
            else workCompletionsByContractId.set(cid, [wc]);
          }

          const tempConversionsByContractId = new Map<
            string,
            Array<{ amountCents: bigint }>
          >();
          for (const conv of directTempAdvanceConversions) {
            const list = tempConversionsByContractId.get(conv.contractId);
            if (list) list.push(conv);
            else tempConversionsByContractId.set(conv.contractId, [conv]);
          }

          const summaryEntries: ProjectDirectPaymentCostEntryInput[] =
            directPaymentContracts.map(({ contract, version }) => {
              const postTakeoverPaidCents = computePostTakeoverNetPaidCents({
                paymentRequests: requestsByContractId.get(contract.id) ?? [],
                paymentExecutions: executionsByContractId.get(contract.id) ?? [],
                paymentExecutionRefunds: directRefunds,
                paymentExecutionCorrections: directCorrections,
                convertedTempAdvances:
                  tempConversionsByContractId.get(contract.id) ?? []
              });
              const confirmedWorkCompletionCents = sumConfirmedWorkCompletionCents(
                workCompletionsByContractId.get(contract.id) ?? []
              );
              return {
                contractId: contract.id,
                contractVersionId: version.id,
                contractCode: contract.code ?? contract.id,
                contractName: contract.name,
                counterpartyName: contract.counterparty,
                postTakeoverPaidCents,
                confirmedWorkCompletionCents
              };
            });

          directPaymentUnconfirmedCostSummary =
            buildProjectDirectPaymentUnconfirmedCostSummary(summaryEntries);
        }

        const advanceBalanceByTakeoverId = new Map<string, bigint>();
        for (const account of advanceAccountRows) {
          advanceBalanceByTakeoverId.set(account.takeoverId, account.balanceCents);
        }

        const takeoversByContractId = new Map<string, (typeof takeoverRows)[number][]>();
        for (const takeover of takeoverRows) {
          const list = takeoversByContractId.get(takeover.contractId);
          if (list) list.push(takeover);
          else takeoversByContractId.set(takeover.contractId, [takeover]);
        }

        const extraUpwardSettledByContractId = new Map<string, bigint>();
        for (const row of extraUpwardSettlementRows) {
          extraUpwardSettledByContractId.set(
            row.contractId,
            (extraUpwardSettledByContractId.get(row.contractId) ?? 0n) + row.amountCents
          );
        }
        const upwardReceivedByContractId = new Map<string, bigint>();
        for (const row of upwardReceiptRows) {
          if (!row.affiliateCompanyContractId) continue;
          const delta =
            row.effectDirection === "decrease" ? -row.amountCents : row.amountCents;
          upwardReceivedByContractId.set(
            row.affiliateCompanyContractId,
            (upwardReceivedByContractId.get(row.affiliateCompanyContractId) ?? 0n) + delta
          );
        }

        const enrichedContracts: ContractDrilldownContractInput[] = activeContractRows.map(
          (contract) => {
            const version = latestEffectiveVersionByContractId.get(contract.id) ?? null;
            const contractTakeovers = takeoversByContractId.get(contract.id) ?? [];
            const matchedTakeover =
              (version
                ? contractTakeovers.find((item) => item.contractVersionId === version.id)
                : undefined) ??
              contractTakeovers[0] ??
              null;
            const accountBalance = matchedTakeover
              ? advanceBalanceByTakeoverId.get(matchedTakeover.id)
              : undefined;
            const fallbackAdvanceBalance = matchedTakeover
              ? matchedTakeover.historicalAdvancePaidCents >
                (matchedTakeover.historicalAdvanceDeductedCents ?? 0n)
                ? matchedTakeover.historicalAdvancePaidCents -
                  (matchedTakeover.historicalAdvanceDeductedCents ?? 0n)
                : 0n
              : 0n;
            return {
              id: contract.id,
              code: contract.code,
              name: contract.name,
              companyEntityName: contract.companyEntityName,
              counterparty: contract.counterparty,
              source: contract.source,
              contractTypeKey: contract.contractTypeKey,
              effectiveVersion: version
                ? {
                    signingSubjectType: version.signingSubjectType,
                    companyEntityNameSnapshot: version.companyEntityNameSnapshot,
                    affiliateNameSnapshot: version.affiliateNameSnapshot,
                    settlementMode: version.settlementMode ?? null,
                    isHistoricalUpward: isHistoricalUpwardDraft(version.draftData),
                    amountLimitType: version.amountLimitType,
                    numericProtocolVersion: version.numericProtocolVersion,
                    amountCents: version.amountCents,
                    amountYuan: version.amountYuan,
                    signedChangeDeltaUnits:
                      signedChangeDeltaByVersionId.get(version.id) ?? 0n
                  }
                : null,
              confirmedTakeover: matchedTakeover
                ? {
                    takeoverLevel: matchedTakeover.takeoverLevel ?? null,
                    historicalSettledCents: matchedTakeover.historicalSettledCents,
                    historicalPaidCents: matchedTakeover.historicalPaidCents,
                    historicalProxyPaidCents: matchedTakeover.historicalProxyPaidCents ?? 0n,
                    historicalAdvancePaidCents: matchedTakeover.historicalAdvancePaidCents,
                    historicalAdvanceDeductedCents:
                      matchedTakeover.historicalAdvanceDeductedCents ?? 0n,
                    advanceBalanceCents:
                      accountBalance !== undefined
                        ? accountBalance > 0n
                          ? accountBalance
                          : 0n
                        : fallbackAdvanceBalance
                  }
                : null,
              extraUpwardSettledCents:
                extraUpwardSettledByContractId.get(contract.id) ?? 0n,
              extraUpwardReceivedCents: upwardContractIdSet.has(contract.id)
                ? (upwardReceivedByContractId.get(contract.id) ?? 0n)
                : 0n
            };
          }
        );

        const enrichedAffiliateContracts: ContractDrilldownAffiliateContractInput[] =
          affiliateContractRows.map((row) => ({
            ledgerId: row.ledgerId,
            entryKind: row.entryKind,
            externalContractReference: row.externalContractReference,
            affiliateNameSnapshot: row.affiliateNameSnapshot,
            counterpartyName: row.counterpartyName,
            amountNature: row.amountNature,
            amountCents: row.amountCents,
            effectDirection: row.effectDirection,
            sourceMode: row.sourceMode,
            approvalApplicationId: row.approvalApplicationId,
            projectId
          }));

        const latestUpwardRevisionByContractId = new Map<
          string,
          (typeof upwardRevisionRows)[number]
        >();
        for (const revision of upwardRevisionRows) {
          if (!latestUpwardRevisionByContractId.has(revision.contractId)) {
            latestUpwardRevisionByContractId.set(revision.contractId, revision);
          }
        }
        const companyUpwardSettledById = new Map<string, bigint>();
        for (const row of companyUpwardSettlementRows) {
          if (!row.affiliateCompanyContractId) continue;
          const delta =
            row.effectDirection === "decrease" ? -row.amountCents : row.amountCents;
          companyUpwardSettledById.set(
            row.affiliateCompanyContractId,
            (companyUpwardSettledById.get(row.affiliateCompanyContractId) ?? 0n) + delta
          );
        }
        const enrichedCompanyContracts: ContractDrilldownCompanyContractInput[] =
          companyContractRows.map((row) => {
            const revision = latestUpwardRevisionByContractId.get(row.id);
            return {
              id: row.id,
              contractReference: row.contractReference,
              contractName: row.contractName,
              affiliateNameSnapshot: row.affiliateNameSnapshot,
              companyEntityNameSnapshot: row.companyEntityNameSnapshot,
              amountNature: revision ? revision.amountNature : row.amountNature,
              amountCents: revision ? revision.amountCents : row.amountCents,
              sourceMode: row.sourceMode,
              approvalApplicationId: row.approvalApplicationId,
              projectId,
              upwardSettledCents: companyUpwardSettledById.get(row.id) ?? 0n,
              upwardReceivedCents: upwardReceivedByContractId.get(row.id) ?? 0n
            };
          });

        const isSelfOperated = project?.contractingMode === "self_operated";
        const [activeExternalAffiliate, selfOperatedAnchor] =
          project && typeof tx.projectAffiliateAssignment?.findFirst === "function"
            ? await Promise.all([
                isSelfOperated
                  ? Promise.resolve(null)
                  : tx.projectAffiliateAssignment.findFirst({
                      where: { projectId, endedAt: null, assignmentKind: "external_affiliate" },
                      orderBy: { effectiveFrom: "desc" },
                      select: {
                        id: true,
                        businessPartyId: true,
                        businessPartyVersionId: true,
                        affiliateNameSnapshot: true,
                        affiliateCreditCodeSnapshot: true,
                        effectiveFrom: true
                      }
                    }),
                isSelfOperated
                  ? tx.projectAffiliateAssignment.findFirst({
                      where: { projectId, endedAt: null, assignmentKind: "self_operated_anchor" },
                      orderBy: { effectiveFrom: "desc" },
                      select: {
                        sourceCompanyEntityId: true,
                        sourceCompanyEntityVersionId: true,
                        affiliateNameSnapshot: true,
                        affiliateCreditCodeSnapshot: true,
                        effectiveFrom: true
                      }
                    })
                  : Promise.resolve(null)
              ])
            : [null, null];

        const contractingMode: ProjectContractingMode =
          project?.contractingMode === "self_operated" ||
          project?.contractingMode === "external_construction_enterprise" ||
          project?.contractingMode === "unconfigured"
            ? project.contractingMode
            : activeExternalAffiliate
              ? "external_construction_enterprise"
              : "unconfigured";

        let generalContractorCompany: {
          companyEntityId: string;
          companyEntityVersionId: string;
          name: string;
          creditCode: string | null;
          effectiveFrom: string;
          lockedAt: string | null;
          isLocked: boolean;
        } | null = null;
        if (contractingMode === "self_operated" && project) {
          if (selfOperatedAnchor) {
            generalContractorCompany = {
              companyEntityId:
                project.generalContractorCompanyEntityId ??
                selfOperatedAnchor.sourceCompanyEntityId ??
                "",
              companyEntityVersionId:
                project.generalContractorCompanyEntityVersionId ??
                selfOperatedAnchor.sourceCompanyEntityVersionId ??
                "",
              name: selfOperatedAnchor.affiliateNameSnapshot,
              creditCode: selfOperatedAnchor.affiliateCreditCodeSnapshot,
              effectiveFrom: selfOperatedAnchor.effectiveFrom.toISOString().slice(0, 10),
              lockedAt: project.constructionEnterpriseLockedAt?.toISOString() ?? null,
              isLocked: true
            };
          } else if (
            project.generalContractorCompanyEntityId &&
            project.generalContractorCompanyEntityVersionId &&
            typeof tx.companyEntityVersion?.findUnique === "function"
          ) {
            const companyVersion = await tx.companyEntityVersion.findUnique({
              where: { id: project.generalContractorCompanyEntityVersionId },
              select: { name: true, unifiedSocialCreditCode: true }
            });
            if (companyVersion) {
              const fallbackDate =
                project.operatingLedgerEffectiveDate ??
                project.constructionEnterpriseLockedAt ??
                new Date();
              generalContractorCompany = {
                companyEntityId: project.generalContractorCompanyEntityId,
                companyEntityVersionId: project.generalContractorCompanyEntityVersionId,
                name: companyVersion.name,
                creditCode: companyVersion.unifiedSocialCreditCode ?? null,
                effectiveFrom: fallbackDate.toISOString().slice(0, 10),
                lockedAt: project.constructionEnterpriseLockedAt?.toISOString() ?? null,
                isLocked: true
              };
            }
          }
        }

        const constructionEnterprise =
          contractingMode === "external_construction_enterprise" && activeExternalAffiliate
            ? {
                assignmentId: activeExternalAffiliate.id,
                businessPartyId: activeExternalAffiliate.businessPartyId,
                businessPartyVersionId: activeExternalAffiliate.businessPartyVersionId,
                name: activeExternalAffiliate.affiliateNameSnapshot,
                creditCode: activeExternalAffiliate.affiliateCreditCodeSnapshot,
                effectiveFrom: activeExternalAffiliate.effectiveFrom.toISOString().slice(0, 10),
                lockedAt: project?.constructionEnterpriseLockedAt?.toISOString() ?? null,
                isLocked: true
              }
            : null;

        const confirmedAffiliateDeductionCents = affiliateDeductionRows.reduce(
          (sum, row) =>
            sum + (row.effectDirection === "decrease" ? -row.amountCents : row.amountCents),
          0n
        );

        return {
          project: project
            ? {
                id: project.id,
                code: project.code,
                name: project.name,
                contractingMode
              }
            : null,
          contractingMode,
          constructionEnterprise,
          generalContractorCompany,
          writtenCount,
          oralCount,
          confirmedAffiliateDeductionCents,
          contracts,
          settlements,
          payments,
          ownerBalance,
          constructionEnterprisePaid,
          contractDrilldownContracts: enrichedContracts,
          contractDrilldownAffiliateContracts: enrichedAffiliateContracts,
          contractDrilldownCompanyContracts: enrichedCompanyContracts,
          contractDrilldownPaymentRequests: paymentRequestRows,
          directPaymentUnconfirmedCostSummary,
          overviewIntegritySignals: await readProjectOverviewIntegritySignals(tx, projectId, {
            paymentRequestRows,
            companyEntityIds: [
              ...(project?.generalContractorCompanyEntityId ? [project.generalContractorCompanyEntityId] : [])
            ]
          })
        };
      }
    );
  const {
    project,
    contractingMode,
    constructionEnterprise,
    generalContractorCompany,
    writtenCount,
    oralCount,
    confirmedAffiliateDeductionCents,
    contracts,
    settlements,
    payments,
    ownerBalance,
    constructionEnterprisePaid,
    contractDrilldownContracts,
    contractDrilldownAffiliateContracts,
    contractDrilldownCompanyContracts,
    contractDrilldownPaymentRequests,
    directPaymentUnconfirmedCostSummary,
    overviewIntegritySignals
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
  const contractDrilldown = mergeContractDrilldown({
    projectionRows: projection.contractDrilldown ?? [],
    contracts: contractDrilldownContracts,
    affiliateContracts: contractDrilldownAffiliateContracts,
    companyContracts: contractDrilldownCompanyContracts,
    paymentRequests: contractDrilldownPaymentRequests,
    includeAllEffectiveContracts: true,
    projectId
  });
  const contractCommitments = summarizeContractCommitments(projection);
  const upwardContractKeys = new Set(
    contractDrilldown
      .filter((row) => row.isInternalUpward)
      .map((row) => row.contractKey)
  );
  const downstreamProjectionRows = (projection.contractDrilldown ?? []).filter(
    (row) => !upwardContractKeys.has(row.contractKey)
  );
  const effectiveSettlementAmountCents =
    downstreamProjectionRows.length > 0 &&
    downstreamProjectionRows.every((row) => row.settledCents !== null)
      ? downstreamProjectionRows
          .reduce((sum, row) => sum + BigInt(row.settledCents!), 0n)
          .toString()
      : null;

  let approvalPendingOccupancyCents = 0n;
  let approvedPendingPaymentCents = 0n;
  for (const req of contractDrilldownPaymentRequests) {
    if (req.status === "approval_pending" || req.status === "in_approval") {
      approvalPendingOccupancyCents += req.requestedAmountCents;
    } else if (
      req.status === "approved_pending_payment" ||
      req.status === "partially_paid"
    ) {
      const isRemainderClosed =
        req.remainingVoidedAt != null ||
        (req.remainingWithdrawnCents != null && req.remainingWithdrawnCents > 0n);
      if (isRemainderClosed) continue;
      const approved = req.approvedAmountCents ?? req.requestedAmountCents;
      const remaining =
        approved - req.paidAmountCents - (req.remainingWithdrawnCents ?? 0n);
      if (remaining > 0n) approvedPendingPaymentCents += remaining;
    }
  }

  const reconciledIntegrity = applyProjectOverviewIntegritySignals(
    projection,
    overviewIntegritySignals
  );
  const reconciledProjection =
    reconciledIntegrity === projection.integrity
      ? projection
      : { ...projection, integrity: reconciledIntegrity };

  const compatibilityGap =
    "旧经营总览仅保留导航兼容；正式金额统一取自经营汇总，待审批金额按付款申请单汇总。";
  return {
    projectionAsOf: reconciledProjection.asOf,
    projectionIntegrity: reconciledIntegrity,
    project,
    contractingMode,
    constructionEnterprise,
    generalContractorCompany,
    cash: {
      actualReceiptsCents: projection.actualFunds.confirmedProjectInflowsCents,
      legacyReceiptsCents: null,
      affiliateRemittanceCents: constructionEnterprisePaidSummary.remittanceCents,
      supplierRefundsCents: null,
      availableFundsCents: projection.distribution.cashCeilingCents,
      actualPaidCents:
        projection.actualFunds.cumulativePaidCents ??
        projection.actualFunds.confirmedProjectOutflowsCents,
      historicalOpeningPaidCents:
        projection.actualFunds.historicalOpeningPaidCents ?? "0",
      approvalPendingOccupancyCents: approvalPendingOccupancyCents.toString(),
      approvedPendingPaymentCents: approvedPendingPaymentCents.toString(),
      financeRecordedOutflowCents: projection.actualFunds.confirmedProjectOutflowsCents
    },
    business: {
      effectiveContractAmountCents:
        contractCommitments.effectiveContractAmountCents,
      effectiveContractAmountYuan:
        contractCommitments.effectiveContractAmountYuan,
      knownEffectiveContractAmountYuan:
        contractCommitments.knownEffectiveContractAmountYuan,
      unknownContractCount: contractCommitments.unknownContractCount,
      upwardContractAmountYuan: contractCommitments.upwardContractAmountYuan,
      upwardKnownContractAmountYuan:
        contractCommitments.upwardKnownContractAmountYuan,
      upwardUnknownContractCount:
        contractCommitments.upwardUnknownContractCount,
      effectiveSettlementAmountCents,
      payableSettlementAmountCents: projection.operating.payableCents,
      operatingIncomeCents: projection.operating.confirmedIncomeCents,
      operatingIncomeYuan: projection.operating.confirmedIncomeYuan,
      nonOperatingIncomeCents: projection.operating.nonOperatingIncomeCents,
      nonOperatingIncomeYuan: projection.operating.nonOperatingIncomeYuan,
      affiliateDownstreamPaymentCents:
        constructionEnterprisePaidSummary.downstreamCents,
      // OPS-12 成对口径：施工企业已付与项目对外支付定义不同，禁止相加；
      // 统一取 constructionEnterprisePaidSummary.paidCents（含表外实付、对上转我方、项目代付及历史挂靠期初已付），
      // 消除同接口 constructionEnterprisePaid.paidCents 与 business.constructionEnterprisePaidCents 双口径冲突。
      constructionEnterprisePaidCents:
        constructionEnterprisePaidSummary.paidCents,
      projectExternalPaidCents: projection.actualFunds.projectExternalPaidCents,
      operatingCostCents: projection.operating.confirmedCostCents,
      operatingCostYuan: projection.operating.confirmedCostYuan,
      grossProfitCents: projection.profitAndLoss.currentOperatingProfitCents,
      grossProfitYuan: projection.profitAndLoss.currentOperatingProfitYuan
    },
    ownerBalance,
    constructionEnterprisePaid: constructionEnterprisePaidSummary,
    contractDrilldown,
    directPaymentUnconfirmedCostSummary,
    upstreamFunds: {
      ownerPaymentCents: null,
      affiliateRemittanceCents: constructionEnterprisePaidSummary.remittanceCents,
      affiliateDeductionCents: moneyCentsToApi(confirmedAffiliateDeductionCents),
      unreconciledReceiptDifferenceCents:
        projection.restrictions.openUncoveredReconciliationCents,
      writtenCount,
      oralCount
    },
    counts: { contracts, settlements, payments },
    dataGaps: [
      compatibilityGap,
      ...reconciledIntegrity.notices,
      ...(reconciledProjection.evidence.gapFactCount > 0
        ? [`存在 ${reconciledProjection.evidence.gapFactCount} 条 C 级历史资料缺口，未进入正式金额。`]
        : [])
    ],
    operatingProjection: reconciledProjection,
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
      entryKind: item.entryKind ?? "original",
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
      companyEntityId: item.companyEntityId ?? null,
      affiliateCompanyContractId: item.affiliateCompanyContractId ?? null,
      evidenceReference: item.evidenceReference ?? null,
      overpaidCents: moneyCentsToApi(item.ledgerOverpaidCents),
      correctable: item.correctable ?? true,
      hasConfirmedReversal: item.hasConfirmedReversal ?? false,
      pendingCorrection: item.pendingCorrection
        ? {
            originalFactId: item.pendingCorrection.originalFactId,
            reversalFactId: item.pendingCorrection.reversalFactId,
            replacementFactId: item.pendingCorrection.replacementFactId,
            amountCents: moneyCentsToApi(item.pendingCorrection.amountCents),
            occurredAt: item.pendingCorrection.occurredAt.toISOString(),
            counterpartyName: item.pendingCorrection.counterpartyName,
            companyEntityId: item.pendingCorrection.companyEntityId ?? null,
            affiliateCompanyContractId:
              item.pendingCorrection.affiliateCompanyContractId ?? null,
            evidenceReference: item.pendingCorrection.evidenceReference ?? null,
            recordedByUserId: item.pendingCorrection.recordedByUserId
          }
        : null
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
    upwardReferences,
    invoices,
    upstreamSettlements,
    affiliatePaymentRequests
  ] = await Promise.all([
      listUpwardRemittanceReferences(deps.prisma, projectId),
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
          status: { in: ["approved_pending_payment", "partially_paid"] },
          remainingWithdrawnCents: null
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
    affiliateCompanyContracts: upwardReferences.contracts.map((contract) => ({
      id: contract.id,
      contractReference: contract.contractReference,
      contractName: contract.contractName,
      companyEntityId: contract.companyEntityId,
      companyEntityNameSnapshot: contract.companyEntityNameSnapshot
    })),
    affiliateSettlements: upwardReferences.settlements.map((settlement) => ({
      id: settlement.id,
      ledgerId: settlement.ledgerId,
      affiliateCompanyContractId: settlement.affiliateCompanyContractId,
      periodLabel: settlement.periodLabel,
      counterpartyName: settlement.counterpartyName,
      effectDirection: settlement.effectDirection,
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
