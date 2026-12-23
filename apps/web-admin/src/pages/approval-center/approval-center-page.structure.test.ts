import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("./ApprovalCenterPage.vue", import.meta.url), "utf8");

describe("ApprovalCenterPage 1440px first-screen columns, URL query & quick presets", () => {
  it("wires useUrlTableQuery with canonical reset and quick filter presets", () => {
    expect(source).toContain("useUrlTableQuery");
    expect(source).toContain("useUrlQuerySync");
    expect(source).toContain("只看逾期");
    expect(source).toContain("待复核/归档");
    expect(source).toContain(':show-reset="true"');
    expect(source).toContain('@reset="resetFilters"');
    expect(source).toContain('readSingleRouteQuery(route.query, "projectId")');
    expect(source).toContain('normalizeLegacyProject: () => ""');
  });

  it("reorders default visible columns and keeps project/payee/handler visible by default", () => {
    expect(source).toContain("schemaVersion: 3");
    expect(source).toContain("approvalCenterDesktopColumns.value");
    expect(source).toContain("projectName: { defaultVisible: true, defaultWidth: 180, minWidth: 140 }");
    expect(source).toContain("payeeName: { defaultVisible: true, defaultWidth: 164, minWidth: 132 }");
    expect(source).toContain("handlerName: { defaultVisible: true, defaultWidth: 116, minWidth: 96 }");
    const orderMatch = source.match(
      /const APPROVAL_CENTER_FIRST_SCREEN_ORDER = \[([\s\S]*?)\];/
    );
    expect(orderMatch).not.toBeNull();
    const order = Array.from(orderMatch?.[1].matchAll(/"([^"]+)"/g) ?? []).map((m) => m[1]);
    expect(order.slice(0, 7)).toEqual([
      "businessCode",
      "status",
      "amountText",
      "currentNode",
      "summary",
      "businessTypeLabel",
      "submittedAt"
    ]);
    expect(order.at(-1)).toBe("operation");
    expect(source).not.toContain('v-show="!compactRecords || mobileFiltersExpanded"');
  });

  it("hides continuous approval controls and empty quick filter capsules when pending approval count is zero", () => {
    expect(source).toContain("showContinuousApprovalControls");
    expect(source).toContain("pendingApprovalTotal.value > 0");
    expect(source).toContain('v-if="!compactRecords && showAnyQuickChips"');
    expect(source).toContain('v-if="compactRecords && showAnyQuickChips"');
    expect(source).toContain('v-if="showOverdueQuickChip"');
    expect(source).toContain('v-if="showApprovalGroupQuickChip"');
    expect(source).toContain('v-if="showReviewGroupQuickChip"');
  });

  it("integrates unified ApprovalWithdrawDialog and broadcasts jg-work-items-sync on withdrawal", () => {
    expect(source).toContain("ApprovalWithdrawDialog");
    expect(source).toContain("withdrawApprovalInstance");
    expect(source).toContain("enrichStartedByMeRowsWithWithdraw");
    expect(source).toContain("broadcastWorkItemsMutated");
    expect(source).toContain("撤回审批");
  });
});
