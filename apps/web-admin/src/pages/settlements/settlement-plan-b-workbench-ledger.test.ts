import type { ContractRelationshipLedger, ContractRelationshipLedgerRow, RoleKey } from "@jiangkong/shared-domain";
import { createSSRApp, defineComponent, effectScope, h, nextTick, reactive } from "vue";
import { renderToString } from "vue/server-renderer";
import { createMemoryHistory, createRouter } from "vue-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../../auth/auth.store";
import { webAdminRoutes } from "../../routes/route-records";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import type { SettlementWorkbenchUnifiedRow } from "../../api/settlement-core.api";

const runtime = vi.hoisted(() => ({
  mountedHooks: [] as Array<() => unknown>,
  fetchSettlementWorkbenchUnified: vi.fn(),
  fetchSettlementLedgerCrossCounts: vi.fn(),
  exportSettlementWorkbenchUnified: vi.fn(),
  fetchContractRelationshipLedger: vi.fn(),
  exportContractRelationshipLedger: vi.fn(),
  fetchProjects: vi.fn(),
  fetchActiveCompanyEntities: vi.fn(),
  fetchProjectOperatingProfile: vi.fn(),
  deleteSignedSettlement: vi.fn(),
  fetchSignedSettlementOverview: vi.fn(),
  routerPush: vi.fn(),
  routerReplace: vi.fn()
}));

const routeState = reactive<{
  path: string;
  params: Record<string, string>;
  query: Record<string, string>;
  hash: string;
}>({
  path: "/结算工作台",
  params: {},
  query: {},
  hash: ""
});

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onMounted: (fn: () => unknown) => {
      runtime.mountedHooks.push(fn);
    },
    onBeforeUnmount: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRoute: () => routeState,
    useRouter: () => ({
      push: runtime.routerPush,
      replace: runtime.routerReplace,
      resolve: (to: unknown) => ({ href: typeof to === "string" ? to : "/resolved" })
    })
  };
});

vi.mock("../../api/core-flow-read.api", () => ({
  fetchSettlementWorkbenchUnified: runtime.fetchSettlementWorkbenchUnified,
  fetchSettlementLedgerCrossCounts: runtime.fetchSettlementLedgerCrossCounts,
  exportSettlementWorkbenchUnified: runtime.exportSettlementWorkbenchUnified,
  fetchProjects: runtime.fetchProjects,
  saveBlob: vi.fn()
}));

vi.mock("../../api/contract-relationship-ledger.api", () => ({
  fetchContractRelationshipLedger: runtime.fetchContractRelationshipLedger,
  exportContractRelationshipLedger: runtime.exportContractRelationshipLedger
}));

vi.mock("../../api/company-entity.api", () => ({
  fetchActiveCompanyEntities: runtime.fetchActiveCompanyEntities
}));

vi.mock("../../api/project-operating-profile.api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/project-operating-profile.api")>();
  return {
    ...actual,
    fetchProjectOperatingProfile: runtime.fetchProjectOperatingProfile
  };
});

vi.mock("../../api/signed-contract-settlement.api", () => ({
  deleteSignedSettlement: runtime.deleteSignedSettlement,
  fetchSignedSettlementOverview: runtime.fetchSignedSettlementOverview
}));

vi.mock("tdesign-vue-next", () => ({
  MessagePlugin: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn()
  }
}));

import SettlementListPage from "./SettlementListPage.vue";
import SignedSettlementLedgerPage from "./SignedSettlementLedgerPage.vue";
import FullSettlementLedgerPanel from "./components/FullSettlementLedgerPanel.vue";

function createStub(name: string, tag = "div") {
  return defineComponent({
    name,
    inheritAttrs: false,
    setup(_props, { attrs, slots }) {
      return () =>
        h(tag, { "data-stub": name, ...attrs }, [
          slots.default?.(),
          slots.suffix?.(),
          ...(name === "TTable" ? [] : [slots.operation?.()])
        ]);
    }
  });
}

function setupAuth(roleKeys: RoleKey[], globalRoleKeys: RoleKey[] = []) {
  const registry = createStoreRegistry();
  setActiveStoreRegistry(registry);
  const auth = useAuthStore();
  auth.user = {
    id: "user-p3-test",
    name: "测试账号",
    phone: null,
    mustChangePassword: false,
    roleKeys,
    globalRoleKeys
  };
  return registry;
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

function runSetup<T>(component: unknown, props: Record<string, unknown> = {}) {
  const scope = effectScope();
  const setupFn = (
    component as {
      setup: (p: Record<string, unknown>, ctx: { emit: () => void; expose: () => void }) => T;
    }
  ).setup;
  const vm = scope.run(() => setupFn(props, { emit: () => undefined, expose: () => undefined }))!;
  return { scope, vm };
}

async function renderSsr(
  component: unknown,
  props: Record<string, unknown>,
  roleKeys: RoleKey[],
  globalRoleKeys: RoleKey[] = []
) {
  const registry = setupAuth(roleKeys, globalRoleKeys);
  const router = createRouter({ history: createMemoryHistory(), routes: webAdminRoutes });
  await router.push(routeState.path);
  await router.isReady();
  const app = createSSRApp({ render: () => h(component as never, props) });
  app.use(registry);
  app.use(router);
  for (const name of [
    "TButton",
    "TInput",
    "TSelect",
    "TDatePicker",
    "TCard",
    "TTabs",
    "TTabPanel",
    "TTag",
    "TTooltip",
    "TPopup",
    "TAlert",
    "TCheckbox",
    "TInputNumber",
    "TPagination",
    "TEmpty",
    "TSpace",
    "TRadioGroup",
    "TRadioButton",
    "TRadio",
    "TDialog",
    "TDropdown",
    "TTextarea",
    "TDescriptions",
    "TDescriptionsItem",
    "TLoading",
    "TLink",
    "TTable",
    "TForm",
    "TFormItem"
  ]) {
    app.component(name, createStub(name));
  }
  return renderToString(app);
}

function makeUnifiedRow(overrides: Partial<SettlementWorkbenchUnifiedRow> = {}): SettlementWorkbenchUnifiedRow {
  return {
    rowKey: "signed_contract_settlement:scs-1",
    recordKind: "signed_contract_settlement",
    entityId: "scs-1",
    settlementId: "scs-1",
    sourceMode: "signed_settlement",
    sourceModeLabel: "已签结算登记",
    relationship: "inside",
    relationshipLabel: "表内下游",
    direction: "positive",
    code: "JS-2026-001",
    title: "一号分包合同 12月已签结算",
    period: "2026-12",
    projectId: "proj-1",
    projectName: "西山区新运粮河项目",
    projectContractingMode: "external_construction_enterprise",
    contractKind: "downstream",
    contractId: "con-1",
    contractNo: "HT-2026-001",
    contractName: "钢材供应合同",
    signingParty: "建工总包公司",
    counterparty: "云南建材有限公司",
    settlementCategory: "progress",
    settlementCategoryLabel: "进度结算",
    amountCents: "5760000",
    amountYuan: "57600.0000",
    amountDisplay: "¥57,600.00",
    payableAmountYuan: "57600.0000",
    retentionWithheldYuan: "0.0000",
    deductionAmountYuan: "0.0000",
    status: "pending_review",
    statusLabel: "待合同主管复核",
    bucket: "in_progress",
    stage: "pending_review",
    stageLabel: "待合同主管复核",
    currentHandlerLabel: "合同主管",
    currentHandlerNames: ["合同主管"],
    currentHandlerMode: "single",
    isMyTurn: true,
    returnReason: null,
    ownerUserId: "u-staff",
    ownerName: "合同经办",
    createdAt: "2026-12-20T08:00:00.000Z",
    updatedAt: "2026-12-21T09:30:00.000Z",
    targetPath: "/结算工作台/已签登记?projectId=proj-1&settlementId=scs-1",
    primaryActionLabel: "去复核",
    canDeleteDraft: false,
    draftRevision: 2,
    ...overrides
  };
}

function makeLedgerRow(overrides: Partial<ContractRelationshipLedgerRow> = {}): ContractRelationshipLedgerRow {
  return {
    id: "set-row-1",
    projectId: "proj-1",
    projectName: "西山区新运粮河项目",
    section: "settlements",
    relationship: "inside",
    relationshipLabel: "表内下游",
    sourceMode: "signed_settlement",
    reference: "JS-2026-101",
    name: "幕墙分包合同",
    signingParty: "建工总包公司",
    counterparty: "幕墙班组",
    companyEntityId: "co-1",
    actualPayer: null,
    initiatorName: "合同经办",
    amountYuan: "120000.5005",
    amountCents: null,
    amountLabel: "确认结算",
    occurredAt: "2026-12-18",
    createdAt: "2026-12-18T02:00:00.000Z",
    statusLabel: "已复核入账",
    accountingEffect: "确认表内下游结算",
    detailPath: "/结算工作台/已签登记?projectId=proj-1&settlementId=set-row-1",
    ...overrides
  };
}

describe("Plan B Phase 3 — Settlement Workbench & Pure Read-only Ledger", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    runtime.mountedHooks.length = 0;
    routeState.path = "/结算工作台";
    routeState.query = {};
    routeState.params = {};
    Object.defineProperty(globalThis, "window", {
      value: {
        matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      },
      configurable: true,
      writable: true
    });
    runtime.fetchProjects.mockResolvedValue([
      { id: "proj-1", code: "P01", name: "西山区新运粮河项目" },
      { id: "proj-self", code: "P02", name: "自营总包项目" }
    ]);
    runtime.fetchActiveCompanyEntities.mockResolvedValue([
      { id: "co-1", name: "云南建工主体一公司" }
    ]);
    runtime.fetchProjectOperatingProfile.mockImplementation(async (projectId: string) => ({
      projectId,
      contractingMode: projectId === "proj-self" ? "self_operated" : "external_construction_enterprise"
    }));
    runtime.fetchSettlementWorkbenchUnified.mockResolvedValue({
      items: [makeUnifiedRow()],
      meta: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
      viewCounts: { in_progress: 4, my_drafts: 2, returned_for_revision: 1, ended: 3 },
      stageCounts: {
        pending_review: 2,
        pending_confirm: 2,
        legacy_in_progress: 0,
        returned_for_revision: 1
      },
      effectiveCrossCount: {
        canReadLedger: true,
        effectiveTotal: 18,
        effectiveByCategory: { inside: 10, outside: 3, upward: 2, owner: 3 },
        unclassifiedCount: 0
      }
    });
    runtime.fetchSettlementLedgerCrossCounts.mockResolvedValue({
      effectiveTotal: 18,
      effectiveByCategory: { inside: 10, outside: 3, upward: 2, owner: 3 },
      unclassifiedCount: 0,
      inProgressTotal: 4,
      inProgressByStage: { pending_review: 2, pending_confirm: 2, legacy_in_progress: 0 }
    });
    runtime.fetchContractRelationshipLedger.mockResolvedValue({
      readAt: "2026-12-30T00:00:00.000Z",
      companies: [{ id: "co-1", name: "云南建工主体一公司" }],
      rows: [makeLedgerRow()],
      totals: [
        {
          relationship: "inside",
          label: "表内下游",
          knownAmountCents: "12000050",
          knownAmountYuan: "120000.5005",
          unknownAmountCount: 0,
          count: 1
        }
      ],
      notice: ""
    } satisfies ContractRelationshipLedger);
  });

  it("renders V3 4-tab SettlementListPage without legacy 待归档/已生效/全部结算 tabs, hides 旧流程在办 when 0, and links cross-bar with projectId", async () => {
    setupAuth(["contract_director", "contract_staff"], ["contract_director"]);
    const { scope, vm } = runSetup<{
      workbenchTabs: { value: Array<{ value: string; label: string; count?: number }> };
      stageSummaryPills: { value: Array<{ key: string; label: string; count: number; active: boolean }> };
      serverFilters: { projectId: string; relationship: string; direction: string; stage: string; sort: string };
      formalLedgerRouteLocation: { value: { path: string; query?: Record<string, string> } };
      activeUnifiedColumns: { value: Array<{ key: string; required?: boolean; defaultVisible?: boolean }> };
      activeTab: { value: string };
      handleStagePillClick: (key: string) => void;
      loadUnifiedWorkbench: () => Promise<void>;
    }>(SettlementListPage);

    await vm.loadUnifiedWorkbench();
    await flush();

    // 4 Plan B tabs only (no 待归档 / 已生效 / 全部结算)
    expect(vm.workbenchTabs.value.map((t) => t.value)).toEqual([
      "in_progress",
      "my_drafts",
      "returned_for_revision",
      "ended"
    ]);
    expect(vm.workbenchTabs.value.map((t) => t.label)).toEqual([
      "办理中",
      "我的草稿",
      "退回待修改",
      "已结束/已作废"
    ]);

    // Stage pills cover in-progress stages only (without duplicating returned_for_revision tab) and omit 旧流程在办 when 0
    expect(vm.stageSummaryPills.value.map((p) => p.key)).toEqual([
      "pending_review",
      "pending_confirm"
    ]);
    expect(vm.stageSummaryPills.value.map((p) => p.label)).not.toContain("待归档");
    expect(vm.stageSummaryPills.value.map((p) => p.label)).not.toContain("退回待修改");

    // Clicking pending_review pill filters stage=pending_review
    vm.handleStagePillClick("pending_review");
    await flush();
    expect(runtime.fetchSettlementWorkbenchUnified).toHaveBeenLastCalledWith(
      expect.objectContaining({ view: "in_progress", stage: "pending_review" })
    );

    // Switching to returned_for_revision tab forces returnReason visible
    vm.activeTab.value = "returned_for_revision";
    await flush();
    expect(vm.activeTab.value).toBe("returned_for_revision");
    const returnCol = vm.activeUnifiedColumns.value.find((c) => c.key === "returnReason");
    expect(returnCol?.required).toBe(true);
    expect(returnCol?.defaultVisible).toBe(true);

    // Cross-bar link preserves projectId
    vm.serverFilters.projectId = "proj-1";
    await flush();
    expect(vm.formalLedgerRouteLocation.value).toEqual({
      path: "/结算台账",
      query: { projectId: "proj-1" }
    });

    scope.stop();
  });

  it("shows 旧流程在办 pill when legacy_in_progress > 0, hides outside/upward on self-operated project, and opens readonly summary for empty targetPath", async () => {
    runtime.fetchSettlementWorkbenchUnified.mockResolvedValue({
      items: [
        makeUnifiedRow({
          rowKey: "affiliate_settlement_fact:aff-1",
          recordKind: "affiliate_settlement_fact",
          sourceMode: "affiliate_settlement_record",
          sourceModeLabel: "表外/对上结算待确认",
          relationship: "outside",
          relationshipLabel: "表外下游",
          direction: "negative",
          amountYuan: "-123.4567",
          amountDisplay: "-¥123.4567",
          stage: "pending_confirm",
          targetPath: "",
          primaryActionLabel: ""
        })
      ],
      meta: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
      viewCounts: { in_progress: 2, my_drafts: 0, returned_for_revision: 0, ended: 0 },
      stageCounts: {
        pending_review: 0,
        pending_confirm: 1,
        legacy_in_progress: 1,
        returned_for_revision: 0
      },
      effectiveCrossCount: {
        canReadLedger: false,
        effectiveTotal: 0,
        effectiveByCategory: { inside: 0, outside: 0, upward: 0, owner: 0 },
        unclassifiedCount: 0
      }
    });

    setupAuth(["material_staff"], []);
    const { scope, vm } = runSetup<{
      stageSummaryPills: { value: Array<{ key: string; label: string; count: number }> };
      workbenchTabs: { value: Array<{ value: string }> };
      showFormalLedgerCrossLink: { value: boolean };
      relationshipSelectOptions: { value: Array<{ value: string }> };
      serverFilters: { projectId: string; relationship: string };
      readonlySummaryVisible: { value: boolean };
      readonlySummaryRow: { value: SettlementWorkbenchUnifiedRow | null };
      workbenchPageFootData: { value: Array<Record<string, unknown>> };
      hasUnifiedTargetPath: (row: SettlementWorkbenchUnifiedRow) => boolean;
      resolvedActionLabel: (row: SettlementWorkbenchUnifiedRow) => string;
      handleUnifiedRowClick: (ctx: { row: SettlementWorkbenchUnifiedRow }) => void;
      loadUnifiedWorkbench: () => Promise<void>;
    }>(SettlementListPage);

    await vm.loadUnifiedWorkbench();
    await flush();

    // Non-registration & non-ledger role: no my_drafts tab, no cross-link to /结算台账
    expect(vm.workbenchTabs.value.map((t) => t.value)).toEqual([
      "in_progress",
      "returned_for_revision",
      "ended"
    ]);
    expect(vm.showFormalLedgerCrossLink.value).toBe(false);

    // legacy_in_progress > 0 displays 旧流程在办 pill
    expect(vm.stageSummaryPills.value.map((p) => p.key)).toContain("legacy_in_progress");

    // Empty targetPath triggers 查看摘要 and opens readonly dialog on click
    const affRow = makeUnifiedRow({ targetPath: "", primaryActionLabel: "" });
    expect(vm.hasUnifiedTargetPath(affRow)).toBe(false);
    expect(vm.resolvedActionLabel(affRow)).toBe("查看摘要");
    vm.handleUnifiedRowClick({ row: affRow });
    expect(vm.readonlySummaryVisible.value).toBe(true);
    expect(vm.readonlySummaryRow.value?.rowKey).toBe(affRow.rowKey);

    // 4-decimal negative footer total preserved accurately
    expect(vm.workbenchPageFootData.value[0]?.amountDisplay).toBe("-¥123.4567");

    // Switching to self-operated project clears outside/upward relationship and hides them
    setupAuth(["contract_director"], ["contract_director"]);
    const selfSetup = runSetup<{
      serverFilters: { projectId: string; relationship: string };
      relationshipSelectOptions: { value: Array<{ value: string }> };
      isSelectedProjectSelfOperated: { value: boolean };
    }>(SettlementListPage);
    selfSetup.vm.serverFilters.relationship = "outside";
    selfSetup.vm.serverFilters.projectId = "proj-self";
    await flush();
    expect(selfSetup.vm.isSelectedProjectSelfOperated.value).toBe(true);
    expect(selfSetup.vm.relationshipSelectOptions.value.map((o) => o.value)).toEqual([
      "",
      "inside",
      "owner"
    ]);
    expect(selfSetup.vm.serverFilters.relationship).toBe("");

    selfSetup.scope.stop();
    scope.stop();
  });

  it("preserves initial URL ?sort= and deletes signed settlement drafts from 我的草稿", async () => {
    routeState.query = { view: "my_drafts", sort: "amount:desc" };
    runtime.fetchSignedSettlementOverview.mockResolvedValue({
      name: "钢材采购合同",
      party: "建工公司",
      counterparty: "甲供应商",
      confirmedYuan: "0.0000",
      canRegister: true
    });
    runtime.deleteSignedSettlement.mockResolvedValue({ id: "scs-draft-1", deleted: true, state: "draft" });

    setupAuth(["contract_staff"], []);
    const { scope, vm } = runSetup<{
      serverFilters: { sort: string };
      requestDeleteDraft: (row: SettlementWorkbenchUnifiedRow) => void;
      confirmDeleteDraft: () => Promise<void>;
      exportCurrentWorkbench: () => Promise<void>;
      loadUnifiedWorkbench: () => Promise<void>;
    }>(SettlementListPage);

    expect(vm.serverFilters.sort).toBe("amount:desc");
    await vm.loadUnifiedWorkbench();
    await flush();
    expect(runtime.fetchSettlementWorkbenchUnified).toHaveBeenLastCalledWith(
      expect.objectContaining({ view: "my_drafts", sort: "amount:desc" })
    );

    const draftRow = makeUnifiedRow({
      entityId: "scs-draft-1",
      bucket: "my_drafts",
      stage: "draft",
      canDeleteDraft: true,
      draftRevision: 3
    });
    vm.requestDeleteDraft(draftRow);
    await vm.confirmDeleteDraft();
    expect(runtime.deleteSignedSettlement).toHaveBeenCalledWith("proj-1", {
      id: "scs-draft-1",
      revision: 3
    });

    await vm.exportCurrentWorkbench();
    expect(runtime.exportSettlementWorkbenchUnified).toHaveBeenCalledWith(
      expect.objectContaining({
        view: "my_drafts",
        sort: "amount:desc",
        columns: expect.arrayContaining(["code", "title", "directionLabel", "amountNumeric"])
      })
    );
    scope.stop();
  });

  it("FullSettlementLedgerPanel enforces Plan B S2 pure read-only header/actions, self-operated hiding, unclassified alert, companyEntityId/asOf export sync, and B19 safe links", async () => {
    routeState.path = "/结算台账";
    runtime.fetchContractRelationshipLedger.mockResolvedValue({
      readAt: "2026-12-30T00:00:00.000Z",
      companies: [{ id: "co-1", name: "云南建工主体一公司" }],
      rows: [
        makeLedgerRow({ id: "r-in", relationship: "inside" }),
        makeLedgerRow({
          id: "r-owner",
          relationship: "owner",
          sourceMode: "post_sign_record",
          detailPath: "/业主结算与收款?projectId=proj-1"
        }),
        makeLedgerRow({
          id: "r-out",
          relationship: "outside",
          sourceMode: "post_sign_record",
          detailPath: "/项目经营?projectId=proj-1&tab=affiliate-business&subTab=settlement"
        }),
        makeLedgerRow({
          id: "r-unclassified",
          relationship: "unclassified",
          sourceMode: "post_sign_record",
          detailPath: ""
        })
      ],
      totals: [
        { relationship: "inside", label: "表内下游", knownAmountCents: "10000", knownAmountYuan: "100.00", unknownAmountCount: 0, count: 1 },
        { relationship: "outside", label: "表外下游", knownAmountCents: "20000", knownAmountYuan: "200.00", unknownAmountCount: 0, count: 1 },
        { relationship: "upward", label: "对上应收", knownAmountCents: "0", knownAmountYuan: "0.00", unknownAmountCount: 0, count: 0 },
        { relationship: "owner", label: "业主收入", knownAmountCents: "30000", knownAmountYuan: "300.00", unknownAmountCount: 0, count: 1 },
        { relationship: "unclassified", label: "待确认分类", knownAmountCents: "5000", knownAmountYuan: "50.00", unknownAmountCount: 0, count: 1 }
      ],
      notice: ""
    } satisfies ContractRelationshipLedger);

    // 1. SSR check for pure read-only header (no duplicate 查看办理中 button, keeps bottom cross-link) & zero 新建/发起付款 buttons
    const ledgerHtml = await renderSsr(SignedSettlementLedgerPage, {}, ["contract_director"], ["contract_director"]);
    expect(ledgerHtml).toContain("结算台账");
    expect(ledgerHtml).not.toContain("settlement-ledger-in-progress-link");
    expect(ledgerHtml).toContain("前往结算工作台跟进 →");
    expect(ledgerHtml).toContain("导出当前筛选");
    expect(ledgerHtml).not.toContain("已签结算登记");
    expect(ledgerHtml).not.toContain("发起付款");

    // 2. Setup check: cross-counts, unclassified alert math, companyEntityId + asOf sync, self-operated hiding
    setupAuth(["contract_director"], ["contract_director"]);
    const { scope, vm } = runSetup<{
      filters: { projectId: string; relationship: string; companyEntityId: string; asOf: string };
      subtotalCards: { value: Array<{ key: string; count: number }> };
      unclassifiedCount: { value: number };
      displayedRows: { value: ContractRelationshipLedgerRow[] };
      categoryOptions: { value: Array<{ value: string }> };
      inProgressTotalDisplay: { value: number };
      effectiveTotalDisplay: { value: number };
      formatRowAmount: (row: ContractRelationshipLedgerRow) => string;
      rowDetailTarget: (row: ContractRelationshipLedgerRow) => string | null;
      toggleUnclassifiedFilter: () => void;
      loadLedger: () => Promise<void>;
      exportFilteredLedger: () => Promise<void>;
    }>(FullSettlementLedgerPanel, { canExportLedger: true });

    await vm.loadLedger();
    await flush();

    // P2-1: Unified negative & high-precision currency formatting (sign before ¥ + thousand separators)
    expect(vm.formatRowAmount(makeLedgerRow({ amountYuan: "-25.5001", amountCents: null }))).toBe("-¥25.5001");
    expect(vm.formatRowAmount(makeLedgerRow({ amountYuan: "1234567890123456.7890", amountCents: null }))).toBe(
      "¥1,234,567,890,123,456.7890"
    );

    // 4 card counts (1+1+0+1=3) + unclassifiedCount (1) === total rows (4)
    const cardTotal = vm.subtotalCards.value.reduce((acc, card) => acc + card.count, 0);
    expect(cardTotal + vm.unclassifiedCount.value).toBe(vm.displayedRows.value.length);
    expect(vm.inProgressTotalDisplay.value).toBe(4);
    expect(vm.effectiveTotalDisplay.value).toBe(18);

    // Toggle unclassified filter shows only the unclassified row
    vm.toggleUnclassifiedFilter();
    expect(vm.filters.relationship).toBe("unclassified");
    expect(vm.displayedRows.value.map((r) => r.id)).toEqual(["r-unclassified"]);
    vm.toggleUnclassifiedFilter();
    expect(vm.filters.relationship).toBe("");

    // companyEntityId + asOf forwarded cleanly to both loadLedger and exportContractRelationshipLedger
    vm.filters.companyEntityId = "co-1";
    vm.filters.asOf = "2026-12-25";
    vm.filters.relationship = "owner";
    await vm.loadLedger();
    expect(runtime.fetchContractRelationshipLedger).toHaveBeenLastCalledWith(
      expect.objectContaining({
        section: "settlements",
        companyEntityId: "co-1",
        asOf: "2026-12-25"
      })
    );
    await vm.exportFilteredLedger();
    expect(runtime.exportContractRelationshipLedger).toHaveBeenLastCalledWith(
      expect.objectContaining({
        section: "settlements",
        relationship: "owner",
        companyEntityId: "co-1",
        asOf: "2026-12-25"
      })
    );

    // Self-operated project truly hides outside & upward cards and category options
    vm.filters.relationship = "outside";
    vm.filters.projectId = "proj-self";
    await flush();
    expect(runtime.fetchSettlementLedgerCrossCounts).toHaveBeenLastCalledWith({ projectId: "proj-self" });
    expect(vm.subtotalCards.value.map((c) => c.key)).toEqual(["inside", "owner"]);
    expect(vm.categoryOptions.value.map((o) => o.value)).not.toContain("outside");
    expect(vm.categoryOptions.value.map((o) => o.value)).not.toContain("upward");
    expect(vm.filters.relationship).toBe("");

    // B19 link resolution for contract_director (has /项目经营, /业主结算与收款, /结算工作台/已签登记)
    expect(vm.rowDetailTarget(makeLedgerRow({ relationship: "owner", detailPath: "/合同工作台/已签补录?type=owner&projectId=proj-1" }))).toBe(
      "/业主结算与收款?projectId=proj-1"
    );
    expect(vm.rowDetailTarget(makeLedgerRow({ relationship: "outside", detailPath: "/合同工作台/已签补录?type=outside&projectId=proj-1" }))).toBe(
      "/项目经营?projectId=proj-1&tab=affiliate-business&subTab=settlement"
    );
    expect(vm.rowDetailTarget(makeLedgerRow({ detailPath: "" }))).toBeNull();

    scope.stop();

    // 3. Role without /项目经营 or /结算工作台/已签登记 (e.g. budget_staff): never jumps to 403 route -> returns null for readonly summary dialog
    setupAuth(["budget_staff"], []);
    const budgetSetup = runSetup<{
      rowDetailTarget: (row: ContractRelationshipLedgerRow) => string | null;
    }>(FullSettlementLedgerPanel, { canExportLedger: false });

    expect(
      budgetSetup.vm.rowDetailTarget(
        makeLedgerRow({
          relationship: "outside",
          detailPath: "/项目经营?projectId=proj-1&tab=affiliate-business&subTab=settlement"
        })
      )
    ).toBeNull();
    expect(
      budgetSetup.vm.rowDetailTarget(
        makeLedgerRow({
          relationship: "inside",
          sourceMode: "signed_settlement",
          detailPath: "/结算工作台/已签登记?projectId=proj-1&settlementId=set-row-1"
        })
      )
    ).toBeNull();
    budgetSetup.scope.stop();

    // 4. Finance director (has ledger access but NOT contract_staff/contract_director) must also NOT jump to /结算工作台/已签登记 (403 on SignedContractSettlementService.authorize)
    setupAuth(["finance_director"], ["finance_director"]);
    const financeSetup = runSetup<{
      rowDetailTarget: (row: ContractRelationshipLedgerRow) => string | null;
    }>(FullSettlementLedgerPanel, { canExportLedger: true });
    expect(
      financeSetup.vm.rowDetailTarget(
        makeLedgerRow({
          relationship: "inside",
          sourceMode: "signed_settlement",
          detailPath: "/结算工作台/已签登记?projectId=proj-1&settlementId=set-row-1"
        })
      )
    ).toBeNull();
    expect(
      financeSetup.vm.rowDetailTarget({
        ...makeLedgerRow({ relationship: "inside", sourceMode: "signed_settlement" }),
        detailPath: undefined as unknown as string
      })
    ).toBeNull();
    financeSetup.scope.stop();
  });

  it("FullSettlementLedgerPanel tolerates empty {} responses safely and reconciles URL ?sort= with persisted localStorage sort", async () => {
    const storageMap = new Map<string, string>();
    const fakeStorage = {
      getItem: (key: string) => storageMap.get(key) ?? null,
      setItem: (key: string, val: string) => { storageMap.set(key, val); },
      removeItem: (key: string) => { storageMap.delete(key); },
      clear: () => { storageMap.clear(); }
    };
    Object.defineProperty(globalThis, "window", {
      value: {
        ...(globalThis.window as unknown as Record<string, unknown>),
        localStorage: fakeStorage
      },
      configurable: true,
      writable: true
    });

    // 1. Empty `{}` payload does not throw TypeError on rows/totals/companies
    routeState.path = "/结算台账";
    routeState.query = {};
    runtime.fetchContractRelationshipLedger.mockResolvedValueOnce({} as unknown as ContractRelationshipLedger);
    setupAuth(["contract_director"], ["contract_director"]);
    const emptySetup = runSetup<{
      displayedRows: { value: ContractRelationshipLedgerRow[] };
      subtotalCards: { value: Array<{ key: string; count: number }> };
      unclassifiedCount: { value: number };
      companyEntityOptions: { value: Array<{ value: string; label: string }> };
      loadLedger: () => Promise<void>;
    }>(FullSettlementLedgerPanel, { canExportLedger: true });
    await emptySetup.vm.loadLedger();
    await flush();
    expect(emptySetup.vm.displayedRows.value).toEqual([]);
    expect(emptySetup.vm.unclassifiedCount.value).toBe(0);
    expect(emptySetup.vm.subtotalCards.value.every((c) => c.count === 0)).toBe(true);
    expect(emptySetup.vm.companyEntityOptions.value.length).toBeGreaterThanOrEqual(1);
    emptySetup.scope.stop();

    // 2. Persisted localStorage sort (amount:asc) syncs to filters.sort when URL has no ?sort=
    storageMap.set(
      "jiangkong:web-admin:table:full-settlement-ledger:v2:user-p3-test",
      JSON.stringify({
        query: "",
        sort: { key: "amount", direction: "asc" }
      })
    );
    routeState.query = {};
    setupAuth(["contract_director"], ["contract_director"]);
    const persistedSetup = runSetup<{
      filters: { sort: string };
      tablePrefs: { sort: { value: { key: string; direction: string } | null } };
      loadLedger: () => Promise<void>;
    }>(FullSettlementLedgerPanel, { canExportLedger: true });
    expect(persistedSetup.vm.filters.sort).toBe("amount:asc");
    expect(persistedSetup.vm.tablePrefs.sort.value).toEqual({ key: "amount", direction: "asc" });
    await persistedSetup.vm.loadLedger();
    expect(runtime.fetchContractRelationshipLedger).toHaveBeenLastCalledWith(
      expect.objectContaining({ section: "settlements", sort: "amount:asc" })
    );
    persistedSetup.scope.stop();

    // 3. Explicit URL ?sort=project:asc overrides persisted localStorage sort and updates tablePrefs.sort
    routeState.query = { sort: "project:asc" };
    setupAuth(["contract_director"], ["contract_director"]);
    const urlOverrideSetup = runSetup<{
      filters: { sort: string };
      tablePrefs: { sort: { value: { key: string; direction: string } | null } };
      loadLedger: () => Promise<void>;
    }>(FullSettlementLedgerPanel, { canExportLedger: true });
    expect(urlOverrideSetup.vm.filters.sort).toBe("project:asc");
    expect(urlOverrideSetup.vm.tablePrefs.sort.value).toEqual({ key: "projectName", direction: "asc" });
    await urlOverrideSetup.vm.loadLedger();
    expect(runtime.fetchContractRelationshipLedger).toHaveBeenLastCalledWith(
      expect.objectContaining({ section: "settlements", sort: "project:asc" })
    );
    urlOverrideSetup.scope.stop();
  });
});
