import {
  buildContributorKey,
  normalizeBusinessAmount,
  normalizeContributorName,
  requiredPastChinaDate,
  sumBusinessAmounts,
  type PrincipalContributorKind,
  type RoleKey
} from "@jiangkong/shared-domain";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  FUND_RECEIPT_READ_ROLES,
  FUND_RECEIPT_STATUS_LABELS,
  FUND_RECEIPT_WRITE_ROLES
} from "./fund-receipt-opening-policy";
import {
  POST_OPENING_CORRECTION_BLOCKED_MESSAGE,
  findDescendantSourceBatchIds,
  type AvailableBalanceSnapshot,
  type ConfirmedRegistrationSnapshot,
  type LineageBatchEdge
} from "./fund-source-batch-occupancy";
import type {
  PrincipalRepaymentBackfillSourceAllocationDto,
  PrincipalRepaymentBackfillStatus,
  PrincipalRepaymentOpeningTreatment,
  PrincipalRepaymentPaymentChannel
} from "./principal-repayment-backfill.dto";

export const PRINCIPAL_REPAYMENT_READ_ROLES: readonly RoleKey[] = FUND_RECEIPT_READ_ROLES;
export const PRINCIPAL_REPAYMENT_WRITE_ROLES: readonly RoleKey[] = FUND_RECEIPT_WRITE_ROLES;

export const PRINCIPAL_REPAYMENT_STATUS_LABELS: Readonly<
  Record<PrincipalRepaymentBackfillStatus, string>
> = FUND_RECEIPT_STATUS_LABELS;

export const PRINCIPAL_REPAYMENT_CHANNEL_LABELS: Readonly<
  Record<PrincipalRepaymentPaymentChannel, string>
> = {
  public_cash: "公共现金",
  company: "我方公司对公户",
  external_channel: "非系统登记渠道 / 外部付款"
};

export const PRINCIPAL_REPAYMENT_OPENING_TREATMENT_LABELS: Readonly<
  Record<PrincipalRepaymentOpeningTreatment, string>
> = {
  post_opening_deduct: "核对后实付（扣减当前余额）",
  included_in_opening: "已含当前核对余额 / 历史外部付款（不动系统余额）"
};

export interface NormalizedPrincipalAllocationLine {
  sourceBatchId: string;
  amountYuan: string;
}

export interface NormalizedThirdPartyPayee {
  thirdPartyPayeeEnabled: boolean;
  actualPayeeName: string | null;
  thirdPartyPayeeBasis: string | null;
}

export interface NormalizedContributorSelection {
  contributorKind: PrincipalContributorKind;
  contributorId: string | null;
  contributorName: string | null;
  directContributorKey: string | null;
}

export interface PrincipalBackfillCreateGovernanceDecision {
  directConfirm: boolean;
  requiresPassword: boolean;
  actorTrack: "custodian" | "finance_director" | "finance_staff";
}

export interface PrincipalBackfillConfirmGovernanceDecision {
  requiresPassword: boolean;
}

export type PrincipalBackfillReversalEvaluation =
  | {
      reversible: true;
      blockedReason: null;
      restoreCreditsByBatchId: Map<string, string>;
    }
  | {
      reversible: false;
      blockedReason: string;
      restoreCreditsByBatchId: null;
    };

export function normalizePositivePrincipalAmountYuan(
  raw: string,
  label = "归还金额"
): string {
  let normalized: string | null = null;
  try {
    normalized = normalizeBusinessAmount(typeof raw === "string" ? raw.trim() : raw);
  } catch {
    throw new BadRequestException(`${label}请填写有效正数，最多保留四位小数`);
  }
  if (!normalized || normalized === "0.0000") {
    throw new BadRequestException(`${label}必须大于零`);
  }
  return normalized;
}

export function normalizePrincipalSourceAllocations(
  allocations: readonly PrincipalRepaymentBackfillSourceAllocationDto[] | undefined,
  expectedAmountYuan: string
): NormalizedPrincipalAllocationLine[] {
  if (!allocations?.length) {
    throw new BadRequestException("核对后实付扣减余额时，必须逐笔明确扣减的资金来源批次及金额");
  }
  const lines = allocations
    .map((line) => ({
      sourceBatchId: line.sourceBatchId.trim(),
      amountYuan: normalizePositivePrincipalAmountYuan(line.amountYuan, "来源分摊金额")
    }))
    .sort((a, b) => (a.sourceBatchId < b.sourceBatchId ? -1 : a.sourceBatchId > b.sourceBatchId ? 1 : 0));

  if (lines.some((line) => !line.sourceBatchId)) {
    throw new BadRequestException("请选择有效的资金来源批次");
  }
  if (new Set(lines.map((line) => line.sourceBatchId)).size !== lines.length) {
    throw new BadRequestException("资金来源分摊不能重复选择同一批次");
  }
  if (sumBusinessAmounts(lines.map((line) => line.amountYuan)) !== expectedAmountYuan) {
    throw new BadRequestException("资金来源分摊合计必须严格等于归还金额");
  }
  return lines;
}

export function normalizeThirdPartyPayeeFields(params: {
  thirdPartyPayeeEnabled: boolean;
  actualPayeeName?: string | null;
  thirdPartyPayeeBasis?: string | null;
}): NormalizedThirdPartyPayee {
  const actualPayeeName = params.actualPayeeName?.trim() || null;
  const thirdPartyPayeeBasis = params.thirdPartyPayeeBasis?.trim() || null;

  if (!params.thirdPartyPayeeEnabled) {
    if (actualPayeeName || thirdPartyPayeeBasis) {
      throw new BadRequestException("未勾选原出资方指定第三方代收时，请勿填写实际收款方或代收依据");
    }
    return {
      thirdPartyPayeeEnabled: false,
      actualPayeeName: null,
      thirdPartyPayeeBasis: null
    };
  }

  if (!actualPayeeName) {
    throw new BadRequestException("勾选原出资方指定第三方代收时，必须填写实际收款方名称");
  }
  if (!thirdPartyPayeeBasis) {
    throw new BadRequestException("勾选原出资方指定第三方代收时，必须填写第三方代收依据");
  }

  return {
    thirdPartyPayeeEnabled: true,
    actualPayeeName,
    thirdPartyPayeeBasis
  };
}

export function normalizeContributorSelection(params: {
  contributorKind: string;
  contributorId?: string | null;
  contributorName?: string | null;
}): NormalizedContributorSelection {
  if (params.contributorKind === "unknown") {
    throw new BadRequestException("已归还本金补录必须明确原出资方，不允许选择「出资方待核对」");
  }

  const contributorId = params.contributorId?.trim() || null;
  const contributorName = normalizeContributorName(params.contributorName) || null;

  switch (params.contributorKind) {
    case "company":
    case "construction_enterprise":
      if (!contributorId || contributorName) {
        throw new BadRequestException("请从资料列表中选择原出资单位");
      }
      return {
        contributorKind: params.contributorKind,
        contributorId,
        contributorName: null,
        directContributorKey: buildContributorKey({
          contributorKind: params.contributorKind,
          contributorId
        })
      };
    case "person":
    case "other":
      if (contributorId || !contributorName) {
        throw new BadRequestException("请填写原出资方姓名或名称");
      }
      return {
        contributorKind: params.contributorKind,
        contributorId: null,
        contributorName,
        directContributorKey: buildContributorKey({
          contributorKind: params.contributorKind,
          contributorName
        })
      };
    default:
      throw new BadRequestException("请选择有效的原出资方类型");
  }
}

export function validatePrincipalBackfillChannelAndDatePolicy(params: {
  paymentChannel: PrincipalRepaymentPaymentChannel;
  openingTreatment: PrincipalRepaymentOpeningTreatment;
  paidOn: string;
  scopeKey?: string | null;
  externalChannelLabel?: string | null;
  expectedRegistrationId?: string | null;
  sourceAllocations?: readonly PrincipalRepaymentBackfillSourceAllocationDto[];
  amountYuan: string;
  systemAccountKind?: "public_cash" | "company" | null;
  anchorAsOfDate?: string | null;
  currentBalanceKnown?: boolean;
  hasPendingCorrection?: boolean;
  isResubmit?: boolean;
  previousOpeningTreatment?: PrincipalRepaymentOpeningTreatment;
  now?: Date;
}): {
  scopeKey: string | null;
  externalChannelLabel: string | null;
  expectedRegistrationId: string | null;
  normalizedAllocations: NormalizedPrincipalAllocationLine[];
} {
  try {
    requiredPastChinaDate(params.paidOn, "实际付款日期", params.now);
  } catch (error) {
    throw new BadRequestException(
      error instanceof Error ? error.message : "请填写真实的实际付款日期"
    );
  }

  const scopeKey = params.scopeKey?.trim() || null;
  const externalChannelLabel = params.externalChannelLabel?.trim() || null;
  const expectedRegistrationId = params.expectedRegistrationId?.trim() || null;

  if (params.paymentChannel === "external_channel") {
    if (scopeKey) {
      throw new BadRequestException("选择非系统登记渠道时，不能同时指定系统资金账户");
    }
    if (!externalChannelLabel) {
      throw new BadRequestException("选择非系统登记渠道（历史外部付款）时，必须填写渠道说明");
    }
    if (params.openingTreatment !== "included_in_opening") {
      throw new BadRequestException("非系统登记渠道（历史外部付款）不动系统账户余额，口径必须为「已含当前核对余额 / 外部付款」");
    }
    if (params.isResubmit && params.previousOpeningTreatment !== "included_in_opening") {
      throw new BadRequestException("原待复核单据为核对后扣余额实付，不可改为非系统外部付款；请先「作废放弃」再另起新单");
    }
    if (expectedRegistrationId) {
      throw new BadRequestException("非系统登记渠道不需要核对系统账户余额版本");
    }
    if (params.sourceAllocations?.length) {
      throw new BadRequestException("非系统登记渠道不扣减系统资金来源批次");
    }
    return {
      scopeKey: null,
      externalChannelLabel,
      expectedRegistrationId: null,
      normalizedAllocations: []
    };
  }

  // System account channels: public_cash or company
  if (!scopeKey) {
    throw new BadRequestException("请选择实际付款的系统资金账户");
  }
  if (externalChannelLabel) {
    throw new BadRequestException("选择系统资金账户付款时，请勿填写外部渠道说明");
  }
  if (!params.systemAccountKind || params.systemAccountKind !== params.paymentChannel) {
    throw new BadRequestException("所选资金账户类型与付款渠道不一致，请刷新后重选");
  }
  if (!params.anchorAsOfDate) {
    throw new ConflictException("所选资金账户尚未完成期初余额核对登记，请先登记核对余额后再办理");
  }

  if (params.isResubmit) {
    if (!params.previousOpeningTreatment) {
      throw new BadRequestException("缺少原单据余额归属口径");
    }
    if (params.openingTreatment !== params.previousOpeningTreatment) {
      throw new BadRequestException(
        "被退回的补录单重提时不可切换「是否扣减当前余额」口径；若口径有误，请先「作废放弃」再另起新单"
      );
    }
    if (params.previousOpeningTreatment === "included_in_opening") {
      if (params.paidOn > params.anchorAsOfDate) {
        throw new BadRequestException(
          `实际付款日期（${params.paidOn}）晚于该账户最新核对日期（${params.anchorAsOfDate}），不能按不动余额重提；请先「作废放弃」再另起新单`
        );
      }
      if (params.sourceAllocations?.length) {
        throw new BadRequestException("不动余额的历史补录不可填写资金来源扣减分摊");
      }
      return {
        scopeKey,
        externalChannelLabel: null,
        expectedRegistrationId: null,
        normalizedAllocations: []
      };
    }

    // Resubmit of post_opening_deduct (only possible for company channel)
    if (params.paymentChannel !== "company") {
      throw new ForbiddenException("被退回的核对后扣余额补录仅支持我方公司对公户流程");
    }
    if (!params.currentBalanceKnown) {
      throw new ConflictException("账户余额待核对（未知），暂不可按核对后扣余额重提");
    }
    if (params.hasPendingCorrection) {
      throw new ConflictException("该资金账户存在待复核的余额核对更正，请先完成复核后再重提");
    }
    if (params.paidOn < params.anchorAsOfDate) {
      throw new BadRequestException(
        `实际付款日期（${params.paidOn}）早于该账户最新核对日期（${params.anchorAsOfDate}），不能按核对后扣余额重提；请先「作废放弃」再另起新单`
      );
    }
    if (!expectedRegistrationId) {
      throw new BadRequestException("核对后扣余额补录重提必须核对最新余额登记版本");
    }
    return {
      scopeKey,
      externalChannelLabel: null,
      expectedRegistrationId,
      normalizedAllocations: normalizePrincipalSourceAllocations(
        params.sourceAllocations,
        params.amountYuan
      )
    };
  }

  // Create path
  if (params.openingTreatment === "post_opening_deduct") {
    if (!params.currentBalanceKnown) {
      throw new ConflictException(
        "账户余额待核对（未知），暂不可办理核对后扣减当前余额；若属于核对基准日及之前的历史付款，请选择「已含当前核对余额」"
      );
    }
    if (params.hasPendingCorrection) {
      throw new ConflictException("该资金账户存在待复核的余额核对更正，请先完成复核后再扣减余额");
    }
    if (params.paidOn < params.anchorAsOfDate) {
      throw new BadRequestException(
        `实际付款日期（${params.paidOn}）早于该账户最近余额核对日期（${params.anchorAsOfDate}），该笔付款应已包含在当前核对余额内，请选择「已含当前核对余额（不动余额）」`
      );
    }
    if (!expectedRegistrationId) {
      throw new BadRequestException("核对后扣减余额实付必须核对最新余额登记版本");
    }
    return {
      scopeKey,
      externalChannelLabel: null,
      expectedRegistrationId,
      normalizedAllocations: normalizePrincipalSourceAllocations(
        params.sourceAllocations,
        params.amountYuan
      )
    };
  }

  // Create included_in_opening on system account
  if (params.paidOn > params.anchorAsOfDate) {
    throw new BadRequestException(
      `实际付款日期（${params.paidOn}）晚于该账户最近余额核对日期（${params.anchorAsOfDate}），该笔付款尚未含在当前核对余额内，请选择「核对后实付（扣减当前余额）」`
    );
  }
  if (params.sourceAllocations?.length) {
    throw new BadRequestException("已含当前核对余额的历史付款补录不可扣减资金来源批次");
  }

  return {
    scopeKey,
    externalChannelLabel: null,
    expectedRegistrationId: null,
    normalizedAllocations: []
  };
}

export function resolvePrincipalBackfillCreateGovernance(params: {
  paymentChannel: PrincipalRepaymentPaymentChannel;
  openingTreatment: PrincipalRepaymentOpeningTreatment;
  roles: readonly RoleKey[];
  isCustodian: boolean;
}): PrincipalBackfillCreateGovernanceDecision {
  const isFinanceDirector = params.roles.includes("finance_director");
  const isFinanceStaff = params.roles.includes("finance_staff");

  if (params.paymentChannel === "public_cash") {
    if (params.openingTreatment === "post_opening_deduct") {
      if (!params.isCustodian) {
        throw new ForbiddenException(
          "公共现金核对日后扣减余额的已归还本金补录，仅限当前具名在任公共现金保管人（综合部主管）本人办理"
        );
      }
      return { directConfirm: true, requiresPassword: true, actorTrack: "custodian" };
    }

    if (params.isCustodian) {
      return { directConfirm: true, requiresPassword: true, actorTrack: "custodian" };
    }
    if (isFinanceDirector) {
      return { directConfirm: true, requiresPassword: true, actorTrack: "finance_director" };
    }
    if (isFinanceStaff) {
      return { directConfirm: false, requiresPassword: false, actorTrack: "finance_staff" };
    }
    throw new ForbiddenException(
      "公共现金历史已归还本金补录仅限当前在任公共现金保管人（综合部主管）、出纳或财务主管办理"
    );
  }

  // company or external_channel
  if (isFinanceDirector) {
    return { directConfirm: true, requiresPassword: true, actorTrack: "finance_director" };
  }
  if (isFinanceStaff) {
    return { directConfirm: false, requiresPassword: false, actorTrack: "finance_staff" };
  }

  throw new ForbiddenException(
    params.paymentChannel === "external_channel"
      ? "非系统外部渠道已归还本金补录仅限出纳或财务主管办理"
      : "公司对公户已归还本金补录仅限出纳或财务主管办理"
  );
}

export function allowedPrincipalBackfillOptionsForAccount(params: {
  accountKind: "public_cash" | "company";
  roles: readonly RoleKey[];
  isCustodian: boolean;
  currentBalanceKnown: boolean;
  hasPendingCorrection: boolean;
}): {
  allowedOpeningTreatments: PrincipalRepaymentOpeningTreatment[];
  canDeductPostOpening: boolean;
  canRecordHistorical: boolean;
  directConfirmForPostOpening: boolean;
  directConfirmForHistorical: boolean;
  requiresPasswordForPostOpening: boolean;
  requiresPasswordForHistorical: boolean;
} {
  const isFinanceDirector = params.roles.includes("finance_director");
  const isFinanceStaff = params.roles.includes("finance_staff");

  const canRolePostOpening =
    params.accountKind === "public_cash"
      ? params.isCustodian
      : isFinanceDirector || isFinanceStaff;
  const canRoleHistorical =
    params.accountKind === "public_cash"
      ? params.isCustodian || isFinanceDirector || isFinanceStaff
      : isFinanceDirector || isFinanceStaff;

  const canDeductPostOpening =
    canRolePostOpening && params.currentBalanceKnown && !params.hasPendingCorrection;
  const canRecordHistorical = canRoleHistorical;

  const allowedOpeningTreatments: PrincipalRepaymentOpeningTreatment[] = [];
  if (canDeductPostOpening) allowedOpeningTreatments.push("post_opening_deduct");
  if (canRecordHistorical) allowedOpeningTreatments.push("included_in_opening");

  const directConfirmForPostOpening =
    params.accountKind === "public_cash" ? params.isCustodian : isFinanceDirector;
  const directConfirmForHistorical =
    params.accountKind === "public_cash"
      ? params.isCustodian || isFinanceDirector
      : isFinanceDirector;

  return {
    allowedOpeningTreatments,
    canDeductPostOpening,
    canRecordHistorical,
    directConfirmForPostOpening,
    directConfirmForHistorical,
    requiresPasswordForPostOpening: directConfirmForPostOpening,
    requiresPasswordForHistorical: directConfirmForHistorical
  };
}

export function allowedPrincipalBackfillExternalChannel(roles: readonly RoleKey[]): {
  allowed: boolean;
  directConfirm: boolean;
  requiresPassword: boolean;
} {
  const isFinanceDirector = roles.includes("finance_director");
  const isFinanceStaff = roles.includes("finance_staff");
  return {
    allowed: isFinanceDirector || isFinanceStaff,
    directConfirm: isFinanceDirector,
    requiresPassword: isFinanceDirector
  };
}

export function resolvePrincipalBackfillConfirmGovernance(params: {
  openingTreatment: PrincipalRepaymentOpeningTreatment;
  roles: readonly RoleKey[];
}): PrincipalBackfillConfirmGovernanceDecision {
  if (!params.roles.includes("finance_director")) {
    throw new ForbiddenException("只有财务主管可以复核确认待审的已归还本金补录单据");
  }
  return {
    requiresPassword: params.openingTreatment === "post_opening_deduct"
  };
}

export function canActorReversePrincipalBackfill(params: {
  paymentChannel: PrincipalRepaymentPaymentChannel;
  roles: readonly RoleKey[];
  isCustodian: boolean;
}): boolean {
  const isFinanceDirector = params.roles.includes("finance_director");
  if (params.paymentChannel === "public_cash") {
    return params.isCustodian || isFinanceDirector;
  }
  return isFinanceDirector;
}

export function assertPrincipalBackfillReversalAuthority(params: {
  paymentChannel: PrincipalRepaymentPaymentChannel;
  roles: readonly RoleKey[];
  isCustodian: boolean;
}): void {
  if (canActorReversePrincipalBackfill(params)) return;
  if (params.paymentChannel === "public_cash") {
    throw new ForbiddenException(
      "公共现金已归还本金补录仅允许当前在任公共现金保管人（综合部主管）或财务主管冲销作废"
    );
  }
  throw new ForbiddenException(
    params.paymentChannel === "external_channel"
      ? "非系统外部渠道已归还本金补录仅允许财务主管冲销作废"
      : "公司对公户已归还本金补录仅允许财务主管冲销作废"
  );
}

/**
 * Validates that a `post_opening_deduct` principal repayment backfill record can be
 * cleanly reversed:
 * 1. Account has a confirmed balance registration with known balance and no pending correction.
 * 2. No confirmed `correction` registration exists with `version > originRegistrationVersion`.
 * 3. Every originally debited `sourceBatchId` maps to a unique descendant batch in `currentConfirmed.sources`.
 */
export function evaluatePostOpeningPrincipalBackfillReversal(params: {
  currentConfirmed: ConfirmedRegistrationSnapshot | null;
  available: AvailableBalanceSnapshot | null;
  pendingReview: boolean;
  lineageBatches: readonly LineageBatchEdge[];
  originRegistrationVersion: number | null;
  maxConfirmedCorrectionVersion: number | null;
  allocations: readonly NormalizedPrincipalAllocationLine[];
}): PrincipalBackfillReversalEvaluation {
  const {
    currentConfirmed,
    available,
    pendingReview,
    lineageBatches,
    originRegistrationVersion,
    maxConfirmedCorrectionVersion,
    allocations
  } = params;

  if (
    pendingReview ||
    !currentConfirmed ||
    currentConfirmed.balanceYuan === null ||
    !available ||
    available.balanceYuan === null
  ) {
    return {
      reversible: false,
      blockedReason: "资金账户存在待复核余额更正或余额未核对，暂不可冲销回补",
      restoreCreditsByBatchId: null
    };
  }

  if (originRegistrationVersion === null) {
    return {
      reversible: false,
      blockedReason: "该笔扣余额补录缺少原余额登记版本，暂不可冲销",
      restoreCreditsByBatchId: null
    };
  }

  if (
    maxConfirmedCorrectionVersion !== null &&
    maxConfirmedCorrectionVersion > originRegistrationVersion
  ) {
    return {
      reversible: false,
      blockedReason: POST_OPENING_CORRECTION_BLOCKED_MESSAGE,
      restoreCreditsByBatchId: null
    };
  }

  if (!allocations.length) {
    return {
      reversible: false,
      blockedReason: "该笔扣余额补录缺少原资金来源分摊记录，无法自动冲销回补",
      restoreCreditsByBatchId: null
    };
  }

  const currentSourceIds = currentConfirmed.sources.map((source) => source.id);
  const restoreCredits = new Map<string, Prisma.Decimal>();

  for (const alloc of allocations) {
    const descendants = findDescendantSourceBatchIds(
      alloc.sourceBatchId,
      currentSourceIds,
      lineageBatches
    );
    if (descendants.length !== 1) {
      return {
        reversible: false,
        blockedReason: "该笔补录原扣减的资金来源批次已拆分或核对变更，无法自动精确回补，请通过余额核对更正处理",
        restoreCreditsByBatchId: null
      };
    }
    const targetBatchId = descendants[0]!;
    const prev = restoreCredits.get(targetBatchId) ?? new Prisma.Decimal(0);
    restoreCredits.set(targetBatchId, prev.plus(alloc.amountYuan));
  }

  const restoreCreditsByBatchId = new Map<string, string>();
  for (const [batchId, decimal] of restoreCredits.entries()) {
    restoreCreditsByBatchId.set(batchId, decimal.toFixed(4));
  }

  return {
    reversible: true,
    blockedReason: null,
    restoreCreditsByBatchId
  };
}
