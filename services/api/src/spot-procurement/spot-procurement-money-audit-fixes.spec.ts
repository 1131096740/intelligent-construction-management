import { Prisma } from "@prisma/client";
import { SpotProcurementReadService } from "./spot-procurement-read.service";

function buildSpotReadService(prisma: Record<string, unknown>, overrides?: {
  accessiblePaymentIds?: Set<string>;
  effectiveRoles?: string[];
}) {
  const access = {
    resolveProcurementViewAccess: jest.fn().mockResolvedValue("allowed"),
    accessibleProcurementIds: jest.fn().mockResolvedValue(new Set(["sp-1"])),
    accessiblePaymentIds: jest.fn().mockResolvedValue(overrides?.accessiblePaymentIds ?? new Set(["pay-1"]))
  };
  const projectVisibility = {
    visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
    effectiveRoleKeys: jest.fn().mockResolvedValue(overrides?.effectiveRoles ?? ["material_staff"])
  };
  const pilot = { isEnabled: jest.fn().mockReturnValue(true) };
  return new SpotProcurementReadService(
    prisma as never,
    projectVisibility as never,
    access as never,
    pilot as never
  );
}

describe("SpotProcurement money audit fixes (merged reimbursements, refunds, draft visibility, permission-independent occupancy, exact decimals)", () => {
  it("computes exact line estimates without JS float drift, subtracts refunds from remainingAmountCents & directPaymentPaidAmountCents, preserves full occupancy despite payment ACL cropping, and avoids double-counting merged reimbursements", async () => {
    const procurement = {
      id: "sp-1",
      code: "LXCG-2026-001",
      projectId: "proj-1",
      supplierPartyId: null,
      supplierKey: null,
      supplierNameSnapshot: null,
      applicantUserId: "u-applicant",
      handlerUserId: "u-handler",
      status: "approved_in_progress",
      approvedAmountCents: null,
      actualCostCents: null,
      currentVersionId: "ver-1",
      closedAt: null,
      closedByUserId: null,
      closeNote: null,
      voidedAt: null,
      voidReason: null,
      abandonedAt: null,
      abandonReason: null,
      createdAt: new Date("2026-12-01T00:00:00Z"),
      updatedAt: new Date("2026-12-02T00:00:00Z")
    };
    const version = {
      id: "ver-1",
      procurementId: "sp-1",
      versionNo: 1,
      status: "approved",
      reason: "五金材料",
      note: null,
      supplierPartyId: null,
      supplierKey: null,
      supplierNameSnapshot: null,
      handlerUserId: "u-handler",
      totalAmountCents: null,
      requestProtocolVersion: 2,
      estimatedTotalAmount: null,
      applicationDepartmentSnapshot: "工程部",
      applicationNameSnapshot: "张三",
      purchaserNameSnapshot: "李物资",
      purchaserDepartmentNameSnapshot: "物资部",
      requestedArrivalAt: null,
      changeReason: null,
      changeSummary: null,
      submittedAt: new Date("2026-12-01T00:00:00Z"),
      approvedAt: new Date("2026-12-01T01:00:00Z"),
      createdByUserId: "u-applicant",
      createdAt: new Date("2026-12-01T00:00:00Z"),
      updatedAt: new Date("2026-12-01T01:00:00Z")
    };
    const visiblePayment = {
      id: "pay-1",
      procurementId: "sp-1",
      projectId: "proj-1",
      procurementVersionId: "ver-1",
      code: "LXFK-001",
      status: "partially_paid",
      paymentType: "company_direct",
      draftOrigin: "direct_v2",
      approvalAmountCents: 10000n,
      settlementAmountCents: 10000n,
      supplierBalanceAmountCents: 0n,
      companyPaymentAmountCents: 10000n,
      paidAmountCents: 10000n,
      executedSupplierBalanceAmountCents: 0n,
      canceledAmountCents: 0n,
      canceledCompanyPaymentAmountCents: 0n,
      canceledSupplierBalanceAmountCents: 0n,
      handlerUserId: "u-handler",
      createdByUserId: "u-handler",
      payeeNameSnapshot: "建材商",
      merchantNameSnapshot: "建材商",
      payerAccountKind: "company",
      payerCompanyEntityId: "co-1",
      payerCompanyNameSnapshot: "甲公司",
      invalidatedAt: null,
      submittedAt: new Date("2026-12-02T00:00:00Z"),
      approvedAt: new Date("2026-12-02T01:00:00Z"),
      createdAt: new Date("2026-12-02T00:00:00Z"),
      updatedAt: new Date("2026-12-02T01:00:00Z")
    };
    const hiddenActivePayment = {
      ...visiblePayment,
      id: "pay-2-hidden",
      code: "LXFK-002",
      status: "approved_pending_payment",
      approvalAmountCents: 5000n,
      settlementAmountCents: 5000n,
      companyPaymentAmountCents: 5000n,
      paidAmountCents: 0n,
      handlerUserId: "u-other"
    };
    const hiddenDraftPayment = {
      ...visiblePayment,
      id: "pay-3-other-draft",
      code: "LXFK-003",
      status: "draft",
      approvalAmountCents: 99999n,
      settlementAmountCents: 99999n,
      companyPaymentAmountCents: 99999n,
      paidAmountCents: 0n,
      handlerUserId: "u-other",
      submittedAt: null,
      approvedAt: null
    };

    const prisma = {
      spotProcurement: {
        findUnique: jest.fn().mockResolvedValue(procurement)
      },
      project: {
        findFirst: jest.fn().mockResolvedValue({ id: "proj-1", code: "XM-1", name: "测试项目" }),
        findUnique: jest.fn().mockResolvedValue({ id: "proj-1", code: "XM-1", name: "测试项目" })
      },
      spotProcurementVersion: {
        findMany: jest.fn().mockResolvedValue([version])
      },
      spotProcurementLine: {
        // 1.005 * 100 = 100.50 元 (10050 分) + 19.99 * 3 = 59.97 元 (5997 分) = 16047 分;
        // JS float 1.005 * 100 * 100 = 10049.999999999998 (Math.round ok) but 1.15 * 100 = 114.99999999999999; 35.855 * 100 = 3585.4999999999995 (float rounds to 3585 instead of 3586!)
        findMany: jest.fn().mockResolvedValue([
          {
            id: "line-1",
            procurementVersionId: "ver-1",
            lineNo: 1,
            materialName: "精算测试件",
            specification: null,
            unit: "套",
            quantity: new Prisma.Decimal("100"),
            estimatedUnitPrice: new Prisma.Decimal("35.855"),
            estimatedAmount: null,
            invoiceMode: null,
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
      spotProcurementPayment: {
        findMany: jest.fn().mockResolvedValue([visiblePayment, hiddenActivePayment, hiddenDraftPayment])
      },
      spotProcurementReceipt: {
        findFirst: jest.fn().mockResolvedValue(null),
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      spotProcurementDiscrepancy: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      spotProcurementRefund: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "refund-1",
            procurementId: "sp-1",
            paymentId: "pay-1",
            amountCents: 3000n,
            receivedAt: new Date("2026-12-03T00:00:00Z"),
            createdAt: new Date("2026-12-03T00:00:00Z")
          }
        ])
      },
      spotProcurementAbnormalTermination: {
        findFirst: jest.fn().mockResolvedValue(null),
        findUnique: jest.fn().mockResolvedValue(null)
      },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
      businessEntrySubmissionSnapshot: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecution: {
        findFirst: jest.fn().mockResolvedValue({ id: "exec-1" }),
        findMany: jest.fn().mockResolvedValue([
          { id: "exec-1", paymentId: "pay-1", amountCents: 10000n, voidedAt: null, paidAt: new Date("2026-12-02T02:00:00Z") }
        ])
      },
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null)
      },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      supplierBalanceReservation: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentArchive: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentLine: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentChannel: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentMethodOption: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentAttachment: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentInvoice: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: { findMany: jest.fn().mockResolvedValue([]) },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "u-applicant", name: "张三" },
          { id: "u-handler", name: "李物资" }
        ])
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      actualPurchaseBatch: { findFirst: jest.fn().mockResolvedValue(null) },
      spotProcurementCloseAttachment: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaimAttachment: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "claim-single-1",
            code: "BX-SINGLE-1",
            claimType: "reimbursement",
            status: "paid",
            payeeNameSnapshot: "员工A",
            applicantNameSnapshot: "员工A",
            handledByNameSnapshot: "员工A",
            handledByUserId: "u-handler",
            applicantUserId: "u-handler",
            requestedAmountCents: 2000n,
            fundedAmountCents: 2000n,
            createdAt: new Date("2026-12-02T05:00:00Z")
          }
        ])
      },
      expenseClaimProcurementLink: {
        findMany: jest.fn().mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
          if (where.spotProcurementId) {
            return [
              {
                expenseClaimId: "claim-merged-1",
                expenseClaim: {
                  id: "claim-merged-1",
                  code: "BX-MERGED-1",
                  claimType: "reimbursement",
                  status: "paid",
                  payeeNameSnapshot: "员工B",
                  applicantNameSnapshot: "员工B",
                  handledByNameSnapshot: "员工B",
                  handledByUserId: "u-other",
                  applicantUserId: "u-other",
                  requestedAmountCents: 45000n,
                  fundedAmountCents: 45000n,
                  createdAt: new Date("2026-12-02T06:00:00Z")
                }
              }
            ];
          }
          return [
            { expenseClaimId: "claim-merged-1", spotProcurement: { code: "LXCG-2026-001" } },
            { expenseClaimId: "claim-merged-1", spotProcurement: { code: "LXCG-2026-002" } }
          ];
        })
      }
    };

    const proxyPrisma = new Proxy(prisma as Record<string, unknown>, {
      get(target, prop: string) {
        if (prop in target) return target[prop];
        return {
          findMany: jest.fn().mockResolvedValue([]),
          findFirst: jest.fn().mockResolvedValue(null),
          findUnique: jest.fn().mockResolvedValue(null)
        };
      }
    });
    const service = buildSpotReadService(proxyPrisma, {
      accessiblePaymentIds: new Set(["pay-1"])
    });
    const detail = await service.getProcurement("sp-1", "u-handler");

    // 1. Detail payment list remains strictly ACL-filtered (only pay-1 visible, not pay-2-hidden or pay-3-other-draft)
    expect(detail.payments.map((p) => p.id)).toEqual(["pay-1"]);

    // 2. Shortage refund (3000) reduces netPaidAmountCents to 7000 without adding refunded shortage back into remainingAmountCents (0)
    expect(detail.paymentSummary).toMatchObject({
      approvalAmountCents: "10000",
      actualPaidAmountCents: "10000",
      refundAmountCents: "3000",
      netPaidAmountCents: "7000",
      remainingAmountCents: "0"
    });

    // 3. Exact decimal line estimate: 100 * 35.855 = 3585.50元 = 358550分 (exact Decimal, zero float drift)
    expect(detail.settlementSummary.estimatedAmountCents).toBe("358550");

    // 4. Settlement summary includes ALL active payments (pay-1: 10000 + pay-2-hidden: 5000 = 15000)
    //    AND excludes other user's draft payment (pay-3-other-draft: 99999 -> draftPaymentCount=0)
    //    AND subtracts refund from directPaymentPaidAmountCents (10000 - 3000 = 7000)
    //    AND does NOT double-count merged reimbursement (45000) into reimbursementAmountCents / totalOccupiedAmountCents
    expect(detail.settlementSummary).toMatchObject({
      directPaymentCount: 2,
      directPaymentRequestedAmountCents: "15000",
      directPaymentPaidAmountCents: "7000",
      reimbursementCount: 2,
      reimbursementAmountCents: "2000",
      reimbursementPaidAmountCents: "2000",
      mergedReimbursementCount: 1,
      mergedReimbursementTotalAmountCents: "45000",
      mergedReimbursementPaidAmountCents: "45000",
      totalOccupiedAmountCents: "17000",
      draftPaymentCount: 0,
      draftAmountCents: "0"
    });

    // 5. Deterministic mergedReimbursement prefers merged claim, and mergedReimbursements contains full ordered list
    expect(detail.mergedReimbursement?.claimCode).toBe("BX-MERGED-1");
    expect((detail as unknown as { mergedReimbursements: Array<{ claimCode: string }> }).mergedReimbursements.map((c) => c.claimCode)).toEqual([
      "BX-SINGLE-1",
      "BX-MERGED-1"
    ]);
  });

  it("keeps actor's own draft reimbursement visible in spot list (copies handledByUserId) while hiding other users' drafts and matching detail order for multiple reimbursements", async () => {
    const procurement = {
      id: "sp-1",
      code: "LXCG-2026-001",
      projectId: "proj-1",
      supplierPartyId: null,
      supplierNameSnapshot: "测试商",
      applicantUserId: "u-me",
      handlerUserId: "u-me",
      status: "approved_in_progress",
      approvedAmountCents: 0n,
      actualCostCents: null,
      currentVersionId: "ver-1",
      closedAt: null,
      voidedAt: null,
      abandonedAt: null,
      createdAt: new Date("2026-12-01T00:00:00Z"),
      updatedAt: new Date("2026-12-02T00:00:00Z")
    };
    const version = {
      id: "ver-1",
      procurementId: "sp-1",
      versionNo: 1,
      status: "approved",
      reason: "材料采购",
      requestProtocolVersion: 2,
      estimatedTotalAmount: new Prisma.Decimal("500.00"),
      totalAmountCents: 0n,
      handlerUserId: "u-me",
      applicationDepartmentSnapshot: "工程部",
      applicationNameSnapshot: "本人",
      purchaserNameSnapshot: "本人",
      purchaserDepartmentNameSnapshot: "物资部",
      requestedArrivalAt: null,
      createdAt: new Date("2026-12-01T00:00:00Z"),
      updatedAt: new Date("2026-12-01T00:00:00Z")
    };
    const prisma = {
      spotProcurement: {
        findMany: jest.fn().mockResolvedValue([procurement])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "proj-1", code: "XM-1", name: "测试项目" }])
      },
      spotProcurementVersion: {
        findMany: jest.fn().mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
          where.status === "approval_pending" ? [] : [version]
        )
      },
      spotProcurementLine: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementReceipt: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementDiscrepancy: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementRefund: { findMany: jest.fn().mockResolvedValue([]) },
      actualPurchaseBatch: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementReceiptDelegation: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null)
      },
      user: { findMany: jest.fn().mockResolvedValue([{ id: "u-me", name: "本人" }]) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "claim-my-draft",
            code: "BX-MY-DRAFT",
            status: "draft",
            handledByUserId: "u-me",
            spotProcurementId: "sp-1",
            applicantNameSnapshot: "本人",
            payeeNameSnapshot: "本人",
            requestedAmountCents: 1200n,
            fundedAmountCents: 0n,
            createdAt: new Date("2026-12-02T01:00:00Z")
          },
          {
            id: "claim-other-draft",
            code: "BX-OTHER-DRAFT",
            status: "draft",
            handledByUserId: "u-other",
            spotProcurementId: "sp-1",
            applicantNameSnapshot: "他人",
            payeeNameSnapshot: "他人",
            requestedAmountCents: 8888n,
            fundedAmountCents: 0n,
            createdAt: new Date("2026-12-02T02:00:00Z")
          }
        ])
      },
      expenseClaimProcurementLink: {
        findMany: jest.fn().mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
          if (where.spotProcurementId) {
            return [
              {
                spotProcurementId: "sp-1",
                expenseClaimId: "claim-1",
                expenseClaim: {
                  id: "claim-1",
                  code: "BX-FIRST",
                  status: "paid",
                  handledByUserId: "u-me",
                  applicantNameSnapshot: "本人",
                  payeeNameSnapshot: "本人",
                  requestedAmountCents: 5000n,
                  fundedAmountCents: 5000n,
                  createdAt: new Date("2026-12-02T03:00:00Z")
                }
              },
              {
                spotProcurementId: "sp-1",
                expenseClaimId: "claim-2",
                expenseClaim: {
                  id: "claim-2",
                  code: "BX-SECOND",
                  status: "approval_pending",
                  handledByUserId: "u-me",
                  applicantNameSnapshot: "本人",
                  payeeNameSnapshot: "本人",
                  requestedAmountCents: 3000n,
                  fundedAmountCents: 0n,
                  createdAt: new Date("2026-12-02T04:00:00Z")
                }
              }
            ];
          }
          return [
            { expenseClaimId: "claim-1" },
            { expenseClaimId: "claim-2" }
          ];
        })
      }
    };

    const service = buildSpotReadService(prisma, { accessiblePaymentIds: new Set() });
    const list = await service.listProcurements("u-me", { page: 1, pageSize: 20 });
    expect(list.items).toHaveLength(1);
    const item = list.items[0] as unknown as {
      mergedReimbursement: { claimCode: string } | null;
      mergedReimbursements: Array<{ claimCode: string }>;
      settlementSummary: {
        draftReimbursementCount: number;
        draftAmountCents: string;
        reimbursementCount: number;
        reimbursementAmountCents: string;
        reimbursementPaidAmountCents: string;
      };
    };

    // Own draft counted (1200), other user's draft excluded (8888)
    expect(item.settlementSummary.draftReimbursementCount).toBe(1);
    expect(item.settlementSummary.draftAmountCents).toBe("1200");
    expect(item.settlementSummary.reimbursementCount).toBe(2);
    expect(item.settlementSummary.reimbursementAmountCents).toBe("8000");
    expect(item.settlementSummary.reimbursementPaidAmountCents).toBe("5000");
    // Deterministic order: earliest active link first (BX-FIRST, not overwritten by BX-SECOND!)
    expect(item.mergedReimbursement?.claimCode).toBe("BX-FIRST");
    expect(item.mergedReimbursements.map((c) => c.claimCode)).toEqual([
      "BX-MY-DRAFT",
      "BX-FIRST",
      "BX-SECOND"
    ]);
  });
});
