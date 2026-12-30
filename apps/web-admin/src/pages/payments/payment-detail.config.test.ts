import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildPaymentFlowSummary,
  buildPaymentDetailHeader,
  paymentExecutionAllocationColumns,
  paymentExecutionCoverageColumns,
  paymentDetailTabs,
  sanitizeOpeningSettlementDisplay,
  type PaymentDetailMetaItem,
  type PaymentDetailStep
} from "./payment-detail.config";

const samplePaymentDetailMeta: PaymentDetailMetaItem[] = [
  { label: "审批状态", value: "已通过", tone: "success" },
  { label: "实付状态", value: "已批待付", tone: "warning" },
  { label: "关联合同版本", value: "合同 v1" },
  { label: "责任部门", value: "财务部" },
  { label: "下一步动作", value: "出纳付款登记", tone: "primary" }
];

const samplePaymentBaseInfo: PaymentDetailMetaItem[] = [
  { label: "付款编号", value: "FK-2026-006" },
  { label: "关联结算", value: "JS-2026-018 · 5月材料结算单" },
  { label: "结算状态", value: "已生效" },
  { label: "付款阶段", value: "当期结算款" },
  { label: "付款比例", value: "80%" },
  { label: "付款账期", value: "30天" },
  { label: "发票要求", value: "需提供发票" },
  { label: "申请金额", value: "¥256,000.00" },
  { label: "申请人", value: "项目经理 张工" }
];

const samplePaymentExecutionSteps: PaymentDetailStep[] = [
  { label: "已批待付", status: "当前状态", owner: "财务部", tone: "warning" },
  { label: "出纳付款登记", status: "待处理", owner: "出纳/财务", tone: "primary" },
  { label: "付款凭证上传", status: "待处理", owner: "出纳/财务", tone: "default" },
  { label: "财务入账", status: "待处理", owner: "财务部", tone: "default" },
  { label: "付款完成", status: "未完成", owner: "系统", tone: "danger" }
];

describe("payment detail page configuration", () => {
  it("does not export hardcoded prototype mock payment records", () => {
    const configSource = readFileSync(new URL("./payment-detail.config.ts", import.meta.url), "utf8");
    expect(configSource).not.toContain("FK-2026-006");
    expect(configSource).not.toContain("JS-2026-018");
    expect(configSource).not.toContain("¥256,000.00");
  });

  it("shows contract-level execution allocation ledger columns", () => {
    expect(paymentExecutionAllocationColumns.map((column) => column.title)).toEqual([
      "实付记录",
      "结算单",
      "付款阶段",
      "分摊/抵扣类型",
      "分摊金额"
    ]);
  });

  it("shows payment execution and finance coverage columns", () => {
    expect(paymentExecutionCoverageColumns.map((column) => column.title)).toEqual([
      "实付记录",
      "实付时间",
      "实付金额",
      "付款凭证",
      "已入账",
      "未入账",
      "覆盖状态"
    ]);
  });

  it("sanitizes raw HT-OPEN-<uuid> opening settlement codes and bare UUIDs", () => {
    expect(
      sanitizeOpeningSettlementDisplay(
        "HT-OPEN-3448efa2-6867-4e61-82a7-9092fe57bbdc · 历史接管期初结算单",
        "HT-2026-018"
      )
    ).toBe("HT-2026-018 · 历史期初结算");
    expect(
      sanitizeOpeningSettlementDisplay("HT-OPEN-3448efa2-6867-4e61-82a7-9092fe57bbdc")
    ).toBe("历史期初结算");
    expect(
      sanitizeOpeningSettlementDisplay("3448efa2-6867-4e61-82a7-9092fe57bbdc")
    ).toBe("—");
    expect(
      sanitizeOpeningSettlementDisplay("JS-2026-018 · 5月材料结算单")
    ).toBe("JS-2026-018 · 5月材料结算单");
  });

  it("builds the payment flow summary from existing detail fields", () => {
    expect(buildPaymentFlowSummary(samplePaymentDetailMeta, samplePaymentBaseInfo)).toEqual([
      { label: "审批状态", value: "已通过", tone: "success" },
      { label: "实付状态", value: "已批待付", tone: "warning" },
      { label: "申请金额", value: "¥256,000.00" },
      { label: "责任部门", value: "财务部" },
      { label: "下一步动作", value: "出纳付款登记", tone: "primary" }
    ]);
  });

  it("falls back when a payment flow summary source field is missing", () => {
    expect(buildPaymentFlowSummary([], [])).toEqual([
      { label: "审批状态", value: "-" },
      { label: "实付状态", value: "-" },
      { label: "申请金额", value: "-" },
      { label: "责任部门", value: "-" },
      { label: "下一步动作", value: "-" }
    ]);
  });

  it("builds the standard detail header and upgrades owner, pending handlers, and contract name when available", () => {
    expect(
      buildPaymentDetailHeader(
        "FK-2026-006",
        "FK-2026-006 · 5月材料结算付款申请",
        samplePaymentDetailMeta,
        samplePaymentExecutionSteps
      )
    ).toEqual({
      businessCode: "FK-2026-006",
      title: "5月材料结算付款申请",
      status: "已批待付",
      statusTone: "warning",
      owner: "财务部",
      currentNode: "已批待付",
      nextStep: "出纳付款登记"
    });

    expect(
      buildPaymentDetailHeader(
        "FK-2026-099",
        "FK-2026-099 · 合同累计结算付款申请",
        [
          { label: "审批状态", value: "审批中", tone: "primary" },
          { label: "实付状态", value: "未付款", tone: "default" },
          { label: "责任部门", value: "财务部" },
          { label: "下一步动作", value: "等待付款审批" }
        ],
        [],
        {
          applicantName: "李经办",
          currentHandlerNames: ["桂丽"],
          currentNodeName: "财务主管审批",
          contractName: "钢材采购合同"
        }
      )
    ).toEqual({
      businessCode: "FK-2026-099",
      title: "钢材采购合同 · 合同累计结算付款申请",
      status: "审批中",
      statusTone: "primary",
      owner: "李经办",
      currentNode: "桂丽（财务主管审批）",
      nextStep: "等待付款审批"
    });
  });

  it("organizes the overhauled payment detail into two clean business tabs", () => {
    expect(paymentDetailTabs.map((tab) => tab.label)).toEqual([
      "付款详情与办理",
      "实付与关联记录"
    ]);
  });

  it("formats execution coverage paidAt in Beijing date without wrapping executionCode", () => {
    const detailPage = readFileSync(new URL("./PaymentDetailPage.vue", import.meta.url), "utf8");
    expect(detailPage).toContain("paidAt: formatBeijingDate(row.paidAt)");
    expect(detailPage).toContain("formatBeijingDateTime(row.paidAtRaw, { seconds: true })");
    const executionCodeCol = paymentExecutionCoverageColumns.find((col) => col.colKey === "executionCode");
    expect(executionCodeCol?.width).toBeGreaterThanOrEqual(164);
  });

  it("removes fake action cards, misleading blocked alerts, frozen snapshots, and wires plan/UUID approval progress cleanly", () => {
    const detailPage = readFileSync(new URL("./PaymentDetailPage.vue", import.meta.url), "utf8");
    expect(detailPage).toContain("apiFetch(ticket.downloadUrl, { maxRetries: 0 })");
    expect(detailPage).toContain("saveBlob(blob, ticket.fileName || \"付款凭证\")");
    expect(detailPage).not.toContain("openUrlInNewTab(apiDownloadUrl");
    expect(detailPage).toContain("payment-evidence-cards");
    expect(detailPage).not.toContain("<BusinessActionPanel");
    expect(detailPage).not.toContain("<BusinessDraftAction");
    expect(detailPage).not.toContain("<BusinessEntryReadonlySnapshot");
    expect(detailPage).not.toContain("UNIFIED_EXECUTION_READONLY_NOTICE");
    expect(detailPage).not.toContain('isPaymentActionEnabled("remind_approval")');
    expect(detailPage).toContain("paymentProgressBusinessType");
    expect(detailPage).toContain("paymentProgressBusinessId");
    expect(detailPage).toContain('paymentDetail.value?.paymentPlanId ? "project_fund_plan" : "payment_request"');
    expect(detailPage).toContain("paymentDetail.value?.paymentId");
    expect(detailPage).toContain("sanitizeOpeningSettlementDisplay");
  });

  it("advances currentNode away from 已批待付 when the payment reaches a terminal paid state", () => {
    expect(
      buildPaymentDetailHeader(
        "FK-2026-0393",
        "FK-2026-0393 · 完工结算付款",
        [
          { label: "审批状态", value: "已通过", tone: "success" },
          { label: "实付状态", value: "已付款", tone: "success" },
          { label: "责任部门", value: "财务部" },
          { label: "下一步动作", value: "归档查阅", tone: "default" }
        ],
        [
          { label: "已批待付", status: "当前状态", owner: "财务部", tone: "warning" },
          { label: "付款完成", status: "已完成", owner: "系统", tone: "success" }
        ]
      )
    ).toEqual({
      businessCode: "FK-2026-0393",
      title: "完工结算付款",
      status: "已付款",
      statusTone: "success",
      owner: "财务部",
      currentNode: "付款完成",
      nextStep: "归档查阅"
    });
  });

  it("adopts JgDetailHeader V2, embedded decision-sheet mobile fast approval, and eliminates dead review CSS / brand blue", () => {
    const detailPage = readFileSync(new URL("./PaymentDetailPage.vue", import.meta.url), "utf8");
    const headerBlock = detailPage.match(/<JgDetailHeader[\s\S]*?<\/JgDetailHeader>/)?.[0] ?? "";
    expect(headerBlock).not.toContain("collapsible");
    expect(headerBlock).toContain('status-variant="dot"');
    expect(headerBlock).toContain(':eyebrow-items="paymentHeaderEyebrowItems"');
    expect(headerBlock).toContain(':party-facts="paymentHeaderPartyFacts"');
    expect(headerBlock).toContain(':kpi-items="paymentHeaderKpiItems"');

    expect(detailPage).toContain('ref="inlineApprovalPanelRef"');
    expect(detailPage).toContain(':decision-summary="paymentApprovalDecisionSummary"');
    expect(detailPage).toContain('label: isAffiliatePayment.value ? "付款主体（施工企业）" : "甲方（付款单位）"');
    expect(detailPage).toContain('const payerLabel = isAffiliatePayment.value ? "付款方（施工企业）" : "付款方 / 付款单位"');
    expect(detailPage).toContain("isAffiliateDirectPayment");
    expect(detailPage).toContain("canAdjustApprovedAmount");
    expect(detailPage).not.toContain('item.value.includes("施工企业")');
    expect(detailPage).toContain("inlineApprovalPanelRef.value?.openDecisionSheet");
    expect(detailPage).toContain("openMobileApprovalDecision('approve')");
    expect(detailPage).toContain("openMobileApprovalDecision('return')");
    expect(detailPage).not.toContain("<JgApprovalDecisionSheet");
    expect(detailPage).not.toContain(".payment-review-facts");

    const styleBlock = detailPage.match(/<style[^>]*>([\s\S]*?)<\/style>/i)?.[1] ?? "";
    expect(styleBlock).not.toContain("--jg-color-brand");
  });

  it("P1-A (#1009): treats short-closed and full-voided statuses as terminal in header and suppresses fake pending balance KPI on PaymentDetailPage", () => {
    for (const terminalLabel of [
      "已整单作废（未付）",
      "已按实结清（余款已作废）",
      "余款已撤回"
    ]) {
      const header = buildPaymentDetailHeader(
        "FK-2026-1009",
        "FK-2026-1009 · 钢材结算付款",
        [
          { label: "审批状态", value: "已通过", tone: "success" },
          { label: "实付状态", value: terminalLabel, tone: "default" },
          { label: "责任部门", value: "财务部" },
          { label: "下一步动作", value: "已办结", tone: "default" }
        ],
        [
          { label: "已批待付", status: "当前状态", owner: "财务部", tone: "warning" },
          { label: "付款完成", status: "已完成", owner: "系统", tone: "success" }
        ]
      );
      expect(header.status).toBe(terminalLabel);
      expect(header.currentNode).toBe("付款完成");
    }

    const detailPage = readFileSync(new URL("./PaymentDetailPage.vue", import.meta.url), "utf8");
    expect(detailPage).toContain("detail.remainingVoidedAt");
    expect(detailPage).toContain('findPaymentBaseInfoValue(["已撤回余款", "已作废余款"])');
    expect(detailPage).toContain("已整单作废|已按实结清|余款已撤回");
  });
});
