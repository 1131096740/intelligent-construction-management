import { FinancialCorrectionEntryService } from "./financial-correction-entry.service";

function serviceWith(overrides: Record<string, unknown>) {
  const prisma = {
    user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
    userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "finance-director-position" }]) },
    position: { findMany: jest.fn().mockResolvedValue([{ id: "finance-director-position", key: "finance_director" }]) },
    actualPurchaseBatch: {
      findFirst: jest.fn().mockResolvedValue({
        id: "batch-1",
        kind: "spot_material",
        supplierName: "合成供应商",
        status: "cost_confirmed",
        totalAmountCents: 1_000_000n,
        effectiveTotalAmountCents: 800_000n,
        costVersion: 2
      })
    },
    spotProcurementPayment: {
      findMany: jest.fn().mockResolvedValue([
        { id: "payment-1", approvalAmountCents: 1_000_000n, paidAmountCents: 1_000_000n, status: "paid" }
      ])
    },
    expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
    ...overrides
  };
  return { prisma, service: new FinancialCorrectionEntryService(prisma as never) };
}

describe("统一更正入口：实际采购批次", () => {
  it("gives finance the batch correction/refund actions and reports suspension only when the confirmed amount cannot cover paid or remaining payment", async () => {
    const { service } = serviceWith({});
    const capability = await service.capability("actual_purchase_batch", "batch-1", "finance-1");
    expect(capability).toMatchObject({
      type: "actual_purchase_batch",
      id: "batch-1",
      status: "cost_confirmed",
      actualPurchaseBatch: {
        totalAmountCents: "1000000",
        effectiveTotalAmountCents: "800000",
        paidAmountCents: "1000000",
        outstandingCommittedAmountCents: "0",
        overpaidAmountCents: "200000",
        suspended: true
      }
    });
    expect(capability.actions.map(action => action.key)).toEqual([
      "correct_actual_purchase_batch",
      "record_actual_purchase_batch_refund"
    ]);
    expect(capability.guidance).toContain("暂停");
  });

  it("does not pause when corrected amount still covers paid and remaining payment", async () => {
    const { service } = serviceWith({
      actualPurchaseBatch: {
        findFirst: jest.fn().mockResolvedValue({
          id: "batch-1", kind: "spot_material", supplierName: "合成供应商", status: "cost_confirmed",
          totalAmountCents: 1_000_000n, effectiveTotalAmountCents: 1_200_000n, costVersion: 2
        })
      },
      spotProcurementPayment: {
        findMany: jest.fn().mockResolvedValue([
          { id: "payment-1", approvalAmountCents: 300_000n, paidAmountCents: 300_000n, status: "paid" },
          { id: "payment-2", approvalAmountCents: 700_000n, paidAmountCents: 0n, status: "approved_pending_payment" }
        ])
      }
    });
    const capability = await service.capability("actual_purchase_batch", "batch-1", "finance-1");
    expect((capability as { actualPurchaseBatch?: unknown }).actualPurchaseBatch).toMatchObject({ suspended: false, overpaidAmountCents: "0" });
    expect(capability.guidance).toContain("照常");
  });

  it("requires a confirmed cost before offering correction actions", async () => {
    const { service } = serviceWith({
      actualPurchaseBatch: {
        findFirst: jest.fn().mockResolvedValue({
          id: "batch-1", kind: "general", supplierName: "合成供应商", status: "recorded",
          totalAmountCents: 1_000_000n, effectiveTotalAmountCents: 1_000_000n, costVersion: 0
        })
      }
    });
    const capability = await service.capability("actual_purchase_batch", "batch-1", "finance-1");
    expect(capability.actions).toEqual([]);
    expect(capability.guidance).toContain("尚未确认");
  });

  it("blocks super_admin and unauthorized non-finance company roles from reading entry capability (P1-2)", async () => {
    const superAdmin = serviceWith({
      position: { findMany: jest.fn().mockResolvedValue([{ id: "finance-director-position", key: "super_admin" }]) }
    });
    await expect(
      superAdmin.service.capability("actual_purchase_batch", "batch-1", "sa-1")
    ).rejects.toThrow("系统管理员账号不可访问业务财务更正入口");

    const budgetDirector = serviceWith({
      position: { findMany: jest.fn().mockResolvedValue([{ id: "finance-director-position", key: "budget_director" }]) }
    });
    await expect(
      budgetDirector.service.capability("actual_purchase_batch", "batch-1", "budget-1")
    ).rejects.toThrow("当前账号无权查看该实际采购批次的更正入口");

    const paymentUnauthorized = serviceWith({
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "proj-1" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([{ projectId: "proj-1", positionKey: "employee" }]) },
      projectRosterMember: { groupBy: jest.fn().mockResolvedValue([]) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({ id: "pay-1", code: "FK-1", projectId: "proj-1", status: "paid" })
      },
      $queryRaw: jest.fn().mockResolvedValue([])
    });
    await expect(
      paymentUnauthorized.service.capability("payment_request", "pay-1", "emp-1")
    ).rejects.toThrow("当前账号无权查看该付款单据的财务更正入口");

    const materialReadonly = serviceWith({
      position: { findMany: jest.fn().mockResolvedValue([{ id: "finance-director-position", key: "material_director" }]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "proj-1" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      projectRosterMember: { groupBy: jest.fn().mockResolvedValue([]) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({ id: "pay-1", code: "FK-1", projectId: "proj-1", status: "paid" })
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([{ id: "exec-1", amountCents: 10000n, paidAt: new Date("2026-11-01") }])
      },
      $queryRaw: jest.fn().mockResolvedValue([])
    });
    await expect(
      materialReadonly.service.capability("payment_request", "pay-1", "mat-1")
    ).rejects.toThrow("当前账号无权查看该付款单据的财务更正入口");
  });

  it("keeps finance_accountant strictly read-only on payment correction/refund entry actions and routes finance_staff to execution tab", async () => {
    const basePaymentOverrides = {
      project: { findMany: jest.fn().mockResolvedValue([{ id: "proj-1" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      projectRosterMember: { groupBy: jest.fn().mockResolvedValue([]) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({ id: "pay-1", code: "FK-1", projectId: "proj-1", status: "paid" })
      },
      paymentExecution: {
        findUnique: jest.fn().mockResolvedValue({ paymentRequestId: "pay-1" }),
        findMany: jest.fn().mockResolvedValue([{ id: "exec-1", amountCents: 10000n, paidAt: new Date("2026-11-01") }])
      },
      $queryRaw: jest.fn().mockResolvedValue([])
    };

    const accountant = serviceWith({
      ...basePaymentOverrides,
      position: { findMany: jest.fn().mockResolvedValue([{ id: "finance-director-position", key: "finance_accountant" }]) }
    });
    const accResult = await accountant.service.capability("payment_execution", "exec-1", "acc-1");
    expect(accResult.actions).toEqual([
      expect.objectContaining({ key: "correct_payment_execution", enabled: false })
    ]);

    const cashier = serviceWith({
      ...basePaymentOverrides,
      position: { findMany: jest.fn().mockResolvedValue([{ id: "finance-director-position", key: "finance_staff" }]) }
    });
    const cashierResult = await cashier.service.capability("payment_request", "pay-1", "staff-1");
    expect(cashierResult.actions).toEqual([
      expect.objectContaining({ key: "correct_payment_execution", enabled: true, path: "/付款管理/pay-1?tab=execution" }),
      expect.objectContaining({ key: "record_payment_refund", enabled: true, path: "/付款管理/pay-1?tab=execution" })
    ]);
  });

  it("routes confirmed signed and formal settlements new_signed_settlement action to /结算工作台/已签登记 with projectId and contractId", async () => {
    const signedHarness = serviceWith({
      project: { findMany: jest.fn().mockResolvedValue([{ id: "proj-1" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      projectRosterMember: { groupBy: jest.fn().mockResolvedValue([]) },
      signedContractSettlement: {
        findFirst: jest.fn().mockResolvedValue({
          id: "scs-1",
          projectId: "proj-1",
          ownerUserId: "user-1",
          number: "JS-2026-001",
          contractId: "ct-1",
          state: "confirmed",
          amountYuan: "1000.00"
        })
      },
      $queryRaw: jest.fn().mockResolvedValue([])
    });
    const signedRes = await signedHarness.service.capability("settlement", "scs-1", "finance-1");
    expect(signedRes.actions).toEqual([
      expect.objectContaining({
        key: "new_signed_settlement",
        enabled: true,
        path: "/结算工作台/已签登记?projectId=proj-1&contractId=ct-1"
      })
    ]);

    const formalHarness = serviceWith({
      project: { findMany: jest.fn().mockResolvedValue([{ id: "proj-2" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      projectRosterMember: { groupBy: jest.fn().mockResolvedValue([]) },
      signedContractSettlement: { findFirst: jest.fn().mockResolvedValue(null) },
      settlement: {
        findFirst: jest.fn().mockResolvedValue({
          id: "st-2",
          projectId: "proj-2",
          preparedByUserId: "user-1",
          code: "JS-2026-002",
          contractId: "ct-2",
          status: "effective"
        })
      },
      $queryRaw: jest.fn().mockResolvedValue([])
    });
    const formalRes = await formalHarness.service.capability("settlement", "st-2", "finance-1");
    expect(formalRes.actions).toEqual([
      expect.objectContaining({
        key: "new_signed_settlement",
        enabled: true,
        path: "/结算工作台/已签登记?projectId=proj-2&contractId=ct-2"
      })
    ]);
  });
});
