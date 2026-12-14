import "reflect-metadata";

import { NestFactory } from "@nestjs/core";
import { chinaDateOnly } from "@jiangkong/shared-domain";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import * as ExcelJS from "exceljs";
import { randomBytes, randomUUID } from "node:crypto";
import { AppModule } from "../app.module";
import { apiJsonReplacer } from "../api-json-replacer";
import { JwtTokenService } from "../auth/jwt-token.service";
import { CompanyTransferRegisteredExecutionService } from "../company-transfer/company-transfer-registered-execution.service";
import { ExpenseClaimPaymentBatchService } from "../expense-claim/expense-claim-payment-batch.service";
import { ExpenseClaimService } from "../expense-claim/expense-claim.service";
import { BankFeeService } from "../fund-account/bank-fee.service";
import { FundAccountTransferService } from "../fund-account/fund-account-transfer.service";
import { FUND_ACCOUNT_LEDGER_EXPORT_COLUMNS } from "../fund-account/fund-account-ledger-excel";
import { FundPrincipalReturnService } from "../fund-account/fund-principal-return.service";
import { OfflinePaidBackfillService } from "../fund-account/offline-paid-backfill.service";
import { PaymentRefundService } from "../payment/payment-refund.service";
import { PaymentRequestService } from "../payment/payment-request.service";
import { availableRegisteredBalance } from "../payment/registered-payment-funding";
import { ProjectOperatingProfileService } from "../project/project-operating-profile.service";
import { ProjectService } from "../project/project.service";
import { createApiValidationPipe } from "../validation/api-validation";
import { PrismaService } from "./prisma.service";

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+8k8AAAAASUVORK5CYII=",
  "base64"
);

const shouldRun = process.env.ISSUE789_PG16_RUN === "1";
const testFn = shouldRun ? it : it.skip;

function headerIndex(header: string): number {
  const idx = FUND_ACCOUNT_LEDGER_EXPORT_COLUMNS.findIndex((c) => c.header === header);
  if (idx < 0) throw new Error(`Missing column ${header}`);
  return idx + 1;
}

testFn(
  "Issue #789 real PG16 (non-superuser jiangkong_runtime) T1 acceptance: 5 corporate disbursement chains attached bank fees, contract refund independence, batch whole-batch fee, offline backfill reversal cascade, ledger/work-items, and .xlsx export",
  async () => {
    const ownerUrl = process.env.ISSUE789_OWNER_URL;
    if (!ownerUrl) throw new Error("Missing ISSUE789_OWNER_URL");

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
      const paymentRequests = app.get(PaymentRequestService);
      const paymentRefunds = app.get(PaymentRefundService);
      const expenseClaims = app.get(ExpenseClaimService);
      const expenseBatches = app.get(ExpenseClaimPaymentBatchService);
      const fundTransfers = app.get(FundAccountTransferService);
      const companyTransferExecs = app.get(CompanyTransferRegisteredExecutionService);
      const principalReturns = app.get(FundPrincipalReturnService);
      const offlineBackfills = app.get(OfflinePaidBackfillService);
      const bankFeeService = app.get(BankFeeService);
      const projectService = app.get(ProjectService);
      const profileService = app.get(ProjectOperatingProfileService);

      const suffix = randomBytes(3).toString("hex");
      const password = `Issue789Pass!${suffix}`;
      const passwordHash = await hash(password, 10);
      const todayChina = chinaDateOnly(new Date());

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
      // 2. Seed actors, companies, project, and registered fund accounts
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

      let phoneSeq = 7890001;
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
        cashier: await makeActor("出纳789", ["finance_staff"]),
        director: await makeActor("财务主管789", ["finance_director"]),
        accountant: await makeActor("会计只读789", ["finance_accountant"]),
        compDirector: await makeActor("综合部主管789", ["comprehensive_director"]),
        chairman: await makeActor("董事长789", ["chairman"]),
        borrower: await makeActor("借款员工789", ["employee"])
      };

      const exchange = async <T = Record<string, unknown>>(
        label: string,
        method: "GET" | "POST",
        urlPath: string,
        expectedStatuses: number | number[],
        token: string,
        body?: unknown
      ): Promise<{ status: number; body: T; rawBuffer?: Buffer }> => {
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
        const buf = Buffer.from(await res.arrayBuffer());
        const text = buf.toString("utf8");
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
        return { status: res.status, body: json as T, rawBuffer: buf };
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

      const createRawFile = async (uploaderId: string, filename: string) => {
        const row = await ownerDb.fileObject.create({
          data: {
            bucket: "local",
            objectKey: `issue789/${suffix}/${randomUUID()}-${filename}`,
            originalName: filename,
            mimeType: "image/png",
            sizeBytes: ONE_PIXEL_PNG.length,
            contentSha256: randomBytes(32).toString("hex"),
            uploadedByUserId: uploaderId
          }
        });
        return row.id;
      };

      const sigVersionByUser = new Map<string, string>();
      for (const signer of [actors.compDirector, actors.director, actors.chairman]) {
        const sigForm = new FormData();
        sigForm.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), "sig.png");
        const sigRes = await exchange<{ id?: string; versionId?: string }>(
          `sig-${signer.name}`,
          "POST",
          "/me/signature/canvas",
          201,
          signer.token,
          sigForm
        );
        const latestSig = await ownerDb.handwrittenSignatureVersion.findFirstOrThrow({
          where: { userId: signer.id },
          orderBy: { createdAt: "desc" }
        });
        sigVersionByUser.set(signer.id, sigRes.body.versionId ?? latestSig.id);
      }

      const project1 = await ownerDb.project.create({
        data: {
          code: `XM-789-${suffix}`,
          name: `789联动手续费项目-${suffix}`,
          isActive: true
        }
      });

      const compA = await ownerDb.companyEntity.create({
        data: {
          name: `甲公司789-${suffix}`,
          unifiedSocialCreditCode: `91440300MA789A${suffix.slice(0, 4).toUpperCase()}`,
          dataStatus: "complete",
          isActive: true
        }
      });
      const compAVersion = await ownerDb.companyEntityVersion.create({
        data: {
          companyEntityId: compA.id,
          versionNo: 1,
          name: compA.name,
          unifiedSocialCreditCode: compA.unifiedSocialCreditCode!,
          isActive: true,
          action: "create",
          actorUserId: actors.director.id
        }
      });
      await ownerDb.companyEntity.update({
        where: { id: compA.id },
        data: { currentVersionNo: 1 }
      });
      const compB = await ownerDb.companyEntity.create({
        data: {
          name: `乙公司789-${suffix}`,
          unifiedSocialCreditCode: `91440300MA789B${suffix.slice(0, 4).toUpperCase()}`,
          dataStatus: "complete",
          isActive: true
        }
      });

      const enterpriseName = `789施工企业-${suffix}`;
      const enterpriseCode = `91530100789E${suffix.slice(0, 6).toUpperCase()}`;
      const enterprise = await ownerDb.businessParty.create({
        data: {
          name: enterpriseName,
          normalizedName: enterpriseName,
          unifiedSocialCreditCode: enterpriseCode,
          status: "active",
          createdByUserId: actors.director.id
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
          createdByUserId: actors.director.id
        }
      });
      await ownerDb.projectMember.createMany({
        data: [
          { projectId: project1.id, userId: actors.cashier.id, positionKey: "finance_staff" },
          { projectId: project1.id, userId: actors.director.id, positionKey: "finance_director" }
        ],
        skipDuplicates: true
      });
      await ownerDb.projectRosterMember.createMany({
        data: [
          { projectId: project1.id, userId: actors.cashier.id },
          { projectId: project1.id, userId: actors.director.id }
        ],
        skipDuplicates: true
      });
      await projectService.assignAffiliate(project1.id, actors.compDirector.id, {
        businessPartyVersionId: enterpriseVersion.id,
        effectiveFrom: "2026-10-01",
        changeReason: "789验收项目绑定唯一施工企业"
      });
      await profileService.addParticipatingCompany(project1.id, actors.compDirector.id, {
        companyEntityId: compA.id,
        effectiveFrom: "2026-10-01",
        changeReason: "789验收项目绑定甲公司"
      });

      const openingDate = "2026-12-01";
      const start = new Date("2026-12-01T01:00:00.000Z");

      // Public cash account + named custodian (compDirector)
      const publicCashAcc = await ownerDb.registeredFundAccount.create({
        data: { scopeKey: "public_cash", kind: "public_cash", writeRevision: 1 }
      });
      await ownerDb.publicCashCustody.create({
        data: {
          accountId: publicCashAcc.id,
          currentCustodianId: actors.compDirector.id,
          initialCustodianId: actors.compDirector.id,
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
          balanceYuan: "5000.0000",
          asOfDate: openingDate,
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
                sourceStatus: "known",
                sourceName: "公共现金期初",
                projectStatus: "company_daily",
                projectId: null,
                amountYuan: "5000.0000"
              }
            ]
          }
        }
      });

      // Company A account: 50,000.00 (20,000 project1 + 30,000 company_daily)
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
          evidenceReference: "甲公司期初银行对账单",
          reconciliationNote: "甲公司期初",
          reason: "甲公司期初",
          idempotencyKey: randomUUID(),
          payloadFingerprint: "b".repeat(64),
          createdByUserId: actors.director.id,
          confirmedByUserId: actors.director.id,
          confirmedAt: start,
          sources: {
            create: [
              {
                lineNo: 1,
                sourceStatus: "known",
                sourceName: "项目甲回款池",
                projectStatus: "project",
                projectId: project1.id,
                amountYuan: "20000.0000"
              },
              {
                lineNo: 2,
                sourceStatus: "known",
                sourceName: "甲公司日常自有池",
                projectStatus: "company_daily",
                projectId: null,
                amountYuan: "30000.0000"
              }
            ]
          }
        }
      });

      // Company B account: 10,000.00 (destination for company transfer V2)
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
          balanceYuan: "10000.0000",
          asOfDate: openingDate,
          evidenceReference: "乙公司期初银行对账单",
          reconciliationNote: "乙公司期初",
          reason: "乙公司期初",
          idempotencyKey: randomUUID(),
          payloadFingerprint: "c".repeat(64),
          createdByUserId: actors.director.id,
          confirmedByUserId: actors.director.id,
          confirmedAt: start,
          sources: {
            create: [
              {
                lineNo: 1,
                sourceStatus: "known",
                sourceName: "乙公司自有池",
                projectStatus: "company_daily",
                projectId: null,
                amountYuan: "10000.0000"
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
        const projectBatch = avail.sources.find((s) => s.projectStatus === "project" && s.projectId === project1.id);
        const dailyBatch = avail.sources.find((s) => s.projectStatus === "company_daily");
        return { reg, avail, projectBatch, dailyBatch };
      };

      // -----------------------------------------------------------------------
      // CHAIN 1: Contract actual payment execution + real refund independence
      // -----------------------------------------------------------------------
      const contract = await ownerDb.contract.create({
        data: {
          projectId: project1.id,
          code: `HT-789-${suffix}`,
          name: `789联动手续费测试合同`,
          counterparty: `供应商789-${suffix}`,
          companyEntityId: compA.id,
          companyEntityName: compA.name
        }
      });
      const contractVersion = await ownerDb.contractVersion.create({
        data: {
          contractId: contract.id,
          versionNo: 1,
          changeType: "original",
          status: "effective",
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: compA.id,
          companyEntityVersionId: compAVersion.id,
          companyEntityNameSnapshot: compA.name,
          companyEntityCreditCodeSnapshot: compA.unifiedSocialCreditCode,
          amountCents: 1000000n,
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
          businessPartyVersionId: enterpriseVersion.id,
          snapshot: {
            type: "organization",
            name: `供应商789-${suffix}`,
            unifiedSocialCreditCode: enterpriseCode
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
          code: `JS-789-${suffix}`,
          periodLabel: "2026-12",
          status: "effective",
          amountCents: 1000000n,
          payableAmountCents: 1000000n
        }
      });
      const paymentReq = await ownerDb.paymentRequest.create({
        data: {
          projectId: project1.id,
          settlementId: settlement.id,
          contractId: contract.id,
          contractVersionId: contractVersion.id,
          paymentTermsVersionId: termsVersion.id,
          sourceType: "settlement",
          paymentSubjectType: "our_company",
          code: `FK-789-${suffix}`,
          status: "approved_pending_payment",
          requestedAmountCents: 500000n,
          approvedAmountCents: 500000n,
          paidAmountCents: 0n
        }
      });
      await ownerDb.approvalInstance.create({
        data: {
          businessType: "payment_request",
          businessId: paymentReq.id,
          flowType: "payment.approve",
          status: "approved",
          applicantUserId: actors.cashier.id,
          currentNodeIndex: 0,
          frozenNodes: []
        }
      });

      const s0 = await latestState(compAAcc.id);
      expect(s0.avail.balanceYuan?.toFixed(2)).toBe("50000.00");

      const execResult = await paymentRequests.recordRegisteredExecution(
        paymentReq.id,
        actors.cashier.id,
        {
          idempotencyKey: randomUUID(),
          amountCents: "300000", // ¥3,000.00
          paidAt: todayChina,
          scopeKey: compAAcc.scopeKey,
          expectedRegistrationId: s0.reg.id,
          expectedPaymentUpdatedAt: paymentReq.updatedAt.toISOString(),
          confirmationPassword: password,
          openingTreatment: "not_included",
          openingReason: "期初后合同实付",
          openingEvidence: "网银回单-HT-1",
          sourceAllocations: [{ sourceBatchId: s0.projectBatch!.id, amountCents: "300000" }],
          bankFeeCents: "1500" // ¥15.00
        }
      );
      const contractExecId = String((execResult as { id: string }).id);

      const s1 = await latestState(compAAcc.id);
      expect(s1.reg.kind).toBe("bank_fee");
      expect(s1.reg.coveredExecutionIds).toEqual(s0.reg.coveredExecutionIds);
      expect(s1.reg.balanceYuan?.toFixed(2)).toBe("49985.00");
      // 50,000.00 - 3,000.00 (contract execution) - 15.00 (bank fee) = 46,985.00
      expect(s1.avail.balanceYuan?.toFixed(2)).toBe("46985.00");

      const contractFee = await runtimePrisma.bankFeeRegistration.findUniqueOrThrow({
        where: {
          sourceBusinessType_sourceBusinessId: {
            sourceBusinessType: "contract_payment_execution",
            sourceBusinessId: contractExecId
          }
        }
      });
      expect(contractFee.status).toBe("confirmed");
      expect(contractFee.entryMode).toBe("attached_to_payment");
      expect(contractFee.amountCents).toBe(1500n);
      expect(contractFee.registrationId).toBe(s1.reg.id);

      // Real contract refund restores principal (¥500.00) while keeping bank fee un-reversed
      await paymentRefunds.recordRefund(
        paymentReq.id,
        contractExecId,
        actors.cashier.id,
        {
          amountCents: "50000", // ¥500.00 refund
          receivedAt: todayChina,
          reason: "供应商多付退回",
          idempotencyKey: randomUUID(),
          accountId: compAAcc.id,
          evidenceReference: "退款回单-1"
        }
      );
      const contractFeeAfterRefund = await runtimePrisma.bankFeeRegistration.findUniqueOrThrow({
        where: { id: contractFee.id }
      });
      expect(contractFeeAfterRefund.status).toBe("confirmed");
      expect(contractFeeAfterRefund.reversalRegistrationId).toBeNull();
      const s1AfterRefund = await latestState(compAAcc.id);
      // 46,985.00 + 500.00 = 47,485.00
      expect(s1AfterRefund.avail.balanceYuan?.toFixed(2)).toBe("47485.00");

      // -----------------------------------------------------------------------
      // CHAIN 2a: Single expense claim operational payment + attached bank fee
      // -----------------------------------------------------------------------
      const claimSingle = await ownerDb.expenseClaim.create({
        data: {
          code: `BX-789-S-${suffix}`,
          claimType: "reimbursement",
          status: "approved_pending_payment",
          companyEntityId: compA.id,
          companyEntityNameSnapshot: compA.name,
          projectId: null,
          applicantUserId: actors.borrower.id,
          applicantNameSnapshot: actors.borrower.name,
          handledByUserId: actors.borrower.id,
          handledByNameSnapshot: actors.borrower.name,
          reason: "办公用品报销",
          requestedAmountCents: 100000n,
          companyPayableAmountCents: 100000n,
          fundedAmountCents: 0n,
          paymentSubject: "company",
          paymentSubjectCompanyEntityId: compA.id,
          paymentSubjectNameSnapshot: compA.name,
          payeeNameSnapshot: actors.borrower.name,
          payeeAccountNameSnapshot: actors.borrower.name,
          payeeBankNameSnapshot: "工商银行",
          payeeBankAccountSnapshot: "6222021001112223333",
          approvedAt: start
        }
      });

      const s2aBefore = await latestState(compAAcc.id);
      const expVoucher1 = await createRawFile(actors.cashier.id, "exp-single-1.png");
      const singleOpRes = await expenseClaims.recordPayment(claimSingle.id, actors.cashier.id, {
        amountCents: "100000", // ¥1,000.00
        paidAt: todayChina,
        paymentMethod: "银行转账",
        confirmationPassword: password,
        voucherFileId: expVoucher1,
        registeredFunding: {
          scopeKey: compAAcc.scopeKey,
          expectedRegistrationId: s2aBefore.reg.id,
          sourceAllocations: [{ sourceBatchId: s2aBefore.dailyBatch!.id, amountCents: "100000" }]
        },
        bankFeeCents: "1200" // ¥12.00
      });
      const singleOpExecId = String((singleOpRes as { id: string }).id);
      const singleOpRow = await runtimePrisma.registeredOperationalPayment.findUniqueOrThrow({
        where: { expenseExecutionId: singleOpExecId }
      });
      const singleOpFee = await runtimePrisma.bankFeeRegistration.findUniqueOrThrow({
        where: {
          sourceBusinessType_sourceBusinessId: {
            sourceBusinessType: "operational_payment",
            sourceBusinessId: singleOpRow.id
          }
        }
      });
      expect(singleOpFee.status).toBe("confirmed");
      expect(singleOpFee.amountCents).toBe(1200n);
      const s2aAfter = await latestState(compAAcc.id);
      // 47,485.00 - 1,000.00 - 12.00 = 46,473.00
      expect(s2aAfter.avail.balanceYuan?.toFixed(2)).toBe("46473.00");

      // -----------------------------------------------------------------------
      // CHAIN 2b: Whole-batch expense claim payment (1 fee for 2 claims)
      // -----------------------------------------------------------------------
      const createBatchClaim = (tag: string, cents: bigint) =>
        ownerDb.expenseClaim.create({
          data: {
            code: `BX-789-B${tag}-${suffix}`,
            claimType: "reimbursement",
            status: "approved_pending_payment",
            companyEntityId: compA.id,
            companyEntityNameSnapshot: compA.name,
            projectId: null,
            applicantUserId: actors.borrower.id,
            applicantNameSnapshot: actors.borrower.name,
            handledByUserId: actors.borrower.id,
            handledByNameSnapshot: actors.borrower.name,
            reason: `合并报销-${tag}`,
            requestedAmountCents: cents,
            companyPayableAmountCents: cents,
            fundedAmountCents: 0n,
            paymentSubject: "company",
            paymentSubjectCompanyEntityId: compA.id,
            paymentSubjectNameSnapshot: compA.name,
            payeeNameSnapshot: actors.borrower.name,
            payeeAccountNameSnapshot: actors.borrower.name,
            payeeBankNameSnapshot: "工商银行",
            payeeBankAccountSnapshot: "6222021001112223333",
            approvedAt: start
          }
        });
      const claimB1 = await createBatchClaim("1", 50000n);
      const claimB2 = await createBatchClaim("2", 60000n);

      const s2bBefore = await latestState(compAAcc.id);
      const batchVoucher = await createRawFile(actors.cashier.id, "exp-batch-1.png");
      const batchRes = await expenseBatches.recordBatchPayment(actors.cashier.id, {
        paidAt: todayChina,
        paymentMethod: "银行转账",
        confirmationPassword: password,
        voucherFileId: batchVoucher,
        idempotencyKey: randomUUID(),
        registeredFunding: {
          scopeKey: compAAcc.scopeKey,
          expectedRegistrationId: s2bBefore.reg.id
        },
        items: [
          {
            expenseClaimId: claimB1.id,
            amountCents: "50000",
            sourceAllocations: [{ sourceBatchId: s2bBefore.dailyBatch!.id, amountCents: "50000" }]
          },
          {
            expenseClaimId: claimB2.id,
            amountCents: "60000",
            sourceAllocations: [{ sourceBatchId: s2bBefore.dailyBatch!.id, amountCents: "60000" }]
          }
        ],
        bankFeeCents: "2000" // ¥20.00 whole-batch single fee
      });
      const batchId = String((batchRes as { id: string }).id);
      const batchFees = await runtimePrisma.bankFeeRegistration.findMany({
        where: { sourceBusinessType: "expense_claim_payment_batch", sourceBusinessId: batchId }
      });
      expect(batchFees).toHaveLength(1);
      expect(batchFees[0].amountCents).toBe(2000n);
      const s2bAfter = await latestState(compAAcc.id);
      // 46,473.00 - 500.00 - 600.00 - 20.00 = 45,353.00
      expect(s2bAfter.avail.balanceYuan?.toFixed(2)).toBe("45353.00");

      // -----------------------------------------------------------------------
      // CHAIN 2c: Employee loan disbursement (borrower balance excludes bank fee)
      // -----------------------------------------------------------------------
      const loanClaim = await ownerDb.expenseClaim.create({
        data: {
          code: `JK-789-${suffix}`,
          claimType: "loan",
          status: "approved_pending_disbursement",
          companyEntityId: compA.id,
          companyEntityNameSnapshot: compA.name,
          projectId: null,
          loanFundingChannel: "company",
          applicantUserId: actors.borrower.id,
          applicantNameSnapshot: actors.borrower.name,
          handledByUserId: actors.borrower.id,
          handledByNameSnapshot: actors.borrower.name,
          reason: "差旅备用金暂支",
          requestedAmountCents: 200000n,
          companyPayableAmountCents: 200000n,
          fundedAmountCents: 0n,
          payeeNameSnapshot: actors.borrower.name,
          approvedAt: start
        }
      });

      const s2cBefore = await latestState(compAAcc.id);
      const loanVoucher = await createRawFile(actors.cashier.id, "loan-1.png");
      await expenseClaims.recordLoanDisbursement(loanClaim.id, actors.cashier.id, {
        amountCents: "200000", // ¥2,000.00
        paidAt: todayChina,
        paymentMethod: "银行转账",
        confirmationPassword: password,
        voucherFileId: loanVoucher,
        registeredFunding: {
          scopeKey: compAAcc.scopeKey,
          expectedRegistrationId: s2cBefore.reg.id,
          sourceAllocations: [{ sourceBatchId: s2cBefore.dailyBatch!.id, amountCents: "200000" }]
        },
        bankFeeCents: "800" // ¥8.00
      });
      const loanAccount = await runtimePrisma.employeeProjectLoanAccount.findFirstOrThrow({
        where: { userId: actors.borrower.id, projectId: null }
      });
      // Borrower debt strictly equals principal ¥2,000.00 (excludes ¥8.00 bank fee)
      expect(loanAccount.balanceAmountCents).toBe(200000n);
      const loanFee = await runtimePrisma.bankFeeRegistration.findFirstOrThrow({
        where: { sourceBusinessType: "employee_loan_disbursement", accountId: compAAcc.id }
      });
      expect(loanFee.amountCents).toBe(800n);
      const s2cAfter = await latestState(compAAcc.id);
      // 45,353.00 - 2,000.00 - 8.00 = 43,345.00
      expect(s2cAfter.avail.balanceYuan?.toFixed(2)).toBe("43345.00");

      // -----------------------------------------------------------------------
      // CHAIN 3a: Fund transfer (company -> public_cash + receive confirmation)
      // -----------------------------------------------------------------------
      const s3aBefore = await latestState(compAAcc.id);
      const cashBefore = await latestState(publicCashAcc.id);
      // public_cash -> company with bankFeeCents > 0 MUST be rejected
      await expect(
        fundTransfers.register(actors.compDirector.id, {
          sourceScopeKey: "public_cash",
          destinationScopeKey: compAAcc.scopeKey,
          expectedRegistrationId: cashBefore.reg.id,
          transferredOn: todayChina,
          evidenceReference: "公现金存现-禁止手续费",
          idempotencyKey: randomUUID(),
          lines: [{ sourceBatchId: cashBefore.dailyBatch!.id, amountYuan: "100.0000" }],
          bankFeeCents: "500"
        })
      ).rejects.toThrow();

      // company -> public_cash with attached bank fee ¥10.00
      const transferRegRes = await fundTransfers.register(actors.cashier.id, {
        sourceScopeKey: compAAcc.scopeKey,
        destinationScopeKey: "public_cash",
        expectedRegistrationId: s3aBefore.reg.id,
        transferredOn: todayChina,
        evidenceReference: "公司提现至公共现金-001",
        idempotencyKey: randomUUID(),
        lines: [{ sourceBatchId: s3aBefore.dailyBatch!.id, amountYuan: "1500.0000" }],
        bankFeeCents: "1000" // ¥10.00
      });
      const transferId = String(transferRegRes.id);
      const transferFee = await runtimePrisma.bankFeeRegistration.findUniqueOrThrow({
        where: {
          sourceBusinessType_sourceBusinessId: {
            sourceBusinessType: "fund_account_transfer",
            sourceBusinessId: transferId
          }
        }
      });
      expect(transferFee.amountCents).toBe(1000n);

      // Comprehensive director confirms receipt -> real PG transfer constraints pass across bank_fee registration!
      await fundTransfers.act(actors.compDirector.id, transferId, {
        action: "confirm",
        expectedRevision: 1,
        evidenceReference: "公共现金已收妥1500元",
        idempotencyKey: randomUUID()
      });
      const s3aAfter = await latestState(compAAcc.id);
      const cashAfter = await latestState(publicCashAcc.id);
      // compA: 43,345.00 - 1,500.00 - 10.00 = 41,835.00
      expect(s3aAfter.avail.balanceYuan?.toFixed(2)).toBe("41835.00");
      // public_cash receives principal ONLY: 5,000.00 + 1,500.00 = 6,500.00
      expect(cashAfter.avail.balanceYuan?.toFixed(2)).toBe("6500.00");

      // -----------------------------------------------------------------------
      // CHAIN 3b: Company Transfer V2 (compA -> compB with attached bank fee)
      // -----------------------------------------------------------------------
      const ctId = randomUUID();
      const ctApproval = await ownerDb.approvalInstance.create({
        data: {
          businessType: "company_transfer",
          businessId: ctId,
          flowType: "company_transfer.approve",
          status: "approval_pending",
          applicantUserId: actors.cashier.id,
          currentNodeIndex: 0,
          frozenNodes: [
            {
              protocolVersion: 1,
              executionMode: "parallel",
              mode: "any",
              roleKeys: ["finance_director"],
              approvedRoleKeys: [],
              roleScopesByRole: { finance_director: "global" }
            },
            {
              protocolVersion: 1,
              executionMode: "parallel",
              mode: "any",
              roleKeys: ["chairman", "general_manager"],
              approvedRoleKeys: [],
              roleScopesByRole: { chairman: "global", general_manager: "global" }
            }
          ]
        }
      });
      const compTransfer = await ownerDb.companyTransfer.create({
        data: {
          id: ctId,
          code: `HZ-789-${suffix}`,
          kind: "loan",
          protocolVersion: 2,
          sourceCompanyId: compA.id,
          destinationCompanyId: compB.id,
          amountCents: 400000n, // ¥4,000.00
          reason: "公司间往来借款",
          frozenParties: {
            source: { id: compA.id, name: compA.name },
            destination: { id: compB.id, name: compB.name }
          },
          status: "submitted",
          approvalInstanceId: ctApproval.id,
          applicantUserId: actors.cashier.id,
          idempotencyKey: randomUUID(),
          requestFingerprint: randomBytes(32).toString("hex")
        }
      });
      await ownerDb.approvalActionLog.create({
        data: {
          approvalInstanceId: ctApproval.id,
          actorUserId: actors.director.id,
          action: "approve",
          approvedRoleKey: "finance_director",
          signatureVersionIdSnapshot: sigVersionByUser.get(actors.director.id)!,
          metadata: { nodeIndex: 0 }
        }
      });
      await ownerDb.approvalActionLog.create({
        data: {
          approvalInstanceId: ctApproval.id,
          actorUserId: actors.chairman.id,
          action: "approve",
          approvedRoleKey: "chairman",
          signatureVersionIdSnapshot: sigVersionByUser.get(actors.chairman.id)!,
          metadata: { nodeIndex: 1 }
        }
      });
      await ownerDb.approvalInstance.update({
        where: { id: ctApproval.id },
        data: {
          status: "approved",
          frozenNodes: [
            {
              protocolVersion: 1,
              executionMode: "parallel",
              mode: "any",
              roleKeys: ["finance_director"],
              approvedRoleKeys: ["finance_director"],
              roleScopesByRole: { finance_director: "global" }
            },
            {
              protocolVersion: 1,
              executionMode: "parallel",
              mode: "any",
              roleKeys: ["chairman", "general_manager"],
              approvedRoleKeys: ["chairman"],
              roleScopesByRole: { chairman: "global", general_manager: "global" }
            }
          ]
        }
      });
      await ownerDb.companyTransfer.update({
        where: { id: ctId },
        data: {
          status: "approved",
          approvedByUserId: actors.chairman.id,
          approvedAt: start
        }
      });

      const s3bSrcBefore = await latestState(compAAcc.id);
      const s3bDstBefore = await latestState(compBAcc.id);
      const ctVoucher = await createRawFile(actors.cashier.id, "ct-v2-1.png");
      const ctExecRes = await companyTransferExecs.execute(actors.cashier.id, compTransfer.id, {
        amountCents: "400000",
        paidOn: todayChina,
        voucherFileId: ctVoucher,
        confirmationPassword: password,
        idempotencyKey: randomUUID(),
        expectedSourceRegistrationId: s3bSrcBefore.reg.id,
        expectedDestinationRegistrationId: s3bDstBefore.reg.id,
        sourceAllocations: [{ sourceBatchId: s3bSrcBefore.dailyBatch!.id, amountCents: "400000" }],
        bankFeeCents: "2500" // ¥25.00
      });
      const ctExecId = String(ctExecRes.id);
      const ctFee = await runtimePrisma.bankFeeRegistration.findUniqueOrThrow({
        where: {
          sourceBusinessType_sourceBusinessId: {
            sourceBusinessType: "company_transfer",
            sourceBusinessId: ctExecId
          }
        }
      });
      expect(ctFee.amountCents).toBe(2500n);
      const s3bSrcAfter = await latestState(compAAcc.id);
      const s3bDstAfter = await latestState(compBAcc.id);
      // compA: 41,835.00 - 4,000.00 - 25.00 = 37,810.00
      expect(s3bSrcAfter.avail.balanceYuan?.toFixed(2)).toBe("37810.00");
      // compB receives principal ONLY: 10,000.00 + 4,000.00 = 14,000.00
      expect(s3bDstAfter.avail.balanceYuan?.toFixed(2)).toBe("14000.00");

      // -----------------------------------------------------------------------
      // CHAIN 4: Principal return actual payment + attached bank fee
      // -----------------------------------------------------------------------
      const prAdvance = await ownerDb.registeredFundAdvanceReceipt.create({
        data: {
          code: `DZ-789-${suffix}`,
          status: "confirmed",
          openingTreatment: "included_in_opening",
          anchorAsOfDate: openingDate,
          accountId: compAAcc.id,
          contributorKind: "person",
          contributorId: actors.chairman.id,
          contributorKey: `person:${actors.chairman.id}`,
          contributorNameSnapshot: "王总",
          projectId: null,
          amountYuan: "2000.0000",
          receivedOn: "2026-11-15",
          evidenceReference: "垫资历史回单-001",
          createdByUserId: actors.director.id,
          confirmedByUserId: actors.director.id,
          confirmedAt: start,
          idempotencyKey: randomUUID(),
          payloadFingerprint: randomBytes(32).toString("hex")
        }
      });
      const prApplyRes = await principalReturns.apply(actors.compDirector.id, {
        sourceKind: "advance_receipt",
        sourceId: prAdvance.id,
        amountYuan: "2000.0000",
        reason: "归还垫资本金",
        idempotencyKey: randomUUID()
      });
      const prAppId = prApplyRes.applicationId;
      await principalReturns.act(actors.compDirector.id, prAppId, {
        action: "approve",
        expectedRevision: 1,
        nodeIndex: 0,
        reason: "综合部主管确认",
        confirmationPassword: password,
        idempotencyKey: randomUUID()
      });
      await principalReturns.act(actors.director.id, prAppId, {
        action: "approve",
        expectedRevision: 2,
        nodeIndex: 1,
        reason: "财务主管审核通过",
        confirmationPassword: password,
        idempotencyKey: randomUUID()
      });
      await principalReturns.act(actors.chairman.id, prAppId, {
        action: "approve",
        expectedRevision: 3,
        nodeIndex: 2,
        reason: "董事长批准还本",
        confirmationPassword: password,
        idempotencyKey: randomUUID()
      });

      const s4Before = await latestState(compAAcc.id);
      const prPayRes = await principalReturns.pay(actors.cashier.id, prAppId, {
        expectedRevision: 4,
        scopeKey: compAAcc.scopeKey,
        expectedRegistrationId: s4Before.reg.id,
        paidOn: todayChina,
        amountYuan: "2000.0000",
        sourceAllocations: [{ sourceBatchId: s4Before.dailyBatch!.id, amountYuan: "2000.0000" }],
        evidenceReference: "还本银行回单-001",
        confirmationPassword: password,
        idempotencyKey: randomUUID(),
        bankFeeCents: "900" // ¥9.00
      });
      const prPayment = await runtimePrisma.registeredPrincipalReturnPayment.findFirstOrThrow({
        where: { applicationId: prAppId }
      });
      const prFee = await runtimePrisma.bankFeeRegistration.findUniqueOrThrow({
        where: {
          sourceBusinessType_sourceBusinessId: {
            sourceBusinessType: "principal_return_payment",
            sourceBusinessId: prPayment.id
          }
        }
      });
      expect(prFee.amountCents).toBe(900n);
      const prAppAfter = await runtimePrisma.registeredPrincipalReturnApplication.findUniqueOrThrow({
        where: { id: prAppId }
      });
      // Application paidYuan is principal ONLY (excludes ¥9.00 bank fee)
      expect(prAppAfter.paidYuan.toFixed(2)).toBe("2000.00");
      expect(prPayRes).toBeDefined();
      const s4After = await latestState(compAAcc.id);
      // 37,810.00 - 2,000.00 - 9.00 = 35,801.00
      expect(s4After.avail.balanceYuan?.toFixed(2)).toBe("35801.00");

      // -----------------------------------------------------------------------
      // CHAIN 5a: Offline paid backfill (post_opening_deduct) + atomic cascade reversal
      // -----------------------------------------------------------------------
      const s5Before = await latestState(compAAcc.id);
      const obProof1 = await uploadPng("/offline-paid-backfills/proof-file-uploads", actors.cashier.token, "ob-proof-1.png");
      const obPost = await offlineBackfills.create(actors.cashier.id, {
        businessType: "incidental_expense",
        scopeKey: compAAcc.scopeKey,
        openingTreatment: "post_opening_deduct",
        paidOn: todayChina,
        paidAmountCents: "100000", // ¥1,000.00
        expenseCategory: "办公用品与水电物业",
        costCategoryCode: "project_daily_expense",
        payeeName: "物业公司789",
        summary: "线下补录物业水电费",
        reason: "线下补录物业水电费",
        combinedApprovalAndPaymentProof: true,
        approvalProofFileId: obProof1,
        paymentVoucherFileId: obProof1,
        sourceAllocations: [{ sourceBatchId: s5Before.dailyBatch!.id, amountCents: "100000" }],
        bankFeeCents: "1800", // ¥18.00
        idempotencyKey: randomUUID()
      });
      await offlineBackfills.confirm(actors.director.id, obPost.id, {
        expectedRevision: 1,
        expectedRegistrationId: s5Before.reg.id,
        reviewNote: "核对无误确认",
        idempotencyKey: randomUUID()
      });
      const obPostFee = await runtimePrisma.bankFeeRegistration.findUniqueOrThrow({
        where: {
          sourceBusinessType_sourceBusinessId: {
            sourceBusinessType: "offline_paid_backfill",
            sourceBusinessId: obPost.id
          }
        }
      });
      expect(obPostFee.status).toBe("confirmed");
      expect(obPostFee.openingTreatment).toBe("post_opening_deduct");
      expect(obPostFee.amountCents).toBe(1800n);
      const s5AfterConfirm = await latestState(compAAcc.id);
      // 35,801.00 - 1,000.00 - 18.00 = 34,783.00
      expect(s5AfterConfirm.avail.balanceYuan?.toFixed(2)).toBe("34783.00");

      // Cascade reversal restores BOTH ¥1,000.00 principal AND ¥18.00 bank fee atomically!
      await offlineBackfills.reverse(actors.director.id, obPost.id, {
        reason: "重复录入整单作废",
        confirmationPassword: password,
        idempotencyKey: randomUUID()
      });
      const obPostFeeAfterRev = await runtimePrisma.bankFeeRegistration.findUniqueOrThrow({
        where: { id: obPostFee.id }
      });
      expect(obPostFeeAfterRev.status).toBe("reversed");
      expect(obPostFeeAfterRev.reversalRegistrationId).not.toBeNull();
      const s5AfterRev = await latestState(compAAcc.id);
      // Restored back to exact pre-backfill balance: 35,801.00!
      expect(s5AfterRev.avail.balanceYuan?.toFixed(2)).toBe("35801.00");

      // -----------------------------------------------------------------------
      // CHAIN 5b: Offline paid backfill (included_in_opening) inherits treatment & cascades reversal
      // -----------------------------------------------------------------------
      const obProof2 = await uploadPng("/offline-paid-backfills/proof-file-uploads", actors.cashier.token, "ob-proof-2.png");
      const obHist = await offlineBackfills.create(actors.cashier.id, {
        businessType: "incidental_expense",
        scopeKey: compAAcc.scopeKey,
        openingTreatment: "included_in_opening",
        paidOn: "2026-11-25", // strictly before openingDate 2026-12-01
        paidAmountCents: "80000",
        expenseCategory: "办公用品与水电物业",
        costCategoryCode: "project_daily_expense",
        payeeName: "历史物业公司789",
        summary: "核对日前历史水电费补录",
        reason: "核对日前历史水电费补录",
        combinedApprovalAndPaymentProof: true,
        approvalProofFileId: obProof2,
        paymentVoucherFileId: obProof2,
        bankFeeCents: "700", // ¥7.00
        idempotencyKey: randomUUID()
      });
      await offlineBackfills.confirm(actors.director.id, obHist.id, {
        expectedRevision: 1,
        reviewNote: "历史核对确认",
        confirmationPassword: password,
        idempotencyKey: randomUUID()
      });
      const obHistFee = await runtimePrisma.bankFeeRegistration.findUniqueOrThrow({
        where: {
          sourceBusinessType_sourceBusinessId: {
            sourceBusinessType: "offline_paid_backfill",
            sourceBusinessId: obHist.id
          }
        }
      });
      expect(obHistFee.status).toBe("confirmed");
      expect(obHistFee.openingTreatment).toBe("included_in_opening");
      expect(obHistFee.registrationId).toBeNull();
      expect((await latestState(compAAcc.id)).avail.balanceYuan?.toFixed(2)).toBe("35801.00");

      // Also create one standalone historical bank fee (pending_review) for work-item test
      const bfProof = await uploadPng("/bank-fees/evidence-file-uploads", actors.cashier.token, "bf-hist-proof.png");
      const pendingHistFee = await bankFeeService.registerStandalone(actors.cashier.id, {
        scopeKey: compAAcc.scopeKey,
        feeCategory: "online_banking_fee",
        openingTreatment: "included_in_opening",
        occurredOn: "2026-11-20",
        amountYuan: "30.00",
        evidenceReference: "历史U盾年费回单",
        evidenceFileId: bfProof,
        idempotencyKey: randomUUID()
      });
      expect(pendingHistFee.status).toBe("pending_review");

      // -----------------------------------------------------------------------
      // PART 2: Real PG16 Ledger, Work-Items, & .xlsx Export Verification
      // -----------------------------------------------------------------------
      const scopeEncoded = encodeURIComponent(compAAcc.scopeKey);
      const acctViewRes = await exchange<{
        canRegisterBankFee: boolean;
        canRegisterBalance: boolean;
        ledgerEntries: Array<{
          businessKind: string;
          projectName: string | null;
          detailPath: string | null;
          includedInOpening?: boolean;
        }>;
      }>("accountant-ledger", "GET", `/fund-accounts/${scopeEncoded}`, 200, actors.accountant.token);
      expect(acctViewRes.body.canRegisterBankFee).toBe(false);
      expect(acctViewRes.body.canRegisterBalance).toBe(false);

      const feeEntries = acctViewRes.body.ledgerEntries.filter((e) => e.businessKind === "bank_fee");
      const feeRevEntries = acctViewRes.body.ledgerEntries.filter((e) => e.businessKind === "bank_fee_reversal");
      // 7 post_opening bank fees (chains 1, 2a, 2b, 2c, 3a, 3b, 4, 5a = 8) + 1 included_in_opening confirmed (5b) = 9
      expect(feeEntries.length).toBeGreaterThanOrEqual(9);
      expect(feeRevEntries.length).toBe(1);
      expect(feeEntries.every((e) => e.projectName === "公司日常 / 财务费用")).toBe(true);
      expect(feeEntries.some((e) => e.detailPath === `/付款管理/${encodeURIComponent(paymentReq.id)}`)).toBe(true);
      expect(feeEntries.some((e) => e.includedInOpening === true)).toBe(true);

      // Finance accountant exports .xlsx with businessKindGroup=bank_fee & includeOpeningIncluded=true
      const exportRes = await exchange(
        "accountant-xlsx",
        "GET",
        `/fund-account-ledger/export.xlsx?scopeKey=${scopeEncoded}&businessKindGroup=bank_fee&includeOpeningIncluded=true`,
        200,
        actors.accountant.token
      );
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(exportRes.rawBuffer! as unknown as ExcelJS.Buffer);
      const sheet = wb.getWorksheet("资金业务明细账")!;
      const kindCol = headerIndex("业务类型");
      const changeCol = headerIndex("本次变动金额（元）");
      const labels: string[] = [];
      for (let r = 2; r <= sheet.rowCount - 4; r += 1) {
        labels.push(String(sheet.getRow(r).getCell(kindCol).value));
      }
      expect(labels).toContain("银行手续费");
      expect(labels).toContain("银行手续费冲销");
      // Period subtotals:
      // Inflow (reversal of ¥18.00) = +18.00
      // Outflow (15 + 12 + 20 + 8 + 10 + 25 + 9 + 18 = 117.00; excludes ¥7.00 included_in_opening!) = -117.00
      // Net = -99.00
      const inflowRow = sheet.rowCount - 3;
      const outflowRow = sheet.rowCount - 2;
      const netRow = sheet.rowCount - 1;
      expect(sheet.getRow(inflowRow).getCell(changeCol).value).toBe(18);
      expect(sheet.getRow(outflowRow).getCell(changeCol).value).toBe(-117);
      expect(sheet.getRow(netRow).getCell(changeCol).value).toBe(-99);

      // Work items: finance_director sees pending bank_fee_registration; finance_accountant sees []
      const dirWorkRes = await exchange<{
        queues: Record<string, Array<{ businessType: string; businessId: string }>>;
      }>(
        "director-work-items",
        "GET",
        "/me/work-items",
        200,
        actors.director.token
      );
      const dirAllItems = Object.values(dirWorkRes.body.queues).flat();
      expect(
        dirAllItems.some(
          (item) => item.businessType === "bank_fee_registration" && item.businessId === pendingHistFee.id
        )
      ).toBe(true);

      const accWorkRes = await exchange<{
        queues: Record<string, Array<{ businessType: string }>>;
      }>(
        "accountant-work-items",
        "GET",
        "/me/work-items",
        200,
        actors.accountant.token
      );
      const accAllItems = Object.values(accWorkRes.body.queues).flat();
      expect(
        accAllItems.some((item) => item.businessType === "bank_fee_registration")
      ).toBe(false);

      // Finally cascade-reverse Chain 5b included_in_opening backfill cleanly
      await offlineBackfills.reverse(actors.director.id, obHist.id, {
        reason: "历史补录作废",
        confirmationPassword: password,
        idempotencyKey: randomUUID()
      });
      const obHistFeeAfterRev = await runtimePrisma.bankFeeRegistration.findUniqueOrThrow({
        where: { id: obHistFee.id }
      });
      expect(obHistFeeAfterRev.status).toBe("reversed");
      expect(obHistFeeAfterRev.reversalRegistrationId).toBeNull();
    } finally {
      await app.close();
      await ownerDb.$disconnect();
    }
  },
  180_000
);
