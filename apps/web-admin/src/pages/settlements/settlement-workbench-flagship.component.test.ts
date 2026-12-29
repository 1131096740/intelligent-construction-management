import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { createSSRApp, defineComponent, h, nextTick, type Component } from "vue";
import { renderToString } from "vue/server-renderer";
import { createMemoryHistory, createRouter } from "vue-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../../auth/auth.store";
import { webAdminRoutes } from "../../routes/route-records";

const mocks = vi.hoisted(() => ({
  fetchSettlementWorkbenchUnified: vi.fn(),
  fetchSettlementLedgerCrossCounts: vi.fn(),
  exportSettlementWorkbenchUnified: vi.fn(),
  fetchProjects: vi.fn(),
  fetchActiveCompanyEntities: vi.fn(),
  fetchProjectOperatingProfile: vi.fn(),
  fetchContractRelationshipLedger: vi.fn(),
  exportContractRelationshipLedger: vi.fn(),
  saveBlob: vi.fn()
}));

vi.mock("../../api/core-flow-read.api", () => ({
  fetchSettlementWorkbenchUnified: mocks.fetchSettlementWorkbenchUnified,
  fetchSettlementLedgerCrossCounts: mocks.fetchSettlementLedgerCrossCounts,
  exportSettlementWorkbenchUnified: mocks.exportSettlementWorkbenchUnified,
  fetchProjects: mocks.fetchProjects,
  saveBlob: mocks.saveBlob
}));

vi.mock("../../api/contract-relationship-ledger.api", () => ({
  fetchContractRelationshipLedger: mocks.fetchContractRelationshipLedger,
  exportContractRelationshipLedger: mocks.exportContractRelationshipLedger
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
  roleKeys: string[] = ["contract_staff", "contract_director"],
  initialRoute = "/结算工作台"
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
    globalRoleKeys: roleKeys,
    permissions: [],
    departmentId: null,
    departmentName: null,
    mustChangePassword: false
  } as unknown as typeof auth.user;

  const router = createRouter({
    history: createMemoryHistory(),
    routes: webAdminRoutes
  });
  await router.push(initialRoute);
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
              { key: String(row.rowKey ?? row.id ?? rowIndex) },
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
    "TDescriptions",
    "TDescriptionsItem",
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

describe("Plan B flagship SettlementListPage & FullSettlementLedgerPanel behavior", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.fetchProjects.mockResolvedValue([
      { id: "proj-1", code: "P01", name: "西山区新运粮河项目" },
      { id: "proj-2", code: "P02", name: "盘龙区市政道路项目" }
    ]);
    mocks.fetchActiveCompanyEntities.mockResolvedValue([
      { id: "co-1", name: "建工主体公司" }
    ]);
    mocks.fetchProjectOperatingProfile.mockResolvedValue({
      projectId: "proj-1",
      contractingMode: "external_construction_enterprise"
    });
    mocks.fetchSettlementLedgerCrossCounts.mockResolvedValue({
      effectiveTotal: 5,
      effectiveByCategory: { inside: 3, outside: 1, upward: 0, owner: 1 },
      unclassifiedCount: 0,
      inProgressTotal: 2,
      inProgressByStage: { pending_review: 1, pending_confirm: 1, legacy_in_progress: 0 }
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
          projectName: "西山区新运粮河项目",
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
          currentHandlerNames: ["合同主管"],
          currentHandlerMode: "single",
          isMyTurn: true,
          returnReason: null,
          ownerUserId: "user-contract-staff",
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
      viewCounts: {
        in_progress: 1,
        my_drafts: 0,
        returned_for_revision: 0,
        ended: 0
      },
      stageCounts: {
        pending_review: 1,
        pending_confirm: 0,
        legacy_in_progress: 0,
        returned_for_revision: 0
      },
      effectiveCrossCount: {
        canReadLedger: true,
        effectiveTotal: 5,
        effectiveByCategory: { inside: 3, outside: 1, upward: 0, owner: 1 },
        unclassifiedCount: 0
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
          createdAt: "2026-12-01T02:30:00.000Z",
          detailPath: "/结算工作台/已签登记?projectId=proj-1&settlementId=rel-1"
        }
      ],
      totals: []
    });
  });

  it("SettlementListPage renders Plan B V3 shell/card/filter-bar, 4 stage tabs, permanent 已签结算登记 entry, and forwards filters to GET /settlements/workbench-unified", async () => {
    const { html, captured } = await renderWithCapture(SettlementListPage);

    expect(html).toContain("jg-workbench-shell");
    expect(html).toContain("jg-ledger-card");
    expect(html).toContain('data-filter-mode="server"');
    expect(html).toContain("结算工作台");
    expect(html).toContain("已签结算登记");
    expect(html).toContain("查看结算台账");
    expect(html).toContain("办理中");
    expect(html).toContain("我的草稿");
    expect(html).toContain("退回待修改");
    expect(html).toContain("已结束/已作废");
    expect(html).not.toContain("历史草稿");
    expect(html).not.toContain("待归档");
    expect(html).not.toContain("全部结算");

    expect(html).toContain('href="/结算工作台/已签登记"');
    expect(html).not.toMatch(/href="[^"]*已签登记"[^>]*target="_blank"/);

    // Trigger server filter interactions directly via template-bound handlers
    const keywordInput = captured.find((item) => item.name === "TInput");
    expect(keywordInput).toBeDefined();
    (keywordInput!.attrs["onUpdate:modelValue"] as (value: string) => void)("HT-2026");
    (keywordInput!.attrs.onEnter as () => void)();
    await flushPromises();

    expect(mocks.fetchSettlementWorkbenchUnified).toHaveBeenLastCalledWith(
      expect.objectContaining({
        view: "in_progress",
        keyword: "HT-2026",
        page: 1,
        pageSize: 20
      })
    );

    const projectSelect = captured.find(
      (item) => item.name === "TSelect" && item.attrs["aria-label"] === "按所属项目筛选"
    );
    expect(projectSelect).toBeDefined();
    (projectSelect!.attrs["onUpdate:modelValue"] as (value: string) => void)("proj-1");
    (projectSelect!.attrs.onChange as () => void)();
    await flushPromises();

    const directionSelect = captured.find(
      (item) => item.name === "TSelect" && item.attrs["aria-label"] === "按结算方向筛选"
    );
    expect(directionSelect).toBeDefined();
    (directionSelect!.attrs["onUpdate:modelValue"] as (value: string) => void)("negative");
    (directionSelect!.attrs.onChange as () => void)();
    await flushPromises();

    expect(mocks.fetchSettlementWorkbenchUnified).toHaveBeenLastCalledWith(
      expect.objectContaining({
        view: "in_progress",
        keyword: "HT-2026",
        projectId: "proj-1",
        direction: "negative",
        page: 1,
        pageSize: 20
      })
    );

    // Read-only finance role does not see 我的草稿 tab or 已签结算登记 primary CTA, but still sees 查看结算台账
    const readonlyRender = await renderWithCapture(SettlementListPage, {}, ["finance_director"]);
    expect(readonlyRender.html).not.toContain("我的草稿");
    expect(readonlyRender.html).not.toContain("settlement-workbench-register-btn");
    expect(readonlyRender.html).not.toContain('href="/结算工作台/已签登记"');
    expect(readonlyRender.html).toContain("查看结算台账");
  });

  it("gates 查看结算台账 strictly by ledger_settlement navigation access to prevent 403", async () => {
    for (const deniedRoles of [
      ["material_staff"],
      ["engineering_director"],
      ["engineering_foreman"],
      ["employee"]
    ]) {
      const rendered = await renderWithCapture(SettlementListPage, {}, deniedRoles);
      expect(rendered.html).not.toContain("查看结算台账");
      expect(rendered.html).not.toContain('href="/结算台账"');
    }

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
    const { captured } = await renderWithCapture(
      FullSettlementLedgerPanel,
      { canExportLedger: true },
      ["contract_staff", "contract_director"],
      "/结算台账?sort=createdAt:asc"
    );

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

    (sortSelect!.attrs["onUpdate:modelValue"] as (value: string) => void)("occurredAt:asc");
    (sortSelect!.attrs.onChange as () => void)();
    await flushPromises();

    expect(mocks.fetchContractRelationshipLedger).toHaveBeenCalledTimes(2);
    expect(mocks.fetchContractRelationshipLedger).toHaveBeenLastCalledWith({
      section: "settlements",
      sort: "occurredAt:asc"
    });
  });

  it("exports from settlement workbench unified endpoint matching the active view", async () => {
    mocks.exportSettlementWorkbenchUnified.mockResolvedValue(undefined);

    const { captured } = await renderWithCapture(SettlementListPage);
    const tabs = captured.find((item) => item.name === "TTabs");
    expect(tabs).toBeDefined();
    (tabs!.attrs.onChange as (tab: string) => void)("returned_for_revision");
    await flushPromises();

    const exportBtn = captured.find(
      (item) =>
        item.name === "TButton" &&
        item.attrs.variant === "outline" &&
        item.attrs["data-testid"] === "settlement-workbench-export-btn"
    );
    expect(exportBtn).toBeDefined();
    await (exportBtn!.attrs.onClick as () => Promise<void>)();

    expect(mocks.exportSettlementWorkbenchUnified).toHaveBeenCalledTimes(1);
    expect(mocks.exportSettlementWorkbenchUnified).toHaveBeenLastCalledWith(
      expect.objectContaining({
        view: "returned_for_revision"
      })
    );
  });
});
