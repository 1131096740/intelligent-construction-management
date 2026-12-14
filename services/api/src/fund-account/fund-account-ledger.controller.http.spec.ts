import { type INestApplication } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { Prisma } from "@prisma/client";
import * as ExcelJS from "exceljs";
import { randomBytes } from "node:crypto";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { PermissionGuard } from "../auth/guards/permission.guard";
import { JwtTokenService } from "../auth/jwt-token.service";
import { PrismaService } from "../database/prisma.service";
import { FileService } from "../file/file.service";
import { DownloadAnomalyMonitorService } from "../security/download-anomaly-monitor.service";
import { createApiValidationPipe } from "../validation/api-validation";
import { FundAccountController } from "./fund-account.controller";
import { FundAccountLedgerController } from "./fund-account-ledger.controller";
import {
  FUND_ACCOUNT_LEDGER_EXPORT_COLUMNS,
  FUND_ACCOUNT_LEDGER_MONEY_FORMAT
} from "./fund-account-ledger-excel";
import { FundAccountLedgerExcelService } from "./fund-account-ledger-excel.service";
import { FundAccountService } from "./fund-account.service";
import { FundBalanceReviewNotificationService } from "./fund-balance-review-notification.service";
import { createFundAccountSyntheticDb } from "./testing/fund-account.synthetic-db";

function headerIndex(header: string): number {
  const index = FUND_ACCOUNT_LEDGER_EXPORT_COLUMNS.findIndex((col) => col.header === header);
  if (index < 0) throw new Error(`Missing column ${header}`);
  return index + 1;
}

describe("FundAccountLedgerController HTTP Excel export (#781)", () => {
  let app: INestApplication;
  const tokens = new JwtTokenService();
  const database = createFundAccountSyntheticDb();
  const { prisma } = database;
  type SyntheticTableDelegate = {
    create(args: { data: Record<string, unknown> }): Promise<Record<string, unknown>>;
    findUnique(args: { where: Record<string, unknown> }): Promise<Record<string, unknown> | null>;
  };
  const tablesPrisma = prisma as unknown as Record<
    | "registeredFundAccount"
    | "fundAccountBalanceRegistration"
    | "fundAccountSourceBatch"
    | "projectAffiliateCompanyContract"
    | "projectAffiliateSettlementFact"
    | "invoiceRecord"
    | "projectUpstreamFundFact",
    SyntheticTableDelegate
  >;
  const notifications = {
    queue: jest.fn(),
    afterCommit: jest.fn(),
    status: jest.fn().mockResolvedValue({ notice: null }),
    retry: jest.fn()
  };
  const downloadMonitor = {
    recordDownloadAndInspect: jest.fn().mockResolvedValue({
      alerted: false,
      suppressedByCooldown: false,
      windowFileCount: 1,
      windowTotalBytes: 4096,
      channelsNotified: []
    })
  };
  const witnessEnv = "FUND_BALANCE_CORRECTION_WITNESS_KEY";
  const previousWitness = process.env[witnessEnv];

  beforeAll(async () => {
    process.env[witnessEnv] = randomBytes(32).toString("hex");
    const module = await Test.createTestingModule({
      controllers: [FundAccountLedgerController, FundAccountController],
      providers: [
        { provide: FundBalanceReviewNotificationService, useValue: notifications },
        { provide: DownloadAnomalyMonitorService, useValue: downloadMonitor },
        FundAccountLedgerExcelService,
        FundAccountService,
        AuthService,
        JwtTokenService,
        AuditService,
        { provide: FileService, useValue: {} },
        { provide: PrismaService, useValue: prisma }
      ]
    }).compile();

    app = module.createNestApplication({ logger: false });
    const reflector = new Reflector();
    app.useGlobalGuards(
      new JwtAuthGuard(reflector, tokens, prisma as never),
      new PermissionGuard(reflector, prisma as never)
    );
    app.useGlobalPipes(createApiValidationPipe());
    await app.listen(0, "127.0.0.1");
  });

  beforeEach(() => {
    database.reset();
    database.setRole("chairman", "chairman");
    database.setRole("gm", "general_manager");
    database.setRole("dgm", "deputy_general_manager");
    database.setRole("contract", "contract_staff");
    downloadMonitor.recordDownloadAndInspect.mockClear();
  });

  afterAll(async () => {
    if (previousWitness === undefined) delete process.env[witnessEnv];
    else process.env[witnessEnv] = previousWitness;
    await app?.close();
  });

  async function requestRaw(actor: string, path: string) {
    const token = tokens.signAccessToken({ id: actor, name: actor, phone: "13800000001", sessionVersion: 0 });
    return fetch(`${await app.getUrl()}${path}`, {
      headers: { authorization: `Bearer ${token}` }
    });
  }

  async function seedUpwardRemittanceLedger() {
    const suffix = randomBytes(4).toString("hex");
    await tablesPrisma.registeredFundAccount.create({
      data: {
        id: "acc-co-a",
        scopeKey: "company:company-a",
        kind: "company",
        companyEntityId: "company-a",
        writeRevision: 4
      }
    });
    await tablesPrisma.fundAccountBalanceRegistration.create({
      data: {
        id: "reg-open",
        accountId: "acc-co-a",
        version: 1,
        kind: "opening",
        status: "confirmed",
        previousRegistrationId: null,
        approvalInstanceId: null,
        balanceYuan: new Prisma.Decimal("100000.0000"),
        coveredExecutionIds: [],
        transferId: null,
        asOfDate: "2026-12-01",
        evidenceReference: "期初银行对账单",
        reconciliationNote: "期初已核对",
        reason: "启用期初",
        idempotencyKey: `k-open-${suffix}`,
        payloadFingerprint: "fp-open",
        createdByUserId: "finance",
        confirmedByUserId: "finance",
        confirmedAt: new Date("2026-12-01T01:00:00.000Z")
      }
    });
    await tablesPrisma.fundAccountSourceBatch.create({
      data: {
        id: "batch-open",
        registrationId: "reg-open",
        lineNo: 1,
        previousSourceBatchId: null,
        sourceStatus: "pending",
        sourceName: null,
        projectStatus: "company_daily",
        projectId: null,
        amountYuan: new Prisma.Decimal("100000.0000")
      }
    });

    await tablesPrisma.fundAccountBalanceRegistration.create({
      data: {
        id: "reg-up-in",
        accountId: "acc-co-a",
        version: 2,
        kind: "upward_remittance_receipt",
        status: "confirmed",
        previousRegistrationId: "reg-open",
        approvalInstanceId: null,
        balanceYuan: new Prisma.Decimal("150000.0000"),
        coveredExecutionIds: [],
        transferId: null,
        asOfDate: "2026-12-01",
        evidenceReference: "网银回单-001",
        reconciliationNote: "核对后实收",
        reason: "\t=1+1 恶意公式备注",
        idempotencyKey: `k-up-in-${suffix}`,
        payloadFingerprint: "fp-up-in",
        createdByUserId: "finance",
        confirmedByUserId: "finance",
        confirmedAt: new Date("2026-12-10T03:00:00.000Z")
      }
    });
    await tablesPrisma.fundAccountSourceBatch.create({
      data: {
        id: "batch-up-in-1",
        registrationId: "reg-up-in",
        lineNo: 1,
        previousSourceBatchId: "batch-open",
        sourceStatus: "pending",
        sourceName: null,
        projectStatus: "company_daily",
        projectId: null,
        amountYuan: new Prisma.Decimal("100000.0000")
      }
    });
    await tablesPrisma.fundAccountSourceBatch.create({
      data: {
        id: "batch-up-in-2",
        registrationId: "reg-up-in",
        lineNo: 2,
        previousSourceBatchId: null,
        sourceStatus: "known",
        sourceName: "施工企业工程款 · =HYPERLINK(\"http://evil\")",
        projectStatus: "project",
        projectId: "project-a",
        amountYuan: new Prisma.Decimal("50000.0000")
      }
    });

    await tablesPrisma.fundAccountBalanceRegistration.create({
      data: {
        id: "reg-up-corr",
        accountId: "acc-co-a",
        version: 3,
        kind: "upward_remittance_correction",
        status: "confirmed",
        previousRegistrationId: "reg-up-in",
        approvalInstanceId: null,
        balanceYuan: new Prisma.Decimal("140000.0000"),
        coveredExecutionIds: [],
        transferId: null,
        asOfDate: "2026-12-01",
        evidenceReference: "更正回单-002",
        reconciliationNote: "同公司差额调整",
        reason: "金额更正调减 10000 元",
        idempotencyKey: `k-up-corr-${suffix}`,
        payloadFingerprint: "fp-up-corr",
        createdByUserId: "director",
        confirmedByUserId: "director",
        confirmedAt: new Date("2026-12-11T03:00:00.000Z")
      }
    });

    await tablesPrisma.fundAccountBalanceRegistration.create({
      data: {
        id: "reg-pending",
        accountId: "acc-co-a",
        version: 4,
        kind: "correction",
        status: "pending_review",
        previousRegistrationId: "reg-up-corr",
        approvalInstanceId: "apr-1",
        balanceYuan: new Prisma.Decimal("145000.0000"),
        coveredExecutionIds: [],
        transferId: null,
        asOfDate: "2026-12-12",
        evidenceReference: "待复核",
        reconciliationNote: "待复核",
        reason: "未生效核对更正",
        idempotencyKey: `k-pending-${suffix}`,
        payloadFingerprint: "fp-pending",
        createdByUserId: "finance",
        confirmedByUserId: null,
        confirmedAt: null
      }
    });

    if (!(await tablesPrisma.projectAffiliateCompanyContract.findUnique({ where: { id: "aff-con-1" } }))) {
      await tablesPrisma.projectAffiliateCompanyContract.create({
        data: {
          id: "aff-con-1",
          projectId: "project-a",
          contractReference: "DSHT-001",
          contractName: "-2+3 施工合同"
        }
      });
    }
    if (!(await tablesPrisma.projectAffiliateSettlementFact.findUnique({ where: { id: "aff-set-1" } }))) {
      await tablesPrisma.projectAffiliateSettlementFact.create({
        data: {
          id: "aff-set-1",
          periodLabel: "2026年12月一期"
        }
      });
    }
    if (!(await tablesPrisma.invoiceRecord.findUnique({ where: { id: "inv-1" } }))) {
      await tablesPrisma.invoiceRecord.create({
        data: {
          id: "inv-1",
          invoiceCode: "01100",
          invoiceNumber: "INV-001",
          externalIdentifier: null
        }
      });
    }

    if (!(await tablesPrisma.projectUpstreamFundFact.findUnique({ where: { id: "fact-up-in" } }))) {
      await tablesPrisma.projectUpstreamFundFact.create({
        data: {
          id: "fact-up-in",
          projectId: "project-a",
          factType: "affiliate_remittance_to_company",
          entryKind: "original",
          adjustsFactId: null,
          effectDirection: "increase",
          occurredAt: new Date("2026-12-10T02:00:00.000Z"),
          amountCents: 5000000n,
          counterpartyName: "=HYPERLINK(\"http://evil\")",
          companyEntityId: "company-a",
          affiliateCompanyContractId: "aff-con-1",
          affiliateSettlementFactId: "aff-set-1",
          invoiceRecordId: "inv-1",
          affiliateNameSnapshot: "=HYPERLINK(\"http://evil\")",
          description: null,
          evidenceReference: "+SUM(A1) 回单",
          fundOpeningTreatment: "post_opening_add",
          fundAnchorAsOfDate: "2026-12-01",
          fundAccountId: "acc-co-a",
          fundRegistrationId: "reg-up-in",
          fundBalanceSkippedReason: null,
          status: "confirmed",
          recordedByUserId: "finance",
          confirmedByUserId: "finance",
          confirmedAt: new Date("2026-12-10T03:00:00.000Z"),
          createdAt: new Date("2026-12-10T02:05:00.000Z")
        }
      });
    }

    if (!(await tablesPrisma.projectUpstreamFundFact.findUnique({ where: { id: "fact-up-corr" } }))) {
      await tablesPrisma.projectUpstreamFundFact.create({
        data: {
          id: "fact-up-corr",
          projectId: "project-a",
          factType: "affiliate_remittance_to_company",
          entryKind: "correction",
          adjustsFactId: "fact-up-in",
          effectDirection: "increase",
          occurredAt: new Date("2026-12-11T02:00:00.000Z"),
          amountCents: 4000000n,
          counterpartyName: "诚建施工企业",
          companyEntityId: "company-a",
          affiliateCompanyContractId: "aff-con-1",
          affiliateSettlementFactId: "aff-set-1",
          invoiceRecordId: "inv-1",
          affiliateNameSnapshot: "诚建施工企业",
          description: "同公司差额调减",
          evidenceReference: "更正回单-002",
          fundOpeningTreatment: "post_opening_add",
          fundAnchorAsOfDate: "2026-12-01",
          fundAccountId: "acc-co-a",
          fundRegistrationId: "reg-up-corr",
          fundBalanceSkippedReason: null,
          status: "confirmed",
          recordedByUserId: "director",
          confirmedByUserId: "director",
          confirmedAt: new Date("2026-12-11T03:00:00.000Z"),
          createdAt: new Date("2026-12-11T02:05:00.000Z")
        }
      });
    }

    if (!(await tablesPrisma.projectUpstreamFundFact.findUnique({ where: { id: "fact-up-hist" } }))) {
      await tablesPrisma.projectUpstreamFundFact.create({
        data: {
          id: "fact-up-hist",
          projectId: "project-a",
          factType: "affiliate_remittance_to_company",
          entryKind: "original",
          adjustsFactId: null,
          effectDirection: "increase",
          occurredAt: new Date("2026-11-15T02:00:00.000Z"),
          amountCents: 3000000n,
          counterpartyName: "诚建施工企业",
          companyEntityId: "company-a",
          affiliateCompanyContractId: "aff-con-1",
          affiliateSettlementFactId: "aff-set-1",
          invoiceRecordId: "inv-1",
          affiliateNameSnapshot: "诚建施工企业",
          description: "核对日前已含期初历史工程款",
          evidenceReference: "历史回单-000",
          fundOpeningTreatment: "included_in_opening",
          fundAnchorAsOfDate: "2026-12-01",
          fundAccountId: "acc-co-a",
          fundRegistrationId: null,
          fundBalanceSkippedReason: null,
          status: "confirmed",
          recordedByUserId: "director",
          confirmedByUserId: "director",
          confirmedAt: new Date("2026-12-10T04:00:00.000Z"),
          createdAt: new Date("2026-12-10T04:00:00.000Z")
        }
      });
    }
  }

  it("enforces explicit @RequireGlobalPositions (allowing accountant read-only & 7 authorized roles, blocking unauthorized roles)", async () => {
    await seedUpwardRemittanceLedger();

    for (const allowedActor of [
      "finance",
      "director",
      "accountant",
      "keeper",
      "chairman",
      "gm",
      "dgm"
    ]) {
      const res = await requestRaw(allowedActor, "/fund-account-ledger/export.xlsx");
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("spreadsheetml.sheet");
      expect(res.headers.get("cache-control")).toBe("no-store");
    }

    for (const forbiddenActor of ["employee", "contract", "admin"]) {
      const res = await requestRaw(forbiddenActor, "/fund-account-ledger/export.xlsx");
      expect(res.status).toBe(403);
    }

    // Confirm no route collision with /fund-accounts/:scopeKey
    const singleAccountRes = await requestRaw("accountant", "/fund-accounts/company%3Acompany-a");
    expect(singleAccountRes.status).toBe(200);
  });

  it("exports standard ExcelJS .xlsx matching UI filters, #,##0.00 numeric cells, formula escaping, historical folding, and audit log", async () => {
    await seedUpwardRemittanceLedger();

    // Default export filtered to upward_remittance (trimmed whitespace on businessKindGroup)
    const defaultRes = await requestRaw(
      "accountant",
      "/fund-account-ledger/export.xlsx?scopeKey=company%3Acompany-a&businessKindGroup=%20upward_remittance%20"
    );
    expect(defaultRes.status).toBe(200);
    expect(decodeURIComponent(defaultRes.headers.get("content-disposition") ?? "")).toContain("甲公司-业务明细账-");

    const defaultBuffer = Buffer.from(await defaultRes.arrayBuffer());
    const wb1 = new ExcelJS.Workbook();
    await wb1.xlsx.load(defaultBuffer as unknown as ExcelJS.Buffer);
    const sheet1 = wb1.getWorksheet("资金业务明细账")!;
    expect(sheet1).toBeDefined();
    expect(sheet1.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });

    // 1 header + 2 data rows (correction + receipt, excluding included_in_opening & pending_review) + 4 footer rows = 7 rows
    expect(sheet1.rowCount).toBe(7);
    const changeCol = headerIndex("本次变动金额（元）");
    const origCol = headerIndex("原单金额（元）");

    expect(sheet1.getRow(2).getCell(headerIndex("业务类型")).value).toBe("对上合同工程款更正");
    expect(sheet1.getRow(2).getCell(changeCol).value).toBe(-10000);
    expect(sheet1.getRow(2).getCell(changeCol).numFmt).toBe(FUND_ACCOUNT_LEDGER_MONEY_FORMAT);

    expect(sheet1.getRow(3).getCell(headerIndex("业务类型")).value).toBe("对上合同工程款到账");
    expect(sheet1.getRow(3).getCell(changeCol).value).toBe(50000);
    expect(sheet1.getRow(3).getCell(headerIndex("付款方")).value).toBe("'=HYPERLINK(\"http://evil\")");
    expect(sheet1.getRow(3).getCell(headerIndex("付款/变动原因")).value).toBe("'\t=1+1 恶意公式备注");
    expect(sheet1.getRow(3).getCell(headerIndex("核对依据")).value).toBe("'+SUM(A1) 回单");
    expect(String(sheet1.getRow(3).getCell(headerIndex("业务摘要")).value)).toContain("-2+3 施工合同");

    // Period subtotals
    expect(sheet1.getRow(4).getCell(1).value).toBe("期间收入小计（仅实时动余额业务，共 2 笔）");
    expect(sheet1.getRow(4).getCell(changeCol).value).toBe(50000);
    expect(sheet1.getRow(5).getCell(1).value).toBe("期间支出小计（仅实时动余额业务）");
    expect(sheet1.getRow(5).getCell(changeCol).value).toBe(-10000);
    expect(sheet1.getRow(6).getCell(1).value).toBe("期间净变动（仅实时动余额业务）");
    expect(sheet1.getRow(6).getCell(changeCol).value).toBe(40000);

    // Export with includeOpeningIncluded=true & includeNonEffective=true
    const fullRes = await requestRaw(
      "accountant",
      "/fund-account-ledger/export.xlsx?scopeKey=company%3Acompany-a&includeOpeningIncluded=true&includeNonEffective=true"
    );
    expect(fullRes.status).toBe(200);
    const wb2 = new ExcelJS.Workbook();
    await wb2.xlsx.load(Buffer.from(await fullRes.arrayBuffer()) as unknown as ExcelJS.Buffer);
    const sheet2 = wb2.getWorksheet("资金业务明细账")!;
    // 1 header + 5 rows (pending, hist, corr, receipt, opening) + 4 footer rows = 10 rows
    expect(sheet2.rowCount).toBe(10);

    const rowByReason = new Map<string, ExcelJS.Row>();
    for (let r = 2; r <= 6; r += 1) {
      const row = sheet2.getRow(r);
      rowByReason.set(String(row.getCell(headerIndex("付款/变动原因")).value ?? ""), row);
    }
    const histRow = rowByReason.get("核对日前已含期初历史工程款")!;
    expect(histRow).toBeDefined();
    expect(histRow.getCell(origCol).value).toBe(30000);
    expect(histRow.getCell(origCol).numFmt).toBe(FUND_ACCOUNT_LEDGER_MONEY_FORMAT);
    expect(histRow.getCell(changeCol).value).toBe(0);
    expect(histRow.getCell(changeCol).numFmt).toBe(FUND_ACCOUNT_LEDGER_MONEY_FORMAT);
    expect(histRow.getCell(headerIndex("变动后余额（元）")).value).toBeNull();

    // Period subtotals remain strictly 50000 / -10000 / 40000 (excluding opening, pending, included_in_opening)
    expect(sheet2.getRow(7).getCell(changeCol).value).toBe(50000);
    expect(sheet2.getRow(8).getCell(changeCol).value).toBe(-10000);
    expect(sheet2.getRow(9).getCell(changeCol).value).toBe(40000);

    const auditEntries = await (prisma as unknown as PrismaService).auditLog.findMany({
      where: { action: "fund_account.ledger.export" }
    });
    expect(auditEntries.length).toBe(2);
    expect(downloadMonitor.recordDownloadAndInspect).toHaveBeenCalledTimes(2);
  });

  it("validates query parameters strictly at DTO boundary", async () => {
    expect((await requestRaw("accountant", "/fund-account-ledger/export.xlsx?businessKindGroup=invalid")).status).toBe(400);
    expect((await requestRaw("accountant", "/fund-account-ledger/export.xlsx?dateFrom=2026-02-31")).status).toBe(400);
    expect((await requestRaw("accountant", "/fund-account-ledger/export.xlsx?dateFrom=2026-12-15&dateTo=2026-12-01")).status).toBe(400);
    expect((await requestRaw("accountant", "/fund-account-ledger/export.xlsx?direction=sideways")).status).toBe(400);
    expect((await requestRaw("accountant", "/fund-account-ledger/export.xlsx?extraUnknownField=1")).status).toBe(400);
  });
});
