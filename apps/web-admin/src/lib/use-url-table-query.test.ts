import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { effectScope, nextTick, reactive, ref } from "vue";
import type { LocationQuery } from "vue-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildCanonicalProjectQuery,
  buildDateRangePreset,
  isDateRangePresetActive,
  resolveCanonicalProjectIdQuery,
  useUrlTableQuery
} from "./use-url-table-query";

const srcRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

describe("use-url-table-query", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("computes Beijing date range presets accurately across month/year boundaries", () => {
    expect(buildDateRangePreset("this_month", "2026-12-20")).toEqual({
      dateFrom: "2026-12-01",
      dateTo: "2026-12-20"
    });
    expect(buildDateRangePreset("last_7_days", "2026-01-03")).toEqual({
      dateFrom: "2025-12-28",
      dateTo: "2026-01-03"
    });
    expect(buildDateRangePreset("last_30_days", "2026-03-10")).toEqual({
      dateFrom: "2026-02-09",
      dateTo: "2026-03-10"
    });
    expect(buildDateRangePreset("this_quarter", "2026-11-18")).toEqual({
      dateFrom: "2026-10-01",
      dateTo: "2026-11-18"
    });
    expect(buildDateRangePreset("this_year", "2026-12-20")).toEqual({
      dateFrom: "2026-01-01",
      dateTo: "2026-12-20"
    });
    expect(isDateRangePresetActive("this_month", "2026-12-01", "2026-12-20", "2026-12-20")).toBe(true);
    expect(isDateRangePresetActive("this_month", "2026-11-01", "2026-12-20", "2026-12-20")).toBe(false);
  });

  it("canonicalizes legacy ?project= into ?projectId= and builds clean canonical queries", () => {
    expect(resolveCanonicalProjectIdQuery({ projectId: "proj-1", project: "legacy-2" })).toBe("proj-1");
    expect(resolveCanonicalProjectIdQuery({ project: "legacy-2" })).toBe("legacy-2");
    expect(resolveCanonicalProjectIdQuery({})).toBe("");

    expect(buildCanonicalProjectQuery("proj-1", { project: "old", status: "effective" })).toEqual({
      projectId: "proj-1",
      status: "effective"
    });
    expect(buildCanonicalProjectQuery("", { project: "old", status: "effective" })).toEqual({
      status: "effective"
    });
  });

  it("hydrates legacy ?project= alias on mount, strips it via router.replace, and supports reset + presets", async () => {
    vi.useFakeTimers();
    const route = reactive({
      path: "/合同台账",
      query: { project: "JGXM-001", q: "钢材", page: "3" } as LocationQuery,
      hash: ""
    });
    const replace = vi.fn((target: { query?: LocationQuery }) => {
      route.query = { ...(target.query ?? {}) };
      return Promise.resolve();
    });

    const keyword = ref("");
    const projectId = ref("");
    const status = ref("all");
    const page = ref(1);
    const onExternalSync = vi.fn();

    const scope = effectScope();
    let tableQuery!: ReturnType<typeof useUrlTableQuery>;
    scope.run(() => {
      tableQuery = useUrlTableQuery({
        route,
        router: { replace } as unknown as Parameters<typeof useUrlTableQuery>[0]["router"],
        keyword,
        projectId,
        page,
        fields: {
          status: {
            type: "enum",
            state: status,
            allowed: ["all", "effective", "pending"],
            defaultValue: "all",
            debounceMs: 0
          }
        },
        normalizeLegacyProject: (raw) => (raw === "JGXM-001" ? "proj-uuid-1" : raw),
        onExternalSync
      });
    });

    await nextTick();
    expect(projectId.value).toBe("proj-uuid-1");
    expect(keyword.value).toBe("钢材");
    expect(page.value).toBe(3);
    expect(route.query).toEqual({
      projectId: "proj-uuid-1",
      q: "钢材",
      page: "3"
    });
    expect(route.query.project).toBeUndefined();
    expect(tableQuery.activeProjectIdQuery.value).toBe("proj-uuid-1");

    // Quick preset resets page to 1 and flushes immediately
    const afterApply = vi.fn();
    tableQuery.applyPreset(
      () => {
        status.value = "effective";
      },
      { afterApply }
    );
    expect(status.value).toBe("effective");
    expect(page.value).toBe(1);
    expect(afterApply).toHaveBeenCalledTimes(1);
    expect(route.query).toEqual({
      projectId: "proj-uuid-1",
      q: "钢材",
      status: "effective"
    });

    // External legacy ?project= navigation updates projectId and strips alias
    route.query = { project: "JGXM-001", status: "pending" };
    await nextTick();
    expect(projectId.value).toBe("proj-uuid-1");
    expect(status.value).toBe("pending");
    expect(route.query.project).toBeUndefined();
    expect(route.query.projectId).toBe("proj-uuid-1");

    // One-click reset restores defaults and flushes cleanly
    const afterReset = vi.fn();
    tableQuery.resetFilters(undefined, { afterReset });
    expect(keyword.value).toBe("");
    expect(projectId.value).toBe("");
    expect(status.value).toBe("all");
    expect(page.value).toBe(1);
    expect(route.query).toEqual({});
    expect(afterReset).toHaveBeenCalledTimes(1);

    scope.stop();
  });

  it("supports preserving selected keys on reset and debounces keyword edits", async () => {
    vi.useFakeTimers();
    const route = reactive({
      path: "/财务报表中心",
      query: { tab: "projects", q: "一期" } as LocationQuery,
      hash: ""
    });
    const replace = vi.fn((target: { query?: LocationQuery }) => {
      route.query = { ...(target.query ?? {}) };
      return Promise.resolve();
    });

    const tab = ref("counterparties");
    const keyword = ref("");
    const mode = ref("all");

    const scope = effectScope();
    let tableQuery!: ReturnType<typeof useUrlTableQuery>;
    scope.run(() => {
      tableQuery = useUrlTableQuery({
        route,
        router: { replace } as unknown as Parameters<typeof useUrlTableQuery>[0]["router"],
        keyword,
        keywordDebounceMs: 200,
        fields: {
          tab: {
            type: "enum",
            state: tab,
            allowed: ["counterparties", "projects", "companies", "overhead"],
            defaultValue: "counterparties",
            keepDefault: true,
            debounceMs: 0
          },
          mode: {
            type: "enum",
            state: mode,
            allowed: ["all", "self_operated_general_contractor", "external_construction_enterprise"],
            defaultValue: "all",
            debounceMs: 0
          }
        }
      });
    });

    expect(tab.value).toBe("projects");
    expect(keyword.value).toBe("一期");

    keyword.value = "二期";
    await nextTick();
    expect(replace).not.toHaveBeenCalled();
    vi.advanceTimersByTime(220);
    expect(replace).toHaveBeenCalledTimes(1);
    expect(route.query).toEqual({ tab: "projects", q: "二期" });

    tableQuery.resetFilters(undefined, { preserveKeys: ["tab"] });
    expect(tab.value).toBe("projects");
    expect(keyword.value).toBe("");
    expect(mode.value).toBe("all");
    expect(route.query).toEqual({ tab: "projects" });

    scope.stop();
  });

  it("keeps ?project= name filter isolated from projectId when normalizeLegacyProject returns empty with stripLegacyProjectAlias false", async () => {
    const route = reactive({
      path: "/审批中心",
      query: { project: "某项目" } as LocationQuery,
      hash: ""
    });
    const replace = vi.fn((target: { query?: LocationQuery }) => {
      route.query = { ...(target.query ?? {}) };
      return Promise.resolve();
    });

    const projectName = ref("某项目");
    const projectId = ref("");

    const scope = effectScope();
    scope.run(() => {
      useUrlTableQuery({
        route,
        router: { replace } as unknown as Parameters<typeof useUrlTableQuery>[0]["router"],
        projectId,
        stripLegacyProjectAlias: false,
        normalizeLegacyProject: () => "",
        fields: {
          project: { type: "string", state: projectName, debounceMs: 0 }
        }
      });
    });

    await nextTick();
    expect(projectName.value).toBe("某项目");
    expect(projectId.value).toBe("");
    expect(route.query).toEqual({ project: "某项目" });
    expect(replace).not.toHaveBeenCalled();

    scope.stop();
  });

  it("is wired into ContractListPage, SettlementListPage, ApprovalCenterPage, and finance-reports tabs", () => {
    const targets = [
      "pages/contracts/ContractListPage.vue",
      "pages/settlements/SettlementListPage.vue",
      "pages/approval-center/ApprovalCenterPage.vue",
      "pages/finance-reports/components/CounterpartyGlobalLedgerTab.vue",
      "pages/finance-reports/components/ProjectsOverviewComparisonTab.vue",
      "pages/finance-reports/components/CompaniesMatrixTab.vue",
      "pages/finance-reports/components/CompanyOverheadTab.vue"
    ];
    for (const relPath of targets) {
      const source = fs.readFileSync(path.join(srcRoot, relPath), "utf8");
      expect(source, `${relPath} should wire useUrlTableQuery`).toContain("useUrlTableQuery");
    }
  });
});
