import { Prisma } from "@prisma/client";
import {
  principalReturnPayableScopeSplit,
  principalReturnPrimaryDutyScopeKeys
} from "./fund-principal-return.service";

function makePrincipalReturnTx(options: { custodianId: string | null }) {
  const companyReg = {
    id: "reg-company",
    accountId: "acc-company",
    version: 1,
    status: "confirmed",
    balanceYuan: new Prisma.Decimal("100.0000"),
    coveredExecutionIds: [],
    sources: [
      {
        id: "src-company",
        registrationId: "reg-company",
        lineNo: 1,
        previousSourceBatchId: null,
        sourceStatus: "known",
        sourceName: "公司资金",
        projectStatus: "company_daily",
        projectId: null,
        amountYuan: new Prisma.Decimal("100.0000")
      }
    ]
  };
  const cashReg = {
    id: "reg-cash",
    accountId: "acc-cash",
    version: 1,
    status: "confirmed",
    balanceYuan: new Prisma.Decimal("50.0000"),
    coveredExecutionIds: [],
    sources: [
      {
        id: "src-cash",
        registrationId: "reg-cash",
        lineNo: 1,
        previousSourceBatchId: null,
        sourceStatus: "known",
        sourceName: "公共现金",
        projectStatus: "company_daily",
        projectId: null,
        amountYuan: new Prisma.Decimal("50.0000")
      }
    ]
  };

  return {
    registeredFundAccount: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: "acc-company",
          scopeKey: "company:comp-1",
          kind: "company",
          publicCashCustody: null,
          registrations: [companyReg]
        },
        {
          id: "acc-cash",
          scopeKey: "public_cash",
          kind: "public_cash",
          publicCashCustody: options.custodianId
            ? { currentCustodianId: options.custodianId }
            : null,
          registrations: [cashReg]
        }
      ])
    },
    registeredFundPaymentAllocation: { findMany: jest.fn().mockResolvedValue([]) },
    fundAccountBalanceRegistration: {
      findMany: jest.fn().mockResolvedValue([{ id: "reg-company" }, { id: "reg-cash" }])
    },
    fundAccountSourceBatch: {
      findMany: jest.fn().mockResolvedValue([...companyReg.sources, ...cashReg.sources])
    },
    registeredFundTransferLine: { findMany: jest.fn().mockResolvedValue([]) }
  };
}

describe("principalReturnPayableScopeSplit & primary duty isolation", () => {
  it("gives finance_staff ONLY company accounts as primary duty and NEVER public_cash", async () => {
    const tx = makePrincipalReturnTx({ custodianId: "keeper-1" });
    await expect(
      principalReturnPayableScopeSplit(tx as never, "cashier-1", ["finance_staff"])
    ).resolves.toEqual({
      primaryDutyScopeKeys: ["company:comp-1"],
      directorProxyScopeKeys: [],
      payableScopeKeys: ["company:comp-1"]
    });
  });

  it("places company accounts in directorProxyScopeKeys ONLY for finance_director (primaryDutyScopeKeys is empty, public_cash excluded)", async () => {
    const tx = makePrincipalReturnTx({ custodianId: "keeper-1" });
    await expect(
      principalReturnPayableScopeSplit(tx as never, "director-1", ["finance_director"])
    ).resolves.toEqual({
      primaryDutyScopeKeys: [],
      directorProxyScopeKeys: ["company:comp-1"],
      payableScopeKeys: ["company:comp-1"]
    });
    await expect(
      principalReturnPrimaryDutyScopeKeys(tx as never, "director-1", ["finance_director"])
    ).resolves.toEqual([]);
  });

  it("gives current comprehensive_director custodian ONLY public_cash and NEVER company accounts", async () => {
    const tx = makePrincipalReturnTx({ custodianId: "keeper-1" });
    await expect(
      principalReturnPayableScopeSplit(tx as never, "keeper-1", ["comprehensive_director"])
    ).resolves.toEqual({
      primaryDutyScopeKeys: ["public_cash"],
      directorProxyScopeKeys: [],
      payableScopeKeys: ["public_cash"]
    });
  });

  it("returns empty scopes for non-custodian comprehensive_director and finance_accountant", async () => {
    const tx = makePrincipalReturnTx({ custodianId: "keeper-1" });
    await expect(
      principalReturnPayableScopeSplit(tx as never, "other-cd", ["comprehensive_director"])
    ).resolves.toEqual({
      primaryDutyScopeKeys: [],
      directorProxyScopeKeys: [],
      payableScopeKeys: []
    });
    await expect(
      principalReturnPayableScopeSplit(tx as never, "acc-1", ["finance_accountant"])
    ).resolves.toEqual({
      primaryDutyScopeKeys: [],
      directorProxyScopeKeys: [],
      payableScopeKeys: []
    });
  });
});
