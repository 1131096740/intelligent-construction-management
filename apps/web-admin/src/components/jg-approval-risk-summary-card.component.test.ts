import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import type { ApprovalRiskSummary } from "../api/approval-insights.api";
import JgApprovalRiskSummaryCard from "./JgApprovalRiskSummaryCard.vue";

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
        { key: "cumulative_paid", label: "累计已付", valueCents: "20000000" },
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
    expect(html).toContain("壹拾贰万伍仟元整");
    expect(html).toContain("合同已归档生效");
    expect(html).toContain("暂未关联发票");
    expect(html).toContain("6222021234567890");
    expect(html).toContain("户名与签约方不一致");
    expect(html).toContain("累计付款将超出生效结算额");
    expect(html).toContain("重复付款 / 发票防重雷达提醒");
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
});
