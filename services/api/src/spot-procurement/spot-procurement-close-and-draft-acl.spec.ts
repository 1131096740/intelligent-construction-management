import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { SpotProcurementAccessService } from "./spot-procurement-access.service";
import { SpotProcurementApplicationService } from "./spot-procurement-application.service";

describe("SpotProcurement close optional attachments & strict draft ACL", () => {
  describe("close optional attachments", () => {
    const fileId1 = "33333333-3333-4333-8333-333333333333";

    function buildCloseHarness(options?: { uploaderId?: string; status?: string; roleKey?: string }) {
      const now = new Date("2026-12-24T04:10:00.000Z");
      const closeRows: Array<{ id: string; fileId: string; uploadedByUserId: string; createdAt: Date }> = [];
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([
          {
            id: "sp-1",
            projectId: "proj-1",
            code: "LXCG-20261224-001",
            applicantUserId: "applicant-1",
            handlerUserId: "handler-1",
            currentVersionId: "ver-1",
            status: options?.status ?? "approved_in_progress",
            closedAt: options?.status === "closed" ? now : null,
            closedByUserId: options?.status === "closed" ? "director-1" : null,
            closeNote: options?.status === "closed" ? "敏感办结说明" : null,
            supplierPartyId: null,
            supplierKey: null,
            supplierNameSnapshot: null,
            approvedAmountCents: null,
            actualCostCents: null,
            abandonedAt: null,
            abandonedByUserId: null,
            abandonReason: null
          }
        ]),
        userPosition: { findMany: jest.fn().mockResolvedValue([]) },
        projectMember: {
          findMany: jest.fn().mockResolvedValue([{ positionKey: options?.roleKey ?? "material_director" }])
        },
        spotProcurementPayment: { count: jest.fn().mockResolvedValue(0) },
        expenseClaim: { count: jest.fn().mockResolvedValue(0) },
        expenseClaimProcurementLink: { count: jest.fn().mockResolvedValue(0) },
        spotProcurement: {
          update: jest.fn().mockResolvedValue({ id: "sp-1", status: "closed", closedAt: now })
        },
        spotProcurementCloseAttachment: {
          createMany: jest.fn().mockImplementation(async ({ data }: { data: Array<{ fileId: string; uploadedByUserId: string }> }) => {
            data.forEach((d, idx) => {
              closeRows.push({
                id: `sca-${idx + 1}`,
                fileId: d.fileId,
                uploadedByUserId: d.uploadedByUserId,
                createdAt: now
              });
            });
            return { count: data.length };
          }),
          findMany: jest.fn().mockImplementation(async () => closeRows)
        },
        fileObject: {
          findUnique: jest.fn().mockResolvedValue({
            id: fileId1,
            uploadedByUserId: options?.uploaderId ?? "director-1",
            originalName: "零采办结清单.pdf",
            mimeType: "application/pdf",
            sizeBytes: 4096n
          }),
          findMany: jest.fn().mockResolvedValue([
            {
              id: fileId1,
              originalName: "零采办结清单.pdf",
              mimeType: "application/pdf",
              sizeBytes: 4096n
            }
          ])
        },
        user: {
          findMany: jest.fn().mockResolvedValue([{ id: "director-1", name: "物资主管" }])
        }
      };
      const prisma = {
        $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx))
      };
      const audit = { record: jest.fn().mockResolvedValue(undefined) };
      const pilot = { assertEnabled: jest.fn() };
      const files = {
        assertFileHasNoBusinessBinding: jest.fn().mockResolvedValue({
          id: fileId1,
          uploadedByUserId: options?.uploaderId ?? "director-1"
        })
      };
      const service = new SpotProcurementApplicationService(
        prisma as never,
        audit as never,
        pilot as never,
        {} as never,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        files as never
      );
      return { service, tx, audit, files };
    }

    it("closes spot procurement without attachments when omitted", async () => {
      const { service, tx, files } = buildCloseHarness();
      const result = await service.closeProcurement("sp-1", "director-1", "已采购完成");
      expect(result).toMatchObject({
        procurementId: "sp-1",
        status: "closed",
        closeNote: "已采购完成",
        closeAttachments: []
      });
      expect(files.assertFileHasNoBusinessBinding).not.toHaveBeenCalled();
      expect(tx.spotProcurementCloseAttachment.createMany).not.toHaveBeenCalled();
    });

    it("saves optional close attachments and audits closeAttachmentFileIds", async () => {
      const { service, tx, audit, files } = buildCloseHarness();
      const result = await service.closeProcurement("sp-1", "director-1", "附现场清单办结", [fileId1]);
      expect(files.assertFileHasNoBusinessBinding).toHaveBeenCalledWith(tx, fileId1);
      expect(tx.spotProcurementCloseAttachment.createMany).toHaveBeenCalledWith({
        data: [
          {
            procurementId: "sp-1",
            fileId: fileId1,
            uploadedByUserId: "director-1",
            sortOrder: 1
          }
        ]
      });
      expect(result.closeAttachments).toEqual([
        expect.objectContaining({
          fileId: fileId1,
          originalName: "零采办结清单.pdf",
          uploadedByName: "物资主管"
        })
      ]);
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: "spot_procurement.application.close",
          metadata: expect.objectContaining({ closeAttachmentFileIds: [fileId1] })
        })
      );
    });

    it("rejects close attachment uploaded by another user or >10 files", async () => {
      const { service } = buildCloseHarness({ uploaderId: "outsider-1" });
      await expect(
        service.closeProcurement("sp-1", "director-1", "越权附件", [fileId1])
      ).rejects.toThrow(ForbiddenException);

      const tooMany = Array.from({ length: 11 }, (_, idx) => `33333333-3333-4333-8333-3333333333${String(idx).padStart(2, "0")}`);
      expect(() => service.closeProcurement("sp-1", "director-1", "超量附件", tooMany)).toThrow(BadRequestException);
    });

    it("enforces authorization BEFORE returning idempotent closed metadata (blocks unauthorized callers on already-closed procurements)", async () => {
      const { service, tx } = buildCloseHarness({
        status: "closed",
        roleKey: "employee"
      });
      await expect(
        service.closeProcurement("sp-1", "outsider-1", "越权读取")
      ).rejects.toThrow(ForbiddenException);
      expect(tx.spotProcurementCloseAttachment.findMany).not.toHaveBeenCalled();

      // Authorized caller still receives idempotent closed result
      const authorized = buildCloseHarness({
        status: "closed",
        roleKey: "material_director"
      });
      const result = await authorized.service.closeProcurement("sp-1", "director-1");
      expect(result.status).toBe("closed");
      expect(authorized.tx.spotProcurementCloseAttachment.findMany).toHaveBeenCalledTimes(1);
    });
  });

  describe("strict draft isolation in SpotProcurementAccessService (all 3 medium-risk holes)", () => {
    function buildAccessPrisma(opts: {
      procurements?: Array<Record<string, unknown>>;
      versions?: Array<Record<string, unknown>>;
      payments?: Array<Record<string, unknown>>;
      approvals?: Array<Record<string, unknown>>;
      actions?: Array<Record<string, unknown>>;
      globalRoleKeys?: string[];
      projectRoleKeys?: string[];
      closeAttachments?: Array<{ procurementId: string; uploadedByUserId: string }>;
    }) {
      return {
        spotProcurement: { findMany: jest.fn().mockResolvedValue(opts.procurements ?? []) },
        spotProcurementVersion: { findMany: jest.fn().mockResolvedValue(opts.versions ?? []) },
        spotProcurementPayment: { findMany: jest.fn().mockResolvedValue(opts.payments ?? []) },
        spotProcurementPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
        supplierBalanceReservation: { findMany: jest.fn().mockResolvedValue([]) },
        supplierBalanceEntry: { findMany: jest.fn().mockResolvedValue([]) },
        spotProcurementPaymentMethodOption: { findMany: jest.fn().mockResolvedValue([]) },
        spotProcurementDiscrepancy: { findMany: jest.fn().mockResolvedValue([]) },
        spotProcurementRefund: { findMany: jest.fn().mockResolvedValue([]) },
        spotProcurementReceiptPhoto: { findMany: jest.fn().mockResolvedValue([]) },
        spotProcurementCloseAttachment: { findMany: jest.fn().mockResolvedValue(opts.closeAttachments ?? []) },
        invoiceRecord: { findMany: jest.fn().mockResolvedValue([]) },
        noInvoiceConfirmation: { findMany: jest.fn().mockResolvedValue([]) },
        invoiceExceptionConfirmation: { findMany: jest.fn().mockResolvedValue([]) },
        pdfDocument: { findMany: jest.fn().mockResolvedValue([]) },
        fileObject: { findMany: jest.fn().mockResolvedValue([]) },
        approvalInstance: { findMany: jest.fn().mockResolvedValue(opts.approvals ?? []) },
        approvalActionLog: { findMany: jest.fn().mockResolvedValue(opts.actions ?? []) },
        userPosition: {
          findMany: jest.fn().mockImplementation(async ({ where }: { where: { projectId?: unknown } }) => {
            if (where.projectId === null) {
              return (opts.globalRoleKeys ?? []).map((key) => ({ positionId: `pos-${key}`, projectId: null }));
            }
            return [];
          })
        },
        position: {
          findMany: jest.fn().mockResolvedValue(
            (opts.globalRoleKeys ?? []).map((key) => ({ id: `pos-${key}`, key }))
          )
        },
        projectMember: {
          findMany: jest.fn().mockResolvedValue(
            (opts.projectRoleKeys ?? []).map((positionKey) => ({ projectId: "proj-1", positionKey }))
          )
        },
        projectMaterialPurchaser: { findMany: jest.fn().mockResolvedValue([]) },
        $queryRaw: jest.fn().mockResolvedValue([])
      };
    }

    it("blocks returned/withdrawn procurement draft from former approvers (actions) and requiredRoles", async () => {
      const base = {
        procurements: [
          {
            id: "sp-draft-1",
            projectId: "proj-1",
            applicantUserId: "creator-1",
            handlerUserId: "creator-1",
            currentVersionId: "ver-1",
            status: "draft"
          }
        ],
        versions: [{ id: "ver-1", procurementId: "sp-draft-1", handlerUserId: "creator-1", requestProtocolVersion: 2 }],
        approvals: [
          {
            id: "app-1",
            businessType: "spot_procurement_version",
            businessId: "ver-1",
            status: "returned_to_applicant",
            currentNodeIndex: 0,
            frozenNodes: [{ roleKeys: ["project_manager"] }, { roleKeys: ["material_director"] }],
            applicantUserId: "creator-1"
          }
        ],
        actions: [{ approvalInstanceId: "app-1", actorUserId: "pm-1", action: "return_to_applicant" }]
      };

      // Former approver & PM (requiredRoles) denied
      await expect(
        new SpotProcurementAccessService(
          buildAccessPrisma({ ...base, projectRoleKeys: ["project_manager"] }) as never
        ).accessibleProcurementIds(["sp-draft-1"], "pm-1")
      ).resolves.toEqual(new Set());

      // Material director (requiredRoles + global oversight) denied
      await expect(
        new SpotProcurementAccessService(
          buildAccessPrisma({ ...base, globalRoleKeys: ["material_director"] }) as never
        ).accessibleProcurementIds(["sp-draft-1"], "md-1")
      ).resolves.toEqual(new Set());

      // Creator allowed
      await expect(
        new SpotProcurementAccessService(buildAccessPrisma(base) as never).accessibleProcurementIds(
          ["sp-draft-1"],
          "creator-1"
        )
      ).resolves.toEqual(new Set(["sp-draft-1"]));
    });

    it("blocks V2 direct payment draft from parent procurement applicant, other material_staff/material_director, former approvers, and cashier", async () => {
      const base = {
        procurements: [
          {
            id: "sp-1",
            projectId: "proj-1",
            applicantUserId: "proc-applicant",
            handlerUserId: "proc-handler",
            status: "approved_in_progress"
          }
        ],
        payments: [
          {
            id: "pay-draft-1",
            procurementId: "sp-1",
            projectId: "proj-1",
            handlerUserId: "pay-creator",
            invalidatedByUserId: null,
            status: "draft",
            draftOrigin: "direct_v2",
            procurementVersionId: "ver-1",
            payerAccountKind: null,
            payerCompanyEntityId: null,
            payerCompanyNameSnapshot: null,
            createdAt: new Date("2026-12-24T01:00:00.000Z")
          }
        ],
        approvals: [
          {
            id: "app-pay-1",
            businessType: "spot_procurement_payment",
            businessId: "pay-draft-1",
            status: "returned_to_applicant",
            currentNodeIndex: 0,
            frozenNodes: [{ roleKeys: ["project_manager"] }],
            applicantUserId: "pay-creator"
          }
        ],
        actions: [{ approvalInstanceId: "app-pay-1", actorUserId: "pm-1", action: "return_to_applicant" }]
      };

      // Parent procurement applicant cannot see someone else's payment draft
      await expect(
        new SpotProcurementAccessService(buildAccessPrisma(base) as never).accessiblePaymentIds(
          ["pay-draft-1"],
          "proc-applicant"
        )
      ).resolves.toEqual(new Set());

      // Other material_director / material_staff cannot see V2 direct payment draft
      await expect(
        new SpotProcurementAccessService(
          buildAccessPrisma({ ...base, projectRoleKeys: ["material_staff"], globalRoleKeys: ["material_director"] }) as never
        ).accessiblePaymentIds(["pay-draft-1"], "other-material")
      ).resolves.toEqual(new Set());

      // Cashier (finance_staff) cannot see someone else's payment draft before submission
      await expect(
        new SpotProcurementAccessService(
          buildAccessPrisma({ ...base, globalRoleKeys: ["finance_staff"] }) as never
        ).accessiblePaymentIds(["pay-draft-1"], "cashier-1")
      ).resolves.toEqual(new Set());

      // Former approver / PM cannot see returned payment draft
      await expect(
        new SpotProcurementAccessService(
          buildAccessPrisma({ ...base, projectRoleKeys: ["project_manager"] }) as never
        ).accessiblePaymentIds(["pay-draft-1"], "pm-1")
      ).resolves.toEqual(new Set());

      // Payment draft handler CAN see their own draft
      await expect(
        new SpotProcurementAccessService(buildAccessPrisma(base) as never).accessiblePaymentIds(
          ["pay-draft-1"],
          "pay-creator"
        )
      ).resolves.toEqual(new Set(["pay-draft-1"]));
    });

    it("authorizes SpotProcurementCloseAttachment downloads for authorized procurement readers and denies outsiders", async () => {
      const closedProcurement = {
        id: "sp-closed-1",
        projectId: "proj-1",
        applicantUserId: "applicant-1",
        handlerUserId: "handler-1",
        currentVersionId: "ver-1",
        status: "closed"
      };
      const base = {
        procurements: [closedProcurement],
        closeAttachments: [{ procurementId: "sp-closed-1", uploadedByUserId: "director-1" }]
      };

      await expect(
        new SpotProcurementAccessService(
          buildAccessPrisma({ ...base, globalRoleKeys: ["finance_director"] }) as never
        ).resolveFileDownloadAccess("close-file-1", "finance-1")
      ).resolves.toBe("allowed");

      await expect(
        new SpotProcurementAccessService(buildAccessPrisma(base) as never).resolveFileDownloadAccess(
          "close-file-1",
          "unrelated-user"
        )
      ).resolves.toBe("denied");
    });
  });
});
