import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync(
  new URL("./FundExecutionWorkbenchPage.vue", import.meta.url),
  "utf8"
);
const routes = readFileSync(
  new URL("../../routes/route-records.ts", import.meta.url),
  "utf8"
);
const navMenu = readFileSync(
  new URL("../../routes/navigation-menu.ts", import.meta.url),
  "utf8"
);

describe("fund execution workbench structure", () => {
  it("renders only server Chinese summaries and keeps technical ids out of fields", () => {
    expect(page).toContain("银行流水候选");
    expect(page).toContain("option.summary");
    expect(page).toContain("plan.summary");
    expect(page).not.toMatch(/v-model="[^"]*(?:observationId|fundExecutionId|targetExecutionId)/u);
    expect(page).not.toContain("手填编号");
  });

  it("flattens every resolution line axis but hides classification for reversals", () => {
    expect(page).toContain("flattenClassificationPlan");
    expect(page).toContain("caseAllowsClassification");
    expect(page).toContain("反向执行沿用原分类");
    expect(page).toContain("updateFundExecutionReversalReason");
    expect(page).toContain("修改反向执行原因");
    expect(page).toContain("targetSelectionRef");
    expect(page).not.toContain("targetExecutionId");
  });

  it("treats a returned revision as an editable draft and never renders its opaque caseRef", () => {
    expect(page).not.toContain("review_returned");
    expect(page).not.toContain("{{ row.caseRef }}");
    expect(page).not.toContain("{{ selectedCase.caseRef }}");
  });

  it("does not leave a stray text node after either radio group", () => {
    expect(page).not.toMatch(/<\/t-radio-group>\s*>/u);
  });

  it("registers a role-controlled route without putting a case identifier in the URL", () => {
    expect(navMenu).toContain('label: "银行流水认领"');
    expect(navMenu).toContain('path: "/资金执行案件"');
    expect(routes).toContain('path: "资金执行案件"');
    expect(routes).not.toContain('path: "资金执行案件/:caseId"');
  });

  it("mounts ApprovalProgressPanel in the case detail view using fund_execution_case and caseRef (caseKey)", () => {
    expect(page).toContain('import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";');
    expect(page).toContain("<ApprovalProgressPanel");
    expect(page).toContain('v-if="caseHasApprovalHistory(selectedCase)"');
    expect(page).toContain('business-type="fund_execution_case"');
    expect(page).toContain(':business-id="selectedCase.caseRef"');
    expect(page).toContain("row.status !== \"draft\" || Boolean(row.approvalStatusLabel)");
    expect(page).not.toContain("|| row.revision > 1");
    expect(page).not.toContain("四轴分类明细");
    expect(page).not.toContain("逐轴分类方案");
    expect(page).not.toContain("不可变正式后果");
    expect(page).not.toContain("短效选择凭据");
  });

  it("uses JgLedgerTable + useTablePreferences with createdAt 提交时间 header and enriched summary/classification cells", () => {
    expect(page).toContain("<JgLedgerTable");
    expect(page).toContain('pageId: "fund-execution-ledger"');
    expect(page).toContain("JgLedgerSummaryCell");
    expect(page).toContain('{ key: "createdAt", label: "提交时间"');
    expect(page).not.toContain('title: "更新时间"');
  });

  it("hides 新建流水认领单 and skips finance-only option probes for read-only executives", () => {
    expect(page).toContain("FUND_EXECUTION_READ_ROLE_KEYS");
    expect(page).toContain('"general_manager"');
    expect(page).toContain('"deputy_general_manager"');
    expect(page).toContain("if (canManageFundExecution.value)");
    expect(page).toContain('v-if="canCreateExecution"');
    expect(page).toContain("if (!canCreateExecution.value) return;");
  });
});
