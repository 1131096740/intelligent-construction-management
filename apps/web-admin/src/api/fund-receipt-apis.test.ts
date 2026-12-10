import { afterEach, describe, expect, it, vi } from "vitest";
import * as apiFetchModule from "./api-fetch";
import { registerFundAdvance } from "./fund-account-advance.api";
import { registerProjectCashReturn } from "./fund-account-cash-return.api";
import { registerNonOperatingIncome } from "./non-operating-income.api";

describe("三类收款 API 回执断言防死锁验证", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function mockOkJson(payload: unknown) {
    return vi.spyOn(apiFetchModule, "apiFetch").mockResolvedValue(
      new Response(JSON.stringify(payload), {
        status: 201,
        headers: { "Content-Type": "application/json" }
      })
    );
  }

  it("已含期初（included_in_opening）或待复核（pending_review）返回空 registrationId/sourceBatchId 时正常通过，不触发重试死锁", async () => {
    mockOkJson({
      id: "adv-hist-1",
      code: "DZ-20261205-001",
      status: "pending_review",
      openingTreatment: "included_in_opening",
      idempotencyKey: "k-adv-1",
      registrationId: null,
      sourceBatchId: null
    });
    const adv = await registerFundAdvance({
      scopeKey: "public_cash",
      openingTreatment: "included_in_opening",
      idempotencyKey: "k-adv-1",
      contributorKind: "person",
      contributorName: "张三",
      amountYuan: "10000.00",
      receivedOn: "2026-12-05",
      evidenceReference: "收据编号001"
    });
    expect(adv.id).toBe("adv-hist-1");

    mockOkJson({
      id: "cr-hist-1",
      code: "HL-20261205-001",
      status: "confirmed",
      openingTreatment: "included_in_opening",
      idempotencyKey: "k-cr-1",
      registrationId: null,
      sourceBatchId: null,
      registeredBalanceYuan: null
    });
    const cr = await registerProjectCashReturn({
      openingTreatment: "included_in_opening",
      idempotencyKey: "k-cr-1",
      projectId: "proj-1",
      sourceKind: "other",
      grossReturnedAmountYuan: "5000.00",
      netCashReceivedYuan: "5000.00",
      handlingFeeYuan: "0",
      receivedOn: "2026-12-05",
      reduceOriginalCost: false,
      evidenceReference: "历史回流底稿"
    });
    expect(cr.id).toBe("cr-hist-1");

    mockOkJson({
      id: "noi-hist-1",
      code: "YYW-20261205-001",
      status: "pending_review",
      openingTreatment: "included_in_opening",
      anchorAsOfDate: "2026-12-07",
      revision: 1,
      idempotencyKey: "k-noi-1",
      registrationId: null,
      sourceBatchId: null,
      amountCents: "320000",
      amountYuan: "3200.00",
      registeredBalanceYuan: null
    });
    const noi = await registerNonOperatingIncome({
      scopeKey: "public_cash",
      openingTreatment: "included_in_opening",
      idempotencyKey: "k-noi-1",
      incomeCategory: "scrap_sale",
      payerName: "废钢回收站",
      amountYuan: "3200.00",
      receivedOn: "2026-12-05",
      evidenceReference: "过磅单001"
    });
    expect(noi.id).toBe("noi-hist-1");
  });

  it("核对后实收已生效（confirmed + post_opening_add）缺少 registrationId/sourceBatchId 时仍严格拦下", async () => {
    mockOkJson({
      id: "noi-post-1",
      code: "YYW-20261209-001",
      status: "confirmed",
      openingTreatment: "post_opening_add",
      anchorAsOfDate: "2026-12-07",
      revision: 1,
      idempotencyKey: "k-noi-2",
      registrationId: null,
      sourceBatchId: null,
      amountCents: "10000",
      amountYuan: "100.00",
      registeredBalanceYuan: null
    });
    await expect(
      registerNonOperatingIncome({
        scopeKey: "public_cash",
        openingTreatment: "post_opening_add",
        idempotencyKey: "k-noi-2",
        incomeCategory: "scrap_sale",
        payerName: "废钢回收站",
        amountYuan: "100.00",
        receivedOn: "2026-12-09",
        evidenceReference: "收据002"
      })
    ).rejects.toThrow("回执尚未确认");
  });
});
