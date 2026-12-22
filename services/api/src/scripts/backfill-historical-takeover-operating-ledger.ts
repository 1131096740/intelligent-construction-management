import "reflect-metadata";
import { BadRequestException } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { Prisma } from "@prisma/client";
import { businessAmountFromLegacyCents, normalizeBusinessAmount } from "@jiangkong/shared-domain";

import { AppModule } from "../app.module";
import { AuditService } from "../audit/audit.service";
import { ensureDownstreamBusinessPartyInTransaction } from "../business-party/business-party-auto-ingest";
import { CONTRACT_WORK_COMPLETION_SOURCE } from "../contract/contract-work-completion-operating-source.adapter";
import {
  CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
  SIMPLE_TAKEOVER_OPENING_PAID_ID_PREFIX
} from "../contract-takeover/contract-takeover-operating-source.adapter";
import { isHistoricalUpwardDraft } from "../contract-takeover/historical-upward-authority";
import { PrismaService } from "../database/prisma.service";
import {
  EXPENSE_CLAIM_APPROVAL_SOURCE_TYPE,
  EXPENSE_CLAIM_PAYMENT_EXECUTION_SOURCE_TYPE
} from "../expense-claim/expense-claim-operating-source.adapter";
import {
  OperatingLedgerService,
  type OperatingLedgerTransaction
} from "../operating-ledger/operating-ledger.service";
import {
  mapOperatingSourceSnapshot,
  OperatingSourceAdapterRegistry,
  type OperatingSourceAdapter,
  type OperatingSourceSnapshot
} from "../operating-ledger/operating-source-adapter";
import { OperatingSourceReplayService } from "../operating-ledger/operating-source-replay.service";
import { OperatingProjectionService } from "../operating-projection/operating-projection.service";
import type {
  OperatingProjectionAggregateView,
  OperatingProjectionV2AggregateView
} from "../operating-projection/operating-projection.reducer";
import { autoActivateProjectOperatingLedgerIfReadyInTransaction } from "../project/project-operating-activation";

export type BackfillMode = "dry_run" | "apply";

export interface HistoricalTakeoverBackfillOptions {
  mode?: BackfillMode;
  projectCode?: string;
  actorUserId?: string;
}

export interface HistoricalTakeoverBackfillServices {
  operatingLedger: Pick<
    OperatingLedgerService,
    "assertProjectFinanceAccessInTransaction" | "replayFromSourceInTransaction"
  >;
  registry: OperatingSourceAdapterRegistry;
  replayService: Pick<OperatingSourceReplayService, "compareProject">;
  audit: Pick<AuditService, "record">;
  operatingProjection?: Pick<OperatingProjectionService, "getProjectView">;
}

export interface BackfillCliArgs {
  mode: BackfillMode;
  projectCode?: string;
  actorUserId?: string;
  jsonOnly: boolean;
  help: boolean;
}

export interface BackfillPartyBBindingRecord {
  takeoverId: string;
  contractId: string;
  contractCode: string;
  contractName: string;
  contractVersionId: string;
  partyBName: string;
  existingSnapshotId: string | null;
  businessPartyId: string | null;
  businessPartyVersionId: string | null;
  businessPartyCreated: boolean;
  categoryAdded: boolean;
}

export interface BackfillSourceReplaySummary {
  sourceType: string;
  discovered: number;
  created: number;
  alreadyExisted: number;
}

export interface BackfillProjectMetricsSnapshot {
  operatingLedgerEffectiveDate: string | null;
  operatingFactCount: number;
  effectiveContractAmountYuan: string | null;
  knownEffectiveContractAmountYuan: string;
  unknownContractCount: number;
  settledCents: string;
  paidCents: string;
  unpaidCents: string;
  availableFundsCents: string | null;
  confirmedProjectOutflowsCents: string | null;
  netProjectCashPositionCents: string | null;
}

export interface BackfillProjectReport {
  projectId: string;
  projectCode: string;
  projectName: string;
  mode: BackfillMode;
  status:
    | "preview"
    | "applied"
    | "skipped_not_ready"
    | "blocked_missing_finance_actor";
  actorUserId: string | null;
  autoActivation: {
    alreadyActive: boolean;
    canActivate: boolean;
    activated: boolean;
    plannedEffectiveDate: string | null;
    effectiveDateAfter: string | null;
  };
  partyB: {
    unboundDownstreamTakeoversBefore: number;
    boundCount: number;
    bindings: BackfillPartyBBindingRecord[];
  };
  replay: {
    totalDiscovered: number;
    factsCreated: number;
    factsAlreadyExisted: number;
    expenseClaimsReplayed: number;
    expenseClaimApprovalsDiscovered: number;
    expenseClaimPaymentsDiscovered: number;
    historicalPaidFundsDecreaseImpactCount: number;
    historicalPaidLeftAvailableFundsUntouched: boolean;
    bySourceType: BackfillSourceReplaySummary[];
  };
  compareProject: {
    executed: boolean;
    consistent: boolean | null;
    expectedFacts: number | null;
    actualFacts: number | null;
    differenceCount: number | null;
  };
  before: BackfillProjectMetricsSnapshot;
  after: BackfillProjectMetricsSnapshot;
  auditLogRecorded: boolean;
  warnings: string[];
}

export interface HistoricalTakeoverBackfillReport {
  schemaVersion: 1;
  mode: BackfillMode;
  projectCodeFilter: string | null;
  executedAt: string;
  totals: {
    projectsScanned: number;
    projectsApplied: number;
    projectsSkippedNotReady: number;
    projectsBlockedMissingFinanceActor: number;
    projectsActivated: number;
    partyBBoundCount: number;
    factsCreated: number;
    factsAlreadyExisted: number;
    expenseClaimsReplayed: number;
    compareDiffTotal: number;
  };
  projects: BackfillProjectReport[];
}

const FINANCE_POSITION_PRIORITY = [
  "finance_director",
  "finance_accountant",
  "finance_staff"
] as const;

const APPROVED_EXPENSE_CLAIM_STATUSES = [
  "approved_pending_payment",
  "partially_paid",
  "paid",
  "offset_completed"
] as const;

const SOURCE_TYPES_WITH_ADJUSTMENT_LOOKUP = new Set([
  "project_upstream_fund_fact",
  "construction_enterprise_fee",
  "project_affiliate_contract_fact",
  "project_affiliate_settlement_fact",
  "project_affiliate_payment_fact",
  "project_necessary_expense_reserve_entry",
  "project_fund_dispute_entry"
]);

const SETTLEMENT_CONTRACT_TYPE_KEYS = new Set([
  "material_purchase",
  "equipment_rental",
  "labor_subcontract",
  "professional_subcontract",
  "other",
  "general_settlement"
]);

const BACKFILL_AUDIT_ACTION = "operating_ledger.historical_takeover_backfill.apply";
const BACKFILL_TRANSACTION_TIMEOUT_MS = 60_000;
const BACKFILL_TRANSACTION_MAX_WAIT_MS = 10_000;

function utcDateOnly(value: Date): Date {
  return new Date(`${value.toISOString().slice(0, 10)}T00:00:00.000Z`);
}

function isoDateOnly(value: Date | null | undefined): string | null {
  return value ? value.toISOString().slice(0, 10) : null;
}

function maxDate(left: Date, right: Date): Date {
  return left.getTime() >= right.getTime() ? left : right;
}

function jsonRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

function optionalText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isUpwardContractVersion(version: {
  signingSubjectType: string;
  draftData: Prisma.JsonValue;
}): boolean {
  return (
    version.signingSubjectType === "upward" ||
    isHistoricalUpwardDraft(version.draftData)
  );
}

function computePlannedAutoActivationDate(
  assignment: { effectiveFrom: Date } | null,
  participants: ReadonlyArray<{ effectiveFrom: Date; endedAt: Date | null }>
): string | null {
  if (!assignment || participants.length === 0) {
    return null;
  }
  const normalized = participants
    .map((participant) => ({
      start: utcDateOnly(participant.effectiveFrom),
      end: participant.endedAt ? utcDateOnly(participant.endedAt) : null
    }))
    .filter((interval) => interval.end === null || interval.end.getTime() > interval.start.getTime())
    .sort((left, right) => {
      const startDiff = left.start.getTime() - right.start.getTime();
      if (startDiff !== 0) return startDiff;
      const leftEnd = left.end ? left.end.getTime() : Number.POSITIVE_INFINITY;
      const rightEnd = right.end ? right.end.getTime() : Number.POSITIVE_INFINITY;
      return leftEnd - rightEnd;
    });
  if (normalized.length === 0) {
    return null;
  }
  const merged: Array<{ start: Date; end: Date | null }> = [];
  for (const interval of normalized) {
    const last = merged[merged.length - 1];
    if (!last) {
      merged.push({ ...interval });
      continue;
    }
    if (last.end === null) {
      continue;
    }
    if (interval.start.getTime() <= last.end.getTime()) {
      last.end =
        interval.end === null ? null : maxDate(last.end, interval.end);
    } else {
      merged.push({ ...interval });
    }
  }
  const unbounded = merged.find((interval) => interval.end === null);
  if (!unbounded) {
    return null;
  }
  const affiliateDate = utcDateOnly(assignment.effectiveFrom);
  return isoDateOnly(maxDate(affiliateDate, unbounded.start));
}

function addYuanStrings(left: string, right: string): string {
  const Decimal = Prisma.Decimal.clone({ precision: 60 });
  return new Decimal(left).plus(new Decimal(right)).toFixed(4);
}

type OperatingProjectionView =
  | OperatingProjectionAggregateView
  | OperatingProjectionV2AggregateView;

function sumProjectionDownstreamCommitment(
  view: OperatingProjectionView
): {
  effectiveContractAmountYuan: string | null;
  knownEffectiveContractAmountYuan: string;
  unknownContractCount: number;
} {
  const relationships = Array.isArray(view.relationshipTotals)
    ? view.relationshipTotals
    : [];
  const downstream = relationships.filter(
    (entry) => entry.relationship === "inside" || entry.relationship === "outside"
  );
  if (downstream.length > 0) {
    let known = "0.0000";
    let unknown = 0;
    for (const entry of downstream) {
      const knownEntry =
        "knownContractCommitmentYuan" in entry &&
        typeof entry.knownContractCommitmentYuan === "string"
          ? entry.knownContractCommitmentYuan
          : businessAmountFromLegacyCents(entry.contractCommitmentCents ?? "0") ?? "0.0000";
      known = addYuanStrings(known, knownEntry);
      unknown +=
        "unknownContractCommitmentCount" in entry &&
        typeof entry.unknownContractCommitmentCount === "number"
          ? entry.unknownContractCommitmentCount
          : 0;
    }
    return {
      effectiveContractAmountYuan: unknown === 0 ? known : null,
      knownEffectiveContractAmountYuan: known,
      unknownContractCount: unknown
    };
  }
  const known =
    "knownContractCommitmentYuan" in view.commitments &&
    typeof view.commitments.knownContractCommitmentYuan === "string"
      ? view.commitments.knownContractCommitmentYuan
      : businessAmountFromLegacyCents(view.commitments.contractCommitmentCents ?? "0") ?? "0.0000";
  const unknown =
    "unknownContractCommitmentCount" in view.commitments &&
    typeof view.commitments.unknownContractCommitmentCount === "number"
      ? view.commitments.unknownContractCommitmentCount
      : 0;
  return {
    effectiveContractAmountYuan: unknown === 0 ? known : null,
    knownEffectiveContractAmountYuan: known,
    unknownContractCount: unknown
  };
}

function metricsFromProjection(
  effectiveDate: string | null,
  operatingFactCount: number,
  view: OperatingProjectionView
): BackfillProjectMetricsSnapshot {
  const commitment = sumProjectionDownstreamCommitment(view);
  let settled = 0n;
  let paid = 0n;
  let unpaid = 0n;
  for (const row of view.contractDrilldown ?? []) {
    if (typeof row.settledCents === "string") {
      settled += BigInt(row.settledCents);
    }
    if (typeof row.paidCents === "string") {
      paid += BigInt(row.paidCents);
    }
    if (typeof row.unpaidCents === "string") {
      unpaid += BigInt(row.unpaidCents);
    }
  }
  return {
    operatingLedgerEffectiveDate: effectiveDate,
    operatingFactCount,
    effectiveContractAmountYuan: commitment.effectiveContractAmountYuan,
    knownEffectiveContractAmountYuan: commitment.knownEffectiveContractAmountYuan,
    unknownContractCount: commitment.unknownContractCount,
    settledCents: settled.toString(),
    paidCents: paid.toString(),
    unpaidCents: unpaid.toString(),
    availableFundsCents: view.distribution?.cashCeilingCents ?? null,
    confirmedProjectOutflowsCents:
      view.actualFunds?.confirmedProjectOutflowsCents ?? null,
    netProjectCashPositionCents:
      view.actualFunds?.netProjectCashPositionCents ?? null
  };
}

function summarizeTakeoversMetrics(
  effectiveDate: string | null,
  operatingFactCount: number,
  takeovers: ReadonlyArray<{
    takeover: {
      historicalSettledCents: bigint;
      historicalPaidCents: bigint;
      historicalAdvancePaidCents: bigint;
    };
    contract: {
      contractTypeKey: string | null;
    };
    version: {
      signingSubjectType: string;
      settlementMode?: string | null;
      draftData: Prisma.JsonValue;
      amountCents: bigint;
      amountYuan: Prisma.Decimal | null;
      numericProtocolVersion: number | null;
      amountLimitType: string | null;
    };
  }>,
  cashFallback: {
    availableFundsCents: string | null;
    confirmedProjectOutflowsCents: string | null;
    netProjectCashPositionCents: string | null;
  }
): BackfillProjectMetricsSnapshot {
  let knownYuan = "0.0000";
  let unknownCount = 0;
  let settled = 0n;
  let paid = 0n;
  let unpaid = 0n;

  for (const item of takeovers) {
    if (isUpwardContractVersion(item.version)) {
      continue;
    }
    const isUncapped =
      item.version.amountLimitType === "uncapped" ||
      item.version.amountLimitType === "unlimited";
    if (isUncapped) {
      unknownCount += 1;
    } else {
      const amountYuan =
        item.version.numericProtocolVersion === 2 && item.version.amountYuan !== null
          ? normalizeBusinessAmount(item.version.amountYuan.toString()) ?? "0.0000"
          : businessAmountFromLegacyCents(item.version.amountCents) ?? "0.0000";
      knownYuan = addYuanStrings(knownYuan, amountYuan);
    }

    const isSettlement =
      item.version.settlementMode === "direct_payment"
        ? false
        : item.version.settlementMode === "settlement_required"
          ? true
          : SETTLEMENT_CONTRACT_TYPE_KEYS.has(item.contract.contractTypeKey ?? "");
    if (isSettlement) {
      const rowSettled = BigInt(item.takeover.historicalSettledCents ?? 0n);
      const rowPaid = BigInt(item.takeover.historicalPaidCents ?? 0n);
      const rowUnpaid = rowSettled > rowPaid ? rowSettled - rowPaid : 0n;
      settled += rowSettled;
      paid += rowPaid;
      unpaid += rowUnpaid;
    }
  }

  return {
    operatingLedgerEffectiveDate: effectiveDate,
    operatingFactCount,
    effectiveContractAmountYuan: unknownCount === 0 ? knownYuan : null,
    knownEffectiveContractAmountYuan: knownYuan,
    unknownContractCount: unknownCount,
    settledCents: settled.toString(),
    paidCents: paid.toString(),
    unpaidCents: unpaid.toString(),
    availableFundsCents: cashFallback.availableFundsCents,
    confirmedProjectOutflowsCents: cashFallback.confirmedProjectOutflowsCents,
    netProjectCashPositionCents: cashFallback.netProjectCashPositionCents
  };
}

async function resolveProjectFinanceActor(
  prisma: PrismaService,
  projectId: string,
  explicitActorUserId?: string
): Promise<string | null> {
  const explicit = optionalText(explicitActorUserId);
  if (explicit) {
    return explicit;
  }

  const [members, projectPositions] = await Promise.all([
    typeof prisma.projectMember?.findMany === "function"
      ? prisma.projectMember.findMany({
          where: {
            projectId,
            positionKey: { in: [...FINANCE_POSITION_PRIORITY] }
          },
          select: { userId: true, positionKey: true }
        })
      : Promise.resolve([]),
    typeof prisma.userPosition?.findMany === "function" &&
    typeof prisma.position?.findMany === "function"
      ? (async () => {
          const positions = await prisma.position.findMany({
            where: { key: { in: [...FINANCE_POSITION_PRIORITY] } },
            select: { id: true, key: true }
          });
          if (!positions.length) return [];
          const keyById = new Map(positions.map((pos) => [pos.id, pos.key]));
          const rows = await prisma.userPosition.findMany({
            where: {
              projectId,
              positionId: { in: positions.map((pos) => pos.id) }
            },
            select: { userId: true, positionId: true }
          });
          return rows
            .map((row) => ({
              userId: row.userId,
              positionKey: keyById.get(row.positionId) ?? ""
            }))
            .filter((row) => row.positionKey.length > 0);
        })()
      : Promise.resolve([])
  ]);

  const candidates = [...members, ...projectPositions];
  if (candidates.length === 0) {
    return null;
  }

  const uniqueUserIds = [...new Set(candidates.map((candidate) => candidate.userId))];
  const activeUsers =
    typeof prisma.user?.findMany === "function"
      ? await prisma.user.findMany({
          where: { id: { in: uniqueUserIds }, isActive: true },
          select: { id: true }
        })
      : uniqueUserIds.map((id) => ({ id }));
  const activeSet = new Set(activeUsers.map((user) => user.id));

  for (const preferredRole of FINANCE_POSITION_PRIORITY) {
    const matched = candidates
      .filter(
        (candidate) =>
          candidate.positionKey === preferredRole && activeSet.has(candidate.userId)
      )
      .sort((left, right) => left.userId.localeCompare(right.userId))[0];
    if (matched) {
      return matched.userId;
    }
  }
  return null;
}

async function resolveMappedSourceInputForReplay(
  tx: OperatingLedgerTransaction,
  mapped: ReturnType<typeof mapOperatingSourceSnapshot>
): Promise<ReturnType<typeof mapOperatingSourceSnapshot>> {
  if (
    mapped.entryKind === "original" ||
    !SOURCE_TYPES_WITH_ADJUSTMENT_LOOKUP.has(mapped.input.sourceType)
  ) {
    return mapped;
  }
  const sourceBusinessId = mapped.input.adjustsFactId?.trim();
  if (!sourceBusinessId) {
    throw new BadRequestException("来源更正或冲销缺少原始来源编号");
  }
  const sourceSnapshot = mapped.input.sourceSnapshot;
  const sourceEntryKind =
    !Array.isArray(sourceSnapshot) &&
    typeof sourceSnapshot === "object" &&
    sourceSnapshot !== null
      ? sourceSnapshot.entryKind
      : undefined;
  if (
    mapped.input.sourceType === "project_upstream_fund_fact" &&
    sourceEntryKind === "reclassification"
  ) {
    const target = await tx.projectUpstreamFundFact.findFirst({
      where: {
        id: sourceBusinessId,
        projectId: mapped.input.projectId,
        factType: "unreconciled_receipt_difference",
        status: "pending_reconciliation"
      },
      select: { id: true }
    });
    if (!target) {
      throw new BadRequestException("上游资金重分类必须关联待核对到账差额原记录");
    }
    return {
      entryKind: "original",
      input: { ...mapped.input, adjustsFactId: undefined }
    };
  }
  const target = await tx.operatingFact.findUnique({
    where: {
      sourceType_sourceBusinessId: {
        sourceType: mapped.input.sourceType,
        sourceBusinessId
      }
    },
    select: { id: true }
  });
  if (!target) {
    throw new BadRequestException("来源更正或冲销引用的原始来源尚未进入经营事实账");
  }
  return {
    ...mapped,
    input: { ...mapped.input, adjustsFactId: target.id }
  };
}

interface LoadedTakeoverContext {
  takeover: {
    id: string;
    projectId: string;
    contractId: string;
    contractVersionId: string;
    historicalSettledCents: bigint;
    historicalPaidCents: bigint;
    historicalAdvancePaidCents: bigint;
    historicalInitialSettlementId: string | null;
    activatedAt: Date | null;
  };
  contract: {
    id: string;
    code: string | null;
    temporaryCode: string | null;
    name: string;
    counterparty: string | null;
    contractTypeKey: string | null;
  };
  version: {
    id: string;
    signingSubjectType: string;
    draftData: Prisma.JsonValue;
    amountCents: bigint;
    amountYuan: Prisma.Decimal | null;
    numericProtocolVersion: number | null;
    amountLimitType: string | null;
  };
  partyBSnapshot: {
    id: string;
    contractVersionId: string;
    displayOrder: number;
    businessPartyVersionId: string | null;
    snapshot: Prisma.JsonValue;
  } | null;
  hasSettlementEvidence: boolean;
}

async function loadConfirmedTakeoverContexts(
  client: Pick<
    Prisma.TransactionClient,
    | "contractTakeover"
    | "contract"
    | "contractVersion"
    | "contractPartySnapshot"
    | "contractTakeoverSettlementEvidence"
  >,
  projectId: string
): Promise<LoadedTakeoverContext[]> {
  const takeovers = await client.contractTakeover.findMany({
    where: {
      projectId,
      takeoverStatus: "confirmed",
      activatedAt: { not: null }
    },
    select: {
      id: true,
      projectId: true,
      contractId: true,
      contractVersionId: true,
      historicalSettledCents: true,
      historicalPaidCents: true,
      historicalAdvancePaidCents: true,
      historicalInitialSettlementId: true,
      activatedAt: true
    },
    orderBy: [{ activatedAt: "asc" }, { id: "asc" }]
  });
  if (takeovers.length === 0) {
    return [];
  }

  const contractIds = [...new Set(takeovers.map((row) => row.contractId))];
  const versionIds = [...new Set(takeovers.map((row) => row.contractVersionId))];
  const takeoverIds = takeovers.map((row) => row.id);

  const [contracts, versions, partyBSnapshots, settlementEvidences] = await Promise.all([
    client.contract.findMany({
      where: { id: { in: contractIds } },
      select: {
        id: true,
        code: true,
        temporaryCode: true,
        name: true,
        counterparty: true,
        contractTypeKey: true
      }
    }),
    client.contractVersion.findMany({
      where: { id: { in: versionIds } },
      select: {
        id: true,
        signingSubjectType: true,
        settlementMode: true,
        draftData: true,
        amountCents: true,
        amountYuan: true,
        numericProtocolVersion: true,
        amountLimitType: true
      }
    }),
    client.contractPartySnapshot.findMany({
      where: {
        contractVersionId: { in: versionIds },
        roleKey: "party_b"
      },
      select: {
        id: true,
        contractVersionId: true,
        displayOrder: true,
        businessPartyVersionId: true,
        snapshot: true
      },
      orderBy: [{ displayOrder: "asc" }, { id: "asc" }]
    }),
    typeof client.contractTakeoverSettlementEvidence?.findMany === "function"
      ? client.contractTakeoverSettlementEvidence.findMany({
          where: { takeoverId: { in: takeoverIds } },
          select: { takeoverId: true }
        })
      : Promise.resolve([])
  ]);

  const contractById = new Map(contracts.map((row) => [row.id, row]));
  const versionById = new Map(versions.map((row) => [row.id, row]));
  const firstPartyBByVersionId = new Map<string, (typeof partyBSnapshots)[number]>();
  for (const snapshot of partyBSnapshots) {
    if (!firstPartyBByVersionId.has(snapshot.contractVersionId)) {
      firstPartyBByVersionId.set(snapshot.contractVersionId, snapshot);
    }
  }
  const evidenceTakeoverIds = new Set(settlementEvidences.map((row) => row.takeoverId));

  const contexts: LoadedTakeoverContext[] = [];
  for (const takeover of takeovers) {
    const contract = contractById.get(takeover.contractId);
    const version = versionById.get(takeover.contractVersionId);
    if (!contract || !version) {
      continue;
    }
    contexts.push({
      takeover,
      contract,
      version,
      partyBSnapshot: firstPartyBByVersionId.get(takeover.contractVersionId) ?? null,
      hasSettlementEvidence: evidenceTakeoverIds.has(takeover.id)
    });
  }
  return contexts;
}

function findUnboundDownstreamTakeovers(
  contexts: readonly LoadedTakeoverContext[]
): LoadedTakeoverContext[] {
  return contexts.filter((item) => {
    if (isUpwardContractVersion(item.version)) {
      return false;
    }
    return !item.partyBSnapshot?.businessPartyVersionId;
  });
}

function extractPartyBDetails(item: LoadedTakeoverContext): {
  partyName: string;
  contactName?: string;
  contactPhone?: string;
  address?: string;
  bankName?: string;
  bankAccountName?: string;
  bankAccountNo?: string;
} {
  const snapshotRecord = jsonRecord(item.partyBSnapshot?.snapshot);
  const partyName =
    optionalText(snapshotRecord.name) ?? optionalText(item.contract.counterparty);
  if (!partyName) {
    throw new BadRequestException(
      `历史接管合同「${item.contract.code ?? item.contract.name}」缺少乙方单位名称，无法补绑受控往来单位`
    );
  }
  return {
    partyName,
    contactName: optionalText(snapshotRecord.contactName),
    contactPhone: optionalText(snapshotRecord.contactPhone),
    address: optionalText(snapshotRecord.address),
    bankName: optionalText(snapshotRecord.bankName) ?? optionalText(snapshotRecord.openingBank),
    bankAccountName: optionalText(snapshotRecord.bankAccountName),
    bankAccountNo:
      optionalText(snapshotRecord.bankAccountNo) ?? optionalText(snapshotRecord.bankAccount)
  };
}

async function countEligibleExpenseClaimSources(
  prisma: PrismaService,
  projectId: string
): Promise<{ approvals: number; payments: number }> {
  const claims = await prisma.expenseClaim.findMany({
    where: {
      projectId,
      claimType: { in: ["reimbursement", "incidental_expense"] },
      status: { in: [...APPROVED_EXPENSE_CLAIM_STATUSES] },
      approvedAt: { not: null },
      voidedAt: null
    },
    select: { id: true }
  });
  if (claims.length === 0) {
    return { approvals: 0, payments: 0 };
  }
  const payments = await prisma.expenseClaimPaymentExecution.count({
    where: { expenseClaimId: { in: claims.map((claim) => claim.id) } }
  });
  return { approvals: claims.length, payments };
}

async function tryReadProjection(
  services: HistoricalTakeoverBackfillServices,
  projectId: string,
  actorUserId: string | null
): Promise<OperatingProjectionView | null> {
  if (!services.operatingProjection || !actorUserId) {
    return null;
  }
  try {
    return await services.operatingProjection.getProjectView(actorUserId, {
      projectId,
      numericProtocolVersion: 2
    });
  } catch {
    return null;
  }
}

export async function runHistoricalTakeoverOperatingBackfill(
  prisma: PrismaService,
  services: HistoricalTakeoverBackfillServices,
  options: HistoricalTakeoverBackfillOptions = {}
): Promise<HistoricalTakeoverBackfillReport> {
  const mode: BackfillMode = options.mode ?? "dry_run";
  const projectCodeFilter = optionalText(options.projectCode) ?? null;

  services.registry.assertComplete();

  const projects = await prisma.project.findMany({
    where: {
      isActive: true,
      ...(projectCodeFilter ? { code: projectCodeFilter } : {})
    },
    select: {
      id: true,
      code: true,
      name: true,
      isActive: true,
      operatingLedgerEffectiveDate: true
    },
    orderBy: [{ code: "asc" }, { id: "asc" }]
  });

  if (projectCodeFilter && projects.length === 0) {
    throw new BadRequestException(`未找到编号为 ${projectCodeFilter} 的有效项目`);
  }

  const projectReports: BackfillProjectReport[] = [];

  for (const project of projects) {
    const warnings: string[] = [];
    const [
      assignment,
      participants,
      existingFactCount,
      takeoverContexts,
      expenseClaimCounts,
      resolvedActorUserId
    ] = await Promise.all([
      prisma.projectAffiliateAssignment.findFirst({
        where: { projectId: project.id, endedAt: null },
        orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }],
        select: { effectiveFrom: true }
      }),
      prisma.projectParticipatingCompany.findMany({
        where: { projectId: project.id },
        orderBy: [{ effectiveFrom: "asc" }, { id: "asc" }],
        select: { effectiveFrom: true, endedAt: true }
      }),
      prisma.operatingFact.count({
        where: { projectId: project.id, status: "confirmed" }
      }),
      loadConfirmedTakeoverContexts(prisma, project.id),
      countEligibleExpenseClaimSources(prisma, project.id),
      resolveProjectFinanceActor(prisma, project.id, options.actorUserId)
    ]);

    for (const item of takeoverContexts) {
      if (
        item.takeover.historicalSettledCents > 0n &&
        item.takeover.historicalInitialSettlementId &&
        !item.hasSettlementEvidence
      ) {
        warnings.push(
          `历史接管合同「${item.contract.code ?? item.contract.name}」有期初结算但缺少 ContractTakeoverSettlementEvidence，结算来源适配器将跳过该期初结算`
        );
      }
    }

    const alreadyActive = project.operatingLedgerEffectiveDate !== null;
    const plannedEffectiveDate = alreadyActive
      ? isoDateOnly(project.operatingLedgerEffectiveDate)
      : computePlannedAutoActivationDate(assignment, participants);
    const canActivate = !alreadyActive && plannedEffectiveDate !== null;

    const unboundTakeovers = findUnboundDownstreamTakeovers(takeoverContexts);
    const plannedBindings: BackfillPartyBBindingRecord[] = unboundTakeovers.map((item) => {
      const details = extractPartyBDetails(item);
      return {
        takeoverId: item.takeover.id,
        contractId: item.contract.id,
        contractCode: item.contract.code ?? item.contract.temporaryCode ?? item.contract.name,
        contractName: item.contract.name,
        contractVersionId: item.version.id,
        partyBName: details.partyName,
        existingSnapshotId: item.partyBSnapshot?.id ?? null,
        businessPartyId: null,
        businessPartyVersionId: null,
        businessPartyCreated: false,
        categoryAdded: false
      };
    });

    const beforeProjection =
      alreadyActive && resolvedActorUserId
        ? await tryReadProjection(services, project.id, resolvedActorUserId)
        : null;

    const beforeMetrics: BackfillProjectMetricsSnapshot = beforeProjection
      ? metricsFromProjection(
          isoDateOnly(project.operatingLedgerEffectiveDate),
          existingFactCount,
          beforeProjection
        )
      : {
          operatingLedgerEffectiveDate: isoDateOnly(project.operatingLedgerEffectiveDate),
          operatingFactCount: existingFactCount,
          effectiveContractAmountYuan: "0.0000",
          knownEffectiveContractAmountYuan: "0.0000",
          unknownContractCount: 0,
          settledCents: "0",
          paidCents: "0",
          unpaidCents: "0",
          availableFundsCents: "0",
          confirmedProjectOutflowsCents: "0",
          netProjectCashPositionCents: "0"
        };

    if (!alreadyActive && !canActivate) {
      warnings.push("项目尚未同时配置有效唯一施工企业与我方参与公司，无法自动启用经营账");
      projectReports.push({
        projectId: project.id,
        projectCode: project.code,
        projectName: project.name,
        mode,
        status: "skipped_not_ready",
        actorUserId: resolvedActorUserId,
        autoActivation: {
          alreadyActive: false,
          canActivate: false,
          activated: false,
          plannedEffectiveDate: null,
          effectiveDateAfter: null
        },
        partyB: {
          unboundDownstreamTakeoversBefore: unboundTakeovers.length,
          boundCount: 0,
          bindings: plannedBindings
        },
        replay: {
          totalDiscovered: 0,
          factsCreated: 0,
          factsAlreadyExisted: 0,
          expenseClaimsReplayed: 0,
          expenseClaimApprovalsDiscovered: expenseClaimCounts.approvals,
          expenseClaimPaymentsDiscovered: expenseClaimCounts.payments,
          historicalPaidFundsDecreaseImpactCount: 0,
          historicalPaidLeftAvailableFundsUntouched: true,
          bySourceType: []
        },
        compareProject: {
          executed: false,
          consistent: null,
          expectedFacts: null,
          actualFacts: null,
          differenceCount: null
        },
        before: beforeMetrics,
        after: beforeMetrics,
        auditLogRecorded: false,
        warnings
      });
      continue;
    }

    if (!resolvedActorUserId) {
      const missingMessage = `项目 ${project.code} 缺少有效项目财务操作人（finance_director/finance_accountant/finance_staff），请通过 --actor-user-id 指定或先配置项目财务角色`;
      if (mode === "apply") {
        throw new BadRequestException(missingMessage);
      }
      warnings.push(missingMessage);
      projectReports.push({
        projectId: project.id,
        projectCode: project.code,
        projectName: project.name,
        mode,
        status: "blocked_missing_finance_actor",
        actorUserId: null,
        autoActivation: {
          alreadyActive,
          canActivate,
          activated: false,
          plannedEffectiveDate,
          effectiveDateAfter: isoDateOnly(project.operatingLedgerEffectiveDate)
        },
        partyB: {
          unboundDownstreamTakeoversBefore: unboundTakeovers.length,
          boundCount: 0,
          bindings: plannedBindings
        },
        replay: {
          totalDiscovered: 0,
          factsCreated: 0,
          factsAlreadyExisted: 0,
          expenseClaimsReplayed: 0,
          expenseClaimApprovalsDiscovered: expenseClaimCounts.approvals,
          expenseClaimPaymentsDiscovered: expenseClaimCounts.payments,
          historicalPaidFundsDecreaseImpactCount: 0,
          historicalPaidLeftAvailableFundsUntouched: true,
          bySourceType: []
        },
        compareProject: {
          executed: false,
          consistent: null,
          expectedFacts: null,
          actualFacts: null,
          differenceCount: null
        },
        before: beforeMetrics,
        after: summarizeTakeoversMetrics(
          plannedEffectiveDate,
          existingFactCount,
          takeoverContexts,
          {
            availableFundsCents: beforeMetrics.availableFundsCents,
            confirmedProjectOutflowsCents: beforeMetrics.confirmedProjectOutflowsCents,
            netProjectCashPositionCents: beforeMetrics.netProjectCashPositionCents
          }
        ),
        auditLogRecorded: false,
        warnings
      });
      continue;
    }

    if (mode === "dry_run") {
      const previewMetrics = summarizeTakeoversMetrics(
        plannedEffectiveDate,
        existingFactCount,
        takeoverContexts,
        {
          availableFundsCents: beforeMetrics.availableFundsCents,
          confirmedProjectOutflowsCents: beforeMetrics.confirmedProjectOutflowsCents,
          netProjectCashPositionCents: beforeMetrics.netProjectCashPositionCents
        }
      );
      projectReports.push({
        projectId: project.id,
        projectCode: project.code,
        projectName: project.name,
        mode,
        status: "preview",
        actorUserId: resolvedActorUserId,
        autoActivation: {
          alreadyActive,
          canActivate,
          activated: false,
          plannedEffectiveDate,
          effectiveDateAfter: isoDateOnly(project.operatingLedgerEffectiveDate)
        },
        partyB: {
          unboundDownstreamTakeoversBefore: unboundTakeovers.length,
          boundCount: 0,
          bindings: plannedBindings
        },
        replay: {
          totalDiscovered: 0,
          factsCreated: 0,
          factsAlreadyExisted: 0,
          expenseClaimsReplayed: 0,
          expenseClaimApprovalsDiscovered: expenseClaimCounts.approvals,
          expenseClaimPaymentsDiscovered: expenseClaimCounts.payments,
          historicalPaidFundsDecreaseImpactCount: 0,
          historicalPaidLeftAvailableFundsUntouched: true,
          bySourceType: []
        },
        compareProject: {
          executed: false,
          consistent: null,
          expectedFacts: null,
          actualFacts: null,
          differenceCount: null
        },
        before: beforeMetrics,
        after: previewMetrics,
        auditLogRecorded: false,
        warnings
      });
      continue;
    }

    // --apply: execute steps 1-4 inside a single atomic transaction per project.
    const txOutcome = await prisma.$transaction(
      async (tx) => {
        const ledgerTx = tx as OperatingLedgerTransaction;
        await services.operatingLedger.assertProjectFinanceAccessInTransaction(
          ledgerTx,
          resolvedActorUserId,
          project.id
        );

        // Step 1: auto-activate operatingLedgerEffectiveDate if still NULL and ready.
        let activated = false;
        let effectiveDateAfter = project.operatingLedgerEffectiveDate;
        if (!effectiveDateAfter) {
          effectiveDateAfter = await autoActivateProjectOperatingLedgerIfReadyInTransaction(
            tx,
            {
              projectId: project.id,
              actorUserId: resolvedActorUserId,
              audit: services.audit,
              triggerSource: "contract_simple_takeover_approve"
            }
          );
          if (!effectiveDateAfter) {
            throw new BadRequestException(
              `项目 ${project.code} 自动启用经营账失败，请先核对施工企业与参与公司配置`
            );
          }
          activated = true;
        }

        // Step 2: bind missing party_b.businessPartyVersionId on confirmed downstream historical takeovers
        // without altering counterparty name snapshot or any contract amounts/dates.
        const txTakeoverContexts = await loadConfirmedTakeoverContexts(tx, project.id);
        const txUnboundTakeovers = findUnboundDownstreamTakeovers(txTakeoverContexts);
        const appliedBindings: BackfillPartyBBindingRecord[] = [];
        for (const item of txUnboundTakeovers) {
          const details = extractPartyBDetails(item);
          const ensured = await ensureDownstreamBusinessPartyInTransaction(
            tx,
            {
              projectId: project.id,
              actorUserId: resolvedActorUserId,
              partyName: details.partyName,
              contractTypeKey: item.contract.contractTypeKey,
              businessPartyVersionId: undefined,
              contactName: details.contactName,
              contactPhone: details.contactPhone,
              address: details.address,
              bankName: details.bankName,
              bankAccountName: details.bankAccountName,
              bankAccountNo: details.bankAccountNo,
              sourceLabel: "历史合同接管经营账受控回填",
              sourceBusinessType: "contract_takeover",
              sourceBusinessId: item.takeover.id
            },
            services.audit
          );
          if (!ensured?.businessPartyVersionId) {
            throw new BadRequestException(
              `历史接管合同「${item.contract.code ?? item.contract.name}」自动绑定受控合作单位失败`
            );
          }
          if (item.partyBSnapshot) {
            // Strictly update ONLY businessPartyVersionId; never mutate original snapshot JSON.
            await tx.contractPartySnapshot.update({
              where: { id: item.partyBSnapshot.id },
              data: { businessPartyVersionId: ensured.businessPartyVersionId }
            });
          } else {
            await tx.contractPartySnapshot.create({
              data: {
                contractVersionId: item.version.id,
                roleKey: "party_b",
                displayOrder: 0,
                businessPartyVersionId: ensured.businessPartyVersionId,
                snapshot: { name: details.partyName }
              }
            });
          }
          appliedBindings.push({
            takeoverId: item.takeover.id,
            contractId: item.contract.id,
            contractCode: item.contract.code ?? item.contract.temporaryCode ?? item.contract.name,
            contractName: item.contract.name,
            contractVersionId: item.version.id,
            partyBName: details.partyName,
            existingSnapshotId: item.partyBSnapshot?.id ?? null,
            businessPartyId: ensured.businessPartyId,
            businessPartyVersionId: ensured.businessPartyVersionId,
            businessPartyCreated: ensured.created,
            categoryAdded: ensured.categoryAdded
          });
        }

        // Step 3: idempotently replay all confirmed formal sources across every registered adapter.
        const bySourceType: BackfillSourceReplaySummary[] = [];
        let totalDiscovered = 0;
        let factsCreated = 0;
        let factsAlreadyExisted = 0;
        let expenseClaimsReplayed = 0;
        let expenseClaimApprovalsDiscovered = 0;
        let expenseClaimPaymentsDiscovered = 0;
        let historicalPaidFundsDecreaseImpactCount = 0;

        for (const adapter of services.registry.list()) {
          const summary = await replayAdapterSnapshotsInTransaction(
            ledgerTx,
            services.operatingLedger,
            adapter,
            project.id,
            resolvedActorUserId
          );
          if (summary.discovered > 0) {
            bySourceType.push({
              sourceType: summary.sourceType,
              discovered: summary.discovered,
              created: summary.created,
              alreadyExisted: summary.alreadyExisted
            });
          }
          totalDiscovered += summary.discovered;
          factsCreated += summary.created;
          factsAlreadyExisted += summary.alreadyExisted;
          historicalPaidFundsDecreaseImpactCount +=
            summary.historicalPaidFundsDecreaseImpactCount;
          if (summary.sourceType === EXPENSE_CLAIM_APPROVAL_SOURCE_TYPE) {
            expenseClaimApprovalsDiscovered += summary.discovered;
            expenseClaimsReplayed += summary.discovered;
          } else if (summary.sourceType === EXPENSE_CLAIM_PAYMENT_EXECUTION_SOURCE_TYPE) {
            expenseClaimPaymentsDiscovered += summary.discovered;
            expenseClaimsReplayed += summary.discovered;
          }
        }

        if (historicalPaidFundsDecreaseImpactCount > 0) {
          throw new BadRequestException(
            `红线拦截：项目 ${project.code} 历史合同期初已付产生了 ${historicalPaidFundsDecreaseImpactCount} 条资金扣减分录`
          );
        }

        const operatingFactCountAfter = await tx.operatingFact.count({
          where: { projectId: project.id, status: "confirmed" }
        });

        // Step 4: write audit log entry inside the same transaction.
        await services.audit.record(tx, {
          actorUserId: resolvedActorUserId,
          action: BACKFILL_AUDIT_ACTION,
          businessType: "project",
          businessId: project.id,
          metadata: {
            projectCode: project.code,
            projectName: project.name,
            autoActivatedOperatingLedger: activated,
            operatingLedgerEffectiveDate: isoDateOnly(effectiveDateAfter),
            partyBBoundCount: appliedBindings.length,
            partyBBindings: appliedBindings.map((binding) => ({
              takeoverId: binding.takeoverId,
              contractCode: binding.contractCode,
              partyBName: binding.partyBName,
              businessPartyId: binding.businessPartyId,
              businessPartyVersionId: binding.businessPartyVersionId,
              businessPartyCreated: binding.businessPartyCreated
            })),
            factsDiscovered: totalDiscovered,
            factsCreated,
            factsAlreadyExisted,
            expenseClaimsReplayed,
            operatingFactCountBefore: existingFactCount,
            operatingFactCountAfter,
            sourceBreakdown: bySourceType.map((entry) => ({
              sourceType: entry.sourceType,
              discovered: entry.discovered,
              created: entry.created,
              alreadyExisted: entry.alreadyExisted
            }))
          } as Prisma.InputJsonObject
        });

        return {
          activated,
          effectiveDateAfter: isoDateOnly(effectiveDateAfter),
          appliedBindings,
          totalDiscovered,
          factsCreated,
          factsAlreadyExisted,
          expenseClaimsReplayed,
          expenseClaimApprovalsDiscovered,
          expenseClaimPaymentsDiscovered,
          historicalPaidFundsDecreaseImpactCount,
          bySourceType,
          operatingFactCountAfter,
          txTakeoverContexts
        };
      },
      {
        timeout: BACKFILL_TRANSACTION_TIMEOUT_MS,
        maxWait: BACKFILL_TRANSACTION_MAX_WAIT_MS
      }
    );

    // Step 5: verify committed consistency with OperatingSourceReplayService.compareProject.
    const consistency = await services.replayService.compareProject(
      project.id,
      resolvedActorUserId
    );
    if (!consistency.consistent || consistency.summary.differenceCount !== 0) {
      const previewDiffs = consistency.differences
        .slice(0, 5)
        .map((diff) => `${diff.kind}:${diff.sourceType}/${diff.sourceBusinessCode}(${diff.message})`)
        .join("; ");
      throw new Error(
        `项目 ${project.code} 回填后一致性校验失败（differenceCount=${consistency.summary.differenceCount}）：${previewDiffs}`
      );
    }

    // Step 6: read post-apply projection metrics for structured summary output.
    const afterProjection = await tryReadProjection(
      services,
      project.id,
      resolvedActorUserId
    );
    const afterMetrics: BackfillProjectMetricsSnapshot = afterProjection
      ? metricsFromProjection(
          txOutcome.effectiveDateAfter,
          txOutcome.operatingFactCountAfter,
          afterProjection
        )
      : summarizeTakeoversMetrics(
          txOutcome.effectiveDateAfter,
          txOutcome.operatingFactCountAfter,
          txOutcome.txTakeoverContexts,
          {
            availableFundsCents: beforeMetrics.availableFundsCents,
            confirmedProjectOutflowsCents: beforeMetrics.confirmedProjectOutflowsCents,
            netProjectCashPositionCents: beforeMetrics.netProjectCashPositionCents
          }
        );

    projectReports.push({
      projectId: project.id,
      projectCode: project.code,
      projectName: project.name,
      mode,
      status: "applied",
      actorUserId: resolvedActorUserId,
      autoActivation: {
        alreadyActive,
        canActivate,
        activated: txOutcome.activated,
        plannedEffectiveDate,
        effectiveDateAfter: txOutcome.effectiveDateAfter
      },
      partyB: {
        unboundDownstreamTakeoversBefore: unboundTakeovers.length,
        boundCount: txOutcome.appliedBindings.length,
        bindings: txOutcome.appliedBindings
      },
      replay: {
        totalDiscovered: txOutcome.totalDiscovered,
        factsCreated: txOutcome.factsCreated,
        factsAlreadyExisted: txOutcome.factsAlreadyExisted,
        expenseClaimsReplayed: txOutcome.expenseClaimsReplayed,
        expenseClaimApprovalsDiscovered: txOutcome.expenseClaimApprovalsDiscovered,
        expenseClaimPaymentsDiscovered: txOutcome.expenseClaimPaymentsDiscovered,
        historicalPaidFundsDecreaseImpactCount:
          txOutcome.historicalPaidFundsDecreaseImpactCount,
        historicalPaidLeftAvailableFundsUntouched:
          txOutcome.historicalPaidFundsDecreaseImpactCount === 0,
        bySourceType: txOutcome.bySourceType
      },
      compareProject: {
        executed: true,
        consistent: consistency.consistent,
        expectedFacts: consistency.summary.expectedFacts,
        actualFacts: consistency.summary.actualFacts,
        differenceCount: consistency.summary.differenceCount
      },
      before: beforeMetrics,
      after: afterMetrics,
      auditLogRecorded: true,
      warnings
    });
  }

  return {
    schemaVersion: 1,
    mode,
    projectCodeFilter,
    executedAt: new Date().toISOString(),
    totals: {
      projectsScanned: projectReports.length,
      projectsApplied: projectReports.filter((row) => row.status === "applied").length,
      projectsSkippedNotReady: projectReports.filter((row) => row.status === "skipped_not_ready")
        .length,
      projectsBlockedMissingFinanceActor: projectReports.filter(
        (row) => row.status === "blocked_missing_finance_actor"
      ).length,
      projectsActivated: projectReports.filter((row) => row.autoActivation.activated).length,
      partyBBoundCount: projectReports.reduce((sum, row) => sum + row.partyB.boundCount, 0),
      factsCreated: projectReports.reduce((sum, row) => sum + row.replay.factsCreated, 0),
      factsAlreadyExisted: projectReports.reduce(
        (sum, row) => sum + row.replay.factsAlreadyExisted,
        0
      ),
      expenseClaimsReplayed: projectReports.reduce(
        (sum, row) => sum + row.replay.expenseClaimsReplayed,
        0
      ),
      compareDiffTotal: projectReports.reduce(
        (sum, row) => sum + (row.compareProject.differenceCount ?? 0),
        0
      )
    },
    projects: projectReports
  };
}

async function replayAdapterSnapshotsInTransaction(
  tx: OperatingLedgerTransaction,
  operatingLedger: HistoricalTakeoverBackfillServices["operatingLedger"],
  adapter: OperatingSourceAdapter,
  projectId: string,
  actorUserId: string
): Promise<
  BackfillSourceReplaySummary & { historicalPaidFundsDecreaseImpactCount: number }
> {
  const discoveredSnapshots = await adapter.readProjectSnapshots(tx, projectId);
  if (discoveredSnapshots.length === 0) {
    return {
      sourceType: adapter.sourceType,
      discovered: 0,
      created: 0,
      alreadyExisted: 0,
      historicalPaidFundsDecreaseImpactCount: 0
    };
  }

  const originals: OperatingSourceSnapshot[] = [];
  const adjustments: OperatingSourceSnapshot[] = [];
  for (const snapshot of discoveredSnapshots) {
    const initialMapped = mapOperatingSourceSnapshot(adapter, snapshot);
    if (initialMapped.entryKind === "original") {
      originals.push(snapshot);
    } else {
      adjustments.push(snapshot);
    }
  }

  let created = 0;
  let alreadyExisted = 0;
  let historicalPaidFundsDecreaseImpactCount = 0;

  for (const snapshot of [...originals, ...adjustments]) {
    const locator = {
      projectId,
      sourceType: snapshot.sourceType,
      sourceBusinessId: snapshot.sourceBusinessId
    };
    if (adapter.sourceType === CONTRACT_WORK_COMPLETION_SOURCE) {
      const existingWorkCompletion = await tx.operatingFact.findUnique({
        where: {
          sourceType_sourceBusinessId: {
            sourceType: locator.sourceType,
            sourceBusinessId: locator.sourceBusinessId
          }
        },
        select: { id: true }
      });
      if (existingWorkCompletion) {
        alreadyExisted += 1;
        continue;
      }
    }

    const freshSnapshot = (await adapter.readSourceSnapshot(tx, locator)) ?? snapshot;
    const mapped = await resolveMappedSourceInputForReplay(
      tx,
      mapOperatingSourceSnapshot(adapter, freshSnapshot, locator)
    );

    if (
      mapped.input.sourceType === CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE &&
      mapped.input.sourceBusinessId.startsWith(SIMPLE_TAKEOVER_OPENING_PAID_ID_PREFIX)
    ) {
      for (const impact of mapped.input.impacts) {
        if (impact.impactKind.endsWith("_funds_decrease")) {
          historicalPaidFundsDecreaseImpactCount += 1;
        }
      }
    }

    const writeResult = await operatingLedger.replayFromSourceInTransaction(
      tx,
      mapped.input,
      actorUserId,
      mapped.entryKind
    );
    if (writeResult.created) {
      created += 1;
    } else {
      alreadyExisted += 1;
    }
  }

  return {
    sourceType: adapter.sourceType,
    discovered: discoveredSnapshots.length,
    created,
    alreadyExisted,
    historicalPaidFundsDecreaseImpactCount
  };
}

export function parseBackfillCliArgs(argv: readonly string[]): BackfillCliArgs {
  let sawDryRun = false;
  let sawApply = false;
  let projectCode: string | undefined;
  let actorUserId: string | undefined;
  let jsonOnly = false;
  let help = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--dry-run") {
      sawDryRun = true;
      continue;
    }
    if (arg === "--apply") {
      sawApply = true;
      continue;
    }
    if (arg === "--json") {
      jsonOnly = true;
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (arg === "--project-code" || arg.startsWith("--project-code=")) {
      const value = arg.includes("=") ? arg.slice("--project-code=".length) : argv[index + 1];
      if (!value || value.startsWith("--")) {
        throw new Error("参数 --project-code 缺少项目编号");
      }
      projectCode = value.trim();
      if (!arg.includes("=")) index += 1;
      continue;
    }
    if (arg === "--actor-user-id" || arg.startsWith("--actor-user-id=")) {
      const value = arg.includes("=") ? arg.slice("--actor-user-id=".length) : argv[index + 1];
      if (!value || value.startsWith("--")) {
        throw new Error("参数 --actor-user-id 缺少用户标识");
      }
      actorUserId = value.trim();
      if (!arg.includes("=")) index += 1;
      continue;
    }
    throw new Error(`不支持的参数：${arg}`);
  }

  if (sawDryRun && sawApply) {
    throw new Error("--dry-run 与 --apply 不能同时指定");
  }

  return {
    mode: sawApply ? "apply" : "dry_run",
    ...(projectCode ? { projectCode } : {}),
    ...(actorUserId ? { actorUserId } : {}),
    jsonOnly,
    help
  };
}

function formatCentsYuan(cents: string | null): string {
  if (cents === null) return "-";
  const value = BigInt(cents);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const integer = abs / 100n;
  const fraction = (abs % 100n).toString().padStart(2, "0");
  return `${negative ? "-" : ""}${integer.toString()}.${fraction}`;
}

export function formatBackfillReportTable(report: HistoricalTakeoverBackfillReport): string {
  const lines: string[] = [
    `[historical-takeover-operating-backfill] mode=${report.mode} filter=${report.projectCodeFilter ?? "ALL"} scanned=${report.totals.projectsScanned} applied=${report.totals.projectsApplied} activated=${report.totals.projectsActivated} partyB_bound=${report.totals.partyBBoundCount} facts_created=${report.totals.factsCreated} facts_existing=${report.totals.factsAlreadyExisted} expense_replayed=${report.totals.expenseClaimsReplayed} compare_diffs=${report.totals.compareDiffTotal}`,
    "PROJECT | STATUS | EFF_DATE(B->A) | PARTY_B_BOUND | FACTS(B->A) | CONTRACT_YUAN | SETTLED | PAID | UNPAID | AVAIL_FUNDS(B->A) | EXPENSE | DIFFS"
  ];
  for (const row of report.projects) {
    const effTransition = `${row.before.operatingLedgerEffectiveDate ?? "NULL"}->${row.after.operatingLedgerEffectiveDate ?? "NULL"}`;
    const factsTransition = `${row.before.operatingFactCount}->${row.after.operatingFactCount}`;
    const contractLabel =
      row.after.unknownContractCount > 0
        ? `${row.after.knownEffectiveContractAmountYuan}+${row.after.unknownContractCount}uncapped`
        : row.after.knownEffectiveContractAmountYuan;
    const availTransition = `${formatCentsYuan(row.before.availableFundsCents)}->${formatCentsYuan(row.after.availableFundsCents)}`;
    const expenseLabel =
      report.mode === "apply"
        ? String(row.replay.expenseClaimsReplayed)
        : `${row.replay.expenseClaimApprovalsDiscovered}+${row.replay.expenseClaimPaymentsDiscovered}`;
    const diffLabel =
      row.compareProject.differenceCount === null
        ? "-"
        : String(row.compareProject.differenceCount);
    lines.push(
      [
        row.projectCode,
        row.status,
        effTransition,
        `${row.partyB.boundCount}/${row.partyB.unboundDownstreamTakeoversBefore}`,
        factsTransition,
        contractLabel,
        formatCentsYuan(row.after.settledCents),
        formatCentsYuan(row.after.paidCents),
        formatCentsYuan(row.after.unpaidCents),
        availTransition,
        expenseLabel,
        diffLabel
      ].join(" | ")
    );
  }
  return lines.join("\n");
}

function usageText(): string {
  return [
    "用法：node dist/scripts/backfill-historical-takeover-operating-ledger.js [选项]",
    "",
    "默认模式为 --dry-run（严格只读，零写入）；显式传入 --apply 才执行事务回填。",
    "",
    "选项：",
    "  --dry-run                  仅预览回填计划（默认，严格只读）",
    "  --apply                    按项目在事务内执行自动启用、补绑乙方主数据、幂等重放并校验 0 差异",
    "  --project-code <CODE>      仅处理指定项目编号（例如 JGXM-001）",
    "  --actor-user-id <USER_ID>  指定执行重放/核验的项目财务操作人（省略时按项目自动选择有效财务角色）",
    "  --json                     仅输出结构化 JSON 报告",
    "  -h, --help                 显示此帮助信息"
  ].join("\n");
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const cli = parseBackfillCliArgs(argv);
  if (cli.help) {
    process.stdout.write(`${usageText()}\n`);
    return;
  }
  if (cli.mode === "apply" && !process.env.OPERATING_LEDGER_DB_WRITE_SECRET?.trim()) {
    throw new Error("执行 --apply 前必须配置 OPERATING_LEDGER_DB_WRITE_SECRET");
  }

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ["error", "warn"]
  });
  try {
    const prisma = app.get(PrismaService);
    const operatingLedger = app.get(OperatingLedgerService);
    const registry = app.get(OperatingSourceAdapterRegistry);
    const replayService = app.get(OperatingSourceReplayService);
    const audit = app.get(AuditService);
    const operatingProjection = app.get(OperatingProjectionService);

    const report = await runHistoricalTakeoverOperatingBackfill(
      prisma,
      {
        operatingLedger,
        registry,
        replayService,
        audit,
        operatingProjection
      },
      {
        mode: cli.mode,
        projectCode: cli.projectCode,
        actorUserId: cli.actorUserId
      }
    );

    if (cli.jsonOnly) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(`${formatBackfillReportTable(report)}\n\n`);
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    }
  } finally {
    await app.close();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    process.stderr.write(
      `[historical-takeover-operating-backfill] 失败：${error instanceof Error ? error.message : String(error)}\n`
    );
    process.exitCode = 1;
  });
}
