import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { effectScope, reactive } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SettlementDetailPage from "./SettlementDetailPage.vue";

const runtime = vi.hoisted(() => ({
  fetchDetail: vi.fn(),
  fetchCapability: vi.fn(),
  confirmArchive: vi.fn(),
  regenerateSignedDocument: vi.fn(),
  notifyActionCompleted: vi.fn().mockResolvedValue(undefined),
  handleActionErrorAndCheckStolen: vi.fn().mockResolvedValue({
    handledAsStolen: false,
    errorMessage: "操作失败"
  }),
  route: {
    params: { settlementId: "settlement-1" },
    query: {} as Record<string, string>,
    fullPath: "/结算管理/settlement-1?approvalQueue=1"
  }
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onMounted: () => undefined,
    onBeforeUnmount: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRoute: () => runtime.route,
    useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() })
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: {
      id: "user-director-1",
      name: "合同主管",
      roleKeys: ["contract_director"],
      globalRoleKeys: ["contract_director"]
    }
  })
}));

vi.mock("../../stores/continuous-approval.store", () => ({
  useContinuousApprovalStore: () => ({
    notifyActionCompleted: runtime.notifyActionCompleted,
    handleActionErrorAndCheckStolen: runtime.handleActionErrorAndCheckStolen
  })
}));

vi.mock("../../api/core-flow-read.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/core-flow-read.api")>();
  return {
    ...original,
    fetchSettlementDetail: runtime.fetchDetail,
    fetchSettlementActionCapability: runtime.fetchCapability,
    confirmSettlementArchive: runtime.confirmArchive,
    regenerateSettlementSignedDocument: runtime.regenerateSignedDocument
  };
});

runtime.route = reactive(runtime.route);

function readPage(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

function makeSettlementDetail() {
  return {
    id: "settlement-1",
    settlementId: "settlement-1",
    settlementNo: "JS-2026-001",
    businessCode: "JS-2026-001",
    title: "JS-2026-001 · 示范项目结算",
    status: "pending_archive_confirm",
    lifecycleUpdatedAt: "2026-12-25T08:00:00.000Z",
    approvalTimeline: [],
    archiveFiles: [
      {
        archiveRecordId: "arch-1",
        fileId: "file-1",
        fileName: "signed-settlement.pdf",
        canDownload: true
      }
    ],
    availableActions: [
      { key: "confirm_archive", label: "确认归档", enabled: true }
    ]
  };
}

describe("SettlementDetailPage continuous approval regression", () => {
  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
    runtime.route.params.settlementId = "settlement-1";
    runtime.fetchDetail.mockReset();
    runtime.fetchCapability.mockReset();
    runtime.confirmArchive.mockReset();
    runtime.regenerateSignedDocument.mockReset();
    runtime.notifyActionCompleted.mockReset();
    runtime.notifyActionCompleted.mockResolvedValue(undefined);
    runtime.handleActionErrorAndCheckStolen.mockReset();
    runtime.handleActionErrorAndCheckStolen.mockResolvedValue({
      handledAsStolen: false,
      errorMessage: "操作失败"
    });

    runtime.fetchDetail.mockResolvedValue(makeSettlementDetail());
    runtime.fetchCapability.mockResolvedValue({
      settlementId: "settlement-1",
      availableActions: ["confirm_archive"]
    });
    runtime.confirmArchive.mockResolvedValue({ ok: true });
    runtime.regenerateSignedDocument.mockResolvedValue({ ok: true });
  });

  it("does NOT notify continuous approval on generationRegeneration while still incrementing progressRefreshCounter", async () => {
    const pageComponent = SettlementDetailPage as {
      setup?: (...args: unknown[]) => Record<string, unknown>;
    };
    const scope = effectScope();
    try {
      const bindings = scope.run(() =>
        pageComponent.setup!(
          {},
          { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
        )
      ) as {
        settlementDetail: { value: unknown };
        progressRefreshCounter: { value: number };
        sensitiveAction: { visible: boolean; kind: string | null; error: string };
        executeSensitiveAction: (values: { reason: string; password: string }) => Promise<void>;
      };

      bindings.settlementDetail.value = makeSettlementDetail();
      bindings.sensitiveAction.visible = true;
      bindings.sensitiveAction.kind = "generationRegeneration";

      await bindings.executeSensitiveAction({
        reason: "PDF 印章排版错位重生成",
        password: "Password123!"
      });

      expect(runtime.regenerateSignedDocument).toHaveBeenCalledTimes(1);
      expect(runtime.fetchDetail).toHaveBeenCalledTimes(1);
      expect(bindings.progressRefreshCounter.value).toBe(1);
      expect(runtime.notifyActionCompleted).not.toHaveBeenCalled();
    } finally {
      scope.stop();
    }
  });

  it("notifies continuous approval AFTER reloadSettlementDetail on archiveConfirm", async () => {
    const pageComponent = SettlementDetailPage as {
      setup?: (...args: unknown[]) => Record<string, unknown>;
    };
    const scope = effectScope();
    try {
      const bindings = scope.run(() =>
        pageComponent.setup!(
          {},
          { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
        )
      ) as {
        settlementDetail: { value: unknown };
        settlementArchiveForm: { archiveFileId: string };
        progressRefreshCounter: { value: number };
        sensitiveAction: { visible: boolean; kind: string | null; error: string };
        executeSensitiveAction: (values: { reason: string; password: string }) => Promise<void>;
      };

      bindings.settlementDetail.value = makeSettlementDetail();
      bindings.settlementArchiveForm.archiveFileId = "arch-1";
      bindings.sensitiveAction.visible = true;
      bindings.sensitiveAction.kind = "archiveConfirm";

      await bindings.executeSensitiveAction({
        reason: "",
        password: "Password123!"
      });

      expect(runtime.confirmArchive).toHaveBeenCalledTimes(1);
      expect(runtime.fetchDetail).toHaveBeenCalledTimes(1);
      expect(bindings.progressRefreshCounter.value).toBe(1);
      expect(runtime.notifyActionCompleted).toHaveBeenCalledTimes(1);
      expect(runtime.notifyActionCompleted).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "confirm_archive",
          businessType: "settlement",
          businessId: "settlement-1"
        }),
        { userId: "user-director-1" }
      );
      expect(runtime.fetchDetail.mock.invocationCallOrder[0]!).toBeLessThan(
        runtime.notifyActionCompleted.mock.invocationCallOrder[0]!
      );
    } finally {
      scope.stop();
    }
  });
});

describe("Wave 2 A-group 12 core detail pages continuous approval invariants", () => {
  const aGroupPages = [
    "../contracts/ContractDetailPage.vue",
    "../contracts/ExternalContractDetailPage.vue",
    "./SettlementDetailPage.vue",
    "../payments/PaymentDetailPage.vue",
    "../payment-plans/PaymentPlanDetailPage.vue",
    "../expense-claims/ExpenseClaimDetailPage.vue",
    "../general-procurement/GeneralProcurementDetailPage.vue",
    "../spot-procurement/SpotProcurementDetailPage.vue",
    "../spot-procurement/SpotProcurementPaymentDetailPage.vue",
    "../projects/ProjectExpenseApprovalDetailPage.vue",
    "../temporary-contract-advances/TemporaryContractAdvanceDetailPage.vue",
    "../contracts/ContractTakeoverPage.vue"
  ];

  it("removes legacy <JgContinuousApprovalBar> from all 12 core pages and wires global store completion & stolen-error check", () => {
    for (const relPath of aGroupPages) {
      const source = readPage(relPath);
      expect(source, relPath).not.toContain("<JgContinuousApprovalBar");
      expect(source, relPath).toContain("useContinuousApprovalStore");
      expect(source, relPath).toContain("notifyActionCompleted");
      expect(source, relPath).toContain("handleActionErrorAndCheckStolen");
    }
  });

  it("preserves independent progressRefreshCounter on SettlementDetailPage and PaymentDetailPage", () => {
    const settlement = readPage("./SettlementDetailPage.vue");
    expect(settlement).toContain("const progressRefreshCounter = ref(0);");
    expect(settlement).toContain(":${progressRefreshCounter}");
    expect(settlement).toContain("top: calc(76px + var(--jg-layout-continuous-bar-offset, 0px));");

    const payment = readPage("../payments/PaymentDetailPage.vue");
    expect(payment).toContain("const progressRefreshCounter = ref(0);");
    expect(payment).toContain(":${progressRefreshCounter}");
    expect(payment).toContain("@correction-reviewed=\"handlePaymentCorrectionReviewed\"");
  });

  it("protects sticky offsets, query preservation, inline panel keys, and leave-guard cooperation across pages", () => {
    const contract = readPage("../contracts/ContractDetailPage.vue");
    expect(contract).toContain("top: calc(76px + var(--jg-layout-continuous-bar-offset, 0px));");
    expect(contract).toContain("onContractSubcomponentReviewed");
    expect(contract).toContain("discardChanges:");

    const takeover = readPage("../contracts/ContractTakeoverPage.vue");
    expect(takeover).toContain(
      "top: calc(var(--jg-layout-header-height) + var(--jg-layout-continuous-bar-offset, 0px));"
    );
    expect(takeover).not.toContain("router.replace({ path: route.path, query: {} })");
    expect(takeover).toContain("delete nextQuery.takeoverId;");

    const plan = readPage("../payment-plans/PaymentPlanDetailPage.vue");
    expect(plan).toContain(':key="planId"');
    expect(plan).toContain(':reset-key="inlineApprovalResetKey"');
    expect(plan).toContain(
      '`${planId.value}:${plan.value?.currentApprovalInstanceId ?? ""}:${headerCurrentNode.value}:${refreshCounter.value}`'
    );

    const spot = readPage("../spot-procurement/SpotProcurementDetailPage.vue");
    expect(spot).toContain("confirm_abnormal_termination");
    expect(spot).toContain('activeTab.value = "overview";');
    expect(spot).toContain("registerApprovalDraftHandler");

    const expense = readPage("../expense-claims/ExpenseClaimDetailPage.vue");
    expect(expense).toContain("registerApprovalDraftHandler");
    expect(expense).toContain('tab.value = "business";');

    const advance = readPage(
      "../temporary-contract-advances/TemporaryContractAdvanceDetailPage.vue"
    );
    expect(advance).toContain("temporary_contract_advance_expense_conversion");
    expect(advance).toContain("resetTemporaryAdvanceTransientState");
    expect(advance).toContain("discardChanges:");
  });
});
