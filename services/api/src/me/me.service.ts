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
import { isLegacySettlementApproval } from "../settlement/legacy-settlement-approval";
import { isRetiredProjectEmployeeLoan } from "../project-expense/project-employee-loan-retirement";
import { currentSpotPaymentDuty, spotPaymentDutyAssignments, spotPaymentDutySelect } from "../spot-procurement/spot-payment-execution-duty";
import { workItemNoticeKey, workItemNoticeSnapshot } from "./work-item-notice-snapshot";
import { formatStayedDuration, independentPendingWorkItems } from "./independent-pending-work-items";
import { startedAdditionalIndependentWorkItems } from "./started-independent-work-items";
import { findApprovalInstanceIdsWithApprovals } from "../approval/approval-withdrawal-guard";
import {
  SUPPORTED_WITHDRAW_BUSINESS_TYPES,
  isBusinessStatusWithdrawable,
  isEligibleWithdrawalActor,
  resolveApprovalWithdrawHint
} from "../approval/approval-withdrawal-dispatcher.service";
import { SOURCES as INDEPENDENT_PROGRESS_SOURCES } from "../approval/independent-approval-progress.sources";
import {
  attachUpcomingCanRemindFlags,
  independentUpcomingApprovalWorkItems,
  sortUpcomingWorkItems
} from "./upcoming-approval-work-items";
import { computeNavBadgeCounts, sortPendingWorkItems } from "./navigation-badge-counts";
import {
  groupWorkItems,
  workItemActionGroup,
  type WorkItemActionGroupKey
} from "./work-item-action-group";
import { approvalDutyTarget } from "../approval/approval-duty-sms-intent";
import { SpotProcurementPilotService } from "../spot-procurement/spot-procurement-pilot.service";
import { IndependentApprovalProgressService } from "../approval/independent-approval-progress.service";
import { parallelLoanWhere, parallelReimbursementWhere, projectIncidentalExpenseWhere, resolveExpenseParallelDutyIdentity, supportsExpenseParallelApproval } from "../expense-claim/expense-claim-parallel-approval";
import { expenseClaimFundingDuty, expenseFundingFacets } from "../expense-claim/expense-claim-funding-duty";
import { workItemApprovalInstanceId, workItemNoticeAt } from "./work-item-notice-order";
import { contractParallelDutyIdentity, contractRoundSubmissionSnapshot, hasActiveContractGlobalRole } from "../contract/contract-parallel-duty-access";
import { resolveContractOriginators } from "../contract/contract-originators";
import { resolveGovernedFinalArchiveAccess } from "../contract/contract-final-archive-access";
import { readContractV2LifecycleContext } from "../contract/contract-v2-lifecycle-context";
import { RegisteredPaymentExecutionService } from "../payment/registered-payment-execution.service";
import { spotPurchaseWorkItems } from "../spot-procurement/spot-purchase-work-items";
import {
  FUND_HISTORICAL_RECEIPT_WORK_ITEM_TYPES,
  fundHistoricalReceiptWorkItems,
  fundReviewWorkItems,
  fundTransferWorkItems,
  outboundLoanDisbursementWorkItems
} from "../fund-account/fund-account-work-items";
import { principalReturnWorkItems } from "./principal-return-work-items";
import { generalRequestWorkItems } from "../general-procurement/general-procurement-request-work-items";
import { rejectedApprovalCorrectionWorkItems } from "./rejected-approval-work-items";
import { generalRequestActor } from "../general-procurement/general-procurement-request-access";
import {scopedSpotDutyNodeIndexes, SPOT_APPROVAL_DUTY_RESOURCE} from "../approval/spot-approval-duty-access";
import { activeApprovalNodeIndexes, hasVersionedApprovalNodes, isApprovalDutyComplete, isParallelApprovalRound, isSerialApprovalRound } from "../approval/parallel-approval-protocol";
import {companyTransferWorkItems} from "../company-transfer/company-transfer-workitems";
import {contractHandlingWorkItems} from "../contract-ledger/contract-handling-workitems";
import { addContractRelationshipSummaries } from "../contract-ledger/contract-relationship-summary";
import { generalProcurementActor } from "../general-procurement/general-procurement-access";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { loadPositionsByIdsCached } from "../auth/position-catalog-cache";
import { getRequestAuthContext } from "../auth/request-auth-context";
import { getMeCachedEntry, getMeReadCacheEpoch, ME_READ_CACHE_TTL_MS, setMeCachedEntry } from "./me-read-cache";
import { getUserFormDraftFormMeta } from "../user-form-draft/user-form-draft.constants";
import { BadRequestException, ConflictException, ForbiddenException, Injectable, Optional } from "@nestjs/common";
import { Prisma, type ContractVersion } from "@prisma/client";
import { createHash, randomBytes } from "node:crypto";
import {
  CONTRACT_RELATIONSHIP_LABELS,
  canPerform,
  downstreamContractRelationship,
  hasNavigationEntryAccess,
  isApprovalOverdue,
  resolveEffectiveRoleKeys,
  type BusinessAction,
  type RoleKey
} from "@jiangkong/shared-domain";
import {
  formatApprovalNodeName,
  resolvePendingHandlersForInstances,
  sanitizeApprovalDisplayText,
  type PendingHandlerMode
} from "../approval/pending-handler-display";
import { activeApprovalDelegatorIds } from "../approval/active-approval-delegations";
import {
  frozenCandidateUserIds,
  isGovernedFrozenApprovalNode,
  resolveApprovalReviewIdentity,
  type ApprovalActorRoleScopes,
  type FrozenApprovalNode
} from "../approval/approval-review-identity";
import { requiresApprovalSelfReviewConfirmation } from "../approval/approval-self-review";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import { FileService } from "../file/file.service";
import { dbMoneyToBigInt, formatMoneyCentsAsPlainYuan, formatMoneyCentsAsYuan } from "../money/decimal-money";
import {
  CONTRACT_TAKEOVER_HANDOVER_DUTIES,
  parseTakeoverHandoverSnapshot,
  type ContractTakeoverHandoverDuty
} from "../contract-takeover/contract-takeover-handover";

export const MAX_SIGNATURE_IMAGE_DIMENSION = 4096;
export const MAX_SIGNATURE_IMAGE_PIXELS = 4096 * 4096;
const PNG_SIGNATURE_BYTES = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

function parsePngDimensions(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.length < 33) {
    return null;
  }
  for (let i = 0; i < PNG_SIGNATURE_BYTES.length; i += 1) {
    if (buffer[i] !== PNG_SIGNATURE_BYTES[i]) {
      return null;
    }
  }
  if (
    buffer.readUInt32BE(8) !== 13 ||
    buffer.subarray(12, 16).toString("ascii") !== "IHDR"
  ) {
    return null;
  }
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20)
  };
}

function parseJpegDimensions(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) {
    return null;
  }
  let offset = 2;
  while (offset + 4 <= buffer.length) {
    if (buffer[offset] !== 0xff) {
      return null;
    }
    while (offset < buffer.length && buffer[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= buffer.length) {
      return null;
    }
    const marker = buffer[offset]!;
    offset += 1;
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      if (marker === 0xd9) return null;
      continue;
    }
    if (offset + 2 > buffer.length) {
      return null;
    }
    const length = buffer.readUInt16BE(offset);
    if (length < 2 || offset + length > buffer.length) {
      return null;
    }
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc
    ) {
      if (length < 7 || offset + 7 > buffer.length) {
        return null;
      }
      return {
        height: buffer.readUInt16BE(offset + 3),
        width: buffer.readUInt16BE(offset + 5)
      };
    }
    if (marker === 0xda) {
      return null;
    }
    offset += length;
  }
  return null;
}

function assertBoundedSignatureDimensions(
  dimensions: { width: number; height: number },
  outOfBoundsMessage: string
): void {
  const { width, height } = dimensions;
  if (
    width < 1 ||
    height < 1 ||
    width > MAX_SIGNATURE_IMAGE_DIMENSION ||
    height > MAX_SIGNATURE_IMAGE_DIMENSION ||
    width * height > MAX_SIGNATURE_IMAGE_PIXELS
  ) {
    throw new BadRequestException(outOfBoundsMessage);
  }
}

export interface UploadSignatureInput {
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  buffer: Buffer;
}

interface CanvasSignatureHandoffOptions {
  handoffToken?: string;
}

export type WorkbenchCardTone = "default" | "primary" | "warning" | "danger" | "success";

export interface WorkbenchCard {
  id:
    | "contract_takeover_todo"
    | "contract_takeover_review"
    | "contract_takeover_continuation"
    | "approval_todo"
    | "approved_pending_payment"
    | "historical_balance_missing"
    | "payment_blocked";
  title: string;
  count: number;
  description: string;
  targetPath: string;
  actionText: string;
  tone: WorkbenchCardTone;
}

export interface WorkbenchSummary {
  generatedAt: string;
  visibleProjectCount: number;
  cards: WorkbenchCard[];
}

export type WorkItemQueueKey = "pending" | "blocked" | "started" | "drafts";

function isNonInsideContractSubject(signingSubjectType: string) {
  return signingSubjectType === "affiliate" || signingSubjectType === "upward";
}

/** 审批中心视图（Plan A）：待我审批、即将到我、我发起的、已处理；全部在途与归档由审批进度接口提供。 */
export type ApprovalCenterViewKey =
  | "pendingApproval"
  | "upcomingApproval"
  | "startedByMe"
  | "handledByMe";
export type WorkItemKind =
  | "draft"
  | "contract_takeover"
  | "archive"
  | "approval"
  | "payment_execution"
  | "procurement"
  | "blocker";

const workItemExpenseDutyIndexes = Symbol("expenseDutyIndexes");
const workItemApprovalInstance = Symbol("approvalInstance");
const scopeGlobalRoleKeys = Symbol("scopeGlobalRoleKeys");

const INDEPENDENT_WORK_ITEM_PROGRESS_KIND_ALIASES: Record<string, string> = {
  contract_takeover: "takeover_review",
  operating_cost_attribution_confirmation: "operating_cost_attribution",
  project_upstream_fund_fact: "upstream_fund",
  project_affiliate_contract_fact: "affiliate_contract",
  project_affiliate_settlement_fact: "affiliate_settlement",
  project_affiliate_payment_fact: "affiliate_payment",
  project_affiliate_company_contract: "affiliate_company_contract",
  project_upstream_settlement: "upstream_settlement",
  project_owner_contract: "owner_contract",
  project_owner_contract_supplement: "owner_contract_supplement",
  project_close_decision_submission: "project_close_profit",
  contract_tax_fact_revision: "tax_fact_review",
  contract_takeover_batch: "takeover_batch_review",
  contract_takeover_contract_facts: "takeover_contract_confirmation",
  contract_takeover_finance_facts: "takeover_finance_confirmation",
  contract_takeover_correction: "takeover_correction",
  spot_procurement_abnormal_termination: "abnormal_termination",
  contract_layout_template: "layout_template"
};

const VALID_INDEPENDENT_PROGRESS_KINDS: ReadonlySet<string> = new Set(
  INDEPENDENT_PROGRESS_SOURCES.map((src) => src.kind)
);

function resolveWorkItemIndependentProgressKind(candidate: Pick<WorkItem, "id" | "businessType" | "progressBusinessType" | "currentNode">): string | null {
  if (candidate.progressBusinessType) return candidate.progressBusinessType;
  const rawId = candidate.id.replace(/^started:/u, "");
  if (rawId.startsWith("external-contract-seal:")) return "external_contract_seal";
  if (rawId.startsWith("external-contract-archive-upload:") || rawId.startsWith("external-contract-archive-confirm:")) {
    return "external_contract_archive";
  }
  if (rawId.startsWith("project-construction-payment-correction:upstream:")) return "upstream_fund";
  if (rawId.startsWith("project-construction-payment-correction:affiliate:")) return "affiliate_payment";
  if (rawId.startsWith("company_transfer_correction:")) return "company_transfer_original_debt_correction";
  if (rawId.startsWith("settlement-archive:")) return "settlement_archive";
  if (rawId.startsWith("contract-v2-seal:")) return "contract_seal";
  if (rawId.startsWith("contract-archive:")) {
    return ["待同意用章", "待确认用章"].includes(candidate.currentNode) ? "contract_seal" : "contract_archive";
  }
  if (!candidate.businessType) return null;
  return INDEPENDENT_WORK_ITEM_PROGRESS_KIND_ALIASES[candidate.businessType] ?? candidate.businessType;
}

export interface WorkItem {
  contractRelationshipLabel?: string; signingParty?: string; accountingEffect?: string;
  id: string;
  reminderId?: string;
  latestInAppReminder?: {
    id: string;
    actorName: string;
    remindedAt: string;
    note: string | null;
  };
  noticeKey?: string;
  [workItemNoticeAt]?: Date;
  [workItemExpenseDutyIndexes]?: number[];
  [workItemApprovalInstanceId]?: string;
  [workItemApprovalInstance]?: ApprovalInstanceForWorkItem;
  type: WorkItemKind;
  title: string;
  /** 清晰的事由/事项摘要，供工作台与审批中心主列直接展示。 */
  summary?: string | null;
  /** 简洁中文业务要素标签数组（每项 ≤ 14 字，最多 4 项），供前端 3 秒看清单据性质。 */
  summaryTags?: string[];
  /** 可序列化的提交/创建时间 ISO 字符串（不依赖会被 JSON 丢弃的 Symbol）。 */
  submittedAt?: string | null;
  projectName: string;
  projectId?: string;
  businessCode: string;
  businessType?: string;
  /** 差异化业务子类中文名（如员工报销/无合同直付/暂支备用金/表外合同审批/对上合同审批/代付归还审批）。 */
  businessTypeLabel?: string | null;
  /** 审批进度面板查询专用业务类型（当工作项 businessType 与审批进度引擎类型不一致时提供精确映射）。 */
  progressBusinessType?: string;
  /** 审批进度面板查询专用业务 ID（当工作项 businessId 与审批进度引擎主键不一致时提供精确映射，如代付原债更正）。 */
  progressBusinessId?: string;
  businessId?: string;
  amountText: string;
  currentNode: string;
  stayedText: string;
  nextAction: string;
  targetPath: string;
  tone: WorkbenchCardTone;
  ageDays?: number;
  agingStatus?: "current" | "long_running" | "stale";
  /** 实际申请人/报销人（代填场景与 handlerName 区分）。 */
  applicantName?: string | null;
  /** 经办人（实际提交/跟进人员）。 */
  handlerName?: string | null;
  /** 采购人姓名（零星采购申请/付款等有采购人快照时填充）。 */
  purchaserName?: string | null;
  /** 付款方/甲方/承担主体（公司主体、施工企业或公共现金）。 */
  payerName?: string | null;
  /** 收款人/相对方（往来单位、供应商或收款方名称）。 */
  payeeName?: string | null;
  businessStatus?: string;
  /** 超过统一审批 SLA（48小时）未动作，仅用于审批中心筛选。 */
  overdue?: boolean;
  /** 当前账号此刻是否持有有效职责可办理；查看权不等于办理权。 */
  canHandle?: boolean;
  /** 并联轮完成职责数/必需职责数，用于摘要。 */
  parallelCompletion?: { completed: number; total: number };
  /** 首页动作分组（待审批/待复核/待采购/待付款/待补资料/其他），由投影层集中计算。 */
  actionGroup?: WorkItemActionGroupKey;
  /** 当前待办人真实姓名列表（多人审批含全部未完成岗位审批人，当前登录人排最前）。 */
  currentHandlerNames?: string[];
  /** 当前待办人模式：single 单人 / any 任一人审批 / all 多人审批。 */
  currentHandlerMode?: PendingHandlerMode;
  /** 当前待办阶段/岗位通俗中文副标题（供两行展示第二行使用）。 */
  currentHandlerSubtitle?: string;
  /** 唯一标识当前单据当前轮次当前待办步骤（推进到下一棒时必然变化，用于连审兼岗留本单判定）。 */
  dutyStepKey?: string;
  /** 审批流当前待办节点序号（存在节点序号时填充）。 */
  nodeIndex?: number;
  /** 审批实例 ID 或独立复核进度 ID（"independent:<kind>:<id>"），供前端直连进度/催办弹窗。 */
  approvalInstanceId?: string;
  /** 与 approvalInstanceId 一致的审批进度主键，便于直接调用 GET /approval-progress/:id 或催办。 */
  progressInstanceId?: string;
  /** 当前活跃审批节点序号（0-based）。 */
  currentNodeIndex?: number;
  /** 审批流程总节点数。 */
  totalNodeCount?: number;
  /** 当前用户在后续串联链路中最早将轮到的节点序号；非后续节点审批人或当前已轮到时为 null。 */
  myUpcomingNodeIndex?: number | null;
  /** 当前用户即将审批的节点中文名称。 */
  myUpcomingNodeName?: string | null;
  /** 当前活跃节点到本人审批节点之间相隔的棒数（>= 1）。 */
  nodesAheadCount?: number | null;
  /** 当前用户此刻是否可直接发起催办（已综合校验权限、存在非本人待审人与节点冷却期）。 */
  canRemind?: boolean;
  /** 当前用户是否可直接撤回（与后端撤回守卫一致，供审批中心「我发起的」不依赖分页补全直接展示撤回按钮）。 */
  canWithdraw?: boolean;
  /** 撤回确认弹窗附加业务提示（释放额度/预留等）。 */
  withdrawHint?: string | null;
}

export interface WorkItemActionGroupView {
  key: Exclude<WorkItemActionGroupKey, "other">;
  title: string;
  description: string;
  count: number;
  targetPath: string;
  items: WorkItem[];
}

export interface FundsPendingReadBudget {
  remaining(): number;
  consume(rowCount: number): void;
}

export interface FundsExecutionCapabilities {
  isPublicCashCustodian: boolean;
  needsPublicCashCustodianSetup: boolean;
  hasGlobalFinanceStaff: boolean;
  financeStaffProjectIds: string[];
  executableContractPaymentProjectIds: string[];
}

export interface FundsPendingBusinessIds {
  contractPaymentIds: string[];
  spotPaymentIds: string[];
  expenseClaimIds?: string[];
  executionCapabilities?: FundsExecutionCapabilities;
}

interface FundsDelegatorRoleIndex {
  globalKeysByUserId: Map<string, RoleKey[]>;
  localKeysByUserProject: Map<string, RoleKey[]>;
  globalUserIdsByRole: Map<RoleKey, Set<string>>;
  localUserIdsByProjectRole: Map<string, Set<string>>;
}

function emptyFundsDelegatorRoleIndex(): FundsDelegatorRoleIndex {
  return {
    globalKeysByUserId: new Map(),
    localKeysByUserProject: new Map(),
    globalUserIdsByRole: new Map(),
    localUserIdsByProjectRole: new Map()
  };
}

function appendMapValue<K>(map: Map<K, Set<string>>, key: K, value: string): void {
  const values = map.get(key) ?? new Set<string>();
  values.add(value);
  map.set(key, values);
}

function fundsDelegatorCandidates(
  node: ApprovalNode,
  projectId: string,
  activeDelegatorIds: ReadonlySet<string>,
  roleIndex: FundsDelegatorRoleIndex
): string[] {
  const governed = isGovernedFrozenApprovalNode(node as unknown);
  if (governed) {
    return frozenCandidateUserIds(node).filter((userId) => activeDelegatorIds.has(userId));
  }
  const approvedRoleKeys = new Set(
    Array.isArray(node.approvedRoleKeys)
      ? node.approvedRoleKeys.filter((value: unknown): value is string => typeof value === "string")
      : []
  );
  const pendingRoleKeys = Array.isArray(node.roleKeys)
    ? node.roleKeys
        .filter((value: unknown): value is string => typeof value === "string")
        .filter((role: string) => !approvedRoleKeys.has(role)) as RoleKey[]
    : [];
  const candidates = new Set<string>();
  for (const role of pendingRoleKeys) {
    const globalCandidate = roleIndex.globalUserIdsByRole.get(role)?.values().next().value;
    const localCandidate = roleIndex.localUserIdsByProjectRole.get(
      `${projectId}\u0000${role}`
    )?.values().next().value;
    if (globalCandidate) candidates.add(globalCandidate);
    if (localCandidate) candidates.add(localCandidate);
  }
  return [...candidates];
}

export interface WorkItemsReadModel {
  noticePage?: { offset: number; size: number };
  noticeIndexVersion?: string;
  recentNotices?: WorkItem[];
  generatedAt: string;
  visibleProjectCount: number;
  queues: Record<WorkItemQueueKey, WorkItem[]>;
  queueMeta: Record<WorkItemQueueKey, {
    total: number;
    returned: number;
    truncated: boolean;
  }>;
  approvalCenter: Record<ApprovalCenterViewKey, WorkItem[]>;
  approvalCenterMeta?: {
    pendingApprovalTotal: number;
    upcomingApprovalTotal: number;
    startedByMeTotal: number;
    handledByMeTotal: number;
  };
  /** 左侧菜单红点计数（仅保留 > 0 路径，含 "/首页"、"/审批中心" 及各业务工作台）。 */
  navBadgeCounts?: Record<string, number>;
  /** 首页动作分组；缺失时客户端降级到四队列（旧接口桩兼容）。 */
  groups?: WorkItemActionGroupView[];
}

interface ProjectRoleScope {
  projectId: string;
  roleKeys: RoleKey[];
  projectRoleKeys?: RoleKey[];
}

interface DelegatorTodoCache {
  delegatorIdsPromise?: Promise<string[]>;
  roleKeysByKey: Map<string, Promise<RoleKey[]>>;
  roleScopesByKey?: Map<string, Promise<ApprovalActorRoleScopes>>;
}

interface ApprovalNode extends FrozenApprovalNode {
  name?: unknown;
  roleKeys?: unknown;
  approvedRoleKeys?: unknown;
  assignments?: unknown;
}

interface ApprovalAssignment {
  toUserId?: unknown;
  fromRoleKey?: unknown;
}

const LEGACY_APPROVAL_TYPES = [
  "contract_version",
  "contract_work_completion",
  "settlement",
  "payment_request",
  "project_fund_plan",
  "project_expense_request",
  "general_procurement",
  "expense_claim",
  "temporary_contract_advance",
  "temporary_contract_advance_expense_conversion",
  "external_contract_application",
  "fund_execution_case",
  "project_financing_quota",
  "project_settlement_exception_quota",
  "outbound_loan",
  "outbound_loan_write_off",
  "actual_purchase_batch_correction"
] as const;
const SPOT_APPROVAL_TYPES = ["spot_procurement_version", "spot_procurement_payment"] as const;
const RELEVANT_APPROVAL_TYPES = [
  ...LEGACY_APPROVAL_TYPES,
  ...SPOT_APPROVAL_TYPES
] as const;
const HANDLED_APPROVAL_TYPES = [
  ...RELEVANT_APPROVAL_TYPES,
  "company_transfer",
  "fund_account_balance_registration",
  "registered_principal_return"
] as const;
const COMPANY_LEVEL_HANDLED_APPROVAL_TYPES = new Set<string>([
  "fund_execution_case",
  "general_procurement",
  "outbound_loan",
  "outbound_loan_write_off",
  "company_transfer",
  "fund_account_balance_registration",
  "registered_principal_return",
  "actual_purchase_batch_correction"
]);

const activeTakeoverStatuses = [
  "draft",
  "pending_cashier",
  "pending_finance_review",
  "pending_finance",
  "pending_review",
  "confirmed",
  "needs_supplement"
];

function isSimpleTakeoverDraftData(draftData: unknown): boolean {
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

type ApprovalInstanceForWorkItem = {
  id: string;
  businessType: string;
  businessId: string;
  flowType: string;
  status: string;
  currentNodeIndex: number;
  frozenNodes: unknown;
  applicantUserId: string;
  createdAt: Date;
  updatedAt: Date;
};

interface ApprovalBusinessDetail {
  historicalEmployeeLoan?: boolean;
  requestProtocolVersion?: number;
  requestedByRoleKey?: string | null;
  contractApprovalVersion?: Pick<ContractVersion, "status" | "documentContentRevision" | "documentContentFingerprint">;
  expenseApproval?: {
    status: string;
    approvalInstanceId: string | null;
    countKey: "reimbursement" | "incidentalExpense" | "procurementPayment";
  };
  projectId: string | null;
  projectName: string;
  businessCode: string;
  businessTypeLabel?: string | null;
  title: string;
  summary?: string | null;
  summaryTags?: string[];
  payerName?: string | null;
  payeeName?: string | null;
  purchaserName?: string | null;
  applicantName?: string | null;
  handlerName?: string | null;
  submittedAt?: string | null;
  amountCents: bigint | null;
  targetPath: string;
}

function cleanOptionalText(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function resolveContractPayerName(
  contract: { companyEntityName?: string | null } | null | undefined,
  version?: {
    signingSubjectType?: string | null;
    companyEntityNameSnapshot?: string | null;
    affiliateNameSnapshot?: string | null;
  } | null
): string | null {
  if (version?.signingSubjectType === "affiliate" || version?.signingSubjectType === "upward") {
    return (
      cleanOptionalText(version.affiliateNameSnapshot) ??
      cleanOptionalText(contract?.companyEntityName) ??
      cleanOptionalText(version.companyEntityNameSnapshot)
    );
  }
  return (
    cleanOptionalText(contract?.companyEntityName) ??
    cleanOptionalText(version?.companyEntityNameSnapshot)
  );
}

function resolveExpenseClaimPayerName(row: {
  paymentSubjectNameSnapshot?: string | null;
  paymentSubject?: string | null;
  loanFundingChannel?: string | null;
  companyEntityNameSnapshot?: string | null;
}): string | null {
  return (
    cleanOptionalText(row.paymentSubjectNameSnapshot) ??
    (row.paymentSubject === "public_cash" || row.loanFundingChannel === "public_cash"
      ? "公共现金"
      : cleanOptionalText(row.companyEntityNameSnapshot))
  );
}

function resolveSpotPaymentPayerName(row: {
  payerCompanyNameSnapshot?: string | null;
  payerAccountKind?: string | null;
  originalDebtorCompanyName?: string | null;
}): string | null {
  return (
    cleanOptionalText(row.payerCompanyNameSnapshot) ??
    (row.payerAccountKind === "public_cash"
      ? "公共现金"
      : cleanOptionalText(row.originalDebtorCompanyName))
  );
}

function extractTransferPayerName(frozenParties: unknown): string | null {
  if (!frozenParties || typeof frozenParties !== "object" || Array.isArray(frozenParties)) {
    return null;
  }
  const parties = frozenParties as Record<string, unknown>;
  const rawSource = parties.sourceCompany ?? parties.source ?? parties.fromCompany;
  const source =
    rawSource && typeof rawSource === "object" && !Array.isArray(rawSource)
      ? (rawSource as Record<string, unknown>)
      : null;
  return (
    cleanOptionalText(typeof source?.name === "string" ? source.name : null) ??
    cleanOptionalText(typeof parties.sourceCompanyName === "string" ? parties.sourceCompanyName : null) ??
    cleanOptionalText(typeof parties.fromCompanyName === "string" ? parties.fromCompanyName : null)
  );
}

function extractTransferPayeeName(frozenParties: unknown): string | null {
  if (!frozenParties || typeof frozenParties !== "object" || Array.isArray(frozenParties)) {
    return null;
  }
  const parties = frozenParties as Record<string, unknown>;
  const rawDest = parties.destinationCompany ?? parties.destination ?? parties.toCompany;
  const dest =
    rawDest && typeof rawDest === "object" && !Array.isArray(rawDest)
      ? (rawDest as Record<string, unknown>)
      : null;
  return (
    cleanOptionalText(typeof dest?.name === "string" ? dest.name : null) ??
    cleanOptionalText(typeof parties.destinationCompanyName === "string" ? parties.destinationCompanyName : null) ??
    cleanOptionalText(typeof parties.toCompanyName === "string" ? parties.toCompanyName : null)
  );
}

function toIsoDate(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function deriveSummaryFromTitle(title: string | null | undefined): string | null {
  if (typeof title !== "string") return null;
  const clean = title.trim();
  if (!clean) return null;
  const withoutRejected = clean.replace(/^【已驳回】\s*/u, "");
  const colonIdx = withoutRejected.indexOf("：");
  if (colonIdx > 0 && colonIdx < withoutRejected.length - 1) {
    const rest = withoutRejected.slice(colonIdx + 1).trim();
    if (rest) return rest;
  }
  return withoutRejected;
}

function formatWorkItemNonApprovalSubtitle(currentNode: string): string {
  const clean = sanitizeApprovalDisplayText(currentNode, "待办理");
  if (!clean) return "待办理";
  if (
    clean.startsWith("待") ||
    clean.startsWith("已") ||
    clean.includes("草稿") ||
    clean.includes("驳回") ||
    clean.includes("退回") ||
    clean.includes("失败") ||
    clean.includes("缺失") ||
    clean.includes("未确认") ||
    clean.includes("任一人审批") ||
    clean.includes("多人审批")
  ) {
    return clean;
  }
  return `待${clean}`;
}

function countApprovedDutySteps(frozenNodes: unknown): number {
  if (!Array.isArray(frozenNodes)) return 0;
  let count = 0;
  for (const rawNode of frozenNodes) {
    if (!rawNode || typeof rawNode !== "object") continue;
    const node = rawNode as { approvedRoleKeys?: unknown };
    if (Array.isArray(node.approvedRoleKeys) && node.approvedRoleKeys.length > 0) {
      count += node.approvedRoleKeys.length;
    } else if (isApprovalDutyComplete(rawNode)) {
      count += 1;
    }
  }
  return count;
}

function finalizeWorkItemMetadata(
  items: WorkItem[],
  currentUserName?: string | null
): void {
  const cleanCurrentUser = cleanOptionalText(currentUserName);
  for (const item of items) {
    item.submittedAt =
      cleanOptionalText(item.submittedAt) ??
      toIsoDate(item[workItemNoticeAt]);
    item.summary =
      cleanOptionalText(item.summary) ??
      deriveSummaryFromTitle(item.title);
    const handler = cleanOptionalText(item.handlerName);
    const applicant = cleanOptionalText(item.applicantName);
    item.handlerName = handler ?? applicant ?? null;
    item.applicantName = applicant ?? handler ?? null;
    item.payerName = cleanOptionalText(item.payerName) ?? cleanOptionalText(item.signingParty);
    item.payeeName = cleanOptionalText(item.payeeName);
    if (item.purchaserName !== undefined) {
      const cleanPurchaser = cleanOptionalText(item.purchaserName);
      if (cleanPurchaser) item.purchaserName = cleanPurchaser;
      else delete item.purchaserName;
    }
    if (item.businessTypeLabel !== undefined) {
      const cleanLabel = cleanOptionalText(item.businessTypeLabel);
      if (cleanLabel) item.businessTypeLabel = cleanLabel;
      else delete item.businessTypeLabel;
    }
    if (item.summaryTags !== undefined) {
      const normalizedTags = buildSummaryTags(item.summaryTags);
      if (normalizedTags?.length) item.summaryTags = normalizedTags;
      else delete item.summaryTags;
    }
    item.currentNode = sanitizeApprovalDisplayText(item.currentNode, "待办理");
    if (!item.dutyStepKey) {
      const stepSuffix = cleanOptionalText(item.businessStatus) ?? item.currentNode;
      item.dutyStepKey = `${item.id}:${stepSuffix}`;
    }

    if (item.currentHandlerSubtitle) {
      item.currentHandlerSubtitle = sanitizeApprovalDisplayText(
        item.currentHandlerSubtitle,
        "待办理"
      );
    } else if (item.type === "draft" && !item.id.startsWith("rejected-approval:")) {
      item.currentHandlerSubtitle = item.currentNode.includes("草稿")
        ? item.currentNode
        : "草稿待提交";
      if (!item.currentHandlerNames?.length) {
        const draftOwner =
          (item.handlerName && item.handlerName !== "经办人" ? item.handlerName : null) ??
          (item.applicantName && item.applicantName !== "经办人" ? item.applicantName : null) ??
          cleanCurrentUser;
        if (draftOwner) {
          item.currentHandlerNames = [draftOwner];
          item.currentHandlerMode ??= "single";
        }
      }
    } else {
      item.currentHandlerSubtitle = formatWorkItemNonApprovalSubtitle(item.currentNode);
      if (
        !item.currentHandlerNames?.length &&
        item.canHandle !== false &&
        cleanCurrentUser
      ) {
        item.currentHandlerNames = [cleanCurrentUser];
        item.currentHandlerMode ??= "single";
      }
    }
  }
}

function formatSpotMaterialSummary(materialNames: readonly string[]): string | null {
  const clean = materialNames
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
  if (!clean.length) return null;
  if (clean.length <= 2) return clean.join("、");
  return `${clean.slice(0, 2).join("、")}等${clean.length}项`;
}

function queueMeta(items: WorkItem[], maxReturned?: number) {
  const returned = maxReturned === undefined ? items.length : Math.min(items.length, maxReturned);
  return {
    total: items.length,
    returned,
    truncated: items.length > returned
  };
}

function supportsDraftAggregation(prisma: PrismaService) {
  const delegates = prisma as unknown as Record<string, unknown>;
  return [
    "settlementDraft",
    "spotProcurement",
    "spotProcurementPayment",
    "contractBusinessTemplate",
    "contractBusinessTemplateVersion",
    "contractLayoutTemplate",
    "contractLayoutTemplateVersion",
    "standardClause",
    "standardClauseVersion",
    "settlementTemplate",
    "settlementTemplateVersion"
  ].every((name) => Boolean(delegates[name]));
}

function supportsSpotPaymentExecutionAggregation(prisma: PrismaService) {
  const delegates = prisma as unknown as Record<string, unknown>;
  return Boolean(delegates.spotProcurementPayment);
}

@Injectable()
export class MeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly files: FileService,
    private readonly audit: AuditService = new AuditService(),
    @Optional() private readonly independentApprovals?: IndependentApprovalProgressService,
    @Optional() private readonly spotPilot?: SpotProcurementPilotService
  ) {}

  getCanvasSignatureCapabilities(userId: string) {
    void userId;
    return {
      availableActions: [
        "upload_canvas_signature",
        "create_canvas_signature_handoff"
      ] as const
    };
  }

  // 历史上传图入口：仅保留给已存在的签名资料预览，不会创建未来审批可用的手写签名版本。
  async setSignature(userId: string, input: UploadSignatureInput) {
    const normalizedMime = input.mimeType.trim().toLowerCase();
    const isPngMime = normalizedMime === "image/png";
    const isJpegMime = normalizedMime === "image/jpeg" || normalizedMime === "image/jpg";
    if (!isPngMime && !isJpegMime) {
      throw new BadRequestException("个人签名图片只能上传 PNG 或 JPEG 格式");
    }
    // 仅接受完整的 PNG IHDR / JPEG SOF 头与安全像素范围，挡掉伪装 mime 或超大解压像素炸弹。
    const dimensions = isPngMime
      ? parsePngDimensions(input.buffer)
      : parseJpegDimensions(input.buffer);
    if (!dimensions) {
      throw new BadRequestException("个人签名图片只能上传 PNG 或 JPEG 格式");
    }
    assertBoundedSignatureDimensions(
      dimensions,
      "签名图片像素尺寸超出系统限制，请调整分辨率后重试。"
    );

    const file = await this.files.uploadPrivateFile({
      originalName: input.originalName,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      uploadedByUserId: userId,
      buffer: input.buffer
    });

    await this.prisma.user.update({
      where: { id: userId },
      data: { signatureFileId: file.id }
    });

    return { signatureFileId: file.id };
  }

  // Canvas 输出必须是透明 PNG；每次签名都保存不可变版本，旧版本仍由文件绑定保护。
  async setCanvasSignature(
    userId: string,
    input: UploadSignatureInput,
    options: CanvasSignatureHandoffOptions = {}
  ) {
    const dimensions = input.mimeType === "image/png" ? parsePngDimensions(input.buffer) : null;
    if (!dimensions) {
      throw new BadRequestException("签名图片无法识别，请保留当前笔迹并重试保存。");
    }
    assertBoundedSignatureDimensions(
      dimensions,
      "签名图片像素尺寸超出系统限制，请重新签名后重试。"
    );

    const file = await this.files.uploadPrivateFile({
      originalName: "手写签名.png",
      mimeType: "image/png",
      sizeBytes: input.sizeBytes,
      uploadedByUserId: userId,
      buffer: input.buffer
    });
    const contentSha256 = createHash("sha256").update(input.buffer).digest("hex");
    const signatureVersion = await this.prisma.$transaction(async (tx) => {
      const handoff = options.handoffToken
        ? await this.lockCanvasSignatureHandoff(tx, userId, options.handoffToken)
        : null;
      const storedFile = await tx.fileObject.findUnique({
        where: { id: file.id },
        select: { contentSha256: true, storageStatus: true }
      });
      if (storedFile?.storageStatus !== "active" || storedFile.contentSha256 !== contentSha256) {
        throw new Error("手写签名文件校验失败，请重新签名后重试");
      }
      const version = await tx.handwrittenSignatureVersion.create({
        data: { userId, fileId: file.id, contentSha256, source: "canvas" }
      });
      // 继续维护旧字段，保证既有个人设置预览和历史回退入口可读；审批快照不再读取它。
      await tx.user.update({ where: { id: userId }, data: { signatureFileId: file.id } });
      if (handoff) {
        await tx.handwrittenSignatureHandoff.update({
          where: { id: handoff.id },
          data: { completedAt: new Date(), signatureVersionId: version.id }
        });
      }
      await this.audit.record(tx, {
        actorUserId: userId,
        action: "me.signature.canvas.update",
        businessType: "handwritten_signature_version",
        businessId: version.id,
        metadata: handoff
          ? { fileId: file.id, source: "handoff", handoffId: handoff.id }
          : { fileId: file.id, source: "direct" }
      });
      return version;
    });
    return { signatureFileId: file.id, signatureVersionId: signatureVersion.id };
  }

  async createCanvasSignatureHandoff(userId: string) {
    const token = randomBytes(32).toString("base64url");
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 5 * 60 * 1000);
    await this.prisma.$transaction(async (tx) => {
      await tx.handwrittenSignatureHandoff.updateMany({
        where: { ownerUserId: userId, completedAt: null, invalidatedAt: null, expiresAt: { gt: now } },
        data: { invalidatedAt: now }
      });
      await tx.handwrittenSignatureHandoff.create({
        data: { ownerUserId: userId, tokenHash: this.hashCanvasSignatureHandoff(token), expiresAt }
      });
    });
    return { token, expiresAt: expiresAt.toISOString() };
  }

  async getCanvasSignatureHandoff(userId: string, token: string) {
    const handoff = await this.prisma.handwrittenSignatureHandoff.findUnique({
      where: { tokenHash: this.hashCanvasSignatureHandoff(token) },
      select: { ownerUserId: true, expiresAt: true, invalidatedAt: true, completedAt: true, signatureVersionId: true }
    });
    this.assertCanvasSignatureHandoff(handoff, userId, { allowCompleted: true });
    return {
      expiresAt: handoff!.expiresAt.toISOString(),
      completedAt: handoff!.completedAt?.toISOString() ?? null,
      signatureVersionId: handoff!.signatureVersionId,
      availableActions: handoff!.completedAt ? [] : ["complete_canvas_signature_handoff"]
    };
  }

  async getSignatureTicket(userId: string) {
    const [activeVersion, user] = await Promise.all([
      this.prisma.handwrittenSignatureVersion.findFirst({
        where: { userId, source: "canvas" },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { fileId: true }
      }),
      this.prisma.user.findUnique({ where: { id: userId }, select: { signatureFileId: true } })
    ]);
    const fileId = activeVersion?.fileId ?? user?.signatureFileId;
    if (!fileId) {
      return null;
    }

    const ticket = await this.files.createDownloadTicket(fileId, {
      actorUserId: userId,
      downloadReason: "个人签名预览"
    });
    return { ...ticket, signatureSource: activeVersion ? "canvas" as const : "legacy" as const };
  }

  private hashCanvasSignatureHandoff(token: string) {
    return createHash("sha256").update(token).digest("hex");
  }

  private async lockCanvasSignatureHandoff(
    tx: Prisma.TransactionClient,
    userId: string,
    token: string
  ) {
    const [handoff] = await tx.$queryRaw<Array<{
      id: string;
      ownerUserId: string;
      expiresAt: Date;
      invalidatedAt: Date | null;
      completedAt: Date | null;
    }>>(Prisma.sql`
      SELECT "id", "ownerUserId", "expiresAt", "invalidatedAt", "completedAt"
      FROM "HandwrittenSignatureHandoff"
      WHERE "tokenHash" = ${this.hashCanvasSignatureHandoff(token)}
      FOR UPDATE
    `);
    this.assertCanvasSignatureHandoff(handoff, userId);
    return handoff!;
  }

  private assertCanvasSignatureHandoff(
    handoff: { ownerUserId: string; expiresAt: Date; invalidatedAt: Date | null; completedAt: Date | null } | null | undefined,
    userId: string,
    options: { allowCompleted?: boolean } = {}
  ) {
    if (!handoff) throw new BadRequestException("签名二维码无效或已失效，请在电脑端重新生成");
    if (handoff.ownerUserId !== userId) throw new ForbiddenException("请使用电脑端同一账号完成手写签名");
    if (handoff.invalidatedAt || handoff.expiresAt.getTime() <= Date.now() || (handoff.completedAt && !options.allowCompleted)) {
      throw new BadRequestException("签名二维码已过期或已使用，请在电脑端重新生成");
    }
  }

  async getWorkbenchSummary(userId: string): Promise<WorkbenchSummary> {
    const loadEpoch = getMeReadCacheEpoch();
    const scopes = await this.loadProjectRoleScopes(userId);
    const scopeFingerprint = roleScopesFingerprint(scopes);
    const cached = getMeCachedEntry<{ scopeFingerprint: string; summary: WorkbenchSummary }>(
      this.prisma,
      "summary",
      userId
    );
    if (cached && cached.scopeFingerprint === scopeFingerprint) {
      return cached.summary;
    }

    const takeoverProjects = this.projectIdsFor(scopes, ["contract.create", "contract.submit"]);
    const takeoverConfirmProjects = this.projectIdsFor(scopes, ["contract.archive.confirm"]);
    const approvalProjects = this.projectIdsFor(scopes, [
      "contract.approve",
      "payment.approve",
      "project_expense.approve",
      "spot_procurement.approve",
      "spot_procurement.payment.approve"
    ]);
    const balanceProjects = this.projectIdsFor(scopes, [
      "contract.create",
      "contract.archive.confirm"
    ]);
    const paymentCreateProjects = this.projectIdsFor(scopes, ["payment.create"]);

    const [
      takeoverTodoCount,
      takeoverReviewCount,
      handoverContinuation,
      approvalSummary,
      paymentExecution,
      balanceMissingCount,
      paymentBlockedCount
    ] = await runBounded<unknown>(
      [
        () =>
          takeoverProjects.length
            ? this.countTakeovers(takeoverProjects, {
                takeoverStatus: { in: ["draft", "needs_supplement"] }
              })
            : Promise.resolve(null),
        () =>
          takeoverConfirmProjects.length
            ? this.countTakeovers(takeoverConfirmProjects, {
                takeoverStatus: "pending_review"
              })
            : Promise.resolve(null),
        () => this.contractTakeoverHandoverWorkItems(userId, scopes, new Map()),
        async () => {
          const [scopedSpotMandate, fundReviewTodos] = await Promise.all([
            typeof this.prisma.approvalDelegation?.findFirst === "function"
              ? this.prisma.approvalDelegation.findFirst({
                  where: {
                    toUserId: userId,
                    enabled: true,
                    actionKey: "spot_procurement.approve",
                    resourceType: SPOT_APPROVAL_DUTY_RESOURCE,
                    startsAt: { lte: new Date() },
                    endsAt: { gt: new Date() }
                  },
                  select: { id: true }
                })
              : Promise.resolve(null),
            fundReviewWorkItems(this.prisma, userId)
          ]);
          const globalRoles = this.globalRoleKeysFromScopes(scopes);
          const hasGlobalApprovalScope = globalRoles.some((role) =>
            role === "chairman" ||
            role === "general_manager" ||
            role === "deputy_general_manager" ||
            role === "finance_director" ||
            role === "contract_director" ||
            role === "comprehensive_director"
          );
          const hasOtherApprovalScope = Boolean(
            approvalProjects.length || scopedSpotMandate || fundReviewTodos.length || hasGlobalApprovalScope
          );
          const canApproveCompanyExpense =
            !hasOtherApprovalScope && (await this.hasCompanyExpenseApprovalRole(userId));
          const approvalCounts =
            hasOtherApprovalScope || canApproveCompanyExpense
              ? await this.countApprovalTodos(scopes, userId, !hasOtherApprovalScope)
              : null;
          return { fundReviewTodos, hasOtherApprovalScope, approvalCounts };
        },
        () => new RegisteredPaymentExecutionService(this.prisma).visibleWorkItems(userId),
        () =>
          balanceProjects.length
            ? this.countTakeovers(balanceProjects, {
                takeoverStatus: "confirmed",
                historicalBalanceConfirmedAt: null
              })
            : Promise.resolve(null),
        () =>
          paymentCreateProjects.length
            ? this.countTakeovers(paymentCreateProjects, {
                takeoverStatus: { in: activeTakeoverStatuses },
                OR: [{ takeoverStatus: { not: "confirmed" } }, { historicalBalanceConfirmedAt: null }]
              })
            : Promise.resolve(null)
      ],
      6
    ) as [
      number | null,
      number | null,
      WorkItem[],
      {
        fundReviewTodos: WorkItem[];
        hasOtherApprovalScope: boolean;
        approvalCounts: Awaited<ReturnType<MeService["countApprovalTodos"]>> | null;
      },
      Awaited<ReturnType<RegisteredPaymentExecutionService["visibleWorkItems"]>>,
      number | null,
      number | null
    ];

    const cards: WorkbenchCard[] = [];
    if (takeoverTodoCount !== null) {
      cards.push({
        id: "contract_takeover_todo",
        title: "待接管合同",
        count: takeoverTodoCount,
        description: "历史合同草稿或待补充资料，需要补录后提交复核。",
        targetPath: "/历史合同接管",
        actionText: "去接管",
        tone: "primary"
      });
    }

    if (takeoverReviewCount !== null) {
      cards.push({
        id: "contract_takeover_review",
        title: "待复核/确认接管",
        count: takeoverReviewCount,
        description: "历史合同已提交复核，等待合同部主管确认接管。",
        targetPath: "/历史合同接管",
        actionText: "去确认",
        tone: "warning"
      });
    }

    if (handoverContinuation.length) {
      cards.push({
        id: "contract_takeover_continuation",
        title: "接管后继续办理",
        count: handoverContinuation.length,
        description: "接管分工已登记，按合同、财务职责继续办理新结算和付款。",
        targetPath: "/结算工作台",
        actionText: "去办理",
        tone: "primary"
      });
    }

    const { fundReviewTodos, hasOtherApprovalScope, approvalCounts } = approvalSummary;
    if (approvalCounts && (hasOtherApprovalScope || approvalCounts.total)) {
      const total = approvalCounts.total + fundReviewTodos.length;
      const extraParts = [
        approvalCounts.fundExecution ? `资金执行 ${approvalCounts.fundExecution}` : "",
        approvalCounts.quota ? `额度审批 ${approvalCounts.quota}` : "",
        approvalCounts.batchCorrection ? `实际采购更正 ${approvalCounts.batchCorrection}` : ""
      ].filter(Boolean);
      cards.push({
        id: "approval_todo",
        title: "待审批",
        count: total,
        description: `${fundReviewTodos.length ? `余额核对 ${fundReviewTodos.length} · ` : ""}${approvalCounts.procurement || approvalCounts.procurementPayment ? `综合采购 ${approvalCounts.procurement} · 采购付款 ${approvalCounts.procurementPayment} · ` : ""}${approvalCounts.reimbursement ? `报销 ${approvalCounts.reimbursement} · ` : ""}${approvalCounts.incidentalExpense ? `零星费用 ${approvalCounts.incidentalExpense} · ` : ""}合同 ${approvalCounts.contract} · 结算 ${approvalCounts.settlement} · 付款 ${approvalCounts.payment} · 支出 ${approvalCounts.expense}${
          approvalCounts.spotProcurement || approvalCounts.spotPayment
            ? ` · 零星采购 ${approvalCounts.spotProcurement} · 零星付款 ${approvalCounts.spotPayment}`
            : ""
        }${extraParts.length ? ` · ${extraParts.join(" · ")}` : ""}`,
        targetPath: fundReviewTodos.length ? "/审批中心" : this.approvalTargetPath(approvalCounts),
        actionText: "去处理",
        tone: "primary"
      });
    }

    if (paymentExecution) {
      cards.push({
        id: "approved_pending_payment",
        title: "已批待付款",
        count: paymentExecution.total,
        description: "财务人员和综合部主管共同办理，实际付款后登记，凭证可后补。",
        targetPath: "/付款管理",
        actionText: "登记实付",
        tone: "warning"
      });
    }

    if (balanceMissingCount !== null) {
      cards.push({
        id: "historical_balance_missing",
        title: "历史余额未确认",
        count: balanceMissingCount,
        description: "历史已付、待付或占用余额未确认，付款容量还不能放心使用。",
        targetPath: "/历史合同接管",
        actionText: "补资料",
        tone: "danger"
      });
    }

    if (paymentBlockedCount !== null) {
      const globalRoleKeys = this.globalRoleKeysFromScopes(scopes);
      const effectiveRoles = Array.from(
        new Set<RoleKey>([
          ...resolveEffectiveRoleKeys(globalRoleKeys, []),
          ...scopes.flatMap((scope) => scope.roleKeys)
        ])
      );
      const canOpenPaymentLedger = hasNavigationEntryAccess(
        "ledger_payment",
        effectiveRoles,
        globalRoleKeys
      );
      cards.push({
        id: "payment_blocked",
        title: "付款阻断风险",
        count: paymentBlockedCount,
        description: "历史接管或余额未确认的合同暂无法发起付款，请先完成核对确认。",
        targetPath: canOpenPaymentLedger ? "/付款管理" : "/付款工作台",
        actionText: "看付款",
        tone: "danger"
      });
    }

    const summary: WorkbenchSummary = {
      generatedAt: new Date().toISOString(),
      visibleProjectCount: scopes.length,
      cards
    };
    setMeCachedEntry(
      this.prisma,
      "summary",
      userId,
      { scopeFingerprint, summary },
      ME_READ_CACHE_TTL_MS,
      Date.now(),
      loadEpoch
    );
    return summary;
  }

  async getWorkItems(userId: string, options?: { fresh?: boolean }): Promise<WorkItemsReadModel> {
    const loadEpoch = getMeReadCacheEpoch();
    const evaluatedAt = new Date();
    const scopes = await this.loadProjectRoleScopes(userId);
    const scopeFingerprint = roleScopesFingerprint(scopes);
    if (!options?.fresh) {
      const cached = getMeCachedEntry<{ scopeFingerprint: string; result: WorkItemsReadModel }>(
        this.prisma,
        "workItems",
        userId
      );
      if (cached && cached.scopeFingerprint === scopeFingerprint) {
        return cached.result;
      }
    }

    const projectIds = scopes.map((scope) => scope.projectId);
    const projectNameById = await this.projectNames(projectIds);

    const contractDraftProjectIds = this.projectIdsFor(scopes, [
      "contract.create",
      "contract.submit"
    ]);
    const activeInstancesPromise: Promise<ApprovalInstanceForWorkItem[]> =
      typeof this.prisma.approvalInstance?.findMany === "function"
        ? (this.prisma.approvalInstance.findMany({
            where: this.activeApprovalWhere(),
            orderBy: { updatedAt: "desc" }
          }) as Promise<ApprovalInstanceForWorkItem[]>)
        : Promise.resolve([]);
    const contractLifecycleItems = await this.contractV2LifecycleWorkItems(userId, projectIds, projectNameById);
    const [
      pending,
      upcomingRaw,
      draftResult,
      blockedTakeovers,
      startedApprovals,
      startedTakeovers,
      startedCompanyTransfers,
      startedIndependent,
      startedAdditionalIndependent,
      handledByMe
    ] = await runBounded<unknown>(
      [
        () =>
          this.collectCurrentPending(
            userId,
            scopes,
            projectNameById,
            evaluatedAt,
            contractLifecycleItems.pending,
            activeInstancesPromise
          ),
        () =>
          this.upcomingApprovalWorkItems(
            scopes,
            userId,
            projectNameById,
            evaluatedAt,
            activeInstancesPromise
          ),
        () =>
          this.myDraftWorkItems(
            userId,
            contractDraftProjectIds,
            projectIds,
            projectNameById
          ),
        () =>
          this.contractTakeoverWorkItems(
            this.projectIdsFor(scopes, ["contract.create", "contract.archive.confirm", "payment.create"]),
            ["confirmed"],
            projectNameById,
            "历史余额未确认",
            "确认余额后付款容量才可信",
            "danger",
            {
              historicalBalanceConfirmedAt: null
            }
          ),
        () => this.approvalWorkItems(scopes, userId, "started", evaluatedAt),
        () => this.startedContractTakeoverWorkItems(userId, projectIds, projectNameById),
        () => this.startedCompanyTransferWorkItems(userId, projectNameById),
        () =>
          independentPendingWorkItems({
            prisma: this.prisma,
            userId,
            scopes,
            globalRoleKeys: this.globalRoleKeysFromScopes(scopes),
            projectNameById,
            evaluatedAt,
            mode: "started"
          }),
        () =>
          startedAdditionalIndependentWorkItems({
            prisma: this.prisma,
            userId,
            projectNameById,
            evaluatedAt,
            spotPilot: this.spotPilot
          }),
        () => this.handledApprovalWorkItems(scopes, userId)
      ],
      4
    ) as [
      WorkItem[],
      WorkItem[],
      Awaited<ReturnType<MeService["myDraftWorkItems"]>>,
      WorkItem[],
      WorkItem[],
      WorkItem[],
      WorkItem[],
      WorkItem[],
      WorkItem[],
      WorkItem[]
    ];

    const blocked = [
      ...blockedTakeovers,
      ...contractLifecycleItems.blocked
    ];

    const startedDedup = new Set<string>();
    const started: WorkItem[] = [];
    for (const item of [
      ...startedApprovals,
      ...startedTakeovers,
      ...startedCompanyTransfers,
      ...startedIndependent,
      ...startedAdditionalIndependent
    ]) {
      if (startedDedup.has(item.id)) continue;
      startedDedup.add(item.id);
      started.push(item);
    }
    await this.attachStartedWithdrawFlags(started, userId);

    // 红点与队列互斥：已在 pending（当前待我处理）中的同一审批实例/单据绝不重复出现在即将到我中。
    const pendingInstanceIds = new Set<string>();
    const pendingBusinessKeys = new Set<string>();
    for (const item of pending) {
      if (item[workItemApprovalInstanceId]) pendingInstanceIds.add(item[workItemApprovalInstanceId]);
      if (item.approvalInstanceId) pendingInstanceIds.add(item.approvalInstanceId);
      if (item.id.startsWith("approval:")) pendingInstanceIds.add(item.id.slice("approval:".length));
      const generalMatch = /^general-request-duty:([^:]+):/.exec(item.id);
      if (generalMatch) pendingInstanceIds.add(generalMatch[1]);
      const principalMatch = /^principal-return-review:([^:]+):/.exec(item.id);
      if (principalMatch) pendingInstanceIds.add(principalMatch[1]);
      if (item.businessType && item.businessId) {
        pendingBusinessKeys.add(`${item.businessType}:${item.businessId}`);
      }
      if (item.progressBusinessType && (item.progressBusinessId ?? item.businessId)) {
        pendingBusinessKeys.add(`${item.progressBusinessType}:${item.progressBusinessId ?? item.businessId}`);
      }
      const independentKind = resolveWorkItemIndependentProgressKind(item);
      if (independentKind && (item.progressBusinessId ?? item.businessId)) {
        pendingBusinessKeys.add(`${independentKind}:${item.progressBusinessId ?? item.businessId}`);
      }
    }
    const dedupedUpcoming = upcomingRaw.filter((item) => {
      if (item.approvalInstanceId && pendingInstanceIds.has(item.approvalInstanceId)) return false;
      if (item.progressInstanceId && pendingInstanceIds.has(item.progressInstanceId)) return false;
      if (item.businessType && item.businessId && pendingBusinessKeys.has(`${item.businessType}:${item.businessId}`)) {
        return false;
      }
      if (
        item.progressBusinessType &&
        (item.progressBusinessId ?? item.businessId) &&
        pendingBusinessKeys.has(`${item.progressBusinessType}:${item.progressBusinessId ?? item.businessId}`)
      ) {
        return false;
      }
      return true;
    });

    await addContractRelationshipSummaries(this.prisma,[...pending,...dedupedUpcoming,...blocked,...started,...draftResult.items,...handledByMe]);
    await Promise.all([
      this.attachIndependentApprovalReminders(userId, pending, evaluatedAt),
      this.attachActiveApprovalReminders(userId, pending, evaluatedAt),
      attachUpcomingCanRemindFlags(this.prisma, dedupedUpcoming, evaluatedAt)
    ]);
    const currentUserName = await this.loadCurrentUserName(userId);
    finalizeWorkItemMetadata(pending, currentUserName);
    finalizeWorkItemMetadata([...dedupedUpcoming, ...blocked, ...started, ...handledByMe], null);
    finalizeWorkItemMetadata(draftResult.items, currentUserName);
    const upcomingApproval = sortUpcomingWorkItems(
      dedupedUpcoming.map((item) => ({ ...item, canHandle: false }))
    );
    for (const item of pending) item.actionGroup ??= workItemActionGroup(item);
    const sortedPending = sortPendingWorkItems(pending);
    const pendingApproval = sortedPending.filter(
      (item) => item.actionGroup === "approval" || item.actionGroup === "review"
    );

    const result: WorkItemsReadModel = {
      generatedAt: evaluatedAt.toISOString(),
      visibleProjectCount: scopes.length,
      queues: {
        pending: sortedPending,
        blocked: blocked.slice(0, 30),
        started,
        drafts: draftResult.items
      },
      queueMeta: {
        pending: queueMeta(sortedPending),
        blocked: queueMeta(blocked, 30),
        started: queueMeta(started),
        drafts: {
          total: draftResult.total,
          returned: draftResult.items.length,
          truncated: draftResult.total > draftResult.items.length
        }
      },
      approvalCenter: {
        // 委托待办已在 pending 中按当前职责产生，不再单列视图；逾期由 overdue 筛选。
        // 把关类（待审批 + 待复核确认）全部进入审批中心「待我审批」，纯执行/草稿/补资料不进入。
        // 「即将到我」独立陈列，严禁混入 pending / pendingApproval / navBadgeCounts 红点！
        pendingApproval,
        upcomingApproval,
        startedByMe: started,
        handledByMe
      },
      approvalCenterMeta: {
        pendingApprovalTotal: pendingApproval.length,
        upcomingApprovalTotal: upcomingApproval.length,
        startedByMeTotal: started.length,
        handledByMeTotal: handledByMe.length
      },
      navBadgeCounts: computeNavBadgeCounts(sortedPending, pendingApproval),
      // 分组计数取全量 pending（已按优先级排序），摘要由投影层取前 3 条。
      groups: groupWorkItems(sortedPending)
    };
    setMeCachedEntry(
      this.prisma,
      "workItems",
      userId,
      { scopeFingerprint, result },
      ME_READ_CACHE_TTL_MS,
      Date.now(),
      loadEpoch
    );
    return result;
  }

  async getWorkItemNotices(
    userId: string,
    requestedOffset: number,
    options?: { fresh?: boolean }
  ): Promise<WorkItemsReadModel> {
    const pageSize = 30;
    const { evaluatedAt, scopes, pending, noticeItems, snapshot } =
      await this.readAuthorizedNotices(userId, options);
    for (const item of pending) item.actionGroup ??= workItemActionGroup(item);
    const sortedPending = sortPendingWorkItems(pending);
    const pendingApproval = sortedPending.filter(
      (item) => item.actionGroup === "approval" || item.actionGroup === "review"
    );
    const offset = Math.min(requestedOffset, Math.floor(Math.max(0, sortedPending.length - 1) / pageSize) * pageSize);
    const items = sortedPending.slice(offset, offset + pageSize);
    const recentNotices = [...noticeItems].sort((left, right) =>
      (right[workItemNoticeAt]?.getTime() ?? 0) - (left[workItemNoticeAt]?.getTime() ?? 0)).slice(0, 10)
      .map(item => ({ ...item, noticeKey: workItemNoticeKey(item) }));
    return {
      generatedAt: evaluatedAt.toISOString(),
      visibleProjectCount: scopes.length,
      noticePage: { offset, size: pageSize },
      noticeIndexVersion: snapshot.version,
      recentNotices,
      queues: { pending: items, blocked: [], started: [], drafts: [] },
      queueMeta: {
        pending: { total: sortedPending.length, returned: items.length, truncated: items.length < sortedPending.length },
        blocked: queueMeta([]), started: queueMeta([]), drafts: queueMeta([])
      },
      approvalCenter: {
        pendingApproval,
        upcomingApproval: [],
        startedByMe: [],
        handledByMe: []
      },
      approvalCenterMeta: {
        pendingApprovalTotal: pendingApproval.length,
        upcomingApprovalTotal: 0,
        startedByMeTotal: 0,
        handledByMeTotal: 0
      },
      navBadgeCounts: computeNavBadgeCounts(sortedPending, pendingApproval)
    };
  }

  private async readAuthorizedNotices(userId: string, options?: { fresh?: boolean }) {
    const loadEpoch = getMeReadCacheEpoch();
    const scopes = await this.loadProjectRoleScopes(userId);
    const scopeFingerprint = roleScopesFingerprint(scopes);
    if (!options?.fresh) {
      const cached = getMeCachedEntry<{
        scopeFingerprint: string;
        evaluatedAt: Date;
        scopes: ProjectRoleScope[];
        pending: WorkItem[];
        noticeItems: WorkItem[];
        snapshot: ReturnType<typeof workItemNoticeSnapshot>;
      }>(this.prisma, "notices", userId);
      if (cached && cached.scopeFingerprint === scopeFingerprint) {
        return cached;
      }
    }

    const evaluatedAt = new Date();
    const projectIds = scopes.map(scope => scope.projectId);
    const projectNameById = await this.projectNames(projectIds);
    const lifecycleResult = await this.contractV2LifecycleWorkItems(userId, projectIds, projectNameById);
    const pending = await this.collectCurrentPending(
      userId,
      scopes,
      projectNameById,
      evaluatedAt,
      lifecycleResult.pending
    );
    const [independent] = await Promise.all([
      this.attachIndependentApprovalReminders(userId, pending, evaluatedAt),
      this.attachActiveApprovalReminders(userId, pending, evaluatedAt)
    ]);
    const noticeItems = [...pending, ...independent];
    const currentUserName = await this.loadCurrentUserName(userId);
    finalizeWorkItemMetadata(noticeItems, currentUserName);
    const snapshot = workItemNoticeSnapshot(noticeItems);
    const result = { scopeFingerprint, evaluatedAt, scopes, pending, noticeItems, snapshot };
    setMeCachedEntry(
      this.prisma,
      "notices",
      userId,
      result,
      ME_READ_CACHE_TTL_MS,
      Date.now(),
      loadEpoch
    );
    return result;
  }

  async getWorkItemNoticeKeys(userId: string, version: string, after?: string) {
    const { snapshot } = await this.readAuthorizedNotices(userId);
    if (snapshot.version !== version) return { version: snapshot.version, keys: [], nextCursor: null };
    const start = after === undefined ? 0 : snapshot.keys.findIndex(key => key > after);
    const keys = start < 0 ? [] : snapshot.keys.slice(start, start + 100);
    return { version, keys, nextCursor: start >= 0 && start + keys.length < snapshot.keys.length ? keys.at(-1) ?? null : null };
  }

  async getWorkItemNoticeDetails(userId: string, version: string, keys: string[]): Promise<{ version: string; items: WorkItem[] }> {
    const { snapshot } = await this.readAuthorizedNotices(userId);
    if (snapshot.version !== version) return { version: snapshot.version, items: [] };
    return { version, items: keys.flatMap(key => {
      const item = snapshot.entries.get(key);
      return item ? [{ ...item, noticeKey: key }] : [];
    }) };
  }

  private async collectCurrentPending(userId: string, scopes: ProjectRoleScope[], projectNameById: Map<string, string>,
    evaluatedAt: Date, contractLifecyclePending: Promise<WorkItem[]> | WorkItem[],
    preloadedActiveInstances?: Promise<ApprovalInstanceForWorkItem[]>): Promise<WorkItem[]> {
    const projectIds = scopes.map(scope => scope.projectId);
    const contractDraftProjectIds = this.projectIdsFor(scopes, ["contract.create", "contract.submit"]);
    const visibility = new ProjectVisibilityService(this.prisma);
    const parts = await runBounded<WorkItem[]>(
      [
        () => spotPurchaseWorkItems(this.prisma as Prisma.TransactionClient, userId, this.projectIdsFor(scopes, ["spot_procurement.create"])),
        () => generalRequestWorkItems(this.prisma as Prisma.TransactionClient, visibility, userId, "procurement"),
        () => contractHandlingWorkItems(this.prisma as Prisma.TransactionClient, userId, scopes, projectNameById),
        () => companyTransferWorkItems(this.prisma as Prisma.TransactionClient, userId, visibility),
        () => fundTransferWorkItems(this.prisma, userId),
        () => fundHistoricalReceiptWorkItems(this.prisma, userId),
        () => outboundLoanDisbursementWorkItems(this.prisma, userId),
        () => this.contractTakeoverWorkItems(
          contractDraftProjectIds,
          ["needs_supplement"],
          projectNameById,
          "补录历史合同",
          "补齐资料后提交复核",
          "primary",
          {},
          { ownerUserIdForSimpleTakeover: userId }
        ),
        () => this.contractTakeoverWorkItems(
          this.projectIdsFor(scopes, ["contract.takeover.payment_evidence.upload"]),
          ["needs_supplement"],
          projectNameById,
          "补充历史付款凭证",
          "上传后请通知合同岗核对并重新提交复核",
          "primary",
          {},
          {
            idPrefix: "takeover-payment-evidence",
            requiresMissingHistoricalPaymentVoucher: true,
            excludeSimpleTakeover: true
          }
        ),
        () => this.contractTakeoverWorkItems(
          this.projectIdsFor(scopes, ["contract.takeover.cashier.submit"]),
          ["pending_cashier"],
          projectNameById,
          "出纳填期初已付",
          "核实并填写期初已付/已收金额",
          "primary",
          {},
          { idPrefix: "takeover-cashier" }
        ),
        () => this.contractTakeoverWorkItems(
          this.projectIdsFor(scopes, ["contract.takeover.finance_facts.confirm"]),
          ["pending_finance_review", "pending_finance"],
          projectNameById,
          "财务主管复核期初",
          "复核合同及出纳填报的期初金额",
          "warning"
        ),
        () => this.contractTakeoverWorkItems(
          this.projectIdsFor(scopes, ["contract.archive.confirm"]),
          ["pending_review"],
          projectNameById,
          "合同主管复核",
          "复核历史合同",
          "warning"
        ),
        () => this.contractTakeoverHandoverWorkItems(userId, scopes, projectNameById),
        () => this.paymentExecutionWorkItems(
          userId,
          projectNameById,
          undefined
        ),
        () => this.expenseFundingWorkItems(scopes, projectNameById, userId),
        () => this.temporaryContractAdvanceExecutionWorkItems(scopes, projectNameById),
        () => this.spotPaymentExecutionWorkItems(
          userId,
          scopes
            .filter((scope) => scope.roleKeys.includes("finance_staff") || scope.roleKeys.includes("comprehensive_director"))
            .map((scope) => scope.projectId),
          projectNameById
        ),
        () => Promise.resolve(contractLifecyclePending),
        () => this.contractV1SealWorkItems(scopes, projectNameById),
        () => this.contractSealFinalUploadWorkItems(
          userId,
          projectNameById,
          undefined
        ),
        () => this.contractFinalUploadSubstituteWorkItems(
          userId,
          projectIds,
          projectNameById
        ),
        () => this.contractArchiveWorkItems(
          this.projectIdsFor(scopes, ["contract.archive.upload"]),
          ["seal_approved_pending_archive"],
          projectNameById,
          "上传盖章合同",
          "上传后等待合同部主管确认归档",
          "primary",
          undefined,
          undefined
        ),
        () => this.contractArchiveWorkItems(
          this.projectIdsFor(scopes, ["contract.archive.confirm"]),
          ["pending_archive_confirm"],
          projectNameById,
          "确认合同归档",
          "确认后合同版本生效",
          "warning",
          userId,
          undefined
        ),
        () => this.settlementArchiveWorkItems(
          this.projectIdsFor(scopes, ["settlement.archive.upload"]),
          ["approved_pending_archive"],
          projectNameById,
          "上传结算签认件",
          "上传后等待合同部主管确认归档",
          "primary",
          "legacy",
          true
        ),
        () => this.settlementArchiveWorkItems(
          this.projectIdsFor(scopes, ["settlement.archive.confirm"]),
          ["archive_pending", "pending_archive_confirm"],
          projectNameById,
          "确认结算归档",
          "确认后结算生效，可申请付款",
          "warning",
          "legacy",
          true
        ),
        () => this.settlementArchiveWorkItems(
          this.projectIdsFor(scopes, ["settlement.archive.confirm"]),
          ["pending_archive_confirm"],
          projectNameById,
          "确认最终结算文件",
          "确认后结算生效，可申请付款",
          "warning",
          "governed",
          true
        ),
        () => this.failedSettlementGenerationWorkItems(
          this.projectIdsFor(scopes, ["settlement.archive.confirm"]),
          projectNameById,
          true
        ),
        () => rejectedApprovalCorrectionWorkItems(this.prisma, userId, projectNameById, evaluatedAt),
        () => this.approvalWorkItems(scopes, userId, "pending", evaluatedAt, undefined, preloadedActiveInstances),
        () => independentPendingWorkItems({
          prisma: this.prisma,
          userId,
          scopes,
          globalRoleKeys: this.globalRoleKeysFromScopes(scopes),
          projectNameById,
          evaluatedAt,
          mode: "pending"
        })
      ],
      6
    );
    return parts.flat();
  }

  async getFundsPendingWorkItems(userId: string): Promise<WorkItem[]> {
    const evaluatedAt = new Date();
    const scopes = await this.loadProjectRoleScopes(userId);
    const projectIds = scopes.map((scope) => scope.projectId);
    const projectNameById = await this.projectNames(projectIds);
    const visibility = new ProjectVisibilityService(this.prisma);
    const pending = (await Promise.all([
      contractHandlingWorkItems(this.prisma as Prisma.TransactionClient, userId, scopes, projectNameById),
      companyTransferWorkItems(this.prisma as Prisma.TransactionClient, userId, visibility),
      fundTransferWorkItems(this.prisma, userId),
      fundHistoricalReceiptWorkItems(this.prisma, userId),
      outboundLoanDisbursementWorkItems(this.prisma, userId),
      this.paymentExecutionWorkItems(
        userId,
        projectNameById,
        undefined
      ),
      this.spotPaymentExecutionWorkItems(
        userId,
        this.projectIdsFor(scopes, ["spot_procurement.payment.execute"]),
        projectNameById,
        undefined
      ),
      this.approvalWorkItems(scopes, userId, "pending", evaluatedAt)
    ])).flat();
    await addContractRelationshipSummaries(this.prisma,pending);
    return pending.filter((item) =>
      ["registered_fund_transfer","company_transfer","contract_bank_verification","upward_receipt_match","contract_proxy_execution"].includes(item.businessType??"") ||
      (FUND_HISTORICAL_RECEIPT_WORK_ITEM_TYPES as readonly string[]).includes(item.businessType ?? "") ||
      item.businessType === "registered_principal_return" ||
      item.businessType === "outbound_loan" ||
      item.businessType === "outbound_loan_write_off" ||
      item.businessType === "payment_request" ||
      item.businessType === "project_fund_plan" ||
      item.businessType === "spot_procurement_payment" ||
      item.businessType === "spot_payment"
    );
  }

  async getFundsPendingBusinessIdsInTransaction(
    tx: Prisma.TransactionClient,
    userId: string,
    visibleProjectIds: string[],
    evaluatedAt: Date,
    budget: FundsPendingReadBudget
  ): Promise<FundsPendingBusinessIds> {
    const read = async <T>(reader: (take: number) => Promise<T[]>): Promise<T[]> => {
      const rows = await reader(budget.remaining() + 1);
      budget.consume(rows.length);
      return rows;
    };
    const globalPositions = await read((take) => tx.userPosition.findMany({
        where: { userId, projectId: null },
        select: { positionId: true, projectId: true },
        take
      }));
    const projectPositions = visibleProjectIds.length
      ? await read((take) => tx.userPosition.findMany({
          where: { userId, projectId: { in: visibleProjectIds } },
          select: { positionId: true, projectId: true },
          take
        }))
      : [];
    const projectMembers = visibleProjectIds.length
      ? await read((take) => tx.projectMember.findMany({
          where: { userId, projectId: { in: visibleProjectIds } },
          select: { projectId: true, positionKey: true },
          take
        }))
      : [];
    const positionIds = Array.from(new Set(
      [...globalPositions, ...projectPositions].map((position) => position.positionId)
    ));
    const positions = positionIds.length
      ? await read((take) => tx.position.findMany({
          where: { id: { in: positionIds } },
          select: { id: true, key: true },
          take
        }))
      : [];
    const positionKeyById = new Map(
      positions.map((position) => [position.id, position.key as RoleKey])
    );
    const globalRoleKeys = globalPositions
      .map((position) => positionKeyById.get(position.positionId))
      .filter((role): role is RoleKey => Boolean(role));
    const hasGlobalFinanceStaff = globalRoleKeys.includes("finance_staff");
    const hasGlobalComprehensiveDirector = globalRoleKeys.includes("comprehensive_director");
    const publicCashAccount = hasGlobalComprehensiveDirector &&
      typeof tx.registeredFundAccount?.findUnique === "function"
      ? await tx.registeredFundAccount.findUnique({
          where: { scopeKey: "public_cash" },
          select: { publicCashCustody: { select: { currentCustodianId: true } } }
        })
      : null;
    const isPublicCashCustodian = Boolean(
      hasGlobalComprehensiveDirector &&
      publicCashAccount?.publicCashCustody?.currentCustodianId === userId
    );
    const needsPublicCashCustodianSetup = Boolean(
      hasGlobalComprehensiveDirector &&
      publicCashAccount &&
      !publicCashAccount.publicCashCustody?.currentCustodianId
    );
    const localPositionKeysByProject = new Map<string, RoleKey[]>();
    for (const position of projectPositions) {
      if (!position.projectId) continue;
      const role = positionKeyById.get(position.positionId);
      if (!role) continue;
      localPositionKeysByProject.set(position.projectId, [
        ...(localPositionKeysByProject.get(position.projectId) ?? []),
        role
      ]);
    }
    for (const member of projectMembers) {
      localPositionKeysByProject.set(member.projectId, [
        ...(localPositionKeysByProject.get(member.projectId) ?? []),
        member.positionKey as RoleKey
      ]);
    }
    const roleKeysByProject = new Map(visibleProjectIds.map((projectId) => [
      projectId,
      resolveEffectiveRoleKeys(
        globalRoleKeys,
        localPositionKeysByProject.get(projectId) ?? []
      )
    ]));
    const financeStaffProjectIds = visibleProjectIds.filter((projectId) =>
      (roleKeysByProject.get(projectId) ?? []).includes("finance_staff")
    );
    const executablePaymentProjectIds = financeStaffProjectIds;
    const contractExecutionRows = executablePaymentProjectIds.length
      ? await read((take) => tx.paymentRequest.findMany({
          where: {
            projectId: { in: executablePaymentProjectIds },
            status: { in: ["approved_pending_payment", "partially_paid"] },
            remainingWithdrawnCents: null
          },
          select: { id: true },
          orderBy: { id: "asc" },
          take
        }))
      : [];
    const spotExecutionFilters: Prisma.SpotProcurementPaymentWhereInput[] = [];
    if (financeStaffProjectIds.length) {
      spotExecutionFilters.push({
        projectId: { in: financeStaffProjectIds },
        OR: [{ payerAccountKind: null }, { payerAccountKind: { not: "public_cash" } }]
      });
    }
    if (isPublicCashCustodian && visibleProjectIds.length) {
      spotExecutionFilters.push({
        projectId: { in: visibleProjectIds },
        payerAccountKind: "public_cash"
      });
    }
    const spotExecutionRows = spotExecutionFilters.length
      ? await read((take) => tx.spotProcurementPayment.findMany({
          where: {
            status: { in: ["approved_pending_payment", "partially_paid"] },
            OR: spotExecutionFilters
          },
          select: { id: true },
          orderBy: { id: "asc" },
          take
        }))
      : [];
    const expenseExecutionFilters: Prisma.ExpenseClaimWhereInput[] = [];
    if (financeStaffProjectIds.length) {
      expenseExecutionFilters.push(
        {
          projectId: { in: financeStaffProjectIds },
          claimType: { in: ["reimbursement", "incidental_expense"] },
          status: { in: ["approved_pending_payment", "partially_paid"] },
          OR: [{ paymentSubject: null }, { paymentSubject: { not: "public_cash" } }]
        },
        {
          projectId: { in: financeStaffProjectIds },
          claimType: "loan",
          status: { in: ["approved_pending_disbursement", "partially_disbursed"] },
          OR: [{ loanFundingChannel: "company" }, { loanFundingChannel: null }]
        }
      );
    }
    if (hasGlobalFinanceStaff) {
      expenseExecutionFilters.push(
        {
          projectId: null,
          claimType: { in: ["reimbursement", "incidental_expense"] },
          status: { in: ["approved_pending_payment", "partially_paid"] },
          OR: [{ paymentSubject: null }, { paymentSubject: { not: "public_cash" } }]
        },
        {
          projectId: null,
          claimType: "loan",
          status: { in: ["approved_pending_disbursement", "partially_disbursed"] },
          OR: [{ loanFundingChannel: "company" }, { loanFundingChannel: null }]
        }
      );
    }
    if (isPublicCashCustodian) {
      const projectScopeWhere: Prisma.ExpenseClaimWhereInput = visibleProjectIds.length
        ? { OR: [{ projectId: { in: visibleProjectIds } }, { projectId: null }] }
        : { projectId: null };
      expenseExecutionFilters.push(
        {
          ...projectScopeWhere,
          claimType: { in: ["reimbursement", "incidental_expense"] },
          status: { in: ["approved_pending_payment", "partially_paid"] },
          paymentSubject: "public_cash"
        },
        {
          ...projectScopeWhere,
          claimType: "loan",
          status: { in: ["approved_pending_disbursement", "partially_disbursed"] },
          loanFundingChannel: "public_cash"
        }
      );
    }
    const expenseExecutionRows = expenseExecutionFilters.length &&
      typeof tx.expenseClaim?.findMany === "function"
      ? await read((take) => tx.expenseClaim.findMany({
          where: { voidedAt: null, OR: expenseExecutionFilters },
          select: {
            id: true,
            claimType: true,
            status: true,
            loanFundingChannel: true,
            paymentSubject: true,
            requestedAmountCents: true,
            companyPayableAmountCents: true,
            fundedAmountCents: true
          },
          orderBy: { id: "asc" },
          take
        }))
      : [];
    const pendingExpenseClaimIds = expenseExecutionRows
      .filter((row) => Boolean(expenseClaimFundingDuty(row, true)))
      .map((row) => row.id);
    const approvalPayments = visibleProjectIds.length
      ? await read((take) => tx.paymentRequest.findMany({
          where: {
            projectId: { in: visibleProjectIds },
            status: "approval_pending"
          },
          select: { id: true, projectId: true },
          orderBy: { id: "asc" },
          take
        }))
      : [];
    const approvalSpotPayments = visibleProjectIds.length
      ? await read((take) => tx.spotProcurementPayment.findMany({
          where: {
            projectId: { in: visibleProjectIds },
            status: "approval_pending"
          },
          select: { id: true, projectId: true },
          orderBy: { id: "asc" },
          take
        }))
      : [];
    const approvalInstances = approvalPayments.length || approvalSpotPayments.length
      ? await read((take) => tx.approvalInstance.findMany({
          where: {
            AND: [
              this.activeApprovalWhere(),
              {
                OR: [
                  ...(approvalPayments.length ? [{
                    businessType: "payment_request",
                    businessId: { in: approvalPayments.map((payment) => payment.id) }
                  }] : []),
                  ...(approvalSpotPayments.length ? [{
                    businessType: "spot_procurement_payment",
                    businessId: { in: approvalSpotPayments.map((payment) => payment.id) }
                  }] : [])
                ]
              }
            ]
          },
          select: {
            id: true,
            businessType: true,
            businessId: true,
            status: true,
            currentNodeIndex: true,
            frozenNodes: true,
            applicantUserId: true,
            createdAt: true,
            updatedAt: true
          },
          orderBy: { id: "asc" },
          take
        })) as ApprovalInstanceForWorkItem[]
      : [];
    const paymentProjectById = new Map(
      approvalPayments.map((payment) => [payment.id, payment.projectId])
    );
    const spotProjectById = new Map(
      approvalSpotPayments.map((payment) => [payment.id, payment.projectId])
    );
    const delegationRows = approvalInstances.some((instance) =>
      this.supportsIndirectApproval(instance.businessType)
    )
      ? await read((take) => tx.approvalDelegation.findMany({
          where: {
            toUserId: userId,
            actionKey: null,
            resourceType: null,
            resourceId: null,
            enabled: true,
            startsAt: { lte: evaluatedAt },
            endsAt: { gt: evaluatedAt }
          },
          select: { fromUserId: true },
          orderBy: { id: "asc" },
          take
        }))
      : [];
    const rawDelegatorIds = Array.from(new Set(
      delegationRows.map((delegation) => delegation.fromUserId)
    ));
    const activeDelegatorIds = rawDelegatorIds.length
      ? await this.activeFundsDelegatorIds(tx, userId, rawDelegatorIds, read)
      : [];
    const activeDelegatorIdSet = new Set(activeDelegatorIds);
    const delegatorRoleIndex = activeDelegatorIds.length
      ? await this.fundsDelegatorRoles(
          tx,
          activeDelegatorIds,
          visibleProjectIds,
          read
        )
      : emptyFundsDelegatorRoleIndex();
    const contractPaymentIds = new Set(contractExecutionRows.map((row) => row.id));
    const spotPaymentIds = new Set(spotExecutionRows.map((row) => row.id));
    for (const instance of approvalInstances) {
      const projectId = instance.businessType === "payment_request"
        ? paymentProjectById.get(instance.businessId)
        : spotProjectById.get(instance.businessId);
      if (!projectId) continue;
      const roleKeys = roleKeysByProject.get(projectId) ?? [];
      const actorRoleScopes: ApprovalActorRoleScopes = {
        globalRoleKeys,
        projectRoleKeys: localPositionKeysByProject.get(projectId) ?? []
      };
      const supportsIndirect = this.supportsIndirectApproval(instance.businessType);
      const activeNodes: Array<{ index: number; node: ApprovalNode }> = isParallelApprovalRound(instance.frozenNodes)
        ? activeApprovalNodeIndexes(instance.frozenNodes, instance.currentNodeIndex)
            .map((index) => ({ index, node: (instance.frozenNodes as ApprovalNode[])[index] }))
            .filter((entry): entry is { index: number; node: ApprovalNode } => Boolean(entry.node))
        : (() => {
            const single = this.currentApprovalNode(
              instance.frozenNodes,
              instance.currentNodeIndex,
              roleKeys,
              userId,
              supportsIndirect,
              actorRoleScopes
            );
            return single ? [{ index: instance.currentNodeIndex, node: single }] : [];
          })();
      if (!activeNodes.length) continue;

      let hasTodo = false;
      for (const { index: nodeIndex, node } of activeNodes) {
        const hasRoleTodo = ["general_procurement", "expense_claim"].includes(instance.businessType)
          ? await this.canActOnProcurementNode(node, userId, projectId)
          : supportsIndirect
            ? this.canActOnApprovalNode(node, roleKeys, userId, actorRoleScopes)
            : this.hasDirectRoleTodo(node, roleKeys);
        const hasDirectTodo = hasRoleTodo &&
          this.canShowApplicantApprovalTodo(instance, node, roleKeys, userId, actorRoleScopes, undefined, nodeIndex);
        if (hasDirectTodo) {
          hasTodo = true;
          break;
        }
        if (supportsIndirect && instance.applicantUserId !== userId) {
          const relevantDelegatorIds = fundsDelegatorCandidates(
            node,
            projectId,
            activeDelegatorIdSet,
            delegatorRoleIndex
          );
          const activeDelegators = relevantDelegatorIds.map((delegatorId) => {
            const delegatorGlobal = delegatorRoleIndex.globalKeysByUserId.get(delegatorId) ?? [];
            const delegatorLocal = delegatorRoleIndex.localKeysByUserProject.get(
              `${delegatorId}\u0000${projectId}`
            ) ?? [];
            return {
              userId: delegatorId,
              roleKeys: resolveEffectiveRoleKeys(delegatorGlobal, delegatorLocal),
              roleScopes: {
                globalRoleKeys: delegatorGlobal,
                projectRoleKeys: delegatorLocal
              }
            };
          });
          const hasDelegatedTodo = Boolean(
            resolveApprovalReviewIdentity({
              node,
              actorUserId: userId,
              actorRoleKeys: [],
              activeDelegators
            })
          );
          if (hasDelegatedTodo) {
            hasTodo = true;
            break;
          }
        }
      }
      if (!hasTodo) continue;
      if (instance.businessType === "payment_request") {
        contractPaymentIds.add(instance.businessId);
      } else {
        spotPaymentIds.add(instance.businessId);
      }
    }
    return {
      contractPaymentIds: [...contractPaymentIds],
      spotPaymentIds: [...spotPaymentIds],
      expenseClaimIds: pendingExpenseClaimIds,
      executionCapabilities: {
        isPublicCashCustodian,
        needsPublicCashCustodianSetup,
        hasGlobalFinanceStaff,
        financeStaffProjectIds,
        executableContractPaymentProjectIds: executablePaymentProjectIds
      }
    };
  }

  async getContractPendingWorkItems(userId: string): Promise<WorkItem[]> {
    const evaluatedAt = new Date();
    const scopes = await this.loadProjectRoleScopes(userId);
    const projectIds = scopes.map((scope) => scope.projectId);
    const projectNameById = await this.projectNames(projectIds);
    const pending = [
      ...(await this.contractV2LifecycleWorkItems(userId, projectIds, projectNameById)).pending,
      ...(await this.contractV1SealWorkItems(scopes, projectNameById)),
      ...(await this.contractSealFinalUploadWorkItems(userId, projectNameById, undefined)),
      ...(await this.contractFinalUploadSubstituteWorkItems(userId, projectIds, projectNameById)),
      ...(await this.contractArchiveWorkItems(
        this.projectIdsFor(scopes, ["contract.archive.upload"]), ["seal_approved_pending_archive"], projectNameById,
        "上传盖章合同", "上传后等待合同部主管确认归档", "primary", undefined, undefined
      )),
      ...(await this.contractArchiveWorkItems(
        this.projectIdsFor(scopes, ["contract.archive.confirm"]), ["pending_archive_confirm"], projectNameById,
        "确认合同归档", "确认后合同版本生效", "warning", userId, undefined
      )),
      ...(await this.approvalWorkItems(scopes, userId, "pending", evaluatedAt, "contract"))
    ];
    await addContractRelationshipSummaries(this.prisma,pending);
    return pending.filter((item) =>
      ["company_transfer","contract_bank_verification","upward_receipt_match","contract_proxy_execution"].includes(item.businessType??"") ||
      item.businessType === "contract_version" || item.businessType === "contract_work_completion" || item.businessType === "external_contract_application");
  }

  async getSettlementPendingWorkItems(userId: string): Promise<WorkItem[]> {
    const evaluatedAt = new Date();
    const scopes = await this.loadProjectRoleScopes(userId);
    const projectIds = scopes.map((scope) => scope.projectId);
    const projectNameById = await this.projectNames(projectIds);
    const pending = [
      ...(await this.settlementArchiveWorkItems(
        this.projectIdsFor(scopes, ["settlement.archive.upload"]), ["approved_pending_archive"],
        projectNameById, "上传结算签认件", "上传后等待合同部主管确认归档", "primary", "legacy", true
      )),
      ...(await this.settlementArchiveWorkItems(
        this.projectIdsFor(scopes, ["settlement.archive.confirm"]), ["archive_pending", "pending_archive_confirm"],
        projectNameById, "确认结算归档", "确认后结算生效，可申请付款", "warning", "legacy", true
      )),
      ...(await this.settlementArchiveWorkItems(
        this.projectIdsFor(scopes, ["settlement.archive.confirm"]), ["pending_archive_confirm"],
        projectNameById, "确认最终结算文件", "确认后结算生效，可申请付款", "warning", "governed", true
      )),
      ...(await this.failedSettlementGenerationWorkItems(
        this.projectIdsFor(scopes, ["settlement.archive.confirm"]), projectNameById, true
      )),
      ...(await this.approvalWorkItems(scopes, userId, "pending", evaluatedAt))
    ];
    await addContractRelationshipSummaries(this.prisma,pending);
    return pending.filter((item) =>
      ["company_transfer","contract_bank_verification","upward_receipt_match","contract_proxy_execution"].includes(item.businessType??"") || item.businessType === "settlement");
  }

  private async myDraftWorkItems(
    userId: string,
    contractProjectIds: string[],
    visibleProjectIds: string[],
    projectNameById: ReadonlyMap<string, string>
  ): Promise<{ items: WorkItem[]; total: number }> {
    if (!supportsDraftAggregation(this.prisma)) {
      const items = await this.contractTakeoverWorkItems(
        contractProjectIds,
        ["draft"],
        projectNameById,
        "草稿填写",
        "继续补录后提交复核",
        "default"
      );
      return { items: items.slice(0, 30), total: items.length };
    }

    const [contracts, settlementDrafts, takeovers, procurements, payments] = await Promise.all([
      contractProjectIds.length
        ? this.prisma.contract.findMany({
            where: {
              projectId: { in: contractProjectIds },
              ownerUserId: userId,
              source: { not: "historical_takeover" },
              voidedAt: null
            },
            select: { id: true, projectId: true, code: true, temporaryCode: true, name: true, counterparty: true, companyEntityName: true }
          })
        : Promise.resolve([]),
      visibleProjectIds.length
        ? this.prisma.settlementDraft.findMany({
            where: { projectId: { in: visibleProjectIds }, ownerUserId: userId, status: "draft" },
            orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
            select: { id: true, projectId: true, periodLabel: true, code: true, createdAt: true, updatedAt: true }
          })
        : Promise.resolve([]),
      contractProjectIds.length
        ? this.prisma.contractTakeover.findMany({
            where: {
              projectId: { in: contractProjectIds },
              takeoverStatus: "draft",
              OR: [{ responsibleUserId: userId }, { createdByUserId: userId }]
            },
            orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
            select: {
              id: true,
              projectId: true,
              contractId: true,
              contractVersionId: true,
              createdAt: true,
              updatedAt: true
            }
          })
        : Promise.resolve([]),
      visibleProjectIds.length
        ? this.prisma.spotProcurement.findMany({
            where: {
              projectId: { in: visibleProjectIds },
              status: "draft",
              OR: [{ applicantUserId: userId }, { handlerUserId: userId }]
            },
            orderBy: [{ updatedAt: "desc" }, { id: "desc" }]
          })
        : Promise.resolve([]),
      visibleProjectIds.length
        ? this.prisma.spotProcurementPayment.findMany({
            where: {
              projectId: { in: visibleProjectIds },
              status: "draft",
              OR: [{ createdByUserId: userId }, { handlerUserId: userId }]
            },
            orderBy: [{ updatedAt: "desc" }, { id: "desc" }]
          })
        : Promise.resolve([])
    ]);

    // 上述 findMany 均无 take 截断，数组长度即为精确总数，无需再发 5 次等价 COUNT(*)。
    const settlementTotal = settlementDrafts.length;
    const takeoverTotal = takeovers.length;
    const procurementTotal = procurements.length;
    const paymentTotal = payments.length;

    const contractIds = contracts.map((contract) => contract.id);
    const contractById = new Map(contracts.map((contract) => [contract.id, contract]));

    const takeoverContractIds = [...new Set(takeovers.map((row) => row.contractId))];
    const takeoverVersionIds = [...new Set(takeovers.map((row) => row.contractVersionId))];
    const [
      contractVersions,
      takeoverContracts,
      takeoverVersions,
      templateDrafts,
      userFormDrafts,
      expenseClaimDrafts,
      generalProcurementDrafts
    ] = await Promise.all([
      contractIds.length
        ? this.prisma.contractVersion.findMany({
            where: { contractId: { in: contractIds }, status: "draft" },
            orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
            select: { id: true, contractId: true, amountCents: true, amountYuan: true, numericProtocolVersion: true, changeType: true, signingSubjectType: true, companyEntityNameSnapshot: true, affiliateNameSnapshot: true, draftData: true, createdAt: true, updatedAt: true }
          })
        : Promise.resolve([]),
      takeoverContractIds.length
        ? this.prisma.contract.findMany({
            where: { id: { in: takeoverContractIds } },
            select: { id: true, code: true, temporaryCode: true, name: true, counterparty: true, companyEntityName: true }
          })
        : Promise.resolve([]),
      takeoverVersionIds.length
        ? this.prisma.contractVersion.findMany({
            where: { id: { in: takeoverVersionIds } },
            select: { id: true, amountCents: true, signingSubjectType: true, companyEntityNameSnapshot: true, affiliateNameSnapshot: true }
          })
        : Promise.resolve([]),
      this.myTemplateDraftWorkItems(userId),
      this.myUserFormDraftWorkItems(userId, projectNameById),
      this.myExpenseClaimDraftWorkItems(userId, projectNameById),
      this.myGeneralProcurementDraftWorkItems(userId, projectNameById)
    ]);
    const contractTotal = contractVersions.length;
    const takeoverContractById = new Map(takeoverContracts.map((row) => [row.id, row]));
    const takeoverVersionById = new Map(takeoverVersions.map((row) => [row.id, row]));

    const directPresentations = await this.directDraftPresentations(contractVersions);

    const businessDrafts: Array<WorkItem & { updatedAt: Date }> = [
      ...contractVersions.flatMap((version) => {
        const contract = contractById.get(version.contractId);
        if (!contract) return [];
        const direct = directPresentations.get(version.id);
        return [{
          id: `contract-draft:${version.id}`,
          type: "draft" as const,
          title: contract.name,
          summary: contract.name,
          payerName: resolveContractPayerName(contract, version),
          payeeName: contract.counterparty ?? null,
          submittedAt: toIsoDate(version.createdAt ?? version.updatedAt),
          projectName: projectNameById.get(contract.projectId) ?? contract.projectId,
          projectId: contract.projectId,
          businessCode: direct?.businessCode ?? contract.code ?? contract.temporaryCode ?? contract.id,
          businessType: "contract",
          businessId: contract.id,
          amountText: direct?.amountText ?? this.amountText(version.amountCents),
          currentNode: direct?.invalid ? "资料待核对" : "合同草稿",
          [workItemNoticeAt]: version.updatedAt,
          stayedText: this.stayedText(version.updatedAt),
          nextAction: direct?.invalid ? "请核对合同资料" : "继续填写合同",
          targetPath: direct?.invalid
            ? `/合同管理/${encodeURIComponent(contract.id)}?versionId=${encodeURIComponent(version.id)}`
            : direct ? `/合同工作台/${encodeURIComponent(contract.id)}?versionId=${encodeURIComponent(version.id)}` : `/contracts/${encodeURIComponent(contract.id)}/workbench`,
          tone: direct?.invalid ? "warning" as const : "default" as const,
          updatedAt: version.updatedAt
        }];
      }),
      ...settlementDrafts.map((draft) => ({
        id: `settlement-draft:${draft.id}`,
        type: "draft" as const,
        title: `${draft.periodLabel} 结算草稿`,
        summary: `${draft.periodLabel} 结算草稿`,
        submittedAt: toIsoDate(draft.createdAt ?? draft.updatedAt),
        projectName: projectNameById.get(draft.projectId) ?? draft.projectId,
        projectId: draft.projectId,
        businessCode: draft.code,
        businessType: "settlement",
        businessId: draft.id,
        amountText: "—",
        currentNode: "结算草稿",
        stayedText: this.stayedText(draft.updatedAt),
        nextAction: "继续填写结算",
        targetPath: `/结算工作台?project=${encodeURIComponent(draft.projectId)}&draftId=${encodeURIComponent(draft.id)}`,
        tone: "default" as const,
        updatedAt: draft.updatedAt
      })),
      ...takeovers.map((takeover) => {
        const contract = takeoverContractById.get(takeover.contractId);
        const takeoverVersion = takeoverVersionById.get(takeover.contractVersionId);
        return {
          id: `takeover:${takeover.id}`,
          type: "contract_takeover" as const,
          title: contract?.name ?? "历史合同接管",
          summary: contract?.name ?? "历史合同接管",
          payerName: resolveContractPayerName(contract, takeoverVersion),
          payeeName: contract?.counterparty ?? null,
          submittedAt: toIsoDate(takeover.createdAt ?? takeover.updatedAt),
          projectName: projectNameById.get(takeover.projectId) ?? takeover.projectId,
          projectId: takeover.projectId,
          businessCode: contract?.code ?? contract?.temporaryCode ?? takeover.contractId,
          businessType: "contract_takeover",
          businessId: takeover.id,
          amountText: this.amountText(takeoverVersionById.get(takeover.contractVersionId)?.amountCents ?? 0n),
          currentNode: "历史接管草稿",
          [workItemNoticeAt]: takeover.updatedAt,
          stayedText: this.stayedText(takeover.updatedAt),
          nextAction: "继续补录后提交复核",
          targetPath: `/历史合同接管?takeoverId=${encodeURIComponent(takeover.id)}`,
          tone: "default" as const,
          updatedAt: takeover.updatedAt
        };
      }),
      ...procurements.map((draft) => ({
        id: `spot-procurement-draft:${draft.id}`,
        type: "draft" as const,
        title: "零星采购草稿",
        summary: draft.supplierNameSnapshot?.trim() ? `零星采购草稿（${draft.supplierNameSnapshot.trim()}）` : "零星采购草稿",
        payeeName: draft.supplierNameSnapshot?.trim() || null,
        submittedAt: toIsoDate(draft.createdAt ?? draft.updatedAt),
        projectName: projectNameById.get(draft.projectId) ?? draft.projectId,
        projectId: draft.projectId,
        businessCode: draft.code,
        businessType: "spot_procurement",
        businessId: draft.id,
        amountText: "—",
        currentNode: "采购草稿",
        stayedText: this.stayedText(draft.updatedAt),
        nextAction: "继续填写采购",
        targetPath: `/零星采购/${encodeURIComponent(draft.id)}`,
        tone: "default" as const,
        updatedAt: draft.updatedAt
      })),
      ...payments.map((draft) => ({
        id: `spot-payment-draft:${draft.id}`,
        type: "draft" as const,
        title: "零星材料付款草稿",
        summary: draft.paymentNote?.trim() || draft.payeeNameSnapshot?.trim() || draft.merchantNameSnapshot?.trim() || "零星材料付款草稿",
        payerName: resolveSpotPaymentPayerName(draft),
        payeeName: draft.payeeNameSnapshot?.trim() || draft.merchantNameSnapshot?.trim() || null,
        submittedAt: toIsoDate(draft.createdAt ?? draft.updatedAt),
        projectName: projectNameById.get(draft.projectId) ?? draft.projectId,
        projectId: draft.projectId,
        businessCode: draft.code,
        businessType: "spot_payment",
        businessId: draft.id,
        amountText: this.amountText(draft.approvalAmountCents),
        currentNode: "付款草稿",
        stayedText: this.stayedText(draft.updatedAt),
        nextAction: "继续填写付款",
        targetPath: `/零星材料付款/${encodeURIComponent(draft.id)}`,
        tone: "default" as const,
        updatedAt: draft.updatedAt
      })),
      ...expenseClaimDrafts.items,
      ...generalProcurementDrafts.items,
      ...templateDrafts.items,
      ...userFormDrafts.items
    ];

    const selfName = businessDrafts.length
      ? ((await this.applicantNamesById([userId])).get(userId) ?? null)
      : null;

    for (const draft of businessDrafts) {
      const ageDays = Math.max(0, Math.floor((Date.now() - draft.updatedAt.getTime()) / 86_400_000));
      draft.ageDays = ageDays;
      draft.agingStatus = ageDays > 90
        ? "stale"
        : ageDays > 30
          ? "long_running"
          : "current";
      if (draft.agingStatus !== "current") {
        draft.tone = "warning";
      }
      draft.submittedAt = draft.submittedAt ?? toIsoDate(draft.updatedAt);
      draft.handlerName = draft.handlerName ?? selfName;
      draft.applicantName = draft.applicantName ?? selfName ?? undefined;
    }

    const total = contractTotal + settlementTotal + takeoverTotal +
      procurementTotal + paymentTotal + expenseClaimDrafts.total +
      generalProcurementDrafts.total + templateDrafts.total + userFormDrafts.total;
    const sorted = businessDrafts
      .sort((left, right) => right.updatedAt.getTime() - left.updatedAt.getTime());
    const recent = sorted.filter((entry) => entry.agingStatus !== "stale").slice(0, 30);
    const stale = sorted.filter((entry) => entry.agingStatus === "stale").slice(0, 30);
    return {
      items: [...recent, ...stale]
        .map((entry) => {
          const item: WorkItem & { updatedAt?: Date } = { ...entry };
          delete item.updatedAt;
          return item;
        }),
      total
    };
  }

  private async myUserFormDraftWorkItems(
    userId: string,
    projectNameById: ReadonlyMap<string, string>
  ): Promise<{
    items: Array<WorkItem & { updatedAt: Date }>;
    total: number;
  }> {
    const client = (
      this.prisma as unknown as {
        userFormDraft?: PrismaService["userFormDraft"];
      }
    ).userFormDraft;
    if (typeof client?.findMany !== "function") {
      return { items: [], total: 0 };
    }
    const rows = await client.findMany({
      where: { ownerUserId: userId },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      select: {
        id: true,
        formKey: true,
        title: true,
        amountText: true,
        projectId: true,
        updatedAt: true
      }
    });
    const items = rows.flatMap((draft): Array<WorkItem & { updatedAt: Date }> => {
      const meta = getUserFormDraftFormMeta(draft.formKey);
      if (!meta) return [];
      return [
        {
          id: `user-form-draft:${draft.id}`,
          type: "draft" as const,
          title: draft.title.trim() || meta.label,
          projectName: draft.projectId
            ? (projectNameById.get(draft.projectId) ?? draft.projectId)
            : "未指定项目",
          ...(draft.projectId ? { projectId: draft.projectId } : {}),
          businessCode: meta.label,
          businessType: "user_form_draft",
          businessId: draft.id,
          amountText: draft.amountText ?? "—",
          currentNode: meta.label,
          stayedText: this.stayedText(draft.updatedAt),
          nextAction: "继续填写草稿",
          targetPath: meta.buildTargetPath(draft.id),
          tone: "default" as const,
          updatedAt: draft.updatedAt
        }
      ];
    });
    return { items, total: items.length };
  }

  private async myExpenseClaimDraftWorkItems(
    userId: string,
    projectNameById: ReadonlyMap<string, string>
  ): Promise<{
    items: Array<WorkItem & { updatedAt: Date }>;
    total: number;
  }> {
    const client = (
      this.prisma as unknown as {
        expenseClaim?: PrismaService["expenseClaim"];
      }
    ).expenseClaim;
    if (typeof client?.findMany !== "function") {
      return { items: [], total: 0 };
    }
    const rows = await client.findMany({
      where: {
        status: "draft",
        voidedAt: null,
        OR: [{ applicantUserId: userId }, { handledByUserId: userId }]
      },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      select: {
        id: true,
        code: true,
        claimType: true,
        generalProcurementId: true,
        projectId: true,
        reason: true,
        requestedAmountCents: true,
        paymentSubject: true,
        paymentSubjectNameSnapshot: true,
        loanFundingChannel: true,
        companyEntityNameSnapshot: true,
        applicantNameSnapshot: true,
        handledByNameSnapshot: true,
        payeeNameSnapshot: true,
        createdAt: true,
        updatedAt: true
      }
    });
    const draftRows = rows.filter((row) => {
      const status = (row as { status?: string }).status;
      return status === undefined || status === "draft";
    });
    if (!draftRows.length) {
      return { items: [], total: 0 };
    }
    const missingProjectIds = [
      ...new Set(
        draftRows.flatMap((row) =>
          row.projectId && !projectNameById.has(row.projectId) ? [row.projectId] : []
        )
      )
    ];
    const extraProjectNames =
      missingProjectIds.length && typeof this.prisma.project?.findMany === "function"
        ? await this.projectNames(missingProjectIds)
        : new Map<string, string>();
    const items = draftRows.map((draft): WorkItem & { updatedAt: Date } => {
      const label =
        draft.claimType === "loan"
          ? "暂支备用金"
          : draft.claimType === "reimbursement"
            ? "费用报销"
            : draft.generalProcurementId
              ? "综合采购付款"
              : "零星费用";
      const reason = cleanOptionalText(draft.reason);
      const applicantName = cleanOptionalText(draft.applicantNameSnapshot);
      const handlerName = cleanOptionalText(draft.handledByNameSnapshot) ?? applicantName;
      return {
        id: `expense-claim-draft:${draft.id}`,
        type: "draft" as const,
        title: reason ? `${label}：${reason}` : `${label}草稿`,
        summary: reason ?? `${label}草稿`,
        payerName: resolveExpenseClaimPayerName(draft),
        payeeName:
          cleanOptionalText(draft.payeeNameSnapshot) ??
          (draft.claimType === "reimbursement" || draft.claimType === "loan" ? applicantName : null),
        ...(applicantName ? { applicantName } : {}),
        ...(handlerName ? { handlerName } : {}),
        submittedAt: toIsoDate(draft.createdAt ?? draft.updatedAt),
        projectName: draft.projectId
          ? (projectNameById.get(draft.projectId) ?? extraProjectNames.get(draft.projectId) ?? "所属项目")
          : "公司日常",
        ...(draft.projectId ? { projectId: draft.projectId } : {}),
        businessCode: draft.code,
        businessType: "expense_claim",
        businessId: draft.id,
        amountText:
          draft.requestedAmountCents != null
            ? this.amountText(draft.requestedAmountCents)
            : "—",
        currentNode: `${label}草稿`,
        [workItemNoticeAt]: draft.updatedAt,
        stayedText: this.stayedText(draft.updatedAt),
        nextAction: "继续填写费用",
        targetPath: `/费用与报销/${encodeURIComponent(draft.id)}`,
        tone: "default" as const,
        updatedAt: draft.updatedAt
      };
    });
    return { items, total: items.length };
  }

  private async myGeneralProcurementDraftWorkItems(
    userId: string,
    projectNameById: ReadonlyMap<string, string>
  ): Promise<{
    items: Array<WorkItem & { updatedAt: Date }>;
    total: number;
  }> {
    const client = (
      this.prisma as unknown as {
        generalProcurement?: PrismaService["generalProcurement"];
      }
    ).generalProcurement;
    if (typeof client?.findMany !== "function") {
      return { items: [], total: 0 };
    }
    const rows = await client.findMany({
      where: {
        applicantUserId: userId,
        status: "draft",
        closedAt: null
      },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      select: {
        id: true,
        code: true,
        projectId: true,
        companyNameSnapshot: true,
        reason: true,
        requestedAmountCents: true,
        estimatedAmount: true,
        applicantNameSnapshot: true,
        createdAt: true,
        updatedAt: true
      }
    });
    const draftRows = rows.filter((row) => {
      const status = (row as { status?: string }).status;
      return status === undefined || status === "draft";
    });
    if (!draftRows.length) {
      return { items: [], total: 0 };
    }
    const missingProjectIds = [
      ...new Set(
        draftRows.flatMap((row) =>
          row.projectId && !projectNameById.has(row.projectId) ? [row.projectId] : []
        )
      )
    ];
    const extraProjectNames =
      missingProjectIds.length && typeof this.prisma.project?.findMany === "function"
        ? await this.projectNames(missingProjectIds)
        : new Map<string, string>();
    const items = draftRows.map((draft): WorkItem & { updatedAt: Date } => {
      const reason = cleanOptionalText(draft.reason);
      const applicantName = cleanOptionalText(draft.applicantNameSnapshot);
      const estimatedCents =
        (draft.requestedAmountCents == null || draft.requestedAmountCents === 0n) &&
        draft.estimatedAmount != null
          ? BigInt(
              new Prisma.Decimal(draft.estimatedAmount.toString())
                .mul(100)
                .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
                .toFixed(0)
            )
          : draft.requestedAmountCents;
      return {
        id: `general-procurement-draft:${draft.id}`,
        type: "draft" as const,
        title: reason ? `综合采购申请：${reason}` : "综合采购申请草稿",
        summary: reason ?? "综合采购申请草稿",
        payerName: cleanOptionalText(draft.companyNameSnapshot),
        ...(applicantName ? { applicantName, handlerName: applicantName } : {}),
        submittedAt: toIsoDate(draft.createdAt ?? draft.updatedAt),
        projectName: draft.projectId
          ? (projectNameById.get(draft.projectId) ?? extraProjectNames.get(draft.projectId) ?? "所属项目")
          : "公司日常",
        ...(draft.projectId ? { projectId: draft.projectId } : {}),
        businessCode: draft.code,
        businessType: "general_procurement",
        businessId: draft.id,
        amountText:
          estimatedCents != null && estimatedCents > 0n
            ? this.amountText(estimatedCents)
            : "—",
        currentNode: "综合采购草稿",
        [workItemNoticeAt]: draft.updatedAt,
        stayedText: this.stayedText(draft.updatedAt),
        nextAction: "继续填写采购",
        targetPath: `/综合采购申请/${encodeURIComponent(draft.id)}`,
        tone: "default" as const,
        updatedAt: draft.updatedAt
      };
    });
    return { items, total: items.length };
  }

  private async myTemplateDraftWorkItems(userId: string): Promise<{
    items: Array<WorkItem & { updatedAt: Date }>;
    total: number;
  }> {
    const [businessRoots, layoutRoots, clauseRoots, settlementRoots] = await Promise.all([
      this.prisma.contractBusinessTemplate.findMany({
        where: { createdByUserId: userId },
        select: { id: true, code: true, name: true }
      }),
      this.prisma.contractLayoutTemplate.findMany({
        where: { createdByUserId: userId },
        select: { id: true, name: true }
      }),
      this.prisma.standardClause.findMany({
        where: { createdByUserId: userId },
        select: { id: true, code: true, name: true }
      }),
      this.prisma.settlementTemplate.findMany({
        where: { createdByUserId: userId },
        select: { id: true, code: true, name: true }
      })
    ]);
    const businessById = new Map(businessRoots.map((row) => [row.id, row]));
    const layoutById = new Map(layoutRoots.map((row) => [row.id, row]));
    const clauseById = new Map(clauseRoots.map((row) => [row.id, row]));
    const settlementById = new Map(settlementRoots.map((row) => [row.id, row]));
    const [businessVersions, layoutVersions, clauseVersions, settlementVersions] = await Promise.all([
      businessRoots.length
        ? this.prisma.contractBusinessTemplateVersion.findMany({
            where: { templateId: { in: businessRoots.map((row) => row.id) }, status: "draft" },
            orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
            select: { id: true, templateId: true, versionNo: true, updatedAt: true }
          })
        : Promise.resolve([]),
      layoutRoots.length
        ? this.prisma.contractLayoutTemplateVersion.findMany({
            where: { layoutTemplateId: { in: layoutRoots.map((row) => row.id) }, status: "draft" },
            orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
            select: { id: true, layoutTemplateId: true, versionNo: true, updatedAt: true }
          })
        : Promise.resolve([]),
      clauseRoots.length
        ? this.prisma.standardClauseVersion.findMany({
            where: { clauseId: { in: clauseRoots.map((row) => row.id) }, status: "draft" },
            orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
            select: { id: true, clauseId: true, versionNo: true, updatedAt: true }
          })
        : Promise.resolve([]),
      settlementRoots.length
        ? this.prisma.settlementTemplateVersion.findMany({
            where: { settlementTemplateId: { in: settlementRoots.map((row) => row.id) }, status: "draft" },
            orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
            select: { id: true, settlementTemplateId: true, versionNo: true, updatedAt: true }
          })
        : Promise.resolve([])
    ]);
    // 上述 4 组模板草稿 findMany 均无 take 截断，数组长度即为精确总数，省略 4 次重复 COUNT(*)。
    const businessTotal = businessVersions.length;
    const layoutTotal = layoutVersions.length;
    const clauseTotal = clauseVersions.length;
    const settlementTotal = settlementVersions.length;

    const item = (
      id: string,
      title: string,
      code: string,
      currentNode: string,
      targetPath: string,
      updatedAt: Date
    ): WorkItem & { updatedAt: Date } => ({
      id,
      type: "draft",
      title,
      projectName: "系统模板",
      businessCode: code,
      businessType: "template",
      amountText: "—",
      currentNode,
      stayedText: this.stayedText(updatedAt),
      nextAction: "继续维护模板",
      targetPath,
      tone: "default",
      updatedAt
    });
    return {
      items: [
        ...businessVersions.flatMap((version) => {
          const root = businessById.get(version.templateId);
          return root ? [item(
            `contract-template-draft:${version.id}`,
            root.name,
            `${root.code} v${version.versionNo}`,
            "合同业务模板草稿",
            `/合同模板库/${encodeURIComponent(root.id)}`,
            version.updatedAt
          )] : [];
        }),
        ...layoutVersions.flatMap((version) => {
          const root = layoutById.get(version.layoutTemplateId);
          return root ? [item(
            `layout-template-draft:${version.id}`,
            root.name,
            `版式 v${version.versionNo}`,
            "合同版式草稿",
            `/合同模板库/版式/${encodeURIComponent(root.id)}`,
            version.updatedAt
          )] : [];
        }),
        ...clauseVersions.flatMap((version) => {
          const root = clauseById.get(version.clauseId);
          return root ? [item(
            `clause-template-draft:${version.id}`,
            root.name,
            `${root.code} v${version.versionNo}`,
            "标准条款草稿",
            "/合同模板库/标准条款",
            version.updatedAt
          )] : [];
        }),
        ...settlementVersions.flatMap((version) => {
          const root = settlementById.get(version.settlementTemplateId);
          return root ? [item(
            `settlement-template-draft:${version.id}`,
            root.name,
            `${root.code} v${version.versionNo}`,
            "结算模板草稿",
            `/结算模板库/${encodeURIComponent(root.id)}`,
            version.updatedAt
          )] : [];
        })
      ],
      total: businessTotal + layoutTotal + clauseTotal + settlementTotal
    };
  }

  private async loadProjectRoleScopes(userId: string): Promise<ProjectRoleScope[]> {
    const requestCtx = getRequestAuthContext(this.prisma, this.prisma);
    const [globalPositions, projectPositions, projectMembers, activeProjects] = await Promise.all([
      requestCtx
        ? requestCtx.memoize(requestCtx.globalUserPositions, userId, () =>
            this.prisma.userPosition.findMany({ where: { userId, projectId: null } })
          )
        : this.prisma.userPosition.findMany({ where: { userId, projectId: null } }),
      requestCtx
        ? requestCtx.memoize(requestCtx.allProjectUserPositions, userId, () =>
            this.prisma.userPosition.findMany({ where: { userId, projectId: { not: null } } })
          )
        : this.prisma.userPosition.findMany({ where: { userId, projectId: { not: null } } }),
      requestCtx
        ? requestCtx.memoize(requestCtx.allProjectMembers, userId, () =>
            this.prisma.projectMember.findMany({ where: { userId } })
          )
        : this.prisma.projectMember.findMany({ where: { userId } }),
      this.prisma.project.findMany({ where: { isActive: true }, select: { id: true } })
    ]);
    const positionIds = Array.from(
      new Set([...globalPositions, ...projectPositions].map((position) => position.positionId))
    );
    const positions = positionIds.length
      ? await loadPositionsByIdsCached(this.prisma, positionIds)
      : [];
    const positionKeyById = new Map(positions.map((position) => [position.id, position.key as RoleKey]));
    const globalRoleKeys = globalPositions
      .map((position) => positionKeyById.get(position.positionId))
      .filter((role): role is RoleKey => Boolean(role));
    const projectPositionsByProject = new Map<string, RoleKey[]>();
    for (const position of projectPositions) {
      if (typeof position.projectId !== "string") continue;
      const role = positionKeyById.get(position.positionId);
      if (!role) continue;
      const list = projectPositionsByProject.get(position.projectId);
      if (list) list.push(role);
      else projectPositionsByProject.set(position.projectId, [role]);
    }
    const projectMembersByProject = new Map<string, RoleKey[]>();
    for (const member of projectMembers) {
      const list = projectMembersByProject.get(member.projectId);
      if (list) list.push(member.positionKey as RoleKey);
      else projectMembersByProject.set(member.projectId, [member.positionKey as RoleKey]);
    }
    const localProjectIds = new Set<string>([
      ...projectPositions
        .map((position) => position.projectId)
        .filter((projectId): projectId is string => typeof projectId === "string"),
      ...projectMembers.map((member) => member.projectId)
    ]);

    const scopes: ProjectRoleScope[] & { [scopeGlobalRoleKeys]?: RoleKey[] } = activeProjects
      .filter((project) => globalRoleKeys.length > 0 || localProjectIds.has(project.id))
      .map((project) => {
        const projectRoleKeys = [
          ...(projectPositionsByProject.get(project.id) ?? []),
          ...(projectMembersByProject.get(project.id) ?? [])
        ];

        return {
          projectId: project.id,
          roleKeys: resolveEffectiveRoleKeys(globalRoleKeys, projectRoleKeys),
          projectRoleKeys
        };
      });
    scopes[scopeGlobalRoleKeys] = globalRoleKeys;
    return scopes;
  }

  private globalRoleKeysFromScopes(
    scopes: readonly ProjectRoleScope[] & { [scopeGlobalRoleKeys]?: readonly RoleKey[] }
  ): RoleKey[] {
    return [...(scopes[scopeGlobalRoleKeys] ?? [])];
  }

  private actorRoleScopesForProject(
    scopes: readonly ProjectRoleScope[] & { [scopeGlobalRoleKeys]?: readonly RoleKey[] },
    projectId: string | null | undefined
  ): ApprovalActorRoleScopes | undefined {
    const hasTrackedGlobal = Object.prototype.hasOwnProperty.call(scopes, scopeGlobalRoleKeys);
    if (!hasTrackedGlobal) return undefined;
    const globalRoleKeys = scopes[scopeGlobalRoleKeys] ?? [];
    if (!projectId) {
      return { globalRoleKeys, projectRoleKeys: [] };
    }
    const matched = scopes.find((scope) => scope.projectId === projectId);
    return {
      globalRoleKeys,
      projectRoleKeys: matched?.projectRoleKeys ?? []
    };
  }

  private projectIdsFor(scopes: ProjectRoleScope[], actions: BusinessAction[]) {
    return scopes
      .filter((scope) => actions.some((action) => canPerform(action, scope.roleKeys)))
      .map((scope) => scope.projectId);
  }

  private async projectNames(projectIds: string[]) {
    if (!projectIds.length) {
      return new Map<string, string>();
    }

    const projects = await this.prisma.project.findMany({
      where: { id: { in: [...new Set(projectIds)] } },
      select: { id: true, name: true }
    });
    return new Map(projects.map((project) => [project.id, project.name]));
  }

  private async contractTakeoverWorkItems(
    projectIds: string[],
    statuses: string[],
    projectNameById: ReadonlyMap<string, string>,
    currentNode: string,
    nextAction: string,
    tone: WorkbenchCardTone,
    extraWhere: Prisma.ContractTakeoverWhereInput = {},
    options: {
      idPrefix?: string;
      requiresMissingHistoricalPaymentVoucher?: boolean;
      ownerUserIdForSimpleTakeover?: string;
      excludeSimpleTakeover?: boolean;
    } = {}
  ): Promise<WorkItem[]> {
    if (!projectIds.length) {
      return [];
    }

    const takeovers = await this.prisma.contractTakeover.findMany({
      where: {
        projectId: { in: projectIds },
        takeoverStatus: { in: statuses },
        ...extraWhere
      },
      orderBy: { updatedAt: "desc" },
      ...(tone === "danger" ? { take: 30 } : {}),
      select: {
        id: true,
        projectId: true,
        contractId: true,
        contractVersionId: true,
        createdByUserId: true,
        historicalApprovalPendingPaymentCents: true,
        historicalApprovedPendingPaymentCents: true,
        historicalPaidCents: true,
        historicalProxyPaidCents: true,
        historicalAdvancePaidCents: true,
        historicalRetentionWithheldCents: true,
        otherConfirmedOccupancyCents: true,
        historicalBalanceConfirmedAt: true,
        updatedAt: true
      }
    });
    const versions = takeovers.length
      ? await this.prisma.contractVersion.findMany({
          where: { id: { in: [...new Set(takeovers.map((item) => item.contractVersionId))] } },
          select: {
            id: true,
            amountCents: true,
            signingSubjectType: true,
            companyEntityIdSnapshot: true,
            companyEntityVersionId: true,
            companyEntityNameSnapshot: true,
            affiliateAssignmentId: true,
            affiliateBusinessPartyVersionId: true,
            affiliateNameSnapshot: true,
            draftData: true
          }
        })
      : [];
    const versionById = new Map(versions.map((version) => [version.id, version]));
    const scopedTakeovers = takeovers.filter((takeover) => {
      const version = versionById.get(takeover.contractVersionId);
      const isSimple = isSimpleTakeoverDraftData(version?.draftData);
      if (options.excludeSimpleTakeover && isSimple) {
        return false;
      }
      if (
        options.ownerUserIdForSimpleTakeover &&
        isSimple &&
        takeover.createdByUserId !== options.ownerUserIdForSimpleTakeover
      ) {
        return false;
      }
      return true;
    });
    const missingVoucherTakeoverIds = options.requiresMissingHistoricalPaymentVoucher
      ? await this.missingHistoricalPaymentVoucherTakeoverIds(scopedTakeovers)
      : null;
    const visibleTakeovers = missingVoucherTakeoverIds
      ? scopedTakeovers.filter((takeover) => missingVoucherTakeoverIds.has(takeover.id))
      : scopedTakeovers;
    const contracts = visibleTakeovers.length
      ? await this.prisma.contract.findMany({
          where: { id: { in: [...new Set(visibleTakeovers.map((item) => item.contractId))] } },
          select: { id: true, code: true, temporaryCode: true, name: true, counterparty: true, companyEntityName: true }
        })
      : [];
    const contractById = new Map(contracts.map((contract) => [contract.id, contract]));
    const applicantNames = await this.applicantNamesById(
      visibleTakeovers.map((takeover) => takeover.createdByUserId)
    );
    const isReviewTakeover =
      tone !== "danger" &&
      (statuses.includes("pending_finance_review") ||
        statuses.includes("pending_finance") ||
        statuses.includes("pending_review"));
    const isCashierFillTakeover =
      tone !== "danger" && statuses.includes("pending_cashier") && !isReviewTakeover;

    return visibleTakeovers.map((takeover) => {
      const contract = contractById.get(takeover.contractId);
      const version = versionById.get(takeover.contractVersionId);
      const code = contract?.code ?? contract?.temporaryCode ?? takeover.contractId;
      const resolvedNextAction =
        statuses.includes("pending_review") && takeover.historicalBalanceConfirmedAt
          ? "财务已核，复核归档"
          : nextAction;
      return {
        id: `${options.idPrefix ?? "takeover"}:${takeover.id}`,
        type: tone === "danger" ? "blocker" : "contract_takeover",
        ...(isReviewTakeover
          ? { actionGroup: "review" as const }
          : isCashierFillTakeover
            ? { actionGroup: "supplement" as const }
            : {}),
        projectId: takeover.projectId,
        businessType: "contract_takeover",
        progressBusinessType: "takeover_review",
        businessId: takeover.id,
        contractRelationshipLabel: CONTRACT_RELATIONSHIP_LABELS[downstreamContractRelationship(version ?? {})],
        title: contract?.name ?? "历史合同接管",
        payerName: resolveContractPayerName(contract, version),
        payeeName: cleanOptionalText(contract?.counterparty),
        projectName: projectNameById.get(takeover.projectId) ?? takeover.projectId,
        businessCode: code,
        amountText: this.amountText(version?.amountCents ?? 0n),
        currentNode,
        [workItemNoticeAt]: takeover.updatedAt,
        stayedText: this.stayedText(takeover.updatedAt),
        nextAction: resolvedNextAction,
        targetPath: `/历史合同接管?takeoverId=${encodeURIComponent(takeover.id)}`,
        tone,
        applicantName: applicantNames.get(takeover.createdByUserId) ?? "经办人",
        canHandle: tone !== "danger"
      };
    });
  }

  private async startedContractTakeoverWorkItems(
    userId: string,
    projectIds: string[],
    projectNameById: ReadonlyMap<string, string>
  ): Promise<WorkItem[]> {
    if (!projectIds.length || typeof this.prisma.contractTakeover?.findMany !== "function") {
      return [];
    }
    const takeovers = await this.prisma.contractTakeover.findMany({
      where: {
        projectId: { in: projectIds },
        createdByUserId: userId,
        takeoverStatus: { in: ["pending_cashier", "pending_finance_review", "pending_finance", "pending_review"] }
      },
      orderBy: { updatedAt: "desc" },
      take: 30,
      select: {
        id: true,
        projectId: true,
        contractId: true,
        contractVersionId: true,
        takeoverStatus: true,
        historicalBalanceConfirmedAt: true,
        updatedAt: true
      }
    });
    if (!takeovers.length) return [];
    const [contracts, versions] = await Promise.all([
      typeof this.prisma.contract?.findMany === "function"
        ? this.prisma.contract.findMany({
            where: { id: { in: [...new Set(takeovers.map((item) => item.contractId))] } },
            select: { id: true, code: true, temporaryCode: true, name: true, counterparty: true, companyEntityName: true }
          })
        : Promise.resolve([]),
      typeof this.prisma.contractVersion?.findMany === "function"
        ? this.prisma.contractVersion.findMany({
            where: { id: { in: [...new Set(takeovers.map((item) => item.contractVersionId))] } },
            select: {
              id: true,
              amountCents: true,
              signingSubjectType: true,
              companyEntityIdSnapshot: true,
              companyEntityVersionId: true,
              companyEntityNameSnapshot: true,
              affiliateAssignmentId: true,
              affiliateBusinessPartyVersionId: true,
              affiliateNameSnapshot: true
            }
          })
        : Promise.resolve([])
    ]);
    const contractById = new Map(contracts.map((contract) => [contract.id, contract]));
    const versionById = new Map(versions.map((version) => [version.id, version]));

    return takeovers.map((takeover) => {
      const contract = contractById.get(takeover.contractId);
      const version = versionById.get(takeover.contractVersionId);
      const isPendingCashier = takeover.takeoverStatus === "pending_cashier";
      const isPendingFinance =
        takeover.takeoverStatus === "pending_finance_review" ||
        takeover.takeoverStatus === "pending_finance";
      return {
        id: `takeover-started:${takeover.id}`,
        type: "contract_takeover",
        projectId: takeover.projectId,
        businessType: "contract_takeover",
        progressBusinessType: "takeover_review",
        businessId: takeover.id,
        contractRelationshipLabel: CONTRACT_RELATIONSHIP_LABELS[downstreamContractRelationship(version ?? {})],
        title: contract?.name ?? "历史合同接管",
        payerName: resolveContractPayerName(contract, version),
        payeeName: cleanOptionalText(contract?.counterparty),
        projectName: projectNameById.get(takeover.projectId) ?? takeover.projectId,
        businessCode: contract?.code ?? contract?.temporaryCode ?? takeover.contractId,
        amountText: this.amountText(version?.amountCents ?? 0n),
        currentNode: isPendingCashier
          ? "待出纳填期初已付"
          : isPendingFinance
            ? "待财务主管复核"
            : "待合同主管复核",
        [workItemNoticeAt]: takeover.updatedAt,
        stayedText: this.stayedText(takeover.updatedAt),
        nextAction: isPendingCashier
          ? "等待出纳填写期初已付/已收金额"
          : isPendingFinance
            ? "等待财务主管复核期初金额"
            : takeover.historicalBalanceConfirmedAt
              ? "财务已核，等待合同部主管复核归档"
              : "等待合同部主管复核归档",
        targetPath: `/历史合同接管?takeoverId=${encodeURIComponent(takeover.id)}`,
        tone: isPendingCashier || isPendingFinance ? "primary" : "warning",
        canHandle: false
      };
    });
  }

  /**
   * 接管分工登记后的继续办理待办：只给被登记的当前负责人，后端按接管结果解析。
   * 历史事实不因分工变化而重写，待办在完成新结算/付款后自然消失。
   */
  private async contractTakeoverHandoverWorkItems(
    userId: string,
    scopes: ProjectRoleScope[],
    projectNameById: ReadonlyMap<string, string>
  ): Promise<WorkItem[]> {
    const projectIds = [...new Set(scopes.map((scope) => scope.projectId))];
    if (!projectIds.length) return [];
    if (typeof this.prisma.contractTakeover?.findMany !== "function") return [];
    const takeovers = await this.prisma.contractTakeover.findMany({
      where: {
        projectId: { in: projectIds },
        takeoverStatus: "confirmed",
        confirmedAt: { not: null }
      },
      orderBy: [{ confirmedAt: "desc" }, { id: "desc" }],
      take: 50,
      select: {
        id: true,
        projectId: true,
        contractId: true,
        contractVersionId: true,
        confirmedAt: true
      }
    });
    if (!takeovers.length) return [];
    if (typeof this.prisma.contractTakeoverConfirmationEvent?.findMany !== "function") return [];
    const events = await this.prisma.contractTakeoverConfirmationEvent.findMany({
      where: {
        takeoverId: { in: takeovers.map((takeover) => takeover.id) },
        side: "handover"
      },
      orderBy: [{ revision: "asc" }, { createdAt: "asc" }],
      select: { takeoverId: true, responseSnapshot: true }
    });
    const latestByTakeover = new Map<string, ReturnType<typeof parseTakeoverHandoverSnapshot>>();
    for (const event of events) {
      const snapshot = parseTakeoverHandoverSnapshot(event.responseSnapshot);
      if (snapshot) latestByTakeover.set(event.takeoverId, snapshot);
    }
    const dutiesByTakeover = new Map<string, ContractTakeoverHandoverDuty>();
    for (const takeover of takeovers) {
      const snapshot = latestByTakeover.get(takeover.id);
      if (!snapshot) continue;
      const duty = CONTRACT_TAKEOVER_HANDOVER_DUTIES.find(
        (candidate) => snapshot.assignments[candidate] === userId
      );
      if (duty) dutiesByTakeover.set(takeover.id, duty);
    }
    const assigned = takeovers.filter((takeover) => dutiesByTakeover.has(takeover.id));
    if (!assigned.length) return [];
    if (
      typeof this.prisma.settlement?.groupBy !== "function" ||
      typeof this.prisma.paymentRequest?.groupBy !== "function"
    ) {
      return [];
    }
    const versionIds = [...new Set(assigned.map((takeover) => takeover.contractVersionId))];
    const [settlementCounts, paymentCounts, contracts, versions] = await Promise.all([
      this.prisma.settlement.groupBy({
        by: ["contractVersionId"],
        where: {
          contractVersionId: { in: versionIds },
          sourceType: { not: "historical_takeover" }
        },
        _count: { _all: true }
      }),
      this.prisma.paymentRequest.groupBy({
        by: ["contractVersionId"],
        where: { contractVersionId: { in: versionIds } },
        _count: { _all: true }
      }),
      this.prisma.contract.findMany({
        where: { id: { in: [...new Set(assigned.map((takeover) => takeover.contractId))] } },
        select: { id: true, code: true, temporaryCode: true, name: true, counterparty: true, companyEntityName: true }
      }),
      typeof this.prisma.contractVersion?.findMany === "function"
        ? this.prisma.contractVersion.findMany({
            where: { id: { in: versionIds } },
            select: {
              id: true,
              signingSubjectType: true,
              companyEntityIdSnapshot: true,
              companyEntityVersionId: true,
              companyEntityNameSnapshot: true,
              affiliateAssignmentId: true,
              affiliateBusinessPartyVersionId: true,
              affiliateNameSnapshot: true
            }
          })
        : Promise.resolve([])
    ]);
    const settlementCountByVersion = new Map(
      settlementCounts.map((row) => [row.contractVersionId, row._count._all])
    );
    const paymentCountByVersion = new Map(
      paymentCounts.map((row) => [row.contractVersionId, row._count._all])
    );
    const contractById = new Map(contracts.map((contract) => [contract.id, contract]));
    const versionById = new Map(versions.map((version) => [version.id, version]));
    const items: WorkItem[] = [];
    for (const takeover of assigned) {
      const duty = dutiesByTakeover.get(takeover.id)!;
      const settlementCount = settlementCountByVersion.get(takeover.contractVersionId) ?? 0;
      const paymentCount = paymentCountByVersion.get(takeover.contractVersionId) ?? 0;
      const version = versionById.get(takeover.contractVersionId);
      if (duty === "contract" && settlementCount === 0) {
        items.push(this.takeoverContinuationItem(
          takeover,
          duty,
          contractById,
          version,
          projectNameById,
          "继续办理新结算",
          "接管已确认，可按新分工发起后续结算"
        ));
      } else if (duty === "finance" && settlementCount > 0 && paymentCount === 0) {
        items.push(this.takeoverContinuationItem(
          takeover,
          duty,
          contractById,
          version,
          projectNameById,
          "登记后续付款",
          "已有接管后结算，请按实际资金办理付款"
        ));
      }
    }
    return items;
  }

  private takeoverContinuationItem(
    takeover: {
      id: string;
      projectId: string;
      contractId: string;
      confirmedAt: Date | null;
    },
    duty: ContractTakeoverHandoverDuty,
    contractById: ReadonlyMap<
      string,
      { id: string; code: string | null; temporaryCode: string | null; name: string; counterparty?: string | null; companyEntityName?: string | null }
    >,
    version:
      | {
          signingSubjectType?: string | null;
          companyEntityIdSnapshot?: string | null;
          companyEntityVersionId?: string | null;
          companyEntityNameSnapshot?: string | null;
          affiliateAssignmentId?: string | null;
          affiliateBusinessPartyVersionId?: string | null;
          affiliateNameSnapshot?: string | null;
        }
      | undefined,
    projectNameById: ReadonlyMap<string, string>,
    currentNode: string,
    nextAction: string
  ): WorkItem {
    const contract = contractById.get(takeover.contractId);
    const code = contract?.code ?? contract?.temporaryCode ?? takeover.contractId;
    const notifiedAt = takeover.confirmedAt ?? new Date();
    return {
      id: `takeover-continuation:${takeover.id}:${duty}`,
      type: "contract_takeover",
      actionGroup: "supplement",
      projectId: takeover.projectId,
      businessType: "contract_takeover",
      progressBusinessType: "takeover_review",
      businessId: takeover.id,
      contractRelationshipLabel: CONTRACT_RELATIONSHIP_LABELS[downstreamContractRelationship(version ?? {})],
      title: contract?.name ?? "历史合同接管",
      payerName: resolveContractPayerName(contract, version),
      payeeName: cleanOptionalText(contract?.counterparty),
      projectName: projectNameById.get(takeover.projectId) ?? takeover.projectId,
      businessCode: code,
      amountText: "",
      currentNode,
      [workItemNoticeAt]: notifiedAt,
      stayedText: this.stayedText(notifiedAt),
      nextAction,
      targetPath:
        duty === "finance"
          ? `/付款工作台?project=${encodeURIComponent(takeover.projectId)}&contract=${encodeURIComponent(takeover.contractId)}`
          : `/结算工作台/已签登记?projectId=${encodeURIComponent(takeover.projectId)}&contractId=${encodeURIComponent(takeover.contractId)}`,
      tone: "primary"
    };
  }

  private async missingHistoricalPaymentVoucherTakeoverIds(
    takeovers: Array<{
      id: string;
      historicalApprovalPendingPaymentCents: bigint;
      historicalApprovedPendingPaymentCents: bigint;
      historicalPaidCents: bigint;
      historicalProxyPaidCents: bigint;
      historicalAdvancePaidCents: bigint;
      historicalRetentionWithheldCents: bigint;
      otherConfirmedOccupancyCents: bigint;
    }>
  ) {
    const paymentRelatedTakeoverIds = takeovers
      .filter((takeover) => [
        takeover.historicalApprovalPendingPaymentCents,
        takeover.historicalApprovedPendingPaymentCents,
        takeover.historicalPaidCents,
        takeover.historicalProxyPaidCents,
        takeover.historicalAdvancePaidCents,
        takeover.historicalRetentionWithheldCents,
        takeover.otherConfirmedOccupancyCents
      ].some((amount) => dbMoneyToBigInt(amount, "历史付款金额") > 0n))
      .map((takeover) => takeover.id);
    if (!paymentRelatedTakeoverIds.length) {
      return new Set<string>();
    }

    const archiveRecords = await this.prisma.archiveRecord.findMany({
      where: {
        businessType: "contract_takeover",
        businessId: { in: paymentRelatedTakeoverIds },
        departmentScope: "historical_payment_voucher"
      },
      select: { businessId: true }
    });
    const uploadedTakeoverIds = new Set(archiveRecords.map((record) => record.businessId));
    return new Set(paymentRelatedTakeoverIds.filter((id) => !uploadedTakeoverIds.has(id)));
  }

  private async paymentExecutionWorkItems(
    userId: string,
    projectNameById: ReadonlyMap<string, string>,
    limit: number | undefined = 30
  ): Promise<WorkItem[]> {
    const result = await new RegisteredPaymentExecutionService(this.prisma).visibleWorkItems(userId);
    const payments = (result?.items ?? []).slice(0, limit);
    if (!payments.length) return [];
    const contractIds = [
      ...new Set(
        payments
          .map((payment) => payment.contractId)
          .filter((id): id is string => typeof id === "string" && id.length > 0)
      )
    ];
    const [contracts, applicantNames] = await Promise.all([
      contractIds.length && typeof this.prisma.contract?.findMany === "function"
        ? this.prisma.contract.findMany({
            where: { id: { in: contractIds } },
            select: { id: true, name: true, counterparty: true, companyEntityName: true }
          })
        : Promise.resolve([]),
      this.applicantNamesById(payments.map((payment) => payment.applicantUserId))
    ]);
    const contractById = new Map(contracts.map((contract) => [contract.id, contract]));
    return payments.map((payment) => {
      const contract = payment.contractId ? contractById.get(payment.contractId) : undefined;
      const matter = cleanOptionalText(payment.paymentMatter);
      const handlerName = payment.applicantUserId
        ? (applicantNames.get(payment.applicantUserId) ?? null)
        : null;
      const summary =
        [cleanOptionalText(contract?.name), matter].filter(Boolean).join(" · ") ||
        cleanOptionalText(contract?.name) ||
        matter ||
        `付款单 ${payment.code}`;
      return {
        id: `payment-execution:${payment.paymentId}`,
        type: "payment_execution",
        projectId: payment.projectId,
        businessType: "payment_request",
        businessId: payment.paymentId,
        title: "登记实际付款",
        summary,
        submittedAt: payment.submittedAt ?? payment.createdAt ?? payment.expectedPaymentUpdatedAt,
        payerName:
          cleanOptionalText(contract?.companyEntityName) ??
          cleanOptionalText((payment as { plannedPayerAccountNameSnapshot?: string | null }).plannedPayerAccountNameSnapshot),
        payeeName: cleanOptionalText(contract?.counterparty),
        applicantName: handlerName ?? undefined,
        handlerName,
        projectName: projectNameById.get(payment.projectId) ?? "项目付款",
        businessCode: payment.code,
        amountText: this.amountText(BigInt(payment.remainingAmountCents)),
        currentNode: "出纳办理实际付款",
        [workItemNoticeAt]: new Date(payment.expectedPaymentUpdatedAt),
        stayedText: this.stayedText(new Date(payment.expectedPaymentUpdatedAt)),
        nextAction: "实际付款后登记，凭证可后补",
        targetPath: `/付款管理/${encodeURIComponent(payment.code)}`,
        tone: "warning"
      };
    });
  }

  private async expenseFundingWorkItems(scopes: ProjectRoleScope[], names: ReadonlyMap<string, string>, userId?: string): Promise<WorkItem[]> {
    const financeStaffProjectIds = new Set(
      scopes.filter(scope => scope.roleKeys.includes("finance_staff")).map(scope => scope.projectId)
    );
    const allowed = expenseFundingFacets.map(facet => ({
      ...facet,
      projectIds:
        facet.channel === "company"
          ? financeStaffProjectIds
          : new Set<string>()
    }));
    let hasGlobalFinance = false;
    let isPublicCashCustodian = false;
    if (userId && typeof this.prisma.userPosition?.findMany === "function" && typeof this.prisma.position?.findMany === "function") {
      const requestCtx = getRequestAuthContext(this.prisma, this.prisma);
      const globalUserPositions = requestCtx
        ? await requestCtx.memoize(requestCtx.globalUserPositions, userId, () =>
            this.prisma.userPosition.findMany({
              where: { userId, projectId: null },
              select: { positionId: true }
            })
          )
        : await this.prisma.userPosition.findMany({
            where: { userId, projectId: null },
            select: { positionId: true }
          });
      if (globalUserPositions.length) {
        const positions = await loadPositionsByIdsCached(
          this.prisma,
          globalUserPositions.map(row => row.positionId)
        );
        const globalKeys = new Set(positions.map(row => row.key));
        hasGlobalFinance = globalKeys.has("finance_staff");
        if (globalKeys.has("comprehensive_director") && this.prisma.registeredFundAccount?.findUnique) {
          const cashAccount = await this.prisma.registeredFundAccount.findUnique({
            where: { scopeKey: "public_cash" },
            select: { publicCashCustody: { select: { currentCustodianId: true } } }
          });
          isPublicCashCustodian = cashAccount?.publicCashCustody?.currentCustodianId === userId;
        }
      }
    }

    const filters: Prisma.ExpenseClaimWhereInput[] = [];
    for (const facet of allowed) {
      if (facet.duty === "payment") {
        if (facet.projectIds.size) {
          filters.push({
            projectId: { in: [...facet.projectIds] },
            claimType: { in: [...facet.claimTypes] },
            status: { in: [facet.initial, facet.partial] },
            OR: [{ paymentSubject: null }, { paymentSubject: { not: "public_cash" } }]
          });
        }
        if (hasGlobalFinance) {
          filters.push({
            projectId: null,
            claimType: { in: [...facet.claimTypes] },
            status: { in: [facet.initial, facet.partial] },
            OR: [{ paymentSubject: null }, { paymentSubject: { not: "public_cash" } }]
          });
        }
      } else if (facet.duty === "payment_public_cash") {
        if (isPublicCashCustodian) {
          filters.push({
            claimType: { in: [...facet.claimTypes] },
            status: { in: [facet.initial, facet.partial] },
            paymentSubject: "public_cash"
          });
        }
      } else if (facet.duty === "loan_disbursement") {
        if (facet.projectIds.size) {
          filters.push({
            projectId: { in: [...facet.projectIds] },
            claimType: "loan",
            status: { in: [facet.initial, facet.partial] },
            OR: [{ loanFundingChannel: "company" }, { loanFundingChannel: null }]
          });
        }
        if (hasGlobalFinance) {
          filters.push({
            projectId: null,
            claimType: "loan",
            status: { in: [facet.initial, facet.partial] },
            OR: [{ loanFundingChannel: "company" }, { loanFundingChannel: null }]
          });
        }
      } else if (facet.duty === "loan_public_cash_disbursement") {
        if (isPublicCashCustodian) {
          filters.push({
            claimType: "loan",
            status: { in: [facet.initial, facet.partial] },
            loanFundingChannel: "public_cash"
          });
        }
      }
    }
    if (!filters.length || !this.prisma.expenseClaim?.findMany) return [];
    const claims = await this.prisma.expenseClaim.findMany({
      where: { voidedAt: null, OR: filters },
      orderBy: [{ approvedAt: "desc" }, { id: "asc" }],
      select: { id: true, projectId: true, code: true, claimType: true, loanFundingChannel: true, paymentSubject: true, paymentSubjectNameSnapshot: true, companyEntityNameSnapshot: true, status: true,
        reason: true, applicantNameSnapshot: true, handledByNameSnapshot: true, payeeNameSnapshot: true, submittedAt: true, createdAt: true,
        requestedAmountCents: true, companyPayableAmountCents: true, fundedAmountCents: true, approvedAt: true, updatedAt: true }
    });
    return claims.flatMap(claim => {
      const duty = expenseClaimFundingDuty(claim, true);
      if (!duty) return [];
      const projectId = claim.projectId;
      if (duty.duty === "payment") {
        if (projectId) {
          if (!allowed.some(facet => facet.duty === duty.duty && facet.projectIds.has(projectId))) return [];
        } else if (!hasGlobalFinance) {
          return [];
        }
      } else if (duty.duty === "payment_public_cash") {
        if (!isPublicCashCustodian) return [];
      } else if (duty.duty === "loan_disbursement") {
        if (projectId) {
          if (!allowed.some(facet => facet.duty === duty.duty && facet.projectIds.has(projectId))) return [];
        } else if (!hasGlobalFinance) {
          return [];
        }
      } else if (duty.duty === "loan_public_cash_disbursement") {
        if (!isPublicCashCustodian) return [];
      }
      const started = claim.approvedAt ?? claim.updatedAt;
      const title =
        claim.claimType === "loan"
          ? duty.duty === "loan_public_cash_disbursement"
            ? "待登记现金放款"
            : "待登记暂支放款"
          : duty.duty === "payment_public_cash"
            ? claim.claimType === "reimbursement"
              ? "待登记报销现金实付"
              : "待登记费用现金实付"
            : claim.claimType === "reimbursement"
              ? "待登记报销实付"
              : "待登记费用实付";
      const targetPath =
        duty.duty === "payment_public_cash" || duty.duty === "loan_public_cash_disbursement"
          ? `/费用与报销/${encodeURIComponent(claim.id)}?openPayment=1`
          : `/费用与报销/${encodeURIComponent(claim.id)}`;
      const applicantName = cleanOptionalText(claim.applicantNameSnapshot);
      const handlerName = cleanOptionalText(claim.handledByNameSnapshot) ?? applicantName;
      return [{
        id: `expense-funding:${duty.duty}:${claim.id}`,
        type: "payment_execution" as const,
        businessType: "expense_claim", businessId: claim.id, businessCode: claim.code, projectId: projectId ?? "",
        title,
        summary: cleanOptionalText(claim.reason) ?? title,
        submittedAt: toIsoDate(claim.submittedAt ?? claim.createdAt ?? started),
        payerName: resolveExpenseClaimPayerName(claim),
        payeeName:
          cleanOptionalText(claim.payeeNameSnapshot) ??
          (claim.claimType === "reimbursement" || claim.claimType === "loan" ? applicantName : null),
        applicantName: applicantName ?? handlerName ?? undefined,
        handlerName,
        projectName: projectId ? names.get(projectId) ?? "所属项目" : "公司日常（无项目）",
        amountText: this.amountText(duty.remaining), currentNode: duty.label,
        stayedText: this.stayedText(started), nextAction: duty.label,
        [workItemNoticeAt]: started, targetPath, tone: "warning" as const
      }];
    });
  }

  private async temporaryContractAdvanceExecutionWorkItems(
    scopes: ProjectRoleScope[],
    names: ReadonlyMap<string, string>
  ): Promise<WorkItem[]> {
    const projectIds = scopes
      .filter((scope) => scope.roleKeys.includes("finance_staff"))
      .map((scope) => scope.projectId);
    if (!projectIds.length || !this.prisma.temporaryContractAdvance?.findMany) {
      return [];
    }
    const rows = await this.prisma.temporaryContractAdvance.findMany({
      where: {
        projectId: { in: projectIds },
        status: { in: ["approved_pending_payment", "partially_paid"] }
      },
      orderBy: [{ updatedAt: "desc" }],
      select: {
        id: true,
        code: true,
        projectId: true,
        payerCompanyNameSnapshot: true,
        payeeNameSnapshot: true,
        expectedContractSummary: true,
        urgencyReason: true,
        applicantUserId: true,
        approvedAmountCents: true,
        requestedAmountCents: true,
        paidAmountCents: true,
        createdAt: true,
        updatedAt: true
      }
    });
    const applicantNames = await this.applicantNamesById(rows.map((row) => row.applicantUserId));
    return rows.flatMap((row) => {
      const approved = row.approvedAmountCents ?? row.requestedAmountCents;
      const remaining = approved > row.paidAmountCents ? approved - row.paidAmountCents : 0n;
      if (remaining <= 0n) return [];
      const started = row.updatedAt;
      const handlerName = row.applicantUserId ? (applicantNames.get(row.applicantUserId) ?? null) : null;
      return [{
        id: `temp-advance-execution:${row.id}`,
        type: "payment_execution" as const,
        businessType: "temporary_contract_advance",
        businessId: row.id,
        businessCode: row.code,
        projectId: row.projectId,
        title: `待登记暂付实付（${row.payeeNameSnapshot}）`,
        summary: [cleanOptionalText(row.expectedContractSummary), cleanOptionalText(row.urgencyReason)].filter(Boolean).join(" · ") || cleanOptionalText(row.payeeNameSnapshot),
        submittedAt: toIsoDate(row.createdAt ?? started),
        payerName: cleanOptionalText(row.payerCompanyNameSnapshot),
        payeeName: cleanOptionalText(row.payeeNameSnapshot),
        applicantName: handlerName ?? undefined,
        handlerName,
        projectName: names.get(row.projectId) ?? "所属项目",
        amountText: this.amountText(remaining),
        currentNode: "财务登记实际付款",
        stayedText: this.stayedText(started),
        nextAction: "实际付款后登记并上传银行回单",
        [workItemNoticeAt]: started,
        targetPath: `/待补合同暂付款/${encodeURIComponent(row.id)}`,
        tone: "warning" as const
      }];
    });
  }

  private async spotPaymentExecutionWorkItems(
    userId:string,
    projectIds: string[],
    projectNameById: ReadonlyMap<string, string>,
    limit?: number
  ): Promise<WorkItem[]> {
    const pilot=this.spotPilot;
    if (!pilot || !projectIds.length || !supportsSpotPaymentExecutionAggregation(this.prisma)) return [];
    let isPublicCashCustodian = false;
    if (typeof this.prisma.userPosition?.findMany === "function" && typeof this.prisma.position?.findMany === "function" && typeof this.prisma.registeredFundAccount?.findUnique === "function") {
      const requestCtx = getRequestAuthContext(this.prisma, this.prisma);
      const globalPositions = requestCtx
        ? await requestCtx.memoize(requestCtx.globalUserPositions, userId, () =>
            this.prisma.userPosition.findMany({
              where: { userId, projectId: null },
              select: { positionId: true }
            })
          )
        : await this.prisma.userPosition.findMany({
            where: { userId, projectId: null },
            select: { positionId: true }
          });
      if (globalPositions.length) {
        const positions = await loadPositionsByIdsCached(
          this.prisma,
          globalPositions.map((row) => row.positionId)
        );
        if (positions.some((row) => row.key === "comprehensive_director")) {
          const cashAccount = await this.prisma.registeredFundAccount.findUnique({
            where: { scopeKey: "public_cash" },
            select: { publicCashCustody: { select: { currentCustodianId: true } } }
          });
          isPublicCashCustodian = cashAccount?.publicCashCustody?.currentCustodianId === userId;
        }
      }
    }
    const financeEligible = new Set<string>();
    const publicCashEligible = new Set<string>();
    for (const projectId of projectIds) {
      if (!pilot.isEnabled(projectId)) continue;
      if (isPublicCashCustodian) publicCashEligible.add(projectId);
      if ((await spotPaymentDutyAssignments(this.prisma,projectId,userId))
        .some(row=>row.userIsActive && row.projectId===projectId && row.roleKey==="finance_staff" && row.userId===userId)) {
        financeEligible.add(projectId);
      }
    }
    const eligible = [...new Set([...financeEligible, ...publicCashEligible])];
    if (!eligible.length) return [];
    const payments = await this.prisma.spotProcurementPayment.findMany({
      where: {projectId:{in:eligible},status:{in:["approved_pending_payment","partially_paid"]}},
      orderBy: {updatedAt:"desc"},
      select: {
        ...spotPaymentDutySelect,
        payerAccountKind: true,
        payerCompanyNameSnapshot: true,
        originalDebtorCompanyName: true,
        handlerUserId: true,
        createdByUserId: true,
        payeeNameSnapshot: true,
        merchantNameSnapshot: true,
        paymentNote: true,
        submittedAt: true,
        createdAt: true
      }
    });
    const spotPaymentUserNames = await this.applicantNamesById(
      payments.flatMap((payment) => [payment.handlerUserId, payment.createdByUserId])
    );
    const items:WorkItem[]=[];
    for(const payment of payments) {
      const isPublicCashPayment = payment.payerAccountKind === "public_cash";
      if (isPublicCashPayment) {
        if (!publicCashEligible.has(payment.projectId)) continue;
      } else if (!financeEligible.has(payment.projectId)) {
        continue;
      }
      const remaining=await currentSpotPaymentDuty(this.prisma,pilot,payment);
      if (remaining===null) continue;
      const payeeName = cleanOptionalText(payment.payeeNameSnapshot) ?? cleanOptionalText(payment.merchantNameSnapshot);
      const handlerName =
        (payment.handlerUserId ? spotPaymentUserNames.get(payment.handlerUserId) : undefined) ??
        (payment.createdByUserId ? spotPaymentUserNames.get(payment.createdByUserId) : undefined) ??
        null;
      const applicantName =
        (payment.createdByUserId ? spotPaymentUserNames.get(payment.createdByUserId) : undefined) ??
        handlerName ??
        undefined;
      items.push({
        id: `spot-payment-execution:${payment.id}`,
        type: "payment_execution",
        title: isPublicCashPayment ? "登记零星材料现金实付" : "登记零星材料实付与凭证",
        summary: cleanOptionalText(payment.paymentNote) ?? (payeeName ? `零星材料付款（${payeeName}）` : `零星材料付款 ${payment.code}`),
        submittedAt: toIsoDate(payment.submittedAt ?? payment.createdAt ?? payment.updatedAt),
        payerName: resolveSpotPaymentPayerName(payment),
        payeeName,
        applicantName,
        handlerName,
        projectName: projectNameById.get(payment.projectId) ?? "所属项目",
        projectId: payment.projectId,
        businessCode: payment.code,
        businessType: "spot_payment",
        businessId: payment.id,
        amountText: this.amountText(remaining),
        currentNode: isPublicCashPayment ? "综合部主管（公共现金）登记实付" : "财务登记实际付款",
        [workItemNoticeAt]: payment.updatedAt,
        stayedText: this.stayedText(payment.updatedAt),
        nextAction: isPublicCashPayment ? "登记公共现金实付并上传凭证" : "登记实付并上传凭证",
        targetPath: isPublicCashPayment
          ? `/零星材料付款/${encodeURIComponent(payment.id)}?tab=current&openPayment=1`
          : `/零星材料付款/${encodeURIComponent(payment.id)}?tab=current`,
        tone: "warning"
      });
      if (items.length===limit) break;
    }
    return items;
  }

  private async contractV2LegacySigningExclusions(versions: Array<Pick<ContractVersion, "id" | "numericProtocolVersion" | "signingSubjectType">>) {
    const excluded = new Set<string>();
    const versionIds: string[] = [];
    for (const version of versions) {
      if (version.numericProtocolVersion !== 2) continue;
      // A missing frozen round cannot restore a legacy signing action for these V2 subjects.
      if (isNonInsideContractSubject(version.signingSubjectType)) excluded.add(version.id);
      else versionIds.push(version.id);
    }
    if (!versionIds.length) return excluded;
    const rounds = await this.prisma.approvalInstance.findMany({ where: { businessId: { in: versionIds }, businessType: "contract_version", flowType: "contract.approve", status: "approved" } });
    for (const round of rounds) {
      if (contractRoundSubmissionSnapshot(round.frozenNodes)?.contractVersionId === round.businessId) excluded.add(round.businessId);
    }
    return excluded;
  }

  private async contractV2LifecycleWorkItems(userId: string, projectIds: string[], names: ReadonlyMap<string, string>) {
    const result: { pending: WorkItem[]; blocked: WorkItem[] } = { pending: [], blocked: [] };
    if (!projectIds.length) return result;
    const contracts = await this.prisma.contract.findMany({ where: { projectId: { in: projectIds }, voidedAt: null } });
    const byId = new Map(contracts.map(contract => [contract.id, contract]));
    const versions = (await this.prisma.contractVersion.findMany({ where: { contractId: { in: contracts.map(contract => contract.id) }, numericProtocolVersion: 2, status: { in: ["approved_pending_seal", "seal_approved_pending_archive"] } } })).filter(version => version.numericProtocolVersion === 2);
    if (!versions.length || !(await this.prisma.user.findUnique({ where: { id: userId } }))?.isActive) return result;
    const ownerNames = await this.applicantNamesById(contracts.map((contract) => contract.ownerUserId));
    for (const version of versions) {
      const contract = byId.get(version.contractId);
      if (!contract) continue;
      const task = await this.prisma.contractSealTask.findFirst({ where: { contractVersionId: version.id, status: { in: ["in_seal", "completed"] } }, orderBy: { createdAt: "desc" } });
      if (!task) continue;
      const round = await this.prisma.approvalInstance.findUnique({ where: { id: task.approvalInstanceId } });
      const snapshot = contractRoundSubmissionSnapshot(round?.frozenNodes);
      if (!round || round.status !== "approved" || round.businessType !== "contract_version" || round.flowType !== "contract.approve" || round.businessId !== version.id || !snapshot || snapshot.contractVersionId !== version.id || snapshot.documentContentRevision !== version.documentContentRevision || snapshot.documentContentFingerprint !== version.documentContentFingerprint || round.applicantUserId !== contract.ownerUserId || task.handlerUserId !== contract.ownerUserId) continue;
      const seal = version.status === "approved_pending_seal" && task.status === "in_seal";
      const archive = version.status === "seal_approved_pending_archive" && task.status === "completed" && task.completedAt && task.completedByUserId;
      const pendingV2Review = archive && typeof (this.prisma as unknown as { contractV2ArchiveReview?: { findFirst?: Prisma.TransactionClient["contractV2ArchiveReview"]["findFirst"] } }).contractV2ArchiveReview?.findFirst === "function"
        ? await this.prisma.contractV2ArchiveReview.findFirst({
            where: { contractVersionId: version.id, status: "pending_confirm" },
            orderBy: { createdAt: "desc" }
          })
        : null;
      const directorConfirm = Boolean(archive && pendingV2Review);
      const handlerArchive = Boolean(archive && !pendingV2Review && task.handlerUserId === userId);
      if (!seal && !directorConfirm && !handlerArchive) continue;
      const code = contract.code ?? contract.temporaryCode;
      if (!code) continue;
      let canSelfConfirmHandlerArchive = false;
      const hasCurrentRole = async (tx: Prisma.TransactionClient) => {
        if (seal) return hasActiveContractGlobalRole(tx, userId, "comprehensive_director");
        const access = await resolveGovernedFinalArchiveAccess(tx, {
          actorUserId: userId,
          projectId: contract.projectId,
          handlerUserId: task.handlerUserId,
          uploadedByUserId: directorConfirm ? pendingV2Review?.submittedByUserId : userId
        });
        if (directorConfirm) return access.canConfirm;
        canSelfConfirmHandlerArchive = access.canSelfConfirm;
        return access.canUpload;
      };
      const identity = snapshot.signingIdentity;
      const relationship = identity && typeof identity === "object" && "relationship" in identity ? identity.relationship : null;
      const external = isNonInsideContractSubject(version.signingSubjectType) || relationship === "outside" || relationship === "upward";
      const blocked = external ? await this.prisma.$transaction(async tx => {
        if (!await hasCurrentRole(tx)) return null;
        const readCurrentContract = async () => {
          const current = await tx.contract.findUnique({ where: { id: contract.id } });
          return current && !current.voidedAt && current.projectId === contract.projectId &&
            current.ownerUserId === contract.ownerUserId ? current : null;
        };
        const currentContract = await readCurrentContract();
        if (!currentContract) return null;
        const latest = await tx.contractVersion.findFirst({
          where: { contractId: contract.id, status: { not: "deleting" } }, orderBy: { versionNo: "desc" }
        });
        if (latest?.id !== version.id || latest.status !== version.status) return null;
        const lifecycle = await readContractV2LifecycleContext(tx, currentContract, latest, userId, false);
        // Readiness can change independently of the right to see this task.
        const project = await tx.project.findUnique({ where: { id: contract.projectId }, select: { isActive: true } });
        if (!project?.isActive || !await readCurrentContract() || !await hasCurrentRole(tx)) return null;
        if (lifecycle?.status !== "ready") return true;
        const expectedState = seal ? "pending_seal" : directorConfirm ? "pending_archive_confirm" : "pending_archive";
        if (lifecycle.approvalInstanceId !== round.id || lifecycle.sealTaskId !== task.id ||
          lifecycle.state !== expectedState) return null;
        const actionEnabled = seal
          ? lifecycle.sealAction.enabled
          : directorConfirm
            ? Boolean(lifecycle.confirmArchiveAction?.enabled)
            : Boolean(lifecycle.archiveAction.enabled || lifecycle.submitArchiveAction?.enabled);
        return !lifecycle.webWriteReleased || !actionEnabled;
      }) : await hasCurrentRole(this.prisma) ? false : null;
      if (blocked === null) continue;
      const queue = blocked ? result.blocked : result.pending;
      const itemTime = directorConfirm && pendingV2Review ? pendingV2Review.createdAt : version.updatedAt;
      queue.push({ id: `contract-v2-${seal ? "seal" : directorConfirm ? "archive-confirm" : "archive"}:${version.id}`, type: blocked ? "blocker" : "archive", actionGroup: blocked ? "other" : (seal ? "approval" : directorConfirm ? "review" : "supplement"), businessType: "contract_version", progressBusinessType: seal ? "contract_seal" : "contract_archive", businessId: version.id,
        title: contract.name, payerName: resolveContractPayerName(contract, version), payeeName: cleanOptionalText(contract.counterparty), projectName: names.get(contract.projectId) ?? "所属项目", businessCode: code,
        amountText: version.amountYuan === null ? "金额待确定" : `${version.amountYuan.toFixed(4)} 元`,
        currentNode: blocked
          ? (seal ? "盖章办理暂不可用" : "归档办理暂不可用")
          : (seal ? "确认已盖章" : directorConfirm ? "待合同主管确认归档" : canSelfConfirmHandlerArchive ? "归档双方签章原件" : "上传双方签章原件"),
        nextAction: blocked
          ? "查看合同详情并保留当前资料"
          : (seal ? "核对线下盖章完成后确认" : directorConfirm ? "核对双方签章原件并确认合同归档生效" : canSelfConfirmHandlerArchive ? "上传双方签章PDF后直接归档生效" : "上传双方签章PDF后提交合同部主管确认"),
        [workItemNoticeAt]: itemTime,
        stayedText: this.stayedText(itemTime), targetPath: `/合同管理/${encodeURIComponent(code)}`, tone: blocked || seal || directorConfirm ? "warning" : "primary",
        applicantName: ownerNames.get(contract.ownerUserId) ?? "经办人", canHandle: !blocked });
    }
    return result;
  }

  /** V1 / 既有治理版合同用章审批待办（ContractVersion.status = "approved_pending_seal" 且未完成/未进入 V2 盖章）。 */
  private async contractV1SealWorkItems(
    scopes: ProjectRoleScope[],
    projectNameById: ReadonlyMap<string, string>
  ): Promise<WorkItem[]> {
    const globalRoles = this.globalRoleKeysFromScopes(scopes);
    const hasGlobalDirector =
      !globalRoles.includes("super_admin") && globalRoles.includes("comprehensive_director");
    const sealProjectIds = scopes
      .filter((scope) => scope.roleKeys.includes("comprehensive_director"))
      .map((scope) => scope.projectId);
    if (
      !sealProjectIds.length ||
      typeof this.prisma.contract?.findMany !== "function" ||
      typeof this.prisma.contractVersion?.findMany !== "function"
    ) {
      return [];
    }
    const contracts = await this.prisma.contract.findMany({
      where: { projectId: { in: sealProjectIds }, voidedAt: null },
      select: { id: true, projectId: true, code: true, temporaryCode: true, name: true, counterparty: true, companyEntityName: true, ownerUserId: true }
    });
    if (!contracts.length) return [];
    const contractById = new Map(contracts.map((contract) => [contract.id, contract]));
    const versions = await this.prisma.contractVersion.findMany({
      where: {
        contractId: { in: contracts.map((contract) => contract.id) },
        status: "approved_pending_seal"
      },
      orderBy: { updatedAt: "desc" },
      select: {
        id: true,
        contractId: true,
        status: true,
        amountCents: true,
        numericProtocolVersion: true,
        signingSubjectType: true,
        companyEntityNameSnapshot: true,
        affiliateNameSnapshot: true,
        contractGovernanceVersion: true,
        updatedAt: true
      }
    });
    const pendingSealVersions = versions.filter((version) => version.status === "approved_pending_seal");
    if (!pendingSealVersions.length) return [];
    const v2Exclusions = await this.contractV2LegacySigningExclusions(pendingSealVersions);
    const tasks =
      typeof this.prisma.contractSealTask?.findMany === "function"
        ? await this.prisma.contractSealTask.findMany({
            where: {
              contractVersionId: { in: pendingSealVersions.map((version) => version.id) },
              status: { not: "cancelled" }
            },
            orderBy: { createdAt: "asc" },
            select: { id: true, contractVersionId: true, status: true, handlerUserId: true }
          })
        : [];
    const latestTaskByVersionId = new Map<string, (typeof tasks)[number]>();
    for (const task of tasks) {
      if (task.status === "cancelled") continue;
      latestTaskByVersionId.set(task.contractVersionId, task);
    }
    const eligible: Array<{
      version: (typeof pendingSealVersions)[number];
      contract: (typeof contracts)[number];
      applicantUserId: string | null;
    }> = [];
    for (const version of pendingSealVersions) {
      if (v2Exclusions.has(version.id)) continue;
      const contract = contractById.get(version.contractId);
      if (!contract) continue;
      const governed = version.contractGovernanceVersion === 1;
      const task = latestTaskByVersionId.get(version.id);
      if (governed) {
        if (!hasGlobalDirector || !task || task.status !== "pending_approval") continue;
      } else if (task && task.status !== "pending_approval") {
        continue;
      }
      eligible.push({
        version,
        contract,
        applicantUserId: task?.handlerUserId ?? contract.ownerUserId ?? null
      });
    }
    if (!eligible.length) return [];
    const applicantNames = await this.applicantNamesById(
      eligible.map((entry) => entry.applicantUserId)
    );
    return eligible.map(({ version, contract, applicantUserId }) => {
      const code = contract.code ?? contract.temporaryCode ?? contract.id;
      return {
        id: `contract-archive:${version.id}`,
        type: "archive" as const,
        actionGroup: "approval" as const,
        businessType: "contract_version",
        progressBusinessType: "contract_seal",
        businessId: version.id,
        businessCode: code,
        businessStatus: version.status,
        projectId: contract.projectId,
        projectName: projectNameById.get(contract.projectId) ?? contract.projectId,
        title: contract.name,
        payerName: resolveContractPayerName(contract, version),
        payeeName: cleanOptionalText(contract.counterparty),
        amountText: this.amountText(version.amountCents),
        currentNode: "待同意用章",
        [workItemNoticeAt]: version.updatedAt,
        stayedText: this.stayedText(version.updatedAt),
        nextAction: "核对合同用章申请并同意用章",
        targetPath: `/合同管理/${encodeURIComponent(code)}`,
        tone: "warning" as const,
        applicantName: (applicantUserId ? applicantNames.get(applicantUserId) : undefined) ?? "经办人",
        canHandle: true
      };
    });
  }

  private async startedCompanyTransferWorkItems(
    userId: string,
    projectNameById: ReadonlyMap<string, string>
  ): Promise<WorkItem[]> {
    if (typeof this.prisma.companyTransfer?.findMany !== "function") return [];
    const rows = await this.prisma.companyTransfer.findMany({
      where: { applicantUserId: userId, status: "submitted" },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        code: true,
        reason: true,
        status: true,
        amountCents: true,
        frozenParties: true,
        sourceProjectId: true,
        destinationProjectId: true,
        protocolVersion: true,
        approvalInstanceId: true,
        requiresParallelRepaymentApproval: true,
        createdAt: true
      }
    });
    const submitted = rows.filter((row) => row.status === "submitted");
    if (!submitted.length) return [];
    const applicantNames = await this.applicantNamesById([userId]);
    const applicantName = applicantNames.get(userId) ?? "经办人";
    return submitted.map((row) => {
      const pid = row.sourceProjectId ?? row.destinationProjectId;
      const itemTime = row.createdAt;
      const isRepayment = Boolean(row.requiresParallelRepaymentApproval);
      const isV2 = (row.protocolVersion ?? 1) === 2;
      const summaryTags = buildSummaryTags([
        isRepayment ? "代付归还" : "内部互转",
        pid ? null : "公司自有资金"
      ]);
      return {
        id: `company-transfer-started:${row.id}`,
        ...(row.approvalInstanceId
          ? {
              approvalInstanceId: row.approvalInstanceId,
              progressInstanceId: row.approvalInstanceId,
              [workItemApprovalInstanceId]: row.approvalInstanceId
            }
          : {}),
        type: "approval" as const,
        businessType: "company_transfer",
        businessTypeLabel: isRepayment ? "代付归还审批" : "公司互转审批",
        businessId: row.id,
        businessCode: row.code,
        businessStatus: row.status,
        projectId: pid ?? undefined,
        projectName: pid
          ? (projectNameById.get(pid) ?? "项目资金")
          : "公司自有资金",
        title: isRepayment
          ? `公司代付款归还审批：${row.reason || row.code}`
          : `公司互转审批：${row.reason || row.code}`,
        summary: cleanOptionalText(row.reason) ?? row.code,
        ...(summaryTags?.length ? { summaryTags } : {}),
        payerName: extractTransferPayerName(row.frozenParties),
        payeeName: extractTransferPayeeName(row.frozenParties),
        amountText: `${formatMoneyCentsAsPlainYuan(row.amountCents)} 元`,
        currentNode: row.requiresParallelRepaymentApproval ? "多人审批" : "董事长或总经理任一人审批",
        [workItemNoticeAt]: itemTime,
        stayedText: this.stayedText(itemTime),
        nextAction: "查看审批进度",
        targetPath: isV2
          ? `/公司互转台账?recordId=${encodeURIComponent(row.id)}`
          : `/公司互转台账?transferId=${encodeURIComponent(row.id)}`,
        tone: "primary" as const,
        applicantName,
        canHandle: false
      };
    });
  }

  private async contractArchiveWorkItems(
    projectIds: string[],
    statuses: string[],
    projectNameById: ReadonlyMap<string, string>,
    currentNode: string,
    nextAction: string,
    tone: WorkbenchCardTone,
    actorUserId?: string,
    limit: number | undefined = 30
  ): Promise<WorkItem[]> {
    if (!projectIds.length) {
      return [];
    }

    const contracts = await this.prisma.contract.findMany({
      where: { projectId: { in: projectIds }, voidedAt: null },
      select: { id: true, projectId: true, code: true, temporaryCode: true, name: true, counterparty: true, companyEntityName: true, ownerUserId: true }
    });
    const contractById = new Map(contracts.map((contract) => [contract.id, contract]));
    const versions = contracts.length
      ? await this.prisma.contractVersion.findMany({
          where: {
            contractId: { in: contracts.map((contract) => contract.id) },
            status: { in: statuses }
          },
          orderBy: { updatedAt: "desc" },
          ...(limit === undefined ? {} : { take: limit }),
          select: {
            id: true,
            contractId: true,
            amountCents: true, numericProtocolVersion: true, signingSubjectType: true,
            companyEntityNameSnapshot: true, affiliateNameSnapshot: true,
            updatedAt: true,
            contractGovernanceVersion: true
          }
        })
      : [];
    const v2Exclusions = await this.contractV2LegacySigningExclusions(versions);
    const governedPendingIds = versions
      .filter((version) =>
        version.contractGovernanceVersion === 1 &&
        statuses.includes("pending_archive_confirm")
      )
      .map((version) => version.id);
    const ownFinalVersionIds = new Set(
      actorUserId && governedPendingIds.length
        ? (await this.prisma.contractFormalFile?.findMany?.({
            where: {
              contractVersionId: { in: governedPendingIds },
              purpose: "mutually_signed_final",
              status: "active",
              uploadedByUserId: actorUserId
            },
            select: { contractVersionId: true }
          }) ?? []).map((item) => item.contractVersionId)
        : []
    );

    const applicantNames = await this.applicantNamesById(
      contracts.map((contract) => contract.ownerUserId)
    );
    const isConfirm = statuses.includes("pending_archive_confirm");

    return versions.flatMap((version) => {
      if (v2Exclusions.has(version.id)) return [];
      if (version.contractGovernanceVersion === 1 && statuses.includes("seal_approved_pending_archive")) {
        return [];
      }
      if (ownFinalVersionIds.has(version.id)) return [];
      const contract = contractById.get(version.contractId);
      if (!contract) {
        return [];
      }
      const code = contract.code ?? contract.temporaryCode ?? contract.id;
      return [
        {
          id: `contract-archive:${version.id}`,
          type: "archive",
          actionGroup: isConfirm ? "review" : "supplement",
          businessType: "contract_version",
          progressBusinessType: "contract_archive",
          businessId: version.id,
          projectId: contract.projectId,
          title: contract.name,
          summary: contract.name,
          payerName: resolveContractPayerName(contract, version),
          payeeName: cleanOptionalText(contract.counterparty),
          projectName: projectNameById.get(contract.projectId) ?? contract.projectId,
          businessCode: code,
          amountText: this.amountText(version.amountCents),
          currentNode,
          [workItemNoticeAt]: version.updatedAt,
          submittedAt: toIsoDate(version.updatedAt),
          stayedText: this.stayedText(version.updatedAt),
          nextAction,
          targetPath: `/合同管理/${encodeURIComponent(code)}`,
          tone,
          applicantName: (contract.ownerUserId ? applicantNames.get(contract.ownerUserId) : undefined) ?? "经办人",
          handlerName: (contract.ownerUserId ? applicantNames.get(contract.ownerUserId) : undefined) ?? "经办人",
          canHandle: true
        }
      ];
    });
  }

  private async contractSealFinalUploadWorkItems(
    userId: string,
    projectNameById: ReadonlyMap<string, string>,
    limit: number | undefined = 30
  ): Promise<WorkItem[]> {
    const tasks = await this.prisma.contractSealTask?.findMany({
      where: { handlerUserId: userId, status: "completed" },
      orderBy: { updatedAt: "desc" },
      ...(limit === undefined ? {} : { take: limit })
    }) ?? [];
    if (!tasks.length) return [];
    const versions = await this.prisma.contractVersion.findMany({
      where: {
        id: { in: tasks.map((item) => item.contractVersionId) },
        status: "seal_approved_pending_archive"
      },
      select: { id: true, contractId: true, status: true, amountCents: true, numericProtocolVersion: true, signingSubjectType: true, updatedAt: true }
    });
    const v2Exclusions = await this.contractV2LegacySigningExclusions(versions);
    const contracts = versions.length ? await this.prisma.contract.findMany({
      where: {
        id: { in: [...new Set(versions.map((item) => item.contractId))] }
      },
      select: { id: true, projectId: true, code: true, temporaryCode: true, name: true, counterparty: true, companyEntityName: true }
    }) : [];
    const contractById = new Map(contracts.map((item) => [item.id, item]));
    return versions.flatMap((version) => {
      if (v2Exclusions.has(version.id)) return [];
      const contract = contractById.get(version.contractId);
      if (!contract) return [];
      const code = contract.code ?? contract.temporaryCode ?? contract.id;
      if (version.status !== "seal_approved_pending_archive") return [];
      return [{
        id: `contract-seal-handler:${version.id}`,
        type: "archive" as const,
        businessType: "contract_version",
        businessId: version.id,
        title: contract.name,
        payerName: cleanOptionalText(contract.companyEntityName),
        payeeName: cleanOptionalText(contract.counterparty),
        projectName: projectNameById.get(contract.projectId) ?? contract.projectId,
        businessCode: code,
        amountText: this.amountText(version.amountCents),
        currentNode: "上传双方最终版",
        [workItemNoticeAt]: version.updatedAt,
        stayedText: this.stayedText(version.updatedAt),
        nextAction: "上传双方最终签署 PDF",
        targetPath: `/合同管理/${encodeURIComponent(code)}`,
        tone: "primary" as const
      }];
    });
  }

  private async contractFinalUploadSubstituteWorkItems(
    userId: string,
    visibleProjectIds: string[],
    projectNameById: ReadonlyMap<string, string>
  ): Promise<WorkItem[]> {
    if (!visibleProjectIds.length) return [];
    const directorPosition = await this.prisma.position?.findUnique?.({
      where: { key: "contract_director" },
      select: { id: true }
    });
    if (!directorPosition) return [];
    const assignments = await this.prisma.userPosition?.findMany?.({
      where: { projectId: null, positionId: directorPosition.id },
      select: { userId: true }
    }) ?? [];
    const activeDirectors = assignments.length ? await this.prisma.user?.findMany?.({
      where: { id: { in: assignments.map((item) => item.userId) }, isActive: true },
      select: { id: true }
    }) ?? [] : [];
    if (activeDirectors.length !== 1) return [];
    const memberships = await this.prisma.projectMember?.findMany?.({
      where: {
        userId,
        projectId: { in: visibleProjectIds },
        positionKey: "contract_staff"
      },
      select: { projectId: true }
    }) ?? [];
    const staffProjectIds = memberships.map((item) => item.projectId);
    if (!staffProjectIds.length) return [];
    const tasks = await this.prisma.contractSealTask?.findMany?.({
      where: { handlerUserId: activeDirectors[0].id, status: "completed" },
      select: { contractVersionId: true }
    }) ?? [];
    if (!tasks.length) return [];
    const versions = await this.prisma.contractVersion.findMany({
      where: {
        id: { in: tasks.map((item) => item.contractVersionId) },
        contractGovernanceVersion: 1,
        status: "seal_approved_pending_archive"
      },
      select: { id: true, contractId: true, amountCents: true, numericProtocolVersion: true, signingSubjectType: true, updatedAt: true }
    });
    const v2Exclusions = await this.contractV2LegacySigningExclusions(versions);
    const contracts = versions.length ? await this.prisma.contract.findMany({
      where: {
        id: { in: [...new Set(versions.map((item) => item.contractId))] },
        projectId: { in: staffProjectIds }
      },
      select: { id: true, projectId: true, code: true, temporaryCode: true, name: true, counterparty: true, companyEntityName: true }
    }) : [];
    const contractById = new Map(contracts.map((item) => [item.id, item]));
    return versions.flatMap((version) => {
      if (v2Exclusions.has(version.id)) return [];
      const contract = contractById.get(version.contractId);
      if (!contract) return [];
      const code = contract.code ?? contract.temporaryCode ?? contract.id;
      return [{
        id: `contract-final-substitute:${version.id}`,
        type: "archive" as const,
        businessType: "contract_version",
        businessId: version.id,
        title: contract.name,
        payerName: cleanOptionalText(contract.companyEntityName),
        payeeName: cleanOptionalText(contract.counterparty),
        projectName: projectNameById.get(contract.projectId) ?? contract.projectId,
        businessCode: code,
        amountText: this.amountText(version.amountCents),
        currentNode: "上传双方最终版",
        [workItemNoticeAt]: version.updatedAt,
        stayedText: this.stayedText(version.updatedAt),
        nextAction: "代唯一合同主管上传双方最终签署 PDF",
        targetPath: `/合同管理/${encodeURIComponent(code)}`,
        tone: "primary" as const
      }];
    });
  }

  private async settlementArchiveWorkItems(
    projectIds: string[],
    statuses: string[],
    projectNameById: ReadonlyMap<string, string>,
    currentNode: string,
    nextAction: string,
    tone: WorkbenchCardTone,
    governanceMode?: "governed" | "legacy",
    unbounded = false
  ): Promise<WorkItem[]> {
    if (!projectIds.length) {
      return [];
    }

    const settlements = await this.prisma.settlement.findMany({
      where: {
        projectId: { in: projectIds },
        status: { in: statuses },
        ...(governanceMode === "governed"
          ? { governanceVersion: 1 }
          : governanceMode === "legacy"
            ? { governanceVersion: null }
            : {})
      },
      orderBy: { updatedAt: "desc" },
      ...(unbounded ? {} : { take: 30 }),
      select: {
        id: true,
        projectId: true,
        contractId: true,
        code: true,
        periodLabel: true,
        amountCents: true,
        governanceVersion: true,
        preparedByUserId: true,
        updatedAt: true
      }
    });
    const contracts = settlements.length
      ? await this.prisma.contract.findMany({
          where: { id: { in: [...new Set(settlements.map((settlement) => settlement.contractId))] } },
          select: { id: true, name: true, counterparty: true, companyEntityName: true }
        })
      : [];
    const contractById = new Map(contracts.map((contract) => [contract.id, contract]));
    const applicantNames = await this.applicantNamesById(
      settlements.map((settlement) => settlement.preparedByUserId)
    );
    const isConfirm =
      statuses.includes("pending_archive_confirm") || statuses.includes("archive_pending");

    return settlements.map((settlement) => {
      const contract = contractById.get(settlement.contractId);
      const handlerName = (settlement.preparedByUserId ? applicantNames.get(settlement.preparedByUserId) : undefined) ?? "经办人";
      return {
        id: `settlement-archive:${settlement.id}`,
        type: "archive",
        actionGroup: isConfirm ? "review" : "supplement",
        projectId: settlement.projectId,
        title: contract?.name ?? `结算 ${settlement.periodLabel}`,
        summary: [cleanOptionalText(contract?.name), cleanOptionalText(settlement.periodLabel)].filter(Boolean).join(" · ") || `结算 ${settlement.periodLabel}`,
        payerName: cleanOptionalText(contract?.companyEntityName),
        payeeName: cleanOptionalText(contract?.counterparty),
        projectName: projectNameById.get(settlement.projectId) ?? settlement.projectId,
        businessCode: settlement.code,
        businessType: "settlement",
        progressBusinessType: "settlement_archive",
        businessId: settlement.id,
        amountText: this.amountText(settlement.amountCents),
        currentNode,
        [workItemNoticeAt]: settlement.updatedAt,
        submittedAt: toIsoDate(settlement.updatedAt),
        stayedText: this.stayedText(settlement.updatedAt),
        nextAction,
        targetPath: `/结算管理/${encodeURIComponent(settlement.code)}`,
        tone,
        applicantName: handlerName,
        handlerName,
        canHandle: true
      };
    });
  }

  private async failedSettlementGenerationWorkItems(
    projectIds: string[],
    projectNameById: ReadonlyMap<string, string>,
    unbounded = false
  ): Promise<WorkItem[]> {
    if (!projectIds.length || !this.prisma.settlementSignedDocumentGenerationClaim) {
      return [];
    }
    // Restrict the parent business rows first; claim facts are only read for visible settlements.
    const settlements = await this.prisma.settlement.findMany({
      where: {
        projectId: { in: projectIds },
        governanceVersion: 1,
        status: "pending_generation"
      },
      orderBy: { updatedAt: "desc" },
      ...(unbounded ? {} : { take: 30 }),
      select: {
        id: true,
        projectId: true,
        contractId: true,
        code: true,
        periodLabel: true,
        amountCents: true,
        updatedAt: true
      }
    });
    if (!settlements.length) return [];
    const generationClaims = await this.prisma.settlementSignedDocumentGenerationClaim.findMany({
      where: {
        settlementId: { in: settlements.map((settlement) => settlement.id) }
      },
      select: {
        settlementId: true,
        status: true,
        claimedAt: true,
        uploadedFileId: true,
        safeFailureCode: true
      }
    });
    const claimBySettlementId = new Map(
      generationClaims.map((claim) => [claim.settlementId, claim])
    );
    const staleBefore = Date.now() - 5 * 60 * 1000;
    const failedSettlementIds = new Set(
      settlements
        .filter((settlement) => {
          const claim = claimBySettlementId.get(settlement.id);
          if (!claim) return true;
          if (claim.safeFailureCode) return true;
          if (claim.uploadedFileId && claim.status !== "completed") return true;
          return claim.status === "pending" && claim.claimedAt.getTime() < staleBefore;
        })
        .map((settlement) => settlement.id)
    );
    if (!failedSettlementIds.size) return [];
    const contracts = await this.prisma.contract.findMany({
      where: {
        id: {
          in: [
            ...new Set(
              settlements
                .filter((settlement) => failedSettlementIds.has(settlement.id))
                .map((settlement) => settlement.contractId)
            )
          ]
        }
      },
      select: { id: true, name: true, counterparty: true, companyEntityName: true }
    });
    const contractById = new Map(contracts.map((contract) => [contract.id, contract]));
    return settlements
      .filter((settlement) => failedSettlementIds.has(settlement.id))
      .map((settlement) => {
        const contract = contractById.get(settlement.contractId);
        return {
          id: `settlement-generation-retry:${settlement.id}`,
          type: "archive" as const,
          actionGroup: "supplement" as const,
          title: contract?.name ?? `结算 ${settlement.periodLabel}`,
          payerName: cleanOptionalText(contract?.companyEntityName),
          payeeName: cleanOptionalText(contract?.counterparty),
          projectName: projectNameById.get(settlement.projectId) ?? settlement.projectId,
          businessCode: settlement.code,
          businessType: "settlement",
          progressBusinessType: "settlement_archive",
          businessId: settlement.id,
          amountText: this.amountText(settlement.amountCents),
          currentNode: "最终结算文件生成失败",
          [workItemNoticeAt]: settlement.updatedAt,
          stayedText: this.stayedText(settlement.updatedAt),
          nextAction: "重试生成结算签名合成件",
          targetPath: `/结算管理/${encodeURIComponent(settlement.code)}`,
          tone: "danger" as const
        };
      });
  }

  private async attachIndependentApprovalReminders(userId: string, pending: WorkItem[], evaluatedAt: Date): Promise<WorkItem[]> {
    const reminders = await this.independentApprovals?.recentPendingReminders(userId, evaluatedAt) ?? [];
    const supplemental: WorkItem[] = [];
    for (const reminder of reminders) {
      const item = pending.find(candidate => {
        const candidateBusinessId = candidate.progressBusinessId ?? candidate.businessId;
        if (candidateBusinessId !== reminder.businessId) return false;
        const resolvedKind = resolveWorkItemIndependentProgressKind(candidate);
        return (
          candidate.businessType === reminder.kind
          || candidate.progressBusinessType === reminder.kind
          || resolvedKind === reminder.kind
          || (reminder.kind === "settlement_archive" && candidate.id === `settlement-archive:${reminder.businessId}`)
          || (reminder.kind === "contract_archive" && candidate.businessType === "contract_version" &&
            candidate.id === `contract-archive:${reminder.businessId}` && candidate.currentNode === "确认合同归档")
          || (reminder.kind === "contract_seal" && candidate.businessType === "contract_version" &&
            candidate.id === `contract-archive:${reminder.businessId}` && ["待同意用章", "待确认用章"].includes(candidate.currentNode))
        );
      });
      const latestInApp =
        reminder.channel === "in_app"
          ? {
              id: reminder.reminderId,
              actorName: reminder.actorName || "同事",
              remindedAt: reminder.remindedAt.toISOString(),
              note: reminder.note ?? null
            }
          : undefined;
      if (item) {
        item.reminderId = reminder.reminderId;
        if (latestInApp && (!item.latestInAppReminder || reminder.remindedAt.getTime() >= Date.parse(item.latestInAppReminder.remindedAt))) {
          item.latestInAppReminder = latestInApp;
        }
        if (!item[workItemNoticeAt] || reminder.remindedAt > item[workItemNoticeAt]) item[workItemNoticeAt] = reminder.remindedAt;
      } else {
        supplemental.push({
          id: `independent-notice:${reminder.id}`, type: "approval", businessType: reminder.kind, businessId: reminder.businessId,
          reminderId: reminder.reminderId,
          ...(latestInApp ? { latestInAppReminder: latestInApp } : {}),
          title: reminder.title, projectName: reminder.projectName, businessCode: reminder.businessCode,
          currentNode: reminder.currentNodeName, amountText: "", stayedText: "", nextAction: "查看审核进度",
          [workItemNoticeAt]: reminder.remindedAt,
          targetPath: `/审批中心?review=${encodeURIComponent(reminder.id)}`, tone: "warning"
        });
      }
    }
    return supplemental;
  }

  private async attachActiveApprovalReminders(userId: string, pending: WorkItem[], evaluatedAt: Date) {
    if (typeof this.prisma?.approvalActionLog?.findMany !== "function") return;
    const targets = pending.flatMap<{ item: WorkItem; instanceId: string; dutyIndexes?: number[] }>(item => {
      const general = /^general-request-duty:([^:]+):(\d+)$/.exec(item.id);
      if (general) return [{ item, instanceId: general[1], dutyIndexes: [Number(general[2])] }];
      const principalReturn = /^principal-return-review:([^:]+):(\d+)$/.exec(item.id);
      if (principalReturn) return [{ item, instanceId: principalReturn[1], dutyIndexes: [Number(principalReturn[2])] }];
      const fundReview = /^fund-review:([^:]+)$/.exec(item.id);
      if (fundReview) return [{ item, instanceId: fundReview[1] }];
      if (item[workItemApprovalInstanceId]) {
        return [{
          item,
          instanceId: item[workItemApprovalInstanceId],
          dutyIndexes: typeof item.nodeIndex === "number" ? [item.nodeIndex] : undefined
        }];
      }
      return item.id.startsWith("approval:") ? [{
        item, instanceId: item.id.slice("approval:".length), dutyIndexes: item[workItemExpenseDutyIndexes]
      }] : [];
    });
    if (!targets.length) return;
    const reminders = await this.prisma.approvalActionLog.findMany({
      where: {
        approvalInstanceId: { in: [...new Set(targets.map(target => target.instanceId))] },
        action: "remind",
        createdAt: { gte: new Date(evaluatedAt.getTime() - 24 * 60 * 60 * 1000) },
        AND: [
          {
            OR: [
              { metadata: { path: ["kind"], equals: "sms_request" } },
              { metadata: { path: ["kind"], equals: "in_app_request" } }
            ]
          },
          { metadata: { path: ["recipientIds"], array_contains: [userId] } }
        ]
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true, approvalInstanceId: true, actorUserId: true, comment: true, metadata: true, createdAt: true }
    });
    const matchesTarget = (
      row: (typeof reminders)[number],
      instanceId: string,
      itemDutyIndexes?: number[]
    ) => {
      if (row.approvalInstanceId !== instanceId || !row.metadata || typeof row.metadata !== "object" || Array.isArray(row.metadata)) return false;
      const { kind, recipientIds, dutyIndexes, reimbursementDutiesByRecipient } = row.metadata;
      if ((kind !== "sms_request" && kind !== "in_app_request") || !Array.isArray(recipientIds) || !recipientIds.includes(userId)) return false;
      if (!itemDutyIndexes) return true;
      const recipientDuties = reimbursementDutiesByRecipient && typeof reimbursementDutiesByRecipient === "object" &&
        !Array.isArray(reimbursementDutiesByRecipient) ? reimbursementDutiesByRecipient[userId] : dutyIndexes;
      return Array.isArray(recipientDuties) && itemDutyIndexes.some(index => recipientDuties.includes(index));
    };
    const matchedInAppActorIds = new Set<string>();
    const matchedByTarget = targets.map(target => {
      const reminder = reminders.find(row => matchesTarget(row, target.instanceId, target.dutyIndexes));
      const inAppReminder = reminders.find(row => {
        if (!matchesTarget(row, target.instanceId, target.dutyIndexes)) return false;
        return row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata) && row.metadata.kind === "in_app_request";
      });
      if (inAppReminder?.actorUserId) matchedInAppActorIds.add(inAppReminder.actorUserId);
      return { ...target, reminder, inAppReminder };
    });
    const actorNameById = new Map<string, string>();
    if (matchedInAppActorIds.size && typeof this.prisma?.user?.findMany === "function") {
      const actors = await this.prisma.user.findMany({
        where: { id: { in: [...matchedInAppActorIds] } },
        select: { id: true, name: true }
      });
      for (const actor of actors) {
        if (actor.name?.trim()) actorNameById.set(actor.id, actor.name.trim());
      }
    }
    for (const { item, reminder, inAppReminder } of matchedByTarget) {
      if (reminder && (!item.reminderId || !item[workItemNoticeAt] || reminder.createdAt >= item[workItemNoticeAt])) {
        item.reminderId = reminder.id;
        if (!item[workItemNoticeAt] || reminder.createdAt > item[workItemNoticeAt]) item[workItemNoticeAt] = reminder.createdAt;
      }
      if (inAppReminder) {
        const meta = inAppReminder.metadata && typeof inAppReminder.metadata === "object" && !Array.isArray(inAppReminder.metadata)
          ? inAppReminder.metadata
          : {};
        const rawNote = typeof meta.note === "string" ? meta.note : typeof inAppReminder.comment === "string" ? inAppReminder.comment : "";
        const note = rawNote.trim() || null;
        if (!item.latestInAppReminder || inAppReminder.createdAt.getTime() >= Date.parse(item.latestInAppReminder.remindedAt)) {
          item.latestInAppReminder = {
            id: inAppReminder.id,
            actorName: (inAppReminder.actorUserId ? actorNameById.get(inAppReminder.actorUserId) : null) ?? "同事",
            remindedAt: inAppReminder.createdAt.toISOString(),
            note
          };
        }
      }
    }
  }

  private async approvalWorkItems(
    scopes: ProjectRoleScope[],
    userId: string,
    mode: "pending" | "started" | "delegated",
    evaluatedAt: Date,
    scope?: "contract",
    preloadedActiveInstances?: Promise<ApprovalInstanceForWorkItem[]>
  ): Promise<WorkItem[]> {
    const instances =
      mode === "pending" && scope !== "contract" && preloadedActiveInstances
        ? await preloadedActiveInstances
        : ((await this.prisma.approvalInstance.findMany({
            where: {
              ...(scope === "contract" ? { businessType: { in: ["contract_version", "contract_work_completion", "external_contract_application"] }, status: "in_progress" } : this.activeApprovalWhere()),
              ...(mode === "started" ? { applicantUserId: userId } : {})
            },
            orderBy: { updatedAt: "desc" }
          })) as ApprovalInstanceForWorkItem[]);
    const globalRoleKeys = this.globalRoleKeysFromScopes(scopes);
    const effectiveGlobalRoleKeys = resolveEffectiveRoleKeys(globalRoleKeys, []);
    const roleKeysByProject = new Map(scopes.map((scope) => [scope.projectId, scope.roleKeys]));
    const details = await this.approvalBusinessDetails(instances);
    const applicantNames = await this.applicantNamesById(instances.map(instance => instance.applicantUserId));
    const items: WorkItem[] = [];
    const approvalEntries: Array<{
      instance: ApprovalInstanceForWorkItem;
      projectId: string | null;
      item: WorkItem;
    }> = [];
    const expenseActors = new Map<string | null, Promise<ApprovalActorRoleScopes | null>>();
    const delegatorCache: DelegatorTodoCache = { roleKeysByKey: new Map(), roleScopesByKey: new Map() };

    for (const instance of instances) {
      const detail = details.get(`${instance.businessType}:${instance.businessId}`);
      if (detail?.requestProtocolVersion === 2) continue;
      if (mode !== "started" && (detail?.historicalEmployeeLoan || isLegacySettlementApproval(instance))) continue;
      const expenseApproval = detail?.expenseApproval;
      let expenseDuties: number[] | undefined;
      if (detail && expenseApproval) {
        if (mode === "delegated" || !this.isCurrentExpenseRound(instance, expenseApproval)) continue;
        expenseDuties = mode === "pending" ? await this.expenseDutyIndexes(instance, detail.projectId, userId, expenseActors)
          : activeApprovalNodeIndexes(instance.frozenNodes, instance.currentNodeIndex);
        if (expenseDuties.length === 0) continue;
      }
      const currentContractDuty = mode === "pending" && detail?.contractApprovalVersion !== undefined;
      const currentContractTodo = currentContractDuty ? await this.currentContractApprovalTodo(instance, detail, userId) : null;
      const currentContractNode = currentContractTodo?.node ?? null;
      if (currentContractDuty && !currentContractNode) continue;
      const roleKeys = detail?.projectId
        ? (roleKeysByProject.get(detail.projectId) ?? [])
        : effectiveGlobalRoleKeys;
      const actorRoleScopes = this.actorRoleScopesForProject(scopes, detail?.projectId);
      const supportsIndirect = this.supportsIndirectApproval(instance.businessType);
      const isParallelRound = isParallelApprovalRound(instance.frozenNodes);
      const parallelMultiDutyTypes = [
        "external_contract_application",
        "temporary_contract_advance",
        "temporary_contract_advance_expense_conversion",
        "project_expense_request",
        "payment_request",
        "project_fund_plan",
        "fund_execution_case",
        "project_financing_quota",
        "project_settlement_exception_quota",
        "outbound_loan",
        "outbound_loan_write_off"
      ];
      const parallelDirectDutyEntries =
        mode === "pending" &&
        parallelMultiDutyTypes.includes(instance.businessType) &&
        isParallelRound
          ? activeApprovalNodeIndexes(instance.frozenNodes, instance.currentNodeIndex)
              .map((idx) => ({ idx, node: (instance.frozenNodes as ApprovalNode[])[idx] }))
              .filter((entry): entry is { idx: number; node: ApprovalNode } =>
                Boolean(
                  entry.node &&
                  (supportsIndirect
                    ? this.canActOnApprovalNode(entry.node, roleKeys, userId, actorRoleScopes)
                    : this.hasDirectRoleTodo(entry.node, roleKeys)) &&
                  this.canShowApplicantApprovalTodo(
                    instance,
                    entry.node,
                    roleKeys,
                    userId,
                    actorRoleScopes,
                    detail,
                    entry.idx
                  )
                )
              )
          : undefined;
      const parallelExternalDutyNodes = parallelDirectDutyEntries?.map((entry) => entry.node);
      const firstActiveStartedIndex =
        mode === "started" && isParallelRound
          ? activeApprovalNodeIndexes(instance.frozenNodes, instance.currentNodeIndex)[0]
          : undefined;
      const startedParallelNode =
        firstActiveStartedIndex !== undefined && Array.isArray(instance.frozenNodes)
          ? (instance.frozenNodes[firstActiveStartedIndex] as ApprovalNode)
          : null;
      const scopedDelegateNode = detail ? await this.scopedSpotDelegateNode(instance, detail.projectId ?? undefined, userId) : null;
      const scopedContractNode = detail ? await this.scopedContractDutyNode(instance, detail.projectId ?? undefined, userId, evaluatedAt, delegatorCache) : null;
      const directCurrentEntry = this.currentApprovalNodeWithIndex(
        instance.frozenNodes,
        instance.currentNodeIndex,
        roleKeys,
        userId,
        supportsIndirect,
        actorRoleScopes
      );
      const allowDelegationForInstance =
        mode !== "started" &&
        supportsIndirect &&
        (instance.applicantUserId !== userId || instance.businessType === "fund_execution_case");
      const parallelDelegatedNode =
        detail &&
        allowDelegationForInstance &&
        isParallelRound &&
        !currentContractNode &&
        !(parallelExternalDutyNodes && parallelExternalDutyNodes.length > 0) &&
        !directCurrentEntry &&
        !scopedDelegateNode &&
        !scopedContractNode
          ? await this.findParallelDelegatedApprovalNode(
              instance,
              detail.projectId ?? "",
              userId,
              evaluatedAt,
              delegatorCache
            )
          : null;
      const delegatedNode = scopedDelegateNode ?? scopedContractNode ?? parallelDelegatedNode;
      const node = currentContractNode ?? (expenseDuties && Array.isArray(instance.frozenNodes)
        ? instance.frozenNodes[expenseDuties[0]] as ApprovalNode
        : (parallelExternalDutyNodes?.[0]
          ?? directCurrentEntry?.node
          ?? delegatedNode
          ?? startedParallelNode));
      const resolvedNodeIndex =
        currentContractTodo?.index ??
        expenseDuties?.[0] ??
        parallelDirectDutyEntries?.[0]?.idx ??
        directCurrentEntry?.index ??
        instance.currentNodeIndex;
      if (!detail || !node) {
        continue;
      }
      const hasRoleTodo = currentContractDuty || (expenseApproval ? mode === "pending" : ["general_procurement", "expense_claim"].includes(instance.businessType)
        ? await this.canActOnProcurementNode(node, userId, detail.projectId)
        : supportsIndirect ? this.canActOnApprovalNode(node, roleKeys, userId, actorRoleScopes) : this.hasDirectRoleTodo(node, roleKeys));
      const hasDirectTodo =
        hasRoleTodo &&
        (currentContractDuty || Boolean(expenseApproval) || this.canShowApplicantApprovalTodo(
          instance,
          node,
          roleKeys,
          userId,
          actorRoleScopes,
          detail,
          resolvedNodeIndex
        ));
      const hasDelegatedTodo = Boolean(delegatedNode) || (
        !allowDelegationForInstance || hasDirectTodo
          ? false
          : await this.hasDelegatedApprovalTodo(userId, detail.projectId ?? "", node, evaluatedAt, delegatorCache, instance));
      if (mode === "pending" && !hasDirectTodo && !hasDelegatedTodo) {
        continue;
      }
      if (mode === "delegated" && !this.hasAssignmentTodo(node, userId) && !hasDelegatedTodo) {
        continue;
      }
      if (mode === "delegated" && !supportsIndirect && !delegatedNode) {
        continue;
      }

      const instanceApplicantName = applicantNames.get(instance.applicantUserId);
      const resolvedApplicantName = cleanOptionalText(detail.applicantName) ?? instanceApplicantName;
      const resolvedHandlerName =
        cleanOptionalText(detail.handlerName) ??
        instanceApplicantName ??
        resolvedApplicantName ??
        null;
      const currentNodeLabel = expenseDuties && Array.isArray(instance.frozenNodes)
        ? expenseDuties.map(index => this.approvalNodeName((instance.frozenNodes as ApprovalNode[])[index])).join("、")
        : mode === "started" && isParallelRound
          ? "多人审批"
          : parallelExternalDutyNodes && parallelExternalDutyNodes.length > 0
            ? parallelExternalDutyNodes.map((dutyNode) => this.approvalNodeName(dutyNode)).join("、")
            : this.approvalNodeName(node);
      const dutyIndexesPart = expenseDuties?.length
        ? expenseDuties.join(",")
        : parallelDirectDutyEntries?.length
          ? parallelDirectDutyEntries.map((entry) => entry.idx).join(",")
          : String(resolvedNodeIndex);
      const approvedStepCount = countApprovedDutySteps(instance.frozenNodes);
      const detailSummaryTags = detail.summaryTags?.length ? buildSummaryTags(detail.summaryTags) : undefined;
      const detailPurchaserName = cleanOptionalText(detail.purchaserName);
      const detailBusinessTypeLabel = cleanOptionalText(detail.businessTypeLabel);
      const workItem: WorkItem = {
        id: `approval:${instance.id}`,
        ...(mode === "started"
          ? {
              approvalInstanceId: instance.id,
              progressInstanceId: instance.id,
              [workItemApprovalInstanceId]: instance.id,
              [workItemApprovalInstance]: instance
            }
          : {}),
        type: "approval",
        title: detail.title,
        summary: cleanOptionalText(detail.summary) ?? deriveSummaryFromTitle(detail.title),
        ...(detailSummaryTags?.length ? { summaryTags: detailSummaryTags } : {}),
        ...(detailBusinessTypeLabel ? { businessTypeLabel: detailBusinessTypeLabel } : {}),
        submittedAt: detail.submittedAt ?? toIsoDate(instance.createdAt ?? instance.updatedAt),
        payerName: cleanOptionalText(detail.payerName),
        payeeName: cleanOptionalText(detail.payeeName),
        ...(detailPurchaserName ? { purchaserName: detailPurchaserName } : {}),
        projectName: detail.projectName,
        projectId: detail.projectId ?? undefined,
        businessCode: detail.businessCode,
        businessType: instance.businessType,
        businessId: instance.businessId,
        amountText: detail.amountCents == null ? "预计金额待明确" : this.amountText(detail.amountCents),
        currentNode: currentNodeLabel,
        dutyStepKey: `${instance.id}:${instance.currentNodeIndex}:${dutyIndexesPart}:${currentNodeLabel}:${approvedStepCount}:${instance.status}`,
        ...(Number.isInteger(resolvedNodeIndex) ? { nodeIndex: resolvedNodeIndex } : {}),
        ...(mode === "pending" && expenseDuties ? { [workItemExpenseDutyIndexes]: expenseDuties } : {}),
        [workItemNoticeAt]: instance.updatedAt,
        stayedText: this.stayedText(instance.updatedAt),
        nextAction: mode === "started" ? "查看审批进度" : "处理当前审批",
        targetPath: detail.targetPath,
        tone: mode === "started" ? "primary" : "warning",
        applicantName: resolvedApplicantName,
        handlerName: resolvedHandlerName,
        businessStatus: instance.status,
        overdue: isApprovalOverdue(instance.updatedAt, evaluatedAt),
        canHandle: mode !== "started",
        parallelCompletion: this.parallelCompletion(instance.frozenNodes)
      };
      items.push(workItem);
      approvalEntries.push({
        instance,
        projectId: detail.projectId ?? null,
        item: workItem
      });
    }

    if (approvalEntries.length && scope !== "contract") {
      const pendingHandlersByInstance = await resolvePendingHandlersForInstances(
        this.prisma,
        approvalEntries.map(({ instance, projectId }) => ({
          id: instance.id,
          businessId: instance.businessId,
          businessType: instance.businessType,
          projectId,
          applicantUserId: instance.applicantUserId ?? null,
          status: instance.status,
          currentNodeIndex: instance.currentNodeIndex,
          frozenNodes: instance.frozenNodes
        })),
        { prioritizeUserId: userId }
      );
      for (const { instance, item } of approvalEntries) {
        const resolved = pendingHandlersByInstance.get(instance.id);
        if (!resolved) continue;
        item.currentHandlerNames = resolved.currentHandlerNames;
        item.currentHandlerMode = resolved.currentHandlerMode;
        item.currentHandlerSubtitle = resolved.currentHandlerSubtitle;
      }
    }

    if (scope !== "contract") {
      const [generalItems, fundReviewItems, principalReturnItems] = await Promise.all([
        generalRequestWorkItems(this.prisma as Prisma.TransactionClient, new ProjectVisibilityService(this.prisma), userId, mode),
        fundReviewWorkItems(this.prisma, userId, mode),
        principalReturnWorkItems(this.prisma, userId, mode)
      ]);
      items.push(...generalItems, ...fundReviewItems, ...principalReturnItems);
    }
    return items;
  }

  /**
   * 采集当前用户在全站串联正式审批（含综合采购 V2、公司互转、垫资本金归还）及多步独立复核中的「即将到我」清单。
   * 复用已拉取的活跃 ApprovalInstance[]，严禁写入 pending / pendingApproval / navBadgeCounts。
   */
  private async upcomingApprovalWorkItems(
    scopes: ProjectRoleScope[],
    userId: string,
    projectNameById: ReadonlyMap<string, string>,
    evaluatedAt: Date,
    preloadedActiveInstances: Promise<ApprovalInstanceForWorkItem[]>
  ): Promise<WorkItem[]> {
    const globalRoleKeys = this.globalRoleKeysFromScopes(scopes);
    if (globalRoleKeys.includes("super_admin")) return [];

    const effectiveGlobalRoleKeys = resolveEffectiveRoleKeys(globalRoleKeys, []);
    const roleKeysByProject = new Map(scopes.map((scope) => [scope.projectId, scope.roleKeys]));
    const visibleProjectIds = new Set(scopes.map((scope) => scope.projectId));

    const [baseInstances, extraInstances, independentItems] = await Promise.all([
      preloadedActiveInstances,
      typeof this.prisma.approvalInstance?.findMany === "function"
        ? (this.prisma.approvalInstance.findMany({
            where: {
              status: { in: ["in_progress", "approval_pending"] },
              businessType: { in: ["company_transfer", "registered_principal_return"] }
            },
            orderBy: { updatedAt: "desc" }
          }) as Promise<ApprovalInstanceForWorkItem[]>)
        : Promise.resolve([] as ApprovalInstanceForWorkItem[]),
      independentUpcomingApprovalWorkItems({
        prisma: this.prisma,
        userId,
        scopes,
        globalRoleKeys,
        projectNameById,
        evaluatedAt
      })
    ]);

    const seenInstanceIds = new Set<string>();
    const serialCandidates: ApprovalInstanceForWorkItem[] = [];
    for (const instance of [...baseInstances, ...extraInstances]) {
      if (seenInstanceIds.has(instance.id)) continue;
      seenInstanceIds.add(instance.id);
      if (isParallelApprovalRound(instance.frozenNodes)) continue;
      if (!Array.isArray(instance.frozenNodes)) continue;
      if (instance.currentNodeIndex < 0 || instance.currentNodeIndex + 1 >= instance.frozenNodes.length) {
        continue;
      }
      if (isLegacySettlementApproval(instance)) continue;
      serialCandidates.push(instance);
    }

    if (!serialCandidates.length) {
      return independentItems;
    }

    // 轻量预筛：仅当用户可能在任一后续节点上命中（冻结候选人、转交/委托、或本人全局/任一项目岗位匹配 roleKeys）时才加载业务详情，杜绝多余查询。
    const allUserRoleKeys = new Set<RoleKey>([
      ...effectiveGlobalRoleKeys,
      ...scopes.flatMap((scope) => scope.roleKeys)
    ]);
    const mayMatchFutureNode = (instance: ApprovalInstanceForWorkItem) => {
      const nodes = instance.frozenNodes as ApprovalNode[];
      for (let idx = instance.currentNodeIndex + 1; idx < nodes.length; idx += 1) {
        const node = nodes[idx];
        if (!node || typeof node !== "object" || isApprovalDutyComplete(node as unknown as Record<string, unknown>)) continue;
        if (frozenCandidateUserIds(node).includes(userId)) return true;
        if (this.hasAssignmentTodo(node, userId)) return true;
        const roleKeys = this.stringArray(node.roleKeys) as RoleKey[];
        if (roleKeys.some((role) => allUserRoleKeys.has(role))) return true;
      }
      return false;
    };

    const prefiltered = serialCandidates.filter(mayMatchFutureNode);
    if (!prefiltered.length) {
      return independentItems;
    }

    const standardCandidates = prefiltered.filter(
      (i) => i.businessType !== "company_transfer" && i.businessType !== "registered_principal_return"
    );
    const companyTransferIds = prefiltered
      .filter((i) => i.businessType === "company_transfer")
      .map((i) => i.businessId);
    const principalReturnIds = prefiltered
      .filter((i) => i.businessType === "registered_principal_return")
      .map((i) => i.businessId);
    const generalV2Ids = prefiltered
      .filter((i) => i.businessType === "general_procurement")
      .map((i) => i.businessId);

    const [details, transferRows, principalReturnRows, generalStatusRows, applicantNames] = await Promise.all([
      standardCandidates.length ? this.approvalBusinessDetails(standardCandidates) : Promise.resolve(new Map<string, ApprovalBusinessDetail>()),
      companyTransferIds.length && typeof this.prisma.companyTransfer?.findMany === "function"
        ? this.prisma.companyTransfer.findMany({
            where: { id: { in: companyTransferIds } },
            select: {
              id: true,
              code: true,
              status: true,
              approvalInstanceId: true,
              protocolVersion: true,
              requiresParallelRepaymentApproval: true,
              sourceProjectId: true,
              destinationProjectId: true,
              amountCents: true,
              reason: true,
              frozenParties: true,
              applicantUserId: true,
              createdAt: true
            }
          })
        : Promise.resolve([]),
      principalReturnIds.length && typeof this.prisma.registeredPrincipalReturnApplication?.findMany === "function"
        ? this.prisma.registeredPrincipalReturnApplication.findMany({
            where: { id: { in: principalReturnIds } },
            select: {
              id: true,
              projectId: true,
              contributorName: true,
              status: true,
              approvalInstanceId: true,
              requestedYuan: true,
              reason: true,
              createdByUserId: true,
              createdAt: true
            }
          })
        : Promise.resolve([]),
      generalV2Ids.length && typeof this.prisma.generalProcurement?.findMany === "function"
        ? this.prisma.generalProcurement.findMany({
            where: { id: { in: generalV2Ids } },
            select: { id: true, status: true, approvalInstanceId: true }
          })
        : Promise.resolve([]),
      this.applicantNamesById(prefiltered.map((i) => i.applicantUserId))
    ]);

    const generalStatusById = new Map(generalStatusRows.map((row) => [row.id, row]));
    for (const row of transferRows) {
      if (row.status !== "submitted") continue;
      const projId = row.sourceProjectId ?? row.destinationProjectId ?? null;
      const isRepayment = Boolean(row.requiresParallelRepaymentApproval);
      const isV2 = (row.protocolVersion ?? 1) === 2;
      details.set(`company_transfer:${row.id}`, {
        projectId: projId,
        projectName: projId ? (projectNameById.get(projId) ?? "项目资金") : "公司自有资金",
        businessCode: row.code,
        businessTypeLabel: isRepayment ? "代付归还审批" : "公司互转审批",
        title: isRepayment ? "公司代付款归还审批" : "公司间互转审批",
        summary: cleanOptionalText(row.reason) ?? row.code,
        summaryTags: buildSummaryTags([
          isRepayment ? "代付归还" : "内部互转",
          projId ? null : "公司自有资金"
        ]),
        payerName: extractTransferPayerName(row.frozenParties),
        payeeName: extractTransferPayeeName(row.frozenParties),
        submittedAt: toIsoDate(row.createdAt),
        amountCents: row.amountCents,
        targetPath: isV2
          ? `/公司互转台账?recordId=${encodeURIComponent(row.id)}`
          : `/公司互转台账?transferId=${encodeURIComponent(row.id)}`,
        expenseApproval: { status: row.status, approvalInstanceId: row.approvalInstanceId, countKey: "reimbursement" }
      });
    }
    for (const row of principalReturnRows) {
      if (row.status !== "pending") continue;
      details.set(`registered_principal_return:${row.id}`, {
        projectId: row.projectId,
        projectName: row.projectId ? (projectNameById.get(row.projectId) ?? "关联项目") : "公司日常",
        businessCode: "垫资本金归还",
        businessTypeLabel: "垫资本金归还审批",
        title: `${row.contributorName} · 垫资本金归还`,
        summary: cleanOptionalText(row.reason) ?? `${row.contributorName} · 垫资本金归还`,
        payeeName: cleanOptionalText(row.contributorName),
        submittedAt: toIsoDate(row.createdAt),
        amountCents: BigInt(
          new Prisma.Decimal(row.requestedYuan.toString())
            .mul(100)
            .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
            .toFixed(0)
        ),
        targetPath: `/垫资本金归还/${encodeURIComponent(row.id)}`,
        expenseApproval: { status: row.status, approvalInstanceId: row.approvalInstanceId, countKey: "reimbursement" }
      });
    }

    const matchesNodeForUpcoming = (
      instance: ApprovalInstanceForWorkItem,
      detail: ApprovalBusinessDetail,
      node: ApprovalNode,
      idx: number,
      roleKeys: RoleKey[],
      actorRoleScopes: ApprovalActorRoleScopes
    ): boolean => {
      if (!node || isApprovalDutyComplete(node as unknown as Record<string, unknown>)) return false;
      if (instance.businessType === "company_transfer" && instance.applicantUserId === userId) {
        return false;
      }
      const nodeRoleKeys = this.stringArray(node.roleKeys) as RoleKey[];
      if (instance.businessType === "general_procurement" && detail.requestProtocolVersion === 2) {
        return (
          (nodeRoleKeys.includes("comprehensive_director") &&
            (actorRoleScopes.globalRoleKeys.includes("comprehensive_director") ||
              Boolean(detail.projectId && actorRoleScopes.projectRoleKeys.includes("comprehensive_director")))) ||
          (nodeRoleKeys.includes("project_manager") &&
            Boolean(detail.projectId && actorRoleScopes.projectRoleKeys.includes("project_manager")))
        );
      }
      if (
        instance.businessType === "expense_claim" &&
        (node as { candidatePolicy?: unknown }).candidatePolicy === "current_role_scope"
      ) {
        return Boolean(
          resolveExpenseParallelDutyIdentity({
            node: { ...node, approvedRoleKeys: [] },
            actorUserId: userId,
            actorRoleScopes
          })
        );
      }
      if (instance.businessType === "contract_version") {
        const scopesByRole =
          node.roleScopesByRole && typeof node.roleScopesByRole === "object" && !Array.isArray(node.roleScopesByRole)
            ? (node.roleScopesByRole as Record<string, unknown>)
            : {};
        const matchesLiveRole = nodeRoleKeys.some((role) => {
          const scope = scopesByRole[role];
          if (scope === "global") return actorRoleScopes.globalRoleKeys.includes(role);
          if (scope === "project") return Boolean(detail.projectId && actorRoleScopes.projectRoleKeys.includes(role));
          return (
            actorRoleScopes.globalRoleKeys.includes(role) ||
            Boolean(detail.projectId && actorRoleScopes.projectRoleKeys.includes(role))
          );
        });
        if (!matchesLiveRole && !this.canActOnApprovalNode(node, roleKeys, userId, actorRoleScopes)) {
          return false;
        }
        return this.canShowApplicantApprovalTodo(instance, node, roleKeys, userId, actorRoleScopes, detail, idx);
      }
      const supportsIndirect = this.supportsIndirectApproval(instance.businessType);
      const roleMatch = supportsIndirect
        ? this.canActOnApprovalNode(node, roleKeys, userId, actorRoleScopes)
        : this.hasDirectRoleTodo(node, roleKeys);
      if (!roleMatch) return false;
      return this.canShowApplicantApprovalTodo(instance, node, roleKeys, userId, actorRoleScopes, detail, idx);
    };

    const formalItems: WorkItem[] = [];
    const formalEntries: Array<{
      instance: ApprovalInstanceForWorkItem;
      projectId: string | null;
      item: WorkItem;
    }> = [];

    for (const instance of prefiltered) {
      const detail = details.get(`${instance.businessType}:${instance.businessId}`);
      if (!detail || detail.historicalEmployeeLoan) continue;
      if (detail.projectId && !visibleProjectIds.has(detail.projectId)) continue;

      if (instance.businessType === "general_procurement" && detail.requestProtocolVersion === 2) {
        const gpRow = generalStatusById.get(instance.businessId);
        if (!gpRow || gpRow.status !== "approval_pending" || gpRow.approvalInstanceId !== instance.id) {
          continue;
        }
      }
      if (instance.businessType === "expense_claim" && detail.expenseApproval) {
        if (!this.isCurrentExpenseRound(instance, detail.expenseApproval)) continue;
      }
      if (
        (instance.businessType === "company_transfer" || instance.businessType === "registered_principal_return") &&
        detail.expenseApproval?.approvalInstanceId !== instance.id
      ) {
        continue;
      }
      if (
        instance.businessType === "contract_version" &&
        detail.contractApprovalVersion &&
        detail.contractApprovalVersion.status !== "in_approval"
      ) {
        continue;
      }
      if (
        (instance.businessType === "spot_procurement_version" || instance.businessType === "spot_procurement_payment") &&
        this.spotPilot &&
        !this.spotPilot.isEnabled(detail.projectId)
      ) {
        continue;
      }

      const nodes = instance.frozenNodes as ApprovalNode[];
      const roleKeys = detail.projectId
        ? (roleKeysByProject.get(detail.projectId) ?? [])
        : effectiveGlobalRoleKeys;
      const actorRoleScopes: ApprovalActorRoleScopes =
        this.actorRoleScopesForProject(scopes, detail.projectId) ?? {
          globalRoleKeys: effectiveGlobalRoleKeys,
          projectRoleKeys: []
        };

      // 若当前节点已轮到本人，则不进入「即将到我」
      const currentNode = nodes[instance.currentNodeIndex];
      if (
        currentNode &&
        matchesNodeForUpcoming(instance, detail, currentNode, instance.currentNodeIndex, roleKeys, actorRoleScopes)
      ) {
        continue;
      }

      let myUpcomingNodeIndex: number | null = null;
      for (let idx = instance.currentNodeIndex + 1; idx < nodes.length; idx += 1) {
        if (matchesNodeForUpcoming(instance, detail, nodes[idx]!, idx, roleKeys, actorRoleScopes)) {
          myUpcomingNodeIndex = idx;
          break;
        }
      }
      if (myUpcomingNodeIndex === null) continue;

      const upcomingNodeName = formatApprovalNodeName(nodes[myUpcomingNodeIndex]);
      const currentNodeLabel = formatApprovalNodeName(nodes[instance.currentNodeIndex]);
      const instanceApplicantName = applicantNames.get(instance.applicantUserId);
      const resolvedApplicantName = cleanOptionalText(detail.applicantName) ?? instanceApplicantName;
      const resolvedHandlerName =
        cleanOptionalText(detail.handlerName) ??
        instanceApplicantName ??
        resolvedApplicantName ??
        null;
      const detailSummaryTags = detail.summaryTags?.length ? buildSummaryTags(detail.summaryTags) : undefined;
      const detailPurchaserName = cleanOptionalText(detail.purchaserName);
      const detailBusinessTypeLabel = cleanOptionalText(detail.businessTypeLabel);

      const workItem: WorkItem = {
        id: `upcoming-approval:${instance.id}`,
        approvalInstanceId: instance.id,
        progressInstanceId: instance.id,
        [workItemApprovalInstanceId]: instance.id,
        type: "approval",
        title: detail.title,
        summary: cleanOptionalText(detail.summary) ?? deriveSummaryFromTitle(detail.title),
        ...(detailSummaryTags?.length ? { summaryTags: detailSummaryTags } : {}),
        ...(detailBusinessTypeLabel ? { businessTypeLabel: detailBusinessTypeLabel } : {}),
        submittedAt: detail.submittedAt ?? toIsoDate(instance.createdAt ?? instance.updatedAt),
        payerName: cleanOptionalText(detail.payerName),
        payeeName: cleanOptionalText(detail.payeeName),
        ...(detailPurchaserName ? { purchaserName: detailPurchaserName } : {}),
        projectName: detail.projectName,
        projectId: detail.projectId ?? undefined,
        businessCode: detail.businessCode,
        businessType: instance.businessType,
        progressBusinessType: instance.businessType,
        progressBusinessId: instance.businessId,
        businessId: instance.businessId,
        amountText: detail.amountCents == null ? "预计金额待明确" : this.amountText(detail.amountCents),
        currentNode: currentNodeLabel,
        currentNodeIndex: instance.currentNodeIndex,
        totalNodeCount: nodes.length,
        myUpcomingNodeIndex,
        myUpcomingNodeName: upcomingNodeName,
        nodesAheadCount: myUpcomingNodeIndex - instance.currentNodeIndex,
        [workItemNoticeAt]: instance.updatedAt,
        stayedText: this.stayedText(instance.updatedAt),
        nextAction: "查看进度或催办",
        targetPath: detail.targetPath,
        tone: "primary",
        applicantName: resolvedApplicantName,
        handlerName: resolvedHandlerName,
        businessStatus: instance.status,
        overdue: isApprovalOverdue(instance.updatedAt, evaluatedAt),
        canHandle: false
      };
      formalItems.push(workItem);
      formalEntries.push({
        instance,
        projectId: detail.projectId ?? null,
        item: workItem
      });
    }

    if (formalEntries.length) {
      const pendingHandlersByInstance = await resolvePendingHandlersForInstances(
        this.prisma,
        formalEntries.map(({ instance, projectId }) => ({
          id: instance.id,
          businessId: instance.businessId,
          businessType: instance.businessType,
          projectId,
          applicantUserId: instance.applicantUserId ?? null,
          status: instance.status,
          currentNodeIndex: instance.currentNodeIndex,
          frozenNodes: instance.frozenNodes
        })),
        { prioritizeUserId: userId }
      );
      for (const { instance, item } of formalEntries) {
        const resolved = pendingHandlersByInstance.get(instance.id);
        if (!resolved) continue;
        item.currentHandlerNames = resolved.currentHandlerNames;
        item.currentHandlerMode = resolved.currentHandlerMode;
        item.currentHandlerSubtitle = resolved.currentHandlerSubtitle;
      }
    }

    return [...formalItems, ...independentItems];
  }

  /**
   * 批量补齐「我发起的（startedByMe）」工作项的 `canWithdraw`、`withdrawHint` 与 `progressInstanceId`：
   * - 21 类正式 ApprovalInstance 严格对齐后端 `ApprovalProgressService.withdraw` / `ApprovalWithdrawalDispatcherService` 规则；
   * - 独立复核（`independent:*`）不支持通过 `/approval-progress/:id/withdraw` 统一撤回，显式标记 `canWithdraw: false`。
   */
  private async attachStartedWithdrawFlags(
    started: WorkItem[],
    userId: string
  ): Promise<void> {
    if (!started.length) return;
    const preloadedById = new Map<string, ApprovalInstanceForWorkItem>();
    const missingInstanceIds = new Set<string>();
    const generalLookupBusinessIds = new Set<string>();

    const extractFormalInstanceId = (item: WorkItem): string | null => {
      if (item[workItemApprovalInstance]) return item[workItemApprovalInstance].id;
      if (item[workItemApprovalInstanceId]) return item[workItemApprovalInstanceId];
      if (item.approvalInstanceId && !item.approvalInstanceId.startsWith("independent:")) {
        return item.approvalInstanceId;
      }
      if (item.progressInstanceId && !item.progressInstanceId.startsWith("independent:")) {
        return item.progressInstanceId;
      }
      if (item.id.startsWith("approval:")) return item.id.slice("approval:".length);
      if (item.id.startsWith("fund-review:")) return item.id.slice("fund-review:".length);
      if (item.id.startsWith("principal-return-started:")) {
        return item.id.slice("principal-return-started:".length);
      }
      return null;
    };

    for (const item of started) {
      if (item[workItemApprovalInstance]) {
        preloadedById.set(item[workItemApprovalInstance].id, item[workItemApprovalInstance]);
      }
      const instanceId = extractFormalInstanceId(item);
      if (instanceId) {
        if (!preloadedById.has(instanceId)) {
          missingInstanceIds.add(instanceId);
        }
      } else if (
        item.id.startsWith("general-request-started:") &&
        item.businessId &&
        item.currentNode !== "综合部采购"
      ) {
        generalLookupBusinessIds.add(item.businessId);
      }
    }

    const [loadedByIds, loadedGeneral] = await Promise.all([
      missingInstanceIds.size && typeof this.prisma.approvalInstance?.findMany === "function"
        ? (this.prisma.approvalInstance.findMany({
            where: { id: { in: [...missingInstanceIds] } }
          }) as Promise<ApprovalInstanceForWorkItem[]>)
        : Promise.resolve([] as ApprovalInstanceForWorkItem[]),
      generalLookupBusinessIds.size && typeof this.prisma.approvalInstance?.findMany === "function"
        ? (this.prisma.approvalInstance.findMany({
            where: {
              businessType: "general_procurement",
              businessId: { in: [...generalLookupBusinessIds] },
              status: { in: ["in_progress", "approval_pending"] }
            },
            orderBy: { updatedAt: "desc" }
          }) as Promise<ApprovalInstanceForWorkItem[]>)
        : Promise.resolve([] as ApprovalInstanceForWorkItem[])
    ]);

    for (const inst of loadedByIds) {
      if (inst?.id) preloadedById.set(inst.id, inst);
    }
    const generalInstanceByBusinessId = new Map<string, ApprovalInstanceForWorkItem>();
    for (const inst of loadedGeneral) {
      if (
        inst?.businessType === "general_procurement" &&
        inst.businessId &&
        ["in_progress", "approval_pending"].includes(inst.status) &&
        !generalInstanceByBusinessId.has(inst.businessId)
      ) {
        generalInstanceByBusinessId.set(inst.businessId, inst);
        preloadedById.set(inst.id, inst);
      }
    }

    const formalItemInstances: Array<{ item: WorkItem; instance: ApprovalInstanceForWorkItem }> = [];
    for (const item of started) {
      const instanceId = extractFormalInstanceId(item);
      const instance =
        (instanceId ? preloadedById.get(instanceId) : undefined) ??
        (item.id.startsWith("general-request-started:") && item.businessId && item.currentNode !== "综合部采购"
          ? generalInstanceByBusinessId.get(item.businessId)
          : undefined);
      if (instance) {
        item.approvalInstanceId ??= instance.id;
        item.progressInstanceId ??= instance.id;
        formalItemInstances.push({ item, instance });
      } else {
        item.canWithdraw = false;
        if (!item.progressInstanceId && item.businessId) {
          const independentKind = resolveWorkItemIndependentProgressKind(item);
          const blockedByMissingProgressSource =
            !independentKind ||
            !VALID_INDEPENDENT_PROGRESS_KINDS.has(independentKind) ||
            ((independentKind === "contract_archive" || independentKind === "external_contract_archive") &&
              item.businessStatus === "seal_approved_pending_archive") ||
            (independentKind === "settlement_archive" &&
              !["pending_archive_confirm", "effective", "partially_paid", "paid"].includes(
                item.businessStatus ?? ""
              ));
          if (!blockedByMissingProgressSource) {
            item.progressInstanceId = `independent:${independentKind}:${item.businessId}`;
          }
        }
      }
    }

    if (!formalItemInstances.length) return;

    const approvedInstanceIds = await findApprovalInstanceIdsWithApprovals(
      this.prisma,
      formalItemInstances.map(({ instance }) => instance)
    );

    const candidateEntries: Array<{ item: WorkItem; instance: ApprovalInstanceForWorkItem }> = [];
    for (const entry of formalItemInstances) {
      const { item, instance } = entry;
      const isActiveStatus = instance.status === "in_progress" || instance.status === "approval_pending";
      const isSpotPilotBlocked =
        (instance.businessType === "spot_procurement_version" ||
          instance.businessType === "spot_procurement_payment") &&
        Boolean(this.spotPilot && !this.spotPilot.isEnabled(item.projectId ?? null));
      const isPostApprovalGeneral =
        instance.businessType === "general_procurement" && item.currentNode === "综合部采购";
      const passesPreCheck =
        isActiveStatus &&
        !isSpotPilotBlocked &&
        !isPostApprovalGeneral &&
        !isLegacySettlementApproval(instance) &&
        SUPPORTED_WITHDRAW_BUSINESS_TYPES.has(instance.businessType) &&
        !approvedInstanceIds.has(instance.id);
      if (passesPreCheck) {
        candidateEntries.push(entry);
      } else {
        item.canWithdraw = false;
      }
    }

    if (!candidateEntries.length) return;

    const withdrawBusinessByKey = await this.loadWithdrawBusinessSnapshots(
      candidateEntries.map(({ instance }) => instance)
    );

    for (const { item, instance } of candidateEntries) {
      const business = withdrawBusinessByKey.get(`${instance.businessType}:${instance.businessId}`) ?? null;
      const hasValidApplicantField =
        Boolean(instance.applicantUserId) ||
        instance.businessType === "expense_claim" ||
        instance.businessType === "project_fund_plan";
      const canWithdraw =
        hasValidApplicantField &&
        isEligibleWithdrawalActor(instance, business, userId) &&
        isBusinessStatusWithdrawable(instance.businessType, instance.id, business);
      item.canWithdraw = canWithdraw;
      if (canWithdraw) {
        const hint = resolveApprovalWithdrawHint(instance.businessType, business);
        if (hint) item.withdrawHint = hint;
      }
    }
  }

  private async loadWithdrawBusinessSnapshots(
    instances: ApprovalInstanceForWorkItem[]
  ): Promise<Map<string, Record<string, unknown>>> {
    const result = new Map<string, Record<string, unknown>>();
    const uniqueIdsByType = (businessType: string): string[] => {
      const ids = new Set<string>();
      for (const inst of instances) {
        if (inst.businessType === businessType && inst.businessId) {
          ids.add(inst.businessId);
        }
      }
      return [...ids];
    };

    const tasks: Array<Promise<void>> = [];

    const contractVersionIds = uniqueIdsByType("contract_version");
    if (contractVersionIds.length && typeof this.prisma.contractVersion?.findMany === "function") {
      tasks.push(
        (async () => {
          const versions = await this.prisma.contractVersion.findMany({
            where: { id: { in: contractVersionIds } },
            select: { id: true, status: true, contractId: true }
          });
          const contractIds = [...new Set(versions.map((v) => v.contractId).filter(Boolean))];
          const contracts =
            contractIds.length && typeof this.prisma.contract?.findMany === "function"
              ? await this.prisma.contract.findMany({
                  where: { id: { in: contractIds } },
                  select: { id: true, voidedAt: true }
                })
              : [];
          const voidedAtByContractId = new Map(contracts.map((c) => [c.id, c.voidedAt ?? null]));
          for (const version of versions) {
            result.set(`contract_version:${version.id}`, {
              contractVersionStatus: version.status,
              voidedAt: voidedAtByContractId.get(version.contractId) ?? null
            });
          }
        })()
      );
    }

    const expenseClaimIds = uniqueIdsByType("expense_claim");
    if (expenseClaimIds.length && typeof this.prisma.expenseClaim?.findMany === "function") {
      tasks.push(
        this.prisma.expenseClaim
          .findMany({
            where: { id: { in: expenseClaimIds } },
            select: {
              id: true,
              status: true,
              approvalInstanceId: true,
              applicantUserId: true,
              handledByUserId: true
            }
          })
          .then((rows) => {
            for (const row of rows) result.set(`expense_claim:${row.id}`, row);
          })
      );
    }

    const externalContractIds = uniqueIdsByType("external_contract_application");
    if (
      externalContractIds.length &&
      typeof this.prisma.externalContractApplication?.findMany === "function"
    ) {
      tasks.push(
        this.prisma.externalContractApplication
          .findMany({
            where: { id: { in: externalContractIds } },
            select: { id: true, status: true, approvalInstanceId: true }
          })
          .then((rows) => {
            for (const row of rows) result.set(`external_contract_application:${row.id}`, row);
          })
      );
    }

    const paymentRequestIds = uniqueIdsByType("payment_request");
    if (paymentRequestIds.length && typeof this.prisma.paymentRequest?.findMany === "function") {
      tasks.push(
        this.prisma.paymentRequest
          .findMany({
            where: { id: { in: paymentRequestIds } },
            select: { id: true, status: true }
          })
          .then((rows) => {
            for (const row of rows) result.set(`payment_request:${row.id}`, row);
          })
      );
    }

    const tempAdvanceIds = uniqueIdsByType("temporary_contract_advance");
    if (
      tempAdvanceIds.length &&
      typeof this.prisma.temporaryContractAdvance?.findMany === "function"
    ) {
      tasks.push(
        this.prisma.temporaryContractAdvance
          .findMany({
            where: { id: { in: tempAdvanceIds } },
            select: { id: true, status: true }
          })
          .then((rows) => {
            for (const row of rows) result.set(`temporary_contract_advance:${row.id}`, row);
          })
      );
    }

    const projectExpenseIds = uniqueIdsByType("project_expense_request");
    if (
      projectExpenseIds.length &&
      typeof this.prisma.projectExpenseRequest?.findMany === "function"
    ) {
      tasks.push(
        this.prisma.projectExpenseRequest
          .findMany({
            where: { id: { in: projectExpenseIds } },
            select: { id: true, status: true }
          })
          .then((rows) => {
            for (const row of rows) result.set(`project_expense_request:${row.id}`, row);
          })
      );
    }

    const spotPaymentIds = uniqueIdsByType("spot_procurement_payment");
    if (
      spotPaymentIds.length &&
      typeof this.prisma.spotProcurementPayment?.findMany === "function"
    ) {
      tasks.push(
        this.prisma.spotProcurementPayment
          .findMany({
            where: { id: { in: spotPaymentIds } },
            select: {
              id: true,
              status: true,
              handlerUserId: true,
              supplierBalanceAmountCents: true
            }
          })
          .then((rows) => {
            for (const row of rows) result.set(`spot_procurement_payment:${row.id}`, row);
          })
      );
    }

    const paymentPlanIds = uniqueIdsByType("project_fund_plan");
    if (paymentPlanIds.length && typeof this.prisma.paymentPlan?.findMany === "function") {
      tasks.push(
        this.prisma.paymentPlan
          .findMany({
            where: { id: { in: paymentPlanIds } },
            select: {
              id: true,
              status: true,
              currentApprovalInstanceId: true,
              submittedByUserId: true,
              createdByUserId: true
            }
          })
          .then((rows) => {
            for (const row of rows) result.set(`project_fund_plan:${row.id}`, row);
          })
      );
    }

    const spotVersionIds = uniqueIdsByType("spot_procurement_version");
    if (
      spotVersionIds.length &&
      typeof this.prisma.spotProcurementVersion?.findMany === "function"
    ) {
      tasks.push(
        (async () => {
          const versions = await this.prisma.spotProcurementVersion.findMany({
            where: { id: { in: spotVersionIds } },
            select: { id: true, status: true, procurementId: true }
          });
          const procurementIds = [...new Set(versions.map((v) => v.procurementId).filter(Boolean))];
          const procurements =
            procurementIds.length && typeof this.prisma.spotProcurement?.findMany === "function"
              ? await this.prisma.spotProcurement.findMany({
                  where: { id: { in: procurementIds } },
                  select: { id: true, status: true }
                })
              : [];
          const statusByProcurementId = new Map(procurements.map((p) => [p.id, p.status]));
          for (const version of versions) {
            result.set(`spot_procurement_version:${version.id}`, {
              versionStatus: version.status,
              procurementStatus: statusByProcurementId.get(version.procurementId)
            });
          }
        })()
      );
    }

    const generalProcurementIds = uniqueIdsByType("general_procurement");
    if (
      generalProcurementIds.length &&
      typeof this.prisma.generalProcurement?.findMany === "function"
    ) {
      tasks.push(
        this.prisma.generalProcurement
          .findMany({
            where: { id: { in: generalProcurementIds } },
            select: { id: true, status: true, approvalInstanceId: true }
          })
          .then((rows) => {
            for (const row of rows) result.set(`general_procurement:${row.id}`, row);
          })
      );
    }

    const outboundLoanIds = uniqueIdsByType("outbound_loan");
    if (outboundLoanIds.length && typeof this.prisma.outboundLoan?.findMany === "function") {
      tasks.push(
        this.prisma.outboundLoan
          .findMany({
            where: { id: { in: outboundLoanIds } },
            select: { id: true, status: true, approvalInstanceId: true }
          })
          .then((rows) => {
            for (const row of rows) result.set(`outbound_loan:${row.id}`, row);
          })
      );
    }

    const outboundLoanWriteOffIds = uniqueIdsByType("outbound_loan_write_off");
    if (
      outboundLoanWriteOffIds.length &&
      typeof this.prisma.outboundLoanWriteOff?.findMany === "function"
    ) {
      tasks.push(
        this.prisma.outboundLoanWriteOff
          .findMany({
            where: { id: { in: outboundLoanWriteOffIds } },
            select: { id: true, status: true, approvalInstanceId: true }
          })
          .then((rows) => {
            for (const row of rows) result.set(`outbound_loan_write_off:${row.id}`, row);
          })
      );
    }

    const companyTransferIds = uniqueIdsByType("company_transfer");
    if (companyTransferIds.length && typeof this.prisma.companyTransfer?.findMany === "function") {
      tasks.push(
        this.prisma.companyTransfer
          .findMany({
            where: { id: { in: companyTransferIds } },
            select: { id: true, status: true, approvalInstanceId: true }
          })
          .then((rows) => {
            for (const row of rows) result.set(`company_transfer:${row.id}`, row);
          })
      );
    }

    const fundExecutionCaseKeys = uniqueIdsByType("fund_execution_case");
    if (
      fundExecutionCaseKeys.length &&
      typeof this.prisma.fundExecutionCase?.findMany === "function"
    ) {
      tasks.push(
        this.prisma.fundExecutionCase
          .findMany({
            where: { caseKey: { in: fundExecutionCaseKeys } },
            orderBy: { revision: "desc" },
            select: {
              caseKey: true,
              revision: true,
              status: true,
              approvalInstanceId: true,
              submittedByUserId: true
            }
          })
          .then((rows) => {
            const bestRevisionByCaseKey = new Map<string, number>();
            for (const row of rows) {
              const prev = bestRevisionByCaseKey.get(row.caseKey);
              if (prev !== undefined && prev >= row.revision) continue;
              bestRevisionByCaseKey.set(row.caseKey, row.revision);
              result.set(`fund_execution_case:${row.caseKey}`, row);
            }
          })
      );
    }

    const principalReturnIds = uniqueIdsByType("registered_principal_return");
    if (
      principalReturnIds.length &&
      typeof this.prisma.registeredPrincipalReturnApplication?.findMany === "function"
    ) {
      tasks.push(
        this.prisma.registeredPrincipalReturnApplication
          .findMany({
            where: { id: { in: principalReturnIds } },
            select: { id: true, status: true, approvalInstanceId: true }
          })
          .then((rows) => {
            for (const row of rows) result.set(`registered_principal_return:${row.id}`, row);
          })
      );
    }

    const fundBalanceIds = uniqueIdsByType("fund_account_balance_registration");
    if (
      fundBalanceIds.length &&
      typeof this.prisma.fundAccountBalanceRegistration?.findMany === "function"
    ) {
      tasks.push(
        this.prisma.fundAccountBalanceRegistration
          .findMany({
            where: { id: { in: fundBalanceIds } },
            select: { id: true, kind: true, status: true, approvalInstanceId: true }
          })
          .then((rows) => {
            for (const row of rows) result.set(`fund_account_balance_registration:${row.id}`, row);
          })
      );
    }

    const workCompletionIds = uniqueIdsByType("contract_work_completion");
    if (
      workCompletionIds.length &&
      typeof this.prisma.contractWorkCompletion?.findMany === "function"
    ) {
      tasks.push(
        this.prisma.contractWorkCompletion
          .findMany({
            where: { id: { in: workCompletionIds } },
            select: { id: true, status: true }
          })
          .then((rows) => {
            for (const row of rows) result.set(`contract_work_completion:${row.id}`, row);
          })
      );
    }

    const tempConversionIds = uniqueIdsByType("temporary_contract_advance_expense_conversion");
    if (
      tempConversionIds.length &&
      typeof this.prisma.temporaryContractAdvanceExpenseConversion?.findMany === "function"
    ) {
      tasks.push(
        this.prisma.temporaryContractAdvanceExpenseConversion
          .findMany({
            where: { id: { in: tempConversionIds } },
            select: { id: true, status: true, requestedByUserId: true }
          })
          .then((rows) => {
            for (const row of rows) {
              result.set(`temporary_contract_advance_expense_conversion:${row.id}`, row);
            }
          })
      );
    }

    const financingQuotaIds = uniqueIdsByType("project_financing_quota");
    if (
      financingQuotaIds.length &&
      typeof this.prisma.projectFinancingQuota?.findMany === "function"
    ) {
      tasks.push(
        this.prisma.projectFinancingQuota
          .findMany({
            where: { id: { in: financingQuotaIds } },
            select: { id: true, status: true, requestedByUserId: true }
          })
          .then((rows) => {
            for (const row of rows) result.set(`project_financing_quota:${row.id}`, row);
          })
      );
    }

    const settlementQuotaIds = uniqueIdsByType("project_settlement_exception_quota");
    if (
      settlementQuotaIds.length &&
      typeof this.prisma.projectSettlementExceptionQuota?.findMany === "function"
    ) {
      tasks.push(
        this.prisma.projectSettlementExceptionQuota
          .findMany({
            where: { id: { in: settlementQuotaIds } },
            select: { id: true, status: true, requestedByUserId: true }
          })
          .then((rows) => {
            for (const row of rows) {
              result.set(`project_settlement_exception_quota:${row.id}`, row);
            }
          })
      );
    }

    const batchCorrectionIds = uniqueIdsByType("actual_purchase_batch_correction");
    if (
      batchCorrectionIds.length &&
      typeof this.prisma.actualPurchaseBatchCorrection?.findMany === "function"
    ) {
      tasks.push(
        this.prisma.actualPurchaseBatchCorrection
          .findMany({
            where: { id: { in: batchCorrectionIds } },
            select: {
              id: true,
              status: true,
              requestedByUserId: true,
              batch: { select: { status: true } }
            }
          })
          .then((rows) => {
            for (const row of rows) {
              result.set(`actual_purchase_batch_correction:${row.id}`, {
                status: row.status,
                requestedByUserId: row.requestedByUserId,
                batchStatus: row.batch?.status
              });
            }
          })
      );
    }

    await Promise.all(tasks);
    return result;
  }

  private async handledApprovalWorkItems(
    scopes: ProjectRoleScope[],
    userId: string
  ): Promise<WorkItem[]> {
    const logs = await this.prisma.approvalActionLog.findMany({
      where: { actorUserId: userId },
      orderBy: { createdAt: "desc" },
      take: 40,
      select: { id: true, approvalInstanceId: true, action: true, createdAt: true }
    });
    const approvalInstanceIds = [...new Set(logs.map((log) => log.approvalInstanceId))];
    if (!approvalInstanceIds.length) {
      return [];
    }

    const instances = (await this.prisma.approvalInstance.findMany({
      where: {
        id: { in: approvalInstanceIds },
        businessType: { in: [...HANDLED_APPROVAL_TYPES] }
      }
    })) as ApprovalInstanceForWorkItem[];
    const instanceById = new Map(instances.map((instance) => [instance.id, instance]));
    const visibleProjectIds = new Set(scopes.map((scope) => scope.projectId));
    const details = await this.approvalBusinessDetails(instances);
    const applicantNames = await this.applicantNamesById(instances.map(instance => instance.applicantUserId));
    const evaluatedAt = new Date();
    const seen = new Set<string>();
    const items: WorkItem[] = [];
    const activeHandledEntries: Array<{
      instance: ApprovalInstanceForWorkItem;
      projectId: string | null;
      item: WorkItem;
    }> = [];

    for (const log of logs) {
      if (seen.has(log.approvalInstanceId)) {
        continue;
      }
      const instance = instanceById.get(log.approvalInstanceId);
      const detail = instance
        ? details.get(`${instance.businessType}:${instance.businessId}`)
        : undefined;
      if (!instance || !detail) continue;
      const companyLevelApprovalAction =
        detail.projectId === null &&
        (
          (Boolean(detail.expenseApproval) &&
            instance.flowType === "expense_claim.approve" &&
            ["approve", "reject", "reject_previous", "return_to_previous", "return_to_applicant"].includes(log.action)) ||
          COMPANY_LEVEL_HANDLED_APPROVAL_TYPES.has(instance.businessType)
        );
      if (!companyLevelApprovalAction && (detail.projectId == null || !visibleProjectIds.has(detail.projectId))) continue;
      seen.add(log.approvalInstanceId);
      const instanceApplicantName = applicantNames.get(instance.applicantUserId);
      const resolvedApplicantName = cleanOptionalText(detail.applicantName) ?? instanceApplicantName;
      const resolvedHandlerName =
        cleanOptionalText(detail.handlerName) ??
        instanceApplicantName ??
        resolvedApplicantName ??
        null;
      const detailSummaryTags = detail.summaryTags?.length ? buildSummaryTags(detail.summaryTags) : undefined;
      const detailPurchaserName = cleanOptionalText(detail.purchaserName);
      const detailBusinessTypeLabel = cleanOptionalText(detail.businessTypeLabel);
      const handledItem: WorkItem = {
        id: `handled-approval:${log.id}`,
        type: "approval",
        title: detail.title,
        summary: cleanOptionalText(detail.summary) ?? deriveSummaryFromTitle(detail.title),
        ...(detailSummaryTags?.length ? { summaryTags: detailSummaryTags } : {}),
        ...(detailBusinessTypeLabel ? { businessTypeLabel: detailBusinessTypeLabel } : {}),
        submittedAt: detail.submittedAt ?? toIsoDate(instance.createdAt ?? log.createdAt),
        payerName: cleanOptionalText(detail.payerName),
        payeeName: cleanOptionalText(detail.payeeName),
        ...(detailPurchaserName ? { purchaserName: detailPurchaserName } : {}),
        projectName: detail.projectName,
        projectId: detail.projectId ?? undefined,
        businessCode: detail.businessCode,
        businessType: instance.businessType,
        businessId: instance.businessId,
        amountText: detail.amountCents == null ? "预计金额待明确" : this.amountText(detail.amountCents),
        currentNode: `已处理：${this.approvalActionLabel(log.action)}`,
        stayedText: this.stayedText(log.createdAt),
        nextAction: "查看业务详情",
        targetPath: detail.targetPath,
        tone: "success",
        applicantName: resolvedApplicantName,
        handlerName: resolvedHandlerName,
        businessStatus: instance.status,
        overdue: isApprovalOverdue(instance.updatedAt, evaluatedAt),
        canHandle: false,
        parallelCompletion: this.parallelCompletion(instance.frozenNodes)
      };
      items.push(handledItem);
      if (["in_progress", "pending", "approval_pending"].includes(instance.status)) {
        activeHandledEntries.push({
          instance,
          projectId: detail.projectId ?? null,
          item: handledItem
        });
      }
      if (items.length >= 30) {
        break;
      }
    }

    if (activeHandledEntries.length) {
      const pendingHandlersByInstance = await resolvePendingHandlersForInstances(
        this.prisma,
        activeHandledEntries.map(({ instance, projectId }) => ({
          id: instance.id,
          businessId: instance.businessId,
          businessType: instance.businessType,
          projectId,
          applicantUserId: instance.applicantUserId ?? null,
          status: instance.status,
          currentNodeIndex: instance.currentNodeIndex,
          frozenNodes: instance.frozenNodes
        }))
      );
      for (const { instance, item } of activeHandledEntries) {
        const resolved = pendingHandlersByInstance.get(instance.id);
        if (!resolved) continue;
        item.currentHandlerNames = resolved.currentHandlerNames;
        item.currentHandlerMode = resolved.currentHandlerMode;
        item.currentHandlerSubtitle = resolved.currentHandlerSubtitle;
      }
    }

    return items;
  }

  private async approvalBusinessDetails(instances: ApprovalInstanceForWorkItem[]) {
    const result = new Map<string, ApprovalBusinessDetail>();
    const generalIds = instances.filter((instance) => instance.businessType === "general_procurement").map((instance) => instance.businessId);
    const generalRows = generalIds.length ? await this.prisma.generalProcurement.findMany({ where: { id: { in: generalIds } } }) : [];
    const procurementProjectNames = await this.projectNames(generalRows.flatMap(row => row.projectId ? [row.projectId] : []));
    for (const row of generalRows) {
      const estimatedCents =
        row.requestedAmountCents === 0n && row.estimatedAmount !== null && row.estimatedAmount !== undefined
          ? BigInt(
              new Prisma.Decimal(row.estimatedAmount.toString())
                .mul(100)
                .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
                .toFixed(0)
            )
          : row.requestedAmountCents;
      const generalSummaryTags = buildSummaryTags([
        formatGeneralProcurementCategoryLabel(row.category),
        row.projectId ? null : "公司日常"
      ]);
      result.set(`general_procurement:${row.id}`, {
        requestProtocolVersion: row.requestProtocolVersion,
        projectId: row.projectId,
        projectName: row.projectId
          ? procurementProjectNames.get(row.projectId) ?? "所属项目"
          : "公司日常",
        businessCode: row.code,
        businessTypeLabel: "综合采购审批",
        title: `综合采购申请：${row.reason || "详见采购清单"}`,
        summary: formatGeneralProcurementSummary(row.reason, row.lines, "详见采购清单") ?? "详见采购清单",
        ...(generalSummaryTags?.length ? { summaryTags: generalSummaryTags } : {}),
        payerName: cleanOptionalText(row.companyNameSnapshot),
        applicantName: cleanOptionalText(row.applicantNameSnapshot),
        handlerName: cleanOptionalText(row.applicantNameSnapshot),
        submittedAt: toIsoDate(row.createdAt),
        amountCents: estimatedCents,
        targetPath: `/综合采购申请/${row.id}`
      });
    }
    for (const [key, detail] of await this.expenseApprovalDetails(instances)) result.set(key, detail);
    const tempAdvanceIds = instances
      .filter((instance) => instance.businessType === "temporary_contract_advance")
      .map((instance) => instance.businessId);
    const tempExpenseIds = instances
      .filter((instance) => instance.businessType === "temporary_contract_advance_expense_conversion")
      .map((instance) => instance.businessId);
    if (tempAdvanceIds.length && typeof this.prisma.temporaryContractAdvance?.findMany === "function") {
      const advances = await this.prisma.temporaryContractAdvance.findMany({
        where: { id: { in: tempAdvanceIds } },
        select: {
          id: true,
          code: true,
          projectId: true,
          payerCompanyNameSnapshot: true,
          payeeNameSnapshot: true,
          expectedContractSummary: true,
          urgencyReason: true,
          requestedAmountCents: true,
          createdAt: true
        }
      });
      const tempProjects = await this.projectNames(advances.map((row) => row.projectId));
      for (const row of advances) {
        result.set(`temporary_contract_advance:${row.id}`, {
          projectId: row.projectId,
          projectName: tempProjects.get(row.projectId) ?? "所属项目",
          businessCode: row.code,
          businessTypeLabel: "待补合同暂付款审批",
          title: `待补合同暂付款：${row.payeeNameSnapshot}（${row.expectedContractSummary}）`,
          summary:
            [cleanOptionalText(row.expectedContractSummary), cleanOptionalText(row.urgencyReason)]
              .filter(Boolean)
              .join(" · ") || cleanOptionalText(row.payeeNameSnapshot),
          summaryTags: ["待补合同暂付"],
          payerName: cleanOptionalText(row.payerCompanyNameSnapshot),
          payeeName: cleanOptionalText(row.payeeNameSnapshot),
          submittedAt: toIsoDate(row.createdAt),
          amountCents: row.requestedAmountCents,
          targetPath: `/待补合同暂付款/${row.id}`
        });
      }
    }
    if (tempExpenseIds.length && typeof this.prisma.temporaryContractAdvanceExpenseConversion?.findMany === "function") {
      const conversions = await this.prisma.temporaryContractAdvanceExpenseConversion.findMany({
        where: { id: { in: tempExpenseIds } },
        include: { advance: { select: { id: true, projectId: true, code: true, payerCompanyNameSnapshot: true, payeeNameSnapshot: true } } }
      });
      const convProjects = await this.projectNames(conversions.map((row) => row.advance.projectId));
      for (const row of conversions) {
        result.set(`temporary_contract_advance_expense_conversion:${row.id}`, {
          projectId: row.advance.projectId,
          projectName: convProjects.get(row.advance.projectId) ?? "所属项目",
          businessCode: row.code,
          title: `暂付款转无合同费用：${row.advance.payeeNameSnapshot}（原单 ${row.advance.code}）`,
          summary: cleanOptionalText((row as { reason?: string | null }).reason) ?? `暂付款转无合同费用（原单 ${row.advance.code}）`,
          payerName: cleanOptionalText(row.advance.payerCompanyNameSnapshot),
          payeeName: cleanOptionalText(row.advance.payeeNameSnapshot),
          submittedAt: toIsoDate((row as { createdAt?: Date | null }).createdAt),
          amountCents: row.amountCents,
          targetPath: `/待补合同暂付款/${row.advance.id}`
        });
      }
    }
    const paymentPlanIds = instances
      .filter((instance) => instance.businessType === "project_fund_plan")
      .map((instance) => instance.businessId);
    if (paymentPlanIds.length && typeof this.prisma.paymentPlan?.findMany === "function") {
      const plans = await this.prisma.paymentPlan.findMany({
        where: { id: { in: paymentPlanIds } },
        select: {
          id: true,
          code: true,
          projectId: true,
          title: true,
          periodStartDate: true,
          periodEndDate: true,
          ourCompanyTotalCents: true,
          affiliateTotalCents: true,
          itemCount: true,
          submittedAt: true,
          createdAt: true
        }
      });
      const planProjects = await this.projectNames(plans.map((row) => row.projectId));
      for (const row of plans) {
        result.set(`project_fund_plan:${row.id}`, {
          projectId: row.projectId,
          projectName: planProjects.get(row.projectId) ?? "所属项目",
          businessCode: row.code,
          title: `项目资金计划：${row.title}`,
          summary: `${row.periodStartDate}~${row.periodEndDate} · 共 ${row.itemCount} 笔明细`,
          payeeName: null,
          submittedAt: toIsoDate(row.submittedAt ?? row.createdAt),
          amountCents: row.ourCompanyTotalCents > 0n ? row.ourCompanyTotalCents : row.affiliateTotalCents,
          targetPath: `/项目资金计划/${row.id}`
        });
      }
    }
    const externalContractAppIds = instances
      .filter((instance) => instance.businessType === "external_contract_application")
      .map((instance) => instance.businessId);
    if (externalContractAppIds.length && typeof this.prisma.externalContractApplication?.findMany === "function") {
      const externalApps = await this.prisma.externalContractApplication.findMany({
        where: { id: { in: externalContractAppIds } },
        select: {
          id: true,
          projectId: true,
          applicationCode: true,
          applicationType: true,
          contractTypeKey: true,
          contractName: true,
          summary: true,
          taxRateBps: true,
          affiliateNameSnapshot: true,
          companyEntityNameSnapshot: true,
          counterpartyName: true,
          amountCents: true
        }
      });
      const extProjects = await this.projectNames(externalApps.map((row) => row.projectId));
      for (const row of externalApps) {
        const isOutside = row.applicationType === "outside";
        const typeLabel = isOutside ? "表外合同审批" : "对上合同审批";
        const extSummaryTags = buildSummaryTags([
          isOutside ? "表外" : "对上",
          formatContractTypeShortLabel(
            row.contractTypeKey,
            null,
            isOutside ? "outside" : "upward"
          ),
          formatTaxRateBpsTag(row.taxRateBps)
        ]);
        result.set(`external_contract_application:${row.id}`, {
          projectId: row.projectId,
          projectName: extProjects.get(row.projectId) ?? "所属项目",
          businessCode: row.applicationCode,
          businessTypeLabel: typeLabel,
          title: `${typeLabel}：${row.contractName}（${row.counterpartyName}）`,
          summary: formatExternalContractSummary(row.contractName, row.summary, row.applicationCode),
          ...(extSummaryTags?.length ? { summaryTags: extSummaryTags } : {}),
          payerName: cleanOptionalText(row.affiliateNameSnapshot) ?? cleanOptionalText(row.companyEntityNameSnapshot),
          payeeName: cleanOptionalText(row.counterpartyName),
          amountCents: row.amountCents,
          targetPath: `/合同工作台/表外对上/${encodeURIComponent(row.id)}`
        });
      }
    }
    const outboundLoanIds = instances
      .filter((instance) => instance.businessType === "outbound_loan")
      .map((instance) => instance.businessId);
    if (outboundLoanIds.length && typeof this.prisma.outboundLoan?.findMany === "function") {
      const outboundLoans = await this.prisma.outboundLoan.findMany({
        where: { id: { in: outboundLoanIds } },
        select: {
          id: true,
          code: true,
          projectId: true,
          projectNameSnapshot: true,
          borrowerNameSnapshot: true,
          accountNameSnapshot: true,
          fundingChannel: true,
          preferredFundingChannel: true,
          externalChannelLabel: true,
          amountYuan: true,
          reason: true
        }
      });
      const outboundProjects = await this.projectNames(
        outboundLoans.flatMap((row) => (row.projectId ? [row.projectId] : []))
      );
      for (const row of outboundLoans) {
        const payerName =
          cleanOptionalText(row.accountNameSnapshot) ??
          (row.fundingChannel === "public_cash" || row.preferredFundingChannel === "public_cash"
            ? "公共现金"
            : cleanOptionalText(row.externalChannelLabel));
        result.set(`outbound_loan:${row.id}`, {
          projectId: row.projectId,
          projectName: row.projectId
            ? (outboundProjects.get(row.projectId) ?? row.projectNameSnapshot ?? "所属项目")
            : "公司层面出借",
          businessCode: row.code,
          title: `对外出借审批：${row.borrowerNameSnapshot}（${row.reason || row.code}）`,
          summary: cleanOptionalText(row.reason) ?? row.code,
          payerName,
          payeeName: cleanOptionalText(row.borrowerNameSnapshot),
          amountCents: BigInt(
            new Prisma.Decimal(row.amountYuan.toString())
              .mul(100)
              .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
              .toFixed(0)
          ),
          targetPath: `/借款总台账/对外出借/${encodeURIComponent(row.id)}`
        });
      }
    }
    const outboundLoanWriteOffIds = instances
      .filter((instance) => instance.businessType === "outbound_loan_write_off")
      .map((instance) => instance.businessId);
    if (
      outboundLoanWriteOffIds.length &&
      typeof this.prisma.outboundLoanWriteOff?.findMany === "function"
    ) {
      const writeOffs = await this.prisma.outboundLoanWriteOff.findMany({
        where: { id: { in: outboundLoanWriteOffIds } },
        select: {
          id: true,
          code: true,
          projectId: true,
          projectNameSnapshot: true,
          borrowerNameSnapshot: true,
          fundingChannel: true,
          sourceCompanyEntity: { select: { name: true } },
          amountYuan: true,
          reason: true
        }
      });
      const writeOffProjects = await this.projectNames(
        writeOffs.flatMap((row) => (row.projectId ? [row.projectId] : []))
      );
      for (const row of writeOffs) {
        const payerName =
          row.fundingChannel === "public_cash"
            ? "公共现金"
            : cleanOptionalText((row as { sourceCompanyEntity?: { name?: string | null } | null }).sourceCompanyEntity?.name);
        result.set(`outbound_loan_write_off:${row.id}`, {
          projectId: row.projectId,
          projectName: row.projectId
            ? (writeOffProjects.get(row.projectId) ?? row.projectNameSnapshot ?? "所属项目")
            : "公司日常坏账损失",
          businessCode: row.code,
          title: `坏账核销审批：${row.borrowerNameSnapshot}（${row.reason || row.code}）`,
          payerName,
          payeeName: cleanOptionalText(row.borrowerNameSnapshot),
          amountCents: BigInt(
            new Prisma.Decimal(row.amountYuan.toString())
              .mul(100)
              .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
              .toFixed(0)
          ),
          targetPath: `/借款总台账/坏账核销/${encodeURIComponent(row.id)}`
        });
      }
    }
    const completionIds = instances.filter((instance) => instance.businessType === "contract_work_completion").map((instance) => instance.businessId);
    const completions = completionIds.length ? await this.prisma.contractWorkCompletion.findMany({
      where: { id: { in: completionIds } }, select: { id: true, contractVersionId: true, work: true, amountYuan: true }
    }) : [];
    if (completions.length) {
      const versions = await this.prisma.contractVersion.findMany({ where: { id: { in: [...new Set(completions.map(row => row.contractVersionId))] } },
        select: { id: true, contractId: true } });
      const contractIds = [...new Set(versions.map(row => row.contractId))];
      const contracts = contractIds.length ? await this.prisma.contract.findMany({ where: { id: { in: contractIds } },
        select: { id: true, projectId: true, code: true, counterparty: true, companyEntityName: true } }) : [];
      const projects = await this.projectNames(contracts.map(row => row.projectId));
      const contractById = new Map(contracts.map(row => [row.id, row]));
      const versionById = new Map(versions.map(row => [row.id, row]));
      for (const row of completions) {
        const contract = contractById.get(versionById.get(row.contractVersionId)?.contractId ?? "");
        if (!contract?.code) continue;
        result.set(`contract_work_completion:${row.id}`, { projectId: contract.projectId,
          projectName: projects.get(contract.projectId) ?? "所属项目", businessCode: contract.code,
          title: `履约确认：${row.work}`,
          payerName: cleanOptionalText(contract.companyEntityName),
          payeeName: cleanOptionalText(contract.counterparty),
          amountCents: BigInt(new Prisma.Decimal(row.amountYuan.toString()).times(100).toFixed(0)),
          targetPath: approvalDutyTarget("contract", contract.code) });
      }
    }
    const contractVersionIds = instances
      .filter((instance) => instance.businessType === "contract_version")
      .map((instance) => instance.businessId);
    const settlementIds = instances
      .filter((instance) => instance.businessType === "settlement")
      .map((instance) => instance.businessId);
    const paymentIds = instances
      .filter((instance) => instance.businessType === "payment_request")
      .map((instance) => instance.businessId);
    const expenseIds = instances
      .filter((instance) => instance.businessType === "project_expense_request")
      .map((instance) => instance.businessId);
    const spotVersionIds = instances
      .filter((instance) => instance.businessType === "spot_procurement_version")
      .map((instance) => instance.businessId);
    const spotPaymentIds = instances
      .filter((instance) => instance.businessType === "spot_procurement_payment")
      .map((instance) => instance.businessId);

    const [versions, settlements, payments, expenses, spotVersions, spotPayments] = await Promise.all([
      contractVersionIds.length
        ? this.prisma.contractVersion.findMany({
            where: { id: { in: contractVersionIds } },
            select: { id: true, contractId: true, amountCents: true, numericProtocolVersion: true, status: true,
              signingSubjectType: true, settlementMode: true, companyEntityNameSnapshot: true, affiliateNameSnapshot: true,
              changeType: true, changeDirection: true, changeReason: true, invoiceType: true, defaultTaxRatePercent: true,
              documentContentRevision: true, documentContentFingerprint: true }
          })
        : Promise.resolve([]),
      settlementIds.length
        ? this.prisma.settlement.findMany({
            where: { id: { in: settlementIds } },
            select: { id: true, projectId: true, contractId: true, contractVersionId: true, code: true, periodLabel: true, amountCents: true }
          })
        : Promise.resolve([]),
      paymentIds.length
        ? this.prisma.paymentRequest.findMany({
            where: { id: { in: paymentIds } },
            select: {
              id: true,
              projectId: true,
              contractId: true,
              contractVersionId: true,
              settlementId: true,
              affiliateContractFactId: true,
              sourceType: true,
              paymentSubjectType: true,
              code: true,
              paymentMatter: true,
              amountCalculationExplanation: true,
              requestedAmountCents: true
            }
          })
        : Promise.resolve([]),
      expenseIds.length
        ? this.prisma.projectExpenseRequest.findMany({
            where: { id: { in: expenseIds } },
            select: {
              id: true,
              projectId: true,
              code: true,
              expenseType: true,
              expenseSubtype: true,
              paymentSubject: true,
              counterpartyName: true,
              requestedAmountCents: true
            }
          })
        : Promise.resolve([]),
      spotVersionIds.length
        ? this.prisma.spotProcurementVersion.findMany({
            where: { id: { in: spotVersionIds } },
            select: {
              id: true,
              procurementId: true,
              reason: true,
              note: true,
              totalAmountCents: true,
              estimatedTotalAmount: true,
              supplierNameSnapshot: true,
              applicationNameSnapshot: true,
              purchaserNameSnapshot: true,
              submittedAt: true,
              createdAt: true
            }
          })
        : Promise.resolve([]),
      spotPaymentIds.length
        ? this.prisma.spotProcurementPayment.findMany({
            where: { id: { in: spotPaymentIds } },
            select: {
              id: true,
              projectId: true,
              procurementId: true,
              procurementVersionId: true,
              code: true,
              settlementAmountCents: true,
              payerCompanyNameSnapshot: true,
              payerAccountKind: true,
              originalDebtorCompanyName: true,
              payeeNameSnapshot: true,
              merchantNameSnapshot: true,
              paymentNote: true,
              submittedAt: true,
              createdAt: true
            }
          })
        : Promise.resolve([])
    ]);
    const loadedSpotVersionIds = new Set(spotVersions.map((version) => version.id));
    const spotPaymentVersionIds = [
      ...new Set(
        spotPayments
          .map((payment) => payment.procurementVersionId)
          .filter((id): id is string => typeof id === "string" && id.length > 0)
      )
    ];
    const missingSpotPaymentVersionIds = spotPaymentVersionIds.filter(
      (id) => !loadedSpotVersionIds.has(id)
    );
    const allSpotLineVersionIds = [...new Set([...spotVersionIds, ...spotPaymentVersionIds])];
    const [spotVersionLines, extraSpotPaymentVersions, spotPaymentLines] = await Promise.all([
      allSpotLineVersionIds.length && typeof this.prisma.spotProcurementLine?.findMany === "function"
        ? this.prisma.spotProcurementLine.findMany({
            where: { versionId: { in: allSpotLineVersionIds } },
            orderBy: { sortOrder: "asc" },
            select: {
              id: true,
              versionId: true,
              materialName: true,
              invoiceMode: true,
              invoiceType: true,
              vatRateLabelSnapshot: true
            }
          })
        : Promise.resolve([]),
      missingSpotPaymentVersionIds.length &&
      typeof this.prisma.spotProcurementVersion?.findMany === "function"
        ? this.prisma.spotProcurementVersion.findMany({
            where: { id: { in: missingSpotPaymentVersionIds } },
            select: {
              id: true,
              purchaserNameSnapshot: true,
              applicationNameSnapshot: true
            }
          })
        : Promise.resolve([]),
      spotPayments.length &&
      typeof this.prisma.spotProcurementPaymentLine?.findMany === "function"
        ? this.prisma.spotProcurementPaymentLine.findMany({
            where: { paymentId: { in: spotPayments.map((payment) => payment.id) } },
            orderBy: { sortOrder: "asc" },
            select: {
              paymentId: true,
              procurementLineId: true,
              expectedInvoiceCondition: true,
              vatRateLabelSnapshot: true
            }
          })
        : Promise.resolve([])
    ]);
    const spotMaterialNamesByVersionId = new Map<string, string[]>();
    const spotLinesByVersionId = new Map<string, typeof spotVersionLines>();
    const spotLineNameById = new Map<string, string>();
    for (const line of spotVersionLines) {
      const list = spotMaterialNamesByVersionId.get(line.versionId) ?? [];
      list.push(line.materialName);
      spotMaterialNamesByVersionId.set(line.versionId, list);
      const lineList = spotLinesByVersionId.get(line.versionId) ?? [];
      lineList.push(line);
      spotLinesByVersionId.set(line.versionId, lineList);
      if (line.id) {
        spotLineNameById.set(line.id, line.materialName);
      }
    }
    const spotVersionMetaById = new Map<
      string,
      { purchaserNameSnapshot?: string | null; applicationNameSnapshot?: string | null }
    >();
    for (const version of spotVersions) {
      spotVersionMetaById.set(version.id, {
        purchaserNameSnapshot: version.purchaserNameSnapshot,
        applicationNameSnapshot: version.applicationNameSnapshot
      });
    }
    for (const version of extraSpotPaymentVersions) {
      spotVersionMetaById.set(version.id, version);
    }
    const spotPaymentLinesByPaymentId = new Map<string, typeof spotPaymentLines>();
    for (const line of spotPaymentLines) {
      const list = spotPaymentLinesByPaymentId.get(line.paymentId) ?? [];
      list.push(line);
      spotPaymentLinesByPaymentId.set(line.paymentId, list);
    }
    const contractIds = [
      ...versions.map((version) => version.contractId),
      ...settlements.map((settlement) => settlement.contractId),
      ...payments.map((payment) => payment.contractId).filter((id): id is string => typeof id === "string" && id.length > 0)
    ];
    const affiliateFactIds = [
      ...new Set(
        payments
          .filter((payment) => !payment.contractId && typeof payment.affiliateContractFactId === "string" && payment.affiliateContractFactId.length > 0)
          .map((payment) => payment.affiliateContractFactId!)
      )
    ];
    const loadedContractVersionIds = new Set(versions.map((version) => version.id));
    const extraContractVersionIds = [
      ...new Set(
        [
          ...settlements.map((settlement) => settlement.contractVersionId),
          ...payments.map((payment) => payment.contractVersionId)
        ].filter(
          (id): id is string =>
            typeof id === "string" && id.length > 0 && !loadedContractVersionIds.has(id)
        )
      )
    ];
    const [contracts, affiliateFacts, extraContractVersions] = await Promise.all([
      contractIds.length
        ? this.prisma.contract.findMany({
            where: { id: { in: [...new Set(contractIds)] } },
            select: { id: true, projectId: true, code: true, temporaryCode: true, name: true, contractTypeKey: true, counterparty: true, companyEntityName: true, voidedAt: true }
          })
        : Promise.resolve([]),
      affiliateFactIds.length && typeof this.prisma.projectAffiliateContractFact?.findMany === "function"
        ? this.prisma.projectAffiliateContractFact.findMany({
            where: { id: { in: affiliateFactIds } },
            select: { id: true, contractType: true, externalContractReference: true, counterpartyName: true, affiliateNameSnapshot: true }
          })
        : Promise.resolve([]),
      extraContractVersionIds.length && typeof this.prisma.contractVersion?.findMany === "function"
        ? this.prisma.contractVersion.findMany({
            where: { id: { in: extraContractVersionIds } },
            select: { id: true, signingSubjectType: true, settlementMode: true, companyEntityNameSnapshot: true, affiliateNameSnapshot: true }
          })
        : Promise.resolve([])
    ]);
    const contractById = new Map(contracts.map((contract) => [contract.id, contract]));
    const affiliateFactById = new Map(affiliateFacts.map((fact) => [fact.id, fact]));
    const contractVersionSummaryById = new Map<
      string,
      {
        signingSubjectType?: string | null;
        settlementMode?: string | null;
        companyEntityNameSnapshot?: string | null;
        affiliateNameSnapshot?: string | null;
      }
    >();
    for (const version of versions) {
      contractVersionSummaryById.set(version.id, version);
    }
    for (const version of extraContractVersions) {
      contractVersionSummaryById.set(version.id, version);
    }
    const spotProcurementIds = [
      ...spotVersions.map((version) => version.procurementId),
      ...spotPayments.map((payment) => payment.procurementId)
    ];
    const spotProcurements = spotProcurementIds.length
      ? await this.prisma.spotProcurement.findMany({
          where: { id: { in: [...new Set(spotProcurementIds)] } },
          select: {
            id: true,
            projectId: true,
            code: true,
            supplierNameSnapshot: true
          }
        })
      : [];
    const spotProcurementById = new Map(spotProcurements.map((row) => [row.id, row]));
    const projectNames = await this.projectNames([
      ...contracts.map((contract) => contract.projectId),
      ...settlements.map((settlement) => settlement.projectId),
      ...payments.map((payment) => payment.projectId),
      ...expenses.map((expense) => expense.projectId),
      ...spotProcurements.map((procurement) => procurement.projectId),
      ...spotPayments.map((payment) => payment.projectId)
    ]);

    for (const version of versions) {
      const contract = contractById.get(version.contractId);
      if (!contract) continue;
      const code = contract.code ?? contract.temporaryCode ?? contract.id;
      const relationship =
        version.signingSubjectType === "affiliate"
          ? "outside"
          : version.signingSubjectType === "upward"
            ? "upward"
            : "inside";
      const contractSummaryTags = buildSummaryTags([
        formatSigningSubjectTag(version.signingSubjectType),
        formatContractTypeShortLabel(contract.contractTypeKey, version.settlementMode, relationship),
        formatContractChangeTag(version.changeType, version.changeDirection),
        formatContractInvoiceTaxTag(version.invoiceType, version.defaultTaxRatePercent)
      ]);
      result.set(`contract_version:${version.id}`, {
        projectId: contract.projectId,
        projectName: projectNames.get(contract.projectId) ?? contract.projectId,
        businessCode: code,
        businessTypeLabel: "合同审批",
        title: `合同审批：${contract.name}`,
        summary:
          formatContractSummary(
            contract.name,
            version.changeType,
            version.changeDirection,
            version.changeReason
          ) ?? cleanOptionalText(contract.name),
        ...(contractSummaryTags?.length ? { summaryTags: contractSummaryTags } : {}),
        payerName: resolveContractPayerName(contract, version),
        payeeName: cleanOptionalText(contract.counterparty),
        amountCents: version.amountCents,
        ...(version.numericProtocolVersion === 2 ? { contractApprovalVersion: {
          status: contract.voidedAt ? "voided" : version.status,
          documentContentRevision: version.documentContentRevision,
          documentContentFingerprint: version.documentContentFingerprint
        } } : {}),
        targetPath: `/合同管理/${encodeURIComponent(code)}`
      });
    }
    for (const settlement of settlements) {
      const contract = contractById.get(settlement.contractId);
      const settlementVersion = settlement.contractVersionId
        ? contractVersionSummaryById.get(settlement.contractVersionId)
        : undefined;
      const settlementRel =
        settlementVersion?.signingSubjectType === "affiliate"
          ? "outside"
          : settlementVersion?.signingSubjectType === "upward"
            ? "upward"
            : "inside";
      const settlementSummaryTags = buildSummaryTags([
        formatSigningSubjectTag(settlementVersion?.signingSubjectType),
        formatContractTypeShortLabel(
          contract?.contractTypeKey,
          settlementVersion?.settlementMode,
          settlementRel
        )
      ]);
      result.set(`settlement:${settlement.id}`, {
        projectId: settlement.projectId,
        projectName: projectNames.get(settlement.projectId) ?? settlement.projectId,
        businessCode: settlement.code,
        businessTypeLabel: "结算审批",
        title: `结算审批：${contract?.name ?? settlement.periodLabel}`,
        summary:
          [cleanOptionalText(contract?.name), cleanOptionalText(settlement.periodLabel)]
            .filter(Boolean)
            .join(" · ") || settlement.periodLabel,
        ...(settlementSummaryTags?.length ? { summaryTags: settlementSummaryTags } : {}),
        payerName: resolveContractPayerName(contract, settlementVersion),
        payeeName: cleanOptionalText(contract?.counterparty),
        amountCents: settlement.amountCents,
        targetPath: `/结算管理/${encodeURIComponent(settlement.code)}`
      });
    }
    for (const payment of payments) {
      const contract = payment.contractId ? contractById.get(payment.contractId) : undefined;
      const paymentVersion = payment.contractVersionId
        ? contractVersionSummaryById.get(payment.contractVersionId)
        : undefined;
      const affiliateFact = !contract && payment.affiliateContractFactId
        ? affiliateFactById.get(payment.affiliateContractFactId)
        : undefined;
      const contractLabel =
        cleanOptionalText(contract?.name) ??
        cleanOptionalText(affiliateFact?.externalContractReference);
      const matter =
        cleanOptionalText(payment.paymentMatter) ??
        cleanOptionalText(payment.amountCalculationExplanation);
      const summary =
        [contractLabel, matter].filter(Boolean).join(" · ") ||
        contractLabel ||
        payment.code;
      const title = matter
        ? `付款审批：${contractLabel ? `${contractLabel}（${matter}）` : matter}`
        : `付款审批：${contractLabel ?? payment.code}`;
      const paymentSummaryTags = buildPaymentSummaryTags({
        sourceType: payment.sourceType,
        settlementId: payment.settlementId,
        signingSubjectType: paymentVersion?.signingSubjectType,
        paymentSubjectType: payment.paymentSubjectType,
        affiliateContractFactId: payment.affiliateContractFactId,
        contractTypeKey: contract?.contractTypeKey ?? affiliateFact?.contractType,
        settlementMode: paymentVersion?.settlementMode,
        order: "nature_first"
      });
      result.set(`payment_request:${payment.id}`, {
        projectId: payment.projectId,
        projectName: projectNames.get(payment.projectId) ?? payment.projectId,
        businessCode: payment.code,
        businessTypeLabel: "付款审批",
        title,
        summary,
        ...(paymentSummaryTags?.length ? { summaryTags: paymentSummaryTags } : {}),
        payerName:
          resolveContractPayerName(contract, paymentVersion) ??
          cleanOptionalText(affiliateFact?.affiliateNameSnapshot),
        payeeName: cleanOptionalText(contract?.counterparty) ?? cleanOptionalText(affiliateFact?.counterpartyName),
        amountCents: payment.requestedAmountCents,
        targetPath: `/付款管理/${encodeURIComponent(payment.code)}`
      });
    }
    for (const expense of expenses) {
      const payerName =
        expense.paymentSubject === "public_cash"
          ? "公共现金"
          : expense.paymentSubject === "company"
            ? null
            : cleanOptionalText(expense.paymentSubject);
      result.set(`project_expense_request:${expense.id}`, {
        historicalEmployeeLoan: isRetiredProjectEmployeeLoan(expense),
        projectId: expense.projectId,
        projectName: projectNames.get(expense.projectId) ?? expense.projectId,
        businessCode: expense.code,
        title: `${projectExpenseApprovalTitle(expense.expenseType)}：${expense.paymentSubject}`,
        summary: cleanOptionalText(expense.paymentSubject),
        payerName,
        payeeName: cleanOptionalText(expense.counterpartyName),
        amountCents: expense.requestedAmountCents,
        targetPath: `/项目支出/${expense.projectId}/${expense.id}`
      });
    }
    for (const version of spotVersions) {
      const procurement = spotProcurementById.get(version.procurementId);
      if (!procurement) continue;
      const estimatedCents =
        (version.totalAmountCents === null || version.totalAmountCents === 0n) &&
        version.estimatedTotalAmount !== null &&
        version.estimatedTotalAmount !== undefined
          ? BigInt(
              new Prisma.Decimal(version.estimatedTotalAmount.toString())
                .mul(100)
                .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
                .toFixed(0)
            )
          : (version.totalAmountCents ?? 0n);
      const materialSummary = formatSpotMaterialSummary(
        spotMaterialNamesByVersionId.get(version.id) ?? []
      );
      const reason = cleanOptionalText(version.reason);
      const note = cleanOptionalText(version.note);
      const supplier =
        cleanOptionalText(version.supplierNameSnapshot) ??
        cleanOptionalText(procurement.supplierNameSnapshot);
      const summaryParts = [reason, materialSummary && materialSummary !== reason ? materialSummary : null]
        .filter((part): part is string => Boolean(part));
      const summary = summaryParts.join(" · ") || note || supplier || procurement.code;
      const title = summaryParts.length
        ? `零星采购审批：${summaryParts.join(" · ")}`
        : `零星采购审批：${procurement.code}`;
      const applicantName = cleanOptionalText(version.applicationNameSnapshot);
      const purchaserName = cleanOptionalText(version.purchaserNameSnapshot);
      const handlerName = purchaserName ?? applicantName;
      const spotVersionInvoiceTag = summarizeSpotProcurementVersionInvoiceTag(
        spotLinesByVersionId.get(version.id) ?? []
      );
      const spotVersionSummaryTags = buildSummaryTags([spotVersionInvoiceTag]);
      result.set(`spot_procurement_version:${version.id}`, {
        projectId: procurement.projectId,
        projectName: projectNames.get(procurement.projectId) ?? procurement.projectId,
        businessCode: procurement.code,
        businessTypeLabel: "零采申请审批",
        title,
        summary,
        ...(spotVersionSummaryTags?.length ? { summaryTags: spotVersionSummaryTags } : {}),
        payeeName: supplier,
        purchaserName,
        applicantName,
        handlerName,
        submittedAt: toIsoDate(version.submittedAt ?? version.createdAt),
        amountCents: estimatedCents,
        targetPath: `/零星采购/${procurement.id}`
      });
    }
    for (const payment of spotPayments) {
      const procurement = spotProcurementById.get(payment.procurementId);
      const payeeName =
        cleanOptionalText(payment.payeeNameSnapshot) ??
        cleanOptionalText(payment.merchantNameSnapshot) ??
        cleanOptionalText(procurement?.supplierNameSnapshot);
      const versionMeta = payment.procurementVersionId
        ? spotVersionMetaById.get(payment.procurementVersionId)
        : undefined;
      const paymentLines = spotPaymentLinesByPaymentId.get(payment.id) ?? [];
      const paidMaterialNames = paymentLines
        .map((line) => (line.procurementLineId ? spotLineNameById.get(line.procurementLineId) : undefined))
        .filter((name): name is string => Boolean(name));
      const versionMaterialNames = payment.procurementVersionId
        ? (spotMaterialNamesByVersionId.get(payment.procurementVersionId) ?? [])
        : [];
      const materialSummary = formatItemListSummary(
        paidMaterialNames.length ? paidMaterialNames : versionMaterialNames
      );
      const invoiceTag = summarizeSpotPaymentInvoiceTag(paymentLines);
      const spotPaymentSummaryTags = buildSummaryTags([invoiceTag]);
      const purchaserName = cleanSummaryText(versionMeta?.purchaserNameSnapshot);
      const applicantName = cleanSummaryText(versionMeta?.applicationNameSnapshot);
      result.set(`spot_procurement_payment:${payment.id}`, {
        projectId: payment.projectId,
        projectName: projectNames.get(payment.projectId) ?? payment.projectId,
        businessCode: payment.code,
        businessTypeLabel: "零采付款审批",
        title: `零星材料付款审批：${payment.payeeNameSnapshot || procurement?.supplierNameSnapshot || payment.code}`,
        summary: formatSpotPaymentSummary(materialSummary, payment.paymentNote, payeeName, payment.code),
        ...(spotPaymentSummaryTags?.length ? { summaryTags: spotPaymentSummaryTags } : {}),
        payerName: resolveSpotPaymentPayerName(payment),
        payeeName,
        purchaserName,
        applicantName,
        submittedAt: toIsoDate(payment.submittedAt ?? payment.createdAt),
        amountCents: payment.settlementAmountCents,
        targetPath: `/零星材料付款/${payment.id}`
      });
    }

    const fundCaseKeys = [
      ...new Set(
        instances
          .filter((instance) => instance.businessType === "fund_execution_case")
          .map((instance) => instance.businessId)
      )
    ];
    const financingQuotaIds = [
      ...new Set(
        instances
          .filter((instance) => instance.businessType === "project_financing_quota")
          .map((instance) => instance.businessId)
      )
    ];
    const settlementQuotaIds = [
      ...new Set(
        instances
          .filter((instance) => instance.businessType === "project_settlement_exception_quota")
          .map((instance) => instance.businessId)
      )
    ];
    const batchCorrectionIds = [
      ...new Set(
        instances
          .filter((instance) => instance.businessType === "actual_purchase_batch_correction")
          .map((instance) => instance.businessId)
      )
    ];
    const companyTransferIds = [
      ...new Set(
        instances
          .filter((instance) => instance.businessType === "company_transfer")
          .map((instance) => instance.businessId)
      )
    ];
    const fundBalanceRegIds = [
      ...new Set(
        instances
          .filter((instance) => instance.businessType === "fund_account_balance_registration")
          .map((instance) => instance.businessId)
      )
    ];
    const principalReturnIds = [
      ...new Set(
        instances
          .filter((instance) => instance.businessType === "registered_principal_return")
          .map((instance) => instance.businessId)
      )
    ];
    const [fundCases, financingQuotas, settlementQuotas, batchCorrections, companyTransfers, fundBalanceRegs, principalReturns] = await Promise.all([
      fundCaseKeys.length && typeof this.prisma.fundExecutionCase?.findMany === "function"
        ? this.prisma.fundExecutionCase.findMany({
            where: { caseKey: { in: fundCaseKeys } },
            orderBy: [{ revision: "desc" }],
            select: {
              id: true,
              caseKey: true,
              fundExecutionId: true,
              approvalInstanceId: true,
              reason: true,
              status: true
            }
          })
        : Promise.resolve([]),
      financingQuotaIds.length && typeof this.prisma.projectFinancingQuota?.findMany === "function"
        ? this.prisma.projectFinancingQuota.findMany({
            where: { id: { in: financingQuotaIds } },
            select: {
              id: true,
              projectId: true,
              amountCents: true,
              reason: true,
              requestedByRoleKey: true
            }
          })
        : Promise.resolve([]),
      settlementQuotaIds.length && typeof this.prisma.projectSettlementExceptionQuota?.findMany === "function"
        ? this.prisma.projectSettlementExceptionQuota.findMany({
            where: { id: { in: settlementQuotaIds } },
            select: {
              id: true,
              projectId: true,
              amountCents: true,
              reason: true
            }
          })
        : Promise.resolve([]),
      batchCorrectionIds.length && typeof this.prisma.actualPurchaseBatchCorrection?.findMany === "function"
        ? this.prisma.actualPurchaseBatchCorrection.findMany({
            where: { id: { in: batchCorrectionIds } },
            select: {
              id: true,
              batchId: true,
              correctedTotalAmountCents: true,
              reason: true,
              createdAt: true,
              batch: {
                select: {
                  id: true,
                  projectId: true,
                  supplierName: true,
                  status: true
                }
              }
            }
          })
        : Promise.resolve([]),
      companyTransferIds.length && typeof this.prisma.companyTransfer?.findMany === "function"
        ? this.prisma.companyTransfer.findMany({
            where: { id: { in: companyTransferIds } },
            select: {
              id: true,
              code: true,
              reason: true,
              amountCents: true,
              frozenParties: true,
              sourceProjectId: true,
              destinationProjectId: true,
              protocolVersion: true,
              requiresParallelRepaymentApproval: true,
              createdAt: true
            }
          })
        : Promise.resolve([]),
      fundBalanceRegIds.length && typeof this.prisma.fundAccountBalanceRegistration?.findMany === "function"
        ? this.prisma.fundAccountBalanceRegistration.findMany({
            where: { id: { in: fundBalanceRegIds } },
            select: {
              id: true,
              balanceYuan: true,
              reason: true,
              createdAt: true,
              account: {
                select: {
                  kind: true,
                  company: { select: { name: true } }
                }
              }
            }
          })
        : Promise.resolve([]),
      principalReturnIds.length && typeof this.prisma.registeredPrincipalReturnApplication?.findMany === "function"
        ? this.prisma.registeredPrincipalReturnApplication.findMany({
            where: { id: { in: principalReturnIds } },
            select: {
              id: true,
              projectId: true,
              contributorName: true,
              requestedYuan: true,
              reason: true,
              createdAt: true
            }
          })
        : Promise.resolve([])
    ]);
    const extraProjectIds = [
      ...financingQuotas.map((row) => row.projectId),
      ...settlementQuotas.map((row) => row.projectId),
      ...batchCorrections.flatMap((row) => (row.batch?.projectId ? [row.batch.projectId] : [])),
      ...companyTransfers.flatMap((row) => {
        const pid = row.sourceProjectId ?? row.destinationProjectId;
        return pid ? [pid] : [];
      }),
      ...principalReturns.flatMap((row) => (row.projectId ? [row.projectId] : []))
    ];
    const [fundExecutions, extraProjectNames] = await Promise.all([
      fundCases.length && typeof this.prisma.fundExecution?.findMany === "function"
        ? this.prisma.fundExecution.findMany({
            where: { id: { in: [...new Set(fundCases.map((row) => row.fundExecutionId))] } },
            select: { id: true, amountCents: true }
          })
        : Promise.resolve([]),
      extraProjectIds.length ? this.projectNames(extraProjectIds) : Promise.resolve(new Map<string, string>())
    ]);
    const fundExecutionById = new Map(fundExecutions.map((row) => [row.id, row]));
    const latestFundCaseByKey = new Map<string, (typeof fundCases)[number]>();
    for (const row of fundCases) {
      if (!latestFundCaseByKey.has(row.caseKey)) {
        latestFundCaseByKey.set(row.caseKey, row);
      }
    }
    for (const instance of instances) {
      if (instance.businessType !== "fund_execution_case") continue;
      const matched =
        fundCases.find(
          (row) => row.caseKey === instance.businessId && row.approvalInstanceId === instance.id
        ) ?? latestFundCaseByKey.get(instance.businessId);
      if (!matched) continue;
      const execution = fundExecutionById.get(matched.fundExecutionId);
      result.set(`fund_execution_case:${instance.businessId}`, {
        projectId: null,
        projectName: "公司资金执行",
        businessCode: "资金执行申请",
        title: `资金执行审批：${matched.reason || "资金执行申请"}`,
        amountCents: execution?.amountCents ?? null,
        targetPath: `/资金执行案件?recordId=${encodeURIComponent(instance.businessId)}`
      });
    }
    for (const row of financingQuotas) {
      result.set(`project_financing_quota:${row.id}`, {
        projectId: row.projectId,
        projectName: extraProjectNames.get(row.projectId) ?? row.projectId,
        businessCode: "项目融资额度",
        title: `项目融资额度审批：${row.reason || "临时融资额度申请"}`,
        amountCents: row.amountCents,
        requestedByRoleKey: row.requestedByRoleKey,
        targetPath: `/项目经营?projectId=${encodeURIComponent(row.projectId)}`
      });
    }
    for (const row of settlementQuotas) {
      result.set(`project_settlement_exception_quota:${row.id}`, {
        projectId: row.projectId,
        projectName: extraProjectNames.get(row.projectId) ?? row.projectId,
        businessCode: "超结算例外额度",
        title: `超结算例外额度审批：${row.reason || "超结算付款例外额度"}`,
        amountCents: row.amountCents,
        targetPath: `/项目经营?projectId=${encodeURIComponent(row.projectId)}`
      });
    }
    for (const row of batchCorrections) {
      if (row.batch?.status === "voided") continue;
      const pid = row.batch?.projectId ?? null;
      const supplierName = cleanOptionalText(row.batch?.supplierName);
      result.set(`actual_purchase_batch_correction:${row.id}`, {
        projectId: pid,
        projectName: pid ? (extraProjectNames.get(pid) ?? pid) : "公司日常",
        businessCode: "实际采购更正",
        businessTypeLabel: "实际采购更正确认",
        title: `实际采购更正确认：${supplierName || row.reason}`,
        summary: cleanOptionalText(row.reason) ?? supplierName,
        summaryTags: buildSummaryTags(["实际采购更正", pid ? null : "公司日常"]),
        payeeName: supplierName,
        submittedAt: toIsoDate(row.createdAt),
        amountCents: row.correctedTotalAmountCents,
        targetPath: "/零星采购工作台"
      });
    }
    for (const row of companyTransfers) {
      const pid = row.sourceProjectId ?? row.destinationProjectId ?? null;
      const isRepayment = Boolean(row.requiresParallelRepaymentApproval);
      const isV2 = (row.protocolVersion ?? 1) === 2;
      result.set(`company_transfer:${row.id}`, {
        projectId: pid,
        projectName: pid ? (extraProjectNames.get(pid) ?? "项目资金") : "公司自有资金",
        businessCode: row.code,
        businessTypeLabel: isRepayment ? "代付归还审批" : "公司互转审批",
        title: isRepayment
          ? `公司代付款归还审批：${row.reason || row.code}`
          : `公司互转审批：${row.reason || row.code}`,
        summary: cleanOptionalText(row.reason) ?? row.code,
        summaryTags: buildSummaryTags([
          isRepayment ? "代付归还" : "内部互转",
          pid ? null : "公司自有资金"
        ]),
        payerName: extractTransferPayerName(row.frozenParties),
        payeeName: extractTransferPayeeName(row.frozenParties),
        submittedAt: toIsoDate(row.createdAt),
        amountCents: row.amountCents,
        targetPath: isV2
          ? `/公司互转台账?recordId=${encodeURIComponent(row.id)}`
          : `/公司互转台账?transferId=${encodeURIComponent(row.id)}`
      });
    }
    for (const row of fundBalanceRegs) {
      const accountLabel =
        row.account?.kind === "public_cash"
          ? "公共现金"
          : (cleanOptionalText(row.account?.company?.name) ?? "公司登记余额");
      result.set(`fund_account_balance_registration:${row.id}`, {
        projectId: null,
        projectName: row.account?.kind === "public_cash" ? "公共现金" : "公司资金账户",
        businessCode: "余额核对更正",
        businessTypeLabel: "余额核对更正复核",
        title: `${accountLabel}余额核对更正`,
        summary: cleanOptionalText(row.reason) ?? `${accountLabel}余额核对更正`,
        payerName: accountLabel,
        submittedAt: toIsoDate(row.createdAt),
        amountCents:
          row.balanceYuan == null
            ? null
            : BigInt(
                new Prisma.Decimal(row.balanceYuan.toString())
                  .mul(100)
                  .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
                  .toFixed(0)
              ),
        targetPath: `/资金余额复核/${encodeURIComponent(row.id)}`
      });
    }
    for (const row of principalReturns) {
      result.set(`registered_principal_return:${row.id}`, {
        projectId: row.projectId,
        projectName: row.projectId ? (extraProjectNames.get(row.projectId) ?? "关联项目") : "公司日常",
        businessCode: "垫资本金归还",
        businessTypeLabel: "垫资本金归还审批",
        title: `${row.contributorName} · 垫资本金归还`,
        summary: cleanOptionalText(row.reason) ?? `${row.contributorName} · 垫资本金归还`,
        payeeName: cleanOptionalText(row.contributorName),
        submittedAt: toIsoDate(row.createdAt),
        amountCents: BigInt(
          new Prisma.Decimal(row.requestedYuan.toString())
            .mul(100)
            .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
            .toFixed(0)
        ),
        targetPath: `/垫资本金归还/${encodeURIComponent(row.id)}`
      });
    }

    return result;
  }

  private countTakeovers(projectIds: string[], where: Prisma.ContractTakeoverWhereInput) {
    return this.prisma.contractTakeover.count({
      where: {
        projectId: { in: projectIds },
        ...where
      }
    });
  }

  private parallelCompletion(frozenNodes: unknown): { completed: number; total: number } | undefined {
    if (!isParallelApprovalRound(frozenNodes)) return undefined;
    return {
      completed: frozenNodes.filter(node => isApprovalDutyComplete(node)).length,
      total: frozenNodes.length
    };
  }

  private async applicantNamesById(ids: Array<string | null | undefined>): Promise<Map<string, string>> {
    const unique = Array.from(new Set(ids.filter((id): id is string => typeof id === "string" && id.length > 0)));
    if (!unique.length || typeof this.prisma.user?.findMany !== "function") return new Map();
    const users = await this.prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, name: true } });
    return new Map(users.map(user => [user.id, user.name]));
  }

  private async hasCompanyExpenseApprovalRole(userId: string) {
    const requestCtx = getRequestAuthContext(this.prisma, this.prisma);
    const assignments = requestCtx
      ? await requestCtx.memoize(requestCtx.globalUserPositions, userId, () =>
          this.prisma.userPosition.findMany({ where: { userId, projectId: null }, select: { positionId: true } })
        )
      : await this.prisma.userPosition.findMany({ where: { userId, projectId: null }, select: { positionId: true } });
    if (!assignments.length) return false;
    const positions = await loadPositionsByIdsCached(this.prisma, assignments.map(row => row.positionId));
    return canPerform("expense_claim.approve", positions.map(row => row.key as RoleKey));
  }

  private async expenseApprovalDetails(instances: ReadonlyArray<Pick<ApprovalInstanceForWorkItem, "businessType" | "businessId">>, expenseOnly = false) {
    const result = new Map<string, ApprovalBusinessDetail>();
    const claimIds = instances.filter(instance => instance.businessType === "expense_claim").map(instance => instance.businessId);
    if (!claimIds.length) return result;
    const claimRows = await this.prisma.expenseClaim.findMany({
      where: { id: { in: claimIds }, OR: [parallelReimbursementWhere, parallelLoanWhere, projectIncidentalExpenseWhere,
        ...(!expenseOnly ? [{ generalProcurementId: { not: null } }] : [])] },
      select: { id: true, projectId: true, code: true, reason: true, requestedAmountCents: true,
        paymentSubject: true, paymentSubjectNameSnapshot: true, loanFundingChannel: true, companyEntityNameSnapshot: true,
        applicantNameSnapshot: true, handledByNameSnapshot: true, payeeNameSnapshot: true, submittedAt: true, createdAt: true,
        claimType: true, generalProcurementId: true, linkedProcurementKind: true, actualPurchaseBatchId: true, approvalInstanceId: true, status: true }
    });
    const [projectNames, expenseClaimLines] = await Promise.all([
      this.projectNames(claimRows.flatMap(row => row.projectId ? [row.projectId] : [])),
      claimRows.length && typeof this.prisma.expenseClaimLine?.findMany === "function"
        ? this.prisma.expenseClaimLine.findMany({
            where: { expenseClaimId: { in: claimRows.map(row => row.id) } },
            orderBy: { sortOrder: "asc" },
            select: { expenseClaimId: true, evidenceType: true, receiptCount: true, expenseCategory: true }
          })
        : Promise.resolve([])
    ]);
    const expenseLinesByClaimId = new Map<string, typeof expenseClaimLines>();
    for (const line of expenseClaimLines) {
      const list = expenseLinesByClaimId.get(line.expenseClaimId) ?? [];
      list.push(line);
      expenseLinesByClaimId.set(line.expenseClaimId, list);
    }
    for (const row of claimRows) {
      const isReimbursement = row.claimType === "reimbursement";
      const isLoan = row.claimType === "loan";
      const title = isLoan ? "暂支备用金审批" : isReimbursement ? "报销审批" : row.generalProcurementId ? "综合采购付款" : "零星费用审批";
      const businessTypeLabel = isLoan
        ? "暂支备用金"
        : isReimbursement
          ? "员工报销"
          : row.generalProcurementId
            ? "综合采购付款"
            : "无合同直付";
      const countKey = isReimbursement || isLoan ? "reimbursement" : row.generalProcurementId ? "procurementPayment" : "incidentalExpense";
      const applicantName = cleanOptionalText(row.applicantNameSnapshot);
      const handlerName = cleanOptionalText(row.handledByNameSnapshot) ?? applicantName;
      const lineSummary = summarizeExpenseClaimLines(expenseLinesByClaimId.get(row.id) ?? []);
      const expenseSummaryTags = buildSummaryTags([
        row.projectId ? null : "公司日常",
        lineSummary.invoiceSummary,
        lineSummary.primaryCategory
      ]);
      result.set(`expense_claim:${row.id}`, {
        projectId: row.projectId, projectName: row.projectId ? projectNames.get(row.projectId) ?? "所属项目" : "公司日常",
        businessCode: row.code,
        businessTypeLabel,
        title: `${title}：${row.reason}`,
        summary: cleanOptionalText(row.reason) ?? row.code,
        ...(expenseSummaryTags?.length ? { summaryTags: expenseSummaryTags } : {}),
        payerName: resolveExpenseClaimPayerName(row),
        payeeName:
          cleanOptionalText(row.payeeNameSnapshot) ??
          (isReimbursement || isLoan ? applicantName : null),
        applicantName,
        handlerName,
        submittedAt: toIsoDate(row.submittedAt ?? row.createdAt),
        amountCents: row.requestedAmountCents, targetPath: `/费用与报销/${encodeURIComponent(row.id)}`,
        ...(supportsExpenseParallelApproval(row) ? {
          expenseApproval: { status: row.status, approvalInstanceId: row.approvalInstanceId, countKey }
        } : {})
      });
    }
    return result;
  }

  private isCurrentExpenseRound(instance: Pick<ApprovalInstanceForWorkItem, "id" | "flowType" | "status">,
    expense: NonNullable<ApprovalBusinessDetail["expenseApproval"]>) {
    return instance.flowType === "expense_claim.approve" && instance.status === "in_progress" &&
      expense.status === "approval_pending" && expense.approvalInstanceId === instance.id;
  }

  private async expenseDutyIndexes(instance: Pick<ApprovalInstanceForWorkItem, "frozenNodes" | "currentNodeIndex">,
    projectId: string | null, userId: string, actors: Map<string | null, Promise<ApprovalActorRoleScopes | null>>) {
    if (!Array.isArray(instance.frozenNodes)) return [];
    const nodes: unknown[] = instance.frozenNodes;
    const usesScopeProtocol = isParallelApprovalRound(nodes) || isSerialApprovalRound(nodes);
    let actor = actors.get(projectId);
    if (!actor) {
      actor = generalRequestActor(this.prisma, new ProjectVisibilityService(this.prisma), userId, projectId).catch(error => {
        if (error instanceof ForbiddenException) return null;
        throw error;
      });
      actors.set(projectId, actor);
    }
    const scopes = await actor;
    if (!scopes) return [];
    return activeApprovalNodeIndexes(nodes, instance.currentNodeIndex).filter(index => {
      const node = nodes[index];
      if (!node || typeof node !== "object" || Array.isArray(node)) return false;
      if (usesScopeProtocol) return Boolean(resolveExpenseParallelDutyIdentity({ node, actorUserId: userId, actorRoleScopes: scopes }));
      const identity = resolveApprovalReviewIdentity({
        node, actorUserId: userId, actorRoleKeys: [...scopes.globalRoleKeys, ...scopes.projectRoleKeys], actorRoleScopes: scopes
      });
      return identity?.representedUserId === userId && !identity.viaAssignment;
    });
  }

  private async countApprovalTodos(scopes: ProjectRoleScope[], userId: string, expenseOnly = false) {
    const evaluatedAt = new Date();
    const globalRoleKeys = this.globalRoleKeysFromScopes(scopes);
    const effectiveGlobalRoleKeys = resolveEffectiveRoleKeys(globalRoleKeys, []);
    const roleKeysByProject = new Map(scopes.map((scope) => [scope.projectId, scope.roleKeys]));
    const instances = await this.prisma.approvalInstance.findMany({
      where: {
        ...(expenseOnly ? { businessType: "expense_claim", status: "in_progress" } : this.activeApprovalWhere())
      }
    });
    const expenseDetails = await this.expenseApprovalDetails(instances, expenseOnly);
    const expenseActors = new Map<string | null, Promise<ApprovalActorRoleScopes | null>>();
    const businessProjectIds = expenseOnly ? new Map<string, string | null>() : await this.approvalBusinessProjectIds(instances);
    const counts = {
      contract: 0,
      settlement: 0,
      payment: 0,
      expense: 0,
      spotProcurement: 0,
      spotPayment: 0,
      procurement: 0,
      procurementPayment: 0,
      reimbursement: 0,
      incidentalExpense: 0,
      fundExecution: 0,
      quota: 0,
      batchCorrection: 0,
      total: 0
    };

    const delegatorCache: DelegatorTodoCache = { roleKeysByKey: new Map(), roleScopesByKey: new Map() };

    for (const instance of instances) {
      if (isLegacySettlementApproval(instance)) continue;
      const expense = expenseDetails.get(`${instance.businessType}:${instance.businessId}`);
      if (expense?.expenseApproval) {
        if (this.isCurrentExpenseRound(instance, expense.expenseApproval) &&
          (await this.expenseDutyIndexes(instance, expense.projectId, userId, expenseActors)).length) {
          counts[expense.expenseApproval.countKey] += 1;
          counts.total += 1;
        }
        continue;
      }
      if (expenseOnly) continue;
      const key = `${instance.businessType}:${instance.businessId}`;
      const hasResolvedProject = expense !== undefined || businessProjectIds.has(key);
      if (!hasResolvedProject) {
        continue;
      }
      const projectId = expense ? expense.projectId : (businessProjectIds.get(key) ?? null);
      const roleKeys = projectId
        ? (roleKeysByProject.get(projectId) ?? [])
        : effectiveGlobalRoleKeys;
      const actorRoleScopes = this.actorRoleScopesForProject(scopes, projectId);
      const supportsIndirect = this.supportsIndirectApproval(instance.businessType);
      const isParallelRound = isParallelApprovalRound(instance.frozenNodes);
      const allowDelegationForInstance =
        supportsIndirect &&
        (instance.applicantUserId !== userId || instance.businessType === "fund_execution_case");

      const scopedDelegateNode = await this.scopedSpotDelegateNode(instance, projectId ?? undefined, userId)
        ?? await this.scopedContractDutyNode(instance, projectId ?? undefined, userId, evaluatedAt, delegatorCache);
      const directCurrentEntry = this.currentApprovalNodeWithIndex(
        instance.frozenNodes,
        instance.currentNodeIndex,
        roleKeys,
        userId,
        supportsIndirect,
        actorRoleScopes
      );
      const parallelDelegatedNode =
        allowDelegationForInstance && isParallelRound && !directCurrentEntry && !scopedDelegateNode
          ? await this.findParallelDelegatedApprovalNode(
              instance,
              projectId ?? "",
              userId,
              evaluatedAt,
              delegatorCache
            )
          : null;
      const currentNode = directCurrentEntry?.node ?? scopedDelegateNode ?? parallelDelegatedNode;
      const currentNodeIndex = directCurrentEntry?.index ?? instance.currentNodeIndex;
      if (!currentNode) {
        continue;
      }
      const hasRoleTodo = ["general_procurement", "expense_claim"].includes(instance.businessType)
        ? await this.canActOnProcurementNode(currentNode, userId, projectId)
        : supportsIndirect
          ? this.canActOnApprovalNode(currentNode, roleKeys, userId, actorRoleScopes)
          : this.hasDirectRoleTodo(currentNode, roleKeys);
      const hasDirectTodo =
        hasRoleTodo &&
        this.canShowApplicantApprovalTodo(
          instance,
          currentNode,
          roleKeys,
          userId,
          actorRoleScopes,
          undefined,
          currentNodeIndex
        );
      const hasDelegatedTodo = Boolean(scopedDelegateNode ?? parallelDelegatedNode) || (
        allowDelegationForInstance && !hasDirectTodo
          ? await this.hasDelegatedApprovalTodo(
              userId,
              projectId ?? "",
              currentNode,
              evaluatedAt,
              delegatorCache,
              instance
            )
          : false);
      if (!hasDirectTodo && !hasDelegatedTodo) {
        continue;
      }

      if (
        instance.businessType === "contract_version" ||
        instance.businessType === "contract_work_completion" ||
        instance.businessType === "external_contract_application"
      ) counts.contract += 1;
      if (instance.businessType === "settlement") counts.settlement += 1;
      if (instance.businessType === "payment_request" || instance.businessType === "project_fund_plan") counts.payment += 1;
      if (
        instance.businessType === "temporary_contract_advance" ||
        instance.businessType === "temporary_contract_advance_expense_conversion"
      ) {
        counts.payment += 1;
      }
      if (instance.businessType === "project_expense_request") counts.expense += 1;
      if (instance.businessType === "spot_procurement_version") counts.spotProcurement += 1;
      if (instance.businessType === "spot_procurement_payment") counts.spotPayment += 1;
      if (instance.businessType === "general_procurement") counts.procurement += 1;
      if (instance.businessType === "expense_claim") counts.procurementPayment += 1;
      if (instance.businessType === "fund_execution_case") counts.fundExecution += 1;
      if (
        instance.businessType === "project_financing_quota" ||
        instance.businessType === "project_settlement_exception_quota"
      ) {
        counts.quota += 1;
      }
      if (instance.businessType === "actual_purchase_batch_correction") {
        counts.batchCorrection += 1;
      }
      counts.total += 1;
    }

    if (!expenseOnly) {
      const generalDuties = await generalRequestWorkItems(this.prisma as Prisma.TransactionClient, new ProjectVisibilityService(this.prisma), userId);
      counts.procurement += generalDuties.length;
      counts.total += generalDuties.length;
    }
    return counts;
  }

  private async approvalBusinessProjectIds(
    instances: Array<{ businessType: string; businessId: string }>
  ) {
    const ids = new Map<string, string | null>();
    const contractVersionIds = instances
      .filter((instance) => instance.businessType === "contract_version")
      .map((instance) => instance.businessId);
    const completionIds = instances
      .filter((instance) => instance.businessType === "contract_work_completion")
      .map((instance) => instance.businessId);
    const settlementIds = instances
      .filter((instance) => instance.businessType === "settlement")
      .map((instance) => instance.businessId);
    const paymentIds = instances
      .filter((instance) => instance.businessType === "payment_request")
      .map((instance) => instance.businessId);
    const paymentPlanIds = instances
      .filter((instance) => instance.businessType === "project_fund_plan")
      .map((instance) => instance.businessId);
    const expenseIds = instances
      .filter((instance) => instance.businessType === "project_expense_request")
      .map((instance) => instance.businessId);
    const spotVersionIds = instances
      .filter((instance) => instance.businessType === "spot_procurement_version")
      .map((instance) => instance.businessId);
    const spotPaymentIds = instances
      .filter((instance) => instance.businessType === "spot_procurement_payment")
      .map((instance) => instance.businessId);

    const procurementIds = instances.filter((instance) => instance.businessType === "general_procurement").map((instance) => instance.businessId);
    const temporaryAdvanceIds = instances
      .filter((instance) => instance.businessType === "temporary_contract_advance")
      .map((instance) => instance.businessId);
    const temporaryAdvanceExpenseIds = instances
      .filter((instance) => instance.businessType === "temporary_contract_advance_expense_conversion")
      .map((instance) => instance.businessId);
    const externalContractAppIds = instances
      .filter((instance) => instance.businessType === "external_contract_application")
      .map((instance) => instance.businessId);
    const completions = completionIds.length ? await this.prisma.contractWorkCompletion.findMany({
      where: { id: { in: completionIds } }, select: { id: true, contractVersionId: true }
    }) : [];
    const completionVersionIds = [...new Set(completions.map((row) => row.contractVersionId))];
    const completionVersions = completionVersionIds.length ? await this.prisma.contractVersion.findMany({
      where: { id: { in: completionVersionIds } }, select: { id: true, contractId: true }
    }) : [];
    const completionContracts = completionVersions.length ? await this.prisma.contract.findMany({
      where: { id: { in: [...new Set(completionVersions.map((row) => row.contractId))] } }, select: { id: true, projectId: true }
    }) : [];
    const contractIdByCompletionVersionId = new Map(completionVersions.map((row) => [row.id, row.contractId]));
    const projectIdByCompletionContractId = new Map(completionContracts.map((row) => [row.id, row.projectId]));
    for (const completion of completions) {
      const contractId = contractIdByCompletionVersionId.get(completion.contractVersionId);
      const projectId = contractId ? projectIdByCompletionContractId.get(contractId) : undefined;
      if (projectId) ids.set(`contract_work_completion:${completion.id}`, projectId);
    }
    const [versions, settlements, payments, expenses, spotVersions, spotPayments, procurements] = await Promise.all([
      contractVersionIds.length
        ? this.prisma.contractVersion.findMany({
            where: { id: { in: contractVersionIds } },
            select: { id: true, contractId: true }
          })
        : Promise.resolve([]),
      settlementIds.length
        ? this.prisma.settlement.findMany({
            where: { id: { in: settlementIds } },
            select: { id: true, projectId: true }
          })
        : Promise.resolve([]),
      paymentIds.length
        ? this.prisma.paymentRequest.findMany({
            where: { id: { in: paymentIds } },
            select: { id: true, projectId: true }
          })
        : Promise.resolve([]),
      expenseIds.length
        ? this.prisma.projectExpenseRequest.findMany({
            where: { id: { in: expenseIds } },
            select: { id: true, projectId: true, expenseType: true, expenseSubtype: true }
          })
        : Promise.resolve([]),
      spotVersionIds.length
        ? this.prisma.spotProcurementVersion.findMany({
            where: { id: { in: spotVersionIds } },
            select: { id: true, procurementId: true }
          })
        : Promise.resolve([]),
      spotPaymentIds.length
        ? this.prisma.spotProcurementPayment.findMany({
            where: { id: { in: spotPaymentIds } },
            select: { id: true, projectId: true }
          })
        : Promise.resolve([]),
      procurementIds.length ? this.prisma.generalProcurement.findMany({ where: { id: { in: procurementIds } }, select: { id: true, projectId: true, requestProtocolVersion: true } }) : Promise.resolve([])
    ]);
    const [contracts, spotProcurements] = await Promise.all([
      versions.length
        ? this.prisma.contract.findMany({
            where: { id: { in: [...new Set(versions.map((version) => version.contractId))] } },
            select: { id: true, projectId: true }
          })
        : Promise.resolve([]),
      spotVersions.length
        ? this.prisma.spotProcurement.findMany({
            where: {
              id: { in: [...new Set(spotVersions.map((version) => version.procurementId))] }
            },
            select: { id: true, projectId: true }
          })
        : Promise.resolve([])
    ]);
    const projectIdByContractId = new Map(contracts.map((contract) => [contract.id, contract.projectId]));
    const projectIdBySpotProcurementId = new Map(
      spotProcurements.map((procurement) => [procurement.id, procurement.projectId])
    );

    for (const version of versions) {
      const projectId = projectIdByContractId.get(version.contractId);
      if (projectId) ids.set(`contract_version:${version.id}`, projectId);
    }
    for (const settlement of settlements) ids.set(`settlement:${settlement.id}`, settlement.projectId);
    for (const payment of payments) ids.set(`payment_request:${payment.id}`, payment.projectId);
    if (paymentPlanIds.length && typeof this.prisma.paymentPlan?.findMany === "function") {
      const plans = await this.prisma.paymentPlan.findMany({
        where: { id: { in: paymentPlanIds } },
        select: { id: true, projectId: true }
      });
      for (const plan of plans) ids.set(`project_fund_plan:${plan.id}`, plan.projectId);
    }
    for (const expense of expenses) {
      if (!isRetiredProjectEmployeeLoan(expense)) ids.set(`project_expense_request:${expense.id}`, expense.projectId);
    }
    for (const version of spotVersions) {
      const projectId = projectIdBySpotProcurementId.get(version.procurementId);
      if (projectId) ids.set(`spot_procurement_version:${version.id}`, projectId);
    }
    for (const payment of spotPayments) {
      ids.set(`spot_procurement_payment:${payment.id}`, payment.projectId);
    }

    for (const row of procurements) if (row.projectId && row.requestProtocolVersion !== 2) ids.set(`general_procurement:${row.id}`, row.projectId);
    if (temporaryAdvanceIds.length && this.prisma.temporaryContractAdvance?.findMany) {
      const advances = await this.prisma.temporaryContractAdvance.findMany({
        where: { id: { in: temporaryAdvanceIds } },
        select: { id: true, projectId: true }
      });
      for (const row of advances) {
        ids.set(`temporary_contract_advance:${row.id}`, row.projectId);
      }
    }
    if (
      temporaryAdvanceExpenseIds.length &&
      this.prisma.temporaryContractAdvanceExpenseConversion?.findMany
    ) {
      const conversions = await this.prisma.temporaryContractAdvanceExpenseConversion.findMany({
        where: { id: { in: temporaryAdvanceExpenseIds } },
        select: { id: true, advance: { select: { projectId: true } } }
      });
      for (const row of conversions) {
        ids.set(`temporary_contract_advance_expense_conversion:${row.id}`, row.advance.projectId);
      }
    }

    if (
      externalContractAppIds.length &&
      this.prisma.externalContractApplication?.findMany
    ) {
      const externalApps = await this.prisma.externalContractApplication.findMany({
        where: { id: { in: externalContractAppIds } },
        select: { id: true, projectId: true }
      });
      for (const row of externalApps) {
        ids.set(`external_contract_application:${row.id}`, row.projectId);
      }
    }

    const fundCaseKeys = instances
      .filter((instance) => instance.businessType === "fund_execution_case")
      .map((instance) => instance.businessId);
    if (fundCaseKeys.length && typeof this.prisma.fundExecutionCase?.findMany === "function") {
      const cases = await this.prisma.fundExecutionCase.findMany({
        where: { caseKey: { in: [...new Set(fundCaseKeys)] } },
        select: { caseKey: true }
      });
      for (const row of cases) {
        ids.set(`fund_execution_case:${row.caseKey}`, null);
      }
    }
    const financingQuotaIds = instances
      .filter((instance) => instance.businessType === "project_financing_quota")
      .map((instance) => instance.businessId);
    if (financingQuotaIds.length && typeof this.prisma.projectFinancingQuota?.findMany === "function") {
      const quotas = await this.prisma.projectFinancingQuota.findMany({
        where: { id: { in: financingQuotaIds } },
        select: { id: true, projectId: true }
      });
      for (const row of quotas) {
        ids.set(`project_financing_quota:${row.id}`, row.projectId);
      }
    }
    const settlementQuotaIds = instances
      .filter((instance) => instance.businessType === "project_settlement_exception_quota")
      .map((instance) => instance.businessId);
    if (settlementQuotaIds.length && typeof this.prisma.projectSettlementExceptionQuota?.findMany === "function") {
      const quotas = await this.prisma.projectSettlementExceptionQuota.findMany({
        where: { id: { in: settlementQuotaIds } },
        select: { id: true, projectId: true }
      });
      for (const row of quotas) {
        ids.set(`project_settlement_exception_quota:${row.id}`, row.projectId);
      }
    }
    const outboundLoanIds = instances
      .filter((instance) => instance.businessType === "outbound_loan")
      .map((instance) => instance.businessId);
    if (outboundLoanIds.length && typeof this.prisma.outboundLoan?.findMany === "function") {
      const outboundLoans = await this.prisma.outboundLoan.findMany({
        where: { id: { in: outboundLoanIds } },
        select: { id: true, projectId: true }
      });
      for (const row of outboundLoans) {
        ids.set(`outbound_loan:${row.id}`, row.projectId);
      }
    }
    const outboundLoanWriteOffIds = instances
      .filter((instance) => instance.businessType === "outbound_loan_write_off")
      .map((instance) => instance.businessId);
    if (
      outboundLoanWriteOffIds.length &&
      typeof this.prisma.outboundLoanWriteOff?.findMany === "function"
    ) {
      const writeOffs = await this.prisma.outboundLoanWriteOff.findMany({
        where: { id: { in: outboundLoanWriteOffIds } },
        select: { id: true, projectId: true }
      });
      for (const row of writeOffs) {
        ids.set(`outbound_loan_write_off:${row.id}`, row.projectId);
      }
    }
    const batchCorrectionIds = instances
      .filter((instance) => instance.businessType === "actual_purchase_batch_correction")
      .map((instance) => instance.businessId);
    if (
      batchCorrectionIds.length &&
      typeof this.prisma.actualPurchaseBatchCorrection?.findMany === "function"
    ) {
      const corrections = await this.prisma.actualPurchaseBatchCorrection.findMany({
        where: { id: { in: batchCorrectionIds } },
        select: { id: true, batch: { select: { projectId: true, status: true } } }
      });
      for (const row of corrections) {
        if (row.batch?.status === "voided") continue;
        ids.set(`actual_purchase_batch_correction:${row.id}`, row.batch?.projectId ?? null);
      }
    }

    return ids;
  }

  private async scopedSpotDelegateNode(instance: {id: string; businessType: string; status: string; frozenNodes: unknown; currentNodeIndex: number}, projectId: string | undefined, userId: string): Promise<ApprovalNode | null> {
    if (instance.businessType !== "spot_procurement_version" || !projectId) return null;
    const indexes = await scopedSpotDutyNodeIndexes(this.prisma as never, instance, projectId, userId);
    return indexes.length && Array.isArray(instance.frozenNodes) ? instance.frozenNodes[indexes[0]] as ApprovalNode : null;
  }

  /** 并联/串联V2合同履约职责：被委托人可能不持有冻结岗位，按全局委托解析其当前可办节点。 */
  private async scopedContractDutyNode(instance: {businessType: string; status: string; frozenNodes: unknown; currentNodeIndex: number},
    projectId: string | undefined, userId: string, evaluatedAt = new Date(), delegatorCache?: DelegatorTodoCache): Promise<ApprovalNode | null> {
    if (instance.businessType !== "contract_work_completion" || !projectId ||
        (!isParallelApprovalRound(instance.frozenNodes) && !isSerialApprovalRound(instance.frozenNodes))) return null;
    for (const index of activeApprovalNodeIndexes(instance.frozenNodes, instance.currentNodeIndex)) {
      const node = (instance.frozenNodes as unknown[])[index] as ApprovalNode;
      if (await this.hasDelegatedApprovalTodo(userId, projectId, node, evaluatedAt, delegatorCache)) return node;
    }
    return null;
  }

  private async currentContractApprovalTodo(instance: ApprovalInstanceForWorkItem, detail: ApprovalBusinessDetail, userId: string) {
    const version = detail.contractApprovalVersion;
    const nodes = instance.frozenNodes;
    const snapshot = contractRoundSubmissionSnapshot(nodes);
    if (!detail.projectId || version?.status !== "in_approval" || instance.flowType !== "contract.approve" ||
        (!isParallelApprovalRound(nodes) && !isSerialApprovalRound(nodes)) || snapshot?.contractVersionId !== instance.businessId ||
        snapshot.documentContentRevision !== version.documentContentRevision ||
        snapshot.documentContentFingerprint !== version.documentContentFingerprint) return null;

    const originators = await resolveContractOriginators(this.prisma, instance.businessId, nodes).catch(error => {
      if (error instanceof ConflictException) return null;
      throw error;
    });
    if (!originators) return null;
    const selfReview = instance.applicantUserId === userId || originators.includes(userId);
    for (const index of activeApprovalNodeIndexes(nodes, instance.currentNodeIndex)) {
      const identity = await contractParallelDutyIdentity(this.prisma, instance, detail.projectId, userId, index, false);
      if (identity && (!selfReview || identity.representedUserId === userId)) {
        return { index, node: (nodes as unknown[])[index] as ApprovalNode };
      }
    }
    return null;
  }

  private currentApprovalNodeWithIndex(
    frozenNodes: unknown,
    index: number,
    roleKeys: RoleKey[] = [],
    userId?: string,
    supportsIndirect = false,
    actorRoleScopes?: ApprovalActorRoleScopes
  ): { index: number; node: ApprovalNode } | null {
    if (hasVersionedApprovalNodes(frozenNodes) && !isParallelApprovalRound(frozenNodes)) return null;
    if (isParallelApprovalRound(frozenNodes)) {
      index = activeApprovalNodeIndexes(frozenNodes, index).find((candidate) => {
        const candidateNode = frozenNodes[candidate] as ApprovalNode;
        return supportsIndirect && userId
          ? this.canActOnApprovalNode(candidateNode, roleKeys, userId, actorRoleScopes)
          : this.hasDirectRoleTodo(candidateNode, roleKeys);
      }) ?? -1;
    }
    if (!Array.isArray(frozenNodes)) {
      return null;
    }

    const node = frozenNodes[index] as ApprovalNode | undefined;
    return node ? { index, node } : null;
  }

  private currentApprovalNode(
    frozenNodes: unknown,
    index: number,
    roleKeys: RoleKey[] = [],
    userId?: string,
    supportsIndirect = false,
    actorRoleScopes?: ApprovalActorRoleScopes
  ): ApprovalNode | null {
    return (
      this.currentApprovalNodeWithIndex(
        frozenNodes,
        index,
        roleKeys,
        userId,
        supportsIndirect,
        actorRoleScopes
      )?.node ?? null
    );
  }

  private async findParallelDelegatedApprovalNode(
    instance: Pick<ApprovalInstanceForWorkItem, "businessType" | "businessId" | "frozenNodes" | "currentNodeIndex">,
    projectId: string,
    userId: string,
    evaluatedAt: Date,
    delegatorCache?: DelegatorTodoCache
  ): Promise<ApprovalNode | null> {
    if (!isParallelApprovalRound(instance.frozenNodes)) return null;
    for (const index of activeApprovalNodeIndexes(instance.frozenNodes, instance.currentNodeIndex)) {
      const node = instance.frozenNodes[index] as ApprovalNode | undefined;
      if (!node) continue;
      if (await this.hasDelegatedApprovalTodo(userId, projectId, node, evaluatedAt, delegatorCache, instance)) {
        return node;
      }
    }
    return null;
  }

  private activeApprovalWhere(): Prisma.ApprovalInstanceWhereInput {
    return {
      OR: [
        {
          status: "in_progress",
          businessType: { in: [...LEGACY_APPROVAL_TYPES] }
        },
        {
          status: "approval_pending",
          businessType: {
            in: [
              ...SPOT_APPROVAL_TYPES,
              "outbound_loan",
              "outbound_loan_write_off"
            ]
          }
        }
      ]
    };
  }

  private async canActOnProcurementNode(node: ApprovalNode, userId: string, projectId: string | null) {
    try {
      const actor = projectId ? await generalProcurementActor(this.prisma, new ProjectVisibilityService(this.prisma), userId, projectId) : await generalRequestActor(this.prisma, new ProjectVisibilityService(this.prisma), userId, null);
      const identity = resolveApprovalReviewIdentity({ node, actorUserId: userId, actorRoleKeys: [...actor.globalRoleKeys, ...actor.projectRoleKeys], actorRoleScopes: actor });
      return Boolean(identity && !identity.viaAssignment);
    } catch (error) {
      if (error instanceof ForbiddenException) return false;
      throw error;
    }
  }

  private supportsIndirectApproval(businessType: string) {
    return (
      businessType !== "general_procurement" &&
      businessType !== "expense_claim" &&
      businessType !== "project_expense_request" &&
      businessType !== "spot_procurement_version" &&
      businessType !== "spot_procurement_payment" &&
      businessType !== "actual_purchase_batch_correction"
    );
  }

  private canShowApplicantApprovalTodo(
    instance: Pick<ApprovalInstanceForWorkItem, "businessType" | "applicantUserId" | "frozenNodes">,
    node: ApprovalNode,
    roleKeys: RoleKey[],
    userId: string,
    actorRoleScopes?: ApprovalActorRoleScopes,
    detail?: ApprovalBusinessDetail,
    nodeIndex?: number
  ) {
    if (instance.applicantUserId !== userId) {
      return true;
    }
    if (
      SPOT_APPROVAL_TYPES.includes(
        instance.businessType as (typeof SPOT_APPROVAL_TYPES)[number]
      )
    ) {
      return requiresApprovalSelfReviewConfirmation({
        applicantUserId: instance.applicantUserId,
        actorUserId: userId,
        actorRoleKeys: roleKeys,
        nodeRoleKeys: this.stringArray(node.roleKeys) as RoleKey[]
      });
    }
    if (instance.businessType === "company_transfer") {
      return false;
    }
    const identity = resolveApprovalReviewIdentity({
      node,
      actorUserId: userId,
      actorRoleKeys: roleKeys,
      ...(actorRoleScopes ? { actorRoleScopes } : {})
    });
    if (!identity) {
      return false;
    }
    if (instance.businessType === "fund_execution_case") {
      return true;
    }
    if (instance.businessType === "project_financing_quota") {
      return (
        detail?.requestedByRoleKey === "finance_director" &&
        nodeIndex === 0 &&
        identity.approvedRoleKey === "finance_director" &&
        identity.representedUserId === userId &&
        !identity.viaAssignment
      );
    }
    if (instance.businessType === "project_settlement_exception_quota") {
      return identity.representedUserId === userId && !identity.viaAssignment;
    }
    // 其余 ApprovalInstance：申请人仅在本人直接持岗办理时允许自审（经转审/委托或无直接岗位则会被后端 403 拦截）。
    return (
      identity.representedUserId === userId &&
      !identity.viaAssignment &&
      roleKeys.includes(identity.approvedRoleKey) &&
      identity.approvedRoleKey !== "super_admin"
    );
  }

  private canActOnApprovalNode(
    node: ApprovalNode,
    roleKeys: RoleKey[],
    userId: string,
    actorRoleScopes?: ApprovalActorRoleScopes
  ) {
    return Boolean(resolveApprovalReviewIdentity({
      node,
      actorUserId: userId,
      actorRoleKeys: roleKeys,
      ...(actorRoleScopes ? { actorRoleScopes } : {})
    }));
  }

  private hasDirectRoleTodo(node: ApprovalNode, roleKeys: RoleKey[]) {
    const approvedRoleKeys = new Set(this.stringArray(node.approvedRoleKeys));
    return this.stringArray(node.roleKeys).some(
      (role) => !approvedRoleKeys.has(role) && roleKeys.includes(role as RoleKey)
    );
  }

  private hasAssignmentTodo(node: ApprovalNode, userId: string) {
    const approvedRoleKeys = new Set(this.stringArray(node.approvedRoleKeys));
    const assignments = Array.isArray(node.assignments)
      ? (node.assignments as ApprovalAssignment[])
      : [];
    return assignments.some((assignment) => {
      if (assignment.toUserId !== userId || typeof assignment.fromRoleKey !== "string") {
        return false;
      }
      if (approvedRoleKeys.has(assignment.fromRoleKey)) return false;
      return Boolean(resolveApprovalReviewIdentity({
        node,
        actorUserId: userId,
        actorRoleKeys: []
      }));
    });
  }

  private async hasDelegatedApprovalTodo(
    userId: string,
    projectId: string,
    node: ApprovalNode,
    evaluatedAt: Date,
    cache?: DelegatorTodoCache,
    instance?: Pick<ApprovalInstanceForWorkItem, "businessType" | "businessId">
  ): Promise<boolean> {
    const globalDelegatorIds = await (
      cache
        ? (cache.delegatorIdsPromise ??= activeApprovalDelegatorIds(this.prisma, userId, evaluatedAt))
        : activeApprovalDelegatorIds(this.prisma, userId, evaluatedAt)
    );
    let scopedDelegatorIds: string[] = [];
    if (
      instance?.businessType === "fund_execution_case" &&
      typeof this.prisma.approvalDelegation?.findMany === "function"
    ) {
      const scopedRows = await this.prisma.approvalDelegation.findMany({
        where: {
          toUserId: userId,
          enabled: true,
          actionKey: "fund_execution_case.approve",
          resourceType: "fund_execution_case",
          resourceId: instance.businessId,
          startsAt: { lte: evaluatedAt },
          endsAt: { gt: evaluatedAt }
        },
        select: { fromUserId: true }
      });
      scopedDelegatorIds = scopedRows.map((row) => row.fromUserId);
    }
    const delegatorIds = [...new Set([...globalDelegatorIds, ...scopedDelegatorIds])];
    if (!delegatorIds.length) return false;
    const activeDelegators = await Promise.all(delegatorIds.map(async (delegatorId) => {
      let roleKeysPromise: Promise<RoleKey[]>;
      if (cache) {
        const key = `${delegatorId}\u0000${projectId}`;
        const cached = cache.roleKeysByKey.get(key);
        if (cached) {
          roleKeysPromise = cached;
        } else {
          roleKeysPromise = this.roleKeysForUserProject(delegatorId, projectId);
          cache.roleKeysByKey.set(key, roleKeysPromise);
        }
      } else {
        roleKeysPromise = this.roleKeysForUserProject(delegatorId, projectId);
      }
      return {
        userId: delegatorId,
        roleKeys: await roleKeysPromise
      };
    }));
    return Boolean(resolveApprovalReviewIdentity({
      node,
      actorUserId: userId,
      actorRoleKeys: [],
      activeDelegators
    }));
  }

  private async activeFundsDelegatorIds(
    tx: Prisma.TransactionClient,
    userId: string,
    delegatorIds: string[],
    read: <T>(reader: (take: number) => Promise<T[]>) => Promise<T[]>
  ): Promise<string[]> {
    const users = await read((take) => tx.user.findMany({
      where: { id: { in: [userId, ...delegatorIds] } },
      select: { id: true, isActive: true },
      orderBy: { id: "asc" },
      take
    }));
    const activeUserIds = new Set(
      users.filter((user) => user.isActive).map((user) => user.id)
    );
    if (!activeUserIds.has(userId)) return [];
    return delegatorIds.filter((delegatorId) => activeUserIds.has(delegatorId));
  }

  private async fundsDelegatorRoles(
    tx: Prisma.TransactionClient,
    delegatorIds: string[],
    projectIds: string[],
    read: <T>(reader: (take: number) => Promise<T[]>) => Promise<T[]>
  ): Promise<FundsDelegatorRoleIndex> {
    const globalPositions = await read((take) => tx.userPosition.findMany({
      where: { userId: { in: delegatorIds }, projectId: null },
      select: { userId: true, positionId: true, projectId: true },
      orderBy: { id: "asc" },
      take
    }));
    const projectPositions = await read((take) => tx.userPosition.findMany({
      where: {
        userId: { in: delegatorIds },
        projectId: { in: projectIds }
      },
      select: { userId: true, positionId: true, projectId: true },
      orderBy: { id: "asc" },
      take
    }));
    const projectMembers = await read((take) => tx.projectMember.findMany({
      where: { userId: { in: delegatorIds }, projectId: { in: projectIds } },
      select: { userId: true, projectId: true, positionKey: true },
      orderBy: { id: "asc" },
      take
    }));
    const positionIds = Array.from(new Set(
      [...globalPositions, ...projectPositions].map((position) => position.positionId)
    ));
    const positions = positionIds.length
      ? await read((take) => tx.position.findMany({
          where: { id: { in: positionIds } },
          select: { id: true, key: true },
          orderBy: { id: "asc" },
          take
        }))
      : [];
    const positionKeyById = new Map(
      positions.map((position) => [position.id, position.key as RoleKey])
    );
    const globalKeysByUserId = new Map<string, RoleKey[]>();
    for (const position of globalPositions) {
      const role = positionKeyById.get(position.positionId);
      if (!role) continue;
      globalKeysByUserId.set(position.userId, [
        ...(globalKeysByUserId.get(position.userId) ?? []),
        role
      ]);
    }
    const localKeysByUserProject = new Map<string, RoleKey[]>();
    for (const position of projectPositions) {
      if (!position.projectId) continue;
      const role = positionKeyById.get(position.positionId);
      if (!role) continue;
      const key = `${position.userId}\u0000${position.projectId}`;
      localKeysByUserProject.set(key, [
        ...(localKeysByUserProject.get(key) ?? []),
        role
      ]);
    }
    for (const member of projectMembers) {
      const key = `${member.userId}\u0000${member.projectId}`;
      localKeysByUserProject.set(key, [
        ...(localKeysByUserProject.get(key) ?? []),
        member.positionKey as RoleKey
      ]);
    }
    const globalUserIdsByRole = new Map<RoleKey, Set<string>>();
    for (const [delegatorId, roleKeys] of globalKeysByUserId) {
      for (const role of resolveEffectiveRoleKeys(roleKeys)) {
        appendMapValue(globalUserIdsByRole, role, delegatorId);
      }
    }
    const localUserIdsByProjectRole = new Map<string, Set<string>>();
    for (const [userProjectKey, roleKeys] of localKeysByUserProject) {
      const separator = userProjectKey.indexOf("\u0000");
      const delegatorId = userProjectKey.slice(0, separator);
      const projectId = userProjectKey.slice(separator + 1);
      for (const role of roleKeys) {
        appendMapValue(
          localUserIdsByProjectRole,
          `${projectId}\u0000${role}`,
          delegatorId
        );
      }
    }
    return {
      globalKeysByUserId,
      localKeysByUserProject,
      globalUserIdsByRole,
      localUserIdsByProjectRole
    };
  }

  private async roleKeysForUserProject(userId: string, projectId: string): Promise<RoleKey[]> {
    const [globalPositions, projectPositions, projectMembers] = await Promise.all([
      this.prisma.userPosition.findMany({ where: { userId, projectId: null } }),
      projectId ? this.prisma.userPosition.findMany({ where: { userId, projectId } }) : Promise.resolve([]),
      projectId ? this.prisma.projectMember.findMany({ where: { userId, projectId } }) : Promise.resolve([])
    ]);
    const positionIds = Array.from(
      new Set([...globalPositions, ...projectPositions].map((position) => position.positionId))
    );
    const positions = positionIds.length
      ? await this.prisma.position.findMany({ where: { id: { in: positionIds } } })
      : [];
    const positionKeyById = new Map(positions.map((position) => [position.id, position.key as RoleKey]));
    const globalRoleKeys = globalPositions
      .map((position) => positionKeyById.get(position.positionId))
      .filter((role): role is RoleKey => Boolean(role));
    const projectRoleKeys = [
      ...projectPositions
        .map((position) => positionKeyById.get(position.positionId))
        .filter((role): role is RoleKey => Boolean(role)),
      ...projectMembers.map((member) => member.positionKey as RoleKey)
    ];

    return resolveEffectiveRoleKeys(globalRoleKeys, projectRoleKeys);
  }

  private stringArray(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  }

  private async loadCurrentUserName(userId: string): Promise<string | null> {
    if (typeof this.prisma.user?.findUnique !== "function") return null;
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { name: true }
    });
    return cleanOptionalText((user as { name?: string | null } | null)?.name);
  }

  private approvalNodeName(node: ApprovalNode) {
    return formatApprovalNodeName(node);
  }

  private approvalActionLabel(action: string) {
    const labels: Record<string, string> = {
      submit: "提交",
      approve: "同意",
      reject: "驳回",
      reject_previous: "退回上一步",
      return_to_previous: "退回上一节点",
      return_to_applicant: "退回申请人",
      transfer: "转审",
      delegate: "委托",
      withdraw: "撤回",
      void: "作废",
      remind: "催办",
      node_skipped: "自动跳过",
      payer_changed_reapproval: "变更付款主体重审"
    };
    return labels[action] ?? sanitizeApprovalDisplayText(action, "已办理");
  }

  private async directDraftPresentations(versions: Array<{
    id: string; contractId: string; numericProtocolVersion: number; changeType: string;
    draftData: Prisma.JsonValue; amountYuan: Prisma.Decimal | null;
  }>) {
    const inputs = versions.map(version => ({ version, input: this.directDraftInput(version) }));
    const invalid = { businessCode: "编号待核对", amountText: "金额待核对", invalid: true };
    const result = new Map<string, { businessCode: string; amountText: string; invalid: boolean }>();
    for (const { version, input } of inputs) if (input) result.set(version.id, invalid);
    const candidates = inputs.filter(row => row.input?.valid);
    // Fixed 30-pair/60-parameter chunks, sequential: no unbounded per-version fan-out.
    for (let offset = 0; offset < candidates.length; offset += 30) {
      const chunk = candidates.slice(offset, offset + 30);
      try {
        const rows = await this.prisma.$queryRaw<unknown>(Prisma.sql`
          SELECT "id", "contractId", "originalSignedNumber" FROM public."ContractVersion"
          WHERE "status" = 'draft' AND ("id", "contractId") IN (${Prisma.join(chunk.map(({ version }) => Prisma.sql`(${version.id}, ${version.contractId})`))})
        `);
        if (!Array.isArray(rows) || rows.length !== chunk.length) continue;
        const numbers = new Map<string, string | null>();
        let valid = true;
        for (const row of rows as unknown[]) {
          if (!row || typeof row !== "object" || Array.isArray(row) ||
            Object.keys(row).sort().join(",") !== "contractId,id,originalSignedNumber" ||
            !("id" in row) || typeof row.id !== "string" || numbers.has(row.id) ||
            !("contractId" in row) || !chunk.some(({ version }) => version.id === row.id && version.contractId === row.contractId) ||
            !("originalSignedNumber" in row) ||
            (row.originalSignedNumber !== null && (typeof row.originalSignedNumber !== "string" || row.originalSignedNumber === ""))) {
            valid = false; break;
          }
          numbers.set(row.id, row.originalSignedNumber);
        }
        if (!valid) continue;
        for (const { version, input } of chunk) if (input?.valid && numbers.has(version.id)) {
          result.set(version.id, { businessCode: numbers.get(version.id) ?? "未注明编号", amountText: input.amountText, invalid: false });
        }
      } catch {
        // A missing column/permission or malformed batch leaves this chunk visibly awaiting verification.
      }
    }
    return result;
  }

  private directDraftInput(version: {
    numericProtocolVersion: number; changeType: string; draftData: Prisma.JsonValue; amountYuan: Prisma.Decimal | null;
  }) {
    const draft = version.draftData;
    if (!draft || typeof draft !== "object" || Array.isArray(draft) ||
      !Object.prototype.hasOwnProperty.call(draft, "directSigningInput")) return null;
    const invalid = { valid: false as const };
    const marker = draft.directSigningInput;
    const basics = draft.contractBasics;
    if (version.numericProtocolVersion !== 2 || version.changeType !== "original" ||
      !marker || typeof marker !== "object" || Array.isArray(marker) ||
      marker.protocolVersion !== 1 || marker.source !== "direct_signed" || marker.relationship !== "outside" ||
      !basics || typeof basics !== "object" || Array.isArray(basics) || basics.relationship !== "outside") return invalid;
    if (Object.keys(marker).sort().join(",") !== "counterpartyParty,enterpriseParty,fixedPaymentTermsVersionId,protocolVersion,relationship,signedOn,source") return invalid;
    const partyShape = (value: Prisma.JsonValue | undefined) => value === null ||
      (value !== undefined && typeof value === "object" && !Array.isArray(value) &&
        Object.keys(value).sort().join(",") === "displayOrder,roleKey" &&
        typeof value.roleKey === "string" && value.roleKey.length > 0 &&
        typeof value.displayOrder === "number" && Number.isSafeInteger(value.displayOrder) && value.displayOrder >= 0);
    if (!partyShape(marker.enterpriseParty) || !partyShape(marker.counterpartyParty) ||
      !(marker.fixedPaymentTermsVersionId === null ||
        (typeof marker.fixedPaymentTermsVersionId === "string" && marker.fixedPaymentTermsVersionId.length > 0))) return invalid;
    if (marker.signedOn !== null) {
      if (typeof marker.signedOn !== "string" || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/u.test(marker.signedOn)) return invalid;
      const [year, month, day] = marker.signedOn.split("-").map(Number);
      const days = [31, year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
      if (year < 1 || month < 1 || month > 12 || day < 1 || day > days[month - 1]) return invalid;
    }
    const amount = version.amountYuan;
    if (amount !== null && (!amount.isFinite() || amount.isNegative() || amount.decimalPlaces() > 4)) return invalid;
    return { valid: true as const, amountText: amount === null ? "金额待确定" : `¥${amount.toFixed(4)}` };
  }

  private amountText(amountCents: bigint) {
    return `¥${formatMoneyCentsAsYuan(dbMoneyToBigInt(amountCents, "金额"))}`;
  }

  private stayedText(value: Date) {
    return formatStayedDuration(value, new Date());
  }

  private approvalTargetPath(counts: {
    contract: number;
    settlement: number;
    payment: number;
    expense: number;
    spotProcurement: number;
    spotPayment: number;
    procurement: number;
    procurementPayment: number;
    reimbursement: number;
    incidentalExpense: number;
    fundExecution?: number;
    quota?: number;
    batchCorrection?: number;
  }) {
    if (
      counts.reimbursement > 0 ||
      counts.incidentalExpense > 0 ||
      counts.procurement > 0 ||
      counts.procurementPayment > 0 ||
      (counts.fundExecution ?? 0) > 0 ||
      (counts.quota ?? 0) > 0 ||
      (counts.batchCorrection ?? 0) > 0
    ) {
      return "/审批中心";
    }
    if (counts.payment > 0) return "/付款管理";
    if (counts.settlement > 0) return "/结算管理";
    if (counts.expense > 0) return "/项目经营";
    if (counts.spotPayment > 0) return "/零星材料付款工作台";
    if (counts.spotProcurement > 0) return "/零星采购工作台";
    return "/合同管理";
  }
}

function projectExpenseApprovalTitle(expenseType: string) {
  if (expenseType === "reimbursement") return "报销审批";
  if (expenseType === "spot_purchase") return "零星采购审批";
  return "项目支出审批";
}

function roleScopesFingerprint(
  scopes: readonly ProjectRoleScope[] & { [scopeGlobalRoleKeys]?: readonly RoleKey[] }
): string {
  const globalPart = [...new Set(scopes[scopeGlobalRoleKeys] ?? [])].sort().join(",");
  const projectPart = scopes
    .map((scope) => `${scope.projectId}:${[...scope.roleKeys].sort().join(",")}`)
    .sort()
    .join("|");
  return `${globalPart}#${projectPart}`;
}

async function runBounded<T>(
  tasks: ReadonlyArray<() => Promise<T>>,
  concurrency: number
): Promise<T[]> {
  if (!tasks.length) return [];
  const limit = Math.max(1, Math.min(concurrency, tasks.length));
  const results = new Array<T>(tasks.length);
  let nextIndex = 0;
  const worker = async () => {
    for (;;) {
      const current = nextIndex;
      nextIndex += 1;
      if (current >= tasks.length) return;
      results[current] = await tasks[current]!();
    }
  };
  await Promise.all(Array.from({ length: limit }, () => worker()));
  return results;
}
