import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { effectScope, nextTick, reactive } from "vue";
import { describe, expect, it, vi } from "vitest";
import SpotProcurementDetailPage from "./SpotProcurementDetailPage.vue";
import {
  prepareSpotExecutionWithUploads,
  prepareSpotPaymentDraftWithUploads,
  prepareSpotRefundWithUpload,
  type SpotPaymentDraftPreparationInput
} from "./spot-procurement-write-validation";

const spotPageRuntime = vi.hoisted(() => ({
  route: { params: { procurementId: "procurement-a" } },
  confirmAbnormalTermination: vi.fn(),
  createVersion: vi.fn(),
  fetchDefinitions: vi.fn(),
  fetchDetail: vi.fn(),
  requestAbnormalTermination: vi.fn(),
  submitProcurement: vi.fn(),
  updateDraft: vi.fn()
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onBeforeUnmount: () => undefined,
    onMounted: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRoute: () => spotPageRuntime.route,
    useRouter: () => ({
      push: vi.fn()
    })
  };
});

vi.mock("../../api/spot-procurement.api", async (importOriginal) => {
  const original = await importOriginal<
    typeof import("../../api/spot-procurement.api")
  >();
  return {
    ...original,
    confirmSpotProcurementAbnormalTermination:
      spotPageRuntime.confirmAbnormalTermination,
    createSpotProcurementVersion: spotPageRuntime.createVersion,
    fetchSpotProcurementApplicationDefinitions:
      spotPageRuntime.fetchDefinitions,
    fetchSpotProcurementDetail: spotPageRuntime.fetchDetail,
    requestSpotProcurementAbnormalTermination:
      spotPageRuntime.requestAbnormalTermination,
    submitSpotProcurement: spotPageRuntime.submitProcurement,
    updateSpotProcurementDraft: spotPageRuntime.updateDraft
  };
});

spotPageRuntime.route = reactive(spotPageRuntime.route);

function pageSource(name: string) {
  return readFileSync(
    fileURLToPath(new URL(`./${name}`, import.meta.url)),
    "utf8"
  );
}

const pageActionRegistry = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL(
        "../../../../../docs/product/manifests/web-page-actions.registry.json",
        import.meta.url
      )
    ),
    "utf8"
  )
) as {
  actions: Array<{
    id: string;
    capability: { source: string; key: string };
    trigger: { element: string; event: string; handler: string };
    wrappers: Array<{
      apiFile: string;
      name: string;
      variant?: string;
    }>;
  }>;
};

function validPaymentDraft(
  overrides: Partial<SpotPaymentDraftPreparationInput> = {}
): SpotPaymentDraftPreparationInput {
  return {
    paymentType: "company_direct",
    merchantName: "昆明建材商行",
    payeeName: "昆明建材商行",
    merchantPayeeMismatchNote: null,
    paymentLines: [
      {
        procurementLineId: "line-1",
        paymentQuantity: "1.00",
        unitPrice: "3.50",
        expectedInvoiceCondition: "no_invoice"
      }
    ],
    paymentMethods: ["bank_transfer"],
    channels: [
      {
        channelType: "bank_transfer",
        accountName: "昆明建材商行",
        accountNumber: "622200001",
        bankName: "建设银行",
        isPrimary: true
      }
    ],
    ...overrides
  };
}

function deferred<T = void>() {
  let resolvePromise!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((accept, decline) => {
    resolvePromise = accept;
    reject = decline;
  });
  const resolve = (value?: T | PromiseLike<T>) => {
    resolvePromise(value as T | PromiseLike<T>);
  };
  return { promise, reject, resolve };
}

type MutableValue<T> = { value: T };
type ProcurementDetailPageBindings = {
  abnormalTerminationConfirmProcurementId: MutableValue<string>;
  abnormalTerminationConfirmVisible: MutableValue<boolean>;
  abnormalTerminationRequestProcurementId: MutableValue<string>;
  abnormalTerminationRequestVisible: MutableValue<boolean>;
  actionBusy: MutableValue<boolean>;
  actionMessage: MutableValue<string>;
  confirmAbnormalTerminationAction: () => Promise<unknown>;
  detail: MutableValue<unknown>;
  editForm: {
    projectId: string;
    applicationDepartment: string;
    applicationName: string;
    requestedArrivalAt: string;
    estimatedTotalAmount: string;
    reason: string;
    note: string;
    changeReason: string;
    lines: Array<{
      clientRowKey?: string;
      materialName: string;
      specification: string;
      unit: string;
      quantity: string;
      estimatedUnitPrice?: string;
      estimatedAmount?: string;
      note: string;
    }>;
  };
  editError: MutableValue<string>;
  editVisible: MutableValue<boolean>;
  handleEditProjectSelectChange: (rawNextProjectId: unknown) => void;
  confirmEditProjectSwitch: () => Promise<unknown>;
  discardEdit: () => void;
  openAbnormalTerminationConfirm: () => void;
  openAbnormalTerminationRequest: () => void;
  openEdit: (mode?: "draft" | "version") => Promise<unknown>;
  requestAbnormalTerminationAction: (values: {
    reason: string;
  }) => Promise<unknown>;
  runSubmit: () => Promise<unknown>;
  saveDraft: (automatic?: boolean) => Promise<unknown>;
  spotProcurementCapability: MutableValue<unknown>;
};

function setupPage<T extends object>(component: unknown) {
  setActiveStoreRegistry(createStoreRegistry());
  const scope = effectScope();
  const bindings = scope.run(() =>
    (
      component as {
        setup: (
          props: Record<string, never>,
          context: { expose: () => void }
        ) => T;
      }
    ).setup({}, { expose: () => undefined })
  );
  if (!bindings) throw new Error("spot procurement page setup failed");
  return { bindings, scope };
}

function terminationDetail() {
  return {
    procurement: { id: "procurement-a" },
    availableActions: [
      {
        key: "request_abnormal_termination",
        label: "发起异常终止",
        enabled: true,
        disabledReason: null
      },
      {
        key: "confirm_abnormal_termination",
        label: "确认异常终止",
        enabled: true,
        disabledReason: null
      }
    ]
  };
}

function submissionDetail(procurementId: string) {
  return {
    procurement: { id: procurementId },
    availableActions: [
      {
        key: "submit_approval",
        label: "提交审批",
        enabled: true,
        disabledReason: null
      }
    ]
  };
}

const validExecution = {
  amountYuan: "1.00",
  paidAt: "2020-01-01T00:00:00.000Z",
  paymentMethod: "bank_transfer",
  paymentChannelId: "channel-1",
  randomUUID: () => "uuid-1"
};

const validRefund = {
  amountYuan: "1.00",
  receivedAt: "2020-01-01",
  refundMethod: "bank_transfer",
  randomUUID: () => "uuid-1"
};

const postgresBigIntMaxYuan = "92233720368547758.07";
const postgresBigIntOverflowYuan = "92233720368547758.08";

describe("spot procurement web pages", () => {
  it("connects both workbenches to real list endpoints without sample fallback", () => {
    const procurement = pageSource("SpotProcurementWorkbenchPage.vue");
    const payment = pageSource("components/SpotProcurementPaymentTabPanel.vue");

    expect(procurement).toContain("fetchSpotProcurements");
    expect(procurement).toContain("fetchSpotProcurementCapabilities");
    expect(procurement).toContain("fetchSpotProcurementCreateProjectOptions");
    expect(procurement).toContain("createSpotProcurementDraft");
    expect(procurement).toContain("applicationDepartment");
    expect(procurement).toContain("requestedArrivalAt");
    expect(procurement).toContain("采购申请单号会在保存草稿时由系统自动生成");
    expect(procurement).not.toContain("createForm.code");
    expect(procurement).not.toContain("系统申请单编号 <b");
    expect(payment).toContain("fetchSpotProcurementPayments");
    expect(`${procurement}\n${payment}`).not.toMatch(
      /sample|mockRows|fakeData/iu
    );
  });

  it("uses server pagination, lifecycle views and full-set statistics on both ledgers", () => {
    const procurement = pageSource("SpotProcurementWorkbenchPage.vue");
    const payment = pageSource("components/SpotProcurementPaymentTabPanel.vue");

    expect(procurement).toContain("<t-pagination");
    expect(procurement).toContain("result.pagination");
    expect(procurement).toContain("result.statistics");
    expect(procurement).toContain("changeLifecycleView");
    expect(payment).toContain("result.viewCounts");
    expect(payment).toContain("result.amountSummary");
    expect(payment).toContain("changeView");
    expect(`${procurement}\n${payment}`).not.toContain("limit: 200");
  });

  it("shows the required arrival date in the procurement ledger without inventing it for legacy records", () => {
    const procurement = pageSource("SpotProcurementWorkbenchPage.vue");

    expect(procurement).toContain('key: "arrival", label: "到位日期"');
    expect(procurement).toContain("function arrivalDateText");
    expect(procurement).toContain('return "未指定";');
  });

  it("PUR03 keeps request estimates separate from actual supplier and tax facts", () => {
    const workbench = pageSource("SpotProcurementWorkbenchPage.vue");
    const detail = pageSource("SpotProcurementDetailPage.vue");
    const editor = pageSource(
      "components/ProcurementLineEditor.vue"
    );

    expect(workbench).toContain("物资用途及采购原因");
    expect(workbench).toContain("要求采购到位日期");
    expect(editor).toContain("规格、单位、数量、预计单价及金额未知可留空");
    expect(detail).toContain("申请预计与实际采购分开");
    expect(detail).toContain("系统申请单编号");
    expect(`${workbench}\n${editor}`).not.toMatch(
      /fetchVatRateOptions|unitPrice|invoiceMode|vatRateOptionId|supplierName/u
    );
    expect(editor).toContain("数量（可空，最多4位）");
    expect(`${workbench}\n${detail}\n${editor}`).not.toMatch(/最多\s*6\s*位小数/u);
  });

  it("presents the A5 payment fact separately from the earlier A4 procurement request", () => {
    const component = pageSource(
      "components/PaymentCompositionCard.vue"
    );
    const detail = pageSource(
      "SpotProcurementPaymentDetailPage.vue"
    );

    expect(component).toContain("付款事实汇总");
    expect(component).toContain("累计实付");
    expect(component).toContain("累计退款");
    expect(detail).toContain("merchantPayeeMismatchNote");
    expect(detail).toContain("payerManagement");
    expect(detail).toContain("paymentChannelId");
    expect(component).not.toContain("supplierBalanceAmountCents");
    expect(detail).not.toContain(
      "requiresLegacySupplierBalanceAdjustment"
    );
    expect(`${component}\n${detail}`).not.toMatch(/转商户余额/u);
  });

  it("reorganizes payment detail into five ExpenseClaim-aligned routed fact tabs with JgDetailHeader and JgContinuousApprovalBar", () => {
    const detail = pageSource("SpotProcurementPaymentDetailPage.vue");

    expect(detail).toContain("spotPaymentDetailTabs");
    expect(detail).toContain("resolveSpotPaymentDetailTab(route.query.tab)");
    expect(detail).toContain("router.replace({ query: { ...route.query, tab } })");
    for (const tab of ["business", "attachments", "executions", "archives"]) {
      expect(detail).toContain(`activeTab === '${tab}'`);
    }
    expect(detail).not.toContain("activeTab === 'current'");
    expect(detail).not.toMatch(/label="(?:付款事实|审批与办理|审批原件与归档)"/u);
    expect(detail).toContain("<JgDetailHeader");
    expect(detail).not.toContain("class=\"payment-detail-header\"");
    expect(detail).toContain("useContinuousApprovalStore");
    expect(detail).toContain("notifyActionCompleted");
    expect(detail).toContain("query: { ...route.query, tab: \"business\" }");
    expect(detail).not.toContain("<JgContinuousApprovalBar");
    expect(detail.match(/<PaymentCompositionCard/gu)).toHaveLength(1);
    expect(detail).not.toContain("<ApprovalTimeline");
    expect(detail.match(/<ApprovalProgressPanel/gu)).toHaveLength(1);
    expect(detail.match(/<EvidenceFileCards/gu)).toHaveLength(1);
    expect(detail).not.toContain("activeTab === 'items'");
    expect(detail).not.toContain("<BusinessDetailHeader");
    expect(detail).not.toContain("<t-tag");
    expect(detail).toContain(':status="payment.statusLabel"');
    expect(detail).toContain(':data="detail.procurementMaterials"');
    expect(detail).toContain("关联采购原单");
    expect(detail).toContain("row.approvedQuantity");
    expect(detail).toContain('business-type="spot_procurement"');
    expect(detail).toContain(':record-id="payment.procurement.id"');
    expect(detail).toContain("colKey:'trigger'");
    expect(detail).not.toContain("colKey:'archiveTrigger'");
    expect(detail).toContain("查看当前采购单、审批与 PDF 可用性");
    expect(detail).toContain("spotPaymentApprovalStatusSemantic(detail.approval.status)");
    expect(detail).not.toContain("router.push(`/零星采购收货/${procurementId}`)");
    expect(detail).toContain("payment-refund-form");
  });

  it("uses an inline four-step A5 application instead of a full-form dialog", () => {
    const detail = pageSource("SpotProcurementPaymentDetailPage.vue");
    const stepper = pageSource("components/PaymentApplicationStepper.vue");
    const localDraft = pageSource("spot-payment-local-draft.ts");

    expect(detail).toContain("<PaymentApplicationStepper");
    expect(detail).toContain("updateSpotProcurementPaymentDraft");
    expect(detail).toContain("const saveResult = await saveApplicationDraft(false, draftSnapshot)");
    expect(detail).toContain("await loadDetail();\n    assertCurrentApplicationOperation(operationToken, operationPaymentId)");
    expect(detail).toContain("页面已切换到另一张付款申请，原操作已停止，请在当前单据重新办理。");
    expect(detail).toContain("applicationOpenedPaymentId");
    expect(detail).toContain("applicationOperationToken");
    expect(detail).toContain("const operationDraft = clonePaymentApplicationDraft");
    expect(detail).toContain("await uploadSpotProcurementPaymentDraftFileWithCapability(");
    expect(detail).toContain("assertCurrentApplicationOperation(operationToken, operationPaymentId);");
    expect(detail).toContain("await updateSpotProcurementPaymentDraftWithCapability(");
    expect(detail).toContain("if (isCurrentApplicationOperation(operationToken, operationPaymentId)) actionBusy.value = false");
    expect(detail).toContain("persistLocalApplicationDraft(operationPaymentId, currentStep, operationDraft, false)");
    expect(detail).toContain("await submitSpotProcurementPayment");
    expect(detail).not.toContain('header="编辑项目零星付款申请单"');
    expect(stepper).toContain("1. 付款与商户");
    expect(stepper).toContain("2. 付款材料");
    expect(stepper).toContain("3. 收款渠道与依据");
    expect(stepper).toContain("4. 核对并提交");
    expect(stepper).toContain("保存并退出");
    expect(stepper).toContain("继续填写");
    expect(stepper).toContain("上一步");
    expect(stepper).toContain("下一步");
    expect(stepper).toContain("提交付款审批");
    expect(stepper).not.toMatch(/预计\s*3\s*[–—-]\s*5\s*分钟/u);
    expect(stepper).not.toMatch(/updateSpotProcurementPaymentDraft|submitSpotProcurementPayment|fetch\(/u);
    expect(stepper).not.toContain('?? "bank_transfer"');
    expect(stepper).toContain("请先在第 1 步选择拟付款方式");
    expect(detail).toContain("readSpotPaymentLocalDraft");
    expect(detail).toContain("clearLocalApplicationDraft");
    expect(detail).toContain("trigger?.isConnected");
    expect(detail).toContain("resetApplicationEditorState()");
    expect(detail).toContain(':key="detail.payment.id"');
    expect(detail).toContain("requestId !== historicalMerchantRequestId");
    expect(detail).not.toContain("fetchVatRateOptions");
    expect(detail).not.toContain("vatOptionsRequestId");
    expect(stepper).toContain("vatRatePercent");
    expect(stepper).toContain("免税填 0");
    expect(localDraft).toContain("SPOT_PAYMENT_LOCAL_DRAFT_TTL_MS");
    expect(localDraft).not.toMatch(/accountNumber|bankName|attachmentFiles|password/u);
    expect(stepper).toContain("paymentMethodSelectionOptions");
    expect(stepper).toContain("canRemove: !props.busy");
    expect(stepper).not.toMatch(/\bremovable\s*:/);
    expect(stepper).toContain("已有渠道的付款方式不可直接取消");
  });

  it("uses zero-modal JgInlineApprovalPanel for both A5 real_payment and legacy payment review", () => {
    const detail = pageSource("SpotProcurementPaymentDetailPage.vue");
    const registrations = pageActionRegistry.actions.filter((action) =>
      action.id.startsWith("spot-procurement-payment.") &&
      action.id.includes("review")
    );

    expect(detail).toContain("<JgInlineApprovalPanel");
    expect(detail).not.toContain("<PaymentApprovalDrawer");
    expect(detail).toContain(
      "v-if=\"isRealPayment && paymentReviewActionEnabled('review_approval')\""
    );
    expect(detail).toContain(
      "v-if=\"!isRealPayment && paymentReviewActionEnabled('review_approval')\""
    );
    expect(detail).toContain("办理审批");
    expect(detail).toContain(
      "const spotProcurementPaymentCapability = ref<SpotProcurementPaymentDetailReadModel | null>(null)"
    );
    expect(detail).toContain(
      "spotProcurementPaymentCapability.value = serverDetail"
    );
    expect(detail).toContain("const viewDetail = structuredClone(serverDetail)");
    expect(detail).toContain("executeSpotProcurementPaymentReviewAction");
    expect(detail).toContain("prepareSpotProcurementPaymentReviewAction");
    expect(detail).toContain("function confirmA5PaymentApprove");
    expect(detail).toContain("function confirmA5PaymentReturn");
    expect(detail).toContain("function confirmLegacyPaymentApprove");
    expect(detail).toContain("function confirmLegacyPaymentReturn");
    expect(detail).toContain('@approve="confirmA5PaymentApprove"');
    expect(detail).toContain('@return="confirmA5PaymentReturn"');
    expect(detail).toContain('@approve="confirmLegacyPaymentApprove"');
    expect(detail).toContain('@return="confirmLegacyPaymentReturn"');
    expect(detail).toContain(":requires-self-review=\"reviewRequiresSelfReviewConfirmation\"");
    expect(detail).toContain("!selfReviewReason || !confirmationPassword");
    expect(detail).not.toContain("legacyAdjustedSupplierBalanceAmountYuan");
    expect(detail).not.toContain("调整后供应商余额抵扣金额");
    expect(detail).not.toContain('currentRoleKeys[0] === "finance_director"');
    expect(detail).not.toContain("selfReviewReason: values.reason");
    expect(detail).not.toContain("reviewSpotProcurementA5Payment");
    expect(detail).not.toContain("reviewSpotProcurementPayment");
    expect(detail).not.toContain("review_reject");
    expect(detail).not.toContain("review_approve");
    expect(detail).not.toContain("review_return");
    expect(detail).toContain("scrollToInlineApproval");

    expect(registrations).toHaveLength(4);
    expect(
      registrations.map((action) => ({
        id: action.id,
        source: action.capability.source,
        handler: action.trigger.handler,
        wrapper: action.wrappers[0]?.name,
        variant: action.wrappers[0]?.variant
      }))
    ).toEqual([
      {
        id: "spot-procurement-payment.review-approve",
        source: "spotProcurementPaymentCapability.availableActions",
        handler: "confirmA5PaymentApprove",
        wrapper: "executeSpotProcurementPaymentReviewAction",
        variant: "approve"
      },
      {
        id: "spot-procurement-payment.review-return-to-applicant",
        source: "spotProcurementPaymentCapability.availableActions",
        handler: "confirmA5PaymentReturn",
        wrapper: "executeSpotProcurementPaymentReviewAction",
        variant: undefined
      },
      {
        id: "spot-procurement-payment.legacy-review-approve",
        source: "spotProcurementPaymentCapability.availableActions",
        handler: "confirmLegacyPaymentApprove",
        wrapper: "executeSpotProcurementPaymentReviewAction",
        variant: "approve"
      },
      {
        id: "spot-procurement-payment.legacy-review-return-to-applicant",
        source: "spotProcurementPaymentCapability.availableActions",
        handler: "confirmLegacyPaymentReturn",
        wrapper: "executeSpotProcurementPaymentReviewAction",
        variant: undefined
      }
    ]);
  });

  it("refreshes payer facts after a shared-role conflict instead of retrying the stale write", () => {
    const detail = pageSource("SpotProcurementPaymentDetailPage.vue");

    expect(detail).toContain("SPOT_PAYMENT_PAYER_TASK_COMPLETED");
    expect(detail).toContain("error instanceof SpotProcurementApiError");
    expect(detail).toContain("任务已由其他岗位完成，已刷新最新付款事实。");
    expect(detail).toContain("const operationPaymentId = payerOpenedPaymentId");
    expect(detail).toContain("paymentId.value !== payerOpenedPaymentId");
    expect(detail).toContain("context.paymentId === paymentId.value");
    expect(detail).toContain("paymentReviewBusyOwnerId === context.operationId");
    expect(detail).toContain("resetPayerEditorState();");
    expect(detail).toContain("resetApprovalEditorState();");
    expect(detail).toContain("paymentId.value !== operationPaymentId");
  });

  it("reuses one locked idempotency payload across execution retries", () => {
    const detail = pageSource(
      "SpotProcurementPaymentDetailPage.vue"
    );
    const drawer = pageSource(
      "components/PaymentExecutionDrawer.vue"
    );

    expect(detail).toContain("const retryAttempt = executionAttempt.value;");
    expect(detail).toContain(
      "retryAttempt ?? (await prepareExecutionAttempt(payload, operationPaymentId))"
    );
    expect(detail).toContain("executionOpenedPaymentId");
    expect(detail).toContain("operationPaymentId");
    expect(detail).toContain("paymentId.value !== operationPaymentId");
    expect(detail).toContain("selectPaymentTab(\"executions\")");
    expect(detail).toContain("resetExecutionAttempt()");
    expect(detail).toContain("await loadDetail()");
    expect(detail).toContain("prepareSpotExecutionWithUploads(");
    expect(detail).toContain("prepareSpotPaymentDraftWithUploads(");
    expect(drawer).toContain("本次重试参数已锁定");
    expect(drawer).toContain("修改本次付款");
    expect(drawer).toContain("spotPaymentExecutionVoucherLabel");
    expect(drawer).toContain("existingExecutions");
    expect(drawer).toContain("<JgFileUploader");
    expect(drawer).toContain(':defer-upload="true"');
    expect(drawer).toContain("凭证将在确认登记时上传并与本次实付一并登记。");
    const submitSource = drawer.slice(
      drawer.indexOf("function submit()"),
      drawer.indexOf("function resetAttempt()")
    );
    expect(submitSource.indexOf("const confirmationPassword = form.confirmationPassword")).toBeLessThan(
      submitSource.indexOf('form.confirmationPassword = ""')
    );
    expect(submitSource.indexOf('form.confirmationPassword = ""')).toBeLessThan(
      submitSource.indexOf('emit("submit"')
    );
    expect(detail).toContain("executionFocusObserver = new MutationObserver");
    expect(detail).toContain(".payment-execution-drawer.jg-fullscreen-page--open");
    expect(drawer).not.toContain("<t-drawer");
    expect(drawer).not.toMatch(/recordSpotProcurement|uploadPrivateFile|fetch\(|apiFetch|useRoute|useRouter/u);
  });

  it.each([
    ["付款数量", { paymentQuantity: "1.001", unitPrice: "3.50" }],
    ["含税或无票单价", { paymentQuantity: "1.00", unitPrice: "3.333" }]
  ])("does not upload A5 attachments when %s has three decimal places", async (_label, line) => {
    const upload = vi.fn(async () => ({ id: "uploaded-file" }));
    const draft = validPaymentDraft();

    await expect(
      prepareSpotPaymentDraftWithUploads(
        {
          ...draft,
          paymentLines: [{ ...draft.paymentLines[0]!, ...line }]
        },
        [],
        [{ name: "付款依据.pdf" }],
        "merchant_quote",
        upload
      )
    ).rejects.toThrow("最多 2 位小数");
    expect(upload).not.toHaveBeenCalled();
  });

  it("does not upload A5 attachments when a merchant/payee mismatch note is blank", async () => {
    const upload = vi.fn(async () => ({ id: "uploaded-file" }));

    await expect(
      prepareSpotPaymentDraftWithUploads(
        validPaymentDraft({
          payeeName: "张三",
          merchantPayeeMismatchNote: "   "
        }),
        [],
        [{ name: "付款依据.pdf" }],
        "merchant_quote",
        upload
      )
    ).rejects.toThrow("商户与收款对象不一致说明不能为空");
    expect(upload).not.toHaveBeenCalled();
  });

  it.each([
    ["zero total", [{ paymentQuantity: "1.00", unitPrice: "0.00" }]],
    [
      "single-line BIGINT overflow",
      [{ paymentQuantity: "1.00", unitPrice: postgresBigIntOverflowYuan }]
    ],
    [
      "incremental total BIGINT overflow",
      [
        { paymentQuantity: "1.00", unitPrice: postgresBigIntMaxYuan },
        { paymentQuantity: "1.00", unitPrice: "0.01" }
      ]
    ]
  ])("does not upload A5 attachments for %s", async (_label, amounts) => {
    const upload = vi.fn(async () => ({ id: "uploaded-file" }));
    const draft = validPaymentDraft();

    await expect(
      prepareSpotPaymentDraftWithUploads(
        {
          ...draft,
          paymentLines: amounts.map((amount, index) => ({
            ...draft.paymentLines[0]!,
            procurementLineId: `line-${index + 1}`,
            ...amount
          }))
        },
        [],
        [{ name: "付款依据.pdf" }],
        "merchant_quote",
        upload
      )
    ).rejects.toThrow();
    expect(upload).not.toHaveBeenCalled();
  });

  it.each(["1.001", "0", "0.00", "invalid"])(
    "does not upload an execution voucher for invalid or zero yuan input %s",
    async (amountYuan) => {
      const upload = vi.fn(async () => ({ id: "voucher-file" }));

      await expect(
        prepareSpotExecutionWithUploads(
          { ...validExecution, amountYuan },
          [{ name: "付款凭证.png" }],
          upload
        )
      ).rejects.toThrow("本次实际付款金额必须是大于 0、最多 2 位小数的金额");
      expect(upload).not.toHaveBeenCalled();
    }
  );

  it("does not upload an execution voucher above the BIGINT cents range", async () => {
    const upload = vi.fn(async () => ({ id: "voucher-file" }));

    await expect(
      prepareSpotExecutionWithUploads(
        { ...validExecution, amountYuan: postgresBigIntOverflowYuan },
        [{ name: "付款凭证.png" }],
        upload
      )
    ).rejects.toThrow("本次实际付款金额超出系统可保存范围");
    expect(upload).not.toHaveBeenCalled();
  });

  it.each([
    ["invalid paidAt", { paidAt: "invalid" }],
    ["future paidAt", { paidAt: "2999-01-01T00:00:00.000Z" }],
    ["invalid method", { paymentMethod: "wire" }],
    ["missing channel", { paymentChannelId: "   " }],
    ["missing UUID", { randomUUID: null }]
  ])("does not upload an execution voucher for %s", async (_label, override) => {
    const upload = vi.fn(async () => ({ id: "voucher-file" }));

    await expect(
      prepareSpotExecutionWithUploads(
        { ...validExecution, ...override },
        [{ name: "付款凭证.png" }],
        upload
      )
    ).rejects.toThrow();
    expect(upload).not.toHaveBeenCalled();
  });

  it("accepts Beijing today for a refund before uploading and keeps the chosen business date", async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-04T16:30:00Z"));
    const upload = vi.fn(async () => ({ id: "synthetic-refund-file" }));
    try {
      const result = await prepareSpotRefundWithUpload({ ...validRefund, receivedAt: "2026-11-05" }, { name: "退款凭证.png" }, upload);
      expect(result).toMatchObject({ receivedAt: "2026-11-05" }); expect(upload).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it.each(["3.333", "0", "0.00", "invalid"])(
    "does not upload a refund voucher for invalid or zero yuan input %s",
    async (amountYuan) => {
      const upload = vi.fn(async () => ({ id: "refund-file" }));

      await expect(
        prepareSpotRefundWithUpload(
          { ...validRefund, amountYuan },
          { name: "退款凭证.png" },
          upload
        )
      ).rejects.toThrow("退款到账金额必须是大于 0、最多 2 位小数的金额");
      expect(upload).not.toHaveBeenCalled();
    }
  );

  it("does not upload a refund voucher above the BIGINT cents range", async () => {
    const upload = vi.fn(async () => ({ id: "refund-file" }));

    await expect(
      prepareSpotRefundWithUpload(
        { ...validRefund, amountYuan: postgresBigIntOverflowYuan },
        { name: "退款凭证.png" },
        upload
      )
    ).rejects.toThrow("退款到账金额超出系统可保存范围");
    expect(upload).not.toHaveBeenCalled();
  });

  it.each([
    ["invalid receivedAt", { receivedAt: "invalid" }],
    ["future receivedAt", { receivedAt: "2999-01-01" }],
    ["invalid method", { refundMethod: "wire" }],
    ["missing UUID", { randomUUID: null }]
  ])("does not upload a refund voucher for %s", async (_label, override) => {
    const upload = vi.fn(async () => ({ id: "refund-file" }));

    await expect(
      prepareSpotRefundWithUpload(
        { ...validRefund, ...override },
        { name: "退款凭证.png" },
        upload
      )
    ).rejects.toThrow();
    expect(upload).not.toHaveBeenCalled();
  });

  it("uploads once for each fully prepared valid payload", async () => {
    const draftUpload = vi.fn(async () => ({ id: "draft-file" }));
    const executionUpload = vi.fn(async () => ({ id: "voucher-file" }));
    const refundUpload = vi.fn(async () => ({ id: "refund-file" }));

    await expect(
      prepareSpotPaymentDraftWithUploads(
        validPaymentDraft({
          paymentLines: [
            {
              procurementLineId: "line-max",
              paymentQuantity: "1.00",
              unitPrice: postgresBigIntMaxYuan,
              expectedInvoiceCondition: "no_invoice"
            }
          ]
        }),
        [],
        [{ name: "付款依据.pdf" }],
        "merchant_quote",
        draftUpload
      )
    ).resolves.toMatchObject({
      paymentType: "company_direct",
      attachments: [{ fileId: "draft-file", category: "merchant_quote" }]
    });
    await expect(
      prepareSpotExecutionWithUploads(
        { ...validExecution, amountYuan: postgresBigIntMaxYuan },
        [{ name: "付款凭证.png" }],
        executionUpload
      )
    ).resolves.toMatchObject({
      amountCents: "9223372036854775807",
      idempotencyKey: "spot-payment-uuid-1",
      voucherFileIds: ["voucher-file"]
    });
    await expect(
      prepareSpotRefundWithUpload(
        { ...validRefund, amountYuan: postgresBigIntMaxYuan },
        { name: "退款凭证.png" },
        refundUpload
      )
    ).resolves.toMatchObject({
      amountCents: "9223372036854775807",
      idempotencyKey: "spot-refund-uuid-1",
      voucherFileId: "refund-file"
    });
    expect(draftUpload).toHaveBeenCalledTimes(1);
    expect(executionUpload).toHaveBeenCalledTimes(1);
    expect(refundUpload).toHaveBeenCalledTimes(1);
  });

  it("exposes the existing return and procurement revision workflows", () => {
    const procurement = pageSource(
      "SpotProcurementDetailPage.vue"
    );
    const payment = pageSource(
      "SpotProcurementPaymentDetailPage.vue"
    );

    expect(procurement).toContain('"return_to_applicant"');
    expect(procurement).toContain("resolveInlineApprovalReturnDecision");
    expect(procurement).toContain("createSpotProcurementVersion");
    expect(procurement).toContain("create_version");
    expect(procurement).toContain(
      'key === "create_version"'
    );
    expect(procurement).toContain("editQuotationFiles");
    expect(procurement).toContain(
      "spotProcurementQuotationFileError"
    );
    expect(procurement).toContain("retainedSpotProcurementAttachments");
    expect(procurement).toContain("file.status !== 'active'");
    expect(procurement).toContain("canRemove: !actionBusy.value");
    expect(procurement).not.toMatch(/\bremovable\s*:/);
    expect(procurement).toContain("spotProcurementReferencePhotoFileError");
    expect(procurement).toContain("applicationDepartment");
    expect(procurement).toContain("requestedArrivalAt");
    expect(procurement).not.toMatch(/supplierName|unitPrice|invoiceMode/u);
    expect(payment).toContain('"return_to_applicant"');
    expect(payment).toContain('"return_to_previous"');
    expect(payment).toContain("merchantPayeeMismatchNote");
    expect(payment).toContain("付款主体已调整");
    expect(payment).toContain("按本轮冻结岗位重新审批");
    expect(payment).toContain("result.newDraftPaymentId");
    expect(payment).toContain("router.push('/零星采购工作台?tab=payments')");
    expect(payment).not.toContain("router.push('/零星材料付款')");
  });

  it("uses server-owned lifecycle actions for procurement and A5 payment drafts", () => {
    const procurement = pageSource("SpotProcurementDetailPage.vue");
    const payment = pageSource("SpotProcurementPaymentDetailPage.vue");
    const paymentWorkbench = pageSource("components/SpotProcurementPaymentTabPanel.vue");

    expect(procurement).not.toContain("<BusinessDraftAction");
    expect(procurement).not.toContain("<BusinessActionPanel");
    expect(procurement).not.toContain("<SpotProcurementSubmissionHistory");
    expect(procurement).toContain("openDraftLifecycleDialog");
    expect(procurement).toContain("abandonSpotProcurementDraft");
    expect(procurement).toContain('"delete_pristine_draft"');
    expect(procurement).toContain('"abandon_application"');
    expect(procurement).toContain("recreateSpotProcurementPaymentDraft");
    expect(procurement).toContain('actionEnabled("create_payment_draft")');
    expect(payment).toContain("abandonSpotProcurementPaymentDraft");
    expect(payment).toContain("expectedUpdatedAt: current.payment.updatedAt");
    expect(payment).toContain("删除付款草稿");
    expect(paymentWorkbench).toContain('view: activeView.value');
    expect(paymentWorkbench).toContain('result.viewCounts');
    expect(paymentWorkbench).toContain('result.amountSummary');
  });

  it("keeps both workbench ledgers on JgLedgerTable with wide scroll regions, full wrapping, createdAt/summary columns and sorting", () => {
    const procurement = pageSource("SpotProcurementWorkbenchPage.vue");
    const payment = pageSource("components/SpotProcurementPaymentTabPanel.vue");

    expect(procurement).toContain("jg-responsive-ledger");
    expect(payment).not.toContain("jg-responsive-ledger");
    expect(payment).not.toContain("BusinessPageHeader");
    expect(payment).not.toContain("刷新数据");
    expect(payment).toContain("<JgFilterBar");
    expect(payment).toContain("<t-pagination");
    for (const source of [procurement, payment]) {
      expect(source).toContain("<JgLedgerTable");
      expect(source).toContain('table-width-mode="wide"');
      expect(source).toContain("<JgLedgerSummaryCell");
      expect(source).not.toContain("ellipsis: true");
      expect(source).not.toContain("table-content-width=");
      expect(source).not.toContain("<LedgerColumnSettings");
    }
    expect(procurement).toContain('pageId: "spot-procurement-ledger"');
    expect(procurement).toContain('label: "采购编号"');
    expect(procurement).toContain('label: "申请人 / 采购人"');
    expect(procurement).toContain('label: "材料与原因摘要"');
    expect(procurement).toContain('label: "采购待办 / 付款"');
    expect(procurement).toContain('label: "状态 / 当前待办人"');
    expect(procurement).toContain('label: "提交时间"');
    expect(procurement).toContain('label: "更新时间"');
    expect(procurement).toContain("row.receiptWorkbench.materialSummary");
    expect(procurement).not.toContain("text-overflow: ellipsis");

    expect(payment).toContain('pageId: "spot-procurement-payment-ledger"');
    expect(payment).toContain('label: "付款编号"');
    expect(payment).toContain('label: "采购编号"');
    expect(payment).toContain('label: "采购材料 / 付款事由"');
    expect(payment).toContain('label: "商户 / 收款对象"');
    expect(payment).toContain('label: "审批金额"');
    expect(payment).toContain('label: "实付 / 退款 / 剩余"');
    expect(payment).toContain('label: "发票资料"');
    expect(payment).toContain('label: "状态 / 当前待办人"');
    expect(payment).toContain('label: "提交时间"');
    expect(payment).toContain('label: "更新时间"');
    expect(payment).toContain('label: "操作"');
    expect(payment).toContain("paymentProgress(row)");
    expect(payment).toContain("paymentProgressBreakdown(row)");
    expect(payment).toContain("receiptInvoice(row)");
  });

  it("supports V2 direct payment, advance reimbursement, manual closure, and invoice upload without batch or receipt panels", () => {
    const workbench = pageSource("SpotProcurementWorkbenchPage.vue");
    const detail = pageSource("SpotProcurementDetailPage.vue");
    const directDialog = pageSource("components/DirectSpotPaymentDialog.vue");
    const paymentDetail = pageSource("SpotProcurementPaymentDetailPage.vue");
    const nav = pageSource("components/ProcurementBusinessNav.vue");

    expect(workbench).toContain("SpotProcurementPaymentTabPanel");
    expect(workbench).toContain("v-if=\"activeWorkbenchTab === 'requests'\"");
    expect(workbench).toContain("payment.paymentId");
    expect(nav).toContain("付款记录");
    expect(nav).not.toContain("历史收货");
    expect(detail).toContain("DirectSpotPaymentDialog");
    expect(detail).toContain("发起零星材料付款审批");
    expect(detail).toContain("员工垫付报销");
    expect(detail).toContain("标记采购完成");
    expect(detail).not.toContain("ActualPurchaseBatchPanel");
    expect(directDialog).toContain("createDirectSpotPayment");
    expect(directDialog).toContain("submitImmediately");
    expect(paymentDetail).toContain("uploadSpotPaymentInvoiceFile");
    expect(paymentDetail).toContain("executeSpotProcurementInvoiceAppend");
    expect(paymentDetail).toContain("submitDirectV2DraftDirectly");
    expect(paymentDetail).not.toContain("发起少货处理");
  });

  it("builds the payment workbench around server tasks and server summaries", () => {
    const payment = pageSource("components/SpotProcurementPaymentTabPanel.vue");
    const queue = pageSource("components/PaymentTaskQueue.vue");
    const status = readFileSync(
      fileURLToPath(new URL("../../components/JgStatusTag.vue", import.meta.url)),
      "utf8"
    );

    expect(payment).toContain('ref<SpotPaymentWorkbenchView>("mine")');
    expect(payment).toContain("view: activeView.value");
    expect(payment).toContain("result.amountSummary");
    expect(payment).toContain("result.viewCounts");
    expect(payment).toContain("latestPaymentRequestId");
    expect(payment).toContain("requestId !== latestPaymentRequestId");
    expect(payment).toContain("rows.value = []");
    expect(payment).toContain("<PaymentTaskQueue");
    expect(payment).toContain("<JgStatusTag");
    expect(payment).toContain("spotPaymentTaskPresentation");
    expect(payment).not.toContain("sumCents");
    expect(queue).not.toContain("当前待办任务");
    expect(queue).not.toContain("payment-task-queue__strip");
    expect(queue).toContain(':aria-pressed="activeView === view.value"');
    expect(queue).not.toContain("fetchSpotProcurementPayments");
    expect(status).toContain("<t-tag");
    expect(status).toContain('variant="light"');
  });

  it("keeps payment refund and invoice append actions on SpotProcurementPaymentDetailPage without routing to retired receipt pages", () => {
    const payment = pageSource("SpotProcurementPaymentDetailPage.vue");
    const invoiceAppendRegistration = pageActionRegistry.actions.find(
      (action) => action.id === "spot-procurement.invoice-append"
    );

    expect(invoiceAppendRegistration).toMatchObject({
      usage: "background",
      routePaths: ["/零星材料付款/:paymentId"],
      sourceFile:
        "apps/web-admin/src/pages/spot-procurement/SpotProcurementPaymentDetailPage.vue",
      trigger: {
        element: "module",
        event: "call",
        handler: "appendSpotPaymentInvoiceWithCapability"
      },
      capability: {
        kind: "server_boolean",
        source: "capability.canAppendInvoice"
      },
      wrappers: [
        {
          apiFile: "apps/web-admin/src/api/spot-procurement.api.ts",
          name: "executeSpotProcurementInvoiceAppend"
        }
      ]
    });

    expect(payment).toContain("prepareSpotRefundWithUpload(");
    expect(payment).toContain("const fresh = await fetchSpotProcurementPaymentDetail(paymentIdCoordinate)");
    expect(payment).toContain('fresh.currentTask.key === "record_refund"');
    expect(payment).toContain("fresh.currentTask.enabled === true");
    expect(payment.indexOf("const fresh = await fetchSpotProcurementPaymentDetail(paymentIdCoordinate)")).toBeLessThan(
      payment.indexOf("prepareSpotRefundWithUpload(")
    );
    expect(payment).toContain("recordSpotProcurementRefundForPayment(");
    expect(payment).toContain("uploadSpotProcurementRefundVoucherForPayment(");
    expect(payment).toContain("payment-refund-form");
    expect(payment).toContain("payment-refund-receipt");
    expect(payment).not.toContain("router.push(`/零星采购收货/");
  });

  it("binds procurement submission to the immutable server capability and direct causal wrapper chain", () => {
    const detail = pageSource("SpotProcurementDetailPage.vue");
    const registration = pageActionRegistry.actions.find(
      (action) => action.id === "spot-procurement.submit"
    );

    expect(registration?.capability).toMatchObject({
      source: "spotProcurementCapability.availableActions",
      key: "submit_approval"
    });
    expect(detail).toContain(
      "const submitApprovalAction = computed(() =>"
    );
    expect(detail).toContain(
      "spotProcurementCapability.value.availableActions.find("
    );
    expect(detail).toContain(
      "const request = submitSpotProcurement("
    );
    expect(detail).toContain(
      "requireCurrentSubmitProcurementId(context)"
    );
    expect(detail).toContain(
      ".then(() => completeSubmit(context))"
    );
    expect(detail).toContain(
      "submitApprovalAction?.enabled"
    );
    expect(detail).toContain("submitApprovalAction.label");
    expect(detail).not.toContain(
      'v-if="actionEnabled(\'submit_approval\')"'
    );
  });

  it("rejects a forged submit gate before calling the wrapper or setting busy", () => {
    spotPageRuntime.route.params.procurementId = "procurement-a";
    spotPageRuntime.submitProcurement.mockReset();
    const { bindings, scope } = setupPage<ProcurementDetailPageBindings>(
      SpotProcurementDetailPage
    );
    bindings.detail.value = submissionDetail("procurement-a");
    bindings.spotProcurementCapability.value =
      submissionDetail("procurement-stale");
    bindings.actionBusy.value = false;

    try {
      expect(() => bindings.runSubmit()).toThrow(
        "采购提交操作上下文已失效"
      );
      expect(spotPageRuntime.submitProcurement).not.toHaveBeenCalled();
      expect(bindings.actionBusy.value).toBe(false);
    } finally {
      scope.stop();
    }
  });

  it("does not let a completed procurement submission refresh, message or clear busy on a later route", async () => {
    const pending = deferred();
    spotPageRuntime.route.params.procurementId = "procurement-a";
    spotPageRuntime.fetchDetail.mockReset();
    spotPageRuntime.fetchDetail
      .mockReturnValueOnce(new Promise(() => undefined))
      .mockRejectedValue(new Error("stale refresh must not run"));
    spotPageRuntime.submitProcurement.mockReset();
    spotPageRuntime.submitProcurement.mockReturnValueOnce(pending.promise);
    const { bindings, scope } = setupPage<ProcurementDetailPageBindings>(
      SpotProcurementDetailPage
    );
    const detailA = submissionDetail("procurement-a");
    bindings.detail.value = detailA;
    bindings.spotProcurementCapability.value = detailA;

    const action = bindings.runSubmit();
    spotPageRuntime.route.params.procurementId = "procurement-b";
    await nextTick();
    expect(spotPageRuntime.fetchDetail).toHaveBeenCalledTimes(1);
    bindings.detail.value = submissionDetail("procurement-b");
    bindings.spotProcurementCapability.value =
      submissionDetail("procurement-b");
    bindings.actionMessage.value = "采购 B 已加载";
    bindings.actionBusy.value = true;

    try {
      pending.resolve();
      await action;

      expect(spotPageRuntime.submitProcurement).toHaveBeenCalledTimes(1);
      expect(spotPageRuntime.submitProcurement).toHaveBeenCalledWith(
        "procurement-a", undefined
      );
      expect(spotPageRuntime.fetchDetail).toHaveBeenCalledTimes(1);
      expect(bindings.actionMessage.value).toBe("采购 B 已加载");
      expect(bindings.actionBusy.value).toBe(true);
    } finally {
      scope.stop();
    }
  });

  it("keeps busy false when the procurement submission wrapper throws before returning a promise", () => {
    spotPageRuntime.route.params.procurementId = "procurement-a";
    spotPageRuntime.submitProcurement.mockReset();
    spotPageRuntime.submitProcurement.mockImplementationOnce(() => {
      throw new Error("同步创建请求失败");
    });
    const { bindings, scope } = setupPage<ProcurementDetailPageBindings>(
      SpotProcurementDetailPage
    );
    const detail = submissionDetail("procurement-a");
    bindings.detail.value = detail;
    bindings.spotProcurementCapability.value = detail;
    bindings.actionBusy.value = false;

    try {
      expect(() => bindings.runSubmit()).toThrow("同步创建请求失败");
      expect(bindings.actionBusy.value).toBe(false);
    } finally {
      scope.stop();
    }
  });

  it("does not let an older same-procurement submission overwrite the latest result", async () => {
    const older = deferred();
    const latest = deferred();
    spotPageRuntime.route.params.procurementId = "procurement-a";
    spotPageRuntime.fetchDetail.mockReset();
    spotPageRuntime.fetchDetail.mockRejectedValue(
      new Error("旧请求不应刷新")
    );
    spotPageRuntime.submitProcurement.mockReset();
    spotPageRuntime.submitProcurement
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(latest.promise);
    const { bindings, scope } = setupPage<ProcurementDetailPageBindings>(
      SpotProcurementDetailPage
    );
    const detail = submissionDetail("procurement-a");
    bindings.detail.value = detail;
    bindings.spotProcurementCapability.value = detail;

    const olderAction = bindings.runSubmit();
    const latestAction = bindings.runSubmit();

    try {
      latest.reject(new Error("最新请求失败"));
      await latestAction;
      expect(bindings.actionMessage.value).toBe("最新请求失败");

      older.resolve();
      await olderAction;

      expect(spotPageRuntime.fetchDetail).not.toHaveBeenCalled();
      expect(bindings.actionMessage.value).toBe("最新请求失败");
      expect(bindings.actionBusy.value).toBe(false);
    } finally {
      scope.stop();
    }
  });

  it("drives abnormal termination only from server action keys and existing confirmation UI", () => {
    const detail = pageSource("SpotProcurementDetailPage.vue");

    expect(detail).toContain("requestSpotProcurementAbnormalTermination");
    expect(detail).toContain("confirmSpotProcurementAbnormalTermination");
    expect(detail).toContain(
      "const spotProcurementCapability = ref<SpotProcurementDetailReadModel | null>(null)"
    );
    expect(detail).toContain(
      'action.key === "request_abnormal_termination"'
    );
    expect(detail).toContain(
      'action.key === "confirm_abnormal_termination"'
    );
    expect(detail).toContain(
      'v-if="abnormalTerminationRequestAction?.enabled"'
    );
    expect(detail).toContain(
      'v-if="abnormalTerminationConfirmAction?.enabled"'
    );
    expect(detail).toContain("let detailRouteGeneration = 0");
    expect(detail).toContain("let detailLoadRequestId = 0");
    expect(detail).toContain("requestId !== detailLoadRequestId");
    expect(detail).toContain("generation !== detailRouteGeneration");
    expect(detail).toContain("procurementId.value !== expectedProcurementId");
    expect(detail).toContain("function clearDetailRouteContext()");
    expect(detail).toContain(
      "context.routeGeneration === detailRouteGeneration"
    );
    expect(detail).toContain(
      "function requireCurrentAbnormalTerminationRequestProcurementId("
    );
    expect(detail).toContain(
      "function requireCurrentAbnormalTerminationConfirmProcurementId("
    );
    expect(detail).toContain(
      "const request = requestSpotProcurementAbnormalTermination("
    );
    expect(detail).toContain(
      "requireCurrentAbnormalTerminationRequestProcurementId(context)"
    );
    expect(detail).toContain(
      "const request = confirmSpotProcurementAbnormalTermination("
    );
    expect(detail).toContain(
      "requireCurrentAbnormalTerminationConfirmProcurementId(context)"
    );
    expect(detail).toContain("<SensitiveActionDialog");
    expect(detail).toContain("abnormalTerminationRequestProcurementId.value = current.procurement.id");
    expect(detail).toContain("abnormalTerminationConfirmProcurementId.value = current.procurement.id");
    expect(detail).toContain("confirmation.procurementId = \"\"");
    expect(detail).toContain("@confirm=\"requestAbnormalTerminationAction\"");
    expect(detail).toContain("@confirm=\"confirmAbnormalTerminationAction\"");
    expect(detail).toContain(
      ".then(() => completeAbnormalTerminationRequest(context))"
    );
    expect(detail).toContain(
      ".then(() => completeAbnormalTerminationConfirm(context))"
    );
    expect(detail).not.toContain("openConfirmation('abnormal_termination_request')");
    expect(detail).not.toContain("openConfirmation('abnormal_termination_confirm')");
    expect(detail).not.toMatch(/roleKeys|finance_staff|finance_director/u);
  });

  it.each(["request", "confirm"] as const)(
    "does not let a completed abnormal-termination %s refresh, clear or message a later route",
    async (kind) => {
      const pending = deferred();
      spotPageRuntime.route.params.procurementId = "procurement-a";
      spotPageRuntime.fetchDetail.mockReset();
      spotPageRuntime.fetchDetail
        .mockReturnValueOnce(new Promise(() => undefined))
        .mockRejectedValue(new Error("stale refresh must not run"));
      spotPageRuntime.requestAbnormalTermination.mockReset();
      spotPageRuntime.confirmAbnormalTermination.mockReset();
      const mutation =
        kind === "request"
          ? spotPageRuntime.requestAbnormalTermination
          : spotPageRuntime.confirmAbnormalTermination;
      mutation.mockReturnValueOnce(pending.promise);
      const { bindings, scope } = setupPage<ProcurementDetailPageBindings>(
        SpotProcurementDetailPage
      );
      const detail = terminationDetail();
      bindings.spotProcurementCapability.value = detail;
      bindings.detail.value = detail;

      try {
        let action: Promise<unknown>;
        if (kind === "request") {
          bindings.openAbnormalTerminationRequest();
          action = bindings.requestAbnormalTerminationAction({
            reason: "付款后发现供应商无法履约"
          });
        } else {
          bindings.openAbnormalTerminationConfirm();
          action = bindings.confirmAbnormalTerminationAction();
        }

        spotPageRuntime.route.params.procurementId = "procurement-b";
        await nextTick();
        expect(spotPageRuntime.fetchDetail).toHaveBeenCalledTimes(1);
        bindings.actionMessage.value = "采购 B 已加载";
        bindings.actionBusy.value = true;
        if (kind === "request") {
          bindings.abnormalTerminationRequestVisible.value = true;
          bindings.abnormalTerminationRequestProcurementId.value =
            "procurement-b";
        } else {
          bindings.abnormalTerminationConfirmVisible.value = true;
          bindings.abnormalTerminationConfirmProcurementId.value =
            "procurement-b";
        }

        pending.resolve();
        await action;

        expect(mutation).toHaveBeenCalledWith(
          "procurement-a",
          ...(kind === "request"
            ? [{ reason: "付款后发现供应商无法履约" }]
            : [])
        );
        expect(spotPageRuntime.fetchDetail).toHaveBeenCalledTimes(1);
        expect(bindings.actionMessage.value).toBe("采购 B 已加载");
        expect(bindings.actionBusy.value).toBe(true);
        if (kind === "request") {
          expect(bindings.abnormalTerminationRequestVisible.value).toBe(true);
          expect(
            bindings.abnormalTerminationRequestProcurementId.value
          ).toBe("procurement-b");
        } else {
          expect(bindings.abnormalTerminationConfirmVisible.value).toBe(true);
          expect(
            bindings.abnormalTerminationConfirmProcurementId.value
          ).toBe("procurement-b");
        }
      } finally {
        scope.stop();
      }
    }
  );

  it.each(["request", "confirm"] as const)(
    "rejects a stale abnormal-termination %s preflight before calling the wrapper or setting busy",
    (kind) => {
      spotPageRuntime.route.params.procurementId = "procurement-a";
      spotPageRuntime.requestAbnormalTermination.mockReset();
      spotPageRuntime.confirmAbnormalTermination.mockReset();
      const mutation =
        kind === "request"
          ? spotPageRuntime.requestAbnormalTermination
          : spotPageRuntime.confirmAbnormalTermination;
      const { bindings, scope } = setupPage<ProcurementDetailPageBindings>(
        SpotProcurementDetailPage
      );
      bindings.actionBusy.value = false;
      if (kind === "request") {
        bindings.abnormalTerminationRequestProcurementId.value =
          "procurement-stale";
      } else {
        bindings.abnormalTerminationConfirmProcurementId.value =
          "procurement-stale";
      }

      try {
        expect(() =>
          kind === "request"
            ? bindings.requestAbnormalTerminationAction({
                reason: "付款后发现供应商无法履约"
              })
            : bindings.confirmAbnormalTerminationAction()
        ).toThrow("异常终止操作上下文已失效");
        expect(mutation).not.toHaveBeenCalled();
        expect(bindings.actionBusy.value).toBe(false);
      } finally {
        scope.stop();
      }
    }
  );

  it("uses the approved shared business components instead of a second UI system", () => {
    const sources = [
      "SpotProcurementWorkbenchPage.vue",
      "SpotProcurementDetailPage.vue",
      "components/SpotProcurementPaymentTabPanel.vue",
      "SpotProcurementPaymentDetailPage.vue"
    ].map(pageSource);
    const combined = sources.join("\n");

    expect(combined).toContain("JgPageHeader");
    expect(combined).toContain("JgDetailHeader");
    expect(combined).toContain("JgFilterBar");
    expect(combined).not.toContain("BusinessActionPanel");
    expect(combined).toContain("EvidenceFileCards");
    expect(combined).toContain("SensitiveActionDialog");
    expect(combined).not.toMatch(/element-plus|ant-design-vue|naive-ui/iu);
  });

  it("hides 新建采购申请 from roles without spot_procurement.create permission", () => {
    const workbench = pageSource("SpotProcurementWorkbenchPage.vue");
    expect(workbench).toContain('canPerform("spot_procurement.create"');
    expect(workbench).toContain('v-if="canCreateSpotProcurement"');
    expect(workbench).toContain("if (!canCreateSpotProcurement.value) return;");
  });

  it("prevents silent 800ms server draft creation on cancel, surfaces draft actions in detail header, and uses router.push for payment detail navigation", () => {
    const workbench = pageSource("SpotProcurementWorkbenchPage.vue");
    const detail = pageSource("SpotProcurementDetailPage.vue");
    const paymentTab = pageSource("components/SpotProcurementPaymentTabPanel.vue");

    expect(workbench).not.toContain("void persistDraft(true)");
    expect(workbench).toMatch(/function discardCreate\(\)[\s\S]*?recovery\?\.complete\(\)[\s\S]*?resetCreateForm\(\)/u);

    expect(detail).toMatch(/<JgDetailHeader[\s\S]*?<template #actions>[\s\S]*?actionEnabled\('edit_draft'\)[\s\S]*?actionEnabled\('delete_pristine_draft'\)/u);

    expect(paymentTab).not.toContain("openRouteInNewTab");
    expect(paymentTab).toContain("router.push(`/零星材料付款/${encodeURIComponent(paymentId)}`)");
  });

  it("omits expectedDraftRevision and expectedVersionId when creating a procurement version while preserving them for draft updates", async () => {
    spotPageRuntime.route.params.procurementId = "procurement-a";
    spotPageRuntime.createVersion.mockReset().mockResolvedValue({
      procurementId: "procurement-a",
      versionId: "version-b",
      draftRevision: 1
    });
    spotPageRuntime.updateDraft.mockReset().mockResolvedValue({
      procurementId: "procurement-a",
      versionId: "version-a",
      draftRevision: 4
    });
    spotPageRuntime.fetchDefinitions.mockReset().mockResolvedValue({
      application: { version: 2 },
      line: { version: 2 }
    });

    const editableDetail = {
      procurement: {
        id: "procurement-a",
        code: "CG-2026-001",
        project: { id: "project-1", code: "PRJ-1", name: "测试项目" }
      },
      currentVersion: {
        id: "version-a",
        draftRevision: 3,
        requestProtocolVersion: 2,
        applicationDepartment: "工程部",
        applicationName: "张三",
        requestedArrivalAt: "2026-12-30T00:00:00.000Z",
        estimatedTotalAmount: "500.00",
        reason: "施工急用",
        note: "备注"
      },
      lines: [
        {
          id: "line-1",
          materialName: "膨胀螺栓",
          specification: "M12",
          unit: "套",
          quantity: "10",
          estimatedUnitPrice: "50.00",
          estimatedAmount: "500.00",
          note: ""
        }
      ],
      attachments: [],
      availableActions: [
        { key: "create_version", label: "发起采购版本变更", enabled: true, disabledReason: null },
        { key: "edit_draft", label: "编辑草稿", enabled: true, disabledReason: null }
      ]
    };

    const updatedDetail = {
      ...editableDetail,
      currentVersion: { ...editableDetail.currentVersion, draftRevision: 4 }
    };

    const { bindings, scope } = setupPage<ProcurementDetailPageBindings>(
      SpotProcurementDetailPage
    );

    try {
      // 1) Version creation: must NOT send expectedDraftRevision or expectedVersionId
      spotPageRuntime.fetchDetail.mockReset().mockResolvedValue(editableDetail);
      bindings.detail.value = structuredClone(editableDetail);
      bindings.spotProcurementCapability.value = structuredClone(editableDetail);

      await bindings.openEdit("version");
      bindings.editForm.changeReason = "现场增量补购";
      await bindings.saveDraft(false);

      expect(spotPageRuntime.createVersion).toHaveBeenCalledTimes(1);
      const [versionProcId, versionPayload] = spotPageRuntime.createVersion.mock.calls[0] as [
        string,
        Record<string, unknown>
      ];
      expect(versionProcId).toBe("procurement-a");
      expect(versionPayload.changeReason).toBe("现场增量补购");
      expect("expectedDraftRevision" in versionPayload).toBe(false);
      expect("expectedVersionId" in versionPayload).toBe(false);

      // 2) Draft update: MUST include expectedDraftRevision and expectedVersionId
      spotPageRuntime.fetchDetail
        .mockReset()
        .mockResolvedValueOnce(structuredClone(editableDetail)) // openEdit fresh fetch
        .mockResolvedValueOnce(structuredClone(editableDetail)) // updateSpotProcurementDraftWithCapability
        .mockResolvedValueOnce(structuredClone(updatedDetail))  // confirmed read after save
        .mockResolvedValueOnce(structuredClone(updatedDetail)); // loadDetail
      bindings.detail.value = structuredClone(editableDetail);
      bindings.spotProcurementCapability.value = structuredClone(editableDetail);

      await bindings.openEdit("draft");
      await bindings.saveDraft(false);

      expect(spotPageRuntime.updateDraft).toHaveBeenCalledTimes(1);
      const [draftProcId, draftPayload] = spotPageRuntime.updateDraft.mock.calls[0] as [
        string,
        Record<string, unknown>
      ];
      expect(draftProcId).toBe("procurement-a");
      expect(draftPayload.expectedDraftRevision).toBe(3);
      expect(draftPayload.expectedVersionId).toBe("version-a");
    } finally {
      scope.stop();
    }
  });

  it("Wave 2: supports projectId selection with TDesign confirmation dialog in initial draft edit modal, and keeps withdraw reason optional without password", () => {
    const detail = pageSource("SpotProcurementDetailPage.vue");
    expect(detail).toContain('data-testid="spot-edit-project-select"');
    expect(detail).toContain('data-testid="spot-edit-project-switch-dialog"');
    expect(detail).toContain("canEditProjectInDraft");
    expect(detail).toContain("fetchSpotProcurementCreateProjectOptions");
    expect(detail).toContain("createDebouncedRecoverySaver");
    expect(detail).toContain(':error-code="confirmation.errorCode"');
    expect(detail).toMatch(/withdraw:\s*\{[\s\S]*?requireReason:\s*false[\s\S]*?requirePassword:\s*false/u);
  });

  it("awaits target project definitions BEFORE mutating editForm.projectId so failed/closed switches never trigger stray autosave", async () => {
    vi.useFakeTimers();
    spotPageRuntime.route.params.procurementId = "procurement-a";
    spotPageRuntime.updateDraft.mockReset().mockResolvedValue({ draftRevision: 4 });
    spotPageRuntime.fetchDefinitions.mockReset();

    const editableDetail = {
      procurement: {
        id: "procurement-a",
        code: "LCG-002",
        status: "draft",
        project: { id: "proj-1", code: "P1", name: "原项目" }
      },
      versions: [{ id: "version-a", status: "draft" }],
      currentVersion: {
        id: "version-a",
        draftRevision: 3,
        requestProtocolVersion: 2,
        applicationDepartment: "工程部",
        applicationName: "张三",
        requestedArrivalAt: "2026-12-30T00:00:00.000Z",
        estimatedTotalAmount: "500.00",
        reason: "施工急用",
        note: "备注"
      },
      lines: [
        {
          id: "line-1",
          materialName: "膨胀螺栓",
          specification: "M12",
          unit: "套",
          quantity: "10",
          estimatedUnitPrice: "50.00",
          estimatedAmount: "500.00",
          note: ""
        }
      ],
      attachments: [],
      availableActions: [
        { key: "edit_draft", label: "编辑草稿", enabled: true, disabledReason: null }
      ]
    };

    const { bindings, scope } = setupPage<ProcurementDetailPageBindings>(
      SpotProcurementDetailPage
    );

    try {
      spotPageRuntime.fetchDetail.mockReset().mockResolvedValue(structuredClone(editableDetail));
      bindings.detail.value = structuredClone(editableDetail);
      bindings.spotProcurementCapability.value = structuredClone(editableDetail);

      await bindings.openEdit("draft");
      expect(bindings.editForm.projectId).toBe("proj-1");

      // 1) Failed/unauthorized project switch: must keep original projectId and NOT fire 800ms autosave
      const failingDefs = deferred<{ application: { version: number }; line: { version: number } }>();
      spotPageRuntime.fetchDefinitions.mockReturnValueOnce(failingDefs.promise);
      bindings.handleEditProjectSelectChange("proj-unauthorized");
      const failedSwitch = bindings.confirmEditProjectSwitch();

      // While awaiting definitions, projectId MUST NOT be mutated prematurely
      expect(bindings.editForm.projectId).toBe("proj-1");

      failingDefs.reject(new Error("当前账号暂无该项目或当前审批环节的处理权限。"));
      await failedSwitch;
      await nextTick();
      vi.advanceTimersByTime(1_000);

      expect(bindings.editForm.projectId).toBe("proj-1");
      expect(bindings.editError.value).toContain("暂无该项目");
      expect(spotPageRuntime.updateDraft).not.toHaveBeenCalled();

      // 2) Successful project switch: updates projectId ONLY after definitions resolve
      const okDefs = deferred<{ application: { version: number }; line: { version: number } }>();
      spotPageRuntime.fetchDefinitions.mockReturnValueOnce(okDefs.promise);
      bindings.handleEditProjectSelectChange("proj-2");
      const okSwitch = bindings.confirmEditProjectSwitch();
      expect(bindings.editForm.projectId).toBe("proj-1");

      okDefs.resolve({ application: { version: 2 }, line: { version: 2 } });
      await okSwitch;
      await nextTick();
      expect(bindings.editForm.projectId).toBe("proj-2");
      expect(bindings.editError.value).toBe("");

      // 3) Discarding edit modal while a project switch is in flight ignores stale resolution
      const staleDefs = deferred<{ application: { version: number }; line: { version: number } }>();
      spotPageRuntime.fetchDefinitions.mockReturnValueOnce(staleDefs.promise);
      bindings.handleEditProjectSelectChange("proj-3");
      const staleSwitch = bindings.confirmEditProjectSwitch();
      bindings.discardEdit();
      staleDefs.resolve({ application: { version: 3 }, line: { version: 3 } });
      await staleSwitch;
      expect(bindings.editForm.projectId).toBe("proj-2");
    } finally {
      scope.stop();
      vi.useRealTimers();
    }
  });
});
