import { ConflictException, PayloadTooLargeException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { chinaDateOnly, operatingContractRelationship } from "@jiangkong/shared-domain";
import { projectionFactMatchesFilters, type ProjectionFactInput, type ProjectionFilters } from "./operating-projection.reducer";

/** A refund is attributed to the account that actually received it. */
export interface ProjectionRefundAccount {
  id: string;
  kind: string;
  companyEntityId: string | null;
  createdAt: Date;
}

export interface ProjectionRefundMembership {
  projectId: string;
  companyEntityId: string;
  effectiveFrom: Date;
  endedAt: Date | null;
  createdAt: Date;
}

export function resolveProjectionRefundAccount(
  refund: { projectId: string | null; accountId: string | null; receivedAt: Date; createdAt: Date },
  account: ProjectionRefundAccount | undefined,
  memberships: readonly ProjectionRefundMembership[],
  readAt: Date
): { kind: "company"; companyEntityId: string; participates: boolean } | { kind: "public_cash" } {
  if (!refund.projectId || !refund.accountId || !account || account.id !== refund.accountId || !Number.isFinite(account.createdAt.getTime()) || account.createdAt > readAt || account.createdAt > refund.createdAt) {
    throw new ConflictException("退款收款账户或项目无法核对，请核对原付款记录");
  }
  if (account.kind === "public_cash" && account.companyEntityId === null) return { kind: "public_cash" };
  if (account.kind !== "company" || !account.companyEntityId) {
    throw new ConflictException("退款收款账户主体无法核对，请核对原付款记录");
  }
  const companyEntityId = account.companyEntityId;
  const participating = memberships.some((membership) => membership.projectId === refund.projectId &&
    membership.companyEntityId === companyEntityId && membership.effectiveFrom <= refund.receivedAt &&
    membership.createdAt <= readAt && (!membership.endedAt || membership.endedAt > refund.receivedAt));
  return { kind: "company", companyEntityId, participates: participating };
}

export interface ProjectionRefundFact {
  id: string;
  projectId: string | null;
  paymentExecutionId: string | null;
  accountId: string | null;
  amountCents: bigint;
  receivedAt: Date;
  createdAt: Date;
}

/** The original identifies the payment; the visible corrected amount sets its refund cap. */
export function validateProjectionRefundFacts(
  refunds: readonly ProjectionRefundFact[],
  executions: ReadonlyMap<string, { projectId: string; amountCents: bigint; paidAt: Date; createdAt: Date }>,
  cutoffAt: Date,
  readAt: Date,
  effectivePayments?: ReadonlyMap<string, { amountCents: bigint; paidAt: Date }>
): void {
  const seen = new Set<string>();
  const sums = new Map<string, bigint>();
  for (const refund of refunds) {
    const execution = refund.paymentExecutionId && executions.get(refund.paymentExecutionId);
    const effective = refund.paymentExecutionId ? effectivePayments?.get(refund.paymentExecutionId) : undefined;
    if (!execution || !refund.paymentExecutionId || refund.projectId !== execution.projectId || seen.has(refund.id) ||
        !Number.isFinite(refund.receivedAt.getTime()) || !Number.isFinite(refund.createdAt.getTime()) ||
        chinaDateOnly(refund.receivedAt) > chinaDateOnly(cutoffAt) || refund.createdAt > readAt || chinaDateOnly(refund.receivedAt) < chinaDateOnly(effective?.paidAt ?? execution.paidAt) ||
        execution.createdAt > readAt || refund.amountCents <= 0n) {
      throw new ConflictException("退款与原付款或读取时间不一致，请核对原付款记录");
    }
    seen.add(refund.id);
    const total = (sums.get(refund.paymentExecutionId) ?? 0n) + refund.amountCents;
    if (total > (effective?.amountCents ?? execution.amountCents)) throw new ConflictException("退款金额超过有效实付，请核对付款记录");
    sums.set(refund.paymentExecutionId, total);
  }
}

export type ProjectionRefundOwner = { kind: "company"; companyEntityId: string; participates: boolean } | { kind: "public_cash" };
export type OwnedProjectionRefund = ProjectionRefundFact & { owner: ProjectionRefundOwner };
export type ProjectionCorrectionFact = ProjectionPaymentCorrection & { paymentExecutionId: string; chainDigest?: string };

function refundAccountScopeSql(filters: ProjectionFilters | undefined, readAt: Date): Prisma.Sql {
  const unknown = Prisma.sql`(account.id IS NULL OR account.kind NOT IN ('company', 'public_cash') OR
    (account.kind = 'company' AND account."companyEntityId" IS NULL) OR
    (account.kind = 'public_cash' AND account."companyEntityId" IS NOT NULL) OR
    account."createdAt" > ${readAt} OR account."createdAt" > refund."createdAt")`;
  if (filters?.constructionEnterpriseId) return Prisma.sql`AND ${unknown}`;
  if (filters?.companyEntityId) return Prisma.sql`AND (account."companyEntityId" = ${filters.companyEntityId} OR ${unknown})`;
  return Prisma.empty;
}

/** Conservative SQL prefilter: unknown facts remain candidates for later validation. */
function refundOriginalFilterSql(filters: ProjectionFilters | undefined, readAt: Date): Prisma.Sql {
  const clauses: Prisma.Sql[] = [];
  if (filters?.contractRelationship) {
    clauses.push(Prisma.sql`(fact.id IS NULL OR fact."sourceSnapshot" ->> 'authority' = 'contract_takeover_append_only_correction' OR
      (fact."sourceSnapshot" ? 'affiliateCompanyContractId' AND
        COALESCE(jsonb_typeof(fact."sourceSnapshot" -> 'affiliateCompanyContractId'), 'null') NOT IN ('string', 'null')) OR
      CASE
        WHEN fact."sourceSnapshot" ->> 'contractRelationship' IN ('inside', 'outside', 'upward', 'owner', 'unclassified', 'non_contract')
          THEN fact."sourceSnapshot" ->> 'contractRelationship'
        WHEN fact."sourceSnapshot" ->> 'factType' IN ('owner_payment_to_affiliate', 'owner_payment_to_company') THEN 'owner'
        WHEN NULLIF(fact."sourceSnapshot" ->> 'affiliateCompanyContractId', '') IS NOT NULL OR
          fact."sourceSnapshot" ->> 'factType' = 'affiliate_remittance_to_company' THEN 'upward'
        WHEN fact."sourceSnapshot" ->> 'signingSubjectType' = 'our_company' AND (
          (jsonb_typeof(fact."sourceSnapshot" -> 'companyEntityVersionId') = 'string' AND NULLIF(fact."sourceSnapshot" ->> 'companyEntityVersionId', '') IS NOT NULL) OR
          (jsonb_typeof(fact."sourceSnapshot" -> 'companyEntityIdSnapshot') = 'string' AND NULLIF(fact."sourceSnapshot" ->> 'companyEntityIdSnapshot', '') IS NOT NULL)) THEN 'inside'
        WHEN fact."sourceSnapshot" ->> 'signingSubjectType' = 'affiliate' AND
          jsonb_typeof(fact."sourceSnapshot" -> 'affiliate' -> 'assignmentId') = 'string' AND
          NULLIF(fact."sourceSnapshot" -> 'affiliate' ->> 'assignmentId', '') IS NOT NULL AND
          jsonb_typeof(fact."sourceSnapshot" -> 'affiliate' -> 'businessPartyVersionId') = 'string' AND
          NULLIF(fact."sourceSnapshot" -> 'affiliate' ->> 'businessPartyVersionId', '') IS NOT NULL THEN 'outside'
        ELSE 'unclassified'
      END = ${filters.contractRelationship})`);
  }
  const impactClauses: Prisma.Sql[] = [];
  if (filters?.costCategoryCode) impactClauses.push(Prisma.sql`impact."costCategoryCode" = ${filters.costCategoryCode}`);
  if (filters?.counterpartyId) {
    const id = filters.counterpartyId;
    const kinds = ["counterparty", "downstream_counterparty", "owner"];
    impactClauses.push(Prisma.sql`(
      (impact."subjectKind" IN (${Prisma.join(kinds)}) AND impact."subjectId" = ${id}) OR
      (fact."debtorSubjectKind" IN (${Prisma.join(kinds)}) AND fact."debtorSubjectId" = ${id}) OR
      (fact."creditorSubjectKind" IN (${Prisma.join(kinds)}) AND fact."creditorSubjectId" = ${id}) OR
      (fact."approvedPayerSubjectKind" IN (${Prisma.join(kinds)}) AND fact."approvedPayerSubjectId" = ${id}) OR
      (fact."actualPayerSubjectKind" IN (${Prisma.join(kinds)}) AND fact."actualPayerSubjectId" = ${id}) OR
      (fact."payeeSubjectKind" IN (${Prisma.join(kinds)}) AND fact."payeeSubjectId" = ${id}) OR
      (fact."costBearingCompanySubjectKind" IN (${Prisma.join(kinds)}) AND fact."costBearingCompanySubjectId" = ${id}) OR
      EXISTS (SELECT 1 FROM jsonb_each(CASE WHEN jsonb_typeof(fact."subjectSnapshot") = 'object'
        THEN fact."subjectSnapshot" ELSE '{}'::jsonb END) subject
        WHERE subject.value ->> 'kind' IN (${Prisma.join(kinds)}) AND (
          subject.value ->> 'id' = ${id} OR subject.value ->> 'businessPartyId' = ${id} OR
          subject.value ->> 'businessPartyVersionId' = ${id} OR subject.value ->> 'companyEntityId' = ${id} OR
          subject.value ->> 'companyEntityVersionId' = ${id}))
    )`);
  }
  if (impactClauses.length) clauses.push(Prisma.sql`(fact.id IS NULL OR EXISTS (
    SELECT 1 FROM "OperatingImpactEntry" impact WHERE impact."factId" = fact.id AND impact."createdAt" <= ${readAt}
      AND ${Prisma.join(impactClauses, " AND ")}
  ))`);
  return clauses.length ? Prisma.sql`AND ${Prisma.join(clauses, " AND ")}` : Prisma.empty;
}

export interface ProjectionPaymentCorrection {
  id: string;
  originalAmountCents: bigint;
  correctedAmountCents: bigint;
  originalPaidAt: Date;
  correctedPaidAt: Date;
  confirmedAt: Date;
}

/** Caller has already authorised each project in the current read-only transaction. */
export async function readAuthorisedProjectionCorrections(
  tx: Pick<Prisma.TransactionClient, "$queryRaw">,
  originals: ReadonlyMap<string, { projectId: string }>,
  readAt: Date,
  maxRows: number
): Promise<Array<ProjectionCorrectionFact & { chainDigest: string }>> {
  const byProject = new Map<string, string[]>();
  for (const [id, original] of originals) {
    const ids = byProject.get(original.projectId) ?? [];
    ids.push(id);
    byProject.set(original.projectId, ids);
  }
  const result: Array<ProjectionCorrectionFact & { chainDigest: string }> = [];
  const seen = new Set<string>();
  const chains = new Map<string, string>();
  for (const [projectId, ids] of byProject) {
    if (!projectId || Buffer.byteLength(projectId, "utf8") > 128) throw new ConflictException("付款项目标识无法核对");
    for (let i = 0; i < ids.length;) {
      const batch: string[] = [];
      let bytes = 0;
      while (i < ids.length && batch.length < 500) {
        const size = Buffer.byteLength(ids[i], "utf8");
        if (!size || size > 128) throw new ConflictException("付款标识无法核对");
        if (bytes + size + (batch.length ? 1 : 0) > 32_768) break;
        batch.push(ids[i++]);
        bytes += size + (batch.length > 1 ? 1 : 0);
      }
      let rows: Array<ProjectionCorrectionFact & { chainDigest: string }>;
      try {
        rows = await tx.$queryRaw<Array<ProjectionCorrectionFact & { chainDigest: string }>>(Prisma.sql`
        SELECT execution_id AS "paymentExecutionId", correction_id AS id,
          original_amount AS "originalAmountCents", corrected_amount AS "correctedAmountCents",
          original_day AS "originalPaidAt", corrected_day AS "correctedPaidAt",
          confirmed_at AS "confirmedAt", chain_digest AS "chainDigest"
        FROM public.jg_read_payment_projection_corrections_v1(${projectId}, ARRAY[${Prisma.join(batch)}]::text[], ${readAt})
        `);
      } catch (error) {
        if (error instanceof Error && /payment_(?:refund_date|correction_history)_requires_review/.test(error.message)) {
          throw new ConflictException("历史付款或更正日期待核对，请先核对原始记录");
        }
        throw error;
      }
      if (result.length + rows.length > maxRows) throw new PayloadTooLargeException("付款更正数量过多，请缩小项目范围后重试");
      for (const row of rows) {
        if (!batch.includes(row.paymentExecutionId) || !row.id || seen.has(row.id) || !/^[a-f0-9]{64}$/.test(row.chainDigest) ||
            (chains.has(row.paymentExecutionId) && chains.get(row.paymentExecutionId) !== row.chainDigest) ||
            !(row.originalPaidAt instanceof Date) || !Number.isFinite(row.originalPaidAt.getTime()) ||
            !(row.correctedPaidAt instanceof Date) || !Number.isFinite(row.correctedPaidAt.getTime()) ||
            !(row.confirmedAt instanceof Date) || !Number.isFinite(row.confirmedAt.getTime()) || row.confirmedAt > readAt) {
          throw new ConflictException("付款更正受控读取结果无法核对，请核对历史记录");
        }
        seen.add(row.id);
        chains.set(row.paymentExecutionId, row.chainDigest);
      }
      result.push(...rows);
    }
  }
  return result;
}

/** The authorised project is fixed before entering the database discovery function. */
export async function discoverProjectionCorrectionExecutions(
  tx: Pick<Prisma.TransactionClient, "$queryRaw">,
  projectIds: readonly string[], readAt: Date, maxRows: number,
  filterBatch?: (projectId: string, ids: readonly string[]) => Promise<string[]>
): Promise<string[]> {
  const discovered = new Set<string>();
  const seen = new Set<string>();
  for (const projectId of projectIds) {
    if (!projectId || Buffer.byteLength(projectId, "utf8") > 128) throw new ConflictException("付款项目标识无法核对");
    let after: string | null = null;
    for (;;) {
      const rows: Array<{ execution_id: string }> = await tx.$queryRaw(Prisma.sql`
        SELECT execution_id FROM public.jg_find_payment_projection_correction_executions_v1(${projectId}, ${readAt}, ${after}, ${500}::integer)
      `);
      if (rows.length > 500) throw new ConflictException("付款更正发现范围无法核对");
      const page: string[] = [];
      for (const row of rows) {
        const id = row.execution_id;
        if (typeof id !== "string" || !id || Buffer.byteLength(id, "utf8") > 128 ||
            (after !== null && Buffer.compare(Buffer.from(after), Buffer.from(id)) >= 0) || seen.has(id)) {
          throw new ConflictException("付款更正发现顺序或项目归属无法核对");
        }
        seen.add(id);
        page.push(id);
        after = id;
        if (seen.size > 100_000) throw new PayloadTooLargeException("付款更正扫描范围过大，请缩小项目范围后重试");
      }
      const selected = filterBatch && page.length ? await filterBatch(projectId, page) : page;
      const pageIds = new Set(page);
      for (const id of selected) {
        if (!pageIds.has(id) || discovered.has(id)) throw new ConflictException("付款更正筛选范围无法核对");
        discovered.add(id);
        if (discovered.size > maxRows) throw new PayloadTooLargeException("付款更正候选数量过多，请缩小项目范围后重试");
      }
      if (rows.length < 500) break;
    }
  }
  return [...discovered];
}

/** Use the corrected fact only after confirmation and at its corrected business date. */
export function resolveProjectionExecutionSnapshot(
  execution: { amountCents: bigint; paidAt: Date; createdAt: Date },
  corrections: readonly ProjectionPaymentCorrection[],
  readAt: Date
): { amountCents: bigint; paidAt: Date; createdAt: Date } | null {
  if (!Number.isFinite(readAt.getTime()) ||
      !Number.isFinite(execution.paidAt.getTime()) || !Number.isFinite(execution.createdAt.getTime()) ||
      corrections.some((correction) => !Number.isFinite(correction.confirmedAt.getTime()))) {
    throw new ConflictException("付款读取时间无法核对，请核对原付款记录");
  }
  const effective = corrections.filter((correction) => correction.confirmedAt <= readAt);
  const seenIds = new Set<string>();
  const stateKey = (amount: bigint, paidAt: Date) => `${amount}:${chinaDateOnly(paidAt)}`;
  const start = stateKey(execution.amountCents, execution.paidAt);
  const edges = new Map<string, Array<{ to: string; row: ProjectionPaymentCorrection }>>();
  const degree = new Map<string, number>();
  for (const row of effective) {
      if (!row.id || seenIds.has(row.id) || !Number.isFinite(row.originalPaidAt.getTime()) ||
          !Number.isFinite(row.correctedPaidAt.getTime()) || row.correctedAmountCents <= 0n) {
        throw new ConflictException("付款更正事实无法核对，请核对原付款记录");
      }
      seenIds.add(row.id);
      const from = stateKey(row.originalAmountCents, row.originalPaidAt);
      const to = stateKey(row.correctedAmountCents, row.correctedPaidAt);
      const outgoing = edges.get(from) ?? [];
      outgoing.push({ to, row });
      edges.set(from, outgoing);
      degree.set(from, (degree.get(from) ?? 0) + 1);
      degree.set(to, (degree.get(to) ?? 0) - 1);
  }
  const nonzero = [...degree].filter(([, value]) => value !== 0);
  if (nonzero.length && (nonzero.length !== 2 || degree.get(start) !== 1 || nonzero.filter(([, value]) => value === -1).length !== 1)) {
    throw new ConflictException("付款更正顺序存在分叉或缺口，请核对原付款记录");
  }
  // Each correction is an immutable edge. Hierholzer consumes every edge once;
  // identical edges and cycles need no invented order or clock monotonicity.
  const stack = [start];
  const trail: string[] = [];
  let consumed = 0;
  while (stack.length) {
    const current = stack[stack.length - 1];
    const edge = edges.get(current)?.pop();
    if (edge) { stack.push(edge.to); consumed += 1; }
    else trail.push(stack.pop()!);
  }
  if (consumed !== effective.length) throw new ConflictException("付款更正顺序存在分叉或缺口，请核对原付款记录");
  const end = trail[0];
  const final = effective.find((row) => stateKey(row.correctedAmountCents, row.correctedPaidAt) === end);
  const selected = final ? { ...execution, amountCents: final.correctedAmountCents, paidAt: final.correctedPaidAt } : execution;
  return selected.createdAt <= readAt ? selected : null;
}

/** Resolve each refund through the stored account, within the caller's authorised project set. */
export async function loadProjectionRefundOwners(
  tx: Pick<import("@prisma/client").Prisma.TransactionClient, "registeredFundAccount">,
  refunds: readonly ProjectionRefundFact[],
  memberships: readonly ProjectionRefundMembership[],
  authorisedProjectIds: ReadonlySet<string>,
  readAt: Date
): Promise<OwnedProjectionRefund[]> {
  if (refunds.some((refund) => !refund.projectId || !authorisedProjectIds.has(refund.projectId))) {
    throw new ConflictException("退款项目超出当前可读取范围");
  }
  const ids = [...new Set(refunds.flatMap((refund) => refund.accountId ? [refund.accountId] : []))];
  if (ids.length === 0 && refunds.length === 0) return [];
  const accounts = ids.length ? await tx.registeredFundAccount.findMany({
    where: { id: { in: ids } },
    select: { id: true, kind: true, companyEntityId: true, createdAt: true }
  }) : [];
  const byId = new Map(accounts.map((account) => [account.id, account]));
  return refunds.map((refund) => ({
    ...refund,
    owner: resolveProjectionRefundAccount(refund, refund.accountId ? byId.get(refund.accountId) : undefined, memberships, readAt)
  }));
}

/** Identify original payments using the same non-subject filters as the ledger. */
export function selectRefundOriginals(
  rows: readonly ProjectionFactInput[],
  filters: ProjectionFilters | undefined,
  maxFacts: number
): Map<string, ProjectionFactInput> {
  const nonSubjectFilters = {
    ...filters,
    companyEntityId: undefined,
    constructionEnterpriseId: undefined,
    sourceType: ["payment_execution_refund", "payment_execution_correction"].includes(filters?.sourceType ?? "") ? "payment_execution" : filters?.sourceType
  };
  const result = new Map<string, ProjectionFactInput>();
  for (const fact of rows) {
    if (fact.sourceType !== "payment_execution" || fact.factKind !== "downstream_payment" || fact.entryKind !== "original") continue;
    if (!fact.impacts.some((impact) => projectionFactMatchesFilters(fact, impact, nonSubjectFilters))) continue;
    if (result.has(fact.sourceBusinessId)) throw new ConflictException("原付款经营事实重复，请核对原付款记录");
    if (result.size >= maxFacts) throw new PayloadTooLargeException("退款关联范围过大，请缩小项目范围后重试");
    result.set(fact.sourceBusinessId, fact);
  }
  return result;
}

/**
 * A corrected business date can move a payment across the cutoff. Load eligible
 * recorded originals by readAt first; apply the corrected date only afterwards.
 * The caller supplies the already-authorised project set.
 */
export async function loadRefundPaymentOriginals(
  tx: Pick<Prisma.TransactionClient, "operatingFact" | "$queryRaw">,
  authorisedProjectIds: readonly string[],
  readAt: Date,
  maxFacts: number,
  executionIds?: readonly string[]
) {
  if (!authorisedProjectIds.length || (executionIds && !executionIds.length)) return [];
  const candidateSql = executionIds ? Prisma.sql`AND "sourceBusinessId" IN (${Prisma.join([...executionIds])})` : Prisma.empty;
  const usage = await tx.$queryRaw<Array<{ factCount: bigint; snapshotBytes: bigint }>>(Prisma.sql`
    SELECT COUNT(*)::bigint AS "factCount",
      COALESCE(SUM(COALESCE(octet_length("sourceSnapshot"::text), 0) +
                   COALESCE(octet_length("subjectSnapshot"::text), 0) +
                   COALESCE(octet_length("basisSnapshot"::text), 0)), 0)::bigint AS "snapshotBytes"
    FROM "OperatingFact"
    WHERE "projectId" IN (${Prisma.join([...authorisedProjectIds])})
      AND "sourceType" = 'payment_execution' AND "factKind" = 'downstream_payment'
      AND "entryKind" = 'original' AND status = 'confirmed'
      AND "confirmedAt" <= ${readAt} AND "createdAt" <= ${readAt}
      ${candidateSql}
  `);
  if (!usage[0] || usage[0].factCount > BigInt(maxFacts) || usage[0].snapshotBytes > 8n * 1024n * 1024n) {
    throw new PayloadTooLargeException("退款关联资料过多，请缩小项目范围后重试");
  }
  if (usage[0].factCount === 0n) return [];
  const facts = await tx.operatingFact.findMany({
    where: {
      projectId: { in: [...authorisedProjectIds] },
      sourceType: "payment_execution",
      factKind: "downstream_payment",
      entryKind: "original",
      status: "confirmed",
      confirmedAt: { lte: readAt },
      createdAt: { lte: readAt },
      ...(executionIds ? { sourceBusinessId: { in: [...executionIds] } } : {})
    },
    orderBy: { id: "asc" },
    take: maxFacts + 1
  });
  if (facts.length > maxFacts) throw new PayloadTooLargeException("退款关联范围过大，请缩小项目范围后重试");
  return facts;
}

/** Check correction conflicts before excluding an execution by report cutoff. */
export function assertRefundCorrectedDateConsistency(
  refunds: readonly ProjectionRefundFact[],
  corrected: { paidAt: Date } | null
): void {
  if (refunds.length && (!corrected || refunds.some((refund) => chinaDateOnly(refund.receivedAt) < chinaDateOnly(corrected.paidAt)))) {
    throw new ConflictException("退款到账日期与更正后的付款日期不一致，请核对原付款记录");
  }
}

export function projectionExecutionAtSnapshot(
  execution: { amountCents: bigint; paidAt: Date; createdAt: Date },
  corrections: readonly ProjectionPaymentCorrection[],
  cutoffAt: Date,
  readAt: Date
): { amountCents: bigint; paidAt: Date; createdAt: Date } | null {
  if (!Number.isFinite(cutoffAt.getTime())) throw new ConflictException("付款截止日期无法核对");
  const selected = resolveProjectionExecutionSnapshot(execution, corrections, readAt);
  return selected && chinaDateOnly(selected.paidAt) <= chinaDateOnly(cutoffAt) ? selected : null;
}

export type ProjectionTimelineSource =
  | "fact"
  | "refund"
  | "correction"
  | "cash_return"
  | "legacy_debt_offset"
  | "non_operating_income"
  | "offline_paid_backfill";

export interface ProjectionTimelineCoordinate {
  occurredAt: string;
  source: ProjectionTimelineSource;
  id: string;
}

/** Merge two bounded keyset pages without loading or sorting the entire ledger. */
export function mergeProjectionTimeline<Fact extends ProjectionTimelineCoordinate, Refund extends ProjectionTimelineCoordinate>(
  facts: { rows: readonly Fact[]; hasMore: boolean },
  refunds: { rows: readonly Refund[]; hasMore: boolean },
  after: ProjectionTimelineCoordinate | null,
  pageSize: number
): { items: Array<Fact | Refund>; next: ProjectionTimelineCoordinate | null } {
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 200 ||
      facts.rows.length > pageSize + 1 || refunds.rows.length > pageSize + 1 ||
      (facts.hasMore && facts.rows.length < pageSize) || (refunds.hasMore && refunds.rows.length < pageSize)) {
    throw new ConflictException("经营明细分页大小不正确");
  }
  const valid = (row: ProjectionTimelineCoordinate) => {
    const time = Date.parse(row.occurredAt);
    return Number.isFinite(time) && new Date(time).toISOString() === row.occurredAt &&
      (row.source === "fact" ||
        row.source === "refund" ||
        row.source === "correction" ||
        row.source === "cash_return" ||
        row.source === "legacy_debt_offset" ||
        row.source === "non_operating_income" ||
        row.source === "offline_paid_backfill") && Boolean(row.id);
  };
  if (after && !valid(after)) throw new ConflictException("经营明细游标不正确，请刷新第一页");
  const compare = (a: ProjectionTimelineCoordinate, b: ProjectionTimelineCoordinate) => {
    const byDate = Date.parse(b.occurredAt) - Date.parse(a.occurredAt);
    if (byDate) return byDate;
    if (a.source !== b.source) return a.source < b.source ? -1 : 1;
    return a.id === b.id ? 0 : a.id < b.id ? -1 : 1;
  };
  for (const [expected, page] of [["fact", facts.rows], ["synthetic", refunds.rows]] as const) {
    for (let i = 0; i < page.length; i++) {
      if (!valid(page[i]) || (expected === "fact" ? page[i].source !== "fact" : page[i].source === "fact") || (after && compare(page[i], after) <= 0) ||
          (i > 0 && compare(page[i - 1], page[i]) >= 0)) {
        throw new ConflictException("经营明细顺序或事实无法核对，请刷新第一页");
      }
    }
  }
  const items: Array<Fact | Refund> = [];
  let factIndex = 0, refundIndex = 0;
  while (items.length < pageSize && (factIndex < facts.rows.length || refundIndex < refunds.rows.length)) {
    if (factIndex >= facts.rows.length) items.push(refunds.rows[refundIndex++]);
    else if (refundIndex >= refunds.rows.length) items.push(facts.rows[factIndex++]);
    else if (compare(facts.rows[factIndex], refunds.rows[refundIndex]) <= 0) items.push(facts.rows[factIndex++]);
    else items.push(refunds.rows[refundIndex++]);
  }
  const hasMore = factIndex < facts.rows.length || refundIndex < refunds.rows.length || facts.hasMore || refunds.hasMore;
  const last = items.at(-1);
  if (hasMore && !last) throw new ConflictException("经营明细分页来源不完整，请刷新第一页");
  return { items, next: hasMore && last ? { occurredAt: last.occurredAt, source: last.source, id: last.id } : null };
}

/** Separate the selected account inflow from project-wide external-payment netting. */
export function summarizeProjectionRefunds(
  refunds: readonly OwnedProjectionRefund[],
  filters: ProjectionFilters | undefined
): { projectExternalReductionCents: bigint; companyInflowCents: bigint; publicCashInflowCents: bigint } {
  let projectExternalReductionCents = 0n;
  let companyInflowCents = 0n;
  let publicCashInflowCents = 0n;
  if (filters?.sourceType === "payment_execution_correction") {
    return { projectExternalReductionCents, companyInflowCents, publicCashInflowCents };
  }
  for (const refund of refunds) {
    const company = refund.owner.kind === "company" ? refund.owner.companyEntityId : null;
    const selected = filters?.constructionEnterpriseId ? false :
      !filters?.companyEntityId || (refund.owner.kind === "company" && filters.companyEntityId === company);
    if (!selected) continue;
    if (!filters?.companyEntityId && !filters?.constructionEnterpriseId) projectExternalReductionCents += refund.amountCents;
    if (refund.owner.kind === "company") companyInflowCents += refund.amountCents;
    else if (refund.owner.kind === "public_cash") publicCashInflowCents += refund.amountCents;
  }
  return { projectExternalReductionCents, companyInflowCents, publicCashInflowCents };
}

/** Public detail is deliberately limited to the authorised ledger fields. */
export function projectionRefundDetail(
  refund: OwnedProjectionRefund,
  original: { projectCode: string; projectName: string; sourceBusinessCode: string; contractRelationshipLabel: string },
  cutoffAt: Date,
  numericProtocolVersion: 1 | 2,
  subjectLabel: string,
  includeExportMetadata = false
): Record<string, unknown> {
  const cents = refund.amountCents.toString();
  const publicCash = refund.owner.kind === "public_cash";
  const impactKind = publicCash ? "payment_refund_public_cash_inflow" : "payment_refund_company_inflow";
  const yuan = `${refund.amountCents / 100n}.${(refund.amountCents % 100n).toString().padStart(2, "0")}00`;
  return {
    projectCode: original.projectCode, projectName: original.projectName,
    sourceTypeLabel: "付款退款", sourceBusinessCode: original.sourceBusinessCode,
    factKindLabel: "实际退款", contractRelationshipLabel: original.contractRelationshipLabel,
    evidenceLevel: "A", occurredAt: refund.receivedAt.toISOString(), confirmedAt: refund.createdAt.toISOString(),
    confirmedAfterAsOf: refund.createdAt > cutoffAt,
    impactKindLabel: publicCash ? "公共现金收到退款" : "公司收到退款", directionLabel: "流入", subjectLabel,
    signedImpactCents: cents, costCategoryCode: null, fundPurpose: null,
    ...(numericProtocolVersion === 2 ? { numericProtocolVersion: 1, amountYuan: yuan, signedImpactYuan: yuan, amountState: "known" } : {}),
    ...(includeExportMetadata ? { _export: { sourceType: "payment_execution_refund", factKind: "fund_movement", impactKind,
      factAmountCents: cents, subjectLabels: [subjectLabel] } } : {})
  };
}

/** Read refund and correction facts under an already-authorised snapshot. */
export async function loadProjectionRefundSnapshot(
  tx: Pick<Prisma.TransactionClient, "$queryRaw" | "registeredFundAccount">,
  originals: ReadonlyMap<string, { projectId: string; amountCents: bigint; paidAt: Date; createdAt: Date }>,
  memberships: readonly ProjectionRefundMembership[],
  authorisedProjectIds: ReadonlySet<string>,
  cutoffAt: Date,
  readAt: Date,
  maxRows: number,
  includeRefundOwners = true,
  filters?: ProjectionFilters
): Promise<{ refunds: OwnedProjectionRefund[]; corrections: ProjectionCorrectionFact[]; corrected: Map<string, { amountCents: bigint; paidAt: Date; createdAt: Date }>; effective: Map<string, { amountCents: bigint; paidAt: Date; createdAt: Date }> }> {
  const ids = [...originals.keys()];
  if (ids.some((id) => !authorisedProjectIds.has(originals.get(id)!.projectId))) throw new ConflictException("原付款项目超出当前可读取范围");
  if (!ids.length) return { refunds: [], corrections: [], corrected: new Map(), effective: new Map() };
  if (ids.length > maxRows) throw new PayloadTooLargeException("退款关联范围过大，请缩小项目范围后重试");
  const cutoffDate = chinaDateOnly(cutoffAt);
  const totals = await tx.$queryRaw<Array<{ paymentExecutionId: string; totalCents: string; minimumCents: bigint; firstReceivedAt: Date }>>(Prisma.sql`
    SELECT "paymentExecutionId", SUM("amountCents")::text AS "totalCents", MIN("amountCents")::bigint AS "minimumCents",
      MIN("receivedAt") AS "firstReceivedAt"
    FROM "PaymentExecutionRefund"
    WHERE "paymentExecutionId" IN (${Prisma.join(ids)}) AND "receivedAt" <= ${cutoffDate}::date AND "createdAt" <= ${readAt}
    GROUP BY "paymentExecutionId"
  `);
  for (const total of totals) {
    const original = originals.get(total.paymentExecutionId);
    if (!original || total.minimumCents <= 0n) {
      throw new ConflictException("累计退款关联或金额无法核对");
    }
  }
  const totalsByExecution = new Map(totals.map((row) => [row.paymentExecutionId, row]));
  const refunds = includeRefundOwners ? await tx.$queryRaw<ProjectionRefundFact[]>(Prisma.sql`
    SELECT refund.id, refund."projectId", refund."paymentExecutionId", refund."accountId", refund."amountCents", refund."receivedAt", refund."createdAt"
    FROM "PaymentExecutionRefund" refund LEFT JOIN "RegisteredFundAccount" account ON account.id = refund."accountId"
    WHERE refund."paymentExecutionId" IN (${Prisma.join(ids)}) AND refund."receivedAt" <= ${cutoffDate}::date AND refund."createdAt" <= ${readAt}
      ${refundAccountScopeSql(filters, readAt)}
    ORDER BY refund.id ASC LIMIT ${maxRows + 1}
  `) : [];
  if (refunds.length > maxRows) throw new PayloadTooLargeException("退款数量过多，请缩小项目范围后重试");
  const corrections = await readAuthorisedProjectionCorrections(tx, originals, readAt, maxRows);
  const correctionsByExecution = new Map<string, ProjectionCorrectionFact[]>();
  for (const row of corrections) {
    if (!row.confirmedAt || !originals.has(row.paymentExecutionId)) throw new ConflictException("付款更正确认时间或原付款无法核对");
    const rows = correctionsByExecution.get(row.paymentExecutionId) ?? [];
    rows.push({ ...row, confirmedAt: row.confirmedAt });
    correctionsByExecution.set(row.paymentExecutionId, rows);
  }
  const refundsByExecution = new Map<string, ProjectionRefundFact[]>();
  for (const row of refunds) {
    const id = row.paymentExecutionId!;
    const rows = refundsByExecution.get(id) ?? [];
    rows.push(row);
    refundsByExecution.set(id, rows);
  }
  const corrected = new Map<string, { amountCents: bigint; paidAt: Date; createdAt: Date }>();
  const effective = new Map<string, { amountCents: bigint; paidAt: Date; createdAt: Date }>();
  for (const [id, execution] of originals) {
    const snapshot = resolveProjectionExecutionSnapshot(execution, correctionsByExecution.get(id) ?? [], readAt);
    const total = totalsByExecution.get(id);
    if (total && (!snapshot || BigInt(total.totalCents) > snapshot.amountCents)) throw new ConflictException("累计退款超过有效实付，请核对付款记录");
    if (snapshot) effective.set(id, snapshot);
    assertRefundCorrectedDateConsistency(refundsByExecution.get(id) ?? [], snapshot);
    if (!includeRefundOwners) {
      if (total && snapshot && chinaDateOnly(total.firstReceivedAt) < chinaDateOnly(snapshot.paidAt)) {
        throw new ConflictException("退款到账日期与更正后的付款日期不一致，请核对原付款记录");
      }
    }
    if (snapshot && chinaDateOnly(snapshot.paidAt) <= chinaDateOnly(cutoffAt)) corrected.set(id, snapshot);
  }
  validateProjectionRefundFacts(refunds, originals, cutoffAt, readAt, effective);
  const owned = includeRefundOwners ? await loadProjectionRefundOwners(tx, refunds, memberships, authorisedProjectIds, readAt) : [];
  return { refunds: owned, corrections: [...correctionsByExecution.values()].flat(), corrected, effective };
}

/** Read-side cash impact only; the immutable refund remains the sole source fact. */
export function companyRefundCashFact(
  refund: OwnedProjectionRefund,
  original: ProjectionFactInput
): ProjectionFactInput | null {
  if (refund.owner.kind !== "company") return null;
  const subject = { kind: "participating_company", id: refund.owner.companyEntityId };
  if (refund.projectId !== original.projectId || refund.paymentExecutionId !== original.sourceBusinessId) {
    throw new ConflictException("退款与原付款身份不一致，请核对原付款记录");
  }
  return {
    id: `refund:${refund.id}`, projectId: original.projectId,
    projectCode: original.projectCode, projectName: original.projectName,
    sourceType: "payment_execution_refund", sourceBusinessId: refund.id, sourceVersion: 1,
    sourceBusinessCode: original.sourceBusinessCode,
    occurredAt: refund.receivedAt.toISOString(), confirmedAt: refund.createdAt.toISOString(),
    affiliateBusinessPartyVersionId: "", affiliateNameSnapshot: "",
    factKind: "fund_movement", operatingLevel: "project", evidenceLevel: "A",
    amountCents: refund.amountCents, direction: "inflow", entryKind: "original",
    sourceSnapshot: { contractRelationship: operatingContractRelationship(original.sourceType, original.sourceSnapshot) },
    debtorSubject: null, creditorSubject: null, costBearingCompanySubject: null, actualPayerSubject: null,
    syntheticRefundOwner: { companyEntityId: refund.owner.companyEntityId },
    subjectReferences: [...(original.subjectReferences ?? []).filter((reference) =>
      ["downstream_counterparty", "owner", "counterparty"].includes(reference.kind)), subject],
    impacts: [{ id: `refund:${refund.id}`, impactKind: "company_project_funds_increase", amountCents: refund.amountCents,
      direction: "increase", subjectRole: null, subjectKind: subject.kind, subjectId: subject.id }]
  };
}

/** Assemble payment and refund sources inside the caller's authorised transaction. */
export async function buildProjectionRefundSnapshot(
  tx: Pick<Prisma.TransactionClient, "$queryRaw" | "operatingFact" | "operatingImpactEntry" | "paymentExecution" | "paymentRequest" | "paymentExecutionRefund" | "registeredFundAccount">,
  input: {
    projectIds: string[];
    readAt: Date;
    cutoffAt: Date;
    filters?: ProjectionFilters;
    companySubjectIds?: string[];
    constructionEnterpriseSubjectIds?: string[];
    memberships: readonly ProjectionRefundMembership[];
    maxFacts: number;
    maxImpacts: number;
    mapFact: (row: Prisma.OperatingFactGetPayload<Record<string, never>>, impacts: Prisma.OperatingImpactEntryGetPayload<Record<string, never>>[]) => ProjectionFactInput;
  }
): Promise<{ originals: Map<string, ProjectionFactInput>; refunds: OwnedProjectionRefund[]; corrections: ProjectionCorrectionFact[]; corrected: Map<string, { amountCents: bigint; paidAt: Date; createdAt: Date }>; effective: Map<string, { amountCents: bigint; paidAt: Date; createdAt: Date }> }> {
  if (input.filters?.sourceType && !["payment_execution", "payment_execution_refund", "payment_execution_correction"].includes(input.filters.sourceType)) {
    return { originals: new Map(), refunds: [], corrections: [], corrected: new Map(), effective: new Map() };
  }
  if (!input.projectIds.length) return { originals: new Map(), refunds: [], corrections: [], corrected: new Map(), effective: new Map() };
  const refundSubjectSql = refundAccountScopeSql(input.filters, input.readAt);
  const subjectPredicates: Prisma.Sql[] = [];
  if (input.filters?.companyEntityId) {
    const ids = [...new Set([input.filters.companyEntityId, ...(input.companySubjectIds ?? [])])];
    subjectPredicates.push(Prisma.sql`(fact."actualPayerSubjectKind" IS NULL OR fact."actualPayerSubjectId" IS NULL OR
      (fact."actualPayerSubjectKind" = 'participating_company' AND fact."actualPayerSubjectId" IN (${Prisma.join(ids)})) OR
      EXISTS (SELECT 1 FROM "OperatingImpactEntry" payer_impact WHERE payer_impact."factId" = fact.id AND payer_impact."createdAt" <= ${input.readAt}
        AND payer_impact."impactKind" IN ('company_project_funds_decrease', 'construction_enterprise_funds_decrease', 'public_cash_funds_decrease')
        AND ((payer_impact."subjectKind" = 'participating_company' AND payer_impact."subjectId" IN (${Prisma.join(ids)})) OR
          (payer_impact."subjectKind" IS NULL AND payer_impact."subjectId" IS NULL))))`);
  }
  if (input.filters?.constructionEnterpriseId) {
    const ids = [...new Set([input.filters.constructionEnterpriseId, ...(input.constructionEnterpriseSubjectIds ?? [])])];
    subjectPredicates.push(Prisma.sql`(fact."actualPayerSubjectKind" IS NULL OR fact."actualPayerSubjectId" IS NULL OR
      (fact."actualPayerSubjectKind" = 'construction_enterprise' AND fact."actualPayerSubjectId" IN (${Prisma.join(ids)})) OR
      EXISTS (SELECT 1 FROM "OperatingImpactEntry" payer_impact WHERE payer_impact."factId" = fact.id AND payer_impact."createdAt" <= ${input.readAt}
        AND payer_impact."impactKind" IN ('company_project_funds_decrease', 'construction_enterprise_funds_decrease', 'public_cash_funds_decrease')
        AND ((payer_impact."subjectKind" = 'construction_enterprise' AND payer_impact."subjectId" IN (${Prisma.join(ids)})) OR
          (payer_impact."subjectKind" IS NULL AND payer_impact."subjectId" IS NULL))))`);
  }
  const payerSubjectSql = subjectPredicates.length ? Prisma.sql`AND ${Prisma.join(subjectPredicates, " AND ")}` : Prisma.empty;
  const originalFilterSql = refundOriginalFilterSql(input.filters, input.readAt);
  const refundCandidates = input.filters?.sourceType === "payment_execution_correction" ? [] : await tx.$queryRaw<Array<{ paymentExecutionId: string | null }>>(Prisma.sql`
    SELECT refund."paymentExecutionId"
    FROM "PaymentExecutionRefund" refund
    INNER JOIN "PaymentExecution" execution ON execution.id = refund."paymentExecutionId"
    INNER JOIN "PaymentRequest" request ON request.id = execution."paymentRequestId"
    LEFT JOIN "RegisteredFundAccount" account ON account.id = refund."accountId"
    LEFT JOIN "OperatingFact" fact ON fact."sourceType" = 'payment_execution' AND fact."sourceBusinessId" = execution.id
      AND fact."projectId" = request."projectId" AND fact.status = 'confirmed' AND fact."entryKind" = 'original'
      AND fact."factKind" = 'downstream_payment' AND fact."createdAt" <= ${input.readAt} AND fact."confirmedAt" <= ${input.readAt}
    WHERE request."projectId" IN (${Prisma.join(input.projectIds)})
      AND refund."executionType" = 'payment_execution'
      AND refund."receivedAt" <= ${chinaDateOnly(input.cutoffAt)}::date AND refund."createdAt" <= ${input.readAt}
      ${refundSubjectSql}
      ${originalFilterSql}
    ORDER BY refund.id ASC LIMIT ${input.maxFacts + 1}
  `);
  if (refundCandidates.length > input.maxFacts) throw new PayloadTooLargeException("退款数量过多，请缩小项目范围后重试");
  if (refundCandidates.some((row) => !row.paymentExecutionId)) throw new ConflictException("退款缺少原付款，请核对原付款记录");
  const includePaymentBasis = input.filters?.sourceType !== "payment_execution_refund";
  const filterCorrectionPage = async (projectId: string, ids: readonly string[]): Promise<string[]> => {
    const rows = await tx.$queryRaw<Array<{ paymentExecutionId: string }>>(Prisma.sql`
    SELECT execution.id AS "paymentExecutionId" FROM "PaymentExecution" execution
    JOIN "PaymentRequest" request ON request.id = execution."paymentRequestId"
    LEFT JOIN "OperatingFact" fact ON fact."sourceType" = 'payment_execution'
      AND fact."sourceBusinessId" = execution.id AND fact."projectId" = request."projectId"
      AND fact.status = 'confirmed' AND fact."entryKind" = 'original' AND fact."factKind" = 'downstream_payment'
      AND fact."createdAt" <= ${input.readAt} AND fact."confirmedAt" <= ${input.readAt}
    WHERE request."projectId" = ${projectId} AND execution.id IN (${Prisma.join([...ids])})
      ${payerSubjectSql}
      ${originalFilterSql}
    ORDER BY execution.id ASC LIMIT ${ids.length + 1}
    `);
    if (rows.length > ids.length) throw new ConflictException("付款更正筛选范围无法核对");
    return rows.map((row) => row.paymentExecutionId);
  };
  const discoveredCorrectionIds = includePaymentBasis
    ? await discoverProjectionCorrectionExecutions(tx, input.projectIds, input.readAt, input.maxFacts, filterCorrectionPage) : [];
  const correctionCandidates = discoveredCorrectionIds.map((paymentExecutionId) => ({ paymentExecutionId }));
  if (correctionCandidates.length > input.maxFacts) throw new PayloadTooLargeException("付款更正数量过多，请缩小项目范围后重试");
  const includedCandidates = includePaymentBasis && input.filters?.sourceType !== "payment_execution_correction" ? await tx.$queryRaw<Array<{ sourceBusinessId: string }>>(Prisma.sql`
    SELECT fact."sourceBusinessId" FROM "OperatingFact" fact
    WHERE fact."projectId" IN (${Prisma.join(input.projectIds)}) AND fact."sourceType" = 'payment_execution'
      AND fact."factKind" = 'downstream_payment' AND fact."entryKind" = 'original' AND fact.status = 'confirmed'
      AND fact."confirmedAt" <= ${input.readAt} AND fact."createdAt" <= ${input.readAt}
      AND fact."sourceSnapshot" #>> '{registeredFunding,openingTreatment}' = 'included'
      ${payerSubjectSql}
      ${originalFilterSql}
    ORDER BY fact.id ASC LIMIT ${input.maxFacts + 1}
  `) : [];
  if (includedCandidates.length > input.maxFacts) throw new PayloadTooLargeException("期初付款数量过多，请缩小项目范围后重试");
  const candidateIds = [...new Set([
    ...refundCandidates.flatMap((row) => row.paymentExecutionId ? [row.paymentExecutionId] : []),
    ...correctionCandidates.map((row) => row.paymentExecutionId),
    ...includedCandidates.map((row) => row.sourceBusinessId)
  ])];
  if (candidateIds.length > input.maxFacts) throw new PayloadTooLargeException("退款关联范围过大，请缩小项目范围后重试");
  const raw = await loadRefundPaymentOriginals(tx, input.projectIds, input.readAt, input.maxFacts, candidateIds);
  const foundExecutionIds = new Set(raw.map((fact) => fact.sourceBusinessId));
  if (candidateIds.some((id) => !foundExecutionIds.has(id))) {
    throw new ConflictException("退款或付款更正缺少原付款经营事实，请先核对历史记录");
  }
  if (!raw.length) return { originals: new Map(), refunds: [], corrections: [], corrected: new Map(), effective: new Map() };
  const factIds = raw.map((row) => row.id);
  const usage = await tx.$queryRaw<Array<{ impactCount: bigint; snapshotBytes: bigint }>>(Prisma.sql`
    SELECT COUNT(*)::bigint AS "impactCount", COALESCE(SUM(COALESCE(octet_length("impactSnapshot"::text), 0)), 0)::bigint AS "snapshotBytes"
    FROM "OperatingImpactEntry" WHERE "factId" IN (${Prisma.join(factIds)}) AND "createdAt" <= ${input.readAt}
  `);
  if (!usage[0] || usage[0].impactCount > BigInt(input.maxImpacts) || usage[0].snapshotBytes > 8n * 1024n * 1024n) {
    throw new PayloadTooLargeException("退款关联分录过多，请缩小项目范围后重试");
  }
  const impacts = await tx.operatingImpactEntry.findMany({
    where: { factId: { in: factIds }, createdAt: { lte: input.readAt } },
    orderBy: { id: "asc" }, take: input.maxImpacts + 1
  });
  if (impacts.length > input.maxImpacts) throw new PayloadTooLargeException("退款关联分录过多，请缩小项目范围后重试");
  const byFact = new Map<string, typeof impacts>();
  for (const impact of impacts) {
    const entries = byFact.get(impact.factId) ?? [];
    entries.push(impact);
    byFact.set(impact.factId, entries);
  }
  const originals = selectRefundOriginals(raw.map((row) => input.mapFact(row, byFact.get(row.id) ?? [])), input.filters, input.maxFacts);
  const executionIds = [...originals.keys()];
  if (!executionIds.length) return { originals, refunds: [], corrections: [], corrected: new Map(), effective: new Map() };
  const executions = await tx.paymentExecution.findMany({
    where: { id: { in: executionIds }, createdAt: { lte: input.readAt } },
    select: { id: true, paymentRequestId: true, amountCents: true, paidAt: true, createdAt: true }
  });
  const requestIds = [...new Set(executions.map((row) => row.paymentRequestId))];
  const requests = await tx.paymentRequest.findMany({ where: { id: { in: requestIds } }, select: { id: true, projectId: true } });
  const requestProjects = new Map(requests.map((row) => [row.id, row.projectId]));
  const immutable = new Map<string, { projectId: string; amountCents: bigint; paidAt: Date; createdAt: Date }>();
  for (const execution of executions) {
    const original = originals.get(execution.id);
    const projectId = requestProjects.get(execution.paymentRequestId);
    if (!original || !projectId || original.projectId !== projectId || original.amountCents !== execution.amountCents ||
        Date.parse(original.occurredAt) !== execution.paidAt.getTime()) {
      throw new ConflictException("付款来源事实与原付款不一致，请核对原付款记录");
    }
    immutable.set(execution.id, { projectId, amountCents: execution.amountCents, paidAt: execution.paidAt, createdAt: execution.createdAt });
  }
  if (immutable.size !== originals.size) throw new ConflictException("付款来源缺少原付款，请核对原付款记录");
  const snapshot = await loadProjectionRefundSnapshot(tx, immutable, input.memberships, new Set(input.projectIds), input.cutoffAt, input.readAt, input.maxFacts,
    input.filters?.sourceType !== "payment_execution_correction", input.filters);
  const returnedCorrectionExecutions = new Set(snapshot.corrections.map((row) => row.paymentExecutionId));
  if (correctionCandidates.some((row) => originals.has(row.paymentExecutionId) && !returnedCorrectionExecutions.has(row.paymentExecutionId))) {
    throw new ConflictException("付款更正发现与受控读取结果不一致，请刷新后核对");
  }
  return { originals, ...snapshot };
}

export function projectionCorrectionDetail(
  correction: ProjectionCorrectionFact,
  leg: "original" | "corrected",
  original: { projectCode: string; projectName: string; sourceBusinessCode: string; contractRelationshipLabel: string },
  cashKind: "company" | "enterprise" | "public_cash" | "opening_basis",
  cutoffAt: Date,
  numericProtocolVersion: 1 | 2,
  subjectLabel: string,
  includeExportMetadata = false
): Record<string, unknown> {
  const amount = leg === "original" ? correction.originalAmountCents : correction.correctedAmountCents;
  const signed = leg === "original" ? amount : -amount;
  const yuan = `${signed < 0n ? "-" : ""}${amount / 100n}.${(amount % 100n).toString().padStart(2, "0")}00`;
  const occurredAt = leg === "original" ? correction.originalPaidAt : correction.correctedPaidAt;
  const impactKind = cashKind === "opening_basis" ? "payment_correction_opening_basis" : cashKind === "company" ? "payment_correction_company_cash" :
    cashKind === "enterprise" ? "payment_correction_enterprise_cash" : "payment_correction_public_cash";
  return {
    projectCode: original.projectCode, projectName: original.projectName, sourceTypeLabel: "付款更正",
    sourceBusinessCode: original.sourceBusinessCode, factKindLabel: "付款更正", contractRelationshipLabel: original.contractRelationshipLabel,
    evidenceLevel: "A", occurredAt: occurredAt.toISOString(), confirmedAt: correction.confirmedAt.toISOString(),
    confirmedAfterAsOf: correction.confirmedAt > cutoffAt,
    impactKindLabel: cashKind === "opening_basis" ? (leg === "original" ? "冲回原对外付款依据（期初已含）" : "更正后对外付款依据（期初已含）") : (leg === "original" ? "冲回原付款" : "更正后付款"), directionLabel: cashKind === "opening_basis" ? "依据调整" : (leg === "original" ? "冲回" : "支出"),
    subjectLabel, signedImpactCents: signed.toString(), costCategoryCode: null, fundPurpose: null,
    ...(numericProtocolVersion === 2 ? { numericProtocolVersion: 1, amountYuan: `${amount / 100n}.${(amount % 100n).toString().padStart(2, "0")}00`, signedImpactYuan: yuan, amountState: "known" } : {}),
    ...(includeExportMetadata ? { _export: { sourceType: "payment_execution_correction", factKind: "fund_movement", impactKind,
      factAmountCents: amount.toString(), subjectLabels: [subjectLabel] } } : {})
  };
}

/**
 * Load refunds recorded against other-project-payment (`expense_claim_payment_execution`) rows.
 * Skips cleanly on minimal unit-test stubs that do not expose `expenseClaimPaymentExecution`.
 */
export async function buildExpenseClaimRefundSnapshot(
  tx: Partial<Pick<Prisma.TransactionClient, "operatingFact" | "operatingImpactEntry" | "paymentExecutionRefund" | "registeredFundAccount" | "expenseClaimPaymentExecution" | "expenseClaim">>,
  input: {
    projectIds: string[];
    readAt: Date;
    cutoffAt: Date;
    filters?: ProjectionFilters;
    memberships: readonly ProjectionRefundMembership[];
    maxFacts: number;
    maxImpacts: number;
    mapFact: (row: Prisma.OperatingFactGetPayload<Record<string, never>>, impacts: Prisma.OperatingImpactEntryGetPayload<Record<string, never>>[]) => ProjectionFactInput;
  }
): Promise<{ originals: Map<string, ProjectionFactInput>; refunds: OwnedProjectionRefund[] }> {
  if (!input.projectIds.length) return { originals: new Map(), refunds: [] };
  if (
    input.filters?.sourceType &&
    !["expense_claim_payment_execution", "payment_execution_refund"].includes(input.filters.sourceType)
  ) {
    return { originals: new Map(), refunds: [] };
  }
  const execClient = tx.expenseClaimPaymentExecution;
  const refundClient = tx.paymentExecutionRefund;
  if (typeof execClient?.findMany !== "function" || typeof refundClient?.findMany !== "function") {
    return { originals: new Map(), refunds: [] };
  }
  const cutoffDate = new Date(`${chinaDateOnly(input.cutoffAt)}T00:00:00.000Z`);
  const rawRefunds = await refundClient.findMany({
    where: {
      executionType: "expense_claim_payment_execution",
      projectId: { in: input.projectIds },
      expenseClaimPaymentExecutionId: { not: null },
      receivedAt: { lte: cutoffDate },
      createdAt: { lte: input.readAt }
    },
    select: {
      id: true,
      projectId: true,
      expenseClaimPaymentExecutionId: true,
      accountId: true,
      amountCents: true,
      receivedAt: true,
      createdAt: true
    },
    orderBy: { id: "asc" },
    take: input.maxFacts + 1
  });
  if (rawRefunds.length > input.maxFacts) {
    throw new PayloadTooLargeException("退款数量过多，请缩小项目范围后重试");
  }
  if (!rawRefunds.length) return { originals: new Map(), refunds: [] };

  const executionIds = [
    ...new Set(
      rawRefunds.flatMap((row) =>
        row.expenseClaimPaymentExecutionId ? [row.expenseClaimPaymentExecutionId] : []
      )
    )
  ];
  const [executions, rawFacts] = await Promise.all([
    execClient.findMany({
      where: { id: { in: executionIds }, createdAt: { lte: input.readAt } },
      select: {
        id: true,
        expenseClaimId: true,
        amountCents: true,
        paidAt: true,
        createdAt: true
      }
    }),
    tx.operatingFact?.findMany({
      where: {
        projectId: { in: input.projectIds },
        sourceType: "expense_claim_payment_execution",
        factKind: "downstream_payment",
        entryKind: "original",
        status: "confirmed",
        confirmedAt: { lte: input.readAt },
        createdAt: { lte: input.readAt },
        sourceBusinessId: { in: executionIds }
      },
      orderBy: { id: "asc" },
      take: input.maxFacts + 1
    }) ?? Promise.resolve([])
  ]);
  if (rawFacts.length > input.maxFacts) {
    throw new PayloadTooLargeException("退款关联范围过大，请缩小项目范围后重试");
  }
  const factIds = rawFacts.map((row) => row.id);
  const rawImpacts =
    factIds.length && tx.operatingImpactEntry?.findMany
      ? await tx.operatingImpactEntry.findMany({
          where: { factId: { in: factIds }, createdAt: { lte: input.readAt } },
          orderBy: { id: "asc" },
          take: input.maxImpacts + 1
        })
      : [];
  if (rawImpacts.length > input.maxImpacts) {
    throw new PayloadTooLargeException("退款关联分录过多，请缩小项目范围后重试");
  }
  const impactsByFact = new Map<string, typeof rawImpacts>();
  for (const impact of rawImpacts) {
    const list = impactsByFact.get(impact.factId) ?? [];
    list.push(impact);
    impactsByFact.set(impact.factId, list);
  }
  const originals = new Map<string, ProjectionFactInput>();
  for (const row of rawFacts) {
    const mapped = input.mapFact(row, impactsByFact.get(row.id) ?? []);
    if (originals.has(mapped.sourceBusinessId)) {
      throw new ConflictException("原费用付款经营事实重复，请核对原付款记录");
    }
    originals.set(mapped.sourceBusinessId, mapped);
  }
  if (executionIds.some((id) => !originals.has(id))) {
    throw new ConflictException("其他项目付款退款缺少原付款经营事实，请先核对历史记录");
  }

  const claimIds = [...new Set(executions.map((row) => row.expenseClaimId))];
  const claims =
    claimIds.length && tx.expenseClaim?.findMany
      ? await tx.expenseClaim.findMany({
          where: { id: { in: claimIds } },
          select: { id: true, projectId: true }
        })
      : [];
  const claimProjects = new Map(claims.map((row) => [row.id, row.projectId]));

  const immutable = new Map<string, { projectId: string; amountCents: bigint; paidAt: Date; createdAt: Date }>();
  for (const execution of executions) {
    const projectId = claimProjects.get(execution.expenseClaimId);
    const original = originals.get(execution.id);
    if (
      !original ||
      !projectId ||
      original.projectId !== projectId ||
      original.amountCents !== execution.amountCents ||
      Date.parse(original.occurredAt) !== execution.paidAt.getTime()
    ) {
      throw new ConflictException("其他项目付款来源事实与原付款不一致，请核对原付款记录");
    }
    immutable.set(execution.id, {
      projectId,
      amountCents: execution.amountCents,
      paidAt: execution.paidAt,
      createdAt: execution.createdAt
    });
  }
  if (immutable.size !== originals.size) {
    throw new ConflictException("其他项目付款退款缺少原付款，请核对原付款记录");
  }

  const normalizedRefunds: ProjectionRefundFact[] = rawRefunds.map((row) => ({
    id: row.id,
    projectId: row.projectId,
    paymentExecutionId: row.expenseClaimPaymentExecutionId,
    accountId: row.accountId,
    amountCents: row.amountCents,
    receivedAt: row.receivedAt,
    createdAt: row.createdAt
  }));
  validateProjectionRefundFacts(normalizedRefunds, immutable, input.cutoffAt, input.readAt);

  const accountIds = [...new Set(normalizedRefunds.flatMap((row) => (row.accountId ? [row.accountId] : [])))];
  const accounts =
    accountIds.length && tx.registeredFundAccount?.findMany
      ? await tx.registeredFundAccount.findMany({
          where: { id: { in: accountIds } },
          select: { id: true, kind: true, companyEntityId: true, createdAt: true }
        })
      : [];
  const accountById = new Map(accounts.map((account) => [account.id, account]));

  const owned: OwnedProjectionRefund[] = [];
  for (const refund of normalizedRefunds) {
    const owner = resolveProjectionRefundAccount(
      refund,
      refund.accountId ? accountById.get(refund.accountId) : undefined,
      input.memberships,
      input.readAt
    );
    if (input.filters?.constructionEnterpriseId) continue;
    if (
      input.filters?.companyEntityId &&
      (owner.kind !== "company" || owner.companyEntityId !== input.filters.companyEntityId)
    ) {
      continue;
    }
    owned.push({ ...refund, owner });
  }
  return { originals, refunds: owned };
}
