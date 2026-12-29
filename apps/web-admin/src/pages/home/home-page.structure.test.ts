import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const source = readFileSync(
  fileURLToPath(new URL("./HomePage.vue", import.meta.url)),
  "utf8"
);
const handlingStrip = readFileSync(
  fileURLToPath(new URL("./HomeHandlingFocusStrip.vue", import.meta.url)),
  "utf8"
);
const projects = readFileSync(
  fileURLToPath(new URL("./HomeProjectSection.vue", import.meta.url)),
  "utf8"
);
const roleOverview = readFileSync(
  fileURLToPath(new URL("./HomeRoleOverview.vue", import.meta.url)),
  "utf8"
);

describe("home page information architecture (UI-01/UI-02/UI-03)", () => {
  it("puts the personal todo list with inline action-group chips before projects and drawer-only business launcher", () => {
    const workItems = source.indexOf("<JgLedgerCard");
    const actionGroupChips = source.indexOf('data-testid="home-action-group-chips"');
    const filterBar = source.indexOf("<JgFilterBar");
    const filterBarEnd = source.indexOf("</JgFilterBar>");
    const projectSection = source.indexOf("<HomeProjectSection");
    const launcher = source.indexOf("<HomeBusinessLauncher");
    expect(workItems).toBeGreaterThan(-1);
    expect(source).toContain(":tabs=\"workItemTabs\"");
    expect(actionGroupChips).toBeGreaterThan(workItems);
    expect(filterBar).toBeGreaterThan(actionGroupChips);
    expect(filterBarEnd).toBeGreaterThan(filterBar);
    expect(source).not.toContain("<HomeActionGroups");
    expect(source).not.toContain("HomeActionGroups");
    expect(projectSection).toBeGreaterThan(filterBarEnd);
    expect(launcher).toBeGreaterThan(projectSection);
    expect(source).toContain('v-if="isDrawerNav"');
    expect(source.indexOf("id=\"new-business\"")).toBeGreaterThan(projectSection);
  });

  it("shows the home title without header actions", () => {
    expect(source).toContain('<JgPageHeader title="首页" />');
    expect(source).toContain('title="我的待办"');
    expect(source).toContain('aria-label="我的待办"');
    expect(source).not.toContain("startNewBusiness");
    expect(source).not.toContain('@click="loadSummary"');
    expect(source).toContain('@action="loadSummary"');
  });

  it("embeds action-group quick filter chips in the pending todo panel and removes duplicate advanced group select", () => {
    expect(source).toContain('data-testid="home-action-group-chips"');
    expect(source).toContain("buildHomeActionGroupChips");
    expect(source).toContain("selectActionGroupChip");
    expect(source).toContain("{{ chip.label }} ({{ chip.count }})");
    expect(source).not.toContain('aria-label="按分组筛选"');
    expect(source).not.toContain("按办理动作看待办");
  });

  it("shows the project area with a project operations entry", () => {
    expect(source).toContain("<HomeProjectSection");
    expect(projects).toContain("我的项目");
    expect(projects).toContain("emit('open', project.id)");
    expect(projects).not.toContain("openWorkbench");
    expect(projects).toContain("project.code");
    expect(source).toContain("fetchProjects");
    expect(source).toContain("openProject");
  });

  it("keeps tab counts and writes queue and filters into the route query", () => {
    expect(source).toContain("label: queue.tabLabel");
    expect(source).toContain("readHomeWorkItemQuery(route.query");
    expect(source).toContain("homeWorkItemQuery({");
    expect(source).toContain("router.replace({ path: route.path, query })");
    expect(source).toContain("filters.group");
    expect(source).toContain("keywordQuerySyncTimer");
    expect(source).toContain("onBeforeUnmount");
  });

  it("uses JgLedgerTable with useTablePreferences, JgLedgerSummaryCell, and removes fixed row-height truncation", () => {
    expect(source).toContain("<JgLedgerTable");
    expect(source).toContain('pageId: "home-work-items"');
    expect(source).toContain("schemaVersion: 2");
    expect(source).toContain("userId: () => auth.user?.id");
    expect(source).toContain(":preferences=\"tablePrefs\"");
    expect(source).toContain("<JgLedgerSummaryCell :text=\"row.summaryText\" />");
    expect(source).toContain("@sort-change=\"handleTableSortChange\"");
    expect(source).toContain("@reset-preferences=\"handleResetTablePreferences\"");
    expect(source).not.toContain("height: 54px");
    expect(source).not.toContain("ellipsis: true");
    expect(source).not.toContain("rowHeight: 54");
    expect(source).not.toMatch(/\.work-items-panel :deep\(\.t-table th\)[\s\S]{0,160}overflow-wrap:\s*anywhere/);
  });

  it("keeps desktop table and mobile cards on the same data with enriched business fields", () => {
    expect(source).toContain("<JgLedgerTable");
    expect(source).toContain('class="home-item-card"');
    expect(source).toContain('v-for="row in visibleRows"');
    expect(source).toContain(":data=\"visibleRows\"");
    expect(source).toContain('v-if="row.mobileSummaryText"');
    expect(source).toContain("<dt>事由</dt>");
    expect(source).toContain("<dt>收款人/相对方</dt>");
    expect(source).toContain("<dt>经办人</dt>");
    expect(source).toContain("<dt>提交时间</dt>");
    expect(source).toContain("row.proxyApplicantNote");
    expect(source).not.toContain('title="草稿较多"');
    expect(source).toContain("展开全部");
  });

  it("prevents narrow 1920px project cards, single-card 768px dead space, and sub-44px tablet touch targets", () => {
    expect(projects).toContain("grid-template-columns: repeat(auto-fit, minmax(min(300px, 100%), 1fr));");
    expect(projects).not.toContain("auto-fill");
    expect(source).toContain("home-item-cards--single");
    expect(source).toContain("visibleRows.length === 1");
    expect(source).toContain("@media (max-width: 1023px), (pointer: coarse)");
  });

  it("mounts the 7-persona overview and guards project card clicks by project_workbench access", () => {
    expect(source).toContain("<HomeRoleOverview");
    expect(source).toContain('hasNavigationEntryAccess("project_workbench"');
    expect(source).toContain(':can-open="canOpenProjectOverview"');
    expect(source).toContain("if (!canOpenProjectOverview.value) return;");
    expect(projects).toContain('v-if="canOpen"');
    expect(projects).toContain("home-projects__card--readonly");
  });

  it("omits empty contract classification on mobile cards, deduplicates launcher paths, and renders role-aware empty CTA", () => {
    expect(source).toContain('v-if="row.contractRelationshipLabel && row.contractRelationshipLabel.trim()"');
    expect(source).not.toContain('{{ row.contractRelationshipLabel || "—" }}</div>');
    expect(source).toContain(":exclude-paths=\"launcherExcludePaths\"");
    expect(source).toContain(":empty-actions=\"emptyStateCopy.actions\"");
    expect(source).not.toContain('aria-label="按分组筛选"');
    expect(source).toContain('aria-label="按状态筛选"');
    expect(source).toContain('aria-label="按排序方式筛选"');
  });

  it("unifies mobile work item cards onto JgMobileRecordCard without applying mono font to Chinese labels, and removes duplicate queue stats from HomeRoleOverview", () => {
    expect(source).toContain("<JgMobileRecordCard");
    expect(source).toContain('class="jg-mono-code home-item-code"');
    expect(source).not.toMatch(/\.home-item-meta[\s\S]{0,120}--jg-font-family-mono/);
    expect(roleOverview).not.toContain("home-role-overview__stats");
    expect(roleOverview).not.toContain("home-role-stat");
    expect(roleOverview).toContain("home-role-overview__actions");
  });

  it("keeps <=767px mobile first screen deduplicated with dual approval/handling metrics, signed-upload focus strip, 4-column shortcuts, 4-equal queue tabs, and same-tab navigation", () => {
    expect(source).toContain('data-testid="home-mobile-hero"');
    expect(source).toContain('data-testid="home-mobile-approval-card"');
    expect(source).toContain('data-testid="home-mobile-hero-metrics"');
    expect(source).toContain('data-testid="home-mobile-handling-count"');
    expect(source).toContain('data-testid="home-mobile-handling-btn"');
    expect(source).toContain("<HomeHandlingFocusStrip");
    expect(handlingStrip).toContain('data-testid="home-handling-focus-strip"');
    expect(handlingStrip).toContain('data-testid="home-handling-direct-upload-link"');
    expect(handlingStrip).toContain('data-testid="home-handling-upload-filter-btn"');
    expect(source).toContain("进入连续审批 ›");
    expect(source).toContain("待我办理");
    expect(source).toContain('data-testid="home-mobile-overdue-badge"');
    expect(source).not.toContain('data-testid="home-mobile-top3-list"');
    expect(source).not.toContain('data-testid="home-mobile-stats-3"');
    expect(source).toContain('data-testid="home-mobile-finance-grid"');
    expect(source).toContain("财务报表");
    expect(source).toContain("内部银行");
    expect(source).toContain("资金流水");
    expect(source).toContain("付款台账");
    expect(source).toContain(':new-tab="!isMobile"');
    expect(source).toContain("if (isMobile.value)");
    expect(source).toContain("grid-template-columns: repeat(4, minmax(0, 1fr))");
  });

  it("uses buildMobileHomeHeroSummary and gates paymentPriority & group filter UI on pending queue", () => {
    expect(source).toContain("buildMobileHomeHeroSummary(workItems.value, pendingRows.value)");
    expect(source).toContain('activeQueue.value === "pending" && filters.paymentPriority');
    expect(source).toContain('activeQueue.value === "pending" && filters.group');
  });

  it("clears the signed-upload banner status filter when switching top action-group chips so pending tabs never intersect to zero rows", () => {
    const fnMatch = source.match(
      /function selectActionGroupChip\([^)]*\)\s*\{([\s\S]*?)\n\}/
    );
    expect(fnMatch, "selectActionGroupChip 函数应存在").not.toBeNull();
    const fnBody = fnMatch![1];
    expect(fnBody).toContain('filters.status === "待上传双签件"');
    expect(fnBody).toContain('filters.status = ""');
  });
});
