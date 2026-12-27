import { hash } from "bcryptjs";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { Prisma, PrismaClient } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  TemporaryContractAdvanceDetailReadModel,
  TemporaryContractAdvanceListResponseReadModel
} from "@jiangkong/shared-domain";
import { apiJsonReplacer } from "../api-json-replacer";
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
  form.append("file", new Blob([content], { type: "application/pdf" }), fileName);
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
            name: "虚构待补合同主项目A",
            operatingLedgerEffectiveDate: new Date("2026-01-01T00:00:00.000Z")
          }
        });
        const project2 = await ownerPrisma.project.create({
          data: {
            code: "P-560-B",
            name: "虚构独立对比项目B",
            operatingLedgerEffectiveDate: new Date("2026-01-01T00:00:00.000Z")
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
          await ownerPrisma.projectMember.createMany({
            data: [
              { projectId: project.id, userId: applicantId, positionKey: "contract_staff" },
              { projectId: project.id, userId: pmId, positionKey: "project_manager" },
              { projectId: project.id, userId: cashierId, positionKey: "finance_staff" }
            ]
          });
          const receiptFile = await ownerPrisma.fileObject.create({
            data: {
              bucket: "local-test",
              objectKey: `test/receipt-560-${project.code}-${randomUUID()}.pdf`,
              originalName: `receipt-${project.code}.pdf`,
              mimeType: "application/pdf",
              sizeBytes: 16,
              contentSha256: "c".repeat(64),
              uploadedByUserId: cashierId
            }
          });
          await ownerPrisma.projectReceipt.create({
            data: {
              projectId: project.id,
              sourceType: "general_contractor_payment",
              payerName: affiliateParty.name,
              amountCents: 200_000_000n,
              receivedAt: new Date("2026-10-01T00:00:00.000Z"),
              voucherFileId: receiptFile.id,
              recordedByUserId: cashierId
            }
          });
        }

        const roleBindings: Array<[string, string]> = [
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
            changeType: "initial",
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
              expectedSignDate: "2026-12-30",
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
              expectedSignDate: "2026-12-30",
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

        // Verify ProjectFundingAllocation recorded with executionType = temporary_contract_advance_execution
        const fundingAllocations = await runtimePrisma.projectFundingAllocation.findMany({
          where: {
            projectId: project1.id,
            executionType: "temporary_contract_advance_execution",
            executionId: execId
          }
        });
        expect(fundingAllocations).toHaveLength(1);
        expect(fundingAllocations[0]!.amountCents).toBe(15_000_000n);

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
              expectedSignDate: "2026-12-30",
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
              expectedSignDate: "2026-12-30",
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
            reviewedByUserId: contractDirId,
            reviewedAt: new Date("2026-12-08T00:00:00.000Z")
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

        // Verify funding allocation reversal & operating impacts
        const allAllocations = await runtimePrisma.projectFundingAllocation.findMany({
          where: {
            projectId: project1.id,
            executionType: "temporary_contract_advance_execution",
            executionId: execId
          }
        });
        const netAllocated = allAllocations.reduce(
          (sum, row) => sum + (row.reversalOfAllocationId ? -row.amountCents : row.amountCents),
          0n
        );
        expect(netAllocated).toBe(12_000_000n);
        expect(allAllocations.filter((row) => row.reversalOfAllocationId !== null)).toHaveLength(1);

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
              expectedSignDate: "2026-12-30",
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
      } finally {
        await app?.close();
        environment.restore();
        await rm(storageRoot, { recursive: true, force: true });
        await runtimePrisma.$disconnect();
        await ownerPrisma.$disconnect();
      }
    },
    120_000
  );
});
