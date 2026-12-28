import { NOTION_BILL_KEY, SIMPLE_FORM_KEY, normalizeNotionBill, simpleContractPdfName, simpleText } from "../contract-html-document/contract-simple-workbench.types";
import { isRetiredWageOutflow } from "../fund-execution/fund-execution-wage-retirement";
import {
  evaluateContractAdvanceWarning,
  loadContractAdvanceCapacitySnapshot,
  resolveContractAdvanceLimitCents,
  type ContractAdvanceWarning
} from "../payment/contract-advance-capacity";
import { resolveContractPaymentAgreementText } from "../contract/contract-payment-agreement";
import { PAYMENT_TEXT_AGREEMENT_BASIS, readTextAgreementContractLimit } from "../payment/payment-text-agreement";
import { isRetiredProjectEmployeeLoan } from "../project-expense/project-employee-loan-retirement";
import { isPendingLegacyContractCutover, readLegacyContractSignature } from "../contract/contract-approval-cutover";
import { isDeepStrictEqual } from "node:util";
import { isReturnToPreviousAction } from "@jiangkong/shared-domain";
import { contractPendingApprovalSnapshot, contractRoundSubmissionSnapshot } from "../contract/contract-parallel-duty-access";
import { hasVersionedApprovalNodes, isParallelApprovalRound } from "./parallel-approval-protocol";
import { ApprovalProgressService } from "./approval-progress.service";
import { approvalDate as formatDate, approvalDateTime as formatDateTime } from "./approval-date";
import { closeApprovalPdfBrowser, renderApprovalFormV3Pdf } from "./approval-pdf-html-renderer";
import {
  APPROVAL_PDF_ROLE_LABELS,
  approvalPdfActionLabel,
  approvalPdfContractTypeLabel,
  approvalPdfPaymentMethodLabel,
  approvalPdfRoleLabel,
  approvalPdfSpotPaymentTypeLabel
} from "./approval-pdf-labels";
import { buildV3DocumentFromRenderInput, type ProjectFundPlanPdfData } from "./approval-pdf-v3-mapper";
import { additionalApprovalFacts, ADDITIONAL_APPROVAL_TITLES, type ApprovalBusinessFacts } from "./approval-business-facts";
import {
  resolveRetainedApprovalTargetPath,
  retainedApprovalSummaryWithMeta,
  type RetainedApprovalSummary
} from "./retained-approval-summary";
import { shanghaiDateKey } from "../core-flow/ledger-export-query";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import {
  EXPENSE_FORM_V7_MARKER,
  formalApprovalMarkerForBusinessType,
  isCurrentFormalApprovalPdf,
  markFormalApprovalPdf,
  watermarkApprovalPdf,
  watermarkApprovalPdfDocument
} from "./approval-pdf-watermark";
import { applyDynamicPdfWatermark, buildDynamicPdfWatermarkLines } from "../common/pdf-watermark";
import {
  CONTRACT_RELATIONSHIP_LABELS,
  PAYMENT_PLAN_PERIOD_TYPE_LABELS,
  PAYMENT_PLAN_SOURCE_TYPE_LABELS,
  downstreamContractRelationship,
  isContractRelationship,
  type PaymentPlanPeriodType,
  type PaymentPlanSourceType
} from "@jiangkong/shared-domain";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Injectable,
  NotFoundException,
  type OnModuleDestroy,
  Optional
} from "@nestjs/common";
import { Prisma, type ApprovalInstance, type PdfDocument } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { PDFDocument as PdfLibDocument } from "pdf-lib";
import {
  canUseCurrentContractApprovalForm,
  type RoleKey
} from "@jiangkong/shared-domain";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { PrismaService } from "../database/prisma.service";
import { FileService } from "../file/file.service";
import { dbMoneyToBigInt, formatMoneyCentsAsYuan } from "../money/decimal-money";
import { finalApprovalEvidence, approvalEvidenceMetadata, settlementApprovalActionSetHash, type ApprovalEvidenceAction } from "./approval-evidence";
import { paymentParallelRoundEvidence } from "../payment/ordinary-payment-parallel";
import { verifyApprovalSignatureSnapshot } from "./approval-signature-snapshot";
import { SpotProcurementAccessService } from "../spot-procurement/spot-procurement-access.service";
import {
  renderExpenseClaimApprovalForm,
  type ExpenseClaimApprovalFormInput
} from "../expense-claim/expense-claim-approval-form-renderer";
import {
  renderSpotProcurementApprovalForm,
  SPOT_PROCUREMENT_APPROVAL_ORIGINAL_TEMPLATE_KEY,
  type ApprovalSignature,
  type SpotProcurementApprovalFormInput
} from "../spot-procurement/spot-procurement-form-renderer";

const APPROVAL_FORM_TEMPLATE_KEY = "approval_form";
const VOIDED_TEMPORARY_ADVANCE_PDF_MARKER = "建工智管审批单V6-已作废";
const RETIRED_EMPLOYEE_LOAN_ARCHIVE = "历史员工借款缺少归档审批单，已停止补生成";
const RETIRED_WAGE_OUTFLOW_ARCHIVE = "历史工资出款缺少归档审批单，已停止补生成";
const SPOT_PROCUREMENT_APPROVAL_TYPES = new Set([
  "spot_procurement_version",
  "spot_procurement_payment"
]);
const APPROVAL_ROUND_ACTIVE_STATUSES = new Set(["in_progress", "approval_pending"]);
const GENERATION_CLAIM_STALE_MS = 120_000;
const GENERATION_WAIT_ATTEMPTS = 30;
const GENERATION_WAIT_INTERVAL_MS = 100;

interface ContractApprovalFormRenderToken {
  approvalInstanceId: string;
  approvalInstanceUpdatedAt: number;
  versionStatus: string;
  draftRevision: number;
  versionUpdatedAt: number;
}

type ApprovalFormClient = Prisma.TransactionClient;

interface ApprovalFormFreezeToken {
  approvalInstanceId: string;
  approvalInstanceUpdatedAt: string;
  latestActionLogId: string | null;
  businessStatus?: string | null;
  businessUpdatedAt?: string | null;
}

type SpotPaymentSettlementDiscrepancy = {
  id: string;
  procurementId: string;
  procurementVersionId: string;
  status: string;
  actualCostCentsSnapshot: bigint;
  shortageAmountCents: bigint;
  canceledUnexecutedAmountCents: bigint;
  overpaidAmountCents: bigint;
  resolutionType: string | null;
  supplierBalanceEntryId: string | null;
  updatedAt: Date;
};

type SpotPaymentSettlementRefund = {
  id: string;
  discrepancyId: string;
  procurementId: string;
  amountCents: bigint;
  receivedAt: Date;
  refundMethod: string;
  voucherFileId: string;
};

type SpotPaymentSettlementBalanceEntry = {
  id: string;
  procurementId: string | null;
  entryType: string;
  availableDeltaCents: bigint;
  reservedDeltaCents: bigint;
};

type SpotPaymentSettlementFacts = {
  discrepancy: SpotPaymentSettlementDiscrepancy | null;
  refund: SpotPaymentSettlementRefund | null;
  supplierBalanceEntry:
    | SpotPaymentSettlementBalanceEntry
    | null;
};

// 审批路线节点（与各业务 service 的 frozenNodes 形态一致：name/mode/roleKeys）
interface FrozenNode {
  name: string;
  mode: string;
  roleKeys: RoleKey[];
}

interface FrozenApprovalRelationship {
  kind: "transfer" | "delegate";
  fromUserId: string;
  toUserId: string;
  fromRoleKey: string;
}

const ROLE_LABELS = APPROVAL_PDF_ROLE_LABELS;

const EXTRA_APPROVAL_TITLES: Record<string, string> = {
  necessary_expense_reserve: "必要费用准备审批单",
  project_fund_dispute: "项目资金争议审批单",
  fund_account_balance_registration: "资金账户余额复核单",
  registered_principal_return: "垫资本金归还审批单",
  actual_purchase_batch_correction: "实际采购批次更正审批单",
  contract_work_completion: "履约确认审批单"
};

function normalizeApprovalFrozenNodes(businessType: string, frozenNodes: unknown): unknown {
  if (
    businessType === "actual_purchase_batch_correction" &&
    Array.isArray(frozenNodes) &&
    frozenNodes.length > 0 &&
    frozenNodes.every(
      (node) =>
        node &&
        typeof node === "object" &&
        !Array.isArray(node) &&
        (node as Record<string, unknown>).protocolVersion === 1 &&
        !("executionMode" in node)
    )
  ) {
    return frozenNodes.map((node) => {
      const rest = { ...(node as Record<string, unknown>) };
      delete rest.protocolVersion;
      return rest;
    });
  }
  return frozenNodes;
}

export function pendingSerialApprovalEvidence<T extends ApprovalEvidenceAction>(
  frozenNodes: unknown,
  logs: readonly T[]
): T[] {
  if (!Array.isArray(frozenNodes) || !frozenNodes.length) return [];
  const nodes = frozenNodes.map((raw) => {
    const node = approvalEvidenceMetadata(raw);
    const mode = node.mode === "all" ? "all" : "any";
    const roleKeys = Array.isArray(node.roleKeys)
      ? node.roleKeys.filter((role): role is string => typeof role === "string" && role.trim().length > 0)
      : [];
    return { mode, roleKeys };
  });
  const buckets: T[][] = nodes.map(() => []);
  const completedRoles: Set<string>[] = nodes.map(() => new Set<string>());
  let cursor = 0;

  const clearFrom = (startIndex: number) => {
    const from = Math.max(0, Math.min(startIndex, nodes.length));
    for (let i = from; i < nodes.length; i += 1) {
      buckets[i].length = 0;
      completedRoles[i].clear();
    }
  };

  const hasRenderableSignature = (log: T): boolean => {
    const meta = approvalEvidenceMetadata(log.metadata);
    return Boolean(
      log.actorUserId &&
      log.signatureFileIdSnapshot &&
      log.signatureVersionIdSnapshot &&
      /^[a-f0-9]{64}$/iu.test(log.signatureSha256Snapshot ?? "") &&
      typeof meta.approverName === "string" &&
      meta.approverName.trim()
    );
  };

  for (const log of logs) {
    if (["submit", "resubmit", "payer_changed_reapproval"].includes(log.action)) {
      clearFrom(0);
      cursor = 0;
    } else if (isReturnToPreviousAction(log.action)) {
      const meta = approvalEvidenceMetadata(log.metadata);
      const explicitTarget =
        typeof meta.returnToNodeIndex === "number" && Number.isInteger(meta.returnToNodeIndex)
          ? meta.returnToNodeIndex
          : typeof meta.toNodeIndex === "number" && Number.isInteger(meta.toNodeIndex)
            ? meta.toNodeIndex
            : typeof meta.targetNodeIndex === "number" && Number.isInteger(meta.targetNodeIndex)
              ? meta.targetNodeIndex
              : null;
      const targetIndex =
        explicitTarget !== null && explicitTarget >= 0 && explicitTarget < nodes.length
          ? Math.min(explicitTarget, Math.max(0, cursor - 1))
          : Math.max(0, cursor - 1);
      cursor = targetIndex;
      clearFrom(cursor);
    } else if (["reject", "return_to_applicant", "withdraw", "terminate", "void", "abandon"].includes(log.action)) {
      clearFrom(0);
      cursor = 0;
    } else if (log.action === "node_skipped") {
      if (cursor < nodes.length) {
        cursor += 1;
      }
    } else if (log.action === "approve") {
      const meta = approvalEvidenceMetadata(log.metadata);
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
        rawMetaIdx < nodes.length &&
        (!roleKey || nodes[rawMetaIdx].roleKeys.length === 0 || nodes[rawMetaIdx].roleKeys.includes(roleKey))
      ) {
        targetIdx = rawMetaIdx;
      } else if (targetIdx >= nodes.length) {
        continue;
      } else if (
        roleKey &&
        nodes[targetIdx].roleKeys.length > 0 &&
        !nodes[targetIdx].roleKeys.includes(roleKey)
      ) {
        const matchedIdx = nodes.findIndex(
          (node, idx) => idx >= cursor && node.roleKeys.includes(roleKey)
        );
        if (matchedIdx >= 0) {
          targetIdx = matchedIdx;
        }
      }
      if (targetIdx < 0 || targetIdx >= nodes.length) continue;

      const node = nodes[targetIdx];
      if (roleKey) {
        if (node.mode === "all" && completedRoles[targetIdx].has(roleKey)) {
          continue;
        }
        completedRoles[targetIdx].add(roleKey);
      }

      if (hasRenderableSignature(log)) {
        if (node.mode === "any") {
          buckets[targetIdx] = [log];
        } else if (!roleKey || !buckets[targetIdx].some((entry) => entry.approvedRoleKey === roleKey)) {
          buckets[targetIdx].push(log);
        }
      }

      const nodeComplete =
        node.mode === "any" ||
        node.roleKeys.length === 0 ||
        node.roleKeys.every((role) => completedRoles[targetIdx].has(role));
      if (nodeComplete) {
        cursor = Math.max(cursor, targetIdx + 1);
      } else {
        cursor = Math.max(cursor, targetIdx);
      }
    }
  }
  return buckets.flat();
}

function approvalFormEvidence<T extends ApprovalEvidenceAction>(
  instance: { id: string; businessId: string; businessType: string; flowType?: string; frozenNodes: unknown }, status: string, logs: readonly T[]
) {
  const normalizedNodes = normalizeApprovalFrozenNodes(instance.businessType, instance.frozenNodes);
  if (
    status === "approval_pending" &&
    !isParallelApprovalRound(normalizedNodes) &&
    !hasVersionedApprovalNodes(normalizedNodes)
  ) {
    return pendingSerialApprovalEvidence(normalizedNodes, logs);
  }
  return instance.businessType === "payment_request" && instance.flowType === "payment.approve"
    ? paymentParallelRoundEvidence(status, normalizedNodes, logs, instance)
    : finalApprovalEvidence(status, normalizedNodes, logs);
}

const BUSINESS_TYPE_LABELS: Record<string, string> = {
  ...ADDITIONAL_APPROVAL_TITLES,
  ...EXTRA_APPROVAL_TITLES,
  contract_version: "合同审批单",
  settlement: "结算单",
  payment_request: "项目付款审批表",
  project_fund_plan: "项目资金计划审批单",
  spot_procurement_version: "项目零星材料采购申请单",
  spot_procurement_payment: "项目零星材料付款审批单",
  expense_claim: "费用申请审批单"
};

const APPROVAL_FORM_LIST_BATCH_SIZE = 50;
const APPROVAL_FORM_LIST_MAX_FILTER_BATCHES = 20;

export interface ApprovalFormListFilters {
  keyword?: unknown;
  docType?: unknown;
  projectId?: unknown;
  applicant?: unknown;
  dateFrom?: unknown;
  dateTo?: unknown;
}

export interface NormalizedApprovalFormListFilters {
  keyword?: string;
  docType?: string;
  businessTypes?: string[];
  projectId?: string;
  applicant?: string;
  dateFrom?: string;
  dateTo?: string;
}

function normalizeOptionalFilterText(value: unknown, errorMessage: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new BadRequestException(errorMessage);
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeOptionalFilterDate(value: unknown, label: string): string | undefined {
  const text = normalizeOptionalFilterText(value, `${label}须为 YYYY-MM-DD 日期`);
  if (text === undefined) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(text) || shanghaiDateKey(`${text}T00:00:00+08:00`) !== text) {
    throw new BadRequestException(`${label}须为 YYYY-MM-DD 日期`);
  }
  return text;
}

function resolveDocTypeBusinessTypes(docType: string): string[] {
  if (Object.hasOwn(BUSINESS_TYPE_LABELS, docType)) {
    return [docType];
  }
  if (docType === "历史结算单") {
    return ["settlement"];
  }
  const matched = Object.entries(BUSINESS_TYPE_LABELS)
    .filter(([, label]) => label === docType)
    .map(([businessType]) => businessType);
  if (matched.length === 0) {
    throw new BadRequestException("不支持的单据类型筛选值");
  }
  return matched;
}

export function normalizeApprovalFormListFilters(
  raw?: ApprovalFormListFilters
): NormalizedApprovalFormListFilters {
  if (!raw) return {};
  const keyword = normalizeOptionalFilterText(raw.keyword, "关键词参数格式不正确");
  const docType = normalizeOptionalFilterText(raw.docType, "单据类型参数格式不正确");
  const businessTypes = docType ? resolveDocTypeBusinessTypes(docType) : undefined;
  const projectId = normalizeOptionalFilterText(raw.projectId, "项目参数格式不正确");
  const applicant = normalizeOptionalFilterText(raw.applicant, "提交人参数格式不正确");
  const dateFrom = normalizeOptionalFilterDate(raw.dateFrom, "开始日期");
  const dateTo = normalizeOptionalFilterDate(raw.dateTo, "结束日期");
  if (dateFrom && dateTo && dateFrom > dateTo) {
    throw new BadRequestException("开始日期不能晚于结束日期");
  }
  return {
    ...(keyword ? { keyword } : {}),
    ...(docType ? { docType } : {}),
    ...(businessTypes ? { businessTypes } : {}),
    ...(projectId ? { projectId } : {}),
    ...(applicant ? { applicant } : {}),
    ...(dateFrom ? { dateFrom } : {}),
    ...(dateTo ? { dateTo } : {})
  };
}

const roleLabel = (key: string) => approvalPdfRoleLabel(key);
const actionLabel = (action: string) => approvalPdfActionLabel(action);

function frozenApprovalRelationship(
  action: string,
  metadata: unknown
): FrozenApprovalRelationship | null {
  if (action !== "transfer" && action !== "delegate") return null;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const record = metadata as Record<string, unknown>;
  if (
    record.kind !== action ||
    typeof record.fromUserId !== "string" ||
    !record.fromUserId ||
    typeof record.toUserId !== "string" ||
    !record.toUserId ||
    typeof record.fromRoleKey !== "string" ||
    !record.fromRoleKey
  ) {
    return null;
  }
  return {
    kind: action,
    fromUserId: record.fromUserId,
    toUserId: record.toUserId,
    fromRoleKey: record.fromRoleKey
  };
}

// 分 -> 「1,234.56 元」，不依赖运行环境 locale。
function formatYuan(cents: bigint): string {
  return `${formatMoneyCentsAsYuan(dbMoneyToBigInt(cents, "审批金额"))} 元`;
}

interface RenderInput {
  approvalActionSetHash?: string;
  /** 办理中审批单：按冻结职责逐行留空未签位置，不以旧轮签字补齐。 */
  incompleteRound?: boolean;
  incompleteContract?: boolean;
  businessId?: string;
  businessType: string;
  title: string;
  companyName: string;
  businessCode: string;
  contractName?: string;
  applicantName: string;
  summary: Array<{ label: string; value: string }>;
  nodes: FrozenNode[];
  logs: Array<{
    actionKey?: string;
    approvedRoleKey: string | null;
    name: string;
    position: string;
    action: string;
    signedAt: string;
    comment: string;
    relationship: string;
    signature: Buffer | null;
    createdAt: Date;
  }>;
  watermark?: string[];
  expenseClaim?: Omit<ExpenseClaimApprovalFormInput, "code" | "companyName" | "applicantName" | "incomplete" | "watermark">;
  projectFundPlan?: ProjectFundPlanPdfData;
}

function expenseApprovalRows(
  nodes: FrozenNode[],
  logs: RenderInput["logs"],
  incomplete: boolean
): ExpenseClaimApprovalFormInput["approvals"] {
  const approvals = logs.filter(log => log.actionKey === "approve");
  const signed = (log: RenderInput["logs"][number]) => ({
    name: log.name,
    position: log.position,
    comment: [log.relationship, log.comment].filter(Boolean).join("；"),
    signedAt: log.createdAt,
    signature: log.signature
  });
  if (!incomplete) return approvals.map(signed);

  return nodes.flatMap<ExpenseClaimApprovalFormInput["approvals"][number]>(node => {
    if (node.mode === "all") {
      return node.roleKeys.map(role => {
        const log = approvals.find(approval => approval.approvedRoleKey === role);
        return log ? signed(log) : { position: roleLabel(role), pending: true as const };
      });
    }
    const log = approvals.find(approval => node.roleKeys.some(role => role === approval.approvedRoleKey));
    return [log ? signed(log) : { position: node.name, pending: true }];
  });
}

interface ProjectPaymentApprovalRowsInput {
  payment: {
    sourceType?: string | null;
    paymentTermsStageId?: string | null;
    contractDueBasis?: string | null;
    paymentMatter?: string | null;
    amountCalculationExplanation?: string | null;
    requestedAmountCents: bigint;
    approvedAmountCents?: bigint | null;
    createdAt?: Date | null;
    dueDate?: Date | null;
  };
  applicantName: string;
  companyName: string;
  projectName?: string | null;
  contract?: {
    code?: string | null;
    name?: string | null;
    counterparty?: string | null;
    companyEntityName?: string | null;
  } | null;
  settlement?: {
    code?: string | null;
    periodLabel?: string | null;
  } | null;
  contractAmountCents?: bigint | null;
  cumulativeSettledCents?: bigint | null;
  cumulativePaidCents?: bigint | null;
  paymentTermsStageName?: string | null;
  submittedTextAgreement?: string | null;
  advanceWarning?: ContractAdvanceWarning | null;
  paymentMethod?: string | null;
  payeeBankName?: string | null;
  payeeBankAccount?: string | null;
}

type ApprovalFormRow = { label: string; value: string };

const empty = (value?: string | null): string => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : "—";
};

function extractPayeeBankInfo(source: unknown): {
  bankName: string | null;
  bankAccount: string | null;
} {
  const record = approvalEvidenceMetadata(source);
  const bankName =
    simpleText(record.bankName) ||
    simpleText(record.openingBank) ||
    simpleText(record.paymentBank) ||
    null;
  const bankAccount =
    simpleText(record.bankAccountNo) ||
    simpleText(record.bankAccount) ||
    simpleText(record.paymentAccount) ||
    null;
  return { bankName, bankAccount };
}

function isFrozenContractStagePayment(input: ProjectPaymentApprovalRowsInput): boolean {
  return input.payment.sourceType === "contract_due" && Boolean(input.payment.paymentTermsStageId);
}

function sourceTypeLabel(input: ProjectPaymentApprovalRowsInput): string {
  const sourceType = input.payment.sourceType;
  if (sourceType === "contract_advance") return "合同预付款";
  if (sourceType === "affiliate_direct_payment") return "表外合同直接付款";
  if (sourceType === "affiliate_settlement_fact") return "表外合同已确认结算";
  if (isFrozenContractStagePayment(input)) return "合同冻结阶段直接付款";
  if (sourceType === "contract_due") return input.payment.contractDueBasis === PAYMENT_TEXT_AGREEMENT_BASIS
    ? "按合同约定直接付款" : "合同累计付款";
  return "结算付款";
}

function paymentReason(input: ProjectPaymentApprovalRowsInput): string {
  if (input.payment.sourceType === "contract_advance") {
    const matter = input.payment.paymentMatter?.trim();
    return matter || `${empty(input.contract?.name)}合同预付款`;
  }
  if (input.payment.sourceType === "affiliate_direct_payment") {
    const matter = input.payment.paymentMatter?.trim();
    return matter || `${empty(input.contract?.name)}表外直接付款`;
  }
  if (input.payment.sourceType === "affiliate_settlement_fact") {
    const matter = input.payment.paymentMatter?.trim();
    const period = input.settlement?.periodLabel?.trim();
    if (period && matter) return `${period} 结算付款（${matter}）`;
    if (period) return `${period} 结算付款`;
    if (matter) return matter;
    return `${empty(input.contract?.name)}表外结算付款`;
  }
  if (input.payment.sourceType === "contract_due") {
    if (isFrozenContractStagePayment(input)) {
      return `${empty(input.contract?.name)}·${empty(input.paymentTermsStageName)}直接付款`;
    }
    return input.payment.contractDueBasis === PAYMENT_TEXT_AGREEMENT_BASIS
      ? empty(input.payment.paymentMatter) : `${empty(input.contract?.name)}合同累计付款`;
  }
  const period = input.settlement?.periodLabel;
  const code = input.settlement?.code;
  if (period && code) return `${period} 结算付款（${code}）`;
  if (code) return `结算付款（${code}）`;
  return `${empty(input.contract?.name)}结算付款`;
}

function formatOptionalYuan(cents?: bigint | null): string {
  return cents == null ? "—" : formatYuan(cents);
}

function decimalText(value: unknown): string {
  if (value && typeof value === "object" && "toString" in value) {
    return String((value as { toString(): string }).toString());
  }
  return String(value ?? "—");
}

function paymentMethodLabel(value?: string | null): string {
  return approvalPdfPaymentMethodLabel(value);
}

function spotPaymentBusinessStatusLabel(value?: string | null): string {
  if (value === "draft") return "草稿";
  if (value === "approval_pending") return "审批中";
  if (value === "approved_pending_payment") return "已审批待付款";
  if (value === "partially_paid") return "部分已付款";
  if (value === "paid") return "已付款";
  if (value === "settled") return "已结清";
  if (value === "returned") return "已退回";
  if (value === "rejected") return "已驳回";
  if (value === "withdrawn") return "已撤回";
  if (value === "voided") return "已作废";
  if (value === "invalidated") return "已失效";
  return "状态未读取";
}

function spotDiscrepancyStatusLabel(value: string): string {
  if (value === "pending_resolution") return "待物资主管确认";
  if (value === "awaiting_refund") return "待退款到账";
  if (value === "awaiting_supplier_balance")
    return "待转入供应商余额";
  if (value === "resolved") return "已解决";
  return "差异状态未读取";
}

function spotDiscrepancyResolutionLabel(
  value: string | null
): string {
  if (value === "full_refund") return "整笔退款";
  if (value === "full_supplier_balance")
    return "整笔转供应商余额";
  return "无需处理真实多付";
}

function spotPaymentExecutionFactLabel(
  actualPaidCents: bigint,
  companyPayableCents: bigint
): string {
  if (companyPayableCents <= 0n) return "无需公司付款";
  if (actualPaidCents <= 0n) return "未付款";
  if (actualPaidCents < companyPayableCents) return "部分已付";
  return "已付款";
}

function safeRefreshErrorType(error: unknown): string {
  const name =
    typeof error === "object" && error !== null && "name" in error
      ? String((error as { name?: unknown }).name ?? "")
      : "";
  return /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(name) ? name : "UnknownError";
}

export function buildProjectPaymentApprovalRows(
  input: ProjectPaymentApprovalRowsInput
): ApprovalFormRow[] {
  const companyName = input.companyName || input.contract?.companyEntityName || "";
  const frozenContractStagePayment = isFrozenContractStagePayment(input);
  const textAgreement = input.payment.contractDueBasis === PAYMENT_TEXT_AGREEMENT_BASIS;
  const contractAdvance = input.payment.sourceType === "contract_advance";
  const showAgreementFacts =
    textAgreement ||
    (contractAdvance &&
      Boolean(input.submittedTextAgreement?.trim() || input.payment.amountCalculationExplanation?.trim()));
  const unlimitedAmountLabel =
    (textAgreement || contractAdvance) && input.contractAmountCents == null;

  return [
    { label: "项目名称", value: empty(input.projectName) },
    { label: "申请日期", value: input.payment.createdAt ? formatDate(input.payment.createdAt) : "—" },
    { label: "付款主体", value: empty(companyName) },
    { label: "经办人", value: empty(input.applicantName) },
    { label: "付款事由", value: paymentReason(input) },
    { label: "计划付款日期", value: input.payment.dueDate ? formatDate(input.payment.dueDate) : "—" },
    { label: "合同名称", value: empty(input.contract?.name) },
    { label: "合同编号", value: empty(input.contract?.code) },
    {
      label: "付款方式",
      value: input.paymentMethod?.trim() ? paymentMethodLabel(input.paymentMethod.trim()) : "—"
    },
    { label: "付款类型", value: sourceTypeLabel(input) },
    { label: "合同金额", value: unlimitedAmountLabel ? "无确定总价" : formatOptionalYuan(input.contractAmountCents) },
    ...(showAgreementFacts ? [
      { label: "提交时付款约定", value: empty(input.submittedTextAgreement) },
      { label: "金额计算说明", value: empty(input.payment.amountCalculationExplanation) }
    ] : [frozenContractStagePayment
      ? { label: "合同冻结付款阶段", value: empty(input.paymentTermsStageName) }
      : { label: "累计生效结算金额", value: formatOptionalYuan(input.cumulativeSettledCents) }]),
    { label: "累计已付款", value: formatOptionalYuan(input.cumulativePaidCents) },
    { label: "发票类型提醒", value: "按合同约定提交" },
    { label: "本次付款金额", value: formatYuan(input.payment.requestedAmountCents) },
    ...(contractAdvance && input.advanceWarning?.exceedsThreshold && input.advanceWarning.message
      ? [{ label: "预付款预警", value: input.advanceWarning.message }]
      : []),
    { label: "收款方名称", value: empty(input.contract?.counterparty) },
    { label: "开户银行", value: empty(input.payeeBankName) },
    { label: "银行账号", value: empty(input.payeeBankAccount) },
    { label: "转款手续费", value: "—" },
    { label: "备注", value: unlimitedAmountLabel
      ? "无法计算合同余额，实付以本次批准金额为限"
      : contractAdvance
        ? "合同预付款实付不计入成本，后续结算自动抵扣"
        : "付款申请创建时已完成可付款额度校验" }
  ];
}

function sumCents(rows: Array<{ amountCents?: bigint; paidAmountCents?: bigint }>) {
  return rows.reduce<bigint>((total, row) => {
    const value = row.amountCents ?? row.paidAmountCents ?? 0n;
    return total + dbMoneyToBigInt(value, "审批金额");
  }, 0n);
}

function pendingContractFormFacts(snapshot: Record<string, unknown>) {
  if (typeof snapshot.formalCode !== "string" || !snapshot.formalCode.trim()) {
    throw new BadRequestException("当前轮合同编号证据缺失，暂不能下载审批单");
  }
  const draft = approvalEvidenceMetadata(snapshot.draftData);
  const simple = approvalEvidenceMetadata(draft[SIMPLE_FORM_KEY]);
  const contractName = simpleText(simple.contractName) || simpleText(draft.contractName);
  const bill = normalizeNotionBill(draft[NOTION_BILL_KEY]);
  const extraClausesText = simpleText(simple.extraClausesText);
  const qualifications = (Array.isArray(snapshot.qualificationFiles) ? snapshot.qualificationFiles : [])
    .map(item => simpleText(approvalEvidenceMetadata(item).originalName)).filter(Boolean);
  const qualificationLabel = qualifications.slice(0, 5).map(name => abbreviatedApprovalText(name, 40)).join("、");
  const version = approvalEvidenceMetadata(snapshot.versionFacts);
  const identity = approvalEvidenceMetadata(snapshot.signingIdentity);
  const { relationship } = identity;
  const parties = Array.isArray(snapshot.parties) ? snapshot.parties.map(approvalEvidenceMetadata) : [];
  const partyASnapshot = approvalEvidenceMetadata(parties.find(party => party.roleKey === "party_a")?.snapshot).name;
  const partyBSnapshot = approvalEvidenceMetadata(parties.find(party => party.roleKey === "party_b")?.snapshot).name;
  const counterpartyId = approvalEvidenceMetadata(relationship === "outside" ? identity.downstream : identity.enterprise).partySnapshotId;
  const counterparty = parties.find(party => typeof counterpartyId === "string"
    ? party.id === counterpartyId : relationship === "inside" && party.roleKey === "party_b");
  const counterpartyName = approvalEvidenceMetadata(counterparty?.snapshot).name;
  const companyName = typeof version.companyEntityNameSnapshot === "string" ? version.companyEntityNameSnapshot : "";
  const signingParty = relationship === "outside" ? version.affiliateNameSnapshot : companyName;
  const partyAName = typeof partyASnapshot === "string" && partyASnapshot.trim()
    ? partyASnapshot.trim()
    : (typeof signingParty === "string" && signingParty.trim() ? signingParty.trim() : "待核对");
  const partyBName = typeof partyBSnapshot === "string" && partyBSnapshot.trim()
    ? partyBSnapshot.trim()
    : (typeof counterpartyName === "string" && counterpartyName.trim() ? counterpartyName.trim() : "待核对");
  return {
    code: snapshot.formalCode,
    contractName,
    companyName,
    summary: [
      { label: "合同名称", value: contractName || "待核对" },
      { label: "甲方", value: partyAName },
      { label: "乙方", value: partyBName },
      { label: "对方单位", value: typeof counterpartyName === "string" && counterpartyName.trim() ? counterpartyName : "待核对" },
      { label: "合同分类", value: CONTRACT_RELATIONSHIP_LABELS[isContractRelationship(relationship) ? relationship : "unclassified"] },
      { label: "签约主体", value: typeof signingParty === "string" && signingParty ? signingParty : "待核对" },
      { label: "合同金额", value: typeof snapshot.amountYuan === "string" ? `${snapshot.amountYuan} 元`
        : version.amountLimitType === "uncapped" || version.amountLimitType === "unlimited" ? "无固定总价" : "待确定" },
      { label: "版本号", value: Number.isInteger(version.versionNo) ? `第 ${version.versionNo} 版` : "待核对" },
      ...(Object.hasOwn(draft, NOTION_BILL_KEY) ? [{ label: "合同清单", value: `${bill.rows.length} 项，合计 ${bill.totalAmountYuan.toFixed(2)} 元` }] : []),
      ...(extraClausesText ? [{ label: "特别约定及补充条款", value: abbreviatedApprovalText(extraClausesText.replace(/\s+/gu, " "), 300) }] : []),
      ...(qualifications.length ? [{ label: "资质与参考附件", value: `共 ${qualifications.length} 份：${qualificationLabel}${qualifications.length > 5 ? " 等" : ""}` }] : [])
    ]
  };
}

function abbreviatedApprovalText(text: string, max: number) {
  const characters = Array.from(text);
  return characters.length > max ? `${characters.slice(0, max).join("")}…` : text;
}

function approvalFileName(input: Pick<RenderInput, "title" | "businessCode" | "contractName">): string {
  if (input.contractName) return simpleContractPdfName(input.contractName, "合同审批单");
  const prefix = input.title.startsWith("项目零星材料")
    ? input.title
    : input.title === "项目付款审批表"
      ? "项目付款审批表"
      : "审批单";
  return `${prefix}-${input.businessCode}.pdf`;
}

function spotProcurementApprovalFileName(
  input: SpotProcurementApprovalFormInput
): string {
  return input.kind === "application"
    ? `零星小额材料采购申请表-${input.procurementCode}.pdf`
    : `项目零星付款申请单-${input.paymentCode}.pdf`;
}

function approvalSignatureForRoles(
  logs: RenderInput["logs"],
  roleKeys: string[]
): ApprovalSignature {
  const log = logs.find(
    (candidate) =>
      candidate.actionKey === "approve" &&
      typeof candidate.approvedRoleKey === "string" &&
      roleKeys.includes(candidate.approvedRoleKey)
  );
  return {
    name: log?.name ?? null,
    signedAt: log ? new Date(log.signedAt) : null,
    signature: log?.signature ?? null
  };
}

function currentSpotPaymentApprovalRoundLogs(
  logs: RenderInput["logs"]
): RenderInput["logs"] {
  let boundaryIndex = -1;
  for (let index = logs.length - 1; index >= 0; index -= 1) {
    if (logs[index]?.actionKey === "payer_changed_reapproval") {
      boundaryIndex = index;
      break;
    }
  }
  return boundaryIndex < 0 ? logs : logs.slice(boundaryIndex + 1);
}

function spotPaymentTypeLabel(value: string | null): string {
  return approvalPdfSpotPaymentTypeLabel(value);
}

function spotPaymentMethodLabel(value: string | null): string {
  return value ? approvalPdfPaymentMethodLabel(value) : "未选择";
}

function spotPaymentChannelText(channel: {
  channelType: string;
  accountNameSnapshot: string | null;
  accountNumberSnapshot: string | null;
  bankNameSnapshot: string | null;
  channelNote: string | null;
}): string {
  const parts = [spotPaymentMethodLabel(channel.channelType)];
  if (channel.accountNameSnapshot) parts.push(`户名：${channel.accountNameSnapshot}`);
  if (channel.accountNumberSnapshot) parts.push(`账号：${channel.accountNumberSnapshot}`);
  if (channel.bankNameSnapshot) parts.push(`开户行：${channel.bankNameSnapshot}`);
  if (channel.channelNote) parts.push(`备注：${channel.channelNote}`);
  return parts.join("；");
}

@Injectable()
export class ApprovalFormService implements OnModuleDestroy {
  constructor(
    @Optional()
    private readonly prisma?: PrismaService,
    @Optional()
    private readonly files?: FileService,
    @Optional()
    private readonly audit: AuditService = new AuditService(),
    @Optional()
    private readonly auth?: AuthService,
    @Optional()
    private readonly spotAccess?: SpotProcurementAccessService,
    @Optional()
    private readonly approvalProgress?: ApprovalProgressService,
    @Optional()
    private readonly projectVisibility?: ProjectVisibilityService
  ) {}

  async onModuleDestroy() {
    await closeApprovalPdfBrowser();
  }

  /**
   * 单笔 `payment_request` 若由《项目资金计划表》批量生成（`paymentPlanId != null`），
   * 查看/预览/下载审批单时透明穿透至所属父计划的《项目资金计划审批单》PDF。
   */
  private async resolveProxiedApprovalTarget(
    businessType: string,
    businessId: string
  ): Promise<{ businessType: string; businessId: string; proxied: boolean }> {
    if (
      businessType === "payment_request" &&
      this.prisma &&
      typeof this.prisma.paymentRequest?.findFirst === "function"
    ) {
      const payment = await this.prisma.paymentRequest.findFirst({
        where: { OR: [{ id: businessId }, { code: businessId }] },
        select: { paymentPlanId: true }
      });
      if (payment?.paymentPlanId) {
        return {
          businessType: "project_fund_plan",
          businessId: payment.paymentPlanId,
          proxied: true
        };
      }
    }
    return { businessType, businessId, proxied: false };
  }

  async downloadAvailability(businessType: string, businessId: string, actorUserId: string, expectedApprovalInstanceId?: string) {
    if (!this.prisma || !this.files) return { available: false };
    const target = await this.resolveProxiedApprovalTarget(businessType, businessId);
    businessType = target.businessType;
    businessId = target.businessId;
    if (!BUSINESS_TYPE_LABELS[businessType]) return { available: false };
    try {
      const instance = await this.prisma.approvalInstance.findFirst({
        where: { businessType, businessId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }]
      });
      if (!instance || (businessType === "expense_claim" && expectedApprovalInstanceId !== undefined &&
          instance.id !== expectedApprovalInstanceId)) return { available: false };
      const pendingContract = businessType === "contract_version" && instance.status === "in_progress";
      const pendingSpotRound = SPOT_PROCUREMENT_APPROVAL_TYPES.has(businessType) &&
        APPROVAL_ROUND_ACTIVE_STATUSES.has(instance.status);
      // 老板拍板：全站审批中单据（含串联、并联及全部零采申请/付款）均允许带水印预览与下载。
      const pendingActiveRound = !pendingContract && !SPOT_PROCUREMENT_APPROVAL_TYPES.has(businessType) &&
        APPROVAL_ROUND_ACTIVE_STATUSES.has(instance.status);
      if (SPOT_PROCUREMENT_APPROVAL_TYPES.has(businessType)) {
        if (!this.spotAccess || await this.spotAccess.resolveBusinessDownloadAccess(businessType, businessId, actorUserId) !== "allowed") return { available: false };
      } else if (pendingActiveRound) {
        await this.assertCanViewPendingParallelRound(this.prisma, this.files, instance, actorUserId);
      } else await this.files.assertCanDownloadApprovalFormByBusiness(businessType, businessId, actorUserId);
      if (pendingContract) {
        const snapshot = await this.pendingContractRound(businessId, instance);
        if (!snapshot) return { available: false };
      }
      if (!pendingContract && !pendingActiveRound && !pendingSpotRound && instance.status !== "approved") return { available: false };
      if (instance.status === "approved" && await this.missingRetiredArchiveReason(this.prisma, instance)) return { available: false };
      if (instance.status === "approved" && await this.isVoidedTemporaryAdvance(this.prisma, businessType, businessId)) {
        return { available: false };
      }
      if (isParallelApprovalRound(instance.frozenNodes)) await this.currentParallelApplication(businessType, businessId);
      const logs = await this.prisma.approvalActionLog.findMany({ where: { approvalInstanceId: instance.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
      const incomplete = pendingContract || pendingActiveRound || pendingSpotRound;
      approvalFormEvidence(instance, incomplete ? "approval_pending" : instance.status, logs);
      await additionalApprovalFacts(this.prisma, businessType, businessId, logs, instance.id);
      if (Object.hasOwn(EXTRA_APPROVAL_TITLES, businessType)) {
        await this.loadExtraApprovalFacts(this.prisma, businessType, businessId);
      }
      return incomplete ? { available: true, incomplete: true } : { available: true };
    } catch (error) {
      if (error instanceof BadRequestException || error instanceof ForbiddenException || error instanceof ConflictException ||
          (businessType === "expense_claim" && error instanceof NotFoundException)) return { available: false };
      throw error;
    }
  }

  async listForDownload(
    actorUserId: string,
    cursor?: string,
    rawFilters?: ApprovalFormListFilters
  ) {
    if (!this.prisma || !this.files) throw new BadRequestException("审批单服务暂不可用");
    const actor = await this.prisma.user.findUnique({ where: { id: actorUserId }, select: { isActive: true } });
    if (!actor?.isActive) throw new ForbiddenException("当前账号已停用");
    const filters = normalizeApprovalFormListFilters(rawFilters);
    const normalizedCursor = typeof cursor === "string" && cursor.trim() ? cursor.trim() : undefined;
    const hasPostFilters = Boolean(
      filters.keyword || filters.projectId || filters.applicant || filters.dateFrom || filters.dateTo
    );
    const maxBatches = hasPostFilters ? APPROVAL_FORM_LIST_MAX_FILTER_BATCHES : 1;
    const targetBusinessTypes = filters.businessTypes ?? Object.keys(BUSINESS_TYPE_LABELS);
    const normalizedKeyword = filters.keyword?.toLocaleLowerCase();
    const normalizedApplicant = filters.applicant?.toLocaleLowerCase();

    const items: Array<{
      id: string;
      businessType: string;
      businessId: string;
      projectId: string | null;
      title: string;
      code: string;
      applicantName: string | null;
      handlerName: string | null;
      submittedAt: Date | null;
      targetPath: string | null;
      approvedAt: Date;
      available: boolean;
      unavailableReason: string | null;
      summary?: RetainedApprovalSummary;
    }> = [];

    let batchCursor = normalizedCursor;
    let nextCursor: string | null = null;

    for (let batchIndex = 0; batchIndex < maxBatches; batchIndex += 1) {
      const candidates = await this.prisma.approvalInstance.findMany({
        where: { status: "approved", businessType: { in: targetBusinessTypes } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: APPROVAL_FORM_LIST_BATCH_SIZE,
        ...(batchCursor ? { cursor: { id: batchCursor }, skip: 1 } : {})
      });
      if (candidates.length === 0) {
        nextCursor = null;
        break;
      }

      const candidateIds = candidates.map((candidate) => candidate.id);
      const applicantIds = [...new Set(candidates.map((candidate) => candidate.applicantUserId).filter(Boolean))];
      const allCandidateLogs = candidateIds.length
        ? await this.prisma.approvalActionLog.findMany({
            where: { approvalInstanceId: { in: candidateIds } },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }]
          })
        : [];
      const applicantUsers = applicantIds.length && typeof this.prisma.user?.findMany === "function"
        ? await this.prisma.user.findMany({
            where: { id: { in: applicantIds } },
            select: { id: true, name: true }
          })
        : [];
      const applicantNameById = new Map(applicantUsers.map((user) => [user.id, user.name]));
      const logsByInstanceId = new Map<string, (typeof allCandidateLogs)[number][]>();
      for (const log of allCandidateLogs) {
        const key = log.approvalInstanceId ?? (candidateIds.length === 1 ? candidateIds[0] : undefined);
        if (!key) continue;
        const list = logsByInstanceId.get(key);
        if (list) list.push(log);
        else logsByInstanceId.set(key, [log]);
      }

      let stoppedMidBatch = false;
      for (let candidateIndex = 0; candidateIndex < candidates.length; candidateIndex += 1) {
        const instance = candidates[candidateIndex];
        const latest = await this.prisma.approvalInstance.findFirst({
          where: { businessType: instance.businessType, businessId: instance.businessId },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true }
        });
        if (latest?.id !== instance.id) continue;
        try {
          if (SPOT_PROCUREMENT_APPROVAL_TYPES.has(instance.businessType)) {
            if (!this.spotAccess || await this.spotAccess.resolveBusinessDownloadAccess(instance.businessType, instance.businessId, actorUserId) !== "allowed") continue;
          } else await this.files.assertCanDownloadApprovalFormByBusiness(instance.businessType, instance.businessId, actorUserId);
        } catch (error) {
          if (error instanceof ForbiddenException || error instanceof BadRequestException) continue;
          throw error;
        }
        const logs = logsByInstanceId.get(instance.id) ?? [];
        let available = true;
        let code = BUSINESS_TYPE_LABELS[instance.businessType];
        let facts: ApprovalBusinessFacts | null = null;
        try {
          approvalFormEvidence(instance, instance.status, logs);
          facts = await additionalApprovalFacts(this.prisma, instance.businessType, instance.businessId, logs, instance.id)
            ?? await this.loadExtraApprovalFacts(this.prisma, instance.businessType, instance.businessId);
          code = facts?.code ?? await this.resolveBusinessCode(this.prisma, instance.businessType, instance.businessId);
        } catch (error) {
          if (!(error instanceof BadRequestException)) throw error;
          available = false;
        }
        if (
          instance.businessType === "temporary_contract_advance" &&
          (facts?.summary.some((item) => item.label === "暂付款状态" && item.value.includes("已作废")) ||
            (!facts && await this.isVoidedTemporaryAdvance(this.prisma, instance.businessType, instance.businessId)))
        ) {
          continue;
        }
        const missingRetiredArchive = available && await this.missingRetiredArchiveReason(this.prisma, instance);
        const summaryWithMeta = available && !missingRetiredArchive
          ? await retainedApprovalSummaryWithMeta(this.prisma, instance, facts, actorUserId, this.projectVisibility)
          : undefined;
        const summary = summaryWithMeta?.summary;
        const resolvedProjectId = summaryWithMeta?.projectId ?? facts?.projectId ?? null;
        const targetPath = await resolveRetainedApprovalTargetPath(
          this.prisma,
          instance.businessType,
          instance.businessId,
          facts
        );
        const submitterName = applicantNameById.get(instance.applicantUserId) ?? null;
        const hasExpenseApplicantSnapshot =
          instance.businessType === "expense_claim" && Boolean(summaryWithMeta?.applicantName);
        const applicantName = hasExpenseApplicantSnapshot
          ? summaryWithMeta!.applicantName!
          : submitterName ?? facts?.applicantName ?? null;
        const handlerName =
          summary?.handlerName ??
          (instance.businessType === "expense_claim" ? submitterName : null);
        const title = instance.businessType === "settlement"
          ? "结算单"
          : BUSINESS_TYPE_LABELS[instance.businessType];
        const approvedAt = logs.at(-1)?.createdAt ?? instance.updatedAt;

        if (filters.projectId && resolvedProjectId !== filters.projectId) {
          continue;
        }
        if (filters.applicant && normalizedApplicant) {
          const matchesApplicantId = hasExpenseApplicantSnapshot
            ? summaryWithMeta?.applicantUserId === filters.applicant
            : instance.applicantUserId === filters.applicant;
          const matchesApplicant =
            matchesApplicantId ||
            Boolean(applicantName && applicantName.toLocaleLowerCase().includes(normalizedApplicant));
          if (!matchesApplicant) continue;
        }
        if (filters.dateFrom || filters.dateTo) {
          const dateKey = shanghaiDateKey(approvedAt);
          if (!dateKey) continue;
          if (filters.dateFrom && dateKey < filters.dateFrom) continue;
          if (filters.dateTo && dateKey > filters.dateTo) continue;
        }
        if (normalizedKeyword) {
          const haystack = [
            title,
            code,
            instance.businessType,
            applicantName,
            handlerName,
            summary?.subject,
            summary?.projectName,
            summary?.contractTypeKey,
            summary?.contractTypeKey ? approvalPdfContractTypeLabel(summary.contractTypeKey) : undefined,
            ...(summary?.details?.map((field) => field.value) ?? [])
          ]
            .filter((part): part is string => typeof part === "string" && part.length > 0)
            .join(" ")
            .toLocaleLowerCase();
          if (!haystack.includes(normalizedKeyword)) continue;
        }

        items.push({
          id: instance.id,
          businessType: instance.businessType,
          businessId: instance.businessId,
          projectId: resolvedProjectId,
          title,
          code,
          applicantName,
          handlerName,
          submittedAt: instance.createdAt ?? null,
          targetPath,
          summary,
          approvedAt,
          available: available && !missingRetiredArchive,
          unavailableReason:
            missingRetiredArchive ||
            (available ? null : "历史审批或签名证据不完整，请核查原审批记录")
        });

        if (hasPostFilters && items.length >= APPROVAL_FORM_LIST_BATCH_SIZE) {
          const hasMoreInBatch = candidateIndex < candidates.length - 1;
          nextCursor =
            hasMoreInBatch || candidates.length === APPROVAL_FORM_LIST_BATCH_SIZE
              ? instance.id
              : null;
          stoppedMidBatch = true;
          break;
        }
      }

      if (stoppedMidBatch) {
        break;
      }
      if (candidates.length < APPROVAL_FORM_LIST_BATCH_SIZE) {
        nextCursor = null;
        break;
      }
      const lastCandidateId = candidates.at(-1)!.id;
      if (lastCandidateId === batchCursor) {
        nextCursor = null;
        break;
      }
      batchCursor = lastCandidateId;
      nextCursor = lastCandidateId;
    }

    return { items, nextCursor };
  }

  private async readRetainedFormAuthorizedOriginal(
    prisma: PrismaService,
    files: FileService,
    businessType: string,
    businessId: string,
    actorUserId: string,
    expectedApprovalInstanceId: string | undefined,
    auditAction: "approval.form.download" | "approval.form.preview"
  ): Promise<{ buffer: Buffer; fileName: string; approvalInstanceId: string; businessType: string; businessId: string }> {
    const target = await this.resolveProxiedApprovalTarget(businessType, businessId);
    businessType = target.businessType;
    businessId = target.businessId;
    if (!Object.hasOwn(BUSINESS_TYPE_LABELS, businessType) ||
        typeof expectedApprovalInstanceId !== "string" || !expectedApprovalInstanceId.trim()) {
      throw new BadRequestException("请选择审批单");
    }
    const findLatest = () => prisma.approvalInstance.findFirst({
      where: { businessType, businessId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }]
    });
    const instance = await findLatest();
    if (instance?.id !== expectedApprovalInstanceId || instance.status !== "approved") {
      throw new NotFoundException("当前审批单不可查看");
    }
    const token = await this.loadApprovalFormFreezeToken(prisma, instance);
    const availability = await this.downloadAvailability(businessType, businessId, actorUserId, expectedApprovalInstanceId);
    if (!availability.available || availability.incomplete) throw new ForbiddenException("当前审批单不可查看");
    const contractToken = businessType === "contract_version"
      ? await this.loadContractApprovalFormRenderToken(prisma, businessId)
      : null;
    if (businessType === "contract_version" && contractToken?.approvalInstanceId !== instance.id) {
      throw new ConflictException("合同审批单已更新，请重新进入审批单留存");
    }
    const result = await this.readRetainedOriginal(prisma, files, instance, actorUserId);

    const latest = await findLatest();
    if (latest?.id !== instance.id || latest.status !== "approved" ||
        !this.sameApprovalFormFreezeToken(token, await this.loadApprovalFormFreezeToken(prisma, latest))) {
      throw new ConflictException("审批单已更新，请重新进入审批单留存");
    }
    if (contractToken && !this.sameContractApprovalFormRenderToken(
      contractToken, await this.loadContractApprovalFormRenderToken(prisma, businessId)
    )) {
      throw new ConflictException("合同审批单已更新，请重新进入审批单留存");
    }
    await this.audit.record(prisma, {
      actorUserId,
      action: auditAction,
      businessType,
      businessId,
      metadata: { approvalInstanceId: instance.id, originalName: result.fileName, deliveryMode: "retained_form" }
    });
    return { buffer: result.buffer, fileName: result.fileName, approvalInstanceId: instance.id, businessType, businessId };
  }

  async readRetainedForm(
    businessType: string,
    businessId: string,
    actorUserId: string,
    disposition: "inline" | "attachment",
    expectedApprovalInstanceId?: string
  ) {
    const prisma = this.prisma;
    const target = await this.resolveProxiedApprovalTarget(businessType, businessId);
    businessType = target.businessType;
    businessId = target.businessId;
    if (!prisma || !this.files || !Object.hasOwn(BUSINESS_TYPE_LABELS, businessType) ||
        typeof expectedApprovalInstanceId !== "string" || !expectedApprovalInstanceId.trim()) {
      throw new BadRequestException("请选择审批单");
    }
    const actor = await prisma.user.findUnique({ where: { id: actorUserId }, select: { isActive: true, name: true, phone: true } });
    if (!actor?.isActive) throw new ForbiddenException("当前账号已停用");
    const result = await this.readRetainedFormAuthorizedOriginal(
      prisma,
      this.files,
      businessType,
      businessId,
      actorUserId,
      expectedApprovalInstanceId,
      disposition === "attachment" ? "approval.form.download" : "approval.form.preview"
    );
    const voidedTemporaryAdvance = await this.isVoidedTemporaryAdvance(prisma, result.businessType, result.businessId);
    const buffer = voidedTemporaryAdvance
      ? await watermarkApprovalPdf(
          result.buffer,
          disposition === "attachment"
            ? ["已作废 · 严禁作为付款依据", ...buildDynamicPdfWatermarkLines({ name: actor.name, phone: actor.phone })]
            : ["已作废 · 严禁作为付款依据"]
        )
      : disposition === "attachment"
        ? (await applyDynamicPdfWatermark(result.buffer, { name: actor.name, phone: actor.phone })).buffer
        : result.buffer;
    return { buffer, fileName: result.fileName };
  }

  /**
   * 批量合并已审批通过的留存审批单（财务装订/连续打印）：
   * 逐份执行权限校验与留存原件有限并发读取，先合并为单本 PDF 再统一叠加下载人水印，并记录批量下载审计。
   */
  async mergeRetainedForms(
    items: ReadonlyArray<{ businessType: string; businessId: string; expectedApprovalInstanceId: string }>,
    actorUserId: string
  ): Promise<{ buffer: Buffer; fileName: string }> {
    const prisma = this.prisma;
    const files = this.files;
    if (!prisma || !files) {
      throw new BadRequestException("审批单服务暂不可用");
    }
    if (!Array.isArray(items) || items.length === 0) {
      throw new BadRequestException("请至少选择一份审批单");
    }
    if (items.length > 50) {
      throw new BadRequestException("单次最多批量合并 50 份审批单");
    }
    const actor = await prisma.user.findUnique({ where: { id: actorUserId }, select: { isActive: true, name: true, phone: true } });
    if (!actor?.isActive) throw new ForbiddenException("当前账号已停用");

    // 有限并发（上限 6）校验并读取无水印留存原件，同时保持原勾选顺序。
    const fetched = new Array<{ buffer: Buffer; approvalInstanceId: string; voidedTemporaryAdvance: boolean }>(items.length);
    const concurrency = Math.min(6, items.length);
    let nextIndex = 0;
    const worker = async () => {
      for (;;) {
        const index = nextIndex++;
        if (index >= items.length) return;
        const item = items[index];
        const original = await this.readRetainedFormAuthorizedOriginal(
          prisma,
          files,
          item.businessType,
          item.businessId,
          actorUserId,
          item.expectedApprovalInstanceId,
          "approval.form.download"
        );
        const voidedTemporaryAdvance = await this.isVoidedTemporaryAdvance(
          prisma,
          original.businessType,
          original.businessId
        );
        fetched[index] = {
          buffer: original.buffer,
          approvalInstanceId: original.approvalInstanceId,
          voidedTemporaryAdvance
        };
      }
    };
    await Promise.all(Array.from({ length: concurrency }, () => worker()));

    const merged = await PdfLibDocument.create();
    const mergedIds: string[] = [];
    const seenApprovalInstanceIds = new Set<string>();
    for (const entry of fetched) {
      if (seenApprovalInstanceIds.has(entry.approvalInstanceId)) continue;
      seenApprovalInstanceIds.add(entry.approvalInstanceId);
      const sourceBuffer = entry.voidedTemporaryAdvance
        ? await watermarkApprovalPdf(entry.buffer, ["已作废 · 严禁作为付款依据"])
        : entry.buffer;
      const source = await PdfLibDocument.load(sourceBuffer, { ignoreEncryption: true, updateMetadata: false });
      const copied = await merged.copyPages(source, source.getPageIndices());
      for (const page of copied) {
        merged.addPage(page);
      }
      mergedIds.push(entry.approvalInstanceId);
    }
    const watermarkedBuffer = await watermarkApprovalPdfDocument(
      merged,
      buildDynamicPdfWatermarkLines({ name: actor.name, phone: actor.phone })
    );
    await this.audit.record(prisma, {
      actorUserId,
      action: "approval.form.batch_download",
      businessType: "approval_form_batch",
      businessId: mergedIds[0] ?? randomUUID(),
      metadata: { count: mergedIds.length, approvalInstanceIds: mergedIds }
    });
    return {
      buffer: watermarkedBuffer,
      fileName: `审批单批量合并-${formatDate(new Date())}.pdf`
    };
  }

  private async persistRefreshedExpenseArchive(
    prisma: PrismaService,
    files: FileService,
    params: {
      pdfDocument: { id: string; fileId: string; approvalInstanceId: string | null };
      instance: Pick<ApprovalInstance, "id" | "businessType" | "businessId">;
      actorUserId: string;
      buffer: Buffer;
      fileName: string;
    }
  ): Promise<string> {
    const { pdfDocument, instance, actorUserId, buffer, fileName } = params;
    if (
      instance.businessType !== "expense_claim" ||
      typeof files.uploadPrivateFile !== "function" ||
      typeof prisma.$transaction !== "function" ||
      typeof prisma.pdfDocument?.updateMany !== "function"
    ) {
      return pdfDocument.fileId;
    }
    let uploadedFileId: string | null = null;
    try {
      const uploaded = await files.uploadPrivateFile({
        buffer,
        originalName: fileName,
        mimeType: "application/pdf",
        sizeBytes: buffer.length,
        uploadedByUserId: actorUserId
      });
      uploadedFileId = uploaded.id;
      const result = await prisma.$transaction(async (tx) => {
        const updatedDoc = await tx.pdfDocument.updateMany({
          where: {
            id: pdfDocument.id,
            fileId: pdfDocument.fileId,
            businessType: "expense_claim",
            businessId: instance.businessId,
            approvalInstanceId: pdfDocument.approvalInstanceId
          },
          data: { fileId: uploaded.id }
        });
        if (updatedDoc.count !== 1) {
          return { swapped: false as const };
        }
        if (
          pdfDocument.approvalInstanceId &&
          typeof tx.approvalFormGenerationClaim?.updateMany === "function"
        ) {
          const existingClaim =
            typeof tx.approvalFormGenerationClaim.findUnique === "function"
              ? await tx.approvalFormGenerationClaim.findUnique({
                  where: { approvalInstanceId: pdfDocument.approvalInstanceId },
                  select: { status: true, uploadedFileId: true, pdfDocumentId: true }
                })
              : null;
          if (existingClaim) {
            const updatedClaim = await tx.approvalFormGenerationClaim.updateMany({
              where: {
                approvalInstanceId: pdfDocument.approvalInstanceId,
                status: "completed",
                uploadedFileId: pdfDocument.fileId,
                pdfDocumentId: pdfDocument.id
              },
              data: { uploadedFileId: uploaded.id }
            });
            if (updatedClaim.count !== 1) {
              throw new Error("审批单归档锚点状态已变化，取消写回");
            }
          }
        }
        await this.audit.record(tx, {
          actorUserId,
          action: "approval.form.archive_refresh",
          businessType: "expense_claim",
          businessId: instance.businessId,
          metadata: {
            pdfDocumentId: pdfDocument.id,
            previousFileId: pdfDocument.fileId,
            fileId: uploaded.id,
            approvalInstanceId: instance.id,
            marker: EXPENSE_FORM_V7_MARKER
          }
        });
        return { swapped: true as const, fileId: uploaded.id };
      });
      if (!result.swapped) {
        if (typeof files.discardUnlinkedGeneratedFile === "function") {
          await files.discardUnlinkedGeneratedFile(uploaded.id, actorUserId).catch(() => undefined);
        }
        return pdfDocument.fileId;
      }
      return result.fileId;
    } catch {
      if (uploadedFileId && typeof files.discardUnlinkedGeneratedFile === "function") {
        await files.discardUnlinkedGeneratedFile(uploadedFileId, actorUserId).catch(() => undefined);
      }
      return pdfDocument.fileId;
    }
  }

  private async isVoidedTemporaryAdvance(
    client: ApprovalFormClient,
    businessType: string,
    businessId: string
  ): Promise<boolean> {
    if (
      businessType !== "temporary_contract_advance" ||
      typeof client.temporaryContractAdvance?.findUnique !== "function"
    ) {
      return false;
    }
    const row = await client.temporaryContractAdvance.findUnique({
      where: { id: businessId },
      select: { status: true }
    });
    return row?.status === "abandoned";
  }

  private async isMarkedVoidedTemporaryAdvancePdf(buffer: Buffer): Promise<boolean> {
    const pdf = await PdfLibDocument.load(buffer, { ignoreEncryption: true, updateMetadata: false });
    return pdf.getKeywords()?.includes(VOIDED_TEMPORARY_ADVANCE_PDF_MARKER) === true;
  }

  private async markFormalOrVoidedApprovalPdf(
    buffer: Buffer,
    businessType: string,
    voidedTemporaryAdvance: boolean
  ): Promise<Buffer> {
    if (!voidedTemporaryAdvance) {
      return markFormalApprovalPdf(buffer, businessType);
    }
    const pdf = await PdfLibDocument.load(buffer);
    pdf.setKeywords([VOIDED_TEMPORARY_ADVANCE_PDF_MARKER]);
    return Buffer.from(await pdf.save());
  }

  private async persistRefreshedTemporaryAdvanceArchive(
    prisma: PrismaService,
    files: FileService,
    params: {
      pdfDocument: { id: string; fileId: string; approvalInstanceId: string | null };
      instance: Pick<ApprovalInstance, "id" | "businessType" | "businessId">;
      actorUserId: string;
      buffer: Buffer;
      fileName: string;
      voidedTemporaryAdvance: boolean;
    }
  ): Promise<string> {
    const { pdfDocument, instance, actorUserId, buffer, fileName, voidedTemporaryAdvance } = params;
    if (
      instance.businessType !== "temporary_contract_advance" ||
      typeof files.uploadPrivateFile !== "function" ||
      typeof prisma.$transaction !== "function" ||
      typeof prisma.pdfDocument?.updateMany !== "function"
    ) {
      return pdfDocument.fileId;
    }
    let uploadedFileId: string | null = null;
    try {
      const uploaded = await files.uploadPrivateFile({
        buffer,
        originalName: fileName,
        mimeType: "application/pdf",
        sizeBytes: buffer.length,
        uploadedByUserId: actorUserId
      });
      uploadedFileId = uploaded.id;
      const result = await prisma.$transaction(async (tx) => {
        const updatedDoc = await tx.pdfDocument.updateMany({
          where: {
            id: pdfDocument.id,
            fileId: pdfDocument.fileId,
            businessType: "temporary_contract_advance",
            businessId: instance.businessId,
            approvalInstanceId: pdfDocument.approvalInstanceId
          },
          data: { fileId: uploaded.id }
        });
        if (updatedDoc.count !== 1) {
          return { swapped: false as const };
        }
        if (
          pdfDocument.approvalInstanceId &&
          typeof tx.approvalFormGenerationClaim?.updateMany === "function"
        ) {
          const existingClaim =
            typeof tx.approvalFormGenerationClaim.findUnique === "function"
              ? await tx.approvalFormGenerationClaim.findUnique({
                  where: { approvalInstanceId: pdfDocument.approvalInstanceId },
                  select: { status: true, uploadedFileId: true, pdfDocumentId: true }
                })
              : null;
          if (existingClaim) {
            const updatedClaim = await tx.approvalFormGenerationClaim.updateMany({
              where: {
                approvalInstanceId: pdfDocument.approvalInstanceId,
                status: "completed",
                uploadedFileId: pdfDocument.fileId,
                pdfDocumentId: pdfDocument.id
              },
              data: { uploadedFileId: uploaded.id }
            });
            if (updatedClaim.count !== 1) {
              throw new Error("审批单归档锚点状态已变化，取消写回");
            }
          }
        }
        await this.audit.record(tx, {
          actorUserId,
          action: "approval.form.archive_refresh",
          businessType: "temporary_contract_advance",
          businessId: instance.businessId,
          metadata: {
            pdfDocumentId: pdfDocument.id,
            previousFileId: pdfDocument.fileId,
            fileId: uploaded.id,
            approvalInstanceId: instance.id,
            marker: voidedTemporaryAdvance
              ? VOIDED_TEMPORARY_ADVANCE_PDF_MARKER
              : formalApprovalMarkerForBusinessType(instance.businessType)
          }
        });
        return { swapped: true as const, fileId: uploaded.id };
      });
      if (!result.swapped) {
        if (typeof files.discardUnlinkedGeneratedFile === "function") {
          await files.discardUnlinkedGeneratedFile(uploaded.id, actorUserId).catch(() => undefined);
        }
        return pdfDocument.fileId;
      }
      return result.fileId;
    } catch {
      if (uploadedFileId && typeof files.discardUnlinkedGeneratedFile === "function") {
        await files.discardUnlinkedGeneratedFile(uploadedFileId, actorUserId).catch(() => undefined);
      }
      return pdfDocument.fileId;
    }
  }

  private async readRetainedOriginal(
    prisma: PrismaService,
    files: FileService,
    instance: ApprovalInstance,
    actorUserId?: string
  ) {
    const { id, businessType, businessId } = instance;
    // 结算单取最终签章文件并核对签批证据及内容摘要。
    if (businessType === "settlement") {
      const input = await this.buildRenderInput(instance);
      return { buffer: await this.renderPdf(input, "未找到已留存的签章结算单"), fileName: approvalFileName(input) };
    }

    const spot = SPOT_PROCUREMENT_APPROVAL_TYPES.has(businessType);
    const voidedTemporaryAdvance = await this.isVoidedTemporaryAdvance(prisma, businessType, businessId);
    const archived = await prisma.pdfDocument.findFirst({
      where: spot
        ? { businessType, businessId, templateKey: SPOT_PROCUREMENT_APPROVAL_ORIGINAL_TEMPLATE_KEY }
        : { businessType, businessId, approvalInstanceId: id, templateKey: APPROVAL_FORM_TEMPLATE_KEY },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }]
    });
    // 零采原始件以冻结审计关联审批轮，归档表本身没有写入审批轮号。
    const spotFreeze = archived && spot ? await prisma.auditLog.findFirst({
      where: {
        action: "approval.form.freeze",
        businessType,
        businessId,
        AND: [
          { metadata: { path: ["pdfDocumentId"], equals: archived.id } },
          { metadata: { path: ["fileId"], equals: archived.fileId } },
          { metadata: { path: ["sourceFreezeToken", "approvalInstanceId"], equals: id } }
        ]
      },
      select: { id: true }
    }) : null;
    if (archived && (!spot || spotFreeze)) {
      await files.assertApprovalFormArchiveAnchor({
        pdfDocumentId: archived.id, fileId: archived.fileId, businessType, businessId,
        approvalInstanceId: archived.approvalInstanceId
      });
      const { file, buffer } = await files.getFileBuffer(archived.fileId);
      if (businessType === "expense_claim" && !(await isCurrentFormalApprovalPdf(buffer, "expense_claim"))) {
        const input = await this.buildRenderInput(instance);
        const refreshedBuffer = await markFormalApprovalPdf(await this.renderPdf(input), "expense_claim");
        const refreshedFileName = file.originalName || approvalFileName(input);
        if (actorUserId) {
          await this.persistRefreshedExpenseArchive(prisma, files, {
            pdfDocument: {
              id: archived.id,
              fileId: archived.fileId,
              approvalInstanceId: archived.approvalInstanceId ?? null
            },
            instance,
            actorUserId,
            buffer: refreshedBuffer,
            fileName: refreshedFileName
          });
        }
        return { buffer: refreshedBuffer, fileName: refreshedFileName };
      }
      if (voidedTemporaryAdvance && !(await this.isMarkedVoidedTemporaryAdvancePdf(buffer))) {
        const input = await this.buildRenderInput(instance);
        const refreshedBuffer = await this.markFormalOrVoidedApprovalPdf(
          await this.renderPdf(input),
          businessType,
          true
        );
        const refreshedFileName = file.originalName || approvalFileName(input);
        if (actorUserId) {
          await this.persistRefreshedTemporaryAdvanceArchive(prisma, files, {
            pdfDocument: {
              id: archived.id,
              fileId: archived.fileId,
              approvalInstanceId: archived.approvalInstanceId ?? null
            },
            instance,
            actorUserId,
            buffer: refreshedBuffer,
            fileName: refreshedFileName,
            voidedTemporaryAdvance: true
          });
        }
        return { buffer: refreshedBuffer, fileName: refreshedFileName };
      }
      return { buffer, fileName: file.originalName };
    }

    // 后台归档尚未完成时，使用原审批单渲染器生成供本次读取的正式版。
    if (spot) {
      const input = await this.buildSpotProcurementApprovalFormInput(instance);
      return { buffer: await renderSpotProcurementApprovalForm(input), fileName: spotProcurementApprovalFileName(input) };
    }
    const input = await this.buildRenderInput(instance);
    return {
      buffer: await this.markFormalOrVoidedApprovalPdf(
        await this.renderPdf(input),
        businessType,
        voidedTemporaryAdvance
      ),
      fileName: approvalFileName(input)
    };
  }

  private async isEmployeeLoanApproval(
    client: ApprovalFormClient,
    instance: Pick<ApprovalInstance, "businessType" | "businessId">
  ) {
    if (instance.businessType === "project_expense_request") {
      const expense = await client.projectExpenseRequest.findUnique({
        where: { id: instance.businessId },
        select: { expenseType: true, expenseSubtype: true }
      });
      return isRetiredProjectEmployeeLoan(expense);
    }
    return false;
  }

  private async retiredArchiveReason(client: ApprovalFormClient, instance: ApprovalInstance) {
    if (instance.businessType === "fund_execution_case") {
      const row = await client.fundExecutionCase.findFirst({
        where: { caseKey: instance.businessId, approvalInstanceId: instance.id },
        orderBy: { revision: "desc" },
        select: { fundExecutionId: true }
      });
      if (!row) return null;
      const execution = await client.fundExecution.findUnique({
        where: { id: row.fundExecutionId },
        select: { executionKind: true, direction: true }
      });
      return isRetiredWageOutflow(execution) ? RETIRED_WAGE_OUTFLOW_ARCHIVE : null;
    }
    return await this.isEmployeeLoanApproval(client, instance) ? RETIRED_EMPLOYEE_LOAN_ARCHIVE : null;
  }

  private async missingRetiredArchiveReason(client: ApprovalFormClient, instance: ApprovalInstance) {
    const reason = await this.retiredArchiveReason(client, instance);
    if (!reason) return null;
    const existing = await client.pdfDocument.findFirst({
      where: { approvalInstanceId: instance.id }, select: { id: true }
    });
    return existing ? null : reason;
  }

  private async loadContractApprovalFormRenderToken(
    client: ApprovalFormClient,
    contractVersionId: string
  ): Promise<ContractApprovalFormRenderToken | null> {
    const [instance, version] = await Promise.all([
      client.approvalInstance.findFirst({
        where: {
          businessType: "contract_version",
          businessId: contractVersionId
        },
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        select: { id: true, status: true, updatedAt: true }
      }),
      client.contractVersion.findUnique({
        where: { id: contractVersionId },
        select: {
          status: true,
          draftRevision: true,
          updatedAt: true
        }
      })
    ]);
    if (
      !instance ||
      instance.status !== "approved" ||
      !version ||
      !canUseCurrentContractApprovalForm(version.status)
    ) {
      return null;
    }
    return {
      approvalInstanceId: instance.id,
      approvalInstanceUpdatedAt: instance.updatedAt.getTime(),
      versionStatus: version.status,
      draftRevision: version.draftRevision,
      versionUpdatedAt: version.updatedAt.getTime()
    };
  }

  private sameContractApprovalFormRenderToken(
    left: ContractApprovalFormRenderToken,
    right: ContractApprovalFormRenderToken | null
  ) {
    return Boolean(
      right &&
      left.approvalInstanceId === right.approvalInstanceId &&
      left.approvalInstanceUpdatedAt === right.approvalInstanceUpdatedAt &&
      left.versionStatus === right.versionStatus &&
      left.draftRevision === right.draftRevision &&
      left.versionUpdatedAt === right.versionUpdatedAt
    );
  }

  // 审批通过后由各业务流程事务外调用，best-effort 生成审批单 PDF 并归档。幂等。
  async generateForInstance(instanceId: string, actorUserId: string): Promise<PdfDocument | null> {
    if (!this.prisma || !this.files) {
      throw new Error("Prisma and file services are required to generate approval form");
    }

    const claimToken = randomUUID();
    const acquisition = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "ApprovalInstance" WHERE "id" = ${instanceId} FOR UPDATE
      `);
      const instance = await tx.approvalInstance.findUnique({ where: { id: instanceId } });
      if (!instance || instance.status !== "approved") return { kind: "unavailable" as const };
      if (SPOT_PROCUREMENT_APPROVAL_TYPES.has(instance.businessType)) {
        return { kind: "spot" as const, instance };
      }

      const contractApprovalFormRenderToken =
        instance.businessType === "contract_version"
          ? await this.loadContractApprovalFormRenderToken(tx, instance.businessId)
          : null;
      if (
        instance.businessType === "contract_version" &&
        contractApprovalFormRenderToken?.approvalInstanceId !== instance.id
      ) {
        return { kind: "unavailable" as const };
      }

      const existing = await tx.pdfDocument.findFirst({
        where: { approvalInstanceId: instance.id }
      });
      if (existing) return { kind: "existing" as const, document: existing };

      const retiredArchiveReason = await this.retiredArchiveReason(tx, instance);
      if (retiredArchiveReason) throw new GoneException(retiredArchiveReason);

      await tx.$queryRaw(Prisma.sql`
        SELECT "approvalInstanceId" FROM "ApprovalFormGenerationClaim"
        WHERE "approvalInstanceId" = ${instanceId} FOR UPDATE
      `);
      const claim = await tx.approvalFormGenerationClaim.findUnique({
        where: { approvalInstanceId: instanceId }
      });
      const staleBefore = new Date(Date.now() - GENERATION_CLAIM_STALE_MS);
      if (claim && ["pending", "uploaded"].includes(claim.status) &&
        claim.claimedAt > staleBefore) {
        return { kind: "waiting" as const };
      }
      const nextStatus = claim?.uploadedFileId ? "uploaded" : "pending";
      if (claim) {
        await tx.approvalFormGenerationClaim.update({
          where: { approvalInstanceId: instanceId },
          data: {
            claimToken,
            status: nextStatus,
            claimedAt: new Date(),
            attemptCount: { increment: 1 },
            safeFailureCode: null
          }
        });
      } else {
        await tx.approvalFormGenerationClaim.create({
          data: {
            approvalInstanceId: instanceId,
            claimToken,
            status: "pending",
            claimedAt: new Date()
          }
        });
      }
      return {
        kind: "claimed" as const,
        instance,
        uploadedFileId: claim?.uploadedFileId ?? null,
        contractApprovalFormRenderToken,
        evidenceToken: await this.generationEvidenceToken(tx, instance)
      };
    });

    if (acquisition.kind === "unavailable") return null;
    if (acquisition.kind === "spot") {
      return this.refreshLatestForBusiness(
        acquisition.instance.businessType,
        acquisition.instance.businessId,
        actorUserId,
        "approval.approve"
      );
    }
    if (acquisition.kind === "existing") return acquisition.document;
    if (acquisition.kind === "waiting") return this.waitForGeneratedForm(instanceId);

    let uploadedFileId = acquisition.uploadedFileId;
    let input: Awaited<ReturnType<ApprovalFormService["buildRenderInput"]>>;
    try {
      input = await this.buildRenderInput(acquisition.instance);
      if (!uploadedFileId) {
        const voidedTemporaryAdvance = await this.isVoidedTemporaryAdvance(
          this.prisma,
          acquisition.instance.businessType,
          acquisition.instance.businessId
        );
        const buffer = await this.markFormalOrVoidedApprovalPdf(
          await this.renderPdf(input),
          acquisition.instance.businessType,
          voidedTemporaryAdvance
        );
        const file = await this.files.uploadPrivateFile({
        buffer,
        originalName: approvalFileName(input),
        mimeType: "application/pdf",
        sizeBytes: buffer.length,
          uploadedByUserId: actorUserId,
          approvalFormGenerationClaim: { approvalInstanceId: instanceId, claimToken }
        });
        uploadedFileId = file.id;
        const registered = await this.prisma.approvalFormGenerationClaim.updateMany({
          where: { approvalInstanceId: instanceId, claimToken, status: "pending" },
          data: { status: "uploaded", uploadedFileId, safeFailureCode: null }
        });
        if (registered.count === 0) {
          const current = await this.prisma.approvalFormGenerationClaim.findUnique({
            where: { approvalInstanceId: instanceId }
          });
          if (current?.claimToken !== claimToken || current.status !== "uploaded" ||
            current.uploadedFileId !== uploadedFileId) {
            throw new Error("审批单生成权已变化，请稍后重试");
          }
        }
      }
    } catch (error) {
      await this.prisma.approvalFormGenerationClaim.updateMany({
        where: { approvalInstanceId: instanceId, claimToken, status: "pending" },
        data: { status: "failed", safeFailureCode: "render_or_upload_failed" }
      });
      throw error;
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw(Prisma.sql`
          SELECT "id" FROM "ApprovalInstance" WHERE "id" = ${instanceId} FOR UPDATE
        `);
        const currentInstance = await tx.approvalInstance.findUnique({ where: { id: instanceId } });
        const latestInstance = await tx.approvalInstance.findFirst({
          where: { businessType: acquisition.instance.businessType, businessId: acquisition.instance.businessId },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }]
        });
        if (!currentInstance || currentInstance.status !== "approved" || latestInstance?.id !== instanceId ||
          await this.generationEvidenceToken(tx, currentInstance) !== acquisition.evidenceToken) {
          throw new ConflictException("审批状态或签批证据已变化，不能归档正式审批单");
        }
        await tx.$queryRaw(Prisma.sql`
          SELECT "approvalInstanceId" FROM "ApprovalFormGenerationClaim"
          WHERE "approvalInstanceId" = ${instanceId} FOR UPDATE
        `);
        const claim = await tx.approvalFormGenerationClaim.findUnique({
          where: { approvalInstanceId: instanceId }
        });
        if (!claim || claim.claimToken !== claimToken || claim.status !== "uploaded" ||
          claim.uploadedFileId !== uploadedFileId) {
          throw new Error("审批单生成权已变化，请稍后重试");
        }
        if (acquisition.contractApprovalFormRenderToken) {
          await tx.$queryRaw(Prisma.sql`
            SELECT "id" FROM "ContractVersion"
            WHERE "id" = ${acquisition.instance.businessId} FOR SHARE
          `);
          const currentToken = await this.loadContractApprovalFormRenderToken(
            tx,
            acquisition.instance.businessId
          );
          if (!this.sameContractApprovalFormRenderToken(
            acquisition.contractApprovalFormRenderToken,
            currentToken
          )) {
            throw new ConflictException("合同审批状态已变化，请刷新后重试");
          }
        }
        const existing = await tx.pdfDocument.findFirst({
          where: { approvalInstanceId: instanceId }
        });
        if (existing) return existing;
        const pdfDocument = await tx.pdfDocument.create({
        data: {
            businessType: acquisition.instance.businessType,
            businessId: acquisition.instance.businessId,
            fileId: uploadedFileId,
          templateKey: APPROVAL_FORM_TEMPLATE_KEY,
            approvalInstanceId: instanceId
        }
      });

        const completed = await tx.approvalFormGenerationClaim.updateMany({
          where: { approvalInstanceId: instanceId, claimToken, status: "uploaded" },
          data: { status: "completed", pdfDocumentId: pdfDocument.id, safeFailureCode: null }
        });
        if (completed.count !== 1) {
          throw new Error("审批单生成状态已变化，请稍后重试");
        }
        await this.audit.record(tx, {
        actorUserId,
        action: "approval.form.generate",
          businessType: acquisition.instance.businessType,
          businessId: acquisition.instance.businessId,
          metadata: {
            pdfDocumentId: pdfDocument.id,
            fileId: uploadedFileId,
            businessCode: input.businessCode
          }
      });
      return pdfDocument;
    });
    } catch (error) {
      await this.prisma.approvalFormGenerationClaim.updateMany({
        where: { approvalInstanceId: instanceId, claimToken, status: "uploaded" },
        data: { status: "failed", safeFailureCode: "finalize_retry_required" }
      });
      throw error;
    }
  }

  private async generationEvidenceToken(client: ApprovalFormClient, instance: {
    id: string; status: string; applicantUserId: string; frozenNodes: unknown;
  }) {
    const logs = await client.approvalActionLog.findMany({
      where: { approvalInstanceId: instance.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }]
    });
    return createHash("sha256").update(JSON.stringify({
      status: instance.status, applicantUserId: instance.applicantUserId,
      frozenNodes: instance.frozenNodes, logs
    })).digest("hex");
  }

  private async waitForGeneratedForm(instanceId: string) {
    for (let attempt = 0; attempt < GENERATION_WAIT_ATTEMPTS; attempt += 1) {
      const existing = await this.prisma!.pdfDocument.findFirst({
        where: { approvalInstanceId: instanceId }
      });
      if (existing) return existing;
      await new Promise<void>((resolve) => setTimeout(resolve, GENERATION_WAIT_INTERVAL_MS));
    }
    return null;
  }

  /**
   * 零星采购业务动作提交后的 best-effort 刷新入口。
   * 生成失败只留可重试审计，不把 PDF 派生失败传回主业务。
   */
  async tryRefreshLatestForBusiness(
    businessType: string,
    businessId: string,
    actorUserId?: string,
    trigger = "approval.refresh"
  ): Promise<void> {
    try {
      await this.refreshLatestForBusiness(businessType, businessId, actorUserId, trigger);
    } catch (error) {
      await this.recordRefreshFailure(
        businessType,
        businessId,
        actorUserId ?? "system",
        trigger,
        error
      ).catch(() => undefined);
    }
  }

  /**
   * 生成或刷新业务原始审批单。
   *
   * 零星采购原始审批单在审批通过时冻结；待补合同暂付款若在已批未付阶段作废，
   * 允许按最新业务状态刷新留存 PDF 为带「已作废」标识的正式件。
   */
  async refreshLatestForBusiness(
    businessType: string,
    businessId: string,
    actorUserId?: string,
    trigger = "approval.refresh"
  ): Promise<PdfDocument | null> {
    if (!this.prisma || !this.files) {
      throw new Error("审批单刷新依赖未正确配置");
    }
    if (businessType === "temporary_contract_advance") {
      const instance = await this.prisma.approvalInstance.findFirst({
        where: { businessType, businessId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }]
      });
      if (!instance || instance.status !== "approved") {
        return null;
      }
      const effectiveActorId = actorUserId ?? instance.applicantUserId;
      const existing = await this.prisma.pdfDocument.findFirst({
        where: { approvalInstanceId: instance.id }
      });
      if (!existing) {
        return this.generateForInstance(instance.id, effectiveActorId);
      }
      const freezeToken = await this.loadApprovalFormFreezeToken(this.prisma, instance);
      const voidedTemporaryAdvance = await this.isVoidedTemporaryAdvance(this.prisma, businessType, businessId);
      const input = await this.buildRenderInput(instance);
      const buffer = await this.markFormalOrVoidedApprovalPdf(
        await this.renderPdf(input),
        businessType,
        voidedTemporaryAdvance
      );
      const fileName = approvalFileName(input);
      const currentInstance = await this.prisma.approvalInstance.findFirst({
        where: { businessType, businessId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }]
      });
      if (
        !currentInstance ||
        currentInstance.id !== instance.id ||
        currentInstance.status !== "approved" ||
        !this.sameApprovalFormFreezeToken(freezeToken, await this.loadApprovalFormFreezeToken(this.prisma, currentInstance))
      ) {
        throw new ConflictException("审批单状态已变化，本次刷新已取消");
      }
      const swappedFileId = await this.persistRefreshedTemporaryAdvanceArchive(this.prisma, this.files, {
        pdfDocument: {
          id: existing.id,
          fileId: existing.fileId,
          approvalInstanceId: existing.approvalInstanceId ?? null
        },
        instance,
        actorUserId: effectiveActorId,
        buffer,
        fileName,
        voidedTemporaryAdvance
      });
      return { ...existing, fileId: swappedFileId };
    }
    if (!SPOT_PROCUREMENT_APPROVAL_TYPES.has(businessType)) {
      throw new Error("当前业务类型不支持最新审批单刷新");
    }
    const effectiveSpotActorId = actorUserId ?? "system";

    const source = await this.prisma.$transaction(async (tx) => {
      const instance = await this.loadLatestApprovalInstance(tx, businessType, businessId);
      if (instance.status !== "approved") {
        return { notApproved: true as const };
      }
      const currentPdf = await tx.pdfDocument.findFirst({
        where: {
          businessType,
          businessId,
          templateKey: SPOT_PROCUREMENT_APPROVAL_ORIGINAL_TEMPLATE_KEY
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }]
      });
      if (currentPdf) {
        return { currentPdf };
      }
      return {
        instance,
        freezeToken: await this.loadApprovalFormFreezeToken(tx, instance)
      };
    });
    if ("notApproved" in source) {
      return null;
    }
    if ("currentPdf" in source && source.currentPdf) {
      return source.currentPdf;
    }
    const { instance, freezeToken } = source;
    // 签批信息读取、PDF 渲染与私有文件上传全部在数据库事务外执行。
    const input = await this.buildSpotProcurementApprovalFormInput(instance);
    const buffer = await markFormalApprovalPdf(await renderSpotProcurementApprovalForm(input));
    const file = await this.files.uploadPrivateFile({
      buffer,
      originalName: spotProcurementApprovalFileName(input),
      mimeType: "application/pdf",
      sizeBytes: buffer.length,
      uploadedByUserId: effectiveSpotActorId
    });

    let orphanReason: "stale_snapshot" | "association_failed" = "association_failed";
    let associationResult;
    try {
      associationResult = await this.prisma.$transaction(async (tx) => {
        await this.lockSpotBusiness(tx, businessType, businessId);
        const currentInstance = await this.loadLatestApprovalInstance(tx, businessType, businessId);
        const currentFreezeToken = await this.loadApprovalFormFreezeToken(
          tx,
          currentInstance
        );
        if (
          currentInstance.status !== "approved" ||
          !this.sameApprovalFormFreezeToken(freezeToken, currentFreezeToken)
        ) {
          orphanReason = "stale_snapshot";
          throw new Error("审批结论已变化，本次原始审批单不再关联");
        }

        const alreadyCurrent = await tx.pdfDocument.findFirst({
          where: {
            businessType,
            businessId,
            templateKey: SPOT_PROCUREMENT_APPROVAL_ORIGINAL_TEMPLATE_KEY
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }]
        });
        if (alreadyCurrent) {
          return { pdfDocument: alreadyCurrent, uploadedFileLinked: false as const };
        }

        const pdfDocument = await tx.pdfDocument.create({
          data: {
            businessType,
            businessId,
            fileId: file.id,
            templateKey: SPOT_PROCUREMENT_APPROVAL_ORIGINAL_TEMPLATE_KEY
          }
        });

        await this.audit.record(tx, {
          actorUserId: effectiveSpotActorId,
          action: "approval.form.freeze",
          businessType,
          businessId,
          metadata: {
            pdfDocumentId: pdfDocument.id,
            fileId: file.id,
            trigger,
            templateKey: SPOT_PROCUREMENT_APPROVAL_ORIGINAL_TEMPLATE_KEY,
            sourceFreezeToken: {
              approvalInstanceId: freezeToken.approvalInstanceId,
              approvalInstanceUpdatedAt: freezeToken.approvalInstanceUpdatedAt,
              latestActionLogId: freezeToken.latestActionLogId
            }
          }
        });
        return { pdfDocument, uploadedFileLinked: true as const };
      });
    } catch (error) {
      await this.handleUnlinkedApprovalFormFile({
        businessType,
        businessId,
        actorUserId: effectiveSpotActorId,
        trigger,
        orphanFileId: file.id,
        reason: orphanReason
      });
      throw error;
    }

    if (!associationResult.uploadedFileLinked) {
      await this.handleUnlinkedApprovalFormFile({
        businessType,
        businessId,
        actorUserId: effectiveSpotActorId,
        trigger,
        orphanFileId: file.id,
        reason: "already_current"
      });
    }
    return associationResult.pdfDocument;
  }

  // 下载或在线预览审批单：基于登录态与业务权限校验；下载件动态叠加下载人水印并记录审计，不再强制二次输密码。
  async renderForDownload(
    businessType: string,
    businessId: string,
    downloaderUserId: string,
    confirmationPassword: string | undefined,
    downloadReason: string | undefined,
    expectedApprovalInstanceId?: string,
    disposition: "inline" | "attachment" = "attachment"
  ) {
    if (!this.prisma || !this.files) {
      throw new Error("Prisma and file services are required to download approval form");
    }
    const target = await this.resolveProxiedApprovalTarget(businessType, businessId);
    businessType = target.businessType;
    businessId = target.businessId;
    const resolvedReason =
      downloadReason?.trim() || (disposition === "inline" ? "在线预览" : "业务留存下载");
    const isPreview = disposition === "inline";
    const auditAction = isPreview ? "approval.form.preview" : "approval.form.download";
    const currentInstance = await this.prisma.approvalInstance.findFirst({
      where: { businessType, businessId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }]
    });
    const pendingActiveRound = currentInstance && businessType !== "contract_version" &&
      !SPOT_PROCUREMENT_APPROVAL_TYPES.has(businessType) &&
      APPROVAL_ROUND_ACTIVE_STATUSES.has(currentInstance.status);
    const pendingSpotRound = currentInstance &&
      SPOT_PROCUREMENT_APPROVAL_TYPES.has(businessType) &&
      APPROVAL_ROUND_ACTIVE_STATUSES.has(currentInstance.status);
    if (businessType === "contract_version") {
      await this.files.assertCanDownloadContractApprovalForm(businessId, downloaderUserId);
    } else if (SPOT_PROCUREMENT_APPROVAL_TYPES.has(businessType)) {
      if (!this.spotAccess) {
        throw new Error("零星采购审批单下载授权依赖未正确配置");
      }
      const access = await this.spotAccess.resolveBusinessDownloadAccess(
        businessType,
        businessId,
        downloaderUserId
      );
      if (access !== "allowed") {
        throw new ForbiddenException("当前账号无权下载该零星采购审批单");
      }
    } else if (pendingActiveRound) {
      await this.assertCanViewPendingParallelRound(this.prisma, this.files, currentInstance, downloaderUserId);
    } else {
      await this.files.assertCanDownloadApprovalFormByBusiness(
        businessType,
        businessId,
        downloaderUserId
      );
    }

    const requestedExpenseRound = businessType === "expense_claim" ? expectedApprovalInstanceId : undefined;
    if (requestedExpenseRound !== undefined && currentInstance?.id !== requestedExpenseRound) {
      throw new ConflictException("该费用审批轮已失效，请查看当前审批单");
    }
    if (confirmationPassword?.trim()) {
      if (!this.auth) {
        throw new Error("Auth service is required to confirm approval form download");
      }
      await this.auth.confirmPassword(downloaderUserId, confirmationPassword);
    }

    if (businessType === "contract_version") {
      const instance = currentInstance;
      if (instance?.status === "in_progress") {
        return this.renderPendingContractApproval(this.prisma, this.files, instance, downloaderUserId, resolvedReason, disposition);
      }
    }

    if (pendingActiveRound && currentInstance) {
      return this.renderPendingParallelApproval(this.prisma, currentInstance, downloaderUserId, resolvedReason, disposition);
    }

    const parallel = await this.currentParallelApplication(businessType, businessId);
    if (parallel) {
      const token = await this.loadApprovalFormFreezeToken(this.prisma, parallel);
      const downloader = await this.prisma.user.findUnique({ where: { id: downloaderUserId } });
      const incomplete = parallel.status !== "approved";
      const watermark = isPreview
        ? (incomplete ? ["审批未完成 · 仅供查看办理进度"] : undefined)
        : [...(incomplete ? ["审批未完成 · 仅供查看办理进度"] : []), `下载人：${downloader?.name ?? "下载人未读取"}`, formatDateTime(new Date())];
      const input = await this.buildSpotProcurementApprovalFormInput(parallel, watermark);
      let buffer = await renderSpotProcurementApprovalForm(input);
      if (!incomplete) buffer = await markFormalApprovalPdf(buffer);
      const current = await this.currentParallelApplication(businessType, businessId);
      if (!current || current.status !== parallel.status || !this.sameApprovalFormFreezeToken(token, await this.loadApprovalFormFreezeToken(this.prisma, current))) {
        throw new ConflictException("审批轮或签名记录已变化，请刷新后重新下载");
      }
      await this.audit.record(this.prisma, { actorUserId: downloaderUserId, action: auditAction, businessType, businessId,
        metadata: { approvalInstanceId: parallel.id, downloadReason: resolvedReason, incomplete } });
      return { buffer, fileName: `${incomplete ? "审批未完成-" : ""}${spotProcurementApprovalFileName(input)}` };
    }

    if (pendingSpotRound && currentInstance) {
      return this.renderPendingParallelApproval(this.prisma, currentInstance, downloaderUserId, resolvedReason, disposition);
    }

    // 复用归档 PdfDocument 做权限锚点与幂等；其字节为无水印存档件，下载件按下载人重渲染。
    const pdfDocument = await this.getOrCreateByBusiness(
      businessType,
      businessId,
      downloaderUserId
    ).catch((error: unknown) => {
      if (error instanceof Error && error.message === "当前业务尚未完成审批，暂不能生成审批单") {
        throw new Error("当前业务尚未完成审批，暂不能下载审批单");
      }
      throw error;
    });
    if (!pdfDocument) {
      throw new Error("审批单暂未生成，请先确认审批已完成后再下载");
    }
    await this.files.assertApprovalFormArchiveAnchor({
      pdfDocumentId: pdfDocument.id,
      fileId: pdfDocument.fileId,
      businessType,
      businessId,
      approvalInstanceId: pdfDocument.approvalInstanceId ?? null
    });
    const contractRenderToken = businessType === "contract_version"
      ? await this.loadContractApprovalFormRenderToken(this.prisma, businessId)
      : null;
    if (
      businessType === "contract_version" &&
      (
        !contractRenderToken ||
        pdfDocument.approvalInstanceId !==
          contractRenderToken.approvalInstanceId
      )
    ) {
      throw new ConflictException("合同审批状态已变化，请刷新后重新下载");
    }

    const instance = pdfDocument.approvalInstanceId
      ? await this.prisma.approvalInstance.findUnique({
          where: { id: pdfDocument.approvalInstanceId }
        })
      : await this.prisma.approvalInstance.findFirst({
          where: { businessType, businessId, status: "approved" },
          orderBy: { updatedAt: "desc" }
        });
    if (!instance || instance.status !== "approved" || instance.businessType !== businessType || instance.businessId !== businessId) {
      throw new Error("当前业务尚未完成审批，暂不能下载审批单");
    }

    if (requestedExpenseRound !== undefined && instance.id !== requestedExpenseRound) {
      throw new ConflictException("该费用审批轮已失效，请查看当前审批单");
    }
    const downloadToken = await this.loadApprovalFormFreezeToken(this.prisma, instance);
    const voidedTemporaryAdvance = await this.isVoidedTemporaryAdvance(this.prisma, businessType, businessId);
    const downloader = await this.prisma.user.findUnique({ where: { id: downloaderUserId } });
    const baseWatermark = buildDynamicPdfWatermarkLines({
      name: downloader?.name ?? "下载人未读取",
      phone: downloader?.phone
    });
    const watermark = voidedTemporaryAdvance
      ? ["已作废 · 严禁作为付款依据", ...baseWatermark]
      : baseWatermark;
    const archived = await this.files.getFileBuffer(pdfDocument.fileId);
    const canReuseArchived =
      businessType !== "settlement" &&
      (voidedTemporaryAdvance
        ? await this.isMarkedVoidedTemporaryAdvancePdf(archived.buffer)
        : await isCurrentFormalApprovalPdf(archived.buffer, businessType));
    let businessCode: string;
    let fileName: string;
    let original: Buffer;
    let activeFileId = pdfDocument.fileId;
    if (canReuseArchived) {
      original = archived.buffer;
      if (archived.file?.originalName) {
        fileName = archived.file.originalName;
        businessCode = archived.file.originalName.replace(/\.pdf$/iu, "");
      } else if (businessType !== "contract_version" && !SPOT_PROCUREMENT_APPROVAL_TYPES.has(businessType)) {
        businessCode = await this.resolveBusinessCode(this.prisma, businessType, businessId);
        fileName = approvalFileName({
          title: BUSINESS_TYPE_LABELS[businessType] ?? "业务审批单",
          businessCode
        });
      } else {
        const input = await this.buildRenderInput(instance);
        businessCode = input.businessCode;
        fileName = approvalFileName(input);
      }
    } else {
      const input = await this.buildRenderInput(instance);
      businessCode = input.businessCode;
      fileName = approvalFileName(input);
      original = businessType === "settlement" ? await this.renderPdf(input) : archived.buffer;
      const upToDate = voidedTemporaryAdvance
        ? await this.isMarkedVoidedTemporaryAdvancePdf(original)
        : await isCurrentFormalApprovalPdf(original, businessType);
      if (!upToDate) {
        original = SPOT_PROCUREMENT_APPROVAL_TYPES.has(businessType)
          ? await renderSpotProcurementApprovalForm(await this.buildSpotProcurementApprovalFormInput(instance))
          : await this.renderPdf(input);
        original = await this.markFormalOrVoidedApprovalPdf(original, businessType, voidedTemporaryAdvance);
        if (businessType === "expense_claim") {
          activeFileId = await this.persistRefreshedExpenseArchive(this.prisma, this.files, {
            pdfDocument: {
              id: pdfDocument.id,
              fileId: pdfDocument.fileId,
              approvalInstanceId: pdfDocument.approvalInstanceId ?? null
            },
            instance,
            actorUserId: downloaderUserId,
            buffer: original,
            fileName
          });
        } else if (voidedTemporaryAdvance) {
          activeFileId = await this.persistRefreshedTemporaryAdvanceArchive(this.prisma, this.files, {
            pdfDocument: {
              id: pdfDocument.id,
              fileId: pdfDocument.fileId,
              approvalInstanceId: pdfDocument.approvalInstanceId ?? null
            },
            instance,
            actorUserId: downloaderUserId,
            buffer: original,
            fileName,
            voidedTemporaryAdvance: true
          });
        }
      }
    }
    const buffer = isPreview ? original : await watermarkApprovalPdf(original, watermark);

    if (contractRenderToken) {
      const currentToken = await this.loadContractApprovalFormRenderToken(
        this.prisma,
        businessId
      );
      if (!this.sameContractApprovalFormRenderToken(contractRenderToken, currentToken)) {
        throw new ConflictException("合同审批状态已变化，请刷新后重新下载");
      }
    }

    const latestInstance = await this.prisma.approvalInstance.findFirst({
      where: { businessType, businessId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }]
    });
    if (!latestInstance || latestInstance.status !== "approved" || !this.sameApprovalFormFreezeToken(
      downloadToken, await this.loadApprovalFormFreezeToken(this.prisma, latestInstance))) {
      throw new ConflictException("审批状态或签名记录已变化，请刷新后重新下载");
    }

    await this.audit.record(this.prisma, {
      actorUserId: downloaderUserId,
      action: auditAction,
      businessType,
      businessId,
      metadata: { fileId: activeFileId, businessCode, downloadReason: resolvedReason }
    });

    return { buffer, fileName };
  }

  private async renderPendingContractApproval(
    prisma: PrismaService,
    files: FileService,
    instance: ApprovalInstance,
    downloaderUserId: string,
    downloadReason: string,
    disposition: "inline" | "attachment" = "attachment"
  ) {
    const { businessType, businessId } = instance;
    const snapshot = await this.pendingContractRound(businessId, instance);
    if (!snapshot) throw new ConflictException("合同审批状态已变化，请刷新后重新下载");
    const token = await this.loadApprovalFormFreezeToken(prisma, instance);
    const downloader = await prisma.user.findUnique({ where: { id: downloaderUserId } });
    const input = await this.buildRenderInput(instance, undefined, snapshot);
    const isPreview = disposition === "inline";
    const buffer = await this.renderPdf({
      ...input,
      title: `${input.title}（审批未完成）`,
      ...(isPreview ? {} : { watermark: ["审批未完成 · 仅供查看办理进度", `下载人：${downloader?.name ?? "下载人未读取"}`, formatDateTime(new Date())] })
    });
    try {
      await files.assertCanDownloadContractApprovalForm(businessId, downloaderUserId);
    } catch (error) {
      if (!(error instanceof BadRequestException)) throw error;
      throw new ConflictException("合同审批状态已变化，请刷新后重新下载");
    }
    const current = await prisma.approvalInstance.findFirst({
      where: { businessType, businessId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }]
    });
    const currentSnapshot = current && await this.pendingContractRound(businessId, current);
    if (!current || !currentSnapshot || (snapshot.legacyVersionUpdatedAt !== undefined && !isDeepStrictEqual(snapshot, currentSnapshot)) ||
        !this.sameApprovalFormFreezeToken(token, await this.loadApprovalFormFreezeToken(prisma, current))) {
      throw new ConflictException("合同审批状态或签名记录已变化，请刷新后重新下载");
    }
    await this.audit.record(prisma, { actorUserId: downloaderUserId, action: isPreview ? "approval.form.preview" : "approval.form.download", businessType, businessId,
      metadata: { approvalInstanceId: instance.id, businessCode: input.businessCode, downloadReason, incomplete: true } });
    return { buffer, fileName: approvalFileName(input) };
  }

  private async assertCanViewPendingParallelRound(
    prisma: PrismaService, files: FileService, instance: ApprovalInstance, actorUserId: string
  ) {
    if (instance.businessType !== "expense_claim") {
      return files.assertCanViewApprovalFlow(instance.businessType, instance.businessId, actorUserId);
    }
    const claim = await prisma.expenseClaim.findUnique({
      where: { id: instance.businessId },
      select: { status: true, voidedAt: true, approvalInstanceId: true }
    });
    if (!this.approvalProgress || claim?.status !== "approval_pending" || claim.voidedAt || claim.approvalInstanceId !== instance.id) {
      throw new NotFoundException("当前费用审批单不存在或已失效");
    }
    await this.approvalProgress.detail(instance.id, actorUserId, true);
  }

  /**
   * 新并联机制办理中下载：只渲染当前轮有效签字，未签职责留空，标题与水印均标记未完成。
   * 生成前后核对实例冻结版本，避免写入旧轮产物或把旧轮签名混入新轮。
   */
  private async renderPendingParallelApproval(
    prisma: PrismaService,
    instance: ApprovalInstance,
    downloaderUserId: string,
    downloadReason: string,
    disposition: "inline" | "attachment" = "attachment"
  ) {
    const { businessType, businessId } = instance;
    const token = await this.loadApprovalFormFreezeToken(prisma, instance);
    const downloader = await prisma.user.findUnique({ where: { id: downloaderUserId } });
    const input = await this.buildRenderInput(instance, undefined, undefined, "approval_pending");
    const isPreview = disposition === "inline";
    const watermark = isPreview
      ? ["审批未完成 · 仅供查看办理进度"]
      : ["审批未完成 · 仅供查看办理进度", `下载人：${downloader?.name ?? "下载人未读取"}`, formatDateTime(new Date())];
    const buffer = await this.renderPdf({ ...input, title: `${input.title}（审批未完成）`, incompleteRound: true, watermark });
    const current = await prisma.approvalInstance.findFirst({
      where: { businessType, businessId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }]
    });
    if (!current || current.id !== instance.id || !APPROVAL_ROUND_ACTIVE_STATUSES.has(current.status) ||
        !this.sameApprovalFormFreezeToken(token, await this.loadApprovalFormFreezeToken(prisma, current))) {
      throw new ConflictException("审批轮或签名记录已变化，请刷新后重新下载");
    }
    await this.audit.record(prisma, { actorUserId: downloaderUserId, action: isPreview ? "approval.form.preview" : "approval.form.download", businessType, businessId,
      metadata: { approvalInstanceId: instance.id, businessCode: input.businessCode, downloadReason, incomplete: true } });
    return { buffer, fileName: `审批未完成-${approvalFileName(input)}` };
  }

  private async pendingContractRound(businessId: string, instance: Parameters<typeof contractPendingApprovalSnapshot>[1]) {
    if (!this.prisma) return null;
    const version = await this.prisma.contractVersion.findUnique({
      where: { id: businessId },
      select: { id: true, status: true, numericProtocolVersion: true, draftRevision: true,
        documentContentRevision: true, documentContentFingerprint: true, contractId: true, updatedAt: true,
        draftData: true, versionNo: true, amountLimitType: true, amountCents: true, signingSubjectType: true,
        companyEntityNameSnapshot: true, affiliateNameSnapshot: true, companyEntityIdSnapshot: true,
        companyEntityVersionId: true, affiliateAssignmentId: true, affiliateBusinessPartyVersionId: true }
    });
    if (version && isPendingLegacyContractCutover(version, instance)) {
      const contract = await this.prisma.contract.findUnique({ where: { id: version.contractId },
        select: { code: true, voidedAt: true } });
      if (!contract?.code?.trim() || contract.voidedAt) return null;
      const draft = approvalEvidenceMetadata(version.draftData);
      const parties = approvalEvidenceMetadata(draft.partyValues);
      const relationship = downstreamContractRelationship(version);
      const counterpartyName =
        relationship === "inside" || relationship === "outside"
          ? parties.party_b
          : relationship === "upward"
            ? parties.party_a
            : undefined;
      const companyName = version.companyEntityNameSnapshot ?? "";
      const signingParty = version.signingSubjectType === "affiliate" ? version.affiliateNameSnapshot : companyName;
      const partyA = typeof parties.party_a === "string" && parties.party_a.trim() ? parties.party_a.trim() : (signingParty || "待核对");
      const partyB =
        typeof parties.party_b === "string" && parties.party_b.trim()
          ? parties.party_b.trim()
          : relationship !== "upward" && typeof counterpartyName === "string" && counterpartyName.trim()
            ? counterpartyName.trim()
            : relationship === "upward" && companyName
              ? companyName
              : "待核对";
      const facts: ReturnType<typeof pendingContractFormFacts> = {
        code: contract.code, companyName, contractName: simpleText(draft.contractName),
        summary: [
          { label: "合同名称", value: typeof draft.contractName === "string" && draft.contractName.trim() ? draft.contractName : "待核对" },
          { label: "甲方", value: partyA },
          { label: "乙方", value: partyB },
          { label: "对方单位", value: typeof counterpartyName === "string" && counterpartyName.trim() ? counterpartyName : "待核对" },
          { label: "合同分类", value: CONTRACT_RELATIONSHIP_LABELS[relationship] },
          { label: "签约主体", value: signingParty || "待核对" },
          { label: "合同金额", value: version.amountLimitType === "uncapped" || version.amountLimitType === "unlimited" ? "无固定总价" : formatYuan(version.amountCents) },
          { label: "版本号", value: `第 ${version.versionNo} 版` }
        ]
      };
      return { facts, legacyVersionUpdatedAt: version.updatedAt.getTime() };
    }
    const snapshot = contractPendingApprovalSnapshot(version ?? null, instance);
    return snapshot ? { facts: pendingContractFormFacts(snapshot) } : null;
  }

  private async currentParallelApplication(businessType: string, businessId: string) {
    if (businessType !== "spot_procurement_version" || !this.prisma) return null;
    const instance = await this.prisma.approvalInstance.findFirst({ where: { businessType, businessId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
    if (!instance) return null;
    if (hasVersionedApprovalNodes(instance.frozenNodes) && !isParallelApprovalRound(instance.frozenNodes)) throw new BadRequestException("审批职责协议版本无效，请联系管理员核对");
    if (!isParallelApprovalRound(instance.frozenNodes)) return null;
    const version = await this.prisma.spotProcurementVersion.findUnique({ where: { id: businessId } });
    const procurement = version ? await this.prisma.spotProcurement.findUnique({ where: { id: version.procurementId } }) : null;
    if (!version || !procurement || procurement.currentVersionId !== businessId || !["approved", "approval_pending"].includes(instance.status)) {
      throw new ConflictException("该审批轮已失效，请查看当前采购申请");
    }
    return instance;
  }

  // 收集渲染审批单所需的全部数据（业务摘要、我方主体、签批人姓名/职位/签名图）。
  private async buildRenderInput(instance: {
    id: string;
    status: string;
    businessType: string;
    businessId: string;
    applicantUserId: string;
    flowType?: string;
    frozenNodes: unknown;
  }, client?: ApprovalFormClient, pendingContract?: { facts: ReturnType<typeof pendingContractFormFacts>; legacyVersionUpdatedAt?: number }, evidenceStatus?: string): Promise<RenderInput> {
    const prisma = client ?? (this.prisma as ApprovalFormClient);
    const allLogs = await prisma.approvalActionLog.findMany({
      where: { approvalInstanceId: instance.id },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }]
    });

    const logs = approvalFormEvidence(instance, evidenceStatus ?? (pendingContract ? "approval_pending" : instance.status), allLogs);

    let approvalActionSetHash: string | undefined;
    if (instance.businessType === "settlement") {
      const submission = [...allLogs].reverse().find(log => log.action === "submit");
      if (!submission?.signatureVersionIdSnapshot || !submission.signatureFileIdSnapshot ||
          !submission.signatureSha256Snapshot || !approvalEvidenceMetadata(submission.metadata).approverName) {
        throw new BadRequestException("编制人提交身份与签名证据不完整，不能生成结算单");
      }
      approvalActionSetHash = settlementApprovalActionSetHash([submission, ...logs]);
    }
    const facts = await additionalApprovalFacts(prisma, instance.businessType, instance.businessId, logs, instance.id)
      ?? await this.loadExtraApprovalFacts(prisma, instance.businessType, instance.businessId);
    const submittedContract = instance.businessType === "contract_version" && instance.status === "approved"
      ? contractRoundSubmissionSnapshot(instance.frozenNodes) : null;
    const frozenContract = pendingContract?.facts ??
      (submittedContract?.bodySource === "rich_html_pdf" && submittedContract.contractVersionId === instance.businessId
        ? pendingContractFormFacts(submittedContract) : undefined);
    const [businessCode, companyName, expenseClaim, projectFundPlan] = await Promise.all([
      frozenContract?.code ?? facts?.code ?? this.resolveBusinessCode(prisma, instance.businessType, instance.businessId),
      frozenContract?.companyName ?? facts?.companyName ?? this.resolveCompanyName(prisma, instance.businessType, instance.businessId),
      this.loadExpenseClaimApprovalFacts(prisma, instance.businessType, instance.businessId),
      this.loadProjectFundPlanPdfData(prisma, instance.businessType, instance.businessId)
    ]);

    const relationships = logs.map((log) => frozenApprovalRelationship(log.action, log.metadata));
    const actorIds = Array.from(new Set([
      instance.applicantUserId,
      ...logs.map((log) => log.actorUserId),
      ...logs.flatMap((log) =>
        log.representedUserId ? [log.representedUserId] : []
      ),
      ...relationships.flatMap((relationship) =>
        relationship ? [relationship.fromUserId, relationship.toUserId] : []
      )
    ]));
    const users = await prisma.user.findMany({ where: { id: { in: actorIds } } });
    const nameById = new Map(users.map((user) => [user.id, user.name]));
    const signatureBufferByLogId = new Map<string, Buffer | null>();
    const signatureFilePromiseById = new Map<string, Promise<Buffer>>();
    const signatureEntries = await Promise.all(logs.map(async (log): Promise<[string, Buffer | null]> => {
      const fileId = log.signatureFileIdSnapshot;
      if (!fileId) {
        return [log.id, null];
      }
      if (!this.files) {
        throw new BadRequestException("审批签名文件服务不可用，请稍后重试");
      }
      if (pendingContract?.legacyVersionUpdatedAt !== undefined) {
        const evidence = await readLegacyContractSignature(prisma, this.files, log);
        if (typeof evidence === "string") throw new BadRequestException("原合同签名证据暂不可核验，不能下载审批单");
        return [log.id, evidence];
      }
      let bufferPromise = signatureFilePromiseById.get(fileId);
      if (!bufferPromise) {
        bufferPromise = this.files.getFileBuffer(fileId).then((res) => res.buffer);
        signatureFilePromiseById.set(fileId, bufferPromise);
      }
      const buffer = await bufferPromise;
      return [
        log.id,
        verifyApprovalSignatureSnapshot(buffer, log.signatureSha256Snapshot)
      ];
    }));
    for (const [logId, signatureBuffer] of signatureEntries) {
      signatureBufferByLogId.set(logId, signatureBuffer);
    }

    const submitterName = nameById.get(instance.applicantUserId) ?? "申请人未读取";
    const applicantName =
      expenseClaim?.applicantName?.trim() ||
      facts?.applicantName ||
      submitterName;
    const resolvedExpenseClaim = expenseClaim
      ? {
          claimType: expenseClaim.claimType,
          incidentalExpenseCategory: expenseClaim.incidentalExpenseCategory,
          projectName: expenseClaim.projectName,
          handlerName:
            expenseClaim.handlerName?.trim() ||
            nameById.get(instance.applicantUserId) ||
            "",
          generalProcurementId: expenseClaim.generalProcurementId,
          generalProcurementCode: expenseClaim.generalProcurementCode,
          linkedProcurementKind: expenseClaim.linkedProcurementKind,
          linkedProcurementCodes: expenseClaim.linkedProcurementCodes,
          submittedAt: expenseClaim.submittedAt,
          reason: expenseClaim.reason,
          requestedAmountCents: expenseClaim.requestedAmountCents,
          requestedAmountYuan: expenseClaim.requestedAmountYuan,
          loanOffsetAmountCents: expenseClaim.loanOffsetAmountCents,
          companyPayableAmountCents: expenseClaim.companyPayableAmountCents,
          paymentMethod: expenseClaim.paymentMethod,
          payeeName: expenseClaim.payeeName,
          payeeAccountName: expenseClaim.payeeAccountName,
          payeeBankName: expenseClaim.payeeBankName,
          payeeBankAccount: expenseClaim.payeeBankAccount,
          loanFundingChannel: expenseClaim.loanFundingChannel,
          loanExpectedClearanceAt: expenseClaim.loanExpectedClearanceAt,
          lines: expenseClaim.lines
        }
      : null;
    const summary = frozenContract?.summary ?? facts?.summary ?? await this.resolveBusinessSummary(
      prisma,
      instance.businessType,
      instance.businessId,
      {
        applicantName,
        companyName
      }
    );

    const renderedLogs = logs.map((log, index) => {
      const relationship = relationships[index];
      let relationshipText = "";
      if (log.action === "transfer" || log.action === "delegate") {
        relationshipText = relationship
          ? `${relationship.kind === "transfer" ? "转交" : "委托"}关系：${nameById.get(relationship.fromUserId) ?? "原审批人未读取"} → ${nameById.get(relationship.toUserId) ?? "接收人未读取"}（${ROLE_LABELS[relationship.fromRoleKey] ?? "审批岗位未读取"}）`
          : "历史记录未冻结委托/转交双方关系";
      } else if (
        log.representedUserId &&
        log.representedUserId !== log.actorUserId
      ) {
        relationshipText = `代批关系：${approvalEvidenceMetadata(log.metadata).representedName ?? "原审批人未读取"} → ${approvalEvidenceMetadata(log.metadata).approverName ?? "实际审批人未读取"}（${log.approvedRoleKey ? (ROLE_LABELS[log.approvedRoleKey] ?? "审批岗位未读取") : "审批岗位未冻结"}）`;
      }
      return {
        actionKey: log.action,
        approvedRoleKey: log.approvedRoleKey ?? null,
        name: approvalEvidenceMetadata(log.metadata).approverName as string,
        position: log.approvedRoleKey
          ? roleLabel(log.approvedRoleKey as RoleKey)
          : "历史签名未冻结",
        action: actionLabel(log.action),
        signedAt: formatDateTime(log.createdAt),
        comment: log.comment ?? "",
        relationship: relationshipText,
        signature: signatureBufferByLogId.get(log.id) ?? null,
        createdAt: log.createdAt
      };
    });

    const nodes = instance.frozenNodes as unknown as FrozenNode[];
    return {
      approvalActionSetHash,
      incompleteContract: Boolean(pendingContract),
      businessType: instance.businessType,
      businessId: instance.businessId,
      title: facts?.title ?? (expenseClaim
        ? expenseClaim.claimType === "reimbursement"
          ? "费用报销单"
          : expenseClaim.generalProcurementId
            ? "综合采购付款申请单"
            : expenseClaim.claimType === "incidental_expense"
              ? "零星费用支付申请单"
              : "借款申请单"
        : instance.businessType === "payment_request" &&
          summary.some((item) => item.label === "付款执行方式" && item.value.includes("施工企业直接付款需求"))
          ? "施工企业付款需求审批单"
          : BUSINESS_TYPE_LABELS[instance.businessType] ?? "审批单"),
      companyName,
      businessCode,
      ...(instance.businessType === "contract_version" ? {
        contractName: frozenContract?.contractName || summary.find(item => item.label === "合同名称")?.value || businessCode
      } : {}),
      applicantName,
      summary,
      nodes,
      logs: renderedLogs,
      ...(resolvedExpenseClaim ? {
        expenseClaim: {
          ...resolvedExpenseClaim,
          approvals: expenseApprovalRows(nodes, renderedLogs, evidenceStatus === "approval_pending")
        }
      } : {}),
      ...(projectFundPlan ? { projectFundPlan } : {})
    };
  }

  private async loadExtraApprovalFacts(
    prisma: ApprovalFormClient,
    businessType: string,
    businessId: string
  ): Promise<ApprovalBusinessFacts | null> {
    if (!Object.hasOwn(EXTRA_APPROVAL_TITLES, businessType)) return null;
    const title = EXTRA_APPROVAL_TITLES[businessType];
    const money = (amount: bigint) => `${formatMoneyCentsAsYuan(amount)} 元`;
    const db = prisma as unknown as Record<
      string,
      { findUnique?: (args: Record<string, unknown>) => Promise<Record<string, unknown> | null> } | undefined
    >;
    if (businessType === "necessary_expense_reserve") {
      if (typeof db.projectNecessaryExpenseReserveEntry?.findUnique !== "function") return null;
      const entry = await db.projectNecessaryExpenseReserveEntry.findUnique({ where: { id: businessId } });
      if (!entry) throw new BadRequestException("必要费用准备记录不存在");
      const reserve = entry.reserveId && typeof db.projectNecessaryExpenseReserve?.findUnique === "function"
        ? await db.projectNecessaryExpenseReserve.findUnique({ where: { id: entry.reserveId } })
        : null;
      const projectId = typeof reserve?.projectId === "string" ? reserve.projectId : null;
      const project = projectId ? await prisma.project.findUnique({ where: { id: projectId }, select: { name: true } }) : null;
      const applicant = typeof (entry.submittedByUserId ?? entry.preparedByUserId) === "string"
        ? await prisma.user.findUnique({ where: { id: String(entry.submittedByUserId ?? entry.preparedByUserId) }, select: { name: true } })
        : null;
      const amountCents = typeof entry.amountCents === "bigint" ? entry.amountCents : BigInt(String(entry.amountCents ?? 0));
      return {
        title,
        code: String(reserve?.businessCode ?? businessId),
        projectId,
        companyName: String(reserve?.affiliateNameSnapshot ?? ""),
        applicantName: applicant?.name,
        summary: [
          ...(project?.name ? [{ label: "所属项目", value: project.name }] : []),
          ...(reserve?.title ? [{ label: "准备事项", value: String(reserve.title) }] : []),
          { label: "变动金额", value: money(amountCents) },
          { label: "原因说明", value: String(entry.reason ?? "—") },
          { label: "当前状态", value: String(entry.status ?? "—") }
        ]
      };
    }
    if (businessType === "project_fund_dispute") {
      if (typeof db.projectFundDisputeEntry?.findUnique !== "function") return null;
      const entry = await db.projectFundDisputeEntry.findUnique({ where: { id: businessId } });
      if (!entry) throw new BadRequestException("项目资金争议记录不存在");
      const dispute = entry.disputeId && typeof db.projectFundDispute?.findUnique === "function"
        ? await db.projectFundDispute.findUnique({ where: { id: entry.disputeId } })
        : null;
      const projectId = typeof dispute?.projectId === "string" ? dispute.projectId : null;
      const project = projectId ? await prisma.project.findUnique({ where: { id: projectId }, select: { name: true } }) : null;
      const applicant = typeof (entry.submittedByUserId ?? entry.preparedByUserId) === "string"
        ? await prisma.user.findUnique({ where: { id: String(entry.submittedByUserId ?? entry.preparedByUserId) }, select: { name: true } })
        : null;
      const amountCents = typeof entry.amountCents === "bigint" ? entry.amountCents : BigInt(String(entry.amountCents ?? 0));
      return {
        title,
        code: String(dispute?.businessCode ?? dispute?.referenceCode ?? businessId),
        projectId,
        companyName: String(dispute?.affiliateNameSnapshot ?? ""),
        applicantName: applicant?.name,
        summary: [
          ...(project?.name ? [{ label: "所属项目", value: project.name }] : []),
          ...(dispute?.counterpartyNameSnapshot ? [{ label: "对方单位", value: String(dispute.counterpartyNameSnapshot) }] : []),
          ...(dispute?.referenceCode ? [{ label: "参考编号", value: String(dispute.referenceCode) }] : []),
          { label: "争议金额", value: money(amountCents) },
          { label: "当前状态", value: String(entry.status ?? "—") }
        ]
      };
    }
    if (businessType === "fund_account_balance_registration") {
      if (typeof db.fundAccountBalanceRegistration?.findUnique !== "function") return null;
      const row = await db.fundAccountBalanceRegistration.findUnique({ where: { id: businessId } });
      if (!row) throw new BadRequestException("资金账户余额登记记录不存在");
      const applicant = typeof row.createdByUserId === "string"
        ? await prisma.user.findUnique({ where: { id: row.createdByUserId }, select: { name: true } })
        : null;
      return {
        title,
        code: String(row.evidenceReference ?? `BAL-V${row.version ?? 1}`),
        projectId: null,
        companyName: "资金账户余额复核",
        applicantName: applicant?.name,
        summary: [
          { label: "登记版本", value: `第 ${String(row.version ?? 1)} 版` },
          { label: "截止日期", value: String(row.asOfDate ?? "—") },
          { label: "登记余额", value: row.balanceYuan != null ? `${String(row.balanceYuan)} 元` : "—" },
          { label: "对账说明", value: String(row.reconciliationNote ?? "—") },
          { label: "更正原因", value: String(row.reason ?? "—") },
          { label: "当前状态", value: String(row.status ?? "—") }
        ]
      };
    }
    if (businessType === "registered_principal_return") {
      if (typeof db.registeredPrincipalReturnApplication?.findUnique !== "function") return null;
      const row = await db.registeredPrincipalReturnApplication.findUnique({ where: { id: businessId } });
      if (!row) throw new BadRequestException("垫资本金归还申请不存在");
      const projectId = typeof row.projectId === "string" ? row.projectId : null;
      const project = projectId ? await prisma.project.findUnique({ where: { id: projectId }, select: { name: true } }) : null;
      const applicant = typeof row.createdByUserId === "string"
        ? await prisma.user.findUnique({ where: { id: row.createdByUserId }, select: { name: true } })
        : null;
      return {
        title,
        code: `PR-${businessId.slice(0, 8)}`,
        projectId,
        companyName: String(row.contributorName ?? "垫资本金归还"),
        applicantName: applicant?.name,
        summary: [
          ...(project?.name ? [{ label: "所属项目", value: project.name }] : []),
          { label: "出资人/主体", value: String(row.contributorName ?? "—") },
          { label: "申请归还金额", value: row.requestedYuan != null ? `${String(row.requestedYuan)} 元` : "—" },
          { label: "批准金额", value: row.approvedYuan != null ? `${String(row.approvedYuan)} 元` : "待批准" },
          { label: "申请原因", value: String(row.reason ?? "—") },
          { label: "当前状态", value: String(row.status ?? "—") }
        ]
      };
    }
    if (businessType === "actual_purchase_batch_correction") {
      if (typeof db.actualPurchaseBatchCorrection?.findUnique !== "function") return null;
      const row = await db.actualPurchaseBatchCorrection.findUnique({ where: { id: businessId } });
      if (!row) throw new BadRequestException("实际采购批次更正记录不存在");
      const batch = row.batchId && typeof db.actualPurchaseBatch?.findUnique === "function"
        ? await db.actualPurchaseBatch.findUnique({ where: { id: row.batchId } })
        : null;
      const projectId = typeof batch?.projectId === "string" ? batch.projectId : null;
      const project = projectId ? await prisma.project.findUnique({ where: { id: projectId }, select: { name: true } }) : null;
      const applicant = typeof row.requestedByUserId === "string"
        ? await prisma.user.findUnique({ where: { id: row.requestedByUserId }, select: { name: true } })
        : null;
      const orig = typeof row.originalTotalAmountCents === "bigint" ? row.originalTotalAmountCents : BigInt(String(row.originalTotalAmountCents ?? 0));
      const corrected = typeof row.correctedTotalAmountCents === "bigint" ? row.correctedTotalAmountCents : BigInt(String(row.correctedTotalAmountCents ?? 0));
      return {
        title,
        code: `APBC-${businessId.slice(0, 8)}`,
        projectId,
        companyName: String(batch?.supplierName ?? "实际采购更正"),
        applicantName: applicant?.name,
        summary: [
          ...(project?.name ? [{ label: "所属项目", value: project.name }] : []),
          ...(batch?.supplierName ? [{ label: "供应商", value: String(batch.supplierName) }] : []),
          { label: "原批次总额", value: money(orig) },
          { label: "更正后总额", value: money(corrected) },
          { label: "更正差额", value: money(corrected - orig) },
          { label: "更正原因", value: String(row.reason ?? "—") },
          { label: "当前状态", value: String(row.status ?? "—") }
        ]
      };
    }
    if (businessType === "contract_work_completion") {
      if (typeof db.contractWorkCompletion?.findUnique !== "function") return null;
      const completion = await db.contractWorkCompletion.findUnique({ where: { id: businessId } });
      if (!completion) throw new BadRequestException("合同履约确认记录不存在");
      const version =
        typeof completion.contractVersionId === "string" &&
        typeof db.contractVersion?.findUnique === "function"
          ? await db.contractVersion.findUnique({ where: { id: completion.contractVersionId } })
          : null;
      const contract =
        typeof version?.contractId === "string" &&
        typeof db.contract?.findUnique === "function"
          ? await db.contract.findUnique({ where: { id: version.contractId } })
          : null;
      const projectId = typeof contract?.projectId === "string" ? contract.projectId : null;
      const project = projectId
        ? await prisma.project.findUnique({ where: { id: projectId }, select: { name: true } })
        : null;
      const applicantId =
        typeof completion.createdByUserId === "string"
          ? completion.createdByUserId
          : typeof contract?.ownerUserId === "string"
            ? contract.ownerUserId
            : null;
      const applicant = applicantId
        ? await prisma.user.findUnique({ where: { id: applicantId }, select: { name: true } })
        : null;
      const signingSubjectType = typeof version?.signingSubjectType === "string" ? version.signingSubjectType : "";
      const companyName =
        signingSubjectType === "affiliate" || signingSubjectType === "upward"
          ? String(version?.affiliateNameSnapshot ?? contract?.companyEntityName ?? version?.companyEntityNameSnapshot ?? "")
          : String(contract?.companyEntityName ?? version?.companyEntityNameSnapshot ?? "");
      const statusTextMap: Record<string, string> = {
        draft: "草稿",
        in_approval: "审批中",
        approved: "已通过",
        effective: "已生效",
        rejected: "已驳回",
        returned: "已退回",
        withdrawn: "已撤回"
      };
      const rawStatus = typeof completion.status === "string" ? completion.status : "";
      const amountValue = completion.amountYuan != null ? `${String(completion.amountYuan)} 元` : "—";
      const code =
        (typeof contract?.code === "string" && contract.code.trim()) ||
        (typeof contract?.temporaryCode === "string" && contract.temporaryCode.trim()) ||
        `CWC-${businessId.slice(0, 8)}`;
      return {
        title,
        code,
        projectId,
        companyName,
        applicantName: applicant?.name,
        summary: [
          ...(project?.name ? [{ label: "所属项目", value: project.name }] : []),
          ...(typeof contract?.name === "string" && contract.name.trim()
            ? [{ label: "合同名称", value: contract.name.trim() }]
            : []),
          ...(typeof contract?.counterparty === "string" && contract.counterparty.trim()
            ? [{ label: "对方单位", value: contract.counterparty.trim() }]
            : []),
          { label: "确认事由", value: String(completion.work ?? "—") },
          { label: "申请金额", value: amountValue },
          { label: "当前状态", value: statusTextMap[rawStatus] ?? (rawStatus || "—") }
        ]
      };
    }
    return null;
  }

  private async loadProjectFundPlanPdfData(
    prisma: ApprovalFormClient,
    businessType: string,
    businessId: string
  ): Promise<ProjectFundPlanPdfData | null> {
    if (businessType !== "project_fund_plan") return null;
    if (typeof (prisma as unknown as { paymentPlan?: { findUnique?: unknown } }).paymentPlan?.findUnique !== "function") {
      return null;
    }
    const plan = await prisma.paymentPlan.findUnique({
      where: { id: businessId },
      include: {
        project: { select: { name: true, contractingMode: true } },
        items: { orderBy: [{ lineNo: "asc" }] }
      }
    });
    if (!plan) return null;

    const hideAffiliateSection = plan.project.contractingMode === "self_operated";
    const accountMap = new Map<string, { accountName: string; itemCount: number; total: bigint }>();
    const ourCompanyItems: ProjectFundPlanPdfData["ourCompanyItems"] = [];
    const affiliateItems: ProjectFundPlanPdfData["affiliateItems"] = [];

    for (const item of plan.items) {
      const sourceLabel =
        PAYMENT_PLAN_SOURCE_TYPE_LABELS[item.sourceType as PaymentPlanSourceType] ?? "其他来源";
      const matterParts = [item.paymentMatter, item.remark]
        .map((s) => s?.trim())
        .filter((s): s is string => Boolean(s));
      const row = {
        lineNo: item.lineNo,
        contractName: item.contractNameSnapshot,
        payeeName: item.payeeNameSnapshot,
        sourceTypeLabel: sourceLabel,
        plannedPayerAccountName: item.plannedPayerAccountNameSnapshot,
        requestedAmountText: formatYuan(item.requestedAmountCents),
        paymentMatterOrRemark: matterParts.join("；")
      };
      if (item.paymentSubjectType === "our_company") {
        ourCompanyItems.push(row);
        const key = item.plannedPayerAccountScopeKey?.trim() || "unassigned_account";
        const name = item.plannedPayerAccountNameSnapshot?.trim() || "未指定账户";
        const entry = accountMap.get(key);
        if (entry) {
          entry.itemCount += 1;
          entry.total += item.requestedAmountCents;
        } else {
          accountMap.set(key, { accountName: name, itemCount: 1, total: item.requestedAmountCents });
        }
      } else if (!hideAffiliateSection) {
        affiliateItems.push(row);
      }
    }

    return {
      projectName: plan.project.name,
      planTitle: plan.title,
      periodLabel:
        PAYMENT_PLAN_PERIOD_TYPE_LABELS[plan.periodType as PaymentPlanPeriodType] ?? "其他周期",
      periodRange: `${plan.periodStartDate} ~ ${plan.periodEndDate}`,
      remark: plan.remark,
      hideAffiliateSection,
      accountSubtotals: [...accountMap.values()].map((entry) => ({
        accountName: entry.accountName,
        itemCount: entry.itemCount,
        plannedAmountText: formatYuan(entry.total)
      })),
      ourCompanyTotalText: formatYuan(plan.ourCompanyTotalCents),
      ourCompanyTotalCents: plan.ourCompanyTotalCents,
      ourCompanyItems,
      affiliateTotalText: formatYuan(plan.affiliateTotalCents),
      affiliateTotalCents: plan.affiliateTotalCents,
      affiliateItems
    };
  }

  private async buildSpotProcurementApprovalFormInput(
    instance: {
      id: string;
      status: string;
      businessType: string;
      businessId: string;
      applicantUserId: string;
      frozenNodes: unknown;
    },
    watermark?: string[]
  ): Promise<SpotProcurementApprovalFormInput> {
    if (!this.prisma) {
      throw new Error("审批单生成依赖未正确配置");
    }
    const prisma = this.prisma as ApprovalFormClient;
    const rendered = await this.buildRenderInput(instance, prisma);
    const signatureLogs = instance.businessType === "spot_procurement_payment"
      ? currentSpotPaymentApprovalRoundLogs(rendered.logs)
      : rendered.logs;
    const signatures = {
      materialDirector: approvalSignatureForRoles(signatureLogs, ["material_director"]),
      projectManager: approvalSignatureForRoles(signatureLogs, ["project_manager"]),
      comprehensiveDirector: approvalSignatureForRoles(signatureLogs, [
        "material_director",
        "comprehensive_director"
      ]),
      financeDirector: approvalSignatureForRoles(signatureLogs, ["finance_director"]),
      deputyGeneralManager: approvalSignatureForRoles(signatureLogs, ["deputy_general_manager"]),
      finalApprover: approvalSignatureForRoles(signatureLogs, [
        "chairman",
        "general_manager"
      ])
    };

    if (instance.businessType === "spot_procurement_version") {
      const version = await prisma.spotProcurementVersion.findUnique({
        where: { id: instance.businessId }
      });
      if (!version) {
        throw new Error("零星采购申请版本不存在");
      }
      const [procurement, lines] = await Promise.all([
        prisma.spotProcurement.findUnique({ where: { id: version.procurementId } }),
        prisma.spotProcurementLine.findMany({
          where: { versionId: version.id },
          orderBy: { sortOrder: "asc" }
        })
      ]);
      const project = procurement
        ? await prisma.project.findUnique({ where: { id: procurement.projectId } })
        : null;
      return {
        kind: "application",
        ...(isParallelApprovalRound(instance.frozenNodes) ? {
          approvalPending: instance.status === "approval_pending",
          frozenDutySlots: instance.frozenNodes.map(node => ({
            position: String(node.name ?? "审批职责"),
            approval: signatureLogs.find(log => (node.roleKeys as string[]).includes(log.approvedRoleKey ?? "")) ?? null
          }))
        } : {}),
        approvals: rendered.logs,
        projectName: project?.name ?? "项目名称未读取",
        procurementCode: procurement?.code ?? version.id,
        applicationDepartment: version.applicationDepartmentSnapshot,
        applicationName: version.applicationNameSnapshot,
        purchaserDepartment: version.purchaserDepartmentNameSnapshot,
        purchaserName: version.purchaserNameSnapshot,
        requestedArrivalAt: version.requestedArrivalAt,
        reason: version.reason,
        lines: lines.map((line) => ({
          materialName: line.materialName,
          specification: line.specification,
          unit: line.unit,
          quantity: line.quantity === null ? "待确定" : decimalText(line.quantity),
          note: line.note
        })),
        signatures: {
          materialDirector: signatures.materialDirector,
          projectManager: signatures.projectManager
        },
        watermark
      };
    }

    if (instance.businessType === "spot_procurement_payment") {
      const payment = await prisma.spotProcurementPayment.findUnique({
        where: { id: instance.businessId }
      });
      if (!payment) {
        throw new Error("零星采购付款申请不存在");
      }
      const [procurement, version, project, channels, methods] = await Promise.all([
        typeof prisma.spotProcurement?.findUnique === "function"
          ? prisma.spotProcurement.findUnique({ where: { id: payment.procurementId } })
          : Promise.resolve(null),
        prisma.spotProcurementVersion.findUnique({
          where: { id: payment.procurementVersionId }
        }),
        prisma.project.findUnique({ where: { id: payment.projectId } }),
        prisma.spotProcurementPaymentChannel.findMany({
          where: { paymentId: payment.id },
          orderBy: [{ sortOrder: "asc" }, { id: "asc" }]
        }),
        prisma.spotProcurementPaymentMethodOption.findMany({
          where: { paymentId: payment.id },
          orderBy: [{ sortOrder: "asc" }, { id: "asc" }]
        })
      ]);
      const primary =
        channels.find((channel) => channel.isPrimary) ?? channels[0] ?? null;
      const paymentMethodLabels = methods
        .map((method) => spotPaymentMethodLabel(method.paymentMethod))
        .join("、");
      return {
        kind: "payment",
        approvals: rendered.logs,
        businessDirectorLabel: signatureLogs.some((log) => log.approvedRoleKey === "material_director")
          ? "物资部主管" : "综合部主管",
        finalApproverLabel: signatureLogs.some((log) => log.approvedRoleKey === "general_manager")
          ? "总经理" : "董事长",
        projectName: project?.name ?? "项目名称未读取",
        procurementCode: procurement?.code ?? null,
        paymentCode: payment.code,
        submittedAt: payment.submittedAt ?? payment.createdAt,
        payerCompanyName:
          payment.payerCompanyNameSnapshot ??
          (payment.payerAccountKind === "public_cash"
            ? "公共现金"
            : payment.payerAccountKind === "pending"
              ? "待付款时确定"
              : "未确认"),
        payeeName: payment.payeeNameSnapshot || procurement?.supplierNameSnapshot || primary?.accountNameSnapshot || null,
        reason: payment.paymentNote ?? version?.reason ?? "零星材料采购付款",
        amountCents: dbMoneyToBigInt(payment.approvalAmountCents, "零星采购审批金额"),
        supplierBalanceAmountCents:
          payment.supplierBalanceAmountCents !== undefined && payment.supplierBalanceAmountCents !== null
            ? dbMoneyToBigInt(payment.supplierBalanceAmountCents, "零星采购余额抵扣金额")
            : null,
        companyPaymentAmountCents:
          payment.companyPaymentAmountCents !== undefined && payment.companyPaymentAmountCents !== null
            ? dbMoneyToBigInt(payment.companyPaymentAmountCents, "零星采购公司付款金额")
            : null,
        paymentTypeLabel: spotPaymentTypeLabel(payment.paymentType),
        paymentMethodLabel:
          paymentMethodLabels || spotPaymentMethodLabel(payment.paymentMethod),
        primaryPaymentChannel: primary
          ? spotPaymentChannelText(primary)
          : "未设置收款渠道",
        handlerName: rendered.applicantName,
        signatures: {
          comprehensiveDirector: signatures.comprehensiveDirector,
          projectManager: signatures.projectManager,
          financeDirector: signatures.financeDirector,
          deputyGeneralManager: signatures.deputyGeneralManager,
          finalApprover: signatures.finalApprover
        },
        watermark
      };
    }

    throw new Error("当前业务类型不支持零星采购原始审批单");
  }

  // 控制器惰性获取：若已通过的审批已有审批单则返回，否则补生成。
  async getOrCreateByBusiness(businessType: string, businessId: string, actorUserId: string) {
    if (!this.prisma) {
      throw new Error("Prisma service is required to load approval form");
    }
    const target = await this.resolveProxiedApprovalTarget(businessType, businessId);
    businessType = target.businessType;
    businessId = target.businessId;

    if (SPOT_PROCUREMENT_APPROVAL_TYPES.has(businessType)) {
      const latestInstance = await this.prisma.approvalInstance.findFirst({
        where: { businessType, businessId },
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }]
      });
      if (!latestInstance || latestInstance.status !== "approved") {
        throw new Error("当前业务尚未完成审批，暂不能生成审批单");
      }
      return this.refreshLatestForBusiness(
        businessType,
        businessId,
        actorUserId,
        "download.repair"
      );
    }
    if (businessType === "contract_version") {
      const [instance, version] = await Promise.all([
        this.prisma.approvalInstance.findFirst({
          where: { businessType, businessId },
          orderBy: [{ updatedAt: "desc" }, { id: "desc" }]
        }),
        this.prisma.contractVersion.findUnique({
          where: { id: businessId },
          select: { status: true }
        })
      ]);
      if (
        !instance ||
        instance.status !== "approved" ||
        !canUseCurrentContractApprovalForm(version?.status)
      ) {
        throw new Error("当前业务尚未完成审批，暂不能生成审批单");
      }

      const existing = await this.prisma.pdfDocument.findFirst({
        where: { approvalInstanceId: instance.id }
      });
      if (existing) return existing;

      return this.generateForInstance(instance.id, actorUserId);
    }
    const instance = await this.prisma.approvalInstance.findFirst({
      where: { businessType, businessId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }]
    });
    if (!instance || instance.status !== "approved") {
      throw new Error("当前业务尚未完成审批，暂不能生成审批单");
    }

    const existing = await this.prisma.pdfDocument.findFirst({
      where: { approvalInstanceId: instance.id }
    });
    if (existing) return existing;

    return this.generateForInstance(instance.id, actorUserId);
  }

  private async loadLatestApprovalInstance(
    client: ApprovalFormClient,
    businessType: string,
    businessId: string
  ) {
    const instance = await client.approvalInstance.findFirst({
      where: { businessType, businessId },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }]
    });
    if (!instance) {
      throw new Error("未找到对应审批实例，无法生成审批单");
    }
    return instance;
  }

  private async loadApprovalFormFreezeToken(
    client: ApprovalFormClient,
    instance: { id: string; updatedAt: Date; businessType?: string; businessId?: string }
  ): Promise<ApprovalFormFreezeToken> {
    const latestAction = await client.approvalActionLog.findFirst({
      where: { approvalInstanceId: instance.id },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true }
    });
    let businessStatus: string | null = null;
    let businessUpdatedAt: string | null = null;
    if (
      instance.businessType === "temporary_contract_advance" &&
      instance.businessId &&
      typeof client.temporaryContractAdvance?.findUnique === "function"
    ) {
      const advance = await client.temporaryContractAdvance.findUnique({
        where: { id: instance.businessId },
        select: { status: true, updatedAt: true }
      });
      businessStatus = advance?.status ?? null;
      businessUpdatedAt = advance?.updatedAt instanceof Date ? advance.updatedAt.toISOString() : null;
    }
    return {
      approvalInstanceId: instance.id,
      approvalInstanceUpdatedAt: instance.updatedAt.toISOString(),
      latestActionLogId: latestAction?.id ?? null,
      businessStatus,
      businessUpdatedAt
    };
  }

  private sameApprovalFormFreezeToken(
    left: ApprovalFormFreezeToken,
    right: ApprovalFormFreezeToken
  ): boolean {
    return (
      left.approvalInstanceId === right.approvalInstanceId &&
      left.approvalInstanceUpdatedAt === right.approvalInstanceUpdatedAt &&
      left.latestActionLogId === right.latestActionLogId &&
      (left.businessStatus ?? null) === (right.businessStatus ?? null) &&
      (left.businessUpdatedAt ?? null) === (right.businessUpdatedAt ?? null)
    );
  }

  private async lockSpotBusiness(
    client: ApprovalFormClient,
    businessType: string,
    businessId: string
  ): Promise<void> {
    const rows =
      businessType === "spot_procurement_version"
        ? await client.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT "id" FROM "SpotProcurementVersion"
            WHERE "id" = ${businessId}
            FOR UPDATE
          `)
        : await client.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT "id" FROM "SpotProcurementPayment"
            WHERE "id" = ${businessId}
            FOR UPDATE
          `);
    if (!rows[0]) {
      throw new Error("审批单对应业务不存在，无法关联最新 PDF");
    }
  }

  /**
   * 处置已上传但没有成为当前审批单的专用派生 PDF。
   * 先与当前指针关联共用业务行锁，再确认文件没有绑定任何 PdfDocument；
   * 提交结果不明且已绑定时只记录审计，绝不修改文件状态。
   */
  private async handleUnlinkedApprovalFormFile(input: {
    businessType: string;
    businessId: string;
    actorUserId: string;
    trigger: string;
    orphanFileId: string;
    reason: "stale_snapshot" | "already_current" | "association_failed";
  }): Promise<void> {
    if (!this.prisma) return;

    try {
      await this.prisma.$transaction(async (tx) => {
        await this.lockSpotBusiness(tx, input.businessType, input.businessId);
        const binding = await tx.pdfDocument.findFirst({
          where: { fileId: input.orphanFileId },
          select: { id: true, businessType: true, businessId: true }
        });
        if (binding) {
          await this.audit.record(tx, {
            actorUserId: input.actorUserId,
            action: "approval.form.orphan_file",
            businessType: input.businessType,
            businessId: input.businessId,
            metadata: {
              orphanFileId: input.orphanFileId,
              reason: input.reason,
              trigger: input.trigger,
              cleanupStatus: "bound_pdf_preserved",
              retryable: false,
              boundPdfDocumentId: binding.id,
              boundBusinessType: binding.businessType,
              boundBusinessId: binding.businessId
            }
          });
          return;
        }

        const successor = await tx.fileObject.findFirst({
          where: { supersedesFileObjectId: input.orphanFileId },
          select: { id: true }
        });
        if (successor) {
          await this.audit.record(tx, {
            actorUserId: input.actorUserId,
            action: "approval.form.orphan_file",
            businessType: input.businessType,
            businessId: input.businessId,
            metadata: {
              orphanFileId: input.orphanFileId,
              reason: input.reason,
              trigger: input.trigger,
              cleanupStatus: "bound_replacement_preserved",
              retryable: false,
              successorFileId: successor.id
            }
          });
          return;
        }

        const quarantined = await tx.fileObject.updateMany({
          where: {
            id: input.orphanFileId,
            uploadedByUserId: input.actorUserId,
            storageStatus: "active",
            supersedesFileObjectId: null
          },
          data: { storageStatus: "quarantined" }
        });
        await this.audit.record(tx, {
          actorUserId: input.actorUserId,
          action: "approval.form.orphan_file",
          businessType: input.businessType,
          businessId: input.businessId,
          metadata: {
            orphanFileId: input.orphanFileId,
            reason: input.reason,
            trigger: input.trigger,
            cleanupStatus: quarantined.count === 1 ? "quarantined" : "not_quarantined",
            retryable: quarantined.count !== 1
          }
        });
      });
    } catch (cleanupError) {
      // 补偿不得覆盖原业务/关联结果；回退为一条不含底层错误文本的可重试审计。
      await this.audit
        .record(this.prisma, {
          actorUserId: input.actorUserId,
          action: "approval.form.orphan_file",
          businessType: input.businessType,
          businessId: input.businessId,
          metadata: {
            orphanFileId: input.orphanFileId,
            reason: input.reason,
            trigger: input.trigger,
            cleanupStatus: "cleanup_failed",
            retryable: true,
            errorType: safeRefreshErrorType(cleanupError)
          }
        })
        .catch(() => undefined);
    }
  }

  private async recordRefreshFailure(
    businessType: string,
    businessId: string,
    actorUserId: string,
    trigger: string,
    error: unknown
  ): Promise<void> {
    if (!this.prisma) return;
    await this.prisma.$transaction((tx) =>
      this.audit.record(tx, {
        actorUserId,
        action: "approval.form.refresh_failed",
        businessType,
        businessId,
        metadata: {
          retryable: true,
          status: "retryable",
          trigger,
          templateKey: APPROVAL_FORM_TEMPLATE_KEY,
          errorType: safeRefreshErrorType(error),
          errorSummary: "审批单生成失败，可稍后重试"
        }
      })
    );
  }

  private async renderPdf(input: RenderInput, missingSignedSettlementMessage?: string): Promise<Buffer> {
    if (input.businessType === "settlement") {
      if (!input.businessId || !this.prisma || !this.files) throw new BadRequestException("结算单生成依赖不完整");
      const document = await this.prisma.settlementSignedDocument.findFirst({
        where: { settlementId: input.businessId, purpose: "final_internal_signed_copy", status: "active", generationStatus: "completed" },
        orderBy: { createdAt: "desc" }
      });
      if (!document) throw new BadRequestException(
        missingSignedSettlementMessage ?? "最终签章结算单尚未生成，请在结算工作台完成签章合成后下载"
      );
      if (!input.approvalActionSetHash || document.approvalActionSetHash !== input.approvalActionSetHash) {
        throw new BadRequestException("结算单与当前审批签名证据不一致，请重新核验签章合成件");
      }
      const original = await this.files.getFileBuffer(document.fileId);
      if (createHash("sha256").update(original.buffer).digest("hex") !== document.contentSha256) {
        throw new BadRequestException("最终签章结算单完整性校验失败");
      }
      return original.buffer;
    }

    if (input.expenseClaim) {
      return renderExpenseClaimApprovalForm({
        ...input.expenseClaim,
        code: input.businessCode,
        companyName: input.companyName,
        applicantName: input.applicantName,
        incomplete: input.incompleteRound,
        watermark: input.watermark
      });
    }

    return renderApprovalFormV3Pdf(buildV3DocumentFromRenderInput(input));
  }

  private async resolveBusinessCode(
    prisma: ApprovalFormClient,
    businessType: string,
    businessId: string
  ): Promise<string> {
    if (businessType === "expense_claim") {
      const claim = await prisma.expenseClaim.findUnique({
        where: { id: businessId },
        select: { code: true }
      });
      return claim?.code ?? businessId;
    }
    if (businessType === "spot_procurement_version") {
      const version = await prisma.spotProcurementVersion.findUnique({
        where: { id: businessId },
        select: { procurementId: true }
      });
      const procurement = version
        ? await prisma.spotProcurement.findUnique({
            where: { id: version.procurementId },
            select: { code: true }
          })
        : null;
      return procurement?.code ?? businessId;
    }
    if (businessType === "spot_procurement_payment") {
      const payment = await prisma.spotProcurementPayment.findUnique({
        where: { id: businessId },
        select: { code: true }
      });
      return payment?.code ?? businessId;
    }
    if (businessType === "settlement") {
      const settlement = await prisma.settlement.findUnique({ where: { id: businessId } });
      return settlement?.code ?? businessId;
    }
    if (businessType === "payment_request") {
      const payment = await prisma.paymentRequest.findUnique({ where: { id: businessId } });
      return payment?.code ?? businessId;
    }
    if (businessType === "project_fund_plan") {
      const plan = await prisma.paymentPlan.findUnique({
        where: { id: businessId },
        select: { code: true }
      });
      return plan?.code ?? businessId;
    }
    if (businessType === "contract_version") {
      const version = await prisma.contractVersion.findUnique({ where: { id: businessId } });
      const contract = version
        ? await prisma.contract.findUnique({ where: { id: version.contractId } })
        : null;
      return contract?.code ?? businessId;
    }
    return businessId;
  }

  // 我方公司主体名（审批单抬头）：三类业务均回溯到合同上的 companyEntityName 快照。
  private async resolveCompanyName(
    prisma: ApprovalFormClient,
    businessType: string,
    businessId: string
  ): Promise<string> {
    if (businessType === "expense_claim") {
      const claim = await prisma.expenseClaim.findUnique({
        where: { id: businessId },
        select: { paymentSubject: true, paymentSubjectNameSnapshot: true, companyEntityNameSnapshot: true }
      });
      return (
        claim?.paymentSubjectNameSnapshot ??
        (claim?.paymentSubject === "public_cash"
          ? "公共现金"
          : claim?.paymentSubject === "pending"
            ? "待付款时确定"
            : claim?.companyEntityNameSnapshot ?? "")
      );
    }
    let contractId: string | null = null;
    if (businessType === "settlement") {
      const settlement = await prisma.settlement.findUnique({ where: { id: businessId } });
      contractId = settlement?.contractId ?? null;
    } else if (businessType === "payment_request") {
      const payment = await prisma.paymentRequest.findUnique({ where: { id: businessId } });
      if (payment?.contractVersionId && typeof prisma.contractVersion?.findUnique === "function") {
        const version = await prisma.contractVersion.findUnique({ where: { id: payment.contractVersionId } });
        if (version?.signingSubjectType === "affiliate" && version.affiliateNameSnapshot?.trim()) {
          return version.affiliateNameSnapshot.trim();
        }
        if (version?.signingSubjectType !== "affiliate" && version?.companyEntityNameSnapshot?.trim()) {
          return version.companyEntityNameSnapshot.trim();
        }
      }
      if (
        payment?.affiliateContractFactId &&
        typeof (prisma as unknown as { projectAffiliateContractFact?: { findUnique?: unknown } }).projectAffiliateContractFact?.findUnique === "function"
      ) {
        const fact = await (prisma as unknown as {
          projectAffiliateContractFact: {
            findUnique: (args: { where: { id: string } }) => Promise<{ affiliateNameSnapshot: string } | null>;
          };
        }).projectAffiliateContractFact.findUnique({ where: { id: payment.affiliateContractFactId } });
        if (fact?.affiliateNameSnapshot?.trim()) {
          return fact.affiliateNameSnapshot.trim();
        }
      }
      contractId = payment?.contractId ?? null;
    } else if (businessType === "contract_version") {
      const version = await prisma.contractVersion.findUnique({ where: { id: businessId } });
      contractId = version?.contractId ?? null;
    }
    if (!contractId) {
      return "";
    }
    const contract = await prisma.contract.findUnique({ where: { id: contractId } });
    return contract?.companyEntityName ?? "";
  }

  private async loadExpenseClaimApprovalFacts(
    prisma: ApprovalFormClient,
    businessType: string,
    businessId: string
  ): Promise<
    (Omit<ExpenseClaimApprovalFormInput, "code" | "companyName" | "applicantName" | "approvals" | "watermark"> & {
      applicantName: string | null;
    }) | null
  > {
    if (businessType !== "expense_claim") return null;
    const claim = await prisma.expenseClaim.findUnique({
      where: { id: businessId },
      select: {
        claimType: true,
        generalProcurementId: true,
        linkedProcurementKind: true,
        incidentalExpenseCategory: true,
        projectId: true,
        applicantNameSnapshot: true,
        handledByNameSnapshot: true,
        submittedAt: true,
        reason: true,
        requestedAmountCents: true,
        requestedAmountYuan: true,
        loanOffsetAmountCents: true,
        companyPayableAmountCents: true,
        paymentMethod: true,
        payeeNameSnapshot: true,
        payeeAccountNameSnapshot: true,
        payeeBankNameSnapshot: true,
        payeeBankAccountSnapshot: true,
        loanFundingChannel: true,
        loanExpectedClearanceAt: true
      }
    });
    if (
      !claim ||
      (
        claim.claimType !== "reimbursement" &&
        claim.claimType !== "loan" &&
        claim.claimType !== "incidental_expense"
      )
    ) {
      return null;
    }
    const [project, generalProcurement, procurementLinks, lines] = await Promise.all([
      claim.projectId
        ? prisma.project.findUnique({ where: { id: claim.projectId }, select: { name: true } })
        : Promise.resolve(null),
      claim.generalProcurementId && typeof (prisma as { generalProcurement?: { findUnique?: unknown } }).generalProcurement?.findUnique === "function"
        ? prisma.generalProcurement.findUnique({ where: { id: claim.generalProcurementId }, select: { code: true } })
        : Promise.resolve(null),
      typeof (prisma as { expenseClaimProcurementLink?: { findMany?: unknown } }).expenseClaimProcurementLink?.findMany === "function"
        ? prisma.expenseClaimProcurementLink.findMany({
            where: { expenseClaimId: businessId, isActive: true },
            orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
            select: {
              procurementKind: true,
              generalProcurement: { select: { code: true } },
              spotProcurement: { select: { code: true } }
            }
          })
        : Promise.resolve([]),
      claim.claimType === "reimbursement"
        ? prisma.expenseClaimLine.findMany({
          where: { expenseClaimId: businessId },
          orderBy: { sortOrder: "asc" },
          select: {
            sortOrder: true,
            expenseCategory: true,
            occurredOn: true,
            purpose: true,
            quantity: true,
            receiptCount: true,
            amountCents: true,
            amountYuan: true
          }
        })
        : Promise.resolve([])
    ]);
    return {
      claimType: claim.claimType,
      incidentalExpenseCategory: claim.incidentalExpenseCategory,
      projectName: project?.name ?? "",
      applicantName: claim.applicantNameSnapshot?.trim() || null,
      handlerName: claim.handledByNameSnapshot?.trim() || "",
      generalProcurementId: claim.generalProcurementId,
      generalProcurementCode: generalProcurement?.code ?? null,
      linkedProcurementKind: claim.linkedProcurementKind ?? null,
      linkedProcurementCodes: procurementLinks
        .map((link) => link.generalProcurement?.code ?? link.spotProcurement?.code ?? null)
        .filter((value): value is string => Boolean(value)),
      submittedAt: claim.submittedAt,
      reason: claim.reason,
      requestedAmountCents: dbMoneyToBigInt(claim.requestedAmountCents, "费用申请金额"),
      requestedAmountYuan: claim.requestedAmountYuan?.toFixed(4) ?? null,
      loanOffsetAmountCents: dbMoneyToBigInt(claim.loanOffsetAmountCents, "费用借款冲销金额"),
      companyPayableAmountCents: dbMoneyToBigInt(claim.companyPayableAmountCents, "费用公司支付金额"),
      paymentMethod: claim.paymentMethod,
      payeeName: claim.payeeNameSnapshot ?? null,
      payeeAccountName: claim.payeeAccountNameSnapshot ?? null,
      payeeBankName: claim.payeeBankNameSnapshot ?? null,
      payeeBankAccount: claim.payeeBankAccountSnapshot ?? null,
      loanFundingChannel: claim.loanFundingChannel ?? null,
      loanExpectedClearanceAt: claim.loanExpectedClearanceAt,
      lines: lines.map((line) => ({
        ...line,
        quantity: line.quantity?.toFixed() ?? null,
        amountCents: dbMoneyToBigInt(line.amountCents, "费用明细金额"),
        amountYuan: line.amountYuan?.toFixed(4) ?? null
      }))
    };
  }

  // 业务信息栏：按业务类型取关键字段（金额/对方/事由等）。查不到的字段直接略过。
  private async loadSpotPaymentSettlementFacts(
    prisma: ApprovalFormClient,
    payment: {
      procurementId: string;
      procurementVersionId: string;
    }
  ): Promise<SpotPaymentSettlementFacts> {
    const discrepancy =
      await prisma.spotProcurementDiscrepancy.findFirst({
        where: {
          procurementId: payment.procurementId,
          procurementVersionId:
            payment.procurementVersionId,
          invalidatedAt: null
        },
        select: {
          id: true,
          procurementId: true,
          procurementVersionId: true,
          status: true,
          actualCostCentsSnapshot: true,
          shortageAmountCents: true,
          canceledUnexecutedAmountCents: true,
          overpaidAmountCents: true,
          resolutionType: true,
          supplierBalanceEntryId: true,
          updatedAt: true
        }
      });
    if (!discrepancy) {
      return {
        discrepancy: null,
        refund: null,
        supplierBalanceEntry: null
      };
    }
    const [refund, supplierBalanceEntry] =
      await Promise.all([
        prisma.spotProcurementRefund.findUnique({
          where: { discrepancyId: discrepancy.id },
          select: {
            id: true,
            discrepancyId: true,
            procurementId: true,
            amountCents: true,
            receivedAt: true,
            refundMethod: true,
            voucherFileId: true
          }
        }),
        discrepancy.supplierBalanceEntryId
          ? prisma.supplierBalanceEntry.findUnique({
              where: {
                id: discrepancy.supplierBalanceEntryId
              },
              select: {
                id: true,
                procurementId: true,
                entryType: true,
                availableDeltaCents: true,
                reservedDeltaCents: true
              }
            })
          : Promise.resolve(null)
      ]);
    if (
      refund &&
      (refund.discrepancyId !== discrepancy.id ||
        refund.procurementId !== payment.procurementId ||
        refund.amountCents !==
          discrepancy.overpaidAmountCents ||
        discrepancy.status !== "resolved" ||
        discrepancy.resolutionType !== "full_refund")
    ) {
      throw new Error(
        "零星采购退款与差异结算事实不一致"
      );
    }
    if (
      discrepancy.status === "resolved" &&
      discrepancy.resolutionType === "full_refund" &&
      !refund
    ) {
      throw new Error(
        "零星采购退款结算缺少到账事实"
      );
    }
    if (
      supplierBalanceEntry &&
      (supplierBalanceEntry.id !==
        discrepancy.supplierBalanceEntryId ||
        supplierBalanceEntry.procurementId !==
          payment.procurementId ||
        supplierBalanceEntry.entryType !==
          "credit_from_discrepancy" ||
        supplierBalanceEntry.availableDeltaCents !==
          discrepancy.overpaidAmountCents ||
        supplierBalanceEntry.reservedDeltaCents !== 0n ||
        discrepancy.status !== "resolved" ||
        discrepancy.resolutionType !==
          "full_supplier_balance")
    ) {
      throw new Error(
        "零星采购供应商余额转入分录与差异事实不一致"
      );
    }
    if (
      discrepancy.status === "resolved" &&
      discrepancy.resolutionType ===
        "full_supplier_balance" &&
      !supplierBalanceEntry
    ) {
      throw new Error(
        "零星采购差异结算缺少供应商余额转入分录"
      );
    }
    return {
      discrepancy,
      refund,
      supplierBalanceEntry
    };
  }

  private async resolveBusinessSummary(
    prisma: ApprovalFormClient,
    businessType: string,
    businessId: string,
    context: { applicantName: string; companyName: string }
  ): Promise<Array<{ label: string; value: string }>> {
    if (businessType === "spot_procurement_version") {
      const version = await prisma.spotProcurementVersion.findUnique({
        where: { id: businessId }
      });
      if (!version) return [];
      const [procurement, lines] = await Promise.all([
        prisma.spotProcurement.findUnique({ where: { id: version.procurementId } }),
        prisma.spotProcurementLine.findMany({
          where: { versionId: version.id },
          orderBy: { sortOrder: "asc" }
        })
      ]);
      const project = procurement
        ? await prisma.project.findUnique({ where: { id: procurement.projectId } })
        : null;
      const rows: ApprovalFormRow[] = [
        { label: "项目名称", value: project?.name ?? "—" },
        { label: "采购编号", value: procurement?.code ?? businessId },
        { label: "采购原因", value: version.reason || "—" },
        {
          label: "采购金额",
          value:
            version.totalAmountCents === null
              ? "付款申请确定"
              : formatYuan(version.totalAmountCents)
        },
        { label: "采购版本", value: `第 ${version.versionNo} 版` }
      ];
      for (const line of lines) {
        const quantity = `${decimalText(line.quantity)} ${line.unit}`;
        const detail = [
          line.materialName,
          line.specification ? `规格 ${line.specification}` : null,
          `数量 ${quantity}`,
          line.note ? `备注 ${line.note}` : null
        ]
          .filter(Boolean)
          .join("；");
        rows.push({ label: `材料明细 ${line.sortOrder}`, value: detail });
      }
      return rows;
    }

    if (businessType === "spot_procurement_payment") {
      const payment = await prisma.spotProcurementPayment.findUnique({
        where: { id: businessId }
      });
      if (!payment) return [];
      const [
        procurement,
        project,
        executions,
        settlementFacts
      ] = await Promise.all([
        prisma.spotProcurement.findUnique({ where: { id: payment.procurementId } }),
        prisma.project.findUnique({ where: { id: payment.projectId } }),
        prisma.spotProcurementPaymentExecution.findMany({
          where: { paymentId: payment.id, voidedAt: null },
          orderBy: [{ paidAt: "asc" }, { id: "asc" }]
        }),
        this.loadSpotPaymentSettlementFacts(prisma, payment)
      ]);
      const actualPaidCents = executions.reduce(
        (total, execution) => total + dbMoneyToBigInt(execution.amountCents, "零星采购实际付款"),
        0n
      );
      const companyPayableCents =
        dbMoneyToBigInt(payment.companyPaymentAmountCents, "零星采购公司付款金额") -
        dbMoneyToBigInt(payment.canceledCompanyPaymentAmountCents ?? 0n, "零星采购取消付款金额");
      const rows: ApprovalFormRow[] = [
        { label: "项目名称", value: project?.name ?? "—" },
        { label: "采购编号", value: procurement?.code ?? payment.procurementId },
        { label: "付款申请编号", value: payment.code },
        { label: "收款方", value: payment.payeeNameSnapshot || procurement?.supplierNameSnapshot || "—" },
        { label: "结算申请金额", value: formatYuan(payment.settlementAmountCents) },
        { label: "供应商余额抵扣", value: formatYuan(payment.supplierBalanceAmountCents) },
        {
          label: "已执行供应商余额抵扣",
          value: formatYuan(payment.executedSupplierBalanceAmountCents ?? 0n)
        },
        { label: "公司付款申请", value: formatYuan(payment.companyPaymentAmountCents) },
        { label: "未执行取消额度", value: formatYuan(payment.canceledAmountCents ?? 0n) },
        {
          label: "取消公司付款额度",
          value: formatYuan(
            payment.canceledCompanyPaymentAmountCents ?? 0n
          )
        },
        {
          label: "取消余额抵扣额度",
          value: formatYuan(
            payment.canceledSupplierBalanceAmountCents ?? 0n
          )
        },
        { label: "累计实际付款", value: formatYuan(actualPaidCents) },
        {
          label: "付款申请状态",
          value: spotPaymentBusinessStatusLabel(payment.status)
        },
        {
          label: "公司实际付款事实",
          value: spotPaymentExecutionFactLabel(actualPaidCents, companyPayableCents)
        }
      ];
      const discrepancy = settlementFacts.discrepancy;
      rows.push(
        {
          label: "本次采购实际成本",
          value: discrepancy
            ? formatYuan(
                discrepancy.actualCostCentsSnapshot
              )
            : "尚未形成收货差异结算"
        },
        {
          label: "少货差额",
          value: discrepancy
            ? formatYuan(discrepancy.shortageAmountCents)
            : "0.00 元"
        },
        {
          label: "差异处置",
          value: discrepancy
            ? `${spotDiscrepancyStatusLabel(
                discrepancy.status
              )}；${spotDiscrepancyResolutionLabel(
                discrepancy.resolutionType
              )}`
            : "未形成差异"
        },
        {
          label: "已确认到账退款",
          value: settlementFacts.refund
            ? `${formatYuan(
                settlementFacts.refund.amountCents
              )}；${formatDate(
                settlementFacts.refund.receivedAt
              )}；${paymentMethodLabel(
                settlementFacts.refund.refundMethod
              )}${settlementFacts.refund.voucherFileId ? "；已上传退款凭证" : ""}`
            : "0.00 元"
        },
        {
          label: "已转入供应商余额",
          value: settlementFacts.supplierBalanceEntry
            ? formatYuan(
                settlementFacts.supplierBalanceEntry
                  .availableDeltaCents
              )
            : "0.00 元"
        }
      );
      executions.forEach((execution, index) => {
        rows.push({
          label: `实际付款明细 ${index + 1}`,
          value: `${formatYuan(execution.amountCents)}；${formatDate(execution.paidAt)}；${paymentMethodLabel(execution.paymentMethod)}${execution.voucherFileId ? "；已上传付款凭证" : ""}`
        });
      });
      return rows;
    }

    if (businessType === "project_fund_plan") {
      const plan = await prisma.paymentPlan.findUnique({
        where: { id: businessId },
        include: { project: { select: { name: true } } }
      });
      if (!plan) return [];
      return [
        { label: "项目名称", value: plan.project.name },
        { label: "计划标题", value: plan.title },
        { label: "计划周期", value: `${plan.periodStartDate} ~ ${plan.periodEndDate}` },
        { label: "我方公司付款小计", value: formatYuan(plan.ourCompanyTotalCents) },
        ...(plan.affiliateTotalCents > 0n
          ? [{ label: "施工企业付款小计", value: formatYuan(plan.affiliateTotalCents) }]
          : [])
      ];
    }

    if (businessType === "payment_request") {
      const payment = await prisma.paymentRequest.findUnique({ where: { id: businessId } });
      if (!payment) return [];
      const [
        project,
        settlement,
        contract,
        contractVersion,
        paymentTermsStage,
        effectiveSettlements,
        paidPayments,
        affiliateContractFact,
        affiliateSettlementFact
      ] =
        await Promise.all([
          prisma.project.findUnique({ where: { id: payment.projectId } }),
          payment.settlementId
            ? prisma.settlement.findUnique({ where: { id: payment.settlementId } })
            : Promise.resolve(null),
          payment.contractId
            ? prisma.contract.findUnique({ where: { id: payment.contractId } })
            : Promise.resolve(null),
          payment.contractVersionId
            ? prisma.contractVersion.findUnique({ where: { id: payment.contractVersionId } })
            : Promise.resolve(null),
          payment.paymentTermsStageId
            ? prisma.paymentTermsStage.findUnique({ where: { id: payment.paymentTermsStageId } })
            : Promise.resolve(null),
          payment.contractId
            ? prisma.settlement.findMany({
                where: { contractId: payment.contractId, status: { in: ["effective", "partially_paid", "paid"] } },
                select: { amountCents: true }
              })
            : Promise.resolve([]),
          payment.contractId
            ? prisma.paymentRequest.findMany({
                where: { contractId: payment.contractId, status: { in: ["partially_paid", "paid"] } },
                select: { paidAmountCents: true }
              })
            : Promise.resolve([]),
          payment.affiliateContractFactId &&
          typeof (prisma as unknown as { projectAffiliateContractFact?: { findUnique?: unknown } }).projectAffiliateContractFact?.findUnique === "function"
            ? (prisma as unknown as {
                projectAffiliateContractFact: {
                  findUnique: (args: { where: { id: string } }) => Promise<{
                    externalContractReference: string;
                    counterpartyName: string;
                    counterpartyVersionId?: string | null;
                    affiliateNameSnapshot: string;
                    amountCents: bigint | null;
                  } | null>;
                };
              }).projectAffiliateContractFact.findUnique({ where: { id: payment.affiliateContractFactId } })
            : Promise.resolve(null),
          payment.affiliateSettlementFactId &&
          typeof (prisma as unknown as { projectAffiliateSettlementFact?: { findUnique?: unknown } }).projectAffiliateSettlementFact?.findUnique === "function"
            ? (prisma as unknown as {
                projectAffiliateSettlementFact: {
                  findUnique: (args: { where: { id: string } }) => Promise<{
                    periodLabel: string;
                  } | null>;
                };
              }).projectAffiliateSettlementFact.findUnique({ where: { id: payment.affiliateSettlementFactId } })
            : Promise.resolve(null)
        ]);

      const contractPartyClient = (prisma as unknown as {
        contractPartySnapshot?: {
          findFirst?: (args: {
            where: { contractVersionId: string; roleKey: string };
            orderBy: { displayOrder: "asc" };
          }) => Promise<{ snapshot: unknown; businessPartyVersionId?: string | null } | null>;
          findMany?: (args: {
            where: { contractVersionId: string; roleKey: string };
            orderBy: { displayOrder: "asc" };
          }) => Promise<Array<{ snapshot: unknown; businessPartyVersionId?: string | null }>>;
        };
        businessPartyVersion?: {
          findUnique?: (args: {
            where: { id: string };
            select: { snapshot: true };
          }) => Promise<{ snapshot: unknown } | null>;
        };
      });
      const partyBSnapshotRow =
        payment.contractVersionId && typeof contractPartyClient.contractPartySnapshot?.findFirst === "function"
          ? await contractPartyClient.contractPartySnapshot.findFirst({
              where: { contractVersionId: payment.contractVersionId, roleKey: "party_b" },
              orderBy: { displayOrder: "asc" }
            })
          : payment.contractVersionId && typeof contractPartyClient.contractPartySnapshot?.findMany === "function"
            ? (
                await contractPartyClient.contractPartySnapshot.findMany({
                  where: { contractVersionId: payment.contractVersionId, roleKey: "party_b" },
                  orderBy: { displayOrder: "asc" }
                })
              )[0] ?? null
            : null;
      const partyBank = extractPayeeBankInfo(partyBSnapshotRow?.snapshot);
      const draftData = approvalEvidenceMetadata(contractVersion?.draftData);
      const simpleDraft = approvalEvidenceMetadata(draftData[SIMPLE_FORM_KEY]);
      const draftPartyBBank = extractPayeeBankInfo(simpleDraft.partyB);
      let payeeBankName = partyBank.bankName ?? draftPartyBBank.bankName;
      let payeeBankAccount = partyBank.bankAccount ?? draftPartyBBank.bankAccount;
      const fallbackPartyVersionId =
        partyBSnapshotRow?.businessPartyVersionId ?? affiliateContractFact?.counterpartyVersionId ?? null;
      if (
        (!payeeBankName || !payeeBankAccount) &&
        fallbackPartyVersionId &&
        typeof contractPartyClient.businessPartyVersion?.findUnique === "function"
      ) {
        const bpv = await contractPartyClient.businessPartyVersion.findUnique({
          where: { id: fallbackPartyVersionId },
          select: { snapshot: true }
        });
        const bpvBank = extractPayeeBankInfo(bpv?.snapshot);
        payeeBankName = payeeBankName ?? bpvBank.bankName;
        payeeBankAccount = payeeBankAccount ?? bpvBank.bankAccount;
      }
      const resolvedPaymentMethod =
        simpleText((payment as unknown as { paymentMethod?: unknown }).paymentMethod) ||
        simpleText(simpleDraft.paymentMethod) ||
        simpleText(draftData.paymentMethod) ||
        null;

      const textAgreement = payment.contractDueBasis === PAYMENT_TEXT_AGREEMENT_BASIS;
      const contractAdvance = payment.sourceType === "contract_advance";
      let submittedAgreement: { submittedText: string | null; currentText?: string | null } | undefined;
      if (textAgreement && payment.contractId && typeof prisma.$queryRaw === "function") {
        [submittedAgreement] = await prisma.$queryRaw<Array<{ submittedText: string | null; currentText?: string | null }>>`
          SELECT "submittedText", "currentText" FROM public.jg_read_payment_contract_agreement_detail_v1(
            ${payment.id}::text, ${payment.projectId}::text, ${payment.contractId}::text)
        `;
      } else if (contractAdvance && payment.contractId && typeof prisma.$queryRaw === "function") {
        const [routine] = await prisma.$queryRaw<Array<{ installed: boolean }>>`
          SELECT pg_catalog.to_regprocedure('public.jg_read_payment_contract_agreement_detail_v1(text,text,text)') IS NOT NULL AS installed
        `;
        if (routine?.installed) {
          [submittedAgreement] = await prisma.$queryRaw<Array<{ submittedText: string | null; currentText?: string | null }>>`
            SELECT "submittedText", "currentText" FROM public.jg_read_payment_contract_agreement_detail_v1(
              ${payment.id}::text, ${payment.projectId}::text, ${payment.contractId}::text)
          `;
        }
      }
      if (textAgreement && !submittedAgreement?.submittedText) {
        throw new BadRequestException("付款申请缺少提交时的合同付款约定，暂不能下载审批单");
      }
      const textAgreementLimit = textAgreement && contractVersion
        ? await readTextAgreementContractLimit(prisma, contractVersion, payment.projectId) : null;
      let advanceContractLimit: bigint | null = null;
      let advanceWarning: ContractAdvanceWarning | null = null;
      let advanceAgreementText: string | null = submittedAgreement?.submittedText ?? submittedAgreement?.currentText ?? null;
      if (contractAdvance && contractVersion && payment.contractId) {
        if (!advanceAgreementText) {
          const terms = payment.paymentTermsVersionId && typeof prisma.paymentTermsVersion?.findUnique === "function"
            ? await prisma.paymentTermsVersion.findUnique({
                where: { id: payment.paymentTermsVersionId },
                select: { originalText: true }
              })
            : null;
          advanceAgreementText = resolveContractPaymentAgreementText(contractVersion, terms);
        }
        advanceContractLimit = await resolveContractAdvanceLimitCents(
          prisma,
          contractVersion,
          payment.projectId
        );
        if (typeof prisma.paymentRequest?.findMany === "function") {
          const advanceSnapshot = await loadContractAdvanceCapacitySnapshot(
            prisma as unknown as Prisma.TransactionClient,
            {
              contractId: payment.contractId,
              projectId: payment.projectId,
              contractVersion,
              excludePaymentRequestId: payment.id
            }
          );
          advanceWarning = evaluateContractAdvanceWarning({
            contractAmountCents: advanceSnapshot.contractAmountCents,
            existingAdvanceOccupiedCents: advanceSnapshot.existingAdvanceOccupiedCents,
            currentRequestAmountCents: payment.approvedAmountCents ?? payment.requestedAmountCents
          });
        }
      }
      const resolvedContract = contract ?? (affiliateContractFact
        ? {
            code: affiliateContractFact.externalContractReference,
            name: affiliateContractFact.externalContractReference,
            counterparty: affiliateContractFact.counterpartyName,
            companyEntityName: affiliateContractFact.affiliateNameSnapshot
          }
        : null);
      const resolvedSettlement = settlement ?? (affiliateSettlementFact
        ? { code: null, periodLabel: affiliateSettlementFact.periodLabel }
        : null);
      const affiliateHeaderRows =
        payment.paymentSubjectType === "affiliate"
          ? [
              {
                label: "付款执行方式",
                value: "施工企业直接付款需求（由施工企业对外支付，非我方出纳出款）"
              }
            ]
          : [];
      return [
        ...affiliateHeaderRows,
        {
          label: "合同分类",
          value: contractVersion
            ? CONTRACT_RELATIONSHIP_LABELS[downstreamContractRelationship(contractVersion)]
            : "表外（施工企业签约）"
        },
        {
          label: "原签约主体",
          value: affiliateContractFact
            ? affiliateContractFact.affiliateNameSnapshot
            : contractVersion?.signingSubjectType === "affiliate"
              ? contractVersion.affiliateNameSnapshot ?? "待核对"
              : contractVersion?.companyEntityNameSnapshot ?? "待核对"
        },
        ...buildProjectPaymentApprovalRows({
          payment,
          applicantName: context.applicantName,
          companyName:
            context.companyName ||
            (contractVersion?.signingSubjectType === "affiliate"
              ? contractVersion.affiliateNameSnapshot?.trim()
              : contractVersion?.companyEntityNameSnapshot?.trim()) ||
            affiliateContractFact?.affiliateNameSnapshot?.trim() ||
            contract?.companyEntityName?.trim() ||
            "",
          projectName: project?.name,
          contract: resolvedContract,
          settlement: resolvedSettlement,
          paymentMethod: resolvedPaymentMethod,
          payeeBankName,
          payeeBankAccount,
          contractAmountCents: textAgreement
            ? textAgreementLimit
            : contractAdvance
              ? advanceContractLimit
              : contractVersion?.amountCents ?? affiliateContractFact?.amountCents ?? null,
          submittedTextAgreement: textAgreement
            ? submittedAgreement?.submittedText
            : advanceAgreementText,
          advanceWarning,
          cumulativeSettledCents: sumCents(effectiveSettlements),
          cumulativePaidCents: sumCents(paidPayments),
          paymentTermsStageName:
            paymentTermsStage &&
            paymentTermsStage.paymentTermsVersionId === payment.paymentTermsVersionId
              ? paymentTermsStage.name
              : null
        })
      ];
    }

    if (businessType === "settlement") {
      const settlement = await prisma.settlement.findUnique({ where: { id: businessId } });
      if (!settlement) return [];
      const contract = await prisma.contract.findUnique({
        where: { id: settlement.contractId }
      });
      const version=await prisma.contractVersion.findUnique({where:{id:settlement.contractVersionId}});
      const rows: Array<{ label: string; value: string }> = [
        { label:"合同分类",value:CONTRACT_RELATIONSHIP_LABELS[downstreamContractRelationship(version??{})] },
        { label: "结算期次", value: settlement.periodLabel },
        { label: "结算金额", value: formatYuan(settlement.amountCents) },
        { label: "应付金额", value: formatYuan(settlement.payableAmountCents) }
      ];
      if (contract) {
        rows.push({ label: "对应合同", value: `${contract.name}（${contract.code}）` });
        rows.push({ label: "对方单位", value: contract.counterparty });
      }
      return rows;
    }

    if (businessType === "contract_version") {
      const version = await prisma.contractVersion.findUnique({ where: { id: businessId } });
      if (!version) return [];
      const contract = await prisma.contract.findUnique({ where: { id: version.contractId } });
      const project =
        contract?.projectId && typeof prisma.project?.findUnique === "function"
          ? await prisma.project.findUnique({ where: { id: contract.projectId }, select: { name: true } })
          : null;
      const signingParty =
        version.signingSubjectType === "affiliate"
          ? version.affiliateNameSnapshot ?? "待核对"
          : version.companyEntityNameSnapshot ?? contract?.companyEntityName ?? "待核对";
      const draft = approvalEvidenceMetadata(version.draftData);
      const partyValues = approvalEvidenceMetadata(draft.partyValues);
      const partyA =
        typeof partyValues.party_a === "string" && partyValues.party_a.trim()
          ? partyValues.party_a.trim()
          : signingParty;
      const partyB =
        typeof partyValues.party_b === "string" && partyValues.party_b.trim()
          ? partyValues.party_b.trim()
          : contract?.counterparty ?? "待核对";
      const rows: Array<{ label: string; value: string }> = [];
      if (contract) {
        rows.push({ label: "合同名称", value: contract.name });
      }
      rows.push({ label: "甲方", value: partyA });
      rows.push({ label: "乙方", value: partyB });
      if (project?.name) {
        rows.push({ label: "所属项目", value: project.name });
      }
      if (contract?.contractTypeKey) {
        rows.push({ label: "合同类型", value: approvalPdfContractTypeLabel(contract.contractTypeKey) });
      }
      if (contract) {
        rows.push({ label: "对方单位", value: contract.counterparty });
      }
      rows.push({ label: "合同分类", value: CONTRACT_RELATIONSHIP_LABELS[downstreamContractRelationship(version)] });
      rows.push({ label: "签约主体", value: signingParty });
      rows.push({ label: "合同金额", value: version.amountLimitType === "uncapped" || version.amountLimitType === "unlimited" ? "无固定总价" : formatYuan(version.amountCents) });
      rows.push({ label: "版本号", value: `第 ${version.versionNo} 版` });
      return rows;
    }

    return [];
  }

}

export { APPROVAL_FORM_TEMPLATE_KEY };
