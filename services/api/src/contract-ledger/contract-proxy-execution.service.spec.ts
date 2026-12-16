import {ContractProxyExecutionService} from "./contract-proxy-execution.service";
import {proxyPayers} from "./contract-proxy-source";
it("银行办理候选包括本项目既有表内合同法人，不要求迁移或补造参与关系",async()=>{
 const tx={contractBankVerificationRequest:{findMany:jest.fn().mockResolvedValue([])},contract:{findMany:jest.fn().mockResolvedValue([{id:"contract"}])},contractVersion:{findMany:jest.fn().mockResolvedValue([{companyEntityIdSnapshot:"original-company"}])},projectParticipatingCompany:{findMany:jest.fn().mockResolvedValue([])},projectAffiliateAssignment:{findFirst:jest.fn().mockResolvedValue(null)},bankTransactionClaim:{findMany:jest.fn().mockResolvedValue([])},contractProxyBankClaim:{findMany:jest.fn().mockResolvedValue([])},companyTransferBankClaim:{count:jest.fn().mockResolvedValue(0),findMany:jest.fn().mockResolvedValue([])},contractBankEventClaim:{findMany:jest.fn().mockResolvedValue([])},verifiedBankTransactionObservation:{findMany:jest.fn().mockResolvedValue([{reference:"bank-reference",holderNameSnapshot:"原签约公司",direction:"outflow",amountCents:100n,occurredAt:new Date("2026-08-01")}])}};
 const service=new ContractProxyExecutionService({$transaction:async(f:(t:unknown)=>Promise<unknown>)=>f(tx)} as never,{visibleProjectIdsInTransaction:async()=>["project"],effectiveRoleKeysByProjectInTransaction:async()=>new Map([["project",["finance_accountant"]]])} as never,{} as never,{} as never,{} as never,{} as never);
 expect(await service.bankOptions("finance","project")).toEqual([expect.objectContaining({value:"bank-reference"})]);expect(tx.verifiedBankTransactionObservation.findMany).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({holderCompanyEntityId:{in:["original-company"]}})}));
 await expect(service.decide("finance","id",undefined as never)).rejects.toThrow("处理动作");
});

it.each(["commit","rollback"] as const)("原代付退款登记与通知意图共用原事务 (%s)",async phase=>{
 const phases:string[]=[];
 const occurredAt=new Date("2026-11-09");
 const row={id:"proxy",projectId:"project",status:"pending_confirm",recordedByUserId:"author"};
 const tx={
  $queryRaw:jest.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([{amount:0n}]).mockResolvedValueOnce([])
   .mockResolvedValueOnce([{state:"absent",ownerSettlementVoucher:false}]).mockResolvedValue([]),
  contractProxyExecution:{
   findUnique:async()=>null,findFirst:async()=>({
    id:"original",sourceRef:"settlement:original",amountCents:125n,occurredAt,status:"confirmed",
    frozenSource:{actualPayer:{kind:"construction_enterprise",id:"payer"},payee:{kind:"downstream_counterparty",id:"payee"},debtor:{kind:"participating_company",id:"debtor"}}
   }),aggregate:async()=>({_sum:{amountCents:0n}}),create:async()=>row
  },
  fileObject:{findUnique:async()=>({id:"file",uploadedByUserId:"author",storageStatus:"active",contentSha256:"a".repeat(64)})}
 };
 const visibility={
  visibleProjectIdsInTransaction:async()=>["project"],
  effectiveRoleKeysByProjectInTransaction:async()=>new Map([["project",["finance_accountant"]]])
 };
 const prisma={$transaction:async(run:(db:typeof tx)=>Promise<unknown>)=>{
  const result=await run(tx);
  if(phase==="rollback")throw new Error("合成提交失败");
  phases.push("commit");return result;
 }};
 const notices={queue:jest.fn().mockImplementation(async()=>{phases.push("queue");}),
  afterCommit:jest.fn().mockImplementation(async()=>{phases.push("dispatch");})};
 const service=new ContractProxyExecutionService(prisma as never,visibility as never,
  {confirmPassword:async()=>undefined} as never,{record:async()=>undefined} as never,{} as never,{} as never,notices as never);
 const action=()=>service.prepare("author",{projectId:"project",sourceRef:"settlement:original",entryKind:"refund",originalId:"original",
  amountCents:"125",occurredAt:"2026-11-09",actualPayerKey:"downstream_counterparty:payee",bankReference:"合成凭据",
  evidenceFileId:"file",reason:"合成用途",idempotencyKey:"key",confirmationPassword:"synthetic"});
 if(phase==="rollback")await expect(action()).rejects.toThrow("合成提交失败");
 else await expect(action()).resolves.toEqual({id:"proxy",status:"pending_confirm"});
 expect(notices.queue).toHaveBeenCalledWith(tx,row);
 expect(phases).toEqual(phase==="commit"?["queue","commit","dispatch"]:["queue"]);
});

describe("S1-1 (#758) ContractProxyExecution lock domain & originalId checks", () => {
 function sqlText(query: unknown): string {
  if (Array.isArray(query)) return query.join(" ");
  if (query && typeof query === "object" && "strings" in query) {
   return ((query as { strings: readonly string[] }).strings ?? []).join(" ");
  }
  return String(query ?? "");
 }

 const baseSource = {
  contractRelationship: "inside" as const,
  sourceRef: "settlement:settle-1",
  reference: "JS-001",
  counterparty: "测试分包商",
  debtor: { kind: "participating_company" as const, id: "comp-1", name: "我方公司" },
  approvedPayer: { kind: "participating_company" as const, id: "comp-1", name: "我方公司" },
  actualPayer: { kind: "construction_enterprise" as const, id: "ce-1", name: "施工企业" },
  payee: { kind: "downstream_counterparty" as const, id: "payee-1", name: "测试分包商" },
  affiliate: { assignmentId: "assign-1", businessPartyVersionId: "ce-1", name: "施工企业" },
  operatingLedgerEffectiveDate: "2026-01-01T00:00:00.000Z",
  companyEntityId: "comp-1",
  companyName: "我方公司"
 };

 it("rejects missing, cross-project, or mismatched originalId on prepare and decide", async () => {
  const tx = {
   $queryRaw: jest.fn().mockResolvedValue([]),
   contractProxyExecution: {
    findUnique: jest.fn().mockResolvedValue(null),
    findFirst: jest.fn().mockResolvedValue({
     id: "orig-1", projectId: "project-1", status: "confirmed", entryKind: "payment",
     sourceRef: "settlement:settle-1", paymentRequestId: "req-1", amountCents: 1000n,
     occurredAt: new Date("2026-11-01"), frozenSource: baseSource
    })
   }
  };
  const service = new ContractProxyExecutionService(
   { $transaction: async (run: (db: typeof tx) => Promise<unknown>) => run(tx) } as never,
   { visibleProjectIdsInTransaction: async () => ["project-1"], effectiveRoleKeysByProjectInTransaction: async () => new Map([["project-1", ["finance_accountant"]]]) } as never,
   { confirmPassword: async () => undefined } as never,
   { record: async () => undefined } as never,
   { appendConfirmedSourceIfEnabledInTransaction: async () => undefined } as never,
   { lockFundingContext: async () => undefined } as never
  );

  await expect(service.prepare("author", {
   projectId: "project-1", sourceRef: "settlement:settle-1", entryKind: "refund",
   amountCents: "500", occurredAt: "2026-11-02", actualPayerKey: "downstream_counterparty:payee-1",
   bankReference: "BK-1", evidenceFileId: "file-1", reason: "退款", idempotencyKey: "k-missing",
   confirmationPassword: "pw"
  })).rejects.toThrow("退款或归还须关联原已确认代付款");

  await expect(service.prepare("author", {
   projectId: "project-1", sourceRef: "settlement:other", entryKind: "refund", originalId: "orig-1",
   amountCents: "500", occurredAt: "2026-11-02", actualPayerKey: "downstream_counterparty:payee-1",
   bankReference: "BK-1", evidenceFileId: "file-1", reason: "退款", idempotencyKey: "k-bad-source",
   confirmationPassword: "pw"
  })).rejects.toThrow("退款或归还关联的结算与原代付记录不一致");

  await expect(service.prepare("author", {
   projectId: "project-1", sourceRef: "settlement:settle-1", entryKind: "refund", originalId: "orig-1",
   paymentRequestId: "req-other",
   amountCents: "500", occurredAt: "2026-11-02", actualPayerKey: "downstream_counterparty:payee-1",
   bankReference: "BK-1", evidenceFileId: "file-1", reason: "退款", idempotencyKey: "k-bad-req",
   confirmationPassword: "pw"
  })).rejects.toThrow("退款或归还关联的付款申请与原代付记录不一致");

  tx.contractProxyExecution = {
   findUnique: jest.fn()
    .mockResolvedValueOnce({
     id: "refund-bad", projectId: "project-1", status: "pending_confirm", entryKind: "refund",
     originalId: "orig-1", sourceRef: "settlement:settle-other", paymentRequestId: "req-1",
     amountCents: 500n, occurredAt: new Date("2026-11-02"), recordedByUserId: "author",
     evidenceFileId: "file-1", evidenceSha256: "a".repeat(64), reason: "退款",
     frozenSource: baseSource
    })
    .mockResolvedValueOnce({
     id: "orig-1", projectId: "project-1", status: "confirmed", entryKind: "payment",
     sourceRef: "settlement:settle-1", paymentRequestId: "req-1", amountCents: 1000n,
     occurredAt: new Date("2026-11-01"), frozenSource: baseSource
    }),
   findUniqueOrThrow: jest.fn().mockResolvedValueOnce({
    id: "refund-bad", projectId: "project-1", status: "pending_confirm", entryKind: "refund",
    originalId: "orig-1", sourceRef: "settlement:settle-other", paymentRequestId: "req-1",
    amountCents: 500n, occurredAt: new Date("2026-11-02"), recordedByUserId: "author",
    evidenceFileId: "file-1", evidenceSha256: "a".repeat(64), reason: "退款",
    frozenSource: baseSource
   }),
   findFirst: tx.contractProxyExecution.findFirst
  } as never;
  const confirmVisibility = {
   visibleProjectIdsInTransaction: async () => ["project-1"],
   effectiveRoleKeysByProjectInTransaction: async () => new Map([["project-1", ["finance_director"]]])
  };
  const confirmService = new ContractProxyExecutionService(
   { $transaction: async (run: (db: typeof tx) => Promise<unknown>) => run(tx) } as never,
   confirmVisibility as never,
   { confirmPassword: async () => undefined } as never,
   { record: async () => undefined } as never,
   { appendConfirmedSourceIfEnabledInTransaction: async () => undefined } as never,
   { lockFundingContext: async () => undefined } as never
  );
  await expect(confirmService.decide("director", "refund-bad", { decision: "confirm", confirmationPassword: "pw" }))
   .rejects.toThrow("退款或归还记录与原代付关联的结算或付款申请不一致");
 });

 it("locks ContractProxyExecution and PaymentRequest FOR UPDATE before Settlement and prevents concurrent overpayment", async () => {
  const locks = new Map<string, Promise<void>>();
  const lockLog: string[] = [];
  const acquireLock = async (key: string, releaseList: Array<() => void>) => {
   while (locks.has(key)) await locks.get(key);
   let release!: () => void;
   locks.set(key, new Promise<void>(resolve => { release = resolve; }));
   lockLog.push(key);
   releaseList.push(() => { locks.delete(key); release(); });
  };

  let paymentPaid = 0n;
  let paymentStatus = "approved_pending_payment";
  const rows = new Map<string, Record<string, unknown>>([
   ["proxy-a", {
    id: "proxy-a", projectId: "project-1", status: "pending_confirm", entryKind: "payment",
    originalId: null, sourceRef: "settlement:settle-1", paymentRequestId: "req-1",
    amountCents: 600n, occurredAt: new Date("2026-11-01"), createdAt: new Date("2026-11-01"),
    bankReference: "BK-A", recordedByUserId: "author",
    confirmedByUserId: null, bankObservationId: null, receivingBankObservationId: null,
    evidenceFileId: "file-a", evidenceSha256: "a".repeat(64), reason: "代付A",
    frozenSource: baseSource
   }],
   ["proxy-b", {
    id: "proxy-b", projectId: "project-1", status: "pending_confirm", entryKind: "payment",
    originalId: null, sourceRef: "settlement:settle-1", paymentRequestId: "req-1",
    amountCents: 600n, occurredAt: new Date("2026-11-01"), createdAt: new Date("2026-11-01"),
    bankReference: "BK-B", recordedByUserId: "author",
    confirmedByUserId: null, bankObservationId: null, receivingBankObservationId: null,
    evidenceFileId: "file-b", evidenceSha256: "b".repeat(64), reason: "代付B",
    frozenSource: baseSource
   }]
  ]);

  const prisma = {
   $transaction: async <T>(run: (tx: unknown) => Promise<T>): Promise<T> => {
    const releases: Array<() => void> = [];
    const tx = {
     $queryRaw: jest.fn(async (query: unknown, ...rest: unknown[]) => {
      const sql = sqlText(query);
      const values = Array.isArray(query) ? rest : ((query as { values?: unknown[] })?.values ?? []);
      if (sql.includes('FROM "ContractProxyExecution"') && sql.includes("FOR UPDATE")) {
       await acquireLock(`Proxy:${String(values[0])}`, releases);
       return [{ id: values[0] }];
      }
      if (sql.includes('FROM "PaymentRequest"') && sql.includes("FOR UPDATE")) {
       await acquireLock(`PaymentRequest:${String(values[0])}`, releases);
       return [{ id: values[0] }];
      }
      if (sql.includes('FROM "Settlement"') && sql.includes("FOR UPDATE")) {
       await acquireLock(`Settlement:${String(values[0])}`, releases);
       return [{ id: values[0] }];
      }
      if (sql.includes('FROM "User"') && sql.includes("FOR UPDATE")) {
       return [{ id: "director", isActive: true, name: "财务主管" }];
      }
      if (sql.includes('FROM "HandwrittenSignatureVersion"')) {
       return [{ id: "sig-ver-1", fileId: "sig-file-1", contentSha256: "c".repeat(64) }];
      }
      if (sql.includes('FROM "FileObject"') && sql.includes("FOR UPDATE")) {
       return [{ id: "sig-file-1", contentSha256: "c".repeat(64), storageStatus: "active" }];
      }
      if (sql.includes("jg_file_business_binding_state")) {
       return [{ state: "absent", ownerSettlementVoucher: false }];
      }
      return [];
     }),
     contractProxyExecution: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => rows.get(where.id) ?? null),
      findUniqueOrThrow: jest.fn(async ({ where }: { where: { id: string } }) => rows.get(where.id)!),
      findMany: jest.fn(async () => Array.from(rows.values()).filter(r => r.status === "confirmed")),
      aggregate: jest.fn(async () => ({ _sum: { amountCents: 0n } })),
      update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
       const current = rows.get(where.id)!;
       const next = { ...current, ...data };
       rows.set(where.id, next);
       return next;
      })
     },
     paymentRequest: {
      findUnique: jest.fn(async () => {
       await new Promise(r => setTimeout(r, 10));
       return {
        id: "req-1", projectId: "project-1", settlementId: "settle-1", status: paymentStatus,
        approvedAmountCents: 1000n, requestedAmountCents: 1000n, paidAmountCents: paymentPaid,
        remainingWithdrawnCents: null
       };
      }),
      update: jest.fn(async ({ data }: { data: { paidAmountCents: bigint; status: string } }) => {
       paymentPaid = data.paidAmountCents;
       paymentStatus = data.status;
       return { id: "req-1", paidAmountCents: paymentPaid, status: paymentStatus };
      })
     },
     settlement: {
      findFirst: jest.fn().mockResolvedValue({ id: "settle-1", contractId: "contract-1", payableAmountCents: 10_000n, paidAmountCents: 0n })
     },
     contract: { findUniqueOrThrow: jest.fn().mockResolvedValue({ id: "contract-1", counterparty: "测试分包商" }) },
     projectProxyPayment: { aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 0n } }) },
     paymentExecutionAllocation: { aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 0n } }) },
     operatingFact: {
      findFirst: jest.fn().mockResolvedValue({
       id: "fact-1", sourceType: "settlement",
       sourceSnapshot: { contractRelationship: "inside" },
       debtorSubjectKind: "participating_company", debtorSubjectId: "comp-1",
       creditorSubjectId: "payee-1", affiliateAssignmentId: "assign-1",
       affiliateBusinessPartyVersionId: "ce-1", affiliateNameSnapshot: "施工企业", affiliateCreditCodeSnapshot: null
      })
     },
     project: {
      findUnique: jest.fn().mockResolvedValue({ id: "project-1", name: "测试项目", operatingLedgerEffectiveDate: new Date("2026-01-01") }),
      findUniqueOrThrow: jest.fn().mockResolvedValue({ id: "project-1", name: "测试项目", operatingLedgerEffectiveDate: new Date("2026-01-01") })
     },
     user: { findUnique: jest.fn().mockResolvedValue({ id: "author", name: "经办人" }) },
     companyTransfer: { findMany: jest.fn().mockResolvedValue([]) },
     companyEntityVersion: { findUnique: jest.fn().mockResolvedValue({ id: "comp-1", companyEntityId: "comp-1", name: "我方公司" }) },
     companyEntity: { findUnique: jest.fn().mockResolvedValue({ id: "comp-1", name: "我方公司" }) },
     fileObject: { findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
      id: where.id, storageStatus: "active", contentSha256: where.id === "file-a" ? "a".repeat(64) : "b".repeat(64)
     })) },
     approvalInstance: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "app-1", ...data })),
      update: jest.fn()
     },
     approvalActionLog: { create: jest.fn() },
     contractProxyBankClaim: { create: jest.fn() }
    };
    try { return await run(tx); } finally { while (releases.length) releases.pop()!(); }
   }
  };

  const service = new ContractProxyExecutionService(
   prisma as never,
   { visibleProjectIdsInTransaction: async () => ["project-1"], effectiveRoleKeysByProjectInTransaction: async () => new Map([["project-1", ["finance_director"]]]) } as never,
   { confirmPassword: async () => undefined } as never,
   { record: async () => undefined } as never,
   { appendConfirmedSourceIfEnabledInTransaction: async () => undefined } as never,
   { lockFundingContext: async () => undefined, allocateExecution: async () => undefined, reverseExecution: async () => undefined } as never
  );

  const [first, second] = await Promise.allSettled([
   service.decide("director", "proxy-a", { decision: "confirm", confirmationPassword: "pw" }),
   service.decide("director", "proxy-b", { decision: "confirm", confirmationPassword: "pw" })
  ]);
  expect([first, second].filter(r => r.status === "fulfilled")).toHaveLength(1);
  expect([first, second].filter(r => r.status === "rejected")).toHaveLength(1);
  expect(paymentPaid).toBe(600n);
  expect(paymentStatus).toBe("partially_paid");
  const firstProxyIdx = lockLog.indexOf("Proxy:proxy-a");
  const firstReqIdx = lockLog.indexOf("PaymentRequest:req-1");
  const firstSettleIdx = lockLog.indexOf("Settlement:settle-1");
  expect(firstProxyIdx).toBeGreaterThanOrEqual(0);
  expect(firstReqIdx).toBeGreaterThan(firstProxyIdx);
  expect(firstSettleIdx).toBeGreaterThan(firstReqIdx);

  // Now confirm a refund on proxy-a and verify PaymentRequest is locked and paidAmountCents returns to 0 / approved_pending_payment
  rows.set("proxy-refund", {
   id: "proxy-refund", projectId: "project-1", status: "pending_confirm", entryKind: "refund",
   originalId: "proxy-a", sourceRef: "settlement:settle-1", paymentRequestId: "req-1",
   amountCents: 600n, occurredAt: new Date("2026-11-02"), createdAt: new Date("2026-11-02"),
   bankReference: "BK-R", recordedByUserId: "author", confirmedByUserId: null,
   bankObservationId: null, receivingBankObservationId: null, evidenceFileId: "file-a",
   evidenceSha256: "a".repeat(64), reason: "退款R",
   frozenSource: { ...baseSource, actualPayer: { kind: "construction_enterprise", id: "ce-1", name: "施工企业" } }
  });
  lockLog.length = 0;
  await expect(service.decide("director", "proxy-refund", { decision: "confirm", confirmationPassword: "pw" }))
   .resolves.toEqual({ id: "proxy-refund", status: "confirmed" });
  expect(paymentPaid).toBe(0n);
  expect(paymentStatus).toBe("approved_pending_payment");
  expect(lockLog.slice(0, 3)).toEqual(["Proxy:proxy-a", "Proxy:proxy-refund", "PaymentRequest:req-1"]);
 });

 it("skips bcrypt password verification when prepare/decide fails authorization, state or hits idempotent replay", async () => {
  const { createHash } = await import("node:crypto");
  const prepareInput = {
   projectId: "project-1", sourceRef: "settlement:s-1", entryKind: "payment" as const,
   amountCents: "500", occurredAt: "2026-11-02", actualPayerKey: "construction_enterprise:ce-1",
   bankReference: "BK-ORDER", evidenceFileId: "file-1", reason: "测试", idempotencyKey: "k-replay",
   confirmationPassword: "wrong"
  };
  const fingerprint = createHash("sha256").update(JSON.stringify({ ...prepareInput, confirmationPassword: undefined, actor: "staff-1" })).digest("hex");
  const preparePasswordConfirmation = jest.fn();
  const confirmPassword = jest.fn();
  const auth = { preparePasswordConfirmation, assertConfirmedPasswordInTransaction: jest.fn(), confirmPassword };
  const rows: Record<string, unknown> = {
   "pending-1": { id: "pending-1", projectId: "project-1", status: "pending_confirm", recordedByUserId: "director-1" },
   "done-1": { id: "done-1", projectId: "project-1", status: "confirmed", recordedByUserId: "other-1", confirmedByUserId: "other-2" }
  };
  const prisma = {
   $queryRaw: jest.fn().mockResolvedValue([]),
   contractProxyExecution: {
    findUnique: jest.fn(async ({ where }: { where: { id?: string; idempotencyKey?: string } }) => {
     if (where.idempotencyKey === "k-replay") {
      return { id: "existing-1", status: "pending_confirm", recordedByUserId: "staff-1", requestFingerprint: fingerprint };
     }
     return where.id ? rows[where.id] ?? null : null;
    })
   },
   $transaction: jest.fn()
  };
  const visibility = {
   visibleProjectIdsInTransaction: jest.fn(async (_tx: unknown, actor: string) => actor === "outsider" ? [] : ["project-1"]),
   effectiveRoleKeysByProjectInTransaction: jest.fn(async () => new Map([["project-1", ["finance_director"]]]))
  };
  const service = new ContractProxyExecutionService(
   prisma as never, visibility as never, auth as never, { record: async () => undefined } as never,
   {} as never, { lockFundingContext: async () => undefined } as never
  );

  // 1. Unauthorized prepare -> 403 without bcrypt
  await expect(service.prepare("outsider", prepareInput)).rejects.toMatchObject({ status: 403 });
  // 2. Idempotent replay -> returns early without bcrypt or $transaction
  await expect(service.prepare("staff-1", prepareInput)).resolves.toEqual({ id: "existing-1", status: "pending_confirm" });
  // 3. Decide non-existent -> 404 without bcrypt
  await expect(service.decide("director-1", "missing", { decision: "confirm", confirmationPassword: "wrong" })).rejects.toMatchObject({ status: 404 });
  // 4. Decide already processed -> 409 without bcrypt
  await expect(service.decide("director-1", "done-1", { decision: "confirm", confirmationPassword: "wrong" })).rejects.toMatchObject({ status: 409 });
  // 5. Decide self-confirm -> 403 without bcrypt
  await expect(service.decide("director-1", "pending-1", { decision: "confirm", confirmationPassword: "wrong" })).rejects.toMatchObject({ status: 403 });

  expect(preparePasswordConfirmation).not.toHaveBeenCalled();
  expect(confirmPassword).not.toHaveBeenCalled();
  expect(prisma.$transaction).not.toHaveBeenCalled();
 });

 it("filters projectAffiliateAssignment by external_affiliate in proxyPayers so self_operated_anchor never leaks", async () => {
  const tx = {
   projectParticipatingCompany: {
    findMany: jest.fn().mockResolvedValue([
     { companyEntityId: "company-gc-1", companyNameSnapshot: "我方总包公司", companyCreditCodeSnapshot: "91310000GC" }
    ])
   },
   projectAffiliateAssignment: {
    findFirst: jest.fn().mockResolvedValue(null)
   }
  };
  const payers = await proxyPayers(tx as never, "proj-self", new Date("2026-09-01T00:00:00.000Z"));
  expect(payers).toEqual([
   { kind: "participating_company", id: "company-gc-1", name: "我方总包公司" }
  ]);
  expect(tx.projectAffiliateAssignment.findFirst).toHaveBeenCalledWith(
   expect.objectContaining({
    where: expect.objectContaining({
     projectId: "proj-self",
     assignmentKind: "external_affiliate"
    })
   })
  );
 });
});
