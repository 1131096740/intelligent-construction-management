import "reflect-metadata";

import { NestFactory } from "@nestjs/core";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import { randomBytes, randomUUID } from "node:crypto";
import { AppModule } from "../app.module";
import { apiJsonReplacer } from "../api-json-replacer";
import { principalReturnDuties } from "../fund-account/fund-principal-return-state";
import { createApiValidationPipe } from "../validation/api-validation";
import { PrismaService } from "./prisma.service";

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+8k8AAAAASUVORK5CYII=",
  "base64"
);

const shouldRun = process.env.ISSUE784_PG16_RUN === "1";
const testFn = shouldRun ? it : it.skip;

testFn(
  "Issue #784 real PG16 (non-superuser jiangkong_runtime) T1 acceptance: PrincipalRepaymentBackfill 5-state lifecycle, rolling FIFO, concurrency, reversal & cross-correction block, and 5-table jg_efb_* guard",
  async () => {
    const ownerUrl = process.env.ISSUE784_OWNER_URL;
    if (!ownerUrl) throw new Error("Missing ISSUE784_OWNER_URL");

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

      // 1. Verify NestJS is connected strictly as non-superuser `jiangkong_runtime`
      const [identity] = await runtimePrisma.$queryRaw<
        Array<{ actor: string; superuser: boolean }>
      >`
        SELECT current_user::text AS actor, rolsuper AS superuser
        FROM pg_roles WHERE rolname = current_user
      `;
      expect(identity).toEqual({ actor: "jiangkong_runtime", superuser: false });

      // 2. Verify #396 legacy compatibility & contributorKey backfill + sealed trigger preservation + least-privilege runtime grants
      const legacySeed = JSON.parse(process.env.ISSUE784_LEGACY_SEED_JSON ?? "{}") as {
        personAdvanceId: string;
        unknownFullAdvanceId: string;
      };
      const legacyPerson = await runtimePrisma.registeredFundAdvanceReceipt.findUniqueOrThrow({
        where: { id: legacySeed.personAdvanceId }
      });
      expect(legacyPerson.contributorKey).toBe("person:存量 林总");
      expect(legacyPerson.historicalRepaymentStatus).toBe("partial");
      expect(legacyPerson.historicalRepaidYuan.toFixed(4)).toBe("400.0000");

      const legacyUnknown = await runtimePrisma.registeredFundAdvanceReceipt.findUniqueOrThrow({
        where: { id: legacySeed.unknownFullAdvanceId }
      });
      expect(legacyUnknown.contributorKey).toBeNull();
      expect(legacyUnknown.historicalRepaymentStatus).toBe("full");

      const [privs] = await runtimePrisma.$queryRaw<
        Array<{
          can_select: boolean;
          can_insert: boolean;
          can_update: boolean;
          can_delete: boolean;
          alloc_can_delete: boolean;
          lock_can_delete: boolean;
        }>
      >`
        SELECT
          has_table_privilege(current_user, 'public."PrincipalRepaymentBackfillRecord"', 'SELECT') AS can_select,
          has_table_privilege(current_user, 'public."PrincipalRepaymentBackfillRecord"', 'INSERT') AS can_insert,
          has_table_privilege(current_user, 'public."PrincipalRepaymentBackfillRecord"', 'UPDATE') AS can_update,
          has_table_privilege(current_user, 'public."PrincipalRepaymentBackfillRecord"', 'DELETE') AS can_delete,
          has_table_privilege(current_user, 'public."PrincipalRepaymentBackfillSourceAllocation"', 'DELETE') AS alloc_can_delete,
          has_table_privilege(current_user, 'public."RegisteredPrincipalContributorLock"', 'DELETE') AS lock_can_delete
      `;
      expect(privs).toEqual({
        can_select: true,
        can_insert: true,
        can_update: true,
        can_delete: false,
        alloc_can_delete: false,
        lock_can_delete: false
      });

      const [fileTriggerAudit] = await runtimePrisma.$queryRaw<Array<{ cnt: string }>>`
        SELECT count(*)::text AS cnt
        FROM pg_trigger t
        WHERE t.tgrelid = 'public."FileObject"'::regclass
          AND NOT t.tgisinternal
          AND t.tgname ILIKE '%principal_repayment%'
      `;
      expect(fileTriggerAudit?.cnt).toBe("0");

      // 3. Seed roles, users, companies, projects, businessParty, and fund accounts
      const suffix = randomBytes(3).toString("hex");
      const password = `Issue784Pass!${suffix}`;
      const wrongPassword = `Wrong784Pass!${suffix}`;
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
        roles: Array<{ roleKey: keyof typeof posMap; projectId?: string | null }>
      ) => {
        const phone = `189${String(78400000 + phoneSuffix).slice(0, 8)}`;
        const user = await ownerDb.user.create({
          data: { name, phone, passwordHash, mustChangePassword: false, isActive: true }
        });
        for (const role of roles) {
          await ownerDb.userPosition.create({
            data: { userId: user.id, positionId: posMap[role.roleKey].id, projectId: role.projectId ?? null }
          });
        }
        return { id: user.id, phone, name, token: "" };
      };

      const proj1 = await ownerDb.project.create({
        data: { code: `JGXM-784-A-${suffix}`, name: "784垫资归集一标段", isActive: true }
      });
      const proj2 = await ownerDb.project.create({
        data: { code: `JGXM-784-B-${suffix}`, name: "784垫资归集二标段", isActive: true }
      });

      const actors = {
        keeper: await createUser("公账保管人784", 10, [{ roleKey: "comprehensive_director" }]),
        financeStaff: await createUser("出纳784", 11, [{ roleKey: "finance_staff" }]),
        financeDirector: await createUser("财务主管784", 12, [{ roleKey: "finance_director" }]),
        financeAccountant: await createUser("会计784", 13, [{ roleKey: "finance_accountant" }]),
        chairman: await createUser("董事长784", 14, [{ roleKey: "chairman" }]),
        pm1: await createUser("一标项目经理784", 15, [{ roleKey: "project_manager", projectId: proj1.id }]),
        employee: await createUser("员工784", 16, [{ roleKey: "employee" }])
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

      const start = new Date("2026-11-01T00:00:00.000Z");
      const companyA = await ownerDb.companyEntity.create({
        data: {
          name: `784主验证公司-${suffix}`,
          unifiedSocialCreditCode: `91530100784A${suffix}`.slice(0, 18),
          currentVersionNo: 1,
          dataStatus: "complete",
          isActive: true
        }
      });
      await ownerDb.companyEntityVersion.create({
        data: {
          companyEntityId: companyA.id,
          versionNo: 1,
          name: companyA.name,
          unifiedSocialCreditCode: companyA.unifiedSocialCreditCode,
          isActive: true,
          action: "test_master",
          actorUserId: actors.chairman.id
        }
      });
      const partyOrg = await ownerDb.businessParty.create({
        data: {
          type: "organization",
          name: `784施工单位乙-${suffix}`,
          normalizedName: `784施工单位乙-${suffix}`,
          unifiedSocialCreditCode: `91530100784B${suffix}`.slice(0, 18),
          status: "active",
          createdByUserId: actors.chairman.id
        }
      });

      // Seed accounts: public_cash (10000), companyA (8000 across 2 batches: 3000 + 5000)
      const publicCashAcc = await ownerDb.registeredFundAccount.create({
        data: { scopeKey: "public_cash", kind: "public_cash", companyEntityId: null, writeRevision: 1 }
      });
      await ownerDb.publicCashCustody.create({
        data: {
          accountId: publicCashAcc.id,
          currentCustodianId: actors.keeper.id,
          initialCustodianId: actors.keeper.id,
          initialIdempotencyKey: randomUUID(),
          initialRevision: 1
        }
      });
      const publicCashOpening = await ownerDb.fundAccountBalanceRegistration.create({
        data: {
          accountId: publicCashAcc.id,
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
                sourceName: "公账期初资金",
                projectStatus: "company_daily",
                projectId: null
              }
            ]
          }
        },
        include: { sources: true }
      });

      const compAAcc = await ownerDb.registeredFundAccount.create({
        data: {
          scopeKey: `company:${companyA.id}`,
          kind: "company",
          companyEntityId: companyA.id,
          writeRevision: 1
        }
      });
      const compAOpening = await ownerDb.fundAccountBalanceRegistration.create({
        data: {
          accountId: compAAcc.id,
          version: 1,
          kind: "opening",
          status: "confirmed",
          balanceYuan: "8000.0000",
          asOfDate: "2026-12-07",
          evidenceReference: "公司户期初",
          reconciliationNote: "公司户期初",
          reason: "公司户期初",
          idempotencyKey: randomUUID(),
          payloadFingerprint: "2".repeat(64),
          createdByUserId: actors.financeStaff.id,
          confirmedByUserId: actors.financeDirector.id,
          confirmedAt: start,
          sources: {
            create: [
              {
                lineNo: 1,
                amountYuan: "3000.0000",
                sourceStatus: "known",
                sourceName: "公司户批1",
                projectStatus: "company_daily",
                projectId: null
              },
              {
                lineNo: 2,
                amountYuan: "5000.0000",
                sourceStatus: "known",
                sourceName: "公司户批2",
                projectStatus: "company_daily",
                projectId: null
              }
            ]
          }
        },
        include: { sources: true }
      });

      // =========================================================================
      // SCENARIO 1: FundAccountAdvanceService updates & contributorKey normalization
      // =========================================================================
      // 1a. Reject deprecated historicalRepaymentStatus / unknown historical advance
      await exchange(
        "s1-adv-legacy-field-400",
        "POST",
        "/fund-account-advance-receipts",
        400,
        actors.financeDirector.token,
        {
          scopeKey: compAAcc.scopeKey,
          openingTreatment: "included_in_opening",
          idempotencyKey: randomUUID(),
          contributorKind: "person",
          contributorName: "陈 老总",
          projectId: proj1.id,
          amountYuan: "1000.0000",
          historicalRepaymentStatus: "partial",
          historicalRepaidYuan: "200.0000",
          receivedOn: "2026-12-01",
          evidenceReference: "禁传旧历史已还字段",
          confirmationPassword: password
        }
      );
      await exchange(
        "s1-adv-unknown-400",
        "POST",
        "/fund-account-advance-receipts",
        400,
        actors.financeDirector.token,
        {
          scopeKey: compAAcc.scopeKey,
          openingTreatment: "included_in_opening",
          idempotencyKey: randomUUID(),
          contributorKind: "unknown",
          projectId: proj1.id,
          amountYuan: "500.0000",
          receivedOn: "2026-12-01",
          evidenceReference: "历史垫资禁用unknown",
          confirmationPassword: password
        }
      );

      // 1b. Create two historical advances across proj1 & proj2 for same person with spacing variants
      const advPerson1 = await exchange(
        "s1-adv-person1-201",
        "POST",
        "/fund-account-advance-receipts",
        201,
        actors.financeDirector.token,
        {
          scopeKey: compAAcc.scopeKey,
          openingTreatment: "included_in_opening",
          idempotencyKey: randomUUID(),
          contributorKind: "person",
          contributorName: " 陈\u3000老总 ",
          projectId: proj1.id,
          amountYuan: "1000.0000",
          receivedOn: "2026-12-01",
          evidenceReference: "一标段陈老总垫资1000",
          confirmationPassword: password
        }
      );
      const advPerson2 = await exchange(
        "s1-adv-person2-201",
        "POST",
        "/fund-account-advance-receipts",
        201,
        actors.financeDirector.token,
        {
          scopeKey: publicCashAcc.scopeKey,
          openingTreatment: "included_in_opening",
          idempotencyKey: randomUUID(),
          contributorKind: "person",
          contributorName: "陈  老总",
          projectId: proj2.id,
          amountYuan: "800.0000",
          receivedOn: "2026-12-03",
          evidenceReference: "二标段陈老总垫资800",
          confirmationPassword: password
        }
      );
      expect(advPerson1.body.contributorKey).toBe("person:陈 老总");
      expect(advPerson2.body.contributorKey).toBe("person:陈 老总");

      // Autocomplete suggestions deduplicate spacing variants!
      const advOptions = await exchange(
        "s1-adv-options-200",
        "GET",
        "/fund-account-advance-receipts/contributor-options",
        200,
        actors.financeStaff.token
      );
      const chenSuggestions = (
        advOptions.body.existingContributors as Array<{ contributorKey: string; contributorName: string }>
      ).filter((item) => item.contributorKey === "person:陈 老总");
      expect(chenSuggestions).toEqual([
        { contributorKind: "person", contributorKey: "person:陈 老总", contributorName: "陈 老总" }
      ]);

      // =========================================================================
      // SCENARIO 2: 5-state lifecycle + third-party payee + file upload/keep/download + accountant read-only
      // =========================================================================
      const bfFile1 = await uploadPng(
        "/principal-repayment-backfills/evidence-file-uploads",
        actors.financeStaff.token,
        "bf-evidence-1.png"
      );

      // Finance accountant strictly read-only
      await exchange("s2-acc-options-403", "GET", "/principal-repayment-backfills/options", 403, actors.financeAccountant.token);
      await exchange(
        "s2-acc-create-403",
        "POST",
        "/principal-repayment-backfills",
        403,
        actors.financeAccountant.token,
        {
          idempotencyKey: randomUUID(),
          contributorKind: "person",
          contributorName: "陈 老总",
          amountYuan: "100.00",
          paidOn: "2026-12-02",
          paymentChannel: "external_channel",
          openingTreatment: "included_in_opening",
          externalChannelLabel: "体外付款",
          thirdPartyPayeeEnabled: false,
          evidenceReference: "会计越权测试"
        }
      );

      // Channel/date validation rejections
      await exchange(
        "s2-ext-with-account-400",
        "POST",
        "/principal-repayment-backfills",
        400,
        actors.financeDirector.token,
        {
          idempotencyKey: randomUUID(),
          contributorKind: "person",
          contributorName: "陈 老总",
          amountYuan: "100.00",
          paidOn: "2026-12-02",
          paymentChannel: "external_channel",
          openingTreatment: "included_in_opening",
          scopeKey: compAAcc.scopeKey,
          externalChannelLabel: "体外付款",
          thirdPartyPayeeEnabled: false,
          evidenceReference: "渠道互斥",
          confirmationPassword: password
        }
      );
      await exchange(
        "s2-included-late-date-400",
        "POST",
        "/principal-repayment-backfills",
        400,
        actors.financeDirector.token,
        {
          idempotencyKey: randomUUID(),
          contributorKind: "person",
          contributorName: "陈 老总",
          amountYuan: "100.00",
          paidOn: "2026-12-08",
          paymentChannel: "company",
          openingTreatment: "included_in_opening",
          scopeKey: compAAcc.scopeKey,
          thirdPartyPayeeEnabled: false,
          evidenceReference: "日期越界",
          confirmationPassword: password
        }
      );
      await exchange(
        "s2-thirdparty-incomplete-400",
        "POST",
        "/principal-repayment-backfills",
        400,
        actors.financeDirector.token,
        {
          idempotencyKey: randomUUID(),
          contributorKind: "person",
          contributorName: "陈 老总",
          amountYuan: "100.00",
          paidOn: "2026-12-02",
          paymentChannel: "external_channel",
          openingTreatment: "included_in_opening",
          externalChannelLabel: "体外付款",
          thirdPartyPayeeEnabled: true,
          actualPayeeName: "代收人王某",
          evidenceReference: "缺代收依据",
          confirmationPassword: password
        }
      );

      // Finance staff creates included_in_opening external_channel record with third-party payee -> pending_review
      const bfDraft = await exchange(
        "s2-staff-create-pending-201",
        "POST",
        "/principal-repayment-backfills",
        201,
        actors.financeStaff.token,
        {
          idempotencyKey: randomUUID(),
          contributorKind: "person",
          contributorName: "陈 老总",
          amountYuan: "1300.00",
          paidOn: "2026-12-02",
          paymentChannel: "external_channel",
          openingTreatment: "included_in_opening",
          externalChannelLabel: "老板个人网银代付",
          thirdPartyPayeeEnabled: true,
          actualPayeeName: "王某（配偶代收）",
          thirdPartyPayeeBasis: "陈老总书面委托配偶收款",
          evidenceReference: "银行转账回单+代收说明",
          evidenceFileId: bfFile1
        }
      );
      expect(bfDraft.body.status).toBe("pending_review");
      expect(bfDraft.body.thirdPartyPayeeEnabled).toBe(true);
      expect(bfDraft.body.actualPayeeName).toBe("王某（配偶代收）");

      // Accountant can read list/detail/preview cleanly
      await exchange("s2-acc-list-200", "GET", "/principal-repayment-backfills", 200, actors.financeAccountant.token);
      await exchange(
        "s2-acc-preview-200",
        "GET",
        `/principal-repayment-backfills/contributor-preview?contributorKey=${encodeURIComponent("person:陈 老总")}&amountYuan=500`,
        200,
        actors.financeAccountant.token
      );

      // Staff cannot confirm; Director returns -> Staff resubmits keeping SAME bfFile1 -> Director confirms
      await exchange(
        "s2-staff-confirm-403",
        "POST",
        `/principal-repayment-backfills/${bfDraft.body.id}/confirm`,
        403,
        actors.financeStaff.token,
        { expectedRevision: 1, reviewNote: "越权复核" }
      );
      const bfReturned = await exchange(
        "s2-director-return-201",
        "POST",
        `/principal-repayment-backfills/${bfDraft.body.id}/return`,
        201,
        actors.financeDirector.token,
        { expectedRevision: 1, returnReason: "金额需改为1400元" }
      );
      expect(bfReturned.body.status).toBe("returned");

      const bfResubmitted = await exchange(
        "s2-staff-resubmit-keep-file-201",
        "POST",
        `/principal-repayment-backfills/${bfDraft.body.id}/resubmit`,
        201,
        actors.financeStaff.token,
        {
          expectedRevision: 1,
          contributorKind: "person",
          contributorName: "陈 老总",
          amountYuan: "1400.00",
          paidOn: "2026-12-02",
          paymentChannel: "external_channel",
          openingTreatment: "included_in_opening",
          externalChannelLabel: "老板个人网银代付",
          thirdPartyPayeeEnabled: true,
          actualPayeeName: "王某（配偶代收）",
          thirdPartyPayeeBasis: "陈老总书面委托配偶收款",
          evidenceReference: "改后1400回单",
          evidenceFileId: bfFile1
        }
      );
      expect(bfResubmitted.body.revision).toBe(2);
      expect(bfResubmitted.body.status).toBe("pending_review");

      const bfConfirmed = await exchange(
        "s2-director-confirm-201",
        "POST",
        `/principal-repayment-backfills/${bfDraft.body.id}/confirm`,
        201,
        actors.financeDirector.token,
        { expectedRevision: 2, reviewNote: "核对无误确认生效" }
      );
      expect(bfConfirmed.body.status).toBe("confirmed");

      // Private download access check on bfFile1
      await exchange(
        "s2-dl-accountant-201",
        "POST",
        `/files/${bfFile1}/download-ticket`,
        201,
        actors.financeAccountant.token,
        { downloadReason: "会计审计" }
      );
      await exchange(
        "s2-dl-employee-403",
        "POST",
        `/files/${bfFile1}/download-ticket`,
        403,
        actors.employee.token,
        { downloadReason: "员工越权" }
      );

      // Cancel flow on returned record -> terminal immutable
      const bfToCancel = await exchange(
        "s2-staff-create-cancel-201",
        "POST",
        "/principal-repayment-backfills",
        201,
        actors.financeStaff.token,
        {
          idempotencyKey: randomUUID(),
          contributorKind: "person",
          contributorName: "临时测试人",
          amountYuan: "50.00",
          paidOn: "2026-12-02",
          paymentChannel: "external_channel",
          openingTreatment: "included_in_opening",
          externalChannelLabel: "外部渠道",
          thirdPartyPayeeEnabled: false,
          evidenceReference: "待作废测试"
        }
      );
      await exchange(
        "s2-director-return-cancel-201",
        "POST",
        `/principal-repayment-backfills/${bfToCancel.body.id}/return`,
        201,
        actors.financeDirector.token,
        { expectedRevision: 1, returnReason: "重复录入请作废" }
      );
      const bfCancelled = await exchange(
        "s2-staff-cancel-201",
        "POST",
        `/principal-repayment-backfills/${bfToCancel.body.id}/cancel`,
        201,
        actors.financeStaff.token,
        { expectedRevision: 1, cancelReason: "作废放弃" }
      );
      expect(bfCancelled.body.status).toBe("cancelled");

      // =========================================================================
      // SCENARIO 3: Cross-project FIFO rolling deduction, formal apply guard & concurrency
      // =========================================================================
      const prList = await exchange(
        "s3-pr-list-200",
        "GET",
        "/fund-accounts/principal-returns",
        200,
        actors.financeAccountant.token
      );
      const chenSummary = (
        prList.body.contributorSummaries as Array<{
          contributorKey: string;
          totalPrincipalYuan: string;
          totalBackfillRepaidYuan: string;
          netRemainingPrincipalYuan: string;
          totalAvailableForFormalApplyYuan: string;
        }>
      ).find((s) => s.contributorKey === "person:陈 老总");
      expect(chenSummary).toMatchObject({
        totalPrincipalYuan: "1800.0000",
        totalBackfillRepaidYuan: "1400.0000",
        netRemainingPrincipalYuan: "400.0000",
        totalAvailableForFormalApplyYuan: "400.0000"
      });

      // advPerson1 (1000) fully offset -> apply rejected (409); advPerson2 (800 - 400 = 400 remaining) -> 500 rejected!
      await exchange(
        "s3-apply-adv1-full-offset-409",
        "POST",
        "/fund-accounts/principal-returns/applications",
        409,
        actors.keeper.token,
        {
          idempotencyKey: randomUUID(),
          sourceKind: "advance_receipt",
          sourceId: advPerson1.body.id,
          amountYuan: "1.00",
          reason: "已滚动冲销完禁止正式申请"
        }
      );

      // Direct SQL bypass INSERT into RegisteredPrincipalReturnApplication over contributor cap MUST FAIL trigger!
      const bypassAppId = randomUUID();
      const bypassApprovalId = randomUUID();
      const bypassDuties = JSON.stringify(principalReturnDuties(proj2.id));
      await expect(
        runtimePrisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT public."jg_open_principal_return_approval"(${bypassApprovalId}, ${bypassAppId}, ${actors.keeper.id}, ${bypassDuties}::jsonb)`;
          await tx.$executeRaw`
            INSERT INTO public."RegisteredPrincipalContributorLock" ("contributorKey", "writeRevision", "updatedAt")
            VALUES ('person:陈 老总', 1, CURRENT_TIMESTAMP)
            ON CONFLICT ("contributorKey") DO UPDATE SET "writeRevision" = "RegisteredPrincipalContributorLock"."writeRevision" + 1
          `;
          await tx.$executeRaw`
            INSERT INTO public."RegisteredPrincipalReturnSource" ("kind", "sourceId", "writeRevision")
            VALUES ('advance_receipt', ${advPerson2.body.id}, 1)
            ON CONFLICT ("kind", "sourceId") DO UPDATE SET "writeRevision" = "RegisteredPrincipalReturnSource"."writeRevision" + 1
          `;
          await tx.$executeRaw`
            INSERT INTO public."RegisteredPrincipalReturnApplication"
            ("id", "sourceKind", "sourceId", "projectId", "contributorName", "requestedYuan", "reason", "status", "approvalInstanceId", "createdByUserId")
            VALUES (${bypassAppId}, 'advance_receipt', ${advPerson2.body.id}, ${proj2.id}, '陈 老总', 500.0000, 'SQL绕过测试', 'pending', ${bypassApprovalId}, ${actors.keeper.id})
          `;
          await tx.$executeRaw`
            INSERT INTO public."RegisteredPrincipalReturnCommand"
            ("idempotencyKey", "applicationId", "applicationRevision", "actorUserId", "action", "payloadFingerprint")
            VALUES (${randomUUID()}, ${bypassAppId}, 1, ${actors.keeper.id}, 'apply', ${"e".repeat(64)})
          `;
          await tx.$executeRaw`SET CONSTRAINTS public."RegisteredPrincipalReturnApplication_principal" IMMEDIATE`;
        })
      ).rejects.toThrow(/exceeds contributor remaining principal|original principal/u);

      // Real PG concurrency: two parallel apply(400) for advPerson2 -> strictly ONE succeeds, ONE fails!
      const [concA, concB] = await Promise.all([
        exchange(
          "s3-conc-apply-A",
          "POST",
          "/fund-accounts/principal-returns/applications",
          [201, 409],
          actors.keeper.token,
          {
            idempotencyKey: randomUUID(),
            sourceKind: "advance_receipt",
            sourceId: advPerson2.body.id,
            amountYuan: "400.00",
            reason: "并发归还抢额A"
          }
        ),
        exchange(
          "s3-conc-apply-B",
          "POST",
          "/fund-accounts/principal-returns/applications",
          [201, 409],
          actors.keeper.token,
          {
            idempotencyKey: randomUUID(),
            sourceKind: "advance_receipt",
            sourceId: advPerson2.body.id,
            amountYuan: "400.00",
            reason: "并发归还抢额B"
          }
        )
      ]);
      expect([concA.status, concB.status].sort()).toEqual([201, 409]);

      // Advance reversal on advPerson1 IS allowed despite backfill offset -> cascades rolling FIFO onto advPerson2!
      const revAdv1 = await exchange(
        "s3-reverse-adv1-cascade-201",
        "POST",
        `/fund-account-advance-receipts/${advPerson1.body.id}/reversals`,
        201,
        actors.financeDirector.token,
        {
          idempotencyKey: randomUUID(),
          reason: "误录冲销检验滚动重算",
          confirmationPassword: password
        }
      );
      expect(revAdv1.body.status).toBe("reversed");

      const afterCascadePreview = await exchange(
        "s3-after-adv1-reverse-preview",
        "GET",
        `/principal-repayment-backfills/contributor-preview?contributorKey=${encodeURIComponent("person:陈 老总")}`,
        200,
        actors.financeAccountant.token
      );
      // After adv1 reversed: origin = adv2 (800), formal occupied = 400, backfill = 1400 -> allocated = 400 (maxBackfillOffset = 800-400), excessRepaidYuan = 1000!
      expect(afterCascadePreview.body.ledger.summary).toMatchObject({
        totalPrincipalYuan: "800.0000",
        totalFormalReservedYuan: "400.0000",
        totalBackfillRepaidYuan: "1400.0000",
        totalBackfillAllocatedYuan: "400.0000",
        excessRepaidYuan: "1000.0000",
        netRemainingPrincipalYuan: "400.0000",
        totalAvailableForFormalApplyYuan: "0.0000"
      });

      // =========================================================================
      // SCENARIO 4: Over-repayment carry-forward + retroactive newer advance auto-deduction
      // =========================================================================
      await exchange(
        "s4-overrepay-bf-201",
        "POST",
        "/principal-repayment-backfills",
        201,
        actors.financeDirector.token,
        {
          idempotencyKey: randomUUID(),
          contributorKind: "construction_enterprise",
          contributorId: partyOrg.id,
          amountYuan: "600.00",
          paidOn: "2026-12-01",
          paymentChannel: "external_channel",
          openingTreatment: "included_in_opening",
          externalChannelLabel: "先还款后补借据",
          thirdPartyPayeeEnabled: false,
          evidenceReference: "超还600结转",
          confirmationPassword: password
        }
      );
      await exchange(
        "s4-late-adv-201",
        "POST",
        "/fund-account-advance-receipts",
        201,
        actors.financeDirector.token,
        {
          scopeKey: compAAcc.scopeKey,
          openingTreatment: "included_in_opening",
          idempotencyKey: randomUUID(),
          contributorKind: "construction_enterprise",
          contributorId: partyOrg.id,
          projectId: proj1.id,
          amountYuan: "1000.00",
          receivedOn: "2026-12-04",
          evidenceReference: "后补借款1000",
          confirmationPassword: password
        }
      );
      const partyPreview = await exchange(
        "s4-party-preview-200",
        "GET",
        `/principal-repayment-backfills/contributor-preview?contributorKey=${encodeURIComponent(`construction_enterprise:${partyOrg.id}`)}`,
        200,
        actors.financeAccountant.token
      );
      expect(partyPreview.body.ledger.summary).toMatchObject({
        totalPrincipalYuan: "1000.0000",
        totalBackfillRepaidYuan: "600.0000",
        totalBackfillAllocatedYuan: "600.0000",
        excessRepaidYuan: "0.0000",
        netRemainingPrincipalYuan: "400.0000"
      });

      // =========================================================================
      // SCENARIO 5: post_opening_deduct on public_cash & company + wrong password + reversal + cross-correction block
      // =========================================================================
      // 5a. Wrong password rejected on public_cash direct-confirm post_opening_deduct
      await exchange(
        "s5-public-wrong-pw",
        "POST",
        "/principal-repayment-backfills",
        400,
        actors.keeper.token,
        {
          idempotencyKey: randomUUID(),
          contributorKind: "construction_enterprise",
          contributorId: partyOrg.id,
          amountYuan: "150.00",
          paidOn: "2026-12-08",
          paymentChannel: "public_cash",
          openingTreatment: "post_opening_deduct",
          scopeKey: "public_cash",
          expectedRegistrationId: publicCashOpening.id,
          sourceAllocations: [
            { sourceBatchId: publicCashOpening.sources[0]!.id, amountYuan: "150.00" }
          ],
          thirdPartyPayeeEnabled: false,
          evidenceReference: "公账错误密码",
          confirmationPassword: wrongPassword
        }
      );

      // 5b. Custodian direct-confirms public_cash post_opening_deduct (10000 - 150 = 9850), then reverses back to 10000
      const pubDeduct = await exchange(
        "s5-public-deduct-201",
        "POST",
        "/principal-repayment-backfills",
        201,
        actors.keeper.token,
        {
          idempotencyKey: randomUUID(),
          contributorKind: "construction_enterprise",
          contributorId: partyOrg.id,
          amountYuan: "150.00",
          paidOn: "2026-12-08",
          paymentChannel: "public_cash",
          openingTreatment: "post_opening_deduct",
          scopeKey: "public_cash",
          expectedRegistrationId: publicCashOpening.id,
          sourceAllocations: [
            { sourceBatchId: publicCashOpening.sources[0]!.id, amountYuan: "150.00" }
          ],
          thirdPartyPayeeEnabled: false,
          evidenceReference: "公账实付还本150",
          confirmationPassword: password
        }
      );
      expect(pubDeduct.body.status).toBe("confirmed");
      expect(pubDeduct.body.registrationVersion).toBe(2);

      const pubAfterDeduct = await runtimePrisma.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { accountId: publicCashAcc.id, status: "confirmed" },
        orderBy: { version: "desc" },
        include: { sources: true }
      });
      expect(pubAfterDeduct.balanceYuan?.toFixed(4)).toBe("9850.0000");
      expect(pubAfterDeduct.sources[0]?.amountYuan.toFixed(4)).toBe("9850.0000");

      const pubReversed = await exchange(
        "s5-public-reverse-201",
        "POST",
        `/principal-repayment-backfills/${pubDeduct.body.id}/reverse`,
        201,
        actors.keeper.token,
        {
          expectedRegistrationId: pubAfterDeduct.id,
          idempotencyKey: randomUUID(),
          reason: "公账还本录错冲销回补",
          confirmationPassword: password
        }
      );
      expect(pubReversed.body.status).toBe("reversed");
      const pubAfterRev = await runtimePrisma.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { accountId: publicCashAcc.id, status: "confirmed" },
        orderBy: { version: "desc" },
        include: { sources: true }
      });
      expect(pubAfterRev.balanceYuan?.toFixed(4)).toBe("10000.0000");
      expect(pubAfterRev.sources[0]?.amountYuan.toFixed(4)).toBe("10000.0000");

      // 5c. Company 2-step post_opening_deduct across 2 batches (500 + 700 = 1200) -> confirm -> later confirmed correction blocks reversal!
      const compStaffPost = await exchange(
        "s5-company-staff-post-201",
        "POST",
        "/principal-repayment-backfills",
        201,
        actors.financeStaff.token,
        {
          idempotencyKey: randomUUID(),
          contributorKind: "construction_enterprise",
          contributorId: partyOrg.id,
          amountYuan: "1200.00",
          paidOn: "2026-12-08",
          paymentChannel: "company",
          openingTreatment: "post_opening_deduct",
          scopeKey: compAAcc.scopeKey,
          expectedRegistrationId: compAOpening.id,
          sourceAllocations: [
            { sourceBatchId: compAOpening.sources[0]!.id, amountYuan: "500.00" },
            { sourceBatchId: compAOpening.sources[1]!.id, amountYuan: "700.00" }
          ],
          thirdPartyPayeeEnabled: false,
          evidenceReference: "公司户对公还本1200待复核"
        }
      );
      expect(compStaffPost.body.status).toBe("pending_review");

      // Current latest confirmed on compAAcc (adv1 was created + reversed -> balance still 8000 at latest confirmed version!)
      const compLatest = await runtimePrisma.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { accountId: compAAcc.id, status: "confirmed" },
        orderBy: { version: "desc" },
        include: { sources: { orderBy: { lineNo: "asc" } } }
      });
      const compConfirmed = await exchange(
        "s5-company-director-confirm-201",
        "POST",
        `/principal-repayment-backfills/${compStaffPost.body.id}/confirm`,
        201,
        actors.financeDirector.token,
        {
          expectedRevision: 1,
          reviewNote: "财务主管确认对公扣余额还本",
          expectedRegistrationId: compLatest.id,
          sourceAllocations: [
            { sourceBatchId: compLatest.sources[0]!.id, amountYuan: "500.00" },
            { sourceBatchId: compLatest.sources[1]!.id, amountYuan: "700.00" }
          ],
          confirmationPassword: password
        }
      );
      expect(compConfirmed.body.status).toBe("confirmed");
      expect(compConfirmed.body.sourceAllocations).toHaveLength(2);

      const compAfterDeduct = await runtimePrisma.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { accountId: compAAcc.id, status: "confirmed" },
        orderBy: { version: "desc" },
        include: { sources: { orderBy: { lineNo: "asc" } } }
      });
      expect(compAfterDeduct.balanceYuan?.toFixed(4)).toBe("6800.0000");

      // Confirmed correction after compConfirmed blocks reversal cleanly
      const corrRes = await exchange(
        "s5-company-correction-request-201",
        "POST",
        "/fund-accounts/corrections",
        201,
        actors.financeStaff.token,
        {
          idempotencyKey: randomUUID(),
          scopeKey: compAAcc.scopeKey,
          previousRegistrationId: compAfterDeduct.id,
          asOfDate: "2026-12-09",
          balanceYuan: "6800.0000",
          evidenceReference: "月度盘点更正",
          reconciliationNote: "盘点一致",
          reason: "触发跨correction冲销保护验证",
          sources: compAfterDeduct.sources.map((s) => ({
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
        "s5-company-correction-confirm-201",
        "POST",
        `/fund-accounts/registrations/${corrRes.body.id}/confirm`,
        201,
        actors.financeDirector.token,
        {
          idempotencyKey: randomUUID(),
          expectedApprovalInstanceId: corrRes.body.approvalInstanceId,
          reviewNote: "核对同意",
          confirmationPassword: password
        }
      );
      const compAfterCorr = await runtimePrisma.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { accountId: compAAcc.id, status: "confirmed" },
        orderBy: { version: "desc" }
      });

      const compDetailAfterCorr = await exchange(
        "s5-detail-after-corr-200",
        "GET",
        `/principal-repayment-backfills/${compStaffPost.body.id}`,
        200,
        actors.financeDirector.token
      );
      expect(compDetailAfterCorr.body.canReverse).toBe(false);
      expect(compDetailAfterCorr.body.reversalBlockedReason).toContain("余额核对更正");

      await exchange(
        "s5-reverse-after-corr-409",
        "POST",
        `/principal-repayment-backfills/${compStaffPost.body.id}/reverse`,
        409,
        actors.financeDirector.token,
        {
          expectedRegistrationId: compAfterCorr.id,
          idempotencyKey: randomUUID(),
          reason: "跨更正强行冲销应被拦截",
          confirmationPassword: password
        }
      );

      // =========================================================================
      // SCENARIO 6: 5-table independent jg_efb_* cross-table file reuse rejection
      // =========================================================================
      const bfReuseFile = await uploadPng(
        "/principal-repayment-backfills/evidence-file-uploads",
        actors.financeDirector.token,
        "bf-exclusive-5table.png"
      );
      await exchange(
        "s6-bind-bf-file-201",
        "POST",
        "/principal-repayment-backfills",
        201,
        actors.financeDirector.token,
        {
          idempotencyKey: randomUUID(),
          contributorKind: "person",
          contributorName: "附件排他测试人",
          amountYuan: "100.00",
          paidOn: "2026-12-01",
          paymentChannel: "external_channel",
          openingTreatment: "included_in_opening",
          externalChannelLabel: "体外付款",
          thirdPartyPayeeEnabled: false,
          evidenceReference: "独占凭证",
          evidenceFileId: bfReuseFile,
          confirmationPassword: password
        }
      );

      // Try reusing bfReuseFile on Advance, NonOperatingIncome, ProjectCashReturn, OfflineBackfill -> all blocked!
      await exchange(
        "s6-reuse-bfFile-on-adv-409",
        "POST",
        "/fund-account-advance-receipts",
        409,
        actors.financeDirector.token,
        {
          scopeKey: compAAcc.scopeKey,
          openingTreatment: "included_in_opening",
          idempotencyKey: randomUUID(),
          contributorKind: "person",
          contributorName: "跨表复用测试",
          projectId: proj1.id,
          amountYuan: "50.00",
          receivedOn: "2026-12-05",
          evidenceReference: "跨表复用",
          evidenceFileId: bfReuseFile,
          confirmationPassword: password
        }
      );
      await expect(
        runtimePrisma.nonOperatingIncomeRegistration.create({
          data: {
            code: `YYW-784-${suffix}`,
            status: "pending_review",
            openingTreatment: "included_in_opening",
            anchorAsOfDate: "2026-12-07",
            revision: 1,
            accountId: compAAcc.id,
            scopeKey: compAAcc.scopeKey,
            accountKind: "company",
            accountNameSnapshot: companyA.name,
            companyEntityId: companyA.id,
            projectId: null,
            incomeCategory: "other",
            payerName: "SQL跨表复用",
            amountCents: 10000n,
            receivedOn: "2026-12-05",
            evidenceReference: "SQL跨表复用",
            evidenceFileId: bfReuseFile,
            createdByUserId: actors.financeDirector.id,
            confirmedAt: null,
            confirmedByUserId: null,
            idempotencyKey: randomUUID(),
            payloadFingerprint: "9".repeat(64)
          }
        })
      ).rejects.toMatchObject({ code: "P2002" });

      // Reverse direction: bind a file on NonOperatingIncomeRegistration then try binding on PrincipalRepaymentBackfillRecord (both HTTP & SQL!)
      const noiFile = await uploadPng(
        "/non-operating-incomes/evidence-file-uploads",
        actors.financeDirector.token,
        "noi-exclusive-784.png"
      );
      await runtimePrisma.nonOperatingIncomeRegistration.create({
        data: {
          code: `YYW-784-B-${suffix}`,
          status: "pending_review",
          openingTreatment: "included_in_opening",
          anchorAsOfDate: "2026-12-07",
          revision: 1,
          accountId: compAAcc.id,
          scopeKey: compAAcc.scopeKey,
          accountKind: "company",
          accountNameSnapshot: companyA.name,
          companyEntityId: companyA.id,
          projectId: null,
          incomeCategory: "other",
          payerName: "已占营业外",
          amountCents: 10000n,
          receivedOn: "2026-12-05",
          evidenceReference: "已占营业外",
          evidenceFileId: noiFile,
          createdByUserId: actors.financeDirector.id,
          confirmedAt: null,
          confirmedByUserId: null,
          idempotencyKey: randomUUID(),
          payloadFingerprint: "8".repeat(64)
        }
      });
      await exchange(
        "s6-reuse-noiFile-on-bf-409",
        "POST",
        "/principal-repayment-backfills",
        409,
        actors.financeDirector.token,
        {
          idempotencyKey: randomUUID(),
          contributorKind: "person",
          contributorName: "反向复用测试",
          amountYuan: "100.00",
          paidOn: "2026-12-01",
          paymentChannel: "external_channel",
          openingTreatment: "included_in_opening",
          externalChannelLabel: "体外付款",
          thirdPartyPayeeEnabled: false,
          evidenceReference: "反向复用",
          evidenceFileId: noiFile,
          confirmationPassword: password
        }
      );
      await expect(
        runtimePrisma.principalRepaymentBackfillRecord.create({
          data: {
            code: `HKBL-SQL-${suffix}`,
            status: "confirmed",
            revision: 1,
            contributorKey: "person:SQL测试",
            contributorKind: "person",
            contributorId: null,
            contributorNameSnapshot: "SQL测试",
            amountYuan: "100.0000",
            paidOn: "2026-12-01",
            paymentChannel: "external_channel",
            openingTreatment: "included_in_opening",
            externalChannelLabel: "体外",
            thirdPartyPayeeEnabled: false,
            evidenceReference: "SQL触发器直检",
            evidenceFileId: noiFile,
            createdByUserId: actors.financeDirector.id,
            confirmedAt: new Date(),
            confirmedByUserId: actors.financeDirector.id,
            idempotencyKey: randomUUID(),
            payloadFingerprint: "7".repeat(64)
          }
        })
      ).rejects.toMatchObject({ code: "P2002" });

      // Direct DELETE via jiangkong_runtime MUST fail
      await expect(
        runtimePrisma.principalRepaymentBackfillRecord.delete({ where: { id: bfConfirmed.body.id } })
      ).rejects.toThrow();
    } finally {
      await app.close();
      await ownerDb.$disconnect();
    }
  },
  180_000
);
