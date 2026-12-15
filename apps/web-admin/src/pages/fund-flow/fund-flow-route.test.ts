import { effectScope, reactive, type Component } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FundFlowRow } from "../../api/fund-flow.api";
import { resolveFundFlowSourceLocation } from "./fund-flow-route";

const runtime = vi.hoisted(() => ({
  routerPush: vi.fn(),
  routerReplace: vi.fn()
}));

const reactiveRoute = reactive<{ path: string; query: Record<string, string>; params: Record<string, string> }>({
  path: "/资金流水",
  query: {},
  params: {}
});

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
    useRoute: () => reactiveRoute,
    useRouter: () => ({
      push: runtime.routerPush,
      replace: runtime.routerReplace
    })
  };
});

import FundFlowPage from "./FundFlowPage.vue";

function makeRow(overrides: Partial<FundFlowRow> = {}): FundFlowRow {
  return {
    id: "impact-1",
    factId: "fact-operating-999",
    impactId: "impact-1",
    projectId: "proj-1",
    projectCode: "PRJ-001",
    projectName: "示范工程",
    occurredAt: "2026-12-15T08:00:00.000Z",
    holderKind: "company",
    holderId: "company-1",
    holderName: "宏盛建设",
    direction: "out",
    directionLabel: "流出",
    type: "payment",
    typeLabel: "付款",
    amountCents: "50000",
    balanceAfterCents: "150000",
    sourceType: "payment_execution",
    sourceTypeLabel: "合同付款",
    sourceBusinessCode: "FK-20261215-001",
    description: "合同进度款实付",
    paymentRequestId: null,
    targetPath: null,
    ...overrides
  };
}

describe("fund flow source routing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(globalThis, "window", {
      value: {
        matchMedia: () => ({
          matches: false,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn()
        }),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      },
      configurable: true,
      writable: true
    });
  });

  it("prefers safe server-provided targetPath over fallback routing", () => {
    const row = makeRow({
      sourceType: "payment_execution",
      paymentRequestId: "pr-real-123",
      targetPath: "/付款管理/pr-real-123"
    });
    expect(resolveFundFlowSourceLocation(row)).toBe("/付款管理/pr-real-123");
  });

  it("routes payment_execution using paymentRequestId instead of factId when targetPath is absent", () => {
    const row = makeRow({
      sourceType: "payment_execution",
      factId: "fact-should-not-be-used",
      paymentRequestId: "pr-456",
      targetPath: null
    });
    expect(resolveFundFlowSourceLocation(row)).toEqual({
      path: "/付款管理/pr-456"
    });
  });

  it("falls back safely to project payment ledger when payment_execution lacks both targetPath and paymentRequestId", () => {
    const row = makeRow({
      sourceType: "payment_execution",
      factId: "fact-broken-id",
      paymentRequestId: null,
      targetPath: null
    });
    const resolved = resolveFundFlowSourceLocation(row);
    expect(resolved).toEqual({
      path: "/付款管理",
      query: { project: "proj-1" }
    });
    expect(JSON.stringify(resolved)).not.toContain("fact-broken-id");
  });

  it("ignores unsafe external or javascript targetPath and falls back safely", () => {
    const row = makeRow({
      sourceType: "payment_execution",
      paymentRequestId: "pr-safe-1",
      targetPath: "//evil.example/phish"
    });
    expect(resolveFundFlowSourceLocation(row)).toEqual({
      path: "/付款管理/pr-safe-1"
    });
  });

  it("keeps fallback routes for non-payment source types and wires FundFlowPage.sourceLocation", () => {
    expect(
      resolveFundFlowSourceLocation(makeRow({ sourceType: "settlement" }))
    ).toEqual({ path: "/结算工作台", query: { project: "proj-1" } });
    expect(
      resolveFundFlowSourceLocation(makeRow({ sourceType: "company_transfer_event" }))
    ).toEqual({ path: "/公司互转台账", query: { projectId: "proj-1" } });
    expect(
      resolveFundFlowSourceLocation(makeRow({ sourceType: "fund_movement" }))
    ).toEqual({ path: "/资金移动工作台", query: { project: "proj-1" } });
    expect(
      resolveFundFlowSourceLocation(makeRow({ sourceType: "expense_claim_payment_execution" }))
    ).toEqual({ path: "/项目经营", query: { project: "proj-1" } });

    const pageComponent = FundFlowPage as Component & {
      setup?: NonNullable<typeof FundFlowPage.setup>;
    };
    const scope = effectScope();
    const vm = scope.run(() =>
      pageComponent.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      sourceLocation: (row: FundFlowRow) => unknown;
    };

    expect(
      vm.sourceLocation(
        makeRow({
          sourceType: "payment_execution",
          paymentRequestId: "pr-page-1",
          targetPath: "/付款管理/pr-page-1"
        })
      )
    ).toBe("/付款管理/pr-page-1");
    expect(
      vm.sourceLocation(
        makeRow({
          sourceType: "payment_execution",
          factId: "fact-never-link",
          paymentRequestId: null,
          targetPath: null
        })
      )
    ).toEqual({ path: "/付款管理", query: { project: "proj-1" } });
    scope.stop();
  });
});
