import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workbench = readFileSync(new URL("./PaymentWorkbenchPage.vue", import.meta.url), "utf8");
const workbenchList = readFileSync(new URL("./PaymentWorkbenchListPage.vue", import.meta.url), "utf8");
const ledger = readFileSync(new URL("./PaymentListPage.vue", import.meta.url), "utf8");
const fullLedger = readFileSync(new URL("./components/FullPaymentLedgerPanel.vue", import.meta.url), "utf8");
const detail = readFileSync(new URL("./PaymentDetailPage.vue", import.meta.url), "utf8");
const coreFlowApi = readFileSync(
  new URL("../../api/core-flow-read.api.ts", import.meta.url),
  "utf8"
);

describe("payment workbench structure", () => {
  it("keeps creation in /付款工作台/新建, in-progress workbench in PaymentWorkbenchListPage, and /付款管理 as a pure paid ledger", () => {
    expect(workbench).toContain(":title=\"editingPayment ? '编辑付款申请' : '新建付款申请'\"");
    expect(workbench).toContain('id="create-payment-title"');
    expect(workbench).toContain("新建付款申请");
    expect(workbenchList).toContain('title="付款工作台"');
    expect(workbenchList).toContain('path: "/付款工作台/新建"');
    expect(ledger).toContain("<FullPaymentLedgerPanel");
    expect(ledger).not.toContain("<RegisteredPaymentExecutionPanel");
    expect(ledger).not.toContain("<ContractRelationshipLedger");
    expect(ledger).not.toContain("createPaymentRequest");
    expect(ledger).not.toContain("createForm");
    expect(fullLedger).toContain('title="合同付款台账"');
    expect(fullLedger).toContain("已实付合同付款总台账");
  });

  it("uses TDesign selections for the project, contract, source and settlement chain without a legacy stage picker", () => {
    expect(workbench.match(/<t-select/g)).toHaveLength(4);
    expect(workbench).toContain('v-model="createForm.projectId"');
    expect(workbench).toContain('@change="loadPaymentContracts"');
    expect(workbench).toContain('v-model="createForm.contractOptionValue"');
    expect(workbench).toContain('@change="clearContractSelectionState"');
    expect(workbench).toContain('v-model="createForm.sourceType"');
    expect(workbench).toContain('v-model="createForm.settlementOptionValue"');
    expect(workbench).not.toContain("<select");
    expect(workbench).not.toContain('v-model="createForm.paymentTermsStageId"');
    expect(workbench).not.toContain("冻结付款阶段");
    expect(workbench).not.toContain("请选择合同已冻结的付款阶段");
    expect(workbench).toContain("contract_advance");
    expect(workbench).toContain("evaluateClientAdvanceWarning");
    expect(workbench).toContain("advanceWarningDialogVisible");
    expect(detail).toContain("paymentDetail.advanceWarning?.exceedsThreshold");
  });

  it("makes the contract-specific payment route explicit and only exposes valid sources", () => {
    expect(workbench).toContain("contractPaymentRoute");
    expect(workbench).toContain("availablePaymentSourceOptions");
    expect(workbench).toContain("依据生效的合同付款约定办理");
    expect(workbench).toContain("需要结算的合同从已生效结算发起付款");
    expect(workbench).toContain("contract.canApplyContractDirectPayment === true");
    expect(workbench).toContain("isDirectPaymentContract(contract.contractTypeKey, contract.settlementMode)");
    expect(workbench).toContain("settlementMode: contract.settlementMode ?? null");
    expect(workbench).toContain("合同总价未确定，无法计算余额");
    expect(workbench).not.toContain('contract.contractTypeKey === "generic_contract" ||');
    expect(workbench).toContain('"unselected" | "generic_direct" | "settlement_required" | "unsupported"');
    expect(workbench).toContain("当前合同类型尚未明确，不能判断合法付款来源");
    expect(workbench).not.toContain("!contract.canCreateSettlement && contract.canCreatePayment");
    expect(workbench).toContain("已生效付款条款");
    expect(workbench).toContain("resolveDefaultDirectPaymentStage");
    expect(workbench).toContain("resolvedDirectStage.value?.maxRequestableCents");
    expect(workbench).toContain("resolvedDirectStage.value.requiresInvoice");
    expect(workbench).toContain("toGenericDirectCapacityItems(preview, resolvedDirectStage.value)");
  });

  it("uses the server-selected latest confirmed signed settlement as a legal payment basis", () => {
    expect(workbench).toContain("fetchSignedSettlementPaymentBasis");
    expect(workbench).toContain('sourceType === "signed_settlement"');
    expect(workbench).toContain("signedSettlementId");
    expect(workbench).toContain("合同累计结算");
    expect(workbench).toContain("已签结算付款依据");
    expect(workbench).toContain("该合同暂无已确认的已签结算，请先在结算工作台完成主管复核。");
    expect(workbench).toContain("formatCents(signedSettlementBasis.downstreamCapacity.wholeCentLimit)");
    expect(workbench).not.toContain("wholeCentLimit }} 分");
    expect(workbench).toContain("paymentSourceSelectOptions");
  });

  it("preselects project and contract from route query when navigated from contract ledger or detail", () => {
    expect(workbench).toContain("route.query.project");
    expect(workbench).toContain("route.query.contract");
    expect(workbench).toContain("findPreselectedPaymentContract");
    expect(workbench).toContain("pendingPreselectContract");
  });

  it("shows the unsettled advance, overpayment and suspension of the contract capacity (PAY-04/PAY-08)", () => {
    expect(workbench).toContain("unsettledAdvanceYuan");
    expect(workbench).toContain("尚未结算预付款");
    expect(workbench).toContain("downstreamCapacity.overpayYuan");
    expect(workbench).toContain("已暂停（合同累计可付余额不足）");
    expect(workbench).toContain("downstreamCapacity.suspended");
  });

  it("keeps system capacity validation and manual requested amount before creation", () => {
    expect(workbench).toContain("fetchContractPaymentApplication");
    expect(workbench).toContain("visibleContractPaymentPreview");
    expect(workbench).toContain('v-model="createForm.requestedAmountYuan"');
    expect(workbench).toContain("buildPaymentCreatePayload");
    expect(workbench).toContain("请先校验可付款额度，确认当前可申请金额");
    expect(workbench).toContain("校验可付款额度");
    expect(workbench).not.toContain("读取付款预览");
  });

  it("shows a read-only confirmation summary and protects unsaved input", () => {
    expect(workbench).toContain("<PaymentConfirmationSummary");
    expect(workbench).toContain('v-if="selectedContract"');
    expect(workbench).toContain("yuanTextToCentsText");
    expect(workbench).toContain("useUnsavedChangesGuard");
    expect(workbench).toContain("放弃填写");
    expect(workbench).toContain("<SensitiveActionDialog");
  });

  it("uses unified server-owned workbench views, single-table paid ledger without triple-stacking, and detail CAS action", () => {
    expect(workbenchList).toContain("fetchPaymentWorkbenchUnified");
    expect(workbenchList).toContain('value: "in_progress"');
    expect(workbenchList).toContain('value: "my_drafts"');
    expect(workbenchList).toContain('value: "returned_for_revision"');
    expect(workbenchList).toContain('value: "ended"');
    expect(workbenchList).toContain("<JgLedgerCard");
    expect(workbenchList).toContain("<t-pagination");
    expect(ledger).not.toContain("fetchPaymentLifecycleLedger");
    expect(fullLedger).toContain("fetchContractRelationshipLedger");
    expect(fullLedger).toContain("fetchPaymentLedgerCrossCounts");
    expect(fullLedger).not.toContain("<RegisteredPaymentExecutionPanel");
    expect(fullLedger).not.toContain("ContractRelationshipLedger.vue");
    expect(fullLedger).not.toMatch(/<ContractRelationshipLedger(?:\s+initial-section|\s*\/?>)/);
    expect(detail).not.toContain("<BusinessDraftAction");
    expect(detail).not.toContain("<BusinessActionPanel");
    expect(detail).not.toContain("<BusinessEntryReadonlySnapshot");
    expect(detail).toContain("abandonPaymentRequest");
    expect(detail).toContain("abandonPaymentRequestWithCapability");
    expect(detail).toContain("lifecycleUpdatedAt");
  });

  it("uses two detail tabs and one sensitive action dialog without browser confirms", () => {
    expect(detail).toContain("paymentDetailTabs");
    expect(detail).toContain(":skeleton-tab-count=\"2\"");
    expect(detail).toContain("<SensitiveActionDialog");
    expect(detail).toContain('activeTab === \'execution\'');
    expect(detail).not.toContain("confirmSensitiveAction");
    expect(detail).not.toContain("promptSensitiveActionReason");
    expect(detail).not.toContain("window.confirm");
    expect(detail).not.toContain("window.prompt");
  });

  it("uses unified JgFileUploader and separates detail navigation from registered execution submission", () => {
    expect(detail.match(/<JgFileUploader/g)).toHaveLength(1);
    expect(detail).not.toContain("<t-upload");
    expect(detail).not.toContain('type="file"');
    expect(detail).toContain("确认登记入账凭证");
    expect(detail).toContain("前往实付登记");
    expect(detail).toContain("<RegisteredPaymentExecutionPanel");
    expect(detail).toContain("<PaymentExecutionCorrectionRefundPanel");
  });

  it("always shows the requested amount in the detail header and approval panel", () => {
    expect(detail).toContain(':requested-amount="paymentRequestedAmountView"');
    expect(detail).toContain('<dd>{{ paymentRequestedAmountView }}</dd>');
    expect(detail).toContain('paymentProgressBusinessType');
    expect(detail).toContain('paymentProgressBusinessId');
  });

  it("clears stale payment facts and ignores stale responses when the route id changes", () => {
    expect(detail).toContain("() => route.params.paymentId");
    expect(detail).toContain("clearPaymentDetailTransientState()");
    expect(detail).toContain("paymentDetail.value = null");
    expect(detail).toContain("selectedTab.value = null");
    expect(detail).toContain("paymentId !== routePaymentId()");
    expect(detail).toContain("void reloadPaymentDetail()");
  });

  it("records actual payments exclusively through RegisteredPaymentExecutionPanel without legacy pool modal fallback", () => {
    expect(detail).toContain("<RegisteredPaymentExecutionPanel");
    expect(detail).not.toContain("confirmPaymentExecution");
    expect(detail).not.toContain("recordPaymentExecutionWithUpload");
    expect(detail).not.toContain("createPaymentExecutionRecordAttemptState");
    expect(detail).not.toContain('case "execution":');
    expect(detail).not.toContain("recordPaymentExecution(currentPaymentId()");
  });

  it("fails closed without a complete server-owned payment claim plan", () => {
    expect(detail).not.toContain("同时认领已核验银行流水");
    expect(detail).not.toContain("claimPaymentObservation");
    expect(detail).not.toContain("paymentObservationSelectionRef");
    expect(detail).not.toContain("fetchFundExecutionObservationOptions");
    expect(coreFlowApi).not.toContain("observationSelectionRef");
    expect(detail).not.toMatch(/payableRef|bankAccountReference/u);
  });

  it("supports off-book construction-enterprise payment requests with explicit non-cashier warning", () => {
    expect(workbench).toContain("fetchAffiliateContractPaymentApplication");
    expect(workbench).toContain("affiliate_settlement_fact");
    expect(workbench).toContain("affiliate_direct_payment");
    expect(workbench).toContain("施工企业直接付款需求（由施工企业对外支付，非我方出纳出款）");
    expect(detail).toContain("施工企业直接付款需求（由施工企业对外支付，非我方出纳出款）");
    expect(detail).toContain("affiliatePaymentRequestId=");
  });

  it("enables keyword search on project and contract selects and guides to temporary contract advances when no payable contracts exist", () => {
    expect(workbench).toMatch(/<t-select[^>]*v-model="createForm\.projectId"[^>]*\bfilterable\b/s);
    expect(workbench).toMatch(/<t-select[^>]*v-model="createForm\.contractOptionValue"[^>]*\bfilterable\b/s);
    expect(workbench).toContain("showNoPayableContractsNotice");
    expect(workbench).toContain("前往待补合同暂付款");
    expect(workbench).toContain('router.push("/待补合同暂付款")');
  });

  it("integrates the unified server form draft box with reopen capacity recheck and auto-consume", () => {
    expect(workbench).toContain("<JgFormDraftListPanel");
    expect(workbench).toContain('form-key="payment_request"');
    expect(workbench).toContain("<JgFormDraftBar");
    expect(workbench).toContain("useServerFormDraft");
    expect(workbench).toContain('formKey: "payment_request"');
    expect(workbench).toContain("draftRecheckWarnings");
    expect(workbench).toContain("草稿恢复复检提醒");
    expect(workbench).toContain("await formDraft.consumeDraft()");
    expect(workbench).toContain("存稿并录下一笔");
    expect(workbench).toContain("formDraft.saveDraftAndStartNext(");
  });

  it("gates payment ledger and workbench navigation actions by access rights across workbench, create form, and detail pages", () => {
    expect(workbench).toContain("const canOpenPaymentWorkbench = computed(");
    expect(workbench).toContain("const canOpenPaymentLedger = computed(");
    expect(workbench).toContain('"payment_workbench"');
    expect(workbench).toContain('"ledger_payment"');
    expect(workbench).toContain('v-if="canOpenPaymentWorkbench"');
    expect(workbench).toContain('router.push("/付款工作台")');
    expect(workbench).not.toContain("shouldRedirectToPaymentLedger");
    expect(workbench).not.toContain('router.replace("/付款管理")');

    expect(workbenchList).toContain('"ledger_payment"');
    expect(workbenchList).toContain("showPaidLedgerCrossLink");
    expect(workbenchList).toContain("查看与跟进本人发起的合同付款申请与草稿。");

    expect(detail).toContain("const canOpenPaymentLedger = computed(");
    expect(detail).toContain("const canOpenPaymentWorkbench = computed(");
    expect(detail).toContain("const paymentDetailBackTarget = computed");
    expect(detail).toContain('v-if="paymentDetailBackTarget"');
    expect(detail).toContain("← 返回付款工作台");
  });

  it("keeps detail page recorded payment merge and audit query params untouched while removing legacy auto-redirect from create form", () => {
    expect(workbench).toContain("当前岗位无需新建付款申请");
    expect(workbench).not.toContain('router.replace("/付款管理")');

    expect(detail).toContain(':hide-recorded-list="true"');
    expect(detail).toContain("查看登记结果");
    expect(detail).toContain("补充电子凭证");
    expect(detail).toContain("下载电子凭证");
    expect(detail).toContain("paymentAuditLogRoute");
    expect(detail).toContain('hasNavigationEntryAccess(\n    "audit_logs"');
    expect(detail).toContain('v-if="canOpenAuditLogs"');
    expect(detail).toContain('path: "/审计日志"');
    expect(detail).not.toContain("openChainLink('/audit')");
  });

  it("Handfeel B: displays payment contract mode summary strip and DingTalk-style blocked settlement guidance without dead links for off-book contracts", () => {
    expect(workbench).toContain("resolveContractTypeDisplayBadges");
    expect(workbench).toContain('data-testid="payment-contract-mode-strip"');
    expect(workbench).toContain("<JgStatusTag");
    expect(workbench).toContain('data-testid="payment-settlement-blocked-alert"');
    expect(workbench).toContain("当前合同为${categoryLabel}（需先结算后付款），暂不可直接付款");
    expect(workbench).toContain("如需先款后货可切换上方「合同预付款」；若本协议无需结算、属建档误选，请联系合同部主管核对。");
    expect(workbench).toContain("前往结算工作台登记结算");
    expect(workbench).toContain("canOpenSignedSettlementRegistration");
    expect(workbench).toContain("canOpenAffiliateSettlementRegistration");
    expect(workbench).toContain('canPerform("project.affiliate_settlement_fact.record"');
    expect(workbench).toContain("请联系合同员或合同部主管在结算工作台补录已签结算");
    expect(workbench).toContain('path: "/结算工作台/已签登记"');
    expect(workbench).toContain("query.contractId = contractId");
    expect(workbench).toContain("查看合同详情");
    expect(workbench).toContain("canViewSelectedContractDetail");
    expect(workbench).toContain("contract.contractSourceKind === \"affiliate_contract_fact\"");
  });

  it("P1-E: surfaces proxyPaidCents and confirmedSignedRetentionWithheldCents across affiliate basis strips and confirmation modal", () => {
    expect(workbench).toContain("confirmedSignedRetentionWithheldCents");
    expect(workbench).toContain("扣留质保金");
    expect(workbench).toContain("formatAffiliateTotalPaid");
    // Proxy paid appears in all 3 affiliate basis strips (settlement fact, direct payment, signed settlement) + confirmation modal
    expect((workbench.match(/affiliatePaymentPreview\.proxyPaidCents/gu) ?? []).length).toBeGreaterThanOrEqual(6);
    expect((workbench.match(/confirmedSignedRetentionWithheldCents/gu) ?? []).length).toBeGreaterThanOrEqual(4);
  });
});
