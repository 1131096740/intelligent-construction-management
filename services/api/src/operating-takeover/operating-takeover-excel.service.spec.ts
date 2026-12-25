import * as ExcelJS from "exceljs";
import { OperatingTakeoverExcelService } from "./operating-takeover-excel.service";

describe("OperatingTakeoverExcelService", () => {
  it("exports Chinese-only scene sheets without attachment filename columns and parses a row", async () => {
    const service = new OperatingTakeoverExcelService();
    const template = await service.exportTemplate("historical_expense");
    expect(template.fileName).toContain("无合同项目费用");
    expect(template.fileName).not.toContain("historical_expense");
    const workbook = new ExcelJS.Workbook();
    // @ts-expect-error ExcelJS 4.4 uses the pre-generic Node Buffer type.
    await workbook.xlsx.load(template.buffer);
    const worksheet = workbook.worksheets[0];
    const headers = new Map<string, number>();
    worksheet.getRow(1).eachCell((cell, column) => headers.set(String(cell.text), column));
    expect([...headers.keys()]).not.toContain("附件文件名");
    expect([...headers.keys()]).not.toContain("证据等级");
    worksheet.getRow(2).getCell(headers.get("业务整理编号")!).value = "历史-001";
    worksheet.getRow(2).getCell(headers.get("发生日期")!).value = "2026-08-01";
    worksheet.getRow(2).getCell(headers.get("金额")!).value = "100.05";
    worksheet.getRow(2).getCell(headers.get("相对方")!).value = "供应商甲";
    worksheet.getRow(2).getCell(headers.get("一级成本分类")!).value = "material";
    worksheet.getRow(2).getCell(headers.get("资料来源")!).value = "原始付款凭据";

    const parsedWorkbook = Buffer.from(await workbook.xlsx.writeBuffer());
    const parsed = await service.parse(parsedWorkbook, "historical_expense");
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]).toMatchObject({
      sceneKey: "historical_expense",
      definitionVersion: 1,
      values: { businessRef: "历史-001", amountYuan: "100.05" }
    });
    expect(parsed.rows[0]?.values).not.toHaveProperty("evidenceLevel");
  });

  it("preserves legacy 证据等级 cell values so C-grade gap rows are rejected downstream", async () => {
    const service = new OperatingTakeoverExcelService();
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("无合同项目费用");
    sheet.addRow(["业务整理编号", "发生日期", "金额", "相对方", "一级成本分类", "证据等级", "资料来源"]);
    sheet.addRow(["历史-旧模板-001", "2026-08-01", "100.05", "供应商甲", "material", "C", "旧模板缺口行"]);

    const parsed = await service.parse(Buffer.from(await workbook.xlsx.writeBuffer()), "historical_expense");
    expect(parsed.rows[0]?.values.evidenceLevel).toBe("C");
  });

  it("parses each sheet by its own scene in a combined workbook", async () => {
    const service = new OperatingTakeoverExcelService();
    const template = await service.exportTemplate();
    const workbook = new ExcelJS.Workbook();
    // @ts-expect-error ExcelJS 4.4 uses the pre-generic Node Buffer type.
    await workbook.xlsx.load(template.buffer);

    const setValue = (worksheet: ExcelJS.Worksheet, label: string, value: string) => {
      let column = 0;
      worksheet.getRow(1).eachCell((cell, index) => {
        if (cell.text === label) column = index;
      });
      if (!column) throw new Error(`missing column ${label}`);
      worksheet.getRow(2).getCell(column).value = value;
    };

    const ownerPayment = workbook.getWorksheet("业主付款")!;
    setValue(ownerPayment, "业务整理编号", "业主付款-001");
    setValue(ownerPayment, "发生日期", "2026-08-01");
    setValue(ownerPayment, "金额", "100.05");
    setValue(ownerPayment, "相对方", "业主甲");
    setValue(ownerPayment, "实际付款方", "业主甲");
    setValue(ownerPayment, "资料来源", "银行回单");

    const expense = workbook.getWorksheet("无合同项目费用")!;
    setValue(expense, "业务整理编号", "费用-001");
    setValue(expense, "发生日期", "2026-08-02");
    setValue(expense, "金额", "200.00");
    setValue(expense, "相对方", "供应商甲");
    setValue(expense, "一级成本分类", "material");
    setValue(expense, "资料来源", "原始付款凭据");

    const parsedWorkbook = Buffer.from(await workbook.xlsx.writeBuffer());
    const parsed = await service.parse(parsedWorkbook, "owner_payment");

    expect(parsed.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ sceneKey: "owner_payment", values: expect.objectContaining({ businessRef: "业主付款-001" }) }),
      expect.objectContaining({ sceneKey: "historical_expense", values: expect.objectContaining({ businessRef: "费用-001" }) })
    ]));
    expect(parsed.rows).toHaveLength(2);
  });

  it("extracts text from Excel richText and hyperlink cell values instead of [object Object]", async () => {
    const service = new OperatingTakeoverExcelService();
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("无合同项目费用");
    sheet.addRow(["业务整理编号", "发生日期", "金额", "相对方", "一级成本分类", "资料来源"]);
    const row = sheet.addRow(["", "2026-08-01", "100.05", "", "material", ""]);
    row.getCell(1).value = { richText: [{ text: "历史-" }, { text: "富文本001" }] };
    row.getCell(4).value = { text: "供应商甲", hyperlink: "https://example.com/supplier" };
    row.getCell(6).value = { text: { richText: [{ text: "银行" }, { text: "回单" }] } as never, hyperlink: "https://example.com/proof" };

    const parsed = await service.parse(Buffer.from(await workbook.xlsx.writeBuffer()), "historical_expense");
    expect(parsed.rows[0]?.values).toMatchObject({
      businessRef: "历史-富文本001",
      counterpartyName: "供应商甲",
      sourceDescription: "银行回单"
    });
    expect(JSON.stringify(parsed.rows[0]?.values)).not.toContain("[object Object]");
  });

  it("rejects ZIP-bomb XLSX payloads before invoking ExcelJS (#657)", async () => {
    const { buildXlsxZipBomb } = await import("../file/bounded-xlsx.test-support");
    const service = new OperatingTakeoverExcelService();
    await expect(service.parse(buildXlsxZipBomb(), "historical_expense")).rejects.toThrow(
      "压缩包结构异常或解压后内容过大"
    );
  });
});
