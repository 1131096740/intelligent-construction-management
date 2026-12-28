import {
  sensitiveBusinessReadAllowed,
  sensitiveBusinessReadAllowedBatch,
  type SensitiveBusinessReadType
} from "./sensitive-business-read";

describe("sensitiveBusinessReadAllowed & sensitiveBusinessReadAllowedBatch active ApprovalDelegation support", () => {
  it.each([
    ["settlement", "settlement.approve", '"Settlement"'],
    ["payment_request", "payment.approve", '"PaymentRequest"'],
    ["project_fund_plan", "payment_plan.approve", '"PaymentPlan"']
  ] as const)(
    "checks active ApprovalDelegation window, scope, and super_admin exclusion for %s",
    async (businessType: SensitiveBusinessReadType, expectedActionKey: string, expectedTable: string) => {
      const queryRaw = jest.fn().mockResolvedValue([{ id: "inst-delegated-1" }]);
      const tx = { $queryRaw: queryRaw };

      const allowed = await sensitiveBusinessReadAllowed(
        tx as never,
        businessType,
        "biz-1",
        "u-delegate",
        ["employee"]
      );

      expect(allowed).toBe(true);
      expect(queryRaw).toHaveBeenCalledTimes(1);
      const sqlArg = queryRaw.mock.calls[0]?.[0] as { strings: readonly string[]; values: readonly unknown[] };
      const sqlText = sqlArg.strings.join(" ");
      expect(sqlText).toContain('FROM "ApprovalDelegation" d');
      expect(sqlText).toContain('d."enabled" = TRUE');
      expect(sqlText).toContain('d."startsAt" <= NOW()');
      expect(sqlText).toContain('d."endsAt" >= NOW()');
      expect(sqlText).toContain("instance.\"status\" IN ('in_progress', 'approval_pending')");
      expect(sqlText).toContain("sa_p.\"key\" = 'super_admin'");
      expect(sqlText).toContain(expectedTable);
      expect(sqlArg.values).toContain(expectedActionKey);
      expect(sqlArg.values).toContain("u-delegate");
    }
  );

  it("strictly excludes super_admin from ApprovalDelegation read expansion in both single and batch modes", async () => {
    const queryRaw = jest.fn().mockResolvedValue([]);
    const tx = { $queryRaw: queryRaw };

    await sensitiveBusinessReadAllowed(
      tx as never,
      "payment_request",
      "pay-1",
      "u-super-admin",
      ["super_admin"]
    );
    expect(queryRaw).toHaveBeenCalledTimes(1);
    const singleSql = (queryRaw.mock.calls[0]?.[0] as { strings: readonly string[] }).strings.join(" ");
    expect(singleSql).not.toContain('FROM "ApprovalDelegation" d');

    queryRaw.mockClear();
    await sensitiveBusinessReadAllowedBatch(
      tx as never,
      "project_fund_plan",
      "u-super-admin",
      [
        { businessId: "plan-1", roleKeys: ["super_admin"] },
        { businessId: "plan-2", roleKeys: ["super_admin"] }
      ]
    );
    expect(queryRaw).toHaveBeenCalledTimes(1);
    const batchSql = (queryRaw.mock.calls[0]?.[0] as { strings: readonly string[] }).strings.join(" ");
    expect(batchSql).not.toContain('FROM "ApprovalDelegation" d');
  });

  it("supports delegated reads for project_fund_plan in sensitiveBusinessReadAllowedBatch in O(1) query", async () => {
    const queryRaw = jest.fn().mockResolvedValue([{ businessId: "plan-delegated" }]);
    const tx = { $queryRaw: queryRaw };

    const allowed = await sensitiveBusinessReadAllowedBatch(
      tx as never,
      "project_fund_plan",
      "u-delegate",
      [
        { businessId: "plan-delegated", roleKeys: ["employee"] },
        { businessId: "plan-unrelated", roleKeys: ["employee"] }
      ]
    );

    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect([...allowed]).toEqual(["plan-delegated"]);
    const sqlArg = queryRaw.mock.calls[0]?.[0] as { strings: readonly string[]; values: readonly unknown[] };
    const sqlText = sqlArg.strings.join(" ");
    expect(sqlText).toContain('FROM "ApprovalDelegation" d');
    expect(sqlArg.values).toContain("payment_plan.approve");
  });
});
