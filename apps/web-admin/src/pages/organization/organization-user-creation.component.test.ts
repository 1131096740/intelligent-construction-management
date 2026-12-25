/* eslint-disable vue/one-component-per-file */
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import * as sharedDomain from "@jiangkong/shared-domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../../auth/auth.store";
import * as errorMessageModule from "../../api/error-message";
import {
  createOrganizationUser,
  DUAL_SCOPE_ORGANIZATION_ROLE_KEYS,
  fetchOrganizationManagementCapabilities,
  GLOBAL_ORGANIZATION_ROLE_KEYS
} from "../../api/organization.api";
import * as userCreationModule from "./organization-user-creation";

const organizationApiModule = {
  createOrganizationUser,
  DUAL_SCOPE_ORGANIZATION_ROLE_KEYS,
  fetchOrganizationManagementCapabilities,
  GLOBAL_ORGANIZATION_ROLE_KEYS
};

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
      return () => h(tag, attrs, [slots.default?.(), slots.operation?.(), slots.footer?.()]);
    }
  });

const OrganizationUserCreationDrawer = compileClientSfc(
  "./components/OrganizationUserCreationDrawer.vue",
  {
    "../../../api/error-message": errorMessageModule,
    "@jiangkong/shared-domain": sharedDomain,
    "../../../components/BusinessEntryForm.vue": {
      default: defineComponent({
        props: { modelValue: Object },
        emits: ["update:modelValue"],
        setup(_props, { emit }) {
          return () =>
            h("entry-form-stub", {
              "onUpdate:modelValue": (val: unknown) => emit("update:modelValue", val)
            });
        }
      })
    },
    "../../../components/JgSlideDrawer.vue": { default: passthrough("slide-drawer") },
    "../../../api/organization.api": organizationApiModule,
    "../organization-user-creation": userCreationModule
  }
);

const cleanup: Array<() => void> = [];

function mountDrawer(props: Record<string, unknown>) {
  const root = createNode("root");
  const app = renderer.createApp(OrganizationUserCreationDrawer, props);
  for (const [name, tag] of [
    ["TAlert", "alert"],
    ["TForm", "form"],
    ["TFormItem", "form-item"],
    ["TInput", "input"],
    ["TButton", "button"]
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
    .map((node) => `${node.text}${String(node.props.title ?? "")}${String(node.props.label ?? "")}`)
    .join(" ");
}

async function flush() {
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
}

describe("OrganizationUserCreationDrawer temporaryPassword UI", () => {
  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
    useAuthStore().$patch({
      accessToken: "admin-access-token",
      refreshToken: "admin-refresh-token",
      user: {
        id: "admin-1",
        name: "杨董事长",
        phone: "13800000000",
        mustChangePassword: false,
        roleKeys: ["chairman"],
        globalRoleKeys: ["chairman"]
      }
    });
  });

  afterEach(() => {
    cleanup.splice(0).forEach((fn) => fn());
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("displays one-time read-only temporaryPassword with 24h warning before closing, and never mentions unified password", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("management-capabilities")) {
          return new Response(JSON.stringify({ canCreateUser: true }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            id: "u-new-1",
            name: "待本人确认",
            phone: "13900001234",
            departmentId: "dept-1",
            isActive: true,
            mustChangePassword: true,
            temporaryPassword: "Rand#8xK2pL9wQ5v",
            temporaryPasswordExpiresAt: "2026-12-14T12:00:00.000Z"
          }),
          { status: 200 }
        );
      }) as never
    );

    const onCreated = vi.fn();
    const onClose = vi.fn();
    const root = mountDrawer({
      visible: true,
      departmentOptions: [{ label: "综合部", value: "dept-1" }],
      roleOptions: [{ label: "合同专员", value: "contract_staff" }],
      projectOptions: [],
      onCreated,
      onClose
    });

    expect(allText(root)).not.toContain("公司统一初始密码");

    // Fill entry form (role change resets scope on next tick, then select global scope) and administrator password
    const entryForm = walk(root).find((node) => node.tag === "entry-form-stub")!;
    (entryForm.props["onUpdate:modelValue"] as (val: unknown) => void)({
      sceneKey: "organization_user",
      values: {
        phone: "13900001234",
        departmentId: "dept-1",
        initialRoleKey: "contract_staff",
        initialRoleScope: "",
        projectId: ""
      }
    });
    await flush();
    (entryForm.props["onUpdate:modelValue"] as (val: unknown) => void)({
      sceneKey: "organization_user",
      values: {
        phone: "13900001234",
        departmentId: "dept-1",
        initialRoleKey: "contract_staff",
        initialRoleScope: "global",
        projectId: ""
      }
    });
    await flush();
    const pwdInput = walk(root).find(
      (node) => node.tag === "input" && node.props.placeholder === "请验证管理员当前密码"
    )!;
    (pwdInput.props["onUpdate:modelValue"] as (val: string) => void)("AdminPass@2026");

    const submitBtn = walk(root).find(
      (node) => node.tag === "button" && allText(node).includes("创建人员和账号")
    )!;
    (submitBtn.props.onClick as () => void)();
    await flush();

    // Drawer must stay open to display the one-time password
    expect(onCreated).not.toHaveBeenCalled();
    expect(allText(root)).toContain("24 小时内有效");
    expect(allText(root)).toContain("仅展示这一次");
    expect(allText(root)).toContain("首次登录必须修改");

    const readonlyInput = walk(root).find(
      (node) =>
        node.tag === "input" &&
        (node.props.modelValue ?? node.props["model-value"]) === "Rand#8xK2pL9wQ5v"
    );
    expect(readonlyInput).toBeDefined();
    expect(readonlyInput!.props.readonly).not.toBeUndefined();

    // Acknowledge closes drawer and emits created
    const ackBtn = walk(root).find(
      (node) => node.tag === "button" && allText(node).includes("我已知晓，关闭")
    )!;
    (ackBtn.props.onClick as () => void)();
    await flush();

    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it("remains compatible when backend omits temporaryPassword and shows completion notice", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("management-capabilities")) {
          return new Response(JSON.stringify({ canCreateUser: true }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            id: "u-new-2",
            name: "待本人确认",
            phone: "13900005678",
            departmentId: "dept-1",
            isActive: true,
            mustChangePassword: true
          }),
          { status: 200 }
        );
      }) as never
    );

    const onCreated = vi.fn();
    const root = mountDrawer({
      visible: true,
      departmentOptions: [{ label: "综合部", value: "dept-1" }],
      roleOptions: [{ label: "合同专员", value: "contract_staff" }],
      projectOptions: [],
      onCreated
    });

    const entryForm = walk(root).find((node) => node.tag === "entry-form-stub")!;
    (entryForm.props["onUpdate:modelValue"] as (val: unknown) => void)({
      sceneKey: "organization_user",
      values: {
        phone: "13900005678",
        departmentId: "dept-1",
        initialRoleKey: "contract_staff",
        initialRoleScope: "",
        projectId: ""
      }
    });
    await flush();
    (entryForm.props["onUpdate:modelValue"] as (val: unknown) => void)({
      sceneKey: "organization_user",
      values: {
        phone: "13900005678",
        departmentId: "dept-1",
        initialRoleKey: "contract_staff",
        initialRoleScope: "global",
        projectId: ""
      }
    });
    await flush();
    const pwdInput = walk(root).find(
      (node) => node.tag === "input" && node.props.placeholder === "请验证管理员当前密码"
    )!;
    (pwdInput.props["onUpdate:modelValue"] as (val: string) => void)("AdminPass@2026");

    const submitBtn = walk(root).find(
      (node) => node.tag === "button" && allText(node).includes("创建人员和账号")
    )!;
    (submitBtn.props.onClick as () => void)();
    await flush();

    expect(allText(root)).toContain("人员和账号已创建成功");
    expect(walk(root).filter((node) => node.tag === "input")).toHaveLength(0);

    const closeBtn = walk(root).find(
      (node) => node.tag === "button" && allText(node).includes("完成并关闭")
    )!;
    (closeBtn.props.onClick as () => void)();
    await flush();
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it("shows one-step department creation guidance and disables submit when zero departments exist", async () => {
    const onCreateDepartment = vi.fn();
    const root = mountDrawer({
      visible: true,
      departmentOptions: [],
      roleOptions: [{ label: "合同专员", value: "contract_staff" }],
      projectOptions: [],
      canManageDepartments: true,
      onCreateDepartment
    });

    expect(allText(root)).toContain("当前暂无可用部门，暂时无法创建人员");
    const submitBtn = walk(root).find(
      (node) => node.tag === "button" && allText(node).includes("创建人员和账号")
    )!;
    expect(submitBtn.props.disabled).toBe(true);

    const createDeptBtn = walk(root).find(
      (node) => node.tag === "button" && allText(node).includes("立即新建部门")
    )!;
    (createDeptBtn.props.onClick as () => void)();
    await flush();
    expect(onCreateDepartment).toHaveBeenCalledTimes(1);
  });
});
