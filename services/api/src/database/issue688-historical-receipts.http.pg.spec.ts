import "reflect-metadata";

import { NestFactory } from "@nestjs/core";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import { randomBytes, randomUUID } from "node:crypto";
import { AppModule } from "../app.module";
import { apiJsonReplacer } from "../api-json-replacer";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { ContractBankVerificationService } from "../contract-ledger/contract-bank-verification.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { createApiValidationPipe } from "../validation/api-validation";
import { PrismaService } from "./prisma.service";

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+8k8AAAAASUVORK5CYII=",
  "base64"
);

const shouldRun = process.env.ISSUE688_PG16_RUN === "1";
const testFn = shouldRun ? it : it.skip;

interface LegacySeedIds {
  userId: string;
  projectId: string;
  accountId: string;
  openingRegId: string;
  cashReturnRegId: string;
  cashReturnBatchId: string;
  cashReturnId: string;
  advanceRegId: string;
  advanceBatchId: string;
  advanceId: string;
}

testFn(
  "Issue #688 real PG16 (non-superuser jiangkong_runtime) T1 acceptance across all 7 scenarios",
  async () => {
    const ownerUrl = process.env.ISSUE688_OWNER_URL;
    const legacySeedRaw = process.env.ISSUE688_LEGACY_SEED_JSON;
    if (!ownerUrl) throw new Error("Missing ISSUE688_OWNER_URL");
    if (!legacySeedRaw) throw new Error("Missing ISSUE688_LEGACY_SEED_JSON");
    const legacy: LegacySeedIds = JSON.parse(legacySeedRaw);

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
      const suffix = randomBytes(3).toString("hex");
      const password = `Issue688Pass!${suffix}`;
      const wrongPassword = `Wrong688Pass!${suffix}`;
      const passwordHash = await hash(password, 10);

      // =========================================================================
      // SCENARIO 1: Migration #385 clean apply, legacy backfill strictly
      // `post_opening_add`, non-superuser `jiangkong_runtime` & `jiangkong_backup_reader`
      // privilege assertions
      // =========================================================================
      const [identity] = await runtimePrisma.$queryRaw<
        Array<{ actor: string; superuser: boolean }>
      >`
        SELECT current_user::text AS actor, rolsuper AS superuser
        FROM pg_roles WHERE rolname = current_user
      `;
      expect(identity).toEqual({ actor: "jiangkong_runtime", superuser: false });

      // Legacy pre-#385 rows whose receivedOn < asOfDate MUST still be backfilled as post_opening_add
      const legacyCashReturn = await ownerDb.projectCashReturnRegistration.findUniqueOrThrow({
        where: { id: legacy.cashReturnId }
      });
      expect(legacyCashReturn.openingTreatment).toBe("post_opening_add");
      expect(legacyCashReturn.status).toBe("confirmed");
      expect(legacyCashReturn.anchorAsOfDate).toBe("2026-12-07");
      expect(legacyCashReturn.receivedOn).toBe("2026-11-20");

      const legacyAdvance = await ownerDb.registeredFundAdvanceReceipt.findUniqueOrThrow({
        where: { id: legacy.advanceId }
      });
      expect(legacyAdvance.openingTreatment).toBe("post_opening_add");
      expect(legacyAdvance.status).toBe("confirmed");
      expect(legacyAdvance.anchorAsOfDate).toBe("2026-12-07");
      expect(legacyAdvance.receivedOn).toBe("2026-11-25");
      expect(legacyAdvance.historicalRepaymentStatus).toBe("unrepaid");
      expect(legacyAdvance.historicalRepaidYuan.toFixed(4)).toBe("0.0000");
      expect(legacyAdvance.code).toMatch(/^DZJK-20261125-\d{3}$/u);

      // PostgreSQL catalog privilege checks on jiangkong_runtime & jiangkong_backup_reader
      const [privs] = await ownerDb.$queryRaw<
        Array<{
          rt_cr_sel: boolean;
          rt_cr_ins: boolean;
          rt_cr_upd: boolean;
          rt_cr_del: boolean;
          rt_adv_sel: boolean;
          rt_adv_ins: boolean;
          rt_adv_upd: boolean;
          rt_adv_del: boolean;
          rt_adv_upd_grant: boolean;
          rt_co_upd: boolean;
          rt_co_del: boolean;
          rt_co_trunc: boolean;
          rt_noi_sel: boolean;
          rt_noi_ins: boolean;
          rt_noi_upd: boolean;
          rt_noi_del: boolean;
          bk_noi_sel: boolean;
          bk_noi_ins: boolean;
          bk_noi_upd: boolean;
          bk_noi_del: boolean;
          pub_fn_exec_count: number;
        }>
      >`
        SELECT
          has_table_privilege('jiangkong_runtime', 'public."ProjectCashReturnRegistration"', 'SELECT') AS rt_cr_sel,
          has_table_privilege('jiangkong_runtime', 'public."ProjectCashReturnRegistration"', 'INSERT') AS rt_cr_ins,
          has_table_privilege('jiangkong_runtime', 'public."ProjectCashReturnRegistration"', 'UPDATE') AS rt_cr_upd,
          has_table_privilege('jiangkong_runtime', 'public."ProjectCashReturnRegistration"', 'DELETE') AS rt_cr_del,
          has_table_privilege('jiangkong_runtime', 'public."RegisteredFundAdvanceReceipt"', 'SELECT') AS rt_adv_sel,
          has_table_privilege('jiangkong_runtime', 'public."RegisteredFundAdvanceReceipt"', 'INSERT') AS rt_adv_ins,
          has_table_privilege('jiangkong_runtime', 'public."RegisteredFundAdvanceReceipt"', 'UPDATE') AS rt_adv_upd,
          has_table_privilege('jiangkong_runtime', 'public."RegisteredFundAdvanceReceipt"', 'DELETE') AS rt_adv_del,
          has_table_privilege('jiangkong_runtime', 'public."RegisteredFundAdvanceReceipt"', 'UPDATE WITH GRANT OPTION') AS rt_adv_upd_grant,
          has_table_privilege('jiangkong_runtime', 'public."RegisteredFundCompanyOwnedReceipt"', 'UPDATE') AS rt_co_upd,
          has_table_privilege('jiangkong_runtime', 'public."RegisteredFundCompanyOwnedReceipt"', 'DELETE') AS rt_co_del,
          has_table_privilege('jiangkong_runtime', 'public."RegisteredFundCompanyOwnedReceipt"', 'TRUNCATE') AS rt_co_trunc,
          has_table_privilege('jiangkong_runtime', 'public."NonOperatingIncomeRegistration"', 'SELECT') AS rt_noi_sel,
          has_table_privilege('jiangkong_runtime', 'public."NonOperatingIncomeRegistration"', 'INSERT') AS rt_noi_ins,
          has_table_privilege('jiangkong_runtime', 'public."NonOperatingIncomeRegistration"', 'UPDATE') AS rt_noi_upd,
          has_table_privilege('jiangkong_runtime', 'public."NonOperatingIncomeRegistration"', 'DELETE') AS rt_noi_del,
          has_table_privilege('jiangkong_backup_reader', 'public."NonOperatingIncomeRegistration"', 'SELECT') AS bk_noi_sel,
          has_table_privilege('jiangkong_backup_reader', 'public."NonOperatingIncomeRegistration"', 'INSERT') AS bk_noi_ins,
          has_table_privilege('jiangkong_backup_reader', 'public."NonOperatingIncomeRegistration"', 'UPDATE') AS bk_noi_upd,
          has_table_privilege('jiangkong_backup_reader', 'public."NonOperatingIncomeRegistration"', 'DELETE') AS bk_noi_del,
          (
            SELECT count(*)::int FROM pg_proc p
            JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public'
              AND p.proname IN (
                'jg_project_cash_return_date_guard',
                'jg_registered_fund_advance_date_guard',
                'jg_registered_fund_advance_reversal_check',
                'jg_registered_fund_advance_immutable',
                'jg_non_operating_income_date_guard',
                'jg_non_operating_income_predecessor',
                'jg_non_operating_income_receipt_check',
                'jg_non_operating_income_reversal_check',
                'jg_non_operating_income_immutable',
                'jg_efb_advance_receipt_guard',
                'jg_efb_non_operating_income_guard',
                'jg_efb_cash_return_guard',
                'jg_efb_offline_paid_backfill_guard'
              )
              AND has_function_privilege('public', p.oid, 'EXECUTE')
          ) AS pub_fn_exec_count
      `;
      expect(privs).toEqual({
        rt_cr_sel: true,
        rt_cr_ins: true,
        rt_cr_upd: true,
        rt_cr_del: false,
        rt_adv_sel: true,
        rt_adv_ins: true,
        rt_adv_upd: true,
        rt_adv_del: false,
        rt_adv_upd_grant: false,
        rt_co_upd: false,
        rt_co_del: false,
        rt_co_trunc: false,
        rt_noi_sel: true,
        rt_noi_ins: true,
        rt_noi_upd: true,
        rt_noi_del: false,
        bk_noi_sel: true,
        bk_noi_ins: false,
        bk_noi_upd: false,
        bk_noi_del: false,
        pub_fn_exec_count: 0
      });

      // =========================================================================
      // Seed actors, companies, projects, and contracts for Scenarios 2-7
      // =========================================================================
      await ownerDb.user.update({
        where: { id: legacy.userId },
        data: { name: "在任保管人", passwordHash, isActive: true, mustChangePassword: false }
      });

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
        const phone = `188${String(68800000 + phoneSuffix).slice(0, 8)}`;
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
        keeper: { id: legacy.userId, phone: "13900006881", name: "在任保管人", token: "" },
        otherCompDir: await createUser("非在任综合部主管", 11, ["comprehensive_director"]),
        dualHat: await createUser("综合兼财务主管", 12, ["comprehensive_director", "finance_director"]),
        financeStaff: await createUser("出纳测试员", 13, ["finance_staff"]),
        financeDirector: await createUser("财务主管测试员", 14, ["finance_director"]),
        financeAccountant: await createUser("会计只读测试员", 15, ["finance_accountant"]),
        chairman: await createUser("董事长测试员", 16, ["chairman"]),
        employee: await createUser("普通员工测试员", 17, ["employee"])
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
        if (!actor.token) throw new Error(`Missing accessToken for ${actor.name}`);
      }
      // Upload canvas signature for financeDirector & keeper so balance correction confirmation works via HTTP
      for (const signer of [actors.financeDirector, actors.keeper, actors.chairman]) {
        const sigForm = new FormData();
        sigForm.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), "sig.png");
        await exchange(`sig-${signer.name}`, "POST", "/me/signature/canvas", 201, signer.token, sigForm);
      }

      const uploadPng = async (
        urlPath: string,
        token: string,
        filename: string
      ): Promise<string> => {
        const form = new FormData();
        form.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), filename);
        const res = await exchange(`upload-${filename}`, "POST", urlPath, 201, token, form);
        return res.body.id;
      };

      const start = new Date("2026-12-01T00:00:00.000Z");
      const project1 = await ownerDb.project.create({
        data: {
          code: `JGXM-688-${suffix}`,
          name: "688历史补录验收项目",
          isActive: true
        }
      });
      const pmUser = await ownerDb.user.create({
        data: {
          name: "项目经理688",
          phone: `18868800099`,
          passwordHash,
          mustChangePassword: false,
          isActive: true
        }
      });
      await ownerDb.userPosition.create({
        data: { userId: pmUser.id, positionId: posMap.project_manager.id, projectId: project1.id }
      });
      await ownerDb.projectMember.create({
        data: { projectId: project1.id, userId: pmUser.id, positionKey: "project_manager" }
      });

      const createCompany = async (name: string, codeSuffix: string) => {
        const creditCode = `9153010068${codeSuffix}${suffix.toUpperCase()}`.slice(0, 18);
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
        await ownerDb.projectParticipatingCompany.create({
          data: {
            projectId: project1.id,
            companyEntityId: company.id,
            companyEntityVersionId: version.id,
            companyNameSnapshot: name,
            companyCreditCodeSnapshot: creditCode,
            effectiveFrom: start,
            changeReason: "688验收",
            addedByUserId: actors.chairman.id
          }
        });
        return company;
      };

      const companyA = await createCompany("云南688主公司A", "AA");
      const companyB = await createCompany("云南688未知余额公司B", "BB");

      // Company A account (known balance = 5000.0000, asOfDate = 2026-12-07)
      const companyAAccount = await ownerDb.registeredFundAccount.create({
        data: {
          scopeKey: `company:${companyA.id}`,
          kind: "company",
          companyEntityId: companyA.id,
          writeRevision: 1
        }
      });
      const companyAOpening = await ownerDb.fundAccountBalanceRegistration.create({
        data: {
          accountId: companyAAccount.id,
          version: 1,
          kind: "opening",
          status: "confirmed",
          balanceYuan: "5000.0000",
          asOfDate: "2026-12-07",
          evidenceReference: "公司A期初核对",
          reconciliationNote: "公司A期初",
          reason: "公司A期初",
          idempotencyKey: randomUUID(),
          payloadFingerprint: "a".repeat(64),
          createdByUserId: actors.financeStaff.id,
          confirmedByUserId: actors.financeDirector.id,
          confirmedAt: start,
          sources: {
            create: [
              {
                lineNo: 1,
                amountYuan: "5000.0000",
                sourceStatus: "known",
                sourceName: "公司A期初余额",
                projectStatus: "project",
                projectId: project1.id
              }
            ]
          }
        }
      });

      // Company B account (UNKNOWN balance = NULL, asOfDate = 2026-12-07)
      const companyBAccount = await ownerDb.registeredFundAccount.create({
        data: {
          scopeKey: `company:${companyB.id}`,
          kind: "company",
          companyEntityId: companyB.id,
          writeRevision: 1
        }
      });
      const companyBOpening = await ownerDb.fundAccountBalanceRegistration.create({
        data: {
          accountId: companyBAccount.id,
          version: 1,
          kind: "opening",
          status: "confirmed",
          balanceYuan: null,
          asOfDate: "2026-12-07",
          evidenceReference: "公司B余额待核对",
          reconciliationNote: "余额暂未知",
          reason: "公司B余额待核对",
          idempotencyKey: randomUUID(),
          payloadFingerprint: "b".repeat(64),
          createdByUserId: actors.financeStaff.id,
          confirmedByUserId: actors.financeDirector.id,
          confirmedAt: start
        }
      });

      const personParty = await ownerDb.businessParty.create({
        data: {
          name: "李垫资自然人",
          normalizedName: `person-688-${suffix}`,
          createdByUserId: actors.chairman.id
        }
      });

      const affiliateParty = await ownerDb.businessParty.create({
        data: {
          name: "云南688挂靠施工企业",
          normalizedName: `aff-688-${suffix}`,
          unifiedSocialCreditCode: `91530100AF${suffix.toUpperCase()}`.slice(0, 18),
          createdByUserId: actors.chairman.id
        }
      });
      const affiliateVersion = await ownerDb.businessPartyVersion.create({
        data: {
          businessPartyId: affiliateParty.id,
          versionNo: 1,
          snapshot: { name: affiliateParty.name },
          createdByUserId: actors.chairman.id
        }
      });
      const affiliateAssignment = await ownerDb.projectAffiliateAssignment.create({
        data: {
          projectId: project1.id,
          businessPartyId: affiliateParty.id,
          businessPartyVersionId: affiliateVersion.id,
          affiliateNameSnapshot: affiliateParty.name,
          affiliateCreditCodeSnapshot: affiliateParty.unifiedSocialCreditCode,
          effectiveFrom: start,
          changeReason: "688验收挂靠",
          assignedByUserId: actors.chairman.id
        }
      });
      await ownerDb.project.update({
        where: { id: project1.id },
        data: { operatingLedgerEffectiveDate: start }
      });

      // Helper to read latest confirmed registration on an account
      const latestConfirmed = (accountId: string) =>
        ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
          where: { accountId, status: "confirmed" },
          orderBy: { version: "desc" },
          include: { sources: { orderBy: { lineNo: "asc" } } }
        });

      // =========================================================================
      // SCENARIO 2: `included_in_opening` skips balance registration / conservation
      // triggers + three-state date enforcement (HTTP + SQL) + unknown balance support
      // =========================================================================
      const pubBeforeS2 = await latestConfirmed(legacy.accountId);
      const regCountBeforeS2 = await ownerDb.fundAccountBalanceRegistration.count({
        where: { accountId: legacy.accountId }
      });

      // 2a. Three-state date HTTP validation on cash return
      await exchange(
        "s2-cr-post-before-anchor-400",
        "POST",
        "/project-cash-returns",
        400,
        actors.keeper.token,
        {
          expectedRegistrationId: pubBeforeS2.id,
          openingTreatment: "post_opening_add",
          idempotencyKey: randomUUID(),
          projectId: project1.id,
          sourceKind: "other",
          counterpartyName: "日期测试方",
          grossReturnedAmountYuan: "100.00",
          netCashReceivedYuan: "100.00",
          handlingFeeYuan: "0.00",
          receivedOn: "2026-12-06",
          evidenceReference: "早于基准日禁选核对后实收"
        }
      );

      await exchange(
        "s2-cr-hist-after-anchor-400",
        "POST",
        "/project-cash-returns",
        400,
        actors.keeper.token,
        {
          openingTreatment: "included_in_opening",
          idempotencyKey: randomUUID(),
          projectId: project1.id,
          sourceKind: "other",
          counterpartyName: "日期测试方",
          grossReturnedAmountYuan: "100.00",
          netCashReceivedYuan: "100.00",
          handlingFeeYuan: "0.00",
          receivedOn: "2026-12-08",
          evidenceReference: "晚于基准日禁选已含期初",
          confirmationPassword: password
        }
      );

      // 2b. `included_in_opening` cash return on 2026-12-05 (< anchor) & 2026-12-07 (=== anchor):
      // MUST NOT create FundAccountBalanceRegistration or change balance
      const histCashReturn = await exchange(
        "s2-cr-hist-before-anchor-201",
        "POST",
        "/project-cash-returns",
        201,
        actors.keeper.token,
        {
          openingTreatment: "included_in_opening",
          idempotencyKey: randomUUID(),
          projectId: project1.id,
          sourceKind: "other",
          counterpartyName: "历史现场零星回流",
          grossReturnedAmountYuan: "400.00",
          netCashReceivedYuan: "400.00",
          handlingFeeYuan: "0.00",
          receivedOn: "2026-12-05",
          evidenceReference: "12月5日已含期初现金回流",
          confirmationPassword: password
        }
      );
      expect(histCashReturn.body.status).toBe("confirmed");
      expect(histCashReturn.body.openingTreatment).toBe("included_in_opening");
      expect(histCashReturn.body.registrationId).toBeNull();
      expect(histCashReturn.body.sourceBatchId).toBeNull();

      // 2c. `included_in_opening` advance receipt on public_cash (2026-12-07 === anchor)
      const histAdvOnAnchor = await exchange(
        "s2-adv-hist-on-anchor-201",
        "POST",
        "/fund-account-advance-receipts",
        201,
        actors.keeper.token,
        {
          scopeKey: "public_cash",
          openingTreatment: "included_in_opening",
          idempotencyKey: randomUUID(),
          contributorKind: "person",
          contributorName: personParty.name,
          projectId: project1.id,
          amountYuan: "300.0000",
          receivedOn: "2026-12-07",
          evidenceReference: "12月7日接管当日已含期初垫资",
          confirmationPassword: password
        }
      );
      expect(histAdvOnAnchor.body.status).toBe("confirmed");
      expect(histAdvOnAnchor.body.registrationId).toBeNull();
      expect(histAdvOnAnchor.body.sourceBatchId).toBeNull();

      // Balance & FundAccountBalanceRegistration count MUST remain completely unchanged!
      const pubAfterHist = await latestConfirmed(legacy.accountId);
      const regCountAfterHist = await ownerDb.fundAccountBalanceRegistration.count({
        where: { accountId: legacy.accountId }
      });
      expect(regCountAfterHist).toBe(regCountBeforeS2);
      expect(pubAfterHist.id).toBe(pubBeforeS2.id);
      expect(pubAfterHist.balanceYuan?.toFixed(4)).toBe(pubBeforeS2.balanceYuan?.toFixed(4));

      // 2d. Unknown balance (`balanceYuan IS NULL`) on Company B:
      // post_opening_add REJECTED (409), included_in_opening SUCCEEDS (201)
      await exchange(
        "s2-companyB-unknown-post-409",
        "POST",
        "/fund-account-advance-receipts",
        409,
        actors.financeDirector.token,
        {
          scopeKey: `company:${companyB.id}`,
          expectedRegistrationId: companyBOpening.id,
          openingTreatment: "post_opening_add",
          idempotencyKey: randomUUID(),
          contributorKind: "person",
          contributorName: personParty.name,
          projectId: project1.id,
          amountYuan: "200.0000",
          receivedOn: "2026-12-08",
          evidenceReference: "未知余额禁实时入账"
        }
      );
      const unknownBalHist = await exchange(
        "s2-companyB-unknown-hist-201",
        "POST",
        "/fund-account-advance-receipts",
        201,
        actors.financeDirector.token,
        {
          scopeKey: `company:${companyB.id}`,
          openingTreatment: "included_in_opening",
          idempotencyKey: randomUUID(),
          contributorKind: "person",
          contributorName: personParty.name,
          projectId: project1.id,
          amountYuan: "200.0000",
          receivedOn: "2026-12-04",
          evidenceReference: "未知余额允许历史补录",
          confirmationPassword: password
        }
      );
      expect(unknownBalHist.body.status).toBe("confirmed");
      expect(unknownBalHist.body.registrationId).toBeNull();

      // 2e. Direct SQL date_guard trigger checks on both tables
      await expect(
        ownerDb.$executeRaw`
          INSERT INTO public."ProjectCashReturnRegistration" (
            "id", "code", "status", "openingTreatment", "anchorAsOfDate", "revision",
            "accountId", "projectId", "sourceKind", "counterpartyName",
            "grossReturnedAmountCents", "handlingFeeAmountCents", "netCashReceivedCents",
            "receivedOn", "evidenceReference", "createdByUserId", "confirmedAt", "confirmedByUserId",
            "idempotencyKey", "payloadFingerprint", "updatedAt"
          ) VALUES (
            ${randomUUID()}, 'XJHL-SQL-BAD1', 'confirmed', 'included_in_opening', '2026-12-07', 1,
            ${legacy.accountId}, ${project1.id}, 'other', 'SQL拦截',
            10000, 0, 10000, '2026-12-08', 'SQL测试', ${actors.keeper.id}, now(), ${actors.keeper.id},
            ${randomUUID()}, ${"d".repeat(64)}, now()
          )
        `
      ).rejects.toThrow(/included_in_opening project cash return date cannot exceed anchorAsOfDate/u);

      await expect(
        ownerDb.$executeRaw`
          INSERT INTO public."RegisteredFundAdvanceReceipt" (
            "id", "code", "status", "openingTreatment", "anchorAsOfDate", "revision",
            "accountId", "contributorKind", "contributorId", "contributorNameSnapshot",
            "projectId", "amountYuan", "historicalRepaymentStatus", "historicalRepaidYuan",
            "receivedOn", "evidenceReference", "createdByUserId", "confirmedAt", "confirmedByUserId",
            "idempotencyKey", "payloadFingerprint", "updatedAt"
          ) VALUES (
            ${randomUUID()}, 'DZJK-SQL-BAD1', 'confirmed', 'included_in_opening', '2026-12-07', 1,
            ${companyAAccount.id}, 'person', ${personParty.id}, ${personParty.name},
            ${project1.id}, 100.0000, 'unrepaid', 0,
            '2026-12-08', 'SQL测试', ${actors.financeDirector.id}, now(), ${actors.financeDirector.id},
            ${randomUUID()}, ${"e".repeat(64)}, now()
          )
        `
      ).rejects.toThrow(/included_in_opening advance receipt date cannot exceed anchorAsOfDate/u);

      // =========================================================================
      // SCENARIO 3: Confirmed `correction` (same-day re-anchor AND advancing asOfDate)
      // blocks reversal of prior `post_opening_add` (Service + SQL), while
      // `included_in_opening` remains reversible
      // =========================================================================
      const postCashReturn = await exchange(
        "s3-post-cr-201",
        "POST",
        "/project-cash-returns",
        201,
        actors.keeper.token,
        {
          expectedRegistrationId: pubAfterHist.id,
          openingTreatment: "post_opening_add",
          idempotencyKey: randomUUID(),
          projectId: project1.id,
          sourceKind: "other",
          counterpartyName: "核对当日实收现金回流",
          grossReturnedAmountYuan: "500.00",
          netCashReceivedYuan: "500.00",
          handlingFeeYuan: "0.00",
          receivedOn: "2026-12-07",
          evidenceReference: "12月7日核对后实收现金回流"
        }
      );
      expect(postCashReturn.body.openingTreatment).toBe("post_opening_add");
      expect(postCashReturn.body.registeredBalanceYuan).toBe("11800.0000");

      const postAdvance = await exchange(
        "s3-post-adv-201",
        "POST",
        "/fund-account-advance-receipts",
        201,
        actors.keeper.token,
        {
          scopeKey: "public_cash",
          expectedRegistrationId: postCashReturn.body.registrationId,
          openingTreatment: "post_opening_add",
          idempotencyKey: randomUUID(),
          contributorKind: "person",
          contributorName: personParty.name,
          projectId: project1.id,
          amountYuan: "600.0000",
          receivedOn: "2026-12-07",
          evidenceReference: "12月7日核对后实收垫资"
        }
      );
      expect(postAdvance.body.openingTreatment).toBe("post_opening_add");
      expect(postAdvance.body.registeredBalanceYuan).toBe("12400.0000");

      // Perform a REAL HTTP SAME-DAY re-anchor `correction` (asOfDate still '2026-12-07', version incremented!)
      const beforeSameDayCorr = await latestConfirmed(legacy.accountId);
      const sameDayCorrSubmitted = await exchange(
        "s3-same-day-corr-submit-201",
        "POST",
        "/fund-accounts/corrections",
        201,
        actors.financeStaff.token,
        {
          scopeKey: "public_cash",
          previousRegistrationId: beforeSameDayCorr.id,
          balanceYuan: beforeSameDayCorr.balanceYuan!.toFixed(4),
          asOfDate: "2026-12-07",
          evidenceReference: "同日重锚余额更正",
          reconciliationNote: "同日重锚余额更正",
          reason: "同日重锚余额更正",
          idempotencyKey: randomUUID(),
          sources: beforeSameDayCorr.sources.map((s) => ({
            amountYuan: s.amountYuan.toFixed(4),
            sourceStatus: s.sourceStatus,
            sourceName: s.sourceName,
            projectStatus: s.projectStatus,
            projectId: s.projectId,
            previousSourceBatchId: s.id
          }))
        }
      );
      const sameDayCorrId: string = sameDayCorrSubmitted.body.id;
      await exchange(
        "s3-same-day-corr-confirm-201",
        "POST",
        `/fund-accounts/registrations/${sameDayCorrId}/confirm`,
        201,
        actors.financeDirector.token,
        {
          idempotencyKey: randomUUID(),
          expectedApprovalInstanceId: sameDayCorrSubmitted.body.approvalInstanceId,
          reviewNote: "同日重锚核对确认"
        }
      );

      // 3a. HTTP Service MUST block reversing BOTH prior post_opening_add receipts after same-day correction
      const blockedCr = await exchange(
        "s3-cr-blocked-after-same-day-corr-409",
        "POST",
        `/project-cash-returns/${postCashReturn.body.id}/reversals`,
        409,
        actors.keeper.token,
        {
          expectedRegistrationId: sameDayCorrId,
          idempotencyKey: randomUUID(),
          reason: "尝试跨同日更正冲销",
          confirmationPassword: password
        }
      );
      expect(String(blockedCr.body.message)).toContain("余额核对更正");

      const blockedAdv = await exchange(
        "s3-adv-blocked-after-same-day-corr-409",
        "POST",
        `/fund-account-advance-receipts/${postAdvance.body.id}/reversals`,
        409,
        actors.financeDirector.token,
        {
          expectedRegistrationId: sameDayCorrId,
          idempotencyKey: randomUUID(),
          reason: "尝试跨同日更正冲销垫资",
          confirmationPassword: password
        }
      );
      expect(String(blockedAdv.body.message)).toContain("余额核对更正");

      // 3b. Direct SQL trigger MUST ALSO block reversing prior post_opening_add after same-day correction
      const afterSameDayCorr = await latestConfirmed(legacy.accountId);
      const corrCashBatch = afterSameDayCorr.sources.find((s) => s.previousSourceBatchId === postCashReturn.body.sourceBatchId) ?? afterSameDayCorr.sources[0]!;
      await expect(
        ownerDb.$transaction(async (tx) => {
          await tx.registeredFundAccount.update({
            where: { id: legacy.accountId },
            data: { writeRevision: { increment: 1 } }
          });
          const revReg = await tx.fundAccountBalanceRegistration.create({
            data: {
              accountId: legacy.accountId,
              previousRegistrationId: afterSameDayCorr.id,
              version: afterSameDayCorr.version + 1,
              kind: "cash_return_reversal",
              status: "confirmed",
              balanceYuan: "11900.0000",
              coveredExecutionIds: afterSameDayCorr.coveredExecutionIds,
              asOfDate: "2026-12-07",
              evidenceReference: "SQL绕过尝试",
              reconciliationNote: "SQL绕过尝试",
              reason: "SQL绕过尝试",
              idempotencyKey: randomUUID(),
              payloadFingerprint: "f".repeat(64),
              createdByUserId: actors.keeper.id,
              confirmedByUserId: actors.keeper.id,
              confirmedAt: new Date(),
              sources: {
                create: afterSameDayCorr.sources.map((s) => ({
                  lineNo: s.lineNo,
                  previousSourceBatchId: s.id,
                  amountYuan: s.id === corrCashBatch.id ? "0.0000" : s.amountYuan,
                  sourceStatus: s.sourceStatus,
                  sourceName: s.sourceName,
                  projectStatus: s.projectStatus,
                  projectId: s.projectId
                }))
              }
            }
          });
          await tx.projectCashReturnRegistration.update({
            where: { id: postCashReturn.body.id },
            data: {
              status: "reversed",
              reversedAt: new Date(),
              reversedByUserId: actors.keeper.id,
              reversalReason: "SQL尝试",
              reversalRegistrationId: revReg.id,
              reversalIdempotencyKey: randomUUID()
            }
          });
          await tx.$executeRawUnsafe("SET CONSTRAINTS ALL IMMEDIATE");
        })
      ).rejects.toThrow(/cannot be reversed after a confirmed balance correction/u);

      const corrAdvBatch = afterSameDayCorr.sources.find((s) => s.previousSourceBatchId === postAdvance.body.sourceBatchId) ?? afterSameDayCorr.sources[0]!;
      await expect(
        ownerDb.$transaction(async (tx) => {
          await tx.registeredFundAccount.update({
            where: { id: legacy.accountId },
            data: { writeRevision: { increment: 1 } }
          });
          const revReg = await tx.fundAccountBalanceRegistration.create({
            data: {
              accountId: legacy.accountId,
              previousRegistrationId: afterSameDayCorr.id,
              version: afterSameDayCorr.version + 1,
              kind: "advance_reversal",
              status: "confirmed",
              balanceYuan: "11800.0000",
              coveredExecutionIds: afterSameDayCorr.coveredExecutionIds,
              asOfDate: "2026-12-07",
              evidenceReference: "SQL绕过尝试垫资",
              reconciliationNote: "SQL绕过尝试垫资",
              reason: "SQL绕过尝试垫资",
              idempotencyKey: randomUUID(),
              payloadFingerprint: "9".repeat(64),
              createdByUserId: actors.financeDirector.id,
              confirmedByUserId: actors.financeDirector.id,
              confirmedAt: new Date(),
              sources: {
                create: afterSameDayCorr.sources.map((s) => ({
                  lineNo: s.lineNo,
                  previousSourceBatchId: s.id,
                  amountYuan: s.id === corrAdvBatch.id ? "0.0000" : s.amountYuan,
                  sourceStatus: s.sourceStatus,
                  sourceName: s.sourceName,
                  projectStatus: s.projectStatus,
                  projectId: s.projectId
                }))
              }
            }
          });
          await tx.registeredFundAdvanceReceipt.update({
            where: { id: postAdvance.body.id },
            data: {
              status: "reversed",
              reversedAt: new Date(),
              reversedByUserId: actors.financeDirector.id,
              reversalReason: "SQL尝试垫资",
              reversalRegistrationId: revReg.id,
              reversalIdempotencyKey: randomUUID()
            }
          });
          await tx.$executeRawUnsafe("SET CONSTRAINTS ALL IMMEDIATE");
        })
      ).rejects.toThrow(/cannot be reversed after a confirmed balance correction/u);

      // 3c. Also advance asOfDate via a second REAL HTTP confirmed `correction` (2026-12-07 -> 2026-12-09),
      // and verify prior `included_in_opening` cash return & advance STILL reverse cleanly!
      const advancedCorrSubmitted = await exchange(
        "s3-advanced-corr-submit-201",
        "POST",
        "/fund-accounts/corrections",
        201,
        actors.financeStaff.token,
        {
          scopeKey: "public_cash",
          previousRegistrationId: afterSameDayCorr.id,
          balanceYuan: afterSameDayCorr.balanceYuan!.toFixed(4),
          asOfDate: "2026-12-09",
          evidenceReference: "推进基准日余额更正",
          reconciliationNote: "推进基准日",
          reason: "推进基准日",
          idempotencyKey: randomUUID(),
          sources: afterSameDayCorr.sources.map((s) => ({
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
        "s3-advanced-corr-confirm-201",
        "POST",
        `/fund-accounts/registrations/${advancedCorrSubmitted.body.id}/confirm`,
        201,
        actors.financeDirector.token,
        {
          idempotencyKey: randomUUID(),
          expectedApprovalInstanceId: advancedCorrSubmitted.body.approvalInstanceId,
          reviewNote: "推进基准日核对确认"
        }
      );

      // Reversing `included_in_opening` cash return by financeDirector (DIFFERENT user than creator keeper!) MUST succeed!
      const revHistCr = await exchange(
        "s3-hist-cr-reverse-by-fd-201",
        "POST",
        `/project-cash-returns/${histCashReturn.body.id}/reversals`,
        201,
        actors.financeDirector.token,
        {
          idempotencyKey: randomUUID(),
          reason: "财务主管冲销历史现金回流（无制单人锁）",
          confirmationPassword: password
        }
      );
      expect(revHistCr.body.status).toBe("reversed");
      expect(revHistCr.body.reversalRegistrationId).toBeNull();

      // Reversing `included_in_opening` advance receipt by financeDirector MUST ALSO succeed!
      const revHistAdv = await exchange(
        "s3-hist-adv-reverse-by-fd-201",
        "POST",
        `/fund-account-advance-receipts/${histAdvOnAnchor.body.id}/reversals`,
        201,
        actors.financeDirector.token,
        {
          idempotencyKey: randomUUID(),
          reason: "财务主管冲销历史垫资",
          confirmationPassword: password
        }
      );
      expect(revHistAdv.body.status).toBe("reversed");
      expect(revHistAdv.body.reversalRegistrationId).toBeNull();

      // Account balance remains 12400.0000 after reversing both included_in_opening receipts
      const pubAfterHistRev = await latestConfirmed(legacy.accountId);
      expect(pubAfterHistRev.balanceYuan?.toFixed(4)).toBe("12400.0000");

      // =========================================================================
      // SCENARIO 4: `company_owned` immutability + `projectStatus = 'pending'`
      // (both company_owned AND projectless ordinary post_opening_add advance)
      // =========================================================================
      const bankSvc = new ContractBankVerificationService(
        ownerDb as never,
        new ProjectVisibilityService(ownerDb as never),
        app.get(AuthService),
        new AuditService()
      );
      const makeOwnerFile = (userId: string) =>
        ownerDb.fileObject.create({
          data: {
            bucket: "issue688",
            objectKey: `issue688/${randomUUID()}`,
            originalName: "bank-inflow.pdf",
            mimeType: "application/pdf",
            sizeBytes: 16,
            uploadedByUserId: userId,
            storageStatus: "active",
            contentSha256: "a".repeat(64)
          }
        });
      const bankAccountNo = "6222026880000123";
      const bankVerification = await bankSvc.prepare(actors.financeStaff.id, {
        projectId: null,
        companyEntityId: companyA.id,
        accountNumber: bankAccountNo,
        bankReference: `BANK-688-${suffix}`,
        direction: "inflow",
        amountCents: "30000",
        occurredAt: "2026-12-08T02:00:00.000Z",
        evidenceFileId: (await makeOwnerFile(actors.financeStaff.id)).id,
        reason: "公司自有本金银行入账",
        idempotencyKey: randomUUID(),
        confirmationPassword: password
      });
      await bankSvc.decide(actors.financeDirector.id, bankVerification.id, {
        decision: "confirm",
        holderEvidenceFileId: (await makeOwnerFile(actors.financeDirector.id)).id,
        accountNumber: bankAccountNo,
        confirmationPassword: password
      });

      const companyOwnedRes = await exchange(
        "s4-company-owned-201",
        "POST",
        "/fund-account-advance-receipts/company-owned",
        201,
        actors.financeDirector.token,
        {
          scopeKey: `company:${companyA.id}`,
          expectedRegistrationId: companyAOpening.id,
          idempotencyKey: randomUUID(),
          observationReference: `contract-bank:${bankVerification.id}`,
          ownershipEvidence: "公司A自有本金银行回单核验"
        }
      );
      const coBatch = await ownerDb.fundAccountSourceBatch.findUniqueOrThrow({
        where: { id: companyOwnedRes.body.sourceBatchId }
      });
      expect(coBatch.projectStatus).toBe("pending");
      expect(coBatch.projectId).toBeNull();

      const coDetail = await exchange(
        "s4-company-owned-detail-200",
        "GET",
        `/fund-account-advance-receipts/${companyOwnedRes.body.id}`,
        200,
        actors.financeDirector.token
      );
      expect(coDetail.body.isCompanyOwned).toBe(true);
      expect(coDetail.body.canReverse).toBe(false);
      expect(coDetail.body.canConfirm).toBe(false);
      expect(coDetail.body.canReturn).toBe(false);
      expect(coDetail.body.canResubmit).toBe(false);
      expect(coDetail.body.canCancel).toBe(false);

      // Reversal via HTTP MUST be blocked (409)
      await exchange(
        "s4-company-owned-reverse-409",
        "POST",
        `/fund-account-advance-receipts/${companyOwnedRes.body.id}/reversals`,
        409,
        actors.financeDirector.token,
        {
          expectedRegistrationId: companyOwnedRes.body.registrationId,
          idempotencyKey: randomUUID(),
          reason: "禁止冲销自有本金",
          confirmationPassword: password
        }
      );

      // Direct SQL UPDATE on company_owned advance receipt MUST be blocked by trigger
      await expect(
        ownerDb.$executeRaw`
          UPDATE public."RegisteredFundAdvanceReceipt"
          SET "note" = 'tampered'
          WHERE id = ${companyOwnedRes.body.id}
        `
      ).rejects.toThrow(/company-owned fund receipts are permanently immutable/u);

      // Direct SQL UPDATE/DELETE on RegisteredFundCompanyOwnedReceipt as jiangkong_runtime MUST fail 42501
      await expect(
        runtimePrisma.$executeRaw`
          UPDATE public."RegisteredFundCompanyOwnedReceipt"
          SET "ownershipEvidence" = 'tampered'
          WHERE "receiptId" = ${companyOwnedRes.body.id}
        `
      ).rejects.toThrow(/permission denied/u);
      await expect(
        runtimePrisma.$executeRaw`
          DELETE FROM public."RegisteredFundCompanyOwnedReceipt"
          WHERE "receiptId" = ${companyOwnedRes.body.id}
        `
      ).rejects.toThrow(/permission denied/u);

      // P1-5: company_owned bank inflow predating account asOfDate MUST be rejected by Service with 409 Chinese message (never 500)
      const earlyBankVerification = await bankSvc.prepare(actors.financeStaff.id, {
        projectId: null,
        companyEntityId: companyA.id,
        accountNumber: bankAccountNo,
        bankReference: `BANK-EARLY-688-${suffix}`,
        direction: "inflow",
        amountCents: "15000",
        occurredAt: "2026-12-05T02:00:00.000Z",
        evidenceFileId: (await makeOwnerFile(actors.financeStaff.id)).id,
        reason: "早于接管日的公司自有本金银行入账",
        idempotencyKey: randomUUID(),
        confirmationPassword: password
      });
      await bankSvc.decide(actors.financeDirector.id, earlyBankVerification.id, {
        decision: "confirm",
        holderEvidenceFileId: (await makeOwnerFile(actors.financeDirector.id)).id,
        accountNumber: bankAccountNo,
        confirmationPassword: password
      });
      const earlyCompanyOwned = await exchange(
        "s4-company-owned-early-409",
        "POST",
        "/fund-account-advance-receipts/company-owned",
        409,
        actors.financeDirector.token,
        {
          scopeKey: `company:${companyA.id}`,
          expectedRegistrationId: companyOwnedRes.body.registrationId,
          idempotencyKey: randomUUID(),
          observationReference: `contract-bank:${earlyBankVerification.id}`,
          ownershipEvidence: "早于接管日自有本金误录"
        }
      );
      expect(String(earlyCompanyOwned.body?.message ?? "")).toContain("早于该账户最近余额核对日期");

      // Projectless ordinary post_opening_add advance receipt MUST also preserve projectStatus='pending'
      const projectlessAdv = await exchange(
        "s4-projectless-adv-201",
        "POST",
        "/fund-account-advance-receipts",
        201,
        actors.financeDirector.token,
        {
          scopeKey: `company:${companyA.id}`,
          expectedRegistrationId: companyOwnedRes.body.registrationId,
          openingTreatment: "post_opening_add",
          idempotencyKey: randomUUID(),
          contributorKind: "person",
          contributorName: personParty.name,
          projectId: null,
          amountYuan: "250.0000",
          receivedOn: "2026-12-08",
          evidenceReference: "无项目普通垫资"
        }
      );
      const projectlessBatch = await ownerDb.fundAccountSourceBatch.findUniqueOrThrow({
        where: { id: projectlessAdv.body.sourceBatchId }
      });
      expect(projectlessBatch.projectStatus).toBe("pending");
      expect(projectlessBatch.projectId).toBeNull();

      // =========================================================================
      // SCENARIO 5: `historicalRepaidYuan` cap, `unknown` contributor guard,
      // `finance_accountant` read-only on principal returns, and real concurrency
      // mutual exclusion between advance reversal & principal return application
      // =========================================================================
      // 5a. unknown contributor forbidden on included_in_opening unrepaid/partial, allowed on full
      await exchange(
        "s5-unknown-unrepaid-400",
        "POST",
        "/fund-account-advance-receipts",
        400,
        actors.financeDirector.token,
        {
          scopeKey: `company:${companyA.id}`,
          openingTreatment: "included_in_opening",
          idempotencyKey: randomUUID(),
          contributorKind: "unknown",
          projectId: project1.id,
          amountYuan: "500.0000",
          historicalRepaymentStatus: "unrepaid",
          receivedOn: "2026-12-03",
          evidenceReference: "未知出资人未归还禁录",
          confirmationPassword: password
        }
      );
      await exchange(
        "s5-unknown-partial-400",
        "POST",
        "/fund-account-advance-receipts",
        400,
        actors.financeDirector.token,
        {
          scopeKey: `company:${companyA.id}`,
          openingTreatment: "included_in_opening",
          idempotencyKey: randomUUID(),
          contributorKind: "unknown",
          projectId: project1.id,
          amountYuan: "500.0000",
          historicalRepaymentStatus: "partial",
          historicalRepaidYuan: "100.0000",
          receivedOn: "2026-12-03",
          evidenceReference: "未知出资人部分归还禁录",
          confirmationPassword: password
        }
      );
      const advUnknownFull = await exchange(
        "s5-unknown-full-201",
        "POST",
        "/fund-account-advance-receipts",
        201,
        actors.financeDirector.token,
        {
          scopeKey: `company:${companyA.id}`,
          openingTreatment: "included_in_opening",
          idempotencyKey: randomUUID(),
          contributorKind: "unknown",
          projectId: project1.id,
          amountYuan: "1000.0000",
          historicalRepaymentStatus: "full",
          receivedOn: "2026-12-02",
          evidenceReference: "历史已全部归还仅留档",
          confirmationPassword: password
        }
      );
      expect(advUnknownFull.body.historicalRepaymentStatus).toBe("full");

      // 5b. Partial historical advance (1000 - 400 = 600 remaining)
      const advPartial = await exchange(
        "s5-partial-adv-201",
        "POST",
        "/fund-account-advance-receipts",
        201,
        actors.financeDirector.token,
        {
          scopeKey: `company:${companyA.id}`,
          openingTreatment: "included_in_opening",
          idempotencyKey: randomUUID(),
          contributorKind: "person",
          contributorName: personParty.name,
          projectId: project1.id,
          amountYuan: "1000.0000",
          historicalRepaymentStatus: "partial",
          historicalRepaidYuan: "400.0000",
          receivedOn: "2026-12-03",
          evidenceReference: "历史已还400剩余600",
          confirmationPassword: password
        }
      );

      // 5c. Pending-review historical advance submitted by finance_staff (must be excluded from principal returns)
      const advPending = await exchange(
        "s5-pending-adv-201",
        "POST",
        "/fund-account-advance-receipts",
        201,
        actors.financeStaff.token,
        {
          scopeKey: `company:${companyA.id}`,
          openingTreatment: "included_in_opening",
          idempotencyKey: randomUUID(),
          contributorKind: "person",
          contributorName: personParty.name,
          projectId: project1.id,
          amountYuan: "700.0000",
          receivedOn: "2026-12-03",
          evidenceReference: "待复核历史垫资不应进入待归还"
        }
      );
      expect(advPending.body.status).toBe("pending_review");

      // 5d. finance_accountant read-only listing on /fund-accounts/principal-returns
      const prListAcc = await exchange(
        "s5-pr-list-accountant-200",
        "GET",
        "/fund-accounts/principal-returns",
        200,
        actors.financeAccountant.token
      );
      expect(prListAcc.body.payableScopeKeys).toEqual([]);
      const prItems: Array<{
        sourceId: string;
        sourceKind: string;
        principalYuan: string;
        originalAmountYuan: string;
        historicalRepaidYuan: string;
        availableYuan: string;
        canApply: boolean;
      }> = prListAcc.body.items;
      expect(prItems.some((item) => item.sourceId === advUnknownFull.body.id)).toBe(false);
      expect(prItems.some((item) => item.sourceId === advPending.body.id)).toBe(false);
      const partialItem = prItems.find((item) => item.sourceId === advPartial.body.id);
      expect(partialItem).toMatchObject({
        sourceKind: "advance_receipt",
        principalYuan: "600.0000",
        originalAmountYuan: "1000.0000",
        historicalRepaidYuan: "400.0000",
        availableYuan: "600.0000",
        canApply: false
      });

      // 5e. Over-limit principal return (600.01 > 600.00) blocked by Service AND SQL trigger!
      await exchange(
        "s5-pr-over-limit-http-4xx",
        "POST",
        "/fund-accounts/principal-returns/applications",
        [400, 409],
        actors.keeper.token,
        {
          sourceKind: "advance_receipt",
          sourceId: advPartial.body.id,
          amountYuan: "600.0100",
          reason: "超限归还测试",
          idempotencyKey: randomUUID()
        }
      );

      await expect(
        ownerDb.$transaction(async (tx) => {
          await tx.$executeRaw`
            INSERT INTO public."RegisteredPrincipalReturnSource" ("kind", "sourceId", "writeRevision")
            VALUES ('advance_receipt', ${advPartial.body.id}, 1)
            ON CONFLICT ("kind", "sourceId") DO UPDATE
            SET "writeRevision" = "RegisteredPrincipalReturnSource"."writeRevision" + 1
          `;
          const dummyApproval = await tx.approvalInstance.create({
            data: {
              flowType: "registered_principal_return",
              businessType: "registered_principal_return",
              businessId: randomUUID(),
              status: "approval_pending",
              applicantUserId: actors.keeper.id,
              currentNodeIndex: 0,
              frozenNodes: []
            }
          });
          await tx.registeredPrincipalReturnApplication.create({
            data: {
              sourceKind: "advance_receipt",
              sourceId: advPartial.body.id,
              projectId: project1.id,
              contributorName: personParty.name,
              requestedYuan: "600.0100",
              status: "pending",
              revision: 1,
              reason: "SQL超限尝试",
              approvalInstanceId: dummyApproval.id,
              createdByUserId: actors.keeper.id
            }
          });
          await tx.$executeRawUnsafe('SET CONSTRAINTS public."RegisteredPrincipalReturnApplication_principal" IMMEDIATE');
        })
      ).rejects.toThrow(/principal return reservation or payment exceeds original principal/u);

      // Valid 600.0000 principal return application succeeds, and then blocks reversing advPartial (HTTP + SQL)
      const validPrApp = await exchange(
        "s5-pr-exact-600-201",
        "POST",
        "/fund-accounts/principal-returns/applications",
        201,
        actors.keeper.token,
        {
          sourceKind: "advance_receipt",
          sourceId: advPartial.body.id,
          amountYuan: "600.0000",
          reason: "足额申请剩余600本金归还",
          idempotencyKey: randomUUID()
        }
      );
      expect(validPrApp.body.applicationId).toBeTruthy();

      await exchange(
        "s5-adv-reverse-blocked-by-pr-409",
        "POST",
        `/fund-account-advance-receipts/${advPartial.body.id}/reversals`,
        409,
        actors.financeDirector.token,
        {
          idempotencyKey: randomUUID(),
          reason: "已有有效归还申请禁止冲销",
          confirmationPassword: password
        }
      );

      await expect(
        ownerDb.$transaction(async (tx) => {
          await tx.registeredFundAdvanceReceipt.update({
            where: { id: advPartial.body.id },
            data: {
              status: "reversed",
              reversedAt: new Date(),
              reversedByUserId: actors.financeDirector.id,
              reversalReason: "SQL绕过归还申请拦截",
              reversalIdempotencyKey: randomUUID()
            }
          });
          await tx.$executeRawUnsafe("SET CONSTRAINTS ALL IMMEDIATE");
        })
      ).rejects.toThrow(/active or paid principal return application cannot be reversed/u);

      // 5f. Real concurrency mutual exclusion: advance reversal vs principal return application
      const advRace = await exchange(
        "s5-race-adv-201",
        "POST",
        "/fund-account-advance-receipts",
        201,
        actors.financeDirector.token,
        {
          scopeKey: `company:${companyA.id}`,
          openingTreatment: "included_in_opening",
          idempotencyKey: randomUUID(),
          contributorKind: "person",
          contributorName: personParty.name,
          projectId: project1.id,
          amountYuan: "500.0000",
          receivedOn: "2026-12-03",
          evidenceReference: "并发互斥测试垫资",
          confirmationPassword: password
        }
      );

      const [raceRev, raceApply] = await Promise.all([
        fetch(`${base}/fund-account-advance-receipts/${advRace.body.id}/reversals`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${actors.financeDirector.token}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            idempotencyKey: randomUUID(),
            reason: "并发冲销",
            confirmationPassword: password
          })
        }),
        fetch(`${base}/fund-accounts/principal-returns/applications`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${actors.keeper.token}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            sourceKind: "advance_receipt",
            sourceId: advRace.body.id,
            amountYuan: "500.0000",
            reason: "并发本金归还申请",
            idempotencyKey: randomUUID()
          })
        })
      ]);
      const revOk = raceRev.status === 201;
      const applyOk = raceApply.status === 201;
      expect(revOk && applyOk).toBe(false);
      expect(revOk || applyOk).toBe(true);
      // Losing concurrent side MUST fail cleanly with 409 Conflict (never 500!)
      const loserStatus = revOk ? raceApply.status : raceRev.status;
      expect(loserStatus).toBe(409);

      const raceRow = await ownerDb.registeredFundAdvanceReceipt.findUniqueOrThrow({
        where: { id: advRace.body.id }
      });
      const raceApps = await ownerDb.registeredPrincipalReturnApplication.count({
        where: { sourceKind: "advance_receipt", sourceId: advRace.body.id }
      });
      if (revOk) {
        expect(raceRow.status).toBe("reversed");
        expect(raceApps).toBe(0);
      } else {
        expect(raceRow.status).toBe("confirmed");
        expect(raceApps).toBe(1);
      }

      // =========================================================================
      // SCENARIO 6: Full dual-track permission matrix + password second confirmation
      // + return/resubmit/cancel lifecycle + #665 contract options & linking
      // =========================================================================
      // 6a. Verify GET /fund-accounts `canRegisterAdvance` non-custodian leak fix
      const fundAccOther = await exchange("s6-fa-other-200", "GET", "/fund-accounts", 200, actors.otherCompDir.token);
      expect(fundAccOther.body.accounts.find((a: { scopeKey: string }) => a.scopeKey === "public_cash")).toMatchObject({
        isPublicCashCustodian: false,
        canRegisterPostOpeningAdvance: false,
        canRegisterHistoricalAdvance: false,
        canRegisterAdvance: false
      });

      const fundAccKeeper = await exchange("s6-fa-keeper-200", "GET", "/fund-accounts", 200, actors.keeper.token);
      expect(fundAccKeeper.body.accounts.find((a: { scopeKey: string }) => a.scopeKey === "public_cash")).toMatchObject({
        isPublicCashCustodian: true,
        canRegisterPostOpeningAdvance: true,
        canRegisterHistoricalAdvance: true,
        canRegisterAdvance: true
      });

      const fundAccDual = await exchange("s6-fa-dual-200", "GET", "/fund-accounts", 200, actors.dualHat.token);
      expect(fundAccDual.body.accounts.find((a: { scopeKey: string }) => a.scopeKey === "public_cash")).toMatchObject({
        isPublicCashCustodian: false,
        canRegisterPostOpeningAdvance: false,
        canRegisterHistoricalAdvance: true,
        canRegisterAdvance: true
      });

      // 6b. Non-custodian comprehensive_director forbidden on public_cash
      await exchange("s6-other-cr-post-403", "POST", "/project-cash-returns", 403, actors.otherCompDir.token, {
        expectedRegistrationId: pubAfterHistRev.id,
        openingTreatment: "post_opening_add",
        idempotencyKey: randomUUID(),
        projectId: project1.id,
        sourceKind: "other",
        counterpartyName: "越权测试",
        grossReturnedAmountYuan: "10.00",
        netCashReceivedYuan: "10.00",
        handlingFeeYuan: "0.00",
        receivedOn: "2026-12-09",
        evidenceReference: "越权测试"
      });
      await exchange("s6-other-cr-hist-403", "POST", "/project-cash-returns", 403, actors.otherCompDir.token, {
        openingTreatment: "included_in_opening",
        idempotencyKey: randomUUID(),
        projectId: project1.id,
        sourceKind: "other",
        counterpartyName: "越权测试",
        grossReturnedAmountYuan: "10.00",
        netCashReceivedYuan: "10.00",
        handlingFeeYuan: "0.00",
        receivedOn: "2026-12-05",
        evidenceReference: "越权测试",
        confirmationPassword: password
      });

      // 6c. Dual-hat non-custodian: denied post_opening_add (403);
      // included_in_opening requires password (400 missing, 403 wrong, 201 valid + create_direct_confirm audit!)
      await exchange("s6-dual-cr-post-403", "POST", "/project-cash-returns", 403, actors.dualHat.token, {
        expectedRegistrationId: pubAfterHistRev.id,
        openingTreatment: "post_opening_add",
        idempotencyKey: randomUUID(),
        projectId: project1.id,
        sourceKind: "other",
        counterpartyName: "双岗禁止实时",
        grossReturnedAmountYuan: "10.00",
        netCashReceivedYuan: "10.00",
        handlingFeeYuan: "0.00",
        receivedOn: "2026-12-09",
        evidenceReference: "双岗非保管人禁加公共现金余额"
      });
      await exchange("s6-dual-cr-hist-nopwd-400", "POST", "/project-cash-returns", 400, actors.dualHat.token, {
        openingTreatment: "included_in_opening",
        idempotencyKey: randomUUID(),
        projectId: project1.id,
        sourceKind: "other",
        counterpartyName: "双岗无密码",
        grossReturnedAmountYuan: "10.00",
        netCashReceivedYuan: "10.00",
        handlingFeeYuan: "0.00",
        receivedOn: "2026-12-05",
        evidenceReference: "缺密码"
      });
      await exchange("s6-dual-cr-hist-wrongpwd-400", "POST", "/project-cash-returns", 400, actors.dualHat.token, {
        openingTreatment: "included_in_opening",
        idempotencyKey: randomUUID(),
        projectId: project1.id,
        sourceKind: "other",
        counterpartyName: "双岗错密码",
        grossReturnedAmountYuan: "10.00",
        netCashReceivedYuan: "10.00",
        handlingFeeYuan: "0.00",
        receivedOn: "2026-12-05",
        evidenceReference: "错密码",
        confirmationPassword: wrongPassword
      });
      const dualDirect = await exchange("s6-dual-cr-hist-201", "POST", "/project-cash-returns", 201, actors.dualHat.token, {
        openingTreatment: "included_in_opening",
        idempotencyKey: randomUUID(),
        projectId: project1.id,
        sourceKind: "other",
        counterpartyName: "双岗财务轨直生效",
        grossReturnedAmountYuan: "80.00",
        netCashReceivedYuan: "80.00",
        handlingFeeYuan: "0.00",
        receivedOn: "2026-12-05",
        evidenceReference: "双岗走财务主管轨直接生效",
        confirmationPassword: password
      });
      expect(dualDirect.body.status).toBe("confirmed");
      const directAudit = await ownerDb.auditLog.findFirst({
        where: {
          businessId: dualDirect.body.id,
          action: "fund_account.project_cash_return.create_direct_confirm"
        }
      });
      expect(directAudit).not.toBeNull();

      // 6d. finance_staff on public_cash: denied post_opening_add (403);
      // included_in_opening -> pending_review -> return -> resubmit (keeping same file!) -> confirm;
      // and second record -> return -> cancel (terminal immutable)
      await exchange("s6-fs-cr-post-403", "POST", "/project-cash-returns", 403, actors.financeStaff.token, {
        expectedRegistrationId: pubAfterHistRev.id,
        openingTreatment: "post_opening_add",
        idempotencyKey: randomUUID(),
        projectId: project1.id,
        sourceKind: "other",
        counterpartyName: "出纳禁实时",
        grossReturnedAmountYuan: "20.00",
        netCashReceivedYuan: "20.00",
        handlingFeeYuan: "0.00",
        receivedOn: "2026-12-09",
        evidenceReference: "出纳禁增公共现金余额"
      });

      const resubmitFileId = await uploadPng(
        "/project-cash-returns/evidence-file-uploads",
        actors.financeStaff.token,
        "cash-return-resubmit.png"
      );
      const fsPending = await exchange("s6-fs-cr-hist-201", "POST", "/project-cash-returns", 201, actors.financeStaff.token, {
        openingTreatment: "included_in_opening",
        idempotencyKey: randomUUID(),
        projectId: project1.id,
        sourceKind: "other",
        counterpartyName: "出纳历史补录初稿",
        grossReturnedAmountYuan: "120.00",
        netCashReceivedYuan: "120.00",
        handlingFeeYuan: "0.00",
        receivedOn: "2026-12-04",
        evidenceReference: "出纳提报待复核",
        evidenceFileId: resubmitFileId
      });
      expect(fsPending.body.status).toBe("pending_review");

      const returnedCr = await exchange(
        "s6-fd-return-cr-201",
        "POST",
        `/project-cash-returns/${fsPending.body.id}/return`,
        201,
        actors.financeDirector.token,
        { expectedRevision: 1, returnReason: "金额需更正为150元" }
      );
      expect(returnedCr.body.status).toBe("returned");

      // Resubmit rejects post_opening_add & future date, succeeds with same evidenceFileId
      await exchange(
        "s6-fs-resubmit-post-400",
        "POST",
        `/project-cash-returns/${fsPending.body.id}/resubmit`,
        400,
        actors.financeStaff.token,
        {
          expectedRevision: 1,
          openingTreatment: "post_opening_add",
          projectId: project1.id,
          sourceKind: "other",
          counterpartyName: "出纳改口径",
          grossReturnedAmountYuan: "150.00",
          netCashReceivedYuan: "150.00",
          handlingFeeYuan: "0.00",
          receivedOn: "2026-12-04",
          evidenceReference: "重提禁改口径",
          evidenceFileId: resubmitFileId
        }
      );
      await exchange(
        "s6-fs-resubmit-future-400",
        "POST",
        `/project-cash-returns/${fsPending.body.id}/resubmit`,
        400,
        actors.financeStaff.token,
        {
          expectedRevision: 1,
          openingTreatment: "included_in_opening",
          projectId: project1.id,
          sourceKind: "other",
          counterpartyName: "出纳改未来日期",
          grossReturnedAmountYuan: "150.00",
          netCashReceivedYuan: "150.00",
          handlingFeeYuan: "0.00",
          receivedOn: "2026-12-10",
          evidenceReference: "晚于最新核对日2026-12-09",
          evidenceFileId: resubmitFileId
        }
      );
      const resubmittedCr = await exchange(
        "s6-fs-resubmit-ok-201",
        "POST",
        `/project-cash-returns/${fsPending.body.id}/resubmit`,
        201,
        actors.financeStaff.token,
        {
          expectedRevision: 1,
          openingTreatment: "included_in_opening",
          projectId: project1.id,
          sourceKind: "other",
          counterpartyName: "出纳更正后重提",
          grossReturnedAmountYuan: "150.00",
          netCashReceivedYuan: "150.00",
          handlingFeeYuan: "0.00",
          receivedOn: "2026-12-04",
          evidenceReference: "保留原附件重提",
          evidenceFileId: resubmitFileId
        }
      );
      expect(resubmittedCr.body.status).toBe("pending_review");
      expect(resubmittedCr.body.revision).toBe(2);
      expect(resubmittedCr.body.evidenceFile?.id).toBe(resubmitFileId);

      const confirmedCr = await exchange(
        "s6-fd-confirm-cr-201",
        "POST",
        `/project-cash-returns/${fsPending.body.id}/confirm`,
        201,
        actors.financeDirector.token,
        { expectedRevision: 2, reviewNote: "已核对一致，同意生效" }
      );
      expect(confirmedCr.body.status).toBe("confirmed");

      // Second pending advance -> return -> cancel
      const returnedAdv = await exchange(
        "s6-fd-return-adv-201",
        "POST",
        `/fund-account-advance-receipts/${advPending.body.id}/return`,
        201,
        actors.financeDirector.token,
        { expectedRevision: 1, returnReason: "应按实时垫资重录，请作废" }
      );
      expect(returnedAdv.body.status).toBe("returned");
      const cancelledAdv = await exchange(
        "s6-fs-cancel-adv-201",
        "POST",
        `/fund-account-advance-receipts/${advPending.body.id}/cancel`,
        201,
        actors.financeStaff.token,
        { expectedRevision: 1, cancelReason: "作废放弃，改走实时入口" }
      );
      expect(cancelledAdv.body.status).toBe("cancelled");

      // Reversal requires password (400 missing, 403 wrong) and finance_staff forbidden (403)
      await exchange("s6-fs-reverse-403", "POST", `/project-cash-returns/${confirmedCr.body.id}/reversals`, 403, actors.financeStaff.token, {
        idempotencyKey: randomUUID(),
        reason: "出纳禁止冲销",
        confirmationPassword: password
      });
      await exchange("s6-fd-reverse-wrongpwd-400", "POST", `/project-cash-returns/${confirmedCr.body.id}/reversals`, 400, actors.financeDirector.token, {
        idempotencyKey: randomUUID(),
        reason: "错密码冲销",
        confirmationPassword: wrongPassword
      });

      // finance_accountant read-only across cash returns & advance receipts, 403 on write
      await exchange("s6-acc-cr-list-200", "GET", "/project-cash-returns", 200, actors.financeAccountant.token);
      await exchange("s6-acc-adv-list-200", "GET", "/fund-account-advance-receipts", 200, actors.financeAccountant.token);
      await exchange("s6-acc-cr-write-403", "POST", "/project-cash-returns", 403, actors.financeAccountant.token, {
        openingTreatment: "included_in_opening",
        idempotencyKey: randomUUID(),
        projectId: project1.id,
        sourceKind: "other",
        counterpartyName: "会计禁写",
        grossReturnedAmountYuan: "10.00",
        netCashReceivedYuan: "10.00",
        handlingFeeYuan: "0.00",
        receivedOn: "2026-12-04",
        evidenceReference: "会计只读"
      });

      // 6e. #665 contract options & linking compatibility
      // Inside contract with contract.companyEntityId = NULL, snapshot fallback on ContractVersion
      const insideSnapshotContract = await ownerDb.contract.create({
        data: {
          projectId: project1.id,
          code: `HT-IN-SNAP-${suffix}`,
          name: "表内快照回退合同",
          counterparty: "表内供应商",
          companyEntityId: null,
          companyEntityName: null,
          ownerUserId: actors.chairman.id
        }
      });
      await ownerDb.contractVersion.create({
        data: {
          contractId: insideSnapshotContract.id,
          versionNo: 1,
          changeType: "original",
          status: "effective",
          amountCents: 100_000_000n,
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: companyA.id,
          companyEntityNameSnapshot: companyA.name,
          effectiveAt: start,
          draftData: {},
          templateSnapshot: {},
          clauseSnapshot: {}
        }
      });

      // Draft our_company contract (MUST be excluded from both inside & outside)
      const draftInsideContract = await ownerDb.contract.create({
        data: {
          projectId: project1.id,
          code: `HT-DRAFT-${suffix}`,
          name: "未生效草稿合同",
          counterparty: "草稿供应商",
          companyEntityId: companyA.id,
          companyEntityName: companyA.name,
          ownerUserId: actors.chairman.id
        }
      });
      await ownerDb.contractVersion.create({
        data: {
          contractId: draftInsideContract.id,
          versionNo: 1,
          changeType: "original",
          status: "draft",
          amountCents: 500_000_000n,
          signingSubjectType: "our_company",
          draftData: {},
          templateSnapshot: {},
          clauseSnapshot: {}
        }
      });

      // #665 Affiliate contract (MUST appear under outsideContracts, NOT insideContracts, with unsettledHistoricalAdvanceWarning)
      const affiliateContract = await ownerDb.contract.create({
        data: {
          projectId: project1.id,
          code: `HT-AFF-${suffix}`,
          name: "665极简接管挂靠表外合同",
          counterparty: "挂靠下游班组",
          ownerUserId: actors.chairman.id
        }
      });
      const affiliateContractVersion = await ownerDb.contractVersion.create({
        data: {
          contractId: affiliateContract.id,
          versionNo: 1,
          changeType: "original",
          status: "effective",
          amountCents: 80_000_000n,
          signingSubjectType: "affiliate",
          affiliateAssignmentId: affiliateAssignment.id,
          affiliateBusinessPartyVersionId: affiliateVersion.id,
          affiliateNameSnapshot: affiliateParty.name,
          affiliateCreditCodeSnapshot: affiliateParty.unifiedSocialCreditCode,
          effectiveAt: start,
          draftData: {},
          templateSnapshot: {},
          clauseSnapshot: {}
        }
      });
      const affiliateTerms = await ownerDb.paymentTermsVersion.create({
        data: {
          contractId: affiliateContract.id,
          contractVersionId: affiliateContractVersion.id,
          versionNo: 1,
          status: "effective",
          originalText: "按进度付款"
        }
      });
      // Seed activated historical takeover with advance paid and 0 settled so unsettledHistoricalAdvanceWarning = true
      await ownerDb.contractTakeover.create({
        data: {
          projectId: project1.id,
          contractId: affiliateContract.id,
          contractVersionId: affiliateContractVersion.id,
          paymentTermsVersionId: affiliateTerms.id,
          takeoverLevel: "A",
          takeoverStatus: "confirmed",
          lifecycleStatus: "in_progress",
          signedAt: start,
          historicalSettledCents: 0n,
          historicalAdvancePaidCents: 2_000_000n,
          confirmedByUserId: actors.chairman.id,
          confirmedAt: start,
          historicalBalanceConfirmedByUserId: actors.financeDirector.id,
          historicalBalanceConfirmedAt: start,
          activationIdempotencyKey: randomUUID(),
          activatedAt: start,
          activatedByUserId: actors.chairman.id,
          createdByUserId: actors.chairman.id
        }
      });

      const chairmanSig = await ownerDb.handwrittenSignatureVersion.findFirstOrThrow({
        where: { userId: actors.chairman.id },
        orderBy: { createdAt: "desc" }
      });
      const factContract = await ownerDb.projectAffiliateContractFact.create({
        data: {
          ledgerId: randomUUID(),
          projectId: project1.id,
          contractType: "labor_subcontract",
          externalContractReference: `OUT-688-${suffix}`,
          counterpartyName: "旧表外事实分包商",
          signedAt: start,
          amountNature: "fixed",
          amountCents: 30_000_000n,
          affiliateAssignmentId: affiliateAssignment.id,
          affiliateBusinessPartyVersionId: affiliateVersion.id,
          affiliateNameSnapshot: affiliateParty.name,
          basisType: "oral",
          idempotencyKey: randomUUID(),
          requestFingerprint: "5".repeat(64),
          recordedByUserId: actors.keeper.id,
          recordedByRoleKey: "comprehensive_director",
          status: "confirmed",
          confirmedByUserId: actors.chairman.id,
          confirmedAt: start,
          confirmationActionId: randomUUID(),
          confirmationSignatureVersionId: chairmanSig.id,
          confirmationSignatureFileId: chairmanSig.fileId,
          confirmationSignatureSha256: "a".repeat(64)
        }
      });

      // Option A historical upward contract (signingSubjectType='our_company' + draftData={historicalTakeover:true, relationship:'upward'})
      // MUST be excluded from insideContracts/outsideContracts and rejected on POST /project-cash-returns
      const optionAUpwardContract = await ownerDb.contract.create({
        data: {
          projectId: project1.id,
          code: `HT-UP-A-${suffix}`,
          name: "665历史对上总包合同(Option A)",
          counterparty: affiliateParty.name,
          companyEntityId: companyA.id,
          companyEntityName: companyA.name,
          ownerUserId: actors.chairman.id
        }
      });
      await ownerDb.contractVersion.create({
        data: {
          contractId: optionAUpwardContract.id,
          versionNo: 1,
          changeType: "original",
          status: "effective",
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: companyA.id,
          companyEntityNameSnapshot: companyA.name,
          amountCents: 120_000_000n,
          effectiveAt: start,
          draftData: { historicalTakeover: true, relationship: "upward" },
          templateSnapshot: {},
          clauseSnapshot: {}
        }
      });

      // Bridged change-supplement carriers (both our_company & affiliate) MUST be excluded and rejected
      const bridgedInsideCarrier = await ownerDb.contract.create({
        data: {
          projectId: project1.id,
          code: `HT-SUP-IN-${suffix}`,
          name: "桥接补充协议载体(表内)",
          counterparty: "表内供应商",
          contractTypeKey: "change_supplement",
          companyEntityId: companyA.id,
          companyEntityName: companyA.name,
          ownerUserId: actors.chairman.id
        }
      });
      await ownerDb.contractVersion.create({
        data: {
          contractId: bridgedInsideCarrier.id,
          versionNo: 1,
          changeType: "original",
          status: "effective",
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: companyA.id,
          companyEntityNameSnapshot: companyA.name,
          amountCents: 5_000_000n,
          effectiveAt: start,
          draftData: {
            simpleOriginalContractConvergence: {
              signedChangeId: `sc-in-${suffix}`,
              originalContractId: insideSnapshotContract.id
            }
          },
          templateSnapshot: {},
          clauseSnapshot: {}
        }
      });

      const bridgedAffCarrier = await ownerDb.contract.create({
        data: {
          projectId: project1.id,
          code: `HT-SUP-AFF-${suffix}`,
          name: "桥接补充协议载体(表外)",
          counterparty: "表外供应商",
          contractTypeKey: "change_supplement",
          ownerUserId: actors.chairman.id
        }
      });
      await ownerDb.contractVersion.create({
        data: {
          contractId: bridgedAffCarrier.id,
          versionNo: 1,
          changeType: "original",
          status: "effective",
          signingSubjectType: "affiliate",
          affiliateAssignmentId: affiliateAssignment.id,
          affiliateBusinessPartyVersionId: affiliateVersion.id,
          affiliateNameSnapshot: affiliateParty.name,
          affiliateCreditCodeSnapshot: affiliateParty.unifiedSocialCreditCode,
          amountCents: 4_000_000n,
          effectiveAt: start,
          draftData: {
            simpleOriginalContractConvergence: {
              signedChangeId: `sc-aff-${suffix}`,
              originalContractId: affiliateContract.id
            }
          },
          templateSnapshot: {},
          clauseSnapshot: {}
        }
      });

      const optionsRes = await exchange(
        "s6-665-options-200",
        "GET",
        `/project-cash-returns/options?projectId=${project1.id}`,
        200,
        actors.financeDirector.token
      );
      const insideContracts: Array<{
        id: string;
        companyEntityId?: string | null;
        companyEntityName?: string | null;
      }> = optionsRes.body.insideContracts;
      const insideIds = insideContracts.map((c) => c.id);
      expect(insideIds).toContain(insideSnapshotContract.id);
      expect(insideIds).not.toContain(draftInsideContract.id);
      expect(insideIds).not.toContain(affiliateContract.id);
      expect(insideIds).not.toContain(optionAUpwardContract.id);
      expect(insideIds).not.toContain(bridgedInsideCarrier.id);
      expect(insideIds).not.toContain(bridgedAffCarrier.id);
      const snapOpt = insideContracts.find((c) => c.id === insideSnapshotContract.id);
      expect(snapOpt?.companyEntityId).toBe(companyA.id);
      expect(snapOpt?.companyEntityName).toBe(companyA.name);

      const outsideOpts: Array<{
        linkType: string;
        affiliateContractFactId?: string | null;
        contractId?: string | null;
        hasConfirmedSettlement?: boolean;
        unsettledHistoricalAdvanceWarning?: boolean;
      }> = optionsRes.body.outsideContracts;
      expect(outsideOpts.some((c) => c.linkType === "affiliate_fact" && c.affiliateContractFactId === factContract.id)).toBe(true);
      expect(outsideOpts.some((c) => c.contractId === optionAUpwardContract.id)).toBe(false);
      expect(outsideOpts.some((c) => c.contractId === bridgedInsideCarrier.id)).toBe(false);
      expect(outsideOpts.some((c) => c.contractId === bridgedAffCarrier.id)).toBe(false);
      const affOpt = outsideOpts.find((c) => c.linkType === "affiliate_contract" && c.contractId === affiliateContract.id);
      expect(affOpt).toBeDefined();
      expect(affOpt?.hasConfirmedSettlement).toBe(false);
      expect(affOpt?.unsettledHistoricalAdvanceWarning).toBe(true);

      // Submitting Option A historical upward or bridged supplement carriers MUST be rejected (400)
      await exchange("s6-reject-option-a-upward-400", "POST", "/project-cash-returns", 400, actors.financeDirector.token, {
        openingTreatment: "included_in_opening",
        idempotencyKey: randomUUID(),
        projectId: project1.id,
        sourceKind: "inside_contract",
        contractId: optionAUpwardContract.id,
        grossReturnedAmountYuan: "100.00",
        netCashReceivedYuan: "100.00",
        handlingFeeYuan: "0.00",
        receivedOn: "2026-12-05",
        evidenceReference: "禁选OptionA对上合同",
        confirmationPassword: password
      });
      await exchange("s6-reject-bridged-inside-400", "POST", "/project-cash-returns", 400, actors.financeDirector.token, {
        openingTreatment: "included_in_opening",
        idempotencyKey: randomUUID(),
        projectId: project1.id,
        sourceKind: "inside_contract",
        contractId: bridgedInsideCarrier.id,
        grossReturnedAmountYuan: "100.00",
        netCashReceivedYuan: "100.00",
        handlingFeeYuan: "0.00",
        receivedOn: "2026-12-05",
        evidenceReference: "禁选表内桥接补充协议",
        confirmationPassword: password
      });
      await exchange("s6-reject-bridged-aff-400", "POST", "/project-cash-returns", 400, actors.financeDirector.token, {
        openingTreatment: "included_in_opening",
        idempotencyKey: randomUUID(),
        projectId: project1.id,
        sourceKind: "outside_contract",
        contractId: bridgedAffCarrier.id,
        grossReturnedAmountYuan: "100.00",
        netCashReceivedYuan: "100.00",
        handlingFeeYuan: "0.00",
        receivedOn: "2026-12-05",
        evidenceReference: "禁选表外桥接补充协议",
        confirmationPassword: password
      });

      // P0-2: verify status + includeReversed=false filter combination on both list endpoints
      const crPendingForFilter = await exchange(
        "s6-cr-pending-for-filter-201",
        "POST",
        "/project-cash-returns",
        201,
        actors.financeStaff.token,
        {
          openingTreatment: "included_in_opening",
          idempotencyKey: randomUUID(),
          projectId: project1.id,
          sourceKind: "other",
          grossReturnedAmountYuan: "50.00",
          netCashReceivedYuan: "50.00",
          handlingFeeYuan: "0.00",
          receivedOn: "2026-12-05",
          evidenceReference: "待复核现金回流列表筛选探针"
        }
      );
      expect(crPendingForFilter.body.status).toBe("pending_review");

      const advPendingForFilter = await exchange(
        "s6-adv-pending-for-filter-201",
        "POST",
        "/fund-account-advance-receipts",
        201,
        actors.financeStaff.token,
        {
          scopeKey: `company:${companyA.id}`,
          openingTreatment: "included_in_opening",
          idempotencyKey: randomUUID(),
          contributorKind: "person",
          contributorName: personParty.name,
          projectId: project1.id,
          amountYuan: "80.0000",
          historicalRepaymentStatus: "unrepaid",
          receivedOn: "2026-12-05",
          evidenceReference: "待复核垫资列表筛选探针"
        }
      );
      expect(advPendingForFilter.body.status).toBe("pending_review");

      const crPendingFiltered = await exchange(
        "s6-cr-list-pending-no-rev-200",
        "GET",
        "/project-cash-returns?status=pending_review&includeReversed=false",
        200,
        actors.financeAccountant.token
      );
      const crPendingItems = crPendingFiltered.body.items as Array<{ id: string; status: string }>;
      expect(crPendingItems.some((row) => row.id === crPendingForFilter.body.id)).toBe(true);
      expect(crPendingItems.every((row) => row.status === "pending_review")).toBe(true);
      const crReversedExcluded = await exchange(
        "s6-cr-list-rev-excluded-200",
        "GET",
        "/project-cash-returns?status=reversed&includeReversed=false",
        200,
        actors.financeAccountant.token
      );
      expect(crReversedExcluded.body.items).toEqual([]);

      const advPendingFiltered = await exchange(
        "s6-adv-list-pending-no-rev-200",
        "GET",
        "/fund-account-advance-receipts?status=pending_review&includeReversed=false",
        200,
        actors.financeAccountant.token
      );
      const advPendingItems = advPendingFiltered.body.items as Array<{ id: string; status: string }>;
      expect(advPendingItems.some((row) => row.id === advPendingForFilter.body.id)).toBe(true);
      expect(advPendingItems.every((row) => row.status === "pending_review")).toBe(true);
      const advReversedExcluded = await exchange(
        "s6-adv-list-rev-excluded-200",
        "GET",
        "/fund-account-advance-receipts?status=reversed&includeReversed=false",
        200,
        actors.financeAccountant.token
      );
      expect(advReversedExcluded.body.items).toEqual([]);

      // Register outside_contract cash return linked to #665 affiliate Contract.id!
      const outsideAffCr = await exchange(
        "s6-outside-affiliate-contract-cr-201",
        "POST",
        "/project-cash-returns",
        201,
        actors.financeDirector.token,
        {
          openingTreatment: "included_in_opening",
          idempotencyKey: randomUUID(),
          projectId: project1.id,
          sourceKind: "outside_contract",
          contractId: affiliateContract.id,
          grossReturnedAmountYuan: "200.00",
          netCashReceivedYuan: "200.00",
          handlingFeeYuan: "0.00",
          receivedOn: "2026-12-05",
          evidenceReference: "关联665挂靠表外合同现金回流",
          confirmationPassword: password
        }
      );
      const outsideAffRow = await ownerDb.projectCashReturnRegistration.findUniqueOrThrow({
        where: { id: outsideAffCr.body.id }
      });
      expect(outsideAffRow.contractId).toBe(affiliateContract.id);
      expect(outsideAffRow.affiliateContractFactId).toBeNull();
      expect(outsideAffRow.linkedCompanyEntityId).toBeNull();

      // =========================================================================
      // SCENARIO 7: 4-table cross-table file reuse rejection (Service + SQL jg_efb_*)
      // + FileService private download auth for advance & non-operating income
      // =========================================================================
      const fileA = await uploadPng(
        "/project-cash-returns/evidence-file-uploads",
        actors.financeDirector.token,
        "voucher-cr-A.png"
      );
      const fileB = await uploadPng(
        "/fund-account-advance-receipts/evidence-file-uploads",
        actors.financeDirector.token,
        "voucher-adv-B.png"
      );
      const fileC = await uploadPng(
        "/fund-account-advance-receipts/evidence-file-uploads",
        actors.financeDirector.token,
        "voucher-noi-C.png"
      );

      // Bind fileA to cash return
      await exchange("s7-bind-fileA-cr-201", "POST", "/project-cash-returns", 201, actors.financeDirector.token, {
        openingTreatment: "included_in_opening",
        idempotencyKey: randomUUID(),
        projectId: project1.id,
        sourceKind: "other",
        counterpartyName: "附件绑定A",
        grossReturnedAmountYuan: "50.00",
        netCashReceivedYuan: "50.00",
        handlingFeeYuan: "0.00",
        receivedOn: "2026-12-05",
        evidenceReference: "绑定附件A",
        evidenceFileId: fileA,
        confirmationPassword: password
      });

      // Bind fileB to advance receipt
      await exchange("s7-bind-fileB-adv-201", "POST", "/fund-account-advance-receipts", 201, actors.financeDirector.token, {
        scopeKey: `company:${companyA.id}`,
        openingTreatment: "included_in_opening",
        idempotencyKey: randomUUID(),
        contributorKind: "person",
        contributorName: personParty.name,
        projectId: project1.id,
        amountYuan: "90.0000",
        receivedOn: "2026-12-05",
        evidenceReference: "绑定附件B",
        evidenceFileId: fileB,
        confirmationPassword: password
      });

      // Bind fileC to NonOperatingIncomeRegistration via runtimePrisma (proving jiangkong_runtime INSERT works too!)
      await runtimePrisma.nonOperatingIncomeRegistration.create({
        data: {
          code: `YYW-20261205-001`,
          status: "confirmed",
          openingTreatment: "included_in_opening",
          anchorAsOfDate: "2026-12-07",
          revision: 1,
          accountId: companyAAccount.id,
          scopeKey: companyAAccount.scopeKey,
          accountKind: "company",
          accountNameSnapshot: companyA.name,
          companyEntityId: companyA.id,
          projectId: null,
          incomeCategory: "scrap_sale",
          payerName: "废料回收商",
          amountCents: 15000n,
          receivedOn: "2026-12-05",
          evidenceReference: "废料处置营业外收入",
          evidenceFileId: fileC,
          createdByUserId: actors.financeDirector.id,
          confirmedAt: new Date(),
          confirmedByUserId: actors.financeDirector.id,
          idempotencyKey: randomUUID(),
          payloadFingerprint: "4".repeat(64)
        }
      });

      // Cross-table reuse via HTTP MUST be rejected (409)
      await exchange("s7-reuse-fileA-on-adv-409", "POST", "/fund-account-advance-receipts", 409, actors.financeDirector.token, {
        scopeKey: `company:${companyA.id}`,
        openingTreatment: "included_in_opening",
        idempotencyKey: randomUUID(),
        contributorKind: "person",
        contributorName: personParty.name,
        projectId: project1.id,
        amountYuan: "90.0000",
        receivedOn: "2026-12-05",
        evidenceReference: "跨表复用fileA",
        evidenceFileId: fileA,
        confirmationPassword: password
      });
      await exchange("s7-reuse-fileB-on-cr-409", "POST", "/project-cash-returns", 409, actors.financeDirector.token, {
        openingTreatment: "included_in_opening",
        idempotencyKey: randomUUID(),
        projectId: project1.id,
        sourceKind: "other",
        counterpartyName: "跨表复用fileB",
        grossReturnedAmountYuan: "50.00",
        netCashReceivedYuan: "50.00",
        handlingFeeYuan: "0.00",
        receivedOn: "2026-12-05",
        evidenceReference: "跨表复用fileB",
        evidenceFileId: fileB,
        confirmationPassword: password
      });
      await exchange("s7-reuse-fileC-on-adv-409", "POST", "/fund-account-advance-receipts", 409, actors.financeDirector.token, {
        scopeKey: `company:${companyA.id}`,
        openingTreatment: "included_in_opening",
        idempotencyKey: randomUUID(),
        contributorKind: "person",
        contributorName: personParty.name,
        projectId: project1.id,
        amountYuan: "90.0000",
        receivedOn: "2026-12-05",
        evidenceReference: "跨表复用fileC",
        evidenceFileId: fileC,
        confirmationPassword: password
      });

      // Direct SQL jg_efb_* trigger cross-table reuse rejection across all 4 tables!
      await expect(
        runtimePrisma.nonOperatingIncomeRegistration.create({
          data: {
            code: `YYW-20261205-002`,
            status: "confirmed",
            openingTreatment: "included_in_opening",
            anchorAsOfDate: "2026-12-07",
            revision: 1,
            accountId: companyAAccount.id,
            scopeKey: companyAAccount.scopeKey,
            accountKind: "company",
            accountNameSnapshot: companyA.name,
            companyEntityId: companyA.id,
            projectId: null,
            incomeCategory: "other",
            payerName: "SQL跨表复用fileA",
            amountCents: 10000n,
            receivedOn: "2026-12-05",
            evidenceReference: "SQL跨表复用fileA",
            evidenceFileId: fileA,
            createdByUserId: actors.financeDirector.id,
            confirmedAt: new Date(),
            confirmedByUserId: actors.financeDirector.id,
            idempotencyKey: randomUUID(),
            payloadFingerprint: "3".repeat(64)
          }
        })
      ).rejects.toMatchObject({ code: "P2002" });

      await expect(
        ownerDb.offlinePaidBackfillRecord.create({
          data: {
            code: `XXBF-REUSE-${suffix}`,
            status: "confirmed",
            businessType: "project_expense",
            accountId: companyAAccount.id,
            scopeKey: companyAAccount.scopeKey,
            accountKind: "company",
            accountNameSnapshot: companyA.name,
            companyEntityId: companyA.id,
            openingTreatment: "included_in_opening",
            paidOn: "2026-11-15",
            paidAmountCents: 10000n,
            projectId: project1.id,
            projectNameSnapshot: project1.name,
            payeeName: "SQL跨表复用fileB",
            summary: "SQL跨表复用fileB",
            reason: "SQL跨表复用fileB",
            approvalProofFileId: fileB,
            createdByUserId: actors.financeDirector.id,
            createdByNameSnapshot: actors.financeDirector.name,
            createdByRoleKey: "finance_director",
            confirmedAt: start,
            confirmedByUserId: actors.financeDirector.id,
            confirmedByNameSnapshot: actors.financeDirector.name,
            idempotencyKey: randomUUID(),
            payloadFingerprint: "2".repeat(64)
          }
        })
      ).rejects.toMatchObject({ code: "P2002" });

      // FileService private download ticket auth for advance voucher (fileB) & non-operating income voucher (fileC)
      for (const [label, fileId] of [
        ["advance-fileB", fileB],
        ["noi-fileC", fileC]
      ] as const) {
        await exchange(`s7-dl-${label}-accountant-201`, "POST", `/files/${fileId}/download-ticket`, 201, actors.financeAccountant.token, {
          downloadReason: "会计查阅凭证"
        });
        await exchange(`s7-dl-${label}-keeper-201`, "POST", `/files/${fileId}/download-ticket`, 201, actors.keeper.token, {
          downloadReason: "保管人查阅凭证"
        });
        await exchange(`s7-dl-${label}-chairman-201`, "POST", `/files/${fileId}/download-ticket`, 201, actors.chairman.token, {
          downloadReason: "董事长查阅凭证"
        });
        await exchange(`s7-dl-${label}-employee-403`, "POST", `/files/${fileId}/download-ticket`, 403, actors.employee.token, {
          downloadReason: "员工越权下载"
        });
      }
    } finally {
      await app.close();
      await ownerDb.$disconnect();
    }
  },
  180_000
);
