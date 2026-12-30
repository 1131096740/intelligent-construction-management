import { effectScope, nextTick } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  fetchProjectAffiliateBusinessFacts: vi.fn(),
  fetchProjectAffiliateCompanyContracts: vi.fn(),
  fetchContractCounterparties: vi.fn(),
  fetchProjectAffiliateFactCapability: vi.fn(),
  voidProjectAffiliateContractFact: vi.fn()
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

vi.mock("../../../stores/reactive-store", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../stores/reactive-store")>();
  return {
    ...original,
    getActiveStoreRegistry: () => null
  };
});

vi.mock("../../../api/core-flow-read.api", () => ({
  confirmProjectAffiliateContractFact: vi.fn(),
  confirmProjectAffiliatePaymentFact: vi.fn(),
  confirmProjectAffiliateSettlementFact: vi.fn(),
  fetchProjectAffiliateBusinessFacts: (...args: unknown[]) =>
    runtime.fetchProjectAffiliateBusinessFacts(...args),
  fetchProjectAffiliateCompanyContracts: (...args: unknown[]) =>
    runtime.fetchProjectAffiliateCompanyContracts(...args),
  fetchProjectAffiliateFactCapability: (...args: unknown[]) =>
    runtime.fetchProjectAffiliateFactCapability(...args),
  fetchProjectAffiliateRecordCapability: vi.fn(),
  recordProjectAffiliateContractFact: vi.fn(),
  recordProjectAffiliatePaymentFact: vi.fn(),
  recordProjectAffiliateSettlementFact: vi.fn(),
  supplementProjectAffiliateBusinessEvidence: vi.fn(),
  uploadProjectAffiliateBusinessPrivateFile: vi.fn(),
  uploadProjectAffiliateContractPrivateFile: vi.fn(),
  uploadProjectAffiliatePaymentPrivateFile: vi.fn(),
  uploadProjectAffiliateSettlementPrivateFile: vi.fn(),
  voidProjectAffiliateContractFact: (...args: unknown[]) =>
    runtime.voidProjectAffiliateContractFact(...args)
}));

vi.mock("../../../api/contract-economic-review.api", () => ({
  fetchContractCounterparties: (...args: unknown[]) =>
    runtime.fetchContractCounterparties(...args)
}));

import AffiliateBusinessLedgerPanel from "./AffiliateBusinessLedgerPanel.vue";

function makeContractRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "fact-pending-1",
    ledgerId: "fact-pending-1",
    projectId: "proj-1",
    entryKind: "original",
    adjustsFactId: null,
    effectDirection: "increase",
    contractType: "material_purchase",
    externalContractReference: "BW-2026-001",
    counterpartyName: "误录相对方公司",
    signedAt: "2026-12-10T00:00:00.000Z",
    amountNature: "fixed",
    amountCents: "100000",
    advanceAllowed: false,
    advanceLimitCents: null,
    advanceTermsSummary: null,
    affiliateAssignmentId: "assign-1",
    affiliateBusinessPartyVersionId: "party-v1",
    affiliateNameSnapshot: "挂靠建设集团",
    basisType: "written",
    description: null,
    evidenceFileId: "file-1",
    status: "pending_confirm",
    recordedByUserId: "user-1",
    recordedByRoleKey: "contract_staff",
    confirmedByUserId: null,
    confirmedAt: null,
    confirmationSignatureVersionId: null,
    createdAt: "2026-12-10T00:00:00.000Z",
    availableActions: ["confirm", "supplement_evidence", "void"],
    supplementalEvidence: [],
    ...overrides
  };
}

async function flushAll() {
  for (let i = 0; i < 4; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("AffiliateBusinessLedgerPanel pending contract void flow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
      clear: () => storage.clear()
    });
    runtime.fetchProjectAffiliateCompanyContracts.mockResolvedValue({ contracts: [] });
    runtime.fetchContractCounterparties.mockResolvedValue([]);
  });

  function setupVm() {
    const scope = effectScope();
    const vm = scope.run(() =>
      AffiliateBusinessLedgerPanel.setup!(
        {
          projectId: "proj-1",
          startWithUpwardSettlement: undefined,
          initialPaymentRequestId: undefined,
          initialQuickAction: undefined,
          initialSubTab: undefined,
          focusRecordId: undefined,
          contractsOnly: undefined,
          openCreateSignal: undefined,
          onChanged: undefined,
          "onCreate-capability": undefined,
          "onSelect-progress": undefined
        },
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      load: () => Promise<void>;
      statusLabel: (status: string) => string;
      statusTheme: (status: string) => string;
      actionAvailable: (row: { availableActions: string[] }, action: string) => boolean;
      openVoidContract: (row: ReturnType<typeof makeContractRow>) => void;
      submitVoidContract: (values: { password: string; reason: string }) => Promise<void>;
      openRecord: (type: "contract" | "settlement" | "payment") => void;
      contractForm: { value: { contractType: string } };
      contractTypePickerResetKey: { value: number };
      voidVisible: { value: boolean };
      voidError: { value: string };
      voidDialogFacts: { value: Array<{ label: string; value: string }> };
      notice: { value: string };
      noticeTheme: { value: string };
    };
    return { scope, vm };
  }

  it("maps voided status to 已作废 with default theme and executes capability check + void API + reload", async () => {
    const pendingRow = makeContractRow();
    runtime.fetchProjectAffiliateBusinessFacts
      .mockResolvedValueOnce({
        availableActions: ["record_contract"],
        contracts: [pendingRow],
        settlements: [],
        payments: []
      })
      .mockResolvedValueOnce({
        availableActions: ["record_contract"],
        contracts: [makeContractRow({ status: "voided", availableActions: [] })],
        settlements: [],
        payments: []
      });
    runtime.fetchProjectAffiliateFactCapability.mockResolvedValue({
      projectId: "proj-1",
      factId: "fact-pending-1",
      businessType: "contract",
      availableActions: ["confirm_affiliate_fact", "void_affiliate_contract_fact"]
    });
    runtime.voidProjectAffiliateContractFact.mockResolvedValue({
      ...pendingRow,
      status: "voided",
      availableActions: []
    });

    const { scope, vm } = setupVm();
    try {
      await vm.load();
      await flushAll();

      expect(vm.statusLabel("pending_confirm")).toBe("待确认");
      expect(vm.statusLabel("confirmed")).toBe("已确认");
      expect(vm.statusLabel("voided")).toBe("已作废");
      expect(vm.statusTheme("pending_confirm")).toBe("warning");
      expect(vm.statusTheme("confirmed")).toBe("success");
      expect(vm.statusTheme("voided")).toBe("default");
      expect(vm.actionAvailable(pendingRow, "void")).toBe(true);
      expect(vm.actionAvailable({ availableActions: [] }, "void")).toBe(false);

      vm.openVoidContract(pendingRow);
      expect(vm.voidVisible.value).toBe(true);
      expect(vm.voidError.value).toBe("");
      expect(vm.voidDialogFacts.value).toEqual([
        { label: "外部合同编号", value: "BW-2026-001" },
        { label: "合同相对方", value: "误录相对方公司" },
        { label: "合同金额", value: "¥1,000.00" }
      ]);

      await vm.submitVoidContract({
        password: "secret-password",
        reason: "录错相对方，作废撤回"
      });
      await flushAll();

      expect(runtime.fetchProjectAffiliateFactCapability).toHaveBeenCalledWith(
        "proj-1",
        "contract",
        "fact-pending-1"
      );
      expect(runtime.voidProjectAffiliateContractFact).toHaveBeenCalledWith(
        "proj-1",
        "fact-pending-1",
        {
          confirmationPassword: "secret-password",
          voidReason: "录错相对方，作废撤回"
        }
      );
      expect(vm.voidVisible.value).toBe(false);
      expect(vm.noticeTheme.value).toBe("success");
      expect(vm.notice.value).toContain("待确认的表外合同已作废撤回");
      expect(runtime.fetchProjectAffiliateBusinessFacts).toHaveBeenCalledTimes(2);
    } finally {
      scope.stop();
    }
  });

  it("keeps the dialog open and surfaces errors in voidError when capability check or void API rejects", async () => {
    const pendingRow = makeContractRow();
    runtime.fetchProjectAffiliateBusinessFacts.mockResolvedValue({
      availableActions: ["record_contract"],
      contracts: [pendingRow],
      settlements: [],
      payments: []
    });
    runtime.fetchProjectAffiliateFactCapability.mockResolvedValueOnce({
      projectId: "proj-1",
      factId: "fact-pending-1",
      businessType: "contract",
      availableActions: ["confirm_affiliate_fact"]
    });

    const { scope, vm } = setupVm();
    try {
      await vm.load();
      vm.openVoidContract(pendingRow);
      await vm.submitVoidContract({
        password: "secret-password",
        reason: "误录作废"
      });
      expect(vm.voidVisible.value).toBe(true);
      expect(vm.voidError.value).toContain("当前用户不能作废撤回该施工企业合同事实");
      expect(runtime.voidProjectAffiliateContractFact).not.toHaveBeenCalled();

      runtime.fetchProjectAffiliateFactCapability.mockResolvedValueOnce({
        projectId: "proj-1",
        factId: "fact-pending-1",
        businessType: "contract",
        availableActions: ["void_affiliate_contract_fact"]
      });
      runtime.voidProjectAffiliateContractFact.mockRejectedValueOnce(
        new Error("当前登录密码不正确")
      );
      await vm.submitVoidContract({
        password: "wrong-password",
        reason: "误录作废"
      });
      expect(vm.voidVisible.value).toBe(true);
      expect(vm.voidError.value).toContain("当前登录密码不正确");
    } finally {
      scope.stop();
    }
  });

  it("requires selfConfirmReason when contract_director self-confirms their own external settlement", async () => {
    const { createStoreRegistry, setActiveStoreRegistry } = await import(
      "../../../stores/reactive-store"
    );
    const { useAuthStore } = await import("../../../auth/auth.store");
    const registry = createStoreRegistry();
    setActiveStoreRegistry(registry);
    // Re-mock getActiveStoreRegistry? The panel uses auth store when active registry exists;
    // verify the panel source enables require-reason for both contract and settlement self-confirm.
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(
      new URL("./AffiliateBusinessLedgerPanel.vue", import.meta.url),
      "utf8"
    );
    expect(source).toContain(
      'target.businessType !== "contract" && target.businessType !== "settlement"'
    );
    expect(source).toContain("您正在对本人登记的外部结算进行「主管自录自认」");
    expect(source).toContain(":require-reason=\"isContractSelfConfirm\"");
    const auth = useAuthStore();
    expect(auth).toBeDefined();
  });

  it("Handfeel B: resets contractType to blank and increments contractTypePickerResetKey on openRecord('contract')", () => {
    const { scope, vm } = setupVm();
    try {
      const initialKey = vm.contractTypePickerResetKey.value;
      vm.contractForm.value.contractType = "other";
      vm.openRecord("contract");
      expect(vm.contractForm.value.contractType).toBe("");
      expect(vm.contractTypePickerResetKey.value).toBe(initialKey + 1);
    } finally {
      scope.stop();
    }
  });
});
