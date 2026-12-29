import type { ContractAdvanceWarningReadModel } from "./core-flow-read-model";

export const TEMPORARY_CONTRACT_ADVANCE_STATUSES = [
  "draft",
  "approval_pending",
  "returned_for_revision",
  "abandoned",
  "rejected",
  "approved_pending_payment",
  "partially_paid",
  "paid_open",
  "closed"
] as const;

export type TemporaryContractAdvanceStatus =
  (typeof TEMPORARY_CONTRACT_ADVANCE_STATUSES)[number];

export const TEMPORARY_CONTRACT_ADVANCE_STATUS_LABELS: Readonly<
  Record<TemporaryContractAdvanceStatus, string>
> = Object.freeze({
  draft: "草稿",
  approval_pending: "特批审批中",
  returned_for_revision: "退回待修订",
  abandoned: "已放弃",
  rejected: "已驳回",
  approved_pending_payment: "已批准待实付",
  partially_paid: "部分实付（待补合同）",
  paid_open: "已实付待补合同",
  closed: "已核销完成"
});

export const TEMPORARY_ADVANCE_EXPENSE_CATEGORY_OPTIONS = [
  { value: "temporary_service", label: "临时劳务/零星服务" },
  { value: "temporary_machinery_shift", label: "临时机械台班/租赁" },
  { value: "sporadic_labor", label: "零星用工/点工" },
  { value: "other_incidental", label: "其他无合同项目费用" }
] as const;

export type TemporaryAdvanceExpenseCategoryCode =
  (typeof TEMPORARY_ADVANCE_EXPENSE_CATEGORY_OPTIONS)[number]["value"];

export const TEMPORARY_ADVANCE_EXPENSE_CONVERSION_STATUS_LABELS = Object.freeze({
  approval_pending: "待财务主管与董事长/总经理审批",
  approved: "已批准转费用",
  rejected: "已驳回",
  withdrawn: "已撤回"
});

export function normalizeTemporaryAdvanceCounterpartyName(raw: string): string {
  return raw.normalize("NFKC").trim().replace(/\s+/gu, "").toUpperCase();
}

export interface TemporaryContractAdvanceListItemReadModel {
  id: string;
  code: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  status: TemporaryContractAdvanceStatus;
  statusLabel: string;
  payerCompanyEntityId: string;
  payerCompanyNameSnapshot: string;
  payeeBusinessPartyId: string | null;
  payeeNameSnapshot: string;
  payeeCreditCodeSnapshot: string | null;
  expectedContractSummary: string;
  urgencyReason: string;
  expectedSignDate: string;
  requestedAmountCents: string;
  approvedAmountCents: string | null;
  paidAmountCents: string;
  voidedRemainingAmountCents?: string;
  closedShortAt?: string | null;
  closedShortReason?: string | null;
  convertedAmountCents: string;
  refundedAmountCents: string;
  expenseConvertedAmountCents: string;
  pendingExpenseConversionAmountCents: string;
  openBalanceCents: string;
  availableForClosureCents: string;
  isOverdue: boolean;
  overdueDays: number;
  applicantUserId: string;
  applicantName: string;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
}

export interface TemporaryContractAdvanceListResponseReadModel {
  summary: {
    totalCount: number;
    pendingApprovalCount: number;
    pendingPaymentCount: number;
    openUnsettledCount: number;
    overdueCount: number;
    closedCount: number;
    openBalanceTotalCents: string;
    overdueBalanceTotalCents: string;
  };
  items: TemporaryContractAdvanceListItemReadModel[];
}

export interface TemporaryContractAdvanceCreateOptionsReadModel {
  projects: Array<{
    id: string;
    code: string;
    name: string;
    canCreate: boolean;
    participatingCompanies: Array<{
      companyEntityId: string;
      companyEntityVersionId: string;
      name: string;
      creditCode: string;
    }>;
  }>;
}

export interface TemporaryContractAdvanceBindableContractOptionReadModel {
  contractId: string;
  contractVersionId: string;
  code: string;
  name: string;
  counterparty: string;
  contractTypeKey: string;
  settlementMode: string;
  companyEntityId: string;
  companyEntityName: string;
  unlimitedTotal: boolean;
  contractAmountCents: string | null;
  contractOccupiedCents: string;
  contractRemainingCents: string | null;
  existingAdvanceOccupiedCents: string;
  warningThresholdAmountCents: string | null;
}

export interface TemporaryContractAdvancePendingDutyReadModel {
  nodeIndex: number;
  name: string;
  roleKeys: string[];
  canAdjustApprovedAmount?: boolean;
  requiresSelfReviewConfirmation: boolean;
}

export interface TemporaryContractAdvanceDetailReadModel {
  item: TemporaryContractAdvanceListItemReadModel;
  payeeBankName: string | null;
  payeeBankAccount: string | null;
  attachments: Array<{
    id: string;
    fileId: string;
    originalName: string;
    sizeBytes: number;
    mimeType: string;
    uploadedByUserId: string;
    uploadedByName: string;
    createdAt: string;
  }>;
  executions: Array<{
    id: string;
    amountCents: string;
    refundedAmountCents: string;
    refundableAmountCents: string;
    paidAt: string;
    voucherFileId: string;
    voucherFileName: string;
    executedByUserId: string;
    executedByName: string;
    companyEntityNameSnapshot: string;
    note: string | null;
    createdAt: string;
  }>;
  contractConversions: Array<{
    id: string;
    contractId: string;
    contractCode: string;
    contractName: string;
    contractVersionId: string;
    amountCents: string;
    note: string;
    advanceWarningExceeded: boolean;
    advanceCumulativeRatioBps: number | null;
    convertedByUserId: string;
    convertedByName: string;
    convertedAt: string;
  }>;
  refunds: Array<{
    id: string;
    executionId: string;
    amountCents: string;
    receivedAt: string;
    voucherFileId: string;
    voucherFileName: string;
    reason: string;
    recordedByUserId: string;
    recordedByName: string;
    createdAt: string;
  }>;
  expenseConversions: Array<{
    id: string;
    code: string;
    amountCents: string;
    costCategoryCode: string;
    costCategoryLabel: string;
    reason: string;
    status: string;
    statusLabel: string;
    requestedByUserId: string;
    requestedByName: string;
    approvedAt: string | null;
    createdAt: string;
    updatedAt: string;
    approval?: {
      instanceId: string;
      status: string;
      isParallel?: boolean;
      currentNodeIndex: number;
      currentNodeName: string | null;
      updatedAt: string;
      canApprove: boolean;
      canReject: boolean;
      requiresSelfReviewConfirmation: boolean;
      pendingDuties?: TemporaryContractAdvancePendingDutyReadModel[];
      nodes: Array<{
        index: number;
        name: string;
        status: "pending" | "current" | "approved" | "rejected";
        roleKeys: string[];
      }>;
      logs: Array<{
        id: string;
        action: string;
        actorName: string;
        roleKey: string;
        comment: string | null;
        createdAt: string;
      }>;
    };
  }>;
  approval: {
    instanceId: string;
    status: string;
    isParallel?: boolean;
    currentNodeIndex: number;
    currentNodeName: string | null;
    updatedAt: string;
    canApprove: boolean;
    canReturn: boolean;
    canReject: boolean;
    canWithdraw: boolean;
    requiresSelfReviewConfirmation: boolean;
    pendingDuties?: TemporaryContractAdvancePendingDutyReadModel[];
    nodes: Array<{
      index: number;
      name: string;
      status: "pending" | "current" | "approved" | "rejected";
      roleKeys: string[];
    }>;
    logs: Array<{
      id: string;
      action: string;
      actorName: string;
      roleKey: string;
      comment: string | null;
      createdAt: string;
    }>;
  } | null;
  capabilities: {
    canRevise: boolean;
    canAbandon: boolean;
    canVoidApproved?: boolean;
    canVoidRemaining?: boolean;
    canExecute: boolean;
    executionMode?: "cashier" | "director_proxy" | null;
    requiresDirectorProxyReason?: boolean;
    canBindContract: boolean;
    canRefund: boolean;
    canRequestExpenseConversion: boolean;
  };
  bindableContracts: TemporaryContractAdvanceBindableContractOptionReadModel[];
  sameProjectOverdueWarning?: {
    hasOverdue: boolean;
    message: string;
    items: Array<{
      id: string;
      code: string;
      expectedSignDate: string;
      overdueDays: number;
      openBalanceCents: string;
    }>;
  };
  lastBindingWarning?: ContractAdvanceWarningReadModel;
}
