import { DuplicateRadarService, normalizeCounterpartyName } from "./duplicate-radar.service";

describe("DuplicateRadarService", () => {
  it("normalizes counterparty names across whitespace and punctuation", () => {
    expect(normalizeCounterpartyName("  昆明建工（集团）有限公司 ")).toBe("昆明建工集团有限公司");
    expect(normalizeCounterpartyName("昆明建工(集团)有限公司")).toBe("昆明建工集团有限公司");
  });

  it("detects duplicate FileObject.contentSha256 across active non-voided vouchers, invoices, and receipts while respecting project RBAC", async () => {
    const prisma = {
      fileObject: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            { id: "file-current", originalName: "发票-新命名.pdf", contentSha256: "a".repeat(64) }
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
          { id: "claim-voided", code: "BX-VOID-001", projectId: "proj-1", status: "voided", voidedAt: new Date() }
        ])
      },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      generalProcurement: { findMany: jest.fn().mockResolvedValue([]) },
      contract: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"])
    };

    const service = new DuplicateRadarService(prisma as never, visibility as never);
    const result = await service.check("user-1", {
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

  it("detects near-duplicate payments/expenses within 30 days for same project + counterparty + identical cent amount while excluding current record", async () => {
    const refDate = new Date("2026-12-10T08:00:00.000Z");
    const prisma = {
      paymentRequest: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pr-current",
            code: "FK-2026-100",
            contractId: "c-1",
            status: "approval_pending",
            requestedAmountCents: 1250000n,
            approvedAmountCents: null,
            createdAt: refDate
          },
          {
            id: "pr-dup",
            code: "FK-2026-091",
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
            id: "bx-dup",
            code: "BX-2026-019",
            status: "approval_pending",
            payeeNameSnapshot: "云南雄程商贸（有限公司）",
            applicantNameSnapshot: "经办人",
            requestedAmountCents: 1250000n,
            createdAt: new Date("2026-12-08T08:00:00.000Z")
          }
        ])
      },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      generalProcurement: { findMany: jest.fn().mockResolvedValue([]) },
      contract: {
        findMany: jest.fn().mockResolvedValue([{ id: "c-1", counterparty: "云南雄程商贸(有限公司)" }])
      }
    };
    const visibility = { visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]) };

    const service = new DuplicateRadarService(prisma as never, visibility as never);
    const result = await service.check("user-1", {
      businessType: "payment_request",
      businessId: "pr-current",
      projectId: "proj-1",
      counterpartyName: "云南雄程商贸(有限公司)",
      amountCents: "1250000",
      referenceDate: refDate
    });

    expect(result.hasDuplicates).toBe(true);
    expect(result.nearDuplicateMatches).toHaveLength(2);
    expect(result.nearDuplicateMatches.map((m) => m.businessCode)).toEqual(["BX-2026-019", "FK-2026-091"]);
    expect(result.nearDuplicateMatches[0].daysApart).toBe(2);
    expect(result.nearDuplicateMatches[1].daysApart).toBe(7);
  });
});
