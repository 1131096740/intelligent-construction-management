import { describe, expect, it } from "vitest";
import type { TemporaryContractAdvanceListItemReadModel } from "@jiangkong/shared-domain";
import { useTablePreferences } from "../../app/use-table-preferences";
import {
  DEFAULT_TEMPORARY_CONTRACT_ADVANCE_SORT,
  resolveNextTemporaryContractAdvanceSort,
  sortTemporaryContractAdvanceRows,
  TEMPORARY_CONTRACT_ADVANCE_COLUMNS,
  toTemporaryContractAdvanceSortParam
} from "./temporary-contract-advance-list.config";

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    }
  };
}

function makeAdvanceRow(
  overrides: Partial<TemporaryContractAdvanceListItemReadModel>
): TemporaryContractAdvanceListItemReadModel {
  return {
    id: "adv-1",
    code: "ZFK-2026-001",
    projectId: "proj-1",
    projectCode: "P001",
    projectName: "贵阳示范项目",
    status: "approval_pending",
    statusLabel: "特批审批中",
    payerCompanyEntityId: "comp-1",
    payerCompanyNameSnapshot: "贵州建工第一建筑工程有限公司",
    payeeBusinessPartyId: "party-1",
    payeeNameSnapshot: "贵州钢材贸易有限公司",
    payeeCreditCodeSnapshot: "91520100MA000001XX",
    expectedContractSummary: "3#楼主体结构钢筋采购合同（待用印）",
    urgencyReason: "钢厂锁价窗口仅剩 24 小时，现场停工待料急需先行打款",
    expectedSignDate: "2026-12-25",
    requestedAmountCents: "15000000",
    approvedAmountCents: null,
    paidAmountCents: "0",
    convertedAmountCents: "0",
    refundedAmountCents: "0",
    expenseConvertedAmountCents: "0",
    pendingExpenseConversionAmountCents: "0",
    openBalanceCents: "0",
    availableForClosureCents: "0",
    isOverdue: false,
    overdueDays: 0,
    applicantUserId: "user-1",
    applicantName: "李经办",
    createdAt: "2026-12-10T08:00:00.000Z",
    updatedAt: "2026-12-10T09:00:00.000Z",
    closedAt: null,
    ...overrides
  };
}

describe("temporary-contract-advance-list.config", () => {
  it("integrates TEMPORARY_CONTRACT_ADVANCE_COLUMNS with useTablePreferences, exposes omitted fields, and disables ellipsis truncation", () => {
    const prefs = useTablePreferences({
      pageId: "temporary-contract-advance-ledger",
      schemaVersion: 3,
      userId: "user-42",
      columns: TEMPORARY_CONTRACT_ADVANCE_COLUMNS,
      defaultSort: DEFAULT_TEMPORARY_CONTRACT_ADVANCE_SORT,
      storage: createMemoryStorage()
    });

    expect(prefs.storageKey.value).toBe(
      "jiangkong:web-admin:table:temporary-contract-advance-ledger:v3:user-42"
    );
    expect(prefs.sort.value).toEqual({ key: "createdAt", direction: "desc" });

    // 首屏精简展示核心决策列（1280px 屏内直读关键金额/预计补签日/状态），次要列默认收入列设置可按需勾选
    expect(prefs.visibleColumnKeys.value).toEqual([
      "code",
      "projectName",
      "payeeNameSnapshot",
      "expectedSignDate",
      "approvedOrRequested",
      "openBalanceCents",
      "statusLabel",
      "actions"
    ]);
    const defaultTotalWidth = TEMPORARY_CONTRACT_ADVANCE_COLUMNS
      .filter((col) => col.required || col.defaultVisible !== false)
      .reduce((sum, col) => sum + Number(col.defaultWidth ?? 0), 0);
    expect(defaultTotalWidth).toBeLessThanOrEqual(1120);
    // 次要列在列设置中随时可勾选
    for (const optionalKey of [
      "payerCompanyNameSnapshot",
      "expectedContractSummary",
      "urgencyReason",
      "paidAmountCents",
      "currentHandler",
      "applicantName",
      "createdAt",
      "updatedAt"
    ]) {
      expect(prefs.visibleColumnKeys.value).not.toContain(optionalKey);
      expect(prefs.columnSettingsOptions.value.some((col) => col.key === optionalKey)).toBe(true);
    }

    // 全部列禁止 ellipsis: true，且拟签合同事项与急付原因均采用 summary 角色
    for (const col of prefs.resolvedColumns.value) {
      expect(col.ellipsis, `column ${String(col.colKey)} must not set ellipsis`).toBe(false);
    }

    const summaryCol = TEMPORARY_CONTRACT_ADVANCE_COLUMNS.find(
      (col) => col.key === "expectedContractSummary"
    );
    const urgencyCol = TEMPORARY_CONTRACT_ADVANCE_COLUMNS.find(
      (col) => col.key === "urgencyReason"
    );
    const payerCol = TEMPORARY_CONTRACT_ADVANCE_COLUMNS.find(
      (col) => col.key === "payerCompanyNameSnapshot"
    );
    const payeeCol = TEMPORARY_CONTRACT_ADVANCE_COLUMNS.find(
      (col) => col.key === "payeeNameSnapshot"
    );
    const applicantCol = TEMPORARY_CONTRACT_ADVANCE_COLUMNS.find(
      (col) => col.key === "applicantName"
    );
    expect(summaryCol?.cellRole).toBe("summary");
    expect(urgencyCol?.cellRole).toBe("summary");
    expect(payerCol?.cellRole).toBe("full-name");
    expect(payeeCol?.cellRole).toBe("full-name");
    expect(applicantCol?.cellRole).toBe("short");
    expect(payeeCol?.label).toBe("收款方");
    expect(applicantCol?.label).toBe("经办人");
  });

  it("maps header sort states to backend sort parameters and sorts rows deterministically", () => {
    expect(toTemporaryContractAdvanceSortParam(null)).toBe("createdAt:desc");
    expect(toTemporaryContractAdvanceSortParam({ key: "createdAt", direction: "asc" })).toBe(
      "createdAt:asc"
    );
    expect(toTemporaryContractAdvanceSortParam({ key: "updatedAt", direction: "desc" })).toBe(
      "updatedAt:desc"
    );
    expect(
      toTemporaryContractAdvanceSortParam({ key: "approvedOrRequested", direction: "asc" })
    ).toBe("requestedAmount:asc");

    const rows = [
      makeAdvanceRow({
        id: "adv-old",
        createdAt: "2026-12-01T08:00:00.000Z",
        updatedAt: "2026-12-12T08:00:00.000Z",
        requestedAmountCents: "20000000",
        approvedAmountCents: null
      }),
      makeAdvanceRow({
        id: "adv-new",
        createdAt: "2026-12-10T08:00:00.000Z",
        updatedAt: "2026-12-10T09:00:00.000Z",
        requestedAmountCents: "5000000",
        approvedAmountCents: "4500000"
      }),
      makeAdvanceRow({
        id: "adv-mid",
        createdAt: "2026-12-05T08:00:00.000Z",
        updatedAt: "2026-12-11T08:00:00.000Z",
        requestedAmountCents: "10000000",
        approvedAmountCents: "12000000"
      })
    ];

    expect(sortTemporaryContractAdvanceRows(rows, null).map((r) => r.id)).toEqual([
      "adv-new",
      "adv-mid",
      "adv-old"
    ]);
    expect(
      sortTemporaryContractAdvanceRows(rows, { key: "createdAt", direction: "asc" }).map(
        (r) => r.id
      )
    ).toEqual(["adv-old", "adv-mid", "adv-new"]);
    expect(
      sortTemporaryContractAdvanceRows(rows, { key: "updatedAt", direction: "desc" }).map(
        (r) => r.id
      )
    ).toEqual(["adv-old", "adv-mid", "adv-new"]);
    expect(
      sortTemporaryContractAdvanceRows(rows, { key: "approvedOrRequested", direction: "asc" }).map(
        (r) => r.id
      )
    ).toEqual(["adv-new", "adv-mid", "adv-old"]);

    // TDesign 默认 createdAt DESC 时首次点击「提交时间」表头会发 undefined，应顺滑切到 createdAt ASC
    expect(
      resolveNextTemporaryContractAdvanceSort(undefined, { key: "createdAt", direction: "desc" })
    ).toEqual({ key: "createdAt", direction: "asc" });
    expect(
      resolveNextTemporaryContractAdvanceSort(
        { sortBy: "createdAt", descending: true },
        { key: "createdAt", direction: "asc" }
      )
    ).toEqual({ key: "createdAt", direction: "desc" });
    expect(
      resolveNextTemporaryContractAdvanceSort(undefined, {
        key: "approvedOrRequested",
        direction: "desc"
      })
    ).toEqual({ key: "createdAt", direction: "desc" });
  });
});
