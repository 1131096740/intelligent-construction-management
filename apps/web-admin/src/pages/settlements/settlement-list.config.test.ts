import { readFileSync } from "node:fs";
import type { SettlementSourceLineReadModel } from "@jiangkong/shared-domain";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_VISIBLE_SETTLEMENT_COLUMN_KEYS,
  SETTLEMENT_WORKBENCH_ARCHIVE_STATUS_VALUES,
  SETTLEMENT_WORKBENCH_STATUS_VALUES,
  buildSettlementFilterChips,
  emptySettlementLedgerFilters,
  formatSettlementUpdatedAt,
  hasMeaningfulReturnReason,
  settlementArchiveStatusFilterOptions,
  settlementLedgerColumns,
  settlementPaginationBlockReason,
  settlementRowOperationLabel,
  settlementRules,
  settlementSourceLineColumns,
  settlementStatusFilterOptions,
  toSettlementSourceLinePreviewRows
} from "./settlement-list.config";

describe("settlement ledger page configuration", () => {
  it("uses V3 flagship workbench shell, ledger card, server filter bar, and action button without triple-card nesting or native controls", () => {
    const source = readFileSync(new URL("./SettlementListPage.vue", import.meta.url), "utf8");
    expect(source).toContain("<JgWorkbenchShell");
    expect(source).toContain("<JgLedgerCard");
    expect(source).toContain("<JgFilterBar");
    expect(source).toContain('filter-mode="server"');
    expect(source).toContain("<JgStatusTag");
    expect(source).toContain("<JgActionButton");
    expect(source).toContain("disabled-reason");
    expect(source).toContain("<LedgerColumnSettings");
    expect(source).toContain("<BusinessFeedback");
    expect(source).toContain("<JgResultState");
    expect(source).not.toContain("<BusinessPageHeader");
    expect(source).not.toContain("<BusinessTableToolbar");
    expect(source).not.toContain("<BusinessStatusSummary");
    expect(source).not.toContain("<ContractRelationshipLedger");
    expect(source).not.toContain("signed-ledger-strip");
    expect(source).not.toContain("导出已签结算台账");
    expect(source).not.toContain("<input");
  });

  it("uses the settlement root workbench with server filters and no per-project draft fan-out", () => {
    const source = readFileSync(new URL("./SettlementListPage.vue", import.meta.url), "utf8");
    expect(source).toContain("历史草稿");
    expect(source).toContain("fetchSettlementWorkbenchLedger");
    expect(source).toContain("<t-pagination");
    expect(source).toContain("draftId: row.id");
    expect(source).not.toContain("listSettlementDraftRecords");
    expect(source).not.toContain("filterSettlementLedgerRows");
  });

  it("keeps the recorded end reason, opens historical drafts read-only, and enforces explicit newTab on row links", () => {
    const source = readFileSync(new URL("./SettlementListPage.vue", import.meta.url), "utf8");
    expect(source).toContain("row.abandonReason || row.returnReason || '—'");
    expect(source).toContain(':new-tab="true"');
    expect(source).toContain('label="已签结算登记"');
    expect(source).not.toContain("row.copyAvailable");
    expect(source).not.toContain("复制为新草稿");
    expect(source).not.toContain("copyAbandonedSettlementDraft");
  });

  it("applies the standard button dictionary for row operations", () => {
    expect(settlementRowOperationLabel({ lifecycleKind: "pristine_draft" }, "all")).toBe("查看历史");
    expect(settlementRowOperationLabel({ lifecycleKind: "approval_draft" }, "pending_action")).toBe(
      "查看历史"
    );
    expect(settlementRowOperationLabel({ lifecycleKind: "formal_record" }, "pending_action")).toBe(
      "去办理"
    );
    expect(settlementRowOperationLabel({ lifecycleKind: "formal_record" }, "all")).toBe("查看详情");
    expect(settlementRowOperationLabel({ lifecycleKind: "formal_record" }, "effective")).toBe(
      "查看详情"
    );
  });

  it("defaults to 8 core decision columns totaling 1164px with status visible above the fold at 1440px", () => {
    const defaultKeys = [...DEFAULT_VISIBLE_SETTLEMENT_COLUMN_KEYS, "operation"];
    expect(defaultKeys).toEqual([
      "settlementNo",
      "project",
      "contractNo",
      "counterparty",
      "amount",
      "currentNode",
      "updatedAt",
      "operation"
    ]);
    expect(defaultKeys).toHaveLength(8);
    expect(defaultKeys.indexOf("currentNode")).toBe(5);

    const defaultColumns = defaultKeys.map((key) =>
      settlementLedgerColumns.find((col) => col.colKey === key)
    );
    expect(defaultColumns.map((col) => col?.title)).toEqual([
      "结算编号",
      "所属项目",
      "关联合同",
      "乙方单位",
      "结算金额",
      "当前状态",
      "更新时间",
      "操作"
    ]);

    const widthSum = defaultColumns.reduce(
      (sum, col) => sum + Number(col?.width ?? col?.minWidth ?? 0),
      0
    );
    expect(widthSum).toBe(1164);
    expect(widthSum).toBeLessThanOrEqual(1172);
    expect(defaultColumns.find((col) => col?.colKey === "updatedAt")?.width).toBe(144);
    expect(defaultColumns[defaultColumns.length - 1]?.fixed).toBe("right");
  });

  it("exposes all 16 columns for personal column settings with ellipsis protection on text columns", () => {
    expect(settlementLedgerColumns.map((column) => column.title)).toEqual([
      "结算编号",
      "所属项目",
      "关联合同",
      "乙方单位",
      "结算金额",
      "当前状态",
      "更新时间",
      "合同名称",
      "合同分类",
      "结算期间",
      "经办人 / 提交人",
      "当前处理人",
      "停留时长",
      "退回原因",
      "下一步动作",
      "操作"
    ]);
    expect(settlementLedgerColumns.find((col) => col.colKey === "contractNo")?.ellipsis).toBe(true);
    expect(settlementLedgerColumns.find((col) => col.colKey === "settlementNo")?.ellipsis).toBe(
      true
    );
  });

  it("keeps server filter select values strictly aligned with backend enums and builds removable chips", () => {
    const statusValues = settlementStatusFilterOptions
      .map((option) => option.value)
      .filter(Boolean);
    for (const value of statusValues) {
      expect(SETTLEMENT_WORKBENCH_STATUS_VALUES).toContain(value);
    }

    const archiveValues = settlementArchiveStatusFilterOptions
      .map((option) => option.value)
      .filter(Boolean);
    expect(archiveValues).toEqual(Array.from(SETTLEMENT_WORKBENCH_ARCHIVE_STATUS_VALUES));

    const chips = buildSettlementFilterChips(
      {
        ...emptySettlementLedgerFilters(),
        keyword: "  HT-2026  ",
        projectId: "proj-1",
        status: "effective",
        archiveStatus: "pending_archive"
      },
      new Map([["proj-1", "P01 · 西山区项目"]])
    );
    expect(chips).toEqual([
      { key: "keyword", label: "关键词", valueLabel: "HT-2026" },
      { key: "projectId", label: "所属项目", valueLabel: "P01 · 西山区项目" },
      { key: "status", label: "结算状态", valueLabel: "已生效" },
      { key: "archiveStatus", label: "归档状态", valueLabel: "待归档确认" }
    ]);
  });

  it("formats updated timestamps and detects meaningful return reasons", () => {
    expect(formatSettlementUpdatedAt("2026-12-10T09:15:30.000Z")).toBe("2026-12-10 17:15");
    expect(formatSettlementUpdatedAt("2026-12-10T16:15:30.000Z")).toBe("2026-12-11 00:15");
    expect(formatSettlementUpdatedAt("2026-12-10 09:15:30")).toBe("2026-12-10 09:15");
    expect(formatSettlementUpdatedAt("")).toBe("—");
    expect(hasMeaningfulReturnReason({ returnReason: "-", abandonReason: null })).toBe(false);
    expect(hasMeaningfulReturnReason({ returnReason: "补充签证单", abandonReason: null })).toBe(
      true
    );
  });

  it("states the core settlement gate rules and server pagination scope", () => {
    expect(settlementRules).toEqual([
      "只能从已生效合同版本创建结算",
      "结算单签字盖章并归档确认后才生效",
      "结算未生效前不可创建付款申请",
      "历史结算沿用当时绑定的合同版本与付款约定"
    ]);
    expect(settlementPaginationBlockReason).toContain("服务端分页");
    expect(settlementPaginationBlockReason).not.toContain("筛选作用于当前页");
  });

  it("formats the read-only contract source lines without losing bigint money", () => {
    expect(settlementSourceLineColumns.map((column) => column.title)).toEqual([
      "清单",
      "编码",
      "合同清单项",
      "单位",
      "合同数量",
      "合同金额",
      "已占用",
      "剩余",
      "核对结果"
    ]);
    expect(
      toSettlementSourceLinePreviewRows([
        {
          id: "row-1",
          billId: "bill-1",
          billKey: "main",
          billName: "主清单",
          rowKey: "1",
          sortOrder: 1,
          itemCode: null,
          itemName: "超安全整数金额",
          specification: null,
          unit: "项",
          quantity: "1",
          unitPrice: "90071992547409.93",
          taxRatePercent: "0",
          taxExclusiveUnitPrice: "90071992547409.93",
          pricingFactStatus: "confirmed",
          calculationAvailable: true,
          submissionBlocker: null,
          amountRole: "included",
          pricingMode: "tax_inclusive",
          calculationMode: "normal_auto",
          contractAmountCents: "9007199254740993",
          settledQuantity: null,
          previousSettledQuantity: null,
          remainingQuantity: null,
          settledAmountCents: "9007199254740994",
          remainingAmountCents: "-1",
          provisional: false,
          settlementBasis: null,
          exception: {
            code: "negative_remaining_amount",
            message: "已超过 0.01 元"
          },
          exceptions: [
            {
              code: "negative_remaining_amount",
              message: "已超过 0.01 元"
            }
          ]
        }
      ])[0]
    ).toMatchObject({
      itemCode: "-",
      contractAmount: "¥90,071,992,547,409.93",
      settledAmount: "¥90,071,992,547,409.94",
      remainingAmount: "¥-0.01",
      statusText: "已超过 0.01 元"
    });
  });

  it("shows unknown contract amounts as neutral missing values instead of zero", () => {
    expect(
      toSettlementSourceLinePreviewRows([
        {
          ...sourceLine(),
          contractAmountCents: null,
          remainingAmountCents: null
        }
      ])[0]
    ).toMatchObject({
      contractAmount: "—",
      remainingAmount: "—"
    });
  });
});

function sourceLine(): SettlementSourceLineReadModel {
  return {
    id: "row-1",
    billId: "bill-1",
    billKey: "main",
    billName: "主清单",
    rowKey: "1",
    sortOrder: 1,
    itemCode: null,
    itemName: "待确认清单项",
    specification: null,
    unit: "项",
    quantity: null,
    unitPrice: null,
    taxRatePercent: null,
    taxExclusiveUnitPrice: null,
    pricingFactStatus: "unconfirmed",
    calculationAvailable: false,
    submissionBlocker: {
      code: "missing_unit_price",
      message: "含税单价待确认",
      remedyPath: "/合同工作台"
    },
    amountRole: "included",
    pricingMode: "tax_inclusive",
    calculationMode: "normal_auto",
    contractAmountCents: null,
    settledQuantity: null,
    previousSettledQuantity: null,
    remainingQuantity: null,
    settledAmountCents: "0",
    remainingAmountCents: null,
    provisional: false,
    settlementBasis: null,
    exception: null,
    exceptions: []
  };
}
