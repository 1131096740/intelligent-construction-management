import "reflect-metadata";

import { NestFactory } from "@nestjs/core";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import { randomBytes, randomUUID } from "node:crypto";
import { AppModule } from "../app.module";
import { apiJsonReplacer } from "../api-json-replacer";
import { JwtTokenService } from "../auth/jwt-token.service";
import { createApiValidationPipe } from "../validation/api-validation";
import { PrismaService } from "./prisma.service";

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+8k8AAAAASUVORK5CYII=",
  "base64"
);

const shouldRun = process.env.ISSUE780_PG16_RUN === "1";
const testFn = shouldRun ? it : it.skip;

interface LegacySeedIds {
  userId: string;
  projectId: string;
  remittanceFactId: string;
}

testFn(
  "Issue #780 real PG16 (non-superuser jiangkong_runtime) 3-state linkage, OPS-09 scenarios 1-5, cross-correction, and DB trigger invariants",
  async () => {
    const ownerUrl = process.env.ISSUE780_OWNER_URL;
    const legacySeedRaw = process.env.ISSUE780_LEGACY_SEED_JSON;
    if (!ownerUrl) throw new Error("Missing ISSUE780_OWNER_URL");
    if (!legacySeedRaw) throw new Error("Missing ISSUE780_LEGACY_SEED_JSON");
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
      const jwtTokens = app.get(JwtTokenService);
      const suffix = randomBytes(3).toString("hex");
      const password = `Issue780Pass!${suffix}`;
      const wrongPassword = `Wrong780Pass!${suffix}`;
      const passwordHash = await hash(password, 10);

      // 1. Verify runtime role is strictly non-superuser & Migration #395 backfill + routine hardening
      const [identity] = await runtimePrisma.$queryRaw<
        Array<{ actor: string; superuser: boolean }>
      >`
        SELECT current_user::text AS actor, rolsuper AS superuser
        FROM pg_roles WHERE rolname = current_user
      `;
      expect(identity).toEqual({ actor: "jiangkong_runtime", superuser: false });

      const backfilled = await ownerDb.projectUpstreamFundFact.findUniqueOrThrow({
        where: { id: legacy.remittanceFactId }
      });
      expect(backfilled.fundOpeningTreatment).toBe("included_in_opening");
      expect(backfilled.fundRegistrationId).toBeNull();
      expect(backfilled.fundSourceBatchId).toBeNull();

      // Append-only trigger must remain enabled after #395 backfill
      await expect(
        ownerDb.projectUpstreamFundFact.update({
          where: { id: legacy.remittanceFactId },
          data: { description: "tamper-after-395" }
        })
      ).rejects.toThrow("confirmed upstream fund facts are append-only");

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
            'guard_project_upstream_fund_fact_update',
            'jg_guard_upward_remittance_3state_date',
            'jg_upward_remittance_fund_predecessor',
            'jg_upward_remittance_receipt_check',
            'jg_upward_remittance_correction_check',
            'jg_upward_remittance_reversal_check'
          )
        ORDER BY p.proname ASC
      `;
      expect(fnSecurity).toHaveLength(6);
      for (const fn of fnSecurity) {
        expect(fn.prosecdef).toBe(false);
        expect(fn.proconfig).toEqual(["search_path=pg_catalog, public, pg_temp"]);
        expect(fn.pub_exec).toBe(false);
      }

      // 2. Seed actors, project, affiliate, two receiving companies (A & B), settlements, invoices
      const ensurePosition = (key: string, name: string) =>
        ownerDb.position.upsert({ where: { key }, update: {}, create: { key, name } });
      const posMap = {
        finance_staff: await ensurePosition("finance_staff", "出纳"),
        finance_director: await ensurePosition("finance_director", "财务主管"),
        finance_accountant: await ensurePosition("finance_accountant", "会计"),
        comprehensive_director: await ensurePosition("comprehensive_director", "综合部主管"),
        contract_director: await ensurePosition("contract_director", "合同主管"),
        budget_staff: await ensurePosition("budget_staff", "预算员")
      };
      let phoneSeq = 7800001;
      const makeActor = async (name: string, roles: Array<keyof typeof posMap>) => {
        phoneSeq += 1;
        const user = await ownerDb.user.create({
          data: {
            name,
            phone: `1890${String(phoneSeq).slice(0, 7)}`,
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
        financeStaff: await makeActor("出纳780", ["finance_staff"]),
        financeDirector: await makeActor("财务主管780", ["finance_director"]),
        financeAccountant: await makeActor("会计只读780", ["finance_accountant"]),
        compDirector: await makeActor("综合部主管780", ["comprehensive_director"]),
        setupStaff: await makeActor("合同预算初始化780", ["contract_director", "budget_staff"])
      };

      const call = async (
        label: string,
        method: "GET" | "POST",
        urlPath: string,
        expectedStatuses: number | number[],
        token: string,
        body?: unknown
      ) => {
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
          throw new Error(`[${label}] ${method} ${urlPath} expected ${allowed.join("/")}, got ${res.status}: ${text}`);
        }
        return {
          status: res.status,
          body: json as {
            id: string;
            code?: string;
            accountId?: string;
            approvalInstanceId?: string;
            fundOpeningTreatment?: string;
            fundRegistrationId: string;
            fundSourceBatchId: string;
            replacementFactId: string;
            originalFactId?: string;
            crossedCorrection?: boolean;
            [key: string]: unknown;
          }
        };
      };

      for (const signer of [actors.financeStaff, actors.financeDirector]) {
        const sigForm = new FormData();
        sigForm.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), "sig.png");
        await call(`sig-${signer.name}`, "POST", "/me/signature/canvas", 201, signer.token, sigForm);
      }

      const project = await ownerDb.project.create({
        data: {
          code: `XM-780-${suffix}`,
          name: `780对上收款测试项目-${suffix}`,
          isActive: true
        }
      });

      const party = await ownerDb.businessParty.create({
        data: {
          name: "挂靠七八零建工集团",
          normalizedName: `挂靠七八零建工集团-${suffix}`,
          unifiedSocialCreditCode: `91350000780${suffix}`.slice(0, 18),
          createdByUserId: actors.setupStaff.id
        }
      });
      const partyVersion = await ownerDb.businessPartyVersion.create({
        data: {
          businessPartyId: party.id,
          versionNo: 1,
          snapshot: { name: party.name },
          createdByUserId: actors.setupStaff.id
        }
      });
      const assignment = await ownerDb.projectAffiliateAssignment.create({
        data: {
          projectId: project.id,
          businessPartyId: party.id,
          businessPartyVersionId: partyVersion.id,
          affiliateNameSnapshot: party.name,
          affiliateCreditCodeSnapshot: party.unifiedSocialCreditCode,
          effectiveFrom: new Date("2026-07-01T00:00:00.000Z"),
          changeReason: "780验收分配",
          assignedByUserId: actors.setupStaff.id
        }
      });

      const companyA = await ownerDb.companyEntity.create({
        data: {
          name: "我方收款甲公司",
          unifiedSocialCreditCode: `91350100A780${suffix}`.slice(0, 18),
          registeredAddress: "厦门",
          dataStatus: "complete",
          currentVersionNo: 1,
          isActive: true
        }
      });
      const companyB = await ownerDb.companyEntity.create({
        data: {
          name: "我方收款乙公司",
          unifiedSocialCreditCode: `91350100B780${suffix}`.slice(0, 18),
          registeredAddress: "福州",
          dataStatus: "complete",
          currentVersionNo: 1,
          isActive: true
        }
      });
      const companyRecords: Array<{ id: string; name: string; verId: string; creditCode: string }> = [];
      for (const co of [companyA, companyB]) {
        const ver = await ownerDb.companyEntityVersion.create({
          data: {
            companyEntityId: co.id,
            versionNo: 1,
            name: co.name,
            unifiedSocialCreditCode: co.unifiedSocialCreditCode!,
            registeredAddress: "厦门",
            isActive: true,
            action: "create",
            actorUserId: actors.setupStaff.id,
            actorRoleKey: "contract_director"
          }
        });
        await ownerDb.projectParticipatingCompany.create({
          data: {
            projectId: project.id,
            companyEntityId: co.id,
            companyEntityVersionId: ver.id,
            companyNameSnapshot: co.name,
            companyCreditCodeSnapshot: co.unifiedSocialCreditCode!,
            effectiveFrom: new Date("2026-07-01T00:00:00.000Z"),
            changeReason: "780参建我方公司",
            addedByUserId: actors.setupStaff.id
          }
        });
        companyRecords.push({
          id: co.id,
          name: co.name,
          verId: ver.id,
          creditCode: co.unifiedSocialCreditCode!
        });
      }
      await ownerDb.project.update({
        where: { id: project.id },
        data: {
          operatingLedgerEffectiveDate: new Date("2026-07-01T00:00:00.000Z")
        }
      });

      const seedSigFile = await ownerDb.fileObject.create({
        data: {
          bucket: "private-local",
          objectKey: `tests/780-seed-sig-${randomUUID()}.png`,
          originalName: "seed-sig.png",
          mimeType: "image/png",
          sizeBytes: 100,
          uploadedByUserId: actors.setupStaff.id,
          contentSha256: "c".repeat(64),
          storageStatus: "active"
        }
      });
      const seedSigVer = await ownerDb.handwrittenSignatureVersion.create({
        data: {
          userId: actors.setupStaff.id,
          fileId: seedSigFile.id,
          contentSha256: "c".repeat(64),
          source: "canvas"
        }
      });
      const seedDocFile = async (tag: string) =>
        (
          await ownerDb.fileObject.create({
            data: {
              bucket: "private-local",
              objectKey: `tests/780-${tag}-${randomUUID()}.pdf`,
              originalName: `${tag}.pdf`,
              mimeType: "application/pdf",
              sizeBytes: 100,
              uploadedByUserId: actors.setupStaff.id,
              contentSha256: "d".repeat(64),
              storageStatus: "active"
            }
          })
        ).id;

      const buildLineageForCompany = async (co: { id: string; name: string; verId: string; creditCode: string }, tag: string) => {
        const contract = await ownerDb.projectAffiliateCompanyContract.create({
          data: {
            projectId: project.id,
            companyEntityId: co.id,
            companyEntityVersionId: co.verId,
            companyEntityNameSnapshot: co.name,
            companyEntityCreditCodeSnapshot: co.creditCode,
            contractReference: `UP-780-${tag}`,
            contractName: `对上合同-${tag}`,
            signedAt: new Date("2026-07-05T00:00:00.000Z"),
            rightsObligationsSummary: "780对上测试",
            amountNature: "fixed",
            amountCents: 1_000_000n,
            affiliateAssignmentId: assignment.id,
            affiliateBusinessPartyVersionId: partyVersion.id,
            affiliateNameSnapshot: party.name,
            fileId: await seedDocFile(`contract-${tag}`),
            documentVersion: 1,
            fileContentSha256Snapshot: "d".repeat(64),
            idempotencyKey: randomUUID(),
            requestFingerprint: "e".repeat(64),
            recordedByUserId: actors.setupStaff.id,
            recordedByRoleKey: "contract_director",
            status: "confirmed",
            confirmedByUserId: actors.setupStaff.id,
            confirmedAt: new Date("2026-07-06T00:00:00.000Z"),
            confirmationActionId: randomUUID(),
            confirmationSignatureVersionId: seedSigVer.id,
            confirmationSignatureFileId: seedSigFile.id,
            confirmationSignatureSha256: "c".repeat(64)
          }
        });
        const settlementId = randomUUID();
        const settlement = await ownerDb.projectAffiliateSettlementFact.create({
          data: {
            id: settlementId,
            ledgerId: settlementId,
            projectId: project.id,
            contractLedgerId: contract.id,
            affiliateCompanyContractId: contract.id,
            entryKind: "original",
            effectDirection: "increase",
            settledAt: new Date("2026-07-20T00:00:00.000Z"),
            periodLabel: `对上结算-${tag}`,
            counterpartyName: co.name,
            amountCents: 500_000n,
            basisType: "oral",
            affiliateAssignmentId: assignment.id,
            affiliateBusinessPartyVersionId: partyVersion.id,
            affiliateNameSnapshot: party.name,
            idempotencyKey: randomUUID(),
            requestFingerprint: "f".repeat(64),
            recordedByUserId: actors.setupStaff.id,
            recordedByRoleKey: "budget_staff",
            status: "confirmed",
            confirmedByUserId: actors.setupStaff.id,
            confirmedAt: new Date("2026-07-21T00:00:00.000Z"),
            confirmationActionId: randomUUID(),
            confirmationSignatureVersionId: seedSigVer.id,
            confirmationSignatureFileId: seedSigFile.id,
            confirmationSignatureSha256: "c".repeat(64)
          }
        });
        const invoice = await ownerDb.invoiceRecord.create({
          data: {
            projectId: project.id,
            identityKey: randomUUID(),
            invoiceType: "vat_general",
            invoiceCode: "123456789012",
            invoiceNumber: `780${randomUUID().slice(0, 6)}`,
            issueDate: new Date("2026-07-25T00:00:00.000Z"),
            sellerName: co.name,
            buyerName: party.name,
            totalAmountCents: 500_000n,
            allocatableAmountCents: 500_000n,
            fileId: await seedDocFile(`invoice-${tag}`),
            uploadedByUserId: actors.setupStaff.id,
            sourceBusinessType: "project_upstream_fund_fact",
            sourceBusinessId: settlement.id
          }
        });
        return { company: co, contract, settlement, invoice };
      };

      const lineageA = await buildLineageForCompany(companyRecords[0]!, "A");
      const lineageB = await buildLineageForCompany(companyRecords[1]!, "B");

      const makeRemittancePayload = (
        lineage: typeof lineageA,
        overrides: Record<string, unknown> = {}
      ) => ({
        factType: "affiliate_remittance_to_company",
        basisType: "written",
        evidenceReference: `建行回单 ${randomUUID().slice(0, 8)}`,
        confirmedReceipt: true,
        confirmationPassword: password,
        occurredAt: "2026-08-15",
        amountCents: "10000",
        counterpartyName: lineage.company.name,
        companyEntityId: lineage.company.id,
        affiliateCompanyContractId: lineage.contract.id,
        affiliateSettlementFactId: lineage.settlement.id,
        invoiceRecordId: lineage.invoice.id,
        idempotencyKey: randomUUID(),
        ...overrides
      });

      // 3. Test context endpoint & missing-opening 409 FUND_ACCOUNT_OPENING_REQUIRED
      await call(
        "comp-dir-blocked-context",
        "GET",
        `/fund-accounts/upward-remittance/company-context?companyEntityId=${companyA.id}&occurredAt=2026-08-15`,
        403,
        actors.compDirector.token
      );
      const ctxMissing = await call(
        "ctx-missing-opening",
        "GET",
        `/fund-accounts/upward-remittance/company-context?companyEntityId=${companyA.id}&occurredAt=2026-08-15`,
        200,
        actors.financeStaff.token
      );
      expect(ctxMissing.body).toMatchObject({
        hasOpening: false,
        canRegisterPostOpening: false,
        canRegisterHistorical: false,
        allowedTreatments: []
      });

      const missingOpenRes = await call(
        "record-missing-opening",
        "POST",
        `/projects/${project.id}/upstream-fund-facts`,
        409,
        actors.financeStaff.token,
        makeRemittancePayload(lineageA)
      );
      expect(missingOpenRes.body.code).toBe("FUND_ACCOUNT_OPENING_REQUIRED");

      // Open Company A at 2026-08-10 (balance 1000.00) and Company B at 2026-08-10 (balance 500.00)
      const openA = await call("open-company-A", "POST", "/fund-accounts/openings", 201, actors.financeStaff.token, {
        scopeKey: `company:${companyA.id}`,
        balanceYuan: "1000",
        asOfDate: "2026-08-10",
        evidenceReference: "甲公司期初对账单",
        reconciliationNote: "甲公司期初",
        reason: "780验收期初",
        idempotencyKey: randomUUID(),
        sources: [{ amountYuan: "1000", sourceStatus: "known", sourceName: "甲公司自有", projectStatus: "company_daily" }]
      });
      const openB = await call("open-company-B", "POST", "/fund-accounts/openings", 201, actors.financeStaff.token, {
        scopeKey: `company:${companyB.id}`,
        balanceYuan: "500",
        asOfDate: "2026-08-10",
        evidenceReference: "乙公司期初对账单",
        reconciliationNote: "乙公司期初",
        reason: "780验收期初",
        idempotencyKey: randomUUID(),
        sources: [{ amountYuan: "500", sourceStatus: "known", sourceName: "乙公司自有", projectStatus: "company_daily" }]
      });
      const accAId = openA.body.accountId ?? (await ownerDb.registeredFundAccount.findUniqueOrThrow({ where: { scopeKey: `company:${companyA.id}` } })).id;
      const accBId = openB.body.accountId ?? (await ownerDb.registeredFundAccount.findUniqueOrThrow({ where: { scopeKey: `company:${companyB.id}` } })).id;

      // 4. Context permissions & 3-state assertions
      const ctxAcc = await call(
        "ctx-accountant-readonly",
        "GET",
        `/fund-accounts/upward-remittance/company-context?companyEntityId=${companyA.id}&occurredAt=2026-08-15`,
        200,
        actors.financeAccountant.token
      );
      expect(ctxAcc.body).toMatchObject({
        hasOpening: true,
        canRegisterPostOpening: false,
        canRegisterHistorical: false,
        allowedTreatments: []
      });

      const ctxStaffBefore = await call(
        "ctx-staff-before-asof",
        "GET",
        `/fund-accounts/upward-remittance/company-context?companyEntityId=${companyA.id}&occurredAt=2026-08-05`,
        200,
        actors.financeStaff.token
      );
      expect(ctxStaffBefore.body).toMatchObject({
        hasOpening: true,
        asOfDate: "2026-08-10",
        canRegisterPostOpening: false,
        canRegisterHistorical: false
      });

      const ctxDirBefore = await call(
        "ctx-dir-before-asof",
        "GET",
        `/fund-accounts/upward-remittance/company-context?companyEntityId=${companyA.id}&occurredAt=2026-08-05`,
        200,
        actors.financeDirector.token
      );
      expect(ctxDirBefore.body).toMatchObject({
        canRegisterPostOpening: false,
        canRegisterHistorical: true,
        recommendedTreatment: "included_in_opening"
      });

      // 5. Role closures & input closures
      await call("acct-record-blocked", "POST", `/projects/${project.id}/upstream-fund-facts`, 403, actors.financeAccountant.token, makeRemittancePayload(lineageA));
      await call("comp-record-blocked", "POST", `/projects/${project.id}/upstream-fund-facts`, 403, actors.compDirector.token, makeRemittancePayload(lineageA));
      await call("oral-blocked", "POST", `/projects/${project.id}/upstream-fund-facts`, 400, actors.financeStaff.token, makeRemittancePayload(lineageA, { basisType: "oral" }));
      await call("pending-confirm-blocked", "POST", `/projects/${project.id}/upstream-fund-facts`, 400, actors.financeStaff.token, makeRemittancePayload(lineageA, { confirmedReceipt: false }));
      await call("wrong-password-blocked", "POST", `/projects/${project.id}/upstream-fund-facts`, 400, actors.financeStaff.token, makeRemittancePayload(lineageA, { confirmationPassword: wrongPassword }));
      await call("staff-historical-blocked", "POST", `/projects/${project.id}/upstream-fund-facts`, 403, actors.financeStaff.token, makeRemittancePayload(lineageA, { occurredAt: "2026-08-05", fundOpeningTreatment: "included_in_opening" }));

      // 6. post_opening_add (finance_staff, NO evidenceFileId, NO bankObservationReference!) -> 100.00 on Company A (1000 -> 1100)
      const recPost = await call(
        "staff-post-opening-add",
        "POST",
        `/projects/${project.id}/upstream-fund-facts`,
        201,
        actors.financeStaff.token,
        makeRemittancePayload(lineageA, {
          amountCents: "10000",
          occurredAt: "2026-08-15",
          evidenceReference: "回单 A-001（无银行流水关联、无附件）"
        })
      );
      expect(recPost.body).toMatchObject({
        status: "confirmed",
        fundOpeningTreatment: "post_opening_add",
        fundAnchorAsOfDate: "2026-08-10",
        fundAccountId: accAId
      });
      expect(recPost.body.fundRegistrationId).toBeTruthy();
      expect(recPost.body.fundSourceBatchId).toBeTruthy();

      const regPost = await ownerDb.fundAccountBalanceRegistration.findUniqueOrThrow({
        where: { id: recPost.body.fundRegistrationId },
        include: { sources: true }
      });
      expect(regPost.kind).toBe("upward_remittance_receipt");
      expect(regPost.balanceYuan?.toFixed(4)).toBe("1100.0000");
      const createdBatch = regPost.sources.find((s) => s.id === recPost.body.fundSourceBatchId);
      expect(createdBatch).toMatchObject({
        sourceStatus: "known",
        sourceName: `施工企业工程款 · ${party.name}`,
        projectStatus: "project",
        projectId: project.id
      });
      expect(createdBatch?.amountYuan.toFixed(4)).toBe("100.0000");

      // 7. Negative DB 3-state date trigger test
      await expect(
        ownerDb.$executeRaw`
          INSERT INTO "ProjectUpstreamFundFact" (
            "id", "projectId", "factType", "entryKind", "effectDirection",
            "occurredAt", "amountCents", "counterpartyName", "basisType",
            "companyEntityId", "affiliateCompanyContractId", "affiliateSettlementFactId", "invoiceRecordId",
            "affiliateAssignmentId", "affiliateBusinessPartyVersionId", "affiliateNameSnapshot",
            "idempotencyKey", "requestFingerprint", "recordedByUserId", "recordedByRoleKey",
            "status", "confirmedByUserId", "confirmedAt", "confirmationActionId",
            "confirmationSignatureVersionId", "confirmationSignatureFileId", "confirmationSignatureSha256",
            "evidenceReference", "fundOpeningTreatment", "fundAnchorAsOfDate", "fundAccountId", "fundRegistrationId", "fundSourceBatchId", "updatedAt"
          ) VALUES (
            ${randomUUID()}, ${project.id}, 'affiliate_remittance_to_company', 'original', 'increase',
            '2026-08-05T00:00:00Z', 1000, ${companyA.name}, 'written',
            ${companyA.id}, ${lineageA.contract.id}, ${lineageA.settlement.id}, ${lineageA.invoice.id},
            ${assignment.id}, ${partyVersion.id}, ${party.name},
            ${randomUUID()}, ${"f".repeat(64)}, ${actors.financeDirector.id}, 'finance_director',
            'confirmed', ${actors.financeDirector.id}, now(), ${randomUUID()},
            ${seedSigVer.id}, ${seedSigFile.id}, ${"c".repeat(64)},
            'tamper', 'post_opening_add', '2026-08-10', ${accAId}, ${recPost.body.fundRegistrationId}, ${recPost.body.fundSourceBatchId}, now()
          )
        `
      ).rejects.toThrow("upward remittance post_opening_add occurred date cannot precede fund anchor asOfDate");

      // 8. Scenario 2a (same company amount UP 100 -> 150) & 2b (anti-chained-deduction DOWN 150 -> 120)
      const corr1Req = await call(
        "corr1-request-up",
        "POST",
        `/projects/${project.id}/construction-payment-corrections`,
        201,
        actors.financeStaff.token,
        {
          sourceType: "affiliate_remittance_to_company",
          originalFactId: recPost.body.id,
          correctionReason: "回单补正金额至150元",
          idempotencyKey: randomUUID(),
          amountCents: "15000"
        }
      );
      await call(
        "corr1-confirm-staff-blocked",
        "POST",
        `/projects/${project.id}/construction-payment-corrections/affiliate_remittance_to_company/${recPost.body.id}/confirmation`,
        403,
        actors.financeStaff.token,
        { confirmationPassword: password, confirmationActionId: randomUUID() }
      );
      await call(
        "corr1-confirm-up",
        "POST",
        `/projects/${project.id}/construction-payment-corrections/affiliate_remittance_to_company/${recPost.body.id}/confirmation`,
        201,
        actors.financeDirector.token,
        { confirmationPassword: password, confirmationActionId: randomUUID() }
      );

      const regAfterCorr1 = await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { accountId: accAId, status: "confirmed" },
        orderBy: { version: "desc" },
        include: { sources: true }
      });
      expect(regAfterCorr1.kind).toBe("upward_remittance_correction");
      expect(regAfterCorr1.balanceYuan?.toFixed(4)).toBe("1150.0000"); // 1100 + 50
      const corr1Fact = await ownerDb.projectUpstreamFundFact.findUniqueOrThrow({ where: { id: corr1Req.body.replacementFactId } });
      expect(corr1Fact.fundRegistrationId).toBe(regAfterCorr1.id);
      expect(regAfterCorr1.sources.find((s) => s.id === corr1Fact.fundSourceBatchId)?.amountYuan.toFixed(4)).toBe("150.0000");

      // Anti-chained-deduction test: target ROOT recPost.body.id again, reducing 150 -> 120 (-30 net)
      const corr2Req = await call(
        "corr2-request-down-chained",
        "POST",
        `/projects/${project.id}/construction-payment-corrections`,
        201,
        actors.financeStaff.token,
        {
          sourceType: "affiliate_remittance_to_company",
          originalFactId: recPost.body.id,
          correctionReason: "链式二次核对调整至120元",
          idempotencyKey: randomUUID(),
          amountCents: "12000"
        }
      );
      expect(corr2Req.body.originalFactId).toBe(corr1Fact.id);
      await call(
        "corr2-confirm-down-chained",
        "POST",
        `/projects/${project.id}/construction-payment-corrections/affiliate_remittance_to_company/${recPost.body.id}/confirmation`,
        201,
        actors.financeDirector.token,
        { confirmationPassword: password, confirmationActionId: randomUUID() }
      );
      const regAfterCorr2 = await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { accountId: accAId, status: "confirmed" },
        orderBy: { version: "desc" },
        include: { sources: true }
      });
      expect(regAfterCorr2.balanceYuan?.toFixed(4)).toBe("1120.0000"); // 1150 - 30 = 1120 (never double-debited 100!)
      const corr2Fact = await ownerDb.projectUpstreamFundFact.findUniqueOrThrow({ where: { id: corr2Req.body.replacementFactId } });
      expect(regAfterCorr2.sources.find((s) => s.id === corr2Fact.fundSourceBatchId)?.amountYuan.toFixed(4)).toBe("120.0000");

      // 9. Scenario 4 (switch Company A -> Company B, dual-lock accountId ASC): A drops -120 (1120 -> 1000), B gains +120 (500 -> 620)
      const corr4Req = await call(
        "corr4-request-switch-company",
        "POST",
        `/projects/${project.id}/construction-payment-corrections`,
        201,
        actors.financeStaff.token,
        {
          sourceType: "affiliate_remittance_to_company",
          originalFactId: corr2Fact.id,
          correctionReason: "更正收款公司由甲改乙",
          idempotencyKey: randomUUID(),
          counterpartyName: companyB.name,
          companyEntityId: companyB.id,
          affiliateCompanyContractId: lineageB.contract.id,
          affiliateSettlementFactId: lineageB.settlement.id,
          invoiceRecordId: lineageB.invoice.id,
          occurredAt: "2026-08-18",
          amountCents: "12000"
        }
      );
      await call(
        "corr4-confirm-switch-company",
        "POST",
        `/projects/${project.id}/construction-payment-corrections/affiliate_remittance_to_company/${corr2Fact.id}/confirmation`,
        201,
        actors.financeDirector.token,
        { confirmationPassword: password, confirmationActionId: randomUUID() }
      );
      const latestA = await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { accountId: accAId, status: "confirmed" },
        orderBy: { version: "desc" }
      });
      const latestB = await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { accountId: accBId, status: "confirmed" },
        orderBy: { version: "desc" },
        include: { sources: true }
      });
      expect(latestA.kind).toBe("upward_remittance_reversal");
      expect(latestA.balanceYuan?.toFixed(4)).toBe("1000.0000");
      expect(latestB.kind).toBe("upward_remittance_receipt");
      expect(latestB.balanceYuan?.toFixed(4)).toBe("620.0000");
      const corr4Fact = await ownerDb.projectUpstreamFundFact.findUniqueOrThrow({ where: { id: corr4Req.body.replacementFactId } });
      expect(latestB.sources.find((s) => s.id === corr4Fact.fundSourceBatchId)?.amountYuan.toFixed(4)).toBe("120.0000");

      // 10. Scenario 3 (B post_opening_add date moved before asOfDate -> included_in_opening): B drops 620 -> 500
      const corr3Req = await call(
        "corr3-request-move-before-asof",
        "POST",
        `/projects/${project.id}/construction-payment-corrections`,
        201,
        actors.financeDirector.token,
        {
          sourceType: "affiliate_remittance_to_company",
          originalFactId: corr4Fact.id,
          correctionReason: "实际收款日期在期初基准日之前",
          idempotencyKey: randomUUID(),
          occurredAt: "2026-08-05"
        }
      );
      await call(
        "corr3-confirm-move-before-asof",
        "POST",
        `/projects/${project.id}/construction-payment-corrections/affiliate_remittance_to_company/${corr4Fact.id}/confirmation`,
        201,
        actors.financeDirector.token,
        { confirmationPassword: password, selfReviewReason: "自查日期纠正", confirmationActionId: randomUUID() }
      );
      const latestBAfter3 = await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { accountId: accBId, status: "confirmed" },
        orderBy: { version: "desc" }
      });
      expect(latestBAfter3.kind).toBe("upward_remittance_reversal");
      expect(latestBAfter3.balanceYuan?.toFixed(4)).toBe("500.0000");
      const corr3Fact = await ownerDb.projectUpstreamFundFact.findUniqueOrThrow({ where: { id: corr3Req.body.replacementFactId } });
      expect(corr3Fact.fundOpeningTreatment).toBe("included_in_opening");
      expect(corr3Fact.fundRegistrationId).toBeNull();

      // 11. Scenario 5 (included_in_opening -> moved after asOfDate -> post_opening_add) & Scenario 1 (included -> included)
      const histOriginal = await call(
        "director-historical-included",
        "POST",
        `/projects/${project.id}/upstream-fund-facts`,
        201,
        actors.financeDirector.token,
        makeRemittancePayload(lineageA, {
          occurredAt: "2026-08-03",
          amountCents: "8000",
          fundOpeningTreatment: "included_in_opening",
          evidenceReference: "历史回单 H-001"
        })
      );
      expect(histOriginal.body.fundOpeningTreatment).toBe("included_in_opening");
      expect(histOriginal.body.fundRegistrationId).toBeNull();

      // Scenario 1: stays included_in_opening
      const sc1Req = await call(
        "sc1-request",
        "POST",
        `/projects/${project.id}/construction-payment-corrections`,
        201,
        actors.financeDirector.token,
        {
          sourceType: "affiliate_remittance_to_company",
          originalFactId: histOriginal.body.id,
          correctionReason: "历史已含期初改金额",
          idempotencyKey: randomUUID(),
          occurredAt: "2026-08-04",
          amountCents: "9000"
        }
      );
      await call(
        "sc1-confirm",
        "POST",
        `/projects/${project.id}/construction-payment-corrections/affiliate_remittance_to_company/${histOriginal.body.id}/confirmation`,
        201,
        actors.financeDirector.token,
        { confirmationPassword: password, selfReviewReason: "历史更正确认", confirmationActionId: randomUUID() }
      );
      const latestAAfter1 = await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { accountId: accAId, status: "confirmed" },
        orderBy: { version: "desc" }
      });
      expect(latestAAfter1.balanceYuan?.toFixed(4)).toBe("1000.0000");

      // Scenario 5: move historical fact to 2026-08-20 (> 2026-08-10 asOfDate) -> becomes post_opening_add (+90.00 -> 1090.00)
      const sc5Req = await call(
        "sc5-request",
        "POST",
        `/projects/${project.id}/construction-payment-corrections`,
        201,
        actors.financeDirector.token,
        {
          sourceType: "affiliate_remittance_to_company",
          originalFactId: sc1Req.body.replacementFactId,
          correctionReason: "日期误填纠正至核对日后",
          idempotencyKey: randomUUID(),
          occurredAt: "2026-08-20"
        }
      );
      await call(
        "sc5-confirm",
        "POST",
        `/projects/${project.id}/construction-payment-corrections/affiliate_remittance_to_company/${sc1Req.body.replacementFactId}/confirmation`,
        201,
        actors.financeDirector.token,
        { confirmationPassword: password, selfReviewReason: "确认转入核对后实收", confirmationActionId: randomUUID() }
      );
      const latestAAfter5 = await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { accountId: accAId, status: "confirmed" },
        orderBy: { version: "desc" }
      });
      expect(latestAAfter5.kind).toBe("upward_remittance_receipt");
      expect(latestAAfter5.balanceYuan?.toFixed(4)).toBe("1090.0000");

      // 12. Cross-correction hard block + explicit finance_director skipFundBalanceOnCrossCorrection guard
      const latestASources = await ownerDb.fundAccountSourceBatch.findMany({
        where: { registrationId: latestAAfter5.id },
        orderBy: { lineNo: "asc" }
      });
      const corrRoundReq = await call(
        "seed-real-correction-request",
        "POST",
        "/fund-accounts/corrections",
        201,
        actors.financeStaff.token,
        {
          scopeKey: `company:${companyA.id}`,
          previousRegistrationId: latestAAfter5.id,
          balanceYuan: "1200",
          asOfDate: "2026-08-10",
          evidenceReference: "人工盘点余额核对更正",
          reconciliationNote: "盘点调整",
          reason: "模拟跨余额核对更正",
          idempotencyKey: randomUUID(),
          coveredExecutionIds: [],
          sources: latestASources.map((s) => ({
            previousSourceBatchId: s.id,
            amountYuan: s.lineNo === 1 ? s.amountYuan.plus(110).toFixed(4) : s.amountYuan.toFixed(4),
            sourceStatus: s.sourceStatus,
            sourceName: s.sourceName,
            projectStatus: s.projectStatus,
            projectId: s.projectId
          }))
        }
      );
      await call(
        "seed-real-correction-confirm",
        "POST",
        `/fund-accounts/registrations/${corrRoundReq.body.id}/confirm`,
        201,
        actors.financeDirector.token,
        {
          idempotencyKey: randomUUID(),
          expectedApprovalInstanceId: corrRoundReq.body.approvalInstanceId,
          reviewNote: "核实人工盘点余额为1200元",
          confirmationPassword: password
        }
      );
      const corrRoundReg = await ownerDb.fundAccountBalanceRegistration.findUniqueOrThrow({
        where: { id: corrRoundReq.body.id }
      });

      const sc5Fact = await ownerDb.projectUpstreamFundFact.findUniqueOrThrow({ where: { id: sc5Req.body.replacementFactId } });
      const crossReq = await call(
        "cross-corr-request",
        "POST",
        `/projects/${project.id}/construction-payment-corrections`,
        201,
        actors.financeStaff.token,
        {
          sourceType: "affiliate_remittance_to_company",
          originalFactId: sc5Fact.id,
          correctionReason: "跨余额更正后调整业务台账至95元",
          idempotencyKey: randomUUID(),
          amountCents: "9500"
        }
      );
      expect(crossReq.body.crossedCorrection).toBe(true);

      // Without explicit skip -> 409 CROSS_CORRECTION_CONFIRMATION_REQUIRED
      const blockedConfirm = await call(
        "cross-corr-blocked-without-skip",
        "POST",
        `/projects/${project.id}/construction-payment-corrections/affiliate_remittance_to_company/${sc5Fact.id}/confirmation`,
        409,
        actors.financeDirector.token,
        { confirmationPassword: password, confirmationActionId: randomUUID() }
      );
      expect(blockedConfirm.body.code).toBe("CROSS_CORRECTION_CONFIRMATION_REQUIRED");

      // With explicit skipFundBalanceOnCrossCorrection + reason -> succeeds preserving account balance 1200.00
      await call(
        "cross-corr-confirmed-with-skip",
        "POST",
        `/projects/${project.id}/construction-payment-corrections/affiliate_remittance_to_company/${sc5Fact.id}/confirmation`,
        201,
        actors.financeDirector.token,
        {
          confirmationPassword: password,
          confirmationActionId: randomUUID(),
          skipFundBalanceOnCrossCorrection: true,
          fundBalanceSkippedReason: "已核实1200元盘点余额含差额，仅修订项目对上台账"
        }
      );
      const afterCrossReg = await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { accountId: accAId, status: "confirmed" },
        orderBy: { version: "desc" }
      });
      expect(afterCrossReg.id).toBe(corrRoundReg.id);
      expect(afterCrossReg.balanceYuan?.toFixed(4)).toBe("1200.0000");
      const crossFact1 = await ownerDb.projectUpstreamFundFact.findUniqueOrThrow({
        where: { id: crossReq.body.replacementFactId }
      });
      expect(crossFact1.fundBalanceSkippedReason).toBe("已核实1200元盘点余额含差额，仅修订项目对上台账");

      // 12b. Chained same-company correction after skip (requested by comprehensive_director per Spec D8 ④)
      const cross2Req = await call(
        "cross2-comp-director-request",
        "POST",
        `/projects/${project.id}/construction-payment-corrections`,
        201,
        actors.compDirector.token,
        {
          sourceType: "affiliate_remittance_to_company",
          originalFactId: crossFact1.id,
          correctionReason: "综合部主管发起跨更正链式二次金额调整至110元",
          idempotencyKey: randomUUID(),
          amountCents: "11000"
        }
      );
      expect(cross2Req.body.crossedCorrection).toBe(true);
      await call(
        "cross2-comp-director-confirm-blocked",
        "POST",
        `/projects/${project.id}/construction-payment-corrections/affiliate_remittance_to_company/${crossFact1.id}/confirmation`,
        403,
        actors.compDirector.token,
        { confirmationPassword: password, confirmationActionId: randomUUID() }
      );
      const cross2NoSkip = await call(
        "cross2-blocked-without-skip",
        "POST",
        `/projects/${project.id}/construction-payment-corrections/affiliate_remittance_to_company/${crossFact1.id}/confirmation`,
        409,
        actors.financeDirector.token,
        { confirmationPassword: password, confirmationActionId: randomUUID() }
      );
      expect(cross2NoSkip.body.code).toBe("CROSS_CORRECTION_CONFIRMATION_REQUIRED");
      await call(
        "cross2-confirmed-with-skip",
        "POST",
        `/projects/${project.id}/construction-payment-corrections/affiliate_remittance_to_company/${crossFact1.id}/confirmation`,
        201,
        actors.financeDirector.token,
        {
          confirmationPassword: password,
          confirmationActionId: randomUUID(),
          skipFundBalanceOnCrossCorrection: true,
          fundBalanceSkippedReason: "链式二次跳过，维持1200元盘点余额"
        }
      );
      const crossFact2 = await ownerDb.projectUpstreamFundFact.findUniqueOrThrow({
        where: { id: cross2Req.body.replacementFactId }
      });
      expect(crossFact2.status).toBe("confirmed");
      expect(crossFact2.amountCents).toBe(11000n);
      expect(crossFact2.fundBalanceSkippedReason).toBe("链式二次跳过，维持1200元盘点余额");

      // 12c. Standalone reversal targeting a skipped correction must block without skip and COMMIT cleanly with skip
      const standaloneRevNoSkip = await call(
        "skipped-standalone-reversal-blocked",
        "POST",
        `/projects/${project.id}/upstream-fund-facts`,
        409,
        actors.financeDirector.token,
        makeRemittancePayload(lineageA, {
          entryKind: "reversal",
          adjustsFactId: crossFact2.id,
          effectDirection: "decrease",
          amountCents: "11000",
          occurredAt: "2026-08-20",
          evidenceReference: "误触发无跳过红冲"
        })
      );
      expect(standaloneRevNoSkip.body.code).toBe("CROSS_CORRECTION_CONFIRMATION_REQUIRED");

      const skippedStandaloneRev = await call(
        "skipped-standalone-reversal-ok",
        "POST",
        `/projects/${project.id}/upstream-fund-facts`,
        201,
        actors.financeDirector.token,
        makeRemittancePayload(lineageA, {
          entryKind: "reversal",
          adjustsFactId: crossFact2.id,
          effectDirection: "decrease",
          amountCents: "11000",
          occurredAt: "2026-08-20",
          evidenceReference: "链式跳过后单独整笔红冲",
          skipFundBalanceOnCrossCorrection: true,
          fundBalanceSkippedReason: "已含入盘点余额，单独作废项目台账"
        })
      );
      // Verify actually committed in PG (not a phantom uncommitted 201)
      const persistedSkippedRev = await ownerDb.projectUpstreamFundFact.findUniqueOrThrow({
        where: { id: skippedStandaloneRev.body.id }
      });
      expect(persistedSkippedRev.status).toBe("confirmed");
      expect(persistedSkippedRev.fundBalanceSkippedReason).toBe("已含入盘点余额，单独作废项目台账");

      // 12d. Chained cross-company correction (A -> B) after a skipped same-company correction
      const freshA = await call(
        "fresh-a-before-cross-switch",
        "POST",
        `/projects/${project.id}/upstream-fund-facts`,
        201,
        actors.financeStaff.token,
        makeRemittancePayload(lineageA, {
          amountCents: "3000",
          occurredAt: "2026-08-21",
          evidenceReference: "回单 A-003"
        })
      );
      const regA1230 = await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { accountId: accAId, status: "confirmed" },
        orderBy: { version: "desc" },
        include: { sources: { orderBy: { lineNo: "asc" } } }
      });
      expect(regA1230.balanceYuan?.toFixed(4)).toBe("1230.0000");

      const corrA2Req = await call(
        "seed-second-correction-request",
        "POST",
        "/fund-accounts/corrections",
        201,
        actors.financeStaff.token,
        {
          scopeKey: `company:${companyA.id}`,
          previousRegistrationId: regA1230.id,
          balanceYuan: "1250",
          asOfDate: "2026-08-10",
          evidenceReference: "二次盘点对账单",
          reconciliationNote: "二次盘点",
          reason: "触发A账户二次跨correction",
          idempotencyKey: randomUUID(),
          coveredExecutionIds: [],
          sources: regA1230.sources.map((s) => ({
            previousSourceBatchId: s.id,
            amountYuan: s.lineNo === 1 ? s.amountYuan.plus(20).toFixed(4) : s.amountYuan.toFixed(4),
            sourceStatus: s.sourceStatus,
            sourceName: s.sourceName,
            projectStatus: s.projectStatus,
            projectId: s.projectId
          }))
        }
      );
      await call(
        "seed-second-correction-confirm",
        "POST",
        `/fund-accounts/registrations/${corrA2Req.body.id}/confirm`,
        201,
        actors.financeDirector.token,
        {
          idempotencyKey: randomUUID(),
          expectedApprovalInstanceId: corrA2Req.body.approvalInstanceId,
          reviewNote: "核实二次盘点1250元",
          confirmationPassword: password
        }
      );

      const skipSameA = await call(
        "skip-same-a-request",
        "POST",
        `/projects/${project.id}/construction-payment-corrections`,
        201,
        actors.financeStaff.token,
        {
          sourceType: "affiliate_remittance_to_company",
          originalFactId: freshA.body.id,
          correctionReason: "跨二次盘点改至40元",
          idempotencyKey: randomUUID(),
          amountCents: "4000"
        }
      );
      await call(
        "skip-same-a-confirm",
        "POST",
        `/projects/${project.id}/construction-payment-corrections/affiliate_remittance_to_company/${freshA.body.id}/confirmation`,
        201,
        actors.financeDirector.token,
        {
          confirmationPassword: password,
          confirmationActionId: randomUUID(),
          skipFundBalanceOnCrossCorrection: true,
          fundBalanceSkippedReason: "二次盘点跳过A调整"
        }
      );

      const chainedSwitchAB = await call(
        "chained-switch-ab-request",
        "POST",
        `/projects/${project.id}/construction-payment-corrections`,
        201,
        actors.compDirector.token,
        {
          sourceType: "affiliate_remittance_to_company",
          originalFactId: skipSameA.body.replacementFactId,
          correctionReason: "跳过后链式改收款公司至乙",
          idempotencyKey: randomUUID(),
          counterpartyName: companyB.name,
          companyEntityId: companyB.id,
          affiliateCompanyContractId: lineageB.contract.id,
          affiliateSettlementFactId: lineageB.settlement.id,
          invoiceRecordId: lineageB.invoice.id,
          occurredAt: "2026-08-21",
          amountCents: "4000"
        }
      );
      expect(chainedSwitchAB.body.crossedCorrection).toBe(true);
      const chainedSwitchBlocked = await call(
        "chained-switch-ab-no-skip",
        "POST",
        `/projects/${project.id}/construction-payment-corrections/affiliate_remittance_to_company/${skipSameA.body.replacementFactId}/confirmation`,
        409,
        actors.financeDirector.token,
        { confirmationPassword: password, confirmationActionId: randomUUID() }
      );
      expect(chainedSwitchBlocked.body.code).toBe("CROSS_CORRECTION_CONFIRMATION_REQUIRED");

      await call(
        "chained-switch-ab-confirm",
        "POST",
        `/projects/${project.id}/construction-payment-corrections/affiliate_remittance_to_company/${skipSameA.body.replacementFactId}/confirmation`,
        201,
        actors.financeDirector.token,
        {
          confirmationPassword: password,
          confirmationActionId: randomUUID(),
          skipFundBalanceOnCrossCorrection: true,
          fundBalanceSkippedReason: "A账户已盘点跳过回退，B账户正常补记实收40元"
        }
      );
      const latestAAfterSwitch = await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { accountId: accAId, status: "confirmed" },
        orderBy: { version: "desc" }
      });
      const latestBAfterSwitch = await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { accountId: accBId, status: "confirmed" },
        orderBy: { version: "desc" }
      });
      expect(latestAAfterSwitch.balanceYuan?.toFixed(4)).toBe("1250.0000");
      expect(latestBAfterSwitch.balanceYuan?.toFixed(4)).toBe("540.0000");
      const persistedSwitchedB = await ownerDb.projectUpstreamFundFact.findUniqueOrThrow({
        where: { id: chainedSwitchAB.body.replacementFactId }
      });
      expect(persistedSwitchedB.status).toBe("confirmed");
      expect(persistedSwitchedB.fundAccountId).toBe(accBId);
      expect(persistedSwitchedB.fundRegistrationId).toBe(latestBAfterSwitch.id);

      // 13. Standalone reversal on Company B (create fresh 50.00 receipt -> standalone reversal debits 50.00 -> blocks follow-up correction)
      const standaloneOrig = await call(
        "standalone-orig-receipt",
        "POST",
        `/projects/${project.id}/upstream-fund-facts`,
        201,
        actors.financeStaff.token,
        makeRemittancePayload(lineageB, {
          amountCents: "5000",
          occurredAt: "2026-08-22",
          evidenceReference: "回单 B-002"
        })
      );
      const latestB590 = await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { accountId: accBId, status: "confirmed" },
        orderBy: { version: "desc" }
      });
      expect(latestB590.balanceYuan?.toFixed(4)).toBe("590.0000");

      // Finance staff CANNOT do standalone reversal; finance director CAN
      await call(
        "standalone-reversal-staff-blocked",
        "POST",
        `/projects/${project.id}/upstream-fund-facts`,
        403,
        actors.financeStaff.token,
        makeRemittancePayload(lineageB, {
          entryKind: "reversal",
          adjustsFactId: standaloneOrig.body.id,
          effectDirection: "decrease",
          amountCents: "5000",
          occurredAt: "2026-08-22",
          evidenceReference: "误记红冲"
        })
      );
      const standaloneRev = await call(
        "standalone-reversal-director-ok",
        "POST",
        `/projects/${project.id}/upstream-fund-facts`,
        201,
        actors.financeDirector.token,
        makeRemittancePayload(lineageB, {
          entryKind: "reversal",
          adjustsFactId: standaloneOrig.body.id,
          effectDirection: "decrease",
          amountCents: "5000",
          occurredAt: "2026-08-22",
          evidenceReference: "整笔红冲 B-002"
        })
      );
      expect(standaloneRev.body.fundRegistrationId).toBeTruthy();
      const latestBAfterStandalone = await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { accountId: accBId, status: "confirmed" },
        orderBy: { version: "desc" }
      });
      expect(latestBAfterStandalone.kind).toBe("upward_remittance_reversal");
      expect(latestBAfterStandalone.balanceYuan?.toFixed(4)).toBe("540.0000");

      // Re-correcting a standalone reversed fact must fail cleanly (never double-debit!)
      await call(
        "reversed-fact-cannot-correct",
        "POST",
        `/projects/${project.id}/construction-payment-corrections`,
        409,
        actors.financeDirector.token,
        {
          sourceType: "affiliate_remittance_to_company",
          originalFactId: standaloneOrig.body.id,
          correctionReason: "重复红冲防御",
          idempotencyKey: randomUUID(),
          amountCents: "3000"
        }
      );

      // 14. Issue #2 regression: finance_staff strictly 403 on all construction-enterprise-deductions routes & correction
      await call(
        "staff-blocked-deduction-cap",
        "GET",
        `/projects/${project.id}/construction-enterprise-deductions/capability`,
        403,
        actors.financeStaff.token
      );
      await call(
        "staff-blocked-deduction-list",
        "GET",
        `/projects/${project.id}/construction-enterprise-deductions`,
        403,
        actors.financeStaff.token
      );
      await call(
        "staff-blocked-deduction-post",
        "POST",
        `/projects/${project.id}/construction-enterprise-deductions`,
        403,
        actors.financeStaff.token,
        {
          feeName: "越权扣费",
          amountCents: "1000",
          occurredAt: "2026-08-22",
          idempotencyKey: randomUUID()
        }
      );
      await call(
        "comp-dir-deduction-ok",
        "POST",
        `/projects/${project.id}/construction-enterprise-deductions`,
        201,
        actors.compDirector.token,
        {
          feeName: "综合部扣费测试",
          amountCents: "1000",
          occurredAt: "2026-08-22",
          idempotencyKey: randomUUID()
        }
      );
      await call(
        "staff-blocked-deduction-correction",
        "POST",
        `/projects/${project.id}/construction-payment-corrections`,
        403,
        actors.financeStaff.token,
        {
          sourceType: "affiliate_deduction",
          originalFactId: randomUUID(),
          correctionReason: "越权更正扣费",
          idempotencyKey: randomUUID(),
          amountCents: "500"
        }
      );

      // 15. Optional settlement & invoice regression on real PG16:
      // (a) No settlement + no invoice advance/progress remittance succeeds & increases company balance + source batch
      const noSettleNoInvPayload = {
        ...makeRemittancePayload(lineageB, {
          amountCents: "3000",
          occurredAt: "2026-08-23",
          evidenceReference: "无结算无发票预收 B-003"
        })
      } as Record<string, unknown>;
      delete noSettleNoInvPayload.affiliateSettlementFactId;
      delete noSettleNoInvPayload.invoiceRecordId;
      const noSettleNoInvRes = await call(
        "no-settlement-no-invoice-remittance-ok",
        "POST",
        `/projects/${project.id}/upstream-fund-facts`,
        201,
        actors.financeStaff.token,
        noSettleNoInvPayload
      );
      expect(noSettleNoInvRes.body.fundRegistrationId).toBeTruthy();
      expect(noSettleNoInvRes.body.fundSourceBatchId).toBeTruthy();
      const storedNoSettleNoInv = await ownerDb.projectUpstreamFundFact.findUniqueOrThrow({
        where: { id: noSettleNoInvRes.body.id }
      });
      expect(storedNoSettleNoInv.affiliateSettlementFactId).toBeNull();
      expect(storedNoSettleNoInv.invoiceRecordId).toBeNull();
      const latestBAfterNoSettle = await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { accountId: accBId, status: "confirmed" },
        orderBy: { version: "desc" }
      });
      expect(latestBAfterNoSettle.kind).toBe("upward_remittance_receipt");
      expect(latestBAfterNoSettle.balanceYuan?.toFixed(4)).toBe("570.0000");

      // (b) Passing wrong invoice or wrong settlement is still strictly rejected (400)
      await call(
        "wrong-invoice-still-blocked",
        "POST",
        `/projects/${project.id}/upstream-fund-facts`,
        400,
        actors.financeStaff.token,
        makeRemittancePayload(lineageB, {
          amountCents: "1000",
          occurredAt: "2026-08-23",
          invoiceRecordId: lineageA.invoice.id,
          evidenceReference: "错误发票拦截测试"
        })
      );
      await call(
        "wrong-settlement-still-blocked",
        "POST",
        `/projects/${project.id}/upstream-fund-facts`,
        400,
        actors.financeStaff.token,
        makeRemittancePayload(lineageB, {
          amountCents: "1000",
          occurredAt: "2026-08-23",
          affiliateSettlementFactId: lineageA.settlement.id,
          evidenceReference: "错误结算拦截测试"
        })
      );

      // (c) Correction can explicitly clear settlement & invoice with null (not inheriting old values)
      const withBothOrig = await call(
        "with-both-orig-for-null-clear",
        "POST",
        `/projects/${project.id}/upstream-fund-facts`,
        201,
        actors.financeStaff.token,
        makeRemittancePayload(lineageB, {
          amountCents: "2000",
          occurredAt: "2026-08-24",
          evidenceReference: "原带结算发票 B-004"
        })
      );
      const nullClearReq = await call(
        "null-clear-correction-req",
        "POST",
        `/projects/${project.id}/construction-payment-corrections`,
        201,
        actors.financeDirector.token,
        {
          sourceType: "affiliate_remittance_to_company",
          originalFactId: withBothOrig.body.id,
          correctionReason: "改按无结算无发票入账",
          idempotencyKey: randomUUID(),
          companyEntityId: companyB.id,
          affiliateCompanyContractId: lineageB.contract.id,
          affiliateSettlementFactId: null,
          invoiceRecordId: null,
          amountCents: "2000",
          occurredAt: "2026-08-24",
          evidenceReference: "更正清空结算发票 B-004"
        }
      );
      await call(
        "null-clear-correction-confirm",
        "POST",
        `/projects/${project.id}/construction-payment-corrections/affiliate_remittance_to_company/${withBothOrig.body.id}/confirmation`,
        201,
        actors.financeDirector.token,
        {
          confirmationPassword: password,
          confirmationActionId: randomUUID(),
          selfReviewReason: "财务主管核实清空结算与发票后确认"
        }
      );
      const storedCleared = await ownerDb.projectUpstreamFundFact.findUniqueOrThrow({
        where: { id: nullClearReq.body.replacementFactId }
      });
      expect(storedCleared.affiliateSettlementFactId).toBeNull();
      expect(storedCleared.invoiceRecordId).toBeNull();
      const latestBAfterClear = await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { accountId: accBId, status: "confirmed" },
        orderBy: { version: "desc" }
      });
      expect(latestBAfterClear.balanceYuan?.toFixed(4)).toBe("590.0000");
    } finally {
      await app.close();
      await ownerDb.$disconnect();
    }
  },
  180_000
);
