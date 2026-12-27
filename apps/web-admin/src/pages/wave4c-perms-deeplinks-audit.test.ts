import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { revokeApprovalDelegation } from "../api/approval-delegation.api";
import { fetchAuditLogs, fetchFileDownloadAudits } from "../api/workbench-audit.api";
import { canGenerateCounterpartyStatementEligibility } from "./contracts/contract-detail.config";
import { resolveLoanLedgerActionPermissions } from "./loan-ledger/loan-ledger.helpers";
import {
  approvalProgressToApprovalCenterRow,
  filterAndSortApprovalCenterRows,
  readApprovalCenterQuery,
  workItemToApprovalCenterRow
} from "./approval-center/approval-center-view";

function readRelative(path: string): string {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

describe("Wave 4C: permissions, deep-links, delegation revocation audit, and server-side audit sorting", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("grants chairman, general_manager, and deputy_general_manager read-only fund account entry in loan ledger", () => {
    for (const role of ["chairman", "general_manager", "deputy_general_manager"] as const) {
      const perms = resolveLoanLedgerActionPermissions([role]);
      expect(perms.canOpenFundAccounts, `${role} 应能打开资金账户入口`).toBe(true);
      expect(perms.isReadOnly, `${role} 保持只读`).toBe(true);
      expect(perms.canCreateApprovalLoan).toBe(false);
      expect(perms.canCreateInboundAdvance).toBe(false);
    }
  });

  it("restores contract_director eligibility for generating counterparty engineering statement", () => {
    expect(canGenerateCounterpartyStatementEligibility(["contract_director"])).toBe(true);
    expect(canGenerateCounterpartyStatementEligibility(["contract_staff"])).toBe(false);
  });

  it("filters approval center work items and progress rows by URL ?projectId=", () => {
    const parsed = readApprovalCenterQuery({ projectId: "proj-alpha", view: "pendingApproval" });
    expect(parsed.filters.projectId).toBe("proj-alpha");

    const rowAlpha = workItemToApprovalCenterRow({
      id: "approval:1",
      type: "approval",
      title: "合同审批",
      projectId: "proj-alpha",
      projectName: "阿尔法项目",
      businessCode: "HT-001",
      businessType: "contract_version",
      businessId: "cv-1",
      amountText: "100.00",
      currentNode: "财务主管",
      stayedText: "1天",
      nextAction: "审批",
      targetPath: "/合同管理/c-1",
      tone: "primary",
      businessStatus: "approval_pending",
      canHandle: true
    });
    const rowBeta = workItemToApprovalCenterRow({
      id: "approval:2",
      type: "approval",
      title: "合同审批",
      projectId: "proj-beta",
      projectName: "贝塔项目",
      businessCode: "HT-002",
      businessType: "contract_version",
      businessId: "cv-2",
      amountText: "200.00",
      currentNode: "财务主管",
      stayedText: "1天",
      nextAction: "审批",
      targetPath: "/合同管理/c-2",
      tone: "primary",
      businessStatus: "approval_pending",
      canHandle: true
    });
    const filteredWorkItems = filterAndSortApprovalCenterRows(
      [rowAlpha, rowBeta],
      parsed.filters,
      null,
      "pendingApproval"
    );
    expect(filteredWorkItems.map((r) => r.id)).toEqual(["approval:1"]);

    const progressAlpha = approvalProgressToApprovalCenterRow({
      id: "inst-1",
      businessType: "payment_request",
      businessId: "pay-1",
      projectId: "proj-alpha",
      projectName: "阿尔法项目",
      status: "approved",
      currentNodeIndex: 1,
      currentNodeName: "已通过",
      createdAt: "2026-12-20T08:00:00.000Z",
      updatedAt: "2026-12-21T08:00:00.000Z",
      nodes: []
    } as never);
    const progressBeta = approvalProgressToApprovalCenterRow({
      id: "inst-2",
      businessType: "payment_request",
      businessId: "pay-2",
      projectId: "proj-beta",
      projectName: "贝塔项目",
      status: "approved",
      currentNodeIndex: 1,
      currentNodeName: "已通过",
      createdAt: "2026-12-20T08:00:00.000Z",
      updatedAt: "2026-12-21T08:00:00.000Z",
      nodes: []
    } as never);
    const filteredProgress = filterAndSortApprovalCenterRows(
      [progressAlpha, progressBeta],
      { ...parsed.filters, projectId: "proj-beta" },
      null,
      "participated"
    );
    expect(filteredProgress.map((r) => r.id)).toEqual(["inst-2"]);
  });

  it("sends revocation reason in DELETE /approval-delegations/:id body and passes sortBy/sortOrder to audit log APIs", async () => {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ rows: [], total: 0, summary: {} }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        })
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    await revokeApprovalDelegation("del-1", "  提前返岗收回委托  ");
    expect(fetchMock).toHaveBeenLastCalledWith(
      expect.stringContaining("/approval-delegations/del-1"),
      expect.objectContaining({
        method: "DELETE",
        body: JSON.stringify({ reason: "提前返岗收回委托" })
      })
    );

    await fetchAuditLogs({ page: 1, pageSize: 20, sortBy: "actor", sortOrder: "asc" });
    const recentUrl = String(fetchMock.mock.calls.at(-1)?.[0] ?? "");
    expect(recentUrl).toContain("sortBy=actor");
    expect(recentUrl).toContain("sortOrder=asc");

    await fetchFileDownloadAudits({ page: 2, pageSize: 20, sortBy: "fileName", sortOrder: "desc" });
    const downloadUrl = String(fetchMock.mock.calls.at(-1)?.[0] ?? "");
    expect(downloadUrl).toContain("sortBy=fileName");
    expect(downloadUrl).toContain("sortOrder=desc");
  });

  it("converges over-broad frontend write gates and preserves deep-link parameter wiring across pages", () => {
    const externalContractDetail = readRelative("./contracts/ExternalContractDetailPage.vue");
    expect(externalContractDetail).not.toContain("detail.applicantRoleKey === 'contract_director'");

    const fundsWorkbench = readRelative("./funds/FundsWorkbenchPage.vue");
    expect(fundsWorkbench).toMatch(
      /canRegisterConstructionPayment[\s\S]*?\["comprehensive_director",\s*"finance_director"\]/
    );

    const projectOverview = readRelative("./projects/ProjectOperatingOverviewPage.vue");
    expect(projectOverview).not.toMatch(
      /canRecordConstructionPayments = computed\([^;]*actorRoleSet\.value\.has\("finance_staff"\)/
    );
    expect(projectOverview).not.toMatch(
      /canConfirmConstructionDeductionWritten = computed\([^;]*"finance_accountant"/
    );

    const spotPaymentDetail = readRelative("./spot-procurement/SpotProcurementPaymentDetailPage.vue");
    expect(spotPaymentDetail).toContain("isAccountantReadonly");
    expect(spotPaymentDetail).toContain("isAccountantReadonly.value ? null : payment.value?.payerManagement");

    const spotPaymentTab = readRelative("./spot-procurement/components/SpotProcurementPaymentTabPanel.vue");
    expect(spotPaymentTab).toContain("isAccountantReadonly");
    expect(spotPaymentTab).toContain('paymentTaskRoute(row.currentTask.key) === "payer"');

    const delegationPage = readRelative("./delegations/DelegationListPage.vue");
    expect(delegationPage).toContain("async function confirmRevoke(payload?: { reason?: string })");
    expect(delegationPage).toContain("revokeApprovalDelegation(id, reason)");

    const auditPage = readRelative("./audit/AuditLogPage.vue");
    expect(auditPage).toContain("sortBy: activeSort.key");
    expect(auditPage).toContain("sortOrder: activeSort.direction");
    expect(auditPage).not.toContain("sortAuditLogRows(");
    expect(auditPage).not.toContain("sortFileDownloadAuditRows(");

    // Deep-link URL param consumers
    expect(readRelative("./funds/InternalBankLedgerPage.vue")).toContain('readSingleRouteQuery(initialRouteQuery, "projectId")');
    expect(readRelative("./contracts/components/FullContractLedgerPanel.vue")).toContain('readSingleRouteQuery(route.query, "projectId")');
    expect(readRelative("./settlements/components/FullSettlementLedgerPanel.vue")).toContain('readSingleRouteQuery(route.query, "projectId")');
    expect(readRelative("./temporary-contract-advances/TemporaryContractAdvanceListPage.vue")).toContain('readSingleRouteQuery(route.query, "projectId")');
    expect(readRelative("./contracts/ContractLegacyDebtOffsetListPage.vue")).toContain('readSingleRouteQuery(route.query, "q")');
    expect(readRelative("./spot-procurement/SpotProcurementWorkbenchPage.vue")).toContain('projectId: { type: "string", state: toRef(filters, "projectId")');
    expect(readRelative("./finance-reports/components/CounterpartyGlobalLedgerTab.vue")).toContain('tab: "advance-receipts"');
    expect(readRelative("./funds/FundAccountsPage.vue")).toContain(':initial-project-id="routeProjectId"');
    expect(readRelative("./funds/FundAdvanceReceiptsPanel.vue")).toContain("initialProjectId?: string");
    expect(readRelative("./fund-flow/FundFlowPage.vue")).toContain("route.query.projectId");
    expect(readRelative("./approval-center/ApprovalCenterPage.vue")).toContain("projectId: syncedApprovalProjectId.value.trim()");
    expect(readRelative("./payments/PaymentListPage.vue")).toContain("route.query.payment");
    expect(readRelative("./fund-movements/FundMovementPage.vue")).toContain('readSingleRouteQuery(route.query, "recordId")');
    expect(readRelative("./fund-executions/FundExecutionWorkbenchPage.vue")).toContain('readSingleRouteQuery(route.query, "projectId")');
  });
});
