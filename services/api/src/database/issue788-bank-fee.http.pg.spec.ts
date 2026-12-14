import "reflect-metadata";

import { NestFactory } from "@nestjs/core";
import { chinaDateOnly } from "@jiangkong/shared-domain";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import { randomBytes, randomUUID } from "node:crypto";
import { AppModule } from "../app.module";
import { apiJsonReplacer } from "../api-json-replacer";
import { JwtTokenService } from "../auth/jwt-token.service";
import { BANK_FEE_CORRECTION_BLOCKED_MESSAGE } from "../fund-account/bank-fee-validation";
import { BankFeeService } from "../fund-account/bank-fee.service";
import { createApiValidationPipe } from "../validation/api-validation";
import { PrismaService } from "./prisma.service";

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+8k8AAAAASUVORK5CYII=",
  "base64"
);

const shouldRun = process.env.ISSUE788_PG16_RUN === "1";
const testFn = shouldRun ? it : it.skip;

testFn(
  "Issue #788 real PG16 (non-superuser jiangkong_runtime) T1 acceptance: BankFee 5-state lifecycle, priority deduction, direct post_opening_deduct, password-confirmed reversal, cross-correction block, attached hooks, and 7-table jg_efb_* guard",
  async () => {
    const ownerUrl = process.env.ISSUE788_OWNER_URL;
    if (!ownerUrl) throw new Error("Missing ISSUE788_OWNER_URL");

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
      const jwtTokens = app.get(JwtTokenService);
      const bankFeeService = app.get(BankFeeService);
      const suffix = randomBytes(3).toString("hex");
      const password = `Issue788Pass!${suffix}`;
      const wrongPassword = `Wrong788Pass!${suffix}`;
      const passwordHash = await hash(password, 10);
      const todayChina = chinaDateOnly(new Date());

      // -----------------------------------------------------------------------
      // 1. PG16 runtime privilege, routine hardening, & sealed FileObject checks
      // -----------------------------------------------------------------------
      const [identity] = await runtimePrisma.$queryRaw<
        Array<{ actor: string; superuser: boolean }>
      >`
        SELECT current_user::text AS actor, rolsuper AS superuser
        FROM pg_roles WHERE rolname = current_user
      `;
      expect(identity).toEqual({ actor: "jiangkong_runtime", superuser: false });

      const [privs] = await runtimePrisma.$queryRaw<
        Array<{
          reg_select: boolean;
          reg_insert: boolean;
          reg_update: boolean;
          reg_delete: boolean;
          alloc_delete: boolean;
        }>
      >`
        SELECT
          has_table_privilege(current_user, 'public."BankFeeRegistration"', 'SELECT') AS reg_select,
          has_table_privilege(current_user, 'public."BankFeeRegistration"', 'INSERT') AS reg_insert,
          has_table_privilege(current_user, 'public."BankFeeRegistration"', 'UPDATE') AS reg_update,
          has_table_privilege(current_user, 'public."BankFeeRegistration"', 'DELETE') AS reg_delete,
          has_table_privilege(current_user, 'public."BankFeeSourceAllocation"', 'DELETE') AS alloc_delete
      `;
      expect(privs).toEqual({
        reg_select: true,
        reg_insert: true,
        reg_update: true,
        reg_delete: false,
        alloc_delete: false
      });

      const fnSecurity = await ownerDb.$queryRaw<
        Array<{
          proname: string;
          prosecdef: boolean;
          proconfig: string[] | null;
          pub_exec: boolean;
        }>
      >`
        SELECT p.proname, p.prosecdef, p.proconfig,
               has_function_privilege('public', p.oid, 'EXECUTE') AS pub_exec
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname IN (
            'jg_bank_fee_predecessor',
            'jg_bank_fee_deduct_check',
            'jg_bank_fee_reversal_check',
            'jg_bank_fee_immutable',
            'jg_bank_fee_alloc_immutable',
            'jg_guard_bank_fee_evidence'
          )
        ORDER BY p.proname ASC
      `;
      expect(fnSecurity).toHaveLength(6);
      for (const fn of fnSecurity) {
        expect(fn.proconfig).toEqual(["search_path=pg_catalog, public, pg_temp"]);
        expect(fn.pub_exec).toBe(false);
        if (fn.proname === "jg_guard_bank_fee_evidence") {
          expect(fn.prosecdef).toBe(true);
        } else {
          expect(fn.prosecdef).toBe(false);
        }
      }

      // -----------------------------------------------------------------------
      // 2. Seed actors, companies, accounts (public_cash, compA active, compB active, compInactive)
      // -----------------------------------------------------------------------
      const ensurePosition = (key: string, name: string) =>
        ownerDb.position.upsert({ where: { key }, update: {}, create: { key, name } });
      const posMap = {
        finance_staff: await ensurePosition("finance_staff", "出纳"),
        finance_director: await ensurePosition("finance_director", "财务主管"),
        finance_accountant: await ensurePosition("finance_accountant", "会计"),
        comprehensive_director: await ensurePosition("comprehensive_director", "综合部主管")
      };

      let phoneSeq = 7880001;
      const makeActor = async (name: string, roles: Array<keyof typeof posMap>) => {
        phoneSeq += 1;
        const user = await ownerDb.user.create({
          data: {
            name,
            phone: `1880${String(phoneSeq).slice(0, 7)}`,
            passwordHash,
            mustChangePassword: false,
            isActive: true
          }
        });
        for (const key of roles) {
          await ownerDb.userPosition.create({
            data: { userId: user.id, positionId: posMap[key].id, projectId: null }
          });
        }
        const token = jwtTokens.signAccessToken({
          id: user.id,
          phone: user.phone,
          name: user.name
        });
        return { id: user.id, name, token };
      };

      const actors = {
        cashier: await makeActor("出纳788", ["finance_staff"]),
        director: await makeActor("财务主管788", ["finance_director"]),
        accountant: await makeActor("会计只读788", ["finance_accountant"]),
        compDirector: await makeActor("综合部主管788", ["comprehensive_director"])
      };

      const exchange = async <T = Record<string, unknown>>(
        label: string,
        method: "GET" | "POST",
        urlPath: string,
        expectedStatuses: number | number[],
        token: string,
        body?: unknown
      ): Promise<{ status: number; body: T }> => {
        const multipart = body instanceof FormData;
        const res = await fetch(`${base}${urlPath}`, {
          method,
          signal: AbortSignal.timeout(20_000),
          headers: {
            authorization: `Bearer ${token}`,
            ...(body !== undefined && !multipart ? { "content-type": "application/json" } : {})
          },
          body:
            body === undefined
              ? undefined
              : multipart
                ? body
                : JSON.stringify(body)
        });
        const text = await res.text();
        let json: unknown = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch {
          json = text;
        }
        const allowed = Array.isArray(expectedStatuses) ? expectedStatuses : [expectedStatuses];
        if (!allowed.includes(res.status)) {
          throw new Error(
            `[${label}] ${method} ${urlPath} expected ${allowed.join("/")}, got ${res.status}: ${text}`
          );
        }
        return { status: res.status, body: json as T };
      };

      const uploadPng = async (endpoint: string, token: string, filename: string) => {
        const form = new FormData();
        form.append("idempotencyKey", randomUUID());
        form.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), filename);
        const res = await exchange<{ id: string }>(
          `upload-${filename}`,
          "POST",
          endpoint,
          201,
          token,
          form
        );
        return res.body.id;
      };

      for (const signer of [actors.cashier, actors.director]) {
        const sigForm = new FormData();
        sigForm.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), "sig.png");
        await exchange(`sig-${signer.name}`, "POST", "/me/signature/canvas", 201, signer.token, sigForm);
      }

      const project1 = await ownerDb.project.create({
        data: {
          code: `XM-788-${suffix}`,
          name: `788手续费测试项目-${suffix}`,
          isActive: true
        }
      });
      const compA = await ownerDb.companyEntity.create({
        data: { name: `甲公司788-${suffix}`, isActive: true }
      });
      const compB = await ownerDb.companyEntity.create({
        data: { name: `乙公司788-${suffix}`, isActive: true }
      });
      const compInactive = await ownerDb.companyEntity.create({
        data: { name: `停用公司788-${suffix}`, isActive: false }
      });

      const publicCashAcc = await ownerDb.registeredFundAccount.create({
        data: { scopeKey: "public_cash", kind: "public_cash", writeRevision: 1 }
      });
      const start = new Date("2026-12-01T00:00:00Z");
      await ownerDb.fundAccountBalanceRegistration.create({
        data: {
          accountId: publicCashAcc.id,
          version: 1,
          kind: "opening",
          status: "confirmed",
          balanceYuan: "5000.0000",
          asOfDate: "2026-12-07",
          evidenceReference: "公账期初",
          reconciliationNote: "公账期初",
          reason: "公账期初",
          idempotencyKey: randomUUID(),
          payloadFingerprint: "a".repeat(64),
          createdByUserId: actors.compDirector.id,
          confirmedByUserId: actors.compDirector.id,
          confirmedAt: start,
          sources: {
            create: [
              {
                lineNo: 1,
                amountYuan: "5000.0000",
                sourceStatus: "known",
                sourceName: "公账现金",
                projectStatus: "company_daily",
                projectId: null
              }
            ]
          }
        }
      });

      const compAAcc = await ownerDb.registeredFundAccount.create({
        data: {
          scopeKey: `company:${compA.id}`,
          kind: "company",
          companyEntityId: compA.id,
          writeRevision: 1
        }
      });
      const compAOpening = await ownerDb.fundAccountBalanceRegistration.create({
        data: {
          accountId: compAAcc.id,
          version: 1,
          kind: "opening",
          status: "confirmed",
          balanceYuan: "5500.0000",
          coveredExecutionIds: [],
          asOfDate: "2026-12-07",
          evidenceReference: "甲公司对公户期初",
          reconciliationNote: "期初核对一致",
          reason: "对公户期初",
          idempotencyKey: randomUUID(),
          payloadFingerprint: "b".repeat(64),
          createdByUserId: actors.cashier.id,
          confirmedByUserId: actors.director.id,
          confirmedAt: start,
          sources: {
            create: [
              {
                lineNo: 1,
                amountYuan: "5000.0000",
                sourceStatus: "known",
                sourceName: "项目工程款",
                projectStatus: "project",
                projectId: project1.id
              },
              {
                lineNo: 2,
                amountYuan: "300.0000",
                sourceStatus: "known",
                sourceName: "公司日常经费",
                projectStatus: "company_daily",
                projectId: null
              },
              {
                lineNo: 3,
                amountYuan: "200.0000",
                sourceStatus: "known",
                sourceName: "待分配资金池",
                projectStatus: "pending",
                projectId: null
              }
            ]
          }
        },
        include: { sources: { orderBy: { lineNo: "asc" } } }
      });

      const compBAcc = await ownerDb.registeredFundAccount.create({
        data: {
          scopeKey: `company:${compB.id}`,
          kind: "company",
          companyEntityId: compB.id,
          writeRevision: 1
        }
      });
      const compBOpening = await ownerDb.fundAccountBalanceRegistration.create({
        data: {
          accountId: compBAcc.id,
          version: 1,
          kind: "opening",
          status: "confirmed",
          balanceYuan: "2000.0000",
          coveredExecutionIds: [],
          asOfDate: "2026-12-07",
          evidenceReference: "乙公司期初",
          reconciliationNote: "乙公司期初",
          reason: "乙公司期初",
          idempotencyKey: randomUUID(),
          payloadFingerprint: "c".repeat(64),
          createdByUserId: actors.cashier.id,
          confirmedByUserId: actors.director.id,
          confirmedAt: start,
          sources: {
            create: [
              {
                lineNo: 1,
                amountYuan: "1500.0000",
                sourceStatus: "known",
                sourceName: "项目款B",
                projectStatus: "project",
                projectId: project1.id
              },
              {
                lineNo: 2,
                amountYuan: "500.0000",
                sourceStatus: "known",
                sourceName: "待分配B",
                projectStatus: "pending",
                projectId: null
              }
            ]
          }
        },
        include: { sources: { orderBy: { lineNo: "asc" } } }
      });

      const compInactiveAcc = await ownerDb.registeredFundAccount.create({
        data: {
          scopeKey: `company:${compInactive.id}`,
          kind: "company",
          companyEntityId: compInactive.id,
          writeRevision: 1
        }
      });

      // -----------------------------------------------------------------------
      // 3. options() excludes public_cash & inactive companies; public_cash banned at HTTP + SQL
      // -----------------------------------------------------------------------
      await exchange("options-accountant-403", "GET", "/bank-fees/options", 403, actors.accountant.token);
      await exchange("options-compDir-403", "GET", "/bank-fees/options", 403, actors.compDirector.token);

      const opts = await exchange<{
        accounts: Array<{
          scopeKey: string;
          currentRegistrationId: string | null;
          governance: { directConfirmForPostOpening: boolean };
          sources: Array<{ id: string; projectStatus: string; projectName: string | null }>;
        }>;
      }>("options-cashier-200", "GET", "/bank-fees/options", 200, actors.cashier.token);

      const scopeKeys = opts.body.accounts.map((a) => a.scopeKey);
      expect(scopeKeys).toContain(compAAcc.scopeKey);
      expect(scopeKeys).toContain(compBAcc.scopeKey);
      expect(scopeKeys).not.toContain("public_cash");
      expect(scopeKeys).not.toContain(compInactiveAcc.scopeKey);

      const optCompA = opts.body.accounts.find((a) => a.scopeKey === compAAcc.scopeKey)!;
      expect(optCompA.currentRegistrationId).toBe(compAOpening.id);
      expect(optCompA.governance.directConfirmForPostOpening).toBe(true);
      expect(optCompA.sources.find((s) => s.projectStatus === "project")?.projectName).toBe(project1.name);

      await exchange("forbid-public-cash-400", "POST", "/bank-fees", 400, actors.cashier.token, {
        scopeKey: "public_cash",
        expectedRegistrationId: compAOpening.id,
        openingTreatment: "post_opening_deduct",
        feeCategory: "transfer_fee",
        amountYuan: "15.00",
        occurredOn: todayChina,
        evidenceReference: "拒绝公共现金",
        idempotencyKey: randomUUID()
      });

      await exchange("forbid-inactive-company-409", "POST", "/bank-fees", 409, actors.cashier.token, {
        scopeKey: compInactiveAcc.scopeKey,
        expectedRegistrationId: compAOpening.id,
        openingTreatment: "post_opening_deduct",
        feeCategory: "transfer_fee",
        amountYuan: "15.00",
        occurredOn: todayChina,
        evidenceReference: "拒绝停用公司",
        idempotencyKey: randomUUID()
      });

      await expect(
        runtimePrisma.bankFeeRegistration.create({
          data: {
            code: `SXF-BAD-${suffix}`,
            status: "pending_review",
            revision: 1,
            entryMode: "standalone",
            feeCategory: "transfer_fee",
            accountId: publicCashAcc.id,
            scopeKey: "public_cash",
            companyEntityId: compA.id,
            accountNameSnapshot: "公现",
            openingTreatment: "included_in_opening",
            anchorAsOfDate: "2026-12-07",
            amountCents: 1000n,
            occurredOn: "2026-12-01",
            evidenceReference: "SQL约束拦截公现",
            createdByUserId: actors.cashier.id,
            idempotencyKey: randomUUID(),
            payloadFingerprint: "d".repeat(64)
          }
        })
      ).rejects.toThrow();

      // -----------------------------------------------------------------------
      // 4. D1: Cashier post_opening_deduct direct effectiveness + priority + manual override
      // -----------------------------------------------------------------------
      const fee1Key = randomUUID();
      const fee1Payload = {
        scopeKey: compAAcc.scopeKey,
        expectedRegistrationId: compAOpening.id,
        openingTreatment: "post_opening_deduct",
        feeCategory: "transfer_fee",
        amountYuan: "350.00",
        occurredOn: todayChina,
        evidenceReference: "网银转账手续费及跨行费",
        idempotencyKey: fee1Key
      };

      const fee1Res = await exchange<{
        id: string;
        code: string;
        status: string;
        amountCents: string;
        registrationId: string;
        sourceAllocations: Array<{ sourceBatchId: string; amountYuan: string; projectStatus: string }>;
        availableActions: { canReverse: boolean };
      }>("fee1-cashier-direct", "POST", "/bank-fees", 201, actors.cashier.token, fee1Payload);

      expect(fee1Res.body.status).toBe("confirmed");
      expect(fee1Res.body.amountCents).toBe("35000");
      expect(fee1Res.body.availableActions.canReverse).toBe(false);

      const batchDaily = compAOpening.sources[1]!;
      const batchPending = compAOpening.sources[2]!;
      expect(
        fee1Res.body.sourceAllocations.map((a) => [a.sourceBatchId, a.amountYuan])
      ).toEqual([
        [batchDaily.id, "300.0000"],
        [batchPending.id, "50.0000"]
      ]);

      // Idempotent replay succeeds without modifying balance again
      const fee1Replay = await exchange<{ id: string }>(
        "fee1-replay",
        "POST",
        "/bank-fees",
        201,
        actors.cashier.token,
        fee1Payload
      );
      expect(fee1Replay.body.id).toBe(fee1Res.body.id);

      // Stale expectedRegistrationId rejected with 409
      await exchange("fee1-stale-reg-409", "POST", "/bank-fees", 409, actors.cashier.token, {
        ...fee1Payload,
        idempotencyKey: randomUUID(),
        amountYuan: "10.00"
      });

      const v2Reg = await ownerDb.fundAccountBalanceRegistration.findUniqueOrThrow({
        where: { id: fee1Res.body.registrationId },
        include: { sources: { orderBy: { lineNo: "asc" } } }
      });
      expect(v2Reg.kind).toBe("bank_fee");
      expect(v2Reg.balanceYuan?.toFixed(4)).toBe("5150.0000");
      expect(v2Reg.coveredExecutionIds).toEqual([]);
      expect(v2Reg.sources.map((s) => s.amountYuan.toFixed(4))).toEqual([
        "5000.0000",
        "0.0000",
        "150.0000"
      ]);

      // Manual adjustment deduction (fee2 = 100.00 from batchProj child on v2!)
      const v2ProjBatch = v2Reg.sources[0]!;
      const fee2Res = await exchange<{
        id: string;
        status: string;
        registrationId: string;
      }>("fee2-manual-override", "POST", "/bank-fees", 201, actors.cashier.token, {
        scopeKey: compAAcc.scopeKey,
        expectedRegistrationId: v2Reg.id,
        openingTreatment: "post_opening_deduct",
        feeCategory: "online_banking_fee",
        amountYuan: "100.00",
        occurredOn: todayChina,
        evidenceReference: "网银年费手工指定项目批",
        feeSourceAllocations: [{ sourceBatchId: v2ProjBatch.id, amountYuan: "100.00" }],
        idempotencyKey: randomUUID()
      });
      expect(fee2Res.body.status).toBe("confirmed");

      // Verify accountant read-only access including voucher file download
      const accList = await exchange<{ items: Array<{ id: string }> }>(
        "accountant-list-200",
        "GET",
        `/bank-fees?companyEntityId=${compA.id}`,
        200,
        actors.accountant.token
      );
      expect(accList.body.items.length).toBeGreaterThanOrEqual(2);
      await exchange("accountant-create-403", "POST", "/bank-fees", 403, actors.accountant.token, {
        scopeKey: compAAcc.scopeKey,
        openingTreatment: "included_in_opening",
        feeCategory: "sms_fee",
        amountYuan: "5.00",
        occurredOn: "2026-12-01",
        evidenceReference: "会计禁建",
        idempotencyKey: randomUUID()
      });

      // -----------------------------------------------------------------------
      // 5. Dual-track included_in_opening 5-state workflow + 7-table jg_efb_* guard
      // -----------------------------------------------------------------------
      const feeVoucherFile = await uploadPng(
        "/bank-fees/evidence-file-uploads",
        actors.cashier.token,
        "bank-fee-788.png"
      );

      const histCashier = await exchange<{ id: string; status: string; revision: number }>(
        "hist-cashier-pending",
        "POST",
        "/bank-fees",
        201,
        actors.cashier.token,
        {
          scopeKey: compAAcc.scopeKey,
          openingTreatment: "included_in_opening",
          feeCategory: "sms_fee",
          amountYuan: "20.00",
          occurredOn: "2026-12-05",
          evidenceReference: "核对日前短信费",
          evidenceFileId: feeVoucherFile,
          idempotencyKey: randomUUID()
        }
      );
      expect(histCashier.body.status).toBe("pending_review");

      // 7-table cross-table reuse: file bound on BankFeeRegistration cannot be bound on NonOperatingIncomeRegistration
      await exchange(
        "reuse-bankfee-file-on-noi-409",
        "POST",
        "/non-operating-incomes",
        409,
        actors.director.token,
        {
          scopeKey: compAAcc.scopeKey,
          openingTreatment: "included_in_opening",
          incomeCategory: "interest_and_other",
          payerName: "跨表占证拦截",
          amountYuan: "100.00",
          receivedOn: "2026-12-05",
          evidenceReference: "复用手续费凭证",
          evidenceFileId: feeVoucherFile,
          confirmationPassword: password,
          idempotencyKey: randomUUID()
        }
      );

      // Reverse direction: bind file on NonOperatingIncomeRegistration, reject on BankFeeRegistration (HTTP & SQL)
      const noiFile = await uploadPng(
        "/non-operating-incomes/evidence-file-uploads",
        actors.director.token,
        "noi-788.png"
      );
      await runtimePrisma.nonOperatingIncomeRegistration.create({
        data: {
          code: `YYW-788-${suffix}`,
          status: "pending_review",
          openingTreatment: "included_in_opening",
          anchorAsOfDate: "2026-12-07",
          revision: 1,
          accountId: compAAcc.id,
          scopeKey: compAAcc.scopeKey,
          accountKind: "company",
          accountNameSnapshot: compA.name,
          companyEntityId: compA.id,
          projectId: null,
          incomeCategory: "interest_and_other",
          payerName: "营业外占用",
          amountCents: 10000n,
          receivedOn: "2026-12-05",
          evidenceReference: "营业外占用附件",
          evidenceFileId: noiFile,
          createdByUserId: actors.director.id,
          confirmedAt: null,
          confirmedByUserId: null,
          idempotencyKey: randomUUID(),
          payloadFingerprint: "e".repeat(64)
        }
      });
      await exchange("reuse-noi-file-on-bankfee-409", "POST", "/bank-fees", 409, actors.director.token, {
        scopeKey: compAAcc.scopeKey,
        openingTreatment: "included_in_opening",
        feeCategory: "receipt_fee",
        amountYuan: "10.00",
        occurredOn: "2026-12-05",
        evidenceReference: "试图复用营业外附件",
        evidenceFileId: noiFile,
        confirmationPassword: password,
        idempotencyKey: randomUUID()
      });
      await expect(
        runtimePrisma.bankFeeRegistration.create({
          data: {
            code: `SXF-SQL-REUSE-${suffix}`,
            status: "pending_review",
            revision: 1,
            entryMode: "standalone",
            feeCategory: "receipt_fee",
            accountId: compAAcc.id,
            scopeKey: compAAcc.scopeKey,
            companyEntityId: compA.id,
            accountNameSnapshot: compA.name,
            openingTreatment: "included_in_opening",
            anchorAsOfDate: "2026-12-07",
            amountCents: 1000n,
            occurredOn: "2026-12-05",
            evidenceReference: "SQL触发器拦跨表重用",
            evidenceFileId: noiFile,
            createdByUserId: actors.director.id,
            idempotencyKey: randomUUID(),
            payloadFingerprint: "f".repeat(64)
          }
        })
      ).rejects.toThrow();

      // Accountant can download/view the bank fee voucher ticket cleanly!
      await exchange(
        "accountant-read-file-ticket-201",
        "POST",
        `/files/${feeVoucherFile}/download-ticket`,
        201,
        actors.accountant.token,
        { accessMode: "preview" }
      );

      // Return -> Resubmit (revision 2) -> Confirm
      const returnedRes = await exchange<{ status: string; revision: number }>(
        "hist-return",
        "POST",
        `/bank-fees/${histCashier.body.id}/return`,
        201,
        actors.director.token,
        { expectedRevision: 1, returnReason: "摘要需补充银行回单号" }
      );
      expect(returnedRes.body.status).toBe("returned");

      const resubmittedRes = await exchange<{ status: string; revision: number }>(
        "hist-resubmit",
        "POST",
        `/bank-fees/${histCashier.body.id}/resubmit`,
        201,
        actors.cashier.token,
        {
          expectedRevision: 1,
          scopeKey: compAAcc.scopeKey,
          openingTreatment: "included_in_opening",
          feeCategory: "sms_fee",
          amountYuan: "20.00",
          occurredOn: "2026-12-05",
          evidenceReference: "核对日前短信费-补回单1234",
          evidenceFileId: feeVoucherFile
        }
      );
      expect(resubmittedRes.body.status).toBe("pending_review");
      expect(resubmittedRes.body.revision).toBe(2);

      const confirmedHist = await exchange<{ status: string }>(
        "hist-confirm",
        "POST",
        `/bank-fees/${histCashier.body.id}/confirm`,
        201,
        actors.director.token,
        { expectedRevision: 2, reviewNote: "核对回单一致，确认归档" }
      );
      expect(confirmedHist.body.status).toBe("confirmed");

      // Cancel flow on a returned fee
      const toCancel = await exchange<{ id: string }>(
        "hist-cancel-create",
        "POST",
        "/bank-fees",
        201,
        actors.cashier.token,
        {
          scopeKey: compAAcc.scopeKey,
          openingTreatment: "included_in_opening",
          feeCategory: "other",
          amountYuan: "5.00",
          occurredOn: "2026-12-04",
          evidenceReference: "误录待作废",
          idempotencyKey: randomUUID()
        }
      );
      await exchange(
        "hist-cancel-return",
        "POST",
        `/bank-fees/${toCancel.body.id}/return`,
        201,
        actors.director.token,
        { expectedRevision: 1, returnReason: "重复登记" }
      );
      const cancelled = await exchange<{ status: string }>(
        "hist-cancel-exec",
        "POST",
        `/bank-fees/${toCancel.body.id}/cancel`,
        201,
        actors.cashier.token,
        { expectedRevision: 1, cancelReason: "制单人确认作废放弃" }
      );
      expect(cancelled.body.status).toBe("cancelled");

      // -----------------------------------------------------------------------
      // 6. Password-confirmed reversal restoring descendant batches + cross-correction block
      // -----------------------------------------------------------------------
      // Cashier reversal forbidden (403); director wrong password rejected (403/400/401)
      await exchange(
        "reverse-cashier-403",
        "POST",
        `/bank-fees/${fee1Res.body.id}/reversals`,
        403,
        actors.cashier.token,
        {
          expectedRegistrationId: fee2Res.body.registrationId,
          idempotencyKey: randomUUID(),
          reason: "出纳无权冲销",
          confirmationPassword: password
        }
      );
      await exchange(
        "reverse-wrong-pwd-rejected",
        "POST",
        `/bank-fees/${fee1Res.body.id}/reversals`,
        [400, 401, 403],
        actors.director.token,
        {
          expectedRegistrationId: fee2Res.body.registrationId,
          idempotencyKey: randomUUID(),
          reason: "错误密码测试",
          confirmationPassword: wrongPassword
        }
      );

      // Valid reversal of fee1 AFTER fee2 (descendant batch chain v2 -> v3 -> v4!)
      const rev1 = await exchange<{
        status: string;
        reversalRegistrationId: string;
      }>("reverse-fee1-ok", "POST", `/bank-fees/${fee1Res.body.id}/reversals`, 201, actors.director.token, {
        expectedRegistrationId: fee2Res.body.registrationId,
        idempotencyKey: randomUUID(),
        reason: "银行重扣退款冲销恢复余额",
        confirmationPassword: password
      });
      expect(rev1.body.status).toBe("reversed");

      const v4Reg = await ownerDb.fundAccountBalanceRegistration.findUniqueOrThrow({
        where: { id: rev1.body.reversalRegistrationId },
        include: { sources: { orderBy: { lineNo: "asc" } } }
      });
      expect(v4Reg.kind).toBe("bank_fee_reversal");
      // 5050 + 350 = 5400 (batchProj remains 4900 after fee2, batchDaily back to 300, batchPending back to 200)
      expect(v4Reg.balanceYuan?.toFixed(4)).toBe("5400.0000");
      expect(v4Reg.coveredExecutionIds).toEqual([]);
      expect(v4Reg.sources.map((s) => s.amountYuan.toFixed(4))).toEqual([
        "4900.0000",
        "300.0000",
        "200.0000"
      ]);

      // Confirm a balance correction via real HTTP workflow -> cross-correction blocks fee2 reversal!
      const corrRes = await exchange<{ id: string; approvalInstanceId: string }>(
        "compA-correction-request",
        "POST",
        "/fund-accounts/corrections",
        201,
        actors.cashier.token,
        {
          idempotencyKey: randomUUID(),
          scopeKey: compAAcc.scopeKey,
          previousRegistrationId: v4Reg.id,
          asOfDate: todayChina,
          balanceYuan: "5400.0000",
          evidenceReference: "月度人工核对更正",
          reconciliationNote: "核对一致",
          reason: "验证跨更正拦截手续费冲销",
          sources: v4Reg.sources.map((s) => ({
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
        `/fund-accounts/registrations/${corrRes.body.id}/confirm`,
        201,
        actors.director.token,
        {
          idempotencyKey: randomUUID(),
          expectedApprovalInstanceId: corrRes.body.approvalInstanceId,
          reviewNote: "核对一致确认",
          confirmationPassword: password
        }
      );
      const corrReg = await runtimePrisma.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { accountId: compAAcc.id, status: "confirmed" },
        orderBy: { version: "desc" }
      });

      const fee2DetailAfterCorr = await exchange<{
        availableActions: { canReverse: boolean; reverseBlockedReason: string | null };
      }>("fee2-detail-cross-corr", "GET", `/bank-fees/${fee2Res.body.id}`, 200, actors.director.token);
      expect(fee2DetailAfterCorr.body.availableActions.canReverse).toBe(false);
      expect(fee2DetailAfterCorr.body.availableActions.reverseBlockedReason).toBe(
        BANK_FEE_CORRECTION_BLOCKED_MESSAGE
      );

      await exchange(
        "fee2-reverse-blocked-409",
        "POST",
        `/bank-fees/${fee2Res.body.id}/reversals`,
        409,
        actors.director.token,
        {
          expectedRegistrationId: corrReg.id,
          idempotencyKey: randomUUID(),
          reason: "应被跨更正阻止",
          confirmationPassword: password
        }
      );

      // -----------------------------------------------------------------------
      // 7. Batch 2 attached_to_payment hooks inside PG16 transaction
      // -----------------------------------------------------------------------
      const zeroHook = await runtimePrisma.$transaction((tx) =>
        bankFeeService.recordAttachedInTransaction(tx, {
          actorId: actors.cashier.id,
          accountId: compBAcc.id,
          sourceBusinessType: "contract_payment_execution",
          sourceBusinessId: "exec-zero-hook",
          bankFeeCents: 0n,
          occurredOn: todayChina,
          idempotencyKey: randomUUID()
        })
      );
      expect(zeroHook).toBeNull();

      const attachedRecorded = await runtimePrisma.$transaction((tx) =>
        bankFeeService.recordAttachedInTransaction(tx, {
          actorId: actors.cashier.id,
          accountId: compBAcc.id,
          expectedRegistrationId: compBOpening.id,
          sourceBusinessType: "contract_payment_execution",
          sourceBusinessId: "exec-b-att-1",
          sourceBusinessCodeSnapshot: "FK-788-001",
          bankFeeCents: 60000n, // 600 yuan: 500 pending + 100 preferred project batch!
          openingTreatment: "post_opening_deduct",
          feeCategory: "transfer_fee",
          occurredOn: todayChina,
          preferredSourceBatchIds: [compBOpening.sources[0]!.id],
          idempotencyKey: randomUUID()
        })
      );
      expect(attachedRecorded).not.toBeNull();
      expect(attachedRecorded!.entryMode).toBe("attached_to_payment");
      expect(attachedRecorded!.status).toBe("confirmed");
      expect(attachedRecorded!.sourceAllocations).toHaveLength(2);

      const compBAfterAttach = await ownerDb.fundAccountBalanceRegistration.findUniqueOrThrow({
        where: { id: attachedRecorded!.registrationId! },
        include: { sources: { orderBy: { lineNo: "asc" } } }
      });
      expect(compBAfterAttach.balanceYuan?.toFixed(4)).toBe("1400.0000");
      expect(compBAfterAttach.coveredExecutionIds).toEqual([]);

      const attachedReversed = await runtimePrisma.$transaction((tx) =>
        bankFeeService.reverseAttachedInTransaction(tx, {
          actorId: actors.director.id,
          sourceBusinessType: "contract_payment_execution",
          sourceBusinessId: "exec-b-att-1",
          expectedRegistrationId: compBAfterAttach.id,
          reason: "随原付款冲销一并回补手续费",
          idempotencyKey: randomUUID()
        })
      );
      expect(attachedReversed?.status).toBe("reversed");
      const compBAfterReverse = await ownerDb.fundAccountBalanceRegistration.findUniqueOrThrow({
        where: { id: attachedReversed!.reversalRegistrationId! }
      });
      expect(compBAfterReverse.balanceYuan?.toFixed(4)).toBe("2000.0000");
      expect(compBAfterReverse.coveredExecutionIds).toEqual([]);

      // Direct DELETE via jiangkong_runtime MUST fail
      await expect(
        runtimePrisma.bankFeeRegistration.delete({ where: { id: fee1Res.body.id } })
      ).rejects.toThrow();

      // -----------------------------------------------------------------------
      // 8. Summary endpoint excludes reversed & cancelled, honors filters
      // -----------------------------------------------------------------------
      const sumAll = await exchange<{
        totalConfirmedCount: number;
        totalConfirmedAmountCents: string;
        confirmedPostOpeningAmountCents: string;
        confirmedIncludedInOpeningAmountCents: string;
      }>("summary-compA-all", "GET", `/bank-fees/summary?companyEntityId=${compA.id}`, 200, actors.accountant.token);
      // Confirmed on compA: fee2 (10000 cents post_opening) + histCashier (2000 cents included_in_opening) = 12000 cents
      expect(sumAll.body.totalConfirmedCount).toBe(2);
      expect(sumAll.body.totalConfirmedAmountCents).toBe("12000");
      expect(sumAll.body.confirmedPostOpeningAmountCents).toBe("10000");
      expect(sumAll.body.confirmedIncludedInOpeningAmountCents).toBe("2000");

      const sumPostOnly = await exchange<{
        totalConfirmedCount: number;
        totalConfirmedAmountCents: string;
      }>(
        "summary-compA-post-only",
        "GET",
        `/bank-fees/summary?companyEntityId=${compA.id}&includeIncludedInOpening=false`,
        200,
        actors.accountant.token
      );
      expect(sumPostOnly.body.totalConfirmedCount).toBe(1);
      expect(sumPostOnly.body.totalConfirmedAmountCents).toBe("10000");
    } finally {
      await app.close();
      await ownerDb.$disconnect();
    }
  },
  180_000
);
