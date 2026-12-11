/* eslint-disable vue/one-component-per-file */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick, ref, ssrContextKey } from "vue";
import { compileScript, compileTemplate, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import JgFormDraftBar, { type JgFormDraftBarBinding } from "./JgFormDraftBar.vue";
import type { UserFormDraftDetail } from "../api/user-form-draft.api";
import type { ServerFormDraftStatus } from "../composables/useServerFormDraft";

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
  JgFormDraftBar as unknown as Record<string, unknown>,
  new URL("./JgFormDraftBar.vue", import.meta.url)
);

type TestNode = {
  tag: string;
  text: string;
  props: Record<string, unknown>;
  children: TestNode[];
  parent: TestNode | null;
};

const createNode = (tag: string, text = ""): TestNode => ({
  tag,
  text,
  props: {},
  children: [],
  parent: null
});

const renderer = createRenderer<TestNode, TestNode>({
  createElement: createNode,
  createText: (text) => createNode("text", text),
  createComment: (text) => createNode("comment", text),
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

function allNodes(root: TestNode): TestNode[] {
  return [root, ...root.children.flatMap(allNodes)];
}

function nodeText(root: TestNode): string {
  return allNodes(root)
    .filter((item) => item.tag !== "comment")
    .map((item) =>
      [item.text, item.props.message, item.props.title, item.props.header].filter(Boolean).join(" ")
    )
    .join(" ");
}

function findButton(root: TestNode, label: string): TestNode {
  const match = allNodes(root).find(
    (node) => node.tag === "t-button" && nodeText(node).includes(label)
  );
  if (!match) {
    throw new Error(`Button "${label}" not found in tree: ${nodeText(root)}`);
  }
  return match;
}

function makeBinding(overrides: Partial<{
  enabled: boolean;
  draftId: string | null;
  status: ServerFormDraftStatus;
  lastSavedAt: string | null;
  errorMessage: string;
  schemaVersionWarning: string;
  conflictLatestDraft: UserFormDraftDetail | null;
  restoring: boolean;
  hasUnsavedChanges: boolean;
  leaveDialogVisible: boolean;
  leaveActionPending: boolean;
}> = {}) {
  const savedSample: UserFormDraftDetail = {
    id: "draft-1",
    formKey: "fund_cash_return",
    schemaVersion: 1,
    revision: 2,
    title: "示例草稿",
    amountText: "¥1,000.00",
    projectId: "proj-1",
    scopeKey: null,
    attachmentCount: 0,
    createdAt: "2026-12-11T08:00:00.000Z",
    updatedAt: "2026-12-11T09:30:00.000Z",
    payload: {},
    attachments: []
  };

  const state = {
    enabled: ref(overrides.enabled ?? true),
    draftId: ref<string | null>(overrides.draftId ?? null),
    status: ref<ServerFormDraftStatus>(overrides.status ?? "idle"),
    lastSavedAt: ref<string | null>(overrides.lastSavedAt ?? null),
    errorMessage: ref(overrides.errorMessage ?? ""),
    schemaVersionWarning: ref(overrides.schemaVersionWarning ?? ""),
    conflictLatestDraft: ref<UserFormDraftDetail | null>(overrides.conflictLatestDraft ?? null),
    restoring: ref(overrides.restoring ?? false),
    hasUnsavedChanges: ref(overrides.hasUnsavedChanges ?? false),
    leaveDialogVisible: ref(overrides.leaveDialogVisible ?? false),
    leaveActionPending: ref(overrides.leaveActionPending ?? false),
    saveDraft: vi.fn(async () => savedSample),
    reloadLatestDraft: vi.fn(async () => savedSample),
    overwriteWithCurrent: vi.fn(async () => savedSample),
    confirmSaveAndLeave: vi.fn(async () => {}),
    confirmDiscardAndLeave: vi.fn(),
    cancelLeave: vi.fn()
  };

  return { state, savedSample };
}

async function flush() {
  for (let i = 0; i < 4; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("JgFormDraftBar", () => {
  const cleanup: Array<() => void> = [];

  afterEach(() => {
    while (cleanup.length) {
      cleanup.pop()?.();
    }
  });

  function mountBar(binding: JgFormDraftBarBinding) {
    const onSaved = vi.fn();
    const onReloaded = vi.fn();
    const onOverwritten = vi.fn();

    const Host = defineComponent({
      setup() {
        return () =>
          h(JgFormDraftBar, {
            draft: binding,
            onSaved,
            onReloaded,
            onOverwritten
          });
      }
    });

    const app = renderer.createApp(Host);
    app.provide(ssrContextKey, {});
    app.component("t-dialog", defineComponent({
      props: ["visible", "header"],
      emits: ["close"],
      setup(props, { slots }) {
        return () =>
          props.visible
            ? h("t-dialog-stub", { header: props.header }, [
                slots.default?.(),
                slots.footer?.()
              ])
            : null;
      }
    }));
    app.component("t-button", defineComponent({
      props: ["disabled", "loading", "theme", "variant", "size"],
      emits: ["click"],
      setup(props, { emit, slots }) {
        return () =>
          h(
            "t-button",
            {
              ...props,
              onClick: () => {
                if (!props.disabled && !props.loading) emit("click");
              }
            },
            slots.default?.()
          );
      }
    }));
    app.component("t-tag", defineComponent({
      props: ["theme", "variant", "size"],
      setup(props, { slots }) {
        return () => h("t-tag", props, slots.default?.());
      }
    }));
    app.component("t-alert", defineComponent({
      props: ["theme", "title", "message"],
      setup(props) {
        return () => h("t-alert", props);
      }
    }));

    const root = createNode("root");
    app.mount(root);
    cleanup.push(() => app.unmount());
    return { root, onSaved, onReloaded, onOverwritten };
  }

  it("hides completely when enabled is false", () => {
    const { state } = makeBinding({ enabled: false });
    const { root } = mountBar(state);
    expect(nodeText(root).trim()).toBe("");
  });

  it("renders saved status, triggers manual save and emits saved event", async () => {
    const { state, savedSample } = makeBinding({
      draftId: "draft-1",
      status: "saved",
      lastSavedAt: "2026-12-11T09:30:00.000Z"
    });
    const { root, onSaved } = mountBar(state);

    expect(nodeText(root)).toContain("草稿已保存");
    const saveButton = findButton(root, "保存草稿");
    (saveButton.props.onClick as () => void)();
    await flush();

    expect(state.saveDraft).toHaveBeenCalledTimes(1);
    expect(onSaved).toHaveBeenCalledWith(savedSample);
  });

  it("shows 409 conflict banner with reload and overwrite buttons and schema version warning", async () => {
    const { state, savedSample } = makeBinding({
      draftId: "draft-1",
      status: "conflict",
      errorMessage: "该草稿已在其他页面更新",
      schemaVersionWarning: "该草稿由早期表单版本保存"
    });
    const { root, onReloaded, onOverwritten } = mountBar(state);

    const text = nodeText(root);
    expect(text).toContain("草稿版本冲突");
    expect(text).toContain("该草稿已在其他页面更新");
    expect(text).toContain("该草稿由早期表单版本保存");

    const reloadBtn = findButton(root, "加载最新草稿");
    (reloadBtn.props.onClick as () => void)();
    await flush();
    expect(state.reloadLatestDraft).toHaveBeenCalledTimes(1);
    expect(onReloaded).toHaveBeenCalledWith(savedSample);

    const overwriteBtn = findButton(root, "用当前内容覆盖");
    (overwriteBtn.props.onClick as () => void)();
    await flush();
    expect(state.overwriteWithCurrent).toHaveBeenCalledTimes(1);
    expect(onOverwritten).toHaveBeenCalledWith(savedSample);
  });

  it("renders 3-choice leave confirmation dialog and invokes matching handlers", async () => {
    const { state } = makeBinding({ leaveDialogVisible: true });
    const { root } = mountBar(state);

    expect(nodeText(root)).toContain("离开前是否保存草稿？");

    (findButton(root, "继续编辑").props.onClick as () => void)();
    expect(state.cancelLeave).toHaveBeenCalledTimes(1);

    (findButton(root, "直接放弃离开").props.onClick as () => void)();
    expect(state.confirmDiscardAndLeave).toHaveBeenCalledTimes(1);

    await (findButton(root, "保存为草稿并离开").props.onClick as () => Promise<void>)();
    expect(state.confirmSaveAndLeave).toHaveBeenCalledTimes(1);
  });

  it("forbids t-drawer usage in JgFormDraftBar.vue", () => {
    const source = readFileSync(
      fileURLToPath(new URL("./JgFormDraftBar.vue", import.meta.url)),
      "utf8"
    );
    expect(source).not.toMatch(/<t-drawer\b/i);
    expect(source).not.toMatch(/\bDrawer\b/);
  });
});
