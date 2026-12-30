import { fundBalanceNoticeLocks, prepareFundBalanceNoticeAudit } from "./fund-balance-notice-locks";
import { createHmac, randomBytes } from "node:crypto";
import { FundAccountService } from "./fund-account.service";
import { ForbiddenException } from "@nestjs/common";
import { FundBalanceReviewNotificationService } from "./fund-balance-review-notification.service";
import { resolveFreshCorrectionRecipient, resolveFundReviewIdentity } from "./fund-account-duty";
import { collectAuditDutyDigestCandidates } from "../approval/audit-duty-notification-delivery";

jest.mock("./fund-balance-notice-locks");

jest.mock("./fund-account-duty", () => ({
  resolveFundReviewIdentity: jest.fn(),
  resolveFreshCorrectionRecipient: jest.fn()
}));

function fixture() {
  const resolve = jest.mocked(resolveFundReviewIdentity);
  jest.mocked(prepareFundBalanceNoticeAudit).mockReset().mockResolvedValue(undefined);
  jest.mocked(fundBalanceNoticeLocks).mockReset().mockImplementation((_tx, operation, id, round, attempt, actor) =>
    async () => id === "registration" && round === "round" && actor === "finance" && (
      operation !== "retry" || rows.has(attempt)
    ));
  const duty = {row: {balanceYuan: {toFixed: () => "120.1234"}, version: 2, createdByUserId: "applicant"},
    round: {id: "round"}, account: {companyEntityId: null}} as never;
  resolve.mockReset().mockResolvedValue(duty);
  jest.mocked(resolveFreshCorrectionRecipient).mockReset().mockResolvedValue(duty);
  const rows = new Map();
  const db = {
    position: {findMany: async () => [{id: "position"}]},
    userPosition: {findMany: async () => [{userId: "finance"}]},
    companyEntity: {findUnique: jest.fn()},
    user: {findUnique: async ({where}: {where: {id: string}}) => where.id === "applicant"
      ? {name: "合成发起人"} : {isActive: true, phone: "13800000000"}},
    auditLog: {
      createMany: async ({data}: {data: {id: string}[]}) => {
        let count = 0;
        for (const item of data) if (!rows.has(item.id)) {rows.set(item.id,item); count++;}
        return {count};
      },
      findFirst: async ({where}: {where: {id: {in: string[]}}}) => where.id.in.map(id => rows.get(id)).find(Boolean),
      findMany: async ({where}: {where: {id: {in: string[]}}}) => where.id.in.map(id => rows.get(id)).filter(Boolean),
      findUnique: async ({where}: {where: {id: string}}) => rows.get(where.id) ?? null
    },
    $queryRaw: async ({strings, values}: {strings: string[]; values: string[]}) => {
      const sql = strings.join("");
      if (!sql.includes("SELECT queued.*")) return [];
      const entries = [...rows.values()];
      const pending = entries.filter(row => row.businessType === values[0] && row.action === "queued");
      if (sql.includes('ORDER BY queued."createdAt" DESC')) {
        return pending.filter(row => row.businessId === values[1] && row.metadata.recipientId === values[2]
          && !pending.some(retry => retry.metadata.retryOf === row.id)).reverse().slice(0, 1);
      }
      return pending.filter(row => !entries.some(outcome => outcome.metadata.intentId === row.id));
    }
  };
  let tail: Promise<unknown> = Promise.resolve();
  const prisma = {...db, $transaction: <T>(run: (tx: typeof db) => Promise<T>) => {
    const result = tail.then(() => run(db));
    tail = result.catch(() => undefined);
    return result;
  }};
  const sms = {available: () => true, sendDutyIntent: jest.fn()};
  const worker = {client: {...prisma, $transaction: jest.fn(prisma.$transaction)}};
  const service = new FundBalanceReviewNotificationService(prisma as never, sms as never, worker as never);
  return {service, db, rows, sms, resolve, worker};
}

it("新受控余额更正仅确认本事务锁，未确认时拒绝且不入队", async () => {
  const {service, db, rows, sms, resolve} = fixture();
  const fresh = jest.mocked(resolveFreshCorrectionRecipient);
  fresh.mockRejectedValueOnce(new Error("资金更正通知缺少同事务收件人锁"));
  await expect(service.queue(db as never, "registration", "round", "applicant", true))
    .rejects.toThrow("资金更正通知缺少同事务收件人锁");
  expect(rows.size).toBe(0);
  await service.queue(db as never, "registration", "round", "applicant", true);
  await service.queue(db as never, "registration", "round", "applicant", true);
  expect(fresh).toHaveBeenCalledWith(db, "registration", "round", "finance");
  expect(resolve).not.toHaveBeenCalled();
  expect([...rows.values()]).toEqual([
    expect.objectContaining({action: "queued", metadata: {roundId: "round", recipientId: "finance"}})
  ]);
  expect(sms.sendDutyIntent).not.toHaveBeenCalled();
});

it("收件人锁签名仅接受当前事务和审批轮次", async () => {
  const originalKey = process.env.FUND_BALANCE_CORRECTION_WITNESS_KEY;
  const key = randomBytes(32);
  process.env.FUND_BALANCE_CORRECTION_WITNESS_KEY = key.toString("hex");
  try {
    const binding = {database: "test", role: "runtime", xid: "204", backend: "123", expires: "1234567890"};
    const query = jest.fn().mockResolvedValueOnce([binding]).mockResolvedValueOnce([]);
    const service = new FundAccountService({} as never, {} as never, {} as never);
    const verify = await service["authorizeCorrectionRound"]({$queryRaw: query} as never, "registration", []);
    const sign = (xid: string) => createHmac("sha256", key).update(
      ["fund_balance_correction_recipient_locks_v1", binding.database, binding.role, xid,
        binding.backend, "registration", "round"].map(value => Buffer.from(value).toString("hex")).join(":")
    ).digest("hex");
    query.mockResolvedValue([{proof: sign(binding.xid)}]);
    await expect(verify("round")).resolves.toBeUndefined();
    await expect(verify("other-round")).rejects.toThrow("资金更正收件人锁定证明不可用");
    query.mockResolvedValue([{proof: sign("205")}]);
    await expect(verify("round")).rejects.toThrow("资金更正收件人锁定证明不可用");
    query.mockResolvedValue([{proof: null}]);
    await expect(verify("round")).rejects.toThrow("资金更正收件人锁定证明不可用");
  } finally {
    key.fill(0);
    if (originalKey === undefined) delete process.env.FUND_BALANCE_CORRECTION_WITNESS_KEY;
    else process.env.FUND_BALANCE_CORRECTION_WITNESS_KEY = originalKey;
  }
});

it.each(["accepted", "revoked", "unknown"])("余额更正复核按当前处理权及短信回执消费 (%s)", async (state) => {
  const {service, db, rows, sms, resolve} = fixture();
  sms.sendDutyIntent.mockResolvedValue({status: state});
  await service.queue(db as never, "registration", "round", "applicant");
  await service.queue(db as never, "registration", "round", "applicant");
  expect(sms.sendDutyIntent).not.toHaveBeenCalled();
  if (state === "revoked") resolve.mockRejectedValue(new ForbiddenException());
  await service.afterCommit();
  await service.afterCommit();
  expect([...rows.values()].map(item => item.action)).toEqual(
    state === "revoked" ? ["queued", "cancelled"] : ["queued", "dispatch_claimed", state]);
  if (state === "revoked") expect(sms.sendDutyIntent).not.toHaveBeenCalled();
  else {
    expect(sms.sendDutyIntent).toHaveBeenCalledTimes(1);
    expect(sms.sendDutyIntent).toHaveBeenCalledWith("13800000000", expect.objectContaining({
      initiatorName: "合成发起人", scopeName: "公共现金", amountText: "120.1234 元", targetPath: "/资金余额复核/registration"
    }));
  }
});

it("当前原收件人可重试明确失败，并发旧键与响应重放同一结果", async () => {
  const {service, db, sms, resolve, worker} = fixture();
  sms.sendDutyIntent.mockResolvedValueOnce({status: "failed"}).mockResolvedValueOnce({status: "accepted"});
  await service.queue(db as never, "registration", "round", "applicant");
  await service.afterCommit();
  const {notice} = await service.status("registration", "finance");
  expect(notice).toMatchObject({status: "failed", canRetry: true});
  expect(await service.status("registration", "new-delegate")).toEqual({notice: null});
  const attemptId = notice!.attemptId;
  await expect(service.retry("registration", "new-delegate", attemptId, "round")).rejects.toThrow("当前待办或短信记录已变化");
  await expect(service.retry("foreign", "finance", attemptId, "round")).rejects.toThrow("当前待办或短信记录已变化");
  await expect(service.retry("registration", "finance", attemptId, "wrong-round")).rejects.toThrow("当前待办或短信记录已变化");
  const retry = () => service.retry("registration", "finance", attemptId, "round");
  await Promise.all([retry(), retry()]);
  expect(await retry()).toMatchObject({status: "accepted", canRetry: false});
  expect(resolve).toHaveBeenCalledWith(expect.anything(), "registration", "finance", "round", false, expect.any(Function));
  expect(sms.sendDutyIntent).toHaveBeenCalledTimes(2);
  expect(worker.client.$transaction).toHaveBeenCalledTimes(4);
  expect(jest.mocked(prepareFundBalanceNoticeAudit).mock.calls.map(call => call[3]))
    .toEqual(["dispatch_claimed", "failed", "queued", "dispatch_claimed", "accepted"]);
  expect(fundBalanceNoticeLocks).toHaveBeenCalledWith(db, "dispatch", "registration", "round", expect.any(String), "finance");
  expect(fundBalanceNoticeLocks).toHaveBeenCalledWith(db, "status", "registration", "round", expect.any(String), "finance");
  expect(fundBalanceNoticeLocks).toHaveBeenCalledWith(db, "retry", "registration", "round", attemptId, "finance");
});

it("轮次或当前职责失效时隐藏通知，结果未知不再发短信", async () => {
  const {service, db, sms, resolve} = fixture();
  sms.sendDutyIntent.mockResolvedValueOnce({status: "failed"}).mockRejectedValueOnce(new Error("合成响应丢失"));
  await service.queue(db as never, "registration", "round", "applicant");
  await service.afterCommit();
  const {notice} = await service.status("registration", "finance");
  const retry = () => service.retry("registration", "finance", notice!.attemptId, "round");
  const current = await retry();
  expect(current).toMatchObject({status: "unknown", canRetry: false});
  await expect(retry()).resolves.toEqual(current);
  await expect(service.retry("registration", "finance", current.attemptId, "round")).rejects.toThrow("仅确认发送失败");
  resolve.mockRejectedValue(new ForbiddenException());
  expect(await service.status("registration", "finance")).toEqual({notice: null});
  await expect(retry()).rejects.toThrow("当前待办或短信记录已变化");
  expect(sms.sendDutyIntent).toHaveBeenCalledTimes(2);
});

describe("PG16 触发器兼容：collectAuditDutyDigestCandidates + prepareAudit 严格遵循锁、两事务提交与纯 intentId 元数据", () => {
  it("finalize('cancelled') 先持轮次锁再准备审计凭据，且 metadata 严格仅为 { intentId }（不含 reason）", async () => {
    const { service, db, rows, worker } = fixture();
    await service.queue(db as never, "registration", "round", "applicant");

    const trace: Array<{ txSeq: number; step: string }> = [];
    let txSeq = 0;
    let activeTxSeq = 0;
    worker.client.$transaction.mockImplementation(async <T>(run: (tx: typeof db) => Promise<T>) => {
      txSeq += 1;
      activeTxSeq = txSeq;
      try {
        return await run(db);
      } finally {
        activeTxSeq = 0;
      }
    });
    jest.mocked(fundBalanceNoticeLocks).mockImplementation((_tx, operation) => async (stage) => {
      trace.push({ txSeq: activeTxSeq, step: `lock:${operation}:${stage}` });
      return true;
    });
    jest.mocked(prepareFundBalanceNoticeAudit).mockImplementation(async (_tx, _intent, _id, action) => {
      trace.push({ txSeq: activeTxSeq, step: `prepare:${action}` });
    });

    const candidates = await (service as unknown as {
      collectDigestCandidates: () => Promise<readonly import("../approval/duty-notification-outbox-dispatcher").DutyDigestCandidate[]>;
    }).collectDigestCandidates();
    expect(candidates).toHaveLength(1);
    expect(candidates[0].manualRemindMatch).toEqual({
      kind: "approval_instance",
      approvalInstanceId: "round",
      nodeIndex: 0
    });

    trace.length = 0;
    const txBeforeCancel = txSeq;
    await candidates[0].finalize("cancelled", { reason: "superseded_by_manual_remind" });

    expect(txSeq).toBe(txBeforeCancel + 1);
    const cancelTx = txBeforeCancel + 1;
    expect(trace).toEqual([
      { txSeq: cancelTx, step: "lock:dispatch:round" },
      { txSeq: cancelTx, step: "prepare:cancelled" }
    ]);
    const cancelledRow = [...rows.values()].find(row => row.action === "cancelled");
    expect(cancelledRow).toBeDefined();
    expect(cancelledRow.metadata).toEqual({ intentId: candidates[0].intentId });
    expect(Object.keys(cancelledRow.metadata)).toEqual(["intentId"]);
  });

  it.each(["accepted", "unknown"] as const)(
    "finalize('%s') 在两个独立 $transaction 中分别提交 dispatch_claimed 与终态，且 metadata 严格不含 digestId",
    async (outcome) => {
      const { service, db, rows, worker } = fixture();
      await service.queue(db as never, "registration", "round", "applicant");

      const trace: Array<{ txSeq: number; step: string }> = [];
      let txSeq = 0;
      let activeTxSeq = 0;
      worker.client.$transaction.mockImplementation(async <T>(run: (tx: typeof db) => Promise<T>) => {
        txSeq += 1;
        activeTxSeq = txSeq;
        try {
          return await run(db);
        } finally {
          activeTxSeq = 0;
        }
      });
      jest.mocked(fundBalanceNoticeLocks).mockImplementation((_tx, operation) => async (stage) => {
        trace.push({ txSeq: activeTxSeq, step: `lock:${operation}:${stage}` });
        return true;
      });
      jest.mocked(prepareFundBalanceNoticeAudit).mockImplementation(async (_tx, _intent, _id, action) => {
        trace.push({ txSeq: activeTxSeq, step: `prepare:${action}` });
      });

      const candidates = await (service as unknown as {
        collectDigestCandidates: () => Promise<readonly import("../approval/duty-notification-outbox-dispatcher").DutyDigestCandidate[]>;
      }).collectDigestCandidates();
      expect(candidates).toHaveLength(1);

      trace.length = 0;
      const txBeforeFinalize = txSeq;
      await candidates[0].finalize(outcome, { digestId: "digest-window-1" });

      expect(txSeq).toBe(txBeforeFinalize + 2);
      const claimTx = txBeforeFinalize + 1;
      const terminalTx = txBeforeFinalize + 2;
      expect(claimTx).not.toBe(terminalTx);
      expect(trace).toEqual([
        { txSeq: claimTx, step: "lock:dispatch:round" },
        { txSeq: claimTx, step: "prepare:dispatch_claimed" },
        { txSeq: terminalTx, step: "lock:dispatch:round" },
        { txSeq: terminalTx, step: `prepare:${outcome}` }
      ]);

      const claimRow = [...rows.values()].find(row => row.action === "dispatch_claimed");
      const terminalRow = [...rows.values()].find(row => row.action === outcome);
      expect(claimRow?.metadata).toEqual({ intentId: candidates[0].intentId });
      expect(Object.keys(claimRow?.metadata ?? {})).toEqual(["intentId"]);
      expect(terminalRow?.metadata).toEqual({ intentId: candidates[0].intentId });
      expect(Object.keys(terminalRow?.metadata ?? {})).toEqual(["intentId"]);
    }
  );

  it("收集阶段 no_longer_pending 取消在启用 prepareAudit 时省略 reason，未启用时保留扩展元数据", async () => {
    const { service, db, rows, resolve } = fixture();
    await service.queue(db as never, "registration", "round", "applicant");
    const queuedIntent = [...rows.values()][0];
    resolve.mockRejectedValue(new ForbiddenException());

    const candidates = await (service as unknown as {
      collectDigestCandidates: () => Promise<readonly unknown[]>;
    }).collectDigestCandidates();
    expect(candidates).toHaveLength(0);
    const cancelledRow = [...rows.values()].find(row => row.action === "cancelled");
    expect(cancelledRow?.metadata).toEqual({ intentId: queuedIntent.id });
    expect(Object.keys(cancelledRow?.metadata ?? {})).toEqual(["intentId"]);

    // 对无 prepareAudit 的普通服务，仍保留 reason / digestId 诊断元数据
    const plainRows = new Map<string, Record<string, unknown>>();
    const plainIntent = {
      id: "plain-intent-1",
      action: "queued",
      businessType: "plain_notice_kind",
      businessId: "biz-1",
      actorUserId: "actor-1",
      metadata: { recipientId: "u-1" },
      createdAt: new Date("2026-12-07T00:00:00.000Z")
    };
    const plainTx = {
      $queryRaw: jest.fn(async () => [plainIntent]),
      auditLog: {
        findFirst: jest.fn(async () => null),
        createMany: jest.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => {
          for (const item of data) plainRows.set(String(item.id), item);
          return { count: data.length };
        })
      }
    };
    const plainDb = {
      ...plainTx,
      $transaction: jest.fn(async <T>(run: (tx: typeof plainTx) => Promise<T>): Promise<T> => run(plainTx))
    };
    const plainCandidates = await collectAuditDutyDigestCandidates(
      plainDb as never,
      "plain_notice_kind",
      async () => true,
      async () => ({ phone: "13800001001", smsRoute: { domain: "contract", kind: "duty" } })
    );
    expect(plainCandidates).toHaveLength(1);
    await plainCandidates[0].finalize("accepted", { digestId: "digest-plain-1" });
    expect([...plainRows.values()].map(r => r.metadata)).toEqual([
      { intentId: "plain-intent-1", digestId: "digest-plain-1" },
      { intentId: "plain-intent-1", digestId: "digest-plain-1" }
    ]);
  });
});

// Legacy per-service direct dispatch protocol tests run with digest batching disabled.
const __origApprovalSmsDigestEnabled = process.env.APPROVAL_SMS_DIGEST_ENABLED;
beforeEach(() => { process.env.APPROVAL_SMS_DIGEST_ENABLED = "false"; });
afterAll(() => {
  if (__origApprovalSmsDigestEnabled === undefined) delete process.env.APPROVAL_SMS_DIGEST_ENABLED;
  else process.env.APPROVAL_SMS_DIGEST_ENABLED = __origApprovalSmsDigestEnabled;
});

describe("独立 worker 未配置（worker.client === undefined）与已办结单据防 Outbox 死信回归", () => {
  it("非受控模式未配置 worker.client 时 queue() 幂等跳过且绝不写 AuditLog(action='queued') 制造 Outbox 死信", async () => {
    const { db, rows, sms, resolve } = fixture();
    const unconfiguredWorker = { client: undefined };
    const service = new FundBalanceReviewNotificationService(
      { ...db, $transaction: <T>(run: (tx: typeof db) => Promise<T>) => run(db) } as never,
      sms as never,
      unconfiguredWorker as never
    );

    expect((service as unknown as { canStartPolling: () => boolean }).canStartPolling()).toBe(false);
    await service.queue(db as never, "registration", "round", "applicant", false);
    await service.queue(db as never, "registration", "round", "applicant", false);
    expect(rows.size).toBe(0);
    expect(resolve).not.toHaveBeenCalled();

    await expect(service.status("registration", "finance")).resolves.toEqual({ notice: null });
    await expect(
      service.retry("registration", "finance", "attempt-1", "round")
    ).rejects.toThrow("当前待办或短信记录已变化");
    await service.afterCommit();
    await expect(
      (service as unknown as { collectDigestCandidates: () => Promise<readonly unknown[]> }).collectDigestCandidates()
    ).resolves.toEqual([]);
    expect(sms.sendDutyIntent).not.toHaveBeenCalled();
  });

  it("受控模式未配置 worker.client 时保留同事务锁与触发器所需 AuditLog，并同事务关闭 DutyNotificationOutbox 杜绝死信", async () => {
    const { db, rows, sms } = fixture();
    const executeRaw = jest.fn().mockResolvedValue(1);
    const controlledTx = { ...db, $executeRaw: executeRaw };
    const unconfiguredWorker = { client: undefined };
    const service = new FundBalanceReviewNotificationService(
      { ...controlledTx, $transaction: <T>(run: (tx: typeof controlledTx) => Promise<T>) => run(controlledTx) } as never,
      sms as never,
      unconfiguredWorker as never
    );

    // 缺少同事务收件人锁仍必须严格拒绝，且既不写 AuditLog 也不碰 Outbox
    const fresh = jest.mocked(resolveFreshCorrectionRecipient);
    fresh.mockRejectedValueOnce(new Error("资金更正通知缺少同事务收件人锁"));
    await expect(
      service.queue(controlledTx as never, "registration", "round", "applicant", true)
    ).rejects.toThrow("资金更正通知缺少同事务收件人锁");
    expect(rows.size).toBe(0);
    expect(executeRaw).not.toHaveBeenCalled();

    // 持有同事务收件人锁时写入 AuditLog(action='queued') 满足 PG16 触发器，并立刻关闭对应 Outbox 行
    await service.queue(controlledTx as never, "registration", "round", "applicant", true);
    expect([...rows.values()]).toEqual([
      expect.objectContaining({ action: "queued", metadata: { roundId: "round", recipientId: "finance" } })
    ]);
    expect(executeRaw).toHaveBeenCalledTimes(1);
    const sqlArg = executeRaw.mock.calls[0]?.[0] as { strings?: readonly string[]; values?: readonly unknown[] };
    const sqlText = Array.isArray(sqlArg?.strings) ? sqlArg.strings.join(" ") : "";
    expect(sqlText).toContain('UPDATE public."DutyNotificationOutbox"');
    expect(sqlText).toContain("skipped_worker_unconfigured");
    expect(sqlText).toContain('"status" = \'dispatched\'');
    const intentId = [...rows.values()][0].id as string;
    expect(sqlArg?.values).toContain(`AuditLog:fund_balance_review_duty_notification:${intentId}`);
    expect(sms.sendDutyIntent).not.toHaveBeenCalled();
  });

  it("已配置 worker.client 但短信通道暂降级（sms.available() === false）时 queue() 仍正常入队，不影响既有行为", async () => {
    const { db, rows, worker } = fixture();
    const degradedSms = { available: () => false, sendDutyIntent: jest.fn() };
    const service = new FundBalanceReviewNotificationService(
      { ...db, $transaction: <T>(run: (tx: typeof db) => Promise<T>) => run(db) } as never,
      degradedSms as never,
      worker as never
    );

    expect((service as unknown as { canStartPolling: () => boolean }).canStartPolling()).toBe(false);
    await service.queue(db as never, "registration", "round", "applicant", false);
    expect([...rows.values()]).toEqual([
      expect.objectContaining({ action: "queued", metadata: { roundId: "round", recipientId: "finance" } })
    ]);
    expect(degradedSms.sendDutyIntent).not.toHaveBeenCalled();
  });

  it("余额更正单在入队前或派发前已被确认/退回时绝不重复入队或无意义补发短信", async () => {
    const { service, db, rows, sms, resolve } = fixture();
    // 1. 入队前已确认/退回 -> 零写入
    resolve.mockRejectedValueOnce(new ForbiddenException("该资金复核职责已结束或不匹配"));
    await service.queue(db as never, "registration", "round", "applicant", false);
    expect(rows.size).toBe(0);

    // 2. 入队后、Outbox 批派发前已被确认/退回 -> 直接 cancelled 关单，绝不发短信
    await service.queue(db as never, "registration", "round", "applicant", false);
    const queuedIntentId = [...rows.values()][0].id as string;
    resolve.mockRejectedValue(new ForbiddenException("该资金复核职责已结束或不匹配"));
    await (service as unknown as {
      dispatchOutboxBatch: (kind: string, intentIds: readonly string[]) => Promise<unknown>;
    }).dispatchOutboxBatch("fund_balance_review_duty_notification", [queuedIntentId]);
    expect(sms.sendDutyIntent).not.toHaveBeenCalled();
    expect([...rows.values()].map(item => item.action)).toEqual(["queued", "cancelled"]);
  });
});
