import * as ExcelJS from "exceljs";
import { SettlementImportService } from "./settlement-import.service";

const sourceSnapshot = {
  contractVersionId: "version-1",
  contractId: "contract-1",
  projectId: "project-1",
  contractAmountCents: "100000",
  summary: {
    rowCount: 2,
    exceptionCount: 0,
    contractAmountCents: "100000",
    settledAmountCents: "0",
    remainingAmountCents: "100000"
  },
  rows: [
    {
      id: "row-1",
      billId: "bill-1",
      billKey: "main",
      billName: "主清单",
      rowKey: "1",
      sortOrder: 1,
      itemCode: "A-1",
      itemName: "自动计价行",
      specification: null,
      unit: "项",
      quantity: "10",
      unitPrice: "100",
      taxRatePercent: "0",
      amountRole: "included" as const,
      pricingMode: "tax_inclusive" as const,
      calculationMode: "normal_auto" as const,
      contractAmountCents: "100000",
      settledQuantity: "0",
      previousSettledQuantity: "0",
      remainingQuantity: "10",
      settledAmountCents: "0",
      remainingAmountCents: "100000",
      provisional: false,
      settlementBasis: null,
      exception: null
    },
    {
      id: "row-2",
      billId: "bill-1",
      billKey: "main",
      billName: "主清单",
      rowKey: "2",
      sortOrder: 2,
      itemCode: "A-2",
      itemName: "未选中行",
      specification: null,
      unit: "项",
      quantity: "1",
      unitPrice: "1",
      taxRatePercent: "0",
      amountRole: "included" as const,
      pricingMode: "tax_inclusive" as const,
      calculationMode: "normal_auto" as const,
      contractAmountCents: "100",
      settledQuantity: "0",
      previousSettledQuantity: "0",
      remainingQuantity: "1",
      settledAmountCents: "0",
      remainingAmountCents: "100",
      provisional: false,
      settlementBasis: null,
      exception: null
    }
  ]
};

describe("SettlementImportService", () => {

  it("exports a Chinese template without exposing raw row ids in visible columns", async () => {
    const tx = {};
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const service = new SettlementImportService(
      prisma as never,
      { record: jest.fn() } as never,
      { sourceLines: jest.fn().mockResolvedValue(sourceSnapshot) } as never
    );

    const result = await service.exportTemplate("version-1", "user-1");
    expect(result.fileName).toBe("本期结算导入模板.xlsx");
    expect(result.fileName).not.toContain("version-1");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(result.buffer as unknown as ExcelJS.Buffer);
    const sheet = workbook.getWorksheet("本期结算明细")!;
    expect(sheet.getRow(1).values).toEqual([
      undefined,
      "清单编码/行号",
      "清单项名称",
      "是否本期结算",
      "本期数量",
      "本期金额（元）",
      "调整原因",
      "备注"
    ]);
    const visibleValues = sheet.getRow(2).values;
    expect(Array.isArray(visibleValues) ? visibleValues.slice(1, 8) : []).not.toContain("row-1");
    expect(sheet.getRow(2).getCell(1).text).toBe("A-1");
    expect(sheet.columnCount).toBe(7);
    expect(JSON.stringify(workbook.model)).not.toContain("__系统清单项标识");
  });

  it("keeps duplicate visible contract keys uniquely selectable without exposing ids", async () => {
    const sourceRows = [
      sourceSnapshot.rows[0],
      { ...sourceSnapshot.rows[0], id: "row-2", itemName: "自动计价行二" },
      { ...sourceSnapshot.rows[0], id: "row-3", itemCode: "A-1（第2项）", itemName: "自动计价行三" }
    ];
    const prisma = { $transaction: jest.fn(async (callback) => callback({})) };
    const service = new SettlementImportService(
      prisma as never,
      { record: jest.fn() } as never,
      { sourceLines: jest.fn().mockResolvedValue({ ...sourceSnapshot, rows: sourceRows }) } as never
    );

    const result = await service.exportTemplate("version-1", "user-1");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(result.buffer as unknown as ExcelJS.Buffer);
    const sheet = workbook.getWorksheet("本期结算明细")!;

    expect(sheet.getCell("A2").text).toBe("A-1");
    expect(sheet.getCell("A3").text).toBe("A-1（第2项）");
    expect(sheet.getCell("A3").text).not.toContain("row-2");
    expect(sheet.getCell("A4").text).toBe("A-1（第2项）（第2项）");
  });

  it("exports canonical results and all preview errors as separate worksheets", async () => {
    const record = {
      id: "import-1",
      projectId: "project-1",
      contractVersionId: "version-1",
      status: "preview",
      result: null,
      preview: {
        selectedCount: 1,
        settlementLines: [],
        displayRows: [{ contractBillRowId: "row-1", sourceKey: "A-1", name: "自动计价行" }],
        canonical: {
          lines: [
            {
              contractBillRowId: "row-1",
              name: "自动计价行",
              calculationMode: "normal_auto",
              quantity: "2",
              unitPrice: "100",
              amountCents: "20000",
              reason: null,
              remark: "完成"
            }
          ]
        },
        errors: [
          { row: 3, column: "本期数量", message: "数量错误" },
          { row: 4, column: "调整原因", message: "原因缺失" }
        ]
      }
    };
    const tx = {};
    const prisma = {
      settlementImport: { findUnique: jest.fn().mockResolvedValue(record) },
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const audit = { record: jest.fn() };
    const service = new SettlementImportService(
      prisma as never,
      audit as never,
      {} as never
    );

    const result = await service.exportResult("project-1", "import-1", "user-1");
    expect(result.fileName).toBe("结算导入结果.xlsx");
    expect(result.fileName).not.toContain("import-1");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(result.buffer as unknown as ExcelJS.Buffer);
    expect(workbook.getWorksheet("本期结算结果")?.getRow(2).getCell(1).text).toBe("A-1");
    expect(workbook.getWorksheet("本期结算结果")?.getRow(2).getCell(3).text).toBe("自动计价");
    expect(workbook.getWorksheet("本期结算结果")?.getRow(2).getCell(6).text).toBe("200.00");
    expect(JSON.stringify(workbook.model)).not.toContain("后台金额(分)");
    expect(workbook.getWorksheet("导入错误")?.actualRowCount).toBe(3);
    const errors = await service.exportErrors("project-1", "import-1", "user-1");
    expect(errors.fileName).toBe("结算导入错误.xlsx");
    expect(errors.fileName).not.toContain("import-1");
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: "settlement.import.result.download" })
    );
  });

  it("permanently removes retired settlement import write methods", () => {
    expect("previewImport" in SettlementImportService.prototype).toBe(false);
    expect("applyImport" in SettlementImportService.prototype).toBe(false);
  });

  it("escapes formula prefixes in exported settlement templates, results, and errors", async () => {
    const prisma = {
      $transaction: jest.fn(async (callback) => callback({})),
      settlementImport: {
        findUnique: jest.fn().mockResolvedValue({
          id: "import-1",
          projectId: "project-1",
          contractVersionId: "version-1",
          status: "preview",
          result: null,
          preview: {
            selectedCount: 1,
            settlementLines: [],
            displayRows: [{ contractBillRowId: "row-1", sourceKey: "=KEY", name: "项" }],
            canonical: {
              lines: [
                {
                  contractBillRowId: "row-1",
                  name: " +SUM(A1)",
                  calculationMode: "normal_auto",
                  quantity: "1",
                  unitPrice: "100",
                  amountCents: "10000",
                  reason: "\n=CMD()",
                  remark: "@evil"
                }
              ]
            },
            errors: [{ row: 2, column: "=列", message: "\u00a0-错" }]
          }
        })
      }
    };
    const service = new SettlementImportService(
      prisma as never,
      { record: jest.fn() } as never,
      {
        sourceLines: jest.fn().mockResolvedValue({
          ...sourceSnapshot,
          rows: [{ ...sourceSnapshot.rows[0], itemCode: "=CODE", itemName: " +NAME" }]
        })
      } as never
    );

    const tpl = await service.exportTemplate("version-1", "user-1");
    const tplBook = new ExcelJS.Workbook();
    await tplBook.xlsx.load(tpl.buffer as unknown as ExcelJS.Buffer);
    expect(tplBook.getWorksheet("本期结算明细")?.getRow(2).getCell(1).value).toBe("'=CODE");
    expect(tplBook.getWorksheet("本期结算明细")?.getRow(2).getCell(2).value).toBe("' +NAME");

    const res = await service.exportResult("project-1", "import-1", "user-1");
    const resBook = new ExcelJS.Workbook();
    await resBook.xlsx.load(res.buffer as unknown as ExcelJS.Buffer);
    expect(resBook.getWorksheet("本期结算结果")?.getRow(2).getCell(1).value).toBe("'=KEY");
    expect(resBook.getWorksheet("本期结算结果")?.getRow(2).getCell(2).value).toBe("' +SUM(A1)");
    expect(resBook.getWorksheet("本期结算结果")?.getRow(2).getCell(6).value).toBe("100.00");
    expect(resBook.getWorksheet("本期结算结果")?.getRow(2).getCell(7).value).toBe("'\n=CMD()");
    expect(resBook.getWorksheet("本期结算结果")?.getRow(2).getCell(8).value).toBe("'@evil");
    expect(resBook.getWorksheet("导入错误")?.getRow(2).getCell(2).value).toBe("'=列");
    expect(resBook.getWorksheet("导入错误")?.getRow(2).getCell(3).value).toBe("'\u00a0-错");
  });
});
