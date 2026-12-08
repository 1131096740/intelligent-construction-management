import { SpotProcurementReceiptService } from "./spot-procurement-receipt.service";

import { attachApprovalEvidenceFixture } from "../approval/approval-evidence-test-fixture";
import { Prisma } from "@prisma/client";
import type { RoleKey } from "@jiangkong/shared-domain";
describe("SpotProcurementReceiptService workflow", () => {
  const originalBuffer = Buffer.from([
    0xff, 0xd8, 0x01, 0x02, 0xff, 0xd9
  ]);
  const originalSha =
    "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const watermarkedSha =
    "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

  function createHarness(options?: {
    receiptStatus?: string;
    revisionSubmittedAt?: Date | null;
    activeDelegation?: boolean;
    delegateInProject?: boolean;
    photos?: Array<Record<string, unknown>>;
    receiptLines?: Array<Record<string, unknown>>;
    occupiedPhoto?: boolean;
    versionHandlerUserId?: string;
    nonReceiptBusinessBinding?: boolean;
    materialDirector?: boolean;
    latestReview?: Record<string, unknown> | null;
    firstSubmittedAt?: Date | null;
    lockedAt?: Date | null;
    activeDiscrepancy?:
      | boolean
      | { status: string; resolutionType: string };
    activeTicketFact?:
      | "allocation"
      | "no_invoice"
      | "exception";
    hasActualPayment?: boolean;
    hasReceiptPdf?: boolean;
    hasRefund?: boolean;
    hasInvoiceFact?: boolean;
    resetBlocker?: "review" | "pdf" | "discrepancy" | "refund" | "invoice";
    paymentLinePrices?: Array<{
      procurementLineId: string;
      unitPrice: Prisma.Decimal;
    }>;
    actionProjectRoleKeys?: RoleKey[];
    reviewNotifications?: { queue: jest.Mock; afterCommit: jest.Mock };
  }) {
    const receiptStatus = options?.receiptStatus ?? "draft";
    const revisionSubmittedAt =
      options?.revisionSubmittedAt ?? null;
    const procurement = {
      id: "procurement-1",
      projectId: "project-1",
      code: "LXCG-2026-0001",
      applicantUserId: "applicant-1",
      handlerUserId: "handler-1",
      currentVersionId: "version-1",
      status: "approved_in_progress",
      actualCostCents: revisionSubmittedAt ? 1667n : null
    };
    const version = {
      id: "version-1",
      procurementId: "procurement-1",
      versionNo: 1,
      status: "approved",
      handlerUserId:
        options?.versionHandlerUserId ?? "handler-1",
      totalAmountCents: 2_000n
    };
    const receipt = {
      id: "receipt-1",
      projectId: "project-1",
      procurementId: "procurement-1",
      procurementVersionId: "version-1",
      status: receiptStatus,
      currentRevisionNo: 1,
      handlerUserId: "handler-1",
      note: null,
      actualCostCents: revisionSubmittedAt ? 1667n : 0n,
      firstSubmittedAt:
        options?.firstSubmittedAt ?? revisionSubmittedAt,
      submittedAt: revisionSubmittedAt,
      submittedByUserId: revisionSubmittedAt
        ? "handler-1"
        : null,
      submissionDelegationId: null,
      lockedAt: options?.lockedAt ?? null
    };
    const revision = {
      id: "revision-1",
      receiptId: "receipt-1",
      revisionNo: 1,
      procurementId: "procurement-1",
      procurementVersionId: "version-1",
      handlerUserId: "handler-1",
      note: null,
      actualCostCents: revisionSubmittedAt ? 1667n : 0n,
      submittedAt: revisionSubmittedAt,
      submittedByUserId: revisionSubmittedAt
        ? "handler-1"
        : null,
      submissionDelegationId: null
    };
    const delegation = options?.activeDelegation
      ? {
          id: "delegation-1",
          receiptId: "receipt-1",
          delegatorUserId: "handler-1",
          delegateUserId: "delegate-1",
          scope: "receipt_confirmation",
          delegatedAt: new Date("2026-07-17T00:00:00.000Z"),
          revokedAt: null
        }
      : null;
    const procurementLines = [
      {
        id: "line-1",
        versionId: "version-1",
        sortOrder: 1,
        materialName: "免烧砖",
        specification: null,
        unit: "块",
        quantity: new Prisma.Decimal("10"),
        unitPrice: new Prisma.Decimal("3.335")
      },
      {
        id: "line-2",
        versionId: "version-1",
        sortOrder: 2,
        materialName: "水泥",
        specification: "P.O 42.5",
        unit: "袋",
        quantity: new Prisma.Decimal("5"),
        unitPrice: new Prisma.Decimal("10")
      }
    ];
    const defaultReceiptLines = [
      {
        id: "receipt-line-1",
        receiptId: "receipt-1",
        receiptRevisionNo: 1,
        procurementId: "procurement-1",
        procurementVersionId: "version-1",
        procurementLineId: "line-1",
        approvedQuantitySnapshot: new Prisma.Decimal("10"),
        qualifiedQuantity: new Prisma.Decimal("2"),
        unqualifiedQuantity: new Prisma.Decimal("1"),
        unqualifiedReason: "破损",
        freeGiftQuantity: new Prisma.Decimal("100"),
        replenishmentPending: false,
        discrepancyNote: null,
        actualCostCents: 0n
      },
      {
        id: "receipt-line-2",
        receiptId: "receipt-1",
        receiptRevisionNo: 1,
        procurementId: "procurement-1",
        procurementVersionId: "version-1",
        procurementLineId: "line-2",
        approvedQuantitySnapshot: new Prisma.Decimal("5"),
        qualifiedQuantity: new Prisma.Decimal("1"),
        unqualifiedQuantity: new Prisma.Decimal("0"),
        unqualifiedReason: null,
        freeGiftQuantity: new Prisma.Decimal("0"),
        replenishmentPending: false,
        discrepancyNote: null,
        actualCostCents: 0n
      }
    ];
    const materialPhoto = {
      id: "photo-1",
      receiptId: "receipt-1",
      receiptRevisionNo: 1,
      originalFileId: "original-1",
      watermarkedFileId: "watermarked-1",
      originalSha256: originalSha,
      watermarkedSha256: watermarkedSha,
      source: "album",
      category: "material_scene",
      serverRecordedAt: new Date("2026-07-17T08:00:00.000Z"),
      note: "免烧砖",
      uploadedByUserId: "handler-1",
      lockedAtFirstSubmission: false,
      lockedAt: null,
      appendReason: null
    };
    const photos =
      options?.photos ??
      ([materialPhoto] as Array<Record<string, unknown>>);
    const receiptLines =
      options?.receiptLines ??
      (defaultReceiptLines as Array<Record<string, unknown>>);
    const fileRows = [
      {
        id: "original-1",
        mimeType: "image/jpeg",
        sizeBytes: originalBuffer.length,
        uploadedByUserId: "handler-1",
        contentSha256: originalSha,
        storageStatus: "active"
      },
      {
        id: "receipt-original-1",
        mimeType: "image/jpeg",
        sizeBytes: originalBuffer.length,
        uploadedByUserId: "handler-1",
        contentSha256: originalSha,
        storageStatus: "active"
      },
      {
        id: "watermarked-1",
        mimeType: "image/jpeg",
        sizeBytes: 12,
        uploadedByUserId: "handler-1",
        contentSha256: watermarkedSha,
        storageStatus: "active"
      }
    ];

    const sqlRows = (query: unknown) => {
      const text = (
        query as { strings?: readonly string[] }
      ).strings?.join("?") ?? String(query);
      if (text.includes("pg_advisory_xact_lock")) {
        return [{ pg_advisory_xact_lock: null }];
      }
      if (text.includes("registered_payment_voucher_catalog")) return [{ state: "absent" }];
      if (
        text.includes("receipt_non_receipt_file_binding")
      ) {
        return options?.nonReceiptBusinessBinding
          ? [{ fileId: "original-1" }]
          : [];
      }
      if (
        text.includes(
          'FROM "SpotProcurementPaymentExecution" execution'
        )
      ) {
        return options?.hasActualPayment === false
          ? []
          : [
              {
                id: "execution-1",
                paymentId: "payment-1",
                amountCents: 2_000n,
                paidAt: new Date("2026-07-18T09:00:00.000Z")
              }
            ];
      }
      if (text.includes('FROM "SpotProcurementPaymentLine" line')) {
        return (
          options?.paymentLinePrices ??
          procurementLines.map((line) => ({
            procurementLineId: line.id,
            unitPrice: line.unitPrice
          }))
        );
      }
      if (text.includes('FROM "SpotProcurementVersion"')) {
        return [version];
      }
      if (
        text.includes('FROM "SpotProcurementReceiptRevision"')
      ) {
        return [revision];
      }
      if (
        text.includes('FROM "SpotProcurementReceiptReview"')
      ) {
        return options?.latestReview
          ? [options.latestReview]
          : [];
      }
      if (text.includes('FROM "PdfDocument"')) {
        return options?.hasReceiptPdf ? [{ id: "pdf-1" }] : [];
      }
      if (text.includes('FROM "SpotProcurementDiscrepancy"')) {
        return options?.activeDiscrepancy
          ? [
              {
                id: "discrepancy-1",
                replenishedAt:
                  typeof options.activeDiscrepancy === "object" &&
                  options.activeDiscrepancy.status === "resolved"
                    ? new Date("2026-07-18T10:00:00.000Z")
                    : null
              }
            ]
          : [];
      }
      if (text.includes('FROM "SpotProcurementRefund"')) {
        return options?.hasRefund ? [{ id: "refund-1" }] : [];
      }
      if (
        text.includes('FROM "InvoiceAllocation"') ||
        text.includes('FROM "NoInvoiceConfirmation"') ||
        text.includes('FROM "InvoiceExceptionConfirmation"')
      ) {
        return options?.hasInvoiceFact ? [{ id: "invoice-fact-1" }] : [];
      }
      if (
        text.includes('FROM "SpotProcurementReceiptDelegation"')
      ) {
        return delegation ? [delegation] : [];
      }
      if (text.includes('FROM "SpotProcurementReceiptLine"')) {
        return receiptLines;
      }
      if (text.includes('FROM "SpotProcurementReceiptPhoto"')) {
        return photos;
      }
      if (text.includes('FROM "SpotProcurementReceipt"')) {
        return [receipt];
      }
      if (text.includes('FROM "SpotProcurementLine"')) {
        return procurementLines;
      }
      if (text.includes('FROM "FileObject"')) {
        const values = (
          query as { values?: readonly unknown[] }
        ).values ?? [];
        const requestedIds = new Set(
          values.filter(
            (value): value is string => typeof value === "string"
          )
        );
        return requestedIds.size
          ? fileRows.filter((file) => requestedIds.has(file.id))
          : fileRows;
      }
      if (text.includes('FROM "SpotProcurement"')) {
        return [procurement];
      }
      throw new Error(`unexpected SQL in test: ${text}`);
    };

    const tx = {
      $queryRaw: jest.fn().mockImplementation(sqlRows),
      auditLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: "audit-1" })
      },
      pdfDocument: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(
          options?.resetBlocker === "pdf" ? { id: "pdf-1" } : null
        )
      },
      user: {
        findUnique: jest.fn().mockImplementation(
          ({ where }: { where: { id: string } }) =>
            Promise.resolve({
              id: where.id,
              name:
                where.id === "delegate-1" ? "李四" : "张三",
              isActive: true
            })
        ),
        findMany: jest.fn().mockResolvedValue([
          { id: "handler-1", name: "张三" },
          { id: "delegate-1", name: "李四" }
        ])
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({
          code: "P-001",
          name: "示范项目",
          isActive: true
        })
      },
      userPosition: {
        findFirst: jest.fn().mockResolvedValue(
          options?.delegateInProject === false
            ? null
            : { id: "assignment-1" }
        ),
        findMany: jest.fn().mockImplementation(
          ({ where }: { where: { projectId: string | null } }) =>
            Promise.resolve(
              options?.materialDirector
                ? [
                    {
                      positionId:
                        where.projectId === null
                          ? "position-material-global"
                          : "position-material-project"
                    }
                  ]
                : []
            )
        )
      },
      projectMember: {
        findFirst: jest.fn().mockResolvedValue(
          options?.actionProjectRoleKeys?.length
            ? { id: "project-member-1" }
            : null
        ),
        findMany: jest.fn().mockResolvedValue(
          (options?.actionProjectRoleKeys ?? []).map((positionKey) => ({
            positionKey
          }))
        )
      },
      projectRosterMember: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      spotProcurementReceiptDelegation: {
        create: jest.fn().mockImplementation(({ data }) =>
          Promise.resolve({
            id: "delegation-created",
            ...data
          })
        ),
        update: jest.fn().mockResolvedValue({}),
        findFirst: jest.fn().mockResolvedValue(delegation)
      },
      spotProcurementReceiptLine: {
        findMany: jest.fn().mockResolvedValue(receiptLines),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        createMany: jest.fn().mockResolvedValue({ count: 2 }),
        update: jest.fn().mockResolvedValue({})
      },
      spotProcurementReceiptRevision: {
        findUnique: jest.fn().mockResolvedValue(revision),
        findMany: jest
          .fn()
          .mockResolvedValue([{ revisionNo: 1 }]),
        create: jest.fn().mockResolvedValue({}),
        update: jest.fn().mockResolvedValue({})
      },
      spotProcurementReceiptReview: {
        findMany: jest
          .fn()
          .mockResolvedValue(
            options?.latestReview
              ? [options.latestReview]
              : []
          ),
        findFirst: jest.fn().mockResolvedValue(
          options?.resetBlocker === "review"
            ? { id: "review-reset-blocker" }
            : options?.latestReview ?? null
        ),
        create: jest.fn().mockImplementation(({ data }) =>
          Promise.resolve({
            id: `review-${data.decision}`,
            ...data,
            createdAt: new Date(
              "2026-07-17T09:00:00.000Z"
            )
          })
        )
      },
      spotProcurementDiscrepancy: {
        findMany: jest.fn().mockResolvedValue(
          options?.activeDiscrepancy
            ? [{
                procurementId: "procurement-1",
                procurementVersionId: "version-1",
                receiptRevisionNo: 1,
                receiptReviewId: options.latestReview?.id ?? "review-approved"
              }]
            : []
        ),
        findFirst: jest.fn().mockImplementation(
          ({ where }: { where: Record<string, unknown> }) =>
            Promise.resolve(
              where.receiptId && options?.resetBlocker === "discrepancy"
                ? { id: "discrepancy-reset-blocker" }
                : options?.activeDiscrepancy === true
                  ? {
                      id: "discrepancy-1",
                      status: "awaiting_refund",
                      resolutionType: "full_refund"
                    }
                  : options?.activeDiscrepancy
                    ? { id: "discrepancy-1", ...options.activeDiscrepancy }
                    : null
            )
        ),
        updateMany: jest.fn().mockResolvedValue({ count: 0 })
      },
      spotProcurementPayment: {
        findMany: jest.fn().mockResolvedValue([{ id: "payment-1", procurementId: "procurement-1", procurementVersionId: "version-1", status: "settled", createdAt: new Date("2026-07-17T10:00:00.000Z") }])
      },
      spotProcurementRefund: {
        findFirst: jest.fn().mockResolvedValue(
          options?.resetBlocker === "refund" || options?.hasRefund
            ? { id: "refund-1" }
            : null
        )
      },
      invoiceAllocation: {
        findFirst: jest.fn().mockResolvedValue(
          options?.activeTicketFact === "allocation" ||
            options?.resetBlocker === "invoice"
            ? { id: "allocation-1" }
            : null
        )
      },
      noInvoiceConfirmation: {
        findFirst: jest.fn().mockResolvedValue(
          options?.activeTicketFact === "no_invoice"
            ? { id: "no-invoice-1" }
            : null
        )
      },
      invoiceExceptionConfirmation: {
        findFirst: jest.fn().mockResolvedValue(
          options?.activeTicketFact === "exception"
            ? { id: "exception-1" }
            : null
        )
      },
      position: {
        findMany: jest.fn().mockImplementation(
          ({
            where
          }: {
            where: { id: { in: string[] } };
          }) =>
            Promise.resolve(
              where.id.in.map((id) => ({
                id,
                key: "material_director"
              }))
            )
        )
      },
      spotProcurementReceipt: {
        findUnique: jest.fn().mockResolvedValue(receipt),
        update: jest.fn().mockResolvedValue({})
      },
      spotProcurement: {
        findUnique: jest.fn().mockResolvedValue(procurement),
        update: jest.fn().mockResolvedValue({})
      },
      spotProcurementVersion: {
        findUnique: jest.fn().mockResolvedValue(version)
      },
      spotProcurementLine: {
        findMany: jest.fn().mockResolvedValue(procurementLines)
      },
      spotProcurementReceiptPhoto: {
        findMany: jest.fn().mockResolvedValue(photos),
        findFirst: jest
          .fn()
          .mockResolvedValue(
            options?.occupiedPhoto ? { id: "occupied" } : null
          ),
        create: jest.fn().mockImplementation(({ data }) =>
          Promise.resolve({
            id: "photo-created",
            ...data,
            createdAt: new Date(),
            updatedAt: new Date()
          })
        ),
        delete: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: photos.length })
      },
      fileObject: {
        updateMany: jest.fn().mockResolvedValue({ count: 2 })
      }
    };
    attachApprovalEvidenceFixture(tx);
    const prisma = {
      $transaction: jest
        .fn()
        .mockImplementation(
          (operation: (client: typeof tx) => unknown) =>
            operation(tx)
        )
    };
    const pilot = {
      assertEnabled: jest.fn(),
      isEnabled: jest.fn().mockReturnValue(true)
    };
    const files = {
      getOwnedVerifiedFileBuffer: jest.fn().mockResolvedValue({
        file: {
          id: "original-1",
          mimeType: "image/jpeg",
          sizeBytes: originalBuffer.length,
          uploadedByUserId: "handler-1",
          contentSha256: originalSha,
          storageStatus: "active"
        },
        buffer: originalBuffer
      }),
      uploadPrivateFile: jest
        .fn()
        .mockImplementation(
          ({ originalName }: { originalName: string }) =>
            Promise.resolve({
              id: originalName.includes("专用原图")
                ? "receipt-original-1"
                : "watermarked-1"
            })
        ),
      quarantineUnboundReceiptWatermark: jest
        .fn()
        .mockResolvedValue(true)
    };
    const watermark = {
      generate: jest.fn().mockResolvedValue({
        buffer: Buffer.alloc(12, 1),
        mimeType: "image/jpeg",
        originalSha256: originalSha,
        watermarkedSha256: watermarkedSha,
        width: 360,
        height: 400
      })
    };
    const access = {
      resolveReceiptViewAccess: jest
        .fn()
        .mockResolvedValue("allowed"),
      resolvePaymentViewAccess: jest.fn().mockResolvedValue("allowed")
    };
    const receiptPdfs = {
      tryRefreshLatest: jest.fn().mockResolvedValue(undefined),
      refreshLatest: jest.fn().mockResolvedValue({
        id: "receipt-pdf-1",
        fileId: "receipt-pdf-file-1",
        templateKey: "spot_procurement_receipt_v1"
      })
    };
    const closure = {
      recalculateAndClose: jest.fn().mockResolvedValue({ closed: false })
    };
    const service = new SpotProcurementReceiptService(
      prisma as never,
      pilot as never,
      access as never,
      receiptPdfs as never
    );

    return {
      service,
      tx,
      prisma,
      access,
      files,
      watermark,
      receiptPdfs,
      closure,
      procurementLines,
      receipt,
      revision
    };
  }

  it("reads receipt authorization and detail from one repeatable-read snapshot", async () => {
    const harness = createHarness({
      activeDelegation: true
    });

    const detail = await harness.service.getReceipt(
      "procurement-1",
      "delegate-1"
    );
    expect(detail).toMatchObject({
      receipt: {
        id: "receipt-1",
        handler: { id: "handler-1", name: "张三" },
        receiptOpen: false,
        firstActualPayment: {
          executionId: "execution-1",
          paidAt: "2026-07-18T09:00:00.000Z"
        }
      },
      delegation: {
        id: "delegation-1",
        delegateUserId: "delegate-1",
        delegateName: "李四"
      }
    });
    expect(detail.discrepancy).toEqual({ status: "none", nextStep: null });
    expect(detail.photos[0]).not.toHaveProperty(
      "originalFileId"
    );
    expect(harness.prisma.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      {
        isolationLevel:
          Prisma.TransactionIsolationLevel.RepeatableRead
      }
    );
    expect(
      harness.access.resolveReceiptViewAccess
    ).toHaveBeenCalledWith(
      "receipt-1",
      "delegate-1",
      harness.tx
    );
    expect(
      harness.tx.spotProcurementReceipt.findUnique
    ).toHaveBeenCalled();
    expect(harness.tx.user.findMany).toHaveBeenCalled();
  });

  it("retains only authorized historical finance and file actions", async () => {
    const handler = createHarness({
      actionProjectRoleKeys: ["material_staff"]
    });
    const handlerDetail = await handler.service.getReceipt(
      "procurement-1",
      "handler-1"
    );
    expect(
      handlerDetail.availableActions
        .filter((action) => action.enabled)
        .map((action) => action.key)
    ).toEqual(["append_invoice"]);
    expect(handlerDetail.removablePhotoIds).toEqual([]);
    expect(
      handlerDetail.availableActions.find(
        (action) => action.key === "append_invoice"
      )
    ).toMatchObject({
      enabled: true,
      requiredAction: "spot_procurement.invoice.append"
    });

    const revokedHandler = createHarness({
      actionProjectRoleKeys: ["employee"]
    });
    const revokedHandlerDetail = await revokedHandler.service.getReceipt(
      "procurement-1",
      "handler-1"
    );
    expect(
      revokedHandlerDetail.availableActions.find(
        (action) => action.key === "append_invoice"
      )
    ).toMatchObject({
      enabled: false,
      requiredAction: "spot_procurement.invoice.append"
    });

    const delegate = createHarness({
      activeDelegation: true,
      actionProjectRoleKeys: ["employee"]
    });
    const delegateDetail = await delegate.service.getReceipt(
      "procurement-1",
      "delegate-1"
    );
    expect(
      delegateDetail.availableActions
        .filter((action) => action.enabled)
        .map((action) => action.key)
    ).toEqual([]);

    const viewer = createHarness({
      actionProjectRoleKeys: ["employee"]
    });
    const viewerDetail = await viewer.service.getReceipt(
      "procurement-1",
      "employee-viewer"
    );
    expect(viewerDetail.availableActions.every((action) => !action.enabled)).toBe(true);
  });

  it.each([
    ["review", "review"],
    ["formal PDF", "pdf"],
    ["discrepancy", "discrepancy"],
    ["refund", "refund"],
    ["invoice fact", "invoice"]
  ] as const)("omits retired draft reset for a receipt with a %s fact", async (_label, resetBlocker) => {
    const harness = createHarness({
      resetBlocker,
      actionProjectRoleKeys: ["material_staff"]
    });

    const detail = await harness.service.getReceipt(
      "procurement-1",
      "handler-1"
    );

    expect(
      detail.availableActions.find(
        (action) => action.key === "reset_receipt_draft"
      )
    ).toBeUndefined();
  });

  it("keeps material review and project-finance refund actions mutually scoped", async () => {
    const submittedAt = new Date("2026-07-17T08:30:00.000Z");
    const materialDirector = createHarness({
      receiptStatus: "submitted",
      revisionSubmittedAt: submittedAt,
      materialDirector: true,
      actionProjectRoleKeys: ["material_director"]
    });
    const reviewDetail = await materialDirector.service.getReceipt(
      "procurement-1",
      "material-director-1"
    );
    expect(
      reviewDetail.availableActions
        .filter((action) => action.enabled)
        .map((action) => action.key)
    ).toEqual([]);

    const finance = createHarness({
      receiptStatus: "reviewed",
      revisionSubmittedAt: submittedAt,
      actionProjectRoleKeys: ["finance_staff"],
      activeDiscrepancy: {
        status: "awaiting_refund",
        resolutionType: "full_refund"
      }
    });
    finance.tx.spotProcurementDiscrepancy.findFirst.mockResolvedValue({
      id: "discrepancy-1",
      status: "awaiting_refund",
      resolutionType: "full_refund",
      replenishedAt: null,
      refundExpectedAmountCents: 333n,
      resolvedAt: null
    });
    const financeDetail = await finance.service.getReceipt(
      "procurement-1",
      "finance-1"
    );
    const enabledFinanceActions = financeDetail.availableActions
      .filter((action) => action.enabled)
      .map((action) => action.key);
    expect(enabledFinanceActions).toContain("record_refund");
    expect(enabledFinanceActions).not.toContain("review_receipt");
    expect(enabledFinanceActions).not.toContain("edit_receipt");
  });

  it("checks refund upload against the current reviewed coordinates without granting receipt view", async () => {
    const reviewedAt = new Date("2026-07-17T08:30:00.000Z");
    const harness = createHarness({
      receiptStatus: "reviewed",
      revisionSubmittedAt: reviewedAt,
      actionProjectRoleKeys: ["finance_staff"],
      activeDiscrepancy: { status: "awaiting_refund", resolutionType: "full_refund" },
      latestReview: {
        id: "review-approved", receiptId: "receipt-1", receiptRevisionNo: 1,
        procurementId: "procurement-1", procurementVersionId: "version-1",
        sequenceNo: 1, decision: "approved", comment: null,
        reviewedByUserId: "material-director-1", reviewedByNameSnapshot: "物资主管",
        submissionDelegationId: null, targetReviewId: null, createdAt: reviewedAt
      }
    });

    await expect(harness.service.assertActionAvailable("procurement-1", "refund-finance", "record_refund"))
      .resolves.toMatchObject({ receipt: { procurementId: "procurement-1" } });
    expect(harness.access.resolveReceiptViewAccess).not.toHaveBeenCalled();
    expect(harness.tx.spotProcurementPayment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { procurementId: "procurement-1", invalidatedAt: null } })
    );

    harness.tx.spotProcurementDiscrepancy.findMany.mockResolvedValueOnce([]);
    await expect(harness.service.assertActionAvailable("procurement-1", "refund-finance", "record_refund"))
      .rejects.toThrow("当前账号不能执行该零星采购退款操作");

    harness.tx.spotProcurementDiscrepancy.findMany.mockResolvedValueOnce([{}, {}]);
    await expect(harness.service.assertActionAvailable("procurement-1", "refund-finance", "record_refund"))
      .rejects.toThrow("当前账号不能执行该零星采购退款操作");
  });

  it.each([
    ["unreviewed receipt", (h: ReturnType<typeof createHarness>) => { h.receipt.status = "submitted"; }],
    ["cross-project receipt", (h: ReturnType<typeof createHarness>) => { h.receipt.projectId = "project-other"; }],
    ["stale version", (h: ReturnType<typeof createHarness>) => { h.receipt.procurementVersionId = "version-old"; }],
    ["stale review", (h: ReturnType<typeof createHarness>) => { h.tx.spotProcurementReceiptReview.findFirst.mockResolvedValue({ id: "review-old", decision: "approved", receiptRevisionNo: 0, procurementId: "procurement-1", procurementVersionId: "version-1" }); }],
    ["wrong owner payment", (h: ReturnType<typeof createHarness>) => { h.access.resolvePaymentViewAccess.mockResolvedValue("denied"); }],
    ["only invalidated payments", (h: ReturnType<typeof createHarness>) => { h.tx.spotProcurementPayment.findMany.mockResolvedValue([]); }]
  ])("rejects refund upload capability for %s", async (_label, mutate) => {
    const reviewedAt = new Date("2026-07-17T08:30:00.000Z");
    const harness = createHarness({
      receiptStatus: "reviewed", revisionSubmittedAt: reviewedAt,
      actionProjectRoleKeys: ["finance_staff"],
      activeDiscrepancy: { status: "awaiting_refund", resolutionType: "full_refund" },
      latestReview: {
        id: "review-approved", receiptId: "receipt-1", receiptRevisionNo: 1,
        procurementId: "procurement-1", procurementVersionId: "version-1", sequenceNo: 1,
        decision: "approved", comment: null, reviewedByUserId: "material-director-1",
        reviewedByNameSnapshot: "物资主管", submissionDelegationId: null,
        targetReviewId: null, createdAt: reviewedAt
      }
    });
    mutate(harness);
    await expect(harness.service.assertActionAvailable("procurement-1", "refund-finance", "record_refund"))
      .rejects.toThrow("当前账号不能执行该零星采购退款操作");
  });

  it("advertises manual receipt PDF refresh only for the current approved review and material director", async () => {
    const submittedAt = new Date("2026-07-17T08:30:00.000Z");
    const harness = createHarness({
      receiptStatus: "reviewed",
      revisionSubmittedAt: submittedAt,
      firstSubmittedAt: submittedAt,
      materialDirector: true,
      actionProjectRoleKeys: ["material_director"],
      latestReview: {
        id: "review-approved",
        receiptId: "receipt-1",
        receiptRevisionNo: 1,
        procurementId: "procurement-1",
        procurementVersionId: "version-1",
        sequenceNo: 1,
        decision: "approved",
        comment: null,
        reviewedByUserId: "material-director-1",
        reviewedByNameSnapshot: "物资主管",
        submissionDelegationId: null,
        targetReviewId: null,
        createdAt: submittedAt
      }
    });

    const detail = await harness.service.getReceipt(
      "procurement-1",
      "material-director-1"
    );

    expect(
      detail.availableActions.find(
        (action) => action.key === "refresh_receipt_pdf"
      )
    ).toMatchObject({
      enabled: true,
      label: "重新生成收货 PDF",
      requiredAction: "spot_procurement.receipt.review"
    });
  });

  it("retains receipt history without reopening receipt activity before payment", async () => {
    const harness = createHarness({
      hasActualPayment: false,
      actionProjectRoleKeys: ["material_staff"]
    });

    const detail = await harness.service.getReceipt(
      "procurement-1",
      "handler-1"
    );

    expect(detail).toMatchObject({
      receipt: {
        receiptOpen: false,
        firstActualPayment: null,
        blockedReason: "收货办理已退出，历史记录仍可查询"
      }
    });
    expect(
      detail.availableActions.find(
        (action) => action.key === "edit_receipt"
      )
    ).toBeUndefined();
  });

  it("exposes only the current formally reviewed PDF pointer in the receipt snapshot", async () => {
    const submittedAt = new Date(
      "2026-07-17T08:30:00.000Z"
    );
    const approvedReview = {
      id: "review-approved",
      receiptId: "receipt-1",
      receiptRevisionNo: 1,
      procurementId: "procurement-1",
      procurementVersionId: "version-1",
      sequenceNo: 1,
      decision: "approved",
      comment: "数量和照片一致",
      reviewedByUserId: "material-director-1",
      reviewedByNameSnapshot: "复核时姓名",
      submissionDelegationId: null,
      targetReviewId: null,
      createdAt: new Date("2026-07-17T09:00:00.000Z")
    };
    const buildHarness = (receiptStatus: string) => {
      const harness = createHarness({
        receiptStatus: "reviewed",
        revisionSubmittedAt: submittedAt,
        latestReview: approvedReview
      });
      harness.tx.pdfDocument.findMany.mockResolvedValue([
        {
          id: "receipt-pdf-document",
          fileId: "receipt-pdf-file",
          templateKey: "spot_procurement_receipt_v1",
          createdAt: new Date(
            "2026-07-17T09:05:00.000Z"
          )
        }
      ]);
      harness.tx.auditLog.findFirst.mockResolvedValue({
        metadata: {
          pdfDocumentId: "receipt-pdf-document",
          newFileId: "receipt-pdf-file",
          templateKey: "spot_procurement_receipt_v1",
          sourceSnapshotToken: {
            receiptId: "receipt-1",
            receiptStatus,
            currentRevisionNo: 1,
            sourceRevisionNo: 1,
            reviewId: "review-approved",
            latestReviewId: "review-approved"
          }
        }
      });
      return harness;
    };

    await expect(
      buildHarness("reviewed").service.getReceipt(
        "procurement-1",
        "handler-1"
      )
    ).resolves.toMatchObject({
      latestPdf: {
        documentId: "receipt-pdf-document",
        fileId: "receipt-pdf-file",
        templateKey: "spot_procurement_receipt_v1"
      },
      reviews: [
        {
          reviewedBy: {
            id: "material-director-1",
            name: "复核时姓名"
          }
        }
      ]
    });
    await expect(
      buildHarness("submitted").service.getReceipt(
        "procurement-1",
        "handler-1"
      )
    ).resolves.toMatchObject({ latestPdf: null });
  });

  it("fails closed when the current procurement version handler differs from the receipt", async () => {
    const harness = createHarness({
      versionHandlerUserId: "stale-handler"
    });

    await expect(
      harness.service.getReceipt(
        "procurement-1",
        "handler-1"
      )
    ).rejects.toThrow(
      "零星采购收货当前版本坐标不一致，请刷新后重试"
    );
  });

  it("rejects a formal receipt PDF retry before review and never starts PDF generation", async () => {
    const submittedAt = new Date(
      "2026-07-17T08:30:00.000Z"
    );
    const harness = createHarness({
      receiptStatus: "submitted",
      revisionSubmittedAt: submittedAt,
      materialDirector: true
    });

    await expect(
      harness.service.retryFormalPdf(
        "procurement-1",
        "material-director-1"
      )
    ).rejects.toThrow(
      "只有复核通过或已办结锁定的收货确认可以重试生成正式 PDF"
    );
    expect(
      harness.receiptPdfs.refreshLatest
    ).not.toHaveBeenCalled();
  });

  it("permanently removes retired receipt write methods from the service surface", () => {
    for (const retiredMethod of [
      "createDelegation",
      "updateDraft",
      "resetDraft",
      "attachPhoto",
      "deleteDraftPhoto",
      "submit",
      "review",
      "revokeReview"
    ]) {
      expect(retiredMethod in SpotProcurementReceiptService.prototype).toBe(false);
    }
  });
});
