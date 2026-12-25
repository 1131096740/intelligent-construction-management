import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { createSSRApp, defineComponent, h, onServerPrefetch } from "vue";
import { renderToString } from "vue/server-renderer";
import { createMemoryHistory, createRouter } from "vue-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../../auth/auth.store";
import { webAdminRoutes } from "../../routes/route-records";

const mocks = vi.hoisted(() => ({
  fetchSettlementRecovery: vi.fn(),
  fetchContractRelationshipLedger: vi.fn(),
  fetchSettlementWorkbenchLedger: vi.fn(),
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

vi.mock("../../api/settlement-recovery.api", () => ({
  fetchSettlementRecovery: mocks.fetchSettlementRecovery,
  recordSettlementRecovery: vi.fn(),
  reverseSettlementRecovery: vi.fn()
}));

vi.mock("../../api/core-flow-read.api", () => ({
  fetchSettlementActionCapability: vi.fn(),
  uploadSettlementRecoveryPrivateFile: vi.fn(),
  fetchSettlementWorkbenchLedger: mocks.fetchSettlementWorkbenchLedger,
  downloadSettlementLedgerExport: vi.fn(),
  fetchProjects: mocks.fetchProjects,
  saveBlob: vi.fn()
}));

vi.mock("../../api/contract-relationship-ledger.api", () => ({
  fetchContractRelationshipLedger: mocks.fetchContractRelationshipLedger,
  exportContractRelationshipLedger: vi.fn()
}));

vi.mock("tdesign-vue-next", () => ({
  MessagePlugin: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn()
  }
}));

import SettlementRecoveryLedgerPanel from "./components/SettlementRecoveryLedgerPanel.vue";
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
              { key: String(row.id ?? rowIndex), "data-row-id": String(row.id ?? rowIndex) },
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

describe("SettlementRecoveryLedgerPanel & FullSettlementLedgerPanel behavior", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.fetchProjects.mockResolvedValue([{ id: "proj-1", code: "P01", name: "西山区项目" }]);
    mocks.fetchSettlementRecovery.mockResolvedValue({
      balance: {
        id: "bal-1",
        settlementId: "set-1",
        projectId: "proj-1",
        contractId: "con-1",
        originalAmountCents: "500000",
        resolvedAmountCents: "200000",
        outstandingAmountCents: "300000",
        status: "partially_resolved",
        revision: 1,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-02T00:00:00.000Z"
      },
      entries: [
        {
          id: "entry-offset",
          balanceId: "bal-1",
          entryType: "offset",
          amountCents: "150000",
          occurredAt: "2026-12-02T00:00:00.000Z",
          relatedPaymentId: "pay-offset-99",
          relatedPaymentCode: "FK-2026-0099",
          evidenceFileId: "file-1",
          reason: "从第 3 期进度款付款申请中抵扣负结算金额",
          recordedByUserId: "user-1",
          idempotencyKey: "k-1",
          reversalOfEntryId: null,
          createdAt: "2026-12-02T00:00:00.000Z"
        },
        {
          id: "entry-offset-no-code",
          balanceId: "bal-1",
          entryType: "offset",
          amountCents: "25000",
          occurredAt: "2026-12-02T12:00:00.000Z",
          relatedPaymentId: "8f31f0aa-1111-4222-8333-444455556666",
          relatedPaymentCode: null,
          evidenceFileId: "file-3",
          reason: "历史抵扣未返回付款编号时显示友好标签",
          recordedByUserId: "user-1",
          idempotencyKey: "k-3",
          reversalOfEntryId: null,
          createdAt: "2026-12-02T12:00:00.000Z"
        },
        {
          id: "entry-refund",
          balanceId: "bal-1",
          entryType: "refund",
          amountCents: "50000",
          occurredAt: "2026-12-03T00:00:00.000Z",
          relatedPaymentId: null,
          evidenceFileId: "file-2",
          reason: "供应商直接银行退款",
          recordedByUserId: "user-1",
          idempotencyKey: "k-2",
          reversalOfEntryId: null,
          createdAt: "2026-12-03T00:00:00.000Z"
        }
      ]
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
          project: "西山区项目",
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
        pending_action: 0,
        my_drafts: 0,
        in_approval: 0,
        pending_archive: 0,
        effective: 1,
        all: 1
      }
    });
  });

  it("renders relatedPaymentCode in SettlementRecoveryLedgerPanel as a direct link, falls back to friendly label instead of raw UUID, and renders dash when null", async () => {
    const { html, captured } = await renderPanel(SettlementRecoveryLedgerPanel, {
      settlementId: "set-1",
      canRecord: false
    });

    const tableCall = captured.find((item) => item.name === "TTable");
    expect(tableCall).toBeDefined();
    const columns = (tableCall!.attrs.columns as Array<{ colKey: string; ellipsis?: unknown }>) ?? [];
    expect(columns.every((col) => col.ellipsis !== true)).toBe(true);

    expect(html).toContain('href="/付款管理/pay-offset-99"');
    expect(html).toContain("FK-2026-0099");
    expect(html).toContain('href="/付款管理/8f31f0aa-1111-4222-8333-444455556666"');
    expect(html).toContain("已关联付款单");
    expect(html).not.toContain(">8f31f0aa-1111-4222-8333-444455556666<");
    expect(html).toContain('data-row-id="entry-refund"');
    expect(html).toMatch(/<div data-cell-key="relatedPaymentId"><span[^>]*>—<\/span><\/div>/);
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

  it("toggles SettlementListPage default createdAt DESC smoothly to ASC on first header click (undefined) and restores DESC when clearing another column", async () => {
    const { captured } = await renderPanel(SettlementListPage, {});

    const tableCall = captured.find((item) => item.name === "TTable");
    expect(tableCall).toBeDefined();
    const onSortChange = tableCall!.attrs.onSortChange as (sort: {
      sortBy: string;
      descending: boolean;
    } | undefined) => void;

    onSortChange(undefined);
    await Promise.resolve();
    expect(mocks.fetchSettlementWorkbenchLedger).toHaveBeenLastCalledWith("all", 1, 20, {
      sort: "createdAt:asc"
    });

    onSortChange({ sortBy: "amount", descending: true });
    await Promise.resolve();
    expect(mocks.fetchSettlementWorkbenchLedger).toHaveBeenLastCalledWith("all", 1, 20, {
      sort: "settlementAmount:desc"
    });

    onSortChange(undefined);
    await Promise.resolve();
    expect(mocks.fetchSettlementWorkbenchLedger).toHaveBeenLastCalledWith("all", 1, 20, {
      sort: "createdAt:desc"
    });
  });
});
