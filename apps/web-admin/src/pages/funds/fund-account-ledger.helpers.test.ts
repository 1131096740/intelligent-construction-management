import { describe, expect, it } from "vitest";
import type { FundAccountLedgerEntry } from "../../api/fund-account.api";
import {
  buildFundAccountsPoolMetricItems,
  buildLedgerCsv,
  collectAccountLedgerEntries,
  escapeCsvCell,
  filterLedgerEntries,
  formatFundRegistrationKindLabel,
  formatFundRegistrationStatusLabel,
  formatLedgerMoney,
  isLedgerReceiptEntry,
  LEDGER_BUSINESS_KIND_OPTIONS,
  resolveLedgerBusinessKindLabel,
  resolveLedgerDetailActionLabel,
  resolveLedgerDetailPath,
  resolveLedgerKindTagTheme,
  summarizeFundAccountsPool,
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

    const poolFiltered = filterLedgerEntries(
      [
        makeEntry({
          id: "reg:pool-1",
          businessKind: "company_pool_receipt",
          businessKindLabel: "统筹资金入账",
          direction: "inflow",
          changeYuan: "+500000.0000",
          sequenceOrder: 8
        }),
        makeEntry({
          id: "reg:pool-2",
          businessKind: "company_pool_receipt_reversal",
          businessKindLabel: "统筹资金入账冲销",
          direction: "outflow",
          changeYuan: "-500000.0000",
          sequenceOrder: 9
        }),
        makeEntry({ id: "reg:other", businessKind: "expense_reimbursement", sequenceOrder: 10 })
      ],
      {
        scopeKey: "public_cash",
        dateFrom: "",
        dateTo: "",
        direction: "",
        businessKindGroup: "company_pool_receipt",
        keyword: "",
        includeNonEffective: false,
        includeOpeningIncluded: false
      }
    );
    expect(poolFiltered.map(row => row.id)).toEqual(["reg:pool-2", "reg:pool-1"]);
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

  it("buildLedgerCsv 生成带 UTF-8 BOM 的标准对账单，包含原单金额与口径列并防止公式注入", () => {
    const csv = buildLedgerCsv([
      makeEntry({ reason: "=HYPERLINK(\"bad\"), 现场采购" }),
      makeEntry({
        id: "noi:hist-1",
        entrySource: "non_operating_income",
        businessKind: "non_operating_income",
        businessKindLabel: "营业外收入",
        affectsBalance: false,
        includedInOpening: true,
        direction: "none",
        changeYuan: null,
        originalAmountYuan: "3200.0000",
        balanceAfterYuan: null,
        reason: "历史废钢变卖"
      })
    ]);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("业务日期,资金账户,业务类型,状态,口径（实时动余额 / 已含期初）");
    expect(csv).toContain("原单金额（元）,本次变动金额（元）,变动后余额（元）");
    expect(csv).not.toContain("'-5,481.00");
    expect(csv).toContain("\"-5,481.00\"");
    expect(csv).toContain("已含期初（不动余额）");
    expect(csv).toContain("\"3,200.00\",0.00,");
    expect(csv).toContain("\"'=HYPERLINK(\"\"bad\"\"), 现场采购\"");
  });

  it("escapeCsvCell 与 buildLedgerCsv 拦截前导空格、换行、全角/NBSP 空白及控制字符后的公式注入", () => {
    const payloads = [
      " =1+1",
      "\n=1+1",
      "\r\n+SUM(A1)",
      "\u00a0=1+1",
      "\u3000-1+1",
      "\u200b@cmd",
      "\x00=1+1",
      "\t1+1",
      " \t=1+1",
      "\r=1+1"
    ];

    for (const payload of payloads) {
      const escaped = escapeCsvCell(payload);
      const unwrapped = escaped.startsWith('"') && escaped.endsWith('"')
        ? escaped.slice(1, -1).replace(/""/gu, '"')
        : escaped;
      expect(unwrapped.startsWith("'"), `payload=${JSON.stringify(payload)} -> ${escaped}`).toBe(true);
    }

    // 正常的带前导空格中文摘要不应被加单引号，数字金额列关闭 guardFormula 时保留负号
    expect(escapeCsvCell("  正常对账说明")).toBe("  正常对账说明");
    expect(escapeCsvCell("-5,481.00", false)).toBe("\"-5,481.00\"");

    const csv = buildLedgerCsv([
      makeEntry({
        summary: " =1+1",
        payeeName: "\n=HYPERLINK(\"http://evil\")",
        reason: "\u00a0=CMD()",
        evidenceReference: "\u3000+1+1"
      })
    ]);
    expect(csv).toContain("' =1+1");
    expect(csv).toContain("\"' =HYPERLINK(\"\"http://evil\"\")\"");
    expect(csv).toContain("'\u00a0=CMD()");
    expect(csv).toContain("'\u3000+1+1");
  });

  it("filterLedgerEntries 严格执行双门禁并支持营业外收入与垫资冲销分组，summarizeLedgerEntries 严格排除未生效与已含期初", () => {
    const entries: FundAccountLedgerEntry[] = [
      makeEntry({
        id: "noi:confirmed-hist",
        entrySource: "non_operating_income",
        businessKind: "non_operating_income",
        status: "confirmed",
        affectsBalance: false,
        includedInOpening: true,
        direction: "none",
        changeYuan: null,
        originalAmountYuan: "2000.0000"
      }),
      makeEntry({
        id: "noi:pending-hist",
        entrySource: "non_operating_income",
        businessKind: "non_operating_income",
        status: "pending_review",
        affectsBalance: false,
        includedInOpening: true,
        direction: "none",
        changeYuan: null,
        originalAmountYuan: "900.0000"
      }),
      makeEntry({
        id: "adv:rev-1",
        entrySource: "advance_receipt",
        businessKind: "advance_reversal",
        status: "confirmed",
        affectsBalance: true,
        includedInOpening: false,
        direction: "outflow",
        changeYuan: "-1000.0000",
        originalAmountYuan: "1000.0000"
      }),
      makeEntry({
        id: "noi:post-1",
        entrySource: "non_operating_income",
        businessKind: "non_operating_income",
        status: "confirmed",
        affectsBalance: true,
        includedInOpening: false,
        direction: "inflow",
        changeYuan: "+2500.0000",
        originalAmountYuan: "2500.0000"
      })
    ];

    // 仅勾选包含已含期初时，绝不泄露 pending_review 历史单据
    const openingOnly = filterLedgerEntries(entries, {
      scopeKey: "public_cash",
      dateFrom: "",
      dateTo: "",
      direction: "",
      businessKindGroup: "",
      keyword: "",
      includeNonEffective: false,
      includeOpeningIncluded: true
    });
    expect(openingOnly.map(item => item.id)).toContain("noi:confirmed-hist");
    expect(openingOnly.map(item => item.id)).not.toContain("noi:pending-hist");

    // 营业外收入分组与垫资冲销分组命中正确
    const nonOpGroup = filterLedgerEntries(entries, {
      scopeKey: "public_cash",
      dateFrom: "",
      dateTo: "",
      direction: "",
      businessKindGroup: "non_operating_income",
      keyword: "",
      includeNonEffective: true,
      includeOpeningIncluded: true
    });
    expect(nonOpGroup.map(item => item.id).sort()).toEqual(["noi:confirmed-hist", "noi:pending-hist", "noi:post-1"]);

    const advanceGroup = filterLedgerEntries(entries, {
      scopeKey: "public_cash",
      dateFrom: "",
      dateTo: "",
      direction: "",
      businessKindGroup: "advance_and_return",
      keyword: "",
      includeNonEffective: false,
      includeOpeningIncluded: false
    });
    expect(advanceGroup.map(item => item.id)).toEqual(["adv:rev-1"]);

    // 汇总严格排除 includedInOpening 与非 confirmed（即使 affectsBalance 异常为 true）
    const summary = summarizeLedgerEntries([
      ...entries,
      makeEntry({
        id: "corrupt:hist",
        status: "confirmed",
        affectsBalance: true,
        includedInOpening: true,
        direction: "inflow",
        changeYuan: "+8888.0000"
      })
    ]);
    expect(summary).toEqual({
      totalCount: 5,
      businessCount: 2,
      inflowYuan: "2500.0000",
      outflowYuan: "1000.0000",
      netYuan: "+1500.0000",
      netSign: "positive"
    });
  });

  it("默认隐藏已含期初的历史运营实付（BX/LXFY/LXFK）与暂支放款（JK），勾选后显示为原付且不计入收支小计", () => {
    const entries: FundAccountLedgerEntry[] = [
      makeEntry({
        id: "op-opening:1",
        entrySource: "operational_payment",
        businessKind: "incidental_expense",
        businessKindLabel: "无合同直接付款",
        status: "confirmed",
        affectsBalance: false,
        includedInOpening: true,
        direction: "none",
        changeYuan: null,
        originalAmountYuan: "600.0000",
        balanceAfterYuan: null
      }),
      makeEntry({
        id: "loan-opening:1",
        entrySource: "employee_loan",
        businessKind: "employee_loan_disbursement",
        businessKindLabel: "员工暂支放款",
        status: "confirmed",
        affectsBalance: false,
        includedInOpening: true,
        direction: "none",
        changeYuan: null,
        originalAmountYuan: "2000.0000",
        balanceAfterYuan: null
      })
    ];

    expect(isLedgerReceiptEntry(entries[0]!)).toBe(false);
    expect(isLedgerReceiptEntry(entries[1]!)).toBe(false);

    const defaultVisible = filterLedgerEntries(entries, {
      scopeKey: "public_cash",
      dateFrom: "",
      dateTo: "",
      direction: "",
      businessKindGroup: "",
      keyword: "",
      includeNonEffective: false,
      includeOpeningIncluded: false
    });
    expect(defaultVisible).toHaveLength(0);

    const toggledVisible = filterLedgerEntries(entries, {
      scopeKey: "public_cash",
      dateFrom: "",
      dateTo: "",
      direction: "",
      businessKindGroup: "",
      keyword: "",
      includeNonEffective: false,
      includeOpeningIncluded: true
    });
    expect(toggledVisible.map(e => e.id).sort()).toEqual(["loan-opening:1", "op-opening:1"]);
    expect(summarizeLedgerEntries(toggledVisible)).toEqual({
      totalCount: 2,
      businessCount: 0,
      inflowYuan: "0.0000",
      outflowYuan: "0.0000",
      netYuan: "0.0000",
      netSign: "zero"
    });
  });

  it("支持公司间互转 4 种业务类型筛选、中文标签、收支识别与台账深链", () => {
    expect(LEDGER_BUSINESS_KIND_OPTIONS.some(opt => opt.value === "company_transfer")).toBe(true);

    const transferEntries: FundAccountLedgerEntry[] = [
      makeEntry({
        id: "ct:out",
        scopeKey: "company:co-a",
        accountName: "A公司基本户",
        accountKind: "company",
        kind: "company_transfer_out",
        businessKind: "company_transfer_out",
        businessKindLabel: "company_transfer_out",
        direction: "outflow",
        changeYuan: "-50000.0000",
        detailPath: "/公司互转台账?recordId=tr-1",
        detailActionLabel: null,
        sequenceOrder: 10
      }),
      makeEntry({
        id: "ct:in",
        scopeKey: "company:co-b",
        accountName: "B公司基本户",
        accountKind: "company",
        kind: "company_transfer_in",
        businessKind: "company_transfer_in",
        businessKindLabel: "公司互转转入",
        direction: "inflow",
        changeYuan: "+50000.0000",
        detailPath: "/公司互转台账?recordId=tr-1",
        detailActionLabel: "查看互转单",
        sequenceOrder: 11
      }),
      makeEntry({
        id: "ct:out-rev",
        scopeKey: "company:co-a",
        accountName: "A公司基本户",
        accountKind: "company",
        kind: "company_transfer_out_reversal",
        businessKind: "company_transfer_out_reversal",
        businessKindLabel: "",
        direction: "inflow",
        changeYuan: "+50000.0000",
        detailPath: null,
        detailActionLabel: null,
        sequenceOrder: 12
      }),
      makeEntry({
        id: "ct:in-rev",
        scopeKey: "company:co-b",
        accountName: "B公司基本户",
        accountKind: "company",
        kind: "company_transfer_in_reversal",
        businessKind: "company_transfer_in_reversal",
        businessKindLabel: "",
        direction: "outflow",
        changeYuan: "-50000.0000",
        detailPath: "/公司互转台账?recordId=tr-1",
        detailActionLabel: null,
        sequenceOrder: 13
      }),
      makeEntry({
        id: "other:expense",
        businessKind: "expense_reimbursement",
        sequenceOrder: 14
      })
    ];

    expect(resolveLedgerBusinessKindLabel(transferEntries[0]!)).toBe("公司互转转出");
    expect(resolveLedgerBusinessKindLabel(transferEntries[1]!)).toBe("公司互转转入");
    expect(resolveLedgerBusinessKindLabel(transferEntries[2]!)).toBe("公司互转转出冲销");
    expect(resolveLedgerBusinessKindLabel(transferEntries[3]!)).toBe("公司互转转入冲销");

    expect(resolveLedgerDetailPath(transferEntries[0]!)).toBe("/公司互转台账?recordId=tr-1");
    expect(resolveLedgerDetailPath(transferEntries[2]!)).toBe("/公司互转台账");
    expect(resolveLedgerDetailActionLabel(transferEntries[0]!)).toBe("查看互转单");
    expect(isLedgerReceiptEntry({ direction: "none", businessKind: "company_transfer_in", entrySource: "company_transfer" })).toBe(true);
    expect(isLedgerReceiptEntry({ direction: "none", businessKind: "company_transfer_out_reversal", entrySource: "company_transfer" })).toBe(true);
    expect(isLedgerReceiptEntry({ direction: "none", businessKind: "company_transfer_out", entrySource: "company_transfer" })).toBe(false);

    const filtered = filterLedgerEntries(transferEntries, {
      scopeKey: "",
      dateFrom: "",
      dateTo: "",
      direction: "",
      businessKindGroup: "company_transfer",
      keyword: "",
      includeNonEffective: false,
      includeOpeningIncluded: false
    });
    expect(filtered.map(item => item.id).sort()).toEqual(["ct:in", "ct:in-rev", "ct:out", "ct:out-rev"]);

    // Verify legacy history fallback maps all 4 kinds cleanly
    const collected = collectAccountLedgerEntries(
      [
        {
          scopeKey: "company:co-a",
          name: "A公司基本户",
          kind: "company",
          active: true,
          companyEntityId: "co-a",
          balanceYuan: "50000.0000",
          currentRegistrationId: "r-2",
          asOfDate: "2026-12-14",
          custodianLabel: "出纳",
          sources: [],
          projectBalances: [],
          history: [
            {
              id: "r-1",
              approvalInstanceId: null,
              version: 1,
              kind: "opening",
              status: "confirmed",
              previousRegistrationId: null,
              balanceYuan: "100000.0000",
              asOfDate: "2026-12-01",
              evidenceReference: "期初",
              reconciliationNote: "",
              reason: "期初",
              reviewNote: null,
              sources: []
            },
            {
              id: "r-2",
              approvalInstanceId: null,
              version: 2,
              kind: "company_transfer_out",
              status: "confirmed",
              previousRegistrationId: "r-1",
              balanceYuan: "50000.0000",
              asOfDate: "2026-12-14",
              evidenceReference: "HZ-001",
              reconciliationNote: "",
              reason: "公司互转",
              reviewNote: null,
              sources: []
            }
          ],
          canRegisterBalance: false,
          canRegisterOpening: false,
          canRequestCorrection: false,
          canReview: false
        }
      ],
      []
    );
    const outEntry = collected.find(item => item.registrationId === "r-2");
    expect(outEntry?.businessKind).toBe("company_transfer_out");
    expect(outEntry?.businessKindLabel).toBe("公司互转转出");
  });

  it("支持对上合同工程款（到账/更正/冲减）分组筛选与已含期初历史收款折叠口径", () => {
    const entries: FundAccountLedgerEntry[] = [
      makeEntry({
        id: "upward-reg:1",
        entrySource: "upward_remittance",
        kind: "upward_remittance_receipt",
        businessKind: "upward_remittance_receipt",
        businessKindLabel: "对上合同工程款到账",
        direction: "inflow",
        changeYuan: "+5000.0000",
        originalAmountYuan: "5000.0000",
        sequenceOrder: 10
      }),
      makeEntry({
        id: "upward-reg:2",
        entrySource: "upward_remittance",
        kind: "upward_remittance_correction",
        businessKind: "upward_remittance_correction",
        businessKindLabel: "对上合同工程款更正",
        direction: "outflow",
        changeYuan: "-500.0000",
        originalAmountYuan: "4500.0000",
        sequenceOrder: 11
      }),
      makeEntry({
        id: "upward-reg:3",
        entrySource: "upward_remittance",
        kind: "upward_remittance_reversal",
        businessKind: "upward_remittance_reversal",
        businessKindLabel: "对上合同工程款冲减",
        direction: "outflow",
        changeYuan: "-4500.0000",
        originalAmountYuan: "4500.0000",
        sequenceOrder: 12
      }),
      makeEntry({
        id: "upward:hist-1",
        entrySource: "upward_remittance",
        registrationId: null,
        kind: "upward_remittance_receipt",
        businessKind: "upward_remittance_receipt",
        businessKindLabel: "对上合同工程款到账",
        status: "confirmed",
        statusLabel: "已含核对余额（不重复增加）",
        affectsBalance: false,
        includedInOpening: true,
        direction: "none",
        changeYuan: null,
        originalAmountYuan: "8000.0000",
        balanceAfterYuan: null,
        sequenceOrder: 13
      }),
      makeEntry({
        id: "upward:hist-rev",
        entrySource: "upward_remittance",
        registrationId: null,
        kind: "upward_remittance_reversal",
        businessKind: "upward_remittance_reversal",
        businessKindLabel: "对上合同工程款冲减",
        status: "confirmed",
        statusLabel: "已含核对余额（历史冲减）",
        affectsBalance: false,
        includedInOpening: true,
        direction: "none",
        changeYuan: null,
        originalAmountYuan: "8000.0000",
        balanceAfterYuan: null,
        sequenceOrder: 14
      }),
      makeEntry({
        id: "other:1",
        businessKind: "expense_reimbursement",
        sequenceOrder: 15
      })
    ];

    expect(isLedgerReceiptEntry(entries[3]!)).toBe(true);
    expect(isLedgerReceiptEntry(entries[4]!)).toBe(false);

    const groupDefault = filterLedgerEntries(entries, {
      scopeKey: "public_cash",
      dateFrom: "",
      dateTo: "",
      direction: "",
      businessKindGroup: "upward_remittance",
      keyword: "",
      includeNonEffective: false,
      includeOpeningIncluded: false
    });
    expect(groupDefault.map(item => item.id)).toEqual(["upward-reg:3", "upward-reg:2", "upward-reg:1"]);

    const groupWithHistory = filterLedgerEntries(entries, {
      scopeKey: "public_cash",
      dateFrom: "",
      dateTo: "",
      direction: "",
      businessKindGroup: "upward_remittance",
      keyword: "",
      includeNonEffective: false,
      includeOpeningIncluded: true
    });
    expect(groupWithHistory).toHaveLength(5);
    expect(groupWithHistory.map(item => item.id)).not.toContain("other:1");

    const singleCorrection = filterLedgerEntries(entries, {
      scopeKey: "public_cash",
      dateFrom: "",
      dateTo: "",
      direction: "",
      businessKindGroup: "upward_remittance_correction",
      keyword: "",
      includeNonEffective: false,
      includeOpeningIncluded: true
    });
    expect(singleCorrection.map(item => item.id)).toEqual(["upward-reg:2"]);

    // 汇总严格包含有效动余额的对上收款/更正/冲减，排除 includedInOpening
    expect(summarizeLedgerEntries(groupWithHistory)).toEqual({
      totalCount: 5,
      businessCount: 3,
      inflowYuan: "5000.0000",
      outflowYuan: "5000.0000",
      netYuan: "0.0000",
      netSign: "zero"
    });
  });

  it("已归还本金补录与冲销支持独立筛选、第三方代收检索与汇总隔离（已含核对余额不污染期间小计）", () => {
    const entries: FundAccountLedgerEntry[] = [
      makeEntry({
        id: "reg:prb-1",
        entrySource: "principal_repayment_backfill",
        kind: "principal_repayment_backfill",
        businessKind: "principal_repayment_backfill",
        businessKindLabel: "已归还本金补录",
        direction: "outflow",
        affectsBalance: true,
        includedInOpening: false,
        changeYuan: "-20000.0000",
        originalAmountYuan: "20000.0000",
        balanceAfterYuan: "80000.0000",
        businessCode: "HKBL-20261214-001",
        summary: "已归还本金补录 · 冲抵出资方：张三 · 实际收款方：李四（原出资方指定代收） · HKBL-20261214-001",
        payerName: "甲方公司账户",
        payeeName: "李四（原出资方指定代收）",
        sequenceOrder: 10
      }),
      makeEntry({
        id: "reg:prb-rev-1",
        entrySource: "principal_repayment_backfill",
        kind: "principal_repayment_backfill_reversal",
        businessKind: "principal_repayment_backfill_reversal",
        businessKindLabel: "已归还本金补录冲销",
        direction: "inflow",
        affectsBalance: true,
        includedInOpening: false,
        changeYuan: "+5000.0000",
        originalAmountYuan: "5000.0000",
        balanceAfterYuan: "85000.0000",
        businessCode: "HKBL-20261214-002",
        summary: "冲销作废 · 已归还本金补录 · 冲抵出资方：王五 · HKBL-20261214-002",
        payerName: "王五",
        payeeName: "甲方公司账户",
        sequenceOrder: 11
      }),
      makeEntry({
        id: "principal-backfill:hist-1",
        entrySource: "principal_repayment_backfill",
        kind: "principal_repayment_backfill",
        businessKind: "principal_repayment_backfill",
        businessKindLabel: "已归还本金补录",
        statusLabel: "已含核对余额（不重复扣减）",
        direction: "none",
        affectsBalance: false,
        includedInOpening: true,
        changeYuan: null,
        originalAmountYuan: "15000.0000",
        balanceAfterYuan: null,
        businessCode: "HKBL-20261214-003",
        summary: "历史已归还本金（不动余额） · 冲抵出资方：张三 · HKBL-20261214-003",
        payerName: "甲方公司账户",
        payeeName: "张三",
        sequenceOrder: 12
      }),
      makeEntry({
        id: "reg:other",
        businessKind: "expense_reimbursement",
        sequenceOrder: 13
      })
    ];

    const defaultGroup = filterLedgerEntries(entries, {
      scopeKey: "public_cash",
      dateFrom: "",
      dateTo: "",
      direction: "",
      businessKindGroup: "principal_repayment_backfill",
      keyword: "",
      includeNonEffective: false,
      includeOpeningIncluded: false
    });
    expect(defaultGroup.map((row) => row.id)).toEqual(["reg:prb-rev-1", "reg:prb-1"]);

    const withHistorical = filterLedgerEntries(entries, {
      scopeKey: "public_cash",
      dateFrom: "",
      dateTo: "",
      direction: "",
      businessKindGroup: "principal_repayment_backfill",
      keyword: "李四",
      includeNonEffective: false,
      includeOpeningIncluded: true
    });
    expect(withHistorical.map((row) => row.id)).toEqual(["reg:prb-1"]);

    const onlyReversal = filterLedgerEntries(entries, {
      scopeKey: "public_cash",
      dateFrom: "",
      dateTo: "",
      direction: "",
      businessKindGroup: "principal_repayment_backfill_reversal",
      keyword: "",
      includeNonEffective: false,
      includeOpeningIncluded: true
    });
    expect(onlyReversal.map((row) => row.id)).toEqual(["reg:prb-rev-1"]);

    const allWithHistorical = filterLedgerEntries(entries, {
      scopeKey: "public_cash",
      dateFrom: "",
      dateTo: "",
      direction: "",
      businessKindGroup: "principal_repayment_backfill",
      keyword: "",
      includeNonEffective: false,
      includeOpeningIncluded: true
    });
    expect(allWithHistorical).toHaveLength(3);
    expect(summarizeLedgerEntries(allWithHistorical)).toEqual({
      totalCount: 3,
      businessCount: 2,
      inflowYuan: "5000.0000",
      outflowYuan: "20000.0000",
      netYuan: "-15000.0000",
      netSign: "negative"
    });

    const csv = buildLedgerCsv(allWithHistorical);
    expect(csv).toContain("冲抵出资方：张三");
    expect(csv).toContain("李四（原出资方指定代收）");
    expect(csv).toContain("已含期初（不动余额）");
  });

  it("银行手续费与冲销支持独立筛选、核对日前历史默认折叠且不计期间小计", () => {
    const entries: FundAccountLedgerEntry[] = [
      makeEntry({
        id: "reg:bf-1",
        entrySource: "bank_fee",
        scopeKey: "company:co-1",
        accountKind: "company",
        accountName: "建工一公司",
        kind: "bank_fee",
        businessKind: "bank_fee",
        businessKindLabel: "银行手续费",
        direction: "outflow",
        affectsBalance: true,
        includedInOpening: false,
        changeYuan: "-15.0000",
        originalAmountYuan: "15.0000",
        balanceAfterYuan: "9985.0000",
        businessCode: "SXF20261214-001",
        summary: "银行手续费 · 转账手续费 · 关联合同实付 FK-001",
        sequenceOrder: 20
      }),
      makeEntry({
        id: "reg:bf-rev-1",
        entrySource: "bank_fee",
        scopeKey: "company:co-1",
        accountKind: "company",
        accountName: "建工一公司",
        kind: "bank_fee_reversal",
        businessKind: "bank_fee_reversal",
        businessKindLabel: "银行手续费冲销",
        direction: "inflow",
        affectsBalance: true,
        includedInOpening: false,
        changeYuan: "5.0000",
        originalAmountYuan: "5.0000",
        balanceAfterYuan: "9990.0000",
        businessCode: "SXF20261214-002",
        summary: "银行手续费冲销 · 账户管理月费 · SXF20261214-002",
        sequenceOrder: 21
      }),
      makeEntry({
        id: "bf:hist-1",
        entrySource: "bank_fee",
        scopeKey: "company:co-1",
        accountKind: "company",
        accountName: "建工一公司",
        registrationId: null,
        kind: "bank_fee",
        businessKind: "bank_fee",
        businessKindLabel: "银行手续费",
        direction: "none",
        affectsBalance: false,
        includedInOpening: true,
        changeYuan: null,
        originalAmountYuan: "30.0000",
        balanceAfterYuan: null,
        businessCode: "SXF20261201-001",
        summary: "历史银行手续费 · 网银年费",
        sequenceOrder: 22
      }),
      makeEntry({
        id: "other:2",
        scopeKey: "company:co-1",
        businessKind: "contract_payment",
        sequenceOrder: 23
      })
    ];

    const defaultOnly = filterLedgerEntries(entries, {
      scopeKey: "company:co-1",
      dateFrom: "",
      dateTo: "",
      direction: "",
      businessKindGroup: "bank_fee",
      keyword: "",
      includeNonEffective: false,
      includeOpeningIncluded: false
    });
    expect(defaultOnly.map((item) => item.id)).toEqual(["reg:bf-rev-1", "reg:bf-1"]);

    const reversalOnly = filterLedgerEntries(entries, {
      scopeKey: "company:co-1",
      dateFrom: "",
      dateTo: "",
      direction: "",
      businessKindGroup: "bank_fee_reversal",
      keyword: "",
      includeNonEffective: false,
      includeOpeningIncluded: true
    });
    expect(reversalOnly.map((item) => item.id)).toEqual(["reg:bf-rev-1"]);

    const withHistory = filterLedgerEntries(entries, {
      scopeKey: "company:co-1",
      dateFrom: "",
      dateTo: "",
      direction: "",
      businessKindGroup: "bank_fee",
      keyword: "",
      includeNonEffective: false,
      includeOpeningIncluded: true
    });
    expect(withHistory).toHaveLength(3);
    expect(summarizeLedgerEntries(withHistory)).toEqual({
      totalCount: 3,
      businessCount: 2,
      inflowYuan: "5.0000",
      outflowYuan: "15.0000",
      netYuan: "-10.0000",
      netSign: "negative"
    });
  });

  it("支持对外出借放款/冲销与收回本金/冲销的标签、配色、筛选分组、历史折叠与原单跳转", () => {
    expect(LEDGER_BUSINESS_KIND_OPTIONS.some((opt) => opt.value === "outbound_loan")).toBe(true);
    expect(LEDGER_BUSINESS_KIND_OPTIONS.some((opt) => opt.value === "outbound_loan_disbursement")).toBe(true);
    expect(LEDGER_BUSINESS_KIND_OPTIONS.some((opt) => opt.value === "outbound_loan_disbursement_reversal")).toBe(true);
    expect(LEDGER_BUSINESS_KIND_OPTIONS.some((opt) => opt.value === "outbound_loan_repayment")).toBe(true);
    expect(LEDGER_BUSINESS_KIND_OPTIONS.some((opt) => opt.value === "outbound_loan_repayment_reversal")).toBe(true);

    const entries: FundAccountLedgerEntry[] = [
      makeEntry({
        id: "reg:ol-disb-1",
        entrySource: "outbound_loan",
        scopeKey: "company:co-1",
        accountKind: "company",
        accountName: "建工一公司",
        kind: "outbound_loan_disbursement",
        businessKind: "outbound_loan_disbursement",
        businessKindLabel: "outbound_loan_disbursement",
        direction: "outflow",
        affectsBalance: true,
        includedInOpening: false,
        changeYuan: "-50000.0000",
        originalAmountYuan: "50000.0000",
        balanceAfterYuan: "50000.0000",
        businessCode: "CJFK-20261215-001",
        summary: "对外出借放款 · 借款人：张三 · CJFK-20261215-001",
        payerName: "建工一公司",
        payeeName: "张三",
        detailPath: "/借款总台账/对外出借/ol-1",
        detailActionLabel: null,
        sequenceOrder: 30
      }),
      makeEntry({
        id: "reg:ol-disb-rev-1",
        entrySource: "outbound_loan",
        scopeKey: "company:co-1",
        accountKind: "company",
        accountName: "建工一公司",
        kind: "outbound_loan_disbursement_reversal",
        businessKind: "outbound_loan_disbursement_reversal",
        businessKindLabel: "",
        direction: "inflow",
        affectsBalance: true,
        includedInOpening: false,
        changeYuan: "+10000.0000",
        originalAmountYuan: "10000.0000",
        balanceAfterYuan: "60000.0000",
        businessCode: "CJFK-20261215-002",
        summary: "冲销作废 · 对外出借放款 · 借款人：张三 · CJFK-20261215-002",
        detailPath: null,
        detailActionLabel: null,
        sequenceOrder: 31
      }),
      makeEntry({
        id: "reg:ol-rep-1",
        entrySource: "outbound_loan_repayment",
        scopeKey: "company:co-1",
        accountKind: "company",
        accountName: "建工一公司",
        kind: "outbound_loan_repayment",
        businessKind: "outbound_loan_repayment",
        businessKindLabel: "outbound_loan_repayment",
        direction: "inflow",
        affectsBalance: true,
        includedInOpening: false,
        changeYuan: "+20000.0000",
        originalAmountYuan: "20000.0000",
        balanceAfterYuan: "80000.0000",
        businessCode: "CJHK-20261215-001",
        summary: "对外出借收回本金 · 借款人：张三 · 实际付款方：李四（第三方代还） · CJHK-20261215-001",
        payerName: "李四（第三方代还）",
        payeeName: "建工一公司",
        detailPath: "/借款总台账/收回本金/rep-1",
        detailActionLabel: null,
        sequenceOrder: 32
      }),
      makeEntry({
        id: "reg:ol-rep-rev-1",
        entrySource: "outbound_loan_repayment",
        scopeKey: "company:co-1",
        accountKind: "company",
        accountName: "建工一公司",
        kind: "outbound_loan_repayment_reversal",
        businessKind: "outbound_loan_repayment_reversal",
        businessKindLabel: "",
        direction: "outflow",
        affectsBalance: true,
        includedInOpening: false,
        changeYuan: "-5000.0000",
        originalAmountYuan: "5000.0000",
        balanceAfterYuan: "75000.0000",
        businessCode: "CJHK-20261215-002",
        summary: "冲销作废 · 对外出借收回本金 · 借款人：张三 · CJHK-20261215-002",
        detailPath: null,
        detailActionLabel: null,
        sequenceOrder: 33
      }),
      makeEntry({
        id: "ol-rep:hist-1",
        entrySource: "outbound_loan_repayment",
        scopeKey: "company:co-1",
        accountKind: "company",
        accountName: "建工一公司",
        registrationId: null,
        kind: "outbound_loan_repayment",
        businessKind: "outbound_loan_repayment",
        businessKindLabel: "对外出借收回本金",
        direction: "none",
        affectsBalance: false,
        includedInOpening: true,
        changeYuan: null,
        originalAmountYuan: "8000.0000",
        balanceAfterYuan: null,
        businessCode: "CJHK-20261101-001",
        summary: "历史已收回本金（不动余额） · 借款人：张三",
        sequenceOrder: 34
      }),
      makeEntry({
        id: "other:expense",
        scopeKey: "company:co-1",
        businessKind: "expense_reimbursement",
        sequenceOrder: 35
      })
    ];

    expect(resolveLedgerBusinessKindLabel(entries[0]!)).toBe("对外出借放款");
    expect(resolveLedgerBusinessKindLabel(entries[1]!)).toBe("对外出借冲销回补");
    expect(resolveLedgerBusinessKindLabel(entries[2]!)).toBe("对外出借收回本金");
    expect(resolveLedgerBusinessKindLabel(entries[3]!)).toBe("对外出借收回本金冲销");

    expect(resolveLedgerKindTagTheme(entries[0]!)).toBe("danger");
    expect(resolveLedgerKindTagTheme(entries[1]!)).toBe("warning");
    expect(resolveLedgerKindTagTheme(entries[2]!)).toBe("success");
    expect(resolveLedgerKindTagTheme(entries[3]!)).toBe("warning");
    expect(resolveLedgerKindTagTheme(entries[4]!)).toBe("default");

    expect(resolveLedgerDetailPath(entries[0]!)).toBe("/借款总台账/对外出借/ol-1");
    expect(resolveLedgerDetailPath(entries[1]!)).toBe("/借款总台账");
    expect(resolveLedgerDetailPath(entries[2]!)).toBe("/借款总台账/收回本金/rep-1");
    expect(resolveLedgerDetailPath(entries[3]!)).toBe("/借款总台账");
    expect(resolveLedgerDetailActionLabel(entries[0]!)).toBe("查看对外出借");
    expect(resolveLedgerDetailActionLabel(entries[2]!)).toBe("查看收回本金");

    expect(isLedgerReceiptEntry(entries[4]!)).toBe(true);
    expect(isLedgerReceiptEntry({ direction: "none", businessKind: "outbound_loan_repayment_reversal", entrySource: "outbound_loan_repayment" })).toBe(false);
    expect(isLedgerReceiptEntry({ direction: "none", businessKind: "outbound_loan_disbursement_reversal", entrySource: "outbound_loan" })).toBe(true);

    const allOutboundDefault = filterLedgerEntries(entries, {
      scopeKey: "company:co-1",
      dateFrom: "",
      dateTo: "",
      direction: "",
      businessKindGroup: "outbound_loan",
      keyword: "",
      includeNonEffective: false,
      includeOpeningIncluded: false
    });
    expect(allOutboundDefault.map((row) => row.id)).toEqual([
      "reg:ol-rep-rev-1",
      "reg:ol-rep-1",
      "reg:ol-disb-rev-1",
      "reg:ol-disb-1"
    ]);

    const disbGroup = filterLedgerEntries(entries, {
      scopeKey: "company:co-1",
      dateFrom: "",
      dateTo: "",
      direction: "",
      businessKindGroup: "outbound_loan_disbursement",
      keyword: "",
      includeNonEffective: false,
      includeOpeningIncluded: true
    });
    expect(disbGroup.map((row) => row.id)).toEqual(["reg:ol-disb-rev-1", "reg:ol-disb-1"]);

    const repGroupWithHist = filterLedgerEntries(entries, {
      scopeKey: "company:co-1",
      dateFrom: "",
      dateTo: "",
      direction: "",
      businessKindGroup: "outbound_loan_repayment",
      keyword: "",
      includeNonEffective: false,
      includeOpeningIncluded: true
    });
    expect(repGroupWithHist.map((row) => row.id).sort()).toEqual([
      "ol-rep:hist-1",
      "reg:ol-rep-1",
      "reg:ol-rep-rev-1"
    ]);

    const repReversalOnly = filterLedgerEntries(entries, {
      scopeKey: "company:co-1",
      dateFrom: "",
      dateTo: "",
      direction: "",
      businessKindGroup: "outbound_loan_repayment_reversal",
      keyword: "",
      includeNonEffective: false,
      includeOpeningIncluded: true
    });
    expect(repReversalOnly.map((row) => row.id)).toEqual(["reg:ol-rep-rev-1"]);

    expect(summarizeLedgerEntries(repGroupWithHist)).toEqual({
      totalCount: 3,
      businessCount: 2,
      inflowYuan: "20000.0000",
      outflowYuan: "5000.0000",
      netYuan: "+15000.0000",
      netSign: "positive"
    });
  });

  it("完整支持业主直收三态（到账/更正/冲减）的中文标签、色标、分组与细分筛选、详情路由及回退推导", () => {
    const optionValues = LEDGER_BUSINESS_KIND_OPTIONS.map((item) => item.value);
    expect(optionValues).toContain("owner_direct");
    expect(optionValues).toContain("owner_direct_receipt");
    expect(optionValues).toContain("owner_direct_correction");
    expect(optionValues).toContain("owner_direct_reversal");

    const receiptEntry = makeEntry({
      id: "reg:od-1",
      entrySource: "owner_direct_receipt",
      kind: "owner_direct_receipt",
      businessKind: "owner_direct_receipt",
      businessKindLabel: "",
      direction: "inflow",
      changeYuan: "+120000.0000",
      originalAmountYuan: "120000.0000",
      projectId: "proj-self-1",
      detailPath: null,
      detailActionLabel: null,
      sequenceOrder: 10
    });
    const correctionEntry = makeEntry({
      id: "reg:od-2",
      entrySource: "owner_direct_receipt",
      kind: "owner_direct_correction",
      businessKind: "owner_direct_correction",
      businessKindLabel: "owner_direct_correction",
      direction: "inflow",
      changeYuan: "+5000.0000",
      originalAmountYuan: "5000.0000",
      projectId: "proj-self-1",
      detailPath: null,
      detailActionLabel: null,
      sequenceOrder: 11
    });
    const reversalEntry = makeEntry({
      id: "reg:od-3",
      entrySource: "owner_direct_receipt",
      kind: "owner_direct_reversal",
      businessKind: "owner_direct_reversal",
      businessKindLabel: "业主直接收款冲减",
      direction: "outflow",
      changeYuan: "-20000.0000",
      originalAmountYuan: "20000.0000",
      projectId: "proj-self-1",
      detailPath: null,
      detailActionLabel: null,
      sequenceOrder: 12
    });
    const histReversalEntry = makeEntry({
      id: "od:hist-rev-1",
      entrySource: "owner_direct_receipt",
      kind: "owner_direct_reversal",
      businessKind: "owner_direct_reversal",
      businessKindLabel: "业主直接收款冲减",
      affectsBalance: false,
      includedInOpening: true,
      direction: "none",
      changeYuan: null,
      originalAmountYuan: "8000.0000",
      balanceAfterYuan: null,
      projectId: "proj-self-1",
      detailPath: null,
      detailActionLabel: null,
      sequenceOrder: 13
    });
    const otherEntry = makeEntry({
      id: "reg:other-1",
      businessKind: "expense_reimbursement",
      sequenceOrder: 14
    });

    expect(resolveLedgerBusinessKindLabel(receiptEntry)).toBe("业主直接工程款到账");
    expect(resolveLedgerBusinessKindLabel(correctionEntry)).toBe("业主直接收款更正");
    expect(resolveLedgerBusinessKindLabel(reversalEntry)).toBe("业主直接收款冲减");

    expect(resolveLedgerKindTagTheme(receiptEntry)).toBe("success");
    expect(resolveLedgerKindTagTheme(correctionEntry)).toBe("warning");
    expect(resolveLedgerKindTagTheme(reversalEntry)).toBe("danger");

    expect(resolveLedgerDetailPath(receiptEntry)).toBe("/项目经营?projectId=proj-self-1&tab=operations");
    expect(resolveLedgerDetailActionLabel(receiptEntry)).toBe("查看项目收款");
    expect(resolveLedgerDetailPath(reversalEntry)).toBe("/项目经营?projectId=proj-self-1&tab=operations");
    expect(resolveLedgerDetailActionLabel(reversalEntry)).toBe("查看项目收款");

    expect(isLedgerReceiptEntry(receiptEntry)).toBe(true);
    expect(isLedgerReceiptEntry(correctionEntry)).toBe(true);
    expect(isLedgerReceiptEntry(reversalEntry)).toBe(false);
    expect(isLedgerReceiptEntry(histReversalEntry)).toBe(false);

    const allEntries = [receiptEntry, correctionEntry, reversalEntry, histReversalEntry, otherEntry];
    const groupDefault = filterLedgerEntries(allEntries, {
      scopeKey: "public_cash",
      dateFrom: "",
      dateTo: "",
      direction: "",
      businessKindGroup: "owner_direct",
      keyword: "",
      includeNonEffective: false,
      includeOpeningIncluded: false
    });
    expect(groupDefault.map((row) => row.id)).toEqual(["reg:od-3", "reg:od-2", "reg:od-1"]);

    const reversalWithHist = filterLedgerEntries(allEntries, {
      scopeKey: "public_cash",
      dateFrom: "",
      dateTo: "",
      direction: "",
      businessKindGroup: "owner_direct_reversal",
      keyword: "",
      includeNonEffective: false,
      includeOpeningIncluded: true
    });
    expect(reversalWithHist.map((row) => row.id).sort()).toEqual(["od:hist-rev-1", "reg:od-3"]);

    const legacyCollected = collectAccountLedgerEntries(
      [
        {
          scopeKey: "company:gc-1",
          name: "我方总包公司",
          kind: "company",
          active: true,
          companyEntityId: "gc-1",
          balanceYuan: "105000.0000",
          currentRegistrationId: "r-3",
          asOfDate: "2026-12-16",
          custodianLabel: "出纳",
          sources: [],
          projectBalances: [],
          canRegisterBalance: true,
          canRegisterOpening: true,
          canRequestCorrection: true,
          canReview: true,
          history: [
            {
              id: "r-1",
              approvalInstanceId: null,
              version: 1,
              kind: "opening",
              status: "confirmed",
              previousRegistrationId: null,
              balanceYuan: "0.0000",
              asOfDate: "2026-12-01",
              evidenceReference: "期初",
              reconciliationNote: "",
              reason: "期初",
              reviewNote: null,
              sources: []
            },
            {
              id: "r-2",
              approvalInstanceId: null,
              version: 2,
              kind: "owner_direct_receipt",
              status: "confirmed",
              previousRegistrationId: "r-1",
              balanceYuan: "120000.0000",
              asOfDate: "2026-12-10",
              evidenceReference: "回单1",
              reconciliationNote: "",
              reason: "业主进度款",
              reviewNote: null,
              sources: []
            },
            {
              id: "r-3",
              approvalInstanceId: null,
              version: 3,
              kind: "owner_direct_reversal",
              status: "confirmed",
              previousRegistrationId: "r-2",
              balanceYuan: "105000.0000",
              asOfDate: "2026-12-11",
              evidenceReference: "冲减1",
              reconciliationNote: "",
              reason: "冲减错误收款",
              reviewNote: null,
              sources: []
            }
          ]
        }
      ],
      [{ id: "proj-self-1", name: "自营示范项目" }]
    );
    expect(legacyCollected.map((row) => row.businessKind)).toEqual([
      "opening",
      "owner_direct_receipt",
      "owner_direct_reversal"
    ]);
    expect(legacyCollected[1]?.businessKindLabel).toBe("业主直接工程款到账");
    expect(legacyCollected[2]?.businessKindLabel).toBe("业主直接收款冲减");
  });

  it("原有效登记类型与状态标签统一映射中文并安全兜底未知英文枚举", () => {
    expect(formatFundRegistrationKindLabel("bank_fee")).toBe("银行手续费");
    expect(formatFundRegistrationKindLabel("outbound_loan_disbursement")).toBe("对外出借放款");
    expect(formatFundRegistrationKindLabel("outbound_loan_repayment_reversal")).toBe("对外出借收回本金冲销");
    expect(formatFundRegistrationKindLabel("principal_repayment_backfill")).toBe("已归还本金补录");
    expect(formatFundRegistrationKindLabel("unknown_kind_token")).toBe("资金变动登记");
    expect(formatFundRegistrationStatusLabel("confirmed")).toBe("已核对登记");
    expect(formatFundRegistrationStatusLabel("pending_review")).toBe("待财务主管复核");
    expect(formatFundRegistrationStatusLabel("unknown_status_token")).toBe("状态待核对");
  });

  it("完整支持待补合同暂付款（实付/退款）筛选项、标签映射、回退推导与收款判定", () => {
    const optionValues = LEDGER_BUSINESS_KIND_OPTIONS.map((item) => item.value);
    expect(optionValues).toContain("temporary_contract_advance");
    expect(optionValues).toContain("temporary_contract_advance_payment");
    expect(optionValues).toContain("temporary_contract_advance_refund");

    expect(formatFundRegistrationKindLabel("temporary_contract_advance_payment")).toBe("待补合同暂付款实付");
    expect(formatFundRegistrationKindLabel("temporary_contract_advance_refund")).toBe("待补合同暂付款退款");

    const payEntry = makeEntry({
      id: "reg:tca-pay",
      scopeKey: "company:co-1",
      kind: "temporary_contract_advance_payment",
      businessKind: "temporary_contract_advance_payment" as unknown as FundAccountLedgerEntry["businessKind"],
      businessKindLabel: "",
      direction: "outflow",
      changeYuan: "-50000.0000",
      originalAmountYuan: "50000.0000",
      sequenceOrder: 20
    });
    const refundEntry = makeEntry({
      id: "reg:tca-ref",
      scopeKey: "company:co-1",
      kind: "temporary_contract_advance_refund",
      businessKind: "temporary_contract_advance_refund" as unknown as FundAccountLedgerEntry["businessKind"],
      businessKindLabel: "temporary_contract_advance_refund",
      direction: "inflow",
      changeYuan: "+15000.0000",
      originalAmountYuan: "15000.0000",
      sequenceOrder: 21
    });
    const otherEntry = makeEntry({
      id: "reg:other",
      scopeKey: "company:co-1",
      kind: "contract_payment",
      businessKind: "contract_payment",
      direction: "outflow",
      changeYuan: "-10000.0000",
      sequenceOrder: 22
    });

    expect(resolveLedgerBusinessKindLabel(payEntry)).toBe("待补合同暂付款实付");
    expect(resolveLedgerBusinessKindLabel(refundEntry)).toBe("待补合同暂付款退款");
    expect(isLedgerReceiptEntry({ direction: "none", businessKind: refundEntry.businessKind, entrySource: "registration" })).toBe(true);
    expect(isLedgerReceiptEntry({ direction: "outflow", businessKind: payEntry.businessKind, entrySource: "registration" })).toBe(false);

    const groupFiltered = filterLedgerEntries([payEntry, refundEntry, otherEntry], {
      scopeKey: "company:co-1",
      dateFrom: "",
      dateTo: "",
      direction: "",
      businessKindGroup: "temporary_contract_advance",
      keyword: "",
      includeNonEffective: false,
      includeOpeningIncluded: false
    });
    expect(groupFiltered.map((row) => row.id)).toEqual(["reg:tca-ref", "reg:tca-pay"]);

    const refundOnly = filterLedgerEntries([payEntry, refundEntry, otherEntry], {
      scopeKey: "company:co-1",
      dateFrom: "",
      dateTo: "",
      direction: "",
      businessKindGroup: "temporary_contract_advance_refund",
      keyword: "",
      includeNonEffective: false,
      includeOpeningIncluded: false
    });
    expect(refundOnly.map((row) => row.id)).toEqual(["reg:tca-ref"]);

    const legacyCollected = collectAccountLedgerEntries(
      [
        {
          scopeKey: "company:co-1",
          name: "甲公司",
          kind: "company",
          active: true,
          companyEntityId: "co-1",
          balanceYuan: "65000.0000",
          currentRegistrationId: "r-tca-2",
          asOfDate: "2026-12-12",
          custodianLabel: "出纳",
          sources: [],
          projectBalances: [],
          canRegisterBalance: true,
          canRegisterOpening: true,
          canRequestCorrection: true,
          canReview: true,
          history: [
            {
              id: "r-tca-0",
              approvalInstanceId: null,
              version: 1,
              kind: "opening",
              status: "confirmed",
              previousRegistrationId: null,
              balanceYuan: "100000.0000",
              asOfDate: "2026-12-01",
              evidenceReference: "",
              reconciliationNote: "",
              reason: "期初",
              reviewNote: null,
              sources: []
            },
            {
              id: "r-tca-1",
              approvalInstanceId: null,
              version: 2,
              kind: "temporary_contract_advance_payment" as never,
              status: "confirmed",
              previousRegistrationId: "r-tca-0",
              balanceYuan: "50000.0000",
              asOfDate: "2026-12-10",
              evidenceReference: "ZFK-1",
              reconciliationNote: "",
              reason: "急付暂付款",
              reviewNote: null,
              sources: []
            },
            {
              id: "r-tca-2",
              approvalInstanceId: null,
              version: 3,
              kind: "temporary_contract_advance_refund" as never,
              status: "confirmed",
              previousRegistrationId: "r-tca-1",
              balanceYuan: "65000.0000",
              asOfDate: "2026-12-12",
              evidenceReference: "ZFK-1-TK",
              reconciliationNote: "",
              reason: "暂付款退款",
              reviewNote: null,
              sources: []
            }
          ]
        }
      ],
      []
    );
    expect(legacyCollected.map((row) => row.businessKind)).toEqual([
      "opening",
      "temporary_contract_advance_payment",
      "temporary_contract_advance_refund"
    ]);
    expect(legacyCollected[1]?.businessKindLabel).toBe("待补合同暂付款实付");
    expect(legacyCollected[2]?.businessKindLabel).toBe("待补合同暂付款退款");
  });

  it("summarizeFundAccountsPool 与 buildFundAccountsPoolMetricItems 精确按大整数汇总集团已确认总余额、活跃账户数与待处理项", () => {
    const accounts = [
      {
        scopeKey: "public_cash",
        name: "公共现金",
        kind: "public_cash" as const,
        companyEntityId: null,
        active: true,
        custodianLabel: "出纳",
        currentRegistrationId: "reg-1",
        balanceYuan: "10000.1250",
        asOfDate: "2026-12-20",
        canRegisterBalance: true,
        canRegisterOpening: false,
        canRequestCorrection: true,
        canReview: true,
        sources: [],
        projectBalances: [],
        history: [],
        heldTransferAmountYuan: "3000.00",
        unallocatedPaymentAmountYuan: "2500.50"
      },
      {
        scopeKey: "company:co-1",
        name: "建工总公司基本户",
        kind: "company" as const,
        companyEntityId: "co-1",
        active: true,
        custodianLabel: "出纳",
        currentRegistrationId: "reg-2",
        balanceYuan: "250000.3750",
        asOfDate: "2026-12-20",
        canRegisterBalance: true,
        canRegisterOpening: false,
        canRequestCorrection: true,
        canReview: true,
        sources: [],
        projectBalances: [],
        history: []
      },
      {
        scopeKey: "company:co-2",
        name: "新开分公司专户",
        kind: "company" as const,
        companyEntityId: "co-2",
        active: true,
        custodianLabel: "出纳",
        currentRegistrationId: null,
        balanceYuan: null,
        asOfDate: null,
        canRegisterBalance: true,
        canRegisterOpening: true,
        canRequestCorrection: false,
        canReview: false,
        sources: [],
        projectBalances: [],
        history: []
      },
      {
        scopeKey: "company:co-old",
        name: "已停用旧户",
        kind: "company" as const,
        companyEntityId: "co-old",
        active: false,
        custodianLabel: "出纳",
        currentRegistrationId: "reg-old",
        balanceYuan: "5000.0000",
        asOfDate: "2025-12-31",
        canRegisterBalance: false,
        canRegisterOpening: false,
        canRequestCorrection: false,
        canReview: false,
        sources: [],
        projectBalances: [],
        history: []
      },
      {
        scopeKey: "company:co-old-empty",
        name: "已停用未开户旧公司",
        kind: "company" as const,
        companyEntityId: "co-old-empty",
        active: false,
        custodianLabel: "出纳",
        currentRegistrationId: null,
        balanceYuan: null,
        asOfDate: null,
        canRegisterBalance: false,
        canRegisterOpening: false,
        canRequestCorrection: false,
        canReview: false,
        sources: [],
        projectBalances: [],
        history: []
      }
    ];

    const summary = summarizeFundAccountsPool(accounts, { pending: 3, returned: 1 });
    expect(summary).toEqual({
      totalAccountCount: 4,
      activeAccountCount: 3,
      verifiedAccountCount: 3,
      unverifiedAccountCount: 1,
      inactiveWithBalanceCount: 1,
      publicCashCount: 1,
      publicCashVerifiedCount: 1,
      companyCount: 3,
      companyVerifiedCount: 2,
      confirmedTotalYuan: "265000.5000",
      publicCashTotalYuan: "10000.1250",
      companyTotalYuan: "255000.3750",
      heldTransferTotalYuan: "3000.0000",
      unallocatedPaymentTotalYuan: "2500.5000",
      pendingCount: 3,
      returnedCount: 1,
      totalTodoCount: 4
    });

    const metrics = buildFundAccountsPoolMetricItems(accounts, { pending: 3, returned: 1 });
    expect(metrics).toHaveLength(4);
    expect(metrics[0]).toMatchObject({ label: "集团已确认总余额", value: "¥265,000.50", isHero: true });
    expect(metrics[0]?.meta).toContain("公司账户 ¥255,000.3750");
    expect(metrics[0]?.meta).toContain("公共现金 ¥10,000.1250");
    expect(metrics[0]?.warningHint).toContain("1 个账户余额待核对");
    expect(metrics[0]?.warningHint).toContain("含 1 个已停用账户残留余额");
    expect(metrics[1]).toMatchObject({ label: "活跃资金账户", value: "3 个" });
    expect(metrics[1]?.meta).toContain("共 4 个账户 · 已核对 3 个");
    expect(metrics[2]).toMatchObject({ label: "在途转款占用", value: "¥3,000.00" });
    expect(metrics[2]?.meta).toContain("已扣待分摊 ¥2,500.50");
    expect(metrics[3]).toMatchObject({ label: "待处理 / 未确认项", value: "4 项", tone: "danger" });
    expect(metrics[3]?.meta).toContain("待主管复核 3 · 已退回 1");

    // 全部活跃账户已核对 + 1 个已停用未开户账户 + 1 个已停用残留余额账户：绝不误报待核对，但明确提示停用账户残留余额
    const allActiveVerified = accounts.filter((item) => item.scopeKey !== "company:co-2");
    const verifiedSummary = summarizeFundAccountsPool(allActiveVerified, { pending: 0, returned: 0 });
    expect(verifiedSummary.totalAccountCount).toBe(3);
    expect(verifiedSummary.unverifiedAccountCount).toBe(0);
    expect(verifiedSummary.inactiveWithBalanceCount).toBe(1);
    const verifiedMetrics = buildFundAccountsPoolMetricItems(allActiveVerified, { pending: 0, returned: 0 });
    expect(verifiedMetrics[0]?.warningHint).toBeUndefined();
    expect(verifiedMetrics[0]?.hint).toContain("含 1 个已停用账户残留余额");

    // 空账户场景不造假数
    const emptyMetrics = buildFundAccountsPoolMetricItems([], { pending: 0, returned: 0 });
    expect(emptyMetrics[0]?.value).toBe("¥0.00");
    expect(emptyMetrics[1]?.value).toBe("0 个");
    expect(emptyMetrics[3]).toMatchObject({ value: "0 项", tone: "muted" });
  });
});
