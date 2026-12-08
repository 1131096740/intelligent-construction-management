import { hash } from "bcryptjs";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { Prisma, PrismaClient } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apiJsonReplacer } from "../api-json-replacer";
import { AppModule } from "../app.module";
import { PrivateFileStorage } from "../file/file.service";
import { loadSignedSettlementPaymentBasis } from "./signed-settlement-payment-capacity";
import { PaymentRefundService } from "./payment-refund.service";
import { createApiValidationPipe } from "../validation/api-validation";

const run = process.env.ISSUE559_CONTRACT_ADVANCE_PG_URL ? it : it.skip;

async function login(baseUrl: string, phone: string, password: string): Promise<string> {
  const response = await fetch(`${baseUrl}/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ phone, password })
  });
  const body = (await response.json()) as {
    accessToken?: string;
    tokens?: { accessToken?: string };
    message?: string;
  };
  const token = body.tokens?.accessToken ?? body.accessToken;
  if (!response.ok || !token) {
    throw new Error(`登录失败 (${response.status}): ${JSON.stringify(body)}`);
  }
  return token;
}

async function apiJson<T>(
  baseUrl: string,
  token: string,
  path: string,
  init: { method?: string; body?: unknown } = {}
): Promise<{ status: number; body: T }> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: init.method ?? "GET",
    headers: {
      authorization: `Bearer ${token}`,
      ...(init.body === undefined ? {} : { "content-type": "application/json" })
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) })
  });
  const text = await response.text();
  const body = (text ? JSON.parse(text) : null) as T;
  return { status: response.status, body };
}

describe("Issue #559: Phase 1 lightweight contract_advance real PG16 full chain", () => {
  run(
    "verifies preview, 30% red warning, approval, execution without premature cost, signed settlement auto-deduction, refund, and unlimited contract",
    async () => {
      const url = new URL(process.env.ISSUE559_CONTRACT_ADVANCE_PG_URL!);
      if (
        process.env.NODE_ENV !== "test" ||
        process.env.DATABASE_URL !== url.href ||
        url.hostname !== "127.0.0.1" ||
        url.pathname !== "/jiangkong_issue559_advance"
      ) {
        throw new Error("Issue #559 验收只允许本机独占临时 PostgreSQL 16 数据库");
      }

      const prisma = new PrismaClient();
      const storageRoot = await mkdtemp(join(tmpdir(), "issue559-advance-"));
      const environment = jest.replaceProperty(process, "env", {
        ...process.env,
        FILE_STORAGE_DRIVER: "local",
        FILE_STORAGE_ROOT: storageRoot,
        SMS_ENABLED: "false",
        APPROVAL_SMS_ENABLED: "false"
      });
      let app: INestApplication | undefined;

      try {
        const password = "Fixture-559-advance-only";
        const passwordHash = await hash(password, 4);
        const applicantId = "u-559-applicant";
        const approverId = "u-559-approver";
        const cashierId = "u-559-cashier";
        const applicantPhone = "13900005591";
        const approverPhone = "13900005592";
        const cashierPhone = "13900005593";

        await prisma.user.createMany({
          data: [
            { id: applicantId, phone: applicantPhone, passwordHash, mustChangePassword: false, name: "虚构合同经办人" },
            { id: approverId, phone: approverPhone, passwordHash, mustChangePassword: false, name: "虚构全链审批人" },
            { id: cashierId, phone: cashierPhone, passwordHash, mustChangePassword: false, name: "虚构财务出纳" }
          ]
        });

        const project = await prisma.project.create({
          data: {
            code: "P-559-ADV",
            name: "虚构先款后货验收项目",
            operatingLedgerEffectiveDate: new Date("2026-01-01T00:00:00.000Z")
          }
        });

        const company = await prisma.companyEntity.create({
          data: { name: "虚构建工有限公司", currentVersionNo: 1, isActive: true }
        });
        const companyVersion = await prisma.companyEntityVersion.create({
          data: {
            companyEntityId: company.id,
            versionNo: 1,
            name: company.name,
            unifiedSocialCreditCode: "91510000TEST559001",
            isActive: true,
            action: "create",
            actorUserId: approverId
          }
        });
        await prisma.projectParticipatingCompany.create({
          data: {
            projectId: project.id,
            companyEntityId: company.id,
            companyEntityVersionId: companyVersion.id,
            companyNameSnapshot: company.name,
            companyCreditCodeSnapshot: "91510000TEST559001",
            effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
            changeReason: "验收初始化",
            addedByUserId: approverId
          }
        });

        // Affiliate assignment & business party version required by OperatingLedgerService
        const affiliateParty = await prisma.businessParty.create({
          data: {
            type: "organization",
            name: "虚构施工总包企业",
            normalizedName: "虚构施工总包企业",
            unifiedSocialCreditCode: "91510000AFF559001",
            status: "active",
            createdByUserId: approverId
          }
        });
        const affiliatePartyVersion = await prisma.businessPartyVersion.create({
          data: {
            businessPartyId: affiliateParty.id,
            versionNo: 1,
            snapshot: { name: affiliateParty.name, unifiedSocialCreditCode: "91510000AFF559001" },
            createdByUserId: approverId
          }
        });
        await prisma.projectAffiliateAssignment.create({
          data: {
            projectId: project.id,
            businessPartyId: affiliateParty.id,
            businessPartyVersionId: affiliatePartyVersion.id,
            affiliateNameSnapshot: affiliateParty.name,
            affiliateCreditCodeSnapshot: "91510000AFF559001",
            effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
            changeReason: "验收初始化",
            assignedByUserId: approverId
          }
        });

        const supplierParty = await prisma.businessParty.create({
          data: {
            type: "organization",
            name: "虚构钢筋供应商",
            normalizedName: "虚构钢筋供应商",
            unifiedSocialCreditCode: "91510000SUP559001",
            status: "active",
            createdByUserId: approverId
          }
        });
        const supplierPartyVersion = await prisma.businessPartyVersion.create({
          data: {
            businessPartyId: supplierParty.id,
            versionNo: 1,
            snapshot: { name: supplierParty.name, unifiedSocialCreditCode: "91510000SUP559001" },
            createdByUserId: approverId
          }
        });

        await prisma.projectMember.createMany({
          data: [
            { projectId: project.id, userId: applicantId, positionKey: "contract_staff" },
            { projectId: project.id, userId: approverId, positionKey: "project_manager" },
            { projectId: project.id, userId: cashierId, positionKey: "finance_staff" }
          ]
        });

        for (const role of [
          "comprehensive_director",
          "material_director",
          "finance_director",
          "contract_director",
          "deputy_general_manager",
          "chairman"
        ]) {
          const position = await prisma.position.upsert({
            where: { key: role },
            create: { key: role, name: role },
            update: {}
          });
          await prisma.userPosition.create({ data: { userId: approverId, positionId: position.id } });
        }
        const financeDirectorPosition = await prisma.position.findUniqueOrThrow({ where: { key: "finance_director" } });
        await prisma.userPosition.create({ data: { userId: cashierId, positionId: financeDirectorPosition.id } });

        // Registered fund account & project receipt for actual execution + refund verification
        const fundAccount = await prisma.registeredFundAccount.create({
          data: {
            scopeKey: `company:${company.id}`,
            kind: "company",
            companyEntityId: company.id
          }
        });
        const openingRegistration = await prisma.fundAccountBalanceRegistration.create({
          data: {
            id: randomUUID(),
            accountId: fundAccount.id,
            version: 1,
            kind: "opening",
            status: "confirmed",
            balanceYuan: new Prisma.Decimal("5000000.0000"),
            asOfDate: "2026-10-01",
            evidenceReference: "OPEN-559-001",
            reconciliationNote: "验收期初余额登记",
            reason: "验收期初余额登记",
            idempotencyKey: `opening-559-${randomUUID()}`,
            payloadFingerprint: "a".repeat(64),
            createdByUserId: cashierId,
            confirmedByUserId: cashierId,
            confirmedAt: new Date("2026-10-01T00:00:00.000Z")
          }
        });
        await prisma.fundAccountSourceBatch.create({
          data: {
            id: randomUUID(),
            registrationId: openingRegistration.id,
            lineNo: 1,
            amountYuan: new Prisma.Decimal("5000000.0000"),
            sourceStatus: "known",
            sourceName: "项目回款期初",
            projectStatus: "project",
            projectId: project.id
          }
        });
        const receiptVoucher = await prisma.fileObject.create({
          data: {
            bucket: "local-test",
            objectKey: `test/receipt-${randomUUID()}.pdf`,
            originalName: "receipt-559.pdf",
            mimeType: "application/pdf",
            sizeBytes: 13,
            contentSha256: "b".repeat(64),
            uploadedByUserId: cashierId
          }
        });
        await prisma.projectReceipt.create({
          data: {
            projectId: project.id,
            sourceType: "general_contractor_payment",
            payerName: "虚构施工总包企业",
            amountCents: 200_000_000n,
            receivedAt: new Date("2026-10-01T00:00:00.000Z"),
            voucherFileId: receiptVoucher.id,
            recordedByUserId: cashierId
          }
        });

        // 1. Effective V2 material_purchase contract (¥1,000,000.00, ZERO PaymentTermsStage rows)
        const contract = await prisma.contract.create({
          data: {
            code: "HT-559-MAT-001",
            projectId: project.id,
            name: "虚构钢筋采购合同",
            counterparty: supplierParty.name,
            contractTypeKey: "material_purchase",
            companyEntityId: company.id,
            companyEntityName: company.name
          }
        });
        const contractVersion = await prisma.contractVersion.create({
          data: {
            contractId: contract.id,
            versionNo: 1,
            changeType: "initial",
            status: "effective",
            numericProtocolVersion: 2,
            amountCents: 100_000_000n,
            amountYuan: new Prisma.Decimal("1000000.0000"),
            amountLimitType: "capped",
            settlementMode: "settlement_required",
            settlementModeSource: "rule",
            settlementModeConfirmedByUserId: approverId,
            settlementModeConfirmedAt: new Date("2026-11-01T00:00:00.000Z"),
            effectiveAt: new Date("2026-11-01T00:00:00.000Z"),
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: company.id,
            companyEntityVersionId: companyVersion.id,
            companyEntityNameSnapshot: company.name,
            companyEntityCreditCodeSnapshot: "91510000TEST559001",
            paymentAgreementText: "合同签章后支付 20% 备料预付款，后续按月结算抵扣",
            draftData: { contractName: contract.name },
            templateSnapshot: {},
            clauseSnapshot: {}
          }
        });
        await prisma.contractPartySnapshot.create({
          data: {
            contractVersionId: contractVersion.id,
            roleKey: "party_b",
            displayOrder: 1,
            businessPartyVersionId: supplierPartyVersion.id,
            snapshot: { name: supplierParty.name }
          }
        });
        await prisma.paymentTermsVersion.create({
          data: {
            contractId: contract.id,
            contractVersionId: contractVersion.id,
            versionNo: 1,
            status: "effective",
            originalText: "合同签章后支付 20% 备料预付款，后续按月结算抵扣"
          }
        });

        // 2. Open-ended unlimited V2 material_purchase contract (null amountYuan, ZERO stages)
        const openContract = await prisma.contract.create({
          data: {
            code: "HT-559-MAT-OPEN",
            projectId: project.id,
            name: "虚构敞口材料框架合同",
            counterparty: supplierParty.name,
            contractTypeKey: "material_purchase",
            companyEntityId: company.id,
            companyEntityName: company.name
          }
        });
        const openVersion = await prisma.contractVersion.create({
          data: {
            contractId: openContract.id,
            versionNo: 1,
            changeType: "initial",
            status: "effective",
            numericProtocolVersion: 2,
            amountCents: 0n,
            amountYuan: null,
            amountLimitType: "unlimited",
            settlementMode: "settlement_required",
            settlementModeSource: "rule",
            settlementModeConfirmedByUserId: approverId,
            settlementModeConfirmedAt: new Date("2026-11-01T00:00:00.000Z"),
            effectiveAt: new Date("2026-11-01T00:00:00.000Z"),
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: company.id,
            companyEntityVersionId: companyVersion.id,
            companyEntityNameSnapshot: company.name,
            companyEntityCreditCodeSnapshot: "91510000TEST559001",
            paymentAgreementText: "按批次需求预付备料款，按实结算抵扣",
            draftData: { contractName: openContract.name },
            templateSnapshot: {},
            clauseSnapshot: {}
          }
        });
        await prisma.paymentTermsVersion.create({
          data: {
            contractId: openContract.id,
            contractVersionId: openVersion.id,
            versionNo: 1,
            status: "effective",
            originalText: "按批次需求预付备料款，按实结算抵扣"
          }
        });

        const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
        app = moduleRef.createNestApplication({ logger: false });
        app.useGlobalPipes(createApiValidationPipe());
        app.getHttpAdapter().getInstance().set("json replacer", apiJsonReplacer);
        await app.init();
        await app.listen(0, "127.0.0.1");
        const baseUrl = await app.getUrl();

        const storage = app.get(PrivateFileStorage);
        const png = Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAen63NgAAAAASUVORK5CYII=",
          "base64"
        );
        const signatureDigest = createHash("sha256").update(png).digest("hex");
        const signatureFile = await prisma.fileObject.create({
          data: {
            bucket: storage.bucketName(),
            objectKey: "issue559-approver-signature.png",
            originalName: "虚构审批人签名.png",
            mimeType: "image/png",
            sizeBytes: png.length,
            uploadedByUserId: approverId,
            contentSha256: signatureDigest
          }
        });
        await storage.write(signatureFile.objectKey, png);
        await prisma.handwrittenSignatureVersion.create({
          data: {
            userId: approverId,
            fileId: signatureFile.id,
            contentSha256: signatureDigest,
            source: "canvas"
          }
        });

        const applicantToken = await login(baseUrl, applicantPhone, password);
        const approverToken = await login(baseUrl, approverPhone, password);
        const cashierToken = await login(baseUrl, cashierPhone, password);

        // Step A: Preview contract_advance on V2 stage-less contract
        const preview1 = await apiJson<{
          paymentMode: string;
          paymentAgreementText: string;
          advanceSummary: {
            unlimitedTotal: boolean;
            contractAmountCents: string;
            contractRemainingCents: string;
            warningThresholdAmountCents: string;
            currentWarning: { exceedsThreshold: boolean };
          };
        }>(
          baseUrl,
          applicantToken,
          `/payments/contract-application?contractVersionId=${encodeURIComponent(contractVersion.id)}&sourceType=contract_advance`
        );
        expect(preview1.status).toBe(200);
        expect(preview1.body.paymentMode).toBe("contract_advance");
        expect(preview1.body.paymentAgreementText).toContain("20%");
        expect(preview1.body.advanceSummary).toMatchObject({
          unlimitedTotal: false,
          contractAmountCents: "100000000",
          contractRemainingCents: "100000000",
          warningThresholdAmountCents: "30000000"
        });
        expect(preview1.body.advanceSummary.currentWarning.exceedsThreshold).toBe(false);

        // Step B: Missing matter/explanation and exceeding contract total both rejected
        const missingMatter = await apiJson<{ message: string }>(baseUrl, applicantToken, "/payments", {
          method: "POST",
          body: {
            sourceType: "contract_advance",
            contractVersionId: contractVersion.id,
            code: "FK-559-MISSING",
            requestedAmountCents: "10000000"
          }
        });
        expect(missingMatter.status).toBe(400);
        expect(missingMatter.body.message).toContain("付款事项和金额计算说明");

        const overTotal = await apiJson<{ message: string }>(baseUrl, applicantToken, "/payments", {
          method: "POST",
          body: {
            sourceType: "contract_advance",
            contractVersionId: contractVersion.id,
            code: "FK-559-OVER",
            requestedAmountCents: "100000001",
            paymentMatter: "超总额预付测试",
            amountCalculationExplanation: "超出有效合同总额"
          }
        });
        expect(overTotal.status).toBe(400);
        expect(overTotal.body.message).toContain("合同预付款超过有效合同可申请总额");

        // Helper to approve all nodes of a payment request until approved_pending_payment
        const approveAllNodes = async (paymentId: string) => {
          for (let step = 0; step < 10; step += 1) {
            const current = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: paymentId } });
            if (current.status === "approved_pending_payment") return;
            const round = await prisma.approvalInstance.findFirstOrThrow({
              where: { businessType: "payment_request", businessId: paymentId, status: "in_progress" },
              orderBy: { createdAt: "desc" }
            });
            const review = await apiJson<{ status: string; message?: string }>(
              baseUrl,
              approverToken,
              `/payments/${encodeURIComponent(paymentId)}/approval`,
              {
                method: "POST",
                body: {
                  decision: "approve",
                  comment: "同意预付款",
                  expectedPaymentUpdatedAt: current.updatedAt.toISOString(),
                  expectedApprovalInstanceId: round.id,
                  expectedNodeIndex: round.currentNodeIndex,
                  expectedApprovalUpdatedAt: round.updatedAt.toISOString()
                }
              }
            );
            if (review.status !== 201) {
              throw new Error(`审批第 ${step + 1} 步失败 (${review.status}): ${JSON.stringify(review.body)}`);
            }
          }
          const finalRow = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: paymentId } });
          expect(finalRow.status).toBe("approved_pending_payment");
        };

        // Helper to execute payment directly via recordExecution
        const executePayment = async (paymentId: string, amountCents: string, paidAt: string) => {
          const paymentRow = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: paymentId } });
          const voucherPdf = Buffer.from(`%PDF-1.4\n%559-${paymentId}\n`);
          const voucherDigest = createHash("sha256").update(voucherPdf).digest("hex");
          const objectKey = `test/voucher-${randomUUID()}.pdf`;
          await storage.write(objectKey, voucherPdf);
          const voucher = await prisma.fileObject.create({
            data: {
              bucket: storage.bucketName(),
              objectKey,
              originalName: "bank-voucher.pdf",
              mimeType: "application/pdf",
              sizeBytes: voucherPdf.length,
              contentSha256: voucherDigest,
              uploadedByUserId: cashierId
            }
          });
          const bankRef = `BANK-OBS-559-${randomUUID()}`;
          const sourceId = randomUUID();
          await prisma.verifiedBankTransactionObservation.create({
            data: {
              reference: bankRef,
              payerVerificationId: randomUUID(),
              payerVerificationReference: `PV-559-${sourceId}`,
              holderCompanyEntityId: company.id,
              holderNameSnapshot: company.name,
              holderCreditCodeSnapshot: "91510000TEST559001",
              verificationReference: `VR-559-${sourceId}`,
              verifiedByUserId: approverId,
              verifiedAt: new Date(`${paidAt}T00:00:00.000Z`),
              verificationEvidenceFileId: receiptVoucher.id,
              verificationEvidenceContentSha256: "b".repeat(64),
              verificationSourceType: "bank_account_legal_holder",
              verificationSourceRecordId: sourceId,
              verificationIssuedByDatabaseRole: "jg_payment_execution_payer_issuer",
              transactionSourceType: "bank_statement_import",
              transactionSourceId: sourceId,
              transactionSourceIdentity: `bank_statement_import:${sourceId}`,
              transactionEvidenceFileId: receiptVoucher.id,
              transactionEvidenceContentSha256: "b".repeat(64),
              transactionExecutedByUserId: cashierId,
              amountCents: BigInt(amountCents),
              direction: "outflow",
              occurredAt: new Date(`${paidAt}T08:00:00.000Z`),
              payloadFingerprint: "c".repeat(64),
              createdByUserId: approverId,
              auditAction: "bank.observation.create",
              auditRequestId: randomUUID(),
              createdTransactionId: 1n,
              createdBackendPid: 1
            }
          });
          const exec = await apiJson<{ id: string }>(
            baseUrl,
            cashierToken,
            `/payments/${encodeURIComponent(paymentId)}/executions`,
            {
              method: "POST",
              body: {
                idempotencyKey: randomUUID(),
                amountCents,
                paidAt,
                voucherFileId: voucher.id,
                bankReceiptReference: bankRef,
                confirmationPassword: password,
                expectedPaymentUpdatedAt: paymentRow.updatedAt.toISOString()
              }
            }
          );
          if (exec.status !== 201) {
            throw new Error(`实付登记失败 (${exec.status}): ${JSON.stringify(exec.body)}`);
          }
          return exec.body.id;
        };

        // Step C: Advance #1 = ¥200,000.00 (20% -> below 30% threshold)
        const adv1Create = await apiJson<{ id: string; code: string }>(baseUrl, applicantToken, "/payments", {
          method: "POST",
          body: {
            sourceType: "contract_advance",
            contractVersionId: contractVersion.id,
            code: "FK-559-ADV-1",
            requestedAmountCents: "20000000",
            paymentMatter: "首批钢筋备料预付款",
            amountCalculationExplanation: "合同 100 万 × 20% = 20 万"
          }
        });
        expect(adv1Create.status).toBe(201);

        const adv1Detail = await apiJson<{
          meta: Array<{ label: string; value: string; tone?: string }>;
          advanceWarning: { exceedsThreshold: boolean; cumulativePercentText: string };
        }>(baseUrl, applicantToken, `/payments/${encodeURIComponent(adv1Create.body.code)}`);
        expect(adv1Detail.status).toBe(200);
        expect(adv1Detail.body.advanceWarning.exceedsThreshold).toBe(false);
        expect(adv1Detail.body.advanceWarning.cumulativePercentText).toBe("20.00%");
        expect(adv1Detail.body.meta.some((item) => item.label === "预付预警")).toBe(false);

        await approveAllNodes(adv1Create.body.id);
        await executePayment(adv1Create.body.id, "20000000", "2026-11-05");

        // Verify Operating Ledger: cash outflow recorded, ZERO confirmed_cost!
        const costImpactsAfterAdv1 = await prisma.operatingImpactEntry.count({
          where: {
            projectId: project.id,
            impactKind: "confirmed_cost"
          }
        });
        expect(costImpactsAfterAdv1).toBe(0);

        // Step D: Advance #2 = ¥150,000.00 -> cumulative ¥350,000.00 (35% > 30% red warning!)
        const adv2Create = await apiJson<{ id: string; code: string }>(baseUrl, applicantToken, "/payments", {
          method: "POST",
          body: {
            sourceType: "contract_advance",
            contractVersionId: contractVersion.id,
            code: "FK-559-ADV-2",
            requestedAmountCents: "15000000",
            paymentMatter: "第二批钢筋紧急备料预付款",
            amountCalculationExplanation: "累计预付 35 万（占合同 35%），经特批加速备料"
          }
        });
        expect(adv2Create.status).toBe(201);

        const adv2Detail = await apiJson<{
          meta: Array<{ label: string; value: string; tone?: string }>;
          advanceWarning: { exceedsThreshold: boolean; cumulativePercentText: string; label: string };
        }>(baseUrl, approverToken, `/payments/${encodeURIComponent(adv2Create.body.code)}`);
        expect(adv2Detail.status).toBe(200);
        expect(adv2Detail.body.advanceWarning.exceedsThreshold).toBe(true);
        expect(adv2Detail.body.advanceWarning.cumulativePercentText).toBe("35.00%");
        expect(adv2Detail.body.meta).toContainEqual({
          label: "预付预警",
          value: "预付超 30% 重点关注",
          tone: "danger"
        });

        await approveAllNodes(adv2Create.body.id);

        // Verify approval documents list carries the >30% red warning summary entry
        const approvalList = await apiJson<{
          items: Array<{
            businessId: string;
            summary?: { details?: Array<{ label: string; value: string }> };
          }>;
        }>(baseUrl, approverToken, "/approval-forms");
        expect(approvalList.status).toBe(200);
        const adv2Doc = approvalList.body.items.find((item) => item.businessId === adv2Create.body.id);
        expect(adv2Doc?.summary?.details).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ label: "预付预警", value: expect.stringContaining("35.00%") })
          ])
        );

        const adv2ExecutionId = await executePayment(adv2Create.body.id, "15000000", "2026-11-10");

        // Still ZERO confirmed_cost after paying ¥350,000 advance!
        const costImpactsAfterAdv2 = await prisma.operatingImpactEntry.count({
          where: { projectId: project.id, impactKind: "confirmed_cost" }
        });
        expect(costImpactsAfterAdv2).toBe(0);

        // Step E: Signed settlement #1 = ¥300,000 -> auto-deducts ¥350,000 advance!
        // Unsettled advance = ¥50,000; abnormal overpay = ¥0; remaining payable = ¥0.
        await prisma.signedContractSettlement.create({
          data: {
            projectId: project.id,
            contractKind: "downstream",
            contractId: contract.id,
            ownerUserId: applicantId,
            number: "QJ-559-01",
            amountYuan: new Prisma.Decimal("300000.0000"),
            state: "confirmed",
            confirmationNo: 1n,
            reviewedByUserId: approverId,
            reviewedAt: new Date("2026-11-20T00:00:00.000Z")
          }
        });
        const basisAfterSet1 = await loadSignedSettlementPaymentBasis(prisma, contract.id);
        expect(basisAfterSet1.confirmedCents).toBe(30_000_000n);
        expect(basisAfterSet1.advancePaidCents).toBe(35_000_000n);
        expect(basisAfterSet1.unsettledAdvanceCents).toBe(5_000_000n);
        expect(basisAfterSet1.abnormalOverpayCents).toBe(0n);
        expect(basisAfterSet1.remainingCents).toBe(0n);

        // Signed settlement #2 = +¥200,000 (cumulative ¥500,000) -> remaining = 500k - 350k = ¥150,000!
        await prisma.signedContractSettlement.create({
          data: {
            projectId: project.id,
            contractKind: "downstream",
            contractId: contract.id,
            ownerUserId: applicantId,
            number: "QJ-559-02",
            amountYuan: new Prisma.Decimal("200000.0000"),
            state: "confirmed",
            confirmationNo: 2n,
            reviewedByUserId: approverId,
            reviewedAt: new Date("2026-11-25T00:00:00.000Z")
          }
        });
        const basisAfterSet2 = await loadSignedSettlementPaymentBasis(prisma, contract.id);
        expect(basisAfterSet2.confirmedCents).toBe(50_000_000n);
        expect(basisAfterSet2.unsettledAdvanceCents).toBe(0n);
        expect(basisAfterSet2.remainingCents).toBe(15_000_000n);

        // Step F: Refund ¥50,000 on Advance #2 -> net paid drops to ¥300,000 while ¥50,000 remains open
        // until the unused remainder is withdrawn, which releases full ¥200,000 remaining capacity!
        const refundService = app.get(PaymentRefundService);
        await refundService.recordRefund(adv2Create.body.id, adv2ExecutionId, cashierId, {
          amountCents: "5000000",
          receivedAt: "2026-11-26",
          reason: "供应商部分退回多付备料预付款",
          accountId: fundAccount.id,
          idempotencyKey: randomUUID()
        });
        const basisAfterRefund = await loadSignedSettlementPaymentBasis(prisma, contract.id);
        expect(basisAfterRefund.advancePaidCents).toBe(30_000_000n);
        expect(basisAfterRefund.outstandingCents).toBe(5_000_000n);
        expect(basisAfterRefund.remainingCents).toBe(15_000_000n);

        const adv2AfterRefundDetail = await apiJson<{
          remainderWithdrawalContext?: { expectedUpdatedAt: string; remainingAmountCents: string };
          availableActionKeys: string[];
        }>(baseUrl, approverToken, `/payments/${encodeURIComponent(adv2Create.body.code)}`);
        if (adv2AfterRefundDetail.status !== 200) {
          throw new Error(`退款后详情失败 (${adv2AfterRefundDetail.status}): ${JSON.stringify(adv2AfterRefundDetail.body)}`);
        }
        expect(adv2AfterRefundDetail.body.remainderWithdrawalContext?.remainingAmountCents).toBe("5000000");
        expect(adv2AfterRefundDetail.body.availableActionKeys).toContain("withdraw_remainder");

        const withdrawRes = await apiJson<{ origin: { remainingWithdrawnCents: string } }>(
          baseUrl,
          approverToken,
          `/payments/${encodeURIComponent(adv2Create.body.id)}/remainder-withdrawal`,
          {
            method: "POST",
            body: {
              expectedUpdatedAt: adv2AfterRefundDetail.body.remainderWithdrawalContext!.expectedUpdatedAt,
              requestedAmountCents: "0",
              reason: "供应商已退回 5 万元预付款，剩余待付额不再支付"
            }
          }
        );
        expect(withdrawRes.status).toBe(201);
        expect(withdrawRes.body.origin.remainingWithdrawnCents).toBe("5000000");
        const basisAfterWithdraw = await loadSignedSettlementPaymentBasis(prisma, contract.id);
        expect(basisAfterWithdraw.advancePaidCents).toBe(30_000_000n);
        expect(basisAfterWithdraw.outstandingCents).toBe(0n);
        expect(basisAfterWithdraw.remainingCents).toBe(20_000_000n);

        // Step G: Unlimited open-ended V2 contract succeeds without total ceiling
        const openPreview = await apiJson<{
          advanceSummary: { unlimitedTotal: boolean; currentWarning: { severity: string } };
        }>(
          baseUrl,
          applicantToken,
          `/payments/contract-application?contractVersionId=${encodeURIComponent(openVersion.id)}&sourceType=contract_advance`
        );
        expect(openPreview.status).toBe(200);
        expect(openPreview.body.advanceSummary.unlimitedTotal).toBe(true);
        expect(openPreview.body.advanceSummary.currentWarning.severity).toBe("info");

        const openAdvance = await apiJson<{ code: string }>(baseUrl, applicantToken, "/payments", {
          method: "POST",
          body: {
            sourceType: "contract_advance",
            contractVersionId: openVersion.id,
            code: "FK-559-OPEN-1",
            requestedAmountCents: "60000000",
            paymentMatter: "敞口框架合同备料预付款",
            amountCalculationExplanation: "按首批发货清单估价预付 60 万元"
          }
        });
        expect(openAdvance.status).toBe(201);

        // Step H: Return to applicant & revise lightweight contract_advance
        const adv3Create = await apiJson<{ id: string; code: string }>(baseUrl, applicantToken, "/payments", {
          method: "POST",
          body: {
            sourceType: "contract_advance",
            contractVersionId: contractVersion.id,
            code: "FK-559-ADV-3",
            requestedAmountCents: "25000000",
            paymentMatter: "第三批备料预付款初稿",
            amountCalculationExplanation: "拟预付 25 万元"
          }
        });
        expect(adv3Create.status).toBe(201);
        const adv3Row = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: adv3Create.body.id } });
        const adv3Round = await prisma.approvalInstance.findFirstOrThrow({
          where: { businessType: "payment_request", businessId: adv3Row.id, status: "in_progress" },
          orderBy: { createdAt: "desc" }
        });
        const returnRes = await apiJson<{ status: string }>(
          baseUrl,
          approverToken,
          `/payments/${encodeURIComponent(adv3Row.id)}/approval`,
          {
            method: "POST",
            body: {
              decision: "return_to_applicant",
              comment: "请核减本次预付款并补充说明",
              expectedPaymentUpdatedAt: adv3Row.updatedAt.toISOString(),
              expectedApprovalInstanceId: adv3Round.id,
              expectedNodeIndex: adv3Round.currentNodeIndex,
              expectedApprovalUpdatedAt: adv3Round.updatedAt.toISOString()
            }
          }
        );
        expect(returnRes.status).toBe(201);
        const adv3Returned = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: adv3Row.id } });
        const reviseRes = await apiJson<{ requestedAmountCents: string }>(
          baseUrl,
          applicantToken,
          `/payments/${encodeURIComponent(adv3Row.id)}/revision-submission`,
          {
            method: "POST",
            body: {
              expectedUpdatedAt: adv3Returned.updatedAt.toISOString(),
              requestedAmountCents: "20000000",
              paymentMatter: "第三批备料预付款修订版",
              amountCalculationExplanation: "按审批意见核减为 20 万元"
            }
          }
        );
        expect(reviseRes.status).toBe(201);
        expect(reviseRes.body.requestedAmountCents).toBe("20000000");

        // Step I: Negative ContractSignedChange shrinks effective contract total to ¥450,000 ->
        // already net-paid ¥300,000 + in-flight adv3 ¥200,000 = ¥500,000 > ¥450,000 ->
        // final approval of adv3 must be rejected!
        const changeFile = await prisma.fileObject.create({
          data: {
            bucket: storage.bucketName(),
            objectKey: `test/change-${randomUUID()}.pdf`,
            originalName: "signed-change-559.pdf",
            mimeType: "application/pdf",
            sizeBytes: 13,
            contentSha256: "d".repeat(64),
            uploadedByUserId: applicantId
          }
        });
        const formalFile = await prisma.contractFormalFile.create({
          data: {
            contractVersionId: contractVersion.id,
            purpose: "signed_change_appendix",
            fileId: changeFile.id,
            contentSha256: "d".repeat(64),
            pageCount: 1,
            sourceRevision: 1,
            status: "confirmed",
            uploadedByUserId: applicantId,
            declarationSnapshot: {},
            declaredByUserId: applicantId,
            declaredAt: new Date("2026-11-27T00:00:00.000Z"),
            confirmedByUserId: approverId,
            confirmedAt: new Date("2026-11-27T00:00:00.000Z")
          }
        });
        await prisma.contractSignedChange.create({
          data: {
            contractId: contract.id,
            baseVersionId: contractVersion.id,
            appendixFormalFileId: formalFile.id,
            sequenceNo: 1,
            status: "approved",
            summary: "核减采购量补充协议",
            paymentAgreementText: "核减后总价 45 万元，按实际收货结算",
            amountDeltaYuan: new Prisma.Decimal("-550000.0000"),
            precedingAmountYuan: new Prisma.Decimal("1000000.0000"),
            effectiveAmountYuan: new Prisma.Decimal("450000.0000"),
            submittedByUserId: applicantId,
            reviewedByUserId: approverId,
            reviewedAt: new Date("2026-11-27T00:00:00.000Z")
          }
        });
        let finalRejectionMessage = "";
        for (let step = 0; step < 10; step += 1) {
          const current = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: adv3Row.id } });
          const round = await prisma.approvalInstance.findFirstOrThrow({
            where: { businessType: "payment_request", businessId: adv3Row.id, status: "in_progress" },
            orderBy: { createdAt: "desc" }
          });
          const review = await apiJson<{ message?: string }>(
            baseUrl,
            approverToken,
            `/payments/${encodeURIComponent(adv3Row.id)}/approval`,
            {
              method: "POST",
              body: {
                decision: "approve",
                comment: "尝试核准",
                expectedPaymentUpdatedAt: current.updatedAt.toISOString(),
                expectedApprovalInstanceId: round.id,
                expectedNodeIndex: round.currentNodeIndex,
                expectedApprovalUpdatedAt: round.updatedAt.toISOString()
              }
            }
          );
          if (review.status !== 201) {
            expect(review.status).toBe(400);
            finalRejectionMessage = review.body.message ?? "";
            break;
          }
        }
        expect(finalRejectionMessage).toContain("合同预付款超过有效合同可批准总额，当前最多可批准 150,000.00 元");
      } finally {
        await app?.close();
        environment.restore();
        await prisma.$disconnect();
        await rm(storageRoot, { recursive: true, force: true });
      }
    },
    120_000
  );
});
