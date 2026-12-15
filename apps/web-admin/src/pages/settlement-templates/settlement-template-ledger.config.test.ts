import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type {
  SettlementTemplateReadModel,
  SettlementTemplateVersionReadModel
} from "../../api/settlement-template.api";
import {
  DEFAULT_SETTLEMENT_TEMPLATE_SORT,
  DEFAULT_SETTLEMENT_VERSION_SORT,
  SETTLEMENT_TEMPLATE_LIST_COLUMNS,
  SETTLEMENT_TEMPLATE_READONLY_COLUMNS,
  filterSettlementTemplateVersions,
  filterSettlementTemplates,
  parseSettlementTemplateSortContext,
  resolveNextSettlementTemplateSort,
  sortSettlementTemplateVersions,
  sortSettlementTemplates
} from "./settlement-template-ledger.config";

const listSource = readFileSync(new URL("./SettlementTemplateListPage.vue", import.meta.url), "utf8");
const readonlySource = readFileSync(new URL("./SettlementTemplateReadonlyPage.vue", import.meta.url), "utf8");

describe("settlement-templates ledger tables, search & sorting", () => {
  it("migrates list & readonly pages to JgLedgerTable + useTablePreferences + JgLedgerSummaryCell + link", () => {
    for (const source of [listSource, readonlySource]) {
      expect(source).toContain("<JgLedgerTable");
      expect(source).toContain("useTablePreferences");
      expect(source).toContain("<JgLedgerSummaryCell");
      expect(source).not.toContain("<t-table");
    }
    expect(listSource).toContain('template #templateName="{ row }"');
    expect(listSource).toContain("<JgBusinessRecordLink");
    expect(listSource).toContain('v-model="keyword"');
    expect(readonlySource).toContain("只读查阅");
    expect(SETTLEMENT_TEMPLATE_LIST_COLUMNS.find((c) => c.key === "compatibility")?.cellRole).toBe("summary");
    expect(SETTLEMENT_TEMPLATE_READONLY_COLUMNS.find((c) => c.key === "compatibility")?.cellRole).toBe("summary");
  });

  it("filters and sorts settlement templates and versions with smooth default-desc toggle", () => {
    const first = resolveNextSettlementTemplateSort(
      parseSettlementTemplateSortContext(undefined),
      DEFAULT_SETTLEMENT_TEMPLATE_SORT,
      DEFAULT_SETTLEMENT_TEMPLATE_SORT
    );
    expect(first).toEqual({ key: "updatedAt", direction: "asc" });
    expect(
      resolveNextSettlementTemplateSort(
        parseSettlementTemplateSortContext(undefined),
        first,
        DEFAULT_SETTLEMENT_TEMPLATE_SORT
      )
    ).toEqual(DEFAULT_SETTLEMENT_TEMPLATE_SORT);

    const v1: SettlementTemplateVersionReadModel = {
      id: "v1",
      templateId: "t1",
      versionNo: 1,
      status: "draft",
      draftRevision: 1,
      compatibleContractTypeKeys: ["material_purchase"],
      compatibleAmountRoles: [],
      compatiblePricingModes: [],
      hasPreviewXlsx: false,
      hasPreviewPdf: false,
      publishedAt: "2026-01-05T00:00:00.000Z"
    } as unknown as SettlementTemplateVersionReadModel;
    const v2: SettlementTemplateVersionReadModel = {
      id: "v2",
      templateId: "t2",
      versionNo: 2,
      status: "published",
      draftRevision: 2,
      compatibleContractTypeKeys: [],
      compatibleAmountRoles: ["included"],
      compatiblePricingModes: [],
      hasPreviewXlsx: true,
      hasPreviewPdf: true,
      publishedAt: "2026-02-05T00:00:00.000Z"
    } as unknown as SettlementTemplateVersionReadModel;

    const templates: SettlementTemplateReadModel[] = [
      { id: "t1", code: "JS-MAT", name: "材料结算模板", updatedAt: "2026-01-10T00:00:00.000Z", versions: [v1] } as unknown as SettlementTemplateReadModel,
      { id: "t2", code: "JS-LAB", name: "劳务结算模板", updatedAt: "2026-02-10T00:00:00.000Z", versions: [v2] } as unknown as SettlementTemplateReadModel
    ];

    expect(filterSettlementTemplates(templates, "材料").map((t) => t.id)).toEqual(["t1"]);
    expect(filterSettlementTemplates(templates, "已发布").map((t) => t.id)).toEqual(["t2"]);
    expect(sortSettlementTemplates(templates, null).map((t) => t.id)).toEqual(["t2", "t1"]);
    expect(sortSettlementTemplates(templates, { key: "latestVersion", direction: "asc" }).map((t) => t.id)).toEqual(["t1", "t2"]);

    expect(filterSettlementTemplateVersions([v1, v2], "均已留存").map((v) => v.id)).toEqual(["v2"]);
    expect(sortSettlementTemplateVersions([v1, v2], DEFAULT_SETTLEMENT_VERSION_SORT).map((v) => v.versionNo)).toEqual([2, 1]);
    expect(sortSettlementTemplateVersions([v1, v2], { key: "publishedAt", direction: "asc" }).map((v) => v.versionNo)).toEqual([1, 2]);
  });
});
