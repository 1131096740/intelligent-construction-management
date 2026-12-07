import { ApprovalSmsService } from "../approval/approval-sms.service";
import { ApprovalTransitionNotificationService } from "../approval/approval-transition-notification.service";
import { isOwnedIssue430NativeDatabase, issue430EligibleRoleUsers, issue430FundDelegates, issue430SmsProbe, verifyIssue430CorrectionDelivery } from "../approval/issue430-notification.test-support";
import { verifyApprovedPdf } from "../database/approval-pdf-acceptance.test-support";
import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { hash } from "bcryptjs";
import { AppModule } from "../app.module";
import { PrismaService } from "../database/prisma.service";
import { apiJsonReplacer } from "../api-json-replacer";
import { createApiValidationPipe } from "../validation/api-validation";
import { VerifiedBankTransactionObservationService } from "./verified-bank-transaction-observation.service";

const enabled = process.env.RUN_POL115_ENTRY_PG16 === "1";
const verifySms = process.env.RUN_ISSUE430_SMS === "1";
type CaseBody = { caseId: string; approvalInstanceId: string; revision: number; status: string; entrySnapshots: Array<{ definitionVersion: number; valuesSnapshot: Record<string, unknown> }> };

describe("资金办理统一录入真实 HTTP 与 PostgreSQL 16", () => {
  let app: INestApplication;
  const smsProbe = issue430SmsProbe();
  let smsApplicant: { id: string; phone: string | null };
  let smsReviewerId: string;
  let smsSecondReviewerId: string;
  let baseUrl: string;
  let token: string;
  let reviewerToken: string;
  let deputyGeneralManagerToken: string;
  let generalManagerToken: string;
  let accountPassword: string;
  let browserSession: unknown;
  beforeAll(async () => {
    if (!enabled) return;
    const url = new URL(process.env.DATABASE_URL ?? "");
    if (process.env.NODE_ENV === "production" || url.hostname !== "127.0.0.1" || (url.pathname !== "/jiangkong_pol115_entry_test" && !isOwnedIssue430NativeDatabase(url))) throw new Error("仅允许本票本机专用数据库");
    const secret = randomUUID();
    process.env.OPERATING_LEDGER_DB_WRITE_SECRET = secret;
    const builder = Test.createTestingModule({ imports: [AppModule] });
    if (verifySms) builder.overrideProvider(ApprovalSmsService).useValue(smsProbe.sms);
    const module = await builder.compile();
    app = module.createNestApplication({ logger: false });
    app.getHttpAdapter().getInstance().set("json replacer", apiJsonReplacer);
    app.useGlobalPipes(createApiValidationPipe());
    await app.listen(0, "127.0.0.1");
    baseUrl = await app.getUrl();
    const db = app.get(PrismaService);
    const suffix = randomUUID();
    const password = randomUUID();
    accountPassword = password;
    const actor = await db.user.create({ data: { name: "资金填写人", phone: suffix, passwordHash: await hash(password, 4), mustChangePassword: false } });
    smsApplicant = actor;
    const reviewer = await db.user.create({ data: { name: "核验人", phone: `reviewer-${suffix}`, passwordHash: await hash(password, 4), mustChangePassword: false } });
    smsReviewerId = reviewer.id;
    const role = await db.position.upsert({ where: { key: "finance_staff" }, create: { key: "finance_staff", name: "财务人员" }, update: {} });
    await db.userPosition.create({ data: { userId: actor.id, positionId: role.id } });
    const reviewerRole = await db.position.upsert({ where: { key: "finance_director" }, create: { key: "finance_director", name: "财务主管" }, update: {} });
    await db.userPosition.create({ data: { userId: reviewer.id, positionId: reviewerRole.id } });
    if (verifySms) {
      const secondReviewer = await db.user.create({ data: { name: "第二核验人", phone: `reviewer2-${suffix}` } });
      smsSecondReviewerId = secondReviewer.id;
      await db.userPosition.create({ data: { userId: secondReviewer.id, positionId: reviewerRole.id } });
    }
    // Synthetic external master data and trusted bank evidence; no confirmed business fact is seeded.
    const company = await db.companyEntity.create({ data: { name: "资金合成公司", unifiedSocialCreditCode: "91310000POL115001", dataStatus: "complete", currentVersionNo: 1 } });
    const companyVersion = await db.companyEntityVersion.create({ data: { companyEntityId: company.id, versionNo: 1, name: company.name, unifiedSocialCreditCode: company.unifiedSocialCreditCode, isActive: true, action: "test_master", actorUserId: actor.id } });
    const party = await db.businessParty.create({ data: { name: "合成施工企业", normalizedName: `pol115-${suffix}`, unifiedSocialCreditCode: "91310000POL115002", createdByUserId: actor.id } });
    const partyVersion = await db.businessPartyVersion.create({ data: { businessPartyId: party.id, versionNo: 1, snapshot: { name: party.name, unifiedSocialCreditCode: party.unifiedSocialCreditCode }, createdByUserId: actor.id } });
    const project = await db.project.create({ data: { code: `FUND115-${suffix}`, name: "合成资金项目" } });
    await db.projectAffiliateAssignment.create({ data: { projectId: project.id, businessPartyId: party.id, businessPartyVersionId: partyVersion.id, affiliateNameSnapshot: party.name, affiliateCreditCodeSnapshot: party.unifiedSocialCreditCode, effectiveFrom: new Date("2026-01-01"), changeReason: "合成主数据", assignedByUserId: actor.id } });
    await db.projectParticipatingCompany.create({ data: { projectId: project.id, companyEntityId: company.id, companyEntityVersionId: companyVersion.id, companyNameSnapshot: company.name, companyCreditCodeSnapshot: company.unifiedSocialCreditCode, effectiveFrom: new Date("2026-01-01"), changeReason: "合成主数据", addedByUserId: actor.id } });
    await db.project.update({ where: { id: project.id }, data: { operatingLedgerEffectiveDate: new Date("2026-01-01") } });
    const files = await Promise.all(["核验依据.pdf", "银行流水.pdf"].map((name, index) => db.fileObject.create({ data: { bucket: "pol115-test", objectKey: `${suffix}/${name}`, originalName: name, mimeType: "application/pdf", sizeBytes: 128, contentSha256: "a".repeat(64), uploadedByUserId: index === 0 ? reviewer.id : actor.id, storageStatus: "active" } })));
    await db.$executeRaw`INSERT INTO "OperatingLedgerWriteSecret"("id", "secretHash") VALUES (1, crypt(${secret}, gen_salt('bf'))) ON CONFLICT ("id") DO UPDATE SET "secretHash" = EXCLUDED."secretHash"`;
    const verificationId = randomUUID();
    await db.$queryRaw`SELECT * FROM public."jg_issue_payment_execution_payer_verification_trusted"(${JSON.stringify({ id: verificationId, reference: suffix, holderCompanyEntityId: company.id, holderNameSnapshot: company.name, holderCreditCodeSnapshot: company.unifiedSocialCreditCode, verificationReference: suffix, verifiedByUserId: reviewer.id, verifiedAt: "2026-09-01T00:00:00.000Z", verificationEvidenceFileId: files[0]!.id, verificationEvidenceContentSha256: "a".repeat(64), status: "verified", sourceType: "bank_account_legal_holder", sourceRecordId: suffix })}::JSONB)`;
    await app.get(VerifiedBankTransactionObservationService).record({ reference: suffix, payerVerificationId: verificationId, transactionSourceType: "pol115_test_statement", transactionSourceId: suffix, transactionSourceIdentity: "b".repeat(64), transactionEvidenceFileId: files[1]!.id, transactionExecutedByUserId: actor.id, amountCents: 12500n, currencyCode: "CNY", direction: "inflow", occurredAt: new Date("2026-09-16T00:00:00.000Z"), createdByUserId: actor.id, auditRequestId: randomUUID() });
    const login = await fetch(`${baseUrl}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone: actor.phone, password }) });
    expect(login.status).toBe(201);
    const actorSession = await login.json();
    browserSession = {
      user: { id: actor.id, name: actor.name, phone: actor.phone, mustChangePassword: false, roleKeys: ["finance_staff"], globalRoleKeys: ["finance_staff"] },
      tokens: (actorSession as { tokens: unknown }).tokens
    };
    token = (actorSession as { tokens: { accessToken: string } }).tokens.accessToken;
    const reviewerLogin = await fetch(`${baseUrl}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone: reviewer.phone, password }) });
    expect(reviewerLogin.status).toBe(201);
    const reviewerSession = await reviewerLogin.json();
    reviewerToken = (reviewerSession as { tokens: { accessToken: string } }).tokens.accessToken;
    const deputyGeneralManager = await db.user.create({ data: { name: "资金验收副总经理", phone: `dgm-${suffix}`, passwordHash: await hash(password, 4), mustChangePassword: false } });
    const dgmRole = await db.position.upsert({ where: { key: "deputy_general_manager" }, create: { key: "deputy_general_manager", name: "副总经理" }, update: {} });
    await db.userPosition.create({ data: { userId: deputyGeneralManager.id, positionId: dgmRole.id } });
    const dgmLogin = await fetch(`${baseUrl}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone: deputyGeneralManager.phone, password }) });
    expect(dgmLogin.status).toBe(201);
    deputyGeneralManagerToken = ((await dgmLogin.json()) as { tokens: { accessToken: string } }).tokens.accessToken;
    const generalManager = await db.user.create({ data: { name: "资金验收总经理", phone: `gm-${suffix}`, passwordHash: await hash(password, 4), mustChangePassword: false } });
    const gmRole = await db.position.upsert({ where: { key: "general_manager" }, create: { key: "general_manager", name: "总经理" }, update: {} });
    await db.userPosition.create({ data: { userId: generalManager.id, positionId: gmRole.id } });
    const gmLogin = await fetch(`${baseUrl}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone: generalManager.phone, password }) });
    expect(gmLogin.status).toBe(201);
    generalManagerToken = ((await gmLogin.json()) as { tokens: { accessToken: string } }).tokens.accessToken;
    for (const accessToken of [reviewerToken, deputyGeneralManagerToken, generalManagerToken]) {
      const form = new FormData();
      form.append("file", new Blob([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64")], { type: "image/png" }), "synthetic-signature.png");
      expect((await fetch(`${baseUrl}/me/signature/canvas`, { method: "POST", headers: { authorization: `Bearer ${accessToken}` }, body: form })).status).toBe(201);
    }
  }, 60_000);
  afterAll(async () => { if (app) await app.close(); });
  async function request<T>(path: string, method = "GET", body?: unknown, accessToken = token) {
    const response = await fetch(`${baseUrl}${path}`, { method, headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const result = await response.json();
    if (!response.ok) throw new Error(JSON.stringify({ status: response.status, body: result }));
    return result as T;
  }
  (enabled ? it : it.skip)("经公开候选创建分类并提交，回读冻结字段且同命令重放保持同一快照", async () => {
    const observations = await request<Array<{ selectionRef: string }>>("/fund-executions/observation-options");
    expect(observations).toHaveLength(1);
    const created = await request<CaseBody>("/fund-executions/cases", "POST", { observationSelectionRef: observations[0]!.selectionRef, reason: "公司资金到账", idempotencyKey: randomUUID() });
    let delegateId: string | undefined;
    if (verifySms) {
      const db = app.get(PrismaService);
      const delegate = await db.user.create({ data: { name: "合成受托人", phone: `delegate-${randomUUID()}` } });
      delegateId = delegate.id;
      await db.approvalDelegation.create({ data: { fromUserId: smsReviewerId, toUserId: delegate.id,
        startsAt: new Date(Date.now() - 60_000), endsAt: new Date(Date.now() + 3_600_000), enabled: true,
        actionKey: "fund_execution_case.approve", resourceType: "fund_execution_case", resourceId: created.caseId } });
    }
    const path = `/fund-executions/cases/${created.caseId}`;
    const plans = await request<Array<{ lines: Array<{ axes: Array<{ selectionRef: string }> }> }>>(`${path}/classification-options`);
    expect(plans).toHaveLength(1);
    const updated = await request<CaseBody>(path, "PATCH", { reason: "公司项目资金到账", expectedRevision: created.revision, selections: plans[0]!.lines.flatMap((line) => line.axes.map(({ selectionRef }) => ({ selectionRef }))), idempotencyKey: randomUUID() });
    const submit = { expectedRevision: updated.revision, idempotencyKey: randomUUID() };
    const submitted = await request<CaseBody>(`${path}/submit`, "POST", submit);
    expect(submitted).toMatchObject({ status: "submitted", revision: 3 });
    const detail = await request<CaseBody>(path);
    expect(detail.entrySnapshots).toHaveLength(1);
    expect(detail.entrySnapshots[0]).toMatchObject({ definitionVersion: 1, valuesSnapshot: { reason: "公司项目资金到账", amountCents: "12500", direction: "inflow" } });
    expect(await request(`${path}/submit`, "POST", submit)).toEqual(submitted);
    expect((await request<CaseBody>(path)).entrySnapshots).toEqual(detail.entrySnapshots);

    const returnApproval = () => request(`${path}/approval-actions`, "POST", { action: "return_to_applicant", comment: "分类说明需更精确" }, reviewerToken);
    const returnCase = (revision: number) => request<CaseBody>(`${path}/return`, "POST",
      { expectedRevision: revision, reason: "补充分项目说明", idempotencyKey: randomUUID() }, reviewerToken);
    let returned: CaseBody;
    if (verifySms) {
      const db = app.get(PrismaService);
      const notifications = app.get(ApprovalTransitionNotificationService);
      const where = { businessType: "approval_transition_duty_notification", businessId: submitted.approvalInstanceId, action: "queued" };
      const dutyRows = await db.auditLog.findMany({ where });
      const eligible = await db.$transaction(async tx => {
        const principals = await issue430EligibleRoleUsers(tx, "finance_director", "", "global");
        return [...new Set([...principals, ...await issue430FundDelegates(tx, principals, created.caseId)])];
      });
      const expected = eligible.map(id => `0:${id}`).sort();
      const keys = (rows: typeof dutyRows) => rows.map(({ metadata }) => {
        const data = metadata as { duty?: number; recipientId?: string };
        return `${data.duty}:${data.recipientId}`;
      }).sort();
      expect(keys(dutyRows)).toEqual(expected);
      for (const recipientId of [smsReviewerId, smsSecondReviewerId]) {
        expect(dutyRows.filter(row => {
          const metadata = row.metadata as { recipientId?: string; duty?: number };
          return metadata.recipientId === recipientId && metadata.duty === 0;
        })).toHaveLength(1);
      }
      expect(keys(dutyRows).filter(key => key === `0:${delegateId}`)).toHaveLength(1);
      await db.$transaction(async tx => { expect(await notifications.queue(tx, submitted.approvalInstanceId, smsApplicant.id)).toBe(false); });
      expect(keys(await db.auditLog.findMany({ where }))).toEqual(keys(dutyRows));

      const originalQueue = notifications.queue.bind(notifications);
      const queue = jest.spyOn(notifications, "queue").mockImplementationOnce(async (...args) => {
        expect(args[3]).toBe(true);
        expect(await originalQueue(...args)).toBe(true);
        throw new Error("合成短信意图回滚");
      });
      await expect(returnApproval()).rejects.toThrow(/"status":500/u);
      expect(await db.auditLog.count({ where })).toBe(dutyRows.length);
      expect(await db.approvalInstance.findUnique({ where: { id: submitted.approvalInstanceId } }))
        .toMatchObject({ status: "in_progress" });
      queue.mockRestore();
      await returnApproval();
      const correction = await db.auditLog.findMany({ where: { ...where, metadata: { path: ["duty"], equals: "correction" } } });
      expect(correction.map(row => row.metadata)).toEqual([{ duty: "correction", recipientId: smsApplicant.id }]);
      let returnedAfterUnknown: CaseBody | undefined;
      await verifyIssue430CorrectionDelivery({
        scenario: "fund_execution_case", deliveryKey: submitted.approvalInstanceId, applicant: smsApplicant,
        otherActorId: smsReviewerId, probe: smsProbe, sendPending: () => notifications.afterCommit(),
        status: (id, actor) => notifications.status(id, actor), retry: (id, actor, attempt) => notifications.retry(id, actor, attempt),
        queueUnknown: async () => {
          const firstReturn = await returnCase(submitted.revision);
          const next = await request<CaseBody>(`${path}/submit`, "POST", {
            expectedRevision: firstReturn.revision, idempotencyKey: randomUUID()
          });
          await returnApproval();
          returnedAfterUnknown = await returnCase(next.revision);
          return next.approvalInstanceId;
        }
      });
      returned = returnedAfterUnknown!;
    } else {
      await returnApproval();
      returned = await returnCase(submitted.revision);
    }
    await request<CaseBody>(`${path}/submit`, "POST", { expectedRevision: returned.revision, idempotencyKey: randomUUID() }, reviewerToken);
    const resubmitted = await request<CaseBody>(path, "GET", undefined, reviewerToken);
    expect(resubmitted.entrySnapshots).toHaveLength(verifySms ? 3 : 2);
    expect(resubmitted.entrySnapshots[0]).toEqual(detail.entrySnapshots[0]);
    expect(resubmitted.entrySnapshots.at(-1)).toMatchObject({ valuesSnapshot: { reason: "公司项目资金到账", amountCents: "12500", direction: "inflow" } });
    const db = app.get(PrismaService);
    const { approvalInstanceId, submittedByUserId } = await db.fundExecutionCase.findFirstOrThrow({
      where: { caseKey: created.caseId, revision: resubmitted.revision },
      select: { approvalInstanceId: true, submittedByUserId: true }
    });
    if (!approvalInstanceId || !submittedByUserId) throw new Error("重提审批缺少冻结的提交人或审批实例");
    const approve = { action: "approve", comment: "本地逐节点签批核验" };
    const selfReviewReason = "财务主管重提后按当前职责自审核对";
    const reviewPath = `${path}/approval-actions`;
    await expect(request(reviewPath, "POST", approve, reviewerToken)).rejects.toThrow(/"status":400.*自审原因/u);
    await expect(request(reviewPath, "POST", { ...approve, selfReviewReason, confirmationPassword: "wrong-local-password" }, reviewerToken))
      .rejects.toThrow(/"status":400.*当前密码不正确/u);
    expect(await db.approvalInstance.findUnique({ where: { id: approvalInstanceId } })).toMatchObject({ status: "in_progress", currentNodeIndex: 0 });
    expect(await db.approvalActionLog.count({ where: { approvalInstanceId, action: "approve" } })).toBe(0);
    await request(reviewPath, "POST", { ...approve, selfReviewReason, confirmationPassword: accountPassword }, reviewerToken);
    expect(await db.approvalActionLog.findFirst({ where: { approvalInstanceId, action: "approve" } })).toMatchObject({
      actorUserId: submittedByUserId,
      approvedRoleKey: "finance_director",
      metadata: { selfReview: true, selfReviewReason }
    });
    await request(reviewPath, "POST", approve, deputyGeneralManagerToken);
    await request(reviewPath, "POST", approve, generalManagerToken);
    await verifyApprovedPdf({ db, baseUrl, token: reviewerToken, password: accountPassword,
      businessType: "fund_execution_case", businessId: created.caseId, roles: ["finance_director", "deputy_general_manager", "general_manager"], label: "资金执行-退回重提三方并签" });
  }, 60_000);

  (enabled && process.env.RUN_POL115_BROWSER === "1" ? it : it.skip)("桌面和手机从真实详情回读冻结提交记录", async () => {
    await new Promise<void>((done, reject) => {
      const env: NodeJS.ProcessEnv = { ...process.env, POL115_API_URL: baseUrl, POL115_BROWSER_SESSION: JSON.stringify(browserSession), POL115_BROWSER_SPEC: "pol115-fund-real.e2e.ts" };
      delete env.JEST_WORKER_ID;
      const child = spawn("pnpm", ["exec", "playwright", "test", "--config", "playwright.pol115-real.config.ts"], { cwd: resolve(__dirname, "../../../../apps/web-admin"), env, stdio: "inherit" });
      child.on("error", reject);
      child.on("exit", (code) => code === 0 ? done() : reject(new Error("资金执行历史真实浏览器验证失败")));
    });
  }, 180_000);
});
