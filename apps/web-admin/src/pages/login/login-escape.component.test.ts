/* eslint-disable vue/one-component-per-file */
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearApplicationSession,
  fetchAccountOptions,
  loginApplication,
  recoverWithCode,
  resetPasswordWithSms,
  saveApplicationSession
} from "../../api/employee-onboarding.api";
import * as errorMessageModule from "../../api/error-message";
import * as authStoreModule from "../../auth/auth.store";
import * as newTabNavigationModule from "../../lib/new-tab-navigation";

const onboardingApiModule = {
  clearApplicationSession,
  fetchAccountOptions,
  loginApplication,
  recoverWithCode,
  resetPasswordWithSms,
  saveApplicationSession
};

const { TwoFactorChallengeError, useAuthStore } = authStoreModule;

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
  insert: (child, parent, anchor) => {
    child.parent = parent;
    if (anchor) {
      const idx = parent.children.indexOf(anchor);
      if (idx >= 0) {
        parent.children.splice(idx, 0, child);
        return;
      }
    }
    parent.children.push(child);
  },
  remove: (child) => {
    if (child?.parent) {
      child.parent.children = child.parent.children.filter((item) => item !== child);
      child.parent = null;
    }
  },
  setText: (target, text) => {
    target.text = text;
  },
  setElementText: (target, text) => {
    target.text = text;
  },
  parentNode: (target) => target.parent,
  nextSibling: (node) => {
    if (!node.parent) return null;
    const idx = node.parent.children.indexOf(node);
    return idx >= 0 && idx + 1 < node.parent.children.length
      ? node.parent.children[idx + 1]
      : null;
  },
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

const passthrough = (tag = "div") =>
  defineComponent({
    inheritAttrs: false,
    setup(_props, { attrs, slots }) {
      return () => h(tag, attrs, slots.default?.());
    }
  });

const routerReplaceSpy = vi.fn(async () => undefined);
let mockRouteQuery: Record<string, unknown> = {};

const LoginPage = compileClientSfc("./LoginPage.vue", {
  "vue-router": {
    useRoute: () => ({ query: mockRouteQuery }),
    useRouter: () => ({ replace: routerReplaceSpy })
  },
  "../../auth/auth.store": authStoreModule,
  "../../api/employee-onboarding.api": onboardingApiModule,
  "../../api/error-message": errorMessageModule,
  "../../lib/new-tab-navigation": newTabNavigationModule,
  "./AuthPageShell.vue": { default: passthrough("auth-shell") }
});

const ChangePasswordPage = compileClientSfc("./ChangePasswordPage.vue", {
  "vue-router": {
    useRoute: () => ({ query: mockRouteQuery }),
    useRouter: () => ({ replace: routerReplaceSpy })
  },
  "../../auth/auth.store": authStoreModule,
  "../../api/error-message": errorMessageModule,
  "../../lib/new-tab-navigation": newTabNavigationModule,
  "./AuthPageShell.vue": { default: passthrough("auth-shell") }
});

const ForgotPasswordPage = compileClientSfc("./ForgotPasswordPage.vue", {
  "vue-router": {
    useRouter: () => ({ replace: routerReplaceSpy })
  },
  "../../api/employee-onboarding.api": onboardingApiModule,
  "../../api/error-message": errorMessageModule,
  "../../auth/auth.store": authStoreModule,
  "./AuthPageShell.vue": { default: passthrough("auth-shell") },
  "../../components/SmsCodeField.vue": { default: passthrough("sms-field") }
});

const cleanup: Array<() => void> = [];

function mountPage(component: Vue.Component) {
  const root = createNode("root");
  const app = renderer.createApp(component);
  for (const [name, tag] of [
    ["TInput", "input"],
    ["TButton", "button"],
    ["TAlert", "alert"],
    ["RouterLink", "router-link"]
  ]) {
    app.component(name, passthrough(tag));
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
    .map((node) => `${node.text}${String(node.props.message ?? "")}`)
    .join(" ");
}

function findInput(root: StubNode, placeholder: string): StubNode {
  const target = walk(root).find((node) => node.tag === "input" && node.props.placeholder === placeholder);
  if (!target) throw new Error(`Input "${placeholder}" not found`);
  return target;
}

function setInput(node: StubNode, value: string) {
  (node.props["onUpdate:modelValue"] as (val: string) => void)(value);
}

async function flush() {
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
}

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    getItem: (key) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
    clear: () => map.clear(),
    key: (index) => Array.from(map.keys())[index] ?? null
  };
}

describe("Chairman 2FA emergency escape UI (LoginPage & ForgotPasswordPage)", () => {
  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
    globalThis.localStorage = memoryStorage();
    globalThis.sessionStorage = memoryStorage();
    routerReplaceSpy.mockClear();
    mockRouteQuery = {};
  });

  afterEach(() => {
    cleanup.splice(0).forEach((fn) => fn());
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows /forgot-password emergency escape link in LoginPage both during 2FA screen and when SMS 2FA fails", async () => {
    const auth = useAuthStore();
    const loginSpy = vi
      .spyOn(auth, "login")
      .mockRejectedValueOnce(new Error("短信网关发送失败，当前短信验证不可用"))
      .mockRejectedValueOnce(new TwoFactorChallengeError("chg-1", "138****8000", 60));

    const root = mountPage(LoginPage);
    setInput(findInput(root, "请输入手机号"), "13800138000");
    setInput(findInput(root, "请输入密码"), "ChairPass@2026");

    const form = walk(root).find((node) => node.tag === "form")!;
    (form.props.onSubmit as (e: { preventDefault(): void }) => void)({ preventDefault() {} });
    await flush();

    // When SMS 2FA fails during login, show contextual escape link to /forgot-password
    expect(allText(root)).toContain("短信网关发送失败");
    const escapeLinksAfterError = walk(root).filter(
      (node) => node.tag === "router-link" && node.props.to === "/forgot-password"
    );
    expect(escapeLinksAfterError.some((node) => allText(node).includes("恢复码紧急找回密码"))).toBe(true);

    // When 2FA challenge screen is active, also keep clear escape link to /forgot-password
    (walk(root).find((node) => node.tag === "form")!.props.onSubmit as (e: { preventDefault(): void }) => void)({
      preventDefault() {}
    });
    await flush();

    expect(loginSpy).toHaveBeenCalledTimes(2);
    expect(allText(root)).toContain("138****8000");
    const escapeLinksIn2fa = walk(root).filter(
      (node) => node.tag === "router-link" && node.props.to === "/forgot-password"
    );
    expect(escapeLinksIn2fa.some((node) => allText(node).includes("恢复码紧急找回密码"))).toBe(true);
  });

  it("allows chairman to recover password via recovery code and log in directly via emergencyEscapeToken without SMS", async () => {
    const auth = useAuthStore();
    const authLoginSpy = vi.spyOn(auth, "login").mockResolvedValue({
      id: "chair-1",
      name: "杨董事长",
      phone: "13800138000",
      mustChangePassword: false,
      roleKeys: ["chairman"],
      globalRoleKeys: ["chairman"]
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("/account-security/options")) {
          return new Response(
            JSON.stringify({
              smsEnabled: false,
              canRegister: false,
              canLoginApplication: false,
              canUseRecoveryCode: true
            }),
            { status: 200 }
          );
        }
        if (String(url).includes("/account-security/recover")) {
          return new Response(
            JSON.stringify({ ok: true, emergencyEscapeToken: "escape-jwt-one-time" }),
            { status: 200 }
          );
        }
        return new Response("{}", { status: 404 });
      }) as never
    );

    const root = mountPage(ForgotPasswordPage);
    await flush();

    // Switch to chairman recovery code mode
    const toggleBtn = walk(root).find(
      (node) => node.tag === "button" && allText(node).includes("使用董事长恢复码")
    )!;
    (toggleBtn.props.onClick as () => void)();
    await flush();

    setInput(findInput(root, "请输入本人手机号"), "13800138000");
    setInput(findInput(root, "请输入本人保管的恢复码"), "RECOVER-CODE-ABCD");
    setInput(findInput(root, "请设置至少8位密码"), "NewChairPass@2026");
    setInput(findInput(root, "请再输入一次密码"), "NewChairPass@2026");

    const form = walk(root).find((node) => node.tag === "form")!;
    (form.props.onSubmit as (e: { preventDefault(): void }) => void)({ preventDefault() {} });
    await flush();

    expect(allText(root)).toContain("新密码已保存");
    const escapeLoginBtn = walk(root).find(
      (node) =>
        node.tag === "button" &&
        allText(node).includes("立即免短信紧急登录（5 分钟内一次性有效）")
    );
    expect(escapeLoginBtn).toBeDefined();

    // Click emergency escape login -> calls auth.login with emergencyEscapeToken & goes to /首页
    (escapeLoginBtn!.props.onClick as () => void)();
    await flush();

    expect(authLoginSpy).toHaveBeenCalledWith(
      "13800138000",
      "NewChairPass@2026",
      "escape-jwt-one-time"
    );
    expect(routerReplaceSpy).toHaveBeenCalledWith("/首页");
    // Button is cleared once emergency login finishes and memory state is wiped
    expect(
      walk(root).find(
        (node) =>
          node.tag === "button" &&
          allText(node).includes("立即免短信紧急登录（5 分钟内一次性有效）")
      )
    ).toBeUndefined();
  });

  it("blocks open-redirect query payloads on LoginPage and ChangePasswordPage while preserving safe internal targets", async () => {
    const auth = useAuthStore();
    vi.spyOn(auth, "login").mockResolvedValue({
      id: "u1",
      name: "张三",
      phone: "13800138001",
      mustChangePassword: false,
      roleKeys: ["employee"],
      globalRoleKeys: ["employee"]
    });
    vi.spyOn(auth, "changePassword").mockResolvedValue(undefined);

    for (const unsafeTarget of [
      "//evil.com",
      "/\\evil.com",
      "/\t/evil.com",
      "https://evil.com/phish",
      "javascript:alert(1)"
    ]) {
      mockRouteQuery = { redirect: unsafeTarget };
      routerReplaceSpy.mockClear();

      const loginRoot = mountPage(LoginPage);
      setInput(findInput(loginRoot, "请输入手机号"), "13800138001");
      setInput(findInput(loginRoot, "请输入密码"), "Pass@2026");
      (walk(loginRoot).find((node) => node.tag === "form")!.props.onSubmit as (e: { preventDefault(): void }) => void)({
        preventDefault() {}
      });
      await flush();
      expect(routerReplaceSpy).toHaveBeenCalledWith("/首页");

      routerReplaceSpy.mockClear();
      const changeRoot = mountPage(ChangePasswordPage);
      setInput(findInput(changeRoot, "请输入你的真实姓名"), "张三");
      setInput(findInput(changeRoot, "请输入当前密码"), "Old@2026");
      setInput(findInput(changeRoot, "至少 8 位"), "NewPass@2026");
      setInput(findInput(changeRoot, "请再次输入新密码"), "NewPass@2026");
      (walk(changeRoot).find((node) => node.tag === "form")!.props.onSubmit as (e: { preventDefault(): void }) => void)({
        preventDefault() {}
      });
      await flush();
      expect(routerReplaceSpy).toHaveBeenCalledWith("/首页");
    }

    // Safe internal target survives both LoginPage and ChangePasswordPage
    mockRouteQuery = { redirect: "/合同工作台/HT-1?tab=bill" };
    routerReplaceSpy.mockClear();
    const safeLoginRoot = mountPage(LoginPage);
    setInput(findInput(safeLoginRoot, "请输入手机号"), "13800138001");
    setInput(findInput(safeLoginRoot, "请输入密码"), "Pass@2026");
    (walk(safeLoginRoot).find((node) => node.tag === "form")!.props.onSubmit as (e: { preventDefault(): void }) => void)({
      preventDefault() {}
    });
    await flush();
    expect(routerReplaceSpy).toHaveBeenCalledWith("/合同工作台/HT-1?tab=bill");

    routerReplaceSpy.mockClear();
    const safeChangeRoot = mountPage(ChangePasswordPage);
    setInput(findInput(safeChangeRoot, "请输入你的真实姓名"), "张三");
    setInput(findInput(safeChangeRoot, "请输入当前密码"), "Old@2026");
    setInput(findInput(safeChangeRoot, "至少 8 位"), "NewPass@2026");
    setInput(findInput(safeChangeRoot, "请再次输入新密码"), "NewPass@2026");
    (walk(safeChangeRoot).find((node) => node.tag === "form")!.props.onSubmit as (e: { preventDefault(): void }) => void)({
      preventDefault() {}
    });
    await flush();
    expect(routerReplaceSpy).toHaveBeenCalledWith("/合同工作台/HT-1?tab=bill");
  });

  it("ignores rapid duplicate LoginPage submissions while a login request is in flight (P0-21)", async () => {
    const auth = useAuthStore();
    let resolveLogin!: (value: {
      id: string;
      name: string;
      phone: string;
      mustChangePassword: boolean;
      roleKeys: ["employee"];
      globalRoleKeys: ["employee"];
    }) => void;
    const loginSpy = vi.spyOn(auth, "login").mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveLogin = resolve;
        })
    );

    const root = mountPage(LoginPage);
    setInput(findInput(root, "请输入手机号"), "13800138001");
    setInput(findInput(root, "请输入密码"), "Pass@2026");

    const form = walk(root).find((node) => node.tag === "form")!;
    const submit = form.props.onSubmit as (e: { preventDefault(): void }) => void;
    submit({ preventDefault() {} });
    submit({ preventDefault() {} });
    submit({ preventDefault() {} });
    await nextTick();

    expect(loginSpy).toHaveBeenCalledTimes(1);

    resolveLogin({
      id: "u1",
      name: "张三",
      phone: "13800138001",
      mustChangePassword: false,
      roleKeys: ["employee"],
      globalRoleKeys: ["employee"]
    });
    await flush();
    expect(routerReplaceSpy).toHaveBeenCalledWith("/首页");
  });

  it("blocks empty or whitespace-only LoginPage submissions before calling auth.login or fetch", async () => {
    const auth = useAuthStore();
    const loginSpy = vi.spyOn(auth, "login");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy as never);

    const root = mountPage(LoginPage);
    const submitForm = async () => {
      const form = walk(root).find((node) => node.tag === "form")!;
      (form.props.onSubmit as (e: { preventDefault(): void }) => void)({ preventDefault() {} });
      await flush();
    };

    // 1. Both empty
    await submitForm();
    expect(allText(root)).toContain("请输入手机号和密码");
    expect(loginSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();

    // 2. Whitespace-only phone with non-empty password
    setInput(findInput(root, "请输入手机号"), "   ");
    setInput(findInput(root, "请输入密码"), "Pass@2026");
    await submitForm();
    expect(allText(root)).toContain("请输入手机号");
    expect(loginSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();

    // 3. Valid phone with whitespace-only password
    setInput(findInput(root, "请输入手机号"), "13800138001");
    setInput(findInput(root, "请输入密码"), "   ");
    await submitForm();
    expect(allText(root)).toContain("请输入密码");
    expect(loginSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("preserves original 401 login error when onboarding application lookup also fails", async () => {
    const auth = useAuthStore();
    vi.spyOn(auth, "login").mockRejectedValueOnce(
      new authStoreModule.AuthRequestError("手机号或密码错误", 401)
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ message: "无法查询入职申请" }), { status: 400 })) as never
    );

    const root = mountPage(LoginPage);
    setInput(findInput(root, "请输入手机号"), "13800138001");
    setInput(findInput(root, "请输入密码"), "WrongPass@2026");

    const form = walk(root).find((node) => node.tag === "form")!;
    (form.props.onSubmit as (e: { preventDefault(): void }) => void)({ preventDefault() {} });
    await flush();

    expect(allText(root)).toContain("手机号或密码错误");
    expect(allText(root)).not.toContain("无法查询入职申请");
  });
});
