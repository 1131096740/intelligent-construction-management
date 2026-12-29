import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { createSSRApp, defineComponent, h, onServerPrefetch } from "vue";
import { renderToString } from "vue/server-renderer";
import { createMemoryHistory, createRouter } from "vue-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../../auth/auth.store";
import { webAdminRoutes } from "../../routes/route-records";

const mocks = vi.hoisted(() => ({
  fetchContractRelationshipLedger: vi.fn(),
  fetchSettlementWorkbenchUnified: vi.fn(),
  fetchSettlementLedgerCrossCounts: vi.fn(),
  fetchActiveCompanyEntities: vi.fn(),
  fetchProjectOperatingProfile: vi.fn(),
  fetchProjects: vi.fn()
}));

vi.mock("vue", async (original) => {
  const actual = await original<typeof import("vue")>();
  return {
    ...actual,
    onMounted: (fn: () => unknown) => {
      actual.onServerPrefetch(async () => {
        await fn();
        await Promise.resolve();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
  };
});

vi.mock("../../api/core-flow-read.api", () => ({
  fetchSettlementActionCapability: vi.fn(),
  fetchSettlementWorkbenchUnified: mocks.fetchSettlementWorkbenchUnified,
  fetchSettlementLedgerCrossCounts: mocks.fetchSettlementLedgerCrossCounts,
  exportSettlementWorkbenchUnified: vi.fn(),
  fetchProjects: mocks.fetchProjects,
  saveBlob: vi.fn()
}));

vi.mock("../../api/contract-relationship-ledger.api", () => ({
  fetchContractRelationshipLedger: mocks.fetchContractRelationshipLedger,
  exportContractRelationshipLedger: vi.fn()
}));

vi.mock("../../api/company-entity.api", () => ({
  fetchActiveCompanyEntities: mocks.fetchActiveCompanyEntities
}));

vi.mock("../../api/project-operating-profile.api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/project-operating-profile.api")>();
  return {
    ...actual,
    fetchProjectOperatingProfile: mocks.fetchProjectOperatingProfile
  };
});

vi.mock("tdesign-vue-next", () => ({
  MessagePlugin: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn()
  }
}));

import FullSettlementLedgerPanel from "./components/FullSettlementLedgerPanel.vue";
import SettlementListPage from "./SettlementListPage.vue";

interface CapturedCall {
  name: string;
  attrs: Record<string, unknown>;
}

async function renderPanel(component: object, props: Record<string, unknown>) {
  const captured: CapturedCall[] = [];
  const storeRegistry = createStoreRegistry();
  setActiveStoreRegistry(storeRegistry);
  const auth = useAuthStore();
  auth.user = {
    id: "user-contract-1",
    username: "contract-director",
    name: "合同主管",
    roleKeys: ["contract_director"],
    globalRoleKeys: ["contract_director"],
    permissions: [],
    departmentId: null,
    departmentName: null,
    mustChangePassword: false
  } as unknown as typeof auth.user;

  const router = createRouter({
    history: createMemoryHistory(),
    routes: webAdminRoutes
  });
  await router.push("/结算台账");
  await router.isReady();

  const createStub = (name: string) =>
    defineComponent({
      name,
      inheritAttrs: false,
      setup(_props, { attrs, slots }) {
        captured.push({ name, attrs: { ...attrs } });
        return () =>
          h("div", { "data-stub": name, ...attrs }, [
            slots.default?.(),
            slots.content?.()
          ]);
      }
    });

  const linkStub = defineComponent({
    name: "TLink",
    inheritAttrs: false,
    setup(_props, { attrs, slots }) {
      captured.push({ name: "TLink", attrs: { ...attrs } });
      return () => h("a", { ...attrs }, slots.default?.());
    }
  });

  const tableStub = defineComponent({
    name: "TTable",
    inheritAttrs: false,
    setup(_props, { attrs, slots }) {
      captured.push({ name: "TTable", attrs: { ...attrs } });
      return () => {
        const rows = Array.isArray(attrs.data) ? (attrs.data as Record<string, unknown>[]) : [];
        const columns = Array.isArray(attrs.columns)
          ? (attrs.columns as Array<{ colKey: string }>)
          : [];
        return h(
          "div",
          { "data-stub": "TTable" },
          rows.map((row, rowIndex) =>
            h(
              "div",
              { key: String(row.rowKey ?? row.id ?? rowIndex), "data-row-id": String(row.rowKey ?? row.id ?? rowIndex) },
              columns.map((col) =>
                h(
                  "div",
                  { "data-cell-key": col.colKey },
                  slots[col.colKey]?.({ row, rowIndex }) ?? String(row[col.colKey] ?? "")
                )
              )
            )
          )
        );
      };
    }
  });

  const app = createSSRApp({
    setup() {
      onServerPrefetch(async () => {
        await Promise.resolve();
      });
      return () => h(component, props);
    }
  });
  app.use(storeRegistry);
  app.use(router);
  app.component("TTable", tableStub);
  app.component("TLink", linkStub);
  for (const name of [
    "TButton",
    "TInput",
    "TSelect",
    "TDatePicker",
    "TCard",
    "TTag",
    "TAlert",
    "TLoading",
    "TDialog",
    "TDescriptions",
    "TDescriptionsItem",
    "TForm",
    "TFormItem",
    "TRadioGroup",
    "TRadioButton",
    "TRadio",
    "TUpload",
    "TTextarea",
    "TPopup",
    "TCheckbox",
    "TInputNumber",
    "TEmpty",
    "TSpace",
    "TTabs",
    "TTabPanel",
    "TTooltip",
    "TPagination"
  ]) {
    app.component(name, createStub(name));
  }

  const html = await renderToString(app);
  return { html, captured };
}

describe("FullSettlementLedgerPanel & SettlementListPage behavior", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.fetchProjects.mockResolvedValue([{ id: "proj-1", code: "P01", name: "西山区项目" }]);
    mocks.fetchActiveCompanyEntities.mockResolvedValue([{ id: "co-1", name: "建工公司" }]);
    mocks.fetchProjectOperatingProfile.mockResolvedValue({
      projectId: "proj-1",
      contractingMode: "external_construction_enterprise"
    });
    mocks.fetchSettlementLedgerCrossCounts.mockResolvedValue({
      effectiveTotal: 1,
      effectiveByCategory: { inside: 1, outside: 0, upward: 0, owner: 0 },
      unclassifiedCount: 0,
      inProgressTotal: 1,
      inProgressByStage: { pending_review: 1, pending_confirm: 0, legacy_in_progress: 0 }
    });
    mocks.fetchContractRelationshipLedger.mockResolvedValue({
      readAt: "2026-12-15T00:00:00.000Z",
      rows: [
        {
          id: "rel-1",
          projectId: "proj-1",
          projectName: "西山区项目",
          section: "settlements",
          relationship: "inside",
          relationshipLabel: "表内下游",
          sourceMode: "signed_settlement",
          reference: "JS-2026-100",
          name: "一号分包合同",
          signingParty: "建工公司",
          counterparty: "云南分包单位",
          companyEntityId: null,
          actualPayer: null,
          initiatorName: "赵经办",
          amountYuan: "88,000.00",
          amountCents: "8800000",
          amountLabel: "已确认",
          occurredAt: "2026-12-01",
          createdAt: "2026-12-01T02:30:00.000Z",
          statusLabel: "已确认",
          accountingEffect: "应付",
          detailPath: "/结算管理/rel-1"
        }
      ],
      totals: [],
      notice: ""
    });
    mocks.fetchSettlementWorkbenchUnified.mockResolvedValue({
      items: [
        {
          rowKey: "signed_contract_settlement:set-1",
          recordKind: "signed_contract_settlement",
          entityId: "set-1",
          settlementId: "set-1",
          sourceMode: "signed_settlement",
          sourceModeLabel: "已签结算登记",
          relationship: "inside",
          relationshipLabel: "表内下游",
          direction: "positive",
          code: "JS-2026-001",
          title: "主材采购合同 12月已签结算",
          period: "2026-12",
          projectId: "proj-1",
          projectName: "西山区项目",
          projectContractingMode: "external_construction_enterprise",
          contractKind: "downstream",
          contractId: "con-1",
          contractNo: "HT-2026-001",
          contractName: "主材采购合同",
          signingParty: "建工公司",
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
          isMyTurn: true,
          returnReason: null,
          ownerUserId: "u-1",
          ownerName: "张三",
          createdAt: "2026-12-09T08:15:00.000Z",
          updatedAt: "2026-12-10T10:30:00.000Z",
          targetPath: "/结算工作台/已签登记?projectId=proj-1&settlementId=set-1",
          primaryActionLabel: "去复核",
          canDeleteDraft: false,
          draftRevision: 1
        }
      ],
      meta: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
      viewCounts: { in_progress: 1, my_drafts: 0, returned_for_revision: 0, ended: 0 },
      stageCounts: { pending_review: 1, pending_confirm: 0, legacy_in_progress: 0, returned_for_revision: 0 },
      effectiveCrossCount: {
        canReadLedger: true,
        effectiveTotal: 1,
        effectiveByCategory: { inside: 1, outside: 0, upward: 0, owner: 0 },
        unclassifiedCount: 0
      }
    });
  });

  it("renders FullSettlementLedgerPanel with initiatorName and createdAt columns and supports header sort click", async () => {
    const { html, captured } = await renderPanel(FullSettlementLedgerPanel, {
      canExportLedger: true
    });

    expect(html).toContain("赵经办");
    expect(html).toContain("2026-12-01 10:30");

    const tableCall = captured.find((item) => item.name === "TTable");
    expect(tableCall).toBeDefined();
    const columns = (tableCall!.attrs.columns as Array<{ colKey: string; ellipsis?: unknown }>) ?? [];
    expect(columns.every((col) => col.ellipsis === false)).toBe(true);
    expect(columns.map((col) => col.colKey)).toContain("initiatorName");
    expect(columns.map((col) => col.colKey)).toContain("createdAt");

    const onSortChange = tableCall!.attrs.onSortChange as (sort: {
      sortBy: string;
      descending: boolean;
    } | undefined) => void;
    // First click on default createdAt DESC emits undefined in TDesign -> should smoothly toggle to createdAt:asc
    onSortChange(undefined);
    await Promise.resolve();
    expect(mocks.fetchContractRelationshipLedger).toHaveBeenLastCalledWith({
      section: "settlements",
      sort: "createdAt:asc"
    });

    // Switching to amount:desc and then clearing (undefined) restores default createdAt:desc
    onSortChange({ sortBy: "amount", descending: true });
    await Promise.resolve();
    expect(mocks.fetchContractRelationshipLedger).toHaveBeenLastCalledWith({
      section: "settlements",
      sort: "amount:desc"
    });
    onSortChange(undefined);
    await Promise.resolve();
    expect(mocks.fetchContractRelationshipLedger).toHaveBeenLastCalledWith({
      section: "settlements",
      sort: "createdAt:desc"
    });
  });

  it("toggles SettlementListPage default updatedAt DESC smoothly to ASC on first header click (undefined) and restores DESC when clearing another column", async () => {
    const { captured } = await renderPanel(SettlementListPage, {});

    const tableCall = captured.find((item) => item.name === "TTable");
    expect(tableCall).toBeDefined();
    const onSortChange = tableCall!.attrs.onSortChange as (sort: {
      sortBy: string;
      descending: boolean;
    } | undefined) => void;

    onSortChange(undefined);
    await Promise.resolve();
    expect(mocks.fetchSettlementWorkbenchUnified).toHaveBeenLastCalledWith(
      expect.objectContaining({
        view: "in_progress",
        sort: "updatedAt:asc",
        page: 1,
        pageSize: 20
      })
    );

    onSortChange({ sortBy: "amountDisplay", descending: true });
    await Promise.resolve();
    expect(mocks.fetchSettlementWorkbenchUnified).toHaveBeenLastCalledWith(
      expect.objectContaining({
        view: "in_progress",
        sort: "amount:desc",
        page: 1,
        pageSize: 20
      })
    );

    onSortChange(undefined);
    await Promise.resolve();
    const lastCall = mocks.fetchSettlementWorkbenchUnified.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(lastCall?.view).toBe("in_progress");
    expect(lastCall?.sort).toBeUndefined();
  });
});
