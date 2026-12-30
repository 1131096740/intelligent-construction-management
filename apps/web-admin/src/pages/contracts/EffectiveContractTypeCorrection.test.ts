/* eslint-disable vue/one-component-per-file */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick, ref, ssrContextKey } from "vue";
import { compileScript, compileTemplate, parse } from "vue/compiler-sfc";
import ts from "typescript";
import {
  SENSITIVE_ACTION_ERROR_CODES,
  type ContractEffectiveTypeCorrectionContextReadModel
} from "@jiangkong/shared-domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CoreFlowApiError } from "../../api/core-flow-http.helpers";

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  toastSuccess: vi.fn()
}));

vi.mock("../../api/api-fetch", () => ({
  apiFetch: mocks.apiFetch
}));

vi.mock("../../lib/feedback-toast", () => ({
  toastSuccess: mocks.toastSuccess
}));

import { correctEffectiveContractType } from "../../api/contract-detail.api";
import JgActionButton from "../../components/JgActionButton.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import EffectiveContractTypeCorrection from "./EffectiveContractTypeCorrection.vue";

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
  JgActionButton as unknown as Record<string, unknown>,
  new URL("../../components/JgActionButton.vue", import.meta.url)
);
attachClientRender(
  JgStatusTag as unknown as Record<string, unknown>,
  new URL("../../components/JgStatusTag.vue", import.meta.url)
);
attachClientRender(
  SensitiveActionDialog as unknown as Record<string, unknown>,
  new URL("../../components/SensitiveActionDialog.vue", import.meta.url)
);
attachClientRender(
  EffectiveContractTypeCorrection as unknown as Record<string, unknown>,
  new URL("./EffectiveContractTypeCorrection.vue", import.meta.url)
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
  insert: (child, parent, anchor) => {
    if (child.parent) {
      child.parent.children = child.parent.children.filter((item) => item !== child);
    }
    child.parent = parent;
    const index = anchor ? parent.children.indexOf(anchor) : -1;
    if (index >= 0) {
      parent.children.splice(index, 0, child);
    } else {
      parent.children.push(child);
    }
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
  nextSibling: (target) => {
    const siblings = target.parent?.children ?? [];
    const index = siblings.indexOf(target);
    return index >= 0 ? (siblings[index + 1] ?? null) : null;
  },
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
    .map((item) =>
      [item.text, item.props.message, item.props.title, item.props.header, item.props.content]
        .filter(Boolean)
        .join(" ")
    )
    .join(" ");
}

async function flush() {
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
}

function mountCorrection(options: {
  contractId?: string;
  versionId?: string;
  context?: ContractEffectiveTypeCorrectionContextReadModel | null;
  disabled?: boolean;
}) {
  const contractId = ref(options.contractId ?? "contract-001");
  const versionId = ref(options.versionId ?? "ver-001");
  const context = ref<ContractEffectiveTypeCorrectionContextReadModel | null | undefined>(
    options.context
  );
  const disabled = ref(options.disabled ?? false);
  const onCorrected = vi.fn();

  const Host = defineComponent({
    setup() {
      return () =>
        h(EffectiveContractTypeCorrection, {
          contractId: contractId.value,
          versionId: versionId.value,
          context: context.value,
          disabled: disabled.value,
          onCorrected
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
    ["TButton", "t-button-stub"],
    ["TTooltip", "t-tooltip-stub"],
    ["TTag", "t-tag-stub"]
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
  return { root, versionId, context, disabled, onCorrected };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup.splice(0).forEach((fn) => fn());
});

describe("correctEffectiveContractType API wrapper", () => {
  it("POSTs to /contracts/:versionId/type-correction and extracts structured API errors", async () => {
    mocks.apiFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({
        contractVersionId: "ver/001",
        contractTypeKey: "general_direct_payment",
        settlementMode: "direct_payment"
      })
    });

    const result = await correctEffectiveContractType("ver/001", {
      targetContractTypeKey: "general_direct_payment",
      reason: "建档误选口径，实际按合同约定直付",
      confirmationPassword: "Password@2026"
    });

    expect(mocks.apiFetch).toHaveBeenCalledWith("/contracts/ver%2F001/type-correction", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        targetContractTypeKey: "general_direct_payment",
        reason: "建档误选口径，实际按合同约定直付",
        confirmationPassword: "Password@2026"
      })
    });
    expect(result.settlementMode).toBe("direct_payment");

    mocks.apiFetch.mockResolvedValueOnce({
      ok: false,
      status: 400,
      headers: new Headers({ "x-request-id": "REQ-20261230-1" }),
      json: async () => ({
        code: SENSITIVE_ACTION_ERROR_CODES.INVALID_CONFIRMATION_PASSWORD,
        message: "当前密码不正确"
      })
    });

    await expect(
      correctEffectiveContractType("ver-001", {
        targetContractTypeKey: "general_direct_payment",
        reason: "原因说明",
        confirmationPassword: "wrong"
      })
    ).rejects.toMatchObject({
      name: CoreFlowApiError.name,
      status: 400,
      code: SENSITIVE_ACTION_ERROR_CODES.INVALID_CONFIRMATION_PASSWORD,
      message: "当前密码不正确"
    });
  });
});

describe("EffectiveContractTypeCorrection component", () => {
  const toDirectContext: ContractEffectiveTypeCorrectionContextReadModel = {
    canCorrect: true,
    currentContractTypeKey: "other",
    targetContractTypeKey: "general_direct_payment",
    currentSettlementMode: "settlement_required",
    targetSettlementMode: "direct_payment",
    blockedReason: null
  };

  const toSettlementContext: ContractEffectiveTypeCorrectionContextReadModel = {
    canCorrect: true,
    currentContractTypeKey: "general_direct_payment",
    targetContractTypeKey: "other",
    currentSettlementMode: "direct_payment",
    targetSettlementMode: "settlement_required",
    blockedReason: null
  };

  it("renders nothing when context is null or undefined", () => {
    const nullMount = mountCorrection({ context: null });
    expect(allNodes(nullMount.root).filter((n) => n.tag === "t-button-stub")).toHaveLength(0);

    const undefMount = mountCorrection({ context: undefined });
    expect(allNodes(undefMount.root).filter((n) => n.tag === "t-button-stub")).toHaveLength(0);
  });

  it("disables trigger button with tooltip reason when canCorrect is false and does not open dialog", async () => {
    const { root } = mountCorrection({
      context: {
        ...toDirectContext,
        canCorrect: false,
        blockedReason: "该合同已有结算或付款记录，不能再纠偏结算口径"
      }
    });

    const tooltip = allNodes(root).find((n) => n.tag === "t-tooltip-stub");
    expect(tooltip).toBeDefined();
    expect(tooltip?.props.content).toBe("该合同已有结算或付款记录，不能再纠偏结算口径");

    const triggerBtn = allNodes(root).find((n) => n.tag === "t-button-stub");
    expect(triggerBtn?.props.disabled).toBe(true);
    expect(allNodes(root).find((n) => n.tag === "t-dialog-stub")).toBeUndefined();
  });

  it("opens SensitiveActionDialog with comparison card, validates 2-500 char reason + password, and submits cleanly", async () => {
    mocks.apiFetch
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          id: "contract-001",
          contractId: "contract-001",
          contractVersionId: "ver-001",
          typeCorrectionContext: toDirectContext
        })
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          contractId: "contract-001",
          contractVersionId: "ver-001",
          previousContractTypeKey: "other",
          contractTypeKey: "general_direct_payment",
          previousSettlementMode: "settlement_required",
          settlementMode: "direct_payment",
          settlementModeSource: "contract_director",
          settlementModeConfirmedByUserId: "dir-001",
          settlementModeConfirmedAt: "2026-12-30T10:00:00.000Z",
          reason: "建档误选需结算，实为免结算直付服务合同"
        })
      });

    const { root, onCorrected } = mountCorrection({ context: toDirectContext });

    const triggerBtn = allNodes(root).find(
      (n) => n.tag === "t-button-stub" && nodeText(n).includes("纠偏合同结算口径")
    )!;
    expect(triggerBtn.props.disabled).toBe(false);
    (triggerBtn.props.onClick as () => void)();
    await nextTick();

    const dialog = allNodes(root).find((n) => n.tag === "t-dialog-stub")!;
    expect(dialog).toBeDefined();
    expect(dialog.props.attach).toBe("body");

    const text = nodeText(dialog);
    expect(text).toContain("当前口径");
    expect(text).toContain("纠偏后口径");
    expect(text).toContain("需先结算后付款");
    expect(text).toContain("免结算·按合同直付");
    expect(text).toContain("1 岗复核");
    expect(text).toContain("3 岗履约确认");
    expect(text).toContain("原合同编号与已归档签章原件保持不变，本次纠偏全程记入审计日志");

    const confirmBtn = allNodes(dialog).find(
      (n) => n.tag === "t-button-stub" && nodeText(n).includes("确认纠偏口径")
    )!;
    expect(confirmBtn.props.theme).toBe("warning");

    // 1-char reason is blocked by 2-char minimum validation
    const textarea = allNodes(dialog).find((n) => n.tag === "t-textarea-stub")!;
    const passwordInput = allNodes(dialog).find((n) => n.tag === "t-input-stub")!;
    (textarea.props["onUpdate:modelValue"] as (v: string) => void)("错");
    (passwordInput.props["onUpdate:modelValue"] as (v: string) => void)("Secret@2026");
    await nextTick();

    (confirmBtn.props.onClick as () => void)();
    await nextTick();
    expect(mocks.apiFetch).not.toHaveBeenCalled();
    expect(nodeText(dialog)).toContain("操作原因至少需要 2 个字");
    expect(textarea.props.status).toBe("error");

    // Valid reason submits and emits corrected
    (textarea.props["onUpdate:modelValue"] as (v: string) => void)("建档误选需结算，实为免结算直付服务合同");
    await nextTick();
    (confirmBtn.props.onClick as () => void)();
    await flush();

    expect(mocks.apiFetch).toHaveBeenCalledTimes(2);
    expect(mocks.apiFetch).toHaveBeenNthCalledWith(
      1,
      "/contracts/contract-001?versionId=ver-001",
      { headers: { "x-contract-numeric-protocol": "2" } }
    );
    expect(mocks.apiFetch).toHaveBeenNthCalledWith(2, "/contracts/ver-001/type-correction", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        targetContractTypeKey: "general_direct_payment",
        reason: "建档误选需结算，实为免结算直付服务合同",
        confirmationPassword: "Secret@2026"
      })
    });
    expect(mocks.toastSuccess).toHaveBeenCalledWith("合同结算口径已纠偏");
    expect(onCorrected).toHaveBeenCalledTimes(1);
    expect(allNodes(root).find((n) => n.tag === "t-dialog-stub")).toBeUndefined();
  });

  it("supports reverse correction (direct_payment -> other) and surfaces backend password errors inside dialog", async () => {
    mocks.apiFetch
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          id: "contract-001",
          contractId: "contract-001",
          contractVersionId: "ver-001",
          typeCorrectionContext: toSettlementContext
        })
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        headers: new Headers(),
        json: async () => ({
          code: SENSITIVE_ACTION_ERROR_CODES.INVALID_CONFIRMATION_PASSWORD,
          message: "当前密码不正确"
        })
      });

    const { root, versionId, onCorrected } = mountCorrection({ context: toSettlementContext });
    const triggerBtn = allNodes(root).find(
      (n) => n.tag === "t-button-stub" && nodeText(n).includes("纠偏合同结算口径")
    )!;
    (triggerBtn.props.onClick as () => void)();
    await nextTick();

    const dialog = allNodes(root).find((n) => n.tag === "t-dialog-stub")!;
    expect(nodeText(dialog)).toContain("免结算·按合同直付");
    expect(nodeText(dialog)).toContain("需先结算后付款");

    const textarea = allNodes(dialog).find((n) => n.tag === "t-textarea-stub")!;
    const passwordInput = allNodes(dialog).find((n) => n.tag === "t-input-stub")!;
    (textarea.props["onUpdate:modelValue"] as (v: string) => void)("该合同实际需办理进度结算");
    (passwordInput.props["onUpdate:modelValue"] as (v: string) => void)("WrongPass");
    await nextTick();

    const confirmBtn = allNodes(dialog).find(
      (n) => n.tag === "t-button-stub" && nodeText(n).includes("确认纠偏口径")
    )!;
    (confirmBtn.props.onClick as () => void)();
    await flush();

    expect(onCorrected).not.toHaveBeenCalled();
    expect(allNodes(root).find((n) => n.tag === "t-dialog-stub")).toBeDefined();
    expect(nodeText(root)).toContain("当前密码不正确");
    expect(passwordInput.props.status).toBe("error");

    // Switching contract version closes stale open dialog
    versionId.value = "ver-002";
    await nextTick();
    expect(allNodes(root).find((n) => n.tag === "t-dialog-stub")).toBeUndefined();
  });
});
