import { effectScope, nextTick, reactive } from "vue";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UserFormDraftDetail } from "../../api/user-form-draft.api";

const runtime = vi.hoisted(() => ({
  route: {
    path: "/待补合同暂付款",
    query: {} as Record<string, string>,
    hash: ""
  },
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  mounted: [] as Array<() => unknown>,
  fetchTemporaryContractAdvances: vi.fn(),
  fetchTemporaryContractAdvanceCreateOptions: vi.fn(),
  createTemporaryContractAdvance: vi.fn(),
  uploadTemporaryContractAdvanceAttachment: vi.fn(),
  listBusinessParties: vi.fn(),
  fetchUserFormDraft: vi.fn(),
  createUserFormDraft: vi.fn(),
  updateUserFormDraft: vi.fn(),
  deleteUserFormDraft: vi.fn(),
  listUserFormDrafts: vi.fn()
}));

vi.mock("vue", async (original) => ({
  ...(await original<typeof import("vue")>()),
  onMounted: (fn: () => unknown) => runtime.mounted.push(fn),
  onBeforeUnmount: () => undefined,
  useSSRContext: () => ({ modules: new Set<string>() })
}));

vi.mock("vue-router", async (original) => ({
  ...(await original<typeof import("vue-router")>()),
  useRoute: () => runtime.route,
  useRouter: () => ({
    push: runtime.routerPush,
    replace: runtime.routerReplace
  }),
  onBeforeRouteLeave: () => undefined,
  onBeforeRouteUpdate: () => undefined
}));

vi.mock("../../api/temporary-contract-advance.api", () => ({
  fetchTemporaryContractAdvances: runtime.fetchTemporaryContractAdvances,
  fetchTemporaryContractAdvanceCreateOptions: runtime.fetchTemporaryContractAdvanceCreateOptions,
  createTemporaryContractAdvance: runtime.createTemporaryContractAdvance,
  uploadTemporaryContractAdvanceAttachment: runtime.uploadTemporaryContractAdvanceAttachment
}));

vi.mock("../../api/contract-workbench.api", () => ({
  listBusinessParties: runtime.listBusinessParties
}));

vi.mock("../../api/user-form-draft.api", async (original) => ({
  ...(await original<typeof import("../../api/user-form-draft.api")>()),
  fetchUserFormDraft: runtime.fetchUserFormDraft,
  createUserFormDraft: runtime.createUserFormDraft,
  updateUserFormDraft: runtime.updateUserFormDraft,
  deleteUserFormDraft: runtime.deleteUserFormDraft,
  listUserFormDrafts: runtime.listUserFormDrafts
}));

import TemporaryContractAdvanceListPage from "./TemporaryContractAdvanceListPage.vue";

interface AdvanceListBindings {
  createDialogVisible: { value: boolean };
  formProjectId: { value: string };
  formPayerCompanyId: { value: string };
  formPartyId: { value: string };
  formPayeeName: { value: string };
  formSummary: { value: string };
  formUrgencyReason: { value: string };
  formExpectedSignDate: { value: string };
  formAmountYuan: { value: string };
  uploadedAttachments: { value: Array<{ id: string; originalName: string; sizeBytes: number }> };
  draftRecheckWarnings: { value: string[] };
  formDraft: {
    draftId: { value: string | null };
    leaveDialogVisible: { value: boolean };
    saveDraft: () => Promise<UserFormDraftDetail | null>;
    confirmDiscardAndLeave: () => void;
    cancelLeave: () => void;
  };
  openCreateDrawer: () => Promise<void>;
  requestCloseCreateDrawer: () => Promise<void>;
  submitCreate: () => Promise<void>;
  tablePrefs: {
    sort: { value: { key: string; direction: "asc" | "desc" } | null };
    onSortChange: (sort: { sortBy: string; descending: boolean } | undefined) => void;
  };
  handleTableSortChange: (sort: { sortBy: string; descending: boolean } | undefined) => void;
}

function setupAdvancePage() {
  const scope = effectScope();
  const bindings = scope.run(() =>
    (
      TemporaryContractAdvanceListPage as unknown as {
        setup: (props: object, ctx: { expose: () => void; emit: () => void }) => AdvanceListBindings;
      }
    ).setup({}, { expose() {}, emit() {} })
  );
  if (!bindings) throw new Error("Failed to setup TemporaryContractAdvanceListPage");
  return { bindings, scope };
}

describe("TemporaryContractAdvanceListPage unified draft integration", () => {
  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
    runtime.route = reactive({
      path: "/待补合同暂付款",
      query: {},
      hash: ""
    });
    runtime.mounted.length = 0;
    runtime.routerPush.mockReset();
    runtime.routerReplace.mockReset();
    runtime.fetchTemporaryContractAdvances.mockReset();
    runtime.fetchTemporaryContractAdvanceCreateOptions.mockReset();
    runtime.createTemporaryContractAdvance.mockReset();
    runtime.uploadTemporaryContractAdvanceAttachment.mockReset();
    runtime.listBusinessParties.mockReset();
    runtime.fetchUserFormDraft.mockReset();
    runtime.createUserFormDraft.mockReset();
    runtime.updateUserFormDraft.mockReset();
    runtime.deleteUserFormDraft.mockReset();
    runtime.listUserFormDrafts.mockReset();
    runtime.listUserFormDrafts.mockResolvedValue({
      items: [],
      availableActions: ["create_draft", "update_draft", "delete_draft"]
    });

    runtime.fetchTemporaryContractAdvances.mockResolvedValue({
      summary: {
        totalCount: 0,
        pendingApprovalCount: 0,
        pendingPaymentCount: 0,
        openUnsettledCount: 0,
        overdueCount: 0,
        closedCount: 0,
        openBalanceTotalCents: "0",
        overdueBalanceTotalCents: "0"
      },
      items: []
    });
    runtime.fetchTemporaryContractAdvanceCreateOptions.mockResolvedValue({
      projects: [
        {
          id: "proj-1",
          code: "P001",
          name: "贵阳示范项目",
          canCreate: true,
          participatingCompanies: [
            { companyEntityId: "comp-1", name: "贵州建工一公司" },
            { companyEntityId: "comp-2", name: "贵州建工二公司" }
          ]
        }
      ]
    });
    runtime.listBusinessParties.mockResolvedValue([
      {
        id: "party-1",
        name: "贵州钢材供应有限公司",
        status: "active",
        unifiedSocialCreditCode: "91520100MA000001XX"
      }
    ]);
  });

  it("opens create dialog from route ?draftId, preserves attachment slot files, and flags stale party/date", async () => {
    runtime.route.query = { draftId: "draft-adv-1" };
    runtime.fetchUserFormDraft.mockResolvedValue({
      id: "draft-adv-1",
      formKey: "temporary_contract_advance",
      schemaVersion: 1,
      revision: 3,
      title: "贵阳示范项目 · 临时钢材供应商",
      amountText: "¥15,000.00",
      projectId: "proj-1",
      scopeKey: null,
      attachmentCount: 1,
      createdAt: "2026-12-10T08:00:00.000Z",
      updatedAt: "2026-12-10T09:00:00.000Z",
      payload: {
        projectId: "proj-1",
        payerCompanyId: "comp-2",
        partyId: "party-inactive",
        payeeName: "临时钢材供应商",
        payeeCreditCode: "",
        payeeBankName: "建设银行",
        payeeBankAccount: "62220001",
        expectedContractSummary: "3#楼抢工钢筋采购",
        urgencyReason: "工期紧迫先行备料",
        expectedSignDate: "2020-01-01",
        requestedAmountYuan: "15000.00"
      },
      attachments: [
        {
          id: "att-row-1",
          slotKey: "attachment",
          fileId: "file-quote-1",
          originalName: "钢筋报价单.pdf",
          sizeBytes: 20480,
          mimeType: "application/pdf",
          createdAt: "2026-12-10T08:30:00.000Z"
        }
      ]
    });

    const { bindings, scope } = setupAdvancePage();
    for (const hook of runtime.mounted) {
      await hook();
    }

    expect(bindings.createDialogVisible.value).toBe(true);
    expect(bindings.formProjectId.value).toBe("proj-1");
    expect(bindings.formPayerCompanyId.value).toBe("comp-2");
    expect(bindings.formPartyId.value).toBe("");
    expect(bindings.formPayeeName.value).toBe("临时钢材供应商");
    expect(bindings.uploadedAttachments.value).toEqual([
      { id: "file-quote-1", originalName: "钢筋报价单.pdf", sizeBytes: 20480 }
    ]);
    expect(bindings.draftRecheckWarnings.value.join("；")).toContain("草稿原选合作单位档案已停用或不存在");
    expect(bindings.draftRecheckWarnings.value.join("；")).toContain("预计补签合同日期早于今天");

    scope.stop();
  });

  it("guards closing the create dialog with unsaved edits and resets state after discard", async () => {
    const { bindings, scope } = setupAdvancePage();
    for (const hook of runtime.mounted) {
      await hook();
    }

    await bindings.openCreateDrawer();
    bindings.formPayeeName.value = "测试收款方";
    bindings.formAmountYuan.value = "8800.00";

    const closeAttempt = bindings.requestCloseCreateDrawer();
    expect(bindings.formDraft.leaveDialogVisible.value).toBe(true);
    expect(bindings.createDialogVisible.value).toBe(true);

    bindings.formDraft.cancelLeave();
    await closeAttempt;
    expect(bindings.createDialogVisible.value).toBe(true);

    const discardAttempt = bindings.requestCloseCreateDrawer();
    expect(bindings.formDraft.leaveDialogVisible.value).toBe(true);
    bindings.formDraft.confirmDiscardAndLeave();
    await discardAttempt;
    expect(bindings.createDialogVisible.value).toBe(false);

    scope.stop();
  });

  it("saves attachment slot and consumes draft after formal submission succeeds", async () => {
    runtime.createUserFormDraft.mockResolvedValue({
      id: "draft-adv-new",
      formKey: "temporary_contract_advance",
      schemaVersion: 1,
      revision: 1,
      title: "贵阳示范项目 · 贵州钢材供应有限公司",
      amountText: "¥12,000.00",
      projectId: "proj-1",
      scopeKey: null,
      attachmentCount: 1,
      createdAt: "2026-12-11T08:00:00.000Z",
      updatedAt: "2026-12-11T08:00:00.000Z",
      payload: {},
      attachments: []
    });
    runtime.createTemporaryContractAdvance.mockResolvedValue({ id: "adv-created-1" });
    runtime.deleteUserFormDraft.mockResolvedValue({ deleted: true, id: "draft-adv-new" });

    const { bindings, scope } = setupAdvancePage();
    for (const hook of runtime.mounted) {
      await hook();
    }

    await bindings.openCreateDrawer();
    bindings.formPayeeName.value = "贵州钢材供应有限公司";
    bindings.formSummary.value = "抢工钢材采购";
    bindings.formUrgencyReason.value = "现场停工待料";
    bindings.formAmountYuan.value = "12000.00";
    bindings.uploadedAttachments.value = [
      { id: "file-1", originalName: "请示.pdf", sizeBytes: 1024 }
    ];

    const saved = await bindings.formDraft.saveDraft();
    expect(saved?.id).toBe("draft-adv-new");
    expect(runtime.createUserFormDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        formKey: "temporary_contract_advance",
        projectId: "proj-1",
        attachments: [{ slotKey: "attachment", fileId: "file-1" }]
      })
    );

    await bindings.submitCreate();
    expect(runtime.createTemporaryContractAdvance).toHaveBeenCalledTimes(1);
    expect(runtime.deleteUserFormDraft).toHaveBeenCalledWith("draft-adv-new");
    expect(bindings.createDialogVisible.value).toBe(false);
    expect(runtime.routerPush).toHaveBeenCalledWith("/待补合同暂付款/adv-created-1");

    scope.stop();
  });

  it("loads with default createdAt DESC sort and reloads with mapped backend sort param when header sort changes", async () => {
    const { bindings, scope } = setupAdvancePage();
    for (const hook of runtime.mounted) {
      await hook();
    }

    expect(bindings.tablePrefs.sort.value).toEqual({ key: "createdAt", direction: "desc" });
    expect(runtime.fetchTemporaryContractAdvances).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "createdAt:desc" })
    );

    // 模拟 TDesign 默认 createdAt DESC 首次点击表头触发 undefined：平滑切到 createdAt:asc
    bindings.tablePrefs.onSortChange(undefined);
    bindings.handleTableSortChange(undefined);
    await nextTick();
    expect(bindings.tablePrefs.sort.value).toEqual({ key: "createdAt", direction: "asc" });
    expect(runtime.fetchTemporaryContractAdvances).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "createdAt:asc" })
    );

    bindings.tablePrefs.onSortChange({ sortBy: "approvedOrRequested", descending: false });
    bindings.handleTableSortChange({ sortBy: "approvedOrRequested", descending: false });
    await nextTick();
    expect(runtime.fetchTemporaryContractAdvances).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "requestedAmount:asc" })
    );

    bindings.tablePrefs.onSortChange({ sortBy: "updatedAt", descending: false });
    bindings.handleTableSortChange({ sortBy: "updatedAt", descending: false });
    await nextTick();
    expect(runtime.fetchTemporaryContractAdvances).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "updatedAt:asc" })
    );

    scope.stop();
  });
});
