import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("./ApprovalCenterPage.vue", import.meta.url), "utf8");

describe("ApprovalCenterPage 1440px first-screen columns, split peek pane, URL query & quick presets", () => {
  it("wires useUrlTableQuery with canonical reset, ?peek sync, and quick filter presets", () => {
    expect(source).toContain("useUrlTableQuery");
    expect(source).toContain("useUrlQuerySync");
    expect(source).toContain('readSingleRouteQuery(route.query, "peek")');
    expect(source).toContain('peek: { type: "string", state: peekRowId, debounceMs: 0 }');
    expect(source).toContain("只看逾期");
    expect(source).toContain("待复核/归档");
    expect(source).toContain(':show-reset="true"');
    expect(source).toContain('@reset="resetFilters"');
    expect(source).toContain('readSingleRouteQuery(route.query, "projectId")');
    expect(source).toContain('normalizeLegacyProject: () => ""');
  });

  it("sets schemaVersion 6 with business-first 7 bilateral columns including 经办与提交 (1168px total <= 1183px), JgPartyPair, JgAmount, summaryTags, and optional atomic columns in column settings", () => {
    expect(source).toContain("schemaVersion: 6");
    expect(source).toContain("approvalCenterDesktopColumns.value");
    expect(source).toContain('summary: { label: "事由与归属", defaultWidth: 252, minWidth: 204, defaultVisible: true }');
    expect(source).toContain('parties: { label: "交易双方", defaultWidth: 224, minWidth: 188, defaultVisible: true }');
    expect(source).toContain('amountText: { label: "金额（元）", defaultWidth: 114, minWidth: 100, defaultVisible: true }');
    expect(source).toContain('submittedAt: { label: "经办与提交", defaultWidth: 148, minWidth: 140, defaultVisible: true }');
    expect(source).toContain('currentNode: { label: "当前待办人", defaultWidth: 122, minWidth: 108, defaultVisible: true }');
    expect(source).toContain('status: { label: "状态 / 进度", defaultWidth: 144, minWidth: 136, defaultVisible: true }');
    expect(source).toContain("<JgPartyPair");
    expect(source).toContain("<JgAmount");
    expect(source).toContain("normalizeApprovalAmount(row.amountText)");
    expect(source).toContain("hide-symbol");
    expect(source).toContain("peoplePrimaryText");
    expect(source).toContain("rowVisibleSummaryTags");
    expect(source).toContain("isSummaryRiskTag");
    expect(source).toContain(':current-user-name="currentUserNameForRow(row)"');
    expect(source).toContain('status-variant="dot"');
    expect(source).toContain('hasVisibleModalDialog()');
    expect(source).toContain("operation: { defaultWidth: 164, minWidth: 156 }");
    expect(source).toContain("projectName: { defaultVisible: false");
    expect(source).toContain("payerName: { defaultVisible: false");
    expect(source).toContain("payeeName: { defaultVisible: false");
    expect(source).toContain("handlerName: { defaultVisible: false");
    expect(source).toContain("purchaserName: { defaultVisible: false");
    expect(source).toContain('businessCode: { label: "单号", defaultVisible: false');
    expect(source).toContain("businessTypeLabel: { defaultVisible: false");
    expect(source).toContain('keyword-placeholder="搜索事由、单号、项目、付款方、收款方、经办人或采购人"');
    const orderMatch = source.match(
      /const APPROVAL_CENTER_FIRST_SCREEN_ORDER = \[([\s\S]*?)\];/
    );
    expect(orderMatch).not.toBeNull();
    const order = Array.from(orderMatch?.[1].matchAll(/"([^"]+)"/g) ?? []).map((m) => m[1]);
    expect(order.slice(0, 6)).toEqual([
      "summary",
      "parties",
      "amountText",
      "submittedAt",
      "currentNode",
      "status"
    ]);
    expect(order.at(-1)).toBe("operation");
    expect(source).not.toContain('v-show="!compactRecords || mobileFiltersExpanded"');
  });

  it("mounts in-page desktop JgApprovalPeekPane split layout with keyboard shortcuts and zero t-drawer", () => {
    expect(source).toContain("<JgApprovalPeekPane");
    expect(source).not.toContain("<t-drawer");
    expect(source).toContain("approval-row--peek-active");
    expect(source).toContain('class="approval-workbench-split"');
    expect(source).toContain("approval-workbench-split--open");
    expect(source).toContain("gap: var(--jg-space-lg);");
    const ledgerCloseIdx = source.indexOf("</JgLedgerCard>");
    const peekMountIdx = source.indexOf("<JgApprovalPeekPane");
    expect(ledgerCloseIdx).toBeGreaterThan(-1);
    expect(peekMountIdx).toBeGreaterThan(ledgerCloseIdx);
    expect(source).toContain(
      "grid-template-columns: minmax(0, 1fr) clamp(var(--jg-layout-review-pane-min), 32vw, var(--jg-layout-review-pane-max));"
    );
    expect(source).toContain("@container jg-page (width >= 1120px)");
    expect(source).toContain("ArrowDown");
    expect(source).toContain("ArrowUp");
    expect(source).toContain("Escape");
  });

  it("eliminates raw t-tag and warning buttons, suppresses duplicate counts, and fixes mobile card navigation & rejection alert", () => {
    expect(source).not.toMatch(/<t-tag(?=\s|\/?>)/u);
    expect(source).not.toContain('theme="warning"');
    expect(source).toContain("<JgStatusTag");
    expect(source).toContain(':total-content="false"');
    expect(source).toContain(':risk="row.overdue || row.isRejected"');
    expect(source).toContain(':new-tab="false"');
    expect(source).toContain("approval-mobile-rejected");
    expect(source).toContain("shouldShowParallelCompletionText");
  });

  it("uses a single continuous approval button without toggle switch or row-click queue hijacking", () => {
    expect(source).toContain("showContinuousApprovalControls");
    expect(source).toContain("isEligibleForContinuousApproval");
    expect(source).toContain("开始连续审批（当前筛选");
    expect(source).toContain("开始连续审批（${actionablePendingRows.value.length}）");
    expect(source).toContain("continuousApproval.startBatch");
    expect(source).not.toContain("continuousApprovalMode");
    expect(source).not.toContain("readContinuousApprovalPreference");
    expect(source).not.toContain("saveContinuousApprovalPreference");
    expect(source).not.toContain("handleRowLinkClick");
    expect(source).not.toContain("<t-switch");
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

  it("mutually excludes desktop table and mobile cards using compactRecords without desktop double-mount", () => {
    expect(source).toMatch(/<div\s+v-if="!compactRecords"\s+class="approval-table-desktop"/u);
    expect(source).toMatch(/<ul\s+v-if="compactRecords"\s+class="approval-mobile-cards"/u);
    const desktopStyle = source.match(/\.approval-table-desktop\s*\{([^}]*)\}/u)?.[1] ?? "";
    expect(desktopStyle).not.toContain("display: none");
  });

  it("enables JgFilterBar mobile-drawer and 3-second compact JgMobileRecordCard while respecting pageScopedStyleLines <= 238", () => {
    expect(source).toContain("mobile-drawer");
    expect(source).toContain('mobile-drawer-title="筛选审批事项"');
    expect(source).toContain("#mobile-quick");
    expect(source).toContain(':parties="mobileApprovalParties(row)"');
    expect(source).toContain('facts-layout="inline"');
    expect(source).toContain(':footer-meta="mobileApprovalFooterMeta(row)"');
    const style = source.match(/<style[^>]*>([\s\S]*?)<\/style>/i)?.[1] ?? "";
    const nonEmptyStyleLines = style.split(/\r?\n/).filter((line) => line.trim().length > 0).length;
    expect(nonEmptyStyleLines).toBeLessThanOrEqual(238);
  });

  it("implements Plan A 4 active-only tabs, upcoming queue badges + remind action without approve/reject, allActive quick chips, and header 审批归档 link", () => {
    expect(source).toContain('label="审批归档 →"');
    expect(source).toContain('to="/审批单留存"');
    expect(source).toContain("normalizeApprovalCenterTabKey");
    expect(source).toContain("upcomingQueueBadgeText(row)");
    expect(source).toContain("upcomingTurnSubtitle(row)");
    expect(source).toContain('data-testid="approval-row-remind-btn"');
    expect(source).toContain("openProgressDialog(row, true)");
    expect(source).toContain("openProgressDialog(row, isUpcomingRow(row) && canRemindRow(row))");
    expect(source).toContain(':auto-open-remind="progressDialogFocusRemind"');
    expect(source).toContain(':viewer="Boolean(progressDialogRow.viewerOnly)"');
    expect(source).toContain('view: "all_active"');
    expect(source).toContain("我已批·等下游");
    expect(source).toContain("仅查看");
    expect(source).toContain('activeView.value === "pendingApproval" && actionablePendingRows.value.length > 0');
    expect(source).not.toContain('label="同意"');
    expect(source).not.toContain('label="驳回"');
    expect(source).not.toContain("审批通过</t-button>");
  });
});
