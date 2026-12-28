/* eslint-disable vue/one-component-per-file */
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { createStoreRegistry, setActiveStoreRegistry } from "../stores/reactive-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as authStoreModule from "../auth/auth.store";
import * as errorMessageModule from "../api/error-message";
import * as imeModule from "../lib/ime";

const { AuthRequestError, TwoFactorChallengeError, useAuthStore } = authStoreModule;

type StubNode = {
  tag: string;
  text: string;
  props: Record<string, unknown>;
  children: StubNode[];
  parent: StubNode | null;
};

const createNode = (tag: string, text = ""): StubNode => ({
  tag,
  text,
  props: {},
  children: [],
  parent: null
});

const renderer = createRenderer<StubNode, StubNode>({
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

function compileClientSfc(file: string, dependencies: Record<string, unknown>): Vue.Component {
  const { descriptor } = parse(readFileSync(new URL(file, import.meta.url), "utf8"));
  const client = compileScript(descriptor, { id: file, inlineTemplate: true });
  const compiled = ts.transpileModule(client.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {} as { default: Vue.Component };
  new Function("require", "exports", compiled)((name: string) => {
    if (name === "vue") return Vue;
    if (Object.hasOwn(dependencies, name)) return dependencies[name];
    throw new Error(`Unexpected component dependency: ${name}`);
  }, exports);
  return exports.default;
}

const JgIdleLockDialog = compileClientSfc("./JgIdleLockDialog.vue", {
  "../auth/auth.store": authStoreModule,
  "../api/error-message": errorMessageModule,
  "../lib/ime": imeModule
});

const cleanup: Array<() => void> = [];

function mountDialog(props: Record<string, unknown>) {
  const root = createNode("root");
  const app = renderer.createApp(JgIdleLockDialog, props);
  for (const [name, tag] of [
    ["TDialog", "dialog"],
    ["TInput", "input"],
    ["TButton", "button"],
    ["TAlert", "alert"]
  ]) {
    app.component(
      name,
      defineComponent({
        inheritAttrs: false,
        setup: (_p, { attrs, slots }) => () => h(tag, attrs, slots.default?.())
      })
    );
  }
  app.mount(root);
  cleanup.push(() => app.unmount());
  return root;
}

function walk(root: StubNode): StubNode[] {
  return [root, ...root.children.flatMap(walk)];
}

function allText(root: StubNode): string {
  return walk(root)
    .map((node) => `${node.text}${String(node.props.header ?? "")}${String(node.props.message ?? "")}`)
    .join(" ");
}

function findInput(root: StubNode, placeholder: string): StubNode {
  const target = walk(root).find(
    (node) => node.tag === "input" && node.props.placeholder === placeholder
  );
  if (!target) {
    throw new Error(`Input with placeholder "${placeholder}" not found`);
  }
  return target;
}

function setInput(target: StubNode, value: string) {
  (target.props["onUpdate:modelValue"] as (val: string) => void)(value);
}

async function flush() {
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
}

async function submitForm(root: StubNode) {
  const form = walk(root).find((node) => node.tag === "form");
  if (!form) throw new Error("Form not found");
  (form.props.onSubmit as (event: { preventDefault(): void }) => void)({ preventDefault() {} });
  await flush();
}

describe("JgIdleLockDialog", () => {
  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
    const auth = useAuthStore();
    auth.$patch({
      accessToken: null,
      refreshToken: null,
      cookieMode: false,
      sessionExpired: true,
      user: {
        id: "u-1",
        name: "张会计",
        phone: "13800138000",
        mustChangePassword: false,
        roleKeys: ["finance_accountant"],
        globalRoleKeys: ["finance_accountant"]
      }
    });
  });

  afterEach(() => {
    cleanup.splice(0).forEach((fn) => fn());
    vi.restoreAllMocks();
  });

  it("recovers session in place via auth.login in session_expired mode without clearing form", async () => {
    const auth = useAuthStore();
    const loginSpy = vi.spyOn(auth, "login").mockImplementation(async () => {
      auth.accessToken = "new-token";
      auth.sessionExpired = false;
      return auth.user!;
    });

    const onUnlocked = vi.fn();
    const onLogout = vi.fn();
    const root = mountDialog({
      visible: true,
      mode: "session_expired",
      userName: "张会计",
      userPhone: "13800138000",
      onUnlocked,
      onLogout
    });

    const content = allText(root);
    expect(content).toContain("登录状态已过期，请验证密码继续");
    expect(content).toContain("当前页面业务视图已隐藏");
    expect(content).toContain("切换账号 / 退出登录");

    setInput(findInput(root, "请输入当前账号密码"), "ValidPass@123");
    await submitForm(root);

    expect(loginSpy).toHaveBeenCalledWith("13800138000", "ValidPass@123");
    expect(onUnlocked).toHaveBeenCalledTimes(1);
    expect(onLogout).not.toHaveBeenCalled();
  });

  it("shows inline error on wrong password in session_expired mode instead of logging out", async () => {
    const auth = useAuthStore();
    vi.spyOn(auth, "login").mockRejectedValue(new AuthRequestError("手机号或密码错误", 401));

    const onUnlocked = vi.fn();
    const onLogout = vi.fn();
    const root = mountDialog({
      visible: true,
      mode: "session_expired",
      userName: "张会计",
      userPhone: "13800138000",
      onUnlocked,
      onLogout
    });

    setInput(findInput(root, "请输入当前账号密码"), "WrongPass");
    await submitForm(root);

    expect(allText(root)).toContain("手机号或密码错误");
    expect(onUnlocked).not.toHaveBeenCalled();
    expect(onLogout).not.toHaveBeenCalled();
  });

  it("seamlessly switches to inline 2FA verification when login requires two-factor auth", async () => {
    const auth = useAuthStore();
    vi.spyOn(auth, "login").mockRejectedValue(
      new TwoFactorChallengeError("challenge-abc", "138****8000", 60)
    );
    const verify2faSpy = vi.spyOn(auth, "verifyTwoFactorLogin").mockImplementation(async () => {
      auth.accessToken = "recovered-2fa-token";
      auth.sessionExpired = false;
      return auth.user!;
    });

    const onUnlocked = vi.fn();
    const onLogout = vi.fn();
    const root = mountDialog({
      visible: true,
      mode: "session_expired",
      userName: "张会计",
      userPhone: "13800138000",
      onUnlocked,
      onLogout
    });

    setInput(findInput(root, "请输入当前账号密码"), "ValidPass@123");
    await submitForm(root);

    expect(allText(root)).toContain("138****8000");
    expect(allText(root)).toContain("短信验证码");

    setInput(findInput(root, "请输入 6 位数字验证码"), "654321");
    await submitForm(root);

    expect(verify2faSpy).toHaveBeenCalledWith("challenge-abc", "654321");
    expect(onUnlocked).toHaveBeenCalledTimes(1);
    expect(onLogout).not.toHaveBeenCalled();
  });

  it("emits logout when user chooses to switch account / log out", async () => {
    const onLogout = vi.fn();
    const root = mountDialog({
      visible: true,
      mode: "session_expired",
      userName: "张会计",
      userPhone: "13800138000",
      onLogout
    });

    const logoutBtn = walk(root).find(
      (node) => node.tag === "button" && allText(node).includes("切换账号 / 退出登录")
    );
    expect(logoutBtn).toBeDefined();
    (logoutBtn!.props.onClick as () => void)();
    await flush();

    expect(onLogout).toHaveBeenCalledTimes(1);
  });

  it("verifies password in manual lock mode via verifyUnlockPassword and keeps locked on wrong password", async () => {
    const auth = useAuthStore();
    auth.$patch({
      accessToken: "valid-token",
      refreshToken: "valid-refresh",
      cookieMode: false,
      sessionExpired: false
    });
    const verifySpy = vi
      .spyOn(auth, "verifyUnlockPassword")
      .mockRejectedValueOnce(new Error("当前密码不正确"))
      .mockResolvedValueOnce({ ok: true });

    const onUnlocked = vi.fn();
    const onLogout = vi.fn();
    const root = mountDialog({
      visible: true,
      mode: "manual",
      userName: "张会计",
      userPhone: "13800138000",
      onUnlocked,
      onLogout
    });

    expect(allText(root)).toContain("屏幕已手动锁定");
    setInput(findInput(root, "请输入当前账号密码"), "WrongPass");
    await submitForm(root);
    expect(verifySpy).toHaveBeenCalledWith("WrongPass");
    expect(allText(root)).toContain("当前密码不正确");
    expect(onUnlocked).not.toHaveBeenCalled();

    setInput(findInput(root, "请输入当前账号密码"), "CorrectPass@123");
    await submitForm(root);
    expect(verifySpy).toHaveBeenCalledWith("CorrectPass@123");
    expect(onUnlocked).toHaveBeenCalledTimes(1);
    expect(onLogout).not.toHaveBeenCalled();
  });

  it("centers the TDesign lock dialog above the screen watermark with frosted-glass class", () => {
    const root = mountDialog({
      visible: true,
      mode: "manual",
      userName: "张会计",
      userPhone: "13800138000"
    });

    const dialog = walk(root).find((node) => node.tag === "dialog");
    expect(dialog).toBeDefined();
    expect(dialog?.props.placement).toBe("center");
    expect(dialog?.props.zIndex ?? dialog?.props["z-index"]).toBe(2700);
    expect(String(dialog?.props.class ?? "")).toContain("jg-idle-lock-dialog");
  });

  it("preserves active 2FA challenge state, typed code, and resend cooldown when mode changes while dialog stays visible", async () => {
    const auth = useAuthStore();
    vi.spyOn(auth, "login").mockRejectedValue(
      new TwoFactorChallengeError("challenge-keep-me", "138****8000", 60)
    );
    const verify2faSpy = vi.spyOn(auth, "verifyTwoFactorLogin").mockImplementation(async () => {
      auth.accessToken = "recovered-after-mode-shift";
      auth.sessionExpired = false;
      return auth.user!;
    });

    const onUnlocked = vi.fn();
    const state = Vue.reactive({
      visible: true,
      mode: "session_expired" as "idle" | "manual" | "session_expired",
      userName: "张会计",
      userPhone: "13800138000",
      onUnlocked
    });
    const root = createNode("root");
    const Host = defineComponent({
      setup() {
        return () => h(JgIdleLockDialog, state);
      }
    });
    const app = renderer.createApp(Host);
    for (const [name, tag] of [
      ["TDialog", "dialog"],
      ["TInput", "input"],
      ["TButton", "button"],
      ["TAlert", "alert"]
    ]) {
      app.component(
        name,
        defineComponent({
          inheritAttrs: false,
          setup: (_p, { attrs, slots }) => () => h(tag, attrs, slots.default?.())
        })
      );
    }
    app.mount(root);
    cleanup.push(() => app.unmount());

    // Enter 2FA challenge and start typing code
    setInput(findInput(root, "请输入当前账号密码"), "ValidPass@123");
    await submitForm(root);

    expect(allText(root)).toContain("138****8000");
    expect(allText(root)).toContain("60秒后重发");
    setInput(findInput(root, "请输入 6 位数字验证码"), "654321");
    await nextTick();

    // Simulate mode changing while visible remains true (e.g. idle/manual <-> session_expired)
    state.mode = "idle";
    await nextTick();
    state.mode = "session_expired";
    await nextTick();

    // Active 2FA form, code, and cooldown must survive mode changes while open
    expect(allText(root)).toContain("138****8000");
    expect(allText(root)).toContain("60秒后重发");
    const codeInput = findInput(root, "请输入 6 位数字验证码");
    expect(codeInput.props.modelValue).toBe("654321");

    await submitForm(root);
    expect(verify2faSpy).toHaveBeenCalledWith("challenge-keep-me", "654321");
    expect(onUnlocked).toHaveBeenCalledTimes(1);
  });

  it("preserves typed password and clears stale error when mode transitions from idle to session_expired while open", async () => {
    const auth = useAuthStore();
    auth.$patch({
      accessToken: "valid-token",
      refreshToken: "valid-refresh",
      sessionExpired: false
    });
    vi.spyOn(auth, "verifyUnlockPassword").mockRejectedValueOnce(new Error("当前密码不正确"));
    const loginSpy = vi.spyOn(auth, "login").mockImplementation(async () => {
      auth.accessToken = "fresh-token";
      auth.sessionExpired = false;
      return auth.user!;
    });

    const onUnlocked = vi.fn();
    const state = Vue.reactive({
      visible: true,
      mode: "idle" as "idle" | "manual" | "session_expired",
      userName: "张会计",
      userPhone: "13800138000",
      onUnlocked
    });
    const root = createNode("root");
    const Host = defineComponent({
      setup() {
        return () => h(JgIdleLockDialog, state);
      }
    });
    const app = renderer.createApp(Host);
    for (const [name, tag] of [
      ["TDialog", "dialog"],
      ["TInput", "input"],
      ["TButton", "button"],
      ["TAlert", "alert"]
    ]) {
      app.component(
        name,
        defineComponent({
          inheritAttrs: false,
          setup: (_p, { attrs, slots }) => () => h(tag, attrs, slots.default?.())
        })
      );
    }
    app.mount(root);
    cleanup.push(() => app.unmount());

    setInput(findInput(root, "请输入当前账号密码"), "WrongThenFixed@123");
    await submitForm(root);
    expect(allText(root)).toContain("当前密码不正确");

    // Background 401 upgrades idle lock -> session_expired while dialog stays open
    state.mode = "session_expired";
    await nextTick();

    expect(allText(root)).not.toContain("当前密码不正确");
    expect(findInput(root, "请输入当前账号密码").props.modelValue).toBe("WrongThenFixed@123");

    await submitForm(root);
    expect(loginSpy).toHaveBeenCalledWith("13800138000", "WrongThenFixed@123");
    expect(onUnlocked).toHaveBeenCalledTimes(1);
  });

  it("resets 2FA state and password when dialog closes and reopens fresh", async () => {
    const auth = useAuthStore();
    vi.spyOn(auth, "login").mockRejectedValue(
      new TwoFactorChallengeError("challenge-stale", "138****8000", 60)
    );

    const state = Vue.reactive({
      visible: true,
      mode: "session_expired" as "idle" | "manual" | "session_expired",
      userName: "张会计",
      userPhone: "13800138000"
    });
    const root = createNode("root");
    const Host = defineComponent({
      setup() {
        return () => h(JgIdleLockDialog, state);
      }
    });
    const app = renderer.createApp(Host);
    for (const [name, tag] of [
      ["TDialog", "dialog"],
      ["TInput", "input"],
      ["TButton", "button"],
      ["TAlert", "alert"]
    ]) {
      app.component(
        name,
        defineComponent({
          inheritAttrs: false,
          setup: (_p, { attrs, slots }) => () => h(tag, attrs, slots.default?.())
        })
      );
    }
    app.mount(root);
    cleanup.push(() => app.unmount());

    setInput(findInput(root, "请输入当前账号密码"), "ValidPass@123");
    await submitForm(root);
    expect(allText(root)).toContain("短信验证码");

    // Closing then reopening fresh resets to a clean password form
    state.visible = false;
    await nextTick();
    state.visible = true;
    await nextTick();

    expect(allText(root)).not.toContain("短信验证码");
    const pwdInput = findInput(root, "请输入当前账号密码");
    expect(pwdInput.props.modelValue).toBe("");
  });

  it("uses destroy-on-close, guards IME Enter, stays in place on 401 sessionExpired upgrade, and states honest reload copy", async () => {
    const auth = useAuthStore();
    auth.$patch({
      accessToken: "stale-access",
      refreshToken: "stale-refresh",
      cookieMode: false,
      sessionExpired: false
    });
    const verifySpy = vi.spyOn(auth, "verifyUnlockPassword").mockImplementation(async () => {
      auth.markSessionExpired();
      throw new AuthRequestError("登录状态已过期，请重新验证密码后继续", 401);
    });

    const onUnlocked = vi.fn();
    const onLogout = vi.fn();
    const root = mountDialog({
      visible: true,
      mode: "manual",
      userName: "张会计",
      userPhone: "13800138000",
      onUnlocked,
      onLogout
    });

    const dialog = walk(root).find((node) => node.tag === "dialog")!;
    expect(dialog.props.destroyOnClose ?? dialog.props["destroy-on-close"]).toBe(true);
    expect(allText(root)).toContain("重新加载当前页面");
    expect(allText(root)).not.toContain("保留未保存表单");

    const pwdInput = findInput(root, "请输入当前账号密码");
    setInput(pwdInput, "ValidPass@123");

    // IME enter events (isComposing / keyCode=229 / post-compositionend) MUST NOT submit
    const preventDefault = vi.fn();
    (pwdInput.props.onEnter as (v: string, ctx: { e: Partial<KeyboardEvent> }) => void)(
      "ValidPass@123",
      { e: { key: "Enter", isComposing: true, keyCode: 13, preventDefault } }
    );
    (pwdInput.props.onEnter as (v: string, ctx: { e: Partial<KeyboardEvent> }) => void)(
      "ValidPass@123",
      { e: { key: "Enter", isComposing: false, keyCode: 229, preventDefault } }
    );
    (pwdInput.props.onCompositionstart as () => void)();
    (pwdInput.props.onCompositionend as () => void)();
    await submitForm(root);
    expect(verifySpy).not.toHaveBeenCalled();

    // Wait past IME grace window and submit -> 401 marks sessionExpired without double-kicking logout
    await new Promise((resolve) => setTimeout(resolve, 60));
    await submitForm(root);
    expect(verifySpy).toHaveBeenCalledTimes(1);
    expect(auth.sessionExpired).toBe(true);
    expect(onLogout).not.toHaveBeenCalled();
    expect(onUnlocked).not.toHaveBeenCalled();
  });
});
