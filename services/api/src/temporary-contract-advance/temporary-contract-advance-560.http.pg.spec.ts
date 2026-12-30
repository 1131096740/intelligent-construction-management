import { hash } from "bcryptjs";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { Prisma, PrismaClient } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  chinaDateOnly,
  type TemporaryContractAdvanceDetailReadModel,
  type TemporaryContractAdvanceListResponseReadModel
} from "@jiangkong/shared-domain";
import { apiJsonReplacer } from "../api-json-replacer";

const FUTURE_SIGN_DATE = chinaDateOnly(new Date(Date.now() + 15 * 86_400_000));
import { AppModule } from "../app.module";
import { PrivateFileStorage } from "../file/file.service";
import { loadSignedSettlementPaymentBasis } from "../payment/signed-settlement-payment-capacity";
import { createApiValidationPipe } from "../validation/api-validation";

const run = process.env.ISSUE560_TEMP_ADVANCE_PG_URL ? it : it.skip;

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
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}
): Promise<{ status: number; body: T }> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: init.method ?? "GET",
    headers: {
      authorization: `Bearer ${token}`,
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      ...(init.headers ?? {})
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) })
  });
  const text = await response.text();
  const body = (text ? JSON.parse(text) : null) as T;
  return { status: response.status, body };
}

async function uploadMultipartFile(
  baseUrl: string,
  token: string,
  path: string,
  fileName: string,
  content: string,
  extraFields: Record<string, string> = {}
): Promise<{ status: number; body: { id?: string; message?: string } }> {
  const form = new FormData();
  for (const [k, v] of Object.entries(extraFields)) {
    form.append(k, v);
  }
  const normalizedContent =
    content.startsWith("%PDF-") && !content.includes("%%EOF")
      ? `%PDF-1.4\n% ${content.replace(/[\r\n]+/gu, " ")}\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\nxref\n0 3\n0000000000 65535 f \n0000000010 00000 n \n0000000060 00000 n \ntrailer\n<< /Size 3 /Root 1 0 R >>\nstartxref\n110\n%%EOF\n`
      : content;
  form.append("file", new Blob([normalizedContent], { type: "application/pdf" }), fileName);
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: form
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : {}) as { id?: string; message?: string } };
}

describe("Issue #560: Phase 2 TemporaryContractAdvance real PG16 366-migration full chain", () => {
  run(
    "verifies 4-node serial approval, disbursement without cost, overdue same-project-only blocking, 3 closure exits (contract bind + refund + expense conversion), and Phase 1 withdrawRemainder",
    async () => {
      const runtimeUrl = new URL(process.env.ISSUE560_TEMP_ADVANCE_PG_URL!);
      const ownerUrl = new URL(process.env.ISSUE560_TEMP_ADVANCE_OWNER_PG_URL!);
      if (
        process.env.NODE_ENV !== "test" ||
        process.env.DATABASE_URL !== runtimeUrl.href ||
        runtimeUrl.hostname !== "127.0.0.1" ||
        runtimeUrl.pathname !== "/jiangkong_issue560_temp_advance"
      ) {
        throw new Error("Issue #560 验收只允许本机独占临时 PostgreSQL 16 数据库");
      }

      const ownerPrisma = new PrismaClient({ datasources: { db: { url: ownerUrl.href } } });
      const runtimePrisma = new PrismaClient({ datasources: { db: { url: runtimeUrl.href } } });
      const storageRoot = await mkdtemp(join(tmpdir(), "issue560-temp-advance-"));
      const environment = jest.replaceProperty(process, "env", {
        ...process.env,
        FILE_STORAGE_DRIVER: "local",
        FILE_STORAGE_ROOT: storageRoot,
        SMS_ENABLED: "false",
        APPROVAL_SMS_ENABLED: "false"
      });
      let app: INestApplication | undefined;

      try {
        const password = "Fixture-560-temp-advance";
        const passwordHash = await hash(password, 4);

        const applicantId = "u-560-applicant";
        const pmId = "u-560-pm";
        const contractDirId = "u-560-contract-dir";
        const financeDirId = "u-560-finance-dir";
        const chairmanId = "u-560-chairman";
        const cashierId = "u-560-cashier";

        await ownerPrisma.user.createMany({
          data: [
            { id: applicantId, phone: "13900005601", passwordHash, mustChangePassword: false, name: "虚构经办人" },
            { id: pmId, phone: "13900005602", passwordHash, mustChangePassword: false, name: "虚构项目经理" },
            { id: contractDirId, phone: "13900005603", passwordHash, mustChangePassword: false, name: "虚构合同主管" },
            { id: financeDirId, phone: "13900005604", passwordHash, mustChangePassword: false, name: "虚构财务主管" },
            { id: chairmanId, phone: "13900005605", passwordHash, mustChangePassword: false, name: "虚构董事长" },
            { id: cashierId, phone: "13900005606", passwordHash, mustChangePassword: false, name: "虚构财务出纳" }
          ]
        });

        const project1 = await ownerPrisma.project.create({
          data: {
            code: "P-560-A",
            name: "虚构待补合同主项目A"
          }
        });
        const project2 = await ownerPrisma.project.create({
          data: {
            code: "P-560-B",
            name: "虚构独立对比项目B"
          }
        });

        const company = await ownerPrisma.companyEntity.create({
          data: { name: "虚构建工主公司", currentVersionNo: 1, isActive: true }
        });
        const companyVersion = await ownerPrisma.companyEntityVersion.create({
          data: {
            companyEntityId: company.id,
            versionNo: 1,
            name: company.name,
            unifiedSocialCreditCode: "91520100TEST560001",
            isActive: true,
            action: "create",
            actorUserId: chairmanId
          }
        });

        const affiliateParty = await ownerPrisma.businessParty.create({
          data: {
            type: "organization",
            name: "虚构总包施工企业",
            normalizedName: "虚构总包施工企业",
            unifiedSocialCreditCode: "91520100AFF560001",
            status: "active",
            createdByUserId: chairmanId
          }
        });
        const affiliatePartyVersion = await ownerPrisma.businessPartyVersion.create({
          data: {
            businessPartyId: affiliateParty.id,
            versionNo: 1,
            snapshot: { name: affiliateParty.name, unifiedSocialCreditCode: "91520100AFF560001" },
            createdByUserId: chairmanId
          }
        });

        const supplierParty = await ownerPrisma.businessParty.create({
          data: {
            type: "organization",
            name: "贵州恒兴(建材)有限公司",
            normalizedName: "贵州恒兴(建材)有限公司",
            unifiedSocialCreditCode: "91520100SUP560001",
            status: "active",
            createdByUserId: chairmanId
          }
        });
        const supplierPartyVersion = await ownerPrisma.businessPartyVersion.create({
          data: {
            businessPartyId: supplierParty.id,
            versionNo: 1,
            snapshot: { name: supplierParty.name, unifiedSocialCreditCode: "91520100SUP560001" },
            createdByUserId: chairmanId
          }
        });

        for (const project of [project1, project2]) {
          await ownerPrisma.projectParticipatingCompany.create({
            data: {
              projectId: project.id,
              companyEntityId: company.id,
              companyEntityVersionId: companyVersion.id,
              companyNameSnapshot: company.name,
              companyCreditCodeSnapshot: "91520100TEST560001",
              effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
              changeReason: "验收初始化",
              addedByUserId: chairmanId
            }
          });
          await ownerPrisma.projectAffiliateAssignment.create({
            data: {
              projectId: project.id,
              businessPartyId: affiliateParty.id,
              businessPartyVersionId: affiliatePartyVersion.id,
              affiliateNameSnapshot: affiliateParty.name,
              affiliateCreditCodeSnapshot: "91520100AFF560001",
              effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
              changeReason: "验收初始化",
              assignedByUserId: chairmanId
            }
          });
          await ownerPrisma.project.update({
            where: { id: project.id },
            data: { operatingLedgerEffectiveDate: new Date("2026-01-01T00:00:00.000Z") }
          });
          await ownerPrisma.projectMember.createMany({
            data: [
              { projectId: project.id, userId: applicantId, positionKey: "contract_staff" },
              { projectId: project.id, userId: pmId, positionKey: "project_manager" },
              { projectId: project.id, userId: cashierId, positionKey: "finance_staff" }
            ]
          });
        }

        const primaryFundAccount = await ownerPrisma.registeredFundAccount.create({
          data: {
            scopeKey: `company:${company.id}`,
            kind: "company",
            companyEntityId: company.id
          }
        });
        const primaryOpeningReg = await ownerPrisma.fundAccountBalanceRegistration.create({
          data: {
            id: randomUUID(),
            accountId: primaryFundAccount.id,
            version: 1,
            kind: "opening",
            status: "confirmed",
            balanceYuan: new Prisma.Decimal("2000000.0000"),
            asOfDate: "2026-10-01",
            evidenceReference: "OPEN-560-PRIMARY-001",
            reconciliationNote: "验收主公司期初余额登记",
            reason: "验收主公司期初余额登记",
            idempotencyKey: `opening-560-primary-${randomUUID()}`,
            payloadFingerprint: "a".repeat(64),
            createdByUserId: cashierId,
            confirmedByUserId: cashierId,
            confirmedAt: new Date("2026-10-01T00:00:00.000Z")
          }
        });
        await ownerPrisma.fundAccountSourceBatch.create({
          data: {
            id: randomUUID(),
            registrationId: primaryOpeningReg.id,
            lineNo: 1,
            amountYuan: new Prisma.Decimal("2000000.0000"),
            sourceStatus: "known",
            sourceName: "公司统筹资金期初",
            projectStatus: "pending"
          }
        });

        const roleBindings: Array<[string, string]> = [
          [cashierId, "finance_staff"],
          [contractDirId, "contract_director"],
          [contractDirId, "comprehensive_director"],
          [financeDirId, "finance_director"],
          [chairmanId, "chairman"]
        ];
        for (const [userId, key] of roleBindings) {
          const position = await ownerPrisma.position.upsert({
            where: { key },
            create: { key, name: key },
            update: {}
          });
          await ownerPrisma.userPosition.create({ data: { userId, positionId: position.id } });
        }

        // Seed effective V2 contract on Project 1 (¥300,000.00 total -> 30% warning threshold = ¥90,000.00)
        const contract = await ownerPrisma.contract.create({
          data: {
            code: "HT-560-MAT-001",
            projectId: project1.id,
            name: "虚构补签正式钢材合同",
            counterparty: supplierParty.name,
            contractTypeKey: "material_purchase",
            companyEntityId: company.id,
            companyEntityName: company.name
          }
        });
        const contractVersion = await ownerPrisma.contractVersion.create({
          data: {
            contractId: contract.id,
            versionNo: 1,
            changeType: "original",
            status: "effective",
            numericProtocolVersion: 2,
            amountCents: 30_000_000n,
            amountYuan: new Prisma.Decimal("300000.0000"),
            amountLimitType: "capped",
            settlementMode: "settlement_required",
            settlementModeSource: "rule",
            settlementModeConfirmedByUserId: contractDirId,
            settlementModeConfirmedAt: new Date("2026-11-01T00:00:00.000Z"),
            effectiveAt: new Date("2026-11-01T00:00:00.000Z"),
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: company.id,
            companyEntityVersionId: companyVersion.id,
            companyEntityNameSnapshot: company.name,
            companyEntityCreditCodeSnapshot: "91520100TEST560001",
            paymentAgreementText: "按月结算抵扣预付款",
            draftData: { contractName: contract.name },
            templateSnapshot: {},
            clauseSnapshot: {}
          }
        });
        await ownerPrisma.contractPartySnapshot.create({
          data: {
            contractVersionId: contractVersion.id,
            roleKey: "party_b",
            displayOrder: 1,
            businessPartyVersionId: supplierPartyVersion.id,
            snapshot: { name: supplierParty.name }
          }
        });
        const paymentTermsVersion = await ownerPrisma.paymentTermsVersion.create({
          data: {
            contractId: contract.id,
            contractVersionId: contractVersion.id,
            versionNo: 1,
            status: "effective",
            originalText: "按月结算抵扣预付款"
          }
        });

        // Boot NestJS app running strictly under restricted jiangkong_runtime role
        const testingModule = await Test.createTestingModule({ imports: [AppModule] }).compile();
        app = testingModule.createNestApplication();
        app.useGlobalPipes(createApiValidationPipe());
        const httpAdapter = app.getHttpAdapter().getInstance() as {
          set?: (key: string, value: unknown) => void;
        };
        httpAdapter.set?.("json replacer", apiJsonReplacer);
        await app.listen(0, "127.0.0.1");
        const baseUrl = await app.getUrl();

        // Seed active handwritten signatures for all 4 approval roles
        const storage = app.get(PrivateFileStorage);
        const png = Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAen63NgAAAAASUVORK5CYII=",
          "base64"
        );
        const signatureDigest = createHash("sha256").update(png).digest("hex");
        for (const signerId of [pmId, contractDirId, financeDirId, chairmanId]) {
          const objectKey = `issue560-sig-${signerId}.png`;
          await storage.write(objectKey, png);
          const sigFile = await ownerPrisma.fileObject.create({
            data: {
              bucket: storage.bucketName(),
              objectKey,
              originalName: `${signerId}-sig.png`,
              mimeType: "image/png",
              sizeBytes: png.length,
              uploadedByUserId: signerId,
              contentSha256: signatureDigest
            }
          });
          await ownerPrisma.handwrittenSignatureVersion.create({
            data: {
              userId: signerId,
              fileId: sigFile.id,
              contentSha256: signatureDigest,
              source: "canvas"
            }
          });
        }

        const applicantToken = await login(baseUrl, "13900005601", password);
        const pmToken = await login(baseUrl, "13900005602", password);
        const contractDirToken = await login(baseUrl, "13900005603", password);
        const financeDirToken = await login(baseUrl, "13900005604", password);
        const chairmanToken = await login(baseUrl, "13900005605", password);
        const cashierToken = await login(baseUrl, "13900005606", password);

        // ------------------------------------------------------------------
        // FLOW A: Attachment upload, creation, 4-node serial approval, disbursement
        // ------------------------------------------------------------------
        const noAttachmentRes = await apiJson<{ message?: string }>(
          baseUrl,
          applicantToken,
          "/temporary-contract-advances",
          {
            method: "POST",
            body: {
              projectId: project1.id,
              payerCompanyEntityId: company.id,
              payeeBusinessPartyId: supplierParty.id,
              payeeName: supplierParty.name,
              expectedContractSummary: "抢工钢材紧急采购拟签合同",
              urgencyReason: "钢厂锁价当天必须打款",
              expectedSignDate: FUTURE_SIGN_DATE,
              requestedAmountCents: "15000000",
              attachmentFileIds: []
            }
          }
        );
        expect(noAttachmentRes.status).toBe(400);

        const attUpload = await uploadMultipartFile(
          baseUrl,
          applicantToken,
          "/temporary-contract-advances/attachment-uploads",
          "urgent-quote.pdf",
          "%PDF-1.4 urgent quote",
          { projectId: project1.id }
        );
        expect(attUpload.status).toBe(201);
        expect(attUpload.body.id).toBeTruthy();

        const created = await apiJson<{ id: string; code: string; status: string }>(
          baseUrl,
          applicantToken,
          "/temporary-contract-advances",
          {
            method: "POST",
            body: {
              projectId: project1.id,
              payerCompanyEntityId: company.id,
              payeeBusinessPartyId: supplierParty.id,
              payeeName: supplierParty.name,
              payeeCreditCode: "91520100SUP560001",
              payeeBankName: "中国建设银行贵阳支行",
              payeeBankAccount: "6227003800012345678",
              expectedContractSummary: "抢工钢材紧急采购拟签合同",
              urgencyReason: "钢厂锁价当天必须打款，合同走盖章中",
              expectedSignDate: FUTURE_SIGN_DATE,
              requestedAmountCents: "15000000",
              attachmentFileIds: [attUpload.body.id!]
            }
          }
        );
        expect(created.status).toBe(201);
        const adv1Id = created.body.id;

        const fetchDetail = async (id: string, token: string) => {
          const res = await apiJson<TemporaryContractAdvanceDetailReadModel>(
            baseUrl,
            token,
            `/temporary-contract-advances/${id}`
          );
          expect(res.status).toBe(200);
          return res.body;
        };

        let currentDetail = await fetchDetail(adv1Id, applicantToken);
        expect(currentDetail.item.status).toBe("approval_pending");
        expect(currentDetail.approval?.nodes.map((n) => n.name)).toEqual([
          "项目经理",
          "合同部主管",
          "财务主管",
          "董事长/总经理"
        ]);

        // Verify out-of-order approval is rejected (contract director cannot skip project manager)
        const skipAttempt = await apiJson<{ message?: string }>(
          baseUrl,
          contractDirToken,
          `/temporary-contract-advances/${adv1Id}/approval`,
          {
            method: "POST",
            body: {
              decision: "approve",
              expectedUpdatedAt: currentDetail.item.updatedAt,
              expectedApprovalInstanceId: currentDetail.approval!.instanceId,
              expectedNodeIndex: 0,
              expectedApprovalUpdatedAt: currentDetail.approval!.updatedAt
            }
          }
        );
        expect(skipAttempt.status).toBe(403);

        // Execute 4-node serial approval: PM -> ContractDir -> FinanceDir -> Chairman
        const approvers: Array<[string, string]> = [
          [pmToken, "项目经理同意急付"],
          [contractDirToken, "合同主管核实条款拟定中"],
          [financeDirToken, "财务主管审核资金可用"],
          [chairmanToken, "董事长特批同意"]
        ];
        for (let step = 0; step < approvers.length; step += 1) {
          const [token, comment] = approvers[step]!;
          const res = await apiJson<{ id: string; status: string }>(
            baseUrl,
            token,
            `/temporary-contract-advances/${adv1Id}/approval`,
            {
              method: "POST",
              body: {
                decision: "approve",
                expectedUpdatedAt: currentDetail.item.updatedAt,
                expectedApprovalInstanceId: currentDetail.approval!.instanceId,
                expectedNodeIndex: step,
                expectedApprovalUpdatedAt: currentDetail.approval!.updatedAt,
                comment
              }
            }
          );
          expect(res.status).toBe(201);
          currentDetail = await fetchDetail(adv1Id, token);
        }
        expect(currentDetail.item.status).toBe("approved_pending_payment");
        expect(currentDetail.item.approvedAmountCents).toBe("15000000");

        // Finance uploads voucher & executes ¥150,000 disbursement
        const execVoucher = await uploadMultipartFile(
          baseUrl,
          cashierToken,
          `/temporary-contract-advances/${adv1Id}/voucher-uploads`,
          "bank-pay-voucher.pdf",
          "%PDF-1.4 bank transfer voucher"
        );
        expect(execVoucher.status).toBe(201);

        const execRes = await apiJson<{ id: string; status: string }>(
          baseUrl,
          cashierToken,
          `/temporary-contract-advances/${adv1Id}/executions`,
          {
            method: "POST",
            body: {
              expectedUpdatedAt: currentDetail.item.updatedAt,
              idempotencyKey: randomUUID(),
              amountCents: "15000000",
              paidAt: "2026-12-08",
              voucherFileId: execVoucher.body.id!,
              confirmationPassword: password,
              note: "网银加急打款"
            }
          }
        );
        expect(execRes.status).toBe(201);
        const afterExec = await fetchDetail(adv1Id, cashierToken);
        expect(afterExec.item.status).toBe("paid_open");
        expect(afterExec.item.paidAmountCents).toBe("15000000");
        expect(afterExec.item.openBalanceCents).toBe("15000000");
        const execId = afterExec.executions[0]!.id;

        // Verify OperatingLedger facts after disbursement: funds decrease + receivable increase, ZERO confirmed_cost
        const impactsAfterExec = await runtimePrisma.operatingImpactEntry.findMany({
          where: { projectId: project1.id, sourceType: "temporary_contract_advance_event" },
          orderBy: { sourceImpactKey: "asc" }
        });
        expect(impactsAfterExec.map((i) => [i.sourceBusinessId, i.impactKind, i.direction, i.amountCents])).toEqual([
          [`exec:${execId}`, "company_project_funds_decrease", "decrease", 15_000_000n],
          [`exec:${execId}`, "receivable_increase", "increase", 15_000_000n]
        ]);
        expect(impactsAfterExec.filter((i) => i.impactKind === "confirmed_cost")).toHaveLength(0);

        // Verify RegisteredFundAccount deducted ¥150,000.00 and legacy ProjectFundingAllocation stays 0
        const primaryRegsAfterExec = await runtimePrisma.fundAccountBalanceRegistration.findMany({
          where: { accountId: primaryFundAccount.id },
          orderBy: { version: "asc" }
        });
        expect(primaryRegsAfterExec).toHaveLength(2);
        expect(primaryRegsAfterExec[1]!.kind).toBe("temporary_contract_advance_payment");
        expect(primaryRegsAfterExec[1]!.balanceYuan?.toFixed(4)).toBe("1850000.0000");
        const fundingAllocations = await runtimePrisma.projectFundingAllocation.findMany({
          where: {
            projectId: project1.id,
            executionType: "temporary_contract_advance_execution",
            executionId: execId
          }
        });
        expect(fundingAllocations).toHaveLength(0);

        // Verify append-only trigger blocks UPDATE even from owner role
        await expect(
          ownerPrisma.$executeRaw`UPDATE public."TemporaryContractAdvanceExecution" SET "note" = 'tampered' WHERE "id" = ${execId}`
        ).rejects.toThrow(/不可修改或删除/u);

        // ------------------------------------------------------------------
        // FLOW B: Overdue red warning & SAME-PROJECT-ONLY blocking
        // ------------------------------------------------------------------
        await ownerPrisma.$executeRaw`
          UPDATE public."TemporaryContractAdvance"
          SET "expectedSignDate" = DATE '2026-12-01'
          WHERE "id" = ${adv1Id}
        `;

        const overdueList = await apiJson<TemporaryContractAdvanceListResponseReadModel>(
          baseUrl,
          applicantToken,
          "/temporary-contract-advances?view=overdue"
        );
        expect(overdueList.status).toBe(200);
        expect(overdueList.body.summary.overdueCount).toBe(1);
        expect(overdueList.body.items[0]!.id).toBe(adv1Id);
        expect(overdueList.body.items[0]!.isOverdue).toBe(true);
        expect(overdueList.body.items[0]!.overdueDays).toBeGreaterThanOrEqual(7);

        // Same project P1 + same counterparty (even obfuscated with spaces & full-width brackets and no businessPartyId) -> BLOCKED (409)
        const att2P1 = await uploadMultipartFile(
          baseUrl,
          applicantToken,
          "/temporary-contract-advances/attachment-uploads",
          "second-attempt.pdf",
          "%PDF-1.4 second",
          { projectId: project1.id }
        );
        const blockedSameProject = await apiJson<{ message?: string }>(
          baseUrl,
          applicantToken,
          "/temporary-contract-advances",
          {
            method: "POST",
            body: {
              projectId: project1.id,
              payerCompanyEntityId: company.id,
              payeeName: "贵州 恒兴（建材）有限公司",
              expectedContractSummary: "企图绕过超期拦截的第二笔",
              urgencyReason: "再次急付",
              expectedSignDate: FUTURE_SIGN_DATE,
              requestedAmountCents: "5000000",
              attachmentFileIds: [att2P1.body.id!]
            }
          }
        );
        expect(blockedSameProject.status).toBe(409);
        expect(blockedSameProject.body.message).toContain(afterExec.item.code);

        // Different project P2 + same counterparty -> ALLOWED (201) per owner decision "仅拦截同一个项目"
        const attP2 = await uploadMultipartFile(
          baseUrl,
          applicantToken,
          "/temporary-contract-advances/attachment-uploads",
          "p2-quote.pdf",
          "%PDF-1.4 project 2",
          { projectId: project2.id }
        );
        const allowedOtherProject = await apiJson<TemporaryContractAdvanceDetailReadModel>(
          baseUrl,
          applicantToken,
          "/temporary-contract-advances",
          {
            method: "POST",
            body: {
              projectId: project2.id,
              payerCompanyEntityId: company.id,
              payeeBusinessPartyId: supplierParty.id,
              payeeName: supplierParty.name,
              expectedContractSummary: "项目B独立钢材急付",
              urgencyReason: "独立项目施工需要",
              expectedSignDate: FUTURE_SIGN_DATE,
              requestedAmountCents: "4000000",
              attachmentFileIds: [attP2.body.id!]
            }
          }
        );
        expect(allowedOtherProject.status).toBe(201);

        // ------------------------------------------------------------------
        // FLOW C: Exit 1 — Bind ¥100,000 to effective contract HT-560-MAT-001 (¥300,000)
        // ------------------------------------------------------------------
        // RBAC check: contract_staff cannot bind; contract_director can bind!
        const staffDetail = await fetchDetail(adv1Id, applicantToken);
        expect(staffDetail.capabilities.canBindContract).toBe(false);

        const detailBeforeBind = await fetchDetail(adv1Id, contractDirToken);
        expect(detailBeforeBind.capabilities.canBindContract).toBe(true);
        expect(detailBeforeBind.bindableContracts.some((c) => c.contractId === contract.id)).toBe(true);

        const bindRes = await apiJson<{ id: string }>(
          baseUrl,
          contractDirToken,
          `/temporary-contract-advances/${adv1Id}/contract-bindings`,
          {
            method: "POST",
            body: {
              expectedUpdatedAt: detailBeforeBind.item.updatedAt,
              idempotencyKey: randomUUID(),
              contractId: contract.id,
              contractVersionId: contractVersion.id,
              amountCents: "10000000",
              note: "正式钢材合同已盖章生效，转挂 10 万元合同预付款"
            }
          }
        );
        expect(bindRes.status).toBe(201);
        const afterBind = await fetchDetail(adv1Id, contractDirToken);
        expect(afterBind.item.convertedAmountCents).toBe("10000000");
        expect(afterBind.item.openBalanceCents).toBe("5000000");
        expect(afterBind.contractConversions[0]!.advanceWarningExceeded).toBe(true);
        expect(afterBind.contractConversions[0]!.advanceCumulativeRatioBps).toBe(3333);
        const bindId = afterBind.contractConversions[0]!.id;

        // Verify bind operating impact: receivable_decrease + payable_decrease (NO cash outflow, NO cost!)
        const bindImpacts = await runtimePrisma.operatingImpactEntry.findMany({
          where: {
            projectId: project1.id,
            sourceType: "temporary_contract_advance_event",
            sourceBusinessId: `bind:${bindId}`
          },
          orderBy: { impactKind: "asc" }
        });
        expect(bindImpacts.map((i) => [i.impactKind, i.direction, i.amountCents])).toEqual([
          ["payable_decrease", "decrease", 10_000_000n],
          ["receivable_decrease", "decrease", 10_000_000n]
        ]);

        // Verify #559 contract advance preview reflects converted ¥100,000
        const preview559 = await apiJson<{
          advanceSummary?: {
            existingAdvanceOccupiedCents: string;
            contractRemainingCents: string | null;
          };
        }>(
          baseUrl,
          applicantToken,
          `/payments/contract-application?contractVersionId=${contractVersion.id}&sourceType=contract_advance`
        );
        expect(preview559.status).toBe(200);
        expect(preview559.body.advanceSummary?.existingAdvanceOccupiedCents).toBe("10000000");
        expect(preview559.body.advanceSummary?.contractRemainingCents).toBe("20000000");

        // Verify Contract Detail shows converted temporary advance in settlementPayment.paymentRows
        const contractDetail = await apiJson<{
          settlementPayment?: {
            paymentRows: Array<{
              id: string;
              paymentNo: string;
              settlementNo: string;
              paidAmount: string;
            }>;
          };
        }>(baseUrl, contractDirToken, `/contracts/${contract.id}`, {
          headers: { "x-contract-numeric-protocol": "2" }
        });
        if (contractDetail.status !== 200) {
          throw new Error(`Contract detail failed (${contractDetail.status}): ${JSON.stringify(contractDetail.body)}`);
        }
        expect(
          contractDetail.body.settlementPayment?.paymentRows.some(
            (p) =>
              p.paymentNo === afterExec.item.code &&
              p.settlementNo === "待补合同暂付转挂（预付款）"
          )
        ).toBe(true);

        // Verify subsequent SignedContractSettlement (¥160,000) auto-deducts converted ¥100,000
        await ownerPrisma.signedContractSettlement.create({
          data: {
            projectId: project1.id,
            contractKind: "downstream",
            contractId: contract.id,
            ownerUserId: applicantId,
            number: "QS-560-001",
            amountYuan: new Prisma.Decimal("160000.0000"),
            state: "confirmed",
            confirmationNo: 1n,
            submittedAt: new Date("2026-12-08T00:00:00.000Z"),
            reviewedByUserId: contractDirId,
            reviewedAt: new Date("2026-12-08T00:00:00.000Z"),
            confirmedContractSource: {
              relationship: "inside",
              sourceRecordId: contractVersion.id,
              sourceVersion: "1"
            }
          }
        });
        const settlementBasis = await loadSignedSettlementPaymentBasis(runtimePrisma, contract.id);
        expect(settlementBasis.confirmedCents).toBe(16_000_000n);
        expect(settlementBasis.advancePaidCents).toBe(10_000_000n);
        expect(settlementBasis.unsettledAdvanceCents).toBe(0n);
        expect(settlementBasis.remainingCents).toBe(6_000_000n);

        // ------------------------------------------------------------------
        // FLOW D: Exit 2 — Refund ¥30,000 with voucher -> restores project funding
        // ------------------------------------------------------------------
        const refundVoucher = await uploadMultipartFile(
          baseUrl,
          cashierToken,
          `/temporary-contract-advances/${adv1Id}/voucher-uploads`,
          "bank-refund-voucher.pdf",
          "%PDF-1.4 bank refund voucher"
        );
        expect(refundVoucher.status).toBe(201);

        const refundRes = await apiJson<{ id: string }>(
          baseUrl,
          cashierToken,
          `/temporary-contract-advances/${adv1Id}/refunds`,
          {
            method: "POST",
            body: {
              expectedUpdatedAt: afterBind.item.updatedAt,
              idempotencyKey: randomUUID(),
              executionId: execId,
              amountCents: "3000000",
              receivedAt: "2026-12-08",
              voucherFileId: refundVoucher.body.id!,
              reason: "实际仅需 12 万元，对方退回多付 3 万元",
              confirmationPassword: password
            }
          }
        );
        expect(refundRes.status).toBe(201);
        const afterRefund = await fetchDetail(adv1Id, cashierToken);
        expect(afterRefund.item.refundedAmountCents).toBe("3000000");
        expect(afterRefund.item.openBalanceCents).toBe("2000000");
        const refundId = afterRefund.refunds[0]!.id;

        // Verify RegisteredFundAccount restored ¥30,000.00 and legacy ProjectFundingAllocation stays 0
        const primaryRegsAfterRefund = await runtimePrisma.fundAccountBalanceRegistration.findMany({
          where: { accountId: primaryFundAccount.id },
          orderBy: { version: "asc" }
        });
        expect(primaryRegsAfterRefund).toHaveLength(3);
        expect(primaryRegsAfterRefund[2]!.kind).toBe("temporary_contract_advance_refund");
        expect(primaryRegsAfterRefund[2]!.balanceYuan?.toFixed(4)).toBe("1880000.0000");
        const allAllocations = await runtimePrisma.projectFundingAllocation.findMany({
          where: {
            projectId: project1.id,
            executionType: "temporary_contract_advance_execution",
            executionId: execId
          }
        });
        expect(allAllocations).toHaveLength(0);

        const refundImpacts = await runtimePrisma.operatingImpactEntry.findMany({
          where: {
            projectId: project1.id,
            sourceType: "temporary_contract_advance_event",
            sourceBusinessId: `refund:${refundId}`
          },
          orderBy: { sourceImpactKey: "asc" }
        });
        expect(refundImpacts.map((i) => [i.impactKind, i.direction, i.amountCents])).toEqual([
          ["company_project_funds_increase", "increase", 3_000_000n],
          ["receivable_decrease", "decrease", 3_000_000n]
        ]);

        // ------------------------------------------------------------------
        // FLOW E: Exit 3 — Convert remaining ¥20,000 to non-contract expense
        //         (2-node approval: finance_director -> chairman) -> Auto-Close -> Unblock!
        // ------------------------------------------------------------------
        const expReqRes = await apiJson<{ id: string; code: string }>(
          baseUrl,
          pmToken,
          `/temporary-contract-advances/${adv1Id}/expense-conversions`,
          {
            method: "POST",
            body: {
              expectedUpdatedAt: afterRefund.item.updatedAt,
              idempotencyKey: randomUUID(),
              amountCents: "2000000",
              costCategoryCode: "temporary_machinery_shift",
              reason: "现场吊装台班不再签正式合同，转为无合同项目费用"
            }
          }
        );
        expect(expReqRes.status).toBe(201);
        const afterExpReq = await fetchDetail(adv1Id, pmToken);
        expect(afterExpReq.item.pendingExpenseConversionAmountCents).toBe("2000000");
        expect(afterExpReq.item.availableForClosureCents).toBe("0");
        const expConv = afterExpReq.expenseConversions[0]!;
        expect(expConv.status).toBe("approval_pending");

        // Node 0: Finance director approves
        const expStep1Res = await apiJson<{ id: string }>(
          baseUrl,
          financeDirToken,
          `/temporary-contract-advances/${adv1Id}/expense-conversions/${expConv.id}/approval`,
          {
            method: "POST",
            body: {
              decision: "approve",
              expectedConversionUpdatedAt: expConv.updatedAt,
              expectedApprovalInstanceId: expConv.approval!.instanceId,
              expectedNodeIndex: 0,
              expectedApprovalUpdatedAt: expConv.approval!.updatedAt,
              comment: "财务主管审核无合同费用分类无误"
            }
          }
        );
        expect(expStep1Res.status).toBe(201);
        const expStep1 = await fetchDetail(adv1Id, financeDirToken);
        expect(expStep1.item.status).toBe("paid_open");
        const expConvAfterStep1 = expStep1.expenseConversions[0]!;

        // Node 1: Chairman approves -> books confirmed_cost ONCE + auto-closes advance!
        const expStep2Res = await apiJson<{ id: string }>(
          baseUrl,
          chairmanToken,
          `/temporary-contract-advances/${adv1Id}/expense-conversions/${expConv.id}/approval`,
          {
            method: "POST",
            body: {
              decision: "approve",
              expectedConversionUpdatedAt: expConvAfterStep1.updatedAt,
              expectedApprovalInstanceId: expConvAfterStep1.approval!.instanceId,
              expectedNodeIndex: 1,
              expectedApprovalUpdatedAt: expConvAfterStep1.approval!.updatedAt,
              comment: "董事长批准转为无合同费用"
            }
          }
        );
        expect(expStep2Res.status).toBe(201);
        const expStep2 = await fetchDetail(adv1Id, chairmanToken);
        expect(expStep2.item.status).toBe("closed");
        expect(expStep2.item.openBalanceCents).toBe("0");
        expect(expStep2.item.expenseConvertedAmountCents).toBe("2000000");
        expect(expStep2.item.isOverdue).toBe(false);
        expect(expStep2.item.closedAt).toBeTruthy();

        // Conservation audit across ALL temporary advance OperatingImpactEntry rows on Project 1
        const allTempImpacts = await runtimePrisma.operatingImpactEntry.findMany({
          where: { projectId: project1.id, sourceType: "temporary_contract_advance_event" }
        });
        const sumKind = (kind: string) =>
          allTempImpacts
            .filter((row) => row.impactKind === kind)
            .reduce((sum, row) => sum + (row.amountCents ?? 0n), 0n);

        expect(sumKind("receivable_increase")).toBe(15_000_000n);
        expect(sumKind("receivable_decrease")).toBe(15_000_000n);
        expect(sumKind("company_project_funds_decrease")).toBe(15_000_000n);
        expect(sumKind("company_project_funds_increase")).toBe(3_000_000n);
        expect(sumKind("confirmed_cost")).toBe(2_000_000n);
        const costRow = allTempImpacts.find((row) => row.impactKind === "confirmed_cost");
        expect(costRow?.costCategoryCode).toBe("machinery_and_rental");

        // Now that Advance #1 is closed, same-project counterparty is UNBLOCKED!
        const att3P1 = await uploadMultipartFile(
          baseUrl,
          applicantToken,
          "/temporary-contract-advances/attachment-uploads",
          "unblocked-quote.pdf",
          "%PDF-1.4 unblocked",
          { projectId: project1.id }
        );
        const unblockedRes = await apiJson<TemporaryContractAdvanceDetailReadModel>(
          baseUrl,
          applicantToken,
          "/temporary-contract-advances",
          {
            method: "POST",
            body: {
              projectId: project1.id,
              payerCompanyEntityId: company.id,
              payeeBusinessPartyId: supplierParty.id,
              payeeName: supplierParty.name,
              expectedContractSummary: "核销闭环后的新一笔急付",
              urgencyReason: "历史超期已全部核销闭环",
              expectedSignDate: FUTURE_SIGN_DATE,
              requestedAmountCents: "3000000",
              attachmentFileIds: [att3P1.body.id!]
            }
          }
        );
        expect(unblockedRes.status).toBe(201);

        // ------------------------------------------------------------------
        // FLOW F: Verify migration 366 enables withdrawRemainder on Phase 1 contract_advance
        // ------------------------------------------------------------------
        const advPayReq = await ownerPrisma.paymentRequest.create({
          data: {
            code: "FK-560-ADV-WD",
            projectId: project1.id,
            contractId: contract.id,
            contractVersionId: contractVersion.id,
            paymentTermsVersionId: paymentTermsVersion.id,
            sourceType: "contract_advance",
            status: "approved_pending_payment",
            requestedAmountCents: 2_000_000n,
            approvedAmountCents: 2_000_000n,
            paidAmountCents: 0n
          }
        });
        await ownerPrisma.approvalInstance.create({
          data: {
            businessType: "payment_request",
            businessId: advPayReq.id,
            flowType: "payment.approve",
            status: "approved",
            currentNodeIndex: 1,
            frozenNodes: [{ name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }],
            applicantUserId: applicantId
          }
        });
        const withdrawRes = await apiJson<{
          sourcePayment?: { id: string; status: string; remainingWithdrawnCents?: string | null };
          status?: string;
        }>(
          baseUrl,
          contractDirToken,
          `/payments/${advPayReq.id}/remainder-withdrawal`,
          {
            method: "POST",
            body: {
              expectedUpdatedAt: advPayReq.updatedAt.toISOString(),
              requestedAmountCents: "0",
              reason: "验收撤回未付合同预付款余额"
            }
          }
        );
        expect(withdrawRes.status).toBe(201);
        const updatedAdvPayReq = await runtimePrisma.paymentRequest.findUniqueOrThrow({
          where: { id: advPayReq.id }
        });
        expect(updatedAdvPayReq.remainingWithdrawnCents).toBe(2_000_000n);

        // ------------------------------------------------------------------
        // FLOW G: Zero legacy ProjectReceipt + Confirmed RegisteredFundAccount
        //         -> Execution (not_included & included_in_opening) -> Refund
        //         Must NOT fail with "项目可用资金不足" and must write ZERO ProjectFundingAllocation rows
        // ------------------------------------------------------------------
        const globalCashierId = "u-560-global-cashier";
        const superAdminId = "u-560-super-admin";
        const pureContractDirId = "u-560-pure-contract-dir";
        const pureCompDirId = "u-560-pure-comp-dir";
        const accountantId = "u-560-accountant";
        const crossProjectCashierId = "u-560-cross-cashier";

        await ownerPrisma.user.createMany({
          data: [
            { id: globalCashierId, phone: "13900005607", passwordHash, mustChangePassword: false, name: "虚构全局出纳" },
            { id: superAdminId, phone: "13900005608", passwordHash, mustChangePassword: false, name: "虚构系统管理员" },
            { id: pureContractDirId, phone: "13900005609", passwordHash, mustChangePassword: false, name: "虚构纯合同主管" },
            { id: pureCompDirId, phone: "13900005610", passwordHash, mustChangePassword: false, name: "虚构纯综合主管" },
            { id: accountantId, phone: "13900005611", passwordHash, mustChangePassword: false, name: "虚构财务会计" },
            { id: crossProjectCashierId, phone: "13900005612", passwordHash, mustChangePassword: false, name: "虚构跨项目出纳" }
          ]
        });
        const extraGlobalBindings: Array<[string, string]> = [
          [globalCashierId, "finance_staff"],
          [superAdminId, "super_admin"],
          [pureContractDirId, "contract_director"],
          [pureCompDirId, "comprehensive_director"],
          [accountantId, "finance_accountant"]
        ];
        for (const [userId, key] of extraGlobalBindings) {
          const position = await ownerPrisma.position.upsert({
            where: { key },
            create: { key, name: key },
            update: {}
          });
          await ownerPrisma.userPosition.create({ data: { userId, positionId: position.id } });
        }
        // Cross-project cashier has finance_staff ONLY on project2, NOT project1
        await ownerPrisma.projectMember.create({
          data: { projectId: project2.id, userId: crossProjectCashierId, positionKey: "finance_staff" }
        });

        const globalCashierToken = await login(baseUrl, "13900005607", password);
        const superAdminToken = await login(baseUrl, "13900005608", password);
        const pureContractDirToken = await login(baseUrl, "13900005609", password);
        const pureCompDirToken = await login(baseUrl, "13900005610", password);
        const accountantToken = await login(baseUrl, "13900005611", password);
        const crossProjectCashierToken = await login(baseUrl, "13900005612", password);

        const project3 = await ownerPrisma.project.create({
          data: {
            code: "P-560-REG",
            name: "虚构登记资金账户零旧收款项目"
          }
        });
        const company2 = await ownerPrisma.companyEntity.create({
          data: { name: "虚构登记资金子公司", currentVersionNo: 1, isActive: true }
        });
        const company2Version = await ownerPrisma.companyEntityVersion.create({
          data: {
            companyEntityId: company2.id,
            versionNo: 1,
            name: company2.name,
            unifiedSocialCreditCode: "91520100TEST560002",
            isActive: true,
            action: "create",
            actorUserId: chairmanId
          }
        });
        await ownerPrisma.projectParticipatingCompany.create({
          data: {
            projectId: project3.id,
            companyEntityId: company2.id,
            companyEntityVersionId: company2Version.id,
            companyNameSnapshot: company2.name,
            companyCreditCodeSnapshot: "91520100TEST560002",
            effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
            changeReason: "登记资金账户回归初始化",
            addedByUserId: chairmanId
          }
        });
        await ownerPrisma.projectAffiliateAssignment.create({
          data: {
            projectId: project3.id,
            businessPartyId: affiliateParty.id,
            businessPartyVersionId: affiliatePartyVersion.id,
            affiliateNameSnapshot: affiliateParty.name,
            affiliateCreditCodeSnapshot: "91520100AFF560001",
            effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
            changeReason: "登记资金账户回归初始化",
            assignedByUserId: chairmanId
          }
        });
        await ownerPrisma.project.update({
          where: { id: project3.id },
          data: { operatingLedgerEffectiveDate: new Date("2026-01-01T00:00:00.000Z") }
        });
        await ownerPrisma.projectMember.createMany({
          data: [
            { projectId: project3.id, userId: applicantId, positionKey: "contract_staff" },
            { projectId: project3.id, userId: pmId, positionKey: "project_manager" }
          ]
        });

        // Intentionally seed ZERO ProjectReceipt on project3; only seed RegisteredFundAccount for company2
        const regFundAccount = await ownerPrisma.$transaction(async (tx) => {
          const account = await tx.registeredFundAccount.create({
            data: {
              scopeKey: `company:${company2.id}`,
              kind: "company",
              companyEntityId: company2.id,
              writeRevision: 1
            }
          });
          const openingReg = await tx.fundAccountBalanceRegistration.create({
            data: {
              accountId: account.id,
              version: 1,
              kind: "opening",
              status: "confirmed",
              balanceYuan: new Prisma.Decimal("100000.0000"),
              asOfDate: "2026-12-01",
              evidenceReference: "issue560-reg-opening-v1",
              reconciliationNote: "回归验收期初对账余额 10 万元",
              reason: "回归验收初始化登记资金账户",
              idempotencyKey: `issue560-opening-${account.id}`,
              payloadFingerprint: "a".repeat(64),
              createdByUserId: financeDirId,
              confirmedByUserId: financeDirId,
              confirmedAt: new Date("2026-12-01T00:00:00.000Z")
            }
          });
          await tx.fundAccountSourceBatch.create({
            data: {
              registrationId: openingReg.id,
              lineNo: 1,
              amountYuan: new Prisma.Decimal("100000.0000"),
              sourceStatus: "pending",
              projectStatus: "pending"
            }
          });
          return account;
        });

        const createAndApproveAdvance = async (opts: {
          projectId: string;
          payerCompanyEntityId: string;
          summary: string;
          amountCents: string;
        }) => {
          const att = await uploadMultipartFile(
            baseUrl,
            applicantToken,
            "/temporary-contract-advances/attachment-uploads",
            `${opts.summary}.pdf`,
            `%PDF-1.4 ${opts.summary}`,
            { projectId: opts.projectId }
          );
          expect(att.status).toBe(201);
          const createRes = await apiJson<{ id: string; code: string; status: string }>(
            baseUrl,
            applicantToken,
            "/temporary-contract-advances",
            {
              method: "POST",
              body: {
                projectId: opts.projectId,
                payerCompanyEntityId: opts.payerCompanyEntityId,
                payeeBusinessPartyId: supplierParty.id,
                payeeName: supplierParty.name,
                payeeCreditCode: "91520100SUP560001",
                expectedContractSummary: opts.summary,
                urgencyReason: `验收测试：${opts.summary}`,
                expectedSignDate: FUTURE_SIGN_DATE,
                requestedAmountCents: opts.amountCents,
                attachmentFileIds: [att.body.id!]
              }
            }
          );
          expect(createRes.status).toBe(201);
          let d = await fetchDetail(createRes.body.id, applicantToken);
          const steps: Array<[string, string]> = [
            [pmToken, "项目经理同意"],
            [contractDirToken, "合同主管同意"],
            [financeDirToken, "财务主管同意"],
            [chairmanToken, "董事长同意"]
          ];
          for (let step = 0; step < steps.length; step += 1) {
            const [tok, cmt] = steps[step]!;
            const rev = await apiJson<{ id: string; status: string }>(
              baseUrl,
              tok,
              `/temporary-contract-advances/${createRes.body.id}/approval`,
              {
                method: "POST",
                body: {
                  decision: "approve",
                  expectedUpdatedAt: d.item.updatedAt,
                  expectedApprovalInstanceId: d.approval!.instanceId,
                  expectedNodeIndex: step,
                  expectedApprovalUpdatedAt: d.approval!.updatedAt,
                  comment: cmt
                }
              }
            );
            expect(rev.status).toBe(201);
            d = await fetchDetail(createRes.body.id, tok);
          }
          expect(d.item.status).toBe("approved_pending_payment");
          return d;
        };

        const regAdvDetail = await createAndApproveAdvance({
          projectId: project3.id,
          payerCompanyEntityId: company2.id,
          summary: "零旧收款走登记资金账户急付",
          amountCents: "6000000"
        });
        const regAdvId = regAdvDetail.item.id;

        // G1: Execute ¥50,000.00 after asOfDate (not_included) -> deducts RegisteredFundAccount, skips ProjectFundingAllocation
        const regExecVoucher1 = await uploadMultipartFile(
          baseUrl,
          globalCashierToken,
          `/temporary-contract-advances/${regAdvId}/voucher-uploads`,
          "reg-pay-1.pdf",
          "%PDF-1.4 reg pay 1"
        );
        expect(regExecVoucher1.status).toBe(201);
        const regExecRes1 = await apiJson<{ id: string; status: string }>(
          baseUrl,
          globalCashierToken,
          `/temporary-contract-advances/${regAdvId}/executions`,
          {
            method: "POST",
            body: {
              expectedUpdatedAt: regAdvDetail.item.updatedAt,
              idempotencyKey: randomUUID(),
              amountCents: "5000000",
              paidAt: "2026-12-08",
              voucherFileId: regExecVoucher1.body.id!,
              confirmationPassword: password,
              note: "公司已登记账户实付 5 万"
            }
          }
        );
        expect(regExecRes1.status).toBe(201);
        expect(regExecRes1.body.status).toBe("partially_paid");

        const regAfterExec1 = await fetchDetail(regAdvId, globalCashierToken);
        const regExecId1 = regAfterExec1.executions[0]!.id;

        const regsAfterExec1 = await runtimePrisma.fundAccountBalanceRegistration.findMany({
          where: { accountId: regFundAccount.id },
          orderBy: { version: "asc" }
        });
        expect(regsAfterExec1).toHaveLength(2);
        expect(regsAfterExec1[1]!.kind).toBe("temporary_contract_advance_payment");
        expect(regsAfterExec1[1]!.balanceYuan?.toFixed(4)).toBe("50000.0000");

        const regFundingAllocs1 = await runtimePrisma.projectFundingAllocation.findMany({
          where: { projectId: project3.id }
        });
        expect(regFundingAllocs1).toHaveLength(0);

        const regImpactsExec1 = await runtimePrisma.operatingImpactEntry.findMany({
          where: {
            projectId: project3.id,
            sourceType: "temporary_contract_advance_event",
            sourceBusinessId: `exec:${regExecId1}`
          },
          orderBy: { sourceImpactKey: "asc" }
        });
        expect(regImpactsExec1.map((i) => [i.impactKind, i.direction, i.amountCents])).toEqual([
          ["company_project_funds_decrease", "decrease", 5_000_000n],
          ["receivable_increase", "increase", 5_000_000n]
        ]);

        // G2: Execute remaining ¥10,000.00 BEFORE asOfDate (included_in_opening) -> does NOT deduct balance, skips ProjectFundingAllocation
        const regExecVoucher2 = await uploadMultipartFile(
          baseUrl,
          globalCashierToken,
          `/temporary-contract-advances/${regAdvId}/voucher-uploads`,
          "reg-pay-2.pdf",
          "%PDF-1.4 reg pay 2"
        );
        expect(regExecVoucher2.status).toBe(201);
        const regExecRes2 = await apiJson<{ id: string; status: string }>(
          baseUrl,
          globalCashierToken,
          `/temporary-contract-advances/${regAdvId}/executions`,
          {
            method: "POST",
            body: {
              expectedUpdatedAt: regAfterExec1.item.updatedAt,
              idempotencyKey: randomUUID(),
              amountCents: "1000000",
              paidAt: "2026-11-25",
              voucherFileId: regExecVoucher2.body.id!,
              confirmationPassword: password,
              note: "期初前已含实付 1 万"
            }
          }
        );
        expect(regExecRes2.status).toBe(201);
        expect(regExecRes2.body.status).toBe("paid_open");
        const regAfterExec2 = await fetchDetail(regAdvId, globalCashierToken);

        const regsAfterExec2 = await runtimePrisma.fundAccountBalanceRegistration.findMany({
          where: { accountId: regFundAccount.id },
          orderBy: { version: "asc" }
        });
        expect(regsAfterExec2).toHaveLength(2);
        expect(regsAfterExec2[1]!.balanceYuan?.toFixed(4)).toBe("50000.0000");

        const regExecRow2 = await runtimePrisma.temporaryContractAdvanceExecution.findUniqueOrThrow({
          where: { id: regExecRes2.body.id }
        });
        expect(regExecRow2.openingTreatment).toBe("included_in_opening");
        expect(regExecRow2.fundRegistrationId).toBeNull();
        expect(
          await runtimePrisma.projectFundingAllocation.count({ where: { projectId: project3.id } })
        ).toBe(0);

        const regImpactsExec2 = await runtimePrisma.operatingImpactEntry.findMany({
          where: {
            projectId: project3.id,
            sourceType: "temporary_contract_advance_event",
            sourceBusinessId: `exec:${regExecRow2.id}`
          }
        });
        expect(regImpactsExec2.map((i) => [i.impactKind, i.direction, i.amountCents])).toEqual([
          ["receivable_increase", "increase", 1_000_000n]
        ]);

        // G3: Refund ¥20,000.00 on regExecId1 -> restores RegisteredFundAccount balance to ¥70,000, skips ProjectFundingAllocation.reverseExecution
        const regRefundVoucher = await uploadMultipartFile(
          baseUrl,
          globalCashierToken,
          `/temporary-contract-advances/${regAdvId}/voucher-uploads`,
          "reg-refund-1.pdf",
          "%PDF-1.4 reg refund 1"
        );
        expect(regRefundVoucher.status).toBe(201);
        const regRefundRes = await apiJson<{ id: string }>(
          baseUrl,
          globalCashierToken,
          `/temporary-contract-advances/${regAdvId}/refunds`,
          {
            method: "POST",
            body: {
              expectedUpdatedAt: regAfterExec2.item.updatedAt,
              idempotencyKey: randomUUID(),
              executionId: regExecId1,
              amountCents: "2000000",
              receivedAt: "2026-12-10",
              voucherFileId: regRefundVoucher.body.id!,
              reason: "登记账户实付退款回补 2 万元",
              confirmationPassword: password
            }
          }
        );
        expect(regRefundRes.status).toBe(201);

        const regsAfterRefund = await runtimePrisma.fundAccountBalanceRegistration.findMany({
          where: { accountId: regFundAccount.id },
          orderBy: { version: "asc" }
        });
        expect(regsAfterRefund).toHaveLength(3);
        expect(regsAfterRefund[2]!.kind).toBe("temporary_contract_advance_refund");
        expect(regsAfterRefund[2]!.balanceYuan?.toFixed(4)).toBe("70000.0000");
        expect(
          await runtimePrisma.projectFundingAllocation.count({ where: { projectId: project3.id } })
        ).toBe(0);

        // ------------------------------------------------------------------
        // FLOW H: Void approved_pending_payment (0 paid) — RBAC, Password, Queue,
        //         Overdue Unblock, Approval Progress, Paid 409 & Audit Trail
        // ------------------------------------------------------------------
        const h1 = await createAndApproveAdvance({
          projectId: project1.id,
          payerCompanyEntityId: company.id,
          summary: "已批未付作废验收单H1",
          amountCents: "2500000"
        });
        const h1Id = h1.item.id;

        // Backdate H1 expectedSignDate to trigger overdue warning & blocking before voiding
        await ownerPrisma.$executeRaw`
          UPDATE public."TemporaryContractAdvance"
          SET "expectedSignDate" = DATE '2026-12-01'
          WHERE "id" = ${h1Id}
        `;
        const h1Refreshed = await fetchDetail(h1Id, financeDirToken);

        // Verify capabilities.canVoidApproved matrix across roles
        expect(h1Refreshed.capabilities.canVoidApproved).toBe(true);
        expect((await fetchDetail(h1Id, cashierToken)).capabilities.canVoidApproved).toBe(true);
        expect((await fetchDetail(h1Id, pureCompDirToken)).capabilities.canVoidApproved).toBe(true);
        expect((await fetchDetail(h1Id, applicantToken)).capabilities.canVoidApproved).toBe(true);
        expect((await fetchDetail(h1Id, pmToken)).capabilities.canVoidApproved).toBe(false);
        expect((await fetchDetail(h1Id, pureContractDirToken)).capabilities.canVoidApproved).toBe(false);
        expect((await fetchDetail(h1Id, chairmanToken)).capabilities.canVoidApproved).toBe(false);
        expect((await fetchDetail(h1Id, accountantToken)).capabilities.canVoidApproved).toBe(false);

        // Verify H1 appears in cashier's /me/work-items pending payment queue before void
        const workItemsBeforeVoid = await apiJson<{
          queues?: {
            pending?: Array<{ businessType?: string; businessId?: string; type?: string }>;
          };
        }>(baseUrl, cashierToken, "/me/work-items?fresh=1");
        expect(workItemsBeforeVoid.status).toBe(200);
        expect(
          (workItemsBeforeVoid.body.queues?.pending ?? []).some(
            (item) =>
              item.businessType === "temporary_contract_advance" &&
              item.businessId === h1Id &&
              item.type === "payment_execution"
          )
        ).toBe(true);

        // Verify unauthorized actors get 403
        for (const forbiddenToken of [
          superAdminToken,
          pmToken,
          pureContractDirToken,
          chairmanToken,
          accountantToken,
          crossProjectCashierToken
        ]) {
          const forbiddenVoid = await apiJson<{ message?: string }>(
            baseUrl,
            forbiddenToken,
            `/temporary-contract-advances/${h1Id}/abandonment`,
            {
              method: "POST",
              body: {
                expectedUpdatedAt: h1Refreshed.item.updatedAt,
                reason: "越权尝试作废已批未付急付单",
                confirmationPassword: password
              }
            }
          );
          expect(forbiddenVoid.status).toBe(403);
        }

        // Missing password -> 400
        const missingPwVoid = await apiJson<{ message?: string }>(
          baseUrl,
          financeDirToken,
          `/temporary-contract-advances/${h1Id}/abandonment`,
          {
            method: "POST",
            body: {
              expectedUpdatedAt: h1Refreshed.item.updatedAt,
              reason: "漏填密码作废"
            }
          }
        );
        expect(missingPwVoid.status).toBe(400);

        // Wrong password -> 400/401/403 (rejected without mutating status)
        const wrongPwVoid = await apiJson<{ message?: string }>(
          baseUrl,
          financeDirToken,
          `/temporary-contract-advances/${h1Id}/abandonment`,
          {
            method: "POST",
            body: {
              expectedUpdatedAt: h1Refreshed.item.updatedAt,
              reason: "密码错误尝试作废",
              confirmationPassword: "Wrong-Password-999"
            }
          }
        );
        expect([400, 401, 403]).toContain(wrongPwVoid.status);

        // Stale expectedUpdatedAt -> 409
        const staleVoid = await apiJson<{ message?: string }>(
          baseUrl,
          financeDirToken,
          `/temporary-contract-advances/${h1Id}/abandonment`,
          {
            method: "POST",
            body: {
              expectedUpdatedAt: "2026-01-01T00:00:00.000Z",
              reason: "旧版本尝试作废",
              confirmationPassword: password
            }
          }
        );
        expect(staleVoid.status).toBe(409);

        // Role 1/4: finance_director successfully voids H1
        const voidByFinDir = await apiJson<{ id: string; code: string; status: string }>(
          baseUrl,
          financeDirToken,
          `/temporary-contract-advances/${h1Id}/abandonment`,
          {
            method: "POST",
            body: {
              expectedUpdatedAt: h1Refreshed.item.updatedAt,
              reason: "财务主管确认重复发起且未打款，作废处理",
              confirmationPassword: password
            }
          }
        );
        expect(voidByFinDir.status).toBe(201);
        expect(voidByFinDir.body.status).toBe("abandoned");

        // Re-voiding H1 -> 409
        const reVoid = await apiJson<{ message?: string }>(
          baseUrl,
          financeDirToken,
          `/temporary-contract-advances/${h1Id}/abandonment`,
          {
            method: "POST",
            body: {
              expectedUpdatedAt: h1Refreshed.item.updatedAt,
              reason: "重复作废测试",
              confirmationPassword: password
            }
          }
        );
        expect(reVoid.status).toBe(409);

        // Verify H1 removed from cashier's /me/work-items and pending_payment list
        const workItemsAfterVoid = await apiJson<{
          queues?: {
            pending?: Array<{ businessType?: string; businessId?: string }>;
          };
        }>(baseUrl, cashierToken, "/me/work-items?fresh=1");
        expect(workItemsAfterVoid.status).toBe(200);
        expect(
          (workItemsAfterVoid.body.queues?.pending ?? []).some(
            (item) =>
              item.businessType === "temporary_contract_advance" &&
              item.businessId === h1Id
          )
        ).toBe(false);

        const pendingPayList = await apiJson<TemporaryContractAdvanceListResponseReadModel>(
          baseUrl,
          cashierToken,
          "/temporary-contract-advances?view=pending_payment"
        );
        expect(pendingPayList.status).toBe(200);
        expect(pendingPayList.body.items.some((item) => item.id === h1Id)).toBe(false);

        // Verify detail & approval history views remain intact and non-erroring
        const h1AfterVoid = await fetchDetail(h1Id, applicantToken);
        expect(h1AfterVoid.item.status).toBe("abandoned");
        expect(h1AfterVoid.item.isOverdue).toBe(false);
        expect(h1AfterVoid.capabilities.canVoidApproved).toBe(false);
        expect(h1AfterVoid.capabilities.canExecute).toBe(false);
        expect(h1AfterVoid.approval?.status).toBe("approved");

        const endedProgress = await apiJson<{ items?: unknown[] }>(
          baseUrl,
          applicantToken,
          "/approval-progress?view=ended"
        );
        expect(endedProgress.status).toBe(200);

        // Verify AuditLog recorded temporary_contract_advance.void_approved
        const voidAuditH1 = await runtimePrisma.auditLog.findFirst({
          where: {
            action: "temporary_contract_advance.void_approved",
            businessType: "temporary_contract_advance",
            businessId: h1Id
          }
        });
        expect(voidAuditH1).toBeTruthy();
        expect(voidAuditH1?.actorUserId).toBe(financeDirId);

        // Role 2/4 (finance_staff), Role 3/4 (comprehensive_director), Role 4/4 (applicantUserId)
        // Creating H2 on project1 for the same counterparty ALSO verifies H1's overdue block was lifted!
        const remainingVoidActors: Array<{ label: string; token: string; userId: string }> = [
          { label: "出纳作废验收单H2", token: cashierToken, userId: cashierId },
          { label: "综合部主管作废验收单H3", token: pureCompDirToken, userId: pureCompDirId },
          { label: "原申请人作废验收单H4", token: applicantToken, userId: applicantId }
        ];
        for (const actor of remainingVoidActors) {
          const adv = await createAndApproveAdvance({
            projectId: project1.id,
            payerCompanyEntityId: company.id,
            summary: actor.label,
            amountCents: "1500000"
          });
          const voidRes = await apiJson<{ id: string; status: string }>(
            baseUrl,
            actor.token,
            `/temporary-contract-advances/${adv.item.id}/abandonment`,
            {
              method: "POST",
              body: {
                expectedUpdatedAt: adv.item.updatedAt,
                reason: `${actor.label}：未实付作废`,
                confirmationPassword: password
              }
            }
          );
          expect(voidRes.status).toBe(201);
          expect(voidRes.body.status).toBe("abandoned");

          const auditRow = await runtimePrisma.auditLog.findFirst({
            where: {
              action: "temporary_contract_advance.void_approved",
              businessType: "temporary_contract_advance",
              businessId: adv.item.id,
              actorUserId: actor.userId
            }
          });
          expect(auditRow).toBeTruthy();
        }

        // Paid advance (advRegId from FLOW G, status = paid_open) MUST reject void with 409
        const regLatest = await fetchDetail(regAdvId, financeDirToken);
        const paidVoidRes = await apiJson<{ message?: string }>(
          baseUrl,
          financeDirToken,
          `/temporary-contract-advances/${regAdvId}/abandonment`,
          {
            method: "POST",
            body: {
              expectedUpdatedAt: regLatest.item.updatedAt,
              reason: "尝试作废已实付急付单",
              confirmationPassword: password
            }
          }
        );
        expect(paidVoidRes.status).toBe(409);
      } finally {
        await app?.close();
        environment.restore();
        await rm(storageRoot, { recursive: true, force: true });
        await runtimePrisma.$disconnect();
        await ownerPrisma.$disconnect();
      }
    },
    180_000
  );
});
