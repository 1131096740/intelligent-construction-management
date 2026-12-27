import { readFileSync } from "node:fs";
import { effectScope, nextTick, reactive } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ProjectOperatingTakeoverPage from "./ProjectOperatingTakeoverPage.vue";
import type { OperatingTakeoverDetailReadModel } from "../../api/operating-takeover.api";

const runtime = vi.hoisted(() => ({
  fetchProjects: vi.fn(),
  fetchCapability: vi.fn(),
  fetchBatches: vi.fn(),
  fetchFinancialBatches: vi.fn(),
  fetchDetail: vi.fn(),
  confirmTakeover: vi.fn(),
  activateTakeover: vi.fn(),
  updateRow: vi.fn(),
  listBusinessParties: vi.fn(),
  fetchParticipatingCompanyOptions: vi.fn(),
  route: { query: {} as Record<string, string> }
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
    useRoute: () => runtime.route
  };
});

vi.mock("../../api/core-flow-read.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/core-flow-read.api")>();
  return {
    ...original,
    fetchProjects: runtime.fetchProjects
  };
});

vi.mock("../../api/operating-takeover.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/operating-takeover.api")>();
  return {
    ...original,
    fetchOperatingTakeoverCapability: runtime.fetchCapability,
    fetchOperatingTakeoverBatches: runtime.fetchBatches,
    fetchHistoricalFinancialTakeoverBatches: runtime.fetchFinancialBatches,
    fetchOperatingTakeoverDetail: runtime.fetchDetail,
    confirmOperatingTakeover: runtime.confirmTakeover,
    activateOperatingTakeover: runtime.activateTakeover,
    updateOperatingTakeoverRow: runtime.updateRow
  };
});

vi.mock("../../api/contract-workbench.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/contract-workbench.api")>();
  return {
    ...original,
    listBusinessParties: runtime.listBusinessParties
  };
});

vi.mock("../../api/project-operating-profile.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/project-operating-profile.api")>();
  return {
    ...original,
    fetchProjectParticipatingCompanyOptions: runtime.fetchParticipatingCompanyOptions,
    fetchProjectOperatingProfile: vi.fn().mockResolvedValue({ participatingCompanies: [] })
  };
});

vi.mock("../../lib/unsaved-changes-guard", () => ({
  useUnsavedChangesGuard: () => ({
    markSubmitted: vi.fn(),
    resetSubmitted: vi.fn()
  })
}));

runtime.route = reactive(runtime.route);

function createDetail(
  overrides: Partial<OperatingTakeoverDetailReadModel> = {}
): OperatingTakeoverDetailReadModel {
  return {
    id: "batch-1",
    projectId: "project-1",
    batchNo: "OT-20261216-001",
    sourceFileId: null,
    sourceFileName: null,
    sceneKeys: ["owner_settlement"],
    status: "under_review",
    revision: 2,
    totalRows: 1,
    readyRows: 1,
    blockedRows: 0,
    warningRows: 0,
    createdAt: "2026-12-16T08:00:00.000Z",
    rows: [
      {
        id: "row-1",
        rowNo: 1,
        sceneKey: "owner_settlement",
        definitionVersion: 1,
        values: { businessRef: "第5期" },
        amountYuan: "1000.00",
        evidenceLevel: "A",
        reviewStatus: "pending",
        duplicateStatus: "none",
        duplicateNote: null,
        reviewConclusion: null,
        revision: 1,
        issues: [],
        attachmentGroups: []
      }
    ],
    attachmentGroups: [],
    confirmations: [],
    requiredProfessions: ["contract", "finance"],
    confirmedProfessions: [],
    missingProfessions: ["contract", "finance"],
    canActivateNow: false,
    activateBlockedReason: "需先完成合同专业确认、财务专业确认后才能激活",
    activation: null,
    ...overrides
  };
}

function setupPage() {
  const scope = effectScope();
  const state = scope.run(() => {
    const setup = ProjectOperatingTakeoverPage.setup as (
      props: Record<string, never>,
      ctx: { expose: () => void; attrs: Record<string, never>; slots: Record<string, never>; emit: () => void }
    ) => Record<string, unknown>;
    return setup({}, { expose: () => undefined, attrs: {}, slots: {}, emit: () => undefined });
  }) as Record<string, { value: unknown } | ((...args: unknown[]) => unknown)>;
  return { scope, state };
}

describe("ProjectOperatingTakeoverPage confirmation status, activation gating, dialog errors, and deep-link", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const key of Object.keys(runtime.route.query)) {
      delete runtime.route.query[key];
    }
    runtime.fetchProjects.mockResolvedValue([
      { id: "project-1", code: "PRJ-01", name: "一期项目" },
      { id: "project-2", code: "PRJ-02", name: "二期项目" }
    ]);
    runtime.fetchCapability.mockImplementation(async (projectId: string) => ({
      projectId,
      scenes: [
        {
          key: "owner_settlement",
          name: "业主历史结算",
          description: "历史业主结算",
          version: 1,
          requiredProfessions: ["contract", "finance"],
          fields: []
        }
      ],
      actions: { create: true, manage: true, confirm: true, activate: true, file_upload: true },
      availableActions: ["create", "manage", "confirm", "activate", "file_upload"],
      confirmationProfessions: { contract: true, finance: false }
    }));
    runtime.fetchBatches.mockResolvedValue([]);
    runtime.fetchFinancialBatches.mockResolvedValue([]);
    runtime.fetchDetail.mockResolvedValue(createDetail());
    runtime.listBusinessParties.mockResolvedValue([
      { id: "bp-1", name: "云南建投第一水利水电建设有限公司", status: "active" }
    ]);
    runtime.fetchParticipatingCompanyOptions.mockResolvedValue([
      { id: "co-1", name: "我方一公司", unifiedSocialCreditCode: null }
    ]);
  });

  it("renders dual-profession confirmation tags, highlights pending user confirmation, and gates activation", async () => {
    runtime.route.query.projectId = "project-1";
    const { scope, state } = setupPage();

    try {
      const load = state.load as () => Promise<void>;
      const detailRef = state.detail as { value: OperatingTakeoverDetailReadModel | null };
      const confirmationStatusTags = state.confirmationStatusTags as {
        value: Array<{ profession: string; confirmed: boolean; label: string }>;
      };
      const canActivateNow = state.canActivateNow as { value: boolean };
      const activateBlockedReason = state.activateBlockedReason as { value: string };
      const isProfessionPendingForUser = state.isProfessionPendingForUser as (p: "contract" | "finance") => boolean;
      const isProfessionConfirmed = state.isProfessionConfirmed as (p: "contract" | "finance") => boolean;
      const requestActivate = state.requestActivate as () => void;
      const activationDialogVisible = state.activationDialogVisible as { value: boolean };

      await load();
      detailRef.value = createDetail({
        confirmedProfessions: [],
        missingProfessions: ["contract", "finance"],
        canActivateNow: false,
        activateBlockedReason: "需先完成合同专业确认、财务专业确认后才能激活"
      });
      await nextTick();

      expect(confirmationStatusTags.value).toEqual([
        expect.objectContaining({ profession: "contract", confirmed: false, label: "合同确认：待合同主管确认" }),
        expect.objectContaining({ profession: "finance", confirmed: false, label: "财务确认：待财务主管确认" })
      ]);
      expect(isProfessionPendingForUser("contract")).toBe(true);
      expect(isProfessionConfirmed("contract")).toBe(false);
      expect(canActivateNow.value).toBe(false);
      expect(activateBlockedReason.value).toBe("需先完成合同专业确认、财务专业确认后才能激活");

      // Gated activation button must not open dialog while blocked.
      requestActivate();
      expect(activationDialogVisible.value).toBe(false);

      // After contract director confirms, contract tag shows confirmer name and duplicate confirm is disabled.
      detailRef.value = createDetail({
        confirmedProfessions: [
          {
            profession: "contract",
            confirmedByUserId: "u-1",
            confirmedByName: "程全航",
            confirmedAt: "2026-12-16T08:10:00.000Z",
            revision: 1
          }
        ],
        missingProfessions: ["finance"],
        canActivateNow: false,
        activateBlockedReason: "需先完成财务专业确认后才能激活"
      });
      await nextTick();

      expect(confirmationStatusTags.value).toEqual([
        expect.objectContaining({ profession: "contract", confirmed: true, label: "合同确认：已确认（程全航）" }),
        expect.objectContaining({ profession: "finance", confirmed: false, label: "财务确认：待财务主管确认" })
      ]);
      expect(isProfessionConfirmed("contract")).toBe(true);
      expect(isProfessionPendingForUser("contract")).toBe(false);
      expect(canActivateNow.value).toBe(false);

      // Once both professions confirm and backend marks canActivateNow = true, activation opens.
      detailRef.value = createDetail({
        confirmedProfessions: [
          {
            profession: "contract",
            confirmedByUserId: "u-1",
            confirmedByName: "程全航",
            confirmedAt: "2026-12-16T08:10:00.000Z",
            revision: 1
          },
          {
            profession: "finance",
            confirmedByUserId: "u-2",
            confirmedByName: "桂丽",
            confirmedAt: "2026-12-16T08:15:00.000Z",
            revision: 2
          }
        ],
        missingProfessions: [],
        canActivateNow: true,
        activateBlockedReason: null
      });
      await nextTick();

      expect(confirmationStatusTags.value).toEqual([
        expect.objectContaining({ profession: "contract", confirmed: true, label: "合同确认：已确认（程全航）" }),
        expect.objectContaining({ profession: "finance", confirmed: true, label: "财务确认：已确认（桂丽）" })
      ]);
      expect(canActivateNow.value).toBe(true);
      expect(activateBlockedReason.value).toBe("");

      requestActivate();
      expect(activationDialogVisible.value).toBe(true);
    } finally {
      scope.stop();
    }
  });

  it("handles legacy detail payloads without confirmation progress fields gracefully", async () => {
    runtime.route.query.projectId = "project-1";
    const { scope, state } = setupPage();

    try {
      const load = state.load as () => Promise<void>;
      const detailRef = state.detail as { value: OperatingTakeoverDetailReadModel | null };
      const confirmationStatusTags = state.confirmationStatusTags as { value: Array<{ label: string }> };
      const canActivateNow = state.canActivateNow as { value: boolean };
      const activateBlockedReason = state.activateBlockedReason as { value: string };

      await load();
      const legacy = createDetail();
      delete legacy.requiredProfessions;
      delete legacy.confirmedProfessions;
      delete legacy.missingProfessions;
      delete legacy.canActivateNow;
      delete legacy.activateBlockedReason;
      detailRef.value = legacy;
      await nextTick();

      expect(confirmationStatusTags.value.map((item) => item.label)).toEqual([
        "合同确认：待合同主管确认",
        "财务确认：待财务主管确认"
      ]);
      expect(canActivateNow.value).toBe(false);
      expect(activateBlockedReason.value).toContain("合同专业");
      expect(activateBlockedReason.value).toContain("财务专业");
    } finally {
      scope.stop();
    }
  });

  it("displays confirmation and activation failures inside their dialogs instead of swallowing them behind the backdrop", async () => {
    runtime.route.query.projectId = "project-1";
    runtime.confirmTakeover.mockRejectedValueOnce(new Error("批次版本已变化，请刷新后再确认"));
    runtime.activateTakeover.mockRejectedValueOnce(new Error("缺少财务专业确认，不能激活"));

    const { scope, state } = setupPage();

    try {
      const load = state.load as () => Promise<void>;
      const detailRef = state.detail as { value: OperatingTakeoverDetailReadModel | null };
      const requestConfirm = state.requestConfirm as (p: "contract" | "finance") => void;
      const confirm = state.confirm as () => Promise<void>;
      const confirmationDialogVisible = state.confirmationDialogVisible as { value: boolean };
      const confirmError = state.confirmError as { value: string };
      const requestActivate = state.requestActivate as () => void;
      const activate = state.activate as () => Promise<void>;
      const activationDialogVisible = state.activationDialogVisible as { value: boolean };
      const activateError = state.activateError as { value: string };
      const message = state.message as { value: string };

      await load();
      detailRef.value = createDetail({
        canActivateNow: true,
        activateBlockedReason: null
      });
      await nextTick();

      // Confirm dialog failure stays visible inside confirm dialog.
      requestConfirm("contract");
      expect(confirmationDialogVisible.value).toBe(true);
      expect(confirmError.value).toBe("");

      await confirm();
      expect(confirmationDialogVisible.value).toBe(true);
      expect(confirmError.value).toBe("批次版本已变化，请刷新后再确认");
      expect(message.value).toBe("");

      // Re-opening clears prior confirmError.
      requestConfirm("contract");
      expect(confirmError.value).toBe("");

      // Activate dialog failure stays visible inside activate dialog.
      requestActivate();
      expect(activationDialogVisible.value).toBe(true);
      expect(activateError.value).toBe("");

      await activate();
      expect(activationDialogVisible.value).toBe(true);
      expect(activateError.value).toBe("缺少财务专业确认，不能激活");
      expect(message.value).toBe("");

      // Re-opening clears prior activateError.
      requestActivate();
      expect(activateError.value).toBe("");
    } finally {
      scope.stop();
    }
  });

  it("deep-links directly to ?projectId=X&batchId=Y on initial load and when route query changes", async () => {
    runtime.route.query.projectId = "project-2";
    runtime.route.query.batchId = "batch-22";
    runtime.fetchDetail.mockImplementation(async (projectId: string, batchId: string) =>
      createDetail({ id: batchId, projectId, batchNo: `NO-${batchId}` })
    );

    const { scope, state } = setupPage();

    try {
      const load = state.load as () => Promise<void>;
      const selectedProjectId = state.selectedProjectId as { value: string };
      const detailRef = state.detail as { value: OperatingTakeoverDetailReadModel | null };

      await load();

      expect(selectedProjectId.value).toBe("project-2");
      expect(runtime.fetchDetail).toHaveBeenCalledWith("project-2", "batch-22");
      expect(detailRef.value?.id).toBe("batch-22");

      // Changing query to another project + batch opens the new target cleanly.
      runtime.route.query.projectId = "project-1";
      runtime.route.query.batchId = "batch-11";
      await nextTick();
      await vi.waitFor(() => {
        expect(detailRef.value?.id).toBe("batch-11");
      });

      expect(selectedProjectId.value).toBe("project-1");
      expect(runtime.fetchDetail).toHaveBeenCalledWith("project-1", "batch-11");
    } finally {
      scope.stop();
    }
  });

  it("displays row edit and draft dialog errors inside dialogs and populates counterparty options with unmatched fallback", async () => {
    runtime.route.query.projectId = "project-1";
    runtime.updateRow.mockRejectedValueOnce(new Error("接管行未通过业务校验：相对方不能为空"));

    const { scope, state } = setupPage();

    try {
      const load = state.load as () => Promise<void>;
      const detailRef = state.detail as { value: OperatingTakeoverDetailReadModel | null };
      const openRowEdit = state.openRowEdit as (row: OperatingTakeoverDetailReadModel["rows"][number]) => void;
      const saveRowEdit = state.saveRowEdit as () => Promise<void>;
      const rowEditDialogVisible = state.rowEditDialogVisible as { value: boolean };
      const rowEditError = state.rowEditError as { value: string };
      const editingEntryOptionsByField = state.editingEntryOptionsByField as {
        value: Record<string, Array<{ label: string; value: string }>>;
      };
      const draftDialogVisible = state.draftDialogVisible as { value: boolean };
      const draftSceneKey = state.draftSceneKey as { value: string };
      const draftDialogError = state.draftDialogError as { value: string };
      const openDraftCreate = state.openDraftCreate as () => void;
      const saveDraftRow = state.saveDraftRow as () => void;
      const message = state.message as { value: string };

      await load();
      const rowWithUnmatchedParty = {
        ...createDetail().rows[0],
        values: { businessRef: "第5期", counterpartyName: "昆明市西山区水务局" }
      };
      detailRef.value = createDetail({ rows: [rowWithUnmatchedParty] });
      await nextTick();

      openRowEdit(rowWithUnmatchedParty);
      expect(rowEditDialogVisible.value).toBe(true);
      expect(rowEditError.value).toBe("");
      await vi.waitFor(() => {
        expect(editingEntryOptionsByField.value.counterpartyName.length).toBe(2);
      });
      expect(editingEntryOptionsByField.value.counterpartyName).toEqual([
        { label: "昆明市西山区水务局（未在合作单位档案中）", value: "昆明市西山区水务局" },
        { label: "云南建投第一水利水电建设有限公司", value: "云南建投第一水利水电建设有限公司" }
      ]);

      await saveRowEdit();
      expect(rowEditDialogVisible.value).toBe(true);
      expect(rowEditError.value).toBe("接管行未通过业务校验：相对方不能为空");
      expect(message.value).toBe("");

      // Closing clears rowEditError.
      rowEditDialogVisible.value = false;
      await nextTick();
      expect(rowEditError.value).toBe("");

      // Draft dialog error also stays inside draft dialog.
      openDraftCreate();
      draftSceneKey.value = "";
      saveDraftRow();
      expect(draftDialogVisible.value).toBe(true);
      expect(draftDialogError.value).toBe("请选择接管场景");
      expect(message.value).toBe("");
    } finally {
      scope.stop();
    }
  });

  it("renders inline dialog error alerts inside confirmation, activation, row edit, and draft dialogs", () => {
    const source = readFileSync(
      new URL("./ProjectOperatingTakeoverPage.vue", import.meta.url),
      "utf8"
    );
    const confirmDialogMatch = source.match(
      /<t-dialog[\s\S]*?v-model:visible="confirmationDialogVisible"[\s\S]*?<\/t-dialog>/
    );
    const activateDialogMatch = source.match(
      /<t-dialog[\s\S]*?v-model:visible="activationDialogVisible"[\s\S]*?<\/t-dialog>/
    );
    const rowEditDialogMatch = source.match(
      /<t-dialog[\s\S]*?v-model:visible="rowEditDialogVisible"[\s\S]*?<\/t-dialog>/
    );
    const draftDialogMatch = source.match(
      /<t-dialog[\s\S]*?v-model:visible="draftDialogVisible"[\s\S]*?<\/t-dialog>/
    );

    expect(confirmDialogMatch?.[0]).toContain('v-if="confirmError"');
    expect(confirmDialogMatch?.[0]).toContain(':message="confirmError"');
    expect(activateDialogMatch?.[0]).toContain('v-if="activateError"');
    expect(activateDialogMatch?.[0]).toContain(':message="activateError"');
    expect(rowEditDialogMatch?.[0]).toContain('v-if="rowEditError"');
    expect(rowEditDialogMatch?.[0]).toContain(':message="rowEditError"');
    expect(rowEditDialogMatch?.[0]).toContain("合作单位档案");
    expect(rowEditDialogMatch?.[0]).toContain(':options-by-field="editingEntryOptionsByField"');
    expect(draftDialogMatch?.[0]).toContain('v-if="draftDialogError"');
    expect(draftDialogMatch?.[0]).toContain(':message="draftDialogError"');
    expect(draftDialogMatch?.[0]).toContain("合作单位档案");
    expect(draftDialogMatch?.[0]).toContain(':options-by-field="draftEntryOptionsByField"');
    expect(source).toContain(':disabled="actionSubmitting || !canActivateNow"');
    expect(source).toContain("confirmationStatusTags");
  });

  it("prompts for confirmation before switching takeover scene when unsaved draft rows or Excel exist", async () => {
    runtime.route.query.projectId = "project-1";
    runtime.fetchCapability.mockResolvedValue({
      projectId: "project-1",
      scenes: [
        {
          key: "owner_settlement",
          name: "业主历史结算",
          description: "历史业主结算",
          version: 1,
          requiredProfessions: ["contract", "finance"],
          fields: []
        },
        {
          key: "historical_cost",
          name: "历史成本补录",
          description: "历史成本",
          version: 1,
          requiredProfessions: ["finance"],
          fields: []
        }
      ],
      actions: { create: true, manage: true, confirm: true, activate: true, file_upload: true },
      availableActions: ["create", "manage", "confirm", "activate", "file_upload"],
      confirmationProfessions: { contract: true, finance: false }
    });

    const source = readFileSync(
      new URL("./ProjectOperatingTakeoverPage.vue", import.meta.url),
      "utf8"
    );
    expect(source).toContain('data-testid="takeover-scene-select"');
    expect(source).toContain('data-testid="takeover-scene-switch-dialog"');

    const { scope, state } = setupPage();
    try {
      const load = state.load as () => Promise<void>;
      const selectedSceneKey = state.selectedSceneKey as { value: string };
      const draftRows = state.draftRows as {
        value: Array<{ sceneKey: string; values: Record<string, unknown> }>;
      };
      const sceneSwitchDialogVisible = state.sceneSwitchDialogVisible as { value: boolean };
      const handleSceneSelectChange = state.handleSceneSelectChange as (next: string) => void;
      const cancelSceneSwitch = state.cancelSceneSwitch as () => void;
      const confirmSceneSwitch = state.confirmSceneSwitch as () => void;

      await load();
      expect(selectedSceneKey.value).toBe("owner_settlement");

      // Without draft content, scene switches immediately without dialog
      handleSceneSelectChange("historical_cost");
      await nextTick();
      expect(sceneSwitchDialogVisible.value).toBe(false);
      expect(selectedSceneKey.value).toBe("historical_cost");

      // With unsaved draft rows, switching scene opens confirmation and keeps draft intact
      draftRows.value = [{ sceneKey: "historical_cost", values: { businessRef: "COST-001", amountYuan: "1200.00" } }];
      handleSceneSelectChange("owner_settlement");
      await nextTick();
      expect(sceneSwitchDialogVisible.value).toBe(true);
      expect(selectedSceneKey.value).toBe("historical_cost");
      expect(draftRows.value).toHaveLength(1);

      // Cancelling preserves scene and draft rows
      cancelSceneSwitch();
      await nextTick();
      expect(sceneSwitchDialogVisible.value).toBe(false);
      expect(selectedSceneKey.value).toBe("historical_cost");
      expect(draftRows.value).toHaveLength(1);

      // Confirming switches scene and clears draft rows cleanly
      handleSceneSelectChange("owner_settlement");
      expect(sceneSwitchDialogVisible.value).toBe(true);
      confirmSceneSwitch();
      await nextTick();
      expect(sceneSwitchDialogVisible.value).toBe(false);
      expect(selectedSceneKey.value).toBe("owner_settlement");
      expect(draftRows.value).toEqual([]);
    } finally {
      scope.stop();
    }
  });
});
