import type { Prisma } from "@prisma/client";
import {
  isEffectiveInsideDownstreamContract,
  isUpwardContractVersion,
  isUpwardDraftData,
  loadTakeoverRootDraftDataByContractIds
} from "../contract/contract-subject-guard";

export interface ContractInvoiceReceiptSummary {
  contractId: string;
  historicalInvoicedCents: bigint;
  activeReceiptsNetCents: bigint;
  activeReceiptsPositiveCents: bigint;
  activeRedOffsetCents: bigint;
  activeReceiptCount: number;
  legacyInvoiceRecordCents: bigint;
  totalInvoicedCents: bigint;
  confirmedTakeoverId: string | null;
}

export interface CompanyEntityInvoiceReceiptSummary {
  companyEntityId: string;
  activeReceiptsNetCents: bigint;
  historicalInvoicedCents: bigint;
  totalCents: bigint;
}

export interface LegacyContractInvoiceRow {
  id: string;
  contractId: string;
  issueDate: Date;
  invoiceNumber: string | null;
  externalIdentifier: string | null;
  invoiceCode: string | null;
  invoiceType: string;
  direction: string | null;
  sourceBusinessType: string;
  taxRateSnapshot: Prisma.Decimal | null;
  totalAmountCents: bigint;
  signedAmountCents: bigint;
  isRedInvoice: boolean;
}

export interface SummarizeContractInvoiceReceiptsOptions {
  cutoffEnd?: Date;
  sourceBusinessIdsByContractId?: ReadonlyMap<string, readonly string[]>;
}

type ReadClient = {
  contractTakeover?: {
    findMany?: Prisma.TransactionClient["contractTakeover"]["findMany"];
  };
  contractInvoiceReceipt?: {
    findMany?: Prisma.TransactionClient["contractInvoiceReceipt"]["findMany"];
  };
  contractVersion?: {
    findMany?: Prisma.TransactionClient["contractVersion"]["findMany"];
  };
  contract?: {
    findMany?: Prisma.TransactionClient["contract"]["findMany"];
  };
  settlement?: {
    findMany?: Prisma.TransactionClient["settlement"]["findMany"];
  };
  paymentRequest?: {
    findMany?: Prisma.TransactionClient["paymentRequest"]["findMany"];
  };
  paymentExecution?: {
    findMany?: Prisma.TransactionClient["paymentExecution"]["findMany"];
  };
  invoiceRecord?: {
    findMany?: Prisma.TransactionClient["invoiceRecord"]["findMany"];
  };
};

function absBigInt(value: bigint): bigint {
  return value < 0n ? -value : value;
}

/**
 * 将日期值转换为 UTC 午夜的纯日期边界（匹配 PostgreSQL DATE 列）。
 * 对于带时分秒的截止时间（如上海时间 23:59:59.999），按 Asia/Shanghai 自然日取截止日。
 */
export function toShanghaiDateOnlyUtc(date: Date): Date {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  });
  const formatted = formatter.format(date);
  const [y, m, d] = formatted.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function formatUtcDateOnly(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function parseStrictDateOnlyUtc(raw: string): Date | null {
  const trimmed = raw.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

export function createEmptyContractInvoiceReceiptSummary(
  contractId: string
): ContractInvoiceReceiptSummary {
  return {
    contractId,
    historicalInvoicedCents: 0n,
    activeReceiptsNetCents: 0n,
    activeReceiptsPositiveCents: 0n,
    activeRedOffsetCents: 0n,
    activeReceiptCount: 0,
    legacyInvoiceRecordCents: 0n,
    totalInvoicedCents: 0n,
    confirmedTakeoverId: null
  };
}

/**
 * 读取指定合同集合的历史只读 `InvoiceRecord`（自动排除出项 `direction === "outbound"`，红字取负，按合同去重）。
 */
export async function loadLegacyContractInvoicesByContractIds(
  client: ReadClient,
  rawContractIds: readonly string[],
  options: SummarizeContractInvoiceReceiptsOptions = {}
): Promise<Map<string, LegacyContractInvoiceRow[]>> {
  const contractIds = Array.from(new Set(rawContractIds.filter(Boolean)));
  const result = new Map<string, LegacyContractInvoiceRow[]>(
    contractIds.map((id) => [id, []])
  );
  if (!contractIds.length || typeof client.invoiceRecord?.findMany !== "function") {
    return result;
  }

  const sourceIdsByContractId = new Map<string, Set<string>>();
  if (options.sourceBusinessIdsByContractId) {
    for (const contractId of contractIds) {
      const provided = options.sourceBusinessIdsByContractId.get(contractId) ?? [];
      sourceIdsByContractId.set(contractId, new Set([contractId, ...provided.filter(Boolean)]));
    }
  } else {
    for (const contractId of contractIds) {
      sourceIdsByContractId.set(contractId, new Set([contractId]));
    }

    const settlements =
      typeof client.settlement?.findMany === "function"
        ? await client.settlement.findMany({
            where: { contractId: { in: contractIds } },
            select: { id: true, contractId: true }
          })
        : [];
    const settlementToContract = new Map<string, string>();
    for (const s of settlements) {
      settlementToContract.set(s.id, s.contractId);
      sourceIdsByContractId.get(s.contractId)?.add(s.id);
    }

    const settlementIds = settlements.map((s) => s.id);
    const paymentRequests =
      typeof client.paymentRequest?.findMany === "function"
        ? await client.paymentRequest.findMany({
            where: {
              OR: [
                { contractId: { in: contractIds } },
                ...(settlementIds.length ? [{ settlementId: { in: settlementIds } }] : [])
              ]
            },
            select: { id: true, contractId: true, settlementId: true }
          })
        : [];
    const requestToContract = new Map<string, string>();
    for (const pr of paymentRequests) {
      const cid =
        pr.contractId ?? (pr.settlementId ? settlementToContract.get(pr.settlementId) : undefined);
      if (cid && sourceIdsByContractId.has(cid)) {
        requestToContract.set(pr.id, cid);
        sourceIdsByContractId.get(cid)?.add(pr.id);
      }
    }

    const requestIds = Array.from(requestToContract.keys());
    const executions =
      requestIds.length && typeof client.paymentExecution?.findMany === "function"
        ? await client.paymentExecution.findMany({
            where: { paymentRequestId: { in: requestIds } },
            select: { id: true, paymentRequestId: true }
          })
        : [];
    for (const exec of executions) {
      const cid = requestToContract.get(exec.paymentRequestId);
      if (cid) {
        sourceIdsByContractId.get(cid)?.add(exec.id);
      }
    }
  }

  const sourceIdToContracts = new Map<string, string[]>();
  const allSourceIds = new Set<string>();
  for (const [contractId, sourceSet] of sourceIdsByContractId.entries()) {
    for (const srcId of sourceSet) {
      allSourceIds.add(srcId);
      const list = sourceIdToContracts.get(srcId) ?? [];
      list.push(contractId);
      sourceIdToContracts.set(srcId, list);
    }
  }

  if (!allSourceIds.size) {
    return result;
  }

  const cutoffDateOnly = options.cutoffEnd ? toShanghaiDateOnlyUtc(options.cutoffEnd) : undefined;
  const rows = await client.invoiceRecord.findMany({
    where: {
      status: "active",
      invalidatedAt: null,
      sourceBusinessId: { in: Array.from(allSourceIds) },
      ...(cutoffDateOnly ? { issueDate: { lte: cutoffDateOnly } } : {})
    },
    orderBy: [{ issueDate: "asc" }, { createdAt: "asc" }],
    select: {
      id: true,
      issueDate: true,
      invoiceNumber: true,
      externalIdentifier: true,
      invoiceCode: true,
      invoiceType: true,
      direction: true,
      sourceBusinessId: true,
      sourceBusinessType: true,
      taxRateSnapshot: true,
      totalAmountCents: true
    }
  });

  const seenPerContract = new Map<string, Set<string>>();
  for (const row of rows) {
    // 排除出项发票，保留 direction 为 inbound 或 null 的历史进项发票
    if (row.direction === "outbound") continue;
    const matchedContracts =
      sourceIdToContracts.get(row.sourceBusinessId) ??
      (contractIds.length === 1 && (row.sourceBusinessId === undefined || row.sourceBusinessId === null)
        ? [contractIds[0]!]
        : []);
    const isRedInvoice = row.sourceBusinessType === "global_clearing_invoice_red";
    const signedAmountCents = isRedInvoice
      ? -absBigInt(row.totalAmountCents)
      : row.totalAmountCents;

    for (const contractId of matchedContracts) {
      let seen = seenPerContract.get(contractId);
      if (!seen) {
        seen = new Set<string>();
        seenPerContract.set(contractId, seen);
      }
      if (seen.has(row.id)) continue;
      seen.add(row.id);

      result.get(contractId)?.push({
        id: row.id,
        contractId,
        issueDate: row.issueDate,
        invoiceNumber: row.invoiceNumber,
        externalIdentifier: row.externalIdentifier,
        invoiceCode: row.invoiceCode,
        invoiceType: row.invoiceType,
        direction: row.direction,
        sourceBusinessType: row.sourceBusinessType,
        taxRateSnapshot: row.taxRateSnapshot,
        totalAmountCents: row.totalAmountCents,
        signedAmountCents,
        isRedInvoice
      });
    }
  }

  return result;
}

/**
 * 统一只读聚合入口（供合同详情、财务报表 Tab1、工程款对账单及收票服务复用）：
 * `totalInvoicedCents = historicalInvoicedCents + activeReceiptsNetCents + legacyInvoiceRecordCents`。
 */
export async function summarizeContractInvoiceReceiptsByContractIds(
  client: ReadClient,
  rawContractIds: readonly string[],
  options: SummarizeContractInvoiceReceiptsOptions = {}
): Promise<Map<string, ContractInvoiceReceiptSummary>> {
  const contractIds = Array.from(new Set(rawContractIds.filter(Boolean)));
  const summaries = new Map<string, ContractInvoiceReceiptSummary>(
    contractIds.map((id) => [id, createEmptyContractInvoiceReceiptSummary(id)])
  );
  if (!contractIds.length) {
    return summaries;
  }

  const cutoffDateOnly = options.cutoffEnd ? toShanghaiDateOnlyUtc(options.cutoffEnd) : undefined;

  const [takeovers, receipts, legacyMap] = await Promise.all([
    typeof client.contractTakeover?.findMany === "function"
      ? client.contractTakeover.findMany({
          where: {
            contractId: { in: contractIds },
            takeoverStatus: "confirmed"
          },
          orderBy: [{ confirmedAt: "desc" }, { updatedAt: "desc" }],
          select: {
            id: true,
            contractId: true,
            historicalInvoicedCents: true,
            historicalBalanceConfirmedAt: true
          }
        })
      : Promise.resolve([]),
    typeof client.contractInvoiceReceipt?.findMany === "function"
      ? client.contractInvoiceReceipt.findMany({
          where: {
            contractId: { in: contractIds },
            status: "active",
            ...(cutoffDateOnly ? { invoiceDate: { lte: cutoffDateOnly } } : {})
          },
          select: {
            contractId: true,
            entryKind: true,
            amountCents: true
          }
        })
      : Promise.resolve([]),
    loadLegacyContractInvoicesByContractIds(client, contractIds, options)
  ]);

  for (const takeover of takeovers) {
    const summary = summaries.get(takeover.contractId);
    if (!summary) continue;
    if (
      options.cutoffEnd &&
      takeover.historicalBalanceConfirmedAt &&
      takeover.historicalBalanceConfirmedAt > options.cutoffEnd
    ) {
      continue;
    }
    if (!summary.confirmedTakeoverId) {
      summary.confirmedTakeoverId = takeover.id;
    }
    const opening = BigInt(takeover.historicalInvoicedCents ?? 0n);
    summary.historicalInvoicedCents += opening;
  }

  for (const receipt of receipts) {
    const summary = summaries.get(receipt.contractId);
    if (!summary) continue;
    const amount = BigInt(receipt.amountCents);
    summary.activeReceiptsNetCents += amount;
    if (amount >= 0n) {
      summary.activeReceiptsPositiveCents += amount;
    } else {
      summary.activeRedOffsetCents += amount;
    }
    summary.activeReceiptCount += 1;
  }

  for (const [contractId, legacyRows] of legacyMap.entries()) {
    const summary = summaries.get(contractId);
    if (!summary) continue;
    for (const row of legacyRows) {
      summary.legacyInvoiceRecordCents += row.signedAmountCents;
    }
  }

  for (const summary of summaries.values()) {
    summary.totalInvoicedCents =
      summary.historicalInvoicedCents +
      summary.activeReceiptsNetCents +
      summary.legacyInvoiceRecordCents;
  }

  return summaries;
}

/**
 * 供多公司分账报表（Tab 3）按我方公司主体汇总轻量收票净额与已确认历史接管期初已收票额。
 * 表外施工企业签约合同（`companyEntityId == null` 或 `signingSubjectType !== "our_company"`）、
 * 对上合同（含 `#682 Option A` 与 `v2` 变更历史对上）及已并入变更补充协议载体均不归入我方公司进项。
 */
export async function summarizeCompanyEntityInvoiceReceipts(
  client: ReadClient,
  options: { projectIds?: readonly string[]; cutoffEnd?: Date } = {}
): Promise<Map<string, CompanyEntityInvoiceReceiptSummary>> {
  const result = new Map<string, CompanyEntityInvoiceReceiptSummary>();
  const ensure = (companyEntityId: string): CompanyEntityInvoiceReceiptSummary => {
    let entry = result.get(companyEntityId);
    if (!entry) {
      entry = {
        companyEntityId,
        activeReceiptsNetCents: 0n,
        historicalInvoicedCents: 0n,
        totalCents: 0n
      };
      result.set(companyEntityId, entry);
    }
    return entry;
  };

  const projectFilter =
    options.projectIds && options.projectIds.length > 0
      ? { projectId: { in: Array.from(new Set(options.projectIds)) } }
      : {};
  const cutoffDateOnly = options.cutoffEnd ? toShanghaiDateOnlyUtc(options.cutoffEnd) : undefined;

  const [receipts, takeovers] = await Promise.all([
    typeof client.contractInvoiceReceipt?.findMany === "function"
      ? client.contractInvoiceReceipt.findMany({
          where: {
            status: "active",
            companyEntityId: { not: null },
            ...projectFilter,
            ...(cutoffDateOnly ? { invoiceDate: { lte: cutoffDateOnly } } : {})
          },
          select: {
            companyEntityId: true,
            amountCents: true
          }
        })
      : Promise.resolve([]),
    typeof client.contractTakeover?.findMany === "function"
      ? client.contractTakeover.findMany({
          where: {
            takeoverStatus: "confirmed",
            historicalInvoicedCents: { gt: 0n },
            ...projectFilter
          },
          select: {
            contractId: true,
            contractVersionId: true,
            historicalInvoicedCents: true
          }
        })
      : Promise.resolve([])
  ]);

  for (const row of receipts) {
    if (!row.companyEntityId) continue;
    const bucket = ensure(row.companyEntityId);
    bucket.activeReceiptsNetCents += BigInt(row.amountCents);
  }

  if (takeovers.length) {
    const contractIds = Array.from(new Set(takeovers.map((t) => t.contractId)));
    const versionIds = Array.from(new Set(takeovers.map((t) => t.contractVersionId)));
    const hasContractFinder = typeof client.contract?.findMany === "function";
    const [versions, contracts, takeoverRootDraftDataByContractId] = await Promise.all([
      typeof client.contractVersion?.findMany === "function"
        ? client.contractVersion.findMany({
            where: {
              OR: [
                { id: { in: versionIds } },
                { contractId: { in: contractIds }, status: "effective" }
              ]
            },
            orderBy: [{ versionNo: "desc" }],
            select: {
              id: true,
              contractId: true,
              status: true,
              signingSubjectType: true,
              draftData: true,
              changeType: true,
              templateSnapshot: true,
              companyEntityIdSnapshot: true
            }
          })
        : Promise.resolve([]),
      hasContractFinder
        ? client.contract!.findMany!({
            where: { id: { in: contractIds }, voidedAt: null },
            select: { id: true, companyEntityId: true, contractTypeKey: true }
          })
        : Promise.resolve([]),
      loadTakeoverRootDraftDataByContractIds(client, contractIds)
    ]);

    if (!hasContractFinder || contracts.length > 0) {
      const activeContractById = new Map(contracts.map((c) => [c.id, c]));
      const effectiveVersionByContract = new Map<string, (typeof versions)[number]>();
      const versionById = new Map<string, (typeof versions)[number]>();
      for (const v of versions) {
        versionById.set(v.id, v);
        if (v.status === "effective" && !effectiveVersionByContract.has(v.contractId)) {
          effectiveVersionByContract.set(v.contractId, v);
        }
      }

      for (const takeover of takeovers) {
        const contract = activeContractById.get(takeover.contractId);
        if (hasContractFinder && !contract) continue;
        const version =
          effectiveVersionByContract.get(takeover.contractId) ??
          versionById.get(takeover.contractVersionId);
        const directTakeoverDraftData = versionById.get(takeover.contractVersionId)?.draftData;
        const loadedRootDraftData = takeoverRootDraftDataByContractId.get(takeover.contractId);
        const takeoverRootDraftData = isUpwardDraftData(loadedRootDraftData)
          ? loadedRootDraftData
          : isUpwardDraftData(directTakeoverDraftData)
            ? directTakeoverDraftData
            : (loadedRootDraftData ?? directTakeoverDraftData);
        if (
          version
            ? !isEffectiveInsideDownstreamContract({
                contract,
                version,
                takeoverRootDraftData
              })
            : isUpwardContractVersion(null, takeoverRootDraftData)
        ) {
          continue;
        }
        const companyEntityId =
          version?.companyEntityIdSnapshot || contract?.companyEntityId || null;
        if (!companyEntityId) continue;
        const bucket = ensure(companyEntityId);
        bucket.historicalInvoicedCents += BigInt(takeover.historicalInvoicedCents);
      }
    }
  }

  for (const bucket of result.values()) {
    bucket.totalCents = bucket.activeReceiptsNetCents + bucket.historicalInvoicedCents;
  }

  return result;
}
