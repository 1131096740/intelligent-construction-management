/* eslint-disable vue/one-component-per-file */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick, ref, ssrContextKey } from "vue";
import { compileScript, compileTemplate, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { SENSITIVE_ACTION_ERROR_CODES } from "@jiangkong/shared-domain";
import { afterEach, describe, expect, it, vi } from "vitest";
import SensitiveActionDialog from "./SensitiveActionDialog.vue";
import type { SensitiveActionFact } from "./sensitive-action-dialog.config";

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
  SensitiveActionDialog as unknown as Record<string, unknown>,
  new URL("./SensitiveActionDialog.vue", import.meta.url)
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

const cleanup: Array<() => void> = [];

function allNodes(root: TestNode): TestNode[] {
  return [root, ...root.children.flatMap(allNodes)];
}

function nodeText(root: TestNode): string {
  return allNodes(root)
    .map((item) => [item.text, item.props.message, item.props.title, item.props.header].filter(Boolean).join(" "))
    .join(" ");
}

function mountDialog(options: {
  modelValue?: boolean;
  title?: string;
  description?: string;
  facts?: SensitiveActionFact[];
  confirmText?: string;
  confirmTheme?: "primary" | "warning" | "danger";
  requireReason?: boolean;
  requirePassword?: boolean;
  reasonMinLength?: number;
  reasonMaxLength?: number;
  loading?: boolean;
  error?: string;
  errorCode?: string | null;
  errorField?: "password" | "reason" | null;
}) {
  const visible = ref(options.modelValue ?? true);
  const loading = ref(options.loading ?? false);
  const error = ref(options.error ?? "");
  const errorCode = ref<string | null>(options.errorCode ?? null);
  const errorField = ref<"password" | "reason" | null>(options.errorField ?? null);
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  const onClearError = vi.fn();
  const onUpdateModelValue = vi.fn((value: boolean) => {
    visible.value = value;
  });

  const Host = defineComponent({
    setup() {
      return () =>
        h(SensitiveActionDialog, {
          modelValue: visible.value,
          "onUpdate:modelValue": onUpdateModelValue,
          title: options.title ?? "确认敏感操作",
          description: options.description ?? "该操作将产生不可逆影响。",
          facts: options.facts,
          confirmText: options.confirmText ?? "确认提交",
          ...(options.confirmTheme ? { confirmTheme: options.confirmTheme } : {}),
          requireReason: options.requireReason ?? false,
          requirePassword: options.requirePassword ?? false,
          ...(options.reasonMinLength !== undefined ? { reasonMinLength: options.reasonMinLength } : {}),
          ...(options.reasonMaxLength !== undefined ? { reasonMaxLength: options.reasonMaxLength } : {}),
          loading: loading.value,
          error: error.value,
          errorCode: errorCode.value,
          errorField: errorField.value,
          onConfirm,
          onCancel,
          onClearError
        });
    }
  });

  const root = createNode("root");
  const app = renderer.createApp(Host);
  app.provide(ssrContextKey, { modules: new Set<string>() });
  for (const [name, tag] of [
    ["TDialog", "t-dialog-stub"],
    ["TAlert", "t-alert-stub"],
    ["TTextarea", "t-textarea-stub"],
    ["TInput", "t-input-stub"],
    ["TButton", "t-button-stub"]
  ]) {
    app.component(
      name,
      defineComponent({
        inheritAttrs: false,
        setup(_, { attrs, slots }) {
          return () => {
            if (name === "TDialog" && attrs.visible === false) return null;
            return h(tag, attrs, [
              ...(slots.default?.() ?? []),
              ...(slots.footer?.() ?? [])
            ]);
          };
        }
      })
    );
  }
  app.mount(root);
  cleanup.push(() => app.unmount());
  return {
    root,
    visible,
    loading,
    error,
    errorCode,
    errorField,
    onConfirm,
    onCancel,
    onClearError,
    onUpdateModelValue
  };
}

afterEach(() => {
  cleanup.splice(0).forEach((fn) => fn());
});

describe("SensitiveActionDialog component upgrades (PR-P0-2)", () => {
  it("teleports t-dialog to body so fullscreen action pages cannot occlude confirmation dialogs", () => {
    const { root } = mountDialog({});
    const dialog = allNodes(root).find((node) => node.tag === "t-dialog-stub");
    expect(dialog?.props.attach).toBe("body");
  });

  it("defaults confirmTheme to danger while preserving explicit primary override", () => {
    const defaultMounted = mountDialog({});
    const defaultConfirmBtn = allNodes(defaultMounted.root).find(
      (node) => node.tag === "t-button-stub" && nodeText(node).includes("确认提交")
    );
    expect(defaultConfirmBtn?.props.theme).toBe("danger");

    const primaryMounted = mountDialog({ confirmTheme: "primary" });
    const primaryConfirmBtn = allNodes(primaryMounted.root).find(
      (node) => node.tag === "t-button-stub" && nodeText(node).includes("确认提交")
    );
    expect(primaryConfirmBtn?.props.theme).toBe("primary");

    const warningMounted = mountDialog({ confirmTheme: "warning" });
    const warningConfirmBtn = allNodes(warningMounted.root).find(
      (node) => node.tag === "t-button-stub" && nodeText(node).includes("确认提交")
    );
    expect(warningConfirmBtn?.props.theme).toBe("warning");
  });

  it("enforces optional reasonMinLength and reasonMaxLength bounds", async () => {
    const { root, onConfirm } = mountDialog({
      requireReason: true,
      reasonMinLength: 2,
      reasonMaxLength: 5
    });

    const textarea = allNodes(root).find((node) => node.tag === "t-textarea-stub")!;
    const confirmBtn = allNodes(root).find(
      (node) => node.tag === "t-button-stub" && nodeText(node).includes("确认提交")
    )!;

    (textarea.props["onUpdate:modelValue"] as (v: string) => void)("一");
    await nextTick();
    (confirmBtn.props.onClick as () => void)();
    await nextTick();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(nodeText(root)).toContain("操作原因至少需要 2 个字");

    (textarea.props["onUpdate:modelValue"] as (v: string) => void)("一二三四五六");
    await nextTick();
    (confirmBtn.props.onClick as () => void)();
    await nextTick();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(nodeText(root)).toContain("操作原因不能超过 5 个字");

    (textarea.props["onUpdate:modelValue"] as (v: string) => void)("一二三");
    await nextTick();
    (confirmBtn.props.onClick as () => void)();
    await nextTick();
    expect(onConfirm).toHaveBeenCalledWith({ reason: "一二三", password: "" });
  });

  it("renders structured facts verification card and emphasizes highlighted rows", () => {
    const { root } = mountDialog({
      facts: [
        { label: "单据编号", value: "JS-2026-009" },
        { label: "本次金额", value: "¥128,500.00", emphasis: true },
        { label: "空值忽略", value: "   " }
      ]
    });

    const factsDl = allNodes(root).find((node) => node.tag === "dl");
    expect(factsDl).toBeDefined();
    expect(nodeText(factsDl!)).toContain("单据编号");
    expect(nodeText(factsDl!)).toContain("JS-2026-009");
    expect(nodeText(factsDl!)).toContain("本次金额");
    expect(nodeText(factsDl!)).toContain("¥128,500.00");
    expect(nodeText(factsDl!)).not.toContain("空值忽略");

    const emphasized = allNodes(factsDl!).find(
      (node) => node.tag === "dd" && String(node.props.class ?? "").includes("is-emphasis")
    );
    expect(emphasized).toBeDefined();
    expect(nodeText(emphasized!)).toContain("¥128,500.00");
  });

  it("marks missing reason and password fields with status=error and clears red border after input", async () => {
    const { root, onConfirm } = mountDialog({
      requireReason: true,
      requirePassword: true
    });

    const confirmBtn = allNodes(root).find(
      (node) => node.tag === "t-button-stub" && nodeText(node).includes("确认提交")
    )!;
    (confirmBtn.props.onClick as () => void)();
    await nextTick();

    expect(onConfirm).not.toHaveBeenCalled();

    const textarea = allNodes(root).find((node) => node.tag === "t-textarea-stub")!;
    const passwordInput = allNodes(root).find((node) => node.tag === "t-input-stub")!;
    expect(textarea.props.status).toBe("error");
    expect(passwordInput.props.status).toBe("error");
    expect(nodeText(root)).toContain("请填写操作原因");
    expect(nodeText(root)).toContain("请输入当前登录密码");

    (textarea.props["onUpdate:modelValue"] as (v: string) => void)("核对无误后入账");
    await nextTick();
    expect(textarea.props.status).toBe("default");
    expect(passwordInput.props.status).toBe("error");

    (passwordInput.props["onUpdate:modelValue"] as (v: string) => void)("Pass@2026");
    await nextTick();
    expect(passwordInput.props.status).toBe("default");
  });

  it("submits on password input Enter key and blocks re-entry while loading", async () => {
    const { root, loading, onConfirm } = mountDialog({
      requireReason: true,
      requirePassword: true
    });

    const textarea = allNodes(root).find((node) => node.tag === "t-textarea-stub")!;
    const passwordInput = allNodes(root).find((node) => node.tag === "t-input-stub")!;
    (textarea.props["onUpdate:modelValue"] as (v: string) => void)("财务复核入账");
    (passwordInput.props["onUpdate:modelValue"] as (v: string) => void)("Secret@2026");
    await nextTick();

    (passwordInput.props.onEnter as () => void)();
    await nextTick();
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledWith({
      reason: "财务复核入账",
      password: "Secret@2026"
    });

    loading.value = true;
    await nextTick();

    (passwordInput.props.onEnter as () => void)();
    const confirmBtn = allNodes(root).find(
      (node) => node.tag === "t-button-stub" && nodeText(node).includes("确认提交")
    )!;
    (confirmBtn.props.onClick as () => void)();
    await nextTick();

    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("highlights password or reason field via structured errorCode/errorField without Chinese regex guessing", async () => {
    const source = readFileSync(new URL("./SensitiveActionDialog.vue", import.meta.url), "utf8");
    expect(source).not.toContain("/密码/");

    const { root, error, errorCode, errorField } = mountDialog({
      requireReason: true,
      requirePassword: true,
      error: "操作策略变更，含密码字样但非密码错误"
    });
    const textarea = allNodes(root).find((node) => node.tag === "t-textarea-stub")!;
    const passwordInput = allNodes(root).find((node) => node.tag === "t-input-stub")!;
    expect(passwordInput.props.status).toBe("default");
    expect(textarea.props.status).toBe("default");

    error.value = "身份核验未通过";
    errorCode.value = SENSITIVE_ACTION_ERROR_CODES.INVALID_CONFIRMATION_PASSWORD;
    await nextTick();
    expect(passwordInput.props.status).toBe("error");
    expect(textarea.props.status).toBe("default");

    errorCode.value = SENSITIVE_ACTION_ERROR_CODES.PASSWORD_CONFIRMATION_RATE_LIMITED;
    await nextTick();
    expect(passwordInput.props.status).toBe("error");

    errorCode.value = null;
    errorField.value = "reason";
    await nextTick();
    expect(passwordInput.props.status).toBe("default");
    expect(textarea.props.status).toBe("error");

    errorField.value = "password";
    await nextTick();
    expect(passwordInput.props.status).toBe("error");
    expect(textarea.props.status).toBe("default");
  });

  it("enables destroy-on-close, clears password/reason on close, isolates stale parent errors, guards IME Enter, and emits close once", async () => {
    const {
      root,
      visible,
      loading,
      error,
      errorCode,
      onConfirm,
      onCancel,
      onClearError,
      onUpdateModelValue
    } = mountDialog({
      requireReason: true,
      requirePassword: true
    });

    const dialog = allNodes(root).find((node) => node.tag === "t-dialog-stub")!;
    expect(dialog.props.destroyOnClose ?? dialog.props["destroy-on-close"]).toBe(true);
    expect(dialog.props["onUpdate:visible"]).toBeUndefined();

    const textarea = allNodes(root).find((node) => node.tag === "t-textarea-stub")!;
    const passwordInput = allNodes(root).find((node) => node.tag === "t-input-stub")!;
    (textarea.props["onUpdate:modelValue"] as (v: string) => void)("作废重复单据");
    (passwordInput.props["onUpdate:modelValue"] as (v: string) => void)("PlainSecret@1");
    await nextTick();

    // IME Enter events (isComposing / keyCode=229 / which=229 / post-compositionend) MUST NOT submit
    (passwordInput.props.onEnter as (v: string, ctx: { e: Partial<KeyboardEvent> }) => void)(
      "PlainSecret@1",
      { e: { key: "Enter", isComposing: true, keyCode: 13 } }
    );
    (passwordInput.props.onEnter as (v: string, ctx: { e: Partial<KeyboardEvent> }) => void)(
      "PlainSecret@1",
      { e: { key: "Enter", isComposing: false, keyCode: 229 } }
    );
    (passwordInput.props.onCompositionstart as () => void)();
    (passwordInput.props.onCompositionend as () => void)();
    (passwordInput.props.onEnter as (v: string, ctx: { e: Partial<KeyboardEvent> }) => void)(
      "PlainSecret@1",
      { e: { key: "Enter", isComposing: false, keyCode: 13 } }
    );
    await nextTick();
    expect(onConfirm).not.toHaveBeenCalled();

    // Parent reports password error -> editing password clears stale parent error and emits clear-error
    error.value = "当前登录密码不正确";
    errorCode.value = SENSITIVE_ACTION_ERROR_CODES.INVALID_CONFIRMATION_PASSWORD;
    await nextTick();
    expect(nodeText(root)).toContain("当前登录密码不正确");
    expect(passwordInput.props.status).toBe("error");

    (passwordInput.props["onUpdate:modelValue"] as (v: string) => void)("PlainSecret@2");
    await nextTick();
    expect(onClearError).toHaveBeenCalledTimes(1);
    expect(nodeText(root)).not.toContain("当前登录密码不正确");
    expect(passwordInput.props.status).toBe("default");

    // Same error returned after retry loading cycle becomes visible again
    loading.value = true;
    await nextTick();
    loading.value = false;
    await nextTick();
    expect(nodeText(root)).toContain("当前登录密码不正确");

    // Closing dialog emits update:modelValue(false) and cancel strictly ONCE
    (dialog.props.onClose as () => void)();
    await nextTick();
    expect(onUpdateModelValue).toHaveBeenCalledTimes(1);
    expect(onUpdateModelValue).toHaveBeenCalledWith(false);
    expect(onCancel).toHaveBeenCalledTimes(1);

    // Reopening with parent's unchanged stale error hides stale error and starts with empty password & reason
    visible.value = true;
    await nextTick();
    const reopenedTextarea = allNodes(root).find((node) => node.tag === "t-textarea-stub")!;
    const reopenedPassword = allNodes(root).find((node) => node.tag === "t-input-stub")!;
    expect(reopenedTextarea.props.modelValue).toBe("");
    expect(reopenedPassword.props.modelValue).toBe("");
    expect(nodeText(root)).not.toContain("当前登录密码不正确");
    expect(reopenedPassword.props.status).toBe("default");
  });
});
