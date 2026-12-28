import { isRetiredWageOutflow } from "../fund-execution/fund-execution-wage-retirement";
import { isLegacySettlementApproval } from "../settlement/legacy-settlement-approval";
import { isRetiredProjectEmployeeLoan } from "../project-expense/project-employee-loan-retirement";
import { resolveContractOriginators } from "../contract/contract-originators";
import { CONTRACT_PARALLEL_DUTY_RESOURCE, contractParallelDutyId, contractParallelDutyIdentity, contractRoundSubmissionSnapshot } from "../contract/contract-parallel-duty-access";
import { isLegacyContractParallelRound } from "../contract/contract-approval-cutover";
import { isLiveOrdinaryPaymentDelegation, isOrdinaryPaymentParallelRound, paymentParallelRoundEvidence, resolveOrdinaryPaymentDuty } from "../payment/ordinary-payment-parallel";
import { EXPENSE_CURRENT_ROLE_SCOPE, supportsExpenseParallelApproval, resolveExpenseParallelDutyIdentity } from "../expense-claim/expense-claim-parallel-approval";
import { companyTransferReminderIntent, contractReminderIntent, expenseReminderIntent, paymentPlanReminderIntent, paymentReminderIntent, spotApplicationReminderIntent, spotPaymentReminderIntent } from "./approval-reminder-business-intent";
import { generalProcurementDutySmsIntent } from "../general-procurement/general-procurement-request-facts";
import { GENERAL_REQUEST_DUTY_RESOURCE, generalRequestDutyId, generalRequestDutyIdentity, generalRequestActor, generalRequestCanRead } from "../general-procurement/general-procurement-request-access";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import {SPOT_APPROVAL_DUTY_RESOURCE, spotApprovalDutyId} from "./spot-approval-duty-access";
import {
  activeApprovalNodeIndexes,
  canReturnToPreviousApprovalNode,
  executionModeOfApprovalRound,
  isParallelApprovalRound,
  isSerialApprovalRound,
  isApprovalDutyComplete,
  isParallelDutyNotificationEvent,
  isRegisteredPaymentExecutionNotificationEvent,
  isSpotParallelPurchaseNotificationEvent
} from "./parallel-approval-protocol";
import { BadRequestException, ConflictException, ForbiddenException, GoneException, Injectable, NotFoundException, Optional } from "@nestjs/common";
import { Prisma, type ApprovalInstance } from "@prisma/client";
import { loadAllPositionsCached, loadPositionsByIdsCached } from "../auth/position-catalog-cache";
import { getRequestAuthContext } from "../auth/request-auth-context";
import {
  GLOBAL_BUSINESS_ROLE_KEYS,
  RETURN_TO_PREVIOUS_APPROVAL_ACTION_DB_VALUES,
  isReturnToPreviousAction,
  resolveEffectiveRoleKeys,
  type RoleKey
} from "@jiangkong/shared-domain";
import { createHash, randomUUID } from "node:crypto";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import { frozenCandidateUserIds, isGovernedFrozenApprovalNode, resolveApprovalReviewIdentity, type FrozenApprovalNode, type ApprovalActorRoleScopes } from "./approval-review-identity";
import { assertOrdinaryApplicantCannotReview } from "./approval-self-review";
import { IndependentApprovalProgressService } from "./independent-approval-progress.service";
import { SpotProcurementPilotService } from "../spot-procurement/spot-procurement-pilot.service";
import { ApprovalSmsService, approvalDutyRichTemplateEnabled } from "./approval-sms.service";
import { resolveSmsDomainFromBusinessType, type ApprovalSmsRoute } from "./approval-sms-template-routing";
import { FileService } from "../file/file.service";
import {
  formatApprovalNodeName,
  formatPendingApprovalSubtitle,
  pendingRoleKeysOfNode,
  type PendingHandlerMode
} from "./pending-handler-display";
import {
  formatApprovalProgressAmount,
  resolveApprovalProgressResultLabel,
  resolveRetainedApprovalTargetPath
} from "./retained-approval-summary";
import {
  buildPaymentSummaryTags,
  buildSummaryTags,
  cleanSummaryText,
  formatContractChangeTag,
  formatContractInvoiceTaxTag,
  formatContractSummary,
  formatContractTypeShortLabel,
  formatExternalContractSummary,
  formatGeneralProcurementCategoryLabel,
  formatGeneralProcurementSummary,
  formatItemListSummary,
  formatSigningSubjectTag,
  formatSpotPaymentSummary,
  formatTaxRateBpsTag,
  summarizeExpenseClaimLines,
  summarizeSpotPaymentInvoiceTag,
  summarizeSpotProcurementVersionInvoiceTag
} from "../common/document-summary-metadata";
import {
  assertCanWithdrawApprovalInstanceBeforeFirstApproval,
  canWithdrawBeforeFirstApprovalFromLoaded
} from "./approval-withdrawal-guard";
import {
  ApprovalWithdrawalDispatcherService,
  SUPPORTED_WITHDRAW_BUSINESS_TYPES,
  isBusinessStatusWithdrawable,
  isEligibleWithdrawalActor,
  resolveApprovalWithdrawHint
} from "./approval-withdrawal-dispatcher.service";

export type ApprovalQueueStage =
  | "pending_me"
  | "upcoming_me"
  | "approved_by_me"
  | "initiated_by_me"
  | "viewer";
export type ApprovalProgressListView = "participant" | "viewable" | "all_active" | "ended";
export type ApprovalProgressStageFilter = ApprovalQueueStage | "viewer_only";
export type ApprovalProgressEndedOutcome = "approved" | "rejected_or_withdrawn" | "all";
export interface ApprovalProgressListOptions {
  stage?: ApprovalProgressStageFilter;
  outcome?: ApprovalProgressEndedOutcome;
}

const ACTIVE = new Set(["in_progress", "approval_pending"]);
const ENDED_REJECTED_OR_WITHDRAWN_STATUSES = [
  "rejected",
  "returned",
  "returned_to_applicant",
  "withdrawn",
  "cancelled",
  "terminated",
  "voided"
] as const;
const COOLDOWN_MS = 300_000;
const IN_APP_COOLDOWN_MS = 600_000;
const REMIND_GLOBAL_LEADER_ROLES = new Set<RoleKey>([
  "chairman",
  "general_manager",
  "comprehensive_director"
]);
const REMIND_FORBIDDEN_MESSAGE =
  "仅申请人、业务经办人、本流程后续节点审批人或公司管理层（董事长/总经理/综合部主管）可发起催办";
const LABELS: Record<string, string> = {
  contract_version: "合同审批", settlement: "结算审批", payment_request: "付款审批",
  project_fund_plan: "项目资金计划审批",
  expense_claim: "费用审批", project_expense_request: "项目支出审批",
  spot_procurement_version: "零采申请审批", spot_procurement_payment: "零采付款审批",
  project_financing_quota: "垫资额度审批", project_settlement_exception_quota: "结算例外额度审批",
  general_procurement: "综合采购审批", company_transfer: "公司互转审批", fund_execution_case: "资金执行审批",
  contract_work_completion: "履约确认审批",
  temporary_contract_advance: "待补合同暂付款审批",
  temporary_contract_advance_expense_conversion: "暂付款转无合同费用审批",
  external_contract_application: "表外/对上合同审批",
  fund_account_balance_registration: "资金余额核对更正复核",
  registered_principal_return: "垫资本金归还审批",
  outbound_loan: "对外出借审批",
  outbound_loan_write_off: "坏账核销审批",
  actual_purchase_batch_correction: "实际采购批次成本更正确认"
};
const PROGRESS_CURSOR_PREFIX = "progress-cursor:";
const NEW_APPROVAL_FINANCE_VIEW_ROLES = new Set<RoleKey>([
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "finance_director",
  "finance_accountant",
  "finance_staff",
  "comprehensive_director"
]);
const D11_CONFIDENTIAL_BUSINESS_TYPES = new Set<string>([
  "fund_account_balance_registration",
  "registered_principal_return",
  "outbound_loan",
  "outbound_loan_write_off"
]);
const GLOBAL_VIEW_ROLES = new Set<RoleKey>(GLOBAL_BUSINESS_ROLE_KEYS);
interface ProgressKeyset {
  updatedAt: string;
  id: string;
}
function isVoidedApprovedTemporaryAdvance(
  instance: Pick<ApprovalInstance, "businessType" | "status">,
  business: Record<string, unknown>
): boolean {
  return (
    instance.businessType === "temporary_contract_advance" &&
    instance.status === "approved" &&
    "status" in business &&
    business.status === "abandoned"
  );
}
function compareIdsDesc(a: string, b: string): number {
  return a === b ? 0 : b > a ? 1 : -1;
}
function compareProgressDesc(a: { updatedAt: string; id: string }, b: { updatedAt: string; id: string }): number {
  const diff = Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
  return diff !== 0 ? diff : compareIdsDesc(a.id, b.id);
}
function isStrictlyAfterKeyset(item: { updatedAt: string; id: string }, after: ProgressKeyset): boolean {
  return compareProgressDesc(item, after) > 0;
}
function encodeProgressCursor(key: ProgressKeyset): string {
  return PROGRESS_CURSOR_PREFIX + Buffer.from(JSON.stringify({ u: key.updatedAt, i: key.id })).toString("base64url");
}
function decodeProgressCursor(cursor: string): ProgressKeyset {
  if (!cursor.startsWith(PROGRESS_CURSOR_PREFIX) || cursor.length > 2048) {
    throw new BadRequestException("审批列表位置无效，请重新加载");
  }
  try {
    const raw = object(JSON.parse(Buffer.from(cursor.slice(PROGRESS_CURSOR_PREFIX.length), "base64url").toString()));
    if (typeof raw.u !== "string" || typeof raw.i !== "string" || !raw.i || Number.isNaN(Date.parse(raw.u))) {
      throw new BadRequestException("审批列表位置无效，请重新加载");
    }
    return { updatedAt: raw.u, id: raw.i };
  } catch {
    throw new BadRequestException("审批列表位置无效，请重新加载");
  }
}
type Db = Prisma.TransactionClient;
type ApprovalDirectoryUser = { id: string; name: string; phone: string | null; isActive: boolean };
interface ApprovalDirectorySnapshot {
  users: ApprovalDirectoryUser[];
  byId: Map<string, ApprovalDirectoryUser>;
  positionKeys: Map<string, RoleKey>;
  globalRoleKeysByUser: Map<string, RoleKey[]>;
  projectRoleKeysByProject: Map<string, Promise<Map<string, RoleKey[]>>>;
  projectById: Map<string, Promise<{ name: string; isActive: boolean } | null>>;
}
const ROUND_START_ACTIONS = new Set(["submit", "resubmit", "payer_changed_reapproval"]);
const ROUND_END_ACTIONS = new Set(["reject", "return_to_applicant", "withdraw", "terminate", "void"]);
const ROUND_BOUNDARY_ACTIONS = new Set([...ROUND_START_ACTIONS, ...ROUND_END_ACTIONS]);
const REJECTION_ACTIONS = new Set(["reject", "return_to_applicant"]);
/** 取出当前轮有效记录：活跃轮只取最近边界之后，旧轮签字不得补入新轮；已结束轮保留本轮签字与最终驳回/退回记录。 */
function currentApprovalRoundLogs<T extends { action: string }>(logs: readonly T[], active: boolean): T[] {
  if (active) {
    let boundary = -1;
    logs.forEach((log, index) => { if (ROUND_BOUNDARY_ACTIONS.has(log.action)) boundary = index; });
    return logs.slice(boundary + 1);
  }
  let lastEnd = -1;
  for (let i = logs.length - 1; i >= 0; i -= 1) {
    if (ROUND_END_ACTIONS.has(logs[i].action)) {
      lastEnd = i;
      break;
    }
  }
  const searchUntil = lastEnd >= 0 ? lastEnd : logs.length;
  let boundary = -1;
  for (let i = 0; i < searchUntil; i += 1) {
    if (ROUND_BOUNDARY_ACTIONS.has(logs[i].action)) boundary = i;
  }
  return logs.slice(boundary + 1, lastEnd >= 0 ? lastEnd + 1 : logs.length);
}
const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

interface ApprovalProgressBusinessMeta {
  businessTypeLabel?: string | null;
  summary?: string | null;
  summaryTags?: string[];
  amountCents?: bigint | null;
  payerName?: string | null;
  payeeName?: string | null;
  purchaserName?: string | null;
  applicantName?: string | null;
  handlerName?: string | null;
  handlerUserId?: string | null;
  submittedAt?: string | null;
  targetPath?: string | null;
}

function cleanProgressText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function toProgressIso(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (typeof value === "string") {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  return null;
}

function decimalYuanToCents(value: unknown): bigint | null {
  if (value === null || value === undefined) return null;
  try {
    const raw =
      typeof value === "object" && value !== null && "toString" in value
        ? String(value)
        : String(value);
    if (!raw.trim()) return null;
    return BigInt(
      new Prisma.Decimal(raw)
        .mul(100)
        .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
        .toFixed(0)
    );
  } catch {
    return null;
  }
}

function sumLineEstimatedCents(
  lines: ReadonlyArray<{
    estimatedAmount?: unknown;
    quantity?: unknown;
    unitPrice?: unknown;
    estimatedUnitPrice?: unknown;
  }>
): bigint | null {
  let total = new Prisma.Decimal(0);
  let hasAny = false;
  for (const line of lines) {
    const rawExplicit =
      line.estimatedAmount !== null && line.estimatedAmount !== undefined
        ? String(line.estimatedAmount).trim()
        : "";
    if (rawExplicit) {
      try {
        const val = new Prisma.Decimal(rawExplicit);
        if (val.isFinite()) {
          total = total.add(val);
          hasAny = true;
          continue;
        }
      } catch {
        // ignore invalid line estimate
      }
    }
    const qtyRaw =
      line.quantity !== null && line.quantity !== undefined ? String(line.quantity).trim() : "";
    const priceSource = line.estimatedUnitPrice ?? line.unitPrice;
    const priceRaw =
      priceSource !== null && priceSource !== undefined ? String(priceSource).trim() : "";
    if (qtyRaw && priceRaw) {
      try {
        const q = new Prisma.Decimal(qtyRaw);
        const p = new Prisma.Decimal(priceRaw);
        if (q.isFinite() && p.isFinite()) {
          total = total.add(q.mul(p));
          hasAny = true;
        }
      } catch {
        // ignore invalid qty/price
      }
    }
  }
  if (!hasAny) return null;
  return BigInt(
    total
      .mul(100)
      .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
      .toFixed(0)
  );
}

function toOptionalBigInt(value: unknown): bigint | null {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isInteger(value)) return BigInt(value);
  if (typeof value === "string" && /^-?\d+$/u.test(value.trim())) return BigInt(value.trim());
  return null;
}

function extractTransferPayerName(frozenParties: unknown): string | null {
  const parties = object(frozenParties);
  const source = object(parties.sourceCompany ?? parties.source ?? parties.fromCompany);
  return (
    cleanProgressText(source.name) ??
    cleanProgressText(parties.sourceCompanyName) ??
    cleanProgressText(parties.fromCompanyName) ??
    null
  );
}

function extractTransferPayeeName(frozenParties: unknown): string | null {
  const parties = object(frozenParties);
  const dest = object(parties.destinationCompany ?? parties.destination ?? parties.toCompany);
  return (
    cleanProgressText(dest.name) ??
    cleanProgressText(parties.destinationCompanyName) ??
    cleanProgressText(parties.toCompanyName) ??
    null
  );
}

function formatSpotMaterials(names: readonly string[]): string | null {
  const clean = names.map((item) => item.trim()).filter(Boolean);
  if (!clean.length) return null;
  return clean.length <= 2 ? clean.join("、") : `${clean.slice(0, 2).join("、")}等${clean.length}项`;
}

function resolveExpenseClaimBusinessTypeLabel(row: {
  claimType?: string | null;
  generalProcurementId?: string | null;
}): string {
  if (row.claimType === "reimbursement") return "费用报销";
  if (row.claimType === "loan") return "暂支备用金";
  if (row.claimType === "incidental_expense") {
    return row.generalProcurementId ? "综合采购付款" : "零星费用";
  }
  return LABELS.expense_claim;
}

@Injectable()
export class ApprovalProgressService {
  constructor(private readonly prisma: PrismaService, private readonly sms: ApprovalSmsService, @Optional() private readonly independent?: IndependentApprovalProgressService, @Optional() private readonly pilot?: SpotProcurementPilotService, @Optional() private readonly files?: FileService, @Optional() private readonly audit: AuditService = new AuditService(), @Optional() private readonly withdrawalDispatcher?: ApprovalWithdrawalDispatcherService) {}

  private async resolveLookupTarget(
    businessType?: string,
    businessId?: string
  ): Promise<{ businessType?: string; businessId?: string }> {
    const normalizedType = businessType?.trim();
    const normalizedId = businessId?.trim();
    if (!normalizedType || !normalizedId) {
      return { businessType, businessId };
    }
    if (
      normalizedType === "payment_request" &&
      typeof this.prisma.paymentRequest?.findFirst === "function"
    ) {
      const payment = await this.prisma.paymentRequest.findFirst({
        where: { OR: [{ id: normalizedId }, { code: normalizedId }] },
        select: { id: true, paymentPlanId: true }
      });
      if (payment) {
        if (payment.paymentPlanId) {
          return {
            businessType: "project_fund_plan",
            businessId: payment.paymentPlanId
          };
        }
        return {
          businessType: "payment_request",
          businessId: payment.id
        };
      }
    }
    if (
      normalizedType === "settlement" &&
      typeof this.prisma.settlement?.findFirst === "function"
    ) {
      const settlement = await this.prisma.settlement.findFirst({
        where: { OR: [{ id: normalizedId }, { code: normalizedId }] },
        select: { id: true }
      });
      if (settlement) {
        return {
          businessType: "settlement",
          businessId: settlement.id
        };
      }
    }
    return { businessType, businessId };
  }

  async list(
    actorId: string,
    cursor?: string,
    businessType?: string,
    businessId?: string,
    view: ApprovalProgressListView = "participant",
    options?: ApprovalProgressListOptions
  ) {
    const resolved = await this.resolveLookupTarget(businessType, businessId);
    businessType = resolved.businessType;
    businessId = resolved.businessId;
    const viewable = view === "viewable";
    const statusScope = view === "all_active" ? "active" : view === "ended" ? "ended" : undefined;
    const outcome = view === "ended" ? (options?.outcome ?? "all") : undefined;
    const stage = view === "all_active" ? options?.stage : undefined;
    const independentMergeExtra =
      view === "all_active" || view === "ended"
        ? {
            allowViewer: true,
            statusScope,
            ...(outcome ? { outcome } : {}),
            ...(stage ? { stage } : {})
          }
        : {};
    if (this.independent && cursor?.startsWith("independent-cursor:")) {
      return this.independent.list(actorId, cursor, businessType, businessId, 30, viewable);
    }
    const parsedCursor = cursor?.startsWith(PROGRESS_CURSOR_PREFIX) ? decodeProgressCursor(cursor) : undefined;
    const legacyInstanceCursor = cursor && !parsedCursor ? cursor : undefined;
    const PAGE_SIZE = 30;

    if (businessType && this.independent?.supports(businessType)) {
      if (typeof this.independent.listForMerge === "function") {
        const ind = await this.independent.listForMerge(actorId, {
          after: parsedCursor,
          kind: businessType,
          businessId,
          limit: PAGE_SIZE,
          viewableOnly: viewable,
          ...independentMergeExtra
        });
        const indScanWatermark = "scanWatermark" in ind ? ind.scanWatermark ?? null : null;
        const pageItems = ind.items.slice(0, PAGE_SIZE);
        const hasMore = ind.items.length > PAGE_SIZE || ind.hasMore;
        const last = pageItems.at(-1);
        const nextCursor =
          indScanWatermark && pageItems.length < PAGE_SIZE
            ? encodeProgressCursor(indScanWatermark)
            : hasMore && last
              ? encodeProgressCursor({ updatedAt: last.updatedAt, id: last.id })
              : null;
        return {
          items: pageItems,
          nextCursor
        };
      }
      return this.independent.list(actorId, cursor, businessType, businessId, PAGE_SIZE, viewable);
    }

    if (businessType || !this.independent) {
      const page = await this.listInstances(actorId, parsedCursor, legacyInstanceCursor, businessType, businessId, view, options, PAGE_SIZE + 1);
      const pageItems = page.items.slice(0, PAGE_SIZE);
      const hasMore = page.items.length > PAGE_SIZE || page.hasMore;
      const last = pageItems.at(-1);
      const nextCursor = page.scanWatermark && pageItems.length < PAGE_SIZE
        ? encodeProgressCursor(page.scanWatermark)
        : hasMore && last
          ? encodeProgressCursor({ updatedAt: last.updatedAt, id: last.id })
          : null;
      return { items: pageItems, nextCursor };
    }

    // Merge-sort ApprovalInstance and IndependentApprovalProgressService by updatedAt DESC, id DESC
    // so independent reviews are never starved behind >30 ApprovalInstance rows.
    const [inst, ind] = await Promise.all([
      this.listInstances(actorId, parsedCursor, legacyInstanceCursor, undefined, businessId, view, options, PAGE_SIZE + 1),
      typeof this.independent.listForMerge === "function"
        ? this.independent.listForMerge(actorId, {
            after: parsedCursor,
            businessId,
            limit: PAGE_SIZE,
            viewableOnly: viewable,
            ...independentMergeExtra
          })
        : this.independent.list(actorId, undefined, undefined, businessId, PAGE_SIZE, viewable).then(res => ({
            items: res.items
              .filter(item => {
                if (viewable && !item.viewerOnly) return false;
                if (statusScope === "active") {
                  if (item.status !== "in_progress") return false;
                  if (stage) {
                    if (stage === "viewer_only") {
                      if (!item.viewerOnly && item.myQueueStage !== "viewer") return false;
                    } else if (item.myQueueStage !== stage) {
                      return false;
                    }
                  }
                } else if (statusScope === "ended") {
                  if (item.status === "in_progress") return false;
                  if (outcome === "approved" && item.status !== "approved") return false;
                  if (outcome === "rejected_or_withdrawn" && !["rejected", "cancelled"].includes(item.status)) return false;
                }
                return !parsedCursor || isStrictlyAfterKeyset(item, parsedCursor);
              }),
            hasMore: Boolean(res.nextCursor)
          }))
    ]);

    const indScanWatermark = "scanWatermark" in ind ? ind.scanWatermark ?? null : null;
    const watermarks = [inst.scanWatermark, indScanWatermark].filter(
      (wm): wm is ProgressKeyset => Boolean(wm)
    );
    const effectiveWatermark = watermarks.length
      ? [...watermarks].sort(compareProgressDesc)[0]!
      : null;

    const dedup = new Map<string, Awaited<ReturnType<ApprovalProgressService["detail"]>>>();
    for (const item of inst.items) {
      if (effectiveWatermark && compareProgressDesc(item, effectiveWatermark) > 0) continue;
      dedup.set(item.id, item);
    }
    for (const item of ind.items) {
      if (effectiveWatermark && compareProgressDesc(item, effectiveWatermark) > 0) continue;
      if (!dedup.has(item.id)) dedup.set(item.id, item);
    }
    const merged = [...dedup.values()].sort(compareProgressDesc);

    if (effectiveWatermark) {
      if (merged.length >= PAGE_SIZE) {
        const pageItems = merged.slice(0, PAGE_SIZE);
        const last = pageItems[PAGE_SIZE - 1];
        return { items: pageItems, nextCursor: encodeProgressCursor({ updatedAt: last.updatedAt, id: last.id }) };
      }
      return { items: merged, nextCursor: encodeProgressCursor(effectiveWatermark) };
    }

    const pageItems = merged.slice(0, PAGE_SIZE);
    const hasMore = merged.length > PAGE_SIZE || inst.hasMore || ind.hasMore;
    const last = pageItems.at(-1);
    return {
      items: pageItems,
      nextCursor: hasMore && last ? encodeProgressCursor({ updatedAt: last.updatedAt, id: last.id }) : null
    };
  }

  private async listInstances(
    actorId: string,
    after?: ProgressKeyset,
    legacyCursor?: string,
    businessType?: string,
    businessId?: string,
    view: ApprovalProgressListView = "participant",
    options?: ApprovalProgressListOptions,
    targetCount = 31
  ) {
    const viewableOnly = view === "viewable";
    const allowViewer = view === "viewable" || view === "all_active" || view === "ended";
    const outcome = view === "ended" ? (options?.outcome ?? "all") : undefined;
    const stage = view === "all_active" ? options?.stage : undefined;
    const items: Awaited<ReturnType<ApprovalProgressService["detail"]>>[] = [];
    let batchAfter = after;
    let batchLegacyCursor = legacyCursor;
    let scanned = 0;
    let directory: ApprovalDirectorySnapshot | undefined;
    const seenIds = new Set<string>();
    const statusWhere =
      view === "all_active"
        ? { status: { in: [...ACTIVE] } }
        : view === "ended"
          ? outcome === "approved"
            ? { status: "approved" }
            : outcome === "rejected_or_withdrawn"
              ? !businessType || businessType === "temporary_contract_advance"
                ? {
                    OR: [
                      { status: { in: [...ENDED_REJECTED_OR_WITHDRAWN_STATUSES] } },
                      { businessType: "temporary_contract_advance", status: "approved" }
                    ]
                  }
                : { status: { in: [...ENDED_REJECTED_OR_WITHDRAWN_STATUSES] } }
              : { status: { notIn: [...ACTIVE, "draft"] } }
          : {};
    const baseWhere = {
      flowType: { not: "formal_approval_evidence" },
      ...(businessType ? { businessType } : {}),
      ...(businessId ? { businessId } : {}),
      ...statusWhere
    };
    // Page in newest-first order before authorization; continue scanning so unrelated rows never hide later matches.
    for (;;) {
      const keysetFilter = batchAfter
        ? {
            OR: [
              { updatedAt: { lt: new Date(batchAfter.updatedAt) } },
              { updatedAt: new Date(batchAfter.updatedAt), id: { lt: batchAfter.id } }
            ]
          }
        : null;
      const where = keysetFilter
        ? "OR" in baseWhere
          ? { AND: [baseWhere, keysetFilter] }
          : { ...baseWhere, ...keysetFilter }
        : baseWhere;
      const rows = await this.prisma.approvalInstance.findMany({
        where,
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        take: 100,
        ...(batchLegacyCursor ? { cursor: { id: batchLegacyCursor }, skip: 1 } : {})
      });
      if (!rows.length) return { items, hasMore: false, scanWatermark: null as ProgressKeyset | null };
      if (rows.every(row => seenIds.has(row.id))) return { items, hasMore: false, scanWatermark: null as ProgressKeyset | null };
      directory ??= await this.loadDirectorySnapshot(this.prisma);
      if (!directory.byId.get(actorId)?.isActive) return { items, hasMore: false, scanWatermark: null as ProgressKeyset | null };
      let lastScanned: ProgressKeyset | null = null;
      for (const instance of rows) {
        if (seenIds.has(instance.id)) continue;
        seenIds.add(instance.id);
        const key: ProgressKeyset = { updatedAt: instance.updatedAt.toISOString(), id: instance.id };
        lastScanned = key;
        batchAfter = key;
        batchLegacyCursor = undefined;
        try {
          const item = await this.detail(instance.id, actorId, allowViewer, instance, directory);
          if (viewableOnly && !item.viewerOnly) continue;
          if (view === "all_active") {
            if (!ACTIVE.has(item.status)) continue;
            if (stage) {
              if (stage === "viewer_only") {
                if (!item.viewerOnly && item.myQueueStage !== "viewer") continue;
              } else if (item.myQueueStage !== stage) {
                continue;
              }
            }
          } else if (view === "ended") {
            if (ACTIVE.has(item.status) || item.status === "draft") continue;
            if (outcome === "approved" && item.status !== "approved") continue;
            if (
              outcome === "rejected_or_withdrawn" &&
              !(ENDED_REJECTED_OR_WITHDRAWN_STATUSES as readonly string[]).includes(item.status)
            ) {
              continue;
            }
          }
          if (!after || isStrictlyAfterKeyset(item, after)) {
            items.push(item);
          }
        }
        catch (error) { if (!(error instanceof NotFoundException)) throw error; }
        if (items.length >= targetCount) return { items, hasMore: true, scanWatermark: null as ProgressKeyset | null };
        if (++scanned >= 200) return { items, hasMore: true, scanWatermark: lastScanned };
      }
      if (rows.length < 100) return { items, hasMore: false, scanWatermark: null as ProgressKeyset | null };
    }
  }

  async listParticipantBusinessIds(actorId: string, businessType: string): Promise<string[]> {
    if (typeof this.prisma.$queryRaw !== "function") {
      const ids: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await this.list(actorId, cursor, businessType);
        ids.push(...page.items.map(item => item.businessId));
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      return [...new Set(ids)];
    }

    const requestCtx = getRequestAuthContext(this.prisma, this.prisma);
    const actor = requestCtx?.verifiedUser?.id === actorId
      ? { isActive: requestCtx.verifiedUser.isActive }
      : await this.prisma.user.findUnique({ where: { id: actorId }, select: { isActive: true } });
    if (!actor?.isActive) return [];

    // Collect active delegator IDs + actor/delegator role keys so the SQL pre-filter
    // is a guaranteed superset of `list()` (including legacy non-governed role-key nodes
    // and active approval delegations) before `this.context(...)` verifies exact participation.
    const now = new Date();
    const activeDelegations = typeof this.prisma.approvalDelegation?.findMany === "function"
      ? await this.prisma.approvalDelegation.findMany({
          where: { toUserId: actorId, enabled: true, startsAt: { lte: now }, endsAt: { gt: now } },
          select: { fromUserId: true }
        })
      : [];
    const subjectUserIds = [...new Set([actorId, ...activeDelegations.map(d => d.fromUserId)])];
    const [subjectAssignments, subjectMembers] = await Promise.all([
      this.prisma.userPosition.findMany({
        where: { userId: { in: subjectUserIds } },
        select: { positionId: true }
      }),
      this.prisma.projectMember.findMany({
        where: { userId: { in: subjectUserIds } },
        select: { positionKey: true }
      })
    ]);
    const subjectPositionIds = [...new Set(subjectAssignments.map(a => a.positionId))];
    const subjectPositions = subjectPositionIds.length
      ? await loadPositionsByIdsCached(this.prisma, subjectPositionIds)
      : [];
    const subjectRoleKeys = [...new Set([
      ...subjectPositions.map(p => p.key),
      ...subjectMembers.map(m => m.positionKey)
    ])];
    const subjectUserMatchClauses = subjectUserIds.map(
      uid => Prisma.sql`jsonb_path_exists(instance."frozenNodes", '$.** ? (@ == $uid)', jsonb_build_object('uid', CAST(${uid} AS text)))`
    );
    const legacyRoleMatchClause = subjectRoleKeys.length
      ? Prisma.sql`OR EXISTS (
          SELECT 1
          FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(instance."frozenNodes") = 'array' THEN instance."frozenNodes" ELSE '[]'::jsonb END
          ) AS node
          WHERE (node ? 'roleKeys')
            AND jsonb_typeof(node->'roleKeys') = 'array'
            AND NOT (node ? 'candidateUserIdsByRole' OR node ? 'selectedUserId' OR node ? 'candidateUserIds')
            AND EXISTS (
              SELECT 1 FROM jsonb_array_elements_text(node->'roleKeys') AS rk(role_key)
              WHERE rk.role_key IN (${Prisma.join(subjectRoleKeys)})
            )
        )`
      : Prisma.empty;

    // Pre-filter candidate approval instances in PostgreSQL via indexed applicant,
    // action log, active status, and frozenNodes JSONB participation checks instead
    // of scanning every unrelated approval instance in the database.
    const candidates = await this.prisma.$queryRaw<ApprovalInstance[]>(Prisma.sql`
      SELECT instance.*
      FROM "ApprovalInstance" instance
      WHERE instance."businessType" = ${businessType}
        AND instance."flowType" <> 'formal_approval_evidence'
        AND (
          instance."applicantUserId" IN (${Prisma.join(subjectUserIds)})
          OR instance."status" IN ('in_progress', 'approval_pending')
          OR EXISTS (
            SELECT 1 FROM "ApprovalActionLog" action
            WHERE action."approvalInstanceId" = instance."id"
              AND action."action" IN ('approve', 'reject', 'reject_previous', 'return_to_previous', 'return_to_applicant', 'transfer', 'delegate')
              AND (
                action."actorUserId" IN (${Prisma.join(subjectUserIds)})
                OR action."representedUserId" IN (${Prisma.join(subjectUserIds)})
                OR action."metadata"->>'fromUserId' IN (${Prisma.join(subjectUserIds)})
                OR action."metadata"->>'toUserId' IN (${Prisma.join(subjectUserIds)})
              )
          )
          OR ${Prisma.join(subjectUserMatchClauses, " OR ")}
          ${legacyRoleMatchClause}
        )
      ORDER BY instance."id" ASC
    `);
    if (!candidates.length) return [];

    const directory = await this.loadDirectorySnapshot(this.prisma);
    if (!directory.byId.get(actorId)?.isActive) return [];

    const batchLogs = await this.prisma.approvalActionLog.findMany({
      where: { approvalInstanceId: { in: candidates.map(row => row.id) } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }]
    });
    const logsByInstanceId = new Map<string, typeof batchLogs>();
    for (const log of batchLogs) {
      const list = logsByInstanceId.get(log.approvalInstanceId);
      if (list) list.push(log);
      else logsByInstanceId.set(log.approvalInstanceId, [log]);
    }

    const businessIds = new Set<string>();
    for (const instance of candidates) {
      if (businessIds.has(instance.businessId)) continue;
      try {
        await this.context(
          this.prisma,
          instance.id,
          actorId,
          false,
          instance,
          directory,
          logsByInstanceId.get(instance.id) ?? []
        );
        businessIds.add(instance.businessId);
      } catch (error) {
        if (!(error instanceof NotFoundException)) throw error;
      }
    }
    return [...businessIds];
  }

  async canViewBusiness(businessType: string, businessId: string, actorId: string) {
    const result = await this.list(actorId, undefined, businessType, businessId);
    return result.items.length > 0;
  }

  async detail(id: string, actorId: string, allowViewer = false, loadedRound?: ApprovalInstance, directory?: ApprovalDirectorySnapshot) {
    if (id.startsWith("independent:") && this.independent) return this.independent.detail(id, actorId, allowViewer, allowViewer);
    const needsEvidenceCheck = !allowViewer && Boolean(this.independent) &&
      (loadedRound === undefined || loadedRound.flowType === "formal_approval_evidence");
    const evidenceId = needsEvidenceCheck ? await this.independentEvidenceId(id) : null;
    if (evidenceId) return this.independent!.detail(evidenceId, actorId);
    const context = await this.context(this.prisma, id, actorId, allowViewer, loadedRound, directory);
    return this.project(context, actorId);
  }

  async withdraw(id: string, actorId: string, reason?: string) {
    if (id.startsWith("independent:")) {
      throw new ConflictException("该独立复核事项暂不支持在审批中心直接撤回，请前往原单处理");
    }
    const instance = await this.prisma.approvalInstance.findUnique({ where: { id } });
    if (!instance) {
      throw new NotFoundException("审批流程不存在");
    }
    const business = await this.business(this.prisma, instance);
    if (!isEligibleWithdrawalActor(instance, business as Record<string, unknown> | null, actorId)) {
      throw new ForbiddenException("只有本审批的发起人可以撤回审批");
    }
    if (!ACTIVE.has(instance.status)) {
      throw new ConflictException("当前审批流程已结束，不能撤回");
    }
    if (!SUPPORTED_WITHDRAW_BUSINESS_TYPES.has(instance.businessType)) {
      throw new ConflictException("该审批类型暂不支持在审批中心直接撤回，请前往原单处理");
    }
    if (
      !isBusinessStatusWithdrawable(
        instance.businessType,
        instance.id,
        business as Record<string, unknown> | null
      )
    ) {
      throw new ConflictException("当前单据状态已变化，不能撤回");
    }
    await assertCanWithdrawApprovalInstanceBeforeFirstApproval(this.prisma, instance);
    if (!this.withdrawalDispatcher) {
      throw new ConflictException("撤回分发服务暂不可用，请前往原单操作");
    }
    const result = await this.withdrawalDispatcher.dispatch(instance, actorId, reason);
    return {
      instanceId: instance.id,
      businessType: instance.businessType,
      businessId: instance.businessId,
      status: "withdrawn" as const,
      result
    };
  }

  async remindBusiness(businessType: string, businessId: string, actorId: string) {
    if (businessType === "payment_request") {
      const payment = await this.prisma.paymentRequest.findFirst({
        where: { OR: [{ id: businessId }, { code: businessId }] },
        select: { id: true, paymentPlanId: true }
      });
      if (!payment) throw new NotFoundException("审批流程不存在或无权查看");
      if (payment.paymentPlanId) {
        businessType = "project_fund_plan";
        businessId = payment.paymentPlanId;
      } else {
        businessId = payment.id;
      }
    } else if (businessType === "settlement" && typeof this.prisma.settlement?.findFirst === "function") {
      const settlement = await this.prisma.settlement.findFirst({
        where: { OR: [{ id: businessId }, { code: businessId }] },
        select: { id: true }
      });
      if (!settlement) throw new NotFoundException("审批流程不存在或无权查看");
      businessId = settlement.id;
    }
    const instance = await this.prisma.approvalInstance.findFirst({ where: { businessType, businessId, status: { in: [...ACTIVE] } }, orderBy: { createdAt: "desc" } });
    if (!instance) throw new NotFoundException("审批流程不存在或无权查看");
    const progress = await this.detail(instance.id, actorId, true);
    return this.remind(instance.id, actorId, randomUUID(), progress.reminderToken);
  }

  async remind(id: string, actorId: string, requestId: string, expectedToken: string, selectedRecipientIds?: string[], note?: string) {
    if (id.startsWith("independent:") && this.independent) return this.independent.remind(id, actorId, requestId, expectedToken, selectedRecipientIds, note);
    const evidenceId = this.independent ? await this.independentEvidenceId(id) : null;
    if (evidenceId) return this.independent!.remind(evidenceId, actorId, requestId, expectedToken, selectedRecipientIds, note);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
      throw new BadRequestException("催办请求无效，请刷新后重试");
    }
    const normalizedNote = note === undefined ? null : note.trim() || null;
    if (normalizedNote && normalizedNote.length > 100) {
      throw new BadRequestException("催办留言不能超过100个字");
    }
    // Reserve durably before crossing the SMS boundary. A lost reply/crash must never automatically resend.
    const reservation = await this.prisma.$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ApprovalInstance" WHERE "id" = ${id} FOR UPDATE`);
      const context = await this.context(tx, id, actorId, true);
      const existing = context.logs.find(l => l.id === requestId);
      if (existing) {
        const metadata = object(existing.metadata);
        if (existing.actorUserId !== actorId || !["sms_request", "in_app_request"].includes(String(metadata.kind))) throw new ConflictException("催办请求已被使用，请刷新后重试");
        if (selectedRecipientIds !== undefined &&
            JSON.stringify([...selectedRecipientIds].sort()) !== JSON.stringify(strings(metadata.recipientIds).sort())) {
          throw new ConflictException("催办请求已绑定不同接收人，请核对原记录");
        }
        if (metadata.kind === "in_app_request") {
          return { mode: "replay_in_app" as const, recipientIds: strings(metadata.recipientIds) };
        }
        return null;
      }
      if (!context.canRemindActor) throw new ForbiddenException(REMIND_FORBIDDEN_MESSAGE);
      if (context.retiredReminderReason) throw new GoneException(context.retiredReminderReason);
      const progress = this.project(context, actorId);
      if (expectedToken !== progress.reminderToken) throw new ConflictException("审批进度或待审批人已变化，请刷新后重新确认催办对象");
      if (!progress.canRemind) throw new ConflictException(progress.reminderUnavailableReason ?? "当前不能催办");
      const recipientIds = selectedRecipientIds ?? progress.remindableRecipients.map(user => user.id);
      if (!recipientIds.length || recipientIds.some(userId => !progress.remindableRecipients.some(user => user.id === userId))) {
        throw new ConflictException("待审批人已变化或刚刚已催办，请刷新后重新选择");
      }
      const dutyIndexes = progress.nodes.flatMap((node, index) => node.pending.some(user => recipientIds.includes(user.id)) ? [index] : []);
      const reimbursementDuties = context.expensePendingByDuty && new Map(recipientIds.map(userId => [
        userId, dutyIndexes.filter(index => progress.nodes[index].pending.some(person => person.id === userId))
      ]));
      if (!this.sms.available()) {
        const inAppResults = recipientIds.map(userId => ({ userId, status: "sent", message: "已发送站内催办提醒" }));
        await tx.approvalActionLog.create({ data: {
          id: requestId, approvalInstanceId: id, actorUserId: actorId, action: "remind",
          comment: normalizedNote,
          metadata: {
            kind: "in_app_request", channel: "in_app", currentNodeIndex: context.instance.currentNodeIndex, dutyIndexes, recipientIds,
            ...(normalizedNote ? { note: normalizedNote } : {}),
            ...(reimbursementDuties ? { reimbursementDutiesByRecipient: Object.fromEntries(reimbursementDuties) } : {})
          }
        } });
        await tx.approvalActionLog.create({ data: {
          approvalInstanceId: id, actorUserId: actorId, action: "remind",
          metadata: { kind: "in_app_result", channel: "in_app", requestId, results: inAppResults }
        } });
        if (typeof (tx as { auditLog?: { create?: unknown } }).auditLog?.create === "function") {
          await this.audit.record(tx, {
            actorUserId: actorId,
            action: "approval.remind.in_app",
            businessType: context.instance.businessType,
            businessId: context.instance.businessId,
            metadata: {
              approvalInstanceId: id,
              requestId,
              channel: "in_app",
              currentNodeIndex: context.instance.currentNodeIndex,
              dutyIndexes,
              recipientIds,
              remindedCount: recipientIds.length,
              ...(normalizedNote ? { note: normalizedNote } : {})
            }
          });
        }
        return { mode: "in_app" as const, recipientIds };
      }
      await tx.approvalActionLog.create({ data: {
        id: requestId, approvalInstanceId: id, actorUserId: actorId, action: "remind",
        comment: normalizedNote,
        metadata: {
          kind: "sms_request", channel: "sms", currentNodeIndex: context.instance.currentNodeIndex, dutyIndexes, recipientIds,
          ...(normalizedNote ? { note: normalizedNote } : {}),
          ...(reimbursementDuties ? { reimbursementDutiesByRecipient: Object.fromEntries(reimbursementDuties) } : {})
        }
      } });
      if (typeof (tx as { auditLog?: { create?: unknown } }).auditLog?.create === "function") {
        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "approval.remind.sms",
          businessType: context.instance.businessType,
          businessId: context.instance.businessId,
          metadata: {
            approvalInstanceId: id,
            requestId,
            channel: "sms",
            currentNodeIndex: context.instance.currentNodeIndex,
            dutyIndexes,
            recipientIds,
            remindedCount: recipientIds.length,
            ...(normalizedNote ? { note: normalizedNote } : {})
          }
        });
      }
      return { mode: "sms" as const, nodeIndex: context.instance.currentNodeIndex, dutyIndexes, recipientIds, reimbursementDuties };
    });
    if (!reservation) return this.detail(id, actorId, true);
    if (reservation.mode === "in_app" || reservation.mode === "replay_in_app") {
      const detail = await this.detail(id, actorId, true);
      return {
        ...detail,
        channel: "in_app" as const,
        remindedCount: reservation.recipientIds.length,
        message: "已发送站内催办提醒"
      };
    }
    const results: Array<{ userId: string; status: string; message: string }> = [];
    for (const userId of reservation.recipientIds) {
      const message = await this.prisma.$transaction(async tx => {
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ApprovalInstance" WHERE "id" = ${id} FOR UPDATE`);
        const context = await this.context(tx, id, actorId, true);
        const user = context.pending.find(u => u.id === userId);
        if (!user || context.instance.currentNodeIndex !== reservation.nodeIndex) return null;
        const reservedDuties = reservation.reimbursementDuties?.get(userId) ?? reservation.dutyIndexes;
        const duties = this.project(context, actorId).nodes.filter((node, index) =>
          reservedDuties.includes(index) && node.pending.some(person => person.id === userId));
        if (!duties.length) return null;
        const label = LABELS[context.instance.businessType];
        const dutyName = duties.map(duty=>duty.name).join("、");
        const legacy = [user.phone ?? "",label,dutyName,
          "code" in context.business ? context.business.code ?? undefined : `${context.project?.name ?? "项目"}额度申请`] as const;
        const smsRoute: ApprovalSmsRoute = {
          domain: resolveSmsDomainFromBusinessType(context.instance.businessType),
          kind: "remind"
        };
        const rich = approvalDutyRichTemplateEnabled() ? await this.reminderIntent(tx,context,label,dutyName) : null;
        return {legacy,rich,smsRoute};
      });
      let outcome: { status: string; message: string };
      if (message) {
        try {
          outcome = message.rich
            ? await this.sms.sendDutyIntent(message.legacy[0], { ...message.rich, smsRoute: message.smsRoute })
            : typeof this.sms.sendForRoute === "function"
              ? await this.sms.sendForRoute(message.legacy[0], message.smsRoute)
              : await this.sms.send(...message.legacy);
        }
        catch { outcome = { status: "unknown", message: "短信发送结果待确认，请勿重复发送" }; }
      } else {
        outcome = { status: "cancelled", message: "节点或待审批人已变化，本次未发送" };
      }
      const result = { userId, status: outcome.status, message: outcome.message };
      results.push(result);
      // Append per-recipient receipts; if the process stops, completed recipients remain traceable.
      await this.prisma.approvalActionLog.create({ data: {
        approvalInstanceId: id, actorUserId: actorId, action: "remind",
        metadata: { kind: "sms_recipient_result", requestId, ...result }
      } });
    }
    await this.prisma.approvalActionLog.create({ data: {
      approvalInstanceId: id, actorUserId: actorId, action: "remind", metadata: { kind: "sms_result", requestId, results }
    } });
    return this.detail(id, actorId, true);
  }

  // Formal evidence is an artifact of an existing review, not a second workflow or a new pending task.
  private async independentEvidenceId(id: string) {
    const instance = await this.prisma.approvalInstance.findUnique({ where: { id } });
    if (!instance || instance.flowType !== "formal_approval_evidence") return null;
    const aliases: Record<string,string> = {
      contract_tax_fact_revision: "tax_fact_review", contract_takeover_correction: "takeover_correction",
      contract_company_correction: "takeover_correction", contract_takeover_batch: "takeover_batch_review",
      no_invoice_confirmation: "no_invoice", invoice_exception_confirmation: "invoice_exception",
      spot_procurement_receipt: "receipt_review"
    };
    const kind = aliases[instance.businessType] ?? instance.businessType;
    if (!this.independent?.supports(kind)) throw new NotFoundException("审批流程不存在或无权查看");
    let businessId = instance.businessId;
    if (instance.businessType === "contract_seal") {
      const task = await this.prisma.contractSealTask.findUnique({ where: { id: businessId }, select: { contractVersionId: true } });
      if (!task) throw new NotFoundException("审批流程不存在或无权查看");
      businessId = task.contractVersionId;
    } else if (instance.businessType === "spot_procurement_receipt") {
      const review = await this.prisma.spotProcurementReceiptReview.findUnique({ where: { id: businessId }, select: { receiptId: true } });
      if (!review) throw new NotFoundException("审批流程不存在或无权查看");
      businessId = review.receiptId;
    }
    return `independent:${kind}:${businessId}`;
  }

  private async reminderIntent(tx: Db, context: Awaited<ReturnType<ApprovalProgressService["context"]>>,
      businessLabel:string,dutyName:string) {
    const {instance,business,project,byId} = context;
    const scope = {projectId:business.projectId,projectName:project?.name,applicantName:byId.get(instance.applicantUserId)?.name,businessLabel,dutyName};
    switch (instance.businessType) {
      case "contract_version": return contractReminderIntent(tx,instance.businessId,scope);
      case "payment_request": return paymentReminderIntent(tx,instance.businessId,scope);
      case "project_fund_plan": return paymentPlanReminderIntent(tx,instance.businessId,scope);
      case "expense_claim": return expenseReminderIntent(tx,instance.businessId,scope);
      case "company_transfer": return instance.flowType === "company_transfer.approve"
        ? companyTransferReminderIntent(tx, instance.businessId, instance.id, instance.applicantUserId, { ...scope, projectId: null }) : null;
      case "spot_procurement_version": return instance.flowType === "spot_procurement.approve" ? spotApplicationReminderIntent(tx, instance.businessId, scope) : null;
      case "spot_procurement_payment": return instance.flowType === "spot_procurement.payment.approve" ? spotPaymentReminderIntent(tx, instance.businessId, scope) : null;
      case "general_procurement": {
        const row=await tx.generalProcurement.findUnique({where:{id:instance.businessId}});
        return row?.requestProtocolVersion===2 && row.approvalInstanceId===instance.id
          ? generalProcurementDutySmsIntent(row,project?.name,businessLabel,dutyName) : null;
      }
      default: return null;
    }
  }

  private async business(db: Db, instance: ApprovalInstance) {
    const id = instance.businessId;
    switch (instance.businessType) {
      case "contract_version": {
        const version = await db.contractVersion.findUnique({ where: { id }, select: {
          contractId: true, status: true, amountCents: true, numericProtocolVersion: true, documentContentRevision: true, documentContentFingerprint: true,
          signingSubjectType: true, companyEntityNameSnapshot: true, affiliateNameSnapshot: true,
          changeType: true, changeDirection: true, changeReason: true, invoiceType: true, defaultTaxRatePercent: true, settlementMode: true
        } });
        const contract = version && await db.contract.findUnique({ where: { id: version.contractId }, select: { projectId: true, code: true, temporaryCode: true, name: true, counterparty: true, companyEntityName: true, contractTypeKey: true, voidedAt: true, ownerUserId: true } });
        const payerName = contract && version
          ? (version.signingSubjectType === "affiliate" || version.signingSubjectType === "upward"
            ? (cleanProgressText(version.affiliateNameSnapshot) ?? cleanProgressText(contract.companyEntityName) ?? cleanProgressText(version.companyEntityNameSnapshot))
            : (cleanProgressText(contract.companyEntityName) ?? cleanProgressText(version.companyEntityNameSnapshot)))
          : null;
        const relationship =
          version?.signingSubjectType === "affiliate"
            ? "outside"
            : version?.signingSubjectType === "upward"
              ? "upward"
              : "inside";
        const summaryTags = contract && version
          ? buildSummaryTags([
              formatSigningSubjectTag(version.signingSubjectType),
              formatContractTypeShortLabel(contract.contractTypeKey, version.settlementMode, relationship),
              formatContractChangeTag(version.changeType, version.changeDirection),
              formatContractInvoiceTaxTag(version.invoiceType, version.defaultTaxRatePercent)
            ])
          : undefined;
        return contract ? {
          ...contract,
          contractVersionStatus: version.status,
          numericProtocolVersion: version.numericProtocolVersion,
          documentContentRevision: version.documentContentRevision,
          documentContentFingerprint: version.documentContentFingerprint,
          _meta: {
            summary:
              formatContractSummary(contract.name, version.changeType, version.changeDirection, version.changeReason) ??
              cleanProgressText(contract.code) ??
              cleanProgressText(contract.temporaryCode),
            summaryTags,
            amountCents: toOptionalBigInt(version.amountCents),
            payerName,
            payeeName: cleanProgressText(contract.counterparty),
            handlerUserId: cleanProgressText(contract.ownerUserId),
            targetPath: `/合同管理/${encodeURIComponent(version.contractId)}`
          } satisfies ApprovalProgressBusinessMeta
        } : null;
      }
      case "general_procurement": {
        const row = await db.generalProcurement.findUnique({ where: { id }, select: {
          projectId: true, code: true, status: true, approvalInstanceId: true, requestProtocolVersion: true, scope: true,
          companyNameSnapshot: true, category: true,
          applicantUserId: true, applicantNameSnapshot: true, reason: true, requestedAmountCents: true, estimatedAmount: true, lines: true, createdAt: true
        } });
        if (!row) return null;
        const requestedCents = toOptionalBigInt(row.requestedAmountCents);
        const rawLines = Array.isArray(row.lines)
          ? (row.lines as Array<{ estimatedAmount?: unknown; quantity?: unknown; unitPrice?: unknown }>)
          : [];
        const estimatedCents =
          requestedCents !== null && requestedCents !== 0n
            ? requestedCents
            : row.estimatedAmount !== null && row.estimatedAmount !== undefined
              ? decimalYuanToCents(row.estimatedAmount)
              : sumLineEstimatedCents(rawLines) ?? requestedCents;
        const summaryTags = buildSummaryTags([
          formatGeneralProcurementCategoryLabel(row.category),
          row.projectId ? null : "公司日常"
        ]);
        return {
          ...row,
          _meta: {
            summary: formatGeneralProcurementSummary(row.reason, row.lines, row.code),
            summaryTags,
            amountCents: estimatedCents,
            payerName: cleanProgressText(row.companyNameSnapshot),
            applicantName: cleanProgressText(row.applicantNameSnapshot),
            handlerName: cleanProgressText(row.applicantNameSnapshot),
            handlerUserId: cleanProgressText(row.applicantUserId),
            submittedAt: toProgressIso(row.createdAt),
            targetPath: `/综合采购申请/${encodeURIComponent(id)}`
          } satisfies ApprovalProgressBusinessMeta
        };
      }
      case "company_transfer": {
        const row = await db.companyTransfer.findUnique({ where: { id }, select: {
          code: true, status: true, approvalInstanceId: true, applicantUserId: true, reason: true, amountCents: true, frozenParties: true,
          sourceProjectId: true, destinationProjectId: true, requiresParallelRepaymentApproval: true, createdAt: true
        } });
        if (!row) return null;
        const resolvedProjectId = row.sourceProjectId ?? row.destinationProjectId ?? null;
        const isRepayment = Boolean(row.requiresParallelRepaymentApproval);
        const summaryTags = buildSummaryTags([
          isRepayment ? "代付归还" : "内部互转",
          resolvedProjectId ? null : "公司自有资金"
        ]);
        return {
          ...row,
          projectId: resolvedProjectId,
          _meta: {
            businessTypeLabel: isRepayment ? "代付归还审批" : "公司互转审批",
            summary: cleanProgressText(row.reason) ?? cleanProgressText(row.code),
            summaryTags,
            amountCents: toOptionalBigInt(row.amountCents),
            payerName: extractTransferPayerName(row.frozenParties),
            payeeName: extractTransferPayeeName(row.frozenParties),
            handlerUserId: cleanProgressText(row.applicantUserId),
            submittedAt: toProgressIso(row.createdAt),
            targetPath: `/公司互转台账?transferId=${encodeURIComponent(id)}`
          } satisfies ApprovalProgressBusinessMeta
        };
      }
      case "fund_execution_case": {
        const row = await db.fundExecutionCase.findFirst({ where: { caseKey: id }, orderBy: { revision: "desc" }, select: {
          status: true, approvalInstanceId: true, fundExecutionId: true, reason: true, createdByUserId: true, submittedByUserId: true, createdAt: true
        } });
        if (!row) return null;
        const execution =
          row.fundExecutionId && typeof db.fundExecution?.findUnique === "function"
            ? await db.fundExecution.findUnique({
                where: { id: row.fundExecutionId },
                select: { amountCents: true }
              })
            : null;
        return {
          ...row,
          projectId: null,
          code: "资金执行申请",
          _meta: {
            summary: cleanProgressText(row.reason) ?? "资金执行申请",
            amountCents: toOptionalBigInt(execution?.amountCents),
            handlerUserId: cleanProgressText(row.submittedByUserId) ?? cleanProgressText(row.createdByUserId),
            submittedAt: toProgressIso(row.createdAt),
            targetPath: "/资金执行案件"
          } satisfies ApprovalProgressBusinessMeta
        };
      }
      case "settlement": {
        const row = await db.settlement.findUnique({ where: { id }, select: {
          projectId: true, contractId: true, contractVersionId: true, code: true, periodLabel: true, amountCents: true, preparedByUserId: true, createdAt: true
        } });
        if (!row) return null;
        const [contract, version] = await Promise.all([
          row.contractId && typeof db.contract?.findUnique === "function"
            ? db.contract.findUnique({
                where: { id: row.contractId },
                select: { name: true, counterparty: true, companyEntityName: true, contractTypeKey: true }
              })
            : Promise.resolve(null),
          row.contractVersionId && typeof db.contractVersion?.findUnique === "function"
            ? db.contractVersion.findUnique({
                where: { id: row.contractVersionId },
                select: { signingSubjectType: true, companyEntityNameSnapshot: true, affiliateNameSnapshot: true, settlementMode: true }
              })
            : Promise.resolve(null)
        ]);
        const payerName =
          version?.signingSubjectType === "affiliate" || version?.signingSubjectType === "upward"
            ? (cleanProgressText(version.affiliateNameSnapshot) ??
                cleanProgressText(contract?.companyEntityName) ??
                cleanProgressText(version.companyEntityNameSnapshot))
            : (cleanProgressText(contract?.companyEntityName) ??
                cleanProgressText(version?.companyEntityNameSnapshot));
        const relationship =
          version?.signingSubjectType === "affiliate"
            ? "outside"
            : version?.signingSubjectType === "upward"
              ? "upward"
              : "inside";
        const summaryTags = buildSummaryTags([
          formatSigningSubjectTag(version?.signingSubjectType),
          formatContractTypeShortLabel(contract?.contractTypeKey, version?.settlementMode, relationship)
        ]);
        return {
          ...row,
          _meta: {
            summary:
              [cleanProgressText(contract?.name), cleanProgressText(row.periodLabel)].filter(Boolean).join(" · ") ||
              cleanProgressText(row.periodLabel) ||
              cleanProgressText(row.code),
            summaryTags,
            amountCents: toOptionalBigInt(row.amountCents),
            payerName,
            payeeName: cleanProgressText(contract?.counterparty),
            handlerUserId: cleanProgressText(row.preparedByUserId),
            submittedAt: toProgressIso(row.createdAt),
            targetPath: `/结算管理/${encodeURIComponent(id)}`
          } satisfies ApprovalProgressBusinessMeta
        };
      }
      case "project_fund_plan": {
        const row = await db.paymentPlan.findUnique({
          where: { id },
          select: {
            projectId: true,
            code: true,
            status: true,
            currentApprovalInstanceId: true,
            title: true,
            periodStartDate: true,
            periodEndDate: true,
            ourCompanyTotalCents: true,
            affiliateTotalCents: true,
            itemCount: true,
            createdByUserId: true,
            submittedByUserId: true,
            submittedAt: true,
            createdAt: true
          }
        });
        if (!row) return null;
        return {
          ...row,
          _meta: {
            summary: `${row.title}（${row.itemCount}笔）`,
            amountCents: row.ourCompanyTotalCents + row.affiliateTotalCents,
            handlerUserId: cleanProgressText(row.submittedByUserId ?? row.createdByUserId),
            submittedAt: toProgressIso(row.submittedAt ?? row.createdAt),
            targetPath: `/项目资金计划/${encodeURIComponent(id)}`
          } satisfies ApprovalProgressBusinessMeta
        };
      }
      case "payment_request": {
        const row = await db.paymentRequest.findUnique({ where: { id }, select: {
          projectId: true, contractId: true, contractVersionId: true, settlementId: true, affiliateContractFactId: true,
          sourceType: true, paymentSubjectType: true,
          code: true, status: true, paymentMatter: true, amountCalculationExplanation: true, requestedAmountCents: true, createdAt: true
        } });
        if (!row) return null;
        const [contract, version] = await Promise.all([
          row.contractId && typeof db.contract?.findUnique === "function"
            ? db.contract.findUnique({
                where: { id: row.contractId },
                select: { name: true, counterparty: true, companyEntityName: true, contractTypeKey: true }
              })
            : Promise.resolve(null),
          row.contractVersionId && typeof db.contractVersion?.findUnique === "function"
            ? db.contractVersion.findUnique({
                where: { id: row.contractVersionId },
                select: { signingSubjectType: true, companyEntityNameSnapshot: true, affiliateNameSnapshot: true, settlementMode: true }
              })
            : Promise.resolve(null)
        ]);
        const affiliateFact =
          !contract &&
          row.affiliateContractFactId &&
          typeof db.projectAffiliateContractFact?.findUnique === "function"
            ? await db.projectAffiliateContractFact.findUnique({
                where: { id: row.affiliateContractFactId },
                select: { externalContractReference: true, counterpartyName: true, affiliateNameSnapshot: true, affiliateAssignmentId: true, contractType: true }
              })
            : null;
        let affiliatePayerName = cleanProgressText(affiliateFact?.affiliateNameSnapshot);
        if (
          !affiliatePayerName &&
          affiliateFact?.affiliateAssignmentId &&
          typeof db.projectAffiliateAssignment?.findUnique === "function"
        ) {
          const assignment = await db.projectAffiliateAssignment.findUnique({
            where: { id: affiliateFact.affiliateAssignmentId },
            select: { affiliateNameSnapshot: true }
          });
          affiliatePayerName = cleanProgressText(assignment?.affiliateNameSnapshot);
        }
        const matter = cleanProgressText(row.paymentMatter) ?? cleanProgressText(row.amountCalculationExplanation);
        const contractLabel =
          cleanProgressText(contract?.name) ??
          cleanProgressText(affiliateFact?.externalContractReference);
        const payerName =
          version?.signingSubjectType === "affiliate"
            ? (cleanProgressText(version.affiliateNameSnapshot) ??
                affiliatePayerName ??
                cleanProgressText(contract?.companyEntityName) ??
                cleanProgressText(version.companyEntityNameSnapshot))
            : (cleanProgressText(contract?.companyEntityName) ??
                cleanProgressText(version?.companyEntityNameSnapshot) ??
                affiliatePayerName);
        const payeeName =
          cleanProgressText(contract?.counterparty) ??
          cleanProgressText(affiliateFact?.counterpartyName);
        const summaryTags = buildPaymentSummaryTags({
          sourceType: row.sourceType,
          settlementId: row.settlementId,
          signingSubjectType: version?.signingSubjectType,
          paymentSubjectType: row.paymentSubjectType,
          affiliateContractFactId: row.affiliateContractFactId,
          contractTypeKey: contract?.contractTypeKey ?? affiliateFact?.contractType,
          settlementMode: version?.settlementMode,
          order: "nature_first"
        });
        return {
          ...row,
          _meta: {
            summary:
              [contractLabel, matter].filter(Boolean).join(" · ") ||
              contractLabel ||
              cleanProgressText(row.code),
            summaryTags,
            amountCents: toOptionalBigInt(row.requestedAmountCents),
            payerName,
            payeeName,
            submittedAt: toProgressIso(row.createdAt),
            targetPath: `/付款管理/${encodeURIComponent(id)}`
          } satisfies ApprovalProgressBusinessMeta
        };
      }
      case "temporary_contract_advance": {
        const row = await db.temporaryContractAdvance.findUnique({ where: { id }, select: {
          projectId: true, code: true, status: true, applicantUserId: true, payerCompanyNameSnapshot: true, payeeNameSnapshot: true,
          expectedContractSummary: true, urgencyReason: true, requestedAmountCents: true, createdAt: true
        } });
        if (!row) return null;
        return {
          ...row,
          _meta: {
            summary:
              [cleanProgressText(row.expectedContractSummary), cleanProgressText(row.urgencyReason)].filter(Boolean).join(" · ") ||
              cleanProgressText(row.payeeNameSnapshot) ||
              cleanProgressText(row.code),
            summaryTags: ["待补合同暂付"],
            amountCents: toOptionalBigInt(row.requestedAmountCents),
            payerName: cleanProgressText(row.payerCompanyNameSnapshot),
            payeeName: cleanProgressText(row.payeeNameSnapshot),
            handlerUserId: cleanProgressText(row.applicantUserId),
            submittedAt: toProgressIso(row.createdAt),
            targetPath: `/待补合同暂付款/${encodeURIComponent(id)}`
          } satisfies ApprovalProgressBusinessMeta
        };
      }
      case "external_contract_application": {
        const row = await db.externalContractApplication.findUnique({
          where: { id },
          select: {
            projectId: true, applicationCode: true, applicationType: true, contractTypeKey: true, contractName: true,
            summary: true, taxRateBps: true,
            affiliateNameSnapshot: true, companyEntityNameSnapshot: true, counterpartyName: true,
            amountCents: true, status: true, approvalInstanceId: true, applicantUserId: true, createdAt: true
          }
        });
        const isOutside = row?.applicationType === "outside";
        return row ? {
          projectId: row.projectId,
          code: row.applicationCode,
          status: row.status,
          approvalInstanceId: row.approvalInstanceId,
          applicantUserId: row.applicantUserId,
          _meta: {
            businessTypeLabel: isOutside ? "表外合同审批" : "对上合同审批",
            summary: formatExternalContractSummary(row.contractName, row.summary, row.applicationCode),
            summaryTags: buildSummaryTags([
              isOutside ? "表外" : "对上",
              formatContractTypeShortLabel(row.contractTypeKey, null, isOutside ? "outside" : "upward"),
              formatTaxRateBpsTag(row.taxRateBps)
            ]),
            amountCents: toOptionalBigInt(row.amountCents),
            payerName: cleanProgressText(row.affiliateNameSnapshot) ?? cleanProgressText(row.companyEntityNameSnapshot),
            payeeName: cleanProgressText(row.counterpartyName),
            handlerUserId: cleanProgressText(row.applicantUserId),
            submittedAt: toProgressIso(row.createdAt),
            targetPath: `/合同工作台/表外对上/${encodeURIComponent(id)}`
          } satisfies ApprovalProgressBusinessMeta
        } : null;
      }
      case "temporary_contract_advance_expense_conversion": {
        const conv = await db.temporaryContractAdvanceExpenseConversion.findUnique({
          where: { id },
          select: {
            code: true, status: true, amountCents: true, reason: true, requestedByUserId: true, createdAt: true,
            advance: { select: { id: true, projectId: true, code: true, payerCompanyNameSnapshot: true, payeeNameSnapshot: true } }
          }
        });
        return conv ? {
          projectId: conv.advance.projectId,
          code: conv.code,
          status: conv.status,
          requestedByUserId: conv.requestedByUserId,
          _meta: {
            summary: cleanProgressText(conv.reason) ?? `暂付款转无合同费用（原单 ${conv.advance.code}）`,
            amountCents: toOptionalBigInt(conv.amountCents),
            payerName: cleanProgressText(conv.advance.payerCompanyNameSnapshot),
            payeeName: cleanProgressText(conv.advance.payeeNameSnapshot),
            handlerUserId: cleanProgressText(conv.requestedByUserId),
            submittedAt: toProgressIso(conv.createdAt),
            targetPath: `/待补合同暂付款/${encodeURIComponent(conv.advance.id)}`
          } satisfies ApprovalProgressBusinessMeta
        } : null;
      }
      case "contract_work_completion": {
        const completion = await db.contractWorkCompletion.findUnique({ where: { id }, select: {
          contractVersionId: true, status: true, createdByUserId: true, work: true, amountYuan: true, createdAt: true
        } });
        const version = completion ? await db.contractVersion.findUnique({ where: { id: completion.contractVersionId }, select: { contractId: true, signingSubjectType: true, affiliateNameSnapshot: true, companyEntityNameSnapshot: true } }) : null;
        const contract = version ? await db.contract.findUnique({ where: { id: version.contractId }, select: { projectId: true, code: true, name: true, counterparty: true, companyEntityName: true, ownerUserId: true } }) : null;
        const payerName =
          version?.signingSubjectType === "affiliate" || version?.signingSubjectType === "upward"
            ? (cleanProgressText(version.affiliateNameSnapshot) ??
                cleanProgressText(contract?.companyEntityName) ??
                cleanProgressText(version.companyEntityNameSnapshot))
            : (cleanProgressText(contract?.companyEntityName) ??
                cleanProgressText(version?.companyEntityNameSnapshot));
        return contract ? {
          projectId: contract.projectId,
          code: contract.code ?? "合同履约确认",
          status: completion!.status,
          contractVersionId: completion!.contractVersionId,
          createdByUserId: completion!.createdByUserId,
          ownerUserId: contract.ownerUserId,
          _meta: {
            summary: cleanProgressText(completion!.work) ?? cleanProgressText(contract.name),
            amountCents: decimalYuanToCents(completion!.amountYuan),
            payerName,
            payeeName: cleanProgressText(contract.counterparty),
            handlerUserId: cleanProgressText(completion!.createdByUserId) ?? cleanProgressText(contract.ownerUserId),
            submittedAt: toProgressIso(completion!.createdAt),
            targetPath: `/合同管理/${encodeURIComponent(version!.contractId)}`
          } satisfies ApprovalProgressBusinessMeta
        } : null;
      }
      case "project_expense_request": {
        const row = await db.projectExpenseRequest.findUnique({ where: { id }, select: {
          projectId: true, code: true, expenseType: true, expenseSubtype: true, paymentSubject: true, counterpartyName: true,
          requestedAmountCents: true, status: true, applicantUserId: true, handlerUserId: true, createdAt: true
        } });
        if (!row) return null;
        const payerName =
          row.paymentSubject === "public_cash"
            ? "公共现金"
            : row.paymentSubject === "company"
              ? null
              : cleanProgressText(row.paymentSubject);
        return {
          ...row,
          _meta: {
            summary: cleanProgressText(row.paymentSubject) ?? cleanProgressText(row.code),
            amountCents: toOptionalBigInt(row.requestedAmountCents),
            payerName,
            payeeName: cleanProgressText(row.counterpartyName),
            handlerUserId: cleanProgressText(row.handlerUserId) ?? cleanProgressText(row.applicantUserId),
            submittedAt: toProgressIso(row.createdAt),
            targetPath: `/项目支出/${encodeURIComponent(row.projectId)}/${encodeURIComponent(id)}`
          } satisfies ApprovalProgressBusinessMeta
        };
      }
      case "expense_claim": {
        const row = await db.expenseClaim.findUnique({ where: { id }, select: {
          projectId: true, code: true, reason: true, requestedAmountCents: true,
          applicantUserId: true, applicantNameSnapshot: true,
          handledByUserId: true, handledByNameSnapshot: true,
          paymentSubject: true, paymentSubjectNameSnapshot: true, loanFundingChannel: true, companyEntityNameSnapshot: true,
          payeeNameSnapshot: true, submittedAt: true, createdAt: true,
          status: true, approvalInstanceId: true, claimType: true, generalProcurementId: true, linkedProcurementKind: true, actualPurchaseBatchId: true
        } });
        if (!row) return null;
        const claimLines =
          typeof db.expenseClaimLine?.findMany === "function"
            ? await db.expenseClaimLine.findMany({
                where: { expenseClaimId: id },
                orderBy: { sortOrder: "asc" },
                select: { evidenceType: true, receiptCount: true, expenseCategory: true }
              })
            : [];
        const lineSummary = summarizeExpenseClaimLines(claimLines);
        const applicantName = cleanProgressText(row.applicantNameSnapshot);
        const handlerName = cleanProgressText(row.handledByNameSnapshot);
        const payerName =
          cleanProgressText(row.paymentSubjectNameSnapshot) ??
          (row.paymentSubject === "public_cash" || row.loanFundingChannel === "public_cash"
            ? "公共现金"
            : cleanProgressText(row.companyEntityNameSnapshot));
        const payeeName =
          cleanProgressText(row.payeeNameSnapshot) ??
          (row.claimType === "reimbursement" || row.claimType === "loan" ? applicantName : null);
        return {
          ...row,
          _meta: {
            businessTypeLabel: resolveExpenseClaimBusinessTypeLabel(row),
            summary: cleanProgressText(row.reason) ?? cleanProgressText(row.code),
            summaryTags: buildSummaryTags([
              row.projectId ? null : "公司日常",
              lineSummary.invoiceSummary,
              lineSummary.primaryCategory
            ]),
            amountCents: toOptionalBigInt(row.requestedAmountCents),
            payerName,
            payeeName,
            applicantName,
            handlerName,
            handlerUserId: cleanProgressText(row.handledByUserId) ?? cleanProgressText(row.applicantUserId),
            submittedAt: toProgressIso(row.submittedAt ?? row.createdAt),
            targetPath: `/费用与报销/${encodeURIComponent(id)}`
          } satisfies ApprovalProgressBusinessMeta
        };
      }
      case "spot_procurement_version": {
        const version = await db.spotProcurementVersion.findUnique({ where: { id }, select: {
          procurementId: true, status: true, handlerUserId: true, reason: true, note: true,
          totalAmountCents: true, estimatedTotalAmount: true,
          supplierNameSnapshot: true, applicationNameSnapshot: true, purchaserNameSnapshot: true,
          submittedAt: true, createdAt: true
        } });
        const spot = version ? await db.spotProcurement.findUnique({ where: { id: version.procurementId }, select: {
          projectId: true, code: true, status: true, applicantUserId: true, handlerUserId: true, supplierNameSnapshot: true
        } }) : null;
        if (!spot || !version) return null;
        const lines =
          typeof db.spotProcurementLine?.findMany === "function"
            ? await db.spotProcurementLine.findMany({
                where: { versionId: id },
                orderBy: { sortOrder: "asc" },
                select: {
                  materialName: true,
                  quantity: true,
                  estimatedUnitPrice: true,
                  estimatedAmount: true,
                  invoiceMode: true,
                  invoiceType: true,
                  vatRateLabelSnapshot: true
                }
              })
            : [];
        const materialSummary = formatSpotMaterials(lines.map((line) => line.materialName));
        const reason = cleanProgressText(version.reason);
        const supplier = cleanProgressText(version.supplierNameSnapshot) ?? cleanProgressText(spot.supplierNameSnapshot);
        const summaryParts = [reason, materialSummary && materialSummary !== reason ? materialSummary : null]
          .filter((part): part is string => Boolean(part));
        const totalCents = toOptionalBigInt(version.totalAmountCents);
        const amountCents =
          totalCents !== null && totalCents !== 0n
            ? totalCents
            : version.estimatedTotalAmount !== null && version.estimatedTotalAmount !== undefined
              ? decimalYuanToCents(version.estimatedTotalAmount)
              : sumLineEstimatedCents(lines) ?? totalCents;
        const applicantName = cleanProgressText(version.applicationNameSnapshot);
        const purchaserName = cleanProgressText(version.purchaserNameSnapshot);
        const handlerName = purchaserName ?? applicantName;
        const invoiceTag = summarizeSpotProcurementVersionInvoiceTag(lines);
        return {
          ...spot,
          versionStatus: version.status,
          procurementStatus: spot.status,
          versionHandlerUserId: version.handlerUserId,
          _meta: {
            summary: summaryParts.join(" · ") || cleanProgressText(version.note) || supplier || cleanProgressText(spot.code),
            summaryTags: buildSummaryTags([invoiceTag]),
            amountCents,
            payeeName: supplier,
            purchaserName,
            applicantName,
            handlerName,
            handlerUserId: cleanProgressText(version.handlerUserId) ?? cleanProgressText(spot.handlerUserId),
            submittedAt: toProgressIso(version.submittedAt ?? version.createdAt),
            targetPath: `/零星采购/${encodeURIComponent(version.procurementId)}`
          } satisfies ApprovalProgressBusinessMeta
        };
      }
      case "spot_procurement_payment": {
        const row = await db.spotProcurementPayment.findUnique({ where: { id }, select: {
          projectId: true, procurementVersionId: true, code: true, status: true, handlerUserId: true, createdByUserId: true,
          settlementAmountCents: true, supplierBalanceAmountCents: true,
          payerCompanyNameSnapshot: true, payerAccountKind: true, originalDebtorCompanyName: true,
          payeeNameSnapshot: true, merchantNameSnapshot: true,
          paymentNote: true, submittedAt: true, createdAt: true
        } });
        if (!row) return null;
        const [version, versionLines, paymentLines] = await Promise.all([
          row.procurementVersionId && typeof db.spotProcurementVersion?.findUnique === "function"
            ? db.spotProcurementVersion.findUnique({
                where: { id: row.procurementVersionId },
                select: { purchaserNameSnapshot: true, applicationNameSnapshot: true }
              })
            : Promise.resolve(null),
          row.procurementVersionId && typeof db.spotProcurementLine?.findMany === "function"
            ? db.spotProcurementLine.findMany({
                where: { versionId: row.procurementVersionId },
                orderBy: { sortOrder: "asc" },
                select: { id: true, materialName: true }
              })
            : Promise.resolve([]),
          typeof db.spotProcurementPaymentLine?.findMany === "function"
            ? db.spotProcurementPaymentLine.findMany({
                where: { paymentId: id },
                orderBy: { sortOrder: "asc" },
                select: { procurementLineId: true, expectedInvoiceCondition: true, vatRateLabelSnapshot: true }
              })
            : Promise.resolve([])
        ]);
        const lineNameById = new Map(versionLines.map((line) => [line.id, line.materialName]));
        const paidMaterialNames = paymentLines
          .map((line) => lineNameById.get(line.procurementLineId))
          .filter((name): name is string => Boolean(name));
        const materialSummary = formatItemListSummary(
          paidMaterialNames.length ? paidMaterialNames : versionLines.map((line) => line.materialName)
        );
        const invoiceTag = summarizeSpotPaymentInvoiceTag(paymentLines);
        const payerName =
          cleanProgressText(row.payerCompanyNameSnapshot) ??
          (row.payerAccountKind === "public_cash"
            ? "公共现金"
            : cleanProgressText(row.originalDebtorCompanyName));
        const payeeName = cleanProgressText(row.payeeNameSnapshot) ?? cleanProgressText(row.merchantNameSnapshot);
        const purchaserName = cleanProgressText(version?.purchaserNameSnapshot);
        const applicantName = cleanProgressText(version?.applicationNameSnapshot);
        return {
          ...row,
          _meta: {
            summary: formatSpotPaymentSummary(materialSummary, row.paymentNote, payeeName, row.code),
            summaryTags: buildSummaryTags([invoiceTag]),
            amountCents: toOptionalBigInt(row.settlementAmountCents),
            payerName,
            payeeName,
            purchaserName,
            applicantName,
            handlerUserId: cleanProgressText(row.handlerUserId) ?? cleanProgressText(row.createdByUserId),
            submittedAt: toProgressIso(row.submittedAt ?? row.createdAt),
            targetPath: `/零星材料付款/${encodeURIComponent(id)}`
          } satisfies ApprovalProgressBusinessMeta
        };
      }
      case "project_financing_quota": {
        const row = await db.projectFinancingQuota.findUnique({ where: { id }, select: {
          projectId: true, requestedByRoleKey: true, requestedByUserId: true, status: true, amountCents: true, reason: true, createdAt: true
        } });
        if (!row) return null;
        return {
          ...row,
          _meta: {
            summary: cleanProgressText(row.reason) ?? "临时融资额度申请",
            amountCents: toOptionalBigInt(row.amountCents),
            handlerUserId: cleanProgressText(row.requestedByUserId),
            submittedAt: toProgressIso(row.createdAt),
            targetPath: `/项目经营?projectId=${encodeURIComponent(row.projectId)}`
          } satisfies ApprovalProgressBusinessMeta
        };
      }
      case "project_settlement_exception_quota": {
        const row = await db.projectSettlementExceptionQuota.findUnique({ where: { id }, select: {
          projectId: true, requestedByUserId: true, status: true, amountCents: true, reason: true, createdAt: true
        } });
        if (!row) return null;
        return {
          ...row,
          _meta: {
            summary: cleanProgressText(row.reason) ?? "超结算付款例外额度",
            amountCents: toOptionalBigInt(row.amountCents),
            handlerUserId: cleanProgressText(row.requestedByUserId),
            submittedAt: toProgressIso(row.createdAt),
            targetPath: `/项目经营?projectId=${encodeURIComponent(row.projectId)}`
          } satisfies ApprovalProgressBusinessMeta
        };
      }
      case "fund_account_balance_registration": {
        if (typeof db.fundAccountBalanceRegistration?.findUnique !== "function") return null;
        const row = await db.fundAccountBalanceRegistration.findUnique({
          where: { id },
          select: { accountId: true, status: true, kind: true, approvalInstanceId: true, createdByUserId: true, evidenceReference: true, reason: true, balanceYuan: true, createdAt: true }
        });
        return row ? {
          ...row,
          projectId: null,
          code: row.evidenceReference || "资金余额核对更正",
          _meta: {
            summary: cleanProgressText(row.reason) ?? cleanProgressText(row.evidenceReference) ?? "资金余额核对更正",
            amountCents: decimalYuanToCents(row.balanceYuan),
            handlerUserId: cleanProgressText(row.createdByUserId),
            submittedAt: toProgressIso(row.createdAt),
            targetPath: `/资金余额复核/${encodeURIComponent(id)}`
          } satisfies ApprovalProgressBusinessMeta
        } : null;
      }
      case "registered_principal_return": {
        if (typeof db.registeredPrincipalReturnApplication?.findUnique !== "function") return null;
        const row = await db.registeredPrincipalReturnApplication.findUnique({
          where: { id },
          select: { projectId: true, contributorName: true, status: true, approvalInstanceId: true, createdByUserId: true, requestedYuan: true, reason: true, createdAt: true }
        });
        return row ? {
          ...row,
          code: row.contributorName ? `垫资本金归还 · ${row.contributorName}` : "垫资本金归还",
          _meta: {
            summary: cleanProgressText(row.reason) ?? (row.contributorName ? `垫资本金归还（${row.contributorName}）` : "垫资本金归还"),
            amountCents: decimalYuanToCents(row.requestedYuan),
            payeeName: cleanProgressText(row.contributorName),
            handlerUserId: cleanProgressText(row.createdByUserId),
            submittedAt: toProgressIso(row.createdAt),
            targetPath: `/垫资本金归还/${encodeURIComponent(id)}`
          } satisfies ApprovalProgressBusinessMeta
        } : null;
      }
      case "outbound_loan": {
        if (typeof db.outboundLoan?.findUnique !== "function") return null;
        const row = await db.outboundLoan.findUnique({
          where: { id },
          select: {
            projectId: true, code: true, entryMode: true, borrowerNameSnapshot: true,
            accountNameSnapshot: true, fundingChannel: true, preferredFundingChannel: true, externalChannelLabel: true,
            reason: true, amountYuan: true, status: true, approvalInstanceId: true, createdByUserId: true, createdAt: true
          }
        });
        const payerName = row
          ? (cleanProgressText(row.accountNameSnapshot) ??
            (row.fundingChannel === "public_cash" || row.preferredFundingChannel === "public_cash"
              ? "公共现金"
              : cleanProgressText(row.externalChannelLabel)))
          : null;
        return row ? {
          ...row,
          code: row.borrowerNameSnapshot ? `${row.code} · ${row.borrowerNameSnapshot}` : row.code,
          _meta: {
            summary: cleanProgressText(row.reason) ?? cleanProgressText(row.code),
            amountCents: decimalYuanToCents(row.amountYuan),
            payerName,
            payeeName: cleanProgressText(row.borrowerNameSnapshot),
            handlerUserId: cleanProgressText(row.createdByUserId),
            submittedAt: toProgressIso(row.createdAt),
            targetPath: `/借款总台账/对外出借/${encodeURIComponent(id)}`
          } satisfies ApprovalProgressBusinessMeta
        } : null;
      }
      case "outbound_loan_write_off": {
        if (typeof db.outboundLoanWriteOff?.findUnique !== "function") return null;
        const row = await db.outboundLoanWriteOff.findUnique({
          where: { id },
          select: {
            projectId: true, code: true, borrowerNameSnapshot: true, fundingChannel: true,
            sourceCompanyEntity: { select: { name: true } },
            reason: true, amountYuan: true, status: true, approvalInstanceId: true, requestedByUserId: true, createdAt: true
          }
        });
        const payerName = row
          ? (row.fundingChannel === "public_cash"
            ? "公共现金"
            : cleanProgressText((row as { sourceCompanyEntity?: { name?: string | null } | null }).sourceCompanyEntity?.name))
          : null;
        return row ? {
          ...row,
          code: row.borrowerNameSnapshot ? `${row.code} · ${row.borrowerNameSnapshot}` : row.code,
          _meta: {
            summary: cleanProgressText(row.reason) ?? cleanProgressText(row.code),
            amountCents: decimalYuanToCents(row.amountYuan),
            payerName,
            payeeName: cleanProgressText(row.borrowerNameSnapshot),
            handlerUserId: cleanProgressText(row.requestedByUserId),
            submittedAt: toProgressIso(row.createdAt),
            targetPath: `/借款总台账/坏账核销/${encodeURIComponent(id)}`
          } satisfies ApprovalProgressBusinessMeta
        } : null;
      }
      case "actual_purchase_batch_correction": {
        if (typeof db.actualPurchaseBatchCorrection?.findUnique !== "function") return null;
        const row = await db.actualPurchaseBatchCorrection.findUnique({
          where: { id },
          select: { batchId: true, status: true, requestedByUserId: true, reason: true, correctedTotalAmountCents: true, createdAt: true }
        });
        if (!row) return null;
        const batch = typeof db.actualPurchaseBatch?.findUnique === "function"
          ? await db.actualPurchaseBatch.findUnique({
              where: { id: row.batchId },
              select: { projectId: true, supplierName: true, status: true }
            })
          : null;
        return {
          ...row,
          projectId: batch?.projectId ?? null,
          batchStatus: batch?.status ?? null,
          code: batch?.supplierName ? `实际采购更正 · ${batch.supplierName}` : "实际采购批次成本更正",
          _meta: {
            summary: cleanProgressText(row.reason) ?? cleanProgressText(batch?.supplierName) ?? "实际采购批次成本更正",
            amountCents: toOptionalBigInt(row.correctedTotalAmountCents),
            payeeName: cleanProgressText(batch?.supplierName),
            handlerUserId: cleanProgressText(row.requestedByUserId),
            submittedAt: toProgressIso(row.createdAt),
            targetPath: "/零星采购工作台"
          } satisfies ApprovalProgressBusinessMeta
        };
      }
      default: return null;
    }
  }

  async listActiveOverdueCandidates(db: Db, minElapsedMs: number, now: Date) {
    const candidates: Array<{ dutyKey: string; enteredAt: Date; recipientIds: string[] }> = [];
    let cursor: string | undefined;
    let directory: ApprovalDirectorySnapshot | undefined;
    for (;;) {
      const rounds = await db.approvalInstance.findMany({
        where: {
          status: { in: [...ACTIVE] },
          flowType: { not: "formal_approval_evidence" }
        },
        orderBy: { id: "asc" },
        take: 100,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {})
      });
      if (!rounds.length) break;
      directory ??= await this.loadDirectorySnapshot(db);
      for (const round of rounds) {
        cursor = round.id;
        try {
          const ctx = await this.context(db, round.id, null, false, round, directory);
          if (ctx.retiredReminderReason || (ctx.business.projectId && !ctx.project?.isActive)) continue;
          const activeRecipients = ctx.pending.filter(user => user.isActive).map(user => user.id);
          if (!activeRecipients.length) continue;
          const transitionActions = new Set([
            "submit",
            "resubmit",
            "approve",
            "return_to_previous",
            "reject_previous",
            "payer_changed_reapproval"
          ]);
          const lastTransition = [...ctx.logs].reverse().find(log => transitionActions.has(log.action));
          const enteredAt = lastTransition?.createdAt ?? round.createdAt;
          if (now.getTime() - enteredAt.getTime() < minElapsedMs) continue;
          const returnEpoch = ctx.logs.filter(
            log => log.action === "return_to_previous" || log.action === "reject_previous"
          ).length;
          candidates.push({
            dutyKey:
              returnEpoch > 0
                ? `approval:${round.id}:node:${round.currentNodeIndex}:r${returnEpoch}`
                : `approval:${round.id}:node:${round.currentNodeIndex}`,
            enteredAt,
            recipientIds: activeRecipients
          });
        } catch (error) {
          if (!(error instanceof NotFoundException)) throw error;
        }
      }
      if (rounds.length < 100) break;
    }
    return candidates;
  }

  async transitionSmsDuties(db: Db, id: string, correction: boolean) {
    const round = await db.approvalInstance.findUnique({ where: { id } });
    const flowTypes: Record<string, string[]> = {
      project_expense_request: ["project_expense.approve"],
      project_financing_quota: ["project_financing_quota.approve"],
      project_settlement_exception_quota: ["settlement_exception_quota.approve"],
      fund_execution_case: ["fund_execution_case.approve"],
      external_contract_application: ["external_contract_outside", "external_contract_upward"],
      project_fund_plan: ["payment_plan.approve"]
    };
    if (!round || !Object.hasOwn(flowTypes, round.businessType) || !flowTypes[round.businessType].includes(round.flowType)) return [];
    const fundExecution = round.businessType === "fund_execution_case";
    const externalContract = round.businessType === "external_contract_application";
    const paymentPlan = round.businessType === "project_fund_plan";
    if (externalContract) {
      if (correction ? !["returned", "returned_to_applicant", "rejected"].includes(round.status) : round.status !== "in_progress") return [];
    } else if (round.status !== (correction ? (fundExecution ? "returned_to_applicant" : "rejected") : "in_progress")) {
      return [];
    }
    const latest = await db.approvalInstance.findFirst({
      where: { businessId: round.businessId, businessType: round.businessType, flowType: round.flowType },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true }
    });
    if (latest?.id !== id) return [];
    const ctx = await this.context(db, id, null, false, round);
    if (ctx.retiredReminderReason || !("status" in ctx.business) || (ctx.business.projectId && !ctx.project?.isActive)) return [];
    if (fundExecution) {
      if (!("approvalInstanceId" in ctx.business) || ctx.business.approvalInstanceId !== id ||
          !(correction ? ["submitted", "draft"].includes(ctx.business.status) : ctx.business.status === "submitted")) return [];
    } else if (externalContract) {
      if (!("approvalInstanceId" in ctx.business) || ctx.business.approvalInstanceId !== id ||
          !(correction ? ["returned_for_revision", "rejected"].includes(ctx.business.status) : ctx.business.status === "in_approval")) return [];
    } else if (paymentPlan) {
      if (!("currentApprovalInstanceId" in ctx.business) || ctx.business.currentApprovalInstanceId !== id ||
          ctx.business.status !== (correction ? "rejected" : "in_approval")) return [];
    } else if (ctx.business.status !== (correction ? "rejected" : "approval_pending")) {
      return [];
    }
    if (correction) {
      const action = fundExecution || (externalContract && ["returned", "returned_to_applicant"].includes(round.status)) ? "return_to_applicant" : "reject";
      if (!ctx.logs.some(log => log.action === action)) return [];
      const applicant = ctx.byId.get(round.applicantUserId);
      return applicant?.isActive ? [{ duty: "correction", recipients: [applicant] }] : [];
    }
    return activeApprovalNodeIndexes(round.frozenNodes, round.currentNodeIndex).map(duty => ({
      duty, recipients: ctx.currentPendingByDuty?.[duty] ?? ctx.pending.filter(user => ctx.nodeIds[duty]?.includes(user.id))
    }));
  }

  private async loadDirectorySnapshot(db: Db): Promise<ApprovalDirectorySnapshot> {
    const [users, positions, globalAssignments] = await Promise.all([
      db.user.findMany({ select: { id: true, name: true, phone: true, isActive: true } }),
      loadAllPositionsCached(db),
      db.userPosition.findMany({ where: { projectId: null } })
    ]);
    const byId = new Map(users.map(u => [u.id, u]));
    const positionKeys = new Map(positions.map(p => [p.id, p.key as RoleKey]));
    const globalRoleKeysByUser = new Map<string, RoleKey[]>();
    for (const a of globalAssignments) {
      if (a.projectId) continue;
      const roleKey = positionKeys.get(a.positionId);
      if (!roleKey) continue;
      const list = globalRoleKeysByUser.get(a.userId);
      if (list) list.push(roleKey);
      else globalRoleKeysByUser.set(a.userId, [roleKey]);
    }
    return {
      users,
      byId,
      positionKeys,
      globalRoleKeysByUser,
      projectRoleKeysByProject: new Map(),
      projectById: new Map()
    };
  }

  private loadProjectRoleKeys(db: Db, directory: ApprovalDirectorySnapshot, projectId: string): Promise<Map<string, RoleKey[]>> {
    const existing = directory.projectRoleKeysByProject.get(projectId);
    if (existing) return existing;
    const loaded = Promise.all([
      db.userPosition.findMany({ where: { projectId } }),
      db.projectMember.findMany({ where: { projectId } })
    ]).then(([projectAssignments, members]) => {
      const byUser = new Map<string, RoleKey[]>();
      for (const a of projectAssignments) {
        if (a.projectId !== projectId) continue;
        const roleKey = directory.positionKeys.get(a.positionId);
        if (!roleKey) continue;
        const list = byUser.get(a.userId);
        if (list) list.push(roleKey);
        else byUser.set(a.userId, [roleKey]);
      }
      for (const m of members) {
        const list = byUser.get(m.userId);
        if (list) list.push(m.positionKey as RoleKey);
        else byUser.set(m.userId, [m.positionKey as RoleKey]);
      }
      return byUser;
    });
    directory.projectRoleKeysByProject.set(projectId, loaded);
    return loaded;
  }

  private loadProject(db: Db, directory: ApprovalDirectorySnapshot, projectId: string): Promise<{ name: string; isActive: boolean } | null> {
    const existing = directory.projectById.get(projectId);
    if (existing) return existing;
    const loaded = db.project.findUnique({ where: { id: projectId }, select: { name: true, isActive: true } });
    directory.projectById.set(projectId, loaded);
    return loaded;
  }

  private async context(
    db: Db,
    id: string,
    actorId: string | null,
    allowViewer = false,
    loadedRound?: ApprovalInstance,
    directory?: ApprovalDirectorySnapshot,
    preloadedLogs?: Awaited<ReturnType<Db["approvalActionLog"]["findMany"]>>
  ) {
    const instance = loadedRound ?? await db.approvalInstance.findUnique({ where: { id } });
    if (!instance) throw new NotFoundException("审批流程不存在或无权查看");
    const business = await this.business(db, instance);
    if (!business) throw new NotFoundException("审批流程不存在或无权查看");
    const projectId = business.projectId;
    const parallelExpense = instance.businessType === "expense_claim" &&
      instance.flowType === "expense_claim.approve" &&
      (isParallelApprovalRound(instance.frozenNodes) || isSerialApprovalRound(instance.frozenNodes)) &&
      "claimType" in business && supportsExpenseParallelApproval(business);
    const expenseUnavailable = parallelExpense && (
      business.status !== "approval_pending" || business.approvalInstanceId !== instance.id || instance.status !== "in_progress"
    );
    const parallelGeneral = instance.businessType === "general_procurement" && "requestProtocolVersion" in business && business.requestProtocolVersion === 2 && (isParallelApprovalRound(instance.frozenNodes) || isSerialApprovalRound(instance.frozenNodes));
    const contractRound = instance.businessType === "contract_version" && instance.flowType === "contract.approve" &&
      instance.status === "in_progress" && "numericProtocolVersion" in business && business.numericProtocolVersion === 2;
    const contractSnapshot = contractRound ? contractRoundSubmissionSnapshot(instance.frozenNodes) : null;
    const contractDutyIndexes = contractSnapshot ? activeApprovalNodeIndexes(instance.frozenNodes, instance.currentNodeIndex) : [];
    const allFrozenNodeIndexes = Array.isArray(instance.frozenNodes) ? instance.frozenNodes.map((_, index) => index) : [];
    const delegationQuery = { where: { enabled: true, startsAt: { lte: new Date() }, endsAt: { gt: new Date() }, OR: [
      { actionKey: null, resourceType: null, resourceId: null },
      ...(instance.businessType === "spot_procurement_version" && (isParallelApprovalRound(instance.frozenNodes) || isSerialApprovalRound(instance.frozenNodes)) ? allFrozenNodeIndexes.map(index => ({actionKey: "spot_procurement.approve", resourceType: SPOT_APPROVAL_DUTY_RESOURCE, resourceId: spotApprovalDutyId(instance.id, index)})) : []),
      ...(parallelGeneral ? allFrozenNodeIndexes.map(index => ({ actionKey: "general_procurement.approve", resourceType: GENERAL_REQUEST_DUTY_RESOURCE, resourceId: generalRequestDutyId(instance.id, index) })) : []),
      ...(contractSnapshot ? allFrozenNodeIndexes.map(index => ({ actionKey: "contract.approve", resourceType: CONTRACT_PARALLEL_DUTY_RESOURCE, resourceId: contractParallelDutyId(instance.id, index) })) : []),
      ...(instance.businessType === "fund_execution_case" ? [{ actionKey: "fund_execution_case.approve", resourceType: "fund_execution_case", resourceId: instance.businessId }] : []),
      ...(instance.businessType === "fund_account_balance_registration" ? [{ actionKey: "fund_account.balance.review", resourceType: "fund_account_balance_review_duty", resourceId: `${instance.id}:0` }] : []),
      ...(instance.businessType === "registered_principal_return" ? allFrozenNodeIndexes.map(index => ({ actionKey: "fund_account.principal_return.review", resourceType: "registered_principal_return", resourceId: `${instance.id}:${index}` })) : []),
      ...(instance.businessType === "outbound_loan" ? allFrozenNodeIndexes.map(index => ({ actionKey: "outbound_loan.review", resourceType: "outbound_loan", resourceId: `${instance.id}:${index}` })) : []),
      ...(instance.businessType === "outbound_loan_write_off" ? allFrozenNodeIndexes.map(index => ({ actionKey: "outbound_loan_write_off.review", resourceType: "outbound_loan_write_off", resourceId: `${instance.id}:${index}` })) : [])
    ] } };
    let users: ApprovalDirectoryUser[];
    let byId: Map<string, ApprovalDirectoryUser>;
    let globalRoleKeysByUser: Map<string, RoleKey[]>;
    let projectRoleKeysByUser: Map<string, RoleKey[]>;
    let logs: Awaited<ReturnType<Db["approvalActionLog"]["findMany"]>>;
    let delegations: Awaited<ReturnType<Db["approvalDelegation"]["findMany"]>>;
    let project: { name: string; isActive: boolean } | null;
    if (directory) {
      [projectRoleKeysByUser, logs, delegations, project] = await Promise.all([
        projectId ? this.loadProjectRoleKeys(db, directory, projectId) : Promise.resolve(new Map<string, RoleKey[]>()),
        preloadedLogs !== undefined
          ? Promise.resolve(preloadedLogs)
          : db.approvalActionLog.findMany({ where: { approvalInstanceId: id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
        db.approvalDelegation.findMany(delegationQuery),
        projectId ? this.loadProject(db, directory, projectId) : Promise.resolve(null)
      ]);
      users = directory.users;
      byId = directory.byId;
      globalRoleKeysByUser = directory.globalRoleKeysByUser;
    } else {
      const [loadedUsers, positions, assignments, members, loadedLogs, loadedDelegations, loadedProject] = await Promise.all([
        db.user.findMany({ select: { id: true, name: true, phone: true, isActive: true } }),
        loadAllPositionsCached(db),
        db.userPosition.findMany({ where: { OR: [{ projectId: null }, ...(projectId ? [{ projectId }] : [])] } }),
        projectId ? db.projectMember.findMany({ where: { projectId } }) : Promise.resolve([]),
        preloadedLogs !== undefined
          ? Promise.resolve(preloadedLogs)
          : db.approvalActionLog.findMany({ where: { approvalInstanceId: id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
        db.approvalDelegation.findMany(delegationQuery),
        projectId ? db.project.findUnique({ where: { id: projectId }, select: { name: true, isActive: true } }) : Promise.resolve(null)
      ]);
      users = loadedUsers;
      byId = new Map(users.map(u => [u.id, u]));
      const positionKeys = new Map(positions.map(p => [p.id, p.key as RoleKey]));
      globalRoleKeysByUser = new Map<string, RoleKey[]>();
      projectRoleKeysByUser = new Map<string, RoleKey[]>();
      for (const a of assignments) {
        const roleKey = positionKeys.get(a.positionId);
        if (!roleKey) continue;
        if (!a.projectId) {
          const list = globalRoleKeysByUser.get(a.userId);
          if (list) list.push(roleKey);
          else globalRoleKeysByUser.set(a.userId, [roleKey]);
        } else if (projectId && a.projectId === projectId) {
          const list = projectRoleKeysByUser.get(a.userId);
          if (list) list.push(roleKey);
          else projectRoleKeysByUser.set(a.userId, [roleKey]);
        }
      }
      for (const m of members) {
        const list = projectRoleKeysByUser.get(m.userId);
        if (list) list.push(m.positionKey as RoleKey);
        else projectRoleKeysByUser.set(m.userId, [m.positionKey as RoleKey]);
      }
      logs = loadedLogs;
      delegations = loadedDelegations;
      project = loadedProject;
    }
    if (actorId !== null && !byId.get(actorId)?.isActive) throw new NotFoundException("审批流程不存在或无权查看");
    const roles = new Map<string, ApprovalActorRoleScopes>();
    for (const user of users) roles.set(user.id, {
      globalRoleKeys: globalRoleKeysByUser.get(user.id) ?? [],
      projectRoleKeys: projectRoleKeysByUser.get(user.id) ?? []
    });
    const allRoles = (userId: string) => ["project_expense_request", "spot_procurement_version", "spot_procurement_payment"].includes(instance.businessType) ? resolveEffectiveRoleKeys(roles.get(userId)?.globalRoleKeys ?? [], roles.get(userId)?.projectRoleKeys ?? []) : [...(roles.get(userId)?.globalRoleKeys ?? []), ...(roles.get(userId)?.projectRoleKeys ?? [])];
    const legacyContractParallel = instance.businessType === "contract_version" && isLegacyContractParallelRound(instance.frozenNodes);
    const supportsGlobalDelegation = !legacyContractParallel &&
      ["contract_version", "external_contract_application", "settlement", "payment_request", "project_fund_plan", "fund_execution_case", "contract_work_completion"].includes(instance.businessType);
    const parallelSpot = instance.businessType === "spot_procurement_version" &&
      (isParallelApprovalRound(instance.frozenNodes) || isSerialApprovalRound(instance.frozenNodes));
    const scopedFundBalanceReview = instance.businessType === "fund_account_balance_registration";
    const scopedPrincipalReturn = instance.businessType === "registered_principal_return";
    const scopedOutboundLoan = instance.businessType === "outbound_loan";
    const scopedOutboundLoanWriteOff = instance.businessType === "outbound_loan_write_off";
    const activeDelegatorsFor = (userId: string, nodeIndex = instance.currentNodeIndex) => supportsGlobalDelegation || parallelSpot || scopedFundBalanceReview || scopedPrincipalReturn || scopedOutboundLoan || scopedOutboundLoanWriteOff ? delegations
      .filter(d => d.toUserId === userId && byId.get(d.fromUserId)?.isActive && (parallelSpot
        ? d.actionKey === "spot_procurement.approve" && d.resourceType === SPOT_APPROVAL_DUTY_RESOURCE && d.resourceId === spotApprovalDutyId(instance.id, nodeIndex)
        : scopedFundBalanceReview
          ? d.actionKey === "fund_account.balance.review" && d.resourceType === "fund_account_balance_review_duty" && d.resourceId === `${instance.id}:0`
          : scopedPrincipalReturn
            ? d.actionKey === "fund_account.principal_return.review" && d.resourceType === "registered_principal_return" && d.resourceId === `${instance.id}:${nodeIndex}`
            : scopedOutboundLoan
              ? d.actionKey === "outbound_loan.review" && d.resourceType === "outbound_loan" && d.resourceId === `${instance.id}:${nodeIndex}`
              : scopedOutboundLoanWriteOff
                ? d.actionKey === "outbound_loan_write_off.review" && d.resourceType === "outbound_loan_write_off" && d.resourceId === `${instance.id}:${nodeIndex}`
                : ((d.actionKey == null && d.resourceType == null && d.resourceId == null) || (instance.businessType === "fund_execution_case" && d.actionKey === "fund_execution_case.approve" && d.resourceType === "fund_execution_case" && d.resourceId === instance.businessId))))
      .map(d => ({ userId: d.fromUserId, roleKeys: allRoles(d.fromUserId), roleScopes: roles.get(d.fromUserId) })) : [];
    const hasAssignmentReceipt = (assignment: Record<string, unknown>) => logs.some(log => {
      const metadata = object(log.metadata);
      return ["transfer", "delegate"].includes(log.action) &&
        (log.actorUserId === assignment.fromUserId || log.representedUserId === assignment.fromUserId) &&
        metadata.fromUserId === assignment.fromUserId && metadata.toUserId === assignment.toUserId && metadata.fromRoleKey === assignment.fromRoleKey;
    });
    const validAssignment = (node: FrozenApprovalNode, value: unknown) => {
      const assignment = object(value);
      if (legacyContractParallel || parallelExpense ||
          !["contract_version", "external_contract_application", "settlement", "payment_request", "project_fund_plan", "expense_claim", "fund_execution_case", "contract_work_completion"].includes(instance.businessType)) return false;
      if (typeof assignment.fromUserId !== "string" || typeof assignment.toUserId !== "string" || typeof assignment.fromRoleKey !== "string") return false;
      if (!strings(node.roleKeys).includes(assignment.fromRoleKey)) return false;
      if (!isGovernedFrozenApprovalNode(node)) return allRoles(assignment.fromUserId).includes(assignment.fromRoleKey as RoleKey) || hasAssignmentReceipt(assignment);
      const identity = resolveApprovalReviewIdentity({
        node: { ...node, approvedRoleKeys: [], assignments: [assignment] }, actorUserId: assignment.toUserId, actorRoleKeys: []
      });
      return identity?.viaAssignment === true && identity.representedUserId === assignment.fromUserId;
    };
    const ordinaryParallelPayment = instance.businessType === "payment_request" && instance.flowType === "payment.approve" &&
      isOrdinaryPaymentParallelRound(instance.frozenNodes);
    const delegationPrincipals = ordinaryParallelPayment
      ? new Map(users.filter(user => user.isActive).map(user => [user.id, roles.get(user.id)])) : undefined;
    const activeOrdinaryDuties = ordinaryParallelPayment && ACTIVE.has(instance.status)
      ? activeApprovalNodeIndexes(instance.frozenNodes, instance.currentNodeIndex) : [];
    // Invalid assignment metadata must not create a new reader or SMS recipient.
    const rawNodes = Array.isArray(instance.frozenNodes) ? instance.frozenNodes.map((value, index) => {
      const node = object(value) as FrozenApprovalNode;
      const assignments = Array.isArray(node.assignments) ? node.assignments.filter(assignment =>
        (!ordinaryParallelPayment || object(assignment).kind !== "delegate" ||
          (delegationPrincipals && activeOrdinaryDuties.includes(index) &&
            isLiveOrdinaryPaymentDelegation(node, assignment, index, delegationPrincipals))) &&
        validAssignment(node, assignment)
      ) : [];
      return { ...node, assignments };
    }) : [];
    const legacyCandidates = (node: FrozenApprovalNode) => users.filter(u => u.isActive && resolveApprovalReviewIdentity({ node: { ...node, approvedRoleKeys: [] }, actorUserId: u.id, actorRoleKeys: allRoles(u.id), actorRoleScopes: roles.get(u.id), legacyContractRoute: instance.businessType === "contract_version" })).map(u => u.id);
    const generalNodeIds: string[][] = [];
    if (parallelGeneral && "scope" in business && "requestProtocolVersion" in business) {
      const visibility = new ProjectVisibilityService(this.prisma);
      const activeGeneralSet = new Set(activeApprovalNodeIndexes(instance.frozenNodes, instance.currentNodeIndex));
      for (const [index, node] of rawNodes.entries()) {
        const ids: string[] = [];
        if (isApprovalDutyComplete(node as unknown as Record<string, unknown>)) {
          ids.push(...logs.filter(log => log.action === "approve" && strings(node.roleKeys).includes(log.approvedRoleKey ?? "")).map(log => log.actorUserId));
        } else {
          const nodeRoleKeys = strings(node.roleKeys);
          const dutyResourceId = generalRequestDutyId(instance.id, index);
          const dutyDelegations = delegations.filter(
            d => d.actionKey === "general_procurement.approve" &&
              d.resourceType === GENERAL_REQUEST_DUTY_RESOURCE &&
              d.resourceId === dutyResourceId
          );
          const delegateUserIds = new Set(dutyDelegations.map(d => d.toUserId));
          const hasDirectGeneralRole = (userId: string) => {
            const scope = roles.get(userId);
            if (!scope) return false;
            if (scope.globalRoleKeys.includes("super_admin") || scope.projectRoleKeys.includes("super_admin")) return false;
            return (
              (nodeRoleKeys.includes("comprehensive_director") &&
                (scope.globalRoleKeys.includes("comprehensive_director") ||
                  Boolean(projectId && scope.projectRoleKeys.includes("comprehensive_director")))) ||
              (nodeRoleKeys.includes("project_manager") &&
                Boolean(projectId && scope.projectRoleKeys.includes("project_manager")))
            );
          };
          for (const user of users) {
            if (!user.isActive) continue;
            const userScope = roles.get(user.id);
            if (userScope?.globalRoleKeys.includes("super_admin") || userScope?.projectRoleKeys.includes("super_admin")) continue;
            const hasDirectRole = hasDirectGeneralRole(user.id);
            if (!hasDirectRole && !delegateUserIds.has(user.id)) continue;
            if (activeGeneralSet.has(index)) {
              if (await generalRequestDutyIdentity(db as Prisma.TransactionClient, visibility,
                { projectId, scope: String(business.scope) }, instance, index, user.id)) {
                ids.push(user.id);
              }
            } else if (
              hasDirectRole ||
              dutyDelegations.some(
                d => d.toUserId === user.id && byId.get(d.fromUserId)?.isActive && hasDirectGeneralRole(d.fromUserId)
              )
            ) {
              // 后续串联节点（index > currentNodeIndex）或未到达节点：解析在任岗位人员及有效受托人，不再因非活跃节点返回 []。
              ids.push(user.id);
            }
          }
        }
        generalNodeIds.push([...new Set(ids)]);
      }
    }
    const effectiveApprovals = ordinaryParallelPayment
      ? (ACTIVE.has(instance.status) || instance.status === "approved"
        ? paymentParallelRoundEvidence(ACTIVE.has(instance.status) ? "approval_pending" : instance.status, instance.frozenNodes, logs, instance)
        : [])
      : null;
    const expenseActiveIndexes = parallelExpense && !expenseUnavailable
      ? activeApprovalNodeIndexes(instance.frozenNodes, instance.currentNodeIndex) : [];
    const expensePendingByDuty = parallelExpense ? rawNodes.map((node, index) => {
      if (!expenseActiveIndexes.includes(index)) return [];
      return users.filter(user => {
        const scopes = roles.get(user.id);
        return user.isActive && scopes &&
          Boolean(resolveExpenseParallelDutyIdentity({ node, actorUserId: user.id, actorRoleScopes: scopes }));
      });
    }) : null;
    const contractPendingByDuty = contractRound ? rawNodes.map(() => [] as typeof users) : null;
    if (contractPendingByDuty && projectId && project?.isActive && "contractVersionStatus" in business &&
        business.contractVersionStatus === "in_approval" && !business.voidedAt && contractSnapshot?.contractVersionId === instance.businessId &&
        contractSnapshot.documentContentRevision === business.documentContentRevision &&
        contractSnapshot.documentContentFingerprint === business.documentContentFingerprint) {
      const activeRounds = await db.approvalInstance.findMany({
        where: { businessType: "contract_version", businessId: instance.businessId, flowType: "contract.approve", status: "in_progress" },
        select: { id: true }, take: 2
      });
      const originators = activeRounds.length === 1 && activeRounds[0].id === instance.id
        ? await resolveContractOriginators(db, instance.businessId, instance.frozenNodes).catch(error => {
            if (error instanceof ConflictException) return null;
            throw error;
          })
        : null;
      if (originators) {
        for (const index of contractDutyIndexes) {
          const node = rawNodes[index];
          const resourceId = contractParallelDutyId(instance.id, index);
          const delegates = new Set(delegations.filter(d => d.actionKey === "contract.approve" &&
            d.resourceType === CONTRACT_PARALLEL_DUTY_RESOURCE && d.resourceId === resourceId).map(d => d.toUserId));
          for (const user of users) {
            const roleKeys = allRoles(user.id);
            if (!user.isActive || (!delegates.has(user.id) &&
                !strings(node.roleKeys).some(role => roleKeys.includes(role as RoleKey)))) continue;
            const identity = await contractParallelDutyIdentity(db, instance, projectId, user.id, index, false);
            const selfReview = instance.applicantUserId === user.id || originators.includes(user.id);
            if (identity && (!selfReview || identity.representedUserId === user.id)) contractPendingByDuty[index].push(user);
          }
        }
      }
    }
    const nodeIds = rawNodes.map((node, nodeIndex) => {
      if (parallelGeneral) return generalNodeIds[nodeIndex];
      const completedParallel = isParallelApprovalRound(instance.frozenNodes) && isApprovalDutyComplete(node as unknown as Record<string, unknown>);
      if (completedParallel) {
        return [...new Set((effectiveApprovals ?? logs).filter(log => log.action === "approve" && strings(node.roleKeys).includes(log.approvedRoleKey ?? "")).map(log => log.actorUserId))];
      }
      if (object(node).candidatePolicy === EXPENSE_CURRENT_ROLE_SCOPE) {
        if (expenseUnavailable) {
          return logs.filter(log => log.action === "approve" && strings(node.roleKeys).includes(log.approvedRoleKey ?? "")).map(log => log.actorUserId);
        }
        const dynamicIds = users.filter(user => {
          const scopes = roles.get(user.id);
          return user.isActive && scopes &&
            Boolean(resolveExpenseParallelDutyIdentity({ node: { ...node, approvedRoleKeys: [] }, actorUserId: user.id, actorRoleScopes: scopes }));
        }).map(user => user.id);
        const signedIds = logs.filter(log => log.action === "approve" && strings(node.roleKeys).includes(log.approvedRoleKey ?? "")).map(log => log.actorUserId);
        return [...new Set([...(expensePendingByDuty?.[nodeIndex]?.map(user => user.id) ?? []), ...dynamicIds, ...signedIds])];
      }
      const fallbackResolved = [...new Set([
        ...(isGovernedFrozenApprovalNode(node) ? (typeof node.selectedUserId === "string" ? [node.selectedUserId] : frozenCandidateUserIds(node)) : legacyCandidates(node)),
        ...node.assignments.flatMap(a => [object(a).fromUserId, object(a).toUserId].filter((v): v is string => typeof v === "string")),
        ...users.filter(user => user.isActive && activeDelegatorsFor(user.id, nodeIndex).length > 0 && resolveApprovalReviewIdentity({
          node: { ...node, approvedRoleKeys: [] }, actorUserId: user.id, actorRoleKeys: allRoles(user.id), actorRoleScopes: roles.get(user.id),
          activeDelegators: activeDelegatorsFor(user.id, nodeIndex), legacyContractRoute: instance.businessType === "contract_version"
        })).map(user => user.id)
      ])];
      if (contractPendingByDuty) {
        const activeIds = contractPendingByDuty[nodeIndex].map(user => user.id);
        if (activeIds.length > 0) return activeIds;
        if (!isApprovalDutyComplete(node as unknown as Record<string, unknown>)) {
          const roleKeys = strings(node.roleKeys) as RoleKey[];
          const scopesByRole = object(node.roleScopesByRole);
          const liveDirectIds = users
            .filter(u => {
              if (!u.isActive) return false;
              const userScopes = roles.get(u.id);
              if (
                !userScopes ||
                userScopes.globalRoleKeys.includes("super_admin") ||
                userScopes.projectRoleKeys.includes("super_admin")
              ) {
                return false;
              }
              return roleKeys.some(role => {
                const scope = scopesByRole[role];
                if (scope === "global") return userScopes.globalRoleKeys.includes(role);
                if (scope === "project") return Boolean(projectId && userScopes.projectRoleKeys.includes(role));
                return userScopes.globalRoleKeys.includes(role) || Boolean(projectId && userScopes.projectRoleKeys.includes(role));
              });
            })
            .map(u => u.id);
          const liveDirectSet = new Set(liveDirectIds);
          const resourceId = contractParallelDutyId(instance.id, nodeIndex);
          const scopedDelegateIds = delegations
            .filter(
              d =>
                d.actionKey === "contract.approve" &&
                d.resourceType === CONTRACT_PARALLEL_DUTY_RESOURCE &&
                d.resourceId === resourceId &&
                liveDirectSet.has(d.fromUserId) &&
                byId.get(d.toUserId)?.isActive
            )
            .map(d => d.toUserId);
          const liveResolved = [...new Set([...liveDirectIds, ...scopedDelegateIds])];
          if (liveResolved.length > 0) return liveResolved;
        }
        return fallbackResolved.length > 0 ? fallbackResolved : legacyCandidates(node);
      }
      return fallbackResolved;
    });
    const participants = new Set([instance.applicantUserId, ...nodeIds.flat(), ...logs.filter(l => ["approve", "reject", ...RETURN_TO_PREVIOUS_APPROVAL_ACTION_DB_VALUES, "return_to_applicant", "transfer", "delegate"].includes(l.action)).map(l => l.actorUserId)]);
    // 实办人代表委托人/被转审人办理后，原委托人仍可查看本轮结果，事务内已记录 representedUserId。
    for (const log of logs) {
      if (log.action !== "approve" || typeof log.representedUserId !== "string" || log.representedUserId === log.actorUserId) continue;
      participants.add(log.representedUserId);
    }
    for (const log of logs) {
      if (!["transfer", "delegate"].includes(log.action)) continue;
      const assignment = object(log.metadata);
      if (ordinaryParallelPayment && assignment.ordinaryPaymentDelegation === true) continue;
      if (rawNodes.some(node => validAssignment(node, assignment))) {
        participants.add(String(assignment.fromUserId));
        participants.add(String(assignment.toUserId));
      }
    }
    if ("applicantUserId" in business && typeof business.applicantUserId === "string") participants.add(business.applicantUserId);
    if ("handledByUserId" in business && typeof business.handledByUserId === "string") participants.add(business.handledByUserId);
    const isActorSuperAdmin =
      actorId !== null &&
      ((roles.get(actorId)?.globalRoleKeys ?? []).includes("super_admin") ||
        (roles.get(actorId)?.projectRoleKeys ?? []).includes("super_admin"));
    const isGlobalRemindLeader =
      actorId !== null &&
      !isActorSuperAdmin &&
      (roles.get(actorId)?.globalRoleKeys ?? []).some(role => REMIND_GLOBAL_LEADER_ROLES.has(role));
    const participant = actorId !== null && participants.has(actorId);
    const canViewGeneralProcurement =
      actorId !== null &&
      !participant &&
      allowViewer &&
      !isActorSuperAdmin &&
      parallelGeneral &&
      "applicantUserId" in business &&
      typeof business.applicantUserId === "string"
        ? await (async () => {
            const actor = await generalRequestActor(db as Prisma.TransactionClient, new ProjectVisibilityService(this.prisma), actorId, projectId);
            const businessStatus = "status" in business && typeof business.status === "string" ? business.status : undefined;
            return generalRequestCanRead({ applicantUserId: business.applicantUserId, status: businessStatus }, actor);
          })()
        : false;
    const isDraftBusinessRecord =
      ("status" in business && business.status === "draft") ||
      ("contractVersionStatus" in business && business.contractVersionStatus === "draft") ||
      ("versionStatus" in business && business.versionStatus === "draft") ||
      (instance.businessType === "general_procurement" &&
        "status" in business &&
        business.status === "returned");
    const isD11ConfidentialBusinessType = D11_CONFIDENTIAL_BUSINESS_TYPES.has(instance.businessType);
    const canViewNewBusinessType = actorId !== null && !isActorSuperAdmin && !isDraftBusinessRecord && (() => {
      const actorScopes = roles.get(actorId);
      if (!actorScopes) return false;
      if (isD11ConfidentialBusinessType) {
        if (actorScopes.globalRoleKeys.some(role => NEW_APPROVAL_FINANCE_VIEW_ROLES.has(role))) {
          return true;
        }
        // D11 规范（organization-roles-and-access.md）：项目经理仅可在审批中心查看所辖项目关联的对外出借审批单（非补录）与坏账核销审批单；
        // 资金余额核对更正、垫资本金归还及项目级财务/其他角色一律拦截，且绝不回退到 files.canViewApprovalFlow。
        if (
          projectId &&
          actorScopes.projectRoleKeys.includes("project_manager") &&
          (instance.businessType === "outbound_loan_write_off" ||
            (instance.businessType === "outbound_loan" &&
              (!("entryMode" in business) || business.entryMode !== "backfill")))
        ) {
          return true;
        }
        return false;
      }
      if (instance.businessType === "actual_purchase_batch_correction") {
        if (actorScopes.globalRoleKeys.some(role => GLOBAL_VIEW_ROLES.has(role))) return true;
        return Boolean(projectId && actorScopes.projectRoleKeys.some(role => role !== "super_admin" && role !== "employee"));
      }
      return false;
    })();
    if (actorId !== null && !participant) {
      // 可见范围与可办理分离：管理查看人只读进度，不进入任何职责候选；草稿绝不向非参与人泄露。
      const viewerAllowed = allowViewer && !isDraftBusinessRecord && (
        isGlobalRemindLeader ||
        canViewGeneralProcurement ||
        canViewNewBusinessType ||
        (!isD11ConfidentialBusinessType && this.files
          ? await this.files.canViewApprovalFlow(instance.businessType, instance.businessId, actorId)
          : false)
      );
      if (!viewerAllowed) throw new NotFoundException("审批流程不存在或无权查看");
    }
    const activeIndexes = activeApprovalNodeIndexes(instance.frozenNodes, instance.currentNodeIndex);
    const current = rawNodes[instance.currentNodeIndex];
    let legacyOriginators: string[] | null = null;
    if (legacyContractParallel && ACTIVE.has(instance.status) && instance.flowType === "contract.approve" &&
        "contractVersionStatus" in business && business.contractVersionStatus === "in_approval" &&
        business.numericProtocolVersion === 1 && !business.voidedAt) {
      const activeRounds = await db.approvalInstance.findMany({
        where: { businessType: "contract_version", businessId: instance.businessId, flowType: "contract.approve", status: "in_progress" },
        select: { id: true }, take: 2
      });
      if (activeRounds.length === 1 && activeRounds[0].id === instance.id) {
        try {
          legacyOriginators = await resolveContractOriginators(db, instance.businessId, instance.frozenNodes);
        } catch (error) {
          if (!(error instanceof ConflictException)) throw error;
        }
      }
    }
    const contractOriginators = instance.businessType === "contract_version"
      ? [
          ...(legacyOriginators ?? []),
          ...strings(object(rawNodes[0]).originatorUserIds),
          ...(contractSnapshot && typeof contractSnapshot.applicantUserId === "string" ? [contractSnapshot.applicantUserId] : [])
        ]
      : [];
    const retiredExpenseApproval =
      instance.businessType === "project_expense_request" && "expenseType" in business &&
        "expenseSubtype" in business && isRetiredProjectEmployeeLoan(business);
    const retiredWageReminder = instance.businessType === "fund_execution_case" && "fundExecutionId" in business &&
      isRetiredWageOutflow(await db.fundExecution.findUnique({
        where: { id: business.fundExecutionId },
        select: { executionKind: true, direction: true }
      }));
    const retiredApprovalReason = isLegacySettlementApproval(instance)
      ? "旧结算审批催办已停止办理"
      : retiredExpenseApproval ? "员工借款审批催办已停止办理" : null;
    const retiredReminderReason = retiredWageReminder ? "历史工资出款审批催办已停止办理" : retiredApprovalReason;
    const businessUnavailable = Boolean(retiredApprovalReason) || expenseUnavailable || (legacyContractParallel && !legacyOriginators) || (instance.businessType === "project_financing_quota" && project?.isActive !== true) || (["spot_procurement_version", "spot_procurement_payment"].includes(instance.businessType) && !this.pilot?.isEnabled(projectId)) ||
      (["general_procurement", "company_transfer", "fund_execution_case"].includes(instance.businessType) &&
        (!("status" in business) || business.status !== (instance.businessType === "general_procurement" ? "approval_pending" : "submitted") || !("approvalInstanceId" in business) || business.approvalInstanceId !== instance.id)) ||
      (instance.businessType === "fund_account_balance_registration" &&
        (!("status" in business) || business.status !== "pending_review" || !("approvalInstanceId" in business) || business.approvalInstanceId !== instance.id)) ||
      (instance.businessType === "registered_principal_return" &&
        (!("status" in business) || business.status !== "pending" || !("approvalInstanceId" in business) || business.approvalInstanceId !== instance.id)) ||
      (instance.businessType === "outbound_loan" &&
        (!("status" in business) || business.status !== "approval_pending" || !("approvalInstanceId" in business) || business.approvalInstanceId !== instance.id)) ||
      (instance.businessType === "outbound_loan_write_off" &&
        (!("status" in business) || business.status !== "approval_pending" || !("approvalInstanceId" in business) || business.approvalInstanceId !== instance.id)) ||
      (instance.businessType === "actual_purchase_batch_correction" &&
        (!("status" in business) || business.status !== "pending_confirm" || ("batchStatus" in business && business.batchStatus === "voided")));
    const currentPendingByDuty = contractPendingByDuty ?? expensePendingByDuty;
    const currentPendingIds = currentPendingByDuty && new Set(currentPendingByDuty.flat().map(user => user.id));
    const pending = currentPendingIds ? users.filter(user => currentPendingIds.has(user.id))
      : !businessUnavailable && ACTIVE.has(instance.status) && current ? users.filter(user => {
      if (!user.isActive || (legacyContractParallel && roles.get(user.id)?.globalRoleKeys.includes("super_admin"))) return false;
      if (parallelGeneral) return activeIndexes.some(index => generalNodeIds[index]?.includes(user.id));
      const actorRoleKeys = allRoles(user.id);
      const matchedDuties = activeIndexes
        .map(index => {
          const userIdentity = { actorUserId: user.id, actorRoleKeys, actorRoleScopes: roles.get(user.id), activeDelegators: activeDelegatorsFor(user.id, index) };
          const identity = ordinaryParallelPayment
            ? resolveOrdinaryPaymentDuty(rawNodes, index, { ...userIdentity, delegationPrincipals })
            : resolveApprovalReviewIdentity({ node: rawNodes[index], ...userIdentity, legacyContractRoute: instance.businessType === "contract_version" });
          return identity ? { index, identity } : null;
        })
        .filter((entry): entry is { index: number; identity: NonNullable<ReturnType<typeof resolveApprovalReviewIdentity>> } => Boolean(entry));
      if (!matchedDuties.length) return false;
      const eligibleDuties = matchedDuties.filter(({ index, identity }) => {
        if (instance.businessType === "general_procurement" && identity.viaAssignment) return false;
        if (instance.businessType === "company_transfer" && instance.applicantUserId === user.id) return false;
        if (instance.businessType === "fund_execution_case" || parallelSpot) return true;
        const selfReview = instance.applicantUserId === user.id || legacyOriginators?.includes(user.id);
        if (!selfReview) return true;
        // Mirror each domain's existing self-review eligibility, without performing its confirmation step.
        if (["expense_claim", "general_procurement"].includes(instance.businessType)) return identity.representedUserId === user.id && !identity.viaAssignment;
        if (instance.businessType === "project_financing_quota") return "requestedByRoleKey" in business && business.requestedByRoleKey === "finance_director" && index === 0 && identity.approvedRoleKey === "finance_director";
        if (instance.businessType === "project_settlement_exception_quota") return true;
        try {
          assertOrdinaryApplicantCannotReview({
            applicantUserId: user.id, actorUserId: user.id, actorRoleKeys,
            approvedRoleKey: identity.approvedRoleKey, representedUserId: identity.representedUserId, viaAssignment: identity.viaAssignment,
            allowContractDirectorSelfReview:
              instance.businessType === "contract_version" ||
              instance.businessType === "external_contract_application"
          });
          return true;
        } catch (error) {
          if (error instanceof ForbiddenException) return false;
          throw error;
        }
      });
      return eligibleDuties.length > 0;
    }) : [];
    const activeRound = ACTIVE.has(instance.status);
    const parallelRound = isParallelApprovalRound(instance.frozenNodes);
    const actorPendingNow = actorId !== null && activeRound && pending.some(user => user.id === actorId);
    let myUpcomingNodeIndex: number | null = null;
    if (
      actorId !== null &&
      activeRound &&
      !parallelRound &&
      !businessUnavailable &&
      !retiredReminderReason &&
      !isActorSuperAdmin &&
      !actorPendingNow &&
      byId.get(actorId)?.isActive
    ) {
      for (let idx = instance.currentNodeIndex + 1; idx < rawNodes.length; idx += 1) {
        const node = rawNodes[idx];
        if (!node || isApprovalDutyComplete(node as unknown as Record<string, unknown>)) continue;
        if (!nodeIds[idx]?.includes(actorId)) continue;
        if (instance.businessType === "company_transfer" && instance.applicantUserId === actorId) continue;
        const selfReview = instance.applicantUserId === actorId || legacyOriginators?.includes(actorId);
        if (
          selfReview &&
          !["fund_execution_case", "expense_claim", "general_procurement", "project_settlement_exception_quota"].includes(instance.businessType) &&
          !parallelSpot
        ) {
          const actorRoleKeys = allRoles(actorId);
          const identity = resolveApprovalReviewIdentity({
            node: { ...node, approvedRoleKeys: [] },
            actorUserId: actorId,
            actorRoleKeys,
            actorRoleScopes: roles.get(actorId),
            activeDelegators: activeDelegatorsFor(actorId, idx),
            legacyContractRoute: instance.businessType === "contract_version"
          });
          if (identity) {
            if (
              instance.businessType === "project_financing_quota" &&
              !("requestedByRoleKey" in business && business.requestedByRoleKey === "finance_director" && idx === 0 && identity.approvedRoleKey === "finance_director")
            ) {
              continue;
            }
            try {
              assertOrdinaryApplicantCannotReview({
                applicantUserId: actorId,
                actorUserId: actorId,
                actorRoleKeys,
                approvedRoleKey: identity.approvedRoleKey,
                representedUserId: identity.representedUserId,
                viaAssignment: identity.viaAssignment,
                allowContractDirectorSelfReview:
                  instance.businessType === "contract_version" ||
                  instance.businessType === "external_contract_application"
              });
            } catch (error) {
              if (error instanceof ForbiddenException) continue;
              throw error;
            }
          }
        }
        myUpcomingNodeIndex = idx;
        break;
      }
    }
    const canRemindActor = actorId !== null && !isActorSuperAdmin && (
      actorId === instance.applicantUserId ||
      ("applicantUserId" in business && business.applicantUserId === actorId) ||
      ("handledByUserId" in business && business.handledByUserId === actorId) ||
      ("handlerUserId" in business && business.handlerUserId === actorId) ||
      ("versionHandlerUserId" in business && business.versionHandlerUserId === actorId) ||
      ("ownerUserId" in business && business.ownerUserId === actorId) ||
      ("createdByUserId" in business && business.createdByUserId === actorId) ||
      ("submittedByUserId" in business && business.submittedByUserId === actorId) ||
      ("requestedByUserId" in business && business.requestedByUserId === actorId) ||
      ("preparedByUserId" in business && business.preparedByUserId === actorId) ||
      contractOriginators.includes(actorId) ||
      isGlobalRemindLeader ||
      myUpcomingNodeIndex !== null
    );
    const fallbackDisplayNodeIds = !ACTIVE.has(instance.status)
      ? rawNodes.map((node) => {
        const frozen = typeof node.selectedUserId === "string" ? [node.selectedUserId] : frozenCandidateUserIds(node);
        return frozen.length ? frozen : legacyCandidates(node);
      })
      : null;
    const meta = (business as { _meta?: ApprovalProgressBusinessMeta })._meta;
    const targetPath =
      meta?.targetPath ??
      (await resolveRetainedApprovalTargetPath(
        db,
        instance.businessType,
        instance.businessId,
        projectId ? ({ projectId } as never) : null
      ));
    const delegationAuditLogs = !directory && typeof (db as { auditLog?: { findMany?: unknown } }).auditLog?.findMany === "function"
      ? await db.auditLog.findMany({
          where: {
            businessType: "approval_delegation",
            action: { in: ["approval.delegation.create", "approval.delegation.revoke"] },
            metadata: { path: ["resourceId"], string_starts_with: `${instance.id}:` }
          },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }]
        })
      : [];
    return { instance, business, project, targetPath, rawNodes, nodeIds, fallbackDisplayNodeIds, byId, pending, logs, delegationAuditLogs, effectiveApprovals, businessUnavailable, retiredReminderReason, participant, canRemindActor, myUpcomingNodeIndex, expensePendingByDuty, currentPendingByDuty };
  }

  private project(context: Awaited<ReturnType<ApprovalProgressService["context"]>>, actorId: string) {
    const { instance, rawNodes, nodeIds, fallbackDisplayNodeIds, byId, pending, logs, delegationAuditLogs, effectiveApprovals, business, project, targetPath } = context;
    const person = (id: string) => ({ id, name: byId.get(id)?.name ?? "历史人员（姓名缺失）" });
    const actorNameForLog = (log: { actorUserId: string; metadata: unknown }) => {
      const frozen = object(log.metadata).approverName;
      return typeof frozen === "string" && frozen.trim() ? frozen : person(log.actorUserId).name;
    };
    const delegationAttribution = (log: { actorUserId: string; representedUserId?: string | null }) => {
      if (typeof log.representedUserId !== "string" || !log.representedUserId || log.representedUserId === log.actorUserId) {
        return null;
      }
      const principal = person(log.representedUserId);
      return {
        isDelegated: true as const,
        delegatedByUserId: principal.id,
        delegatedByName: principal.name,
        delegationNote: `受托代办（代 ${principal.name}）`
      };
    };
    const requests = logs.filter(l => l.action === "remind" && ["sms_request", "in_app_request"].includes(String(object(l.metadata).kind)));
    const active = ACTIVE.has(instance.status);
    const parallel = isParallelApprovalRound(instance.frozenNodes);
    // 当前轮有效记录：活跃轮绝不混入旧轮签字；已结束轮保留本轮签字与最终驳回/退回人及意见。
    const roundLogs = currentApprovalRoundLogs(logs, active);
    const serialApprovalsByNode: Array<typeof roundLogs> | null = !parallel && !effectiveApprovals
      ? (() => {
          const buckets = rawNodes.map(() => [] as typeof roundLogs);
          let cursor = 0;
          for (const log of roundLogs) {
            if (isReturnToPreviousAction(log.action)) {
              const meta = object(log.metadata);
              const explicitTarget =
                typeof meta.returnToNodeIndex === "number" && Number.isInteger(meta.returnToNodeIndex)
                  ? meta.returnToNodeIndex
                  : typeof meta.toNodeIndex === "number" && Number.isInteger(meta.toNodeIndex)
                    ? meta.toNodeIndex
                    : typeof meta.targetNodeIndex === "number" && Number.isInteger(meta.targetNodeIndex)
                      ? meta.targetNodeIndex
                      : null;
              cursor =
                explicitTarget !== null && explicitTarget >= 0 && explicitTarget < buckets.length
                  ? Math.min(explicitTarget, Math.max(0, cursor - 1))
                  : Math.max(0, cursor - 1);
              for (let i = cursor; i < buckets.length; i += 1) buckets[i] = [];
            } else if (log.action === "node_skipped") {
              if (cursor < buckets.length) cursor += 1;
            } else if (log.action === "approve") {
              const meta = object(log.metadata);
              const rawMetaIdx =
                typeof meta.nodeIndex === "number" && Number.isInteger(meta.nodeIndex)
                  ? meta.nodeIndex
                  : typeof meta.paymentPlanNodeIndex === "number" && Number.isInteger(meta.paymentPlanNodeIndex)
                    ? meta.paymentPlanNodeIndex
                    : null;
              const roleKey =
                typeof log.approvedRoleKey === "string" && log.approvedRoleKey.trim()
                  ? log.approvedRoleKey.trim()
                  : null;
              let targetIdx = cursor;
              if (
                rawMetaIdx !== null &&
                rawMetaIdx >= 0 &&
                rawMetaIdx < buckets.length &&
                (!roleKey || strings(rawNodes[rawMetaIdx]?.roleKeys).length === 0 || strings(rawNodes[rawMetaIdx]?.roleKeys).includes(roleKey))
              ) {
                targetIdx = rawMetaIdx;
              } else if (targetIdx >= buckets.length) {
                continue;
              } else if (
                roleKey &&
                strings(rawNodes[targetIdx]?.roleKeys).length > 0 &&
                !strings(rawNodes[targetIdx]?.roleKeys).includes(roleKey)
              ) {
                const matchedIdx = rawNodes.findIndex(
                  (node, idx) => idx >= cursor && strings(node?.roleKeys).includes(roleKey)
                );
                if (matchedIdx >= 0) targetIdx = matchedIdx;
              }
              if (targetIdx >= 0 && targetIdx < buckets.length) {
                buckets[targetIdx].push(log);
                const node = rawNodes[targetIdx];
                const rolesForNode = strings(node?.roleKeys);
                const complete = node?.mode === "all"
                  ? rolesForNode.every(r => buckets[targetIdx].some(entry => entry.approvedRoleKey === r))
                  : true;
                if (complete) cursor = Math.max(cursor, targetIdx + 1);
              }
            }
          }
          return buckets;
        })()
      : null;
    const roundApprovals = effectiveApprovals ?? (serialApprovalsByNode ? serialApprovalsByNode.flat() : roundLogs.filter(log => log.action === "approve"));
    const roundRejectionLog = !active && ["rejected", "returned", "returned_to_applicant"].includes(instance.status)
      ? [...roundLogs].reverse().find(log => REJECTION_ACTIONS.has(log.action)) ?? null
      : null;
    const rejectionNodeIndex = (() => {
      if (!roundRejectionLog) return -1;
      if (roundRejectionLog.approvedRoleKey) {
        const matched = rawNodes.findIndex(node => strings(node.roleKeys).includes(roundRejectionLog.approvedRoleKey!));
        if (matched >= 0) return matched;
      }
      if (!parallel && instance.currentNodeIndex >= 0 && instance.currentNodeIndex < rawNodes.length) {
        return instance.currentNodeIndex;
      }
      return rawNodes.findIndex((node, idx) =>
        !isApprovalDutyComplete(node as unknown as Record<string, unknown>) &&
        (nodeIds[idx]?.includes(roundRejectionLog.actorUserId) ||
          (fallbackDisplayNodeIds?.[idx]?.includes(roundRejectionLog.actorUserId) ?? false))
      );
    })();
    const signaturesFor = (node: FrozenApprovalNode, nodeIndex: number) => {
      const sourceLogs = serialApprovalsByNode
        ? serialApprovalsByNode[nodeIndex] ?? []
        : roundApprovals.filter(log => strings(node.roleKeys).includes(log.approvedRoleKey ?? ""));
      return sourceLogs.map(log => {
        const delegated = delegationAttribution(log);
        return {
          id: log.id,
          name: actorNameForLog(log),
          role: log.approvedRoleKey ?? "",
          signedAt: log.createdAt.toISOString(),
          ...(delegated ?? {})
        };
      });
    };
    const pendingByDuty = context.currentPendingByDuty ?? nodeIds.map((ids, index) =>
      (parallel || index === instance.currentNodeIndex) && (!parallel || !isApprovalDutyComplete(rawNodes[index] as unknown as Record<string, unknown>))
        ? pending.filter(user => ids.includes(user.id)) : []);
    const now = Date.now();
    const cooldowns = new Map<number, number>();
    const cooldownLastActorByDuty = new Map<number, { createdAtMs: number; actorUserId: string }>();
    for (const request of requests) {
      const metadata = object(request.metadata);
      const cooldownMs = metadata.kind === "in_app_request" ? IN_APP_COOLDOWN_MS : COOLDOWN_MS;
      const expiry = request.createdAt.getTime() + cooldownMs;
      if (expiry <= now) continue;
      const duties = Array.isArray(metadata.dutyIndexes) ? metadata.dutyIndexes : [metadata.currentNodeIndex];
      for (const index of duties) {
        if (typeof index === "number" && pendingByDuty[index]?.length) {
          cooldowns.set(index, Math.max(expiry, cooldowns.get(index) ?? 0));
          const ts = request.createdAt.getTime();
          const prev = cooldownLastActorByDuty.get(index);
          if (!prev || ts >= prev.createdAtMs) {
            cooldownLastActorByDuty.set(index, { createdAtMs: ts, actorUserId: request.actorUserId });
          }
        }
      }
    }
    const latestCooldownEntry = [...cooldownLastActorByDuty.values()]
      .sort((a, b) => b.createdAtMs - a.createdAtMs)[0];
    const lastCooldownActorName = latestCooldownEntry
      ? cleanProgressText(byId.get(latestCooldownEntry.actorUserId)?.name)
      : null;
    const cooldownMessage = lastCooldownActorName
      ? `${lastCooldownActorName}刚刚已催办，请稍后再试`
      : "刚刚已催办，请稍后再试";
    const nonSelfPending = pending.filter(user => user.id !== actorId);
    const remindableRecipients = !context.canRemindActor || context.retiredReminderReason ? [] : nonSelfPending.filter(user => !pendingByDuty.some((people, index) =>
      cooldowns.has(index) && people.some(person => person.id === user.id))).map(user => person(user.id));
    const allPendingInCooldown =
      pending.length > 0 &&
      pending.every(user =>
        pendingByDuty.some((people, index) => cooldowns.has(index) && people.some(p => p.id === user.id))
      );
    const nextRemindAt = cooldowns.size ? new Date(Math.min(...cooldowns.values())).toISOString() : null;
    const rejectionSummary = roundRejectionLog ? {
      nodeName: rejectionNodeIndex >= 0 && typeof rawNodes[rejectionNodeIndex]?.name === "string"
        ? rawNodes[rejectionNodeIndex].name
        : "审批节点",
      actor: { id: roundRejectionLog.actorUserId, name: actorNameForLog(roundRejectionLog) },
      action: roundRejectionLog.action as "reject" | "return_to_applicant",
      comment: roundRejectionLog.comment?.trim() || null,
      actedAt: roundRejectionLog.createdAt.toISOString(),
      canResubmit: instance.status === "returned" || instance.status === "returned_to_applicant" || roundRejectionLog.action === "return_to_applicant"
    } : null;
    const meta = (business as { _meta?: ApprovalProgressBusinessMeta })._meta;
    const businessTypeLabel =
      cleanProgressText(meta?.businessTypeLabel) ??
      LABELS[instance.businessType] ??
      instance.businessType;
    const businessCode = "code" in business && typeof business.code === "string" && business.code
      ? business.code
      : "额度申请";
    const summary = cleanProgressText(meta?.summary) ?? businessCode;
    const amount = formatApprovalProgressAmount(meta?.amountCents);
    const applicantPerson = person(instance.applicantUserId);
    const resolvedApplicantName =
      cleanProgressText(meta?.applicantName) ??
      ("applicantNameSnapshot" in business && typeof business.applicantNameSnapshot === "string"
        ? cleanProgressText(business.applicantNameSnapshot)
        : null) ??
      cleanProgressText(byId.get(instance.applicantUserId)?.name) ??
      applicantPerson.name;
    const resolvedHandlerName =
      cleanProgressText(meta?.handlerName) ??
      ("handledByNameSnapshot" in business && typeof business.handledByNameSnapshot === "string"
        ? cleanProgressText(business.handledByNameSnapshot)
        : null) ??
      (meta?.handlerUserId ? cleanProgressText(byId.get(meta.handlerUserId)?.name) : null) ??
      cleanProgressText(byId.get(instance.applicantUserId)?.name) ??
      resolvedApplicantName;
    const submittedAt = cleanProgressText(meta?.submittedAt) ?? instance.createdAt.toISOString();
    const voidedApprovedAdvance = isVoidedApprovedTemporaryAdvance(
      instance,
      business as unknown as Record<string, unknown>
    );
    const effectiveStatus = voidedApprovedAdvance ? "voided" : instance.status;
    const resultLabel = resolveApprovalProgressResultLabel(effectiveStatus);
    const activeNodeIndexes = active
      ? activeApprovalNodeIndexes(instance.frozenNodes, instance.currentNodeIndex).filter(
          (idx) => idx >= 0 && idx < rawNodes.length
        )
      : [];
    const activeNodes = activeNodeIndexes.map((idx) => rawNodes[idx]!);
    const parallelCompletedCount = parallel
      ? rawNodes.filter((node) => isApprovalDutyComplete(node as unknown as Record<string, unknown>)).length
      : Math.max(0, Math.min(instance.currentNodeIndex, rawNodes.length));
    const orderedPending =
      pending.some((u) => u.id === actorId)
        ? [pending.find((u) => u.id === actorId)!, ...pending.filter((u) => u.id !== actorId)]
        : pending;
    const progressHandlerNames = active
      ? [...new Set(orderedPending.map((u) => person(u.id).name).filter(Boolean))]
      : rejectionSummary?.actor?.name
        ? [rejectionSummary.actor.name]
        : [];
    let progressHandlerMode: PendingHandlerMode | undefined;
    let progressHandlerSubtitle: string | undefined;
    if (active) {
      if (activeNodes.length > 1) {
        progressHandlerMode = "all";
      } else if (activeNodes.length === 1) {
        const onlyNode = activeNodes[0]!;
        const pendingRoles = pendingRoleKeysOfNode(onlyNode);
        progressHandlerMode =
          onlyNode.mode === "all" && (pendingRoles.length > 1 || progressHandlerNames.length > 1)
            ? "all"
            : onlyNode.mode !== "all" && (pendingRoles.length > 1 || progressHandlerNames.length > 1)
              ? "any"
              : "single";
      } else {
        progressHandlerMode = "single";
      }
      progressHandlerSubtitle = formatPendingApprovalSubtitle({
        activeNodes,
        isParallel: parallel,
        completedCount: parallelCompletedCount,
        totalCount: rawNodes.length,
        resolvedNameCount: progressHandlerNames.length,
        roleLookupPerformed: true
      });
    } else if (rejectionSummary) {
      progressHandlerMode = "single";
      const isReturned =
        rejectionSummary.action === "return_to_applicant" ||
        instance.status === "returned" ||
        instance.status === "returned_to_applicant";
      progressHandlerSubtitle = `${rejectionSummary.nodeName ? `${rejectionSummary.nodeName}` : "审批"}${isReturned ? "已退回申请人修改" : "已驳回"}`;
    }
    const summaryTags = meta?.summaryTags?.length ? buildSummaryTags(meta.summaryTags) : undefined;
    const purchaserName = cleanSummaryText(meta?.purchaserName);
    const canHandle = active && pending.some(user => user.id === actorId);
    const myUpcomingNodeIndex = context.myUpcomingNodeIndex;
    const myUpcomingNodeName =
      myUpcomingNodeIndex !== null && rawNodes[myUpcomingNodeIndex]
        ? formatApprovalNodeName(rawNodes[myUpcomingNodeIndex])
        : null;
    const nodesAheadCount =
      myUpcomingNodeIndex !== null
        ? Math.max(1, myUpcomingNodeIndex - instance.currentNodeIndex)
        : null;
    const totalNodeCount = rawNodes.length;
    const hasApprovedByMe = roundApprovals.some(
      log => log.actorUserId === actorId || log.representedUserId === actorId
    );
    const isInitiator =
      actorId === instance.applicantUserId ||
      ("applicantUserId" in business && business.applicantUserId === actorId) ||
      ("createdByUserId" in business && business.createdByUserId === actorId) ||
      ("submittedByUserId" in business && business.submittedByUserId === actorId) ||
      ("requestedByUserId" in business && business.requestedByUserId === actorId) ||
      ("preparedByUserId" in business && business.preparedByUserId === actorId) ||
      ("handledByUserId" in business && business.handledByUserId === actorId);
    const myQueueStage: ApprovalQueueStage = !context.participant
      ? "viewer"
      : canHandle
        ? "pending_me"
        : myUpcomingNodeIndex !== null
          ? "upcoming_me"
          : hasApprovedByMe
            ? "approved_by_me"
            : isInitiator
              ? "initiated_by_me"
              : "viewer";
    return {
      id: instance.id, businessType: instance.businessType, businessId: instance.businessId,
      title: LABELS[instance.businessType],
      businessTypeLabel,
      summary,
      ...(summaryTags?.length ? { summaryTags } : {}),
      targetPath: targetPath ?? null,
      amountCents: amount.amountCents,
      amountText: amount.amountText,
      payerName: cleanProgressText(meta?.payerName),
      payeeName: cleanProgressText(meta?.payeeName),
      ...(purchaserName ? { purchaserName } : {}),
      applicantName: resolvedApplicantName,
      handlerName: resolvedHandlerName,
      submittedAt,
      resultLabel,
      businessCode,
      projectId: business.projectId ?? null,
      projectName: project?.name ?? "非项目费用", applicant: applicantPerson, status: effectiveStatus,
      executionMode: executionModeOfApprovalRound(instance.frozenNodes),
      canReturnToPrevious: canReturnToPreviousApprovalNode(instance.frozenNodes, instance.currentNodeIndex, instance.status),
      createdAt: instance.createdAt.toISOString(), updatedAt: instance.updatedAt.toISOString(), currentNodeIndex: instance.currentNodeIndex,
      currentNodeName: active ? (parallel ? "多人审批" : formatApprovalNodeName(rawNodes[instance.currentNodeIndex])) : "流程已结束",
      myQueueStage,
      myUpcomingNodeIndex,
      myUpcomingNodeName,
      nodesAheadCount,
      totalNodeCount,
      ...(active || rejectionSummary
        ? {
            currentHandlerNames: progressHandlerNames,
            currentHandlerMode: progressHandlerMode,
            currentHandlerSubtitle: progressHandlerSubtitle
          }
        : {}),
      rejection: rejectionSummary,
      nodes: rawNodes.map((node, index) => {
        const signatures = signaturesFor(node, index);
        const nodeRejection = index === rejectionNodeIndex && roundRejectionLog ? {
          id: roundRejectionLog.id,
          actor: { id: roundRejectionLog.actorUserId, name: actorNameForLog(roundRejectionLog) },
          role: roundRejectionLog.approvedRoleKey ?? "",
          action: roundRejectionLog.action as "reject" | "return_to_applicant",
          comment: roundRejectionLog.comment?.trim() || null,
          actedAt: roundRejectionLog.createdAt.toISOString()
        } : null;
        // 以实际职责动作区分已退回/已驳回/已通过，已结束且未审节点统一展示「未审批」并保留原定候选人。
        const isReturnedStatus =
          instance.status === "returned" || instance.status === "returned_to_applicant";
        const rejectStatusLabel =
          nodeRejection?.action === "return_to_applicant" || isReturnedStatus
            ? "已退回"
            : "已驳回";
        const status = parallel
          ? (nodeRejection ? rejectStatusLabel : isApprovalDutyComplete(node as unknown as Record<string, unknown>) ? "已通过" : !active ? "未审批" : nodeIds[index].length ? (pendingByDuty[index].length ? "处理中" : "待其他有权人员") : "待配置")
          : nodeRejection ? rejectStatusLabel
            : (signatures.length > 0 && (index < instance.currentNodeIndex || (!active && instance.status === "approved"))) ? "已通过"
              : index === instance.currentNodeIndex ? (active ? (nodeIds[index].length ? (pendingByDuty[index].length ? "处理中" : "待其他有权人员") : "待配置") : ["rejected", "returned", "returned_to_applicant"].includes(instance.status) ? (isReturnedStatus ? "已退回" : "已驳回") : "未审批")
                : (active ? "未开始" : "未审批");
        const displayIds = nodeRejection
          ? [nodeRejection.actor.id]
          : nodeIds[index].length > 0
            ? nodeIds[index]
            : (!active ? (fallbackDisplayNodeIds?.[index] ?? []) : []);
        return {
          name: formatApprovalNodeName(node), mode: node.mode === "all" ? "会签" : "或签",
          status, signatures, rejection: nodeRejection,
          participants: displayIds.map(id => {
            if (nodeRejection && id === nodeRejection.actor.id) return nodeRejection.actor;
            const evidence = parallel && isApprovalDutyComplete(node as unknown as Record<string, unknown>)
              ? roundApprovals.find(log => log.action === "approve" && log.actorUserId === id && strings(node.roleKeys).includes(log.approvedRoleKey ?? "")) : null;
            const frozenName = object(evidence?.metadata).approverName;
            const actorName = typeof frozenName === "string" && frozenName.trim() ? frozenName : person(id).name;
            const delegated = evidence ? delegationAttribution(evidence) : null;
            if (delegated) {
              return {
                id: delegated.delegatedByUserId,
                name: delegated.delegatedByName,
                isDelegated: true,
                delegatedByUserId: delegated.delegatedByUserId,
                delegatedByName: delegated.delegatedByName,
                actedByUserId: id,
                actedByName: actorName,
                delegationNote: `受托代办（${actorName} 代 ${delegated.delegatedByName}）`
              };
            }
            return { id, name: actorName };
          }), legacyRoster: false,
          pending: pendingByDuty[index].map(u => person(u.id))
        };
      }),
      pendingRecipients: pending.map(u => person(u.id)),
      parallelCompletion: parallel
        ? { completed: rawNodes.filter(node => isApprovalDutyComplete(node as unknown as Record<string, unknown>)).length, total: rawNodes.length }
        : undefined,
      viewerOnly: !context.participant,
      canHandle,
      ...(() => {
        const canWithdraw =
          active &&
          !context.businessUnavailable &&
          !context.retiredReminderReason &&
          SUPPORTED_WITHDRAW_BUSINESS_TYPES.has(instance.businessType) &&
          isEligibleWithdrawalActor(instance, business as Record<string, unknown> | null, actorId) &&
          isBusinessStatusWithdrawable(
            instance.businessType,
            instance.id,
            business as Record<string, unknown> | null
          ) &&
          canWithdrawBeforeFirstApprovalFromLoaded(instance, logs);
        return {
          canWithdraw,
          withdrawHint: canWithdraw
            ? resolveApprovalWithdrawHint(
                instance.businessType,
                business as Record<string, unknown> | null
              )
            : null
        };
      })(),
      remindableRecipients,
      ...(() => {
        const smsAvailable = this.sms.available();
        const baseUnavailableReason = !active
          ? "流程已结束"
          : context.retiredReminderReason ?? (!context.canRemindActor
            ? REMIND_FORBIDDEN_MESSAGE
            : context.businessUnavailable
              ? (["spot_procurement_version", "spot_procurement_payment"].includes(instance.businessType) ? "本项目尚未启用零采试点，暂不能催办" : "当前业务未处于可审批状态，暂不能催办")
              : !pending.length
                ? "当前没有有效待审批人"
                : !remindableRecipients.length
                  ? (allPendingInCooldown || nonSelfPending.length > 0
                    ? cooldownMessage
                    : "当前待审批人仅为您本人，无需催办")
                  : null);
        const canInAppRemind = active && context.canRemindActor && !context.retiredReminderReason && !context.businessUnavailable && pending.length > 0 && remindableRecipients.length > 0;
        const canRemind = canInAppRemind;
        const remindChannel: "sms" | "in_app" | null = !canInAppRemind ? null : (smsAvailable ? "sms" : "in_app");
        return {
          canRemind,
          canInAppRemind,
          remindChannel,
          reminderUnavailableReason: baseUnavailableReason,
          smsReminderUnavailableReason: baseUnavailableReason ?? (!smsAvailable ? "短信服务尚未启用" : null),
          inAppReminderUnavailableReason: baseUnavailableReason
        };
      })(),
      nextRemindAt,
      reminderToken: createHash("sha256").update(JSON.stringify([
        instance.id, instance.status, instance.currentNodeIndex, instance.updatedAt.toISOString(),
        context.currentPendingByDuty ? pendingByDuty.map(users => users.map(user => user.id).sort()) : pending.map(user => user.id).sort()
      ])).digest("hex"),
      history: [
        ...logs.filter(log => !["sms_result", "sms_recipient_result", "in_app_result"].includes(String(object(log.metadata).kind)) &&
          !isRegisteredPaymentExecutionNotificationEvent(log) &&
          !((isParallelDutyNotificationEvent(log) || isSpotParallelPurchaseNotificationEvent(log)) && ["queued", "dispatch_claimed"].includes(String(object(log.metadata).event)))).map(log => {
            const delegated = delegationAttribution(log);
            const actionKind = object(log.metadata).kind;
            const isDutyNotice = isParallelDutyNotificationEvent(log) || isSpotParallelPurchaseNotificationEvent(log);
            const actionLabel = isDutyNotice
              ? ({ accepted: "已提交审批通知", failed: "审批通知发送失败", unknown: "审批通知结果待核对", cancelled: "审批通知已取消" } as Record<string, string>)[String(object(log.metadata).event)] ?? "审批通知"
              : actionKind === "in_app_request"
                ? "发送站内催办"
                : ({ submit: "发起申请", resubmit: "重新提交", approve: "同意", reject: "驳回", reject_previous: "退回上一节点", return_to_previous: "退回上一节点", return_to_applicant: "退回申请人", withdraw: "撤回", transfer: "转审", delegate: "委托", remind: "催办", node_skipped: "节点跳过" } as Record<string, string>)[log.action] ?? "流程记录";
            return {
              id: log.id,
              actor: isDutyNotice ? { id: "system", name: "系统" } : person(log.actorUserId),
              action: actionLabel,
              comment: isDutyNotice ? `${String(object(log.metadata).dutyName)} · ${person(String(object(log.metadata).recipientId)).name}` : log.comment,
              createdAt: log.createdAt.toISOString(),
              ...(delegated ?? {})
            };
          }),
        ...delegationAuditLogs.map(entry => {
          const meta = object(entry.metadata);
          const toUserId = typeof meta.toUserId === "string" ? meta.toUserId : "";
          const toUserName = toUserId ? person(toUserId).name : "受托人";
          const principalId = entry.actorUserId ?? "";
          const principalName = principalId ? person(principalId).name : "委托人";
          const dutyLabel = typeof meta.dutyLabel === "string" && meta.dutyLabel.trim() ? `（${meta.dutyLabel.trim()}）` : "";
          const isCreate = entry.action === "approval.delegation.create";
          return {
            id: `delegation-audit:${entry.id}`,
            actor: principalId ? { id: principalId, name: principalName } : { id: "system", name: "系统" },
            action: isCreate ? "创建审批委托" : "撤销审批委托",
            comment: isCreate ? `委托给 ${toUserName}${dutyLabel}` : `撤销对 ${toUserName} 的临时委托${dutyLabel}`,
            createdAt: entry.createdAt.toISOString(),
            isDelegated: true as const,
            delegatedByUserId: principalId || undefined,
            delegatedByName: principalName,
            ...(toUserId ? { delegatedToUserId: toUserId, delegatedToName: toUserName } : {})
          };
        })
      ].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)),
      reminders: requests.map(request => {
        const meta = object(request.metadata);
        const isInApp = meta.kind === "in_app_request";
        const resultKind = isInApp ? "in_app_result" : "sms_result";
        const result = logs.find(log => log.action === "remind" && object(log.metadata).kind === resultKind && object(log.metadata).requestId === request.id);
        const partial = isInApp ? [] : logs.filter(log => object(log.metadata).kind === "sms_recipient_result" && object(log.metadata).requestId === request.id).map(log => {
          const receipt = object(log.metadata);
          return { userId: String(receipt.userId), status: String(receipt.status), message: String(receipt.message) };
        });
        return {
          id: request.id,
          actor: person(request.actorUserId),
          createdAt: request.createdAt.toISOString(),
          channel: isInApp ? ("in_app" as const) : ("sms" as const),
          ...(typeof meta.note === "string" && meta.note.trim() ? { note: meta.note.trim() } : {}),
          recipients: strings(meta.recipientIds).map(person),
          results: Array.isArray(object(result?.metadata).results) ? object(result?.metadata).results as unknown as Array<{ userId: string; status: string; message: string }> : partial,
          pending: !result
        };
      })
    };
  }
}
