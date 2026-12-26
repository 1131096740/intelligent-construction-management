import { readFileSync } from "node:fs";
import { createSSRApp, defineComponent, h } from "vue";
import { routerKey } from "vue-router";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it, vi } from "vitest";
import JgSubmitResult, {
  EARLY_WORKDAY_SMS_TIMING_HINT,
  NON_WORKING_HOURS_SMS_TIMING_HINT,
  resolveApprovalSmsTimingHint
} from "./JgSubmitResult.vue";

interface CapturedButton {
  label: string;
  theme: string;
  variant: string;
  trigger: () => void;
}

function createTButtonStub(captured: CapturedButton[]) {
  return defineComponent({
    name: "TButton",
    props: {
      theme: { type: String, default: "default" },
      variant: { type: String, default: "base" }
    },
    emits: ["click"],
    setup(props, { slots, emit }) {
      return () => {
        const children = slots.default?.();
        const label = children
          ?.map((node) => (typeof node.children === "string" ? node.children.trim() : ""))
          .join("")
          .trim() ?? "";
        captured.push({
          label,
          theme: props.theme,
          variant: props.variant,
          trigger: () => emit("click")
        });
        return h("button", { type: "button", "data-theme": props.theme, "data-variant": props.variant }, children);
      };
    }
  });
}

describe("resolveApprovalSmsTimingHint (北京时间 Asia/Shanghai)", () => {
  it("returns working-hours digest guidance during weekday 08:30-18:00 Beijing time", () => {
    // 2026-12-23 (周三) 08:45 北京时间 = 00:45 UTC
    const morning = resolveApprovalSmsTimingHint(new Date("2026-12-23T00:45:00.000Z"));
    expect(morning).toContain("当前为工作时段");
    expect(morning).toContain("今日 09:30");
    expect(morning).toContain("短信催办");

    // 2026-12-23 (周三) 10:30 北京时间 = 02:30 UTC
    const midday = resolveApprovalSmsTimingHint(new Date("2026-12-23T02:30:00.000Z"));
    expect(midday).toContain("当前为工作时段");
    expect(midday).toContain("今日 14:30");

    // 2026-12-23 (周三) 16:00 北京时间 = 08:00 UTC
    const afternoon = resolveApprovalSmsTimingHint(new Date("2026-12-23T08:00:00.000Z"));
    expect(afternoon).toContain("当前为工作时段");
    expect(afternoon).toContain("下一个工作日 09:30");
  });

  it("distinguishes early workday 00:00-08:29 (今日 09:30) from weekends and evenings (下一个工作日 09:30)", () => {
    // 2026-12-21 (周一) 08:29 北京时间 = 00:29 UTC -> 今日 09:30
    expect(resolveApprovalSmsTimingHint(new Date("2026-12-21T00:29:00.000Z"))).toBe(
      EARLY_WORKDAY_SMS_TIMING_HINT
    );
    expect(EARLY_WORKDAY_SMS_TIMING_HINT).toContain("今日 09:30");

    // 2026-12-23 (周三) 07:50 北京时间 = 2026-12-22 23:50 UTC -> 今日 09:30
    expect(resolveApprovalSmsTimingHint(new Date("2026-12-22T23:50:00.000Z"))).toBe(
      EARLY_WORKDAY_SMS_TIMING_HINT
    );

    // 2026-12-25 (周五) 18:01 北京时间 = 10:01 UTC -> 下一个工作日 09:30
    expect(resolveApprovalSmsTimingHint(new Date("2026-12-25T10:01:00.000Z"))).toBe(
      NON_WORKING_HOURS_SMS_TIMING_HINT
    );

    // 2026-12-26 (周六) 09:00 北京时间 = 01:00 UTC
    expect(resolveApprovalSmsTimingHint(new Date("2026-12-26T01:00:00.000Z"))).toBe(
      NON_WORKING_HOURS_SMS_TIMING_HINT
    );
    // 2026-12-27 (周日) 15:00 北京时间 = 07:00 UTC
    expect(resolveApprovalSmsTimingHint(new Date("2026-12-27T07:00:00.000Z"))).toBe(
      NON_WORKING_HOURS_SMS_TIMING_HINT
    );
    // 2026-12-23 (周三) 20:30 北京时间 = 12:30 UTC
    expect(resolveApprovalSmsTimingHint(new Date("2026-12-23T12:30:00.000Z"))).toBe(
      NON_WORKING_HOURS_SMS_TIMING_HINT
    );
    expect(NON_WORKING_HOURS_SMS_TIMING_HINT).toContain(
      "当前为非工作时段，审批人最早将于下一个工作日 09:30 收到短信通知；如为急件，可点击下方查看详情发送短信催办"
    );
  });
});

describe("JgSubmitResult", () => {
  it("renders flat paper panel with code, amount, approval route, SMS timing notice, and action navigation", async () => {
    const captured: CapturedButton[] = [];
    const push = vi.fn();
    const onCreateAnother = vi.fn();

    const app = createSSRApp(JgSubmitResult, {
      title: "费用申请已提交审批",
      subtitle: "已附 2 份发票/凭证，如需补充资料可在详情页继续上传。",
      businessCode: "BX-20261226-008",
      amountText: "2680.50",
      businessTypeLabel: "员工报销",
      scopeLabel: "XM-01 · 贵阳中心项目",
      payerLabel: "承担与付款主体",
      payerName: "云南建工集团有限公司",
      payeeLabel: "报销人（收款方）",
      payeeName: "张三",
      approvalRoute: ["项目经理", "综合部主管", "财务主管", "董事长/总经理任一人"],
      smsTimingHint: NON_WORKING_HOURS_SMS_TIMING_HINT,
      primaryActionLabel: "查看单据详情",
      primaryActionTo: "/费用与报销/claim-8",
      secondaryActionLabel: "返回费用与报销工作台",
      secondaryActionTo: "/费用与报销工作台",
      onCreateAnother
    });
    app.provide(routerKey, { push } as never);
    app.component("t-button", createTButtonStub(captured));
    app.component("t-tooltip", defineComponent({ setup: (_, { slots }) => () => h("span", slots.default?.()) }));

    const html = await renderToString(app);
    expect(html).toContain("jg-surface-panel");
    expect(html).toContain("费用申请已提交审批");
    expect(html).toContain("BX-20261226-008");
    expect(html).toContain("2,680");
    expect(html).toContain(".50");
    expect(html).toContain("员工报销");
    expect(html).toContain("XM-01 · 贵阳中心项目");
    expect(html).toContain("承担与付款主体");
    expect(html).toContain("云南建工集团有限公司");
    expect(html).toContain("报销人（收款方）");
    expect(html).toContain("张三");
    expect(html).toContain("项目经理");
    expect(html).toContain("综合部主管");
    expect(html).toContain("财务主管");
    expect(html).toContain("董事长/总经理任一人");
    expect(html).toContain(NON_WORKING_HOURS_SMS_TIMING_HINT);
    // 零 Unicode 伪图标
    expect(html).not.toContain("✓");
    expect(html).not.toContain("✔");
    expect(html).not.toContain("→");

    // 按钮触发：跳过 JgCopyText 的内部复制图标按钮（label 为空）
    const actionButtons = captured.filter((btn) => btn.label.length > 0);
    expect(actionButtons.map((b) => b.label)).toEqual([
      "查看单据详情",
      "再填一单",
      "返回费用与报销工作台"
    ]);
    expect(actionButtons[0]?.theme).toBe("primary");
    expect(actionButtons[1]?.variant).toBe("outline");
    expect(actionButtons[2]?.variant).toBe("outline");

    actionButtons[0]!.trigger();
    expect(push).toHaveBeenCalledWith("/费用与报销/claim-8");
    actionButtons[1]!.trigger();
    expect(onCreateAnother).toHaveBeenCalledTimes(1);
    actionButtons[2]!.trigger();
    expect(push).toHaveBeenCalledWith("/费用与报销工作台");
  });

  it("contains zero Unicode pseudo-icons in template source", () => {
    const sfc = readFileSync(new URL("./JgSubmitResult.vue", import.meta.url), "utf8");
    const template = sfc.match(/<template>([\s\S]*?)<\/template>/i)?.[1] ?? "";
    expect(template).not.toContain("✓");
    expect(template).not.toContain("✔");
    expect(template).not.toContain("→");
    expect(template).toContain("<JgCopyText");
    expect(template).toContain("<JgAmount");
  });
});
