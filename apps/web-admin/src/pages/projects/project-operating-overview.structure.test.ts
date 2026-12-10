import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { computed } from "vue";
import { describe, expect, it } from "vitest";
import { centsTextToYuanText } from "../../lib/money";

const source = readFileSync(
  fileURLToPath(new URL("./ProjectOperatingOverviewPage.vue", import.meta.url)),
  "utf8"
);

describe("project operating overview structure", () => {
  it("composes the four projection groups through one domain metric panel", () => {
    expect(source.match(/<OperatingMetricPanel\b/g)).toHaveLength(4);
    for (const items of ["receivablePayableItems", "subjectFundsItems", "profitAndLossItems", "evidenceItems"]) {
      expect(source).toContain(`:items="${items}"`);
      expect(source).not.toContain(`v-for="item in ${items}"`);
    }
    const panel = readFileSync(fileURLToPath(new URL("./components/OperatingMetricPanel.vue", import.meta.url)), "utf8");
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
  });

  it("separates overview, expense-ledger and expense-create capabilities", () => {
    expect(source).toContain("if (canReadProjectOverview.value) {\n      try {\n        nextOverview = await fetchProjectOperatingOverview(projectId);");
    expect(source).toContain("loadOptionalProjectUpstreamFundFacts(\n        projectId");
    expect(source).toContain("canRecordUpstreamFunds.value,\n        fetchProjectUpstreamFundFacts");
    expect(source).toContain("upstreamFundFacts.value = nextUpstreamFundFacts.facts");
    expect(source).toContain("upstreamFundFactsNextCursor.value = nextUpstreamFundFacts.nextCursor");
    expect(source).toContain("@click=\"loadMoreUpstreamFundFacts\"");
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
    expect(source).toContain("registerConstructionDeduction === \"1\"");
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
  });

  it("offers all five finance-only detailed exports with password confirmation", () => {
    expect(source).toContain("canExportOperatingProjection && selectedProjectId");
    expect(source).toContain("project_operating_ledger_detail");
    expect(source).toContain("construction_enterprise_funds_reconciliation");
    expect(source).toContain("company_project_funds_subledger");
    expect(source).toContain("receivable_payable_cashflow_detail");
    expect(source).toContain("takeover_coverage_evidence_gap");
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
    expect(source).toContain(
      "overview.value?.canExportOperatingProjection === true"
    );
    expect(source).not.toContain(
      'const canExportOperatingProjection = computed(\n  () =>\n    auth.user?.roleKeys'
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

  it("uses the existing TDesign project selector and maintenance disclosure", () => {
    expect(source).toContain("<t-select");
    expect(source).toContain("<t-collapse");
    expect(source).toContain("项目维护");
  });

  it("defines construction-enterprise paid and project external paid as a non-additive pair", () => {
    expect(source).toContain("施工企业已付金额（与项目对外支付不可相加）");
    expect(source).toContain("项目对外支付（施工企业直接付下游 + 我方付下游）");
    expect(source).toContain("business?.projectExternalPaidCents");
  });

  it("shows confirmed cost by bearing company with an explicit unattributed group and public cash source", () => {
    expect(source).toContain("costAttribution?.byBearingCompany");
    expect(source).toContain("待归属成本（承担公司未明）");
    expect(source).toContain("公共现金支付成本");
  });

  it("drills down downstream unpaid by contract without adding pending states", () => {
    expect(source).toContain("按合同查看下游未付");
    expect(source).toContain("审批中申请");
    expect(source).toContain("已批准待付");
    expect(source).toContain("不额外相加");
    expect(source).toContain("overview.contractDrilldown");
    expect(source).toContain("不同合同预付与欠款不自动抵扣");
  });

  it("confirms public-cash cost attribution without creating a second cost", () => {
    expect(source).toContain("公共现金成本待归属");
    expect(source).toContain("发起归属");
    expect(source).toContain("确认归属");
    expect(source).toContain("fetchCostAttributions");
    expect(source).toContain("reviewCostAttribution");
  });

  it("marks incomplete data as known-only and never as final profit", () => {
    expect(source).toContain("当前经营盈亏（已知数，资料待补充）");
    expect(source).toContain("（已知数，不作为最终利润）");
    expect(source).toContain("暂不可确认（资料待补充）");
    expect(source).toContain("projection?.profitAndLoss.finalConfirmable");
  });

  it.each([
    {
      currentYuan: "40.0000",
      label: "当前经营盈亏（已知数，资料待补充）",
      value: "¥40.0000（已知数，不作为最终利润）"
    },
    {
      currentYuan: null,
      label: "当前经营盈亏",
      value: "暂不可确认（资料待核对）"
    }
  ])("shows V2 current profit only when the amount is known ($currentYuan)", ({ currentYuan, label, value }) => {
    const profitMetrics = source.slice(
      source.indexOf("const profitIncomplete ="),
      source.indexOf("const evidenceItems =")
    );
    const formatCents = source
      .slice(source.indexOf("function formatCents("), source.indexOf("function upstreamFundStatusLabel("))
      .replace("(value: string | null): string", "(value)");
    const v2Overview = {
      operatingProjection: {
        numericProtocolVersion: 2,
        integrity: { moneyComplete: false },
        profitAndLoss: {
          currentOperatingProfitCents: null,
          currentOperatingProfitYuan: currentYuan,
          finalConfirmedProfitCents: null,
          finalConfirmable: false
        }
      }
    };
    const items = runInNewContext(
      formatCents + profitMetrics + "\nprofitAndLossItems.value",
      { overview: { value: v2Overview }, computed, centsTextToYuanText }
    );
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
    expect(source).toContain("overview.value?.operatingProjection.operating");
    expect(source).toContain("overview.value?.operatingProjection.actualFunds");
    expect(source).toContain("overview.value?.operatingProjection.profitAndLoss");
    expect(source).toContain("projection?.evidence");
    expect(source).not.toContain("sourceBusinessId");
    expect(source).not.toContain("impactId");
  });

  it("mounts the project operating profile as a dedicated settings entry", () => {
    expect(source).toContain('label="项目设置"');
    expect(source).toContain("<ProjectOperatingProfilePanel");
    expect(source).toContain(':project-id="selectedProjectId"');
  });

  it("reloads the complete operating profile after saving its partial update response", () => {
    const panel = readFileSync(
      fileURLToPath(new URL("./components/ProjectOperatingProfilePanel.vue", import.meta.url)),
      "utf8"
    );
    expect(panel).toContain("await updateProjectOperatingProfile");
    expect(panel).toContain("await load(); if (ownsProject(projectId, expectedGeneration)) ok(\"项目经营档案已保存\")");
    expect(panel).not.toContain("sync(await updateProjectOperatingProfile");
  });

  it("discards stale profile responses after switching projects", () => {
    const panel = readFileSync(
      fileURLToPath(new URL("./components/ProjectOperatingProfilePanel.vue", import.meta.url)),
      "utf8"
    );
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
    const panel = readFileSync(
      fileURLToPath(new URL("./components/ProjectOperatingProfilePanel.vue", import.meta.url)),
      "utf8"
    );
    expect(panel).toContain('row.status === "scheduled_inactive" ? "已安排停止"');
    expect(panel).toContain("row.status === 'active'");
    expect(panel).toContain('row.status === "scheduled_active" ? "待生效"');
  });

  it("separates upstream owner payments, company remittances, deductions, and unresolved differences", () => {
    expect(source).toContain("<BusinessEntryForm");
    expect(source).toContain('"project_upstream_fund_fact"');
    expect(source).toContain("fetchBusinessEntryDefinition(");
    expect(source).toContain("validateBusinessEntryDraft(");
    expect(source).toContain("validateProjectUpstreamFundDraftWithDefinition(");
    expect(source).toContain("readFreshProjectUpstreamFundDefinition(projectId)");
    expect(source).toContain("(candidate.revision ?? candidate.version) !== expectedRevision");
    expect(source).toContain(':options-by-field="receiptEntryOptionsByField"');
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
    expect(source).toContain("不会创建、删除或修改任何后端业务记录");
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
    expect(source).toContain('value="formal_ledger"');
    expect(source).toContain('value="ended"');
    expect(source).toContain("项目支出提交即进入审批");
    expect(source).toContain("fetchProjectExpenseRequests(projectId, {");
    expect(source).toContain("<t-pagination");
    expect(source).toContain('@current-change="changeExpenseLedgerPage"');
    expect(source).toContain("projectExpenses.value?.statistics");
    expect(source).toContain("正式支出单");
    expect(source).toContain(
      "['approval_pending', 'approved_pending_payment', 'partially_paid', 'paid', 'payment_blocked'].includes"
    );
    expect(source).not.toContain('value="my_drafts"');
    expect(source).not.toContain('value="returned_for_revision"');
  });

  it("routes actual project-expense payment to governed detail instead of keeping a local execution form", () => {
    expect(source).toContain("openExpenseApprovalDetail(selectedExpenseRow)");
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
    expect(source).toContain("formatV2ContractAmount({");
    expect(source).toContain("business?.effectiveContractAmountYuan");
    expect(source).toContain("business?.knownEffectiveContractAmountYuan");
    expect(source).toContain("business?.unknownContractCount");
    expect(source).toContain("hasUpwardContractCommitment(business)");
    expect(source).toContain("对上合同额（内部往来，不并入下游合同额）");
    expect(source).toContain("business?.upwardKnownContractAmountYuan");
    expect(source).toContain("business?.upwardUnknownContractCount");
    expect(source).toContain("formatOperatingEvidenceSummary([evidence?.A, evidence?.B])");
    expect(source).toContain("formatOperatingEvidenceSummary([evidence?.C])");
    expect(source).toContain("summary?.knownContractAmountYuan");
    expect(source).toContain("summary?.unknownContractCount");
  });

  it("renders all active contracts in the drilldown TDesign table with upward distinction and detail navigation", () => {
    expect(source).toContain("<t-table");
    expect(source).toContain(':columns="contractDrilldownTableColumns"');
    expect(source).toContain(':data="overview.contractDrilldown ?? []"');
    expect(source).toContain("contractDrilldownCategoryBadge(row)");
    expect(source).toContain("formatContractDrilldownAmount(row)");
    expect(source).toContain("contractDrilldownPaidHints(row)");
    expect(source).toContain("row.detailPath");
    expect(source).toContain("合同详情");
    expect(source).toContain("结算台账");
    expect(source).toContain("drilldown-row--upward");
  });

  it("displays nonOperatingIncome inside existing panels without adding a 5th OperatingMetricPanel", () => {
    expect(source.match(/<OperatingMetricPanel\b/g)).toHaveLength(4);
    expect(source).toContain("营业外收入（其他收入）");
    expect(source).toContain("formatNonOperatingIncome(operating)");
    expect(source).toContain("formatNonOperatingIncome(business)");
  });
});
