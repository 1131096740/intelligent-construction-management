import { BadRequestException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { isBridgedChangeSupplementCarrier } from "../contract/contract-supplement-convergence";
import { isHistoricalUpwardDraft } from "../contract-takeover/historical-upward-authority";
import { loadNonAffiliateUpwardSettlementEffectiveMap } from "./upward-remittance-lineage";

/**
 * OPS-07：施工企业已付金额 = 施工企业直接付下游 + 施工企业转我方 + 项目代付 + 历史挂靠期初已付。
 *
 * 这不是 #418 的「项目对外支付」：对外支付还包含我方对下游的实际支付。
 * 两个指标成对定义、口径不同，禁止相加。
 *
 * 我方收到施工企业拨款后再由我方付下游，落在我方付款事实上，
 * 不会进入本口径，因此不会重复计算施工企业的直接已付。
 */
export const CONSTRUCTION_ENTERPRISE_PAID_SOURCES = [
  "project_affiliate_payment_fact",
  "project_upstream_fund_fact",
  "project_proxy_payment",
  "contract_takeover_opening_paid"
] as const;

export type ConstructionEnterprisePaidSource =
  (typeof CONSTRUCTION_ENTERPRISE_PAID_SOURCES)[number];

export type ConstructionEnterprisePaidKind =
  | "downstream_payment"
  | "affiliate_remittance_to_company";

export interface ConstructionEnterprisePaidFact {
  id: string;
  kind: ConstructionEnterprisePaidKind;
  counterpartyName: string;
  occurredAt: Date;
  amountCents: bigint;
  effectDirection: "increase" | "decrease";
  settlementLedgerId: string | null;
  paymentKind?: string;
}

export interface ConstructionEnterprisePaidLedger {
  ledgerId: string;
  effectiveAmountCents: bigint;
  paidAmountCents: bigint;
}

export interface ConstructionEnterprisePaidSummary {
  downstreamCents: bigint;
  remittanceCents: bigint;
  paidCents: bigint;
  overpaidCents: bigint;
}

export interface ConstructionEnterprisePaidPendingCorrection {
  originalFactId: string;
  reversalFactId: string;
  replacementFactId: string;
  amountCents: bigint;
  occurredAt: Date;
  counterpartyName: string;
  companyEntityId?: string | null;
  affiliateCompanyContractId?: string | null;
  evidenceReference?: string | null;
  recordedByUserId: string;
}

export interface ConstructionEnterprisePaidEntry extends ConstructionEnterprisePaidFact {
  sourceType: ConstructionEnterprisePaidSource;
  ledgerOverpaidCents: bigint;
  entryKind?: string;
  companyEntityId?: string | null;
  affiliateCompanyContractId?: string | null;
  evidenceReference?: string | null;
  correctable?: boolean;
  hasConfirmedReversal?: boolean;
  pendingCorrection?: ConstructionEnterprisePaidPendingCorrection | null;
}

function signedAmount(fact: {
  effectDirection: string;
  amountCents: bigint;
}): bigint {
  return fact.effectDirection === "decrease" ? -fact.amountCents : fact.amountCents;
}

function mapSettlementLedgers(
  settlements: Array<{
    id: string;
    ledgerId: string;
    effectDirection: string;
    amountCents: bigint;
  }>
) {
  const effectiveByLedger = new Map<string, bigint>();
  const ledgerBySettlementFact = new Map<string, string>();
  for (const settlement of settlements) {
    ledgerBySettlementFact.set(settlement.id, settlement.ledgerId);
    effectiveByLedger.set(
      settlement.ledgerId,
      (effectiveByLedger.get(settlement.ledgerId) ?? 0n) +
        signedAmount(settlement)
    );
  }
  return { effectiveByLedger, ledgerBySettlementFact };
}

function overpaidByLedger(
  effectiveByLedger: Map<string, bigint>,
  paidByLedger: Map<string, bigint>
): Map<string, bigint> {
  const result = new Map<string, bigint>();
  for (const [ledgerId, paid] of paidByLedger) {
    const effective = effectiveByLedger.get(ledgerId) ?? 0n;
    result.set(ledgerId, paid > effective ? paid - effective : 0n);
  }
  return result;
}

export function summarizeConstructionEnterprisePaid(
  facts: ConstructionEnterprisePaidFact[],
  settlements: Array<{
    id: string;
    ledgerId: string;
    effectDirection: string;
    amountCents: bigint;
  }>
): ConstructionEnterprisePaidSummary {
  const { effectiveByLedger } = mapSettlementLedgers(settlements);
  let downstreamCents = 0n;
  let remittanceCents = 0n;
  const paidByLedger = new Map<string, bigint>();
  for (const fact of facts) {
    const signed = signedAmount(fact);
    if (fact.kind === "downstream_payment") downstreamCents += signed;
    else remittanceCents += signed;
    if (fact.settlementLedgerId) {
      paidByLedger.set(
        fact.settlementLedgerId,
        (paidByLedger.get(fact.settlementLedgerId) ?? 0n) + signed
      );
    }
  }
  let overpaidCents = 0n;
  for (const overpaid of overpaidByLedger(effectiveByLedger, paidByLedger).values()) {
    overpaidCents += overpaid;
  }
  return {
    downstreamCents,
    remittanceCents,
    paidCents: downstreamCents + remittanceCents,
    overpaidCents
  };
}

function isSimpleTakeoverDraftData(draftData: Prisma.JsonValue | null | undefined): boolean {
  if (!draftData || typeof draftData !== "object" || Array.isArray(draftData)) {
    return false;
  }
  const simple = (draftData as Record<string, unknown>).simpleTakeover;
  return Boolean(
    simple &&
      typeof simple === "object" &&
      !Array.isArray(simple) &&
      (simple as Record<string, unknown>).entry === "simple_takeover"
  );
}

/**
 * 读取项目下已激活确认的历史挂靠期初已付（施工企业直接付表外下游 + 对上期初已收转我方）。
 *
 * - `simpleTakeoverOnly: true` 用于对齐扣减经营投影 `constructionEnterpriseFundsCents`
 *   未写 `construction_enterprise_funds_decrease` 的简易历史接管期初已付（避免对非简易逐笔接管重复扣减）。
 * - `simpleTakeoverOnly: false`（默认）用于汇总全部历史挂靠期初已付。
 */
export async function readHistoricalAffiliateOpeningPaid(
  tx: Prisma.TransactionClient,
  projectId: string,
  options: { simpleTakeoverOnly?: boolean } = {}
): Promise<{
  downstreamCents: bigint;
  remittanceCents: bigint;
  totalCents: bigint;
  entries: ConstructionEnterprisePaidEntry[];
}> {
  const empty = {
    downstreamCents: 0n,
    remittanceCents: 0n,
    totalCents: 0n,
    entries: [] as ConstructionEnterprisePaidEntry[]
  };
  if (
    typeof tx.contract?.findMany !== "function" ||
    typeof tx.contractTakeover?.findMany !== "function" ||
    typeof tx.contractVersion?.findMany !== "function"
  ) {
    return empty;
  }

  const contracts = await tx.contract.findMany({
    where: { projectId, voidedAt: null },
    select: {
      id: true,
      code: true,
      name: true,
      counterparty: true,
      contractTypeKey: true
    }
  });
  if (contracts.length === 0) return empty;
  const contractById = new Map(contracts.map((c) => [c.id, c]));
  const contractIds = contracts.map((c) => c.id);

  const takeovers = await tx.contractTakeover.findMany({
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
      activatedAt: true,
      confirmedAt: true,
      historicalPaidCents: true,
      historicalProxyPaidCents: true,
      historicalAdvancePaidCents: true
    }
  });
  if (takeovers.length === 0) return empty;

  const latestTakeoverByContractId = new Map<string, (typeof takeovers)[number]>();
  for (const takeover of takeovers) {
    if (!latestTakeoverByContractId.has(takeover.contractId)) {
      latestTakeoverByContractId.set(takeover.contractId, takeover);
    }
  }
  const activeTakeovers = [...latestTakeoverByContractId.values()];
  const versionIds = [...new Set(activeTakeovers.map((t) => t.contractVersionId))];
  const versions = await tx.contractVersion.findMany({
    where: { id: { in: versionIds } },
    select: {
      id: true,
      status: true,
      signingSubjectType: true,
      companyEntityNameSnapshot: true,
      affiliateNameSnapshot: true,
      draftData: true
    }
  });
  const versionById = new Map(versions.map((v) => [v.id, v]));

  let downstreamCents = 0n;
  let remittanceCents = 0n;
  const entries: ConstructionEnterprisePaidEntry[] = [];

  for (const takeover of activeTakeovers) {
    const contract = contractById.get(takeover.contractId);
    const version = versionById.get(takeover.contractVersionId);
    if (!contract || !version) continue;
    if (isBridgedChangeSupplementCarrier(contract, version)) continue;
    if (options.simpleTakeoverOnly === true && !isSimpleTakeoverDraftData(version.draftData)) {
      continue;
    }

    const isUpward =
      version.signingSubjectType === "upward" ||
      isHistoricalUpwardDraft(version.draftData);
    const isAffiliate = !isUpward && version.signingSubjectType === "affiliate";
    if (!isUpward && !isAffiliate) continue;

    const paid = BigInt(takeover.historicalPaidCents ?? 0n);
    const proxyPaid = BigInt(takeover.historicalProxyPaidCents ?? 0n);
    const advanceOutside =
      takeover.takeoverLevel === "NONE"
        ? 0n
        : BigInt(takeover.historicalAdvancePaidCents ?? 0n);
    const occurredAt = takeover.activatedAt ?? takeover.confirmedAt ?? new Date(0);

    if (isUpward) {
      const amountCents = paid + advanceOutside;
      if (amountCents <= 0n) continue;
      remittanceCents += amountCents;
      entries.push({
        id: `opening-paid:${takeover.id}`,
        entryKind: "original",
        kind: "affiliate_remittance_to_company",
        sourceType: "contract_takeover_opening_paid",
        counterpartyName:
          version.companyEntityNameSnapshot?.trim() ||
          contract.counterparty?.trim() ||
          contract.name,
        occurredAt,
        amountCents,
        effectDirection: "increase",
        settlementLedgerId: null,
        evidenceReference: contract.code ?? contract.name,
        ledgerOverpaidCents: 0n,
        correctable: false,
        hasConfirmedReversal: false,
        pendingCorrection: null
      });
    } else {
      const amountCents = paid + proxyPaid + advanceOutside;
      if (amountCents <= 0n) continue;
      downstreamCents += amountCents;
      entries.push({
        id: `opening-paid:${takeover.id}`,
        entryKind: "original",
        kind: "downstream_payment",
        sourceType: "contract_takeover_opening_paid",
        counterpartyName: contract.counterparty?.trim() || contract.name,
        occurredAt,
        amountCents,
        effectDirection: "increase",
        settlementLedgerId: null,
        paymentKind: "historical_opening",
        evidenceReference: contract.code ?? contract.name,
        ledgerOverpaidCents: 0n,
        correctable: false,
        hasConfirmedReversal: false,
        pendingCorrection: null
      });
    }
  }

  return {
    downstreamCents,
    remittanceCents,
    totalCents: downstreamCents + remittanceCents,
    entries
  };
}

/**
 * 同一项目内已确认的施工企业已付事实。只统计数据事实，不读取经营投影，
 * 因此即使经营账本尚未启用，也能给出真实已付金额。
 */
export async function readConstructionEnterprisePaid(
  tx: Prisma.TransactionClient,
  projectId: string
): Promise<{
  summary: ConstructionEnterprisePaidSummary;
  entries: ConstructionEnterprisePaidEntry[];
}> {
  const [payments, remittances, settlements, settlementOwners, proxyPayments, openingPaid] =
    await Promise.all([
      tx.projectAffiliatePaymentFact.findMany({
        where: { projectId, status: "confirmed" },
        select: {
          id: true,
          counterpartyName: true,
          paidAt: true,
          amountCents: true,
          effectDirection: true,
          settlementLedgerId: true,
          paymentKind: true
        }
      }),
      tx.projectUpstreamFundFact.findMany({
        where: {
          projectId,
          status: "confirmed",
          factType: "affiliate_remittance_to_company"
        },
        select: {
          id: true,
          counterpartyName: true,
          occurredAt: true,
          amountCents: true,
          effectDirection: true,
          affiliateSettlementFactId: true
        }
      }),
      tx.projectAffiliateSettlementFact.findMany({
        where: { projectId, status: "confirmed" },
        select: {
          id: true,
          ledgerId: true,
          effectDirection: true,
          amountCents: true
        }
      }),
      tx.projectAffiliateSettlementFact.findMany({
        where: { projectId },
        select: { id: true, ledgerId: true }
      }),
      typeof tx.projectProxyPayment?.findMany === "function"
        ? tx.projectProxyPayment.findMany({
            where: { projectId, voidedAt: null },
            select: {
              id: true,
              paidTargetName: true,
              paidAt: true,
              amountCents: true,
              paymentType: true
            }
          })
        : Promise.resolve([]),
      readHistoricalAffiliateOpeningPaid(tx, projectId)
    ]);

  const { effectiveByLedger, ledgerBySettlementFact } =
    mapSettlementLedgers(settlements);
  const ledgerByAnySettlementFact = new Map(ledgerBySettlementFact);
  for (const owner of settlementOwners) {
    if (!ledgerByAnySettlementFact.has(owner.id)) {
      ledgerByAnySettlementFact.set(owner.id, owner.ledgerId);
    }
  }

  const unmatchedRemittanceSettlementIds = [
    ...new Set(
      remittances
        .map((remittance) => remittance.affiliateSettlementFactId)
        .filter(
          (id): id is string =>
            typeof id === "string" &&
            id.length > 0 &&
            !ledgerByAnySettlementFact.has(id)
        )
    )
  ];
  const historicalPaidBaseByLedger = new Map<string, bigint>();
  if (unmatchedRemittanceSettlementIds.length > 0) {
    const nonAffiliateSettlements =
      await loadNonAffiliateUpwardSettlementEffectiveMap(
        tx,
        projectId,
        unmatchedRemittanceSettlementIds
      );
    for (const [settlementId, info] of nonAffiliateSettlements) {
      ledgerByAnySettlementFact.set(settlementId, info.ledgerId);
      effectiveByLedger.set(info.ledgerId, info.effectiveAmountCents);
      if (info.historicalPaidBaseCents > 0n) {
        historicalPaidBaseByLedger.set(
          info.ledgerId,
          info.historicalPaidBaseCents
        );
      }
    }
  }

  const facts: ConstructionEnterprisePaidEntry[] = [];
  for (const payment of payments) {
    facts.push({
      id: payment.id,
      kind: "downstream_payment",
      sourceType: "project_affiliate_payment_fact",
      counterpartyName: payment.counterpartyName,
      occurredAt: payment.paidAt,
      amountCents: payment.amountCents,
      effectDirection: payment.effectDirection as "increase" | "decrease",
      settlementLedgerId: payment.settlementLedgerId,
      paymentKind: payment.paymentKind,
      ledgerOverpaidCents: 0n
    });
  }
  for (const remittance of remittances) {
    const ledgerId = remittance.affiliateSettlementFactId
      ? ledgerByAnySettlementFact.get(remittance.affiliateSettlementFactId) ?? null
      : null;
    facts.push({
      id: remittance.id,
      kind: "affiliate_remittance_to_company",
      sourceType: "project_upstream_fund_fact",
      counterpartyName: remittance.counterpartyName,
      occurredAt: remittance.occurredAt,
      amountCents: remittance.amountCents,
      effectDirection: remittance.effectDirection as "increase" | "decrease",
      settlementLedgerId: ledgerId,
      ledgerOverpaidCents: 0n
    });
  }
  for (const proxy of proxyPayments) {
    facts.push({
      id: proxy.id,
      entryKind: "original",
      kind: "downstream_payment",
      sourceType: "project_proxy_payment",
      counterpartyName: proxy.paidTargetName,
      occurredAt: proxy.paidAt,
      amountCents: proxy.amountCents,
      effectDirection: "increase",
      settlementLedgerId: null,
      paymentKind: proxy.paymentType,
      ledgerOverpaidCents: 0n,
      correctable: false,
      hasConfirmedReversal: false,
      pendingCorrection: null
    });
  }
  for (const opening of openingPaid.entries) {
    facts.push(opening);
  }

  const paidByLedger = new Map<string, bigint>();
  for (const fact of facts) {
    if (!fact.settlementLedgerId) continue;
    paidByLedger.set(
      fact.settlementLedgerId,
      (paidByLedger.get(fact.settlementLedgerId) ?? 0n) + signedAmount(fact)
    );
  }
  for (const [ledgerId, historicalBase] of historicalPaidBaseByLedger) {
    if (paidByLedger.has(ledgerId)) {
      paidByLedger.set(ledgerId, paidByLedger.get(ledgerId)! + historicalBase);
    }
  }
  const overpaid = overpaidByLedger(effectiveByLedger, paidByLedger);
  for (const fact of facts) {
    fact.ledgerOverpaidCents = fact.settlementLedgerId
      ? overpaid.get(fact.settlementLedgerId) ?? 0n
      : 0n;
  }

  let downstreamCents = 0n;
  let remittanceCents = 0n;
  for (const fact of facts) {
    if (fact.kind === "downstream_payment") downstreamCents += signedAmount(fact);
    else remittanceCents += signedAmount(fact);
  }
  let overpaidCents = 0n;
  for (const amount of overpaid.values()) overpaidCents += amount;

  return {
    summary: {
      downstreamCents,
      remittanceCents,
      paidCents: downstreamCents + remittanceCents,
      overpaidCents
    },
    entries: facts
  };
}

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;

export interface ConstructionEnterprisePaidCursor {
  occurredAt: string;
  id: string;
}

export function encodeConstructionEnterprisePaidCursor(
  position: ConstructionEnterprisePaidCursor
): string {
  return Buffer.from(JSON.stringify({ v: 1, ...position }), "utf8").toString(
    "base64url"
  );
}

export function decodeConstructionEnterprisePaidCursor(
  cursor: string
): ConstructionEnterprisePaidCursor {
  try {
    const parsed = JSON.parse(
      Buffer.from(cursor, "base64url").toString("utf8")
    ) as { v?: unknown; occurredAt?: unknown; id?: unknown };
    if (
      parsed.v !== 1 ||
      typeof parsed.occurredAt !== "string" ||
      typeof parsed.id !== "string" ||
      !parsed.id ||
      Number.isNaN(Date.parse(parsed.occurredAt))
    ) {
      throw new Error("游标内容错误");
    }
    return { occurredAt: parsed.occurredAt, id: parsed.id };
  } catch {
    throw new BadRequestException("施工企业已付明细游标无效或与当前查询不匹配");
  }
}

function compareDescending(
  left: ConstructionEnterprisePaidEntry,
  right: ConstructionEnterprisePaidEntry
) {
  const difference = right.occurredAt.getTime() - left.occurredAt.getTime();
  if (difference !== 0) return difference;
  return left.id < right.id ? 1 : left.id > right.id ? -1 : 0;
}

/** 项目总览下钻：收款方/金额/时间，跨付下游与转我方两条事实族。 */
export async function listConstructionEnterprisePaid(
  tx: Prisma.TransactionClient,
  projectId: string,
  input: { cursor?: string; pageSize?: number } = {}
) {
  const pageSize = input.pageSize ?? DEFAULT_PAGE_SIZE;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
    throw new BadRequestException("施工企业已付明细每页条数必须是 1 到 200 的整数");
  }
  const position = input.cursor
    ? decodeConstructionEnterprisePaidCursor(input.cursor)
    : null;
  const cursorAt = position ? new Date(position.occurredAt) : null;
  const paymentWhere: Prisma.ProjectAffiliatePaymentFactWhereInput = {
    projectId,
    status: "confirmed",
    ...(position && cursorAt
      ? {
          OR: [
            { paidAt: { lt: cursorAt } },
            { paidAt: cursorAt, id: { lt: position.id } }
          ]
        }
      : {})
  };
  const remittanceWhere: Prisma.ProjectUpstreamFundFactWhereInput = {
    projectId,
    status: "confirmed",
    factType: "affiliate_remittance_to_company",
    ...(position && cursorAt
      ? {
          OR: [
            { occurredAt: { lt: cursorAt } },
            { occurredAt: cursorAt, id: { lt: position.id } }
          ]
        }
      : {})
  };
  const proxyWhere: Prisma.ProjectProxyPaymentWhereInput = {
    projectId,
    voidedAt: null,
    ...(position && cursorAt
      ? {
          OR: [
            { paidAt: { lt: cursorAt } },
            { paidAt: cursorAt, id: { lt: position.id } }
          ]
        }
      : {})
  };
  const [payments, remittances, settlements, settlementOwners, proxyPayments, openingPaid] =
    await Promise.all([
      tx.projectAffiliatePaymentFact.findMany({
        where: paymentWhere,
        select: {
          id: true,
          entryKind: true,
          counterpartyName: true,
          paidAt: true,
          amountCents: true,
          effectDirection: true,
          settlementLedgerId: true,
          paymentKind: true,
          status: true
        },
        orderBy: [{ paidAt: "desc" }, { id: "desc" }],
        take: pageSize + 1
      }),
      tx.projectUpstreamFundFact.findMany({
        where: remittanceWhere,
        select: {
          id: true,
          entryKind: true,
          counterpartyName: true,
          occurredAt: true,
          amountCents: true,
          effectDirection: true,
          companyEntityId: true,
          affiliateCompanyContractId: true,
          affiliateSettlementFactId: true,
          evidenceReference: true
        },
        orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
        take: pageSize + 1
      }),
      tx.projectAffiliateSettlementFact.findMany({
        where: { projectId, status: "confirmed" },
        select: {
          id: true,
          ledgerId: true,
          effectDirection: true,
          amountCents: true
        }
      }),
      tx.projectAffiliateSettlementFact.findMany({
        where: { projectId },
        select: { id: true, ledgerId: true }
      }),
      typeof tx.projectProxyPayment?.findMany === "function"
        ? tx.projectProxyPayment.findMany({
            where: proxyWhere,
            select: {
              id: true,
              paidTargetName: true,
              paidAt: true,
              amountCents: true,
              paymentType: true
            },
            orderBy: [{ paidAt: "desc" }, { id: "desc" }],
            take: pageSize + 1
          })
        : Promise.resolve([]),
      readHistoricalAffiliateOpeningPaid(tx, projectId)
    ]);

  const { ledgerBySettlementFact } = mapSettlementLedgers(settlements);
  const ledgerByAnySettlementFact = new Map(ledgerBySettlementFact);
  for (const owner of settlementOwners) {
    if (!ledgerByAnySettlementFact.has(owner.id)) {
      ledgerByAnySettlementFact.set(owner.id, owner.ledgerId);
    }
  }

  const filteredOpeningEntries =
    position && cursorAt
      ? openingPaid.entries.filter((entry) => {
          const time = entry.occurredAt.getTime();
          const cursorTime = cursorAt.getTime();
          return time < cursorTime || (time === cursorTime && entry.id < position.id);
        })
      : openingPaid.entries;

  const merged: ConstructionEnterprisePaidEntry[] = [
    ...payments.map((payment) => ({
      id: payment.id,
      entryKind: payment.entryKind,
      kind: "downstream_payment" as const,
      sourceType: "project_affiliate_payment_fact" as const,
      counterpartyName: payment.counterpartyName,
      occurredAt: payment.paidAt,
      amountCents: payment.amountCents,
      effectDirection: payment.effectDirection as "increase" | "decrease",
      settlementLedgerId: payment.settlementLedgerId,
      paymentKind: payment.paymentKind,
      evidenceReference: null,
      ledgerOverpaidCents: 0n
    })),
    ...remittances.map((remittance) => ({
      id: remittance.id,
      entryKind: remittance.entryKind,
      kind: "affiliate_remittance_to_company" as const,
      sourceType: "project_upstream_fund_fact" as const,
      counterpartyName: remittance.counterpartyName,
      occurredAt: remittance.occurredAt,
      amountCents: remittance.amountCents,
      effectDirection: remittance.effectDirection as "increase" | "decrease",
      companyEntityId: remittance.companyEntityId ?? null,
      affiliateCompanyContractId: remittance.affiliateCompanyContractId ?? null,
      evidenceReference: remittance.evidenceReference ?? null,
      settlementLedgerId: remittance.affiliateSettlementFactId
        ? ledgerByAnySettlementFact.get(remittance.affiliateSettlementFactId) ?? null
        : null,
      ledgerOverpaidCents: 0n
    })),
    ...proxyPayments.map((proxy) => ({
      id: proxy.id,
      entryKind: "original",
      kind: "downstream_payment" as const,
      sourceType: "project_proxy_payment" as const,
      counterpartyName: proxy.paidTargetName,
      occurredAt: proxy.paidAt,
      amountCents: proxy.amountCents,
      effectDirection: "increase" as const,
      settlementLedgerId: null,
      paymentKind: proxy.paymentType,
      evidenceReference: null,
      ledgerOverpaidCents: 0n,
      correctable: false,
      hasConfirmedReversal: false,
      pendingCorrection: null
    })),
    ...filteredOpeningEntries
  ].sort(compareDescending);

  const page = merged.slice(0, pageSize);
  const nextPosition = merged.length > pageSize ? page[page.length - 1] : null;

  const paymentPageIds = page
    .filter((entry) => entry.sourceType === "project_affiliate_payment_fact")
    .map((entry) => entry.id);
  const remittancePageIds = page
    .filter((entry) => entry.sourceType === "project_upstream_fund_fact")
    .map((entry) => entry.id);

  const [paymentAdjustments, remittanceAdjustments] = await Promise.all([
    paymentPageIds.length
      ? tx.projectAffiliatePaymentFact.findMany({
          where: {
            projectId,
            adjustsFactId: { in: paymentPageIds },
            entryKind: { in: ["reversal", "correction"] },
            status: { in: ["pending_confirm", "confirmed"] }
          },
          select: {
            id: true,
            adjustsFactId: true,
            entryKind: true,
            status: true,
            amountCents: true,
            paidAt: true,
            counterpartyName: true,
            recordedByUserId: true
          }
        })
      : Promise.resolve([]),
    remittancePageIds.length
      ? tx.projectUpstreamFundFact.findMany({
          where: {
            projectId,
            adjustsFactId: { in: remittancePageIds },
            entryKind: { in: ["reversal", "correction"] },
            status: { in: ["pending_confirm", "confirmed"] }
          },
          select: {
            id: true,
            adjustsFactId: true,
            entryKind: true,
            status: true,
            amountCents: true,
            occurredAt: true,
            counterpartyName: true,
            companyEntityId: true,
            affiliateCompanyContractId: true,
            evidenceReference: true,
            recordedByUserId: true
          }
        })
      : Promise.resolve([])
  ]);

  const confirmedReversedIds = new Set<string>();
  const pendingReversalByOriginal = new Map<string, string>();
  const pendingCorrectionByOriginal = new Map<
    string,
    {
      id: string;
      amountCents: bigint;
      occurredAt: Date;
      counterpartyName: string;
      companyEntityId?: string | null;
      affiliateCompanyContractId?: string | null;
      evidenceReference?: string | null;
      recordedByUserId: string;
    }
  >();

  for (const adj of paymentAdjustments) {
    if (!adj.adjustsFactId) continue;
    if (adj.entryKind === "reversal") {
      if (adj.status === "confirmed") confirmedReversedIds.add(adj.adjustsFactId);
      else pendingReversalByOriginal.set(adj.adjustsFactId, adj.id);
    } else if (adj.entryKind === "correction" && adj.status === "pending_confirm") {
      pendingCorrectionByOriginal.set(adj.adjustsFactId, {
        id: adj.id,
        amountCents: adj.amountCents,
        occurredAt: adj.paidAt,
        counterpartyName: adj.counterpartyName,
        evidenceReference: null,
        recordedByUserId: adj.recordedByUserId
      });
    }
  }
  for (const adj of remittanceAdjustments) {
    if (!adj.adjustsFactId) continue;
    if (adj.entryKind === "reversal") {
      if (adj.status === "confirmed") confirmedReversedIds.add(adj.adjustsFactId);
      else pendingReversalByOriginal.set(adj.adjustsFactId, adj.id);
    } else if (adj.entryKind === "correction" && adj.status === "pending_confirm") {
      pendingCorrectionByOriginal.set(adj.adjustsFactId, {
        id: adj.id,
        amountCents: adj.amountCents,
        occurredAt: adj.occurredAt,
        counterpartyName: adj.counterpartyName,
        companyEntityId: adj.companyEntityId ?? null,
        affiliateCompanyContractId: adj.affiliateCompanyContractId ?? null,
        evidenceReference: adj.evidenceReference ?? null,
        recordedByUserId: adj.recordedByUserId
      });
    }
  }

  for (const fact of page) {
    if (
      fact.sourceType !== "project_affiliate_payment_fact" &&
      fact.sourceType !== "project_upstream_fund_fact"
    ) {
      fact.hasConfirmedReversal = false;
      fact.pendingCorrection = null;
      fact.correctable = false;
      continue;
    }
    const hasConfirmedReversal = confirmedReversedIds.has(fact.id);
    const pendingReversalId = pendingReversalByOriginal.get(fact.id);
    const pendingReplacement = pendingCorrectionByOriginal.get(fact.id);
    const pendingCorrection: ConstructionEnterprisePaidPendingCorrection | null =
      pendingReversalId && pendingReplacement
        ? {
            originalFactId: fact.id,
            reversalFactId: pendingReversalId,
            replacementFactId: pendingReplacement.id,
            amountCents: pendingReplacement.amountCents,
            occurredAt: pendingReplacement.occurredAt,
            counterpartyName: pendingReplacement.counterpartyName,
            companyEntityId: pendingReplacement.companyEntityId ?? null,
            affiliateCompanyContractId:
              pendingReplacement.affiliateCompanyContractId ?? null,
            evidenceReference: pendingReplacement.evidenceReference ?? null,
            recordedByUserId: pendingReplacement.recordedByUserId
          }
        : null;
    fact.hasConfirmedReversal = hasConfirmedReversal;
    fact.pendingCorrection = pendingCorrection;
    fact.correctable =
      fact.kind === "downstream_payment"
        ? (fact.entryKind ?? "original") === "original" &&
          !hasConfirmedReversal &&
          !pendingCorrection
        : ["original", "correction"].includes(fact.entryKind ?? "original") &&
          !hasConfirmedReversal &&
          !pendingCorrection;
  }

  // 超付提示按结算账本口径计算；下钻会返回项目全部已确认事实中的账本余额，
  // 因此这里补充读取同账本事实，避免只按当前页误判。
  const allFacts = await readConstructionEnterprisePaid(tx, projectId);
  const allFactById = new Map(allFacts.entries.map((fact) => [fact.id, fact]));
  const overpaidByLedgerId = new Map<string, bigint>();
  for (const fact of allFacts.entries) {
    if (fact.settlementLedgerId) {
      overpaidByLedgerId.set(fact.settlementLedgerId, fact.ledgerOverpaidCents);
    }
  }
  for (const fact of page) {
    const resolved = allFactById.get(fact.id);
    if (resolved) {
      fact.settlementLedgerId = resolved.settlementLedgerId;
      fact.ledgerOverpaidCents = resolved.ledgerOverpaidCents;
    } else {
      fact.ledgerOverpaidCents = fact.settlementLedgerId
        ? overpaidByLedgerId.get(fact.settlementLedgerId) ?? 0n
        : 0n;
    }
  }

  return {
    items: page,
    summary: allFacts.summary,
    nextCursor: nextPosition
      ? encodeConstructionEnterprisePaidCursor({
          occurredAt: nextPosition.occurredAt.toISOString(),
          id: nextPosition.id
        })
      : null
  };
}
