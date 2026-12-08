import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { FundAccountCashReturnService } from "./fund-account-cash-return.service";

function makeService(roles: string[]) {
  const tx = {
    user: { findUnique: jest.fn().mockResolvedValue({ id: "actor-1", isActive: true }) },
    userPosition: {
      findMany: jest.fn().mockResolvedValue(
        roles.map(key => ({ projectId: null, position: { key } }))
      )
    }
  };
  const prisma = {
    $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx))
  };
  const audit = { record: jest.fn() };
  return new FundAccountCashReturnService(prisma as never, audit as never);
}

describe("FundAccountCashReturnService validation & authorization", () => {
  it("rejects unbalanced gross != net + fee before opening any transaction", async () => {
    const service = makeService(["comprehensive_director"]);
    await expect(
      service.register("actor-1", {
        expectedRegistrationId: "reg-1",
        idempotencyKey: "key-1",
        projectId: "proj-1",
        sourceKind: "inside_contract",
        grossReturnedAmountYuan: "400000",
        netCashReceivedYuan: "390000",
        handlingFeeYuan: "8000",
        receivedOn: "2026-11-10",
        reduceOriginalCost: true,
        evidenceReference: "现金清点签收单"
      })
    ).rejects.toThrow(BadRequestException);
  });

  it("rejects outside_contract when linkedCompanyEntityId or contractId is supplied", async () => {
    const service = makeService(["comprehensive_director"]);
    await expect(
      service.register("actor-1", {
        expectedRegistrationId: "reg-1",
        idempotencyKey: "key-2",
        projectId: "proj-1",
        sourceKind: "outside_contract",
        linkedCompanyEntityId: "co-1",
        grossReturnedAmountYuan: "100000",
        netCashReceivedYuan: "98000",
        handlingFeeYuan: "2000",
        receivedOn: "2026-11-10",
        reduceOriginalCost: true,
        evidenceReference: "现金签收"
      })
    ).rejects.toThrow(BadRequestException);
  });

  it("forbids finance_staff from registering project cash return", async () => {
    const service = makeService(["finance_staff"]);
    await expect(
      service.register("actor-1", {
        expectedRegistrationId: "reg-1",
        idempotencyKey: "key-3",
        projectId: "proj-1",
        sourceKind: "other",
        grossReturnedAmountYuan: "10000",
        netCashReceivedYuan: "10000",
        handlingFeeYuan: "0",
        receivedOn: "2026-11-10",
        reduceOriginalCost: false,
        evidenceReference: "现金签收单"
      })
    ).rejects.toThrow(ForbiddenException);
  });

  it("forbids non-comprehensive_director from reversing a cash return", async () => {
    const service = makeService(["finance_director"]);
    await expect(
      service.reverse("actor-1", "cr-1", {
        expectedRegistrationId: "reg-1",
        idempotencyKey: "rev-1",
        reason: "录错金额"
      })
    ).rejects.toThrow(ForbiddenException);
  });
});
