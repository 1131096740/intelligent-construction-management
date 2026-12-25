import * as Vue from "vue";
import { createRenderer, createSSRApp, defineComponent, h, nextTick } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it, vi } from "vitest";
import type { ApprovalRiskSummary } from "../api/approval-insights.api";
import { fetchApprovalRiskSummary } from "../api/approval-insights.api";
import * as errorMessageModule from "../api/error-message";
import * as moneyModule from "../lib/money";
import * as rmbUppercaseModule from "../lib/rmb-uppercase";
import JgApprovalRiskSummaryCard from "./JgApprovalRiskSummaryCard.vue";

const approvalInsightsApi = { fetchApprovalRiskSummary };

function compileClientCard(): Vue.Component {
  const file = "./JgApprovalRiskSummaryCard.vue";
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
    "../lib/money": moneyModule,
    "../lib/rmb-uppercase": rmbUppercaseModule,
    "./JgBusinessRecordLink.vue": { default: defineComponent({ setup: () => () => h("a") }) },
    "./JgCopyText.vue": { default: defineComponent({ setup: () => () => h("span") }) }
  };
  new Function("require", "exports", compiled)((name: string) => {
    if (Object.hasOwn(deps, name)) return deps[name];
    throw new Error(`Unexpected dependency: ${name}`);
  }, exports);
  return exports.default;
}

const TTagStub = defineComponent({
  name: "TTag",
  props: { theme: { type: String, default: "default" } },
  setup(props, { slots }) {
    return () => h("span", { class: `t-tag-stub t-tag--${props.theme}` }, slots.default?.());
  }
});

const TAlertStub = defineComponent({
  name: "TAlert",
  props: { theme: { type: String, default: "info" }, title: { type: String, default: "" } },
  setup(props, { slots }) {
    return () => h("div", { class: `t-alert-stub t-alert--${props.theme}` }, [props.title, slots.message?.(), slots.default?.()]);
  }
});

const TTooltipStub = defineComponent({
  name: "TTooltip",
  setup(_, { slots }) {
    return () => h("span", slots.default?.());
  }
});

const TButtonStub = defineComponent({
  name: "TButton",
  setup(_, { slots }) {
    return () => h("span", { class: "t-button-stub" }, slots.default?.());
  }
});

const TLinkStub = defineComponent({
  name: "TLink",
  props: { href: { type: String, default: "" }, target: { type: String, default: "" } },
  setup(props, { slots }) {
    return () => h("a", { href: props.href, target: props.target }, slots.default?.());
  }
});

describe("JgApprovalRiskSummaryCard", () => {
  it("renders amount with RMB uppercase, cumulative metrics, bank mismatch warning, and duplicate radar links", async () => {
    const preloaded: ApprovalRiskSummary = {
      businessType: "payment_request",
      businessId: "pr-1",
      businessCode: "FK-2026-018",
      title: "钢筋进度款",
      projectName: "昆明示范项目",
      amountCents: "12500000",
      amountLabel: "本次付款申请金额",
      metrics: [
        { key: "contract_total", label: "合同总额", valueCents: "50000000" },
        { key: "cumulative_paid", label: "累计已付", valueCents: "20000000", sublabel: "含历史期初 ¥15,000.00" } as ApprovalRiskSummary["metrics"][number],
        { key: "remaining_after", label: "批后剩余可付", valueCents: "-2500000", tone: "danger" }
      ],
      progress: {
        label: "累计付款占生效结算进度",
        currentCents: "32500000",
        totalCents: "30000000",
        percent: 108.3,
        tone: "danger"
      },
      completeness: {
        archiveStatus: "complete",
        archiveLabel: "合同已归档生效",
        invoiceStatus: "missing",
        invoiceLabel: "暂未关联发票"
      },
      counterparty: {
        name: "昆明钢铁公司",
        accountName: "张某代收",
        bankName: "工行昆明分行",
        bankAccount: "6222021234567890",
        bankNameMismatch: true
      },
      riskFlags: [
        {
          code: "over_budget",
          level: "danger",
          title: "累计付款将超出生效结算额",
          detail: "本次批复后超出控制基数 ¥25,000.00"
        }
      ],
      overallRiskLevel: "danger",
      duplicateRadar: {
        hasDuplicates: true,
        fileHashMatches: [
          {
            matchKind: "duplicate_file_sha256",
            fileId: "f-dup",
            fileName: "新上传发票.pdf",
            matchedFileName: "原发票.pdf",
            sha256Prefix: "abcdef123456",
            businessType: "payment_request",
            businessId: "pr-old",
            businessCode: "FK-2026-009",
            statusLabel: "已付清",
            occurredAt: "2026-12-01T00:00:00.000Z",
            reason: "与付款凭证 FK-2026-009 的文件指纹完全一致"
          }
        ],
        nearDuplicateMatches: [
          {
            matchKind: "near_duplicate_30d",
            businessType: "payment_request",
            businessId: "pr-near",
            businessCode: "FK-2026-015",
            counterpartyName: "昆明钢铁公司",
            amountCents: "12500000",
            statusLabel: "审批中",
            occurredAt: "2026-12-07T00:00:00.000Z",
            daysApart: 3,
            reason: "近 30 天内存在同金额付款单"
          }
        ]
      }
    };

    const app = createSSRApp(JgApprovalRiskSummaryCard, {
      businessType: "payment_request",
      businessId: "pr-1",
      preloaded
    });
    app.component("t-tag", TTagStub);
    app.component("t-alert", TAlertStub);
    app.component("t-tooltip", TTooltipStub);
    app.component("t-button", TButtonStub);
    app.component("t-link", TLinkStub);

    const html = await renderToString(app);
    expect(html).toContain("高风险预警");
    expect(html).toContain("¥125,000.00");
    expect(html).toContain("含历史期初 ¥15,000.00");
    expect(html).toContain("壹拾贰万伍仟元整");
    expect(html).toContain("合同已归档生效");
    expect(html).toContain("暂未关联发票");
    expect(html).toContain("6222021234567890");
    expect(html).toContain("户名与签约方不一致");
    expect(html).toContain("累计付款将超出生效结算额");
    expect(html).toContain("发现相似或可能重复的单据/附件");
    expect(html).toContain("完全相同的附件");
    expect(html).not.toContain("防重雷达");
    expect(html).not.toContain("同文件指纹");
    expect(html).toContain("FK-2026-009");
    expect(html).toContain("FK-2026-015");
    expect(html).toContain('target="_blank"');
  });

  it("renders nothing without crashing when payload is empty or lacks identity fields", async () => {
    const app = createSSRApp(JgApprovalRiskSummaryCard, {
      businessType: "settlement",
      businessId: "JS-E2E-001",
      preloaded: {} as ApprovalRiskSummary
    });
    app.component("t-tag", TTagStub);
    app.component("t-alert", TAlertStub);
    app.component("t-tooltip", TTooltipStub);
    app.component("t-button", TButtonStub);
    app.component("t-link", TLinkStub);

    const html = await renderToString(app);
    expect(html).not.toContain("审批风控摘要");
  });

  it("guards missing metrics, completeness, and riskFlags arrays without throwing", async () => {
    const app = createSSRApp(JgApprovalRiskSummaryCard, {
      businessType: "contract",
      businessId: "HT-E2E-001",
      preloaded: {
        businessType: "contract",
        businessId: "HT-E2E-001",
        amountLabel: "合同金额",
        overallRiskLevel: "clear"
      } as unknown as ApprovalRiskSummary
    });
    app.component("t-tag", TTagStub);
    app.component("t-alert", TAlertStub);
    app.component("t-tooltip", TTooltipStub);
    app.component("t-button", TButtonStub);
    app.component("t-link", TLinkStub);

    const html = await renderToString(app);
    expect(html).toContain("审批风控摘要");
    expect(html).toContain("风控核查正常");
  });

  it("renders explicit warning and retry button when loading risk summary fails instead of hiding silently", async () => {
    type StubNode = { tag: string; props: Record<string, unknown>; text: string; children: StubNode[]; parent: StubNode | null };
    const makeNode = (tag: string, text = ""): StubNode => ({ tag, props: {}, text, children: [], parent: null });
    const testRenderer = createRenderer<StubNode, StubNode>({
      createElement: makeNode,
      createText: (t) => makeNode("text", t),
      createComment: (t) => makeNode("comment", t),
      insert(el, parent, anchor) {
        el.parent = parent;
        const idx = anchor ? parent.children.indexOf(anchor) : -1;
        if (idx >= 0) parent.children.splice(idx, 0, el);
        else parent.children.push(el);
      },
      remove(el) { if (el.parent) el.parent.children = el.parent.children.filter((c) => c !== el); },
      setText(node, t) { node.text = t; },
      setElementText(node, t) { node.text = t; },
      parentNode: (node) => node.parent,
      nextSibling: (node) => {
        if (!node.parent) return null;
        const idx = node.parent.children.indexOf(node);
        return idx >= 0 ? node.parent.children[idx + 1] ?? null : null;
      },
      patchProp(el, key, _prev, next) { el.props[key] = next; }
    });
    const walkNodes = (r: StubNode): StubNode[] => [r, ...r.children.flatMap(walkNodes)];
    const collectText = (r: StubNode): string => walkNodes(r).map((n) => `${n.text}${String(n.props.message ?? "")}`).join(" ");

    const fetchSpy = vi
      .spyOn(approvalInsightsApi, "fetchApprovalRiskSummary")
      .mockRejectedValueOnce(new Error("Internal server error"))
      .mockResolvedValueOnce({
        businessType: "contract",
        businessId: "uuid-1",
        amountLabel: "合同金额",
        overallRiskLevel: "clear",
        metrics: [],
        riskFlags: []
      } as unknown as ApprovalRiskSummary);

    const root = makeNode("root");
    const app = testRenderer.createApp(compileClientCard(), {
      businessType: "contract",
      businessId: "uuid-1"
    });
    app.component("t-tag", TTagStub);
    app.component("t-alert", defineComponent({
      name: "TAlert",
      props: { theme: { type: String, default: "info" }, message: { type: String, default: "" } },
      setup(props) {
        return () => h("div", { class: `t-alert--${props.theme}`, message: props.message }, props.message);
      }
    }));
    app.component("t-tooltip", TTooltipStub);
    app.component("t-button", defineComponent({
      name: "TButton",
      emits: ["click"],
      setup(_, { slots, emit }) {
        return () => h("button", { onClick: () => emit("click") }, slots.default?.());
      }
    }));
    app.component("t-link", TLinkStub);
    app.mount(root);

    await nextTick();
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();

    const errorText = collectText(root);
    expect(errorText).toContain("风控核查未完成");
    expect(errorText).toContain("重试");

    const retryBtn = walkNodes(root).find((n) => n.tag === "button");
    expect(retryBtn).toBeDefined();
    (retryBtn!.props.onClick as () => void)();

    await nextTick();
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(collectText(root)).toContain("风控核查正常");
    app.unmount();
    fetchSpy.mockRestore();
  });
});
