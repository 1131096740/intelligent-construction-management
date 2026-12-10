import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { resolveBusinessRecordRoute } from "../lib/business-record-route";

const readPage = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

describe("6 workbench pages ?recordId= deep-link auto-expand and URL cleanup (#670)", () => {
  const workbenches = [
    {
      name: "ClearingWorkbenchPage",
      file: "./clearing/ClearingWorkbenchPage.vue",
      businessType: "clearing_case",
      expectedPath: "/清分工作台",
      routeContext: { projectId: "proj-1" }
    },
    {
      name: "CompanyTransferPage",
      file: "./fund-movements/CompanyTransferPage.vue",
      businessType: "company_transfer",
      expectedPath: "/公司互转台账",
      routeContext: { projectId: "proj-1" }
    },
    {
      name: "FundExecutionWorkbenchPage",
      file: "./fund-executions/FundExecutionWorkbenchPage.vue",
      businessType: "fund_execution_case",
      expectedPath: "/资金执行案件",
      routeContext: { projectId: "proj-1" }
    },
    {
      name: "ProjectFundDisputeWorkbenchPage",
      file: "./project-fund-disputes/ProjectFundDisputeWorkbenchPage.vue",
      businessType: "project_fund_dispute",
      expectedPath: "/一般争议资金",
      routeContext: { projectId: "proj-1" }
    },
    {
      name: "NecessaryExpenseReserveWorkbenchPage",
      file: "./necessary-expense-reserves/NecessaryExpenseReserveWorkbenchPage.vue",
      businessType: "necessary_expense_reserve",
      expectedPath: "/必要费用准备",
      routeContext: { projectId: "proj-1" }
    },
    {
      name: "HistoryExpensePage",
      file: "./projects/HistoryExpensePage.vue",
      businessType: "history_expense_batch",
      expectedPath: "/历史费用核实入账",
      routeContext: { projectId: "proj-1" }
    }
  ] as const;

  for (const workbench of workbenches) {
    it(`${workbench.name} resolves ?recordId= route, auto-expands target detail, cleans URL on close, and forbids <t-drawer>`, () => {
      const resolved = resolveBusinessRecordRoute(
        workbench.businessType,
        "rec-123",
        workbench.routeContext
      );
      expect(resolved).toEqual({
        path: workbench.expectedPath,
        query: {
          projectId: "proj-1",
          recordId: "rec-123"
        }
      });

      const source = readPage(workbench.file);
      expect(source).toContain("readSingleRouteQuery");
      expect(source).toContain("clearRouteQueryKeys");
      expect(source).toContain('"recordId"');
      expect(source).toContain("<JgBusinessRecordLink");
      expect(source).not.toMatch(/<t-drawer\b/u);
    });
  }

  it("CompanyTransferPage preserves legacy ?transferId= compatibility alongside ?recordId=", () => {
    const source = readPage("./fund-movements/CompanyTransferPage.vue");
    expect(source).toContain("route.query.recordId");
    expect(source).toContain("route.query.transferId");
    expect(source).toContain('clearRouteQueryKeys(router, route, ["recordId", "transferId"])');
  });

  it("ProjectFundDisputeWorkbenchPage and NecessaryExpenseReserveWorkbenchPage open full detail via JgFullscreenActionPage, probe cross-project when projectId omitted, and clean state on project switch", () => {
    const dispute = readPage("./project-fund-disputes/ProjectFundDisputeWorkbenchPage.vue");
    const reserve = readPage("./necessary-expense-reserves/NecessaryExpenseReserveWorkbenchPage.vue");
    expect(dispute).toContain("<JgFullscreenActionPage");
    expect(dispute).toContain("closeEntryDetail");
    expect(dispute).toContain("resolveDeepLinkedRecord");
    expect(dispute).toContain('detailVisible.value = false;');
    expect(reserve).toContain("<JgFullscreenActionPage");
    expect(reserve).toContain("closeEntryDetail");
    expect(reserve).toContain("resolveDeepLinkedRecord");
    expect(reserve).toContain('detailVisible.value = false;');
  });

  it("ClearingWorkbenchPage syncs selectedProjectId on cross-project deep-link and HistoryExpensePage probes scopes & resets tab on project switch", () => {
    const clearing = readPage("./clearing/ClearingWorkbenchPage.vue");
    expect(clearing).toContain("loaded.projectId && loaded.projectId !== selectedProjectId.value");
    expect(clearing).toContain("selectedProjectId.value = loaded.projectId;");

    const history = readPage("./projects/HistoryExpensePage.vue");
    expect(history).toContain("resolveDeepLinkedBatch");
    expect(history).toContain('if (historyTab.value === "detail")');
    expect(history).toContain('historyTab.value = "batches";');
  });
});
