import {beforeEach,describe,expect,it,vi} from "vitest";
const api=vi.hoisted(()=>vi.fn());
vi.mock("./api-fetch",()=>({apiFetch:api}));
import {
  attachRegisteredPaymentVoucher,
  fetchPaymentOutboundLoanOffsetOptions,
  fetchRegisteredPaymentVoucherPreviewBlob,
  recordRegisteredPayment,
  uploadRegisteredPaymentVoucher,
  verifyRegisteredPaymentRecovery,
  RegisteredPaymentApiError
} from "./registered-payment-execution.api";
const input={idempotencyKey:"key",expectedPaymentUpdatedAt:"t",amountCents:"100",paidAt:"2026-11-01",scopeKey:"a",expectedRegistrationId:"r",openingTreatment:"included" as const,openingReason:"r",openingEvidence:"e",sourceAllocations:[],confirmationPassword:"synthetic"};
describe("付款错误响应分类",()=>{
 beforeEach(()=>api.mockReset());
 it.each([null,{}, {id:"",idempotencyKey:"key",paymentRequestId:"p",amountCents:"100",paidAt:"2026-10-31T16:00:00.000Z"}, {id:"e",idempotencyKey:"other",paymentRequestId:"p",amountCents:"100",paidAt:"2026-10-31T16:00:00.000Z"}, {id:"e",idempotencyKey:"key",paymentRequestId:"other",amountCents:"100",paidAt:"2026-10-31T16:00:00.000Z"}, {id:"e",idempotencyKey:"key",paymentRequestId:"p",amountCents:"101",paidAt:"2026-10-31T16:00:00.000Z"}, {id:"e",idempotencyKey:"key",paymentRequestId:"p",amountCents:"100",paidAt:"2026-11-01T16:00:00.000Z"}])("无效成功响应 %o 保持未确认",async body=>{api.mockResolvedValue({ok:true,status:201,json:async()=>body});await expect(recordRegisteredPayment("p",input)).rejects.toThrow();});
 it("接受真实合同的中国时区日期成功响应",async()=>{const body={id:"execution",idempotencyKey:"key",paymentRequestId:"p",amountCents:"100",paidAt:"2026-10-31T16:00:00.000Z"};api.mockResolvedValue({ok:true,status:201,json:async()=>body});await expect(recordRegisteredPayment("p",input)).resolves.toEqual(body);});
 it("只将无密码的原载荷发送给恢复证明接口",async()=>{api.mockResolvedValue({ok:true,json:async()=>({status:"matched",executionId:"e"})});const {confirmationPassword,...recovery}=input;await expect(verifyRegisteredPaymentRecovery("p",recovery)).resolves.toEqual({status:"matched",executionId:"e"});const [path,init]=api.mock.calls[0]!;expect(path).toBe("/payment-executions/p/recovery-proof");expect(JSON.parse(init.body)).toEqual(recovery);expect(init.body).not.toContain(confirmationPassword);});
 it.each([400,409])("响应体无法读取时不认定 %i 是明确失败",async status=>{
  api.mockResolvedValue({ok:false,status,json:async()=>{throw Error("body read failed");}});
  const error=await recordRegisteredPayment("p",input).catch(e=>e);expect(error).toBeInstanceOf(RegisteredPaymentApiError);expect(error.definitiveFailure).toBe(false);
 });
 it("原请求冲突保留待查询",async()=>{api.mockResolvedValue({ok:false,status:409,json:async()=>({message:"原请求已绑定不同的实付登记内容，请查询原结果"})});const error=await recordRegisteredPayment("p",input).catch(e=>e);expect(error.definitiveFailure).toBe(false);});
 it("可解析的普通输入错误及已知付款版本冲突可明确处理",async()=>{for(const [status,message] of [[400,"金额不正确"],[409,"付款申请已变化，请刷新后重试"]] as const){api.mockResolvedValueOnce({ok:false,status,json:async()=>({message})});const error=await recordRegisteredPayment("p",input).catch(e=>e);expect(error.definitiveFailure).toBe(true);}});
});

it("clears only a typed pre-write gap with a valid positive amount", async () => {
 for (const [differenceCents,definitive] of [["300",true],["0",false],["-3",false],[null,false]] as const) {
  api.mockResolvedValueOnce({ok:false,status:409,json:async()=>({
   code:"REGISTERED_PROJECT_ADVANCE_CONFIRMATION_REQUIRED",message:"差额待确认",differenceCents,
  })});
  const error=await recordRegisteredPayment("p",input).catch(e=>e);
  expect(error).toBeInstanceOf(RegisteredPaymentApiError);
  expect(error.definitiveFailure).toBe(definitive);
  expect(error.differenceCents ?? null).toBe(definitive ? differenceCents : null);
 }
});

describe("合同实付抵扣对外出借 API 封装", () => {
 beforeEach(() => api.mockReset());

 it("拉取候选抵扣借款人列表并正确编码 paymentRequestId", async () => {
  const payload = {
   paymentRequestId: "pay/1",
   code: "FK-001",
   projectId: "proj-1",
   debtorCompanyEntityId: "comp-b",
   debtorCompanyName: "乙公司",
   remainingPayableCents: "500000",
   contractCounterparty: { name: "恒泰劳务", normalizedName: "恒泰劳务", businessPartyId: "bp-1" },
   canReadCrossPartyBorrowers: true,
   canConfirmCrossPartyOffset: false,
   samePartyMatches: [],
   crossPartyCandidates: [],
   candidates: []
  };
  api.mockResolvedValueOnce({ ok: true, status: 200, json: async () => payload });
  await expect(fetchPaymentOutboundLoanOffsetOptions("pay/1")).resolves.toEqual(payload);
  expect(api).toHaveBeenCalledWith("/payments/pay%2F1/outbound-loan-offset-options", undefined);
 });

 it("支持 0 现金全额抵扣入参且不含账户分摊与手续费", async () => {
  const fullOffsetInput = {
   idempotencyKey: "11111111-1111-4111-8111-111111111111",
   expectedPaymentUpdatedAt: "2026-12-15T00:00:00.000Z",
   amountCents: "150000",
   paidAt: "2026-12-15",
   confirmationPassword: "secret",
   outboundLoanOffset: {
    counterpartyKey: "other:恒泰劳务",
    offsetAmountCents: "150000",
    offsetAmountYuan: "1500.00",
    offsetNote: "全额抵扣前期借款"
   }
  };
  const serverResponse = {
   id: "exec-1",
   idempotencyKey: fullOffsetInput.idempotencyKey,
   paymentRequestId: "pay-1",
   amountCents: "150000",
   paidAt: "2026-12-15T00:00:00.000Z",
   outboundLoanOffset: {
    id: "off-1",
    code: "OLO-1",
    counterpartyKey: "other:恒泰劳务",
    status: "confirmed",
    isCrossParty: false,
    cashPaidCents: "0",
    offsetAmountCents: "150000",
    offsetAmountYuan: "1500.0000"
   }
  };
  api.mockResolvedValueOnce({ ok: true, status: 201, json: async () => serverResponse });
  await expect(recordRegisteredPayment("pay-1", fullOffsetInput)).resolves.toEqual(serverResponse);
  const [path, init] = api.mock.calls[0]!;
  expect(path).toBe("/payment-executions/pay-1/registrations");
  const sent = JSON.parse(init.body as string);
  expect(sent.scopeKey).toBeUndefined();
  expect(sent.sourceAllocations).toBeUndefined();
  expect(sent.bankFeeCents).toBeUndefined();
  expect(sent.outboundLoanOffset).toEqual(fullOffsetInput.outboundLoanOffset);
 });
});

describe("后补实付凭证拆分接口与水印在线预览", () => {
 beforeEach(() => api.mockReset());

 it("uploadRegisteredPaymentVoucher 与 attachRegisteredPaymentVoucher 独立完成上传和关联", async () => {
  api.mockResolvedValueOnce({
   ok: true,
   status: 201,
   json: async () => ({ id: "file-voucher-1", originalName: "回单.pdf" })
  });
  const file = new File([new Uint8Array([1, 2, 3])], "回单.pdf", { type: "application/pdf" });
  const uploaded = await uploadRegisteredPaymentVoucher("exec-1", file, "idem-1");
  expect(uploaded).toEqual({ id: "file-voucher-1", originalName: "回单.pdf" });
  const [uploadPath, uploadInit] = api.mock.calls[0]!;
  expect(uploadPath).toBe("/payment-executions/exec-1/voucher-file-uploads");
  expect(uploadInit.method).toBe("POST");
  expect(uploadInit.body).toBeInstanceOf(FormData);

  api.mockResolvedValueOnce({
   ok: true,
   status: 200,
   json: async () => ({ voucherPending: false })
  });
  await expect(attachRegisteredPaymentVoucher("exec-1", "file-voucher-1")).resolves.toEqual({
   voucherPending: false
  });
  const [attachPath, attachInit] = api.mock.calls[1]!;
  expect(attachPath).toBe("/payment-executions/exec-1/voucher");
  expect(JSON.parse(attachInit.body as string)).toEqual({ fileId: "file-voucher-1" });
 });

 it("fetchRegisteredPaymentVoucherPreviewBlob 请求 accessMode=preview 票据并返回 Blob", async () => {
  const futureExpiry = new Date(Date.now() + 60_000).toISOString();
  const sampleBlob = new Blob(["pdf-bytes"], { type: "application/pdf" });
  api
   .mockResolvedValueOnce({
    ok: true,
    status: 200,
    json: async () => ({
     downloadUrl: "/files/file-v1/download?token=abc",
     expiresAt: futureExpiry,
     fileName: "银行电子回单.pdf",
     mimeType: "application/pdf"
    })
   })
   .mockResolvedValueOnce({
    ok: true,
    status: 200,
    blob: async () => sampleBlob
   });

  const preview = await fetchRegisteredPaymentVoucherPreviewBlob("exec-9");
  expect(api.mock.calls[0]![0]).toBe("/payment-executions/exec-9/voucher-ticket?accessMode=preview");
  expect(api.mock.calls[1]![0]).toBe("/files/file-v1/download?token=abc");
  expect(preview.fileName).toBe("银行电子回单.pdf");
  expect(preview.mimeType).toBe("application/pdf");
  expect(preview.blob).toBe(sampleBlob);
 });

 it("fetchRegisteredPaymentVoucherPreviewBlob 拒绝非法或过期的预览票据", async () => {
  api.mockResolvedValueOnce({
   ok: true,
   status: 200,
   json: async () => ({
    downloadUrl: "https://evil.example/file",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    fileName: "evil.pdf"
   })
  });
  await expect(fetchRegisteredPaymentVoucherPreviewBlob("exec-9")).rejects.toThrow("付款凭证预览授权已失效");

  api.mockResolvedValueOnce({
   ok: true,
   status: 200,
   json: async () => ({
    downloadUrl: "/files/file-v1/download?token=expired",
    expiresAt: new Date(Date.now() - 10_000).toISOString(),
    fileName: "expired.pdf"
   })
  });
  await expect(fetchRegisteredPaymentVoucherPreviewBlob("exec-9")).rejects.toThrow("付款凭证预览授权已失效");
 });
});
