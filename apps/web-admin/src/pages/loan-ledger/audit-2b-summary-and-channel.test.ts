import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { effectScope, nextTick, type ComputedRef, type Ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LoanLedgerPage from "./LoanLedgerPage.vue";
import LoanBilateralOffsetDetailPage from "./LoanBilateralOffsetDetailPage.vue";

const runtime = vi.hoisted(() => ({
  query: {} as Record<string, string>,
  params: { id: "bo-1" } as Record<string, string>,
  roles: ["finance_director"],
  fetchSummary: vi.fn(),
  fetchOutbound: vi.fn(),
  fetchEmployeeLoans: vi.fn(),
  fetchInbound: vi.fn(),
  fetchCompanyTransfers: vi.fn(),
  fetchBilateralDetail: vi.fn()
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onMounted: (fn: () => void) => {
      fn();
    },
    onBeforeUnmount: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRoute: () => ({ path: "/借款总台账", query: runtime.query, params: runtime.params }),
    useRouter: () => ({ push: vi.fn(), replace: vi.fn() })
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: { id: "u-fd", name: "财务主管", globalRoleKeys: runtime.roles, roleKeys: runtime.roles }
  })
}));

vi.mock("../../api/outbound-loan.api", () => ({
  fetchLoanLedgerSummary: runtime.fetchSummary,
  fetchLoanLedgerOutbound: runtime.fetchOutbound,
  fetchLoanLedgerEmployeeLoans: runtime.fetchEmployeeLoans,
  fetchLoanLedgerInbound: runtime.fetchInbound,
  fetchLoanLedgerCompanyTransfers: runtime.fetchCompanyTransfers,
  fetchLoanBilateralOffsetDetail: runtime.fetchBilateralDetail,
  confirmLoanBilateralOffset: vi.fn(),
  returnLoanBilateralOffset: vi.fn(),
  withdrawLoanBilateralOffset: vi.fn(),
  cancelLoanBilateralOffset: vi.fn(),
  reverseLoanBilateralOffset: vi.fn()
}));

let scope: ReturnType<typeof effectScope>;

beforeEach(() => {
  runtime.fetchSummary.mockReset();
  runtime.fetchOutbound.mockReset().mockResolvedValue({ view: "by_borrower", asOfDate: "2026-12-15", totals: {}, items: [] });
  runtime.fetchEmployeeLoans.mockReset().mockResolvedValue({ asOfDate: "2026-12-15", totals: {}, items: [] });
  runtime.fetchInbound.mockReset().mockResolvedValue({ totals: {}, items: [] });
  runtime.fetchCompanyTransfers.mockReset().mockResolvedValue({ excludedFromExternalTotals: true, isolationNotice: "", summary: {}, companyBalances: [], items: [] });
  runtime.fetchBilateralDetail.mockReset();
  scope = effectScope();
});

afterEach(() => {
  scope.stop();
});

describe("PR-2B LoanLedgerPage / FundPrincipalReturns / LoanBilateralOffsetDetailPage / OutboundLoanDisbursementPanel regressions", () => {
  it("LoanLedgerPage does NOT disguise null summary as ¥0.00 when fetchLoanLedgerSummary fails", async () => {
    runtime.fetchSummary.mockRejectedValue(new Error("网络异常"));

    type Bindings = {
      summary: Ref<unknown>;
      summaryError: Ref<string>;
      internalCombinedOutstandingYuan: ComputedRef<string | null>;
      formatSummaryKpiAmount: (v: string | null | undefined) => string;
      formatSummaryKpiSubAmount: (v: string | null | undefined) => string;
      formatSummaryKpiCount: (v: number | null | undefined) => string;
    };
    const sfc = LoanLedgerPage as unknown as {
      setup: (props: Record<string, never>, ctx: { expose: () => void; emit: () => void }) => Bindings;
    };
    const page = scope.run(() => sfc.setup({}, { expose() {}, emit() {} }))!;
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(page.summary.value).toBeNull();
    expect(page.summaryError.value).toContain("网络异常");
    expect(page.internalCombinedOutstandingYuan.value).toBeNull();
    expect(page.formatSummaryKpiAmount(undefined)).toBe("读取失败");
    expect(page.formatSummaryKpiSubAmount(undefined)).toBe("—");
    expect(page.formatSummaryKpiCount(undefined)).toBe("—");
  });

  it("LoanBilateralOffsetDetailPage splits pure backfill repaid from confirmed bilateral offset and displays excess difference", async () => {
    runtime.fetchBilateralDetail.mockResolvedValue({
      id: "bo-1",
      code: "JKHD-1",
      status: "confirmed",
      statusLabel: "已复核生效",
      revision: 1,
      counterpartyKey: "person:张三",
      counterpartyKind: "person",
      counterpartyName: "张三",
      amountYuan: "5000.0000",
      offsetOn: "2026-12-10",
      basisText: "双方确认互抵",
      note: null,
      evidenceFile: null,
      createdBy: { id: "u-1", name: "经办人" },
      createdAt: "2026-12-10T00:00:00Z",
      updatedAt: "2026-12-10T00:00:00Z",
      canConfirm: false,
      canReturn: false,
      canWithdraw: false,
      canResubmit: false,
      canCancel: false,
      canReverse: false,
      inboundRollingSummary: {
        contributorKey: "person:张三",
        totalPrincipalYuan: "100000.0000",
        totalFormalPaidYuan: "10000.0000",
        totalFormalReservedYuan: "0.0000",
        totalFormalOccupiedYuan: "10000.0000",
        totalBackfillRepaidYuan: "15000.0000", // 10,000 pure backfill + 5,000 confirmed bilateral
        totalBackfillAllocatedYuan: "15000.0000",
        pendingBackfillYuan: "0.0000",
        excessRepaidYuan: "2000.0000",
        netRemainingPrincipalYuan: "75000.0000",
        totalAvailableForFormalApplyYuan: "75000.0000",
        originCount: 1,
        confirmedBackfillCount: 1,
        pendingBackfillCount: 0
      },
      inboundBilateralSummary: {
        totalConfirmedYuan: "5000.0000",
        confirmedCount: 1,
        totalPendingYuan: "0.0000",
        pendingCount: 0
      }
    });

    type DetailBindings = {
      inboundPureBackfillRepaidYuan: ComputedRef<string>;
    };
    const sfc = LoanBilateralOffsetDetailPage as unknown as {
      setup: (props: Record<string, never>, ctx: { expose: () => void; emit: () => void }) => DetailBindings;
    };
    const page = scope.run(() => sfc.setup({}, { expose() {}, emit() {} }))!;
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(page.inboundPureBackfillRepaidYuan.value).toBe("10000.0000");

    const detailSrc = readFileSync(
      fileURLToPath(new URL("./LoanBilateralOffsetDetailPage.vue", import.meta.url)),
      "utf8"
    );
    expect(detailSrc).toContain("{ label: '补录已还', value: formatLoanLedgerYuan(inboundPureBackfillRepaidYuan) }");
    expect(detailSrc).toContain("{ label: '超还/待核对差额', value: formatLoanLedgerYuan(detail.inboundRollingSummary.excessRepaidYuan) }");
  });

  it("FundPrincipalReturns displays pure backfill alongside bilateral offset and OutboundLoanDisbursementPanel gates short-close on canVoidRemaining", () => {
    const returnsSrc = readFileSync(
      fileURLToPath(new URL("../funds/FundPrincipalReturns.vue", import.meta.url)),
      "utf8"
    );
    expect(returnsSrc).toContain("{ label: '补录已归还', value: formatLedgerMoney(contributor.totalBackfillRepaidYuan) }");
    expect(returnsSrc).toContain("{ label: '双向互抵', value: formatLedgerMoney(contributor.totalBilateralOffsetYuan ?? '0.0000') }");

    const disbSrc = readFileSync(
      fileURLToPath(new URL("./components/OutboundLoanDisbursementPanel.vue", import.meta.url)),
      "utf8"
    );
    expect(disbSrc).toContain("Boolean(props.loan.canVoidRemaining) && remainingAfterDisburseYuan.value !== null");
    expect(disbSrc).toContain('v-if="canVoidRemainingAfterPayment"');
  });
});
