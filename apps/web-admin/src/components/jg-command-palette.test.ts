import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it, vi } from "vitest";
import {
  buildAuthorizedCommandItems,
  buildBusinessRecordCommandItems,
  classifyRecentRecordPath,
  clearRecentCommandRecords,
  filterBusinessRecordCommandItems,
  groupCommandPaletteItems,
  isCommandPaletteShortcut,
  isRichTextEditableTarget,
  readRecentCommandRecords,
  recordRecentCommandRecord,
  scoreCommandMatch
} from "../lib/command-palette";
import JgCommandPalette from "./JgCommandPalette.vue";

vi.mock("../api/core-flow-read.api", () => ({
  fetchContractLedger: vi.fn().mockResolvedValue({ rows: [] }),
  fetchSettlementLedger: vi.fn().mockResolvedValue({ rows: [] }),
  fetchPaymentLedger: vi.fn().mockResolvedValue({ rows: [] })
}));

vi.mock("vue-router", () => ({
  useRouter: () => ({
    push: vi.fn(),
    resolve: (to: unknown) => ({ href: typeof to === "string" ? to : "/全局搜索" })
  })
}));

function createMemoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key: string) => data.get(key) ?? null,
    key: (index: number) => [...data.keys()][index] ?? null,
    removeItem: (key: string) => {
      data.delete(key);
    },
    setItem: (key: string, value: string) => {
      data.set(key, value);
    }
  };
}

const srcRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

describe("command palette logic and component (#675 M3)", () => {
  it("strictly enforces role authorization for navigation and quick-create actions", () => {
    const employeeItems = buildAuthorizedCommandItems({
      roleKeys: ["employee"],
      globalRoleKeys: ["employee"]
    });
    expect(employeeItems.some((item) => item.path === "/合同工作台/新建")).toBe(false);
    expect(employeeItems.some((item) => item.path === "/资金账户")).toBe(false);
    expect(employeeItems.some((item) => item.path === "/审计日志")).toBe(false);
    expect(employeeItems.some((item) => item.path === "/首页")).toBe(true);
    expect(employeeItems.some((item) => item.path === "/全局搜索")).toBe(true);
    expect(employeeItems.filter((item) => item.path === "/系统配置")).toHaveLength(1);

    const chairmanItems = buildAuthorizedCommandItems({
      roleKeys: ["chairman"],
      globalRoleKeys: ["chairman"]
    });
    expect(chairmanItems.filter((item) => item.path === "/系统配置")).toHaveLength(1);

    const contractDirectorItems = buildAuthorizedCommandItems({
      roleKeys: ["contract_director"],
      globalRoleKeys: ["contract_director"]
    });
    const newContract = contractDirectorItems.find((item) => item.path === "/合同工作台/新建");
    expect(newContract).toBeDefined();
    expect(newContract?.openInNewTab).toBe(true);
    expect(contractDirectorItems.some((item) => item.path === "/结算工作台/已签登记")).toBe(true);
  });

  it("supports fuzzy search and provides 1-Enter global search jump opening in a new tab", () => {
    const items = buildAuthorizedCommandItems({
      roleKeys: ["chairman"],
      globalRoleKeys: ["chairman"],
      query: "HT-2026-018"
    });
    const searchJump = items.find((item) => item.kind === "global_search");
    expect(searchJump).toBeDefined();
    expect(searchJump?.path).toBe("/全局搜索");
    expect(searchJump?.query).toEqual({ q: "HT-2026-018" });
    expect(searchJump?.openInNewTab).toBe(true);

    const fuzzyItems = buildAuthorizedCommandItems({
      roleKeys: ["chairman"],
      globalRoleKeys: ["chairman"],
      query: "spzx"
    });
    expect(fuzzyItems[0]?.path).toBe("/审批中心");
    expect(scoreCommandMatch(fuzzyItems[0], "审批")).toBeGreaterThan(0);
  });

  it("stores up to 8 recent session records per user and clears cleanly on logout", () => {
    const storage = createMemoryStorage();
    expect(classifyRecentRecordPath("/合同管理/c-1")).toBe("合同详情");
    expect(classifyRecentRecordPath("/首页")).toBeNull();

    for (let i = 1; i <= 10; i += 1) {
      recordRecentCommandRecord(
        "user-1",
        { path: `/合同管理/c-${i}`, title: `HT-2026-00${i} 钢筋合同 - 建工智管` },
        storage
      );
    }
    const stored = readRecentCommandRecords("user-1", storage);
    expect(stored).toHaveLength(8);
    expect(stored[0]?.path).toBe("/合同管理/c-10");
    expect(stored[0]?.title).toBe("HT-2026-0010 钢筋合同");

    // Dedupes re-visited records and moves them to top
    recordRecentCommandRecord(
      "user-1",
      { path: "/合同管理/c-5", title: "HT-2026-005 钢筋合同" },
      storage
    );
    const deduped = readRecentCommandRecords("user-1", storage);
    expect(deduped).toHaveLength(8);
    expect(deduped[0]?.path).toBe("/合同管理/c-5");

    clearRecentCommandRecords(undefined, storage);
    expect(readRecentCommandRecords("user-1", storage)).toEqual([]);
  });

  it("detects Cmd+K / Ctrl+K while ignoring IME composing events and rich-text/contenteditable targets", () => {
    expect(
      isCommandPaletteShortcut({ key: "k", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false })
    ).toBe(true);
    expect(
      isCommandPaletteShortcut({ key: "K", metaKey: false, ctrlKey: true, altKey: false, shiftKey: false, isComposing: false })
    ).toBe(true);
    expect(
      isCommandPaletteShortcut({ key: "k", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, isComposing: true })
    ).toBe(false);
    expect(
      isCommandPaletteShortcut({ key: "k", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false })
    ).toBe(false);

    const proseMirrorTarget = {
      closest: (selector: string) => (selector.includes(".ProseMirror") ? {} : null)
    } as unknown as EventTarget;
    const tiptapTarget = {
      closest: (selector: string) => (selector.includes(".tiptap") ? {} : null)
    } as unknown as EventTarget;
    const contentEditableTarget = {
      isContentEditable: true,
      closest: () => null
    } as unknown as EventTarget;
    const textNodeInsideEditor = {
      parentElement: {
        closest: (selector: string) => (selector.includes('[contenteditable="true"]') ? {} : null)
      }
    } as unknown as EventTarget;
    const regularInputTarget = {
      isContentEditable: false,
      closest: () => null
    } as unknown as EventTarget;

    expect(isRichTextEditableTarget(proseMirrorTarget)).toBe(true);
    expect(isRichTextEditableTarget(tiptapTarget)).toBe(true);
    expect(isRichTextEditableTarget(contentEditableTarget)).toBe(true);
    expect(isRichTextEditableTarget(textNodeInsideEditor)).toBe(true);
    expect(isRichTextEditableTarget(regularInputTarget)).toBe(false);

    for (const editorTarget of [proseMirrorTarget, tiptapTarget, contentEditableTarget, textNodeInsideEditor]) {
      expect(
        isCommandPaletteShortcut({
          key: "k",
          metaKey: true,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
          isComposing: false,
          target: editorTarget
        })
      ).toBe(false);
    }

    expect(
      isCommandPaletteShortcut({
        key: "k",
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: false,
        target: regularInputTarget
      })
    ).toBe(true);
  });

  it("renders TDesign dialog palette cleanly and integrates with AdminLayout logout cleanup", async () => {
    const app = createSSRApp(JgCommandPalette, {
      visible: true,
      userId: "user-1",
      roleKeys: ["chairman"],
      globalRoleKeys: ["chairman"]
    });
    const PassThrough = defineComponent({
      setup(_, { slots }) {
        return () => h("div", slots.default?.());
      }
    });
    app.component("t-dialog", PassThrough);
    app.component("t-input", PassThrough);
    app.component("t-button", PassThrough);
    app.component("t-tag", PassThrough);

    const html = await renderToString(app);
    expect(html).toContain('role="listbox"');
    expect(html).toContain("业务导航");
    expect(html).toContain("快捷新建单据");

    const layoutSource = fs.readFileSync(path.join(srcRoot, "app/AdminLayout.vue"), "utf8");
    expect(layoutSource).toContain("<JgCommandPalette");
    expect(layoutSource).toContain("clearRecentCommandRecords()");
    expect(layoutSource).toContain("recordRecentCommandRecord");
  });

  it("keeps ArrowDown/ArrowUp visual order strictly sequential across multi-section search queries and uses 100dvw dialog width", () => {
    const rawItems = buildAuthorizedCommandItems({
      roleKeys: ["contract_director"],
      globalRoleKeys: ["contract_director"],
      recentRecords: [
        {
          path: "/合同管理/c-101",
          title: "一期钢筋合同",
          subtitle: "合同详情",
          visitedAt: Date.now()
        }
      ],
      query: "合同"
    });
    const { sections, visualItems } = groupCommandPaletteItems(rawItems);
    expect(sections.map((section) => section.kind)).toEqual([
      "recent",
      "quick_create",
      "navigation",
      "global_search"
    ]);
    const flattened = sections.flatMap((section) => section.entries);
    expect(flattened.map((entry) => entry.flatIndex)).toEqual(
      Array.from({ length: visualItems.length }, (_, idx) => idx)
    );
    expect(flattened.map((entry) => entry.item.id)).toEqual(
      visualItems.map((item) => item.id)
    );

    const paletteSource = fs.readFileSync(path.join(srcRoot, "components/JgCommandPalette.vue"), "utf8");
    expect(paletteSource).toContain("100dvw");
    expect(paletteSource).not.toContain("100vw");
    expect(paletteSource).toContain("visualItems.value[activeIndex.value]");
    expect(paletteSource).toContain("useFocusTrap");
    expect(paletteSource).toContain('role="dialog"');
    expect(paletteSource).toContain('aria-modal="true"');
    expect(paletteSource).toContain(':close-on-esc-keydown="false"');
    expect(paletteSource).not.toContain("台账页 j/k 移动");
    expect(paletteSource).not.toContain("j/k");
    expect(paletteSource).toContain("syncSearchInputAria");
    expect(paletteSource).toContain('setAttribute("role", "combobox")');
    expect(paletteSource).toContain('setAttribute("aria-controls", "jg-cmd-listbox")');
    expect(paletteSource).not.toContain(":input-props");
    expect(paletteSource).not.toContain("/ 聚焦搜索");
    expect(paletteSource).not.toContain("? 快捷键提示");
    expect(paletteSource).toContain("⌘/Ctrl+K 唤起");
    expect(paletteSource).toContain('hasNavigationEntryAccess("ledger_contract"');
    expect(paletteSource).toContain('hasNavigationEntryAccess("ledger_settlement"');
    expect(paletteSource).toContain('hasNavigationEntryAccess("ledger_payment"');
    expect(paletteSource).toContain("if (allSucceeded) {\n      businessRecordsLoaded = true;\n    }");
  });

  it("matches routes by zero-dependency pinyin initials (ht / fk) and ranks live business records for direct detail jump", () => {
    const htItems = buildAuthorizedCommandItems({
      roleKeys: ["chairman"],
      globalRoleKeys: ["chairman"],
      query: "ht"
    });
    expect(htItems.some((item) => item.path === "/合同工作台")).toBe(true);

    const fkItems = buildAuthorizedCommandItems({
      roleKeys: ["chairman"],
      globalRoleKeys: ["chairman"],
      query: "fk"
    });
    expect(fkItems.some((item) => item.path === "/付款管理")).toBe(true);

    const businessRecords = buildBusinessRecordCommandItems({
      contracts: [
        {
          id: "c-88",
          contractNo: "HT-2026-088",
          name: "昆明市市政管网合同",
          project: "昆明市东区管网项目",
          counterparty: "云建供应商有限公司",
          amount: "¥120,000.00",
          currentNode: "已生效"
        }
      ],
      settlements: [
        {
          id: "s-12",
          settlementNo: "JS-2026-012",
          contractNo: "HT-2026-088",
          project: "昆明市东区管网项目",
          period: "一期进度结算",
          amount: "¥50,000.00",
          currentNode: "待归档确认"
        }
      ],
      payments: [
        {
          id: "p-09",
          paymentNo: "FK-2026-009",
          settlementNo: "JS-2026-012",
          contractNo: "HT-2026-088",
          project: "昆明市东区管网项目",
          requestedAmount: "¥20,000.00",
          approvalStatus: "已审批",
          paymentStatus: "待出纳付款"
        }
      ]
    });

    expect(filterBusinessRecordCommandItems(businessRecords, "kms")[0]?.path).toBe("/合同管理/c-88");
    expect(filterBusinessRecordCommandItems(businessRecords, "JS-2026-012")[0]?.path).toBe("/结算管理/s-12");
    expect(filterBusinessRecordCommandItems(businessRecords, "FK-2026-009")[0]?.path).toBe("/付款管理/p-09");
    expect(filterBusinessRecordCommandItems(businessRecords, "云建供应商")[0]?.path).toBe("/合同管理/c-88");

    const combined = buildAuthorizedCommandItems({
      roleKeys: ["chairman"],
      globalRoleKeys: ["chairman"],
      businessRecords,
      query: "HT-2026-088"
    });
    const { sections } = groupCommandPaletteItems(combined);
    expect(sections.map((section) => section.kind)).toEqual(["business_record", "global_search"]);
  });

  it("excludes static ledger sub-routes from recent records, dedupes by business key, removes redundant subtitles, and supports full pinyin + ARIA inputProps", async () => {
    const storage = createMemoryStorage();
    expect(classifyRecentRecordPath("/合同管理/老项目旧欠抵扣")).toBeNull();
    expect(classifyRecentRecordPath("/结算管理/新建")).toBeNull();
    expect(classifyRecentRecordPath("/付款管理/新建")).toBeNull();
    expect(classifyRecentRecordPath("/费用与报销/合并登记实付")).toBeNull();
    expect(classifyRecentRecordPath("/合同管理/HT-2026-001")).toBe("合同详情");

    // Static ledger path is never persisted
    recordRecentCommandRecord("u-dedupe", { path: "/合同管理/老项目旧欠抵扣", title: "老项目旧欠抵扣台账" }, storage);
    expect(readRecentCommandRecords("u-dedupe", storage)).toEqual([]);

    // Same contract visited via business code and seed id collapses into a single recent record
    recordRecentCommandRecord("u-dedupe", { path: "/合同管理/HT-2026-001", title: "HT-2026-001 · 一期钢筋合同" }, storage);
    recordRecentCommandRecord(
      "u-dedupe",
      { path: "/合同管理/seed-contract-ht-2026-001", title: "seed-contract-ht-2026-001" },
      storage
    );
    const deduped = readRecentCommandRecords("u-dedupe", storage);
    expect(deduped).toHaveLength(1);
    expect(deduped[0]?.path).toBe("/合同管理/seed-contract-ht-2026-001");

    // Subtitles omit redundant （新标签页） and use 合作单位档案
    const allDirectorItems = buildAuthorizedCommandItems({
      roleKeys: ["contract_director", "finance_director", "comprehensive_director"],
      globalRoleKeys: ["contract_director", "finance_director", "comprehensive_director"],
      recentRecords: deduped
    });
    for (const item of allDirectorItems) {
      expect(item.subtitle).not.toContain("（新标签页）");
      expect(item.subtitle).not.toContain("往来单位档案");
    }
    const newParty = allDirectorItems.find((item) => item.id === "quick:new-business-party");
    expect(newParty?.subtitle).toBe("新建单据 · 合作单位档案");

    // Full pinyin queries match core high-frequency routes
    const fullPinyinCases: Array<[string, string]> = [
      ["baobiao", "/财务报表中心"],
      ["hetong", "/合同工作台"],
      ["jiesuan", "/结算工作台"],
      ["fukuan", "/付款管理"],
      ["baoxiao", "/费用与报销工作台"],
      ["shenpi", "/审批中心"],
      ["xiangmu", "/项目经营"],
      ["zijin", "/资金账户"],
      ["caigou", "/零星采购工作台"]
    ];
    for (const [query, expectedPath] of fullPinyinCases) {
      const hits = buildAuthorizedCommandItems({
        roleKeys: ["chairman"],
        globalRoleKeys: ["chairman"],
        query
      });
      expect(hits.some((item) => item.path === expectedPath), `Query ${query} should match ${expectedPath}`).toBe(true);
    }

    // ARIA combobox attributes are synced directly onto the inner <input> element
    const paletteSource = fs.readFileSync(path.join(srcRoot, "components/JgCommandPalette.vue"), "utf8");
    expect(paletteSource).toContain('inputEl.setAttribute("role", "combobox")');
    expect(paletteSource).toContain('inputEl.setAttribute("aria-controls", "jg-cmd-listbox")');
    expect(paletteSource).toContain('inputEl.setAttribute("aria-autocomplete", "list")');
    expect(paletteSource).toContain('inputEl.setAttribute("aria-label", "搜索功能、新建单据或跳转全局搜索")');
    expect(paletteSource).toContain('inputEl.setAttribute("aria-activedescendant", activeOptionId.value)');
  });
});
