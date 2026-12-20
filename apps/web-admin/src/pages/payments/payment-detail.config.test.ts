import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildPaymentFlowSummary,
  buildPaymentDetailHeader,
  paymentApprovalSteps,
  paymentBaseInfo,
  paymentDetailMeta,
  paymentExecutionAllocationColumns,
  paymentExecutionCoverageColumns,
  paymentExecutionSteps,
  paymentDetailTabs,
  paymentTraceRules
} from "./payment-detail.config";

describe("payment detail page configuration", () => {
  it("keeps approval status separate from actual payment status", () => {
    expect(paymentDetailMeta.map((item) => item.label)).toEqual([
      "审批状态",
      "实付状态",
      "关联合同版本",
      "责任部门",
      "下一步动作"
    ]);
  });

  it("shows settlement, ratio, account period, and requested amount", () => {
    expect(paymentBaseInfo.map((item) => item.label)).toEqual([
      "付款编号",
      "关联结算",
      "结算状态",
      "付款阶段",
      "付款比例",
      "付款账期",
      "发票要求",
      "申请金额",
      "申请人"
    ]);
  });

  it("shows the full project payment approval chain", () => {
    expect(paymentApprovalSteps.map((step) => step.label)).toEqual([
      "付款申请",
      "综合部主管审批",
      "项目经理审批",
      "财务总监审批",
      "董事长或总经理任一人审批",
      "审批通过"
    ]);
  });

  it("tracks actual payment execution after approval", () => {
    expect(paymentExecutionSteps.map((step) => step.label)).toEqual([
      "已批待付",
      "出纳付款登记",
      "付款凭证上传",
      "财务入账",
      "付款完成"
    ]);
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

  it("states the traceability rules for payment detail", () => {
    expect(paymentTraceRules).toEqual([
      "付款申请来自已生效结算或合同已冻结的付款阶段",
      "实际付款后自动形成来源分摊台账",
      "审批通过进入已批待付",
      "审批通过不等于实际付款完成",
      "实付登记必须上传付款凭证并写入审计日志"
    ]);
  });

  it("builds the payment flow summary from existing detail fields", () => {
    expect(buildPaymentFlowSummary(paymentDetailMeta, paymentBaseInfo)).toEqual([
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

  it("builds the standard detail header from existing backend facts", () => {
    expect(
      buildPaymentDetailHeader(
        "FK-2026-006",
        "FK-2026-006 · 5月材料结算付款申请",
        paymentDetailMeta,
        paymentExecutionSteps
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
  });

  it("organizes the long detail into the six requested business sections", () => {
    expect(paymentDetailTabs.map((tab) => tab.label)).toEqual([
      "原单与附件",
      "流程",
      "凭证资料",
      "实付与入账",
      "关联记录",
      "审计"
    ]);
  });

  it("formats execution coverage paidAt in Beijing date without wrapping executionCode", () => {
    const detailPage = readFileSync(new URL("./PaymentDetailPage.vue", import.meta.url), "utf8");
    expect(detailPage).toContain("paidAt: formatBeijingDate(row.paidAt)");
    expect(detailPage).toContain("formatBeijingDateTime(row.paidAtRaw, { seconds: true })");
    const executionCodeCol = paymentExecutionCoverageColumns.find((col) => col.colKey === "executionCode");
    expect(executionCodeCol?.width).toBeGreaterThanOrEqual(164);
  });

  it("verifies download streams before showing success, deduplicates evidence downloads and blocked notices", () => {
    const detailPage = readFileSync(new URL("./PaymentDetailPage.vue", import.meta.url), "utf8");
    expect(detailPage).toContain("apiFetch(ticket.downloadUrl, { maxRetries: 0 })");
    expect(detailPage).toContain("saveBlob(blob, ticket.fileName || \"付款凭证\")");
    expect(detailPage).not.toContain("openUrlInNewTab(apiDownloadUrl");
    expect(detailPage).toContain("payment-evidence-cards");
    expect(detailPage).toContain("UNIFIED_EXECUTION_READONLY_NOTICE");
    expect(detailPage).toContain("paymentUniqueDisabledReasons");
    expect(detailPage).toContain("paymentUniqueBlockedReasons");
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
});
