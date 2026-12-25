import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  filterLedgerEntries,
  formatFundRegistrationKindLabel,
  resolveLedgerBusinessKindLabel
} from "./fund-account-ledger.helpers";
import type { FundAccountLedgerEntry } from "../../api/fund-account.api";

describe("Phase 3 principal return & expense payment reversal frontend", () => {
  it("FundPrincipalReturns.vue wires *WithCapability guard and controlled password+reason reversal dialog", () => {
    const vueSource = readFileSync(
      resolve(__dirname, "./FundPrincipalReturns.vue"),
      "utf8"
    );
    expect(vueSource).toContain("reversePrincipalReturnPaymentWithCapability");
    expect(vueSource).toContain("冲销作废本金归还实付");
    expect(vueSource).toContain("本人登录密码二次确认");
    expect(vueSource).toContain("payment.canReverse");
    expect(vueSource).toContain("payment.status === 'reversed'");
    expect(vueSource).toContain("冲销作废");
  });

  it("fund-principal-return.api.ts posts to /fund-accounts/principal-returns/applications/:id/payments/:paymentId/reverse", async () => {
    setActiveStoreRegistry(createStoreRegistry());
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          status: "recorded",
          idempotencyKey: "11111111-1111-4111-8111-111111111111",
          applicationId: "app-1",
          paymentId: "pay-1"
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { reversePrincipalReturnPayment } = await import(
        "../../api/fund-principal-return.api"
      );
      const res = await reversePrincipalReturnPayment(
        "app-1",
        "pay-1",
        {
          expectedRevision: 3,
          expectedRegistrationId: "reg-3",
          reason: "退票冲销",
          confirmationPassword: "secret",
          idempotencyKey: "11111111-1111-4111-8111-111111111111"
        },
        () => true
      );
      expect(res).toMatchObject({
        status: "recorded",
        applicationId: "app-1",
        paymentId: "pay-1"
      });
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toContain(
        "/fund-accounts/principal-returns/applications/app-1/payments/pay-1/reverse"
      );
      expect(init.method).toBe("POST");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("maps and filters principal_return_reversal and expense_payment_reversal in fund-account-ledger.helpers", () => {
    expect(
      resolveLedgerBusinessKindLabel({
        businessKind: "principal_return_reversal",
        businessKindLabel: ""
      })
    ).toBe("本金归还冲销回补");
    expect(
      resolveLedgerBusinessKindLabel({
        businessKind: "expense_payment_reversal",
        businessKindLabel: ""
      })
    ).toBe("报销实付冲销回补");

    const baseEntry = (
      id: string,
      businessKind: FundAccountLedgerEntry["businessKind"],
      businessKindLabel: string
    ): FundAccountLedgerEntry => ({
      id,
      entrySource: "registration",
      registrationId: id,
      executionId: null,
      scopeKey: "company:co-a",
      accountName: "甲公司对公户",
      accountKind: "company",
      kind: businessKind,
      businessKind,
      businessKindLabel,
      status: "confirmed",
      statusLabel: "已生效",
      affectsBalance: true,
      includedInOpening: false,
      direction: "inflow",
      changeYuan: "+100.0000",
      originalAmountYuan: null,
      balanceAfterYuan: "1100.0000",
      occurredDate: "2026-12-17",
      recordedAt: "2026-12-17T08:00:00Z",
      sequenceOrder: 2,
      businessCode: null,
      projectId: "proj-1",
      projectName: "一号项目",
      summary: businessKindLabel,
      payerName: "张三",
      payeeName: "甲公司对公户",
      reason: "测试冲销",
      evidenceReference: "回单-1",
      reconciliationNote: null,
      actorName: "财务主管",
      confirmedByName: "财务主管",
      confirmedAt: "2026-12-17T08:00:00Z",
      reviewNote: null,
      closeReason: null,
      closedByName: null,
      detailPath: null,
      detailActionLabel: null,
      sourceChanges: [],
      coveredPaymentCount: 0,
      approvalEvidence: [],
      canConfirm: false,
      canWithdraw: false,
      pendingConfiguration: false
    });

    const entries = [
      baseEntry("r1", "principal_return_reversal", "本金归还冲销回补"),
      baseEntry("r2", "expense_payment_reversal", "报销实付冲销回补")
    ];

    const advanceFiltered = filterLedgerEntries(entries, {
      scopeKey: "",
      dateFrom: "",
      dateTo: "",
      direction: "",
      businessKindGroup: "advance_and_return",
      keyword: "",
      includeNonEffective: false,
      includeOpeningIncluded: false
    });
    expect(advanceFiltered.map((item) => item.id)).toEqual(["r1"]);

    const expenseFiltered = filterLedgerEntries(entries, {
      scopeKey: "",
      dateFrom: "",
      dateTo: "",
      direction: "",
      businessKindGroup: "expense_reimbursement",
      keyword: "",
      includeNonEffective: false,
      includeOpeningIncluded: false
    });
    expect(expenseFiltered.map((item) => item.id)).toEqual(["r2"]);
  });

  it("FundAccountsPage.vue displays Chinese labels for principal_return_reversal and expense_payment_reversal", () => {
    const pageSource = readFileSync(
      resolve(__dirname, "./FundAccountsPage.vue"),
      "utf8"
    );
    expect(pageSource).toContain("formatFundRegistrationKindLabel");
    expect(formatFundRegistrationKindLabel("principal_return_reversal")).toBe("本金归还冲销回补");
    expect(formatFundRegistrationKindLabel("expense_payment_reversal")).toBe("报销实付冲销回补");
  });
});
