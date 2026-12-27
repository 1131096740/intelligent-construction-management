import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { effectScope, nextTick, type Ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RoleKey } from "@jiangkong/shared-domain";
import type {
  OutboundLoanOptionsResponse,
  OutboundLoanRecord,
  OutboundLoanWriteOffRecord
} from "../../api/outbound-loan.api";
import OutboundLoanFormPage from "./OutboundLoanFormPage.vue";
import OutboundLoanDetailPage from "./OutboundLoanDetailPage.vue";
import OutboundLoanBackfillFormPage from "./OutboundLoanBackfillFormPage.vue";
import OutboundLoanBackfillDetailPage from "./OutboundLoanBackfillDetailPage.vue";
import OutboundLoanWriteOffDetailPage from "./OutboundLoanWriteOffDetailPage.vue";

const runtime = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  query: {} as Record<string, string>,
  push: vi.fn(),
  replace: vi.fn(),
  roles: ["finance_director"] as RoleKey[],
  userId: "user-director-1",
  fetchOptions: vi.fn(),
  fetchDetail: vi.fn(),
  createLoan: vi.fn(),
  resubmitLoan: vi.fn(),
  actLoanApproval: vi.fn(),
  disburseLoan: vi.fn(),
  reverseDisbursement: vi.fn(),
  createBackfill: vi.fn(),
  confirmBackfill: vi.fn(),
  returnBackfill: vi.fn(),
  resubmitBackfill: vi.fn(),
  cancelBackfill: vi.fn(),
  reverseBackfill: vi.fn(),
  fetchWriteOffs: vi.fn(),
  fetchWriteOffOptions: vi.fn(),
  fetchWriteOffDetail: vi.fn(),
  createWriteOff: vi.fn(),
  actWriteOffApproval: vi.fn(),
  uploadWriteOffEvidence: vi.fn(),
  downloadFileWithCapability: vi.fn(),
  uploadEvidence: vi.fn(),
  uploadVoucher: vi.fn(),
  attachEvidence: vi.fn(),
  attachVoucher: vi.fn()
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
    useRoute: () => ({ path: "/借款总台账", query: runtime.query, params: runtime.params }),
    useRouter: () => ({
      push: runtime.push,
      replace: runtime.replace
    }),
    onBeforeRouteLeave: () => undefined
  };
});

vi.mock("tdesign-vue-next", async (importOriginal) => {
  const original = await importOriginal<typeof import("tdesign-vue-next")>();
  return {
    ...original,
    MessagePlugin: {
      success: vi.fn(),
      error: vi.fn(),
      warning: vi.fn()
    }
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: {
      id: runtime.userId,
      name: "财务主管测试",
      globalRoleKeys: runtime.roles,
      roleKeys: runtime.roles
    }
  })
}));

vi.mock("../../api/outbound-loan.api", () => ({
  fetchOutboundLoanOptions: runtime.fetchOptions,
  fetchOutboundLoanDetail: runtime.fetchDetail,
  createOutboundLoan: runtime.createLoan,
  resubmitOutboundLoan: runtime.resubmitLoan,
  actOutboundLoanApproval: runtime.actLoanApproval,
  disburseOutboundLoan: runtime.disburseLoan,
  reverseOutboundLoanDisbursement: runtime.reverseDisbursement,
  createOutboundLoanBackfill: runtime.createBackfill,
  confirmOutboundLoanBackfill: runtime.confirmBackfill,
  returnOutboundLoanBackfill: runtime.returnBackfill,
  resubmitOutboundLoanBackfill: runtime.resubmitBackfill,
  cancelOutboundLoanBackfill: runtime.cancelBackfill,
  reverseOutboundLoanBackfill: runtime.reverseBackfill,
  fetchOutboundLoanWriteOffs: runtime.fetchWriteOffs,
  fetchOutboundLoanWriteOffOptions: runtime.fetchWriteOffOptions,
  fetchOutboundLoanWriteOffDetail: runtime.fetchWriteOffDetail,
  createOutboundLoanWriteOff: runtime.createWriteOff,
  actOutboundLoanWriteOffApproval: runtime.actWriteOffApproval,
  uploadOutboundLoanWriteOffEvidenceFile: runtime.uploadWriteOffEvidence,
  uploadOutboundLoanEvidenceFile: runtime.uploadEvidence,
  uploadOutboundLoanDisbursementVoucherFile: runtime.uploadVoucher,
  attachOutboundLoanEvidenceFile: runtime.attachEvidence,
  attachOutboundLoanDisbursementVoucher: runtime.attachVoucher
}));

vi.mock("./outbound-loan-file-download", () => ({
  downloadOutboundLoanFileWithCapability: runtime.downloadFileWithCapability
}));

const optionsFixture: OutboundLoanOptionsResponse = {
  canApplyApproval: true,
  canApplyCompanyLevel: true,
  canCreateBackfill: true,
  canDisburse: true,
  projects: [{ id: "proj-1", name: "一号安置房项目", code: "PJ-01" }],
  constructionEnterprises: [{ id: "bp-ce-1", name: "甲建工集团" }],
  employees: [{ id: "emp-1", name: "王五", phone: "13800001111" }],
  existingBorrowers: [
    {
      borrowerKind: "person",
      counterpartyKey: "person:张三",
      borrowerName: "张三",
      borrowerBusinessPartyId: null,
      borrowerUserId: null
    }
  ],
  accounts: [
    {
      accountId: "acc-1",
      scopeKey: "company:co-1",
      kind: "company",
      name: "甲公司基本户",
      companyEntityId: "co-1",
      currentRegistrationId: "reg-1",
      asOfDate: "2026-12-10",
      balanceYuan: "500000.0000",
      hasPendingCorrection: false,
      hasAmbiguousHold: false,
      isCustodian: false,
      backfillGovernance: {
        allowedOpeningTreatments: ["included_in_opening", "post_opening_deduct"],
        canDeductPostOpening: true,
        canRecordHistorical: true,
        directConfirmForPostOpening: true,
        directConfirmForHistorical: true,
        requiresPasswordForPostOpening: true,
        requiresPasswordForHistorical: true
      },
      disbursementGovernance: {
        canDisburse: true,
        executionMode: "director_proxy",
        requiresDirectorProxyReason: true,
        supportsAttachedBankFee: true
      },
      sources: [
        {
          id: "src-1",
          lineNo: 1,
          sourceStatus: "known",
          sourceName: "自有资金池",
          projectStatus: "company_daily",
          projectId: null,
          amountYuan: "500000.0000",
          isPendingAllocated: false
        }
      ]
    }
  ],
  externalChannel: {
    allowed: true,
    directConfirm: true,
    requiresPassword: true
  }
};

const approvalLoanFixture: OutboundLoanRecord = {
  id: "ol-1",
  code: "OL-20261215-001",
  entryMode: "approval",
  status: "approval_pending",
  statusLabel: "审批中",
  revision: 1,
  counterpartyKey: "person:张三",
  borrowerKind: "person",
  borrowerNameSnapshot: "张三",
  borrowerBusinessPartyId: null,
  borrowerUserId: null,
  projectId: "proj-1",
  projectNameSnapshot: "一号安置房项目",
  amountYuan: "50000.0000",
  disbursedYuan: "0.0000",
  remainingToDisburseYuan: "50000.0000",
  expectedRepayOn: "2026-12-01",
  preferredFundingChannel: "company",
  reason: "劳务周转临时借款",
  interestNote: "无息",
  note: null,
  evidenceFile: {
    id: "file-ev-1",
    originalName: "借条.pdf",
    mimeType: "application/pdf",
    sizeBytes: 2048
  },
  approvalInstanceId: "inst-ol-1",
  approvedAt: null,
  rejectedAt: null,
  withdrawnAt: null,
  disbursedOn: null,
  fundingChannel: null,
  fundingChannelLabel: null,
  openingTreatment: null,
  openingTreatmentLabel: null,
  anchorAsOfDate: null,
  accountId: null,
  scopeKey: null,
  accountNameSnapshot: null,
  companyEntityId: null,
  externalChannelLabel: null,
  evidenceReference: null,
  registrationId: null,
  reversalRegistrationId: null,
  createdBy: { id: "user-staff-1", name: "综合部职员" },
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
  backfillAllocations: [],
  attachedBankFee: null,
  disbursements: [],
  origins: [],
  overdue: {
    expectedRepayOn: "2026-12-01",
    asOfDate: "2026-12-15",
    isOverdue: false,
    overdueDays: 0
  },
  borrowerRollingSummary: null,
  approvalDuties: [{ nodeIndex: 2, roleKeys: ["finance_director"], requiresSelfPassword: false }],
  canApprove: true,
  canWithdraw: false,
  canResubmitApproval: false,
  canDisburse: false,
  canConfirmBackfill: false,
  canReturnBackfill: false,
  canResubmitBackfill: false,
  canCancelBackfill: false,
  canReverseBackfill: false,
  backfillReversalBlockedReason: null,
  currentAccountRegistrationId: null
};

const backfillLoanFixture: OutboundLoanRecord = {
  ...approvalLoanFixture,
  id: "ol-bf-1",
  code: "OLB-20261215-001",
  entryMode: "backfill",
  status: "confirmed",
  statusLabel: "已生效",
  disbursedYuan: "50000.0000",
  remainingToDisburseYuan: "0.0000",
  disbursedOn: "2026-12-12",
  fundingChannel: "company",
  fundingChannelLabel: "公司对公户",
  openingTreatment: "post_opening_deduct",
  openingTreatmentLabel: "核对后实付（扣减余额）",
  anchorAsOfDate: "2026-12-10",
  accountId: "acc-1",
  scopeKey: "company:co-1",
  accountNameSnapshot: "甲公司基本户",
  companyEntityId: "co-1",
  evidenceReference: "回单号 20261212-888",
  canApprove: false,
  approvalDuties: [],
  canReverseBackfill: true,
  currentAccountRegistrationId: "reg-2",
  origins: [
    {
      originKind: "backfill_loan",
      originId: "ol-bf-1",
      loanId: "ol-bf-1",
      code: "OLB-20261215-001",
      occurredOn: "2026-12-12",
      projectId: "proj-1",
      projectName: "一号安置房项目",
      fundingChannel: "company",
      sourceCompanyEntityId: "co-1",
      sourceCompanyEntityName: "甲公司",
      sourceAccountId: "acc-1",
      sourceAccountName: "甲公司基本户",
      expectedRepayOn: "2026-12-01",
      borrowerName: "张三",
      principalYuan: "50000.0000",
      confirmedWriteOffYuan: "0.0000",
      pendingWriteOffYuan: "0.0000",
      collectiblePrincipalYuan: "50000.0000",
      allocatedReductionYuan: "10000.0000",
      remainingPrincipalYuan: "40000.0000",
      availableForWriteOffYuan: "40000.0000"
    }
  ]
};

const writeOffFixture: OutboundLoanWriteOffRecord = {
  id: "wo-1",
  code: "OLWO-20261215-001",
  status: "approval_pending",
  statusLabel: "审批中",
  outboundLoanId: "ol-bf-1",
  outboundLoanCode: "OLB-20261215-001",
  originKind: "backfill_loan",
  outboundLoanDisbursementId: null,
  outboundLoanDisbursementCode: null,
  counterpartyKey: "person:张三",
  borrowerKind: "person",
  borrowerName: "张三",
  projectId: "proj-1",
  projectName: "一号安置房项目",
  lossAttributionScope: "project_and_company_subledger",
  fundingChannel: "company",
  fundingChannelLabel: "公司对公户",
  sourceCompanyEntityId: "co-1",
  sourceCompanyEntityName: "甲公司",
  amountYuan: "10000.0000",
  reason: "法院终本裁定无法追回",
  note: null,
  evidenceFileId: "file-wo-1",
  evidenceFile: {
    id: "file-wo-1",
    originalName: "终本裁定书.pdf",
    mimeType: "application/pdf",
    sizeBytes: 4096
  },
  approvalInstanceId: "inst-wo-1",
  operatingFactId: null,
  operatingImpactEntryId: null,
  requestedByUserId: "user-staff-1",
  requestedBy: { id: "user-staff-1", name: "出纳小李" },
  approvedByUserId: null,
  approvedBy: null,
  approvedAt: null,
  rejectedAt: null,
  withdrawnAt: null,
  createdAt: "2026-12-15T09:00:00.000Z",
  updatedAt: "2026-12-15T09:00:00.000Z",
  approvalDuties: [{ nodeIndex: 2, roleKeys: ["finance_director"], requiresSelfPassword: false }],
  approvalLogs: [],
  canApprove: true,
  canWithdraw: false,
  canViewBorrowerLedger: true
};

function setupComponent<T>(component: { setup?: (...args: unknown[]) => unknown }): {
  vm: T;
  stop: () => void;
} {
  const scope = effectScope();
  let exposed: unknown;
  scope.run(() => {
    exposed = component.setup?.({}, { expose: () => undefined });
  });
  return {
    vm: exposed as T,
    stop: () => scope.stop()
  };
}

async function flushPromises() {
  await Promise.resolve();
  await Promise.resolve();
  await nextTick();
  await Promise.resolve();
}

const currentDir = path.dirname(fileURLToPath(import.meta.url));

describe("Outbound loan forms, details, backfill, and write-off pages", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    runtime.params = {};
    runtime.query = {};
    runtime.roles = ["finance_director"];
    runtime.fetchOptions.mockResolvedValue(optionsFixture);
    runtime.fetchDetail.mockResolvedValue(approvalLoanFixture);
    runtime.fetchWriteOffs.mockResolvedValue({ items: [] });
    runtime.fetchWriteOffDetail.mockResolvedValue(writeOffFixture);
    runtime.createLoan.mockResolvedValue(approvalLoanFixture);
    runtime.createBackfill.mockResolvedValue(backfillLoanFixture);
    runtime.actLoanApproval.mockResolvedValue({
      ...approvalLoanFixture,
      status: "approved_pending_disbursement",
      statusLabel: "已批待放款",
      canApprove: false,
      canDisburse: true
    });
    runtime.actWriteOffApproval.mockResolvedValue({
      ...writeOffFixture,
      status: "approved",
      statusLabel: "已通过",
      canApprove: false,
      operatingFactId: "fact-wo-1"
    });
    runtime.downloadFileWithCapability.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("enforces JgActionPageShell, capability file downloads, and zero localStorage password persistence across all created files", () => {
    const files = [
      "OutboundLoanFormPage.vue",
      "OutboundLoanDetailPage.vue",
      "OutboundLoanBackfillFormPage.vue",
      "OutboundLoanBackfillDetailPage.vue",
      "OutboundLoanWriteOffDetailPage.vue",
      "components/OutboundLoanBorrowerSelector.vue",
      "components/OutboundLoanApprovalPanel.vue",
      "components/OutboundLoanDisbursementPanel.vue",
      "components/OutboundLoanWriteOffModal.vue"
    ];

    for (const rel of files) {
      const content = readFileSync(path.join(currentDir, rel), "utf8");
      expect(content, `${rel} must never store passwords in localStorage`).not.toContain(
        "localStorage"
      );
      expect(content, `${rel} must never call raw fetch`).not.toMatch(/\bfetch\s*\(/u);
    }

    for (const pageFile of [
      "OutboundLoanFormPage.vue",
      "OutboundLoanDetailPage.vue",
      "OutboundLoanBackfillFormPage.vue",
      "OutboundLoanBackfillDetailPage.vue",
      "OutboundLoanWriteOffDetailPage.vue"
    ]) {
      const content = readFileSync(path.join(currentDir, pageFile), "utf8");
      expect(content, `${pageFile} must use JgActionPageShell`).toContain("JgActionPageShell");
    }

    for (const detailFile of [
      "OutboundLoanDetailPage.vue",
      "OutboundLoanBackfillDetailPage.vue",
      "OutboundLoanWriteOffDetailPage.vue"
    ]) {
      const content = readFileSync(path.join(currentDir, detailFile), "utf8");
      expect(content, `${detailFile} must use downloadOutboundLoanFileWithCapability`).toContain(
        "downloadOutboundLoanFileWithCapability"
      );
    }
  });

  it("OutboundLoanFormPage validates and submits a new approval outbound loan", async () => {
    const { vm, stop } = setupComponent<{
      form: {
        borrowerKind: string;
        borrowerName: string;
        projectId: string;
        amountYuan: string;
        preferredFundingChannel: string;
        reason: string;
      };
      submitError: Ref<string>;
      approvalFlowSummary: Ref<string>;
      submittedResult: Ref<{ code: string; detailPath: string } | null>;
      submit: () => Promise<void>;
    }>(OutboundLoanFormPage as unknown as { setup: (...args: unknown[]) => unknown });

    await flushPromises();
    expect(vm.approvalFlowSummary.value).toContain("3 岗多人审批");

    vm.form.borrowerKind = "person";
    vm.form.borrowerName = "张三";
    vm.form.projectId = "proj-1";
    vm.form.amountYuan = "50000";
    vm.form.reason = "项目周转借款";
    await nextTick();
    expect(vm.approvalFlowSummary.value).toContain("4 岗多人审批");

    await vm.submit();
    expect(vm.submitError.value).toBe("");
    expect(runtime.createLoan).toHaveBeenCalledWith(
      expect.objectContaining({
        borrowerKind: "person",
        borrowerName: "张三",
        projectId: "proj-1",
        amountYuan: "50000.0000",
        preferredFundingChannel: "company",
        reason: "项目周转借款"
      })
    );
    expect(runtime.replace).not.toHaveBeenCalled();
    expect(vm.submittedResult.value).toMatchObject({
      code: "OL-20261215-001",
      detailPath: "/借款总台账/对外出借/ol-1"
    });
    stop();
  });

  it("OutboundLoanDetailPage loads detail, handles approval action, and uses capability download", async () => {
    runtime.params = { id: "ol-1" };
    const { vm, stop } = setupComponent<{
      detail: Ref<OutboundLoanRecord | null>;
      handleApprovalSubmit: (payload: {
        action: "approve" | "reject" | "withdraw";
        nodeIndex?: number;
        reason: string;
      }) => Promise<void>;
      downloadLoanFile: (file: { id: string; originalName: string; mimeType: string; sizeBytes: number }, reason: string) => Promise<void>;
    }>(OutboundLoanDetailPage as unknown as { setup: (...args: unknown[]) => unknown });

    await flushPromises();
    expect(vm.detail.value?.code).toBe("OL-20261215-001");

    await vm.handleApprovalSubmit({ action: "approve", nodeIndex: 2, reason: "同意" });
    expect(runtime.actLoanApproval).toHaveBeenCalledWith(
      "ol-1",
      expect.objectContaining({
        action: "approve",
        expectedRevision: 1,
        nodeIndex: 2,
        reason: "同意"
      })
    );

    await vm.downloadLoanFile(approvalLoanFixture.evidenceFile!, "测试下载");
    expect(runtime.downloadFileWithCapability).toHaveBeenCalledWith("file-ev-1", {
      downloadReason: "测试下载"
    });
    stop();
  });

  it("OutboundLoanBackfillFormPage enforces 3-state opening date rules and clears confirmation password on submit", async () => {
    const { vm, stop } = setupComponent<{
      form: {
        borrowerKind: string;
        borrowerName: string;
        amountYuan: string;
        disbursedOn: string;
        channelMode: "system" | "external";
        scopeKey: string;
        openingTreatment: string;
        reason: string;
        evidenceReference: string;
        bankFeeYuan: string;
        confirmationPassword: string;
      };
      allocationInputs: Record<string, string>;
      submitError: Ref<string>;
      submittedResult: Ref<{ code: string; detailPath: string } | null>;
      submit: () => Promise<void>;
    }>(OutboundLoanBackfillFormPage as unknown as { setup: (...args: unknown[]) => unknown });

    await flushPromises();
    vm.form.borrowerKind = "person";
    vm.form.borrowerName = "张三";
    vm.form.amountYuan = "50000";
    vm.form.disbursedOn = "2026-12-12";
    vm.form.reason = "历史线下已借出";
    vm.form.evidenceReference = "银行回单 20261212";
    vm.form.bankFeeYuan = "5.00";
    await nextTick();

    // After asOfDate (2026-12-10) -> auto-locks to post_opening_deduct
    expect(vm.form.openingTreatment).toBe("post_opening_deduct");
    vm.allocationInputs["src-1"] = "50000.0000";

    // Missing password must be blocked
    await vm.submit();
    expect(vm.submitError.value).toContain("密码");
    expect(runtime.createBackfill).not.toHaveBeenCalled();

    vm.form.confirmationPassword = "DirectorSecret123!";
    await vm.submit();
    expect(vm.form.confirmationPassword).toBe("");
    expect(runtime.createBackfill).toHaveBeenCalledWith(
      expect.objectContaining({
        amountYuan: "50000.0000",
        openingTreatment: "post_opening_deduct",
        bankFeeCents: "500",
        confirmationPassword: "DirectorSecret123!"
      })
    );
    expect(runtime.replace).not.toHaveBeenCalled();
    expect(vm.submittedResult.value).toMatchObject({
      code: "OLB-20261215-001",
      detailPath: "/借款总台账/补录已出借/ol-bf-1"
    });
    stop();
  });

  it("OutboundLoanBackfillDetailPage gates write-off button strictly for read-only accountant vs finance_director", async () => {
    runtime.params = { id: "ol-bf-1" };
    runtime.fetchDetail.mockResolvedValue(backfillLoanFixture);
    runtime.roles = ["finance_accountant"];

    const readonlyRun = setupComponent<{
      canOpenWriteOffModal: Ref<boolean>;
    }>(OutboundLoanBackfillDetailPage as unknown as { setup: (...args: unknown[]) => unknown });
    await flushPromises();
    expect(readonlyRun.vm.canOpenWriteOffModal.value).toBe(false);
    readonlyRun.stop();

    runtime.roles = ["finance_director"];
    const writerRun = setupComponent<{
      canOpenWriteOffModal: Ref<boolean>;
    }>(OutboundLoanBackfillDetailPage as unknown as { setup: (...args: unknown[]) => unknown });
    await flushPromises();
    expect(writerRun.vm.canOpenWriteOffModal.value).toBe(true);
    writerRun.stop();
  });

  it("OutboundLoanWriteOffDetailPage renders loss attribution and submits parallel approval", async () => {
    runtime.params = { id: "wo-1" };
    const { vm, stop } = setupComponent<{
      detail: Ref<OutboundLoanWriteOffRecord | null>;
      lossAttributionTitle: Ref<string>;
      sourceLoanPath: Ref<string>;
      handleApprovalSubmit: (payload: {
        action: "approve" | "reject" | "withdraw";
        nodeIndex?: number;
        reason: string;
      }) => Promise<void>;
    }>(OutboundLoanWriteOffDetailPage as unknown as { setup: (...args: unknown[]) => unknown });

    await flushPromises();
    expect(vm.detail.value?.code).toBe("OLWO-20261215-001");
    expect(vm.lossAttributionTitle.value).toContain("原出款公司分账");
    expect(vm.sourceLoanPath.value).toBe("/借款总台账/补录已出借/ol-bf-1");

    await vm.handleApprovalSubmit({ action: "approve", nodeIndex: 2, reason: "同意核销" });
    expect(runtime.actWriteOffApproval).toHaveBeenCalledWith(
      "wo-1",
      expect.objectContaining({
        action: "approve",
        nodeIndex: 2,
        reason: "同意核销"
      })
    );
    expect(vm.detail.value?.status).toBe("approved");
    stop();
  });
});
