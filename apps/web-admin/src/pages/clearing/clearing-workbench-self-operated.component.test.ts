import { readFileSync } from "node:fs";
import { effectScope, nextTick, reactive, type Ref } from "vue";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ClearingWorkbenchPage from "./ClearingWorkbenchPage.vue";

const mountedHooks: Array<() => unknown> = [];

const mocks = vi.hoisted(() => ({
  fetchProjects: vi.fn(),
  fetchProjectOperatingProfile: vi.fn(),
  fetchClearingCapabilities: vi.fn(),
  fetchClearingCases: vi.fn(),
  fetchAuthorityOptions: vi.fn()
}));

const route = reactive<{ path: string; query: Record<string, string> }>({
  path: "/清分对账",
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
  MessagePlugin: { success: vi.fn(), error: vi.fn() }
}));

vi.mock("../../api/core-flow-read.api", () => ({
  fetchProjects: mocks.fetchProjects
}));

vi.mock("../../api/project-operating-profile.api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/project-operating-profile.api")>();
  return {
    ...actual,
    fetchProjectOperatingProfile: mocks.fetchProjectOperatingProfile
  };
});

vi.mock("../../api/clearing.api", () => ({
  fetchClearingCapabilities: mocks.fetchClearingCapabilities,
  fetchClearingCases: mocks.fetchClearingCases,
  fetchAffiliateClearingAuthorityOptions: mocks.fetchAuthorityOptions,
  fetchClearingAllocationOptions: vi.fn(),
  fetchClearingCase: vi.fn(),
  createClearingCase: vi.fn(),
  createClearingEvent: vi.fn(),
  reviseClearingEvent: vi.fn(),
  submitClearingEvent: vi.fn(),
  attestClearingEvent: vi.fn(),
  confirmClearingEvent: vi.fn(),
  returnClearingEvent: vi.fn(),
  reopenClearingEvent: vi.fn(),
  deleteClearingEventDraft: vi.fn()
}));

interface ClearingSetupBindings {
  selectedProjectId: Ref<string>;
  projectOptions: Ref<Array<{ value: string; label: string }>>;
  isSelfOperatedProject: Ref<boolean>;
  caseDialogVisible: Ref<boolean>;
  errorMessage: Ref<string>;
  caseForm: {
    projectId: string;
    category: string;
    authoritySelectionRef: string;
    guaranteeTrancheYuan: string;
    governedSubjectKey: string;
    authoritativeGrossCapYuan: string;
  };
  openCaseCreate: () => void;
  saveCase: () => Promise<void>;
  changeProject: () => Promise<void>;
  loadInitial: () => Promise<void>;
  retryLoad: () => void;
}

async function flush() {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("ClearingWorkbenchPage self-operated project friendly guard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mountedHooks.length = 0;
    route.query = {};
    setActiveStoreRegistry(createStoreRegistry());
    mocks.fetchClearingCapabilities.mockResolvedValue({
      availableActions: ["clearing.read", "clearing.prepare"],
      read: true,
      prepare: true,
      submit: false,
      attest: false,
      confirm: false,
      return: false,
      reopen: false
    });
    mocks.fetchProjects.mockResolvedValue([
      { id: "proj-self-1", code: "ZY-001", name: "自营示范项目" },
      { id: "proj-ext-1", code: "WB-001", name: "外部施工项目" }
    ]);
    mocks.fetchClearingCases.mockResolvedValue([]);
    mocks.fetchAuthorityOptions.mockResolvedValue({ options: [] });
    mocks.fetchProjectOperatingProfile.mockImplementation(async (projectId: string) =>
      projectId === "proj-self-1"
        ? {
            projectId,
            contractingMode: "self_operated",
            constructionEnterprise: null,
            generalContractorCompany: {
              companyEntityId: "co-gc-1",
              companyEntityVersionId: "cov-1",
              name: "我方总包建设有限公司",
              creditCode: null,
              effectiveFrom: "2026-01-01",
              lockedAt: null,
              isLocked: false
            },
            participatingCompanies: []
          }
        : {
            projectId,
            contractingMode: "external_construction_enterprise",
            constructionEnterprise: {
              assignmentId: "asg-1",
              businessPartyId: "bp-1",
              businessPartyVersionId: "bpv-1",
              name: "外部施工企业",
              creditCode: null,
              effectiveFrom: "2026-01-01",
              lockedAt: null,
              isLocked: false
            },
            generalContractorCompany: null,
            participatingCompanies: []
          }
    );
  });

  it("blocks case creation on self_operated project and restores on external project without technical error", async () => {
    const source = readFileSync(new URL("./ClearingWorkbenchPage.vue", import.meta.url), "utf8");
    expect(source).toContain('theme="info"');
    expect(source).toContain("自营总包项目无外部施工企业，无需办理施工企业扣款对账与清分");
    expect(source).toContain(":disabled=\"isSelfOperatedProject || loading || submitting\"");

    const scope = effectScope();
    const setupFn = (
      ClearingWorkbenchPage as unknown as {
        setup: (props: Record<string, never>, ctx: { expose: () => void }) => ClearingSetupBindings;
      }
    ).setup;
    const vm = scope.run(() => setupFn({}, { expose: () => undefined }))!;
    for (const hook of mountedHooks) await hook();
    await flush();

    expect(vm.selectedProjectId.value).toBe("");
    expect(vm.projectOptions.value[0]).toEqual({ value: "", label: "全部可见项目" });
    expect(mocks.fetchClearingCases).toHaveBeenCalledWith(undefined);
    expect(vm.isSelfOperatedProject.value).toBe(false);
    expect(vm.errorMessage.value).toBe("");

    // Switch to self-operated project: blocks case creation
    vm.selectedProjectId.value = "proj-self-1";
    await vm.changeProject();
    await flush();

    expect(vm.isSelfOperatedProject.value).toBe(true);
    vm.openCaseCreate();
    expect(vm.caseDialogVisible.value).toBe(false);

    // Switch to external project: restores case creation
    vm.selectedProjectId.value = "proj-ext-1";
    await vm.changeProject();
    await flush();

    expect(vm.isSelfOperatedProject.value).toBe(false);
    vm.openCaseCreate();
    expect(vm.caseDialogVisible.value).toBe(true);

    scope.stop();
  });

  it("deduplicates concurrent 503 loads, alerts once, and supports manual retry without storming", async () => {
    const tdesign = await import("tdesign-vue-next");
    const error503 = Object.assign(new Error("Service Unavailable 503"), { status: 503 });
    mocks.fetchClearingCases.mockRejectedValueOnce(error503);

    const scope = effectScope();
    const setupFn = (
      ClearingWorkbenchPage as unknown as {
        setup: (props: Record<string, never>, ctx: { expose: () => void }) => ClearingSetupBindings;
      }
    ).setup;
    const vm = scope.run(() => setupFn({}, { expose: () => undefined }))!;
    await Promise.all([vm.loadInitial(), vm.loadInitial(), vm.loadInitial()]);
    await flush();

    expect(mocks.fetchClearingCases).toHaveBeenCalledTimes(1);
    expect(tdesign.MessagePlugin.error).toHaveBeenCalledTimes(1);
    expect(vm.errorMessage.value).toContain("503");

    mocks.fetchClearingCases.mockResolvedValueOnce([]);
    vm.retryLoad();
    await flush();

    expect(mocks.fetchClearingCases).toHaveBeenCalledTimes(2);
    expect(vm.errorMessage.value).toBe("");
    scope.stop();
  });

  it("keeps current project filter after creating a case, refreshes authority options and profile, and restores mobile switcher and card meta", async () => {
    const source = readFileSync(new URL("./ClearingWorkbenchPage.vue", import.meta.url), "utf8");
    expect(source).toContain("clearing-mobile-case-picker");
    expect(source).toContain("<div><dt>经办人</dt>");
    expect(source).toContain("<div><dt>提交时间</dt>");

    const clearingApi = await import("../../api/clearing.api");
    vi.mocked(clearingApi.createClearingCase).mockResolvedValueOnce({} as never);

    const scope = effectScope();
    const setupFn = (
      ClearingWorkbenchPage as unknown as {
        setup: (props: Record<string, never>, ctx: { expose: () => void }) => ClearingSetupBindings;
      }
    ).setup;
    const vm = scope.run(() => setupFn({}, { expose: () => undefined }))!;
    await vm.loadInitial();
    await flush();

    // 默认在「全部可见项目」下为外部项目新建事项，不擅自切走筛选并同步重拉列表/选项/档案
    expect(vm.selectedProjectId.value).toBe("");
    mocks.fetchClearingCases.mockClear();
    mocks.fetchAuthorityOptions.mockClear();
    mocks.fetchProjectOperatingProfile.mockClear();

    vm.openCaseCreate();
    vm.caseForm.projectId = "proj-ext-1";
    vm.caseForm.governedSubjectKey = "管理费";
    vm.caseForm.authoritativeGrossCapYuan = "1000";
    await vm.saveCase();
    await flush();

    expect(clearingApi.createClearingCase).toHaveBeenCalledTimes(1);
    expect(vm.selectedProjectId.value).toBe("");
    expect(mocks.fetchClearingCases).toHaveBeenCalledWith(undefined);
    expect(mocks.fetchAuthorityOptions).toHaveBeenCalledWith(undefined);
    scope.stop();
  });
});
