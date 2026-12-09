import { ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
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
      data: { status: "closed", closedAt: expect.any(Date) }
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
});
