import { createHash, randomUUID } from "node:crypto";

import { Prisma } from "@prisma/client";
import type { ProjectStage } from "@jiangkong/shared-domain";

import { resolveProjectCloseImpactPolicy } from "./project-close-impact-policy";
import { requireLegacyOperatingCents } from "../operating-ledger/operating-money-protocol";

type NewOperatingImpact = Readonly<{
  id: string;
  projectId: string;
  sourceType: string;
  sourceBusinessId: string;
  sourceImpactKey: string;
  impactKind: string;
  amountCents: bigint | null;
  numericProtocolVersion?: number;
  amountYuan?: string | null;
  direction: string;
  subjectId?: string;
  observedAt: Date;
  actorUserId: string;
}>;

type ParticipationChange = Readonly<{
  projectId: string;
  participantId: string;
  companyEntityId: string;
  companyEntityVersionId: string;
  effectiveFrom: Date;
  endedAt: Date | null;
  mutation: "added" | "ended" | "removed";
  observedAt: Date;
  actorUserId: string;
}>;

type InvalidationSource = Readonly<{
  projectId: string;
  sourceType: string;
  sourceId: string;
  sourceFingerprint: string;
  reason: string;
  affectedStages: readonly ProjectStage[];
  observedAt: Date;
  actorUserId: string;
  basis: Prisma.InputJsonObject;
  requiresObservedAfterProjectionCutoff: boolean;
}>;

export async function invalidateProjectCloseForOperatingImpact(
  tx: Prisma.TransactionClient,
  impact: NewOperatingImpact
): Promise<void> {
  await invalidateOperatingImpact(tx, impact);
}

/**
 * Scope this closure to ONE sequential source-envelope write, never a transaction-wide
 * or service-wide cache. The aggregate row lock remains held until transaction end.
 * No stage commands may be interleaved inside that envelope. Only stages proven not
 * completed under that lock are remembered; completed stages retain per-impact cutoff checks.
 */
export function createOperatingImpactInvalidator(
  tx: Prisma.TransactionClient,
  projectId: string
): (impact: NewOperatingImpact) => Promise<void> {
  const inactiveStages = new Set<ProjectStage>();
  return async (impact) => {
    if (impact.projectId !== projectId) throw new Error("经营影响与当前写入项目不一致");
    await invalidateOperatingImpact(tx, impact, inactiveStages);
  };
}

async function invalidateOperatingImpact(
  tx: Prisma.TransactionClient,
  impact: NewOperatingImpact,
  inactiveStages?: Set<ProjectStage>
): Promise<void> {
  const policy = resolveProjectCloseImpactPolicy(impact.impactKind);
  if (policy.affectedStages.length === 0) return;
  if (inactiveStages && policy.affectedStages.every(stage => inactiveStages.has(stage))) return;
  await appendProjectCloseInvalidation(tx, {
    projectId: impact.projectId,
    sourceType: impact.sourceType,
    sourceId: `${impact.sourceBusinessId}:${impact.sourceImpactKey}`,
    sourceFingerprint: fingerprint({
      impactKind: impact.impactKind,
      ...(impact.numericProtocolVersion === 2
        ? { numericProtocolVersion: 2, amountYuan: impact.amountYuan }
        : { amountCents: requireLegacyOperatingCents(impact).toString() }),
      direction: impact.direction,
      subjectId: impact.subjectId ?? null
    }),
    reason: policy.reason,
    affectedStages: policy.affectedStages,
    observedAt: impact.observedAt,
    actorUserId: impact.actorUserId,
    basis: { operatingImpactEntryId: impact.id },
    requiresObservedAfterProjectionCutoff: true
  }, inactiveStages);
}

export async function invalidateProjectCloseForParticipationChange(
  tx: Prisma.TransactionClient,
  change: ParticipationChange
): Promise<void> {
  await appendProjectCloseInvalidation(tx, {
    projectId: change.projectId,
    sourceType: "project_participating_company",
    sourceId: change.participantId,
    sourceFingerprint: projectParticipationChangeFingerprint(change),
    reason: "项目参与公司或分配关系发生变化",
    affectedStages: ["profit_distribution_completed", "project_funds_cleared"],
    observedAt: change.observedAt,
    actorUserId: change.actorUserId,
    basis: {
      projectParticipatingCompanyId: change.participantId,
      mutation: change.mutation
    },
    requiresObservedAfterProjectionCutoff: false
  });
}

export function projectParticipationChangeFingerprint(change: Pick<
  ParticipationChange,
  "companyEntityId" | "companyEntityVersionId" | "effectiveFrom" | "endedAt" | "mutation"
>): string {
  return fingerprint({
    companyEntityId: change.companyEntityId,
    companyEntityVersionId: change.companyEntityVersionId,
    effectiveFrom: change.effectiveFrom.toISOString(),
    endedAt: change.endedAt?.toISOString() ?? null,
    mutation: change.mutation
  });
}

export type ProjectCashReturnCloseEventInput = Readonly<{
  id: string;
  projectId: string;
  openingTreatment: string;
  grossReturnedAmountCents: bigint;
  handlingFeeAmountCents: bigint;
  netCashReceivedCents: bigint;
  reduceOriginalCost: boolean;
  event: "confirmed" | "reversed";
  observedAt: Date;
}>;

export function projectCashReturnCloseImpactDescriptor(
  input: ProjectCashReturnCloseEventInput
): Readonly<{
  sourceType: "project_cash_return";
  sourceId: string;
  sourceFingerprint: string;
  reason: string;
  affectedStages: readonly ProjectStage[];
}> {
  const policy = resolveProjectCloseImpactPolicy("confirmed_cost");
  return {
    sourceType: "project_cash_return",
    sourceId: `${input.id}:${input.event}`,
    sourceFingerprint: fingerprint({
      event: input.event,
      openingTreatment: input.openingTreatment,
      grossReturnedAmountCents: input.grossReturnedAmountCents.toString(),
      handlingFeeAmountCents: input.handlingFeeAmountCents.toString(),
      netCashReceivedCents: input.netCashReceivedCents.toString(),
      reduceOriginalCost: input.reduceOriginalCost,
      observedAt: input.observedAt.toISOString()
    }),
    reason:
      input.event === "reversed"
        ? "项目现金回流发生冲销，项目成本与现金发生变化"
        : "项目现金回流确认生效，项目成本与现金发生变化",
    affectedStages: policy.affectedStages
  };
}

export type NonOperatingIncomeCloseEventInput = Readonly<{
  id: string;
  projectId: string;
  openingTreatment: string;
  accountKind: string;
  companyEntityId: string | null;
  amountCents: bigint;
  event: "confirmed" | "reversed";
  observedAt: Date;
}>;

export function nonOperatingIncomeCloseImpactDescriptor(
  input: NonOperatingIncomeCloseEventInput
): Readonly<{
  sourceType: "non_operating_income";
  sourceId: string;
  sourceFingerprint: string;
  reason: string;
  affectedStages: readonly ProjectStage[];
}> {
  const policy = resolveProjectCloseImpactPolicy("non_operating_income");
  return {
    sourceType: "non_operating_income",
    sourceId: `${input.id}:${input.event}`,
    sourceFingerprint: fingerprint({
      event: input.event,
      openingTreatment: input.openingTreatment,
      accountKind: input.accountKind,
      companyEntityId: input.companyEntityId,
      amountCents: input.amountCents.toString(),
      observedAt: input.observedAt.toISOString()
    }),
    reason:
      input.event === "reversed"
        ? "项目营业外收入发生冲销，项目盈亏与资金发生变化"
        : policy.reason,
    affectedStages: policy.affectedStages
  };
}

export async function invalidateProjectCloseForProjectCashReturn(
  tx: Prisma.TransactionClient,
  input: ProjectCashReturnCloseEventInput & { actorUserId: string }
): Promise<void> {
  if (!(await hasCompletedProjectCloseStage(tx, input.projectId))) return;
  const descriptor = projectCashReturnCloseImpactDescriptor(input);
  await appendProjectCloseInvalidation(tx, {
    projectId: input.projectId,
    sourceType: descriptor.sourceType,
    sourceId: descriptor.sourceId,
    sourceFingerprint: descriptor.sourceFingerprint,
    reason: descriptor.reason,
    affectedStages: descriptor.affectedStages,
    observedAt: input.observedAt,
    actorUserId: input.actorUserId,
    basis: { projectCashReturnId: input.id, event: input.event },
    requiresObservedAfterProjectionCutoff: true
  });
}

export type ContractLegacyDebtOffsetCloseEventInput = Readonly<{
  id: string;
  projectId: string;
  sourceKind: string;
  linkedCompanyEntityId: string | null;
  amountCents: bigint;
  event: "confirmed" | "reversed";
  observedAt: Date;
}>;

export function contractLegacyDebtOffsetCloseImpactDescriptor(
  input: ContractLegacyDebtOffsetCloseEventInput
): Readonly<{
  sourceType: "contract_legacy_debt_offset";
  sourceId: string;
  sourceFingerprint: string;
  reason: string;
  affectedStages: readonly ProjectStage[];
}> {
  const policy = resolveProjectCloseImpactPolicy("confirmed_cost");
  return {
    sourceType: "contract_legacy_debt_offset",
    sourceId: `${input.id}:${input.event}`,
    sourceFingerprint: fingerprint({
      event: input.event,
      sourceKind: input.sourceKind,
      linkedCompanyEntityId: input.linkedCompanyEntityId,
      amountCents: input.amountCents.toString(),
      observedAt: input.observedAt.toISOString()
    }),
    reason:
      input.event === "reversed"
        ? "合同冲抵系统外老项目旧欠核销发生冲销，项目成本发生变化"
        : "合同冲抵系统外老项目旧欠核销确认生效，项目成本发生变化",
    affectedStages: policy.affectedStages
  };
}

export async function invalidateProjectCloseForContractLegacyDebtOffset(
  tx: Prisma.TransactionClient,
  input: ContractLegacyDebtOffsetCloseEventInput & { actorUserId: string }
): Promise<void> {
  if (!(await hasCompletedProjectCloseStage(tx, input.projectId))) return;
  const descriptor = contractLegacyDebtOffsetCloseImpactDescriptor(input);
  await appendProjectCloseInvalidation(tx, {
    projectId: input.projectId,
    sourceType: descriptor.sourceType,
    sourceId: descriptor.sourceId,
    sourceFingerprint: descriptor.sourceFingerprint,
    reason: descriptor.reason,
    affectedStages: descriptor.affectedStages,
    observedAt: input.observedAt,
    actorUserId: input.actorUserId,
    basis: { contractLegacyDebtOffsetId: input.id, event: input.event },
    requiresObservedAfterProjectionCutoff: true
  });
}

export async function invalidateProjectCloseForNonOperatingIncome(
  tx: Prisma.TransactionClient,
  input: NonOperatingIncomeCloseEventInput & { actorUserId: string }
): Promise<void> {
  if (!(await hasCompletedProjectCloseStage(tx, input.projectId))) return;
  const descriptor = nonOperatingIncomeCloseImpactDescriptor(input);
  await appendProjectCloseInvalidation(tx, {
    projectId: input.projectId,
    sourceType: descriptor.sourceType,
    sourceId: descriptor.sourceId,
    sourceFingerprint: descriptor.sourceFingerprint,
    reason: descriptor.reason,
    affectedStages: descriptor.affectedStages,
    observedAt: input.observedAt,
    actorUserId: input.actorUserId,
    basis: { nonOperatingIncomeId: input.id, event: input.event },
    requiresObservedAfterProjectionCutoff: true
  });
}

export type OfflinePaidBackfillCloseEventInput = Readonly<{
  id: string;
  projectId: string;
  businessType: string;
  openingTreatment: string;
  accountKind: string;
  companyEntityId: string | null;
  paidAmountCents: bigint;
  loanOffsetAmountCents: bigint;
  event: "confirmed" | "reversed";
  observedAt: Date;
}>;

export function offlinePaidBackfillCloseImpactDescriptor(
  input: OfflinePaidBackfillCloseEventInput
): Readonly<{
  sourceType: "offline_paid_backfill";
  sourceId: string;
  sourceFingerprint: string;
  reason: string;
  affectedStages: readonly ProjectStage[];
}> {
  const policy = resolveProjectCloseImpactPolicy("confirmed_cost");
  return {
    sourceType: "offline_paid_backfill",
    sourceId: `${input.id}:${input.event}`,
    sourceFingerprint: fingerprint({
      event: input.event,
      businessType: input.businessType,
      openingTreatment: input.openingTreatment,
      accountKind: input.accountKind,
      companyEntityId: input.companyEntityId,
      paidAmountCents: input.paidAmountCents.toString(),
      loanOffsetAmountCents: input.loanOffsetAmountCents.toString(),
      observedAt: input.observedAt.toISOString()
    }),
    reason:
      input.event === "reversed"
        ? "线下已付补录发生冲销，项目成本与资金发生变化"
        : "线下已付补录确认生效，项目成本与资金发生变化",
    affectedStages: policy.affectedStages
  };
}

export async function invalidateProjectCloseForOfflinePaidBackfill(
  tx: Prisma.TransactionClient,
  input: OfflinePaidBackfillCloseEventInput & { actorUserId: string }
): Promise<void> {
  if (!(await hasCompletedProjectCloseStage(tx, input.projectId))) return;
  const descriptor = offlinePaidBackfillCloseImpactDescriptor(input);
  await appendProjectCloseInvalidation(tx, {
    projectId: input.projectId,
    sourceType: descriptor.sourceType,
    sourceId: descriptor.sourceId,
    sourceFingerprint: descriptor.sourceFingerprint,
    reason: descriptor.reason,
    affectedStages: descriptor.affectedStages,
    observedAt: input.observedAt,
    actorUserId: input.actorUserId,
    basis: { offlinePaidBackfillId: input.id, event: input.event },
    requiresObservedAfterProjectionCutoff: true
  });
}

async function hasCompletedProjectCloseStage(
  tx: Prisma.TransactionClient,
  projectId: string
): Promise<boolean> {
  const client = tx as unknown as {
    projectCloseAggregate?: { upsert?: unknown };
    projectCloseStageVersion?: Prisma.TransactionClient["projectCloseStageVersion"];
    projectCloseImpact?: { findUnique?: unknown };
  };
  if (
    typeof client.projectCloseAggregate?.upsert !== "function" ||
    typeof client.projectCloseStageVersion?.findFirst !== "function" ||
    typeof client.projectCloseImpact?.findUnique !== "function"
  ) {
    return false;
  }
  const completed = await client.projectCloseStageVersion.findFirst({
    where: { projectId, status: "completed" },
    select: { id: true }
  });
  return Boolean(completed);
}

async function appendProjectCloseInvalidation(
  tx: Prisma.TransactionClient,
  source: InvalidationSource,
  inactiveStages?: Set<ProjectStage>
): Promise<void> {
  await tx.projectCloseAggregate.upsert({
    where: { projectId: source.projectId },
    create: { projectId: source.projectId },
    update: {}
  });
  await tx.$executeRaw(Prisma.sql`
    SELECT 1 FROM "ProjectCloseAggregate"
    WHERE "projectId" = ${source.projectId}
    FOR UPDATE
  `);
  const existing = await tx.projectCloseImpact.findUnique({
    where: {
      projectId_sourceType_sourceId_sourceFingerprint: {
        projectId: source.projectId,
        sourceType: source.sourceType,
        sourceId: source.sourceId,
        sourceFingerprint: source.sourceFingerprint
      }
    },
    select: { id: true }
  });
  if (existing) return;

  const versions = await tx.projectCloseStageVersion.findMany({
    where: {
      projectId: source.projectId,
      stageKey: { in: [...source.affectedStages] }
    },
    select: {
      id: true, stageKey: true, revision: true, status: true,
      projectionReadAt: true, projectionCutoffAt: true, projectionFingerprint: true,
      amountSnapshot: true, stateSnapshot: true
    },
    orderBy: [{ stageKey: "asc" }, { revision: "desc" }]
  });
  const latest = new Map<ProjectStage, typeof versions[number]>();
  for (const version of versions) {
    const stageKey = version.stageKey as ProjectStage;
    if (!latest.has(stageKey)) latest.set(stageKey, version);
  }
  // This observation is safe only after the aggregate lock and latest-version read.
  for (const stageKey of source.affectedStages) {
    if (latest.get(stageKey)?.status !== "completed") inactiveStages?.add(stageKey);
  }
  const affectedStages = source.affectedStages.filter((stageKey) => {
    const version = latest.get(stageKey);
    return version?.status === "completed" &&
      (!source.requiresObservedAfterProjectionCutoff ||
        version.projectionCutoffAt < source.observedAt);
  });
  if (affectedStages.length === 0) return;

  const projectionFingerprint = affectedStages
    .map((stageKey) => latest.get(stageKey)?.projectionFingerprint)
    .find((value): value is string => Boolean(value)) ?? source.sourceFingerprint;
  const closeImpact = await tx.projectCloseImpact.create({
    data: {
      projectId: source.projectId,
      sourceType: source.sourceType,
      sourceId: source.sourceId,
      sourceFingerprint: source.sourceFingerprint,
      reason: source.reason,
      affectedStages: [...affectedStages],
      observedAt: source.observedAt,
      projectionFingerprint,
      idempotencyKey: randomUUID(),
      payloadFingerprint: fingerprint({
        sourceFingerprint: source.sourceFingerprint,
        affectedStages,
        observedAt: source.observedAt.toISOString()
      })
    }
  });

  for (const stageKey of affectedStages) {
    const previous = latest.get(stageKey)!;
    await tx.projectCloseStageVersion.create({
      data: {
        projectId: source.projectId,
        stageKey,
        revision: previous.revision + 1,
        status: "needs_reconfirmation",
        previousVersionId: previous.id,
        projectionReadAt: previous.projectionReadAt,
        projectionCutoffAt: previous.projectionCutoffAt,
        projectionFingerprint: previous.projectionFingerprint,
        amountSnapshot: previous.amountSnapshot as Prisma.InputJsonValue,
        stateSnapshot: previous.stateSnapshot as Prisma.InputJsonValue,
        basisSnapshot: {
          reason: source.reason,
          projectCloseImpactId: closeImpact.id,
          ...source.basis
        },
        confirmedByUserId: source.actorUserId,
        confirmedAt: source.observedAt,
        idempotencyKey: randomUUID(),
        payloadFingerprint: fingerprint({
          projectCloseImpactId: closeImpact.id,
          stageKey,
          previousVersionId: previous.id
        })
      }
    });
  }
  await tx.projectCloseAggregate.update({
    where: { projectId: source.projectId },
    data: { revision: { increment: affectedStages.length } }
  });
  for (const stageKey of affectedStages) inactiveStages?.add(stageKey);
}

function fingerprint(value: unknown): string {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
    .join(",")}}`;
}
