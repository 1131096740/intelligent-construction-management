import "reflect-metadata";

import { NestFactory } from "@nestjs/core";
import { chinaDateOnly } from "@jiangkong/shared-domain";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { AppModule } from "../app.module";
import { apiJsonReplacer } from "../api-json-replacer";
import { JwtTokenService } from "../auth/jwt-token.service";
import { principalReturnDuties } from "../fund-account/fund-principal-return-state";
import { createApiValidationPipe } from "../validation/api-validation";
import { PrismaService } from "./prisma.service";

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+8k8AAAAASUVORK5CYII=",
  "base64"
);

const shouldRun = process.env.ISSUE815_WRITEOFF_PG16_RUN === "1";
const testFn = shouldRun ? it : it.skip;

function shiftChinaDate(yyyyMmDd: string, deltaDays: number): string {
  const [y, m, d] = yyyyMmDd.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + deltaDays));
  const yr = dt.getUTCFullYear();
  const mo = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dy = String(dt.getUTCDate()).padStart(2, "0");
  return `${yr}-${mo}-${dy}`;
}

testFn(
  "Issue #815 Batch 2 real PG16 (non-superuser jiangkong_runtime) T1 acceptance: bad-debt write-off (company/public_cash/no-project 3-layer operating ledger + 3/4-node parallel approval + reversal/file guards) & bilateral explicit offset (direct/review/return/resubmit/cancel/reverse + inbound formal return non-crowding + DB trigger parity)",
  async () => {
    const ownerUrl = process.env.ISSUE815_OWNER_URL;
    if (!ownerUrl) throw new Error("Missing ISSUE815_OWNER_URL");

    const ownerDb = new PrismaClient({ datasources: { db: { url: ownerUrl } } });
    await ownerDb.$connect();

    const app = await NestFactory.create(AppModule, { logger: ["error"] });
    app.useGlobalPipes(createApiValidationPipe());
    app.getHttpAdapter().getInstance().set("json replacer", apiJsonReplacer);
    await app.listen(0, "127.0.0.1");
    const address = app.getHttpServer().address();
    const base = `http://127.0.0.1:${address.port}`;

    const requestJson = async (
      token: string,
      method: string,
      path: string,
      body?: unknown
    ): Promise<{ status: number; body: Record<string, unknown> }> => {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body !== undefined ? { "content-type": "application/json" } : {})
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
      });
      const text = await res.text();
      let parsed: Record<string, unknown> = {};
      try {
        parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      } catch {
        parsed = { raw: text };
      }
      return { status: res.status, body: parsed };
    };

    const uploadPng = async (
      token: string,
      path: string,
      filename = "evidence.png",
      salt = randomUUID()
    ): Promise<{ status: number; body: Record<string, unknown> }> => {
      const form = new FormData();
      const bytes = Buffer.concat([ONE_PIXEL_PNG, Buffer.from(salt)]);
      form.append("file", new Blob([bytes], { type: "image/png" }), filename);
      const res = await fetch(`${base}${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: form
      });
      const text = await res.text();
      return {
        status: res.status,
        body: text ? (JSON.parse(text) as Record<string, unknown>) : {}
      };
    };

    try {
      const runtimePrisma = app.get(PrismaService);
      const jwtTokens = app.get(JwtTokenService);

      const suffix = randomBytes(3).toString("hex");
      const password = `Issue815Pass!${suffix}`;
      const passwordHash = await hash(password, 10);
      const todayChina = chinaDateOnly(new Date());
      const anchorDate = shiftChinaDate(todayChina, -5);
      const beforeAnchorDate = shiftChinaDate(todayChina, -10);
      const afterAnchorDate = shiftChinaDate(todayChina, -2);

      // -----------------------------------------------------------------------
      // 1. Verify restricted non-superuser jiangkong_runtime identity
      // -----------------------------------------------------------------------
      const [identity] = await runtimePrisma.$queryRaw<
        Array<{ actor: string; superuser: boolean }>
      >`
        SELECT current_user::text AS actor, rolsuper AS superuser
        FROM pg_roles WHERE rolname = current_user
      `;
      expect(identity).toEqual({ actor: "jiangkong_runtime", superuser: false });

      // -----------------------------------------------------------------------
      // 2. Seed positions, actors, signatures, companies, operating-ledger project & fund accounts
      // -----------------------------------------------------------------------
      const ensurePosition = (key: string, name: string) =>
        ownerDb.position.upsert({ where: { key }, update: {}, create: { key, name } });
      const posMap = {
        comprehensive_director: await ensurePosition("comprehensive_director", "综合部主管"),
        finance_director: await ensurePosition("finance_director", "财务主管"),
        finance_staff: await ensurePosition("finance_staff", "出纳"),
        finance_accountant: await ensurePosition("finance_accountant", "会计"),
        chairman: await ensurePosition("chairman", "董事长"),
        general_manager: await ensurePosition("general_manager", "总经理"),
        project_manager: await ensurePosition("project_manager", "项目经理"),
        employee: await ensurePosition("employee", "员工")
      };

      let phoneSeq = 8150001;
      const makeActor = async (
        name: string,
        globalRoles: Array<keyof typeof posMap>,
        options?: { uploadSignature?: boolean }
      ) => {
        phoneSeq += 1;
        const user = await ownerDb.user.create({
          data: {
            name,
            phone: `1815${String(phoneSeq).slice(0, 7)}`,
            passwordHash,
            mustChangePassword: false,
            isActive: true
          }
        });
        for (const key of globalRoles) {
          await ownerDb.userPosition.create({
            data: { userId: user.id, positionId: posMap[key].id, projectId: null }
          });
        }
        const token = jwtTokens.signAccessToken({
          id: user.id,
          phone: user.phone,
          name: user.name
        });
        if (options?.uploadSignature) {
          const sigRes = await uploadPng(token, "/me/signature/canvas", "sig.png");
          expect(sigRes.status).toBe(201);
        }
        return { user, token };
      };

      const compDirector = await makeActor("综合主管815", ["comprehensive_director"], {
        uploadSignature: true
      });
      const finDirector = await makeActor("财务主管815", ["finance_director"], {
        uploadSignature: true
      });
      const cashier = await makeActor("出纳员815", ["finance_staff"]);
      const accountant = await makeActor("会计只读815", ["finance_accountant"]);
      const chairman = await makeActor("董事长815", ["chairman"], { uploadSignature: true });
      const pmA = await makeActor("项目A经理815", ["employee"], { uploadSignature: true });

      const companyA = await ownerDb.companyEntity.create({
        data: {
          name: `建工测试甲公司-${suffix}`,
          unifiedSocialCreditCode: `91310000${suffix.toUpperCase()}8151`,
          isActive: true
        }
      });
      const companyAVersion = await ownerDb.companyEntityVersion.create({
        data: {
          companyEntityId: companyA.id,
          versionNo: 1,
          name: companyA.name,
          unifiedSocialCreditCode: companyA.unifiedSocialCreditCode,
          isActive: true,
          action: "create",
          actorUserId: chairman.user.id
        }
      });

      const affiliateParty = await ownerDb.businessParty.create({
        data: {
          type: "organization",
          name: `总包施工企业-${suffix}`,
          normalizedName: `总包施工企业-${suffix}`,
          unifiedSocialCreditCode: `91310000${suffix.toUpperCase()}AFF1`,
          status: "active",
          createdByUserId: chairman.user.id
        }
      });
      const affiliateVersion = await ownerDb.businessPartyVersion.create({
        data: {
          businessPartyId: affiliateParty.id,
          versionNo: 1,
          snapshot: {
            name: affiliateParty.name,
            unifiedSocialCreditCode: affiliateParty.unifiedSocialCreditCode
          },
          createdByUserId: chairman.user.id
        }
      });

      const projectA = await ownerDb.project.create({
        data: {
          code: `PRJ-815-${suffix}`,
          name: `核销互抵验收项目-${suffix}`,
          isActive: true
        }
      });
      await ownerDb.userPosition.create({
        data: {
          userId: pmA.user.id,
          positionId: posMap.project_manager.id,
          projectId: projectA.id
        }
      });
      await ownerDb.projectAffiliateAssignment.create({
        data: {
          projectId: projectA.id,
          businessPartyId: affiliateParty.id,
          businessPartyVersionId: affiliateVersion.id,
          affiliateNameSnapshot: affiliateParty.name,
          affiliateCreditCodeSnapshot: affiliateParty.unifiedSocialCreditCode,
          effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
          changeReason: "验收初始化",
          assignedByUserId: chairman.user.id
        }
      });
      await ownerDb.projectParticipatingCompany.create({
        data: {
          projectId: projectA.id,
          companyEntityId: companyA.id,
          companyEntityVersionId: companyAVersion.id,
          companyNameSnapshot: companyA.name,
          companyCreditCodeSnapshot: companyA.unifiedSocialCreditCode,
          effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
          changeReason: "验收初始化",
          addedByUserId: chairman.user.id
        }
      });
      await ownerDb.project.update({
        where: { id: projectA.id },
        data: { operatingLedgerEffectiveDate: new Date("2026-01-01T00:00:00.000Z") }
      });

      const seedRegisteredAccount = async (params: {
        kind: "company" | "public_cash";
        scopeKey: string;
        companyEntityId: string | null;
        balanceYuan: string;
        sourceName: string;
        custodianUserId?: string;
      }) => {
        const account = await ownerDb.registeredFundAccount.create({
          data: {
            kind: params.kind,
            scopeKey: params.scopeKey,
            companyEntityId: params.companyEntityId,
            writeRevision: 1
          }
        });
        if (params.kind === "public_cash" && params.custodianUserId) {
          await ownerDb.publicCashCustody.create({
            data: {
              accountId: account.id,
              currentCustodianId: params.custodianUserId,
              initialCustodianId: params.custodianUserId,
              initialIdempotencyKey: randomUUID(),
              initialRevision: 1
            }
          });
        }
        const regId = randomUUID();
        const { reg, batch } = await ownerDb.$transaction(async (tx) => {
          const createdReg = await tx.fundAccountBalanceRegistration.create({
            data: {
              id: regId,
              accountId: account.id,
              version: 1,
              kind: "opening",
              status: "confirmed",
              balanceYuan: params.balanceYuan,
              coveredExecutionIds: [],
              asOfDate: anchorDate,
              evidenceReference: `期初余额核对-${params.scopeKey}`,
              reconciliationNote: "期初核对",
              reason: "测试初始化期初余额",
              idempotencyKey: `opening-${params.scopeKey}-${suffix}`,
              payloadFingerprint: createHash("sha256")
                .update(`opening:${params.scopeKey}:${suffix}`)
                .digest("hex"),
              createdByUserId: finDirector.user.id,
              confirmedByUserId: finDirector.user.id,
              confirmedAt: new Date()
            }
          });
          const createdBatch = await tx.fundAccountSourceBatch.create({
            data: {
              registrationId: createdReg.id,
              lineNo: 1,
              amountYuan: params.balanceYuan,
              sourceStatus: "known",
              sourceName: params.sourceName,
              projectStatus: "company_daily",
              projectId: null
            }
          });
          return { reg: createdReg, batch: createdBatch };
        });
        return { account, reg, batch };
      };

      const compAcct = await seedRegisteredAccount({
        kind: "company",
        scopeKey: `company:${companyA.id}`,
        companyEntityId: companyA.id,
        balanceYuan: "80000.0000",
        sourceName: "甲公司期初自有资金"
      });
      const cashAcct = await seedRegisteredAccount({
        kind: "public_cash",
        scopeKey: "public_cash",
        companyEntityId: null,
        balanceYuan: "30000.0000",
        sourceName: "公共现金期初",
        custodianUserId: compDirector.user.id
      });

      const getLatestAccount = async (accountId: string) =>
        ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
          where: { accountId, status: "confirmed" },
          orderBy: { version: "desc" },
          include: { sources: { orderBy: { lineNo: "asc" } } }
        });

      // =======================================================================
      // PART A: Bad-Debt Write-Off (3 cases: company+project, public_cash+project, no-project)
      // =======================================================================

      // A1. Create, approve (4 nodes), and disburse a project-linked outbound loan from Company A (6000)
      const loanCreateRes = await requestJson(finDirector.token, "POST", "/outbound-loans", {
        borrowerKind: "person",
        borrowerName: `核销测试张三-${suffix}`,
        projectId: projectA.id,
        amountYuan: "6000.00",
        preferredFundingChannel: "company",
        reason: "项目材料周转借款",
        idempotencyKey: `ol-wo-a1-${suffix}`
      });
      expect(loanCreateRes.status).toBe(201);
      const loanA1Id = String(loanCreateRes.body.id);

      for (const actor of [
        { token: compDirector.token, selfPwd: false },
        { token: pmA.token, selfPwd: false },
        { token: finDirector.token, selfPwd: true },
        { token: chairman.token, selfPwd: false }
      ]) {
        const res = await requestJson(
          actor.token,
          "POST",
          `/outbound-loans/${loanA1Id}/actions`,
          {
            action: "approve",
            expectedRevision: 1,
            reason: "同意对外出借",
            ...(actor.selfPwd ? { confirmationPassword: password } : {})
          }
        );
        expect(res.status).toBe(201);
      }

      const compStateBeforeDisb = await getLatestAccount(compAcct.account.id);
      const disbRes = await requestJson(
        cashier.token,
        "POST",
        `/outbound-loans/${loanA1Id}/disbursements`,
        {
          scopeKey: compAcct.account.scopeKey,
          openingTreatment: "post_opening_deduct",
          paidOn: afterAnchorDate,
          paymentMethod: "银行转账",
          amountYuan: "6000.00",
          expectedRegistrationId: compStateBeforeDisb.id,
          sourceAllocations: [
            { sourceBatchId: compStateBeforeDisb.sources[0]!.id, amountYuan: "6000.00" }
          ],
          evidenceReference: "银行回单-A1",
          idempotencyKey: `disb-wo-a1-${suffix}`,
          confirmationPassword: password
        }
      );
      expect(disbRes.status).toBe(201);
      const disbA1Id = String(disbRes.body.disbursementId);
      expect(disbA1Id).toBeTruthy();

      const compBalanceBeforeWriteOff = (
        await getLatestAccount(compAcct.account.id)
      ).balanceYuan!.toFixed(4);
      const cashBalanceBeforeWriteOff = (
        await getLatestAccount(cashAcct.account.id)
      ).balanceYuan!.toFixed(4);

      // Accountant cannot create write-off (403)
      const acctWoForbidden = await requestJson(
        accountant.token,
        "POST",
        "/outbound-loan-write-offs",
        {
          outboundLoanId: loanA1Id,
          originKind: "approved_disbursement",
          outboundLoanDisbursementId: disbA1Id,
          amountYuan: "1000.00",
          reason: "越权核销",
          idempotencyKey: `wo-forbidden-${suffix}`
        }
      );
      expect(acctWoForbidden.status).toBe(403);

      // Over-cap write-off (> 6000) is blocked (409)
      const overCapWo = await requestJson(finDirector.token, "POST", "/outbound-loan-write-offs", {
        outboundLoanId: loanA1Id,
        originKind: "approved_disbursement",
        outboundLoanDisbursementId: disbA1Id,
        amountYuan: "6500.00",
        reason: "超额核销拦截测试",
        idempotencyKey: `wo-overcap-${suffix}`
      });
      expect(overCapWo.status).toBe(409);

      // Upload private evidence file for write-off A1
      const woFileRes = await uploadPng(
        finDirector.token,
        "/outbound-loan-write-offs/evidence-file-uploads",
        "bad-debt-ruling.png"
      );
      expect(woFileRes.status).toBe(201);
      const woEvidenceFileId = String(woFileRes.body.id);

      // Create partial write-off (2500 of 6000) on Company A + Project A disbursement
      const woA1Create = await requestJson(
        finDirector.token,
        "POST",
        "/outbound-loan-write-offs",
        {
          outboundLoanId: loanA1Id,
          originKind: "approved_disbursement",
          outboundLoanDisbursementId: disbA1Id,
          amountYuan: "2500.00",
          reason: "借款人失联且法院终本执行，部分坏账核销",
          evidenceFileId: woEvidenceFileId,
          idempotencyKey: `wo-a1-${suffix}`
        }
      );
      expect(woA1Create.status).toBe(201);
      const woA1Id = String(woA1Create.body.id);
      const woA1Code = String(woA1Create.body.code);
      const woA1ApprovalId = String(woA1Create.body.approvalInstanceId);
      expect(woA1Create.body.status).toBe("approval_pending");

      // Pending write-off MUST block disbursement reversal with clear Chinese message containing code
      const latestCompForRev = await getLatestAccount(compAcct.account.id);
      const blockedRevPending = await requestJson(
        finDirector.token,
        "POST",
        `/outbound-loans/${loanA1Id}/disbursements/${disbA1Id}/reverse`,
        {
          reason: "尝试在途核销期间冲销放款",
          expectedRegistrationId: latestCompForRev.id,
          confirmationPassword: password,
          idempotencyKey: `rev-blocked-pending-${suffix}`
        }
      );
      expect(blockedRevPending.status).toBe(409);
      expect(String(blockedRevPending.body.message)).toContain(woA1Code);

      // Pending write-off reserves 2500, so a second write-off for 4000 (> 3500 remaining) is blocked (409)
      const secondOverCap = await requestJson(
        finDirector.token,
        "POST",
        "/outbound-loan-write-offs",
        {
          outboundLoanId: loanA1Id,
          originKind: "approved_disbursement",
          outboundLoanDisbursementId: disbA1Id,
          amountYuan: "4000.00",
          reason: "并发超额占额测试",
          idempotencyKey: `wo-a1-second-over-${suffix}`
        }
      );
      expect(secondOverCap.status).toBe(409);

      // Verify /me/work-items & /approvals/:id/progress surface the pending write-off
      const pmWorkItemsRes = await requestJson(pmA.token, "GET", "/me/work-items");
      expect(pmWorkItemsRes.status).toBe(200);
      const pmPending =
        (((pmWorkItemsRes.body.queues as Record<string, unknown>)?.pending) as Array<
          Record<string, unknown>
        >) ?? [];
      expect(
        pmPending.some(
          (item) =>
            item.businessType === "outbound_loan_write_off" && item.businessId === woA1Id
        )
      ).toBe(true);
      expect(
        Number(
          ((pmWorkItemsRes.body.navBadgeCounts as Record<string, unknown>) ?? {})["/借款总台账"] ?? 0
        )
      ).toBeGreaterThanOrEqual(1);

      const progressRes = await requestJson(
        finDirector.token,
        "GET",
        `/approval-progress/${woA1ApprovalId}`
      );
      expect(progressRes.status).toBe(200);
      expect(progressRes.body.businessType).toBe("outbound_loan_write_off");

      // Self-review without password on finance_director node must fail (400)
      const selfNoPwd = await requestJson(
        finDirector.token,
        "POST",
        `/outbound-loan-write-offs/${woA1Id}/actions`,
        { action: "approve", reason: "自审未输密码" }
      );
      expect(selfNoPwd.status).toBe(400);

      // Approve all 4 parallel nodes (comprehensive_director, project_manager, finance_director w/ password, chairman)
      for (const step of [
        { token: compDirector.token, selfPwd: false },
        { token: pmA.token, selfPwd: false },
        { token: finDirector.token, selfPwd: true },
        { token: chairman.token, selfPwd: false }
      ]) {
        const res = await requestJson(
          step.token,
          "POST",
          `/outbound-loan-write-offs/${woA1Id}/actions`,
          {
            action: "approve",
            reason: "同意坏账核销",
            ...(step.selfPwd ? { confirmationPassword: password } : {})
          }
        );
        expect(res.status).toBe(201);
      }

      const woA1Detail = await requestJson(
        finDirector.token,
        "GET",
        `/outbound-loan-write-offs/${woA1Id}`
      );
      expect(woA1Detail.status).toBe(200);
      expect(woA1Detail.body.status).toBe("approved");
      expect(woA1Detail.body.operatingFactId).toBeTruthy();
      expect(woA1Detail.body.operatingImpactEntryId).toBeTruthy();

      // Verify OperatingFact + OperatingImpactEntry: Company A subledger + Project A consolidated!
      const factA1 = await ownerDb.operatingFact.findUniqueOrThrow({
        where: { id: String(woA1Detail.body.operatingFactId) }
      });
      expect(factA1.projectId).toBe(projectA.id);
      expect(factA1.factKind).toBe("outbound_loan_write_off");
      expect(factA1.operatingLevel).toBe("participating_company");
      expect(factA1.costBearingCompanySubjectKind).toBe("participating_company");
      expect(factA1.costBearingCompanySubjectId).toBe(companyA.id);
      expect(factA1.amountCents).toBe(250000n);

      const impactA1 = await ownerDb.operatingImpactEntry.findUniqueOrThrow({
        where: { id: String(woA1Detail.body.operatingImpactEntryId) }
      });
      expect(impactA1.impactKind).toBe("confirmed_cost");
      expect(impactA1.costCategoryCode).toBe("bad_debt_loss");
      expect(impactA1.direction).toBe("increase");
      expect(impactA1.subjectRole).toBe("cost_bearing_company");
      expect(impactA1.subjectKind).toBe("participating_company");
      expect(impactA1.subjectId).toBe(companyA.id);
      expect(impactA1.amountCents).toBe(250000n);

      // Verify ZERO change to any fund account balance
      expect((await getLatestAccount(compAcct.account.id)).balanceYuan!.toFixed(4)).toBe(
        compBalanceBeforeWriteOff
      );
      expect((await getLatestAccount(cashAcct.account.id)).balanceYuan!.toFixed(4)).toBe(
        cashBalanceBeforeWriteOff
      );

      // Approved write-off permanently blocks reversing the parent disbursement
      const blockedRevApproved = await requestJson(
        finDirector.token,
        "POST",
        `/outbound-loans/${loanA1Id}/disbursements/${disbA1Id}/reverse`,
        {
          reason: "尝试冲销已核销放款",
          expectedRegistrationId: latestCompForRev.id,
          confirmationPassword: password,
          idempotencyKey: `rev-blocked-approved-${suffix}`
        }
      );
      expect(blockedRevApproved.status).toBe(409);
      expect(String(blockedRevApproved.body.message)).toContain(woA1Code);

      // Cross-table private file reuse guard: reusing woEvidenceFileId on a second write-off MUST fail (409)
      const reuseFileWo = await requestJson(
        finDirector.token,
        "POST",
        "/outbound-loan-write-offs",
        {
          outboundLoanId: loanA1Id,
          originKind: "approved_disbursement",
          outboundLoanDisbursementId: disbA1Id,
          amountYuan: "500.00",
          reason: "尝试复用已绑定核销附件",
          evidenceFileId: woEvidenceFileId,
          idempotencyKey: `wo-reuse-file-${suffix}`
        }
      );
      expect([400, 409]).toContain(reuseFileWo.status);

      // A2. Project-linked + Public Cash backfill loan -> project consolidated cost ONLY (NO company subledger!)
      const bfCashRes = await requestJson(
        compDirector.token,
        "POST",
        "/outbound-loans/backfills",
        {
          borrowerKind: "person",
          borrowerName: `公共现金核销李四-${suffix}`,
          projectId: projectA.id,
          fundingChannel: "public_cash",
          scopeKey: "public_cash",
          openingTreatment: "included_in_opening",
          disbursedOn: beforeAnchorDate,
          amountYuan: "4000.00",
          reason: "历史公共现金借出",
          evidenceReference: "旧借条-现金",
          idempotencyKey: `bf-cash-a2-${suffix}`,
          confirmationPassword: password
        }
      );
      expect(bfCashRes.status).toBe(201);
      const bfCashId = String(bfCashRes.body.id);

      const woA2Create = await requestJson(
        compDirector.token,
        "POST",
        "/outbound-loan-write-offs",
        {
          outboundLoanId: bfCashId,
          originKind: "backfill_loan",
          amountYuan: "1500.00",
          reason: "公共现金历史借款部分坏账核销",
          idempotencyKey: `wo-a2-${suffix}`
        }
      );
      expect(woA2Create.status).toBe(201);
      const woA2Id = String(woA2Create.body.id);

      for (const step of [
        { token: compDirector.token, selfPwd: true },
        { token: pmA.token, selfPwd: false },
        { token: finDirector.token, selfPwd: false },
        { token: chairman.token, selfPwd: false }
      ]) {
        const res = await requestJson(
          step.token,
          "POST",
          `/outbound-loan-write-offs/${woA2Id}/actions`,
          {
            action: "approve",
            reason: "同意公共现金坏账核销",
            ...(step.selfPwd ? { confirmationPassword: password } : {})
          }
        );
        expect(res.status).toBe(201);
      }

      const woA2Detail = await requestJson(
        finDirector.token,
        "GET",
        `/outbound-loan-write-offs/${woA2Id}`
      );
      expect(woA2Detail.body.status).toBe("approved");
      expect(woA2Detail.body.operatingFactId).toBeTruthy();
      const factA2 = await ownerDb.operatingFact.findUniqueOrThrow({
        where: { id: String(woA2Detail.body.operatingFactId) }
      });
      expect(factA2.projectId).toBe(projectA.id);
      expect(factA2.factKind).toBe("outbound_loan_write_off");
      expect(factA2.operatingLevel).toBe("project");
      expect(factA2.costBearingCompanySubjectKind).toBeNull();
      expect(factA2.costBearingCompanySubjectId).toBeNull();

      const impactA2 = await ownerDb.operatingImpactEntry.findUniqueOrThrow({
        where: { id: String(woA2Detail.body.operatingImpactEntryId) }
      });
      expect(impactA2.impactKind).toBe("confirmed_cost");
      expect(impactA2.costCategoryCode).toBe("bad_debt_loss");
      expect(impactA2.subjectRole).toBeNull();
      expect(impactA2.subjectKind).toBeNull();
      expect(impactA2.subjectId).toBeNull();

      // A3. No-project company-level backfill loan -> 3-node parallel approval (NO project_manager), ZERO OperatingFact!
      const bfNoProjRes = await requestJson(
        finDirector.token,
        "POST",
        "/outbound-loans/backfills",
        {
          borrowerKind: "person",
          borrowerName: `公司层面核销王五-${suffix}`,
          fundingChannel: "external_channel",
          openingTreatment: "included_in_opening",
          externalChannelLabel: "历史外部出款",
          disbursedOn: beforeAnchorDate,
          amountYuan: "3000.00",
          reason: "公司日常历史出借",
          evidenceReference: "历史借据-无项目",
          idempotencyKey: `bf-noproj-a3-${suffix}`,
          confirmationPassword: password
        }
      );
      expect(bfNoProjRes.status).toBe(201);
      const bfNoProjId = String(bfNoProjRes.body.id);

      // Test withdraw releases availableForWriteOffYuan
      const woWithdraw = await requestJson(
        cashier.token,
        "POST",
        "/outbound-loan-write-offs",
        {
          outboundLoanId: bfNoProjId,
          originKind: "backfill_loan",
          amountYuan: "3000.00",
          reason: "先测撤回释放额度",
          idempotencyKey: `wo-a3-withdraw-${suffix}`
        }
      );
      expect(woWithdraw.status).toBe(201);
      const withdrawRes = await requestJson(
        cashier.token,
        "POST",
        `/outbound-loan-write-offs/${String(woWithdraw.body.id)}/actions`,
        { action: "withdraw", reason: "金额填错撤回" }
      );
      expect(withdrawRes.status).toBe(201);
      expect(withdrawRes.body.status).toBe("withdrawn");

      // Now create & approve 3-node parallel write-off (comprehensive_director + finance_director + chairman)
      const woA3Create = await requestJson(
        cashier.token,
        "POST",
        "/outbound-loan-write-offs",
        {
          outboundLoanId: bfNoProjId,
          originKind: "backfill_loan",
          amountYuan: "3000.00",
          reason: "公司日常历史出借全额坏账核销",
          idempotencyKey: `wo-a3-approve-${suffix}`
        }
      );
      expect(woA3Create.status).toBe(201);
      const woA3Id = String(woA3Create.body.id);

      // Project manager cannot approve a no-project write-off (403)
      const pmForbiddenNoProj = await requestJson(
        pmA.token,
        "POST",
        `/outbound-loan-write-offs/${woA3Id}/actions`,
        { action: "approve", reason: "项目经理越权审批无项目核销" }
      );
      expect(pmForbiddenNoProj.status).toBe(403);

      const factCountBeforeA3 = await ownerDb.operatingFact.count();
      for (const token of [compDirector.token, finDirector.token, chairman.token]) {
        const res = await requestJson(
          token,
          "POST",
          `/outbound-loan-write-offs/${woA3Id}/actions`,
          { action: "approve", reason: "3岗并联通过" }
        );
        expect(res.status).toBe(201);
      }
      const woA3Detail = await requestJson(
        finDirector.token,
        "GET",
        `/outbound-loan-write-offs/${woA3Id}`
      );
      expect(woA3Detail.body.status).toBe("approved");
      expect(woA3Detail.body.operatingFactId).toBeNull();
      expect(woA3Detail.body.operatingImpactEntryId).toBeNull();
      expect(await ownerDb.operatingFact.count()).toBe(factCountBeforeA3);

      // =======================================================================
      // PART B: Bilateral Explicit Offset + Inbound Formal Return Protection + DB Triggers
      // =======================================================================
      const bilateralName = `双向老周-${suffix}`;
      const bilateralKey = `person:${bilateralName}`;

      // Seed confirmed inbound advance receipt (10000) for bilateralName
      const inboundReceiptId = randomUUID();
      await ownerDb.registeredFundAdvanceReceipt.create({
        data: {
          id: inboundReceiptId,
          code: `DZ-815-${suffix}`,
          status: "confirmed",
          revision: 1,
          accountId: compAcct.account.id,
          projectId: projectA.id,
          amountYuan: "10000.0000",
          receivedOn: beforeAnchorDate,
          openingTreatment: "included_in_opening",
          anchorAsOfDate: anchorDate,
          contributorKind: "person",
          contributorId: bilateralName,
          contributorKey: bilateralKey,
          contributorNameSnapshot: bilateralName,
          evidenceReference: "历史垫资借入凭证",
          historicalRepaymentStatus: "unrepaid",
          historicalRepaidYuan: "0.0000",
          idempotencyKey: `adv-815-${suffix}`,
          payloadFingerprint: createHash("sha256").update(`adv-815-${suffix}`).digest("hex"),
          createdByUserId: finDirector.user.id,
          confirmedByUserId: finDirector.user.id,
          confirmedAt: new Date()
        }
      });

      // Seed confirmed outbound backfill loan (8000) for the SAME bilateralKey
      const bfBilateralRes = await requestJson(
        finDirector.token,
        "POST",
        "/outbound-loans/backfills",
        {
          borrowerKind: "person",
          borrowerName: bilateralName,
          projectId: projectA.id,
          fundingChannel: "external_channel",
          openingTreatment: "included_in_opening",
          externalChannelLabel: "线下历史借出",
          disbursedOn: beforeAnchorDate,
          amountYuan: "8000.00",
          reason: "同人借出",
          evidenceReference: "同人借条",
          idempotencyKey: `bf-bilateral-${suffix}`,
          confirmationPassword: password
        }
      );
      expect(bfBilateralRes.status).toBe(201);
      const bfBilateralId = String(bfBilateralRes.body.id);

      // Submit a pending formal principal return application (3000) on the inbound receipt!
      const formalApply1 = await requestJson(
        compDirector.token,
        "POST",
        "/fund-accounts/principal-returns/applications",
        {
          sourceKind: "advance_receipt",
          sourceId: inboundReceiptId,
          amountYuan: "3000.00",
          reason: "先申请正式归还 3000",
          idempotencyKey: randomUUID()
        }
      );
      expect(formalApply1.status).toBe(201);

      // Check GET /loan-bilateral-offsets/options:
      // outboundNet = 8000, inboundFormalOccupied = 3000, inboundAvailable = 7000 -> maxOffset = 7000!
      const bilateralOpts = await requestJson(
        finDirector.token,
        "GET",
        "/loan-bilateral-offsets/options"
      );
      expect(bilateralOpts.status).toBe(200);
      const candidates = (bilateralOpts.body.candidates as Array<Record<string, unknown>>) ?? [];
      const match = candidates.find((c) => c.counterpartyKey === bilateralKey);
      expect(match).toBeDefined();
      expect(match?.outboundNetRemainingYuan).toBe("8000.0000");
      expect(match?.inboundFormalOccupiedYuan).toBe("3000.0000");
      expect(match?.inboundAvailableForOffsetYuan).toBe("7000.0000");
      expect(match?.maxOffsetYuan).toBe("7000.0000");

      // Over-cap bilateral offset (7500 > 7000) must be rejected (409) so pending formal app is NOT crowded out!
      const overCapBilateral = await requestJson(
        finDirector.token,
        "POST",
        "/loan-bilateral-offsets",
        {
          counterpartyKey: bilateralKey,
          amountYuan: "7500.00",
          offsetOn: todayChina,
          basisText: "尝试挤占在途正式归还申请",
          idempotencyKey: `bo-overcap-${suffix}`,
          confirmationPassword: password
        }
      );
      expect(overCapBilateral.status).toBe(409);

      // Finance director without password must fail (400)
      const fdNoPwd = await requestJson(finDirector.token, "POST", "/loan-bilateral-offsets", {
        counterpartyKey: bilateralKey,
        amountYuan: "4000.00",
        offsetOn: todayChina,
        basisText: "未输密码尝试直接生效",
        idempotencyKey: `bo-fd-nopwd-${suffix}`
      });
      expect(fdNoPwd.status).toBe(400);

      // Direct confirm by finance_director (4000) -> immediately confirmed, zero account balance change!
      const boDirect = await requestJson(finDirector.token, "POST", "/loan-bilateral-offsets", {
        counterpartyKey: bilateralKey,
        amountYuan: "4000.00",
        offsetOn: todayChina,
        basisText: "双方书面确认互抵 4000 元",
        idempotencyKey: `bo-direct-4000-${suffix}`,
        confirmationPassword: password
      });
      expect(boDirect.status).toBe(201);
      expect(boDirect.body.status).toBe("confirmed");
      expect(
        (boDirect.body.outboundRollingSummary as Record<string, unknown>)
          .netRemainingPrincipalYuan
      ).toBe("4000.0000");
      expect(
        (boDirect.body.inboundRollingSummary as Record<string, unknown>)
          .totalAvailableForFormalApplyYuan
      ).toBe("3000.0000");

      // Balances unchanged
      expect((await getLatestAccount(compAcct.account.id)).balanceYuan!.toFixed(4)).toBe(
        compBalanceBeforeWriteOff
      );
      expect((await getLatestAccount(cashAcct.account.id)).balanceYuan!.toFixed(4)).toBe(
        cashBalanceBeforeWriteOff
      );

      // Attempting a new formal principal return for 3500 (> 3000 remaining after 3000 pending + 4000 bilateral) is BLOCKED (409)!
      const formalOverCap = await requestJson(
        compDirector.token,
        "POST",
        "/fund-accounts/principal-returns/applications",
        {
          sourceKind: "advance_receipt",
          sourceId: inboundReceiptId,
          amountYuan: "3500.00",
          reason: "尝试超额申请正式归还",
          idempotencyKey: randomUUID()
        }
      );
      expect(formalOverCap.status).toBe(409);

      // Verify raw DB trigger #400 jg_registered_principal_return_application_check ALSO blocks over-cap formal return!
      await expect(
        ownerDb.$transaction(async (tx) => {
          await tx.$executeRaw`
            INSERT INTO public."RegisteredPrincipalContributorLock" ("contributorKey", "writeRevision", "updatedAt")
            VALUES (${bilateralKey}, 1, CURRENT_TIMESTAMP)
            ON CONFLICT ("contributorKey") DO UPDATE
            SET "writeRevision" = "RegisteredPrincipalContributorLock"."writeRevision" + 1, "updatedAt" = CURRENT_TIMESTAMP
          `;
          await tx.$executeRaw`
            INSERT INTO public."RegisteredPrincipalReturnSource" ("kind", "sourceId", "writeRevision")
            VALUES ('advance_receipt', ${inboundReceiptId}, 1)
            ON CONFLICT ("kind", "sourceId") DO UPDATE
            SET "writeRevision" = "RegisteredPrincipalReturnSource"."writeRevision" + 1
          `;
          const rawAppId = randomUUID();
          const rawRoundId = randomUUID();
          const rawDuties = JSON.stringify(principalReturnDuties(projectA.id));
          await tx.$queryRaw`SELECT public."jg_open_principal_return_approval"(${rawRoundId}, ${rawAppId}, ${compDirector.user.id}, ${rawDuties}::jsonb)`;
          await tx.registeredPrincipalReturnApplication.create({
            data: {
              id: rawAppId,
              sourceKind: "advance_receipt",
              sourceId: inboundReceiptId,
              projectId: projectA.id,
              contributorName: bilateralName,
              requestedYuan: "3500.0000",
              reason: "绕过服务直插测试触发器",
              status: "pending",
              approvalInstanceId: rawRoundId,
              createdByUserId: compDirector.user.id
            }
          });
          await tx.$executeRaw`SET CONSTRAINTS public."RegisteredPrincipalReturnApplication_principal" IMMEDIATE`;
        })
      ).rejects.toThrow(/bilateral offset/i);

      // Verify raw DB trigger #400 jg_loan_bilateral_offset_cap_check ALSO blocks over-cap confirmed bilateral offset!
      await expect(
        ownerDb.$transaction(async (tx) => {
          await tx.loanBilateralOffsetRecord.create({
            data: {
              id: randomUUID(),
              code: `JKHD-RAW-${suffix}`,
              status: "confirmed",
              revision: 1,
              counterpartyKey: bilateralKey,
              counterpartyKind: "person",
              counterpartyNameSnapshot: bilateralName,
              amountYuan: "3500.0000",
              offsetOn: todayChina,
              basisText: "直插超额测试触发器",
              createdByUserId: finDirector.user.id,
              confirmedByUserId: finDirector.user.id,
              confirmedAt: new Date(),
              idempotencyKey: `bo-raw-over-${suffix}`,
              payloadFingerprint: createHash("sha256").update(`raw-${suffix}`).digest("hex")
            }
          });
          await tx.$executeRaw`SET CONSTRAINTS public."LoanBilateralOffset_cap_check" IMMEDIATE`;
        })
      ).rejects.toThrow(/bilateral offset exceeds counterparty remaining inbound principal/i);

      // Reversing the outbound backfill loan while covered by confirmed bilateral offset must be blocked (409)
      const revBfBlocked = await requestJson(
        finDirector.token,
        "POST",
        `/outbound-loans/backfills/${bfBilateralId}/reverse`,
        {
          reason: "尝试冲销已被双向互抵覆盖的借出单",
          confirmationPassword: password,
          idempotencyKey: `rev-bf-bilateral-blocked-${suffix}`
        }
      );
      expect(revBfBlocked.status).toBe(409);

      // Two-track flow: finance_staff submits (2000) -> pending_review -> finance_director returns -> staff resubmits (1500) -> director confirms -> director reverses
      const boStaffCreate = await requestJson(cashier.token, "POST", "/loan-bilateral-offsets", {
        counterpartyKey: bilateralKey,
        amountYuan: "2000.00",
        offsetOn: todayChina,
        basisText: "出纳提交待财务主管复核互抵",
        idempotencyKey: `bo-staff-2000-${suffix}`
      });
      expect(boStaffCreate.status).toBe(201);
      expect(boStaffCreate.body.status).toBe("pending_review");
      const boStaffId = String(boStaffCreate.body.id);

      // Appears in finance_director /me/work-items
      const fdWorkItems = await requestJson(finDirector.token, "GET", "/me/work-items");
      expect(fdWorkItems.status).toBe(200);
      const fdPending =
        (((fdWorkItems.body.queues as Record<string, unknown>)?.pending) as Array<
          Record<string, unknown>
        >) ?? [];
      expect(
        fdPending.some(
          (i) => i.businessType === "loan_bilateral_offset" && i.businessId === boStaffId
        )
      ).toBe(true);
      expect(
        Number(
          ((fdWorkItems.body.navBadgeCounts as Record<string, unknown>) ?? {})["/借款总台账"] ?? 0
        )
      ).toBeGreaterThanOrEqual(1);

      // Return by finance_director
      const boReturned = await requestJson(
        finDirector.token,
        "POST",
        `/loan-bilateral-offsets/${boStaffId}/return`,
        { expectedRevision: 1, returnReason: "请核对为 1500 元后重提" }
      );
      expect(boReturned.status).toBe(201);
      expect(boReturned.body.status).toBe("returned");

      // Appears in cashier /me/work-items as supplement
      const staffWorkItems = await requestJson(cashier.token, "GET", "/me/work-items");
      expect(staffWorkItems.status).toBe(200);
      const staffPending =
        (((staffWorkItems.body.queues as Record<string, unknown>)?.pending) as Array<
          Record<string, unknown>
        >) ?? [];
      expect(
        staffPending.some(
          (i) => i.businessType === "loan_bilateral_offset" && i.businessId === boStaffId
        )
      ).toBe(true);

      // Resubmit by cashier with revised amount (1500) -> revision 2, pending_review
      const boResubmitted = await requestJson(
        cashier.token,
        "POST",
        `/loan-bilateral-offsets/${boStaffId}/resubmit`,
        {
          expectedRevision: 1,
          amountYuan: "1500.00",
          offsetOn: todayChina,
          basisText: "已按主管要求修订互抵 1500 元"
        }
      );
      expect(boResubmitted.status).toBe(201);
      expect(boResubmitted.body.status).toBe("pending_review");
      expect(boResubmitted.body.revision).toBe(2);

      // Confirm by finance_director with password -> confirmed (outbound left 2500, inbound left 1500)
      const boConfirmed = await requestJson(
        finDirector.token,
        "POST",
        `/loan-bilateral-offsets/${boStaffId}/confirm`,
        {
          expectedRevision: 2,
          confirmationPassword: password,
          reviewNote: "核对无误确认生效"
        }
      );
      expect(boConfirmed.status).toBe(201);
      expect(boConfirmed.body.status).toBe("confirmed");
      expect(
        (boConfirmed.body.outboundRollingSummary as Record<string, unknown>)
          .netRemainingPrincipalYuan
      ).toBe("2500.0000");
      expect(
        (boConfirmed.body.inboundRollingSummary as Record<string, unknown>)
          .totalAvailableForFormalApplyYuan
      ).toBe("1500.0000");

      // Reverse the 1500 confirmed bilateral offset -> both pools restore to 4000 / 3000!
      const boReversed = await requestJson(
        finDirector.token,
        "POST",
        `/loan-bilateral-offsets/${boStaffId}/reverse`,
        {
          expectedRevision: 2,
          reason: "对方撤回补充互抵确认",
          confirmationPassword: password,
          idempotencyKey: `bo-rev-1500-${suffix}`
        }
      );
      expect(boReversed.status).toBe(201);
      expect(boReversed.body.status).toBe("reversed");
      expect(
        (boReversed.body.outboundRollingSummary as Record<string, unknown>)
          .netRemainingPrincipalYuan
      ).toBe("4000.0000");
      expect(
        (boReversed.body.inboundRollingSummary as Record<string, unknown>)
          .totalAvailableForFormalApplyYuan
      ).toBe("3000.0000");

      // Test returned -> cancelled flow
      const boCancelDraft = await requestJson(cashier.token, "POST", "/loan-bilateral-offsets", {
        counterpartyKey: bilateralKey,
        amountYuan: "500.00",
        offsetOn: todayChina,
        basisText: "测试退回后作废",
        idempotencyKey: `bo-cancel-draft-${suffix}`
      });
      expect(boCancelDraft.status).toBe(201);
      const boCancelId = String(boCancelDraft.body.id);
      expect(
        (
          await requestJson(finDirector.token, "POST", `/loan-bilateral-offsets/${boCancelId}/return`, {
            expectedRevision: 1,
            returnReason: "不再办理"
          })
        ).status
      ).toBe(201);
      const boCancelled = await requestJson(
        cashier.token,
        "POST",
        `/loan-bilateral-offsets/${boCancelId}/cancel`,
        { expectedRevision: 1, cancelReason: "经办人作废放弃" }
      );
      expect(boCancelled.status).toBe(201);
      expect(boCancelled.body.status).toBe("cancelled");

      // Accountant & Chairman read-only access (200 on GET, 403 on POST)
      for (const roToken of [accountant.token, chairman.token]) {
        expect((await requestJson(roToken, "GET", "/loan-bilateral-offsets")).status).toBe(200);
        expect(
          (await requestJson(roToken, "GET", `/loan-bilateral-offsets/${boStaffId}`)).status
        ).toBe(200);
        expect(
          (
            await requestJson(roToken, "POST", "/loan-bilateral-offsets", {
              counterpartyKey: bilateralKey,
              amountYuan: "100.00",
              basisText: "只读角色越权测试",
              idempotencyKey: `bo-ro-forbid-${randomUUID()}`
            })
          ).status
        ).toBe(403);
      }

      // Verify AuditLogs exist and NEVER leak password
      const auditRows = await ownerDb.auditLog.findMany({
        where: {
          businessType: { in: ["outbound_loan_write_off", "loan_bilateral_offset"] }
        }
      });
      expect(auditRows.length).toBeGreaterThanOrEqual(10);
      expect(JSON.stringify(auditRows)).not.toContain(password);
    } finally {
      await app.close();
      await ownerDb.$disconnect();
    }
  },
  120_000
);
