import { FinancialCorrectionEntryService } from "./financial-correction-entry.service";

function serviceWith(overrides: Record<string, unknown>) {
  const prisma = {
    user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
    userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "finance-director-position" }]) },
    position: { findMany: jest.fn().mockResolvedValue([{ id: "finance-director-position", key: "finance_director" }]) },
    ...overrides
  };
  return { prisma, service: new FinancialCorrectionEntryService(prisma as never) };
}

describe("统一更正入口：权限与单据类型", () => {
  it("blocks super_admin and unauthorized non-finance company roles from reading entry capability (P1-2)", async () => {
    const superAdmin = serviceWith({
      position: { findMany: jest.fn().mockResolvedValue([{ id: "finance-director-position", key: "super_admin" }]) }
    });
    await expect(
      superAdmin.service.capability("payment_request", "pay-1", "sa-1")
    ).rejects.toThrow("系统管理员账号不可访问业务财务更正入口");

    const retiredType = serviceWith({});
    await expect(
      retiredType.service.capability("actual_purchase_batch", "batch-1", "finance-1")
    ).rejects.toThrow("该单据类型没有统一更正入口");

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
