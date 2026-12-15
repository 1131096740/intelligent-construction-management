import {
  chinaDateOnly,
  evaluateOutboundLoanOverdue,
  evaluateOutboundLoanOverdueFromOrigins,
  parseOutboundLoanCounterpartyKey,
  previewOutboundLoanReductionImpact,
  projectOutboundLoanRollingLedger,
  type OutboundLoanBorrowerKind,
  type OutboundLoanFundingChannel,
  type OutboundLoanOriginAllocation,
  type OutboundLoanOriginInput,
  type OutboundLoanOriginKind,
  type OutboundLoanOverdueStatus,
  type OutboundLoanReductionImpactPreview,
  type OutboundLoanReductionInput,
  type OutboundLoanReductionKind,
  type OutboundLoanRollingLedger,
  type OutboundLoanWriteOffInput
} from "@jiangkong/shared-domain";
import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  acquireContributorLock,
  acquireContributorLocksInOrder,
  loadContributorAutocompleteSuggestions
} from "../fund-account/contributor-rolling-ledger";
import {
  buildCanonicalBorrowerKey,
  type NormalizedBorrowerSelectionInput
} from "./outbound-loan-policy";

type Tx = Prisma.TransactionClient;

export { acquireContributorLock, acquireContributorLocksInOrder };

export interface ResolvedBorrowerIdentity {
  counterpartyKey: string;
  borrowerKind: OutboundLoanBorrowerKind;
  borrowerNameSnapshot: string;
  borrowerBusinessPartyId: string | null;
  borrowerUserId: string | null;
}

export interface BorrowerAutocompleteSuggestion {
  borrowerKind: OutboundLoanBorrowerKind;
  counterpartyKey: string;
  borrowerName: string;
  borrowerBusinessPartyId: string | null;
  borrowerUserId: string | null;
}

export interface BorrowerMetaSnapshot {
  borrowerKind: OutboundLoanBorrowerKind;
  borrowerName: string;
  borrowerBusinessPartyId: string | null;
  borrowerUserId: string | null;
}

export interface LoadedOutboundLoanRollingData {
  ledgersByCounterpartyKey: Map<string, OutboundLoanRollingLedger>;
  metaByCounterpartyKey: Map<string, BorrowerMetaSnapshot>;
  originsByLoanId: Map<string, OutboundLoanOriginAllocation[]>;
  overdueByLoanId: Map<string, OutboundLoanOverdueStatus & { remainingPrincipalYuan: string }>;
  rawByCounterpartyKey: Map<
    string,
    {
      origins: OutboundLoanOriginInput[];
      writeOffs: OutboundLoanWriteOffInput[];
      reductions: OutboundLoanReductionInput[];
    }
  >;
}

/**
 * Lock one or more `RegisteredFundAccount` rows strictly in ascending `id` order
 * to guarantee deadlock-free lock acquisition across concurrent transactions.
 */
export async function lockFundAccountsInOrder(
  tx: Tx,
  accountIds: readonly string[]
): Promise<void> {
  const uniqueSorted = [...new Set(accountIds.map((id) => id.trim()).filter(Boolean))].sort();
  if (!uniqueSorted.length || typeof tx.$queryRaw !== "function") return;
  await tx.$queryRaw(
    Prisma.sql`SELECT id FROM public."RegisteredFundAccount" WHERE id = ANY(${uniqueSorted}::text[]) ORDER BY id ASC FOR UPDATE`
  );
}

/**
 * Resolves and validates borrower identity against master data (`BusinessParty` / `User`)
 * and constructs the canonical `counterpartyKey` in the exact same namespace as
 * `RegisteredFundAdvanceReceipt.contributorKey`.
 */
export async function resolveBorrowerIdentity(
  tx: Tx,
  input: NormalizedBorrowerSelectionInput
): Promise<ResolvedBorrowerIdentity> {
  if (input.borrowerKind === "construction_enterprise") {
    const party = await tx.businessParty.findUnique({
      where: { id: input.borrowerBusinessPartyId! },
      select: { id: true, name: true, type: true, status: true }
    });
    if (!party || party.status !== "active") {
      throw new BadRequestException("所选施工企业/外部往来单位不存在或已停用");
    }
    const borrowerNameSnapshot = party.name.trim();
    const counterpartyKey = buildCanonicalBorrowerKey({
      borrowerKind: "construction_enterprise",
      borrowerBusinessPartyId: party.id,
      borrowerNameSnapshot
    });
    return {
      counterpartyKey,
      borrowerKind: "construction_enterprise",
      borrowerNameSnapshot,
      borrowerBusinessPartyId: party.id,
      borrowerUserId: null
    };
  }

  if (input.borrowerKind === "person") {
    let borrowerUserId: string | null = null;
    let borrowerNameSnapshot = input.borrowerName ?? "";

    if (input.borrowerUserId) {
      const user = await tx.user.findUnique({
        where: { id: input.borrowerUserId },
        select: { id: true, name: true, isActive: true }
      });
      if (!user || !user.isActive) {
        throw new BadRequestException("所选在职员工不存在或已停用");
      }
      borrowerUserId = user.id;
      borrowerNameSnapshot = user.name.trim();
    }

    if (!borrowerNameSnapshot) {
      throw new BadRequestException("请填写个人借款人姓名");
    }

    const counterpartyKey = buildCanonicalBorrowerKey({
      borrowerKind: "person",
      borrowerBusinessPartyId: null,
      borrowerNameSnapshot
    });
    return {
      counterpartyKey,
      borrowerKind: "person",
      borrowerNameSnapshot,
      borrowerBusinessPartyId: null,
      borrowerUserId
    };
  }

  // borrowerKind === "other"
  let borrowerBusinessPartyId: string | null = null;
  let borrowerNameSnapshot = input.borrowerName ?? "";

  if (input.borrowerBusinessPartyId) {
    const party = await tx.businessParty.findUnique({
      where: { id: input.borrowerBusinessPartyId },
      select: { id: true, name: true, status: true }
    });
    if (!party || party.status !== "active") {
      throw new BadRequestException("所选外部往来单位不存在或已停用");
    }
    borrowerBusinessPartyId = party.id;
    if (!borrowerNameSnapshot) {
      borrowerNameSnapshot = party.name.trim();
    }
  }

  if (!borrowerNameSnapshot) {
    throw new BadRequestException("请填写外部合作单位名称");
  }

  // Guard against mis-recording an internal active CompanyEntity as an external borrower
  if (typeof tx.companyEntity?.findFirst === "function") {
    const internalCompany = await tx.companyEntity.findFirst({
      where: {
        isActive: true,
        name: { equals: borrowerNameSnapshot, mode: "insensitive" }
      },
      select: { id: true, name: true }
    });
    if (internalCompany) {
      throw new BadRequestException(
        `「${internalCompany.name}」为我方旗下启用中公司，我方公司间借款请走「公司互转台账」，不可录入对外出借`
      );
    }
  }

  const counterpartyKey = buildCanonicalBorrowerKey({
    borrowerKind: "other",
    borrowerBusinessPartyId,
    borrowerNameSnapshot
  });
  return {
    counterpartyKey,
    borrowerKind: "other",
    borrowerNameSnapshot,
    borrowerBusinessPartyId,
    borrowerUserId: null
  };
}

export async function loadBorrowerAutocompleteSuggestions(
  tx: Tx
): Promise<BorrowerAutocompleteSuggestion[]> {
  const [loanRows, repaymentRows, contributorSuggestions] = await Promise.all([
    typeof tx.outboundLoan?.findMany === "function"
      ? tx.outboundLoan.findMany({
          where: {
            status: { notIn: ["cancelled", "reversed"] }
          },
          select: {
            counterpartyKey: true,
            borrowerKind: true,
            borrowerNameSnapshot: true,
            borrowerBusinessPartyId: true,
            borrowerUserId: true
          },
          orderBy: { updatedAt: "desc" }
        })
      : Promise.resolve([]),
    typeof tx.outboundLoanRepayment?.findMany === "function"
      ? tx.outboundLoanRepayment.findMany({
          where: {
            status: { in: ["pending_review", "returned", "confirmed"] },
            reversedAt: null
          },
          select: {
            counterpartyKey: true,
            borrowerKind: true,
            borrowerNameSnapshot: true,
            borrowerBusinessPartyId: true,
            borrowerUserId: true
          },
          orderBy: { updatedAt: "desc" }
        })
      : Promise.resolve([]),
    loadContributorAutocompleteSuggestions(tx)
  ]);

  const byKey = new Map<string, BorrowerAutocompleteSuggestion>();
  for (const row of [...loanRows, ...repaymentRows]) {
    if (byKey.has(row.counterpartyKey)) continue;
    byKey.set(row.counterpartyKey, {
      borrowerKind: row.borrowerKind as OutboundLoanBorrowerKind,
      counterpartyKey: row.counterpartyKey,
      borrowerName: row.borrowerNameSnapshot,
      borrowerBusinessPartyId: row.borrowerBusinessPartyId,
      borrowerUserId: row.borrowerUserId
    });
  }

  for (const item of contributorSuggestions) {
    if (byKey.has(item.contributorKey)) continue;
    byKey.set(item.contributorKey, {
      borrowerKind: item.contributorKind,
      counterpartyKey: item.contributorKey,
      borrowerName: item.contributorName,
      borrowerBusinessPartyId: null,
      borrowerUserId: null
    });
  }

  return [...byKey.values()].sort((a, b) =>
    a.borrowerKind !== b.borrowerKind
      ? a.borrowerKind.localeCompare(b.borrowerKind)
      : a.borrowerName.localeCompare(b.borrowerName, "zh")
  );
}

export async function loadAllOutboundLoanRollingData(
  tx: Tx,
  options?: {
    filterCounterpartyKey?: string | null;
    excludeRepaymentId?: string | null;
    excludeBilateralOffsetId?: string | null;
    excludeWriteOffId?: string | null;
    asOf?: Date | string;
  }
): Promise<LoadedOutboundLoanRollingData> {
  const filterKey = options?.filterCounterpartyKey?.trim() || null;
  const excludeRepaymentId = options?.excludeRepaymentId?.trim() || null;
  const excludeBilateralOffsetId = options?.excludeBilateralOffsetId?.trim() || null;
  const excludeWriteOffId = options?.excludeWriteOffId?.trim() || null;

  const [disbursements, backfillLoans, repayments, contractOffsets, bilateralOffsets, writeOffs] =
    await Promise.all([
      tx.outboundLoanDisbursement.findMany({
        where: {
          status: "confirmed",
          reversedAt: null,
          outboundLoan: {
            entryMode: "approval",
            ...(filterKey ? { counterpartyKey: filterKey } : {})
          }
        },
        include: {
          outboundLoan: {
            select: {
              id: true,
              code: true,
              counterpartyKey: true,
              borrowerKind: true,
              borrowerNameSnapshot: true,
              borrowerBusinessPartyId: true,
              borrowerUserId: true,
              projectId: true,
              projectNameSnapshot: true,
              expectedRepayOn: true
            }
          },
          companyEntity: { select: { id: true, name: true } }
        },
        orderBy: [{ paidOn: "asc" }, { createdAt: "asc" }, { id: "asc" }]
      }),
      tx.outboundLoan.findMany({
        where: {
          entryMode: "backfill",
          status: "confirmed",
          reversedAt: null,
          ...(filterKey ? { counterpartyKey: filterKey } : {})
        },
        include: {
          companyEntity: { select: { id: true, name: true } }
        },
        orderBy: [{ disbursedOn: "asc" }, { createdAt: "asc" }, { id: "asc" }]
      }),
      tx.outboundLoanRepayment.findMany({
        where: {
          status: { in: ["confirmed", "pending_review"] },
          reversedAt: null,
          ...(filterKey ? { counterpartyKey: filterKey } : {}),
          ...(excludeRepaymentId ? { id: { not: excludeRepaymentId } } : {})
        },
        orderBy: [{ receivedOn: "asc" }, { createdAt: "asc" }, { id: "asc" }]
      }),
      typeof tx.paymentExecutionOutboundLoanOffset?.findMany === "function"
        ? tx.paymentExecutionOutboundLoanOffset.findMany({
            where: {
              status: "confirmed",
              reversedAt: null,
              ...(filterKey ? { counterpartyKey: filterKey } : {})
            },
            orderBy: [{ confirmedAt: "asc" }, { createdAt: "asc" }, { id: "asc" }]
          })
        : Promise.resolve([]),
      typeof tx.loanBilateralOffsetRecord?.findMany === "function"
        ? tx.loanBilateralOffsetRecord.findMany({
            where: {
              status: { in: ["confirmed", "pending_review"] },
              reversedAt: null,
              ...(filterKey ? { counterpartyKey: filterKey } : {}),
              ...(excludeBilateralOffsetId ? { id: { not: excludeBilateralOffsetId } } : {})
            },
            orderBy: [{ offsetOn: "asc" }, { createdAt: "asc" }, { id: "asc" }]
          })
        : Promise.resolve([]),
      typeof tx.outboundLoanWriteOff?.findMany === "function"
        ? tx.outboundLoanWriteOff.findMany({
            where: {
              status: { in: ["approval_pending", "approved"] },
              ...(filterKey ? { counterpartyKey: filterKey } : {}),
              ...(excludeWriteOffId ? { id: { not: excludeWriteOffId } } : {})
            },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }]
          })
        : Promise.resolve([])
    ]);

  const rawByCounterpartyKey = new Map<
    string,
    {
      origins: OutboundLoanOriginInput[];
      writeOffs: OutboundLoanWriteOffInput[];
      reductions: OutboundLoanReductionInput[];
    }
  >();
  const metaByCounterpartyKey = new Map<string, BorrowerMetaSnapshot>();
  const expectedRepayByLoanId = new Map<string, string | null>();

  const ensureBucket = (key: string) => {
    let bucket = rawByCounterpartyKey.get(key);
    if (!bucket) {
      bucket = { origins: [], writeOffs: [], reductions: [] };
      rawByCounterpartyKey.set(key, bucket);
    }
    return bucket;
  };

  const recordMeta = (
    key: string,
    meta: {
      borrowerKind: string;
      borrowerNameSnapshot: string;
      borrowerBusinessPartyId: string | null;
      borrowerUserId: string | null;
    }
  ) => {
    if (!metaByCounterpartyKey.has(key)) {
      metaByCounterpartyKey.set(key, {
        borrowerKind: meta.borrowerKind as OutboundLoanBorrowerKind,
        borrowerName: meta.borrowerNameSnapshot,
        borrowerBusinessPartyId: meta.borrowerBusinessPartyId,
        borrowerUserId: meta.borrowerUserId
      });
    }
  };

  for (const disb of disbursements) {
    const loan = disb.outboundLoan;
    const key = loan.counterpartyKey;
    recordMeta(key, loan);
    expectedRepayByLoanId.set(loan.id, loan.expectedRepayOn);
    ensureBucket(key).origins.push({
      originKind: "approved_disbursement",
      originId: disb.id,
      loanId: loan.id,
      code: disb.code,
      projectId: loan.projectId,
      projectName: loan.projectNameSnapshot,
      occurredOn: disb.paidOn,
      createdAt: disb.createdAt,
      principalYuan: disb.amountYuan.toFixed(4),
      fundingChannel: disb.fundingChannel as OutboundLoanFundingChannel,
      sourceCompanyEntityId: disb.companyEntityId,
      sourceCompanyEntityName: disb.companyEntity?.name ?? null,
      sourceAccountId: disb.accountId,
      sourceAccountName: disb.accountNameSnapshot,
      expectedRepayOn: loan.expectedRepayOn,
      borrowerName: loan.borrowerNameSnapshot
    });
  }

  for (const backfill of backfillLoans) {
    const key = backfill.counterpartyKey;
    recordMeta(key, backfill);
    expectedRepayByLoanId.set(backfill.id, backfill.expectedRepayOn);
    ensureBucket(key).origins.push({
      originKind: "backfill_loan",
      originId: backfill.id,
      loanId: backfill.id,
      code: backfill.code,
      projectId: backfill.projectId,
      projectName: backfill.projectNameSnapshot,
      occurredOn: backfill.disbursedOn!,
      createdAt: backfill.createdAt,
      principalYuan: backfill.amountYuan.toFixed(4),
      fundingChannel: backfill.fundingChannel as OutboundLoanFundingChannel,
      sourceCompanyEntityId: backfill.companyEntityId,
      sourceCompanyEntityName: backfill.companyEntity?.name ?? null,
      sourceAccountId: backfill.accountId,
      sourceAccountName: backfill.accountNameSnapshot,
      expectedRepayOn: backfill.expectedRepayOn,
      borrowerName: backfill.borrowerNameSnapshot
    });
  }

  for (const rep of repayments) {
    const key = rep.counterpartyKey;
    recordMeta(key, rep);
    ensureBucket(key).reductions.push({
      kind: "repayment",
      id: rep.id,
      amountYuan: rep.amountYuan.toFixed(4),
      status: rep.status,
      reversedAt: rep.reversedAt,
      occurredOn: rep.receivedOn,
      createdAt: rep.createdAt
    });
  }

  for (const offset of contractOffsets) {
    const key = offset.counterpartyKey;
    recordMeta(key, offset);
    ensureBucket(key).reductions.push({
      kind: "contract_offset",
      id: offset.id,
      amountYuan: offset.offsetAmountYuan.toFixed(4),
      status: offset.status,
      reversedAt: offset.reversedAt,
      occurredOn: chinaDateOnly(offset.confirmedAt),
      createdAt: offset.createdAt
    });
  }

  for (const bilateral of bilateralOffsets) {
    const key = bilateral.counterpartyKey;
    recordMeta(key, {
      borrowerKind: bilateral.counterpartyKind,
      borrowerNameSnapshot: bilateral.counterpartyNameSnapshot,
      borrowerBusinessPartyId:
        bilateral.counterpartyKind === "construction_enterprise" ? bilateral.counterpartyId : null,
      borrowerUserId: null
    });
    ensureBucket(key).reductions.push({
      kind: "bilateral_offset",
      id: bilateral.id,
      amountYuan: bilateral.amountYuan.toFixed(4),
      status: bilateral.status,
      reversedAt: bilateral.reversedAt,
      occurredOn: bilateral.offsetOn,
      createdAt: bilateral.createdAt
    });
  }

  for (const wo of writeOffs) {
    const key = wo.counterpartyKey;
    const originId =
      wo.originKind === "approved_disbursement"
        ? wo.outboundLoanDisbursementId
        : wo.outboundLoanId;
    if (!originId) continue;
    ensureBucket(key).writeOffs.push({
      id: wo.id,
      originKind: wo.originKind as OutboundLoanOriginKind,
      originId,
      amountYuan: wo.amountYuan.toFixed(4),
      status: wo.status,
      reversedAt: null
    });
  }

  if (filterKey && !rawByCounterpartyKey.has(filterKey)) {
    rawByCounterpartyKey.set(filterKey, { origins: [], writeOffs: [], reductions: [] });
  }

  const ledgersByCounterpartyKey = new Map<string, OutboundLoanRollingLedger>();
  const originsByLoanId = new Map<string, OutboundLoanOriginAllocation[]>();

  for (const [key, bucket] of rawByCounterpartyKey.entries()) {
    const ledger = projectOutboundLoanRollingLedger({
      counterpartyKey: key,
      origins: bucket.origins,
      writeOffs: bucket.writeOffs,
      reductions: bucket.reductions
    });
    ledgersByCounterpartyKey.set(key, ledger);

    for (const origin of ledger.origins) {
      if (!origin.loanId) continue;
      const list = originsByLoanId.get(origin.loanId);
      if (list) list.push(origin);
      else originsByLoanId.set(origin.loanId, [origin]);
    }
  }

  const overdueByLoanId = new Map<
    string,
    OutboundLoanOverdueStatus & { remainingPrincipalYuan: string }
  >();
  for (const [loanId, origins] of originsByLoanId.entries()) {
    const expectedRepayOn = expectedRepayByLoanId.get(loanId) ?? origins[0]?.expectedRepayOn ?? null;
    overdueByLoanId.set(
      loanId,
      evaluateOutboundLoanOverdueFromOrigins({
        expectedRepayOn,
        origins,
        asOf: options?.asOf
      })
    );
  }

  return {
    ledgersByCounterpartyKey,
    metaByCounterpartyKey,
    originsByLoanId,
    overdueByLoanId,
    rawByCounterpartyKey
  };
}

export async function loadSingleOutboundLoanRollingSnapshot(
  tx: Tx,
  counterpartyKey: string,
  options?: {
    excludeRepaymentId?: string | null;
    excludeBilateralOffsetId?: string | null;
    excludeWriteOffId?: string | null;
    proposedRepaymentAmountYuan?: string | null;
    proposedReductionKind?: OutboundLoanReductionKind;
    asOf?: Date | string;
  }
): Promise<{
  ledger: OutboundLoanRollingLedger;
  meta: BorrowerMetaSnapshot | null;
  preview: OutboundLoanReductionImpactPreview | null;
  overdueSummary: {
    overdueOriginCount: number;
    maxOverdueDays: number;
    overdueAmountYuan: string;
  };
}> {
  parseOutboundLoanCounterpartyKey(counterpartyKey);

  const loaded = await loadAllOutboundLoanRollingData(tx, {
    filterCounterpartyKey: counterpartyKey,
    excludeRepaymentId: options?.excludeRepaymentId,
    excludeBilateralOffsetId: options?.excludeBilateralOffsetId,
    excludeWriteOffId: options?.excludeWriteOffId,
    asOf: options?.asOf
  });

  const ledger = loaded.ledgersByCounterpartyKey.get(counterpartyKey)!;
  const raw = loaded.rawByCounterpartyKey.get(counterpartyKey)!;
  const meta = loaded.metaByCounterpartyKey.get(counterpartyKey) ?? null;

  let preview: OutboundLoanReductionImpactPreview | null = null;
  if (options?.proposedRepaymentAmountYuan) {
    preview = previewOutboundLoanReductionImpact({
      counterpartyKey,
      origins: raw.origins,
      writeOffs: raw.writeOffs,
      reductions: raw.reductions,
      proposedAmountYuan: options.proposedRepaymentAmountYuan,
      proposedKind: options.proposedReductionKind ?? "repayment"
    });
  }

  let overdueOriginCount = 0;
  let maxOverdueDays = 0;
  let overdueTotal = new Prisma.Decimal(0);
  for (const origin of ledger.origins) {
    const status = evaluateOutboundLoanOverdue({
      expectedRepayOn: origin.expectedRepayOn,
      remainingPrincipalYuan: origin.remainingPrincipalYuan,
      asOf: options?.asOf
    });
    if (status.isOverdue) {
      overdueOriginCount += 1;
      if (status.overdueDays > maxOverdueDays) {
        maxOverdueDays = status.overdueDays;
      }
      overdueTotal = overdueTotal.plus(origin.remainingPrincipalYuan);
    }
  }

  return {
    ledger,
    meta,
    preview,
    overdueSummary: {
      overdueOriginCount,
      maxOverdueDays,
      overdueAmountYuan: overdueTotal.toFixed(4)
    }
  };
}
