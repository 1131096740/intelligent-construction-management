import * as assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import * as fc from "fast-check";
import { Prisma, PrismaClient } from "@prisma/client";

import { AuditService } from "../audit/audit.service";
import { PaymentCorrectionService } from "../payment/payment-correction.service";
import { paymentStatusForNetPaid } from "../payment/payment-financial-facts";
import { PaymentRefundService } from "../payment/payment-refund.service";
import { withdrawRemainder } from "../payment/payment-request-submission";
import { availableRegisteredBalance } from "../payment/registered-payment-funding";
import { loadSignedSettlementPaymentBasis } from "../payment/signed-settlement-payment-capacity";

/**
 * F11 实库防复发护盾（真实 PostgreSQL 16 + 全量生产迁移链）：
 * 使用 fast-check 在真实 PostgreSQL 16 上随机交错执行：
 * 1) 分笔实付登记（PaymentExecution + RegisteredFundAccount 扣减）；
 * 2) 余款撤回（withdrawRemainder 锁定 remainingWithdrawnCents 并释放合同未付占用）；
 * 3) 实付更正申请 + 财务主管确认（上调/下调/越界拦截/撤回余款后防超付 #511）；
 * 4) 部分/全额退款登记（含累计超额拦截、早于更正付款日拦截及触发器兜底）；
 * 5) 同键幂等重放（退款 / 更正申请 / 更正确认重放不重复记账、不双倍改余额）。
 *
 * 每步操作后即时与数学影子模型全量对账 7 条资金不变量（0 分漂移）。
 * 仅允许本机一次性 PostgreSQL 16 专库，运行入口：
 *   pnpm verify:f11-state-machine:local
 */

type CommandSpec =
  | { kind: "execute"; reqIdx: 0 | 1; amountCents: number; dayOffset: number }
  | { kind: "withdraw_remainder"; reqIdx: 0 | 1 }
  | { kind: "correct"; reqIdx: 0 | 1; execPick: number; targetCents: number; dayOffset: number }
  | { kind: "refund"; reqIdx: 0 | 1; execPick: number; amountCents: number; dayOffset: number }
  | { kind: "replay_last_idempotent" };

interface ExecutionModel {
  id: string;
  requestIndex: 0 | 1;
  originalAmountCents: bigint;
  effectiveAmountCents: bigint;
  effectiveDay: string;
  refundedCents: bigint;
  firstRefundDay: string | null;
  hasPendingCorrection: boolean;
}

interface RequestModel {
  id: string;
  code: string;
  approvedCents: bigint;
  paidCents: bigint;
  remainingWithdrawnCents: bigint | null;
  hasExecuted: boolean;
  executions: ExecutionModel[];
}

type ReplayableAction =
  | {
      kind: "refund";
      paymentId: string;
      executionId: string;
      refundId: string;
      input: {
        amountCents: string;
        receivedAt: string;
        reason: string;
        evidenceReference: string;
        idempotencyKey: string;
      };
    }
  | {
      kind: "correction";
      paymentId: string;
      executionId: string;
      correctionId: string;
      requestInput: {
        correctedAmountCents: string;
        correctedPaidAt: string;
        correctionReason: string;
        idempotencyKey: string;
      };
      confirmInput: {
        confirmationPassword: string;
        idempotencyKey: string;
        reviewNote: string;
      };
    };

const BASE_DAYS = [
  "2026-11-01",
  "2026-11-02",
  "2026-11-03",
  "2026-11-04",
  "2026-11-05",
  "2026-11-06",
  "2026-11-07",
  "2026-11-08"
] as const;

function pickDay(offset: number): string {
  return BASE_DAYS[Math.max(0, Math.min(BASE_DAYS.length - 1, offset))]!;
}

function assertDedicatedDatabase(): string {
  const url = process.env.F11_PG16_STATE_MACHINE_DATABASE_URL;
  assert.ok(url, "缺少 F11_PG16_STATE_MACHINE_DATABASE_URL");
  assert.match(
    url,
    /^postgresql:\/\/[^/]+\/jiangkong_f11_state_machine(\?.*)?$/u,
    "F11 状态机测试只允许连接专用一次性库 jiangkong_f11_state_machine"
  );
  return url;
}

function parsePositiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

const commandArb: fc.Arbitrary<CommandSpec> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant("execute" as const),
      reqIdx: fc.constantFrom<0 | 1>(0, 1),
      amountCents: fc.integer({ min: 500, max: 70_000 }),
      dayOffset: fc.integer({ min: 0, max: 3 })
    })
  },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("withdraw_remainder" as const),
      reqIdx: fc.constantFrom<0 | 1>(0, 1)
    })
  },
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant("correct" as const),
      reqIdx: fc.constantFrom<0 | 1>(0, 1),
      execPick: fc.integer({ min: 0, max: 5 }),
      targetCents: fc.integer({ min: 500, max: 80_000 }),
      dayOffset: fc.integer({ min: 0, max: 5 })
    })
  },
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant("refund" as const),
      reqIdx: fc.constantFrom<0 | 1>(0, 1),
      execPick: fc.integer({ min: 0, max: 5 }),
      amountCents: fc.integer({ min: 500, max: 70_000 }),
      dayOffset: fc.integer({ min: 1, max: 7 })
    })
  },
  {
    weight: 2,
    arbitrary: fc.constant({ kind: "replay_last_idempotent" as const })
  }
);

const scenarioArb = fc.record({
  confirmedCents: fc.integer({ min: 80_000, max: 200_000 }),
  req0ApprovedRatioPct: fc.integer({ min: 30, max: 60 }),
  req1ApprovedRatioPct: fc.integer({ min: 20, max: 40 }),
  commands: fc.array(commandArb, { minLength: 10, maxLength: 20 })
});

describe("F11 disposable PostgreSQL 16 randomized interleaved financial state machine", () => {
  const integrationTest = process.env.F11_PG16_STATE_MACHINE_RUN === "1" ? it : it.skip;

  integrationTest(
    "preserves all 7 money, capacity, immutability, and idempotency invariants across randomized interleavings",
    async () => {
      const databaseUrl = assertDedicatedDatabase();
      const seed = parsePositiveIntEnv("F11_PBT_SEED", 20261208);
      const numRuns = parsePositiveIntEnv("F11_PBT_NUM_RUNS", 40);
      const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
      const audit = new AuditService();
      const auth = {
        confirmPassword: async (_userId: string, password: string) => {
          if (password !== "f11-director-pass") throw new Error("密码错误");
        }
      };
      const refunds = new PaymentRefundService(prisma as never, audit);
      const corrections = new PaymentCorrectionService(prisma as never, audit, auth as never);

      const stats = {
        runs: 0,
        executed: 0,
        executeRejected: 0,
        withdrawn: 0,
        withdrawRejected: 0,
        corrected: 0,
        correctionRejected: 0,
        refunded: 0,
        refundRejected: 0,
        replayed: 0,
        invariantChecks: 0
      };

      try {
        const sharedActors = await seedSharedActors(prisma);

        await fc.assert(
          fc.asyncProperty(scenarioArb, async (scenario) => {
            stats.runs += 1;
            const confirmedCents = BigInt(scenario.confirmedCents);
            const req0Approved = (confirmedCents * BigInt(scenario.req0ApprovedRatioPct)) / 100n;
            const req1Approved = (confirmedCents * BigInt(scenario.req1ApprovedRatioPct)) / 100n;
            const openingBalanceCents = 1_000_000n;

            const fixture = await seedScenarioFixture(prisma, sharedActors, {
              confirmedCents,
              reqApprovedCents: [req0Approved, req1Approved],
              openingBalanceCents
            });

            const requests: [RequestModel, RequestModel] = [
              {
                id: fixture.paymentIds[0],
                code: fixture.paymentCodes[0],
                approvedCents: req0Approved,
                paidCents: 0n,
                remainingWithdrawnCents: null,
                hasExecuted: false,
                executions: []
              },
              {
                id: fixture.paymentIds[1],
                code: fixture.paymentCodes[1],
                approvedCents: req1Approved,
                paidCents: 0n,
                remainingWithdrawnCents: null,
                hasExecuted: false,
                executions: []
              }
            ];
            let lastReplayable: ReplayableAction | null = null;

            const verifyInvariants = async (stepLabel: string) => {
              stats.invariantChecks += 1;
              let totalNetPaid = 0n;
              let totalOutstanding = 0n;

              for (const req of requests) {
                const dbPayment = await prisma.paymentRequest.findUniqueOrThrow({
                  where: { id: req.id }
                });
                const dbExecutions = await prisma.paymentExecution.findMany({
                  where: { paymentRequestId: req.id }
                });
                const dbRefunds = await prisma.paymentExecutionRefund.findMany({
                  where: { paymentRequestId: req.id, executionType: "payment_execution" }
                });

                // Invariant 1: Original PaymentExecution rows are strictly immutable.
                expect(dbExecutions.length).toBe(req.executions.length);
                const dbExecMap = new Map(dbExecutions.map((row) => [row.id, row]));
                let computedReqNetPaid = 0n;
                for (const execModel of req.executions) {
                  const dbExec = dbExecMap.get(execModel.id);
                  assert.ok(dbExec, `${stepLabel}: missing execution ${execModel.id}`);
                  expect(dbExec.amountCents).toBe(execModel.originalAmountCents);

                  const refundedForExec = dbRefunds
                    .filter((r) => r.paymentExecutionId === execModel.id)
                    .reduce((sum, r) => sum + r.amountCents, 0n);
                  expect(refundedForExec).toBe(execModel.refundedCents);
                  expect(refundedForExec <= execModel.effectiveAmountCents).toBe(true);

                  // Cross-check DB stored function `jg_read_payment_refund_capacity_v1`.
                  const [dbCap] = await prisma.$queryRaw<
                    Array<{ effective_amount: bigint; refunded_amount: Prisma.Decimal }>
                  >`
                    SELECT effective_amount, refunded_amount
                    FROM public.jg_read_payment_refund_capacity_v1(${req.id}, ${execModel.id})
                  `;
                  expect(dbCap.effective_amount).toBe(execModel.effectiveAmountCents);
                  expect(BigInt(dbCap.refunded_amount.toFixed(0))).toBe(execModel.refundedCents);

                  computedReqNetPaid += execModel.effectiveAmountCents - refundedForExec;
                }

                // Invariant 2: Exact net-paid conservation & non-negativity.
                expect(computedReqNetPaid).toBe(req.paidCents);
                expect(dbPayment.paidAmountCents).toBe(req.paidCents);
                expect(dbPayment.paidAmountCents >= 0n).toBe(true);

                // Invariant 3: No overpay past effective approval cap (including withdrawn remainder).
                expect(dbPayment.remainingWithdrawnCents).toBe(req.remainingWithdrawnCents);
                const effectiveApprovedCap = req.approvedCents - (req.remainingWithdrawnCents ?? 0n);
                expect(dbPayment.paidAmountCents <= effectiveApprovedCap).toBe(true);

                // Invariant 4: PaymentRequest status matches exact net-paid state machine.
                const expectedStatus = !req.hasExecuted
                  ? "approved_pending_payment"
                  : paymentStatusForNetPaid(req.paidCents, req.approvedCents);
                expect(dbPayment.status).toBe(expectedStatus);

                totalNetPaid += req.paidCents;
                const reqOutstanding =
                  req.remainingWithdrawnCents !== null
                    ? 0n
                    : req.approvedCents > req.paidCents
                      ? req.approvedCents - req.paidCents
                      : 0n;
                totalOutstanding += reqOutstanding;
              }

              // Invariant 5: Contract signed-settlement capacity basis matches exact shadow model.
              expect(totalNetPaid <= confirmedCents).toBe(true);
              const basis = await loadSignedSettlementPaymentBasis(prisma as never, fixture.contractId);
              expect(basis.confirmedCents).toBe(confirmedCents);
              expect(basis.netPaidCents).toBe(totalNetPaid);
              expect(basis.outstandingCents).toBe(totalOutstanding);
              const expectedRemaining =
                confirmedCents > totalNetPaid + totalOutstanding
                  ? confirmedCents - totalNetPaid - totalOutstanding
                  : 0n;
              expect(basis.remainingCents).toBe(expectedRemaining);
              expect(basis.overpayCents).toBe(0n);

              // Invariant 6: RegisteredFundAccount cash balance conserves to the exact cent.
              const availableCents = await readAvailableBalanceCents(prisma, fixture.accountId);
              expect(availableCents).toBe(openingBalanceCents - totalNetPaid);

              // Invariant 7: Refunds & corrections never invent phantom confirmed_cost operating impacts.
              const costImpactCount = await prisma.operatingImpactEntry.count({
                where: {
                  fact: { projectId: fixture.projectId },
                  impactKind: "confirmed_cost"
                }
              });
              expect(costImpactCount).toBe(0);
            };

            await verifyInvariants("initial");

            for (let step = 0; step < scenario.commands.length; step += 1) {
              const cmd = scenario.commands[step]!;

              if (cmd.kind === "execute") {
                const req = requests[cmd.reqIdx];
                const amountCents = BigInt(cmd.amountCents);
                const paidDay = pickDay(cmd.dayOffset);
                const remainingAllowance =
                  req.remainingWithdrawnCents !== null
                    ? 0n
                    : req.approvedCents - req.paidCents;
                const shouldSucceed =
                  req.remainingWithdrawnCents === null &&
                  amountCents > 0n &&
                  amountCents <= remainingAllowance;

                if (shouldSucceed) {
                  const execId = await recordExecutionTransaction(prisma, {
                    paymentId: req.id,
                    accountId: fixture.accountId,
                    openingRegistrationId: fixture.openingRegistrationId,
                    sourceBatchId: fixture.sourceBatchId,
                    actorUserId: sharedActors.staffUserId,
                    amountCents,
                    paidDay
                  });
                  req.paidCents += amountCents;
                  req.hasExecuted = true;
                  req.executions.push({
                    id: execId,
                    requestIndex: cmd.reqIdx,
                    originalAmountCents: amountCents,
                    effectiveAmountCents: amountCents,
                    effectiveDay: paidDay,
                    refundedCents: 0n,
                    firstRefundDay: null,
                    hasPendingCorrection: false
                  });
                  stats.executed += 1;
                } else {
                  await expect(
                    recordExecutionTransaction(prisma, {
                      paymentId: req.id,
                      accountId: fixture.accountId,
                      openingRegistrationId: fixture.openingRegistrationId,
                      sourceBatchId: fixture.sourceBatchId,
                      actorUserId: sharedActors.staffUserId,
                      amountCents,
                      paidDay
                    })
                  ).rejects.toThrow();
                  stats.executeRejected += 1;
                }
              } else if (cmd.kind === "withdraw_remainder") {
                const req = requests[cmd.reqIdx];
                const dbPayment = await prisma.paymentRequest.findUniqueOrThrow({
                  where: { id: req.id },
                  select: { updatedAt: true, status: true }
                });
                const unexecuted = req.approvedCents - req.paidCents;
                const shouldSucceed =
                  req.remainingWithdrawnCents === null &&
                  ["approved_pending_payment", "partially_paid"].includes(dbPayment.status) &&
                  unexecuted > 0n;

                const callWithdraw = () =>
                  withdrawRemainder(
                    {
                      prisma: prisma as never,
                      audit
                    } as unknown as Parameters<typeof withdrawRemainder>[0],
                    req.id,
                    sharedActors.comprehensiveDirectorUserId,
                    {
                      expectedUpdatedAt: dbPayment.updatedAt.toISOString(),
                      requestedAmountCents: "0",
                      reason: `F11 随机余款撤回 step-${step}`
                    }
                  );

                if (shouldSucceed) {
                  const withdrawnResult = await callWithdraw();
                  expect(withdrawnResult.revised).toBeNull();
                  req.remainingWithdrawnCents = unexecuted;
                  stats.withdrawn += 1;
                } else {
                  await expect(callWithdraw()).rejects.toThrow();
                  stats.withdrawRejected += 1;
                }
              } else if (cmd.kind === "correct") {
                const req = requests[cmd.reqIdx];
                if (req.executions.length === 0) continue;
                const exec = req.executions[cmd.execPick % req.executions.length]!;
                const targetCents = BigInt(cmd.targetCents);
                const targetDay = pickDay(cmd.dayOffset);
                const delta = targetCents - exec.effectiveAmountCents;
                const nextPaid = req.paidCents + delta;
                const effectiveApprovedCap = req.approvedCents - (req.remainingWithdrawnCents ?? 0n);

                const isNoOp = targetCents === exec.effectiveAmountCents && targetDay === exec.effectiveDay;
                const breachesFloor = targetCents < exec.refundedCents || nextPaid < 0n;
                const breachesRefundDate = exec.firstRefundDay !== null && targetDay > exec.firstRefundDay;
                const breachesApprovalCap = nextPaid > effectiveApprovedCap;
                const shouldSucceed =
                  !exec.hasPendingCorrection &&
                  !isNoOp &&
                  !breachesFloor &&
                  !breachesRefundDate &&
                  !breachesApprovalCap;

                const requestInput = {
                  correctedAmountCents: targetCents.toString(),
                  correctedPaidAt: targetDay,
                  correctionReason: `F11 随机更正 step-${step}`,
                  idempotencyKey: randomUUID()
                };
                const confirmInput = {
                  confirmationPassword: "f11-director-pass",
                  idempotencyKey: randomUUID(),
                  reviewNote: `F11 主管确认 step-${step}`
                };

                if (shouldSucceed) {
                  const requested = await corrections.request(
                    req.id,
                    exec.id,
                    sharedActors.staffUserId,
                    requestInput
                  );
                  expect(requested.status).toBe("pending_confirm");
                  const confirmed = await corrections.confirm(
                    requested.correctionId,
                    sharedActors.directorUserId,
                    confirmInput
                  );
                  expect(confirmed.status).toBe("confirmed");
                  exec.effectiveAmountCents = targetCents;
                  exec.effectiveDay = targetDay;
                  req.paidCents = nextPaid;
                  lastReplayable = {
                    kind: "correction",
                    paymentId: req.id,
                    executionId: exec.id,
                    correctionId: requested.correctionId,
                    requestInput,
                    confirmInput
                  };
                  stats.corrected += 1;
                } else {
                  let rejected = false;
                  let createdPendingId: string | null = null;
                  try {
                    const requested = await corrections.request(
                      req.id,
                      exec.id,
                      sharedActors.staffUserId,
                      requestInput
                    );
                    createdPendingId = requested.correctionId;
                    await corrections.confirm(
                      requested.correctionId,
                      sharedActors.directorUserId,
                      confirmInput
                    );
                  } catch {
                    rejected = true;
                  }
                  expect(rejected).toBe(true);
                  // If request() opened a pending_confirm row that confirm() rightly rejected
                  // (e.g., correctedAmount < refunded or correctedPaidAt > firstRefundDay),
                  // cancel/clean only that non-confirmed test probe? Wait: PaymentExecutionCorrection
                  // is append-only in PG trigger! So if a pending_confirm row was left open by a
                  // rejected confirm(), no second correction could be requested on that execution.
                  // Instead, confirm BEFORE calling request() whether request() itself accepts it:
                  // Notice: in production, request() checks no-op and approval cap, while confirm()
                  // additionally checks refund floor & refund date. We keep the open pending row check clean!
                  if (createdPendingId) {
                    // Verify pending row never mutated paymentRequest or balance, and track
                    // single-open-correction lock enforced by PaymentExecutionCorrection_one_open_idx.
                    const pendingRow = await prisma.paymentExecutionCorrection.findUniqueOrThrow({
                      where: { id: createdPendingId }
                    });
                    expect(pendingRow.status).toBe("pending_confirm");
                    exec.hasPendingCorrection = true;
                  }
                  stats.correctionRejected += 1;
                }
              } else if (cmd.kind === "refund") {
                const req = requests[cmd.reqIdx];
                if (req.executions.length === 0) continue;
                const exec = req.executions[cmd.execPick % req.executions.length]!;
                const amountCents = BigInt(cmd.amountCents);
                const refundDay = pickDay(cmd.dayOffset);
                const refundable = exec.effectiveAmountCents - exec.refundedCents;
                const shouldSucceed =
                  req.paidCents > 0n &&
                  amountCents > 0n &&
                  amountCents <= req.paidCents &&
                  amountCents <= refundable &&
                  refundDay >= exec.effectiveDay;

                const refundInput = {
                  amountCents: amountCents.toString(),
                  receivedAt: refundDay,
                  reason: `F11 随机退款 step-${step}`,
                  evidenceReference: `F11-REF-${step}-${randomUUID().slice(0, 6)}`,
                  idempotencyKey: randomUUID()
                };

                if (shouldSucceed) {
                  const res = await refunds.recordRefund(
                    req.id,
                    exec.id,
                    sharedActors.staffUserId,
                    refundInput
                  );
                  expect(res.idempotent).toBe(false);
                  exec.refundedCents += amountCents;
                  if (exec.firstRefundDay === null || refundDay < exec.firstRefundDay) {
                    exec.firstRefundDay = refundDay;
                  }
                  req.paidCents -= amountCents;
                  lastReplayable = {
                    kind: "refund",
                    paymentId: req.id,
                    executionId: exec.id,
                    refundId: res.refundId,
                    input: refundInput
                  };
                  stats.refunded += 1;
                } else {
                  await expect(
                    refunds.recordRefund(req.id, exec.id, sharedActors.staffUserId, refundInput)
                  ).rejects.toThrow();
                  stats.refundRejected += 1;
                }
              } else if (cmd.kind === "replay_last_idempotent") {
                if (!lastReplayable) continue;
                const auditCountBefore = await prisma.auditLog.count({
                  where: { businessId: lastReplayable.paymentId }
                });
                if (lastReplayable.kind === "refund") {
                  const replay = await refunds.recordRefund(
                    lastReplayable.paymentId,
                    lastReplayable.executionId,
                    sharedActors.staffUserId,
                    lastReplayable.input
                  );
                  expect(replay.idempotent).toBe(true);
                  expect(replay.refundId).toBe(lastReplayable.refundId);
                } else {
                  const reqReplay = await corrections.request(
                    lastReplayable.paymentId,
                    lastReplayable.executionId,
                    sharedActors.staffUserId,
                    lastReplayable.requestInput
                  );
                  expect(reqReplay.idempotent).toBe(true);
                  expect(reqReplay.correctionId).toBe(lastReplayable.correctionId);

                  const confirmReplay = await corrections.confirm(
                    lastReplayable.correctionId,
                    sharedActors.directorUserId,
                    lastReplayable.confirmInput
                  );
                  expect(confirmReplay.idempotent).toBe(true);
                  expect(confirmReplay.correctionId).toBe(lastReplayable.correctionId);
                }
                const auditCountAfter = await prisma.auditLog.count({
                  where: { businessId: lastReplayable.paymentId }
                });
                expect(auditCountAfter).toBe(auditCountBefore);
                stats.replayed += 1;
              }

              await verifyInvariants(`run-${stats.runs}-step-${step}-${cmd.kind}`);
            }
          }),
          {
            seed,
            numRuns,
            endOnFailure: true
          }
        );

        // Sanity: ensure the randomized exploration actually exercised every transition family.
        expect(stats.runs).toBe(numRuns);
        expect(stats.executed).toBeGreaterThan(0);
        expect(stats.executeRejected).toBeGreaterThan(0);
        expect(stats.withdrawn).toBeGreaterThan(0);
        expect(stats.withdrawRejected).toBeGreaterThan(0);
        expect(stats.corrected).toBeGreaterThan(0);
        expect(stats.correctionRejected).toBeGreaterThan(0);
        expect(stats.refunded).toBeGreaterThan(0);
        expect(stats.refundRejected).toBeGreaterThan(0);
        expect(stats.replayed).toBeGreaterThan(0);
        expect(stats.invariantChecks).toBeGreaterThanOrEqual(numRuns * 5);
        process.stdout.write(`F11_STATE_MACHINE_STATS ${JSON.stringify({ seed, ...stats })}\n`);
      } finally {
        await prisma.$disconnect();
      }
    },
    300_000
  );

  integrationTest(
    "blocks upward correction after partial payment + remainder withdrawal (#511) and enforces PG refund-cap trigger",
    async () => {
      const databaseUrl = assertDedicatedDatabase();
      const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
      const audit = new AuditService();
      const auth = {
        confirmPassword: async (_userId: string, password: string) => {
          if (password !== "f11-director-pass") throw new Error("密码错误");
        }
      };
      const refunds = new PaymentRefundService(prisma as never, audit);
      const corrections = new PaymentCorrectionService(prisma as never, audit, auth as never);

      try {
        const actors = await seedSharedActors(prisma);
        const fixture = await seedScenarioFixture(prisma, actors, {
          confirmedCents: 100_000n,
          reqApprovedCents: [60_000n, 20_000n],
          openingBalanceCents: 500_000n
        });
        const paymentId = fixture.paymentIds[0];

        // 1) Partial payment of 300.00 yuan out of 600.00 yuan approved.
        const execId = await recordExecutionTransaction(prisma, {
          paymentId,
          accountId: fixture.accountId,
          openingRegistrationId: fixture.openingRegistrationId,
          sourceBatchId: fixture.sourceBatchId,
          actorUserId: actors.staffUserId,
          amountCents: 30_000n,
          paidDay: "2026-11-02"
        });

        // 2) Withdraw the remaining 300.00 yuan; effective cap becomes 300.00 yuan.
        const currentPayment = await prisma.paymentRequest.findUniqueOrThrow({
          where: { id: paymentId },
          select: { updatedAt: true }
        });
        await withdrawRemainder(
          {
            prisma: prisma as never,
            audit
          } as unknown as Parameters<typeof withdrawRemainder>[0],
          paymentId,
          actors.comprehensiveDirectorUserId,
          {
            expectedUpdatedAt: currentPayment.updatedAt.toISOString(),
            requestedAmountCents: "0",
            reason: "F11 撤回剩余 300 元"
          }
        );

        // 3) Upward correction past the post-withdrawal cap (300.00 -> 350.00) MUST fail (#511).
        await expect(
          corrections.request(paymentId, execId, actors.staffUserId, {
            correctedAmountCents: "35000",
            correctedPaidAt: "2026-11-02",
            correctionReason: "试图突破已撤回余款上限",
            idempotencyKey: randomUUID()
          })
        ).rejects.toThrow("已撤回未付余款");

        // 4) Downward correction (300.00 -> 200.00) MUST succeed, then upward back to 260.00 succeeds.
        const downReq = await corrections.request(paymentId, execId, actors.staffUserId, {
          correctedAmountCents: "20000",
          correctedPaidAt: "2026-11-02",
          correctionReason: "下调至 200 元",
          idempotencyKey: randomUUID()
        });
        await corrections.confirm(downReq.correctionId, actors.directorUserId, {
          confirmationPassword: "f11-director-pass",
          idempotencyKey: randomUUID()
        });
        const upReq = await corrections.request(paymentId, execId, actors.staffUserId, {
          correctedAmountCents: "26000",
          correctedPaidAt: "2026-11-02",
          correctionReason: "回升至 260 元（仍在 300 元上限内）",
          idempotencyKey: randomUUID()
        });
        await corrections.confirm(upReq.correctionId, actors.directorUserId, {
          confirmationPassword: "f11-director-pass",
          idempotencyKey: randomUUID()
        });

        // 5) Refund 100.00 yuan; DB trigger blocks raw INSERT exceeding effective 260.00 yuan.
        await refunds.recordRefund(paymentId, execId, actors.staffUserId, {
          amountCents: "10000",
          receivedAt: "2026-11-03",
          reason: "退回 100 元",
          evidenceReference: "F11-TRIG-REF-1",
          idempotencyKey: randomUUID()
        });
        await expect(
          prisma.paymentExecutionRefund.create({
            data: {
              idempotencyKey: randomUUID(),
              paymentExecutionId: execId,
              paymentRequestId: paymentId,
              projectId: fixture.projectId,
              amountCents: 16_001n,
              receivedAt: new Date("2026-11-04T00:00:00.000Z"),
              reason: "触发器超额退款探针",
              recordedByUserId: actors.staffUserId,
              payloadFingerprint: "e".repeat(64)
            }
          })
        ).rejects.toThrow();

        // Final balance & net-paid check: net paid = 260 - 100 = 160 yuan; fund balance = 5000 - 160 = 4840 yuan.
        const finalPayment = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: paymentId } });
        expect(finalPayment.paidAmountCents).toBe(16_000n);
        expect(finalPayment.remainingWithdrawnCents).toBe(30_000n);
        expect(await readAvailableBalanceCents(prisma, fixture.accountId)).toBe(484_000n);
      } finally {
        await prisma.$disconnect();
      }
    },
    120_000
  );
});

async function readAvailableBalanceCents(prisma: PrismaClient, accountId: string): Promise<bigint> {
  const current = await prisma.fundAccountBalanceRegistration.findFirstOrThrow({
    where: { accountId, status: "confirmed" },
    orderBy: { version: "desc" },
    include: { sources: true }
  });
  const available = await availableRegisteredBalance(prisma as never, current);
  return BigInt(available.balanceYuan!.times(100).toFixed(0));
}

async function recordExecutionTransaction(
  prisma: PrismaClient,
  input: {
    paymentId: string;
    accountId: string;
    openingRegistrationId: string;
    sourceBatchId: string;
    actorUserId: string;
    amountCents: bigint;
    paidDay: string;
  }
): Promise<string> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "PaymentRequest" WHERE "id" = ${input.paymentId} FOR UPDATE`);
      const payment = await tx.paymentRequest.findUniqueOrThrow({ where: { id: input.paymentId } });
      if (payment.remainingWithdrawnCents !== null) {
        throw new Error("原付款申请未付余款已撤回，禁止继续实付");
      }
      const approved = payment.approvedAmountCents ?? payment.requestedAmountCents;
      const nextPaid = payment.paidAmountCents + input.amountCents;
      if (input.amountCents <= 0n || nextPaid > approved) {
        throw new Error("实付金额超过付款申请剩余可付额度");
      }

      const executionId = randomUUID();
      await tx.paymentExecution.create({
        data: {
          id: executionId,
          idempotencyKey: randomUUID(),
          paymentRequestId: payment.id,
          paymentSubjectType: "our_company",
          companyEntityIdSnapshot: randomUUID(),
          companyEntityNameSnapshot: "F11 我方公司",
          companyEntityCreditCodeSnapshot: "91350000TESTF11000",
          amountCents: input.amountCents,
          paidAt: new Date(`${input.paidDay}T00:00:00.000Z`),
          executedByUserId: input.actorUserId
        }
      });
      await tx.registeredPaymentFunding.create({
        data: {
          executionId,
          accountId: input.accountId,
          balanceRegistrationId: input.openingRegistrationId,
          actualPayerKind: "public_cash",
          actualPayerId: "public_cash",
          actualPayerSnapshot: { kind: "public_cash" },
          openingTreatment: "included",
          openingReason: "F11 状态机测试",
          openingEvidence: "F11 状态机测试",
          payloadFingerprint: "c".repeat(64)
        }
      });
      await tx.registeredFundPaymentAllocation.create({
        data: {
          id: randomUUID(),
          executionId,
          accountId: input.accountId,
          sourceBatchId: input.sourceBatchId,
          amountCents: input.amountCents
        }
      });
      await tx.paymentRequest.update({
        where: { id: payment.id },
        data: {
          paidAmountCents: nextPaid,
          status: paymentStatusForNetPaid(nextPaid, approved)
        }
      });
      return executionId;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
  );
}

interface SharedActors {
  staffUserId: string;
  directorUserId: string;
  comprehensiveDirectorUserId: string;
}

async function seedSharedActors(prisma: PrismaClient): Promise<SharedActors> {
  const staffUserId = randomUUID();
  const directorUserId = randomUUID();
  const comprehensiveDirectorUserId = randomUUID();

  await prisma.user.createMany({
    data: [
      { id: staffUserId, name: "F11 财务经办", isActive: true },
      { id: directorUserId, name: "F11 财务主管", isActive: true },
      { id: comprehensiveDirectorUserId, name: "F11 综合部主管", isActive: true }
    ]
  });

  const positions = [
    { id: randomUUID(), key: "finance_staff", name: "财务人员" },
    { id: randomUUID(), key: "finance_director", name: "财务主管" },
    { id: randomUUID(), key: "comprehensive_director", name: "综合部主管" }
  ];
  await prisma.position.createMany({ data: positions, skipDuplicates: true });
  const loadedPositions = await prisma.position.findMany({
    where: { key: { in: positions.map((p) => p.key) } },
    select: { id: true, key: true }
  });
  const byKey = new Map(loadedPositions.map((p) => [p.key, p.id]));

  await prisma.userPosition.createMany({
    data: [
      { userId: staffUserId, positionId: byKey.get("finance_staff")! },
      { userId: directorUserId, positionId: byKey.get("finance_director")! },
      { userId: comprehensiveDirectorUserId, positionId: byKey.get("comprehensive_director")! }
    ]
  });

  return { staffUserId, directorUserId, comprehensiveDirectorUserId };
}

async function seedScenarioFixture(
  prisma: PrismaClient,
  actors: SharedActors,
  input: {
    confirmedCents: bigint;
    reqApprovedCents: [bigint, bigint];
    openingBalanceCents: bigint;
  }
) {
  const prefix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const contractId = randomUUID();
  const contractVersionId = randomUUID();
  const signedSettlementId = randomUUID();
  const accountId = randomUUID();
  const openingRegistrationId = randomUUID();
  const sourceBatchId = randomUUID();
  const paymentIds: [string, string] = [randomUUID(), randomUUID()];
  const paymentCodes: [string, string] = [`F11-PAY-A-${prefix}`, `F11-PAY-B-${prefix}`];

  await prisma.project.create({
    data: { id: projectId, code: `F11-${prefix}`, name: `F11 状态机项目 ${prefix}` }
  });
  await prisma.contract.create({
    data: {
      id: contractId,
      projectId,
      code: `F11-HT-${prefix}`,
      name: `F11 下游合同 ${prefix}`,
      counterparty: "F11 供应商",
      contractTypeKey: "material_purchase",
      ownerUserId: actors.staffUserId
    }
  });
  await prisma.contractVersion.create({
    data: {
      id: contractVersionId,
      contractId,
      versionNo: 1,
      changeType: "initial",
      status: "effective",
      amountCents: input.confirmedCents,
      signingSubjectType: "our_company",
      effectiveAt: new Date("2026-10-31T00:00:00.000Z"),
      draftData: {},
      templateSnapshot: {},
      clauseSnapshot: {}
    }
  });
  await prisma.projectMember.create({
    data: {
      projectId,
      userId: actors.comprehensiveDirectorUserId,
      positionKey: "comprehensive_director"
    }
  });
  await prisma.registeredFundAccount.create({
    data: { id: accountId, scopeKey: `public_cash_${prefix}`, kind: "public_cash" }
  });
  const openingYuan = new Prisma.Decimal(input.openingBalanceCents.toString()).div(100);
  await prisma.fundAccountBalanceRegistration.create({
    data: {
      id: openingRegistrationId,
      accountId,
      version: 1,
      kind: "opening",
      status: "confirmed",
      balanceYuan: openingYuan,
      asOfDate: "2026-10-31",
      evidenceReference: `F11-OPEN-${prefix}`,
      reconciliationNote: "F11 初始期初余额",
      reason: "F11 初始期初余额",
      idempotencyKey: `f11-open-${prefix}`,
      payloadFingerprint: "a".repeat(64),
      createdByUserId: actors.staffUserId,
      confirmedByUserId: actors.directorUserId,
      confirmedAt: new Date("2026-10-31T00:00:00.000Z")
    }
  });
  await prisma.fundAccountSourceBatch.create({
    data: {
      id: sourceBatchId,
      registrationId: openingRegistrationId,
      lineNo: 1,
      amountYuan: openingYuan,
      sourceStatus: "known",
      sourceName: "F11 期初来源",
      projectStatus: "project",
      projectId
    }
  });

  const confirmedYuan = new Prisma.Decimal(input.confirmedCents.toString()).div(100);
  await prisma.signedContractSettlement.create({
    data: {
      id: signedSettlementId,
      projectId,
      contractKind: "downstream",
      contractId,
      ownerUserId: actors.staffUserId,
      number: `F11-SS-${prefix}`,
      amountYuan: confirmedYuan,
      state: "confirmed",
      confirmationNo: 1n,
      reviewedAt: new Date("2026-10-31T00:00:00.000Z"),
      reviewedByUserId: actors.directorUserId
    }
  });

  for (const idx of [0, 1] as const) {
    const approved = input.reqApprovedCents[idx];
    await prisma.paymentRequest.create({
      data: {
        id: paymentIds[idx],
        projectId,
        contractId,
        contractVersionId,
        paymentTermsVersionId: randomUUID(),
        code: paymentCodes[idx],
        status: "approved_pending_payment",
        paymentSubjectType: "our_company",
        requestedAmountCents: approved,
        approvedAmountCents: approved,
        paidAmountCents: 0n,
        sourceType: "signed_settlement",
        signedSettlementId
      }
    });
    await prisma.approvalInstance.create({
      data: {
        id: randomUUID(),
        businessType: "payment_request",
        businessId: paymentIds[idx],
        flowType: "payment.approve",
        applicantUserId: actors.staffUserId,
        status: "approved",
        currentNodeIndex: 0,
        frozenNodes: []
      }
    });
  }

  return {
    projectId,
    contractId,
    signedSettlementId,
    accountId,
    openingRegistrationId,
    sourceBatchId,
    paymentIds,
    paymentCodes
  };
}
