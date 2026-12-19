import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as focusTrapModule from "../lib/use-focus-trap";

type StubNode = {
  tag: string;
  text: string;
  props: Record<string, unknown>;
  children: StubNode[];
  parent: StubNode | null;
};

const mk = (tag: string, text = ""): StubNode => ({
  tag,
  text,
  props: {},
  children: [],
  parent: null
});

const renderer = createRenderer<StubNode, StubNode>({
  createElement: mk,
  createText: (text) => mk("text", text),
  createComment: (text) => mk("comment", text),
  insert(el, parent, anchor) {
    if (!el || !parent) return;
    el.parent = parent;
    const idx = anchor ? parent.children.indexOf(anchor) : -1;
    if (idx >= 0) parent.children.splice(idx, 0, el);
    else parent.children.push(el);
  },
  remove(el) {
    if (el?.parent) el.parent.children = el.parent.children.filter((item) => item !== el);
  },
  setText(el, text) {
    el.text = text;
  },
  setElementText(el, text) {
    el.text = text;
  },
  parentNode: (el) => el?.parent ?? null,
  nextSibling: (el) => {
    if (!el?.parent) return null;
    const idx = el.parent.children.indexOf(el);
    return idx >= 0 ? el.parent.children[idx + 1] ?? null : null;
  },
  patchProp(el, key, _prev, next) {
    el.props[key] = next;
  }
});

function walk(node: StubNode): StubNode[] {
  return [node, ...node.children.flatMap(walk)];
}

function compileDrawer(focusTrapSpy?: ReturnType<typeof vi.fn>): Vue.Component {
  const source = readFileSync(new URL("./JgSlideDrawer.vue", import.meta.url), "utf8");
  const { descriptor } = parse(source, { filename: "JgSlideDrawer.vue" });
  const script = compileScript(descriptor, { id: "JgSlideDrawer.vue", inlineTemplate: true });
  const compiled = ts.transpileModule(script.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {} as { default: Vue.Component };
  const deps: Record<string, unknown> = {
    vue: Vue,
    "../lib/use-focus-trap": focusTrapSpy
      ? { ...focusTrapModule, useFocusTrap: focusTrapSpy }
      : focusTrapModule
  };
  new Function("require", "exports", compiled)((name: string) => {
    if (Object.hasOwn(deps, name)) return deps[name];
    throw new Error(`Unexpected dependency: ${name}`);
  }, exports);
  return exports.default;
}

function mountDrawer(props: Record<string, unknown>, options?: { slots?: Record<string, () => unknown>; focusTrapSpy?: ReturnType<typeof vi.fn> }) {
  const Component = compileDrawer(options?.focusTrapSpy);
  const root = mk("root");
  const emitted: Array<[string, ...unknown[]]> = [];
  const TDrawerStub = defineComponent({
    name: "TDrawer",
    props: ["visible", "placement", "size", "closeBtn", "closeOnOverlayClick", "closeOnEscKeydown", "footer", "destroyOnClose", "ariaLabel", "attach"],
    emits: ["closeBtnClick", "overlayClick", "escKeydown", "close"],
    setup(drawerProps, { slots, emit }) {
      return () =>
        h(
          "t-drawer",
          {
            ...drawerProps,
            onCloseBtnClick: () => emit("closeBtnClick"),
            onOverlayClick: () => emit("overlayClick"),
            onEscKeydown: () => emit("escKeydown"),
            onClose: (ctx?: { trigger?: string }) => emit("close", ctx)
          },
          [slots.header?.(), slots.default?.(), slots.footer?.()]
        );
    }
  });
  const TDialogStub = defineComponent({
    name: "TDialog",
    props: ["visible", "header", "body", "confirmBtn", "cancelBtn", "closeOnOverlayClick", "closeOnEscKeydown", "destroyOnClose"],
    emits: ["update:visible", "confirm", "cancel"],
    setup(dialogProps, { emit }) {
      return () =>
        h("t-dialog", {
          ...dialogProps,
          onConfirm: () => emit("confirm"),
          onCancel: () => emit("cancel")
        });
    }
  });

  const app = renderer.createApp(
    defineComponent({
      setup() {
        return () =>
          h(
            Component,
            {
              ...props,
              "onUpdate:visible": (val: boolean) => emitted.push(["update:visible", val]),
              onClose: () => emitted.push(["close"]),
              onOpen: () => emitted.push(["open"])
            },
            options?.slots ?? { default: () => h("p", "抽屉正文") }
          );
      }
    })
  );
  app.component("TDrawer", TDrawerStub);
  app.component("TDialog", TDialogStub);
  app.mount(root);
  return { root, emitted, unmount: () => app.unmount() };
}

describe("JgSlideDrawer", () => {
  it("supports medium (640px) and large (800px) sizes, header-extra and footer slots, and wires useFocusTrap", async () => {
    const focusTrapSpy = vi.fn(focusTrapModule.useFocusTrap);
    const medium = mountDrawer(
      { visible: true, title: "编辑主体", subtitle: "维护基本信息", size: "medium" },
      {
        focusTrapSpy,
        slots: {
          "header-extra": () => h("span", "状态标签"),
          default: () => h("p", "正文内容"),
          footer: () => h("span", "保存按钮")
        }
      }
    );
    await nextTick();
    expect(focusTrapSpy).toHaveBeenCalledTimes(1);
    const drawerNode = walk(medium.root).find((node) => node.tag === "t-drawer")!;
    expect(drawerNode.props.size).toBe("640px");
    expect(drawerNode.props.footer).toBe(true);
    expect(medium.emitted).toContainEqual(["open"]);
    const allText = walk(medium.root).map((node) => node.text).join(" ");
    expect(allText).toContain("编辑主体");
    expect(allText).toContain("维护基本信息");
    expect(allText).toContain("状态标签");
    expect(allText).toContain("保存按钮");
    medium.unmount();

    const large = mountDrawer({ visible: true, title: "岗位管理", size: "large" });
    await nextTick();
    const largeDrawer = walk(large.root).find((node) => node.tag === "t-drawer")!;
    expect(largeDrawer.props.size).toBe("800px");
    expect(largeDrawer.props.footer).toBe(false);
    large.unmount();
  });

  it("closes immediately when clean and guards overlay/Esc/close-btn with confirm dialog when dirty", async () => {
    const clean = mountDrawer({ visible: true, title: "查看历史", dirty: false });
    const cleanDrawer = walk(clean.root).find((node) => node.tag === "t-drawer")!;
    (cleanDrawer.props.onOverlayClick as () => void)();
    await nextTick();
    expect(clean.emitted).toContainEqual(["update:visible", false]);
    expect(clean.emitted).toContainEqual(["close"]);
    clean.unmount();

    const dirty = mountDrawer({ visible: true, title: "新建表单", dirty: true });
    const dirtyDrawer = walk(dirty.root).find((node) => node.tag === "t-drawer")!;
    (dirtyDrawer.props.onOverlayClick as () => void)();
    await nextTick();
    expect(dirty.emitted.filter(([event]) => event === "close")).toHaveLength(0);
    let confirmDialog = walk(dirty.root).find((node) => node.tag === "t-dialog")!;
    expect(confirmDialog.props.visible).toBe(true);

    (confirmDialog.props.onCancel as () => void)();
    await nextTick();
    confirmDialog = walk(dirty.root).find((node) => node.tag === "t-dialog")!;
    expect(confirmDialog.props.visible).toBe(false);
    expect(dirty.emitted.filter(([event]) => event === "close")).toHaveLength(0);

    (dirtyDrawer.props.onEscKeydown as () => void)();
    await nextTick();
    confirmDialog = walk(dirty.root).find((node) => node.tag === "t-dialog")!;
    expect(confirmDialog.props.visible).toBe(true);

    (confirmDialog.props.onConfirm as () => void)();
    await nextTick();
    expect(dirty.emitted).toContainEqual(["update:visible", false]);
    expect(dirty.emitted).toContainEqual(["close"]);
    dirty.unmount();
  });

  it("blocks closing when busy or when overlay click / Esc is disabled", async () => {
    const busy = mountDrawer({ visible: true, title: "提交中", busy: true });
    const busyDrawer = walk(busy.root).find((node) => node.tag === "t-drawer")!;
    expect(busyDrawer.props.closeBtn).toBe(false);
    (busyDrawer.props.onCloseBtnClick as () => void)();
    (busyDrawer.props.onOverlayClick as () => void)();
    (busyDrawer.props.onEscKeydown as () => void)();
    await nextTick();
    expect(busy.emitted.filter(([event]) => event === "close")).toHaveLength(0);
    busy.unmount();

    const locked = mountDrawer({
      visible: true,
      title: "强制确认",
      closeOnOverlayClick: false,
      closeOnEsc: false
    });
    const lockedDrawer = walk(locked.root).find((node) => node.tag === "t-drawer")!;
    (lockedDrawer.props.onOverlayClick as () => void)();
    (lockedDrawer.props.onEscKeydown as () => void)();
    (lockedDrawer.props.onClose as (ctx?: { trigger?: string }) => void)({ trigger: "overlay" });
    (lockedDrawer.props.onClose as (ctx?: { trigger?: string }) => void)({ trigger: "esc" });
    await nextTick();
    expect(locked.emitted.filter(([event]) => event === "close")).toHaveLength(0);
    (lockedDrawer.props.onCloseBtnClick as () => void)();
    await nextTick();
    expect(locked.emitted).toContainEqual(["close"]);
    locked.unmount();
  });
});
