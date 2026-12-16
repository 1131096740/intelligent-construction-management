import * as ExcelJS from "exceljs";
import {
  FUND_ACCOUNT_LEDGER_CALIBER_NOTE,
  FUND_ACCOUNT_LEDGER_EXPORT_COLUMNS,
  FUND_ACCOUNT_LEDGER_MONEY_FORMAT,
  buildFundAccountLedgerWorkbookBuffer,
  escapeFundLedgerCellText,
  filterFundAccountLedgerEntries,
  formatFundAccountLedgerExportFileName,
  summarizeFundAccountLedgerEntries,
  type FundAccountLedgerExportEntry
} from "./fund-account-ledger-excel";
import { FundAccountLedgerExcelService } from "./fund-account-ledger-excel.service";

function makeEntry(overrides: Partial<FundAccountLedgerExportEntry> = {}): FundAccountLedgerExportEntry {
  return {
    id: "reg:1",
    scopeKey: "company:co-1",
    accountName: "四川建工有限公司",
    businessKind: "upward_remittance_receipt",
    businessKindLabel: "对上合同工程款到账",
    status: "confirmed",
    statusLabel: "已生效",
    affectsBalance: true,
    includedInOpening: false,
    direction: "inflow",
    changeYuan: "+125000.5000",
    originalAmountYuan: "125000.5000",
    balanceAfterYuan: "625000.5000",
    occurredDate: "2026-12-14",
    recordedAt: "2026-12-14T03:30:00.000Z",
    sequenceOrder: 2,
    businessCode: "SK-2026-001",
    projectName: "成都高新示范工程",
    summary: "对上合同工程款到账 · 工程施工总承包合同",
    payerName: "四川兴盛建筑劳务有限公司",
    payeeName: "四川建工有限公司",
    reason: "一期工程进度款转我方",
    evidenceReference: "网银回单-20261214-01",
    actorName: "张出纳",
    confirmedByName: "张出纳",
    ...overrides
  };
}

function headerIndex(header: string): number {
  const index = FUND_ACCOUNT_LEDGER_EXPORT_COLUMNS.findIndex((col) => col.header === header);
  if (index < 0) throw new Error(`Unknown header ${header}`);
  return index + 1;
}

describe("fund-account-ledger-excel foundation", () => {
  it("escapes OWASP formula injection prefixes (=, +, -, @, tab, CR) including leading whitespace and full-width spaces", () => {
    expect(escapeFundLedgerCellText("=HYPERLINK(\"http://evil.example\")")).toBe("'=HYPERLINK(\"http://evil.example\")");
    expect(escapeFundLedgerCellText("+CMD|' /C calc'!A0")).toBe("'+CMD|' /C calc'!A0");
    expect(escapeFundLedgerCellText("-2+3+cmd")).toBe("'-2+3+cmd");
    expect(escapeFundLedgerCellText("@SUM(1+1)")).toBe("'@SUM(1+1)");
    expect(escapeFundLedgerCellText("\tcmd")).toBe("'\tcmd");
    expect(escapeFundLedgerCellText("\rcmd")).toBe("'\rcmd");
    expect(escapeFundLedgerCellText("  \t=1+1")).toBe("'  \t=1+1");
    expect(escapeFundLedgerCellText("\u00a0=1+1")).toBe("'\u00a0=1+1");
    expect(escapeFundLedgerCellText("\u3000+SUM(A1)")).toBe("'\u3000+SUM(A1)");
    expect(escapeFundLedgerCellText("\u200b@cmd")).toBe("'\u200b@cmd");
    expect(escapeFundLedgerCellText("\x00-1+1")).toBe("'\x00-1+1");
    expect(escapeFundLedgerCellText("  正常中文备注")).toBe("  正常中文备注");
    expect(escapeFundLedgerCellText("")).toBe("");
  });

  it("writes standard Excel (.xlsx) with frozen header, auto column widths, numeric #,##0.00 currency cells, and escaped text", async () => {
    const entries: FundAccountLedgerExportEntry[] = [
      makeEntry({
        id: "reg:opening",
        businessKind: "opening",
        businessKindLabel: "期初余额登记",
        direction: "baseline",
        changeYuan: null,
        originalAmountYuan: null,
        balanceAfterYuan: "500000.0000",
        occurredDate: "2026-12-01",
        sequenceOrder: 1,
        businessCode: null,
        projectName: null,
        summary: "期初余额登记",
        payerName: "—",
        reason: "启用期初余额"
      }),
      makeEntry({
        id: "reg:upward-in",
        businessKind: "upward_remittance_receipt",
        businessKindLabel: "对上合同工程款到账",
        direction: "inflow",
        changeYuan: "+125000.5000",
        originalAmountYuan: "125000.5000",
        balanceAfterYuan: "625000.5000",
        sequenceOrder: 2,
        payerName: "=HYPERLINK(\"http://evil.example\")",
        reason: "\t=1+1 恶意公式备注"
      }),
      makeEntry({
        id: "reg:upward-rev",
        businessKind: "upward_remittance_reversal",
        businessKindLabel: "对上合同工程款冲减",
        direction: "outflow",
        changeYuan: "-5481.2500",
        originalAmountYuan: "5481.2500",
        balanceAfterYuan: "619519.2500",
        sequenceOrder: 3,
        summary: "+CMD|' /C calc'!A0",
        reason: "\r@SUM(A1:A2)",
        evidenceReference: "-1+2 银行红冲"
      }),
      makeEntry({
        id: "hist:included-1",
        businessKind: "upward_remittance_receipt",
        businessKindLabel: "对上合同工程款到账",
        statusLabel: "已含核对余额（不重复增加）",
        affectsBalance: false,
        includedInOpening: true,
        direction: "none",
        changeYuan: null,
        originalAmountYuan: "88888.8800",
        balanceAfterYuan: null,
        occurredDate: "2026-11-20",
        sequenceOrder: 4,
        summary: "核对日前已含期初工程款"
      }),
      makeEntry({
        id: "reg:pending-1",
        businessKind: "correction",
        businessKindLabel: "余额核对更正",
        status: "pending_review",
        statusLabel: "待财务主管复核",
        affectsBalance: false,
        includedInOpening: false,
        direction: "none",
        changeYuan: null,
        originalAmountYuan: "700000.0000",
        balanceAfterYuan: "700000.0000",
        sequenceOrder: 5,
        summary: "余额核对更正（待复核）"
      })
    ];

    const built = await buildFundAccountLedgerWorkbookBuffer({ entries });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(built.buffer as unknown as ExcelJS.Buffer);

    const sheet = workbook.getWorksheet("资金业务明细账")!;
    expect(sheet).toBeDefined();
    expect(sheet.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });
    expect(sheet.autoFilter).toBeDefined();
    expect(sheet.pageSetup).toMatchObject({
      orientation: "landscape",
      fitToPage: true,
      fitToWidth: 1,
      printTitlesRow: "1:1"
    });

    const headers = (sheet.getRow(1).values as unknown[]).slice(1);
    expect(headers).toEqual(FUND_ACCOUNT_LEDGER_EXPORT_COLUMNS.map((c) => c.header));

    // Verify auto-calculated column widths cover content cleanly
    const summaryColWidth = sheet.getColumn(headerIndex("业务摘要")).width ?? 0;
    const dateColWidth = sheet.getColumn(headerIndex("业务日期")).width ?? 0;
    expect(summaryColWidth).toBeGreaterThanOrEqual(24);
    expect(dateColWidth).toBeGreaterThanOrEqual(12);

    const origCol = headerIndex("原单金额（元）");
    const changeCol = headerIndex("本次变动金额（元）");
    const balanceCol = headerIndex("变动后余额（元）");

    // Row 2: opening baseline -> change is null, balance is real number 500000
    expect(sheet.getRow(2).getCell(origCol).value).toBeNull();
    expect(sheet.getRow(2).getCell(changeCol).value).toBeNull();
    expect(sheet.getRow(2).getCell(balanceCol).value).toBe(500000);
    expect(sheet.getRow(2).getCell(balanceCol).numFmt).toBe(FUND_ACCOUNT_LEDGER_MONEY_FORMAT);

    // Row 3: upward_remittance_receipt -> real positive numeric #,##0.00 + escaped text cells
    expect(sheet.getRow(3).getCell(origCol).value).toBe(125000.5);
    expect(sheet.getRow(3).getCell(origCol).numFmt).toBe(FUND_ACCOUNT_LEDGER_MONEY_FORMAT);
    expect(sheet.getRow(3).getCell(changeCol).value).toBe(125000.5);
    expect(sheet.getRow(3).getCell(changeCol).numFmt).toBe(FUND_ACCOUNT_LEDGER_MONEY_FORMAT);
    expect(sheet.getRow(3).getCell(balanceCol).value).toBe(625000.5);
    expect(sheet.getRow(3).getCell(headerIndex("付款方")).value).toBe("'=HYPERLINK(\"http://evil.example\")");
    expect(sheet.getRow(3).getCell(headerIndex("付款/变动原因")).value).toBe("'\t=1+1 恶意公式备注");

    // Row 4: upward_remittance_reversal -> negative real numeric cell (never stringified), escaped summary/reason/evidence
    expect(sheet.getRow(4).getCell(changeCol).value).toBe(-5481.25);
    expect(sheet.getRow(4).getCell(changeCol).numFmt).toBe(FUND_ACCOUNT_LEDGER_MONEY_FORMAT);
    expect(sheet.getRow(4).getCell(headerIndex("业务摘要")).value).toBe("'+CMD|' /C calc'!A0");
    expect(sheet.getRow(4).getCell(headerIndex("付款/变动原因")).value).toBe("'\n@SUM(A1:A2)");
    expect(sheet.getRow(4).getCell(headerIndex("核对依据")).value).toBe("'-1+2 银行红冲");

    // Row 5: included_in_opening -> originalAmountYuan is numeric 88888.88, changeYuan is numeric 0, balanceAfterYuan is null
    expect(sheet.getRow(5).getCell(headerIndex("口径（实时动余额 / 已含期初）")).value).toBe("已含期初（不动余额）");
    expect(sheet.getRow(5).getCell(origCol).value).toBe(88888.88);
    expect(sheet.getRow(5).getCell(origCol).numFmt).toBe(FUND_ACCOUNT_LEDGER_MONEY_FORMAT);
    expect(sheet.getRow(5).getCell(changeCol).value).toBe(0);
    expect(sheet.getRow(5).getCell(changeCol).numFmt).toBe(FUND_ACCOUNT_LEDGER_MONEY_FORMAT);
    expect(sheet.getRow(5).getCell(balanceCol).value).toBeNull();

    // Row 6: pending_review -> change is null, balanceAfter is null
    expect(sheet.getRow(6).getCell(changeCol).value).toBeNull();
    expect(sheet.getRow(6).getCell(balanceCol).value).toBeNull();

    // Footer rows (rows 7, 8, 9, 10): only row 3 (+125000.5) & row 4 (-5481.25) are included in period subtotals!
    expect(sheet.getRow(7).getCell(1).value).toBe("期间收入小计（仅实时动余额业务，共 2 笔）");
    expect(sheet.getRow(7).getCell(changeCol).value).toBe(125000.5);
    expect(sheet.getRow(7).getCell(changeCol).numFmt).toBe(FUND_ACCOUNT_LEDGER_MONEY_FORMAT);

    expect(sheet.getRow(8).getCell(1).value).toBe("期间支出小计（仅实时动余额业务）");
    expect(sheet.getRow(8).getCell(changeCol).value).toBe(-5481.25);
    expect(sheet.getRow(8).getCell(changeCol).numFmt).toBe(FUND_ACCOUNT_LEDGER_MONEY_FORMAT);

    expect(sheet.getRow(9).getCell(1).value).toBe("期间净变动（仅实时动余额业务）");
    expect(sheet.getRow(9).getCell(changeCol).value).toBe(119519.25);
    expect(sheet.getRow(9).getCell(changeCol).numFmt).toBe(FUND_ACCOUNT_LEDGER_MONEY_FORMAT);

    expect(sheet.getRow(10).getCell(1).value).toBe(FUND_ACCOUNT_LEDGER_CALIBER_NOTE);
    expect(built.exportedRows).toBe(5);
    expect(built.summary).toEqual({
      totalCount: 5,
      businessCount: 2,
      inflowYuan: "125000.5000",
      outflowYuan: "5481.2500",
      netYuan: "+119519.2500",
      netSign: "positive"
    });
  });

  it("filters and summarizes ledger entries identically to UI rules and excludes non-effective/included_in_opening by default", () => {
    const entries: FundAccountLedgerExportEntry[] = [
      makeEntry({
        id: "reg:1",
        scopeKey: "company:co-1",
        businessKind: "upward_remittance_receipt",
        occurredDate: "2026-12-10",
        sequenceOrder: 1,
        changeYuan: "+50000.0000",
        summary: "一期转我方"
      }),
      makeEntry({
        id: "reg:2",
        scopeKey: "company:co-1",
        businessKind: "upward_remittance_correction",
        businessKindLabel: "对上合同工程款更正",
        occurredDate: "2026-12-12",
        sequenceOrder: 2,
        direction: "outflow",
        changeYuan: "-2000.0000",
        summary: "同公司更正金额（差额 -2000.00 元）"
      }),
      makeEntry({
        id: "hist:1",
        scopeKey: "company:co-1",
        businessKind: "upward_remittance_receipt",
        affectsBalance: false,
        includedInOpening: true,
        direction: "none",
        changeYuan: null,
        originalAmountYuan: "30000.0000",
        occurredDate: "2026-11-01",
        sequenceOrder: 3
      }),
      makeEntry({
        id: "reg:other",
        scopeKey: "company:co-2",
        businessKind: "expense_reimbursement",
        businessKindLabel: "费用报销",
        direction: "outflow",
        changeYuan: "-100.0000",
        occurredDate: "2026-12-12",
        sequenceOrder: 1
      })
    ];

    const defaultFiltered = filterFundAccountLedgerEntries(entries, {
      scopeKey: "company:co-1",
      businessKindGroup: "upward_remittance"
    });
    expect(defaultFiltered.map((e) => e.id)).toEqual(["reg:2", "reg:1"]);
    expect(summarizeFundAccountLedgerEntries(defaultFiltered)).toEqual({
      totalCount: 2,
      businessCount: 2,
      inflowYuan: "50000.0000",
      outflowYuan: "2000.0000",
      netYuan: "+48000.0000",
      netSign: "positive"
    });

    const withOpening = filterFundAccountLedgerEntries(entries, {
      scopeKey: "company:co-1",
      businessKindGroup: "upward_remittance",
      includeOpeningIncluded: true
    });
    expect(withOpening.map((e) => e.id)).toEqual(["hist:1", "reg:2", "reg:1"]);
    // Summary remains unchanged when included_in_opening is visible
    expect(summarizeFundAccountLedgerEntries(withOpening).inflowYuan).toBe("50000.0000");
  });

  it("FundAccountLedgerExcelService builds watermarked workbooks, sanitizes filenames, and records audit + DLP monitor", async () => {
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const prisma = {};
    const downloadAnomalyMonitor = {
      recordDownloadAndInspect: jest.fn().mockResolvedValue({
        alerted: false,
        suppressedByCooldown: false,
        windowFileCount: 1,
        windowTotalBytes: 4096,
        channelsNotified: []
      })
    };

    const service = new FundAccountLedgerExcelService(
      prisma as never,
      audit as never,
      downloadAnomalyMonitor as never
    );

    const result = await service.exportLedger({
      entries: [makeEntry()],
      filters: { scopeKey: "company:co-1", businessKindGroup: "upward_remittance" },
      actorUserId: "user-acc-1",
      accountLabel: "甲/乙公司",
      watermarkActor: { name: "李会计", phone: "13912345678" },
      now: new Date("2026-12-14T08:00:00.000Z")
    });

    expect(result.fileName).toBe("甲-乙公司-业务明细账-2026-12-14.xlsx");
    expect(formatFundAccountLedgerExportFileName(undefined, new Date("2026-12-14T08:00:00.000Z")))
      .toBe("全部资金账户-业务明细账-2026-12-14.xlsx");

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(result.buffer as unknown as ExcelJS.Buffer);
    expect(workbook.description).toContain("李会计");
    expect(workbook.description).toContain("尾号5678");
    expect(workbook.getWorksheet("资金业务明细账")?.getRow(2).getCell(headerIndex("业务单号")).value).toBe("SK-2026-001");

    expect(audit.record).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({
        actorUserId: "user-acc-1",
        action: "fund_account.ledger.export",
        businessType: "fund_account_ledger",
        metadata: expect.objectContaining({
          scopeKey: "company:co-1",
          exportedRows: 1
        })
      })
    );
    expect(downloadAnomalyMonitor.recordDownloadAndInspect).toHaveBeenCalledWith({
      actorUserId: "user-acc-1",
      fileCount: 1,
      totalBytes: result.buffer.length,
      source: "ledger_export",
      targetLabel: "甲/乙公司业务明细账（1 行）"
    });
  });

  it("refuses to exportLedger without an audit service instead of silently dropping audit trail", async () => {
    const service = new FundAccountLedgerExcelService();
    await expect(
      service.exportLedger({
        entries: [makeEntry()],
        actorUserId: "user-1"
      })
    ).rejects.toThrow("资金账户明细账导出审计服务暂不可用");
  });

  it("filters, escapes third-party payee cells, and computes period subtotals for principal_repayment_backfill without included_in_opening leakage", async () => {
    const entries: FundAccountLedgerExportEntry[] = [
      makeEntry({
        id: "reg:bf-post",
        businessKind: "principal_repayment_backfill",
        businessKindLabel: "已归还本金补录",
        affectsBalance: true,
        includedInOpening: false,
        direction: "outflow",
        changeYuan: "-5000.0000",
        originalAmountYuan: "5000.0000",
        balanceAfterYuan: "45000.0000",
        occurredDate: "2026-12-12",
        sequenceOrder: 2,
        businessCode: "HKBL-20261212-001",
        projectName: "按出资方滚动冲抵",
        summary: "已归还本金补录 · 冲抵出资方：张总 · 实际收款方：=CMD(1)（原出资方指定代收）",
        payerName: "四川建工有限公司",
        payeeName: "=CMD(1)（原出资方指定代收）",
        reason: "+代收依据：微信书面委托",
        evidenceReference: "网银回单-01"
      }),
      makeEntry({
        id: "reg:bf-rev",
        businessKind: "principal_repayment_backfill_reversal",
        businessKindLabel: "已归还本金补录冲销",
        affectsBalance: true,
        includedInOpening: false,
        direction: "inflow",
        changeYuan: "+1500.0000",
        originalAmountYuan: "1500.0000",
        balanceAfterYuan: "46500.0000",
        occurredDate: "2026-12-13",
        sequenceOrder: 3,
        businessCode: "HKBL-20261213-002",
        projectName: "按出资方滚动冲抵",
        summary: "冲销作废 · 已归还本金补录 · 冲抵出资方：张总",
        payerName: "张总",
        payeeName: "四川建工有限公司",
        reason: "冲销重录",
        evidenceReference: "网银回单-02"
      }),
      makeEntry({
        id: "principal-backfill:hist-1",
        businessKind: "principal_repayment_backfill",
        businessKindLabel: "已归还本金补录",
        statusLabel: "已含核对余额（不重复扣减）",
        affectsBalance: false,
        includedInOpening: true,
        direction: "none",
        changeYuan: null,
        originalAmountYuan: "9000.0000",
        balanceAfterYuan: null,
        occurredDate: "2026-11-20",
        sequenceOrder: 4,
        businessCode: "HKBL-20261120-003",
        projectName: "按出资方滚动冲抵",
        summary: "历史已归还本金（不动余额） · 冲抵出资方：李总",
        payerName: "四川建工有限公司",
        payeeName: "李总",
        reason: "接管前归还"
      })
    ];

    const defaultFiltered = filterFundAccountLedgerEntries(entries, {
      scopeKey: "company:co-1",
      businessKindGroup: "principal_repayment_backfill"
    });
    expect(defaultFiltered.map((e) => e.id)).toEqual(["reg:bf-rev", "reg:bf-post"]);
    expect(summarizeFundAccountLedgerEntries(defaultFiltered)).toEqual({
      totalCount: 2,
      businessCount: 2,
      inflowYuan: "1500.0000",
      outflowYuan: "5000.0000",
      netYuan: "-3500.0000",
      netSign: "negative"
    });

    const reversalOnly = filterFundAccountLedgerEntries(entries, {
      scopeKey: "company:co-1",
      businessKindGroup: "principal_repayment_backfill_reversal"
    });
    expect(reversalOnly.map((e) => e.id)).toEqual(["reg:bf-rev"]);

    const withOpening = filterFundAccountLedgerEntries(entries, {
      scopeKey: "company:co-1",
      businessKindGroup: "principal_repayment_backfill",
      includeOpeningIncluded: true
    });
    expect(withOpening.map((e) => e.id)).toEqual(["principal-backfill:hist-1", "reg:bf-rev", "reg:bf-post"]);
    expect(summarizeFundAccountLedgerEntries(withOpening)).toEqual({
      totalCount: 3,
      businessCount: 2,
      inflowYuan: "1500.0000",
      outflowYuan: "5000.0000",
      netYuan: "-3500.0000",
      netSign: "negative"
    });

    const built = await buildFundAccountLedgerWorkbookBuffer({ entries: withOpening });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(built.buffer as unknown as ExcelJS.Buffer);
    const sheet = workbook.getWorksheet("资金业务明细账")!;
    const changeCol = headerIndex("本次变动金额（元）");
    const origCol = headerIndex("原单金额（元）");

    expect(sheet.getRow(2).getCell(origCol).value).toBe(9000);
    expect(sheet.getRow(2).getCell(changeCol).value).toBe(0);
    expect(sheet.getRow(4).getCell(headerIndex("收款方")).value).toBe("'=CMD(1)（原出资方指定代收）");
    expect(sheet.getRow(4).getCell(headerIndex("付款/变动原因")).value).toBe("'+代收依据：微信书面委托");
    expect(sheet.getRow(4).getCell(changeCol).value).toBe(-5000);
    expect(sheet.getRow(5).getCell(changeCol).value).toBe(1500);
    expect(sheet.getRow(6).getCell(changeCol).value).toBe(-5000);
    expect(sheet.getRow(7).getCell(changeCol).value).toBe(-3500);
  });

  it("filters bank_fee / bank_fee_reversal, folds included_in_opening by default, excludes it from subtotals, and builds valid .xlsx workbook", async () => {
    const entries: FundAccountLedgerExportEntry[] = [
      makeEntry({
        id: "reg:bf-1",
        businessKind: "bank_fee",
        businessKindLabel: "银行手续费",
        affectsBalance: true,
        includedInOpening: false,
        direction: "outflow",
        changeYuan: "-15.5000",
        originalAmountYuan: "15.5000",
        balanceAfterYuan: "49984.5000",
        occurredDate: "2026-12-14",
        sequenceOrder: 2,
        businessCode: "SXF20261214-001",
        projectName: "公司日常 / 财务费用",
        summary: "银行手续费（随单·合同实付 FK-20261214-001） · SXF20261214-001",
        payerName: "四川建工有限公司",
        payeeName: "开户银行",
        reason: "=SUM(A1:A2)随单合同实付手续费",
        evidenceReference: "随单合同实付手续费 · 关联单据 FK-20261214-001"
      }),
      makeEntry({
        id: "reg:bf-2-rev",
        businessKind: "bank_fee_reversal",
        businessKindLabel: "银行手续费冲销",
        affectsBalance: true,
        includedInOpening: false,
        direction: "inflow",
        changeYuan: "+5.0000",
        originalAmountYuan: "5.0000",
        balanceAfterYuan: "49989.5000",
        occurredDate: "2026-12-14",
        sequenceOrder: 3,
        businessCode: "SXF20261214-002",
        projectName: "公司日常 / 财务费用",
        summary: "银行手续费冲销（账户管理月费） · SXF20261214-002",
        payerName: "开户银行",
        payeeName: "四川建工有限公司",
        reason: "录错冲销",
        evidenceReference: "冲销银行手续费 SXF20261214-002"
      }),
      makeEntry({
        id: "bank-fee:bf-hist",
        businessKind: "bank_fee",
        businessKindLabel: "银行手续费",
        statusLabel: "已含核对余额（不重复扣减）",
        affectsBalance: false,
        includedInOpening: true,
        direction: "none",
        changeYuan: null,
        originalAmountYuan: "120.0000",
        balanceAfterYuan: null,
        occurredDate: "2026-11-20",
        sequenceOrder: 4,
        businessCode: "SXF20261120-003",
        projectName: "公司日常 / 财务费用",
        summary: "历史银行手续费（不动余额）（网银/U盾年费） · SXF20261120-003",
        payerName: "四川建工有限公司",
        payeeName: "开户银行",
        reason: "核对日前年费补录",
        evidenceReference: "2026年网银年费回单"
      }),
      makeEntry({
        id: "reg:other-op",
        businessKind: "expense_reimbursement",
        businessKindLabel: "费用报销",
        affectsBalance: true,
        includedInOpening: false,
        direction: "outflow",
        changeYuan: "-500.0000",
        originalAmountYuan: "500.0000",
        balanceAfterYuan: "49489.5000",
        occurredDate: "2026-12-14",
        sequenceOrder: 5,
        businessCode: "BX-20261214-001",
        projectName: "公司日常"
      })
    ];

    const defaultBankFees = filterFundAccountLedgerEntries(entries, {
      scopeKey: "company:co-1",
      businessKindGroup: "bank_fee"
    });
    expect(defaultBankFees.map((e) => e.id)).toEqual(["reg:bf-2-rev", "reg:bf-1"]);
    expect(summarizeFundAccountLedgerEntries(defaultBankFees)).toEqual({
      totalCount: 2,
      businessCount: 2,
      inflowYuan: "5.0000",
      outflowYuan: "15.5000",
      netYuan: "-10.5000",
      netSign: "negative"
    });

    const reversalOnly = filterFundAccountLedgerEntries(entries, {
      scopeKey: "company:co-1",
      businessKindGroup: "bank_fee_reversal"
    });
    expect(reversalOnly.map((e) => e.id)).toEqual(["reg:bf-2-rev"]);

    const withOpening = filterFundAccountLedgerEntries(entries, {
      scopeKey: "company:co-1",
      businessKindGroup: "bank_fee",
      includeOpeningIncluded: true
    });
    expect(withOpening.map((e) => e.id)).toEqual(["bank-fee:bf-hist", "reg:bf-2-rev", "reg:bf-1"]);
    expect(summarizeFundAccountLedgerEntries(withOpening)).toEqual({
      totalCount: 3,
      businessCount: 2,
      inflowYuan: "5.0000",
      outflowYuan: "15.5000",
      netYuan: "-10.5000",
      netSign: "negative"
    });

    const built = await buildFundAccountLedgerWorkbookBuffer({ entries: withOpening });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(built.buffer as unknown as ExcelJS.Buffer);
    const sheet = workbook.getWorksheet("资金业务明细账")!;
    const changeCol = headerIndex("本次变动金额（元）");
    const origCol = headerIndex("原单金额（元）");
    const kindCol = headerIndex("业务类型");
    const projectCol = headerIndex("关联项目");

    expect(sheet.getRow(2).getCell(kindCol).value).toBe("银行手续费");
    expect(sheet.getRow(2).getCell(origCol).value).toBe(120);
    expect(sheet.getRow(2).getCell(changeCol).value).toBe(0);
    expect(sheet.getRow(2).getCell(projectCol).value).toBe("公司日常 / 财务费用");

    expect(sheet.getRow(3).getCell(kindCol).value).toBe("银行手续费冲销");
    expect(sheet.getRow(3).getCell(changeCol).value).toBe(5);

    expect(sheet.getRow(4).getCell(kindCol).value).toBe("银行手续费");
    expect(sheet.getRow(4).getCell(changeCol).value).toBe(-15.5);
    expect(sheet.getRow(4).getCell(headerIndex("付款/变动原因")).value).toBe("'=SUM(A1:A2)随单合同实付手续费");

    expect(sheet.getRow(5).getCell(changeCol).value).toBe(5);
    expect(sheet.getRow(6).getCell(changeCol).value).toBe(-15.5);
    expect(sheet.getRow(7).getCell(changeCol).value).toBe(-10.5);
  });

  it("filters, summarizes, and exports outbound_loan 4 kinds while excluding included_in_opening from period subtotals", async () => {
    const entries: FundAccountLedgerExportEntry[] = [
      makeEntry({
        id: "reg:ol-disb",
        scopeKey: "company:co-1",
        accountName: "测试甲建工",
        businessKind: "outbound_loan_disbursement",
        businessKindLabel: "对外出借放款",
        affectsBalance: true,
        includedInOpening: false,
        direction: "outflow",
        changeYuan: "-20000.0000",
        originalAmountYuan: "20000.0000",
        balanceAfterYuan: "80000.0000",
        occurredDate: "2026-12-12",
        recordedAt: "2026-12-12T04:00:00.000Z",
        sequenceOrder: 2,
        businessCode: "DWJFK-20261212-001",
        projectName: "昆明东站市政工程",
        summary: "对外出借放款 · 借款人：赵包工头 · DWJFK-20261212-001",
        payerName: "测试甲建工",
        payeeName: "赵包工头"
      }),
      makeEntry({
        id: "reg:ol-disb-rev",
        scopeKey: "company:co-1",
        accountName: "测试甲建工",
        businessKind: "outbound_loan_disbursement_reversal",
        businessKindLabel: "对外出借冲销回补",
        affectsBalance: true,
        includedInOpening: false,
        direction: "inflow",
        changeYuan: "+5000.0000",
        originalAmountYuan: "5000.0000",
        balanceAfterYuan: "85000.0000",
        occurredDate: "2026-12-13",
        recordedAt: "2026-12-13T04:00:00.000Z",
        sequenceOrder: 3,
        businessCode: "DWJBL-20261213-002",
        projectName: "公司层面出借",
        summary: "冲销作废 · 补录已出借 · 借款人：星海建材有限公司",
        payerName: "星海建材有限公司",
        payeeName: "测试甲建工"
      }),
      makeEntry({
        id: "reg:ol-repay",
        scopeKey: "company:co-1",
        accountName: "测试甲建工",
        businessKind: "outbound_loan_repayment",
        businessKindLabel: "对外出借收回本金",
        affectsBalance: true,
        includedInOpening: false,
        direction: "inflow",
        changeYuan: "+8000.0000",
        originalAmountYuan: "8000.0000",
        balanceAfterYuan: "93000.0000",
        occurredDate: "2026-12-14",
        recordedAt: "2026-12-14T04:00:00.000Z",
        sequenceOrder: 4,
        businessCode: "DWJHK-20261214-001",
        projectName: "按借款人滚动抵扣",
        summary: "对外出借收回本金 · 借款人：赵包工头 · 实际付款方：云泰建筑劳务有限公司（第三方代还） · DWJHK-20261214-001",
        payerName: "云泰建筑劳务有限公司（第三方代还）",
        payeeName: "测试甲建工"
      }),
      makeEntry({
        id: "reg:ol-repay-rev",
        scopeKey: "company:co-1",
        accountName: "测试甲建工",
        businessKind: "outbound_loan_repayment_reversal",
        businessKindLabel: "对外出借收回本金冲销",
        affectsBalance: true,
        includedInOpening: false,
        direction: "outflow",
        changeYuan: "-2000.0000",
        originalAmountYuan: "2000.0000",
        balanceAfterYuan: "91000.0000",
        occurredDate: "2026-12-14",
        recordedAt: "2026-12-14T08:00:00.000Z",
        sequenceOrder: 5,
        businessCode: "DWJHK-20261214-002",
        projectName: "按借款人滚动抵扣",
        summary: "冲销作废 · 对外出借收回本金 · 借款人：赵包工头",
        payerName: "测试甲建工",
        payeeName: "赵包工头"
      }),
      makeEntry({
        id: "outbound-loan-backfill:ol-hist",
        scopeKey: "company:co-1",
        accountName: "测试甲建工",
        businessKind: "outbound_loan_disbursement",
        businessKindLabel: "对外出借放款",
        status: "confirmed",
        statusLabel: "已含核对余额（不重复扣减）",
        affectsBalance: false,
        includedInOpening: true,
        direction: "none",
        changeYuan: null,
        originalAmountYuan: "15000.0000",
        balanceAfterYuan: null,
        occurredDate: "2026-11-20",
        recordedAt: "2026-12-15T02:00:00.000Z",
        sequenceOrder: 6,
        businessCode: "DWJBL-20261120-003",
        projectName: "昆明东站市政工程",
        summary: "历史补录已出借（不动余额） · 借款人：孙老板 · DWJBL-20261120-003",
        payerName: "测试甲建工",
        payeeName: "孙老板"
      }),
      makeEntry({
        id: "outbound-loan-repayment:olr-hist",
        scopeKey: "company:co-1",
        accountName: "测试甲建工",
        businessKind: "outbound_loan_repayment",
        businessKindLabel: "对外出借收回本金",
        status: "confirmed",
        statusLabel: "已含核对余额（不重复增加）",
        affectsBalance: false,
        includedInOpening: true,
        direction: "none",
        changeYuan: null,
        originalAmountYuan: "4500.0000",
        balanceAfterYuan: null,
        occurredDate: "2026-11-25",
        recordedAt: "2026-12-15T03:00:00.000Z",
        sequenceOrder: 7,
        businessCode: "DWJHK-20261125-002",
        projectName: "按借款人滚动抵扣",
        summary: "历史收回出借本金（不动余额） · 借款人：孙老板 · 实际付款方：孙妻个人卡（第三方代还） · DWJHK-20261125-002",
        payerName: "孙妻个人卡（第三方代还）",
        payeeName: "测试甲建工"
      })
    ];

    // 默认折叠已含期初历史记录
    const defaultFiltered = filterFundAccountLedgerEntries(entries, {
      scopeKey: "company:co-1",
      businessKindGroup: "outbound_loan"
    });
    expect(defaultFiltered.map((e) => e.id)).toEqual([
      "reg:ol-repay-rev",
      "reg:ol-repay",
      "reg:ol-disb-rev",
      "reg:ol-disb"
    ]);
    // 期间收入 = 5000 + 8000 = 13000；期间支出 = 20000 + 2000 = 22000；净变动 = -9000
    expect(summarizeFundAccountLedgerEntries(defaultFiltered)).toEqual({
      totalCount: 4,
      businessCount: 4,
      inflowYuan: "13000.0000",
      outflowYuan: "22000.0000",
      netYuan: "-9000.0000",
      netSign: "negative"
    });

    // 细分筛选
    expect(
      filterFundAccountLedgerEntries(entries, { scopeKey: "company:co-1", businessKindGroup: "outbound_loan_disbursement" }).map((e) => e.id)
    ).toEqual(["reg:ol-disb-rev", "reg:ol-disb"]);
    expect(
      filterFundAccountLedgerEntries(entries, { scopeKey: "company:co-1", businessKindGroup: "outbound_loan_repayment" }).map((e) => e.id)
    ).toEqual(["reg:ol-repay-rev", "reg:ol-repay"]);

    // 展开已含期初历史记录，期间收支小计绝不被污染
    const withOpening = filterFundAccountLedgerEntries(entries, {
      scopeKey: "company:co-1",
      businessKindGroup: "outbound_loan",
      includeOpeningIncluded: true
    });
    expect(withOpening).toHaveLength(6);
    expect(summarizeFundAccountLedgerEntries(withOpening)).toEqual({
      totalCount: 6,
      businessCount: 4,
      inflowYuan: "13000.0000",
      outflowYuan: "22000.0000",
      netYuan: "-9000.0000",
      netSign: "negative"
    });

    const built = await buildFundAccountLedgerWorkbookBuffer({ entries: withOpening });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(built.buffer as unknown as ExcelJS.Buffer);
    const sheet = workbook.getWorksheet("资金业务明细账")!;
    const summaryCol = headerIndex("业务摘要");
    const changeCol = headerIndex("本次变动金额（元）");
    const origCol = headerIndex("原单金额（元）");

    // 历史记录行：本次变动为 0，原单金额保留，摘要含第三方代还标注
    expect(sheet.getRow(2).getCell(origCol).value).toBe(4500);
    expect(sheet.getRow(2).getCell(changeCol).value).toBe(0);
    expect(String(sheet.getRow(2).getCell(summaryCol).value)).toContain("实际付款方：孙妻个人卡（第三方代还）");
    expect(sheet.getRow(3).getCell(origCol).value).toBe(15000);
    expect(sheet.getRow(3).getCell(changeCol).value).toBe(0);
    // 汇总底栏行（row 8/9/10）：收入 13000、支出 -22000、净变动 -9000
    expect(sheet.getRow(8).getCell(changeCol).value).toBe(13000);
    expect(sheet.getRow(9).getCell(changeCol).value).toBe(-22000);
    expect(sheet.getRow(10).getCell(changeCol).value).toBe(-9000);
  });

  it("supports owner_direct group & granular filters, folds included_in_opening without polluting subtotals, and exports valid .xlsx", async () => {
    const entries: FundAccountLedgerExportEntry[] = [
      makeEntry({
        id: "reg:od-in",
        businessKind: "owner_direct_receipt",
        businessKindLabel: "业主直接工程款到账",
        direction: "inflow",
        changeYuan: "+300000.0000",
        originalAmountYuan: "300000.0000",
        balanceAfterYuan: "400000.0000",
        occurredDate: "2026-12-10",
        recordedAt: "2026-12-10T02:00:00.000Z",
        sequenceOrder: 1,
        projectName: "水务局运维项目",
        summary: "业主直接工程款到账 · 市水务局 · 水务局运维项目",
        payerName: "市水务局",
        payeeName: "甲总包公司"
      }),
      makeEntry({
        id: "reg:od-corr",
        businessKind: "owner_direct_correction",
        businessKindLabel: "业主直接收款更正",
        direction: "outflow",
        changeYuan: "-20000.0000",
        originalAmountYuan: "20000.0000",
        balanceAfterYuan: "380000.0000",
        occurredDate: "2026-12-11",
        recordedAt: "2026-12-11T02:00:00.000Z",
        sequenceOrder: 2,
        projectName: "水务局运维项目",
        summary: "业主直接收款更正（差额 -20000.00 元） · 市水务局 · 水务局运维项目",
        payerName: "市水务局",
        payeeName: "甲总包公司"
      }),
      makeEntry({
        id: "reg:od-rev",
        businessKind: "owner_direct_reversal",
        businessKindLabel: "业主直接收款冲减",
        direction: "outflow",
        changeYuan: "-50000.0000",
        originalAmountYuan: "50000.0000",
        balanceAfterYuan: "330000.0000",
        occurredDate: "2026-12-12",
        recordedAt: "2026-12-12T02:00:00.000Z",
        sequenceOrder: 3,
        projectName: "水务局运维项目",
        summary: "业主直接收款冲减 · 市水务局 · 水务局运维项目",
        payerName: "甲总包公司",
        payeeName: "市水务局"
      }),
      makeEntry({
        id: "owner-direct:od-hist",
        businessKind: "owner_direct_receipt",
        businessKindLabel: "业主直接工程款到账",
        affectsBalance: false,
        includedInOpening: true,
        direction: "none",
        changeYuan: null,
        originalAmountYuan: "150000.0000",
        balanceAfterYuan: null,
        occurredDate: "2026-11-20",
        recordedAt: "2026-12-13T02:00:00.000Z",
        sequenceOrder: 4,
        projectName: "水务局运维项目",
        summary: "业主直接工程款到账 · 市水务局 · 水务局运维项目",
        payerName: "市水务局",
        payeeName: "甲总包公司"
      }),
      makeEntry({
        id: "reg:up-other",
        businessKind: "upward_remittance_receipt",
        businessKindLabel: "对上合同工程款到账",
        direction: "inflow",
        changeYuan: "+99999.0000",
        originalAmountYuan: "99999.0000",
        occurredDate: "2026-12-12",
        recordedAt: "2026-12-12T05:00:00.000Z",
        sequenceOrder: 5
      })
    ];

    const defaultFiltered = filterFundAccountLedgerEntries(entries, {
      scopeKey: "company:co-1",
      businessKindGroup: "owner_direct"
    });
    expect(defaultFiltered.map((e) => e.id)).toEqual(["reg:od-rev", "reg:od-corr", "reg:od-in"]);
    expect(summarizeFundAccountLedgerEntries(defaultFiltered)).toEqual({
      totalCount: 3,
      businessCount: 3,
      inflowYuan: "300000.0000",
      outflowYuan: "70000.0000",
      netYuan: "+230000.0000",
      netSign: "positive"
    });

    // Individual kind filter
    expect(
      filterFundAccountLedgerEntries(entries, { scopeKey: "company:co-1", businessKindGroup: "owner_direct_receipt" }).map((e) => e.id)
    ).toEqual(["reg:od-in"]);
    expect(
      filterFundAccountLedgerEntries(entries, { scopeKey: "company:co-1", businessKindGroup: "owner_direct_correction" }).map((e) => e.id)
    ).toEqual(["reg:od-corr"]);
    expect(
      filterFundAccountLedgerEntries(entries, { scopeKey: "company:co-1", businessKindGroup: "owner_direct_reversal" }).map((e) => e.id)
    ).toEqual(["reg:od-rev"]);

    // With included_in_opening visible, subtotals stay identical
    const withOpening = filterFundAccountLedgerEntries(entries, {
      scopeKey: "company:co-1",
      businessKindGroup: "owner_direct",
      includeOpeningIncluded: true
    });
    expect(withOpening.map((e) => e.id)).toEqual(["owner-direct:od-hist", "reg:od-rev", "reg:od-corr", "reg:od-in"]);
    expect(summarizeFundAccountLedgerEntries(withOpening)).toEqual({
      totalCount: 4,
      businessCount: 3,
      inflowYuan: "300000.0000",
      outflowYuan: "70000.0000",
      netYuan: "+230000.0000",
      netSign: "positive"
    });

    const built = await buildFundAccountLedgerWorkbookBuffer({ entries: withOpening });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(built.buffer as unknown as ExcelJS.Buffer);
    const sheet = workbook.getWorksheet("资金业务明细账")!;
    const changeCol = headerIndex("本次变动金额（元）");
    const origCol = headerIndex("原单金额（元）");
    const kindCol = headerIndex("业务类型");
    // Row 2 is included_in_opening: change = 0, original = 150000
    expect(sheet.getRow(2).getCell(kindCol).value).toBe("业主直接工程款到账");
    expect(sheet.getRow(2).getCell(origCol).value).toBe(150000);
    expect(sheet.getRow(2).getCell(changeCol).value).toBe(0);
    // Footer subtotals (rows 6, 7, 8)
    expect(sheet.getRow(6).getCell(changeCol).value).toBe(300000);
    expect(sheet.getRow(7).getCell(changeCol).value).toBe(-70000);
    expect(sheet.getRow(8).getCell(changeCol).value).toBe(230000);
  });
});
