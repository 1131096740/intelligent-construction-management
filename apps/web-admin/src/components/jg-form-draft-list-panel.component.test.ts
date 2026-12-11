/* eslint-disable vue/one-component-per-file */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick, ssrContextKey } from "vue";
import { compileScript, compileTemplate, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import JgFormDraftListPanel from "./JgFormDraftListPanel.vue";
import type { UserFormDraftSummary } from "../api/user-form-draft.api";

vi.mock("../api/user-form-draft.api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/user-form-draft.api")>();
  return {
    ...actual,
    listUserFormDrafts: vi.fn(),
    deleteUserFormDraft: vi.fn(),
    broadcastUserFormDraftSync: vi.fn(() => true)
  };
});

import {
  broadcastUserFormDraftSync,
  deleteUserFormDraft,
  listUserFormDrafts
} from "../api/user-form-draft.api";

const mockList = vi.mocked(listUserFormDrafts);
const mockDelete = vi.mocked(deleteUserFormDraft);
const mockBroadcast = vi.mocked(broadcastUserFormDraftSync);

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
  JgFormDraftListPanel as unknown as Record<string, unknown>,
  new URL("./JgFormDraftListPanel.vue", import.meta.url)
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
    (node) => node.tag === "t-button" && nodeText(node).trim() === label
  );
  if (!match) {
    throw new Error(`Button "${label}" not found in tree: ${nodeText(root)}`);
  }
  return match;
}

const sampleDrafts: UserFormDraftSummary[] = [
  {
    id: "draft-a",
    formKey: "payment_request",
    schemaVersion: 1,
    revision: 2,
    title: "一号项目 · 混凝土进度款申请",
    amountText: "¥120,000.00",
    projectId: "proj-1",
    scopeKey: "scope-1",
    attachmentCount: 2,
    createdAt: "2026-12-11T08:00:00.000Z",
    updatedAt: "2026-12-11T10:15:00.000Z"
  }
];

async function flush() {
  for (let i = 0; i < 4; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("JgFormDraftListPanel", () => {
  const cleanup: Array<() => void> = [];

  beforeEach(() => {
    mockList.mockReset();
    mockDelete.mockReset();
    mockBroadcast.mockReset();
  });

  afterEach(() => {
    while (cleanup.length) {
      cleanup.pop()?.();
    }
  });

  function mountPanel(props: Record<string, unknown> = {}) {
    const onResume = vi.fn();
    const onDeleted = vi.fn();
    const onLoaded = vi.fn();

    const Host = defineComponent({
      setup() {
        return () =>
          h(JgFormDraftListPanel, {
            formKey: "payment_request",
            ...props,
            onResume,
            onDeleted,
            onLoaded
          });
      }
    });

    const app = renderer.createApp(Host);
    app.provide(ssrContextKey, {});
    app.component("t-dialog", defineComponent({
      props: ["visible", "header"],
      emits: ["update:visible", "close"],
      setup(dialogProps, { slots }) {
        return () =>
          dialogProps.visible
            ? h("t-dialog-stub", { header: dialogProps.header }, [
                slots.default?.(),
                slots.footer?.()
              ])
            : null;
      }
    }));
    app.component("t-button", defineComponent({
      props: ["disabled", "loading", "theme", "variant", "size"],
      emits: ["click"],
      setup(btnProps, { emit, slots }) {
        return () =>
          h(
            "t-button",
            {
              ...btnProps,
              onClick: () => {
                if (!btnProps.disabled && !btnProps.loading) emit("click");
              }
            },
            slots.default?.()
          );
      }
    }));
    app.component("t-tag", defineComponent({
      props: ["theme", "variant", "size"],
      setup(tagProps, { slots }) {
        return () => h("t-tag", tagProps, slots.default?.());
      }
    }));
    app.component("t-alert", defineComponent({
      props: ["theme", "title", "message"],
      setup(alertProps) {
        return () => h("t-alert", alertProps);
      }
    }));

    const root = createNode("root");
    app.mount(root);
    cleanup.push(() => app.unmount());
    return { root, onResume, onDeleted, onLoaded };
  }

  it("hides panel when emptyHidden is true and no drafts exist", async () => {
    mockList.mockResolvedValueOnce({
      items: [],
      availableActions: ["create_draft", "update_draft", "delete_draft"]
    });
    const { root, onLoaded } = mountPanel({ emptyHidden: true });
    await flush();

    expect(mockList).toHaveBeenCalledWith({ formKey: "payment_request" });
    expect(onLoaded).toHaveBeenCalledWith([]);
    expect(nodeText(root).trim()).toBe("");
  });

  it("renders draft summary, emits resume, and requires dialog confirmation before delete", async () => {
    mockList.mockResolvedValue({
      items: [...sampleDrafts],
      availableActions: ["create_draft", "update_draft", "delete_draft"]
    });
    mockDelete.mockResolvedValueOnce({ deleted: true, id: "draft-a" });

    const { root, onResume, onDeleted } = mountPanel({
      scopeKey: "scope-1",
      activeDraftId: "draft-a"
    });
    await flush();

    expect(mockList).toHaveBeenCalledWith({
      formKey: "payment_request",
      scopeKey: "scope-1"
    });

    const text = nodeText(root);
    expect(text).toContain("我的草稿");
    expect(text).toContain("1 条");
    expect(text).toContain("一号项目 · 混凝土进度款申请");
    expect(text).toContain("¥120,000.00");
    expect(text).toContain("附件 2 个");
    expect(text).toContain("当前编辑");

    (findButton(root, "继续编辑").props.onClick as () => void)();
    expect(onResume).toHaveBeenCalledWith(sampleDrafts[0]);

    // Click delete opens confirmation dialog, does NOT call delete API immediately
    (findButton(root, "删除").props.onClick as () => void)();
    await flush();
    expect(mockDelete).not.toHaveBeenCalled();
    expect(nodeText(root)).toContain("确认删除草稿？");

    // Confirm delete calls API, removes draft, broadcasts deleted, emits event
    await (findButton(root, "确认删除").props.onClick as () => Promise<void>)();
    await flush();
    expect(mockDelete).toHaveBeenCalledWith("draft-a");
    expect(mockBroadcast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "deleted",
        draftId: "draft-a",
        formKey: "payment_request"
      }),
      "jg-user-form-draft-sync"
    );
    expect(onDeleted).toHaveBeenCalledWith("draft-a");
  });

  it("forbids t-drawer usage in JgFormDraftListPanel.vue", () => {
    const source = readFileSync(
      fileURLToPath(new URL("./JgFormDraftListPanel.vue", import.meta.url)),
      "utf8"
    );
    expect(source).not.toMatch(/<t-drawer\b/i);
    expect(source).not.toMatch(/\bDrawer\b/);
  });
});
