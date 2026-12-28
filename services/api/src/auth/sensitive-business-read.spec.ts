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
    "uses PG16 UTC TIMESTAMP(3) half-open window, starts_with scope matching, governed candidate freezes, roleScopesByRole, and super_admin exclusion for %s",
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

      // P0: UTC TIMESTAMP(3) comparison + half-open interval (>) without NOW() session timezone shift
      expect(sqlText).toContain('FROM "ApprovalDelegation" d');
      expect(sqlText).toContain('d."enabled" = TRUE');
      expect(sqlText).toContain(`d."startsAt" <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3)`);
      expect(sqlText).toContain(`d."endsAt" > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3)`);
      expect(sqlText).not.toContain("NOW()");
      expect(sqlText).not.toContain('d."endsAt" >=');

      // P2: PG16 starts_with instead of LIKE wildcard matching
      expect(sqlText).toContain(`starts_with(d."resourceId", instance."id" || ':')`);
      expect(sqlText).not.toContain(`d."resourceId" LIKE`);

      // P1: No recursive $.* match on d."fromUserId" (prevents A->B->C chaining via assignments[*].toUserId)
      const delegationSlice = sqlText.slice(sqlText.indexOf('FROM "ApprovalDelegation" d'));
      expect(delegationSlice).not.toContain("jsonb_path_exists");
      expect(delegationSlice).not.toContain("assignments");

      // P1: Governed candidate freeze enforcement (candidateUserIdsByRole / candidateUserIds / selectedUserId)
      expect(delegationSlice).toContain(`NOT (d_node ? 'candidateUserIdsByRole' OR d_node ? 'candidateUserIds' OR d_node ? 'selectedUserId')`);
      expect(delegationSlice).toContain(`WHEN d_node ? 'candidateUserIdsByRole' THEN`);
      expect(delegationSlice).toContain(`WHEN d_node ? 'candidateUserIds' THEN`);
      expect(delegationSlice).toContain(`d_node->>'selectedUserId' = d."fromUserId"`);

      // P1: roleScopesByRole global vs project enforcement
      expect(delegationSlice).toContain(`d_node->'roleScopesByRole'->>d_rk.role_key`);
      expect(delegationSlice).toContain(`<> 'project'`);
      expect(delegationSlice).toContain(`<> 'global'`);

      // Active instance, target project table, action key, and super_admin exclusion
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

  it("supports delegated reads for project_fund_plan in sensitiveBusinessReadAllowedBatch in O(1) query with identical UTC/governed SQL semantics", async () => {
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
    expect(sqlText).toContain(`d."startsAt" <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3)`);
    expect(sqlText).toContain(`d."endsAt" > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3)`);
    expect(sqlText).toContain(`starts_with(d."resourceId", instance."id" || ':')`);
    expect(sqlText.slice(sqlText.indexOf('FROM "ApprovalDelegation" d'))).not.toContain("jsonb_path_exists");
    expect(sqlArg.values).toContain("payment_plan.approve");
  });
});
