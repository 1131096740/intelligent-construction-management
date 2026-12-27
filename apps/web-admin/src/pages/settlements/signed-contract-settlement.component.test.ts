import { effectScope, nextTick, reactive } from "vue";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  route: { query: {} as Record<string, string> },
  mounted: [] as Array<() => unknown>,
  fetchProjects: vi.fn(),
  saveSignedSettlement: vi.fn(),
  fetchSignedSettlements: vi.fn()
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
vi.mock("../../api/signed-contract-settlement.api", async (original) => ({
  ...(await original<typeof import("../../api/signed-contract-settlement.api")>()),
  saveSignedSettlement: runtime.saveSignedSettlement,
  fetchSignedSettlements: runtime.fetchSignedSettlements
}));

import SignedContractSettlementPage from "./SignedContractSettlementPage.vue";

const page = readFileSync(
  new URL("./SignedContractSettlementPage.vue", import.meta.url),
  "utf8"
);

type Ref<T> = { value: T };
type SignedSettlementBindings = {
  projectId: Ref<string>;
  contracts: Ref<Array<{ kind: "downstream" | "outside_fact" | "upward"; id: string; label: string; relationship: "inside" | "outside" | "upward" }>>;
  number: Ref<string>;
  amount: Ref<string>;
  amountValidationError: Ref<string>;
  accountingValidationError: Ref<string>;
  formValidationError: Ref<string>;
  computedNetFormulaDisplay: Ref<string>;
  computedPayableDisplay: Ref<string>;
  expectedYuan: Ref<string>;
  contractKey: Ref<string>;
  switchConfirmVisible: Ref<boolean>;
  switchConfirmMode: Ref<"project" | "contract" | null>;
  auxExpanded: Ref<boolean>;
  settlementCategory: Ref<"progress" | "final">;
  grossAmountYuan: Ref<string>;
  deductionAmountYuan: Ref<string>;
  retentionAmountYuan: Ref<string>;
  auxDetailNote: Ref<string>;
  invoiceSlotDraft: Ref<{ invoiceType: string; invoiceNumber: string; taxRatePercent: string }>;
  changeProject: () => unknown;
  handleContractChange: () => unknown;
  confirmPendingSwitch: () => Promise<void>;
  save: (submit: boolean) => Promise<void>;
  show: (row: Record<string, unknown>) => void;
  formatSettlementRecordSummary: (row: Record<string, unknown>) => string;
  hasUnsavedSettlementDraft: Ref<boolean>;
  isSavedAttachment: (fileId: string) => boolean;
  attachments: Ref<Array<{ fileId: string; originalName: string; mimeType: string }>>;
  selected: Ref<Record<string, unknown> | undefined>;
  overview: Ref<{ canRegister: boolean; confirmedYuan?: string; retentionWithheldYuan?: string; payableYuan?: string } | undefined>;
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
    runtime.saveSignedSettlement.mockReset();
    runtime.fetchSignedSettlements.mockReset();
    runtime.fetchSignedSettlements.mockResolvedValue([]);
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

  it("persists category/gross/deduction/retention/accountingNote formally and removes local-only disclaimer", async () => {
    expect(page).not.toContain("仅本地复制，不入库");
    expect(page).toContain("结算分类、扣款与质保金扣留（随结算单正式入库）");
    expect(page).toContain("进度结算");
    expect(page).toContain("最终结算");
    expect(page).toContain("送审/扣前金额（元，选填）");
    expect(page).toContain("扣款金额（元，选填）");
    expect(page).toContain("质保金扣留（元，选填）");
    expect(page).toContain("<JgInvoiceSlotCard");

    const { bindings, scope } = setupPage();
    bindings.projectId.value = "proj-1";
    bindings.contracts.value = [
      { kind: "downstream", id: "con-1", label: "HT-001", relationship: "inside" },
      { kind: "upward", id: "con-up", label: "HT-UP-001", relationship: "upward" }
    ];
    bindings.contractKey.value = "downstream:con-1";
    bindings.overview.value = { canRegister: true, confirmedYuan: "1000.0000" };
    bindings.number.value = "JS-2026-09";
    bindings.settlementCategory.value = "final";
    // Exact BigInt decimal calculation: 10000.1234 - 500.0234 = 9500.1000; 9500.1000 - 475.0050 = 9025.0950
    bindings.grossAmountYuan.value = "10000.1234";
    bindings.deductionAmountYuan.value = "500.0234";
    await Promise.resolve();
    expect(bindings.amount.value).toBe("9500.10");
    bindings.retentionAmountYuan.value = "475.0050";
    bindings.auxDetailNote.value = "5% 质保金扣留";

    expect(bindings.formValidationError.value).toBe("");
    expect(bindings.computedNetFormulaDisplay.value).toContain("¥10,000.1234");
    expect(bindings.computedPayableDisplay.value).toBe("¥9,025.0950");

    runtime.saveSignedSettlement.mockResolvedValueOnce({
      id: "s-saved",
      contractKind: "downstream",
      contractId: "con-1",
      number: "JS-2026-09",
      amountYuan: "9500.1000",
      settlementCategory: "final",
      grossAmountYuan: "10000.1234",
      deductionAmountYuan: "500.0234",
      retentionWithheldYuan: "475.0050",
      retentionReleasedYuan: "0.0000",
      payableAmountYuan: "9025.0950",
      accountingNote: "5% 质保金扣留",
      state: "draft",
      revision: 1,
      reviewReason: null,
      attachments: [],
      canUpdate: true,
      canReview: false,
      canReadAttachments: true,
      selfReview: true
    });

    await bindings.save(false);
    expect(runtime.saveSignedSettlement).toHaveBeenCalledWith(
      "proj-1",
      expect.objectContaining({
        contractKind: "downstream",
        contractId: "con-1",
        number: "JS-2026-09",
        amountYuan: "9500.10",
        settlementCategory: "final",
        grossAmountYuan: "10000.1234",
        deductionAmountYuan: "500.0234",
        retentionWithheldYuan: "475.0050",
        accountingNote: "5% 质保金扣留"
      }),
      undefined
    );

    // Draft echo restores saved accounting fields and expands the section
    expect(bindings.auxExpanded.value).toBe(true);
    expect(bindings.settlementCategory.value).toBe("final");
    expect(bindings.grossAmountYuan.value).toBe("10000.1234");
    expect(bindings.deductionAmountYuan.value).toBe("500.0234");
    expect(bindings.retentionAmountYuan.value).toBe("475.0050");
    expect(bindings.auxDetailNote.value).toBe("5% 质保金扣留");
    expect(bindings.hasUnsavedSettlementDraft.value).toBe(false);

    // Record summary displays deduction, retention, and payable clearly
    const summary = bindings.formatSettlementRecordSummary(bindings.selected.value!);
    expect(summary).toContain("最终结算");
    expect(summary).toContain("扣款");
    expect(summary).toContain("质保金");
    expect(summary).toContain("应付");

    // Validation: retention > amount is blocked; negative settlement forbids retention
    bindings.retentionAmountYuan.value = "99999.00";
    expect(bindings.accountingValidationError.value).toContain("质保金扣留金额不能大于本期审定金额");

    bindings.grossAmountYuan.value = "";
    bindings.deductionAmountYuan.value = "";
    bindings.retentionAmountYuan.value = "10.00";
    bindings.amount.value = "-50.00";
    expect(bindings.accountingValidationError.value).toContain("负向冲减结算不能填写");

    // Upward contract blocks retention
    bindings.amount.value = "100.00";
    bindings.contractKey.value = "upward:con-up";
    bindings.retentionAmountYuan.value = "10.00";
    expect(bindings.accountingValidationError.value).toContain("对上合同结算不能扣留质保金");

    scope.stop();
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

  it("auto-clears gross/deduction/retention when switching to negative settlement and persists/restores invoice slot fields via accountingNote", async () => {
    const { bindings, scope } = setupPage();
    bindings.projectId.value = "proj-1";
    bindings.contracts.value = [
      { kind: "downstream", id: "con-1", relationship: "inside", label: "HT-1 钢材采购" }
    ];
    bindings.contractKey.value = "downstream:con-1";
    bindings.overview.value = {
      canRegister: true,
      confirmedYuan: "10000.0000"
    };

    // 1) Enter positive settlement with gross/deduction/retention, then switch to negative adjustment
    bindings.grossAmountYuan.value = "1000.00";
    bindings.deductionAmountYuan.value = "100.00";
    bindings.retentionAmountYuan.value = "50.00";
    bindings.amount.value = "900.00";
    await nextTick();

    bindings.amount.value = "-200.00";
    await nextTick();

    // Watcher clears the three positive-only accounting fields so submission is no longer deadlocked
    expect(bindings.grossAmountYuan.value).toBe("");
    expect(bindings.deductionAmountYuan.value).toBe("");
    expect(bindings.retentionAmountYuan.value).toBe("");
    expect(bindings.accountingValidationError.value).toBe("");

    // 2) Fill invoice slot card + accounting note -> save sends serialized invoice info in accountingNote and show() restores it cleanly
    bindings.amount.value = "1200.00";
    await nextTick();
    bindings.auxDetailNote.value = "第 3 期计量备注";
    const invoiceDraftRef = (bindings as unknown as {
      invoiceSlotDraft: Ref<{
        invoiceType: string;
        invoiceNumber: string;
        taxRatePercent: string;
        taxInclusiveAmountYuan: string;
        attachmentNote: string;
      }>;
    }).invoiceSlotDraft;
    invoiceDraftRef.value = {
      invoiceType: "vat_special",
      invoiceNumber: "INV-2026-088",
      taxRatePercent: "9",
      taxInclusiveAmountYuan: "1200.00",
      attachmentNote: "已收电子专票"
    };

    const savedRow = {
      id: "s-inv-1",
      contractKind: "downstream",
      contractId: "con-1",
      number: "JS-INV-01",
      amountYuan: "1200.0000",
      state: "draft",
      revision: 1,
      canUpdate: true,
      canReview: false,
      settlementCategory: "progress",
      grossAmountYuan: null,
      deductionAmountYuan: "0.0000",
      retentionWithheldYuan: "0.0000",
      accountingNote:
        "第 3 期计量备注\n【发票信息】票种：增值税专用发票｜发票号：INV-2026-088｜税率：9%｜含税金额：1200.00｜票据备注：已收电子专票",
      attachments: []
    };
    runtime.saveSignedSettlement.mockResolvedValueOnce(savedRow);
    runtime.fetchSignedSettlements.mockResolvedValueOnce([savedRow]);

    await bindings.save(false);
    expect(runtime.saveSignedSettlement).toHaveBeenCalledWith(
      "proj-1",
      expect.objectContaining({
        accountingNote:
          "第 3 期计量备注\n【发票信息】票种：增值税专用发票｜发票号：INV-2026-088｜税率：9%｜含税金额：1200.00｜票据备注：已收电子专票"
      }),
      undefined
    );

    // After show(savedRow), auxDetailNote and invoiceSlotDraft both hydrate accurately without dirty flag
    expect(bindings.auxDetailNote.value).toBe("第 3 期计量备注");
    expect(invoiceDraftRef.value).toEqual({
      invoiceType: "vat_special",
      invoiceNumber: "INV-2026-088",
      taxRatePercent: "9",
      taxInclusiveAmountYuan: "1200.00",
      attachmentNote: "已收电子专票"
    });
    expect(bindings.hasUnsavedSettlementDraft.value).toBe(false);
    scope.stop();
  });
});
