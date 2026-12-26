/* eslint-disable vue/one-component-per-file */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as Vue from "vue";
import {
  computed,
  createRenderer,
  defineComponent,
  h,
  nextTick,
  ref,
  ssrContextKey,
  type Ref
} from "vue";
import { compileScript, compileTemplate, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import type { PersonalTableDensity } from "../app/personal-table-preferences";
import { JG_LEDGER_TABLE_DENSITY_KEY } from "./jg-ledger-table.config";
import JgPendingHandlerCell from "./JgPendingHandlerCell.vue";

function attachClientRender(component: Record<string, unknown>, sfcUrl: URL) {
  if (typeof component.render === "function") return;
  const filename = fileURLToPath(sfcUrl);
  const { descriptor } = parse(readFileSync(filename, "utf8"), { filename });
  const script = compileScript(descriptor, { id: filename });
  const template = compileTemplate({
    source: descriptor.template?.content ?? "",
    filename,
    id: filename,
    compilerOptions: { bindingMetadata: script.bindings }
  });
  const js = ts.transpileModule(template.code, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports: { render?: unknown } = {};
  new Function("require", "exports", js)((name: string) => {
    if (name === "vue") return Vue;
    throw new Error(`Unexpected template import: ${name}`);
  }, exports);
  component.render = exports.render;
  delete component.ssrRender;
}

attachClientRender(
  JgPendingHandlerCell as unknown as Record<string, unknown>,
  new URL("./JgPendingHandlerCell.vue", import.meta.url)
);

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
  if (node.tag === "comment") return "";
  if (node.tag === "text") return node.text;
  const joiner = node.tag === "div" || node.tag === "root" ? " " : "";
  return [node.text, ...node.children.map(collectText)].filter(Boolean).join(joiner);
}

function findNodes(node: TestNode, predicate: (item: TestNode) => boolean): TestNode[] {
  const hits = predicate(node) ? [node] : [];
  for (const child of node.children) {
    hits.push(...findNodes(child, predicate));
  }
  return hits;
}

function mountCell(
  props: Record<string, unknown>,
  densityRef?: Ref<PersonalTableDensity>
) {
  const container = makeNode("root");
  const app = testRenderer.createApp({
    render: () => h(JgPendingHandlerCell, props)
  });
  app.provide(ssrContextKey, { modules: new Set() });
  if (densityRef) {
    app.provide(
      JG_LEDGER_TABLE_DENSITY_KEY,
      computed(() => densityRef.value)
    );
  }
  app.component(
    "TTooltip",
    defineComponent({
      name: "TTooltip",
      inheritAttrs: false,
      setup(_p, { attrs, slots }) {
        return () => h("TTooltip", attrs, slots.default?.());
      }
    })
  );
  app.mount(container);
  return container;
}

describe("JgPendingHandlerCell", () => {
  it("joins OR-sign names with slash and parallel names with Chinese enumeration comma, sanitizing jargon", async () => {
    const orContainer = mountCell({
      names: ["王总", "陈总"],
      mode: "any",
      subtitle: "董事长/总经理或签"
    });
    await nextTick();

    const orPrimary = findNodes(orContainer, (node) =>
      String(node.props.class ?? "").includes("jg-pending-handler-cell__primary")
    )[0];
    const orSubtitle = findNodes(orContainer, (node) =>
      String(node.props.class ?? "").includes("jg-pending-handler-cell__subtitle")
    )[0];
    expect(collectText(orPrimary).trim()).toBe("王总 / 陈总");
    expect(collectText(orSubtitle).trim()).toBe("董事长/总经理任一人审批");

    const allContainer = mountCell({
      names: ["张伟", "李娜", "王强"],
      mode: "all",
      subtitle: "并联审批（并联完成 1/4）"
    });
    await nextTick();
    expect(collectText(allContainer)).toContain("张伟、李娜、王强");
    expect(collectText(allContainer)).toContain("多人审批（已批 1/4）");
  });

  it("truncates long handler lists in standard density with t-tooltip and expands all names in expanded density", async () => {
    const density = ref<PersonalTableDensity>("standard");
    const container = mountCell(
      {
        names: ["张伟", "李娜", "王强", "赵敏"],
        mode: "all",
        subtitle: "多人审批（已批 1/5）"
      },
      density
    );
    await nextTick();

    const tooltip = findNodes(container, (node) => node.tag === "TTooltip")[0];
    expect(tooltip).toBeTruthy();
    expect(tooltip.props.content).toBe("张伟、李娜、王强、赵敏");
    expect(collectText(tooltip).trim()).toBe("张伟、李娜 等 4 人");

    density.value = "expanded";
    await nextTick();

    const tooltipsAfterExpand = findNodes(container, (node) => node.tag === "TTooltip");
    expect(tooltipsAfterExpand).toHaveLength(0);
    expect(collectText(container)).toContain("张伟、李娜、王强、赵敏");
  });

  it("sanitizes raw English role keys in fallback and suppresses duplicate subtitle", async () => {
    const container = mountCell({
      names: [],
      fallback: "general_manager / chairman",
      subtitle: "general_manager / chairman"
    });
    await nextTick();

    const primary = findNodes(container, (node) =>
      String(node.props.class ?? "").includes("jg-pending-handler-cell__primary")
    )[0];
    const subtitles = findNodes(container, (node) =>
      String(node.props.class ?? "").includes("jg-pending-handler-cell__subtitle")
    );
    expect(collectText(primary).trim()).toBe("总经理 / 董事长");
    expect(subtitles).toHaveLength(0);

    const emptyContainer = mountCell({ names: [], fallback: "", subtitle: "pending_review" });
    await nextTick();
    expect(collectText(emptyContainer)).toContain("—");
    expect(collectText(emptyContainer)).toContain("待审核");
  });

  it("renders each name in an unbreakable nowrap span and highlights currentUserName as 你 with full names preserved in title/tooltip", async () => {
    const sfcSource = readFileSync(
      fileURLToPath(new URL("./JgPendingHandlerCell.vue", import.meta.url)),
      "utf8"
    );
    expect(sfcSource).toMatch(/\.jg-pending-handler-cell__name\s*\{[^}]*white-space:\s*nowrap/s);
    expect(sfcSource).toMatch(/\.jg-pending-handler-cell__name\s*\{[^}]*word-break:\s*keep-all/s);

    const container = mountCell({
      names: ["杨济旭", "杨颖", "马利江"],
      mode: "all",
      currentUserName: "杨济旭"
    });
    await nextTick();

    const primary = findNodes(container, (node) =>
      String(node.props.class ?? "").includes("jg-pending-handler-cell__primary")
    )[0];
    const nameNodes = findNodes(container, (node) =>
      String(node.props.class ?? "").includes("jg-pending-handler-cell__name")
    );
    expect(nameNodes).toHaveLength(3);
    expect(collectText(primary).trim()).toBe("你、杨颖、马利江");
    expect(primary.props.title).toBe("杨济旭、杨颖、马利江");
    expect(nameNodes[0]?.props["data-is-self"]).toBe("true");
    expect(String(nameNodes[0]?.props.class ?? "")).toContain("jg-pending-handler-cell__name--self");
    expect(nameNodes[1]?.props["data-is-self"]).toBeUndefined();
    expect(nameNodes[2]?.props["data-is-self"]).toBeUndefined();

    // Truncated list highlights self in preview while keeping full original name list in tooltip
    const truncated = mountCell({
      names: ["杨济旭", "杨颖", "马利江", "赵敏"],
      mode: "all",
      currentUserName: "杨济旭"
    });
    await nextTick();
    const tooltip = findNodes(truncated, (node) => node.tag === "TTooltip")[0];
    expect(tooltip.props.content).toBe("杨济旭、杨颖、马利江、赵敏");
    expect(collectText(tooltip).trim()).toBe("你、杨颖 等 4 人");

    // Truncated list promotes self when self is at index >= previewCount, keeping original tooltip order
    const truncatedLateSelf = mountCell({
      names: ["杨颖", "马利江", "赵敏", "杨济旭"],
      mode: "all",
      currentUserName: "杨济旭"
    });
    await nextTick();
    const lateTooltip = findNodes(truncatedLateSelf, (node) => node.tag === "TTooltip")[0];
    expect(lateTooltip.props.content).toBe("杨颖、马利江、赵敏、杨济旭");
    expect(collectText(lateTooltip).trim()).toBe("你、杨颖 等 4 人");

    // Backward-compatible when currentUserName is omitted or unmatched
    const withoutSelf = mountCell({
      names: ["杨济旭", "杨颖", "马利江"],
      mode: "all"
    });
    await nextTick();
    const withoutSelfPrimary = findNodes(withoutSelf, (node) =>
      String(node.props.class ?? "").includes("jg-pending-handler-cell__primary")
    )[0];
    expect(collectText(withoutSelfPrimary).trim()).toBe("杨济旭、杨颖、马利江");
    expect(withoutSelfPrimary.props.title).toBeUndefined();
    expect(
      findNodes(withoutSelf, (node) => node.props["data-is-self"] === "true")
    ).toHaveLength(0);
  });
});
