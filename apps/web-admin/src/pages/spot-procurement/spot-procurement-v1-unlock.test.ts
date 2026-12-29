import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { createSSRApp, defineComponent, effectScope, h, nextTick, reactive, type Component } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  SpotProcurementDetailReadModel,
  SpotProcurementLineReadModel
} from "../../api/spot-procurement.api";
import { useAuthStore } from "../../auth/auth.store";
import DirectSpotPaymentDialog from "./components/DirectSpotPaymentDialog.vue";
import SpotProcurementDetailPage from "./SpotProcurementDetailPage.vue";

const runtime = vi.hoisted(() => ({
  route: { params: { procurementId: "proc-v1" }, query: {} as Record<string, string> },
  routerPush: vi.fn(),
  fetchDetail: vi.fn(),
  createDirectSpotPayment: vi.fn(),
  uploadDirectFile: vi.fn(),
  fetchActiveCompanyEntities: vi.fn(),
  messageSuccess: vi.fn()
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRoute: () => runtime.route,
    useRouter: () => ({
      push: runtime.routerPush
    })
  };
});

vi.mock("tdesign-vue-next", async (importOriginal) => {
  const original = await importOriginal<typeof import("tdesign-vue-next")>();
  return {
    ...original,
    MessagePlugin: {
      ...original.MessagePlugin,
      success: runtime.messageSuccess
    }
  };
});

vi.mock("../../api/spot-procurement.api", async (importOriginal) => {
  const original = await importOriginal<
    typeof import("../../api/spot-procurement.api")
  >();
  return {
    ...original,
    fetchSpotProcurementDetail: runtime.fetchDetail,
    createDirectSpotPayment: runtime.createDirectSpotPayment,
    uploadSpotProcurementDirectPaymentFile: runtime.uploadDirectFile
  };
});

vi.mock("../../api/company-entity.api", () => ({
  fetchActiveCompanyEntities: runtime.fetchActiveCompanyEntities
}));

runtime.route = reactive(runtime.route);

function readLocal(relativePath: string) {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

function makeV1Detail(
  overrides: {
    requestProtocolVersion?: number;
    status?: SpotProcurementDetailReadModel["procurement"]["status"];
    form?: "real_application" | "legacy";
    canCreateDirectPayment?: boolean;
    canCloseProcurement?: boolean;
    payments?: SpotProcurementDetailReadModel["payments"];
    lines?: SpotProcurementLineReadModel[];
  } = {}
): SpotProcurementDetailReadModel {
  const form = overrides.form ?? "real_application";
  const canCreateDirectPayment = overrides.canCreateDirectPayment ?? true;
  const canCloseProcurement = overrides.canCloseProcurement ?? true;
  const status = overrides.status ?? "approved_in_progress";
  const payments: SpotProcurementDetailReadModel["payments"] = overrides.payments ?? [
    {
      id: "pay-legacy-draft",
      code: "LXCG-V1-001-V1-P001",
      procurement: { id: "proc-v1", code: "LXCG-V1-001" },
      project: { id: "project-1", code: "XM-001", name: "示范项目" },
      status: "draft",
      statusLabel: "付款草稿",
      draftOrigin: "auto_after_procurement_approval",
      sourcePaymentId: null,
      companyPaymentStatusLabel: "未申请付款",
      approval: { status: "none", statusLabel: "未提交", currentNodeName: "—", currentRoleKeys: [] },
      currentTask: {
        key: "edit_draft",
        label: "填写付款申请",
        scope: "mine",
        enabled: true,
        actorLabel: "张物资",
        action: { key: "edit_draft", label: "填写" }
      },
      handler: { id: "applicant-1", name: "张物资" },
      voucherStatus: "none",
      voucherStatusLabel: "—",
      paymentFactConsistent: true,
      createdAt: "2026-11-01T02:00:00.000Z",
      updatedAt: "2026-11-01T02:00:00.000Z",
      form: "legacy",
      payeeName: "老建材商行"
    } as unknown as SpotProcurementDetailReadModel["payments"][number],
    {
      id: "pay-legacy-paid",
      code: "LXCG-V1-001-V1-P002",
      procurement: { id: "proc-v1", code: "LXCG-V1-001" },
      project: { id: "project-1", code: "XM-001", name: "示范项目" },
      status: "paid",
      statusLabel: "公司付款已付",
      draftOrigin: "legacy_unknown",
      sourcePaymentId: null,
      companyPaymentStatusLabel: "已付清",
      approval: { status: "approved", statusLabel: "审批通过", currentNodeName: "已完成", currentRoleKeys: [] },
      currentTask: {
        key: "none",
        label: "—",
        scope: "none",
        enabled: false,
        actorLabel: "—",
        action: null
      },
      handler: { id: "applicant-1", name: "张物资" },
      voucherStatus: "complete",
      voucherStatusLabel: "凭证齐全",
      paymentFactConsistent: true,
      createdAt: "2026-11-02T02:00:00.000Z",
      updatedAt: "2026-11-02T02:00:00.000Z",
      form: "legacy",
      payeeName: "历史供应商"
    } as unknown as SpotProcurementDetailReadModel["payments"][number]
  ];

  return {
    procurement: {
      id: "proc-v1",
      code: "LXCG-V1-001",
      project: { id: "project-1", code: "XM-001", name: "示范项目" },
      supplierPartyId: null,
      supplierName: "",
      applicant: { id: "applicant-1", name: "张物资" },
      handler: { id: "applicant-1", name: "张物资" },
      status,
      statusLabel: status === "approved_in_progress" ? "已审批办理中" : "已办结",
      approvedAmountCents: "10000",
      actualCostCents: null,
      actualCost: { available: false, status: "not_available", label: "—" },
      closedAt: null,
      voidedAt: null,
      voidReason: null,
      createdAt: "2026-11-01T01:00:00.000Z",
      updatedAt: "2026-11-02T02:00:00.000Z",
      form,
      ...(form === "real_application"
        ? {
            payment: {
              paymentId: "pay-legacy-paid",
              status: "paid",
              statusLabel: "公司付款已付",
              approvalAmountCents: "10000",
              actualPaidAmountCents: "10000",
              refundAmountCents: "0",
              netPaidAmountCents: "10000",
              remainingAmountCents: "0",
              visibilityRestricted: false
            }
          }
        : {})
    },
    currentVersion: {
      id: "ver-v1",
      versionNo: 1,
      status: "approved",
      statusLabel: "审批通过",
      reason: "旧版零星材料采购",
      note: null,
      handlerUserId: "applicant-1",
      changeReason: null,
      changeSummary: null,
      submittedAt: "2026-11-01T01:00:00.000Z",
      approvedAt: "2026-11-01T01:30:00.000Z",
      createdByUserId: "applicant-1",
      createdAt: "2026-11-01T01:00:00.000Z",
      updatedAt: "2026-11-01T01:30:00.000Z",
      requestProtocolVersion: overrides.requestProtocolVersion ?? 1,
      estimatedTotalAmount: null
    } as SpotProcurementDetailReadModel["currentVersion"],
    versions: [],
    entrySnapshots: [],
    lines: overrides.lines ?? [
      {
        id: "line-v1-1",
        sortOrder: 1,
        materialName: "膨胀螺栓",
        specification: "M12",
        unit: "盒",
        quantity: "2",
        estimatedUnitPrice: null,
        estimatedAmount: null,
        invoiceMode: "invoice",
        invoiceType: null,
        vatRateOptionId: null,
        vatRateValue: null,
        vatRateLabel: null,
        unitPrice: "50",
        amountCents: "10000",
        usageLocation: null,
        note: "现场零星补充"
      }
    ],
    invoiceComposition: "unknown" as SpotProcurementDetailReadModel["invoiceComposition"],
    attachments: [],
    approval: {
      status: "approved",
      statusLabel: "审批通过",
      currentNodeName: "已完成",
      currentRoleKeys: []
    },
    approvalTimeline: [],
    payments,
    advanceReimbursements: [],
    paymentSummary:
      form === "legacy"
        ? {
            paymentCount: 1,
            activeSettlementAmountCents: "10000",
            companyPaymentAmountCents: "10000",
            paidAmountCents: "10000",
            supplierBalanceAmountCents: "0",
            executedSupplierBalanceAmountCents: "0",
            canceledAmountCents: "0",
            statusLabel: "公司付款已付",
            visibilityRestricted: false
          }
        : {
            paymentId: "pay-legacy-paid",
            status: "paid",
            statusLabel: "公司付款已付",
            approvalAmountCents: "10000",
            actualPaidAmountCents: "10000",
            refundAmountCents: "0",
            netPaidAmountCents: "10000",
            remainingAmountCents: "0",
            visibilityRestricted: false
          },
    receipt: { available: false, status: "not_available", label: "—" },
    invoiceCoverage: {
      available: false,
      status: "unavailable",
      label: "—",
      actualCostCents: "0",
      normalInvoiceCents: "0",
      confirmedNoInvoiceCents: "0",
      confirmedExceptionCents: "0",
      effectiveCoveredCents: "0",
      remainingCents: "0",
      pendingCount: 0,
      inconsistent: false
    },
    invoiceLedger: {
      available: false,
      currentCoordinates: null,
      invoices: [],
      allocations: [],
      noInvoiceConfirmations: [],
      invoiceExceptions: []
    },
    discrepancy: { available: false, status: "not_available", label: "—" },
    applicationPdf: {
      available: false,
      businessType: "spot_procurement_version",
      businessId: "ver-v1",
      disabledReason: null
    },
    availableActions: [
      {
        key: "create_direct_payment",
        label: "发起付款审批",
        kind: "primary",
        enabled: canCreateDirectPayment,
        disabledReason: canCreateDirectPayment ? null : "无权发起"
      },
      {
        key: "close_procurement",
        label: "标记采购办结",
        kind: "normal",
        enabled: canCloseProcurement,
        disabledReason: canCloseProcurement ? null : "存在审批中的付款申请，请待审批结束后再办结"
      }
    ],
    reviewApprovalContext: null,
    withdrawApprovalContext: null,
    primaryAction: canCreateDirectPayment ? "create_direct_payment" : null,
    disabledReasons: []
  };
}

interface DirectDialogBindings {
  form: {
    paymentType: "company_direct" | "handler_reimbursement";
    merchantName: string;
    payeeName: string;
    requestedAmountYuan: string;
    payerAccountKind: "company" | "public_cash" | "pending";
    paymentMethod: string;
    accountName: string;
    bankName: string;
    accountNumber: string;
    actualLines: Array<{
      materialName: string;
      specification: string;
      unit: string;
      quantity: string;
      unitPrice: string;
      amountYuan: string;
      note: string;
    }>;
  };
  errorMessage: { value: string };
  addLine: () => void;
  removeLine: (index: number) => void;
  onMerchantBlur: () => void;
  onLineMetricChange: (line: DirectDialogBindings["form"]["actualLines"][number]) => void;
  submit: (submitImmediately: boolean) => Promise<void>;
}

function setupDirectDialog(props: {
  visible: boolean;
  procurementId?: string;
  procurementCode?: string;
  projectName?: string;
  lines: SpotProcurementLineReadModel[];
}) {
  setActiveStoreRegistry(createStoreRegistry());
  const emitted: Array<{ event: string; args: unknown[] }> = [];
  const reactiveProps = reactive({
    visible: props.visible,
    procurementId: props.procurementId ?? "proc-v1",
    procurementCode: props.procurementCode ?? "LXCG-V1-001",
    projectName: props.projectName ?? "XM-001 · 示范项目",
    lines: props.lines
  });
  const scope = effectScope();
  const bindings = scope.run(() =>
    (
      DirectSpotPaymentDialog as unknown as {
        setup: (
          p: typeof reactiveProps,
          ctx: { emit: (event: string, ...args: unknown[]) => void; expose: () => void }
        ) => DirectDialogBindings;
      }
    ).setup(reactiveProps, {
      emit: (event, ...args) => emitted.push({ event, args }),
      expose: () => undefined
    })
  );
  if (!bindings) throw new Error("DirectSpotPaymentDialog setup failed");
  return { bindings, reactiveProps, emitted, scope };
}

beforeEach(() => {
  runtime.route.params.procurementId = "proc-v1";
  runtime.route.query = {};
  runtime.routerPush.mockReset();
  runtime.fetchDetail.mockReset();
  runtime.createDirectSpotPayment.mockReset();
  runtime.uploadDirectFile.mockReset();
  runtime.fetchActiveCompanyEntities.mockReset().mockResolvedValue([]);
  runtime.messageSuccess.mockReset();
});

describe("legacy spot procurement V1 unlock (#679)", () => {
  it("exposes all three V2 actions on V1 approved_in_progress detail page without hiding DirectSpotPaymentDialog behind requestProtocolVersion === 2", () => {
    const detailSource = readLocal("./SpotProcurementDetailPage.vue");

    expect(detailSource).not.toMatch(
      /<DirectSpotPaymentDialog[^>]*requestProtocolVersion\s*===\s*2/su
    );
    expect(detailSource).not.toContain(
      "detail.currentVersion.requestProtocolVersion === 2 && detail.procurement.status === 'approved_in_progress'"
    );
    expect(detailSource).not.toContain(
      "detail.procurement.status === 'approved_in_progress' && detail.currentVersion.requestProtocolVersion === 2"
    );
  });

  it("renders all three actions on V1 approved_in_progress overview and payments tabs while keeping historical V1 payment entries", async () => {
    const v1Detail = makeV1Detail({ requestProtocolVersion: 1 });
    runtime.fetchDetail.mockResolvedValue(v1Detail);

    const renderPageWithDetail = async (
      detail: SpotProcurementDetailReadModel,
      tab: "overview" | "payments"
    ) => {
      setActiveStoreRegistry(createStoreRegistry());
      const originalSetup = (
        SpotProcurementDetailPage as unknown as {
          setup: (props: Record<string, never>, ctx: unknown) => Record<string, unknown>;
        }
      ).setup;
      const Wrapper = {
        ...SpotProcurementDetailPage,
        setup(props: Record<string, never>, ctx: unknown) {
          const state = originalSetup(props, ctx) as {
            detail: { value: SpotProcurementDetailReadModel | null };
            spotProcurementCapability: { value: SpotProcurementDetailReadModel | null };
            activeTab: { value: string };
            loading: { value: boolean };
          };
          state.loading.value = false;
          state.detail.value = detail;
          state.spotProcurementCapability.value = detail;
          state.activeTab.value = tab;
          return state;
        }
      } as unknown as Component;
      const ssrApp = createSSRApp({ render: () => h(Wrapper) });
      ssrApp.config.warnHandler = () => undefined;
      ssrApp.component(
        "router-link",
        defineComponent({
          setup(_props, { slots }) {
            return () => h("a", slots.default?.());
          }
        })
      );
      ssrApp.component(
        "t-button",
        defineComponent({
          setup(_props, { slots }) {
            return () => h("button", slots.default?.());
          }
        })
      );
      ssrApp.component(
        "t-alert",
        defineComponent({
          props: {
            title: { type: String, default: "" },
            message: { type: String, default: "" }
          },
          setup(props) {
            return () => h("div", `${props.title} ${props.message}`);
          }
        })
      );
      ssrApp.component(
        "t-table",
        defineComponent({
          props: {
            data: { type: Array, default: () => [] }
          },
          setup(props) {
            return () =>
              h(
                "div",
                (props.data as Array<Record<string, unknown>>).map((row) =>
                  h("div", String(row.code ?? row.materialName ?? row.versionNo ?? ""))
                )
              );
          }
        })
      );
      for (const name of ["t-dialog", "t-empty", "t-input", "t-textarea", "t-select", "t-upload", "t-radio-group", "t-radio", "t-link", "t-tag", "t-tabs", "t-tab-panel"]) {
        ssrApp.component(
          name,
          defineComponent({
            setup(_props, { slots }) {
              return () => h("div", slots.default?.());
            }
          })
        );
      }
      const html = await renderToString(ssrApp);
      return html;
    };

    const actionButtonsHtml = (html: string) =>
      html.match(/<div class="action-buttons"[^>]*>[\s\S]*?<\/div>/u)?.[0] ?? "";

    const overviewHtml = await renderPageWithDetail(v1Detail, "overview");
    expect(actionButtonsHtml(overviewHtml)).toContain("发起零星材料付款审批");
    expect(actionButtonsHtml(overviewHtml)).toContain("员工垫付报销");
    expect(actionButtonsHtml(overviewHtml)).toContain("标记采购完成");
    expect(overviewHtml).toContain("不限原申请金额/数量");

    const paymentsHtml = await renderPageWithDetail(v1Detail, "payments");
    expect(actionButtonsHtml(paymentsHtml)).toContain("发起零星材料付款审批");
    expect(actionButtonsHtml(paymentsHtml)).toContain("员工垫付报销");
    expect(actionButtonsHtml(paymentsHtml)).toContain("标记采购完成");
    expect(paymentsHtml).toContain("关联付款审批记录");
    expect(paymentsHtml).toContain("LXCG-V1-001-V1-P001");
    expect(paymentsHtml).toContain("LXCG-V1-001-V1-P002");

    const blockedDetail = makeV1Detail({
      requestProtocolVersion: 1,
      canCreateDirectPayment: false,
      canCloseProcurement: false
    });
    const blockedOverviewHtml = await renderPageWithDetail(blockedDetail, "overview");
    expect(actionButtonsHtml(blockedOverviewHtml)).not.toContain("发起零星材料付款审批");
    expect(actionButtonsHtml(blockedOverviewHtml)).not.toContain("标记采购完成");
    expect(actionButtonsHtml(blockedOverviewHtml)).toContain("员工垫付报销");

    const legacySummaryDetail = makeV1Detail({
      requestProtocolVersion: 1,
      form: "legacy"
    });
    const legacyPaymentsHtml = await renderPageWithDetail(legacySummaryDetail, "payments");
    expect(legacyPaymentsHtml).toContain("公司付款已付");
    expect(actionButtonsHtml(legacyPaymentsHtml)).toContain("发起零星材料付款审批");
  });

  it("prefills DirectSpotPaymentDialog gracefully for legacy V1 lines (unitPrice/amountCents), quantity+unitPrice only, and real-form V1 lines without estimated prices, and submits unrestricted over-budget amounts", async () => {
    const legacyLineWithAmountCents = {
      id: "line-1",
      sortOrder: 1,
      materialName: "膨胀螺栓",
      specification: "M12",
      unit: "盒",
      quantity: "2",
      estimatedUnitPrice: null,
      estimatedAmount: null,
      invoiceMode: "invoice",
      invoiceType: null,
      vatRateOptionId: null,
      vatRateValue: null,
      vatRateLabel: null,
      unitPrice: "50",
      amountCents: "10000",
      usageLocation: null,
      note: "旧单带单价和分金额"
    } as SpotProcurementLineReadModel;

    const legacyLineQtyAndUnitPriceOnly = {
      ...legacyLineWithAmountCents,
      id: "line-2",
      sortOrder: 2,
      materialName: "扎丝",
      specification: "22#",
      unit: "捆",
      quantity: "4",
      unitPrice: "35.5",
      amountCents: ""
    } as SpotProcurementLineReadModel;

    const { bindings, reactiveProps, emitted, scope } = setupDirectDialog({
      visible: true,
      lines: [legacyLineWithAmountCents, legacyLineQtyAndUnitPriceOnly]
    });

    try {
      await nextTick();
      expect(bindings.form.actualLines).toEqual([
        {
          materialName: "膨胀螺栓",
          specification: "M12",
          unit: "盒",
          quantity: "2",
          unitPrice: "50",
          amountYuan: "100.00",
          note: "旧单带单价和分金额"
        },
        {
          materialName: "扎丝",
          specification: "22#",
          unit: "捆",
          quantity: "4",
          unitPrice: "35.5",
          amountYuan: "142.00",
          note: "旧单带单价和分金额"
        }
      ]);
      expect(bindings.form.requestedAmountYuan).toBe("242.00");

      // Reopen on real-form V1 lines (only quantity, no estimated prices or unitPrice/amountCents)
      reactiveProps.visible = false;
      await nextTick();
      reactiveProps.lines = [
        {
          id: "line-real-v1",
          sortOrder: 1,
          materialName: "红砖",
          specification: "标砖",
          unit: "块",
          quantity: "500",
          estimatedUnitPrice: null,
          estimatedAmount: null,
          note: null
        } as unknown as SpotProcurementLineReadModel
      ];
      reactiveProps.visible = true;
      await nextTick();
      expect(bindings.form.actualLines).toEqual([
        {
          materialName: "红砖",
          specification: "标砖",
          unit: "块",
          quantity: "500",
          unitPrice: "",
          amountYuan: "",
          note: ""
        }
      ]);
      // Must reset stale total instead of retaining previous "242.00"
      expect(bindings.form.requestedAmountYuan).toBe("");

      // Freely raise quantity and amount far above original procurement & 3000 yuan cap, plus add a new line
      bindings.form.actualLines[0].quantity = "5000";
      bindings.form.actualLines[0].unitPrice = "1.50";
      bindings.onLineMetricChange(bindings.form.actualLines[0]);
      bindings.addLine();
      bindings.form.actualLines[1].materialName = "运费";
      bindings.form.actualLines[1].amountYuan = "1000.50";
      bindings.form.requestedAmountYuan = "8500.50";
      bindings.form.merchantName = "新建材商行";
      bindings.form.payeeName = "新建材商行";
      bindings.form.accountName = "新建材商行";
      bindings.form.bankName = "建设银行";
      bindings.form.accountNumber = "6227001122334455";

      runtime.fetchDetail.mockResolvedValue(makeV1Detail({ requestProtocolVersion: 1 }));
      runtime.createDirectSpotPayment.mockResolvedValue({
        id: "pay-direct-v1-1",
        code: "LXCG-V1-001-V1-P003",
        status: "approval_pending"
      });

      await bindings.submit(true);

      expect(bindings.errorMessage.value).toBe("");
      expect(runtime.createDirectSpotPayment).toHaveBeenCalledWith(
        "proc-v1",
        expect.objectContaining({
          requestedAmountCents: "850050",
          merchantName: "新建材商行",
          payeeName: "新建材商行",
          submitImmediately: true,
          actualLines: [
            expect.objectContaining({
              materialName: "红砖",
              quantity: "5000",
              unitPrice: "1.50",
              amountCents: "750000"
            }),
            expect.objectContaining({
              materialName: "运费",
              amountCents: "100050"
            })
          ]
        })
      );
      expect(emitted).toContainEqual({
        event: "created",
        args: [{ id: "pay-direct-v1-1", code: "LXCG-V1-001-V1-P003", status: "approval_pending" }]
      });
    } finally {
      scope.stop();
    }
  });

  it("omits null optional channel fields, normalizes comma/whitespace amounts, keeps payee synced when toggling paymentType, and wires decimal keypad + direct_v2 draft edit", async () => {
    const dialogSource = readFileSync(
      fileURLToPath(new URL("./components/DirectSpotPaymentDialog.vue", import.meta.url)),
      "utf8"
    );
    const paymentDetailSource = readFileSync(
      fileURLToPath(new URL("./SpotProcurementPaymentDetailPage.vue", import.meta.url)),
      "utf8"
    );
    expect(dialogSource).toContain("v-input-mode=\"'decimal'\"");
    expect(dialogSource).toContain('placement="center"');
    expect(paymentDetailSource).toContain("directDraftEditVisible.value = true");
    expect(paymentDetailSource).toContain("<DirectSpotPaymentDialog");

    const { bindings, scope } = setupDirectDialog({ visible: true, lines: [] });
    const auth = useAuthStore();
    auth.user = { id: "material-1", name: "张物资", phone: "13800000000", roles: ["material_staff"] } as unknown as typeof auth.user;
    try {
      await nextTick();
      bindings.form.merchantName = "昆明五金商行";
      bindings.onMerchantBlur();
      expect(bindings.form.payeeName).toBe("昆明五金商行");
      expect(bindings.form.accountName).toBe("昆明五金商行");

      // Fix typo in merchantName -> auto-synced payee & accountName follow without false mismatch
      bindings.form.merchantName = "昆明五金机电商行";
      bindings.onMerchantBlur();
      expect(bindings.form.payeeName).toBe("昆明五金机电商行");
      expect(bindings.form.accountName).toBe("昆明五金机电商行");

      // Toggle handler_reimbursement -> back to company_direct: payee restores to merchantName
      bindings.form.paymentType = "handler_reimbursement";
      await nextTick();
      expect(bindings.form.payeeName).toBe("张物资");
      expect(bindings.form.accountName).toBe("张物资");

      bindings.form.paymentType = "company_direct";
      await nextTick();
      expect(bindings.form.payeeName).toBe("昆明五金机电商行");
      expect(bindings.form.accountName).toBe("昆明五金机电商行");

      // Wechat channel with comma + whitespace amount: omits bankName/accountNumber/note instead of null
      bindings.form.paymentMethod = "wechat";
      bindings.form.requestedAmountYuan = " 1,280.50 ";
      runtime.fetchDetail.mockResolvedValue(makeV1Detail({ requestProtocolVersion: 2 }));
      runtime.createDirectSpotPayment.mockResolvedValue({
        id: "pay-direct-wechat-1",
        code: "LXCG-V2-001-V1-P001",
        status: "approval_pending"
      });

      await bindings.submit(true);

      expect(bindings.errorMessage.value).toBe("");
      const sentPayload = runtime.createDirectSpotPayment.mock.calls[0]?.[1] as {
        requestedAmountCents: string;
        channels: Array<Record<string, unknown>>;
      };
      expect(sentPayload.requestedAmountCents).toBe("128050");
      expect(sentPayload.channels[0]).toEqual({
        channelType: "wechat",
        isPrimary: true,
        accountName: "昆明五金机电商行"
      });
      expect("bankName" in sentPayload.channels[0]!).toBe(false);
      expect("accountNumber" in sentPayload.channels[0]!).toBe(false);
      expect("note" in sentPayload.channels[0]!).toBe(false);
    } finally {
      scope.stop();
    }
  });

  it("Wave D: 零采/零采付款去重顶栏审批单按钮（统一由底部进度条提供，并保留出纳实付态入口）、直付弹窗下线 handler_reimbursement、清理重复材料表并展示占用汇总", () => {
    const spotDetailSource = readFileSync(
      new URL("./SpotProcurementDetailPage.vue", import.meta.url),
      "utf8"
    );
    const paymentDetailSource = readFileSync(
      new URL("./SpotProcurementPaymentDetailPage.vue", import.meta.url),
      "utf8"
    );
    const directDialogSource = readFileSync(
      new URL("./components/DirectSpotPaymentDialog.vue", import.meta.url),
      "utf8"
    );

    // 顶栏不再重复挂出审批单下载，统一由底部 ApprovalProgressPanel 提供（零采付款保留出纳 workbenchAction 入口）
    expect(spotDetailSource).not.toContain("<ApprovalDocumentDownload");
    expect(spotDetailSource).toContain("<ApprovalProgressPanel");
    expect(spotDetailSource).toContain('business-type="spot_procurement_version"');
    const paymentHeaderBlocks = paymentDetailSource.match(/<JgDetailHeader[\s\S]*?<\/JgDetailHeader>/gu) ?? [];
    expect(paymentHeaderBlocks).toHaveLength(2);
    expect(paymentHeaderBlocks[0]).toContain("<ApprovalDocumentDownload");
    expect(paymentHeaderBlocks[1]).not.toContain("<ApprovalDocumentDownload");
    expect(paymentDetailSource).toContain("<ApprovalProgressPanel");
    expect(paymentDetailSource).toContain('business-type="spot_procurement_payment"');

    // 直付弹窗下线经办人垫付报回选项并提示真实 5 岗串行审批顺序
    expect(directDialogSource).not.toContain('<t-radio value="handler_reimbursement">');
    expect(directDialogSource).toContain("自己垫钱或用备用金采购请走员工垫付报销");
    expect(directDialogSource).toContain("项目经理 → 物资部主管 → 综合部主管 → 财务主管 → 董事长/总经理（任一人审批）");
    expect(directDialogSource).not.toContain("5 岗多人审批");

    // 零采详情页: 项目名称跨列、无空 action-buttons 行、已通过不显示草稿提示、占用汇总与 .jg-table-region
    expect(spotDetailSource).toContain('v-if="hasOverviewPostApprovalActions"');
    expect(spotDetailSource).toContain("采购结算占用汇总");
    expect(spotDetailSource).toContain("总占用已超预估");
    expect(spotDetailSource).toContain("采购申请单只读留档；预计数量与金额供核对参考");
    expect(spotDetailSource).toContain('<div class="detail-grid__wide">\n            <dt>项目名称</dt>');
    expect(spotDetailSource).not.toContain("activeTab === 'materials'");
    expect(spotDetailSource).not.toContain("activeTab === 'process'");
    expect((spotDetailSource.match(/class="jg-table-region jg-table-region--standard/gu) ?? []).length).toBeGreaterThanOrEqual(4);
  });
});
