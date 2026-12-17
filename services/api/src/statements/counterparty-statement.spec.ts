import { BadRequestException, ForbiddenException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PDFDocument } from "pdf-lib";
import { buildCounterpartyStatementHtml, renderCounterpartyStatementPdf } from "./counterparty-statement-pdf";
import { CounterpartyStatementService, resolveAsOfDateRange } from "./counterparty-statement.service";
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
            receivedAt: new Date("2026-10-08T00:00:00.000Z")
          }
        ])
      },
      invoiceRecord: {
        findMany: jest.fn().mockResolvedValue([
          { id: "inv-1", totalAmountCents: 50_000_00n }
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

  it("formats cent-exact RMB uppercase accurately", () => {
    expect(formatRmbUppercaseFromCents(0n)).toBe("零元整");
    expect(formatRmbUppercaseFromCents(35_000_25n)).toBe("叁万伍仟元贰角伍分");
    expect(formatRmbUppercaseFromCents(125_000_00n)).toBe("壹拾贰万伍仟元整");
    expect(formatRmbUppercaseFromCents(-10_05n)).toBe("负壹拾元零伍分");
    expect(formatRmbUppercaseFromCents(50n)).toBe("伍角整");
  });

  it("computes cent-exact BigInt statement totals, invoices, unpaid balance, and records audit", async () => {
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
    // Invoices: received 50,000.00 -> missing (paid - received) = 15,000.00
    expect(statement.summary.receivedInvoiceCents).toBe("5000000");
    expect(statement.summary.missingInvoiceCents).toBe("1500000");
    // Payable unpaid: 100,000.25 - 65,000.00 = 35,000.25
    expect(statement.summary.payableUnpaidCents).toBe("3500025");
    expect(statement.summary.payableUnpaidUppercase).toBe("叁万伍仟元贰角伍分");
    // Remaining contract amount: 125,000.50 - 65,000.00 = 60,000.50
    expect(statement.summary.remainingContractAmountCents).toBe("6000050");

    expect(statement.payments).toHaveLength(2);
    expect(statement.payments[0].voucherStatus).toBe("已上传凭证");
    expect(statement.payments[1].voucherStatus).toBe("待补凭证");
    expect(prisma.contractSignedChange.findMany).toHaveBeenCalledWith({
      where: {
        contractId: "contract-1",
        baseVersionId: "ver-1",
        status: "approved"
      },
      orderBy: { sequenceNo: "asc" }
    });
    expect(prisma.paymentRequest.findMany).toHaveBeenCalledWith({
      where: {
        contractId: "contract-1",
        status: { notIn: ["voided", "abandoned"] }
      },
      orderBy: { createdAt: "asc" }
    });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: actor.id,
        action: "contract.counterparty_statement.view",
        businessType: "contract",
        businessId: "contract-1"
      })
    });
  });

  it("enforces project visibility, sensitive financial RBAC, effective contract rule, and valid asOfDate", async () => {
    // Invisible project -> 404
    const invisible = buildFixture("chairman");
    invisible.projectVisibility.visibleProjectIds.mockResolvedValue([]);
    await expect(invisible.service.getStatement("HT-2026-018", actor)).rejects.toBeInstanceOf(
      NotFoundException
    );

    // Non-financial role (contract_staff) -> 403 Forbidden
    const unauthorized = buildFixture("contract_staff");
    await expect(unauthorized.service.getStatement("HT-2026-018", actor)).rejects.toBeInstanceOf(
      ForbiddenException
    );

    // Private unsubmitted draft owned by another user -> 404 (no existence leak!)
    const foreignDraft = buildFixture("chairman");
    foreignDraft.prisma.contractVersion.findFirst.mockResolvedValue(null);
    await expect(foreignDraft.service.getStatement("HT-2026-018", actor)).rejects.toBeInstanceOf(
      NotFoundException
    );

    // Non-effective contract owned by caller with financial read authority -> 400 BadRequest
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

    // Invalid date -> 400 BadRequest
    expect(() => resolveAsOfDateRange("2026-02-30")).toThrow(BadRequestException);
    expect(() => resolveAsOfDateRange("not-a-date")).toThrow(BadRequestException);
  });

  it("escapes HTML and produces a watermarked PDF with dual-seal block and audit record", async () => {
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
    expect(capturedHtml).toContain(statement.summary.payableUnpaidUppercase);
    expect(buffer.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    // Watermark adds embedded overlay content -> strictly larger than blank input PDF
    expect(buffer.length).toBeGreaterThan(blankPdf.length);

    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: actor.id,
        action: "contract.counterparty_statement.pdf"
      })
    });

    const directHtml = buildCounterpartyStatementHtml(statement);
    expect(directHtml).toContain("工 程 款 对 账 单");
    const directPdf = await renderCounterpartyStatementPdf(statement, actor, {
      renderHtmlToPdf: async () => blankPdf
    });
    expect(directPdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  });

  it("excludes historical_takeover HT-OPEN-* settlement rows to prevent double-counting and preparedByUserId=null 403", async () => {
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

    // 50,000 (takeover) + 30,000 (system) = 80,000 — NOT 130,000!
    expect(statement.summary.cumulativeEffectiveSettlementCents).toBe("8000000");
    expect(statement.settlements.map((item) => item.code)).toEqual(["历史接管期初", "JS-2026-001"]);
    // Historical paid includes historicalPaidCents + historicalAdvancePaidCents = 40,000
    expect(statement.summary.cumulativePaidCents).toBe("4000000");
    // Unpaid = 80,000 - 40,000 = 40,000
    expect(statement.summary.payableUnpaidCents).toBe("4000000");
    expect(prisma.settlement.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          sourceTakeoverId: null,
          NOT: { sourceType: "historical_takeover" }
        })
      })
    );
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

    // For NONE-level takeover, historicalPaidCents (50,000) already includes advance (10,000) -> NOT 60,000!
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
      renderCounterpartyStatementPdf(statement, actor, {
        chromiumPool: fakePool as never,
        pdfTimeoutMs: 40
      })
    ).rejects.toThrow(ServiceUnavailableException);
    expect(closeHungPage).toHaveBeenCalledTimes(1);
    expect(inFlight).toBe(0);

    // Subsequent render recovers cleanly after timeout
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
    const recovered = await renderCounterpartyStatementPdf(statement, actor, {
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

  it("reflects confirmed PaymentExecutionCorrection totals, annotates mixed outbound-loan offset, and marks 0-cash full offset without 待补凭证 (P0-5)", async () => {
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
    // Settlements 100,000.25 - Paid 60,000.00 = 40,000.25
    expect(statement.summary.payableUnpaidCents).toBe("4000025");
    // Contract 125,000.50 - Paid 60,000.00 = 65,000.50
    expect(statement.summary.remainingContractAmountCents).toBe("6500050");

    expect(statement.payments[0]).toMatchObject({
      id: "exec-1",
      paidDate: "2026-09-16",
      amountCents: "5500000",
      voucherStatus: "已上传凭证",
      offsetAmountCents: "2000000",
      isCorrected: true
    });
    expect(statement.payments[0].payerCompanyName).toContain("借款抵扣 ¥20,000.00");
    expect(statement.payments[0].payerCompanyName).toContain("已财务更正");

    // 0-cash full offset must NOT be mislabeled as "待补凭证"
    expect(statement.payments[1]).toMatchObject({
      id: "exec-2",
      amountCents: "1000000",
      voucherStatus: "全额抵扣（免凭证）",
      cashPaidCents: "0",
      offsetAmountCents: "1000000"
    });
    expect(statement.payments[1].payerCompanyName).toContain("全额抵扣借款 ¥10,000.00");

    const html = buildCounterpartyStatementHtml(statement);
    expect(html).toContain("全额抵扣（免凭证）");
    expect(html).toContain("借款抵扣 ¥20,000.00");
  });
});
