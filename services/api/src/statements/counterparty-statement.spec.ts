import { BadRequestException, ForbiddenException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PDFDocument } from "pdf-lib";
import {
  buildCounterpartyStatementHtml,
  buildStatementFooterTemplate,
  renderCounterpartyStatementPdf
} from "./counterparty-statement-pdf";
import { pdfPublicTextItems } from "../approval/approval-pdf-text.test-support";
import { sharedChromiumPool } from "../pdf/shared-chromium.service";
import {
  CounterpartyStatementService,
  resolveAsOfDateRange,
  resolveIncludeInvoicesFlag
} from "./counterparty-statement.service";
import { formatRmbUppercaseFromCents } from "./rmb-uppercase";

async function createMinimalPdfBuffer(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]);
  return Buffer.from(await doc.save());
}

describe("CounterpartyStatementService & PDF rendering", () => {
  const actor = {
    id: "user-finance",
    name: "财务总监 王芳",
    phone: "13800138999"
  };

  function buildFixture(roleKey = "finance_director") {
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      user: {
        findUnique: jest.fn().mockResolvedValue({ name: actor.name, phone: actor.phone })
      },
      contract: {
        findFirst: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "proj-1",
          ownerUserId: "user-contract-owner",
          code: "HT-2026-018",
          name: "成都项目钢筋采购合同",
          counterparty: "四川华兴建材有限公司",
          companyEntityName: "四川建工建设有限公司",
          contractTypeKey: "material_purchase",
          voidedAt: null
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "proj-1",
          name: "成都高新示范项目",
          code: "JGXM-001"
        })
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ userId: actor.id, positionId: "pos-1", projectId: null }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "pos-1", key: roleKey }])
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contractVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "ver-1",
          contractId: "contract-1",
          versionNo: 1,
          status: "effective",
          amountCents: 100_000_00n // ¥100,000.00
        })
      },
      contractSignedChange: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "chg-1",
            sequenceNo: 1,
            status: "approved",
            summary: "增加钢筋加工补充协议",
            amountDeltaYuan: new Prisma.Decimal("25000.5000"),
            reviewedAt: new Date("2026-06-15T04:00:00.000Z"),
            createdAt: new Date("2026-06-14T04:00:00.000Z")
          }
        ])
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "set-1",
            code: "JS-2026-001",
            periodLabel: "第一期进度结算",
            status: "partially_paid",
            amountCents: 80_000_00n,
            preparedByUserId: "user-other",
            periodEnd: new Date("2026-08-01T00:00:00.000Z"),
            createdAt: new Date("2026-08-01T00:00:00.000Z"),
            updatedAt: new Date("2026-08-02T00:00:00.000Z")
          }
        ])
      },
      signedContractSettlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "sset-1",
            number: "YSJS-2026-002",
            amountYuan: new Prisma.Decimal("20000.2500"),
            state: "confirmed",
            confirmationNo: 1n,
            reviewedAt: new Date("2026-09-10T00:00:00.000Z"),
            createdAt: new Date("2026-09-09T00:00:00.000Z")
          }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pay-1", code: "FK-2026-001", status: "paid" }
        ])
      },
      contractTakeover: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "exec-1",
            paymentRequestId: "pay-1",
            companyEntityNameSnapshot: "四川建工建设有限公司",
            amountCents: 60_000_00n,
            paidAt: new Date("2026-09-15T02:00:00.000Z"),
            voucherFileId: "file-voucher-1",
            createdAt: new Date("2026-09-15T02:00:00.000Z")
          },
          {
            id: "exec-2",
            paymentRequestId: "pay-1",
            companyEntityNameSnapshot: "四川建工建设有限公司",
            amountCents: 10_000_00n,
            paidAt: new Date("2026-10-05T02:00:00.000Z"),
            voucherFileId: null,
            createdAt: new Date("2026-10-05T02:00:00.000Z")
          }
        ])
      },
      projectProxyPayment: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentExecutionRefund: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ref-1",
            paymentExecutionId: "exec-2",
            amountCents: 5_000_00n,
            receivedAt: new Date("2026-10-08T00:00:00.000Z"),
            reason: "多付退回"
          }
        ])
      },
      invoiceRecord: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "inv-1",
            issueDate: new Date("2026-09-20T00:00:00.000Z"),
            invoiceNumber: "26512000000012345678",
            invoiceType: "vat_special",
            taxRateSnapshot: new Prisma.Decimal("13.000000"),
            totalAmountCents: 50_000_00n
          }
        ])
      },
      auditLog: {
        create: jest.fn().mockResolvedValue({})
      }
    };
    const projectVisibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"])
    };
    const service = new CounterpartyStatementService(prisma as never, projectVisibility as never);
    return { prisma, projectVisibility, service };
  }

  it("formats cent-exact RMB uppercase and parses includeInvoices flag accurately", () => {
    expect(formatRmbUppercaseFromCents(0n)).toBe("零元整");
    expect(formatRmbUppercaseFromCents(35_000_25n)).toBe("叁万伍仟元贰角伍分");
    expect(formatRmbUppercaseFromCents(125_000_00n)).toBe("壹拾贰万伍仟元整");
    expect(formatRmbUppercaseFromCents(-10_05n)).toBe("负壹拾元零伍分");
    expect(formatRmbUppercaseFromCents(50n)).toBe("伍角整");

    expect(resolveIncludeInvoicesFlag(undefined)).toBe(true);
    expect(resolveIncludeInvoicesFlag("true")).toBe(true);
    expect(resolveIncludeInvoicesFlag("false")).toBe(false);
    expect(resolveIncludeInvoicesFlag("0")).toBe(false);
    expect(() => resolveIncludeInvoicesFlag("invalid")).toThrow(BadRequestException);
  });

  it("computes cent-exact BigInt statement totals, reconciles payment rows with refunds, maps invoices, and records audit", async () => {
    const { prisma, service } = buildFixture("finance_director");

    const statement = await service.getStatement("HT-2026-018", actor, {
      asOfDate: "2026-12-10"
    });

    expect(statement.statementNo).toBe("DZD-HT-2026-018-20261210");
    expect(statement.partyA).toBe("四川建工建设有限公司");
    expect(statement.partyB).toBe("四川华兴建材有限公司");
    // Contract: 100,000.00 + 25,000.50 = 125,000.50
    expect(statement.summary.baseContractAmountCents).toBe("10000000");
    expect(statement.summary.supplementalTotalDeltaCents).toBe("2500050");
    expect(statement.summary.effectiveContractAmountCents).toBe("12500050");
    // Settlements: 80,000.00 + 20,000.25 = 100,000.25
    expect(statement.summary.cumulativeEffectiveSettlementCents).toBe("10000025");
    // Payments: 60,000 + 10,000 - 5,000 refund = 65,000.00
    expect(statement.summary.cumulativePaidCents).toBe("6500000");
    expect(statement.summary.refundedCents).toBe("500000");
    // Invoices: received 50,000.00 -> missing (paid - received) = 15,000.00, unbilled settled = 50,000.25
    expect(statement.summary.receivedInvoiceCents).toBe("5000000");
    expect(statement.summary.missingInvoiceCents).toBe("1500000");
    expect(statement.summary.unbilledSettledCents).toBe("5000025");
    // Payable unpaid: 100,000.25 - 65,000.00 = 35,000.25
    expect(statement.summary.payableUnpaidCents).toBe("3500025");
    expect(statement.summary.payableUnpaidUppercase).toBe("叁万伍仟元贰角伍分");
    // Remaining contract amount: 125,000.50 - 65,000.00 = 60,000.50
    expect(statement.summary.remainingContractAmountCents).toBe("6000050");

    // Payments include the refund as a negative row so row sum strictly equals cumulativePaidCents
    expect(statement.payments).toHaveLength(3);
    expect(statement.payments[2]).toMatchObject({
      paidDate: "2026-10-08",
      amountCents: "-500000",
      amountDisplay: "-5,000.00",
      source: "payment_refund",
      isRefund: true,
      paymentMethodSummary: "款项退回（多付退回）"
    });
    const paymentSum = statement.payments.reduce((acc, row) => acc + BigInt(row.amountCents), 0n);
    expect(paymentSum.toString()).toBe(statement.summary.cumulativePaidCents);

    expect(statement.invoices).toHaveLength(1);
    expect(statement.invoices[0]).toMatchObject({
      issueDate: "2026-09-20",
      invoiceNumber: "26512000000012345678",
      invoiceTypeLabel: "增值税专用发票",
      taxRateDisplay: "13%",
      amountDisplay: "50,000.00"
    });
    expect(statement.legalDeclarations).toHaveLength(5);

    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: actor.id,
        action: "contract.counterparty_statement.view",
        businessType: "contract",
        businessId: "contract-1"
      })
    });
  });

  it("rejects upstream receivable contracts so statements stay strictly downstream-only", async () => {
    const { prisma, service } = buildFixture("finance_director");
    prisma.contractVersion.findFirst.mockResolvedValue({
      id: "ver-up-1",
      contractId: "contract-1",
      versionNo: 1,
      status: "effective",
      signingSubjectType: "upward",
      companyEntityIdSnapshot: "co-1",
      affiliateAssignmentId: "aff-1",
      affiliateBusinessPartyVersionId: "bpv-1",
      amountCents: 500_000_00n
    });
    await expect(service.getStatement("HT-2026-018", actor)).rejects.toThrow(
      "当前仅支持下游分包/材料付款合同生成《工程款对账单》"
    );
  });

  it("enforces project visibility, sensitive financial RBAC, effective contract rule, and valid asOfDate", async () => {
    const invisible = buildFixture("chairman");
    invisible.projectVisibility.visibleProjectIds.mockResolvedValue([]);
    await expect(invisible.service.getStatement("HT-2026-018", actor)).rejects.toBeInstanceOf(
      NotFoundException
    );

    const unauthorized = buildFixture("contract_staff");
    await expect(unauthorized.service.getStatement("HT-2026-018", actor)).rejects.toBeInstanceOf(
      ForbiddenException
    );

    const foreignDraft = buildFixture("chairman");
    foreignDraft.prisma.contractVersion.findFirst.mockResolvedValue(null);
    await expect(foreignDraft.service.getStatement("HT-2026-018", actor)).rejects.toBeInstanceOf(
      NotFoundException
    );

    const ownNonEffective = buildFixture("chairman");
    ownNonEffective.prisma.contract.findFirst.mockResolvedValue({
      id: "contract-1",
      projectId: "proj-1",
      ownerUserId: actor.id,
      code: "HT-2026-018",
      name: "自有非生效合同",
      counterparty: "四川华兴建材有限公司",
      companyEntityName: "四川建工建设有限公司",
      contractTypeKey: "material_purchase",
      voidedAt: null
    });
    ownNonEffective.prisma.contractVersion.findFirst.mockResolvedValue(null);
    await expect(ownNonEffective.service.getStatement("HT-2026-018", actor)).rejects.toBeInstanceOf(
      BadRequestException
    );

    expect(() => resolveAsOfDateRange("2026-02-30")).toThrow(BadRequestException);
    expect(() => resolveAsOfDateRange("not-a-date")).toThrow(BadRequestException);
  });

  it("escapes HTML, omits internal-only fields and watermarks, supports includeInvoices toggle, and records audit", async () => {
    const { prisma, service } = buildFixture("chairman");
    prisma.contract.findFirst.mockResolvedValue({
      id: "contract-1",
      projectId: "proj-1",
      code: "HT-2026-018",
      name: "钢筋合同 <script>alert(1)</script>",
      counterparty: "华兴建材",
      companyEntityName: "建工公司",
      contractTypeKey: "material_purchase",
      voidedAt: null
    });

    let capturedHtml = "";
    const blankPdf = await createMinimalPdfBuffer();
    const { buffer, filename, statement } = await service.generateStatementPdf("HT-2026-018", actor, {
      asOfDate: "2026-12-10",
      includeInvoices: true,
      renderHtmlToPdf: async (html) => {
        capturedHtml = html;
        return blankPdf;
      }
    });

    expect(filename).toBe("工程款对账单_HT-2026-018_2026-12-10.pdf");
    expect(capturedHtml).not.toContain("<script>");
    expect(capturedHtml).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(capturedHtml).toContain("甲方核对确认（盖章）");
    expect(capturedHtml).toContain("乙方核对确认（盖章）");
    expect(capturedHtml).toContain("对账口径与双方确认声明");
    expect(capturedHtml).toContain("已收合规发票明细");
    expect(capturedHtml).toContain("26512000000012345678");
    expect(capturedHtml).toContain(statement.summary.payableUnpaidUppercase);
    // External document must NEVER expose internal voucher/correction/watermark wording
    expect(capturedHtml).not.toContain("待补凭证");
    expect(capturedHtml).not.toContain("已上传凭证");
    expect(capturedHtml).not.toContain("已财务更正");
    expect(capturedHtml).not.toContain("FK-2026-001");
    expect(capturedHtml).not.toContain("内部机密");
    expect(buffer.subarray(0, 5).toString("latin1")).toBe("%PDF-");

    // When includeInvoices=false, invoice detail section is omitted cleanly
    const noInvHtml = buildCounterpartyStatementHtml(statement, { includeInvoices: false });
    expect(noInvHtml).not.toContain("已收合规发票明细");
    expect(noInvHtml).not.toContain("26512000000012345678");

    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: actor.id,
        action: "contract.counterparty_statement.pdf"
      })
    });
  });

  it("uses real proxy payer name and hides supplemental section when empty", async () => {
    const { prisma, service } = buildFixture("finance_director");
    prisma.contractSignedChange.findMany.mockResolvedValue([]);
    prisma.projectProxyPayment.findMany.mockResolvedValue([
      {
        id: "proxy-1",
        paidAt: new Date("2026-09-25T00:00:00.000Z"),
        createdAt: new Date("2026-09-25T00:00:00.000Z"),
        amountCents: 15_000_00n,
        affiliateNameSnapshot: "中建西南总承包有限公司",
        generalContractorName: "总包方",
        description: "业主专户直付"
      }
    ]);

    const statement = await service.getStatement("HT-2026-018", actor, { asOfDate: "2026-12-10" });
    const proxyRow = statement.payments.find((row) => row.source === "project_proxy_payment");
    expect(proxyRow).toMatchObject({
      payerCompanyName: "中建西南总承包有限公司",
      paymentMethodSummary: "项目代付（业主专户直付）",
      amountDisplay: "15,000.00"
    });

    const html = buildCounterpartyStatementHtml(statement);
    expect(html).not.toContain("已生效补充协议明细");
    expect(html).toContain("二、累计已生效结算明细");
    expect(html).toContain("三、累计已付工程款明细");
    expect(html).toContain("中建西南总承包有限公司");
  });

  it("excludes historical_takeover HT-OPEN-* settlement rows and uses clean external opening labels", async () => {
    const { prisma, service } = buildFixture("finance_director");
    prisma.settlement.findMany.mockResolvedValue([
      {
        id: "set-open-1",
        code: "HT-OPEN-tk-1",
        periodLabel: "历史期初",
        status: "effective",
        amountCents: 50_000_00n,
        preparedByUserId: null,
        sourceType: "historical_takeover",
        sourceTakeoverId: "tk-1",
        periodEnd: new Date("2026-06-01T00:00:00.000Z"),
        createdAt: new Date("2026-06-01T00:00:00.000Z"),
        updatedAt: new Date("2026-06-01T00:00:00.000Z")
      },
      {
        id: "set-sys-1",
        code: "JS-2026-001",
        periodLabel: "第一期进度结算",
        status: "effective",
        amountCents: 30_000_00n,
        preparedByUserId: "user-other",
        sourceType: "system",
        sourceTakeoverId: null,
        periodEnd: new Date("2026-08-01T00:00:00.000Z"),
        createdAt: new Date("2026-08-01T00:00:00.000Z"),
        updatedAt: new Date("2026-08-02T00:00:00.000Z")
      }
    ]);
    prisma.signedContractSettlement.findMany.mockResolvedValue([]);
    prisma.paymentRequest.findMany.mockResolvedValue([]);
    prisma.contractTakeover.findFirst.mockResolvedValue({
      id: "tk-1",
      historicalInitialSettlementId: "set-open-1",
      historicalSettledCents: 50_000_00n,
      historicalPaidCents: 35_000_00n,
      historicalAdvancePaidCents: 5_000_00n,
      historicalProxyPaidCents: 0n,
      historicalBalanceConfirmedAt: new Date("2026-06-01T00:00:00.000Z")
    });

    const statement = await service.getStatement("HT-2026-018", actor, { asOfDate: "2026-12-10" });

    expect(statement.summary.cumulativeEffectiveSettlementCents).toBe("8000000");
    expect(statement.settlements.map((item) => item.code)).toEqual(["期初确认", "JS-2026-001"]);
    expect(statement.settlements[0].periodLabel).toBe("前期累计确认结算（期初）");
    expect(statement.payments[0].paymentMethodSummary).toBe("前期累计已付工程款（期初）");
    expect(statement.summary.cumulativePaidCents).toBe("4000000");
    expect(statement.summary.payableUnpaidCents).toBe("4000000");
  });

  it("does not double-count historicalAdvancePaidCents for takeoverLevel='NONE' where historicalPaidCents already includes advances", async () => {
    const { service, prisma } = buildFixture("finance_director");
    prisma.settlement.findMany.mockResolvedValue([]);
    prisma.signedContractSettlement.findMany.mockResolvedValue([]);
    prisma.paymentRequest.findMany.mockResolvedValue([]);
    prisma.contractTakeover.findFirst.mockResolvedValue({
      id: "tk-none",
      takeoverLevel: "NONE",
      historicalInitialSettlementId: null,
      historicalSettledCents: 60_000_00n,
      historicalPaidCents: 50_000_00n,
      historicalAdvancePaidCents: 10_000_00n,
      historicalProxyPaidCents: 0n,
      historicalBalanceConfirmedAt: new Date("2026-06-01T00:00:00.000Z")
    });

    const statement = await service.getStatement("HT-2026-018", actor, { asOfDate: "2026-12-10" });

    expect(statement.summary.cumulativePaidCents).toBe("5000000");
    expect(statement.summary.payableUnpaidCents).toBe("1000000");
  });

  it("enforces a hard timeout on page.pdf() so a hung Chromium render closes page and frees the pool", async () => {
    const { service } = buildFixture("chairman");
    const statement = await service.getStatement("HT-2026-018", actor, { asOfDate: "2026-12-10" });
    const blankPdf = await createMinimalPdfBuffer();
    const closeHungPage = jest.fn().mockResolvedValue(undefined);
    let inFlight = 0;

    const fakePool = {
      withContext: jest.fn(async (run: (context: unknown) => Promise<Buffer>) => {
        inFlight += 1;
        try {
          if (inFlight > 1) throw new Error("Pool leaked");
          const fakeContext = {
            newPage: jest.fn().mockResolvedValue({
              route: jest.fn().mockResolvedValue(undefined),
              setContent: jest.fn().mockResolvedValue(undefined),
              pdf: jest.fn(() => new Promise(() => undefined)),
              close: closeHungPage
            })
          };
          return await run(fakeContext);
        } finally {
          inFlight -= 1;
        }
      })
    };

    await expect(
      renderCounterpartyStatementPdf(statement, {
        chromiumPool: fakePool as never,
        pdfTimeoutMs: 40
      })
    ).rejects.toThrow(ServiceUnavailableException);
    expect(closeHungPage).toHaveBeenCalledTimes(1);
    expect(inFlight).toBe(0);

    const healthyPool = {
      withContext: jest.fn(async (run: (context: unknown) => Promise<Buffer>) => {
        const fakeContext = {
          newPage: jest.fn().mockResolvedValue({
            route: jest.fn().mockResolvedValue(undefined),
            setContent: jest.fn().mockResolvedValue(undefined),
            pdf: jest.fn().mockResolvedValue(blankPdf),
            close: jest.fn().mockResolvedValue(undefined)
          })
        };
        return run(fakeContext);
      })
    };
    const recovered = await renderCounterpartyStatementPdf(statement, {
      chromiumPool: healthyPool as never,
      pdfTimeoutMs: 500
    });
    expect(recovered.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  });

  it("P0-8: uses effectiveVersion.affiliateNameSnapshot / companyEntityNameSnapshot instead of falling back to project.name", async () => {
    const affiliateFixture = buildFixture("finance_director");
    affiliateFixture.prisma.contract.findFirst.mockResolvedValue({
      id: "contract-aff",
      projectId: "proj-1",
      ownerUserId: "user-contract-owner",
      code: "HT-BW-2026-001",
      name: "表外钢筋分包合同",
      counterparty: "成都下游供应商",
      companyEntityName: null,
      contractTypeKey: "material_purchase",
      voidedAt: null
    });
    affiliateFixture.prisma.contractVersion.findFirst.mockResolvedValue({
      id: "ver-aff-1",
      contractId: "contract-aff",
      versionNo: 1,
      status: "effective",
      signingSubjectType: "affiliate",
      affiliateAssignmentId: "aff-1",
      affiliateNameSnapshot: "中建表外总包施工企业",
      companyEntityNameSnapshot: null,
      amountCents: 100_000_00n
    });
    const affiliateStatement = await affiliateFixture.service.getStatement("HT-BW-2026-001", actor, {
      asOfDate: "2026-12-10"
    });
    expect(affiliateStatement.partyA).toBe("中建表外总包施工企业");
    expect(affiliateStatement.partyA).not.toBe("成都高新示范项目");
    expect(affiliateStatement.partyB).toBe("成都下游供应商");

    const insideFixture = buildFixture("finance_director");
    insideFixture.prisma.contract.findFirst.mockResolvedValue({
      id: "contract-in",
      projectId: "proj-1",
      ownerUserId: "user-contract-owner",
      code: "HT-BN-2026-002",
      name: "表内材料采购合同",
      counterparty: "四川建材公司",
      companyEntityName: null,
      contractTypeKey: "material_purchase",
      voidedAt: null
    });
    insideFixture.prisma.contractVersion.findFirst.mockResolvedValue({
      id: "ver-in-1",
      contractId: "contract-in",
      versionNo: 1,
      status: "effective",
      signingSubjectType: "our_company",
      companyEntityIdSnapshot: "co-1",
      companyEntityNameSnapshot: "云南建工智管工程有限公司",
      affiliateNameSnapshot: null,
      amountCents: 100_000_00n
    });
    const insideStatement = await insideFixture.service.getStatement("HT-BN-2026-002", actor, {
      asOfDate: "2026-12-10"
    });
    expect(insideStatement.partyA).toBe("云南建工智管工程有限公司");
    expect(insideStatement.partyA).not.toBe("成都高新示范项目");
    expect(insideStatement.partyB).toBe("四川建材公司");
  });

  it("reflects confirmed PaymentExecutionCorrection totals and presents clean cash/offset breakdowns without internal wording (P0-5)", async () => {
    const { prisma, service } = buildFixture("finance_director");
    (prisma as Record<string, unknown>).paymentExecutionCorrection = {
      findMany: jest.fn().mockResolvedValue([
        {
          id: "corr-1",
          paymentExecutionId: "exec-1",
          status: "confirmed",
          originalAmountCents: 60_000_00n,
          correctedAmountCents: 55_000_00n,
          amountDeltaCents: -5_000_00n,
          originalPaidAt: new Date("2026-09-15T02:00:00.000Z"),
          correctedPaidAt: new Date("2026-09-16T00:00:00.000Z"),
          confirmedAt: new Date("2026-09-18T00:00:00.000Z")
        }
      ])
    };
    (prisma as Record<string, unknown>).paymentExecutionOutboundLoanOffset = {
      findMany: jest.fn().mockResolvedValue([
        {
          paymentExecutionId: "exec-1",
          cashPaidCents: 35_000_00n,
          offsetAmountCents: 20_000_00n,
          borrowerNameSnapshot: "四川华兴建材有限公司",
          status: "confirmed"
        },
        {
          paymentExecutionId: "exec-2",
          cashPaidCents: 0n,
          offsetAmountCents: 10_000_00n,
          borrowerNameSnapshot: "四川华兴建材有限公司",
          status: "confirmed"
        }
      ])
    };

    const statement = await service.getStatement("HT-2026-018", actor, {
      asOfDate: "2026-12-10"
    });

    // Effective executions: 55,000 (corrected from 60,000) + 10,000 - 5,000 refund = 60,000.00
    expect(statement.summary.cumulativePaidCents).toBe("6000000");
    expect(statement.summary.payableUnpaidCents).toBe("4000025");
    expect(statement.summary.remainingContractAmountCents).toBe("6500050");

    expect(statement.payments[0]).toMatchObject({
      id: "exec-1",
      paidDate: "2026-09-16",
      payerCompanyName: "四川建工建设有限公司",
      amountCents: "5500000",
      offsetAmountCents: "2000000"
    });
    expect(statement.payments[0].paymentMethodSummary).toContain("借款抵扣 ¥20,000.00");
    expect(statement.payments[0].payerCompanyName).not.toContain("已财务更正");

    expect(statement.payments[1]).toMatchObject({
      id: "exec-2",
      amountCents: "1000000",
      cashPaidCents: "0",
      offsetAmountCents: "1000000",
      paymentMethodSummary: "全额借款抵扣 ¥10,000.00"
    });

    const html = buildCounterpartyStatementHtml(statement);
    expect(html).toContain("全额借款抵扣 ¥10,000.00");
    expect(html).toContain("借款抵扣 ¥20,000.00");
    expect(html).not.toContain("已财务更正");
    expect(html).not.toContain("待补凭证");
  });

  it("applies historicalAdvanceDeductedCents, historicalRetentionWithheld/Released, negative settlement payableAmountCents=0n, direct contract proxy payment, and red/outbound invoices accurately", async () => {
    const { prisma, service } = buildFixture("finance_director");
    prisma.signedContractSettlement.findMany.mockResolvedValue([]);
    prisma.paymentRequest.findMany.mockResolvedValue([]);
    prisma.paymentExecution.findMany.mockResolvedValue([]);
    prisma.paymentExecutionRefund.findMany.mockResolvedValue([]);
    prisma.contractTakeover.findFirst.mockResolvedValue({
      id: "tk-full",
      takeoverLevel: "FULL",
      historicalInitialSettlementId: null,
      historicalSettledCents: 100_000_00n,
      historicalPaidCents: 40_000_00n,
      historicalAdvancePaidCents: 20_000_00n,
      historicalAdvanceDeductedCents: 15_000_00n, // net outside advance = 5,000
      historicalRetentionWithheldCents: 10_000_00n,
      historicalRetentionReleasedCents: 3_000_00n, // net unreleased retention = 7,000
      historicalProxyPaidCents: 2_000_00n,
      historicalBalanceConfirmedAt: new Date("2026-06-01T00:00:00.000Z")
    });
    prisma.settlement.findMany.mockResolvedValue([
      {
        id: "set-neg",
        code: "JS-NEG-001",
        periodLabel: "扣减核调结算",
        status: "effective",
        amountCents: -10_000_00n,
        payableAmountCents: 0n, // legacy negative settlement stored 0n
        preparedByUserId: "user-other",
        periodEnd: new Date("2026-08-01T00:00:00.000Z"),
        createdAt: new Date("2026-08-01T00:00:00.000Z"),
        updatedAt: new Date("2026-08-01T00:00:00.000Z")
      }
    ]);
    prisma.projectProxyPayment.findMany.mockResolvedValue([
      {
        id: "proxy-direct",
        contractId: "contract-1",
        settlementId: null,
        paidAt: new Date("2026-09-01T00:00:00.000Z"),
        createdAt: new Date("2026-09-01T00:00:00.000Z"),
        amountCents: 8_000_00n,
        affiliateNameSnapshot: "总包直付公司",
        description: "合同直挂代付"
      }
    ]);
    (prisma as Record<string, unknown>).temporaryContractAdvanceContractConversion = {
      findMany: jest.fn().mockResolvedValue([
        {
          id: "conv-1",
          amountCents: 5_000_00n,
          convertedAt: new Date("2026-09-05T00:00:00.000Z"),
          note: "补签转挂",
          advance: {
            id: "tca-1",
            code: "ZFK-2026-001",
            payerCompanyNameSnapshot: "四川建工建设有限公司"
          }
        }
      ])
    };
    prisma.invoiceRecord.findMany.mockResolvedValue([
      {
        id: "inv-blue",
        issueDate: new Date("2026-09-20T00:00:00.000Z"),
        invoiceNumber: "BLUE-001",
        invoiceType: "vat_special",
        direction: "inbound",
        sourceBusinessType: "global_clearing_invoice",
        taxRateSnapshot: new Prisma.Decimal("13.000000"),
        totalAmountCents: 50_000_00n
      },
      {
        id: "inv-red",
        issueDate: new Date("2026-09-25T00:00:00.000Z"),
        invoiceNumber: "RED-001",
        invoiceType: "vat_special",
        direction: "inbound",
        sourceBusinessType: "global_clearing_invoice_red",
        taxRateSnapshot: new Prisma.Decimal("13.000000"),
        totalAmountCents: 12_000_00n
      },
      {
        id: "inv-out",
        issueDate: new Date("2026-09-26T00:00:00.000Z"),
        invoiceNumber: "OUT-001",
        invoiceType: "vat_special",
        direction: "outbound",
        sourceBusinessType: "global_clearing_invoice",
        taxRateSnapshot: new Prisma.Decimal("13.000000"),
        totalAmountCents: 99_000_00n
      }
    ]);

    const statement = await service.getStatement("HT-2026-018", actor, { asOfDate: "2026-12-10" });
    // Settled: 100,000 - 10,000 = 90,000
    expect(statement.summary.cumulativeEffectiveSettlementCents).toBe("9000000");
    // Retention: 7,000 (historical) + 0 (negative settlement did NOT distort retention!) = 7,000
    expect(statement.summary.retentionWithheldCents).toBe("700000");
    // Payable: (100,000 - 7,000) + (-10,000) = 83,000
    expect(statement.summary.cumulativePayableCents).toBe("8300000");
    // Paid: historical(40,000 + 5,000 net advance + 2,000 proxy = 47,000) + direct proxy(8,000) + temp advance conv(5,000) = 60,000
    expect(statement.summary.cumulativePaidCents).toBe("6000000");
    // Unpaid payable: 83,000 - 60,000 = 23,000
    expect(statement.summary.payableUnpaidCents).toBe("2300000");
    // Received invoices: 50,000 - 12,000 (red) = 38,000 (outbound 99,000 ignored)
    expect(statement.summary.receivedInvoiceCents).toBe("3800000");
    expect(statement.summary.missingInvoiceCents).toBe("2200000"); // 60,000 - 38,000
    expect(statement.invoices).toHaveLength(2);
    expect(statement.invoices[1]).toMatchObject({
      invoiceNumber: "RED-001",
      invoiceTypeLabel: "增值税专用发票（红字冲减）",
      amountCents: "-1200000"
    });
  });

  it("rejects incomplete upward contracts even when downstreamContractRelationship classifies them as unclassified", async () => {
    const { prisma, service } = buildFixture("finance_director");
    prisma.contractVersion.findFirst.mockResolvedValue({
      id: "ver-up-incomplete",
      contractId: "contract-1",
      versionNo: 1,
      status: "effective",
      signingSubjectType: "upward",
      amountCents: 100_000_00n
    });
    await expect(service.getStatement("HT-2026-018", actor)).rejects.toThrow(
      "当前仅支持下游分包/材料付款合同生成《工程款对账单》"
    );
  });

  it("integrates Wave 2 contract invoice receipts, opening historicalInvoicedCents, and SignedContractSettlement retention/deductions into statement & HTML", async () => {
    const { prisma, service } = buildFixture("finance_director");
    prisma.settlement.findMany.mockResolvedValue([]);
    prisma.signedContractSettlement.findMany.mockResolvedValue([
      {
        id: "sset-w2",
        number: "YSJS-2026-W2",
        settlementCategory: "final",
        grossAmountYuan: new Prisma.Decimal("105000.0000"),
        deductionAmountYuan: new Prisma.Decimal("5000.0000"),
        amountYuan: new Prisma.Decimal("100000.0000"),
        retentionWithheldYuan: new Prisma.Decimal("5000.0000"),
        retentionReleasedYuan: new Prisma.Decimal("0.0000"),
        payableAmountYuan: new Prisma.Decimal("95000.0000"),
        state: "confirmed",
        confirmationNo: 2n,
        reviewedAt: new Date("2026-09-10T00:00:00.000Z"),
        createdAt: new Date("2026-09-09T00:00:00.000Z")
      }
    ]);
    prisma.paymentExecution.findMany.mockResolvedValue([
      {
        id: "exec-w2",
        paymentRequestId: "pay-1",
        companyEntityNameSnapshot: "四川建工建设有限公司",
        amountCents: 80_000_00n,
        paidAt: new Date("2026-09-20T02:00:00.000Z"),
        voucherFileId: "file-v",
        createdAt: new Date("2026-09-20T02:00:00.000Z")
      }
    ]);
    prisma.paymentExecutionRefund.findMany.mockResolvedValue([]);
    (prisma.contractTakeover as Record<string, jest.Mock>).findMany = jest.fn().mockResolvedValue([
      {
        id: "tk-w2",
        contractId: "contract-1",
        historicalInvoicedCents: 20_000_00n
      }
    ]);
    prisma.contractTakeover.findFirst.mockResolvedValue({
      id: "tk-w2",
      takeoverLevel: "NONE",
      historicalInitialSettlementId: null,
      historicalSettledCents: 0n,
      historicalPaidCents: 0n,
      historicalAdvancePaidCents: 0n,
      historicalAdvanceDeductedCents: 0n,
      historicalRetentionWithheldCents: 0n,
      historicalRetentionReleasedCents: 0n,
      historicalProxyPaidCents: 0n,
      historicalInvoicedCents: 20_000_00n,
      historicalBalanceConfirmedAt: new Date("2026-05-01T00:00:00.000Z")
    });
    (prisma as Record<string, unknown>).contractInvoiceReceipt = {
      findMany: jest.fn().mockResolvedValue([
        {
          id: "rcpt-1",
          contractId: "contract-1",
          entryKind: "receipt",
          invoiceType: "vat_special",
          invoiceNumber: "FP-W2-001",
          invoiceDate: new Date("2026-09-22T00:00:00.000Z"),
          amountCents: 45_000_00n,
          taxRateBps: 1300
        },
        {
          id: "rcpt-2",
          contractId: "contract-1",
          entryKind: "red_offset",
          invoiceType: "vat_special",
          invoiceNumber: "FP-W2-RED",
          invoiceDate: new Date("2026-09-25T00:00:00.000Z"),
          amountCents: -5_000_00n,
          taxRateBps: 1300
        }
      ])
    };
    prisma.invoiceRecord.findMany.mockResolvedValue([
      {
        id: "inv-legacy-1",
        sourceBusinessId: "contract-1",
        issueDate: new Date("2026-09-18T00:00:00.000Z"),
        invoiceNumber: "LEG-001",
        invoiceType: "vat_general",
        direction: "inbound",
        sourceBusinessType: "global_clearing_invoice",
        taxRateSnapshot: new Prisma.Decimal("3.000000"),
        totalAmountCents: 10_000_00n
      }
    ]);

    const statement = await service.getStatement("HT-2026-018", actor, { asOfDate: "2026-12-10" });

    // Decision 3: SignedContractSettlement retention & payable reflected in row & summary
    expect(statement.hasRetentionWithheld).toBe(true);
    expect(statement.settlements).toHaveLength(1);
    expect(statement.settlements[0]).toMatchObject({
      code: "YSJS-2026-W2",
      periodLabel: "双方签认结算单（最终结算）",
      amountCents: "10000000",
      payableAmountCents: "9500000",
      retentionWithheldCents: "500000",
      deductionAmountCents: "500000"
    });
    expect(statement.summary.cumulativeEffectiveSettlementCents).toBe("10000000");
    expect(statement.summary.retentionWithheldCents).toBe("500000");
    expect(statement.summary.cumulativePayableCents).toBe("9500000");
    expect(statement.summary.payableUnpaidCents).toBe("1500000"); // 95,000 - 80,000

    // Decision 2: opening (20k) + receipts (45k - 5k = 40k) + legacy (10k) = 70k
    expect(statement.summary.receivedInvoiceCents).toBe("7000000");
    expect(statement.summary.missingInvoiceCents).toBe("1000000"); // 80k paid - 70k invoiced
    expect(statement.summary.unbilledSettledCents).toBe("3000000"); // 100k settled - 70k invoiced
    expect(statement.invoices).toHaveLength(4);
    const invoiceSum = statement.invoices.reduce((acc, row) => acc + BigInt(row.amountCents), 0n);
    expect(invoiceSum.toString()).toBe(statement.summary.receivedInvoiceCents);

    const html = buildCounterpartyStatementHtml(statement);
    expect(html).toContain("扣留质保金（元）");
    expect(html).toContain("5,000.00");
    expect(html).toContain("95,000.00");
    expect(html).toContain("FP-W2-001");
    expect(html).toContain("前期累计已收发票（期初）");
  });

  it("rejects #682 Option A historical upward, v2 changed historical upward (via takeover root), and bridged change_supplement carrier", async () => {
    // 1. #682 Option A historical upward contract
    const optA = buildFixture("finance_director");
    optA.prisma.contractVersion.findFirst.mockResolvedValue({
      id: "ver-up-opt-a",
      contractId: "contract-1",
      versionNo: 1,
      status: "effective",
      signingSubjectType: "our_company",
      companyEntityIdSnapshot: "co-a",
      amountCents: 100_000_00n,
      draftData: {
        historicalTakeover: true,
        relationship: "upward",
        historicalUpwardAuthority: { companyEntityId: "co-a" }
      }
    });
    await expect(optA.service.getStatement("HT-2026-018", actor)).rejects.toThrow(
      "当前仅支持下游分包/材料付款合同生成《工程款对账单》"
    );

    // 2. v2 changed historical upward contract (v2 draftData wiped; root v1 carries upward flag)
    const v2Upward = buildFixture("finance_director");
    v2Upward.prisma.contractVersion.findFirst.mockResolvedValue({
      id: "ver-up-v2",
      contractId: "contract-1",
      versionNo: 2,
      status: "effective",
      signingSubjectType: "our_company",
      companyEntityIdSnapshot: "co-a",
      amountCents: 120_000_00n,
      draftData: {}
    });
    (v2Upward.prisma.contractTakeover as Record<string, jest.Mock>).findMany = jest
      .fn()
      .mockResolvedValue([{ contractId: "contract-1", contractVersionId: "ver-up-v1-root" }]);
    (v2Upward.prisma.contractVersion as Record<string, jest.Mock>).findMany = jest
      .fn()
      .mockResolvedValue([
        {
          id: "ver-up-v1-root",
          draftData: {
            historicalTakeover: true,
            relationship: "upward",
            historicalUpwardAuthority: { companyEntityId: "co-a" }
          }
        }
      ]);
    await expect(v2Upward.service.getStatement("HT-2026-018", actor)).rejects.toThrow(
      "当前仅支持下游分包/材料付款合同生成《工程款对账单》"
    );

    // 3. Bridged change_supplement carrier
    const bridged = buildFixture("finance_director");
    bridged.prisma.contract.findFirst.mockResolvedValue({
      id: "contract-bridged",
      projectId: "proj-1",
      ownerUserId: "user-contract-owner",
      code: "HT-BC-2026-001",
      name: "已并入补充协议载体",
      counterparty: "四川华兴建材有限公司",
      companyEntityName: "四川建工建设有限公司",
      contractTypeKey: "change_supplement",
      voidedAt: null
    });
    bridged.prisma.contractVersion.findFirst.mockResolvedValue({
      id: "ver-bridged",
      contractId: "contract-bridged",
      versionNo: 1,
      status: "effective",
      signingSubjectType: "our_company",
      companyEntityIdSnapshot: "co-a",
      amountCents: 20_000_00n,
      draftData: {
        simpleOriginalContractConvergence: {
          originalContractId: "contract-1",
          originalVersionId: "ver-1",
          signedChangeId: "chg-1"
        }
      }
    });
    await expect(bridged.service.getStatement("HT-BC-2026-001", actor)).rejects.toThrow(
      "变更补充协议载体"
    );
  });

  it("calibrates statement footer to 7.5pt isolated-frame font stack, enables line-break: strict and Latin-first stack, and preserves zero internal watermark in real Chromium PDF", async () => {
    const footer = buildStatementFooterTemplate();
    expect(footer).toContain("font-size:7.5pt");
    expect(footer).not.toContain("8.5px");
    expect(footer).toContain("Noto Sans CJK SC");
    expect(footer).toContain("Noto Sans SC");
    expect(footer.indexOf("Noto Sans CJK SC")).toBeLessThan(footer.indexOf("Noto Sans SC"));
    expect(footer).toContain("Inter");
    expect(footer).toContain("pageNumber");
    expect(footer).toContain("totalPages");
    expect(footer).not.toContain("内部");
    expect(footer).not.toContain("严禁外传");

    const { service } = buildFixture("finance_director");
    const statement = await service.getStatement("HT-2026-018", actor, { asOfDate: "2026-12-10" });
    const html = buildCounterpartyStatementHtml(statement);
    expect(html).toContain("line-break: strict;");
    expect(html).toContain("orphans: 3;");
    expect(html).toContain("widows: 3;");
    expect(html).toContain('"JG PDF Inter"');
    expect(html).toContain("tabular-nums lining-nums");
    const bodyFontMatch = html.match(/body\s*\{[^}]*font-family:\s*([^;]+);/u);
    expect(bodyFontMatch).not.toBeNull();
    expect(bodyFontMatch![1].indexOf("Noto Sans CJK SC")).toBeGreaterThan(-1);
    expect(bodyFontMatch![1].indexOf("Noto Sans CJK SC")).toBeLessThan(
      bodyFontMatch![1].indexOf("Noto Sans SC")
    );
    const titleFontMatch = html.match(/\.doc-title\s*\{[^}]*font-family:\s*([^;]+);/u);
    expect(titleFontMatch).not.toBeNull();
    expect(titleFontMatch![1].indexOf("Noto Serif CJK SC")).toBeGreaterThan(-1);
    expect(titleFontMatch![1].indexOf("Noto Serif CJK SC")).toBeLessThan(
      titleFontMatch![1].indexOf("Noto Sans CJK SC")
    );
    expect(titleFontMatch![1].indexOf("Noto Sans CJK SC")).toBeLessThan(
      titleFontMatch![1].indexOf("Noto Sans SC")
    );

    try {
      const pdfBytes = await renderCounterpartyStatementPdf(statement);
      const doc = await PDFDocument.load(pdfBytes);
      expect(doc.getPageCount()).toBeGreaterThanOrEqual(1);
      expect(doc.getPage(0).getWidth()).toBeCloseTo(595.28, 0);
      expect(doc.getPage(0).getHeight()).toBeCloseTo(841.89, 0);

      const compact = pdfPublicTextItems(pdfBytes)
        .map((item) => item.text)
        .join("")
        .replace(/\s+/gu, "");
      expect(compact).toContain("工程款对账单");
      expect(compact).toContain(`第1页/共${doc.getPageCount()}页`);
      // External counterparty statement must NEVER carry internal control watermarks
      expect(compact).not.toContain("内部机密");
      expect(compact).not.toContain("内部受控");
      expect(compact).not.toContain("严禁外传");
    } finally {
      await sharedChromiumPool.close();
    }
  });

  it("P1-E: reads V2 contract amountYuan instead of amountCents=0n, guards uncapped contracts, and normalizes cross-source periodLabel dedup while keeping same-number red-offsets", async () => {
    const v2 = buildFixture("finance_director");
    v2.prisma.contractVersion.findFirst.mockResolvedValue({
      id: "ver-v2",
      contractId: "contract-1",
      versionNo: 1,
      status: "effective",
      numericProtocolVersion: 2,
      amountCents: 0n,
      amountYuan: new Prisma.Decimal("250000.0000"),
      amountLimitType: "capped"
    });
    v2.prisma.contractSignedChange.findMany.mockResolvedValue([]);
    v2.prisma.settlement.findMany.mockResolvedValue([
      {
        id: "set-leg-1",
        code: "JS-2026-001",
        periodLabel: "第 1 期",
        status: "effective",
        amountCents: 50_000_00n,
        payableAmountCents: 50_000_00n,
        preparedByUserId: "user-other",
        periodEnd: new Date("2026-08-01T00:00:00.000Z"),
        createdAt: new Date("2026-08-01T00:00:00.000Z"),
        updatedAt: new Date("2026-08-02T00:00:00.000Z")
      }
    ]);
    v2.prisma.signedContractSettlement.findMany.mockResolvedValue([
      {
        // Fullwidth/space variant of legacy periodLabel "第 1 期" => MUST deduplicate!
        id: "sset-dup",
        number: "第１期",
        amountYuan: new Prisma.Decimal("50000.0000"),
        state: "confirmed",
        confirmationNo: 1n,
        reviewedAt: new Date("2026-08-05T00:00:00.000Z"),
        createdAt: new Date("2026-08-05T00:00:00.000Z")
      },
      {
        // Same-number +30,000 and -30,000 red-offset pair (distinct ids) => MUST BOTH survive!
        id: "sset-pos",
        number: "第2期",
        amountYuan: new Prisma.Decimal("30000.0000"),
        state: "confirmed",
        confirmationNo: 2n,
        reviewedAt: new Date("2026-09-01T00:00:00.000Z"),
        createdAt: new Date("2026-09-01T00:00:00.000Z")
      },
      {
        id: "sset-neg",
        number: "第2期",
        amountYuan: new Prisma.Decimal("-30000.0000"),
        state: "confirmed",
        confirmationNo: 3n,
        reviewedAt: new Date("2026-09-02T00:00:00.000Z"),
        createdAt: new Date("2026-09-02T00:00:00.000Z")
      }
    ]);
    v2.prisma.paymentExecution.findMany.mockResolvedValue([
      {
        id: "exec-v2-1",
        paymentRequestId: "pay-1",
        companyEntityNameSnapshot: "四川建工建设有限公司",
        amountCents: 40_000_00n,
        paidAt: new Date("2026-09-15T02:00:00.000Z"),
        voucherFileId: null,
        createdAt: new Date("2026-09-15T02:00:00.000Z")
      }
    ]);
    v2.prisma.paymentExecutionRefund.findMany.mockResolvedValue([]);
    v2.prisma.invoiceRecord.findMany.mockResolvedValue([]);

    const stmtV2 = await v2.service.getStatement("HT-2026-018", actor, { asOfDate: "2026-12-10" });
    expect(stmtV2.summary.baseContractAmountCents).toBe("25000000");
    expect(stmtV2.summary.baseContractAmountDisplay).toBe("250,000.00");
    expect(stmtV2.summary.effectiveContractAmountCents).toBe("25000000");
    expect(stmtV2.summary.remainingContractAmountCents).toBe("21000000");
    expect(stmtV2.summary.remainingContractAmountDisplay).toBe("210,000.00");
    // Cross-source mirror "第１期" deduped; same-number red-offset +30k/-30k both kept => net settled = 50,000.00
    expect(stmtV2.settlements.map((s) => s.id)).toEqual(["set-leg-1", "sset-pos", "sset-neg"]);
    expect(stmtV2.summary.cumulativeEffectiveSettlementCents).toBe("5000000");

    // Uncapped V2 contract (amountLimitType='unlimited' / amountYuan=null) displays 无固定总价 and does not produce negative remainingContractAmount
    v2.prisma.contractVersion.findFirst.mockResolvedValue({
      id: "ver-v2-open",
      contractId: "contract-1",
      versionNo: 1,
      status: "effective",
      numericProtocolVersion: 2,
      amountCents: 0n,
      amountYuan: null,
      amountLimitType: "unlimited"
    });
    const stmtOpen = await v2.service.getStatement("HT-2026-018", actor, { asOfDate: "2026-12-10" });
    expect(stmtOpen.summary.baseContractAmountDisplay).toBe("无固定总价");
    expect(stmtOpen.summary.effectiveContractAmountDisplay).toBe("无固定总价");
    expect(stmtOpen.summary.remainingContractAmountCents).toBe("0");
    expect(stmtOpen.summary.remainingContractAmountDisplay).toBe("—");
  });
});
