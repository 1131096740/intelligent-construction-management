import { describe, expect, it } from "vitest";
import type { FundAccountLedgerEntry } from "../../api/fund-account.api";
import {
  buildLedgerCsv,
  filterLedgerEntries,
  formatLedgerMoney,
  summarizeLedgerEntries
} from "./fund-account-ledger.helpers";

function makeEntry(overrides: Partial<FundAccountLedgerEntry> = {}): FundAccountLedgerEntry {
  return {
    id: "reg:1",
    entrySource: "registration",
    registrationId: "1",
    executionId: null,
    scopeKey: "public_cash",
    accountName: "公共现金",
    accountKind: "public_cash",
    kind: "operational_payment",
    businessKind: "expense_reimbursement",
    businessKindLabel: "费用报销",
    status: "confirmed",
    statusLabel: "已生效",
    affectsBalance: true,
    includedInOpening: false,
    direction: "outflow",
    changeYuan: "-5481.0000",
    originalAmountYuan: "5481.0000",
    balanceAfterYuan: "5257.2600",
    occurredDate: "2026-12-09",
    recordedAt: "2026-12-09T05:22:41.000Z",
    sequenceOrder: 2,
    businessCode: "BX-20261209-001",
    projectId: "proj-1",
    projectName: "昆明东站市政工程",
    summary: "费用报销 · BX-20261209-001",
    payerName: "公共现金",
    payeeName: "李四材料店",
    reason: "办公零星采购报销",
    evidenceReference: "BX-20261209-001",
    reconciliationNote: "按原业务实际付款来源扣减",
    actorName: "杨颖",
    confirmedByName: "杨颖",
    confirmedAt: "2026-12-09T05:22:41.000Z",
    reviewNote: null,
    closeReason: null,
    closedByName: null,
    detailPath: "/费用与报销/claim-1",
    detailActionLabel: "查看原单",
    sourceChanges: [],
    coveredPaymentCount: 0,
    approvalEvidence: [],
    canConfirm: false,
    canWithdraw: false,
    pendingConfiguration: false,
    ...overrides
  };
}

describe("fund-account-ledger.helpers", () => {
  it("formatLedgerMoney 默认展示两位小数，仅在存在毫厘尾数时完整展示四位小数", () => {
    expect(formatLedgerMoney("5257.2600")).toBe("¥5,257.26");
    expect(formatLedgerMoney("-5481.0000", { signed: true })).toBe("-¥5,481.00");
    expect(formatLedgerMoney("+3000.0000", { signed: true })).toBe("+¥3,000.00");
    expect(formatLedgerMoney("12.3450")).toBe("¥12.3450");
    expect(formatLedgerMoney("-0.0005", { signed: true })).toBe("-¥0.0005");
    expect(formatLedgerMoney(null)).toBe("余额待核对");
  });

  it("filterLedgerEntries 默认过滤未生效与已含期初历史实付，按单账户顺序与多账户时间正确排序", () => {
    const entries: FundAccountLedgerEntry[] = [
      makeEntry({ id: "reg:open", businessKind: "opening", businessKindLabel: "期初余额登记", direction: "baseline", changeYuan: null, balanceAfterYuan: "10738.2600", occurredDate: "2026-12-08", recordedAt: "2026-12-08T08:00:00.000Z", sequenceOrder: 1 }),
      makeEntry({ id: "reg:pay", sequenceOrder: 2 }),
      makeEntry({ id: "reg:pending", businessKind: "correction", status: "pending_review", statusLabel: "待财务主管复核", affectsBalance: false, direction: "none", changeYuan: null, sequenceOrder: 3 }),
      makeEntry({ id: "pay:hist", entrySource: "contract_payment", businessKind: "contract_payment", affectsBalance: false, includedInOpening: true, direction: "none", changeYuan: null, originalAmountYuan: "1500.0000", balanceAfterYuan: null, sequenceOrder: 4 })
    ];

    const defaultRows = filterLedgerEntries(entries, {
      scopeKey: "public_cash",
      dateFrom: "",
      dateTo: "",
      direction: "",
      businessKindGroup: "",
      keyword: "",
      includeNonEffective: false,
      includeOpeningIncluded: false
    });
    expect(defaultRows.map(row => row.id)).toEqual(["reg:pay", "reg:open"]);

    const withAll = filterLedgerEntries(entries, {
      scopeKey: "public_cash",
      dateFrom: "",
      dateTo: "",
      direction: "",
      businessKindGroup: "",
      keyword: "",
      includeNonEffective: true,
      includeOpeningIncluded: true
    });
    expect(withAll).toHaveLength(4);

    const byKeyword = filterLedgerEntries(entries, {
      scopeKey: "",
      dateFrom: "2026-12-09",
      dateTo: "2026-12-09",
      direction: "outflow",
      businessKindGroup: "expense_reimbursement",
      keyword: "李四材料店",
      includeNonEffective: false,
      includeOpeningIncluded: false
    });
    expect(byKeyword.map(row => row.id)).toEqual(["reg:pay"]);

    const backfillFiltered = filterLedgerEntries(
      [
        makeEntry({ id: "reg:ob-1", businessKind: "offline_backfill_payment", businessKindLabel: "线下已付补录", sequenceOrder: 5 }),
        makeEntry({ id: "reg:ob-2", businessKind: "offline_backfill_reversal", businessKindLabel: "线下补录冲销", direction: "inflow", changeYuan: "+5481.0000", sequenceOrder: 6 }),
        makeEntry({ id: "reg:normal", businessKind: "expense_reimbursement", sequenceOrder: 7 })
      ],
      {
        scopeKey: "public_cash",
        dateFrom: "",
        dateTo: "",
        direction: "",
        businessKindGroup: "offline_backfill",
        keyword: "",
        includeNonEffective: false,
        includeOpeningIncluded: false
      }
    );
    expect(backfillFiltered.map(row => row.id)).toEqual(["reg:ob-2", "reg:ob-1"]);
  });

  it("summarizeLedgerEntries 精确汇总有效业务收支并严格剔除期初登记与余额核对更正", () => {
    const entries: FundAccountLedgerEntry[] = [
      makeEntry({ id: "open", businessKind: "opening", direction: "baseline", changeYuan: null, balanceAfterYuan: "10000.0000" }),
      makeEntry({ id: "corr", businessKind: "correction", direction: "baseline", changeYuan: "+2000.0000", balanceAfterYuan: "12000.0000" }),
      makeEntry({ id: "in1", businessKind: "cash_return_receipt", direction: "inflow", changeYuan: "+3500.1250" }),
      makeEntry({ id: "out1", businessKind: "expense_reimbursement", direction: "outflow", changeYuan: "-1200.0250" }),
      makeEntry({ id: "pending", businessKind: "correction", status: "pending_review", affectsBalance: false, direction: "none", changeYuan: "+9999.0000" })
    ];

    expect(summarizeLedgerEntries(entries)).toEqual({
      totalCount: 5,
      businessCount: 2,
      inflowYuan: "3500.1250",
      outflowYuan: "1200.0250",
      netYuan: "+2300.1000",
      netSign: "positive"
    });
  });

  it("buildLedgerCsv 生成带 UTF-8 BOM 的标准对账单并防止文本列公式注入", () => {
    const csv = buildLedgerCsv([
      makeEntry({ reason: "=HYPERLINK(\"bad\"), 现场采购" })
    ]);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("业务日期,资金账户,业务类型");
    expect(csv).not.toContain("'-5,481.00");
    expect(csv).toContain("\"-5,481.00\"");
    expect(csv).toContain("\"'=HYPERLINK(\"\"bad\"\"), 现场采购\"");
  });
});
