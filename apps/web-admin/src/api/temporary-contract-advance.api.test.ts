import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./api-fetch", () => ({ apiFetch: vi.fn() }));

import { apiFetch } from "./api-fetch";
import {
  abandonTemporaryContractAdvance,
  bindTemporaryContractAdvanceToContract,
  createTemporaryContractAdvance,
  fetchTemporaryContractAdvanceCreateOptions,
  fetchTemporaryContractAdvanceDetail,
  fetchTemporaryContractAdvances,
  recordTemporaryContractAdvanceExecution,
  recordTemporaryContractAdvanceRefund,
  requestTemporaryContractAdvanceExpenseConversion,
  reviewTemporaryContractAdvanceApproval,
  reviewTemporaryContractAdvanceExpenseConversion,
  reviseTemporaryContractAdvance,
  uploadTemporaryContractAdvanceAttachment,
  uploadTemporaryContractAdvanceVoucher,
  withdrawTemporaryContractAdvanceApproval
} from "./temporary-contract-advance.api";

const mockApiFetch = vi.mocked(apiFetch);

function okJson(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" }
  });
}

describe("temporary contract advance API (#560)", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
  });

  it("calls all read, create, approval, execution, and 3-exit closure endpoints with expected paths", async () => {
    mockApiFetch.mockImplementation(async () => okJson({ ok: true }));

    await fetchTemporaryContractAdvanceCreateOptions();
    await fetchTemporaryContractAdvances({ view: "overdue", projectId: "p-1", keyword: "钢材" });
    await fetchTemporaryContractAdvanceDetail("adv-1");
    await uploadTemporaryContractAdvanceAttachment("p-1", new Blob(["a"]), "quote.pdf");
    await createTemporaryContractAdvance({
      projectId: "p-1",
      payerCompanyEntityId: "c-1",
      payeeName: "供应商A",
      expectedContractSummary: "钢材采购合同",
      urgencyReason: "锁价急付",
      expectedSignDate: "2026-12-20",
      requestedAmountCents: "10000000",
      attachmentFileIds: ["file-1"]
    });
    await reviseTemporaryContractAdvance("adv-1", {
      expectedUpdatedAt: "2026-12-08T00:00:00.000Z",
      expectedContractSummary: "修订后摘要",
      urgencyReason: "修订后原因",
      expectedSignDate: "2026-12-25",
      requestedAmountCents: "9000000"
    });
    await abandonTemporaryContractAdvance("adv-1", {
      expectedUpdatedAt: "2026-12-08T00:00:00.000Z",
      reason: "不再采购"
    });
    await withdrawTemporaryContractAdvanceApproval("adv-1", "inst-1");
    await reviewTemporaryContractAdvanceApproval("adv-1", {
      decision: "approve",
      expectedUpdatedAt: "2026-12-08T00:00:00.000Z",
      expectedApprovalInstanceId: "inst-1",
      expectedNodeIndex: 0,
      expectedApprovalUpdatedAt: "2026-12-08T00:00:00.000Z"
    });
    await uploadTemporaryContractAdvanceVoucher("adv-1", new Blob(["v"]), "voucher.pdf");
    await recordTemporaryContractAdvanceExecution("adv-1", {
      expectedUpdatedAt: "2026-12-08T00:00:00.000Z",
      idempotencyKey: "11111111-1111-4111-8111-111111111111",
      amountCents: "10000000",
      paidAt: "2026-12-08",
      voucherFileId: "file-v1",
      confirmationPassword: "secret"
    });
    await bindTemporaryContractAdvanceToContract("adv-1", {
      expectedUpdatedAt: "2026-12-08T00:00:00.000Z",
      idempotencyKey: "22222222-2222-4222-8222-222222222222",
      contractId: "ct-1",
      contractVersionId: "ctv-1",
      amountCents: "6000000",
      note: "已补签正式合同"
    });
    await recordTemporaryContractAdvanceRefund("adv-1", {
      expectedUpdatedAt: "2026-12-08T00:00:00.000Z",
      idempotencyKey: "33333333-3333-4333-8333-333333333333",
      executionId: "exec-1",
      amountCents: "2000000",
      receivedAt: "2026-12-10",
      voucherFileId: "file-r1",
      reason: "多付退回",
      confirmationPassword: "secret"
    });
    await requestTemporaryContractAdvanceExpenseConversion("adv-1", {
      expectedUpdatedAt: "2026-12-08T00:00:00.000Z",
      idempotencyKey: "44444444-4444-4444-8444-444444444444",
      amountCents: "2000000",
      costCategoryCode: "temporary_machinery_shift",
      reason: "转为临时台班费用"
    });
    await reviewTemporaryContractAdvanceExpenseConversion("adv-1", "exp-1", {
      decision: "approve",
      expectedConversionUpdatedAt: "2026-12-08T00:00:00.000Z",
      expectedApprovalInstanceId: "inst-2",
      expectedNodeIndex: 0,
      expectedApprovalUpdatedAt: "2026-12-08T00:00:00.000Z"
    });

    const calledPaths = mockApiFetch.mock.calls.map(([path]) => path);
    expect(calledPaths).toEqual([
      "/temporary-contract-advances/create-options",
      "/temporary-contract-advances?view=overdue&projectId=p-1&keyword=%E9%92%A2%E6%9D%90",
      "/temporary-contract-advances/adv-1",
      "/temporary-contract-advances/attachment-uploads",
      "/temporary-contract-advances",
      "/temporary-contract-advances/adv-1/revision-submission",
      "/temporary-contract-advances/adv-1/abandonment",
      "/temporary-contract-advances/adv-1/approval-withdrawal",
      "/temporary-contract-advances/adv-1/approval",
      "/temporary-contract-advances/adv-1/voucher-uploads",
      "/temporary-contract-advances/adv-1/executions",
      "/temporary-contract-advances/adv-1/contract-bindings",
      "/temporary-contract-advances/adv-1/refunds",
      "/temporary-contract-advances/adv-1/expense-conversions",
      "/temporary-contract-advances/adv-1/expense-conversions/exp-1/approval"
    ]);
  });

  it("supports parallel review payloads with selected duty expectedNodeIndex or omitted expectedNodeIndex", async () => {
    mockApiFetch.mockImplementation(async () => okJson({ id: "adv-1", status: "approval_pending" }));

    await reviewTemporaryContractAdvanceApproval("adv-1", {
      decision: "approve",
      expectedUpdatedAt: "2026-12-14T00:00:00.000Z",
      expectedApprovalInstanceId: "inst-1",
      expectedNodeIndex: 3,
      expectedApprovalUpdatedAt: "2026-12-14T00:00:00.000Z",
      approvedAmountCents: "12000000"
    });
    await reviewTemporaryContractAdvanceExpenseConversion("adv-1", "exp-1", {
      decision: "approve",
      expectedConversionUpdatedAt: "2026-12-14T00:00:00.000Z",
      expectedApprovalInstanceId: "inst-2",
      expectedApprovalUpdatedAt: "2026-12-14T00:00:00.000Z"
    });

    const firstBody = JSON.parse(String(mockApiFetch.mock.calls[0]?.[1]?.body ?? "{}"));
    expect(firstBody).toMatchObject({
      decision: "approve",
      expectedNodeIndex: 3,
      approvedAmountCents: "12000000"
    });
    const secondBody = JSON.parse(String(mockApiFetch.mock.calls[1]?.[1]?.body ?? "{}"));
    expect(secondBody).toMatchObject({ decision: "approve" });
    expect(secondBody.expectedNodeIndex).toBeUndefined();
  });

  it("forwards optional confirmationPassword on abandonTemporaryContractAdvance and preserves error code", async () => {
    mockApiFetch
      .mockResolvedValueOnce(okJson({ id: "adv-1", code: "ZFK-1", status: "abandoned" }))
      .mockResolvedValueOnce(okJson({ id: "adv-2", code: "ZFK-2", status: "abandoned" }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            message: "当前登录密码不正确",
            code: "INVALID_CONFIRMATION_PASSWORD"
          }),
          { status: 400, headers: { "Content-Type": "application/json" } }
        )
      );

    await abandonTemporaryContractAdvance("adv-1", {
      expectedUpdatedAt: "2026-12-28T00:00:00.000Z",
      reason: "草稿取消"
    });
    await abandonTemporaryContractAdvance("adv-2", {
      expectedUpdatedAt: "2026-12-28T00:00:00.000Z",
      reason: "重复发起，不再打款",
      confirmationPassword: "MyPassword@2026"
    });

    const draftBody = JSON.parse(String(mockApiFetch.mock.calls[0]?.[1]?.body ?? "{}"));
    expect(draftBody).toEqual({
      expectedUpdatedAt: "2026-12-28T00:00:00.000Z",
      reason: "草稿取消"
    });
    expect(draftBody.confirmationPassword).toBeUndefined();

    const voidBody = JSON.parse(String(mockApiFetch.mock.calls[1]?.[1]?.body ?? "{}"));
    expect(voidBody).toEqual({
      expectedUpdatedAt: "2026-12-28T00:00:00.000Z",
      reason: "重复发起，不再打款",
      confirmationPassword: "MyPassword@2026"
    });

    await expect(
      abandonTemporaryContractAdvance("adv-2", {
        expectedUpdatedAt: "2026-12-28T00:00:00.000Z",
        reason: "重复发起，不再打款",
        confirmationPassword: "wrong"
      })
    ).rejects.toMatchObject({
      message: "当前登录密码不正确",
      status: 400,
      code: "INVALID_CONFIRMATION_PASSWORD"
    });
  });

  it("forwards optional sort query parameter when listing temporary contract advances", async () => {
    mockApiFetch.mockImplementation(async () => okJson({ summary: {}, items: [] }));

    await fetchTemporaryContractAdvances({
      view: "open_unsettled",
      projectId: "p-2",
      sort: "requestedAmount:asc"
    });
    await fetchTemporaryContractAdvances({ sort: "createdAt:desc" });

    expect(mockApiFetch).toHaveBeenNthCalledWith(
      1,
      "/temporary-contract-advances?view=open_unsettled&projectId=p-2&sort=requestedAmount%3Aasc"
    );
    expect(mockApiFetch).toHaveBeenNthCalledWith(
      2,
      "/temporary-contract-advances?sort=createdAt%3Adesc"
    );
  });
});
