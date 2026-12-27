import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildDelegationPersonOptions,
  DELEGATION_LEDGER_COLUMN_DEFINITIONS,
  DELEGATION_LEDGER_DEFAULT_SORT,
  delegationLedgerColumns,
  emptyDelegationLedgerFilters,
  filterDelegationLedgerRows,
  getDelegationCreateDisabledReason,
  mapDelegationLedgerRows,
  resolveDelegationTargetPath,
  resolveNextDelegationTableSort,
  sortDelegationLedgerRows,
  toDelegationIsoDatetime,
  type DelegationLedgerRow
} from "./delegation-list.config";

describe("delegation ledger page configuration", () => {
  it("shows merged 委托双方 column without duplicate 委托人/受托人 columns and fits 1440px viewport without ellipsis", () => {
    expect(delegationLedgerColumns.map((column) => column.title)).toEqual([
      "委托单号",
      "项目名称",
      "委托事由",
      "委托双方",
      "委托范围",
      "处理标识",
      "生效时间",
      "失效时间",
      "创建时间",
      "到期提醒",
      "状态",
      "操作"
    ]);
    for (const column of delegationLedgerColumns) {
      expect(column.ellipsis).not.toBe(true);
    }
    const byKey = new Map(DELEGATION_LEDGER_COLUMN_DEFINITIONS.map((col) => [col.key, col]));
    expect(byKey.get("parties")?.required).toBe(true);
    expect(byKey.get("scopeLabel")?.defaultVisible).toBe(true);
    expect(byKey.get("startsAt")?.defaultVisible).toBe(true);
    expect(byKey.get("endsAt")?.defaultVisible).toBe(true);
    expect(byKey.get("actingLabel")?.defaultVisible).toBe(false);
    expect(byKey.get("createdAt")?.defaultVisible).toBe(false);
    expect(byKey.get("deadlineLabel")?.defaultVisible).toBe(false);

    const defaultWidthSum = DELEGATION_LEDGER_COLUMN_DEFINITIONS
      .filter((col) => col.required || col.defaultVisible !== false)
      .reduce((sum, col) => sum + Number(col.defaultWidth ?? 0), 0);
    expect(defaultWidthSum).toBeLessThanOrEqual(1172);
  });

  it("allows safe internal paths including principal return and other business records while blocking unsafe external URLs", () => {
    expect(resolveDelegationTargetPath({ targetPath: "/垫资本金归还/pr-101" })).toBe(
      "/垫资本金归还/pr-101"
    );
    expect(resolveDelegationTargetPath({ reviewPath: "/资金余额复核/bal-1" })).toBe(
      "/资金余额复核/bal-1"
    );
    expect(
      resolveDelegationTargetPath({
        targetPath: "/零星采购/sp-88",
        reviewPath: "/资金余额复核/bal-1"
      })
    ).toBe("/零星采购/sp-88");
    expect(resolveDelegationTargetPath({ targetPath: "/综合采购申请/gp-9" })).toBe(
      "/综合采购申请/gp-9"
    );
    expect(resolveDelegationTargetPath({ targetPath: "//evil.example/hijack" })).toBeNull();
    expect(resolveDelegationTargetPath({ reviewPath: "https://evil.example/hijack" })).toBeNull();
    expect(resolveDelegationTargetPath({ targetPath: "javascript:alert(1)" })).toBeNull();

    const pageSource = readFileSync(new URL("./DelegationListPage.vue", import.meta.url), "utf8");
    expect(pageSource).not.toContain("/^\\/资金余额复核\\/[^/]+$/");
    expect(pageSource).toContain("<JgLedgerTable");
    expect(pageSource).toContain("<JgLedgerSummaryCell");
  });

  it("filters by status, person, and keyword and supports smooth createdAt DESC -> ASC -> DESC sorting", () => {
    const mapped = mapDelegationLedgerRows(
      [
        delegationRow({
          id: "older",
          fromUserName: "张总",
          toUserName: "李经理",
          businessCode: "LXCG-001",
          projectName: "锦绣花园一期",
          summary: "委托审批钢筋采购",
          targetPath: "/零星采购/sp-1",
          createdAt: "2026-07-01T08:00:00.000Z"
        }),
        delegationRow({
          id: "newer",
          fromUserName: "王总监",
          toUserName: "赵主管",
          businessCode: "BJGH-002",
          projectName: "星光大厦",
          summary: "垫资本金归还审批",
          reviewPath: "/垫资本金归还/pr-2",
          enabled: false,
          createdAt: "2026-07-09T08:00:00.000Z"
        })
      ],
      "user-a",
      new Date("2026-07-15T00:00:00.000Z")
    );

    expect(buildDelegationPersonOptions(mapped).map((opt) => opt.value)).toEqual([
      "李经理",
      "王总监",
      "张总",
      "赵主管"
    ]);
    expect(
      filterDelegationLedgerRows(mapped, {
        ...emptyDelegationLedgerFilters(),
        person: "张总"
      }).map((r) => r.id)
    ).toEqual(["older"]);
    expect(
      filterDelegationLedgerRows(mapped, {
        ...emptyDelegationLedgerFilters(),
        keyword: "星光大厦"
      }).map((r) => r.id)
    ).toEqual(["newer"]);
    expect(
      filterDelegationLedgerRows(mapped, {
        ...emptyDelegationLedgerFilters(),
        status: "active"
      }).map((r) => r.id)
    ).toEqual(["older"]);

    expect(DELEGATION_LEDGER_DEFAULT_SORT).toEqual({ key: "createdAt", direction: "desc" });
    expect(resolveNextDelegationTableSort(null, { key: "createdAt", direction: "desc" })).toEqual({
      key: "createdAt",
      direction: "asc"
    });
    expect(resolveNextDelegationTableSort(null, { key: "createdAt", direction: "asc" })).toEqual({
      key: "createdAt",
      direction: "desc"
    });
    expect(sortDelegationLedgerRows(mapped, null).map((r) => r.id)).toEqual(["newer", "older"]);
    expect(
      sortDelegationLedgerRows(mapped, { key: "createdAt", direction: "asc" }).map((r) => r.id)
    ).toEqual(["older", "newer"]);
    expect(mapped[1]?.resolvedTargetPath).toBe("/垫资本金归还/pr-2");
    expect(mapped[1]?.targetActionLabel).toBe("查看本金归还");
  });

  it("marks delegate rows as acting for another user", () => {
    const [row] = mapDelegationLedgerRows(
      [
        delegationRow({
          fromUserId: "user-a",
          fromUserName: "张总",
          toUserId: "user-b",
          toUserName: "李经理",
          endsAt: "2026-07-12T18:00:00.000Z"
        })
      ],
      "user-b",
      new Date("2026-07-08T09:00:00.000Z")
    );

    expect(row).toMatchObject({
      scopeLabel: "合同/结算/付款审批",
      actingLabel: "代 张总 处理",
      // endsAt 2026-07-12T18:00:00Z = 2026-07-13 02:00 CST vs now 2026-07-08 17:00 CST -> 5 Beijing calendar days
      deadlineLabel: "5 天后到期",
      deadlineTone: "warning"
    });
  });

  it("marks delegator rows as handled by the delegate", () => {
    const [row] = mapDelegationLedgerRows(
      [
        delegationRow({
          fromUserId: "user-a",
          fromUserName: "张总",
          toUserId: "user-b",
          toUserName: "李经理",
          endsAt: "2026-07-09T18:00:00.000Z"
        })
      ],
      "user-a",
      new Date("2026-07-08T09:00:00.000Z")
    );

    expect(row.actingLabel).toBe("李经理 代我处理");
    // endsAt 2026-07-09T18:00:00Z = 2026-07-10 02:00 CST vs now 2026-07-08 17:00 CST -> 2 Beijing calendar days
    expect(row.deadlineLabel).toBe("2 天后到期");
    expect(row.deadlineTone).toBe("warning");
  });

  it("separates revoked, not-started, expired, and malformed windows", () => {
    const rows = mapDelegationLedgerRows(
      [
        delegationRow({ id: "revoked", enabled: false }),
        delegationRow({
          id: "future",
          startsAt: "2026-07-10T00:00:00.000Z",
          endsAt: "2026-07-20T00:00:00.000Z"
        }),
        delegationRow({
          id: "expired",
          startsAt: "2026-07-01T00:00:00.000Z",
          endsAt: "2026-07-07T23:00:00.000Z"
        }),
        delegationRow({ id: "bad", startsAt: "bad-date" })
      ],
      "user-b",
      new Date("2026-07-08T09:00:00.000Z")
    );

    expect(deadlineById(rows)).toEqual({
      revoked: "已撤销",
      future: "未生效",
      expired: "已过期",
      bad: "期限异常"
    });
    expect(Object.fromEntries(rows.map((row) => [row.id, row.statusLabel]))).toEqual({
      revoked: "已撤销",
      future: "未生效",
      expired: "已过期",
      bad: "期限异常"
    });
    expect(filterDelegationLedgerRows(rows, { ...emptyDelegationLedgerFilters(), status: "active" })).toEqual([]);
    expect(filterDelegationLedgerRows(rows, { ...emptyDelegationLedgerFilters(), status: "upcoming" }).map((r) => r.id)).toEqual(["future"]);
    expect(filterDelegationLedgerRows(rows, { ...emptyDelegationLedgerFilters(), status: "expired" }).map((r) => r.id)).toEqual(["expired", "bad"]);
    expect(filterDelegationLedgerRows(rows, { ...emptyDelegationLedgerFilters(), status: "revoked" }).map((r) => r.id)).toEqual(["revoked"]);
  });

  it("never leaks raw user UUIDs when names are missing and uses plain fallback scope label", () => {
    const [row] = mapDelegationLedgerRows(
      [
        {
          id: "d-missing",
          fromUserId: "550e8400-e29b-41d4-a716-446655440001",
          toUserId: "550e8400-e29b-41d4-a716-446655440002",
          startsAt: "2026-07-01T00:00:00.000Z",
          endsAt: "2026-07-31T23:59:59.000Z",
          enabled: true,
          createdAt: "2026-07-01T00:00:00.000Z",
          resourceType: "unknown_future_duty"
        }
      ],
      "user-other",
      new Date("2026-07-15T00:00:00.000Z")
    );
    expect(row.scopeLabel).toBe("审批委托");
    expect(row.actingLabel).toBe("未知人员 -> 未知人员");
    expect(row.actingLabel).not.toContain("550e8400");
  });

  it("explains why a new delegation cannot be created yet", () => {
    expect(
      getDelegationCreateDisabledReason({
        toUserId: "",
        startsAt: "2026-07-10T09:00",
        endsAt: "2026-07-11T09:00"
      })
    ).toBe("请先选择受托人");

    expect(
      getDelegationCreateDisabledReason({
        toUserId: "user-b",
        startsAt: "",
        endsAt: "2026-07-11T09:00"
      })
    ).toBe("请先填写正确的生效时间");

    expect(
      getDelegationCreateDisabledReason({
        toUserId: "user-b",
        startsAt: "2026-07-10T09:00",
        endsAt: "2026-07-10T09:00"
      })
    ).toBe("失效时间必须晚于生效时间");
  });

  it("normalizes delegation datetime before submitting to backend", () => {
    expect(toDelegationIsoDatetime("2026-07-10T09:00")).toMatch(
      /^2026-07-10T\d{2}:00:00\.000Z$/
    );
  });
});

function delegationRow(overrides: Partial<DelegationLedgerRow> = {}): DelegationLedgerRow {
  return {
    id: "delegation-1",
    fromUserId: "user-a",
    fromUserName: "委托人",
    toUserId: "user-b",
    toUserName: "受托人",
    startsAt: "2026-07-01T00:00:00.000Z",
    endsAt: "2026-07-31T23:59:59.000Z",
    enabled: true,
    createdAt: "2026-07-01T00:00:00.000Z",
    scopeLabel: "合同/结算/付款审批",
    actingLabel: "代 委托人 处理",
    lifecycleStatus: "active",
    statusLabel: "生效中",
    statusTone: "success",
    deadlineLabel: "2026-07-31 到期",
    deadlineTone: "success",
    resolvedTargetPath: null,
    targetActionLabel: "",
    ...overrides
  };
}

function deadlineById(rows: DelegationLedgerRow[]): Record<string, string> {
  return Object.fromEntries(rows.map((row) => [row.id, row.deadlineLabel]));
}
