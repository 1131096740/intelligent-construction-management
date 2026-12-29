import "reflect-metadata";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { hash } from "bcryptjs";
import { AppModule } from "../app.module";
import { PrismaService } from "./prisma.service";
import { apiJsonReplacer } from "../api-json-replacer";
import { createApiValidationPipe } from "../validation/api-validation";

const enabled = process.env.RUN_POL115_ENTRY_PG16 === "1";
type Actor = { id: string; token: string };
(enabled ? describe : describe.skip)("V6 独立审批真实 HTTP 与 PostgreSQL", () => {
  let app: INestApplication;
  let db: PrismaService;
  let baseUrl: string;
  let projectId: string;
  let staff: Actor;
  let financeDirector: Actor;
  const password = randomUUID();
  const suffix = randomUUID();
  async function request<T = { id: string; status: string }>(actor: Actor, path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<T> {
    const response = await fetch(`${baseUrl}${path}`, { method, headers: { authorization: `Bearer ${actor.token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const value = await response.json();
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${JSON.stringify(value)}`);
    return value as T;
  }
  async function actor(role: string): Promise<Actor> {
    const user = await db.user.create({ data: { name: `验收${role}`, phone: `${role}-${suffix}`, passwordHash: await hash(password, 4), mustChangePassword: false } });
    const position = await db.position.upsert({ where: { key: role }, update: {}, create: { key: role, name: role } });
    await db.userPosition.create({ data: { userId: user.id, positionId: position.id, projectId: ["contract_staff", "finance_staff"].includes(role) ? projectId : null } });
    await db.projectMember.create({ data: { projectId, userId: user.id, positionKey: role } });
    const response = await fetch(`${baseUrl}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone: user.phone, password }) });
    expect(response.status).toBe(201);
    const login = await response.json() as { tokens: { accessToken: string } };
    const result = { id: user.id, token: login.tokens.accessToken };
    const form = new FormData();
    form.append("file", new Blob([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64")], { type: "image/png" }), "合成账号签名.png");
    expect((await fetch(`${baseUrl}/me/signature/canvas`, { method: "POST", headers: { authorization: `Bearer ${result.token}` }, body: form })).status).toBe(201);
    return result;
  }
  beforeAll(async () => {
    const url = new URL(process.env.DATABASE_URL ?? "");
    if (process.env.NODE_ENV === "production" || url.hostname !== "127.0.0.1" || url.pathname !== "/jiangkong_pol115_entry_test") throw new Error("仅限新建本机临时验收数据库");
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication({ logger: false });
    app.getHttpAdapter().getInstance().set("json replacer", apiJsonReplacer);
    app.useGlobalPipes(createApiValidationPipe());
    await app.listen(0, "127.0.0.1"); baseUrl = await app.getUrl(); db = app.get(PrismaService);
    projectId = (await db.project.create({ data: { code: `V6-HIST-${suffix}`, name: "独立审批合成历史项目" } })).id;
    staff = await actor("contract_staff");
    financeDirector = await actor("finance_director");
  }, 60_000);
  afterAll(async () => { if (app) await app.close(); });

  it.each(["project_settlement_exception_quota", "no_invoice_confirmation", "invoice_exception_confirmation"])("历史审批日志 %s 缺冻结签名时禁止下载，也不借用当前签名补造", async businessType => {
    // Imported legacy log fixture, not an active-flow approval: intentionally lacks historical signature evidence.
    const businessId = randomUUID();
    const instance = await db.approvalInstance.create({ data: { businessType, businessId,
      flowType: "legacy_acceptance_fixture", applicantUserId: staff.id, status: "approved", currentNodeIndex: 0,
      frozenNodes: [{ name: "财务主管", mode: "any", roleKeys: ["finance_director"] }] } });
    await db.approvalActionLog.create({ data: { approvalInstanceId: instance.id, action: "approve", actorUserId: financeDirector.id,
      approvedRoleKey: "finance_director", createdAt: new Date("2020-01-01"), metadata: { approverName: "历史财务主管" } } });
    expect(await request(staff, `/approval-forms/${businessType}/${businessId}/capability`)).toMatchObject({ available: false });
    const response = await fetch(`${baseUrl}/approval-forms/${businessType}/${businessId}/download`, {
      method: "POST", headers: { authorization: `Bearer ${staff.token}`, "content-type": "application/json" },
      body: JSON.stringify({ confirmationPassword: password, downloadReason: "历史缺证据拒绝核验" })
    });
    expect(response.status).toBe(400);
    expect(await response.text()).toMatch(/签名|签批|证据/u);
    expect(await db.pdfDocument.count({ where: { businessType, businessId } })).toBe(0);
    const log = await db.approvalActionLog.findFirstOrThrow({ where: { approvalInstanceId: instance.id } });
    expect(log.signatureVersionIdSnapshot).toBeNull();
  });

});
