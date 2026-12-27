import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { currentSpotPaymentDuty } from "./spot-payment-execution-duty";
import { SpotProcurementAccessService } from "./spot-procurement-access.service";
import { SpotProcurementApplicationService } from "./spot-procurement-application.service";
import { SpotProcurementInvoiceService } from "./spot-procurement-invoice.service";
import { SpotProcurementPaymentService } from "./spot-procurement-payment.service";
import { SpotProcurementReadService } from "./spot-procurement-read.service";

function makeAudit() {
  return { record: jest.fn().mockResolvedValue(undefined) };
}

function makePilot() {
  return {
    isEnabled: jest.fn().mockReturnValue(true),
    assertEnabled: jest.fn()
  };
}

describe("SpotProcurement direct V2 payment, closure, snapshots, and oversight", () => {
  it("allows chairman, finance_director, finance_accountant, and comprehensive_director to read non-draft procurements while isolating drafts and employee/super_admin", async () => {
    const procurements = [
      {
        id: "proc-approved",
        projectId: "project-1",
        applicantUserId: "applicant-1",
        handlerUserId: "applicant-1",
        currentVersionId: "ver-1",
        status: "approved_in_progress"
      },
      {
        id: "proc-draft",
        projectId: "project-1",
        applicantUserId: "applicant-1",
        handlerUserId: "applicant-1",
        currentVersionId: "ver-2",
        status: "draft"
      }
    ];
    const versions = [
      { id: "ver-1", procurementId: "proc-approved", handlerUserId: "applicant-1", requestProtocolVersion: 2 },
      { id: "ver-2", procurementId: "proc-draft", handlerUserId: "applicant-1", requestProtocolVersion: 2 }
    ];
    const buildClient = (globalRoles: string[]) => ({
      spotProcurement: { findMany: jest.fn().mockResolvedValue(procurements) },
      spotProcurementVersion: { findMany: jest.fn().mockResolvedValue(versions) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      userPosition: {
        findMany: jest.fn(({ where }: { where: { projectId: string | null } }) =>
          Promise.resolve(
            where.projectId === null
              ? globalRoles.map((_role, index) => ({ positionId: `pos-${index}`, projectId: null }))
              : []
          )
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue(
          globalRoles.map((role, index) => ({ id: `pos-${index}`, key: role }))
        )
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) }
    });

    for (const role of ["chairman", "general_manager", "deputy_general_manager", "finance_director", "finance_accountant", "finance_staff", "comprehensive_director", "material_director"]) {
      const access = new SpotProcurementAccessService(buildClient([role]) as never);
      await expect(
        access.accessibleProcurementIds(["proc-approved", "proc-draft"], `${role}-user`)
      ).resolves.toEqual(new Set(["proc-approved"]));
    }

    for (const role of ["employee", "super_admin"]) {
      const access = new SpotProcurementAccessService(buildClient([role]) as never);
      await expect(
        access.accessibleProcurementIds(["proc-approved", "proc-draft"], `${role}-user`)
      ).resolves.toEqual(new Set());
    }
  });

  it("closes an approved_in_progress procurement and blocks closure when an approval_pending payment exists", async () => {
    const buildHarness = (pendingPaymentCount: number, roles: string[]) => {
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([
          {
            id: "proc-1",
            projectId: "project-1",
            code: "LXCG-001",
            applicantUserId: "applicant-1",
            handlerUserId: "applicant-1",
            currentVersionId: "ver-1",
            status: "approved_in_progress",
            closedAt: null
          }
        ]),
        userPosition: {
          findMany: jest.fn().mockResolvedValue(
            roles.map((_role, index) => ({ positionId: `pos-${index}` }))
          )
        },
        position: {
          findMany: jest.fn().mockResolvedValue(
            roles.map((role, index) => ({ id: `pos-${index}`, key: role }))
          )
        },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        spotProcurementPayment: {
          count: jest.fn().mockResolvedValue(pendingPaymentCount)
        },
        spotProcurement: {
          update: jest.fn().mockResolvedValue({ id: "proc-1", status: "closed" })
        }
      };
      const prisma = {
        $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx))
      };
      const audit = makeAudit();
      const service = new SpotProcurementApplicationService(
        prisma as never,
        audit as never,
        makePilot() as never,
        {} as never
      );
      return { service, tx, audit };
    };

    const blocked = buildHarness(1, ["material_director"]);
    await expect(
      blocked.service.closeProcurement("proc-1", "director-1", "全部买完")
    ).rejects.toThrow(ConflictException);
    expect(blocked.tx.spotProcurement.update).not.toHaveBeenCalled();

    const forbidden = buildHarness(0, ["employee"]);
    await expect(
      forbidden.service.closeProcurement("proc-1", "other-user", "越权办结")
    ).rejects.toThrow(ForbiddenException);

    const ok = buildHarness(0, ["material_director"]);
    const result = await ok.service.closeProcurement("proc-1", "director-1", "全部采购完结");
    expect(result.status).toBe("closed");
    expect(ok.tx.spotProcurement.update).toHaveBeenCalledWith({
      where: { id: "proc-1" },
      data: {
        status: "closed",
        closedAt: expect.any(Date),
        closedByUserId: "director-1",
        closeNote: "全部采购完结"
      }
    });
    expect(ok.audit.record).toHaveBeenCalledWith(
      ok.tx,
      expect.objectContaining({
        action: "spot_procurement.application.close",
        businessId: "proc-1"
      })
    );
  });

  it("reads V2 request_v2 and request_line_v2 entrySnapshots and exposes create_direct_payment & close_procurement actions", async () => {
    const now = new Date("2026-12-09T02:00:00.000Z");
    const prisma = {
      spotProcurement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "proc-1",
          code: "LXCG-001",
          projectId: "project-1",
          applicantUserId: "applicant-1",
          handlerUserId: "applicant-1",
          currentVersionId: "ver-1",
          status: "approved_in_progress",
          approvedAmountCents: 0n,
          actualCostCents: null,
          supplierPartyId: null,
          supplierNameSnapshot: "",
          closedAt: null,
          voidedAt: null,
          voidReason: null,
          abandonedAt: null,
          abandonReason: null,
          createdAt: now,
          updatedAt: now
        })
      },
      project: {
        findFirst: jest.fn().mockResolvedValue({
          id: "project-1",
          code: "XM-001",
          name: "测试项目"
        })
      },
      spotProcurementVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ver-1",
            procurementId: "proc-1",
            versionNo: 1,
            status: "approved",
            requestProtocolVersion: 2,
            draftRevision: 1,
            reason: "现场急需螺丝",
            note: null,
            handlerUserId: "applicant-1",
            createdByUserId: "applicant-1",
            applicationDepartmentSnapshot: "物资部",
            applicationNameSnapshot: "张物资",
            purchaserNameSnapshot: "张物资",
            purchaserDepartmentNameSnapshot: "物资部",
            requestedArrivalAt: null,
            estimatedTotalAmount: new Prisma.Decimal("520.00"),
            supplierPartyId: null,
            supplierNameSnapshot: "",
            totalAmountCents: null,
            changeReason: null,
            changeSummary: null,
            submittedAt: now,
            approvedAt: now,
            abandonedAt: null,
            abandonReason: null,
            createdAt: now,
            updatedAt: now
          }
        ])
      },
      spotProcurementLine: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "line-1",
            versionId: "ver-1",
            sortOrder: 1,
            materialName: "膨胀螺丝",
            specification: "M10",
            unit: "盒",
            quantity: new Prisma.Decimal("10"),
            estimatedUnitPrice: new Prisma.Decimal("52"),
            estimatedAmount: new Prisma.Decimal("520"),
            invoiceMode: "unknown",
            invoiceType: null,
            vatRateOptionId: null,
            vatRateValueSnapshot: null,
            vatRateLabelSnapshot: null,
            unitPrice: null,
            amountCents: null,
            usageLocation: null,
            note: null
          }
        ])
      },
      spotProcurementAttachment: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
      spotProcurementReceipt: { findUnique: jest.fn().mockResolvedValue(null) },
      spotProcurementDiscrepancy: { findFirst: jest.fn().mockResolvedValue(null) },
      spotProcurementRefund: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementAbnormalTermination: { findUnique: jest.fn().mockResolvedValue(null) },
      businessEntrySubmissionSnapshot: {
        findMany: jest.fn().mockResolvedValue([
          {
            sceneKey: "spot_procurement.request_v2",
            entityType: "spot_procurement_version",
            entityId: "ver-1",
            revision: 1,
            definitionVersion: 1,
            definitionSnapshot: { fields: [] },
            valuesSnapshot: { reason: "现场急需螺丝" },
            frozenAt: now
          },
          {
            sceneKey: "spot_procurement.request_line_v2",
            entityType: "spot_procurement_line",
            entityId: "line-1",
            revision: 1,
            definitionVersion: 1,
            definitionSnapshot: { fields: [] },
            valuesSnapshot: { materialName: "膨胀螺丝", quantity: "10" },
            frozenAt: now
          }
        ])
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "appr-1",
            businessType: "spot_procurement_version",
            businessId: "ver-1",
            flowType: "spot_procurement.approve",
            status: "approved",
            currentNodeIndex: 1,
            frozenNodes: [
              { name: "物资部主管审批", roleKeys: ["material_director"], mode: "any", protocolVersion: 1, executionMode: "parallel" }
            ],
            applicantUserId: "applicant-1",
            updatedAt: now
          }
        ])
      },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: "applicant-1", name: "张物资" }])
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([])
    };

    const readService = new SpotProcurementReadService(
      prisma as never,
      { effectiveRoleKeys: jest.fn().mockResolvedValue(["material_director"]) } as never,
      {
        resolveProcurementViewAccess: jest.fn().mockResolvedValue("allowed"),
        accessiblePaymentIds: jest.fn().mockResolvedValue(new Set())
      } as never,
      makePilot() as never
    );

    const detail = await readService.getProcurement("proc-1", "applicant-1");
    expect(detail.entrySnapshots).toHaveLength(2);
    expect(detail.entrySnapshots[0]).toMatchObject({
      sceneKey: "spot_procurement.request_v2",
      versionNo: 1,
      lineNumber: null
    });
    expect(detail.entrySnapshots[1]).toMatchObject({
      sceneKey: "spot_procurement.request_line_v2",
      versionNo: 1,
      lineNumber: 1
    });
    expect(
      detail.availableActions.find((action) => action.key === "create_direct_payment")
    ).toMatchObject({ enabled: true });
    expect(
      detail.availableActions.find((action) => action.key === "close_procurement")
    ).toMatchObject({ enabled: true });
  });

  it("blocks standalone invoice file upload preflight before execution and allows material_director after execution", async () => {
    const buildInvoiceHarness = (hasExecution: boolean, roles: string[]) => {
      const tx = {
        $queryRaw: jest
          .fn()
          .mockResolvedValueOnce([
            {
              id: "pay-1",
              projectId: "project-1",
              procurementId: "proc-1",
              procurementVersionId: "ver-1",
              status: hasExecution ? "paid" : "approved_pending_payment",
              paymentType: "company_direct",
              factsFrozenAt: new Date("2026-12-09T02:00:00.000Z"),
              handlerUserId: "other-handler",
              invalidatedAt: null
            }
          ])
          .mockResolvedValueOnce([
            {
              id: "proc-1",
              projectId: "project-1",
              currentVersionId: "ver-1",
              status: "approved_in_progress"
            }
          ]),
        userPosition: {
          findMany: jest.fn().mockResolvedValue(
            roles.map((_r, idx) => ({ positionId: `p-${idx}` }))
          )
        },
        position: {
          findMany: jest.fn().mockResolvedValue(
            roles.map((r, idx) => ({ id: `p-${idx}`, key: r }))
          )
        },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        spotProcurementPaymentExecution: {
          findFirst: jest.fn().mockResolvedValue(hasExecution ? { id: "exec-1" } : null)
        }
      };
      const prisma = {
        $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx))
      };
      return new SpotProcurementInvoiceService(
        prisma as never,
        makeAudit() as never,
        {} as never,
        makePilot() as never
      );
    };

    await expect(
      buildInvoiceHarness(false, ["material_director"]).assertCanUploadInvoiceFile("pay-1", "director-1")
    ).rejects.toThrow("付款申请尚无有效实际付款，不能追加发票附件");

    await expect(
      buildInvoiceHarness(true, ["material_director"]).assertCanUploadInvoiceFile("pay-1", "director-1")
    ).resolves.toBeUndefined();
  });

  it("allows original applicant to create direct V2 spot payment with immediate 4-node parallel submission and denies unrelated employee", async () => {
    const buildDirectHarness = (actorRoles: string[], actorId: string) => {
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([
          {
            requestProtocolVersion: 2,
            id: "ver-1",
            procurementId: "proc-1",
            projectId: "project-1",
            procurementCode: "LXCG-001",
            currentVersionId: "ver-1",
            rootStatus: "approved_in_progress",
            versionStatus: "approved",
            versionNo: 1,
            supplierPartyId: null,
            supplierKey: "",
            supplierNameSnapshot: "",
            totalAmountCents: null,
            handlerUserId: "applicant-1"
          }
        ]),
        spotProcurement: {
          findUnique: jest.fn().mockResolvedValue({
            id: "proc-1",
            projectId: "project-1",
            applicantUserId: "applicant-1",
            handlerUserId: "applicant-1",
            status: "approved_in_progress",
            code: "LXCG-001"
          })
        },
        user: {
          findUnique: jest.fn().mockResolvedValue({
            id: actorId,
            name: "张物资",
            isActive: true
          })
        },
        userPosition: {
          findMany: jest.fn().mockResolvedValue(
            actorRoles.map((_r, i) => ({ positionId: `pos-${i}`, userId: actorId }))
          )
        },
        position: {
          findMany: jest.fn().mockResolvedValue(
            actorRoles.map((r, i) => ({ id: `pos-${i}`, key: r }))
          )
        },
        projectMember: {
          findMany: jest.fn().mockResolvedValue([
            { userId: "pm-1", positionKey: "project_manager" }
          ])
        },
        spotProcurementPayment: {
          count: jest.fn().mockResolvedValue(0),
          findMany: jest.fn().mockResolvedValue([]),
          create: jest.fn(({ data }: { data: Record<string, unknown> }) =>
            Promise.resolve({
              id: "pay-direct-1",
              ...data
            })
          ),
          update: jest.fn(({ data }: { data: Record<string, unknown> }) =>
            Promise.resolve({
              id: "pay-direct-1",
              projectId: "project-1",
              procurementId: "proc-1",
              procurementVersionId: "ver-1",
              code: "LXCG-001-V1-P001",
              status: "approval_pending",
              settlementAmountCents: 350_000n,
              supplierBalanceAmountCents: 0n,
              companyPaymentAmountCents: 350_000n,
              paidAmountCents: 0n,
              executedSupplierBalanceAmountCents: 0n,
              canceledAmountCents: 0n,
              canceledCompanyPaymentAmountCents: 0n,
              canceledSupplierBalanceAmountCents: 0n,
              paymentPath: "supplier_direct",
              paymentMethod: "bank_transfer",
              ...data
            })
          )
        },
        auditLog: {
          findMany: jest.fn().mockResolvedValue([])
        },
        spotProcurementPaymentMethodOption: {
          createMany: jest.fn().mockResolvedValue({ count: 1 })
        },
        spotProcurementPaymentChannel: {
          create: jest.fn().mockResolvedValue({ id: "ch-1" })
        },
        spotProcurementPaymentAttachment: {
          createMany: jest.fn().mockResolvedValue({ count: 0 })
        },
        approvalInstance: {
          create: jest.fn().mockResolvedValue({ id: "appr-pay-1" })
        },
        approvalActionLog: {
          create: jest.fn().mockResolvedValue({ id: "log-1" })
        }
      };
      const prisma = {
        $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx))
      };
      const audit = makeAudit();
      const service = new SpotProcurementPaymentService(
        prisma as never,
        audit as never,
        makePilot() as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never
      );
      return { service, tx, audit };
    };

    const dto = {
      requestedAmountCents: "350000",
      paymentType: "company_direct" as const,
      merchantName: "五金机电行",
      payeeName: "五金机电行",
      payerAccountKind: "pending" as const,
      paymentMethods: ["bank_transfer" as const],
      channels: [
        {
          channelType: "bank_transfer" as const,
          isPrimary: true,
          accountName: "五金机电行",
          bankName: "工商银行",
          accountNumber: "6222021234567890"
        }
      ],
      actualLines: [
        {
          materialName: "膨胀螺丝",
          specification: "M10",
          unit: "盒",
          quantity: "10",
          unitPrice: "350",
          amountCents: "350000"
        }
      ],
      submitImmediately: false
    };

    const denied = buildDirectHarness(["employee"], "unrelated-user");
    await expect(
      denied.service.createDirectPayment("proc-1", "unrelated-user", dto)
    ).rejects.toThrow(ForbiddenException);

    const allowed = buildDirectHarness(["employee"], "applicant-1");
    const created = await allowed.service.createDirectPayment("proc-1", "applicant-1", dto);
    expect(created).toMatchObject({
      id: "pay-direct-1",
      code: "LXCG-001-V1-P001",
      status: "draft"
    });
    expect(allowed.tx.spotProcurementPayment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        draftOrigin: "direct_v2",
        actualPurchaseBatchId: null,
        approvalAmountCents: 350_000n,
        payerAccountKind: "pending"
      })
    });
  });

  it("exposes create_direct_payment and close_procurement on legacy V1 approved_in_progress procurements even with unsubmitted old drafts, preserves historical payments alongside direct_v2, and blocks closure on approval_pending", async () => {
    const now = new Date("2026-12-09T02:00:00.000Z");
    const buildV1Detail = (options: {
      legacyForm: boolean;
      payments: Array<Record<string, unknown>>;
      advanceClaims?: Array<Record<string, unknown>>;
    }) => {
      const paymentIds = options.payments.map((item) => String(item.id));
      const prisma = {
        spotProcurement: {
          findUnique: jest.fn().mockResolvedValue({
            id: "proc-v1",
            code: "LXCG-V1-001",
            projectId: "project-1",
            applicantUserId: "applicant-1",
            handlerUserId: "applicant-1",
            currentVersionId: "ver-v1",
            status: "approved_in_progress",
            approvedAmountCents: options.legacyForm ? 10_000n : null,
            actualCostCents: null,
            supplierPartyId: options.legacyForm ? "sup-1" : null,
            supplierKey: options.legacyForm ? "sup-key-1" : null,
            supplierNameSnapshot: options.legacyForm ? "老建材商行" : null,
            closedAt: null,
            voidedAt: null,
            voidReason: null,
            abandonedAt: null,
            abandonReason: null,
            createdAt: now,
            updatedAt: now
          })
        },
        project: {
          findFirst: jest.fn().mockResolvedValue({
            id: "project-1",
            code: "XM-001",
            name: "测试项目"
          })
        },
        spotProcurementVersion: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "ver-v1",
              procurementId: "proc-v1",
              versionNo: 1,
              status: "approved",
              requestProtocolVersion: 1,
              draftRevision: 1,
              reason: "旧版零星材料采购",
              note: null,
              handlerUserId: "applicant-1",
              createdByUserId: "applicant-1",
              applicationDepartmentSnapshot: "工程部",
              applicationNameSnapshot: "张物资",
              purchaserNameSnapshot: "张物资",
              purchaserDepartmentNameSnapshot: "物资部",
              requestedArrivalAt: now,
              estimatedTotalAmount: null,
              supplierPartyId: options.legacyForm ? "sup-1" : null,
              supplierKey: options.legacyForm ? "sup-key-1" : null,
              supplierNameSnapshot: options.legacyForm ? "老建材商行" : null,
              totalAmountCents: options.legacyForm ? 10_000n : null,
              changeReason: null,
              changeSummary: null,
              submittedAt: now,
              approvedAt: now,
              abandonedAt: null,
              abandonReason: null,
              createdAt: now,
              updatedAt: now
            }
          ])
        },
        spotProcurementLine: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "line-v1-1",
              versionId: "ver-v1",
              sortOrder: 1,
              materialName: "膨胀螺栓",
              specification: "M12",
              unit: "盒",
              quantity: new Prisma.Decimal("2"),
              estimatedUnitPrice: null,
              estimatedAmount: null,
              invoiceMode: options.legacyForm ? "invoice" : null,
              invoiceType: null,
              vatRateOptionId: null,
              vatRateValueSnapshot: null,
              vatRateLabelSnapshot: null,
              unitPrice: options.legacyForm ? new Prisma.Decimal("50") : null,
              amountCents: options.legacyForm ? 10_000n : null,
              usageLocation: options.legacyForm ? "主楼" : null,
              note: null
            }
          ])
        },
        spotProcurementAttachment: { findMany: jest.fn().mockResolvedValue([]) },
        spotProcurementPayment: {
          findMany: jest.fn().mockResolvedValue(options.payments)
        },
        spotProcurementPaymentExecution: {
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([
            {
              id: "exec-legacy-1",
              paymentId: "pay-legacy-paid",
              amountCents: 10_000n,
              paidAt: now,
              voucherFileId: "file-v1",
              voidedAt: null
            }
          ])
        },
        spotProcurementPaymentExecutionVoucher: {
          findMany: jest.fn().mockResolvedValue([])
        },
        spotProcurementPaymentLine: { findMany: jest.fn().mockResolvedValue([]) },
        spotProcurementPaymentMethodOption: { findMany: jest.fn().mockResolvedValue([]) },
        spotProcurementPaymentInvoice: { findMany: jest.fn().mockResolvedValue([]) },
        supplierBalanceReservation: { findMany: jest.fn().mockResolvedValue([]) },
        spotProcurementPaymentArchive: { findMany: jest.fn().mockResolvedValue([]) },
        fileObject: {
          findMany: jest.fn().mockResolvedValue([
            { id: "file-v1", storageStatus: "active" }
          ])
        },
        pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
        spotProcurementReceipt: {
          findUnique: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([])
        },
        spotProcurementDiscrepancy: {
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([])
        },
        spotProcurementRefund: { findMany: jest.fn().mockResolvedValue([]) },
        spotProcurementAbnormalTermination: { findUnique: jest.fn().mockResolvedValue(null) },
        businessEntrySubmissionSnapshot: { findMany: jest.fn().mockResolvedValue([]) },
        expenseClaim: {
          findMany: jest.fn().mockResolvedValue(options.advanceClaims ?? [])
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([
            {
              id: "appr-v1",
              businessType: "spot_procurement_version",
              businessId: "ver-v1",
              flowType: "spot_procurement.approve",
              status: "approved",
              currentNodeIndex: 1,
              frozenNodes: [
                { name: "物资部主管审批", roleKeys: ["material_director"], mode: "any" }
              ],
              applicantUserId: "applicant-1",
              updatedAt: now
            }
          ])
        },
        approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
        user: {
          findMany: jest.fn().mockResolvedValue([{ id: "applicant-1", name: "张物资" }])
        },
        userPosition: { findMany: jest.fn().mockResolvedValue([]) },
        position: { findMany: jest.fn().mockResolvedValue([]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        $queryRaw: jest.fn().mockResolvedValue([])
      };

      const readService = new SpotProcurementReadService(
        prisma as never,
        { effectiveRoleKeys: jest.fn().mockResolvedValue(["material_director"]) } as never,
        {
          resolveProcurementViewAccess: jest.fn().mockResolvedValue("allowed"),
          accessiblePaymentIds: jest.fn().mockResolvedValue(new Set(paymentIds))
        } as never,
        makePilot() as never
      );
      return readService.getProcurement("proc-v1", "applicant-1");
    };

    const legacyAutoDraft = {
      id: "pay-legacy-draft",
      projectId: "project-1",
      procurementId: "proc-v1",
      procurementVersionId: "ver-v1",
      code: "LXCG-V1-001-V1-P001",
      status: "draft",
      draftOrigin: "auto_after_procurement_approval",
      sourcePaymentId: null,
      paymentType: null,
      merchantNameSnapshot: null,
      payerAccountKind: null,
      payerCompanyEntityId: null,
      payerCompanyNameSnapshot: null,
      payeeNameSnapshot: null,
      payeeAccountNameSnapshot: null,
      payeeBankAccountSnapshot: null,
      paymentPath: null,
      approvalAmountCents: 0n,
      settlementAmountCents: 0n,
      companyPaymentAmountCents: 0n,
      supplierBalanceAmountCents: 0n,
      paidAmountCents: 0n,
      executedSupplierBalanceAmountCents: 0n,
      canceledAmountCents: 0n,
      canceledCompanyPaymentAmountCents: 0n,
      canceledSupplierBalanceAmountCents: 0n,
      handlerUserId: "applicant-1",
      invalidatedAt: null,
      createdAt: now,
      updatedAt: now
    };
    const historicalPaidLegacy = {
      ...legacyAutoDraft,
      id: "pay-legacy-paid",
      code: "LXCG-V1-001-V1-P002",
      status: "paid",
      draftOrigin: null,
      paymentType: null,
      paymentPath: "supplier_direct",
      payeeNameSnapshot: "老建材商行",
      settlementAmountCents: 10_000n,
      companyPaymentAmountCents: 10_000n,
      approvalAmountCents: 10_000n,
      paidAmountCents: 10_000n
    };
    const newDirectV2Approved = {
      ...legacyAutoDraft,
      id: "pay-direct-v2-1",
      code: "LXCG-V1-001-V1-P003",
      status: "approved_pending_payment",
      draftOrigin: "direct_v2",
      paymentType: "company_direct",
      merchantNameSnapshot: "新五金商行",
      payeeNameSnapshot: "新五金商行",
      payerAccountKind: "pending",
      payerCompanyNameSnapshot: "待付款时确定",
      settlementAmountCents: 800_000n,
      companyPaymentAmountCents: 800_000n,
      approvalAmountCents: 800_000n,
      paidAmountCents: 0n
    };

    const legacyV1Detail = await buildV1Detail({
      legacyForm: true,
      payments: [legacyAutoDraft, historicalPaidLegacy, newDirectV2Approved]
    });
    expect(
      legacyV1Detail.availableActions.find((action) => action.key === "create_direct_payment")
    ).toMatchObject({ enabled: true });
    expect(
      legacyV1Detail.availableActions.find((action) => action.key === "close_procurement")
    ).toMatchObject({ enabled: true });
    expect(legacyV1Detail.payments.map((item) => item.id)).toEqual([
      "pay-legacy-draft",
      "pay-legacy-paid",
      "pay-direct-v2-1"
    ]);
    expect(legacyV1Detail.payments[1]).toMatchObject({
      form: "legacy",
      status: "paid"
    });
    expect(legacyV1Detail.payments[2]).toMatchObject({
      form: "real_payment",
      draftOrigin: "direct_v2",
      approvalAmountCents: "800000"
    });
    expect(legacyV1Detail.paymentSummary).toMatchObject({
      paymentCount: 2,
      activeSettlementAmountCents: "810000",
      paidAmountCents: "10000"
    });

    const realFormV1Pending = await buildV1Detail({
      legacyForm: false,
      payments: [
        legacyAutoDraft,
        { ...newDirectV2Approved, id: "pay-direct-pending", status: "approval_pending" }
      ]
    });
    expect(
      realFormV1Pending.availableActions.find((action) => action.key === "create_direct_payment")
    ).toMatchObject({ enabled: true });
    expect(
      realFormV1Pending.availableActions.find((action) => action.key === "close_procurement")
    ).toMatchObject({ enabled: false });

    const realFormV1PendingReimbursement = await buildV1Detail({
      legacyForm: false,
      payments: [legacyAutoDraft],
      advanceClaims: [
        {
          id: "claim-1",
          code: "FYBX-001",
          status: "approval_pending",
          applicantNameSnapshot: "垫付员工",
          payeeNameSnapshot: "垫付员工",
          requestedAmountCents: 25_000n,
          fundedAmountCents: 0n,
          createdAt: now
        }
      ]
    });
    expect(
      realFormV1PendingReimbursement.availableActions.find(
        (action) => action.key === "close_procurement"
      )
    ).toMatchObject({ enabled: false });
  });

  it("allows V1 approved_in_progress procurement with unsubmitted legacy draft to create multiple over-budget direct_v2 payments (both immediate submit and draft -> edit -> submit) without affecting legacy payments", async () => {
    const existingPayments: Array<{
      id: string;
      projectId: string;
      procurementId: string;
      procurementVersionId: string;
      code: string;
      status: string;
      draftOrigin: string | null;
      paymentType: string | null;
    }> = [
      {
        id: "pay-legacy-draft",
        projectId: "project-1",
        procurementId: "proc-v1",
        procurementVersionId: "ver-v1",
        code: "LXCG-V1-001-V1-P001",
        status: "draft",
        draftOrigin: "auto_after_procurement_approval",
        paymentType: null
      },
      {
        id: "pay-legacy-paid",
        projectId: "project-1",
        procurementId: "proc-v1",
        procurementVersionId: "ver-v1",
        code: "LXCG-V1-001-V1-P002",
        status: "paid",
        draftOrigin: null,
        paymentType: null
      }
    ];

    const v1VersionLockRow = {
      requestProtocolVersion: 1,
      id: "ver-v1",
      procurementId: "proc-v1",
      projectId: "project-1",
      procurementCode: "LXCG-V1-001",
      currentVersionId: "ver-v1",
      rootStatus: "approved_in_progress",
      versionStatus: "approved",
      versionNo: 1,
      supplierPartyId: "sup-1",
      supplierKey: "sup-key-1",
      supplierNameSnapshot: "老建材商行",
      totalAmountCents: 10_000n,
      handlerUserId: "applicant-1"
    };
    const configuredRoles = [
      { userId: "material-dir-1", roleKey: "material_director" },
      { userId: "pm-1", roleKey: "project_manager" },
      { userId: "director-1", roleKey: "comprehensive_director" },
      { userId: "finance-1", roleKey: "finance_director" },
      { userId: "boss-1", roleKey: "chairman" }
    ];

    const buildV1PaymentHarness = (currentPayments = existingPayments) => {
      const tx = {
        $queryRaw: jest.fn((sql: Prisma.Sql) => {
          const text = sql.strings.join(" ");
          if (text.includes('FROM "SpotProcurementVersion"') || text.includes('FROM "SpotProcurementPayment" pay')) {
            return Promise.resolve([v1VersionLockRow]);
          }
          if (text.includes('FROM "SpotProcurementPayment"')) {
            return Promise.resolve(currentPayments);
          }
          if (text.includes('FROM "ProjectMember"') || text.includes('FROM "UserPosition"')) {
            return Promise.resolve(configuredRoles);
          }
          return Promise.resolve([]);
        }),
        spotProcurement: {
          findUnique: jest.fn().mockResolvedValue({
            id: "proc-v1",
            projectId: "project-1",
            applicantUserId: "applicant-1",
            handlerUserId: "applicant-1",
            currentVersionId: "ver-v1",
            status: "approved_in_progress",
            code: "LXCG-V1-001"
          })
        },
        spotProcurementVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "ver-v1",
            procurementId: "proc-v1",
            versionNo: 1,
            requestProtocolVersion: 1,
            status: "approved",
            totalAmountCents: 10_000n,
            handlerUserId: "applicant-1"
          })
        },
        spotProcurementLine: {
          findMany: jest.fn().mockResolvedValue([
            { id: "line-v1-1", quantity: new Prisma.Decimal("2") }
          ])
        },
        user: {
          findUnique: jest.fn().mockResolvedValue({
            id: "applicant-1",
            name: "张物资",
            isActive: true
          })
        },
        userPosition: {
          findMany: jest.fn().mockResolvedValue([
            { positionId: "pos-0", userId: "material-dir-1", projectId: null },
            { positionId: "pos-1", userId: "director-1", projectId: null },
            { positionId: "pos-2", userId: "finance-1", projectId: null },
            { positionId: "pos-3", userId: "boss-1", projectId: null }
          ])
        },
        position: {
          findMany: jest.fn().mockResolvedValue([
            { id: "pos-0", key: "material_director" },
            { id: "pos-1", key: "comprehensive_director" },
            { id: "pos-2", key: "finance_director" },
            { id: "pos-3", key: "chairman" }
          ])
        },
        projectMember: {
          findMany: jest.fn().mockResolvedValue([
            { userId: "pm-1", positionKey: "project_manager" }
          ])
        },
        spotProcurementPayment: {
          findUnique: jest.fn(),
          findMany: jest.fn().mockResolvedValue(existingPayments),
          create: jest.fn(({ data }: { data: Record<string, unknown> }) =>
            Promise.resolve({
              id: "pay-v1-direct-new",
              projectId: "project-1",
              procurementId: "proc-v1",
              procurementVersionId: "ver-v1",
              ...data
            })
          ),
          update: jest.fn(({ where, data }: { where: { id: string }; data: Record<string, unknown> }) =>
            Promise.resolve({
              id: where.id,
              projectId: "project-1",
              procurementId: "proc-v1",
              procurementVersionId: "ver-v1",
              code: "LXCG-V1-001-V1-P003",
              status: "approval_pending",
              settlementAmountCents: 850_000n,
              supplierBalanceAmountCents: 0n,
              companyPaymentAmountCents: 850_000n,
              paidAmountCents: 0n,
              executedSupplierBalanceAmountCents: 0n,
              canceledAmountCents: 0n,
              canceledCompanyPaymentAmountCents: 0n,
              canceledSupplierBalanceAmountCents: 0n,
              paymentPath: "supplier_direct",
              paymentMethod: "bank_transfer",
              ...data
            })
          )
        },
        spotProcurementPaymentLine: {
          findMany: jest.fn().mockResolvedValue([])
        },
        spotProcurementPaymentMethodOption: {
          deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
          createMany: jest.fn().mockResolvedValue({ count: 1 }),
          findMany: jest.fn().mockResolvedValue([{ paymentMethod: "bank_transfer" }])
        },
        spotProcurementPaymentChannel: {
          deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
          create: jest.fn().mockResolvedValue({
            id: "ch-v1-1",
            channelType: "bank_transfer",
            accountNameSnapshot: "新五金商行",
            bankNameSnapshot: "建设银行",
            accountNumberSnapshot: "6227001122334455",
            isPrimary: true
          }),
          findMany: jest.fn().mockResolvedValue([{ id: "ch-v1-1", isPrimary: true }])
        },
        spotProcurementPaymentAttachment: {
          deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
          createMany: jest.fn().mockResolvedValue({ count: 0 })
        },
        auditLog: { findMany: jest.fn().mockResolvedValue([]) },
        approvalInstance: {
          create: jest.fn().mockResolvedValue({ id: "appr-v1-pay-1" })
        }
      };
      const prisma = {
        $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx)),
        spotProcurementPayment: {
          findUnique: jest.fn()
        }
      };
      const approvalForms = {
        tryRefreshLatestForBusiness: jest.fn().mockResolvedValue(undefined)
      };
      const service = new SpotProcurementPaymentService(
        prisma as never,
        makeAudit() as never,
        makePilot() as never,
        {} as never,
        {} as never,
        {} as never,
        approvalForms as never,
        {} as never,
        {} as never
      );
      return { service, tx, prisma };
    };

    const overBudgetImmediate = buildV1PaymentHarness();
    const submitted = await overBudgetImmediate.service.createDirectPayment("proc-v1", "applicant-1", {
      requestedAmountCents: "850000",
      paymentType: "company_direct",
      merchantName: "新五金商行",
      payeeName: "新五金商行",
      payerAccountKind: "pending",
      paymentMethods: ["bank_transfer"],
      channels: [
        {
          channelType: "bank_transfer",
          isPrimary: true,
          accountName: "新五金商行",
          bankName: "建设银行",
          accountNumber: "6227001122334455"
        }
      ],
      actualLines: [
        {
          materialName: "膨胀螺栓",
          specification: "M12",
          unit: "盒",
          quantity: "20",
          unitPrice: "425",
          amountCents: "850000"
        }
      ],
      submitImmediately: true
    });
    expect(submitted).toMatchObject({
      code: "LXCG-V1-001-V1-P003",
      status: "approval_pending",
      settlementAmountCents: "850000"
    });
    expect(overBudgetImmediate.tx.approvalInstance.create).toHaveBeenCalledTimes(1);

    const secondDirect = buildV1PaymentHarness([
      ...existingPayments,
      {
        id: "pay-v1-direct-new",
        projectId: "project-1",
        procurementId: "proc-v1",
        procurementVersionId: "ver-v1",
        code: "LXCG-V1-001-V1-P003",
        status: "approval_pending",
        draftOrigin: "direct_v2",
        paymentType: "company_direct"
      }
    ]);
    const secondCreated = await secondDirect.service.createDirectPayment("proc-v1", "applicant-1", {
      requestedAmountCents: "500000",
      paymentType: "company_direct",
      merchantName: "第二家五金商行",
      payeeName: "第二家五金商行",
      payerAccountKind: "pending",
      paymentMethods: ["bank_transfer"],
      channels: [
        {
          channelType: "bank_transfer",
          isPrimary: true,
          accountName: "第二家五金商行",
          bankName: "工商银行",
          accountNumber: "6222021234567890"
        }
      ],
      actualLines: [
        {
          materialName: "膨胀螺栓",
          specification: "M12",
          unit: "盒",
          quantity: "12",
          unitPrice: "416.67",
          amountCents: "500000"
        }
      ],
      submitImmediately: false
    });
    expect(secondCreated).toMatchObject({
      code: "LXCG-V1-001-V1-P004",
      status: "draft",
      settlementAmountCents: "500000"
    });

    const draftEditAndSubmit = buildV1PaymentHarness();
    const savedDraft = {
      id: "pay-v1-direct-draft",
      projectId: "project-1",
      procurementId: "proc-v1",
      procurementVersionId: "ver-v1",
      actualPurchaseBatchId: null,
      draftOrigin: "direct_v2",
      code: "LXCG-V1-001-V1-P004",
      status: "draft",
      paymentType: "company_direct",
      merchantNameSnapshot: "新五金商行",
      payeeNameSnapshot: "新五金商行",
      merchantPayeeMismatchNote: null,
      approvalAmountCents: 500_000n,
      settlementAmountCents: 500_000n,
      companyPaymentAmountCents: 500_000n,
      supplierBalanceAmountCents: 0n,
      paidAmountCents: 0n,
      executedSupplierBalanceAmountCents: 0n,
      canceledAmountCents: 0n,
      canceledCompanyPaymentAmountCents: 0n,
      canceledSupplierBalanceAmountCents: 0n,
      payerAccountKind: "pending",
      payerCompanyEntityId: null,
      handlerUserId: "applicant-1"
    };
    draftEditAndSubmit.tx.spotProcurementPayment.findUnique.mockResolvedValue(savedDraft);
    draftEditAndSubmit.prisma.spotProcurementPayment.findUnique.mockResolvedValue({
      paymentType: "company_direct",
      merchantNameSnapshot: "新五金商行"
    });
    const updatedDraft = await draftEditAndSubmit.service.updateDraft(
      "pay-v1-direct-draft",
      "applicant-1",
      {
        paymentType: "company_direct",
        merchantName: "新五金商行",
        payeeName: "新五金商行",
        requestedAmountCents: "920000",
        payerAccountKind: "pending",
        paymentMethods: ["bank_transfer"],
        channels: [
          {
            channelType: "bank_transfer",
            isPrimary: true,
            accountName: "新五金商行",
            bankName: "建设银行",
            accountNumber: "6227001122334455"
          }
        ],
        actualLines: [
          {
            materialName: "膨胀螺栓",
            quantity: "25",
            unitPrice: "368",
            amountCents: "920000"
          }
        ]
      }
    );
    expect(updatedDraft).toMatchObject({
      id: "pay-v1-direct-draft",
      settlementAmountCents: "920000"
    });

    draftEditAndSubmit.tx.spotProcurementPayment.findUnique.mockResolvedValue({
      ...savedDraft,
      approvalAmountCents: 920_000n,
      settlementAmountCents: 920_000n,
      companyPaymentAmountCents: 920_000n
    });
    const submittedDraft = await draftEditAndSubmit.service.submit(
      "pay-v1-direct-draft",
      "applicant-1"
    );
    expect(submittedDraft).toMatchObject({
      id: "pay-v1-direct-draft",
      status: "approval_pending"
    });
    expect(draftEditAndSubmit.tx.approvalInstance.create).toHaveBeenCalledTimes(1);

    const collaboratorCheck = buildV1PaymentHarness();
    collaboratorCheck.tx.spotProcurementPayment.findUnique.mockResolvedValue({
      ...savedDraft,
      handlerUserId: "director-1"
    });
    collaboratorCheck.prisma.spotProcurementPayment.findUnique.mockResolvedValue({
      paymentType: "company_direct",
      merchantNameSnapshot: "新五金商行"
    });
    collaboratorCheck.tx.userPosition.findMany.mockResolvedValue([]);
    collaboratorCheck.tx.position.findMany.mockResolvedValue([]);
    collaboratorCheck.tx.projectMember.findMany.mockResolvedValue([]);
    await expect(
      collaboratorCheck.service.updateDraft("pay-v1-direct-draft", "unrelated-user", {
        paymentType: "company_direct",
        merchantName: "新五金商行",
        payeeName: "新五金商行",
        requestedAmountCents: "920000",
        paymentMethods: ["bank_transfer"],
        channels: [
          {
            channelType: "bank_transfer",
            isPrimary: true,
            accountName: "新五金商行",
            bankName: "建设银行",
            accountNumber: "6227001122334455"
          }
        ]
      })
    ).rejects.toThrow(ForbiddenException);
    await expect(
      collaboratorCheck.service.submit("pay-v1-direct-draft", "unrelated-user")
    ).rejects.toThrow(ForbiddenException);
    await expect(
      collaboratorCheck.service.updateDraft("pay-v1-direct-draft", "applicant-1", {
        paymentType: "company_direct",
        merchantName: "新五金商行",
        payeeName: "新五金商行",
        requestedAmountCents: "960000",
        paymentMethods: ["bank_transfer"],
        channels: [
          {
            channelType: "bank_transfer",
            isPrimary: true,
            accountName: "新五金商行",
            bankName: "建设银行",
            accountNumber: "6227001122334455"
          }
        ]
      })
    ).resolves.toMatchObject({
      id: "pay-v1-direct-draft",
      settlementAmountCents: "960000"
    });
  });

  it("closes a V1 approved_in_progress procurement even when unsubmitted legacy draft payments exist", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([
        {
          id: "proc-v1",
          projectId: "project-1",
          code: "LXCG-V1-001",
          applicantUserId: "applicant-1",
          handlerUserId: "applicant-1",
          currentVersionId: "ver-v1",
          status: "approved_in_progress",
          closedAt: null
        }
      ]),
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: {
        count: jest.fn().mockResolvedValue(0)
      },
      expenseClaim: {
        count: jest.fn().mockResolvedValue(0)
      },
      spotProcurement: {
        update: jest.fn().mockResolvedValue({ id: "proc-v1", status: "closed" })
      }
    };
    const prisma = {
      $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx))
    };
    const service = new SpotProcurementApplicationService(
      prisma as never,
      makeAudit() as never,
      makePilot() as never,
      {} as never
    );

    const closed = await service.closeProcurement("proc-v1", "applicant-1", "旧单已采购完毕");
    expect(closed.status).toBe("closed");
    expect(tx.spotProcurementPayment.count).toHaveBeenCalledWith({
      where: { procurementId: "proc-v1", status: "approval_pending" }
    });
  });

  it("does not write originalDebtorCompanyId/Name on createDirectPayment or updateDraft for company payer and clears primaryPaymentChannelId before deleting channels", async () => {
    const company = {
      id: "company-entity-1",
      name: "宏盛建设集团有限公司",
      unifiedSocialCreditCode: "91530000MA6K123456"
    };
    const ops: string[] = [];
    const tx = {
      $queryRaw: jest.fn((sql: Prisma.Sql) => {
        const text = sql.strings.join(" ");
        if (text.includes('FROM "SpotProcurementVersion"') || text.includes('FROM "SpotProcurementPayment" pay')) {
          return Promise.resolve([
            {
              requestProtocolVersion: 1,
              id: "ver-v1",
              procurementId: "proc-v1",
              projectId: "project-1",
              procurementCode: "LXCG-V1-001",
              currentVersionId: "ver-v1",
              rootStatus: "approved_in_progress",
              versionStatus: "approved",
              versionNo: 1,
              supplierPartyId: "sup-1",
              supplierKey: "sup-key-1",
              supplierNameSnapshot: "老建材商行",
              totalAmountCents: 10_000n,
              handlerUserId: "applicant-1"
            }
          ]);
        }
        return Promise.resolve([]);
      }),
      spotProcurement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "proc-v1",
          projectId: "project-1",
          applicantUserId: "applicant-1",
          handlerUserId: "applicant-1",
          currentVersionId: "ver-v1",
          status: "approved_in_progress",
          code: "LXCG-V1-001"
        })
      },
      spotProcurementVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "ver-v1",
          procurementId: "proc-v1",
          versionNo: 1,
          requestProtocolVersion: 1,
          status: "approved",
          totalAmountCents: 10_000n,
          handlerUserId: "applicant-1"
        })
      },
      spotProcurementLine: { findMany: jest.fn().mockResolvedValue([]) },
      user: {
        findUnique: jest.fn().mockResolvedValue({
          id: "applicant-1",
          name: "张物资",
          isActive: true
        })
      },
      companyEntity: { findFirst: jest.fn().mockResolvedValue(company) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue({
          id: "pay-company-draft",
          projectId: "project-1",
          procurementId: "proc-v1",
          procurementVersionId: "ver-v1",
          actualPurchaseBatchId: null,
          draftOrigin: "direct_v2",
          code: "LXCG-V1-001-V1-P001",
          status: "draft",
          paymentType: "company_direct",
          merchantNameSnapshot: "测试商行",
          payeeNameSnapshot: "测试商行",
          merchantPayeeMismatchNote: null,
          approvalAmountCents: 50_000n,
          settlementAmountCents: 50_000n,
          companyPaymentAmountCents: 50_000n,
          supplierBalanceAmountCents: 0n,
          paidAmountCents: 0n,
          executedSupplierBalanceAmountCents: 0n,
          canceledAmountCents: 0n,
          canceledCompanyPaymentAmountCents: 0n,
          canceledSupplierBalanceAmountCents: 0n,
          payerAccountKind: "pending",
          payerCompanyEntityId: null,
          primaryPaymentChannelId: "ch-existing-primary",
          handlerUserId: "applicant-1"
        }),
        create: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
          id: "pay-company-draft",
          code: "LXCG-V1-001-V1-P001",
          settlementAmountCents: 50_000n,
          supplierBalanceAmountCents: 0n,
          companyPaymentAmountCents: 50_000n,
          paidAmountCents: 0n,
          executedSupplierBalanceAmountCents: 0n,
          canceledAmountCents: 0n,
          canceledCompanyPaymentAmountCents: 0n,
          canceledSupplierBalanceAmountCents: 0n,
          paymentPath: "supplier_direct",
          paymentMethod: "bank_transfer",
          ...data
        })),
        update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
          ops.push(data.primaryPaymentChannelId === null ? "clear_primary_channel" : "update_payment");
          return {
          id: "pay-company-draft",
          projectId: "project-1",
          procurementId: "proc-v1",
          procurementVersionId: "ver-v1",
          code: "LXCG-V1-001-V1-P001",
          status: "draft",
          settlementAmountCents: 60_000n,
          supplierBalanceAmountCents: 0n,
          companyPaymentAmountCents: 60_000n,
          paidAmountCents: 0n,
          executedSupplierBalanceAmountCents: 0n,
          canceledAmountCents: 0n,
          canceledCompanyPaymentAmountCents: 0n,
          canceledSupplierBalanceAmountCents: 0n,
          paymentPath: "supplier_direct",
          paymentMethod: "bank_transfer",
          ...data
        };
        })
      },
      spotProcurementPaymentLine: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentMethodOption: {
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
        findMany: jest.fn().mockResolvedValue([{ paymentMethod: "bank_transfer" }])
      },
      spotProcurementPaymentChannel: {
        deleteMany: jest.fn().mockImplementation(async () => {
          ops.push("delete_channels");
          return { count: 1 };
        }),
        create: jest.fn().mockResolvedValue({
          id: "ch-company-1",
          channelType: "bank_transfer",
          accountNameSnapshot: "测试商行",
          bankNameSnapshot: "建设银行",
          accountNumberSnapshot: "6227001122334455",
          isPrimary: true
        }),
        findMany: jest.fn().mockResolvedValue([{ id: "ch-company-1", isPrimary: true }])
      },
      spotProcurementPaymentAttachment: {
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        createMany: jest.fn().mockResolvedValue({ count: 0 })
      },
      auditLog: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { create: jest.fn().mockResolvedValue({ id: "appr-1" }) }
    };
    const prisma = {
      $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx)),
      spotProcurementPayment: {
        findUnique: jest.fn().mockResolvedValue({
          paymentType: "company_direct",
          merchantNameSnapshot: "测试商行"
        })
      }
    };
    const service = new SpotProcurementPaymentService(
      prisma as never,
      makeAudit() as never,
      makePilot() as never,
      {} as never,
      {} as never,
      {} as never,
      { tryRefreshLatestForBusiness: jest.fn().mockResolvedValue(undefined) } as never,
      {} as never,
      {} as never,
      {} as never
    );

    await service.createDirectPayment("proc-v1", "applicant-1", {
      requestedAmountCents: "50000",
      paymentType: "company_direct",
      merchantName: "测试商行",
      payeeName: "测试商行",
      payerAccountKind: "company",
      payerCompanyEntityId: company.id,
      paymentMethods: ["bank_transfer"],
      channels: [
        {
          channelType: "bank_transfer",
          isPrimary: true,
          accountName: "测试商行",
          bankName: "建设银行",
          accountNumber: "6227001122334455"
        }
      ],
      submitImmediately: false
    });

    const createPayload = tx.spotProcurementPayment.create.mock.calls[0]?.[0]?.data as Record<string, unknown>;
    expect(createPayload.payerAccountKind).toBe("company");
    expect(createPayload.payerCompanyEntityId).toBe(company.id);
    expect(createPayload.payerCompanyNameSnapshot).toBe(company.name);
    expect(createPayload).not.toHaveProperty("originalDebtorCompanyId");
    expect(createPayload).not.toHaveProperty("originalDebtorCompanyName");

    ops.length = 0;
    await service.updateDraft("pay-company-draft", "applicant-1", {
      paymentType: "company_direct",
      merchantName: "测试商行",
      payeeName: "测试商行",
      payerAccountKind: "company",
      payerCompanyEntityId: company.id,
      requestedAmountCents: "60000",
      paymentMethods: ["bank_transfer"],
      channels: [
        {
          channelType: "bank_transfer",
          isPrimary: true,
          accountName: "测试商行",
          bankName: "建设银行",
          accountNumber: "6227001122334455"
        }
      ]
    });

    expect(ops).toEqual(["clear_primary_channel", "delete_channels", "update_payment"]);
    const updatePayload = tx.spotProcurementPayment.update.mock.calls.at(-1)?.[0]?.data as Record<string, unknown>;
    expect(updatePayload.payerAccountKind).toBe("company");
    expect(updatePayload.payerCompanyEntityId).toBe(company.id);
    expect(updatePayload).not.toHaveProperty("originalDebtorCompanyId");
    expect(updatePayload).not.toHaveProperty("originalDebtorCompanyName");
  });

  it("preserves existing masked bank account snapshot when updating a direct_v2 bank_transfer draft without re-typing accountNumber", async () => {
    const tx = {
      spotProcurement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "proc-v2",
          projectId: "project-1",
          code: "LXCG-V2-001",
          status: "approved_in_progress",
          currentVersionId: "ver-v2",
          applicantUserId: "applicant-1",
          handlerUserId: "applicant-1"
        })
      },
      spotProcurementVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "ver-v2",
          procurementId: "proc-v2",
          versionNo: 1,
          status: "approved",
          totalAmountCents: null,
          handlerUserId: "applicant-1"
        })
      },
      spotProcurementLine: { findMany: jest.fn().mockResolvedValue([]) },
      user: {
        findUnique: jest.fn().mockResolvedValue({
          id: "applicant-1",
          name: "张物资",
          isActive: true
        })
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: {
        findUnique: jest.fn().mockResolvedValue({
          id: "pay-direct-bank-draft",
          projectId: "project-1",
          procurementId: "proc-v2",
          procurementVersionId: "ver-v2",
          actualPurchaseBatchId: null,
          draftOrigin: "direct_v2",
          code: "LXCG-V2-001-V1-P001",
          status: "draft",
          paymentType: "company_direct",
          paymentMethod: "bank_transfer",
          merchantNameSnapshot: "测试商行",
          payeeNameSnapshot: "测试商行",
          payeeBankAccountSnapshot: "6227001122334455",
          merchantPayeeMismatchNote: null,
          approvalAmountCents: 50_000n,
          settlementAmountCents: 50_000n,
          companyPaymentAmountCents: 50_000n,
          supplierBalanceAmountCents: 0n,
          paidAmountCents: 0n,
          executedSupplierBalanceAmountCents: 0n,
          canceledAmountCents: 0n,
          canceledCompanyPaymentAmountCents: 0n,
          canceledSupplierBalanceAmountCents: 0n,
          payerAccountKind: "pending",
          payerCompanyEntityId: null,
          primaryPaymentChannelId: "ch-prev",
          handlerUserId: "applicant-1"
        }),
        update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
          id: "pay-direct-bank-draft",
          projectId: "project-1",
          procurementId: "proc-v2",
          procurementVersionId: "ver-v2",
          code: "LXCG-V2-001-V1-P001",
          status: "draft",
          settlementAmountCents: 75_000n,
          supplierBalanceAmountCents: 0n,
          companyPaymentAmountCents: 75_000n,
          paidAmountCents: 0n,
          executedSupplierBalanceAmountCents: 0n,
          canceledAmountCents: 0n,
          canceledCompanyPaymentAmountCents: 0n,
          canceledSupplierBalanceAmountCents: 0n,
          ...data
        }))
      },
      spotProcurementPaymentMethodOption: {
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
        createMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      spotProcurementPaymentChannel: {
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
          id: "ch-new",
          ...data
        }))
      }
    };
    const prisma = {
      $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx))
    };
    const service = new SpotProcurementPaymentService(
      prisma as never,
      makeAudit() as never,
      makePilot() as never,
      {} as never,
      {} as never,
      {} as never,
      { tryRefreshLatestForBusiness: jest.fn().mockResolvedValue(undefined) } as never,
      {} as never,
      {} as never,
      {} as never
    );

    await service.updateDraft("pay-direct-bank-draft", "applicant-1", {
      paymentType: "company_direct",
      merchantName: "测试商行",
      payeeName: "测试商行",
      requestedAmountCents: "75000",
      paymentMethods: ["bank_transfer"],
      channels: [
        {
          channelType: "bank_transfer",
          isPrimary: true,
          accountName: "测试商行",
          bankName: "建设银行"
        }
      ]
    });

    const createdChannel = tx.spotProcurementPaymentChannel.create.mock.calls[0]?.[0]?.data as Record<string, unknown>;
    expect(createdChannel.accountNumberSnapshot).toBe("6227001122334455");
  });

  it("keeps cashier execution duty alive after spot procurement is marked closed and blocks closing draft/approval_pending", async () => {
    const pilot = makePilot();
    const dutyTx = {
      spotProcurement: {
        findUnique: jest.fn().mockResolvedValue({
          projectId: "project-1",
          currentVersionId: "ver-1",
          status: "closed"
        })
      },
      spotProcurementVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "ver-1",
          procurementId: "proc-1",
          status: "approved"
        })
      },
      spotProcurementDiscrepancy: {
        findFirst: jest.fn().mockResolvedValue(null)
      }
    };
    const remaining = await currentSpotPaymentDuty(dutyTx as never, pilot as never, {
      id: "pay-1",
      projectId: "project-1",
      procurementId: "proc-1",
      procurementVersionId: "ver-1",
      code: "LXCG-2026-001-V1-P001",
      status: "approved_pending_payment",
      payerAccountKind: "company",
      companyPaymentAmountCents: 100_000n,
      canceledCompanyPaymentAmountCents: 0n,
      paidAmountCents: 20_000n,
      updatedAt: new Date("2026-12-21T00:00:00.000Z"),
      handlerUserId: "material-1",
      payeeNameSnapshot: "测试商行",
      payerCompanyNameSnapshot: "测试公司"
    });
    expect(remaining).toBe(80_000n);

    dutyTx.spotProcurement.findUnique.mockResolvedValue({
      projectId: "project-1",
      currentVersionId: "ver-1",
      status: "voided"
    });
    const voidedRemaining = await currentSpotPaymentDuty(dutyTx as never, pilot as never, {
      id: "pay-1",
      projectId: "project-1",
      procurementId: "proc-1",
      procurementVersionId: "ver-1",
      code: "LXCG-2026-001-V1-P001",
      status: "approved_pending_payment",
      payerAccountKind: "company",
      companyPaymentAmountCents: 100_000n,
      canceledCompanyPaymentAmountCents: 0n,
      paidAmountCents: 0n,
      updatedAt: new Date("2026-12-21T00:00:00.000Z"),
      handlerUserId: "material-1",
      payeeNameSnapshot: "测试商行",
      payerCompanyNameSnapshot: "测试公司"
    });
    expect(voidedRemaining).toBeNull();

    for (const blockedStatus of ["draft", "approval_pending"] as const) {
      const appTx = {
        $queryRaw: jest.fn().mockResolvedValue([
          {
            id: "proc-blocked",
            projectId: "project-1",
            status: blockedStatus,
            applicantUserId: "applicant-1",
            handlerUserId: "applicant-1",
            currentVersionId: "ver-1",
            closedAt: null
          }
        ])
      };
      const appService = new SpotProcurementApplicationService(
        { $transaction: jest.fn((fn: (client: typeof appTx) => unknown) => fn(appTx)) } as never,
        makeAudit() as never,
        pilot as never,
        {} as never
      );
      await expect(
        appService.closeProcurement("proc-blocked", "applicant-1", "提前办结")
      ).rejects.toThrow(ConflictException);
    }
  });

  it("rejects creating a new direct spot payment with retired handler_reimbursement paymentType", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValueOnce([
        {
          id: "ver-1",
          procurementId: "proc-1",
          projectId: "project-1",
          procurementCode: "LXCG-2026-001",
          currentVersionId: "ver-1",
          rootStatus: "approved_in_progress",
          versionStatus: "approved",
          versionNo: 1,
          requestProtocolVersion: 2,
          supplierPartyId: null,
          supplierKey: "pending",
          supplierNameSnapshot: null,
          handlerUserId: "applicant-1",
          totalAmountCents: null
        }
      ]),
      spotProcurement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "proc-1",
          projectId: "project-1",
          applicantUserId: "applicant-1",
          handlerUserId: "applicant-1",
          status: "approved_in_progress",
          code: "LXCG-2026-001"
        })
      }
    };
    const service = new SpotProcurementPaymentService(
      { $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx)) } as never,
      makeAudit() as never,
      makePilot() as never,
      {} as never,
      {} as never,
      {} as never,
      { tryRefreshLatestForBusiness: jest.fn().mockResolvedValue(undefined) } as never,
      {} as never,
      {} as never
    );

    await expect(
      service.createDirectPayment("proc-1", "applicant-1", {
        requestedAmountCents: "50000",
        paymentType: "handler_reimbursement" as unknown as "company_direct",
        merchantName: "五金店",
        paymentMethods: ["wechat"],
        channels: [{ channelType: "wechat", isPrimary: true }]
      })
    ).rejects.toThrow(BadRequestException);
  });

  it("enforces clientRequestKey idempotency and same-amount active duplicate confirmation in createDirectPayment", async () => {
    const existingP001 = {
      id: "pay-p001",
      projectId: "project-1",
      procurementId: "proc-ys",
      procurementVersionId: "ver-ys-v2",
      code: "LXCG-20261221-001-V2-P001",
      status: "approval_pending",
      settlementAmountCents: 1_096_500n,
      supplierBalanceAmountCents: 0n,
      companyPaymentAmountCents: 1_096_500n,
      paidAmountCents: 0n,
      executedSupplierBalanceAmountCents: 0n,
      canceledAmountCents: 0n,
      canceledCompanyPaymentAmountCents: 0n,
      canceledSupplierBalanceAmountCents: 0n,
      approvalAmountCents: 1_096_500n,
      handlerUserId: "applicant-1",
      createdByUserId: "applicant-1",
      draftOrigin: "direct_v2",
      invalidatedAt: null
    };
    const buildHarness = (options: {
      existingPayments?: Array<Record<string, unknown>>;
      priorAudit?: Record<string, unknown> | null;
    } = {}) => {
      const existingPayments = options.existingPayments ?? [];
      const createdAudits: Array<Record<string, unknown>> = [];
      const tx = {
        $queryRaw: jest
          .fn()
          .mockResolvedValueOnce([
            {
              requestProtocolVersion: 2,
              id: "ver-ys-v2",
              procurementId: "proc-ys",
              projectId: "project-1",
              procurementCode: "LXCG-20261221-001",
              currentVersionId: "ver-ys-v2",
              rootStatus: "approved_in_progress",
              versionStatus: "approved",
              versionNo: 2,
              supplierPartyId: null,
              supplierKey: "pending",
              supplierNameSnapshot: "",
              handlerUserId: "applicant-1",
              totalAmountCents: null
            }
          ])
          .mockResolvedValueOnce(existingPayments),
        spotProcurement: {
          findUnique: jest.fn().mockResolvedValue({
            id: "proc-ys",
            projectId: "project-1",
            applicantUserId: "applicant-1",
            handlerUserId: "applicant-1",
            status: "approved_in_progress",
            code: "LXCG-20261221-001"
          })
        },
        user: {
          findUnique: jest.fn().mockResolvedValue({ id: "applicant-1", name: "杨帅", isActive: true })
        },
        userPosition: {
          findMany: jest.fn().mockResolvedValue([{ positionId: "pos-mat", projectId: "project-1" }])
        },
        position: {
          findMany: jest.fn().mockResolvedValue([{ id: "pos-mat", key: "material_staff" }])
        },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        auditLog: {
          findFirst: jest.fn().mockResolvedValue(options.priorAudit ?? null),
          findMany: jest.fn().mockResolvedValue([])
        },
        spotProcurementPayment: {
          create: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
            id: "pay-created",
            ...data
          })),
          update: jest.fn().mockResolvedValue({})
        },
        spotProcurementPaymentChannel: {
          create: jest.fn().mockResolvedValue({ id: "ch-1", isPrimary: true })
        },
        spotProcurementPaymentMethodOption: {
          createMany: jest.fn().mockResolvedValue({ count: 1 })
        },
        approvalInstance: {
          create: jest.fn().mockResolvedValue({ id: "appr-new" })
        }
      };
      const audit = {
        record: jest.fn().mockImplementation(async (_tx: unknown, payload: Record<string, unknown>) => {
          createdAudits.push(payload);
        })
      };
      const service = new SpotProcurementPaymentService(
        { $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx)) } as never,
        audit as never,
        makePilot() as never,
        {} as never,
        {} as never,
        {} as never,
        { tryRefreshLatestForBusiness: jest.fn().mockResolvedValue(undefined) } as never,
        {} as never,
        {} as never
      );
      return { service, tx, createdAudits };
    };

    const baseDto = {
      requestedAmountCents: "1096500",
      paymentType: "company_direct" as const,
      merchantName: "云南鸿立鑫有限公司",
      payeeName: "云南鸿立鑫有限公司",
      payerAccountKind: "pending" as const,
      paymentMethods: ["bank_transfer" as const],
      channels: [
        {
          channelType: "bank_transfer" as const,
          isPrimary: true,
          accountName: "云南鸿立鑫有限公司",
          bankName: "建设银行",
          accountNumber: "622700001111"
        }
      ],
      submitImmediately: false,
      clientRequestKey: "req-key-001"
    };

    // 1) First creation stores clientRequestKey & requestFingerprint in audit metadata
    const first = buildHarness();
    const created = await first.service.createDirectPayment("proc-ys", "applicant-1", baseDto);
    expect(created.id).toBe("pay-created");
    const recordedMeta = first.createdAudits[0]?.metadata as Record<string, unknown>;
    expect(recordedMeta.clientRequestKey).toBe("req-key-001");
    expect(typeof recordedMeta.requestFingerprint).toBe("string");

    // 2) Exact retry with same clientRequestKey & fingerprint returns existing payment idempotently
    const replay = buildHarness({
      existingPayments: [existingP001],
      priorAudit: {
        businessId: existingP001.id,
        actorUserId: "applicant-1",
        metadata: {
          procurementId: "proc-ys",
          clientRequestKey: "req-key-001",
          requestFingerprint: recordedMeta.requestFingerprint
        }
      }
    });
    const replayed = await replay.service.createDirectPayment("proc-ys", "applicant-1", baseDto);
    expect(replayed.id).toBe(existingP001.id);
    expect(replay.tx.spotProcurementPayment.create).not.toHaveBeenCalled();

    // 3) Same clientRequestKey with different amount fails with SPOT_PAYMENT_IDEMPOTENCY_CONFLICT
    const conflict = buildHarness({
      existingPayments: [existingP001],
      priorAudit: {
        businessId: existingP001.id,
        actorUserId: "applicant-1",
        metadata: {
          procurementId: "proc-ys",
          clientRequestKey: "req-key-001",
          requestFingerprint: recordedMeta.requestFingerprint
        }
      }
    });
    await expect(
      conflict.service.createDirectPayment("proc-ys", "applicant-1", {
        ...baseDto,
        requestedAmountCents: "500000"
      })
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: "SPOT_PAYMENT_IDEMPOTENCY_CONFLICT" })
    });

    // 4) New request with exact same amount as existing active P001 (without confirmDuplicateSubmit) is blocked
    const dupBlocked = buildHarness({ existingPayments: [existingP001] });
    await expect(
      dupBlocked.service.createDirectPayment("proc-ys", "applicant-1", {
        ...baseDto,
        clientRequestKey: "req-key-002",
        payeeName: "云南鸿立鑫建材有限公司",
        merchantPayeeMismatchNote: "全称"
      })
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: "SPOT_PAYMENT_DUPLICATE_CONFIRM_REQUIRED",
        existingPaymentId: "pay-p001",
        existingPaymentCode: "LXCG-20261221-001-V2-P001"
      })
    });
    expect(dupBlocked.tx.spotProcurementPayment.create).not.toHaveBeenCalled();

    // 5) Explicit confirmDuplicateSubmit: true allows intentional identical-amount installment
    const dupConfirmed = buildHarness({ existingPayments: [existingP001] });
    const confirmed = await dupConfirmed.service.createDirectPayment("proc-ys", "applicant-1", {
      ...baseDto,
      clientRequestKey: "req-key-003",
      confirmDuplicateSubmit: true
    });
    expect(confirmed.id).toBe("pay-created");
    expect(dupConfirmed.tx.spotProcurementPayment.create).toHaveBeenCalledTimes(1);
  });

  it("allows non-material direct_v2 collaborator to abandon draft and withdraw submitted approval", async () => {
    const updatedAt = new Date("2026-12-21T08:00:00.000Z");
    const lockedVersion = {
      id: "ver-1",
      procurementId: "proc-1",
      projectId: "project-1",
      procurementCode: "LXCG-20261221-001",
      currentVersionId: "ver-1",
      rootStatus: "approved_in_progress",
      versionStatus: "approved",
      versionNo: 1,
      requestProtocolVersion: 2,
      supplierPartyId: null,
      supplierKey: "supplier:1",
      supplierNameSnapshot: "建材商行",
      handlerUserId: "material-handler-1",
      totalAmountCents: 100_000n
    };
    const makePayment = (status: "draft" | "approval_pending") => ({
      id: "pay-direct-1",
      projectId: "project-1",
      procurementId: "proc-1",
      procurementVersionId: "ver-1",
      actualPurchaseBatchId: null,
      draftOrigin: "direct_v2",
      actualLines: null,
      code: "LXCG-20261221-001-V1-P001",
      status,
      settlementAmountCents: 50_000n,
      supplierBalanceAmountCents: 0n,
      companyPaymentAmountCents: 50_000n,
      paidAmountCents: 0n,
      executedSupplierBalanceAmountCents: 0n,
      canceledAmountCents: 0n,
      canceledCompanyPaymentAmountCents: 0n,
      canceledSupplierBalanceAmountCents: 0n,
      paymentPath: "supplier_direct",
      paymentMethod: "bank_transfer",
      paymentType: "company_direct",
      merchantNameSnapshot: "建材商行",
      merchantPayeeMismatchNote: null,
      payeePartyId: null,
      payeeUserId: null,
      payeeNameSnapshot: "建材商行",
      payeeAccountNameSnapshot: "建材商行",
      payeeBankNameSnapshot: "建行",
      payeeBankAccountSnapshot: "62220001",
      expectedPaymentAt: null,
      paymentNote: null,
      supportingAttachmentFileId: null,
      merchantPaymentProofFileId: null,
      balanceOverrideReason: null,
      payerAccountKind: "company",
      payerCompanyEntityId: "co-1",
      payerCompanyNameSnapshot: "我方公司",
      payerUnifiedSocialCreditCodeSnapshot: null,
      originalDebtorCompanyId: null,
      approvalAmountCents: 50_000n,
      primaryPaymentChannelId: null,
      handlerUserId: "collaborator-1",
      createdByUserId: "collaborator-1",
      submittedAt: status === "draft" ? null : updatedAt,
      invalidatedAt: null,
      updatedAt
    });

    // 1) Abandon unsubmitted direct_v2 draft as non-material collaborator (not version.handlerUserId)
    const abandonTx = {
      $queryRaw: jest.fn(async (query: { strings?: readonly string[] }) => {
        const sql = query.strings?.join("?") ?? "";
        if (sql.includes("jg_delete_unsubmitted_spot_payment")) {
          return [{ deleted: true }];
        }
        if (
          sql.includes('FROM "SpotProcurementVersion"') ||
          sql.includes('FROM "SpotProcurementPayment" pay')
        ) {
          return [lockedVersion];
        }
        if (sql.includes('FROM "SpotProcurementPayment"')) {
          return [makePayment("draft")];
        }
        return [];
      }),
      spotProcurementPayment: {
        findMany: jest.fn().mockResolvedValue([makePayment("draft")])
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "collaborator-1", isActive: true })
      },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      supplierBalanceReservation: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentInvoice: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentArchive: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementRefund: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const abandonService = new SpotProcurementPaymentService(
      {
        $transaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(abandonTx))
      } as never,
      { record: jest.fn().mockResolvedValue(undefined) } as never,
      makePilot() as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );
    const abandoned = await abandonService.abandonDraft("pay-direct-1", "collaborator-1", {
      expectedUpdatedAt: updatedAt.toISOString(),
      reason: "误录草稿删除"
    });
    expect(abandoned).toMatchObject({ id: "pay-direct-1", status: "deleted", deleted: true });

    // 2) Withdraw submitted direct_v2 payment approval as non-material collaborator
    const withdrawTx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([lockedVersion])
        .mockResolvedValueOnce([makePayment("approval_pending")])
        .mockResolvedValueOnce([
          {
            id: "appr-direct-1",
            businessType: "spot_procurement_payment",
            businessId: "pay-direct-1",
            status: "approval_pending",
            currentNodeIndex: 0,
            frozenNodes: [
              {
                name: "项目经理审批",
                roleKeys: ["project_manager"],
                mode: "any",
                approvedRoleKeys: [],
                protocolVersion: 1,
                executionMode: "serial"
              }
            ],
            applicantUserId: "collaborator-1"
          }
        ]),
      spotProcurementPayment: {
        findMany: jest.fn().mockResolvedValue([makePayment("approval_pending")]),
        update: jest.fn(
          async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => ({
            ...makePayment("approval_pending"),
            ...data,
            id: where.id
          })
        ),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          id: "pay-direct-cloned-2",
          ...data
        }))
      },
      spotProcurementPaymentLine: {
        findMany: jest.fn().mockResolvedValue([]),
        createMany: jest.fn().mockResolvedValue({ count: 0 })
      },
      spotProcurementPaymentChannel: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ch-direct-1",
            sortOrder: 0,
            channelType: "bank_transfer",
            accountNameSnapshot: "建材商行",
            accountNumberSnapshot: "62220001",
            bankNameSnapshot: "建行",
            channelNote: null,
            isPrimary: true
          }
        ]),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          id: "ch-direct-cloned-1",
          ...data
        }))
      },
      spotProcurementPaymentMethodOption: {
        findMany: jest.fn().mockResolvedValue([
          { paymentMethod: "bank_transfer", sortOrder: 0 }
        ]),
        createMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      spotProcurementPaymentAttachment: {
        findMany: jest.fn().mockResolvedValue([]),
        createMany: jest.fn().mockResolvedValue({ count: 0 })
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "collaborator-1", isActive: true })
      },
      approvalInstance: {
        update: jest.fn().mockResolvedValue({})
      },
      approvalActionLog: {
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn().mockResolvedValue({})
      },
      auditLog: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue({})
      }
    };
    const withdrawService = new SpotProcurementPaymentService(
      {
        $transaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(withdrawTx))
      } as never,
      { record: jest.fn().mockResolvedValue(undefined) } as never,
      makePilot() as never,
      { releaseReservation: jest.fn().mockResolvedValue(undefined) } as never,
      {} as never,
      {} as never,
      { tryRefreshLatestForBusiness: jest.fn().mockResolvedValue(undefined) } as never,
      {} as never,
      {} as never
    );
    const withdrawn = await withdrawService.withdrawApproval(
      "pay-direct-1",
      "collaborator-1",
      "需补充收款银行信息"
    );
    expect(withdrawn).toMatchObject({
      status: "withdrawn",
      newDraftPaymentId: "pay-direct-cloned-2"
    });
    expect(withdrawTx.spotProcurementPayment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          draftOrigin: "direct_v2",
          handlerUserId: "collaborator-1",
          status: "draft"
        })
      })
    );
  });
});
