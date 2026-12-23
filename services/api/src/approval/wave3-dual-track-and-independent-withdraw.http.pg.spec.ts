import "reflect-metadata";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { chinaDateOnly } from "@jiangkong/shared-domain";
import { Prisma, PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { PDFDocument } from "pdf-lib";
import { AppModule } from "../app.module";
import { apiJsonReplacer } from "../api-json-replacer";
import { PrismaService } from "../database/prisma.service";
import { createApiValidationPipe } from "../validation/api-validation";

const acceptance = process.env.WAVE3_PG16_RUN === "1" ? test : test.skip;

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=",
  "base64"
);

function shiftChinaDate(yyyyMmDd: string, deltaDays: number): string {
  const [y, m, d] = yyyyMmDd.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + deltaDays));
  const yr = dt.getUTCFullYear();
  const mo = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dy = String(dt.getUTCDate()).padStart(2, "0");
  return `${yr}-${mo}-${dy}`;
}

async function createMinimalPdfBuffer(label: string): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([200, 200]);
  page.drawText(label, { x: 20, y: 100, size: 12 });
  return Buffer.from(await pdf.save());
}

acceptance(
  "Wave 3 real PG16 HTTP/SQL E2E verification: Classes A/B/C/D/E/F withdraw-to-draft, allocation sub-table rebuilds, unique index release, ghost todo elimination, concurrency races & 8 new UserFormDraft keys",
  async () => {
    const runtimeUrl = new URL(process.env.DATABASE_URL ?? "");
    const ownerUrl = new URL(process.env.WAVE3_OWNER_DATABASE_URL ?? "");
    const fileRoot = process.env.FILE_STORAGE_ROOT ?? "";
    if (
      process.env.NODE_ENV !== "test" ||
      runtimeUrl.hostname !== "127.0.0.1" ||
      ownerUrl.hostname !== "127.0.0.1" ||
      !runtimeUrl.port ||
      process.env.FILE_STORAGE_DRIVER !== "local" ||
      !fileRoot
    ) {
      throw new Error("WAVE3_PG16_REQUIRES_ISOLATED_PG16");
    }

    const ownerDb = new PrismaClient({ datasources: { db: { url: ownerUrl.href } } });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const app: INestApplication = moduleRef.createNestApplication({ logger: ["error"] });

    try {
      app.getHttpAdapter().getInstance().set("json replacer", apiJsonReplacer);
      app.useGlobalPipes(createApiValidationPipe());
      await app.listen(0, "127.0.0.1");
      const base = await app.getUrl();
      const db = app.get(PrismaService);

      // =========================================================================
      // 0. Prove NestJS runs strictly as restricted non-superuser jiangkong_runtime
      //    and verify Migration #419 catalog invariants (no DELETE on main tables,
      //    0 PUBLIC EXECUTE leaks on migration #419 trigger functions)
      // =========================================================================
      const [identity] = await db.$queryRaw<Array<{ actor: string; superuser: boolean }>>`
        SELECT current_user::text AS actor,
               (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser
      `;
      expect(identity).toEqual({ actor: "jiangkong_runtime", superuser: false });

      // Least-privilege catalog assertion: Migration #419 MUST NOT grant DELETE on any
      // non-pristine-draft append-only main business table to jiangkong_runtime (25 tables).
      const [deletePrivCheck] = await ownerDb.$queryRaw<Array<{ matched: bigint; delete_leaks: bigint }>>`
        WITH expected_tables(tbl) AS (
          SELECT unnest(ARRAY[
            'FundAccountBalanceRegistration',
            'ProjectOwnerContract',
            'ProjectOwnerContractSupplement',
            'BankFeeRegistration',
            'NonOperatingIncomeRegistration',
            'CompanyPoolReceipt',
            'RegisteredFundAdvanceReceipt',
            'ProjectCashReturnRegistration',
            'OutboundLoan',
            'OutboundLoanRepayment',
            'LoanBilateralOffsetRecord',
            'OfflinePaidBackfillRecord',
            'PrincipalRepaymentBackfillRecord',
            'ContractLegacyDebtOffset',
            'ContractSignedChange',
            'ContractV2ArchiveReview',
            'ContractEconomicReview',
            'ContractBankVerificationRequest',
            'ContractProxyExecution',
            'UpwardContractAmountRevision',
            'UpwardReceiptMatch',
            'RegisteredFundTransfer',
            'RegisteredFundTransferAction',
            'PaymentExecutionCorrection',
            'OperatingCostAttributionConfirmation'
          ])
        )
        SELECT
          count(*) FILTER (WHERE to_regclass(format('public.%I', tbl)) IS NOT NULL) AS matched,
          count(*) FILTER (WHERE has_table_privilege('jiangkong_runtime', format('public.%I', tbl), 'DELETE')) AS delete_leaks
        FROM expected_tables
      `;
      expect(Number(deletePrivCheck?.matched ?? -1)).toBe(25);
      expect(Number(deletePrivCheck?.delete_leaks ?? -1)).toBe(0);

      // Verify ALL 38 Migration #419 functions exist, pin search_path, and revoke PUBLIC EXECUTE
      const [publicExecCheck] = await ownerDb.$queryRaw<Array<{ matched: bigint; leaks: bigint }>>`
        SELECT
          count(*) AS matched,
          count(*) FILTER (
            WHERE has_function_privilege('public', p.oid, 'EXECUTE')
               OR NOT EXISTS (
                 SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) cfg
                 WHERE cfg LIKE 'search_path=%'
               )
          ) AS leaks
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname IN (
            'jg_registered_fund_registration_insert',
            'jg_registered_fund_immutable',
            'jg_registered_fund_source_insert',
            'jg_fund_review_evidence',
            'jg_bank_fee_immutable',
            'jg_bank_fee_alloc_immutable',
            'jg_bank_fee_deduct_check',
            'jg_non_operating_income_immutable',
            'jg_company_pool_receipt_immutable',
            'jg_registered_fund_advance_immutable',
            'jg_registered_fund_advance_rolling_guard',
            'jg_project_cash_return_immutable',
            'jg_outbound_loan_immutable',
            'jg_outbound_loan_backfill_alloc_immutable',
            'jg_outbound_loan_disb_deduct_check',
            'jg_outbound_loan_repay_immutable',
            'jg_loan_bilateral_offset_immutable',
            'jg_offline_backfill_record_immutable',
            'jg_offline_backfill_alloc_immutable',
            'jg_principal_repayment_backfill_immutable',
            'jg_principal_repayment_backfill_alloc_immutable',
            'jg_principal_repayment_backfill_deduct_check',
            'jg_contract_legacy_debt_offset_immutable',
            'jg_contract_signed_change_history_guard',
            'protectContractEconomicReview',
            'jg_guard_contract_direct_review_v1',
            'guard_contract_bank_verification_request',
            'guard_enterprise_bank_event',
            'guard_contract_proxy_execution',
            'guard_upward_contract_amount_revision',
            'guard_upward_receipt_match',
            'jg_registered_fund_transfer_mutation',
            'jg_registered_fund_transfer_line_insert',
            'jg_registered_fund_transfer_consistency',
            'jg_payment_execution_correction_guard',
            'jg_expense_cash_cost_attribution_check',
            'pol279_entry_guard',
            'pol280_entry_guard'
          )
      `;
      expect(Number(publicExecCheck?.matched ?? -1)).toBe(38);
      expect(Number(publicExecCheck?.leaks ?? -1)).toBe(0);

      const request = async (
        reqPath: string,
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
        const res = await fetch(`${base}${reqPath}`, { method, headers, body: payload });
        const text = await res.text();
        let parsed: Record<string, unknown> = {};
        try {
          parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
        } catch {
          parsed = { raw: text };
        }
        return { status: res.status, body: parsed, rawText: text };
      };

      const unwrap = (body: Record<string, unknown>) =>
        (body.record ??
          body.item ??
          body.loan ??
          body.entry ??
          body.transfer ??
          body.batch ??
          body.handover ??
          body.registration ??
          body) as Record<string, unknown>;

      const expectStatus = (
        res: { status: number; body: Record<string, unknown>; rawText?: string },
        expected: number,
        label: string
      ) => {
        if (res.status !== expected) {
          throw new Error(`[${label}] expected HTTP ${expected}, got ${res.status}: ${res.rawText ?? JSON.stringify(res.body)}`);
        }
      };

      const suffix = randomUUID().slice(0, 8);
      const password = `Pw-${randomUUID()}`;
      const passwordHash = await hash(password, 4);
      const todayChina = chinaDateOnly(new Date());
      const anchorDate = shiftChinaDate(todayChina, -15);
      const afterAnchorDate = shiftChinaDate(todayChina, -5);
      const afterAnchorDate2 = shiftChinaDate(todayChina, -3);

      // =========================================================================
      // 1. Seed Projects, Companies, BusinessParties & Users
      // =========================================================================
      let projectA = await ownerDb.project.create({
        data: {
          code: `W3A-${suffix}`,
          name: `Wave3项目A-${suffix}`,
          isActive: true
        }
      });
      const companyA = await ownerDb.companyEntity.create({
        data: {
          name: `Wave3公司A-${suffix}`,
          unifiedSocialCreditCode: `91530100A${suffix.toUpperCase()}01`,
          dataStatus: "complete",
          isActive: true
        }
      });
      const companyB = await ownerDb.companyEntity.create({
        data: {
          name: `Wave3公司B-${suffix}`,
          unifiedSocialCreditCode: `91530100B${suffix.toUpperCase()}02`,
          dataStatus: "complete",
          isActive: true
        }
      });

      const roleSpecs: Array<{ slot: string; roleKey?: string; name: string; projectIds: Array<string | null> }> = [
        { slot: "project_manager", name: "项目经理", projectIds: [projectA.id] },
        { slot: "contract_staff", name: "合约员", projectIds: [projectA.id] },
        { slot: "contract_director", name: "合约主管", projectIds: [null] },
        { slot: "finance_director", name: "财务主管", projectIds: [null, projectA.id] },
        { slot: "finance_staff", name: "出纳", projectIds: [null, projectA.id] },
        { slot: "comprehensive_director", name: "综合部主管", projectIds: [null, projectA.id] },
        { slot: "comprehensive_director_2", roleKey: "comprehensive_director", name: "综合部副主管", projectIds: [null] },
        { slot: "deputy_general_manager", name: "副总经理", projectIds: [null] },
        { slot: "chairman", name: "董事长", projectIds: [null] },
        { slot: "employee", name: "员工", projectIds: [projectA.id] }
      ];

      const users: Record<string, { id: string; phone: string; name: string; token: string }> = {};
      for (const [index, spec] of roleSpecs.entries()) {
        const phone = `187${String(30000000 + index * 173 + (Number.parseInt(suffix.slice(0, 4), 16) % 90)).slice(0, 8)}`;
        const user = await ownerDb.user.create({
          data: {
            name: `W3${spec.name}`,
            phone,
            passwordHash,
            mustChangePassword: false,
            isActive: true
          }
        });
        const pos = await ownerDb.position.upsert({
          where: { key: spec.roleKey ?? spec.slot },
          update: {},
          create: { key: spec.roleKey ?? spec.slot, name: spec.name }
        });
        for (const pid of spec.projectIds) {
          await ownerDb.userPosition.create({
            data: { userId: user.id, positionId: pos.id, projectId: pid }
          });
          if (pid) {
            await ownerDb.projectMember.create({
              data: { projectId: pid, userId: user.id, positionKey: spec.roleKey ?? spec.slot }
            });
          }
        }
        await ownerDb.projectRosterMember.create({
          data: { projectId: projectA.id, userId: user.id }
        });
        const login = await request("/auth/login", "POST", { phone, password });
        expect(login.status).toBe(201);
        const token = (login.body.tokens as { accessToken: string }).accessToken;
        users[spec.slot] = { id: user.id, phone, name: user.name, token };

        if (
          [
            "project_manager",
            "contract_director",
            "finance_director",
            "comprehensive_director",
            "deputy_general_manager",
            "chairman"
          ].includes(spec.slot)
        ) {
          const sig = new FormData();
          sig.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), "sig.png");
          expect((await request("/me/signature/canvas", "POST", sig, token)).status).toBe(201);
        }
      }

      const affiliate = await ownerDb.businessParty.create({
        data: {
          name: `W3施工企业-${suffix}`,
          normalizedName: `w3-aff-${suffix}`,
          unifiedSocialCreditCode: `91530100C${suffix.toUpperCase()}03`,
          createdByUserId: users.chairman.id
        }
      });
      const affiliateVer = await ownerDb.businessPartyVersion.create({
        data: {
          businessPartyId: affiliate.id,
          versionNo: 1,
          snapshot: { name: affiliate.name, unifiedSocialCreditCode: affiliate.unifiedSocialCreditCode },
          createdByUserId: users.chairman.id
        }
      });
      const companyAVer = await ownerDb.companyEntityVersion.create({
        data: {
          companyEntityId: companyA.id,
          versionNo: 1,
          name: companyA.name,
          unifiedSocialCreditCode: companyA.unifiedSocialCreditCode,
          isActive: true,
          action: "create",
          actorUserId: users.chairman.id,
          actorRoleKey: "chairman"
        }
      });
      const companyBVer = await ownerDb.companyEntityVersion.create({
        data: {
          companyEntityId: companyB.id,
          versionNo: 1,
          name: companyB.name,
          unifiedSocialCreditCode: companyB.unifiedSocialCreditCode,
          isActive: true,
          action: "create",
          actorUserId: users.chairman.id,
          actorRoleKey: "chairman"
        }
      });
      const affAssign = await ownerDb.projectAffiliateAssignment.create({
        data: {
          projectId: projectA.id,
          businessPartyId: affiliate.id,
          businessPartyVersionId: affiliateVer.id,
          affiliateNameSnapshot: affiliate.name,
          affiliateCreditCodeSnapshot: affiliate.unifiedSocialCreditCode,
          effectiveFrom: new Date("2025-01-01T00:00:00.000Z"),
          changeReason: "Wave 3 PG16 配置",
          assignedByUserId: users.chairman.id
        }
      });
      for (const [co, ver] of [
        [companyA, companyAVer],
        [companyB, companyBVer]
      ] as const) {
        await ownerDb.companyEntity.update({
          where: { id: co.id },
          data: { currentVersionNo: 1 }
        });
        await ownerDb.projectParticipatingCompany.create({
          data: {
            projectId: projectA.id,
            companyEntityId: co.id,
            companyEntityVersionId: ver.id,
            companyNameSnapshot: co.name,
            companyCreditCodeSnapshot: co.unifiedSocialCreditCode,
            effectiveFrom: new Date("2025-01-01T00:00:00.000Z"),
            changeReason: "Wave 3 PG16 配置",
            addedByUserId: users.chairman.id
          }
        });
      }
      projectA = await ownerDb.project.update({
        where: { id: projectA.id },
        data: {
          operatingLedgerEffectiveDate: new Date(`${anchorDate}T00:00:00.000Z`)
        }
      });

      const seedStoredFile = async (uploaderId: string, name: string, bytes: Buffer, mimeType: string) => {
        const objectKey = `wave3-test/${randomUUID()}-${name}`;
        const fullPath = path.join(fileRoot, objectKey);
        mkdirSync(path.dirname(fullPath), { recursive: true });
        writeFileSync(fullPath, bytes);
        return ownerDb.fileObject.create({
          data: {
            bucket: "local",
            objectKey,
            originalName: name,
            mimeType,
            sizeBytes: bytes.length,
            contentSha256: createHash("sha256").update(bytes).digest("hex"),
            storageStatus: "active",
            uploadedByUserId: uploaderId
          }
        });
      };

      const seedPngFile = (uploaderId: string, label: string) =>
        seedStoredFile(
          uploaderId,
          `${label}.png`,
          Buffer.concat([ONE_PIXEL_PNG, Buffer.from(randomUUID())]),
          "image/png"
        );

      const seedPdfFile = async (uploaderId: string, label: string) =>
        seedStoredFile(uploaderId, `${label}.pdf`, await createMinimalPdfBuffer(label), "application/pdf");

      const listPendingWorkItems = async (token: string) => {
        const res = await request("/me/work-items", "GET", undefined, token);
        expectStatus(res, 200, "listPendingWorkItems");
        return ((res.body.queues as { pending?: Array<Record<string, unknown>> })?.pending ?? []) as Array<
          Record<string, unknown>
        >;
      };

      // =========================================================================
      // 2. Register Fund Accounts (CompanyA, CompanyB, Public Cash) with openings
      // =========================================================================
      const scopeA = `company:${companyA.id}`;
      const scopeB = `company:${companyB.id}`;
      const scopePublic = "public_cash";

      const openA = await request(
        "/fund-accounts/openings",
        "POST",
        {
          scopeKey: scopeA,
          balanceYuan: "500000.00",
          asOfDate: anchorDate,
          evidenceReference: "Wave3公司A期初银行对账单",
          reconciliationNote: "期初余额核对一致",
          reason: "Wave3期初登记A",
          idempotencyKey: `open-a-${randomUUID()}`,
          sources: [
            {
              amountYuan: "300000.00",
              sourceStatus: "known",
              sourceName: "公司自有资金A1",
              projectStatus: "company_daily"
            },
            {
              amountYuan: "200000.00",
              sourceStatus: "known",
              sourceName: "项目周转金A2",
              projectStatus: "project",
              projectId: projectA.id
            }
          ]
        },
        users.finance_director.token
      );
      expectStatus(openA, 201, "openA");
      const accountARegId = (openA.body.id as string) ?? ((openA.body.registration as { id: string })?.id);
      expect(accountARegId).toBeTruthy();
      const accountABatches = await ownerDb.fundAccountSourceBatch.findMany({
        where: { registrationId: accountARegId },
        orderBy: { amountYuan: "desc" }
      });
      expect(accountABatches.length).toBe(2);
      const batchA1 = accountABatches[0]!.id;
      const batchA2 = accountABatches[1]!.id;

      const openB = await request(
        "/fund-accounts/openings",
        "POST",
        {
          scopeKey: scopeB,
          balanceYuan: "200000.00",
          asOfDate: anchorDate,
          evidenceReference: "Wave3公司B期初银行对账单",
          reconciliationNote: "期初余额核对一致",
          reason: "Wave3期初登记B",
          idempotencyKey: `open-b-${randomUUID()}`,
          sources: [
            {
              amountYuan: "200000.00",
              sourceStatus: "known",
              sourceName: "公司B自有资金",
              projectStatus: "company_daily"
            }
          ]
        },
        users.finance_director.token
      );
      expectStatus(openB, 201, "openB");

      const openPublic = await request(
        "/fund-accounts/openings",
        "POST",
        {
          scopeKey: scopePublic,
          balanceYuan: "100000.00",
          asOfDate: anchorDate,
          evidenceReference: "Wave3公共现金期初盘点",
          reconciliationNote: "现金盘点无误",
          reason: "Wave3公共现金期初",
          idempotencyKey: `open-pub-${randomUUID()}`,
          claimInitialCustody: true,
          sources: [
            {
              amountYuan: "100000.00",
              sourceStatus: "known",
              sourceName: "公共现金自有",
              projectStatus: "company_daily"
            }
          ]
        },
        users.comprehensive_director.token
      );
      expectStatus(openPublic, 201, "openPublic");

      // =========================================================================
      // 3. Class A: FundAccountBalanceRegistration (kind='correction')
      //    withdraw -> draft (disappears from pending) -> edit draft (rebuild FundAccountSourceBatch) -> resubmit -> abandon
      // =========================================================================
      const corrCreate = await request(
        "/fund-accounts/corrections",
        "POST",
        {
          scopeKey: scopeA,
          previousRegistrationId: accountARegId,
          balanceYuan: "510000.00",
          asOfDate: afterAnchorDate,
          evidenceReference: "银行对账单更正初稿",
          reconciliationNote: "核对多出1万元",
          reason: "首次余额核对更正",
          idempotencyKey: `corr-${randomUUID()}`,
          sources: [
            {
              amountYuan: "510000.00",
              sourceStatus: "known",
              sourceName: "合并自有资金",
              projectStatus: "company_daily",
              previousSourceBatchId: batchA1
            }
          ]
        },
        users.finance_staff.token
      );
      expectStatus(corrCreate, 201, "corrCreate");
      const corrReg = (corrCreate.body.registration ?? corrCreate.body) as {
        id: string;
        approvalInstanceId: string;
        status: string;
      };
      expect(corrReg.status).toBe("pending_review");

      const corrWithdraw = await request(
        `/fund-accounts/registrations/${corrReg.id}/withdraw`,
        "POST",
        {
          idempotencyKey: `corr-wd-${randomUUID()}`,
          expectedApprovalInstanceId: corrReg.approvalInstanceId,
          reviewNote: "先撤回修改来源批次"
        },
        users.finance_staff.token
      );
      expectStatus(corrWithdraw, 201, "corrWithdraw");
      expect(((corrWithdraw.body.registration ?? corrWithdraw.body) as { status: string }).status).toBe("draft");

      // Edit draft rebuilding FundAccountSourceBatch from 1 row to 2 rows
      const corrEdit = await request(
        `/fund-accounts/registrations/${corrReg.id}/draft`,
        "PATCH",
        {
          balanceYuan: "520000.00",
          asOfDate: afterAnchorDate2,
          evidenceReference: "银行对账单更正二稿",
          reconciliationNote: "拆分两条来源批次",
          reason: "修改后重新提交",
          sources: [
            {
              amountYuan: "320000.00",
              sourceStatus: "known",
              sourceName: "公司自有资金修改",
              projectStatus: "company_daily",
              previousSourceBatchId: batchA1
            },
            {
              amountYuan: "200000.00",
              sourceStatus: "known",
              sourceName: "项目周转金修改",
              projectStatus: "project",
              projectId: projectA.id,
              previousSourceBatchId: batchA2
            }
          ]
        },
        users.finance_staff.token
      );
      expectStatus(corrEdit, 200, "corrEdit");
      const corrBatchesAfterEdit = await ownerDb.fundAccountSourceBatch.findMany({
        where: { registrationId: corrReg.id }
      });
      expect(corrBatchesAfterEdit).toHaveLength(2);

      const corrResubmit = await request(
        `/fund-accounts/registrations/${corrReg.id}/resubmit`,
        "POST",
        {},
        users.finance_staff.token
      );
      expectStatus(corrResubmit, 201, "corrResubmit");
      const corrAfterResubmit = (corrResubmit.body.registration ?? corrResubmit.body) as {
        status: string;
        approvalInstanceId: string;
      };
      expect(corrAfterResubmit.status).toBe("pending_review");

      // Withdraw again and abandon
      const corrWithdraw2 = await request(
        `/fund-accounts/registrations/${corrReg.id}/withdraw`,
        "POST",
        {
          idempotencyKey: `corr-wd2-${randomUUID()}`,
          expectedApprovalInstanceId: corrAfterResubmit.approvalInstanceId
        },
        users.finance_staff.token
      );
      expectStatus(corrWithdraw2, 201, "corrWithdraw2");
      const corrAbandon = await request(
        `/fund-accounts/registrations/${corrReg.id}/abandon`,
        "POST",
        { reason: "不再需要此次更正" },
        users.finance_staff.token
      );
      expectStatus(corrAbandon, 201, "corrAbandon");
      expect(((corrAbandon.body.registration ?? corrAbandon.body) as { status: string }).status).toBe("abandoned");

      // =========================================================================
      // 4. Class B: ProjectOwnerContract & ProjectOwnerContractSupplement
      //    withdraw -> draft -> edit -> resubmit -> confirm & supplement abandon
      // =========================================================================
      const ownerPdf1 = await seedPdfFile(users.contract_staff.id, "owner-contract-1");
      const ownerCreate = await request(
        `/projects/${projectA.id}/owner-contracts`,
        "POST",
        {
          ownerName: "昆明市建工建设业主方",
          contractName: `业主施工总承包合同-${suffix}`,
          contractCode: `YZ-${suffix}-01`,
          signedAt: anchorDate,
          amountNature: "fixed",
          amountCents: "50000000",
          taxRateBps: 900,
          pricingMethod: "固定总价",
          paymentTermsSummary: "按形象进度支付80%",
          retentionSummary: "质保金3%",
          fileId: ownerPdf1.id
        },
        users.contract_staff.token
      );
      expect(ownerCreate.status).toBe(201);
      const ownerContractId = (ownerCreate.body.id as string) ?? ((ownerCreate.body.contract as { id: string })?.id);
      expect(ownerContractId).toBeTruthy();

      const ownerWithdraw = await request(
        `/projects/${projectA.id}/owner-contracts/${ownerContractId}/withdraw`,
        "POST",
        { reason: "金额需更正" },
        users.contract_staff.token
      );
      expect(ownerWithdraw.status).toBe(201);
      expect(ownerWithdraw.body.status).toBe("draft");

      const ownerEdit = await request(
        `/projects/${projectA.id}/owner-contracts/${ownerContractId}/draft`,
        "PATCH",
        {
          contractName: `业主施工总承包合同已修改-${suffix}`,
          amountCents: "52000000"
        },
        users.contract_staff.token
      );
      expect(ownerEdit.status).toBe(200);
      expect(ownerEdit.body.amountCents).toBe("52000000");

      const ownerResubmit = await request(
        `/projects/${projectA.id}/owner-contracts/${ownerContractId}/resubmit`,
        "POST",
        {},
        users.contract_staff.token
      );
      expectStatus(ownerResubmit, 201, "ownerResubmit");
      expect(ownerResubmit.body.status).toBe("pending_confirm");

      // Concurrency race #1: ProjectOwnerContract confirm vs withdraw
      const [ownerRaceConfirm, ownerRaceWithdraw] = await Promise.all([
        request(
          `/projects/${projectA.id}/owner-contracts/${ownerContractId}/confirmation`,
          "POST",
          { confirmationPassword: password },
          users.contract_director.token
        ),
        request(
          `/projects/${projectA.id}/owner-contracts/${ownerContractId}/withdraw`,
          "POST",
          { reason: "并发撤回测试" },
          users.contract_staff.token
        )
      ]);
      const ownerRaceStatuses = [ownerRaceConfirm.status, ownerRaceWithdraw.status].sort((a, b) => a - b);
      expect(ownerRaceStatuses[0]).toBe(201);
      expect([400, 409]).toContain(ownerRaceStatuses[1]);
      const ownerAfterRace = await ownerDb.projectOwnerContract.findUniqueOrThrow({ where: { id: ownerContractId } });
      if (ownerRaceConfirm.status === 201) {
        expect(ownerAfterRace.status).toBe("effective");
      } else {
        expect(ownerAfterRace.status).toBe("draft");
        // Resubmit and confirm so we can test supplement on an effective owner contract
        expect(
          (await request(`/projects/${projectA.id}/owner-contracts/${ownerContractId}/resubmit`, "POST", {}, users.contract_staff.token)).status
        ).toBe(201);
        expect(
          (
            await request(
              `/projects/${projectA.id}/owner-contracts/${ownerContractId}/confirmation`,
              "POST",
              { confirmationPassword: password },
              users.contract_director.token
            )
          ).status
        ).toBe(201);
      }

      // Owner contract supplement: withdraw -> draft -> edit -> resubmit -> withdraw -> abandon
      const ownerSuppPdf = await seedPdfFile(users.contract_staff.id, "owner-supp-1");
      const ownerSuppCreate = await request(
        `/projects/${projectA.id}/owner-contracts/${ownerContractId}/supplements`,
        "POST",
        {
          supplementCode: `YZ-BC-${suffix}-01`,
          supplementName: "业主补充协议一",
          signedAt: afterAnchorDate,
          changeDirection: "increase",
          amountDeltaCents: "3000000",
          summary: "增加地下室防水工程",
          fileId: ownerSuppPdf.id
        },
        users.contract_staff.token
      );
      expectStatus(ownerSuppCreate, 201, "ownerSuppCreate");
      const ownerSuppId = ownerSuppCreate.body.id as string;
      expect(
        (
          await request(
            `/projects/${projectA.id}/owner-contracts/${ownerContractId}/supplements/${ownerSuppId}/withdraw`,
            "POST",
            { reason: "修改增量金额" },
            users.contract_staff.token
          )
        ).status
      ).toBe(201);
      expect(
        (
          await request(
            `/projects/${projectA.id}/owner-contracts/${ownerContractId}/supplements/${ownerSuppId}/draft`,
            "PATCH",
            { amountDeltaCents: "3500000", summary: "增加地下室防水与排水" },
            users.contract_staff.token
          )
        ).status
      ).toBe(200);
      expect(
        (
          await request(
            `/projects/${projectA.id}/owner-contracts/${ownerContractId}/supplements/${ownerSuppId}/resubmit`,
            "POST",
            {},
            users.contract_staff.token
          )
        ).status
      ).toBe(201);
      expect(
        (
          await request(
            `/projects/${projectA.id}/owner-contracts/${ownerContractId}/supplements/${ownerSuppId}/withdraw`,
            "POST",
            {},
            users.contract_staff.token
          )
        ).status
      ).toBe(201);
      const ownerSuppAbandon = await request(
        `/projects/${projectA.id}/owner-contracts/${ownerContractId}/supplements/${ownerSuppId}/abandon`,
        "POST",
        { reason: "作废草稿" },
        users.contract_staff.token
      );
      expect(ownerSuppAbandon.status).toBe(201);
      expect(ownerSuppAbandon.body.status).toBe("abandoned");

      // =========================================================================
      // 5. Class C: ContractSimpleTakeover 4-step serial relay
      //    3 batons withdraw + 409 block once next baton confirms
      // =========================================================================
      const tkCreate = await request(
        "/contract-takeovers/simple",
        "POST",
        {
          projectId: projectA.id,
          form: {
            contractName: `历史接管劳务合同-${suffix}`,
            contractNo: `LS-${suffix}-01`,
            contractTypeKey: "labor",
            contractRelationship: "in_ledger",
            partyA: { companyId: companyA.id, name: companyA.name },
            partyB: { name: `历史劳务班组-${suffix}` },
            amountYuan: 120000,
            taxRatePercent: "3",
            invoiceType: "vat_general",
            pricingMode: "fixed_total",
            signDate: anchorDate,
            paymentTermsText: "按进度结算支付"
          },
          historicalSettledYuan: 20000
        },
        users.contract_staff.token
      );
      expectStatus(tkCreate, 201, "tkCreate");
      const takeoverId = (tkCreate.body.takeover as { id: string }).id;
      const tkScanForm = new FormData();
      const tkPdfBytes = await createMinimalPdfBuffer("takeover-signed-scan");
      tkScanForm.append("file", new Blob([new Uint8Array(tkPdfBytes)], { type: "application/pdf" }), "takeover.pdf");
      expectStatus(
        await request(`/contract-takeovers/simple/${takeoverId}/files`, "POST", tkScanForm, users.contract_staff.token),
        201,
        "tkUploadScan"
      );

      // Baton 1: contract_staff submits -> pending_cashier -> withdraws -> draft -> re-submits -> pending_cashier
      expectStatus(
        await request(`/contract-takeovers/simple/${takeoverId}/submit-review`, "POST", {}, users.contract_staff.token),
        201,
        "tkSubmit1"
      );
      const tkWd1 = await request(`/contract-takeovers/simple/${takeoverId}/withdraw`, "POST", { reason: "修改条款" }, users.contract_staff.token);
      expectStatus(tkWd1, 201, "tkWd1");
      expect((tkWd1.body.takeover as { takeoverStatus: string }).takeoverStatus).toBe("draft");
      expectStatus(
        await request(`/contract-takeovers/simple/${takeoverId}/submit-review`, "POST", {}, users.contract_staff.token),
        201,
        "tkSubmit2"
      );

      // Cashier submits -> pending_finance_review; contract_staff withdraw now blocked (409)
      const tkCashierSubmit = await request(
        `/contract-takeovers/simple/${takeoverId}/cashier-submit`,
        "POST",
        { historicalPaidYuan: 10000, confirmationPassword: password },
        users.finance_staff.token
      );
      expectStatus(tkCashierSubmit, 201, "tkCashierSubmit1");
      expect((tkCashierSubmit.body.takeover as { takeoverStatus: string }).takeoverStatus).toBe("pending_finance_review");
      const tkWd1Blocked = await request(`/contract-takeovers/simple/${takeoverId}/withdraw`, "POST", {}, users.contract_staff.token);
      expectStatus(tkWd1Blocked, 409, "tkWd1Blocked");

      // Baton 2: finance_staff withdraws -> pending_cashier -> re-submits -> pending_finance_review
      const tkWd2 = await request(`/contract-takeovers/simple/${takeoverId}/withdraw`, "POST", { reason: "重核期初已付" }, users.finance_staff.token);
      expectStatus(tkWd2, 201, "tkWd2");
      expect((tkWd2.body.takeover as { takeoverStatus: string }).takeoverStatus).toBe("pending_cashier");
      expectStatus(
        await request(
          `/contract-takeovers/simple/${takeoverId}/cashier-submit`,
          "POST",
          { historicalPaidYuan: 10000, confirmationPassword: password },
          users.finance_staff.token
        ),
        201,
        "tkCashierSubmit2"
      );

      // Finance director confirms -> pending_review; finance_staff withdraw now blocked (409)
      const tkFinConfirm = await request(
        `/contract-takeovers/simple/${takeoverId}/finance-confirm`,
        "POST",
        { confirmationPassword: password },
        users.finance_director.token
      );
      expectStatus(tkFinConfirm, 201, "tkFinConfirm1");
      expect((tkFinConfirm.body.takeover as { takeoverStatus: string }).takeoverStatus).toBe("pending_review");
      expectStatus(
        await request(`/contract-takeovers/simple/${takeoverId}/withdraw`, "POST", {}, users.finance_staff.token),
        409,
        "tkWd2Blocked"
      );

      // Baton 3: finance_director withdraws -> pending_finance_review -> re-confirms -> pending_review
      const tkWd3 = await request(`/contract-takeovers/simple/${takeoverId}/withdraw`, "POST", { reason: "复核备注修改" }, users.finance_director.token);
      expectStatus(tkWd3, 201, "tkWd3");
      expect((tkWd3.body.takeover as { takeoverStatus: string }).takeoverStatus).toBe("pending_finance_review");
      expectStatus(
        await request(
          `/contract-takeovers/simple/${takeoverId}/finance-confirm`,
          "POST",
          { confirmationPassword: password },
          users.finance_director.token
        ),
        201,
        "tkFinConfirm2"
      );

      // Contract director approves -> effective; finance_director withdraw now blocked (409)
      const tkApprove = await request(
        `/contract-takeovers/simple/${takeoverId}/approve-review`,
        "POST",
        { confirmationPassword: password },
        users.contract_director.token
      );
      expectStatus(tkApprove, 201, "tkApprove");
      expect((tkApprove.body.takeover as { takeoverStatus: string }).takeoverStatus).toBe("confirmed");
      expectStatus(
        await request(`/contract-takeovers/simple/${takeoverId}/withdraw`, "POST", {}, users.finance_director.token),
        409,
        "tkWd3Blocked"
      );

      // =========================================================================
      // 6. Class D: Dual-Track Fund Reviews with Allocation Sub-Table Rebuilds
      //    D1 BankFee, D6 OutboundLoan Backfill, D8 LoanBilateralOffset (counterpartyKey change),
      //    D9 OfflinePaidBackfill, D10 PrincipalRepaymentBackfill, D11 ContractLegacyDebtOffset
      // =========================================================================

      // --- D1: BankFeeRegistration withdraw -> draft -> edit -> resubmit + concurrency race ---
      const beforeAnchorDate = shiftChinaDate(anchorDate, -2);
      const beforeAnchorDate2 = shiftChinaDate(anchorDate, -1);
      const bankFeeCreate = await request(
        "/bank-fees",
        "POST",
        {
          scopeKey: scopeA,
          openingTreatment: "included_in_opening",
          idempotencyKey: `bf-${randomUUID()}`,
          feeCategory: "transfer_fee",
          amountYuan: "150.00",
          occurredOn: beforeAnchorDate,
          evidenceReference: "历史网银转账手续费回单01"
        },
        users.finance_staff.token
      );
      expectStatus(bankFeeCreate, 201, "bankFeeCreate");
      const bf1 = unwrap(bankFeeCreate.body);
      const bankFeeId = bf1.id as string;
      const bankFeeRev1 = bf1.revision as number;
      expect(bf1.status).toBe("pending_review");

      const bfWithdraw = await request(
        `/bank-fees/${bankFeeId}/withdraw`,
        "POST",
        { expectedRevision: bankFeeRev1, reason: "调整金额与说明" },
        users.finance_staff.token
      );
      expectStatus(bfWithdraw, 201, "bfWithdraw");
      const bf2 = unwrap(bfWithdraw.body);
      const bfRev2 = bf2.revision as number;
      expect(bf2.status).toBe("draft");

      // Edit draft
      const bfEdit = await request(
        `/bank-fees/${bankFeeId}/draft`,
        "PATCH",
        {
          expectedRevision: bfRev2,
          scopeKey: scopeA,
          feeCategory: "transfer_fee",
          openingTreatment: "included_in_opening",
          amountYuan: "250.00",
          occurredOn: beforeAnchorDate2,
          evidenceReference: "历史网银转账手续费回单01已改"
        },
        users.finance_staff.token
      );
      expectStatus(bfEdit, 200, "bfEdit");
      const bfRev3 = unwrap(bfEdit.body).revision as number;

      const bfResubmit = await request(
        `/bank-fees/${bankFeeId}/resubmit`,
        "POST",
        {
          expectedRevision: bfRev3,
          scopeKey: scopeA,
          feeCategory: "transfer_fee",
          openingTreatment: "included_in_opening",
          amountYuan: "250.00",
          occurredOn: beforeAnchorDate2,
          evidenceReference: "历史网银转账手续费回单01重提"
        },
        users.finance_staff.token
      );
      expectStatus(bfResubmit, 201, "bfResubmit");
      const bfRev4 = unwrap(bfResubmit.body).revision as number;

      // Concurrency race #2: BankFee confirm vs withdraw
      const [bfRaceConfirm, bfRaceWithdraw] = await Promise.all([
        request(
          `/bank-fees/${bankFeeId}/confirm`,
          "POST",
          { expectedRevision: bfRev4, confirmationPassword: password, reviewNote: "并发确认" },
          users.finance_director.token
        ),
        request(
          `/bank-fees/${bankFeeId}/withdraw`,
          "POST",
          { expectedRevision: bfRev4, reason: "并发撤回" },
          users.finance_staff.token
        )
      ]);
      const bfRaceStatuses = [bfRaceConfirm.status, bfRaceWithdraw.status].sort((a, b) => a - b);
      expect(bfRaceStatuses[0]).toBe(201);
      expect([400, 409]).toContain(bfRaceStatuses[1]);
      const bfAfterRace = await ownerDb.bankFeeRegistration.findUniqueOrThrow({ where: { id: bankFeeId } });
      if (bfRaceConfirm.status === 201) {
        expect(bfAfterRace.status).toBe("confirmed");
      } else {
        expect(bfAfterRace.status).toBe("draft");
        const bfCancel = await request(
          `/bank-fees/${bankFeeId}/cancel`,
          "POST",
          { expectedRevision: bfAfterRace.revision, cancelReason: "取消草稿" },
          users.finance_staff.token
        );
        expectStatus(bfCancel, 201, "bfCancel");
        expect(unwrap(bfCancel.body).status).toBe("cancelled");
      }

      // Refresh latest confirmed registration ID for scopeA in case bankFee confirm advanced it
      const latestScopeAReg = await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { account: { scopeKey: scopeA }, status: "confirmed" },
        orderBy: { version: "desc" }
      });
      const latestScopeARegId = latestScopeAReg.id;
      const latestScopeABatches = await ownerDb.fundAccountSourceBatch.findMany({
        where: { registrationId: latestScopeARegId },
        orderBy: { amountYuan: "desc" }
      });
      const latestBatchA1 = latestScopeABatches[0]!.id;
      const latestBatchA2 = latestScopeABatches[1]?.id ?? latestBatchA1;

      // --- D6: OutboundLoan backfill + OutboundLoanBackfillSourceAllocation rebuild ---
      const bpBorrowerA = await ownerDb.businessParty.create({
        data: {
          name: `W3借款往来方A-${suffix}`,
          normalizedName: `w3-bp-a-${suffix}`,
          unifiedSocialCreditCode: `91530100D${suffix.toUpperCase()}04`,
          createdByUserId: users.chairman.id
        }
      });
      const bpBorrowerB = await ownerDb.businessParty.create({
        data: {
          name: `W3借款往来方B-${suffix}`,
          normalizedName: `w3-bp-b-${suffix}`,
          unifiedSocialCreditCode: `91530100E${suffix.toUpperCase()}05`,
          createdByUserId: users.chairman.id
        }
      });

      const olBackfillCreate = await request(
        "/outbound-loans/backfills",
        "POST",
        {
          borrowerKind: "construction_enterprise",
          borrowerBusinessPartyId: bpBorrowerA.id,
          amountYuan: "8000.00",
          disbursedOn: afterAnchorDate,
          fundingChannel: "company",
          scopeKey: scopeA,
          expectedRegistrationId: latestScopeARegId,
          openingTreatment: "post_opening_deduct",
          reason: "历史往来出借补录",
          evidenceReference: "历史往来出借回单A",
          idempotencyKey: `ol-bf-${randomUUID()}`,
          sourceAllocations: [{ sourceBatchId: latestBatchA1, amountYuan: "8000.00" }]
        },
        users.finance_staff.token
      );
      expectStatus(olBackfillCreate, 201, "olBackfillCreate");
      const ol1 = unwrap(olBackfillCreate.body);
      const olBackfillId = ol1.id as string;
      const olBackfillRev1 = ol1.revision as number;
      expect(ol1.status).toBe("pending_review");

      const olBfWd = await request(
        `/outbound-loans/backfills/${olBackfillId}/withdraw`,
        "POST",
        { expectedRevision: olBackfillRev1, reason: "修改分摊明细" },
        users.finance_staff.token
      );
      expectStatus(olBfWd, 201, "olBfWd");
      const ol2 = unwrap(olBfWd.body);
      expect(ol2.status).toBe("draft");
      const olBfRev2 = ol2.revision as number;

      const olBfEdit = await request(
        `/outbound-loans/backfills/${olBackfillId}/draft`,
        "PATCH",
        {
          expectedRevision: olBfRev2,
          borrowerKind: "construction_enterprise",
          borrowerBusinessPartyId: bpBorrowerA.id,
          amountYuan: "9000.00",
          disbursedOn: afterAnchorDate2,
          fundingChannel: "company",
          scopeKey: scopeA,
          expectedRegistrationId: latestScopeARegId,
          openingTreatment: "post_opening_deduct",
          reason: "历史往来出借补录已修改",
          evidenceReference: "历史往来出借回单A已修改",
          sourceAllocations: [
            { sourceBatchId: latestBatchA1, amountYuan: "5000.00" },
            { sourceBatchId: latestBatchA2, amountYuan: "4000.00" }
          ]
        },
        users.finance_staff.token
      );
      expectStatus(olBfEdit, 200, "olBfEdit");
      const olBfAllocs = await ownerDb.outboundLoanBackfillSourceAllocation.findMany({ where: { outboundLoanId: olBackfillId } });
      expect(olBfAllocs).toHaveLength(2);
      const olBfRev3 = unwrap(olBfEdit.body).revision as number;

      const olBfResubmit = await request(
        `/outbound-loans/backfills/${olBackfillId}/resubmit`,
        "POST",
        {
          expectedRevision: olBfRev3,
          borrowerKind: "construction_enterprise",
          borrowerBusinessPartyId: bpBorrowerA.id,
          amountYuan: "9000.00",
          disbursedOn: afterAnchorDate2,
          fundingChannel: "company",
          scopeKey: scopeA,
          expectedRegistrationId: latestScopeARegId,
          openingTreatment: "post_opening_deduct",
          reason: "历史往来出借补录重提",
          evidenceReference: "历史往来出借回单A重提",
          sourceAllocations: [
            { sourceBatchId: latestBatchA1, amountYuan: "5000.00" },
            { sourceBatchId: latestBatchA2, amountYuan: "4000.00" }
          ]
        },
        users.finance_staff.token
      );
      expectStatus(olBfResubmit, 201, "olBfResubmit");
      // Confirm backfill so bpBorrowerA has confirmed outbound receivable for D8 bilateral offset!
      const olBfRev4 = unwrap(olBfResubmit.body).revision as number;
      const olBfConfirm = await request(
        `/outbound-loans/backfills/${olBackfillId}/confirm`,
        "POST",
        {
          expectedRevision: olBfRev4,
          expectedRegistrationId: latestScopeARegId,
          confirmationPassword: password,
          reviewNote: "核对无误"
        },
        users.finance_director.token
      );
      expectStatus(olBfConfirm, 201, "olBfConfirm");

      // Refresh latest scopeA registration after olBfConfirm deducted 9000
      const scopeARegAfterOl = await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { account: { scopeKey: scopeA }, status: "confirmed" },
        orderBy: { version: "desc" }
      });
      const scopeABatchesAfterOl = await ownerDb.fundAccountSourceBatch.findMany({
        where: { registrationId: scopeARegAfterOl.id },
        orderBy: { amountYuan: "desc" }
      });
      const batchA1Now = scopeABatchesAfterOl[0]!.id;
      const batchA2Now = scopeABatchesAfterOl[1]?.id ?? batchA1Now;

      // Also confirm a second outbound loan backfill for bpBorrowerB + inbound advances for BOTH A & B so D8 can switch counterpartyKey A -> B
      const olBfBCreate = await request(
        "/outbound-loans/backfills",
        "POST",
        {
          borrowerKind: "construction_enterprise",
          borrowerBusinessPartyId: bpBorrowerB.id,
          amountYuan: "12000.00",
          disbursedOn: beforeAnchorDate,
          fundingChannel: "company",
          scopeKey: scopeA,
          openingTreatment: "included_in_opening",
          reason: "往来方B出借",
          evidenceReference: "历史往来出借回单B",
          idempotencyKey: `ol-bf-b-${randomUUID()}`,
          confirmationPassword: password
        },
        users.finance_director.token
      );
      expectStatus(olBfBCreate, 201, "olBfBCreate");
      expect(unwrap(olBfBCreate.body).status).toBe("confirmed");

      // Inbound advances from bpBorrowerA and bpBorrowerB (director direct confirm)
      for (const [bp, amt] of [
        [bpBorrowerA, "15000.00"],
        [bpBorrowerB, "15000.00"]
      ] as const) {
        const adv = await request(
          "/fund-account-advance-receipts",
          "POST",
          {
            scopeKey: scopeA,
            openingTreatment: "included_in_opening",
            contributorKind: "construction_enterprise",
            contributorId: bp.id,
            amountYuan: amt,
            receivedOn: beforeAnchorDate,
            evidenceReference: `收到${bp.name}借款`,
            note: "双向互抵测试入账",
            idempotencyKey: `adv-${randomUUID()}`,
            confirmationPassword: password
          },
          users.finance_director.token
        );
        expectStatus(adv, 201, `adv-${bp.name}`);
      }

      // --- D8: LoanBilateralOffset changing counterpartyKey from A -> B with sorted dual-lock ---
      const bilateralOptions = await request("/loan-bilateral-offsets/options", "GET", undefined, users.finance_staff.token);
      expect(bilateralOptions.status).toBe(200);
      const counterparties = (bilateralOptions.body.candidates ?? []) as Array<{ counterpartyKey: string; counterpartyName: string }>;
      const cpA = counterparties.find((c) => c.counterpartyName === bpBorrowerA.name);
      const cpB = counterparties.find((c) => c.counterpartyName === bpBorrowerB.name);
      expect(cpA).toBeTruthy();
      expect(cpB).toBeTruthy();

      const bilatCreate = await request(
        "/loan-bilateral-offsets",
        "POST",
        {
          counterpartyKey: cpA!.counterpartyKey,
          amountYuan: "3000.00",
          offsetOn: afterAnchorDate,
          basisText: "双方对账互抵确认单A",
          idempotencyKey: `bilat-${randomUUID()}`
        },
        users.finance_staff.token
      );
      expectStatus(bilatCreate, 201, "bilatCreate");
      const bi1 = unwrap(bilatCreate.body);
      const bilatId = bi1.id as string;
      const bilatRev1 = bi1.revision as number;
      expect(bi1.status).toBe("pending_review");

      const bilatWd = await request(
        `/loan-bilateral-offsets/${bilatId}/withdraw`,
        "POST",
        { expectedRevision: bilatRev1, reason: "选错往来方需改选B" },
        users.finance_staff.token
      );
      expectStatus(bilatWd, 201, "bilatWd");
      const bi2 = unwrap(bilatWd.body);
      const bilatRev2 = bi2.revision as number;
      expect(bi2.status).toBe("draft");

      // Change counterpartyKey A -> B in draft!
      const bilatEdit = await request(
        `/loan-bilateral-offsets/${bilatId}/draft`,
        "PATCH",
        {
          expectedRevision: bilatRev2,
          counterpartyKey: cpB!.counterpartyKey,
          amountYuan: "4000.00",
          offsetOn: afterAnchorDate2,
          basisText: "更正为往来方B对账互抵确认单"
        },
        users.finance_staff.token
      );
      expectStatus(bilatEdit, 200, "bilatEdit");
      const bi3 = unwrap(bilatEdit.body);
      expect(bi3.counterpartyKey).toBe(cpB!.counterpartyKey);
      const bilatRev3 = bi3.revision as number;

      const bilatResubmit = await request(
        `/loan-bilateral-offsets/${bilatId}/resubmit`,
        "POST",
        {
          expectedRevision: bilatRev3,
          counterpartyKey: cpB!.counterpartyKey,
          amountYuan: "4000.00",
          offsetOn: afterAnchorDate2,
          basisText: "重提往来方B对账互抵"
        },
        users.finance_staff.token
      );
      expectStatus(bilatResubmit, 201, "bilatResubmit");
      const bilatRev4 = unwrap(bilatResubmit.body).revision as number;
      const bilatConfirm = await request(
        `/loan-bilateral-offsets/${bilatId}/confirm`,
        "POST",
        { expectedRevision: bilatRev4, confirmationPassword: password, reviewNote: "核对一致" },
        users.finance_director.token
      );
      expectStatus(bilatConfirm, 201, "bilatConfirm");
      expect(unwrap(bilatConfirm.body).status).toBe("confirmed");

      // --- D9: OfflinePaidBackfill + OfflinePaidBackfillAllocation rebuild ---
      const opbFile = await seedPngFile(users.finance_staff.id, "opb-proof");
      const opbBase = {
        businessType: "incidental_expense",
        scopeKey: scopeA,
        openingTreatment: "post_opening_deduct",
        expectedRegistrationId: scopeARegAfterOl.id,
        paidOn: afterAnchorDate,
        paidAmountCents: "30000",
        projectId: projectA.id,
        expenseCategory: "office",
        costCategoryCode: "project_overhead",
        payeeName: "文具供应商甲",
        summary: "线下零星采购补录",
        combinedApprovalAndPaymentProof: true,
        approvalProofFileId: opbFile.id
      };
      const opbCreate = await request(
        "/offline-paid-backfills",
        "POST",
        {
          ...opbBase,
          idempotencyKey: `opb-${randomUUID()}`,
          sourceAllocations: [{ sourceBatchId: batchA1Now, amountCents: "30000" }]
        },
        users.finance_staff.token
      );
      expectStatus(opbCreate, 201, "opbCreate");
      const opb1 = unwrap(opbCreate.body);
      const opbId = opb1.id as string;

      const opbWd = await request(
        `/offline-paid-backfills/${opbId}/withdraw`,
        "POST",
        { reason: "调整分摊" },
        users.finance_staff.token
      );
      expectStatus(opbWd, 201, "opbWd");
      const opb2 = unwrap(opbWd.body);
      const opbRev2 = opb2.revision as number;
      expect(opb2.status).toBe("draft");

      const opbUpdatedPayload = {
        ...opbBase,
        paidAmountCents: "35000",
        summary: "线下零星采购补录已修改",
        sourceAllocations: [
          { sourceBatchId: batchA1Now, amountCents: "20000" },
          { sourceBatchId: batchA2Now, amountCents: "15000" }
        ]
      };
      const opbEdit = await request(
        `/offline-paid-backfills/${opbId}/draft`,
        "PATCH",
        {
          expectedRevision: opbRev2,
          ...opbUpdatedPayload
        },
        users.finance_staff.token
      );
      expectStatus(opbEdit, 200, "opbEdit");
      expect(await ownerDb.offlinePaidBackfillAllocation.findMany({ where: { recordId: opbId } })).toHaveLength(2);
      const opbRev3 = unwrap(opbEdit.body).revision as number;

      const opbResubmit = await request(
        `/offline-paid-backfills/${opbId}/resubmissions`,
        "POST",
        {
          expectedRevision: opbRev3,
          ...opbUpdatedPayload,
          idempotencyKey: `opb-rs-${randomUUID()}`
        },
        users.finance_staff.token
      );
      expectStatus(opbResubmit, 201, "opbResubmit");
      expectStatus(
        await request(`/offline-paid-backfills/${opbId}/withdraw`, "POST", { reason: "二次撤回" }, users.finance_staff.token),
        201,
        "opbWd2"
      );
      const opbCur = await ownerDb.offlinePaidBackfillRecord.findUniqueOrThrow({ where: { id: opbId } });
      const opbCancel = await request(
        `/offline-paid-backfills/${opbId}/cancel`,
        "POST",
        { expectedRevision: opbCur.revision, cancelReason: "取消补录草稿" },
        users.finance_staff.token
      );
      expectStatus(opbCancel, 201, "opbCancel");
      expect(unwrap(opbCancel.body).status).toBe("cancelled");

      // --- D10: PrincipalRepaymentBackfill + PrincipalRepaymentBackfillSourceAllocation rebuild ---
      const prbBase = {
        contributorKind: "construction_enterprise",
        contributorId: bpBorrowerA.id,
        amountYuan: "2000.00",
        paidOn: afterAnchorDate,
        paymentChannel: "company",
        openingTreatment: "post_opening_deduct",
        scopeKey: scopeA,
        expectedRegistrationId: scopeARegAfterOl.id,
        thirdPartyPayeeEnabled: false,
        evidenceReference: "归还本金银行回单01"
      };
      const prbCreate = await request(
        "/principal-repayment-backfills",
        "POST",
        {
          ...prbBase,
          idempotencyKey: `prb-${randomUUID()}`,
          sourceAllocations: [{ sourceBatchId: batchA1Now, amountYuan: "2000.00" }]
        },
        users.finance_staff.token
      );
      expectStatus(prbCreate, 201, "prbCreate");
      const prb1 = unwrap(prbCreate.body);
      const prbId = prb1.id as string;

      const prbWd = await request(
        `/principal-repayment-backfills/${prbId}/withdraw`,
        "POST",
        { reason: "拆分两笔来源" },
        users.finance_staff.token
      );
      expectStatus(prbWd, 201, "prbWd");
      const prbRev2 = unwrap(prbWd.body).revision as number;

      const prbUpdatedPayload = {
        ...prbBase,
        amountYuan: "2500.00",
        sourceAllocations: [
          { sourceBatchId: batchA1Now, amountYuan: "1500.00" },
          { sourceBatchId: batchA2Now, amountYuan: "1000.00" }
        ]
      };
      const prbEdit = await request(
        `/principal-repayment-backfills/${prbId}/draft`,
        "PATCH",
        {
          expectedRevision: prbRev2,
          ...prbUpdatedPayload
        },
        users.finance_staff.token
      );
      expectStatus(prbEdit, 200, "prbEdit");
      expect(await ownerDb.principalRepaymentBackfillSourceAllocation.findMany({ where: { backfillId: prbId } })).toHaveLength(2);
      const prbRev3 = unwrap(prbEdit.body).revision as number;

      expectStatus(
        await request(
          `/principal-repayment-backfills/${prbId}/resubmit`,
          "POST",
          { expectedRevision: prbRev3, ...prbUpdatedPayload },
          users.finance_staff.token
        ),
        201,
        "prbResubmit"
      );
      expectStatus(
        await request(`/principal-repayment-backfills/${prbId}/withdraw`, "POST", { reason: "二次撤回" }, users.finance_staff.token),
        201,
        "prbWd2"
      );
      const prbCur2 = await ownerDb.principalRepaymentBackfillRecord.findUniqueOrThrow({ where: { id: prbId } });
      const prbCancel = await request(
        `/principal-repayment-backfills/${prbId}/cancel`,
        "POST",
        { expectedRevision: prbCur2.revision, cancelReason: "取消本金补录草稿" },
        users.finance_staff.token
      );
      expectStatus(prbCancel, 201, "prbCancel");
      expect(unwrap(prbCancel.body).status).toBe("cancelled");

      // --- Seed an effective contract for D11, E1, F5, F10b ---
      const contractA = await ownerDb.contract.create({
        data: {
          code: `W3-HT-${suffix}`,
          projectId: projectA.id,
          name: `Wave3生效合同-${suffix}`,
          counterparty: `供应商A-${suffix}`,
          contractTypeKey: "generic_contract",
          ownerUserId: users.contract_staff.id
        }
      });
      const versionA = await ownerDb.contractVersion.create({
        data: {
          contractId: contractA.id,
          versionNo: 1,
          changeType: "original",
          status: "effective",
          amountCents: 3000000n,
          amountYuan: new Prisma.Decimal("30000.0000"),
          pricingNature: "fixed_total",
          amountLimitType: "capped",
          numericProtocolVersion: 2,
          draftData: {},
          templateSnapshot: {},
          clauseSnapshot: {},
          effectiveAt: new Date(`${anchorDate}T00:00:00.000Z`),
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: companyA.id,
          companyEntityNameSnapshot: companyA.name,
          companyEntityCreditCodeSnapshot: companyA.unifiedSocialCreditCode!,
          settlementMode: "direct_payment",
          settlementModeSource: "contract_director",
          settlementModeConfirmedAt: new Date(`${anchorDate}T00:00:00.000Z`),
          settlementModeConfirmedByUserId: users.contract_director.id
        }
      });
      const termsA = await ownerDb.paymentTermsVersion.create({
        data: {
          contractId: contractA.id,
          contractVersionId: versionA.id,
          versionNo: 1,
          status: "effective",
          originalText: "进度支付"
        }
      });
      const settlementA = await ownerDb.settlement.create({
        data: {
          code: `W3-JS-${suffix}`,
          projectId: projectA.id,
          contractId: contractA.id,
          contractVersionId: versionA.id,
          paymentTermsVersionId: termsA.id,
          periodLabel: "第1期",
          amountCents: 1000000n,
          payableAmountCents: 1000000n,
          paidAmountCents: 100000n,
          status: "partially_paid",
          preparedByUserId: users.contract_staff.id
        }
      });

      // --- D11: ContractLegacyDebtOffset ---
      const ldoBase = {
        projectId: projectA.id,
        sourceKind: "inside_contract",
        contractId: contractA.id,
        legacyProjectName: "历史老项目甲",
        amountYuan: "1000.00",
        occurredOn: afterAnchorDate,
        evidenceReference: "老项目旧欠冲抵确认单"
      };
      const ldoCreate = await request(
        "/contract-legacy-debt-offsets",
        "POST",
        {
          ...ldoBase,
          idempotencyKey: `ldo-${randomUUID()}`
        },
        users.finance_staff.token
      );
      expectStatus(ldoCreate, 201, "ldoCreate");
      const ldo1 = unwrap(ldoCreate.body);
      const ldoId = ldo1.id as string;
      const ldoWd = await request(
        `/contract-legacy-debt-offsets/${ldoId}/withdraw`,
        "POST",
        { reason: "改金额" },
        users.finance_staff.token
      );
      expectStatus(ldoWd, 201, "ldoWd");
      const ldoRev2 = unwrap(ldoWd.body).revision as number;
      const ldoUpdatedPayload = {
        ...ldoBase,
        legacyProjectName: "历史老项目甲-更正",
        amountYuan: "1200.00"
      };
      const ldoEdit = await request(
        `/contract-legacy-debt-offsets/${ldoId}/draft`,
        "PATCH",
        {
          expectedRevision: ldoRev2,
          ...ldoUpdatedPayload
        },
        users.finance_staff.token
      );
      expectStatus(ldoEdit, 200, "ldoEdit");
      const ldoRev3 = unwrap(ldoEdit.body).revision as number;
      expectStatus(
        await request(
          `/contract-legacy-debt-offsets/${ldoId}/resubmit`,
          "POST",
          { expectedRevision: ldoRev3, ...ldoUpdatedPayload },
          users.finance_staff.token
        ),
        201,
        "ldoResubmit"
      );
      expectStatus(
        await request(`/contract-legacy-debt-offsets/${ldoId}/withdraw`, "POST", { reason: "二次撤回" }, users.finance_staff.token),
        201,
        "ldoWd2"
      );
      const ldoCur2 = await ownerDb.contractLegacyDebtOffset.findUniqueOrThrow({ where: { id: ldoId } });
      const ldoCancel = await request(
        `/contract-legacy-debt-offsets/${ldoId}/cancel`,
        "POST",
        { expectedRevision: ldoCur2.revision, cancelReason: "取消旧欠抵扣草稿" },
        users.finance_staff.token
      );
      expectStatus(ldoCancel, 201, "ldoCancel");
      expect(unwrap(ldoCancel.body).status).toBe("cancelled");

      // =========================================================================
      // 7. Class E: E1 ContractSignedChange & E2 ContractV2ArchiveReview (unique index release)
      // =========================================================================
      const scPdf1 = await seedPdfFile(users.contract_staff.id, "signed-change-1");
      const scFormal1 = await ownerDb.contractFormalFile.create({
        data: {
          contractVersionId: versionA.id,
          purpose: "signed_change_appendix",
          status: "active",
          uploadedByUserId: users.contract_staff.id,
          fileId: scPdf1.id,
          contentSha256: scPdf1.contentSha256!,
          pageCount: 1,
          sourceRevision: 1,
          declarationSnapshot: {},
          declaredByUserId: users.contract_staff.id,
          declaredAt: new Date(`${afterAnchorDate}T00:00:00.000Z`)
        }
      });
      const scRow = await ownerDb.contractSignedChange.create({
        data: {
          contractId: contractA.id,
          baseVersionId: versionA.id,
          appendixFormalFileId: scFormal1.id,
          sequenceNo: 1,
          status: "pending_review",
          summary: "线下已签补充协议一",
          paymentAgreementText: "随进度支付",
          amountDeltaYuan: new Prisma.Decimal("5000.0000"),
          precedingAmountYuan: new Prisma.Decimal("30000.0000"),
          effectiveAmountYuan: new Prisma.Decimal("35000.0000"),
          submittedByUserId: users.contract_staff.id
        }
      });
      const scId = scRow.id;

      const scWd = await request(
        `/contracts/${versionA.id}/signed-changes/${scId}/withdraw`,
        "POST",
        { reason: "修改增量" },
        users.contract_staff.token
      );
      expectStatus(scWd, 201, "scWd");
      expect(scWd.body.status).toBe("draft");

      const scEdit = await request(
        `/contracts/${versionA.id}/signed-changes/${scId}/draft`,
        "PATCH",
        { summary: "线下已签补充协议一-改", amountDeltaYuan: "5500.00" },
        users.contract_staff.token
      );
      expectStatus(scEdit, 200, "scEdit");
      expectStatus(
        await request(`/contracts/${versionA.id}/signed-changes/${scId}/resubmit`, "POST", {}, users.contract_staff.token),
        201,
        "scResubmit"
      );
      expectStatus(
        await request(`/contracts/${versionA.id}/signed-changes/${scId}/withdraw`, "POST", {}, users.contract_staff.token),
        201,
        "scWd2"
      );
      const scAbandon = await request(
        `/contracts/${versionA.id}/signed-changes/${scId}/abandon`,
        "POST",
        { reason: "放弃补充协议草稿" },
        users.contract_staff.token
      );
      expectStatus(scAbandon, 201, "scAbandon");
      expect(scAbandon.body.status).toBe("abandoned");

      // E2: ContractV2ArchiveReview withdraw releases ContractV2ArchiveReview_one_pending_version unique index
      const contractB = await ownerDb.contract.create({
        data: {
          code: `W3-V2-${suffix}`,
          projectId: projectA.id,
          name: `Wave3待归档合同-${suffix}`,
          counterparty: `供应商B-${suffix}`,
          contractTypeKey: "generic_contract",
          ownerUserId: users.contract_staff.id
        }
      });
      const v2Fp = createHash("sha256").update(`v2-doc-${suffix}`).digest("hex");
      const versionB = await ownerDb.contractVersion.create({
        data: {
          contractId: contractB.id,
          versionNo: 1,
          changeType: "original",
          status: "seal_approved_pending_archive",
          amountCents: 1000000n,
          amountYuan: new Prisma.Decimal("10000.0000"),
          pricingNature: "fixed_total",
          amountLimitType: "capped",
          numericProtocolVersion: 2,
          documentContentRevision: 1,
          documentContentFingerprint: v2Fp,
          draftData: {},
          templateSnapshot: {},
          clauseSnapshot: {},
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: companyA.id,
          companyEntityNameSnapshot: companyA.name,
          companyEntityCreditCodeSnapshot: companyA.unifiedSocialCreditCode!
        }
      });
      const v2Round = await ownerDb.approvalInstance.create({
        data: {
          businessType: "contract_version",
          businessId: versionB.id,
          flowType: "contract.approve",
          status: "approved",
          applicantUserId: users.contract_staff.id,
          currentNodeIndex: 0,
          frozenNodes: [
            {
              roleKeys: ["chairman"],
              mode: "any",
              protocolVersion: 1,
              executionMode: "serial",
              submissionSnapshot: {
                submissionProtocolVersion: 2,
                contractVersionId: versionB.id,
                documentContentRevision: 1,
                documentContentFingerprint: v2Fp,
                files: [],
                counterpartySignedFiles: []
              }
            }
          ]
        }
      });
      const v2SealTask = await ownerDb.contractSealTask.create({
        data: {
          contractVersionId: versionB.id,
          approvalInstanceId: v2Round.id,
          handlerUserId: users.contract_staff.id,
          status: "completed",
          approvedByUserId: users.chairman.id,
          approvedAt: new Date(`${afterAnchorDate}T00:00:00.000Z`),
          completedAt: new Date(`${afterAnchorDate}T00:00:00.000Z`),
          completedByUserId: users.contract_staff.id
        }
      });
      const v2Pdf1 = await seedPdfFile(users.contract_staff.id, "v2-archive-1");
      const v2Pdf2 = await seedPdfFile(users.contract_staff.id, "v2-archive-2");
      const v2Submit1 = await request(
        `/contracts/${versionB.id}/signed-archive-submissions`,
        "POST",
        {
          expectedApprovalInstanceId: v2Round.id,
          expectedSealTaskId: v2SealTask.id,
          documentContentRevision: 1,
          documentContentFingerprint: v2Fp,
          fileIds: [v2Pdf1.id],
          confirmedMatchingSignedDocument: true
        },
        users.contract_staff.token
      );
      expectStatus(v2Submit1, 201, "v2Submit1");
      const v2Review1Id = v2Submit1.body.reviewId as string;
      // Duplicate pending submission must be blocked by unique index / service
      const v2Dup = await request(
        `/contracts/${versionB.id}/signed-archive-submissions`,
        "POST",
        {
          expectedApprovalInstanceId: v2Round.id,
          expectedSealTaskId: v2SealTask.id,
          documentContentRevision: 1,
          documentContentFingerprint: v2Fp,
          fileIds: [v2Pdf2.id],
          confirmedMatchingSignedDocument: true
        },
        users.contract_staff.token
      );
      expect(v2Dup.status).toBe(409);

      // Withdraw releases unique index so re-upload/submit on SAME contractVersionId succeeds!
      const v2Wd = await request(
        `/contracts/${versionB.id}/signed-archive-submissions/${v2Review1Id}/withdraw`,
        "POST",
        { reason: "扫描件少了一页" },
        users.contract_staff.token
      );
      expectStatus(v2Wd, 201, "v2Wd");
      const v2Submit2 = await request(
        `/contracts/${versionB.id}/signed-archive-submissions`,
        "POST",
        {
          expectedApprovalInstanceId: v2Round.id,
          expectedSealTaskId: v2SealTask.id,
          documentContentRevision: 1,
          documentContentFingerprint: v2Fp,
          fileIds: [v2Pdf2.id],
          confirmedMatchingSignedDocument: true
        },
        users.contract_staff.token
      );
      expectStatus(v2Submit2, 201, "v2Submit2");
      expect(v2Submit2.body.reviewId as string).not.toBe(v2Review1Id);

      // =========================================================================
      // 8. Class F: F5 BankVerification & ProxyExecution unique index release,
      //    F10a RegisteredFundTransfer, F10b PaymentExecutionCorrection + Race,
      //    F10c CostAttribution / Reserves / Disputes,
      //    No-mig: FundMovement / Clearing / OperatingTakeover / PublicCashHandover / CompanyHistoryExpense
      // =========================================================================

      // --- F5: ContractBankVerificationRequest unique index release ---
      const bvFile1 = await seedPngFile(users.finance_staff.id, "bv-evidence-1");
      const bvRef = `BANK-REF-${suffix}`;
      const bvCreate1 = await request(
        "/contract-bank-verifications",
        "POST",
        {
          projectId: projectA.id,
          companyEntityId: companyA.id,
          accountNumber: "6222000100020003",
          bankReference: bvRef,
          direction: "outflow",
          amountCents: "50000",
          occurredAt: afterAnchorDate,
          evidenceFileId: bvFile1.id,
          reason: "银行流水核验申请1",
          idempotencyKey: `bv-1-${randomUUID()}`,
          confirmationPassword: password
        },
        users.finance_staff.token
      );
      expectStatus(bvCreate1, 201, "bvCreate1");
      const bvId1 = bvCreate1.body.id as string;

      // Withdraw releases _active_bank_identity unique index
      const bvWd = await request(
        `/contract-bank-verifications/${bvId1}/withdraw`,
        "POST",
        { reason: "重核流水号" },
        users.finance_staff.token
      );
      expect(bvWd.status).toBe(201);
      expect(bvWd.body.status).toBe("draft");

      // Another request using the EXACT SAME (companyEntityId, accountNumber, bankReference, direction) now succeeds!
      const bvFile2 = await seedPngFile(users.finance_staff.id, "bv-evidence-2");
      const bvCreate2 = await request(
        "/contract-bank-verifications",
        "POST",
        {
          projectId: projectA.id,
          companyEntityId: companyA.id,
          accountNumber: "6222000100020003",
          bankReference: bvRef,
          direction: "outflow",
          amountCents: "50000",
          occurredAt: afterAnchorDate,
          evidenceFileId: bvFile2.id,
          reason: "释放唯一索引后同流水重提",
          idempotencyKey: `bv-2-${randomUUID()}`,
          confirmationPassword: password
        },
        users.finance_staff.token
      );
      expectStatus(bvCreate2, 201, "bvCreate2");

      // Edit draft on bvId1 with a new bankReference -> resubmit -> withdraw -> abandon
      expect(
        (
          await request(
            `/contract-bank-verifications/${bvId1}/draft`,
            "PATCH",
            { bankReference: `${bvRef}-ALT`, reason: "改用新流水号" },
            users.finance_staff.token
          )
        ).status
      ).toBe(200);
      expect(
        (await request(`/contract-bank-verifications/${bvId1}/resubmit`, "POST", {}, users.finance_staff.token)).status
      ).toBe(201);
      expect(
        (await request(`/contract-bank-verifications/${bvId1}/withdraw`, "POST", {}, users.finance_staff.token)).status
      ).toBe(201);
      const bvAbandon = await request(
        `/contract-bank-verifications/${bvId1}/abandon`,
        "POST",
        { reason: "放弃核验草稿" },
        users.finance_staff.token
      );
      expect(bvAbandon.status).toBe(201);
      expect(bvAbandon.body.status).toBe("abandoned");

      // --- F10a: RegisteredFundTransfer (withdraw -> edit_draft rebuilding lines -> resubmit -> withdraw -> abandon) ---
      const trCreate = await request(
        "/fund-account-transfers",
        "POST",
        {
          sourceScopeKey: scopeA,
          destinationScopeKey: scopePublic,
          expectedRegistrationId: scopeARegAfterOl.id,
          idempotencyKey: randomUUID(),
          transferredOn: afterAnchorDate,
          evidenceReference: "公司间转款凭证01",
          lines: [{ sourceBatchId: batchA1Now, amountYuan: "1000.00" }]
        },
        users.finance_staff.token
      );
      expectStatus(trCreate, 201, "trCreate");
      const trCreated = unwrap(trCreate.body);
      const trId = trCreated.id as string;
      const trRev1 = trCreated.revision as number;

      const trWd = await request(
        `/fund-account-transfers/${trId}/actions`,
        "POST",
        {
          idempotencyKey: randomUUID(),
          expectedRevision: trRev1,
          action: "withdraw"
        },
        users.finance_staff.token
      );
      expectStatus(trWd, 201, "trWd");
      const trWdBody = unwrap(trWd.body);
      expect(trWdBody.status).toBe("draft");
      const trRev2 = trWdBody.revision as number;

      const trEdit = await request(
        `/fund-account-transfers/${trId}/actions`,
        "POST",
        {
          idempotencyKey: randomUUID(),
          expectedRevision: trRev2,
          action: "edit_draft",
          transferredOn: afterAnchorDate2,
          evidenceReference: "公司间转款凭证01已修改",
          lines: [
            { sourceBatchId: batchA1Now, amountYuan: "600.00" },
            { sourceBatchId: batchA2Now, amountYuan: "500.00" }
          ]
        },
        users.finance_staff.token
      );
      expectStatus(trEdit, 201, "trEdit");
      expect(await ownerDb.registeredFundTransferLine.findMany({ where: { transferId: trId } })).toHaveLength(2);
      const trRev3 = unwrap(trEdit.body).revision as number;

      const trResubmit = await request(
        `/fund-account-transfers/${trId}/actions`,
        "POST",
        {
          idempotencyKey: randomUUID(),
          expectedRevision: trRev3,
          action: "resubmit",
          evidenceReference: "重新提交公司间转款凭证01"
        },
        users.finance_staff.token
      );
      expectStatus(trResubmit, 201, "trResubmit");
      const trRev4 = unwrap(trResubmit.body).revision as number;

      const trWd2 = await request(
        `/fund-account-transfers/${trId}/actions`,
        "POST",
        {
          idempotencyKey: randomUUID(),
          expectedRevision: trRev4,
          action: "withdraw"
        },
        users.finance_staff.token
      );
      expectStatus(trWd2, 201, "trWd2");
      const trRev5 = unwrap(trWd2.body).revision as number;

      const trAbandon = await request(
        `/fund-account-transfers/${trId}/actions`,
        "POST",
        {
          idempotencyKey: randomUUID(),
          expectedRevision: trRev5,
          action: "abandon"
        },
        users.finance_staff.token
      );
      expectStatus(trAbandon, 201, "trAbandon");
      expect(unwrap(trAbandon.body).status).toBe("abandoned");

      // --- F10b: PaymentExecutionCorrection withdraw -> draft -> resubmit -> race (confirm vs withdraw) ---
      const paymentReq = await ownerDb.paymentRequest.create({
        data: {
          code: `W3-FK-${suffix}`,
          projectId: projectA.id,
          settlementId: settlementA.id,
          contractId: contractA.id,
          contractVersionId: versionA.id,
          paymentTermsVersionId: termsA.id,
          sourceType: "settlement",
          requestedAmountCents: 200000n,
          approvedAmountCents: 200000n,
          paidAmountCents: 100000n,
          status: "partially_paid"
        }
      });
      const payVoucher = await seedPngFile(users.finance_staff.id, "pay-voucher-1");
      const paymentExec = await ownerDb.paymentExecution.create({
        data: {
          idempotencyKey: randomUUID(),
          paymentRequestId: paymentReq.id,
          settlementId: settlementA.id,
          amountCents: 100000n,
          paidAt: new Date(`${afterAnchorDate}T00:00:00.000Z`),
          executedByUserId: users.finance_staff.id,
          voucherFileId: payVoucher.id,
          companyEntityIdSnapshot: companyA.id,
          companyEntityNameSnapshot: companyA.name,
          companyEntityCreditCodeSnapshot: companyA.unifiedSocialCreditCode!
        }
      });

      const pcCreate = await request(
        `/payment-financial/payments/${paymentReq.id}/executions/${paymentExec.id}/corrections`,
        "POST",
        {
          correctedAmountCents: "95000",
          correctedPaidAt: afterAnchorDate2,
          correctionReason: "实付金额多录50元",
          idempotencyKey: randomUUID()
        },
        users.finance_staff.token
      );
      expectStatus(pcCreate, 201, "pcCreate");
      const pcId = ((pcCreate.body.correctionId ?? pcCreate.body.id) as string);

      const pcWd = await request(
        `/payment-financial/corrections/${pcId}/withdraw`,
        "POST",
        { reason: "重新核对实付金额" },
        users.finance_staff.token
      );
      expectStatus(pcWd, 201, "pcWd");
      expect(unwrap(pcWd.body).status).toBe("draft");

      const pcEdit = await request(
        `/payment-financial/corrections/${pcId}/draft`,
        "PATCH",
        {
          correctedAmountCents: "92000",
          correctedPaidAt: afterAnchorDate2,
          correctionReason: "实付金额多录80元"
        },
        users.finance_staff.token
      );
      expectStatus(pcEdit, 200, "pcEdit");

      expectStatus(
        await request(`/payment-financial/corrections/${pcId}/resubmit`, "POST", {}, users.finance_staff.token),
        201,
        "pcResubmit"
      );

      // Concurrency race #3: PaymentExecutionCorrection confirm vs withdraw
      const [pcRaceConfirm, pcRaceWithdraw] = await Promise.all([
        request(
          `/payment-financial/corrections/${pcId}/confirmation`,
          "POST",
          {
            confirmationPassword: password,
            idempotencyKey: randomUUID(),
            reviewNote: "并发确认实付更正"
          },
          users.finance_director.token
        ),
        request(
          `/payment-financial/corrections/${pcId}/withdraw`,
          "POST",
          { reason: "并发撤回实付更正" },
          users.finance_staff.token
        )
      ]);
      const pcRaceStatuses = [pcRaceConfirm.status, pcRaceWithdraw.status].sort((a, b) => a - b);
      expect(pcRaceStatuses[0]).toBe(201);
      expect([400, 409]).toContain(pcRaceStatuses[1]);
      const pcAfterRace = await ownerDb.paymentExecutionCorrection.findUniqueOrThrow({ where: { id: pcId } });
      if (pcRaceConfirm.status === 201) {
        expect(pcAfterRace.status).toBe("confirmed");
      } else {
        expect(pcAfterRace.status).toBe("draft");
        const pcAbandon = await request(
          `/payment-financial/corrections/${pcId}/abandon`,
          "POST",
          { reason: "放弃更正草稿" },
          users.finance_staff.token
        );
        expectStatus(pcAbandon, 201, "pcAbandon");
        expect(unwrap(pcAbandon.body).status).toBe("abandoned");
      }

      // --- F10c: NecessaryExpenseReserveEntry & ProjectFundDisputeEntry (submit -> withdraw -> draft -> abandon) ---
      const nerFile = await seedPdfFile(users.finance_director.id, "ner-evidence");
      const resDraft = await request(
        "/necessary-expense-reserves/drafts",
        "POST",
        {
          projectId: projectA.id,
          businessCode: `NER-${suffix}-01`,
          affiliateAssignmentId: affAssign.id,
          fundHolderKind: "construction_enterprise",
          fundHolderId: affiliateVer.id,
          reasonKind: "mandatory_closeout",
          title: "法定收尾必要准备",
          basisKind: "written_evidence",
          basisBusinessIdOrEvidenceSha256: nerFile.contentSha256,
          basisSummary: "已确认仍需承担的法定收尾义务",
          entryKind: "establish",
          amountCents: "50000",
          occurredAt: afterAnchorDate,
          evidenceLevel: "A",
          evidenceFileId: nerFile.id,
          evidenceSha256: nerFile.contentSha256,
          reason: "预留农民工工资保障金",
          idempotencyKey: randomUUID()
        },
        users.finance_director.token
      );
      expectStatus(resDraft, 201, "resDraft");
      const ner1 = unwrap(resDraft.body);
      const nerId = ner1.id as string;
      const nerRev1 = ner1.revision as number;
      const nerFp1 = (ner1.summaryFingerprint ?? ner1.fingerprint) as string;
      const nerSubmit = await request(
        `/necessary-expense-reserves/entries/${nerId}/transition`,
        "POST",
        { action: "submit", expectedRevision: nerRev1, expectedFingerprint: nerFp1, idempotencyKey: randomUUID() },
        users.finance_director.token
      );
      expectStatus(nerSubmit, 201, "nerSubmit");
      const nerRev2 = unwrap(nerSubmit.body).revision as number;
      const nerWd = await request(
        `/necessary-expense-reserves/entries/${nerId}/withdraw`,
        "POST",
        { expectedRevision: nerRev2, reason: "调整预留金额", idempotencyKey: randomUUID() },
        users.finance_director.token
      );
      expectStatus(nerWd, 201, "nerWd");
      const ner2 = unwrap(nerWd.body);
      expect(ner2.status).toBe("draft");
      const nerRev3 = ner2.revision as number;
      const nerAbandon = await request(
        `/necessary-expense-reserves/entries/${nerId}/abandon`,
        "POST",
        { expectedRevision: nerRev3, reason: "暂不预留", idempotencyKey: randomUUID() },
        users.finance_director.token
      );
      expectStatus(nerAbandon, 201, "nerAbandon");
      expect(unwrap(nerAbandon.body).status).toBe("abandoned");

      const pfdFile = await seedPdfFile(users.finance_director.id, "pfd-evidence");
      const dispDraft = await request(
        "/project-fund-disputes/drafts",
        "POST",
        {
          projectId: projectA.id,
          businessCode: `PFD-${suffix}-01`,
          affiliateAssignmentId: affAssign.id,
          fundHolderKind: "construction_enterprise",
          fundHolderId: affiliateVer.id,
          disputeKind: "upstream",
          counterpartyKind: "owner",
          counterpartyId: "owner-w3-1",
          counterpartyNameSnapshot: "业主单位甲",
          basisKind: "written_evidence",
          basisBusinessIdOrEvidenceSha256: pfdFile.contentSha256,
          referenceCode: `CASE-${suffix}-01`,
          entryKind: "establish",
          amountCents: "40000",
          occurredAt: afterAnchorDate,
          evidenceLevel: "A",
          evidenceFileId: pfdFile.id,
          evidenceSha256: pfdFile.contentSha256,
          disputeSummary: "分包结算争议冻结款",
          idempotencyKey: randomUUID()
        },
        users.finance_director.token
      );
      expectStatus(dispDraft, 201, "dispDraft");
      const pfd1 = unwrap(dispDraft.body);
      const pfdId = pfd1.id as string;
      const pfdRev1 = pfd1.revision as number;
      const pfdFp1 = (pfd1.summaryFingerprint ?? pfd1.fingerprint) as string;
      const pfdSubmit = await request(
        `/project-fund-disputes/entries/${pfdId}/transition`,
        "POST",
        { action: "submit", expectedRevision: pfdRev1, expectedFingerprint: pfdFp1, idempotencyKey: randomUUID() },
        users.finance_director.token
      );
      expectStatus(pfdSubmit, 201, "pfdSubmit");
      const pfdRev2 = unwrap(pfdSubmit.body).revision as number;
      const pfdWd = await request(
        `/project-fund-disputes/entries/${pfdId}/withdraw`,
        "POST",
        { expectedRevision: pfdRev2, reason: "撤回争议资金", idempotencyKey: randomUUID() },
        users.finance_director.token
      );
      expectStatus(pfdWd, 201, "pfdWd");
      const pfd2 = unwrap(pfdWd.body);
      expect(pfd2.status).toBe("draft");
      const pfdRev3 = pfd2.revision as number;
      const pfdAbandon = await request(
        `/project-fund-disputes/entries/${pfdId}/abandon`,
        "POST",
        { expectedRevision: pfdRev3, reason: "争议已达成和解", idempotencyKey: randomUUID() },
        users.finance_director.token
      );
      expectStatus(pfdAbandon, 201, "pfdAbandon");
      expect(unwrap(pfdAbandon.body).status).toBe("abandoned");

      // --- No-mig F: PublicCashHandover withdraw (writeRevision bump + ghost todo vanishes!) ---
      const publicAcct = await ownerDb.registeredFundAccount.findFirstOrThrow({
        where: { scopeKey: scopePublic }
      });
      const pchStart = await request(
        "/public-cash-handovers",
        "POST",
        {
          toCustodianId: users.comprehensive_director_2.id,
          expectedRevision: publicAcct.writeRevision,
          idempotencyKey: randomUUID(),
          deliveredYuan: "100000.00",
          evidenceReference: "现金盘点移交单01"
        },
        users.comprehensive_director.token
      );
      expectStatus(pchStart, 201, "pchStart");
      const pchId = unwrap(pchStart.body).id as string;
      const pchPendingBefore = await listPendingWorkItems(users.comprehensive_director_2.token);
      expect(pchPendingBefore.some((i) => i.businessId === pchId)).toBe(true);

      const pchWd = await request(
        `/public-cash-handovers/${pchId}/withdraw`,
        "POST",
        { reason: "暂不交接" },
        users.comprehensive_director.token
      );
      expectStatus(pchWd, 201, "pchWd");
      // Ghost pending work item MUST vanish immediately!
      const pchPendingAfter = await listPendingWorkItems(users.comprehensive_director_2.token);
      expect(pchPendingAfter.some((i) => i.businessId === pchId)).toBe(false);

      // --- No-mig F: CompanyHistoryExpenseBatch withdraw -> ghost todo vanishes -> edit draft row -> resubmit -> withdraw -> abandon ---
      const cheCreate = await request(
        `/company-entities/${companyA.id}/history-expenses/batches`,
        "POST",
        {
          rows: [
            {
              values: {
                businessRef: `GSFY-${suffix}-01`,
                occurredAt: anchorDate,
                purpose: "公司历史办公费用",
                costCategoryCode: "project_daily_expense",
                amountYuan: "1200.00",
                paymentStatus: "paid",
                paidAmountYuan: "1200.00",
                costBearingCompanyName: companyA.name,
                payeeName: "办公耗材行",
                sourceDescription: "原始票据01"
              }
            }
          ]
        },
        users.finance_staff.token
      );
      expectStatus(cheCreate, 201, "cheCreate");
      const cheBatch = unwrap(cheCreate.body);
      const cheBatchId = cheBatch.id as string;
      const cheRowId = ((cheBatch.rows as Array<{ id: string }>) ?? [])[0]!.id;

      const cheWd = await request(
        `/company-entities/${companyA.id}/history-expenses/batches/${cheBatchId}/withdraw`,
        "POST",
        { reason: "更正历史费用金额" },
        users.finance_staff.token
      );
      expectStatus(cheWd, 201, "cheWd");
      // Ghost pending work item MUST NOT appear!
      const chePendingAfter = await listPendingWorkItems(users.finance_director.token);
      expect(chePendingAfter.some((i) => i.businessId === cheBatchId)).toBe(false);

      const cheEditRow = await request(
        `/company-entities/${companyA.id}/history-expenses/batches/${cheBatchId}/draft-rows/${cheRowId}`,
        "PATCH",
        {
          expectedRevision: 1,
          values: {
            businessRef: `GSFY-${suffix}-01`,
            occurredAt: anchorDate,
            purpose: "公司历史办公费用已修正",
            costCategoryCode: "project_daily_expense",
            amountYuan: "1350.00",
            paymentStatus: "paid",
            paidAmountYuan: "1350.00",
            costBearingCompanyName: companyA.name,
            payeeName: "办公耗材行",
            sourceDescription: "原始票据01修正"
          }
        },
        users.finance_staff.token
      );
      expectStatus(cheEditRow, 200, "cheEditRow");
      expectStatus(
        await request(
          `/company-entities/${companyA.id}/history-expenses/batches/${cheBatchId}/resubmit`,
          "POST",
          {},
          users.finance_staff.token
        ),
        201,
        "cheResubmit"
      );
      expectStatus(
        await request(
          `/company-entities/${companyA.id}/history-expenses/batches/${cheBatchId}/withdraw`,
          "POST",
          {},
          users.finance_staff.token
        ),
        201,
        "cheWd2"
      );
      expectStatus(
        await request(
          `/company-entities/${companyA.id}/history-expenses/batches/${cheBatchId}/abandon`,
          "POST",
          { reason: "放弃该批次" },
          users.finance_staff.token
        ),
        201,
        "cheAbandon"
      );
      const chePendingAfterAbandon = await listPendingWorkItems(users.finance_director.token);
      expect(chePendingAfterAbandon.some((i) => i.businessId === cheBatchId)).toBe(false);

      const ledgerWriteSecret = process.env.OPERATING_LEDGER_DB_WRITE_SECRET!;
      const seedOperatingFact = async (data: {
        sourceType: string;
        sourceBusinessId: string;
        sourceBusinessCode: string;
        factKind: string;
        amountCents: bigint;
        direction: string;
        debtorSubjectKind?: string | null;
        debtorSubjectId?: string | null;
        creditorSubjectKind?: string | null;
        creditorSubjectId?: string | null;
        actualPayerSubjectKind?: string | null;
        actualPayerSubjectId?: string | null;
        subjectSnapshot: Record<string, unknown>;
        sourceSnapshot: Record<string, unknown>;
        recordedByUserId: string;
        confirmedByUserId: string;
      }): Promise<string> => {
        const factId = randomUUID();
        const occurred = new Date(`${afterAnchorDate}T00:00:00.000Z`);
        const effective = projectA.operatingLedgerEffectiveDate!;
        const rows = await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT "id"
          FROM public."appendOperatingFactThroughService"(
            ROW(
              ${factId}::text,
              ${projectA.id}::text,
              ${data.sourceType}::text,
              ${data.sourceBusinessId}::text,
              1::integer,
              ${data.sourceBusinessCode}::text,
              ${occurred}::timestamptz,
              ${occurred}::timestamptz,
              ${affAssign.id}::text,
              ${affiliateVer.id}::text,
              ${affiliate.name}::text,
              ${affiliate.unifiedSocialCreditCode ?? null}::text,
              ${effective}::date,
              false::boolean,
              NULL::text,
              ${data.factKind}::text,
              'project'::text,
              'A'::text,
              ${data.amountCents}::bigint,
              'CNY'::text,
              ${data.direction}::text,
              ${data.debtorSubjectKind ?? null}::text,
              ${data.debtorSubjectId ?? null}::text,
              ${data.creditorSubjectKind ?? null}::text,
              ${data.creditorSubjectId ?? null}::text,
              NULL::text,
              NULL::text,
              ${data.actualPayerSubjectKind ?? null}::text,
              ${data.actualPayerSubjectId ?? null}::text,
              NULL::text,
              NULL::text,
              NULL::text,
              NULL::text,
              ${JSON.stringify(data.subjectSnapshot)}::jsonb,
              ${JSON.stringify(data.sourceSnapshot)}::jsonb,
              NULL::jsonb,
              'original'::text,
              NULL::text,
              ${randomUUID()}::text,
              ${data.confirmedByUserId}::text,
              'confirmed'::text,
              NULL::text,
              NULL::text,
              NULL::text
            )::public."OperatingLedgerFactWritePayload",
            ${data.recordedByUserId}::text,
            ${ledgerWriteSecret}::text
          )
        `);
        return rows[0]!.id;
      };

      // --- F5b: ContractProxyExecution (withdraw releases _active_bank_reference unique index) ---
      const settlementFactId = await seedOperatingFact({
        sourceType: "settlement",
        sourceBusinessId: settlementA.id,
        sourceBusinessCode: settlementA.code,
        factKind: "downstream_settlement",
        amountCents: 1000000n,
        direction: "outflow",
        debtorSubjectKind: "participating_company",
        debtorSubjectId: companyA.id,
        creditorSubjectKind: "downstream_counterparty",
        creditorSubjectId: `cp-${suffix}`,
        subjectSnapshot: {
          debtor: { kind: "participating_company", id: companyA.id, name: companyA.name },
          creditor: { kind: "downstream_counterparty", id: `cp-${suffix}`, name: contractA.counterparty }
        },
        sourceSnapshot: {
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: companyA.id,
          companyEntityNameSnapshot: companyA.name
        },
        recordedByUserId: users.contract_staff.id,
        confirmedByUserId: users.contract_director.id
      });
      const pxFile1 = await seedPngFile(users.finance_director.id, "px-evidence-1");
      const pxFile2 = await seedPngFile(users.finance_director.id, "px-evidence-2");
      const pxBankRef = `PROXY-REF-${suffix}`;
      const pxCreate1 = await request(
        "/contract-proxy-executions",
        "POST",
        {
          projectId: projectA.id,
          sourceRef: `settlement:${settlementA.id}`,
          entryKind: "payment",
          amountCents: "20000",
          occurredAt: afterAnchorDate,
          actualPayerKey: `construction_enterprise:${affiliateVer.id}`,
          bankReference: pxBankRef,
          evidenceFileId: pxFile1.id,
          reason: "施工企业代付结算款01",
          idempotencyKey: randomUUID(),
          confirmationPassword: password
        },
        users.finance_director.token
      );
      expectStatus(pxCreate1, 201, "pxCreate1");
      const pxId1 = pxCreate1.body.id as string;

      const pxWd = await request(
        `/contract-proxy-executions/${pxId1}/withdraw`,
        "POST",
        { reason: "重核代付流水号" },
        users.finance_director.token
      );
      expectStatus(pxWd, 201, "pxWd");
      expect(pxWd.body.status).toBe("draft");

      // Withdraw MUST release _active_bank_reference so a new proxy execution with the EXACT SAME bankReference succeeds!
      const pxCreate2 = await request(
        "/contract-proxy-executions",
        "POST",
        {
          projectId: projectA.id,
          sourceRef: `settlement:${settlementA.id}`,
          entryKind: "payment",
          amountCents: "20000",
          occurredAt: afterAnchorDate,
          actualPayerKey: `construction_enterprise:${affiliateVer.id}`,
          bankReference: pxBankRef,
          evidenceFileId: pxFile2.id,
          reason: "释放唯一索引后同流水重提",
          idempotencyKey: randomUUID(),
          confirmationPassword: password
        },
        users.finance_director.token
      );
      expectStatus(pxCreate2, 201, "pxCreate2");

      expectStatus(
        await request(
          `/contract-proxy-executions/${pxId1}/draft`,
          "PATCH",
          { bankReference: `${pxBankRef}-ALT`, reason: "改用新代付流水号" },
          users.finance_director.token
        ),
        200,
        "pxEdit"
      );
      expectStatus(
        await request(`/contract-proxy-executions/${pxId1}/resubmit`, "POST", {}, users.finance_director.token),
        201,
        "pxResubmit"
      );
      expectStatus(
        await request(`/contract-proxy-executions/${pxId1}/withdraw`, "POST", {}, users.finance_director.token),
        201,
        "pxWd2"
      );
      const pxAbandon = await request(
        `/contract-proxy-executions/${pxId1}/abandon`,
        "POST",
        { reason: "放弃代付草稿" },
        users.finance_director.token
      );
      expectStatus(pxAbandon, 201, "pxAbandon");
      expect(pxAbandon.body.status).toBe("abandoned");

      // --- F10d: OperatingCostAttributionConfirmation (withdraw releases activeKey -> edit -> resubmit -> abandon) ---
      const ocaRow = await ownerDb.operatingCostAttributionConfirmation.create({
        data: {
          projectId: projectA.id,
          operatingFactId: settlementFactId,
          operatingFactProjectId: projectA.id,
          status: "pending_review",
          activeKey: "active",
          companyEntityId: companyA.id,
          companyEntityVersionId: companyAVer.id,
          companyNameSnapshot: companyA.name,
          companyCreditCodeSnapshot: companyA.unifiedSocialCreditCode,
          reason: "归属公司A承担",
          requestedByUserId: users.comprehensive_director.id,
          idempotencyKey: randomUUID()
        }
      });
      const ocaId = ocaRow.id;
      const ocaRev1 = ocaRow.revision;

      const ocaWd = await request(
        `/projects/${projectA.id}/cost-attributions/${ocaId}/withdraw`,
        "POST",
        { revision: ocaRev1, reason: "改归属公司B" },
        users.comprehensive_director.token
      );
      expectStatus(ocaWd, 201, "ocaWd");
      expect(ocaWd.body.status).toBe("draft");
      const ocaAfterWd = await ownerDb.operatingCostAttributionConfirmation.findUniqueOrThrow({ where: { id: ocaId } });
      expect(ocaAfterWd.activeKey).toBeNull();
      const ocaRev2 = ocaWd.body.revision as number;

      const ocaEdit = await request(
        `/projects/${projectA.id}/cost-attributions/${ocaId}/draft`,
        "PATCH",
        {
          companyEntityId: companyB.id,
          reason: "更正归属公司B承担",
          revision: ocaRev2
        },
        users.comprehensive_director.token
      );
      expectStatus(ocaEdit, 200, "ocaEdit");
      expect(ocaEdit.body.companyEntityId).toBe(companyB.id);
      const ocaRev3 = ocaEdit.body.revision as number;

      const ocaAbandon = await request(
        `/projects/${projectA.id}/cost-attributions/${ocaId}/abandon`,
        "POST",
        { revision: ocaRev3, reason: "暂不确认归属" },
        users.comprehensive_director.token
      );
      expectStatus(ocaAbandon, 201, "ocaAbandon");
      expect(ocaAbandon.body.status).toBe("abandoned");

      // --- No-mig: FundMovement (create -> submit -> withdraw -> draft -> submit -> withdraw -> abandon) ---
      const fmCreate = await request(
        "/fund-movements",
        "POST",
        {
          kind: "company_advance",
          sourceProjectId: projectA.id,
          beneficiaryProjectId: projectA.id,
          sourceCompanyEntityId: companyA.id,
          beneficiaryCompanyEntityId: companyA.id,
          paymentAmountCents: "10000",
          projectFundUsedCents: "0",
          companyAdvanceCents: "10000",
          legs: [
            {
              role: "source",
              projectId: projectA.id,
              companyEntityId: companyA.id,
              direction: "decrease",
              amountCents: "10000",
              sourceSnapshot: { note: "公司A垫资流出" }
            },
            {
              role: "beneficiary",
              projectId: projectA.id,
              companyEntityId: companyA.id,
              direction: "increase",
              amountCents: "10000",
              sourceSnapshot: { note: "项目A收到垫资" }
            }
          ],
          idempotencyKey: randomUUID()
        },
        users.finance_staff.token
      );
      expectStatus(fmCreate, 201, "fmCreate");
      const fmId = (fmCreate.body.movementId ?? fmCreate.body.id) as string;
      const fmRev1 = fmCreate.body.revision as number;
      const fmSub1 = await request(
        `/fund-movements/${fmId}/submit`,
        "POST",
        { expectedRevision: fmRev1, idempotencyKey: randomUUID() },
        users.finance_director.token
      );
      expectStatus(fmSub1, 201, "fmSub1");
      const fmRev2 = unwrap(fmSub1.body).revision as number;
      const fmWd = await request(
        `/fund-movements/${fmId}/withdraw`,
        "POST",
        { expectedRevision: fmRev2, reason: "调整资金调拨说明", idempotencyKey: randomUUID() },
        users.finance_director.token
      );
      expectStatus(fmWd, 201, "fmWd");
      expect(unwrap(fmWd.body).status).toBe("draft");
      const fmRev3 = unwrap(fmWd.body).revision as number;
      const fmSubmit = await request(
        `/fund-movements/${fmId}/submit`,
        "POST",
        { expectedRevision: fmRev3, idempotencyKey: randomUUID() },
        users.finance_director.token
      );
      expectStatus(fmSubmit, 201, "fmSubmit");
      const fmRev4 = unwrap(fmSubmit.body).revision as number;
      const fmWd2 = await request(
        `/fund-movements/${fmId}/withdraw`,
        "POST",
        { expectedRevision: fmRev4, idempotencyKey: randomUUID() },
        users.finance_director.token
      );
      expectStatus(fmWd2, 201, "fmWd2");
      const fmRev5 = unwrap(fmWd2.body).revision as number;
      const fmAbandon = await request(
        `/fund-movements/${fmId}/abandon`,
        "POST",
        { expectedRevision: fmRev5, reason: "取消资金移动", idempotencyKey: randomUUID() },
        users.finance_staff.token
      );
      expectStatus(fmAbandon, 201, "fmAbandon");
      expect(unwrap(fmAbandon.body).status).toBe("abandoned");

      // --- No-mig: ClearingEvent (submitted -> withdraw -> draft appending immutable ClearingEventVersion) ---
      const clrCase = await ownerDb.clearingCase.create({
        data: {
          projectId: projectA.id,
          constructionEnterpriseAssignmentId: affAssign.id,
          category: "owner_payment_withholding",
          governedSubjectKey: `subj-${suffix}`,
          status: "open",
          revision: 1,
          authoritativeGrossCapCents: 500000n,
          createdByUserId: users.finance_director.id
        }
      });
      const clrEvent = await ownerDb.clearingEvent.create({
        data: {
          clearingCaseId: clrCase.id,
          kind: "withheld",
          workflowStatus: "submitted",
          revision: 2,
          currentVersionNo: 1,
          createdByUserId: users.finance_director.id
        }
      });
      await ownerDb.clearingEventVersion.create({
        data: {
          clearingEventId: clrEvent.id,
          clearingCaseId: clrCase.id,
          versionNo: 1,
          workflowStatus: "submitted",
          amountCents: 50000n,
          evidenceLevel: "A",
          payloadSnapshot: { reason: "业主扣款清算" },
          actorSetSnapshot: [users.finance_director.id],
          fingerprint: createHash("sha256").update(`clr-${suffix}`).digest("hex"),
          createdByUserId: users.finance_director.id
        }
      });
      const clrWd = await request(
        `/clearing-cases/events/${clrEvent.id}/withdraw`,
        "POST",
        { expectedRevision: 2, reason: "调整清算扣留金额", idempotencyKey: randomUUID() },
        users.finance_director.token
      );
      expectStatus(clrWd, 201, "clrWd");
      expect(unwrap(clrWd.body).workflowStatus).toBe("draft");
      expect(await ownerDb.clearingEventVersion.count({ where: { clearingEventId: clrEvent.id } })).toBe(2);

      // --- No-mig: OperatingTakeoverBatch (under_review -> withdraw -> draft -> submit -> under_review) ---
      const otBatch = await ownerDb.operatingTakeoverBatch.create({
        data: {
          projectId: projectA.id,
          batchNo: `OT-${suffix}-01`,
          sceneKeys: ["project_history_expense"],
          status: "under_review",
          revision: 1,
          importFingerprint: createHash("sha256").update(`ot-${suffix}`).digest("hex"),
          totalRows: 1,
          readyRows: 1,
          blockedRows: 0,
          warningRows: 0,
          createdByUserId: users.finance_director.id
        }
      });
      await ownerDb.operatingTakeoverRow.create({
        data: {
          batchId: otBatch.id,
          rowNo: 1,
          sceneKey: "project_history_expense",
          definitionVersion: 1,
          businessRef: `OT-ROW-${suffix}`,
          occurredAt: new Date(`${anchorDate}T00:00:00.000Z`),
          amountCents: 10000n,
          valuesSnapshot: { purpose: "历史接管行1" },
          evidenceLevel: "A",
          reviewStatus: "accepted"
        }
      });
      const otWd = await request(
        `/projects/${projectA.id}/operating-takeovers/${otBatch.id}/withdraw`,
        "POST",
        { expectedRevision: 1, reason: "补录历史接管附件" },
        users.finance_director.token
      );
      expectStatus(otWd, 201, "otWd");
      expect(unwrap(otWd.body).status).toBe("draft");
      const otSub = await request(
        `/projects/${projectA.id}/operating-takeovers/${otBatch.id}/submit`,
        "POST",
        { expectedRevision: 2 },
        users.finance_director.token
      );
      expectStatus(otSub, 201, "otSub");
      expect(unwrap(otSub.body).status).toBe("under_review");

      // =========================================================================
      // 9. UserFormDraft: All 8 newly registered Wave 3 formKeys
      //    Real PG16 create -> read -> update (password stripped) -> delete
      // =========================================================================
      const wave3FormKeys = [
        "company_pool_receipt",
        "principal_repayment_backfill",
        "bank_fee",
        "contract_legacy_debt_offset",
        "outbound_loan",
        "outbound_loan_repayment",
        "outbound_loan_backfill",
        "loan_bilateral_offset"
      ] as const;

      for (const formKey of wave3FormKeys) {
        const created = await request(
          "/user-form-drafts",
          "POST",
          {
            formKey,
            title: `Wave3暂存-${formKey}`,
            payload: {
              amountYuan: "888.00",
              note: `草稿内容-${formKey}`,
              confirmationPassword: "should-never-be-persisted"
            },
            attachments: []
          },
          users.finance_staff.token
        );
        expectStatus(created, 201, `draftCreate:${formKey}`);
        const draftId = created.body.id as string;

        const fetched = await request(`/user-form-drafts/${draftId}`, "GET", undefined, users.finance_staff.token);
        expectStatus(fetched, 200, `draftGet:${formKey}`);
        const savedPayload = fetched.body.payload as Record<string, unknown>;
        expect(savedPayload.amountYuan).toBe("888.00");
        expect(savedPayload.confirmationPassword).toBeUndefined();

        const updated = await request(
          `/user-form-drafts/${draftId}`,
          "PATCH",
          {
            expectedRevision: 1,
            title: `Wave3暂存已更新-${formKey}`,
            payload: { amountYuan: "999.00", note: `更新-${formKey}` },
            attachments: []
          },
          users.finance_staff.token
        );
        expectStatus(updated, 200, `draftPatch:${formKey}`);
        expect((updated.body.payload as Record<string, unknown>).amountYuan).toBe("999.00");

        const removed = await request(`/user-form-drafts/${draftId}`, "DELETE", undefined, users.finance_staff.token);
        expectStatus(removed, 200, `draftDelete:${formKey}`);
      }
    } finally {
      await app.close();
      await ownerDb.$disconnect();
    }
  },
  240_000
);
