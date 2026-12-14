import { createSSRApp, defineComponent, h, type Slots } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import DirectorProxyPaymentField from "./DirectorProxyPaymentField.vue";
import { DIRECTOR_PROXY_WARNING_MESSAGE } from "../lib/payment-execution-role";

function registerStubs(app: ReturnType<typeof createSSRApp>) {
  for (const name of ["TAlert", "TFormItem", "TTextarea"]) {
    app.component(name, {
      props: ["label", "message", "theme", "modelValue", "placeholder", "maxlength"],
      setup(props: Record<string, unknown>, { slots }: { slots: Slots }) {
        return () =>
          h("div", { "data-stub": name, "data-theme": props.theme ?? "" }, [
            props.label ? h("span", String(props.label)) : null,
            props.message ? h("span", String(props.message)) : null,
            props.modelValue ? h("span", String(props.modelValue)) : null,
            slots.default?.()
          ]);
      }
    });
  }
}

describe("DirectorProxyPaymentField", () => {
  it("renders nothing when visible is false", async () => {
    const app = createSSRApp(
      defineComponent({
        render: () => h(DirectorProxyPaymentField, { modelValue: "", visible: false })
      })
    );
    registerStubs(app);
    const html = await renderToString(app);
    expect(html).not.toContain("director-proxy-payment-field");
  });

  it("renders warning banner, textarea, and char counter when visible is true", async () => {
    const app = createSSRApp(
      defineComponent({
        render: () => h(DirectorProxyPaymentField, { modelValue: "出纳休假由财务主管代办", visible: true })
      })
    );
    registerStubs(app);
    const html = await renderToString(app);
    expect(html).toContain(DIRECTOR_PROXY_WARNING_MESSAGE);
    expect(html).toContain("财务主管代办原因");
    expect(html).toContain("11 / 500");
  });

  it("shows short-length hint when only 1 char is entered", async () => {
    const app = createSSRApp(
      defineComponent({
        render: () => h(DirectorProxyPaymentField, { modelValue: "急", visible: true })
      })
    );
    registerStubs(app);
    const html = await renderToString(app);
    expect(html).toContain("至少填写 2 个字");
    expect(html).toContain("1 / 500");
  });
});
