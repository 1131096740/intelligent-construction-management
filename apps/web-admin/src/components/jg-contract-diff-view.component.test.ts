import * as Vue from "vue";
import { createRenderer, createSSRApp, defineComponent, h, nextTick } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it, vi } from "vitest";
import type { ContractDiffReadModel } from "../api/approval-insights.api";
import { fetchContractDiff } from "../api/approval-insights.api";
import * as errorMessageModule from "../api/error-message";
import * as contractDiffModule from "../lib/contract-diff";
import { computeTextDiffSegments } from "../lib/contract-diff";
import JgContractDiffView from "./JgContractDiffView.vue";

const approvalInsightsApi = { fetchContractDiff };

function compileClientDiff(): Vue.Component {
  const file = "./JgContractDiffView.vue";
  const { descriptor } = parse(readFileSync(new URL(file, import.meta.url), "utf8"));
  const client = compileScript(descriptor, { id: file, inlineTemplate: true });
  const compiled = ts.transpileModule(client.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {} as { default: Vue.Component };
  const deps: Record<string, unknown> = {
    vue: Vue,
    "../api/approval-insights.api": approvalInsightsApi,
    "../api/error-message": errorMessageModule,
    "../lib/contract-diff": contractDiffModule
  };
  new Function("require", "exports", compiled)((name: string) => {
    if (Object.hasOwn(deps, name)) return deps[name];
    throw new Error(`Unexpected dependency: ${name}`);
  }, exports);
  return exports.default;
}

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
    expect(html).toMatch(/<del class="diff-token--removed"[^>]*>/);
    expect(html).toMatch(/<ins class="diff-token--added"[^>]*>/);
    expect(html).toContain("付款里程碑对照");
    expect(html).toContain("补充备料款");
  });

  it("renders structured summary cards when sourceKind is signed_change", async () => {
    const preloaded: ContractDiffReadModel = {
      contractId: "c-signed",
      hasDiff: true,
      sourceKind: "signed_change",
      baseLabel: "原生效合同",
      targetLabel: "第 1 次已签补充",
      changeReason: "增加室外管网工程量",
      amountDeltaCents: "5000000",
      amountDeltaPercent: 5,
      fieldDiffs: [],
      milestoneDiffs: [],
      signedChangeDiffs: [
        {
          id: "sc-1",
          sequenceNo: 1,
          status: "approved",
          statusLabel: "已确认生效",
          summary: "增加室外管网及井盖",
          beforeAmountYuan: "1,000,000.00",
          afterAmountYuan: "1,050,000.00",
          deltaAmountYuan: "50,000.00",
          deltaPercent: 5,
          beforePaymentAgreement: "完工付至 80%",
          afterPaymentAgreement: "完工付至 85%",
          createdAt: "2026-12-10T02:00:00.000Z"
        }
      ]
    };
    const app = createSSRApp(JgContractDiffView, {
      contractId: "c-signed",
      preloaded
    });
    app.component("t-tag", TTagStub);
    app.component("t-checkbox", TCheckboxStub);
    const html = await renderToString(app);
    expect(html).toContain("已签变更摘要记录");
    expect(html).toContain("第 1 次补充 · 增加室外管网及井盖");
    expect(html).toContain("+5.00%");
    expect(html).toContain("已确认生效");
    expect(html).toMatch(/<del class="diff-token--removed"[^>]*>80%<\/del>/);
    expect(html).toMatch(/<ins class="diff-token--added"[^>]*>85%<\/ins>/);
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

  it("renders explicit warning and retry button when loading contract diff fails", async () => {
    const fetchSpy = vi
      .spyOn(approvalInsightsApi, "fetchContractDiff")
      .mockRejectedValueOnce(new Error("Internal server error"))
      .mockResolvedValueOnce({
        contractId: "uuid-1",
        hasDiff: true,
        sourceKind: "version",
        baseLabel: "V1",
        targetLabel: "V2",
        changeReason: null,
        amountDeltaCents: null,
        amountDeltaPercent: null,
        fieldDiffs: [],
        milestoneDiffs: [],
        signedChangeDiffs: []
      });

    type StubNode = { tag: string; props: Record<string, unknown>; text: string; children: StubNode[]; parent: StubNode | null };
    const mk = (tag: string, text = ""): StubNode => ({ tag, props: {}, text, children: [], parent: null });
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
      remove(el) { if (el.parent) el.parent.children = el.parent.children.filter((c) => c !== el); },
      setText(n, t) { n.text = t; },
      setElementText(n, t) { n.text = t; },
      parentNode: (n) => n.parent,
      nextSibling: (n) => {
        if (!n.parent) return null;
        const idx = n.parent.children.indexOf(n);
        return idx >= 0 ? n.parent.children[idx + 1] ?? null : null;
      },
      patchProp(el, key, _p, next) { el.props[key] = next; }
    });
    const walk = (n: StubNode): StubNode[] => [n, ...n.children.flatMap(walk)];
    const text = (n: StubNode): string => walk(n).map((x) => `${x.text}${String(x.props.message ?? "")}`).join(" ");

    const root = mk("root");
    const app = renderer.createApp(compileClientDiff(), { contractId: "uuid-1" });
    app.component("t-tag", TTagStub);
    app.component("t-checkbox", TCheckboxStub);
    app.component("t-alert", defineComponent({
      name: "TAlert",
      props: { message: { type: String, default: "" } },
      setup(props) { return () => h("div", { message: props.message }, props.message); }
    }));
    app.component("t-button", defineComponent({
      name: "TButton",
      emits: ["click"],
      setup(_, { slots, emit }) { return () => h("button", { onClick: () => emit("click") }, slots.default?.()); }
    }));
    app.mount(root);

    await nextTick();
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();

    expect(text(root)).toContain("加载失败");
    expect(text(root)).toContain("重试");

    const retryBtn = walk(root).find((n) => n.tag === "button");
    expect(retryBtn).toBeDefined();
    (retryBtn!.props.onClick as () => void)();

    await nextTick();
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(text(root)).toContain("V1 → V2");
    app.unmount();
    fetchSpy.mockRestore();
  });
});
