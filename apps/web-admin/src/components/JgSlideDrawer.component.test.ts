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

function compileSfc(file: string, deps: Record<string, unknown>): Vue.Component {
  const source = readFileSync(new URL(file, import.meta.url), "utf8");
  const { descriptor } = parse(source, { filename: file });
  const script = compileScript(descriptor, { id: file, inlineTemplate: true });
  const compiled = ts.transpileModule(script.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {} as { default: Vue.Component };
  new Function("require", "exports", compiled)((name: string) => {
    if (Object.hasOwn(deps, name)) return deps[name];
    throw new Error(`Unexpected dependency: ${name}`);
  }, exports);
  return exports.default;
}

function compileModalDialog(focusTrapSpy?: ReturnType<typeof vi.fn>): Vue.Component {
  return compileSfc("./JgModalDialog.vue", {
    vue: Vue,
    "../lib/use-focus-trap": focusTrapSpy
      ? { ...focusTrapModule, useFocusTrap: focusTrapSpy }
      : focusTrapModule
  });
}

function compileDrawer(focusTrapSpy?: ReturnType<typeof vi.fn>): Vue.Component {
  const JgModalDialog = compileModalDialog(focusTrapSpy);
  return compileSfc("./JgSlideDrawer.vue", {
    vue: Vue,
    "./JgModalDialog.vue": { default: JgModalDialog }
  });
}

function createTDialogStub() {
  return defineComponent({
    name: "TDialog",
    props: [
      "visible",
      "placement",
      "width",
      "header",
      "body",
      "dialogClassName",
      "confirmBtn",
      "cancelBtn",
      "closeBtn",
      "closeOnOverlayClick",
      "closeOnEscKeydown",
      "footer",
      "destroyOnClose",
      "ariaLabel",
      "attach",
      "zIndex"
    ],
    emits: ["update:visible", "closeBtnClick", "overlayClick", "escKeydown", "close", "confirm", "cancel"],
    setup(dialogProps, { slots, emit }) {
      return () =>
        h(
          "t-dialog",
          {
            ...dialogProps,
            onCloseBtnClick: () => emit("closeBtnClick"),
            onOverlayClick: () => emit("overlayClick"),
            onEscKeydown: () => emit("escKeydown"),
            onClose: (ctx?: { trigger?: string }) => emit("close", ctx),
            onConfirm: () => emit("confirm"),
            onCancel: () => emit("cancel")
          },
          [slots.header?.(), slots.default?.(), slots.footer?.()]
        );
    }
  });
}

function mountComponent(
  Component: Vue.Component,
  props: Record<string, unknown>,
  options?: { slots?: Record<string, () => unknown> }
) {
  const root = mk("root");
  const emitted: Array<[string, ...unknown[]]> = [];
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
            options?.slots ?? { default: () => h("p", "弹窗正文") }
          );
      }
    })
  );
  app.component("TDialog", createTDialogStub());
  app.mount(root);
  return { root, emitted, unmount: () => app.unmount() };
}

describe("JgModalDialog & JgSlideDrawer (zero business drawers)", () => {
  it("renders centered modal with 3-tier dialog width tokens and zero <t-drawer> in JgSlideDrawer", async () => {
    const drawerSource = readFileSync(new URL("./JgSlideDrawer.vue", import.meta.url), "utf8");
    expect(drawerSource).not.toMatch(/<t-drawer\b/i);
    expect(drawerSource).toContain("<JgModalDialog");
    expect(drawerSource).toContain("jg-slide-drawer__body");
    expect(drawerSource).toContain("jg-slide-drawer__footer");

    const sm = mountComponent(compileModalDialog(), {
      visible: true,
      title: "快速新建",
      size: "sm"
    });
    await nextTick();
    const smDialog = walk(sm.root).find((node) => node.tag === "t-dialog")!;
    expect(smDialog.props.placement).toBe("center");
    expect(smDialog.props.width).toBe("min(var(--jg-dialog-width-sm), 94vw)");
    expect(smDialog.props.closeOnOverlayClick).toBe(false);
    sm.unmount();

    const focusTrapSpy = vi.fn(focusTrapModule.useFocusTrap);
    const medium = mountComponent(
      compileDrawer(focusTrapSpy),
      { visible: true, title: "编辑主体", subtitle: "维护基本信息", size: "medium" },
      {
        slots: {
          "header-extra": () => h("span", "状态标签"),
          default: () => h("p", "正文内容"),
          footer: () => h("span", "保存按钮")
        }
      }
    );
    await nextTick();
    expect(focusTrapSpy).toHaveBeenCalledTimes(1);
    const dialogNode = walk(medium.root).find((node) => node.tag === "t-dialog")!;
    expect(dialogNode.props.placement).toBe("center");
    expect(dialogNode.props.width).toBe("min(var(--jg-dialog-width-md), 94vw)");
    expect(dialogNode.props.footer).toBe(true);
    expect(medium.emitted).toContainEqual(["open"]);
    const allText = walk(medium.root).map((node) => node.text).join(" ");
    expect(allText).toContain("编辑主体");
    expect(allText).toContain("维护基本信息");
    expect(allText).toContain("状态标签");
    expect(allText).toContain("保存按钮");
    medium.unmount();

    const large = mountComponent(compileDrawer(), { visible: true, title: "岗位管理", size: "large" });
    await nextTick();
    const largeDialog = walk(large.root).find((node) => node.tag === "t-dialog")!;
    expect(largeDialog.props.width).toBe("min(var(--jg-dialog-width-lg), 94vw)");
    expect(largeDialog.props.footer).toBe(false);
    large.unmount();

    const wide = mountComponent(compileDrawer(), { visible: true, title: "历史综合采购", size: "wide" });
    await nextTick();
    const wideDialog = walk(wide.root).find((node) => node.tag === "t-dialog")!;
    expect(String(wideDialog.props.class ?? "")).toContain("jg-slide-drawer--wide");
    expect(wideDialog.props.width).toBe("min(var(--jg-dialog-width-lg), 94vw)");
    wide.unmount();

    const xl = mountComponent(compileDrawer(), { visible: true, title: "综合采购申请", size: "xl" });
    await nextTick();
    const xlDialog = walk(xl.root).find((node) => node.tag === "t-dialog")!;
    expect(String(xlDialog.props.class ?? "")).toContain("jg-slide-drawer--xl");
    expect(xlDialog.props.width).toBe("min(var(--jg-dialog-width-lg), 94vw)");
    xl.unmount();

    expect(drawerSource).toContain("width: min(1280px, 96vw) !important;");
    expect(drawerSource).toContain("width: min(1440px, 96vw) !important;");
    expect(drawerSource).toContain("@media (min-width: 768px)");
  });

  it("closes immediately when clean and guards dirty close with canonical discard button order", async () => {
    const clean = mountComponent(compileDrawer(), { visible: true, title: "查看历史", dirty: false });
    const cleanDialog = walk(clean.root).find((node) => node.tag === "t-dialog")!;
    (cleanDialog.props.onOverlayClick as () => void)();
    await nextTick();
    expect(clean.emitted).toContainEqual(["update:visible", false]);
    expect(clean.emitted).toContainEqual(["close"]);
    clean.unmount();

    const dirty = mountComponent(compileDrawer(), { visible: true, title: "新建表单", dirty: true });
    const bodyEl = walk(dirty.root).find((node) => node.tag === "div" && node.props.class === "jg-modal-dialog__body")!;
    const inputFocus = vi.fn();
    const fakeInput = { isConnected: true, focus: inputFocus };
    (bodyEl.props.onFocusin as (event: { target: unknown }) => void)({ target: fakeInput });

    const [dirtyDialog] = walk(dirty.root).filter((node) => node.tag === "t-dialog");
    (dirtyDialog.props.onOverlayClick as () => void)();
    await nextTick();
    expect(dirty.emitted.filter(([event]) => event === "close")).toHaveLength(0);
    let confirmDialog = walk(dirty.root).filter((node) => node.tag === "t-dialog")[1]!;
    expect(confirmDialog.props.visible).toBe(true);
    expect(confirmDialog.props.attach).toBe("body");
    expect(confirmDialog.props.zIndex).toBe(2560);
    expect(confirmDialog.props.cancelBtn).toBe("继续填写");
    expect(confirmDialog.props.confirmBtn).toEqual({ content: "放弃当前填写", theme: "danger" });

    (confirmDialog.props.onCancel as () => void)();
    await nextTick();
    await nextTick();
    confirmDialog = walk(dirty.root).filter((node) => node.tag === "t-dialog")[1]!;
    expect(confirmDialog.props.visible).toBe(false);
    expect(inputFocus).toHaveBeenCalledWith({ preventScroll: true });
    expect(dirty.emitted.filter(([event]) => event === "close")).toHaveLength(0);

    (dirtyDialog.props.onEscKeydown as () => void)();
    await nextTick();
    confirmDialog = walk(dirty.root).filter((node) => node.tag === "t-dialog")[1]!;
    expect(confirmDialog.props.visible).toBe(true);

    (confirmDialog.props.onConfirm as () => void)();
    await nextTick();
    expect(dirty.emitted).toContainEqual(["update:visible", false]);
    expect(dirty.emitted).toContainEqual(["close"]);
    dirty.unmount();
  });

  it("blocks closing when busy or when overlay click / Esc is disabled", async () => {
    const busy = mountComponent(compileDrawer(), { visible: true, title: "提交中", busy: true });
    const busyDialog = walk(busy.root).find((node) => node.tag === "t-dialog")!;
    expect(busyDialog.props.closeBtn).toBe(false);
    (busyDialog.props.onCloseBtnClick as () => void)();
    (busyDialog.props.onOverlayClick as () => void)();
    (busyDialog.props.onEscKeydown as () => void)();
    await nextTick();
    expect(busy.emitted.filter(([event]) => event === "close")).toHaveLength(0);
    busy.unmount();

    const locked = mountComponent(compileDrawer(), {
      visible: true,
      title: "强制确认",
      closeOnOverlayClick: false,
      closeOnEsc: false
    });
    const lockedDialog = walk(locked.root).find((node) => node.tag === "t-dialog")!;
    (lockedDialog.props.onOverlayClick as () => void)();
    (lockedDialog.props.onEscKeydown as () => void)();
    (lockedDialog.props.onClose as (ctx?: { trigger?: string }) => void)({ trigger: "overlay" });
    (lockedDialog.props.onClose as (ctx?: { trigger?: string }) => void)({ trigger: "esc" });
    await nextTick();
    expect(locked.emitted.filter(([event]) => event === "close")).toHaveLength(0);
    (lockedDialog.props.onCloseBtnClick as () => void)();
    await nextTick();
    expect(locked.emitted).toContainEqual(["close"]);
    locked.unmount();
  });

  it("passes closeOnOverlayClick && !busy to t-dialog and emits close strictly once when overlayClick + close fire together", async () => {
    const enabled = mountComponent(compileModalDialog(), {
      visible: true,
      title: "可点击遮罩关闭",
      closeOnOverlayClick: true,
      busy: false
    });
    await nextTick();
    const enabledDialog = walk(enabled.root).find((node) => node.tag === "t-dialog")!;
    expect(enabledDialog.props.closeOnOverlayClick).toBe(true);

    // Simulate real TDesign firing onOverlayClick followed synchronously by onClose({ trigger: "overlay" })
    (enabledDialog.props.onOverlayClick as () => void)();
    (enabledDialog.props.onClose as (ctx?: { trigger?: string }) => void)({ trigger: "overlay" });
    await nextTick();
    expect(enabled.emitted.filter(([event]) => event === "update:visible")).toHaveLength(1);
    expect(enabled.emitted.filter(([event]) => event === "close")).toHaveLength(1);
    enabled.unmount();

    // Busy locks closeOnOverlayClick to false on t-dialog even when prop is true
    const busyOverlay = mountComponent(compileModalDialog(), {
      visible: true,
      title: "提交中不可点击遮罩",
      closeOnOverlayClick: true,
      busy: true
    });
    await nextTick();
    const busyDialog = walk(busyOverlay.root).find((node) => node.tag === "t-dialog")!;
    expect(busyDialog.props.closeOnOverlayClick).toBe(false);
    busyOverlay.unmount();
  });
});
