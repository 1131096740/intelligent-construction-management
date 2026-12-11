import { readFileSync } from "node:fs";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as errorMessage from "../../api/error-message";

const mappingApi = {
  getLayoutSourcePositions: vi.fn(),
  saveLayoutSourceMapping: vi.fn(),
  confirmLayoutSourceMapping: vi.fn()
};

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

const renderer = createRenderer<TestNode, TestNode>({
  createElement: makeNode,
  createText: (text) => makeNode("text", text),
  createComment: (text) => makeNode("comment", text),
  insert: (child, parent) => {
    child.parent = parent;
    parent.children.push(child);
  },
  remove: (child) => {
    if (child.parent) {
      child.parent.children = child.parent.children.filter((item) => item !== child);
    }
  },
  setText: (target, text) => {
    target.text = text;
  },
  setElementText: (target, text) => {
    target.text = text;
  },
  parentNode: (target) => target.parent,
  nextSibling: () => null,
  patchProp: (target, key, _old, value) => {
    target.props[key] = value;
  }
});

function compileClientSfc(
  relativeFile: string,
  deps: Record<string, unknown> = {}
): Vue.Component {
  const { descriptor } = parse(readFileSync(new URL(relativeFile, import.meta.url), "utf8"));
  const compiledScript = compileScript(descriptor, { id: relativeFile, inlineTemplate: true });
  const js = ts.transpileModule(compiledScript.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {} as { default: Vue.Component };
  new Function("require", "exports", js)((name: string) => {
    if (name === "vue") return Vue;
    if (Object.hasOwn(deps, name)) return deps[name];
    throw new Error(`Unexpected dependency: ${name}`);
  }, exports);
  return exports.default;
}

const JgActionButtonClient = compileClientSfc("../../components/JgActionButton.vue");
const LayoutSourceMappingPanelClient = compileClientSfc("./LayoutSourceMappingPanel.vue", {
  "../../api/contract-template-mapping.api": mappingApi,
  "../../api/error-message": errorMessage,
  "../../components/JgActionButton.vue": { default: JgActionButtonClient }
});

function findNodes(root: TestNode, predicate: (node: TestNode) => boolean): TestNode[] {
  const result = predicate(root) ? [root] : [];
  for (const child of root.children) {
    result.push(...findNodes(child, predicate));
  }
  return result;
}

function collectText(node: TestNode): string {
  return [node.text, ...node.children.map(collectText)].filter(Boolean).join("");
}

function makeStub(tag: string) {
  return defineComponent({
    name: tag,
    inheritAttrs: false,
    setup(_props, { attrs, slots }) {
      return () => h(tag, attrs, slots.default?.());
    }
  });
}

async function flush() {
  for (let i = 0; i < 4; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("LayoutSourceMappingPanel disabledReason transparency", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("lists all missing prerequisites clearly when confirm action is disabled", async () => {
    mappingApi.getLayoutSourcePositions.mockResolvedValueOnce({
      versionId: "ver-1",
      draftRevision: 2,
      sourceFileId: "file-1",
      sourceSha256: "sha-1",
      mappingFingerprint: null,
      confirmed: false,
      fields: [{ key: "contract.code", label: "合同编号", required: true }],
      positions: [{ positionId: "p-1", part: "body", paragraphIndex: 0, text: "合同编号：____" }],
      bindings: [],
      availableActions: [
        { key: "map_source", enabled: false, disabledReason: "当前角色无映射权限" },
        { key: "confirm_source", enabled: false, disabledReason: "仅合同部主管可确认" }
      ]
    });

    const root = makeNode("root");
    const app = renderer.createApp({
      render: () =>
        h(LayoutSourceMappingPanelClient, {
          versionId: "ver-1",
          revision: 2,
          editable: true,
          inspectionCurrent: false,
          previewSucceeded: false
        })
    });
    for (const [name, tag] of [
      ["TCard", "t-card"],
      ["TAlert", "t-alert"],
      ["TLoading", "t-loading"],
      ["TSelect", "t-select"],
      ["TInput", "t-input"],
      ["TSpace", "t-space"],
      ["TButton", "t-button"],
      ["TTooltip", "t-tooltip"]
    ]) {
      app.component(name, makeStub(tag));
    }
    app.mount(root);
    await flush();

    const tooltips = findNodes(root, (n) => n.tag === "t-tooltip");
    const addTooltip = tooltips.find((t) => collectText(t).includes("增加填写位置"));
    expect(addTooltip?.props.content).toBe("请先在左侧下拉框选择要增加的字段");

    const saveTooltip = tooltips.find((t) => collectText(t).includes("保存填写位置"));
    expect(saveTooltip?.props.content).toBe("当前角色无映射权限");

    const confirmTooltip = tooltips.find((t) =>
      collectText(t).includes("确认当前原文、位置和真实预览")
    );
    const reason = String(confirmTooltip?.props.content ?? "");
    expect(reason).toContain("尚缺以下前置条件");
    expect(reason).toContain("仅合同部主管可确认");
    expect(reason).toContain("尚未保存有效的原文填写位置映射");
    expect(reason).toContain("尚未完成版式检查");
    expect(reason).toContain("尚未通过真实预览校验");

    app.unmount();
  });

  it("shows single concise prerequisite when only preview is missing", async () => {
    mappingApi.getLayoutSourcePositions.mockResolvedValueOnce({
      versionId: "ver-2",
      draftRevision: 3,
      sourceFileId: "file-2",
      sourceSha256: "sha-2",
      mappingFingerprint: "fp-123",
      confirmed: false,
      fields: [{ key: "contract.code", label: "合同编号", required: true }],
      positions: [{ positionId: "p-1", part: "body", paragraphIndex: 0, text: "合同编号：HT-1" }],
      bindings: [{ fieldKey: "contract.code", positionId: "p-1", start: 5, end: 9 }],
      availableActions: [
        { key: "map_source", enabled: true },
        { key: "confirm_source", enabled: true }
      ]
    });

    const root = makeNode("root");
    const app = renderer.createApp({
      render: () =>
        h(LayoutSourceMappingPanelClient, {
          versionId: "ver-2",
          revision: 3,
          editable: true,
          inspectionCurrent: true,
          previewSucceeded: false
        })
    });
    for (const [name, tag] of [
      ["TCard", "t-card"],
      ["TAlert", "t-alert"],
      ["TLoading", "t-loading"],
      ["TSelect", "t-select"],
      ["TInput", "t-input"],
      ["TSpace", "t-space"],
      ["TButton", "t-button"],
      ["TTooltip", "t-tooltip"]
    ]) {
      app.component(name, makeStub(tag));
    }
    app.mount(root);
    await flush();

    const confirmTooltip = findNodes(root, (n) => n.tag === "t-tooltip").find((t) =>
      collectText(t).includes("确认当前原文、位置和真实预览")
    );
    expect(confirmTooltip?.props.content).toBe("当前修订尚未通过真实预览校验，请先生成真实预览");
    app.unmount();
  });
});
