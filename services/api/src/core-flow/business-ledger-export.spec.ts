import * as ExcelJS from "exceljs";
import { exportBusinessLedger, exportBusinessLedgerStream } from "./business-ledger-export";
import type { LedgerExcelColumn } from "./ledger-excel";

describe("business ledger export", () => {
  const columns: LedgerExcelColumn<Record<string, unknown>>[] = [
    { header: "编号", key: "code", required: true },
    { header: "项目", key: "project", required: true },
    { header: "相对方", key: "counterparty" },
    {
      header: "金额（元）",
      key: "amount",
      kind: "number",
      numFmt: "#,##0.0000",
      total: "sum"
    },
    { header: "发生日期", key: "occurredOn", kind: "date" }
  ];

  it("exports only the resolved columns, keeps required columns and records an audit entry", async () => {
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const result = await exportBusinessLedger({
      prisma: {} as never,
      audit: audit as never,
      actorUserId: "user-1",
      action: "payment.ledger.export",
      businessType: "payment_ledger",
      scope: "all_filtered_visible_payment_records",
      sheetName: "付款台账",
      fileNamePrefix: "付款台账",
      columns,
      rows: [
        {
          code: "FK-001",
          project: "总部综合楼",
          counterparty: "=HYPERLINK(\"http://evil.example\")",
          amount: 1234.5,
          occurredOn: "2026-11-20T01:00:00.000Z",
          hiddenTechnicalField: "must-not-export"
        }
      ],
      // 用户隐藏了项目列，但必要列必须补回；也未请求技术字段。
      columnKeys: ["code", "counterparty", "amount"],
      filters: {
        dateFrom: "2026-11-20",
        sortDirection: "desc"
      },
      visibleProjectCount: 2
    });

    expect(result.fileName).toMatch(/^付款台账-\d{8}\.xlsx$/u);
    expect(audit.record).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        actorUserId: "user-1",
        action: "payment.ledger.export",
        businessType: "payment_ledger",
        metadata: expect.objectContaining({
          exportedRows: 1,
          visibleProjectCount: 2,
          scope: "all_filtered_visible_payment_records",
          filters: expect.objectContaining({ dateFrom: "2026-11-20" }),
          exportedColumns: ["code", "project", "counterparty", "amount"]
        })
      })
    );

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(result.buffer as unknown as ExcelJS.Buffer);
    const sheet = workbook.worksheets[0];
    const headers = (sheet.getRow(1).values as unknown[]).slice(1);
    expect(headers).toEqual(["编号", "项目", "相对方", "金额（元）"]);
    expect(headers).not.toContain("hiddenTechnicalField");
    expect(sheet.getRow(2).getCell(3).value).toBe(
      "'=HYPERLINK(\"http://evil.example\")"
    );
    expect(sheet.getRow(2).getCell(4).value).toBe(1234.5);
    expect(sheet.getRow(3).getCell(4).value).toBe(1234.5);
  });

  it("refuses to export without an audit service instead of silently dropping the trail", async () => {
    await expect(
      exportBusinessLedger({
        prisma: {} as never,
        audit: undefined,
        actorUserId: "user-1",
        action: "payment.ledger.export",
        businessType: "payment_ledger",
        scope: "all_filtered_visible_payment_records",
        sheetName: "付款台账",
        fileNamePrefix: "付款台账",
        columns,
        rows: [],
        filters: { sortDirection: "desc" },
        visibleProjectCount: 0
      })
    ).rejects.toThrow("付款台账导出审计服务暂不可用");
  });

  it("notifies DownloadAnomalyMonitorService with source=ledger_export on buffered export", async () => {
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const downloadAnomalyMonitor = {
      recordDownloadAndInspect: jest.fn().mockResolvedValue({
        alerted: false,
        suppressedByCooldown: false,
        windowFileCount: 1,
        windowTotalBytes: 1000,
        channelsNotified: []
      })
    };

    const result = await exportBusinessLedger({
      prisma: {} as never,
      audit: audit as never,
      downloadAnomalyMonitor: downloadAnomalyMonitor as never,
      actorUserId: "user-1",
      action: "payment.ledger.export",
      businessType: "payment_ledger",
      scope: "all_filtered_visible_payment_records",
      sheetName: "付款台账",
      fileNamePrefix: "付款台账",
      columns,
      rows: [{ code: "FK-001", project: "总部综合楼", counterparty: "供应商", amount: 100, occurredOn: "2026-12-01" }],
      filters: { sortDirection: "desc" },
      visibleProjectCount: 1
    });

    expect(downloadAnomalyMonitor.recordDownloadAndInspect).toHaveBeenCalledWith({
      actorUserId: "user-1",
      fileCount: 1,
      totalBytes: result.buffer.length,
      source: "ledger_export",
      targetLabel: "付款台账（1 行）"
    });
  });

  it("records audit and triggers DLP before streaming begins so early client disconnect before EOF still leaves audit trail", async () => {
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const downloadAnomalyMonitor = {
      recordDownloadAndInspect: jest.fn().mockResolvedValue({
        alerted: false,
        suppressedByCooldown: false,
        windowFileCount: 1,
        windowTotalBytes: 4096,
        channelsNotified: []
      })
    };

    const rows = (async function* () {
      for (let i = 0; i < 50; i += 1) {
        yield {
          code: `FK-${i}`,
          project: "总部综合楼",
          counterparty: "供应商",
          amount: 10,
          occurredOn: "2026-12-01"
        };
      }
    })();

    const exported = await exportBusinessLedgerStream({
      prisma: {} as never,
      audit: audit as never,
      downloadAnomalyMonitor: downloadAnomalyMonitor as never,
      actorUserId: "user-1",
      action: "payment.ledger.export",
      businessType: "payment_ledger",
      scope: "all_filtered_visible_payment_records",
      sheetName: "付款台账",
      fileNamePrefix: "付款台账",
      columns,
      rows,
      rowCount: 50,
      filters: { sortDirection: "desc" },
      visibleProjectCount: 1
    });

    // Audit & DLP must already be persisted BEFORE client finishes reading or disconnects mid-stream
    expect(audit.record).toHaveBeenCalledTimes(1);
    expect(audit.record).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        actorUserId: "user-1",
        action: "payment.ledger.export",
        businessType: "payment_ledger",
        metadata: expect.objectContaining({ exportedRows: 50 })
      })
    );
    expect(downloadAnomalyMonitor.recordDownloadAndInspect).toHaveBeenCalledWith({
      actorUserId: "user-1",
      fileCount: 1,
      totalBytes: 50 * 256,
      source: "ledger_export",
      targetLabel: "付款台账（50 行）"
    });

    const rawStream = exported.file.getStream();
    rawStream.destroy();
    await exported.done.catch(() => undefined);
  });
});
