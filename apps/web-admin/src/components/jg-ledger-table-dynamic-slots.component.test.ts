import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick, ref } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import type { PrimaryTableCol } from "tdesign-vue-next";
import * as ledgerTotalsModule from "../lib/ledger-totals";
import * as listKeyboardNavModule from "../lib/use-list-keyboard-nav";
import * as ledgerTableConfigModule from "./jg-ledger-table.config";

function compileClientLedgerTable(): Vue.Component {
  const fileUrl = new URL("./JgLedgerTable.vue", import.meta.url);
  const filename = fileURLToPath(fileUrl);
  const { descriptor } = parse(readFileSync(filename, "utf8"), { filename });
  const client = compileScript(descriptor, {
    id: filename,
    inlineTemplate: true,
    fs: {
      fileExists: (p) => {
        try { readFileSync(p); return true; } catch { return false; }
      },
      readFile: (p) => readFileSync(p, "utf8")
    }
  });
  const compiled = ts.transpileModule(client.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {} as { default: Vue.Component };
  const deps: Record<string, unknown> = {
    vue: Vue,
    "../lib/ledger-totals": ledgerTotalsModule,
    "../lib/use-list-keyboard-nav": listKeyboardNavModule,
    "./JgCopyText.vue": { default: defineComponent({ setup: () => () => h("span") }) },
    "./LedgerColumnSettings.vue": { default: defineComponent({ setup: () => () => h("div") }) },
    "./jg-ledger-table.config": ledgerTableConfigModule
  };
  new Function("require", "exports", compiled)((name: string) => {
    if (Object.hasOwn(deps, name)) return deps[name];
    throw new Error(`Unexpected dependency: ${name}`);
  }, exports);
  return exports.default;
}

const JgLedgerTable = compileClientLedgerTable();

interface StubNode {
  tag: string;
  props: Record<string, unknown>;
  text: string;
  children: StubNode[];
  parent: StubNode | null;
}

function mk(tag: string, text = ""): StubNode {
  return { tag, props: {}, text, children: [], parent: null };
}

const renderer = createRenderer<StubNode, StubNode>({
  createElement: mk,
  createText: (t) => mk("text", t),
  createComment: (t) => mk("comment", t),
  insert(el, parent, anchor) {
    el.parent = parent;
    const idx = anchor ? parent.children.indexOf(anchor) : -1;
    if (idx >= 0) parent.children.splice(idx, 0, el);
    else parent.children.push(el);
  },
  remove(el) {
    if (el.parent) el.parent.children = el.parent.children.filter((c) => c !== el);
  },
  setText(n, t) { n.text = t; },
  setElementText(n, t) { n.text = t; },
  parentNode: (n) => n.parent,
  nextSibling: (n) => {
    if (!n.parent) return null;
    const idx = n.parent.children.indexOf(n);
    return idx >= 0 ? n.parent.children[idx + 1] ?? null : null;
  },
  patchProp(el, key, _prev, next) { el.props[key] = next; }
});

function collectText(node: StubNode): string {
  const self = node.tag === "comment" ? "" : node.text;
  return `${self}${node.children.map(collectText).join("")}`;
}

describe("JgLedgerTable dynamic slot forwarding (P0-16)", () => {
  it("forwards async dynamic column slots added after initial mount (CompaniesMatrixTab scenario)", async () => {
    const companies = ref<Array<{ companyId: string; name: string }>>([]);
    const rows = ref<Array<Record<string, unknown>>>([]);

    const TTableStub = defineComponent({
      name: "TTable",
      props: {
        data: { type: Array, default: () => [] },
        columns: { type: Array, default: () => [] }
      },
      setup(props, { slots }) {
        return () =>
          h(
            "div",
            { class: "t-table-stub" },
            (props.data as Array<Record<string, unknown>>).map((row) =>
              h(
                "div",
                { class: "row" },
                (props.columns as PrimaryTableCol[]).map((col) => {
                  const slotFn = slots[String(col.colKey)];
                  return h("span", { class: `cell-${col.colKey}` }, slotFn ? slotFn({ row, col }) : []);
                })
              )
            )
          );
      }
    });

    const Host = defineComponent({
      setup() {
        return () => {
          const cols: PrimaryTableCol[] = [
            { colKey: "debtorCompanyName", title: "欠款方" },
            ...companies.value.map((c) => ({
              colKey: `creditor_${c.companyId}`,
              title: c.name
            }))
          ];
          const dynamicSlots: Record<string, (props: { row: Record<string, unknown> }) => unknown> = {
            debtorCompanyName: ({ row }) => h("span", String(row.debtorCompanyName ?? ""))
          };
          for (const c of companies.value) {
            dynamicSlots[`creditor_${c.companyId}`] = ({ row }) =>
              h("span", `¥${String((row.cells as Record<string, string>)?.[c.companyId] ?? "—")}`);
          }
          return h(
            JgLedgerTable,
            {
              rowKey: "debtorCompanyId",
              data: rows.value,
              columns: cols,
              showToolbar: false
            },
            dynamicSlots
          );
        };
      }
    });

    const root = mk("root");
    const app = renderer.createApp(Host);
    app.component("t-table", TTableStub);
    app.component("t-radio-group", defineComponent({ setup: (_, { slots }) => () => h("div", slots.default?.()) }));
    app.component("t-radio-button", defineComponent({ setup: (_, { slots }) => () => h("span", slots.default?.()) }));
    app.mount(root);

    expect(collectText(root)).toBe("");

    companies.value = [
      { companyId: "co-a", name: "建工建设" },
      { companyId: "co-b", name: "华东贸易" }
    ];
    rows.value = [
      {
        debtorCompanyId: "co-a",
        debtorCompanyName: "建工建设",
        cells: { "co-b": "10,000.00" }
      }
    ];
    await nextTick();
    await nextTick();

    const text = collectText(root);
    expect(text).toContain("建工建设");
    expect(text).toContain("¥10,000.00");
    expect(text).toContain("¥—");
    app.unmount();
  });
});
