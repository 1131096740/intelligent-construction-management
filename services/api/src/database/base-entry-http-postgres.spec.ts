import { Prisma, PrismaClient } from "@prisma/client";
import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { resolve } from "node:path";
import * as bcrypt from "bcryptjs";
import { AppModule } from "../app.module";
import { PrismaService } from "./prisma.service";
import { createApiValidationPipe } from "../validation/api-validation";
import { apiJsonReplacer } from "../api-json-replacer";
import { TencentSmsGateway } from "../auth/tencent-sms.gateway";

const describePostgres = process.env.RUN_POL113_HTTP_PG16 === "1" ? describe : describe.skip;

describePostgres("基础资料公开 HTTP / PostgreSQL 16", () => {
  jest.setTimeout(60_000);
  let app: INestApplication;
  let base: string;
  let userId: string;
  let token: string;
  const sessions = new Map<string, unknown>();
  let participatingCompanyId: string;
  const smsInbox = new Map<string, string | null>();
  const password = `Local-${randomUUID()}`;
  const phone = `139${String(Date.now()).slice(-8)}`;

  function configureSyntheticSms() {
    const keys = ["SMS_ENABLED", "SMS_SECRET_ID", "SMS_SECRET_KEY", "SMS_SDK_APP_ID", "SMS_SIGN_NAME", "SMS_TEMPLATE_ID", "SMS_CODE_SECRET"] as const;
    const previous = keys.map(key => [key, process.env[key]] as const);
    for (const key of keys) process.env[key] = key === "SMS_ENABLED" ? "true" : randomUUID();
    return () => {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    };
  }

  async function request(path: string, method = "GET", body?: unknown, accessToken = token) {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { "Content-Type": "application/json", Connection: "close", Authorization: `Bearer ${accessToken}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    return { status: response.status, body: await response.json() };
  }

  beforeAll(async () => {
    const url = new URL(process.env.DATABASE_URL ?? "");
    if (process.env.NODE_ENV === "production" || url.hostname !== "127.0.0.1" || url.pathname !== "/pol113") {
      throw new Error("仅允许本机一次性 pol113 数据库");
    }
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(TencentSmsGateway)
      .useValue({ send: async (recipient: string, code: string) => {
        // Only the network boundary is synthetic; real SMS challenges and verification remain in PostgreSQL.
        if (!smsInbox.has(recipient)) throw new Error("未登记的合成短信接收人");
        smsInbox.set(recipient, code);
      } })
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(createApiValidationPipe());
    app.getHttpAdapter().getInstance().set("json replacer", apiJsonReplacer);
    await app.listen(0, "127.0.0.1");
    base = await app.getUrl();
    // Only synthetic account bootstrap; all behavior under test uses real HTTP.
    const user = await app.get(PrismaService).user.create({ data: {
      name: "资料测试经办人", phone, passwordHash: await bcrypt.hash(password, 4),
      mustChangePassword: false
    } });
    userId = user.id;
    const login = await request("/auth/login", "POST", { phone, password });
    expect(login.status).toBe(201);
    token = login.body.tokens.accessToken;
  });

  afterAll(async () => { await app?.close(); });

  async function actor(role: string, projectId?: string) {
    const prisma = app.get(PrismaService);
    const actorPhone = `137${String(Date.now()).slice(-8)}`;
    const user = await prisma.user.create({ data: {
      name: "合作单位合成岗位", phone: actorPhone,
      passwordHash: await bcrypt.hash(password, 4), mustChangePassword: false
    } });
    const position = await prisma.position.upsert({
      where: { key: role }, create: { key: role, name: "合成岗位" }, update: {}
    });
    await prisma.userPosition.create({ data: { userId: user.id, positionId: position.id, projectId } });
    const login = await request("/auth/login", "POST", { phone: actorPhone, password });
    expect(login.status).toBe(201);
    sessions.set(login.body.tokens.accessToken, login.body);
    return login.body.tokens.accessToken as string;
  }

  async function partyIntent(accessToken: string, name: string, idempotencyKey = randomUUID()) {
    // Public creation protocol's canonical payload: alphabetical keys, no optional credit code.
    const fingerprint = createHash("sha256").update(JSON.stringify({ attachments: [], name, type: "organization" })).digest("hex");
    const probe = await request("/business-entry-definitions/business-party/create/probe", "POST", { idempotencyKey, fingerprint }, accessToken);
    expect(probe.status).toBe(201);
    const query = new URLSearchParams({ operation: "edit", targetEntityType: "business_party", targetCreateTarget: probe.body.createTarget });
    const definition = await request(`/business-entry-definitions/business_party?${query}`, "GET", undefined, accessToken);
    expect(definition.status).toBe(200);
    const submission = await request("/business-entry-definitions/business-party/create/submission-target", "POST", {
      idempotencyKey, fingerprint, probe: probe.body.createTarget
    }, accessToken);
    expect(submission.status).toBe(201);
    return { fingerprint, body: {
      target: submission.body.target, definitionKey: definition.body.key,
      definitionVersion: definition.body.version, idempotencyKey, values: { name }
    } };
  }

  async function seedCompanyEntity(name: string) {
    const prisma = app.get(PrismaService);
    const suffix = randomUUID().replaceAll("-", "");
    const company = await prisma.companyEntity.create({ data: {
      name,
      unifiedSocialCreditCode: `POL113${suffix.slice(0, 12)}`,
      dataStatus: "complete", currentVersionNo: 1, isActive: true
    } });
    await prisma.companyEntityVersion.create({ data: {
      companyEntityId: company.id, versionNo: 1, name: company.name,
      unifiedSocialCreditCode: company.unifiedSocialCreditCode,
      isActive: true, action: "test_master", actorUserId: userId
    } });
    return company;
  }

  async function participatingCompany() {
    if (participatingCompanyId) return participatingCompanyId;
    const company = await seedCompanyEntity("参与主体合成验收公司");
    const contract = await actor("contract_staff");
    const activeCompanies = await request("/company-entities", "GET", undefined, contract);
    expect(activeCompanies.status).toBe(200);
    expect(activeCompanies.body).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: company.id, name: company.name })
    ]));
    participatingCompanyId = company.id;
    return participatingCompanyId;
  }

  it("项目创建能力返回统一定义，原创建事务冻结真实项目目标", async () => {
    const chairman = await actor("chairman");
    const capability = await request("/projects/create-capability", "GET", undefined, chairman);
    expect(capability.status).toBe(200);
    expect(capability.body.definition).toMatchObject({ key: "project_create", entityType: "project", version: 1 });
    const values = { code: `P113-${randomUUID()}`, name: "创建快照合成项目" };
    const created = await request("/projects", "POST", { ...values, definitionVersion: capability.body.definition.version }, chairman);
    expect(created.status).toBe(201);
    expect(created.body.entrySnapshot).toMatchObject({
      sceneKey: "project_create", target: { entityType: "project", entityId: created.body.id },
      revision: 1, values
    });
  });

  it("项目预检无写，空字段过时定义及冻结故障不留下项目审计快照", async () => {
    const chairman = await actor("chairman");
    const prisma = app.get(PrismaService);
    const values = { code: `P113-${randomUUID()}`, name: "创建失败零残留验收" };
    for (const denied of [await actor("super_admin"), await actor("finance_staff")]) {
      expect((await request("/projects/create-validation", "POST", values, denied)).status).toBe(403);
      expect((await request("/projects", "POST", values, denied)).status).toBe(403);
    }
    const counts = async () => ({ projects: await prisma.project.count(), snapshots: await prisma.businessEntrySubmissionSnapshot.count(), audits: await prisma.auditLog.count() });
    const before = await counts();
    expect((await request("/projects/create-validation", "POST", { ...values, definitionVersion: 1 }, chairman)).body.valid).toBe(true);
    expect(await counts()).toEqual(before);
    for (const invalid of [{ ...values, code: "  " }, { ...values, name: "  " }, { ...values, definitionVersion: 999 }]) {
      expect((await request("/projects", "POST", invalid, chairman)).status).toBe(400);
      expect(await counts()).toEqual(before);
    }
    const fault = `pol113_fault_${randomUUID().replaceAll("-", "")}`;
    await prisma.$executeRawUnsafe(`CREATE FUNCTION "${fault}"() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW."sceneKey" = 'project_create' AND NEW."valuesSnapshot"->>'code' = '${values.code}' THEN
          RAISE EXCEPTION 'POL113 synthetic snapshot persistence failure';
        END IF;
        RETURN NEW;
      END $$`);
    try {
      await prisma.$executeRawUnsafe(`CREATE TRIGGER "${fault}" BEFORE INSERT ON "BusinessEntrySubmissionSnapshot" FOR EACH ROW EXECUTE FUNCTION "${fault}"()`);
      expect((await request("/projects", "POST", values, chairman)).status).toBe(500);
      expect((await request("/projects", "GET", undefined, chairman)).body.some((project: { code: string }) => project.code === values.code)).toBe(false);
      expect(await counts()).toEqual(before);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${fault}" ON "BusinessEntrySubmissionSnapshot"`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION "${fault}"()`);
    }
    expect(await prisma.$queryRaw<Array<{ count: bigint }>>`SELECT count(*) AS count FROM pg_trigger WHERE tgname = ${fault}`).toEqual([{ count: 0n }]);
    const saved = await request("/projects", "POST", values, chairman);
    expect(saved.status).toBe(201);
    const history = await request(`/projects/${saved.body.id}/operating-profile`, "GET", undefined, chairman);
    expect(history.body.entrySnapshots).toEqual(expect.arrayContaining([expect.objectContaining({ sceneLabel: "新建项目", values })]));
  });

  it("停止参与按真实参与关系冻结，项目归属来自服务端锁行", async () => {
    const chairman = await actor("chairman");
    const created = await request("/projects", "POST", { code: `P113-${randomUUID()}`, name: "停止参与快照合成项目" }, chairman);
    const projectId = created.body.id as string;
    const master = await actor("comprehensive_director");
    const companyEntityId = await participatingCompany();
    const added = await request(`/projects/${projectId}/participating-companies`, "POST", {
      companyEntityId, effectiveFrom: "2026-01-01", changeReason: "合成停止验收"
    }, master);
    expect(added.status).toBe(201);
    const admin = await actor("super_admin");
    const deniedFinance = await actor("finance_staff", projectId);
    for (const [scene, entityType, entityId, allowed, denied, values] of [
      ["project_create", "project", projectId, chairman, deniedFinance, { code: "测试编号", name: "测试项目" }],
      ["project_participating_company_deactivate", "project_participating_company", added.body.id, master, deniedFinance, { endedOn: "2026-09-17", changeReason: "授权预检" }]
    ] as const) {
      const query = new URLSearchParams({ projectId, operation: "edit", targetEntityType: entityType, targetEntityId: entityId });
      const definitionPath = `/business-entry-definitions/${scene}?${query}`;
      expect((await request(definitionPath, "GET", undefined, allowed)).status).toBe(200);
      for (const actorToken of [denied, admin]) expect((await request(definitionPath, "GET", undefined, actorToken)).status).toBe(403);
      const payload = { target: { entityType, entityId }, definitionVersion: 1, operation: "edit", values };
      const validationPath = `/business-entry-definitions/${scene}/validate?projectId=${projectId}`;
      expect((await request(validationPath, "POST", payload, allowed)).body.valid).toBe(true);
      expect((await request(validationPath, "POST", { ...payload, target: { entityType, entityId: randomUUID() } }, allowed)).status).toBe(400);
      expect((await request(validationPath, "POST", { ...payload, target: { entityType: "company_entity", entityId } }, allowed)).status).toBe(400);
      const frozen = await request(`/business-entry-definitions/${scene}/freeze?projectId=${projectId}`, "POST", payload, allowed);
      expect(frozen.status).toBe(400);
      expect(frozen.body.message).toBe("该场景须通过原领域提交入口在同一事务中冻结");
    }
    const profilePath = `/projects/${projectId}/operating-profile`;
    const profile = await request(profilePath, "GET", undefined, master);
    expect(profile.body.deactivationDefinition).toMatchObject({ key: "project_participating_company_deactivate" });
    const input = { endedOn: "2026-09-17", changeReason: "合成停止完成", definitionVersion: profile.body.deactivationDefinition.version };
    const path = `/projects/${projectId}/participating-companies/${added.body.id}/deactivation`;
    expect((await request(`${path}/validate`, "POST", input, master)).body.valid).toBe(true);
    const stopped = await request(path, "PATCH", input, master);
    expect(stopped.status).toBe(200);
    expect(stopped.body.entrySnapshot).toMatchObject({
      sceneKey: "project_participating_company_deactivate",
      target: { entityType: "project_participating_company", entityId: added.body.id }, revision: 1,
      values: { endedOn: input.endedOn, changeReason: input.changeReason }
    });
    expect((await request(path, "PATCH", input, master)).status).toBe(400);
    const persisted = await request(profilePath, "GET", undefined, master);
    const historyJson = JSON.stringify(persisted.body.entrySnapshots);
    expect(historyJson).not.toContain(added.body.id);
    expect(historyJson).not.toContain(projectId);
    expect(historyJson).not.toContain("definitionSnapshot");
    expect(historyJson).not.toContain("valuesSnapshot");
    expect(historyJson).not.toContain("snapshotId");
    expect(persisted.body.entrySnapshots).toEqual(expect.arrayContaining([
      expect.objectContaining({ sceneLabel: "停止新增业务", companyName: "参与主体合成验收公司",
        values: { endedOn: "2026-09-17", changeReason: "合成停止完成" } })
    ]));
  });

  it("停止参与拒绝错岗位、跨项目、伪归属及过时定义，失败不改变关系或冻结历史", async () => {
    const chairman = await actor("chairman");
    const created = await request("/projects", "POST", { code: `P113-${randomUUID()}`, name: "停止参与负向合成项目" }, chairman);
    const projectId = created.body.id as string;
    const master = await actor("comprehensive_director");
    const added = await request(`/projects/${projectId}/participating-companies`, "POST", {
      companyEntityId: await participatingCompany(), effectiveFrom: "2026-01-01", changeReason: "合成负向验收"
    }, master);
    const path = `/projects/${projectId}/participating-companies/${added.body.id}/deactivation`;
    const input = { endedOn: "2026-09-17", changeReason: "合成负向停止", definitionVersion: 1 };
    for (const denied of [await actor("comprehensive_director", projectId), await actor("super_admin"), await actor("finance_staff")]) {
      expect((await request(`${path}/validate`, "POST", input, denied)).status).toBe(403);
      expect((await request(path, "PATCH", input, denied)).status).toBe(403);
    }
    for (const key of ["projectId", "companyEntityId", "companyEntityVersionId"]) {
      expect((await request(path, "PATCH", { ...input, [key]: randomUUID() }, master)).status).toBe(400);
    }
    expect((await request(path, "PATCH", { ...input, definitionVersion: 999 }, master)).status).toBe(400);
    const other = await request("/projects", "POST", { code: `P113-${randomUUID()}`, name: "跨项目停止验收" }, chairman);
    const otherMaster = await actor("comprehensive_director");
    expect((await request(`/projects/${other.body.id}/participating-companies/${added.body.id}/deactivation`, "PATCH", input, otherMaster)).status).toBe(404);
    const profile = await request(`/projects/${projectId}/operating-profile`, "GET", undefined, master);
    expect(profile.body.participatingCompanies).toEqual(expect.arrayContaining([expect.objectContaining({ id: added.body.id, endedAt: null })]));
    expect(profile.body.entrySnapshots.filter((snapshot: { sceneLabel: string }) => snapshot.sceneLabel === "停止新增业务")).toEqual([]);
  });

  it("停止参与审计故障回滚状态及快照，清理注入后原请求成功", async () => {
    const chairman = await actor("chairman");
    const created = await request("/projects", "POST", { code: `P113-${randomUUID()}`, name: "停止回滚验收" }, chairman);
    const projectId = created.body.id as string;
    const master = await actor("comprehensive_director");
    const added = await request(`/projects/${projectId}/participating-companies`, "POST", {
      companyEntityId: await participatingCompany(), effectiveFrom: "2026-01-01", changeReason: "回滚前原因"
    }, master);
    const path = `/projects/${projectId}/participating-companies/${added.body.id}/deactivation`;
    const profilePath = `/projects/${projectId}/operating-profile`;
    const input = { endedOn: "2026-09-17", changeReason: "回滚后停止", definitionVersion: 1 };
    const prisma = app.get(PrismaService);
    const beforeAudits = await prisma.auditLog.count({ where: { businessId: added.body.id } });
    const beforeProfile = (await request(profilePath, "GET", undefined, master)).body;
    expect((await request(`${path}/validate`, "POST", input, master)).body.valid).toBe(true);
    expect((await request(profilePath, "GET", undefined, master)).body).toEqual(beforeProfile);
    expect(await prisma.auditLog.count({ where: { businessId: added.body.id } })).toBe(beforeAudits);
    const fault = `pol113_fault_${randomUUID().replaceAll("-", "")}`;
    await prisma.$executeRawUnsafe(`CREATE FUNCTION "${fault}"() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action = 'project.participating_company.deactivate' AND NEW."businessId" = '${added.body.id}' THEN
          RAISE EXCEPTION 'POL113 synthetic deactivation audit failure';
        END IF;
        RETURN NEW;
      END $$`);
    try {
      await prisma.$executeRawUnsafe(`CREATE TRIGGER "${fault}" BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION "${fault}"()`);
      expect((await request(path, "PATCH", input, master)).status).toBe(500);
      expect((await request(profilePath, "GET", undefined, master)).body).toEqual(beforeProfile);
      expect(await prisma.businessEntrySubmissionSnapshot.count({ where: { entityId: added.body.id } })).toBe(0);
      expect(await prisma.auditLog.count({ where: { businessId: added.body.id } })).toBe(beforeAudits);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${fault}" ON "AuditLog"`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION "${fault}"()`);
    }
    expect(await prisma.$queryRaw<Array<{ count: bigint }>>`SELECT count(*) AS count FROM pg_trigger WHERE tgname = ${fault}`).toEqual([{ count: 0n }]);
    expect((await request(path, "PATCH", input, master)).status).toBe(200);
    const current = (await request(profilePath, "GET", undefined, master)).body;
    expect(current.participatingCompanies).toEqual(expect.arrayContaining([expect.objectContaining({ id: added.body.id, endedAt: "2026-09-17" })]));
    expect(current.entrySnapshots.filter((snapshot: { sceneLabel: string }) => snapshot.sceneLabel === "停止新增业务")).toHaveLength(1);
  });

  it("当前项目财务可预检并保存同一经营档案字段，其他项目及全局财务不可借用权限", async () => {
    const chairman = await actor("chairman");
    const created = await request("/projects", "POST", { code: `P113-${randomUUID()}`, name: "统一档案合成项目" }, chairman);
    expect(created.status).toBe(201);
    const projectId = created.body.id as string;
    const finance = await actor("finance_staff", projectId);
    const globalFinance = await actor("finance_staff");
    const otherProject = await request("/projects", "POST", { code: `P113-${randomUUID()}`, name: "其他合成项目" }, chairman);
    expect(otherProject.status).toBe(201);
    const otherFinance = await actor("finance_director", otherProject.body.id);
    const target = { entityType: "project", entityId: projectId };
    const query = new URLSearchParams({ projectId, operation: "edit", targetEntityType: "project", targetEntityId: projectId });
    const definition = await request(`/business-entry-definitions/project_operating_profile?${query}`, "GET", undefined, finance);
    expect(definition.status).toBe(200);
    expect(definition.body.fields.map((field: { key: string }) => field.key)).toEqual([
      "operatingLedgerEffectiveDate", "takeoverCompletedDate", "takeoverStatus"
    ]);
    const values = { operatingLedgerEffectiveDate: null, takeoverCompletedDate: null, takeoverStatus: "balance_review" };
    const payload = { definitionVersion: definition.body.version, target, values, operation: "edit" };
    const validationPath = `/business-entry-definitions/project_operating_profile/validate?projectId=${projectId}`;
    const validation = await request(validationPath, "POST", payload, finance);
    expect(validation.status).toBe(201);
    expect(validation.body.valid).toBe(true);
    for (const deniedActor of [globalFinance, otherFinance, chairman]) {
      expect((await request(validationPath, "POST", payload, deniedActor)).status).toBe(403);
      expect((await request(`/projects/${projectId}/operating-profile`, "PATCH", values, deniedActor)).status).toBe(403);
    }
    const invalid = await request(validationPath, "POST", { ...payload, values: { ...values, takeoverStatus: "takeover_completed" } }, finance);
    expect(invalid.body.valid).toBe(false);
    expect((await request(`/projects/${projectId}/operating-profile`, "GET", undefined, finance)).body.takeoverStatus).toBe("preparing");
    const saved = await request(`/projects/${projectId}/operating-profile`, "PATCH", validation.body.values, finance);
    expect(saved.status).toBe(200);
    expect((await request(`/projects/${projectId}/operating-profile`, "GET", undefined, finance)).body).toMatchObject(values);
    if (process.env.RUN_POL113_PROJECT_BROWSER === "1") {
      const prisma = app.get(PrismaService);
      const withdrawalFinance = await actor("finance_staff", projectId);
      const financeSession = sessions.get(withdrawalFinance) as { user: { id: string } };
      const financePosition = await prisma.position.findUniqueOrThrow({ where: { key: "finance_staff" } });
      const retainedProject = await request("/projects", "POST", {
        code: `P113-${randomUUID()}`, name: "撤权不受影响合成项目"
      }, chairman);
      expect(retainedProject.status).toBe(201);
      await prisma.userPosition.create({ data: {
        userId: financeSession.user.id, positionId: financePosition.id, projectId: retainedProject.body.id
      } });
      const callbackSecret = randomUUID();
      const settingsAccounts = new Map<string, { phone: string; newPhone: string; password: string }>();
      const roleFixture = createServer(async (incoming, response) => {
        if (incoming.url === `/${callbackSecret}/revoke` && incoming.method === "POST") {
          await prisma.userPosition.deleteMany({ where: {
            userId: financeSession.user.id, positionId: financePosition.id, projectId
          } });
          response.writeHead(204).end();
          return;
        }
        if (incoming.url === `/${callbackSecret}/restore` && incoming.method === "POST") {
          await prisma.userPosition.upsert({
            where: { userId_positionId_projectId: {
              userId: financeSession.user.id, positionId: financePosition.id, projectId
            } },
            create: { userId: financeSession.user.id, positionId: financePosition.id, projectId },
            update: {}
          });
          response.writeHead(204).end();
          return;
        }
        if (incoming.method === "GET" && incoming.url?.startsWith(`/${callbackSecret}/settings-sms/`)) {
          const account = settingsAccounts.get(incoming.url.split("/").at(-1) ?? "");
          const code = account && smsInbox.get(account.newPhone);
          if (!code) {
            response.writeHead(404).end();
            return;
          }
          response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify({ code }));
          return;
        }
        response.writeHead(404).end();
      });
      await new Promise<void>((resolveListen) => roleFixture.listen(0, "127.0.0.1", resolveListen));
      const fixtureAddress = roleFixture.address();
      if (!fixtureAddress || typeof fixtureAddress === "string") throw new Error("撤权夹具未监听本机端口");
      const participantProjects: Record<string, { id: string; code: string; name: string }> = {};
      const constructionProjects: Record<string, { id: string; code: string; name: string }> = {};
      for (const [index, browser] of ["desktop", "mobile"].entries()) {
        const isolated = await request("/projects", "POST", { code: `PB113-${browser}-${randomUUID()}`, name: `参与停止独立${browser}项目` }, chairman);
        expect(isolated.status).toBe(201);
        participantProjects[browser] = isolated.body;
        const construction = await request("/projects", "POST", { code: `CE113-${browser}-${randomUUID()}`, name: `施工企业独立${browser}项目` }, chairman);
        expect(construction.status).toBe(201);
        constructionProjects[browser] = construction.body;
        // Synthetic role bootstrap only; project and participant facts use original HTTP.
        const session = sessions.get(finance) as { user: { id: string } };
        await prisma.userPosition.create({ data: { userId: session.user.id, positionId: financePosition.id, projectId: isolated.body.id } });
        await prisma.userPosition.create({ data: { userId: session.user.id, positionId: financePosition.id, projectId: construction.body.id } });
        const suffix = `${String(Date.now()).slice(-7)}${index}`;
        const account = { phone: `136${suffix}`, newPhone: `135${suffix}`, password: `Local-${randomUUID()}` };
        // Account bootstrap only; profile mutations and observations use public HTTP.
        await app.get(PrismaService).user.create({ data: {
          name: "本人资料浏览器合成账号", phone: account.phone,
          passwordHash: await bcrypt.hash(account.password, 4), mustChangePassword: false
        } });
        settingsAccounts.set(browser, account);
      }
      await participatingCompany();
      const master = await actor("comprehensive_director");
      const enterpriseIntent = await partyIntent(master, "浏览器施工企业验收");
      expect((await request("/business-parties", "POST", enterpriseIntent.body, master)).status).toBe(201);
      const contractSession = await actor("contract_staff");
      for (const account of settingsAccounts.values()) smsInbox.set(account.newPhone, null);
      const restoreSms = configureSyntheticSms();
      try {
        await new Promise<void>((done, reject) => {
          const browserEnv: NodeJS.ProcessEnv = { ...process.env, POL113_API_URL: base, POL113_PROJECT_ID: projectId, POL113_BROWSER_SESSION: JSON.stringify(sessions.get(finance)), POL113_RENAME_SESSION: JSON.stringify(sessions.get(chairman)), POL113_SETTINGS_ACCOUNTS: JSON.stringify(Object.fromEntries(settingsAccounts)) };
          delete browserEnv.JEST_WORKER_ID;
          browserEnv.POL113_CONTRACT_SESSION = JSON.stringify(sessions.get(contractSession));
          browserEnv.POL113_MASTER_DATA_SESSION = JSON.stringify(sessions.get(master));
          browserEnv.POL113_PARTY_SESSION = JSON.stringify(sessions.get(master));
          browserEnv.POL113_WITHDRAWAL_SESSION = JSON.stringify(sessions.get(withdrawalFinance));
          browserEnv.POL113_ROLE_FIXTURE_URL = `http://127.0.0.1:${fixtureAddress.port}/${callbackSecret}`;
          browserEnv.POL113_RETAINED_PROJECT_ID = retainedProject.body.id;
          browserEnv.POL113_PARTICIPANT_PROJECTS = JSON.stringify(participantProjects);
          browserEnv.POL113_CONSTRUCTION_PROJECTS = JSON.stringify(constructionProjects);
          const child = spawn("pnpm", ["exec", "playwright", "test", "--config", "playwright.pol113-project-real.config.ts"], {
            cwd: resolve(__dirname, "../../../../apps/web-admin"),
            env: browserEnv,
            stdio: "inherit"
          });
          child.on("error", reject);
          child.on("exit", (code) => code === 0 ? done() : reject(new Error("项目档案真实浏览器验证失败")));
        });
      } finally {
        restoreSms();
        for (const account of settingsAccounts.values()) smsInbox.delete(account.newPhone);
        await new Promise<void>((resolveClose, rejectClose) => roleFixture.close((error) => error ? rejectClose(error) : resolveClose()));
      }
    }
  }, 210_000);

  it("项目名称仅公司级综合部主管和董事长可维护，空白名称不写入且有效名称可回读", async () => {
    const chairman = await actor("chairman");
    const project = await request("/projects", "POST", { code: `P113-${randomUUID()}`, name: "重命名前合成项目" }, chairman);
    expect(project.status).toBe(201);
    const projectId = project.body.id as string;
    const query = new URLSearchParams({ projectId, operation: "edit", targetEntityType: "project", targetEntityId: projectId });
    const definition = await request(`/business-entry-definitions/project_rename?${query}`, "GET", undefined, chairman);
    expect(definition.status).toBe(200);
    expect(definition.body.fields.map((field: { key: string }) => field.key)).toEqual(["name"]);
    const target = { entityType: "project", entityId: projectId };
    const payload = { definitionVersion: definition.body.version, target, operation: "edit", values: { name: "  新项目名称  " } };
    const path = `/business-entry-definitions/project_rename/validate?projectId=${projectId}`;
    const master = await actor("comprehensive_director");
    const projectMaster = await actor("comprehensive_director", projectId);
    const scopedManager = await actor("general_manager", projectId);
    const other = await request("/projects", "POST", { code: `P113-${randomUUID()}`, name: "其他重命名项目" }, chairman);
    const otherManager = await actor("general_manager", other.body.id);
    const admin = await actor("super_admin");
    for (const denied of [scopedManager, projectMaster, otherManager, admin]) {
      expect((await request(path, "POST", payload, denied)).status).toBe(403);
      expect((await request(`/projects/${projectId}`, "PATCH", payload.values, denied)).status).toBe(403);
    }
    const invalid = await request(path, "POST", { ...payload, values: { name: "  " } }, chairman);
    expect(invalid.body.valid).toBe(false);
    expect((await request("/projects", "GET", undefined, chairman)).body.find((entry: { id: string }) => entry.id === projectId).name).toBe("重命名前合成项目");
    for (const allowed of [chairman, master]) {
      const valid = await request(path, "POST", payload, allowed);
      expect(valid.status).toBe(201);
      expect(valid.body.valid).toBe(true);
      expect((await request(`/projects/${projectId}`, "PATCH", valid.body.values, allowed)).status).toBe(200);
    }
    expect((await request("/projects", "GET", undefined, chairman)).body.find((entry: { id: string }) => entry.id === projectId).name).toBe("新项目名称");
  });

  it("综合部主管按统一字段绑定施工企业，空白原因零写入且保存沿原事务回读", async () => {
    const chairman = await actor("chairman");
    const project = await request("/projects", "POST", { code: `P113-${randomUUID()}`, name: "施工企业绑定合成项目" }, chairman);
    expect(project.status).toBe(201);
    const projectId = project.body.id as string;
    const master = await actor("comprehensive_director");
    const contract = await actor("chairman");
    const intent = await partyIntent(contract, `施工企业合成${randomUUID()}`);
    const party = await request("/business-parties", "POST", intent.body, contract);
    expect(party.status).toBe(201);
    const options = await request(`/projects/${projectId}/construction-enterprise-options`, "GET", undefined, master);
    expect(options.body.some((entry: { id: string }) => entry.id === party.body.version.id)).toBe(true);
    const target = { entityType: "project", entityId: projectId };
    const query = new URLSearchParams({ projectId, operation: "edit", targetEntityType: "project", targetEntityId: projectId });
    const definition = await request(`/business-entry-definitions/project_construction_enterprise?${query}`, "GET", undefined, master);
    expect(definition.status).toBe(200);
    expect(definition.body.fields.map((field: { key: string }) => field.key)).toEqual(["businessPartyVersionId", "effectiveFrom", "changeReason"]);
    const values = { businessPartyVersionId: party.body.version.id, effectiveFrom: "2026-01-01", changeReason: "首次绑定验收" };
    const payload = { definitionVersion: definition.body.version, target, operation: "edit", values };
    const validatePath = `/business-entry-definitions/project_construction_enterprise/validate?projectId=${projectId}`;
    const globalFinance = await actor("finance_director");
    for (const denied of [await actor("finance_staff", projectId), globalFinance, await actor("general_manager"), await actor("super_admin"), await actor("comprehensive_director", projectId)]) {
      expect((await request(validatePath, "POST", payload, denied)).status).toBe(403);
      expect((await request(`/projects/${projectId}/construction-enterprise`, "POST", values, denied)).status).toBe(403);
    }
    const invalid = await request(validatePath, "POST", { ...payload, values: { ...values, changeReason: " " } }, master);
    expect(invalid.body.valid).toBe(false);
    expect((await request(`/projects/${projectId}/operating-profile`, "GET", undefined, master)).body.constructionEnterprise).toBeNull();
    const valid = await request(validatePath, "POST", payload, master);
    expect(valid.body.valid).toBe(true);
    expect((await request(`/projects/${projectId}/construction-enterprise`, "POST", { ...valid.body.values, effectiveFrom: `${values.effectiveFrom}T00:00:00.000Z` }, master)).status).toBe(201);
    expect((await request(`/projects/${projectId}/operating-profile`, "GET", undefined, master)).body.constructionEnterprise).toMatchObject({ businessPartyVersionId: party.body.version.id, effectiveFrom: "2026-01-01", isLocked: true });
    // Even before a formal fact, repeated or different bindings cannot replace the original.
    const replacementIntent = await partyIntent(chairman, `另一施工企业${randomUUID()}`);
    const replacement = await request("/business-parties", "POST", replacementIntent.body, chairman);
    expect(replacement.status).toBe(201);
    for (const allowed of [chairman, master]) {
      for (const versionId of [party.body.version.id, replacement.body.version.id]) {
        const denied = await request(`/projects/${projectId}/construction-enterprise`, "POST", { ...values, businessPartyVersionId: versionId }, allowed);
        expect(denied.status).toBe(400);
        expect(denied.body.message).toContain("不能更换或重新绑定");
      }
    }
    expect((await request(`/projects/${projectId}/operating-profile`, "GET", undefined, master)).body.constructionEnterprise).toMatchObject({ businessPartyVersionId: party.body.version.id, effectiveFrom: "2026-01-01", isLocked: true });
    const concurrentProject = await request("/projects", "POST", { code: `P113-${randomUUID()}`, name: "并发首次绑定合成项目" }, chairman);
    expect(concurrentProject.status).toBe(201);
    const competing = await Promise.all([
      request(`/projects/${concurrentProject.body.id}/construction-enterprise`, "POST", values, chairman),
      request(`/projects/${concurrentProject.body.id}/construction-enterprise`, "POST", { ...values, businessPartyVersionId: replacement.body.version.id }, master)
    ]);
    expect(competing.map(result => result.status).sort()).toEqual([201, 400]);
    const winner = competing.find(result => result.status === 201)!;
    expect((await request(`/projects/${concurrentProject.body.id}/operating-profile`, "GET", undefined, master)).body.constructionEnterprise.businessPartyVersionId).toBe(winner.body.businessPartyVersionId);
  });

  it("综合部主管通过统一字段加入完整公司，空白原因不新增并按原关系回读", async () => {
    const chairman = await actor("chairman");
    const created = await request("/projects", "POST", { code: `P113-${randomUUID()}`, name: "参与公司合成项目" }, chairman);
    expect(created.status).toBe(201);
    const projectId = created.body.id as string;
    const master = await actor("comprehensive_director");
    const companyEntityId = await participatingCompany();
    const query = new URLSearchParams({ projectId, operation: "edit", targetEntityType: "project", targetEntityId: projectId });
    const definition = await request(`/business-entry-definitions/project_participating_company_add?${query}`, "GET", undefined, master);
    expect(definition.status).toBe(200);
    expect(definition.body.fields.map((field: { key: string }) => field.key)).toEqual(["companyEntityId", "effectiveFrom", "changeReason"]);
    const values = { companyEntityId, effectiveFrom: "2026-01-01", changeReason: "加入项目验收" };
    const payload = { definitionVersion: definition.body.version, target: { entityType: "project", entityId: projectId }, operation: "edit", values };
    const validationPath = `/business-entry-definitions/project_participating_company_add/validate?projectId=${projectId}`;
    const path = `/projects/${projectId}/participating-companies`;
    const globalFinance = await actor("finance_staff");
    for (const denied of [await actor("finance_staff", projectId), globalFinance]) {
      expect((await request(validationPath, "POST", payload, denied)).status).toBe(403);
      expect((await request(path, "POST", values, denied)).status).toBe(403);
    }
    const invalid = await request(validationPath, "POST", { ...payload, values: { ...values, changeReason: " " } }, master);
    expect(invalid.body.valid).toBe(false);
    expect((await request(`/projects/${projectId}/operating-profile`, "GET", undefined, master)).body.participatingCompanies).toEqual([]);
    const valid = await request(validationPath, "POST", payload, master);
    expect(valid.body.valid).toBe(true);
    const added = await request(path, "POST", valid.body.values, master);
    expect(added.status).toBe(201);
    expect((await request(`/projects/${projectId}/operating-profile`, "GET", undefined, master)).body.participatingCompanies).toEqual([
      expect.objectContaining({ id: added.body.id, companyEntityId, effectiveFrom: "2026-01-01", changeReason: "加入项目验收", status: "active" })
    ]);
    expect((await request(path, "POST", valid.body.values, master)).status).toBe(400);
  });

  it("空项目可停用恢复，有业务的项目保留启用，权限和审计一致", async () => {
    const master = await actor("comprehensive_director");
    const chairman = await actor("chairman");
    const created = await request("/projects", "POST", { code: `LIFE-${randomUUID()}`, name: "空项目停用验收" }, master);
    expect(created.status).toBe(201);
    const id = created.body.id;
    const generalManager = await actor("general_manager");
    expect((await request(`/projects/${id}/status`, "POST", { isActive: false }, generalManager)).status).toBe(403);
    const management = await request("/projects/management", "GET", undefined, generalManager);
    expect(management.status).toBe(200);
    expect(management.body).toContainEqual(expect.objectContaining({ id, isActive: true }));
    for (const denied of [await actor("super_admin"), await actor("comprehensive_director", id)]) {
      expect((await request(`/projects/${id}/status`, "POST", { isActive: false }, denied)).status).toBe(403);
      expect((await request("/projects/management", "GET", undefined, denied)).status).toBe(403);
    }
    expect((await request(`/projects/${id}/status`, "POST", { isActive: false }, master)).status).toBe(201);
    expect((await request("/projects", "GET", undefined, master)).body.some((p: { id: string }) => p.id === id)).toBe(false);
    expect((await request("/projects/management", "GET", undefined, chairman)).body)
      .toContainEqual(expect.objectContaining({ id, isActive: false }));
    expect((await request(`/projects/${id}/status`, "POST", { isActive: true }, chairman)).status).toBe(201);
    const prisma = app.get(PrismaService);
    // Existing business at the database boundary, then lifecycle via public HTTP.
    const contract = await prisma.contract.create({ data: { projectId: id, name: "已有合同", counterparty: "合成单位" } });
    expect((await request(`/projects/${id}/status`, "POST", { isActive: false }, master)).status).toBe(409);
    expect(await prisma.project.findUnique({ where: { id } })).toMatchObject({ isActive: true });
    expect(await prisma.contract.findUnique({ where: { id: contract.id } })).toMatchObject({ projectId: id });
    expect(await prisma.auditLog.count({ where: { businessId: id, action: { in: ["project.disable", "project.enable"] } } })).toBe(2);
  });

  it.each(["project-stop-first", "expense-first", "company-stop-first"])("首笔费用与停用真实并发串行：%s", async (order) => {
    const chairman = await actor("chairman");
    const prisma = app.get(PrismaService);
    const project = await request("/projects", "POST", { code: `RACE-${randomUUID()}`, name: "首笔费用并发项目" }, chairman);
    expect(project.status).toBe(201);
    const projectId = project.body.id;
    const employee = await actor("employee", projectId);
    const employeeId = (sessions.get(employee) as { user: { id: string } }).user.id;
    const company = await prisma.companyEntity.create({ data: { name: "并发合成公司", isActive: true, dataStatus: "complete", currentVersionNo: 0 } });
    const companyFirst = order === "company-stop-first";
    const table = companyFirst ? "CompanyEntity" : "Project";
    const id = companyFirst ? company.id : projectId;
    const coordinationUrl = new URL(process.env.DATABASE_URL!);
    coordinationUrl.searchParams.set("connection_limit", "2");
    const coordinator = new PrismaClient({ datasources: { db: { url: coordinationUrl.toString() } } });
    let locked!: () => void;
    let failReady!: (error: unknown) => void;
    let release!: () => void;
    const ready = new Promise<void>((resolve, reject) => { locked = resolve; failReady = reject; });
    const held = new Promise<void>((resolve) => { release = resolve; });
    // Only hold a real DB boundary lock. Both conflicting business writes use HTTP.
    const blocker = coordinator.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM ${Prisma.raw(`"${table}"`)} WHERE "id" = ${id} FOR UPDATE`);
      locked();
      await held;
    });
    void blocker.catch(failReady);
    const waitForWaiters = async (count: number) => {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const rows = await coordinator.$queryRaw<Array<{ count: bigint }>>(Prisma.sql`
          SELECT count(*) FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND query LIKE ${`%"${table}"%`} AND query ILIKE '%FOR UPDATE%'
        `);
        if (Number(rows[0]?.count) >= count) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error("真实并发请求未进入预期行锁等待");
    };
    const stop = () => request(`${companyFirst ? "/company-entities" : "/projects"}/${id}/status`, "POST", { isActive: false }, chairman);
    const create = () => request("/expense-claims", "POST", { claimType: "incidental_expense", incidentalExpenseCategory: "temporary_service", payeeName: "本机合成服务方", projectId, applicantUserId: employeeId, companyEntityId: company.id, reason: "本机合成并发零星费用", requestedAmountCents: "10000" }, employee);
    let first: ReturnType<typeof request> | undefined;
    let second: ReturnType<typeof request> | undefined;
    try {
      await ready;
      first = order === "expense-first" ? create() : stop();
      await waitForWaiters(1);
      second = order === "expense-first" ? stop() : create();
      await waitForWaiters(2);
    } finally {
      release();
      await Promise.allSettled([blocker, first, second].filter((pending) => pending !== undefined));
      await coordinator.$disconnect();
    }
    await blocker;
    const [firstResult, secondResult] = await Promise.all([first!, second!]);
    expect(firstResult.status).toBe(201);
    expect(secondResult.status).toBe(order === "expense-first" ? 409 : 404);
    expect(await prisma.expenseClaim.count({ where: { projectId } })).toBe(order === "expense-first" ? 1 : 0);
    expect((await prisma.project.findUniqueOrThrow({ where: { id: projectId } })).isActive).toBe(order !== "project-stop-first");
  });

  it("有合同引用的公司可停用，阻止新选用并保留历史引用", async () => {
    const chairman = await actor("chairman");
    const { id: companyEntityId, name: companyEntityName } = await seedCompanyEntity("有历史合同的主体");
    const prisma = app.get(PrismaService);
    const project = await request("/projects", "POST", { code: `COREF-${randomUUID()}`, name: "主体引用验收" }, chairman);
    expect(project.status).toBe(201);
    const contract = await prisma.contract.create({ data: {
      projectId: project.body.id, name: "尾款办理合同", counterparty: "合成单位", companyEntityId, companyEntityName
    } });
    const historyPath = `/company-entities/${companyEntityId}/history`;
    const before = await request(historyPath, "GET", undefined, chairman);
    expect(before.status).toBe(200);
    expect(before.body.versions).toEqual([expect.objectContaining({ versionNo: 1, isActive: true })]);
    const selectableBefore = await request("/company-entities", "GET", undefined, chairman);
    expect(selectableBefore.status).toBe(200);
    expect(selectableBefore.body).toContainEqual(expect.objectContaining({ id: companyEntityId }));

    const result = await request(`/company-entities/${companyEntityId}/status`, "POST", { isActive: false }, chairman);
    expect(result.status).toBe(201);
    expect(result.body).toMatchObject({ entity: { id: companyEntityId, isActive: false, currentVersionNo: 2 }, unchanged: false });
    const selectable = await request("/company-entities", "GET", undefined, chairman);
    expect(selectable.status).toBe(200);
    expect(selectable.body).not.toContainEqual(expect.objectContaining({ id: companyEntityId }));
    const after = await request(historyPath, "GET", undefined, chairman);
    expect(after.status).toBe(200);
    expect(after.body.versions).toEqual([
      expect.objectContaining({ versionNo: 2, isActive: false, action: "disable" }),
      ...before.body.versions
    ]);
    expect(await prisma.contract.findUnique({ where: { id: contract.id } })).toEqual(contract);
    expect(await prisma.auditLog.findFirst({ where: { businessId: companyEntityId, action: "company_entity.disable" } }))
      .toMatchObject({ metadata: { versionNo: 2, actorRoleKey: "chairman", hasExistingBusinessReferences: true } });
  });

  it("公司主体仅两类全局岗位可新增修改启停，旧版本和停用档案仍可回读", async () => {
    const chairman = await actor("chairman");
    const master = await actor("comprehensive_director");
    const facts = { name: `我方公司维护验收${randomUUID()}`, unifiedSocialCreditCode: "91350211M000100Y46", registeredAddress: "合成注册地址" };
    for (const denied of [await actor("contract_staff"), await actor("finance_staff"), await actor("general_manager"), await actor("super_admin")]) {
      expect((await request("/company-entities", "POST", facts, denied)).status).toBe(403);
    }
    const capability = await request("/company-entities/management-capability", "GET", undefined, master);
    expect(capability.body.availableActions).toContain("create_company_entity");
    const created = await request("/company-entities", "POST", facts, chairman);
    expect(created.status).toBe(201);
    const id = created.body.entity.id;
    const changed = { ...facts, name: `${facts.name}更名`, expectedVersionNo: 1 };
    expect((await request(`/company-entities/${id}`, "PATCH", changed, master)).status).toBe(200);
    expect((await request(`/company-entities/${id}`, "PATCH", { ...changed, registeredAddress: "过时编辑地址" }, chairman)).status).toBe(409);
    expect((await request(`/company-entities/${id}/history`, "GET", undefined, chairman)).body.entity.registeredAddress).toBe(facts.registeredAddress);
    const before = (await request(`/company-entities/${id}/history`, "GET", undefined, chairman)).body;
    expect(before.versions).toEqual(expect.arrayContaining([expect.objectContaining({ versionNo: 1, name: facts.name })]));
    expect((await request(`/company-entities/${id}/status`, "POST", { isActive: false }, master)).status).toBe(201);
    expect((await request("/company-entities", "GET", undefined, chairman)).body.some((row: { id: string }) => row.id === id)).toBe(false);
    expect((await request("/company-entities/management?status=inactive", "GET", undefined, master)).body)
      .toEqual(expect.arrayContaining([expect.objectContaining({ id, name: changed.name, isActive: false })]));
    const history = (await request(`/company-entities/${id}/history`, "GET", undefined, chairman)).body;
    expect(history.versions.slice(1)).toEqual(before.versions);
    expect((await request(`/company-entities/${id}/status`, "POST", { isActive: true }, chairman)).status).toBe(201);
    expect((await request("/company-entities", "GET", undefined, chairman)).body)
      .toEqual(expect.arrayContaining([expect.objectContaining({ id, isActive: true })]));
    for (const denied of [await actor("contract_director"), await actor("comprehensive_director", randomUUID())]) {
      expect((await request(`/company-entities/${id}`, "PATCH", { ...facts, expectedVersionNo: 4 }, denied)).status).toBe(403);
      expect((await request(`/company-entities/${id}/status`, "POST", { isActive: false }, denied)).status).toBe(403);
    }
  });

  it("合作单位改名和启停保留版本，过时提交和撤权拒绝，审计故障回滚", async () => {
    const master = await actor("comprehensive_director");
    const chairman = await actor("chairman");
    const intent = await partyIntent(master, `合作单位维护验收${randomUUID()}`);
    const created = await request("/business-parties", "POST", intent.body, master);
    expect(created.status).toBe(201);
    const id = created.body.party.id;
    const old = (await request(`/business-parties/${id}`, "GET", undefined, chairman)).body.versions;
    const changed = await request(`/business-parties/${id}/versions`, "POST", {
      name: `${intent.body.values.name}更名`, expectedVersionNo: 1
    }, master);
    expect(changed.status).toBe(201);
    expect(changed.body.versionNo).toBe(2);
    expect((await request(`/business-parties/${id}/versions`, "POST", { name: "过时修改", expectedVersionNo: 1 }, master)).status).toBe(409);
    expect((await request(`/business-parties/${id}`, "GET", undefined, chairman)).body.versions.slice(1)).toEqual(old);
    const path = `/business-parties/${id}/status`;
    expect((await request(path, "POST", { isActive: false }, master)).status).toBe(201);
    const inactive = (await request(`/business-parties/${id}`, "GET", undefined, chairman)).body;
    expect(inactive.party.status).toBe("inactive");
    expect(inactive.versions).toHaveLength(2);
    const prisma = app.get(PrismaService);
    const fault = `pol113_status_${randomUUID().replaceAll("-", "")}`;
    await prisma.$executeRawUnsafe(`CREATE FUNCTION "${fault}"() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action = 'business_party.enable' AND NEW."businessId" = '${id}' THEN
          RAISE EXCEPTION 'POL113 synthetic status audit failure';
        END IF;
        RETURN NEW;
      END $$`);
    try {
      await prisma.$executeRawUnsafe(`CREATE TRIGGER "${fault}" BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION "${fault}"()`);
      expect((await request(path, "POST", { isActive: true }, chairman)).status).toBe(500);
      expect((await request(`/business-parties/${id}`, "GET", undefined, chairman)).body).toEqual(inactive);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${fault}" ON "AuditLog"`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION "${fault}"()`);
    }
    expect((await request(path, "POST", { isActive: true }, chairman)).status).toBe(201);
    const stable = (await request(`/business-parties/${id}`, "GET", undefined, chairman)).body;
    const session = sessions.get(master) as { user: { id: string } };
    // Auth boundary fixture revokes only this synthetic maintainer after capability was issued.
    expect((await request(`/business-parties/${id}/maintenance-capability`, "GET", undefined, master)).status).toBe(200);
    await prisma.userPosition.deleteMany({ where: { userId: session.user.id } });
    expect((await request(path, "POST", { isActive: false }, master)).status).toBe(403);
    expect((await request(`/business-parties/${id}/versions`, "POST", { name: "撤权修改", expectedVersionNo: 2 }, master)).status).toBe(403);
    expect((await request(`/business-parties/${id}`, "GET", undefined, chairman)).body).toEqual(stable);
  });

  it("本人字段定义和服务端预检拒绝原账号规则不接受的手机号", async () => {
    const target = { entityType: "user_self_profile", entityId: userId };
    const query = new URLSearchParams({
      operation: "edit", targetEntityType: target.entityType, targetEntityId: userId
    });
    const definition = await request(`/business-entry-definitions/user_self_profile?${query}`);
    expect(definition.status).toBe(200);
    const validation = await request("/business-entry-definitions/user_self_profile/validate", "POST", {
      definitionVersion: definition.body.version, target,
      values: { name: "资料测试经办人", phone: "123" }, operation: "edit"
    });
    expect(validation.status).toBe(201);
    expect(validation.body).toMatchObject({ valid: false, errors: [
      expect.objectContaining({ fieldKey: "phone" })
    ] });
  });

  it("姓名沿用 Unicode 字符边界，资料保存后原认证接口回读新姓名手机号", async () => {
    const target = { entityType: "user_self_profile", entityId: userId };
    const query = new URLSearchParams({ operation: "edit", targetEntityType: target.entityType, targetEntityId: userId });
    const definition = await request(`/business-entry-definitions/user_self_profile?${query}`);
    const name = "𠮷".repeat(100);
    const newPhone = `138${phone.slice(3)}`;
    for (const [value, valid] of [[name, true], ["𠮷".repeat(101), false], ["  ", false]] as const) {
      const validation = await request("/business-entry-definitions/user_self_profile/validate", "POST", {
        definitionVersion: definition.body.version, target,
        values: { name: value, phone: newPhone }, operation: "edit"
      });
      expect(validation.body.valid).toBe(valid);
    }
    const denied = await request("/auth/profile", "PATCH", { name, phone: newPhone, currentPassword: "wrong-password" });
    expect(denied.status).toBe(400);
    expect((await request("/auth/login", "POST", { phone, password })).body.user.name).toBe("资料测试经办人");
    smsInbox.set(newPhone, null);
    const restoreSms = configureSyntheticSms();
    try {
      const sent = await request("/account-security/phone-change-sms", "POST", { phone: newPhone });
      expect(sent.status).toBe(201);
      const deliveredSmsCode = smsInbox.get(newPhone);
      if (!deliveredSmsCode) throw new Error("合成短信网关未接收验证码");
      const saved = await request("/auth/profile", "PATCH", { name, phone: newPhone, currentPassword: password, code: deliveredSmsCode });
      expect(saved.status).toBe(200);
      expect(saved.body.user).toMatchObject({ id: userId, name, phone: newPhone });
      token = saved.body.tokens.accessToken;
      const newLogin = await request("/auth/login", "POST", { phone: newPhone, password });
      expect(newLogin.status).toBe(201);
      expect(newLogin.body.user).toMatchObject({ id: userId, name, phone: newPhone });
      token = newLogin.body.tokens.accessToken;
      expect((await request("/auth/login", "POST", { phone, password })).status).toBe(401);
    } finally {
      smsInbox.delete(newPhone);
      restoreSms();
    }
  });

  it("综合部主管沿专用创建链成功，重放与并发只返回一个可回读合作单位", async () => {
    const accessToken = await actor("comprehensive_director");
    expect((await request("/business-parties/create-capability", "GET", undefined, accessToken)).status).toBe(200);
    const name = `合作单位并发验收${randomUUID()}`;
    const intent = await partyIntent(accessToken, name);
    const resultPath = `/business-parties/creation-result?${new URLSearchParams({ idempotencyKey: intent.body.idempotencyKey, fingerprint: intent.fingerprint })}`;
    expect((await request(resultPath, "GET", undefined, accessToken)).body).toEqual({ status: "missing" });
    const validation = await request("/business-entry-definitions/business-party/create/validate", "POST", {
      definitionVersion: intent.body.definitionVersion, target: intent.body.target, values: intent.body.values
    }, accessToken);
    expect(validation.body.valid).toBe(true);
    expect((await request(resultPath, "GET", undefined, accessToken)).body).toEqual({ status: "missing" });
    const results = await Promise.all([0, 1].map(() => request("/business-parties", "POST", intent.body, accessToken)));
    expect(results.map((result) => result.status)).toEqual([201, 201]);
    const partyId = results[0].body.party.id;
    expect(results[1].body.party.id).toBe(partyId);
    expect((await request("/business-parties", "POST", intent.body, accessToken)).body.party.id).toBe(partyId);
    expect((await request(resultPath, "GET", undefined, accessToken)).body).toEqual({ status: "completed", partyId });
    const list = await request(`/business-parties?query=${encodeURIComponent(name)}`, "GET", undefined, accessToken);
    expect(list.body).toHaveLength(1);
    expect(list.body[0]).toMatchObject({ id: partyId, name });
  });

  it.each([
    "contract_staff", "general_manager", "engineering_department_director", "finance_staff",
    "finance_director", "budget_director", "material_director", "contract_director", "super_admin"
  ])("%s 无法签发或提交合作单位创建", async (role) => {
    const accessToken = await actor(role);
    const capability = await request("/business-parties/create-capability", "GET", undefined, accessToken);
    expect(capability.status).toBe(200);
    expect(capability.body).toEqual({ canCreate: false, availableActions: [] });
    expect((await request("/business-entry-definitions/business-party/create/probe", "POST", {
      idempotencyKey: randomUUID(), fingerprint: "a".repeat(64)
    }, accessToken)).status).toBe(403);
    expect((await request("/business-parties", "POST", { values: { name: "未授权合成单位" } }, accessToken)).status).toBe(403);
  });

  it("目标过期、定义漂移、不同用户和异指纹均拒绝且没有创建结果", async () => {
    const accessToken = await actor("chairman");
    const other = await actor("comprehensive_director");
    const name = `合作单位拒绝验收${randomUUID()}`;
    const intent = await partyIntent(accessToken, name);
    const resultPath = `/business-parties/creation-result?${new URLSearchParams({ idempotencyKey: intent.body.idempotencyKey, fingerprint: intent.fingerprint })}`;
    expect((await request("/business-parties", "POST", {
      ...intent.body, definitionVersion: intent.body.definitionVersion + 1
    }, accessToken)).status).toBe(400);
    expect((await request("/business-parties", "POST", intent.body, other)).status).toBe(400);
    expect((await request("/business-parties", "POST", {
      ...intent.body, values: { name: `${name}改动` }
    }, accessToken)).status).toBe(400);
    // Time is an external boundary; signed targets and real HTTP/services stay intact.
    const now = Date.now();
    const clock = jest.spyOn(Date, "now").mockReturnValue(now + 301_000);
    try {
      expect((await request("/business-parties", "POST", intent.body, accessToken)).status).toBe(400);
      const expired = await request("/business-entry-definitions/business-party/create/validate", "POST", {
        target: intent.body.target, definitionVersion: intent.body.definitionVersion, values: intent.body.values
      }, accessToken);
      expect(expired.status).toBe(400);
    } finally { clock.mockRestore(); }
    expect((await request(resultPath, "GET", undefined, accessToken)).body).toEqual({ status: "missing" });
    expect((await request(`/business-parties?query=${encodeURIComponent(name)}`, "GET", undefined, accessToken)).body).toEqual([]);
  });

  it("审计持久化故障令创建原子回滚，移除本用例故障后同一请求可成功", async () => {
    const accessToken = await actor("comprehensive_director");
    const name = `合作单位回滚验收${randomUUID()}`;
    const intent = await partyIntent(accessToken, name);
    const resultPath = `/business-parties/creation-result?${new URLSearchParams({ idempotencyKey: intent.body.idempotencyKey, fingerprint: intent.fingerprint })}`;
    const prisma = app.get(PrismaService);
    const fault = `pol113_fault_${randomUUID().replaceAll("-", "")}`;
    // Database system-boundary fault injection, scoped to this synthetic intent.
    // Existing triggers and domain services remain untouched.
    await prisma.$executeRawUnsafe(`CREATE FUNCTION "${fault}"() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action = 'business_party.create' AND NEW.metadata->>'idempotencyKey' = '${intent.body.idempotencyKey}' THEN
          RAISE EXCEPTION 'POL113 synthetic audit persistence failure';
        END IF;
        RETURN NEW;
      END $$`);
    try {
      await prisma.$executeRawUnsafe(`CREATE TRIGGER "${fault}" BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION "${fault}"()`);
      expect((await request("/business-parties", "POST", intent.body, accessToken)).status).toBe(500);
      expect((await request(resultPath, "GET", undefined, accessToken)).body).toEqual({ status: "missing" });
      expect((await request(`/business-parties?query=${encodeURIComponent(name)}`, "GET", undefined, accessToken)).body).toEqual([]);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${fault}" ON "AuditLog"`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION "${fault}"()`);
    }
    const residual = await prisma.$queryRaw<Array<{ count: bigint }>>`SELECT count(*) AS count FROM pg_trigger WHERE tgname = ${fault}`;
    expect(residual[0].count).toBe(0n);
    const saved = await request("/business-parties", "POST", intent.body, accessToken);
    expect(saved.status).toBe(201);
    expect((await request(resultPath, "GET", undefined, accessToken)).body).toEqual({ status: "completed", partyId: saved.body.party.id });
  });
});
