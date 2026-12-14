import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const source = readFileSync(
  fileURLToPath(new URL("./HomePage.vue", import.meta.url)),
  "utf8"
);
const groups = readFileSync(
  fileURLToPath(new URL("./HomeActionGroups.vue", import.meta.url)),
  "utf8"
);
const projects = readFileSync(
  fileURLToPath(new URL("./HomeProjectSection.vue", import.meta.url)),
  "utf8"
);

describe("home page information architecture (UI-01/UI-02/UI-03)", () => {
  it("puts the personal todo list before projects and new-business entry, with action groups outside filters", () => {
    const workItems = source.indexOf("<JgLedgerCard");
    const filterBarEnd = source.indexOf("</JgFilterBar>");
    const actionGroups = source.indexOf("<HomeActionGroups");
    const projectSection = source.indexOf("<HomeProjectSection");
    const launcher = source.indexOf("<BusinessLauncher");
    expect(workItems).toBeGreaterThan(-1);
    expect(source).toContain(":tabs=\"workItemTabs\"");
    expect(source).toContain("<JgFilterBar");
    expect(filterBarEnd).toBeGreaterThan(workItems);
    expect(actionGroups).toBeGreaterThan(filterBarEnd);
    expect(projectSection).toBeGreaterThan(actionGroups);
    expect(launcher).toBeGreaterThan(projectSection);
    expect(source.indexOf("id=\"new-business\"")).toBeGreaterThan(projectSection);
  });

  it("shows the workbench title without header actions", () => {
    expect(source).toContain('<JgPageHeader title="工作台" />');
    expect(source).not.toContain("startNewBusiness");
    expect(source).not.toContain('@click="loadSummary"');
    expect(source).toContain('@action="loadSummary"');
  });

  it("renders action groups with counts, summaries and direct links", () => {
    expect(groups).toContain("home-action-group__count");
    expect(groups).toContain("group.countText");
    expect(groups).toContain("group.items");
    expect(groups).toContain("item.targetPath");
    expect(groups).toContain("查看全部");
    expect(groups).toContain("前往办理");
    expect(source).toContain(":groups=\"actionGroups\"");
    expect(source).toContain("@view-all=\"viewGroup\"");
    expect(source).toContain("filters.group = groupKey");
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

  it("keeps desktop table and mobile cards on the same data", () => {
    expect(source).toContain("<t-table");
    expect(source).toContain('class="home-item-card"');
    expect(source).toContain('v-for="row in visibleRows"');
    expect(source).toContain(":data=\"visibleRows\"");
    expect(source).not.toContain('title="草稿较多"');
    expect(source).toContain("展开全部");
  });
});
