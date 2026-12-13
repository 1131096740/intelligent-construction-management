import * as ExcelJS from "exceljs";
import type { Cell } from "exceljs";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import { FileService } from "../file/file.service";
import { ContractBillExcelService } from "./contract-bill-excel.service";
import { ContractBillLineageService } from "./contract-bill-lineage.service";
import { Test } from "@nestjs/testing";
import { ContractDraftBillExcelController } from "./contract-draft-bill-excel.controller";

const DATA_SHEET = "清单数据";
const INSTRUCTION_SHEET = "填写说明";
const ROW_KEY_CODE = "__rowKey";

// 测试用字段码顺序（与导出列顺序一致）。
const FIELD_CODES = [
  "itemCode",
  "itemName",
  "specification",
  "unit",
  "quantity",
  "unitPrice",
  "taxExclusiveUnitPrice",
  "taxRatePercent",
  "isProvisional",
  "settlementBasis"
];

interface SheetRow {
  values: Record<string, unknown>;
  rowKey?: string;
  numFmts?: Record<string, string>;
}

type TestSchemaColumn = { key: string; label?: string; type?: string; required?: boolean };

// 在内存中构造一个 `清单数据` 工作簿，第 1 行=标签、第 2 行=字段码、数据从第 3 行起。
async function buildWorkbookBuffer(options: {
  fieldCodes?: string[];
  rows: SheetRow[];
  mergeDataCell?: boolean;
}): Promise<Buffer> {
  const codes = options.fieldCodes ?? FIELD_CODES;
  const columns = [...codes, ROW_KEY_CODE];
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet(INSTRUCTION_SHEET);
  const sheet = workbook.addWorksheet(DATA_SHEET);
  sheet.addRow(columns.map((code) => `标签:${code}`));
  sheet.addRow(columns);
  for (const row of options.rows) {
    const cells = codes.map((code) => row.values[code] ?? null);
    cells.push(row.rowKey ?? null);
    const excelRow = sheet.addRow(cells);
    for (const [code, numFmt] of Object.entries(row.numFmts ?? {})) {
      const column = columns.indexOf(code);
      if (column >= 0) excelRow.getCell(column + 1).numFmt = numFmt;
    }
  }
  if (options.mergeDataCell) {
    sheet.mergeCells(3, 1, 3, 2);
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function billFixture(options: {
  rows?: Array<Record<string, unknown>>;
  baseVersionId?: string | null;
  lineage?: ContractBillLineageService;
} = {}) {
  const bill = {
    id: "bill-1",
    contractVersionId: "version-1",
    revision: 2,
    name: "主合同清单",
    pricingMode: "tax_inclusive",
    amountRole: "included",
    quantityScale: 3,
    unitPriceScale: 2,
    schemaSnapshot: { columns: [] as TestSchemaColumn[] },
    taxInclusiveAmountCents: 0n,
    taxExclusiveAmountCents: 0n,
    taxAmountCents: 0n
  };
  const version = {
    id: "version-1",
    baseVersionId: options.baseVersionId ?? null,
    contractId: "contract-1",
    status: "draft",
    draftRevision: 5,
    amountSource: "bill_sum",
    pricingNature: "fixed_total",
    amountLimitType: "capped",
    taxMode: "single_rate",
    defaultTaxRatePercent: new Prisma.Decimal("13"),
    amountCents: 0n
  };
  const contract = { id: "contract-1", ownerUserId: "owner-1", voidedAt: null };
  const rows = [...(options.rows ?? [])];
  const imports: Array<Record<string, unknown>> = [];

  const tx = {
    $queryRaw: jest.fn(async (query: { strings?: readonly string[] }) => {
      const sql = query.strings?.join(" ") ?? "";
      if (sql.includes('FROM "ContractBill"')) {
        return [{ id: bill.id }];
      }
      if (sql.includes("FOR UPDATE OF cv")) {
        return [{ ...version }];
      }
      if (sql.includes("FOR UPDATE OF c")) {
        return [{ ...contract }];
      }
      if (sql.includes('FROM "ContractFormalFile"')) {
        return [{
          hasSignedFormalFile: false,
          hasActiveSealTask: false,
          hasArchiveFile: false,
          hasSettlement: false,
          hasPaymentRequest: false
        }];
      }
      throw new Error(`unexpected test SQL: ${sql}`);
    }),
    contractBill: {
      findUnique: jest.fn().mockImplementation(() => Promise.resolve({ ...bill })),
      findMany: jest.fn().mockImplementation(() => Promise.resolve([{ ...bill }])),
      updateMany: jest
        .fn()
        .mockImplementation(({ where }: { where: { revision?: number } }) => {
          if (where.revision !== undefined && where.revision !== bill.revision) {
            return Promise.resolve({ count: 0 });
          }
          if (where.revision !== undefined) bill.revision += 1;
          return Promise.resolve({ count: 1 });
        }),
      update: jest.fn().mockImplementation(({ data }: { data: Record<string, bigint> }) => {
        Object.assign(bill, data);
        return Promise.resolve({ ...bill });
      })
    },
    contractVersion: {
      findUnique: jest.fn().mockResolvedValue(version),
      updateMany: jest.fn().mockImplementation(
        ({ where }: { where: { draftRevision?: number } }) => {
          if (
            where.draftRevision !== undefined &&
            where.draftRevision !== version.draftRevision
          ) {
            return Promise.resolve({ count: 0 });
          }
          if (where.draftRevision !== undefined) version.draftRevision += 1;
          return Promise.resolve({ count: 1 });
        }
      ),
      update: jest.fn().mockImplementation(({ data }: { data: { amountCents: bigint } }) => {
        version.amountCents = data.amountCents;
        return Promise.resolve(version);
      })
    },
    contract: {
      findUnique: jest.fn().mockResolvedValue(contract),
      updateMany: jest.fn().mockResolvedValue({ count: 1 })
    },
    contractBillRow: {
      findMany: jest
        .fn()
        .mockImplementation(() =>
          Promise.resolve([...rows].sort((a, b) => Number(a.sortOrder) - Number(b.sortOrder)))
        ),
      count: jest.fn().mockImplementation(() => Promise.resolve(rows.length)),
      create: jest.fn().mockImplementation(({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `row-${rows.length + 1}`, ...data };
        rows.push(row);
        return Promise.resolve(row);
      }),
      updateMany: jest.fn().mockImplementation(({ where, data }: {
        where: { rowKey: string };
        data: Record<string, unknown>;
      }) => {
        const row = rows.find((item) => item.rowKey === where.rowKey);
        if (!row) return Promise.resolve({ count: 0 });
        Object.assign(row, data);
        return Promise.resolve({ count: 1 });
      }),
      deleteMany: jest.fn().mockImplementation(({ where }: { where: { rowKey?: string } }) => {
        if (where.rowKey === undefined) {
          const count = rows.length;
          rows.length = 0;
          return Promise.resolve({ count });
        }
        const index = rows.findIndex((row) => row.rowKey === where.rowKey);
        if (index < 0) return Promise.resolve({ count: 0 });
        rows.splice(index, 1);
        return Promise.resolve({ count: 1 });
      })
    },
    contractBillImport: {
      create: jest.fn().mockImplementation(({ data }: { data: Record<string, unknown> }) => {
        const record = { id: data.id ?? `import-${imports.length + 1}`, ...data };
        imports.push(record);
        return Promise.resolve(record);
      }),
      findUnique: jest.fn().mockImplementation(({ where }: { where: { id: string } }) =>
        Promise.resolve(imports.find((item) => item.id === where.id) ?? null)
      ),
      updateMany: jest.fn().mockImplementation(({ where, data }: {
        where: { id: string; status?: string };
        data: Record<string, unknown>;
      }) => {
        const record = imports.find((item) => item.id === where.id);
        if (!record) return Promise.resolve({ count: 0 });
        if (where.status !== undefined && record.status !== where.status) {
          return Promise.resolve({ count: 0 });
        }
        Object.assign(record, data);
        return Promise.resolve({ count: 1 });
      })
    },
    contractGeneratedDocument: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 })
    },
    auditLog: { create: jest.fn() }
  };

  const prisma = {
    fileObject: { findUnique: jest.fn() },
    $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx))
  } as unknown as PrismaService;

  const audit = { record: jest.fn().mockResolvedValue({}) };
  const fileService = { getFileBuffer: jest.fn(), assertCanDownloadFileById: jest.fn().mockResolvedValue(undefined) } as unknown as FileService;

  const service = new ContractBillExcelService(
    prisma,
    audit as never,
    fileService
  );
  return { service, tx, bill, version, rows, imports, fileService, audit };
}

describe("ContractBillExcelService", () => {
  it("roundtrips visible net-price v2 Excel without inventing tax and rejects the opposite basis header", async () => {
    const { service, bill, version, fileService, tx } = billFixture({ rows: [] });
    Object.assign(bill, { numericProtocolVersion: 2, pricingMode: "tax_exclusive" });
    Object.assign(version, { defaultTaxRatePercent: null, pricingNature: "unit_price" });
    const exported = await service.exportDraftTemplate("version-1", "main", "owner-1", "2");
    const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(exported.buffer as never);
    const sheet = workbook.getWorksheet(DATA_SHEET)!;
    const labels = sheet.getRow(1).values as string[];
    expect(labels).toContain("不含税单价(元)");
    expect(labels).not.toContain("含税单价(元)");
    sheet.addRow(["", "不含税材料", "", "吨", "1.2345", "1.2345", "", "否", ""]);
    sheet.addRow(["", "待补价格", "", "吨", "1.0000", null, "", "否", ""]);
    sheet.addRow(["", "真实零价格", "", "吨", "1.0000", "0.0000", "", "否", ""]);
    jest.mocked(fileService.getFileBuffer).mockResolvedValue({ buffer: Buffer.from(await workbook.xlsx.writeBuffer()) } as never);
    const preview = await service.previewDraftImport("version-1", "main", "owner-1", { fileId: "file-net", numericProtocolVersion: 2 });
    expect(preview.errors).toEqual([]);
    expect(preview.rows[0]).toMatchObject({ quantity: "1.2345", unitPrice: "1.2345" });
    expect(preview.rows[1]).toMatchObject({ quantity: "1", unitPrice: "" });
    expect(preview.rows[2]).toMatchObject({ quantity: "1", unitPrice: "0" });
    expect(preview.rows[2]).not.toHaveProperty("taxRatePercent");
    expect(version.defaultTaxRatePercent).toBeNull();
    expect(tx.contractBillRow.create).not.toHaveBeenCalled();
    sheet.getRow(1).getCell(6).value = "含税单价(元)";
    jest.mocked(fileService.getFileBuffer).mockResolvedValue({ buffer: Buffer.from(await workbook.xlsx.writeBuffer()) } as never);
    const wrong = await service.previewDraftImport("version-1", "main", "owner-1", { fileId: "file-opposite", numericProtocolVersion: 2 });
    expect(wrong.errors.some(error => error.message.includes("金额口径不一致"))).toBe(true);
    expect(tx.contractBillRow.create).not.toHaveBeenCalled();
  });

  it("previews explicit v2 draft Excel through HTTP with four-place values and no database writes", async () => {
    const { service, fileService, tx, version } = billFixture({ rows: [] });
    Object.assign(version, { defaultTaxRatePercent: new Prisma.Decimal(0) });
    const buffer = await buildWorkbookBuffer({ rows: [{ values: { itemName: "四位项目", unit: "项", quantity: "1.2345", unitPrice: "1.2345", taxRatePercent: "0", isProvisional: "否" } }] });
    jest.mocked(fileService.getFileBuffer).mockResolvedValue({ buffer } as never);
    const module = await Test.createTestingModule({ controllers: [ContractDraftBillExcelController], providers: [{ provide: ContractBillExcelService, useValue: service }] }).compile();
    const app = module.createNestApplication({ logger: false });
    app.use((request: { user?: unknown }, _response: unknown, next: () => void) => { request.user = { id: "owner-1" }; next(); });
    try {
      await app.listen(0, "127.0.0.1");
      const root = `${await app.getUrl()}/contract-drafts/version-1/bills/main`;
      const result = await fetch(`${root}/import-preview`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fileId: "file-1", numericProtocolVersion: 2 }) });
      expect(result.status).toBe(201);
      const preview = await result.json();
      expect(preview.errors).toEqual([]);
      expect(preview.rows[0]).toMatchObject({ quantity: "1.2345", unitPrice: "1.2345", taxRatePercent: "0" });
      expect(tx.contractBillRow.create).not.toHaveBeenCalled();
      expect(tx.contractBill.updateMany).not.toHaveBeenCalled();
      const template = await fetch(`${root}/template?numericProtocolVersion=2`);
      const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(Buffer.from(await template.arrayBuffer()) as never);
      expect(JSON.stringify(workbook.getWorksheet(INSTRUCTION_SHEET)!.getSheetValues())).toContain("4 位");
    } finally { await app.close(); }
  });
  it("exports public draft Excel with exact text decimals, unknown versus zero and preserved legacy source", async () => {
    // Database boundary substitute only. The actual HTTP controller, draft
    // ownership guard and Excel serializer run; this is not real PG evidence.
    const { service, bill } = billFixture({ rows: [
      { rowKey: "private-row-id", sortOrder: 0, itemName: "四位项目", unit: "项", quantity: new Prisma.Decimal("1.2345"), unitPrice: new Prisma.Decimal("1.2345"),
        taxRate: new Prisma.Decimal(0), numericProtocolVersion: 2, numericSource: "decimal_input", numericReviewStatus: "verified",
        taxInclusiveAmountYuan: new Prisma.Decimal("1.5240"), taxExclusiveAmountYuan: new Prisma.Decimal("1.5240"), taxAmountYuan: new Prisma.Decimal(0), taxExclusiveUnitPrice: new Prisma.Decimal("1.2345"), customData: {} },
      { sortOrder: 1, itemName: "待确定项目", unit: "项", quantity: null, unitPrice: null, taxInclusiveAmountCents: null, taxExclusiveUnitPrice: null, customData: {} },
      { sortOrder: 2, itemName: "真实零价", unit: "项", quantity: new Prisma.Decimal(1), unitPrice: new Prisma.Decimal(0), taxInclusiveAmountCents: 0n, taxExclusiveUnitPrice: null, customData: {} },
      { sortOrder: 3, itemName: "历史原值", unit: "项", quantity: new Prisma.Decimal("1.123456"), unitPrice: new Prisma.Decimal("0.005678"), taxInclusiveAmountCents: 0n, taxExclusiveUnitPrice: null, customData: {} },
      { sortOrder: 4, itemName: "大数量原值", unit: "项", quantity: new Prisma.Decimal("999999999999999999.9999"), unitPrice: null, taxInclusiveAmountCents: null, taxExclusiveUnitPrice: null, customData: {} }
    ] });
    Object.assign(bill, { numericProtocolVersion: 2 });
    const module = await Test.createTestingModule({ controllers: [ContractDraftBillExcelController], providers: [{ provide: ContractBillExcelService, useValue: service }] }).compile();
    const app = module.createNestApplication({ logger: false });
    app.use((request: { user?: { id: string }; headers: Record<string, string> }, _response: unknown, next: () => void) => { request.user = { id: request.headers["x-test-actor"] ?? "owner-1" }; next(); });
    try {
      await app.listen(0, "127.0.0.1");
      const url = `${await app.getUrl()}/contract-drafts/version-1/bills/main/export`;
      const response = await fetch(url);
      expect(response.status).toBe(200);
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(Buffer.from(await response.arrayBuffer()) as never);
      expect(workbook.worksheets).toHaveLength(1);
      const sheet = workbook.worksheets[0]!;
      expect(sheet.state).toBe("visible");
      expect(sheet.columns.every(column => !column.hidden)).toBe(true);
      const headers = sheet.getRow(1).values as string[];
      const column = (label: string) => headers.indexOf(label);
      expect(sheet.getRow(2).getCell(column("数量")).value).toBe("1.2345");
      expect(sheet.getRow(2).getCell(column("含税金额(元)")).value).toBe("1.5240");
      expect(sheet.getRow(3).getCell(column("含税金额(元)")).value).toBeNull();
      expect(sheet.getRow(4).getCell(column("含税金额(元)")).value).toBe("0.0000");
      expect(sheet.getRow(5).getCell(column("数量")).value).toBe("1.123456");
      expect(sheet.getRow(5).getCell(column("精度说明")).value).toMatch(/原值.*核对/u);
      expect(sheet.getRow(6).getCell(column("数量")).value).toBe("999999999999999999.9999");
      expect(JSON.stringify(sheet.getSheetValues())).not.toContain("private-row-id");
      expect((await fetch(url, { headers: { "x-test-actor": "other-user" } })).status).toBe(403);
    } finally { await app.close(); }
  });

  it("exports an instruction sheet and one named data sheet", async () => {
    const { service } = billFixture();

    const result = await service.exportTemplate("bill-1", "owner-1");

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(result.buffer as unknown as ExcelJS.Buffer);
    expect(workbook.getWorksheet(INSTRUCTION_SHEET)).toBeDefined();
    expect(workbook.getWorksheet(DATA_SHEET)).toBeDefined();
    expect(result.fileName).toMatch(/\.xlsx$/);
  }, 15_000);

  it("locks a single-rate template tax column and unlocks editable inputs", async () => {
    const { service, version } = billFixture();
    version.defaultTaxRatePercent = new Prisma.Decimal("9");

    const result = await service.exportTemplate("bill-1", "owner-1");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(result.buffer as unknown as ExcelJS.Buffer);
    const sheet = workbook.getWorksheet(DATA_SHEET)!;
    const codes = (sheet.getRow(2).values as unknown[]).map((value) => String(value ?? ""));
    const taxCell = sheet.getRow(3).getCell(codes.indexOf("taxRatePercent"));
    const quantityCell = sheet.getRow(3).getCell(codes.indexOf("quantity"));
    const unitPriceCell = sheet.getRow(3).getCell(codes.indexOf("unitPrice"));
    const instructions = workbook
      .getWorksheet(INSTRUCTION_SHEET)!
      .getColumn(1)
      .values.map((value) => String(value ?? ""))
      .join("\n");

    expect(taxCell.value).toBe(0.09);
    expect(taxCell.numFmt).toBe("0.######%");
    expect(taxCell.protection?.locked ?? true).toBe(true);
    expect(quantityCell.protection.locked).toBe(false);
    expect(unitPriceCell.protection.locked).toBe(false);
    expect(
      (sheet as unknown as { sheetProtection?: { sheet?: boolean } }).sheetProtection
        ?.sheet
    ).toBe(true);
    expect(instructions).toContain("税率来自合同草稿，不需要填写");
  });

  it("shows the default rate but unlocks exceptions in a multiple-rate template", async () => {
    const { service, version } = billFixture();
    version.taxMode = "multiple_rate";
    version.defaultTaxRatePercent = new Prisma.Decimal("9");

    const result = await service.exportTemplate("bill-1", "owner-1");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(result.buffer as unknown as ExcelJS.Buffer);
    const sheet = workbook.getWorksheet(DATA_SHEET)!;
    const codes = (sheet.getRow(2).values as unknown[]).map((value) => String(value ?? ""));
    const taxCell = sheet.getRow(3).getCell(codes.indexOf("taxRatePercent"));
    const instructions = workbook
      .getWorksheet(INSTRUCTION_SHEET)!
      .getColumn(1)
      .values.map((value) => String(value ?? ""))
      .join("\n");

    expect(taxCell.value).toBe(0.09);
    expect(taxCell.numFmt).toBe("0.######%");
    expect(taxCell.protection.locked).toBe(false);
    expect(instructions).toContain("留空继承");
  });

  it("previews draft candidates by version and bill key without creating an import record", async () => {
    const fixture = billFixture();
    fixture.version.defaultTaxRatePercent = new Prisma.Decimal("9");
    const buffer = await buildWorkbookBuffer({
      rows: [
        {
          values: {
            itemName: "钢筋",
            unit: "t",
            quantity: "2",
            unitPrice: "100",
            taxRatePercent: 0.09
          },
          numFmts: { taxRatePercent: "0.######%" }
        }
      ]
    });
    (fixture.fileService.getFileBuffer as jest.Mock).mockResolvedValue({
      file: { id: "file-draft-preview", originalName: "bill.xlsx" },
      buffer
    });

    const preview = await fixture.service.previewDraftImport(
      "version-1",
      "main_bill",
      "owner-1",
      { fileId: "file-draft-preview" }
    );

    expect(fixture.tx.contractBill.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          contractVersionId_billKey: {
            contractVersionId: "version-1",
            billKey: "main_bill"
          }
        }
      })
    );
    expect(preview).toMatchObject({
      billKey: "main_bill",
      targetBillRevision: 2,
      added: 1,
      skipped: 0,
      errors: [],
      rows: [
        expect.objectContaining({
          itemName: "钢筋",
          taxRatePercent: "9",
          taxRateSource: "version_default"
        })
      ]
    });
    expect(preview).not.toHaveProperty("importId");
    expect(fixture.tx.contractBillImport.create).not.toHaveBeenCalled();
    expect(fixture.tx.contractBillRow.create).not.toHaveBeenCalled();
    expect(fixture.tx.contractBillRow.updateMany).not.toHaveBeenCalled();
    expect(fixture.tx.contractBillRow.deleteMany).not.toHaveBeenCalled();
    expect(fixture.audit.record).not.toHaveBeenCalled();
  });

  it("hides internal field codes and row keys from business users", async () => {
    const { service } = billFixture();

    const result = await service.exportTemplate("bill-1", "owner-1");

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(result.buffer as unknown as ExcelJS.Buffer);
    const sheet = workbook.getWorksheet(DATA_SHEET)!;
    const labelRow = sheet.getRow(1);
    const codeRow = sheet.getRow(2);
    const codes: string[] = [];
    codeRow.eachCell((cell: Cell) => codes.push(String(cell.value)));
    expect(labelRow.getCell(1).value).toBe("项目编号");
    expect(codeRow.hidden).toBe(true);
    expect(codes).toContain(ROW_KEY_CODE);
    expect(codes).toContain("quantity");
    // 隐藏列：__rowKey 所在列必须隐藏。
    const rowKeyIndex = codes.indexOf(ROW_KEY_CODE) + 1;
    expect(sheet.getColumn(rowKeyIndex).hidden).toBe(true);
    expect((sheet.views?.[0] as { ySplit?: number })?.ySplit).toBe(2);
  });

  it("uses Chinese labels for custom bill columns in exported templates", async () => {
    const { service, bill } = billFixture();
    bill.schemaSnapshot = { columns: [{ key: "brand", label: "品牌", type: "text" }] };

    const result = await service.exportTemplate("bill-1", "owner-1");

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(result.buffer as unknown as ExcelJS.Buffer);
    const sheet = workbook.getWorksheet(DATA_SHEET)!;
    const labels: string[] = [];
    sheet.getRow(1).eachCell((cell: Cell) => labels.push(String(cell.value)));
    expect(labels).toContain("品牌");
    expect(labels).not.toContain("brand");
  });

  it("keeps seed-like core and calculated schema fields out of custom Excel columns", async () => {
    const { service, bill } = billFixture();
    bill.schemaSnapshot = { columns: [
      { key: "itemName", label: "名称", required: true },
      { key: "quantity", label: "数量", required: true },
      { key: "taxInclusiveAmount", label: "含税金额", required: true },
      { key: "brand", label: "品牌", required: true }
    ] };

    const result = await service.exportTemplate("bill-1", "owner-1");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(result.buffer as unknown as ExcelJS.Buffer);
    const codes: string[] = [];
    workbook.getWorksheet(DATA_SHEET)!.getRow(2).eachCell((cell: Cell) => codes.push(String(cell.value)));
    expect(codes.filter((code) => code === "itemName")).toHaveLength(1);
    expect(codes.filter((code) => code === "quantity")).toHaveLength(1);
    expect(codes).not.toContain("taxInclusiveAmount");
    expect(codes).toContain("brand");
  });

  it("uses explicit inclusive and read-only exclusive unit price labels", async () => {
    const { service } = billFixture();

    const result = await service.exportTemplate("bill-1", "owner-1");

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(result.buffer as unknown as ExcelJS.Buffer);
    const labels: string[] = [];
    workbook
      .getWorksheet(DATA_SHEET)!
      .getRow(1)
      .eachCell((cell: Cell) => labels.push(String(cell.value)));
    expect(labels).toContain("含税单价(元)");
    expect(labels).toContain("不含税单价(元)");
    expect(labels).not.toContain("单价(元)");
    const codes: string[] = [];
    const sheet = workbook.getWorksheet(DATA_SHEET)!;
    sheet.getRow(2).eachCell((cell: Cell) => codes.push(String(cell.value)));
    expect(
      sheet.getRow(3).getCell(codes.indexOf("taxRatePercent") + 1).value
    ).toBe(0.13);
  });

  it("permanently removes retired bill excel import write methods", () => {
    expect("previewImport" in ContractBillExcelService.prototype).toBe(false);
    expect("applyImport" in ContractBillExcelService.prototype).toBe(false);
  });

  it("blocks ZIP-bomb XLSX payloads before invoking ExcelJS (#657)", async () => {
    const { buildXlsxZipBomb } = await import("../file/bounded-xlsx.test-support");
    const fixture = billFixture();
    (fixture.fileService.getFileBuffer as jest.Mock).mockResolvedValue({
      file: { id: "file-bomb", originalName: "bomb.xlsx" },
      buffer: buildXlsxZipBomb()
    });

    await expect(
      fixture.service.previewDraftImport("version-1", "main_bill", "owner-1", {
        fileId: "file-bomb"
      })
    ).rejects.toThrow("压缩包结构异常或解压后内容过大");
  });

  it("escapes formula prefixes in exported draft bill text columns and custom headers while keeping decimals intact", async () => {
    const { service, bill } = billFixture({
      rows: [
        {
          sortOrder: 0,
          itemCode: "=A1",
          itemName: " +HYPERLINK(\"http://evil\")",
          specification: "\n@cmd",
          unit: "\u00a0-吨",
          quantity: new Prisma.Decimal("2.5000"),
          unitPrice: new Prisma.Decimal("10.0000"),
          taxRate: new Prisma.Decimal("13"),
          numericProtocolVersion: 2,
          numericSource: "decimal_input",
          numericReviewStatus: "verified",
          taxInclusiveAmountYuan: new Prisma.Decimal("25.0000"),
          taxExclusiveAmountYuan: new Prisma.Decimal("22.1239"),
          taxAmountYuan: new Prisma.Decimal("2.8761"),
          taxExclusiveUnitPrice: new Prisma.Decimal("8.8496"),
          customData: { formulaNote: "=SUM(A1)" }
        }
      ]
    });
    Object.assign(bill, {
      numericProtocolVersion: 2,
      schemaSnapshot: { columns: [{ key: "formulaNote", label: "=自定义表头" }] }
    });

    const exported = await service.exportDraftData("version-1", "main", "owner-1");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(exported.buffer as unknown as ExcelJS.Buffer);
    const sheet = workbook.worksheets[0]!;

    expect(sheet.getRow(1).getCell(12).value).toBe("'=自定义表头");
    expect(sheet.getRow(2).getCell(1).value).toBe("'=A1");
    expect(sheet.getRow(2).getCell(2).value).toBe("' +HYPERLINK(\"http://evil\")");
    expect(sheet.getRow(2).getCell(3).value).toBe("'\n@cmd");
    expect(sheet.getRow(2).getCell(4).value).toBe("'\u00a0-吨");
    expect(sheet.getRow(2).getCell(5).value).toBe("2.5");
    expect(sheet.getRow(2).getCell(7).value).toBe("13");
    expect(sheet.getRow(2).getCell(8).value).toBe("25.0000");
    expect(sheet.getRow(2).getCell(12).value).toBe("'=SUM(A1)");
  });
});
