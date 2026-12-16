import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchOwnerSettlementPayments,
  recordOwnerPaymentEntry,
  uploadOwnerPaymentVoucher
} from "./owner-ledger.api";
import {
  recordProjectOwnerSettlement,
  uploadProjectOwnerSettlementFile
} from "./project-operating.api";

const mockApiFetch = vi.fn();
vi.mock("./api-fetch", () => ({ apiFetch: (...args: unknown[]) => mockApiFetch(...args) }));

describe("owner-ledger api", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
    mockApiFetch.mockImplementation(
      async () => new Response(JSON.stringify({ ok: true }), { status: 200 })
    );
  });

  it("fetches project-scoped owner settlement and payment overview", async () => {
    const overview = {
      projectId: "project/1",
      projectName: "一期示范项目",
      operatingLedgerEffectiveDate: "2026-06-01",
      defaultOwnerName: "昆明市某开发建设有限公司",
      summary: {
        ownerSettledTotalYuan: "1000000.0000",
        ownerPaidTotalYuan: "800000.0000",
        ownerReceivableYuan: "200000.0000",
        downstreamInBookSettledYuan: "700000.0000",
        downstreamOffBookSettledYuan: "200000.0000",
        downstreamTotalSettledYuan: "900000.0000",
        settlementVarianceYuan: "100000.0000",
        isOverSettled: false,
        downstreamInBookPaidYuan: "600000.0000",
        downstreamOffBookPaidYuan: "150000.0000",
        downstreamTotalPaidYuan: "750000.0000",
        paymentVarianceYuan: "50000.0000",
        isOverPaid: false
      },
      settlements: [],
      payments: [],
      actions: {
        canRecordSettlement: true,
        canRecordPayment: true,
        canReverseSettlement: true
      }
    };
    mockApiFetch.mockResolvedValueOnce(new Response(JSON.stringify(overview), { status: 200 }));

    const result = await fetchOwnerSettlementPayments("project/1");

    expect(mockApiFetch).toHaveBeenCalledWith(
      "/projects/project%2F1/owner-settlement-payments"
    );
    expect(result.defaultOwnerName).toBe("昆明市某开发建设有限公司");
    expect(result.summary.isOverSettled).toBe(false);
  });

  it("uploads settlement and payment vouchers via multipart FormData", async () => {
    const settlementFile = new File(["pdf"], "第5期结算确认单.pdf", {
      type: "application/pdf"
    });
    const paymentFile = new File(["png"], "银行回单.png", {
      type: "image/png"
    });

    await uploadProjectOwnerSettlementFile("project/1", settlementFile, "idem-s-1");
    await uploadOwnerPaymentVoucher("project/1", paymentFile, "idem-p-1");

    expect(mockApiFetch.mock.calls.map(([path]) => path)).toEqual([
      "/projects/project%2F1/owner-settlements/file-uploads",
      "/projects/project%2F1/owner-payments/file-uploads"
    ]);
    const [, firstInit] = mockApiFetch.mock.calls[0] as [string, RequestInit];
    const [, secondInit] = mockApiFetch.mock.calls[1] as [string, RequestInit];
    expect(firstInit.method).toBe("POST");
    expect(firstInit.body).toBeInstanceOf(FormData);
    expect((firstInit.body as FormData).get("idempotencyKey")).toBe("idem-s-1");
    expect(secondInit.method).toBe("POST");
    expect(secondInit.body).toBeInstanceOf(FormData);
    expect((secondInit.body as FormData).get("idempotencyKey")).toBe("idem-p-1");
  });

  it("submits 1-step password-confirmed owner settlement and payment payloads", async () => {
    await recordProjectOwnerSettlement("project/1", {
      ownerName: "某业主单位",
      settledAt: "2025-12-31",
      amountYuan: "-50000.00",
      periodLabel: "第3期核减",
      remark: "冲减多计部分",
      voucherFileId: "file-s-1",
      confirmationPassword: "secret",
      idempotencyKey: "idem-s-2"
    });

    await recordOwnerPaymentEntry("project/1", {
      ownerName: "某业主单位",
      paidAt: "2026-01-15",
      amountYuan: "300000.00",
      periodLabel: "第3期进度款到账",
      remark: "银行转账",
      voucherFileId: "file-p-1",
      confirmationPassword: "secret",
      idempotencyKey: "idem-p-2"
    });

    expect(mockApiFetch.mock.calls.map(([path]) => path)).toEqual([
      "/projects/project%2F1/owner-settlements",
      "/projects/project%2F1/owner-payments"
    ]);
    const [, settlementInit] = mockApiFetch.mock.calls[0] as [string, RequestInit];
    const [, paymentInit] = mockApiFetch.mock.calls[1] as [string, RequestInit];
    expect(JSON.parse(String(settlementInit.body))).toEqual({
      ownerName: "某业主单位",
      settledAt: "2025-12-31",
      amountYuan: "-50000.00",
      periodLabel: "第3期核减",
      remark: "冲减多计部分",
      voucherFileId: "file-s-1",
      confirmationPassword: "secret",
      idempotencyKey: "idem-s-2"
    });
    expect(JSON.parse(String(paymentInit.body))).toEqual({
      ownerName: "某业主单位",
      paidAt: "2026-01-15",
      amountYuan: "300000.00",
      periodLabel: "第3期进度款到账",
      remark: "银行转账",
      voucherFileId: "file-p-1",
      confirmationPassword: "secret",
      idempotencyKey: "idem-p-2"
    });
  });

  it("surfaces backend error messages cleanly when write calls fail", async () => {
    mockApiFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ message: "登录密码不正确，请重新输入" }),
        { status: 400 }
      )
    );

    await expect(
      recordOwnerPaymentEntry("project-1", {
        ownerName: "某业主单位",
        paidAt: "2026-01-15",
        amountYuan: "100.00",
        voucherFileId: "file-1",
        confirmationPassword: "wrong",
        idempotencyKey: "idem-err"
      })
    ).rejects.toThrow("登录密码不正确，请重新输入");
  });
});
