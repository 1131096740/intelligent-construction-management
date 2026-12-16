import {
  BadRequestException,
  ConflictException,
  ForbiddenException
} from "@nestjs/common";
import { chinaDateOnly, type RoleKey } from "@jiangkong/shared-domain";
import type { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import {
  availableRegisteredBalance,
  RegisteredBalanceDecimal
} from "../payment/registered-payment-funding";
import {
  POST_OPENING_CORRECTION_BLOCKED_MESSAGE,
  evaluatePostOpeningReceiptReversal,
  findDescendantSourceBatchIds
} from "../fund-account/fund-source-batch-occupancy";
import {
  FUND_RECEIPT_OPENING_TREATMENTS,
  validateReceiptOpeningDatePolicy,
  type FundReceiptOpeningTreatment
} from "../fund-account/fund-receipt-opening-policy";

export const FUND_ACCOUNT_OPENING_REQUIRED_CODE = "FUND_ACCOUNT_OPENING_REQUIRED";
export const CROSS_CORRECTION_CONFIRMATION_REQUIRED_CODE =
  "CROSS_CORRECTION_CONFIRMATION_REQUIRED";

export type FundLinkedUpstreamFactType =
  | "affiliate_remittance_to_company"
  | "owner_payment_to_company";

function fundLinkageProfile(factType: FundLinkedUpstreamFactType = "affiliate_remittance_to_company") {
  if (factType === "owner_payment_to_company") {
    return {
      label: "业主直付我方收款",
      receiptLabel: "业主工程款",
      sourceNamePrefix: "业主工程款",
      receiptKind: "owner_direct_receipt" as const,
      correctionKind: "owner_direct_correction" as const,
      reversalKind: "owner_direct_reversal" as const,
      receiptNote: "业主直付我方总包公司核对后实收联动入账",
      receiptReviewNote: "业主直付我方总包公司核对实收直接联动增加账户余额与项目资金来源",
      correctionNote: "业主直付我方总包公司更正净差额调整",
      correctionReviewNote: "业主直付我方总包公司更正净差额联动调整",
      reversalNote: "业主直付我方总包公司红冲扣回余额",
      reversalReviewNote: "业主直付我方总包公司冲减联动扣回账户余额"
    };
  }
  return {
    label: "施工企业向我方转款",
    receiptLabel: "施工企业工程款",
    sourceNamePrefix: "施工企业工程款",
    receiptKind: "upward_remittance_receipt" as const,
    correctionKind: "upward_remittance_correction" as const,
    reversalKind: "upward_remittance_reversal" as const,
    receiptNote: "施工企业向我方转款核对后实收联动入账",
    receiptReviewNote: "施工企业向我方转款核对实收直接联动增加账户余额与项目资金来源",
    correctionNote: "施工企业向我方转款同公司更正净差额调整",
    correctionReviewNote: "施工企业向我方转款同公司更正净差额联动调整",
    reversalNote: "施工企业向我方转款红冲/换公司扣回余额",
    reversalReviewNote: "施工企业向我方转款冲减/换公司联动扣回账户余额"
  };
}

function resolveFundLinkedFactType(factType?: string | null): FundLinkedUpstreamFactType {
  return factType === "owner_payment_to_company"
    ? "owner_payment_to_company"
    : "affiliate_remittance_to_company";
}

export type LockedCompanyFundAccountState = {
  companyEntityId: string;
  accountId: string;
  scopeKey: string;
  writeRevision: number;
  pendingReview: boolean;
  currentReg: Prisma.FundAccountBalanceRegistrationGetPayload<{
    include: { sources: true };
  }>;
};

export type UpwardRemittanceBaseFact = {
  id: string;
  projectId: string;
  factType: string;
  entryKind: string;
  adjustsFactId?: string | null;
  status: string;
  occurredAt: Date;
  amountCents: bigint;
  companyEntityId: string | null;
  affiliateNameSnapshot: string;
  evidenceReference: string | null;
  fundOpeningTreatment: string | null;
  fundAnchorAsOfDate: string | null;
  fundAccountId: string | null;
  fundRegistrationId: string | null;
  fundSourceBatchId: string | null;
  fundBalanceSkippedReason: string | null;
};

export function centsToRegisteredBalanceDecimal(cents: bigint): Prisma.Decimal {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const yuan = (abs / 100n).toString();
  const frac = (abs % 100n).toString().padStart(2, "0");
  return new RegisteredBalanceDecimal(`${negative ? "-" : ""}${yuan}.${frac}`);
}

export function normalizeUpwardRemittanceOpeningTreatment(
  value: unknown
): FundReceiptOpeningTreatment | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (
    typeof value !== "string" ||
    !(FUND_RECEIPT_OPENING_TREATMENTS as readonly string[]).includes(value)
  ) {
    throw new BadRequestException("资金账户联动方式不正确");
  }
  return value as FundReceiptOpeningTreatment;
}

export function assertUpwardRemittanceActorCanRecord(
  roles: readonly RoleKey[],
  options: {
    entryKind: "original" | "reversal";
    openingTreatment?: FundReceiptOpeningTreatment;
    factType?: FundLinkedUpstreamFactType;
  }
): void {
  const profile = fundLinkageProfile(options.factType);
  const isFinanceDirector = roles.includes("finance_director");
  const isFinanceStaff = roles.includes("finance_staff");
  if (!isFinanceDirector && !isFinanceStaff) {
    if (roles.includes("finance_accountant")) {
      throw new ForbiddenException(
        `会计岗位对${profile.label}仅限只读查看，不能登记、确认或冲红`
      );
    }
    if (roles.includes("comprehensive_director")) {
      throw new ForbiddenException(
        `综合部主管不再代录${profile.label}，请由出纳或财务主管办理`
      );
    }
    throw new ForbiddenException(`只有出纳或财务主管可以办理${profile.label}`);
  }
  if (options.entryKind === "reversal" && !isFinanceDirector) {
    throw new ForbiddenException(`${profile.label}单独红冲仅限财务主管操作`);
  }
  if (options.openingTreatment === "included_in_opening" && !isFinanceDirector) {
    throw new ForbiddenException(
      "归入期初余额仅限财务主管操作，出纳不能将收款归入期初余额"
    );
  }
}

export function assertUpwardRemittanceActorCanConfirm(
  roles: readonly RoleKey[],
  factType?: FundLinkedUpstreamFactType
): void {
  const profile = fundLinkageProfile(factType);
  if (roles.includes("finance_director")) return;
  if (roles.includes("finance_accountant")) {
    throw new ForbiddenException(`会计岗位对${profile.label}仅限只读查看，不能执行确认`);
  }
  throw new ForbiddenException(`${profile.label}确认仅限财务主管操作`);
}

export function assertUpwardRemittanceActorCanCorrect(
  roles: readonly RoleKey[],
  factType?: FundLinkedUpstreamFactType
): void {
  const profile = fundLinkageProfile(factType);
  if (
    roles.includes("finance_staff") ||
    roles.includes("comprehensive_director") ||
    roles.includes("finance_director")
  ) {
    return;
  }
  if (roles.includes("finance_accountant")) {
    throw new ForbiddenException(`会计岗位对${profile.label}仅限只读查看，不能发起更正`);
  }
  throw new ForbiddenException(`只有出纳、综合部主管或财务主管可以发起${profile.label}更正`);
}

export function resolveUpwardRemittanceOpeningTreatment(params: {
  occurredAt: Date;
  asOfDate: string;
  currentBalanceKnown: boolean;
  pendingReview: boolean;
  requestedTreatment?: FundReceiptOpeningTreatment;
  requireExplicitSameDateChoice: boolean;
  fallbackSameDateTreatment?: FundReceiptOpeningTreatment;
  factType?: FundLinkedUpstreamFactType;
}): FundReceiptOpeningTreatment {
  const {
    occurredAt,
    asOfDate,
    currentBalanceKnown,
    pendingReview,
    requestedTreatment,
    requireExplicitSameDateChoice,
    fallbackSameDateTreatment,
    factType
  } = params;
  const profile = fundLinkageProfile(factType);
  const receivedOn = chinaDateOnly(occurredAt);
  let chosen: FundReceiptOpeningTreatment;

  if (receivedOn < asOfDate) {
    chosen = requestedTreatment ?? "included_in_opening";
  } else if (receivedOn > asOfDate) {
    chosen = requestedTreatment ?? "post_opening_add";
  } else if (requestedTreatment) {
    chosen = requestedTreatment;
  } else if (!requireExplicitSameDateChoice && fallbackSameDateTreatment) {
    chosen = fallbackSameDateTreatment;
  } else {
    throw new BadRequestException(
      `到账日期（${receivedOn}）恰与账户最近核对日期（${asOfDate}）相同，请明确选择「核对后实收（增加当前余额）」或「已含当前核对余额（不重复加余额）」`
    );
  }

  if (chosen === "post_opening_add" && pendingReview) {
    throw new ConflictException(
      "收款公司资金账户存在待复核余额更正，暂不可按「核对后实收（增加当前余额）」增加账户余额"
    );
  }

  validateReceiptOpeningDatePolicy({
    receivedOn,
    openingTreatment: chosen,
    anchorAsOfDate: asOfDate,
    currentBalanceKnown,
    receiptLabel: profile.receiptLabel,
    onBalanceUnknownError: (message) => new ConflictException(message)
  });

  return chosen;
}

export async function lockCompanyFundAccountsInOrder(
  tx: Prisma.TransactionClient,
  companyIds: readonly string[]
): Promise<Map<string, LockedCompanyFundAccountState>> {
  const uniqueCompanyIds = [...new Set(companyIds.filter((id) => Boolean(id)))];
  if (uniqueCompanyIds.length === 0) return new Map();

  const scopeKeys = uniqueCompanyIds.map((id) => `company:${id}`);
  const accounts = await tx.registeredFundAccount.findMany({
    where: { scopeKey: { in: scopeKeys }, kind: "company" },
    select: { id: true, scopeKey: true, companyEntityId: true }
  });
  const byCompany = new Map<string, (typeof accounts)[number]>();
  for (const account of accounts) {
    if (account.companyEntityId) {
      byCompany.set(account.companyEntityId, account);
    }
  }
  for (const companyId of uniqueCompanyIds) {
    if (!byCompany.has(companyId)) {
      throw new ConflictException({
        code: FUND_ACCOUNT_OPENING_REQUIRED_CODE,
        message:
          "收款公司尚未在「资金账户 → 各公司资金」登记期初，请先完成期初登记后再录入项目工程款收款"
      });
    }
  }

  const ordered = [...accounts].sort((a, b) => a.id.localeCompare(b.id));
  const result = new Map<string, LockedCompanyFundAccountState>();
  for (const account of ordered) {
    const lockedRows = await tx.$queryRaw<Array<{ id: string; writeRevision: number }>>`
      SELECT "id", "writeRevision"
      FROM "RegisteredFundAccount"
      WHERE "id" = ${account.id}
      FOR UPDATE
    `;
    const locked = lockedRows[0];
    if (!locked) {
      throw new ConflictException({
        code: FUND_ACCOUNT_OPENING_REQUIRED_CODE,
        message: "收款公司资金账户不存在或已被并发修改，请刷新后重试"
      });
    }

    const [currentReg, pendingReg] = await Promise.all([
      tx.fundAccountBalanceRegistration.findFirst({
        where: { accountId: account.id, status: "confirmed" },
        orderBy: { version: "desc" },
        include: { sources: { orderBy: { lineNo: "asc" } } }
      }),
      tx.fundAccountBalanceRegistration.findFirst({
        where: { accountId: account.id, status: "pending_review" },
        select: { id: true }
      })
    ]);

    if (!currentReg) {
      throw new ConflictException({
        code: FUND_ACCOUNT_OPENING_REQUIRED_CODE,
        message:
          "收款公司尚未在「资金账户 → 各公司资金」确认期初余额或核对基准日，请先完成期初登记后再录入项目工程款收款"
      });
    }

    result.set(account.companyEntityId!, {
      companyEntityId: account.companyEntityId!,
      accountId: account.id,
      scopeKey: account.scopeKey,
      writeRevision: locked.writeRevision,
      pendingReview: Boolean(pendingReg),
      currentReg
    });
  }
  return result;
}

export async function findLatestEffectiveRemittanceFact<
  T extends UpwardRemittanceBaseFact
>(
  tx: Prisma.TransactionClient,
  projectId: string,
  factId: string
): Promise<T | null> {
  const start = await tx.projectUpstreamFundFact.findFirst({
    where: { id: factId, projectId }
  });
  if (!start) return null;

  let current = start as unknown as T;
  const visited = new Set<string>([current.id]);
  for (; current; ) {
    const children = await tx.projectUpstreamFundFact.findMany({
      where: {
        adjustsFactId: current.id,
        status: "confirmed",
        entryKind: { in: ["reversal", "correction"] }
      }
    });
    const reversal = children.find((row) => row.entryKind === "reversal");
    const correction = children.find((row) => row.entryKind === "correction");
    if (reversal && correction) {
      if (visited.has(correction.id)) {
        throw new ConflictException("项目收款更正链存在异常循环，请联系管理员");
      }
      visited.add(correction.id);
      current = correction as unknown as T;
      continue;
    }
    if (reversal && !correction) {
      throw new ConflictException("该笔项目收款已红冲，不能再次更正或重复扣款");
    }
    break;
  }
  return current;
}

export async function creditAccountForUpwardRemittance(params: {
  tx: Prisma.TransactionClient;
  accountState: LockedCompanyFundAccountState;
  projectId: string;
  affiliateName: string;
  sourceCounterpartyName?: string;
  factType?: FundLinkedUpstreamFactType;
  amountCents: bigint;
  evidenceReference: string;
  reason: string;
  actorUserId: string;
  idempotencyKey: string;
  now: Date;
}): Promise<{
  fundAccountId: string;
  fundAnchorAsOfDate: string;
  fundRegistrationId: string;
  fundSourceBatchId: string;
}> {
  const {
    tx,
    accountState,
    projectId,
    affiliateName,
    sourceCounterpartyName,
    factType,
    amountCents,
    evidenceReference,
    reason,
    actorUserId,
    idempotencyKey,
    now
  } = params;
  const profile = fundLinkageProfile(factType);
  const { currentReg } = accountState;
  if (accountState.pendingReview || currentReg.balanceYuan === null) {
    throw new ConflictException(
      "收款公司资金账户存在待复核余额更正或当前余额未知，暂不可增加账户余额"
    );
  }

  const amountYuan = centsToRegisteredBalanceDecimal(amountCents);
  const nextBalanceYuan = currentReg.balanceYuan.plus(amountYuan);
  const maxLineNo = currentReg.sources.reduce(
    (max, source) => (source.lineNo > max ? source.lineNo : max),
    0
  );

  await tx.registeredFundAccount.update({
    where: { id: accountState.accountId },
    data: { writeRevision: { increment: 1 } }
  });

  const registrationId = randomUUID();
  const payloadFingerprint = createHash("sha256")
    .update(
      JSON.stringify({
        kind: profile.receiptKind,
        accountId: accountState.accountId,
        previousRegistrationId: currentReg.id,
        projectId,
        amountCents: amountCents.toString(),
        evidenceReference,
        actorUserId,
        idempotencyKey
      }),
      "utf8"
    )
    .digest("hex");

  await tx.fundAccountBalanceRegistration.create({
    data: {
      id: registrationId,
      accountId: accountState.accountId,
      version: currentReg.version + 1,
      kind: profile.receiptKind,
      status: "confirmed",
      previousRegistrationId: currentReg.id,
      balanceYuan: nextBalanceYuan,
      coveredExecutionIds: currentReg.coveredExecutionIds,
      asOfDate: currentReg.asOfDate,
      evidenceReference,
      reconciliationNote: profile.receiptNote,
      reason,
      idempotencyKey,
      payloadFingerprint,
      createdByUserId: actorUserId,
      confirmedByUserId: actorUserId,
      confirmedAt: now,
      reviewNote: profile.receiptReviewNote
    }
  });

  if (currentReg.sources.length > 0) {
    await tx.fundAccountSourceBatch.createMany({
      data: currentReg.sources.map((source) => ({
        registrationId,
        lineNo: source.lineNo,
        previousSourceBatchId: source.id,
        sourceStatus: source.sourceStatus,
        sourceName: source.sourceName,
        projectStatus: source.projectStatus,
        projectId: source.projectId,
        amountYuan: source.amountYuan
      }))
    });
  }

  const counterpartyLabel =
    (sourceCounterpartyName ?? affiliateName).trim() || affiliateName;
  const sourceBatch = await tx.fundAccountSourceBatch.create({
    data: {
      registrationId,
      lineNo: maxLineNo + 1,
      previousSourceBatchId: null,
      receivedTransferLineId: null,
      amountYuan,
      sourceStatus: "known",
      sourceName: `${profile.sourceNamePrefix} · ${counterpartyLabel}`,
      projectStatus: "project",
      projectId
    }
  });

  return {
    fundAccountId: accountState.accountId,
    fundAnchorAsOfDate: currentReg.asOfDate,
    fundRegistrationId: registrationId,
    fundSourceBatchId: sourceBatch.id
  };
}

export type RemittanceBatchAdjustmentCheck =
  | {
      crossedCorrection: true;
      blockedReason: string;
      descendantBatchId: null;
    }
  | {
      crossedCorrection: false;
      blockedReason: string | null;
      descendantBatchId: string | null;
    };

export type UpwardRemittanceOriginLinkage = {
  hasLinkedFundHistory: boolean;
  originRegistrationId: string | null;
  originSourceBatchId: string | null;
  inheritedCrossSkip: boolean;
};

export async function resolveUpwardRemittanceOriginLinkage(
  tx: Prisma.TransactionClient,
  baseFact: UpwardRemittanceBaseFact
): Promise<UpwardRemittanceOriginLinkage> {
  if (baseFact.fundOpeningTreatment !== "post_opening_add") {
    return {
      hasLinkedFundHistory: false,
      originRegistrationId: null,
      originSourceBatchId: null,
      inheritedCrossSkip: false
    };
  }
  if (
    baseFact.fundRegistrationId &&
    baseFact.fundSourceBatchId &&
    !baseFact.fundBalanceSkippedReason
  ) {
    return {
      hasLinkedFundHistory: true,
      originRegistrationId: baseFact.fundRegistrationId,
      originSourceBatchId: baseFact.fundSourceBatchId,
      inheritedCrossSkip: false
    };
  }
  if (!baseFact.fundBalanceSkippedReason) {
    return {
      hasLinkedFundHistory: false,
      originRegistrationId: null,
      originSourceBatchId: null,
      inheritedCrossSkip: false
    };
  }

  const visited = new Set<string>([baseFact.id]);
  let cursorParentId = baseFact.adjustsFactId ?? null;
  for (let depth = 0; depth < 64 && cursorParentId; depth += 1) {
    if (visited.has(cursorParentId)) break;
    visited.add(cursorParentId);
    const parent = await tx.projectUpstreamFundFact.findFirst({
      where: { id: cursorParentId, projectId: baseFact.projectId },
      select: {
        id: true,
        adjustsFactId: true,
        fundOpeningTreatment: true,
        fundAccountId: true,
        fundRegistrationId: true,
        fundSourceBatchId: true,
        fundBalanceSkippedReason: true
      }
    });
    if (!parent || parent.fundAccountId !== baseFact.fundAccountId) break;
    if (
      parent.fundOpeningTreatment === "post_opening_add" &&
      parent.fundRegistrationId &&
      parent.fundSourceBatchId
    ) {
      return {
        hasLinkedFundHistory: true,
        originRegistrationId: parent.fundRegistrationId,
        originSourceBatchId: parent.fundSourceBatchId,
        inheritedCrossSkip: true
      };
    }
    if (
      parent.fundOpeningTreatment === "post_opening_add" &&
      !parent.fundRegistrationId &&
      parent.fundBalanceSkippedReason
    ) {
      cursorParentId = parent.adjustsFactId;
      continue;
    }
    break;
  }

  return {
    hasLinkedFundHistory: true,
    originRegistrationId: null,
    originSourceBatchId: null,
    inheritedCrossSkip: true
  };
}

export async function inspectRemittanceBatchAdjustment(params: {
  tx: Prisma.TransactionClient;
  accountState: LockedCompanyFundAccountState;
  baseFact: UpwardRemittanceBaseFact;
  requiredDebitCents: bigint;
  originLinkage?: UpwardRemittanceOriginLinkage;
}): Promise<RemittanceBatchAdjustmentCheck> {
  const { tx, accountState, baseFact, requiredDebitCents } = params;
  const lineage =
    params.originLinkage ??
    (await resolveUpwardRemittanceOriginLinkage(tx, baseFact));
  const originRegistrationId = lineage.originRegistrationId;
  const originSourceBatchId = lineage.originSourceBatchId;

  const [originReg, maxCorrectionReg, lineageBatches] = await Promise.all([
    originRegistrationId
      ? tx.fundAccountBalanceRegistration.findUnique({
          where: { id: originRegistrationId },
          select: { version: true }
        })
      : Promise.resolve(null),
    tx.fundAccountBalanceRegistration.findFirst({
      where: {
        accountId: accountState.accountId,
        status: "confirmed",
        kind: "correction"
      },
      orderBy: { version: "desc" },
      select: { version: true }
    }),
    tx.fundAccountSourceBatch.findMany({
      where: { registration: { accountId: accountState.accountId } },
      select: { id: true, previousSourceBatchId: true }
    })
  ]);

  if (
    lineage.inheritedCrossSkip ||
    (originReg && maxCorrectionReg && maxCorrectionReg.version > originReg.version)
  ) {
    return {
      crossedCorrection: true,
      blockedReason: POST_OPENING_CORRECTION_BLOCKED_MESSAGE,
      descendantBatchId: null
    };
  }

  if (accountState.pendingReview || accountState.currentReg.balanceYuan === null) {
    return {
      crossedCorrection: false,
      blockedReason: "收款公司资金账户存在待复核余额更正或余额未知，暂不可自动调整账户余额",
      descendantBatchId: null
    };
  }

  if (requiredDebitCents === 0n) {
    const descendants = originSourceBatchId
      ? findDescendantSourceBatchIds(
          originSourceBatchId,
          accountState.currentReg.sources.map((s) => s.id),
          lineageBatches
        )
      : [];
    if (descendants.length !== 1) {
      return {
        crossedCorrection: false,
        blockedReason: "原收款来源批次已被拆分或缺失，无法直接关联调整",
        descendantBatchId: null
      };
    }
    return {
      crossedCorrection: false,
      blockedReason: null,
      descendantBatchId: descendants[0]!
    };
  }

  const available = await availableRegisteredBalance(tx, accountState.currentReg);
  const profile = fundLinkageProfile(resolveFundLinkedFactType(baseFact.factType));
  const evaluation = evaluatePostOpeningReceiptReversal({
    currentConfirmed: accountState.currentReg,
    available,
    pendingReview: accountState.pendingReview,
    lineageBatches,
    originRegistrationVersion: originReg?.version ?? null,
    maxConfirmedCorrectionVersion: maxCorrectionReg?.version ?? null,
    sourceBatchId: originSourceBatchId,
    expectedDebitYuan: centsToRegisteredBalanceDecimal(requiredDebitCents),
    receiptLabel: profile.label
  });

  if (!evaluation.reversible) {
    return {
      crossedCorrection: false,
      blockedReason: evaluation.blockedReason,
      descendantBatchId: null
    };
  }

  return {
    crossedCorrection: false,
    blockedReason: null,
    descendantBatchId: evaluation.targetBatchId
  };
}

export async function adjustAccountForSameCompanyCorrection(params: {
  tx: Prisma.TransactionClient;
  accountState: LockedCompanyFundAccountState;
  baseFact: UpwardRemittanceBaseFact;
  descendantBatchId: string;
  newAmountCents: bigint;
  evidenceReference: string;
  reason: string;
  actorUserId: string;
  idempotencyKey: string;
  now: Date;
}): Promise<{
  fundAccountId: string;
  fundAnchorAsOfDate: string;
  fundRegistrationId: string;
  fundSourceBatchId: string;
}> {
  const {
    tx,
    accountState,
    baseFact,
    descendantBatchId,
    newAmountCents,
    evidenceReference,
    reason,
    actorUserId,
    idempotencyKey,
    now
  } = params;
  const { currentReg } = accountState;
  if (currentReg.balanceYuan === null) {
    throw new ConflictException("收款公司资金账户余额未知，暂不可调整账户余额");
  }

  const deltaCents = newAmountCents - baseFact.amountCents;
  const deltaYuan = centsToRegisteredBalanceDecimal(deltaCents);
  const nextBalanceYuan = currentReg.balanceYuan.plus(deltaYuan);
  if (nextBalanceYuan.isNeg()) {
    throw new ConflictException("调整后账户余额不能为负数");
  }

  await tx.registeredFundAccount.update({
    where: { id: accountState.accountId },
    data: { writeRevision: { increment: 1 } }
  });

  const profile = fundLinkageProfile(resolveFundLinkedFactType(baseFact.factType));
  const registrationId = randomUUID();
  const payloadFingerprint = createHash("sha256")
    .update(
      JSON.stringify({
        kind: profile.correctionKind,
        accountId: accountState.accountId,
        previousRegistrationId: currentReg.id,
        baseFactId: baseFact.id,
        descendantBatchId,
        deltaCents: deltaCents.toString(),
        actorUserId,
        idempotencyKey
      }),
      "utf8"
    )
    .digest("hex");

  await tx.fundAccountBalanceRegistration.create({
    data: {
      id: registrationId,
      accountId: accountState.accountId,
      version: currentReg.version + 1,
      kind: profile.correctionKind,
      status: "confirmed",
      previousRegistrationId: currentReg.id,
      balanceYuan: nextBalanceYuan,
      coveredExecutionIds: currentReg.coveredExecutionIds,
      asOfDate: currentReg.asOfDate,
      evidenceReference,
      reconciliationNote: profile.correctionNote,
      reason,
      idempotencyKey,
      payloadFingerprint,
      createdByUserId: actorUserId,
      confirmedByUserId: actorUserId,
      confirmedAt: now,
      reviewNote: profile.correctionReviewNote
    }
  });

  let updatedDescendantBatchId: string | null = null;
  for (const source of currentReg.sources) {
    const nextAmountYuan =
      source.id === descendantBatchId
        ? source.amountYuan.plus(deltaYuan)
        : source.amountYuan;
    if (nextAmountYuan.isNeg()) {
      throw new ConflictException("原收款来源批次可用余额不足，不能调减至负数");
    }
    const createdBatch = await tx.fundAccountSourceBatch.create({
      data: {
        registrationId,
        lineNo: source.lineNo,
        previousSourceBatchId: source.id,
        sourceStatus: source.sourceStatus,
        sourceName: source.sourceName,
        projectStatus: source.projectStatus,
        projectId: source.projectId,
        amountYuan: nextAmountYuan
      }
    });
    if (source.id === descendantBatchId) {
      updatedDescendantBatchId = createdBatch.id;
    }
  }

  if (!updatedDescendantBatchId) {
    throw new ConflictException("未找到更正后的来源批次映射，请重试");
  }

  return {
    fundAccountId: accountState.accountId,
    fundAnchorAsOfDate: currentReg.asOfDate,
    fundRegistrationId: registrationId,
    fundSourceBatchId: updatedDescendantBatchId
  };
}

export async function debitAccountForUpwardRemittanceReversal(params: {
  tx: Prisma.TransactionClient;
  accountState: LockedCompanyFundAccountState;
  baseFact: UpwardRemittanceBaseFact;
  descendantBatchId: string;
  evidenceReference: string;
  reason: string;
  actorUserId: string;
  idempotencyKey: string;
  now: Date;
}): Promise<{
  fundAccountId: string;
  fundAnchorAsOfDate: string;
  fundRegistrationId: string;
}> {
  const {
    tx,
    accountState,
    baseFact,
    descendantBatchId,
    evidenceReference,
    reason,
    actorUserId,
    idempotencyKey,
    now
  } = params;
  const { currentReg } = accountState;
  if (currentReg.balanceYuan === null) {
    throw new ConflictException("收款公司资金账户余额未知，暂不可扣回余额");
  }

  const expectedDebitYuan = centsToRegisteredBalanceDecimal(baseFact.amountCents);
  const nextBalanceYuan = currentReg.balanceYuan.minus(expectedDebitYuan);
  if (nextBalanceYuan.isNeg()) {
    throw new ConflictException("收款公司账户余额不足以全额冲回该笔转款");
  }

  await tx.registeredFundAccount.update({
    where: { id: accountState.accountId },
    data: { writeRevision: { increment: 1 } }
  });

  const profile = fundLinkageProfile(resolveFundLinkedFactType(baseFact.factType));
  const registrationId = randomUUID();
  const payloadFingerprint = createHash("sha256")
    .update(
      JSON.stringify({
        kind: profile.reversalKind,
        accountId: accountState.accountId,
        previousRegistrationId: currentReg.id,
        baseFactId: baseFact.id,
        descendantBatchId,
        amountCents: baseFact.amountCents.toString(),
        actorUserId,
        idempotencyKey
      }),
      "utf8"
    )
    .digest("hex");

  await tx.fundAccountBalanceRegistration.create({
    data: {
      id: registrationId,
      accountId: accountState.accountId,
      version: currentReg.version + 1,
      kind: profile.reversalKind,
      status: "confirmed",
      previousRegistrationId: currentReg.id,
      balanceYuan: nextBalanceYuan,
      coveredExecutionIds: currentReg.coveredExecutionIds,
      asOfDate: currentReg.asOfDate,
      evidenceReference,
      reconciliationNote: profile.reversalNote,
      reason,
      idempotencyKey,
      payloadFingerprint,
      createdByUserId: actorUserId,
      confirmedByUserId: actorUserId,
      confirmedAt: now,
      reviewNote: profile.reversalReviewNote
    }
  });

  for (const source of currentReg.sources) {
    const nextAmountYuan =
      source.id === descendantBatchId
        ? source.amountYuan.minus(expectedDebitYuan)
        : source.amountYuan;
    if (nextAmountYuan.isNeg()) {
      throw new ConflictException("原收款来源批次可用余额不足以全额冲回");
    }
    await tx.fundAccountSourceBatch.create({
      data: {
        registrationId,
        lineNo: source.lineNo,
        previousSourceBatchId: source.id,
        sourceStatus: source.sourceStatus,
        sourceName: source.sourceName,
        projectStatus: source.projectStatus,
        projectId: source.projectId,
        amountYuan: nextAmountYuan
      }
    });
  }

  return {
    fundAccountId: accountState.accountId,
    fundAnchorAsOfDate: currentReg.asOfDate,
    fundRegistrationId: registrationId
  };
}

export async function enforceUpwardRemittanceConstraintsImmediate(
  tx: Prisma.TransactionClient
): Promise<void> {
  if (typeof tx.$executeRaw === "function") {
    await tx.$executeRaw`
      SET CONSTRAINTS
        public."FundAccountBalanceRegistration_upward_remittance_receipt",
        public."ProjectUpstreamFundFact_upward_remittance_receipt",
        public."FundAccountBalanceRegistration_upward_remittance_correction",
        public."ProjectUpstreamFundFact_upward_remittance_correction",
        public."FundAccountBalanceRegistration_upward_remittance_reversal",
        public."ProjectUpstreamFundFact_upward_remittance_reversal"
      IMMEDIATE
    `;
  }
}
