import { ForbiddenException } from "@nestjs/common";
import { DuplicateRadarService, normalizeCounterpartyName } from "./duplicate-radar.service";

describe("DuplicateRadarService", () => {
  it("normalizes counterparty names across whitespace and punctuation", () => {
    expect(normalizeCounterpartyName("  昆明建工（集团）有限公司 ")).toBe("昆明建工集团有限公司");
    expect(normalizeCounterpartyName("昆明建工(集团)有限公司")).toBe("昆明建工集团有限公司");
  });

  it("detects duplicate FileObject.contentSha256 across active non-voided vouchers, invoices, and receipts while respecting project and record RBAC", async () => {
    const prisma = {
      fileObject: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            {
              id: "file-current",
              originalName: "发票-新命名.pdf",
              contentSha256: "a".repeat(64),
              uploadedByUserId: "user-fin"
            }
          ])
          .mockResolvedValueOnce([
            { id: "file-peer-visible", originalName: "发票原件.pdf", contentSha256: "a".repeat(64), createdAt: new Date("2026-12-01T00:00:00Z") },
            { id: "file-peer-hidden", originalName: "他项目发票.pdf", contentSha256: "a".repeat(64), createdAt: new Date("2026-12-02T00:00:00Z") },
            { id: "file-peer-voided", originalName: "已作废报销.pdf", contentSha256: "a".repeat(64), createdAt: new Date("2026-12-03T00:00:00Z") }
          ])
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          { id: "exec-1", paymentRequestId: "pr-visible", voucherFileId: "file-peer-visible", createdAt: new Date("2026-12-01T00:00:00Z") },
          { id: "exec-2", paymentRequestId: "pr-hidden", voucherFileId: "file-peer-hidden", createdAt: new Date("2026-12-02T00:00:00Z") }
        ])
      },
      registeredPaymentVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      invoiceRecord: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentInvoice: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaimAttachment: {
        findMany: jest.fn().mockResolvedValue([
          { id: "att-1", expenseClaimId: "claim-voided", fileId: "file-peer-voided", createdAt: new Date("2026-12-03T00:00:00Z") }
        ])
      },
      expenseClaimPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([
          { id: "pr-visible", code: "FK-2026-088", projectId: "proj-1", status: "paid", abandonedAt: null },
          { id: "pr-hidden", code: "FK-SECRET-999", projectId: "proj-secret", status: "paid", abandonedAt: null }
        ])
      },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "claim-voided",
            code: "BX-VOID-001",
            projectId: "proj-1",
            status: "voided",
            voidedAt: new Date(),
            applicantUserId: "user-other",
            handledByUserId: "user-other",
            generalProcurementId: null
          }
        ])
      },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      generalProcurement: { findMany: jest.fn().mockResolvedValue([]) },
      contract: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: ["finance_director"], projectRoleKeys: [] })
    };

    const service = new DuplicateRadarService(prisma as never, visibility as never);
    const result = await service.check("user-fin", {
      businessType: "payment_request",
      businessId: "pr-current",
      fileIds: ["file-current"]
    });

    expect(result.hasDuplicates).toBe(true);
    expect(result.fileHashMatches).toHaveLength(1);
    expect(result.fileHashMatches[0]).toMatchObject({
      businessType: "payment_request",
      businessId: "pr-visible",
      businessCode: "FK-2026-088",
      matchedFileName: "发票原件.pdf"
    });
    // Unauthorized project and voided records must NEVER appear
    expect(JSON.stringify(result)).not.toContain("FK-SECRET-999");
    expect(JSON.stringify(result)).not.toContain("BX-VOID-001");
  });

  it("fails closed against arbitrary client-supplied fileIds oracle for unauthorized files", async () => {
    const prisma = {
      fileObject: {
        findMany: jest.fn().mockResolvedValueOnce([
          {
            id: "victim-file-1",
            originalName: "高管薪酬表-机密.pdf",
            contentSha256: "f".repeat(64),
            uploadedByUserId: "victim-user"
          }
        ])
      },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      registeredPaymentVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      invoiceRecord: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentInvoice: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaimAttachment: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaimPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: [], projectRoleKeys: ["employee"] })
    };

    const service = new DuplicateRadarService(prisma as never, visibility as never);
    const result = await service.check("attacker-emp", {
      fileIds: ["victim-file-1"]
    });

    expect(result.hasDuplicates).toBe(false);
    expect(result.fileHashMatches).toEqual([]);
    // Must never query peer files or leak the victim's original filename
    expect(prisma.fileObject.findMany).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toContain("高管薪酬表");
  });

  it("blocks company-level (projectId === null) cross-user leaks in both record hydration and peer file hash matches", async () => {
    const prisma = {
      expenseClaim: {
        findUnique: jest.fn().mockResolvedValue({
          id: "bx-company-other",
          projectId: null,
          status: "approval_pending",
          generalProcurementId: null,
          applicantUserId: "u-victim",
          handledByUserId: "u-victim",
          payeeNameSnapshot: "受害人",
          applicantNameSnapshot: "受害人",
          requestedAmountCents: 990000n
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "bx-company-other",
            code: "BX-COMP-SECRET",
            projectId: null,
            status: "paid",
            voidedAt: null,
            applicantUserId: "u-victim",
            handledByUserId: "u-victim",
            generalProcurementId: null
          }
        ])
      },
      generalProcurement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "gp-company-other",
          projectId: null,
          status: "approval_pending",
          applicantUserId: "u-victim",
          requestProtocolVersion: 2,
          applicantNameSnapshot: "受害人",
          requestedAmountCents: 500000n,
          archiveFileId: null
        })
      },
      fileObject: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            {
              id: "file-emp-own",
              originalName: "员工测试文件.pdf",
              contentSha256: "b".repeat(64),
              uploadedByUserId: "u-emp"
            }
          ])
          .mockResolvedValueOnce([
            { id: "file-comp-inv", originalName: "公司机密发票.pdf", contentSha256: "b".repeat(64), createdAt: new Date("2026-12-01T00:00:00Z") },
            { id: "file-comp-bx", originalName: "公司机密报销.pdf", contentSha256: "b".repeat(64), createdAt: new Date("2026-12-02T00:00:00Z") }
          ])
      },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      registeredPaymentVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      invoiceRecord: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "inv-comp-1",
            fileId: "file-comp-inv",
            projectId: null,
            uploadedByUserId: "u-victim",
            invoiceNumber: "INV-COMP-SECRET",
            sourceBusinessType: "expense_claim",
            sourceBusinessId: "bx-company-other",
            status: "active",
            createdAt: new Date("2026-12-01T00:00:00Z")
          }
        ])
      },
      spotProcurementPaymentInvoice: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaimAttachment: {
        findMany: jest.fn().mockResolvedValue([
          { id: "att-comp-1", expenseClaimId: "bx-company-other", fileId: "file-comp-bx", createdAt: new Date("2026-12-02T00:00:00Z") }
        ])
      },
      expenseClaimPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([])
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: [], projectRoleKeys: ["employee"] })
    };

    const service = new DuplicateRadarService(prisma as never, visibility as never);

    // Employee with >= 1 visible project CANNOT hydrate another user's company-level expense claim or general procurement
    await expect(
      service.check("u-emp", { businessType: "expense_claim", businessId: "bx-company-other" })
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.check("u-emp", { businessType: "general_procurement", businessId: "gp-company-other" })
    ).rejects.toThrow(ForbiddenException);

    // Employee uploading a file with matching SHA-256 CANNOT see company-level peer invoices/expenses owned by others
    const hashRes = await service.check("u-emp", { fileIds: ["file-emp-own"] });
    expect(hashRes.hasDuplicates).toBe(false);
    expect(hashRes.fileHashMatches).toEqual([]);
    expect(JSON.stringify(hashRes)).not.toContain("INV-COMP-SECRET");
    expect(JSON.stringify(hashRes)).not.toContain("BX-COMP-SECRET");
  });

  it("filters 30-day near-duplicate peers by per-record RBAC so ordinary project employees cannot probe colleagues' records", async () => {
    const refDate = new Date("2026-12-10T08:00:00.000Z");
    const prisma = {
      paymentRequest: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pr-colleague",
            code: "FK-2026-091",
            projectId: "proj-1",
            contractId: "c-1",
            status: "approved_pending_payment",
            requestedAmountCents: 1250000n,
            approvedAmountCents: 1250000n,
            createdAt: new Date("2026-12-03T08:00:00.000Z")
          }
        ])
      },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "bx-colleague",
            code: "BX-COLLEAGUE-019",
            projectId: "proj-1",
            status: "approval_pending",
            applicantUserId: "u-colleague",
            handledByUserId: "u-colleague",
            generalProcurementId: null,
            payeeNameSnapshot: "云南雄程商贸（有限公司）",
            applicantNameSnapshot: "同事",
            requestedAmountCents: 1250000n,
            createdAt: new Date("2026-12-08T08:00:00.000Z")
          },
          {
            id: "bx-own",
            code: "BX-OWN-020",
            projectId: "proj-1",
            status: "approval_pending",
            applicantUserId: "u-emp",
            handledByUserId: "u-emp",
            generalProcurementId: null,
            payeeNameSnapshot: "云南雄程商贸（有限公司）",
            applicantNameSnapshot: "本人",
            requestedAmountCents: 1250000n,
            createdAt: new Date("2026-12-09T08:00:00.000Z")
          }
        ])
      },
      spotProcurementPayment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "spp-colleague",
            code: "LCFK-COLLEAGUE-001",
            projectId: "proj-1",
            status: "approval_pending",
            handlerUserId: "u-colleague",
            merchantNameSnapshot: "云南雄程商贸（有限公司）",
            payeeNameSnapshot: "云南雄程商贸（有限公司）",
            settlementAmountCents: 1250000n,
            companyPaymentAmountCents: 1250000n,
            createdAt: new Date("2026-12-05T08:00:00.000Z")
          }
        ])
      },
      generalProcurement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "gp-colleague",
            code: "ZH-COLLEAGUE-001",
            projectId: "proj-1",
            status: "approval_pending",
            applicantUserId: "u-colleague",
            requestProtocolVersion: 2,
            applicantNameSnapshot: "云南雄程商贸（有限公司）",
            requestedAmountCents: 1250000n,
            createdAt: new Date("2026-12-04T08:00:00.000Z")
          }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([{ id: "c-1", counterparty: "云南雄程商贸(有限公司)" }])
      },
      $queryRaw: jest.fn().mockResolvedValue([])
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: [], projectRoleKeys: ["employee"] })
    };

    const service = new DuplicateRadarService(prisma as never, visibility as never);
    const empResult = await service.check("u-emp", {
      projectId: "proj-1",
      counterpartyName: "云南雄程商贸(有限公司)",
      amountCents: "1250000",
      referenceDate: refDate
    });

    // Ordinary project employee sees ONLY their own expense claim — zero colleagues' records leaked!
    expect(empResult.nearDuplicateMatches.map((m) => m.businessCode)).toEqual(["BX-OWN-020"]);

    // Finance director sees all authorized matches sorted by daysApart
    visibility.effectiveRoleScopes.mockResolvedValue({ globalRoleKeys: ["finance_director"], projectRoleKeys: [] });
    const finResult = await service.check("u-fin", {
      businessType: "payment_request",
      businessId: "pr-current",
      projectId: "proj-1",
      counterpartyName: "云南雄程商贸(有限公司)",
      amountCents: "1250000",
      referenceDate: refDate
    });
    expect(finResult.hasDuplicates).toBe(true);
    expect(finResult.nearDuplicateMatches.map((m) => m.businessCode)).toEqual([
      "BX-OWN-020",
      "BX-COLLEAGUE-019",
      "LCFK-COLLEAGUE-001",
      "ZH-COLLEAGUE-001",
      "FK-2026-091"
    ]);
  });
});
