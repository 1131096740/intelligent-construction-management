import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { GENERAL_PROCUREMENT_REQUEST_ENTRY_DEFINITION } from "./general-procurement-entry.definition";
import { canReadGeneralProcurement } from "./general-procurement-access";
import { generalRequestCanRead } from "./general-procurement-request-access";
import { GeneralProcurementRequestService } from "./general-procurement-request.service";
import { GeneralProcurementService } from "./general-procurement.service";
import { prepareProcurementPayment } from "./general-procurement-payment";

describe("GeneralProcurement close optional attachments, Decision C & strict draft ACL", () => {
  describe("strict draft isolation (no super_admin or oversight role bypass)", () => {
    const nonOwnerActors = [
      { label: "super_admin", globalRoleKeys: ["super_admin"] as const, projectRoleKeys: [] as const },
      { label: "chairman", globalRoleKeys: ["chairman"] as const, projectRoleKeys: [] as const },
      { label: "general_manager", globalRoleKeys: ["general_manager"] as const, projectRoleKeys: [] as const },
      { label: "comprehensive_director", globalRoleKeys: ["comprehensive_director"] as const, projectRoleKeys: [] as const },
      { label: "finance_director", globalRoleKeys: ["finance_director"] as const, projectRoleKeys: [] as const },
      { label: "project_manager", globalRoleKeys: [] as const, projectRoleKeys: ["project_manager"] as const }
    ];

    for (const status of ["draft", "returned"] as const) {
      it(`denies all non-owners (including super_admin) on V1 & V2 ${status}`, () => {
        for (const actorSpec of nonOwnerActors) {
          const actor = {
            id: `other-${actorSpec.label}`,
            name: actorSpec.label,
            isActive: true,
            globalRoleKeys: [...actorSpec.globalRoleKeys],
            projectRoleKeys: [...actorSpec.projectRoleKeys]
          };
          expect(canReadGeneralProcurement({ applicantUserId: "owner-1", status }, actor)).toBe(false);
          expect(generalRequestCanRead({ applicantUserId: "owner-1", status }, actor)).toBe(false);
        }

        const owner = {
          id: "owner-1",
          name: "申请人",
          isActive: true,
          globalRoleKeys: ["employee"] as const,
          projectRoleKeys: [] as const
        };
        expect(
          canReadGeneralProcurement({ applicantUserId: "owner-1", status }, {
            ...owner,
            globalRoleKeys: [...owner.globalRoleKeys],
            projectRoleKeys: [...owner.projectRoleKeys]
          })
        ).toBe(true);
        expect(
          generalRequestCanRead({ applicantUserId: "owner-1", status }, {
            ...owner,
            globalRoleKeys: [...owner.globalRoleKeys],
            projectRoleKeys: [...owner.projectRoleKeys]
          })
        ).toBe(true);
      });
    }

    it("enforces draftOwnerGuard in ledgerWhere even for super_admin and chairman", async () => {
      const findMany = jest.fn().mockResolvedValue([]);
      const count = jest.fn().mockResolvedValue(0);
      const prisma = {
        user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
        userPosition: {
          findMany: jest.fn().mockResolvedValue([{ projectId: null, positionId: "pos-sa" }])
        },
        position: {
          findMany: jest.fn().mockResolvedValue([{ id: "pos-sa", key: "super_admin" }])
        },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        generalProcurement: { findMany, count }
      };
      const service = new GeneralProcurementService(
        prisma as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never
      );
      await service.list("sa-1", { page: 1, pageSize: 20, status: "all" });
      const where = findMany.mock.calls[0][0].where;
      expect(where.AND).toEqual(
        expect.arrayContaining([
          {
            OR: [
              { status: { notIn: ["draft", "returned"] } },
              { applicantUserId: "sa-1" }
            ]
          }
        ])
      );
    });

    it("hides other users' draft payments/reimbursements from V2 detail payments[] and settlementSummary while showing actor's own drafts", async () => {
      const gpRow = {
        id: "gp-v2-1",
        code: "ZHCG-20261224-001",
        requestKey: "rk-1",
        creationFingerprint: "fp-1",
        projectId: "proj-1",
        companyEntityId: null,
        companyNameSnapshot: null,
        applicantUserId: "owner-1",
        applicantNameSnapshot: "发起人",
        category: "office_supplies",
        reason: "办公用品",
        requestedAmountCents: null,
        estimatedAmount: null,
        requestProtocolVersion: 2,
        scope: "project",
        lines: [
          {
            id: "l-1",
            name: "打印纸",
            specification: null,
            unit: "箱",
            quantity: "1",
            unitPrice: "100",
            estimatedAmount: "100",
            requiredOn: null,
            note: null
          }
        ],
        status: "approved_pending_procurement",
        revision: 2,
        approvalInstanceId: null,
        submissions: [{ definitionSnapshot: GENERAL_PROCUREMENT_REQUEST_ENTRY_DEFINITION }],
        archivedByUserId: null,
        archivedAt: null,
        archiveFileId: null,
        archiveNote: null,
        closedAt: null,
        closedByUserId: null,
        closeNote: null,
        createdAt: new Date("2026-12-24T01:00:00.000Z"),
        updatedAt: new Date("2026-12-24T01:00:00.000Z")
      };
      const otherDraftClaim = {
        id: "claim-other-draft",
        code: "BX-OTHER-DRAFT",
        claimType: "reimbursement",
        status: "draft",
        generalProcurementId: "gp-v2-1",
        handledByUserId: "colleague-1",
        applicantUserId: "colleague-1",
        payeeNameSnapshot: "同事",
        applicantNameSnapshot: "同事",
        requestedAmountCents: 3000n,
        fundedAmountCents: 0n,
        createdAt: new Date("2026-12-24T02:00:00.000Z")
      };
      const ownDraftClaim = {
        id: "claim-own-draft",
        code: "BX-OWN-DRAFT",
        claimType: "reimbursement",
        status: "draft",
        generalProcurementId: "gp-v2-1",
        handledByUserId: "director-1",
        applicantUserId: "director-1",
        payeeNameSnapshot: "主管",
        applicantNameSnapshot: "主管",
        requestedAmountCents: 1500n,
        fundedAmountCents: 0n,
        createdAt: new Date("2026-12-24T02:05:00.000Z")
      };
      const submittedClaim = {
        id: "claim-submitted",
        code: "LXFY-SUBMITTED",
        claimType: "incidental_expense",
        status: "paid",
        generalProcurementId: "gp-v2-1",
        handledByUserId: "colleague-1",
        applicantUserId: "colleague-1",
        payeeNameSnapshot: "办公供应商",
        applicantNameSnapshot: "同事",
        requestedAmountCents: 5000n,
        fundedAmountCents: 5000n,
        createdAt: new Date("2026-12-24T01:30:00.000Z")
      };
      const tx = {
        generalProcurement: { findUniqueOrThrow: jest.fn().mockResolvedValue(gpRow) },
        user: {
          findUnique: jest.fn().mockResolvedValue({ id: "director-1", name: "综合主管", isActive: true }),
          findMany: jest.fn().mockResolvedValue([])
        },
        approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
        approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
        project: { findUnique: jest.fn().mockResolvedValue({ name: "测试项目" }) },
        expenseClaim: {
          findMany: jest.fn().mockResolvedValue([submittedClaim, otherDraftClaim, ownDraftClaim])
        },
        expenseClaimProcurementLink: { findMany: jest.fn().mockResolvedValue([]) },
        expenseClaimAttachment: { findMany: jest.fn().mockResolvedValue([]) },
        actualPurchaseBatch: { findFirst: jest.fn().mockResolvedValue(null) },
        generalProcurementCloseAttachment: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const prisma = {
        $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx))
      };
      const visibility = {
        effectiveRoleScopesInTransaction: jest.fn().mockResolvedValue({
          globalRoleKeys: ["comprehensive_director"],
          projectRoleKeys: []
        })
      };
      const service = new GeneralProcurementRequestService(
        prisma as never,
        visibility as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never
      );
      const detail = await service.detail(gpRow as never, "director-1");
      expect(detail.payments.map((p) => p.id)).toEqual(["claim-submitted", "claim-own-draft"]);
      expect(detail.settlementSummary.draftTotalCount).toBe(1);
      expect(detail.settlementSummary.draftAmountCents).toBe("1500");
    });
  });

  describe("close optional attachments (V2 & V1)", () => {
    const fileId1 = "11111111-1111-4111-8111-111111111111";

    function makeCloseHarness(options?: { uploaderId?: string; closeAttachmentsInDb?: Array<{ id: string; fileId: string; uploadedByUserId: string; createdAt: Date }> }) {
      const now = new Date("2026-12-24T04:00:00.000Z");
      const baseRow = {
        id: "gp-close-1",
        code: "ZHCG-20261224-002",
        projectId: "proj-1",
        applicantUserId: "applicant-1",
        requestProtocolVersion: 2,
        status: "approved_pending_procurement",
        revision: 3,
        closedAt: null,
        closedByUserId: null,
        closeNote: null
      };
      const closeRows = options?.closeAttachmentsInDb ?? [];
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: baseRow.id }]),
        generalProcurement: {
          findUnique: jest.fn().mockResolvedValue(baseRow),
          update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
            ...baseRow,
            ...data,
            revision: baseRow.revision + 1
          }))
        },
        user: {
          findUnique: jest.fn().mockResolvedValue({ id: "director-1", name: "杨颖", isActive: true }),
          findMany: jest.fn().mockResolvedValue([{ id: "director-1", name: "杨颖" }])
        },
        expenseClaim: { count: jest.fn().mockResolvedValue(0) },
        expenseClaimProcurementLink: { count: jest.fn().mockResolvedValue(0) },
        generalProcurementCloseAttachment: {
          createMany: jest.fn().mockImplementation(async ({ data }: { data: Array<{ fileId: string; uploadedByUserId: string }> }) => {
            data.forEach((d, idx) => {
              closeRows.push({
                id: `gca-${idx + 1}`,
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
            originalName: "采购小票.jpg",
            mimeType: "image/jpeg",
            sizeBytes: 2048n
          }),
          findMany: jest.fn().mockResolvedValue([
            {
              id: fileId1,
              originalName: "采购小票.jpg",
              mimeType: "image/jpeg",
              sizeBytes: 2048n
            }
          ])
        }
      };
      const prisma = {
        $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx))
      };
      const visibility = {
        effectiveRoleScopesInTransaction: jest.fn().mockResolvedValue({
          globalRoleKeys: ["comprehensive_director"],
          projectRoleKeys: []
        })
      };
      const audit = { record: jest.fn().mockResolvedValue(undefined) };
      const files = {
        assertFileHasNoBusinessBinding: jest.fn().mockResolvedValue({
          id: fileId1,
          uploadedByUserId: options?.uploaderId ?? "director-1"
        })
      };
      const service = new GeneralProcurementRequestService(
        prisma as never,
        visibility as never,
        {} as never,
        audit as never,
        {} as never,
        {} as never,
        files as never
      );
      return { service, tx, audit, files };
    }

    it("closes directly without attachments when closeAttachmentFileIds is omitted", async () => {
      const { service, tx, audit, files } = makeCloseHarness();
      const result = await service.close("gp-close-1", "director-1", {
        revision: 3,
        reason: "已采购"
      });
      expect(result).toMatchObject({
        id: "gp-close-1",
        status: "closed",
        revision: 4,
        closeNote: "已采购",
        closeAttachments: []
      });
      expect(files.assertFileHasNoBusinessBinding).not.toHaveBeenCalled();
      expect(tx.generalProcurementCloseAttachment.createMany).not.toHaveBeenCalled();
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: "general_procurement.close",
          metadata: expect.objectContaining({ reason: "已采购", closeAttachmentFileIds: [] })
        })
      );
    });

    it("persists optional close attachments and audits fileIds when provided", async () => {
      const { service, tx, audit, files } = makeCloseHarness();
      const result = await service.close("gp-close-1", "director-1", {
        revision: 3,
        reason: "线下同买留档",
        closeAttachmentFileIds: [fileId1, fileId1]
      });
      expect(files.assertFileHasNoBusinessBinding).toHaveBeenCalledTimes(1);
      expect(tx.generalProcurementCloseAttachment.createMany).toHaveBeenCalledWith({
        data: [
          {
            procurementId: "gp-close-1",
            fileId: fileId1,
            uploadedByUserId: "director-1",
            sortOrder: 1
          }
        ]
      });
      expect(result.closeAttachments).toEqual([
        expect.objectContaining({
          fileId: fileId1,
          originalName: "采购小票.jpg",
          mimeType: "image/jpeg",
          sizeBytes: "2048",
          uploadedByUserId: "director-1",
          uploadedByName: "杨颖"
        })
      ]);
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          metadata: expect.objectContaining({ closeAttachmentFileIds: [fileId1] })
        })
      );
    });

    it("rejects close attachment uploaded by another user", async () => {
      const { service } = makeCloseHarness({ uploaderId: "other-user" });
      await expect(
        service.close("gp-close-1", "director-1", {
          revision: 3,
          closeAttachmentFileIds: [fileId1]
        })
      ).rejects.toThrow(ForbiddenException);
    });

    it("rejects more than 10 close attachments", async () => {
      const { service } = makeCloseHarness();
      const tooMany = Array.from({ length: 11 }, (_, idx) => `11111111-1111-4111-8111-1111111111${String(idx).padStart(2, "0")}`);
      await expect(
        service.close("gp-close-1", "director-1", {
          revision: 3,
          closeAttachmentFileIds: tooMany
        })
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe("Decision C: prepareProcurementPayment allows direct payment alongside active reimbursement links", () => {
    it("does not block general procurement direct payment even when expenseClaimProcurementLink exists", async () => {
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: "gp-1" }]),
        generalProcurement: {
          findUnique: jest.fn().mockResolvedValue({
            id: "gp-1",
            requestProtocolVersion: 2,
            status: "approved_pending_procurement",
            scope: "project",
            projectId: "proj-1",
            companyEntityId: null,
            applicantUserId: "staff-1",
            category: "office_supplies"
          })
        },
        expenseClaimProcurementLink: {
          findFirst: jest.fn().mockResolvedValue({ id: "active-link-1" })
        },
        user: {
          findUnique: jest.fn().mockResolvedValue({ id: "staff-1", name: "综合员", isActive: true })
        },
        userPosition: { findMany: jest.fn().mockResolvedValue([]) },
        position: { findMany: jest.fn().mockResolvedValue([]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        auditLog: { findFirst: jest.fn().mockResolvedValue(null) },
        expenseClaim: { findUnique: jest.fn().mockResolvedValue(null) }
      };
      const result = await prepareProcurementPayment(
        tx as never,
        {} as never,
        "staff-1",
        {
          claimType: "incidental_expense",
          generalProcurementId: "gp-1",
          generalProcurementRequestKey: "22222222-2222-4222-8222-222222222222",
          projectId: "proj-1",
          incidentalExpenseCategory: "procurement_office_supplies",
          reason: "混用直付",
          requestedAmountCents: "5000"
        } as never,
        5000n
      );
      expect(result).toEqual(expect.objectContaining({ existing: null }));
      expect(tx.expenseClaimProcurementLink.findFirst).not.toHaveBeenCalled();
    });
  });
});
