import { readFileSync } from "node:fs";
import type { ContractPaymentApplicationPreviewReadModel } from "@jiangkong/shared-domain";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_PAYMENT_LEDGER_SORT,
  PAYMENT_LEDGER_COLUMN_DEFINITIONS,
  canShowContractPaymentApplicationPreview,
  defaultPaymentLedgerColumnKeys,
  emptyPaymentLedgerFilters,
  evaluateClientAdvanceWarning,
  expandPaymentExportColumnKeys,
  filterPaymentLedgerRows,
  formatPaymentDateTime,
  paymentApplicationPreviewColumns,
  paymentApplicationPreviewRowClassName,
  paymentFilterFields,
  paymentCreateSourceOptions,
  resolveDefaultDirectPaymentStage,
  paymentLedgerColumns,
  paymentRules,
  paymentPaginationBlockReason,
  paymentLedgerFilterOptions,
  paymentSummaryItems,
  resolveNextPaymentTableSort,
  toPaymentApplicationPreviewRows,
  toPaymentCapacityExplanationItems,
  toGenericDirectCapacityItems,
  toPaymentSortQueryParam,
  type PaymentLedgerRow
} from "./payment-list.config";

describe("payment ledger page configuration", () => {
  it("uses compact enterprise payment filter fields", () => {
    expect(paymentFilterFields.map((field) => field.label)).toEqual([
      "项目",
      "开始日期",
      "结束日期",
      "审批/实付状态",
      "关键词"
    ]);
    expect(paymentFilterFields.find((field) => field.key === "keyword")?.placeholder).toBe(
      "编号/合同/付款方/收款方/事由/经办人"
    );
  });

  it("separates approval progress from actual payment execution summaries", () => {
    expect(paymentSummaryItems.map((item) => item.label)).toEqual([
      "正式申请金额",
      "已实付金额",
      "待审批",
      "已批待付",
      "部分付款",
      "已实付"
    ]);
  });

  it("uses 6-column elastic dual-track defaults within 1044px while preserving all atomic optional columns and untruncated cells", () => {
    expect(paymentLedgerColumns.map((column) => column.title)).toEqual([
      "事项与归属",
      "付款方 / 收款方",
      "申请金额（元）",
      "经办与日期",
      "状态与待办",
      "付款编号",
      "项目",
      "合同名称",
      "付款事由",
      "已实付金额（元）",
      "审批状态",
      "当前待办人",
      "提交时间",
      "我方付款主体（甲方）",
      "合同分类",
      "关联合同",
      "付款来源",
      "当前环节",
      "停留时长",
      "退回原因",
      "下一步动作",
      "更新时间",
      "操作"
    ]);
    expect(defaultPaymentLedgerColumnKeys).toEqual([
      "matterSummary",
      "counterparty",
      "requestedAmount",
      "initiatorName",
      "paymentStatus"
    ]);
    const defaultDefs = PAYMENT_LEDGER_COLUMN_DEFINITIONS.filter(
      (col) => col.required || col.defaultVisible !== false
    );
    expect(defaultDefs.map((col) => col.key)).toEqual([...defaultPaymentLedgerColumnKeys, "operation"]);
    const defaultTotalWidth = defaultDefs.reduce((sum, col) => sum + Number(col.defaultWidth ?? 0), 0);
    expect(defaultTotalWidth).toBeLessThanOrEqual(1024);
    expect(defaultTotalWidth).toBeLessThanOrEqual(1044);

    const optionalAtomicKeys = PAYMENT_LEDGER_COLUMN_DEFINITIONS.filter(
      (col) => !col.required && col.defaultVisible === false
    ).map((col) => col.key);
    expect(optionalAtomicKeys).toEqual([
      "paymentNo",
      "project",
      "contractName",
      "paymentMatter",
      "paidAmountCents",
      "approvalStatus",
      "pendingOwner",
      "createdAt",
      "signingParty",
      "contractRelationshipLabel",
      "contractNo",
      "settlementNo",
      "currentNode",
      "stalledFor",
      "returnReason",
      "nextAction",
      "updatedAt"
    ]);

    expect(PAYMENT_LEDGER_COLUMN_DEFINITIONS.find((col) => col.key === "paymentMatter")?.cellRole).toBe(
      "summary"
    );
    expect(PAYMENT_LEDGER_COLUMN_DEFINITIONS.find((col) => col.key === "contractName")?.cellRole).toBe(
      "full-name"
    );
    expect(PAYMENT_LEDGER_COLUMN_DEFINITIONS.find((col) => col.key === "counterparty")?.cellRole).toBe(
      "full-name"
    );
    expect(PAYMENT_LEDGER_COLUMN_DEFINITIONS.find((col) => col.key === "initiatorName")?.cellRole).toBe(
      "short"
    );
    expect(paymentLedgerColumns.every((col) => col.ellipsis === false)).toBe(true);
    expect(PAYMENT_LEDGER_COLUMN_DEFINITIONS.every((col) => col.ellipsis !== true)).toBe(true);

    const requested = paymentLedgerColumns.find((col) => col.colKey === "requestedAmount");
    const paid = paymentLedgerColumns.find((col) => col.colKey === "paidAmountCents");
    const fixedCols = paymentLedgerColumns.filter((col) => col.fixed);
    expect(Number(requested?.width)).toBeGreaterThanOrEqual(152);
    expect(Number(paid?.width)).toBeGreaterThanOrEqual(164);
    expect(requested?.align).toBe("right");
    expect(paid?.align).toBe("right");
    expect(fixedCols.map((col) => col.colKey)).toEqual(["operation"]);

    expect(
      expandPaymentExportColumnKeys([...defaultPaymentLedgerColumnKeys, "operation"])
    ).toEqual([
      "paymentNo",
      "project",
      "contractName",
      "paymentMatter",
      "counterparty",
      "requestedAmountYuan",
      "paidAmountYuan",
      "initiatorName",
      "createdAtIso",
      "paymentStatus",
      "approvalStatus",
      "pendingOwner"
    ]);
    expect(
      expandPaymentExportColumnKeys([
        "matterSummary",
        "paymentNo",
        "requestedAmount",
        "paidAmountCents",
        "initiatorName",
        "createdAt",
        "paymentStatus",
        "approvalStatus",
        "pendingOwner",
        "updatedAt",
        "operation"
      ])
    ).toEqual([
      "paymentNo",
      "project",
      "contractName",
      "paymentMatter",
      "requestedAmountYuan",
      "paidAmountYuan",
      "initiatorName",
      "createdAtIso",
      "paymentStatus",
      "approvalStatus",
      "pendingOwner",
      "updatedAtIso"
    ]);

    expect(DEFAULT_PAYMENT_LEDGER_SORT).toEqual({
      key: "createdAt",
      direction: "desc"
    });
    expect(toPaymentSortQueryParam({ key: "createdAt", direction: "desc" })).toBe("createdAt:desc");
    expect(toPaymentSortQueryParam({ key: "initiatorName", direction: "asc" })).toBe("createdAt:asc");
    expect(toPaymentSortQueryParam({ key: "updatedAt", direction: "asc" })).toBe("updatedAt:asc");
    expect(toPaymentSortQueryParam({ key: "requestedAmount", direction: "desc" })).toBe(
      "requestedAmountCents:desc"
    );
    expect(toPaymentSortQueryParam({ key: "paidAmountCents", direction: "asc" })).toBe(
      "paidAmountCents:asc"
    );
    expect(toPaymentSortQueryParam(null)).toBeUndefined();
    expect(resolveNextPaymentTableSort(null, { key: "createdAt", direction: "desc" })).toEqual({
      key: "createdAt",
      direction: "asc"
    });
    expect(resolveNextPaymentTableSort(null, { key: "createdAt", direction: "asc" })).toEqual({
      key: "createdAt",
      direction: "desc"
    });
    expect(resolveNextPaymentTableSort(null, { key: "paidAmountCents", direction: "desc" })).toEqual({
      key: "createdAt",
      direction: "desc"
    });
    expect(formatPaymentDateTime("2026-12-10T09:15:30.000Z")).toBe("2026-12-10 17:15");
    expect(formatPaymentDateTime("")).toBe("—");
  });

  it("integrates PaymentWorkbenchListPage & FullPaymentLedgerPanel with JgLedgerTable + JgRecordSummaryCell + JgPartyPair without raw t-tags or legacy column modals", () => {
    const workbenchListSource = readFileSync(new URL("./PaymentWorkbenchListPage.vue", import.meta.url), "utf8");
    expect(workbenchListSource).toContain("<JgLedgerTable");
    expect(workbenchListSource).toContain("<JgRecordSummaryCell");
    expect(workbenchListSource).toContain("<JgLedgerSummaryCell");
    expect(workbenchListSource).toContain("<JgPartyPair");
    expect(workbenchListSource).toContain("useTablePreferences");
    expect(workbenchListSource).toContain('pageId: "payment-workbench-unified"');
    expect(workbenchListSource).toContain('payerLabel: "付款方"');
    expect(workbenchListSource).toContain('payeeLabel: "收款方"');
    expect(workbenchListSource).toContain(':parties="mobileRowParties(row)"');
    expect(workbenchListSource).toContain('variant="dot"');
    expect(workbenchListSource).toContain(':total-content="false"');
    expect(workbenchListSource).toContain("expandPaymentWorkbenchExportColumnKeys");
    expect(workbenchListSource).toContain("@row-click=");
    expect(workbenchListSource).not.toContain("<t-tag");
    expect(workbenchListSource).not.toContain("#toolbar-left");
    expect(workbenchListSource).not.toContain(":new-tab=\"true\"");
    expect(workbenchListSource).toContain("@sort-change=");
    expect(workbenchListSource).toContain(":foot-data=");
    expect(workbenchListSource).toContain('scroll-mode="viewport"');
    expect(workbenchListSource).not.toContain(":header-affixed-top=");
    expect(workbenchListSource).not.toContain("<LedgerColumnSettings");
    expect(workbenchListSource).not.toContain("恢复默认 8 列");

    const fullLedgerSource = readFileSync(
      new URL("./components/FullPaymentLedgerPanel.vue", import.meta.url),
      "utf8"
    );
    expect(fullLedgerSource).toContain("<JgLedgerTable");
    expect(fullLedgerSource).toContain("useTablePreferences");
    expect(fullLedgerSource).toContain('pageId: "full-payment-ledger"');
    expect(fullLedgerSource).toContain('scroll-mode="viewport"');
    expect(fullLedgerSource).not.toContain("<t-tag");
    expect(fullLedgerSource).not.toContain("<LedgerColumnSettings");

    const registeredPanelSource = readFileSync(
      new URL("./RegisteredPaymentExecutionPanel.vue", import.meta.url),
      "utf8"
    );
    expect(registeredPanelSource).toContain("<JgBusinessRecordLink");
    expect(registeredPanelSource).toContain("/付款管理/${encodeURIComponent(targetId)}");
    expect(registeredPanelSource).toContain("item.projectName");
    expect(registeredPanelSource).toContain("item.payeeName");
    expect(registeredPanelSource).toContain("item.paymentMatter");
    expect(registeredPanelSource).toContain("办理实付登记");
    expect(registeredPanelSource).toContain("查看登记结果");
  });

  it("filters payment rows by server project/status filters and keyword", () => {
    const rows: PaymentLedgerRow[] = [
      paymentRow({
        id: "payment-1",
        projectId: "project-1",
        signingParty: "云南建工总公司",
        approvalStatus: "已批待付",
        paymentStatus: "部分付款",
        paymentNo: "FK-001"
      }),
      paymentRow({
        id: "payment-2",
        projectId: "project-2",
        signingParty: "滇中建材子公司",
        contractRelationshipLabel: "表外",
        contractTypeLabel: "设备租赁",
        paymentSourceLabel: "合同预付款",
        approvalStatus: "审批中",
        paymentStatus: "未付款",
        paymentNo: "FK-002"
      })
    ];

    expect(
      filterPaymentLedgerRows(rows, {
        ...emptyPaymentLedgerFilters(),
        projectId: "project-1",
        status: "已批",
        keyword: "FK-001"
      }).map((row) => row.id)
    ).toEqual(["payment-1"]);

    expect(
      filterPaymentLedgerRows(rows, {
        ...emptyPaymentLedgerFilters(),
        keyword: "滇中建材子公司"
      }).map((row) => row.id)
    ).toEqual(["payment-2"]);

    expect(
      filterPaymentLedgerRows(rows, {
        ...emptyPaymentLedgerFilters(),
        keyword: "设备租赁"
      }).map((row) => row.id)
    ).toEqual(["payment-2"]);

    expect(
      filterPaymentLedgerRows(rows, {
        ...emptyPaymentLedgerFilters(),
        keyword: "合同预付款"
      }).map((row) => row.id)
    ).toEqual(["payment-2"]);
  });

  it("normalizes canonical English status drill-down tokens from finance reports", async () => {
    const { normalizePaymentStatusQuery } = await import("./payment-list.config");
    expect(normalizePaymentStatusQuery("paid")).toBe("已付款");
    expect(normalizePaymentStatusQuery("partially_paid")).toBe("部分付款");
    expect(normalizePaymentStatusQuery("approved_pending_payment")).toBe("已批待付");
    expect(normalizePaymentStatusQuery("approval_pending")).toBe("审批中");
    expect(normalizePaymentStatusQuery("已付款")).toBe("已付款");
    expect(normalizePaymentStatusQuery("")).toBe("");
  });

  it("derives stable select options from the returned ledger facts", () => {
    const options = paymentLedgerFilterOptions([
      paymentRow({ projectId: "project-b", project: "项目乙", settlementNo: "JS-002", approvalStatus: "审批中", paymentStatus: "未付款" }),
      paymentRow({ projectId: "project-a", project: "项目甲", settlementNo: "JS-001", approvalStatus: "已通过", paymentStatus: "已付款" }),
      paymentRow({ project: "项目乙", settlementNo: "JS-002", approvalStatus: "审批中", paymentStatus: "未付款" })
    ]);

    expect(options.projectId.map((option) => option.value)).toEqual(["", "project-a", "project-b"]);
    expect(options.status.map((option) => option.value)).toEqual(["", "审批中", "未付款", "已付款", "已通过"]);
  });

  it("records the server-owned pagination boundary", () => {
    expect(paymentPaginationBlockReason).toContain("系统按当前筛选");
    expect(paymentPaginationBlockReason).toContain("全部记录");
    expect(paymentPaginationBlockReason).not.toContain("offset");
  });

  it("states the core payment gate and execution rules", () => {
    expect(paymentRules).toEqual([
      "普通付款按合同累计已生效结算发起，单张结算入口保留兼容",
      "所有付款审批需董事长或总经理任一人审批",
      "审批通过后进入已批待付，不代表已付款",
      "出纳/财务登记实付并上传付款凭证"
    ]);
  });

  it("exposes direct-agreement, contract advance, and settlement payment sources", () => {
    expect(paymentCreateSourceOptions).toEqual([
      { value: "contract_due", label: "按合同付款约定直接付款" },
      { value: "contract_advance", label: "合同预付款（先款后货）" },
      { value: "signed_settlement", label: "已签结算最近确认一期" },
      { value: "settlement", label: "单张结算付款" }
    ]);
  });

  it("defines the 9.3 contract payment application detail columns", () => {
    expect(paymentApplicationPreviewColumns.map((column) => column.title)).toEqual([
      "来源",
      "本期结算金额",
      "期前累计结算金额",
      "期后累计结算金额",
      "生效日期",
      "预计可付日",
      "付款规则",
      "发票要求",
      "当前是否到账期",
      "本行可计入金额"
    ]);
  });

  it("formats contract payment application rows for display", () => {
    expect(
      toPaymentApplicationPreviewRows({
        type: "progress",
        title: "进度款",
        rows: [
          {
            id: "row-1",
            source: "JS-001",
            settlementId: "settlement-1",
            settlementNo: "JS-001",
            currentSettlementAmountCents: "123456",
            cumulativeBeforeAmountCents: "100000",
            cumulativeAfterAmountCents: "223456",
            effectiveAt: "2026-07-03T08:30:00.000Z",
            expectedPayableAt: "2026-08-03T08:30:00.000Z",
            paymentRule: "本期结算金额 × 80%",
            invoiceRequirement: "需提供发票",
            isDue: false,
            includableAmountCents: "0"
          }
        ]
      })
    ).toEqual([
      {
        id: "row-1",
        source: "JS-001",
        currentSettlementAmount: "¥1,234.56",
        cumulativeBeforeAmount: "¥1,000.00",
        cumulativeAfterAmount: "¥2,234.56",
        effectiveAt: "2026-07-03",
        expectedPayableAt: "2026-08-03",
        paymentRule: "本期结算金额 × 80%",
        invoiceRequirement: "需提供发票",
        dueStatus: "未到账期",
        includableAmount: "¥0.00",
        isDue: false
      }
    ]);
  });

  it("marks non-due contract payment application rows for subdued display", () => {
    expect(paymentApplicationPreviewRowClassName({ isDue: true })).toBe("");
    expect(paymentApplicationPreviewRowClassName({ isDue: false })).toBe("preview-row-not-due");
  });

  it("formats contract payment capacity explanation as a business formula", () => {
    const preview = contractPaymentApplicationPreview({
      capacityExplanation: [
        {
          label: "当前累计可付款金额",
          amountCents: "80000",
          operator: "add",
          note: "按合同付款条款计算",
          tone: "primary"
        },
        {
          label: "扣已实际付款",
          amountCents: "10000",
          operator: "subtract"
        },
        {
          label: "本次最多可申请",
          amountCents: "70000",
          operator: "result",
          tone: "success"
        }
      ]
    });

    expect(toPaymentCapacityExplanationItems(preview)).toEqual([
      {
        label: "当前累计可付款金额",
        value: "+¥800.00",
        operator: "add",
        note: "按合同付款条款计算",
        tone: "primary"
      },
      {
        label: "扣已实际付款",
        value: "-¥100.00",
        operator: "subtract",
        note: "",
        tone: "default"
      },
      {
        label: "本次最多可申请",
        value: "=¥700.00",
        operator: "result",
        note: "",
        tone: "success"
      }
    ]);
  });

  it("shows contract payment application preview only when sourceType matches paymentMode and contractVersionId", () => {
    const duePreview = contractPaymentApplicationPreview();
    const advancePreview = contractPaymentApplicationPreview({
      paymentMode: "contract_advance"
    });

    expect(canShowContractPaymentApplicationPreview("contract_due", duePreview, "contract-version-1", "contract-version-1")).toBe(true);
    expect(canShowContractPaymentApplicationPreview("contract_due", duePreview, " contract-version-1 ", "contract-version-1")).toBe(true);
    expect(canShowContractPaymentApplicationPreview("contract_due", duePreview, "contract-version-1", "contract-version-2")).toBe(false);
    expect(canShowContractPaymentApplicationPreview("contract_due", null, "contract-version-1", "contract-version-1")).toBe(false);
    expect(canShowContractPaymentApplicationPreview("settlement", duePreview, "contract-version-1", "contract-version-1")).toBe(false);
    expect(canShowContractPaymentApplicationPreview("contract_advance", duePreview, "contract-version-1", "contract-version-1")).toBe(false);
    expect(canShowContractPaymentApplicationPreview("contract_advance", advancePreview, "contract-version-1", "contract-version-1")).toBe(true);
    expect(canShowContractPaymentApplicationPreview("contract_due", advancePreview, "contract-version-1", "contract-version-1")).toBe(false);
  });

  it("evaluates live 30% red warning and contract limit for contract advance payments (#559)", () => {
    const fixedSummary = {
      unlimitedTotal: false,
      contractAmountCents: "100000000",
      contractOccupiedCents: "20000000",
      contractRemainingCents: "80000000",
      advancePaidCents: "15000000",
      advanceInFlightCents: "5000000",
      historicalUnsettledAdvanceCents: "0",
      existingAdvanceOccupiedCents: "20000000",
      warningThresholdRatioBps: 3000,
      warningThresholdPercentText: "30%",
      warningThresholdAmountCents: "30000000",
      currentWarning: {
        thresholdRatioBps: 3000,
        thresholdPercentText: "30%",
        unlimitedContractTotal: false,
        contractAmountCents: "100000000",
        existingAdvanceOccupiedCents: "20000000",
        currentRequestAmountCents: "0",
        projectedCumulativeAdvanceCents: "20000000",
        singleRequestRatioBps: 0,
        singleRequestPercentText: "0.00%",
        cumulativeRatioBps: 2000,
        cumulativePercentText: "20.00%",
        singleRequestExceedsThreshold: false,
        cumulativeExceedsThreshold: false,
        exceedsThreshold: false,
        severity: "none" as const,
        label: null,
        message: null
      }
    };

    const exact30 = evaluateClientAdvanceWarning(fixedSummary, "100000");
    expect(exact30?.exceedsThreshold).toBe(false);
    expect(exact30?.exceedsContractLimit).toBe(false);
    expect(exact30?.cumulativePercentText).toBe("30.00%");

    const over30 = evaluateClientAdvanceWarning(fixedSummary, "100000.01");
    expect(over30?.exceedsThreshold).toBe(true);
    expect(over30?.exceedsContractLimit).toBe(false);
    expect(over30?.warningLabel).toBe("预付超 30% 重点关注");
    expect(over30?.cumulativePercentText).toBe("30.01%");

    const overLimit = evaluateClientAdvanceWarning(fixedSummary, "800000.01");
    expect(overLimit?.exceedsContractLimit).toBe(true);
    expect(overLimit?.limitErrorMessage).toContain("¥800,000.00");

    const unlimited = evaluateClientAdvanceWarning(
      { ...fixedSummary, unlimitedTotal: true, contractAmountCents: null, contractRemainingCents: null },
      "500000"
    );
    expect(unlimited?.unlimitedTotal).toBe(true);
    expect(unlimited?.exceedsThreshold).toBe(false);
    expect(unlimited?.exceedsContractLimit).toBe(false);
  });

  it("silently resolves the default direct-payment stage for legacy generic contracts", () => {
    const disabledStage = {
      paymentTermsStageId: "stage-disabled",
      paymentTermsVersionId: "terms-1",
      name: "未到期",
      stageType: "progress",
      basis: "contract_amount",
      triggerAnchor: "contract_effective",
      triggerEvent: "合同生效",
      dueDays: 30,
      requiresInvoice: true,
      allowsInstallments: true,
      payableCents: "0",
      occupiedCents: "0",
      maxRequestableCents: "0",
      disabledReason: "尚未到期"
    };
    const enabledStage = {
      paymentTermsStageId: "stage-1",
      paymentTermsVersionId: "terms-1",
      name: "验收款",
      stageType: "progress",
      basis: "contract_amount",
      triggerAnchor: "contract_effective",
      triggerEvent: "合同生效",
      dueDays: 0,
      requiresInvoice: true,
      allowsInstallments: true,
      payableCents: "70000000",
      occupiedCents: "10000000",
      maxRequestableCents: "60000000",
      disabledReason: null
    };

    expect(
      resolveDefaultDirectPaymentStage(
        contractPaymentApplicationPreview({
          paymentMode: "generic_contract_stage",
          availableStages: [disabledStage, enabledStage]
        })
      )
    ).toEqual(enabledStage);
    expect(
      resolveDefaultDirectPaymentStage(
        contractPaymentApplicationPreview({
          paymentMode: "text_agreement",
          availableStages: [enabledStage]
        })
      )
    ).toBeNull();
  });

  it("展示历史通用合同直付的合同级可付款关系而不暴露付款阶段术语", () => {
    const preview = contractPaymentApplicationPreview({
      paymentMode: "generic_contract_stage",
      genericContractCapacity: {
        contractAmountCents: "100000000",
        contractOccupiedCents: "40000000",
        contractRemainingCents: "60000000"
      }
    });
    const stage = {
      paymentTermsStageId: "stage-1",
      paymentTermsVersionId: "terms-1",
      name: "验收款",
      stageType: "progress",
      basis: "contract_amount",
      triggerAnchor: "contract_effective",
      triggerEvent: "合同生效",
      dueDays: 0,
      requiresInvoice: true,
      allowsInstallments: true,
      payableCents: "70000000",
      occupiedCents: "10000000",
      maxRequestableCents: "60000000",
      disabledReason: null
    };

    expect(toGenericDirectCapacityItems(preview, stage)).toEqual([
      { label: "合同金额", value: "¥1,000,000.00" },
      { label: "合同累计占用", value: "¥400,000.00" },
      { label: "合同剩余额度", value: "¥600,000.00" },
      { label: "本次最多可申请", value: "¥600,000.00" }
    ]);
  });
});

function contractPaymentApplicationPreview(
  overrides: Partial<ContractPaymentApplicationPreviewReadModel> = {}
): ContractPaymentApplicationPreviewReadModel {
  return {
    contract: {
      contractId: "contract-1",
      contractVersionId: "contract-version-1",
      contractNo: "HT-001",
      contractName: "材料采购合同",
      contractVersion: "v1",
      contractTypeKey: "material_purchase",
      projectId: "project-1",
      projectName: "示例项目"
    },
    paymentMode: "settlement_required",
    availableStages: [],
    genericContractCapacity: {
      contractAmountCents: "0",
      contractOccupiedCents: "0",
      contractRemainingCents: "0"
    },
    directPaymentSummary: {
      amountNature: "fixed_limit",
      unlimitedTotal: false,
      cumulativeRequestedCents: "0",
      cumulativeApprovedCents: "0",
      cumulativePaidCents: "0"
    },
    asOf: "2026-07-03T00:00:00.000Z",
    includedSettlements: [],
    capacity: {
      cumulativeEffectiveSettlementCents: "0",
      duePayableCents: "0",
      occupiedCents: "0",
      actualPaidCents: "0",
      approvalPendingCents: "0",
      approvedPendingCents: "0",
      proxyPaidCents: "0",
      advanceDeductionCents: "0",
      maxRequestableCents: "0"
    },
    advanceDeduction: {
      paidAdvanceCents: "0",
      currentDeductionCents: "0",
      remainingAdvanceToDeductCents: "0"
    },
    capacityExplanation: [],
    sections: [],
    formula: "",
    ...overrides
  };
}

function paymentRow(overrides: Partial<PaymentLedgerRow>): PaymentLedgerRow {
  return {
    id: "payment",
    paymentNo: "FK-001",
    contractNo: "HT-001 · 材料采购合同",
    settlementNo: "JS-001",
    project: "项目",
    requestedAmount: "¥1.00",
    approvalStatus: "审批中",
    approvalTone: "primary",
    paymentStatus: "未付款",
    paymentTone: "default",
    currentNode: "审批中",
    ownerDepartment: "财务部",
    pendingOwner: "财务部",
    stalledFor: "1天",
    returnReason: "-",
    nextAction: "待处理",
    updatedAt: "2026-07-08",
    ...overrides
  };
}
