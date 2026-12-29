import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import type { FundAccountsReadModel, FundBalanceRegistration } from "../../api/fund-account.api";
import { formatCentsDisplay, formatYuanDisplay } from "../../lib/money";
import {
  FUND_ACCOUNTS_ACTIVE_VIEW_KEY,
  buildFundAccountsPoolMetricItems,
  formatFundRegistrationKindLabel,
  formatFundRegistrationStatusLabel
} from "./fund-account-ledger.helpers";

const srcRoot = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));

type TestNode = { tag: string; text: string; props: Record<string, unknown>; children: TestNode[]; parent: TestNode | null };
const makeNode = (tag: string, text = ""): TestNode => ({ tag, text, props: {}, children: [], parent: null });
const testRenderer = createRenderer<TestNode, TestNode>({
  createElement: makeNode,
  createText: (text) => makeNode("text", text),
  createComment: (text) => makeNode("comment", text),
  insert: (child, parent, anchor) => {
    if (child.parent) {
      child.parent.children = child.parent.children.filter((item) => item !== child);
    }
    child.parent = parent;
    if (anchor) {
      const idx = parent.children.indexOf(anchor);
      if (idx !== -1) {
        parent.children.splice(idx, 0, child);
        return;
      }
    }
    parent.children.push(child);
  },
  remove: (child) => {
    if (!child) return;
    if (child.parent) {
      child.parent.children = child.parent.children.filter((item) => item !== child);
      child.parent = null;
    }
  },
  setText: (target, text) => { target.text = text; },
  setElementText: (target, text) => { target.text = text; target.children = []; },
  parentNode: (target) => target?.parent ?? null,
  nextSibling: (target) => {
    if (!target?.parent) return null;
    const siblings = target.parent.children;
    const idx = siblings.indexOf(target);
    return idx >= 0 && idx + 1 < siblings.length ? siblings[idx + 1]! : null;
  },
  patchProp: (target, key, _old, value) => { target.props[key] = value; }
});

function collectText(node: TestNode): string {
  return [node.text, ...node.children.map(collectText)].filter(Boolean).join(" ");
}

function findNodes(node: TestNode, predicate: (item: TestNode) => boolean): TestNode[] {
  const hits = predicate(node) ? [node] : [];
  for (const child of node.children) hits.push(...findNodes(child, predicate));
  return hits;
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

function compileFundAccountsPage(mocks: {
  fetchFundAccounts: ReturnType<typeof vi.fn>;
  fetchFundAccountTabBadges?: ReturnType<typeof vi.fn>;
  fetchFundReview: ReturnType<typeof vi.fn>;
  fetchOfflinePaidBackfills?: ReturnType<typeof vi.fn>;
  fetchProjectCashReturns?: ReturnType<typeof vi.fn>;
  fetchFundAdvances?: ReturnType<typeof vi.fn>;
  fetchNonOperatingIncomes?: ReturnType<typeof vi.fn>;
  fetchPrincipalRepaymentBackfills?: ReturnType<typeof vi.fn>;
  fetchBankFees?: ReturnType<typeof vi.fn>;
  fetchCompanyPoolReceipts?: ReturnType<typeof vi.fn>;
  fetchContractLegacyDebtOffsets?: ReturnType<typeof vi.fn>;
  routeParams?: Record<string, string>;
  routeQuery?: Record<string, string>;
  globalRoleKeys?: string[];
  onSavedRef?: { emit?: () => void };
}): Vue.Component {
  const source = fs.readFileSync(path.join(srcRoot, "pages/funds/FundAccountsPage.vue"), "utf8");
  const { descriptor } = parse(source, { filename: "FundAccountsPage.vue" });
  const script = compileScript(descriptor, { id: "FundAccountsPage.vue", inlineTemplate: true });
  const compiled = ts.transpileModule(script.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const noop = defineComponent({ render: () => null });
  const shell = defineComponent({
    props: ["title", "description"],
    setup(props, { slots }) {
      return () => h("div", { class: "shell", "data-description": props.description }, slots.default?.());
    }
  });
  const exports = {} as { default: Vue.Component };
  const defaultTabBadges = vi.fn().mockResolvedValue({
    offlineBackfills: { pending: mocks.fetchOfflinePaidBackfills ? 1 : 0, returned: 0 },
    cashReturns: { pending: mocks.fetchProjectCashReturns ? 1 : 0, returned: 0 },
    advances: { pending: mocks.fetchFundAdvances ? 1 : 0, returned: 0 },
    nonOpIncomes: { pending: mocks.fetchNonOperatingIncomes ? 1 : 0, returned: mocks.fetchNonOperatingIncomes ? 1 : 0 },
    companyPoolReceipts: { pending: mocks.fetchCompanyPoolReceipts ? 1 : 0, returned: 0 },
    legacyDebtOffsets: { pending: mocks.fetchContractLegacyDebtOffsets ? 1 : 0 },
    principalBackfills: { pending: mocks.fetchPrincipalRepaymentBackfills ? 1 : 0, returned: mocks.fetchPrincipalRepaymentBackfills ? 1 : 0 },
    bankFees: { pending: mocks.fetchBankFees ? 1 : 0, returned: mocks.fetchBankFees ? 1 : 0 }
  });
  new Function("require", "exports", compiled)((name: string) => {
    if (name === "vue") return Vue;
    if (name === "vue-router") return { useRoute: () => ({ params: mocks.routeParams ?? {}, query: mocks.routeQuery ?? {} }), useRouter: () => ({ push: vi.fn() }) };
    if (name === "@jiangkong/shared-domain") return { chinaDateOnly: () => "2026-12-09", chinaDateTimeInput: () => "2026-12-09 10:00" };
    if (name === "../../api/fund-account.api") {
      return {
        fetchFundAccounts: mocks.fetchFundAccounts,
        fetchFundAccountTabBadges: mocks.fetchFundAccountTabBadges ?? defaultTabBadges,
        fetchFundReview: mocks.fetchFundReview,
        fetchFundAccount: vi.fn(),
        fetchFundBalanceRegistration: vi.fn(),
        registerFundOpening: vi.fn(),
        requestFundCorrection: vi.fn(),
        confirmFundCorrection: vi.fn(),
        returnFundCorrection: vi.fn(),
        withdrawFundCorrection: vi.fn()
      };
    }
    if (name === "../../api/offline-paid-backfill.api") {
      return {
        fetchOfflinePaidBackfills: mocks.fetchOfflinePaidBackfills ?? vi.fn().mockResolvedValue({ items: [], canCreate: false })
      };
    }
    if (name === "../../api/fund-account-cash-return.api") {
      return {
        fetchProjectCashReturns: mocks.fetchProjectCashReturns ?? vi.fn().mockResolvedValue({ items: [] })
      };
    }
    if (name === "../../api/fund-account-advance.api") {
      return {
        fetchFundAdvances: mocks.fetchFundAdvances ?? vi.fn().mockResolvedValue({ items: [] })
      };
    }
    if (name === "../../api/non-operating-income.api") {
      return {
        fetchNonOperatingIncomes: mocks.fetchNonOperatingIncomes ?? vi.fn().mockResolvedValue({ items: [] })
      };
    }
    if (name === "../../api/principal-repayment-backfill.api") {
      return {
        fetchPrincipalRepaymentBackfills:
          mocks.fetchPrincipalRepaymentBackfills ?? vi.fn().mockResolvedValue({ items: [], readOnly: true })
      };
    }
    if (name === "../../api/bank-fee.api") {
      return {
        fetchBankFees:
          mocks.fetchBankFees ?? vi.fn().mockResolvedValue({ items: [], summary: {} })
      };
    }
    if (name === "../../api/company-pool-receipt.api") {
      return {
        fetchCompanyPoolReceipts:
          mocks.fetchCompanyPoolReceipts ?? vi.fn().mockResolvedValue({ items: [], canCreate: false })
      };
    }
    if (name === "../../api/contract-legacy-debt-offset.api") {
      return {
        fetchContractLegacyDebtOffsets:
          mocks.fetchContractLegacyDebtOffsets ?? vi.fn().mockResolvedValue({ items: [], canCreate: false })
      };
    }
    if (name === "../../api/user-form-draft.api") {
      return {
        buildUserFormDraftRoutePath: (formKey: string, draftId: string) => `/${formKey}?draftId=${draftId}`
      };
    }
    if (name === "../../api/error-message") return { formatUnknownApiError: (_e: unknown, fallback: string) => fallback };
    if (name === "../../lib/money") return { formatCentsDisplay, formatYuanDisplay };
    if (name === "../../lib/new-tab-navigation") return { openRouteInNewTab: vi.fn() };
    if (name === "./fund-account-ledger.helpers") {
      return {
        FUND_ACCOUNTS_ACTIVE_VIEW_KEY,
        buildFundAccountsPoolMetricItems,
        formatFundRegistrationKindLabel,
        formatFundRegistrationStatusLabel
      };
    }
    if (name === "../../lib/use-unsaved-changes-guard") {
      return {
        useUnsavedChangesGuard: () => ({
          requestLeave: async () => true,
          requestClose: async () => true,
          markSubmitted: () => undefined,
          resetSubmitted: () => undefined,
          allowNextNavigation: () => undefined
        })
      };
    }
    if (name === "../../stores/reactive-store") return { getActiveStoreRegistry: () => null };
    if (name === "../../stores/continuous-approval.store") {
      return {
        useContinuousApprovalStore: () => ({
          notifyActionCompleted: vi.fn(),
          handleActionErrorAndCheckStolen: vi.fn().mockResolvedValue({
            handledAsStolen: false,
            errorMessage: ""
          })
        })
      };
    }
    if (name === "../../auth/auth.store") return { useAuthStore: () => ({ user: { id: "u-fd", globalRoleKeys: mocks.globalRoleKeys ?? ["finance_director"] } }) };
    if (name === "../../components/JgWorkbenchShell.vue") return { default: shell };
    if (name === "../../components/JgStatusTag.vue") {
      return {
        default: defineComponent({
          name: "JgStatusTag",
          props: ["label", "tone", "size", "dot"],
          setup(props) {
            return () => h("JgStatusTag", { ...props }, props.label ? String(props.label) : "");
          }
        })
      };
    }
    if (name === "../../components/JgMetricStrip.vue") {
      return {
        default: defineComponent({
          name: "JgMetricStrip",
          props: ["items", "ariaLabel"],
          setup(props) {
            return () =>
              h(
                "section",
                { class: "jg-metric-strip", "aria-label": props.ariaLabel },
                ((props.items as Array<{ label: string; value: string; meta?: string; warningHint?: string; hint?: string }>) ?? []).map((item) =>
                  h("div", { class: "jg-metric-strip__cell" }, [
                    h("span", {}, item.label),
                    h("strong", {}, item.value),
                    item.meta ? h("span", {}, item.meta) : null,
                    item.warningHint ? h("span", {}, item.warningHint) : null,
                    item.hint ? h("span", {}, item.hint) : null
                  ])
                )
              );
          }
        })
      };
    }
    if (name === "./FundAccountAdvanceReceipt.vue" && mocks.onSavedRef) {
      return {
        default: defineComponent({
          emits: ["saved"],
          setup(_props, { emit }) {
            mocks.onSavedRef!.emit = () => emit("saved");
            return () => null;
          }
        })
      };
    }
    if (name.endsWith(".vue")) return { default: noop };
    throw new Error(`Unexpected dependency: ${name}`);
  }, exports);
  return exports.default;
}

function makePendingRow(overrides: Partial<FundBalanceRegistration> = {}): FundBalanceRegistration {
  return {
    id: "reg-pending-1",
    version: 2,
    kind: "correction",
    status: "pending_review",
    previousRegistrationId: "reg-co-1",
    balanceYuan: "88000.00",
    asOfDate: "2026-12-09",
    evidenceReference: "银行对账单 20261209",
    reconciliationNote: "核对银行余额更正",
    reason: "调整期初余额",
    createdByName: "梁昆艳",
    confirmedByName: null,
    confirmedAt: null,
    closeReason: null,
    closedByName: null,
    reviewNote: null,
    pendingConfiguration: false,
    approvalInstanceId: "inst-fund-1",
    canConfirm: true,
    canWithdraw: false,
    requiresSelfPassword: false,
    sources: [],
    coveredPayments: [],
    approvalEvidence: [],
    ...overrides
  };
}

function makeReadModel(pendingOverrides: Partial<FundBalanceRegistration> = {}): FundAccountsReadModel {
  const pendingRow = makePendingRow(pendingOverrides);
  return {
    notice: "",
    projects: [],
    accounts: [
      {
        scopeKey: "public_cash",
        name: "公共现金",
        kind: "public_cash",
        companyEntityId: null,
        active: true,
        custodianLabel: "保管人：综合部主管",
        currentRegistrationId: "reg-cash-1",
        balanceYuan: "10000.00",
        asOfDate: "2026-12-01",
        canRegisterBalance: false,
        canRegisterOpening: false,
        canRequestCorrection: false,
        canReview: true,
        needsCustodianSetup: false,
        sources: [],
        projectBalances: [],
        registeredPayments: [],
        history: []
      },
      {
        scopeKey: "company:co-1",
        name: "建工总公司基本户",
        kind: "company",
        companyEntityId: "co-1",
        active: true,
        custodianLabel: "出纳：梁昆艳",
        currentRegistrationId: "reg-co-1",
        balanceYuan: "50000.00",
        asOfDate: "2026-12-01",
        canRegisterBalance: true,
        canRegisterOpening: false,
        canRequestCorrection: true,
        canReview: true,
        needsCustodianSetup: false,
        sources: [],
        projectBalances: [],
        registeredPayments: [],
        history: [pendingRow]
      }
    ]
  };
}

function registerTDesignStubs(app: ReturnType<typeof testRenderer.createApp>) {
  const passthrough = (name: string) => defineComponent({
    name,
    props: ["modelValue", "value", "label", "visible", "header", "theme", "variant", "size", "message"],
    emits: ["update:modelValue", "click", "close"],
    setup(props, { slots, emit }) {
      return () => h(name, {
        ...props,
        onClick: () => emit("click"),
        onClose: () => emit("close"),
        "onUpdate:modelValue": (value: unknown) => emit("update:modelValue", value)
      }, [
        props.label ? h("span", {}, String(props.label)) : null,
        props.header ? h("span", {}, String(props.header)) : null,
        slots.label?.(),
        slots.default?.(),
        slots.operation?.(),
        slots.footer?.()
      ]);
    }
  });
  for (const name of [
    "TAlert", "TButton", "TCard", "TCheckbox", "TCheckboxGroup", "TDatePicker", "TDialog",
    "TDropdown", "TForm", "TFormItem", "TInput", "TSelect", "TSkeleton", "TTabPanel", "TTabs", "TTag", "TTextarea"
  ]) {
    app.component(name, passthrough(name));
  }
}

describe("FundAccountsPage：财务主管待复核显性提示与一键处理复核入口", () => {
  it("默认落在公共现金页签时，顶部即显示待财务主管复核提醒并可直接点击处理复核打开弹窗", async () => {
    const pendingRow = makePendingRow();
    const fetchFundAccounts = vi.fn().mockResolvedValue(makeReadModel());
    const fetchFundReview = vi.fn().mockResolvedValue(pendingRow);
    const Page = compileFundAccountsPage({ fetchFundAccounts, fetchFundReview });

    const root = makeNode("root");
    const app = testRenderer.createApp(Page);
    registerTDesignStubs(app);
    app.mount(root);
    await flush();

    // 1. 顶部待办提醒区默认折叠为单条摘要告警条，点击「展开待办明细」后展示待财务主管复核提醒、账户名称和「处理复核」按钮
    const summaryBar = findNodes(root, (node) => node.tag === "section" && node.props["aria-label"] === "资金待办摘要提醒")[0];
    expect(summaryBar).toBeDefined();
    expect(collectText(summaryBar)).toContain("待财务主管复核");
    expect(findNodes(root, (node) => node.tag === "section" && node.props["aria-label"] === "待财务主管复核提醒")).toHaveLength(0);

    const expandBtn = findNodes(summaryBar, (node) => node.tag === "TButton" && collectText(node).includes("展开待办明细"))[0];
    expect(expandBtn).toBeDefined();
    (expandBtn.props.onClick as () => void)();
    await flush();

    const banner = findNodes(root, (node) => node.tag === "section" && node.props["aria-label"] === "待财务主管复核提醒")[0];
    expect(banner).toBeDefined();
    expect(collectText(banner)).toContain("待财务主管复核");
    expect(collectText(banner)).toContain("建工总公司基本户");
    expect(collectText(banner)).toContain("¥88,000.00");

    const reviewBtn = findNodes(banner, (node) => node.tag === "TButton" && collectText(node).includes("处理复核"))[0];
    expect(reviewBtn).toBeDefined();

    // 2. 9-Tab 收编为 5 个一级分组，且「资金对账流水」页签附带待复核数量标签
    const allTopTabs = findNodes(root, (node) => node.tag === "TTabPanel");
    expect(allTopTabs.map((node) => node.props.value)).toEqual([
      "accounts",
      "receipts",
      "transfers-custody",
      "principal-returns",
      "history"
    ]);
    const historyTab = findNodes(root, (node) => node.tag === "TTabPanel" && node.props.value === "history")[0];
    expect(historyTab).toBeDefined();
    const exactLabelSpan = findNodes(historyTab, (node) => node.tag === "span" && node.children.some((c) => c.text === "资金对账流水"));
    expect(exactLabelSpan.length).toBeGreaterThan(0);
    expect(collectText(historyTab)).toContain("1");

    // 3. 点击「处理复核」直接拉取复核详情并弹出复核弹窗
    (reviewBtn.props.onClick as () => void)();
    await flush();
    expect(fetchFundReview).toHaveBeenCalledWith("reg-pending-1");
    const reviewDialog = findNodes(root, (node) => node.tag === "TDialog" && node.props.header === "处理余额核对更正")[0];
    expect(reviewDialog).toBeDefined();

    app.unmount();
  });

  it("待复核提醒统一收口至顶部紧凑提醒条与页签徽标，各公司资金卡片不再重复刷屏待复核块，且副标题标清职责边界", async () => {
    const PageDirector = compileFundAccountsPage({
      fetchFundAccounts: vi.fn().mockResolvedValue(makeReadModel({ canConfirm: true })),
      fetchFundReview: vi.fn().mockResolvedValue(makePendingRow()),
      routeQuery: { tab: "company" }
    });
    const dirRoot = makeNode("root");
    const dirApp = testRenderer.createApp(PageDirector);
    registerTDesignStubs(dirApp);
    dirApp.mount(dirRoot);
    await flush();

    // 1. 顶部 1 条紧凑提醒条仍保留待财务主管复核提醒
    const summaryBar = findNodes(dirRoot, (node) => node.tag === "section" && node.props["aria-label"] === "资金待办摘要提醒")[0];
    expect(summaryBar).toBeDefined();
    expect(collectText(summaryBar)).toContain("待财务主管复核");

    // 2. 公司账户卡片聚焦余额与操作，不再重复嵌套待复核块
    const companyCard = findNodes(dirRoot, (node) => node.tag === "article" && node.props["data-account"] === "company:co-1")[0];
    expect(companyCard).toBeDefined();
    expect(collectText(companyCard)).not.toContain("有待复核更正，当前余额仍按原有效登记显示");
    expect(findNodes(companyCard, (node) => node.tag === "TButton" && collectText(node).includes("处理复核"))).toHaveLength(0);
    expect(findNodes(companyCard, (node) => node.tag === "TButton" && collectText(node).includes("查看本账户明细"))).toHaveLength(1);
    dirApp.unmount();

    // 3. 核验副标题职责边界、AST 证明原样保留及 FundAccountAdvanceReceipt 切入垫资子页签隐藏重复按钮
    const pageSource = fs.readFileSync(path.join(srcRoot, "pages/funds/FundAccountsPage.vue"), "utf8");
    expect(pageSource).toContain("公司互转台账");
    expect(pageSource).toContain("借款总台账");
    expect(pageSource).toContain("资金对账流水");
    expect(pageSource).toContain('v-if="!isTargetReview"');
    expect(pageSource).toContain("provide(FUND_ACCOUNTS_ACTIVE_VIEW_KEY, activeView)");

    const advanceSource = fs.readFileSync(path.join(srcRoot, "pages/funds/FundAccountAdvanceReceipt.vue"), "utf8");
    expect(advanceSource).toContain("inject(FUND_ACCOUNTS_ACTIVE_VIEW_KEY, null)");
    expect(advanceSource).toContain("inAdvanceReceiptsTab");
    expect(advanceSource).toContain("!pending && !inAdvanceReceiptsTab");
  });

  it("公共现金与公司账户卡片提供「查看本账户明细」入口，且明细面板使用表格展开行（无抽屉）", async () => {
    const Page = compileFundAccountsPage({
      fetchFundAccounts: vi.fn().mockResolvedValue(makeReadModel()),
      fetchFundReview: vi.fn()
    });
    const root = makeNode("root");
    const app = testRenderer.createApp(Page);
    registerTDesignStubs(app);
    app.mount(root);
    await flush();

    const cashCard = findNodes(root, (node) => node.tag === "article" && node.props["data-account"] === "public_cash")[0];
    expect(cashCard).toBeDefined();
    expect(findNodes(cashCard, (node) => node.tag === "TButton" && collectText(node).includes("查看本账户明细"))).toHaveLength(1);
    expect(findNodes(cashCard, (node) => node.tag === "TButton" && collectText(node).includes("补录线下已付单据"))).toHaveLength(1);
    app.unmount();

    const panelSource = fs.readFileSync(path.join(srcRoot, "pages/funds/components/FundAccountLedgerPanel.vue"), "utf8");
    expect(panelSource).toContain("<JgLedgerTable");
    expect(panelSource).toContain("useTablePreferences");
    expect(panelSource).toContain("#expandedRow");
    expect(panelSource).toContain("#recordedAt");
    expect(panelSource).not.toContain("<t-drawer");
    expect(panelSource).toContain("导出 Excel（.xlsx）");
    expect(panelSource).toContain("exportFundAccountLedgerExcel");
  });

  it("顶部待复核提醒区同时提示待复核线下已付补录单，且会计进入时为只读查账视图（隐藏办理写页签）", async () => {
    const PageDirector = compileFundAccountsPage({
      fetchFundAccounts: vi.fn().mockResolvedValue(makeReadModel()),
      fetchFundReview: vi.fn(),
      fetchOfflinePaidBackfills: vi.fn().mockResolvedValue({
        canCreate: true,
        items: [
          {
            id: "ob-pending-1",
            code: "BL-20261209-001",
            status: "pending_review",
            statusLabel: "待财务主管复核",
            businessType: "incidental_expense",
            businessTypeLabel: "无合同日常直接付款",
            scopeKey: "public_cash",
            accountKind: "public_cash",
            accountName: "公共现金",
            openingTreatment: "included_in_opening",
            paidOn: "2026-12-05",
            paidAmountCents: "68000",
            paidAmountYuan: "680.00",
            projectId: null,
            projectName: "公司日常",
            expenseCategory: null,
            payeeName: "顺丰速运",
            loanOffsetStatus: null,
            loanOffsetAmountCents: "0",
            loanRepaidAmountCents: "0",
            remainingLoanAmountCents: "0",
            summary: "历史快递费",
            reason: "历史快递费",
            offlineDocumentNo: null,
            createdByUserId: "u-cashier",
            createdByName: "梁出纳",
            confirmedByName: null,
            confirmedAt: null,
            reversedAt: null,
            updatedAt: "2026-12-09T02:00:00Z",
            revision: 1,
            canConfirm: true,
            canReturn: true,
            canResubmit: false,
            canReverse: false
          }
        ]
      })
    });
    const dirRoot = makeNode("root");
    const dirApp = testRenderer.createApp(PageDirector);
    registerTDesignStubs(dirApp);
    dirApp.mount(dirRoot);
    await flush();

    const dirSummaryBar = findNodes(dirRoot, (node) => node.tag === "section" && node.props["aria-label"] === "资金待办摘要提醒")[0];
    expect(dirSummaryBar).toBeDefined();
    const dirExpandBtn = findNodes(dirSummaryBar, (node) => node.tag === "TButton" && collectText(node).includes("展开待办明细"))[0];
    (dirExpandBtn.props.onClick as () => void)();
    await flush();

    const banner = findNodes(dirRoot, (node) => node.tag === "section" && node.props["aria-label"] === "待财务主管复核提醒")[0];
    expect(banner).toBeDefined();
    expect(collectText(banner)).toContain("BL-20261209-001");
    expect(collectText(banner)).toContain("去复核补录单");
    dirApp.unmount();

    const PageAccountant = compileFundAccountsPage({
      fetchFundAccounts: vi.fn().mockResolvedValue(makeReadModel()),
      fetchFundReview: vi.fn(),
      globalRoleKeys: ["finance_accountant"]
    });
    const accRoot = makeNode("root");
    const accApp = testRenderer.createApp(PageAccountant);
    registerTDesignStubs(accApp);
    accApp.mount(accRoot);
    await flush();

    expect(findNodes(accRoot, (node) => node.tag === "TAlert" && String(node.props.message ?? "").includes("会计只读查账视图"))).toHaveLength(1);
    expect(findNodes(accRoot, (node) => node.tag === "TTabPanel" && node.props.value === "transfers-custody")).toHaveLength(1);
    expect(findNodes(accRoot, (node) => node.tag === "TTabPanel" && node.props.value === "accounts")).toHaveLength(1);
    expect(findNodes(accRoot, (node) => node.tag === "TTabPanel" && node.props.value === "receipts")).toHaveLength(1);
    expect(findNodes(accRoot, (node) => node.tag === "TTabPanel" && node.props.value === "principal-returns")).toHaveLength(1);
    expect(findNodes(accRoot, (node) => node.tag === "TTabPanel" && node.props.value === "history")).toHaveLength(1);
    accApp.unmount();
  });

  it("顶部待复核提醒聚合三类历史收款待复核单，并为经办人展示已退回待修改提醒", async () => {
    const Page = compileFundAccountsPage({
      fetchFundAccounts: vi.fn().mockResolvedValue(makeReadModel()),
      fetchFundReview: vi.fn(),
      fetchNonOperatingIncomes: vi.fn().mockImplementation(async (query?: { status?: string }) => {
        if (query?.status === "pending_review") {
          return {
            items: [{
              id: "noi-1",
              code: "YYW-20261205-001",
              accountName: "公共现金",
              incomeCategoryLabel: "废料/废钢变卖",
              amountYuan: "3200.00",
              receivedOn: "2026-12-05",
              createdByName: "梁出纳",
              canConfirm: true,
              canResubmit: false
            }]
          };
        }
        return {
          items: [{
            id: "noi-ret-1",
            code: "YYW-20261204-002",
            accountName: "公共现金",
            incomeCategoryLabel: "保险理赔",
            amountYuan: "1500.00",
            receivedOn: "2026-12-04",
            returnReason: "请补全过磅单号",
            canConfirm: false,
            canResubmit: true
          }]
        };
      })
    });
    const root = makeNode("root");
    const app = testRenderer.createApp(Page);
    registerTDesignStubs(app);
    app.mount(root);
    await flush();

    const summaryBar = findNodes(root, (node) => node.tag === "section" && node.props["aria-label"] === "资金待办摘要提醒")[0];
    expect(summaryBar).toBeDefined();
    const expandBtn = findNodes(summaryBar, (node) => node.tag === "TButton" && collectText(node).includes("展开待办明细"))[0];
    (expandBtn.props.onClick as () => void)();
    await flush();

    const pendingBanner = findNodes(root, (node) => node.tag === "section" && node.props["aria-label"] === "待财务主管复核提醒")[0];
    expect(pendingBanner).toBeDefined();
    expect(collectText(pendingBanner)).toContain("YYW-20261205-001");
    expect(collectText(pendingBanner)).toContain("去复核收入单");

    const returnedBanner = findNodes(root, (node) => node.tag === "section" && node.props["aria-label"] === "已退回待修改提醒")[0];
    expect(returnedBanner).toBeDefined();
    expect(collectText(returnedBanner)).toContain("YYW-20261204-002");
    expect(collectText(returnedBanner)).toContain("修改并重提");

    const shellNode = findNodes(root, (node) => node.tag === "div" && node.props.class === "shell")[0];
    expect(String(shellNode?.props["data-description"] ?? "")).toContain("公司互转台账");
    expect(String(shellNode?.props["data-description"] ?? "")).toContain("借款总台账");
    expect(String(shellNode?.props["data-description"] ?? "")).toContain("资金对账流水");
    const pageSource = fs.readFileSync(path.join(srcRoot, "pages/funds/FundAccountsPage.vue"), "utf8");
    expect(pageSource).toContain("grid-template-columns: repeat(2, minmax(0, 1fr))");
    app.unmount();
  });

  it("顶部待办横幅同时聚合待财务主管复核与已退回待修改的已归还本金补录单，并显式标注冲抵出资方与第三方代收", async () => {
    const fetchPrincipalRepaymentBackfills = vi.fn().mockImplementation(async (query?: { status?: string }) => {
      if (query?.status === "pending_review") {
        return {
          items: [
            {
              id: "prb-pending-1",
              code: "HKBL-20261214-001",
              status: "pending_review",
              contributorNameSnapshot: "张三",
              amountYuan: "30000.0000",
              paidOn: "2026-12-10",
              paymentChannel: "company",
              accountName: "甲方公司账户",
              externalChannelLabel: null,
              thirdPartyPayeeEnabled: true,
              actualPayeeName: "李四",
              createdByName: "出纳小王",
              canConfirm: true,
              canResubmit: false
            }
          ],
          readOnly: false
        };
      }
      if (query?.status === "returned") {
        return {
          items: [
            {
              id: "prb-ret-1",
              code: "HKBL-20261213-002",
              status: "returned",
              contributorNameSnapshot: "王五",
              amountYuan: "12000.0000",
              paidOn: "2026-12-09",
              paymentChannel: "external_channel",
              accountName: null,
              externalChannelLabel: "接管前原手工账",
              thirdPartyPayeeEnabled: false,
              actualPayeeName: null,
              returnReason: "请补录收据编号",
              createdByName: "出纳小王",
              canConfirm: false,
              canResubmit: true
            }
          ],
          readOnly: false
        };
      }
      return { items: [], readOnly: false };
    });

    const Page = compileFundAccountsPage({
      fetchFundAccounts: vi.fn().mockResolvedValue(makeReadModel()),
      fetchFundReview: vi.fn(),
      fetchPrincipalRepaymentBackfills
    });
    const root = makeNode("root");
    const app = testRenderer.createApp(Page);
    registerTDesignStubs(app);
    app.mount(root);
    await flush();

    const summaryBar = findNodes(root, (node) => node.tag === "section" && node.props["aria-label"] === "资金待办摘要提醒")[0];
    expect(summaryBar).toBeDefined();
    const expandBtn = findNodes(summaryBar, (node) => node.tag === "TButton" && collectText(node).includes("展开待办明细"))[0];
    (expandBtn.props.onClick as () => void)();
    await flush();

    const pendingBanner = findNodes(root, (node) => node.tag === "section" && node.props["aria-label"] === "待财务主管复核提醒")[0];
    expect(collectText(pendingBanner)).toContain("HKBL-20261214-001");
    expect(collectText(pendingBanner)).toContain("冲抵出资方：张三");
    expect(collectText(pendingBanner)).toContain("第三方代收：李四");
    expect(collectText(pendingBanner)).toContain("去复核本金补录");

    const returnedBanner = findNodes(root, (node) => node.tag === "section" && node.props["aria-label"] === "已退回待修改提醒")[0];
    expect(collectText(returnedBanner)).toContain("HKBL-20261213-002");
    expect(collectText(returnedBanner)).toContain("接管前原手工账");
    expect(collectText(returnedBanner)).toContain("请补录收据编号");
    app.unmount();
  });

  it("审批人直达 /资金余额复核/:registrationId 详情页时完整渲染本次核对资料、原有效登记与复核入口（不白屏）", async () => {
    const readModel = makeReadModel();
    const companyAccount = readModel.accounts[1];
    const pendingRow = companyAccount.history[0];
    const previousOpeningRow = {
      ...pendingRow,
      id: "reg-company-open-1",
      version: 1,
      kind: "opening" as const,
      status: "confirmed" as const,
      balanceYuan: "50000.0000",
      reason: "首次期初登记",
      canConfirm: false,
      canWithdraw: false
    };
    const fetchFundReview = vi.fn().mockResolvedValue({
      ...pendingRow,
      account: { ...companyAccount, history: [pendingRow, previousOpeningRow] },
      projects: readModel.projects
    });
    const Page = compileFundAccountsPage({
      fetchFundAccounts: vi.fn(),
      fetchFundReview,
      routeParams: { registrationId: pendingRow.id }
    });
    const root = makeNode("root");
    const app = testRenderer.createApp(Page);
    registerTDesignStubs(app);
    app.mount(root);
    await flush();

    expect(fetchFundReview).toHaveBeenCalledWith(pendingRow.id);
    const reviewSection = findNodes(root, (node) => node.tag === "section" && node.props["aria-label"] === "本次核对资料")[0];
    expect(reviewSection).toBeDefined();
    expect(collectText(reviewSection)).toContain("调整期初余额");
    expect(collectText(reviewSection)).toContain("复核余额更正");
    const priorSection = findNodes(root, (node) => node.tag === "section" && node.props["aria-label"] === "原有效登记")[0];
    expect(priorSection).toBeDefined();
    expect(collectText(priorSection)).toContain("期初余额登记");
    expect(collectText(priorSection)).toContain("¥50,000.00");
    expect(collectText(priorSection)).not.toContain(".0000");
    app.unmount();
  });

  it("顶部待办横幅同时聚合待财务主管复核与已退回待修改的历史银行扣费单，且仅公司对公户展示「登记银行扣费」", async () => {
    const readModel = makeReadModel();
    readModel.accounts[1] = {
      ...readModel.accounts[1],
      canRegisterBankFee: true
    };
    const fetchBankFees = vi.fn().mockImplementation(async (query?: { status?: string }) => {
      if (query?.status === "pending_review") {
        return {
          items: [
            {
              id: "bf-pending-1",
              code: "SXF20261214-001",
              companyName: "建工一公司",
              feeCategoryLabel: "账户管理月费",
              amountYuan: "50.00",
              occurredOn: "2026-12-05",
              createdBy: { id: "u-cashier", name: "出纳甲", phone: "13800000001" },
              returnReason: null,
              availableActions: { canConfirm: true, canResubmit: false }
            }
          ],
          summary: {}
        };
      }
      return {
        items: [
          {
            id: "bf-ret-1",
            code: "SXF20261213-002",
            companyName: "建工一公司",
            feeCategoryLabel: "短信服务费",
            amountYuan: "15.00",
            occurredOn: "2026-12-04",
            createdBy: { id: "u-fd", name: "财务主管", phone: "13800000002" },
            returnReason: "请补充银行电子回单号",
            availableActions: { canConfirm: false, canResubmit: true }
          }
        ],
        summary: {}
      };
    });
    const Page = compileFundAccountsPage({
      fetchFundAccounts: vi.fn().mockResolvedValue(readModel),
      fetchFundReview: vi.fn(),
      fetchBankFees
    });
    const root = makeNode("root");
    const app = testRenderer.createApp(Page);
    registerTDesignStubs(app);
    app.mount(root);
    await flush();

    const summaryBar = findNodes(root, (node) => node.tag === "section" && node.props["aria-label"] === "资金待办摘要提醒")[0];
    expect(summaryBar).toBeDefined();
    const expandBtn = findNodes(summaryBar, (node) => node.tag === "TButton" && collectText(node).includes("展开待办明细"))[0];
    (expandBtn.props.onClick as () => void)();
    await flush();

    const pendingBanner = findNodes(root, (node) => node.tag === "section" && node.props["aria-label"] === "待财务主管复核提醒")[0];
    expect(collectText(pendingBanner)).toContain("1 条历史银行扣费");
    expect(collectText(pendingBanner)).toContain("SXF20261214-001");
    expect(collectText(pendingBanner)).toContain("去复核银行扣费");

    const returnedBanner = findNodes(root, (node) => node.tag === "section" && node.props["aria-label"] === "已退回待修改提醒")[0];
    expect(collectText(returnedBanner)).toContain("SXF20261213-002");
    expect(collectText(returnedBanner)).toContain("请补充银行电子回单号");

    const companyTabBtn = findNodes(root, (node) => node.tag === "TButton" && collectText(node).trim() === "各公司资金")[0];
    expect(companyTabBtn).toBeDefined();
    (companyTabBtn.props.onClick as () => void)();
    await flush();
    expect(collectText(root)).toContain("登记银行扣费");
    app.unmount();
  });

  it("首屏仅发起 2 个聚合请求（零隐藏页签全量列表预拉），展开待办后仅按需拉取非零类别", async () => {
    const fetchFundAccounts = vi.fn().mockResolvedValue(makeReadModel());
    const fetchFundAccountTabBadges = vi.fn().mockResolvedValue({
      offlineBackfills: { pending: 1, returned: 0 },
      cashReturns: { pending: 0, returned: 0 },
      advances: { pending: 0, returned: 0 },
      nonOpIncomes: { pending: 0, returned: 0 },
      companyPoolReceipts: { pending: 0, returned: 0 },
      legacyDebtOffsets: { pending: 0 },
      principalBackfills: { pending: 0, returned: 0 },
      bankFees: { pending: 0, returned: 0 }
    });
    const fetchOfflinePaidBackfills = vi.fn().mockResolvedValue({ items: [], canCreate: true });
    const fetchProjectCashReturns = vi.fn().mockResolvedValue({ items: [] });
    const fetchFundAdvances = vi.fn().mockResolvedValue({ items: [] });
    const fetchNonOperatingIncomes = vi.fn().mockResolvedValue({ items: [] });
    const fetchCompanyPoolReceipts = vi.fn().mockResolvedValue({ items: [] });
    const fetchContractLegacyDebtOffsets = vi.fn().mockResolvedValue({ items: [] });
    const fetchPrincipalRepaymentBackfills = vi.fn().mockResolvedValue({ items: [], readOnly: true });
    const fetchBankFees = vi.fn().mockResolvedValue({ items: [] });

    const Page = compileFundAccountsPage({
      fetchFundAccounts,
      fetchFundAccountTabBadges,
      fetchFundReview: vi.fn(),
      fetchOfflinePaidBackfills,
      fetchProjectCashReturns,
      fetchFundAdvances,
      fetchNonOperatingIncomes,
      fetchCompanyPoolReceipts,
      fetchContractLegacyDebtOffsets,
      fetchPrincipalRepaymentBackfills,
      fetchBankFees
    });
    const root = makeNode("root");
    const app = testRenderer.createApp(Page);
    registerTDesignStubs(app);
    app.mount(root);
    await flush();

    expect(fetchFundAccounts).toHaveBeenCalledTimes(1);
    expect(fetchFundAccountTabBadges).toHaveBeenCalledTimes(1);
    expect(fetchOfflinePaidBackfills).not.toHaveBeenCalled();
    expect(fetchProjectCashReturns).not.toHaveBeenCalled();
    expect(fetchFundAdvances).not.toHaveBeenCalled();
    expect(fetchNonOperatingIncomes).not.toHaveBeenCalled();
    expect(fetchCompanyPoolReceipts).not.toHaveBeenCalled();
    expect(fetchContractLegacyDebtOffsets).not.toHaveBeenCalled();
    expect(fetchPrincipalRepaymentBackfills).not.toHaveBeenCalled();
    expect(fetchBankFees).not.toHaveBeenCalled();

    const summaryBar = findNodes(root, (node) => node.tag === "section" && node.props["aria-label"] === "资金待办摘要提醒")[0];
    expect(collectText(summaryBar)).toContain("2 条待财务主管复核");
    const expandBtn = findNodes(summaryBar, (node) => node.tag === "TButton" && collectText(node).includes("展开待办明细"))[0];
    (expandBtn.props.onClick as () => void)();
    await flush();

    expect(fetchOfflinePaidBackfills).toHaveBeenCalledTimes(1);
    expect(fetchOfflinePaidBackfills).toHaveBeenCalledWith({ status: "pending_review" });
    expect(fetchProjectCashReturns).not.toHaveBeenCalled();
    expect(fetchFundAdvances).not.toHaveBeenCalled();
    expect(fetchBankFees).not.toHaveBeenCalled();
    app.unmount();
  });

  it("首屏加载中（accounts 为空）展示骨架屏且不渲染空账户卡片", async () => {
    let resolveAccounts!: (val: FundAccountsReadModel) => void;
    const fetchFundAccounts = vi.fn(() => new Promise<FundAccountsReadModel>((resolve) => { resolveAccounts = resolve; }));
    const Page = compileFundAccountsPage({
      fetchFundAccounts,
      fetchFundReview: vi.fn()
    });
    const root = makeNode("root");
    const app = testRenderer.createApp(Page);
    registerTDesignStubs(app);
    app.mount(root);
    await flush();

    expect(findNodes(root, (node) => node.tag === "TSkeleton")).toHaveLength(1);
    expect(findNodes(root, (node) => node.tag === "article")).toHaveLength(0);

    resolveAccounts(makeReadModel());
    await flush();
    expect(findNodes(root, (node) => node.tag === "TSkeleton")).toHaveLength(0);
    expect(findNodes(root, (node) => node.tag === "article").length).toBeGreaterThan(0);
    app.unmount();
  });

  it("待办角标接口失败时展示明确错误与重试按钮，且不把已有角标计数静默归零", async () => {
    const fetchFundAccountTabBadges = vi.fn()
      .mockResolvedValueOnce({
        offlineBackfills: { pending: 2, returned: 0 },
        cashReturns: { pending: 0, returned: 0 },
        advances: { pending: 0, returned: 0 },
        nonOpIncomes: { pending: 0, returned: 0 },
        companyPoolReceipts: { pending: 0, returned: 0 },
        legacyDebtOffsets: { pending: 0 },
        principalBackfills: { pending: 0, returned: 0 },
        bankFees: { pending: 0, returned: 0 }
      })
      .mockRejectedValueOnce(new Error("badges network error"))
      .mockResolvedValueOnce({
        offlineBackfills: { pending: 3, returned: 0 },
        cashReturns: { pending: 0, returned: 0 },
        advances: { pending: 0, returned: 0 },
        nonOpIncomes: { pending: 0, returned: 0 },
        companyPoolReceipts: { pending: 0, returned: 0 },
        legacyDebtOffsets: { pending: 0 },
        principalBackfills: { pending: 0, returned: 0 },
        bankFees: { pending: 0, returned: 0 }
      });

    const onSavedRef: { emit?: () => void } = {};
    const Page = compileFundAccountsPage({
      fetchFundAccounts: vi.fn().mockResolvedValue(makeReadModel()),
      fetchFundAccountTabBadges,
      fetchFundReview: vi.fn(),
      onSavedRef
    });
    const root = makeNode("root");
    const app = testRenderer.createApp(Page);
    registerTDesignStubs(app);
    app.mount(root);
    await flush();

    // 首次成功：1 条余额更正 + 2 条线下补录 = 3
    let summaryBar = findNodes(root, (node) => node.tag === "section" && node.props["aria-label"] === "资金待办摘要提醒")[0];
    expect(collectText(summaryBar)).toContain("3 条待财务主管复核");

    // 通过子组件 @saved 触发真实刷新，此时角标接口失败：必须保留原角标 3，并弹出带重试按钮的错误提示
    expect(onSavedRef.emit).toBeDefined();
    onSavedRef.emit!();
    await flush();

    summaryBar = findNodes(root, (node) => node.tag === "section" && node.props["aria-label"] === "资金待办摘要提醒")[0];
    expect(collectText(summaryBar)).toContain("3 条待财务主管复核");

    const badgeErrorAlert = findNodes(root, (node) => node.tag === "TAlert" && node.props["aria-label"] === "待办角标读取失败提醒")[0];
    expect(badgeErrorAlert).toBeDefined();
    const retryBtn = findNodes(badgeErrorAlert, (node) => node.tag === "TButton" && collectText(node).includes("重试"))[0];
    expect(retryBtn).toBeDefined();

    // 点击重试恢复并更新为 1 + 3 = 4
    (retryBtn.props.onClick as () => void)();
    await flush();
    expect(findNodes(root, (node) => node.tag === "TAlert" && node.props["aria-label"] === "待办角标读取失败提醒")).toHaveLength(0);
    summaryBar = findNodes(root, (node) => node.tag === "section" && node.props["aria-label"] === "资金待办摘要提醒")[0];
    expect(collectText(summaryBar)).toContain("4 条待财务主管复核");
    app.unmount();
  });

  it("展开待办懒加载明细部分失败时保留原待办角标不跳 0，并展示失败明细与重试按钮", async () => {
    const fetchFundAccountTabBadges = vi.fn().mockResolvedValue({
      offlineBackfills: { pending: 0, returned: 0 },
      cashReturns: { pending: 0, returned: 0 },
      advances: { pending: 0, returned: 0 },
      nonOpIncomes: { pending: 0, returned: 0 },
      companyPoolReceipts: { pending: 0, returned: 0 },
      legacyDebtOffsets: { pending: 0 },
      principalBackfills: { pending: 0, returned: 0 },
      bankFees: { pending: 2, returned: 0 }
    });
    const fetchBankFees = vi.fn()
      .mockRejectedValueOnce(new Error("bank fee timeout"))
      .mockResolvedValueOnce({
        items: [
          {
            id: "bf-1",
            code: "SXF-001",
            companyName: "建工一公司",
            feeCategoryLabel: "账户管理费",
            amountYuan: "30.00",
            occurredOn: "2026-12-10",
            createdBy: { id: "u-1", name: "出纳", phone: "13800000001" },
            availableActions: { canConfirm: true, canResubmit: false }
          },
          {
            id: "bf-2",
            code: "SXF-002",
            companyName: "建工一公司",
            feeCategoryLabel: "短信费",
            amountYuan: "15.00",
            occurredOn: "2026-12-11",
            createdBy: { id: "u-1", name: "出纳", phone: "13800000001" },
            availableActions: { canConfirm: true, canResubmit: false }
          }
        ]
      });

    const Page = compileFundAccountsPage({
      fetchFundAccounts: vi.fn().mockResolvedValue(makeReadModel()),
      fetchFundAccountTabBadges,
      fetchFundReview: vi.fn(),
      fetchBankFees
    });
    const root = makeNode("root");
    const app = testRenderer.createApp(Page);
    registerTDesignStubs(app);
    app.mount(root);
    await flush();

    // 1 条余额更正 + 2 条银行扣费 = 3
    let summaryBar = findNodes(root, (node) => node.tag === "section" && node.props["aria-label"] === "资金待办摘要提醒")[0];
    expect(collectText(summaryBar)).toContain("3 条待财务主管复核");

    // 展开后银行扣费接口失败：角标绝不能从 3 静默掉到 1，并显示带重试按钮的错误提示
    const expandBtn = findNodes(summaryBar, (node) => node.tag === "TButton" && collectText(node).includes("展开待办明细"))[0];
    (expandBtn.props.onClick as () => void)();
    await flush();

    summaryBar = findNodes(root, (node) => node.tag === "section" && node.props["aria-label"] === "资金待办摘要提醒")[0];
    expect(collectText(summaryBar)).toContain("3 条待财务主管复核");
    const detailErrorAlert = findNodes(summaryBar, (node) => node.tag === "TAlert" && node.props["aria-label"] === "待办明细读取失败提醒")[0];
    expect(detailErrorAlert).toBeDefined();
    expect(String(detailErrorAlert.props.message)).toContain("待复核历史银行扣费");

    // 点击重试恢复并展示明细
    const retryBtn = findNodes(detailErrorAlert, (node) => node.tag === "TButton" && collectText(node).includes("重试"))[0];
    expect(retryBtn).toBeDefined();
    (retryBtn.props.onClick as () => void)();
    await flush();

    expect(findNodes(root, (node) => node.tag === "TAlert" && node.props["aria-label"] === "待办明细读取失败提醒")).toHaveLength(0);
    expect(collectText(root)).toContain("SXF-001");
    expect(collectText(root)).toContain("SXF-002");
    app.unmount();
  });

  it("顶部展示集团资金总池真实汇总条，并在切入收款入账分组时隐藏顶部重复收款按钮避免上下重复入口", async () => {
    const model = makeReadModel();
    model.accounts[0]!.canRegisterCashReturn = true;
    model.accounts[1]!.canRegisterAdvance = true;
    const Page = compileFundAccountsPage({
      fetchFundAccounts: vi.fn().mockResolvedValue(model),
      fetchFundReview: vi.fn()
    });
    const root = makeNode("root");
    const app = testRenderer.createApp(Page);
    registerTDesignStubs(app);
    app.mount(root);
    await flush();

    // 1. 顶部集团总池汇总条基于当前已加载账户真实累加（10,000 + 50,000 = 60,000.00）
    const poolStrip = findNodes(
      root,
      (node) => node.tag === "section" && node.props["aria-label"] === "集团资金总池汇总"
    )[0];
    expect(poolStrip).toBeDefined();
    expect(collectText(poolStrip)).toContain("集团已确认总余额");
    expect(collectText(poolStrip)).toContain("¥60,000.00");
    expect(collectText(poolStrip)).toContain("活跃资金账户");
    expect(collectText(poolStrip)).toContain("2 个");

    // 2. 非收款入账页签下，顶部保留收款快捷入口并把另外 3 类收款收纳为 1 个下拉菜单，不平铺 4 个重复写按钮
    const otherReceiptDropdown = findNodes(root, (node) => node.tag === "TButton" && collectText(node).includes("其他收款入账"))[0];
    expect(otherReceiptDropdown).toBeDefined();
    expect(findNodes(root, (node) => node.tag === "TButton" && collectText(node).includes("登记项目回流款"))).toHaveLength(0);

    // 3. 切入「收款入账」分组后，顶部收款快捷按钮隐藏（由收款子页签内主入口承接，彻底去重）
    const topTabs = findNodes(root, (node) => node.tag === "TTabs")[0];
    expect(topTabs).toBeDefined();
    (topTabs.props["onUpdate:modelValue"] as (val: string) => void)("receipts");
    await flush();

    expect(findNodes(root, (node) => node.tag === "TButton" && collectText(node).includes("其他收款入账"))).toHaveLength(0);
    expect(findNodes(root, (node) => node.tag === "TButton" && collectText(node).includes("集团资金池与项目内部银行总表"))).toHaveLength(1);
    app.unmount();
  });
});
