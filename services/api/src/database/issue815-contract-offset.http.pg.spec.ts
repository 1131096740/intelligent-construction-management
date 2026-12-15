import "reflect-metadata";

import { NestFactory } from "@nestjs/core";
import { chinaDateOnly } from "@jiangkong/shared-domain";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import { randomBytes, randomUUID } from "node:crypto";
import { AppModule } from "../app.module";
import { apiJsonReplacer } from "../api-json-replacer";
import { JwtTokenService } from "../auth/jwt-token.service";
import { availableRegisteredBalance } from "../payment/registered-payment-funding";
import { ProjectOperatingProfileService } from "../project/project-operating-profile.service";
import { ProjectService } from "../project/project.service";
import { createApiValidationPipe } from "../validation/api-validation";
import { PrismaService } from "./prisma.service";

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+8k8AAAAASUVORK5CYII=",
  "base64"
);

const shouldRun = process.env.ISSUE815_CONTRACT_OFFSET_PG16_RUN === "1";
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
  "Issue #815 real PG16 (non-superuser jiangkong_runtime, migrations 1..400 + task16/task27) T1 acceptance: contract payment outbound-loan offset options (D11), same-party mixed offset + bank fee, 0-cash full offset, cross-company inter-entity debt, public-cash no-debt, over-offset guard, cross-party cashier 403 / director password confirmation, and financial correction reversal linkage",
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
      method: "GET" | "POST",
      path: string,
      body?: unknown
    ): Promise<{ status: number; body: Record<string, unknown> }> => {
      const res = await fetch(`${base}${path}`, {
        method,
        signal: AbortSignal.timeout(25_000),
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

    const expectStatus = (
      label: string,
      res: { status: number; body: Record<string, unknown> },
      expected: number
    ) => {
      if (res.status !== expected) {
        throw new Error(
          `[${label}] expected HTTP ${expected}, got ${res.status}: ${JSON.stringify(res.body)}`
        );
      }
    };

    try {
      const runtimePrisma = app.get(PrismaService);
      const jwtTokens = app.get(JwtTokenService);
      const projectService = app.get(ProjectService);
      const profileService = app.get(ProjectOperatingProfileService);

      const suffix = randomBytes(3).toString("hex");
      const password = `Issue815Pass!${suffix}`;
      const passwordHash = await hash(password, 10);
      const todayChina = chinaDateOnly(new Date());
      const openingDate = shiftChinaDate(todayChina, -5);
      const loan1Date = shiftChinaDate(todayChina, -12);
      const loan2Date = shiftChinaDate(todayChina, -11);
      const loan3Date = shiftChinaDate(todayChina, -10);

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
      // 2. Seed positions, actors, companies, project, fund accounts & contract
      // -----------------------------------------------------------------------
      const ensurePosition = (key: string, name: string) =>
        ownerDb.position.upsert({ where: { key }, update: {}, create: { key, name } });
      const posMap = {
        finance_staff: await ensurePosition("finance_staff", "出纳"),
        finance_director: await ensurePosition("finance_director", "财务主管"),
        finance_accountant: await ensurePosition("finance_accountant", "会计"),
        comprehensive_director: await ensurePosition("comprehensive_director", "综合部主管"),
        chairman: await ensurePosition("chairman", "董事长"),
        employee: await ensurePosition("employee", "员工")
      };

      let phoneSeq = 8150001;
      const makeActor = async (name: string, globalRoles: Array<keyof typeof posMap>) => {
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
        return { id: user.id, name, token };
      };

      const cashier = await makeActor("出纳815", ["finance_staff"]);
      const finDirector = await makeActor("财务主管815", ["finance_director"]);
      const compDirector = await makeActor("综合部主管815", ["comprehensive_director"]);
      const accountant = await makeActor("会计只读815", ["finance_accountant"]);
      const projectOnlyCashier = await makeActor("项目出纳815", ["employee"]);

      const project1 = await ownerDb.project.create({
        data: {
          code: `XM-815-${suffix}`,
          name: `815合同抵扣项目-${suffix}`,
          isActive: true
        }
      });

      const compA = await ownerDb.companyEntity.create({
        data: {
          name: `甲公司815-${suffix}`,
          unifiedSocialCreditCode: `91440300MA815A${suffix.slice(0, 4).toUpperCase()}`,
          dataStatus: "complete",
          isActive: true
        }
      });
      await ownerDb.companyEntityVersion.create({
        data: {
          companyEntityId: compA.id,
          versionNo: 1,
          name: compA.name,
          unifiedSocialCreditCode: compA.unifiedSocialCreditCode!,
          isActive: true,
          action: "create",
          actorUserId: finDirector.id
        }
      });
      await ownerDb.companyEntity.update({
        where: { id: compA.id },
        data: { currentVersionNo: 1 }
      });

      const compB = await ownerDb.companyEntity.create({
        data: {
          name: `乙公司815-${suffix}`,
          unifiedSocialCreditCode: `91440300MA815B${suffix.slice(0, 4).toUpperCase()}`,
          dataStatus: "complete",
          isActive: true
        }
      });
      const compBVersion = await ownerDb.companyEntityVersion.create({
        data: {
          companyEntityId: compB.id,
          versionNo: 1,
          name: compB.name,
          unifiedSocialCreditCode: compB.unifiedSocialCreditCode!,
          isActive: true,
          action: "create",
          actorUserId: finDirector.id
        }
      });
      await ownerDb.companyEntity.update({
        where: { id: compB.id },
        data: { currentVersionNo: 1 }
      });

      const enterpriseName = `815施工企业-${suffix}`;
      const enterpriseCode = `91530100815E${suffix.slice(0, 6).toUpperCase()}`;
      const enterprise = await ownerDb.businessParty.create({
        data: {
          name: enterpriseName,
          normalizedName: enterpriseName,
          unifiedSocialCreditCode: enterpriseCode,
          status: "active",
          createdByUserId: finDirector.id
        }
      });
      const enterpriseVersion = await ownerDb.businessPartyVersion.create({
        data: {
          businessPartyId: enterprise.id,
          versionNo: 1,
          snapshot: {
            type: "organization",
            name: enterpriseName,
            unifiedSocialCreditCode: enterpriseCode,
            attachments: []
          },
          createdByUserId: finDirector.id
        }
      });

      const supplierName = `恒泰劳务815-${suffix}`;
      const supplierCode = `91530100815S${suffix.slice(0, 6).toUpperCase()}`;
      const supplierParty = await ownerDb.businessParty.create({
        data: {
          name: supplierName,
          normalizedName: supplierName,
          unifiedSocialCreditCode: supplierCode,
          status: "active",
          createdByUserId: finDirector.id
        }
      });
      const supplierPartyVersion = await ownerDb.businessPartyVersion.create({
        data: {
          businessPartyId: supplierParty.id,
          versionNo: 1,
          snapshot: {
            type: "organization",
            name: supplierName,
            unifiedSocialCreditCode: supplierCode,
            attachments: []
          },
          createdByUserId: finDirector.id
        }
      });

      await ownerDb.projectMember.createMany({
        data: [
          { projectId: project1.id, userId: cashier.id, positionKey: "finance_staff" },
          { projectId: project1.id, userId: finDirector.id, positionKey: "finance_director" },
          { projectId: project1.id, userId: projectOnlyCashier.id, positionKey: "finance_staff" }
        ],
        skipDuplicates: true
      });
      await ownerDb.projectRosterMember.createMany({
        data: [
          { projectId: project1.id, userId: cashier.id },
          { projectId: project1.id, userId: finDirector.id },
          { projectId: project1.id, userId: projectOnlyCashier.id }
        ],
        skipDuplicates: true
      });

      await projectService.assignAffiliate(project1.id, compDirector.id, {
        businessPartyVersionId: enterpriseVersion.id,
        effectiveFrom: "2026-10-01",
        changeReason: "815验收项目绑定施工企业"
      });
      await profileService.addParticipatingCompany(project1.id, compDirector.id, {
        companyEntityId: compB.id,
        effectiveFrom: "2026-10-01",
        changeReason: "815验收项目绑定乙公司"
      });
      await profileService.addParticipatingCompany(project1.id, compDirector.id, {
        companyEntityId: compA.id,
        effectiveFrom: "2026-10-01",
        changeReason: "815验收项目绑定甲公司"
      });

      const start = new Date(`${openingDate}T01:00:00.000Z`);

      const publicCashAcc = await ownerDb.registeredFundAccount.create({
        data: { scopeKey: "public_cash", kind: "public_cash", writeRevision: 1 }
      });
      await ownerDb.publicCashCustody.create({
        data: {
          accountId: publicCashAcc.id,
          currentCustodianId: compDirector.id,
          initialCustodianId: compDirector.id,
          initialIdempotencyKey: randomUUID(),
          initialRevision: 1
        }
      });
      await ownerDb.fundAccountBalanceRegistration.create({
        data: {
          accountId: publicCashAcc.id,
          version: 1,
          kind: "opening",
          status: "confirmed",
          balanceYuan: "10000.0000",
          asOfDate: openingDate,
          evidenceReference: "公账期初815",
          reconciliationNote: "公账期初815",
          reason: "公账期初815",
          idempotencyKey: randomUUID(),
          payloadFingerprint: "a".repeat(64),
          createdByUserId: compDirector.id,
          confirmedByUserId: compDirector.id,
          confirmedAt: start,
          sources: {
            create: [
              {
                lineNo: 1,
                sourceStatus: "known",
                sourceName: "公共现金期初",
                projectStatus: "company_daily",
                projectId: null,
                amountYuan: "10000.0000"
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
      await ownerDb.fundAccountBalanceRegistration.create({
        data: {
          accountId: compAAcc.id,
          version: 1,
          kind: "opening",
          status: "confirmed",
          balanceYuan: "50000.0000",
          asOfDate: openingDate,
          evidenceReference: "甲公司期初815",
          reconciliationNote: "甲公司期初815",
          reason: "甲公司期初815",
          idempotencyKey: randomUUID(),
          payloadFingerprint: "b".repeat(64),
          createdByUserId: finDirector.id,
          confirmedByUserId: finDirector.id,
          confirmedAt: start,
          sources: {
            create: [
              {
                lineNo: 1,
                sourceStatus: "known",
                sourceName: "甲公司自有池",
                projectStatus: "company_daily",
                projectId: null,
                amountYuan: "50000.0000"
              }
            ]
          }
        }
      });

      const compBAcc = await ownerDb.registeredFundAccount.create({
        data: {
          scopeKey: `company:${compB.id}`,
          kind: "company",
          companyEntityId: compB.id,
          writeRevision: 1
        }
      });
      await ownerDb.fundAccountBalanceRegistration.create({
        data: {
          accountId: compBAcc.id,
          version: 1,
          kind: "opening",
          status: "confirmed",
          balanceYuan: "50000.0000",
          asOfDate: openingDate,
          evidenceReference: "乙公司期初815",
          reconciliationNote: "乙公司期初815",
          reason: "乙公司期初815",
          idempotencyKey: randomUUID(),
          payloadFingerprint: "c".repeat(64),
          createdByUserId: finDirector.id,
          confirmedByUserId: finDirector.id,
          confirmedAt: start,
          sources: {
            create: [
              {
                lineNo: 1,
                sourceStatus: "known",
                sourceName: "乙公司项目回款池",
                projectStatus: "project",
                projectId: project1.id,
                amountYuan: "30000.0000"
              },
              {
                lineNo: 2,
                sourceStatus: "known",
                sourceName: "乙公司日常池",
                projectStatus: "company_daily",
                projectId: null,
                amountYuan: "20000.0000"
              }
            ]
          }
        }
      });

      const latestState = async (accountId: string) => {
        const reg = await runtimePrisma.fundAccountBalanceRegistration.findFirstOrThrow({
          where: { accountId, status: "confirmed" },
          orderBy: { version: "desc" },
          include: { sources: { orderBy: { lineNo: "asc" } } }
        });
        const avail = await availableRegisteredBalance(runtimePrisma as never, reg);
        const projectBatch = avail.sources.find(
          (s) => s.projectStatus === "project" && s.projectId === project1.id
        );
        return { reg, avail, projectBatch };
      };

      // Contract signed by Company B (乙公司) with Supplier (恒泰劳务815)
      const contract = await ownerDb.contract.create({
        data: {
          projectId: project1.id,
          code: `HT-815-${suffix}`,
          name: `815劳务分包合同`,
          counterparty: supplierName,
          companyEntityId: compB.id,
          companyEntityName: compB.name
        }
      });
      const contractVersion = await ownerDb.contractVersion.create({
        data: {
          contractId: contract.id,
          versionNo: 1,
          changeType: "original",
          status: "effective",
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: compB.id,
          companyEntityVersionId: compBVersion.id,
          companyEntityNameSnapshot: compB.name,
          companyEntityCreditCodeSnapshot: compB.unifiedSocialCreditCode,
          amountCents: 2_000_000n, // ¥20,000
          draftData: {},
          templateSnapshot: {},
          clauseSnapshot: {}
        }
      });
      await ownerDb.contractPartySnapshot.create({
        data: {
          contractVersionId: contractVersion.id,
          roleKey: "party_b",
          displayOrder: 1,
          businessPartyVersionId: supplierPartyVersion.id,
          snapshot: {
            type: "organization",
            name: supplierName,
            unifiedSocialCreditCode: supplierCode
          }
        }
      });
      const termsVersion = await ownerDb.paymentTermsVersion.create({
        data: {
          contractId: contract.id,
          contractVersionId: contractVersion.id,
          versionNo: 1,
          status: "effective",
          originalText: "按进度付款"
        }
      });
      const settlement = await ownerDb.settlement.create({
        data: {
          projectId: project1.id,
          contractId: contract.id,
          contractVersionId: contractVersion.id,
          paymentTermsVersionId: termsVersion.id,
          code: `JS-815-${suffix}`,
          periodLabel: "2026-12",
          status: "effective",
          amountCents: 2_000_000n,
          payableAmountCents: 2_000_000n
        }
      });

      const createApprovedPaymentRequest = async (codeSuffix: string, amountCents: bigint) => {
        const req = await ownerDb.paymentRequest.create({
          data: {
            projectId: project1.id,
            settlementId: settlement.id,
            contractId: contract.id,
            contractVersionId: contractVersion.id,
            paymentTermsVersionId: termsVersion.id,
            sourceType: "settlement",
            paymentSubjectType: "our_company",
            code: `FK-815-${codeSuffix}-${suffix}`,
            status: "approved_pending_payment",
            requestedAmountCents: amountCents,
            approvedAmountCents: amountCents,
            paidAmountCents: 0n
          }
        });
        await ownerDb.approvalInstance.create({
          data: {
            businessType: "payment_request",
            businessId: req.id,
            flowType: "payment.approve",
            status: "approved",
            applicantUserId: cashier.id,
            currentNodeIndex: 0,
            frozenNodes: []
          }
        });
        return req;
      };

      const paymentReq1 = await createApprovedPaymentRequest("01", 800_000n); // ¥8,000
      const paymentReq2 = await createApprovedPaymentRequest("02", 300_000n); // ¥3,000

      // -----------------------------------------------------------------------
      // 3. Seed confirmed backfill outbound loans via HTTP API (running as jiangkong_runtime)
      //    - Loan 1 (earliest): Company A (甲公司) lent ¥3,000 to supplierName (same-party)
      //    - Loan 2 (second): Public cash lent ¥2,000 to supplierName (same-party)
      //    - Loan 3: Company A (甲公司) lent ¥1,500 to 王包工 (cross-party)
      // -----------------------------------------------------------------------
      const bf1 = await requestJson(finDirector.token, "POST", "/outbound-loans/backfills", {
        borrowerKind: "other",
        borrowerBusinessPartyId: supplierParty.id,
        borrowerName: supplierName,
        projectId: project1.id,
        amountYuan: "3000.00",
        disbursedOn: loan1Date,
        fundingChannel: "company",
        scopeKey: compAAcc.scopeKey,
        openingTreatment: "included_in_opening",
        reason: "甲公司历史借给恒泰劳务周转款",
        evidenceReference: "历史借款借条与银行流水核对一致",
        idempotencyKey: randomUUID(),
        confirmationPassword: password
      });
      if (bf1.status !== 201) throw new Error(`bf1 failed: ${bf1.status} ${JSON.stringify(bf1.body)}`);
      const supplierKey = String(
        ((bf1.body as { item?: { counterpartyKey?: string }; counterpartyKey?: string }).item
          ?.counterpartyKey ??
          (bf1.body as { counterpartyKey?: string }).counterpartyKey)!
      );

      const bf2 = await requestJson(finDirector.token, "POST", "/outbound-loans/backfills", {
        borrowerKind: "other",
        borrowerBusinessPartyId: supplierParty.id,
        borrowerName: supplierName,
        amountYuan: "2000.00",
        disbursedOn: loan2Date,
        fundingChannel: "public_cash",
        scopeKey: publicCashAcc.scopeKey,
        openingTreatment: "included_in_opening",
        reason: "公共现金借给恒泰劳务应急款",
        evidenceReference: "现金收据核对一致",
        idempotencyKey: randomUUID(),
        confirmationPassword: password
      });
      if (bf2.status !== 201) throw new Error(`bf2 failed: ${bf2.status} ${JSON.stringify(bf2.body)}`);

      const bf3 = await requestJson(finDirector.token, "POST", "/outbound-loans/backfills", {
        borrowerKind: "person",
        borrowerName: `王包工815-${suffix}`,
        amountYuan: "1500.00",
        disbursedOn: loan3Date,
        fundingChannel: "company",
        scopeKey: compAAcc.scopeKey,
        openingTreatment: "included_in_opening",
        reason: "甲公司借给包工头个人周转款",
        evidenceReference: "包工头借条核对一致",
        idempotencyKey: randomUUID(),
        confirmationPassword: password
      });
      if (bf3.status !== 201) throw new Error(`bf3 failed: ${bf3.status} ${JSON.stringify(bf3.body)}`);
      const foremanKey = String(
        ((bf3.body as { item?: { counterpartyKey?: string }; counterpartyKey?: string }).item
          ?.counterpartyKey ??
          (bf3.body as { counterpartyKey?: string }).counterpartyKey)!
      );

      // -----------------------------------------------------------------------
      // 4. Scenario A: GET /payments/:paymentRequestId/outbound-loan-offset-options (D11 privacy)
      // -----------------------------------------------------------------------
      const optCashier = await requestJson(
        cashier.token,
        "GET",
        `/payments/${paymentReq1.id}/outbound-loan-offset-options`
      );
      expect(optCashier.status).toBe(200);
      expect(optCashier.body.canReadCrossPartyBorrowers).toBe(true);
      expect(optCashier.body.canConfirmCrossPartyOffset).toBe(false);
      const sameMatches = optCashier.body.samePartyMatches as Array<Record<string, unknown>>;
      const crossMatches = optCashier.body.crossPartyCandidates as Array<Record<string, unknown>>;
      expect(sameMatches).toHaveLength(1);
      expect(sameMatches[0]!.counterpartyKey).toBe(supplierKey);
      expect(sameMatches[0]!.isSamePartyMatch).toBe(true);
      expect(sameMatches[0]!.netRemainingPrincipalYuan).toBe("5000.0000");
      expect(sameMatches[0]!.maxOffsetCents).toBe("500000");
      expect(crossMatches.some((item) => item.counterpartyKey === foremanKey)).toBe(true);

      // Project-scoped cashier (without global OUTBOUND_LOAN_LEDGER_READ_ROLES) must NOT see cross-party borrowers
      const optProjectOnly = await requestJson(
        projectOnlyCashier.token,
        "GET",
        `/payments/${paymentReq1.id}/outbound-loan-offset-options`
      );
      expect(optProjectOnly.status).toBe(200);
      expect(optProjectOnly.body.canReadCrossPartyBorrowers).toBe(false);
      expect((optProjectOnly.body.samePartyMatches as unknown[]).length).toBe(1);
      expect(optProjectOnly.body.crossPartyCandidates).toEqual([]);

      // Accountant (finance_accountant) must get 403
      const optAccountant = await requestJson(
        accountant.token,
        "GET",
        `/payments/${paymentReq1.id}/outbound-loan-offset-options`
      );
      expect(optAccountant.status).toBe(403);

      // -----------------------------------------------------------------------
      // 5. Scenario B: Same-party mixed offset (cash ¥1,500 + offset ¥2,500 = ¥4,000 + ¥10 bank fee)
      //    Company B pays contract, offsetting Company A's earlier ¥3,000 loan -> auto creates B owes A ¥2,500
      // -----------------------------------------------------------------------
      const b0 = await latestState(compBAcc.id);
      expect(b0.avail.balanceYuan?.toFixed(2)).toBe("50000.00");

      const mixedKey = randomUUID();
      const mixedRes = await requestJson(
        cashier.token,
        "POST",
        `/payment-executions/${paymentReq1.id}/registrations`,
        {
          idempotencyKey: mixedKey,
          amountCents: "400000", // ¥4,000 total (¥1,500 cash + ¥2,500 offset)
          paidAt: todayChina,
          scopeKey: compBAcc.scopeKey,
          expectedRegistrationId: b0.reg.id,
          expectedPaymentUpdatedAt: paymentReq1.updatedAt.toISOString(),
          confirmationPassword: password,
          openingTreatment: "not_included",
          openingReason: "期初后合同混合实付抵扣",
          openingEvidence: "网银回单-HT815-1",
          sourceAllocations: [{ sourceBatchId: b0.projectBatch!.id, amountCents: "150000" }],
          bankFeeCents: "1000", // ¥10 bank fee
          outboundLoanOffset: {
            counterpartyKey: supplierKey,
            offsetAmountYuan: "2500.00",
            offsetNote: "抵扣恒泰劳务前期借款 2500 元"
          }
        }
      );
      expectStatus("Scenario B mixedRes", mixedRes, 201);
      const mixedExecId = String(mixedRes.body.id);
      const mixedOffsetBody = mixedRes.body.outboundLoanOffset as Record<string, unknown>;
      expect(mixedOffsetBody.cashPaidCents).toBe("150000");
      expect(mixedOffsetBody.offsetAmountCents).toBe("250000");
      expect(mixedOffsetBody.isCrossParty).toBe(false);
      expect((mixedOffsetBody.interEntityEntryIds as string[]).length).toBe(1);

      // Verify Comp B balance deducted ONLY by ¥1,500 cash + ¥10 fee = ¥1,510 -> ¥48,490.00
      const b1 = await latestState(compBAcc.id);
      expect(b1.avail.balanceYuan?.toFixed(2)).toBe("48490.00");

      // Verify inter-entity debt: Company B (debtor) owes Company A (creditor) ¥2,500
      const mixedIer = await runtimePrisma.interEntityRelationshipEntry.findMany({
        where: { paymentExecutionId: mixedExecId, entryKind: "outbound_loan_offset" }
      });
      expect(mixedIer).toHaveLength(1);
      expect(mixedIer[0]!.originalDebtorCompanyId).toBe(compB.id);
      expect(mixedIer[0]!.creditorCompanyId).toBe(compA.id);
      expect(mixedIer[0]!.amountCents).toBe(250_000n);
      expect(mixedIer[0]!.status).toBe("confirmed");

      // Verify AuditLog has NO password leakage
      const mixedAudits = await runtimePrisma.auditLog.findMany({
        where: { businessId: paymentReq1.id, action: "payment.execution.record" }
      });
      expect(mixedAudits.length).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(mixedAudits)).not.toContain(password);

      // -----------------------------------------------------------------------
      // 6. Scenario C: 0-Cash Full Offset (¥1,500) crossing Comp A (¥500) + Public Cash (¥1,000)
      //    No fund account touched, no RegisteredPaymentFunding, no voucherFileId
      // -----------------------------------------------------------------------
      const pr1AfterMixed = await runtimePrisma.paymentRequest.findUniqueOrThrow({
        where: { id: paymentReq1.id }
      });
      expect(pr1AfterMixed.paidAmountCents).toBe(400_000n);

      const fullOffsetKey = randomUUID();
      const fullOffsetRes = await requestJson(
        cashier.token,
        "POST",
        `/payment-executions/${paymentReq1.id}/registrations`,
        {
          idempotencyKey: fullOffsetKey,
          amountCents: "150000", // ¥1,500 full offset, 0 cash
          paidAt: todayChina,
          expectedPaymentUpdatedAt: pr1AfterMixed.updatedAt.toISOString(),
          confirmationPassword: password,
          outboundLoanOffset: {
            counterpartyKey: supplierKey,
            offsetAmountCents: "150000",
            offsetNote: "全额抵扣实打 0 元（跨甲公司500+公共现金1000）"
          }
        }
      );
      expectStatus("Scenario C fullOffsetRes", fullOffsetRes, 201);
      const fullExecId = String(fullOffsetRes.body.id);

      const fullFunding = await runtimePrisma.registeredPaymentFunding.findUnique({
        where: { executionId: fullExecId }
      });
      expect(fullFunding).toBeNull();

      const fullExecRow = await runtimePrisma.paymentExecution.findUniqueOrThrow({
        where: { id: fullExecId }
      });
      expect(fullExecRow.amountCents).toBe(150_000n);
      expect(fullExecRow.voucherFileId).toBeNull();

      // Comp B balance completely untouched
      const b2 = await latestState(compBAcc.id);
      expect(b2.avail.balanceYuan?.toFixed(2)).toBe("48490.00");

      // Slices: Slice 1 = Comp A ¥500 (has interEntityEntryId), Slice 2 = Public Cash ¥1,000 (interEntityEntryId = null)
      const fullOffsetDb = await runtimePrisma.paymentExecutionOutboundLoanOffset.findUniqueOrThrow({
        where: { paymentExecutionId: fullExecId },
        include: { slices: { orderBy: { sliceOrder: "asc" } } }
      });
      expect(fullOffsetDb.cashPaidCents).toBe(0n);
      expect(fullOffsetDb.offsetAmountCents).toBe(150_000n);
      expect(fullOffsetDb.slices).toHaveLength(2);
      expect(fullOffsetDb.slices[0]!.fundingChannel).toBe("company");
      expect(fullOffsetDb.slices[0]!.sourceCompanyEntityId).toBe(compA.id);
      expect(fullOffsetDb.slices[0]!.sliceAmountCents).toBe(50_000n);
      expect(fullOffsetDb.slices[0]!.interEntityEntryId).not.toBeNull();
      expect(fullOffsetDb.slices[1]!.fundingChannel).toBe("public_cash");
      expect(fullOffsetDb.slices[1]!.sourceCompanyEntityId).toBeNull();
      expect(fullOffsetDb.slices[1]!.sliceAmountCents).toBe(100_000n);
      expect(fullOffsetDb.slices[1]!.interEntityEntryId).toBeNull();

      // -----------------------------------------------------------------------
      // 7. Scenario D: Pure public-cash 0-cash offset by Company B creates ZERO inter-entity debt
      // -----------------------------------------------------------------------
      const pr1AfterFull = await runtimePrisma.paymentRequest.findUniqueOrThrow({
        where: { id: paymentReq1.id }
      });
      const pureCashOffsetRes = await requestJson(
        cashier.token,
        "POST",
        `/payment-executions/${paymentReq1.id}/registrations`,
        {
          idempotencyKey: randomUUID(),
          amountCents: "60000", // ¥600 from remaining ¥1,000 public_cash loan
          paidAt: todayChina,
          expectedPaymentUpdatedAt: pr1AfterFull.updatedAt.toISOString(),
          confirmationPassword: password,
          outboundLoanOffset: {
            counterpartyKey: supplierKey,
            offsetAmountCents: "60000",
            offsetNote: "公共现金借出乙公司抵扣不生欠条"
          }
        }
      );
      expectStatus("Scenario D pureCashOffsetRes", pureCashOffsetRes, 201);
      const pureCashExecId = String(pureCashOffsetRes.body.id);
      const pureCashIers = await runtimePrisma.interEntityRelationshipEntry.findMany({
        where: { paymentExecutionId: pureCashExecId }
      });
      expect(pureCashIers).toHaveLength(0);

      // -----------------------------------------------------------------------
      // 8. Scenario E: Over-offset guard (only ¥400 left for supplierKey, trying ¥500 -> 400)
      // -----------------------------------------------------------------------
      const pr1AfterPure = await runtimePrisma.paymentRequest.findUniqueOrThrow({
        where: { id: paymentReq1.id }
      });
      const overOffsetRes = await requestJson(
        cashier.token,
        "POST",
        `/payment-executions/${paymentReq1.id}/registrations`,
        {
          idempotencyKey: randomUUID(),
          amountCents: "50000",
          paidAt: todayChina,
          expectedPaymentUpdatedAt: pr1AfterPure.updatedAt.toISOString(),
          confirmationPassword: password,
          outboundLoanOffset: {
            counterpartyKey: supplierKey,
            offsetAmountCents: "50000",
            offsetNote: "超余额抵扣测试"
          }
        }
      );
      expect(overOffsetRes.status).toBe(400);

      // -----------------------------------------------------------------------
      // 9. Scenario F: Cross-party offset (cashier 403 -> director password confirmed atomic commit)
      // -----------------------------------------------------------------------
      const cashierCrossRes = await requestJson(
        cashier.token,
        "POST",
        `/payment-executions/${paymentReq2.id}/registrations`,
        {
          idempotencyKey: randomUUID(),
          amountCents: "100000",
          paidAt: todayChina,
          expectedPaymentUpdatedAt: paymentReq2.updatedAt.toISOString(),
          confirmationPassword: password,
          outboundLoanOffset: {
            counterpartyKey: foremanKey,
            offsetAmountCents: "100000",
            offsetNote: "出纳尝试跨名抵扣",
            crossPartyBasis: "包工头书面确认代扣"
          }
        }
      );
      expect(cashierCrossRes.status).toBe(403);
      expect(String(cashierCrossRes.body.message)).toContain("财务主管");

      // Director without crossPartyBasis -> 400
      const dirMissingBasis = await requestJson(
        finDirector.token,
        "POST",
        `/payment-executions/${paymentReq2.id}/registrations`,
        {
          idempotencyKey: randomUUID(),
          amountCents: "100000",
          paidAt: todayChina,
          expectedPaymentUpdatedAt: paymentReq2.updatedAt.toISOString(),
          confirmationPassword: password,
          outboundLoanOffset: {
            counterpartyKey: foremanKey,
            offsetAmountCents: "100000",
            offsetNote: "缺跨名依据测试"
          }
        }
      );
      expect(dirMissingBasis.status).toBe(400);

      // Director with wrong offset confirmationPassword -> rejected
      const dirWrongPass = await requestJson(
        finDirector.token,
        "POST",
        `/payment-executions/${paymentReq2.id}/registrations`,
        {
          idempotencyKey: randomUUID(),
          amountCents: "100000",
          paidAt: todayChina,
          expectedPaymentUpdatedAt: paymentReq2.updatedAt.toISOString(),
          confirmationPassword: password,
          outboundLoanOffset: {
            counterpartyKey: foremanKey,
            offsetAmountCents: "100000",
            offsetNote: "错误密码测试",
            crossPartyBasis: "包工头书面确认代扣",
            confirmationPassword: "WrongPassword999!"
          }
        }
      );
      expect(dirWrongPass.status).toBeGreaterThanOrEqual(400);
      expect(dirWrongPass.status).toBeLessThan(500);

      // Seed evidence file uploaded by finDirector
      const evidenceFile = await ownerDb.fileObject.create({
        data: {
          bucket: "local",
          objectKey: `issue815/${suffix}/${randomUUID()}-cross-party.png`,
          originalName: "cross-party-confirm.png",
          mimeType: "image/png",
          sizeBytes: ONE_PIXEL_PNG.length,
          contentSha256: randomBytes(32).toString("hex"),
          uploadedByUserId: finDirector.id,
          storageStatus: "active"
        }
      });

      const dirCrossRes = await requestJson(
        finDirector.token,
        "POST",
        `/payment-executions/${paymentReq2.id}/registrations`,
        {
          idempotencyKey: randomUUID(),
          amountCents: "100000", // ¥1,000 full offset
          paidAt: todayChina,
          expectedPaymentUpdatedAt: paymentReq2.updatedAt.toISOString(),
          confirmationPassword: password,
          outboundLoanOffset: {
            counterpartyKey: foremanKey,
            offsetAmountCents: "100000",
            offsetNote: "财务主管密码确认跨名抵扣包工头个人借款",
            crossPartyBasis: "王包工与恒泰劳务三方签字确认以工程款抵扣个人借款",
            crossPartyEvidenceFileId: evidenceFile.id,
            confirmationPassword: password
          }
        }
      );
      expectStatus("Scenario F dirCrossRes", dirCrossRes, 201);
      const crossExecId = String(dirCrossRes.body.id);
      const crossOffsetDb = await runtimePrisma.paymentExecutionOutboundLoanOffset.findUniqueOrThrow({
        where: { paymentExecutionId: crossExecId }
      });
      expect(crossOffsetDb.isCrossParty).toBe(true);
      expect(crossOffsetDb.crossPartyBasis).toContain("三方签字确认");
      expect(crossOffsetDb.crossPartyEvidenceFileId).toBe(evidenceFile.id);
      expect(crossOffsetDb.confirmedByUserId).toBe(finDirector.id);

      // Verify foreman remaining drops from ¥1,500 -> ¥500
      const optAfterCross = await requestJson(
        finDirector.token,
        "GET",
        `/payments/${paymentReq2.id}/outbound-loan-offset-options`
      );
      expect(optAfterCross.status).toBe(200);
      const foremanOpt = (
        optAfterCross.body.crossPartyCandidates as Array<Record<string, unknown>>
      ).find((item) => item.counterpartyKey === foremanKey);
      expect(foremanOpt?.netRemainingPrincipalYuan).toBe("500.0000");

      // -----------------------------------------------------------------------
      // 10. Scenario G: Financial Correction / Reversal Linkage on Scenario B's mixed execution
      //     Original: ¥4,000 = ¥1,500 cash + ¥2,500 offset (Comp B owes Comp A ¥2,500)
      //     Correction: reduce to ¥1,500 (cancel ¥2,500 offset, keep ¥1,500 cash intact)
      // -----------------------------------------------------------------------
      const corrReq = await requestJson(
        cashier.token,
        "POST",
        `/payment-financial/payments/${paymentReq1.id}/executions/${mixedExecId}/corrections`,
        {
          correctedAmountCents: "150000",
          correctedPaidAt: todayChina,
          correctionReason: "供应商异议取消 2500 元借款抵扣，保留 1500 元现金实付",
          idempotencyKey: `corr-req-815-${suffix}`
        }
      );
      expectStatus("Scenario G corrReq", corrReq, 201);
      const correctionId = String(corrReq.body.correctionId);

      const corrConfirm = await requestJson(
        finDirector.token,
        "POST",
        `/payment-financial/corrections/${correctionId}/confirmation`,
        {
          confirmationPassword: password,
          idempotencyKey: `corr-cfm-815-${suffix}`,
          reviewNote: "财务主管核实并确认冲销合同抵扣与公司间往来"
        }
      );
      expectStatus("Scenario G corrConfirm", corrConfirm, 201);

      // Verify offset transitioned to reversed
      const reversedOffset =
        await runtimePrisma.paymentExecutionOutboundLoanOffset.findUniqueOrThrow({
          where: { paymentExecutionId: mixedExecId }
        });
      expect(reversedOffset.status).toBe("reversed");
      expect(reversedOffset.reversedByUserId).toBe(finDirector.id);
      expect(reversedOffset.reversedAt).not.toBeNull();

      // Verify reversal InterEntityRelationshipEntry created with exact opposite amount
      const reversalIers = await runtimePrisma.interEntityRelationshipEntry.findMany({
        where: {
          adjustsEntryId: mixedIer[0]!.id,
          entryKind: "outbound_loan_offset_reversal"
        }
      });
      expect(reversalIers).toHaveLength(1);
      expect(reversalIers[0]!.direction).toBe("decrease");
      expect(reversalIers[0]!.status).toBe("confirmed");
      expect(reversalIers[0]!.originalDebtorCompanyId).toBe(compB.id);
      expect(reversalIers[0]!.creditorCompanyId).toBe(compA.id);
      expect(reversalIers[0]!.amountCents).toBe(250_000n);
      expect(reversalIers[0]!.paymentExecutionId).toBeNull();

      // Verify Comp B bank balance stays ¥48,490.00 (no phantom credit for reversed non-cash offset!)
      const bAfterCorrection = await latestState(compBAcc.id);
      expect(bAfterCorrection.avail.balanceYuan?.toFixed(2)).toBe("48490.00");

      // Verify supplier remaining principal restored by ¥2,500: ¥400 -> ¥2,900
      const optAfterReversal = await requestJson(
        finDirector.token,
        "GET",
        `/payments/${paymentReq1.id}/outbound-loan-offset-options`
      );
      expect(optAfterReversal.status).toBe(200);
      const supplierOptAfter = (
        optAfterReversal.body.samePartyMatches as Array<Record<string, unknown>>
      ).find((item) => item.counterpartyKey === supplierKey);
      expect(supplierOptAfter?.netRemainingPrincipalYuan).toBe("2900.0000");

      // Verify PaymentRequest paidAmountCents dropped by ¥2,500 (610000 - 250000 = 360000)
      const pr1Final = await runtimePrisma.paymentRequest.findUniqueOrThrow({
        where: { id: paymentReq1.id }
      });
      expect(pr1Final.paidAmountCents).toBe(360_000n);
    } finally {
      await app.close();
      await ownerDb.$disconnect();
    }
  },
  180_000
);
