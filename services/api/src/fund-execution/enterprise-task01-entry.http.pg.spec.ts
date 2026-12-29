import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";

import { AppModule } from "../app.module";
import { apiJsonReplacer } from "../api-json-replacer";
import { PrismaService } from "../database/prisma.service";
import {
  loadTask01EntryContext,
  task01ConnectionIdentity,
  verifyTask01Connection,
  type Task01EntryContext
} from "../database/enterprise-task01-entry.test-support";
import { createApiValidationPipe } from "../validation/api-validation";

// PREPARED / NOT EXECUTED: the controlled resource run awaits separate authorisation.
// Restricted-connection HTTP/PG tracer after PR-S11 retirement of /fund-executions/*.
const enabled = process.env.RUN_ENTERPRISE_TASK01_ENTRY_PG16 === "1";
type CompanyEntityRow = {
  id: string;
  name: string;
  unifiedSocialCreditCode: string;
  dataStatus: string;
};

describe("任务01受限连接的公开入口", () => {
  let app: INestApplication | undefined;
  let observer: PrismaClient | undefined;
  let runtime: PrismaService;
  let context: Task01EntryContext;
  let baseUrl: string;
  let token: string;
  let httpMetadataFile: string | undefined;
  let apiPort: number | undefined;

  beforeAll(async () => {
    if (!enabled) return;
    context = loadTask01EntryContext();
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication({ logger: false });
    app.getHttpAdapter().getInstance().set("json replacer", apiJsonReplacer);
    app.useGlobalPipes(createApiValidationPipe());
    runtime = app.get(PrismaService);
    observer = new PrismaClient({
      datasources: { db: { url: process.env.JG_TASK01_OBSERVER_DATABASE_URL } }
    });
    await observer.$connect();
    await app.init();
    await verifyTask01Connection(runtime, context, "jg_task01_runtime");
    await verifyTask01Connection(observer, context, "jg_task01_observer");
    await app.listen(0, "127.0.0.1");
    baseUrl = await app.getUrl();
    apiPort = Number(new URL(baseUrl).port);
    httpMetadataFile = process.env.JG_TASK01_HTTP_METADATA_FILE!;
    writeFileSync(httpMetadataFile, JSON.stringify({ apiPort, closed: false }), { flag: "wx", mode: 0o600 });
    const login = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(context.actor),
      signal: AbortSignal.timeout(10_000)
    });
    if (login.status !== 201) throw new Error("任务01合成账号登录未成功");
    const session = await login.json() as { tokens?: { accessToken?: string } };
    if (!session.tokens?.accessToken) throw new Error("任务01登录会话不完整");
    token = session.tokens.accessToken;
  }, 45_000);

  afterAll(async () => {
    const closed = await Promise.allSettled([app?.close(), observer?.$disconnect()]);
    const succeeded = closed.every(result => result.status === "fulfilled");
    if (httpMetadataFile) writeFileSync(httpMetadataFile, JSON.stringify({ apiPort, closed: succeeded }), { mode: 0o600 });
    if (!succeeded) throw new Error("任务01运行连接或HTTP关闭未完成");
  });

  async function rawRequest(path: string, method = "GET", body?: unknown) {
    return fetch(`${baseUrl}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(10_000)
    });
  }

  async function request<T>(path: string, method = "GET", body?: unknown): Promise<T> {
    const response = await rawRequest(path, method, body);
    if (!response.ok) throw new Error("任务01公开接口未成功");
    return response.json() as Promise<T>;
  }

  (enabled ? it : it.skip)("受限连接下现役主体回读一致且已下线资金案件入口返回404，独立只读观察保持零写入", async () => {
    const initialRuntime = await task01ConnectionIdentity(runtime);
    const companies = await request<CompanyEntityRow[]>("/company-entities");
    expect(companies).toEqual([
      expect.objectContaining({
        name: "任务01合成公司",
        unifiedSocialCreditCode: "91310000TASK01001",
        dataStatus: "complete"
      })
    ]);
    const retiredOptions = await rawRequest("/fund-executions/observation-options");
    expect(retiredOptions.status).toBe(404);
    const retiredCreate = await rawRequest("/fund-executions/cases", "POST", {
      observationSelectionRef: "retired",
      reason: "任务01已下线入口确认",
      idempotencyKey: randomUUID()
    });
    expect(retiredCreate.status).toBe(404);

    if (!observer) throw new Error("任务01独立观察连接未建立");
    const rows = await observer.$queryRaw<Array<{ executionFacts: number; bankClaims: number; cases: number; receipts: number; snapshots: number }>>`
      SELECT
        (SELECT count(*)::integer FROM public."FundExecution") AS "executionFacts",
        (SELECT count(*)::integer FROM public."BankTransactionClaim") AS "bankClaims",
        (SELECT count(*)::integer FROM public."FundExecutionCase") AS cases,
        (SELECT count(*)::integer FROM public."FundExecutionCommandReceipt") AS receipts,
        (SELECT count(*)::integer FROM public."FundExecutionEntrySnapshot") AS snapshots`;
    expect(rows).toEqual([{ executionFacts: 0, bankClaims: 0, cases: 0, receipts: 0, snapshots: 0 }]);
    await verifyTask01Connection(runtime, context, "jg_task01_runtime");
    expect((await task01ConnectionIdentity(runtime)).backendPid).toBe(initialRuntime.backendPid);
    await runtime.$disconnect();
    await runtime.$connect();
    await verifyTask01Connection(runtime, context, "jg_task01_runtime");
    expect(await request<CompanyEntityRow[]>("/company-entities")).toEqual(companies);
  }, 60_000);
});
