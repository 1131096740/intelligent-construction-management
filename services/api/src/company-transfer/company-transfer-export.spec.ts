import * as ExcelJS from "exceljs";
import type { StreamableFile } from "@nestjs/common";
import { CompanyTransferController } from "./company-transfer.controller";
import type { AuthenticatedUser } from "../auth/auth.types";
import type { CompanyTransferService } from "./company-transfer.service";
import type { CompanyTransferReadService } from "./company-transfer-read.service";
import type { AuditService } from "../audit/audit.service";
import type { PrismaService } from "../database/prisma.service";
import type { CompanyTransferCorrectionService } from "./company-transfer-correction.service";

async function readStreamableBuffer(file: StreamableFile): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of file.getStream()) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

describe("CompanyTransferController export formula-injection protection (#673)", () => {
  it("escapes dangerous spreadsheet formula prefixes across all 3 exported worksheets", async () => {
    const reader = {
      list: jest.fn().mockResolvedValue({
        asOf: "2026-12-10",
        projects: [{ id: "p-1", name: "+CMD|' /C calc'!A0" }],
        companies: [
          { id: "c-1", name: "=HYPERLINK(\"http://evil.example\")" },
          { id: "c-2", name: "@SUM(1+1)*cmd|' /C calc'!A0" }
        ],
        rows: [
          {
            code: "HZ-2026-001",
            kindLabel: "借款",
            sourceCompany: "=HYPERLINK(\"http://evil.example\")",
            repaymentDebtorCompany: "-2+3+cmd|' /C calc'!A0",
            sourceScope: "+CMD|' /C calc'!A0",
            destinationCompany: "@SUM(1+1)*cmd|' /C calc'!A0",
            destinationScope: "公司自有资金",
            amountCents: "10000",
            sentCents: "10000",
            receivedCents: "0",
            returnedCents: "0",
            inTransitCents: "10000",
            statusLabel: "审批通过",
            reason: "\t=1+1 恶意公式备注"
          }
        ],
        balances: [
          {
            companyName: "=HYPERLINK(\"http://evil.example\")",
            projectId: "p-1",
            cashChangeCents: "-5000",
            inTransitCents: "10000",
            receivableCents: "10000",
            payableCents: "0",
            legacyReceivableCents: "0",
            legacyPayableCents: "0",
            onBehalfReceivableCents: "0",
            onBehalfPayableCents: "0"
          }
        ],
        legacyOptions: [
          {
            reference: "\r=WEBSERVICE(\"http://evil.example\")",
            sourceCompanyId: "c-1",
            destinationCompanyId: "c-2",
            remainingCents: "25000",
            availableCents: "25000"
          }
        ]
      })
    } as unknown as CompanyTransferReadService;

    const audit = { record: jest.fn().mockResolvedValue(undefined) } as unknown as AuditService;
    const controller = new CompanyTransferController(
      {} as CompanyTransferService,
      reader,
      audit,
      {} as PrismaService,
      {} as CompanyTransferCorrectionService
    );
    const response = { set: jest.fn() };
    const actor: AuthenticatedUser = {
      id: "user-1",
      name: "财务主管",
      phone: "13800000000"
    };

    const file = await controller.export(actor, {}, response);
    const buffer = await readStreamableBuffer(file);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);

    const ledgerSheet = workbook.getWorksheet("公司互转台账")!;
    expect(ledgerSheet.getRow(2).getCell(3).value).toBe("'=HYPERLINK(\"http://evil.example\")");
    expect(ledgerSheet.getRow(2).getCell(4).value).toBe("'-2+3+cmd|' /C calc'!A0");
    expect(ledgerSheet.getRow(2).getCell(5).value).toBe("'+CMD|' /C calc'!A0");
    expect(ledgerSheet.getRow(2).getCell(6).value).toBe("'@SUM(1+1)*cmd|' /C calc'!A0");
    expect(ledgerSheet.getRow(2).getCell(8).value).toBe(100);
    expect(ledgerSheet.getRow(2).getCell(8).numFmt).toBe("#,##0.00");
    expect(ledgerSheet.getRow(2).getCell(14).value).toBe("'\t=1+1 恶意公式备注");

    const balanceSheet = workbook.getWorksheet("资金往来余额")!;
    expect(balanceSheet.getRow(2).getCell(1).value).toBe("'=HYPERLINK(\"http://evil.example\")");
    expect(balanceSheet.getRow(2).getCell(2).value).toBe("'+CMD|' /C calc'!A0");
    // Negative currency balances must remain real numeric Excel cells, never stringified "'-50.00".
    expect(balanceSheet.getRow(2).getCell(3).value).toBe(-50);
    expect(balanceSheet.getRow(2).getCell(3).numFmt).toBe("#,##0.00");
    expect(balanceSheet.getRow(2).getCell(4).value).toBe(100);

    const legacySheet = workbook.getWorksheet("已有往来归还余额")!;
    // XML 1.0 normalizes raw CR (\r) to LF (\n) when reading back XLSX; verify leading single-quote escape.
    expect(legacySheet.getRow(2).getCell(1).value).toBe("'\n=WEBSERVICE(\"http://evil.example\")");
    expect(legacySheet.getRow(2).getCell(2).value).toBe("'=HYPERLINK(\"http://evil.example\")");
    expect(legacySheet.getRow(2).getCell(3).value).toBe("'@SUM(1+1)*cmd|' /C calc'!A0");
    expect(legacySheet.getRow(2).getCell(4).value).toBe(250);
    expect(legacySheet.getRow(2).getCell(4).numFmt).toBe("#,##0.00");
    expect(legacySheet.getRow(2).getCell(5).value).toBe(250);
  });
});
