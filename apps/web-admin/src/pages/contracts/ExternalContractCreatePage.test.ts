import { effectScope, nextTick, reactive, type Ref } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ExternalContractCreatePage from "./ExternalContractCreatePage.vue";

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onMounted: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

const routeState = reactive<{ query: Record<string, string> }>({ query: {} });
const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  getDetail: vi.fn(),
  createApp: vi.fn(),
  updateApp: vi.fn(),
  submitApp: vi.fn(),
  fetchProjects: vi.fn(),
  fetchCompanies: vi.fn(),
  fetchOwnerContracts: vi.fn(),
  fetchCounterparties: vi.fn(),
  fetchOperatingProfile: vi.fn()
}));

vi.mock("vue-router", () => ({
  useRoute: () => routeState,
  useRouter: () => ({ push: mocks.push })
}));

vi.mock("../../lib/unsaved-changes-guard", () => ({
  useUnsavedChangesGuard: () => ({
    markSubmitted: vi.fn(),
    resetSubmitted: vi.fn()
  })
}));

vi.mock("../../api/external-contract-application.api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/external-contract-application.api")>();
  return {
    ...actual,
    createExternalContractApplication: mocks.createApp,
    updateExternalContractApplication: mocks.updateApp,
    submitExternalContractApplication: mocks.submitApp,
    getExternalContractApplicationDetail: mocks.getDetail
  };
});

vi.mock("../../api/project-operating.api", () => ({
  fetchContractCreateProjects: mocks.fetchProjects
}));

vi.mock("../../api/company-entity.api", () => ({
  fetchActiveCompanyEntities: mocks.fetchCompanies
}));

vi.mock("../../api/project-owner-contract.api", () => ({
  fetchProjectOwnerContracts: mocks.fetchOwnerContracts
}));

vi.mock("../../api/contract-economic-review.api", () => ({
  fetchContractCounterparties: mocks.fetchCounterparties
}));

vi.mock("../../api/project-operating-profile.api", () => ({
  fetchProjectOperatingProfile: mocks.fetchOperatingProfile,
  resolveProjectContractingMode: () => "external_construction_enterprise"
}));

type CreateBindings = {
  applicationType: Ref<"outside" | "upward">;
  projectId: Ref<string>;
  contractTypeKey: Ref<string>;
  contractTypePickerResetKey: Ref<number>;
  contractName: Ref<string>;
  counterpartyName: Ref<string>;
  amountYuan: Ref<string>;
  summary: Ref<string>;
  missingRequiredItems: Ref<string[]>;
  advanceAllowed: Ref<boolean>;
  advanceLimitYuan: Ref<string>;
  advanceTermsSummary: Ref<string>;
  buildPayload: () => unknown;
  handleCreateAnother: () => void;
  loadInitialData: () => Promise<void>;
};

function setupCreatePage() {
  const scope = effectScope();
  const bindings = scope.run(() =>
    (ExternalContractCreatePage as unknown as {
      setup: (
        props: Record<string, unknown>,
        ctx: { expose: () => void; emit: (...args: unknown[]) => void }
      ) => CreateBindings;
    }).setup({}, { expose: vi.fn(), emit: vi.fn() })
  )!;
  return { scope, bindings };
}

describe("ExternalContractCreatePage contract type options and legacy hydration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    routeState.query = {};
    mocks.fetchProjects.mockResolvedValue([{ id: "proj-1", name: "测试项目", code: "XM-01" }]);
    mocks.fetchCompanies.mockResolvedValue([{ id: "comp-1", name: "我方公司" }]);
    mocks.fetchOwnerContracts.mockResolvedValue({ constructionEnterprise: { name: "施工企业A" } });
    mocks.fetchCounterparties.mockResolvedValue([]);
    mocks.fetchOperatingProfile.mockResolvedValue(null);
  });

  it("Handfeel B: starts with empty contractTypeKey in create mode, blocks blank submit, clears advance on direct-payment, and coerces direct-payment to other on upward", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const createSrc = fs.readFileSync(
      path.resolve(__dirname, "./ExternalContractCreatePage.vue"),
      "utf8"
    );
    expect(createSrc).toContain("<JgContractTypeSettlementPicker");
    expect(createSrc).toContain(':relationship="applicationType === \'upward\' ? \'upward\' : \'outside\'"');
    expect(createSrc).not.toContain('v-model="contractTypeKey"');

    const { scope, bindings } = setupCreatePage();
    try {
      expect(bindings.applicationType.value).toBe("outside");
      expect(bindings.contractTypeKey.value).toBe("");
      expect(bindings.missingRequiredItems.value).toContain("合同类型与结算方式");

      // Switching between outside and upward while blank must not silently prefill a type
      bindings.applicationType.value = "upward";
      await nextTick();
      expect(bindings.contractTypeKey.value).toBe("");
      bindings.applicationType.value = "outside";
      await nextTick();
      expect(bindings.contractTypeKey.value).toBe("");

      // Attempting to build payload with empty contractTypeKey throws an explicit prompt
      bindings.projectId.value = "proj-1";
      bindings.contractName.value = "待选类型合同";
      bindings.counterpartyName.value = "协作单位A";
      bindings.amountYuan.value = "10000";
      bindings.summary.value = "摘要";
      expect(() => bindings.buildPayload()).toThrow("请先选择合同类型");

      // Advance allowed on "other", cleared on "general_direct_payment"
      bindings.contractTypeKey.value = "other";
      bindings.advanceAllowed.value = true;
      bindings.advanceLimitYuan.value = "50000";
      bindings.advanceTermsSummary.value = "签约后预付";
      await nextTick();
      expect(bindings.advanceAllowed.value).toBe(true);

      bindings.contractTypeKey.value = "general_direct_payment";
      await nextTick();
      expect(bindings.advanceAllowed.value).toBe(false);
      expect(bindings.advanceLimitYuan.value).toBe("");
      expect(bindings.advanceTermsSummary.value).toBe("");

      // Switching to upward coerces direct-payment to "other"
      bindings.applicationType.value = "upward";
      await nextTick();
      expect(bindings.contractTypeKey.value).toBe("other");
    } finally {
      scope.stop();
    }
  });

  it("normalizes legacy general_settlement and generic_contract drafts to canonical other on edit load", async () => {
    routeState.query = { editId: "app-legacy-1" };
    mocks.getDetail.mockResolvedValue({
      id: "app-legacy-1",
      applicationCode: "BW-2026-009",
      paperContractNumber: null,
      applicationType: "outside",
      project: { id: "proj-1", name: "测试项目", code: "XM-01", isActive: true },
      contractTypeKey: "general_settlement",
      contractName: "历史通用结算合同",
      affiliateAssignmentId: "aff-1",
      affiliateNameSnapshot: "施工企业A",
      affiliateCreditCodeSnapshot: null,
      counterpartyName: "协作单位B",
      counterpartyVersionId: null,
      counterpartyContactName: null,
      counterpartyContactPhone: null,
      counterpartyBankName: null,
      counterpartyBankAccountName: null,
      counterpartyBankAccountNo: null,
      companyEntityId: null,
      companyEntityNameSnapshot: null,
      companyEntityCreditCodeSnapshot: null,
      amountNature: "fixed",
      amountCents: "1000000",
      taxRateBps: 900,
      summary: "摘要",
      paymentTermsSummary: "按期结算",
      advanceAllowed: true,
      advanceLimitCents: "100000",
      advanceTermsSummary: "预付10%",
      status: "draft",
      applicantUserId: "u1",
      applicantName: "经办人",
      applicantRoleKey: "contract_staff",
      draftFiles: [],
      signedFiles: [],
      approvalInstance: null,
      ownerContractRisk: {
        status: "clear",
        ownerContractAmountCents: "0",
        downstreamContractAmountCents: "0",
        excessAmountCents: "0",
        requiresExplicitConfirmation: false,
        message: ""
      },
      reviewContext: { canReview: false, isLastApprovalNode: false, isSelfReview: false },
      availableActions: ["edit"]
    });

    const { scope, bindings } = setupCreatePage();
    try {
      await bindings.loadInitialData();
      expect(bindings.contractTypeKey.value).toBe("other");
      expect(bindings.advanceAllowed.value).toBe(true);
    } finally {
      scope.stop();
    }
  });

  it("Wave 2: unlocks applicationType/projectId in edit mode with TDesign confirmation dialogs and sends them on update", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const createSrc = fs.readFileSync(
      path.resolve(__dirname, "./ExternalContractCreatePage.vue"),
      "utf8"
    );
    const detailSrc = fs.readFileSync(
      path.resolve(__dirname, "./ExternalContractDetailPage.vue"),
      "utf8"
    );
    expect(createSrc).not.toContain(":disabled=\"Boolean(editId)\"");
    expect(createSrc).not.toContain(":disabled=\"Boolean(editId) || isSelfOperatedProject\"");
    expect(createSrc).toContain('data-testid="ext-type-switch-dialog"');
    expect(createSrc).toContain('data-testid="ext-project-switch-dialog"');
    expect(detailSrc).toContain('data-testid="ext-detail-withdraw-dialog"');
    expect(detailSrc).toContain("原因选填，免密码");
  });

  it("reloads target draft when editId changes from A to B and resets to blank create mode when editId clears", async () => {
    const makeDetail = (id: string, name: string) => ({
      id,
      applicationCode: `BW-2026-${id}`,
      paperContractNumber: null,
      applicationType: "outside" as const,
      project: { id: "proj-1", name: "测试项目", code: "XM-01", isActive: true },
      contractTypeKey: "material_purchase",
      contractName: name,
      affiliateAssignmentId: "aff-1",
      affiliateNameSnapshot: "施工企业A",
      affiliateCreditCodeSnapshot: null,
      counterpartyName: `${name}-乙方`,
      counterpartyVersionId: null,
      counterpartyContactName: null,
      counterpartyContactPhone: null,
      counterpartyBankName: null,
      counterpartyBankAccountName: null,
      counterpartyBankAccountNo: null,
      companyEntityId: null,
      companyEntityNameSnapshot: null,
      companyEntityCreditCodeSnapshot: null,
      amountNature: "fixed" as const,
      amountCents: "1000000",
      taxRateBps: 900,
      summary: `${name}摘要`,
      paymentTermsSummary: "按期结算",
      advanceAllowed: false,
      advanceLimitCents: null,
      advanceTermsSummary: null,
      status: "draft" as const,
      applicantUserId: "u1",
      applicantName: "经办人",
      applicantRoleKey: "contract_staff",
      draftFiles: [],
      signedFiles: [],
      approvalInstance: null,
      ownerContractRisk: {
        status: "clear" as const,
        ownerContractAmountCents: "0",
        downstreamContractAmountCents: "0",
        excessAmountCents: "0",
        requiresExplicitConfirmation: false,
        message: ""
      },
      reviewContext: { canReview: false, isLastApprovalNode: false, isSelfReview: false },
      availableActions: ["edit"]
    });

    mocks.getDetail.mockImplementation(async (id: string) =>
      id === "app-A" ? makeDetail("app-A", "合同甲") : makeDetail("app-B", "合同乙")
    );

    routeState.query = { editId: "app-A" };
    const { scope, bindings } = setupCreatePage();
    try {
      await bindings.loadInitialData();
      expect(bindings.contractName.value).toBe("合同甲");

      // Switch route query from ?editId=app-A to ?editId=app-B
      routeState.query = { editId: "app-B" };
      await vi.waitFor(() => {
        expect(bindings.contractName.value).toBe("合同乙");
      });
      expect(mocks.getDetail).toHaveBeenCalledWith("app-B");

      // Switch from ?editId=app-B back to create mode (no editId) -> increments picker resetKey
      const resetKeyBeforeClear = bindings.contractTypePickerResetKey.value;
      routeState.query = {};
      await vi.waitFor(() => {
        expect(bindings.contractName.value).toBe("");
        expect(bindings.contractTypeKey.value).toBe("");
      });
      expect(bindings.contractTypePickerResetKey.value).toBeGreaterThan(resetKeyBeforeClear);

      // Clicking "继续新建下一份" also clears contractTypeKey and increments picker resetKey
      const resetKeyBeforeAnother = bindings.contractTypePickerResetKey.value;
      bindings.handleCreateAnother();
      expect(bindings.contractTypeKey.value).toBe("");
      expect(bindings.contractTypePickerResetKey.value).toBe(resetKeyBeforeAnother + 1);
    } finally {
      scope.stop();
    }
  });
});
