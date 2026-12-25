import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { effectScope, type Component, type Ref } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FundAdvanceRecord } from "../../api/fund-account-advance.api";
import type { ProjectCashReturnRecord } from "../../api/fund-account-cash-return.api";
import type { NonOperatingIncomeRecord } from "../../api/non-operating-income.api";
import {
  compareBigIntCents,
  compareIsoTimestamp,
  compareYuanText,
  parseTableSortContext,
  resolveNextDefaultDescSort
} from "./fund-table-sort.helpers";

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onMounted: () => undefined,
    onBeforeUnmount: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRouter: () => ({ push: vi.fn(), replace: vi.fn(), resolve: (to: unknown) => ({ href: String(to) }) })
  };
});

import FundAdvanceReceiptsPanel from "./FundAdvanceReceiptsPanel.vue";
import FundProjectCashReturns from "./FundProjectCashReturns.vue";
import NonOperatingIncomesPanel from "./NonOperatingIncomesPanel.vue";

describe("fund-table-sort.helpers", () => {
  const DEFAULT_SORT = { key: "createdAt", direction: "desc" as const };

  it("handles TDesign desc -> undefined -> asc cycling on default-desc column", () => {
    expect(resolveNextDefaultDescSort(null, DEFAULT_SORT, DEFAULT_SORT)).toEqual({
      key: "createdAt",
      direction: "asc"
    });
    expect(
      resolveNextDefaultDescSort(null, { key: "createdAt", direction: "asc" }, DEFAULT_SORT)
    ).toEqual(DEFAULT_SORT);
    expect(
      resolveNextDefaultDescSort(null, { key: "amount", direction: "desc" }, DEFAULT_SORT)
    ).toEqual(DEFAULT_SORT);
    expect(
      resolveNextDefaultDescSort({ key: "amount", direction: "asc" }, DEFAULT_SORT, DEFAULT_SORT)
    ).toEqual({ key: "amount", direction: "asc" });
  });

  it("parses single or array TDesign TableSort contexts safely", () => {
    expect(parseTableSortContext({ sortBy: "amount", descending: true })).toEqual({
      key: "amount",
      direction: "desc"
    });
    expect(parseTableSortContext([{ sortBy: "createdAt", descending: false }])).toEqual({
      key: "createdAt",
      direction: "asc"
    });
    expect(parseTableSortContext(undefined)).toBeNull();
    expect(parseTableSortContext({})).toBeNull();
  });

  it("compares ISO timestamps, BigInt cents, and yuan numbers accurately", () => {
    expect(compareIsoTimestamp("2026-12-10T00:00:00Z", "2026-12-15T00:00:00Z")).toBeLessThan(0);
    expect(compareBigIntCents("999999999999", "1000000000000")).toBeLessThan(0);
    expect(compareYuanText("120.50", "1200.00")).toBeLessThan(0);
  });
});

describe("资金账户三类收款面板 JgLedgerTable 排序与新字段回退", () => {
  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
  });

  it("FundAdvanceReceiptsPanel 支持 createdAt 顺滑排序并优先读取 handlerName 与 summary", () => {
    const comp = FundAdvanceReceiptsPanel as Component & {
      setup?: NonNullable<typeof FundAdvanceReceiptsPanel.setup>;
    };
    const scope = effectScope();
    const vm = scope.run(() =>
      comp.setup!(
        { accounts: [], projects: [] } as never,
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      records: Ref<FundAdvanceRecord[]>;
      sortedRecords: Ref<FundAdvanceRecord[]>;
      handlerText: (row: FundAdvanceRecord) => string;
      summaryText: (row: FundAdvanceRecord) => string;
      detailPath: (id: string) => string;
      tablePrefs: { sort: Ref<{ key: string; direction: string } | null>; onSortChange: (v: unknown) => void };
      handleSortChange: (ctx?: { sortBy?: string; descending?: boolean } | null) => void;
    };

    const older = {
      id: "adv-1",
      code: "DZ-001",
      receivedOn: "2026-12-10",
      amountYuan: "5000.00",
      createdAt: "2026-12-10T08:00:00.000Z",
      createdByName: "旧登记人",
      handlerName: "新经办人",
      note: "旧备注",
      summary: "项目垫资用于钢筋采购"
    } as FundAdvanceRecord;
    const newer = {
      id: "adv-2",
      code: "DZ-002",
      receivedOn: "2026-12-15",
      amountYuan: "1000.00",
      createdAt: "2026-12-15T08:00:00.000Z",
      createdByName: "李出纳",
      note: "临时周转备注"
    } as FundAdvanceRecord;
    vm.records.value = [older, newer];

    expect(vm.handlerText(older)).toBe("新经办人");
    expect(vm.handlerText(newer)).toBe("李出纳");
    expect(vm.summaryText(older)).toBe("项目垫资用于钢筋采购");
    expect(vm.summaryText(newer)).toBe("临时周转备注");
    expect(vm.detailPath("adv-1")).toBe("/资金账户/垫资借款/adv-1");
    expect(vm.sortedRecords.value.map((r) => r.id)).toEqual(["adv-2", "adv-1"]);

    vm.tablePrefs.onSortChange(undefined);
    vm.handleSortChange(undefined);
    expect(vm.sortedRecords.value.map((r) => r.id)).toEqual(["adv-1", "adv-2"]);
    scope.stop();
  });

  it("NonOperatingIncomesPanel 与 FundProjectCashReturns 支持详情直链与 createdAt 顺滑排序", () => {
    const incomeComp = NonOperatingIncomesPanel as Component & {
      setup?: NonNullable<typeof NonOperatingIncomesPanel.setup>;
    };
    const cashComp = FundProjectCashReturns as Component & {
      setup?: NonNullable<typeof FundProjectCashReturns.setup>;
    };
    const scope = effectScope();
    const incomeVm = scope.run(() =>
      incomeComp.setup!(
        { accounts: [], projects: [] } as never,
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      records: Ref<NonOperatingIncomeRecord[]>;
      sortedRecords: Ref<NonOperatingIncomeRecord[]>;
      detailPath: (id: string) => string;
      handleSortChange: (ctx?: { sortBy?: string; descending?: boolean } | null) => void;
    };
    incomeVm.records.value = [
      { id: "inc-1", code: "YYW-1", receivedOn: "2026-12-01", amountYuan: "200.00", createdAt: "2026-12-01T08:00:00.000Z", createdByName: "甲", note: null } as NonOperatingIncomeRecord,
      { id: "inc-2", code: "YYW-2", receivedOn: "2026-12-12", amountYuan: "800.00", createdAt: "2026-12-12T08:00:00.000Z", createdByName: "乙", note: "废钢变卖" } as NonOperatingIncomeRecord
    ];
    expect(incomeVm.detailPath("inc-2")).toBe("/资金账户/营业外收入/inc-2");
    expect(incomeVm.sortedRecords.value.map((r) => r.id)).toEqual(["inc-2", "inc-1"]);
    incomeVm.handleSortChange(undefined);
    expect(incomeVm.sortedRecords.value.map((r) => r.id)).toEqual(["inc-1", "inc-2"]);

    const cashVm = scope.run(() =>
      cashComp.setup!(
        { accounts: [], projects: [], showList: false } as never,
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      records: Ref<ProjectCashReturnRecord[]>;
      sortedRecords: Ref<ProjectCashReturnRecord[]>;
      detailPath: (id: string) => string;
      handleSortChange: (ctx?: { sortBy?: string; descending?: boolean } | null) => void;
    };
    cashVm.records.value = [
      { id: "cr-1", code: "HL-1", receivedOn: "2026-12-02", netCashReceivedYuan: "1500.00", createdAt: "2026-12-02T08:00:00.000Z", createdByName: "丙", note: null } as ProjectCashReturnRecord,
      { id: "cr-2", code: "HL-2", receivedOn: "2026-12-14", netCashReceivedYuan: "300.00", createdAt: "2026-12-14T08:00:00.000Z", createdByName: "丁", note: "尾款现金回流" } as ProjectCashReturnRecord
    ];
    expect(cashVm.detailPath("cr-1")).toBe("/资金账户/项目现金回流/cr-1");
    expect(cashVm.sortedRecords.value.map((r) => r.id)).toEqual(["cr-2", "cr-1"]);
    cashVm.handleSortChange(undefined);
    expect(cashVm.sortedRecords.value.map((r) => r.id)).toEqual(["cr-1", "cr-2"]);

    scope.stop();
  });
});
