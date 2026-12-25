import fs from "node:fs";
import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import MobileQuickActionSheet, { resolveMobileQuickActions } from "./MobileQuickActionSheet.vue";

function createPassthroughStub(name: string, tag = "div") {
  return defineComponent({
    name,
    inheritAttrs: false,
    setup(_props, { attrs, slots }) {
      return () => h(tag, { "data-stub": name, ...attrs }, slots.default?.());
    }
  });
}

describe("MobileQuickActionSheet", () => {
  it("filters quick actions strictly by navigation access and action capability with zero fake entries", () => {
    const employeeKeys = resolveMobileQuickActions(["employee"]).map((item) => item.key);
    expect(employeeKeys).toEqual(["expense-claim", "general-procurement"]);
    expect(employeeKeys).not.toContain("spot-procurement");

    const materialStaffKeys = resolveMobileQuickActions(["material_staff"]).map((item) => item.key);
    expect(materialStaffKeys).toContain("spot-procurement");

    const materialDirectorKeys = resolveMobileQuickActions(["material_director"]).map((item) => item.key);
    expect(materialDirectorKeys).toContain("spot-procurement");

    const financeDirectorKeys = resolveMobileQuickActions(["finance_director"]).map((item) => item.key);
    expect(financeDirectorKeys).toContain("expense-claim");
    expect(financeDirectorKeys).not.toContain("spot-procurement");
    expect(financeDirectorKeys).not.toContain("new-contract");
    expect(financeDirectorKeys).not.toContain("new-payment");
    expect(financeDirectorKeys).not.toContain("signed-settlement");

    const contractDirectorKeys = resolveMobileQuickActions(["contract_director"]).map((item) => item.key);
    expect(contractDirectorKeys).toContain("new-contract");
    expect(contractDirectorKeys).toContain("signed-settlement");
    expect(contractDirectorKeys).toContain("signed-contract-record");
    expect(contractDirectorKeys).toContain("new-payment");
    expect(contractDirectorKeys).not.toContain("spot-procurement");

    const superAdminKeys = resolveMobileQuickActions(["super_admin"], ["super_admin"]).map((item) => item.key);
    expect(superAdminKeys).toEqual([]);

    const projectManagerWithGlobalContractDirector = resolveMobileQuickActions(
      ["project_manager"],
      ["contract_director"]
    ).map((item) => item.key);
    expect(projectManagerWithGlobalContractDirector).toContain("signed-settlement");
  });

  it("renders accessible dialog tiles only for allowed role actions without using t-drawer", async () => {
    const app = createSSRApp({
      render() {
        return h(MobileQuickActionSheet, {
          visible: true,
          roleKeys: ["employee"],
          globalRoleKeys: ["employee"]
        });
      }
    });
    app.component(
      "TDialog",
      defineComponent({
        props: { visible: Boolean, header: String },
        setup(props, { slots }) {
          return () => (props.visible ? h("div", { role: "dialog", "aria-label": props.header }, slots.default?.()) : null);
        }
      })
    );
    app.component("TButton", createPassthroughStub("TButton", "button"));
    app.component("TEmpty", createPassthroughStub("TEmpty", "div"));

    const html = await renderToString(app);
    expect(html).toContain("快速发起业务");
    expect(html).toContain("费用报销");
    expect(html).not.toContain("零星材料采购");
    expect(html).toContain("综合采购申请");
    expect(html).not.toContain("新建合同");
    expect(html).not.toContain("发起付款");
    expect(html).not.toContain("t-drawer");

    const source = fs.readFileSync(new URL("./MobileQuickActionSheet.vue", import.meta.url), "utf8");
    expect(source).toContain('attach="body"');
    expect(source).not.toContain('placement="bottom"');
    expect(source).toContain(":global(.t-dialog__ctx.mobile-quick-action-sheet .t-dialog__position)");
    expect(source).toMatch(/\.t-dialog__position\)\s*\{[^}]*align-items:\s*flex-end;[^}]*padding:\s*0;/);
    expect(source).toMatch(/\.t-dialog\)\s*\{[^}]*margin:\s*0;/);
  });
});
