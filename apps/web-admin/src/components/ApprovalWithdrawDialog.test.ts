/* eslint-disable vue/one-component-per-file */
import { readFileSync } from "node:fs";
import { createSSRApp, defineComponent, h, reactive } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it, vi } from "vitest";

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

import ApprovalWithdrawDialog from "./ApprovalWithdrawDialog.vue";

const source = readFileSync(new URL("./ApprovalWithdrawDialog.vue", import.meta.url), "utf8");

describe("ApprovalWithdrawDialog", () => {
  it("renders uniform withdrawal notice, optional extraHint, facts, and contains no password field", async () => {
    const app = createSSRApp(
      defineComponent({
        render: () =>
          h(ApprovalWithdrawDialog, {
            visible: true,
            facts: [
              { label: "单号", value: "BX-2026-001" },
              { label: "金额", value: "¥1,200.00", emphasis: true }
            ],
            extraHint: "撤回后原关联的采购单将立即释放。"
          })
      })
    );
    app.component(
      "TDialog",
      defineComponent({
        props: {
          visible: { type: Boolean, default: false },
          header: { type: String, default: "" }
        },
        setup(props, { slots }) {
          return () =>
            props.visible
              ? h("div", { class: "stub-dialog" }, [
                  h("header", props.header),
                  slots.default?.(),
                  slots.footer?.()
                ])
              : null;
        }
      })
    );
    app.component(
      "TAlert",
      defineComponent({
        props: {
          title: { type: String, default: "" },
          message: { type: String, default: "" }
        },
        setup(props) {
          return () => h("div", { class: "stub-alert" }, `${props.title}${props.message}`);
        }
      })
    );
    app.component(
      "TForm",
      defineComponent({
        setup(_props, { slots }) {
          return () => h("form", slots.default?.());
        }
      })
    );
    app.component(
      "TFormItem",
      defineComponent({
        props: { label: { type: String, default: "" } },
        setup(props, { slots }) {
          return () => h("div", [h("label", props.label), slots.default?.()]);
        }
      })
    );
    app.component(
      "TTextarea",
      defineComponent({
        props: {
          modelValue: { type: String, default: "" },
          placeholder: { type: String, default: "" }
        },
        setup(props) {
          return () => h("textarea", { placeholder: props.placeholder, value: props.modelValue });
        }
      })
    );
    app.component(
      "TButton",
      defineComponent({
        setup(_props, { slots }) {
          return () => h("button", slots.default?.());
        }
      })
    );

    const html = await renderToString(app);

    expect(html).toContain(
      "仅第一位审批人同意前可撤回，撤回后单据将回到草稿状态，可修改后重新提交或放弃。"
    );
    expect(html).toContain("撤回后原关联的采购单将立即释放。");
    expect(html).toContain("BX-2026-001");
    expect(html).toContain("撤回原因（选填）");
    expect(html).not.toContain('type="password"');
    expect(source).not.toContain("confirmationPassword");
    expect(source).not.toContain('type="password"');
  });

  it("allows confirming with empty reason without password and blocks duplicate submit while loading", () => {
    const emit = vi.fn();
    const props = reactive({
      visible: true,
      title: "确认撤回审批",
      facts: [],
      extraHint: null as string | null,
      loading: false,
      error: null as string | null,
      confirmText: "确认撤回",
      cancelText: "继续审批",
      maxLength: 500
    });

    const setupFn = ApprovalWithdrawDialog.setup as unknown as (
      p: typeof props,
      ctx: { emit: typeof emit; expose: () => void }
    ) => {
      reasonText: { value: string };
      handleConfirm: () => void;
      handleCancel: () => void;
    };
    const bindings = setupFn(props, { emit, expose: () => undefined });

    // Confirm with blank reason (optional, no password required)
    bindings.handleConfirm();
    expect(emit).toHaveBeenCalledWith("confirm", "");

    // Confirm with trimmed reason
    emit.mockClear();
    bindings.reasonText.value = "  调整明细金额  ";
    bindings.handleConfirm();
    expect(emit).toHaveBeenCalledWith("confirm", "调整明细金额");

    // Block confirm & cancel while loading
    emit.mockClear();
    props.loading = true;
    bindings.handleConfirm();
    bindings.handleCancel();
    expect(emit).not.toHaveBeenCalled();
  });
});
