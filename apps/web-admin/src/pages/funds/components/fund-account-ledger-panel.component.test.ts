import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import type { FundAccount, FundAccountLedgerEntry } from "../../../api/fund-account.api";
import { useTablePreferences } from "../../../app/use-table-preferences";
import { JgLedgerSummaryCell } from "../../../components/jg-ledger-table.config";
import * as ledgerHelpers from "../fund-account-ledger.helpers";
import * as sortHelpers from "../fund-table-sort.helpers";

const srcRoot = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));

type TestNode = {
  tag: string;
  text: string;
  props: Record<string, unknown>;
  children: TestNode[];
  parent: TestNode | null;
};

const makeNode = (tag: string, text = ""): TestNode => ({
  tag,
  text,
  props: {},
  children: [],
  parent: null
});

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
  setText: (target, text) => {
    target.text = text;
  },
  setElementText: (target, text) => {
    target.text = text;
    target.children = [];
  },
  parentNode: (target) => target?.parent ?? null,
  nextSibling: (target) => {
    if (!target?.parent) return null;
    const siblings = target.parent.children;
    const idx = siblings.indexOf(target);
    return idx >= 0 && idx + 1 < siblings.length ? siblings[idx + 1]! : null;
  },
  patchProp: (target, key, _old, value) => {
    target.props[key] = value;
  }
});

function collectText(node: TestNode): string {
  return [node.text, ...node.children.map(collectText)].filter(Boolean).join(" ");
}

function findNodes(node: TestNode, predicate: (item: TestNode) => boolean): TestNode[] {
  const hits = predicate(node) ? [node] : [];
  for (const child of node.children) {
    hits.push(...findNodes(child, predicate));
  }
  return hits;
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

function registerTDesignStubs(app: ReturnType<typeof testRenderer.createApp>) {
  const passthrough = (name: string) =>
    defineComponent({
      name,
      props: [
        "modelValue",
        "value",
        "theme",
        "variant",
        "size",
        "message",
        "description",
        "options",
        "disabled",
        "loading",
        "data",
        "columns",
        "placeholder"
      ],
      emits: ["update:modelValue", "click", "expand-change"],
      setup(props, { slots, emit }) {
        return () =>
          h(
            name,
            {
              ...props,
              onClick: () => emit("click"),
              "onUpdate:modelValue": (value: unknown) => emit("update:modelValue", value)
            },
            [
              props.message ? h("span", {}, String(props.message)) : null,
              props.description ? h("span", {}, String(props.description)) : null,
              ...(name === "TTable" && Array.isArray(props.data)
                ? (props.data as Array<Record<string, unknown>>).map((row) =>
                    h("tr", { "data-row-id": row.id }, [
                      slots.occurredDate?.({ row }),
                      slots.business?.({ row }),
                      slots.parties?.({ row }),
                      slots.change?.({ row }),
                      slots.balance?.({ row }),
                      slots.actor?.({ row }),
                      slots.recordedAt?.({ row }),
                      slots.actions?.({ row })
                    ])
                  )
                : []),
              slots.operation?.(),
              slots.default?.()
            ]
          );
      }
    });
  for (const name of [
    "TAlert",
    "TButton",
    "TCheckbox",
    "TDatePicker",
    "TEmpty",
    "TInput",
    "TSelect",
    "TTable",
    "TTag"
  ]) {
    app.component(name, passthrough(name));
  }
}

function compileLedgerPanel(
  exportMock: ReturnType<typeof vi.fn>,
  options: { mobile?: boolean } = {}
) {
  const source = fs.readFileSync(
    path.join(srcRoot, "pages/funds/components/FundAccountLedgerPanel.vue"),
    "utf8"
  );
  const { descriptor } = parse(source, { filename: "FundAccountLedgerPanel.vue" });
  const script = compileScript(descriptor, {
    id: "FundAccountLedgerPanel.vue",
    inlineTemplate: true
  });
  const compiled = ts.transpileModule(script.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {} as { default: Vue.Component };
  const resolver = (specifier: string): unknown => {
    if (specifier === "vue") return Vue;
    if (specifier === "@jiangkong/shared-domain") {
      return { chinaDateTimeInput: () => "2026-08-15 12:00:00" };
    }
    if (specifier === "../../../api/error-message") {
      return {
        formatUnknownApiError: (e: unknown, fallback: string) =>
          e instanceof Error ? e.message : fallback
      };
    }
    if (specifier === "../../../api/fund-account.api") {
      return { exportFundAccountLedgerExcel: exportMock };
    }
    if (specifier === "../../../app/use-table-preferences") {
      return { useTablePreferences };
    }
    if (specifier === "../../../components/JgLedgerTable.vue") {
      return {
        default: defineComponent({
          name: "JgLedgerTable",
          props: ["data", "preferences", "expandedRowKeys", "expandIcon", "rowKey", "size", "bordered", "hover"],
          emits: ["expand-change", "sort-change", "reset-preferences"],
          setup(props, { slots, emit }) {
            return () =>
              h(
                "JgLedgerTable",
                {
                  data: props.data,
                  preferences: props.preferences,
                  onSortChange: (sort: unknown) => emit("sort-change", sort),
                  onExpandChange: (keys: unknown) => emit("expand-change", keys)
                },
                [
                  slots["toolbar-left"]?.(),
                  ...(Array.isArray(props.data)
                    ? (props.data as Array<Record<string, unknown>>).map((row) =>
                        h("tr", { "data-row-id": row.id }, [
                          slots.occurredDate?.({ row }),
                          slots.business?.({ row }),
                          slots.parties?.({ row }),
                          slots.change?.({ row }),
                          slots.balance?.({ row }),
                          slots.actor?.({ row }),
                          slots.recordedAt?.({ row }),
                          slots.actions?.({ row })
                        ])
                      )
                    : [])
                ]
              );
          }
        })
      };
    }
    if (specifier === "../../../components/jg-ledger-table.config") {
      return { JgLedgerSummaryCell };
    }
    if (specifier === "../../../components/JgAmount.vue") {
      return {
        default: defineComponent({
          name: "JgAmount",
          props: ["value", "cents", "prefix", "tone", "size", "align"],
          setup(props) {
            return () => h("JgAmount", { ...props }, `${props.prefix ?? "¥"}${props.value ?? props.cents ?? ""}`);
          }
        })
      };
    }
    if (specifier === "../../../components/JgStatusTag.vue") {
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
    if (specifier === "../../../components/JgMobileRecordCard.vue") {
      return {
        default: defineComponent({
          name: "JgMobileRecordCard",
          props: ["title", "code", "subtitle", "statusLabel", "statusTone", "parties", "facts", "footerMeta"],
          setup(props, { slots }) {
            return () =>
              h("JgMobileRecordCard", { ...props }, [
                h("div", {}, String(props.title ?? "")),
                props.code ? h("div", {}, String(props.code)) : null,
                props.subtitle ? h("div", {}, String(props.subtitle)) : null,
                props.statusLabel ? h("span", {}, String(props.statusLabel)) : null,
                slots.tags?.(),
                slots.amount?.(),
                props.parties
                  ? h(
                      "div",
                      {},
                      `${(props.parties as { payerName?: string }).payerName ?? ""} → ${(props.parties as { payeeName?: string }).payeeName ?? ""}`
                    )
                  : null,
                ...((props.facts as Array<{ label: string; value?: unknown; amount?: unknown }> | undefined) ?? []).map((fact) =>
                  h("span", {}, `${fact.label}:${String(fact.value ?? fact.amount ?? "")}`)
                ),
                slots.extra?.(),
                slots.actions?.()
              ]);
          }
        })
      };
    }
    if (specifier === "../../../components/JgBusinessRecordLink.vue") {
      return {
        default: defineComponent({
          name: "JgBusinessRecordLink",
          props: ["to", "label", "appearance", "size", "newTab"],
          setup(props) {
            return () => h("JgBusinessRecordLink", { to: props.to, label: props.label }, props.label);
          }
        })
      };
    }
    if (specifier === "../../organization/use-personnel-mobile") {
      return { usePersonnelMobile: () => Vue.ref(Boolean(options.mobile)) };
    }
    if (specifier === "../fund-account-ledger.helpers") {
      return ledgerHelpers;
    }
    if (specifier === "../fund-table-sort.helpers") {
      return sortHelpers;
    }
    throw new Error(`Unexpected dependency in FundAccountLedgerPanel: ${specifier}`);
  };
  new Function("require", "exports", compiled)(resolver, exports);
  return exports.default;
}

function makeUpwardEntry(overrides: Partial<FundAccountLedgerEntry> = {}): FundAccountLedgerEntry {
  return {
    id: "reg:remit-1",
    entrySource: "upward_remittance",
    registrationId: "remit-1",
    executionId: null,
    scopeKey: "company:co-1",
    accountName: "我方一公司",
    accountKind: "company",
    kind: "upward_remittance_receipt",
    businessKind: "upward_remittance_receipt",
    businessKindLabel: "对上合同工程款到账",
    status: "confirmed",
    statusLabel: "已生效",
    affectsBalance: true,
    includedInOpening: false,
    direction: "inflow",
    changeYuan: "+5000.0000",
    originalAmountYuan: "5000.0000",
    balanceAfterYuan: "15000.0000",
    occurredDate: "2026-08-15",
    recordedAt: "2026-08-15T04:00:00.000Z",
    sequenceOrder: 3,
    businessCode: "HT-UP-001",
    projectId: "proj-1",
    projectName: "测试高铁站前工程",
    summary: "对上合同工程款到账 · 合同 HT-UP-001 · 结算 2026-08",
    payerName: "施工企业甲",
    payeeName: "我方一公司",
    reason: "施工企业按期拨付工程款",
    evidenceReference: "建行回单 R-001",
    reconciliationNote: null,
    actorName: "梁出纳",
    confirmedByName: "梁出纳",
    confirmedAt: "2026-08-15T04:00:00.000Z",
    reviewNote: null,
    closeReason: null,
    closedByName: null,
    detailPath: "/项目经营?projectId=proj-1",
    detailActionLabel: "查看项目总览",
    sourceChanges: [],
    coveredPaymentCount: 0,
    approvalEvidence: [],
    canConfirm: false,
    canWithdraw: false,
    pendingConfiguration: false,
    ...overrides
  };
}

describe("FundAccountLedgerPanel Batch 3 upward remittance & Excel export", () => {
  it("renders upward remittance tags, project overview link, folded opening items, and wires 导出 Excel（.xlsx）", async () => {
    const exportMock = vi.fn().mockResolvedValue({ fileName: "资金明细.xlsx" });
    const Panel = compileLedgerPanel(exportMock);
    const account: FundAccount = {
      scopeKey: "company:co-1",
      name: "我方一公司",
      kind: "company",
      active: true,
      companyEntityId: "co-1",
      balanceYuan: "15000.0000",
      currentRegistrationId: "remit-1",
      asOfDate: "2026-08-10",
      custodianLabel: "出纳",
      sources: [],
      projectBalances: [],
      history: [],
      canRegisterBalance: true,
      canRegisterOpening: true,
      canRequestCorrection: true,
      canReview: true,
      ledgerEntries: [
        makeUpwardEntry(),
        makeUpwardEntry({
          id: "reg:remit-corr",
          businessKind: "upward_remittance_correction",
          businessKindLabel: "对上合同工程款更正",
          direction: "outflow",
          changeYuan: "-500.0000",
          balanceAfterYuan: "14500.0000",
          sequenceOrder: 4
        }),
        makeUpwardEntry({
          id: "upward:hist-1",
          registrationId: null,
          businessKind: "upward_remittance_receipt",
          businessKindLabel: "对上合同工程款到账",
          statusLabel: "已含核对余额（不重复增加）",
          affectsBalance: false,
          includedInOpening: true,
          direction: "none",
          changeYuan: null,
          originalAmountYuan: "3000.0000",
          balanceAfterYuan: null,
          sequenceOrder: 2
        })
      ]
    };

    const root = makeNode("root");
    const app = testRenderer.createApp(Panel, {
      accounts: [account],
      projects: [{ id: "proj-1", name: "测试高铁站前工程" }],
      selectedScopeKey: "company:co-1",
      includeNonEffective: false
    });
    registerTDesignStubs(app);
    app.mount(root);
    await flush();

    // Verify upward remittance tags + project link
    const text = collectText(root);
    expect(text).toContain("对上合同工程款到账");
    expect(text).toContain("对上合同工程款更正");
    expect(text).not.toContain("已含核对余额（不重复增加）");

    const projectLinks = findNodes(
      root,
      (n) => n.tag === "JgBusinessRecordLink" && n.props.to === "/项目经营?projectId=proj-1"
    );
    expect(projectLinks.length).toBeGreaterThanOrEqual(2);
    expect(projectLinks[0]!.props.label).toBe("查看项目总览");

    // Toggle opening-included checkbox & select upward_remittance filter
    const kindSelect = findNodes(
      root,
      (n) => n.tag === "TSelect" && n.props.placeholder === "业务类型"
    )[0]!;
    (kindSelect.props["onUpdate:modelValue"] as (v: string) => void)("upward_remittance");
    const openingCheckbox = findNodes(
      root,
      (n) => n.tag === "TCheckbox" && collectText(n).includes("历史收支单据")
    )[0]!;
    (openingCheckbox.props["onUpdate:modelValue"] as (v: boolean) => void)(true);
    await flush();
    expect(collectText(root)).toContain("已含核对余额（不重复增加）");
    expect(collectText(root)).toContain("原收");

    // Trigger Excel export button & inspect arguments
    const exportButton = findNodes(
      root,
      (n) => n.tag === "TButton" && collectText(n).includes("导出 Excel（.xlsx）")
    )[0]!;
    (exportButton.props.onClick as () => void)();
    await flush();

    expect(exportMock).toHaveBeenCalledWith(
      expect.objectContaining({
        scopeKey: "company:co-1",
        businessKindGroup: "upward_remittance",
        includeNonEffective: false,
        includeOpeningIncluded: true
      })
    );

    // Export failure shows warning alert rather than failing silently
    exportMock.mockRejectedValueOnce(new Error("当前角色无权导出该资金明细账"));
    (exportButton.props.onClick as () => void)();
    await flush();
    expect(collectText(root)).toContain("当前角色无权导出该资金明细账");

    app.unmount();
  });

  it("widens 经办人 column to >=120px, shows 登记时间 in main table, and supports desc -> undefined -> asc sort cycling", async () => {
    const exportMock = vi.fn();
    const Panel = compileLedgerPanel(exportMock);
    const account: FundAccount = {
      scopeKey: "company:co-1",
      name: "我方一公司",
      kind: "company",
      active: true,
      companyEntityId: "co-1",
      balanceYuan: "15000.0000",
      currentRegistrationId: "remit-2",
      asOfDate: "2026-08-10",
      custodianLabel: "出纳",
      sources: [],
      projectBalances: [],
      history: [],
      canRegisterBalance: true,
      canRegisterOpening: true,
      canRequestCorrection: true,
      canReview: true,
      ledgerEntries: [
        makeUpwardEntry({
          id: "entry-old",
          recordedAt: "2026-08-14T02:00:00.000Z",
          occurredDate: "2026-08-14",
          changeYuan: "+1000.0000",
          sequenceOrder: 1
        }),
        makeUpwardEntry({
          id: "entry-new",
          recordedAt: "2026-08-16T02:00:00.000Z",
          occurredDate: "2026-08-16",
          changeYuan: "+5000.0000",
          sequenceOrder: 2
        })
      ]
    };

    const root = makeNode("root");
    const app = testRenderer.createApp(Panel, {
      accounts: [account],
      projects: [{ id: "proj-1", name: "测试高铁站前工程" }],
      selectedScopeKey: "company:co-1",
      includeNonEffective: false
    });
    registerTDesignStubs(app);
    app.mount(root);
    await flush();

    const tableNode = findNodes(root, (n) => n.tag === "JgLedgerTable")[0]!;
    const prefs = tableNode.props.preferences as {
      resolvedColumns: { value: Array<{ colKey?: string; width?: number }> };
      sort: { value: { key: string; direction: string } | null };
    };
    const actorCol = prefs.resolvedColumns.value.find((col) => col.colKey === "actor");
    expect(actorCol?.width).toBeGreaterThanOrEqual(120);
    expect(prefs.resolvedColumns.value.some((col) => col.colKey === "recordedAt")).toBe(true);
    expect(collectText(root)).toContain("2026-08-15 12:00:00");

    // 默认倒序：entry-new 在前
    const rowsBefore = (tableNode.props.data as FundAccountLedgerEntry[]).map((row) => row.id);
    expect(rowsBefore).toEqual(["entry-new", "entry-old"]);

    // 模拟 TDesign 点击默认倒序列发出 undefined -> 切换到 recordedAt asc
    (tableNode.props.onSortChange as (s: unknown) => void)(undefined);
    await flush();
    expect(prefs.sort.value).toEqual({ key: "recordedAt", direction: "asc" });
    const rowsAsc = (tableNode.props.data as FundAccountLedgerEntry[]).map((row) => row.id);
    expect(rowsAsc).toEqual(["entry-old", "entry-new"]);

    app.unmount();
  });

  it("renders owner_direct three states with 原冲 prefix, /项目经营?projectId=...&tab=operations link, and owner_direct export filter", async () => {
    const exportMock = vi.fn().mockResolvedValue(undefined);
    const Panel = compileLedgerPanel(exportMock);
    const account: FundAccount = {
      scopeKey: "company:gc-1",
      name: "我方总包公司",
      kind: "company",
      active: true,
      companyEntityId: "gc-1",
      balanceYuan: "85000.0000",
      currentRegistrationId: "od-3",
      asOfDate: "2026-12-10",
      custodianLabel: "出纳",
      sources: [],
      projectBalances: [],
      history: [],
      canRegisterBalance: true,
      canRegisterOpening: true,
      canRequestCorrection: true,
      canReview: true,
      ledgerEntries: [
        makeUpwardEntry({
          id: "od-receipt-1",
          scopeKey: "company:gc-1",
          accountName: "我方总包公司",
          entrySource: "owner_direct_receipt",
          kind: "owner_direct_receipt",
          businessKind: "owner_direct_receipt",
          businessKindLabel: "业主直接工程款到账",
          direction: "inflow",
          changeYuan: "+100000.0000",
          originalAmountYuan: "100000.0000",
          balanceAfterYuan: "100000.0000",
          projectId: "proj-self-1",
          projectName: "自营示范项目",
          payerName: "昆明建设业主单位",
          payeeName: "我方总包公司",
          detailPath: null,
          detailActionLabel: null,
          sequenceOrder: 1
        }),
        makeUpwardEntry({
          id: "od-corr-1",
          scopeKey: "company:gc-1",
          accountName: "我方总包公司",
          entrySource: "owner_direct_receipt",
          kind: "owner_direct_correction",
          businessKind: "owner_direct_correction",
          businessKindLabel: "业主直接收款更正",
          direction: "outflow",
          changeYuan: "-15000.0000",
          originalAmountYuan: "15000.0000",
          balanceAfterYuan: "85000.0000",
          projectId: "proj-self-1",
          projectName: "自营示范项目",
          detailPath: null,
          detailActionLabel: null,
          sequenceOrder: 2
        }),
        makeUpwardEntry({
          id: "od-rev-hist-1",
          scopeKey: "company:gc-1",
          accountName: "我方总包公司",
          entrySource: "owner_direct_receipt",
          kind: "owner_direct_reversal",
          businessKind: "owner_direct_reversal",
          businessKindLabel: "业主直接收款冲减",
          affectsBalance: false,
          includedInOpening: true,
          direction: "none",
          changeYuan: null,
          originalAmountYuan: "5000.0000",
          balanceAfterYuan: null,
          projectId: "proj-self-1",
          projectName: "自营示范项目",
          detailPath: null,
          detailActionLabel: null,
          sequenceOrder: 3
        })
      ]
    };

    const root = makeNode("root");
    const app = testRenderer.createApp(Panel, {
      accounts: [account],
      projects: [{ id: "proj-self-1", name: "自营示范项目" }],
      selectedScopeKey: "company:gc-1",
      includeNonEffective: false
    });
    registerTDesignStubs(app);
    app.mount(root);
    await flush();

    // 开启「显示已含期初历史收支单据」以渲染历史冲减行
    const openingCheckbox = findNodes(
      root,
      (n) => n.tag === "TCheckbox" && collectText(n).includes("历史收支单据")
    )[0];
    expect(openingCheckbox).toBeDefined();
    (openingCheckbox!.props["onUpdate:modelValue"] as (v: boolean) => void)(true);
    await flush();

    const kindSelect = findNodes(
      root,
      (n) => n.tag === "TSelect" && n.props.placeholder === "业务类型"
    )[0]!;
    (kindSelect.props["onUpdate:modelValue"] as (v: string) => void)("owner_direct");
    await flush();

    const text = collectText(root);
    expect(text).toContain("业主直接工程款到账");
    expect(text).toContain("业主直接收款更正");
    expect(text).toContain("业主直接收款冲减");
    expect(text).toContain("原冲");

    const detailLinks = findNodes(root, (n) => n.tag === "JgBusinessRecordLink");
    expect(
      detailLinks.some(
        (link) =>
          link.props.to === "/项目经营?projectId=proj-self-1&tab=operations" &&
          link.props.label === "查看项目收款"
      )
    ).toBe(true);

    const exportBtn = findNodes(
      root,
      (n) => n.tag === "TButton" && collectText(n).includes("导出 Excel（.xlsx）")
    )[0]!;
    (exportBtn.props.onClick as () => void)();
    await flush();

    expect(exportMock).toHaveBeenCalledWith(
      expect.objectContaining({
        scopeKey: "company:gc-1",
        businessKindGroup: "owner_direct",
        includeOpeningIncluded: true
      })
    );

    app.unmount();
  });

  it("手机端使用 JgMobileRecordCard 渲染账户流水（方向类型、对方单位/经办人、摘要、JgAmount 金额与状态）", async () => {
    const exportMock = vi.fn().mockResolvedValue({ fileName: "资金明细.xlsx" });
    const Panel = compileLedgerPanel(exportMock, { mobile: true });
    const account: FundAccount = {
      scopeKey: "company:co-1",
      name: "我方一公司",
      kind: "company",
      active: true,
      companyEntityId: "co-1",
      balanceYuan: "15000.0000",
      currentRegistrationId: "remit-1",
      asOfDate: "2026-08-10",
      custodianLabel: "出纳",
      sources: [],
      projectBalances: [],
      history: [],
      canRegisterBalance: true,
      canRegisterOpening: true,
      canRequestCorrection: true,
      canReview: true,
      ledgerEntries: [makeUpwardEntry()]
    };

    const root = makeNode("root");
    const app = testRenderer.createApp(Panel, {
      accounts: [account],
      projects: [{ id: "proj-1", name: "测试高铁站前工程" }],
      selectedScopeKey: "company:co-1"
    });
    registerTDesignStubs(app);
    app.mount(root);
    await flush();

    const cards = findNodes(root, (n) => n.tag === "JgMobileRecordCard");
    expect(cards).toHaveLength(1);
    const cardText = collectText(cards[0]!);
    expect(cardText).toContain("对上合同工程款到账");
    expect(cardText).toContain("施工企业甲 → 我方一公司");
    expect(cardText).toContain("测试高铁站前工程");
    expect(cardText).toContain("梁出纳");
    expect(cardText).toContain("已生效");

    const amountNodes = findNodes(cards[0]!, (n) => n.tag === "JgAmount");
    expect(amountNodes.length).toBeGreaterThanOrEqual(1);
    expect(findNodes(root, (n) => n.tag === "JgLedgerTable")).toHaveLength(0);

    app.unmount();
  });
});
