import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { hash } from "bcryptjs";
import { randomUUID } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { apiJsonReplacer } from "../api-json-replacer";
import { AppModule } from "../app.module";
import { ApprovalSmsService } from "../approval/approval-sms.service";
import { PrismaService } from "../database/prisma.service";
import { OperatingSourceReplayService } from "../operating-ledger/operating-source-replay.service";
import { createApiValidationPipe } from "../validation/api-validation";

const enabled = process.env.RUN_SIMPLE_TAKEOVER_CORRECTION_PG16 === "1";

const ALL_ROLES = [
  "contract_staff",
  "contract_director",
  "finance_staff",
  "finance_accountant",
  "finance_director",
  "project_manager",
  "super_admin"
] as const;

type Role = (typeof ALL_ROLES)[number];
type Actor = { id: string; phone: string; token: string };

const describePg = enabled ? describe : describe.skip;

describePg("历史合同简易接管期初已付金额更正（真实迁移 PostgreSQL 16 + 重放核验）", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let baseUrl: string;
  let projectId: string;
  let companyEntityId: string;
  let companyName: string;
  let otherProjectFinanceDirector: Actor;
  let secondFinanceDirector: Actor;
  const password = `Pass-${randomUUID().slice(0, 8)}!`;
  const actors = {} as Record<Role, Actor>;

  async function api<T = Record<string, unknown>>(
    role: Role,
    path: string,
    method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
    body?: unknown
  ): Promise<{ status: number; body: T }> {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${actors[role].token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" })
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const text = await res.text();
    return {
      status: res.status,
      body: (text ? JSON.parse(text) : {}) as T
    };
  }

  async function createMinimalPdf(label: string): Promise<Buffer> {
    const doc = await PDFDocument.create();
    const page = doc.addPage([200, 120]);
    const ascii = label.replace(/[^\x20-\x7e]/gu, "") || "PDF";
    page.drawText(`Doc-${ascii}-${randomUUID().slice(0, 6)}`, { x: 16, y: 60, size: 12 });
    return Buffer.from(await doc.save());
  }

  async function uploadSignedScan(role: Role, takeoverId: string, label: string) {
    const pdf = await createMinimalPdf(label);
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(pdf)], { type: "application/pdf" }), `${label}.pdf`);
    const res = await fetch(`${baseUrl}/contract-takeovers/simple/${takeoverId}/files`, {
      method: "POST",
      headers: { authorization: `Bearer ${actors[role].token}` },
      body: form
    });
    const body = (await res.json()) as { fileId: string };
    return { status: res.status, body };
  }

  async function uploadEvidencePdf(role: Role, takeoverId: string, label: string) {
    const pdf = await createMinimalPdf(`corr-${label}`);
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(pdf)], { type: "application/pdf" }), `corr-${label}.pdf`);
    const res = await fetch(
      `${baseUrl}/contract-takeovers/simple/${takeoverId}/opening-paid-corrections/files`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${actors[role].token}` },
        body: form
      }
    );
    const text = await res.text();
    return {
      status: res.status,
      body: (text ? JSON.parse(text) : {}) as { fileId: string; originalName?: string; message?: string }
    };
  }

  async function createAndApproveTakeover(input: {
    name: string;
    contractTypeKey: string;
    contractRelationship: "in_ledger" | "affiliate" | "upward";
    amountYuan: number;
    settledYuan: number;
    paidYuan: number;
  }) {
    const isUpward = input.contractRelationship === "upward";
    const created = await api<{ takeover: { id: string } }>(
      "contract_staff",
      "/contract-takeovers/simple",
      "POST",
      {
        projectId,
        form: {
          contractName: input.name,
          contractNo: `HT-CORR-${randomUUID().slice(0, 6).toUpperCase()}`,
          contractTypeKey: input.contractTypeKey,
          contractRelationship: input.contractRelationship,
          ...(isUpward
            ? { partyB: { companyId: companyEntityId, name: companyName } }
            : {
                partyA: { companyId: companyEntityId, name: companyName },
                partyB: { name: `${input.name}往来单位`, contactName: "张经理", contactPhone: "13900001111" }
              }),
          amountYuan: input.amountYuan,
          taxRatePercent: isUpward ? "9" : "13",
          invoiceType: isUpward ? "增值税专用发票" : "vat_special",
          pricingMode: "fixed_unit_price",
          signDate: "2025-05-01",
          paymentTermsText: "按月对账结算后30日内支付"
        }
      }
    );
    if (created.status !== 201) {
      throw new Error(`create takeover failed: ${created.status} ${JSON.stringify(created.body)}`);
    }
    const takeoverId = created.body.takeover.id;

    const scan = await uploadSignedScan("contract_staff", takeoverId, input.name);
    expect(scan.status).toBe(201);

    const submitted = await api(
      "contract_staff",
      `/contract-takeovers/simple/${takeoverId}/submit-review`,
      "POST"
    );
    expect(submitted.status).toBe(201);

    const finConfirm = await api(
      "finance_staff",
      `/contract-takeovers/simple/${takeoverId}/finance-confirm`,
      "POST",
      {
        historicalSettledYuan: input.settledYuan,
        historicalPaidYuan: input.paidYuan,
        confirmationPassword: password
      }
    );
    if (finConfirm.status !== 201) {
      throw new Error(`finance-confirm failed: ${finConfirm.status} ${JSON.stringify(finConfirm.body)}`);
    }

    const approved = await api<{
      takeover: { id: string; contractId: string; takeoverStatus: string };
    }>("contract_director", `/contract-takeovers/simple/${takeoverId}/approve-review`, "POST", {
      confirmationPassword: password
    });
    if (approved.status !== 201) {
      throw new Error(`approve-review failed: ${approved.status} ${JSON.stringify(approved.body)}`);
    }
    expect(approved.body.takeover.takeoverStatus).toBe("confirmed");
    return approved.body.takeover;
  }

  beforeAll(async () => {
    const mockSms = {
      available: jest.fn(() => true),
      send: jest.fn(async () => ({ sent: true }))
    };

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule]
    })
      .overrideProvider(ApprovalSmsService)
      .useValue(mockSms)
      .compile();

    app = moduleRef.createNestApplication({ logger: false });
    app.getHttpAdapter().getInstance().set("json replacer", apiJsonReplacer);
    app.useGlobalPipes(createApiValidationPipe());
    await app.listen(0, "127.0.0.1");
    baseUrl = await app.getUrl();
    prisma = app.get(PrismaService);

    const suffix = randomUUID().slice(0, 8);
    const project = await prisma.project.create({
      data: {
        code: `SIMP-CORR-${suffix}`,
        name: `期初已付更正真库验证项目-${suffix}`,
        operatingLedgerEffectiveDate: new Date("2026-06-01T00:00:00.000Z")
      }
    });
    projectId = project.id;

    const company = await prisma.companyEntity.create({
      data: {
        name: `云南建工更正验证签约主体-${suffix}`,
        unifiedSocialCreditCode: `91530100${suffix.toUpperCase()}01`,
        dataStatus: "complete",
        isActive: true
      }
    });
    companyEntityId = company.id;
    companyName = company.name;

    const passwordHash = await hash(password, 4);
    for (const role of ALL_ROLES) {
      const phone = `198${randomUUID().replace(/\D/gu, "").slice(0, 8)}`;
      const user = await prisma.user.create({
        data: {
          name: `PG-${role}-${suffix}`,
          phone,
          passwordHash,
          mustChangePassword: false,
          isActive: true
        }
      });
      const position = await prisma.position.upsert({
        where: { key: role },
        create: { key: role, name: role },
        update: {}
      });
      await prisma.userPosition.create({
        data: {
          userId: user.id,
          positionId: position.id,
          ...(role === "project_manager" ? { projectId } : {})
        }
      });
      if (role !== "super_admin") {
        await prisma.projectRosterMember.create({
          data: { projectId, userId: user.id }
        });
      }

      const login = await fetch(`${baseUrl}/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ phone, password })
      });
      expect(login.status).toBe(201);
      const session = (await login.json()) as { tokens: { accessToken: string } };
      actors[role] = { id: user.id, phone, token: session.tokens.accessToken };
    }

    // 额外创建：1) 仅属于另一项目的项目级 finance_director（无当前项目权限）；2) 第二位全局 finance_director
    const otherProject = await prisma.project.create({
      data: {
        code: `SIMP-OTHER-${suffix}`,
        name: `无关隔离项目-${suffix}`
      }
    });
    const fdPosition = await prisma.position.findUniqueOrThrow({ where: { key: "finance_director" } });
    const createExtraDirector = async (tag: string, scopedProjectId: string | null) => {
      const phone = `197${randomUUID().replace(/\D/gu, "").slice(0, 8)}`;
      const user = await prisma.user.create({
        data: {
          name: `PG-fd-${tag}-${suffix}`,
          phone,
          passwordHash,
          mustChangePassword: false,
          isActive: true
        }
      });
      await prisma.userPosition.create({
        data: {
          userId: user.id,
          positionId: fdPosition.id,
          ...(scopedProjectId ? { projectId: scopedProjectId } : {})
        }
      });
      if (scopedProjectId) {
        await prisma.projectRosterMember.create({ data: { projectId: scopedProjectId, userId: user.id } });
      } else {
        await prisma.projectRosterMember.create({ data: { projectId, userId: user.id } });
      }
      const login = await fetch(`${baseUrl}/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ phone, password })
      });
      expect(login.status).toBe(201);
      const session = (await login.json()) as { tokens: { accessToken: string } };
      return { id: user.id, phone, token: session.tokens.accessToken };
    };
    otherProjectFinanceDirector = await createExtraDirector("other-proj", otherProject.id);
    secondFinanceDirector = await createExtraDirector("second-global", null);

    // Configure project's construction enterprise & participating company.
    const effectiveFrom = new Date("2025-01-01T00:00:00.000Z");
    const creditCode = `91530100${suffix.toUpperCase()}99`;
    const party = await prisma.businessParty.create({
      data: {
        name: `云南建工更正验证施工企业-${suffix}`,
        normalizedName: `云南建工更正验证施工企业-${suffix}`,
        unifiedSocialCreditCode: creditCode,
        createdByUserId: actors.contract_staff.id
      }
    });
    const partyVersion = await prisma.businessPartyVersion.create({
      data: {
        businessPartyId: party.id,
        versionNo: 1,
        createdByUserId: actors.contract_staff.id,
        snapshot: { name: party.name, unifiedSocialCreditCode: creditCode }
      }
    });
    await prisma.projectAffiliateAssignment.create({
      data: {
        projectId,
        businessPartyId: party.id,
        businessPartyVersionId: partyVersion.id,
        affiliateNameSnapshot: party.name,
        affiliateCreditCodeSnapshot: creditCode,
        effectiveFrom,
        changeReason: "PG16 更正测试施工企业",
        assignedByUserId: actors.contract_staff.id
      }
    });
    const companyVersion = await prisma.companyEntityVersion.create({
      data: {
        companyEntityId,
        versionNo: 1,
        name: company.name,
        unifiedSocialCreditCode: company.unifiedSocialCreditCode!,
        isActive: true,
        action: "create",
        actorUserId: actors.contract_staff.id
      }
    });
    await prisma.companyEntity.update({
      where: { id: companyEntityId },
      data: { currentVersionNo: 1 }
    });
    await prisma.projectParticipatingCompany.create({
      data: {
        projectId,
        companyEntityId,
        companyEntityVersionId: companyVersion.id,
        companyNameSnapshot: company.name,
        companyCreditCodeSnapshot: company.unifiedSocialCreditCode!,
        effectiveFrom,
        changeReason: "PG16 更正测试参与公司",
        addedByUserId: actors.contract_staff.id
      }
    });
  }, 60_000);

  afterAll(async () => {
    await app?.close();
  });

  it("覆盖表内结算类/通用类(原为0)/对上合同全链路更正、权限隔离、文件独占、驳回重提、不改银行余额与经营总账零差异重放", async () => {
    const suffix = randomUUID().slice(0, 6);

    // 1. 表内结算类历史合同：总额 200,000，已结 100,000，已付 60,000
    const settlementTakeover = await createAndApproveTakeover({
      name: `已付更正-表内结算-${suffix}`,
      contractTypeKey: "material_purchase",
      contractRelationship: "in_ledger",
      amountYuan: 200000,
      settledYuan: 100000,
      paidYuan: 60000
    });

    // 会计只读、超级管理员与非财务角色禁止上传/发起
    expect((await uploadEvidencePdf("finance_accountant", settlementTakeover.id, "acc")).status).toBe(403);
    expect((await uploadEvidencePdf("contract_staff", settlementTakeover.id, "cs")).status).toBe(403);
    expect((await uploadEvidencePdf("super_admin", settlementTakeover.id, "sa")).status).toBe(403);

    const accList = await api<{ canSubmit: boolean; canReview: boolean }>(
      "finance_accountant",
      `/contract-takeovers/simple/${settlementTakeover.id}/opening-paid-corrections`
    );
    expect(accList.status).toBe(200);
    expect(accList.body.canSubmit).toBe(false);
    expect(accList.body.canReview).toBe(false);

    // 附件必填 & 禁止使用他人上传文件
    const dirFile = await uploadEvidencePdf("finance_director", settlementTakeover.id, "dir-only");
    expect(dirFile.status).toBe(201);
    const wrongOwner = await api(
      "finance_staff",
      `/contract-takeovers/simple/${settlementTakeover.id}/opening-paid-corrections`,
      "POST",
      {
        correctedHistoricalPaidCents: "13000000",
        reason: "尝试冒用他人附件",
        attachmentFileId: dirFile.body.fileId,
        applicationIdempotencyKey: `wrong-owner-${suffix}`
      }
    );
    expect(wrongOwner.status).toBe(403);

    // 固定总价超额拦截（200,001 > 200,000）
    const ev1 = await uploadEvidencePdf("finance_staff", settlementTakeover.id, "s1");
    expect(ev1.status).toBe(201);
    const overCap = await api(
      "finance_staff",
      `/contract-takeovers/simple/${settlementTakeover.id}/opening-paid-corrections`,
      "POST",
      {
        correctedHistoricalPaidCents: "20000100",
        reason: "尝试超合同总额更正",
        attachmentFileId: ev1.body.fileId,
        applicationIdempotencyKey: `over-cap-${suffix}`
      }
    );
    expect(overCap.status).toBe(400);

    // 出纳发起更正：60,000 -> 130,000
    const subReject = await api<{ id: string; status: string }>(
      "finance_staff",
      `/contract-takeovers/simple/${settlementTakeover.id}/opening-paid-corrections`,
      "POST",
      {
        correctedHistoricalPaidCents: "13000000",
        reason: "初次补录遗漏付款（先测试驳回）",
        attachmentFileId: ev1.body.fileId,
        applicationIdempotencyKey: `pg16-corr-reject-${suffix}`
      }
    );
    expect(subReject.status).toBe(201);
    expect(subReject.body.status).toBe("submitted");

    // 首页待办聚合到 /历史合同接管?takeoverId=...
    const directorTodo = await api<{
      queues: { pending: Array<{ businessType?: string; businessId?: string; id?: string; targetPath: string }> };
    }>("finance_director", "/me/work-items");
    expect(directorTodo.status).toBe(200);
    const todoItem = directorTodo.body.queues.pending.find(
      (item) =>
        item.businessId === subReject.body.id ||
        item.id === `takeover-correction:${subReject.body.id}` ||
        item.targetPath === `/历史合同接管?takeoverId=${encodeURIComponent(settlementTakeover.id)}`
    );
    expect(todoItem?.targetPath).toBe(
      `/历史合同接管?takeoverId=${encodeURIComponent(settlementTakeover.id)}`
    );

    // 出纳与超管均不可复核
    expect(
      (
        await api(
          "finance_staff",
          `/contract-takeovers/simple/${settlementTakeover.id}/opening-paid-corrections/${subReject.body.id}/review`,
          "POST",
          { decision: "approve", confirmationPassword: password }
        )
      ).status
    ).toBe(403);
    expect(
      (
        await api(
          "super_admin",
          `/contract-takeovers/simple/${settlementTakeover.id}/opening-paid-corrections/${subReject.body.id}/review`,
          "POST",
          { decision: "approve", confirmationPassword: password }
        )
      ).status
    ).toBe(403);

    // 财务主管驳回（无原因被拒，有原因成功驳回）
    expect(
      (
        await api(
          "finance_director",
          `/contract-takeovers/simple/${settlementTakeover.id}/opening-paid-corrections/${subReject.body.id}/review`,
          "POST",
          { decision: "reject" }
        )
      ).status
    ).toBe(400);
    const rej = await api<{ status: string }>(
      "finance_director",
      `/contract-takeovers/simple/${settlementTakeover.id}/opening-paid-corrections/${subReject.body.id}/review`,
      "POST",
      { decision: "reject", reviewComment: "回单模糊请重新上传清晰版" }
    );
    expect(rej.status).toBe(201);
    expect(rej.body.status).toBe("rejected");

    // 已绑定过驳回单的旧文件不可复用（真实跨表独占文件检查）
    const reuseFile = await api(
      "finance_staff",
      `/contract-takeovers/simple/${settlementTakeover.id}/opening-paid-corrections`,
      "POST",
      {
        correctedHistoricalPaidCents: "13000000",
        reason: "复用旧附件应被拦截",
        attachmentFileId: ev1.body.fileId,
        applicationIdempotencyKey: `reuse-file-${suffix}`
      }
    );
    expect(reuseFile.status).toBe(400);

    // 上传新清晰回单重提 60,000 -> 130,000 并由财务主管密码复核通过
    const ev2 = await uploadEvidencePdf("finance_staff", settlementTakeover.id, "s2");
    expect(ev2.status).toBe(201);
    const sub1 = await api<{ id: string; status: string }>(
      "finance_staff",
      `/contract-takeovers/simple/${settlementTakeover.id}/opening-paid-corrections`,
      "POST",
      {
        correctedHistoricalPaidCents: "13000000",
        reason: "补录接管前遗漏的 70,000 元银行转账",
        attachmentFileId: ev2.body.fileId,
        applicationIdempotencyKey: `pg16-corr-s1-${suffix}`
      }
    );
    expect(sub1.status).toBe(201);

    const app1 = await api<{ id: string; status: string }>(
      "finance_director",
      `/contract-takeovers/simple/${settlementTakeover.id}/opening-paid-corrections/${sub1.body.id}/review`,
      "POST",
      { decision: "approve", confirmationPassword: password, reviewComment: "银行回单核对无误" }
    );
    expect(app1.status).toBe(201);
    expect(app1.body.status).toBe("confirmed");

    // 幂等重放越权与多人冲突验证（PG16 真库）
    const callAsActor = async (actor: Actor, path: string, body: unknown) => {
      const res = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${actor.token}`,
          "content-type": "application/json"
        },
        body: JSON.stringify(body)
      });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    // 1) 无本项目可见权的他项目财务主管重放已通过更正（不传密码或传密码）必须 403，不得泄漏任何记录内容
    const idorApprove = await callAsActor(
      otherProjectFinanceDirector,
      `/contract-takeovers/simple/${settlementTakeover.id}/opening-paid-corrections/${sub1.body.id}/review`,
      { decision: "approve" }
    );
    expect(idorApprove.status).toBe(403);
    expect(idorApprove.body.reason).toBeUndefined();
    const idorReject = await callAsActor(
      otherProjectFinanceDirector,
      `/contract-takeovers/simple/${settlementTakeover.id}/opening-paid-corrections/${sub1.body.id}/review`,
      { decision: "reject", reviewComment: "尝试越权重放" }
    );
    expect(idorReject.status).toBe(403);

    // 2) 他项目财务主管携带已有幂等键提交 -> 403；本项目另一合法财务携带他人幂等键 -> 409
    const idorSubmit = await callAsActor(
      otherProjectFinanceDirector,
      `/contract-takeovers/simple/${settlementTakeover.id}/opening-paid-corrections`,
      {
        correctedHistoricalPaidCents: "13000000",
        reason: "补录接管前遗漏的 70,000 元银行转账",
        attachmentFileId: ev2.body.fileId,
        applicationIdempotencyKey: `pg16-corr-s1-${suffix}`
      }
    );
    expect(idorSubmit.status).toBe(403);
    const foreignKeySubmit = await callAsActor(
      secondFinanceDirector,
      `/contract-takeovers/simple/${settlementTakeover.id}/opening-paid-corrections`,
      {
        correctedHistoricalPaidCents: "13000000",
        reason: "补录接管前遗漏的 70,000 元银行转账",
        attachmentFileId: ev2.body.fileId,
        applicationIdempotencyKey: `pg16-corr-s1-${suffix}`
      }
    );
    expect(foreignKeySubmit.status).toBe(409);

    // 3) 本项目另一财务主管重复 approve 已由他人复核的更正单 -> 409；原复核人本人重复 approve -> 201 repeated=true
    const secondDirApprove = await callAsActor(
      secondFinanceDirector,
      `/contract-takeovers/simple/${settlementTakeover.id}/opening-paid-corrections/${sub1.body.id}/review`,
      { decision: "approve", confirmationPassword: password }
    );
    expect(secondDirApprove.status).toBe(409);
    const sameDirReplay = await api<{ repeated: boolean; status: string }>(
      "finance_director",
      `/contract-takeovers/simple/${settlementTakeover.id}/opening-paid-corrections/${sub1.body.id}/review`,
      "POST",
      { decision: "approve", confirmationPassword: password }
    );
    expect(sameDirReplay.status).toBe(201);
    expect(sameDirReplay.body.repeated).toBe(true);
    expect(sameDirReplay.body.status).toBe("confirmed");

    // 校验落表真值：ContractTakeover / HT-OPEN / BalanceAccount / BalanceEntry / draftData / 银行账户不动
    const tkAfter1 = await prisma.contractTakeover.findUniqueOrThrow({
      where: { id: settlementTakeover.id }
    });
    expect(tkAfter1.historicalPaidCents).toBe(10_000_000n);
    expect(tkAfter1.historicalAdvancePaidCents).toBe(3_000_000n);
    const htOpen1 = await prisma.settlement.findUniqueOrThrow({
      where: { id: tkAfter1.historicalInitialSettlementId! }
    });
    expect(htOpen1.paidAmountCents).toBe(10_000_000n);
    expect(htOpen1.status).toBe("paid");
    const advAcc1 = await prisma.contractTakeoverBalanceAccount.findFirstOrThrow({
      where: { takeoverId: settlementTakeover.id, balanceType: "historical_advance" }
    });
    expect(advAcc1.balanceCents).toBe(3_000_000n);
    const advEntries1 = await prisma.contractTakeoverBalanceEntry.findMany({
      where: { accountId: advAcc1.id, entryKind: "correction" }
    });
    expect(advEntries1).toHaveLength(1);
    expect(advEntries1[0].amountCents).toBe(3_000_000n);

    // 确认绝不产生任何银行账户或资金流水变动
    expect(await prisma.fundMovement.count()).toBe(0);
    expect(await prisma.fundAccountBalanceRegistration.count()).toBe(0);

    // 调减更正：130,000 -> 80,000（核减 30,000 预付 + 20,000 结算已付，HT-OPEN 回退为 partially_paid）
    const ev3 = await uploadEvidencePdf("finance_staff", settlementTakeover.id, "s3");
    const sub2 = await api<{ id: string }>(
      "finance_staff",
      `/contract-takeovers/simple/${settlementTakeover.id}/opening-paid-corrections`,
      "POST",
      {
        correctedHistoricalPaidCents: "8000000",
        reason: "冲销重复统计的 50,000 元",
        attachmentFileId: ev3.body.fileId,
        applicationIdempotencyKey: `pg16-corr-s2-${suffix}`
      }
    );
    expect(sub2.status).toBe(201);
    const app2 = await api<{ status: string }>(
      "finance_director",
      `/contract-takeovers/simple/${settlementTakeover.id}/opening-paid-corrections/${sub2.body.id}/review`,
      "POST",
      { decision: "approve", confirmationPassword: password, reviewComment: "同意核减" }
    );
    expect(app2.status).toBe(201);
    expect(app2.body.status).toBe("confirmed");

    const htOpen2 = await prisma.settlement.findUniqueOrThrow({
      where: { id: tkAfter1.historicalInitialSettlementId! }
    });
    expect(htOpen2.paidAmountCents).toBe(8_000_000n);
    expect(htOpen2.status).toBe("partially_paid");
    const advAcc2 = await prisma.contractTakeoverBalanceAccount.findFirstOrThrow({
      where: { takeoverId: settlementTakeover.id, balanceType: "historical_advance" }
    });
    expect(advAcc2.balanceCents).toBe(0n);

    // 2. 通用类历史合同且接管时已付为 0：首次调增 0 -> 25,000（财务主管自审），再调减 25,000 -> 10,000
    const genericTakeover = await createAndApproveTakeover({
      name: `已付更正-通用类-${suffix}`,
      contractTypeKey: "other_service",
      contractRelationship: "in_ledger",
      amountYuan: 80000,
      settledYuan: 0,
      paidYuan: 0
    });
    const evG1 = await uploadEvidencePdf("finance_director", genericTakeover.id, "g1");
    expect(evG1.status).toBe(201);
    const subG1 = await api<{ id: string }>(
      "finance_director",
      `/contract-takeovers/simple/${genericTakeover.id}/opening-paid-corrections`,
      "POST",
      {
        correctedHistoricalPaidCents: "2500000",
        reason: "补录接管时遗漏的通用服务预付款 25,000 元",
        attachmentFileId: evG1.body.fileId,
        applicationIdempotencyKey: `pg16-corr-g1-${suffix}`
      }
    );
    expect(subG1.status).toBe(201);
    // 自审未填自审原因应被拦
    expect(
      (
        await api(
          "finance_director",
          `/contract-takeovers/simple/${genericTakeover.id}/opening-paid-corrections/${subG1.body.id}/review`,
          "POST",
          { decision: "approve", confirmationPassword: password }
        )
      ).status
    ).toBe(400);
    const appG1 = await api<{ status: string }>(
      "finance_director",
      `/contract-takeovers/simple/${genericTakeover.id}/opening-paid-corrections/${subG1.body.id}/review`,
      "POST",
      {
        decision: "approve",
        confirmationPassword: password,
        selfReviewReason: "当前项目无其他财务人员，财务主管核对回单后自审生效"
      }
    );
    expect(appG1.status).toBe(201);
    expect(appG1.body.status).toBe("confirmed");

    const evG2 = await uploadEvidencePdf("finance_staff", genericTakeover.id, "g2");
    const subG2 = await api<{ id: string }>(
      "finance_staff",
      `/contract-takeovers/simple/${genericTakeover.id}/opening-paid-corrections`,
      "POST",
      {
        correctedHistoricalPaidCents: "1000000",
        reason: "核减 15,000 元重复计入的历史费用",
        attachmentFileId: evG2.body.fileId,
        applicationIdempotencyKey: `pg16-corr-g2-${suffix}`
      }
    );
    expect(subG2.status).toBe(201);
    expect(
      (
        await api<{ status: string }>(
          "finance_director",
          `/contract-takeovers/simple/${genericTakeover.id}/opening-paid-corrections/${subG2.body.id}/review`,
          "POST",
          { decision: "approve", confirmationPassword: password }
        )
      ).body.status
    ).toBe("confirmed");

    // 3. 对上合同历史已收更正：50,000 -> 30,000
    const upwardTakeover = await createAndApproveTakeover({
      name: `已收更正-对上-${suffix}`,
      contractTypeKey: "professional_subcontract",
      contractRelationship: "upward",
      amountYuan: 300000,
      settledYuan: 100000,
      paidYuan: 50000
    });
    const evU1 = await uploadEvidencePdf("finance_staff", upwardTakeover.id, "u1");
    const subU1 = await api<{ id: string }>(
      "finance_staff",
      `/contract-takeovers/simple/${upwardTakeover.id}/opening-paid-corrections`,
      "POST",
      {
        correctedHistoricalPaidCents: "3000000",
        reason: "核减误计入的 20,000 元非本合同回款",
        attachmentFileId: evU1.body.fileId,
        applicationIdempotencyKey: `pg16-corr-u1-${suffix}`
      }
    );
    expect(subU1.status).toBe(201);
    expect(
      (
        await api<{ status: string }>(
          "finance_director",
          `/contract-takeovers/simple/${upwardTakeover.id}/opening-paid-corrections/${subU1.body.id}/review`,
          "POST",
          { decision: "approve", confirmationPassword: password }
        )
      ).body.status
    ).toBe("confirmed");

    // 确认全程不写任何资金流水、不改任何银行余额
    expect(await prisma.fundMovement.count()).toBe(0);
    expect(await prisma.fundAccountBalanceRegistration.count()).toBe(0);

    // 4. 经营总账全量重放核验：contract_takeover_historical_payment 必须零差异
    // OperatingSourceReplayService.compareProject 读取入口要求项目级财务成员记录
    await prisma.projectMember.create({
      data: {
        projectId,
        userId: actors.finance_director.id,
        positionKey: "finance_director"
      }
    });
    const replay = app.get(OperatingSourceReplayService);
    const report = await replay.compareProject(projectId, actors.finance_director.id);
    const paidSourceDiffs = report.differences.filter(
      (d) => d.sourceType === "contract_takeover_historical_payment"
    );
    expect(paidSourceDiffs).toEqual([]);
    expect(report.consistent).toBe(true);
  }, 180_000);
});
