import { BadRequestException } from "@nestjs/common";
import * as ExcelJS from "exceljs";
import { assertSafeXlsxArchive } from "./bounded-xlsx";
import { buildSyntheticZip, buildXlsxZipBomb } from "./bounded-xlsx.test-support";

describe("bounded-xlsx async assertSafeXlsxArchive (#657)", () => {
  it("accepts a valid workbook asynchronously", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Sheet1");
    sheet.addRow(["名称", "金额"]);
    sheet.addRow(["钢筋", "100.00"]);
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());

    const result = assertSafeXlsxArchive(buffer, 100, 10);
    expect(result).toBeInstanceOf(Promise);
    await expect(result).resolves.toBeUndefined();
  });

  it("rejects a tiny compressed ZIP bomb (spoofed uncompressed size > 20 MiB) without OOM", async () => {
    const bomb = buildXlsxZipBomb();
    expect(bomb.length).toBeLessThan(64 * 1024);

    await expect(assertSafeXlsxArchive(bomb, 100, 10)).rejects.toThrow(BadRequestException);
    await expect(assertSafeXlsxArchive(bomb, 100, 10)).rejects.toThrow("压缩包结构异常或解压后内容过大");
  });

  it("rejects a worksheet claiming rows or columns beyond bounds", async () => {
    const oversizedSheet = buildSyntheticZip([
      {
        name: "xl/worksheets/sheet1.xml",
        content: Buffer.from(
          '<worksheet><dimension ref="A1:ZZ99999"/><sheetData/></worksheet>',
          "utf8"
        )
      }
    ]);

    await expect(assertSafeXlsxArchive(oversizedSheet, 1000, 50)).rejects.toThrow(
      "工作表范围超过当前字段定义允许的上限"
    );
  });
});
