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
    | "projectUpstreamFundFact"
    | "principalRepaymentBackfillRecord"
    | "bankFeeRegistration"
    | "paymentExecution"
    | "outboundLoan"
    | "outboundLoanDisbursement"
    | "outboundLoanRepayment",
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

  it("maps principal_repayment_backfill (post_opening_deduct, reversal, included_in_opening) in ledger & Excel with accountant read-only access (#785)", async () => {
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
        id: "reg-open-bf",
        accountId: "acc-co-a",
        version: 1,
        kind: "opening",
        status: "confirmed",
        previousRegistrationId: null,
        approvalInstanceId: null,
        balanceYuan: new Prisma.Decimal("50000.0000"),
        coveredExecutionIds: [],
        transferId: null,
        asOfDate: "2026-12-01",
        evidenceReference: "期初余额",
        reconciliationNote: "期初确认",
        reason: "期初启用",
        idempotencyKey: `k-open-bf-${suffix}`,
        payloadFingerprint: "fp-open-bf",
        createdByUserId: "director",
        confirmedByUserId: "director",
        confirmedAt: new Date("2026-12-01T01:00:00.000Z")
      }
    });
    await tablesPrisma.fundAccountSourceBatch.create({
      data: {
        id: "batch-open-bf",
        registrationId: "reg-open-bf",
        lineNo: 1,
        previousSourceBatchId: null,
        sourceStatus: "pending",
        sourceName: null,
        projectStatus: "company_daily",
        projectId: null,
        amountYuan: new Prisma.Decimal("50000.0000")
      }
    });
    await tablesPrisma.fundAccountBalanceRegistration.create({
      data: {
        id: "reg-bf-post",
        accountId: "acc-co-a",
        version: 2,
        kind: "principal_repayment_backfill",
        status: "confirmed",
        previousRegistrationId: "reg-open-bf",
        approvalInstanceId: null,
        balanceYuan: new Prisma.Decimal("44000.0000"),
        coveredExecutionIds: [],
        transferId: null,
        asOfDate: "2026-12-01",
        evidenceReference: "网银回单-BF-1",
        reconciliationNote: "归还垫资",
        reason: "归还张总垫资",
        idempotencyKey: `k-bf-post-${suffix}`,
        payloadFingerprint: "fp-bf-post",
        createdByUserId: "finance",
        confirmedByUserId: "director",
        confirmedAt: new Date("2026-12-12T03:00:00.000Z")
      }
    });
    await tablesPrisma.fundAccountSourceBatch.create({
      data: {
        id: "batch-bf-post",
        registrationId: "reg-bf-post",
        lineNo: 1,
        previousSourceBatchId: "batch-open-bf",
        sourceStatus: "pending",
        sourceName: null,
        projectStatus: "company_daily",
        projectId: null,
        amountYuan: new Prisma.Decimal("44000.0000")
      }
    });
    await tablesPrisma.fundAccountBalanceRegistration.create({
      data: {
        id: "reg-bf-rev",
        accountId: "acc-co-a",
        version: 3,
        kind: "principal_repayment_backfill_reversal",
        status: "confirmed",
        previousRegistrationId: "reg-bf-post",
        approvalInstanceId: null,
        balanceYuan: new Prisma.Decimal("46000.0000"),
        coveredExecutionIds: [],
        transferId: null,
        asOfDate: "2026-12-01",
        evidenceReference: "网银回单-BF-REV",
        reconciliationNote: "冲销部分归还",
        reason: "多记金额冲销",
        idempotencyKey: `k-bf-rev-${suffix}`,
        payloadFingerprint: "fp-bf-rev",
        createdByUserId: "director",
        confirmedByUserId: "director",
        confirmedAt: new Date("2026-12-13T03:00:00.000Z")
      }
    });
    await tablesPrisma.fundAccountSourceBatch.create({
      data: {
        id: "batch-bf-rev",
        registrationId: "reg-bf-rev",
        lineNo: 1,
        previousSourceBatchId: "batch-bf-post",
        sourceStatus: "pending",
        sourceName: null,
        projectStatus: "company_daily",
        projectId: null,
        amountYuan: new Prisma.Decimal("46000.0000")
      }
    });

    await tablesPrisma.principalRepaymentBackfillRecord.create({
      data: {
        id: "bf-rec-post",
        code: `HKBL-POST-${suffix}`,
        status: "confirmed",
        revision: 1,
        contributorKey: "person:张总",
        contributorKind: "person",
        contributorId: null,
        contributorNameSnapshot: "张总",
        amountYuan: new Prisma.Decimal("6000.0000"),
        paidOn: "2026-12-12",
        paymentChannel: "company",
        openingTreatment: "post_opening_deduct",
        anchorAsOfDate: "2026-12-01",
        accountId: "acc-co-a",
        scopeKey: "company:company-a",
        accountNameSnapshot: "甲公司",
        companyEntityId: "company-a",
        externalChannelLabel: null,
        thirdPartyPayeeEnabled: true,
        actualPayeeName: "深圳星辰商贸有限公司",
        thirdPartyPayeeBasis: "微信授权指定代收",
        evidenceReference: "网银回单-BF-1",
        note: "第一笔还本",
        registrationId: "reg-bf-post",
        reversalRegistrationId: null,
        createdByUserId: "finance",
        confirmedByUserId: "director",
        confirmedAt: new Date("2026-12-12T03:00:00.000Z"),
        idempotencyKey: `k-rec-post-${suffix}`,
        payloadFingerprint: "fp-rec-post"
      }
    });
    await tablesPrisma.principalRepaymentBackfillRecord.create({
      data: {
        id: "bf-rec-rev",
        code: `HKBL-REV-${suffix}`,
        status: "reversed",
        revision: 2,
        contributorKey: "person:李总",
        contributorKind: "person",
        contributorId: null,
        contributorNameSnapshot: "李总",
        amountYuan: new Prisma.Decimal("2000.0000"),
        paidOn: "2026-12-12",
        paymentChannel: "company",
        openingTreatment: "post_opening_deduct",
        anchorAsOfDate: "2026-12-01",
        accountId: "acc-co-a",
        scopeKey: null,
        accountNameSnapshot: "甲公司",
        companyEntityId: "company-a",
        externalChannelLabel: null,
        thirdPartyPayeeEnabled: false,
        actualPayeeName: null,
        thirdPartyPayeeBasis: null,
        evidenceReference: "网银回单-BF-REV",
        note: null,
        registrationId: null,
        reversalRegistrationId: "reg-bf-rev",
        createdByUserId: "director",
        confirmedByUserId: "director",
        confirmedAt: new Date("2026-12-12T04:00:00.000Z"),
        reversedByUserId: "director",
        reversedAt: new Date("2026-12-13T03:00:00.000Z"),
        reversalReason: "出资方误录冲销",
        idempotencyKey: `k-rec-rev-${suffix}`,
        payloadFingerprint: "fp-rec-rev"
      }
    });
    await tablesPrisma.principalRepaymentBackfillRecord.create({
      data: {
        id: "bf-rec-hist",
        code: `HKBL-HIST-${suffix}`,
        status: "confirmed",
        revision: 1,
        contributorKey: "person:历史出资人",
        contributorKind: "person",
        contributorId: null,
        contributorNameSnapshot: "历史出资人",
        amountYuan: new Prisma.Decimal("8000.0000"),
        paidOn: "2026-11-20",
        paymentChannel: "company",
        openingTreatment: "included_in_opening",
        anchorAsOfDate: "2026-12-01",
        accountId: "acc-co-a",
        scopeKey: null,
        accountNameSnapshot: "甲公司",
        companyEntityId: "company-a",
        externalChannelLabel: null,
        thirdPartyPayeeEnabled: true,
        actualPayeeName: "王芳",
        thirdPartyPayeeBasis: "书面代收委托",
        evidenceReference: "历史回单-8000",
        note: "核对日前历史还本",
        registrationId: null,
        reversalRegistrationId: null,
        createdByUserId: "finance",
        confirmedByUserId: "director",
        confirmedAt: new Date("2026-12-11T02:00:00.000Z"),
        idempotencyKey: `k-rec-hist-${suffix}`,
        payloadFingerprint: "fp-rec-hist"
      }
    });

    // Finance accountant reads account details & exports .xlsx with all write flags strictly false
    const accViewRes = await requestRaw("accountant", "/fund-accounts/company%3Acompany-a");
    expect(accViewRes.status).toBe(200);
    const accView = (await accViewRes.json()) as {
      canRegisterBalance: boolean;
      canRegisterAdvance: boolean;
      canRegisterCashReturn: boolean;
      canReview: boolean;
      ledgerEntries: Array<{ businessKind: string; summary: string }>;
    };
    expect(accView.canRegisterBalance).toBe(false);
    expect(accView.canRegisterAdvance).toBe(false);
    expect(accView.canRegisterCashReturn).toBe(false);
    expect(accView.canReview).toBe(false);
    expect(accView.ledgerEntries.some((entry) => entry.businessKind === "principal_repayment_backfill")).toBe(true);
    expect(accView.ledgerEntries.some((entry) => entry.businessKind === "principal_repayment_backfill_reversal")).toBe(true);

    const exportRes = await requestRaw(
      "accountant",
      "/fund-account-ledger/export.xlsx?scopeKey=company%3Acompany-a&businessKindGroup=principal_repayment_backfill&includeOpeningIncluded=true"
    );
    expect(exportRes.status).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(await exportRes.arrayBuffer()) as unknown as ExcelJS.Buffer);
    const sheet = wb.getWorksheet("资金业务明细账")!;
    // 1 header + 3 rows (reversal 12-13, post 12-12, hist 12-11) + 4 footer rows = 8
    expect(sheet.rowCount).toBe(8);
    const changeCol = headerIndex("本次变动金额（元）");
    const origCol = headerIndex("原单金额（元）");
    const kindCol = headerIndex("业务类型");
    const summaryCol = headerIndex("业务摘要");
    const payeeCol = headerIndex("收款方");

    expect(sheet.getRow(2).getCell(kindCol).value).toBe("已归还本金补录冲销");
    expect(sheet.getRow(2).getCell(changeCol).value).toBe(2000);

    expect(sheet.getRow(3).getCell(kindCol).value).toBe("已归还本金补录");
    expect(String(sheet.getRow(3).getCell(summaryCol).value)).toContain("实际收款方：深圳星辰商贸有限公司（原出资方指定代收）");
    expect(sheet.getRow(3).getCell(payeeCol).value).toBe("深圳星辰商贸有限公司（原出资方指定代收）");
    expect(sheet.getRow(3).getCell(changeCol).value).toBe(-6000);

    expect(sheet.getRow(4).getCell(kindCol).value).toBe("已归还本金补录");
    expect(String(sheet.getRow(4).getCell(summaryCol).value)).toContain("历史已归还本金（不动余额） · 冲抵出资方：历史出资人");
    expect(sheet.getRow(4).getCell(payeeCol).value).toBe("王芳（原出资方指定代收）");
    expect(sheet.getRow(4).getCell(origCol).value).toBe(8000);
    expect(sheet.getRow(4).getCell(changeCol).value).toBe(0);

    // Period subtotals strictly cover post_opening_deduct (-6000) & reversal (+2000), ignoring folded 8000
    expect(sheet.getRow(5).getCell(changeCol).value).toBe(2000);
    expect(sheet.getRow(6).getCell(changeCol).value).toBe(-6000);
    expect(sheet.getRow(7).getCell(changeCol).value).toBe(-4000);
  });

  it("exposes bank_fee, bank_fee_reversal, and folded included_in_opening fees in read-only ledger & .xlsx export for finance_accountant (#789)", async () => {
    const suffix = randomBytes(4).toString("hex");
    await tablesPrisma.registeredFundAccount.create({
      data: {
        id: "acc-co-a",
        scopeKey: "company:company-a",
        kind: "company",
        companyEntityId: "company-a",
        writeRevision: 3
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
        evidenceReference: "期初对账单",
        reconciliationNote: null,
        reason: "启用期初",
        idempotencyKey: `k-open-bf-${suffix}`,
        payloadFingerprint: "fp-open",
        createdByUserId: "finance",
        confirmedByUserId: "finance",
        confirmedAt: new Date("2026-12-01T01:00:00.000Z")
      }
    });
    await tablesPrisma.fundAccountBalanceRegistration.create({
      data: {
        id: "reg-fee-1",
        accountId: "acc-co-a",
        version: 2,
        kind: "bank_fee",
        status: "confirmed",
        previousRegistrationId: "reg-open",
        approvalInstanceId: null,
        balanceYuan: new Prisma.Decimal("99985.0000"),
        coveredExecutionIds: [],
        transferId: null,
        asOfDate: "2026-12-01",
        evidenceReference: "网银手续费-001",
        reconciliationNote: null,
        reason: "跨行转账手续费",
        idempotencyKey: `k-fee-1-${suffix}`,
        payloadFingerprint: "fp-fee-1",
        createdByUserId: "finance",
        confirmedByUserId: "finance",
        confirmedAt: new Date("2026-12-12T02:00:00.000Z")
      }
    });
    await tablesPrisma.fundAccountBalanceRegistration.create({
      data: {
        id: "reg-fee-rev",
        accountId: "acc-co-a",
        version: 3,
        kind: "bank_fee_reversal",
        status: "confirmed",
        previousRegistrationId: "reg-fee-1",
        approvalInstanceId: null,
        balanceYuan: new Prisma.Decimal("99990.0000"),
        coveredExecutionIds: [],
        transferId: null,
        asOfDate: "2026-12-01",
        evidenceReference: "手续费冲销",
        reconciliationNote: null,
        reason: "银行退回重复手续费",
        idempotencyKey: `k-fee-rev-${suffix}`,
        payloadFingerprint: "fp-fee-rev",
        createdByUserId: "director",
        confirmedByUserId: "director",
        confirmedAt: new Date("2026-12-13T02:00:00.000Z")
      }
    });
    await tablesPrisma.paymentExecution.create({
      data: {
        id: "exec-1",
        paymentRequestId: "pay-req-1",
        amountCents: 100000n,
        paidAt: new Date("2026-12-12T02:00:00.000Z")
      }
    });
    await tablesPrisma.bankFeeRegistration.create({
      data: {
        id: "bf-1",
        code: `SXF-1-${suffix}`,
        status: "confirmed",
        entryMode: "attached_to_payment",
        feeType: "remittance_fee",
        openingTreatment: "post_opening_deduct",
        anchorAsOfDate: "2026-12-01",
        accountId: "acc-co-a",
        companyEntityId: "company-a",
        accountNameSnapshot: "甲公司",
        amountCents: 1500n,
        occurredOn: "2026-12-12",
        bankNameSnapshot: "工商银行",
        evidenceReference: "网银手续费-001",
        note: "跨行转账手续费",
        sourceBusinessType: "contract_payment_execution",
        sourceBusinessId: "exec-1",
        sourceBusinessCodeSnapshot: "FK-001",
        registrationId: "reg-fee-1",
        reversalRegistrationId: null,
        createdByUserId: "finance",
        confirmedByUserId: "finance",
        confirmedAt: new Date("2026-12-12T02:00:00.000Z"),
        idempotencyKey: `k-bf-1-${suffix}`,
        payloadFingerprint: "fp-bf-1"
      }
    });
    await tablesPrisma.bankFeeRegistration.create({
      data: {
        id: "bf-rev",
        code: `SXF-REV-${suffix}`,
        status: "reversed",
        entryMode: "standalone",
        feeType: "account_management_fee",
        openingTreatment: "post_opening_deduct",
        anchorAsOfDate: "2026-12-01",
        accountId: "acc-co-a",
        companyEntityId: "company-a",
        accountNameSnapshot: "甲公司",
        amountCents: 500n,
        occurredOn: "2026-12-12",
        bankNameSnapshot: "工商银行",
        evidenceReference: "误录手续费",
        note: null,
        sourceBusinessType: null,
        sourceBusinessId: null,
        sourceBusinessCodeSnapshot: null,
        registrationId: null,
        reversalRegistrationId: "reg-fee-rev",
        createdByUserId: "director",
        confirmedByUserId: "director",
        confirmedAt: new Date("2026-12-12T01:00:00.000Z"),
        reversedByUserId: "director",
        reversedAt: new Date("2026-12-13T02:00:00.000Z"),
        reversalReason: "重复登记",
        idempotencyKey: `k-bf-rev-${suffix}`,
        payloadFingerprint: "fp-bf-rev"
      }
    });
    await tablesPrisma.bankFeeRegistration.create({
      data: {
        id: "bf-hist",
        code: `SXF-HIST-${suffix}`,
        status: "confirmed",
        entryMode: "standalone",
        feeType: "ukey_fee",
        openingTreatment: "included_in_opening",
        anchorAsOfDate: "2026-12-01",
        accountId: "acc-co-a",
        companyEntityId: "company-a",
        accountNameSnapshot: "甲公司",
        amountCents: 3000n,
        occurredOn: "2026-11-20",
        bankNameSnapshot: "工商银行",
        evidenceReference: "历史网银年费",
        note: "核对日前已扣",
        sourceBusinessType: null,
        sourceBusinessId: null,
        sourceBusinessCodeSnapshot: null,
        registrationId: null,
        reversalRegistrationId: null,
        createdByUserId: "finance",
        confirmedByUserId: "director",
        confirmedAt: new Date("2026-12-11T02:00:00.000Z"),
        idempotencyKey: `k-bf-hist-${suffix}`,
        payloadFingerprint: "fp-bf-hist"
      }
    });

    const accViewRes = await requestRaw("accountant", "/fund-accounts/company%3Acompany-a");
    expect(accViewRes.status).toBe(200);
    const accView = (await accViewRes.json()) as {
      canRegisterBalance: boolean;
      canRegisterBankFee: boolean;
      canReview: boolean;
      ledgerEntries: Array<{
        businessKind: string;
        projectName: string | null;
        detailPath: string | null;
        includedInOpening?: boolean;
      }>;
    };
    expect(accView.canRegisterBalance).toBe(false);
    expect(accView.canRegisterBankFee).toBe(false);
    expect(accView.canReview).toBe(false);
    const feeEntry = accView.ledgerEntries.find((e) => e.businessKind === "bank_fee" && !e.includedInOpening);
    expect(feeEntry).toMatchObject({
      businessKind: "bank_fee",
      projectName: "公司日常 / 财务费用",
      detailPath: "/付款管理/pay-req-1"
    });
    expect(accView.ledgerEntries.some((e) => e.businessKind === "bank_fee_reversal")).toBe(true);
    expect(accView.ledgerEntries.some((e) => e.businessKind === "bank_fee" && e.includedInOpening === true)).toBe(true);

    // Default export folds included_in_opening bank fees
    const foldedRes = await requestRaw(
      "accountant",
      "/fund-account-ledger/export.xlsx?scopeKey=company%3Acompany-a&businessKindGroup=bank_fee"
    );
    expect(foldedRes.status).toBe(200);
    const wbFolded = new ExcelJS.Workbook();
    await wbFolded.xlsx.load(Buffer.from(await foldedRes.arrayBuffer()) as unknown as ExcelJS.Buffer);
    const foldedSheet = wbFolded.getWorksheet("资金业务明细账")!;
    // 1 header + 2 rows (bank_fee_reversal +5, bank_fee -15) + 4 footer rows = 7
    expect(foldedSheet.rowCount).toBe(7);

    // Explicit includeOpeningIncluded=true displays historical fee with 0 balance change and excludes it from period subtotals
    const fullRes = await requestRaw(
      "accountant",
      "/fund-account-ledger/export.xlsx?scopeKey=company%3Acompany-a&businessKindGroup=bank_fee&includeOpeningIncluded=true"
    );
    expect(fullRes.status).toBe(200);
    const wbFull = new ExcelJS.Workbook();
    await wbFull.xlsx.load(Buffer.from(await fullRes.arrayBuffer()) as unknown as ExcelJS.Buffer);
    const fullSheet = wbFull.getWorksheet("资金业务明细账")!;
    // 1 header + 3 rows + 4 footer rows = 8
    expect(fullSheet.rowCount).toBe(8);
    const changeCol = headerIndex("本次变动金额（元）");
    const origCol = headerIndex("原单金额（元）");
    const kindCol = headerIndex("业务类型");
    const projectCol = headerIndex("关联项目");
    expect(fullSheet.getRow(2).getCell(kindCol).value).toBe("银行手续费冲销");
    expect(fullSheet.getRow(2).getCell(changeCol).value).toBe(5);
    expect(fullSheet.getRow(3).getCell(kindCol).value).toBe("银行手续费");
    expect(fullSheet.getRow(3).getCell(changeCol).value).toBe(-15);
    expect(fullSheet.getRow(3).getCell(projectCol).value).toBe("公司日常 / 财务费用");
    expect(fullSheet.getRow(4).getCell(kindCol).value).toBe("银行手续费");
    expect(fullSheet.getRow(4).getCell(origCol).value).toBe(30);
    expect(fullSheet.getRow(4).getCell(changeCol).value).toBe(0);
    // Period subtotals strictly cover reversal (+5) & post_opening (-15) => net -10, ignoring folded 30
    expect(fullSheet.getRow(5).getCell(changeCol).value).toBe(5);
    expect(fullSheet.getRow(6).getCell(changeCol).value).toBe(-15);
    expect(fullSheet.getRow(7).getCell(changeCol).value).toBe(-10);
  });

  it("exposes outbound_loan 4 kinds and folded included_in_opening entries in ledger & .xlsx export with third-party payer annotation", async () => {
    const suffix = randomBytes(4).toString("hex");
    await tablesPrisma.registeredFundAccount.create({
      data: {
        id: "acc-co-a",
        scopeKey: "company:company-a",
        kind: "company",
        companyEntityId: "company-a",
        writeRevision: 5
      }
    });
    const baseReg = {
      accountId: "acc-co-a",
      status: "confirmed",
      approvalInstanceId: null,
      coveredExecutionIds: [],
      transferId: null,
      asOfDate: "2026-12-01",
      reconciliationNote: null,
      createdByUserId: "finance",
      confirmedByUserId: "director"
    };
    await tablesPrisma.fundAccountBalanceRegistration.create({
      data: {
        ...baseReg,
        id: "reg-open-ol",
        version: 1,
        kind: "opening",
        previousRegistrationId: null,
        balanceYuan: new Prisma.Decimal("100000.0000"),
        evidenceReference: "期初对账单",
        reason: "启用期初",
        idempotencyKey: `k-ol-open-${suffix}`,
        payloadFingerprint: "fp-ol-open",
        confirmedAt: new Date("2026-12-01T01:00:00.000Z")
      }
    });
    await tablesPrisma.fundAccountBalanceRegistration.create({
      data: {
        ...baseReg,
        id: "reg-ol-disb",
        version: 2,
        kind: "outbound_loan_disbursement",
        previousRegistrationId: "reg-open-ol",
        balanceYuan: new Prisma.Decimal("80000.0000"),
        evidenceReference: "网银回单-FK-1",
        reason: "对外出借放款",
        idempotencyKey: `k-ol-disb-${suffix}`,
        payloadFingerprint: "fp-ol-disb",
        confirmedAt: new Date("2026-12-12T02:00:00.000Z")
      }
    });
    await tablesPrisma.fundAccountBalanceRegistration.create({
      data: {
        ...baseReg,
        id: "reg-ol-disb-rev",
        version: 3,
        kind: "outbound_loan_disbursement_reversal",
        previousRegistrationId: "reg-ol-disb",
        balanceYuan: new Prisma.Decimal("85000.0000"),
        evidenceReference: "冲销回补-1",
        reason: "对外出借放款冲销",
        idempotencyKey: `k-ol-disb-rev-${suffix}`,
        payloadFingerprint: "fp-ol-disb-rev",
        confirmedAt: new Date("2026-12-12T04:00:00.000Z")
      }
    });
    await tablesPrisma.fundAccountBalanceRegistration.create({
      data: {
        ...baseReg,
        id: "reg-ol-repay",
        version: 4,
        kind: "outbound_loan_repayment",
        previousRegistrationId: "reg-ol-disb-rev",
        balanceYuan: new Prisma.Decimal("93000.0000"),
        evidenceReference: "收款回单-HK-1",
        reason: "收回出借本金",
        idempotencyKey: `k-ol-repay-${suffix}`,
        payloadFingerprint: "fp-ol-repay",
        confirmedAt: new Date("2026-12-13T02:00:00.000Z")
      }
    });
    await tablesPrisma.fundAccountBalanceRegistration.create({
      data: {
        ...baseReg,
        id: "reg-ol-repay-rev",
        version: 5,
        kind: "outbound_loan_repayment_reversal",
        previousRegistrationId: "reg-ol-repay",
        balanceYuan: new Prisma.Decimal("91000.0000"),
        evidenceReference: "收款冲销-HK-1",
        reason: "收回本金冲销",
        idempotencyKey: `k-ol-repay-rev-${suffix}`,
        payloadFingerprint: "fp-ol-repay-rev",
        confirmedAt: new Date("2026-12-13T05:00:00.000Z")
      }
    });

    await tablesPrisma.outboundLoan.create({
      data: {
        id: "ol-app-http-1",
        code: "DWJ-HTTP-001",
        entryMode: "approval",
        status: "disbursed",
        revision: 1,
        counterpartyKey: "person:赵包工头",
        borrowerKind: "person",
        borrowerNameSnapshot: "赵包工头",
        projectId: null,
        projectNameSnapshot: null,
        amountYuan: new Prisma.Decimal("20000.0000"),
        disbursedYuan: new Prisma.Decimal("20000.0000"),
        preferredFundingChannel: "company",
        reason: "工程周转借款",
        createdByUserId: "finance",
        idempotencyKey: `k-ol-app-${suffix}`,
        payloadFingerprint: "fp-ol-app"
      }
    });
    await tablesPrisma.outboundLoanDisbursement.create({
      data: {
        id: "old-http-1",
        code: "DWJFK-HTTP-001",
        outboundLoanId: "ol-app-http-1",
        status: "confirmed",
        fundingChannel: "company",
        openingTreatment: "post_opening_deduct",
        anchorAsOfDate: "2026-12-01",
        accountId: "acc-co-a",
        scopeKey: "company:company-a",
        accountNameSnapshot: "甲公司",
        companyEntityId: "company-a",
        amountYuan: new Prisma.Decimal("20000.0000"),
        paidOn: "2026-12-12",
        paymentMethod: "bank_transfer",
        evidenceReference: "网银回单-FK-1",
        registrationId: "reg-ol-disb",
        reversalRegistrationId: "reg-ol-disb-rev",
        executedByUserId: "finance",
        reversedByUserId: "director",
        reversedAt: new Date("2026-12-12T04:00:00.000Z"),
        reversalReason: "放款金额录错冲销",
        idempotencyKey: `k-old-http-${suffix}`,
        payloadFingerprint: "fp-old-http"
      }
    });
    await tablesPrisma.outboundLoan.create({
      data: {
        id: "ol-bf-hist-http",
        code: "DWJBL-HTTP-HIST",
        entryMode: "backfill",
        status: "confirmed",
        revision: 1,
        counterpartyKey: "person:孙老板",
        borrowerKind: "person",
        borrowerNameSnapshot: "孙老板",
        projectId: null,
        projectNameSnapshot: null,
        amountYuan: new Prisma.Decimal("15000.0000"),
        disbursedYuan: new Prisma.Decimal("0.0000"),
        disbursedOn: "2026-11-20",
        fundingChannel: "company",
        openingTreatment: "included_in_opening",
        anchorAsOfDate: "2026-12-01",
        accountId: "acc-co-a",
        scopeKey: "company:company-a",
        accountNameSnapshot: "甲公司",
        companyEntityId: "company-a",
        reason: "历史旧账补录",
        evidenceReference: "旧借条-001",
        createdByUserId: "finance",
        confirmedByUserId: "director",
        confirmedAt: new Date("2026-12-11T02:00:00.000Z"),
        idempotencyKey: `k-ol-bf-hist-${suffix}`,
        payloadFingerprint: "fp-ol-bf-hist"
      }
    });
    await tablesPrisma.outboundLoanRepayment.create({
      data: {
        id: "olr-http-1",
        code: "DWJHK-HTTP-001",
        status: "reversed",
        revision: 1,
        counterpartyKey: "person:赵包工头",
        borrowerKind: "person",
        borrowerNameSnapshot: "赵包工头",
        amountYuan: new Prisma.Decimal("8000.0000"),
        receivedOn: "2026-12-13",
        receiptChannel: "company",
        openingTreatment: "post_opening_add",
        anchorAsOfDate: "2026-12-01",
        accountId: "acc-co-a",
        scopeKey: "company:company-a",
        accountNameSnapshot: "甲公司",
        companyEntityId: "company-a",
        thirdPartyPayerEnabled: true,
        actualPayerName: "云泰劳务有限公司",
        thirdPartyPayerBasis: "代还确认函",
        evidenceReference: "收款回单-HK-1",
        registrationId: "reg-ol-repay",
        reversalRegistrationId: "reg-ol-repay-rev",
        createdByUserId: "finance",
        confirmedByUserId: "director",
        confirmedAt: new Date("2026-12-13T02:00:00.000Z"),
        reversedByUserId: "director",
        reversedAt: new Date("2026-12-13T05:00:00.000Z"),
        reversalReason: "收回冲销测试",
        idempotencyKey: `k-olr-http-${suffix}`,
        payloadFingerprint: "fp-olr-http"
      }
    });

    const accViewRes = await requestRaw("accountant", "/fund-accounts/company%3Acompany-a");
    expect(accViewRes.status).toBe(200);
    const accView = (await accViewRes.json()) as {
      ledgerEntries: Array<{
        businessKind: string;
        summary: string;
        detailPath: string | null;
        includedInOpening?: boolean;
      }>;
    };
    expect(accView.ledgerEntries.filter((e) => e.businessKind === "correction")).toHaveLength(0);
    expect(accView.ledgerEntries.some((e) => e.businessKind === "outbound_loan_disbursement" && e.detailPath === "/借款总台账/对外出借/ol-app-http-1")).toBe(true);
    expect(accView.ledgerEntries.some((e) => e.businessKind === "outbound_loan_disbursement_reversal")).toBe(true);
    expect(accView.ledgerEntries.some((e) => e.businessKind === "outbound_loan_repayment" && e.summary.includes("实际付款方：云泰劳务有限公司（第三方代还）"))).toBe(true);
    expect(accView.ledgerEntries.some((e) => e.businessKind === "outbound_loan_repayment_reversal")).toBe(true);
    expect(accView.ledgerEntries.some((e) => e.businessKind === "outbound_loan_disbursement" && e.includedInOpening === true && e.detailPath === "/借款总台账/补录已出借/ol-bf-hist-http")).toBe(true);

    // Default export folds included_in_opening (4 active rows + 1 header + 4 footer = 9)
    const foldedRes = await requestRaw(
      "accountant",
      "/fund-account-ledger/export.xlsx?scopeKey=company%3Acompany-a&businessKindGroup=outbound_loan"
    );
    expect(foldedRes.status).toBe(200);
    const wbFolded = new ExcelJS.Workbook();
    await wbFolded.xlsx.load(Buffer.from(await foldedRes.arrayBuffer()) as unknown as ExcelJS.Buffer);
    expect(wbFolded.getWorksheet("资金业务明细账")!.rowCount).toBe(9);

    // Explicit includeOpeningIncluded=true adds folded row with 0 balance change and keeps period subtotals unchanged
    const fullRes = await requestRaw(
      "accountant",
      "/fund-account-ledger/export.xlsx?scopeKey=company%3Acompany-a&businessKindGroup=outbound_loan&includeOpeningIncluded=true"
    );
    expect(fullRes.status).toBe(200);
    const wbFull = new ExcelJS.Workbook();
    await wbFull.xlsx.load(Buffer.from(await fullRes.arrayBuffer()) as unknown as ExcelJS.Buffer);
    const fullSheet = wbFull.getWorksheet("资金业务明细账")!;
    expect(fullSheet.rowCount).toBe(10);
    const changeCol = headerIndex("本次变动金额（元）");
    // Inflow = 5000 + 8000 = 13000; Outflow = -20000 - 2000 = -22000; Net = -9000 (ignoring folded 15000)
    expect(fullSheet.getRow(7).getCell(changeCol).value).toBe(13000);
    expect(fullSheet.getRow(8).getCell(changeCol).value).toBe(-22000);
    expect(fullSheet.getRow(9).getCell(changeCol).value).toBe(-9000);
  });

  it("renders & exports self-operated owner_direct_* ledger entries via HTTP with businessKindGroup=owner_direct and historical folding", async () => {
    const suffix = randomBytes(4).toString("hex");
    await tablesPrisma.registeredFundAccount.create({
      data: {
        id: "acc-co-a",
        scopeKey: "company:company-a",
        kind: "company",
        companyEntityId: "company-a",
        writeRevision: 3
      }
    });
    await tablesPrisma.fundAccountBalanceRegistration.create({
      data: {
        id: "reg-od-http-open",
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
        evidenceReference: "期初对账单",
        reconciliationNote: "期初余额",
        reason: "期初登记",
        idempotencyKey: `k-od-open-${suffix}`,
        payloadFingerprint: "fp-od-open",
        createdByUserId: "director",
        confirmedByUserId: "director",
        confirmedAt: new Date("2026-12-01T01:00:00.000Z")
      }
    });
    await tablesPrisma.fundAccountBalanceRegistration.create({
      data: {
        id: "reg-od-http-in",
        accountId: "acc-co-a",
        version: 2,
        kind: "owner_direct_receipt",
        status: "confirmed",
        previousRegistrationId: "reg-od-http-open",
        approvalInstanceId: null,
        balanceYuan: new Prisma.Decimal("350000.0000"),
        coveredExecutionIds: [],
        transferId: null,
        asOfDate: "2026-12-01",
        evidenceReference: "业主网银回单-001",
        reconciliationNote: "业主直付到账",
        reason: "水务局首笔工程款",
        idempotencyKey: `k-od-in-${suffix}`,
        payloadFingerprint: "fp-od-in",
        createdByUserId: "finance",
        confirmedByUserId: "finance",
        confirmedAt: new Date("2026-12-10T03:00:00.000Z")
      }
    });
    await tablesPrisma.fundAccountBalanceRegistration.create({
      data: {
        id: "reg-od-http-corr",
        accountId: "acc-co-a",
        version: 3,
        kind: "owner_direct_correction",
        status: "confirmed",
        previousRegistrationId: "reg-od-http-in",
        approvalInstanceId: null,
        balanceYuan: new Prisma.Decimal("320000.0000"),
        coveredExecutionIds: [],
        transferId: null,
        asOfDate: "2026-12-01",
        evidenceReference: "业主更正回单-002",
        reconciliationNote: "业主直付金额更正",
        reason: "调减 30000 元",
        idempotencyKey: `k-od-corr-${suffix}`,
        payloadFingerprint: "fp-od-corr",
        createdByUserId: "director",
        confirmedByUserId: "director",
        confirmedAt: new Date("2026-12-11T03:00:00.000Z")
      }
    });
    await tablesPrisma.projectUpstreamFundFact.create({
      data: {
        id: "fact-od-http-in",
        projectId: "project-a",
        factType: "owner_payment_to_company",
        entryKind: "original",
        adjustsFactId: null,
        effectDirection: "increase",
        occurredAt: new Date("2026-12-10T02:00:00.000Z"),
        amountCents: 25000000n,
        counterpartyName: "市水务局",
        companyEntityId: "company-a",
        affiliateCompanyContractId: null,
        affiliateSettlementFactId: null,
        invoiceRecordId: null,
        affiliateNameSnapshot: "甲公司",
        description: "水务局工程款到账",
        evidenceReference: "业主网银回单-001",
        fundOpeningTreatment: "post_opening_add",
        fundAnchorAsOfDate: "2026-12-01",
        fundAccountId: "acc-co-a",
        fundRegistrationId: "reg-od-http-in",
        fundBalanceSkippedReason: null,
        status: "confirmed",
        recordedByUserId: "finance",
        confirmedByUserId: "finance",
        confirmedAt: new Date("2026-12-10T03:00:00.000Z"),
        createdAt: new Date("2026-12-10T02:50:00.000Z")
      }
    });
    await tablesPrisma.projectUpstreamFundFact.create({
      data: {
        id: "fact-od-http-corr",
        projectId: "project-a",
        factType: "owner_payment_to_company",
        entryKind: "correction",
        adjustsFactId: "fact-od-http-in",
        effectDirection: "increase",
        occurredAt: new Date("2026-12-11T02:00:00.000Z"),
        amountCents: 22000000n,
        counterpartyName: "市水务局",
        companyEntityId: "company-a",
        affiliateCompanyContractId: null,
        affiliateSettlementFactId: null,
        invoiceRecordId: null,
        affiliateNameSnapshot: "甲公司",
        description: "更正业主直付调减 30000 元",
        evidenceReference: "业主更正回单-002",
        fundOpeningTreatment: "post_opening_add",
        fundAnchorAsOfDate: "2026-12-01",
        fundAccountId: "acc-co-a",
        fundRegistrationId: "reg-od-http-corr",
        fundBalanceSkippedReason: null,
        status: "confirmed",
        recordedByUserId: "director",
        confirmedByUserId: "director",
        confirmedAt: new Date("2026-12-11T03:00:00.000Z"),
        createdAt: new Date("2026-12-11T02:50:00.000Z")
      }
    });
    await tablesPrisma.projectUpstreamFundFact.create({
      data: {
        id: "fact-od-http-hist",
        projectId: "project-a",
        factType: "owner_payment_to_company",
        entryKind: "original",
        adjustsFactId: null,
        effectDirection: "increase",
        occurredAt: new Date("2026-11-20T02:00:00.000Z"),
        amountCents: 12000000n,
        counterpartyName: "市水务局",
        companyEntityId: "company-a",
        affiliateCompanyContractId: null,
        affiliateSettlementFactId: null,
        invoiceRecordId: null,
        affiliateNameSnapshot: "甲公司",
        description: "核对日前已含期初业主直付",
        evidenceReference: "历史业主回单-000",
        fundOpeningTreatment: "included_in_opening",
        fundAnchorAsOfDate: "2026-12-01",
        fundAccountId: "acc-co-a",
        fundRegistrationId: null,
        fundBalanceSkippedReason: "included_in_opening",
        status: "confirmed",
        recordedByUserId: "director",
        confirmedByUserId: "director",
        confirmedAt: new Date("2026-12-12T03:00:00.000Z"),
        createdAt: new Date("2026-12-12T02:50:00.000Z")
      }
    });

    const accViewRes = await requestRaw("accountant", "/fund-accounts/company%3Acompany-a");
    expect(accViewRes.status).toBe(200);
    const accView = (await accViewRes.json()) as {
      ledgerEntries: Array<{
        businessKind: string;
        summary: string;
        detailPath: string | null;
        includedInOpening?: boolean;
      }>;
    };
    expect(accView.ledgerEntries.some(
      (e) => e.businessKind === "owner_direct_receipt" && e.includedInOpening === false && e.detailPath === "/项目经营?projectId=project-a&tab=operations"
    )).toBe(true);
    expect(accView.ledgerEntries.some(
      (e) => e.businessKind === "owner_direct_correction" && e.summary.includes("市水务局")
    )).toBe(true);
    expect(accView.ledgerEntries.some(
      (e) => e.businessKind === "owner_direct_receipt" && e.includedInOpening === true && e.detailPath === "/项目经营?projectId=project-a&tab=operations"
    )).toBe(true);

    // Default export folds included_in_opening (2 active + 1 header + 4 footer = 7 rows)
    const foldedRes = await requestRaw(
      "accountant",
      "/fund-account-ledger/export.xlsx?scopeKey=company%3Acompany-a&businessKindGroup=owner_direct"
    );
    expect(foldedRes.status).toBe(200);
    const wbFolded = new ExcelJS.Workbook();
    await wbFolded.xlsx.load(Buffer.from(await foldedRes.arrayBuffer()) as unknown as ExcelJS.Buffer);
    expect(wbFolded.getWorksheet("资金业务明细账")!.rowCount).toBe(7);

    // Explicit includeOpeningIncluded=true shows historical row with 0 change and preserves subtotals
    const fullRes = await requestRaw(
      "accountant",
      "/fund-account-ledger/export.xlsx?scopeKey=company%3Acompany-a&businessKindGroup=owner_direct&includeOpeningIncluded=true"
    );
    expect(fullRes.status).toBe(200);
    const wbFull = new ExcelJS.Workbook();
    await wbFull.xlsx.load(Buffer.from(await fullRes.arrayBuffer()) as unknown as ExcelJS.Buffer);
    const fullSheet = wbFull.getWorksheet("资金业务明细账")!;
    expect(fullSheet.rowCount).toBe(8);
    const changeCol = headerIndex("本次变动金额（元）");
    expect(fullSheet.getRow(5).getCell(changeCol).value).toBe(250000);
    expect(fullSheet.getRow(6).getCell(changeCol).value).toBe(-30000);
    expect(fullSheet.getRow(7).getCell(changeCol).value).toBe(220000);
  });
});
