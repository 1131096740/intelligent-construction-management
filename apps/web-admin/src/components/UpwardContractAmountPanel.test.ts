/* eslint-disable vue/one-component-per-file */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as sharedDomain from "@jiangkong/shared-domain";
import * as errorMessage from "../api/error-message";
import * as money from "../lib/money";
import * as dateDisplay from "../lib/date-display";
import * as contractPricingMode from "../lib/contract-pricing-mode";
import type { UpwardAmountData } from "../api/upward-contract-amount.api";

const srcRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

interface TestNode {
  tag: string;
  text: string;
  props: Record<string, unknown>;
  children: TestNode[];
  parent: TestNode | null;
}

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

function collectText(node: TestNode): string {
  return [node.text, ...node.children.map(collectText)].filter(Boolean).join(" ");
}

function findNodes(node: TestNode, predicate: (item: TestNode) => boolean): TestNode[] {
  const hits = predicate(node) ? [node] : [];
  for (const child of node.children) hits.push(...findNodes(child, predicate));
  return hits;
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

function compileUpwardContractAmountPanel(api: {
  fetchUpwardAmounts: () => Promise<UpwardAmountData>;
  decideUpwardAmount: (...args: unknown[]) => Promise<unknown>;
}): Vue.Component {
  const source = fs.readFileSync(path.join(srcRoot, "components/UpwardContractAmountPanel.vue"), "utf8");
  const { descriptor } = parse(source, { filename: "UpwardContractAmountPanel.vue" });
  const script = compileScript(descriptor, {
    id: "UpwardContractAmountPanel.vue",
    inlineTemplate: true
  });
  const compiled = ts.transpileModule(script.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;

  const exports = {} as { default: Vue.Component };
  new Function("require", "exports", compiled)((name: string) => {
    if (name === "vue") return Vue;
    if (name === "@jiangkong/shared-domain") return sharedDomain;
    if (name === "../auth/auth.store") return { useAuthStore: () => ({ user: { id: "u-dir" } }) };
    if (name === "./DutySmsStatusPanel.vue") return { default: defineComponent({ render: () => null }) };
    if (name === "./approval/ApprovalDocumentDownload.vue") return { default: defineComponent({ render: () => null }) };
    if (name === "./ApprovalWithdrawDialog.vue") return { default: defineComponent({ render: () => null }) };
    if (name === "./JgFullscreenActionPage.vue") {
      return {
        default: defineComponent({
          name: "JgFullscreenActionPage",
          props: {
            visible: { type: Boolean, default: false },
            title: { type: String, default: "" }
          },
          setup(props, { slots }) {
            return () =>
              props.visible ? h("JgFullscreenActionPage", { title: props.title }, slots.default?.()) : null;
          }
        })
      };
    }
    if (name === "../app/work-item-sync") return { broadcastWorkItemsMutated: vi.fn() };
    if (name === "../api/upward-contract-amount.api") {
      return {
        fetchUpwardAmounts: api.fetchUpwardAmounts,
        decideUpwardAmount: api.decideUpwardAmount,
        prepareUpwardAmount: vi.fn(),
        updateUpwardAmountDraft: vi.fn(),
        resubmitUpwardAmountDraft: vi.fn(),
        abandonUpwardAmountDraft: vi.fn(),
        withdrawUpwardAmount: vi.fn()
      };
    }
    if (name === "../api/core-flow-read.api") return { uploadPrivateFile: vi.fn() };
    if (name === "../api/error-message") return errorMessage;
    if (name === "../lib/money") return money;
    if (name === "../lib/date-display") return dateDisplay;
    if (name === "../lib/contract-pricing-mode") return contractPricingMode;
    throw new Error(`Unexpected dependency: ${name}`);
  }, exports);

  return exports.default;
}

describe("UpwardContractAmountPanel decision review summary", () => {
  const fetchUpwardAmounts = vi.fn<() => Promise<UpwardAmountData>>();
  const decideUpwardAmount = vi.fn();

  beforeEach(() => {
    fetchUpwardAmounts.mockReset();
    decideUpwardAmount.mockReset();
    fetchUpwardAmounts.mockResolvedValue({
      canPrepare: false,
      canReview: true,
      contracts: [
        { id: "c-up-1", label: "锦江二期总包施工合同（HT-UP-001）" }
      ],
      revisions: [
        {
          id: "rev-1",
          contractId: "c-up-1",
          amountNature: "fixed",
          amountCents: "128000000",
          effectiveAt: "2026-12-20T00:00:00.000Z",
          reason: "设计变更增加地下室支护工程量",
          status: "pending_confirm",
          canConfirm: true,
          canWithdraw: false,
          canEditDraft: false,
          canResubmit: false,
          canAbandon: false,
          confirmedAt: null
        }
      ]
    } as unknown as UpwardAmountData);
  });

  it("displays action-specific title and read-only revision summary above password input for confirm and return", async () => {
    const Panel = compileUpwardContractAmountPanel({ fetchUpwardAmounts, decideUpwardAmount });
    const root = makeNode("root");
    const app = renderer.createApp(Panel, { projectId: "proj-1" });

    const PassStub = (name: string) => defineComponent({
      name,
      props: ["title", "message", "label", "visible", "theme", "variant", "loading", "disabled", "modelValue"],
      emits: ["click", "update:visible", "update:modelValue", "confirm"],
      setup(props, { slots, emit }) {
        return () =>
          h(
            name,
            {
              ...props,
              onClick: () => emit("click")
            },
            [
              props.title ? h("span", { class: "stub-title" }, String(props.title)) : null,
              props.label ? h("span", { class: "stub-label" }, String(props.label)) : null,
              props.message ? h("span", { class: "stub-message" }, String(props.message)) : null,
              slots.default?.()
            ]
          );
      }
    });

    for (const name of [
      "TAlert",
      "TButton",
      "TForm",
      "TFormItem",
      "TInput",
      "TSelect",
      "TTextarea",
      "TDatePicker",
      "TPopconfirm",
      "TDescriptions",
      "TDescriptionsItem"
    ]) {
      app.component(name, PassStub(name));
    }

    app.mount(root);
    await flush();

    const confirmTrigger = findNodes(
      root,
      (node) => node.tag === "TButton" && collectText(node).includes("核对确认")
    )[0];
    expect(confirmTrigger).toBeDefined();
    (confirmTrigger.props.onClick as () => void)();
    await flush();

    const confirmPage = findNodes(root, (node) => node.tag === "JgFullscreenActionPage")[0];
    expect(confirmPage).toBeDefined();
    expect(confirmPage.props.title).toBe("对上合同金额修订 · 确认修订");
    const confirmText = collectText(confirmPage);
    expect(confirmText).toContain("合同名称");
    expect(confirmText).toContain("锦江二期总包施工合同（HT-UP-001）");
    expect(confirmText).toContain("修订金额");
    expect(confirmText).toContain("1,280,000.00 元");
    expect(confirmText).toContain("生效日期");
    expect(confirmText).toContain("2026-12-20");
    expect(confirmText).toContain("修订原因");
    expect(confirmText).toContain("设计变更增加地下室支护工程量");
    expect(confirmText).toContain("当前登录密码");
    expect(confirmText).toContain("确认修订");
    expect(confirmText.indexOf("设计变更增加地下室支护工程量")).toBeLessThan(
      confirmText.lastIndexOf("当前登录密码")
    );

    const returnTrigger = findNodes(
      root,
      (node) => node.tag === "TButton" && collectText(node).includes("退回补充")
    )[0];
    expect(returnTrigger).toBeDefined();
    (returnTrigger.props.onClick as () => void)();
    await flush();

    const returnPage = findNodes(root, (node) => node.tag === "JgFullscreenActionPage")[0];
    expect(returnPage).toBeDefined();
    expect(returnPage.props.title).toBe("对上合同金额修订 · 退回补充");
    const returnText = collectText(returnPage);
    expect(returnText).toContain("锦江二期总包施工合同（HT-UP-001）");
    expect(returnText).toContain("设计变更增加地下室支护工程量");
    expect(returnText).toContain("当前登录密码");
    expect(returnText).toContain("退回补充");
    app.unmount();
  });
});
