import * as ExcelJS from "exceljs";
import type { StreamableFile } from "@nestjs/common";
import { BadRequestException } from "@nestjs/common";
import { CompanyTransferController } from "./company-transfer.controller";
import {
  CompanyTransferExportQueryDto,
  CompanyTransferListQueryDto,
  ConfirmOriginalDebtCorrectionDto,
  CreateCompanyTransferDto,
  DecideCompanyTransferDto,
  ExecuteCompanyTransferDto,
  RequestOriginalDebtCorrectionDto
} from "./dto/company-transfer.dto";
import { createApiValidationPipe } from "../validation/api-validation";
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

  it("records exportedRows audit metadata and notifies DownloadAnomalyMonitorService on export", async () => {
    const reader = {
      list: jest.fn().mockResolvedValue({
        asOf: "2026-12-10",
        projects: [],
        companies: [],
        rows: [
          {
            code: "HZ-2026-002",
            kindLabel: "借款",
            sourceCompany: "甲公司",
            repaymentDebtorCompany: "",
            sourceScope: "公司自有资金",
            destinationCompany: "乙公司",
            destinationScope: "公司自有资金",
            amountCents: "10000",
            sentCents: "0",
            receivedCents: "0",
            returnedCents: "0",
            inTransitCents: "0",
            statusLabel: "待审批",
            reason: "备用金"
          }
        ],
        balances: [],
        legacyOptions: []
      })
    } as unknown as CompanyTransferReadService;
    const audit = { record: jest.fn().mockResolvedValue(undefined) } as unknown as AuditService;
    const downloadAnomalyMonitor = {
      recordDownloadAndInspect: jest.fn().mockResolvedValue({
        alerted: false,
        suppressedByCooldown: false,
        windowFileCount: 1,
        windowTotalBytes: 4096,
        channelsNotified: []
      })
    };
    const controller = new CompanyTransferController(
      {} as CompanyTransferService,
      reader,
      audit,
      {} as PrismaService,
      {} as CompanyTransferCorrectionService,
      undefined,
      downloadAnomalyMonitor as never
    );
    const actor: AuthenticatedUser = { id: "user-1", name: "财务主管", phone: "13800000000" };
    const file = await controller.export(actor, { projectId: "p-1" }, { set: jest.fn() });
    await readStreamableBuffer(file);

    expect(audit.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "company_transfer.export",
        metadata: expect.objectContaining({ exportedRows: 1, rows: 1 })
      })
    );
    expect(downloadAnomalyMonitor.recordDownloadAndInspect).toHaveBeenCalledWith({
      actorUserId: "user-1",
      actorName: "财务主管",
      fileCount: 1,
      totalBytes: 4096,
      source: "ledger_export",
      targetLabel: "公司互转台账（1 行）"
    });
  });

  it("validates CompanyTransferController DTOs cleanly while preserving existing frontend draft fields", async () => {
    const pipe = createApiValidationPipe();

    const validCreate = await pipe.transform(
      {
        kind: "loan",
        sourceCompanyId: "co-1",
        destinationCompanyId: "co-2",
        repaymentDebtorCompanyId: "",
        sourceProjectId: "",
        destinationProjectId: "",
        sourceAccount: "62220001",
        destinationAccount: "62220002",
        amountCents: "10000",
        amountYuan: "100.00",
        original: "",
        reason: "公司借款",
        evidenceFileId: "file-1",
        confirmationPassword: "pw",
        idempotencyKey: "key-1"
      },
      { type: "body", metatype: CreateCompanyTransferDto }
    );
    expect(validCreate).toMatchObject({ kind: "loan", amountYuan: "100.00", sourceProjectId: "" });

    await expect(
      pipe.transform(
        {
          kind: "invalid_kind",
          sourceCompanyId: "co-1",
          destinationCompanyId: "co-2",
          sourceAccount: "6222",
          destinationAccount: "6223",
          amountCents: "100",
          reason: "x",
          evidenceFileId: "f-1",
          confirmationPassword: "pw",
          idempotencyKey: "k-1"
        },
        { type: "body", metatype: CreateCompanyTransferDto }
      )
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      pipe.transform(
        { transferId: ["t-1", "t-2"] },
        { type: "query", metatype: CompanyTransferListQueryDto }
      )
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      pipe.transform(
        { extraField: "evil" },
        { type: "query", metatype: CompanyTransferExportQueryDto }
      )
    ).rejects.toBeInstanceOf(BadRequestException);

    const validDecide = await pipe.transform(
      { action: "approve", comment: "", nodeIndex: 0, confirmationPassword: "pw" },
      { type: "body", metatype: DecideCompanyTransferDto }
    );
    expect(validDecide).toMatchObject({ action: "approve", nodeIndex: 0 });

    await expect(
      pipe.transform(
        { action: "approve", nodeIndex: -1, confirmationPassword: "pw" },
        { type: "body", metatype: DecideCompanyTransferDto }
      )
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      pipe.transform(
        { kind: "outgoing", observationId: "obs-1", idempotencyKey: "k-1", confirmationPassword: "pw" },
        { type: "body", metatype: ExecuteCompanyTransferDto }
      )
    ).resolves.toMatchObject({ kind: "outgoing" });

    await expect(
      pipe.transform(
        { targetOriginalSource: "proxy:p-1", reason: "选错原债", idempotencyKey: "k-2" },
        { type: "body", metatype: RequestOriginalDebtCorrectionDto }
      )
    ).resolves.toMatchObject({ targetOriginalSource: "proxy:p-1" });

    await expect(
      pipe.transform(
        { idempotencyKey: "k-3", confirmationPassword: "pw" },
        { type: "body", metatype: ConfirmOriginalDebtCorrectionDto }
      )
    ).resolves.toMatchObject({ idempotencyKey: "k-3" });
  });
});
