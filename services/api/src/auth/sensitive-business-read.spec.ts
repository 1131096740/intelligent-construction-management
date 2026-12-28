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

      // P2-1: PG16 starts_with outer filter + WITH ORDINALITY exact :nodeIndex binding
      expect(sqlText).toContain(`starts_with(d."resourceId", instance."id" || ':')`);
      expect(sqlText).toContain(`WITH ORDINALITY AS d_nodes(d_node, ord)`);
      expect(sqlText).toContain(`d."resourceId" = instance."id" || ':' || (d_nodes.ord - 1)::text`);
      expect(sqlText).not.toContain(`d."resourceId" LIKE`);

      // P1: No recursive $.* match on d."fromUserId" (prevents A->B->C chaining via assignments[*].toUserId)
      const delegationSlice = sqlText.slice(sqlText.indexOf('FROM "ApprovalDelegation" d'));
      expect(delegationSlice).not.toContain("jsonb_path_exists");
      expect(delegationSlice).not.toContain("assignments");

      // P1 + P2-1: Governed candidate freeze enforcement + PG16 3VL-safe null-safe selectedUserId handling
      expect(delegationSlice).toContain(`COALESCE(jsonb_typeof(d_node->'selectedUserId'), '') = 'null'`);
      expect(delegationSlice).toContain(`COALESCE(jsonb_typeof(d_node->'selectedUserId'), '') = 'string'`);
      expect(delegationSlice).toContain(`length(COALESCE(d_node->>'selectedUserId', '')) > 0`);
      expect(delegationSlice).toContain(`COALESCE(d_node ? 'candidateUserIdsByRole', FALSE)`);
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
    expect(sqlText).toContain(`WITH ORDINALITY AS d_nodes(d_node, ord)`);
    expect(sqlText.slice(sqlText.indexOf('FROM "ApprovalDelegation" d'))).not.toContain("jsonb_path_exists");
    expect(sqlArg.values).toContain("payment_plan.approve");
  });

  it("P0-1: binds (businessId, roleKey) per item via paired unnest arrays and NEVER unions roles across projects in sensitiveBusinessReadAllowedBatch", async () => {
    const queryRaw = jest.fn(async (sqlArg: { strings: readonly string[]; values: readonly unknown[] }) => {
      const sqlText = sqlArg.strings.join(" ? ");
      // Must bind each (businessId, roleKey) pair via unnest(ARRAY[...]::text[], ARRAY[...]::text[])
      expect(sqlText).toContain("FROM unnest(");
      expect(sqlText).toContain("AS item_role(business_id, role_key)");
      expect(sqlText).toContain(`item_role.business_id = instance."businessId"`);
      expect(sqlText).toContain("item_role.role_key = rk.role_key");
      // Must NEVER emit the vulnerable chunkRoles IN (...) union
      expect(sqlText).not.toContain("WHERE rk.role_key IN (");

      // Parse the paired arrays directly from the SQL parameter list to simulate PG evaluation:
      // unnest(ARRAY[b1, b2]::text[], ARRAY[r1, r2]::text[])
      const unnestStart = sqlArg.strings.findIndex((s) => s.includes("FROM unnest("));
      expect(unnestStart).toBeGreaterThan(-1);
      const splitIndex = sqlArg.strings.findIndex(
        (s, idx) => idx > unnestStart && s.includes("]::text[],")
      );
      const endIndex = sqlArg.strings.findIndex(
        (s, idx) => idx > splitIndex && s.includes("]::text[]")
      );
      const boundBusinessIds = sqlArg.values.slice(unnestStart, splitIndex).map(String);
      const boundRoleKeys = sqlArg.values.slice(splitIndex, endIndex).map(String);
      expect(boundBusinessIds).toHaveLength(boundRoleKeys.length);

      const pairsByBusinessId = new Map<string, Set<string>>();
      for (let i = 0; i < boundBusinessIds.length; i += 1) {
        const bid = boundBusinessIds[i]!;
        const rk = boundRoleKeys[i]!;
        let set = pairsByBusinessId.get(bid);
        if (!set) {
          set = new Set<string>();
          pairsByBusinessId.set(bid, set);
        }
        set.add(rk);
      }

      // Project A has material_director; Project B has ONLY employee — NEVER material_director!
      expect([...(pairsByBusinessId.get("pay-proj-a") ?? [])]).toEqual(["material_director"]);
      expect([...(pairsByBusinessId.get("pay-proj-b") ?? [])]).toEqual(["employee"]);
      expect(pairsByBusinessId.get("pay-proj-b")?.has("material_director")).toBe(false);

      // Simulate two instances whose frozenNodes both require material_director:
      // ONLY pay-proj-a matches its own paired role_key; pay-proj-b MUST be denied!
      const instances = [
        { businessId: "pay-proj-a", requiredRole: "material_director" },
        { businessId: "pay-proj-b", requiredRole: "material_director" }
      ];
      return instances
        .filter((inst) => pairsByBusinessId.get(inst.businessId)?.has(inst.requiredRole))
        .map((inst) => ({ businessId: inst.businessId }));
    });
    const tx = { $queryRaw: queryRaw };

    const allowed = await sensitiveBusinessReadAllowedBatch(
      tx as never,
      "payment_request",
      "u-cross-project",
      [
        { businessId: "pay-proj-a", roleKeys: ["material_director"] },
        { businessId: "pay-proj-b", roleKeys: ["employee"] }
      ]
    );

    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(allowed.has("pay-proj-a")).toBe(true);
    expect(allowed.has("pay-proj-b")).toBe(false);
  });

  it("P0-1 + P2-1: enforces governed candidate freezes, roleScopesByRole (global vs project), null-safe selectedUserId, and dual-role super_admin exclusion in roleNodeMatchClause (single & batch)", async () => {
    const queryRaw = jest.fn().mockResolvedValue([]);
    const tx = { $queryRaw: queryRaw };

    // 1) Single-item query
    await sensitiveBusinessReadAllowed(
      tx as never,
      "settlement",
      "set-1",
      "u-mat",
      ["material_director"]
    );
    expect(queryRaw).toHaveBeenCalledTimes(1);
    const singleSql = (queryRaw.mock.calls[0]?.[0] as { strings: readonly string[] }).strings.join(" ");
    const singleRoleSlice = singleSql.slice(
      singleSql.indexOf("AS node"),
      singleSql.indexOf('FROM "ApprovalActionLog"')
    );
    // Governed candidate freeze checks + PG16 3VL-safe COALESCE in roleNodeMatchClause
    expect(singleRoleSlice).toContain(`COALESCE(node ? 'candidateUserIdsByRole', FALSE)`);
    expect(singleRoleSlice).toContain(`COALESCE(node ? 'candidateUserIds', FALSE)`);
    expect(singleRoleSlice).toContain(`COALESCE(jsonb_typeof(node->'selectedUserId'), '') = 'null'`);
    expect(singleRoleSlice).toContain(`COALESCE(jsonb_typeof(node->'selectedUserId'), '') = 'string'`);
    expect(singleRoleSlice).toContain(`length(COALESCE(node->>'selectedUserId', '')) > 0`);
    expect(singleRoleSlice).toContain(`WHEN node ? 'candidateUserIdsByRole' THEN`);
    expect(singleRoleSlice).toContain(`WHEN node ? 'candidateUserIds' THEN`);
    // roleScopesByRole global vs project checks (PG16 3VL-safe COALESCE) in roleNodeMatchClause
    expect(singleRoleSlice).toContain(`NOT IN ('global', 'project')`);
    expect(singleRoleSlice).toContain(`= 'global'`);
    expect(singleRoleSlice).toContain(`rup."projectId" IS NULL`);
    expect(singleRoleSlice).toContain(`= 'project'`);
    expect(singleRoleSlice).toContain(`FROM "Settlement" s WHERE s."id" = instance."businessId"`);
    expect(singleRoleSlice).toContain(`FROM "ProjectMember" rpm`);
    // DB-level super_admin guard
    expect(singleSql).toContain(`sa_p."key" = 'super_admin'`);

    // 2) Dual-role super_admin (super_admin + material_director) must emit NO roleNodeMatchClause and NO delegation clause
    queryRaw.mockClear();
    await sensitiveBusinessReadAllowed(
      tx as never,
      "settlement",
      "set-1",
      "u-dual-sa",
      ["super_admin", "material_director"]
    );
    const dualSingleSql = (queryRaw.mock.calls[0]?.[0] as { strings: readonly string[] }).strings.join(" ");
    expect(dualSingleSql).not.toContain("AS rk(role_key)");
    expect(dualSingleSql).not.toContain('FROM "ApprovalDelegation" d');

    // 3) Batch mode: governed candidate freeze + roleScopesByRole + per-item super_admin exclusion
    queryRaw.mockClear();
    await sensitiveBusinessReadAllowedBatch(
      tx as never,
      "project_fund_plan",
      "u-mixed",
      [
        { businessId: "plan-a", roleKeys: ["material_director"] },
        { businessId: "plan-sa", roleKeys: ["super_admin", "material_director"] }
      ]
    );
    expect(queryRaw).toHaveBeenCalledTimes(1);
    const batchArg = queryRaw.mock.calls[0]?.[0] as { strings: readonly string[]; values: readonly unknown[] };
    const batchSql = batchArg.strings.join(" ");
    const batchRoleSlice = batchSql.slice(
      batchSql.indexOf("AS node"),
      batchSql.indexOf('FROM "ApprovalActionLog"')
    );
    expect(batchRoleSlice).toContain(`COALESCE(node ? 'candidateUserIdsByRole', FALSE)`);
    expect(batchRoleSlice).toContain(`COALESCE(node ? 'candidateUserIds', FALSE)`);
    expect(batchRoleSlice).toContain(`COALESCE(jsonb_typeof(node->'selectedUserId'), '') = 'null'`);
    expect(batchRoleSlice).toContain(`NOT IN ('global', 'project')`);
    expect(batchRoleSlice).toContain(`= 'global'`);
    expect(batchRoleSlice).toContain(`= 'project'`);
    expect(batchRoleSlice).toContain(`FROM "PaymentPlan" fp WHERE fp."id" = instance."businessId"`);
    // plan-sa MUST NOT appear inside unnest business_ids (only plan-a is paired with material_director)
    const unnestIdx = batchArg.strings.findIndex((s) => s.includes("FROM unnest("));
    const splitIdx = batchArg.strings.findIndex((s, idx) => idx > unnestIdx && s.includes("]::text[],"));
    const pairedIds = batchArg.values.slice(unnestIdx, splitIdx);
    expect(pairedIds).toEqual(["plan-a"]);
  });
});
