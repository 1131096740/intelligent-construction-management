import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { randomBytes, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { PDFDocument } from "pdf-lib";
import { AppModule } from "../app.module";
import { apiJsonReplacer } from "../api-json-replacer";
import { createApiValidationPipe } from "../validation/api-validation";
import { PrismaService } from "./prisma.service";
import { openSignedSettlementQualification } from "./signed-settlement-qualification.test-support";
import { createTask12Con18DefaultHttp } from "./task12-con18-default-http";
import { hashTask12GeneratedAdmissionPassword } from "./task12-generated-approval-admission";
import { verifyProjectChainSettlements } from "./task426-project-chain-settlement.test-support";
import { verifyProjectChainPayment } from "./task426-project-chain-payment.test-support";
import { projectTask16RegistrationError } from "./task16-registration-error-diagnostic";

type User = { id: string; phone: string };
type Seed = { project: { id: string }; users: ReadonlyArray<User> };
type Actor = "contract_staff" | "comprehensive_director" | "project_manager" | "finance_director" | "contract_director" | "chairman" | "finance_staff";
type Decoded = { id: string; refundId: string; expectedPaymentUpdatedAt: string;
  reviewApprovalContext: { expectedPaymentUpdatedAt: string; expectedApprovalInstanceId: string;
    expectedNodeIndex: number; expectedApprovalUpdatedAt: string } };

const { loadLineASharedContext } = createRequire(__filename)("../../test-support/task426-line-a-shared-context.cjs") as {
  loadLineASharedContext(root: string): (context: object, callback: (data: { runtimeUrl: string; witnesses: Record<string, string> }) => Promise<void>) => Promise<{ fixtureRoleCleared: boolean; secretAndArchiveWritesDenied: boolean; lineAclAfterBusiness: boolean }>;
};

/** Called only after the native same-project contract archive and sealed Task398 role checks. */
export async function runProjectChainCallback(input: {
  owner: PrismaClient; ownerUrl: string; psql: string; runtimeUrl: string; observerUrl: string;
  operatingWriteSecret: string; seed: Seed; passwords: string[]; companyId: string; contractId: string; contractVersionId: string;
}) {
  const { owner, ownerUrl, runtimeUrl, observerUrl, operatingWriteSecret, seed, passwords, companyId, contractId } = input;
  const endpoint = (value: string, role: string) => {
    const url = new URL(value), owner = new URL(ownerUrl);
    if (url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" || url.port !== owner.port ||
      url.pathname !== owner.pathname || url.username !== role || url.searchParams.get("sslmode") !== "require" ||
      url.searchParams.get("sslaccept") !== "strict") throw new Error("PROJECT_CHAIN_RESTRICTED_SESSION_REQUIRED");
  };
  endpoint(runtimeUrl, "jg_task01_runtime"); endpoint(observerUrl, "jg_task01_observer");
  const runtime = new PrismaService({ datasourceUrl: runtimeUrl });
  let queryFailure = "NONE";
  runtime.$use(async (params, next) => {
    try { return await next(params); } catch (error) {
      const detail = projectTask16RegistrationError(error);
      const message = error instanceof Error ? error.message : "";
      const sqlState = /(?:code: |code=)"?(42501|42P01|42703|23503|23514)\b/u.exec(message)?.[1];
      const object = /permission denied for (?:table|relation|function) ["']?([A-Za-z_][A-Za-z_0-9]*)/iu.exec(message)?.[1];
      queryFailure = `${params.model ?? "RAW"}_${params.action}_${detail.serverSqlState ?? sqlState ?? detail.serverPrismaCode ?? detail.serverErrorKind}${object ? `_${object}` : ""}`
        .toUpperCase().replace(/[^A-Z0-9_]/gu, "_");
      throw error;
    }
  });
  const observer = new PrismaClient({ datasources: { db: { url: observerUrl } } });
  const setup = new PrismaService({ datasourceUrl: ownerUrl });
  let financeApp: INestApplication | undefined;
  let signed: Awaited<ReturnType<typeof openSignedSettlementQualification>> | undefined;
  try {
    const [runtimeRole] = await runtime.$queryRaw<Array<{ safe: boolean }>>`
      SELECT session_user = 'jg_task01_runtime' AND current_user = session_user
        AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls OR rolreplication OR rolinherit)
        AND NOT has_schema_privilege(session_user, 'public', 'CREATE') AS safe
      FROM pg_roles WHERE rolname = session_user`;
    const [observerRole] = await observer.$queryRaw<Array<{ safe: boolean }>>`
      SELECT session_user = 'jg_task01_observer' AND current_user = session_user
        AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls OR rolreplication OR rolinherit)
        AND NOT has_any_column_privilege(session_user, 'public."OperatingFact"', 'INSERT,UPDATE,REFERENCES') AS safe
      FROM pg_roles WHERE rolname = session_user`;
    expect(runtimeRole).toEqual({ safe: true });
    expect(observerRole).toEqual({ safe: true });
    const [settlementRead] = await owner.$queryRaw<Array<{ all: boolean; any: boolean }>>`
      SELECT has_table_privilege('jg_task01_runtime', 'public."SignedContractSettlement"', 'SELECT') AS "all",
        has_any_column_privilege('jg_task01_runtime', 'public."SignedContractSettlement"', 'SELECT') AS "any"`;
    expect(settlementRead).toEqual({ all: true, any: true });
    const extraPassword = randomBytes(32).toString("hex");
    const actors: Array<{ role: Actor; user: User; password: string }> = [
      { role: "contract_staff", user: seed.users[0], password: passwords[0] },
      { role: "comprehensive_director", user: seed.users[6], password: passwords[6] },
      { role: "project_manager", user: seed.users[3], password: passwords[3] },
      { role: "finance_director", user: seed.users[4], password: passwords[4] },
      { role: "contract_director", user: seed.users[2], password: passwords[2] }
    ];
    await owner.projectMember.create({ data: { projectId: seed.project.id, userId: seed.users[4].id, positionKey: "finance_director" } });
    for (const role of ["chairman", "finance_staff"] as const) {
      const phone = `chain-${role}-${randomUUID()}`;
      const user = await owner.user.create({ data: { id: randomUUID(), name: `隔离${role}`, phone,
        passwordHash: await hashTask12GeneratedAdmissionPassword(extraPassword), isActive: true, mustChangePassword: false, sessionVersion: 0 } });
      const position = await owner.position.upsert({ where: { key: role }, create: { key: role, name: role }, update: {} });
      await owner.userPosition.create({ data: { userId: user.id, positionId: position.id } });
      actors.push({ role, user: { id: user.id, phone }, password: extraPassword });
    }
    const [secretCheck] = await owner.$queryRaw<Array<{ valid: boolean }>>`SELECT "secretHash" = public.crypt(${operatingWriteSecret}, "secretHash") AS valid FROM "OperatingLedgerWriteSecret" WHERE "id" = 1`;
    expect(secretCheck).toEqual({ valid: true });
    const module = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(PrismaService).useValue(runtime).compile();
    financeApp = module.createNestApplication({ logger: false });
    financeApp.getHttpAdapter().getInstance().set("json replacer", apiJsonReplacer);
    financeApp.useGlobalPipes(createApiValidationPipe());
    await financeApp.listen(0, "127.0.0.1");
    const financeBase = await financeApp.getUrl();
    const financeHttp = createTask12Con18DefaultHttp(financeBase, AbortSignal.timeout(300_000));
    for (const [index, actor] of actors.entries()) {
      expect(await financeHttp.send(index, { path: "/auth/login", method: "POST", json: { phone: actor.user.phone, password: actor.password } })).toMatchObject({ status: 201 });
    }
    for (const role of ["comprehensive_director", "chairman"] as const) {
      const index = actors.findIndex(actor => actor.role === role);
      const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9e0AAAAASUVORK5CYII=", "base64");
      const form = new FormData();
      form.append("file", new Blob([png], { type: "image/png" }), "signature.png");
      expect(await financeHttp.send(index, { path: "/me/signature/canvas", method: "POST", form })).toMatchObject({ status: 201 });
    }
    const actorIndex = (role: Actor) => {
      const index = actors.findIndex(actor => actor.role === role);
      if (index < 0) throw new Error("PROJECT_CHAIN_ACTOR_MISSING");
      return index;
    };
    const financeCall = async (role: Actor, path: string, method: "GET" | "POST" = "GET", json?: Record<string, unknown>) => {
      const result = await financeHttp.send(actorIndex(role), { path, method, ...(json ? { json } : {}) });
      if (result.status === 500) {
        const operation = path.endsWith("/approval") ? "APPROVAL" : path.startsWith("/payment-executions/") ? "EXECUTION" : "OTHER";
        throw new Error(`PROJECT_CHAIN_${operation}_${queryFailure}`);
      }
      return { status: result.status, body: result.body as Decoded };
    };
    const today = new Date().toISOString().slice(0, 10);
    signed = await openSignedSettlementQualification(setup, ownerUrl);
    // The original qualification authenticates on the ordinary application and
    // sends its token to the restricted settlement application.
    const signedHttp = createTask12Con18DefaultHttp(signed.baseUrl, AbortSignal.timeout(300_000),
      (target, options) => fetch(new URL(String(target)).pathname === "/auth/login" ? new URL("/auth/login", financeBase) : target, options));
    for (const role of ["contract_staff", "contract_director"] as const) {
      const index = actorIndex(role), actor = actors[index];
      expect(await signedHttp.send(index, { path: "/auth/login", method: "POST", json: { phone: actor.user.phone, password: actor.password } })).toMatchObject({ status: 201 });
    }
    const signedCall = async (role: "contract_staff" | "contract_director", path: string, method: "GET" | "POST" = "GET", json?: Record<string, unknown>) =>
      signedHttp.send(actorIndex(role), { path, method, ...(json ? { json } : {}) });
    const uploadPdf = async (role: "contract_staff" | "contract_director", path: string) => {
      const pdf = await PDFDocument.create(); pdf.addPage();
      const body = new FormData(); body.append("file", new Blob([Uint8Array.from(await pdf.save())], { type: "application/pdf" }), "settlement.pdf");
      const uploaded = await signedHttp.send(actorIndex(role), { path: `${path}/files`, method: "POST", form: body });
      expect(uploaded.status).toBe(201);
      return (uploaded.body as { id: string }).id;
    };
    const settlement = await verifyProjectChainSettlements({ call: signedCall, uploadPdf, projectId: seed.project.id, contractId });
    await signed.close();
    signed = undefined;
    const withLineA = loadLineASharedContext(resolve(__dirname, "../../../.."));
    let lineCreationQualified = false;
    const withPaymentCreation = async (run: (call: typeof financeCall) => Promise<string>) => {
      const url = new URL(ownerUrl), short = url.pathname.slice("/jg_task01_".length);
      const runId = `${short.slice(0, 8)}-${short.slice(8, 12)}-${short.slice(12, 16)}-${short.slice(16, 20)}-${short.slice(20)}`;
      const workDir = dirname(url.searchParams.get("sslcert")!);
      let paymentId = "";
      const lineReceipt = await withLineA({ ownerUrl, runtimeUrl, database: url.pathname.slice(1), runId, workDir, psql: input.psql,
        sql: async (statement: string) => ({ stdout: execFileSync(input.psql, ["-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-d", url.pathname.slice(1), "-f", "-"],
          { input: statement, encoding: "utf8", env: { PATH: "/usr/bin:/bin", PGHOST: url.hostname, PGPORT: url.port, PGUSER: url.username,
            PGPASSWORD: decodeURIComponent(url.password), PGSSLMODE: "verify-full", PGSSLROOTCERT: url.searchParams.get("sslcert")! } }) })
      }, async ({ runtimeUrl: lineUrl, witnesses }) => {
        const previous = Object.fromEntries(Object.keys(witnesses).map(key => [key, process.env[key]]));
        Object.assign(process.env, witnesses);
        const linePrisma = new PrismaService({ datasourceUrl: lineUrl });
        let lineApp: INestApplication | undefined;
        try {
          const module = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(PrismaService).useValue(linePrisma).compile();
          lineApp = module.createNestApplication({ logger: false });
          lineApp.getHttpAdapter().getInstance().set("json replacer", apiJsonReplacer);
          lineApp.useGlobalPipes(createApiValidationPipe());
          await lineApp.listen(0, "127.0.0.1");
          const lineHttp = createTask12Con18DefaultHttp(await lineApp.getUrl(), AbortSignal.timeout(300_000));
          for (const [index, actor] of actors.entries()) {
            expect(await lineHttp.send(index, { path: "/auth/login", method: "POST", json: { phone: actor.user.phone, password: actor.password } })).toMatchObject({ status: 201 });
          }
          paymentId = await run(async (role, path, method = "GET", json) => {
            const result = await lineHttp.send(actorIndex(role), { path, method, ...(json ? { json } : {}) });
            return { status: result.status, body: result.body as Decoded };
          });
        } finally {
          try { if (lineApp) await lineApp.close(); else await linePrisma.$disconnect(); } finally {
            for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
          }
        }
      });
      expect(lineReceipt).toMatchObject({ fixtureRoleCleared: true, secretAndArchiveWritesDenied: true, lineAclAfterBusiness: true });
      lineCreationQualified = true;
      return paymentId;
    };
    const result = await verifyProjectChainPayment({ call: financeCall, withPaymentCreation, observer, runtimeRead: runtime as unknown as PrismaClient,
      projectId: seed.project.id, contractId, settlementId: settlement.negativeId, positiveSettlementId: settlement.positiveId,
      companyId, passwordFor: role => actors[actorIndex(role)].password, date: today });
    const contractFacts = await owner.operatingFact.findMany({ where: { projectId: seed.project.id, sourceType: "contract_version",
      sourceBusinessId: input.contractVersionId, status: "confirmed" }, select: { sourceBusinessCode: true, amountYuan: true,
        impacts: { where: { impactKind: "contract_commitment_reference" }, select: { id: true } } } });
    expect(contractFacts).toHaveLength(1);
    expect(contractFacts[0].impacts).toHaveLength(1);
    const manifest: { select: Record<string, string[]> } = require("../../../../.github/task12-install-295/contract-finance/issue-ordered/issue426-company-read-acl.json");
    const [projectionFunctions] = await runtime.$queryRaw<Array<{ ready: boolean }>>`SELECT
      has_function_privilege(current_user,'public.jg_read_payment_refund_capacity_v1(text,text)','EXECUTE') AND
      has_function_privilege(current_user,'public.jg_read_payment_projection_corrections_v1(text,text[],timestamptz)','EXECUTE') AND
      has_function_privilege(current_user,'public.jg_find_payment_projection_correction_executions_v1(text,timestamptz,text,integer)','EXECUTE') AS ready`;
    expect(projectionFunctions).toEqual({ready:true});
    const entries = Object.entries(manifest.select).flatMap(([table, columns]) => columns.map(column => ({ table, column })));
    const { withProjectionAcl }: { withProjectionAcl: <T>(options: { owner: PrismaClient; entries: Array<{table:string;column:string}>; run: () => Promise<T>; restored: () => void }) => Promise<T> } =
      require("../../test-support/task426-projection-acl.cjs");
    return await withProjectionAcl({ owner, entries, restored: () => process.stdout.write("TASK426_PROJECTION_ACL_RESTORED\n"), run: async () => {
      const projection = await financeCall("finance_director", `/operating-projections/project/${seed.project.id}?numericProtocolVersion=2`);
    expect(projection.status).toBe(200);
    expect(projection.body).toMatchObject({ scope: { label: "单项目口径", projectCount: 1 },
      operating: { confirmedCostYuan: "100.0000" }, actualFunds: { projectExternalPaidCents: "10000" } });
    const details = await financeCall("finance_director", `/operating-projections/project/${seed.project.id}/details?sourceType=contract_version&numericProtocolVersion=2`);
    expect(details.status).toBe(200);
    expect((details.body as unknown as { items: Array<Record<string, unknown>> }).items)
      .toEqual(expect.arrayContaining([expect.objectContaining({ sourceTypeLabel: "下游合同",
        sourceBusinessCode: contractFacts[0].sourceBusinessCode, amountYuan: contractFacts[0].amountYuan?.toFixed(4) ?? null })]));
      return { ...result, ...settlement, lineCreationQualified, operatingProjectionHttpCovered: true };
    } });
  } finally {
    try { await signed?.close(); } finally {
      try { await financeApp?.close(); } finally {
        try { await observer.$disconnect(); } finally { await setup.$disconnect(); }
      }
    }
  }
}
