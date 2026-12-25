import {
  buildOutboundLoanCounterpartyKey,
  normalizeBusinessAmount,
  normalizeContributorName,
  requiredPastChinaDate,
  sumBusinessAmounts,
  type OutboundLoanBorrowerKind,
  type OutboundLoanFundingChannel,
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
} from "../fund-account/fund-receipt-opening-policy";
import {
  POST_OPENING_CORRECTION_BLOCKED_MESSAGE,
  findDescendantSourceBatchIds,
  type AvailableBalanceSnapshot,
  type ConfirmedRegistrationSnapshot,
  type LineageBatchEdge
} from "../fund-account/fund-source-batch-occupancy";
import type { SixStateReviewStatus } from "../common/six-state-review-lifecycle";
import type {
  OutboundLoanAddOpeningTreatment,
  OutboundLoanDeductOpeningTreatment,
  OutboundLoanSourceAllocationDto,
  OutboundLoanStatus
} from "./outbound-loan.dto";

export const OUTBOUND_LOAN_BUSINESS_TYPE = "outbound_loan";
export const OUTBOUND_LOAN_APPROVAL_FLOW_TYPE = "outbound_loan.approve";
export const OUTBOUND_LOAN_REVIEW_ACTION = "outbound_loan.review";

/**
 * D11: Global read roles for the unified loan ledger and outbound loan lists.
 */
export const OUTBOUND_LOAN_LEDGER_READ_ROLES: readonly RoleKey[] = FUND_RECEIPT_READ_ROLES;

/**
 * D11: Global roles allowed to initiate approval-mode outbound loans
 * (either project-linked or company-level). `project_manager` is separately
 * allowed at project scope ONLY for projects they manage.
 */
export const OUTBOUND_LOAN_APPLY_GLOBAL_ROLES: readonly RoleKey[] = [
  "comprehensive_director",
  "comprehensive_staff",
  "finance_director",
  "finance_staff"
];

export const OUTBOUND_LOAN_BACKFILL_WRITE_ROLES: readonly RoleKey[] = FUND_RECEIPT_WRITE_ROLES;
export const OUTBOUND_LOAN_REPAYMENT_WRITE_ROLES: readonly RoleKey[] = FUND_RECEIPT_WRITE_ROLES;
export const OUTBOUND_LOAN_DISBURSE_ROLES: readonly RoleKey[] = FUND_RECEIPT_WRITE_ROLES;
export const OUTBOUND_LOAN_REVERSE_ROLES: readonly RoleKey[] = [
  "comprehensive_director",
  "finance_director"
];

export const OUTBOUND_LOAN_DUAL_TRACK_STATUS_LABELS: Readonly<
  Record<SixStateReviewStatus, string>
> = {
  draft: "草稿",
  ...FUND_RECEIPT_STATUS_LABELS
};

export const OUTBOUND_LOAN_STATUS_LABELS: Readonly<Record<OutboundLoanStatus, string>> = {
  draft: "草稿",
  abandoned: "已放弃",
  approval_pending: "审批中",
  rejected: "已驳回",
  withdrawn: "已撤回",
  approved_pending_disbursement: "已批待放款",
  partially_disbursed: "部分放款",
  disbursed: "已全部放款",
  ...FUND_RECEIPT_STATUS_LABELS
};

export const OUTBOUND_LOAN_CHANNEL_LABELS: Readonly<Record<OutboundLoanFundingChannel, string>> = {
  public_cash: "公共现金",
  company: "我方公司对公户",
  external_channel: "非系统登记渠道 / 历史外部"
};

export const OUTBOUND_LOAN_DEDUCT_TREATMENT_LABELS: Readonly<
  Record<OutboundLoanDeductOpeningTreatment, string>
> = {
  post_opening_deduct: "核对后实付（扣减当前余额）",
  included_in_opening: "已含当前核对余额 / 历史外部出款（不动系统余额）"
};

export const OUTBOUND_LOAN_ADD_TREATMENT_LABELS: Readonly<
  Record<OutboundLoanAddOpeningTreatment, string>
> = {
  post_opening_add: "核对后实收（增加当前余额）",
  included_in_opening: "已含当前核对余额 / 历史外部收回（不动系统余额）"
};

export interface NormalizedOutboundLoanAllocationLine {
  sourceBatchId: string;
  amountYuan: string;
}

export interface NormalizedBorrowerSelectionInput {
  borrowerKind: OutboundLoanBorrowerKind;
  borrowerBusinessPartyId: string | null;
  borrowerUserId: string | null;
  borrowerName: string | null;
}

export interface NormalizedThirdPartyPayer {
  thirdPartyPayerEnabled: boolean;
  actualPayerName: string | null;
  thirdPartyPayerBasis: string | null;
}

export interface OutboundLoanParallelDuty {
  name: string;
  protocolVersion: 1;
  executionMode: "parallel" | "serial";
  mode: "any";
  roleKeys: RoleKey[];
  approvedRoleKeys: RoleKey[];
  roleScopesByRole: Partial<Record<RoleKey, "global" | "project">>;
}

export interface OutboundLoanGovernanceDecision {
  directConfirm: boolean;
  requiresPassword: boolean;
  actorTrack: "custodian" | "finance_director" | "finance_staff";
}

export type OutboundLoanDeductReversalEvaluation =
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

/**
 * D3: Serial approval duties for approval-mode outbound loans (project_manager first when project-linked).
 * - With projectId: 4 serial roles (project_manager -> comprehensive_director -> finance_director -> chairman/general_manager OR-sign).
 * - Without projectId: 3 serial roles (comprehensive_director -> finance_director -> chairman/general_manager OR-sign).
 */
export function outboundLoanApprovalDuties(projectId: string | null): OutboundLoanParallelDuty[] {
  const groups: Array<{ name: string; roleKeys: RoleKey[] }> = [];
  if (projectId) {
    groups.push({ name: "项目经理审批", roleKeys: ["project_manager"] });
  }
  groups.push(
    { name: "综合部主管审批", roleKeys: ["comprehensive_director"] },
    { name: "财务主管审批", roleKeys: ["finance_director"] },
    { name: "董事长或总经理任一人审批", roleKeys: ["general_manager", "chairman"] }
  );
  return groups.map(({ name, roleKeys }) => ({
    name,
    protocolVersion: 1,
    executionMode: "serial",
    mode: "any",
    roleKeys,
    approvedRoleKeys: [],
    roleScopesByRole: Object.fromEntries(
      roleKeys.map((role) => [role, role === "project_manager" ? "project" : "global"])
    )
  }));
}

export function normalizePositiveOutboundLoanAmountYuan(
  raw: string,
  label = "出借金额"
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

export function normalizeOptionalExpectedRepayOn(raw?: string | null): string | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(trimmed) || trimmed.startsWith("0000-")) {
    throw new BadRequestException("约定归还日期格式须为有效的 YYYY-MM-DD 日期");
  }
  const [y, m, d] = trimmed.split("-").map(Number);
  const utc = new Date(Date.UTC(y!, m! - 1, d!));
  if (
    !Number.isFinite(utc.getTime()) ||
    utc.getUTCFullYear() !== y ||
    utc.getUTCMonth() + 1 !== m ||
    utc.getUTCDate() !== d
  ) {
    throw new BadRequestException("约定归还日期格式须为有效的 YYYY-MM-DD 日期");
  }
  return trimmed;
}

export function normalizeOutboundLoanSourceAllocations(
  allocations: readonly OutboundLoanSourceAllocationDto[] | undefined,
  expectedAmountYuan: string
): NormalizedOutboundLoanAllocationLine[] {
  if (!allocations?.length) {
    throw new BadRequestException("核对后实付扣减余额时，必须逐笔明确扣减的资金来源批次及金额");
  }
  const lines = allocations
    .map((line) => ({
      sourceBatchId: line.sourceBatchId.trim(),
      amountYuan: normalizePositiveOutboundLoanAmountYuan(line.amountYuan, "来源分摊金额")
    }))
    .sort((a, b) =>
      a.sourceBatchId < b.sourceBatchId ? -1 : a.sourceBatchId > b.sourceBatchId ? 1 : 0
    );

  if (lines.some((line) => !line.sourceBatchId)) {
    throw new BadRequestException("请选择有效的资金来源批次");
  }
  if (new Set(lines.map((line) => line.sourceBatchId)).size !== lines.length) {
    throw new BadRequestException("资金来源分摊不能重复选择同一批次");
  }
  if (sumBusinessAmounts(lines.map((line) => line.amountYuan)) !== expectedAmountYuan) {
    throw new BadRequestException("资金来源分摊合计必须严格等于出借放款金额");
  }
  return lines;
}

export function normalizeBorrowerSelectionInput(params: {
  borrowerKind: string;
  borrowerBusinessPartyId?: string | null;
  borrowerUserId?: string | null;
  borrowerName?: string | null;
}): NormalizedBorrowerSelectionInput {
  if (params.borrowerKind === "company") {
    throw new BadRequestException("我方旗下公司之间借款请使用公司互转台账，不可作为对外出借对象");
  }
  const borrowerBusinessPartyId = params.borrowerBusinessPartyId?.trim() || null;
  const borrowerUserId = params.borrowerUserId?.trim() || null;
  const borrowerName = normalizeContributorName(params.borrowerName) || null;

  switch (params.borrowerKind) {
    case "construction_enterprise":
      if (!borrowerBusinessPartyId || borrowerUserId) {
        throw new BadRequestException("施工企业借款人必须从外部往来单位资料中选择");
      }
      return {
        borrowerKind: "construction_enterprise",
        borrowerBusinessPartyId,
        borrowerUserId: null,
        borrowerName: null
      };
    case "person":
      if (borrowerBusinessPartyId) {
        throw new BadRequestException("个人借款人不可同时绑定外部往来单位");
      }
      if (!borrowerUserId && !borrowerName) {
        throw new BadRequestException("请填写个人借款人姓名或选择在职员工");
      }
      return {
        borrowerKind: "person",
        borrowerBusinessPartyId: null,
        borrowerUserId,
        borrowerName
      };
    case "other":
      if (borrowerUserId) {
        throw new BadRequestException("外部合作单位借款人不可绑定在职员工账号");
      }
      if (!borrowerBusinessPartyId && !borrowerName) {
        throw new BadRequestException("请填写外部合作单位名称或选择往来单位");
      }
      return {
        borrowerKind: "other",
        borrowerBusinessPartyId,
        borrowerUserId: null,
        borrowerName
      };
    default:
      throw new BadRequestException("请选择有效的借款人类型");
  }
}

export function buildCanonicalBorrowerKey(params: {
  borrowerKind: OutboundLoanBorrowerKind;
  borrowerBusinessPartyId: string | null;
  borrowerNameSnapshot: string;
}): string {
  try {
    return buildOutboundLoanCounterpartyKey({
      borrowerKind: params.borrowerKind,
      borrowerBusinessPartyId: params.borrowerBusinessPartyId,
      borrowerName: params.borrowerNameSnapshot
    });
  } catch (error) {
    throw new BadRequestException(
      error instanceof Error ? error.message : "借款人归集信息不完整"
    );
  }
}

export function normalizeThirdPartyPayerFields(params: {
  thirdPartyPayerEnabled: boolean;
  actualPayerName?: string | null;
  thirdPartyPayerBasis?: string | null;
}): NormalizedThirdPartyPayer {
  const actualPayerName = params.actualPayerName?.trim() || null;
  const thirdPartyPayerBasis = params.thirdPartyPayerBasis?.trim() || null;

  if (!params.thirdPartyPayerEnabled) {
    if (actualPayerName || thirdPartyPayerBasis) {
      throw new BadRequestException("未勾选第三方代还时，请勿填写实际付款人或代还依据");
    }
    return {
      thirdPartyPayerEnabled: false,
      actualPayerName: null,
      thirdPartyPayerBasis: null
    };
  }

  if (!actualPayerName) {
    throw new BadRequestException("勾选第三方代还时，必须填写实际付款人/单位名称");
  }
  if (!thirdPartyPayerBasis) {
    throw new BadRequestException("勾选第三方代还时，必须填写第三方代还依据");
  }
  return {
    thirdPartyPayerEnabled: true,
    actualPayerName,
    thirdPartyPayerBasis
  };
}

// =============================================================================
// Disbursement (Approval-mode execution) three-state date & channel policy
// =============================================================================

export function validateDisbursementDateAndTreatment(params: {
  paidOn: string;
  openingTreatment: OutboundLoanDeductOpeningTreatment;
  anchorAsOfDate: string;
  currentBalanceKnown: boolean;
  hasPendingCorrection: boolean;
  expectedRegistrationId?: string | null;
  sourceAllocations?: readonly OutboundLoanSourceAllocationDto[];
  autoAllocateSources?: boolean;
  amountYuan: string;
  now?: Date;
}): {
  expectedRegistrationId: string | null;
  normalizedAllocations: NormalizedOutboundLoanAllocationLine[];
} {
  try {
    requiredPastChinaDate(params.paidOn, "实际放款日期", params.now);
  } catch (error) {
    throw new BadRequestException(
      error instanceof Error ? error.message : "请填写真实的实际放款日期"
    );
  }

  const expectedRegistrationId = params.expectedRegistrationId?.trim() || null;

  if (params.openingTreatment === "post_opening_deduct") {
    if (!params.currentBalanceKnown) {
      throw new ConflictException(
        "账户余额待核对（未知），暂不可办理核对后扣减余额放款"
      );
    }
    if (params.hasPendingCorrection) {
      throw new ConflictException("该资金账户存在待复核的余额核对更正，请先完成复核后再放款");
    }
    if (params.paidOn < params.anchorAsOfDate) {
      throw new BadRequestException(
        `实际放款日期（${params.paidOn}）早于该账户最近余额核对日期（${params.anchorAsOfDate}），该笔放款应已包含在当前核对余额内，请选择「已含当前核对余额（不动余额）」`
      );
    }
    if (!expectedRegistrationId) {
      throw new BadRequestException("核对后实付放款必须核对最新余额登记版本");
    }
    if (params.autoAllocateSources === true && (params.sourceAllocations?.length ?? 0) > 0) {
      throw new BadRequestException("开启自动分配资金来源时不能同时手工指定来源分摊");
    }
    const useAuto =
      params.autoAllocateSources === true || !(params.sourceAllocations?.length ?? 0);
    return {
      expectedRegistrationId,
      normalizedAllocations: useAuto
        ? []
        : normalizeOutboundLoanSourceAllocations(
            params.sourceAllocations,
            params.amountYuan
          )
    };
  }

  // included_in_opening
  if (params.paidOn > params.anchorAsOfDate) {
    throw new BadRequestException(
      `实际放款日期（${params.paidOn}）晚于该账户最近余额核对日期（${params.anchorAsOfDate}），该笔放款尚未含在当前核对余额内，请选择「核对后实付（扣减当前余额）」`
    );
  }
  if (params.sourceAllocations?.length) {
    throw new BadRequestException("已含当前核对余额的放款登记不可扣减资金来源批次");
  }
  return {
    expectedRegistrationId: null,
    normalizedAllocations: []
  };
}

// =============================================================================
// Backfill Outbound Loan (entryMode='backfill') 3-state & 5-state governance
// =============================================================================

export function validateOutboundLoanBackfillChannelAndDatePolicy(params: {
  fundingChannel: OutboundLoanFundingChannel;
  openingTreatment: OutboundLoanDeductOpeningTreatment;
  disbursedOn: string;
  scopeKey?: string | null;
  externalChannelLabel?: string | null;
  expectedRegistrationId?: string | null;
  sourceAllocations?: readonly OutboundLoanSourceAllocationDto[];
  amountYuan: string;
  systemAccountKind?: "public_cash" | "company" | null;
  anchorAsOfDate?: string | null;
  currentBalanceKnown?: boolean;
  hasPendingCorrection?: boolean;
  isResubmit?: boolean;
  previousOpeningTreatment?: OutboundLoanDeductOpeningTreatment;
  now?: Date;
}): {
  scopeKey: string | null;
  externalChannelLabel: string | null;
  expectedRegistrationId: string | null;
  normalizedAllocations: NormalizedOutboundLoanAllocationLine[];
} {
  try {
    requiredPastChinaDate(params.disbursedOn, "实际出借日期", params.now);
  } catch (error) {
    throw new BadRequestException(
      error instanceof Error ? error.message : "请填写真实的实际出借日期"
    );
  }

  const scopeKey = params.scopeKey?.trim() || null;
  const externalChannelLabel = params.externalChannelLabel?.trim() || null;
  const expectedRegistrationId = params.expectedRegistrationId?.trim() || null;

  if (params.fundingChannel === "external_channel") {
    if (scopeKey) {
      throw new BadRequestException("选择非系统登记渠道时，不能同时指定系统资金账户");
    }
    if (!externalChannelLabel) {
      throw new BadRequestException("选择非系统登记渠道（历史外部出款）时，必须填写渠道说明");
    }
    if (params.openingTreatment !== "included_in_opening") {
      throw new BadRequestException(
        "非系统登记渠道（历史外部出款）不动系统账户余额，口径必须为「已含当前核对余额 / 历史外部出款」"
      );
    }
    if (params.isResubmit && params.previousOpeningTreatment !== "included_in_opening") {
      throw new BadRequestException(
        "原待复核单据为核对后扣余额补录，不可改为非系统外部渠道；请先「作废放弃」再另起新单"
      );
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

  if (!scopeKey) {
    throw new BadRequestException("请选择实际放款的系统资金账户");
  }
  if (externalChannelLabel) {
    throw new BadRequestException("选择系统资金账户时，请勿填写外部渠道说明");
  }
  if (!params.systemAccountKind || params.systemAccountKind !== params.fundingChannel) {
    throw new BadRequestException("所选资金账户类型与放款渠道不一致，请刷新后重选");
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
      if (params.disbursedOn > params.anchorAsOfDate) {
        throw new BadRequestException(
          `实际出借日期（${params.disbursedOn}）晚于该账户最新核对日期（${params.anchorAsOfDate}），不能按不动余额重提；请先「作废放弃」再另起新单`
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

    if (params.fundingChannel !== "company") {
      throw new ForbiddenException("被退回的核对后扣余额补录仅支持我方公司对公户流程");
    }
    if (!params.currentBalanceKnown) {
      throw new ConflictException("账户余额待核对（未知），暂不可按核对后扣余额重提");
    }
    if (params.hasPendingCorrection) {
      throw new ConflictException("该资金账户存在待复核的余额核对更正，请先完成复核后再重提");
    }
    if (params.disbursedOn < params.anchorAsOfDate) {
      throw new BadRequestException(
        `实际出借日期（${params.disbursedOn}）早于该账户最新核对日期（${params.anchorAsOfDate}），不能按核对后扣余额重提；请先「作废放弃」再另起新单`
      );
    }
    return {
      scopeKey,
      externalChannelLabel: null,
      expectedRegistrationId,
      normalizedAllocations: params.sourceAllocations?.length
        ? normalizeOutboundLoanSourceAllocations(params.sourceAllocations, params.amountYuan)
        : []
    };
  }

  if (params.openingTreatment === "post_opening_deduct") {
    if (!params.currentBalanceKnown) {
      throw new ConflictException(
        "账户余额待核对（未知），暂不可办理核对后扣减余额补录；若属于核对基准日及之前的历史出借，请选择「已含当前核对余额」"
      );
    }
    if (params.hasPendingCorrection) {
      throw new ConflictException("该资金账户存在待复核的余额核对更正，请先完成复核后再扣减余额");
    }
    if (params.disbursedOn < params.anchorAsOfDate) {
      throw new BadRequestException(
        `实际出借日期（${params.disbursedOn}）早于该账户最近余额核对日期（${params.anchorAsOfDate}），该笔出借应已包含在当前核对余额内，请选择「已含当前核对余额（不动余额）」`
      );
    }
    return {
      scopeKey,
      externalChannelLabel: null,
      expectedRegistrationId,
      normalizedAllocations: params.sourceAllocations?.length
        ? normalizeOutboundLoanSourceAllocations(params.sourceAllocations, params.amountYuan)
        : []
    };
  }

  if (params.disbursedOn > params.anchorAsOfDate) {
    throw new BadRequestException(
      `实际出借日期（${params.disbursedOn}）晚于该账户最近余额核对日期（${params.anchorAsOfDate}），该笔出借尚未含在当前核对余额内，请选择「核对后实付（扣减当前余额）」`
    );
  }
  if (params.sourceAllocations?.length) {
    throw new BadRequestException("已含当前核对余额的历史补录不可扣减资金来源批次");
  }
  return {
    scopeKey,
    externalChannelLabel: null,
    expectedRegistrationId: null,
    normalizedAllocations: []
  };
}

export function resolveOutboundLoanBackfillCreateGovernance(params: {
  fundingChannel: OutboundLoanFundingChannel;
  openingTreatment: OutboundLoanDeductOpeningTreatment;
  roles: readonly RoleKey[];
  isCustodian: boolean;
}): OutboundLoanGovernanceDecision {
  const isFinanceDirector = params.roles.includes("finance_director");
  const isFinanceStaff = params.roles.includes("finance_staff");

  if (params.fundingChannel === "public_cash") {
    if (params.openingTreatment === "post_opening_deduct") {
      if (!params.isCustodian) {
        throw new ForbiddenException(
          "公共现金核对日后扣减余额的补录已出借，仅限当前具名在任公共现金保管人（综合部主管）本人办理"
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
      "公共现金历史补录已出借仅限当前在任公共现金保管人（综合部主管）、出纳或财务主管办理"
    );
  }

  if (isFinanceDirector) {
    return { directConfirm: true, requiresPassword: true, actorTrack: "finance_director" };
  }
  if (isFinanceStaff) {
    return { directConfirm: false, requiresPassword: false, actorTrack: "finance_staff" };
  }
  throw new ForbiddenException(
    params.fundingChannel === "external_channel"
      ? "非系统外部渠道补录已出借仅限出纳或财务主管办理"
      : "公司对公户补录已出借仅限出纳或财务主管办理"
  );
}

export function resolveOutboundLoanBackfillConfirmGovernance(params: {
  openingTreatment: OutboundLoanDeductOpeningTreatment;
  roles: readonly RoleKey[];
}): { requiresPassword: boolean } {
  if (!params.roles.includes("finance_director")) {
    throw new ForbiddenException("只有财务主管可以复核确认待审的补录已出借单据");
  }
  return {
    requiresPassword: params.openingTreatment === "post_opening_deduct"
  };
}

export function canActorReverseOutboundLoanRecord(params: {
  channel: OutboundLoanFundingChannel;
  roles: readonly RoleKey[];
  isCustodian: boolean;
}): boolean {
  const isFinanceDirector = params.roles.includes("finance_director");
  if (params.channel === "public_cash") {
    return params.isCustodian || isFinanceDirector;
  }
  return isFinanceDirector;
}

export function assertOutboundLoanReversalAuthority(params: {
  channel: OutboundLoanFundingChannel;
  roles: readonly RoleKey[];
  isCustodian: boolean;
  label: string;
}): void {
  if (canActorReverseOutboundLoanRecord(params)) return;
  if (params.channel === "public_cash") {
    throw new ForbiddenException(
      `公共现金${params.label}仅允许当前在任公共现金保管人（综合部主管）或财务主管冲销作废`
    );
  }
  throw new ForbiddenException(
    `${params.channel === "external_channel" ? "非系统外部渠道" : "公司对公户"}${params.label}仅允许财务主管冲销作废`
  );
}

export function allowedOutboundLoanBackfillOptionsForAccount(params: {
  accountKind: "public_cash" | "company";
  roles: readonly RoleKey[];
  isCustodian: boolean;
  currentBalanceKnown: boolean;
  hasPendingCorrection: boolean;
}) {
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
  const allowedOpeningTreatments: OutboundLoanDeductOpeningTreatment[] = [];
  if (canDeductPostOpening) allowedOpeningTreatments.push("post_opening_deduct");
  if (canRoleHistorical) allowedOpeningTreatments.push("included_in_opening");

  const directConfirmForPostOpening =
    params.accountKind === "public_cash" ? params.isCustodian : isFinanceDirector;
  const directConfirmForHistorical =
    params.accountKind === "public_cash"
      ? params.isCustodian || isFinanceDirector
      : isFinanceDirector;

  return {
    allowedOpeningTreatments,
    canDeductPostOpening,
    canRecordHistorical: canRoleHistorical,
    directConfirmForPostOpening,
    directConfirmForHistorical,
    requiresPasswordForPostOpening: directConfirmForPostOpening,
    requiresPasswordForHistorical: directConfirmForHistorical
  };
}

export function allowedOutboundLoanExternalChannel(roles: readonly RoleKey[]) {
  const isFinanceDirector = roles.includes("finance_director");
  const isFinanceStaff = roles.includes("finance_staff");
  return {
    allowed: isFinanceDirector || isFinanceStaff,
    directConfirm: isFinanceDirector,
    requiresPassword: isFinanceDirector
  };
}

// =============================================================================
// Repayment (`OutboundLoanRepayment`) 3-state & 5-state governance
// =============================================================================

export function validateOutboundLoanRepaymentChannelAndDatePolicy(params: {
  receiptChannel: OutboundLoanFundingChannel;
  openingTreatment: OutboundLoanAddOpeningTreatment;
  receivedOn: string;
  scopeKey?: string | null;
  externalChannelLabel?: string | null;
  expectedRegistrationId?: string | null;
  systemAccountKind?: "public_cash" | "company" | null;
  anchorAsOfDate?: string | null;
  currentBalanceKnown?: boolean;
  hasPendingCorrection?: boolean;
  isResubmit?: boolean;
  previousOpeningTreatment?: OutboundLoanAddOpeningTreatment;
  now?: Date;
}): {
  scopeKey: string | null;
  externalChannelLabel: string | null;
  expectedRegistrationId: string | null;
} {
  try {
    requiredPastChinaDate(params.receivedOn, "实际收款日期", params.now);
  } catch (error) {
    throw new BadRequestException(
      error instanceof Error ? error.message : "请填写真实的实际收款日期"
    );
  }

  const scopeKey = params.scopeKey?.trim() || null;
  const externalChannelLabel = params.externalChannelLabel?.trim() || null;
  const expectedRegistrationId = params.expectedRegistrationId?.trim() || null;

  if (params.receiptChannel === "external_channel") {
    if (scopeKey) {
      throw new BadRequestException("选择非系统登记渠道时，不能同时指定系统资金账户");
    }
    if (!externalChannelLabel) {
      throw new BadRequestException("选择非系统登记渠道（历史外部已收回）时，必须填写渠道说明");
    }
    if (params.openingTreatment !== "included_in_opening") {
      throw new BadRequestException(
        "非系统登记渠道（历史外部已收回）不动系统账户余额，口径必须为「已含当前核对余额 / 历史外部收回」"
      );
    }
    if (params.isResubmit && params.previousOpeningTreatment !== "included_in_opening") {
      throw new BadRequestException(
        "原待复核单据为核对后实收加余额，不可改为非系统外部渠道；请先「作废放弃」再另起新单"
      );
    }
    if (expectedRegistrationId) {
      throw new BadRequestException("非系统登记渠道不需要核对系统账户余额版本");
    }
    return {
      scopeKey: null,
      externalChannelLabel,
      expectedRegistrationId: null
    };
  }

  if (!scopeKey) {
    throw new BadRequestException("请选择实际收款的系统资金账户");
  }
  if (externalChannelLabel) {
    throw new BadRequestException("选择系统资金账户收款时，请勿填写外部渠道说明");
  }
  if (!params.systemAccountKind || params.systemAccountKind !== params.receiptChannel) {
    throw new BadRequestException("所选资金账户类型与收款渠道不一致，请刷新后重选");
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
        "被退回的收款单重提时不可切换「是否增加当前余额」口径；若口径有误，请先「作废放弃」再另起新单"
      );
    }
    if (params.previousOpeningTreatment === "included_in_opening") {
      if (params.receivedOn > params.anchorAsOfDate) {
        throw new BadRequestException(
          `实际收款日期（${params.receivedOn}）晚于该账户最新核对日期（${params.anchorAsOfDate}），不能按不动余额重提；请先「作废放弃」再另起新单`
        );
      }
      return {
        scopeKey,
        externalChannelLabel: null,
        expectedRegistrationId: null
      };
    }

    if (params.receiptChannel !== "company") {
      throw new ForbiddenException("被退回的核对后实收加余额仅支持我方公司对公户流程");
    }
    if (!params.currentBalanceKnown) {
      throw new ConflictException("账户余额待核对（未知），暂不可按核对后实收重提");
    }
    if (params.hasPendingCorrection) {
      throw new ConflictException("该资金账户存在待复核的余额核对更正，请先完成复核后再重提");
    }
    if (params.receivedOn < params.anchorAsOfDate) {
      throw new BadRequestException(
        `实际收款日期（${params.receivedOn}）早于该账户最新核对日期（${params.anchorAsOfDate}），不能按核对后实收重提；请先「作废放弃」再另起新单`
      );
    }
    return {
      scopeKey,
      externalChannelLabel: null,
      expectedRegistrationId
    };
  }

  if (params.openingTreatment === "post_opening_add") {
    if (!params.currentBalanceKnown) {
      throw new ConflictException(
        "账户余额待核对（未知），暂不可办理核对后实收加余额；若属于核对基准日及之前的历史收款，请选择「已含当前核对余额」"
      );
    }
    if (params.hasPendingCorrection) {
      throw new ConflictException("该资金账户存在待复核的余额核对更正，请先完成复核后再增加余额");
    }
    if (params.receivedOn < params.anchorAsOfDate) {
      throw new BadRequestException(
        `实际收款日期（${params.receivedOn}）早于该账户最近余额核对日期（${params.anchorAsOfDate}），该笔收款应已包含在当前核对余额内，请选择「已含当前核对余额（不动余额）」`
      );
    }
    return {
      scopeKey,
      externalChannelLabel: null,
      expectedRegistrationId
    };
  }

  if (params.receivedOn > params.anchorAsOfDate) {
    throw new BadRequestException(
      `实际收款日期（${params.receivedOn}）晚于该账户最近余额核对日期（${params.anchorAsOfDate}），该笔收款尚未含在当前核对余额内，请选择「核对后实收（增加当前余额）」`
    );
  }
  return {
    scopeKey,
    externalChannelLabel: null,
    expectedRegistrationId: null
  };
}

export function resolveOutboundLoanRepaymentCreateGovernance(params: {
  receiptChannel: OutboundLoanFundingChannel;
  openingTreatment: OutboundLoanAddOpeningTreatment;
  roles: readonly RoleKey[];
  isCustodian: boolean;
}): OutboundLoanGovernanceDecision {
  const isFinanceDirector = params.roles.includes("finance_director");
  const isFinanceStaff = params.roles.includes("finance_staff");

  if (params.receiptChannel === "public_cash") {
    if (params.openingTreatment === "post_opening_add") {
      if (!params.isCustodian) {
        throw new ForbiddenException(
          "公共现金核对日后增加余额的收回本金登记，仅限当前具名在任公共现金保管人（综合部主管）本人办理"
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
      "公共现金历史收回本金补录仅限当前在任公共现金保管人（综合部主管）、出纳或财务主管办理"
    );
  }

  if (isFinanceDirector) {
    return { directConfirm: true, requiresPassword: true, actorTrack: "finance_director" };
  }
  if (isFinanceStaff) {
    return { directConfirm: false, requiresPassword: false, actorTrack: "finance_staff" };
  }
  throw new ForbiddenException(
    params.receiptChannel === "external_channel"
      ? "非系统外部渠道收回本金登记仅限出纳或财务主管办理"
      : "公司对公户收回本金登记仅限出纳或财务主管办理"
  );
}

export function resolveOutboundLoanRepaymentConfirmGovernance(params: {
  openingTreatment: OutboundLoanAddOpeningTreatment;
  roles: readonly RoleKey[];
}): { requiresPassword: boolean } {
  if (!params.roles.includes("finance_director")) {
    throw new ForbiddenException("只有财务主管可以复核确认待审的收回本金登记单据");
  }
  return {
    requiresPassword: params.openingTreatment === "post_opening_add"
  };
}

export function allowedOutboundLoanRepaymentOptionsForAccount(params: {
  accountKind: "public_cash" | "company";
  roles: readonly RoleKey[];
  isCustodian: boolean;
  currentBalanceKnown: boolean;
  hasPendingCorrection: boolean;
}) {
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

  const canAddPostOpening =
    canRolePostOpening && params.currentBalanceKnown && !params.hasPendingCorrection;
  const allowedOpeningTreatments: OutboundLoanAddOpeningTreatment[] = [];
  if (canAddPostOpening) allowedOpeningTreatments.push("post_opening_add");
  if (canRoleHistorical) allowedOpeningTreatments.push("included_in_opening");

  const directConfirmForPostOpening =
    params.accountKind === "public_cash" ? params.isCustodian : isFinanceDirector;
  const directConfirmForHistorical =
    params.accountKind === "public_cash"
      ? params.isCustodian || isFinanceDirector
      : isFinanceDirector;

  return {
    allowedOpeningTreatments,
    canAddPostOpening,
    canRecordHistorical: canRoleHistorical,
    directConfirmForPostOpening,
    directConfirmForHistorical,
    requiresPasswordForPostOpening: directConfirmForPostOpening,
    requiresPasswordForHistorical: directConfirmForHistorical
  };
}

// =============================================================================
// Post-opening deduction reversal evaluation (disbursement & backfill)
// =============================================================================

export function evaluatePostOpeningOutboundLoanDeductReversal(params: {
  currentConfirmed: ConfirmedRegistrationSnapshot | null;
  available: AvailableBalanceSnapshot | null;
  pendingReview: boolean;
  lineageBatches: readonly LineageBatchEdge[];
  originRegistrationVersion: number | null;
  maxConfirmedCorrectionVersion: number | null;
  allocations: readonly NormalizedOutboundLoanAllocationLine[];
}): OutboundLoanDeductReversalEvaluation {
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
      blockedReason: "该笔扣余额出借缺少原余额登记版本，暂不可冲销",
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
      blockedReason: "该笔扣余额出借缺少原资金来源分摊记录，无法自动冲销回补",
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
        blockedReason:
          "该笔出借原扣减的资金来源批次已拆分或核对变更，无法自动精确回补，请通过余额核对更正处理",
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
