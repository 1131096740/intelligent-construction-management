import "reflect-metadata";
import { ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { REQUIRED_POSITIONS_KEY } from "../auth/decorators/require-positions.decorator";
import { FundAccountController } from "../fund-account/fund-account.controller";
import { FundAccountService } from "../fund-account/fund-account.service";
import { ProjectService } from "./project.service";
import { ProjectConstructionPaymentCorrectionService } from "./project-construction-payment-correction.service";
import { FUND_ACCOUNT_OPENING_REQUIRED_CODE } from "./project-upward-remittance-fund";

function roleTables(roleKey: "finance_staff" | "finance_accountant" | "finance_director" | "comprehensive_director") {
  return {
    userPosition: {
      findMany: jest.fn().mockResolvedValue([{ userId: "actor-1", positionId: "pos-1", projectId: null }])
    },
    projectMember: { findMany: jest.fn().mockResolvedValue([]) },
    position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-1", key: roleKey }]) }
  };
}

describe("Upward remittance #780 3-state fund linkage, context endpoint, and role closure", () => {
  it("guards GET /fund-accounts/upward-remittance/company-context with explicit @RequireGlobalPositions", () => {
    const roles = Reflect.getMetadata(
      REQUIRED_POSITIONS_KEY,
      FundAccountController.prototype.readUpwardRemittanceCompanyContext
    );
    expect(roles).toEqual([
      "finance_staff",
      "finance_accountant",
      "finance_director",
      "comprehensive_director",
      "chairman",
      "general_manager",
      "deputy_general_manager"
    ]);
  });

  it("computes receiving-company 3-state context accurately per role and opening state", async () => {
    const mockTx = (roleKey: "finance_staff" | "finance_director" | "finance_accountant", options: {
      hasOpening?: boolean;
      balanceYuan?: string | null;
      asOfDate?: string;
      pendingReview?: boolean;
    }) => ({
      ...roleTables(roleKey),
      $executeRaw: jest.fn().mockResolvedValue(0),
      user: { findUnique: jest.fn().mockResolvedValue({ id: "actor-1", isActive: true }) },
      companyEntity: { findUnique: jest.fn().mockResolvedValue({ id: "co-1", name: "我方一公司", isActive: true }) },
      registeredFundAccount: {
        findUnique: jest.fn().mockResolvedValue(
          options.hasOpening === false
            ? null
            : {
                id: "acc-1",
                scopeKey: "company:co-1",
                registrations: [
                  ...(options.pendingReview
                    ? [{ id: "reg-pending", version: 2, kind: "correction", status: "pending_review", asOfDate: "2026-08-10", balanceYuan: null }]
                    : []),
                  {
                    id: "reg-1",
                    version: 1,
                    kind: "opening",
                    status: "confirmed",
                    asOfDate: options.asOfDate ?? "2026-08-10",
                    balanceYuan:
                      options.balanceYuan === null
                        ? null
                        : new Prisma.Decimal(options.balanceYuan ?? "1000.0000")
                  }
                ]
              }
        )
      }
    });

    // Missing opening
    const missingPrisma = { $transaction: jest.fn(async (fn: (c: unknown) => unknown) => fn(mockTx("finance_director", { hasOpening: false }))) };
    const missingSvc = new FundAccountService(missingPrisma as never, {} as never, {} as never);
    await expect(
      missingSvc.readUpwardRemittanceCompanyContext("actor-1", { companyEntityId: "co-1", occurredAt: "2026-08-15" })
    ).resolves.toMatchObject({
      hasOpening: false,
      canRegisterPostOpening: false,
      canRegisterHistorical: false,
      allowedTreatments: []
    });

    // Balance unknown + occurred before asOfDate -> only finance_director canRegisterHistorical
    const staffPrisma = { $transaction: jest.fn(async (fn: (c: unknown) => unknown) => fn(mockTx("finance_staff", { balanceYuan: null }))) };
    const staffSvc = new FundAccountService(staffPrisma as never, {} as never, {} as never);
    await expect(
      staffSvc.readUpwardRemittanceCompanyContext("actor-1", { companyEntityId: "co-1", occurredAt: "2026-08-05" })
    ).resolves.toMatchObject({
      hasOpening: true,
      balanceKnown: false,
      canRegisterPostOpening: false,
      canRegisterHistorical: false
    });

    const dirPrisma = { $transaction: jest.fn(async (fn: (c: unknown) => unknown) => fn(mockTx("finance_director", { balanceYuan: null }))) };
    const dirSvc = new FundAccountService(dirPrisma as never, {} as never, {} as never);
    await expect(
      dirSvc.readUpwardRemittanceCompanyContext("actor-1", { companyEntityId: "co-1", occurredAt: "2026-08-05" })
    ).resolves.toMatchObject({
      hasOpening: true,
      balanceKnown: false,
      canRegisterPostOpening: false,
      canRegisterHistorical: true,
      allowedTreatments: ["included_in_opening"],
      recommendedTreatment: "included_in_opening"
    });

    // finance_accountant strictly read-only
    const accPrisma = { $transaction: jest.fn(async (fn: (c: unknown) => unknown) => fn(mockTx("finance_accountant", {}))) };
    const accSvc = new FundAccountService(accPrisma as never, {} as never, {} as never);
    await expect(
      accSvc.readUpwardRemittanceCompanyContext("actor-1", { companyEntityId: "co-1", occurredAt: "2026-08-15" })
    ).resolves.toMatchObject({
      canRegisterPostOpening: false,
      canRegisterHistorical: false,
      allowedTreatments: []
    });
  });

  it("closes oral/pending_confirm and enforces role gates + 409 FUND_ACCOUNT_OPENING_REQUIRED in recordUpstreamFundFact", async () => {
    const baseInput = {
      factType: "affiliate_remittance_to_company" as const,
      basisType: "written" as const,
      evidenceReference: "建行回单 R-001",
      confirmedReceipt: true,
      confirmationPassword: "pw",
      occurredAt: "2026-08-15",
      amountCents: "10000",
      counterpartyName: "我方一公司",
      companyEntityId: "co-1",
      affiliateCompanyContractId: "contract-1",
      affiliateSettlementFactId: "settle-1",
      invoiceRecordId: "inv-1",
      idempotencyKey: "11111111-1111-4111-8111-111111111111"
    };

    const makeService = (roleKey: "finance_staff" | "finance_accountant" | "finance_director" | "comprehensive_director", hasAccount = true) => {
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: "project-1" }]),
        project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
        ...roleTables(roleKey),
        projectUpstreamFundFact: { findUnique: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
        projectAffiliateAssignment: {
          findMany: jest.fn().mockResolvedValue([{ id: "a1", businessPartyId: "p1", businessPartyVersionId: "pv1", affiliateNameSnapshot: "挂靠方", effectiveFrom: new Date("2026-01-01") }]),
          findFirst: jest.fn().mockResolvedValue({ id: "a1", businessPartyVersionId: "pv1", affiliateNameSnapshot: "挂靠方" })
        },
        projectAffiliateCompanyContract: {
          findFirst: jest.fn().mockResolvedValue({ companyEntityId: "co-1", companyEntityNameSnapshot: "我方一公司", affiliateAssignmentId: "a1", affiliateBusinessPartyVersionId: "pv1" })
        },
        projectAffiliateSettlementFact: {
          findFirst: jest.fn().mockResolvedValue({ id: "settle-1", ledgerId: "ledger-1", counterpartyName: "我方一公司", affiliateCompanyContractId: "contract-1", affiliateAssignmentId: "a1", affiliateBusinessPartyVersionId: "pv1" }),
          findMany: jest.fn().mockResolvedValue([{ effectDirection: "increase", amountCents: 20000n }])
        },
        projectAffiliatePaymentFact: { findMany: jest.fn().mockResolvedValue([]) },
        invoiceRecord: { findFirst: jest.fn().mockResolvedValue({ sellerName: "我方一公司", buyerName: "挂靠方" }) },
        projectParticipatingCompany: { findFirst: jest.fn().mockResolvedValue({ companyEntityId: "co-1" }) },
        registeredFundAccount: { findMany: jest.fn().mockResolvedValue(hasAccount ? [{ id: "acc-1", scopeKey: "company:co-1", companyEntityId: "co-1" }] : []) },
        contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
        upwardReceiptMatch: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const prisma = {
        ...roleTables(roleKey),
        projectUpstreamFundFact: { findUnique: jest.fn().mockResolvedValue(null) },
        $transaction: jest.fn(async (fn: (c: unknown) => unknown) => fn(tx))
      };
      return new ProjectService(
        prisma as never,
        undefined,
        { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never
      );
    };

    // Oral & pending_confirm closed
    await expect(
      makeService("finance_staff").recordUpstreamFundFact("project-1", "actor-1", { ...baseInput, basisType: "oral" })
    ).rejects.toThrow("禁用纯口头通知");
    await expect(
      makeService("finance_staff").recordUpstreamFundFact("project-1", "actor-1", { ...baseInput, confirmedReceipt: false })
    ).rejects.toThrow("已取消待确认中间态");

    // Roles: finance_accountant & comprehensive_director blocked; finance_staff blocked from included_in_opening
    await expect(
      makeService("finance_accountant").recordUpstreamFundFact("project-1", "actor-1", baseInput)
    ).rejects.toThrow(ForbiddenException);
    await expect(
      makeService("comprehensive_director").recordUpstreamFundFact("project-1", "actor-1", baseInput)
    ).rejects.toThrow(ForbiddenException);
    await expect(
      makeService("finance_staff").recordUpstreamFundFact("project-1", "actor-1", { ...baseInput, fundOpeningTreatment: "included_in_opening" })
    ).rejects.toThrow(ForbiddenException);

    // Missing fund account throws 409 with code FUND_ACCOUNT_OPENING_REQUIRED
    try {
      await makeService("finance_staff", false).recordUpstreamFundFact("project-1", "actor-1", baseInput);
      throw new Error("should have thrown ConflictException");
    } catch (err) {
      expect(err).toBeInstanceOf(ConflictException);
      expect((err as ConflictException).getResponse()).toMatchObject({
        code: FUND_ACCOUNT_OPENING_REQUIRED_CODE
      });
    }
  });

  it("blocks finance_accountant while allowing comprehensive_director to request affiliate_remittance_to_company correction (confirm still finance_director only)", async () => {
    const accTx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      ...roleTables("finance_accountant")
    };
    const accSvc = new ProjectConstructionPaymentCorrectionService({
      $transaction: jest.fn(async (fn: (c: unknown) => unknown) => fn(accTx))
    } as never);
    await expect(
      accSvc.requestCorrection("project-1", "actor-1", {
        sourceType: "affiliate_remittance_to_company",
        originalFactId: "fact-1",
        correctionReason: "金额有误",
        idempotencyKey: "22222222-2222-4222-8222-222222222222"
      })
    ).rejects.toThrow(ForbiddenException);

    // comprehensive_director passes role gate on requestCorrection (reaches DB fact lookup)
    const dirTx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      projectUpstreamFundFact: { findFirst: jest.fn().mockResolvedValue(null) },
      ...roleTables("comprehensive_director")
    };
    const dirSvc = new ProjectConstructionPaymentCorrectionService({
      $transaction: jest.fn(async (fn: (c: unknown) => unknown) => fn(dirTx))
    } as never);
    await expect(
      dirSvc.requestCorrection("project-1", "actor-1", {
        sourceType: "affiliate_remittance_to_company",
        originalFactId: "fact-1",
        correctionReason: "金额有误",
        idempotencyKey: "33333333-3333-4333-8333-333333333333"
      })
    ).rejects.toThrow("待更正的施工企业拨款事实不存在");

    // confirmCorrection still strictly rejects comprehensive_director & finance_staff
    for (const nonFinDir of ["comprehensive_director", "finance_staff", "finance_accountant"] as const) {
      const cTx = {
        $queryRaw: jest.fn().mockResolvedValue([]),
        ...roleTables(nonFinDir)
      };
      const cSvc = new ProjectConstructionPaymentCorrectionService(
        { $transaction: jest.fn(async (fn: (c: unknown) => unknown) => fn(cTx)) } as never,
        undefined,
        { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never
      );
      await expect(
        cSvc.confirmCorrection("project-1", "affiliate_remittance_to_company", "fact-1", "actor-1", {
          confirmationPassword: "pw",
          confirmationActionId: "44444444-4444-4444-8444-444444444444"
        })
      ).rejects.toThrow(ForbiddenException);
    }
  });

  it("allows affiliate_remittance_to_company correction when original has null settlement/invoice, supports explicitly clearing them, and still validates wrong invoice", async () => {
    const makeCorrectionTx = (overrides: {
      originalSettlementId?: string | null;
      originalInvoiceId?: string | null;
      invoiceLookup?: { sellerName: string; buyerName: string } | null;
    } = {}) => {
      const originalFact = {
        id: "fact-orig-1",
        projectId: "project-1",
        factType: "affiliate_remittance_to_company",
        entryKind: "original",
        adjustsFactId: null,
        effectDirection: "increase",
        occurredAt: new Date("2026-08-15T00:00:00.000Z"),
        amountCents: 10000n,
        counterpartyName: "我方一公司",
        basisType: "written",
        deductionCategory: null,
        upstreamSettlementId: null,
        companyEntityId: "co-1",
        affiliateCompanyContractId: "contract-1",
        affiliateSettlementFactId: overrides.originalSettlementId ?? null,
        invoiceRecordId: overrides.originalInvoiceId ?? null,
        affiliateAssignmentId: "a1",
        affiliateBusinessPartyVersionId: "pv1",
        affiliateNameSnapshot: "挂靠方",
        description: "预付款转我方",
        evidenceFileId: null,
        evidenceReference: "回单 R-001",
        fundOpeningTreatment: "included_in_opening",
        fundAnchorAsOfDate: "2026-08-10",
        fundAccountId: "acc-1",
        fundRegistrationId: null,
        fundSourceBatchId: null,
        fundBalanceSkippedReason: null,
        documentVersion: 1,
        fileContentSha256Snapshot: null,
        bankObservationReference: null,
        status: "confirmed"
      };
      const createdRows: Array<Record<string, unknown>> = [];
      const tx = {
        $queryRaw: jest.fn()
          .mockResolvedValueOnce([{ id: "project-1", contractingMode: "external_affiliate" }])
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([{ id: "fact-orig-1" }])
          .mockResolvedValue([{ id: "acc-1", writeRevision: 1 }]),
        ...roleTables("finance_director"),
        projectAffiliatePaymentFact: {
          findFirst: jest.fn().mockResolvedValue(null)
        },
        projectUpstreamFundFact: {
          findFirst: jest.fn()
            .mockResolvedValueOnce(originalFact)
            .mockResolvedValueOnce(null),
          findMany: jest.fn().mockResolvedValue([]),
          create: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
            createdRows.push(data);
            return data;
          })
        },
        projectAffiliateCompanyContract: {
          findFirst: jest.fn().mockResolvedValue({
            id: "contract-1",
            contractReference: "DS-01",
            contractName: "对上合同",
            companyEntityId: "co-1",
            companyEntityNameSnapshot: "我方一公司",
            affiliateAssignmentId: "a1",
            affiliateBusinessPartyVersionId: "pv1",
            affiliateNameSnapshot: "挂靠方",
            signedAt: new Date("2026-07-01T00:00:00.000Z")
          })
        },
        projectAffiliateSettlementFact: {
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([])
        },
        invoiceRecord: {
          findFirst: jest.fn().mockResolvedValue(overrides.invoiceLookup ?? null)
        },
        registeredFundAccount: {
          findMany: jest.fn().mockResolvedValue([
            { id: "acc-1", scopeKey: "company:co-1", companyEntityId: "co-1" }
          ])
        },
        fundAccountBalanceRegistration: {
          findFirst: jest.fn()
            .mockResolvedValueOnce({
              id: "reg-open-1",
              accountId: "acc-1",
              version: 1,
              kind: "opening",
              status: "confirmed",
              asOfDate: "2026-08-20",
              balanceYuan: new Prisma.Decimal("1000.0000"),
              coveredExecutionIds: [],
              sources: []
            })
            .mockResolvedValueOnce(null)
        },
        auditLog: { create: jest.fn().mockResolvedValue(undefined) }
      };
      return { tx, createdRows };
    };

    // 1. Original has null settlement & null invoice -> correction succeeds and keeps both null
    const case1 = makeCorrectionTx();
    const svc1 = new ProjectConstructionPaymentCorrectionService({
      $transaction: jest.fn(async (fn: (c: unknown) => unknown) => fn(case1.tx))
    } as never);
    const res1 = await svc1.requestCorrection("project-1", "actor-1", {
      sourceType: "affiliate_remittance_to_company",
      originalFactId: "fact-orig-1",
      correctionReason: "金额调整",
      amountCents: "12000",
      idempotencyKey: "55555555-5555-4555-8555-555555555555"
    });
    expect(res1.status).toBe("pending_confirm");
    expect(case1.createdRows[1]).toMatchObject({
      entryKind: "correction",
      amountCents: 12000n,
      affiliateSettlementFactId: null,
      invoiceRecordId: null
    });

    // 2. Original had settlement & invoice -> passing null explicitly clears both
    const case2 = makeCorrectionTx({
      originalSettlementId: "old-settle-1",
      originalInvoiceId: "old-inv-1"
    });
    const svc2 = new ProjectConstructionPaymentCorrectionService({
      $transaction: jest.fn(async (fn: (c: unknown) => unknown) => fn(case2.tx))
    } as never);
    await svc2.requestCorrection("project-1", "actor-1", {
      sourceType: "affiliate_remittance_to_company",
      originalFactId: "fact-orig-1",
      correctionReason: "改为无结算无发票预付款",
      affiliateSettlementFactId: null,
      invoiceRecordId: null,
      idempotencyKey: "66666666-6666-4666-8666-666666666666"
    });
    expect(case2.createdRows[1]).toMatchObject({
      entryKind: "correction",
      affiliateSettlementFactId: null,
      invoiceRecordId: null
    });

    // 3. Passing invalid invoiceRecordId on correction -> strictly rejected
    const case3 = makeCorrectionTx({
      invoiceLookup: { sellerName: "我方一公司", buyerName: "错误买方" }
    });
    const svc3 = new ProjectConstructionPaymentCorrectionService({
      $transaction: jest.fn(async (fn: (c: unknown) => unknown) => fn(case3.tx))
    } as never);
    await expect(
      svc3.requestCorrection("project-1", "actor-1", {
        sourceType: "affiliate_remittance_to_company",
        originalFactId: "fact-orig-1",
        correctionReason: "补绑错误发票",
        invoiceRecordId: "bad-inv-1",
        idempotencyKey: "77777777-7777-4777-8777-777777777777"
      })
    ).rejects.toThrow("施工企业向我方公司拨款必须关联我方开具给施工企业的有效发票");
  });
});
