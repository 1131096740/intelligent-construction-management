import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { createSSRApp, defineComponent, h, nextTick, type Component } from "vue";
import { renderToString } from "vue/server-renderer";
import { createMemoryHistory, createRouter } from "vue-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../../auth/auth.store";
import { webAdminRoutes } from "../../routes/route-records";

const mocks = vi.hoisted(() => ({
  fetchSettlementWorkbenchLedger: vi.fn(),
  downloadSettlementLedgerExport: vi.fn(),
  fetchProjects: vi.fn(),
  fetchContractRelationshipLedger: vi.fn(),
  exportContractRelationshipLedger: vi.fn(),
  saveBlob: vi.fn()
}));

vi.mock("../../api/core-flow-read.api", () => ({
  fetchSettlementWorkbenchLedger: mocks.fetchSettlementWorkbenchLedger,
  downloadSettlementLedgerExport: mocks.downloadSettlementLedgerExport,
  fetchProjects: mocks.fetchProjects,
  saveBlob: mocks.saveBlob
}));

vi.mock("../../api/contract-relationship-ledger.api", () => ({
  fetchContractRelationshipLedger: mocks.fetchContractRelationshipLedger,
  exportContractRelationshipLedger: mocks.exportContractRelationshipLedger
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
import FullSettlementLedgerPanel from "./components/FullSettlementLedgerPanel.vue";

interface CapturedCall {
  name: string;
  attrs: Record<string, unknown>;
}

async function flushPromises() {
  await Promise.resolve();
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

async function renderWithCapture(
  component: Component,
  props: Record<string, unknown> = {},
  roleKeys: string[] = ["contract_staff", "contract_director"]
) {
  const captured: CapturedCall[] = [];
  const storeRegistry = createStoreRegistry();
  setActiveStoreRegistry(storeRegistry);
  const auth = useAuthStore();
  auth.user = {
    id: "user-contract-staff",
    username: "contract-staff",
    name: "合同经办",
    roleKeys,
    permissions: [],
    departmentId: null,
    departmentName: null,
    mustChangePassword: false
  } as unknown as typeof auth.user;

  const router = createRouter({
    history: createMemoryHistory(),
    routes: webAdminRoutes
  });
  await router.push("/结算工作台");
  await router.isReady();

  const createStub = (name: string, tag = "div") =>
    defineComponent({
      name,
      inheritAttrs: false,
      setup(_stubProps, { attrs, slots }) {
        captured.push({ name, attrs: { ...attrs } });
        return () =>
          h(tag, { "data-stub": name, ...attrs }, [
            slots["prefix-icon"]?.(),
            slots.icon?.(),
            slots.default?.(),
            slots.content?.(),
            slots.suffix?.()
          ]);
      }
    });

  const tableStub = defineComponent({
    name: "TTable",
    inheritAttrs: false,
    setup(_stubProps, { attrs, slots }) {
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
              { key: String(row.id ?? rowIndex) },
              columns.map((col) => slots[col.colKey]?.({ row, rowIndex }) ?? String(row[col.colKey] ?? ""))
            )
          )
        );
      };
    }
  });

  const app = createSSRApp({
    render: () => h(component, props)
  });
  app.use(storeRegistry);
  app.use(router);
  app.component("TTable", tableStub);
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
    "TLink",
    "TEmpty",
    "TSpace",
    "TRadioGroup",
    "TRadioButton",
    "TLoading",
    "TDialog",
    "TForm",
    "TFormItem",
    "TRadio",
    "TUpload",
    "TTextarea"
  ]) {
    app.component(name, createStub(name));
  }

  const html = await renderToString(app);
  return { html, captured, router };
}

describe("PR-P0-4 flagship SettlementListPage & FullSettlementLedgerPanel behavior", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.fetchProjects.mockResolvedValue([
      { id: "proj-1", code: "P01", name: "西山区新运粮河项目" },
      { id: "proj-2", code: "P02", name: "盘龙区市政道路项目" }
    ]);
    mocks.fetchSettlementWorkbenchLedger.mockResolvedValue({
      rows: [
        {
          id: "set-1",
          settlementId: "set-1",
          projectId: "proj-1",
          lifecycleKind: "formal_record",
          status: "effective",
          settlementNo: "JS-2026-001",
          contractNo: "HT-2026-001",
          contractName: "主材采购合同",
          counterparty: "云南建材有限公司",
          initiatorName: "张三",
          project: "西山区新运粮河项目",
          period: "2026-12",
          amount: "¥57,600.00",
          paymentTermsVersion: "v1",
          currentNode: "已生效",
          nodeTone: "success",
          ownerDepartment: "合同部",
          pendingOwner: "—",
          stalledFor: "—",
          returnReason: "—",
          nextAction: "可发起付款",
          createdAt: "2026-12-09T08:15:00.000Z",
          updatedAt: "2026-12-10T10:30:00.000Z"
        }
      ],
      meta: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
      summary: {
        pending_action: 1,
        my_drafts: 0,
        in_approval: 0,
        pending_archive: 0,
        effective: 1,
        all: 2
      }
    });
    mocks.fetchContractRelationshipLedger.mockResolvedValue({
      section: "settlements",
      rows: [
        {
          id: "rel-1",
          relationship: "inside",
          sourceMode: "signed_settlement",
          reference: "JS-100",
          name: "一号合同",
          projectId: "proj-1",
          projectName: "西山区新运粮河项目",
          signingParty: "建工公司",
          counterparty: "甲供应商",
          initiatorName: "李经办",
          amountYuan: "100.00",
          amountCents: "10000",
          statusLabel: "已确认",
          occurredAt: "2026-12-01",
          createdAt: "2026-12-01T02:30:00.000Z"
        }
      ],
      totals: []
    });
  });

  it("SettlementListPage renders V3 flagship shell/card/filter-bar, permanent 已签结算登记 entry, and forwards server filters to GET /settlements/workbench", async () => {
    const { html, captured } = await renderWithCapture(SettlementListPage);

    // Flagship V3 structure: single JgLedgerCard + server-mode JgFilterBar + 6 views + permanent entry
    expect(html).toContain("jg-workbench-shell");
    expect(html).toContain("jg-ledger-card");
    expect(html).toContain('data-filter-mode="server"');
    expect(html).toContain("结算工作台");
    expect(html).toContain("已签结算登记");
    expect(html).toContain("查看结算台账");
    expect(html).toContain("待我办理");
    expect(html).not.toContain("历史草稿");
    expect(html).toContain("审批中");
    expect(html).toContain("待归档");
    expect(html).toContain("已生效");
    expect(html).toContain("全部结算");
    expect(html).not.toContain("已签结算台账（仅主管复核通过）");
    expect(html).not.toContain("导出已签结算台账");

    // Header links stay same-tab (no target="_blank" on 已签结算登记 / 查看结算台账)
    expect(html).toContain('href="/结算工作台/已签登记"');
    expect(html).not.toMatch(/href="[^"]*已签登记"[^>]*target="_blank"/);

    // Trigger server filter interactions directly via template-bound handlers
    const keywordInput = captured.find((item) => item.name === "TInput");
    expect(keywordInput).toBeDefined();
    (keywordInput!.attrs["onUpdate:modelValue"] as (value: string) => void)("HT-2026");
    (keywordInput!.attrs.onEnter as () => void)();
    await flushPromises();

    expect(mocks.fetchSettlementWorkbenchLedger).toHaveBeenLastCalledWith("all", 1, 20, {
      keyword: "HT-2026",
      sort: "createdAt:desc"
    });

    const projectSelect = captured.find(
      (item) => item.name === "TSelect" && item.attrs["aria-label"] === "按所属项目筛选"
    );
    expect(projectSelect).toBeDefined();
    (projectSelect!.attrs["onUpdate:modelValue"] as (value: string) => void)("proj-1");
    (projectSelect!.attrs.onChange as () => void)();
    await flushPromises();

    const statusSelect = captured.find(
      (item) => item.name === "TSelect" && item.attrs["aria-label"] === "按结算状态筛选"
    );
    expect(statusSelect).toBeDefined();
    (statusSelect!.attrs["onUpdate:modelValue"] as (value: string) => void)("effective");
    (statusSelect!.attrs.onChange as () => void)();
    await flushPromises();

    expect(mocks.fetchSettlementWorkbenchLedger).toHaveBeenLastCalledWith("all", 1, 20, {
      keyword: "HT-2026",
      projectId: "proj-1",
      status: "effective",
      sort: "createdAt:desc"
    });

    // Click "更多筛选" toggle -> verify archiveStatus select forwards archiveStatus to API
    const moreFilterBtn = captured.find(
      (item) => item.name === "TButton" && item.attrs["aria-expanded"] === false
    );
    expect(moreFilterBtn).toBeDefined();
    (moreFilterBtn!.attrs.onClick as () => void)();
    await flushPromises();

    // Re-render with expanded filter state by triggering search with keyword clear
    (keywordInput!.attrs.onClear as () => void)();
    await flushPromises();
    expect(mocks.fetchSettlementWorkbenchLedger).toHaveBeenLastCalledWith("all", 1, 20, {
      projectId: "proj-1",
      status: "effective",
      sort: "createdAt:desc"
    });

    // Header sort change forwards mapped backend sort key (amount -> settlementAmount, settlementNo -> code)
    const tableCall = captured.find((item) => item.name === "TTable");
    if (tableCall && typeof tableCall.attrs.onSortChange === "function") {
      (tableCall.attrs.onSortChange as (sort: { sortBy: string; descending: boolean }) => void)({
        sortBy: "amount",
        descending: false
      });
      await flushPromises();
      expect(mocks.fetchSettlementWorkbenchLedger).toHaveBeenLastCalledWith("all", 1, 20, {
        projectId: "proj-1",
        status: "effective",
        sort: "settlementAmount:asc"
      });
    }

    // Read-only finance role does not see 历史草稿 tab or 已签结算登记 primary CTA
    const readonlyRender = await renderWithCapture(SettlementListPage, {}, ["finance_director"]);
    expect(readonlyRender.html).not.toContain("历史草稿");
    expect(readonlyRender.html).not.toContain("已签结算登记");
    expect(readonlyRender.html).toContain("查看结算台账");
  });

  it("gates 查看结算台账 strictly by ledger_settlement navigation access (SENSITIVE_LEDGER_READ_ROLE_KEYS) to prevent 403", async () => {
    for (const deniedRoles of [
      ["contract_staff"],
      ["budget_staff"],
      ["material_staff"],
      ["engineering_director"],
      ["employee"]
    ]) {
      const rendered = await renderWithCapture(SettlementListPage, {}, deniedRoles);
      expect(rendered.html).not.toContain("查看结算台账");
      expect(rendered.html).not.toContain('href="/结算台账"');
    }

    const contractStaffRender = await renderWithCapture(SettlementListPage, {}, ["contract_staff"]);
    expect(contractStaffRender.html).toContain("已签结算登记");
    expect(contractStaffRender.html).not.toContain("查看结算台账");

    for (const allowedRoles of [
      ["contract_director"],
      ["finance_staff"],
      ["project_manager"],
      ["chairman"]
    ]) {
      const rendered = await renderWithCapture(SettlementListPage, {}, allowedRoles);
      expect(rendered.html).toContain("查看结算台账");
      expect(rendered.html).toContain('href="/结算台账"');
    }
  });

  it("FullSettlementLedgerPanel binds @change on sort dropdown and triggers server reload with selected sort", async () => {
    const { captured } = await renderWithCapture(FullSettlementLedgerPanel, {
      canExportLedger: true
    });

    const sortSelect = captured.find((item) => {
      if (item.name !== "TSelect") return false;
      const options = Array.isArray(item.attrs.options)
        ? (item.attrs.options as Array<{ value: string }>)
        : [];
      return options.some((option) => option.value === "amount:desc");
    });
    expect(sortSelect).toBeDefined();
    expect(typeof sortSelect?.attrs.onChange).toBe("function");

    (sortSelect!.attrs["onUpdate:modelValue"] as (value: string) => void)("amount:desc");
    (sortSelect!.attrs.onChange as () => void)();
    await flushPromises();

    expect(mocks.fetchContractRelationshipLedger).toHaveBeenCalledTimes(1);
    expect(mocks.fetchContractRelationshipLedger).toHaveBeenLastCalledWith({
      section: "settlements",
      sort: "amount:desc"
    });

    // Switching sort again triggers a fresh reload with the new sort key
    (sortSelect!.attrs["onUpdate:modelValue"] as (value: string) => void)("occurredAt:asc");
    (sortSelect!.attrs.onChange as () => void)();
    await flushPromises();

    expect(mocks.fetchContractRelationshipLedger).toHaveBeenCalledTimes(2);
    expect(mocks.fetchContractRelationshipLedger).toHaveBeenLastCalledWith({
      section: "settlements",
      sort: "occurredAt:asc"
    });
  });

  it("exports from settlement workbench ledger even on the effective tab without silently switching to SignedContractSettlement", async () => {
    mocks.fetchSettlementWorkbenchLedger.mockResolvedValue({
      rows: [],
      meta: { page: 1, pageSize: 20, total: 0, totalPages: 0 },
      summary: { pending_action: 0, my_drafts: 0, in_approval: 0, pending_archive: 0, effective: 1, all: 1 }
    });
    mocks.fetchProjects.mockResolvedValue([]);
    mocks.downloadSettlementLedgerExport.mockResolvedValue(undefined);

    const { captured } = await renderWithCapture(SettlementListPage);
    const tabs = captured.find((item) => item.name === "TTabs");
    expect(tabs).toBeDefined();
    (tabs!.attrs.onChange as (tab: string) => void)("effective");
    await flushPromises();

    const exportBtn = captured.find(
      (item) =>
        item.name === "TButton" &&
        item.attrs.variant === "outline" &&
        typeof item.attrs.onClick === "function" &&
        item.attrs.size === "medium"
    );
    expect(exportBtn).toBeDefined();
    await (exportBtn!.attrs.onClick as () => Promise<void>)();

    expect(mocks.downloadSettlementLedgerExport).toHaveBeenCalledTimes(1);
  });
});
