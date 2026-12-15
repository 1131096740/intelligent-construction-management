import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type {
  ContractTemplateVersionReadModel,
  LayoutTemplateVersionReadModel,
  PublishedStandardClause
} from "../../api/contract-workbench.api";
import {
  CONTRACT_NUMBER_RULE_READONLY_COLUMNS,
  CONTRACT_SCENARIO_READONLY_COLUMNS,
  CONTRACT_TEMPLATE_DETAIL_READONLY_COLUMNS,
  DEFAULT_TEMPLATE_VERSION_SORT,
  LAYOUT_TEMPLATE_READONLY_COLUMNS,
  STANDARD_CLAUSE_READONLY_COLUMNS,
  parseReadonlyTemplateSortContext,
  resolveNextTemplateVersionSort,
  sortContractNumberRuleRows,
  sortContractScenarioRows,
  sortContractTemplateDetailVersions,
  sortLayoutTemplateVersions,
  sortStandardClauseRows,
  type ContractScenarioReadonlyRow
} from "./contract-template-readonly-ledger.config";

const readPage = (file: string) => readFileSync(new URL(`./${file}`, import.meta.url), "utf8");

describe("contract-templates 5 readonly governance pages on JgLedgerTable", () => {
  it("migrates all 5 readonly governance tables to JgLedgerTable + useTablePreferences with summary cells", () => {
    const pages = [
      "ContractScenarioReadonlyPage.vue",
      "StandardClauseReadonlyPage.vue",
      "ContractNumberRuleReadonlyPage.vue",
      "ContractTemplateReadonlyDetailPage.vue",
      "LayoutTemplateReadonlyPage.vue"
    ];
    for (const file of pages) {
      const source = readPage(file);
      expect(source, file).toContain("<JgLedgerTable");
      expect(source, file).toContain("useTablePreferences");
      expect(source, file).toContain("只读查阅");
      expect(source, file).not.toContain("<t-table");
    }

    expect(readPage("ContractScenarioReadonlyPage.vue")).toContain("<JgLedgerSummaryCell");
    expect(readPage("StandardClauseReadonlyPage.vue")).toContain("<JgLedgerSummaryCell");
    expect(readPage("ContractTemplateReadonlyDetailPage.vue")).toContain("<JgLedgerSummaryCell");

    for (const cols of [
      CONTRACT_SCENARIO_READONLY_COLUMNS,
      STANDARD_CLAUSE_READONLY_COLUMNS,
      CONTRACT_NUMBER_RULE_READONLY_COLUMNS,
      CONTRACT_TEMPLATE_DETAIL_READONLY_COLUMNS,
      LAYOUT_TEMPLATE_READONLY_COLUMNS
    ]) {
      expect(cols.every((col) => col.ellipsis !== true)).toBe(true);
    }
    expect(CONTRACT_SCENARIO_READONLY_COLUMNS.find((c) => c.key === "mappings")?.cellRole).toBe("summary");
    expect(STANDARD_CLAUSE_READONLY_COLUMNS.find((c) => c.key === "content")?.cellRole).toBe("summary");
  });

  it("cycles versionNo DESC default sort smoothly and sorts all 5 readonly tables", () => {
    const first = resolveNextTemplateVersionSort(
      parseReadonlyTemplateSortContext(undefined),
      DEFAULT_TEMPLATE_VERSION_SORT
    );
    expect(first).toEqual({ key: "versionNo", direction: "asc" });
    expect(resolveNextTemplateVersionSort(parseReadonlyTemplateSortContext(undefined), first)).toEqual(
      DEFAULT_TEMPLATE_VERSION_SORT
    );

    const scenarios: ContractScenarioReadonlyRow[] = [
      { id: "s1", code: "SC-B", name: "场景B", description: "", active: false },
      { id: "s2", code: "SC-A", name: "场景A", description: "", active: true }
    ];
    expect(sortContractScenarioRows(scenarios, { key: "code", direction: "asc" }).map((s) => s.id)).toEqual(["s2", "s1"]);
    expect(sortContractScenarioRows(scenarios, { key: "active", direction: "desc" }).map((s) => s.id)).toEqual(["s2", "s1"]);

    const clauses = [
      { standardClauseVersionId: "c1", code: "CL-02", name: "违约责任", category: "违约", versionNo: 1, title: "T1", content: "正文1" },
      { standardClauseVersionId: "c2", code: "CL-01", name: "付款条款", category: "付款", versionNo: 3, title: "T2", content: "正文2" }
    ] as unknown as PublishedStandardClause[];
    expect(sortStandardClauseRows(clauses, { key: "versionNo", direction: "desc" }).map((c) => c.standardClauseVersionId)).toEqual(["c2", "c1"]);

    const rules = [
      { id: "r1", name: "规则B", pattern: "B-{sequence}" },
      { id: "r2", name: "规则A", pattern: "A-{sequence}" }
    ];
    expect(sortContractNumberRuleRows(rules, { key: "name", direction: "asc" }, () => "全局", () => "全部类型").map((r) => r.id)).toEqual(["r2", "r1"]);

    const tplVersions = [
      { id: "tv1", versionNo: 1, publishedAt: "2026-01-01T00:00:00.000Z" },
      { id: "tv2", versionNo: 2, publishedAt: "2026-02-01T00:00:00.000Z" }
    ] as unknown as ContractTemplateVersionReadModel[];
    expect(sortContractTemplateDetailVersions(tplVersions, null).map((v) => v.versionNo)).toEqual([2, 1]);
    expect(sortContractTemplateDetailVersions(tplVersions, { key: "publishedAt", direction: "asc" }).map((v) => v.versionNo)).toEqual([1, 2]);

    const layoutVersions = [
      { id: "lv1", versionNo: 1, status: "stopped", updatedAt: "2026-01-01T00:00:00.000Z" },
      { id: "lv2", versionNo: 2, status: "published", updatedAt: "2026-02-01T00:00:00.000Z" }
    ] as unknown as LayoutTemplateVersionReadModel[];
    expect(sortLayoutTemplateVersions(layoutVersions, null).map((v) => v.versionNo)).toEqual([2, 1]);
    expect(sortLayoutTemplateVersions(layoutVersions, { key: "updatedAt", direction: "asc" }).map((v) => v.versionNo)).toEqual([1, 2]);
  });
});
