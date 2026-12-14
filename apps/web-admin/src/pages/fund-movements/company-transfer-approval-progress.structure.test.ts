import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync(
  new URL("./CompanyTransferPage.vue", import.meta.url),
  "utf8"
);

describe("CompanyTransferPage approval progress diagram wiring", () => {
  it("mounts ApprovalProgressPanel with company_transfer businessType and row refresh key", () => {
    expect(page).toContain('import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";');
    expect(page).toContain("<ApprovalProgressPanel");
    expect(page).toContain('business-type="company_transfer"');
    expect(page).toContain(':business-id="r.id"');
    expect(page).toContain(':refresh-key="`${r.id}:${r.status}:${r.approvalActions?.length ?? 0}`"');
  });

  it("auto-shows diagrams on detail or small lists and toggles per-row on larger lists to prevent N+1 storms", () => {
    expect(page).toContain("isTransferDetail.value || visibleRows.value.length <= 5");
    expect(page).toContain("isApprovalProgressVisible(r.id)");
    expect(page).toContain("toggleApprovalProgress(r.id)");
    expect(page).toContain("查看审批流程图");
    expect(page).toContain("收起审批流程图");
    expect(page).toContain("expandedApprovalIds.value = {}");
  });
});
