import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as sharedDomain from "@jiangkong/shared-domain";
import {
  abandonSignedContractChangeDraft,
  fetchSignedContractChanges,
  resubmitSignedContractChangeDraft,
  reviewSignedContractChange,
  submitSignedContractChange,
  updateSignedContractChangeDraft,
  uploadPrivateFile,
  withdrawSignedContractChange
} from "../../api/core-flow-read.api";
import * as errorMessageModule from "../../api/error-message";
import * as fileUploadPolicyModule from "../../components/file-upload-policy.config";
import * as moneyModule from "../../lib/money";
import * as balanceWarningModule from "./signed-change-balance";

const coreFlowReadApi = {
  abandonSignedContractChangeDraft,
  fetchSignedContractChanges,
  resubmitSignedContractChangeDraft,
  reviewSignedContractChange,
  submitSignedContractChange,
  updateSignedContractChangeDraft,
  uploadPrivateFile,
  withdrawSignedContractChange
};

function compileClientSignedChanges(): Vue.Component {
  const file = "./SignedContractChanges.vue";
  const { descriptor } = parse(readFileSync(new URL(file, import.meta.url), "utf8"));
  const client = compileScript(descriptor, { id: file, inlineTemplate: true });
  const compiled = ts.transpileModule(client.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {} as { default: Vue.Component };
  const deps: Record<string, unknown> = {
    vue: Vue,
    "@jiangkong/shared-domain": sharedDomain,
    "../../api/error-message": errorMessageModule,
    "../../components/file-upload-policy.config": fileUploadPolicyModule,
    "../../components/ApprovalProgressPanel.vue": {
      default: defineComponent({
        props: {
          businessType: { type: String, default: "" },
          businessId: { type: String, default: "" },
          refreshKey: { type: String, default: "" }
        },
        setup(props) {
          return () =>
            h("approval-progress-panel", {
              businessType: props.businessType,
              businessId: props.businessId,
              refreshKey: props.refreshKey
            });
        }
      })
    },
    "../../components/ApprovalWithdrawDialog.vue": { default: defineComponent({ setup: () => () => h("div") }) },
    "../../app/work-item-sync": { broadcastWorkItemsMutated: vi.fn() },
    "../../auth/auth.store": { useAuthStore: () => ({ user: { id: "user-1" } }) },
    "../../stores/continuous-approval.store": {
      useContinuousApprovalStore: () => ({
        notifyActionCompleted: vi.fn().mockResolvedValue(undefined),
        handleActionErrorAndCheckStolen: vi.fn().mockResolvedValue({
          handledAsStolen: false,
          errorMessage: "操作失败"
        })
      })
    },
    "../../components/JgInlineFileGallery.vue": { default: defineComponent({ setup: () => () => h("div") }) },
    "../../components/JgFileUploader.vue": {
      default: defineComponent({
        props: {
          modelValue: { type: Array, default: () => [] },
          upload: { type: Function, default: undefined }
        },
        emits: ["update:modelValue", "error"],
        setup(props, { emit }) {
          return () =>
            h("upload", {
              modelValue: props.modelValue,
              upload: props.upload,
              "onUpdate:modelValue": (v: unknown) => emit("update:modelValue", v)
            });
        }
      })
    },
    "../../lib/unlinked-file-cleanup": {
      discardUnlinkedPrivateFileWithCapability: vi.fn().mockResolvedValue(null)
    },
    "../../components/JgMoneyInput.vue": {
      default: defineComponent({
        props: {
          modelValue: { type: String, default: "" },
          placeholder: { type: String, default: "" },
          unit: { type: String, default: "yuan" },
          maxDecimals: { type: Number, default: 2 },
          signed: { type: Boolean, default: false }
        },
        emits: ["update:modelValue"],
        setup(props, { emit }) {
          return () => h("input", {
            modelValue: props.modelValue,
            placeholder: props.placeholder,
            unit: props.unit,
            maxDecimals: props.maxDecimals,
            signed: props.signed,
            "onUpdate:modelValue": (v: unknown) => emit("update:modelValue", v)
          });
        }
      })
    },
    "../../lib/feedback-toast": { toastSuccess: vi.fn() },
    "../../lib/money": moneyModule,
    "../../lib/use-unsaved-changes-guard": {
      useUnsavedChangesGuard: () => ({ requestClose: async () => true })
    },
    "../../api/core-flow-read.api": coreFlowReadApi,
    "./signed-change-balance": balanceWarningModule
  };
  new Function("require", "exports", compiled)((name: string) => {
    if (Object.hasOwn(deps, name)) return deps[name];
    throw new Error(`Unexpected dependency: ${name}`);
  }, exports);
  return exports.default;
}

const SignedContractChanges = compileClientSignedChanges();

interface StubNode {
  tag: string;
  props: Record<string, unknown>;
  text: string;
  children: StubNode[];
  parent: StubNode | null;
}

function mk(tag: string, text = ""): StubNode {
  return { tag, props: {}, text, children: [], parent: null };
}

const renderer = createRenderer<StubNode, StubNode>({
  createElement: mk,
  createText: (t) => mk("text", t),
  createComment: (t) => mk("comment", t),
  insert(el, parent, anchor) {
    el.parent = parent;
    const idx = anchor ? parent.children.indexOf(anchor) : -1;
    if (idx >= 0) parent.children.splice(idx, 0, el);
    else parent.children.push(el);
  },
  remove(el) {
    if (el.parent) el.parent.children = el.parent.children.filter((c) => c !== el);
  },
  setText(n, t) { n.text = t; },
  setElementText(n, t) { n.text = t; },
  parentNode: (n) => n.parent,
  nextSibling: (n) => {
    if (!n.parent) return null;
    const idx = n.parent.children.indexOf(n);
    return idx >= 0 ? n.parent.children[idx + 1] ?? null : null;
  },
  patchProp(el, key, _prev, next) { el.props[key] = next; }
});

function walk(node: StubNode): StubNode[] {
  return [node, ...node.children.flatMap(walk)];
}

async function flush() {
  await nextTick();
  await new Promise((r) => setTimeout(r, 0));
  await nextTick();
}

describe("SignedContractChanges submit reset (P0-23)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("resets delta, summary, agreement, and uploaded file immediately after successful submit", async () => {
    const baseDetail = {
      baseVersionId: "ver-1",
      originalAmountYuan: "100000.0000",
      effectiveAmountYuan: "100000.0000",
      currentPaymentAgreementText: null,
      canSubmit: true,
      canReview: false,
      canDownloadOriginals: false,
      changes: []
    };
    vi.spyOn(coreFlowReadApi, "fetchSignedContractChanges")
      .mockResolvedValueOnce(baseDetail as never)
      .mockResolvedValueOnce(baseDetail as never);
    vi.spyOn(coreFlowReadApi, "uploadPrivateFile").mockResolvedValue({ id: "file-1" } as never);
    const submitSpy = vi
      .spyOn(coreFlowReadApi, "submitSignedContractChange")
      .mockResolvedValue({ id: "chg-1" } as never);

    const root = mk("root");
    const app = renderer.createApp(SignedContractChanges, { versionId: "ver-1" });
    app.component("t-button", defineComponent({
      emits: ["click"],
      setup(_, { slots, emit }) {
        return () => h("button", { onClick: () => emit("click") }, slots.default?.());
      }
    }));
    app.component("t-dialog", defineComponent({
      props: { visible: Boolean },
      setup(props, { slots }) {
        return () => (props.visible ? h("div", { class: "dialog" }, slots.default?.()) : null);
      }
    }));
    app.component("t-alert", defineComponent({
      props: { message: { type: String, default: "" } },
      setup(props) { return () => h("div", props.message); }
    }));
    app.component("t-upload", defineComponent({
      props: { modelValue: { type: Array, default: () => [] } },
      emits: ["update:modelValue"],
      setup(props, { emit }) {
        return () => h("upload", { modelValue: props.modelValue, "onUpdate:modelValue": (v: unknown) => emit("update:modelValue", v) });
      }
    }));
    app.component("t-textarea", defineComponent({
      props: { modelValue: { type: String, default: "" } },
      emits: ["update:modelValue"],
      setup(props, { emit }) {
        return () => h("textarea", { modelValue: props.modelValue, "onUpdate:modelValue": (v: unknown) => emit("update:modelValue", v) });
      }
    }));
    app.component("t-input", defineComponent({
      props: { modelValue: { type: String, default: "" }, placeholder: { type: String, default: "" } },
      emits: ["update:modelValue"],
      setup(props, { emit }) {
        return () => h("input", {
          modelValue: props.modelValue,
          placeholder: props.placeholder,
          "onUpdate:modelValue": (v: unknown) => emit("update:modelValue", v)
        });
      }
    }));
    app.component("t-select", defineComponent({ setup: () => () => h("select") }));
    app.component("JgInlineFileGallery", defineComponent({ setup: () => () => h("div") }));
    app.mount(root);

    // Open dialog
    const openBtn = walk(root).find((n) => n.tag === "button")!;
    (openBtn.props.onClick as () => void)();
    await flush();

    // Populate upload (immediate upload via JgFileUploader), summary, delta, and agreement
    const uploadNode = walk(root).find((n) => n.tag === "upload")!;
    const sampleFile = new File(["%PDF-1.4"], "supplement.pdf", { type: "application/pdf" });
    const uploaded = await (
      uploadNode.props.upload as (
        file: File,
        options: { idempotencyKey: string }
      ) => Promise<{ fileId: string; fileName: string }>
    )(sampleFile, { idempotencyKey: "k-1" });
    (uploadNode.props["onUpdate:modelValue"] as (v: unknown) => void)([
      {
        id: "u-1",
        fileId: uploaded.fileId,
        fileName: uploaded.fileName,
        localFile: sampleFile,
        uploadState: "uploaded",
        uploadedInSession: true
      }
    ]);
    const textareas = walk(root).filter((n) => n.tag === "textarea");
    (textareas[0]!.props["onUpdate:modelValue"] as (v: string) => void)("增加钢材工程量");
    (textareas[1]!.props["onUpdate:modelValue"] as (v: string) => void)("补充付款约定");
    const deltaInput = walk(root).find((n) => n.tag === "input" && String(n.props.placeholder).includes("增项填正数"))!;
    (deltaInput.props["onUpdate:modelValue"] as (v: string) => void)("50000.2500");
    await nextTick();

    // Submit form
    const form = walk(root).find((n) => n.tag === "form")!;
    await (form.props.onSubmit as (e: { preventDefault(): void }) => Promise<void>)({ preventDefault() {} });
    await flush();

    expect(submitSpy).toHaveBeenCalledWith("ver-1", {
      fileId: "file-1",
      summary: "增加钢材工程量",
      amountDeltaYuan: "50000.2500",
      paymentAgreementText: "补充付款约定"
    });
    const resetDeltaInput = walk(root).find((n) => n.tag === "input" && String(n.props.placeholder).includes("增项填正数"))!;
    expect(resetDeltaInput.props.modelValue).toBe("0");
    const resetTextareas = walk(root).filter((n) => n.tag === "textarea");
    expect(resetTextareas[0]!.props.modelValue).toBe("");
    expect(resetTextareas[1]!.props.modelValue).toBe("");
    const resetUpload = walk(root).find((n) => n.tag === "upload")!;
    expect(resetUpload.props.modelValue).toEqual([]);
    app.unmount();
  });

  it("blocks director self-review on the client when self-review reason or password is blank and trims valid inputs", async () => {
    const pendingChange = {
      id: "chg-self-1",
      baseVersionId: "ver-1",
      sequenceNo: 1,
      status: "pending_review" as const,
      summary: "线下已签增补协议",
      amountDeltaYuan: "12000.0000",
      effectiveAmountYuan: "112000.0000",
      paymentAgreementText: null,
      reviewReason: null,
      appendixFileId: null,
      requiresSelfReview: true
    };
    const reviewDetail = {
      baseVersionId: "ver-1",
      originalAmountYuan: "100000.0000",
      effectiveAmountYuan: "100000.0000",
      currentPaymentAgreementText: null,
      canSubmit: false,
      canReview: true,
      canDownloadOriginals: false,
      changes: [pendingChange]
    };
    vi.spyOn(coreFlowReadApi, "fetchSignedContractChanges").mockResolvedValue(reviewDetail as never);
    const reviewSpy = vi
      .spyOn(coreFlowReadApi, "reviewSignedContractChange")
      .mockResolvedValue({ id: "chg-self-1" } as never);

    const root = mk("root");
    const app = renderer.createApp(SignedContractChanges, { versionId: "ver-1" });
    app.component("t-button", defineComponent({
      emits: ["click"],
      setup(_, { slots, emit }) {
        return () => h("button", { onClick: () => emit("click") }, slots.default?.());
      }
    }));
    app.component("t-dialog", defineComponent({
      props: { visible: Boolean },
      setup(props, { slots }) {
        return () => (props.visible ? h("div", { class: "dialog" }, slots.default?.()) : null);
      }
    }));
    app.component("t-alert", defineComponent({
      props: { message: { type: String, default: "" } },
      setup(props) { return () => h("alert", { message: props.message }, props.message); }
    }));
    app.component("t-upload", defineComponent({ setup: () => () => h("upload") }));
    app.component("t-textarea", defineComponent({
      props: { modelValue: { type: String, default: "" } },
      emits: ["update:modelValue"],
      setup(props, { emit }) {
        return () => h("textarea", { modelValue: props.modelValue, "onUpdate:modelValue": (v: unknown) => emit("update:modelValue", v) });
      }
    }));
    app.component("t-input", defineComponent({
      props: { modelValue: { type: String, default: "" }, type: { type: String, default: "text" } },
      emits: ["update:modelValue"],
      setup(props, { emit }) {
        return () => h("input", {
          modelValue: props.modelValue,
          type: props.type,
          "onUpdate:modelValue": (v: unknown) => emit("update:modelValue", v)
        });
      }
    }));
    app.component("t-select", defineComponent({
      props: { modelValue: { type: String, default: "approve" } },
      emits: ["update:modelValue"],
      setup(props, { emit }) {
        return () => h("select", { modelValue: props.modelValue, "onUpdate:modelValue": (v: unknown) => emit("update:modelValue", v) });
      }
    }));
    app.component("JgInlineFileGallery", defineComponent({ setup: () => () => h("div") }));
    app.mount(root);

    // Open dialog
    const openBtn = walk(root).find((n) => n.tag === "button")!;
    (openBtn.props.onClick as () => void)();
    await flush();

    // Click "复核" button for pending change
    const buttons = walk(root).filter((n) => n.tag === "button");
    const reviewBtn = buttons.find((n) => walk(n).some((c) => c.text.includes("复核")))!;
    (reviewBtn.props.onClick as () => void)();
    await flush();

    const submitReviewForm = async () => {
      const form = walk(root).find((n) => n.tag === "form")!;
      await (form.props.onSubmit as (e: { preventDefault(): void }) => Promise<void>)({ preventDefault() {} });
      await flush();
    };
    const currentAlert = () => walk(root).find((n) => n.tag === "alert")?.props.message ?? "";

    // 1) Missing self-review reason -> blocked on client
    const pwdInput = walk(root).find((n) => n.tag === "input" && n.props.type === "password")!;
    (pwdInput.props["onUpdate:modelValue"] as (v: string) => void)("secret-pass");
    await nextTick();
    await submitReviewForm();
    expect(reviewSpy).not.toHaveBeenCalled();
    expect(currentAlert()).toBe("请填写自审原因");

    // 2) Valid self-review reason, blank password -> blocked on client
    const reasonTextarea = walk(root).find((n) => n.tag === "textarea")!;
    (reasonTextarea.props["onUpdate:modelValue"] as (v: string) => void)("  合同部主管本人经办自审  ");
    (pwdInput.props["onUpdate:modelValue"] as (v: string) => void)("   ");
    await nextTick();
    await submitReviewForm();
    expect(reviewSpy).not.toHaveBeenCalled();
    expect(currentAlert()).toBe("请输入当前登录密码");

    // 3) Both provided -> calls API with trimmed reason and raw password
    (pwdInput.props["onUpdate:modelValue"] as (v: string) => void)("  secret-pass  ");
    await nextTick();
    await submitReviewForm();
    expect(reviewSpy).toHaveBeenCalledTimes(1);
    expect(reviewSpy).toHaveBeenCalledWith("ver-1", "chg-self-1", {
      decision: "approve",
      selfReviewReason: "合同部主管本人经办自审",
      confirmationPassword: "  secret-pass  "
    });
    app.unmount();
  });

  it("tracks detail.changes[0] (newest by sequenceNo DESC) in ApprovalProgressPanel instead of the oldest change", async () => {
    const descOrderedDetail = {
      baseVersionId: "ver-1",
      originalAmountYuan: "100000.0000",
      effectiveAmountYuan: "110000.0000",
      currentPaymentAgreementText: null,
      canSubmit: false,
      canReview: true,
      canDownloadOriginals: false,
      changes: [
        {
          id: "chg-newest-2",
          baseVersionId: "ver-1",
          sequenceNo: 2,
          status: "pending_review" as const,
          summary: "第2次最新增补",
          amountDeltaYuan: "5000.0000",
          effectiveAmountYuan: "115000.0000",
          paymentAgreementText: null,
          reviewReason: null,
          appendixFileId: null,
          requiresSelfReview: false
        },
        {
          id: "chg-oldest-1",
          baseVersionId: "ver-1",
          sequenceNo: 1,
          status: "approved" as const,
          summary: "第1次历史增补",
          amountDeltaYuan: "10000.0000",
          effectiveAmountYuan: "110000.0000",
          paymentAgreementText: null,
          reviewReason: null,
          appendixFileId: null,
          requiresSelfReview: false
        }
      ]
    };
    const afterApproveDetail = {
      ...descOrderedDetail,
      changes: [
        { ...descOrderedDetail.changes[0]!, status: "approved" as const },
        descOrderedDetail.changes[1]!
      ]
    };
    vi.spyOn(coreFlowReadApi, "fetchSignedContractChanges")
      .mockResolvedValueOnce(descOrderedDetail as never)
      .mockResolvedValueOnce(afterApproveDetail as never);
    vi.spyOn(coreFlowReadApi, "reviewSignedContractChange").mockResolvedValue({ id: "chg-newest-2" } as never);

    const root = mk("root");
    const app = renderer.createApp(SignedContractChanges, { versionId: "ver-1" });
    app.component("t-button", defineComponent({
      emits: ["click"],
      setup(_, { slots, emit }) {
        return () => h("button", { onClick: () => emit("click") }, slots.default?.());
      }
    }));
    app.component("t-dialog", defineComponent({
      props: { visible: Boolean },
      setup(props, { slots }) {
        return () => (props.visible ? h("div", { class: "dialog" }, slots.default?.()) : null);
      }
    }));
    app.component("t-alert", defineComponent({ setup: () => () => h("alert") }));
    app.component("t-upload", defineComponent({ setup: () => () => h("upload") }));
    app.component("t-textarea", defineComponent({ setup: () => () => h("textarea") }));
    app.component("t-input", defineComponent({ setup: () => () => h("input") }));
    app.component("t-select", defineComponent({ setup: () => () => h("select") }));
    app.component("t-popconfirm", defineComponent({ setup: (_, { slots }) => () => h("div", slots.default?.()) }));
    app.mount(root);

    const openBtn = walk(root).find((n) => n.tag === "button")!;
    (openBtn.props.onClick as () => void)();
    await flush();

    const panel = walk(root).find((n) => n.tag === "approval-progress-panel")!;
    expect(panel.props.businessType).toBe("contract_signed_change");
    expect(panel.props.businessId).toBe("chg-newest-2");
    expect(panel.props.refreshKey).toBe("2::chg-newest-2:pending_review");

    // Click "复核" -> reviewTarget focuses chg-newest-2 and refreshes key
    const reviewBtn = walk(root).find(
      (n) => n.tag === "button" && walk(n).some((c) => c.text.includes("复核"))
    )!;
    (reviewBtn.props.onClick as () => void)();
    await flush();
    expect(panel.props.refreshKey).toBe("2:chg-newest-2:chg-newest-2:pending_review");

    // Submit review -> newest status transitions to approved, refreshKey updates accordingly
    const form = walk(root).find((n) => n.tag === "form")!;
    await (form.props.onSubmit as (e: { preventDefault(): void }) => Promise<void>)({ preventDefault() {} });
    await flush();
    expect(panel.props.businessId).toBe("chg-newest-2");
    expect(panel.props.refreshKey).toBe("2::chg-newest-2:approved");

    app.unmount();
  });
});
