import { beforeEach, expect, it, vi } from "vitest";
import { apiFetch } from "./api-fetch";
import {
  executeCompanyTransferRegistered,
  fetchCompanyTransferCapabilities,
  fetchCompanyTransferRegisteredExecutionContext,
  reverseCompanyTransferRegisteredExecution,
  uploadCompanyTransferRegisteredVoucher
} from "./company-transfer.api";

vi.mock("./api-fetch", () => ({ apiFetch: vi.fn() }));

beforeEach(() => {
  vi.mocked(apiFetch).mockReset();
  vi.mocked(apiFetch).mockResolvedValue(new Response("{}", { status: 200 }));
});

it("办理前能力复核沿用项目、公司、基准日及页码，空基准日不发送", async () => {
  await fetchCompanyTransferCapabilities("project-a", 2, "company-b", "2026-10-01");
  const url = new URL(String(vi.mocked(apiFetch).mock.calls[0][0]), "http://localhost");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    projectId: "project-a",
    page: "2",
    companyId: "company-b",
    asOf: "2026-10-01"
  });
  vi.mocked(apiFetch).mockResolvedValue(new Response("{}", { status: 200 }));
  await fetchCompanyTransferCapabilities("", 1, "", "");
  expect(vi.mocked(apiFetch).mock.calls[1][0]).toBe("/company-transfers?page=1");
});

it("V2 一步实付上下文、回单上传、登记实付（含财务主管代办原因）与冲销路由准确", async () => {
  await fetchCompanyTransferRegisteredExecutionContext("tr/1");
  expect(vi.mocked(apiFetch).mock.calls[0][0]).toBe(
    "/company-transfers/tr%2F1/registered-execution-context"
  );

  vi.mocked(apiFetch).mockResolvedValueOnce(
    new Response(JSON.stringify({ id: "file-1" }), { status: 201 })
  );
  const blob = new Blob(["receipt"], { type: "application/pdf" });
  const uploaded = await uploadCompanyTransferRegisteredVoucher("tr/1", blob, "receipt.pdf", "idem-1");
  expect(uploaded.id).toBe("file-1");
  expect(vi.mocked(apiFetch).mock.calls[1][0]).toBe(
    "/company-transfers/tr%2F1/registered-executions/voucher-uploads"
  );

  vi.mocked(apiFetch).mockResolvedValueOnce(
    new Response(JSON.stringify({ id: "exec-1", status: "confirmed" }), { status: 201 })
  );
  await executeCompanyTransferRegistered("tr/1", {
    paidOn: "2026-12-14",
    amountCents: "500000",
    expectedSourceRegistrationId: "reg-src",
    expectedDestinationRegistrationId: "reg-dst",
    sourceAllocations: [{ sourceBatchId: "batch-1", amountCents: "500000" }],
    voucherFileId: "file-1",
    directorProxyReason: "出纳请假，财务主管紧急代办",
    confirmationPassword: "secret",
    idempotencyKey: "idem-1"
  });
  expect(vi.mocked(apiFetch).mock.calls[2][0]).toBe(
    "/company-transfers/tr%2F1/registered-executions"
  );
  const execBody = JSON.parse(String(vi.mocked(apiFetch).mock.calls[2][1]?.body));
  expect(execBody.directorProxyReason).toBe("出纳请假，财务主管紧急代办");

  vi.mocked(apiFetch).mockResolvedValueOnce(
    new Response(JSON.stringify({ id: "exec-1", status: "reversed" }), { status: 200 })
  );
  await reverseCompanyTransferRegisteredExecution("tr/1", "exec/1", {
    reason: "银行退票冲销",
    confirmationPassword: "secret",
    idempotencyKey: "idem-rev"
  });
  expect(vi.mocked(apiFetch).mock.calls[3][0]).toBe(
    "/company-transfers/tr%2F1/registered-executions/exec%2F1/reversal"
  );
});
