import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { TransferRow } from "../../api/company-transfer.api";
import {
  classifyCompanyTransferStatus,
  COMPANY_TRANSFER_STATUS_OPTIONS,
  filterCompanyTransferRows,
  resolveCompanyTransferStatusTone
} from "./company-transfer-filter.helpers";

function makeTransfer(overrides: Partial<TransferRow> = {}): TransferRow {
  return {
    id: "tr-1",
    code: "HZ-20261220-001",
    kind: "inter_company_transfer",
    kindLabel: "公司间互转",
    status: "pending_approval",
    statusLabel: "待财务主管审批",
    sourceCompany: "贵州建工总公司",
    destinationCompany: "昆明路桥分公司",
    sourceScope: "昆明高铁站前工程 · 工程款资金",
    destinationScope: "昆明高铁站前工程 · 调入资金",
    amountYuan: "80000.00",
    reason: "昆明项目临时周转调拨",
    currentHandlerNames: ["张三"],
    approvalActions: [{ actorName: "王经办", action: "submit" }],
    registeredExecutions: [],
    ...overrides
  } as TransferRow;
}

describe("company-transfer-filter.helpers", () => {
  it("classifies transfer statuses and maps semantic tones accurately", () => {
    expect(COMPANY_TRANSFER_STATUS_OPTIONS.map((item) => item.value)).toEqual([
      "",
      "draft",
      "pending",
      "approved",
      "in_progress",
      "completed",
      "returned_funds",
      "rejected",
      "abandoned"
    ]);
    expect(classifyCompanyTransferStatus("draft")).toBe("draft");
    expect(classifyCompanyTransferStatus("pending_approval")).toBe("pending");
    expect(classifyCompanyTransferStatus("approved_pending_execution")).toBe("approved");
    expect(classifyCompanyTransferStatus("approved", "已批待执行")).toBe("approved");
    expect(classifyCompanyTransferStatus("partially_executed")).toBe("in_progress");
    expect(classifyCompanyTransferStatus("approved", "部分执行")).toBe("in_progress");
    expect(classifyCompanyTransferStatus("approved", "已出款待到账")).toBe("in_progress");
    expect(classifyCompanyTransferStatus("completed")).toBe("completed");
    expect(classifyCompanyTransferStatus("approved", "执行完成")).toBe("completed");
    expect(classifyCompanyTransferStatus("approved", "已按实结清（余款已作废）")).toBe("completed");
    expect(classifyCompanyTransferStatus("approved", "款项已退回")).toBe("returned_funds");
    expect(classifyCompanyTransferStatus("abandoned", "已整单作废")).toBe("abandoned");
    expect(classifyCompanyTransferStatus("returned_for_revision")).toBe("rejected");
    expect(classifyCompanyTransferStatus("withdrawn")).toBe("abandoned");

    expect(resolveCompanyTransferStatusTone("completed")).toBe("success");
    expect(resolveCompanyTransferStatusTone("approved", "执行完成")).toBe("success");
    expect(resolveCompanyTransferStatusTone("approved", "已按实结清（余款已作废）")).toBe("success");
    expect(resolveCompanyTransferStatusTone("approved", "已出款待到账")).toBe("primary");
    expect(resolveCompanyTransferStatusTone("approved", "款项已退回")).toBe("warning");
    expect(resolveCompanyTransferStatusTone("abandoned", "已整单作废")).toBe("default");
    expect(resolveCompanyTransferStatusTone("approved_pending_payment")).toBe("primary");
    expect(resolveCompanyTransferStatusTone("pending_approval")).toBe("warning");
    expect(resolveCompanyTransferStatusTone("returned")).toBe("danger");
    expect(resolveCompanyTransferStatusTone("draft")).toBe("default");
  });

  it("filters rows by multi-term keyword across code, source/destination company, scope, reason, and actor plus status bucket", () => {
    const rows = [
      makeTransfer({
        id: "tr-1",
        code: "HZ-20261220-001",
        status: "pending_approval",
        sourceCompany: "贵州建工总公司",
        destinationCompany: "昆明路桥分公司",
        sourceScope: "昆明高铁站前工程",
        reason: "临时周转调拨",
        currentHandlerNames: ["张三"]
      }),
      makeTransfer({
        id: "tr-2",
        code: "HZ-20261220-002",
        status: "completed",
        statusLabel: "已完成",
        sourceCompany: "昆明路桥分公司",
        destinationCompany: "大理市政公司",
        sourceScope: "大理市政道路项目",
        reason: "材料款内部结算",
        approvalActions: [{ actorName: "李四" } as NonNullable<TransferRow["approvalActions"]>[number]]
      }),
      makeTransfer({
        id: "tr-3",
        code: "HZ-20261220-003",
        status: "returned",
        statusLabel: "已退回待修改",
        sourceCompany: "贵州建工总公司",
        destinationCompany: "大理市政公司",
        sourceScope: "大理市政道路项目",
        reason: "补充银行回单",
        registeredExecutions: [{ executedByName: "王五" } as NonNullable<TransferRow["registeredExecutions"]>[number]]
      })
    ];

    expect(filterCompanyTransferRows(rows, { keyword: "", status: "" }).map((r) => r.id)).toEqual([
      "tr-1",
      "tr-2",
      "tr-3"
    ]);
    expect(filterCompanyTransferRows(rows, { keyword: "HZ-20261220-002", status: "" }).map((r) => r.id)).toEqual([
      "tr-2"
    ]);
    expect(filterCompanyTransferRows(rows, { keyword: "贵州建工 大理市政", status: "" }).map((r) => r.id)).toEqual([
      "tr-3"
    ]);
    expect(filterCompanyTransferRows(rows, { keyword: "李四 材料款", status: "completed" }).map((r) => r.id)).toEqual([
      "tr-2"
    ]);
    expect(filterCompanyTransferRows(rows, { keyword: "昆明", status: "pending" }).map((r) => r.id)).toEqual([
      "tr-1"
    ]);
    expect(filterCompanyTransferRows(rows, { keyword: "王五", status: "rejected" }).map((r) => r.id)).toEqual([
      "tr-3"
    ]);
  });

  it("P1-D: isolates approved + 执行完成 / 已出款待到账 / 款项已退回 into accurate buckets without leaking into approved filter", () => {
    const prodLikeRows = [
      makeTransfer({ id: "tr-exec-done", status: "approved", statusLabel: "执行完成" }),
      makeTransfer({ id: "tr-in-transit", status: "approved", statusLabel: "已出款待到账" }),
      makeTransfer({ id: "tr-returned-funds", status: "approved", statusLabel: "款项已退回" }),
      makeTransfer({ id: "tr-pending-exec", status: "approved", statusLabel: "已批待执行" }),
      makeTransfer({ id: "tr-short-closed", status: "approved", statusLabel: "已按实结清（余款已作废）" })
    ];

    expect(filterCompanyTransferRows(prodLikeRows, { keyword: "", status: "completed" }).map((r) => r.id)).toEqual([
      "tr-exec-done",
      "tr-short-closed"
    ]);
    expect(filterCompanyTransferRows(prodLikeRows, { keyword: "", status: "in_progress" }).map((r) => r.id)).toEqual([
      "tr-in-transit"
    ]);
    expect(filterCompanyTransferRows(prodLikeRows, { keyword: "", status: "returned_funds" }).map((r) => r.id)).toEqual([
      "tr-returned-funds"
    ]);
    expect(filterCompanyTransferRows(prodLikeRows, { keyword: "", status: "approved" }).map((r) => r.id)).toEqual([
      "tr-pending-exec"
    ]);
  });

  it("wires JgFilterBar, JgMobileRecordCard, JgPartyPair, JgAmount, and JgStatusTag in CompanyTransferPage without raw t-tag or warning buttons", () => {
    const source = readFileSync(new URL("./CompanyTransferPage.vue", import.meta.url), "utf8");
    expect(source).toContain("<JgFilterBar");
    expect(source).toContain('filter-mode="server"');
    expect(source).not.toContain('filter-mode="client-all"');
    expect(source).toContain("transfer-filter-select");
    expect(source).toContain("transfer-filter-date");
    expect(source).toContain('data-testid="transfer-page-filter-hint"');
    expect(source).toContain("当前页匹配");
    expect(source).toContain("isMobileApprovalProgressVisible");
    expect(source).toContain("autoShowMobileApprovalProgress");
    expect(source).toContain("formatOnBehalfRepaymentText");
    expect(source).toContain("原债务公司（待核对）");
    expect(source).toContain("退回上一位审批人");
    expect(source).toContain('label: "已到账"');
    expect(source).toContain('label: "已退回"');
    expect(source).toContain("<JgMobileRecordCard");
    expect(source).toContain("<JgPartyPair");
    expect(source).toContain("<JgAmount");
    expect(source).toContain("<JgStatusTag");
    expect(source).toContain("filterCompanyTransferRows");
    expect(source).not.toContain("<t-tag");
    expect(source).not.toMatch(/<t-button[^>]*theme="warning"/u);
  });
});
