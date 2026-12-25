import { effectScope, nextTick, reactive, type Ref } from "vue";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import NecessaryExpenseReserveWorkbenchPage from "./NecessaryExpenseReserveWorkbenchPage.vue";

const mountedHooks: Array<() => unknown> = [];

const mocks = vi.hoisted(() => ({
  fetchProjects: vi.fn(),
  fetchProjectOperatingProfile: vi.fn(),
  fetchWorkbench: vi.fn(),
  fetchCapabilities: vi.fn(),
  saveDraft: vi.fn(),
  withdrawEntry: vi.fn(),
  abandonEntry: vi.fn(),
  uploadPrivateFile: vi.fn(),
  messageSuccess: vi.fn()
}));

const route = reactive<{ path: string; query: Record<string, string> }>({
  path: "/必要费用准备",
  query: {}
});

vi.mock("vue", async (original) => ({
  ...(await original<typeof import("vue")>()),
  onMounted: (fn: () => unknown) => {
    mountedHooks.push(fn);
  },
  onBeforeUnmount: () => undefined,
  useSSRContext: () => ({ modules: new Set<string>() })
}));

vi.mock("vue-router", () => ({
  useRoute: () => route,
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() })
}));

vi.mock("tdesign-vue-next", () => ({
  MessagePlugin: { success: mocks.messageSuccess, error: vi.fn() }
}));

vi.mock("../../api/core-flow-read.api", () => ({
  fetchProjects: mocks.fetchProjects,
  uploadPrivateFile: mocks.uploadPrivateFile
}));

vi.mock("../../api/project-operating-profile.api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/project-operating-profile.api")>();
  return {
    ...actual,
    fetchProjectOperatingProfile: mocks.fetchProjectOperatingProfile
  };
});

vi.mock("../../api/necessary-expense-reserve.api", () => ({
  fetchNecessaryExpenseReserveWorkbench: mocks.fetchWorkbench,
  fetchNecessaryExpenseReserveCapabilities: mocks.fetchCapabilities,
  saveNecessaryExpenseReserveDraft: mocks.saveDraft,
  transitionNecessaryExpenseReserve: vi.fn(),
  deleteNecessaryExpenseReserveDraft: vi.fn(),
  withdrawNecessaryExpenseReserveEntry: mocks.withdrawEntry,
  abandonNecessaryExpenseReserveEntry: mocks.abandonEntry
}));

interface ReserveSetupBindings {
  isSelfOperatedProject: Ref<boolean>;
  holderOptions: Ref<Array<{ value: string; label: string }>>;
  errorMessage: Ref<string>;
  withdrawVisible: Ref<boolean>;
  draft: Record<string, unknown>;
  evidenceFiles: Ref<Array<{ raw?: File; name?: string }>>;
  openCreate: () => void;
  saveDraft: () => Promise<void>;
  openWithdrawDialog: (row: Record<string, unknown>) => void;
  confirmWithdrawEntry: (reason: string) => Promise<void>;
  handleAbandonEntry: (row: Record<string, unknown>) => Promise<void>;
}

async function flush() {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("NecessaryExpenseReserveWorkbenchPage self-operated project support", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mountedHooks.length = 0;
    route.query = {};
    setActiveStoreRegistry(createStoreRegistry());
    mocks.fetchProjects.mockResolvedValue([
      { id: "proj-self-1", code: "ZY-001", name: "自营示范总包项目" }
    ]);
    mocks.fetchCapabilities.mockResolvedValue({
      read: true,
      prepare: true,
      submit: true,
      attest: false,
      confirm: false,
      return: false
    });
    mocks.fetchWorkbench.mockResolvedValue({
      projectId: "proj-self-1",
      projectName: "自营示范总包项目",
      capabilities: {
        read: true,
        prepare: true,
        submit: true,
        attest: false,
        confirm: false,
        return: false
      },
      reserves: []
    });
    mocks.fetchProjectOperatingProfile.mockResolvedValue({
      projectId: "proj-self-1",
      contractingMode: "self_operated",
      operatingLedgerEffectiveDate: "2026-01-01",
      takeoverCompletedDate: null,
      takeoverStatus: "not_required",
      canManage: true,
      canManageMasterData: true,
      constructionEnterprise: null,
      generalContractorCompany: {
        companyEntityId: "co-gc-1",
        companyEntityVersionId: "cov-gc-1",
        name: "我方总包建设有限公司",
        creditCode: "91530000MA000001",
        effectiveFrom: "2026-01-01",
        lockedAt: null,
        isLocked: false
      },
      participatingCompanies: [
        {
          id: "pc-1",
          companyEntityId: "co-gc-1",
          companyName: "我方总包建设有限公司",
          companyCreditCode: "91530000MA000001",
          effectiveFrom: "2026-01-01",
          endedAt: null,
          changeReason: "自营总包",
          status: "active"
        }
      ]
    });
    mocks.uploadPrivateFile.mockResolvedValue({ id: "file-ev-1" });
    mocks.saveDraft.mockResolvedValue({ id: "entry-1" });
  });

  it("hides construction_enterprise holder and submits without affiliateAssignmentId in self_operated mode", async () => {
    const scope = effectScope();
    const setupFn = (
      NecessaryExpenseReserveWorkbenchPage as unknown as {
        setup: (props: Record<string, never>, ctx: { expose: () => void }) => ReserveSetupBindings;
      }
    ).setup;
    const vm = scope.run(() => setupFn({}, { expose: () => undefined }))!;
    for (const hook of mountedHooks) await hook();
    await flush();

    expect(vm.isSelfOperatedProject.value).toBe(true);
    expect(vm.holderOptions.value).toEqual([
      { value: "participating_company:co-gc-1", label: "参与公司 · 我方总包建设有限公司" }
    ]);

    vm.openCreate();
    vm.draft.businessCode = "RES-ZY-001";
    vm.draft.title = "质保预留";
    vm.draft.amountYuan = "10000";
    vm.draft.evidenceFileId = "file-ev-1";
    vm.draft.evidenceSha256 = "a".repeat(64);
    vm.draft.reason = "自营项目质保预留";
    await vm.saveDraft();
    await flush();

    expect(vm.errorMessage.value).toBe("");
    expect(mocks.saveDraft).toHaveBeenCalledTimes(1);
    const payload = mocks.saveDraft.mock.calls[0]![0] as Record<string, unknown>;
    expect(payload).not.toHaveProperty("affiliateAssignmentId");
    expect(payload.projectId).toBe("proj-self-1");
    expect(payload.fundHolderKind).toBe("participating_company");
    expect(payload.fundHolderId).toBe("co-gc-1");

    scope.stop();
  });

  it("supports withdraw via ApprovalWithdrawDialog and abandon draft actions", async () => {
    mocks.withdrawEntry.mockResolvedValue({ id: "entry-1", status: "draft" });
    mocks.abandonEntry.mockResolvedValue({ id: "entry-1", status: "abandoned" });

    const scope = effectScope();
    const setupFn = (
      NecessaryExpenseReserveWorkbenchPage as unknown as {
        setup: (props: Record<string, never>, ctx: { expose: () => void }) => ReserveSetupBindings;
      }
    ).setup;
    const vm = scope.run(() => setupFn({}, { expose: () => undefined }))!;
    for (const hook of mountedHooks) await hook();
    await flush();

    const row = {
      id: "entry-1",
      businessCode: "RES-ZY-001",
      sequenceNo: 1,
      title: "质保预留",
      amountCents: "1000000",
      revision: 1,
      fingerprint: "a".repeat(64)
    };
    vm.openWithdrawDialog(row);
    expect(vm.withdrawVisible.value).toBe(true);
    await vm.confirmWithdrawEntry("核对金额后重提");
    await flush();
    expect(vm.withdrawVisible.value).toBe(false);
    expect(mocks.withdrawEntry).toHaveBeenCalledWith(
      "entry-1",
      expect.objectContaining({
        expectedRevision: 1,
        expectedFingerprint: "a".repeat(64),
        reason: "核对金额后重提"
      })
    );

    await vm.handleAbandonEntry(row);
    await flush();
    expect(mocks.abandonEntry).toHaveBeenCalledWith(
      "entry-1",
      expect.objectContaining({
        expectedRevision: 1,
        expectedFingerprint: "a".repeat(64)
      })
    );

    scope.stop();
  });
});
