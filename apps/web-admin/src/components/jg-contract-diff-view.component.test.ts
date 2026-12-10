import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import type { ContractDiffReadModel } from "../api/approval-insights.api";
import { computeTextDiffSegments } from "../lib/contract-diff";
import JgContractDiffView from "./JgContractDiffView.vue";

const TTagStub = defineComponent({
  name: "TTag",
  setup(_, { slots }) {
    return () => h("span", { class: "t-tag-stub" }, slots.default?.());
  }
});

const TCheckboxStub = defineComponent({
  name: "TCheckbox",
  setup(_, { slots }) {
    return () => h("label", { class: "t-checkbox-stub" }, slots.default?.());
  }
});

describe("contract diff helper and JgContractDiffView", () => {
  it("computes token-level removed/added diff segments accurately", () => {
    const result = computeTextDiffSegments("验收合格后付至 80%，质保金 5%", "验收合格后付至 85%，质保金 3%");
    expect(result.beforeSegments.some((s) => s.kind === "removed" && s.text.includes("80%"))).toBe(true);
    expect(result.afterSegments.some((s) => s.kind === "added" && s.text.includes("85%"))).toBe(true);
    expect(result.beforeSegments.some((s) => s.kind === "equal" && s.text.includes("验收合格"))).toBe(true);
  });

  it("renders side-by-side red-green diff for commercial fields and payment milestones", async () => {
    const preloaded: ContractDiffReadModel = {
      contractId: "c-1",
      hasDiff: true,
      sourceKind: "version",
      baseLabel: "V1（旧版）",
      targetLabel: "V2（当前版）",
      changeReason: "增加地下室钢筋工程量",
      amountDeltaCents: "20000000",
      amountDeltaPercent: 20,
      fieldDiffs: [
        {
          key: "amount",
          label: "合同总金额",
          kind: "money",
          before: "¥1,000,000.00",
          after: "¥1,200,000.00",
          changed: true,
          deltaText: "+¥200,000.00 (+20.00%)"
        },
        {
          key: "paymentTerms",
          label: "付款约定条款",
          kind: "multiline",
          before: "月度结算付至 80%",
          after: "月度结算付至 85%",
          changed: true
        }
      ],
      milestoneDiffs: [
        {
          status: "changed",
          stageName: "进度款",
          beforeText: "比例 80.00%",
          afterText: "比例 85.00%"
        },
        {
          status: "added",
          stageName: "补充备料款",
          beforeText: null,
          afterText: "比例 10.00%"
        }
      ],
      signedChangeDiffs: []
    };

    const app = createSSRApp(JgContractDiffView, {
      contractId: "c-1",
      preloaded
    });
    app.component("t-tag", TTagStub);
    app.component("t-checkbox", TCheckboxStub);

    const html = await renderToString(app);
    expect(html).toContain("合同版本变更对照");
    expect(html).toContain("V1（旧版） → V2（当前版）");
    expect(html).toContain("+¥200,000.00 (+20.00%)");
    expect(html).toContain("diff-cell--removed");
    expect(html).toContain("diff-cell--added");
    expect(html).toContain("diff-token--removed");
    expect(html).toContain("diff-token--added");
    expect(html).toContain("付款里程碑对照");
    expect(html).toContain("补充备料款");
  });

  it("renders nothing when contract has no prior version or signed change", async () => {
    const app = createSSRApp(JgContractDiffView, {
      contractId: "c-single",
      preloaded: {
        contractId: "c-single",
        hasDiff: false,
        sourceKind: "none",
        baseLabel: "",
        targetLabel: "",
        changeReason: null,
        amountDeltaCents: null,
        amountDeltaPercent: null,
        fieldDiffs: [],
        milestoneDiffs: [],
        signedChangeDiffs: []
      }
    });
    app.component("t-tag", TTagStub);
    app.component("t-checkbox", TCheckboxStub);
    const html = await renderToString(app);
    expect(html).not.toContain("合同版本变更对照");
  });

  it("guards partial diff payloads without milestoneDiffs or signedChangeDiffs arrays", async () => {
    const app = createSSRApp(JgContractDiffView, {
      contractId: "c-partial",
      preloaded: {
        contractId: "c-partial",
        hasDiff: true,
        sourceKind: "version",
        baseLabel: "V1",
        targetLabel: "V2"
      } as unknown as ContractDiffReadModel
    });
    app.component("t-tag", TTagStub);
    app.component("t-checkbox", TCheckboxStub);
    const html = await renderToString(app);
    expect(html).toContain("合同版本变更对照");
    expect(html).toContain("V1 → V2");
  });
});
