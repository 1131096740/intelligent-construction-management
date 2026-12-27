import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { effectScope, nextTick, ref, type ComputedRef, type Ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  OutboundLoanFundingChannel,
  OutboundLoanRollingLedger,
  RoleKey
} from "@jiangkong/shared-domain";
import type {
  LoanBilateralOffsetDetail,
  LoanBilateralOffsetOptionsResponse,
  OutboundLoanAddOpeningTreatment,
  OutboundLoanBorrowerPreviewResponse,
  OutboundLoanRepaymentAccountOption,
  OutboundLoanRepaymentOptionsResponse,
  OutboundLoanRepaymentRecord
} from "../../api/outbound-loan.api";
import {
  computeRealtimeRepaymentImpact,
  useOutboundLoanRepaymentOpeningPolicy
} from "./components/OutboundLoanRepaymentOpeningPolicy";
import {
  buildFiveStateAuditTimeline,
  computeBilateralPostOffsetPreview
} from "./components/LoanBilateralOffsetHelpers";
import OutboundLoanRepaymentFormPage from "./OutboundLoanRepaymentFormPage.vue";
import OutboundLoanRepaymentDetailPage from "./OutboundLoanRepaymentDetailPage.vue";
import LoanBilateralOffsetFormPage from "./LoanBilateralOffsetFormPage.vue";
import LoanBilateralOffsetDetailPage from "./LoanBilateralOffsetDetailPage.vue";

const runtime = vi.hoisted(() => ({
  query: {} as Record<string, string>,
  params: {} as Record<string, string>,
  push: vi.fn(),
  replace: vi.fn(),
  roles: ["finance_director"] as RoleKey[],
  fetchRepaymentOptions: vi.fn(),
  fetchBorrowerPreview: vi.fn(),
  fetchRepaymentDetail: vi.fn(),
  uploadRepaymentEvidence: vi.fn(),
  createRepayment: vi.fn(),
  confirmRepayment: vi.fn(),
  returnRepayment: vi.fn(),
  resubmitRepayment: vi.fn(),
  cancelRepayment: vi.fn(),
  reverseRepayment: vi.fn(),
  fetchBilateralOptions: vi.fn(),
  fetchBilateralDetail: vi.fn(),
  uploadBilateralEvidence: vi.fn(),
  createBilateral: vi.fn(),
  confirmBilateral: vi.fn(),
  returnBilateral: vi.fn(),
  resubmitBilateral: vi.fn(),
  cancelBilateral: vi.fn(),
  reverseBilateral: vi.fn(),
  downloadFileWithCapability: vi.fn()
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onMounted: (fn: () => void) => {
      fn();
    },
    onBeforeUnmount: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRoute: () => ({
      path: "/借款总台账",
      query: runtime.query,
      params: runtime.params
    }),
    useRouter: () => ({
      push: runtime.push,
      replace: runtime.replace
    }),
    onBeforeRouteLeave: () => undefined
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: {
      id: "user-director",
      name: "财务主管测试",
      globalRoleKeys: runtime.roles,
      roleKeys: runtime.roles
    }
  })
}));

vi.mock("../../lib/feedback-toast", () => ({
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  toastError: vi.fn()
}));

vi.mock("tdesign-vue-next", () => ({
  MessagePlugin: {
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn()
  }
}));

vi.mock("../../api/outbound-loan.api", () => ({
  fetchOutboundLoanOptions: vi.fn(async () => ({
    canApplyApproval: true,
    canApplyCompanyLevel: true,
    canCreateBackfill: true,
    canDisburse: true
  })),
  fetchOutboundLoanRepaymentOptions: runtime.fetchRepaymentOptions,
  fetchOutboundLoanBorrowerRepaymentPreview: runtime.fetchBorrowerPreview,
  fetchOutboundLoanRepaymentDetail: runtime.fetchRepaymentDetail,
  uploadOutboundLoanRepaymentEvidenceFile: runtime.uploadRepaymentEvidence,
  createOutboundLoanRepayment: runtime.createRepayment,
  confirmOutboundLoanRepayment: runtime.confirmRepayment,
  returnOutboundLoanRepayment: runtime.returnRepayment,
  resubmitOutboundLoanRepayment: runtime.resubmitRepayment,
  cancelOutboundLoanRepayment: runtime.cancelRepayment,
  reverseOutboundLoanRepayment: runtime.reverseRepayment,
  fetchLoanBilateralOffsetOptions: runtime.fetchBilateralOptions,
  fetchLoanBilateralOffsetDetail: runtime.fetchBilateralDetail,
  uploadLoanBilateralOffsetEvidenceFile: runtime.uploadBilateralEvidence,
  createLoanBilateralOffset: runtime.createBilateral,
  confirmLoanBilateralOffset: runtime.confirmBilateral,
  returnLoanBilateralOffset: runtime.returnBilateral,
  resubmitLoanBilateralOffset: runtime.resubmitBilateral,
  cancelLoanBilateralOffset: runtime.cancelBilateral,
  reverseLoanBilateralOffset: runtime.reverseBilateral
}));

vi.mock("./outbound-loan-file-download", () => ({
  downloadOutboundLoanFileWithCapability: runtime.downloadFileWithCapability
}));

const companyAccountFixture: OutboundLoanRepaymentAccountOption = {
  accountId: "acc-1",
  scopeKey: "company:co-1",
  kind: "company",
  name: "中建测试分公司基本户",
  companyEntityId: "co-1",
  currentRegistrationId: "reg-10",
  asOfDate: "2026-12-10",
  balanceYuan: "200000.0000",
  hasPendingCorrection: false,
  isCustodian: false,
  allowedOpeningTreatments: ["post_opening_add", "included_in_opening"],
  canAddPostOpening: true,
  canRecordHistorical: true,
  directConfirmForPostOpening: true,
  directConfirmForHistorical: true,
  requiresPasswordForPostOpening: true,
  requiresPasswordForHistorical: true
};

const cashierCompanyAccountFixture: OutboundLoanRepaymentAccountOption = {
  ...companyAccountFixture,
  directConfirmForPostOpening: false,
  directConfirmForHistorical: false,
  requiresPasswordForPostOpening: false,
  requiresPasswordForHistorical: false
};

const repaymentOptionsFixture: OutboundLoanRepaymentOptionsResponse = {
  projects: [{ id: "proj-1", name: "示范一期项目", code: "PRJ-001" }],
  constructionEnterprises: [{ id: "bp-1", name: "华建劳务有限公司" }],
  employees: [{ id: "emp-1", name: "李员工", phone: "13800138000" }],
  existingBorrowers: [
    {
      borrowerKind: "person",
      counterpartyKey: "person:张三",
      borrowerName: "张三",
      borrowerBusinessPartyId: null,
      borrowerUserId: null
    }
  ],
  accounts: [companyAccountFixture],
  externalChannel: {
    allowed: true,
    directConfirm: true,
    requiresPassword: true
  },
  borrowerSummaries: [
    {
      borrowerKind: "person",
      borrowerName: "张三",
      borrowerBusinessPartyId: null,
      borrowerUserId: null,
      counterpartyKey: "person:张三",
      totalPrincipalYuan: "100000.0000",
      totalConfirmedWriteOffYuan: "10000.0000",
      totalPendingWriteOffYuan: "0.0000",
      totalCollectiblePrincipalYuan: "90000.0000",
      totalConfirmedRepaymentYuan: "20000.0000",
      totalConfirmedContractOffsetYuan: "10000.0000",
      totalConfirmedBilateralOffsetYuan: "5000.0000",
      totalReductionPoolYuan: "35000.0000",
      totalAllocatedReductionYuan: "35000.0000",
      pendingReductionYuan: "0.0000",
      excessReceivedYuan: "0.0000",
      netRemainingPrincipalYuan: "55000.0000",
      totalAvailableForWriteOffYuan: "55000.0000",
      originCount: 2,
      confirmedWriteOffCount: 1,
      pendingWriteOffCount: 0,
      confirmedRepaymentCount: 1,
      confirmedContractOffsetCount: 1,
      confirmedBilateralOffsetCount: 1,
      pendingReductionCount: 0
    }
  ]
};

const sampleRollingLedger: OutboundLoanRollingLedger = {
  counterpartyKey: "person:张三",
  origins: [
    {
      originKind: "backfill_loan",
      originId: "origin-1",
      loanId: "loan-1",
      code: "CJB-20261101-001",
      projectId: "proj-1",
      projectName: "示范一期项目",
      occurredOn: "2026-11-01",
      fundingChannel: "company",
      sourceCompanyEntityId: "co-1",
      sourceCompanyEntityName: "中建测试分公司",
      sourceAccountId: "acc-1",
      sourceAccountName: "中建测试分公司基本户",
      expectedRepayOn: "2026-12-01",
      borrowerName: "张三",
      principalYuan: "60000.0000",
      confirmedWriteOffYuan: "10000.0000",
      pendingWriteOffYuan: "0.0000",
      collectiblePrincipalYuan: "50000.0000",
      allocatedReductionYuan: "35000.0000",
      remainingPrincipalYuan: "15000.0000",
      availableForWriteOffYuan: "15000.0000"
    },
    {
      originKind: "approved_disbursement",
      originId: "origin-2",
      loanId: "loan-2",
      code: "CJF-20261201-001",
      projectId: null,
      projectName: null,
      occurredOn: "2026-12-01",
      fundingChannel: "public_cash",
      sourceCompanyEntityId: null,
      sourceCompanyEntityName: null,
      sourceAccountId: "acc-cash",
      sourceAccountName: "公共现金",
      expectedRepayOn: null,
      borrowerName: "张三",
      principalYuan: "40000.0000",
      confirmedWriteOffYuan: "0.0000",
      pendingWriteOffYuan: "0.0000",
      collectiblePrincipalYuan: "40000.0000",
      allocatedReductionYuan: "0.0000",
      remainingPrincipalYuan: "40000.0000",
      availableForWriteOffYuan: "40000.0000"
    }
  ],
  summary: repaymentOptionsFixture.borrowerSummaries[0]!
};

const borrowerPreviewFixture: OutboundLoanBorrowerPreviewResponse = {
  counterpartyKey: "person:张三",
  borrower: {
    borrowerKind: "person",
    borrowerName: "张三",
    borrowerBusinessPartyId: null,
    borrowerUserId: null
  },
  ledger: sampleRollingLedger,
  preview: null,
  overdueSummary: {
    overdueOriginCount: 1,
    maxOverdueDays: 14,
    overdueAmountYuan: "15000.0000"
  }
};

const repaymentDetailFixture: OutboundLoanRepaymentRecord = {
  id: "repay-1",
  code: "CJHK20261215-001",
  status: "pending_review",
  statusLabel: "待财务主管复核",
  revision: 1,
  counterpartyKey: "person:张三",
  borrowerKind: "person",
  borrowerNameSnapshot: "张三",
  borrowerBusinessPartyId: null,
  borrowerUserId: null,
  projectId: "proj-1",
  projectNameSnapshot: "示范一期项目",
  amountYuan: "30000.0000",
  receivedOn: "2026-12-12",
  receiptChannel: "company",
  receiptChannelLabel: "我方公司对公户",
  openingTreatment: "post_opening_add",
  openingTreatmentLabel: "核对后实收（增加当前余额）",
  anchorAsOfDate: "2026-12-10",
  accountId: "acc-1",
  scopeKey: "company:co-1",
  accountNameSnapshot: "中建测试分公司基本户",
  companyEntityId: "co-1",
  externalChannelLabel: null,
  thirdPartyPayerEnabled: true,
  actualPayerName: "张四（亲属代还）",
  thirdPartyPayerBasis: "借款人微信书面委托张四代还本金",
  evidenceReference: "建行回单 202612120001",
  evidenceFile: {
    id: "file-repay-1",
    originalName: "收款回单.pdf",
    mimeType: "application/pdf",
    sizeBytes: 12000
  },
  note: "分期收回",
  registrationId: null,
  sourceBatchId: null,
  reversalRegistrationId: null,
  createdBy: { id: "user-cashier", name: "出纳小王" },
  confirmedAt: null,
  confirmedBy: null,
  reviewNote: null,
  returnedAt: null,
  returnedBy: null,
  returnReason: null,
  cancelledAt: null,
  cancelledBy: null,
  cancelReason: null,
  reversedAt: null,
  reversedBy: null,
  reversalReason: null,
  createdAt: "2026-12-15T08:00:00.000Z",
  updatedAt: "2026-12-15T08:00:00.000Z",
  borrowerRollingSummary: sampleRollingLedger.summary,
  canConfirm: true,
  canReturn: true,
  canResubmit: false,
  canCancel: false,
  canReverse: false,
  reversalBlockedReason: null,
  currentAccountRegistrationId: "reg-10"
};

const bilateralOptionsFixture: LoanBilateralOffsetOptionsResponse = {
  candidates: [
    {
      counterpartyKey: "person:张三",
      counterpartyKind: "person",
      counterpartyId: null,
      counterpartyName: "张三",
      outboundTotalPrincipalYuan: "100000.0000",
      outboundNetRemainingYuan: "55000.0000",
      outboundConfirmedBilateralOffsetYuan: "5000.0000",
      inboundTotalPrincipalYuan: "80000.0000",
      inboundFormalOccupiedYuan: "20000.0000",
      inboundNetRemainingYuan: "60000.0000",
      inboundAvailableForOffsetYuan: "40000.0000",
      inboundConfirmedBilateralOffsetYuan: "5000.0000",
      maxOffsetYuan: "40000.0000",
      referenceNetDiffYuan: "5000.0000",
      referenceNetDirection: "we_owe_them"
    }
  ],
  defaultOffsetOn: "2026-12-15",
  actorPermissions: {
    canDirectConfirm: true,
    canSubmitForReview: false,
    canReview: true,
    canReverse: true
  }
};

const bilateralDetailFixture: LoanBilateralOffsetDetail = {
  id: "bilateral-1",
  code: "JKHD-20261215-001",
  status: "pending_review",
  statusLabel: "待财务主管复核",
  revision: 1,
  counterpartyKey: "person:张三",
  counterpartyKind: "person",
  counterpartyId: null,
  counterpartyName: "张三",
  amountYuan: "25000.0000",
  offsetOn: "2026-12-15",
  basisText: "双方 2026-12-15 书面互抵确认单",
  note: "互抵测试",
  evidenceFileId: "file-bilateral-1",
  evidenceFile: {
    id: "file-bilateral-1",
    originalName: "互抵确认单.pdf",
    mimeType: "application/pdf",
    sizeBytes: 8800
  },
  createdByUserId: "user-cashier",
  createdBy: { id: "user-cashier", name: "出纳小王" },
  confirmedAt: null,
  confirmedBy: null,
  reviewNote: null,
  returnedAt: null,
  returnedBy: null,
  returnReason: null,
  cancelledAt: null,
  cancelledBy: null,
  cancelReason: null,
  reversedAt: null,
  reversedBy: null,
  reversalReason: null,
  createdAt: "2026-12-15T09:00:00.000Z",
  updatedAt: "2026-12-15T09:00:00.000Z",
  canConfirm: true,
  canReturn: true,
  canResubmit: false,
  canCancel: false,
  canReverse: false,
  outboundRollingSummary: sampleRollingLedger.summary,
  inboundRollingSummary: {
    contributorKey: "person:张三",
    totalPrincipalYuan: "80000.0000",
    totalFormalPaidYuan: "15000.0000",
    totalFormalReservedYuan: "20000.0000",
    totalFormalOccupiedYuan: "35000.0000",
    totalBackfillRepaidYuan: "5000.0000",
    totalBackfillAllocatedYuan: "5000.0000",
    pendingBackfillYuan: "0.0000",
    excessRepaidYuan: "0.0000",
    netRemainingPrincipalYuan: "60000.0000",
    totalAvailableForFormalApplyYuan: "40000.0000",
    originCount: 1,
    confirmedBackfillCount: 1,
    pendingBackfillCount: 0
  },
  inboundBilateralSummary: {
    totalConfirmedYuan: "5000.0000",
    confirmedCount: 1,
    totalPendingYuan: "25000.0000",
    pendingCount: 1
  }
};

let scope: ReturnType<typeof effectScope>;

function mountSetup<T>(component: unknown): T {
  const sfc = component as {
    setup: (props: Record<string, never>, ctx: { expose: () => void; emit: () => void }) => T;
  };
  return scope.run(() => sfc.setup({}, { expose() {}, emit() {} }))!;
}

async function flushPromises() {
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
}

beforeEach(() => {
  runtime.query = {};
  runtime.params = {};
  runtime.roles = ["finance_director"];
  runtime.push.mockReset();
  runtime.replace.mockReset();
  runtime.fetchRepaymentOptions.mockReset().mockResolvedValue(repaymentOptionsFixture);
  runtime.fetchBorrowerPreview.mockReset().mockResolvedValue(borrowerPreviewFixture);
  runtime.fetchRepaymentDetail.mockReset().mockResolvedValue(repaymentDetailFixture);
  runtime.uploadRepaymentEvidence.mockReset();
  runtime.createRepayment.mockReset().mockResolvedValue({
    ...repaymentDetailFixture,
    status: "confirmed",
    statusLabel: "已确认生效"
  });
  runtime.confirmRepayment.mockReset().mockResolvedValue({
    ...repaymentDetailFixture,
    status: "confirmed",
    statusLabel: "已确认生效",
    canConfirm: false,
    canReturn: false,
    canReverse: true
  });
  runtime.returnRepayment.mockReset().mockResolvedValue({
    ...repaymentDetailFixture,
    status: "returned",
    statusLabel: "已退回修改",
    returnReason: "核对回单号有误",
    canConfirm: false,
    canReturn: false
  });
  runtime.resubmitRepayment.mockReset().mockResolvedValue({
    ...repaymentDetailFixture,
    revision: 2,
    status: "pending_review"
  });
  runtime.cancelRepayment.mockReset().mockResolvedValue({
    ...repaymentDetailFixture,
    status: "cancelled",
    statusLabel: "已作废放弃",
    canCancel: false,
    canResubmit: false
  });
  runtime.reverseRepayment.mockReset().mockResolvedValue({
    ...repaymentDetailFixture,
    status: "reversed",
    statusLabel: "已冲销作废",
    canReverse: false
  });

  runtime.fetchBilateralOptions.mockReset().mockResolvedValue(bilateralOptionsFixture);
  runtime.fetchBilateralDetail.mockReset().mockResolvedValue(bilateralDetailFixture);
  runtime.uploadBilateralEvidence.mockReset();
  runtime.createBilateral.mockReset().mockResolvedValue({
    ...bilateralDetailFixture,
    status: "confirmed",
    statusLabel: "已确认生效"
  });
  runtime.confirmBilateral.mockReset().mockResolvedValue({
    ...bilateralDetailFixture,
    status: "confirmed",
    statusLabel: "已确认生效",
    canConfirm: false,
    canReturn: false,
    canReverse: true
  });
  runtime.returnBilateral.mockReset().mockResolvedValue({
    ...bilateralDetailFixture,
    status: "returned",
    returnReason: "确认单金额不符"
  });
  runtime.resubmitBilateral.mockReset().mockResolvedValue({
    ...bilateralDetailFixture,
    revision: 2,
    status: "pending_review"
  });
  runtime.cancelBilateral.mockReset().mockResolvedValue({
    ...bilateralDetailFixture,
    status: "cancelled"
  });
  runtime.reverseBilateral.mockReset().mockResolvedValue({
    ...bilateralDetailFixture,
    status: "reversed",
    canReverse: false
  });
  runtime.downloadFileWithCapability.mockReset().mockResolvedValue(undefined);

  scope = effectScope();
});

afterEach(() => {
  scope.stop();
});

describe("OutboundLoanRepaymentOpeningPolicy & previewOutboundLoanReductionImpact", () => {
  it("复用 useFundAccountOpeningTreatment 实现核对日三态防错与外部渠道锁死", async () => {
    const receiptChannel = ref<OutboundLoanFundingChannel>("company");
    const account = ref<OutboundLoanRepaymentAccountOption | null>(companyAccountFixture);
    const externalPolicy = ref({ allowed: true, directConfirm: true, requiresPassword: true });
    const receivedOn = ref("2026-12-09");
    const openingTreatment = ref<OutboundLoanAddOpeningTreatment>("post_opening_add");

    const policy = scope.run(() =>
      useOutboundLoanRepaymentOpeningPolicy({
        receiptChannel,
        account,
        externalChannelPolicy: externalPolicy,
        receivedOn,
        openingTreatment
      })
    )!;

    // 1. 早于核对日（2026-12-10）锁死 included_in_opening
    expect(policy.dateZone.value).toBe("before");
    expect(openingTreatment.value).toBe("included_in_opening");
    expect(policy.postOpeningDisabled.value).toBe(true);
    expect(policy.includedInOpeningDisabled.value).toBe(false);
    expect(policy.willDirectConfirm.value).toBe(true);
    expect(policy.requiresPasswordForCreate.value).toBe(true);

    // 2. 同日二选一并输出防错提示
    receivedOn.value = "2026-12-10";
    await nextTick();
    expect(policy.dateZone.value).toBe("same_day");
    expect(policy.postOpeningDisabled.value).toBe(false);
    expect(policy.includedInOpeningDisabled.value).toBe(false);
    expect(policy.sameDayReminder.value).toContain("2026-12-10");

    // 3. 晚于核对日锁死 post_opening_add
    receivedOn.value = "2026-12-12";
    await nextTick();
    expect(policy.dateZone.value).toBe("after");
    expect(openingTreatment.value).toBe("post_opening_add");
    expect(policy.includedInOpeningDisabled.value).toBe(true);
    expect(policy.postOpeningDisabled.value).toBe(false);

    // 4. 未来日期阻断
    receivedOn.value = "2099-01-01";
    await nextTick();
    expect(policy.isFutureDate.value).toBe(true);
    expect(policy.datePolicyError.value).toContain("不能晚于今日");

    // 5. 外部渠道强制锁死 included_in_opening
    receivedOn.value = "2026-12-12";
    receiptChannel.value = "external_channel";
    await nextTick();
    expect(openingTreatment.value).toBe("included_in_opening");
    expect(policy.postOpeningDisabled.value).toBe(true);
    expect(policy.datePolicyError.value).toBeNull();

    // 6. 出纳办理公司对公户进入复核轨，无需创建密码
    receiptChannel.value = "company";
    account.value = cashierCompanyAccountFixture;
    await nextTick();
    expect(policy.willDirectConfirm.value).toBe(false);
    expect(policy.requiresPasswordForCreate.value).toBe(false);
  });

  it("调用 shared-domain previewOutboundLoanReductionImpact 精确计算 FIFO 核销与超收差额", () => {
    const partial = computeRealtimeRepaymentImpact({
      counterpartyKey: "person:张三",
      amountYuan: "30000",
      ledger: sampleRollingLedger
    });
    expect(partial).not.toBeNull();
    expect(partial!.newlyAllocatedYuan).toBe("30000.0000");
    expect(partial!.newlyExcessYuan).toBe("0.0000");
    expect(partial!.after.netRemainingPrincipalYuan).toBe("25000.0000");
    expect(partial!.allocationsByOrigin[0]?.deltaAllocatedYuan).toBe("15000.0000");
    expect(partial!.allocationsByOrigin[1]?.deltaAllocatedYuan).toBe("15000.0000");

    const overReceipt = computeRealtimeRepaymentImpact({
      counterpartyKey: "person:张三",
      amountYuan: "60000",
      ledger: sampleRollingLedger
    });
    expect(overReceipt).not.toBeNull();
    expect(overReceipt!.newlyAllocatedYuan).toBe("55000.0000");
    expect(overReceipt!.newlyExcessYuan).toBe("5000.0000");
    expect(overReceipt!.after.netRemainingPrincipalYuan).toBe("0.0000");
    expect(overReceipt!.after.excessReceivedYuan).toBe("5000.0000");
  });
});

describe("LoanBilateralOffsetHelpers", () => {
  it("精确计算双边互抵后剩余与超限校验，并按时间排序 5 态审计线", () => {
    const candidate = bilateralOptionsFixture.candidates[0]!;
    const okPreview = computeBilateralPostOffsetPreview(candidate, "25000");
    expect(okPreview).not.toBeNull();
    expect(okPreview!.exceedsMaxOffset).toBe(false);
    expect(okPreview!.afterOutboundNetRemainingYuan).toBe("30000.0000");
    expect(okPreview!.afterInboundAvailableForOffsetYuan).toBe("15000.0000");
    expect(okPreview!.afterInboundNetRemainingYuan).toBe("35000.0000");

    const overPreview = computeBilateralPostOffsetPreview(candidate, "45000");
    expect(overPreview!.exceedsMaxOffset).toBe(true);
    expect(overPreview!.exceedByYuan).toBe("5000.0000");

    const timeline = buildFiveStateAuditTimeline({
      createdAt: "2026-12-15T08:00:00.000Z",
      createdBy: { name: "出纳A" },
      returnedAt: "2026-12-15T09:00:00.000Z",
      returnedBy: { name: "主管B" },
      returnReason: "补齐确认单",
      confirmedAt: "2026-12-15T10:00:00.000Z",
      confirmedBy: { name: "主管B" },
      reviewNote: "核对无误",
      cancelledAt: null,
      cancelledBy: null,
      cancelReason: null,
      reversedAt: "2026-12-15T11:00:00.000Z",
      reversedBy: { name: "主管B" },
      reversalReason: "协议取消"
    });
    expect(timeline.map((s) => s.key)).toEqual(["created", "returned", "confirmed", "reversed"]);
  });
});

describe("OutboundLoanRepaymentFormPage & DetailPage", () => {
  it("表单页支持 ?counterpartyKey 预选、实时 FIFO 预览、第三方代还必填校验与密码一步生效", async () => {
    runtime.query = { counterpartyKey: "person:张三" };
    type FormBindings = {
      form: {
        borrowerKind: string;
        borrowerName: string;
        amountYuan: string;
        receivedOn: string;
        scopeKey: string;
        openingTreatment: OutboundLoanAddOpeningTreatment;
        thirdPartyPayerEnabled: boolean;
        actualPayerName: string;
        thirdPartyPayerBasis: string;
        evidenceReference: string;
        confirmationPassword: string;
      };
      realtimeImpactPreview: ComputedRef<ReturnType<typeof computeRealtimeRepaymentImpact>>;
      submitError: Ref<string>;
      submittedResult: Ref<{ code: string; detailPath: string } | null>;
      submit: () => Promise<void>;
    };

    const page = mountSetup<FormBindings>(OutboundLoanRepaymentFormPage);
    await flushPromises();

    expect(page.form.borrowerKind).toBe("person");
    expect(page.form.borrowerName).toBe("张三");
    expect(page.form.scopeKey).toBe("company:co-1");

    page.form.amountYuan = "30000";
    page.form.receivedOn = "2026-12-12";
    await nextTick();
    expect(page.realtimeImpactPreview.value?.newlyAllocatedYuan).toBe("30000.0000");

    // 勾选第三方代还但未填必填字段应拦截
    page.form.thirdPartyPayerEnabled = true;
    page.form.evidenceReference = "回单001";
    await page.submit();
    expect(page.submitError.value).toContain("实际付款人");
    expect(runtime.createRepayment).not.toHaveBeenCalled();

    // 填齐第三方代还但未填一步生效密码应拦截
    page.form.actualPayerName = "张四";
    page.form.thirdPartyPayerBasis = "书面委托";
    await page.submit();
    expect(page.submitError.value).toContain("密码");
    expect(runtime.createRepayment).not.toHaveBeenCalled();

    // 填密码提交成功且密码立刻清空
    page.form.confirmationPassword = "secret-password";
    await page.submit();
    expect(page.form.confirmationPassword).toBe("");
    expect(runtime.createRepayment).toHaveBeenCalledWith(
      expect.objectContaining({
        borrowerKind: "person",
        borrowerName: "张三",
        amountYuan: "30000.0000",
        openingTreatment: "post_opening_add",
        expectedRegistrationId: "reg-10",
        thirdPartyPayerEnabled: true,
        actualPayerName: "张四",
        thirdPartyPayerBasis: "书面委托",
        confirmationPassword: "secret-password"
      })
    );
    expect(runtime.replace).not.toHaveBeenCalled();
    expect(page.submittedResult.value).toMatchObject({
      code: "CJHK20261215-001",
      detailPath: "/借款总台账/收回本金/repay-1"
    });
  });

  it("详情页支持私有附件 *WithCapability 下载、复核密码确认、冲销及会计只读隔离", async () => {
    runtime.params = { id: "repay-1" };
    type DetailBindings = {
      detail: Ref<OutboundLoanRepaymentRecord | null>;
      confirmForm: { reviewNote: string; confirmationPassword: string };
      reverseForm: { reason: string; confirmationPassword: string; idempotencyKey: string };
      hasAnyActionControl: ComputedRef<boolean>;
      actionError: Ref<string>;
      downloadEvidenceFile: (file: NonNullable<OutboundLoanRepaymentRecord["evidenceFile"]>) => Promise<void>;
      openConfirmDialog: () => void;
      submitConfirm: () => Promise<void>;
      openReverseDialog: () => void;
      submitReverse: () => Promise<void>;
    };

    const page = mountSetup<DetailBindings>(OutboundLoanRepaymentDetailPage);
    await flushPromises();

    expect(page.detail.value?.code).toBe("CJHK20261215-001");
    expect(page.hasAnyActionControl.value).toBe(true);

    // 私有附件下载必须走 downloadOutboundLoanFileWithCapability
    await page.downloadEvidenceFile(repaymentDetailFixture.evidenceFile!);
    expect(runtime.downloadFileWithCapability).toHaveBeenCalledWith(
      "file-repay-1",
      expect.objectContaining({ accessMode: "download" })
    );

    // 复核 post_opening_add 强制密码
    page.openConfirmDialog();
    page.confirmForm.reviewNote = "核对银行流水一致";
    await page.submitConfirm();
    expect(page.actionError.value).toContain("登录密码");
    expect(runtime.confirmRepayment).not.toHaveBeenCalled();

    page.confirmForm.confirmationPassword = "director-pwd";
    await page.submitConfirm();
    expect(page.confirmForm.confirmationPassword).toBe("");
    expect(runtime.confirmRepayment).toHaveBeenCalledWith(
      "repay-1",
      expect.objectContaining({
        expectedRevision: 1,
        reviewNote: "核对银行流水一致",
        confirmationPassword: "director-pwd",
        expectedRegistrationId: "reg-10"
      })
    );

    // 生效后冲销
    runtime.fetchRepaymentDetail.mockResolvedValueOnce({
      ...repaymentDetailFixture,
      status: "confirmed",
      canConfirm: false,
      canReturn: false,
      canReverse: true
    });
    page.openReverseDialog();
    page.reverseForm.reason = "录错借款人冲销";
    page.reverseForm.confirmationPassword = "director-pwd";
    await page.submitReverse();
    expect(page.reverseForm.confirmationPassword).toBe("");
    expect(runtime.reverseRepayment).toHaveBeenCalledWith(
      "repay-1",
      expect.objectContaining({
        reason: "录错借款人冲销",
        confirmationPassword: "director-pwd",
        expectedRegistrationId: "reg-10"
      })
    );
    scope.stop();

    // 会计只读场景：所有写权限为 false
    scope = effectScope();
    runtime.roles = ["finance_accountant"];
    runtime.fetchRepaymentDetail.mockResolvedValueOnce({
      ...repaymentDetailFixture,
      canConfirm: false,
      canReturn: false,
      canResubmit: false,
      canCancel: false,
      canReverse: false,
      reversalBlockedReason: null
    });
    const readonlyPage = mountSetup<DetailBindings>(OutboundLoanRepaymentDetailPage);
    await flushPromises();
    expect(readonlyPage.hasAnyActionControl.value).toBe(false);
  });
});

describe("LoanBilateralOffsetFormPage & DetailPage", () => {
  it("双向互抵新建页支持 ?counterpartyKey 预选、拦截超上限金额、区分财务主管一步生效与出纳复核轨", async () => {
    runtime.query = { counterpartyKey: "person:张三" };
    type BilateralFormBindings = {
      form: {
        counterpartyKey: string;
        offsetOn: string;
        amountYuan: string;
        basisText: string;
        confirmationPassword: string;
      };
      canDirectConfirm: ComputedRef<boolean>;
      submitError: Ref<string>;
      submittedResult: Ref<{ code: string; detailPath: string } | null>;
      submit: () => Promise<void>;
    };

    const directorPage = mountSetup<BilateralFormBindings>(LoanBilateralOffsetFormPage);
    await flushPromises();

    expect(directorPage.form.counterpartyKey).toBe("person:张三");
    expect(directorPage.canDirectConfirm.value).toBe(true);

    // 超过上限 40000 应拦截
    directorPage.form.amountYuan = "45000";
    directorPage.form.basisText = "双方对账互抵协议";
    await directorPage.submit();
    expect(directorPage.submitError.value).toContain("可互抵上限");
    expect(runtime.createBilateral).not.toHaveBeenCalled();

    // 未来日期应拦截
    directorPage.form.amountYuan = "25000";
    directorPage.form.offsetOn = "2099-01-01";
    await directorPage.submit();
    expect(directorPage.submitError.value).toContain("不能晚于今日");

    // 财务主管一步生效必须输密码
    directorPage.form.offsetOn = "2026-12-15";
    await directorPage.submit();
    expect(directorPage.submitError.value).toContain("密码");

    directorPage.form.confirmationPassword = "director-pwd";
    await directorPage.submit();
    expect(directorPage.form.confirmationPassword).toBe("");
    expect(runtime.createBilateral).toHaveBeenCalledWith(
      expect.objectContaining({
        counterpartyKey: "person:张三",
        amountYuan: "25000.0000",
        offsetOn: "2026-12-15",
        basisText: "双方对账互抵协议",
        confirmationPassword: "director-pwd"
      })
    );
    expect(runtime.replace).not.toHaveBeenCalled();
    expect(directorPage.submittedResult.value).toMatchObject({
      code: "JKHD-20261215-001",
      detailPath: "/借款总台账/双向互抵/bilateral-1"
    });
    scope.stop();

    // 出纳提单无需密码，进入待复核
    scope = effectScope();
    runtime.roles = ["finance_staff"];
    runtime.createBilateral.mockReset().mockResolvedValue({
      ...bilateralDetailFixture,
      status: "pending_review"
    });
    runtime.fetchBilateralOptions.mockResolvedValue({
      ...bilateralOptionsFixture,
      actorPermissions: {
        canDirectConfirm: false,
        canSubmitForReview: true,
        canReview: false,
        canReverse: false
      }
    });
    const cashierPage = mountSetup<BilateralFormBindings>(LoanBilateralOffsetFormPage);
    await flushPromises();
    expect(cashierPage.canDirectConfirm.value).toBe(false);
    cashierPage.form.amountYuan = "20000";
    cashierPage.form.basisText = "出纳整理双方确认单";
    await cashierPage.submit();
    expect(runtime.createBilateral).toHaveBeenCalledWith(
      expect.objectContaining({
        amountYuan: "20000.0000",
        confirmationPassword: undefined
      })
    );
  });

  it("双向互抵详情页支持密码确认复核、冲销与 *WithCapability 附件下载", async () => {
    runtime.params = { id: "bilateral-1" };
    type BilateralDetailBindings = {
      detail: Ref<LoanBilateralOffsetDetail | null>;
      confirmForm: { reviewNote: string; confirmationPassword: string };
      reverseForm: { reason: string; confirmationPassword: string; idempotencyKey: string };
      actionError: Ref<string>;
      downloadEvidenceFile: (file: NonNullable<LoanBilateralOffsetDetail["evidenceFile"]>) => Promise<void>;
      openConfirmDialog: () => void;
      submitConfirm: () => Promise<void>;
      openReverseDialog: () => void;
      submitReverse: () => Promise<void>;
    };

    const page = mountSetup<BilateralDetailBindings>(LoanBilateralOffsetDetailPage);
    await flushPromises();

    await page.downloadEvidenceFile(bilateralDetailFixture.evidenceFile!);
    expect(runtime.downloadFileWithCapability).toHaveBeenCalledWith(
      "file-bilateral-1",
      expect.objectContaining({ accessMode: "download" })
    );

    page.openConfirmDialog();
    await page.submitConfirm();
    expect(page.actionError.value).toContain("登录密码");
    expect(runtime.confirmBilateral).not.toHaveBeenCalled();

    page.confirmForm.reviewNote = "确认互抵无误";
    page.confirmForm.confirmationPassword = "director-pwd";
    await page.submitConfirm();
    expect(page.confirmForm.confirmationPassword).toBe("");
    expect(runtime.confirmBilateral).toHaveBeenCalledWith(
      "bilateral-1",
      expect.objectContaining({
        expectedRevision: 1,
        confirmationPassword: "director-pwd",
        reviewNote: "确认互抵无误"
      })
    );

    runtime.fetchBilateralDetail.mockResolvedValueOnce({
      ...bilateralDetailFixture,
      status: "confirmed",
      canConfirm: false,
      canReturn: false,
      canReverse: true
    });
    page.openReverseDialog();
    page.reverseForm.reason = "互抵协议撤回";
    page.reverseForm.confirmationPassword = "director-pwd";
    await page.submitReverse();
    expect(page.reverseForm.confirmationPassword).toBe("");
    expect(runtime.reverseBilateral).toHaveBeenCalledWith(
      "bilateral-1",
      expect.objectContaining({
        expectedRevision: 1,
        reason: "互抵协议撤回",
        confirmationPassword: "director-pwd"
      })
    );
  });
});

describe("UI 与安全硬规矩静态检查", () => {
  const pageFiles = [
    "OutboundLoanRepaymentFormPage.vue",
    "OutboundLoanRepaymentDetailPage.vue",
    "LoanBilateralOffsetFormPage.vue",
    "LoanBilateralOffsetDetailPage.vue"
  ];

  it("4 个全屏页面均使用 JgActionPageShell、严禁 localStorage 存密码、严禁裸 fetch 与 as any", () => {
    for (const fileName of pageFiles) {
      const fullPath = path.resolve(fileURLToPath(new URL(`./${fileName}`, import.meta.url)));
      const source = readFileSync(fullPath, "utf8");
      expect(source, `${fileName} 必须使用 JgActionPageShell`).toContain("<JgActionPageShell");
      expect(source, `${fileName} 严禁使用 localStorage`).not.toContain("localStorage");
      expect(source, `${fileName} 严禁裸调用 fetch`).not.toMatch(/\bfetch\s*\(/);
      expect(source, `${fileName} 严禁使用 as any`).not.toContain("as any");
      expect(source, `${fileName} 严禁使用 @ts-ignore`).not.toContain("@ts-ignore");
    }

    for (const detailFile of [
      "OutboundLoanRepaymentDetailPage.vue",
      "LoanBilateralOffsetDetailPage.vue"
    ]) {
      const fullPath = path.resolve(fileURLToPath(new URL(`./${detailFile}`, import.meta.url)));
      const source = readFileSync(fullPath, "utf8");
      expect(source, `${detailFile} 必须走 downloadOutboundLoanFileWithCapability`).toContain(
        "downloadOutboundLoanFileWithCapability"
      );
    }
  });
});
