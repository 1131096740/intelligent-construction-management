import { hash } from "bcryptjs";
import { Catch, type ArgumentsHost, type INestApplication } from "@nestjs/common";
import { HttpAdapterHost } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { Prisma, PrismaClient } from "@prisma/client";
import { randomBytes, randomUUID } from "node:crypto";
import { AppModule } from "../app.module";
import { PaymentCorrectionService } from "../payment/payment-correction.service";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { availableRegisteredBalance } from "../payment/registered-payment-funding";
import { apiJsonReplacer } from "../api-json-replacer";
import { createApiValidationPipe } from "../validation/api-validation";
import { buildRegisteredPgFixturePlan } from "./registered-payment-postgres.fixture";
import { PrismaService } from "./prisma.service";
import { projectTask16RegistrationError, Task16RegistrationErrorFilter } from "./task16-registration-error-diagnostic";
import { seedSharedPaymentPredecessors } from "./task16-shared-standard-fixture";
import { fundedCorrectionState, fundedDiagnosticStage, fundedExceptionCategory, fundedTransactionCommand, fundedTransactionStatus, safeFundedDiagnostic, withFundedConfirmationBarrier } from "./issue400-funded-diagnostic";

const run = process.env.RUN_TASK400_FUNDED_CORRECTION === "1" ? it : it.skip;

function dateBefore(days: number) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

run("corrects an actually funded payment and preserves account facts", async () => {
  const runId = process.env.TASK398_RUN_ID ?? "";
  const runtime = new URL(process.env.DATABASE_URL ?? "");
  const setup = new URL(process.env.TASK398_OWNER_URL ?? "");
  if (process.env.NODE_ENV !== "test" || process.env.TASK398_OWNED_280 !== "1" ||
      !/^[a-f0-9]{32}$/u.test(runId) || runtime.username !== "jg_task01_runtime" ||
      setup.username !== "jg_task01_owner" || runtime.port !== setup.port ||
      [runtime, setup].some(url => url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" ||
        url.pathname !== "/jg_task01_" + runId || url.searchParams.get("sslmode") !== "require" ||
        url.searchParams.get("sslaccept") !== "strict")) {
    throw new Error("TASK425_TEXT_FINANCE_ISOLATED_DATABASE_REQUIRED");
  }
  const owner = new PrismaClient({ datasources: { db: { url: setup.href } }, log: [{ emit: "event", level: "query" }] });
  let transactionWindow: Array<"BEGIN" | "COMMIT" | "ROLLBACK"> | undefined;
  owner.$on("query", event => {
    if (!transactionWindow) return;
    const command = fundedTransactionCommand(event.query);
    if (command && transactionWindow.length < 10) transactionWindow.push(command);
  });
  let app: INestApplication | undefined;
  try {
    const [identity] = await owner.$queryRaw<Array<{ count: number; run: string }>>`
      SELECT (SELECT count(*)::int FROM public._prisma_migrations
        WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL) AS count,
        current_setting('jg.task398_run_id', true) AS run
    `;
    const expectedCount = 352;
    expect(identity).toEqual({ count: expectedCount, run: runId });
    const plan = buildRegisteredPgFixturePlan(runId.slice(0, 12), dateBefore(1), dateBefore(2));
    const password = randomBytes(24).toString("hex");
    const passwordHash = await hash(password, 4);
    const actors = await seedSharedPaymentPredecessors(owner, plan, {
      financeHash: passwordHash, keeperHash: passwordHash, directorHash: passwordHash
    }, process.env.FILE_STORAGE_ROOT!, true);
    app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication({ logger: false });
    app.getHttpAdapter().getInstance().set("json replacer", apiJsonReplacer);
    app.useGlobalPipes(createApiValidationPipe());
    let correctionFailure: { kind: string; sqlState?: string } | undefined;
    let transferFailure: { kind: string; code?: string; permission: boolean; resource?: string } | undefined;
    @Catch()
    class CorrectionFailureFilter extends Task16RegistrationErrorFilter {
      override catch(error: unknown, host: ArgumentsHost) {
        const request = host.switchToHttp().getRequest<{ method?: string; path?: string }>();
        if (request.method === "POST" && request.path?.startsWith(`/payment-financial/payments/${plan.ids.payment}/executions/`)) {
          const safe = projectTask16RegistrationError(error);
          const message = error instanceof Error ? error.message : "";
          correctionFailure = { kind: safe.serverErrorKind, ...(/\b42501\b/u.test(message) ? { sqlState: "42501" } : {}) };
        }
        if (request.method === "POST" && request.path === "/fund-account-transfers") {
          const safe = projectTask16RegistrationError(error);
          const message = error instanceof Error ? error.message : "";
          const resource = /permission denied for (?:table|sequence|function) ["\']?([A-Za-z0-9_]+)/iu.exec(message)?.[1];
          transferFailure = { kind: safe.serverErrorKind, code: safe.serverPrismaCode, permission: /\b42501\b|permission denied/iu.test(message), resource };
        }
        super.catch(error, host);
      }
    }
    const registrationErrors = new CorrectionFailureFilter(app.get(HttpAdapterHost));
    app.useGlobalFilters(registrationErrors);
    app.use((request: { method: string; path: string }, response: { sendStatus: (code: number) => void }, next: () => void) => {
      const allowed = new Set(["POST /auth/login", "POST /me/signature/canvas", `POST /payments/${plan.ids.payment}/approval`,
        "POST /fund-accounts/openings", "GET /fund-accounts", `GET /fund-accounts/${encodeURIComponent(`company:${plan.ids.companyA}`)}`,
        "POST /fund-account-transfers", `GET /payment-executions/${plan.ids.payment}/registration-options`,
        `POST /payment-executions/${plan.ids.payment}/registrations`]);
      if (allowed.has(`${request.method} ${request.path}`) ||
          (request.method === "POST" && new RegExp(`^/payment-financial/payments/${plan.ids.payment}/executions/[0-9a-f-]{36}/corrections$`, "u").test(request.path))) next();
      else response.sendStatus(404);
    });
    await app.listen(0, "127.0.0.1");
    const runtimeDb = app.get(PrismaService);
    const [privileges] = await runtimeDb.$queryRaw<Array<{
      role: string; append: boolean; allocationWrite: boolean; executionLockColumns: string[]; executionWriteFence: boolean;
    }>>`
      SELECT session_user::text AS role,
        pg_catalog.has_function_privilege(session_user, 'public.jg_append_text_payment_allocation_v1(text)', 'EXECUTE') AS append,
        pg_catalog.has_any_column_privilege(session_user, 'public."PaymentExecutionAllocation"', 'INSERT,UPDATE') AS "allocationWrite",
        ARRAY(SELECT a.attname::text FROM pg_catalog.pg_attribute a WHERE a.attrelid = 'public."PaymentExecution"'::regclass
          AND a.attnum > 0 AND NOT a.attisdropped
          AND pg_catalog.has_column_privilege(session_user, a.attrelid, a.attname::text, 'UPDATE')
          ORDER BY a.attname) AS "executionLockColumns",
        EXISTS(SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid = 'public."PaymentExecution"'::regclass
          AND t.tgname = 'jg_task16_runtime_voucher_payment_no_update' AND t.tgenabled = 'A'
          AND t.tgfoid = 'public.jg_task16_runtime_reference_read_only()'::regprocedure) AS "executionWriteFence"
    `;
    expect(privileges).toEqual({ role: "jg_task01_runtime", append: true, allocationWrite: false,
      executionLockColumns: ["id"], executionWriteFence: true });
    const [correctionPrivileges] = await runtimeDb.$queryRaw<Array<{ canInsert: boolean; canUpdate: boolean }>>`
      SELECT pg_catalog.has_any_column_privilege(session_user, 'public."PaymentExecutionCorrection"', 'INSERT') AS "canInsert",
             pg_catalog.has_any_column_privilege(session_user, 'public."PaymentExecutionCorrection"', 'UPDATE') AS "canUpdate"
    `;
    expect(correctionPrivileges).toEqual({ canInsert: false, canUpdate: false });
    const origin = await app.getUrl();
    const json = async (path: string, token?: string, input?: object) => {
      const response = await fetch(origin + path, {
        method: input ? "POST" : "GET",
        headers: {
          ...(token ? { authorization: "Bearer " + token } : {}),
          ...(input ? { "content-type": "application/json" } : {})
        },
        ...(input ? { body: JSON.stringify(input) } : {})
      });
      return { status: response.status, body: await response.json() };
    };
    const login = async (phone: string) => {
      const result = await json("/auth/login", undefined, { phone, password });
      expect(result.status).toBe(201);
      return result.body.tokens.accessToken as string;
    };
    const finance = await login(plan.phone);
    const director = await login(actors.directorPhone);
    const keeper = await login(actors.keeperPhone);
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");
    const signature = new FormData();
    signature.append("file", new Blob([png], { type: "image/png" }), "signature.png");
    const signed = await fetch(origin + "/me/signature/canvas", {
      method: "POST", headers: { authorization: "Bearer " + director }, body: signature
    });
    expect(signed.status).toBe(201);
    const payment = await owner.paymentRequest.findUniqueOrThrow({ where: { id: plan.ids.payment } });
    const round = await owner.approvalInstance.findUniqueOrThrow({ where: { id: plan.ids.approvedRound } });
    const approval = await json("/payments/" + payment.id + "/approval", director, {
      decision: "approve", expectedPaymentUpdatedAt: payment.updatedAt.toISOString(),
      expectedApprovalInstanceId: round.id, expectedNodeIndex: 0, expectedApprovalUpdatedAt: round.updatedAt.toISOString()
    });
    expect(approval.status).toBe(201);
    expect(await owner.paymentRequest.findUnique({ where: { id: payment.id } })).toMatchObject({
      approvedAmountCents: 10_000n, status: "approved_pending_payment", paymentTermsStageId: null, settlementId: null
    });

    const scopeKey = "company:" + plan.ids.companyA;
    const opened = await json("/fund-accounts/openings", finance, {
      scopeKey, balanceYuan: "100", asOfDate: plan.openingDate, evidenceReference: "合成资金凭据",
      reconciliationNote: "合成项目来源", reason: "核对同一业务角色的资金状态", idempotencyKey: randomUUID(),
      sources: [{ projectId: plan.ids.project, amountYuan: "100", sourceStatus: "known", sourceName: "合成项目资金", projectStatus: "project" }]
    });
    expect(opened.status).toBe(201);
    const account = await owner.registeredFundAccount.findUniqueOrThrow({ where: { scopeKey } });
    const registrationPath = "/payment-executions/" + payment.id + "/registrations";
    const optionsPath = "/payment-executions/" + payment.id + "/registration-options";
    const body = async (amountCents: string, sourceAmounts: string[]) => {
      const options = await json(optionsPath, finance);
      expect(options.status).toBe(200);
      const current = await owner.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { accountId: account.id, status: "confirmed" }, orderBy: { version: "desc" }, include: { sources: { orderBy: { lineNo: "asc" } } }
      });
      expect(current.sources).toHaveLength(sourceAmounts.length);
      return {
        idempotencyKey: randomUUID(), expectedPaymentUpdatedAt: options.body.expectedPaymentUpdatedAt, amountCents,
        paidAt: plan.paidAt, scopeKey, expectedRegistrationId: current.id, openingTreatment: "not_included",
        openingReason: "付款未含期初", openingEvidence: "合成隔离证据", confirmationPassword: password,
        sourceAllocations: current.sources.map((source, index) => ({ sourceBatchId: source.id, amountCents: sourceAmounts[index] }))
      };
    };
    const initialBody = await body("10000", ["10000"]);
    const registration = await json(registrationPath, finance, initialBody);
    expect(registration.status).toBe(201);
    const executionId = registration.body.id as string;
    expect((await json("/fund-accounts", finance)).body.accounts).toContainEqual(expect.objectContaining({ scopeKey, balanceYuan: "0.0000" }));
    const forbidden = await json(`/payment-financial/payments/${payment.id}/executions/${executionId}/corrections`, finance, {
      correctedAmountCents: "6000", correctedPaidAt: plan.paidAt, correctionReason: "虚构核对", idempotencyKey: randomUUID()
    });
    expect(forbidden.status).toBe(500);
    expect(correctionFailure).toEqual({ kind: "UNKNOWN_REQUEST_ERROR", sqlState: "42501" });
    expect(await owner.paymentExecutionCorrection.count({ where: { paymentExecutionId: executionId } })).toBe(0);
    let captureXid = false;
    let pendingXid: string | undefined;
    let xidProbeFailed = false;
    const probedPrisma = {
      $transaction: <T>(callback: (tx: Prisma.TransactionClient) => Promise<T>, options: { isolationLevel: Prisma.TransactionIsolationLevel }) =>
        owner.$transaction(async tx => {
          const value = await callback(tx);
          // Test-only probe after business work; this adds a query and can affect timing.
          if (captureXid) {
            try {
              const rows = await tx.$queryRaw<Array<{ xid: string }>>`SELECT pg_current_xact_id()::text AS xid`;
              pendingXid = rows[0]?.xid;
              if (!pendingXid) throw new Error("TASK400_XID_PROBE_FAILED");
            } catch {
              xidProbeFailed = true;
              throw new Error("TASK400_XID_PROBE_FAILED");
            }
          }
          return value;
        }, options)
    };
    const corrections = new PaymentCorrectionService(probedPrisma as never, new AuditService(), app.get(AuthService));
    const accountBalance = async () => {
      const response = await json("/fund-accounts", finance);
      return response.body.accounts.find((value: { scopeKey: string }) => value.scopeKey === scopeKey).balanceYuan;
    };
    const correctionIds: string[] = [];
    const confirmationCommands: Array<Array<"BEGIN" | "COMMIT" | "ROLLBACK">> = [];
    const probeXids: string[] = [];
    const probeStatuses: Array<"committed" | "aborted" | "in_progress" | "unknown"> = [];
    let probeDisconnectFailed = false;
    for (const [amount, expectedBalance] of [["6000", "40.0000"], ["8000", "20.0000"]]) {
      const request = await corrections.request(payment.id, executionId, plan.ids.actor, {
        correctedAmountCents: amount, correctedPaidAt: plan.paidAt, correctionReason: "虚构核对", idempotencyKey: randomUUID()
      });
      const key = randomUUID();
      correctionIds.push(request.correctionId);
      const commands: Array<"BEGIN" | "COMMIT" | "ROLLBACK"> = [];
      transactionWindow = commands;
      captureXid = process.env.RUN_TASK400_XID_PROBE === "1";
      pendingXid = undefined;
      xidProbeFailed = false;
      let result: Awaited<ReturnType<PaymentCorrectionService["confirm"]>>;
      try {
        result = await corrections.confirm(request.correctionId, actors.director, { confirmationPassword: password, idempotencyKey: key });
      } catch (error) {
        console.info("TASK400_CONFIRM_TRACE", JSON.stringify({ commands, exception: xidProbeFailed ? "PROBE_ERROR" : fundedExceptionCategory(error), transactionIdRelation: "notObserved" }));
        throw error;
      } finally {
        transactionWindow = undefined;
        captureXid = false;
      }
      const xid = pendingXid;
      if (xid) probeXids.push(xid);
      const probeClient = new PrismaClient({ datasources: { db: { url: setup.href } } });
      try {
        const probe = xid ? await safeFundedDiagnostic(async () => {
          const rows = await probeClient.$queryRaw<Array<{ status: string | null }>>`SELECT pg_xact_status(${xid}::xid8)::text AS status`;
          return fundedTransactionStatus(rows[0]?.status);
        }) : "unknown";
        probeStatuses.push(typeof probe === "string" ? probe : "unknown");
      } finally {
        pendingXid = undefined;
        const disconnected = await safeFundedDiagnostic(async () => { await probeClient.$disconnect(); return true; });
        if (disconnected !== true) probeDisconnectFailed = true;
      }
      confirmationCommands.push(commands);
      expect(result.netPaidCents).toBe(amount);
      const observedBalance = await accountBalance();
      if (observedBalance !== expectedBalance) {
        const diagnostic = await safeFundedDiagnostic(async () => {
          const stage = fundedDiagnosticStage(amount);
          const facts = await owner.$transaction(async tx => {
            await tx.$executeRaw`SET TRANSACTION READ ONLY`;
            const latest = await tx.fundAccountBalanceRegistration.findFirstOrThrow({
              where: { accountId: account.id, status: "confirmed" }, orderBy: { version: "desc" }, include: { sources: true }
            });
            const returned = result.fundRegistrationId ? await tx.fundAccountBalanceRegistration.findUnique({
              where: { id: result.fundRegistrationId }, select: { id: true, accountId: true, status: true, version: true, balanceYuan: true, previousRegistrationId: true }
            }) : null;
            const corrections = await tx.paymentExecutionCorrection.findMany({
              where: { id: { in: correctionIds } }, select: { id: true, status: true, fundRegistrationId: true }
            });
            const first = corrections.find(row => row.id === correctionIds[0]);
            const current = corrections.find(row => row.id === result.correctionId);
            const byRequest = await tx.paymentExecutionCorrection.findUnique({
              where: { id: request.correctionId }, select: { id: true, status: true, paymentExecutionId: true, confirmationKey: true, fundRegistrationId: true }
            });
            const byResult = await tx.paymentExecutionCorrection.findUnique({
              where: { id: result.correctionId }, select: { id: true, status: true, paymentExecutionId: true, confirmationKey: true, fundRegistrationId: true }
            });
            const paid = await tx.paymentRequest.findUniqueOrThrow({ where: { id: payment.id }, select: { paidAmountCents: true } });
            const identity = await tx.$queryRaw<Array<{ database: string; port: number }>>`SELECT current_database() AS database, inet_server_port()::int AS port`;
            const funding = await tx.registeredPaymentFunding.findUnique({ where: { executionId }, select: { accountId: true } });
            const available = await availableRegisteredBalance(tx, latest);
            return {
              latest, returned, funding, available, byRequest, byResult, paid, identity,
              firstConfirmed: first?.status === "confirmed", currentConfirmed: current?.status === "confirmed",
              currentLinksReturned: current?.fundRegistrationId === result.fundRegistrationId,
              previousLinksFirst: Boolean(first?.fundRegistrationId && returned?.previousRegistrationId === first.fundRegistrationId)
            };
          }, { isolationLevel: "RepeatableRead" });
          const { latest, returned, funding, available } = facts;
          const crossClient = new PrismaClient({ datasources: { db: { url: setup.href } } });
          let cross: { state: ReturnType<typeof fundedCorrectionState>; sameIdentity: boolean; returnedExists: boolean };
          try {
            cross = await crossClient.$transaction(async tx => {
              await tx.$executeRaw`SET TRANSACTION READ ONLY`;
              const row = await tx.paymentExecutionCorrection.findUnique({ where: { id: request.correctionId }, select: { status: true } });
              const registration = result.fundRegistrationId ? await tx.fundAccountBalanceRegistration.findUnique({ where: { id: result.fundRegistrationId }, select: { id: true } }) : null;
              const identity = await tx.$queryRaw<Array<{ database: string; port: number }>>`SELECT current_database() AS database, inet_server_port()::int AS port`;
              return { state: fundedCorrectionState(row), returnedExists: Boolean(registration),
                sameIdentity: Boolean(identity[0] && facts.identity[0] && identity[0].database === facts.identity[0].database && identity[0].port === facts.identity[0].port) };
            }, { isolationLevel: "RepeatableRead" });
          } finally {
            await crossClient.$disconnect();
          }
          // Runtime is read after the owner snapshot, not within the same snapshot.
          const runtimeLatest = await runtimeDb.fundAccountBalanceRegistration.findFirstOrThrow({
            where: { accountId: account.id, status: "confirmed" }, orderBy: { version: "desc" }, select: { id: true, version: true }
          });
          return {
            expectedDelta: result.amountDeltaCents === (amount === "8000" ? "2000" : "-4000"),
            registrationPresent: Boolean(result.fundRegistrationId), registrationIsLatest: result.fundRegistrationId === latest.id,
            returnedExists: Boolean(returned), returnedAccountMatches: returned?.accountId === account.id,
            returnedConfirmed: returned?.status === "confirmed", returnedBalanceIsExpected: returned?.balanceYuan?.toFixed(4) === stage.expectedLedger,
            returnedVersionRelation: !returned ? "missing" : returned.version < latest.version ? "older" : returned.version > latest.version ? "newer" : "equal",
            latestIsCorrection: latest.kind === "payment_correction", firstConfirmed: facts.firstConfirmed,
            currentConfirmed: facts.currentConfirmed, currentLinksReturned: facts.currentLinksReturned,
            previousLinksFirst: stage.comparePrevious ? facts.previousLinksFirst : "notApplicable",
            requestAndResultIdsMatch: request.correctionId === result.correctionId,
            requestIdsDistinct: new Set(correctionIds).size === correctionIds.length,
            requestIsReplay: request.idempotent, resultIsReplay: result.idempotent,
            requestState: fundedCorrectionState(facts.byRequest), resultState: fundedCorrectionState(facts.byResult),
            requestConfirmationKeyMatches: facts.byRequest?.confirmationKey === key,
            requestExecutionMatches: facts.byRequest?.paymentExecutionId === executionId,
            paidState: facts.paid.paidAmountCents === 6000n ? "first" : facts.paid.paidAmountCents === 8000n ? "second" : "other",
            crossOwnerState: cross.state, crossOwnerReturnedExists: cross.returnedExists, crossOwnerSameIdentity: cross.sameIdentity,
            confirmationCommands, probeStatuses, probeDisconnectFailed,
            transactionIdRelation: probeXids.length === 2 ? (probeXids[0] === probeXids[1] ? "same" : "different") : "notObserved",
            fundingAccountMatches: funding?.accountId === account.id,
            ownerLedgerIsExpected: latest.balanceYuan?.toFixed(4) === stage.expectedLedger,
            ownerAvailableIsExpected: available.balanceYuan?.toFixed(4) === expectedBalance,
            runtimeMatchesEarlierOwnerSnapshot: runtimeLatest.id === latest.id && runtimeLatest.version === latest.version,
            ownerSourceCount: latest.sources.length,
            unresolvedAllocations: available.pendingAllocations.length
          };
        });
        console.info("TASK400_FUNDED_DIAGNOSTIC", JSON.stringify(diagnostic));
      }
      expect(observedBalance).toBe(expectedBalance);
      expect((await corrections.confirm(request.correctionId, actors.director, { confirmationPassword: password, idempotencyKey: key })).idempotent).toBe(true);
    }
    const rows = await owner.paymentExecutionCorrection.findMany({ where: { id: { in: correctionIds } }, orderBy: { originalAmountCents: "desc" } });
    expect(rows.map(row => row.amountDeltaCents)).toEqual([-4000n, 2000n]);
    expect(rows.every(row => row.fundRegistrationId)).toBe(true);
    const registrations = await owner.fundAccountBalanceRegistration.findMany({ where: { id: { in: rows.map(row => row.fundRegistrationId!) } }, orderBy: { version: "asc" } });
    expect(registrations.map(row => row.balanceYuan?.toFixed(4))).toEqual(["140.0000", "120.0000"]);
    const finalRegistration = await owner.fundAccountBalanceRegistration.findUniqueOrThrow({
      where: { id: registrations[1].id }, include: { sources: { orderBy: { lineNo: "asc" } } }
    });
    expect(finalRegistration.sources.map(source => source.amountYuan.toFixed(4))).toEqual(["100.0000", "20.0000"]);
    const finalAvailable = await availableRegisteredBalance(owner as never, finalRegistration);
    expect(finalAvailable.sources.map(source => source.amountYuan.toFixed(4))).toEqual(["0.0000", "20.0000"]);
    expect(await owner.auditLog.count({ where: { businessId: payment.id, action: "payment.execution.correction.confirm" } })).toBe(2);
    expect((await owner.paymentExecution.findUniqueOrThrow({ where: { id: executionId } })).amountCents).toBe(10000n);
    expect(await owner.registeredPaymentFunding.count({ where: { executionId } })).toBe(1);
    const pending = await corrections.request(payment.id, executionId, plan.ids.actor, {
      correctedAmountCents: "7000", correctedPaidAt: plan.paidAt, correctionReason: "合成并发确认", idempotencyKey: randomUUID()
    });
    const clients = [0, 1].map(() => new PrismaClient({ datasources: { db: { url: setup.href } } }));
    let arrivals = 0;
    let arrivalsAtRelease = 0;
    let barrierTimedOut = false;
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const timeout = setTimeout(() => { barrierTimedOut = true; arrivalsAtRelease = arrivals; release(); }, 5000);
    const onLock = async () => {
      arrivals++;
      if (arrivals === 2 && !barrierTimedOut) { arrivalsAtRelease = arrivals; release(); }
      await barrier;
    };
    const key = randomUUID();
    try {
      const results = await Promise.allSettled(clients.map(client => {
        const connection = {
          $transaction: <T>(callback: (tx: Prisma.TransactionClient) => Promise<T>, options: { isolationLevel: Prisma.TransactionIsolationLevel }) =>
            client.$transaction(tx => callback(withFundedConfirmationBarrier(tx, onLock)), options)
        };
        return new PaymentCorrectionService(connection as never, new AuditService(), app!.get(AuthService)).confirm(pending.correctionId, actors.director, {
          confirmationPassword: password, idempotencyKey: key
        });
      }));
      expect(arrivals).toBe(2);
      expect({ barrierTimedOut, arrivalsAtRelease }).toEqual({ barrierTimedOut: false, arrivalsAtRelease: 2 });
      expect(results.filter(result => result.status === "fulfilled").length).toBeGreaterThanOrEqual(1);
      expect((await corrections.confirm(pending.correctionId, actors.director, { confirmationPassword: password, idempotencyKey: key })).idempotent).toBe(true);
      expect(await accountBalance()).toBe("30.0000");
      expect(await owner.auditLog.count({ where: { businessId: payment.id, action: "payment.execution.correction.confirm" } })).toBe(3);
      expect(await owner.fundAccountBalanceRegistration.count({ where: { accountId: account.id, kind: "payment_correction" } })).toBe(3);
    } finally {
      clearTimeout(timeout);
      await Promise.all(clients.map(client => client.$disconnect()));
    }
    const cashOpening = await json("/fund-accounts/openings", keeper, {
      scopeKey: "public_cash", balanceYuan: "100", asOfDate: plan.openingDate, evidenceReference: "合成现金凭据",
      reconciliationNote: "合成项目来源", reason: "核对合成账户", idempotencyKey: randomUUID(),
      sources: [{ projectId: plan.ids.project, amountYuan: "100", sourceStatus: "known", sourceName: "合成项目资金", projectStatus: "project" }]
    });
    expect(cashOpening.status).toBe(201);
    const available = await json(`/fund-accounts/${encodeURIComponent(scopeKey)}`, finance);
    expect(available.status).toBe(200);
    const source = available.body.sources.find((value: { amountYuan: string }) => Number(value.amountYuan) >= 15);
    expect(source).toBeDefined();
    const transfer = await json("/fund-account-transfers", finance, {
      sourceScopeKey: scopeKey, destinationScopeKey: "public_cash", expectedRegistrationId: available.body.currentRegistrationId,
      transferredOn: plan.paidAt.slice(0, 10), idempotencyKey: randomUUID(), evidenceReference: "虚构资金占用",
      lines: [{ sourceBatchId: source.id, amountYuan: "15" }]
    });
    expect({ status: transfer.status, failure: transferFailure }).toEqual({ status: 201, failure: undefined });
    const insufficient = await corrections.request(payment.id, executionId, plan.ids.actor, {
      correctedAmountCents: "10000", correctedPaidAt: plan.paidAt, correctionReason: "合成余额不足", idempotencyKey: randomUUID()
    });
    const observe = async () => ({
      payment: await owner.paymentRequest.findUniqueOrThrow({ where: { id: payment.id }, select: { paidAmountCents: true, status: true } }),
      registrations: await owner.fundAccountBalanceRegistration.count({ where: { accountId: account.id } }),
      sources: await owner.fundAccountSourceBatch.count({ where: { registration: { accountId: account.id } } }),
      audits: await owner.auditLog.count({ where: { businessId: payment.id, action: "payment.execution.correction.confirm" } }),
      pending: await owner.paymentExecutionCorrection.findUniqueOrThrow({ where: { id: insufficient.correctionId }, select: { status: true, fundRegistrationId: true } })
    });
    const before = await observe();
    await expect(corrections.confirm(insufficient.correctionId, actors.director, { confirmationPassword: password, idempotencyKey: randomUUID() }))
      .rejects.toThrow("资金账户可用余额不足");
    expect(await observe()).toEqual(before);
  } finally {
    await app?.close();
    await owner.$disconnect();
  }
}, 120_000);
