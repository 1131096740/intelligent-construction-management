import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { adminNavigationItems, webAdminRoutes } from "../../routes/route-records";

const listPage = readFileSync(
  resolve(__dirname, "TemporaryContractAdvanceListPage.vue"),
  "utf8"
);
const detailPage = readFileSync(
  resolve(__dirname, "TemporaryContractAdvanceDetailPage.vue"),
  "utf8"
);

describe("TemporaryContractAdvance web-admin pages (#560)", () => {
  it("registers navigation item and desktop/mobile routes under 财务岗", () => {
    expect(
      adminNavigationItems.some(
        (item) =>
          item.path === "/待补合同暂付款" && item.access === "temporary_contract_advance"
      )
    ).toBe(true);
    const rootChildren = webAdminRoutes.find((r) => r.path === "/")?.children ?? [];
    expect(rootChildren.some((r) => r.path === "待补合同暂付款")).toBe(true);
    expect(rootChildren.some((r) => r.path === "待补合同暂付款/:advanceId")).toBe(true);
  });

  it("enforces TDesign-only controls, sensitive dialogs, and overdue red alert UX", () => {
    for (const source of [listPage, detailPage]) {
      expect(source).not.toContain("window.confirm");
      expect(source).not.toContain("window.prompt");
      expect(source).not.toMatch(/<button\b/i);
      expect(source).not.toMatch(/<select\b/i);
      expect(source).not.toMatch(/<table\b/i);
      expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }
    expect(listPage).toContain("发起未签合同急付");
    expect(listPage).toContain("超期未补签红警提醒");
    expect(detailPage).toContain("出口一：补签合同转挂（主出口）");
    expect(detailPage).toContain("出口二：对方退款核销");
    expect(detailPage).toContain("出口三：转为无合同费用");
    expect(detailPage).toContain("<SensitiveActionDialog");
  });

  it("integrates the unified server form draft box in the create dialog and list header", () => {
    expect(listPage).toContain("<JgFormDraftListPanel");
    expect(listPage).toContain('form-key="temporary_contract_advance"');
    expect(listPage).toContain("<JgFormDraftBar");
    expect(listPage).toContain("useServerFormDraft");
    expect(listPage).toContain('formKey: "temporary_contract_advance"');
    expect(listPage).toContain("requestCloseCreateDrawer");
    expect(listPage).toContain("draftRecheckWarnings");
    expect(listPage).toContain("await formDraft.consumeDraft()");
    expect(listPage).toContain("存稿并录下一笔");
    expect(listPage).toContain("formDraft.saveDraftAndStartNext(");
  });

  it("mounts ApprovalProgressPanel for both the main advance and submitted expense conversions, with approval actions above progress and viewport-aware sticky bar", () => {
    expect(detailPage).toContain('import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";');
    expect(detailPage).toContain('business-type="temporary_contract_advance"');
    expect(detailPage).toContain(':business-id="item.id"');
    expect(detailPage).toContain('business-type="temporary_contract_advance_expense_conversion"');
    expect(detailPage).toContain(':business-id="conv.id"');
    expect(detailPage).toContain("conv.status !== 'draft'");

    const approvalCardPos = detailPage.indexOf('ref="mainApprovalSectionRef"');
    const progressPanelPos = detailPage.indexOf("<ApprovalProgressPanel");
    expect(approvalCardPos).toBeGreaterThan(-1);
    expect(progressPanelPos).toBeGreaterThan(approvalCardPos);
    expect(detailPage).toContain("useElementInViewport");
    expect(detailPage).toContain(':hidden-by-target="mainApprovalSectionInView"');
  });

  it("uses plain-Chinese serial approval sequence for new submissions while preserving legacy parallel duty selection", () => {
    expect(listPage).toContain("项目经理 → 合同部主管 → 财务主管 → 董事长/总经理（任一人审批）");
    expect(listPage).not.toContain("多人特批");
    expect(listPage).not.toContain("提交四级特批");
    expect(detailPage).toContain("财务主管 → 董事长/总经理（任一人审批）");
    expect(detailPage).not.toContain("双岗位多人审批");
    expect(detailPage).toContain("<t-radio-group");
    expect(detailPage).toContain("v-model=\"selectedMainDutyNodeIndex\"");
    expect(detailPage).toContain("v-model=\"selectedExpenseDutyNodeIndexes[conv.id]\"");
    expect(detailPage).toContain("v-if=\"canAdjustMainApprovedAmount\"");
    expect(detailPage).toContain("v-if=\"mainRequiresSelfReview\"");
    expect(detailPage).toContain("v-if=\"expenseRequiresSelfReview(conv)\"");
    expect(detailPage).toContain("isMainApprovalParallel");
  });

  it("upgrades attachments, payment vouchers, and refund receipts to JgInlineFileGallery with audit reasons", () => {
    expect(detailPage).toContain("<JgInlineFileGallery");
    expect(detailPage).toContain(':items="attachmentGalleryItems"');
    expect(detailPage).toContain(':items="executionVoucherGalleryMap[exec.id] ?? []"');
    expect(detailPage).toContain(':items="refundVoucherGalleryMap[refund.id] ?? []"');
    expect(detailPage).toContain('download-reason="`下载待补合同暂付款 ${item.code} 依据附件`"');
    expect(detailPage).toContain('download-reason="`下载暂付款 ${item.code} 打款凭证`"');
    expect(detailPage).toContain('download-reason="`下载暂付款 ${item.code} 退款回单`"');
  });

  it("locks anti-overflow responsive ledger layout and JgLedgerTable adoption on TemporaryContractAdvanceListPage", () => {
    expect(listPage).toContain('class="temp-advance-page jg-responsive-ledger"');
    expect(listPage).toContain('class="temp-advance-ledger-card"');
    expect(listPage).toContain("<JgLedgerTable");
    expect(listPage).toContain('table-width-mode="wide"');
    expect(listPage).toContain('pageId: "temporary-contract-advance-ledger"');
    expect(listPage).toContain("schemaVersion: 3");
    expect(listPage).toContain("userId: () => auth.user?.id");
    expect(listPage).toContain("<JgLedgerSummaryCell :text=\"row.expectedContractSummary\"");
    expect(listPage).toContain("<JgLedgerSummaryCell :text=\"row.urgencyReason\"");
    expect(listPage).toContain("#payerCompanyNameSnapshot");
    expect(listPage).toContain("#createdAt");
    expect(listPage).toContain("#updatedAt");
    expect(listPage).not.toContain("ellipsis: true");

    const styleMatch = listPage.match(/<style[^>]*>([\s\S]*?)<\/style>/);
    const style = styleMatch?.[1] ?? "";
    expect(style).not.toMatch(/overflow-x\s*:\s*(?:auto|scroll)/u);
    expect(style).not.toContain("100vw");

    expect(style).toMatch(/\.temp-advance-page\s*\{[^}]*display\s*:\s*grid[^}]*grid-template-columns\s*:\s*minmax\(0,\s*1fr\)[^}]*min-width\s*:\s*0/s);
    expect(style).toMatch(/\.temp-advance-page\s*>\s*\*\s*\{[^}]*min-width\s*:\s*0/s);
    expect(style).toMatch(/\.temp-advance-header__copy\s*\{[^}]*min-width\s*:\s*0/s);
    expect(style).toMatch(/\.temp-advance-kpi-grid\s*\{[^}]*min-width\s*:\s*0/s);
    expect(style).toMatch(/\.temp-advance-ledger-card\s*\{[^}]*max-width\s*:\s*100%[^}]*min-width\s*:\s*0/s);
    expect(style).toMatch(/\.temp-advance-ledger-card\s*:deep\(\.t-card__body\)\s*\{[^}]*min-width\s*:\s*0[^}]*max-width\s*:\s*100%/s);
    expect(style).toMatch(/\.temp-advance-toolbar\s*\{[^}]*grid-template-columns\s*:\s*minmax\(0,\s*1fr\)[^}]*min-width\s*:\s*0/s);
  });

  it("guards mobile loading/empty states, error subtitle, principal return back link, general procurement copy, and approval history null actor", () => {
    expect(listPage).toContain('<t-loading');
    expect(listPage).toContain(':loading="loading"');
    expect(listPage).toContain('<t-empty');
    expect(listPage).toContain("当前条件下暂无暂付款记录");
    expect(detailPage).toContain("loadError ? '' : loading ? '正在加载暂付款详情...' : ''");

    const principalReturnDetail = readFileSync(
      resolve(__dirname, "../funds/FundPrincipalReturnDetailPage.vue"),
      "utf8"
    );
    expect(principalReturnDetail).toContain('back-to="/资金账户?tab=principal-returns"');

    const generalProcDetail = readFileSync(
      resolve(__dirname, "../general-procurement/GeneralProcurementDetailPage.vue"),
      "utf8"
    );
    expect(generalProcDetail).toContain('nodeName.endsWith("审批") ? `等待${nodeName}` : `等待${nodeName}审批`');
    expect(generalProcDetail).toContain("toastWarning(message)");

    const approvalPanel = readFileSync(
      resolve(__dirname, "../../components/ApprovalProgressPanel.vue"),
      "utf8"
    );
    expect(approvalPanel).toContain('entry.actor?.name || "—"');
  });

  it("keeps canVoidApproved isolated from draft editor and wires independent SensitiveActionDialog with reason & password", () => {
    expect(detailPage).toContain('v-if="capabilities?.canRevise || capabilities?.canAbandon"');
    expect(detailPage).not.toContain("canAbandon || capabilities?.canVoidApproved");
    expect(detailPage).toContain(
      'v-if="canExecuteAdvance || detail.executions.length > 0 || capabilities?.canVoidApproved"'
    );
    expect(detailPage).toContain("作废本急付单");
    expect(detailPage).toContain('v-model="voidApprovedDialogVisible"');
    expect(detailPage).toContain(':facts="voidApprovedDialogFacts"');
    expect(detailPage).toContain('reason-label="作废原因"');
    expect(detailPage).toContain("voidApprovedDialogVisible.value = false;");
    expect(detailPage).toContain('voidApprovedError.value = "";');
  });

  it("hides bottom ApprovalProgressPanel document download on abandoned advances (P1-7) and resets return-to-previous refs on advanceId switch (P2-1)", () => {
    expect(detailPage).not.toContain("<ApprovalDocumentDownload");
    expect(detailPage).toContain(":hide-document-download=\"item.status === 'abandoned'\"");
    expect(detailPage).toContain("mainCanReturnToPrevious.value = false;");
    expect(detailPage).toContain("expenseCanReturnToPreviousById.value = {};");
  });

  it("merges status counts into viewTabs, makes KPI cards interactive switchers, and removes duplicate overdue t-alert banner (PR 6B)", () => {
    expect(listPage).not.toContain('title="超期未补签红警提醒"');
    expect(listPage).toContain("selectKpiView('open_unsettled')");
    expect(listPage).toContain("selectKpiView('overdue')");
    expect(listPage).toContain("`全部 ${s.totalCount}`");
    expect(listPage).toContain("`超期红警催办 ${s.overdueCount}`");
  });

  it("keeps existing remote revise attachments previewable without hardcoded canDownload literals and cleans uncommitted session uploads on switch/unmount", () => {
    expect(detailPage).not.toMatch(/canDownload:\s*true/);
    expect(detailPage).toContain("canDownload: Boolean(localFile || !isSessionNew)");
    expect(detailPage).toContain("canDownload: Boolean(execVoucher.value.id)");
    expect(detailPage).toContain("canDownload: Boolean(refundVoucher.value.id)");
    expect(detailPage).toContain("function discardUncommittedTemporaryAdvanceSessionFiles()");

    const resetBlock = detailPage.match(
      /function resetTemporaryAdvanceTransientState\(\)\s*\{([\s\S]*?)\n\}/
    )?.[1] ?? "";
    expect(resetBlock).toContain("discardUncommittedTemporaryAdvanceSessionFiles()");

    const unmountBlock = detailPage.match(
      /onBeforeUnmount\(\(\) => \{([\s\S]*?)\n\}\);/
    )?.[1] ?? "";
    expect(unmountBlock).toContain("discardUncommittedTemporaryAdvanceSessionFiles()");
  });
});
