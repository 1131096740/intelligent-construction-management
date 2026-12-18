import { effectScope, nextTick, reactive, type Ref } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ExternalContractCreatePage from "./ExternalContractCreatePage.vue";

const mountedHooks: Array<() => unknown> = [];

const mocks = vi.hoisted(() => ({
  fetchContractCreateProjects: vi.fn(),
  fetchActiveCompanyEntities: vi.fn(),
  fetchProjectOwnerContracts: vi.fn(),
  fetchContractCounterparties: vi.fn(),
  fetchProjectOperatingProfile: vi.fn(),
  getExternalContractApplicationDetail: vi.fn(),
  updateExternalContractApplication: vi.fn(),
  submitExternalContractApplication: vi.fn(),
  routerPush: vi.fn()
}));

const route = reactive<{ path: string; params: Record<string, string>; query: Record<string, string> }>({
  path: "/合同工作台/表外对上新建",
  params: {},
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
  useRouter: () => ({ push: mocks.routerPush }),
  onBeforeRouteLeave: vi.fn()
}));

vi.mock("tdesign-vue-next", () => ({
  MessagePlugin: { success: vi.fn(), error: vi.fn() }
}));

vi.mock("../../api/project-operating.api", () => ({
  fetchContractCreateProjects: mocks.fetchContractCreateProjects
}));

vi.mock("../../api/company-entity.api", () => ({
  fetchActiveCompanyEntities: mocks.fetchActiveCompanyEntities
}));

vi.mock("../../api/project-owner-contract.api", () => ({
  fetchProjectOwnerContracts: mocks.fetchProjectOwnerContracts
}));

vi.mock("../../api/contract-economic-review.api", () => ({
  fetchContractCounterparties: mocks.fetchContractCounterparties
}));

vi.mock("../../api/project-operating-profile.api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/project-operating-profile.api")>();
  return {
    ...actual,
    fetchProjectOperatingProfile: mocks.fetchProjectOperatingProfile
  };
});

vi.mock("../../api/contract-workbench.api", () => ({
  listBusinessParties: vi.fn().mockResolvedValue([])
}));

vi.mock("../../api/external-contract-application.api", () => ({
  createExternalContractApplication: vi.fn(),
  getExternalContractApplicationDetail: mocks.getExternalContractApplicationDetail,
  updateExternalContractApplication: mocks.updateExternalContractApplication,
  submitExternalContractApplication: mocks.submitExternalContractApplication,
  uploadExternalContractApplicationFile: vi.fn()
}));

async function flush() {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

function runSetup<T>(component: unknown) {
  const scope = effectScope();
  const setupFn = (
    component as {
      setup: (p: Record<string, unknown>, ctx: { emit: () => void; expose: () => void }) => T;
    }
  ).setup;
  const vm = scope.run(() =>
    setupFn({}, {
      emit: () => undefined,
      expose: () => undefined
    })
  )!;
  return { scope, vm };
}

describe("ExternalContractCreatePage edit backfill with >= 1,000 yuan amounts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mountedHooks.length = 0;
    route.query = { editId: "1bb60ed5-5c86-4578-82e9-fa5fee7cd161" };
    mocks.fetchContractCreateProjects.mockResolvedValue([
      { id: "proj-1", code: "JGXM-006", name: "南宁某小区配套项目" }
    ]);
    mocks.fetchActiveCompanyEntities.mockResolvedValue([]);
    mocks.fetchProjectOwnerContracts.mockResolvedValue({
      constructionEnterprise: { name: "云南光丰工程建设有限公司" },
      contracts: []
    });
    mocks.fetchContractCounterparties.mockResolvedValue([]);
    mocks.fetchProjectOperatingProfile.mockResolvedValue({
      projectId: "proj-1",
      contractingMode: "affiliated"
    });
    mocks.getExternalContractApplicationDetail.mockResolvedValue({
      id: "1bb60ed5-5c86-4578-82e9-fa5fee7cd161",
      applicationType: "outside",
      project: { id: "proj-1", code: "JGXM-006", name: "南宁某小区配套项目" },
      contractTypeKey: "material_purchase",
      contractName: "PVC排水管采购合同",
      paperContractNumber: null,
      counterpartyName: "云南某管业科技有限公司",
      counterpartyVersionId: null,
      counterpartyContactName: null,
      counterpartyContactPhone: null,
      counterpartyBankName: null,
      counterpartyBankAccountName: null,
      counterpartyBankAccountNo: null,
      companyEntityId: null,
      amountNature: "fixed",
      amountCents: "2058880",
      taxRateBps: 1300,
      summary: "PVC排水管采购合同摘要",
      paymentTermsSummary: "验收合格后5天内付100%",
      advanceAllowed: true,
      advanceLimitCents: "150000",
      advanceTermsSummary: "签合同付1500元备料款",
      draftFiles: [
        { fileId: "file-1", originalName: "PVC清单.docx", sizeBytes: 20480 }
      ],
      affiliateNameSnapshot: "云南光丰工程建设有限公司"
    });
    mocks.updateExternalContractApplication.mockResolvedValue({
      id: "1bb60ed5-5c86-4578-82e9-fa5fee7cd161"
    });
  });

  it("backfills editable plain yuan values without commas and saves without amount format error", async () => {
    const { scope, vm } = runSetup<{
      amountYuan: Ref<string>;
      advanceLimitYuan: Ref<string>;
      errorText: Ref<string>;
      handleSave: (andSubmit: boolean) => Promise<void>;
    }>(ExternalContractCreatePage);

    for (const hook of mountedHooks) {
      await hook();
    }
    await flush();

    expect(vm.amountYuan.value).toBe("20588.80");
    expect(vm.advanceLimitYuan.value).toBe("1500.00");

    await vm.handleSave(false);
    await flush();

    expect(vm.errorText.value).toBe("");
    expect(mocks.updateExternalContractApplication).toHaveBeenCalledWith(
      "1bb60ed5-5c86-4578-82e9-fa5fee7cd161",
      expect.objectContaining({
        amountCents: "2058880",
        advanceLimitCents: "150000"
      })
    );

    scope.stop();
  });

  it("accepts pasted thousands-grouped yuan amounts while still rejecting malformed comma input", async () => {
    const { scope, vm } = runSetup<{
      amountYuan: Ref<string>;
      advanceLimitYuan: Ref<string>;
      errorText: Ref<string>;
      handleSave: (andSubmit: boolean) => Promise<void>;
    }>(ExternalContractCreatePage);

    for (const hook of mountedHooks) {
      await hook();
    }
    await flush();

    vm.amountYuan.value = "20,588.80";
    vm.advanceLimitYuan.value = "1,500.00";
    await vm.handleSave(false);
    await flush();

    expect(vm.errorText.value).toBe("");
    expect(mocks.updateExternalContractApplication).toHaveBeenLastCalledWith(
      "1bb60ed5-5c86-4578-82e9-fa5fee7cd161",
      expect.objectContaining({
        amountCents: "2058880",
        advanceLimitCents: "150000"
      })
    );

    mocks.updateExternalContractApplication.mockClear();
    vm.amountYuan.value = "20,58";
    await vm.handleSave(false);
    await flush();

    expect(vm.errorText.value).toBe("金额必须是非负数字，最多保留两位小数");
    expect(mocks.updateExternalContractApplication).not.toHaveBeenCalled();

    scope.stop();
  });
});
