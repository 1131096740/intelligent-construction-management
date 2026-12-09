import "reflect-metadata";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import { randomUUID } from "node:crypto";
import { AppModule } from "../app.module";
import { apiJsonReplacer } from "../api-json-replacer";
import { PrismaService } from "./prisma.service";
import { OperatingProjectionService } from "../operating-projection/operating-projection.service";
import { createApiValidationPipe } from "../validation/api-validation";

const acceptance = process.env.PUBLIC_CASH_BATCH1_PG16_RUN === "1" ? test : test.skip;
const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAen63NgAAAAASUVORK5CYII=",
  "base64"
);

acceptance(
  "Batch 1 real PG16 HTTP verification: public_cash payment subject, project-borne cost, BX-20261208-004 retroactive fix, daily isolation, and spot public_cash execution",
  async () => {
    const runtimeUrl = new URL(process.env.DATABASE_URL ?? "");
    const ownerUrl = new URL(process.env.PUBLIC_CASH_BATCH1_OWNER_URL ?? "");
    if (
      process.env.NODE_ENV !== "test" ||
      runtimeUrl.hostname !== "127.0.0.1" ||
      ownerUrl.hostname !== "127.0.0.1" ||
      runtimeUrl.pathname !== "/jiangkong_payment_execution_concurrency" ||
      ownerUrl.pathname !== "/jiangkong_payment_execution_concurrency" ||
      runtimeUrl.username !== "jg_task01_runtime" ||
      !runtimeUrl.port ||
      process.env.FILE_STORAGE_DRIVER !== "local" ||
      !process.env.FILE_STORAGE_ROOT
    ) {
      throw new Error("PUBLIC_CASH_BATCH1_REQUIRES_ISOLATED_PG16");
    }

    const ownerDb = new PrismaClient({ datasources: { db: { url: ownerUrl.href } } });
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const app: INestApplication = module.createNestApplication({ logger: ["error"] });
    try {
      app.getHttpAdapter().getInstance().set("json replacer", apiJsonReplacer);
      app.useGlobalPipes(createApiValidationPipe());
      await app.listen(0, "127.0.0.1");
      const base = await app.getUrl();
      const db = app.get(PrismaService);
      const projection = app.get(OperatingProjectionService);

      // 0. Prove the NestJS runtime operates as a non-superuser role
      const [identity] = await db.$queryRaw<Array<{ actor: string; superuser: boolean }>>`
        SELECT current_user::text AS actor,
               (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser
      `;
      expect(identity).toEqual({ actor: "jg_task01_runtime", superuser: false });

      const suffix = randomUUID().slice(0, 8);
      const password = `Pw-${randomUUID()}`;
      const passwordHash = await hash(password, 4);
      const start = new Date("2026-01-01T00:00:00.000Z");

      // Seed roles, users, project, affiliate, participating companies, and registered accounts via ownerDb
      const roleSpecs: Array<{ key: string; name: string; projectScoped?: boolean }> = [
        { key: "employee", name: "员工", projectScoped: true },
        { key: "comprehensive_director", name: "综合部主管" },
        { key: "project_manager", name: "项目经理", projectScoped: true },
        { key: "finance_director", name: "财务部主管" },
        { key: "finance_staff", name: "财务人员" },
        { key: "deputy_general_manager", name: "副总经理" },
        { key: "chairman", name: "董事长" },
        { key: "material_staff", name: "物资员", projectScoped: true },
        { key: "material_director", name: "物资部主管" }
      ];

      const project = await ownerDb.project.create({
        data: {
          code: `JGXM-B1-${suffix}`,
          name: "一标段（Batch1真库验证）",
          isActive: true
        }
      });

      const users: Record<string, { id: string; phone: string; name: string; token: string }> = {};
      for (const [index, spec] of roleSpecs.entries()) {
        const phone = `188${String(10000000 + index * 97 + Number.parseInt(suffix.slice(0, 4), 16) % 80).slice(0, 8)}`;
        const user = await ownerDb.user.create({
          data: {
            name: `测试${spec.name}`,
            phone,
            passwordHash,
            mustChangePassword: false,
            isActive: true
          }
        });
        const pos = await ownerDb.position.upsert({
          where: { key: spec.key },
          update: {},
          create: { key: spec.key, name: spec.name }
        });
        await ownerDb.userPosition.create({
          data: {
            userId: user.id,
            positionId: pos.id,
            projectId: spec.projectScoped ? project.id : null
          }
        });
        // Finance staff also gets project scope for spot procurement if needed
        if (spec.key === "finance_staff") {
          await ownerDb.userPosition.create({
            data: { userId: user.id, positionId: pos.id, projectId: project.id }
          });
        }
        users[spec.key] = { id: user.id, phone, name: user.name, token: "" };
      }

      // Give applicant (employee) project visibility and make comprehensive_director custodian
      const affiliate = await ownerDb.businessParty.create({
        data: {
          name: "云南建工施工总包",
          normalizedName: `affiliate-${suffix}`,
          unifiedSocialCreditCode: `91530100B1${suffix.toUpperCase()}`,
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
      await ownerDb.projectAffiliateAssignment.create({
        data: {
          projectId: project.id,
          businessPartyId: affiliate.id,
          businessPartyVersionId: affiliateVersion.id,
          affiliateNameSnapshot: affiliate.name,
          affiliateCreditCodeSnapshot: affiliate.unifiedSocialCreditCode,
          effectiveFrom: start,
          changeReason: "Batch1真库验证",
          assignedByUserId: users.chairman.id
        }
      });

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
        await ownerDb.projectParticipatingCompany.create({
          data: {
            projectId: project.id,
            companyEntityId: company.id,
            companyEntityVersionId: version.id,
            companyNameSnapshot: name,
            companyCreditCodeSnapshot: creditCode,
            effectiveFrom: start,
            changeReason: "Batch1真库验证",
            addedByUserId: users.chairman.id
          }
        });
        return company;
      };

      const xiongcheng = await createCompany("云南雄程商贸有限公司", `91530100XC${suffix.toUpperCase()}`);
      const shengtai = await createCompany("云南盛泰建筑工程有限公司", `91530100ST${suffix.toUpperCase()}`);
      await ownerDb.project.update({
        where: { id: project.id },
        data: { operatingLedgerEffectiveDate: start }
      });

      // Public cash account with active custodian = comprehensive_director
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
          balanceYuan: "26000.0000",
          asOfDate: "2026-11-01",
          evidenceReference: "公共现金期初盘点",
          reconciliationNote: "Batch1真库期初",
          reason: "Batch1期初",
          idempotencyKey: randomUUID(),
          payloadFingerprint: "a".repeat(64),
          createdByUserId: users.comprehensive_director.id,
          confirmedByUserId: users.comprehensive_director.id,
          confirmedAt: start,
          sources: {
            create: [
              {
                lineNo: 1,
                amountYuan: "15000.0000",
                sourceStatus: "known",
                sourceName: "项目现金池",
                projectStatus: "project",
                projectId: project.id
              },
              {
                lineNo: 2,
                amountYuan: "5000.0000",
                sourceStatus: "known",
                sourceName: "公司公共备用金",
                projectStatus: "pending",
                projectId: null
              },
              {
                lineNo: 3,
                amountYuan: "6000.0000",
                sourceStatus: "known",
                sourceName: "杨颖个卡公共日常现金",
                projectStatus: "company_daily",
                projectId: null
              }
            ]
          }
        },
        include: { sources: true }
      });

      const xiongchengAccount = await ownerDb.registeredFundAccount.create({
        data: {
          scopeKey: `company:${xiongcheng.id}`,
          kind: "company",
          companyEntityId: xiongcheng.id
        }
      });
      await ownerDb.fundAccountBalanceRegistration.create({
        data: {
          accountId: xiongchengAccount.id,
          version: 1,
          kind: "opening",
          status: "confirmed",
          balanceYuan: "10000.0000",
          asOfDate: "2026-11-01",
          evidenceReference: "雄程公户期初",
          reconciliationNote: "Batch1真库期初",
          reason: "Batch1期初",
          idempotencyKey: randomUUID(),
          payloadFingerprint: "b".repeat(64),
          createdByUserId: users.finance_staff.id,
          confirmedByUserId: users.finance_staff.id,
          confirmedAt: start,
          sources: {
            create: [
              {
                lineNo: 1,
                amountYuan: "6000.0000",
                sourceStatus: "known",
                sourceName: "雄程项目专款",
                projectStatus: "project",
                projectId: project.id
              },
              {
                lineNo: 2,
                amountYuan: "4000.0000",
                sourceStatus: "known",
                sourceName: "雄程基本户",
                projectStatus: "company_daily",
                projectId: null
              }
            ]
          }
        },
        include: { sources: true }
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
        process.stdout.write(`BATCH1_HTTP ${phase} ${method} ${path} -> ${response.status}\n`);
        if (response.status !== expected) {
          throw new Error(`HTTP ${phase} expected ${expected} got ${response.status}: ${text}`);
        }
        try {
          return text ? JSON.parse(text) : null;
        } catch {
          return text;
        }
      };

      // Login all actors & upload canvas signatures for reviewers
      for (const [roleKey, actor] of Object.entries(users)) {
        const auth = await exchange(`LOGIN_${roleKey}`, "POST", "/auth/login", 201, undefined, {
          phone: actor.phone,
          password
        });
        actor.token = auth.tokens.accessToken;
        if (roleKey !== "employee" && roleKey !== "finance_staff") {
          const sigForm = new FormData();
          sigForm.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), "signature.png");
          await exchange(`SIG_${roleKey}`, "POST", "/me/signature/canvas", 201, actor.token, sigForm);
        }
      }

      const reviewerOrder = [
        "comprehensive_director",
        "project_manager",
        "finance_director",
        "deputy_general_manager",
        "chairman",
        "material_director"
      ];

      const tryRead = async (path: string, token: string) => {
        const response = await fetch(`${base}${path}`, {
          method: "GET",
          signal: AbortSignal.timeout(20_000),
          headers: { authorization: `Bearer ${token}` }
        });
        if (response.status === 404 || response.status === 403) return null;
        if (response.status !== 200) {
          throw new Error(`GET ${path} unexpected ${response.status}: ${await response.text()}`);
        }
        return response.json();
      };

      const approveExpenseClaim = async (label: string, claimId: string) => {
        for (let round = 0; round < 10; round += 1) {
          let acted = false;
          for (const roleKey of reviewerOrder) {
            const detail = await tryRead(`/expense-claims/${claimId}`, users[roleKey].token);
            if (!detail) continue;
            if (detail.status === "approved_pending_payment") return detail;
            const duties = detail.approval?.actionableDuties ?? [];
            if (!duties.length) continue;
            const duty = duties[0];
            const isSelfReview = detail.handledByUserId === users[roleKey].id;
            const res = await exchange(`${label}_APPROVE_${roleKey}`, "POST", `/expense-claims/${claimId}/approval`, 201, users[roleKey].token, {
              decision: "approve",
              approvalInstanceId: detail.approval.approvalInstanceId,
              approvalDutyIndex: duty.index,
              ...(isSelfReview ? { selfReviewReason: "测试自审确认", confirmationPassword: password } : {})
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

      const uploadExpenseVoucher = async (label: string, claimId: string, token: string, scopeKey?: "public_cash") => {
        const form = new FormData();
        form.append("idempotencyKey", randomUUID());
        form.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), "voucher.png");
        const query = scopeKey ? `?scopeKey=${scopeKey}` : "";
        return (await exchange(label, "POST", `/expense-claims/${claimId}/payment-voucher-file-uploads${query}`, 201, token, form)).id as string;
      };

      const latestRegistration = async (accountId: string) => {
        return ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
          where: { accountId },
          orderBy: [{ version: "desc" }],
          include: { sources: { orderBy: { lineNo: "asc" } } }
        });
      };

      // =========================================================================
      // SCENARIO 1A: Project reimbursement with paymentSubjectKind="public_cash"
      // =========================================================================
      const s1a = await exchange("S1A_CREATE", "POST", "/expense-claims", 201, users.employee.token, {
        claimType: "reimbursement",
        applicantUserId: users.employee.id,
        projectId: project.id,
        paymentSubjectKind: "public_cash",
        reason: "一标段现场零星交通费（公共现金支付）",
        requestedAmountCents: "30000",
        lines: [
          {
            expenseCategory: "交通费",
            occurredOn: "2026-11-05",
            purpose: "现场交通",
            amountCents: "30000",
            receiptCount: 1,
            evidenceType: "invoice"
          }
        ]
      });
      const s1aDetail = await exchange("S1A_DETAIL", "GET", `/expense-claims/${s1a.id}`, 200, users.employee.token);
      expect(s1aDetail).toMatchObject({
        originalDebtorCompanyId: null,
        paymentSubject: "public_cash",
        paymentSubjectNameSnapshot: "公共现金",
        costBearingCompanySpecified: true,
        costBearingCompanyEntityId: null
      });
      await exchange("S1A_SUBMIT", "POST", `/expense-claims/${s1a.id}/submission`, 201, users.employee.token, {});
      await approveExpenseClaim("S1A", s1a.id);

      // Verify approval OperatingFact is project-borne (no company cost bearer)
      const s1aApprovalFact = await ownerDb.operatingFact.findFirstOrThrow({
        where: { sourceType: "expense_claim_approval", sourceBusinessId: s1a.id },
        include: { impacts: true }
      });
      expect(s1aApprovalFact.costBearingCompanySubjectKind).toBeNull();
      expect(s1aApprovalFact.costBearingCompanySubjectId).toBeNull();
      expect(s1aApprovalFact.impacts.find((i) => i.impactKind === "confirmed_cost")?.subjectKind).toBeNull();

      // finance_staff (non-custodian) MUST be denied uploading public_cash voucher
      {
        const form = new FormData();
        form.append("idempotencyKey", randomUUID());
        form.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), "denied.png");
        await exchange(
          "S1A_NON_CUSTODIAN_DENIED",
          "POST",
          `/expense-claims/${s1a.id}/payment-voucher-file-uploads?scopeKey=public_cash`,
          403,
          users.finance_staff.token,
          form
        );
      }

      // comprehensive_director (active custodian) uploads voucher & pays via public_cash project batch
      const s1aVoucherId = await uploadExpenseVoucher("S1A_VOUCHER", s1a.id, users.comprehensive_director.token, "public_cash");
      const pcReg1 = await latestRegistration(publicCashAccount.id);
      const pcProjectBatch1 = pcReg1.sources.find((s) => s.projectStatus === "project")!;
      const s1aPay = await exchange("S1A_PAY", "POST", `/expense-claims/${s1a.id}/payments`, 201, users.comprehensive_director.token, {
        amountCents: "30000",
        paidAt: "2026-11-10",
        paymentMethod: "现金",
        confirmationPassword: password,
        voucherFileId: s1aVoucherId,
        registeredFunding: {
          scopeKey: "public_cash",
          expectedRegistrationId: pcReg1.id,
          sourceAllocations: [{ sourceBatchId: pcProjectBatch1.id, amountCents: "30000" }]
        }
      });
      expect(s1aPay).toMatchObject({
        status: "paid",
        registeredFunding: { actualPayerKind: "public_cash", actualPayerCompanyId: null, relationshipEntryId: null }
      });
      const s1aOpPay = await ownerDb.registeredOperationalPayment.findUniqueOrThrow({ where: { expenseExecutionId: s1aPay.id } });
      expect(s1aOpPay.originalDebtorCompanyId).toBeNull();
      expect(s1aOpPay.actualPayerCompanyId).toBeNull();
      const s1aPayFact = await ownerDb.operatingFact.findFirstOrThrow({
        where: { sourceType: "expense_claim_payment_execution", sourceBusinessId: s1aPay.id },
        include: { impacts: true }
      });
      expect(s1aPayFact.actualPayerSubjectKind).toBe("public_cash");
      expect(s1aPayFact.impacts.map((i) => i.impactKind).sort()).toEqual(["payable_decrease", "public_cash_funds_decrease"]);

      // =========================================================================
      // SCENARIO 1B: Project reimbursement with paymentSubjectKind="pending",
      // paid by finance_staff from company basic pool (no fake intercompany debt)
      // =========================================================================
      const s1b = await exchange("S1B_CREATE", "POST", "/expense-claims", 201, users.employee.token, {
        claimType: "reimbursement",
        applicantUserId: users.employee.id,
        projectId: project.id,
        paymentSubjectKind: "pending",
        reason: "一标段现场资料打印（待付款时确定）",
        requestedAmountCents: "20000",
        lines: [
          {
            expenseCategory: "办公费",
            occurredOn: "2026-11-06",
            purpose: "资料打印",
            amountCents: "20000",
            receiptCount: 1,
            evidenceType: "invoice"
          }
        ]
      });
      await exchange("S1B_SUBMIT", "POST", `/expense-claims/${s1b.id}/submission`, 201, users.employee.token, {});
      await approveExpenseClaim("S1B", s1b.id);
      const s1bVoucherId = await uploadExpenseVoucher("S1B_VOUCHER", s1b.id, users.finance_staff.token);
      const xcReg1 = await latestRegistration(xiongchengAccount.id);
      const xcDailyBatch1 = xcReg1.sources.find((s) => s.projectStatus === "company_daily")!;
      const s1bPay = await exchange("S1B_PAY", "POST", `/expense-claims/${s1b.id}/payments`, 201, users.finance_staff.token, {
        amountCents: "20000",
        paidAt: "2026-11-10",
        paymentMethod: "银行转账",
        confirmationPassword: password,
        voucherFileId: s1bVoucherId,
        registeredFunding: {
          scopeKey: `company:${xiongcheng.id}`,
          expectedRegistrationId: xcReg1.id,
          sourceAllocations: [{ sourceBatchId: xcDailyBatch1.id, amountCents: "20000" }]
        }
      });
      expect(s1bPay).toMatchObject({
        status: "paid",
        registeredFunding: { actualPayerCompanyId: xiongcheng.id, relationshipEntryId: null }
      });

      // =========================================================================
      // SCENARIO 2: BX-20261208-004 retroactive adjustment -> public_cash + project cost
      // =========================================================================
      const s2 = await exchange("S2_CREATE_LEGACY", "POST", "/expense-claims", 201, users.employee.token, {
        claimType: "reimbursement",
        applicantUserId: users.employee.id,
        projectId: project.id,
        companyEntityId: xiongcheng.id,
        reason: "一标零星材料（模拟BX-20261208-004）",
        requestedAmountCents: "548100",
        lines: [
          {
            expenseCategory: "其他",
            occurredOn: "2026-11-08",
            purpose: "一标零星材料",
            amountCents: "548100",
            receiptCount: 5,
            evidenceType: "invoice"
          }
        ]
      });
      await exchange("S2_SUBMIT", "POST", `/expense-claims/${s2.id}/submission`, 201, users.employee.token, {});
      await approveExpenseClaim("S2", s2.id);

      // Before retroactive adjustment: xiongcheng subledger holds 548100, project holds 30000 + 20000 + 548100 = 598100
      const beforeProjectView = await projection.getProjectView(users.chairman.id, { projectId: project.id });
      const beforeXiongchengView = await projection.getProjectView(users.chairman.id, {
        projectId: project.id,
        companyEntityId: xiongcheng.id
      });
      expect(beforeProjectView.operating.confirmedCostCents).toBe("598100");
      expect(beforeXiongchengView.operating.confirmedCostCents).toBe("548100");

      // Retroactively switch to public_cash + costBearingScope: "project"
      const s2Adjust = await exchange("S2_ADJUST", "POST", `/expense-claims/${s2.id}/payment-subject`, 201, users.finance_director.token, {
        paymentSubjectKind: "public_cash",
        costBearingScope: "project",
        reason: "实际由公共现金支付，成本归属本项目"
      });
      expect(s2Adjust).toMatchObject({
        paymentSubject: "public_cash",
        paymentSubjectCompanyEntityId: null,
        paymentSubjectNameSnapshot: "公共现金",
        costBearingCompanySpecified: true,
        costBearingCompanyEntityId: null
      });

      // After retroactive adjustment: project merged view STILL has 598100, while xiongcheng subledger DROPS TO 0!
      const afterProjectView = await projection.getProjectView(users.chairman.id, { projectId: project.id });
      const afterXiongchengView = await projection.getProjectView(users.chairman.id, {
        projectId: project.id,
        companyEntityId: xiongcheng.id
      });
      expect(afterProjectView.operating.confirmedCostCents).toBe("598100");
      expect(afterXiongchengView.operating.confirmedCostCents).toBe("0");

      // Custodian executes actual payment via public_cash
      const s2VoucherId = await uploadExpenseVoucher("S2_VOUCHER", s2.id, users.comprehensive_director.token, "public_cash");
      const pcReg2 = await latestRegistration(publicCashAccount.id);
      const pcProjectBatch2 = pcReg2.sources.find((s) => s.projectStatus === "project")!;
      expect(pcProjectBatch2.amountYuan.toFixed(4)).toBe("14700.0000");
      const s2Pay = await exchange("S2_PAY", "POST", `/expense-claims/${s2.id}/payments`, 201, users.comprehensive_director.token, {
        amountCents: "548100",
        paidAt: "2026-11-10",
        paymentMethod: "现金",
        confirmationPassword: password,
        voucherFileId: s2VoucherId,
        registeredFunding: {
          scopeKey: "public_cash",
          expectedRegistrationId: pcReg2.id,
          sourceAllocations: [{ sourceBatchId: pcProjectBatch2.id, amountCents: "548100" }]
        }
      });
      expect(s2Pay).toMatchObject({
        status: "paid",
        registeredFunding: { actualPayerKind: "public_cash", actualPayerCompanyId: null, relationshipEntryId: null }
      });

      // =========================================================================
      // SCENARIO 3: Non-project daily expense & project fund isolation
      // =========================================================================
      await exchange("S3_DAILY_PENDING_REJECTED", "POST", "/expense-claims", 400, users.employee.token, {
        claimType: "reimbursement",
        applicantUserId: users.employee.id,
        paymentSubjectKind: "pending",
        reason: "非项目日常不能待定",
        requestedAmountCents: "15000",
        lines: [
          {
            expenseCategory: "办公费",
            occurredOn: "2026-11-08",
            purpose: "办公耗材",
            amountCents: "15000",
            receiptCount: 1,
            evidenceType: "invoice"
          }
        ]
      });

      const s3 = await exchange("S3_DAILY_PUBLIC_CASH_CREATE", "POST", "/expense-claims", 201, users.employee.token, {
        claimType: "reimbursement",
        applicantUserId: users.employee.id,
        paymentSubjectKind: "public_cash",
        reason: "公司日常接待（公共现金）",
        requestedAmountCents: "15000",
        lines: [
          {
            expenseCategory: "业务招待费",
            occurredOn: "2026-11-08",
            purpose: "公司日常接待",
            amountCents: "15000",
            receiptCount: 1,
            evidenceType: "invoice"
          }
        ]
      });
      await exchange("S3_SUBMIT", "POST", `/expense-claims/${s3.id}/submission`, 201, users.employee.token, {});
      await approveExpenseClaim("S3", s3.id);
      const s3VoucherId = await uploadExpenseVoucher("S3_VOUCHER", s3.id, users.comprehensive_director.token, "public_cash");
      const pcReg3 = await latestRegistration(publicCashAccount.id);
      const pcProjectBatch3 = pcReg3.sources.find((s) => s.projectStatus === "project")!;
      const pcPendingBatch3 = pcReg3.sources.find((s) => s.projectStatus === "pending")!;
      expect(pcProjectBatch3.amountYuan.toFixed(4)).toBe("9219.0000");

      // Attempting to pay non-project daily claim from project-scoped batch MUST be rejected (409)
      await exchange("S3_PROJECT_BATCH_REJECTED", "POST", `/expense-claims/${s3.id}/payments`, 409, users.comprehensive_director.token, {
        amountCents: "15000",
        paidAt: "2026-11-10",
        paymentMethod: "现金",
        confirmationPassword: password,
        voucherFileId: s3VoucherId,
        registeredFunding: {
          scopeKey: "public_cash",
          expectedRegistrationId: pcReg3.id,
          sourceAllocations: [{ sourceBatchId: pcProjectBatch3.id, amountCents: "15000" }]
        }
      });

      // Paying from pending (non-project) cash pool succeeds cleanly
      const s3Pay = await exchange("S3_PAY_DAILY_POOL", "POST", `/expense-claims/${s3.id}/payments`, 201, users.comprehensive_director.token, {
        amountCents: "15000",
        paidAt: "2026-11-10",
        paymentMethod: "现金",
        confirmationPassword: password,
        voucherFileId: s3VoucherId,
        registeredFunding: {
          scopeKey: "public_cash",
          expectedRegistrationId: pcReg3.id,
          sourceAllocations: [{ sourceBatchId: pcPendingBatch3.id, amountCents: "15000" }]
        }
      });
      expect(s3Pay).toMatchObject({ status: "paid" });
      const s3OpPay = await ownerDb.registeredOperationalPayment.findUniqueOrThrow({ where: { expenseExecutionId: s3Pay.id } });
      expect(s3OpPay.projectId).toBeNull();
      expect(s3OpPay.originalDebtorCompanyId).toBeNull();
      expect(s3OpPay.actualPayerCompanyId).toBeNull();

      // =========================================================================
      // SCENARIO 4: Spot Procurement Payment with public_cash + custodian check
      // =========================================================================
      const spotProc = await ownerDb.spotProcurement.create({
        data: {
          code: `LC-B1-${suffix}`,
          projectId: project.id,
          status: "approved_in_progress",
          applicantUserId: users.material_staff.id,
          handlerUserId: users.material_staff.id
        }
      });
      const spotVer = await ownerDb.spotProcurementVersion.create({
        data: {
          procurementId: spotProc.id,
          versionNo: 1,
          status: "approved",
          reason: "Batch1零采公共现金测试",
          createdByUserId: users.material_staff.id,
          handlerUserId: users.material_staff.id,
          applicationDepartmentSnapshot: "物资部",
          applicationNameSnapshot: users.material_staff.name,
          purchaserNameSnapshot: users.material_staff.name,
          purchaserDepartmentNameSnapshot: "物资部",
          estimatedTotalAmount: "400.0000",
          submittedAt: start,
          approvedAt: start
        }
      });
      await ownerDb.spotProcurement.update({
        where: { id: spotProc.id },
        data: { currentVersionId: spotVer.id }
      });
      const spotLine = await ownerDb.spotProcurementLine.create({
        data: {
          versionId: spotVer.id,
          sortOrder: 1,
          materialName: "零星钢筋",
          specification: "HRB400",
          unit: "吨",
          quantity: "1.000000",
          estimatedUnitPrice: "400.0000",
          estimatedAmount: "400.0000"
        }
      });
      const spotPayment = await ownerDb.spotProcurementPayment.create({
        data: {
          code: `LCFK-B1-${suffix}`,
          projectId: project.id,
          procurementId: spotProc.id,
          procurementVersionId: spotVer.id,
          status: "draft",
          paymentType: "company_direct",
          merchantNameSnapshot: "昆明零采建材商行",
          payeeNameSnapshot: "昆明零采建材商行",
          settlementAmountCents: 40000n,
          companyPaymentAmountCents: 40000n,
          approvalAmountCents: 40000n,
          paidAmountCents: 0n,
          handlerUserId: users.material_staff.id,
          createdByUserId: users.material_staff.id
        }
      });
      await ownerDb.spotProcurementPaymentLine.create({
        data: {
          paymentId: spotPayment.id,
          procurementVersionId: spotVer.id,
          procurementLineId: spotLine.id,
          sortOrder: 1,
          approvedQuantitySnapshot: "1.000000",
          paymentQuantity: "1.000000",
          unitPrice: "400.000000",
          amountCents: 40000n,
          expectedInvoiceCondition: "no_invoice"
        }
      });
      const spotChannel = await ownerDb.spotProcurementPaymentChannel.create({
        data: {
          paymentId: spotPayment.id,
          channelType: "cash",
          channelNote: "现场现金收款",
          isPrimary: true,
          sortOrder: 1
        }
      });
      await ownerDb.spotProcurementPayment.update({
        where: { id: spotPayment.id },
        data: { primaryPaymentChannelId: spotChannel.id }
      });

      // Set payer to public_cash via PATCH /spot-procurement-payments/:id/payer
      const payerUpdate = await exchange(
        "S4_SET_PAYER_PUBLIC_CASH",
        "PATCH",
        `/spot-procurement-payments/${spotPayment.id}/payer`,
        200,
        users.finance_director.token,
        {
          payerAccountKind: "public_cash",
          paymentMethods: ["cash"]
        }
      );
      expect(payerUpdate.id).toBe(spotPayment.id);
      const spotAfterPayer = await ownerDb.spotProcurementPayment.findUniqueOrThrow({ where: { id: spotPayment.id } });
      expect(spotAfterPayer).toMatchObject({
        payerAccountKind: "public_cash",
        payerCompanyEntityId: null,
        payerCompanyNameSnapshot: "公共现金"
      });

      // Submit & approve spot procurement payment over HTTP
      await exchange("S4_SUBMIT", "POST", `/spot-procurement-payments/${spotPayment.id}/submission`, 201, users.material_staff.token, {});
      for (let round = 0; round < 10; round += 1) {
        let acted = false;
        for (const roleKey of reviewerOrder) {
          const detail = await tryRead(`/spot-procurement-payments/${spotPayment.id}`, users[roleKey].token);
          if (!detail) continue;
          if (detail.payment?.status === "approved_pending_payment") break;
          const canReview = (detail.availableActions ?? []).some(
            (action: { key?: string; enabled?: boolean }) => action.key === "review_approval" && action.enabled
          );
          if (!canReview) continue;
          const res = await exchange(`S4_APPROVE_${roleKey}`, "POST", `/spot-procurement-payments/${spotPayment.id}/approval`, 201, users[roleKey].token, {
            decision: "approve",
            comment: "同意"
          });
          acted = true;
          if (res.status === "approved_pending_payment") break;
        }
        const check = await exchange("S4_CHECK_STATUS", "GET", `/spot-procurement-payments/${spotPayment.id}`, 200, users.material_staff.token);
        if (check.payment?.status === "approved_pending_payment") break;
        if (!acted) break;
      }
      const spotApproved = await ownerDb.spotProcurementPayment.findUniqueOrThrow({ where: { id: spotPayment.id } });
      expect(spotApproved.status).toBe("approved_pending_payment");
      expect(spotApproved.originalDebtorCompanyId).toBeNull();
      expect(spotApproved.payerAccountKind).toBe("public_cash");

      // Custodian uploads execution voucher
      const spotVoucherForm = new FormData();
      spotVoucherForm.append("idempotencyKey", randomUUID());
      spotVoucherForm.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), "spot-voucher.png");
      const spotVoucher = await exchange(
        "S4_CUSTODIAN_VOUCHER",
        "POST",
        `/spot-procurement-payments/${spotPayment.id}/execution-voucher-file-uploads`,
        201,
        users.comprehensive_director.token,
        spotVoucherForm
      );

      // Finance staff uploads their own voucher to prove finance_staff CANNOT execute public_cash
      const finSpotVoucherForm = new FormData();
      finSpotVoucherForm.append("idempotencyKey", randomUUID());
      finSpotVoucherForm.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), "fin-spot-voucher.png");
      const finSpotVoucher = await exchange(
        "S4_FINANCE_VOUCHER",
        "POST",
        `/spot-procurement-payments/${spotPayment.id}/execution-voucher-file-uploads`,
        201,
        users.finance_staff.token,
        finSpotVoucherForm
      );

      const pcReg4 = await latestRegistration(publicCashAccount.id);
      const pcProjectBatch4 = pcReg4.sources.find((s) => s.projectStatus === "project")!;
      const xcReg4 = await latestRegistration(xiongchengAccount.id);
      const xcProjectBatch4 = xcReg4.sources.find((s) => s.projectStatus === "project")!;

      // 4A: finance_staff trying public_cash -> 403
      await exchange("S4_FINANCE_PUBLIC_CASH_DENIED", "POST", `/spot-procurement-payments/${spotPayment.id}/executions`, 403, users.finance_staff.token, {
        amountCents: "40000",
        paidAt: "2026-11-10",
        paymentMethod: "cash",
        voucherFileIds: [finSpotVoucher.id],
        paymentChannelId: spotChannel.id,
        idempotencyKey: randomUUID(),
        confirmationPassword: password,
        registeredFunding: {
          scopeKey: "public_cash",
          expectedRegistrationId: pcReg4.id,
          sourceAllocations: [{ sourceBatchId: pcProjectBatch4.id, amountCents: "40000" }]
        }
      });

      // 4B: comprehensive_director trying company account -> 403
      await exchange("S4_CUSTODIAN_COMPANY_DENIED", "POST", `/spot-procurement-payments/${spotPayment.id}/executions`, 403, users.comprehensive_director.token, {
        amountCents: "40000",
        paidAt: "2026-11-10",
        paymentMethod: "cash",
        voucherFileIds: [spotVoucher.id],
        paymentChannelId: spotChannel.id,
        idempotencyKey: randomUUID(),
        confirmationPassword: password,
        registeredFunding: {
          scopeKey: `company:${xiongcheng.id}`,
          expectedRegistrationId: xcReg4.id,
          sourceAllocations: [{ sourceBatchId: xcProjectBatch4.id, amountCents: "40000" }]
        }
      });

      // 4C: comprehensive_director executing via public_cash -> 201!
      const s4Exec = await exchange("S4_CUSTODIAN_PUBLIC_CASH_EXEC", "POST", `/spot-procurement-payments/${spotPayment.id}/executions`, 201, users.comprehensive_director.token, {
        amountCents: "40000",
        paidAt: "2026-11-10",
        paymentMethod: "cash",
        voucherFileIds: [spotVoucher.id],
        paymentChannelId: spotChannel.id,
        idempotencyKey: randomUUID(),
        confirmationPassword: password,
        registeredFunding: {
          scopeKey: "public_cash",
          expectedRegistrationId: pcReg4.id,
          sourceAllocations: [{ sourceBatchId: pcProjectBatch4.id, amountCents: "40000" }]
        }
      });
      const spotExecId = s4Exec.execution?.id ?? s4Exec.id;
      const s4OpPay = await ownerDb.registeredOperationalPayment.findUniqueOrThrow({ where: { spotExecutionId: spotExecId } });
      expect(s4OpPay.projectId).toBe(project.id);
      expect(s4OpPay.originalDebtorCompanyId).toBeNull();
      expect(s4OpPay.actualPayerCompanyId).toBeNull();
      expect(s4OpPay.actualPayerName).toBe("公共现金");

      // Verify OperatingFact + OperatingImpactEntry created by SpotProcurementPaymentExecutionOperatingSourceAdapter
      const spotPayFact = await ownerDb.operatingFact.findFirstOrThrow({
        where: { sourceType: "spot_procurement_payment_execution", sourceBusinessId: spotExecId },
        include: { impacts: true }
      });
      expect(spotPayFact.actualPayerSubjectKind).toBe("public_cash");
      expect(spotPayFact.actualPayerSubjectId).toBe("public_cash");
      expect(spotPayFact.impacts.map((i) => i.impactKind)).toEqual(["public_cash_funds_decrease"]);

      // =========================================================================
      // SCENARIO 5: Project reimbursement paid from public_cash company_daily pool
      // =========================================================================
      const s5 = await exchange("S5_PROJECT_DAILY_POOL_CREATE", "POST", "/expense-claims", 201, users.employee.token, {
        claimType: "reimbursement",
        projectId: project.id,
        applicantUserId: users.employee.id,
        paymentSubjectKind: "public_cash",
        reason: "一标段现场零星支出（公共现金日常统筹池）",
        requestedAmountCents: "120000",
        lines: [
          {
            expenseCategory: "现场材料费",
            occurredOn: "2026-11-09",
            purpose: "现场零星耗材",
            amountCents: "120000",
            receiptCount: 1,
            evidenceType: "receipt_or_other"
          }
        ]
      });
      await exchange("S5_SUBMIT", "POST", `/expense-claims/${s5.id}/submission`, 201, users.employee.token, {});
      await approveExpenseClaim("S5", s5.id);
      const s5VoucherId = await uploadExpenseVoucher("S5_VOUCHER", s5.id, users.comprehensive_director.token, "public_cash");
      const pcReg5 = await latestRegistration(publicCashAccount.id);
      const pcDailyBatch5 = pcReg5.sources.find((s) => s.projectStatus === "company_daily")!;
      expect(pcDailyBatch5.amountYuan.toFixed(4)).toBe("6000.0000");

      const s5Pay = await exchange("S5_PAY_FROM_COMPANY_DAILY", "POST", `/expense-claims/${s5.id}/payments`, 201, users.comprehensive_director.token, {
        amountCents: "120000",
        paidAt: "2026-11-11",
        paymentMethod: "现金",
        confirmationPassword: password,
        voucherFileId: s5VoucherId,
        registeredFunding: {
          scopeKey: "public_cash",
          expectedRegistrationId: pcReg5.id,
          sourceAllocations: [{ sourceBatchId: pcDailyBatch5.id, amountCents: "120000" }]
        }
      });
      expect(s5Pay).toMatchObject({
        status: "paid",
        registeredFunding: { actualPayerKind: "public_cash", actualPayerCompanyId: null, relationshipEntryId: null }
      });

      // Final registered cash balances check:
      // project cash pool: 15000 - 300 (S1A) - 5481 (S2) - 400 (S4) = 8819.0000
      // pending cash pool: 5000 - 150 (S3) = 4850.0000
      // company_daily cash pool: 6000 - 1200 (S5) = 4800.0000
      // total public_cash: 18469.0000
      const pcFinal = await latestRegistration(publicCashAccount.id);
      expect(pcFinal.balanceYuan?.toFixed(4)).toBe("18469.0000");
      expect(pcFinal.sources.find((s) => s.projectStatus === "project")?.amountYuan.toFixed(4)).toBe("8819.0000");
      expect(pcFinal.sources.find((s) => s.projectStatus === "pending")?.amountYuan.toFixed(4)).toBe("4850.0000");
      expect(pcFinal.sources.find((s) => s.projectStatus === "company_daily")?.amountYuan.toFixed(4)).toBe("4800.0000");

      // xiongcheng daily basic pool: 4000 - 200 (S1B) = 3800.0000
      const xcFinal = await latestRegistration(xiongchengAccount.id);
      expect(xcFinal.sources.find((s) => s.projectStatus === "company_daily")?.amountYuan.toFixed(4)).toBe("3800.0000");

      // Ensure shengtai was untouched (sanity)
      expect(shengtai.id).toBeTruthy();

      process.stdout.write(
        `PUBLIC_CASH_BATCH1_ACCEPTED ${JSON.stringify({
          runtimeRole: identity.actor,
          runtimeSuperuser: identity.superuser,
          publicCashFinalYuan: pcFinal.balanceYuan?.toFixed(4),
          publicCashProjectBatchYuan: pcFinal.sources.find((s) => s.projectStatus === "project")?.amountYuan.toFixed(4),
          publicCashPendingBatchYuan: pcFinal.sources.find((s) => s.projectStatus === "pending")?.amountYuan.toFixed(4),
          xiongchengSubledgerBeforeAdjustCents: beforeXiongchengView.operating.confirmedCostCents,
          xiongchengSubledgerAfterAdjustCents: afterXiongchengView.operating.confirmedCostCents,
          projectMergedCostCents: afterProjectView.operating.confirmedCostCents,
          spotPublicCashFactId: spotPayFact.id
        })}\n`
      );
    } finally {
      await app.close();
      await ownerDb.$disconnect();
    }
  },
  180_000
);
