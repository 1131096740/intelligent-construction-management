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

  it("excludes spot_procurement <-> child spot_procurement_payment self-matches while warning on independent and sibling payments", async () => {
    const refDate = new Date("2026-12-21T08:00:00.000Z");
    const prisma = {
      spotProcurement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "sp-proc-1",
          code: "LXCG-20261221-002",
          projectId: "proj-1",
          status: "approved_in_progress",
          applicantUserId: "u-mat",
          handlerUserId: "u-mat",
          currentVersionId: "spv-1",
          supplierNameSnapshot: "昆明五金商行",
          approvedAmountCents: 380000n
        })
      },
      spotProcurementPayment: {
        findUnique: jest.fn().mockResolvedValue({
          id: "spp-child-1",
          code: "LXCG-20261221-002-V1-P001",
          procurementId: "sp-proc-1",
          projectId: "proj-1",
          status: "approval_pending",
          handlerUserId: "u-mat",
          merchantNameSnapshot: "昆明五金商行",
          payeeNameSnapshot: "昆明五金商行",
          settlementAmountCents: 380000n,
          companyPaymentAmountCents: 380000n
        }),
        findMany: jest
          .fn()
          // hydration call for spot_procurement
          .mockResolvedValueOnce([
            {
              id: "spp-child-1",
              merchantNameSnapshot: "昆明五金商行",
              payeeNameSnapshot: "昆明五金商行",
              companyPaymentAmountCents: 380000n,
              settlementAmountCents: 380000n
            }
          ])
          // findNearDuplicates30d call for spot_procurement
          .mockResolvedValueOnce([
            {
              id: "spp-child-1",
              code: "LXCG-20261221-002-V1-P001",
              procurementId: "sp-proc-1",
              projectId: "proj-1",
              status: "approval_pending",
              handlerUserId: "u-mat",
              merchantNameSnapshot: "昆明五金商行",
              payeeNameSnapshot: "昆明五金商行",
              settlementAmountCents: 380000n,
              companyPaymentAmountCents: 380000n,
              createdAt: new Date("2026-12-21T07:00:00.000Z")
            },
            {
              id: "spp-code-only-child",
              code: "LXCG-20261221-002-V1-P002",
              procurementId: undefined,
              projectId: "proj-1",
              status: "approval_pending",
              handlerUserId: "u-mat",
              merchantNameSnapshot: "昆明五金商行",
              payeeNameSnapshot: "昆明五金商行",
              settlementAmountCents: 380000n,
              companyPaymentAmountCents: 380000n,
              createdAt: new Date("2026-12-21T07:30:00.000Z")
            },
            {
              id: "spp-independent",
              code: "LXCG-20261221-009-V1-P001",
              procurementId: "sp-proc-other",
              projectId: "proj-1",
              status: "approval_pending",
              handlerUserId: "u-mat",
              merchantNameSnapshot: "昆明五金商行",
              payeeNameSnapshot: "昆明五金商行",
              settlementAmountCents: 380000n,
              companyPaymentAmountCents: 380000n,
              createdAt: new Date("2026-12-20T08:00:00.000Z")
            }
          ])
          // findNearDuplicates30d call for spot_procurement_payment (sibling check)
          .mockResolvedValueOnce([
            {
              id: "spp-child-1",
              code: "LXCG-20261221-002-V1-P001",
              procurementId: "sp-proc-1",
              projectId: "proj-1",
              status: "approval_pending",
              handlerUserId: "u-mat",
              merchantNameSnapshot: "昆明五金商行",
              payeeNameSnapshot: "昆明五金商行",
              settlementAmountCents: 380000n,
              companyPaymentAmountCents: 380000n,
              createdAt: new Date("2026-12-21T07:00:00.000Z")
            },
            {
              id: "spp-sibling-2",
              code: "LXCG-20261221-002-V1-P002",
              procurementId: "sp-proc-1",
              projectId: "proj-1",
              status: "approval_pending",
              handlerUserId: "u-mat",
              merchantNameSnapshot: "昆明五金商行",
              payeeNameSnapshot: "昆明五金商行",
              settlementAmountCents: 380000n,
              companyPaymentAmountCents: 380000n,
              createdAt: new Date("2026-12-21T07:30:00.000Z")
            }
          ])
      },
      spotProcurementPaymentInvoice: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecutionVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
      generalProcurement: { findMany: jest.fn().mockResolvedValue([]) },
      contract: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([])
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: ["chairman"], projectRoleKeys: [] })
    };

    const service = new DuplicateRadarService(prisma as never, visibility as never);
    const parentResult = await service.check("u-chair", {
      businessType: "spot_procurement",
      businessId: "sp-proc-1",
      referenceDate: refDate
    });

    expect(parentResult.hasDuplicates).toBe(true);
    expect(parentResult.nearDuplicateMatches.map((m) => m.businessCode)).toEqual([
      "LXCG-20261221-009-V1-P001"
    ]);
    expect(JSON.stringify(parentResult)).not.toContain("LXCG-20261221-002-V1-P001");
    expect(JSON.stringify(parentResult)).not.toContain("LXCG-20261221-002-V1-P002");

    // Checking a child payment itself must still warn on a sibling payment of the same procurement
    const childResult = await service.check("u-chair", {
      businessType: "spot_procurement_payment",
      businessId: "spp-child-1",
      referenceDate: refDate
    });
    expect(childResult.hasDuplicates).toBe(true);
    expect(childResult.nearDuplicateMatches.map((m) => m.businessCode)).toEqual([
      "LXCG-20261221-002-V1-P002"
    ]);
  });

  it("excludes spot_procurement <-> linked advance expense_claim (legacy FK and active M:N link) while keeping released and unlinked claims", async () => {
    const refDate = new Date("2026-12-21T08:00:00.000Z");
    const prisma = {
      spotProcurement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "sp-proc-2",
          code: "LXCG-20261221-005",
          projectId: "proj-1",
          status: "approved_in_progress",
          applicantUserId: "u-mat",
          handlerUserId: "u-mat",
          currentVersionId: "spv-2",
          supplierNameSnapshot: "张师傅",
          approvedAmountCents: 150000n
        })
      },
      spotProcurementPayment: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      generalProcurement: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "bx-legacy-linked",
            code: "BX-SPOT-LEGACY",
            projectId: "proj-1",
            status: "approval_pending",
            applicantUserId: "u-mat",
            handledByUserId: "u-mat",
            generalProcurementId: null,
            spotProcurementId: "sp-proc-2",
            procurementLinks: [],
            payeeNameSnapshot: "张师傅",
            applicantNameSnapshot: "张师傅",
            requestedAmountCents: 150000n,
            createdAt: new Date("2026-12-21T06:00:00.000Z")
          },
          {
            id: "bx-mn-linked",
            code: "BX-SPOT-MN",
            projectId: "proj-1",
            status: "approval_pending",
            applicantUserId: "u-mat",
            handledByUserId: "u-mat",
            generalProcurementId: null,
            spotProcurementId: null,
            procurementLinks: [{ isActive: true, spotProcurementId: "sp-proc-2", generalProcurementId: null }],
            payeeNameSnapshot: "张师傅",
            applicantNameSnapshot: "张师傅",
            requestedAmountCents: 150000n,
            createdAt: new Date("2026-12-21T06:30:00.000Z")
          },
          {
            id: "bx-released-link",
            code: "BX-SPOT-RELEASED",
            projectId: "proj-1",
            status: "approval_pending",
            applicantUserId: "u-mat",
            handledByUserId: "u-mat",
            generalProcurementId: null,
            spotProcurementId: null,
            procurementLinks: [{ isActive: false, spotProcurementId: "sp-proc-2", generalProcurementId: null }],
            payeeNameSnapshot: "张师傅",
            applicantNameSnapshot: "张师傅",
            requestedAmountCents: 150000n,
            createdAt: new Date("2026-12-20T08:00:00.000Z")
          },
          {
            id: "bx-unrelated",
            code: "BX-SPOT-OTHER",
            projectId: "proj-1",
            status: "approval_pending",
            applicantUserId: "u-mat",
            handledByUserId: "u-mat",
            generalProcurementId: null,
            spotProcurementId: "sp-proc-other",
            procurementLinks: [],
            payeeNameSnapshot: "张师傅",
            applicantNameSnapshot: "张师傅",
            requestedAmountCents: 150000n,
            createdAt: new Date("2026-12-19T08:00:00.000Z")
          }
        ])
      },
      contract: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([])
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: ["finance_director"], projectRoleKeys: [] })
    };

    const service = new DuplicateRadarService(prisma as never, visibility as never);
    const result = await service.check("u-fin", {
      businessType: "spot_procurement",
      businessId: "sp-proc-2",
      referenceDate: refDate
    });

    expect(result.nearDuplicateMatches.map((m) => m.businessCode)).toEqual([
      "BX-SPOT-RELEASED",
      "BX-SPOT-OTHER"
    ]);
  });

  it("excludes general_procurement <-> linked expense_claim bidirectionally while keeping independent matches", async () => {
    const refDate = new Date("2026-12-21T08:00:00.000Z");
    const prisma = {
      generalProcurement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "gp-1",
          projectId: "proj-1",
          status: "approved_pending_procurement",
          applicantUserId: "u-staff",
          requestProtocolVersion: 2,
          applicantNameSnapshot: "李四",
          requestedAmountCents: 200000n,
          archiveFileId: null
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "gp-1",
            code: "ZHCG-20261221-001",
            projectId: "proj-1",
            status: "approved_pending_procurement",
            applicantUserId: "u-staff",
            requestProtocolVersion: 2,
            applicantNameSnapshot: "李四",
            requestedAmountCents: 200000n,
            createdAt: new Date("2026-12-20T08:00:00.000Z")
          },
          {
            id: "gp-mn-parent",
            code: "ZHCG-20261221-002",
            projectId: "proj-1",
            status: "approved_pending_procurement",
            applicantUserId: "u-staff",
            requestProtocolVersion: 2,
            applicantNameSnapshot: "李四",
            requestedAmountCents: 200000n,
            createdAt: new Date("2026-12-20T09:00:00.000Z")
          },
          {
            id: "gp-other",
            code: "ZHCG-20261221-009",
            projectId: "proj-1",
            status: "approved_pending_procurement",
            applicantUserId: "u-staff",
            requestProtocolVersion: 2,
            applicantNameSnapshot: "李四",
            requestedAmountCents: 200000n,
            createdAt: new Date("2026-12-19T08:00:00.000Z")
          }
        ])
      },
      expenseClaim: {
        findUnique: jest.fn().mockResolvedValue({
          id: "bx-gp-linked",
          projectId: "proj-1",
          status: "approval_pending",
          generalProcurementId: "gp-1",
          spotProcurementId: null,
          linkedProcurementKind: "general_procurement",
          procurementLinks: [{ isActive: true, generalProcurementId: "gp-mn-parent", spotProcurementId: null }],
          applicantUserId: "u-staff",
          handledByUserId: "u-staff",
          payeeNameSnapshot: "李四",
          applicantNameSnapshot: "李四",
          requestedAmountCents: 200000n
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "bx-gp-legacy",
            code: "BX-GP-LEGACY",
            projectId: "proj-1",
            status: "approval_pending",
            applicantUserId: "u-staff",
            handledByUserId: "u-staff",
            generalProcurementId: "gp-1",
            spotProcurementId: null,
            procurementLinks: [],
            payeeNameSnapshot: "李四",
            applicantNameSnapshot: "李四",
            requestedAmountCents: 200000n,
            createdAt: new Date("2026-12-21T06:00:00.000Z")
          },
          {
            id: "bx-gp-mn",
            code: "BX-GP-MN",
            projectId: "proj-1",
            status: "approval_pending",
            applicantUserId: "u-staff",
            handledByUserId: "u-staff",
            generalProcurementId: null,
            spotProcurementId: null,
            procurementLinks: [{ isActive: true, generalProcurementId: "gp-1", spotProcurementId: null }],
            payeeNameSnapshot: "李四",
            applicantNameSnapshot: "李四",
            requestedAmountCents: 200000n,
            createdAt: new Date("2026-12-21T07:00:00.000Z")
          },
          {
            id: "bx-gp-other",
            code: "BX-GP-OTHER",
            projectId: "proj-1",
            status: "approval_pending",
            applicantUserId: "u-staff",
            handledByUserId: "u-staff",
            generalProcurementId: "gp-other",
            spotProcurementId: null,
            procurementLinks: [],
            payeeNameSnapshot: "李四",
            applicantNameSnapshot: "李四",
            requestedAmountCents: 200000n,
            createdAt: new Date("2026-12-18T08:00:00.000Z")
          }
        ])
      },
      expenseClaimAttachment: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaimPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      contract: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([])
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: ["finance_director"], projectRoleKeys: [] })
    };

    const service = new DuplicateRadarService(prisma as never, visibility as never);

    // Direction 1: general_procurement -> excludes linked expense claims, keeps independent claim
    const gpResult = await service.check("u-fin", {
      businessType: "general_procurement",
      businessId: "gp-1",
      referenceDate: refDate
    });
    expect(gpResult.nearDuplicateMatches.map((m) => m.businessCode)).toEqual([
      "ZHCG-20261221-002",
      "ZHCG-20261221-009",
      "BX-GP-OTHER"
    ]);
    expect(JSON.stringify(gpResult)).not.toContain("BX-GP-LEGACY");
    expect(JSON.stringify(gpResult)).not.toContain("BX-GP-MN");

    // Direction 2: expense_claim -> excludes both legacy FK and active M:N parent general procurements, keeps independent ones
    const claimResult = await service.check("u-fin", {
      businessType: "expense_claim",
      businessId: "bx-gp-linked",
      referenceDate: refDate
    });
    expect(claimResult.nearDuplicateMatches.map((m) => m.businessCode)).toEqual([
      "BX-GP-LEGACY",
      "BX-GP-MN",
      "ZHCG-20261221-009",
      "BX-GP-OTHER"
    ]);
    expect(JSON.stringify(claimResult)).not.toContain("ZHCG-20261221-001");
    expect(JSON.stringify(claimResult)).not.toContain("ZHCG-20261221-002");
  });

  it("excludes parent-child duplicate SHA-256 file hash matches while retaining independent file hash matches", async () => {
    const sha = "d".repeat(64);
    const prisma = {
      spotProcurement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "sp-hash-1",
          code: "LXCG-20261221-010",
          projectId: "proj-1",
          status: "approved_in_progress",
          applicantUserId: "u-mat",
          handlerUserId: "u-mat",
          currentVersionId: "spv-10",
          supplierNameSnapshot: null,
          approvedAmountCents: null
        })
      },
      spotProcurementPayment: {
        findMany: jest.fn().mockImplementation((args?: { where?: { procurementId?: string; id?: { in?: string[] } } }) => {
          if (args?.where?.procurementId === "sp-hash-1") {
            return Promise.resolve([
              {
                id: "spp-own",
                merchantNameSnapshot: "五金店",
                payeeNameSnapshot: "五金店",
                companyPaymentAmountCents: 10000n,
                settlementAmountCents: 10000n
              }
            ]);
          }
          if (args?.where?.id?.in) {
            return Promise.resolve([
              {
                id: "spp-own",
                code: "LXCG-20261221-010-V1-P001",
                procurementId: "sp-hash-1",
                projectId: "proj-1",
                status: "approval_pending",
                invalidatedAt: null,
                handlerUserId: "u-mat"
              },
              {
                id: "spp-other",
                code: "LXCG-20261221-099-V1-P001",
                procurementId: "sp-hash-other",
                projectId: "proj-1",
                status: "approval_pending",
                invalidatedAt: null,
                handlerUserId: "u-mat"
              }
            ]);
          }
          return Promise.resolve([]);
        })
      },
      spotProcurementPaymentInvoice: {
        findMany: jest
          .fn()
          // hydration invoice call
          .mockResolvedValueOnce([{ fileId: "file-src" }])
          // findDuplicateFileHashes peer invoice call
          .mockResolvedValueOnce([
            { id: "si-own", paymentId: "spp-own", fileId: "file-peer-own", createdAt: new Date("2026-12-21T07:00:00Z") },
            { id: "si-other", paymentId: "spp-other", fileId: "file-peer-other", createdAt: new Date("2026-12-20T07:00:00Z") }
          ])
      },
      fileObject: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            { id: "file-src", originalName: "收据.pdf", contentSha256: sha, uploadedByUserId: "u-mat" }
          ])
          .mockResolvedValueOnce([
            { id: "file-peer-own", originalName: "收据副本.pdf", contentSha256: sha, createdAt: new Date("2026-12-21T07:00:00Z") },
            { id: "file-peer-linked-bx", originalName: "垫付报销收据.pdf", contentSha256: sha, createdAt: new Date("2026-12-21T07:10:00Z") },
            { id: "file-peer-other", originalName: "别单收据.pdf", contentSha256: sha, createdAt: new Date("2026-12-20T07:00:00Z") }
          ])
      },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      registeredPaymentVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      invoiceRecord: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaimAttachment: {
        findMany: jest.fn().mockResolvedValue([
          { id: "att-linked", expenseClaimId: "bx-linked-spot", fileId: "file-peer-linked-bx", createdAt: new Date("2026-12-21T07:10:00Z") }
        ])
      },
      expenseClaimPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: {
        findMany: jest.fn().mockImplementation((args?: { where?: { id?: { in?: string[] } } }) => {
          if (args?.where?.id?.in) {
            return Promise.resolve([
              {
                id: "bx-linked-spot",
                code: "BX-LINKED-SPOT",
                projectId: "proj-1",
                status: "approval_pending",
                voidedAt: null,
                applicantUserId: "u-mat",
                handledByUserId: "u-mat",
                generalProcurementId: null,
                spotProcurementId: "sp-hash-1",
                procurementLinks: []
              }
            ]);
          }
          return Promise.resolve([]);
        })
      },
      generalProcurement: { findMany: jest.fn().mockResolvedValue([]) },
      contract: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([])
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: ["finance_director"], projectRoleKeys: [] })
    };

    const service = new DuplicateRadarService(prisma as never, visibility as never);
    const result = await service.check("u-fin", {
      businessType: "spot_procurement",
      businessId: "sp-hash-1"
    });

    expect(result.hasDuplicates).toBe(true);
    expect(result.fileHashMatches.map((m) => m.businessCode)).toEqual(["LXCG-20261221-099-V1-P001"]);
    expect(JSON.stringify(result)).not.toContain("LXCG-20261221-010-V1-P001");
    expect(JSON.stringify(result)).not.toContain("BX-LINKED-SPOT");
  });
});
