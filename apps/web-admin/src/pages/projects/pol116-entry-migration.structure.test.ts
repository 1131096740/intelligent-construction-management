import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function read(relativePath: string) {
  return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

describe("POL-19D unified user entry migration", () => {
  it("uses unified field adapters for construction-enterprise facts and generic takeover", () => {
    const overviewPage = read("./ProjectOperatingOverviewPage.vue");
    const operationsTab = read("./components/ProjectUpstreamAndExpenseTab.vue");
    expect(overviewPage).toContain("<ProjectUpstreamAndExpenseTab");
    expect(operationsTab).toContain("<BusinessEntryForm");
    const takeover = read("./ProjectOperatingTakeoverPage.vue");
    expect(takeover).toContain("<BusinessEntryForm");
    expect(takeover).not.toContain("粘贴 JSON 数组");
  });

  it("migrates clearing fields while retaining the original confirmation capability", () => {
    const clearing = read("../clearing/ClearingWorkbenchPage.vue");
    expect(clearing).toContain("<BusinessEntryForm");
    expect(clearing).toContain(":definition=\"activeConfirmationDefinition\"");
    expect(clearing).toContain('availableActions.includes("clearing.confirm")');
    expect(clearing).not.toContain("冻结业务快照 JSON");
    expect(clearing).not.toContain("来源事件版本 ID");
    expect(clearing).not.toContain("本次分配金额（分）");
    expect(clearing).not.toContain("{{ detail.projectId }}");
    expect(clearing).not.toContain("{{ detail.constructionEnterpriseAssignmentId }}");
    expect(clearing).not.toContain("{{ detail.authoritySnapshotRef }}");
    expect(clearing).not.toContain("authority case");
    expect(clearing).not.toContain("客户端 JSON");
    expect(clearing).toContain("已按系统核验资料冻结");
    expect(clearing).toContain("协议、返还条件和金额上限由系统确认");
  });
});
