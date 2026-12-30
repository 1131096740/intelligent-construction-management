import {
  SpotProcurementPaymentExecutionOperatingSourceAdapter,
  SpotProcurementRefundOperatingSourceAdapter
} from "./spot-procurement-operating-source.adapter";
import { SpotProcurementApplicationService } from "./spot-procurement-application.service";
import { SpotProcurementClosureService } from "./spot-procurement-closure.service";
import { BadRequestException, ConflictException } from "@nestjs/common";

describe("Audit 2D: Spot procurement legacy payer, public_cash refund, createVersion, abnormal termination & closure", () => {
  const affiliate = {
    assignmentId: "aff-1",
    businessPartyVersionId: "bpv-aff-1",
    name: "挂靠施工企业",
    creditCode: "91520100MA00000001"
  };

  it("maps legacy (paymentType=null) company-paid spot execution & refund to participating_company, and maps public_cash spot refund to public_cash_funds_increase without throwing 400", () => {
    const execAdapter = new SpotProcurementPaymentExecutionOperatingSourceAdapter();
    const legacyCompanyExec = execAdapter.toOperatingFactInput({
      projectId: "proj-1",
      sourceType: "spot_procurement_payment_execution",
      sourceBusinessId: "exec-leg-1",
      sourceBusinessCode: "LXFK-LEG-1",
      sourceVersion: 1,
      status: "confirmed",
      sourceSnapshot: {
        formalStatus: "confirmed",
        paymentId: "pay-leg-1",
        procurementId: "sp-1",
        procurementCode: "LXCG-1",
        paymentType: null,
        payerCompanyEntityId: "company-a",
        payeeId: "downstream:供应商甲",
        amountCents: "50000",
        paidAt: "2026-12-05T00:00:00.000Z",
        confirmedAt: "2026-12-05T01:00:00.000Z",
        executedByUserId: "cashier-1",
        voucherFileIds: ["v-1"],
        operatingLedgerEffectiveDate: "2026-01-01T00:00:00.000Z",
        affiliate
      }
    });
    expect(legacyCompanyExec.input.subjects.actualPayer).toEqual({
      kind: "participating_company",
      id: "company-a"
    });
    expect(legacyCompanyExec.input.impacts[0]).toEqual(
      expect.objectContaining({
        impactKind: "company_project_funds_decrease",
        subject: { kind: "participating_company", id: "company-a" }
      })
    );

    const refundAdapter = new SpotProcurementRefundOperatingSourceAdapter();
    const legacyCompanyRefund = refundAdapter.toOperatingFactInput({
      projectId: "proj-1",
      sourceType: "spot_procurement_refund",
      sourceBusinessId: "ref-leg-1",
      sourceBusinessCode: "零采退款/LXCG-1/ref-leg-1",
      sourceVersion: 1,
      status: "confirmed",
      sourceSnapshot: {
        formalStatus: "confirmed",
        receiptReviewId: "rr-1",
        paymentId: "pay-leg-1",
        procurementId: "sp-1",
        procurementCode: "LXCG-1",
        paymentType: null,
        payerCompanyEntityId: "company-a",
        refundCounterpartyId: "downstream:供应商甲",
        amountCents: "10000",
        receivedAt: "2026-12-06T00:00:00.000Z",
        confirmedAt: "2026-12-06T01:00:00.000Z",
        recordedByUserId: "cashier-1",
        voucherFileId: "v-2",
        operatingLedgerEffectiveDate: "2026-01-01T00:00:00.000Z",
        affiliate
      }
    });
    expect(legacyCompanyRefund.input.subjects.payee).toEqual({
      kind: "participating_company",
      id: "company-a"
    });
    expect(legacyCompanyRefund.input.impacts[0]).toEqual(
      expect.objectContaining({
        impactKind: "company_project_funds_increase",
        subject: { kind: "participating_company", id: "company-a" }
      })
    );

    const publicCashRefund = refundAdapter.toOperatingFactInput({
      projectId: "proj-1",
      sourceType: "spot_procurement_refund",
      sourceBusinessId: "ref-pub-1",
      sourceBusinessCode: "零采退款/LXCG-1/ref-pub-1",
      sourceVersion: 1,
      status: "confirmed",
      sourceSnapshot: {
        formalStatus: "confirmed",
        receiptReviewId: "rr-1",
        paymentId: "pay-pub-1",
        procurementId: "sp-1",
        procurementCode: "LXCG-1",
        paymentType: "company_direct",
        payerAccountKind: "public_cash",
        payerCompanyEntityId: null,
        refundCounterpartyId: "downstream:供应商甲",
        amountCents: "8000",
        receivedAt: "2026-12-07T00:00:00.000Z",
        confirmedAt: "2026-12-07T01:00:00.000Z",
        recordedByUserId: "keeper-1",
        voucherFileId: "v-3",
        operatingLedgerEffectiveDate: "2026-01-01T00:00:00.000Z",
        affiliate
      }
    });
    expect(publicCashRefund.input.subjects.payee).toEqual({
      kind: "public_cash",
      id: "public_cash"
    });
    expect(publicCashRefund.input.impacts[0]).toEqual(
      expect.objectContaining({
        impactKind: "public_cash_funds_increase",
        direction: "increase",
        subjectRole: "payee",
        subject: { kind: "public_cash", id: "public_cash" },
        amountCents: 8000n
      })
    );
  });

  it("SpotProcurementApplicationService.createVersion blocks when active payments exist and reject/withdraw abnormal termination resolve requested dead-end", async () => {
    const procurement = {
      id: "sp-1",
      code: "LXCG-1",
      projectId: "proj-1",
      status: "approved_in_progress",
      currentVersionId: "ver-1",
      requestProtocolVersion: 2,
      createdByUserId: "handler-1",
      applicantUserId: "handler-1",
      handlerUserId: "handler-1",
      supplierId: null,
      supplierNameSnapshot: "供应商甲"
    };
    const termination = {
      id: "term-1",
      procurementId: "sp-1",
      status: "requested",
      reason: "暂缓采购",
      requestedByUserId: "handler-1",
      requestedAt: new Date("2026-12-05T00:00:00.000Z")
    };
    const termUpdate = jest.fn().mockImplementation(async ({ data }) => {
      Object.assign(termination, data);
      return { count: 1 };
    });
    const tx = {
      $queryRaw: jest.fn().mockImplementation(async (query: { strings?: string[] }) => {
        const text = query?.strings?.join(" ") ?? "";
        if (text.includes("SpotProcurementAbnormalTermination")) {
          return [termination];
        }
        if (text.includes("SpotProcurementVersion")) {
          return [
            {
              id: "ver-1",
              procurementId: "sp-1",
              versionNo: 1,
              status: "approved",
              reason: "初始采购",
              note: null,
              supplierPartyId: null,
              supplierKey: null,
              supplierNameSnapshot: "供应商甲",
              handlerUserId: "handler-1",
              applicationDepartmentSnapshot: "工程部",
              applicationNameSnapshot: "水泥采购",
              purchaserNameSnapshot: "经办人",
              purchaserDepartmentId: null,
              purchaserDepartmentNameSnapshot: "工程部",
              requestedArrivalAt: null,
              estimatedTotalAmount: null,
              totalAmountCents: null,
              changeReason: null,
              changeSummary: null,
              submittedAt: new Date("2026-12-01T00:00:00.000Z"),
              approvedAt: new Date("2026-12-02T00:00:00.000Z"),
              createdByUserId: "handler-1"
            }
          ];
        }
        return [procurement];
      }),
      project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", isActive: true }) },
      user: {
        findUnique: jest.fn().mockResolvedValue({
          id: "handler-1",
          name: "经办人",
          isActive: true,
          departmentId: "dept-1",
          department: { id: "dept-1", name: "工程部" }
        })
      },
      department: {
        findUnique: jest.fn().mockResolvedValue({ id: "dept-1", name: "工程部", isActive: true })
      },
      spotProcurement: {
        findUnique: jest.fn().mockResolvedValue(procurement),
        update: jest.fn().mockResolvedValue(procurement)
      },
      spotProcurementVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "ver-1",
          procurementId: "sp-1",
          versionNo: 1,
          status: "approved",
          lines: []
        }),
        findFirst: jest.fn().mockResolvedValue({
          id: "ver-1",
          procurementId: "sp-1",
          versionNo: 1,
          status: "approved",
          lines: []
        })
      },
      spotProcurementLine: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "line-1",
            versionId: "ver-1",
            sortOrder: 1,
            materialName: "水泥",
            specification: null,
            unit: "吨",
            quantity: "10",
            estimatedUnitPrice: null,
            estimatedAmount: null,
            note: null,
            invoiceMode: null,
            invoiceType: null,
            vatRateOptionId: null,
            vatRateValueSnapshot: null,
            vatRateLabelSnapshot: null,
            unitPrice: null,
            amountCents: null,
            usageLocation: null
          }
        ])
      },
      spotProcurementAttachment: {
        findMany: jest.fn().mockResolvedValue([])
      },
      spotProcurementPayment: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pay-active", code: "LXFK-1", status: "approved_pending_payment" }
        ])
      },
      spotProcurementPaymentExecution: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      spotProcurementAbnormalTermination: {
        findUnique: jest.fn().mockImplementation(async () => termination),
        update: termUpdate,
        updateMany: termUpdate
      },
      userPosition: {
        findMany: jest.fn().mockImplementation(async ({ where }: { where: { userId: string; projectId: string | null } }) => {
          if (where.userId === "director-1" && where.projectId === null) {
            return [{ positionId: "pos-md" }];
          }
          if (where.userId === "handler-1" && where.projectId === "proj-1") {
            return [{ positionId: "pos-ms" }];
          }
          return [];
        })
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pos-md", key: "finance_director" },
          { id: "pos-ms", key: "material_staff" }
        ])
      }
    };
    const prisma = {
      $transaction: jest.fn(async (cb: (c: typeof tx) => Promise<unknown>) => cb(tx))
    };
    const service = new SpotProcurementApplicationService(
      prisma as never,
      { record: jest.fn().mockResolvedValue(undefined) } as never,
      { assertEnabled: jest.fn().mockReturnValue(undefined) } as never,
      { tryRefreshLatestForBusiness: jest.fn().mockResolvedValue(undefined) } as never
    );

    // 1. createVersion rejects when approved_pending_payment exists (prevents zombie payments)
    await expect(
      service.createVersion("sp-1", "handler-1", {
        changeReason: "补改清单",
        reason: "补改清单",
        lines: [{ materialName: "水泥", unit: "吨", quantity: "10" }]
      } as never)
    ).rejects.toThrow(ConflictException);

    // 2. withdrawAbnormalTermination transitions requested -> withdrawn for requester
    await service.withdrawAbnormalTermination("sp-1", "handler-1", { reason: "恢复正常采购" });
    expect(termUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "withdrawn" })
      })
    );

    // 3. rejectAbnormalTermination transitions requested -> rejected for reviewer (with mandatory reason)
    termination.status = "requested";
    expect(() =>
      service.rejectAbnormalTermination("sp-1", "director-1", { reason: "   " })
    ).toThrow(BadRequestException);
    await service.rejectAbnormalTermination("sp-1", "director-1", { reason: "资料不全驳回" });
    expect(termUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "rejected" })
      })
    );
  });

  it("SpotProcurementClosureService.recalculateAndClose excludes draft/returned/rejected payments and deducts canceledCompanyPaymentAmountCents", async () => {
    const closure = new SpotProcurementClosureService(
      { record: jest.fn().mockResolvedValue(undefined) } as never
    );
    const procUpdate = jest.fn().mockResolvedValue({});
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([
        {
          id: "sp-1",
          code: "LXCG-1",
          projectId: "proj-1",
          status: "approved_in_progress",
          currentVersionId: "ver-1",
          approvedAmountCents: null,
          actualCostCents: 80_000n
        }
      ]),
      spotProcurement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "sp-1",
          code: "LXCG-1",
          projectId: "proj-1",
          status: "approved_in_progress",
          currentVersionId: "ver-1",
          approvedAmountCents: null,
          actualCostCents: 80_000n
        }),
        update: procUpdate,
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      spotProcurementVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "ver-1",
          procurementId: "sp-1",
          totalAmountCents: null,
          status: "approved"
        }),
        count: jest.fn().mockResolvedValue(0)
      },
      spotProcurementReceipt: {
        findUnique: jest.fn().mockResolvedValue({
          id: "rcpt-1",
          procurementVersionId: "ver-1",
          currentRevisionNo: 1,
          status: "reviewed",
          submittedAt: new Date("2026-12-03T00:00:00.000Z"),
          actualCostCents: 80_000n
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      spotProcurementReceiptReview: {
        findFirst: jest.fn().mockResolvedValue({
          id: "rr-1",
          receiptRevisionNo: 1,
          procurementVersionId: "ver-1",
          decision: "approved"
        })
      },
      spotProcurementReceiptLine: {
        findMany: jest.fn().mockResolvedValue([
          {
            procurementLineId: "line-1",
            actualCostCents: 80_000n,
            replenishmentPending: false
          }
        ])
      },
      spotProcurementPayment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pay-paid",
            procurementVersionId: "ver-1",
            status: "paid",
            paymentType: "company_direct",
            approvalAmountCents: 100_000n,
            settlementAmountCents: 100_000n,
            companyPaymentAmountCents: 100_000n,
            canceledCompanyPaymentAmountCents: 20_000n,
            paidAmountCents: 80_000n,
            supplierBalanceAmountCents: 0n,
            canceledSupplierBalanceAmountCents: 0n,
            executedSupplierBalanceAmountCents: 0n,
            invalidatedAt: null
          },
          {
            id: "pay-returned-noise",
            procurementVersionId: "ver-old",
            status: "returned",
            paymentType: "company_direct",
            approvalAmountCents: 999_999n,
            settlementAmountCents: 999_999n,
            companyPaymentAmountCents: 999_999n,
            canceledCompanyPaymentAmountCents: 0n,
            paidAmountCents: 0n,
            supplierBalanceAmountCents: 0n,
            canceledSupplierBalanceAmountCents: 0n,
            executedSupplierBalanceAmountCents: 0n,
            invalidatedAt: null
          }
        ])
      },
      supplierBalanceReservation: {
        findMany: jest.fn().mockResolvedValue([])
      },
      spotProcurementDiscrepancy: {
        findMany: jest.fn().mockResolvedValue([])
      },
      spotProcurementRefund: {
        findMany: jest.fn().mockResolvedValue([])
      },
      supplierBalanceEntry: {
        findMany: jest.fn().mockResolvedValue([])
      },
      invoiceAllocation: {
        findMany: jest.fn().mockResolvedValue([
          {
            procurementVersionId: "ver-1",
            receiptId: "rcpt-1",
            receiptRevisionNo: 1,
            procurementLineId: "line-1",
            amountCents: 80_000n
          }
        ])
      },
      noInvoiceConfirmation: {
        findMany: jest.fn().mockResolvedValue([])
      },
      invoiceExceptionConfirmation: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };

    const result = await closure.recalculateAndClose(tx as never, "sp-1", "actor-1", "test");
    expect(result.closed).toBe(true);
    expect(result.canClose).toBe(true);
    expect(result.blockers).toEqual([]);
    expect(result.snapshot?.receiptIssuesResolved).toBe(true);
    expect(result.snapshot?.fundsSettledCents).toBe(80_000n);
    expect(result.snapshot?.pendingVersionChangeCount).toBe(0);
  });
});
