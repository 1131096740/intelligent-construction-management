import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { effectScope, nextTick, type ComputedRef, type Ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import FundFlowPage from "./FundFlowPage.vue";

const runtime = vi.hoisted(() => ({
  query: {} as Record<string, string>,
  fetchFundFlows: vi.fn(),
  fetchProjects: vi.fn(),
  fetchParticipatingCompanies: vi.fn()
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    useSSRContext: () => ({ modules: new Set<string>() }),
    onMounted: (fn: () => void) => {
      fn();
    },
    onBeforeUnmount: () => undefined
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRoute: () => ({ path: "/资金流水", query: runtime.query, params: {} }),
    useRouter: () => ({ push: vi.fn(), replace: vi.fn() })
  };
});

vi.mock("../../api/fund-flow.api", () => ({
  fetchFundFlows: runtime.fetchFundFlows,
  downloadFundFlowExport: vi.fn()
}));

vi.mock("../../api/projects.api", () => ({
  fetchProjects: runtime.fetchProjects,
  fetchProjectParticipatingCompanyOptions: runtime.fetchParticipatingCompanies
}));

type PageBindings = {
  summary: ComputedRef<Array<{ label: string; value: string }>>;
  result: Ref<unknown>;
};

let scope: ReturnType<typeof effectScope>;

beforeEach(() => {
  runtime.query = {};
  runtime.fetchProjects.mockReset().mockResolvedValue([]);
  runtime.fetchParticipatingCompanies.mockReset().mockResolvedValue([]);
  runtime.fetchFundFlows.mockReset();
  scope = effectScope();
});

afterEach(() => {
  scope.stop();
});

describe("FundFlowPage summary signed amount formatting (PR-2B)", () => {
  it("preserves real direction signs when inflowCents, outflowCents, or refundCents are negative due to reversals", async () => {
    runtime.fetchFundFlows.mockResolvedValue({
      rows: [],
      total: 0,
      page: 1,
      pageSize: 100,
      summary: {
        inflowCents: "-50000",   // inflow reversal -> must render -¥500.00 (NOT +¥500.00)
        outflowCents: "-80000",  // outflow reversal (cash back in) -> must render +¥800.00 (NOT -¥800.00)
        refundCents: "-12500",   // negative refund -> must render -¥125.00 (NOT ¥125.00)
        rowCount: 3
      }
    });

    const sfc = FundFlowPage as unknown as {
      setup: (props: Record<string, never>, ctx: { expose: () => void; emit: () => void }) => PageBindings;
    };
    const page = scope.run(() => sfc.setup({}, { expose() {}, emit() {} }))!;
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(page.summary.value).toEqual([
      { label: "流入", value: "-¥500.00" },
      { label: "流出", value: "+¥800.00" },
      { label: "退款", value: "-¥125.00" },
      { label: "流水笔数", value: "3" }
    ]);
  });

  it("keeps standard positive and zero formatting intact", async () => {
    runtime.fetchFundFlows.mockResolvedValue({
      rows: [],
      total: 0,
      page: 1,
      pageSize: 100,
      summary: {
        inflowCents: "100000",
        outflowCents: "40000",
        refundCents: "0",
        rowCount: 2
      }
    });

    const sfc = FundFlowPage as unknown as {
      setup: (props: Record<string, never>, ctx: { expose: () => void; emit: () => void }) => PageBindings;
    };
    const page = scope.run(() => sfc.setup({}, { expose() {}, emit() {} }))!;
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(page.summary.value).toEqual([
      { label: "流入", value: "+¥1,000.00" },
      { label: "流出", value: "-¥400.00" },
      { label: "退款", value: "¥0.00" },
      { label: "流水笔数", value: "2" }
    ]);

    const source = readFileSync(fileURLToPath(new URL("./FundFlowPage.vue", import.meta.url)), "utf8");
    expect(source).not.toContain('return `${sign}${formatCentsDisplay(absText)}`');
  });
});
