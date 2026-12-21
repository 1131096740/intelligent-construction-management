import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync(new URL("./GlobalSearchPage.vue", import.meta.url), "utf8");
const shell = readFileSync(new URL("../../components/JgWorkbenchShell.vue", import.meta.url), "utf8");
const resultState = readFileSync(new URL("../../components/JgResultState.vue", import.meta.url), "utf8");

describe("global search workbench canary", () => {
  it("uses the shared shell and exposes every result state without changing its read APIs", () => {
    expect(page).toContain("<JgWorkbenchShell");
    expect(page).toContain("<JgResultState");
    expect(page).toContain("fetchContractLedger");
    expect(page).toContain("fetchSettlementLedger");
    expect(page).toContain("fetchPaymentLedger");
    expect(page).toContain("fetchArchives");
    expect(page).not.toContain("fetch(");
  });

  it("keeps shared components on TDesign and existing business compatibility components", () => {
    expect(shell).toContain("<JgPageHeader");
    expect(resultState).toContain("<t-loading");
    expect(resultState).toContain("<t-empty");
    expect(resultState).toContain("<BusinessFeedback");
  });

  it("uses Promise.allSettled with per-section partial failure warning instead of failing all results (P0-25)", () => {
    expect(page).toContain("Promise.allSettled(tasks.map");
    expect(page).toContain("partialWarning");
    expect(page).toContain("重试失败分类");
    expect(page).not.toContain("await Promise.all(tasks)");
  });

  it("shows explicit truncation warning when pageSize 100 results have loaded < total", () => {
    expect(page).toContain("truncatedSections");
    expect(page).toContain("truncationWarning");
    expect(page).toContain('setSectionTruncation("费用报销", res.rows.length, res.pagination?.total)');
    expect(page).toContain('setSectionTruncation("零星采购", res.items.length, res.pagination?.total)');
    expect(page).toContain('setSectionTruncation("综合采购", res.items.length, res.total)');
    expect(page).toContain("部分分类超过 100 条上限");
  });
});
