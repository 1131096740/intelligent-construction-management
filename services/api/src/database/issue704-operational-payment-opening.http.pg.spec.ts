import "reflect-metadata";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import { randomUUID } from "node:crypto";
import { AppModule } from "../app.module";
import { apiJsonReplacer } from "../api-json-replacer";
import { PrismaService } from "./prisma.service";
import { ExpenseClaimPaymentRefundService } from "../expense-claim/expense-claim-payment-refund.service";
import { OperatingLedgerService } from "../operating-ledger/operating-ledger.service";
import { mapOperatingSourceSnapshot, OperatingSourceAdapterRegistry } from "../operating-ledger/operating-source-adapter";
import { OperatingSourceReplayService } from "../operating-ledger/operating-source-replay.service";
import { createApiValidationPipe } from "../validation/api-validation";

const acceptance = process.env.ISSUE704_OPERATIONAL_OPENING_PG16_RUN === "1" ? test : test.skip;
const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAen63NgAAAAASUVORK5CYII=",
  "base64"
);

acceptance(
  "Issue #704 real PG16 (non-superuser) full-chain verification: LXFY/BX/LXFK/JK included_in_opening, 3-state guards, operating ledger, history details, refund & replay",
  async () => {
    const runtimeUrl = new URL(process.env.DATABASE_URL ?? "");
    const ownerUrl = new URL(process.env.ISSUE704_OWNER_URL ?? "");
    if (
      process.env.NODE_ENV !== "test" ||
      runtimeUrl.hostname !== "127.0.0.1" ||
      ownerUrl.hostname !== "127.0.0.1" ||
      runtimeUrl.username !== "jg_task01_runtime" ||
      !runtimeUrl.port ||
      process.env.FILE_STORAGE_DRIVER !== "local" ||
      !process.env.FILE_STORAGE_ROOT
    ) {
      throw new Error("ISSUE704_REQUIRES_ISOLATED_PG16");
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
      const operatingLedger = app.get(OperatingLedgerService);
      const operatingRegistry = app.get(OperatingSourceAdapterRegistry);
      const replay = app.get(OperatingSourceReplayService);

      // 0. Prove NestJS runtime operates as restricted non-superuser role
      const [identity] = await db.$queryRaw<Array<{ actor: string; superuser: boolean }>>`
        SELECT current_user::text AS actor,
               (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser
      `;
      expect(identity).toEqual({ actor: "jg_task01_runtime", superuser: false });

      const suffix = randomUUID().slice(0, 8);
      const password = `Pw-${randomUUID()}`;
      const passwordHash = await hash(password, 4);
      const effectiveFrom = new Date("2026-01-01T00:00:00.000Z");

      // Seed project first, then enable operatingLedgerEffectiveDate after affiliate & companies
      const project = await ownerDb.project.create({
        data: {
          code: `JGXM-704-${suffix}`,
          name: "一标段（#704历史核销真库验证）",
          isActive: true
        }
      });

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

      const users: Record<string, { id: string; phone: string; name: string; token: string }> = {};
      for (const [index, spec] of roleSpecs.entries()) {
        const phone = `187${String(10000000 + index * 97 + (Number.parseInt(suffix.slice(0, 4), 16) % 80)).slice(0, 8)}`;
        const user = await ownerDb.user.create({
          data: { name: `测试${spec.name}`, phone, passwordHash, mustChangePassword: false, isActive: true }
        });
        const pos = await ownerDb.position.upsert({
          where: { key: spec.key },
          update: {},
          create: { key: spec.key, name: spec.name }
        });
        await ownerDb.userPosition.create({
          data: { userId: user.id, positionId: pos.id, projectId: spec.projectScoped ? project.id : null }
        });
        if (spec.key === "finance_staff") {
          await ownerDb.userPosition.create({
            data: { userId: user.id, positionId: pos.id, projectId: project.id }
          });
        }
        users[spec.key] = { id: user.id, phone, name: user.name, token: "" };
      }

      // Affiliate (construction enterprise) + 3 companies (A, B, UnknownBalance)
      const affiliate = await ownerDb.businessParty.create({
        data: {
          name: "云南建工总包",
          normalizedName: `aff-704-${suffix}`,
          unifiedSocialCreditCode: `91530100MA${suffix.slice(0, 8).toUpperCase()}`,
          createdByUserId: users.chairman!.id
        }
      });
      const affiliateVersion = await ownerDb.businessPartyVersion.create({
        data: {
          businessPartyId: affiliate.id,
          versionNo: 1,
          snapshot: { name: affiliate.name },
          createdByUserId: users.chairman!.id
        }
      });
      await ownerDb.projectAffiliateAssignment.create({
        data: {
          projectId: project.id,
          businessPartyId: affiliate.id,
          businessPartyVersionId: affiliateVersion.id,
          affiliateNameSnapshot: affiliate.name,
          affiliateCreditCodeSnapshot: affiliate.unifiedSocialCreditCode,
          effectiveFrom,
          changeReason: "Issue #704 真库验证",
          assignedByUserId: users.chairman!.id
        }
      });

      const createCompany = async (label: string, usccSuffix: string) => {
        const company = await ownerDb.companyEntity.create({
          data: {
            name: `${label}-${suffix}`,
            unifiedSocialCreditCode: `91530100704${usccSuffix}`,
            currentVersionNo: 1,
            dataStatus: "complete",
            isActive: true
          }
        });
        const version = await ownerDb.companyEntityVersion.create({
          data: {
            companyEntityId: company.id,
            versionNo: 1,
            name: company.name,
            unifiedSocialCreditCode: company.unifiedSocialCreditCode,
            isActive: true,
            action: "test_master",
            actorUserId: users.chairman!.id
          }
        });
        await ownerDb.projectParticipatingCompany.create({
          data: {
            projectId: project.id,
            companyEntityId: company.id,
            companyEntityVersionId: version.id,
            companyNameSnapshot: company.name,
            companyCreditCodeSnapshot: company.unifiedSocialCreditCode,
            effectiveFrom,
            changeReason: "Issue #704 真库验证",
            addedByUserId: users.chairman!.id
          }
        });
        return company;
      };

      const companyA = await createCompany("甲建设公司", "000001A");
      const companyB = await createCompany("乙工程公司", "000002B");
      const companyUnknown = await createCompany("丙待核对公司", "000003C");

      await ownerDb.project.update({
        where: { id: project.id },
        data: { operatingLedgerEffectiveDate: effectiveFrom }
      });

      const httpJson = async (
        method: string,
        path: string,
        token: string | undefined,
        body?: unknown,
        expectedStatus?: number
      ) => {
        const res = await fetch(`${base}${path}`, {
          method,
          headers: {
            ...(token ? { authorization: `Bearer ${token}` } : {}),
            ...(body !== undefined ? { "content-type": "application/json" } : {})
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {})
        });
        const text = await res.text();
        let parsed: unknown = text;
        try {
          parsed = text ? JSON.parse(text) : null;
        } catch {
          parsed = text;
        }
        if (expectedStatus !== undefined && res.status !== expectedStatus) {
          throw new Error(`${method} ${path} expected ${expectedStatus}, got ${res.status}: ${text}`);
        }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return { status: res.status, body: parsed as any };
      };

      const uploadFile = async (path: string, token: string, filename = "voucher.png") => {
        const form = new FormData();
        form.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), filename);
        const res = await fetch(`${base}${path}`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
          body: form
        });
        const text = await res.text();
        if (res.status !== 201) {
          throw new Error(`UPLOAD ${path} got ${res.status}: ${text}`);
        }
        return JSON.parse(text) as { id: string };
      };

      // Login all actors & upload signatures for approvers
      for (const spec of roleSpecs) {
        const login = await httpJson("POST", "/auth/login", undefined, { phone: users[spec.key]!.phone, password }, 201);
        users[spec.key]!.token = login.body.tokens.accessToken;
        if (["comprehensive_director", "project_manager", "finance_director", "deputy_general_manager", "chairman", "material_director"].includes(spec.key)) {
          await uploadFile("/me/signature/canvas", users[spec.key]!.token, "sig.png");
        }
      }

      // Register fund accounts with asOfDate = 2026-12-07
      const asOfDate = "2026-12-07";
      const publicCashAccount = await ownerDb.registeredFundAccount.create({
        data: {
          scopeKey: "public_cash",
          kind: "public_cash",
          companyEntityId: null,
          writeRevision: 1,
          publicCashCustody: {
            create: {
              currentCustodianId: users.comprehensive_director!.id,
              initialCustodianId: users.comprehensive_director!.id,
              initialIdempotencyKey: randomUUID(),
              initialRevision: 1
            }
          }
        }
      });
      const cashOpening = await ownerDb.fundAccountBalanceRegistration.create({
        data: {
          accountId: publicCashAccount.id,
          version: 1,
          kind: "opening",
          status: "confirmed",
          balanceYuan: "10000.0000",
          asOfDate,
          evidenceReference: "2026-12-07现金盘点表",
          reconciliationNote: "盘点准确",
          reason: "期初余额登记",
          idempotencyKey: `opening-cash-${suffix}`,
          payloadFingerprint: "a".repeat(64),
          createdByUserId: users.comprehensive_director!.id,
          confirmedByUserId: users.comprehensive_director!.id,
          confirmedAt: new Date("2026-12-07T08:00:00.000Z"),
          sources: {
            create: [
              {
                lineNo: 1,
                sourceStatus: "known",
                sourceName: "现金备用金",
                projectStatus: "company_daily",
                projectId: null,
                amountYuan: "10000.0000"
              }
            ]
          }
        },
        include: { sources: true }
      });

      const compAOpening = (
        await httpJson(
          "POST",
          "/fund-accounts/openings",
          users.finance_staff!.token,
          {
            scopeKey: `company:${companyA.id}`,
            balanceYuan: "50000.0000",
            asOfDate,
            evidenceReference: "甲公司12-07对账单",
            reconciliationNote: "余额准确",
            reason: "甲公司期初",
            idempotencyKey: `opening-compA-${suffix}`,
            sources: [{ amountYuan: "50000.0000", sourceStatus: "known", sourceName: "甲公司基本户", projectStatus: "company_daily", projectId: null }]
          },
          201
        )
      ).body;

      const compBOpening = (
        await httpJson(
          "POST",
          "/fund-accounts/openings",
          users.finance_staff!.token,
          {
            scopeKey: `company:${companyB.id}`,
            balanceYuan: "30000.0000",
            asOfDate,
            evidenceReference: "乙公司12-07对账单",
            reconciliationNote: "余额准确",
            reason: "乙公司期初",
            idempotencyKey: `opening-compB-${suffix}`,
            sources: [{ amountYuan: "30000.0000", sourceStatus: "known", sourceName: "乙公司基本户", projectStatus: "company_daily", projectId: null }]
          },
          201
        )
      ).body;

      const compUnknownOpening = (
        await httpJson(
          "POST",
          "/fund-accounts/openings",
          users.finance_staff!.token,
          {
            scopeKey: `company:${companyUnknown.id}`,
            balanceYuan: null,
            asOfDate,
            evidenceReference: "丙公司待核对",
            reconciliationNote: "余额暂未知",
            reason: "丙公司期初未知余额",
            idempotencyKey: `opening-compU-${suffix}`,
            sources: []
          },
          201
        )
      ).body;

      const tryGetJson = async (path: string, token: string) => {
        const res = await fetch(`${base}${path}`, {
          method: "GET",
          signal: AbortSignal.timeout(20_000),
          headers: { authorization: `Bearer ${token}` }
        });
        if (res.status === 403 || res.status === 404) return null;
        if (res.status !== 200) {
          throw new Error(`GET ${path} expected 200, got ${res.status}: ${await res.text()}`);
        }
        return res.json();
      };

      // Helper to approve an expense claim through all actionable duties
      const approveExpenseClaim = async (claimId: string) => {
        const approverKeys = ["project_manager", "comprehensive_director", "finance_director", "deputy_general_manager", "chairman"];
        for (let round = 0; round < 10; round += 1) {
          let progressed = false;
          for (const key of approverKeys) {
            const detail = await tryGetJson(`/expense-claims/${claimId}`, users[key]!.token);
            if (!detail) continue;
            if (["approved_pending_payment", "approved_pending_disbursement", "paid", "disbursed"].includes(detail.status)) {
              return detail;
            }
            const duty = detail.approval?.actionableDuties?.[0];
            if (duty) {
              const isSelfReview = detail.handledByUserId === users[key]!.id;
              await httpJson(
                "POST",
                `/expense-claims/${claimId}/approval`,
                users[key]!.token,
                {
                  decision: "approve",
                  approvalInstanceId: detail.approval.approvalInstanceId,
                  approvalDutyIndex: duty.index,
                  ...(isSelfReview ? { selfReviewReason: "测试自审确认", confirmationPassword: password } : {})
                },
                201
              );
              progressed = true;
            }
          }
          if (!progressed) break;
        }
        return (await httpJson("GET", `/expense-claims/${claimId}`, users.chairman!.token, undefined, 200)).body;
      };

      // =========================================================================
      // CASE 1: LXFY 600.00 元（公共现金、付款日 2026-11-03 < 2026-12-07）
      // =========================================================================
      const lxfy = (
        await httpJson(
          "POST",
          "/expense-claims",
          users.employee!.token,
          {
            claimType: "incidental_expense",
            incidentalExpenseCategory: "temporary_service",
            applicantUserId: users.employee!.id,
            projectId: project.id,
            paymentSubjectKind: "public_cash",
            payeeName: "工地保洁服务部",
            requestedAmountCents: "60000",
            reason: "LXFY-20261103-001 历史零星费用"
          },
          201
        )
      ).body;
      await httpJson("POST", `/expense-claims/${lxfy.id}/submission`, users.employee!.token, {}, 201);
      const approvedLxfy = await approveExpenseClaim(lxfy.id);
      expect(approvedLxfy.status).toBe("approved_pending_payment");

      const lxfyVoucher = await uploadFile(`/expense-claims/${lxfy.id}/payment-voucher-file-uploads?scopeKey=public_cash`, users.comprehensive_director!.token, "lxfy-voucher.png");

      // Fool-proof 1a: included_in_opening with non-empty sourceAllocations -> 400
      await httpJson(
        "POST",
        `/expense-claims/${lxfy.id}/payments`,
        users.comprehensive_director!.token,
        {
          amountCents: "60000",
          paidAt: "2026-11-03",
          paymentMethod: "现金",
          voucherFileId: lxfyVoucher.id,
          confirmationPassword: password,
          registeredFunding: {
            scopeKey: "public_cash",
            expectedRegistrationId: cashOpening.id,
            openingTreatment: "included_in_opening",
            openingReason: "12月7日前已付",
            sourceAllocations: [{ sourceBatchId: cashOpening.sources[0].id, amountCents: "60000" }]
          }
        },
        400
      );

      // Fool-proof 1b: paidAt < asOfDate with not_included -> 409
      await httpJson(
        "POST",
        `/expense-claims/${lxfy.id}/payments`,
        users.comprehensive_director!.token,
        {
          amountCents: "60000",
          paidAt: "2026-11-03",
          paymentMethod: "现金",
          voucherFileId: lxfyVoucher.id,
          confirmationPassword: password,
          registeredFunding: {
            scopeKey: "public_cash",
            expectedRegistrationId: cashOpening.id,
            openingTreatment: "not_included",
            sourceAllocations: [{ sourceBatchId: cashOpening.sources[0].id, amountCents: "60000" }]
          }
        },
        409
      );

      // Fool-proof 1c: paidAt > asOfDate with included_in_opening -> 409
      await httpJson(
        "POST",
        `/expense-claims/${lxfy.id}/payments`,
        users.comprehensive_director!.token,
        {
          amountCents: "60000",
          paidAt: "2026-12-08",
          paymentMethod: "现金",
          voucherFileId: lxfyVoucher.id,
          confirmationPassword: password,
          registeredFunding: {
            scopeKey: "public_cash",
            expectedRegistrationId: cashOpening.id,
            openingTreatment: "included_in_opening",
            openingReason: "尝试超核对日核销",
            sourceAllocations: []
          }
        },
        409
      );

      // Happy path: LXFY included_in_opening via public_cash
      const lxfyPay = (
        await httpJson(
          "POST",
          `/expense-claims/${lxfy.id}/payments`,
          users.comprehensive_director!.token,
          {
            amountCents: "60000",
            paidAt: "2026-11-03",
            paymentMethod: "现金",
            voucherFileId: lxfyVoucher.id,
            confirmationPassword: password,
            note: "历史线下现金支付核销",
            registeredFunding: {
              scopeKey: "public_cash",
              expectedRegistrationId: cashOpening.id,
              openingTreatment: "included_in_opening",
              openingReason: "2026-12-07盘点前公共现金已付讫",
              openingEvidence: "现金日记账第3页",
              sourceAllocations: []
            }
          },
          201
        )
      ).body;
      expect(lxfyPay.status).toBe("paid");
      expect(lxfyPay.paidAmountCents).toBe("60000");

      const lxfyOpPay = await ownerDb.registeredOperationalPayment.findUniqueOrThrow({
        where: { expenseExecutionId: lxfyPay.id }
      });
      expect(lxfyOpPay.openingTreatment).toBe("included_in_opening");
      expect(lxfyOpPay.registrationId).toBeNull();
      expect(lxfyOpPay.previousRegistrationId).toBe(cashOpening.id);
      expect(await ownerDb.registeredOperationalPaymentAllocation.count({ where: { paymentId: lxfyOpPay.id } })).toBe(0);
      expect(await ownerDb.$queryRaw<Array<{ cnt: bigint }>>`SELECT count(*)::bigint AS cnt FROM public.jg_expense_public_cash_voucher_witness`).toEqual([{ cnt: 0n }]);

      // DB trigger blocks inserting allocation for included_in_opening operational payment
      await expect(
        ownerDb.registeredOperationalPaymentAllocation.create({
          data: { paymentId: lxfyOpPay.id, sourceBatchId: cashOpening.sources[0].id, amountCents: 60000n }
        })
      ).rejects.toThrow();

      // Verify LXFY operating facts: cost = 60000 once, payable_decrease = 60000, NO public_cash_funds_decrease
      const lxfyFacts = await ownerDb.operatingFact.findMany({
        where: { sourceBusinessId: { in: [lxfy.id, lxfyPay.id] } },
        include: { impacts: true }
      });
      expect(lxfyFacts).toHaveLength(2);
      const lxfyExecFact = lxfyFacts.find((f) => f.sourceBusinessId === lxfyPay.id)!;
      expect(lxfyExecFact.impacts.map((i) => i.impactKind)).toEqual(["payable_decrease"]);

      // =========================================================================
      // CASE 2: BX 报销（甲/乙两家公司对公户、付款日早于 2026-12-07）
      // =========================================================================
      const createAndApproveBx = async (
        companyId: string,
        amountCents: string,
        reason: string,
        applicantKey: "employee" | "material_staff" = "employee"
      ) => {
        const applicant = users[applicantKey]!;
        const bx = (
          await httpJson(
            "POST",
            "/expense-claims",
            applicant.token,
            {
              claimType: "reimbursement",
              applicantUserId: applicant.id,
              projectId: project.id,
              companyEntityId: companyId,
              requestedAmountCents: amountCents,
              reason,
              lines: [
                {
                  expenseCategory: "办公费",
                  occurredOn: "2026-10-20",
                  purpose: reason,
                  amountCents,
                  receiptCount: 1,
                  evidenceType: "invoice"
                }
              ]
            },
            201
          )
        ).body;
        await httpJson("POST", `/expense-claims/${bx.id}/submission`, applicant.token, {}, 201);
        const approved = await approveExpenseClaim(bx.id);
        expect(approved.status).toBe("approved_pending_payment");
        return bx;
      };

      const bx1 = await createAndApproveBx(companyA.id, "150000", "BX-20261027-002 甲公司历史报销");
      const bx2 = await createAndApproveBx(companyB.id, "230000", "BX-20261102-001 乙公司历史报销");

      const bx1Voucher = await uploadFile(`/expense-claims/${bx1.id}/payment-voucher-file-uploads`, users.finance_staff!.token, "bx1.png");
      const bx2Voucher = await uploadFile(`/expense-claims/${bx2.id}/payment-voucher-file-uploads`, users.finance_staff!.token, "bx2.png");

      const bx1Pay = (
        await httpJson(
          "POST",
          `/expense-claims/${bx1.id}/payments`,
          users.finance_staff!.token,
          {
            amountCents: "150000",
            paidAt: "2026-10-27",
            paymentMethod: "银行转账",
            voucherFileId: bx1Voucher.id,
            confirmationPassword: password,
            registeredFunding: {
              scopeKey: `company:${companyA.id}`,
              expectedRegistrationId: compAOpening.id,
              openingTreatment: "included_in_opening",
              openingReason: "12月7日前甲公司对公户已付",
              openingEvidence: "甲银行回单002",
              sourceAllocations: []
            }
          },
          201
        )
      ).body;
      expect(bx1Pay.status).toBe("paid");

      const bx2Pay = (
        await httpJson(
          "POST",
          `/expense-claims/${bx2.id}/payments`,
          users.finance_staff!.token,
          {
            amountCents: "230000",
            paidAt: "2026-11-02",
            paymentMethod: "银行转账",
            voucherFileId: bx2Voucher.id,
            confirmationPassword: password,
            registeredFunding: {
              scopeKey: `company:${companyB.id}`,
              expectedRegistrationId: compBOpening.id,
              openingTreatment: "included_in_opening",
              openingReason: "12月7日前乙公司对公户已付",
              openingEvidence: "乙银行回单001",
              sourceAllocations: []
            }
          },
          201
        )
      ).body;
      expect(bx2Pay.status).toBe("paid");

      // Both BX claims generated final payment archived PDFs
      const finalPdfs = await ownerDb.pdfDocument.findMany({
        where: { businessType: "expense_claim", businessId: { in: [bx1.id, bx2.id] }, templateKey: "expense_claim_final_payment_a5" }
      });
      expect(finalPdfs).toHaveLength(2);

      // Both BX executions emitted ONLY payable_decrease (0 company_project_funds_decrease)
      const bxExecFacts = await ownerDb.operatingFact.findMany({
        where: { sourceBusinessId: { in: [bx1Pay.id, bx2Pay.id] } },
        include: { impacts: true }
      });
      expect(bxExecFacts).toHaveLength(2);
      for (const f of bxExecFacts) {
        expect(f.impacts.map((i) => i.impactKind)).toEqual(["payable_decrease"]);
      }

      // =========================================================================
      // CASE 3: LXFK 零星材料付款（公共现金、付款日 2026-11-05 < 2026-12-07）
      // =========================================================================
      const spotProc = await ownerDb.spotProcurement.create({
        data: {
          code: `LXCG-704-${suffix}`,
          projectId: project.id,
          status: "approved_in_progress",
          applicantUserId: users.material_staff!.id,
          handlerUserId: users.material_staff!.id
        }
      });
      const spotVer = await ownerDb.spotProcurementVersion.create({
        data: {
          procurementId: spotProc.id,
          versionNo: 1,
          status: "approved",
          reason: "Issue #704 零星材料历史核销验证",
          createdByUserId: users.material_staff!.id,
          handlerUserId: users.material_staff!.id,
          applicationDepartmentSnapshot: "物资部",
          applicationNameSnapshot: users.material_staff!.name,
          purchaserNameSnapshot: users.material_staff!.name,
          purchaserDepartmentNameSnapshot: "物资部",
          estimatedTotalAmount: "880.0000",
          submittedAt: effectiveFrom,
          approvedAt: effectiveFrom
        }
      });
      await ownerDb.spotProcurement.update({ where: { id: spotProc.id }, data: { currentVersionId: spotVer.id } });
      const spotLine = await ownerDb.spotProcurementLine.create({
        data: {
          versionId: spotVer.id,
          sortOrder: 1,
          materialName: "施工辅材",
          specification: "标准",
          unit: "批",
          quantity: "1.000000",
          estimatedUnitPrice: "880.0000",
          estimatedAmount: "880.0000"
        }
      });
      const spotPay = await ownerDb.spotProcurementPayment.create({
        data: {
          code: `LXFK-704-${suffix}`,
          projectId: project.id,
          procurementId: spotProc.id,
          procurementVersionId: spotVer.id,
          handlerUserId: users.material_staff!.id,
          createdByUserId: users.material_staff!.id,
          draftOrigin: "direct_v2",
          paymentType: "company_direct",
          payerAccountKind: "public_cash",
          merchantNameSnapshot: "五金辅材店",
          payeeNameSnapshot: "五金辅材店",
          settlementAmountCents: 88000n,
          approvalAmountCents: 88000n,
          companyPaymentAmountCents: 88000n,
          paidAmountCents: 0n,
          approvedAt: new Date("2026-11-04T02:00:00.000Z"),
          status: "approved_pending_payment"
        }
      });
      await ownerDb.spotProcurementPaymentLine.create({
        data: {
          paymentId: spotPay.id,
          procurementVersionId: spotVer.id,
          procurementLineId: spotLine.id,
          sortOrder: 1,
          approvedQuantitySnapshot: "1.000000",
          paymentQuantity: "1.000000",
          unitPrice: "880.000000",
          amountCents: 88000n,
          expectedInvoiceCondition: "no_invoice"
        }
      });
      await ownerDb.spotProcurementPaymentMethodOption.create({
        data: {
          paymentId: spotPay.id,
          paymentMethod: "cash",
          sortOrder: 1
        }
      });
      const spotChannel = await ownerDb.spotProcurementPaymentChannel.create({
        data: {
          paymentId: spotPay.id,
          channelType: "cash",
          channelNote: "现场现金收款",
          isPrimary: true,
          sortOrder: 1
        }
      });
      await ownerDb.spotProcurementPayment.update({
        where: { id: spotPay.id },
        data: { primaryPaymentChannelId: spotChannel.id }
      });
      await ownerDb.projectMember.create({
        data: { projectId: project.id, userId: users.finance_director!.id, positionKey: "finance_director" }
      });
      await replay.replaySource(
        { projectId: project.id, sourceType: "spot_procurement_payment_approval", sourceBusinessId: spotPay.id },
        users.finance_director!.id
      );
      const spotVoucher = await uploadFile(`/spot-procurement-payments/${spotPay.id}/execution-voucher-file-uploads`, users.comprehensive_director!.token, "spot-voucher.png");

      const spotExecRes = (
        await httpJson(
          "POST",
          `/spot-procurement-payments/${spotPay.id}/executions`,
          users.comprehensive_director!.token,
          {
            amountCents: "88000",
            paidAt: "2026-11-05",
            paymentMethod: "cash",
            paymentChannelId: spotChannel.id,
            voucherFileIds: [spotVoucher.id],
            idempotencyKey: `spot-opening-${suffix}`,
            confirmationPassword: password,
            registeredFunding: {
              scopeKey: "public_cash",
              expectedRegistrationId: cashOpening.id,
              openingTreatment: "included_in_opening",
              openingReason: "12月7日前公共现金支付零星辅材",
              sourceAllocations: []
            }
          },
          201
        )
      ).body;
      expect(spotExecRes.execution.id).toBeTruthy();
      expect(spotExecRes.execution.registeredFunding?.openingTreatment).toBe("included_in_opening");
      const spotOpPay = await ownerDb.registeredOperationalPayment.findUniqueOrThrow({
        where: { spotExecutionId: spotExecRes.execution.id }
      });
      expect(spotOpPay.openingTreatment).toBe("included_in_opening");
      expect(spotOpPay.registrationId).toBeNull();
      expect(spotOpPay.previousRegistrationId).toBe(cashOpening.id);
      const spotPayAfter = await ownerDb.spotProcurementPayment.findUniqueOrThrow({ where: { id: spotPay.id } });
      expect(spotPayAfter.status).toBe("paid");
      expect(spotPayAfter.paidAmountCents).toBe(88000n);
      expect(await ownerDb.operatingFact.count({ where: { sourceType: "spot_procurement_payment_execution", sourceBusinessId: spotExecRes.execution.id } })).toBe(0);

      // =========================================================================
      // CASE 4: JK 员工暂支放款（甲公司 + 丙未知余额账户，付款日早于 2026-12-07）
      // =========================================================================
      const createAndApproveLoan = async (amountCents: string, reason: string) => {
        const loan = (
          await httpJson(
            "POST",
            "/expense-claims",
            users.employee!.token,
            {
              claimType: "loan",
              applicantUserId: users.employee!.id,
              loanFundingChannel: "company",
              projectId: project.id,
              requestedAmountCents: amountCents,
              reason
            },
            201
          )
        ).body;
        await httpJson("POST", `/expense-claims/${loan.id}/submission`, users.employee!.token, {}, 201);
        const approved = await approveExpenseClaim(loan.id);
        expect(approved.status).toBe("approved_pending_disbursement");
        return loan;
      };

      const jk1 = await createAndApproveLoan("200000", "JK-20261110-001 历史公司暂支");
      const jk2 = await createAndApproveLoan("50000", "JK-20261112-002 未知余额账户历史暂支");

      const jk1Voucher = await uploadFile(`/expense-claims/${jk1.id}/disbursement-voucher-file-uploads`, users.finance_staff!.token, "jk1.png");
      const jk2Voucher = await uploadFile(`/expense-claims/${jk2.id}/disbursement-voucher-file-uploads`, users.finance_staff!.token, "jk2.png");

      const jk1Disb = (
        await httpJson(
          "POST",
          `/expense-claims/${jk1.id}/disbursements`,
          users.finance_staff!.token,
          {
            amountCents: "200000",
            paidAt: "2026-11-10",
            paymentMethod: "银行转账",
            voucherFileId: jk1Voucher.id,
            confirmationPassword: password,
            registeredFunding: {
              scopeKey: `company:${companyA.id}`,
              expectedRegistrationId: compAOpening.id,
              openingTreatment: "included_in_opening",
              openingReason: "12月7日前甲公司已放款",
              openingEvidence: "转账回单JK1",
              sourceAllocations: []
            }
          },
          201
        )
      ).body;
      expect(jk1Disb.status).toBe("disbursed");

      // Unknown balance account allows included_in_opening
      const jk2Disb = (
        await httpJson(
          "POST",
          `/expense-claims/${jk2.id}/disbursements`,
          users.finance_staff!.token,
          {
            amountCents: "50000",
            paidAt: "2026-11-12",
            paymentMethod: "银行转账",
            voucherFileId: jk2Voucher.id,
            confirmationPassword: password,
            registeredFunding: {
              scopeKey: `company:${companyUnknown.id}`,
              expectedRegistrationId: compUnknownOpening.id,
              openingTreatment: "included_in_opening",
              openingReason: "丙公司未知余额账户历史放款核销",
              sourceAllocations: []
            }
          },
          201
        )
      ).body;
      expect(jk2Disb.status).toBe("disbursed");

      // Employee loan account balance reflects both disbursements (250000n)
      const loanAccount = await ownerDb.employeeProjectLoanAccount.findUniqueOrThrow({
        where: { borrowerKey_scopeKey: { borrowerKey: `user:${users.employee!.id}`, scopeKey: `project:${project.id}` } }
      });
      expect(loanAccount.balanceAmountCents).toBe(250000n);
      expect(loanAccount.fundedAmountCents).toBe(250000n);

      // JK-1 operating ledger has receivable_increase ONLY (no company_project_funds_decrease)
      const jk1Fact = await ownerDb.operatingFact.findUniqueOrThrow({
        where: { sourceType_sourceBusinessId: { sourceType: "employee_project_loan_entry", sourceBusinessId: jk1Disb.id } },
        include: { impacts: true }
      });
      expect(jk1Fact.impacts.map((i) => i.impactKind)).toEqual(["receivable_increase"]);

      // DB trigger blocks post-asOfDate included_in_opening loan entry
      await expect(
        ownerDb.employeeProjectLoanEntry.create({
          data: {
            loanAccountId: loanAccount.id,
            sequenceNo: 99n,
            entryType: "disbursement",
            amountCents: 1000n,
            balanceDeltaCents: 1000n,
            fundingChannel: "company",
            fundAccountId: compAOpening.accountId,
            fundRegistrationId: null,
            openingTreatment: "included_in_opening",
            previousFundRegistrationId: compAOpening.id,
            openingReason: "超期测试",
            occurredAt: new Date("2026-12-09T00:00:00.000Z"),
            createdByUserId: users.finance_staff!.id
          }
        })
      ).rejects.toThrow(/asOfDate/);

      // =========================================================================
      // VERIFY ZERO BALANCE CHANGE ACROSS ALL 4 ACCOUNTS
      // =========================================================================
      const checkAccountUnchanged = async (scopeKey: string, expectedBalance: string | null) => {
        const acc = await ownerDb.registeredFundAccount.findUniqueOrThrow({
          where: { scopeKey },
          include: { registrations: { orderBy: { version: "desc" } } }
        });
        expect(acc.registrations).toHaveLength(1);
        expect(acc.registrations[0]!.balanceYuan?.toFixed(4) ?? null).toBe(expectedBalance);
      };
      await checkAccountUnchanged("public_cash", "10000.0000");
      await checkAccountUnchanged(`company:${companyA.id}`, "50000.0000");
      await checkAccountUnchanged(`company:${companyB.id}`, "30000.0000");
      await checkAccountUnchanged(`company:${companyUnknown.id}`, null);

      // =========================================================================
      // CASE 5: Same-day paidAt === asOfDate (2026-12-07) allows not_included debit
      // =========================================================================
      const bxSameDay = await createAndApproveBx(companyB.id, "10000", "同日盘点后实付验证", "material_staff");
      const bxSameDayVoucher = await uploadFile(`/expense-claims/${bxSameDay.id}/payment-voucher-file-uploads`, users.finance_staff!.token, "bx-sameday.png");
      const bxSameDayPay = (
        await httpJson(
          "POST",
          `/expense-claims/${bxSameDay.id}/payments`,
          users.finance_staff!.token,
          {
            amountCents: "10000",
            paidAt: "2026-12-07",
            paymentMethod: "银行转账",
            voucherFileId: bxSameDayVoucher.id,
            confirmationPassword: password,
            registeredFunding: {
              scopeKey: `company:${companyB.id}`,
              expectedRegistrationId: compBOpening.id,
              openingTreatment: "not_included",
              sourceAllocations: [{ sourceBatchId: compBOpening.sources[0].id, amountCents: "10000" }]
            }
          },
          201
        )
      ).body;
      expect(bxSameDayPay.status).toBe("paid");
      const compBAfterSameDay = await ownerDb.registeredFundAccount.findUniqueOrThrow({
        where: { scopeKey: `company:${companyB.id}` },
        include: { registrations: { orderBy: { version: "desc" } } }
      });
      expect(compBAfterSameDay.registrations).toHaveLength(2);
      expect(compBAfterSameDay.registrations[0]!.balanceYuan!.toFixed(4)).toBe("29900.0000");

      // =========================================================================
      // CASE 6: Fund account ledger details include all included_in_opening items
      // =========================================================================
      type LedgerEntryView = {
        includedInOpening?: boolean;
        businessKind: string;
        affectsBalance: boolean;
        direction: string;
        changeYuan: string | null;
        detailPath: string | null;
      };
      type FundAccountView = { scopeKey: string; ledgerEntries?: LedgerEntryView[] };
      const fundAccountsView = (await httpJson("GET", "/fund-accounts", users.finance_director!.token, undefined, 200)).body as {
        accounts: FundAccountView[];
      };
      const cashLedger = fundAccountsView.accounts.find((a) => a.scopeKey === "public_cash")?.ledgerEntries ?? [];
      const cashOpeningItems = cashLedger.filter((e) => e.includedInOpening);
      expect(cashOpeningItems.map((e) => e.businessKind).sort()).toEqual([
        "incidental_expense",
        "spot_procurement_payment"
      ]);
      for (const item of cashOpeningItems) {
        expect(item.affectsBalance).toBe(false);
        expect(item.direction).toBe("none");
        expect(item.changeYuan).toBeNull();
        expect(item.detailPath).toBeTruthy();
      }

      const compALedger = fundAccountsView.accounts.find((a) => a.scopeKey === `company:${companyA.id}`)?.ledgerEntries ?? [];
      const compAOpeningItems = compALedger.filter((e) => e.includedInOpening);
      expect(compAOpeningItems.map((e) => e.businessKind).sort()).toEqual([
        "employee_loan_disbursement",
        "expense_reimbursement"
      ]);

      // =========================================================================
      // CASE 7: Post-hoc refund on included_in_opening LXFY + compareProject = 0 diffs
      // =========================================================================
      const refundService = app.get(ExpenseClaimPaymentRefundService);
      const refundRes = await refundService.recordRefund(lxfy.id, lxfyPay.id, users.finance_staff!.id, {
        amountCents: "10000",
        receivedAt: "2026-12-09",
        reason: "历史零星费用部分退款",
        accountScopeKey: `company:${companyA.id}`,
        idempotencyKey: `refund-lxfy-${suffix}`
      });
      expect(refundRes.refundedCents).toBe("10000");
      expect(refundRes.remainingPayableCents).toBe("10000");

      // Replay-compare all domain operating adapters against persisted OperatingFacts (0 missing, 0 unexpected, 0 impact/snapshot diff)
      const domainSourceTypes = new Set([
        "expense_claim_approval",
        "expense_claim_payment_execution",
        "employee_project_loan_entry",
        "spot_procurement_payment_approval",
        "spot_procurement_payment_execution",
        "payment_execution_refund"
      ]);
      const replayResult = await db.$transaction(async (tx) => {
        const actualFacts = await operatingLedger.readFactsInTransaction(tx, project.id, users.finance_director!.id);
        const expectedKeys = new Map<string, { impacts: Array<{ kind: string; amount: string | null; subjectKind: string | null; subjectId: string | null }>; snapshot: unknown }>();
        for (const adapter of operatingRegistry.list()) {
          if (!domainSourceTypes.has(adapter.sourceType)) continue;
          const snapshots = await adapter.readProjectSnapshots(tx, project.id);
          for (const snapshot of snapshots) {
            const mapped = mapOperatingSourceSnapshot(adapter, snapshot);
            const materialized = await operatingLedger.materializeSourceForComparisonInTransaction(tx, mapped.input, mapped.entryKind);
            expectedKeys.set(`${materialized.input.sourceType}:${materialized.input.sourceBusinessId}`, {
              impacts: materialized.input.impacts
                .map((i) => ({
                  kind: i.impactKind,
                  amount: i.amountCents?.toString() ?? null,
                  subjectKind: i.subject?.kind ?? null,
                  subjectId: i.subject?.id ?? null
                }))
                .sort((a, b) => `${a.kind}:${a.subjectKind}:${a.subjectId}`.localeCompare(`${b.kind}:${b.subjectKind}:${b.subjectId}`)),
              snapshot: materialized.input.sourceSnapshot
            });
          }
        }
        return { actualFacts, expectedKeys };
      });
      expect(replayResult.actualFacts.length).toBeGreaterThan(0);
      expect(replayResult.actualFacts.length).toBe(replayResult.expectedKeys.size);
      for (const actual of replayResult.actualFacts) {
        const key = `${actual.sourceType}:${actual.sourceBusinessId}`;
        const expected = replayResult.expectedKeys.get(key);
        expect(expected).toBeDefined();
        const actualImpacts = actual.impacts
          .map((i) => ({
            kind: i.impactKind,
            amount: i.amountCents?.toString() ?? null,
            subjectKind: i.subjectKind ?? null,
            subjectId: i.subjectId ?? null
          }))
          .sort((a, b) => `${a.kind}:${a.subjectKind}:${a.subjectId}`.localeCompare(`${b.kind}:${b.subjectKind}:${b.subjectId}`));
        expect(actualImpacts).toEqual(expected!.impacts);
        expect(actual.sourceSnapshot).toEqual(expected!.snapshot);
      }
      // Also confirm replaySource on included_in_opening facts is idempotent (0 drift)
      for (const locator of [
        { projectId: project.id, sourceType: "expense_claim_payment_execution", sourceBusinessId: lxfyPay.id },
        { projectId: project.id, sourceType: "expense_claim_payment_execution", sourceBusinessId: bx1Pay.id },
        { projectId: project.id, sourceType: "expense_claim_payment_execution", sourceBusinessId: bxSameDayPay.id },
        { projectId: project.id, sourceType: "employee_project_loan_entry", sourceBusinessId: jk1Disb.id }
      ]) {
        const replayed = await replay.replaySource(locator, users.finance_director!.id);
        expect(replayed.created).toBe(false);
      }
    } finally {
      await app.close();
      await ownerDb.$disconnect();
    }
  },
  180_000
);
