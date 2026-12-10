import "reflect-metadata";

import { NestFactory } from "@nestjs/core";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import { randomBytes, randomUUID } from "node:crypto";
import { AppModule } from "../app.module";
import { apiJsonReplacer } from "../api-json-replacer";
import { OperatingLedgerService } from "../operating-ledger/operating-ledger.service";
import { OperatingProjectionService } from "../operating-projection/operating-projection.service";
import { createApiValidationPipe } from "../validation/api-validation";
import { PrismaService } from "./prisma.service";

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+8k8AAAAASUVORK5CYII=",
  "base64"
);

const shouldRun = process.env.ISSUE689_PG16_RUN === "1";
const testFn = shouldRun ? it : it.skip;

testFn(
  "Issue #689 real PG16 (non-superuser jiangkong_runtime) T1 acceptance: NonOperatingIncome HTTP + OperatingProjection (记法 B & #665) + CloseProfit + FundAccountHistoryDetails",
  async () => {
    const ownerUrl = process.env.ISSUE689_OWNER_URL;
    if (!ownerUrl) throw new Error("Missing ISSUE689_OWNER_URL");

    const ownerDb = new PrismaClient({ datasources: { db: { url: ownerUrl } } });
    await ownerDb.$connect();

    const app = await NestFactory.create(AppModule, { logger: ["error"] });
    app.useGlobalPipes(createApiValidationPipe());
    app.getHttpAdapter().getInstance().set("json replacer", apiJsonReplacer);
    await app.listen(0, "127.0.0.1");
    const address = app.getHttpServer().address();
    const base = `http://127.0.0.1:${address.port}`;

    try {
      const runtimePrisma = app.get(PrismaService);
      const operatingLedger = app.get(OperatingLedgerService);
      const operatingProjection = app.get(OperatingProjectionService);

      // Verify NestJS is connected strictly as non-superuser `jiangkong_runtime`
      const [identity] = await runtimePrisma.$queryRaw<
        Array<{ actor: string; superuser: boolean }>
      >`
        SELECT current_user::text AS actor, rolsuper AS superuser
        FROM pg_roles WHERE rolname = current_user
      `;
      expect(identity).toEqual({ actor: "jiangkong_runtime", superuser: false });

      const suffix = randomBytes(3).toString("hex");
      const password = `Issue689Pass!${suffix}`;
      const wrongPassword = `Wrong689Pass!${suffix}`;
      const passwordHash = await hash(password, 10);

      const ensurePosition = async (key: string, name: string) =>
        ownerDb.position.upsert({ where: { key }, update: {}, create: { key, name } });

      const posMap = {
        comprehensive_director: await ensurePosition("comprehensive_director", "综合部主管"),
        finance_staff: await ensurePosition("finance_staff", "出纳"),
        finance_accountant: await ensurePosition("finance_accountant", "会计"),
        finance_director: await ensurePosition("finance_director", "财务主管"),
        chairman: await ensurePosition("chairman", "董事长"),
        project_manager: await ensurePosition("project_manager", "项目经理"),
        employee: await ensurePosition("employee", "普通员工")
      };

      const createUser = async (
        name: string,
        phoneSuffix: number,
        roles: Array<keyof typeof posMap>
      ) => {
        const phone = `189${String(68900000 + phoneSuffix).slice(0, 8)}`;
        const user = await ownerDb.user.create({
          data: { name, phone, passwordHash, mustChangePassword: false, isActive: true }
        });
        for (const roleKey of roles) {
          await ownerDb.userPosition.create({
            data: { userId: user.id, positionId: posMap[roleKey].id, projectId: null }
          });
        }
        return { id: user.id, phone, name, token: "" };
      };

      const actors = {
        keeper: await createUser("公共现金保管人689", 10, ["comprehensive_director"]),
        financeStaff: await createUser("出纳689", 11, ["finance_staff"]),
        financeDirector: await createUser("财务主管689", 12, ["finance_director"]),
        financeAccountant: await createUser("会计只读689", 13, ["finance_accountant"]),
        chairman: await createUser("董事长689", 14, ["chairman"]),
        employee: await createUser("普通员工689", 15, ["employee"])
      };

      const exchange = async (
        phase: string,
        method: "GET" | "POST",
        urlPath: string,
        expectedStatuses: number | number[],
        token?: string,
        body?: unknown
      ) => {
        const multipart = body instanceof FormData;
        const response = await fetch(`${base}${urlPath}`, {
          method,
          signal: AbortSignal.timeout(20_000),
          headers: {
            ...(token ? { authorization: `Bearer ${token}` } : {}),
            ...(body !== undefined && !multipart ? { "content-type": "application/json" } : {})
          },
          body:
            body === undefined
              ? undefined
              : multipart
                ? body
                : JSON.stringify(body)
        });
        const text = await response.text();
        let json;
        try {
          json = text ? JSON.parse(text) : null;
        } catch {
          json = text;
        }
        const allowed = Array.isArray(expectedStatuses) ? expectedStatuses : [expectedStatuses];
        if (!allowed.includes(response.status)) {
          throw new Error(
            `[${phase}] ${method} ${urlPath} expected ${allowed.join("/")}, got ${response.status}: ${text}`
          );
        }
        return { status: response.status, body: json };
      };

      for (const actor of Object.values(actors)) {
        const login = await exchange(`login-${actor.name}`, "POST", "/auth/login", 201, undefined, {
          phone: actor.phone,
          password
        });
        actor.token = login.body.tokens.accessToken;
      }

      for (const signer of [actors.financeDirector, actors.keeper, actors.chairman]) {
        const sigForm = new FormData();
        sigForm.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), "sig.png");
        await exchange(`sig-${signer.name}`, "POST", "/me/signature/canvas", 201, signer.token, sigForm);
      }

      const uploadPng = async (urlPath: string, token: string, filename: string): Promise<string> => {
        const form = new FormData();
        form.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), filename);
        const res = await exchange(`upload-${filename}`, "POST", urlPath, 201, token, form);
        return res.body.id;
      };

      // Seed projects, participating/non-participating companies, affiliate, and fund accounts
      const start = new Date("2026-11-01T00:00:00.000Z");
      const projMain = await ownerDb.project.create({
        data: {
          code: `JGXM-689-${suffix}`,
          name: "689营业外收入主验收项目",
          isActive: true
        }
      });
      const projClose = await ownerDb.project.create({
        data: {
          code: `JGXM-689-CLOSE-${suffix}`,
          name: "689结项重开验证项目",
          isActive: true
        }
      });

      const createCompany = async (name: string, codeSuffix: string, attachProjectIds: string[]) => {
        const creditCode = `9153010069${codeSuffix}${suffix.toUpperCase()}`.slice(0, 18);
        const company = await ownerDb.companyEntity.create({
          data: {
            name,
            unifiedSocialCreditCode: creditCode,
            currentVersionNo: 1,
            dataStatus: "complete",
            isActive: true
          }
        });
        const version = await ownerDb.companyEntityVersion.create({
          data: {
            companyEntityId: company.id,
            versionNo: 1,
            name,
            unifiedSocialCreditCode: creditCode,
            isActive: true,
            action: "test_master",
            actorUserId: actors.chairman.id
          }
        });
        for (const projectId of attachProjectIds) {
          await ownerDb.projectParticipatingCompany.create({
            data: {
              projectId,
              companyEntityId: company.id,
              companyEntityVersionId: version.id,
              companyNameSnapshot: name,
              companyCreditCodeSnapshot: creditCode,
              effectiveFrom: start,
              changeReason: "689验收",
              addedByUserId: actors.chairman.id
            }
          });
        }
        return { company, version };
      };

      const compA = await createCompany("云南689参与公司A", "AA", [projMain.id, projClose.id]);
      const compB = await createCompany("云南689参与公司B", "BB", [projMain.id]);
      const compC = await createCompany("云南689非参与代收公司C", "CC", []);
      const compD = await createCompany("云南689未知余额公司D", "DD", []);

      // Create affiliate party + project assignment for OperatingLedger facts on projMain
      const affName = `云南689施工企业甲-${suffix}`;
      const affParty = await ownerDb.businessParty.create({
        data: {
          type: "organization",
          name: affName,
          normalizedName: affName,
          unifiedSocialCreditCode: `91530100AF${suffix.toUpperCase()}`.slice(0, 18),
          status: "active",
          createdByUserId: actors.chairman.id
        }
      });
      const affVersion = await ownerDb.businessPartyVersion.create({
        data: {
          businessPartyId: affParty.id,
          versionNo: 1,
          snapshot: {
            name: affParty.name,
            unifiedSocialCreditCode: affParty.unifiedSocialCreditCode
          },
          createdByUserId: actors.chairman.id
        }
      });
      const mainAffAssignment = await ownerDb.projectAffiliateAssignment.create({
        data: {
          projectId: projMain.id,
          businessPartyId: affParty.id,
          businessPartyVersionId: affVersion.id,
          affiliateNameSnapshot: affParty.name,
          affiliateCreditCodeSnapshot: affParty.unifiedSocialCreditCode!,
          effectiveFrom: start,
          changeReason: "689验收",
          assignedByUserId: actors.chairman.id
        }
      });
      await ownerDb.projectAffiliateAssignment.create({
        data: {
          projectId: projClose.id,
          businessPartyId: affParty.id,
          businessPartyVersionId: affVersion.id,
          affiliateNameSnapshot: affParty.name,
          affiliateCreditCodeSnapshot: affParty.unifiedSocialCreditCode!,
          effectiveFrom: start,
          changeReason: "689结项验收",
          assignedByUserId: actors.chairman.id
        }
      });
      // Activate operating ledger after project creation (per PG trigger)
      for (const projectId of [projMain.id, projClose.id]) {
        await ownerDb.project.update({
          where: { id: projectId },
          data: { operatingLedgerEffectiveDate: start }
        });
      }

      // Seed accounts: public_cash (10000), compA (5000), compC (5000), compD (NULL unknown balance)
      const publicCashAccount = await ownerDb.registeredFundAccount.create({
        data: { scopeKey: "public_cash", kind: "public_cash", companyEntityId: null, writeRevision: 1 }
      });
      await ownerDb.publicCashCustody.create({
        data: {
          accountId: publicCashAccount.id,
          currentCustodianId: actors.keeper.id,
          initialCustodianId: actors.keeper.id,
          initialIdempotencyKey: randomUUID(),
          initialRevision: 1
        }
      });
      await ownerDb.fundAccountBalanceRegistration.create({
        data: {
          accountId: publicCashAccount.id,
          version: 1,
          kind: "opening",
          status: "confirmed",
          balanceYuan: "10000.0000",
          asOfDate: "2026-12-07",
          evidenceReference: "公账期初",
          reconciliationNote: "公账期初",
          reason: "公账期初",
          idempotencyKey: randomUUID(),
          payloadFingerprint: "1".repeat(64),
          createdByUserId: actors.keeper.id,
          confirmedByUserId: actors.keeper.id,
          confirmedAt: start,
          sources: {
            create: [
              {
                lineNo: 1,
                amountYuan: "10000.0000",
                sourceStatus: "known",
                sourceName: "公账期初余额",
                projectStatus: "company_daily",
                projectId: null
              }
            ]
          }
        }
      });

      const seedCompanyAccount = async (companyId: string, balanceYuan: string | null, fpChar: string) => {
        const account = await ownerDb.registeredFundAccount.create({
          data: { scopeKey: `company:${companyId}`, kind: "company", companyEntityId: companyId, writeRevision: 1 }
        });
        await ownerDb.fundAccountBalanceRegistration.create({
          data: {
            accountId: account.id,
            version: 1,
            kind: "opening",
            status: "confirmed",
            balanceYuan,
            asOfDate: "2026-12-07",
            evidenceReference: "公司期初",
            reconciliationNote: "公司期初",
            reason: "公司期初",
            idempotencyKey: randomUUID(),
            payloadFingerprint: fpChar.repeat(64),
            createdByUserId: actors.financeStaff.id,
            confirmedByUserId: actors.financeDirector.id,
            confirmedAt: start,
            ...(balanceYuan !== null
              ? {
                  sources: {
                    create: [
                      {
                        lineNo: 1,
                        amountYuan: balanceYuan,
                        sourceStatus: "known",
                        sourceName: "公司期初余额",
                        projectStatus: "company_daily",
                        projectId: null
                      }
                    ]
                  }
                }
              : {})
          }
        });
        return account;
      };

      const compAAccount = await seedCompanyAccount(compA.company.id, "5000.0000", "2");
      const compCAccount = await seedCompanyAccount(compC.company.id, "5000.0000", "3");
      const compDAccount = await seedCompanyAccount(compD.company.id, null, "4");

      const latestRegId = async (accountId: string) => {
        const reg = await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
          where: { accountId, status: "confirmed" },
          orderBy: { version: "desc" },
          select: { id: true }
        });
        return reg.id;
      };

      // =========================================================================
      // SCENARIO 1: /non-operating-incomes/* full HTTP CRUD, permissions, files,
      // date lock, unknown balance, assist/direct tracks, occupancy & cross-correction
      // =========================================================================

      // 1.1 Options
      const optsRes = await exchange(
        "noi-options",
        "GET",
        "/non-operating-incomes/options",
        200,
        actors.financeStaff.token
      );
      expect(optsRes.body.incomeCategories.map((c: { value: string }) => c.value)).toEqual([
        "scrap_sale",
        "penalty_income",
        "insurance_claim",
        "government_subsidy",
        "interest_and_other"
      ]);
      expect(optsRes.body.accounts.some((a: { scopeKey: string }) => a.scopeKey === "public_cash")).toBe(true);
      expect(optsRes.body.accounts.some((a: { scopeKey: string }) => a.scopeKey === `company:${compA.company.id}`)).toBe(true);

      // 1.2 Upload evidence file & create public_cash post_opening_add (project-scoped, 3万元 = 3000000 cents)
      const noiFileId = await uploadPng(
        "/non-operating-incomes/evidence-file-uploads",
        actors.keeper.token,
        "noi-cash-proof.png"
      );

      // Wrong password rejected (400) on included_in_opening direct-confirm track!
      await exchange("noi-wrong-pwd", "POST", "/non-operating-incomes", 400, actors.keeper.token, {
        scopeKey: "public_cash",
        projectId: projMain.id,
        incomeCategory: "penalty_income",
        payerName: "历史违约密码错误测试",
        amountYuan: "100.00",
        receivedOn: "2026-11-20",
        openingTreatment: "included_in_opening",
        evidenceReference: "历史密码错误测试",
        idempotencyKey: randomUUID(),
        confirmationPassword: wrongPassword
      });

      // Read-only accountant & chairman cannot POST (403)
      for (const ro of [actors.financeAccountant, actors.chairman, actors.employee]) {
        await exchange(`noi-ro-forbid-${ro.name}`, "POST", "/non-operating-incomes", 403, ro.token, {
          scopeKey: "public_cash",
          expectedRegistrationId: await latestRegId(publicCashAccount.id),
          projectId: projMain.id,
          incomeCategory: "penalty_income",
          payerName: "违约施工队",
          amountYuan: "30000.00",
          receivedOn: "2026-12-09",
          openingTreatment: "post_opening_add",
          evidenceReference: "越权测试",
          idempotencyKey: randomUUID(),
          confirmationPassword: password
        });
      }

      // Keeper creates public_cash post_opening_add (3万)
      const noiCashPost = await exchange(
        "noi-cash-post-create",
        "POST",
        "/non-operating-incomes",
        201,
        actors.keeper.token,
        {
          scopeKey: "public_cash",
          expectedRegistrationId: await latestRegId(publicCashAccount.id),
          projectId: projMain.id,
          incomeCategory: "penalty_income",
          payerName: "违约施工队",
          amountYuan: "30000.00",
          receivedOn: "2026-12-09",
          openingTreatment: "post_opening_add",
          evidenceReference: "公账违约金收据001",
          evidenceFileId: noiFileId,
          note: "工期违约扣款实收现金",
          idempotencyKey: randomUUID(),
          confirmationPassword: password
        }
      );
      expect(noiCashPost.body.status).toBe("confirmed");
      expect(noiCashPost.body.amountCents).toBe("3000000");
      expect(noiCashPost.body.code).toMatch(/^YYW-20261209-\d{3}$/u);

      // Verify zero writes to RegisteredPrincipalReturnSource
      const principalSourceCountAfterNoi = await ownerDb.registeredPrincipalReturnSource.count();
      expect(principalSourceCountAfterNoi).toBe(0);

      // Verify FileService download-ticket auth on evidenceFileId: accountant & chairman 201, employee 403
      await exchange("noi-file-accountant", "POST", `/files/${noiFileId}/download-ticket`, 201, actors.financeAccountant.token, {
        downloadReason: "会计查阅营业外收入凭证"
      });
      await exchange("noi-file-chairman", "POST", `/files/${noiFileId}/download-ticket`, 201, actors.chairman.token, {
        downloadReason: "董事长查阅营业外收入凭证"
      });
      await exchange("noi-file-employee-403", "POST", `/files/${noiFileId}/download-ticket`, 403, actors.employee.token, {
        downloadReason: "普通员工越权下载"
      });

      // Verify 4-table cross-reuse of same evidenceFileId is blocked (409) on both non-operating-income AND project-cash-returns!
      await exchange("noi-file-reuse-409", "POST", "/non-operating-incomes", 409, actors.keeper.token, {
        scopeKey: "public_cash",
        expectedRegistrationId: await latestRegId(publicCashAccount.id),
        projectId: projMain.id,
        incomeCategory: "scrap_sale",
        payerName: "重复凭证测试",
        amountYuan: "100.00",
        receivedOn: "2026-12-09",
        openingTreatment: "post_opening_add",
        evidenceReference: "复用测试",
        evidenceFileId: noiFileId,
        idempotencyKey: randomUUID(),
        confirmationPassword: password
      });
      await exchange("cr-file-reuse-409", "POST", "/project-cash-returns", 409, actors.keeper.token, {
        expectedRegistrationId: await latestRegId(publicCashAccount.id),
        projectId: projMain.id,
        sourceKind: "other",
        counterpartyName: "跨表复用测试",
        grossReturnedAmountYuan: "100.00",
        handlingFeeYuan: "0.00",
        netCashReceivedYuan: "100.00",
        receivedOn: "2026-12-09",
        openingTreatment: "post_opening_add",
        reduceOriginalCost: false,
        evidenceReference: "跨表复用测试",
        evidenceFileId: noiFileId,
        idempotencyKey: randomUUID(),
        confirmationPassword: password
      });

      // 1.3 Company A (active participating) post_opening_add (project-scoped 5万) + company-daily (9万) + extra (1万 for reversal)
      const noiCompAPost = await exchange(
        "noi-compA-post",
        "POST",
        "/non-operating-incomes",
        201,
        actors.financeStaff.token,
        {
          scopeKey: `company:${compA.company.id}`,
          expectedRegistrationId: await latestRegId(compAAccount.id),
          projectId: projMain.id,
          incomeCategory: "scrap_sale",
          payerName: "昆明废钢回收站",
          amountYuan: "50000.00",
          receivedOn: "2026-12-09",
          openingTreatment: "post_opening_add",
          evidenceReference: "对公回单-废钢5万",
          idempotencyKey: randomUUID(),
          confirmationPassword: password
        }
      );
      expect(noiCompAPost.body.status).toBe("confirmed");

      const noiCompADaily = await exchange(
        "noi-compA-daily",
        "POST",
        "/non-operating-incomes",
        201,
        actors.financeStaff.token,
        {
          scopeKey: `company:${compA.company.id}`,
          expectedRegistrationId: await latestRegId(compAAccount.id),
          projectId: null,
          incomeCategory: "government_subsidy",
          payerName: "区财政局稳岗补贴",
          amountYuan: "90000.00",
          receivedOn: "2026-12-09",
          openingTreatment: "post_opening_add",
          evidenceReference: "公司日常补贴回单9万",
          idempotencyKey: randomUUID(),
          confirmationPassword: password
        }
      );
      const dailyBatch = await ownerDb.fundAccountSourceBatch.findUniqueOrThrow({
        where: { id: noiCompADaily.body.sourceBatchId }
      });
      expect(dailyBatch.projectStatus).toBe("company_daily");
      expect(dailyBatch.projectId).toBeNull();

      // Non-participating Company C post_opening_add (project-scoped 1.5万)
      const noiCompCNonPart = await exchange(
        "noi-compC-nonpart",
        "POST",
        "/non-operating-incomes",
        201,
        actors.financeStaff.token,
        {
          scopeKey: `company:${compC.company.id}`,
          expectedRegistrationId: await latestRegId(compCAccount.id),
          projectId: projMain.id,
          incomeCategory: "insurance_claim",
          payerName: "人保财险云南分公司",
          amountYuan: "15000.00",
          receivedOn: "2026-12-09",
          openingTreatment: "post_opening_add",
          evidenceReference: "非参与公司代收理赔1.5万",
          idempotencyKey: randomUUID(),
          confirmationPassword: password
        }
      );
      expect(noiCompCNonPart.body.status).toBe("confirmed");

      // Extra Company A post_opening_add (1万) -> reverse immediately (no correction yet) -> succeeds!
      const noiCompAReversible = await exchange(
        "noi-compA-reversible",
        "POST",
        "/non-operating-incomes",
        201,
        actors.financeStaff.token,
        {
          scopeKey: `company:${compA.company.id}`,
          expectedRegistrationId: await latestRegId(compAAccount.id),
          projectId: projMain.id,
          incomeCategory: "interest_and_other",
          payerName: "录错待冲销付款方",
          amountYuan: "10000.00",
          receivedOn: "2026-12-09",
          openingTreatment: "post_opening_add",
          evidenceReference: "错录回单1万",
          idempotencyKey: randomUUID(),
          confirmationPassword: password
        }
      );
      // Finance staff cannot reverse (403); finance director reverses cleanly (201)!
      await exchange(
        "noi-compA-reverse-staff-403",
        "POST",
        `/non-operating-incomes/${noiCompAReversible.body.id}/reversals`,
        403,
        actors.financeStaff.token,
        {
          expectedRegistrationId: await latestRegId(compAAccount.id),
          reason: "出纳无权冲销测试",
          idempotencyKey: randomUUID(),
          confirmationPassword: password
        }
      );
      const revImmediate = await exchange(
        "noi-compA-reverse-ok",
        "POST",
        `/non-operating-incomes/${noiCompAReversible.body.id}/reversals`,
        201,
        actors.financeDirector.token,
        {
          expectedRegistrationId: await latestRegId(compAAccount.id),
          reason: "收款方录入错误冲销",
          idempotencyKey: randomUUID(),
          confirmationPassword: password
        }
      );
      expect(revImmediate.body.status).toBe("reversed");
      expect(revImmediate.body.reversalRegistrationId).toBeTruthy();

      // 1.4 Unknown-balance Company D: post_opening_add blocked (409), included_in_opening allowed (assist -> confirm)!
      await exchange("noi-unknown-post-409", "POST", "/non-operating-incomes", 409, actors.financeStaff.token, {
        scopeKey: `company:${compD.company.id}`,
        expectedRegistrationId: await latestRegId(compDAccount.id),
        projectId: null,
        incomeCategory: "interest_and_other",
        payerName: "银行利息",
        amountYuan: "500.00",
        receivedOn: "2026-12-09",
        openingTreatment: "post_opening_add",
        evidenceReference: "未知余额禁增",
        idempotencyKey: randomUUID(),
        confirmationPassword: password
      });
      const noiUnknownHist = await exchange(
        "noi-unknown-hist-submit",
        "POST",
        "/non-operating-incomes",
        201,
        actors.financeStaff.token,
        {
          scopeKey: `company:${compD.company.id}`,
          projectId: null,
          incomeCategory: "interest_and_other",
          payerName: "银行历史利息",
          amountYuan: "500.00",
          receivedOn: "2026-12-01",
          openingTreatment: "included_in_opening",
          evidenceReference: "历史利息补录",
          idempotencyKey: randomUUID()
        }
      );
      expect(noiUnknownHist.body.status).toBe("pending_review");

      // 1.5 Assist track full lifecycle on Company A included_in_opening (4万):
      // submit -> return -> resubmit (locked to included_in_opening) -> confirm!
      const noiCompAHist = await exchange(
        "noi-compA-hist-submit",
        "POST",
        "/non-operating-incomes",
        201,
        actors.financeStaff.token,
        {
          scopeKey: `company:${compA.company.id}`,
          projectId: projMain.id,
          incomeCategory: "scrap_sale",
          payerName: "接管前废钢收购站",
          amountYuan: "39000.00",
          receivedOn: "2026-11-25",
          openingTreatment: "included_in_opening",
          evidenceReference: "历史废钢收据-初稿",
          idempotencyKey: randomUUID()
        }
      );
      expect(noiCompAHist.body.status).toBe("pending_review");

      await exchange(
        "noi-compA-hist-return",
        "POST",
        `/non-operating-incomes/${noiCompAHist.body.id}/return`,
        201,
        actors.financeDirector.token,
        { expectedRevision: 1, returnReason: "金额少写1000元请核对重提" }
      );

      // Resubmit with date > asOfDate rejected (400)
      await exchange(
        "noi-compA-hist-resubmit-date-400",
        "POST",
        `/non-operating-incomes/${noiCompAHist.body.id}/resubmit`,
        400,
        actors.financeStaff.token,
        {
          expectedRevision: 1,
          scopeKey: `company:${compA.company.id}`,
          projectId: projMain.id,
          incomeCategory: "scrap_sale",
          payerName: "接管前废钢收购站",
          amountYuan: "40000.00",
          receivedOn: "2026-12-09",
          evidenceReference: "越期重提"
        }
      );

      const resubmitted = await exchange(
        "noi-compA-hist-resubmit-ok",
        "POST",
        `/non-operating-incomes/${noiCompAHist.body.id}/resubmit`,
        201,
        actors.financeStaff.token,
        {
          expectedRevision: 1,
          scopeKey: `company:${compA.company.id}`,
          projectId: projMain.id,
          incomeCategory: "scrap_sale",
          payerName: "接管前废钢收购站",
          amountYuan: "40000.00",
          receivedOn: "2026-11-25",
          evidenceReference: "历史废钢收据-修正4万",
          note: "接管前历史废钢收入已含期初"
        }
      );
      expect(resubmitted.body.status).toBe("pending_review");
      expect(resubmitted.body.revision).toBe(2);

      const confirmedHist = await exchange(
        "noi-compA-hist-confirm",
        "POST",
        `/non-operating-incomes/${noiCompAHist.body.id}/confirm`,
        201,
        actors.financeDirector.token,
        { expectedRevision: 2, reviewNote: "核对历史过磅单无误" }
      );
      expect(confirmedHist.body.status).toBe("confirmed");
      expect(confirmedHist.body.amountCents).toBe("4000000");

      // Cancel flow: submit -> return -> cancel
      const noiCancelDraft = await exchange(
        "noi-cancel-submit",
        "POST",
        "/non-operating-incomes",
        201,
        actors.financeStaff.token,
        {
          scopeKey: `company:${compA.company.id}`,
          projectId: projMain.id,
          incomeCategory: "interest_and_other",
          payerName: "误提放弃方",
          amountYuan: "100.00",
          receivedOn: "2026-11-26",
          openingTreatment: "included_in_opening",
          evidenceReference: "误提",
          idempotencyKey: randomUUID()
        }
      );
      await exchange(
        "noi-cancel-return",
        "POST",
        `/non-operating-incomes/${noiCancelDraft.body.id}/return`,
        201,
        actors.financeDirector.token,
        { expectedRevision: 1, returnReason: "无需补录请作废" }
      );
      const cancelled = await exchange(
        "noi-cancel-exec",
        "POST",
        `/non-operating-incomes/${noiCancelDraft.body.id}/cancel`,
        201,
        actors.financeStaff.token,
        { expectedRevision: 1, cancelReason: "重复单据放弃" }
      );
      expect(cancelled.body.status).toBe("cancelled");

      // Direct track included_in_opening on Company A (2万 -> later reversed AFTER correction!)
      const noiCompAHistDirect = await exchange(
        "noi-compA-hist-direct",
        "POST",
        "/non-operating-incomes",
        201,
        actors.financeDirector.token,
        {
          scopeKey: `company:${compA.company.id}`,
          projectId: projMain.id,
          incomeCategory: "penalty_income",
          payerName: "接管前待冲销违约方",
          amountYuan: "20000.00",
          receivedOn: "2026-11-20",
          openingTreatment: "included_in_opening",
          evidenceReference: "历史违约金2万",
          idempotencyKey: randomUUID(),
          confirmationPassword: password
        }
      );
      expect(noiCompAHistDirect.body.status).toBe("confirmed");

      // Read-only GET list & detail for accountant and chairman
      const acctList = await exchange(
        "noi-list-accountant",
        "GET",
        `/non-operating-incomes?projectId=${projMain.id}`,
        200,
        actors.financeAccountant.token
      );
      expect(acctList.body.items.length).toBeGreaterThanOrEqual(4);
      const chairDetail = await exchange(
        "noi-detail-chairman",
        "GET",
        `/non-operating-incomes/${noiCashPost.body.id}`,
        200,
        actors.chairman.token
      );
      expect(chairDetail.body.code).toBe(noiCashPost.body.code);

      // 1.6 Occupancy & Cross-Correction Reversal Protection on real PG16 triggers!
      // Put a held FundAccountTransfer occupying compC's noiCompCNonPart source batch -> reversal MUST be blocked (409)!
      const compCBatch = await ownerDb.fundAccountSourceBatch.findUniqueOrThrow({
        where: { id: noiCompCNonPart.body.sourceBatchId }
      });
      const transferHold = await exchange(
        "transfer-occupy-compC",
        "POST",
        "/fund-account-transfers",
        201,
        actors.financeStaff.token,
        {
          sourceScopeKey: `company:${compC.company.id}`,
          destinationScopeKey: "public_cash",
          expectedRegistrationId: noiCompCNonPart.body.registrationId,
          transferredOn: "2026-12-09",
          evidenceReference: "占用非参与公司营业外来源批次",
          idempotencyKey: randomUUID(),
          lines: [{ sourceBatchId: compCBatch.id, amountYuan: "1000.00" }]
        }
      );
      expect(transferHold.body.id).toBeTruthy();

      await exchange(
        "noi-compC-reverse-occupied-409",
        "POST",
        `/non-operating-incomes/${noiCompCNonPart.body.id}/reversals`,
        409,
        actors.financeDirector.token,
        {
          expectedRegistrationId: await latestRegId(compCAccount.id),
          reason: "尝试冲销已被在途转款占用的批次",
          idempotencyKey: randomUUID(),
          confirmationPassword: password
        }
      );

      // Confirm a balance correction on compA, then verify:
      // - post_opening_add (noiCompAPost) BEFORE correction CANNOT be reversed (409)
      // - included_in_opening (noiCompAHistDirect) CAN still be reversed (201)
      const latestCompAReg = await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { accountId: compAAccount.id, status: "confirmed" },
        orderBy: { version: "desc" },
        include: { sources: { orderBy: { lineNo: "asc" } } }
      });
      const corrDraft = await exchange(
        "compA-correction-create",
        "POST",
        "/fund-accounts/corrections",
        201,
        actors.financeStaff.token,
        {
          scopeKey: `company:${compA.company.id}`,
          previousRegistrationId: latestCompAReg.id,
          balanceYuan: latestCompAReg.balanceYuan!.toFixed(4),
          asOfDate: "2026-12-09",
          evidenceReference: "12月9日余额核对",
          reconciliationNote: "核对后推进基准日",
          reason: "核对后推进基准日",
          idempotencyKey: randomUUID(),
          sources: latestCompAReg.sources.map((s) => ({
            amountYuan: s.amountYuan.toFixed(4),
            sourceStatus: s.sourceStatus,
            sourceName: s.sourceName,
            projectStatus: s.projectStatus,
            projectId: s.projectId,
            previousSourceBatchId: s.id
          }))
        }
      );
      await exchange(
        "compA-correction-confirm",
        "POST",
        `/fund-accounts/registrations/${corrDraft.body.id}/confirm`,
        201,
        actors.financeDirector.token,
        {
          idempotencyKey: randomUUID(),
          expectedApprovalInstanceId: corrDraft.body.approvalInstanceId,
          reviewNote: "核对无误"
        }
      );

      // Post-opening across correction MUST fail with 409!
      await exchange(
        "noi-compA-post-across-correction-409",
        "POST",
        `/non-operating-incomes/${noiCompAPost.body.id}/reversals`,
        409,
        actors.financeDirector.token,
        {
          expectedRegistrationId: await latestRegId(compAAccount.id),
          reason: "跨余额核对更正冲销测试",
          idempotencyKey: randomUUID(),
          confirmationPassword: password
        }
      );

      // Included-in-opening across correction MUST succeed (201)!
      const histRevAfterCorr = await exchange(
        "noi-compA-hist-reverse-after-corr-201",
        "POST",
        `/non-operating-incomes/${noiCompAHistDirect.body.id}/reversals`,
        201,
        actors.financeDirector.token,
        {
          reason: "历史补录跨更正仍可冲销",
          idempotencyKey: randomUUID(),
          confirmationPassword: password
        }
      );
      expect(histRevAfterCorr.body.status).toBe("reversed");

      // =========================================================================
      // SCENARIO 2: OperatingProjectionService V1 & V2 on real PG16
      // (记法 B + #665 zero fake negative cost + pending_review isolation
      //  + detail pagination + CSV export + ProjectionSnapshotCache watermark)
      // =========================================================================

      // Append real OperatingFact rows (owner income 100万 + #665 inside settlement 100万 with costBearingCompanySubject = NULL & debtor = compA.version.id)
      await runtimePrisma.$transaction(async (tx) => {
        await operatingLedger.appendConfirmedSourceInTransaction(
          tx,
          {
            projectId: projMain.id,
            sourceType: "owner_settlement",
            sourceBusinessId: `owner-settle-689-${suffix}`,
            sourceBusinessCode: "YZJS-689-001",
            sourceVersion: 1,
            occurredAt: new Date("2026-11-10T04:00:00.000Z"),
            confirmedAt: new Date("2026-11-10T04:00:00.000Z"),
            confirmedByUserId: actors.financeDirector.id,
            factKind: "owner_settlement",
            operatingLevel: "project",
            evidenceLevel: "A",
            currencyCode: "CNY",
            isBeforeOperatingLedgerEffectiveDate: false,
            affiliateAssignmentId: mainAffAssignment.id,
            affiliateBusinessPartyVersionId: affVersion.id,
            affiliateNameSnapshot: affParty.name,
            affiliateCreditCodeSnapshot: affParty.unifiedSocialCreditCode!,
            amountCents: 100_000_000n,
            direction: "inflow",
            idempotencyKey: randomUUID(),
            sourceSnapshot: { contractRelationship: "owner" },
            subjects: {
              debtor: { kind: "owner", id: "owner-689" },
              creditor: { kind: "construction_enterprise", id: affVersion.id }
            },
            impacts: [
              {
                idempotencyKey: randomUUID(),
                sourceImpactKey: "income",
                impactKind: "confirmed_income",
                amountCents: 100_000_000n,
                direction: "increase"
              },
              {
                idempotencyKey: randomUUID(),
                sourceImpactKey: "receivable",
                impactKind: "receivable_increase",
                amountCents: 100_000_000n,
                direction: "increase"
              }
            ]
          },
          actors.financeDirector.id
        );

        await operatingLedger.appendConfirmedSourceInTransaction(
          tx,
          {
            projectId: projMain.id,
            sourceType: "settlement",
            sourceBusinessId: `settle-665-${suffix}`,
            sourceBusinessCode: "JS-665-001",
            sourceVersion: 1,
            occurredAt: new Date("2026-11-12T04:00:00.000Z"),
            confirmedAt: new Date("2026-11-12T04:00:00.000Z"),
            confirmedByUserId: actors.financeDirector.id,
            factKind: "downstream_settlement",
            operatingLevel: "participating_company",
            evidenceLevel: "A",
            currencyCode: "CNY",
            isBeforeOperatingLedgerEffectiveDate: false,
            affiliateAssignmentId: mainAffAssignment.id,
            affiliateBusinessPartyVersionId: affVersion.id,
            affiliateNameSnapshot: affParty.name,
            affiliateCreditCodeSnapshot: affParty.unifiedSocialCreditCode!,
            amountCents: 100_000_000n,
            direction: "outflow",
            idempotencyKey: randomUUID(),
            sourceSnapshot: { contractRelationship: "inside", contractId: "HT-665-001" },
            // Deliberately omit costBearingCompany and put compA.version.id on debtor to reproduce #665!
            subjects: {
              debtor: { kind: "participating_company", id: compA.version.id },
              creditor: { kind: "downstream_counterparty", id: "supplier-665" }
            },
            impacts: [
              {
                idempotencyKey: randomUUID(),
                sourceImpactKey: "cost",
                impactKind: "confirmed_cost",
                costCategoryCode: "material",
                amountCents: 100_000_000n,
                direction: "increase",
                subjectRole: "cost_bearing_company",
                subject: { kind: "participating_company", id: compA.version.id }
              },
              {
                idempotencyKey: randomUUID(),
                sourceImpactKey: "payable",
                impactKind: "payable_increase",
                amountCents: 100_000_000n,
                direction: "increase",
                subjectRole: "payee",
                subject: { kind: "downstream_counterparty", id: "supplier-665" }
              }
            ]
          },
          actors.financeDirector.id
        );
      });

      // Seed a confirmed included_in_opening inside-contract cash return (100万 gross, 2万 fee, 98万 net cash) + a pending_review cash return (50万)
      const crHist665 = await exchange(
        "cr-hist-665-create",
        "POST",
        "/project-cash-returns",
        201,
        actors.keeper.token,
        {
          projectId: projMain.id,
          sourceKind: "inside_contract",
          linkedCompanyEntityId: compA.company.id,
          counterpartyName: "建材商665",
          grossReturnedAmountYuan: "1000000.00",
          handlingFeeYuan: "20000.00",
          netCashReceivedYuan: "980000.00",
          receivedOn: "2026-11-18",
          openingTreatment: "included_in_opening",
          reduceOriginalCost: true,
          evidenceReference: "历史回流收据665",
          idempotencyKey: randomUUID(),
          confirmationPassword: password
        }
      );
      expect(crHist665.body.status).toBe("confirmed");

      // Pending cash return (50万 fee=1万) MUST NOT penetrate projection!
      const crPending = await exchange(
        "cr-pending-create",
        "POST",
        "/project-cash-returns",
        201,
        actors.financeStaff.token,
        {
          projectId: projMain.id,
          sourceKind: "other",
          counterpartyName: "待复核回流方",
          grossReturnedAmountYuan: "500000.00",
          handlingFeeYuan: "10000.00",
          netCashReceivedYuan: "490000.00",
          receivedOn: "2026-11-19",
          openingTreatment: "included_in_opening",
          reduceOriginalCost: false,
          evidenceReference: "待复核回流凭证",
          idempotencyKey: randomUUID()
        }
      );
      expect(crPending.body.status).toBe("pending_review");

      // Active project-scoped non-operating incomes on projMain right now:
      // - public_cash post_opening_add: 3万 (3_000_000) -> bypass inflow
      // - compA post_opening_add:       5万 (5_000_000) -> company_project_funds_increase
      // - compC post_opening_add:     1.5万 (1_500_000) -> bypass inflow (non-participating!)
      // - compA included_in_opening:    4万 (4_000_000) -> NO actualFunds inflow
      // Excluded:
      // - compA company_daily:          9万 (projectId = null)
      // - compA reversed post:          1万
      // - compA reversed hist:          2万
      // - compA cancelled hist:       100元
      // => Project merged nonOperatingIncomeCents = 3 + 5 + 1.5 + 4 = 13.5万 = 13_500_000
      // => Project actualFunds.companyProjectFundsCents = 5万 = 5_000_000
      // => Project actualFunds.confirmedProjectInflowsCents = 3 + 5 + 1.5 = 9.5万 = 9_500_000 (NO 4万 hist, NO 98万 hist cash return!)

      const v1Project = await operatingProjection.getProjectView(actors.financeDirector.id, {
        projectId: projMain.id
      });
      expect(v1Project.integrity.moneyComplete).toBe(true);
      expect(v1Project.operating.confirmedIncomeCents).toBe("100000000");
      expect(v1Project.operating.receivableCents).toBe("100000000");
      expect(v1Project.operating.confirmedCostCents).toBe("2000000"); // 100万 - 100万 + 2万 fee (pending 1万 excluded!)
      expect(v1Project.operating.nonOperatingIncomeCents).toBe("13500000");
      // Profit = 100万 + 13.5万 - 2万 = 111.5万 = 111_500_000
      expect(v1Project.profitAndLoss.currentOperatingProfitCents).toBe("111500000");
      expect(v1Project.profitAndLoss.currentEstimatedProfitCents).toBe("111500000");
      expect(v1Project.actualFunds.companyProjectFundsCents).toBe("5000000");
      expect(v1Project.actualFunds.confirmedProjectInflowsCents).toBe("9500000");
      // #665 check: compA cost attribution collapses versionId & entityId into ONE row with costCents === "0"!
      expect(v1Project.costAttribution.byBearingCompany).toEqual([
        {
          kind: "participating_company",
          id: compA.company.id,
          name: compA.company.name,
          costCents: "0"
        }
      ]);

      // V2 check on same real PG16 data
      const v2Project = await operatingProjection.getProjectView(actors.financeDirector.id, {
        projectId: projMain.id,
        numericProtocolVersion: 2
      });
      expect(v2Project.schema).toBe("operating_projection/V2");
      expect(v2Project.integrity.moneyComplete).toBe(true);
      expect(v2Project.operating.nonOperatingIncomeYuan).toBe("135000.0000");
      expect(v2Project.profitAndLoss.currentOperatingProfitYuan).toBe("1115000.0000");

      // 记法 B: Single-company subledgers (both project-scoped company view & company-wide view)
      const compAView = await operatingProjection.getCompanyView(actors.financeDirector.id, {
        companyEntityId: compA.company.id
      });
      expect(compAView.integrity.moneyComplete).toBe(true);
      // compA receives 5万 post + 4万 hist = 9万 (NOT public_cash 3万, NOT compC 1.5万, NOT company_daily 9万!)
      expect(compAView.operating.nonOperatingIncomeCents).toBe("9000000");
      expect(compAView.operating.confirmedCostCents).toBe("0"); // #665 100万 - 100万 = 0!
      expect(compAView.profitAndLoss.currentOperatingProfitCents).toBe("9000000");
      expect(compAView.actualFunds.interSubjectBalanceCents).toBe("0");

      const compBView = await operatingProjection.getCompanyView(actors.financeDirector.id, {
        companyEntityId: compB.company.id
      });
      expect(compBView.integrity.moneyComplete).toBe(true);
      expect(compBView.operating.nonOperatingIncomeCents).toBe("0");
      expect(compBView.actualFunds.interSubjectBalanceCents).toBe("0");

      // Detail pagination + CSV export (no 409!)
      const detailPage = await operatingProjection.getProjectDetailPage(actors.financeDirector.id, {
        projectId: projMain.id,
        pageSize: 50
      });
      expect(detailPage.items.some((i) => i.sourceBusinessCode === noiCashPost.body.code)).toBe(true);
      expect(detailPage.items.some((i) => i.sourceBusinessCode === crHist665.body.code)).toBe(true);

      const exported = await operatingProjection.exportView(
        actors.financeDirector.id,
        { scopeKind: "project", projectId: projMain.id },
        password,
        "project_operating_ledger_detail"
      );
      const csvChunks: Buffer[] = [];
      for await (const chunk of exported.stream) {
        csvChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const csvText = Buffer.concat(csvChunks).toString("utf8");
      expect(csvText).toContain(noiCashPost.body.code);
      expect(csvText).toContain(crHist665.body.code);
      expect(csvText).toContain("营业外收入");

      // ProjectionSnapshotCache watermark check: warm hit -> reverse public_cash NOI -> immediate invalidation!
      const statsBeforeWarm = operatingProjection.getSnapshotCacheStats();
      await operatingProjection.getProjectView(actors.financeDirector.id, { projectId: projMain.id });
      const statsAfterWarm = operatingProjection.getSnapshotCacheStats();
      expect(statsAfterWarm.hits).toBeGreaterThan(statsBeforeWarm.hits);

      await exchange(
        "noi-cash-post-reverse",
        "POST",
        `/non-operating-incomes/${noiCashPost.body.id}/reversals`,
        201,
        actors.keeper.token,
        {
          expectedRegistrationId: await latestRegId(publicCashAccount.id),
          reason: "验证缓存水印立即失效",
          idempotencyKey: randomUUID(),
          confirmationPassword: password
        }
      );

      const v1AfterReverse = await operatingProjection.getProjectView(actors.financeDirector.id, {
        projectId: projMain.id
      });
      const statsAfterReverse = operatingProjection.getSnapshotCacheStats();
      expect(statsAfterReverse.invalidations).toBeGreaterThan(statsAfterWarm.invalidations);
      // 13.5万 - 3万 = 10.5万 = 10_500_000
      expect(v1AfterReverse.operating.nonOperatingIncomeCents).toBe("10500000");

      // =========================================================================
      // SCENARIO 3: ProjectCloseProfitService post-close needs_reconfirmation on real PG16
      // =========================================================================
      const closeCutoff = new Date("2026-12-08T00:00:00.000Z");
      await ownerDb.projectCloseAggregate.create({
        data: { projectId: projClose.id, revision: 5 }
      });
      const stageKeys = [
        "construction_completed",
        "owner_settlement_completed",
        "downstream_cost_confirmed",
        "tax_and_enterprise_clearing_completed",
        "final_profit_confirmed"
      ];
      const createdStageIds: string[] = [];
      for (const stageKey of stageKeys) {
        const createdStage = await ownerDb.$transaction(async (tx) => {
          const stage = await tx.projectCloseStageVersion.create({
            data: {
              projectId: projClose.id,
              stageKey,
              revision: 1,
              status: "completed",
              prerequisiteStageVersionIds: [...createdStageIds],
              projectionReadAt: closeCutoff,
              projectionCutoffAt: closeCutoff,
              projectionFingerprint: "fp-close-v1",
              amountSnapshot: {},
              stateSnapshot: {},
              basisSnapshot: { summary: "结项锁账基准" },
              confirmedByUserId: actors.chairman.id,
              confirmedAt: closeCutoff,
              idempotencyKey: randomUUID(),
              payloadFingerprint: randomUUID()
            }
          });
          if (stageKey === "downstream_cost_confirmed") {
            for (const specialty of ["contract", "finance"]) {
              const attestation = await tx.projectCloseProfessionalAttestation.create({
                data: {
                  projectId: projClose.id,
                  specialty,
                  revision: 1,
                  projectionReadAt: closeCutoff,
                  projectionCutoffAt: closeCutoff,
                  projectionFingerprint: "fp-close-v1",
                  basisSnapshot: { summary: "专业确认" },
                  attestedByUserId: actors.financeDirector.id,
                  attestedAt: closeCutoff,
                  idempotencyKey: randomUUID(),
                  payloadFingerprint: randomUUID()
                }
              });
              await tx.projectCloseStageAttestationLink.create({
                data: { stageVersionId: stage.id, attestationId: attestation.id, specialty }
              });
            }
          }
          if (stageKey === "final_profit_confirmed") {
            const submission = await tx.projectCloseDecisionSubmission.create({
              data: {
                projectId: projClose.id,
                decisionKind: "final_profit",
                revision: 1,
                previousSubmissionId: null,
                prerequisiteStageVersionIds: [...createdStageIds],
                profitConfirmationId: null,
                profitStageVersionId: null,
                projectionReadAt: closeCutoff,
                projectionCutoffAt: closeCutoff,
                projectionFingerprint: "fp-close-v1",
                amountSnapshot: {},
                stateSnapshot: {},
                participantsSnapshot: [],
                proposalSnapshot: { finalProfitCents: "0" },
                basisSnapshot: { summary: "财务提交最终利润" },
                preparedByUserId: actors.financeDirector.id,
                preparedAt: closeCutoff,
                submittedByUserId: actors.financeDirector.id,
                submittedAt: closeCutoff,
                idempotencyKey: randomUUID(),
                payloadFingerprint: randomUUID()
              }
            });
            await tx.projectCloseProfitConfirmation.create({
              data: {
                projectId: projClose.id,
                stageVersionId: stage.id,
                submissionId: submission.id,
                revision: 1,
                previousConfirmationId: null,
                finalProfitCents: 0n,
                projectionReadAt: closeCutoff,
                projectionCutoffAt: closeCutoff,
                projectionFingerprint: "fp-close-v1",
                formulaVersion: "V1",
                amountSnapshot: {},
                sourceSnapshot: {},
                basisSnapshot: { summary: "董事长确认最终利润" },
                confirmedByUserId: actors.chairman.id,
                confirmedAt: closeCutoff,
                idempotencyKey: randomUUID(),
                payloadFingerprint: randomUUID()
              }
            });
          }
          return stage;
        });
        createdStageIds.push(createdStage.id);
      }

      // Create & direct-confirm a project-scoped non-operating income on projClose -> MUST immediately reopen final_profit_confirmed!
      const closeNoi = await exchange(
        "close-noi-create",
        "POST",
        "/non-operating-incomes",
        201,
        actors.keeper.token,
        {
          scopeKey: "public_cash",
          expectedRegistrationId: await latestRegId(publicCashAccount.id),
          projectId: projClose.id,
          incomeCategory: "insurance_claim",
          payerName: "结项后补到账理赔",
          amountYuan: "8000.00",
          receivedOn: "2026-12-09",
          openingTreatment: "post_opening_add",
          evidenceReference: "结项后理赔回单",
          idempotencyKey: randomUUID(),
          confirmationPassword: password
        }
      );
      expect(closeNoi.body.status).toBe("confirmed");

      const closeImpacts = await ownerDb.projectCloseImpact.findMany({
        where: { projectId: projClose.id }
      });
      expect(
        closeImpacts.some(
          (i) => i.sourceType === "non_operating_income" && i.sourceId === `${closeNoi.body.id}:confirmed`
        )
      ).toBe(true);

      const reopenedFinalProfit = await ownerDb.projectCloseStageVersion.findFirstOrThrow({
        where: { projectId: projClose.id, stageKey: "final_profit_confirmed" },
        orderBy: { revision: "desc" }
      });
      expect(reopenedFinalProfit.revision).toBe(2);
      expect(reopenedFinalProfit.status).toBe("needs_reconfirmation");

      // =========================================================================
      // SCENARIO 4: GET /fund-accounts (buildFundAccountHistoryDetails) on real PG16
      // Verify 3 historical included_in_opening types + advance_reversal +
      // non_operating_income / non_operating_income_reversal NEVER fall back to correction
      // =========================================================================

      // Create an advance_receipt (post_opening_add) and reverse it on public_cash, plus an included_in_opening advance_receipt!
      const advPost = await exchange(
        "adv-post-create",
        "POST",
        "/fund-account-advance-receipts",
        201,
        actors.keeper.token,
        {
          scopeKey: "public_cash",
          expectedRegistrationId: await latestRegId(publicCashAccount.id),
          contributorKind: "person",
          contributorName: "林总689",
          projectId: projMain.id,
          amountYuan: "6000.00",
          receivedOn: "2026-12-09",
          openingTreatment: "post_opening_add",
          evidenceReference: "日常垫资收据689",
          idempotencyKey: randomUUID(),
          confirmationPassword: password
        }
      );
      await exchange(
        "adv-post-reverse",
        "POST",
        `/fund-account-advance-receipts/${advPost.body.id}/reversals`,
        201,
        actors.keeper.token,
        {
          expectedRegistrationId: await latestRegId(publicCashAccount.id),
          reason: "验证明细账垫资冲销类型映射",
          idempotencyKey: randomUUID(),
          confirmationPassword: password
        }
      );
      const advHist = await exchange(
        "adv-hist-create",
        "POST",
        "/fund-account-advance-receipts",
        201,
        actors.keeper.token,
        {
          scopeKey: "public_cash",
          contributorKind: "person",
          contributorName: "张股东历史689",
          projectId: projMain.id,
          amountYuan: "12000.00",
          receivedOn: "2026-11-15",
          openingTreatment: "included_in_opening",
          historicalRepaymentStatus: "partial",
          historicalRepaidYuan: "2000.00",
          evidenceReference: "历史垫资借条689",
          idempotencyKey: randomUUID(),
          confirmationPassword: password
        }
      );

      // Read full account ledgers via HTTP GET /fund-accounts
      const fundAccountsRes = await exchange(
        "fund-accounts-list",
        "GET",
        "/fund-accounts",
        200,
        actors.financeDirector.token
      );
      const accounts = fundAccountsRes.body.accounts as Array<{
        scopeKey: string;
        ledgerEntries: Array<Record<string, unknown>>;
      }>;
      const publicCashLedger = accounts.find((a) => a.scopeKey === "public_cash")!.ledgerEntries;
      const compALedger = accounts.find((a) => a.scopeKey === `company:${compA.company.id}`)!.ledgerEntries;

      // Public cash has: non_operating_income, non_operating_income_reversal, advance_receipt, advance_reversal,
      // PLUS historical cash_return (crHist665) & historical advance_receipt (advHist)!
      // ZERO non-correction registration kinds may fall back to "correction"!
      for (const entry of [...publicCashLedger, ...compALedger]) {
        if (entry.kind !== "correction") {
          expect(entry.businessKind).not.toBe("correction");
        }
      }

      expect(
        publicCashLedger.some(
          (e) =>
            e.businessKind === "advance_reversal" &&
            e.detailPath === `/资金账户/垫资借款/${advPost.body.id}` &&
            e.affectsBalance === true
        )
      ).toBe(true);
      expect(
        publicCashLedger.some(
          (e) =>
            e.businessKind === "non_operating_income" &&
            e.detailPath === `/资金账户/营业外收入/${noiCashPost.body.id}` &&
            e.affectsBalance === true
        )
      ).toBe(true);
      expect(
        publicCashLedger.some(
          (e) =>
            e.businessKind === "non_operating_income_reversal" &&
            e.detailPath === `/资金账户/营业外收入/${noiCashPost.body.id}` &&
            e.affectsBalance === true
        )
      ).toBe(true);
      expect(
        publicCashLedger.some(
          (e) =>
            e.entrySource === "cash_return" &&
            e.includedInOpening === true &&
            e.affectsBalance === false &&
            e.direction === "none" &&
            e.changeYuan === null &&
            e.originalAmountYuan === "980000.0000" &&
            e.detailPath === `/资金账户/项目现金回流/${crHist665.body.id}`
        )
      ).toBe(true);
      expect(
        publicCashLedger.some(
          (e) =>
            e.entrySource === "advance_receipt" &&
            e.includedInOpening === true &&
            e.affectsBalance === false &&
            e.direction === "none" &&
            e.changeYuan === null &&
            e.originalAmountYuan === "12000.0000" &&
            e.detailPath === `/资金账户/垫资借款/${advHist.body.id}`
        )
      ).toBe(true);
      // Pending cash return MUST NOT appear in ledger
      expect(publicCashLedger.some((e) => e.id === `cash-return:${crPending.body.id}`)).toBe(false);

      // Company A has historical included_in_opening non_operating_income (noiCompAHist = 40000.0000)
      expect(
        compALedger.some(
          (e) =>
            e.entrySource === "non_operating_income" &&
            e.includedInOpening === true &&
            e.affectsBalance === false &&
            e.direction === "none" &&
            e.changeYuan === null &&
            e.originalAmountYuan === "40000.0000" &&
            e.detailPath === `/资金账户/营业外收入/${noiCompAHist.body.id}`
        )
      ).toBe(true);
    } finally {
      await app.close();
      await ownerDb.$disconnect();
    }
  },
  180_000
);
