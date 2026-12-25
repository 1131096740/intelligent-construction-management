import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  normalizeSafeInternalPath,
  resolveCostAttributionRecordTarget,
  resolveFinancingQuotaUsageTarget,
  resolveHistoryExpenseRowTarget,
  resolveNextProjectTableSort
} from "./project-ledger-table.helpers";

const readLocal = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

describe("project ledger table helpers and Batch 3 JgLedgerTable migrations", () => {
  it("handles smooth desc -> undefined -> asc transitions for default-DESC tables and restores default-ASC", () => {
    const defaultDesc = { key: "createdAt", direction: "desc" as const };
    expect(resolveNextProjectTableSort(undefined, defaultDesc, defaultDesc)).toEqual({
      key: "createdAt",
      direction: "asc"
    });
    expect(
      resolveNextProjectTableSort(
        { sortBy: "createdAt", descending: true },
        { key: "createdAt", direction: "asc" },
        defaultDesc
      )
    ).toEqual({ key: "createdAt", direction: "desc" });

    const defaultAsc = { key: "rowNo", direction: "asc" as const };
    expect(
      resolveNextProjectTableSort(
        undefined,
        { key: "rowNo", direction: "desc" },
        defaultAsc
      )
    ).toEqual(defaultAsc);
  });

  it("validates safe internal paths and rejects protocol-relative or external URLs", () => {
    expect(normalizeSafeInternalPath("/付款管理/pay-1")).toBe("/付款管理/pay-1");
    expect(normalizeSafeInternalPath("  /费用与报销/exp-1?tab=detail  ")).toBe(
      "/费用与报销/exp-1?tab=detail"
    );
    expect(normalizeSafeInternalPath("//evil.example/x")).toBeNull();
    expect(normalizeSafeInternalPath("https://evil.example/x")).toBeNull();
    expect(normalizeSafeInternalPath("")).toBeNull();
    expect(normalizeSafeInternalPath(null)).toBeNull();
  });

  it("resolves financing quota usage record targets from backend targetPath or businessType fallback", () => {
    expect(
      resolveFinancingQuotaUsageTarget(
        {
          targetPath: "/付款管理/pay-100",
          businessType: "payment_request",
          businessId: "11111111-1111-4111-8111-111111111111"
        },
        "proj-1"
      )
    ).toBe("/付款管理/pay-100");

    expect(
      resolveFinancingQuotaUsageTarget(
        {
          targetPath: null,
          businessType: "expense_claim",
          businessId: "exp-200"
        },
        "proj-1"
      )
    ).toBe("/费用与报销/exp-200");

    expect(
      resolveFinancingQuotaUsageTarget(
        {
          targetPath: "//malicious",
          businessType: "unknown_type",
          businessId: "id-1"
        },
        "proj-1"
      )
    ).toBeNull();
  });

  it("resolves cost attribution record targets and safely degrades to null when no linkable source exists", () => {
    expect(
      resolveCostAttributionRecordTarget(
        { targetPath: "/费用与报销/exp-9", sourceType: "expense_claim", sourceBusinessId: "exp-9" },
        "proj-1"
      )
    ).toBe("/费用与报销/exp-9");

    expect(
      resolveCostAttributionRecordTarget(
        { targetPath: null, sourceType: "spot_procurement_payment", sourceBusinessId: "sp-9" },
        "proj-1"
      )
    ).toBe("/零星材料付款/sp-9");

    expect(
      resolveCostAttributionRecordTarget(
        { targetPath: null, sourceType: "expense_claim", sourceBusinessId: null },
        "proj-1"
      )
    ).toBeNull();
  });

  it("resolves history expense row targets for posted project and company rows", () => {
    expect(
      resolveHistoryExpenseRowTarget(
        { targetPath: "/费用与报销/exp-55", generatedFactId: "fact-1" },
        { scopeKind: "project", projectId: "proj-1" }
      )
    ).toBe("/费用与报销/exp-55");

    expect(
      resolveHistoryExpenseRowTarget(
        { targetPath: null, generatedFactId: "fact-1" },
        { scopeKind: "project", projectId: "proj-1" }
      )
    ).toEqual({
      path: "/项目经营",
      query: { projectId: "proj-1", tab: "overview" }
    });

    expect(
      resolveHistoryExpenseRowTarget(
        { targetPath: null, generatedFactId: "fact-2" },
        { scopeKind: "company", companyEntityId: "co-1" }
      )
    ).toEqual({
      path: "/资金账户",
      query: { tab: "company", account: "company:co-1" }
    });

    expect(
      resolveHistoryExpenseRowTarget(
        { targetPath: null, generatedFactId: null },
        { scopeKind: "project", projectId: "proj-1" }
      )
    ).toBeNull();
  });

  it("removes all ellipsis: true from ProjectContractsTabPanel and migrates to JgLedgerTable", () => {
    const source = readLocal("./components/ProjectContractsTabPanel.vue");
    expect(source).not.toContain("ellipsis: true");
    expect(source).not.toContain("<t-table");
    expect(source).toContain("<JgLedgerTable");
    expect(source).toContain('pageId: "project-contracts-applications"');
    expect(source).toContain('key: "applicantName"');
    expect(source).toContain('key: "createdAt"');
    expect(source).toContain('@sort-change="handleAppSortChange"');
  });

  it("eliminates shortId/UUID truncation in ProjectFinancingQuotaPanel and uses JgBusinessRecordLink + JgLedgerSummaryCell", () => {
    const source = readLocal("./components/ProjectFinancingQuotaPanel.vue");
    expect(source).not.toContain("shortId");
    expect(source).not.toContain("<t-table");
    expect(source.match(/<JgLedgerTable\b/g)?.length).toBe(2);
    expect(source).toContain("<JgBusinessRecordLink");
    expect(source).toContain('<JgLedgerSummaryCell :text="row.summary"');
    expect(source).toContain('pageId: "project-financing-quota-ledger"');
    expect(source).toContain('pageId: "project-financing-quota-usage-ledger"');
    expect(source).not.toContain("auth.user");
  });

  it("upgrades ProjectPublicCashCostAttributionPanel codes to JgBusinessRecordLink and JgLedgerTable", () => {
    const source = readLocal("./components/ProjectPublicCashCostAttributionPanel.vue");
    expect(source).not.toContain("<t-table");
    expect(source.match(/<JgLedgerTable\b/g)?.length).toBe(2);
    expect(source.match(/<JgBusinessRecordLink\b/g)?.length).toBe(4);
    expect(source).toContain("resolveCostAttributionRecordTarget");
    expect(source).toContain("<JgLedgerSummaryCell");
  });

  it("migrates ProjectUpstreamAndExpenseTab, AffiliateBusinessLedgerPanel, HistoryExpensePage, ProjectOperatingTakeoverPage, and ProjectRosterPage to JgLedgerTable", () => {
    const upstreamTab = readLocal("./components/ProjectUpstreamAndExpenseTab.vue");
    expect(upstreamTab).not.toContain("<t-table");
    expect(upstreamTab.match(/<JgLedgerTable\b/g)?.length).toBe(2);
    expect(upstreamTab).toContain('pageId: "project-expense-ledger"');
    expect(upstreamTab).toContain('key: "reason"');
    expect(upstreamTab).toContain('key: "handlerName"');
    expect(upstreamTab).toContain('<JgLedgerSummaryCell :text="row.reason"');

    const affiliate = readLocal("./components/AffiliateBusinessLedgerPanel.vue");
    expect(affiliate).not.toContain("<t-table");
    expect(affiliate.match(/<JgLedgerTable\b/g)?.length).toBe(3);
    expect(affiliate).toContain('pageId: "affiliate-contract-ledger"');
    expect(affiliate).toContain('pageId: "affiliate-settlement-ledger"');
    expect(affiliate).toContain('pageId: "affiliate-payment-ledger"');

    const history = readLocal("./HistoryExpensePage.vue");
    expect(history).not.toContain("<t-table");
    expect(history.match(/<JgLedgerTable\b/g)?.length).toBe(3);
    expect(history).toContain('key: "payeeName"');
    expect(history).toContain("收款方");
    expect(history).toContain("resolveDetailRowTarget");
    expect(history).toContain("查看原单");

    const takeover = readLocal("./ProjectOperatingTakeoverPage.vue");
    expect(takeover).not.toContain("<t-table");
    expect(takeover.match(/<JgLedgerTable\b/g)?.length).toBe(4);
    expect(takeover).toContain('pageId: "operating-takeover-batches"');
    expect(takeover).toContain('pageId: "operating-takeover-detail-rows"');

    const roster = readLocal("./ProjectRosterPage.vue");
    expect(roster).not.toContain("<t-table");
    expect(roster).toContain("<JgLedgerTable");
    expect(roster).toContain('pageId: "project-roster-ledger"');
    expect(roster).toContain("<JgBusinessRecordLink");
  });
});
