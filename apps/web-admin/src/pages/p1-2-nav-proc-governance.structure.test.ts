import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

function readRelative(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

describe("PR-P1-2 navigation debt & procurement/admin governance invariants", () => {
  it("removes hardcoded delegation title patch from AdminLayout and uses route meta title", () => {
    const adminLayout = readRelative("../app/AdminLayout.vue");
    expect(adminLayout).not.toContain('if (route.path === "/委托台账")');
    expect(adminLayout).toContain('typeof route.meta.title === "string"');
  });

  it("refactors spot payment tab panel without standalone page header, refresh button, or double ledger shell", () => {
    const workbench = readRelative("./spot-procurement/SpotProcurementWorkbenchPage.vue");
    const panel = readRelative("./spot-procurement/components/SpotProcurementPaymentTabPanel.vue");
    const taskQueue = readRelative("./spot-procurement/components/PaymentTaskQueue.vue");

    expect(workbench).toContain("SpotProcurementPaymentTabPanel");
    expect(workbench).toContain("v-if=\"activeWorkbenchTab === 'requests'\"");
    expect(panel).not.toContain("BusinessPageHeader");
    expect(panel).not.toContain("刷新数据");
    expect(panel).not.toContain("jg-responsive-ledger");
    expect(panel).toContain("<JgFilterBar");
    expect(panel).toContain("<t-pagination");
    expect(taskQueue).toContain('variant="text"');
    expect(taskQueue).not.toContain("当前待办任务");
    expect(taskQueue).not.toContain("payment-task-queue__strip");
  });

  it("fixes ArchiveListPage single-primary header, full select options, and JgFilterBar pagination", () => {
    const archivePage = readRelative("./archives/ArchiveListPage.vue");
    const archiveFileActions = readRelative("./archives/ArchiveFileActions.vue");

    const headerSection = archivePage.slice(0, archivePage.indexOf("</JgPageHeader>"));
    expect(headerSection.match(/theme="primary"/g) ?? []).toHaveLength(1);
    expect(archivePage).toContain("<t-dropdown");
    expect(archivePage).toContain("<JgFilterBar");
    expect(archivePage).toContain("buildArchiveSelectOptions");
    expect(archivePage).toContain("loadFilterProjectOptions");
    expect(archivePage).toContain("<t-pagination");
    expect(archivePage).not.toContain("<details");
    expect(archiveFileActions).toContain("<JgActionButton");
    expect(archiveFileActions).toContain("archiveDownloadActionDisabledReason(row)");
  });

  it("adds inline original voucher preview in SpotProcurementPaymentDetailPage and removes raw status/jargon", () => {
    const paymentDetail = readRelative("./spot-procurement/SpotProcurementPaymentDetailPage.vue");
    const procurementDetail = readRelative("./spot-procurement/SpotProcurementDetailPage.vue");
    const executionDrawer = readRelative("./spot-procurement/components/PaymentExecutionDrawer.vue");
    const roleAddDrawer = readRelative("./organization/components/OrganizationRoleAdditionDrawer.vue");
    const roleRemoveDrawer = readRelative("./organization/components/OrganizationRoleRemovalDrawer.vue");
    const partyCreate = readRelative("./business-parties/BusinessPartyCreatePage.vue");

    expect(paymentDetail).toContain("<JgInlineFileGallery");
    expect(paymentDetail).toContain("executionVoucherGalleryItems");
    expect(paymentDetail).not.toContain(":refresh-key=\"JSON.stringify(detail)\"");
    expect(procurementDetail).not.toContain(":refresh-key=\"JSON.stringify(detail)\"");
    expect(procurementDetail).toContain('approved_pending_payment: "待公司付款"');
    for (const source of [paymentDetail, executionDrawer, roleAddDrawer, roleRemoveDrawer, partyCreate]) {
      expect(source).not.toContain("服务端判定");
      expect(source).not.toContain("服务端事实");
    }
    expect(paymentDetail).not.toContain("同一幂等键");
    expect(executionDrawer).not.toContain("同一幂等键");
    expect(partyCreate).not.toContain("原幂等键");
    expect(partyCreate).not.toContain("所有探针");
  });

  it("folds OrganizationPersonActions into primary detail link + more dropdown with danger items", () => {
    const personActions = readRelative("./organization/components/OrganizationPersonActions.vue");
    expect(personActions).toContain("<t-dropdown");
    expect(personActions).toContain("员工详情");
    expect(personActions).toContain('theme: "error"');
    expect(personActions).toContain("重新启用");
  });

  it("unifies SettingsPage mobile/desktop navItems and moves .node-index styles into ApprovalFlowReadonlyPanel", () => {
    const settingsPage = readRelative("./settings/SettingsPage.vue");
    const approvalPanel = readRelative("./settings/ApprovalFlowReadonlyPanel.vue");

    expect(settingsPage).toContain('v-for="item in navItems"');
    expect(settingsPage).not.toContain("label=\"审批流与字典\"");
    expect(settingsPage).not.toContain(".node-index");
    expect(approvalPanel).toContain(".node-index");
    expect(approvalPanel).toContain("var(--jg-color-brand)");
  });
});
