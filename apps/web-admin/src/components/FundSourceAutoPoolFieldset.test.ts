import { createSSRApp, defineComponent, h, type Slots } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import FundSourceAutoPoolFieldset, {
  type FundSourcePoolRow
} from "./FundSourceAutoPoolFieldset.vue";

const SAMPLE_SOURCES: FundSourcePoolRow[] = [
  {
    id: "src-proj-1",
    label: "一标段回款",
    amountYuan: "800.0000"
  },
  {
    id: "src-pending",
    label: "基本户滚存/待核对余额",
    amountYuan: "1200.0000"
  }
];

function registerTDesignStubs(app: ReturnType<typeof createSSRApp>) {
  for (const name of ["TTag", "TButton", "TAlert", "TFormItem", "TInput"]) {
    app.component(name, {
      props: ["label", "message", "modelValue", "disabled", "placeholder"],
      setup(props: Record<string, unknown>, { slots }: { slots: Slots }) {
        return () =>
          h("div", { "data-stub": name }, [
            props.label ? h("span", String(props.label)) : null,
            props.message ? h("span", String(props.message)) : null,
            slots.default?.()
          ]);
      }
    });
  }
}

async function renderFieldset(props: {
  accountKind: "public_cash" | "company";
  accountName?: string;
  availableBalanceYuan?: string | null;
  sources?: FundSourcePoolRow[];
  manualMode?: boolean;
  allocations?: Record<string, string>;
  isCrossCompanyProxy?: boolean;
  unit?: "cents" | "yuan";
}) {
  const app = createSSRApp(
    defineComponent({
      render() {
        return h(FundSourceAutoPoolFieldset, {
          accountKind: props.accountKind,
          accountName: props.accountName ?? "云南署舜建筑有限公司",
          availableBalanceYuan:
            props.availableBalanceYuan === undefined ? "2000.0000" : props.availableBalanceYuan,
          sources: props.sources ?? SAMPLE_SOURCES,
          manualMode: props.manualMode ?? false,
          allocations: props.allocations ?? {},
          isCrossCompanyProxy: props.isCrossCompanyProxy ?? false,
          unit: props.unit ?? "yuan"
        });
      }
    })
  );
  registerTDesignStubs(app);
  return renderToString(app);
}

describe("FundSourceAutoPoolFieldset", () => {
  it("shows single merged balance for public_cash and collapses source inputs by default", async () => {
    const html = await renderFieldset({
      accountKind: "public_cash",
      accountName: "公共现金",
      availableBalanceYuan: "15738.2600",
      manualMode: false
    });

    expect(html).toContain("公共现金当前可用余额 ¥15,738.26");
    expect(html).toContain("系统自动扣减");
    expect(html).toContain("系统已自动按统一资金池顺序扣减，日常付款无需手工勾选来源批次。");
    expect(html).toContain("查看/微调来源明细");
    expect(html).not.toContain("fund-source-auto-pool-manual-panel");
    expect(html).not.toContain("一标段回款 · 可用 ¥800.00");
  });

  it("shows auto-allocation priority copy for company accounts and reveals batch inputs when expanded", async () => {
    const collapsedHtml = await renderFieldset({
      accountKind: "company",
      accountName: "云南署舜建筑有限公司",
      availableBalanceYuan: "2000.0000",
      manualMode: false
    });

    expect(collapsedHtml).toContain("云南署舜建筑有限公司 · 可用余额 ¥2,000.00");
    expect(collapsedHtml).toContain("优先本项目 → 统筹池 → 其余可用余额");
    expect(collapsedHtml).toContain("展开手工微调");
    expect(collapsedHtml).not.toContain("fund-source-auto-pool-manual-panel");

    const expandedHtml = await renderFieldset({
      accountKind: "company",
      accountName: "云南署舜建筑有限公司",
      availableBalanceYuan: "2000.0000",
      manualMode: true,
      allocations: { "src-proj-1": "300" }
    });

    expect(expandedHtml).toContain("手工微调来源");
    expect(expandedHtml).toContain("收起并恢复自动扣减");
    expect(expandedHtml).toContain("fund-source-auto-pool-manual-panel");
    expect(expandedHtml).toContain("一标段回款 · 可用 ¥800.00");
    expect(expandedHtml).toContain("基本户滚存/待核对余额 · 可用 ¥1,200.00");
  });

  it("formats high-precision and >MAX_SAFE_INTEGER balances without JS Number precision loss", async () => {
    const fourDecimalHtml = await renderFieldset({
      accountKind: "public_cash",
      availableBalanceYuan: "15738.2655",
      manualMode: false
    });
    expect(fourDecimalHtml).toContain("公共现金当前可用余额 ¥15,738.2655");

    const hugeBalanceHtml = await renderFieldset({
      accountKind: "company",
      accountName: "超大规模测试公司",
      availableBalanceYuan: "9007199254740993.25",
      manualMode: false
    });
    expect(hugeBalanceHtml).toContain("超大规模测试公司 · 可用余额 ¥9,007,199,254,740,993.25");

    const unknownBalanceHtml = await renderFieldset({
      accountKind: "public_cash",
      availableBalanceYuan: null,
      manualMode: false
    });
    expect(unknownBalanceHtml).toContain("公共现金当前可用余额 待核对");
  });

  it("displays cross-company compliance redline notice when isCrossCompanyProxy is true", async () => {
    const html = await renderFieldset({
      accountKind: "company",
      accountName: "云南雄程商贸有限公司",
      isCrossCompanyProxy: true,
      manualMode: false
    });

    expect(html).toContain("跨公司代付模式");
    expect(html).toContain("严禁挪用其他项目专款");
  });

  it("shows warning alert when no eligible sources exist", async () => {
    const html = await renderFieldset({
      accountKind: "public_cash",
      sources: [],
      availableBalanceYuan: "0.0000"
    });

    expect(html).toContain("当前账户暂无可用资金来源批次");
    expect(html).not.toContain("fund-source-auto-pool-toggle");
  });
});
