import { effectScope, reactive } from "vue";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  route: { query: {} as Record<string, string> },
  mounted: [] as Array<() => unknown>,
  fetchProjects: vi.fn()
}));

vi.mock("vue", async (original) => ({
  ...(await original<typeof import("vue")>()),
  onMounted: (fn: () => unknown) => runtime.mounted.push(fn),
  useSSRContext: () => ({ modules: new Set<string>() })
}));
vi.mock("vue-router", async (original) => ({
  ...(await original<typeof import("vue-router")>()),
  useRoute: () => runtime.route,
  onBeforeRouteLeave: () => undefined,
  onBeforeRouteUpdate: () => undefined
}));
vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({ user: reactive({ id: "u-1" }), verifyUnlockPassword: vi.fn() })
}));
vi.mock("../../api/core-flow-read.api", () => ({
  fetchProjects: runtime.fetchProjects,
  saveBlob: vi.fn()
}));

import SignedContractSettlementPage from "./SignedContractSettlementPage.vue";

const page = readFileSync(
  new URL("./SignedContractSettlementPage.vue", import.meta.url),
  "utf8"
);

type Ref<T> = { value: T };
type SignedSettlementBindings = {
  projectId: Ref<string>;
  amount: Ref<string>;
  amountValidationError: Ref<string>;
  expectedYuan: Ref<string>;
  contractKey: Ref<string>;
  switchConfirmVisible: Ref<boolean>;
  switchConfirmMode: Ref<"project" | "contract" | null>;
  auxExpanded: Ref<boolean>;
  settlementCategory: Ref<"progress" | "final">;
  deductionAmountYuan: Ref<string>;
  retentionAmountYuan: Ref<string>;
  auxDetailNote: Ref<string>;
  invoiceSlotDraft: Ref<{ invoiceType: string; invoiceNumber: string; taxRatePercent: string }>;
  changeProject: () => unknown;
  handleContractChange: () => unknown;
  confirmPendingSwitch: () => Promise<void>;
  show: (row: Record<string, unknown>) => void;
  hasUnsavedSettlementDraft: Ref<boolean>;
  isSavedAttachment: (fileId: string) => boolean;
  attachments: Ref<Array<{ fileId: string; originalName: string; mimeType: string }>>;
  selected: Ref<Record<string, unknown> | undefined>;
  overview: Ref<{ canRegister: boolean } | undefined>;
};

function setupPage() {
  const scope = effectScope();
  const bindings = scope.run(() =>
    (
      SignedContractSettlementPage as unknown as {
        setup: (p: object, c: { expose: () => void; emit: () => void }) => SignedSettlementBindings;
      }
    ).setup({}, { expose() {}, emit() {} })
  );
  if (!bindings) throw new Error("setup failed");
  return { bindings, scope };
}

describe("SignedContractSettlementPage UX polish", () => {
  beforeEach(() => {
    runtime.mounted.length = 0;
    runtime.fetchProjects.mockReset();
    runtime.fetchProjects.mockResolvedValue([]);
  });

  it("guides users clearly before a project or contract is selected", () => {
    expect(page).toContain("请先在上方选择「项目」与「合同」");
    expect(page).toContain("请先在上方选择「合同」");
    expect(page).toContain("请选择关联合同以开启「保存草稿 / 提交主管复核」操作按钮");
  });

  it("allows valid negative reversals (<= -0.01) while blocking zero and sub-cent absolute amounts", () => {
    const { bindings, scope } = setupPage();

    bindings.amount.value = "-500.00";
    expect(bindings.amountValidationError.value).toBe("");

    bindings.amount.value = "0.01";
    expect(bindings.amountValidationError.value).toBe("");

    bindings.amount.value = "-0.01";
    expect(bindings.amountValidationError.value).toBe("");

    bindings.amount.value = "0";
    expect(bindings.amountValidationError.value).toContain("不能为 0 元");

    bindings.amount.value = "0.0049";
    expect(bindings.amountValidationError.value).toContain("绝对值不能小于 0.01 元");

    bindings.amount.value = "-0.0049";
    expect(bindings.amountValidationError.value).toContain("绝对值不能小于 0.01 元");

    scope.stop();
  });

  it("never throws on oversized or malformed amounts and surfaces field-level validation error", () => {
    const { bindings, scope } = setupPage();

    expect(() => {
      bindings.amount.value = "999999999999999999999";
      return bindings.amountValidationError.value;
    }).not.toThrow();
    expect(bindings.amountValidationError.value).toContain("超出可保存范围");
    expect(bindings.expectedYuan.value).toBe("");

    expect(() => {
      bindings.amount.value = "abc";
      return bindings.amountValidationError.value;
    }).not.toThrow();
    expect(bindings.amountValidationError.value).not.toBe("");

    scope.stop();
  });

  it("resets auxiliary deduction fields and invoice slot draft when switching records or contracts", async () => {
    const { bindings, scope } = setupPage();

    bindings.contractKey.value = "inside:con-1";
    bindings.handleContractChange();
    bindings.auxExpanded.value = true;
    bindings.settlementCategory.value = "final";
    bindings.deductionAmountYuan.value = "500";
    bindings.retentionAmountYuan.value = "1000";
    bindings.auxDetailNote.value = "扣款备注A";
    bindings.invoiceSlotDraft.value = {
      ...bindings.invoiceSlotDraft.value,
      invoiceType: "vat_special",
      invoiceNumber: "INV-001",
      taxRatePercent: "9"
    };

    bindings.show({
      id: "s-2",
      contractKind: "inside",
      contractId: "con-2",
      number: "JS-002",
      amountYuan: "2000.00",
      state: "draft",
      attachments: [],
      canUpdate: true,
      canReview: false,
      canReadAttachments: false
    });

    expect(bindings.auxExpanded.value).toBe(false);
    expect(bindings.settlementCategory.value).toBe("progress");
    expect(bindings.deductionAmountYuan.value).toBe("");
    expect(bindings.retentionAmountYuan.value).toBe("");
    expect(bindings.auxDetailNote.value).toBe("");
    expect(bindings.invoiceSlotDraft.value.invoiceNumber).toBe("");
    expect(bindings.invoiceSlotDraft.value.taxRatePercent).toBe("");

    bindings.deductionAmountYuan.value = "300";
    bindings.invoiceSlotDraft.value = {
      ...bindings.invoiceSlotDraft.value,
      invoiceNumber: "INV-002"
    };
    bindings.contractKey.value = "inside:con-3";
    bindings.handleContractChange();
    expect(bindings.switchConfirmVisible.value).toBe(true);
    expect(bindings.switchConfirmMode.value).toBe("contract");
    await bindings.confirmPendingSwitch();

    expect(bindings.deductionAmountYuan.value).toBe("");
    expect(bindings.invoiceSlotDraft.value.invoiceNumber).toBe("");

    scope.stop();
  });

  it("Wave 2: unlocks contract select on editable drafts and confirms same-project contract switch (keeps attachments) & cross-project switch (clears attachments)", async () => {
    expect(page).toContain(':disabled="!projectId || busy || readOnly"');
    expect(page).toContain("跨项目切换将清空原项目已上传附件并重新选择合同，确认切换？");

    const { bindings, scope } = setupPage();
    bindings.projectId.value = "proj-1";
    bindings.show({
      id: "s-draft",
      contractKind: "downstream",
      contractId: "con-1",
      number: "JS-101",
      amountYuan: "5000.00",
      state: "draft",
      revision: 1,
      attachments: [{ fileId: "f-1", originalName: "signed.pdf", mimeType: "application/pdf" }],
      canUpdate: true,
      canReview: false,
      canReadAttachments: true
    });

    // Same-project contract switch keeps attachments after confirmation
    bindings.contractKey.value = "downstream:con-2";
    bindings.handleContractChange();
    expect(bindings.switchConfirmVisible.value).toBe(true);
    expect(bindings.contractKey.value).toBe("downstream:con-1");
    await bindings.confirmPendingSwitch();
    expect(bindings.contractKey.value).toBe("downstream:con-2");
    expect(bindings.attachments.value).toHaveLength(1);

    // Cross-project switch clears attachments and resets contract after confirmation
    bindings.projectId.value = "proj-2";
    bindings.changeProject();
    expect(bindings.switchConfirmVisible.value).toBe(true);
    expect(bindings.switchConfirmMode.value).toBe("project");
    expect(bindings.projectId.value).toBe("proj-1");
    await bindings.confirmPendingSwitch();
    expect(bindings.projectId.value).toBe("proj-2");
    expect(bindings.contractKey.value).toBe("");
    expect(bindings.attachments.value).toEqual([]);
    expect(bindings.selected.value?.id).toBe("s-draft");

    scope.stop();
  });

  it("provides collapsible category/deduction/retention calculation and lightweight invoice slot card", () => {
    expect(page).toContain("结算分类与扣款/质保金本机试算（仅本地复制，不入库）");
    expect(page).toContain("进度结算");
    expect(page).toContain("完工结算");
    expect(page).toContain("扣款金额（元，选填）");
    expect(page).toContain("质保金扣留（元，选填）");
    expect(page).toContain("不影响已签结算原本的必填要求。");
    expect(page).toContain("taxRatePercent: \"\"");
    expect(page).toContain("<JgInvoiceSlotCard");
  });

  it("avoids duplicate reject reason errors and stale info alerts alongside errors", () => {
    expect(page).toContain(
      "reviewDialogDecision === 'confirm' && Boolean(selected?.selfReview) && !reason.trim()"
    );
    expect(page).toContain("rejectDialogReasonError");
    expect(page).toMatch(/catch \(failure\) \{\s*notice\.value = "";/u);
    expect(page).toContain("formatYuanDisplay(amount.value.trim() || row.amountYuan || \"0.00\")");
  });

  it("handles missing attachments safely without crashing or marking a withdrawn draft dirty", () => {
    const { bindings, scope } = setupPage();
    bindings.overview.value = { canRegister: true };
    bindings.attachments.value = [
      { fileId: "file-1", originalName: "signed.pdf", mimeType: "application/pdf" }
    ];
    bindings.selected.value = {
      id: "s-1",
      contractKind: "downstream",
      contractId: "con-1",
      number: "JS-001",
      amountYuan: "1000.0000",
      state: "draft",
      revision: 2,
      canUpdate: true,
      canReview: false
    };

    expect(() => bindings.isSavedAttachment("file-1")).not.toThrow();
    expect(bindings.isSavedAttachment("file-1")).toBe(false);
    expect(() => bindings.show({
      id: "s-2",
      contractKind: "downstream",
      contractId: "con-2",
      number: "JS-002",
      amountYuan: "2000.0000",
      state: "draft",
      revision: 1,
      canUpdate: true,
      canReview: false
    })).not.toThrow();
    expect(bindings.attachments.value).toEqual([]);
    expect(bindings.hasUnsavedSettlementDraft.value).toBe(false);

    expect(page).toContain("withdrawn.attachments ?? previous.attachments ?? []");
    expect(page).toContain("withdrawn.canReadAttachments ?? previous.canReadAttachments ?? false");

    scope.stop();
  });
});
