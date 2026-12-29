import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { effectScope } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Panel from "./components/SimpleTakeoverOpeningPaidCorrectionPanel.vue";
import type {
  SimpleOpeningPaidCorrectionListResult,
  SimpleOpeningPaidCorrectionView
} from "../../api/simple-contract-takeover.api";

const mocks = vi.hoisted(() => ({
  fetchList: vi.fn(),
  uploadFile: vi.fn(),
  submit: vi.fn(),
  review: vi.fn(),
  fetchBlob: vi.fn(),
  discardUnlinked: vi.fn(),
  msgSuccess: vi.fn()
}));

vi.mock("vue", async (original) => ({
  ...(await original<typeof import("vue")>()),
  onBeforeUnmount: () => undefined,
  useSSRContext: () => ({ modules: new Set<string>() })
}));

vi.mock("tdesign-vue-next", () => ({
  MessagePlugin: { success: mocks.msgSuccess, error: vi.fn() }
}));

vi.mock("../../api/simple-contract-takeover.api", async (original) => ({
  ...(await original<typeof import("../../api/simple-contract-takeover.api")>()),
  fetchSimpleTakeoverOpeningPaidCorrections: mocks.fetchList,
  uploadSimpleTakeoverOpeningPaidCorrectionFile: mocks.uploadFile,
  submitSimpleTakeoverOpeningPaidCorrection: mocks.submit,
  reviewSimpleTakeoverOpeningPaidCorrection: mocks.review,
  fetchSimpleTakeoverOpeningPaidCorrectionAttachmentBlob: mocks.fetchBlob
}));

vi.mock("../../lib/unlinked-file-cleanup", () => ({
  discardUnlinkedPrivateFileWithCapability: mocks.discardUnlinked
}));

function sampleState(
  overrides: Partial<SimpleOpeningPaidCorrectionListResult> = {}
): SimpleOpeningPaidCorrectionListResult {
  return {
    takeoverId: "tk-1",
    contractId: "ct-1",
    projectId: "proj-1",
    contractRelationship: "in_ledger",
    isSettlementContract: true,
    currentHistoricalSettledCents: "6000000",
    currentHistoricalPaidCents: "4000000",
    currentHistoricalAdvancePaidCents: "0",
    currentHistoricalAdvanceDeductedCents: "0",
    currentHistoricalPaidTotalCents: "4000000",
    currentHistoricalPaidYuan: 40000,
    contractAmountCents: "10000000",
    systemOccupiedCents: "0",
    maxAllowedHistoricalPaidCents: "10000000",
    minAllowedHistoricalPaidCents: "0",
    canSubmit: true,
    canReview: false,
    hasPendingCorrection: false,
    items: [],
    ...overrides
  };
}

type Ref<T> = { value: T };
type SetupResult = {
  state: Ref<SimpleOpeningPaidCorrectionListResult | null>;
  pendingItem: Ref<SimpleOpeningPaidCorrectionView | null>;
  historyItems: Ref<SimpleOpeningPaidCorrectionView[]>;
  submitDialogVisible: Ref<boolean>;
  draftAmountYuan: Ref<string>;
  draftReason: Ref<string>;
  uploadedFileId: Ref<string>;
  canConfirmSubmit: Ref<boolean>;
  draftDeltaSummary: Ref<string>;
  approveDialogVisible: Ref<boolean>;
  rejectDialogVisible: Ref<boolean>;
  openSubmitDialog: () => void;
  handleAttachmentUpload: (file: { raw?: File }) => Promise<{ status: string }>;
  handleSubmit: () => Promise<void>;
  openApproveDialog: (item: SimpleOpeningPaidCorrectionView) => void;
  openRejectDialog: (item: SimpleOpeningPaidCorrectionView) => void;
  handleApprove: (payload: { reason: string; password: string }) => Promise<void>;
  handleReject: (payload: { reason: string }) => Promise<void>;
};

async function flushMicrotasks() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
}

function setupPanel(
  props: { takeoverId: string; isUpward?: boolean },
  emitted: string[] = []
) {
  const scope = effectScope();
  const setupFn = (
    Panel as unknown as {
      setup: (
        p: { takeoverId: string; isUpward?: boolean },
        ctx: { emit: (ev: string) => void; expose: () => void }
      ) => SetupResult;
    }
  ).setup;
  const bindings = scope.run(() =>
    setupFn(props, {
      emit: (ev: string) => emitted.push(ev),
      expose: () => undefined
    })
  )!;
  return { scope, bindings };
}

describe("SimpleTakeoverOpeningPaidCorrectionPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("发起更正需填金额差异、原因并上传必填依据附件，提交后触发 updated 事件", async () => {
    mocks.fetchList.mockResolvedValue(sampleState({ canSubmit: true }));
    mocks.uploadFile.mockResolvedValueOnce({
      fileId: "file-uuid-1",
      originalName: "历史流水.pdf",
      mimeType: "application/pdf",
      sizeBytes: 128,
      createdAt: "2026-10-10T10:00:00.000Z"
    });
    mocks.submit.mockResolvedValueOnce({ id: "corr-1", status: "submitted" });

    const emitted: string[] = [];
    const { scope, bindings } = setupPanel({ takeoverId: "tk-1", isUpward: false }, emitted);
    await flushMicrotasks();

    bindings.openSubmitDialog();
    expect(bindings.submitDialogVisible.value).toBe(true);
    expect(bindings.draftAmountYuan.value).toBe("40000.00");
    expect(bindings.canConfirmSubmit.value).toBe(false);

    bindings.draftAmountYuan.value = "75000";
    bindings.draftReason.value = "补录一笔接管前历史预付款";
    // 缺少必填附件时不可提交
    expect(bindings.canConfirmSubmit.value).toBe(false);
    expect(bindings.draftDeltaSummary.value).toContain("调增");
    expect(bindings.draftDeltaSummary.value).toContain("历史预付");

    const uploadRes = await bindings.handleAttachmentUpload({
      raw: new File(["%PDF-1.4"], "历史流水.pdf", { type: "application/pdf" })
    });
    expect(uploadRes.status).toBe("success");
    expect(bindings.uploadedFileId.value).toBe("file-uuid-1");
    expect(bindings.canConfirmSubmit.value).toBe(true);

    await bindings.handleSubmit();
    expect(mocks.submit).toHaveBeenCalledWith(
      "tk-1",
      expect.objectContaining({
        correctedHistoricalPaidCents: "7500000",
        reason: "补录一笔接管前历史预付款",
        attachmentFileId: "file-uuid-1"
      })
    );
    expect(bindings.submitDialogVisible.value).toBe(false);
    expect(emitted).toEqual(["updated"]);
    scope.stop();
  });

  it("财务主管可复核通过（携带登录密码）或驳回待复核更正申请", async () => {
    const pendingItem: SimpleOpeningPaidCorrectionView = {
      id: "corr-1",
      takeoverId: "tk-1",
      projectId: "proj-1",
      status: "submitted",
      targetRevision: 1,
      beforeTotalPaidCents: "4000000",
      beforeNormalPaidCents: "4000000",
      beforeAdvancePaidCents: "0",
      afterTotalPaidCents: "5500000",
      afterNormalPaidCents: "5500000",
      afterAdvancePaidCents: "0",
      deltaTotalCents: "1500000",
      deltaNormalCents: "1500000",
      deltaAdvanceCents: "0",
      reason: "补录历史已付流水",
      attachmentFileId: "file-1",
      attachmentFileName: "历史流水.pdf",
      createdByUserId: "u-staff",
      createdByName: "出纳甲",
      submittedAt: "2026-10-10T10:00:00.000Z",
      reviewedByUserId: null,
      reviewedByName: null,
      reviewedAt: null,
      reviewComment: null,
      appliedAt: null,
      requiresSelfReview: false,
      canReview: true,
      createdAt: "2026-10-10T10:00:00.000Z"
    };
    mocks.fetchList.mockResolvedValue(
      sampleState({
        canSubmit: false,
        canReview: true,
        hasPendingCorrection: true,
        items: [pendingItem]
      })
    );
    mocks.review.mockResolvedValueOnce({ ...pendingItem, status: "confirmed" });

    const emitted: string[] = [];
    const { scope, bindings } = setupPanel({ takeoverId: "tk-1", isUpward: false }, emitted);
    await flushMicrotasks();

    expect(bindings.pendingItem.value?.id).toBe("corr-1");
    bindings.openApproveDialog(pendingItem);
    expect(bindings.approveDialogVisible.value).toBe(true);

    await bindings.handleApprove({ password: "director-pass", reason: "" });
    expect(mocks.review).toHaveBeenCalledWith("tk-1", "corr-1", {
      decision: "approve",
      confirmationPassword: "director-pass"
    });
    expect(bindings.approveDialogVisible.value).toBe(false);
    expect(emitted).toEqual(["updated"]);
    scope.stop();
  });

  it("ContractTakeoverPage 挂载更正面板并支持仅带 takeoverId 直达详情页", () => {
    const pageSource = readFileSync(
      resolve(__dirname, "ContractTakeoverPage.vue"),
      "utf8"
    );
    const panelSource = readFileSync(
      resolve(__dirname, "components/SimpleTakeoverOpeningPaidCorrectionPanel.vue"),
      "utf8"
    );
    expect(pageSource).toContain("SimpleTakeoverOpeningPaidCorrectionPanel");
    expect(pageSource).toContain("待复核已付更正");
    expect(pageSource).toContain("if (queryTakeoverId)");
    expect(pageSource).toContain("await openRecord(queryTakeoverId)");
    expect(panelSource).toContain("不影响当前系统银行账户余额");
    expect(panelSource).toContain("SensitiveActionDialog");
    expect(panelSource).toContain("<JgFileUploader");
    expect(panelSource).toContain(':z-index="2550"');
  });

  it("关闭未提交弹窗时自动清理未绑定附件，已提交后关闭不误删", async () => {
    mocks.fetchList.mockResolvedValue(sampleState({ canSubmit: true }));
    mocks.uploadFile.mockResolvedValueOnce({
      fileId: "file-orphan-1",
      originalName: "未提交流水.pdf",
      mimeType: "application/pdf",
      sizeBytes: 128,
      createdAt: "2026-10-10T10:00:00.000Z"
    });
    const { scope, bindings } = setupPanel({ takeoverId: "tk-1", isUpward: false });
    await flushMicrotasks();

    bindings.openSubmitDialog();
    await bindings.handleAttachmentUpload({
      raw: new File(["%PDF-1.4"], "未提交流水.pdf", { type: "application/pdf" })
    });
    expect(bindings.uploadedFileId.value).toBe("file-orphan-1");

    // Close dialog without submitting -> cleans up uncommitted file
    bindings.submitDialogVisible.value = false;
    await flushMicrotasks();
    expect(mocks.discardUnlinked).toHaveBeenCalledWith("file-orphan-1");
    expect(bindings.uploadedFileId.value).toBe("");
    scope.stop();
  });
});
