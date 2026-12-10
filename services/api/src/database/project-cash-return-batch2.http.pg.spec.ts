import "reflect-metadata";

import { NestFactory } from "@nestjs/core";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import { randomBytes, randomUUID } from "node:crypto";
import { AppModule } from "../app.module";
import { apiJsonReplacer } from "../api-json-replacer";
import { OperatingProjectionService } from "../operating-projection/operating-projection.service";
import { createApiValidationPipe } from "../validation/api-validation";
import { PrismaService } from "./prisma.service";

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+8k8AAAAASUVORK5CYII=",
  "base64"
);

const shouldRun = process.env.CASH_RETURN_BATCH2_PG16_RUN === "1";
const testFn = shouldRun ? it : it.skip;

testFn(
  "Batch 2 real PG16 HTTP verification: project cash return registration, three-ledger full/partial/unsettled effects, optional voucher download, and lineage-guarded reversal",
  async () => {
    const ownerUrl = process.env.CASH_RETURN_BATCH2_OWNER_URL;
    if (!ownerUrl) throw new Error("Missing CASH_RETURN_BATCH2_OWNER_URL");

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
      const projection = app.get(OperatingProjectionService);

      // 1. Verify runtime role is strictly non-superuser
      const [identity] = await runtimePrisma.$queryRaw<Array<{ actor: string; superuser: boolean }>>`
        SELECT current_user::text AS actor, rolsuper AS superuser
        FROM pg_roles WHERE rolname = current_user
      `;
      expect(identity).toEqual({ actor: "jg_task01_runtime", superuser: false });

      const suffix = randomBytes(3).toString("hex");
      const password = `Batch2Pass!${suffix}`;
      const passwordHash = await hash(password, 10);
      const start = new Date("2026-11-01T00:00:00.000Z");

      const project1 = await ownerDb.project.create({
        data: { code: `JGXM-B2A-${suffix}`, name: "一标段（整笔回流验证）", isActive: true }
      });
      const project2 = await ownerDb.project.create({
        data: { code: `JGXM-B2B-${suffix}`, name: "二标段（部分回流与无结算特例）", isActive: true }
      });

      const roleSpecs: Array<{ key: string; name: string }> = [
        { key: "employee", name: "经办员工" },
        { key: "comprehensive_director", name: "综合部主管" },
        { key: "project_manager", name: "项目经理" },
        { key: "finance_staff", name: "出纳财务" },
        { key: "finance_director", name: "财务主管" },
        { key: "deputy_general_manager", name: "副总经理" },
        { key: "chairman", name: "董事长" }
      ];
      const users: Record<string, { id: string; phone: string; name: string; token: string }> = {};
      for (const [index, spec] of roleSpecs.entries()) {
        const phone = `189${String(20000000 + index * 89 + (Number.parseInt(suffix.slice(0, 4), 16) % 80)).slice(0, 8)}`;
        const user = await ownerDb.user.create({
          data: { name: `测试${spec.name}`, phone, passwordHash, mustChangePassword: false, isActive: true }
        });
        const pos = await ownerDb.position.upsert({
          where: { key: spec.key },
          update: {},
          create: { key: spec.key, name: spec.name }
        });
        await ownerDb.userPosition.create({
          data: { userId: user.id, positionId: pos.id, projectId: null }
        });
        users[spec.key] = { id: user.id, phone, name: user.name, token: "" };
      }
      for (const proj of [project1, project2]) {
        await ownerDb.projectMember.createMany({
          data: [
            { projectId: proj.id, userId: users.employee.id, positionKey: "employee" },
            { projectId: proj.id, userId: users.project_manager.id, positionKey: "project_manager" }
          ]
        });
      }

      // Seed active affiliate & participating companies on both projects
      const affiliate = await ownerDb.businessParty.create({
        data: {
          name: "云南建工施工企业",
          normalizedName: `aff-b2-${suffix}`,
          unifiedSocialCreditCode: `91530100B2${suffix.toUpperCase()}`,
          createdByUserId: users.chairman.id
        }
      });
      const affiliateVersion = await ownerDb.businessPartyVersion.create({
        data: {
          businessPartyId: affiliate.id,
          versionNo: 1,
          snapshot: { name: affiliate.name },
          createdByUserId: users.chairman.id
        }
      });
      for (const proj of [project1, project2]) {
        await ownerDb.projectAffiliateAssignment.create({
          data: {
            projectId: proj.id,
            businessPartyId: affiliate.id,
            businessPartyVersionId: affiliateVersion.id,
            affiliateNameSnapshot: affiliate.name,
            affiliateCreditCodeSnapshot: affiliate.unifiedSocialCreditCode,
            effectiveFrom: start,
            changeReason: "Batch2真库验证",
            assignedByUserId: users.chairman.id
          }
        });
      }

      const createCompany = async (name: string, creditCode: string) => {
        const company = await ownerDb.companyEntity.create({
          data: { name, unifiedSocialCreditCode: creditCode, currentVersionNo: 1, dataStatus: "complete", isActive: true }
        });
        const version = await ownerDb.companyEntityVersion.create({
          data: {
            companyEntityId: company.id,
            versionNo: 1,
            name,
            unifiedSocialCreditCode: creditCode,
            isActive: true,
            action: "test_master",
            actorUserId: users.chairman.id
          }
        });
        for (const proj of [project1, project2]) {
          await ownerDb.projectParticipatingCompany.create({
            data: {
              projectId: proj.id,
              companyEntityId: company.id,
              companyEntityVersionId: version.id,
              companyNameSnapshot: name,
              companyCreditCodeSnapshot: creditCode,
              effectiveFrom: start,
              changeReason: "Batch2真库验证",
              addedByUserId: users.chairman.id
            }
          });
        }
        return company;
      };
      const xiongcheng = await createCompany("云南雄程商贸有限公司", `91530100X2${suffix.toUpperCase()}`);
      const shengtai = await createCompany("云南盛泰建筑工程有限公司", `91530100S2${suffix.toUpperCase()}`);
      await ownerDb.project.update({ where: { id: project1.id }, data: { operatingLedgerEffectiveDate: start } });
      await ownerDb.project.update({ where: { id: project2.id }, data: { operatingLedgerEffectiveDate: start } });

      // Public cash account with active custodian = comprehensive_director, opening balance 10,000.0000
      const publicCashAccount = await ownerDb.registeredFundAccount.create({
        data: {
          scopeKey: "public_cash",
          kind: "public_cash",
          companyEntityId: null,
          writeRevision: 1,
          publicCashCustody: {
            create: {
              currentCustodianId: users.comprehensive_director.id,
              initialCustodianId: users.comprehensive_director.id,
              initialIdempotencyKey: randomUUID(),
              initialRevision: 1
            }
          }
        }
      });
      await ownerDb.fundAccountBalanceRegistration.create({
        data: {
          accountId: publicCashAccount.id,
          version: 1,
          kind: "opening",
          status: "confirmed",
          balanceYuan: "10000.0000",
          asOfDate: "2026-11-01",
          evidenceReference: "公共现金期初盘点",
          reconciliationNote: "Batch2期初",
          reason: "Batch2期初",
          idempotencyKey: randomUUID(),
          payloadFingerprint: "b".repeat(64),
          createdByUserId: users.comprehensive_director.id,
          confirmedByUserId: users.comprehensive_director.id,
          confirmedAt: start,
          sources: {
            create: [
              {
                lineNo: 1,
                amountYuan: "10000.0000",
                sourceStatus: "known",
                sourceName: "一标段期初备用现金",
                projectStatus: "project",
                projectId: project1.id
              }
            ]
          }
        }
      });

      // Seed an active inside contract on project1 (雄程商贸)
      const insideContract = await ownerDb.contract.create({
        data: {
          projectId: project1.id,
          code: `HT-B2-${suffix}`,
          name: "一标段钢材供货合同",
          counterparty: "昆明钢材供货商",
          companyEntityId: xiongcheng.id,
          companyEntityName: xiongcheng.name,
          ownerUserId: users.chairman.id
        }
      });
      await ownerDb.contractVersion.create({
        data: {
          contractId: insideContract.id,
          versionNo: 1,
          changeType: "original",
          status: "effective",
          amountCents: 100_000_000n,
          signingSubjectType: "our_company",
          effectiveAt: start,
          draftData: {},
          templateSnapshot: {},
          clauseSnapshot: {}
        }
      });

      const exchange = async (
        phase: string,
        method: "GET" | "POST" | "PATCH",
        path: string,
        expected: number,
        token?: string,
        body?: unknown
      ) => {
        const multipart = body instanceof FormData;
        const response = await fetch(`${base}${path}`, {
          method,
          signal: AbortSignal.timeout(20_000),
          headers: {
            ...(token ? { authorization: `Bearer ${token}` } : {}),
            ...(multipart || body === undefined ? {} : { "content-type": "application/json" })
          },
          ...(body === undefined ? {} : { body: multipart ? body : JSON.stringify(body) })
        });
        const text = await response.text();
        process.stdout.write(`BATCH2_HTTP ${phase} ${method} ${path} -> ${response.status}\n`);
        if (response.status !== expected) {
          throw new Error(`HTTP ${phase} expected ${expected} got ${response.status}: ${text}`);
        }
        try {
          return text ? JSON.parse(text) : null;
        } catch {
          return text;
        }
      };

      // Login all actors & upload canvas signatures
      for (const [roleKey, actor] of Object.entries(users)) {
        const auth = await exchange(`LOGIN_${roleKey}`, "POST", "/auth/login", 201, undefined, {
          phone: actor.phone,
          password
        });
        actor.token = auth.tokens.accessToken;
        if (roleKey !== "employee" && roleKey !== "finance_staff") {
          const sigForm = new FormData();
          sigForm.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), "sig.png");
          await exchange(`SIG_${roleKey}`, "POST", "/me/signature/canvas", 201, actor.token, sigForm);
        }
      }

      const reviewerOrder = [
        "comprehensive_director",
        "project_manager",
        "finance_director",
        "deputy_general_manager",
        "chairman"
      ];
      const tryRead = async (path: string, token: string) => {
        const response = await fetch(`${base}${path}`, {
          method: "GET",
          signal: AbortSignal.timeout(20_000),
          headers: { authorization: `Bearer ${token}` }
        });
        if (response.status === 404 || response.status === 403) return null;
        if (response.status !== 200) throw new Error(`GET ${path} unexpected ${response.status}: ${await response.text()}`);
        return response.json();
      };
      const approveClaim = async (label: string, claimId: string) => {
        for (let round = 0; round < 10; round += 1) {
          let acted = false;
          for (const roleKey of reviewerOrder) {
            const detail = await tryRead(`/expense-claims/${claimId}`, users[roleKey].token);
            if (!detail) continue;
            if (detail.status === "approved_pending_payment") return detail;
            const duties = detail.approval?.actionableDuties ?? [];
            if (!duties.length) continue;
            const res = await exchange(`${label}_APPROVE_${roleKey}`, "POST", `/expense-claims/${claimId}/approval`, 201, users[roleKey].token, {
              decision: "approve",
              approvalInstanceId: detail.approval.approvalInstanceId,
              approvalDutyIndex: duties[0].index
            });
            acted = true;
            if (res.status === "approved_pending_payment") return res;
          }
          if (!acted) break;
        }
        const finalDetail = await exchange(`${label}_FINAL`, "GET", `/expense-claims/${claimId}`, 200, users.chairman.token);
        expect(finalDetail.status).toBe("approved_pending_payment");
        return finalDetail;
      };

      // Seed real 100万 company-borne cost on BOTH project1 and project2 via approved legacy-style company claim
      const seedCompanyCost = async (label: string, projectId: string, amountCents: string) => {
        const created = await exchange(`${label}_CREATE`, "POST", "/expense-claims", 201, users.employee.token, {
          claimType: "incidental_expense",
          incidentalExpenseCategory: "temporary_service",
          applicantUserId: users.employee.id,
          projectId,
          companyEntityId: xiongcheng.id,
          costBearingCompanyEntityId: xiongcheng.id,
          payeeName: "昆明钢材供货商",
          reason: `${label} 对应 100 万原成本`,
          requestedAmountCents: amountCents
        });
        await exchange(`${label}_SUBMIT`, "POST", `/expense-claims/${created.id}/submission`, 201, users.employee.token, {});
        await approveClaim(label, created.id);
        return created.id as string;
      };

      await seedCompanyCost("SEED_P1", project1.id, "100000000");
      await seedCompanyCost("SEED_P2", project2.id, "100000000");

      const latestPublicCashReg = async () =>
        ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
          where: { accountId: publicCashAccount.id, status: "confirmed" },
          orderBy: [{ version: "desc" }],
          include: { sources: { orderBy: { lineNo: "asc" } } }
        });

      // Verify baseline operating cost on project1 & 雄程商贸 = 100万
      const p1Before = await projection.getProjectView(users.chairman.id, { projectId: project1.id });
      expect(p1Before.operating.confirmedCostCents).toBe("100000000");
      const xcP1Before = await projection.getProjectView(users.chairman.id, { projectId: project1.id, companyEntityId: xiongcheng.id });
      expect(xcP1Before.operating.confirmedCostCents).toBe("100000000");
      const xcAllBefore = await projection.getCompanyView(users.chairman.id, { companyEntityId: xiongcheng.id });
      expect(xcAllBefore.operating.confirmedCostCents).toBe("200000000");

      // =========================================================================
      // SCENARIO A: Permission checks (employee denied; finance_staff allowed on options for historical backfill only; finance_director denied post_opening_add)
      // =========================================================================
      await exchange("SA_EMP_OPTIONS_DENIED", "GET", `/project-cash-returns/options?projectId=${project1.id}`, 403, users.employee.token);
      const staffOptions = await exchange("SA_FIN_OPTIONS_HISTORICAL_ONLY", "GET", `/project-cash-returns/options?projectId=${project1.id}`, 200, users.finance_staff.token);
      expect(staffOptions.publicCash.canRegisterPostOpening).toBe(false);
      expect(staffOptions.publicCash.canRegisterHistorical).toBe(true);
      await exchange("SA_FIN_DIR_REGISTER_DENIED", "POST", "/project-cash-returns", 403, users.finance_director.token, {
        expectedRegistrationId: (await latestPublicCashReg()).id,
        idempotencyKey: randomUUID(),
        projectId: project1.id,
        sourceKind: "other",
        grossReturnedAmountYuan: "1000",
        netCashReceivedYuan: "1000",
        handlingFeeYuan: "0",
        receivedOn: "2026-11-10",
        reduceOriginalCost: false,
        evidenceReference: "测试越权"
      });
      const custodianOptions = await exchange(
        "SA_CUSTODIAN_OPTIONS",
        "GET",
        `/project-cash-returns/options?projectId=${project1.id}`,
        200,
        users.comprehensive_director.token
      );
      expect(custodianOptions.publicCash.canRegister).toBe(true);
      expect(custodianOptions.insideContracts.some((c: { id: string }) => c.id === insideContract.id)).toBe(true);

      // =========================================================================
      // SCENARIO B: Full inside-contract return (100万 -> 98万 cash + 2万 fee)
      //             + optional voucher upload & private download ticket check
      // =========================================================================
      const voucherForm = new FormData();
      voucherForm.append("idempotencyKey", randomUUID());
      voucherForm.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), "cash-return-receipt.png");
      const uploadedVoucher = await exchange(
        "SB_UPLOAD_VOUCHER",
        "POST",
        "/project-cash-returns/evidence-file-uploads",
        201,
        users.comprehensive_director.token,
        voucherForm
      );
      expect(uploadedVoucher.id).toBeTruthy();

      const regBeforeB = await latestPublicCashReg();
      const sbCreated = await exchange("SB_REGISTER_FULL", "POST", "/project-cash-returns", 201, users.comprehensive_director.token, {
        expectedRegistrationId: regBeforeB.id,
        idempotencyKey: randomUUID(),
        projectId: project1.id,
        sourceKind: "inside_contract",
        contractId: insideContract.id,
        grossReturnedAmountYuan: "1000000",
        netCashReceivedYuan: "980000",
        handlingFeeYuan: "20000",
        receivedOn: "2026-11-10",
        reduceOriginalCost: true,
        evidenceReference: "一标段钢材供货商整笔退回现金98万，手续费2万，已现场清点签收",
        evidenceFileId: uploadedVoucher.id,
        note: "整笔走账回流"
      });
      expect(sbCreated.code).toMatch(/^XJHL-20261110-/u);
      expect(sbCreated.registeredBalanceYuan).toBe("990000.0000");

      // Private voucher download: finance_director allowed (201 ticket), employee denied (403)
      const ticket = await exchange(
        "SB_FIN_DOWNLOAD_TICKET",
        "POST",
        `/files/${uploadedVoucher.id}/download-ticket`,
        201,
        users.finance_director.token,
        {}
      );
      expect(ticket.downloadUrl).toContain(`/files/${uploadedVoucher.id}/download?`);
      await exchange("SB_EMP_DOWNLOAD_DENIED", "POST", `/files/${uploadedVoucher.id}/download-ticket`, 403, users.employee.token, {});

      // Verify NOT in 待归还本金 (RegisteredFundAdvanceReceipt count = 0)
      expect(await ownerDb.registeredFundAdvanceReceipt.count()).toBe(0);

      // Verify three-ledger effects on project1 & 雄程商贸 & 盛泰
      const p1AfterB = await projection.getProjectView(users.chairman.id, { projectId: project1.id });
      const p1AfterBV2 = await projection.getProjectView(users.chairman.id, { projectId: project1.id, numericProtocolVersion: 2 });
      const xcP1AfterB = await projection.getProjectView(users.chairman.id, { projectId: project1.id, companyEntityId: xiongcheng.id });
      const stP1AfterB = await projection.getProjectView(users.chairman.id, { projectId: project1.id, companyEntityId: shengtai.id });
      const xcAllAfterB = await projection.getCompanyView(users.chairman.id, { companyEntityId: xiongcheng.id });

      // Project1 merged: 100万 - 100万 + 2万 = 2万 cost; 0 income; +98万 public cash inflow
      expect(p1AfterB.operating.confirmedCostCents).toBe("2000000");
      expect(p1AfterBV2.operating.confirmedCostYuan).toBe("20000.0000");
      expect(p1AfterB.operating.confirmedIncomeCents).toBe("0");
      expect(p1AfterB.actualFunds.confirmedProjectInflowsCents).toBe("98000000");
      // 雄程商贸 subledger: 100万 - 100万 = 0 cost; 0 internal debt; 2万 project fee NOT on 雄程商贸
      expect(xcP1AfterB.operating.confirmedCostCents).toBe("0");
      expect(xcP1AfterB.actualFunds.interSubjectBalanceCents).toBe("0");
      expect(xcAllAfterB.operating.confirmedCostCents).toBe("100000000");
      expect(xcAllAfterB.actualFunds.interSubjectBalanceCents).toBe("0");
      // 盛泰 subledger untouched
      expect(stP1AfterB.operating.confirmedCostCents).toBe("0");

      // =========================================================================
      // SCENARIO C: Mixed 100万 = 60万 real settlement + 40万 cash return (0.8万 fee, 39.2万 cash)
      // =========================================================================
      const regBeforeC = await latestPublicCashReg();
      const scCreated = await exchange("SC_REGISTER_PARTIAL", "POST", "/project-cash-returns", 201, users.comprehensive_director.token, {
        expectedRegistrationId: regBeforeC.id,
        idempotencyKey: randomUUID(),
        projectId: project2.id,
        sourceKind: "inside_contract",
        linkedCompanyEntityId: xiongcheng.id,
        counterpartyName: "二标段分包单位",
        grossReturnedAmountYuan: "400000",
        netCashReceivedYuan: "392000",
        handlingFeeYuan: "8000",
        receivedOn: "2026-11-11",
        reduceOriginalCost: true,
        evidenceReference: "二标段100万付款中40万现金回流，扣手续费0.8万，实收39.2万"
      });
      expect(scCreated.registeredBalanceYuan).toBe("1382000.0000");

      const p2AfterC = await projection.getProjectView(users.chairman.id, { projectId: project2.id });
      const xcP2AfterC = await projection.getProjectView(users.chairman.id, { projectId: project2.id, companyEntityId: xiongcheng.id });
      const xcAllAfterC = await projection.getCompanyView(users.chairman.id, { companyEntityId: xiongcheng.id });
      // Project2 merged: 100万 - 40万 + 0.8万 = 60.8万
      expect(p2AfterC.operating.confirmedCostCents).toBe("60800000");
      // 雄程商贸 subledger: 100万 - 40万 = 60万 exact real settlement cost
      expect(xcP2AfterC.operating.confirmedCostCents).toBe("60000000");
      expect(xcAllAfterC.operating.confirmedCostCents).toBe("60000000");

      // =========================================================================
      // SCENARIO D: Unsettled special case (reduceOriginalCost = false)
      // =========================================================================
      const regBeforeD = await latestPublicCashReg();
      const sdCreated = await exchange("SD_REGISTER_UNSETTLED", "POST", "/project-cash-returns", 201, users.comprehensive_director.token, {
        expectedRegistrationId: regBeforeD.id,
        idempotencyKey: randomUUID(),
        projectId: project2.id,
        sourceKind: "other",
        counterpartyName: "临时走账方",
        grossReturnedAmountYuan: "200000",
        netCashReceivedYuan: "196000",
        handlingFeeYuan: "4000",
        receivedOn: "2026-11-12",
        reduceOriginalCost: false,
        evidenceReference: "无结算走账退回19.6万，手续费0.4万"
      });
      expect(sdCreated.registeredBalanceYuan).toBe("1578000.0000");

      const p2AfterD = await projection.getProjectView(users.chairman.id, { projectId: project2.id });
      const xcP2AfterD = await projection.getProjectView(users.chairman.id, { projectId: project2.id, companyEntityId: xiongcheng.id });
      // Project2 merged: 60.8万 + 0.4万 fee = 61.2万 (did NOT subtract 20万!)
      expect(p2AfterD.operating.confirmedCostCents).toBe("61200000");
      // 雄程商贸 subledger stays 60万
      expect(xcP2AfterD.operating.confirmedCostCents).toBe("60000000");

      // =========================================================================
      // SCENARIO E: Direct self-reversal when cash batch is untouched
      // =========================================================================
      const regBeforeE = await latestPublicCashReg();
      const seReversed = await exchange(
        "SE_REVERSE_UNTOUCHED",
        "POST",
        `/project-cash-returns/${sdCreated.id}/reversals`,
        201,
        users.comprehensive_director.token,
        {
          expectedRegistrationId: regBeforeE.id,
          idempotencyKey: randomUUID(),
          reason: "录错日期与金额，冲销重录",
          confirmationPassword: password
        }
      );
      expect(seReversed.status).toBe("reversed");
      expect(seReversed.registeredBalanceYuan).toBe("1382000.0000");

      // Operating projection reverts IMMEDIATELY to 60.8万
      const p2AfterE = await projection.getProjectView(users.chairman.id, { projectId: project2.id });
      expect(p2AfterE.operating.confirmedCostCents).toBe("60800000");

      // Double reversal blocked (409) & DB immutability trigger blocks DELETE/UPDATE
      await exchange(
        "SE_DOUBLE_REVERSE_REJECTED",
        "POST",
        `/project-cash-returns/${sdCreated.id}/reversals`,
        409,
        users.comprehensive_director.token,
        {
          expectedRegistrationId: (await latestPublicCashReg()).id,
          idempotencyKey: randomUUID(),
          reason: "重复冲销测试",
          confirmationPassword: password
        }
      );
      await expect(ownerDb.projectCashReturnRegistration.delete({ where: { id: sdCreated.id } })).rejects.toThrow();

      // =========================================================================
      // SCENARIO F: Spend ¥1,000.00 from Scenario C's cash return batch -> reversal BLOCKED (409)!
      // =========================================================================
      const spendClaim = await exchange("SF_SPEND_CLAIM_CREATE", "POST", "/expense-claims", 201, users.employee.token, {
        claimType: "reimbursement",
        applicantUserId: users.employee.id,
        projectId: project2.id,
        paymentSubjectKind: "public_cash",
        reason: "二标段零星现场支出（动用现金回流池）",
        requestedAmountCents: "100000",
        lines: [
          {
            expenseCategory: "交通费",
            occurredOn: "2026-11-12",
            purpose: "现场车费",
            amountCents: "100000",
            receiptCount: 1,
            evidenceType: "invoice"
          }
        ]
      });
      await exchange("SF_SPEND_SUBMIT", "POST", `/expense-claims/${spendClaim.id}/submission`, 201, users.employee.token, {});
      await approveClaim("SF_SPEND", spendClaim.id);

      const spendVoucherForm = new FormData();
      spendVoucherForm.append("idempotencyKey", randomUUID());
      spendVoucherForm.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), "spend-voucher.png");
      const spendVoucher = await exchange(
        "SF_SPEND_VOUCHER",
        "POST",
        `/expense-claims/${spendClaim.id}/payment-voucher-file-uploads?scopeKey=public_cash`,
        201,
        users.comprehensive_director.token,
        spendVoucherForm
      );

      const regBeforeSpend = await latestPublicCashReg();
      const scCurrentBatch = regBeforeSpend.sources.find(
        (s) => s.projectId === project2.id && s.amountYuan.toFixed(4) === "392000.0000"
      )!;
      expect(scCurrentBatch).toBeTruthy();

      await exchange("SF_SPEND_PAY", "POST", `/expense-claims/${spendClaim.id}/payments`, 201, users.comprehensive_director.token, {
        amountCents: "100000",
        paidAt: "2026-11-13",
        paymentMethod: "现金",
        confirmationPassword: password,
        voucherFileId: spendVoucher.id,
        registeredFunding: {
          scopeKey: "public_cash",
          expectedRegistrationId: regBeforeSpend.id,
          sourceAllocations: [{ sourceBatchId: scCurrentBatch.id, amountCents: "100000" }]
        }
      });

      // Now Scenario C's cash return batch has remaining 391,000.0000 < 392,000.0000 -> reversal MUST be blocked (409)!
      const regAfterSpend = await latestPublicCashReg();
      expect(regAfterSpend.balanceYuan?.toFixed(4)).toBe("1381000.0000");

      const listAfterSpend = await exchange("SF_LIST_CHECK", "GET", `/project-cash-returns?projectId=${project2.id}`, 200, users.comprehensive_director.token);
      const scRow = listAfterSpend.items.find((item: { id: string }) => item.id === scCreated.id);
      expect(scRow.reversible).toBe(false);
      expect(scRow.reverseBlockedReason).toContain("剩余可用余额不足");

      await exchange(
        "SF_REVERSE_SPENT_BLOCKED",
        "POST",
        `/project-cash-returns/${scCreated.id}/reversals`,
        409,
        users.comprehensive_director.token,
        {
          expectedRegistrationId: regAfterSpend.id,
          idempotencyKey: randomUUID(),
          reason: "尝试冲销已部分花掉的回流现金",
          confirmationPassword: password
        }
      );

      process.stdout.write(
        `CASH_RETURN_BATCH2_ACCEPTED ${JSON.stringify({
          runtimeRole: identity.actor,
          runtimeSuperuser: identity.superuser,
          publicCashFinalYuan: regAfterSpend.balanceYuan?.toFixed(4),
          p1CostAfterFullReturnCents: p1AfterB.operating.confirmedCostCents,
          xcP1CostAfterFullReturnCents: xcP1AfterB.operating.confirmedCostCents,
          p2CostAfterPartialReturnCents: p2AfterC.operating.confirmedCostCents,
          xcP2CostAfterPartialReturnCents: xcP2AfterC.operating.confirmedCostCents,
          p2CostAfterUnsettledCents: p2AfterD.operating.confirmedCostCents,
          p2CostAfterReversalCents: p2AfterE.operating.confirmedCostCents,
          spentReversalBlocked: true
        })}\n`
      );
    } finally {
      await app.close();
      await ownerDb.$disconnect();
    }
  },
  180_000
);
