import { chinaDateOnly, type RoleKey } from "@jiangkong/shared-domain";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { currentPublicCashCustodian } from "../fund-account/public-cash-custodian";
import { planAccountSourceAllocations } from "../fund-account/fund-source-auto-allocation.helper";
import { parseMoneyCentsInput } from "../money/decimal-money";
import {
  assertPaymentExecutionAuthority,
  type PaymentExecutionAuthorityResult
} from "../payment/payment-execution-authority";
import {
  availableRegisteredBalance,
  RegisteredBalanceDecimal
} from "../payment/registered-payment-funding";

export type LoanFundingChannel = "public_cash" | "company";
export type LoanOpeningTreatment = "not_included" | "included_in_opening";

export interface LoanDisbursementFundingInput {
  scopeKey: string;
  expectedRegistrationId: string;
  openingTreatment?: LoanOpeningTreatment;
  openingReason?: string;
  openingEvidence?: string;
  sourceAllocations?: Array<{ sourceBatchId: string; amountCents: string }>;
  autoAllocateSources?: boolean;
}

export interface DebitLoanDisbursementResult {
  fundingChannel: LoanFundingChannel;
  accountId: string;
  companyEntityId: string | null;
  accountName: string;
  registrationId: string | null;
  previousRegistrationId: string | null;
  openingTreatment: LoanOpeningTreatment;
  openingReason: string | null;
  openingEvidence: string | null;
  authority: PaymentExecutionAuthorityResult;
  sourceBatchIdMap?: Map<string, string>;
  allocatedSourceBatchIds?: string[];
}

export interface CreditLoanRepaymentResult {
  fundingChannel: LoanFundingChannel;
  accountId: string;
  companyEntityId: string | null;
  accountName: string;
  registrationId: string;
}

function normalizeSourceAllocations(
  amountCents: bigint,
  sourceAllocations: Array<{ sourceBatchId: string; amountCents: string }>
) {
  const lines = sourceAllocations
    .map((line) => ({
      sourceBatchId: line.sourceBatchId.trim(),
      amountCents: parseMoneyCentsInput(
        line.amountCents,
        "资金来源金额",
        "请填写有效的资金来源金额"
      )
    }))
    .sort((a, b) => a.sourceBatchId.localeCompare(b.sourceBatchId));
  if (
    !lines.length ||
    new Set(lines.map((line) => line.sourceBatchId)).size !== lines.length ||
    lines.some((line) => line.amountCents <= 0n) ||
    lines.reduce((sum, line) => sum + line.amountCents, 0n) !== amountCents
  ) {
    throw new BadRequestException("放款资金来源必须逐笔明确，且合计等于实际放款金额");
  }
  return lines;
}

/**
 * 员工暂支/借款放款时原子扣减「资金账户」余额与来源批次。
 * - 现金渠道（public_cash）：仅当前具名公共现金保管人（综合部主管）可扣减公共现金；
 * - 公司渠道（company）：仅财务/出纳（finance_staff）可扣减有效公司账户；
 * - 项目暂支可用本项目专款或通用/日常池；无项目暂支严禁挪用任何项目专款。
 */
export async function debitFundAccountForLoanDisbursement(
  tx: Prisma.TransactionClient,
  input: {
    claimId: string;
    claimCode: string;
    projectId: string | null;
    expectedChannel: LoanFundingChannel;
    amountCents: bigint;
    paidAt: Date;
    actorUserId: string;
    actorRoles: readonly string[];
    actorGlobalRoles?: readonly RoleKey[];
    directorProxyReason?: string;
    funding: LoanDisbursementFundingInput;
  }
): Promise<DebitLoanDisbursementResult> {
  if (input.amountCents <= 0n) {
    throw new BadRequestException("放款金额必须大于零");
  }
  const scopeKey = input.funding.scopeKey.trim();
  const isPublicCash = input.expectedChannel === "public_cash";
  if (isPublicCash && scopeKey !== "public_cash") {
    throw new BadRequestException("当前暂支单已指定现金放款，请选择「公共现金」账户");
  }
  if (!isPublicCash && !scopeKey.startsWith("company:")) {
    throw new BadRequestException("当前暂支单已指定公司放款，请选择有效公司资金账户");
  }
  const openingTreatment: LoanOpeningTreatment =
    input.funding.openingTreatment === "included_in_opening" ? "included_in_opening" : "not_included";
  if (
    input.funding.openingTreatment !== undefined &&
    input.funding.openingTreatment !== "not_included" &&
    input.funding.openingTreatment !== "included_in_opening"
  ) {
    throw new BadRequestException("期初核对口径不正确");
  }
  let openingReason: string | null = null;
  let openingEvidence: string | null = null;
  let lines: Array<{ sourceBatchId: string; amountCents: bigint }> = [];
  let autoAllocate = false;
  if (openingTreatment === "included_in_opening") {
    if ((input.funding.sourceAllocations?.length ?? 0) > 0) {
      throw new BadRequestException("已含在当前核对余额内的历史放款不能填写资金来源扣减分摊");
    }
    openingReason = input.funding.openingReason?.trim() ?? "";
    if (!openingReason) {
      throw new BadRequestException("请填写已含在当前核对余额内的核对说明");
    }
    openingEvidence = input.funding.openingEvidence?.trim() || null;
  } else {
    if (input.funding.autoAllocateSources === true && (input.funding.sourceAllocations?.length ?? 0) > 0) {
      throw new BadRequestException("开启自动分配资金来源时不能同时手工指定来源分摊");
    }
    autoAllocate =
      input.funding.autoAllocateSources === true || input.funding.sourceAllocations === undefined;
    if (!autoAllocate) {
      lines = normalizeSourceAllocations(input.amountCents, input.funding.sourceAllocations!);
    }
  }

  const account = await tx.registeredFundAccount.findUnique({
    where: { scopeKey },
    include: { company: true }
  });
  const company = account?.company ?? null;
  if (
    !account ||
    (isPublicCash
      ? account.kind !== "public_cash" || account.companyEntityId !== null
      : account.kind !== "company" || !company?.isActive)
  ) {
    throw new ConflictException(
      isPublicCash ? "公共现金账户尚未核对登记，请先在「资金账户」完成登记" : "所选公司资金账户不存在或已停用"
    );
  }

  await tx.$queryRaw(
    Prisma.sql`SELECT id FROM public."RegisteredFundAccount" WHERE id = ${account.id} FOR UPDATE`
  );
  const authority = await assertPaymentExecutionAuthority(tx, {
    actorUserId: input.actorUserId,
    accountKind: isPublicCash ? "public_cash" : "company",
    accountId: account.id,
    directorProxyReason: input.directorProxyReason,
    globalRoles: input.actorGlobalRoles ?? (input.actorRoles as readonly RoleKey[]),
    effectiveRoles: input.actorRoles as readonly RoleKey[]
  });

  const latest = await tx.fundAccountBalanceRegistration.findFirst({
    where: { accountId: account.id },
    orderBy: { version: "desc" },
    select: { version: true, status: true }
  });
  if (!latest) {
    throw new ConflictException("资金账户尚未完成期初余额登记，请先在「资金账户」登记期初");
  }
  if (openingTreatment === "not_included" && latest.status === "pending_review") {
    throw new ConflictException("该资金账户存在待复核的余额更正，请先完成复核后再放款");
  }

  const current = await tx.fundAccountBalanceRegistration.findFirst({
    where: { accountId: account.id, status: "confirmed" },
    orderBy: { version: "desc" },
    include: { sources: true }
  });
  if (!current || current.id !== input.funding.expectedRegistrationId) {
    throw new ConflictException("资金账户余额版本已变化，请刷新页面核对最新余额后重试");
  }
  const paidDay = chinaDateOnly(input.paidAt);
  if (openingTreatment === "included_in_opening") {
    if (paidDay > current.asOfDate) {
      throw new ConflictException("放款日期晚于已核对余额基准日，尚未含在当前核对余额内，请改按核对后实付放款登记");
    }
    return {
      fundingChannel: isPublicCash ? "public_cash" : "company",
      accountId: account.id,
      companyEntityId: isPublicCash ? null : company!.id,
      accountName: isPublicCash ? "公共现金" : company!.name,
      registrationId: null,
      previousRegistrationId: current.id,
      openingTreatment: "included_in_opening",
      openingReason,
      openingEvidence,
      authority
    };
  }
  if (current.balanceYuan === null) {
    throw new ConflictException("所选资金账户余额待核对，暂不能扣减余额放款");
  }
  if (paidDay < current.asOfDate) {
    throw new ConflictException("放款日期早于已核对余额基准日（期初已含的历史支出不再重复扣减），请改选「已含在当前核对余额内」");
  }

  const available = await availableRegisteredBalance(tx, current);
  const amountYuan = new RegisteredBalanceDecimal(input.amountCents.toString()).div(100);
  if (
    available.balanceYuan === null ||
    available.balanceYuan.lt(amountYuan) ||
    available.heldTransferAllocations.some((hold) => hold.candidateSourceIds.length !== 1)
  ) {
    throw new ConflictException("所选资金账户可用余额不足或存在待核对占用");
  }

  if (autoAllocate) {
    const planned = planAccountSourceAllocations({
      available,
      amountCents: input.amountCents,
      context: {
        accountKind: isPublicCash ? "public_cash" : "company",
        payerCompanyId: isPublicCash ? null : company!.id,
        isCrossCompanyProxy: false,
        projectId: input.projectId
      }
    });
    lines = planned.allocations.map((line) => ({
      sourceBatchId: line.sourceBatchId,
      amountCents: BigInt(line.amountCents!)
    }));
  }

  const debitBySource = new Map(
    lines.map((line) => [
      line.sourceBatchId,
      new RegisteredBalanceDecimal(line.amountCents.toString()).div(100)
    ])
  );
  if (!autoAllocate) {
    for (const [sourceBatchId, debitAmount] of debitBySource) {
      const source = available.sources.find((item) => item.id === sourceBatchId);
      const eligible = Boolean(
        source &&
          (source.projectStatus === "project" ||
            source.projectStatus === "pending" ||
            source.projectStatus === "company_daily")
      );
      if (
        !source ||
        !eligible ||
        source.amountYuan.lt(debitAmount) ||
        available.pendingAllocations.some((pending) =>
          pending.candidateSourceIds.includes(sourceBatchId)
        )
      ) {
        throw new ConflictException(
          "所选资金来源余额不足或存在待核对占用，请刷新资金来源后重试"
        );
      }
    }
  }

  await tx.registeredFundAccount.update({
    where: { id: account.id },
    data: { writeRevision: { increment: 1 } }
  });

  const regId = randomUUID();
  const payloadFingerprint = createHash("sha256")
    .update(
      JSON.stringify([
        "employee_loan_disbursement",
        input.claimId,
        account.id,
        current.id,
        input.amountCents.toString(),
        input.paidAt.toISOString(),
        input.actorUserId,
        lines.map((line) => [line.sourceBatchId, line.amountCents.toString()])
      ])
    )
    .digest("hex");

  const registration = await tx.fundAccountBalanceRegistration.create({
    data: {
      id: regId,
      kind: "employee_loan_disbursement",
      status: "confirmed",
      accountId: account.id,
      previousRegistrationId: current.id,
      version: latest.version + 1,
      balanceYuan: new RegisteredBalanceDecimal(current.balanceYuan.toFixed(4)).minus(amountYuan),
      coveredExecutionIds: current.coveredExecutionIds,
      asOfDate: current.asOfDate,
      evidenceReference: input.claimCode,
      reconciliationNote: `员工暂支备用金放款扣减（${input.claimCode}）`,
      reason: `员工暂支放款 ${input.claimCode}`,
      idempotencyKey: `employee-loan-disbursement:${regId}`,
      payloadFingerprint,
      createdByUserId: input.actorUserId,
      confirmedByUserId: input.actorUserId,
      confirmedAt: new Date()
    }
  });

  const sourceBatchIdMap = new Map<string, string>();
  const nextSourceBatches = current.sources.map((source) => {
    const nextBatchId = randomUUID();
    sourceBatchIdMap.set(source.id, nextBatchId);
    return {
      id: nextBatchId,
      registrationId: registration.id,
      lineNo: source.lineNo,
      previousSourceBatchId: source.id,
      sourceStatus: source.sourceStatus,
      sourceName: source.sourceName,
      projectStatus: source.projectStatus,
      projectId: source.projectId,
      amountYuan: new RegisteredBalanceDecimal(source.amountYuan.toFixed(4)).minus(
        debitBySource.get(source.id) ?? 0
      )
    };
  });
  await tx.fundAccountSourceBatch.createMany({
    data: nextSourceBatches
  });

  return {
    fundingChannel: isPublicCash ? "public_cash" : "company",
    accountId: account.id,
    companyEntityId: isPublicCash ? null : company!.id,
    accountName: isPublicCash ? "公共现金" : company!.name,
    registrationId: registration.id,
    previousRegistrationId: null,
    openingTreatment: "not_included",
    openingReason: null,
    openingEvidence: null,
    authority,
    sourceBatchIdMap,
    allocatedSourceBatchIds: lines.map((line) => line.sourceBatchId)
  };
}

/**
 * 员工退还暂支余款一步收款登记：原子加回实际收款的「资金账户」余额与来源批次。
 * 允许跨渠道退回（按实际收款账户入账）：
 * - 退现金（public_cash）：仅当前具名公共现金保管人（综合部主管）登记；
 * - 退公司账户（company:*）：财务/出纳（finance_staff）或财务主管（finance_director）登记。
 */
export async function creditFundAccountForLoanRepayment(
  tx: Prisma.TransactionClient,
  input: {
    claimId: string;
    claimCode: string;
    repaymentId: string;
    projectId: string | null;
    accountScopeKey: string;
    expectedRegistrationId: string;
    amountCents: bigint;
    repaidAt: Date;
    actorUserId: string;
    actorRoles: readonly string[];
  }
): Promise<CreditLoanRepaymentResult> {
  if (input.amountCents <= 0n) {
    throw new BadRequestException("退还金额必须大于零");
  }
  const scopeKey = input.accountScopeKey.trim();
  const isPublicCash = scopeKey === "public_cash";
  if (!isPublicCash && !scopeKey.startsWith("company:")) {
    throw new BadRequestException("请选择有效的收款资金账户（公共现金或公司账户）");
  }

  const account = await tx.registeredFundAccount.findUnique({
    where: { scopeKey },
    include: { company: true }
  });
  const company = account?.company ?? null;
  if (
    !account ||
    (isPublicCash
      ? account.kind !== "public_cash" || account.companyEntityId !== null
      : account.kind !== "company" || !company?.isActive)
  ) {
    throw new ConflictException(
      isPublicCash ? "公共现金账户尚未核对登记，请先在「资金账户」完成登记" : "所选收款公司账户不存在或已停用"
    );
  }

  await tx.$queryRaw(
    Prisma.sql`SELECT id FROM public."RegisteredFundAccount" WHERE id = ${account.id} FOR UPDATE`
  );
  if (isPublicCash) {
    if (
      !input.actorRoles.includes("comprehensive_director") ||
      (await currentPublicCashCustodian(tx, account.id)) !== input.actorUserId
    ) {
      throw new ForbiddenException("现金退回只能由当前具名公共现金保管人（综合部主管）登记收款");
    }
  } else if (
    !input.actorRoles.includes("finance_staff") &&
    !input.actorRoles.includes("finance_director")
  ) {
    throw new ForbiddenException("退回公司账户只能由财务/出纳或财务主管登记收款");
  }

  const latest = await tx.fundAccountBalanceRegistration.findFirst({
    where: { accountId: account.id },
    orderBy: { version: "desc" },
    select: { version: true, status: true }
  });
  if (!latest) {
    throw new ConflictException("收款资金账户尚未完成期初余额登记，请先在「资金账户」登记期初");
  }
  if (latest.status === "pending_review") {
    throw new ConflictException("该资金账户存在待复核的余额更正，请先完成复核后再登记收款");
  }

  const current = await tx.fundAccountBalanceRegistration.findFirst({
    where: { accountId: account.id, status: "confirmed" },
    orderBy: { version: "desc" },
    include: { sources: true }
  });
  if (!current || current.id !== input.expectedRegistrationId) {
    throw new ConflictException("资金账户余额版本已变化，请刷新页面核对最新余额后重试");
  }
  if (current.balanceYuan === null) {
    throw new ConflictException("收款资金账户余额待核对，暂不能登记余款退回");
  }
  if (chinaDateOnly(input.repaidAt) <= current.asOfDate) {
    throw new ConflictException("退还日期不晚于已核对余额基准日（期初已含的历史收款不再重复入账），请核对日期");
  }

  const amountYuan = new RegisteredBalanceDecimal(input.amountCents.toString()).div(100);
  await tx.registeredFundAccount.update({
    where: { id: account.id },
    data: { writeRevision: { increment: 1 } }
  });

  const regId = randomUUID();
  const payloadFingerprint = createHash("sha256")
    .update(
      JSON.stringify([
        "employee_loan_repayment",
        input.claimId,
        input.repaymentId,
        account.id,
        current.id,
        input.amountCents.toString(),
        input.repaidAt.toISOString(),
        input.actorUserId
      ])
    )
    .digest("hex");

  const registration = await tx.fundAccountBalanceRegistration.create({
    data: {
      id: regId,
      kind: "employee_loan_repayment",
      status: "confirmed",
      accountId: account.id,
      previousRegistrationId: current.id,
      version: latest.version + 1,
      balanceYuan: new RegisteredBalanceDecimal(current.balanceYuan.toFixed(4)).plus(amountYuan),
      coveredExecutionIds: current.coveredExecutionIds,
      asOfDate: current.asOfDate,
      evidenceReference: input.claimCode,
      reconciliationNote: `员工暂支余款退回入账（${input.claimCode}）`,
      reason: `员工暂支余款退回 ${input.claimCode}`,
      idempotencyKey: `employee-loan-repayment:${input.repaymentId}`,
      payloadFingerprint,
      createdByUserId: input.actorUserId,
      confirmedByUserId: input.actorUserId,
      confirmedAt: new Date()
    }
  });

  const maxLineNo = current.sources.reduce((max, source) => Math.max(max, source.lineNo), 0);
  const nextSources = [
    ...current.sources.map((source) => ({
      registrationId: registration.id,
      lineNo: source.lineNo,
      previousSourceBatchId: source.id,
      sourceStatus: source.sourceStatus,
      sourceName: source.sourceName,
      projectStatus: source.projectStatus,
      projectId: source.projectId,
      amountYuan: source.amountYuan
    })),
    {
      registrationId: registration.id,
      lineNo: maxLineNo + 1,
      previousSourceBatchId: null,
      sourceStatus: "known",
      sourceName: `员工暂支退回（${input.claimCode}）`,
      projectStatus: input.projectId
        ? "project"
        : isPublicCash
          ? "pending"
          : "company_daily",
      projectId: input.projectId,
      amountYuan
    }
  ];

  await tx.fundAccountSourceBatch.createMany({ data: nextSources });

  return {
    fundingChannel: isPublicCash ? "public_cash" : "company",
    accountId: account.id,
    companyEntityId: isPublicCash ? null : company!.id,
    accountName: isPublicCash ? "公共现金" : company!.name,
    registrationId: registration.id
  };
}

/**
 * 财务主管冲销误登的余款退回记录时，同步扣回原收款资金账户余额。
 */
export async function debitFundAccountForLoanRepaymentReversal(
  tx: Prisma.TransactionClient,
  input: {
    claimCode: string;
    repaymentId: string;
    accountId: string;
    projectId: string | null;
    amountCents: bigint;
    reason: string;
    actorUserId: string;
  }
): Promise<{ registrationId: string }> {
  const account = await tx.registeredFundAccount.findUnique({
    where: { id: input.accountId },
    select: { id: true, kind: true }
  });
  if (!account) {
    throw new ConflictException("原收款资金账户不存在，不能自动扣回余额");
  }
  await tx.$queryRaw(
    Prisma.sql`SELECT id FROM public."RegisteredFundAccount" WHERE id = ${account.id} FOR UPDATE`
  );
  const latest = await tx.fundAccountBalanceRegistration.findFirst({
    where: { accountId: account.id },
    orderBy: { version: "desc" },
    select: { version: true, status: true }
  });
  if (!latest || latest.status === "pending_review") {
    throw new ConflictException("原收款资金账户存在待复核余额更正，请先完成复核后再冲销");
  }
  const current = await tx.fundAccountBalanceRegistration.findFirst({
    where: { accountId: account.id, status: "confirmed" },
    orderBy: { version: "desc" },
    include: { sources: true }
  });
  if (!current || current.balanceYuan === null) {
    throw new ConflictException("原收款资金账户余额待核对，暂不能冲销");
  }

  const amountYuan = new RegisteredBalanceDecimal(input.amountCents.toString()).div(100);
  const available = await availableRegisteredBalance(tx, current);
  if (available.balanceYuan === null || available.balanceYuan.lt(amountYuan)) {
    throw new ConflictException("原收款资金账户当前可用余额不足，无法冲销该笔退还记录");
  }

  const expectedTag = `员工暂支退回（${input.claimCode}）`;
  const lines = current.sources.map((source) => ({
    registrationId: "",
    lineNo: source.lineNo,
    previousSourceBatchId: source.id,
    sourceStatus: source.sourceStatus,
    sourceName: source.sourceName,
    projectStatus: source.projectStatus,
    projectId: source.projectId,
    amountYuan: new RegisteredBalanceDecimal(source.amountYuan.toFixed(4))
  }));

  // Prefer the matching repayment batch first, then matching project/pool batches.
  // Never deduct a repayment reversal from an unrelated project's earmarked funds.
  const eligible = (line: (typeof lines)[number]) =>
    line.sourceName === expectedTag ||
    (input.projectId
      ? (line.projectStatus === "project" && line.projectId === input.projectId) ||
        line.projectStatus === "pending" ||
        line.projectStatus === "company_daily"
      : line.projectStatus === "pending" || line.projectStatus === "company_daily");

  const orderedIndices = lines
    .map((line, index) => ({
      index,
      eligible: eligible(line),
      priority:
        line.sourceName === expectedTag
          ? 0
          : input.projectId && line.projectStatus === "project" && line.projectId === input.projectId
            ? 1
            : 2
    }))
    .filter((item) => item.eligible)
    .sort((a, b) => a.priority - b.priority || b.index - a.index)
    .map((item) => item.index);

  let remaining = amountYuan;
  for (const index of orderedIndices) {
    if (remaining.lte(0)) break;
    const line = lines[index]!;
    const sourceId = line.previousSourceBatchId;
    if (
      available.pendingAllocations.some((allocation) =>
        allocation.candidateSourceIds.includes(sourceId)
      ) ||
      available.heldTransferAllocations.some(
        (hold) =>
          hold.candidateSourceIds.length !== 1 &&
          (hold.candidateSourceIds.length === 0 || hold.candidateSourceIds.includes(sourceId))
      )
    ) {
      continue;
    }
    const availableYuan = available.sources.find((source) => source.id === sourceId)?.amountYuan;
    if (!availableYuan || availableYuan.lte(0)) continue;
    const take = availableYuan.lt(remaining) ? availableYuan : remaining;
    line.amountYuan = line.amountYuan.minus(take);
    remaining = remaining.minus(take);
  }
  if (remaining.gt(0)) {
    throw new ConflictException("原收款资金账户的可用来源余额已被占用，无法完成冲销扣回");
  }

  await tx.registeredFundAccount.update({
    where: { id: account.id },
    data: { writeRevision: { increment: 1 } }
  });

  const regId = randomUUID();
  const payloadFingerprint = createHash("sha256")
    .update(
      JSON.stringify([
        "employee_loan_repayment_reversal",
        input.repaymentId,
        account.id,
        current.id,
        input.amountCents.toString(),
        input.reason,
        input.actorUserId
      ])
    )
    .digest("hex");

  const registration = await tx.fundAccountBalanceRegistration.create({
    data: {
      id: regId,
      kind: "employee_loan_repayment_reversal",
      status: "confirmed",
      accountId: account.id,
      previousRegistrationId: current.id,
      version: latest.version + 1,
      balanceYuan: new RegisteredBalanceDecimal(current.balanceYuan.toFixed(4)).minus(amountYuan),
      coveredExecutionIds: current.coveredExecutionIds,
      asOfDate: current.asOfDate,
      evidenceReference: input.claimCode,
      reconciliationNote: `员工暂支退回记录冲销扣回（${input.claimCode}）`,
      reason: `冲销暂支退回：${input.reason}`,
      idempotencyKey: `employee-loan-repayment-reversal:${input.repaymentId}`,
      payloadFingerprint,
      createdByUserId: input.actorUserId,
      confirmedByUserId: input.actorUserId,
      confirmedAt: new Date()
    }
  });

  await tx.fundAccountSourceBatch.createMany({
    data: lines.map((line) => ({
      ...line,
      registrationId: registration.id
    }))
  });

  return { registrationId: registration.id };
}
