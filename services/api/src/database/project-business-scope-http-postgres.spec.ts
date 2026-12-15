import "reflect-metadata";
import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { createHash, randomUUID } from "node:crypto";
import { hash } from "bcryptjs";
import { AppModule } from "../app.module";
import { apiJsonReplacer } from "../api-json-replacer";
import { createApiValidationPipe } from "../validation/api-validation";
import { PrismaClient } from "@prisma/client";
import { PrismaService } from "./prisma.service";
import { ContractApprovalRouteService } from "../contract/contract-approval-route.service";
import { SettlementService } from "../settlement/settlement.service";
import { spawn } from "node:child_process";
import { resolve } from "node:path";

const describePg = process.env.RUN_PROJECT_BUSINESS_SCOPE_PG16 === "1" ? describe : describe.skip;
type Actor = { id: string; token: string };

describePg("多项目业务范围公开 HTTP / PostgreSQL 16", () => {
  jest.setTimeout(60_000);
  let app: INestApplication;
  let historicalFixtureOwner: PrismaClient;
  let base: string;
  let first: string;
  let second: string;
  let inactive: string;
  let company: string;
  let companyContract: Actor;
  let projectContract: Actor;
  let materialDirector: Actor;
  let materialStaff: Actor;
  let firstManager: Actor;
  let secondManager: Actor;
  let director: Actor;
  let chairman: Actor;
  let employee: Actor;
  let financeDirector: Actor;
  const sessions = new Map<string, unknown>();
  const password = "Local-Project-Scope-Only-01";

  function expectStatus(result: { status: number; body: unknown }, status: number) {
    if (result.status !== status) throw new Error(`合成 HTTP 验收期待 ${status}，实际 ${result.status}: ${JSON.stringify(result.body)}`);
  }

  async function request(route: string, actor: Actor, body?: unknown, method = body === undefined ? "GET" : "POST") {
    const response = await fetch(`${base}${route}`, { method,
      headers: { "content-type": "application/json", authorization: `Bearer ${actor.token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() };
  }

  async function person(role: string, projects: Array<string | null>) {
    const db = app.get(PrismaService);
    const user = await db.user.create({ data: { name: `合成${role}`, phone: `scope-${randomUUID()}`,
      passwordHash: await hash(password, 4), mustChangePassword: false } });
    const position = await db.position.upsert({ where: { key: role }, create: { key: role, name: "合成岗位" }, update: {} });
    await db.userPosition.createMany({ data: projects.map((projectId) => ({ userId: user.id, positionId: position.id, projectId })) });
    const response = await fetch(`${base}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone: user.phone, password }) });
    expect(response.status).toBe(201);
    const session = await response.json();
    sessions.set(user.id, session);
    return { id: user.id, token: session.tokens.accessToken as string };
  }

  async function seedHistoricalProcurement(projectId: string, actor: Actor, reason: string) {
    const db = app.get(PrismaService);
    const applicant = await db.user.findUniqueOrThrow({ where: { id: actor.id }, select: { name: true } });
    const requestKey = randomUUID();
    return db.generalProcurement.create({ data: {
      code: `HISTORICAL-SCOPE-${requestKey}`, requestKey,
      creationFingerprint: createHash("sha256").update(JSON.stringify([actor.id, projectId, company, reason])).digest("hex"),
      requestProtocolVersion: 1, scope: "project", status: "draft", revision: 1,
      projectId, companyEntityId: company, companyNameSnapshot: "合成我方公司",
      applicantUserId: actor.id, applicantNameSnapshot: applicant.name,
      category: "office_supplies", reason, requestedAmountCents: 10000n
    } });
  }

  function newProcurement(projectId: string, name: string) {
    return { requestKey: randomUUID(), requestProtocolVersion: 2, scope: "project", projectId, companyEntityId: company,
      category: "office_supplies", estimatedAmount: "100.0000", lines: [{ id: randomUUID(), name }] };
  }

  async function upload(route: string, actor: Actor) {
    const form = new FormData();
    form.append("file", new Blob([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=", "base64")], { type: "image/png" }), "合成依据.png");
    form.append("idempotencyKey", randomUUID());
    const response = await fetch(`${base}${route}`, { method: "POST", headers: { authorization: `Bearer ${actor.token}` }, body: form });
    const body = await response.json();
    expect({ status: response.status, body }).toMatchObject({ status: 201 });
    return body as { id: string };
  }

  beforeAll(async () => {
    const url = new URL(process.env.DATABASE_URL ?? "");
    const ownerUrl = new URL(process.env.PROJECT_BUSINESS_SCOPE_FIXTURE_DATABASE_URL ?? "");
    if (process.env.NODE_ENV === "production" || url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" ||
        !url.port || url.pathname !== "/project_business_scope" || url.username !== "project_business_scope_runtime" ||
        ownerUrl.protocol !== url.protocol || ownerUrl.host !== url.host || ownerUrl.pathname !== url.pathname ||
        ownerUrl.username !== "jiangkong" || ownerUrl.password !== url.password ||
        ownerUrl.search || ownerUrl.hash || url.search || url.hash) throw new Error("仅允许同一本机一次性项目范围测试数据库与历史夹具所有者");
    historicalFixtureOwner = new PrismaClient({ datasources: { db: { url: ownerUrl.toString() } } });
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication({ logger: false });
    app.getHttpAdapter().getInstance().set("json replacer", apiJsonReplacer);
    app.useGlobalPipes(createApiValidationPipe());
    await app.listen(0, "127.0.0.1");
    base = await app.getUrl();
    const db = app.get(PrismaService);
    const project = async (name: string, isActive = true) => (await db.project.create({ data: { id: name == "合成乙项目" ? "legacy-project-business-scope" : randomUUID(), code: randomUUID(), name, isActive } })).id;
    first = await project("合成甲项目");
    second = await project("合成乙项目");
    inactive = await project("合成已停用项目", false);
    company = (await db.companyEntity.create({ data: { name: "合成我方公司", dataStatus: "complete" } })).id;
    companyContract = await person("contract_staff", [null]);
    projectContract = await person("contract_staff", [first]);
    materialDirector = await person("material_director", [null]);
    materialStaff = await person("material_staff", [first, second]);
    firstManager = await person("project_manager", [first]);
    secondManager = await person("project_manager", [second]);
    director = await person("comprehensive_director", [null]);
    chairman = await person("chairman", [null]);
    employee = await person("employee", [first]);
    financeDirector = await person("finance_director", [null]);
    await person("contract_director", [null]);
    const suffix = randomUUID();
    const affiliate = await db.businessParty.create({ data: { name: "合成施工企业", normalizedName: `scope-${suffix}`, unifiedSocialCreditCode: `SC${suffix.replaceAll("-", "").slice(0, 16)}`, createdByUserId: director.id } });
    const affiliateVersion = await db.businessPartyVersion.create({ data: { businessPartyId: affiliate.id, versionNo: 1, snapshot: { name: affiliate.name, unifiedSocialCreditCode: affiliate.unifiedSocialCreditCode }, createdByUserId: director.id } });
    for (const projectId of [first, second]) {
      await db.projectAffiliateAssignment.create({ data: { projectId, businessPartyId: affiliate.id, businessPartyVersionId: affiliateVersion.id, affiliateNameSnapshot: affiliate.name, affiliateCreditCodeSnapshot: affiliate.unifiedSocialCreditCode, effectiveFrom: new Date("2026-01-01"), changeReason: "本机合成项目建账", assignedByUserId: director.id } });
    }
    for (const reviewer of [firstManager, secondManager, director, chairman, companyContract, materialDirector, financeDirector, employee]) {
      const form = new FormData();
      form.append("file", new Blob([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAen63NgAAAAASUVORK5CYII=", "base64")], { type: "image/png" }), "合成签名.png");
      expect((await fetch(`${base}/me/signature/canvas`, { method: "POST", headers: { authorization: `Bearer ${reviewer.token}` }, body: form })).status).toBe(201);
    }
  });
  afterAll(async () => { await Promise.all([app?.close(), historicalFixtureOwner?.$disconnect()]); });

  const ids = (body: Array<{ id: string }>) => body.map((row) => row.id).sort();

  async function advanceInput() {
    const db = app.get(PrismaService);
    const contract = await db.contract.create({ data: { code: randomUUID(), name: "合成乙项目预付款合同", counterparty: "合成供应商", projectId: second, contractTypeKey: "material_purchase", ownerUserId: companyContract.id } });
    const version = await historicalFixtureOwner.contractVersion.create({ data: { contractId: contract.id, versionNo: 1, changeType: "original", status: "effective", effectiveAt: new Date("2026-01-01"), companyEntityIdSnapshot: company, companyEntityNameSnapshot: "合成我方公司", companyEntityCreditCodeSnapshot: "91530000SYNTHETIC01", amountCents: 10000n, draftData: {}, templateSnapshot: {}, clauseSnapshot: [] } });
    const terms = await db.paymentTermsVersion.create({ data: { contractId: contract.id, contractVersionId: version.id, versionNo: 1, status: "effective", originalText: "合成预付款条款" } });
    await db.paymentTermsStage.create({ data: { paymentTermsVersionId: terms.id, name: "合成预付款", stageType: "advance", basis: "contract_amount", ratioBps: 10000, triggerAnchor: "contract_effective", triggerEvent: "contract_effective", dueDays: 0, originalText: "合成预付款" } });
    return { sourceType: "contract_advance", contractVersionId: version.id, paymentTermsVersionId: terms.id, code: randomUUID(), requestedAmountCents: "1000" };
  }

  it("普通付款继承合同项目，错误全局项目经理或其他项目经理都不能代批", async () => {
    const db = app.get(PrismaService);
    const badGlobal = await person("finance_director", [null]);
    const manager = await db.position.findUniqueOrThrow({ where: { key: "project_manager" } });
    await db.userPosition.create({ data: { userId: badGlobal.id, positionId: manager.id, projectId: null } });
    await upload("/me/signature/canvas", badGlobal);
    const payment = await request("/payments", companyContract, await advanceInput());
    expectStatus(payment, 201);
    expect(payment.body.projectId).toBe(second);
    const route = `/payments/${payment.body.id}`;
    const firstView = await request(route, director);
    expectStatus(firstView, 200);
    expectStatus(await request(`${route}/approval`, director, { decision: "approve", ...firstView.body.reviewApprovalContext }), 201);
    const managerView = await request(route, secondManager);
    expectStatus(managerView, 200);
    const review = { decision: "approve", ...managerView.body.reviewApprovalContext };
    expect((await request(`${route}/approval`, firstManager, review)).status).toBe(403);
    expect((await request(`${route}/approval`, badGlobal, review)).status).toBe(403);
    expectStatus(await request(`${route}/approval`, secondManager, review), 201);
    for (const actor of [financeDirector, chairman]) {
      const view = await request(route, actor);
      expectStatus(await request(`${route}/approval`, actor, { decision: "approve", ...(actor.id === chairman.id ? { approvedAmountCents: "1000" } : {}), ...view.body.reviewApprovalContext }), 201);
    }
    expect(await db.paymentRequest.findUnique({ where: { id: payment.body.id } })).toMatchObject({ projectId: second, status: "approved_pending_payment", approvedAmountCents: 1000n });
  });

  it("缺项目经理不能用全局经理替代，兼岗本人及有效委托仍可逐节点签批", async () => {
    const db = app.get(PrismaService);
    const input = await advanceInput();
    await db.user.update({ where: { id: secondManager.id }, data: { isActive: false } });
    try {
      expect(await request("/payments", companyContract, input)).toMatchObject({ status: 400, body: { message: expect.stringContaining("项目经理") } });
      expect(await db.paymentRequest.count({ where: { code: input.code } })).toBe(0);
      const claim = await request("/expense-claims", materialDirector, { claimType: "incidental_expense", incidentalExpenseCategory: "temporary_service", payeeName: "合成收款方", companyEntityId: company, projectId: second, applicantUserId: materialDirector.id, reason: "合成缺经理费用", requestedAmountCents: "100" });
      expectStatus(claim, 201);
      expect(await request(`/expense-claims/${claim.body.id}/submission`, materialDirector, {})).toMatchObject({ status: 201, body: { status: "approval_pending" } });
      const position = await db.position.findUniqueOrThrow({ where: { key: "project_manager" } });
      const selfManager = await db.userPosition.create({ data: { userId: companyContract.id, positionId: position.id, projectId: second } });
      try {
        const selfPayment = await request("/payments", companyContract, input);
        expectStatus(selfPayment, 201);
        const selfRoute = `/payments/${selfPayment.body.id}`;
        const directorView = await request(selfRoute, director);
        expectStatus(await request(`${selfRoute}/approval`, director, { decision: "approve", ...directorView.body.reviewApprovalContext }), 201);
        const selfView = await request(selfRoute, companyContract);
        expectStatus(await request(`${selfRoute}/approval`, companyContract, { decision: "approve", ...selfView.body.reviewApprovalContext }), 400);
        expectStatus(await request(`${selfRoute}/approval`, companyContract, { decision: "approve", ...selfView.body.reviewApprovalContext,
          selfReviewReason: "本人兼任本项目经理，逐节点核验", confirmationPassword: password }), 201);
        const selfInstance = await db.approvalInstance.findFirstOrThrow({ where: { businessType: "payment_request", businessId: selfPayment.body.id } });
        expect(await db.approvalActionLog.findFirst({ where: { approvalInstanceId: selfInstance.id, approvedRoleKey: "project_manager" } }))
          .toMatchObject({ actorUserId: companyContract.id, signatureVersionIdSnapshot: expect.any(String) });
        const delegatedPayment = await request("/payments", companyContract, { ...input, code: randomUUID() });
        expectStatus(delegatedPayment, 201);
        const route = `/payments/${delegatedPayment.body.id}`;
        const firstView = await request(route, director);
        expectStatus(await request(`${route}/approval`, director, { decision: "approve", ...firstView.body.reviewApprovalContext }), 201);
        const pendingView = await request(route, companyContract);
        const delegation = await db.approvalDelegation.create({ data: {
          fromUserId: companyContract.id, toUserId: employee.id,
          startsAt: new Date(Date.now() - 60_000), endsAt: new Date(Date.now() - 1_000)
        } });
        try {
          expectStatus(await request(`${route}/approval`, employee, { decision: "approve", ...pendingView.body.reviewApprovalContext }), 403);
          await db.approvalDelegation.update({ where: { id: delegation.id }, data: { endsAt: new Date(Date.now() + 60_000), enabled: false } });
          expectStatus(await request(`${route}/approval`, employee, { decision: "approve", ...pendingView.body.reviewApprovalContext }), 403);
          await db.approvalDelegation.update({ where: { id: delegation.id }, data: { enabled: true } });
          const delegatedView = await request(route, employee);
          expectStatus(delegatedView, 200);
          expectStatus(await request(`${route}/approval`, employee, { decision: "approve", ...delegatedView.body.reviewApprovalContext }), 201);
        } finally {
          await db.approvalDelegation.delete({ where: { id: delegation.id } });
        }
      } finally {
        await db.userPosition.delete({ where: { id: selfManager.id } });
      }
    } finally {
      await db.user.update({ where: { id: secondManager.id }, data: { isActive: true } });
    }
  });

  it("公司级合同经办可选所有启用项目，项目经办只可选所属项目", async () => {
    const global = await request("/projects", companyContract);
    expect(global.status).toBe(200);
    expect(ids(global.body)).toEqual([first, second].sort());
    expect(ids((await request("/projects", projectContract)).body)).toEqual([first]);
    const options = await request("/general-procurements/create-options", companyContract);
    expect(ids(options.body.projects)).toEqual([first, second].sort());
    expect((await request(`/projects/${second}/operating-funds-overview`, companyContract)).status).toBe(403);
  });

  it("零星采购物资主管可选所有启用项目，普通物资员限定任职项目", async () => {
    const global = await request("/spot-procurements/create-project-options", materialDirector);
    expect(global.status).toBe(200);
    expect(ids(global.body)).toEqual([first, second].sort());
    expect(ids((await request("/spot-procurements/create-project-options", materialStaff)).body)).toEqual([first, second].sort());
    const local = await person("material_staff", [first]);
    expect(ids((await request("/spot-procurements/create-project-options", local)).body)).toEqual([first]);
    expect((await request(`/spot-procurements/capabilities?projectId=${second}`, local)).status).toBe(403);
    expect(ids((await request("/spot-procurements/create-project-options", employee)).body)).toEqual([]);
  });

  it("公司岗位可在所有项目申请本人费用，项目员工仍不能选择其他项目或代他人申请", async () => {
    const options = await request("/expense-claims/create-options", materialDirector);
    expect(options.status).toBe(200);
    expect(options.body.selfProjectIds).toEqual(expect.arrayContaining([first, second]));
    const input = { claimType: "incidental_expense", incidentalExpenseCategory: "temporary_service", payeeName: "合成收款方", companyEntityId: company, projectId: second,
      reason: "合成乙项目费用", requestedAmountCents: "12300" };
    const loanInput = { claimType: "loan", companyEntityId: company, projectId: second, applicantUserId: materialDirector.id,
      reason: "历史借款受理验收", requestedAmountCents: "12500", loanExpectedClearanceOn: "2026-12-01" };
    expectStatus(await request("/expense-claims", materialDirector, loanInput), 410);
    const projectExpensePath = `/projects/${second}/expense-requests`;
    const projectLoanInput = {
      code: `RETIRED-${randomUUID()}`, expenseType: "loan_reserve", expenseSubtype: "employee_loan",
      paymentSubject: "项目使用", reason: loanInput.reason, requestedAmountCents: loanInput.requestedAmountCents, paymentMethod: "cash"
    };
    expectStatus(await request(projectExpensePath, materialDirector, projectLoanInput), 403);
    expectStatus(await request(projectExpensePath, secondManager, projectLoanInput), 410);
    expect(await historicalFixtureOwner.expenseClaim.count({ where: { projectId: second, reason: loanInput.reason } })).toBe(0);

    const projectLoanData = {
      ...projectLoanInput, projectId: second, requestedAmountCents: 12500n, status: "approval_pending",
      applicantUserId: materialDirector.id, handlerUserId: materialDirector.id
    };
    const projectLoan = await historicalFixtureOwner.projectExpenseRequest.create({ data: {
      ...projectLoanData, code: `HISTORICAL-PROJECT-LOAN-${randomUUID()}`
    } });
    const projectLoanNodes = [{ name: "项目经理", mode: "any", roleKeys: ["project_manager"],
      candidateUserIds: [secondManager.id], candidateUserIdsByRole: { project_manager: [secondManager.id] } }];
    const projectLoanRound = await historicalFixtureOwner.approvalInstance.create({ data: {
      businessType: "project_expense_request", businessId: projectLoan.id, flowType: "project_expense.approve",
      status: "in_progress", applicantUserId: materialDirector.id, currentNodeIndex: 0, frozenNodes: projectLoanNodes
    } });
    const projectLoanPath = `${projectExpensePath}/${projectLoan.id}`;
    const reviewCoordinates = {
      expectedExpenseUpdatedAt: projectLoan.updatedAt.toISOString(), expectedApprovalInstanceId: projectLoanRound.id,
      expectedNodeIndex: 0, expectedApprovalUpdatedAt: projectLoanRound.updatedAt.toISOString()
    };
    expect(await request(projectLoanPath + "/approval-detail", secondManager)).toMatchObject({
      status: 200, body: { id: projectLoan.id, status: "approval_pending", expenseSubtypeLabel: "员工借款",
        requestedAmountCents: "12500", reviewAction: { enabled: false }, reviewApprovalContext: null }
    });
    expectStatus(await request(projectLoanPath + "/approval", firstManager, { decision: "approve", ...reviewCoordinates }), 403);
    expectStatus(await request(projectLoanPath + "/approval", secondManager, { decision: "approve", ...reviewCoordinates }), 410);
    const loanProgressPath = `/approval-progress/${projectLoanRound.id}`;
    const loanProgress = await request(loanProgressPath, secondManager);
    expect(loanProgress).toMatchObject({ status: 200, body: { canHandle: false, canRemind: false, pendingRecipients: [] } });
    expectStatus(await request(loanProgressPath + "/remind", materialDirector, {
      requestId: randomUUID(), reminderToken: loanProgress.body.reminderToken
    }), 410);
    expect(await historicalFixtureOwner.projectExpenseRequest.findUnique({ where: { id: projectLoan.id } })).toEqual(projectLoan);
    expect(await historicalFixtureOwner.approvalInstance.findUnique({ where: { id: projectLoanRound.id } })).toEqual(projectLoanRound);
    expect(await historicalFixtureOwner.approvalActionLog.count({ where: { approvalInstanceId: projectLoanRound.id } })).toBe(0);

    const payableProjectLoan = await historicalFixtureOwner.projectExpenseRequest.create({ data: {
      ...projectLoanData, code: `HISTORICAL-PROJECT-LOAN-FUND-${randomUUID()}`, status: "approved_pending_payment", approvedAmountCents: 12500n
    } });
    const projectCashier = await person("finance_staff", [second]);
    const executionPath = `${projectExpensePath}/${payableProjectLoan.id}/executions`;
    expectStatus(await request(executionPath, projectCashier, {
      amountCents: "12500", paidAt: "2026-11-01", voucherFileId: "unused-historical-voucher",
      idempotencyKey: randomUUID(), expectedExpenseUpdatedAt: payableProjectLoan.updatedAt.toISOString(),
      confirmationPassword: password
    }), 410);
    expect(await historicalFixtureOwner.projectExpenseRequest.findUnique({ where: { id: payableProjectLoan.id } })).toEqual(payableProjectLoan);
    expect(await historicalFixtureOwner.projectExpenseExecution.count({ where: { projectExpenseRequestId: payableProjectLoan.id } })).toBe(0);
    expect(await historicalFixtureOwner.auditLog.count({ where: {
      businessType: "project_expense_request", businessId: { in: [projectLoan.id, payableProjectLoan.id] }
    } })).toBe(0);

    for (const expenseSubtype of ["owner_loan", "project_reserve"]) {
      const adjacent = await historicalFixtureOwner.projectExpenseRequest.create({ data: {
        ...projectLoanData, code: `HISTORICAL-ADJACENT-${randomUUID()}`, expenseSubtype
      } });
      await historicalFixtureOwner.approvalInstance.create({ data: {
        businessType: "project_expense_request", businessId: adjacent.id, flowType: "project_expense.approve",
        status: "in_progress", applicantUserId: materialDirector.id, currentNodeIndex: 0, frozenNodes: projectLoanNodes
      } });
      const adjacentPath = `${projectExpensePath}/${adjacent.id}`;
      const detail = await request(adjacentPath + "/approval-detail", secondManager);
      expect(detail).toMatchObject({ status: 200, body: { reviewAction: { enabled: true } } });
      expectStatus(await request(adjacentPath + "/approval", secondManager, {
        decision: "approve", ...detail.body.reviewApprovalContext
      }), 201);
      expect(await historicalFixtureOwner.projectExpenseRequest.findUnique({ where: { id: adjacent.id } }))
        .toMatchObject({ status: "approved_pending_payment", approvedAmountCents: 12500n });
    }

    const historical = await historicalFixtureOwner.expenseClaim.create({ data: {
      code: `HISTORICAL-LOAN-${randomUUID()}`, claimType: "loan", status: "draft", companyEntityId: company,
      companyEntityNameSnapshot: "合成我方公司", projectId: second, applicantUserId: materialDirector.id,
      applicantNameSnapshot: "合成物资主管", handledByUserId: materialDirector.id, handledByNameSnapshot: "合成物资主管",
      reason: loanInput.reason, requestedAmountCents: 12500n, submittedAt: new Date("2026-11-01T00:00:00Z"),
      loanExpectedClearanceAt: new Date("2026-12-01T00:00:00Z")
    } });
    const path = `/expense-claims/${historical.id}`;
    expect(await request(path, materialDirector)).toMatchObject({ status: 200, body: {
      id: historical.id, claimType: "loan", status: "draft", canDeleteDraft: false
    } });
    expectStatus(await request(path + "/submission", materialDirector, {}), 410);
    expect(await historicalFixtureOwner.expenseClaim.findUniqueOrThrow({ where: { id: historical.id } })).toEqual(historical);
    expect(await historicalFixtureOwner.approvalInstance.count({ where: { businessId: historical.id } })).toBe(0);

    const frozenNodes = [{ name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"],
      candidateUserIds: [director.id], candidateUserIdsByRole: { comprehensive_director: [director.id] } }];
    const round = await historicalFixtureOwner.approvalInstance.create({ data: {
      businessType: "expense_claim", businessId: historical.id, flowType: "expense_claim.approve", status: "in_progress",
      applicantUserId: materialDirector.id, currentNodeIndex: 0, frozenNodes
    } });
    const pending = await historicalFixtureOwner.expenseClaim.update({ where: { id: historical.id }, data: {
      status: "approval_pending", approvalInstanceId: round.id
    } });
    expect(await request(path, director)).toMatchObject({ status: 200, body: { approval: { canReview: false } } });
    expectStatus(await request(path + "/approval", director, { decision: "approve" }), 410);
    expectStatus(await request(path + "/approval", director, { decision: "reject", comment: "保留历史" }), 410);
    expectStatus(await request(`/other-project-payments/${historical.id}/approval`, director, { decision: "approve" }), 404);
    const progressPath = "/approval-progress/" + round.id;
    const progress = await request(progressPath, director);
    expect(progress).toMatchObject({ status: 200, body: { canHandle: false, canRemind: false, pendingRecipients: [] } });
    expectStatus(await request(progressPath + "/remind", materialDirector, {
      requestId: randomUUID(), reminderToken: progress.body.reminderToken
    }), 410);
    expect(await historicalFixtureOwner.expenseClaim.findUnique({ where: { id: historical.id } })).toEqual(pending);
    expect(await historicalFixtureOwner.approvalInstance.findUnique({ where: { id: round.id } })).toEqual(round);
    expect(await historicalFixtureOwner.approvalActionLog.count({ where: { approvalInstanceId: round.id } })).toBe(0);

    const fundedLoan = await historicalFixtureOwner.expenseClaim.create({ data: {
      code: `HISTORICAL-CASH-${randomUUID()}`, claimType: "loan", status: "disbursed", companyEntityId: company,
      companyEntityNameSnapshot: "合成我方公司", projectId: second, applicantUserId: materialDirector.id,
      applicantNameSnapshot: "合成物资主管", handledByUserId: materialDirector.id, handledByNameSnapshot: "合成物资主管",
      reason: "保留历史资金", requestedAmountCents: 12500n, fundedAmountCents: 12500n, approvedAt: historical.submittedAt
    } });
    const approvedRound = await historicalFixtureOwner.approvalInstance.create({ data: {
      businessType: "expense_claim", businessId: fundedLoan.id, flowType: "expense_claim.approve", status: "approved",
      applicantUserId: materialDirector.id, currentNodeIndex: 1, frozenNodes
    } });
    const archivePath = "/approval-forms/expense_claim/" + fundedLoan.id;
    expect(await request(archivePath + "/capability", materialDirector)).toMatchObject({ status: 200, body: { available: false } });
    expectStatus(await request(archivePath + "/download", materialDirector, {
      confirmationPassword: password, downloadReason: "核验历史缺档借款"
    }), 410);
    expect(await historicalFixtureOwner.approvalFormGenerationClaim.count({ where: { approvalInstanceId: approvedRound.id } })).toBe(0);
    expect(await historicalFixtureOwner.pdfDocument.count({ where: { approvalInstanceId: approvedRound.id } })).toBe(0);
    const cashAt = new Date("2026-11-01T00:00:00Z");
    const account = await historicalFixtureOwner.employeeProjectLoanAccount.create({ data: {
      userId: materialDirector.id, borrowerKind: "system_user", borrowerKey: `user:${materialDirector.id}`,
      projectId: second, companyEntityId: company, scopeKey: `project:${second}`,
      fundedAmountCents: 12500n, balanceAmountCents: 12500n
    } });
    const cashVoucher = new FormData();
    cashVoucher.append("file", new Blob([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=", "base64")], { type: "image/png" }), "历史放款凭证.png");
    const cashUpload = await fetch(base + "/files", { method: "POST", body: cashVoucher, headers: { authorization: `Bearer ${financeDirector.token}` } });
    expect(cashUpload.status).toBe(201);
    const { id: cashVoucherId } = await cashUpload.json() as { id: string };
    const ledgerEntry = await historicalFixtureOwner.employeeProjectLoanEntry.create({ data: {
      loanAccountId: account.id, sequenceNo: 1n, entryType: "disbursement", amountCents: 12500n, balanceDeltaCents: 12500n,
      sourceExpenseClaimId: fundedLoan.id, occurredAt: cashAt, createdByUserId: financeDirector.id, paymentMethod: "历史转账", voucherFileId: cashVoucherId
    } });
    const repayment = await historicalFixtureOwner.employeeLoanRepayment.create({ data: {
      loanAccountId: account.id, status: "recorded", recordedByUserId: financeDirector.id, amountCents: 100n,
      repaidAt: cashAt, paymentMethod: "历史现金"
    } });
    const cashPath = `/expense-claims/${fundedLoan.id}`;
    const cashPayload = { amountCents: "100", paymentMethod: "现金", voucherFileId: cashVoucherId, confirmationPassword: password };
    const cashDay = cashAt.toISOString().slice(0, 10);
    for (const [suffix, body] of [
      ["disbursements", { ...cashPayload, paidAt: cashDay }],
      ["repayments", { ...cashPayload, repaidAt: cashDay }],
      [`repayments/${repayment.id}/confirmation`, { confirmationPassword: password }],
      [`repayments/${repayment.id}/reversal`, { confirmationPassword: password, reason: "合成更正" }],
      ["final-disbursement-pdf", {}],
      ["disbursement-voucher-file-uploads", {}],
      ["repayment-voucher-file-uploads", {}]
    ] as const) {
      expectStatus(await request(cashPath + "/" + suffix, financeDirector, body), 410);
    }
    expect(await request(cashPath, financeDirector)).toMatchObject({ status: 200, body: {
      fundedAmountCents: "12500", loanAccount: { balanceAmountCents: "12500" },
      loanDisbursements: [{ id: ledgerEntry.id, paymentMethod: "历史转账", voucherFileId: cashVoucherId }],
      loanRepayments: [{ id: repayment.id, status: "recorded", paymentMethod: "历史现金" }],
      attachmentPermissions: { canAppendEvidence: false }
    } });
    expect(await historicalFixtureOwner.employeeProjectLoanAccount.findUnique({ where: { id: account.id } })).toEqual(account);
    expect(await historicalFixtureOwner.employeeLoanRepayment.findMany({ where: { loanAccountId: account.id } })).toEqual([repayment]);
    expect(await historicalFixtureOwner.employeeProjectLoanEntry.findMany({ where: { loanAccountId: account.id } })).toEqual([ledgerEntry]);

    expect((await request("/expense-claims", materialDirector, { ...input, applicantUserId: materialDirector.id })).status).toBe(201);
    expect((await request("/expense-claims", employee, { ...input, applicantUserId: employee.id })).status).toBe(403);
    expect((await request("/expense-claims", materialDirector, { ...input, applicantUserId: employee.id })).status).toBe(403);
    const admin = await person("super_admin", [null]);
    expect((await request("/expense-claims", admin, { ...input, applicantUserId: admin.id })).status).toBe(403);
  });

  it("公司合同员可创建合同，合同提交按单据项目选择经理，并兼容仅登记项目岗位的人员", async () => {
    const db = app.get(PrismaService);
    const template = await db.contractBusinessTemplate.create({ data: { code: randomUUID(), name: "合成通用合同模板", businessCode: randomUUID(), contractTypeKey: "generic_contract", status: "published", createdByUserId: director.id } });
    const version = await db.contractBusinessTemplateVersion.create({ data: { templateId: template.id, versionNo: 1, status: "published", fieldSchema: [], billSchema: [], clauseSchema: [], attachmentSchema: [], validationSchema: [], submittedByUserId: director.id, publishedByUserId: director.id, publishedAt: new Date(), changeSummary: "合成验证" } });
    const input = { projectId: second, contractTypeKey: "generic_contract", businessTemplateVersionId: version.id, signingSubjectType: "our_company" };
    expect((await request("/contracts", projectContract, input)).status).toBe(403);
    const created = await request("/contracts", companyContract, input);
    expect(created.status).toBe(201);
    expect((await request(`/contract-drafts/${created.body.version.id}/workbench`, companyContract)).status).toBe(200);
    const otherCompanyContract = await person("contract_staff", [null]);
    expect((await request(`/contract-drafts/${created.body.version.id}/workbench`, otherCompanyContract)).status).toBe(403);
    const routes = app.get(ContractApprovalRouteService);
    for (const method of ["freezeNewContractRoute", "freezeContractChangeRoute"] as const) {
      const nodes = await db.$transaction((tx) => routes[method](tx, { id: created.body.contract.id, projectId: second, contractTypeKey: "generic_contract" }, companyContract.id));
      expect(nodes.find((node) => node.roleKeys.includes("project_manager"))?.candidateUserIds).toEqual([secondManager.id]);
      expect(nodes.flatMap((node) => node.candidateUserIds)).not.toContain(firstManager.id);
    }
    // Existing static contract routes must obey the same project-role boundary.
    const badGlobal = await person("chairman", [null]);
    const manager = await db.position.findUniqueOrThrow({ where: { key: "project_manager" } });
    await db.userPosition.create({ data: { userId: badGlobal.id, positionId: manager.id, projectId: null } });
    const legacyVersion = await db.contractVersion.update({ where: { id: created.body.version.id }, data: { status: "in_approval" } });
    const legacyApproval = await db.approvalInstance.create({ data: {
      businessType: "contract_version", businessId: legacyVersion.id, flowType: "contract.approve", status: "in_progress", currentNodeIndex: 0, applicantUserId: companyContract.id,
      frozenNodes: [{ name: "项目经理", mode: "any", roleKeys: ["project_manager"] }, { name: "董事长", mode: "any", roleKeys: ["chairman"] }]
    } });
    const review = { decision: "approve", expectedContractUpdatedAt: legacyVersion.updatedAt.toISOString(), expectedApprovalInstanceId: legacyApproval.id, expectedApprovalUpdatedAt: legacyApproval.updatedAt.toISOString(), expectedNodeIndex: 0 };
    const reviewRoute = `/contracts/${legacyVersion.id}/approval`;
    expectStatus(await request(reviewRoute, badGlobal, review), 403);
    expectStatus(await request(reviewRoute, firstManager, review), 403);
    expectStatus(await request(reviewRoute, secondManager, review), 201);
  });

  it("结算现场复核和经理都来自合同项目，项目岗位与花名册不混为专业授权", async () => {
    const db = app.get(PrismaService);
    const ownMaterial = await person("material_staff", [second]);
    await person("material_staff", [first]);
    const contract = await db.contract.create({ data: { code: randomUUID(), name: "合成乙项目材料合同", counterparty: "合成供应商", projectId: second, contractTypeKey: "material_purchase", ownerUserId: companyContract.id } });
    const version = await historicalFixtureOwner.contractVersion.create({ data: { contractId: contract.id, versionNo: 1, changeType: "original", status: "effective", amountCents: 10000n, draftData: {}, templateSnapshot: {}, clauseSnapshot: [] } });
    const options = await request(`/settlement-workbench/contract-versions/${version.id}/participant-options`, companyContract);
    expectStatus(options, 200);
    expect(options.body.options.map((row: { userId: string }) => row.userId).sort()).toEqual([ownMaterial.id, materialStaff.id].sort());
    const service = app.get(SettlementService);
    const nodes = await db.$transaction((tx) => service.freezeGovernedSettlementFacts(tx, contract, false, companyContract.id, {
      draftId: randomUUID(), governanceVersion: 1, fieldReviewerUserId: ownMaterial.id, fieldReviewerRoleKey: "material_staff",
      finalConfirmations: { finalScopeCompleted: null, finalPriorSettlementsIncluded: null, finalNoOutstandingSettlements: null, finalWithinContractCap: null, finalNoFurtherOrdinarySettlements: null }
    }));
    expect(nodes.frozenNodes.find((node) => node.roleKeys.includes("project_manager"))?.candidateUserIds).toEqual([secondManager.id]);
    expect((await request(`/settlement-workbench/contract-versions/${version.id}/participant-options`, employee)).status).toBe(403);
  });

  it("零采在乙项目新建和提交，甲经理不能审批，付款继承乙项目", async () => {
    const applicant = await person("material_staff", [second]);
    const definitions = await request(`/spot-procurements/projects/${second}/application-definitions`, applicant);
    expect(definitions.status).toBe(200);
    const file = await upload(`/spot-procurements/projects/${second}/draft-file-uploads`, applicant);
    const input = { projectId: second, applicationDepartment: "合成项目物资部", applicationName: "合成申请人", requestedArrivalAt: "2026-12-31", reason: "合成项目材料",
      entryDefinitionVersions: { application: definitions.body.application.version, line: definitions.body.line.version },
      lines: [{ materialName: "合成水泥", unit: "袋", quantity: "10" }], attachments: [{ fileId: file.id, category: "merchant_quote" }] };
    expect((await request("/spot-procurements", applicant, { ...input, projectId: first })).status).toBe(403);
    const created = await request("/spot-procurements", applicant, input);
    expect(created).toMatchObject({ status: 201 });
    const currentRoute = `/spot-procurements/${created.body.procurementId}`;
    const currentSubmission = { expectedVersionId: created.body.versionId, expectedDraftRevision: created.body.draftRevision };
    expect(created.body).toMatchObject({ requestProtocolVersion: 2, draftRevision: 1, projectId: second });
    expect((await request(`${currentRoute}/submission`, applicant, {})).status).toBe(409);
    const db = app.get(PrismaService);
    await db.user.update({ where: { id: secondManager.id }, data: { isActive: false } });
    try {
      expect(await request(`${currentRoute}/submission`, applicant, currentSubmission))
        .toMatchObject({ status: 201, body: { status: "approval_pending" } });
    } finally {
      await db.user.update({ where: { id: secondManager.id }, data: { isActive: true } });
    }
    const currentMaterialView = await request(currentRoute, materialDirector);
    expect((await request(`${currentRoute}/approval`, materialDirector, { decision: "approve", ...currentMaterialView.body.reviewApprovalContext })).status).toBe(201);
    const currentManagerView = await request(currentRoute, secondManager);
    const currentReview = { decision: "approve", ...currentManagerView.body.reviewApprovalContext };
    expect((await request(`${currentRoute}/approval`, firstManager, currentReview)).status).toBe(403);
    expect((await request(`${currentRoute}/approval`, secondManager, currentReview)).status).toBe(201);
    expect((await request(currentRoute, applicant)).body).toMatchObject({
      procurement: { project: { id: second }, status: "approved_in_progress" }, payments: []
    });

    const oldFile = await upload(`/spot-procurements/projects/${second}/draft-file-uploads`, applicant);
    const historical = await db.$transaction(async (tx) => {
      const row = await tx.spotProcurement.create({ data: {
        projectId: second, code: `HISTORICAL-SPOT-${randomUUID()}`, applicantUserId: applicant.id, handlerUserId: applicant.id, status: "draft"
      } });
      const version = await tx.spotProcurementVersion.create({ data: {
        procurementId: row.id, versionNo: 1, requestProtocolVersion: 1, status: "draft",
        reason: input.reason, requestedArrivalAt: new Date(input.requestedArrivalAt),
        applicationDepartmentSnapshot: input.applicationDepartment, applicationNameSnapshot: input.applicationName,
        purchaserNameSnapshot: "合成material_staff", purchaserDepartmentNameSnapshot: input.applicationDepartment,
        handlerUserId: applicant.id, createdByUserId: applicant.id
      } });
      await tx.spotProcurementLine.create({ data: {
        versionId: version.id, sortOrder: 1, materialName: "合成水泥", unit: "袋", quantity: "10"
      } });
      await tx.spotProcurementAttachment.create({ data: {
        versionId: version.id, fileId: oldFile.id, category: "merchant_quote", uploadedByUserId: applicant.id
      } });
      await tx.spotProcurement.update({ where: { id: row.id }, data: { currentVersionId: version.id } });
      return row;
    });
    const route = `/spot-procurements/${historical.id}`;
    expect((await request(`${route}/submission`, applicant, {})).status).toBe(201);
    const materialView = await request(route, materialDirector);
    expect((await request(`${route}/approval`, materialDirector, { decision: "approve", ...materialView.body.reviewApprovalContext })).status).toBe(201);
    const managerView = await request(route, secondManager);
    expect((await request(`${route}/approval`, firstManager, { decision: "approve", ...managerView.body.reviewApprovalContext })).status).toBe(403);
    expect((await request(`${route}/approval`, secondManager, { decision: "approve", ...managerView.body.reviewApprovalContext })).status).toBe(201);
    const approved = await request(route, applicant);
    expect(approved.body.procurement.project.id).toBe(second);
    const paymentRoute = `/spot-procurement-payments/${approved.body.payments[0].id}`;
    const paymentDraft = await request(paymentRoute, applicant);
    expect(paymentDraft.body.payment.project.id).toBe(second);
    expect((await request(paymentRoute, firstManager)).status).toBe(403);
    expect(await request(`${paymentRoute}/draft`, applicant, {
      paymentType: "company_direct", merchantName: "合成商户", payeeName: "合成商户",
      paymentLines: [{ procurementLineId: paymentDraft.body.procurementMaterials[0].id, paymentQuantity: "10", unitPrice: "10", expectedInvoiceCondition: "no_invoice" }],
      channels: [{ channelType: "bank_transfer", accountName: "合成商户", accountNumber: "622200001234", bankName: "合成银行", isPrimary: true }],
      paymentMethods: ["bank_transfer"], attachments: [], settlementAmountCents: "10000", supplierBalanceAmountCents: "0",
      paymentPath: "supplier_direct", paymentMethod: "bank_transfer", payeeAccountName: "合成商户", payeeBankName: "合成银行", payeeBankAccount: "622200001234", expectedPaymentAt: "2026-12-31"
    }, "PATCH")).toMatchObject({ status: 200 });
    await db.user.update({ where: { id: secondManager.id }, data: { isActive: false } });
    try {
      expect(await request(`${paymentRoute}/submission`, applicant, {})).toMatchObject({ status: 400, body: { message: expect.stringContaining("项目经理") } });
    } finally {
      await db.user.update({ where: { id: secondManager.id }, data: { isActive: true } });
    }
    expect(await request(`${paymentRoute}/submission`, applicant, {})).toMatchObject({ status: 201 });
    const projectFinance = await person("finance_staff", [second]);
    expect(await request(`${paymentRoute}/payer`, projectFinance, { companyEntityId: company, paymentMethods: ["bank_transfer"] }, "PATCH")).toMatchObject({ status: 200 });
    expect((await request(`${paymentRoute}/approval`, director, { decision: "approve" })).status).toBe(403);
    expect(await request(`${paymentRoute}/approval`, materialDirector, { decision: "approve" })).toMatchObject({ status: 201 });
    expect((await request(`${paymentRoute}/approval`, firstManager, { decision: "approve" })).status).toBe(403);
    for (const reviewer of [secondManager, financeDirector, chairman]) {
      expectStatus(await request(`${paymentRoute}/approval`, reviewer, { decision: "approve" }), 201);
    }
    expect((await request(paymentRoute, projectFinance)).body.payment.project.id).toBe(second);
  });

  it("跨项目任职合并项目范围，新项目自动进入公司范围，停用项目不能发起业务", async () => {
    const multi = await person("employee", [first, second]);
    expect(ids((await request("/projects", multi)).body)).toEqual([first, second].sort());
    const created = await app.get(PrismaService).project.create({ data: { code: randomUUID(), name: "合成后建项目" } });
    expect(ids((await request("/projects", companyContract)).body)).toContain(created.id);
    expect(ids((await request("/spot-procurements/create-project-options", materialDirector)).body)).toContain(created.id);
    expect(ids((await request("/spot-procurements/create-project-options", materialStaff)).body)).not.toContain(created.id);
    const materialPosition = await app.get(PrismaService).position.findUniqueOrThrow({ where: { key: "material_staff" } });
    await app.get(PrismaService).userPosition.create({ data: { userId: materialStaff.id, positionId: materialPosition.id, projectId: created.id } });
    expect(ids((await request("/spot-procurements/create-project-options", materialStaff)).body)).toContain(created.id);
    expect(ids((await request("/projects", multi)).body)).not.toContain(created.id);
    const rosterOnly = await person("employee", []);
    await app.get(PrismaService).projectRosterMember.create({ data: { projectId: second, userId: rosterOnly.id } });
    expect(ids((await request("/projects", rosterOnly)).body)).toEqual([second]);
    expect(ids((await request("/general-procurements/create-options", rosterOnly)).body.projects)).toEqual([second]);
    expect((await request(`/spot-procurements/capabilities?projectId=${second}`, rosterOnly)).body.canCreate).not.toBe(true);
    const historical = await seedHistoricalProcurement(created.id, director, "合成无经理历史申请");
    const submission = await request(`/general-procurements/${historical.id}/submission`, director, { revision: 1 });
    expect(submission).toMatchObject({ status: 400, body: { message: expect.stringContaining("项目经理") } });
    const current = await request("/general-procurements", director, newProcurement(created.id, "合成无经理项目申请"));
    expectStatus(current, 201);
    const currentRoute = `/general-procurements/${current.body.id}`;
    expect(await request(`${currentRoute}/submission`, director, { revision: 1 }))
      .toMatchObject({ status: 201, body: { status: "approval_pending", revision: 2 } });
    expect(await request(currentRoute, director)).toMatchObject({ status: 200, body: {
      approvals: [expect.objectContaining({ nodes: [
        { name: "综合部主管", approved: false }, { name: "项目经理", approved: false }
      ] })]
    } });
    for (const [actor, projectId] of [[employee, second], [director, inactive]] as const) {
      expect((await request("/general-procurements", actor, newProcurement(projectId, "合成越界申请"))).status).toBe(403);
    }
  });

  it("综合采购在乙项目提交后只有乙项目经理能审批，甲项目经理不能看到待办或代批", async () => {
    const { id } = await seedHistoricalProcurement(second, materialDirector, "合成乙项目采购");
    const route = `/general-procurements/${id}`;
    expect((await request(`${route}/submission`, materialDirector, { revision: 1 })).status).toBe(201);
    expect((await request(`${route}/review`, director, { revision: 2, decision: "approve" })).status).toBe(201);
    const denied = await request(`${route}/review`, firstManager, { revision: 3, decision: "approve" });
    expect(denied.status).toBe(403);
    const todo = await request("/me/work-items", firstManager);
    expect(todo.body.approvalCenter.pendingApproval).not.toEqual(expect.arrayContaining([expect.objectContaining({ businessId: id })]));
    expect((await request(`${route}/review`, secondManager, { revision: 3, decision: "approve" })).status).toBe(201);
    expect((await request(`${route}/review`, chairman, { revision: 4, decision: "approve" })).status).toBe(201);
    expect((await request(route, director)).body).toMatchObject({ projectId: second, status: "approved_pending_archive" });
    const file = await upload(`${route}/archive-file-uploads`, director);
    expect((await request(`${route}/archive`, director, { revision: 5, fileId: file.id, note: "合成归档依据" })).status).toBe(201);
    const payment = { claimType: "incidental_expense", incidentalExpenseCategory: "procurement_office_supplies", generalProcurementId: id,
      generalProcurementRequestKey: randomUUID(), companyEntityId: company, projectId: second, reason: "合成乙项目采购请款", requestedAmountCents: "10000", payeeName: "合成供应商" };
    expect((await request("/expense-claims", director, { ...payment, projectId: first })).status).toBe(400);
    const claim = await request("/expense-claims", director, payment);
    expect(claim.status).toBe(201);
    const claimRoute = `/expense-claims/${claim.body.id}`;
    const deputyGeneralManager = await person("deputy_general_manager", [null]);
    {
      const sigForm = new FormData();
      sigForm.append("file", new Blob([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAen63NgAAAAASUVORK5CYII=", "base64")], { type: "image/png" }), "合成签名.png");
      expect((await fetch(`${base}/me/signature/canvas`, { method: "POST", headers: { authorization: `Bearer ${deputyGeneralManager.token}` }, body: sigForm })).status).toBe(201);
    }
    expect((await request(`${claimRoute}/submission`, director, {})).status).toBe(201);
    const managerView = await request(claimRoute, secondManager);
    expectStatus(managerView, 200);
    const approvalInstanceId = managerView.body.approval.approvalInstanceId;
    expect((await request(`${claimRoute}/approval`, firstManager, {
      decision: "approve", approvalInstanceId, approvalDutyIndex: 1
    })).status).toBe(403);
    for (const [reviewer, approvalDutyIndex] of [[financeDirector, 2], [deputyGeneralManager, 3], [chairman, 4], [secondManager, 1], [director, 0]] as const) {
      expectStatus(await request(`${claimRoute}/approval`, reviewer, {
        decision: "approve", approvalInstanceId, approvalDutyIndex,
        ...(reviewer.id === director.id ? { selfReviewReason: "按已归档采购办理", confirmationPassword: password } : {})
      }), 201);
    }
    expect((await request(claimRoute, director)).body).toMatchObject({ projectId: second, status: "approved_pending_payment", companyPayableAmountCents: "10000" });
  });

  (process.env.RUN_PROJECT_BUSINESS_SCOPE_BROWSER === "1" ? it : it.skip)("电脑和手机真实页面的项目下拉与岗位权限一致", async () => {
    await new Promise<void>((done, reject) => {
      const env: NodeJS.ProcessEnv = { ...process.env, PROJECT_SCOPE_API: base,
        PROJECT_SCOPE_SESSIONS: JSON.stringify({ chairman: sessions.get(chairman.id), employee: sessions.get(employee.id), materialStaff: sessions.get(materialStaff.id) }) };
      delete env.JEST_WORKER_ID;
      delete env.PROJECT_BUSINESS_SCOPE_FIXTURE_DATABASE_URL;
      const child = spawn("pnpm", ["exec", "playwright", "test", "--config", "playwright.project-business-scope.config.ts"], { cwd: resolve(__dirname, "../../../../apps/web-admin"), env, stdio: "inherit" });
      child.on("error", reject);
      child.on("exit", (code) => code === 0 ? done() : reject(new Error("多项目真实浏览器验收失败")));
    });
  }, 240_000);
});
