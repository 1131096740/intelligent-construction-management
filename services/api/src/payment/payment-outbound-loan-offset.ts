import {
  businessAmountToLegacyCents,
  chinaDateOnly,
  evaluateOutboundLoanOverdue,
  normalizeBusinessAmount,
  normalizeContributorName,
  parseOutboundLoanCounterpartyKey,
  planContractPaymentOutboundLoanOffsetSlices,
  projectOutboundLoanRollingLedger,
  type OutboundLoanBorrowerKind,
  type OutboundLoanContractOffsetPlan,
  type OutboundLoanFundingChannel,
  type OutboundLoanOriginInput,
  type OutboundLoanReductionInput,
  type OutboundLoanRollingLedger,
  type OutboundLoanWriteOffInput,
  type RoleKey
} from "@jiangkong/shared-domain";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { CompanyRoleResolverService } from "../auth/company-role-resolver.service";
import type { PrismaService } from "../database/prisma.service";
import { assertCanBindPrivateFileInTransaction } from "../file/file-business-binding";
import { acquireContributorLock } from "../fund-account/contributor-rolling-ledger";
import { moneyCentsToApi, parseMoneyCentsInput } from "../money/decimal-money";
import { OUTBOUND_LOAN_LEDGER_READ_ROLES } from "../outbound-loan/outbound-loan-policy";
import {
  assertContractNotUpward,
  loadTakeoverRootDraftDataForContract
} from "../contract/contract-subject-guard";
import type { PaymentExecutionOutboundLoanOffsetDto } from "./dto/payment-outbound-loan-offset.dto";

type Tx = Prisma.TransactionClient;

const SCALE = 10_000n;
const CENT_UNITS = 100n;

export const CROSS_PARTY_OFFSET_DIRECTOR_ONLY_MESSAGE =
  "跨名抵扣对外出借须由财务主管本人输入登录密码二次确认办理，出纳不可直接提交跨名抵扣";

export interface NormalizedOutboundLoanOffsetInput {
  counterpartyKey: string;
  offsetAmountCents: bigint;
  offsetAmountYuan: string;
  cashPaidCents: bigint;
  offsetNote: string;
  crossPartyBasis: string | null;
  crossPartyEvidenceFileId: string | null;
  confirmationPassword: string | null;
}

export interface ContractCounterpartyIdentity {
  displayName: string;
  normalizedDisplayName: string;
  primaryBusinessPartyId: string | null;
  businessPartyIds: ReadonlySet<string>;
  normalizedNames: ReadonlySet<string>;
}

export interface BorrowerMetaSnapshot {
  borrowerKind: OutboundLoanBorrowerKind;
  borrowerName: string;
  borrowerBusinessPartyId: string | null;
  borrowerUserId: string | null;
}

export interface LoadedFullOutboundLoanRollingData {
  ledgersByCounterpartyKey: Map<string, OutboundLoanRollingLedger>;
  metaByCounterpartyKey: Map<string, BorrowerMetaSnapshot>;
  rawByCounterpartyKey: Map<
    string,
    {
      origins: OutboundLoanOriginInput[];
      writeOffs: OutboundLoanWriteOffInput[];
      reductions: OutboundLoanReductionInput[];
    }
  >;
}

export interface PreparedOutboundLoanOffset {
  normalized: NormalizedOutboundLoanOffsetInput;
  borrowerMeta: BorrowerMetaSnapshot;
  isCrossParty: boolean;
  matchBasis: "business_party_id" | "normalized_name" | null;
  plan: OutboundLoanContractOffsetPlan;
  sliceCentsList: bigint[];
  creditorSnapshotsByCompanyId: Map<
    string,
    { companyEntityId: string; name: string; creditCode: string | null }
  >;
  payloadFingerprint: string;
}

export interface PersistedOutboundLoanOffsetReceipt {
  id: string;
  code: string;
  counterpartyKey: string;
  borrowerKind: string;
  borrowerNameSnapshot: string;
  borrowerBusinessPartyId: string | null;
  borrowerUserId: string | null;
  isCrossParty: boolean;
  cashPaidCents: string;
  offsetAmountCents: string;
  offsetAmountYuan: string;
  offsetNote: string;
  crossPartyBasis: string | null;
  crossPartyEvidenceFileId: string | null;
  status: string;
  sliceCount: number;
  slices: Array<{
    id: string;
    sliceOrder: number;
    originKind: string;
    outboundLoanId: string;
    outboundLoanDisbursementId: string | null;
    fundingChannel: string;
    sourceCompanyEntityId: string | null;
    sliceAmountYuan: string;
    sliceAmountCents: string;
    interEntityEntryId: string | null;
  }>;
  interEntityEntryIds: string[];
}

export interface ReversedOutboundLoanOffsetReceipt {
  offsetId: string;
  code: string;
  counterpartyKey: string;
  cashPaidCents: bigint;
  offsetAmountCents: bigint;
  reversedInterEntityEntryIds: string[];
}

export function centsToExactYuan4(cents: bigint): string {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const yuan = abs / 100n;
  const rem = (abs % 100n).toString().padStart(2, "0");
  return `${negative ? "-" : ""}${yuan}.${rem}00`;
}

export function yuanToFloorCents(yuanText: string): bigint {
  const normalized = normalizeBusinessAmount(yuanText);
  if (!normalized) return 0n;
  const [integer, fraction = ""] = normalized.split(".");
  const units = BigInt(integer) * SCALE + BigInt(fraction.padEnd(4, "0"));
  return units <= 0n ? 0n : units / CENT_UNITS;
}

export function outboundLoanOffsetFingerprint(params: {
  paymentRequestId: string;
  actorUserId: string;
  idempotencyKey: string;
  totalAmountCents: bigint;
  cashPaidCents: bigint;
  offsetAmountCents: bigint;
  counterpartyKey: string;
  offsetNote: string;
  crossPartyBasis: string | null;
  crossPartyEvidenceFileId: string | null;
  voidRemainingAfterPayment?: boolean;
  voidRemainingReason?: string;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        kind: "payment_execution_outbound_loan_offset",
        paymentRequestId: params.paymentRequestId,
        actorUserId: params.actorUserId,
        idempotencyKey: params.idempotencyKey,
        totalAmountCents: params.totalAmountCents.toString(),
        cashPaidCents: params.cashPaidCents.toString(),
        offsetAmountCents: params.offsetAmountCents.toString(),
        counterpartyKey: params.counterpartyKey,
        offsetNote: params.offsetNote,
        crossPartyBasis: params.crossPartyBasis,
        crossPartyEvidenceFileId: params.crossPartyEvidenceFileId,
        ...(params.voidRemainingAfterPayment === true
          ? {
              voidRemainingAfterPayment: true,
              voidRemainingReason: (params.voidRemainingReason ?? "").trim()
            }
          : {})
      }),
      "utf8"
    )
    .digest("hex");
}

export function normalizeOutboundLoanOffsetInput(
  raw: PaymentExecutionOutboundLoanOffsetDto | undefined,
  totalAmountCents: bigint
): NormalizedOutboundLoanOffsetInput | null {
  if (!raw) return null;

  const counterpartyKey = typeof raw.counterpartyKey === "string" ? raw.counterpartyKey.trim() : "";
  if (!counterpartyKey) {
    throw new BadRequestException("请选择要抵扣的对外出借借款人");
  }
  try {
    parseOutboundLoanCounterpartyKey(counterpartyKey);
  } catch (error) {
    throw new BadRequestException(
      error instanceof Error ? error.message : "对外出借借款人归集键格式不正确"
    );
  }

  let centsFromCentsInput: bigint | null = null;
  if (raw.offsetAmountCents !== undefined && raw.offsetAmountCents !== null && String(raw.offsetAmountCents).trim() !== "") {
    const parsed = parseMoneyCentsInput(
      String(raw.offsetAmountCents).trim(),
      "抵扣金额（分）",
      "合同实付抵扣金额必须按分填写为大于 0 的整数"
    );
    if (parsed <= 0n) {
      throw new BadRequestException("合同实付抵扣金额必须大于 0");
    }
    centsFromCentsInput = parsed;
  }

  let centsFromYuanInput: bigint | null = null;
  if (raw.offsetAmountYuan !== undefined && raw.offsetAmountYuan !== null && String(raw.offsetAmountYuan).trim() !== "") {
    const normalized = normalizeBusinessAmount(String(raw.offsetAmountYuan).trim());
    if (!normalized) {
      throw new BadRequestException("合同实付抵扣金额（元）格式不正确");
    }
    const legacyCents = businessAmountToLegacyCents(normalized);
    if (!legacyCents) {
      throw new BadRequestException("合同实付抵扣金额必须精确到分（最多两位小数）");
    }
    const parsed = BigInt(legacyCents);
    if (parsed <= 0n) {
      throw new BadRequestException("合同实付抵扣金额必须大于 0");
    }
    if (centsToExactYuan4(parsed) !== normalized) {
      throw new BadRequestException("合同实付抵扣金额必须精确到分（最多两位小数）");
    }
    centsFromYuanInput = parsed;
  }

  if (centsFromCentsInput === null && centsFromYuanInput === null) {
    throw new BadRequestException("请填写合同实付抵扣金额（元）");
  }
  if (
    centsFromCentsInput !== null &&
    centsFromYuanInput !== null &&
    centsFromCentsInput !== centsFromYuanInput
  ) {
    throw new BadRequestException("两次提交的合同实付抵扣金额不一致，请刷新页面核对后重试");
  }

  const offsetAmountCents = (centsFromCentsInput ?? centsFromYuanInput)!;
  if (offsetAmountCents > totalAmountCents) {
    throw new BadRequestException("抵扣对外出借金额不能超过本次合同实付冲抵总额");
  }
  const cashPaidCents = totalAmountCents - offsetAmountCents;

  const offsetNote = typeof raw.offsetNote === "string" ? raw.offsetNote.trim() : "";
  if (!offsetNote || [...offsetNote].length > 500) {
    throw new BadRequestException("请填写合同实付抵扣说明（1-500字）");
  }

  const crossPartyBasis =
    typeof raw.crossPartyBasis === "string" && raw.crossPartyBasis.trim()
      ? raw.crossPartyBasis.trim()
      : null;
  if (crossPartyBasis && [...crossPartyBasis].length > 1000) {
    throw new BadRequestException("跨名扣款依据不能超过 1000 个字");
  }

  const crossPartyEvidenceFileId =
    typeof raw.crossPartyEvidenceFileId === "string" && raw.crossPartyEvidenceFileId.trim()
      ? raw.crossPartyEvidenceFileId.trim()
      : null;

  const confirmationPassword =
    typeof raw.confirmationPassword === "string" && raw.confirmationPassword.trim()
      ? raw.confirmationPassword
      : null;

  return {
    counterpartyKey,
    offsetAmountCents,
    offsetAmountYuan: centsToExactYuan4(offsetAmountCents),
    cashPaidCents,
    offsetNote,
    crossPartyBasis,
    crossPartyEvidenceFileId,
    confirmationPassword
  };
}

export async function resolveContractCounterpartyIdentity(
  tx: Tx,
  contractId: string,
  contractVersionId: string
): Promise<ContractCounterpartyIdentity> {
  const [contract, partyBSnapshots] = await Promise.all([
    tx.contract.findUnique({
      where: { id: contractId },
      select: { id: true, counterparty: true }
    }),
    tx.contractPartySnapshot.findMany({
      where: { contractVersionId, roleKey: "party_b" },
      select: { businessPartyVersionId: true, snapshot: true, displayOrder: true },
      orderBy: { displayOrder: "asc" }
    })
  ]);

  const versionIds = [
    ...new Set(
      partyBSnapshots
        .map((row) => row.businessPartyVersionId)
        .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
    )
  ];

  const businessPartyVersions = versionIds.length
    ? await tx.businessPartyVersion.findMany({
        where: { id: { in: versionIds } },
        select: {
          id: true,
          businessPartyId: true,
          snapshot: true
        }
      })
    : [];

  const linkedPartyIds = [
    ...new Set(
      businessPartyVersions
        .map((v) => v.businessPartyId)
        .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
    )
  ];
  const businessParties =
    linkedPartyIds.length && typeof tx.businessParty?.findMany === "function"
      ? await tx.businessParty.findMany({
          where: { id: { in: linkedPartyIds } },
          select: { id: true, name: true }
        })
      : [];
  const partyNameById = new Map(businessParties.map((party) => [party.id, party.name]));

  const businessPartyIds = new Set<string>();
  const normalizedNames = new Set<string>();
  let primaryBusinessPartyId: string | null = null;
  let displayName = contract?.counterparty?.trim() ?? "";

  const addName = (raw: unknown) => {
    if (typeof raw !== "string") return;
    const trimmed = raw.trim();
    if (!trimmed) return;
    if (!displayName) displayName = trimmed;
    const normalized = normalizeContributorName(trimmed);
    if (normalized) normalizedNames.add(normalized);
  };

  addName(contract?.counterparty);

  const versionById = new Map(businessPartyVersions.map((v) => [v.id, v]));
  for (const snap of partyBSnapshots) {
    if (snap.businessPartyVersionId) {
      const bpv = versionById.get(snap.businessPartyVersionId);
      if (bpv?.businessPartyId) {
        if (!primaryBusinessPartyId) primaryBusinessPartyId = bpv.businessPartyId;
        businessPartyIds.add(bpv.businessPartyId);
        addName(partyNameById.get(bpv.businessPartyId));
      }
      if (bpv?.snapshot && typeof bpv.snapshot === "object" && !Array.isArray(bpv.snapshot)) {
        addName((bpv.snapshot as Record<string, unknown>).name);
      }
    }
    if (snap.snapshot && typeof snap.snapshot === "object" && !Array.isArray(snap.snapshot)) {
      const obj = snap.snapshot as Record<string, unknown>;
      addName(obj.name);
      if (typeof obj.businessPartyId === "string" && obj.businessPartyId.trim()) {
        const bpId = obj.businessPartyId.trim();
        if (!primaryBusinessPartyId) primaryBusinessPartyId = bpId;
        businessPartyIds.add(bpId);
      }
    }
  }

  return {
    displayName,
    normalizedDisplayName: normalizeContributorName(displayName),
    primaryBusinessPartyId,
    businessPartyIds,
    normalizedNames
  };
}

export function matchContractCounterparty(
  contractIdentity: ContractCounterpartyIdentity,
  borrower: {
    counterpartyKey: string;
    borrowerKind: string;
    borrowerName: string;
    borrowerBusinessPartyId: string | null;
  }
): { isSamePartyMatch: boolean; matchBasis: "business_party_id" | "normalized_name" | null } {
  const parsed = parseOutboundLoanCounterpartyKey(borrower.counterpartyKey);

  if (
    borrower.borrowerBusinessPartyId &&
    contractIdentity.businessPartyIds.has(borrower.borrowerBusinessPartyId)
  ) {
    return { isSamePartyMatch: true, matchBasis: "business_party_id" };
  }
  if (
    parsed.borrowerKind === "construction_enterprise" &&
    contractIdentity.businessPartyIds.has(parsed.value)
  ) {
    return { isSamePartyMatch: true, matchBasis: "business_party_id" };
  }

  const normalizedBorrowerName = normalizeContributorName(borrower.borrowerName);
  if (normalizedBorrowerName && contractIdentity.normalizedNames.has(normalizedBorrowerName)) {
    return { isSamePartyMatch: true, matchBasis: "normalized_name" };
  }
  if (
    (parsed.borrowerKind === "person" || parsed.borrowerKind === "other") &&
    contractIdentity.normalizedNames.has(parsed.value)
  ) {
    return { isSamePartyMatch: true, matchBasis: "normalized_name" };
  }

  return { isSamePartyMatch: false, matchBasis: null };
}

/**
 * Loads all 6 Batch-1 + Batch-2 outbound-loan tables and projects each
 * counterparty using the canonical `projectOutboundLoanRollingLedger` engine.
 */
export async function loadFullOutboundLoanRollingData(
  tx: Tx,
  options?: { filterCounterpartyKey?: string | null }
): Promise<LoadedFullOutboundLoanRollingData> {
  const filterKey = options?.filterCounterpartyKey?.trim() || null;

  const [
    disbursements,
    backfillLoans,
    repayments,
    contractOffsets,
    writeOffs,
    bilateralOffsets
  ] = await Promise.all([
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
        ...(filterKey ? { counterpartyKey: filterKey } : {})
      },
      orderBy: [{ receivedOn: "asc" }, { createdAt: "asc" }, { id: "asc" }]
    }),
    tx.paymentExecutionOutboundLoanOffset.findMany({
      where: {
        status: "confirmed",
        reversedAt: null,
        ...(filterKey ? { counterpartyKey: filterKey } : {})
      },
      orderBy: [{ confirmedAt: "asc" }, { id: "asc" }]
    }),
    tx.outboundLoanWriteOff.findMany({
      where: {
        status: { in: ["approved", "approval_pending"] },
        ...(filterKey ? { counterpartyKey: filterKey } : {})
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }]
    }),
    tx.loanBilateralOffsetRecord.findMany({
      where: {
        status: { in: ["confirmed", "pending_review"] },
        reversedAt: null,
        ...(filterKey ? { counterpartyKey: filterKey } : {})
      },
      orderBy: [{ offsetOn: "asc" }, { createdAt: "asc" }, { id: "asc" }]
    })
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
    const existing = metaByCounterpartyKey.get(key);
    if (!existing) {
      metaByCounterpartyKey.set(key, {
        borrowerKind: meta.borrowerKind as OutboundLoanBorrowerKind,
        borrowerName: meta.borrowerNameSnapshot,
        borrowerBusinessPartyId: meta.borrowerBusinessPartyId,
        borrowerUserId: meta.borrowerUserId
      });
      return;
    }
    if (!existing.borrowerBusinessPartyId && meta.borrowerBusinessPartyId) {
      existing.borrowerBusinessPartyId = meta.borrowerBusinessPartyId;
    }
    if (!existing.borrowerUserId && meta.borrowerUserId) {
      existing.borrowerUserId = meta.borrowerUserId;
    }
  };

  for (const disb of disbursements) {
    const loan = disb.outboundLoan;
    const key = loan.counterpartyKey;
    recordMeta(key, loan);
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

  for (const wo of writeOffs) {
    const key = wo.counterpartyKey;
    ensureBucket(key).writeOffs.push({
      id: wo.id,
      originKind: wo.originKind as "approved_disbursement" | "backfill_loan",
      originId:
        wo.originKind === "approved_disbursement"
          ? wo.outboundLoanDisbursementId!
          : wo.outboundLoanId,
      amountYuan: wo.amountYuan.toFixed(4),
      status: wo.status,
      reversedAt: null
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

  if (filterKey && !rawByCounterpartyKey.has(filterKey)) {
    rawByCounterpartyKey.set(filterKey, { origins: [], writeOffs: [], reductions: [] });
  }

  const ledgersByCounterpartyKey = new Map<string, OutboundLoanRollingLedger>();
  for (const [key, bucket] of rawByCounterpartyKey.entries()) {
    const ledger = projectOutboundLoanRollingLedger({
      counterpartyKey: key,
      origins: bucket.origins,
      writeOffs: bucket.writeOffs,
      reductions: bucket.reductions
    });
    ledgersByCounterpartyKey.set(key, ledger);
  }

  return {
    ledgersByCounterpartyKey,
    metaByCounterpartyKey,
    rawByCounterpartyKey
  };
}

export async function resolveActorGlobalRoles(
  tx: Tx,
  actorUserId: string
): Promise<readonly RoleKey[]> {
  try {
    return await new CompanyRoleResolverService(tx as PrismaService).resolveActiveRoleScopesInTransaction(
      tx,
      actorUserId
    );
  } catch {
    return [];
  }
}

export async function getOutboundLoanOffsetOptions(
  tx: Tx,
  paymentRequestId: string,
  actorUserId: string
) {
  const actor = await tx.user.findUnique({
    where: { id: actorUserId },
    select: { id: true, isActive: true }
  });
  if (!actor?.isActive) {
    throw new ForbiddenException("当前账号已停用或不可用");
  }

  const payment = await tx.paymentRequest.findFirst({
    where: { OR: [{ id: paymentRequestId }, { code: paymentRequestId }] },
    select: {
      id: true,
      code: true,
      projectId: true,
      contractId: true,
      contractVersionId: true,
      paymentSubjectType: true,
      status: true,
      requestedAmountCents: true,
      approvedAmountCents: true,
      paidAmountCents: true,
      remainingWithdrawnCents: true
    }
  });
  if (!payment) {
    throw new NotFoundException("未找到付款申请，请刷新付款台账后重试");
  }

  const globalRoles = await resolveActorGlobalRoles(tx, actorUserId);
  const projectMemberships = await tx.projectMember.findMany({
    where: { projectId: payment.projectId, userId: actorUserId },
    select: { positionKey: true }
  });
  const projectRoles = projectMemberships.map((m) => m.positionKey as RoleKey);
  const effectiveRoles: RoleKey[] = [...new Set([...globalRoles, ...projectRoles])];

  const canQueryOptions =
    effectiveRoles.includes("finance_staff") ||
    effectiveRoles.includes("finance_director") ||
    globalRoles.includes("comprehensive_director");
  if (!canQueryOptions) {
    throw new ForbiddenException("当前账号无权查询合同实付抵扣对外出借候选列表");
  }

  if (
    payment.paymentSubjectType !== "our_company" ||
    !payment.contractId ||
    !payment.contractVersionId
  ) {
    throw new BadRequestException("仅我方主体关联合同的付款申请支持抵扣对外出借借款");
  }

  const version = await tx.contractVersion.findUnique({
    where: { id: payment.contractVersionId },
    select: {
      signingSubjectType: true,
      draftData: true,
      companyEntityIdSnapshot: true,
      companyEntityNameSnapshot: true
    }
  });
  const takeoverRootDraftData = await loadTakeoverRootDraftDataForContract(tx, payment.contractId);
  assertContractNotUpward(version, takeoverRootDraftData);
  if (!version || version.signingSubjectType !== "our_company" || !version.companyEntityIdSnapshot) {
    throw new ConflictException("付款申请关联合同主体信息不完整");
  }

  const debtorCompanyEntityId = version.companyEntityIdSnapshot.trim();
  const debtorCompanyName = version.companyEntityNameSnapshot?.trim() ?? null;
  const approvedCents = payment.approvedAmountCents ?? payment.requestedAmountCents;
  const rawRemainingCents =
    approvedCents - payment.paidAmountCents - (payment.remainingWithdrawnCents ?? 0n);
  const remainingPayableCents = rawRemainingCents > 0n ? rawRemainingCents : 0n;

  const canReadCrossPartyBorrowers = globalRoles.some((role) =>
    OUTBOUND_LOAN_LEDGER_READ_ROLES.includes(role)
  );
  const canConfirmCrossPartyOffset = globalRoles.includes("finance_director");

  const [contractIdentity, rolling] = await Promise.all([
    resolveContractCounterpartyIdentity(tx, payment.contractId, payment.contractVersionId),
    loadFullOutboundLoanRollingData(tx)
  ]);

  const now = new Date();
  const candidates: Array<{
    counterpartyKey: string;
    borrowerKind: OutboundLoanBorrowerKind;
    borrowerName: string;
    borrowerBusinessPartyId: string | null;
    borrowerUserId: string | null;
    isSamePartyMatch: boolean;
    matchBasis: "business_party_id" | "normalized_name" | null;
    netRemainingPrincipalYuan: string;
    maxOffsetCents: string;
    totalPrincipalYuan: string;
    totalConfirmedRepaymentYuan: string;
    totalConfirmedContractOffsetYuan: string;
    totalConfirmedBilateralOffsetYuan: string;
    totalConfirmedWriteOffYuan: string;
    excessReceivedYuan: string;
    overdueOriginCount: number;
    maxOverdueDays: number;
    overdueAmountYuan: string;
    origins: Array<{
      originKind: string;
      originId: string;
      loanId: string | null;
      code: string | null;
      projectId: string | null;
      projectName: string | null;
      occurredOn: string;
      fundingChannel: OutboundLoanFundingChannel;
      sourceCompanyEntityId: string | null;
      sourceCompanyEntityName: string | null;
      remainingPrincipalYuan: string;
      willCreateInterEntityDebt: boolean;
    }>;
  }> = [];

  for (const [key, ledger] of rolling.ledgersByCounterpartyKey.entries()) {
    const meta = rolling.metaByCounterpartyKey.get(key);
    if (!meta) continue;

    const maxOffsetCents = yuanToFloorCents(ledger.summary.netRemainingPrincipalYuan);
    if (maxOffsetCents <= 0n) continue;

    const match = matchContractCounterparty(contractIdentity, {
      counterpartyKey: key,
      borrowerKind: meta.borrowerKind,
      borrowerName: meta.borrowerName,
      borrowerBusinessPartyId: meta.borrowerBusinessPartyId
    });

    if (!match.isSamePartyMatch && !canReadCrossPartyBorrowers) {
      continue;
    }

    let overdueOriginCount = 0;
    let maxOverdueDays = 0;
    let overdueTotal = new Prisma.Decimal(0);
    const activeOrigins = [];

    for (const origin of ledger.origins) {
      const remCents = yuanToFloorCents(origin.remainingPrincipalYuan);
      if (remCents <= 0n) continue;
      const overdue = evaluateOutboundLoanOverdue({
        expectedRepayOn: origin.expectedRepayOn,
        remainingPrincipalYuan: origin.remainingPrincipalYuan,
        asOf: now
      });
      if (overdue.isOverdue) {
        overdueOriginCount += 1;
        if (overdue.overdueDays > maxOverdueDays) maxOverdueDays = overdue.overdueDays;
        overdueTotal = overdueTotal.plus(origin.remainingPrincipalYuan);
      }
      activeOrigins.push({
        originKind: origin.originKind,
        originId: origin.originId,
        loanId: origin.loanId,
        code: origin.code,
        projectId: origin.projectId,
        projectName: origin.projectName,
        occurredOn: origin.occurredOn,
        fundingChannel: origin.fundingChannel,
        sourceCompanyEntityId: origin.sourceCompanyEntityId,
        sourceCompanyEntityName: origin.sourceCompanyEntityName,
        remainingPrincipalYuan: origin.remainingPrincipalYuan,
        willCreateInterEntityDebt:
          origin.fundingChannel === "company" &&
          origin.sourceCompanyEntityId !== null &&
          origin.sourceCompanyEntityId !== debtorCompanyEntityId
      });
    }

    candidates.push({
      counterpartyKey: key,
      borrowerKind: meta.borrowerKind,
      borrowerName: meta.borrowerName,
      borrowerBusinessPartyId: meta.borrowerBusinessPartyId,
      borrowerUserId: meta.borrowerUserId,
      isSamePartyMatch: match.isSamePartyMatch,
      matchBasis: match.matchBasis,
      netRemainingPrincipalYuan: ledger.summary.netRemainingPrincipalYuan,
      maxOffsetCents: maxOffsetCents.toString(),
      totalPrincipalYuan: ledger.summary.totalPrincipalYuan,
      totalConfirmedRepaymentYuan: ledger.summary.totalConfirmedRepaymentYuan,
      totalConfirmedContractOffsetYuan: ledger.summary.totalConfirmedContractOffsetYuan,
      totalConfirmedBilateralOffsetYuan: ledger.summary.totalConfirmedBilateralOffsetYuan,
      totalConfirmedWriteOffYuan: ledger.summary.totalConfirmedWriteOffYuan,
      excessReceivedYuan: ledger.summary.excessReceivedYuan,
      overdueOriginCount,
      maxOverdueDays,
      overdueAmountYuan: overdueTotal.toFixed(4),
      origins: activeOrigins
    });
  }

  candidates.sort((a, b) => {
    if (a.isSamePartyMatch !== b.isSamePartyMatch) return a.isSamePartyMatch ? -1 : 1;
    const diff = BigInt(b.maxOffsetCents) - BigInt(a.maxOffsetCents);
    if (diff !== 0n) return diff > 0n ? 1 : -1;
    return a.borrowerName.localeCompare(b.borrowerName, "zh");
  });

  const samePartyMatches = candidates.filter((item) => item.isSamePartyMatch);
  const crossPartyCandidates = candidates.filter((item) => !item.isSamePartyMatch);

  return {
    paymentRequestId: payment.id,
    code: payment.code,
    projectId: payment.projectId,
    debtorCompanyEntityId,
    debtorCompanyName,
    remainingPayableCents: moneyCentsToApi(remainingPayableCents),
    contractCounterparty: {
      name: contractIdentity.displayName,
      normalizedName: contractIdentity.normalizedDisplayName,
      businessPartyId: contractIdentity.primaryBusinessPartyId
    },
    canReadCrossPartyBorrowers,
    canConfirmCrossPartyOffset,
    samePartyMatches,
    crossPartyCandidates,
    candidates
  };
}

/**
 * Must be called inside `executePayment`'s Serializable transaction AFTER
 * `acquireContributorLock(tx, normalized.counterpartyKey)` and `PaymentRequest` lock.
 */
export async function prepareOutboundLoanOffsetInTx(
  tx: Tx,
  params: {
    payment: {
      id: string;
      code: string;
      projectId: string;
      contractId: string;
      contractVersionId: string;
    };
    debtorCompanyEntityId: string;
    actorUserId: string;
    idempotencyKey: string;
    totalAmountCents: bigint;
    normalized: NormalizedOutboundLoanOffsetInput;
    voidRemainingAfterPayment?: boolean;
    voidRemainingReason?: string;
  }
): Promise<PreparedOutboundLoanOffset> {
  const { payment, debtorCompanyEntityId, actorUserId, idempotencyKey, totalAmountCents, normalized } =
    params;

  const [contractIdentity, rolling, globalRoles] = await Promise.all([
    resolveContractCounterpartyIdentity(tx, payment.contractId, payment.contractVersionId),
    loadFullOutboundLoanRollingData(tx, { filterCounterpartyKey: normalized.counterpartyKey }),
    resolveActorGlobalRoles(tx, actorUserId)
  ]);

  const borrowerMeta = rolling.metaByCounterpartyKey.get(normalized.counterpartyKey);
  const raw = rolling.rawByCounterpartyKey.get(normalized.counterpartyKey);
  if (!borrowerMeta || !raw || raw.origins.length === 0) {
    throw new BadRequestException("未找到该借款人有效的对外出借本金记录，无法办理合同实付抵扣");
  }

  const match = matchContractCounterparty(contractIdentity, {
    counterpartyKey: normalized.counterpartyKey,
    borrowerKind: borrowerMeta.borrowerKind,
    borrowerName: borrowerMeta.borrowerName,
    borrowerBusinessPartyId: borrowerMeta.borrowerBusinessPartyId
  });
  const isCrossParty = !match.isSamePartyMatch;

  if (isCrossParty) {
    if (!globalRoles.includes("finance_director")) {
      throw new ForbiddenException(CROSS_PARTY_OFFSET_DIRECTOR_ONLY_MESSAGE);
    }
    if (!normalized.crossPartyBasis) {
      throw new BadRequestException("跨名抵扣对外出借必须填写跨名扣款依据");
    }
    if (normalized.crossPartyEvidenceFileId) {
      await assertCanBindPrivateFileInTransaction(tx, {
        fileId: normalized.crossPartyEvidenceFileId,
        actorUserId,
        notFoundError: () => new BadRequestException("未找到跨名扣款确认单文件，请重新上传"),
        inactiveError: () => new BadRequestException("跨名扣款确认单文件当前不可用，请重新上传"),
        forbiddenError: () => new ForbiddenException("跨名扣款确认单文件必须由当前办理人本人上传"),
        alreadyBoundError: () =>
          new ConflictException("该文件已绑定其他业务记录，不能重复用作跨名扣款确认单")
      });
    }
  } else if (normalized.crossPartyEvidenceFileId) {
    throw new BadRequestException("当前借款人与合同签约方同名，无需上传跨名扣款确认单");
  }

  let plan: OutboundLoanContractOffsetPlan;
  try {
    plan = planContractPaymentOutboundLoanOffsetSlices({
      counterpartyKey: normalized.counterpartyKey,
      paymentCompanyEntityId: debtorCompanyEntityId,
      offsetAmountYuan: normalized.offsetAmountYuan,
      origins: raw.origins,
      writeOffs: raw.writeOffs,
      existingReductions: raw.reductions
    });
  } catch (error) {
    throw new BadRequestException(
      error instanceof Error ? error.message : "合同实付抵扣金额校验失败"
    );
  }

  if (plan.slices.length === 0) {
    throw new BadRequestException("合同实付抵扣未能匹配到可抵扣的对外出借来源");
  }

  const sliceCentsList: bigint[] = [];
  let sumSliceCents = 0n;
  for (const slice of plan.slices) {
    const centsText = businessAmountToLegacyCents(slice.sliceYuan);
    if (!centsText) {
      throw new BadRequestException(
        "本次抵扣命中的对外出借来源剩余金额存在不足 0.01 元的尾差，请调整抵扣金额后重试"
      );
    }
    const cents = BigInt(centsText);
    if (cents <= 0n || centsToExactYuan4(cents) !== slice.sliceYuan) {
      throw new BadRequestException(
        "本次抵扣命中的对外出借来源剩余金额存在不足 0.01 元的尾差，请调整抵扣金额后重试"
      );
    }
    sliceCentsList.push(cents);
    sumSliceCents += cents;
  }
  if (sumSliceCents !== normalized.offsetAmountCents) {
    throw new BadRequestException("合同实付抵扣切片金额汇总与抵扣总额不一致");
  }

  const creditorCompanyIds = [
    ...new Set(plan.interEntityObligations.map((item) => item.creditorCompanyId))
  ];
  const creditorSnapshotsByCompanyId = new Map<
    string,
    { companyEntityId: string; name: string; creditCode: string | null }
  >();
  if (creditorCompanyIds.length > 0) {
    const companies = await tx.companyEntity.findMany({
      where: { id: { in: creditorCompanyIds } },
      select: { id: true, name: true, unifiedSocialCreditCode: true }
    });
    for (const company of companies) {
      creditorSnapshotsByCompanyId.set(company.id, {
        companyEntityId: company.id,
        name: company.name,
        creditCode: company.unifiedSocialCreditCode ?? null
      });
    }
    for (const creditorId of creditorCompanyIds) {
      if (!creditorSnapshotsByCompanyId.has(creditorId)) {
        throw new ConflictException("未找到跨公司抵扣债权公司档案，请核对公司档案后重试");
      }
    }
  }

  const payloadFingerprint = outboundLoanOffsetFingerprint({
    paymentRequestId: payment.id,
    actorUserId,
    idempotencyKey,
    totalAmountCents,
    cashPaidCents: normalized.cashPaidCents,
    offsetAmountCents: normalized.offsetAmountCents,
    counterpartyKey: normalized.counterpartyKey,
    offsetNote: normalized.offsetNote,
    crossPartyBasis: isCrossParty ? normalized.crossPartyBasis : null,
    crossPartyEvidenceFileId: isCrossParty ? normalized.crossPartyEvidenceFileId : null,
    ...(params.voidRemainingAfterPayment === true
      ? {
          voidRemainingAfterPayment: true,
          voidRemainingReason: (params.voidRemainingReason ?? "").trim()
        }
      : {})
  });

  return {
    normalized,
    borrowerMeta,
    isCrossParty,
    matchBasis: match.matchBasis,
    plan,
    sliceCentsList,
    creditorSnapshotsByCompanyId,
    payloadFingerprint
  };
}

export async function persistOutboundLoanOffsetInTx(
  tx: Tx,
  params: {
    execution: {
      id: string;
      paidAt: Date;
      companyEntityIdSnapshot: string;
      companyEntityNameSnapshot: string;
      companyEntityCreditCodeSnapshot: string;
    };
    payment: {
      id: string;
      code: string;
      projectId: string;
      contractId: string;
      contractVersionId: string;
    };
    actorUserId: string;
    idempotencyKey: string;
    prepared: PreparedOutboundLoanOffset;
  }
): Promise<PersistedOutboundLoanOffsetReceipt> {
  const { execution, payment, actorUserId, idempotencyKey, prepared } = params;
  const { normalized, borrowerMeta, isCrossParty, plan, sliceCentsList, creditorSnapshotsByCompanyId } =
    prepared;

  const confirmedAt = new Date();
  const offsetId = randomUUID();
  const code = `HTDK-${chinaDateOnly(execution.paidAt).replace(/-/g, "")}-${randomBytes(4)
    .toString("hex")
    .toUpperCase()}`;

  const createdOffset = await tx.paymentExecutionOutboundLoanOffset.create({
    data: {
      id: offsetId,
      code,
      paymentExecutionId: execution.id,
      paymentRequestId: payment.id,
      projectId: payment.projectId,
      debtorCompanyEntityId: execution.companyEntityIdSnapshot,
      counterpartyKey: normalized.counterpartyKey,
      borrowerKind: borrowerMeta.borrowerKind,
      borrowerNameSnapshot: borrowerMeta.borrowerName,
      borrowerBusinessPartyId: borrowerMeta.borrowerBusinessPartyId,
      borrowerUserId: borrowerMeta.borrowerUserId,
      cashPaidCents: normalized.cashPaidCents,
      offsetAmountCents: normalized.offsetAmountCents,
      offsetAmountYuan: new Prisma.Decimal(normalized.offsetAmountYuan),
      isCrossParty,
      offsetNote: normalized.offsetNote,
      crossPartyBasis: isCrossParty ? normalized.crossPartyBasis : null,
      crossPartyEvidenceFileId: isCrossParty ? normalized.crossPartyEvidenceFileId : null,
      status: "confirmed",
      confirmedByUserId: actorUserId,
      confirmedAt,
      idempotencyKey: `payment-exec-loan-offset:${idempotencyKey}`,
      payloadFingerprint: prepared.payloadFingerprint
    }
  });

  const debtorSnapshot = {
    companyEntityId: execution.companyEntityIdSnapshot,
    name: execution.companyEntityNameSnapshot,
    creditCode: execution.companyEntityCreditCodeSnapshot
  };

  const interEntityEntryIdByCreditor = new Map<string, string>();
  const interEntityEntryIds: string[] = [];

  for (const obligation of plan.interEntityObligations) {
    const creditorSnapshot = creditorSnapshotsByCompanyId.get(obligation.creditorCompanyId)!;
    const entryId = randomUUID();
    const amountCents = BigInt(obligation.amountCents);
    const interEntityFingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          kind: "outbound_loan_offset",
          offsetId: createdOffset.id,
          paymentExecutionId: execution.id,
          originalDebtorCompanyId: execution.companyEntityIdSnapshot,
          creditorCompanyId: obligation.creditorCompanyId,
          amountCents: obligation.amountCents
        }),
        "utf8"
      )
      .digest("hex");

    await tx.interEntityRelationshipEntry.create({
      data: {
        id: entryId,
        entryKind: "outbound_loan_offset",
        direction: "increase",
        status: "confirmed",
        adjustsEntryId: null,
        paymentExecutionId: execution.id,
        originalDebtorCompanyId: execution.companyEntityIdSnapshot,
        creditorCompanyId: obligation.creditorCompanyId,
        approvedPayerCompanyId: execution.companyEntityIdSnapshot,
        debtorSnapshot,
        creditorSnapshot,
        approvedPayerSnapshot: debtorSnapshot,
        amountCents,
        currencyCode: "CNY",
        evidenceFileId: null,
        projectId: payment.projectId,
        contractId: payment.contractId,
        contractVersionId: payment.contractVersionId,
        sourceType: "outbound_loan_offset",
        sourceAggregateId: createdOffset.id,
        sourceAllocationCount: obligation.sliceCount,
        sourceAllocationAmountCents: amountCents,
        reason: `合同实付（${payment.code}）抵扣借款人「${borrowerMeta.borrowerName}」跨公司对外出借自动形成内部往来`,
        idempotencyKey: `outbound-loan-offset:${createdOffset.id}:${obligation.creditorCompanyId}`,
        payloadFingerprint: interEntityFingerprint,
        createdByUserId: actorUserId,
        confirmedByUserId: actorUserId,
        confirmedAt
      }
    });

    interEntityEntryIdByCreditor.set(obligation.creditorCompanyId, entryId);
    interEntityEntryIds.push(entryId);
  }

  const persistedSlices: PersistedOutboundLoanOffsetReceipt["slices"] = [];
  for (let i = 0; i < plan.slices.length; i += 1) {
    const slice = plan.slices[i]!;
    const sliceCents = sliceCentsList[i]!;
    const sliceId = randomUUID();
    const outboundLoanId = slice.originKind === "backfill_loan" ? slice.originId : slice.loanId!;
    const outboundLoanDisbursementId =
      slice.originKind === "approved_disbursement" ? slice.originId : null;
    const interEntityEntryId =
      slice.isCrossCompany && slice.sourceCompanyEntityId
        ? (interEntityEntryIdByCreditor.get(slice.sourceCompanyEntityId) ?? null)
        : null;

    await tx.paymentExecutionOutboundLoanOffsetSlice.create({
      data: {
        id: sliceId,
        offsetId: createdOffset.id,
        sliceOrder: slice.sliceOrder,
        originKind: slice.originKind,
        outboundLoanId,
        outboundLoanDisbursementId,
        fundingChannel: slice.fundingChannel,
        sourceCompanyEntityId: slice.fundingChannel === "company" ? slice.sourceCompanyEntityId : null,
        sliceAmountYuan: new Prisma.Decimal(slice.sliceYuan),
        sliceAmountCents: sliceCents,
        interEntityEntryId
      }
    });

    persistedSlices.push({
      id: sliceId,
      sliceOrder: slice.sliceOrder,
      originKind: slice.originKind,
      outboundLoanId,
      outboundLoanDisbursementId,
      fundingChannel: slice.fundingChannel,
      sourceCompanyEntityId: slice.fundingChannel === "company" ? slice.sourceCompanyEntityId : null,
      sliceAmountYuan: slice.sliceYuan,
      sliceAmountCents: sliceCents.toString(),
      interEntityEntryId
    });
  }

  return {
    id: createdOffset.id,
    code: createdOffset.code,
    counterpartyKey: createdOffset.counterpartyKey,
    borrowerKind: createdOffset.borrowerKind,
    borrowerNameSnapshot: createdOffset.borrowerNameSnapshot,
    borrowerBusinessPartyId: createdOffset.borrowerBusinessPartyId,
    borrowerUserId: createdOffset.borrowerUserId,
    isCrossParty: createdOffset.isCrossParty,
    cashPaidCents: createdOffset.cashPaidCents.toString(),
    offsetAmountCents: createdOffset.offsetAmountCents.toString(),
    offsetAmountYuan: createdOffset.offsetAmountYuan.toFixed(4),
    offsetNote: createdOffset.offsetNote,
    crossPartyBasis: createdOffset.crossPartyBasis,
    crossPartyEvidenceFileId: createdOffset.crossPartyEvidenceFileId,
    status: createdOffset.status,
    sliceCount: persistedSlices.length,
    slices: persistedSlices,
    interEntityEntryIds
  };
}

/**
 * Reverses a confirmed `PaymentExecutionOutboundLoanOffset` and emits
 * append-only `outbound_loan_offset_reversal` inter-entity entries in the same
 * transaction as a payment execution correction/reversal.
 *
 * Caller MUST have already acquired `RegisteredPrincipalContributorLock(counterpartyKey)`
 * BEFORE locking `PaymentExecution` / `PaymentRequest` / `RegisteredFundAccount`.
 */
export async function reverseOutboundLoanOffsetInTx(
  tx: Tx,
  params: {
    executionId: string;
    correctionId: string;
    correctionReason: string;
    actorUserId: string;
    reversedAt: Date;
  }
): Promise<ReversedOutboundLoanOffsetReceipt | null> {
  const offsetClient = (tx as unknown as {
    paymentExecutionOutboundLoanOffset?: Tx["paymentExecutionOutboundLoanOffset"];
  }).paymentExecutionOutboundLoanOffset;
  if (typeof offsetClient?.findUnique !== "function") {
    return null;
  }

  const offset = await offsetClient.findUnique({
    where: { paymentExecutionId: params.executionId }
  });
  if (!offset || offset.status !== "confirmed") {
    return null;
  }

  const reversalReason = `合同实付更正联动冲销（更正单 ${params.correctionId}）：${params.correctionReason}`;
  await offsetClient.update({
    where: { id: offset.id },
    data: {
      status: "reversed",
      reversedByUserId: params.actorUserId,
      reversedAt: params.reversedAt,
      reversalReason,
      reversalIdempotencyKey: `payment-correction-offset-rev:${params.correctionId}`
    }
  });

  const roots = await tx.interEntityRelationshipEntry.findMany({
    where: {
      paymentExecutionId: params.executionId,
      entryKind: "outbound_loan_offset",
      status: "confirmed",
      direction: "increase"
    },
    orderBy: { id: "asc" }
  });

  const reversedInterEntityEntryIds: string[] = [];
  for (const root of roots) {
    const reversalId = randomUUID();
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          kind: "outbound_loan_offset_reversal",
          correctionId: params.correctionId,
          offsetId: offset.id,
          adjustsEntryId: root.id,
          amountCents: root.amountCents.toString()
        }),
        "utf8"
      )
      .digest("hex");

    await tx.interEntityRelationshipEntry.create({
      data: {
        id: reversalId,
        entryKind: "outbound_loan_offset_reversal",
        direction: "decrease",
        status: "confirmed",
        adjustsEntryId: root.id,
        paymentExecutionId: null,
        originalDebtorCompanyId: root.originalDebtorCompanyId,
        creditorCompanyId: root.creditorCompanyId,
        approvedPayerCompanyId: root.approvedPayerCompanyId,
        debtorSnapshot: root.debtorSnapshot as Prisma.InputJsonValue,
        creditorSnapshot: root.creditorSnapshot as Prisma.InputJsonValue,
        approvedPayerSnapshot: root.approvedPayerSnapshot as Prisma.InputJsonValue,
        amountCents: root.amountCents,
        currencyCode: root.currencyCode,
        evidenceFileId: null,
        projectId: root.projectId,
        contractId: root.contractId,
        contractVersionId: root.contractVersionId,
        sourceType: "outbound_loan_offset_reversal",
        sourceAggregateId: offset.id,
        sourceAllocationCount: root.sourceAllocationCount,
        sourceAllocationAmountCents: root.amountCents,
        reason: `合同实付更正联动冲销跨公司对外出借抵扣往来（更正单 ${params.correctionId}）：${params.correctionReason}`,
        idempotencyKey: `outbound-loan-offset-rev:${params.correctionId}:${root.id}`,
        payloadFingerprint: fingerprint,
        createdByUserId: params.actorUserId,
        confirmedByUserId: params.actorUserId,
        confirmedAt: params.reversedAt
      }
    });
    reversedInterEntityEntryIds.push(reversalId);
  }

  return {
    offsetId: offset.id,
    code: offset.code,
    counterpartyKey: offset.counterpartyKey,
    cashPaidCents: offset.cashPaidCents,
    offsetAmountCents: offset.offsetAmountCents,
    reversedInterEntityEntryIds
  };
}

export { acquireContributorLock };
