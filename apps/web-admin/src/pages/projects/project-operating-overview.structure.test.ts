import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildProfitAndLossItems } from "./project-operating-metrics";

const readLocal = (relativePath: string) =>
  readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");

const source = readLocal("./ProjectOperatingOverviewPage.vue");
const metricsSource = readLocal("./project-operating-metrics.ts");
const executivePanelSource = readLocal("./components/ProjectExecutiveSummaryPanel.vue");
const drilldownPanelSource = readLocal("./components/ProjectContractDrilldownTable.vue");
const costAttributionPanelSource = readLocal("./components/ProjectPublicCashCostAttributionPanel.vue");
const operationsTabSource = readLocal("./components/ProjectUpstreamAndExpenseTab.vue");

const allOperatingVueSources = [
  { name: "ProjectOperatingOverviewPage.vue", content: source },
  { name: "ProjectExecutiveSummaryPanel.vue", content: executivePanelSource },
  { name: "ProjectContractDrilldownTable.vue", content: drilldownPanelSource },
  { name: "ProjectPublicCashCostAttributionPanel.vue", content: costAttributionPanelSource },
  { name: "ProjectUpstreamAndExpenseTab.vue", content: operationsTabSource }
];

describe("project operating overview structure", () => {
  it("eliminates all native HTML form/table controls and hardcoded colors across the page and extracted panels", () => {
    for (const file of allOperatingVueSources) {
      const template = file.content.match(/<template[^>]*>([\s\S]*)<\/template>/i)?.[1] ?? "";
      const style = file.content.match(/<style[^>]*>([\s\S]*?)<\/style>/i)?.[1] ?? "";

      expect(template, `${file.name} should not contain native <table`).not.toMatch(/<table\b/i);
      expect(template, `${file.name} should not contain native <button`).not.toMatch(/<button\b/i);
      expect(template, `${file.name} should not contain native <input`).not.toMatch(/<input\b/i);
      expect(template, `${file.name} should not contain native <select`).not.toMatch(/<select\b/i);
      expect(template, `${file.name} should not contain native <textarea`).not.toMatch(/<textarea\b/i);
      expect(template, `${file.name} should not contain native <dialog`).not.toMatch(/<dialog\b/i);
      expect(style, `${file.name} should not contain hardcoded hex colors`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(style, `${file.name} should not contain hardcoded rgb/rgba colors`).not.toMatch(/\brgba?\s*\(/i);
    }
  });

  it("composes the four projection groups through one domain metric panel", () => {
    expect(source.match(/<OperatingMetricPanel\b/g)).toHaveLength(4);
    for (const items of ["receivablePayableItems", "subjectFundsItems", "profitAndLossItems", "evidenceItems"]) {
      expect(source).toContain(`:items="${items}"`);
      expect(source).not.toContain(`v-for="item in ${items}"`);
    }
    const panel = readLocal("./components/OperatingMetricPanel.vue");
    expect(panel).toContain("<t-card");
    expect(panel).toContain("{{ item.label }}");
    expect(panel).toContain("{{ item.value }}");
    expect(panel).toContain("var(--jg-space-lg)");
  });

  it("keeps the default page on a read-only project overview and separates funds handling", () => {
    expect(source).toContain('label="项目概览"');
    expect(source).toContain('label="资金办理"');
    expect(source).toContain("canReadProjectExpenseLedger || canCreateProjectExpense");
    expect(source).toContain('v-model="activeTab"');
    expect(source).toContain("<ProjectExecutiveSummaryPanel");
    expect(source).toContain("<ProjectContractDrilldownTable");
    expect(source).toContain("<ProjectPublicCashCostAttributionPanel");
    expect(source).toContain("<ProjectUpstreamAndExpenseTab");
  });

  it("separates overview, expense-ledger and expense-create capabilities", () => {
    expect(source).toContain("if (canReadProjectOverview.value) {\n      try {\n        nextOverview = await fetchProjectOperatingOverview(projectId);");
    expect(source).toContain("loadOptionalProjectUpstreamFundFacts(\n        projectId");
    expect(source).toContain("canRecordUpstreamFunds.value,\n        fetchProjectUpstreamFundFacts");
    expect(source).toContain("upstreamFundFacts.value = nextUpstreamFundFacts.facts");
    expect(source).toContain("upstreamFundFactsNextCursor.value = nextUpstreamFundFacts.nextCursor");
    expect(source).toContain('@load-more-upstream-fund-facts="loadMoreUpstreamFundFacts"');
    expect(operationsTabSource).toContain("emit('load-more-upstream-fund-facts')");
    expect(source).toContain("pageSize: 50");
    expect(source).not.toContain("overview.value?.upstreamFunds.rows");
    expect(source).toContain("canReadProjectExpenseLedger.value\n        ? fetchProjectExpenseRequests(projectId");
    expect(source).toContain("const canCreateProjectExpense = computed");
    expect(source).toContain('v-if="canCreateProjectExpense"');
    expect(source).toContain("auth.user?.globalRoleKeys.some");
  });

  it("exposes the named construction enterprise deduction entry and drawer", () => {
    expect(source).toContain("登记施工企业扣费");
    expect(source).toContain("ConstructionEnterpriseDeductionDrawer");
    expect(source).toContain('registerConstructionDeduction === "1"');
    expect(source).toContain(':can-confirm-written="canConfirmConstructionDeductionWritten"');
    expect(source).toContain(':can-confirm-oral="canConfirmConstructionDeductionOral"');
  });

  it("serializes the close-profit projection after companion reads complete", () => {
    const companionReadsCompleted = source.indexOf("] = await companionRequests;");
    const closeProfitRead = source.indexOf(
      "const nextCloseProfit = await fetchReconciledProjectCloseProfitWorkbenchWithCapability(projectId)"
    );
    expect(companionReadsCompleted).toBeGreaterThan(-1);
    expect(closeProfitRead).toBeGreaterThan(companionReadsCompleted);
  });

  it("loads the cross-project executive total through one project-set projection", () => {
    expect(source).toContain("await fetchProjectSetOperatingProjection(undefined, 2)");
    expect(source).not.toContain("fetchProjectSetOperatingProjection(\n      projects.value.map");
    expect(source).toContain("buildExecutiveProjectOverview(projection, projects.value)");
    expect(source).not.toContain("projects.value.map((project) => fetchProjectOperatingOverview(project.id))");
    expect(executivePanelSource).toContain("<t-table");
  });

  it("offers all five finance-only detailed exports with password confirmation", () => {
    expect(source).toContain("canExportOperatingProjection && selectedProjectId");
    expect(metricsSource).toContain("project_operating_ledger_detail");
    expect(metricsSource).toContain("construction_enterprise_funds_reconciliation");
    expect(metricsSource).toContain("company_project_funds_subledger");
    expect(metricsSource).toContain("receivable_payable_cashflow_detail");
    expect(metricsSource).toContain("takeover_coverage_evidence_gap");
    expect(source).toContain("downloadOperatingProjectionExport({");
    expect(source).toContain('v-model="operatingExportFrom"');
    expect(source).toContain('v-model="operatingExportTo"');
    expect(source).toContain('v-model="operatingExportStatus"');
    expect(source).toContain("OPERATING_PROJECTION_ROW_STATUS_LABELS");
    expect(source).toContain("occurredFrom: operatingExportFrom.value || undefined");
    expect(source).toContain("occurredTo: operatingExportTo.value || undefined");
    expect(source).toContain("rowStatus: operatingExportStatus.value || undefined");
    expect(source).toContain("var(--jg-export-control-width)");
    expect(source).toContain("var(--jg-export-panel-width)");
    expect(source).toContain(':require-password="true"');
    expect(source).toContain("overview.value?.canExportOperatingProjection === true");
    expect(source).not.toContain(
      "const canExportOperatingProjection = computed(\n  () =>\n    auth.user?.roleKeys"
    );
  });

  it("retires the legacy one-step proxy payment form in favor of the governed fact chain", () => {
    expect(source).toContain('label="施工企业业务接管"');
    expect(source).toContain("<AffiliateCompanyContractPanel");
    expect(source).toContain("<AffiliateBusinessLedgerPanel");
    expect(source).not.toContain("recordProjectProxyPayment");
    expect(source).not.toContain("submitProxyPayment");
    expect(source).not.toContain("总包代付登记");
  });

  it("uses the existing TDesign project selector and project maintenance dialogs", () => {
    expect(source).toContain("<t-select");
    expect(source).toContain("<t-dialog");
    expect(source).toContain("新建项目");
    expect(source).toContain("项目改名");
    expect(source).toContain("更多操作");
  });

  it("defines construction-enterprise paid and project external paid as a non-additive pair", () => {
    expect(metricsSource).toContain("施工企业已付金额（与项目对外支付不可相加）");
    expect(metricsSource).toContain("项目对外支付（施工企业直接付下游 + 我方付下游）");
    expect(metricsSource).toContain("business?.projectExternalPaidCents");
  });

  it("shows confirmed cost by bearing company with an explicit unattributed group and public cash source", () => {
    expect(metricsSource).toContain("costAttribution?.byBearingCompany");
    expect(metricsSource).toContain("待归属成本（承担公司未明）");
    expect(metricsSource).toContain("公共现金支付成本");
  });

  it("drills down downstream unpaid by contract without adding pending states", () => {
    expect(drilldownPanelSource).toContain("按合同查看下游未付");
    expect(drilldownPanelSource).toContain("approvalPending");
    expect(drilldownPanelSource).toContain("approvedPending");
    expect(drilldownPanelSource).toContain("不额外相加");
    expect(source).toContain("overview.contractDrilldown");
    expect(drilldownPanelSource).toContain("不同合同预付与欠款不自动抵扣");
  });

  it("confirms public-cash cost attribution without creating a second cost", () => {
    expect(costAttributionPanelSource).toContain("公共现金成本待归属");
    expect(source).toContain("发起归属");
    expect(source).toContain("确认归属");
    expect(source).toContain("fetchCostAttributions");
    expect(source).toContain("reviewCostAttribution");
  });

  it("marks incomplete data as known-only and never as final profit", () => {
    expect(metricsSource).toContain("当前经营盈亏（已知数，资料待补充）");
    expect(metricsSource).toContain("（已知数，不作为最终利润）");
    expect(metricsSource).toContain("暂不可确认（资料待补充）");
    expect(metricsSource).toContain("projection?.profitAndLoss?.finalConfirmable");
  });

  it.each([
    {
      currentYuan: "40.0000",
      label: "当前经营盈亏（已知数，资料待补充）",
      value: "¥40.00（已知数，不作为最终利润）"
    },
    {
      currentYuan: null,
      label: "当前经营盈亏",
      value: "暂不可确认（资料待核对）"
    }
  ])("shows V2 current profit only when the amount is known ($currentYuan)", ({ currentYuan, label, value }) => {
    const items = buildProfitAndLossItems({
      operatingProjection: {
        integrity: { moneyComplete: false },
        profitAndLoss: {
          currentOperatingProfitCents: null,
          currentOperatingProfitYuan: currentYuan,
          finalConfirmedProfitCents: null,
          finalConfirmable: false
        }
      }
    });
    expect(items).toContainEqual({ label, value });
    expect(items).toContainEqual({
      label: "最终确认盈亏",
      value: "暂不可确认（资料待补充）"
    });
  });

  it("renders the unified projection layers without exposing source identifiers", () => {
    expect(source).toContain("项目应收应付");
    expect(source).toContain("各主体项目资金");
    expect(source).toContain("四层盈亏与可分配上限");
    expect(source).toContain("历史接管与证据完整性");
    expect(metricsSource).toContain("overview?.operatingProjection.operating");
    expect(metricsSource).toContain("overview?.operatingProjection.actualFunds");
    expect(metricsSource).toContain("overview?.operatingProjection?.profitAndLoss");
    expect(metricsSource).toContain("projection?.evidence");
    expect(source).not.toContain("sourceBusinessId");
    expect(source).not.toContain("impactId");
  });

  it("mounts the project operating profile as a dedicated settings entry", () => {
    expect(source).toContain('label="项目设置"');
    expect(source).toContain("<ProjectOperatingProfilePanel");
    expect(source).toContain(':project-id="selectedProjectId"');
  });

  it("reloads the complete operating profile after saving its partial update response", () => {
    const panel = readLocal("./components/ProjectOperatingProfilePanel.vue");
    expect(panel).toContain("await updateProjectOperatingProfile");
    expect(panel).toContain('await load(); if (ownsProject(projectId, expectedGeneration)) ok("项目经营档案已保存")');
    expect(panel).not.toContain("sync(await updateProjectOperatingProfile");
  });

  it("discards stale profile responses after switching projects", () => {
    const panel = readLocal("./components/ProjectOperatingProfilePanel.vue");
    expect(panel).toContain("const expectedProjectId = props.projectId");
    expect(panel).toContain("const requestId = ++loadRequestId");
    expect(panel).toContain("ownsLoad(requestId, expectedProjectId)");
    expect(panel).toContain("updateProjectOperatingProfile(projectId, payload)");
    expect(panel).toContain("addProjectParticipatingCompany(projectId");
    expect(panel).toContain("deactivateProjectParticipatingCompany(projectId");
    expect(panel).toContain("removeProjectParticipatingCompany(projectId");
    expect(panel).toContain("assignProjectConstructionEnterprise(projectId");
    expect(panel).toContain("if (!ownsProject(projectId, expectedGeneration)) return");
    expect(panel).toContain("resetProjectForms(); load()");
  });

  it("shows a future stop date as an arranged stop rather than an active operation", () => {
    const panel = readLocal("./components/ProjectOperatingProfilePanel.vue");
    expect(panel).toContain('row.status === "scheduled_inactive" ? "已安排停止"');
    expect(panel).toContain("row.status === 'active'");
    expect(panel).toContain('row.status === "scheduled_active" ? "待生效"');
  });

  it("separates upstream owner payments, company remittances, deductions, and unresolved differences", () => {
    expect(operationsTabSource).toContain("<BusinessEntryForm");
    expect(source).toContain('"project_upstream_fund_fact"');
    expect(source).toContain("fetchBusinessEntryDefinition(");
    expect(source).toContain("validateBusinessEntryDraft(");
    expect(source).toContain("validateProjectUpstreamFundDraftWithDefinition(");
    expect(source).toContain("readFreshProjectUpstreamFundDefinition(projectId)");
    expect(source).toContain("(candidate.revision ?? candidate.version) !== expectedRevision");
    expect(operationsTabSource).toContain(':options-by-field="receiptEntryOptionsByField"');
    expect(source).toContain("recordProjectUpstreamFundFact");
    expect(source).toContain("confirmProjectUpstreamFundFact");
    expect(source).toContain("<SensitiveActionDialog");
    expect(source).not.toContain("recordProjectReceipt");
    expect(source).not.toContain('value="owner_direct_payment"');
  });

  it("uses readable business selectors instead of editable internal identifiers", () => {
    expect(source).toContain("affiliateCompanyContractId: affiliateCompanyContractSelectOptions.value");
    expect(source).toContain("affiliateSettlementFactId: affiliateSettlementSelectOptions.value");
    expect(source).toContain("invoiceRecordId: invoiceRecordSelectOptions.value");
    expect(source).toContain("upstreamSettlementId: upstreamSettlementSelectOptions.value");
    expect(source).toContain("fetchProjectUpstreamFundReferenceOptions");
    expect(source).not.toMatch(
      /<t-input[\s\S]*?v-model="receiptForm\.(?:affiliateCompanyContractId|affiliateSettlementFactId|invoiceRecordId|upstreamSettlementId)"/
    );
  });

  it("routes pilot projects away from the legacy spot-purchase create option", () => {
    expect(source).toContain("fetchSpotProcurementCapabilities");
    expect(source).toContain("visibleExpenseTypeOptions");
    expect(source).toContain('option.value !== "spot_purchase"');
    expect(source).toContain("spotCapability.enabled");
  });

  it("treats an unsubmitted expense form as local state and guards discarding it", () => {
    expect(source).toContain("useUnsavedChangesGuard");
    expect(source).toContain("expenseFormDirty");
    expect(source).toContain("放弃填写");
    expect(source).toContain("<SensitiveActionDialog");
    expect(source).toContain("不会创建、删除或修改任何系统业务记录");
    expect(source).not.toContain("deleteProjectExpense");
  });

  it("guards project and tab switches before replacing an unfinished expense form", () => {
    expect(source).toContain("const previousProjectId = loadedProjectId.value");
    expect(source).toContain("selectedProjectId.value = previousProjectId");
    expect(source).toContain("if (projectSwitching.value)");
    expect(source).toContain("projectSwitching.value = true");
    expect(source).toContain("await expenseLeaveGuard.requestClose()");
    expect(source).toContain("if (!confirmed) return");
    expect(source).toContain("async function handleOperatingTabChange");
    expect(source).toContain('@change="handleOperatingTabChange"');
  });

  it("never lets capability refresh silently clear a dirty legacy purchase form", () => {
    expect(source).toContain('expenseForm.value.expenseType === "spot_purchase" &&');
    expect(source).toContain("!expenseFormDirty.value");
    expect(source).toContain('expenseForm.value = createProjectExpenseForm("sporadic_payment")');
    expect(source).toContain("syncExpenseFormBaseline()");
  });

  it("separates formal and ended expense records without inventing a persisted draft view", () => {
    expect(operationsTabSource).toContain('value="formal_ledger"');
    expect(operationsTabSource).toContain('value="ended"');
    expect(operationsTabSource).toContain("项目支出提交即进入审批");
    expect(source).toContain("fetchProjectExpenseRequests(projectId, {");
    expect(operationsTabSource).toContain("<t-pagination");
    expect(operationsTabSource).toContain("<JgFilterBar");
    expect(source).toContain('@change-expense-ledger-page="changeExpenseLedgerPage"');
    expect(source).toContain("projectExpenses.value?.statistics");
    expect(source).toContain("正式支出单");
    expect(operationsTabSource).toContain(
      "['approval_pending', 'approved_pending_payment', 'partially_paid', 'paid', 'payment_blocked'].includes"
    );
    expect(operationsTabSource).not.toContain('value="my_drafts"');
    expect(operationsTabSource).not.toContain('value="returned_for_revision"');
  });

  it("routes actual project-expense payment to governed detail instead of keeping a local execution form", () => {
    expect(source).toContain('@open-expense-approval-detail="openExpenseApprovalDetail"');
    expect(source).not.toContain("canRecordExpenseExecution");
    expect(source).not.toContain("submitExpenseExecution");
    expect(source).not.toContain("recordProjectExpenseExecution");
    expect(source).not.toContain("executionVoucherFile");
    expect(source).not.toContain("expenseExecutionVoucherInput");
  });

  it("provides a prominent project-scoped contracts and owner-main-contract tab", () => {
    expect(source).toContain('value="contracts"');
    expect(source).toContain('label="合同与业主主合同"');
    expect(source).toContain("<ProjectContractsTabPanel");
    expect(source).toContain("routeContractsQuickAction");
    expect(source).toContain("routeAffiliatePaymentRequestId");
  });

  it("renders V2 business contract metrics, conditional upward commitment, and V2 evidence totals", () => {
    expect(metricsSource).toContain("formatV2ContractAmount({");
    expect(metricsSource).toContain("business?.effectiveContractAmountYuan");
    expect(metricsSource).toContain("business?.knownEffectiveContractAmountYuan");
    expect(metricsSource).toContain("business?.unknownContractCount");
    expect(metricsSource).toContain("hasUpwardContractCommitment(business)");
    expect(metricsSource).toContain("对上合同额（内部往来，不并入下游合同额）");
    expect(metricsSource).toContain("business?.upwardKnownContractAmountYuan");
    expect(metricsSource).toContain("business?.upwardUnknownContractCount");
    expect(metricsSource).toContain("formatOperatingEvidenceSummary([evidence?.A, evidence?.B])");
    expect(metricsSource).toContain("formatOperatingEvidenceSummary([evidence?.C])");
    expect(metricsSource).toContain("summary?.knownContractAmountYuan");
    expect(metricsSource).toContain("summary?.unknownContractCount");
  });

  it("renders all active contracts in the drilldown TDesign table with upward distinction, bilateral parties via JgPartyPair, and detail navigation", () => {
    expect(drilldownPanelSource).toContain("<t-table");
    expect(drilldownPanelSource).toContain(':columns="contractDrilldownTableColumns"');
    expect(source).toContain(':rows="overview.contractDrilldown ?? []"');
    expect(source).toContain(':our-company-name="generalContractorCompany?.name || overview?.constructionEnterprise?.name || \'\'"');
    expect(drilldownPanelSource).toContain("ourCompanyName?: string");
    expect(drilldownPanelSource).toContain("<JgPartyPair");
    expect(drilldownPanelSource).toContain('payer-label="甲方"');
    expect(drilldownPanelSource).toContain('payee-label="乙方"');
    expect(drilldownPanelSource).toContain("resolveContractParties(row)");
    expect(drilldownPanelSource.match(/<t-tag\b/gi) ?? []).toHaveLength(3);
    expect(drilldownPanelSource).toContain("contractDrilldownCategoryBadge(row)");
    expect(drilldownPanelSource).toContain("formatContractDrilldownAmount(row)");
    expect(drilldownPanelSource).toContain("contractDrilldownPaidHints(row)");
    expect(drilldownPanelSource).toContain("row.detailPath");
    expect(drilldownPanelSource).toContain("合同详情");
    expect(drilldownPanelSource).toContain("结算台账");
    expect(drilldownPanelSource).toContain("drilldown-row--upward");
  });

  it("displays nonOperatingIncome inside existing panels without adding a 5th OperatingMetricPanel", () => {
    expect(source.match(/<OperatingMetricPanel\b/g)).toHaveLength(4);
    expect(metricsSource).toContain("营业外收入（其他收入）");
    expect(metricsSource).toContain("formatNonOperatingIncome(operating)");
    expect(metricsSource).toContain("formatNonOperatingIncome(business)");
  });

  it("exposes direct navigation shortcuts to multi-project comparison and internal bank reports", () => {
    expect(executivePanelSource).toContain("多项目经营对比总表");
    expect(executivePanelSource).toContain("/财务报表中心");
    expect(executivePanelSource).toContain("/资金账户/内部银行总表");
    expect(source).toContain("多项目经营对比总表");
    expect(source).toContain("/资金账户/内部银行总表");
  });

  it("guards integrityBadge against load errors, unconfigured empty projects, suspect incomplete paid data, and waterfall mismatches", () => {
    expect(source).toContain('if (message.value) return null;');
    expect(source).toContain('label: "经营账暂未启用或暂无数据", theme: "warning"');
    expect(source).toContain("isHistoricalPaidSuspectIncomplete(metricsOverview.value) || !cashWaterfall.value.reconciled");
    expect(source).toContain('label: "历史已付可能未补录完，可分配金额仅供参考", theme: "warning"');
    expect(source).toContain('statusLabel === "已确认收支及资金金额完整" ? "系统内账目无冲突" : statusLabel');
  });

  it("composes the cockpit header, metric strip, cash status bar, and accounting tables through shared financial-report primitives without raw tags or brand-blue page emphasis", () => {
    const periodContextBarSource = readLocal("../../components/JgPeriodContextBar.vue");
    const metricStripSource = readLocal("../../components/JgMetricStrip.vue");
    const statusBarSource = readLocal("../../components/JgStatusBar.vue");
    const accountingTableSource = readLocal("../../components/JgAccountingTable.vue");

    expect(source).toContain("<JgPeriodContextBar");
    expect(source).toContain("<JgMetricStrip");
    expect(source).toContain("<JgStatusBar");
    expect(source.match(/<JgAccountingTable\b/g)).toHaveLength(2);
    expect(source).toContain('class="project-operating-tabs jg-surface-panel"');
    expect(source).toContain('class="summary-item jg-surface-inset"');
    expect(source).toContain('class="panel project-entry-panel jg-surface-inset"');
    expect(source).toContain('class="gap-panel overview-gap-panel jg-surface-inset"');
    expect(source).toContain('class="project-entry jg-elevation-tile"');
    expect(source).not.toMatch(/<t-tag\b/i);
    expect(source).not.toContain("cockpit-kpi-card__arrow");
    expect(source).not.toContain("cockpit-kpi-card__value.is-brand");
    expect(source).not.toContain("var(--jg-color-brand");
    expect(source).toContain("isHero: idx === 0");
    expect(source).toContain('data-testid="toggle-zero-operating-metrics"');

    expect(source).toContain('title="项目资金水位拆解"');
    expect(source).toContain("cashWaterfall.baseTitle");
    expect(source).toContain("cashWaterfall.baseLabel");
    expect(source).toContain("cashWaterfall.value.paidLabel");
    expect(source).toContain("cashWaterfall.value.lockedTitle");
    expect(source).toContain("cashWaterfall.value.lockedBreakdownText");
    expect(source).toContain("cashWaterfall.value.lockedLabel");
    expect(source).toContain("cashWaterfall.value.freeLabel");
    expect(source).toContain("cashWaterfall.value.paidPctText");
    expect(source).toContain("cashWaterfall.value.lockedPctText");
    expect(source).toContain("cashWaterfall.value.freePctText");
    expect(source).toContain("cashWaterfall.reconcileWarning");
    expect(source).not.toContain('label: "预留与争议锁定"');
    expect(source).toContain('"项目累计实收（含业主付施工企业）": { group: "inflow" }');
    expect(source).toContain('施工企业已转我方: { group: "inflow" }');
    expect(source).toContain('"已实付（全周期累计）": { group: "outflow" }');
    expect(source).toContain('"其中：历史接管期初已付": { group: "outflow" }');
    expect(source).toContain('"其中：财务已记出账（上线后）": { group: "outflow" }');
    expect(source).toContain("isCollapsibleZeroOperatingMetricItem");

    expect(periodContextBarSource).toContain('<JgStatusTag');
    expect(periodContextBarSource).toContain('variant="dot"');
    expect(metricStripSource).toMatch(/\.jg-metric-strip__hint\s*\{[^}]*font-size:\s*var\(--jg-font-size-meta\);/s);
    expect(metricStripSource).toMatch(/\.jg-metric-strip__value\.is-muted\s*\{[^}]*color:\s*var\(--jg-color-text-secondary\);/s);
    expect(statusBarSource).toMatch(/\.jg-status-bar__seg--spent\s*\{[^}]*background:\s*var\(--jg-data-spent\);/s);
    expect(statusBarSource).toMatch(/\.jg-status-bar__seg--locked\s*\{[^}]*background:\s*var\(--jg-color-border-strong\);/s);
    expect(statusBarSource).toContain("jg-status-bar__seg--has-value");
    expect(statusBarSource).toMatch(/\.jg-status-bar\s*\{[^}]*background:\s*var\(--jg-color-bg-surface\);/s);
    expect(accountingTableSource).toContain("border-bottom: 3px double var(--jg-color-border-strong);");
  });

  it("isolates missing receipt definition from rendering broken password/submit controls, gates takeover write UI, adds expense detail error navigation, and wraps paid drawer table in jg-table-region", () => {
    expect(operationsTabSource).toContain('v-else-if="!receiptEntryDefinition"');
    expect(source).toContain("canWriteCurrentProjectUpstreamFunds && receiptEntryDefinition");

    const takeoverSource = readLocal("./ProjectOperatingTakeoverPage.vue");
    expect(takeoverSource).toContain("const canWriteTakeover = computed(() => canManage.value || canCreate.value);");
    expect(takeoverSource).toContain('v-if="POL_215_WRITE_UI_ENABLED && canWriteTakeover"');
    expect(takeoverSource).toContain('v-if="selectedProjectId && POL_215_WRITE_UI_ENABLED && canWriteTakeover"');

    const expenseDetailSource = readLocal("./ProjectExpenseApprovalDetailPage.vue");
    expect(expenseDetailSource).toContain("← 返回项目经营");
    expect(expenseDetailSource).toContain("返回首页");
    expect(expenseDetailSource).toContain("goToProjectOperating");
    expect(expenseDetailSource).toContain("goToHome");

    const paidDrawerSource = readLocal("./components/ConstructionEnterprisePaidDrawer.vue");
    expect(paidDrawerSource).toContain('class="jg-table-region construction-paid-drawer__table"');
    expect(paidDrawerSource).toContain("grid-template-columns: minmax(0, 1fr);");
    expect(paidDrawerSource).toContain("min-width: 0;");
  });
});
