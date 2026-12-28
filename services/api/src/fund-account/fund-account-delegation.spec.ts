import { fundReviewDutyOptions } from "./fund-account-delegation";
import { FUND_REVIEW_ACTION, FUND_REVIEW_BUSINESS_TYPE, FUND_REVIEW_RESOURCE, fundReviewNodes } from "./fund-account-duty";

describe("fundReviewDutyOptions", () => {
  it("queries both in_progress (resubmitted) and approval_pending fund balance review rounds", async () => {
    const rounds = [
      {
        id: "round-resubmitted",
        businessType: FUND_REVIEW_BUSINESS_TYPE,
        flowType: "fund_account_balance_correction",
        businessId: "reg-1",
        status: "in_progress",
        currentNodeIndex: 0,
        applicantUserId: "u-cashier",
        frozenNodes: fundReviewNodes()
      },
      {
        id: "round-initial",
        businessType: FUND_REVIEW_BUSINESS_TYPE,
        flowType: "fund_account_balance_correction",
        businessId: "reg-2",
        status: "approval_pending",
        currentNodeIndex: 0,
        applicantUserId: "u-cashier",
        frozenNodes: fundReviewNodes()
      }
    ];
    const registrations: Record<string, Record<string, unknown>> = {
      "reg-1": {
        id: "reg-1",
        accountId: "acc-1",
        kind: "correction",
        status: "pending_review",
        approvalInstanceId: "round-resubmitted",
        createdByUserId: "u-cashier",
        previousRegistrationId: "open-1",
        sources: []
      },
      "reg-2": {
        id: "reg-2",
        accountId: "acc-1",
        kind: "correction",
        status: "pending_review",
        approvalInstanceId: "round-initial",
        createdByUserId: "u-cashier",
        previousRegistrationId: "open-1",
        sources: []
      }
    };
    const findManyRounds = jest.fn().mockResolvedValue(rounds);
    const tx = {
      approvalInstance: {
        findMany: findManyRounds,
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
          rounds.find((r) => r.id === where.id) ?? null
        )
      },
      fundAccountBalanceRegistration: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => registrations[where.id] ?? null),
        findMany: jest.fn().mockResolvedValue([{ id: "open-1", version: 1, status: "confirmed" }])
      },
      registeredFundAccount: {
        findUnique: jest.fn().mockResolvedValue({ id: "acc-1", kind: "public_cash", companyEntityId: null })
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "u-fd", isActive: true })
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "pos-fd" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "pos-fd", key: "finance_director" }])
      }
    };

    const options = await fundReviewDutyOptions(tx as never, "u-fd");

    expect(findManyRounds).toHaveBeenCalledWith({
      where: {
        businessType: FUND_REVIEW_BUSINESS_TYPE,
        status: { in: ["in_progress", "approval_pending"] }
      },
      orderBy: { createdAt: "desc" }
    });
    expect(options).toEqual([
      {
        value: "round-resubmitted:0",
        label: "公共现金 · 余额核对更正 · 财务主管复核",
        actionKey: FUND_REVIEW_ACTION,
        resourceType: FUND_REVIEW_RESOURCE
      },
      {
        value: "round-initial:0",
        label: "公共现金 · 余额核对更正 · 财务主管复核",
        actionKey: FUND_REVIEW_ACTION,
        resourceType: FUND_REVIEW_RESOURCE
      }
    ]);
  });
});
