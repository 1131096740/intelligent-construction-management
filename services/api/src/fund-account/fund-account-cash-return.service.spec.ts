import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { FundAccountCashReturnService } from "./fund-account-cash-return.service";

function makeService(
  roles: string[],
  options?: {
    custodianId?: string | null;
    asOfDate?: string;
    balanceYuan?: string | null;
    passwordOk?: boolean;
  }
) {
  const custodianId = options?.custodianId === undefined ? "actor-1" : options.custodianId;
  const asOfDate = options?.asOfDate ?? "2026-11-01";
  const balanceYuan = options?.balanceYuan === undefined ? "10000.0000" : options.balanceYuan;
  const tx = {
    user: { findUnique: jest.fn().mockResolvedValue({ id: "actor-1", isActive: true }) },
    userPosition: {
      findMany: jest.fn().mockResolvedValue(
        roles.map((key, index) => ({ positionId: `pos-${index}`, projectId: null, position: { key } }))
      )
    },
    position: {
      findMany: jest.fn().mockResolvedValue(
        roles.map((key, index) => ({ id: `pos-${index}`, key }))
      )
    },
    registeredFundAccount: {
      findUnique: jest.fn().mockResolvedValue({
        id: "acc-cash",
        scopeKey: "public_cash",
        kind: "public_cash",
        publicCashCustody: custodianId ? { currentCustodianId: custodianId } : null
      })
    },
    projectCashReturnRegistration: {
      findUnique: jest.fn().mockResolvedValue(null)
    },
    fundAccountBalanceRegistration: {
      findFirst: jest.fn().mockResolvedValue({
        id: "reg-1",
        version: 1,
        status: "confirmed",
        asOfDate,
        balanceYuan: balanceYuan === null ? null : { toFixed: () => balanceYuan },
        sources: []
      })
    }
  };
  const prisma = {
    $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx))
  };
  const audit = { record: jest.fn() };
  const auth = {
    confirmPassword: jest.fn().mockImplementation(async () => {
      if (options?.passwordOk === false) {
        throw new ForbiddenException("密码核验失败");
      }
    })
  };
  return { service: new FundAccountCashReturnService(prisma as never, audit as never, auth as never), auth, tx };
}

describe("FundAccountCashReturnService validation & authorization", () => {
  it("rejects unbalanced gross != net + fee before opening any transaction", async () => {
    const { service } = makeService(["comprehensive_director"]);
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

  it("rejects outside_contract when linkedCompanyEntityId is supplied or both contract links are supplied", async () => {
    const { service } = makeService(["comprehensive_director"]);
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

    await expect(
      service.register("actor-1", {
        expectedRegistrationId: "reg-1",
        idempotencyKey: "key-2b",
        projectId: "proj-1",
        sourceKind: "outside_contract",
        contractId: "c-1",
        affiliateContractFactId: "f-1",
        grossReturnedAmountYuan: "100000",
        netCashReceivedYuan: "98000",
        handlingFeeYuan: "2000",
        receivedOn: "2026-11-10",
        reduceOriginalCost: true,
        evidenceReference: "现金签收"
      })
    ).rejects.toThrow(BadRequestException);
  });

  it("forbids finance_staff and non-custodian comprehensive_director from registering post_opening_add cash return", async () => {
    const { service: staffSvc } = makeService(["finance_staff"], { custodianId: "other-custodian" });
    await expect(
      staffSvc.register("actor-1", {
        expectedRegistrationId: "reg-1",
        openingTreatment: "post_opening_add",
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

    const { service: nonCustodianDualSvc } = makeService(["comprehensive_director", "finance_director"], {
      custodianId: "other-custodian"
    });
    await expect(
      nonCustodianDualSvc.register("actor-1", {
        expectedRegistrationId: "reg-1",
        openingTreatment: "post_opening_add",
        idempotencyKey: "key-3b",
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

  it("enforces three-state opening date policy and password confirmation for direct-confirm historical cash return", async () => {
    const { service: custodianSvc } = makeService(["comprehensive_director"], {
      custodianId: "actor-1",
      asOfDate: "2026-12-07"
    });

    // post_opening_add with receivedOn < asOfDate MUST be rejected
    await expect(
      custodianSvc.register("actor-1", {
        expectedRegistrationId: "reg-1",
        openingTreatment: "post_opening_add",
        idempotencyKey: "key-4a",
        projectId: "proj-1",
        sourceKind: "other",
        grossReturnedAmountYuan: "10000",
        netCashReceivedYuan: "10000",
        handlingFeeYuan: "0",
        receivedOn: "2026-12-06",
        reduceOriginalCost: false,
        evidenceReference: "历史回流"
      })
    ).rejects.toThrow(BadRequestException);

    // included_in_opening with receivedOn > asOfDate MUST be rejected
    await expect(
      custodianSvc.register("actor-1", {
        openingTreatment: "included_in_opening",
        idempotencyKey: "key-4b",
        projectId: "proj-1",
        sourceKind: "other",
        grossReturnedAmountYuan: "10000",
        netCashReceivedYuan: "10000",
        handlingFeeYuan: "0",
        receivedOn: "2026-12-08",
        reduceOriginalCost: false,
        evidenceReference: "核对后日期错选历史",
        confirmationPassword: "secret"
      })
    ).rejects.toThrow(BadRequestException);

    // included_in_opening direct confirm without confirmationPassword MUST be rejected
    await expect(
      custodianSvc.register("actor-1", {
        openingTreatment: "included_in_opening",
        idempotencyKey: "key-4c",
        projectId: "proj-1",
        sourceKind: "other",
        grossReturnedAmountYuan: "10000",
        netCashReceivedYuan: "10000",
        handlingFeeYuan: "0",
        receivedOn: "2026-12-05",
        reduceOriginalCost: false,
        evidenceReference: "12月5日历史回流"
      })
    ).rejects.toThrow(BadRequestException);
  });

  it("forbids finance_staff from reversing and requires confirmationPassword on reversal", async () => {
    const { service: staffSvc } = makeService(["finance_staff"], { custodianId: "other-custodian" });
    await expect(
      staffSvc.reverse("actor-1", "cr-1", {
        expectedRegistrationId: "reg-1",
        idempotencyKey: "rev-1",
        reason: "录错金额",
        confirmationPassword: "secret"
      })
    ).rejects.toThrow(ForbiddenException);

    const { service: directorSvc } = makeService(["finance_director"], { custodianId: "other-custodian" });
    await expect(
      directorSvc.reverse("actor-1", "cr-1", {
        expectedRegistrationId: "reg-1",
        idempotencyKey: "rev-2",
        reason: "录错金额",
        confirmationPassword: "   "
      })
    ).rejects.toThrow(BadRequestException);
  });
});
