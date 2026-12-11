import "reflect-metadata";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import { randomUUID } from "node:crypto";
import PizZip from "pizzip";
import { AppModule } from "../app.module";
import { apiJsonReplacer } from "../api-json-replacer";
import { ArchiveBundleService } from "../archive/archive-bundle.service";
import { PrismaService } from "../database/prisma.service";
import { createApiValidationPipe } from "../validation/api-validation";

const acceptance =
  process.env.EPIC707_PHASE2_PG16_RUN === "1" ? test : test.skip;

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=",
  "base64"
);

acceptance(
  "#710 M3 real PG16 HTTP/SQL verification: ExpenseClaimPaymentBatch, chained funding, public cash + #704 openingTreatment, exclusive voucher guard, ACL, archive ZIP & refund compatibility",
  async () => {
    const runtimeUrl = new URL(process.env.DATABASE_URL ?? "");
    const ownerUrl = new URL(process.env.EPIC707_OWNER_DATABASE_URL ?? "");
    if (
      process.env.NODE_ENV !== "test" ||
      runtimeUrl.hostname !== "127.0.0.1" ||
      ownerUrl.hostname !== "127.0.0.1" ||
      !runtimeUrl.port ||
      process.env.FILE_STORAGE_DRIVER !== "local" ||
      !process.env.FILE_STORAGE_ROOT
    ) {
      throw new Error("EPIC707_PHASE2_REQUIRES_ISOLATED_PG16");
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

      // 0. Prove runtime identity is jiangkong_runtime (non-superuser), ExpenseClaimPaymentBatch is SELECT/INSERT only,
      // and jg_expense_public_cash_batch_witness is completely inaccessible to jiangkong_runtime.
      const [identity] = await db.$queryRaw<Array<{ actor: string; superuser: boolean }>>`
        SELECT current_user::text AS actor,
               (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser
      `;
      expect(identity).toEqual({ actor: "jiangkong_runtime", superuser: false });
      await expect(
        db.$executeRawUnsafe(`DELETE FROM public."ExpenseClaimPaymentBatch" WHERE 1=0`)
      ).rejects.toThrow(/permission denied|拒绝了权限/i);
      await expect(
        db.$executeRawUnsafe(`UPDATE public."ExpenseClaimPaymentBatch" SET note = 'x' WHERE 1=0`)
      ).rejects.toThrow(/permission denied|拒绝了权限/i);
      await expect(
        db.$queryRawUnsafe(`SELECT count(*)::int FROM public."jg_expense_public_cash_batch_witness"`)
      ).rejects.toThrow(/permission denied|拒绝了权限/i);

      const suffix = randomUUID().slice(0, 8);
      const password = `Pw-${randomUUID()}`;
      const passwordHash = await hash(password, 4);

      const effectiveFrom = new Date("2026-01-01T00:00:00.000Z");
      const projectA = await ownerDb.project.create({
        data: {
          code: `BP-A-${suffix}`,
          name: `合并付款项目A-${suffix}`,
          isActive: true
        }
      });
      const projectB = await ownerDb.project.create({
        data: {
          code: `BP-B-${suffix}`,
          name: `合并付款项目B-${suffix}`,
          isActive: true
        }
      });
      const company = await ownerDb.companyEntity.create({
        data: {
          name: `测试建工主体-${suffix}`,
          unifiedSocialCreditCode: `91530100B${suffix.toUpperCase()}01`,
          dataStatus: "complete",
          isActive: true
        }
      });

      const request = async (
        path: string,
        method = "GET",
        body?: unknown,
        token = ""
      ): Promise<{ status: number; body: Record<string, unknown>; rawText?: string }> => {
        const headers: Record<string, string> = {};
        if (token) headers.authorization = `Bearer ${token}`;
        let payload: BodyInit | undefined;
        if (body instanceof FormData) {
          payload = body;
        } else if (body !== undefined) {
          headers["content-type"] = "application/json";
          payload = JSON.stringify(body);
        }
        const response = await fetch(`${base}${path}`, { method, headers, body: payload });
        const text = await response.text();
        try {
          return { status: response.status, body: JSON.parse(text) as Record<string, unknown>, rawText: text };
        } catch {
          return { status: response.status, body: {}, rawText: text };
        }
      };

      const positionConfigs = [
        { key: "employee", name: "普通员工" },
        { key: "finance_staff", name: "出纳" },
        { key: "finance_director", name: "财务主管" },
        { key: "comprehensive_director", name: "综合部主管" },
        { key: "project_manager", name: "项目经理" },
        { key: "chairman", name: "董事长" },
        { key: "material_staff", name: "项目物资员" }
      ];
      const posByKey = new Map<string, string>();
      for (const spec of positionConfigs) {
        const pos = await ownerDb.position.upsert({
          where: { key: spec.key },
          update: {},
          create: { key: spec.key, name: spec.name }
        });
        posByKey.set(spec.key, pos.id);
      }

      let phoneSeed = 100;
      const createUserAndLogin = async (
        label: string,
        assignments: Array<{ roleKey: string; projectId?: string | null }>
      ) => {
        phoneSeed += 1;
        const phone = `186${String(10000000 + phoneSeed * 113 + (Number.parseInt(suffix.slice(0, 4), 16) % 90)).slice(0, 8)}`;
        const user = await ownerDb.user.create({
          data: {
            name: label,
            phone,
            passwordHash,
            mustChangePassword: false,
            isActive: true
          }
        });
        for (const a of assignments) {
          await ownerDb.userPosition.create({
            data: {
              userId: user.id,
              positionId: posByKey.get(a.roleKey)!,
              projectId: a.projectId ?? null
            }
          });
        }
        const login = await request("/auth/login", "POST", { phone, password });
        expect(login.status).toBe(201);
        return { user, token: String((login.body.tokens as { accessToken: string }).accessToken) };
      };

      const applicant = await createUserAndLogin("张三报销人", [
        { roleKey: "employee", projectId: projectA.id },
        { roleKey: "employee", projectId: projectB.id }
      ]);
      const cashier = await createUserAndLogin("出纳", [
        { roleKey: "finance_staff" },
        { roleKey: "finance_staff", projectId: projectA.id },
        { roleKey: "finance_staff", projectId: projectB.id }
      ]);
      const financeDirector = await createUserAndLogin("财务主管", [{ roleKey: "finance_director" }]);
      const custodian = await createUserAndLogin("综合部主管保管人", [{ roleKey: "comprehensive_director" }]);
      const projectManagerB = await createUserAndLogin("项目经理B", [{ roleKey: "project_manager", projectId: projectB.id }]);
      const chairman = await createUserAndLogin("董事长", [{ roleKey: "chairman" }]);
      const unrelatedB = await createUserAndLogin("项目B物资员", [{ roleKey: "material_staff", projectId: projectB.id }]);

      const party = await ownerDb.businessParty.create({
        data: {
          name: `总包企业-${suffix}`,
          normalizedName: `party-${suffix}`,
          unifiedSocialCreditCode: `91530100P${suffix.toUpperCase()}01`,
          createdByUserId: chairman.user.id
        }
      });
      const partyVersion = await ownerDb.businessPartyVersion.create({
        data: {
          businessPartyId: party.id,
          versionNo: 1,
          snapshot: { name: party.name },
          createdByUserId: chairman.user.id
        }
      });
      const companyVersion = await ownerDb.companyEntityVersion.create({
        data: {
          companyEntityId: company.id,
          versionNo: 1,
          name: company.name,
          unifiedSocialCreditCode: company.unifiedSocialCreditCode,
          isActive: true,
          action: "test_master",
          actorUserId: chairman.user.id
        }
      });
      for (const proj of [projectA, projectB]) {
        await ownerDb.projectAffiliateAssignment.create({
          data: {
            projectId: proj.id,
            businessPartyId: party.id,
            businessPartyVersionId: partyVersion.id,
            affiliateNameSnapshot: party.name,
            affiliateCreditCodeSnapshot: party.unifiedSocialCreditCode,
            effectiveFrom,
            changeReason: "M3 真库验证",
            assignedByUserId: chairman.user.id
          }
        });
        await ownerDb.projectParticipatingCompany.create({
          data: {
            projectId: proj.id,
            companyEntityId: company.id,
            companyEntityVersionId: companyVersion.id,
            companyNameSnapshot: company.name,
            companyCreditCodeSnapshot: company.unifiedSocialCreditCode,
            effectiveFrom,
            changeReason: "M3 真库验证",
            addedByUserId: chairman.user.id
          }
        });
        await ownerDb.project.update({
          where: { id: proj.id },
          data: { operatingLedgerEffectiveDate: effectiveFrom }
        });
      }

      for (const approver of [custodian, projectManagerB, financeDirector, chairman]) {
        const sigForm = new FormData();
        sigForm.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), "sig.png");
        const sigRes = await request("/me/signature/canvas", "POST", sigForm, approver.token);
        expect(sigRes.status).toBe(201);
      }

      // Setup company & public_cash fund accounts + initial confirmed balance registrations
      const companyScopeKey = `company:${company.id}`;
      const companyAcc = await ownerDb.registeredFundAccount.create({
        data: {
          scopeKey: companyScopeKey,
          kind: "company",
          companyEntityId: company.id
        }
      });
      const companyReg = await ownerDb.fundAccountBalanceRegistration.create({
        data: {
          accountId: companyAcc.id,
          version: 1,
          kind: "opening",
          asOfDate: "2026-12-01",
          balanceYuan: "5000.0000",
          reason: "公司账户期初余额核对",
          evidenceReference: "BANK-INIT-001",
          reconciliationNote: "期初核对",
          idempotencyKey: `init-co-${suffix}`,
          payloadFingerprint: `fp-init-co-${suffix}`,
          status: "confirmed",
          createdByUserId: financeDirector.user.id,
          confirmedByUserId: financeDirector.user.id,
          confirmedAt: new Date("2026-12-01T00:00:00Z"),
          sources: {
            create: [
              {
                lineNo: 1,
                projectId: projectA.id,
                sourceStatus: "known",
                sourceName: `${projectA.name}回款`,
                projectStatus: "project",
                amountYuan: "3000.0000"
              },
              {
                lineNo: 2,
                projectId: null,
                sourceStatus: "known",
                sourceName: "公司自有资金",
                projectStatus: "company_daily",
                amountYuan: "2000.0000"
              }
            ]
          }
        },
        include: { sources: true }
      });
      const srcProjA = companyReg.sources.find((s) => s.projectId === projectA.id)!;
      const srcCompanyOwned = companyReg.sources.find((s) => s.projectId === null)!;

      const cashAcc = await ownerDb.registeredFundAccount.create({
        data: {
          scopeKey: "public_cash",
          kind: "public_cash",
          companyEntityId: null,
          writeRevision: 1,
          publicCashCustody: {
            create: {
              currentCustodianId: custodian.user.id,
              initialCustodianId: custodian.user.id,
              initialIdempotencyKey: `custody-${suffix}`,
              initialRevision: 1
            }
          }
        }
      });
      const cashReg = await ownerDb.fundAccountBalanceRegistration.create({
        data: {
          accountId: cashAcc.id,
          version: 1,
          kind: "opening",
          asOfDate: "2026-12-05",
          balanceYuan: "2000.0000",
          reason: "公共现金核对余额",
          evidenceReference: "CASH-INIT-001",
          reconciliationNote: "公共现金核对",
          idempotencyKey: `init-cash-${suffix}`,
          payloadFingerprint: `fp-init-cash-${suffix}`,
          status: "confirmed",
          createdByUserId: custodian.user.id,
          confirmedByUserId: custodian.user.id,
          confirmedAt: new Date("2026-12-05T00:00:00Z"),
          sources: {
            create: [
              {
                lineNo: 1,
                projectId: projectB.id,
                sourceStatus: "known",
                sourceName: `${projectB.name}回款`,
                projectStatus: "project",
                amountYuan: "2000.0000"
              }
            ]
          }
        },
        include: { sources: true }
      });
      const srcCashProjB = cashReg.sources[0];

      // Seed approved_pending_payment claims for 张三
      const createApprovedClaim = async (opts: {
        code: string;
        projectId: string | null;
        amountCents: bigint;
        bankAccount?: string;
        withApprovedCostFact?: boolean;
      }) => {
        const claim = await ownerDb.expenseClaim.create({
          data: {
            code: opts.code,
            claimType: "reimbursement",
            status: "approved_pending_payment",
            projectId: opts.projectId,
            companyEntityId: company.id,
            companyEntityNameSnapshot: company.name,
            applicantUserId: applicant.user.id,
            applicantNameSnapshot: applicant.user.name,
            applicantPhoneSnapshot: applicant.user.phone,
            handledByUserId: applicant.user.id,
            handledByNameSnapshot: applicant.user.name,
            payeeNameSnapshot: applicant.user.name,
            payeeAccountNameSnapshot: applicant.user.name,
            payeeBankNameSnapshot: "建行昆明分行",
            payeeBankAccountSnapshot: opts.bankAccount ?? "6227000100029999",
            reason: `报销测试-${opts.code}`,
            requestedAmountCents: opts.amountCents,
            requestedAmountYuan: (Number(opts.amountCents) / 100).toFixed(4),
            loanOffsetAmountCents: 0n,
            companyPayableAmountCents: opts.amountCents,
            fundedAmountCents: 0n,
            paymentSubject: "pending",
            submittedAt: new Date("2026-12-02T00:00:00Z"),
            approvedAt: new Date("2026-12-03T00:00:00Z")
          }
        });
        if (opts.withApprovedCostFact && opts.projectId) {
          const createHttpClaim = await request(
            "/expense-claims",
            "POST",
            {
              claimType: "reimbursement",
              applicantUserId: applicant.user.id,
              projectId: opts.projectId,
              companyEntityId: company.id,
              requestedAmountCents: opts.amountCents.toString(),
              payeeName: applicant.user.name,
              payeeAccountName: applicant.user.name,
              payeeBankName: "建行昆明分行",
              payeeBankAccount: opts.bankAccount ?? "6227000100029999",
              reason: `报销测试-${opts.code}`,
              lines: [
                {
                  expenseCategory: "办公费",
                  occurredOn: "2026-12-02",
                  purpose: `报销测试-${opts.code}`,
                  amountCents: opts.amountCents.toString(),
                  receiptCount: 1,
                  evidenceType: "invoice"
                }
              ]
            },
            applicant.token
          );
          expect(createHttpClaim.status).toBe(201);
          const createdId = String(createHttpClaim.body.id);
          await ownerDb.expenseClaim.delete({ where: { id: claim.id } });
          const subRes = await request(`/expense-claims/${createdId}/submission`, "POST", {}, applicant.token);
          expect(subRes.status).toBe(201);
          const approvers = [custodian, projectManagerB, financeDirector, chairman];
          for (let round = 0; round < 10; round += 1) {
            const check = await request(`/expense-claims/${createdId}`, "GET", undefined, chairman.token);
            if (check.body.status === "approved_pending_payment") {
              return ownerDb.expenseClaim.findUniqueOrThrow({ where: { id: createdId } });
            }
            for (const actor of approvers) {
              const det = await request(`/expense-claims/${createdId}`, "GET", undefined, actor.token);
              const approval = det.body.approval as { approvalInstanceId?: string; actionableDuties?: Array<{ index: number }> } | null;
              const duty = approval?.actionableDuties?.[0];
              if (duty && approval?.approvalInstanceId) {
                const appRes = await request(
                  `/expense-claims/${createdId}/approval`,
                  "POST",
                  {
                    decision: "approve",
                    approvalInstanceId: approval.approvalInstanceId,
                    approvalDutyIndex: duty.index
                  },
                  actor.token
                );
                expect(appRes.status).toBe(201);
              }
            }
          }
          throw new Error(`Claim ${createdId} failed to approve`);
        }
        return claim;
      };

      const claimA1 = await createApprovedClaim({ code: `BX-A1-${suffix}`, projectId: projectA.id, amountCents: 12000n });
      const claimDaily = await createApprovedClaim({ code: `BX-D1-${suffix}`, projectId: null, amountCents: 8000n });
      const claimConflict = await createApprovedClaim({
        code: `BX-BAD-${suffix}`,
        projectId: projectA.id,
        amountCents: 5000n,
        bankAccount: "6228480099998888"
      });
      const claimCashB1 = await createApprovedClaim({
        code: `BX-CB1-${suffix}`,
        projectId: projectB.id,
        amountCents: 6000n,
        withApprovedCostFact: true
      });
      const claimCashB2 = await createApprovedClaim({
        code: `BX-CB2-${suffix}`,
        projectId: projectB.id,
        amountCents: 4000n,
        withApprovedCostFact: true
      });
      const claimOpening1 = await createApprovedClaim({
        code: `BX-OP1-${suffix}`,
        projectId: projectA.id,
        amountCents: 3000n
      });
      const claimOpening2 = await createApprovedClaim({
        code: `BX-OP2-${suffix}`,
        projectId: projectB.id,
        amountCents: 2000n
      });

      const uploadVoucher = async (token: string, scopeKey: string, name: string) => {
        const fd = new FormData();
        fd.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), name);
        fd.append("scopeKey", scopeKey);
        const res = await request(
          `/expense-claims/payment-batches/voucher-file-uploads?scopeKey=${encodeURIComponent(scopeKey)}`,
          "POST",
          fd,
          token
        );
        expect(res.status).toBe(201);
        return String(res.body.id);
      };

      // 1. Conflict check: mismatched bank account / holder name / <2 claims fail preview & recordBatchPayment with 400
      const badPreview = await request(
        "/expense-claims/payment-batches/preview",
        "POST",
        { claimIds: [claimA1.id, claimConflict.id], scopeKey: companyScopeKey },
        cashier.token
      );
      expect(badPreview.status).toBe(400);

      const claimHolderMismatch = await createApprovedClaim({
        code: `BX-HLD-${suffix}`,
        projectId: projectA.id,
        amountCents: 2500n
      });
      await ownerDb.expenseClaim.update({
        where: { id: claimHolderMismatch.id },
        data: { payeeAccountNameSnapshot: "另一户名" }
      });
      expect(
        (
          await request(
            "/expense-claims/payment-batches/preview",
            "POST",
            { claimIds: [claimA1.id, claimHolderMismatch.id], scopeKey: companyScopeKey },
            cashier.token
          )
        ).status
      ).toBe(400);

      expect(
        (
          await request(
            "/expense-claims/payment-batches/preview",
            "POST",
            { claimIds: [claimA1.id], scopeKey: companyScopeKey },
            cashier.token
          )
        ).status
      ).toBe(400);

      // Role separation: finance_director rejected (403) on company & public_cash; cashier rejected on public_cash; custodian rejected on company
      expect(
        (
          await request(
            "/expense-claims/payment-batches/preview",
            "POST",
            { claimIds: [claimA1.id, claimDaily.id], scopeKey: companyScopeKey },
            financeDirector.token
          )
        ).status
      ).toBe(403);
      expect(
        (
          await request(
            "/expense-claims/payment-batches/preview",
            "POST",
            { claimIds: [claimA1.id, claimDaily.id], scopeKey: "public_cash" },
            financeDirector.token
          )
        ).status
      ).toBe(403);
      expect(
        (
          await request(
            "/expense-claims/payment-batches/preview",
            "POST",
            { claimIds: [claimA1.id, claimDaily.id], scopeKey: "public_cash" },
            cashier.token
          )
        ).status
      ).toBe(403);
      expect(
        (
          await request(
            "/expense-claims/payment-batches/preview",
            "POST",
            { claimIds: [claimA1.id, claimDaily.id], scopeKey: companyScopeKey },
            custodian.token
          )
        ).status
      ).toBe(403);
      const nonCustodianDir = await createUserAndLogin("非保管人综合主管", [{ roleKey: "comprehensive_director" }]);
      expect(
        (
          await request(
            "/expense-claims/payment-batches/preview",
            "POST",
            { claimIds: [claimA1.id, claimDaily.id], scopeKey: "public_cash" },
            nonCustodianDir.token
          )
        ).status
      ).toBe(403);

      // 2. Company account batch payment across projectA + company-daily (BX-A1 + BX-D1)
      const okPreview = await request(
        "/expense-claims/payment-batches/preview",
        "POST",
        { claimIds: [claimA1.id, claimDaily.id], scopeKey: companyScopeKey },
        cashier.token
      );
      expect(okPreview.status).toBe(201);
      expect(okPreview.body.totalAmountCents).toBe("20000");

      const companyVoucherId = await uploadVoucher(cashier.token, companyScopeKey, "company-batch.png");

      // Holder mismatch and bank mismatch hard-blocked (400) on POST /expense-claims/payment-batches too
      expect(
        (
          await request(
            "/expense-claims/payment-batches",
            "POST",
            {
              idempotencyKey: `idem-bad-holder-${suffix}`,
              voucherFileId: companyVoucherId,
              paymentMethod: "bank_transfer",
              paidAt: "2026-12-06",
              confirmationPassword: password,
              registeredFunding: { scopeKey: companyScopeKey, expectedRegistrationId: companyReg.id, openingTreatment: "not_included" },
              items: [
                { expenseClaimId: claimA1.id, amountCents: "12000", sourceAllocations: [{ sourceBatchId: srcProjA.id, amountCents: "12000" }] },
                { expenseClaimId: claimHolderMismatch.id, amountCents: "2500", sourceAllocations: [{ sourceBatchId: srcCompanyOwned.id, amountCents: "2500" }] }
              ]
            },
            cashier.token
          )
        ).status
      ).toBe(400);
      expect(
        (
          await request(
            "/expense-claims/payment-batches",
            "POST",
            {
              idempotencyKey: `idem-bad-bank-${suffix}`,
              voucherFileId: companyVoucherId,
              paymentMethod: "bank_transfer",
              paidAt: "2026-12-06",
              confirmationPassword: password,
              registeredFunding: { scopeKey: companyScopeKey, expectedRegistrationId: companyReg.id, openingTreatment: "not_included" },
              items: [
                { expenseClaimId: claimA1.id, amountCents: "12000", sourceAllocations: [{ sourceBatchId: srcProjA.id, amountCents: "12000" }] },
                { expenseClaimId: claimConflict.id, amountCents: "5000", sourceAllocations: [{ sourceBatchId: srcCompanyOwned.id, amountCents: "5000" }] }
              ]
            },
            cashier.token
          )
        ).status
      ).toBe(400);

      const batchPayload = {
        idempotencyKey: `idem-co-${suffix}`,
        voucherFileId: companyVoucherId,
        paymentMethod: "bank_transfer",
        paidAt: "2026-12-06",
        confirmationPassword: password,
        registeredFunding: {
          scopeKey: companyScopeKey,
          expectedRegistrationId: companyReg.id,
          openingTreatment: "not_included"
        },
        items: [
          {
            expenseClaimId: claimA1.id,
            amountCents: "12000",
            sourceAllocations: [{ sourceBatchId: srcProjA.id, amountCents: "12000" }]
          },
          {
            expenseClaimId: claimDaily.id,
            amountCents: "8000",
            sourceAllocations: [{ sourceBatchId: srcCompanyOwned.id, amountCents: "8000" }]
          }
        ]
      };
      const createdBatch = await request("/expense-claims/payment-batches", "POST", batchPayload, cashier.token);
      expect(createdBatch.status).toBe(201);
      expect(createdBatch.body.claimCount).toBe(2);

      // Verify atomic chained split created 2 chained registrations (5000 -> 4880 -> 4800) and incremented writeRevision once
      const companyRegsAfter = await ownerDb.fundAccountBalanceRegistration.findMany({
        where: { accountId: companyAcc.id, status: "confirmed" },
        orderBy: [{ version: "asc" }, { id: "asc" }]
      });
      expect(companyRegsAfter).toHaveLength(3);
      const midExpected = claimDaily.id.localeCompare(claimA1.id) < 0 ? 4920 : 4880;
      expect(companyRegsAfter.map((r) => Number(r.balanceYuan))).toEqual([5000, midExpected, 4800]);
      expect(companyRegsAfter[1].previousRegistrationId).toBe(companyRegsAfter[0].id);
      expect(companyRegsAfter[2].previousRegistrationId).toBe(companyRegsAfter[1].id);
      expect((await ownerDb.registeredFundAccount.findUniqueOrThrow({ where: { id: companyAcc.id } })).writeRevision).toBe(1);

      // Idempotency replay returns same batch without re-executing
      const replayBatch = await request("/expense-claims/payment-batches", "POST", batchPayload, cashier.token);
      expect(replayBatch.status).toBe(201);
      expect(replayBatch.body.replayed).toBe(true);

      // Same idempotencyKey with altered payload fails 409
      const conflictReplay = await request(
        "/expense-claims/payment-batches",
        "POST",
        { ...batchPayload, note: "altered" },
        cashier.token
      );
      expect(conflictReplay.status).toBe(409);

      // Shared voucher collision check: reusing companyVoucherId in another batch OR in single execution payment must be rejected
      const reuseVoucherRes = await request(
        "/expense-claims/payment-batches",
        "POST",
        {
          idempotencyKey: `idem-reuse-${suffix}`,
          voucherFileId: companyVoucherId,
          paymentMethod: "bank_transfer",
          paidAt: "2026-12-06",
          confirmationPassword: password,
          registeredFunding: {
            scopeKey: companyScopeKey,
            expectedRegistrationId: companyRegsAfter[2].id,
            openingTreatment: "not_included"
          },
          items: [
            { expenseClaimId: claimOpening1.id, amountCents: "3000", sourceAllocations: [] },
            { expenseClaimId: claimOpening2.id, amountCents: "2000", sourceAllocations: [] }
          ]
        },
        cashier.token
      );
      expect([400, 409]).toContain(reuseVoucherRes.status);

      const reuseInSinglePayRes = await request(
        `/expense-claims/${claimOpening1.id}/payments`,
        "POST",
        {
          amountCents: "3000",
          voucherFileId: companyVoucherId,
          paymentMethod: "bank_transfer",
          paidAt: "2026-12-06",
          confirmationPassword: password,
          registeredFunding: {
            scopeKey: companyScopeKey,
            expectedRegistrationId: companyRegsAfter[2].id,
            sourceAllocations: [{ sourceBatchId: srcProjA.id, amountCents: "3000" }]
          }
        },
        cashier.token
      );
      expect([400, 409]).toContain(reuseInSinglePayRes.status);

      // 3. ACL isolation: unrelated projectB material_staff AND projectB-only project_manager CANNOT get ticket for companyVoucherId (projectA + daily),
      //    while applicant & financeDirector CAN get ticket
      const deniedDl = await request(`/files/${companyVoucherId}/download-ticket`, "POST", {}, unrelatedB.token);
      expect(deniedDl.status).toBe(403);
      expect((await request(`/files/${companyVoucherId}/download-ticket`, "POST", {}, projectManagerB.token)).status).toBe(403);
      expect([200, 201]).toContain(
        (await request(`/files/${companyVoucherId}/download-ticket`, "POST", {}, financeDirector.token)).status
      );
      const allowedDl = await request(`/files/${companyVoucherId}/download-ticket`, "POST", {}, applicant.token);
      expect([200, 201]).toContain(allowedDl.status);

      // 4. Public cash batch payment (#710 + public_cash witness) with costAllocations, then custodian final PDF
      const cashPreview = await request(
        "/expense-claims/payment-batches/preview",
        "POST",
        { claimIds: [claimCashB1.id, claimCashB2.id], scopeKey: "public_cash" },
        custodian.token
      );
      expect(cashPreview.status).toBe(201);
      const previewClaims = cashPreview.body.claims as Array<{
        id: string;
        cashCostAllocationOptions: Array<{ costImpactId: string }>;
      }>;
      const cashVoucherId = await uploadVoucher(custodian.token, "public_cash", "cash-batch.png");
      const cashBatchRes = await request(
        "/expense-claims/payment-batches",
        "POST",
        {
          idempotencyKey: `idem-cash-${suffix}`,
          voucherFileId: cashVoucherId,
          paymentMethod: "cash",
          paidAt: "2026-12-06",
          confirmationPassword: password,
          registeredFunding: {
            scopeKey: "public_cash",
            expectedRegistrationId: cashReg.id,
            openingTreatment: "not_included"
          },
          items: [
            {
              expenseClaimId: claimCashB1.id,
              amountCents: "6000",
              sourceAllocations: [{ sourceBatchId: srcCashProjB.id, amountCents: "6000" }],
              costAllocations: [{ costImpactId: previewClaims.find((c) => c.id === claimCashB1.id)!.cashCostAllocationOptions[0].costImpactId, amountCents: "6000" }]
            },
            {
              expenseClaimId: claimCashB2.id,
              amountCents: "4000",
              sourceAllocations: [{ sourceBatchId: srcCashProjB.id, amountCents: "4000" }],
              costAllocations: [{ costImpactId: previewClaims.find((c) => c.id === claimCashB2.id)!.cashCostAllocationOptions[0].costImpactId, amountCents: "4000" }]
            }
          ]
        },
        custodian.token
      );
      expect(cashBatchRes.status).toBe(201);

      // Custodian can trigger final payment PDF for public-cash paid claim
      const finalPdfRes = await request(
        `/expense-claims/${claimCashB1.id}/final-payment-pdf`,
        "POST",
        undefined,
        custodian.token
      );
      expect([200, 201]).toContain(finalPdfRes.status);

      // Verify async/generated final payment PDF records exist for batch-paid claims and detail exposes paymentBatch
      const finalPdfs = await ownerDb.pdfDocument.findMany({
        where: {
          businessType: "expense_claim",
          businessId: { in: [claimA1.id, claimCashB1.id] },
          templateKey: "expense_claim_final_payment_a5"
        }
      });
      expect(finalPdfs.length).toBeGreaterThanOrEqual(2);
      const claimA1Det = await request(`/expense-claims/${claimA1.id}`, "GET", undefined, cashier.token);
      expect(claimA1Det.status).toBe(200);
      expect(JSON.stringify(claimA1Det.body)).toContain("paymentBatch");

      // Reusing cashVoucherId in single public_cash payment must be rejected by collision guard
      const reuseCashVoucherSingle = await request(
        `/expense-claims/${claimOpening1.id}/payments`,
        "POST",
        {
          amountCents: "3000",
          voucherFileId: cashVoucherId,
          paymentMethod: "cash",
          paidAt: "2026-12-06",
          confirmationPassword: password,
          registeredFunding: {
            scopeKey: "public_cash",
            expectedRegistrationId: cashReg.id,
            sourceAllocations: [{ sourceBatchId: srcCashProjB.id, amountCents: "3000" }]
          }
        },
        custodian.token
      );
      expect([400, 409]).toContain(reuseCashVoucherSingle.status);

      // 5. #704 included_in_opening batch payment on company account (dated <= 2026-12-01, no balance decrement)
      const latestCompanyReg = await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { accountId: companyAcc.id, status: "confirmed" },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }]
      });
      const openingVoucherId = await uploadVoucher(cashier.token, companyScopeKey, "opening-batch.png");
      const openingBatchRes = await request(
        "/expense-claims/payment-batches",
        "POST",
        {
          idempotencyKey: `idem-open-${suffix}`,
          voucherFileId: openingVoucherId,
          paymentMethod: "bank_transfer",
          paidAt: "2026-11-28",
          confirmationPassword: password,
          registeredFunding: {
            scopeKey: companyScopeKey,
            expectedRegistrationId: latestCompanyReg.id,
            openingTreatment: "included_in_opening",
            openingReason: "期初余额核对前已合付核销",
            openingEvidence: "HIST-BATCH-01"
          },
          items: [
            { expenseClaimId: claimOpening1.id, amountCents: "3000", sourceAllocations: [] },
            { expenseClaimId: claimOpening2.id, amountCents: "2000", sourceAllocations: [] }
          ]
        },
        cashier.token
      );
      expect(openingBatchRes.status).toBe(201);

      // Verify ZERO new FundAccountBalanceRegistration rows created by included_in_opening and balance stayed 4800
      const companyRegsAfterOpening = await ownerDb.fundAccountBalanceRegistration.findMany({
        where: { accountId: companyAcc.id, status: "confirmed" }
      });
      expect(companyRegsAfterOpening).toHaveLength(3);
      const openingOpRows = await ownerDb.registeredOperationalPayment.findMany({
        where: {
          expenseExecution: {
            expenseClaimId: { in: [claimOpening1.id, claimOpening2.id] }
          }
        }
      });
      expect(openingOpRows).toHaveLength(2);
      expect(openingOpRows.every((r) => r.openingTreatment === "included_in_opening" && r.registrationId === null)).toBe(true);

      // #704 included_in_opening on public_cash (dated <= 2026-12-05, external: same-phone payee across projectB + company-daily)
      const extPhone = `139${suffix.replace(/\D/g, "1").padEnd(8, "9").slice(0, 8)}`;
      const createExternalClaim = async (code: string, projectId: string | null, amountCents: bigint) => {
        const res = await request(
          "/expense-claims",
          "POST",
          {
            claimType: "reimbursement",
            applicantName: `外聘人员-${suffix}`,
            applicantPhone: extPhone,
            ...(projectId ? { projectId } : {}),
            paymentSubjectKind: "public_cash",
            requestedAmountCents: amountCents.toString(),
            payeeName: `外聘人员-${suffix}`,
            payeeAccountName: `外聘人员-${suffix}`,
            reason: `现金期初-${code}`,
            lines: [
              {
                expenseCategory: "办公费",
                occurredOn: "2026-11-30",
                purpose: `现金期初-${code}`,
                amountCents: amountCents.toString(),
                receiptCount: 1,
                evidenceType: "invoice"
              }
            ]
          },
          custodian.token
        );
        expect(res.status).toBe(201);
        const createdId = String(res.body.id);
        expect((await request(`/expense-claims/${createdId}/submission`, "POST", {}, custodian.token)).status).toBe(201);
        const approvers = [custodian, projectManagerB, financeDirector, chairman];
        for (let round = 0; round < 10; round += 1) {
          const check = await request(`/expense-claims/${createdId}`, "GET", undefined, chairman.token);
          if (check.body.status === "approved_pending_payment") {
            return ownerDb.expenseClaim.findUniqueOrThrow({ where: { id: createdId } });
          }
          for (const actor of approvers) {
            const det = await request(`/expense-claims/${createdId}`, "GET", undefined, actor.token);
            const approval = det.body.approval as {
              approvalInstanceId?: string;
              requiresSelfReviewConfirmation?: boolean;
              actionableDuties?: Array<{ index: number }>;
            } | null;
            const duty = approval?.actionableDuties?.[0];
            if (duty && approval?.approvalInstanceId) {
              const appRes = await request(
                `/expense-claims/${createdId}/approval`,
                "POST",
                {
                  decision: "approve",
                  approvalInstanceId: approval.approvalInstanceId,
                  approvalDutyIndex: duty.index,
                  ...(approval.requiresSelfReviewConfirmation
                    ? { selfReviewReason: "代填复核", confirmationPassword: password }
                    : {})
                },
                actor.token
              );
              expect(appRes.status).toBe(201);
            }
          }
        }
        throw new Error(`External claim ${createdId} failed to approve`);
      };
      const extCash1 = await createExternalClaim(`BX-EC1-${suffix}`, null, 1500n);
      const extCash2 = await createExternalClaim(`BX-EC2-${suffix}`, projectB.id, 2500n);
      const latestCashReg = await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { accountId: cashAcc.id, status: "confirmed" },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }]
      });
      const cashOpeningVoucherId = await uploadVoucher(custodian.token, "public_cash", "cash-opening-batch.png");
      const cashOpeningRes = await request(
        "/expense-claims/payment-batches",
        "POST",
        {
          idempotencyKey: `idem-cash-open-${suffix}`,
          voucherFileId: cashOpeningVoucherId,
          paymentMethod: "cash",
          paidAt: "2026-12-01",
          confirmationPassword: password,
          registeredFunding: {
            scopeKey: "public_cash",
            expectedRegistrationId: latestCashReg.id,
            openingTreatment: "included_in_opening",
            openingReason: "公共现金期初前已合付",
            openingEvidence: "CASH-HIST-01"
          },
          items: [
            { expenseClaimId: extCash1.id, amountCents: "1500", sourceAllocations: [] },
            { expenseClaimId: extCash2.id, amountCents: "2500", sourceAllocations: [] }
          ]
        },
        custodian.token
      );
      expect(cashOpeningRes.status).toBe(201);

      // Verify OperatingFact + OperatingImpactEntry for batch executions (not_included & included_in_opening)
      const claimA1ExecForFact = await ownerDb.expenseClaimPaymentExecution.findFirstOrThrow({
        where: { expenseClaimId: claimA1.id }
      });
      const claimOpen1ExecForFact = await ownerDb.expenseClaimPaymentExecution.findFirstOrThrow({
        where: { expenseClaimId: claimOpening1.id }
      });
      const [factA1, factOpen1] = await Promise.all([
        ownerDb.operatingFact.findFirstOrThrow({
          where: { sourceType: "expense_claim_payment_execution", sourceBusinessId: claimA1ExecForFact.id },
          include: { impacts: true }
        }),
        ownerDb.operatingFact.findFirstOrThrow({
          where: { sourceType: "expense_claim_payment_execution", sourceBusinessId: claimOpen1ExecForFact.id },
          include: { impacts: true }
        })
      ]);
      expect(factA1.sourceSnapshot).toMatchObject({
        paymentBatchId: String(createdBatch.body.id),
        voucherFileId: companyVoucherId
      });
      expect(factOpen1.sourceSnapshot).toMatchObject({
        paymentBatchId: String(openingBatchRes.body.id),
        voucherFileId: openingVoucherId,
        openingTreatment: "included_in_opening"
      });
      expect(factOpen1.impacts.map((i) => i.impactKind)).toEqual(["payable_decrease"]);

      // Verify FundAccount ledger entries show paymentBatch metadata
      const ledgerRes = await request(
        `/fund-accounts/${encodeURIComponent(companyScopeKey)}`,
        "GET",
        undefined,
        financeDirector.token
      );
      expect(ledgerRes.status).toBe(200);
      const ledgerText = JSON.stringify(ledgerRes.body);
      expect(ledgerText).toContain("paymentBatch");
      expect(ledgerText).toContain("批量合付");

      // 6. Verify Project B executions share 1 batch voucher and ArchiveBundleService deduplicates it inside ZIP entries
      const projectBExecs = await ownerDb.expenseClaimPaymentExecution.findMany({
        where: { expenseClaimId: { in: [claimCashB1.id, claimCashB2.id] } },
        include: { paymentBatch: { select: { voucherFileId: true } } }
      });
      expect(projectBExecs).toHaveLength(2);
      expect(projectBExecs.every((e) => e.voucherFileId === null && e.paymentBatch?.voucherFileId === cashVoucherId)).toBe(true);
      const archiveBundle = app.get(ArchiveBundleService);
      const projectBZip = await archiveBundle.downloadProject(projectB.id, financeDirector.user.id);
      expect(projectBZip.buffer.length).toBeGreaterThan(0);
      const parsedZip = new PizZip(projectBZip.buffer);
      const cashBatchEntries = Object.keys(parsedZip.files).filter((name) => name.includes("cash-batch"));
      expect(cashBatchEntries).toHaveLength(1);
      const manifestEntry = parsedZip.file("项目档案清单.json")?.asText() ?? "";
      expect(manifestEntry.match(/cash-batch\.png/g)?.length).toBe(1);

      // 7. DB triggers: witness trigger rejects wrong secret (42501), non-keeper (42501), and unfunded public_cash batch (23514);
      //    immutable trigger blocks UPDATE and DELETE even by DB owner
      const secret = process.env.OPERATING_LEDGER_DB_WRITE_SECRET ?? "";
      expect(secret.length).toBeGreaterThan(0);
      const dummyVoucher = await ownerDb.fileObject.create({
        data: {
          bucket: "local-private",
          objectKey: `fixture/witness-guard-${randomUUID()}.png`,
          originalName: "witness.png",
          mimeType: "image/png",
          sizeBytes: 68,
          uploadedByUserId: custodian.user.id,
          contentSha256: "b".repeat(64),
          storageStatus: "active"
        }
      });
      const witClaim1 = await createApprovedClaim({
        code: `BX-WT1-${suffix}`,
        projectId: projectB.id,
        amountCents: 1500n,
        withApprovedCostFact: true
      });
      const witClaim2 = await createApprovedClaim({
        code: `BX-WT2-${suffix}`,
        projectId: projectB.id,
        amountCents: 2500n,
        withApprovedCostFact: true
      });
      const dummyItemsJson = JSON.stringify([
        { expenseClaimId: witClaim1.id, amountCents: "1500" },
        { expenseClaimId: witClaim2.id, amountCents: "2500" }
      ]);
      const callCashBatchFn = (actorId: string, cred: string, enforceImmediate = false) =>
        db.$transaction(async (tx) => {
          await tx.$queryRawUnsafe(
            `SELECT public.jg_record_expense_public_cash_batch_voucher($1,$2,$3,$4,$5,$6,$7,$8::timestamp,$9,$10,$11,$12,$13::jsonb,$14,$15)`,
            randomUUID(),
            `HBFK-WIT-${suffix}`,
            `idem-wit-${randomUUID()}`,
            "c".repeat(64),
            actorId,
            "user:emp-1",
            "张三",
            "2026-12-06T00:00:00Z",
            "cash",
            dummyVoucher.id,
            null,
            latestCashReg.id,
            dummyItemsJson,
            cred,
            "not_included"
          );
          if (enforceImmediate) {
            await tx.$executeRawUnsafe(
              `SET CONSTRAINTS public."jg_expense_public_cash_batch_debit_trg" IMMEDIATE`
            );
          }
        });

      await expect(callCashBatchFn(custodian.user.id, "wrong-secret")).rejects.toThrow(
        /EXPENSE_PUBLIC_CASH_VOUCHER_AUTHORITY|42501/
      );
      await expect(callCashBatchFn(nonCustodianDir.user.id, secret)).rejects.toThrow(
        /EXPENSE_PUBLIC_CASH_VOUCHER_KEEPER|42501/
      );
      await expect(callCashBatchFn(custodian.user.id, secret, true)).rejects.toThrow(
        /EXPENSE_PUBLIC_CASH_BATCH_DEBIT_REQUIRED|23514/
      );

      // Direct INSERT into ExpenseClaimPaymentBatch with scopeKey = 'public_cash' (even with spoofed GUC) must be rejected
      const directPublicCashVoucher = await uploadVoucher(custodian.token, "public_cash", "direct-cash-hdr.png");
      await expect(
        db.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(
            `SELECT set_config('jiangkong.public_cash_batch_xid', txid_current()::text, true)`
          );
          await tx.$executeRawUnsafe(
            `INSERT INTO public."ExpenseClaimPaymentBatch" ("id","code","idempotencyKey","payloadFingerprint","voucherFileId","accountId","scopeKey","actualPayerCompanyId","actualPayerName","payeeIdentityKey","payeeDisplayName","paymentMethod","paidAt","totalAmountCents","claimCount","recordedByUserId") VALUES ($1,$2,$3,$4,$5,$6,'public_cash',NULL,'公共现金','user:emp-1','张三','cash','2026-12-06T00:00:00Z'::timestamp,10000,2,$7)`,
            randomUUID(),
            `HBFK-DIR-CASH-${suffix}`,
            `idem-dir-cash-${randomUUID()}`,
            "d".repeat(64),
            directPublicCashVoucher,
            cashAcc.id,
            custodian.user.id
          );
        })
      ).rejects.toThrow(/公共现金合并实付必须通过受控公共现金过程写入|42501/);

      // Direct INSERT of an orphan company-account ExpenseClaimPaymentBatch header (0 executions) must be rolled back at commit
      // (Note: Prisma 5.22 interactive $transaction does not surface COMMIT-time errors, so verify the row was rolled back!)
      const orphanVoucher1 = await uploadVoucher(cashier.token, companyScopeKey, "orphan-batch-hdr-1.png");
      const orphanId1 = randomUUID();
      try {
        await db.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(
            `INSERT INTO public."ExpenseClaimPaymentBatch" ("id","code","idempotencyKey","payloadFingerprint","voucherFileId","accountId","scopeKey","actualPayerCompanyId","actualPayerName","payeeIdentityKey","payeeDisplayName","paymentMethod","paidAt","totalAmountCents","claimCount","recordedByUserId") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'user:emp-1','张三','bank_transfer','2026-12-06T00:00:00Z'::timestamp,10000,2,$10)`,
            orphanId1,
            `HBFK-ORPHAN1-${suffix}`,
            `idem-orphan1-${randomUUID()}`,
            "e".repeat(64),
            orphanVoucher1,
            companyAcc.id,
            companyScopeKey,
            company.id,
            company.name,
            cashier.user.id
          );
        });
      } catch {
        // Expected rollback error if surfaced by driver
      }
      expect(await ownerDb.expenseClaimPaymentBatch.findUnique({ where: { id: orphanId1 } })).toBeNull();

      // And with SET CONSTRAINTS ... IMMEDIATE inside the tx, Prisma surfaces SQLSTATE 23514 directly
      const orphanVoucher2 = await uploadVoucher(cashier.token, companyScopeKey, "orphan-batch-hdr-2.png");
      await expect(
        db.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(
            `INSERT INTO public."ExpenseClaimPaymentBatch" ("id","code","idempotencyKey","payloadFingerprint","voucherFileId","accountId","scopeKey","actualPayerCompanyId","actualPayerName","payeeIdentityKey","payeeDisplayName","paymentMethod","paidAt","totalAmountCents","claimCount","recordedByUserId") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'user:emp-1','张三','bank_transfer','2026-12-06T00:00:00Z'::timestamp,10000,2,$10)`,
            randomUUID(),
            `HBFK-ORPHAN2-${suffix}`,
            `idem-orphan2-${randomUUID()}`,
            "f".repeat(64),
            orphanVoucher2,
            companyAcc.id,
            companyScopeKey,
            company.id,
            company.name,
            cashier.user.id
          );
          await tx.$executeRawUnsafe(
            `SET CONSTRAINTS public."ExpenseClaimPaymentBatch_require_executions_trg" IMMEDIATE`
          );
        })
      ).rejects.toThrow(/合并实付批次必须包含完整且金额守恒的明细实付记录|23514/);

      await expect(
        ownerDb.$executeRawUnsafe(
          `UPDATE public."ExpenseClaimPaymentBatch" SET "note" = 'tamper' WHERE "id" = '${String(createdBatch.body.id)}'`
        )
      ).rejects.toThrow(/不可修改|不可删除|23514/);
      await expect(
        ownerDb.$executeRawUnsafe(
          `DELETE FROM public."ExpenseClaimPaymentBatch" WHERE "id" = '${String(createdBatch.body.id)}'`
        )
      ).rejects.toThrow(/不可修改|不可删除|23514/);

      // 8. Single-execution refund compatibility on claimA1's execution from company batch (sibling claimDaily stays paid)
      const claimA1Exec = await ownerDb.expenseClaimPaymentExecution.findFirstOrThrow({
        where: { expenseClaimId: claimA1.id }
      });
      await ownerDb.paymentExecutionRefund.create({
        data: {
          idempotencyKey: `refund-${suffix}`,
          executionType: "expense_claim_payment_execution",
          expenseClaimPaymentExecutionId: claimA1Exec.id,
          projectId: projectA.id,
          accountId: companyAcc.id,
          amountCents: 2000n,
          receivedAt: new Date("2026-12-07T00:00:00Z"),
          reason: "批量付款单笔部分退回测试",
          evidenceReference: `RF-${suffix}`,
          recordedByUserId: cashier.user.id,
          payloadFingerprint: "a".repeat(64)
        }
      });
      const detailAfterRefund = await request(`/expense-claims/${claimA1.id}`, "GET", undefined, cashier.token);
      expect(detailAfterRefund.status).toBe(200);
      expect(
        (detailAfterRefund.body.paymentCapacity as { netPaidCents: string; refundedCents: string }).refundedCents
      ).toBe("2000");
      expect(
        (detailAfterRefund.body.paymentCapacity as { netPaidCents: string }).netPaidCents
      ).toBe("10000");
      const siblingAfterRefund = await request(`/expense-claims/${claimDaily.id}`, "GET", undefined, cashier.token);
      expect(siblingAfterRefund.status).toBe(200);
      expect(siblingAfterRefund.body.status).toBe("paid");
      expect(
        (siblingAfterRefund.body.paymentCapacity as { refundedCents: string }).refundedCents
      ).toBe("0");

      // 9. Concurrent overlapping batch race ([c2, c1] vs [c3, c2]) -> exactly 1 succeeds (201), 1 fails (400/409), zero double-pay
      const raceClaim1 = await createApprovedClaim({
        code: `BX-RC1-${suffix}`,
        projectId: null,
        amountCents: 1500n
      });
      const raceClaim2 = await createApprovedClaim({
        code: `BX-RC2-${suffix}`,
        projectId: null,
        amountCents: 2500n
      });
      const raceClaim3 = await createApprovedClaim({
        code: `BX-RC3-${suffix}`,
        projectId: null,
        amountCents: 3500n
      });
      const regBeforeOverlapRace = await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { accountId: companyAcc.id, status: "confirmed" },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        include: { sources: true }
      });
      const srcOwnedRace = regBeforeOverlapRace.sources.find((s) => s.projectId === null)!;
      const [overlapVoucher1, overlapVoucher2] = await Promise.all([
        uploadVoucher(cashier.token, companyScopeKey, "overlap-race-1.png"),
        uploadVoucher(cashier.token, companyScopeKey, "overlap-race-2.png")
      ]);
      const [overlapRes1, overlapRes2] = await Promise.all([
        request(
          "/expense-claims/payment-batches",
          "POST",
          {
            idempotencyKey: `idem-overlap-1-${suffix}`,
            voucherFileId: overlapVoucher1,
            paymentMethod: "bank_transfer",
            paidAt: "2026-12-06",
            confirmationPassword: password,
            registeredFunding: {
              scopeKey: companyScopeKey,
              expectedRegistrationId: regBeforeOverlapRace.id,
              openingTreatment: "not_included"
            },
            items: [
              {
                expenseClaimId: raceClaim2.id,
                amountCents: "2500",
                sourceAllocations: [{ sourceBatchId: srcOwnedRace.id, amountCents: "2500" }]
              },
              {
                expenseClaimId: raceClaim1.id,
                amountCents: "1500",
                sourceAllocations: [{ sourceBatchId: srcOwnedRace.id, amountCents: "1500" }]
              }
            ]
          },
          cashier.token
        ),
        request(
          "/expense-claims/payment-batches",
          "POST",
          {
            idempotencyKey: `idem-overlap-2-${suffix}`,
            voucherFileId: overlapVoucher2,
            paymentMethod: "bank_transfer",
            paidAt: "2026-12-06",
            confirmationPassword: password,
            registeredFunding: {
              scopeKey: companyScopeKey,
              expectedRegistrationId: regBeforeOverlapRace.id,
              openingTreatment: "not_included"
            },
            items: [
              {
                expenseClaimId: raceClaim3.id,
                amountCents: "3500",
                sourceAllocations: [{ sourceBatchId: srcOwnedRace.id, amountCents: "3500" }]
              },
              {
                expenseClaimId: raceClaim2.id,
                amountCents: "2500",
                sourceAllocations: [{ sourceBatchId: srcOwnedRace.id, amountCents: "2500" }]
              }
            ]
          },
          cashier.token
        )
      ]);
      const overlapStatuses = [overlapRes1.status, overlapRes2.status].sort((a, b) => a - b);
      expect(overlapStatuses[0]).toBe(201);
      expect([400, 409]).toContain(overlapStatuses[1]);
      const raceClaim2Execs = await ownerDb.expenseClaimPaymentExecution.findMany({
        where: { expenseClaimId: raceClaim2.id }
      });
      expect(raceClaim2Execs).toHaveLength(1);

      // 10. Concurrent shared FileObject advisory-lock race (disjoint claims competing for the exact same voucherFileId)
      const fileRaceClaims = await Promise.all([
        createApprovedClaim({ code: `BX-FR1-${suffix}`, projectId: null, amountCents: 1000n }),
        createApprovedClaim({ code: `BX-FR2-${suffix}`, projectId: null, amountCents: 1000n }),
        createApprovedClaim({ code: `BX-FR3-${suffix}`, projectId: null, amountCents: 1000n }),
        createApprovedClaim({ code: `BX-FR4-${suffix}`, projectId: null, amountCents: 1000n })
      ]);
      const regBeforeFileRace = await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { accountId: companyAcc.id, status: "confirmed" },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        include: { sources: true }
      });
      const srcOwnedFileRace = regBeforeFileRace.sources.find((s) => s.projectId === null)!;
      const sharedRaceVoucher = await uploadVoucher(cashier.token, companyScopeKey, "shared-file-race.png");
      const [fileRaceRes1, fileRaceRes2] = await Promise.all([
        request(
          "/expense-claims/payment-batches",
          "POST",
          {
            idempotencyKey: `idem-file-race-1-${suffix}`,
            voucherFileId: sharedRaceVoucher,
            paymentMethod: "bank_transfer",
            paidAt: "2026-12-06",
            confirmationPassword: password,
            registeredFunding: {
              scopeKey: companyScopeKey,
              expectedRegistrationId: regBeforeFileRace.id,
              openingTreatment: "not_included"
            },
            items: [
              {
                expenseClaimId: fileRaceClaims[0].id,
                amountCents: "1000",
                sourceAllocations: [{ sourceBatchId: srcOwnedFileRace.id, amountCents: "1000" }]
              },
              {
                expenseClaimId: fileRaceClaims[1].id,
                amountCents: "1000",
                sourceAllocations: [{ sourceBatchId: srcOwnedFileRace.id, amountCents: "1000" }]
              }
            ]
          },
          cashier.token
        ),
        request(
          "/expense-claims/payment-batches",
          "POST",
          {
            idempotencyKey: `idem-file-race-2-${suffix}`,
            voucherFileId: sharedRaceVoucher,
            paymentMethod: "bank_transfer",
            paidAt: "2026-12-06",
            confirmationPassword: password,
            registeredFunding: {
              scopeKey: companyScopeKey,
              expectedRegistrationId: regBeforeFileRace.id,
              openingTreatment: "not_included"
            },
            items: [
              {
                expenseClaimId: fileRaceClaims[2].id,
                amountCents: "1000",
                sourceAllocations: [{ sourceBatchId: srcOwnedFileRace.id, amountCents: "1000" }]
              },
              {
                expenseClaimId: fileRaceClaims[3].id,
                amountCents: "1000",
                sourceAllocations: [{ sourceBatchId: srcOwnedFileRace.id, amountCents: "1000" }]
              }
            ]
          },
          cashier.token
        )
      ]);
      const fileRaceStatuses = [fileRaceRes1.status, fileRaceRes2.status].sort((a, b) => a - b);
      expect(fileRaceStatuses[0]).toBe(201);
      expect([400, 409]).toContain(fileRaceStatuses[1]);
      const batchesWithSharedVoucher = await ownerDb.expenseClaimPaymentBatch.findMany({
        where: { voucherFileId: sharedRaceVoucher }
      });
      expect(batchesWithSharedVoucher).toHaveLength(1);

      // 11. Bidirectional voucher collision against all 4 #385 tables
      const collisionScope = companyScopeKey;
      const [colFileOffline, colFileIncome, colFileCashRet, colFileAdvance] = await Promise.all([
        uploadVoucher(cashier.token, collisionScope, "offline.png"),
        uploadVoucher(cashier.token, collisionScope, "income.png"),
        uploadVoucher(cashier.token, collisionScope, "cashret.png"),
        uploadVoucher(cashier.token, collisionScope, "advance.png")
      ]);
      const colOfflineApprovalFile = await uploadVoucher(cashier.token, collisionScope, "offline-ap.png");
      await ownerDb.offlinePaidBackfillRecord.create({
        data: {
          code: `COL-OFF-${suffix}`,
          status: "pending_review",
          businessType: "incidental_expense",
          accountId: companyAcc.id,
          scopeKey: companyScopeKey,
          accountKind: "company",
          accountNameSnapshot: company.name,
          companyEntityId: company.id,
          openingTreatment: "included_in_opening",
          paidOn: "2026-12-01",
          paidAmountCents: 1000n,
          payeeName: "冲突方",
          summary: "385冲突测试",
          reason: "385冲突测试",
          combinedApprovalAndPaymentProof: false,
          approvalProofFileId: colOfflineApprovalFile,
          paymentVoucherFileId: colFileOffline,
          createdByUserId: cashier.user.id,
          createdByNameSnapshot: cashier.user.name,
          createdByRoleKey: "finance_staff",
          idempotencyKey: `col-off-${suffix}`,
          payloadFingerprint: "a".repeat(64)
        }
      });
      await ownerDb.nonOperatingIncomeRegistration.create({
        data: {
          code: `COL-INC-${suffix}`,
          status: "pending_review",
          openingTreatment: "included_in_opening",
          anchorAsOfDate: "2026-12-01",
          accountId: companyAcc.id,
          scopeKey: companyScopeKey,
          accountKind: "company",
          accountNameSnapshot: company.name,
          companyEntityId: company.id,
          incomeCategory: "other",
          payerName: "冲突缴款方",
          amountCents: 1000n,
          receivedOn: "2026-11-30",
          evidenceReference: "INC-COL",
          evidenceFileId: colFileIncome,
          createdByUserId: cashier.user.id,
          idempotencyKey: `col-inc-${suffix}`,
          payloadFingerprint: "b".repeat(64)
        }
      });
      await ownerDb.projectCashReturnRegistration.create({
        data: {
          code: `COL-RET-${suffix}`,
          status: "pending_review",
          openingTreatment: "included_in_opening",
          anchorAsOfDate: "2026-12-01",
          projectId: projectA.id,
          accountId: companyAcc.id,
          sourceKind: "other",
          grossReturnedAmountCents: 1000n,
          handlingFeeAmountCents: 0n,
          netCashReceivedCents: 1000n,
          receivedOn: "2026-11-30",
          evidenceReference: "RET-COL",
          evidenceFileId: colFileCashRet,
          createdByUserId: cashier.user.id,
          idempotencyKey: `col-ret-${suffix}`,
          payloadFingerprint: "c".repeat(64)
        }
      });
      await ownerDb.registeredFundAdvanceReceipt.create({
        data: {
          code: `COL-ADV-${suffix}`,
          status: "pending_review",
          openingTreatment: "included_in_opening",
          anchorAsOfDate: "2026-12-01",
          accountId: companyAcc.id,
          contributorKind: "other",
          contributorId: `party-col-${suffix}`,
          contributorNameSnapshot: "冲突垫资方",
          historicalRepaymentStatus: "unrepaid",
          historicalRepaidYuan: "0",
          amountYuan: "100.0000",
          receivedOn: "2026-11-30",
          evidenceReference: "ADV-COL",
          evidenceFileId: colFileAdvance,
          createdByUserId: cashier.user.id,
          idempotencyKey: `col-adv-${suffix}`,
          payloadFingerprint: "d".repeat(64)
        }
      });

      const regForCol = await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { accountId: companyAcc.id, status: "confirmed" },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        include: { sources: true }
      });
      const srcOwnedCol = regForCol.sources.find((s) => s.projectId === null)!;
      const colPairA = await createApprovedClaim({ code: `BX-CA-${suffix}`, projectId: null, amountCents: 500n });
      const colPairB = await createApprovedClaim({ code: `BX-CB-${suffix}`, projectId: null, amountCents: 500n });

      for (const [label, conflictFileId] of [
        ["offline", colFileOffline],
        ["income", colFileIncome],
        ["cashret", colFileCashRet],
        ["advance", colFileAdvance]
      ] as const) {
        const colRes = await request(
          "/expense-claims/payment-batches",
          "POST",
          {
            idempotencyKey: `idem-col-385-${label}-${suffix}`,
            voucherFileId: conflictFileId,
            paymentMethod: "bank_transfer",
            paidAt: "2026-12-06",
            confirmationPassword: password,
            registeredFunding: {
              scopeKey: companyScopeKey,
              expectedRegistrationId: regForCol.id,
              openingTreatment: "not_included"
            },
            items: [
              {
                expenseClaimId: colPairA.id,
                amountCents: "500",
                sourceAllocations: [{ sourceBatchId: srcOwnedCol.id, amountCents: "500" }]
              },
              {
                expenseClaimId: colPairB.id,
                amountCents: "500",
                sourceAllocations: [{ sourceBatchId: srcOwnedCol.id, amountCents: "500" }]
              }
            ]
          },
          cashier.token
        );
        expect([400, 409]).toContain(colRes.status);
      }

      // Also verify reverse direction: all 4 #385 triggers reject companyVoucherId owned by ExpenseClaimPaymentBatch
      await expect(
        ownerDb.offlinePaidBackfillRecord.create({
          data: {
            code: `COL-REV-OFF-${suffix}`,
            status: "pending_review",
            businessType: "incidental_expense",
            accountId: companyAcc.id,
            scopeKey: companyScopeKey,
            accountKind: "company",
            accountNameSnapshot: company.name,
            companyEntityId: company.id,
            openingTreatment: "included_in_opening",
            paidOn: "2026-12-01",
            paidAmountCents: 1000n,
            payeeName: "反向冲突",
            summary: "反向冲突",
            reason: "反向冲突",
            combinedApprovalAndPaymentProof: true,
            approvalProofFileId: companyVoucherId,
            createdByUserId: cashier.user.id,
            createdByNameSnapshot: cashier.user.name,
            createdByRoleKey: "finance_staff",
            idempotencyKey: `col-rev-off-${suffix}`,
            payloadFingerprint: "e".repeat(64)
          }
        })
      ).rejects.toThrow(/Unique constraint failed|文件|凭证|绑定|占用|已被|23505|23514|P0001/u);
      await expect(
        ownerDb.nonOperatingIncomeRegistration.create({
          data: {
            code: `COL-REV-INC-${suffix}`,
            status: "pending_review",
            openingTreatment: "included_in_opening",
            anchorAsOfDate: "2026-12-01",
            accountId: companyAcc.id,
            scopeKey: companyScopeKey,
            accountKind: "company",
            accountNameSnapshot: company.name,
            companyEntityId: company.id,
            incomeCategory: "other",
            payerName: "反向冲突",
            amountCents: 1000n,
            receivedOn: "2026-11-30",
            evidenceReference: "REV-INC",
            evidenceFileId: companyVoucherId,
            createdByUserId: cashier.user.id,
            idempotencyKey: `col-rev-inc-${suffix}`,
            payloadFingerprint: "e".repeat(64)
          }
        })
      ).rejects.toThrow(/Unique constraint failed|文件|凭证|绑定|占用|已被|23505|23514|P0001/u);
      await expect(
        ownerDb.projectCashReturnRegistration.create({
          data: {
            code: `COL-REV-RET-${suffix}`,
            status: "pending_review",
            openingTreatment: "included_in_opening",
            anchorAsOfDate: "2026-12-01",
            projectId: projectA.id,
            accountId: companyAcc.id,
            sourceKind: "other",
            grossReturnedAmountCents: 1000n,
            handlingFeeAmountCents: 0n,
            netCashReceivedCents: 1000n,
            receivedOn: "2026-11-30",
            evidenceReference: "REV-RET",
            evidenceFileId: companyVoucherId,
            createdByUserId: cashier.user.id,
            idempotencyKey: `col-rev-ret-${suffix}`,
            payloadFingerprint: "e".repeat(64)
          }
        })
      ).rejects.toThrow(/Unique constraint failed|文件|凭证|绑定|占用|已被|23505|23514|P0001/u);
      await expect(
        ownerDb.registeredFundAdvanceReceipt.create({
          data: {
            code: `COL-REV-ADV-${suffix}`,
            status: "pending_review",
            openingTreatment: "included_in_opening",
            anchorAsOfDate: "2026-12-01",
            accountId: companyAcc.id,
            contributorKind: "other",
            contributorId: `party-rev-${suffix}`,
            contributorNameSnapshot: "反向冲突",
            historicalRepaymentStatus: "unrepaid",
            historicalRepaidYuan: "0",
            amountYuan: "100.0000",
            receivedOn: "2026-11-30",
            evidenceReference: "REV-ADV",
            evidenceFileId: companyVoucherId,
            createdByUserId: cashier.user.id,
            idempotencyKey: `col-rev-adv-${suffix}`,
            payloadFingerprint: "e".repeat(64)
          }
        })
      ).rejects.toThrow(/Unique constraint failed|文件|凭证|绑定|占用|已被|23505|23514|P0001/u);

      // 12. BigInt > Number.MAX_SAFE_INTEGER (9007199254740995n) batch round-trip + preview() idempotencyKey recovery
      const bigCompany = await ownerDb.companyEntity.create({
        data: {
          name: `大额精度公司-${suffix}`,
          unifiedSocialCreditCode: `91530100BIG${suffix.slice(0, 7).toUpperCase()}`,
          dataStatus: "complete",
          isActive: true
        }
      });
      const bigScopeKey = `company:${bigCompany.id}`;
      const bigAcc = await ownerDb.registeredFundAccount.create({
        data: {
          scopeKey: bigScopeKey,
          kind: "company",
          companyEntityId: bigCompany.id
        }
      });
      const bigReg = await ownerDb.fundAccountBalanceRegistration.create({
        data: {
          accountId: bigAcc.id,
          version: 1,
          kind: "opening",
          asOfDate: "2026-12-01",
          balanceYuan: "200000000000000.0000",
          reason: "大额精度测试期初余额",
          evidenceReference: "BIG-INIT-001",
          reconciliationNote: "大额精度测试",
          idempotencyKey: `init-big-${suffix}`,
          payloadFingerprint: `fp-init-big-${suffix}`,
          status: "confirmed",
          createdByUserId: financeDirector.user.id,
          confirmedByUserId: financeDirector.user.id,
          confirmedAt: new Date("2026-12-01T00:00:00Z"),
          sources: {
            create: [
              {
                lineNo: 1,
                projectId: null,
                sourceStatus: "known",
                sourceName: "大额自有资金",
                projectStatus: "company_daily",
                amountYuan: "200000000000000.0000"
              }
            ]
          }
        },
        include: { sources: true }
      });
      const bigSrc = bigReg.sources[0];
      const bigAmount1 = 5000000000000001n;
      const bigAmount2 = 4007199254740994n;
      const bigTotal = bigAmount1 + bigAmount2; // 9007199254740995n > Number.MAX_SAFE_INTEGER (9007199254740991)
      expect(bigTotal > BigInt(Number.MAX_SAFE_INTEGER)).toBe(true);
      const [bigClaim1, bigClaim2] = await Promise.all([
        ownerDb.expenseClaim.create({
          data: {
            code: `BX-BIG1-${suffix}`,
            claimType: "reimbursement",
            status: "approved_pending_payment",
            projectId: null,
            companyEntityId: bigCompany.id,
            companyEntityNameSnapshot: bigCompany.name,
            applicantUserId: applicant.user.id,
            applicantNameSnapshot: applicant.user.name,
            applicantPhoneSnapshot: applicant.user.phone,
            handledByUserId: applicant.user.id,
            handledByNameSnapshot: applicant.user.name,
            payeeNameSnapshot: applicant.user.name,
            payeeAccountNameSnapshot: applicant.user.name,
            payeeBankNameSnapshot: "建行昆明分行",
            payeeBankAccountSnapshot: "6227000100029999",
            reason: `大额精度测试1-${suffix}`,
            requestedAmountCents: bigAmount1,
            requestedAmountYuan: "50000000000000.0100",
            loanOffsetAmountCents: 0n,
            companyPayableAmountCents: bigAmount1,
            fundedAmountCents: 0n,
            paymentSubject: "pending",
            submittedAt: new Date("2026-12-02T00:00:00Z"),
            approvedAt: new Date("2026-12-03T00:00:00Z")
          }
        }),
        ownerDb.expenseClaim.create({
          data: {
            code: `BX-BIG2-${suffix}`,
            claimType: "reimbursement",
            status: "approved_pending_payment",
            projectId: null,
            companyEntityId: bigCompany.id,
            companyEntityNameSnapshot: bigCompany.name,
            applicantUserId: applicant.user.id,
            applicantNameSnapshot: applicant.user.name,
            applicantPhoneSnapshot: applicant.user.phone,
            handledByUserId: applicant.user.id,
            handledByNameSnapshot: applicant.user.name,
            payeeNameSnapshot: applicant.user.name,
            payeeAccountNameSnapshot: applicant.user.name,
            payeeBankNameSnapshot: "建行昆明分行",
            payeeBankAccountSnapshot: "6227000100029999",
            reason: `大额精度测试2-${suffix}`,
            requestedAmountCents: bigAmount2,
            requestedAmountYuan: "40071992547409.9400",
            loanOffsetAmountCents: 0n,
            companyPayableAmountCents: bigAmount2,
            fundedAmountCents: 0n,
            paymentSubject: "pending",
            submittedAt: new Date("2026-12-02T00:00:00Z"),
            approvedAt: new Date("2026-12-03T00:00:00Z")
          }
        })
      ]);
      const bigVoucherId = await uploadVoucher(cashier.token, bigScopeKey, "big-batch.png");
      const bigIdempotencyKey = `idem-big-${suffix}`;
      const bigBatchRes = await request(
        "/expense-claims/payment-batches",
        "POST",
        {
          idempotencyKey: bigIdempotencyKey,
          voucherFileId: bigVoucherId,
          paymentMethod: "bank_transfer",
          paidAt: "2026-12-06",
          confirmationPassword: password,
          registeredFunding: {
            scopeKey: bigScopeKey,
            expectedRegistrationId: bigReg.id,
            openingTreatment: "not_included"
          },
          items: [
            {
              expenseClaimId: bigClaim1.id,
              amountCents: bigAmount1.toString(),
              sourceAllocations: [{ sourceBatchId: bigSrc.id, amountCents: bigAmount1.toString() }]
            },
            {
              expenseClaimId: bigClaim2.id,
              amountCents: bigAmount2.toString(),
              sourceAllocations: [{ sourceBatchId: bigSrc.id, amountCents: bigAmount2.toString() }]
            }
          ]
        },
        cashier.token
      );
      expect(bigBatchRes.status).toBe(201);
      expect(bigBatchRes.body.totalAmountCents).toBe("9007199254740995");

      // preview() recovery with idempotencyKey recovers recorded batch even after claims become paid
      const bigPreviewRecover = await request(
        "/expense-claims/payment-batches/preview",
        "POST",
        {
          claimIds: [bigClaim1.id, bigClaim2.id],
          scopeKey: bigScopeKey,
          idempotencyKey: bigIdempotencyKey
        },
        cashier.token
      );
      expect(bigPreviewRecover.status).toBe(201);
      expect(bigPreviewRecover.body).toMatchObject({
        alreadyRecorded: true,
        totalAmountCents: "9007199254740995",
        claimCount: 2,
        recordedBatch: {
          id: bigBatchRes.body.id,
          code: bigBatchRes.body.code,
          totalAmountCents: "9007199254740995",
          claimCount: 2,
          scopeKey: bigScopeKey,
          accountId: bigAcc.id
        }
      });
    } finally {
      await app.close();
      await ownerDb.$disconnect();
    }
  },
  120_000
);
