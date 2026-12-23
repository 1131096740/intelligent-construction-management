import "reflect-metadata";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import { createHash, randomUUID } from "node:crypto";
import { AppModule } from "../app.module";
import { apiJsonReplacer } from "../api-json-replacer";
import { PrismaService } from "../database/prisma.service";
import { VerifiedBankTransactionObservationService } from "../fund-execution/verified-bank-transaction-observation.service";
import { createApiValidationPipe } from "../validation/api-validation";

const acceptance = process.env.WAVE2_PG16_RUN === "1" ? test : test.skip;

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=",
  "base64"
);
const PNG_SHA256 = createHash("sha256").update(ONE_PIXEL_PNG).digest("hex");

acceptance(
  "Wave 2 real PG16 HTTP/SQL E2E verification across all 12 DB-trigger domains + Approval Center unified withdrawal & concurrency race",
  async () => {
    const runtimeUrl = new URL(process.env.DATABASE_URL ?? "");
    const ownerUrl = new URL(process.env.WAVE2_OWNER_DATABASE_URL ?? "");
    if (
      process.env.NODE_ENV !== "test" ||
      runtimeUrl.hostname !== "127.0.0.1" ||
      ownerUrl.hostname !== "127.0.0.1" ||
      !runtimeUrl.port ||
      process.env.FILE_STORAGE_DRIVER !== "local" ||
      !process.env.FILE_STORAGE_ROOT
    ) {
      throw new Error("WAVE2_PG16_REQUIRES_ISOLATED_PG16");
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

      // =========================================================================
      // 0. Prove NestJS runs strictly as restricted non-superuser jiangkong_runtime
      // =========================================================================
      const [identity] = await db.$queryRaw<Array<{ actor: string; superuser: boolean }>>`
        SELECT current_user::text AS actor,
               (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser
      `;
      expect(identity).toEqual({ actor: "jiangkong_runtime", superuser: false });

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
        const res = await fetch(`${base}${path}`, { method, headers, body: payload });
        const text = await res.text();
        let parsed: Record<string, unknown> = {};
        try {
          parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
        } catch {
          parsed = { raw: text };
        }
        return { status: res.status, body: parsed, rawText: text };
      };

      const suffix = randomUUID().slice(0, 8);
      const password = `Pw-${randomUUID()}`;
      const passwordHash = await hash(password, 4);

      const projectA = await ownerDb.project.create({
        data: { code: `W2A-${suffix}`, name: `Wave2项目A-${suffix}`, isActive: true }
      });
      const projectB = await ownerDb.project.create({
        data: { code: `W2B-${suffix}`, name: `Wave2项目B-${suffix}`, isActive: true }
      });

      const companyA = await ownerDb.companyEntity.create({
        data: {
          name: `Wave2公司A-${suffix}`,
          unifiedSocialCreditCode: `91530100A${suffix.toUpperCase()}01`,
          dataStatus: "complete",
          isActive: true
        }
      });
      const companyB = await ownerDb.companyEntity.create({
        data: {
          name: `Wave2公司B-${suffix}`,
          unifiedSocialCreditCode: `91530100B${suffix.toUpperCase()}02`,
          dataStatus: "complete",
          isActive: true
        }
      });

      const roleSpecs = [
        { key: "project_manager", name: "项目经理", projectIds: [projectA.id, projectB.id] },
        { key: "contract_staff", name: "合约员", projectIds: [projectA.id, projectB.id] },
        { key: "contract_director", name: "合约主管", projectIds: [null] },
        { key: "finance_director", name: "财务主管", projectIds: [null] },
        { key: "finance_staff", name: "出纳", projectIds: [null] },
        { key: "comprehensive_director", name: "综合部主管", projectIds: [null] },
        { key: "deputy_general_manager", name: "副总经理", projectIds: [null] },
        { key: "chairman", name: "董事长", projectIds: [null] },
        { key: "material_staff", name: "物资员", projectIds: [projectA.id, projectB.id] },
        { key: "material_director", name: "物资主管", projectIds: [null] }
      ];

      const users: Record<string, { id: string; phone: string; name: string; token: string }> = {};
      for (const [index, spec] of roleSpecs.entries()) {
        const phone = `186${String(20000000 + index * 137 + (Number.parseInt(suffix.slice(0, 4), 16) % 90)).slice(0, 8)}`;
        const user = await ownerDb.user.create({
          data: {
            name: `W2${spec.name}`,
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
        for (const pid of spec.projectIds) {
          await ownerDb.userPosition.create({
            data: { userId: user.id, positionId: pos.id, projectId: pid }
          });
          if (pid) {
            await ownerDb.projectMember.create({
              data: { projectId: pid, userId: user.id, positionKey: spec.key }
            });
          }
        }
        const login = await request("/auth/login", "POST", { phone, password });
        expect(login.status).toBe(201);
        const token = (login.body.tokens as { accessToken: string }).accessToken;
        users[spec.key] = { id: user.id, phone, name: user.name, token };
        if (
          [
            "project_manager",
            "contract_director",
            "finance_director",
            "comprehensive_director",
            "deputy_general_manager",
            "chairman",
            "material_director"
          ].includes(spec.key)
        ) {
          const sig = new FormData();
          sig.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), "sig.png");
          expect((await request("/me/signature/canvas", "POST", sig, token)).status).toBe(201);
        }
      }

      // Seed construction enterprise & participating company on both projects
      const affiliate = await ownerDb.businessParty.create({
        data: {
          name: `W2施工企业-${suffix}`,
          normalizedName: `w2-aff-${suffix}`,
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
      await ownerDb.companyEntityVersion.create({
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
      for (const pid of [projectA.id, projectB.id]) {
        await ownerDb.projectAffiliateAssignment.create({
          data: {
            projectId: pid,
            businessPartyId: affiliate.id,
            businessPartyVersionId: affiliateVer.id,
            affiliateNameSnapshot: affiliate.name,
            affiliateCreditCodeSnapshot: affiliate.unifiedSocialCreditCode,
            effectiveFrom: new Date("2026-01-01"),
            changeReason: "Wave 2 PG16 配置",
            assignedByUserId: users.chairman.id
          }
        });
        await ownerDb.projectParticipatingCompany.create({
          data: {
            projectId: pid,
            companyEntityId: companyA.id,
            companyEntityVersionId: companyAVer.id,
            companyNameSnapshot: companyA.name,
            companyCreditCodeSnapshot: companyA.unifiedSocialCreditCode,
            effectiveFrom: new Date("2026-01-01"),
            changeReason: "Wave 2 PG16 配置",
            addedByUserId: users.chairman.id
          }
        });
      }

      const seedFileObject = async (uploaderId: string, objectKey: string, name = "doc.png") =>
        ownerDb.fileObject.create({
          data: {
            bucket: "local",
            objectKey,
            originalName: name,
            mimeType: name.endsWith(".pdf") ? "application/pdf" : "image/png",
            sizeBytes: ONE_PIXEL_PNG.length,
            contentSha256: PNG_SHA256,
            storageStatus: "active",
            uploadedByUserId: uploaderId
          }
        });

      const seedContract = async (
        projectId: string,
        code: string,
        settlementMode: "direct_payment" | "settlement_required"
      ) => {
        const contract = await ownerDb.contract.create({
          data: {
            code,
            projectId,
            name: `合同-${code}`,
            counterparty: `供应商-${code}`,
            contractTypeKey: "generic_contract",
            ownerUserId: users.contract_staff.id
          }
        });
        const version = await ownerDb.contractVersion.create({
          data: {
            contractId: contract.id,
            versionNo: 1,
            changeType: "original",
            status: "effective",
            amountCents: 2000000n,
            draftData: {},
            templateSnapshot: {},
            clauseSnapshot: {},
            effectiveAt: new Date("2026-10-01"),
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: companyA.id,
            companyEntityNameSnapshot: companyA.name,
            companyEntityCreditCodeSnapshot: companyA.unifiedSocialCreditCode!,
            settlementMode,
            settlementModeSource: "contract_director",
            settlementModeConfirmedAt: new Date("2026-10-01"),
            settlementModeConfirmedByUserId: users.contract_director.id
          }
        });
        const terms = await ownerDb.paymentTermsVersion.create({
          data: {
            contractId: contract.id,
            contractVersionId: version.id,
            versionNo: 1,
            status: "effective",
            originalText: "预付50%，完工付50%"
          }
        });
        await ownerDb.paymentTermsStage.create({
          data: {
            paymentTermsVersionId: terms.id,
            name: "预付款",
            stageType: "advance",
            basis: "contract_amount",
            ratioBps: 5000,
            triggerAnchor: "contract_effective",
            triggerEvent: "contract_effective",
            dueDays: 0,
            originalText: "生效后预付50%"
          }
        });
        return { contract, version, terms };
      };

      const cA1 = await seedContract(projectA.id, `HT-W2A1-${suffix}`, "direct_payment");
      const cA2 = await seedContract(projectA.id, `HT-W2A2-${suffix}`, "settlement_required");
      const cA3 = await seedContract(projectA.id, `HT-W2A3-${suffix}`, "settlement_required");
      const cB1 = await seedContract(projectB.id, `HT-W2B1-${suffix}`, "settlement_required");

      // =========================================================================
      // 1. PaymentRequest: withdraw via Approval Center -> cross-contract &
      //    cross-project PATCH /payments/:id/draft -> snapshot refresh ->
      //    approved immutability enforced by #418 DB trigger!
      // =========================================================================
      const createPayRes = await request(
        "/payments",
        "POST",
        {
          code: `FK-W2-${suffix}`,
          contractVersionId: cA1.version.id,
          paymentTermsVersionId: cA1.terms.id,
          sourceType: "contract_advance",
          requestedAmountCents: "30000",
          paymentMatter: "Wave2跨合同付款草稿测试",
          amountCalculationExplanation: "按合同A1预付"
        },
        users.contract_staff.token
      );
      expect({ status: createPayRes.status, body: createPayRes.status === 201 ? "ok" : createPayRes.body }).toEqual({
        status: 201,
        body: "ok"
      });
      const paymentId = String(createPayRes.body.id);
      const payRound1 = await ownerDb.approvalInstance.findFirstOrThrow({
        where: { businessType: "payment_request", businessId: paymentId, status: "in_progress" }
      });

      // Withdraw via Approval Center unified endpoint!
      const acPayWd = await request(
        `/approval-progress/${payRound1.id}/withdraw`,
        "POST",
        { reason: "审批中心撤回换合同" },
        users.contract_staff.token
      );
      expect({ status: acPayWd.status, body: acPayWd.status === 201 ? "ok" : acPayWd.body }).toEqual({
        status: 201,
        body: "ok"
      });
      const payAfterWd = await ownerDb.paymentRequest.findUniqueOrThrow({ where: { id: paymentId } });
      expect(payAfterWd.status).toBe("draft");

      // PATCH /payments/:id/draft switching contract & project (cA1/projectA -> cB1/projectB)!
      const patchPayDraft = await request(
        `/payments/${paymentId}/draft`,
        "PATCH",
        {
          expectedUpdatedAt: payAfterWd.updatedAt.toISOString(),
          projectId: projectB.id,
          contractVersionId: cB1.version.id,
          paymentTermsVersionId: cB1.terms.id,
          sourceType: "contract_advance",
          requestedAmountCents: "45000",
          paymentMatter: "已切换至项目B合同B1",
          amountCalculationExplanation: "更新合同与金额"
        },
        users.contract_staff.token
      );
      expect({ status: patchPayDraft.status, body: patchPayDraft.status === 200 ? "ok" : patchPayDraft.body }).toEqual({
        status: 200,
        body: "ok"
      });
      const payAfterSwitch = await ownerDb.paymentRequest.findUniqueOrThrow({ where: { id: paymentId } });
      expect(payAfterSwitch.projectId).toBe(projectB.id);
      expect(payAfterSwitch.contractId).toBe(cB1.contract.id);
      expect(payAfterSwitch.contractVersionId).toBe(cB1.version.id);
      expect(payAfterSwitch.requestedAmountCents).toBe(45000n);

      // Resubmit & verify approved payment is hard-locked at DB trigger level!
      const payResub = await request(
        `/payments/${paymentId}/revision-submission`,
        "POST",
        {
          expectedUpdatedAt: payAfterSwitch.updatedAt.toISOString(),
          projectId: projectB.id,
          contractVersionId: cB1.version.id,
          paymentTermsVersionId: cB1.terms.id,
          sourceType: "contract_advance",
          requestedAmountCents: "45000",
          paymentMatter: "重提项目B合同B1",
          amountCalculationExplanation: "重提确认"
        },
        users.contract_staff.token
      );
      expect(payResub.status).toBe(201);
      const payApproved = await ownerDb.paymentRequest.update({
        where: { id: paymentId },
        data: { status: "approved_pending_payment", approvedAmountCents: 45000n }
      });
      // HTTP PATCH /payments/:id/draft must reject already-approved payment with 409!
      const patchApprovedPay = await request(
        `/payments/${paymentId}/draft`,
        "PATCH",
        {
          expectedUpdatedAt: payApproved.updatedAt.toISOString(),
          requestedAmountCents: "46000",
          paymentMatter: "试图篡改已批付款",
          amountCalculationExplanation: "不应允许"
        },
        users.contract_staff.token
      );
      expect(patchApprovedPay.status).toBe(409);
      // #418 DB trigger jg_guard_payment_text_agreement_v1 must block mutating contractDueBasis on approved payment!
      await expect(
        ownerDb.$executeRaw`UPDATE "PaymentRequest" SET "contractDueBasis" = 'payment_terms_text' WHERE "id" = ${paymentId}`
      ).rejects.toThrow(/付款申请冻结的合同约定不可变更/);

      // Verifier regression #1: approval_rejected -> PATCH /draft -> GET still has revisionSubmissionContext & actions -> 2nd PATCH /draft -> POST /revision-submission!
      const rejPayCreate = await request(
        "/payments",
        "POST",
        {
          code: `FK-W2-REJ-${suffix}`,
          contractVersionId: cA1.version.id,
          paymentTermsVersionId: cA1.terms.id,
          sourceType: "contract_advance",
          requestedAmountCents: "20000",
          paymentMatter: "驳回后再暂存回归测试",
          amountCalculationExplanation: "初始金额"
        },
        users.contract_staff.token
      );
      expect(rejPayCreate.status).toBe(201);
      const rejPayId = String(rejPayCreate.body.id);
      const rejPayRound = await ownerDb.approvalInstance.findFirstOrThrow({
        where: { businessType: "payment_request", businessId: rejPayId, status: "in_progress" }
      });
      await ownerDb.approvalInstance.update({
        where: { id: rejPayRound.id },
        data: { status: "rejected" }
      });
      await ownerDb.approvalActionLog.create({
        data: {
          approvalInstanceId: rejPayRound.id,
          actorUserId: users.project_manager.id,
          action: "reject",
          approvedRoleKey: "project_manager",
          comment: "金额需调整"
        }
      });
      const rejPayRow = await ownerDb.paymentRequest.update({
        where: { id: rejPayId },
        data: { status: "approval_rejected", approvedAmountCents: null }
      });
      // First PATCH /draft converts approval_rejected -> draft
      const rejPatch1 = await request(
        `/payments/${rejPayId}/draft`,
        "PATCH",
        {
          expectedUpdatedAt: rejPayRow.updatedAt.toISOString(),
          requestedAmountCents: "21000",
          paymentMatter: "驳回后首次暂存草稿",
          amountCalculationExplanation: "首次修改"
        },
        users.contract_staff.token
      );
      expect({ status: rejPatch1.status, body: rejPatch1.status === 200 ? "ok" : rejPatch1.body }).toEqual({
        status: 200,
        body: "ok"
      });
      // GET detail must STILL expose revisionSubmissionContext, revise_and_submit, and abandon_application!
      const rejDetail = await request(`/payments/${rejPayId}`, "GET", undefined, users.contract_staff.token);
      expect(rejDetail.status).toBe(200);
      expect(rejDetail.body.revisionSubmissionContext).toBeDefined();
      expect(rejDetail.body.availableActionKeys).toEqual(
        expect.arrayContaining(["revise_and_submit", "abandon_application"])
      );
      const rejAfterPatch1 = await ownerDb.paymentRequest.findUniqueOrThrow({ where: { id: rejPayId } });
      expect(rejAfterPatch1.status).toBe("draft");
      // Second PATCH /draft must NOT deadlock with 409!
      const rejPatch2 = await request(
        `/payments/${rejPayId}/draft`,
        "PATCH",
        {
          expectedUpdatedAt: rejAfterPatch1.updatedAt.toISOString(),
          requestedAmountCents: "22000",
          paymentMatter: "驳回后二次暂存草稿",
          amountCalculationExplanation: "二次修改"
        },
        users.contract_staff.token
      );
      expect({ status: rejPatch2.status, body: rejPatch2.status === 200 ? "ok" : rejPatch2.body }).toEqual({
        status: 200,
        body: "ok"
      });
      const rejAfterPatch2 = await ownerDb.paymentRequest.findUniqueOrThrow({ where: { id: rejPayId } });
      // POST /revision-submission must succeed with 201!
      const rejResub = await request(
        `/payments/${rejPayId}/revision-submission`,
        "POST",
        {
          expectedUpdatedAt: rejAfterPatch2.updatedAt.toISOString(),
          requestedAmountCents: "22000",
          paymentMatter: "驳回草稿重提审批",
          amountCalculationExplanation: "确认重提"
        },
        users.contract_staff.token
      );
      expect({ status: rejResub.status, body: rejResub.status === 201 ? "ok" : rejResub.body }).toEqual({
        status: 201,
        body: "ok"
      });

      // =========================================================================
      // 2. SignedContractSettlement: same-project contract switch keeps
      //    attachment; cross-project switch clears old-project attachment!
      // =========================================================================
      const ssFileForm = new FormData();
      ssFileForm.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), "signed-settlement.png");
      const ssUpload = await request(
        `/projects/${projectA.id}/signed-contract-settlements/files`,
        "POST",
        ssFileForm,
        users.contract_staff.token
      );
      expect(ssUpload.status).toBe(201);
      const ssFileId = String(ssUpload.body.fileId ?? ssUpload.body.id);

      const ssCreate = await request(
        `/projects/${projectA.id}/signed-contract-settlements`,
        "POST",
        {
          contractId: cA2.contract.id,
          contractKind: "downstream",
          number: `JS-W2-${suffix}`,
          amountYuan: "12000.00",
          fileIds: [ssFileId]
        },
        users.contract_staff.token
      );
      expect({ status: ssCreate.status, body: ssCreate.status === 201 ? "ok" : ssCreate.body }).toEqual({
        status: 201,
        body: "ok"
      });
      const ssId = String(ssCreate.body.id);

      // Same-project contract switch (cA2 -> cA3): keeps attachment!
      const ssSameProj = await request(
        `/projects/${projectA.id}/signed-contract-settlements/${ssId}`,
        "PATCH",
        {
          contractId: cA3.contract.id,
          contractKind: "downstream",
          revision: Number(ssCreate.body.revision),
          number: `JS-W2-${suffix}`,
          amountYuan: "15000.00",
          fileIds: [ssFileId]
        },
        users.contract_staff.token
      );
      expect({ status: ssSameProj.status, body: ssSameProj.status === 200 ? "ok" : ssSameProj.body }).toEqual({
        status: 200,
        body: "ok"
      });
      expect(await ownerDb.signedContractSettlementAttachment.count({ where: { settlementId: ssId } })).toBe(1);

      // Cross-project switch (projectA/cA2 -> projectB/cB1): clears old projectA attachment!
      const ssCrossProj = await request(
        `/projects/${projectA.id}/signed-contract-settlements/${ssId}`,
        "PATCH",
        {
          targetProjectId: projectB.id,
          contractId: cB1.contract.id,
          contractKind: "downstream",
          revision: Number(ssSameProj.body.revision),
          number: `JS-W2-${suffix}`,
          amountYuan: "18000.00",
          fileIds: []
        },
        users.contract_staff.token
      );
      expect({ status: ssCrossProj.status, body: ssCrossProj.status === 200 ? "ok" : ssCrossProj.body }).toEqual({
        status: 200,
        body: "ok"
      });
      const ssRowAfterCross = await ownerDb.signedContractSettlement.findUniqueOrThrow({ where: { id: ssId } });
      expect(ssRowAfterCross.projectId).toBe(projectB.id);
      expect(ssRowAfterCross.contractId).toBe(cB1.contract.id);
      expect(await ownerDb.signedContractSettlementAttachment.count({ where: { settlementId: ssId } })).toBe(0);

      // =========================================================================
      // 3. ContractWorkCompletion: withdraw via Approval Center (calls DB
      //    jg_contract_work_completion_approval_v1 'withdraw') -> draft ->
      //    edit -> resubmit -> Node 0 approves -> withdraw blocked (409)!
      // =========================================================================
      const cwcCreate = await request(
        `/contracts/${cA1.version.id}/work-completion-drafts`,
        "POST",
        { work: "一期主体完工", amountYuan: "25000.00", requestKey: `cwc-${suffix}` },
        users.contract_staff.token
      );
      expect({ status: cwcCreate.status, body: cwcCreate.status === 201 ? "ok" : cwcCreate.body }).toEqual({
        status: 201,
        body: "ok"
      });
      const cwcId = String(cwcCreate.body.id);
      const cwcSub1 = await request(
        `/contracts/${cA1.version.id}/work-completions/${cwcId}/submission`,
        "POST",
        {},
        users.contract_staff.token
      );
      expect(cwcSub1.status).toBe(201);
      const cwcRound1 = await ownerDb.approvalInstance.findFirstOrThrow({
        where: { businessType: "contract_work_completion", businessId: cwcId, status: "in_progress" }
      });

      // Withdraw via Approval Center!
      const cwcAcWd = await request(
        `/approval-progress/${cwcRound1.id}/withdraw`,
        "POST",
        { reason: "履约金额需调整" },
        users.contract_staff.token
      );
      expect({ status: cwcAcWd.status, body: cwcAcWd.status === 201 ? "ok" : cwcAcWd.body }).toEqual({
        status: 201,
        body: "ok"
      });
      expect((await ownerDb.contractWorkCompletion.findUniqueOrThrow({ where: { id: cwcId } })).status).toBe("draft");
      expect((await ownerDb.approvalInstance.findUniqueOrThrow({ where: { id: cwcRound1.id } })).status).toBe("withdrawn");

      // Edit draft & resubmit -> Node 0 approves -> withdraw blocked (409)!
      const cwcEdit = await request(
        `/contracts/${cA1.version.id}/work-completions/${cwcId}`,
        "PATCH",
        { work: "一期主体完工（修订）", amountYuan: "26000.00" },
        users.contract_staff.token
      );
      expect(cwcEdit.status).toBe(200);
      const cwcSub2 = await request(
        `/contracts/${cA1.version.id}/work-completions/${cwcId}/submission`,
        "POST",
        {},
        users.contract_staff.token
      );
      expect(cwcSub2.status).toBe(201);
      const cwcRound2 = await ownerDb.approvalInstance.findFirstOrThrow({
        where: { businessType: "contract_work_completion", businessId: cwcId, status: "in_progress" }
      });
      expect(cwcRound2.id).not.toBe(cwcRound1.id);
      const cwcNodes = cwcRound2.frozenNodes as Array<{ roleKeys: string[] }>;
      const cwcNode0Role = cwcNodes[0]!.roleKeys[0]!;
      const cwcApprove0 = await request(
        `/contracts/${cA1.version.id}/work-completions/${cwcId}/approval`,
        "POST",
        { decision: "approve", dutyIndex: 0, approvalInstanceId: cwcRound2.id },
        users[cwcNode0Role]!.token
      );
      expect({ status: cwcApprove0.status, body: cwcApprove0.status === 201 ? "ok" : cwcApprove0.body }).toEqual({
        status: 201,
        body: "ok"
      });
      // Blocked both directly and via Approval Center!
      expect(
        (
          await request(
            `/contracts/${cA1.version.id}/work-completions/${cwcId}/withdrawal`,
            "POST",
            {},
            users.contract_staff.token
          )
        ).status
      ).toBe(409);
      expect(
        (
          await request(
            `/approval-progress/${cwcRound2.id}/withdraw`,
            "POST",
            {},
            users.contract_staff.token
          )
        ).status
      ).toBe(409);

      // =========================================================================
      // 4. TemporaryContractAdvance & TemporaryContractAdvanceExpenseConversion:
      //    withdraw -> draft -> edit -> resubmit -> node 0 approve blocks withdraw
      //    + abandon -> abandoned!
      // =========================================================================
      const tcaFileForm = new FormData();
      tcaFileForm.append("projectId", projectA.id);
      tcaFileForm.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), "tca.png");
      const tcaUpload = await request(
        "/temporary-contract-advances/attachment-uploads",
        "POST",
        tcaFileForm,
        users.contract_staff.token
      );
      expect({ status: tcaUpload.status, body: tcaUpload.status === 201 ? "ok" : tcaUpload.body }).toEqual({
        status: 201,
        body: "ok"
      });
      const tcaFileId = String(tcaUpload.body.id);

      const tcaCreate = await request(
        "/temporary-contract-advances",
        "POST",
        {
          projectId: projectA.id,
          payerCompanyEntityId: companyA.id,
          payeeName: "临时急付收款方",
          expectedContractSummary: "待补消防工程合同",
          urgencyReason: "紧急进场材料垫付",
          expectedSignDate: "2026-12-30",
          requestedAmountCents: "50000",
          attachmentFileIds: [tcaFileId]
        },
        users.contract_staff.token
      );
      expect({ status: tcaCreate.status, body: tcaCreate.status === 201 ? "ok" : tcaCreate.body }).toEqual({
        status: 201,
        body: "ok"
      });
      const tcaId = String((tcaCreate.body.item as { id?: string } | undefined)?.id ?? tcaCreate.body.id);
      const tcaRound1 = await ownerDb.approvalInstance.findFirstOrThrow({
        where: { businessType: "temporary_contract_advance", businessId: tcaId, status: "in_progress" }
      });

      // Withdraw via Approval Center -> lands in draft!
      expect(
        (await request(`/approval-progress/${tcaRound1.id}/withdraw`, "POST", {}, users.contract_staff.token)).status
      ).toBe(201);
      const tcaAfterWd = await ownerDb.temporaryContractAdvance.findUniqueOrThrow({ where: { id: tcaId } });
      expect(tcaAfterWd.status).toBe("draft");

      // Edit draft (switch projectA -> projectB, change amount) -> resubmit -> Node 0 approves -> withdraw blocked!
      const tcaPatch = await request(
        `/temporary-contract-advances/${tcaId}/draft`,
        "PATCH",
        {
          expectedUpdatedAt: tcaAfterWd.updatedAt.toISOString(),
          projectId: projectB.id,
          payerCompanyEntityId: companyA.id,
          payeeName: "临时急付收款方B",
          expectedContractSummary: "待补消防工程合同（修订）",
          urgencyReason: "紧急进场材料垫付（修订）",
          expectedSignDate: "2026-12-31",
          requestedAmountCents: "60000",
          attachmentFileIds: [tcaFileId]
        },
        users.contract_staff.token
      );
      expect({ status: tcaPatch.status, body: tcaPatch.status === 200 ? "ok" : tcaPatch.body }).toEqual({
        status: 200,
        body: "ok"
      });
      const tcaUpdated = await ownerDb.temporaryContractAdvance.findUniqueOrThrow({ where: { id: tcaId } });
      expect(tcaUpdated.projectId).toBe(projectB.id);
      const tcaResub = await request(
        `/temporary-contract-advances/${tcaId}/revision-submission`,
        "POST",
        {
          expectedUpdatedAt: tcaUpdated.updatedAt.toISOString(),
          projectId: projectB.id,
          payerCompanyEntityId: companyA.id,
          payeeName: "临时急付收款方B",
          expectedContractSummary: "待补消防工程合同（重提）",
          urgencyReason: "重提审批",
          expectedSignDate: "2026-12-31",
          requestedAmountCents: "60000",
          attachmentFileIds: [tcaFileId]
        },
        users.contract_staff.token
      );
      expect(tcaResub.status).toBe(201);
      const tcaRound2 = await ownerDb.approvalInstance.findFirstOrThrow({
        where: { businessType: "temporary_contract_advance", businessId: tcaId, status: "in_progress" }
      });
      const tcaAfterResub = await ownerDb.temporaryContractAdvance.findUniqueOrThrow({ where: { id: tcaId } });
      const tcaApprove0 = await request(
        `/temporary-contract-advances/${tcaId}/approval`,
        "POST",
        {
          decision: "approve",
          expectedUpdatedAt: tcaAfterResub.updatedAt.toISOString(),
          expectedApprovalInstanceId: tcaRound2.id,
          expectedNodeIndex: 0,
          expectedApprovalUpdatedAt: tcaRound2.updatedAt.toISOString()
        },
        users.project_manager.token
      );
      expect({ status: tcaApprove0.status, body: tcaApprove0.status === 201 ? "ok" : tcaApprove0.body }).toEqual({
        status: 201,
        body: "ok"
      });
      expect(
        (await request(`/approval-progress/${tcaRound2.id}/withdraw`, "POST", {}, users.contract_staff.token)).status
      ).toBe(409);

      // TemporaryContractAdvanceExpenseConversion full cycle (seed paid advance -> conversion -> withdraw -> edit -> resubmit -> approve blocks -> 2nd conversion abandon)
      const paidTca = await ownerDb.temporaryContractAdvance.create({
        data: {
          code: `ZFK-PAID-${suffix}`,
          projectId: projectA.id,
          payerCompanyEntityId: companyA.id,
          payerCompanyEntityVersionId: companyAVer.id,
          payerCompanyNameSnapshot: companyA.name,
          payerCompanyCreditCodeSnapshot: companyA.unifiedSocialCreditCode!,
          payeeNameSnapshot: "已付暂付收款方",
          payeeNormalizedName: "已付暂付收款方",
          expectedContractSummary: "拟签补充协议",
          urgencyReason: "历史已付急付",
          expectedSignDate: new Date("2026-12-20"),
          requestedAmountCents: 100000n,
          approvedAmountCents: 100000n,
          paidAmountCents: 100000n,
          status: "paid_open",
          applicantUserId: users.contract_staff.id
        }
      });
      const convCreate = await request(
        `/temporary-contract-advances/${paidTca.id}/expense-conversions`,
        "POST",
        {
          expectedUpdatedAt: paidTca.updatedAt.toISOString(),
          idempotencyKey: randomUUID(),
          amountCents: "30000",
          costCategoryCode: "temporary_service",
          reason: "无法补签，转无合同费用"
        },
        users.contract_director.token
      );
      expect({ status: convCreate.status, body: convCreate.status === 201 ? "ok" : convCreate.body }).toEqual({
        status: 201,
        body: "ok"
      });
      const convId = String((convCreate.body.conversion as { id?: string } | undefined)?.id ?? convCreate.body.id);
      const convRound1 = await ownerDb.approvalInstance.findFirstOrThrow({
        where: {
          businessType: "temporary_contract_advance_expense_conversion",
          businessId: convId,
          status: "in_progress"
        }
      });
      // Withdraw via Approval Center!
      expect(
        (await request(`/approval-progress/${convRound1.id}/withdraw`, "POST", { reason: "修改转费用金额" }, users.contract_director.token)).status
      ).toBe(201);
      const convAfterWd = await ownerDb.temporaryContractAdvanceExpenseConversion.findUniqueOrThrow({ where: { id: convId } });
      expect(convAfterWd.status).toBe("draft");
      // Edit draft -> resubmit -> Node 0 approves -> withdraw blocked (409)!
      const convPatch = await request(
        `/temporary-contract-advances/${paidTca.id}/expense-conversions/${convId}/draft`,
        "PATCH",
        {
          expectedConversionUpdatedAt: convAfterWd.updatedAt.toISOString(),
          amountCents: "35000",
          costCategoryCode: "temporary_service",
          reason: "修改后转无合同费用"
        },
        users.contract_director.token
      );
      expect(convPatch.status).toBe(200);
      const convUpdated = await ownerDb.temporaryContractAdvanceExpenseConversion.findUniqueOrThrow({ where: { id: convId } });
      const convResub = await request(
        `/temporary-contract-advances/${paidTca.id}/expense-conversions/${convId}/resubmission`,
        "POST",
        { expectedConversionUpdatedAt: convUpdated.updatedAt.toISOString() },
        users.contract_director.token
      );
      expect(convResub.status).toBe(201);
      const convAfterResub = await ownerDb.temporaryContractAdvanceExpenseConversion.findUniqueOrThrow({ where: { id: convId } });
      const convRound2 = await ownerDb.approvalInstance.findFirstOrThrow({
        where: {
          businessType: "temporary_contract_advance_expense_conversion",
          businessId: convId,
          status: "in_progress"
        }
      });
      const convNodes = convRound2.frozenNodes as Array<{ roleKeys: string[] }>;
      const convNode0Role = convNodes[0]!.roleKeys[0]!;
      expect(
        (
          await request(
            `/temporary-contract-advances/${paidTca.id}/expense-conversions/${convId}/approval`,
            "POST",
            {
              decision: "approve",
              expectedConversionUpdatedAt: convAfterResub.updatedAt.toISOString(),
              expectedApprovalInstanceId: convRound2.id,
              expectedNodeIndex: 0,
              expectedApprovalUpdatedAt: convRound2.updatedAt.toISOString()
            },
            users[convNode0Role]!.token
          )
        ).status
      ).toBe(201);
      expect(
        (await request(`/approval-progress/${convRound2.id}/withdraw`, "POST", {}, users.contract_director.token)).status
      ).toBe(409);

      // Second conversion: withdraw -> abandon -> abandoned!
      const paidTcaLatest = await ownerDb.temporaryContractAdvance.findUniqueOrThrow({ where: { id: paidTca.id } });
      const conv2Create = await request(
        `/temporary-contract-advances/${paidTca.id}/expense-conversions`,
        "POST",
        {
          expectedUpdatedAt: paidTcaLatest.updatedAt.toISOString(),
          idempotencyKey: randomUUID(),
          amountCents: "10000",
          costCategoryCode: "temporary_service",
          reason: "测试放弃转费用"
        },
        users.contract_director.token
      );
      expect(conv2Create.status).toBe(201);
      const conv2Id = String((conv2Create.body.conversion as { id?: string } | undefined)?.id ?? conv2Create.body.id);
      const conv2Round = await ownerDb.approvalInstance.findFirstOrThrow({
        where: {
          businessType: "temporary_contract_advance_expense_conversion",
          businessId: conv2Id,
          status: "in_progress"
        }
      });
      expect(
        (await request(`/approval-progress/${conv2Round.id}/withdraw`, "POST", {}, users.contract_director.token)).status
      ).toBe(201);
      const conv2AfterWd = await ownerDb.temporaryContractAdvanceExpenseConversion.findUniqueOrThrow({ where: { id: conv2Id } });
      const conv2Abandon = await request(
        `/temporary-contract-advances/${paidTca.id}/expense-conversions/${conv2Id}/abandonment`,
        "POST",
        { expectedConversionUpdatedAt: conv2AfterWd.updatedAt.toISOString(), reason: "取消转费用" },
        users.contract_director.token
      );
      expect(conv2Abandon.status).toBe(201);
      expect(
        (await ownerDb.temporaryContractAdvanceExpenseConversion.findUniqueOrThrow({ where: { id: conv2Id } })).status
      ).toBe("abandoned");

      // =========================================================================
      // 5. ProjectFinancingQuota & ProjectSettlementExceptionQuota:
      //    withdraw via Approval Center -> draft -> edit -> resubmit ->
      //    node 0 approve blocks withdraw -> 2nd quota withdraw -> abandon!
      // =========================================================================
      const seedFinancingQuota = async (tag: string) => {
        const fqFile = await seedFileObject(users.finance_director.id, `wave2/fq-${tag}-${suffix}.png`);
        const fq = await ownerDb.projectFinancingQuota.create({
          data: {
            projectId: projectA.id,
            amountCents: 500000n,
            reason: `垫资额度-${tag}`,
            validUntil: new Date("2027-06-30"),
            attachmentFileId: fqFile.id,
            attachmentFileSha256Snapshot: PNG_SHA256,
            requestedByUserId: users.finance_director.id,
            requestedByRoleKey: "finance_director",
            requestIdempotencyKey: randomUUID(),
            requestFingerprint: createHash("sha256").update(`fq-${tag}-${suffix}`).digest("hex"),
            status: "approval_pending"
          }
        });
        const inst = await ownerDb.approvalInstance.create({
          data: {
            flowType: "project_financing_quota.approve",
            businessType: "project_financing_quota",
            businessId: fq.id,
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: [
              {
                name: "财务主管审批",
                mode: "any",
                roleKeys: ["finance_director"],
                approvedRoleKeys: [],
                protocolVersion: 1,
                executionMode: "serial"
              },
              {
                name: "董事长/总经理审批",
                mode: "any",
                roleKeys: ["chairman", "general_manager"],
                approvedRoleKeys: [],
                protocolVersion: 1,
                executionMode: "serial"
              }
            ],
            applicantUserId: users.finance_director.id
          }
        });
        return { fq, inst };
      };

      const fq1 = await seedFinancingQuota("Q1");
      // Withdraw via Approval Center!
      const fq1Wd = await request(
        `/approval-progress/${fq1.inst.id}/withdraw`,
        "POST",
        { reason: "调整垫资额度" },
        users.finance_director.token
      );
      expect({ status: fq1Wd.status, body: fq1Wd.status === 201 ? "ok" : fq1Wd.body }).toEqual({
        status: 201,
        body: "ok"
      });
      expect((await ownerDb.projectFinancingQuota.findUniqueOrThrow({ where: { id: fq1.fq.id } })).status).toBe("draft");

      // Edit draft -> resubmit -> simulate Node 0 approve -> withdraw blocked (409)!
      expect(
        (
          await request(
            `/projects/${projectA.id}/financing-quotas/${fq1.fq.id}/draft`,
            "PATCH",
            { amountCents: "650000", reason: "调整后垫资额度", validUntil: "2027-12-31" },
            users.finance_director.token
          )
        ).status
      ).toBe(200);
      const fq1Resub = await request(
        `/projects/${projectA.id}/financing-quotas/${fq1.fq.id}/resubmission`,
        "POST",
        {},
        users.finance_director.token
      );
      expect(fq1Resub.status).toBe(201);
      const fq1Round2 = await ownerDb.approvalInstance.findFirstOrThrow({
        where: { businessType: "project_financing_quota", businessId: fq1.fq.id, status: "in_progress" }
      });
      expect(fq1Round2.id).not.toBe(fq1.inst.id);
      await ownerDb.approvalActionLog.create({
        data: {
          approvalInstanceId: fq1Round2.id,
          actorUserId: users.finance_director.id,
          action: "approve",
          approvedRoleKey: "finance_director"
        }
      });
      expect(
        (await request(`/approval-progress/${fq1Round2.id}/withdraw`, "POST", {}, users.finance_director.token)).status
      ).toBe(409);

      // Second financing quota: withdraw -> abandon -> abandoned!
      const fq2 = await seedFinancingQuota("Q2");
      expect(
        (await request(`/approval-progress/${fq2.inst.id}/withdraw`, "POST", {}, users.finance_director.token)).status
      ).toBe(201);
      expect(
        (
          await request(
            `/projects/${projectA.id}/financing-quotas/${fq2.fq.id}/abandonment`,
            "POST",
            { reason: "不再需要垫资" },
            users.finance_director.token
          )
        ).status
      ).toBe(201);
      expect((await ownerDb.projectFinancingQuota.findUniqueOrThrow({ where: { id: fq2.fq.id } })).status).toBe("abandoned");

      // ProjectSettlementExceptionQuota full cycle
      const seedSeq = async (tag: string) => {
        const seqFile = await seedFileObject(users.contract_staff.id, `wave2/seq-${tag}-${suffix}.png`);
        const seq = await ownerDb.projectSettlementExceptionQuota.create({
          data: {
            projectId: projectA.id,
            contractId: cA1.contract.id,
            amountCents: 120000n,
            reason: `超结算例外-${tag}`,
            validUntil: new Date("2027-06-30"),
            attachmentFileId: seqFile.id,
            requestedByUserId: users.contract_staff.id,
            status: "approval_pending"
          }
        });
        const inst = await ownerDb.approvalInstance.create({
          data: {
            flowType: "settlement_exception_quota.approve",
            businessType: "project_settlement_exception_quota",
            businessId: seq.id,
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: [
              {
                name: "财务主管审批",
                mode: "any",
                roleKeys: ["finance_director"],
                approvedRoleKeys: [],
                protocolVersion: 1,
                executionMode: "serial"
              }
            ],
            applicantUserId: users.contract_staff.id
          }
        });
        return { seq, inst };
      };
      const seq1 = await seedSeq("S1");
      expect(
        (await request(`/approval-progress/${seq1.inst.id}/withdraw`, "POST", {}, users.contract_staff.token)).status
      ).toBe(201);
      expect((await ownerDb.projectSettlementExceptionQuota.findUniqueOrThrow({ where: { id: seq1.seq.id } })).status).toBe("draft");
      expect(
        (
          await request(
            `/projects/${projectA.id}/settlement-exception-quotas/${seq1.seq.id}/draft`,
            "PATCH",
            { contractId: cA2.contract.id, amountCents: "180000", reason: "修改例外额度" },
            users.contract_staff.token
          )
        ).status
      ).toBe(200);
      expect(
        (
          await request(
            `/projects/${projectA.id}/settlement-exception-quotas/${seq1.seq.id}/resubmission`,
            "POST",
            {},
            users.contract_staff.token
          )
        ).status
      ).toBe(201);
      const seq1Round2 = await ownerDb.approvalInstance.findFirstOrThrow({
        where: { businessType: "project_settlement_exception_quota", businessId: seq1.seq.id, status: "in_progress" }
      });
      await ownerDb.approvalActionLog.create({
        data: {
          approvalInstanceId: seq1Round2.id,
          actorUserId: users.finance_director.id,
          action: "approve",
          approvedRoleKey: "finance_director"
        }
      });
      expect(
        (await request(`/approval-progress/${seq1Round2.id}/withdraw`, "POST", {}, users.contract_staff.token)).status
      ).toBe(409);

      const seq2 = await seedSeq("S2");
      expect(
        (await request(`/approval-progress/${seq2.inst.id}/withdraw`, "POST", {}, users.contract_staff.token)).status
      ).toBe(201);
      expect(
        (
          await request(
            `/projects/${projectA.id}/settlement-exception-quotas/${seq2.seq.id}/abandonment`,
            "POST",
            { reason: "放弃例外额度" },
            users.contract_staff.token
          )
        ).status
      ).toBe(201);
      expect((await ownerDb.projectSettlementExceptionQuota.findUniqueOrThrow({ where: { id: seq2.seq.id } })).status).toBe("abandoned");

      // Verifier regression #2: ProjectSettlementExceptionQuota real PG16 concurrency races + inactive project guard!
      const { ProjectService } = await import("../project/project.service");
      const seqRace1 = await seedSeq("RACE-APP-WD");
      const [seqApproveRace, seqWithdrawRace] = await Promise.all([
        app
          .get(ProjectService)
          .reviewSettlementExceptionQuota(projectA.id, seqRace1.seq.id, users.finance_director.id, {
            decision: "approve",
            confirmationPassword: password
          })
          .then(
            () => ({ status: 201 as const }),
            (err: { getStatus?: () => number }) => ({ status: err?.getStatus?.() ?? 409 })
          ),
        request(`/approval-progress/${seqRace1.inst.id}/withdraw`, "POST", { reason: "并发撤回" }, users.contract_staff.token)
      ]);
      const seqRaceStatuses = [seqApproveRace.status, seqWithdrawRace.status].sort((a, b) => a - b);
      expect(seqRaceStatuses[0]).toBe(201);
      expect([400, 409]).toContain(seqRaceStatuses[1]);
      const seqRace1Row = await ownerDb.projectSettlementExceptionQuota.findUniqueOrThrow({
        where: { id: seqRace1.seq.id }
      });
      const seqRace1ApproveCount = await ownerDb.approvalActionLog.count({
        where: { approvalInstanceId: seqRace1.inst.id, action: "approve" }
      });
      const seqRace1WithdrawCount = await ownerDb.approvalActionLog.count({
        where: { approvalInstanceId: seqRace1.inst.id, action: "withdraw" }
      });
      if (seqWithdrawRace.status === 201) {
        expect(seqRace1Row.status).toBe("draft");
        expect(seqRace1ApproveCount).toBe(0);
        expect(seqRace1WithdrawCount).toBe(1);
      } else {
        expect(seqRace1Row.status).toBe("approved");
        expect(seqRace1ApproveCount).toBe(1);
        expect(seqRace1WithdrawCount).toBe(0);
      }

      // Concurrent resubmit on ProjectSettlementExceptionQuota draft must produce strictly [201, 409] & exactly 1 active round!
      const seqRace2 = await seedSeq("RACE-RESUB");
      expect(
        (await request(`/approval-progress/${seqRace2.inst.id}/withdraw`, "POST", {}, users.contract_staff.token)).status
      ).toBe(201);
      const [resubA, resubB] = await Promise.all([
        request(
          `/projects/${projectA.id}/settlement-exception-quotas/${seqRace2.seq.id}/resubmission`,
          "POST",
          {},
          users.contract_staff.token
        ),
        request(
          `/projects/${projectA.id}/settlement-exception-quotas/${seqRace2.seq.id}/resubmission`,
          "POST",
          {},
          users.contract_staff.token
        )
      ]);
      expect([resubA.status, resubB.status].sort((a, b) => a - b)).toEqual([201, 409]);
      expect(
        await ownerDb.approvalInstance.count({
          where: {
            businessType: "project_settlement_exception_quota",
            businessId: seqRace2.seq.id,
            status: "in_progress"
          }
        })
      ).toBe(1);

      // Inactive project guard on ProjectSettlementExceptionQuota mutations
      const inactiveProj = await ownerDb.project.create({
        data: { code: `XM-W2-INACT-${suffix}`, name: `Wave2停用项目-${suffix}`, isActive: false }
      });
      const seqInactiveFile = await seedFileObject(users.contract_staff.id, `wave2/seq-inact-${suffix}.png`);
      const seqInactive = await ownerDb.projectSettlementExceptionQuota.create({
        data: {
          projectId: inactiveProj.id,
          contractId: cA1.contract.id,
          amountCents: 10000n,
          reason: "停用项目测试",
          validUntil: new Date("2027-06-30"),
          attachmentFileId: seqInactiveFile.id,
          requestedByUserId: users.contract_staff.id,
          status: "draft"
        }
      });
      expect(
        (
          await request(
            `/projects/${inactiveProj.id}/settlement-exception-quotas/${seqInactive.id}/draft`,
            "PATCH",
            { reason: "停用项目不可编辑" },
            users.contract_staff.token
          )
        ).status
      ).toBe(404);

      // =========================================================================
      // 6. ActualPurchaseBatchCorrection: withdraw via Approval Center -> draft
      //    -> edit -> resubmit -> withdraw -> abandon -> abandoned!
      // =========================================================================
      const gp = await ownerDb.generalProcurement.create({
        data: {
          code: `ZHCG-W2-${suffix}`,
          requestKey: randomUUID(),
          creationFingerprint: `fp-${randomUUID()}`,
          projectId: null,
          companyEntityId: companyA.id,
          companyNameSnapshot: companyA.name,
          applicantUserId: users.material_staff.id,
          applicantNameSnapshot: users.material_staff.name,
          category: "office_supplies",
          reason: "Wave2采购批次更正基础单",
          estimatedAmount: "500.0000",
          lines: [
            {
              id: randomUUID(),
              name: "耗材",
              specification: null,
              unit: "套",
              quantity: "5",
              unitPrice: "100",
              estimatedAmount: "500",
              requiredOn: null,
              note: null
            }
          ],
          requestProtocolVersion: 2,
          scope: "company_daily",
          status: "approved_pending_procurement"
        }
      });
      const apBatch = await ownerDb.actualPurchaseBatch.create({
        data: {
          idempotencyKey: `apb-${suffix}`,
          payloadFingerprint: createHash("sha256").update(`apb-fp-${suffix}`).digest("hex"),
          kind: "general",
          procurementId: gp.id,
          projectId: null,
          companyEntityId: companyA.id,
          supplierName: "五金供应商",
          totalAmountCents: 40000n,
          effectiveTotalAmountCents: 40000n,
          status: "cost_confirmed",
          costVersion: 1,
          costConfirmedAt: new Date("2026-12-01T08:00:00Z"),
          costConfirmedByUserId: users.finance_director.id,
          createdByUserId: users.material_staff.id
        }
      });
      const apCorrCreate = await request(
        `/actual-purchase-batches/${apBatch.id}/corrections`,
        "POST",
        {
          idempotencyKey: `apbc-1-${suffix}`,
          correctedTotalAmountCents: "35000",
          reason: "供应商补开发票调减",
          confirmationPassword: password
        },
        users.comprehensive_director.token
      );
      expect({ status: apCorrCreate.status, body: apCorrCreate.status === 201 ? "ok" : apCorrCreate.body }).toEqual({
        status: 201,
        body: "ok"
      });
      const apCorrId = String((apCorrCreate.body.correction as { id?: string } | undefined)?.id ?? apCorrCreate.body.id);
      const apCorrRound1 = await ownerDb.approvalInstance.findFirstOrThrow({
        where: { businessType: "actual_purchase_batch_correction", businessId: apCorrId, status: "in_progress" }
      });
      // Withdraw via Approval Center!
      expect(
        (await request(`/approval-progress/${apCorrRound1.id}/withdraw`, "POST", { reason: "修改更正金额" }, users.comprehensive_director.token)).status
      ).toBe(201);
      expect((await ownerDb.actualPurchaseBatchCorrection.findUniqueOrThrow({ where: { id: apCorrId } })).status).toBe("draft");
      // Edit draft -> resubmit -> withdraw -> abandon!
      expect(
        (
          await request(
            `/actual-purchase-batches/${apBatch.id}/corrections/${apCorrId}/draft`,
            "PATCH",
            { correctedTotalAmountCents: "36000", reason: "二次修正更正金额" },
            users.comprehensive_director.token
          )
        ).status
      ).toBe(200);
      expect(
        (
          await request(
            `/actual-purchase-batches/${apBatch.id}/corrections/${apCorrId}/resubmission`,
            "POST",
            {},
            users.comprehensive_director.token
          )
        ).status
      ).toBe(201);
      const apCorrRound2 = await ownerDb.approvalInstance.findFirstOrThrow({
        where: { businessType: "actual_purchase_batch_correction", businessId: apCorrId, status: "in_progress" }
      });
      expect(apCorrRound2.id).not.toBe(apCorrRound1.id);
      expect(
        (await request(`/approval-progress/${apCorrRound2.id}/withdraw`, "POST", {}, users.comprehensive_director.token)).status
      ).toBe(201);
      expect(
        (
          await request(
            `/actual-purchase-batches/${apBatch.id}/corrections/${apCorrId}/abandonment`,
            "POST",
            { reason: "放弃更正" },
            users.comprehensive_director.token
          )
        ).status
      ).toBe(201);
      expect((await ownerDb.actualPurchaseBatchCorrection.findUniqueOrThrow({ where: { id: apCorrId } })).status).toBe("abandoned");

      // =========================================================================
      // 7. OutboundLoan & OutboundLoanWriteOff: withdraw -> draft -> edit ->
      //    resubmit -> node 0 approve blocks -> abandon -> abandoned!
      // =========================================================================
      const olCreate = await request(
        "/outbound-loans",
        "POST",
        {
          borrowerKind: "other",
          borrowerName: "测试外部借款方",
          amountYuan: "80000.00",
          preferredFundingChannel: "company",
          reason: "Wave2对外出借撤回测试",
          expectedRepayOn: "2027-03-01",
          idempotencyKey: `ol-create-${suffix}`
        },
        users.finance_director.token
      );
      expect({ status: olCreate.status, body: olCreate.status === 201 ? "ok" : olCreate.body }).toEqual({
        status: 201,
        body: "ok"
      });
      const olId = String(olCreate.body.id);
      const olRound1 = await ownerDb.approvalInstance.findFirstOrThrow({
        where: { businessType: "outbound_loan", businessId: olId, status: "in_progress" }
      });
      // Withdraw via Approval Center!
      expect(
        (await request(`/approval-progress/${olRound1.id}/withdraw`, "POST", {}, users.finance_director.token)).status
      ).toBe(201);
      const olAfterWd = await ownerDb.outboundLoan.findUniqueOrThrow({ where: { id: olId } });
      expect(olAfterWd.status).toBe("draft");
      expect(olAfterWd.approvalInstanceId).toBeNull();
      // Edit draft -> resubmit -> Node 0 approve -> withdraw blocked (409)!
      const olPatch = await request(
        `/outbound-loans/${olId}/draft`,
        "PATCH",
        {
          expectedRevision: olAfterWd.revision,
          borrowerKind: "other",
          borrowerName: "测试外部借款方（修改）",
          amountYuan: "90000.00",
          preferredFundingChannel: "company",
          reason: "修改出借金额"
        },
        users.finance_director.token
      );
      expect({ status: olPatch.status, body: olPatch.status === 200 ? "ok" : olPatch.body }).toEqual({
        status: 200,
        body: "ok"
      });
      const olAfterPatch = await ownerDb.outboundLoan.findUniqueOrThrow({ where: { id: olId } });
      const olResub = await request(
        `/outbound-loans/${olId}/resubmit`,
        "POST",
        {
          expectedRevision: olAfterPatch.revision,
          borrowerKind: "other",
          borrowerName: "测试外部借款方（修改）",
          amountYuan: "90000.00",
          preferredFundingChannel: "company",
          reason: "重新提交出借"
        },
        users.finance_director.token
      );
      expect(olResub.status).toBe(201);
      const olRound2 = await ownerDb.approvalInstance.findFirstOrThrow({
        where: { businessType: "outbound_loan", businessId: olId, status: "in_progress" }
      });
      await ownerDb.approvalActionLog.create({
        data: {
          approvalInstanceId: olRound2.id,
          actorUserId: users.chairman.id,
          action: "approve",
          approvedRoleKey: "chairman"
        }
      });
      expect(
        (await request(`/approval-progress/${olRound2.id}/withdraw`, "POST", {}, users.finance_director.token)).status
      ).toBe(409);

      // Second OutboundLoan: withdraw -> abandon -> abandoned!
      const ol2Create = await request(
        "/outbound-loans",
        "POST",
        {
          borrowerKind: "other",
          borrowerName: "测试放弃出借方",
          amountYuan: "20000.00",
          preferredFundingChannel: "company",
          reason: "测试放弃出借",
          idempotencyKey: `ol2-create-${suffix}`
        },
        users.finance_director.token
      );
      expect(ol2Create.status).toBe(201);
      const ol2Id = String(ol2Create.body.id);
      const ol2Round = await ownerDb.approvalInstance.findFirstOrThrow({
        where: { businessType: "outbound_loan", businessId: ol2Id, status: "in_progress" }
      });
      expect(
        (await request(`/approval-progress/${ol2Round.id}/withdraw`, "POST", {}, users.finance_director.token)).status
      ).toBe(201);
      const ol2AfterWd = await ownerDb.outboundLoan.findUniqueOrThrow({ where: { id: ol2Id } });
      expect(
        (
          await request(
            `/outbound-loans/${ol2Id}/abandon`,
            "POST",
            { expectedRevision: ol2AfterWd.revision, reason: "取消出借" },
            users.finance_director.token
          )
        ).status
      ).toBe(201);
      expect((await ownerDb.outboundLoan.findUniqueOrThrow({ where: { id: ol2Id } })).status).toBe("abandoned");

      // OutboundLoanWriteOff full cycle (seed backfill disbursed loan -> create write-off -> withdraw -> draft edit -> resubmit -> approve blocks -> 2nd write-off abandon)
      const bfLoan = await ownerDb.outboundLoan.create({
        data: {
          code: `CJB-W2-${suffix}`,
          entryMode: "backfill",
          status: "confirmed",
          counterpartyKey: `other:w2-wo-${suffix}`,
          borrowerKind: "other",
          borrowerNameSnapshot: "核销测试借款方",
          amountYuan: "50000.0000",
          disbursedYuan: "0.0000",
          disbursedOn: "2026-01-10",
          fundingChannel: "external_channel",
          openingTreatment: "included_in_opening",
          externalChannelLabel: "历史外部账户",
          evidenceReference: `BF-EV-${suffix}`,
          confirmedAt: new Date("2026-01-15T08:00:00Z"),
          confirmedByUserId: users.finance_director.id,
          reason: "历史已放款出借",
          createdByUserId: users.finance_director.id,
          idempotencyKey: `bf-loan-${suffix}`,
          payloadFingerprint: createHash("sha256").update(`bf-fp-${suffix}`).digest("hex")
        }
      });
      const woCreate = await request(
        "/outbound-loan-write-offs",
        "POST",
        {
          outboundLoanId: bfLoan.id,
          originKind: "backfill_loan",
          amountYuan: "10000.00",
          reason: "坏账核销首轮测试",
          idempotencyKey: `wo-1-${suffix}`
        },
        users.finance_director.token
      );
      expect({ status: woCreate.status, body: woCreate.status === 201 ? "ok" : woCreate.body }).toEqual({
        status: 201,
        body: "ok"
      });
      const woId = String(woCreate.body.id);
      const woRound1 = await ownerDb.approvalInstance.findFirstOrThrow({
        where: { businessType: "outbound_loan_write_off", businessId: woId, status: "in_progress" }
      });
      expect(
        (await request(`/approval-progress/${woRound1.id}/withdraw`, "POST", {}, users.finance_director.token)).status
      ).toBe(201);
      expect((await ownerDb.outboundLoanWriteOff.findUniqueOrThrow({ where: { id: woId } })).status).toBe("draft");
      expect(
        (
          await request(
            `/outbound-loan-write-offs/${woId}/draft`,
            "PATCH",
            { amountYuan: "12000.00", reason: "修改核销金额" },
            users.finance_director.token
          )
        ).status
      ).toBe(200);
      expect(
        (
          await request(
            `/outbound-loan-write-offs/${woId}/resubmit`,
            "POST",
            { amountYuan: "12000.00", reason: "重提坏账核销" },
            users.finance_director.token
          )
        ).status
      ).toBe(201);
      const woRound2 = await ownerDb.approvalInstance.findFirstOrThrow({
        where: { businessType: "outbound_loan_write_off", businessId: woId, status: "in_progress" }
      });
      expect(woRound2.id).not.toBe(woRound1.id);
      await ownerDb.approvalActionLog.create({
        data: {
          approvalInstanceId: woRound2.id,
          actorUserId: users.chairman.id,
          action: "approve",
          approvedRoleKey: "chairman"
        }
      });
      expect(
        (await request(`/approval-progress/${woRound2.id}/withdraw`, "POST", {}, users.finance_director.token)).status
      ).toBe(409);

      // Second write-off: withdraw -> abandon -> abandoned!
      const wo2Create = await request(
        "/outbound-loan-write-offs",
        "POST",
        {
          outboundLoanId: bfLoan.id,
          originKind: "backfill_loan",
          amountYuan: "5000.00",
          reason: "测试放弃坏账核销",
          idempotencyKey: `wo-2-${suffix}`
        },
        users.finance_director.token
      );
      expect(wo2Create.status).toBe(201);
      const wo2Id = String(wo2Create.body.id);
      const wo2Round = await ownerDb.approvalInstance.findFirstOrThrow({
        where: { businessType: "outbound_loan_write_off", businessId: wo2Id, status: "in_progress" }
      });
      expect(
        (await request(`/approval-progress/${wo2Round.id}/withdraw`, "POST", {}, users.finance_director.token)).status
      ).toBe(201);
      expect(
        (
          await request(
            `/outbound-loan-write-offs/${wo2Id}/abandon`,
            "POST",
            { reason: "已追回欠款" },
            users.finance_director.token
          )
        ).status
      ).toBe(201);
      expect((await ownerDb.outboundLoanWriteOff.findUniqueOrThrow({ where: { id: wo2Id } })).status).toBe("abandoned");

      // =========================================================================
      // 8. CompanyTransfer: withdraw via Approval Center (passwordless!) ->
      //    draft (approvalInstanceId=null) -> edit -> resubmit -> approve blocks
      //    + abandon -> abandoned!
      // =========================================================================
      const ctCreate = await request(
        "/company-transfers",
        "POST",
        {
          kind: "loan",
          sourceCompanyId: companyA.id,
          destinationCompanyId: companyB.id,
          amountCents: "40000",
          reason: "Wave2公司互转撤回测试",
          idempotencyKey: `ct-1-${suffix}`,
          confirmationPassword: password
        },
        users.finance_director.token
      );
      expect({ status: ctCreate.status, body: ctCreate.status === 201 ? "ok" : ctCreate.body }).toEqual({
        status: 201,
        body: "ok"
      });
      const ctId = String(ctCreate.body.id);
      const ctRound1 = await ownerDb.approvalInstance.findFirstOrThrow({
        where: { businessType: "company_transfer", businessId: ctId, status: "in_progress" }
      });
      // Passwordless withdraw via Approval Center!
      expect(
        (await request(`/approval-progress/${ctRound1.id}/withdraw`, "POST", {}, users.finance_director.token)).status
      ).toBe(201);
      const ctAfterWd = await ownerDb.companyTransfer.findUniqueOrThrow({ where: { id: ctId } });
      expect(ctAfterWd.status).toBe("draft");
      expect(ctAfterWd.approvalInstanceId).toBeNull();
      // Edit draft -> resubmit -> approve blocks withdraw!
      expect(
        (
          await request(
            `/company-transfers/${ctId}/draft`,
            "PATCH",
            {
              kind: "loan",
              sourceCompanyId: companyA.id,
              destinationCompanyId: companyB.id,
              amountCents: "48000",
              reason: "修改公司互转金额"
            },
            users.finance_director.token
          )
        ).status
      ).toBe(200);
      expect(
        (
          await request(
            `/company-transfers/${ctId}/resubmit`,
            "POST",
            { amountCents: "48000", reason: "重提公司互转" },
            users.finance_director.token
          )
        ).status
      ).toBe(201);
      const ctRound2 = await ownerDb.approvalInstance.findFirstOrThrow({
        where: { businessType: "company_transfer", businessId: ctId, status: "in_progress" }
      });
      await ownerDb.approvalActionLog.create({
        data: {
          approvalInstanceId: ctRound2.id,
          actorUserId: users.chairman.id,
          action: "approve",
          approvedRoleKey: "chairman"
        }
      });
      expect(
        (await request(`/approval-progress/${ctRound2.id}/withdraw`, "POST", {}, users.finance_director.token)).status
      ).toBe(409);

      // Second CompanyTransfer: withdraw -> abandon -> abandoned!
      const ct2Create = await request(
        "/company-transfers",
        "POST",
        {
          kind: "loan",
          sourceCompanyId: companyA.id,
          destinationCompanyId: companyB.id,
          amountCents: "15000",
          reason: "测试放弃互转",
          idempotencyKey: `ct-2-${suffix}`,
          confirmationPassword: password
        },
        users.finance_director.token
      );
      expect(ct2Create.status).toBe(201);
      const ct2Id = String(ct2Create.body.id);
      const ct2Round = await ownerDb.approvalInstance.findFirstOrThrow({
        where: { businessType: "company_transfer", businessId: ct2Id, status: "in_progress" }
      });
      expect(
        (await request(`/approval-progress/${ct2Round.id}/withdraw`, "POST", {}, users.finance_director.token)).status
      ).toBe(201);
      expect(
        (
          await request(
            `/company-transfers/${ct2Id}/abandon`,
            "POST",
            { reason: "取消互转" },
            users.finance_director.token
          )
        ).status
      ).toBe(201);
      expect((await ownerDb.companyTransfer.findUniqueOrThrow({ where: { id: ct2Id } })).status).toBe("abandoned");

      // =========================================================================
      // 9. RegisteredPrincipalReturn: withdraw via Approval Center -> draft ->
      //    edit_draft -> resubmit -> approve blocks -> abandon -> abandoned!
      // =========================================================================
      const fundAcct = await ownerDb.registeredFundAccount.create({
        data: {
          scopeKey: `company:${companyA.id}`,
          kind: "company",
          companyEntityId: companyA.id
        }
      });
      const prEvFile = await seedFileObject(users.comprehensive_director.id, `wave2/pr-ev-${suffix}.png`);
      const advReceipt = await ownerDb.registeredFundAdvanceReceipt.create({
        data: {
          code: `DZ-W2-${suffix}`,
          status: "confirmed",
          openingTreatment: "included_in_opening",
          anchorAsOfDate: "2026-06-01",
          accountId: fundAcct.id,
          contributorKind: "other",
          contributorId: `other-${suffix}`,
          contributorKey: `other:w2-pr-${suffix}`,
          contributorNameSnapshot: `垫资人-${suffix}`,
          projectId: projectA.id,
          amountYuan: "100000.0000",
          receivedOn: "2026-06-01",
          evidenceReference: `DZ-REF-${suffix}`,
          evidenceFileId: prEvFile.id,
          createdByUserId: users.finance_staff.id,
          confirmedAt: new Date("2026-06-01T08:00:00Z"),
          confirmedByUserId: users.finance_director.id,
          idempotencyKey: `adv-rcpt-${suffix}`,
          payloadFingerprint: createHash("sha256").update(`adv-fp-${suffix}`).digest("hex")
        }
      });
      const prSourceId = advReceipt.id;
      await ownerDb.registeredPrincipalReturnSource.upsert({
        where: { kind_sourceId: { kind: "advance_receipt", sourceId: prSourceId } },
        update: {},
        create: { kind: "advance_receipt", sourceId: prSourceId }
      });
      const prCreate = await request(
        "/fund-accounts/principal-returns/applications",
        "POST",
        {
          sourceKind: "advance_receipt",
          sourceId: prSourceId,
          amountYuan: "30000.00",
          reason: "Wave2本金归还撤回测试",
          idempotencyKey: randomUUID()
        },
        users.comprehensive_director.token
      );
      expect({ status: prCreate.status, body: prCreate.status === 201 ? "ok" : prCreate.body }).toEqual({
        status: 201,
        body: "ok"
      });
      const prId = String(prCreate.body.applicationId ?? (prCreate.body.application as { id?: string } | undefined)?.id ?? prCreate.body.id);
      const prRound1 = await ownerDb.approvalInstance.findFirstOrThrow({
        where: {
          businessType: "registered_principal_return",
          businessId: prId,
          status: { in: ["in_progress", "approval_pending"] }
        }
      });
      // Withdraw via Approval Center!
      expect(
        (await request(`/approval-progress/${prRound1.id}/withdraw`, "POST", {}, users.comprehensive_director.token)).status
      ).toBe(201);
      const prAfterWd = await ownerDb.registeredPrincipalReturnApplication.findUniqueOrThrow({ where: { id: prId } });
      expect(prAfterWd.status).toBe("draft");
      // Edit draft -> resubmit -> approve blocks!
      const prEdit = await request(
        `/fund-accounts/principal-returns/applications/${prId}/actions`,
        "POST",
        {
          action: "edit_draft",
          expectedRevision: prAfterWd.revision,
          amountYuan: "35000.00",
          reason: "修改本金归还金额",
          idempotencyKey: randomUUID()
        },
        users.comprehensive_director.token
      );
      expect({ status: prEdit.status, body: prEdit.status === 201 ? "ok" : prEdit.body }).toEqual({
        status: 201,
        body: "ok"
      });
      const prAfterEdit = await ownerDb.registeredPrincipalReturnApplication.findUniqueOrThrow({ where: { id: prId } });
      const prResub = await request(
        `/fund-accounts/principal-returns/applications/${prId}/actions`,
        "POST",
        {
          action: "resubmit",
          expectedRevision: prAfterEdit.revision,
          idempotencyKey: randomUUID()
        },
        users.comprehensive_director.token
      );
      expect({ status: prResub.status, body: prResub.status === 201 ? "ok" : prResub.body }).toEqual({
        status: 201,
        body: "ok"
      });
      const prRound2 = await ownerDb.approvalInstance.findFirstOrThrow({
        where: { businessType: "registered_principal_return", businessId: prId, status: "in_progress" }
      });
      expect(prRound2.id).not.toBe(prRound1.id);
      await ownerDb.approvalActionLog.create({
        data: {
          approvalInstanceId: prRound2.id,
          actorUserId: users.finance_director.id,
          action: "approve",
          approvedRoleKey: "finance_director"
        }
      });
      expect(
        (await request(`/approval-progress/${prRound2.id}/withdraw`, "POST", {}, users.comprehensive_director.token)).status
      ).toBe(409);

      // Second principal return: withdraw -> abandon -> abandoned!
      const pr2Create = await request(
        "/fund-accounts/principal-returns/applications",
        "POST",
        {
          sourceKind: "advance_receipt",
          sourceId: prSourceId,
          amountYuan: "10000.00",
          reason: "测试放弃本金归还",
          idempotencyKey: randomUUID()
        },
        users.comprehensive_director.token
      );
      expect(pr2Create.status).toBe(201);
      const pr2Id = String(pr2Create.body.applicationId ?? (pr2Create.body.application as { id?: string } | undefined)?.id ?? pr2Create.body.id);
      const pr2Round = await ownerDb.approvalInstance.findFirstOrThrow({
        where: {
          businessType: "registered_principal_return",
          businessId: pr2Id,
          status: { in: ["in_progress", "approval_pending"] }
        }
      });
      expect(
        (await request(`/approval-progress/${pr2Round.id}/withdraw`, "POST", {}, users.comprehensive_director.token)).status
      ).toBe(201);
      const pr2AfterWd = await ownerDb.registeredPrincipalReturnApplication.findUniqueOrThrow({ where: { id: pr2Id } });
      expect(
        (
          await request(
            `/fund-accounts/principal-returns/applications/${pr2Id}/actions`,
            "POST",
            {
              action: "abandon",
              expectedRevision: pr2AfterWd.revision,
              reason: "暂缓归还",
              idempotencyKey: randomUUID()
            },
            users.comprehensive_director.token
          )
        ).status
      ).toBe(201);
      expect((await ownerDb.registeredPrincipalReturnApplication.findUniqueOrThrow({ where: { id: pr2Id } })).status).toBe("abandoned");

      // =========================================================================
      // 10. ProjectExpenseRequest: withdraw via Approval Center -> draft ->
      //     PATCH draft -> POST resubmit -> Node 0 approve blocks withdraw ->
      //     + Approval Center concurrency race (withdraw vs approve)!
      //     + 2nd request withdraw -> abandon -> voided!
      // =========================================================================
      const peSeeded = await ownerDb.projectExpenseRequest.create({
        data: {
          projectId: projectA.id,
          code: `XMZC-W2-${suffix}`,
          expenseType: "comprehensive_expense",
          expenseSubtype: "travel",
          paymentSubject: "项目部差旅支出",
          reason: "Wave2项目支出撤回测试",
          requestedAmountCents: 22000n,
          paymentMethod: "bank_transfer",
          counterpartyName: "差旅服务商",
          handlerUserId: users.contract_staff.id,
          applicantUserId: users.contract_staff.id,
          status: "approval_pending"
        }
      });
      const peId = peSeeded.id;
      const peRound1 = await ownerDb.approvalInstance.create({
        data: {
          flowType: "project_expense.approve",
          businessType: "project_expense_request",
          businessId: peId,
          status: "in_progress",
          currentNodeIndex: 0,
          frozenNodes: [
            {
              name: "项目经理",
              mode: "any",
              roleKeys: ["project_manager"],
              approvedRoleKeys: [],
              protocolVersion: 1,
              executionMode: "serial"
            },
            {
              name: "综合部主管",
              mode: "any",
              roleKeys: ["comprehensive_director"],
              approvedRoleKeys: [],
              protocolVersion: 1,
              executionMode: "serial"
            },
            {
              name: "财务主管",
              mode: "any",
              roleKeys: ["finance_director"],
              approvedRoleKeys: [],
              protocolVersion: 1,
              executionMode: "serial"
            },
            {
              name: "董事长/总经理",
              mode: "any",
              roleKeys: ["chairman", "general_manager"],
              approvedRoleKeys: [],
              protocolVersion: 1,
              executionMode: "serial"
            }
          ],
          applicantUserId: users.contract_staff.id
        }
      });
      // Withdraw via Approval Center!
      expect(
        (await request(`/approval-progress/${peRound1.id}/withdraw`, "POST", { reason: "改金额" }, users.contract_staff.token)).status
      ).toBe(201);
      const peAfterWd = await ownerDb.projectExpenseRequest.findUniqueOrThrow({ where: { id: peId } });
      expect(peAfterWd.status).toBe("draft");
      // Edit draft -> resubmit!
      expect(
        (
          await request(
            `/projects/${projectA.id}/expense-requests/${peId}/draft`,
            "PATCH",
            {
              expectedExpenseUpdatedAt: peAfterWd.updatedAt.toISOString(),
              paymentSubject: "项目部办公耗材支出（修改）",
              reason: "修改金额后重提",
              requestedAmountCents: "25000"
            },
            users.contract_staff.token
          )
        ).status
      ).toBe(200);
      const peAfterEdit = await ownerDb.projectExpenseRequest.findUniqueOrThrow({ where: { id: peId } });
      const peResubRes = await request(
        `/projects/${projectA.id}/expense-requests/${peId}/resubmit`,
        "POST",
        { expectedExpenseUpdatedAt: peAfterEdit.updatedAt.toISOString() },
        users.contract_staff.token
      );
      expect({ status: peResubRes.status, body: peResubRes.status === 201 ? "ok" : peResubRes.body }).toEqual({
        status: 201,
        body: "ok"
      });
      const peRound2 = await ownerDb.approvalInstance.findFirstOrThrow({
        where: { businessType: "project_expense_request", businessId: peId, status: "in_progress" }
      });
      expect(peRound2.id).not.toBe(peRound1.id);

      // Concurrency race on Approval Center POST /approval-progress/:id/withdraw vs Node 0 approve!
      const peDetailForApprove = await request(
        `/projects/${projectA.id}/expense-requests/${peId}/approval-detail`,
        "GET",
        undefined,
        users.project_manager.token
      );
      expect(peDetailForApprove.status).toBe(200);
      const peLatestBeforeRace = await ownerDb.projectExpenseRequest.findUniqueOrThrow({ where: { id: peId } });
      const peNodes = peRound2.frozenNodes as Array<{ roleKeys: string[] }>;
      const peNode0Role = peNodes[0]!.roleKeys[0]!;
      const [raceAcWd, racePeApprove] = await Promise.all([
        request(`/approval-progress/${peRound2.id}/withdraw`, "POST", { reason: "并发撤回" }, users.contract_staff.token),
        request(
          `/projects/${projectA.id}/expense-requests/${peId}/approval`,
          "POST",
          {
            decision: "approve",
            expectedExpenseUpdatedAt: peLatestBeforeRace.updatedAt.toISOString(),
            expectedApprovalInstanceId: peRound2.id,
            expectedNodeIndex: 0,
            expectedApprovalUpdatedAt: peRound2.updatedAt.toISOString()
          },
          users[peNode0Role]!.token
        )
      ]);
      const peRaceStatuses = [raceAcWd.status, racePeApprove.status].sort((a, b) => a - b);
      expect(peRaceStatuses[0]).toBe(201);
      expect([400, 409]).toContain(peRaceStatuses[1]);
      const peAfterRace = await ownerDb.projectExpenseRequest.findUniqueOrThrow({ where: { id: peId } });
      const peRound2AfterRace = await ownerDb.approvalInstance.findUniqueOrThrow({ where: { id: peRound2.id } });
      const peApproveLogs = await ownerDb.approvalActionLog.count({
        where: { approvalInstanceId: peRound2.id, action: "approve" }
      });
      const peWithdrawLogs = await ownerDb.approvalActionLog.count({
        where: { approvalInstanceId: peRound2.id, action: "withdraw" }
      });
      if (raceAcWd.status === 201) {
        expect(peAfterRace.status).toBe("draft");
        expect(peRound2AfterRace.status).toBe("withdrawn");
        expect(peApproveLogs).toBe(0);
        expect(peWithdrawLogs).toBe(1);
        // Abandon the withdrawn draft -> voided!
        expect(
          (
            await request(
              `/projects/${projectA.id}/expense-requests/${peId}/abandon`,
              "POST",
              { expectedExpenseUpdatedAt: peAfterRace.updatedAt.toISOString(), reason: "放弃项目支出" },
              users.contract_staff.token
            )
          ).status
        ).toBe(201);
        expect((await ownerDb.projectExpenseRequest.findUniqueOrThrow({ where: { id: peId } })).status).toBe("voided");
      } else {
        expect(peAfterRace.status).toBe("approval_pending");
        expect(peRound2AfterRace.status).toBe("in_progress");
        expect(peApproveLogs).toBe(1);
        expect(peWithdrawLogs).toBe(0);
        // After approval won the race, subsequent withdraw must be blocked (409)!
        expect(
          (await request(`/approval-progress/${peRound2.id}/withdraw`, "POST", {}, users.contract_staff.token)).status
        ).toBe(409);
      }

      // =========================================================================
      // 11. FundExecutionCase: create -> submit -> withdraw via Approval Center
      //     -> appends draft revision ('withdraw_case') -> edit -> resubmit ->
      //     approve blocks withdraw -> delete draft!
      // =========================================================================
      await ownerDb.project.update({
        where: { id: projectA.id },
        data: { operatingLedgerEffectiveDate: new Date("2026-01-01T00:00:00.000Z") }
      });
      const txFile = await seedFileObject(users.finance_staff.id, `wave2/fe-tx-${suffix}.pdf`, "bank.pdf");
      const verFile = await seedFileObject(users.finance_director.id, `wave2/fe-ver-${suffix}.pdf`, "ver.pdf");
      const payerVerId = randomUUID();
      await ownerDb.$queryRaw`
        SELECT * FROM public."jg_issue_payment_execution_payer_verification_trusted"(
          ${JSON.stringify({
            id: payerVerId,
            reference: `W2-PAYER-VER-${suffix}`,
            holderCompanyEntityId: companyA.id,
            holderNameSnapshot: companyA.name,
            holderCreditCodeSnapshot: companyA.unifiedSocialCreditCode,
            verificationReference: `W2-BANK-VER-${suffix}`,
            verifiedByUserId: users.finance_director.id,
            verifiedAt: "2026-10-01T04:00:00.000Z",
            verificationEvidenceFileId: verFile.id,
            verificationEvidenceContentSha256: PNG_SHA256,
            status: "verified",
            sourceType: "bank_account_legal_holder",
            sourceRecordId: `w2-payer-src-${suffix}`
          })}::JSONB
        )
      `;
      const obsService = new VerifiedBankTransactionObservationService(ownerDb as never);
      await obsService.record({
        reference: `W2-OBS-${suffix}`,
        payerVerificationId: payerVerId,
        transactionSourceType: "manual_bank_statement",
        transactionSourceId: `obs-${suffix}`,
        transactionSourceIdentity: createHash("sha256").update(`obs-${suffix}`).digest("hex"),
        transactionEvidenceFileId: txFile.id,
        transactionExecutedByUserId: users.finance_staff.id,
        occurredAt: new Date("2026-12-15T08:00:00Z"),
        direction: "inflow",
        amountCents: 300000n,
        currencyCode: "CNY",
        createdByUserId: users.finance_director.id,
        auditRequestId: randomUUID()
      });
      const feObsRes = await request(
        "/fund-executions/observation-options?purpose=fund_execution_case",
        "GET",
        undefined,
        users.finance_staff.token
      );
      expect(feObsRes.status).toBe(200);
      const feObservations = (Array.isArray(feObsRes.body) ? feObsRes.body : []) as Array<{
        summary?: string;
        selectionRef: string;
      }>;
      const feObsOption = feObservations.find((o) => String(o.summary ?? "").includes("入账"));
      expect(feObsOption).toBeDefined();

      const feCreate = await request(
        "/fund-executions/cases",
        "POST",
        {
          observationSelectionRef: feObsOption!.selectionRef,
          reason: "Wave2资金执行撤回测试",
          idempotencyKey: randomUUID()
        },
        users.finance_staff.token
      );
      expect({ status: feCreate.status, body: feCreate.status === 201 ? "ok" : feCreate.body }).toEqual({
        status: 201,
        body: "ok"
      });
      const feCaseId = String(feCreate.body.caseId);
      const fePlansRes = await request(
        `/fund-executions/cases/${feCaseId}/classification-options`,
        "GET",
        undefined,
        users.finance_staff.token
      );
      expect(fePlansRes.status).toBe(200);
      const fePlans = (Array.isArray(fePlansRes.body) ? fePlansRes.body : []) as Array<{
        lines: Array<{ axes: Array<{ selectionRef: string }> }>;
      }>;
      const feSelectionRefs = fePlans[0]!.lines.flatMap((l) => l.axes.map(({ selectionRef }) => ({ selectionRef })));
      const feUpdateBeforeSub = await request(
        `/fund-executions/cases/${feCaseId}`,
        "PATCH",
        {
          expectedRevision: Number(feCreate.body.revision),
          reason: "配置分类方案准备提交",
          selections: feSelectionRefs,
          idempotencyKey: randomUUID()
        },
        users.finance_staff.token
      );
      expect({
        status: feUpdateBeforeSub.status,
        body: feUpdateBeforeSub.status === 200 ? "ok" : feUpdateBeforeSub.body
      }).toEqual({ status: 200, body: "ok" });
      const feSub1 = await request(
        `/fund-executions/cases/${feCaseId}/submit`,
        "POST",
        { expectedRevision: Number(feUpdateBeforeSub.body.revision), idempotencyKey: randomUUID() },
        users.finance_staff.token
      );
      expect({ status: feSub1.status, body: feSub1.status === 201 ? "ok" : feSub1.body }).toEqual({
        status: 201,
        body: "ok"
      });
      const feRound1 = await ownerDb.approvalInstance.findFirstOrThrow({
        where: { businessType: "fund_execution_case", businessId: feCaseId, status: "in_progress" }
      });

      // Withdraw via Approval Center! Appends draft revision with auditAction='withdraw_case'!
      const feWd = await request(
        `/approval-progress/${feRound1.id}/withdraw`,
        "POST",
        { reason: "修改资金执行说明" },
        users.finance_staff.token
      );
      expect({ status: feWd.status, body: feWd.status === 201 ? "ok" : feWd.body }).toEqual({
        status: 201,
        body: "ok"
      });
      const feLatestAfterWd = await ownerDb.fundExecutionCase.findFirstOrThrow({
        where: { caseKey: feCaseId },
        orderBy: { revision: "desc" }
      });
      expect(feLatestAfterWd.status).toBe("draft");
      expect(feLatestAfterWd.auditAction).toBe("withdraw_case");

      // Edit draft -> resubmit -> Node 0 approves -> withdraw blocked (409)!
      const fePlans2Res = await request(
        `/fund-executions/cases/${feCaseId}/classification-options`,
        "GET",
        undefined,
        users.finance_staff.token
      );
      const fePlans2 = (Array.isArray(fePlans2Res.body) ? fePlans2Res.body : []) as Array<{
        lines: Array<{ axes: Array<{ selectionRef: string }> }>;
      }>;
      const feSelectionRefs2 = fePlans2[0]!.lines.flatMap((l) => l.axes.map(({ selectionRef }) => ({ selectionRef })));
      const feEdit = await request(
        `/fund-executions/cases/${feCaseId}`,
        "PATCH",
        {
          expectedRevision: feLatestAfterWd.revision,
          reason: "修改后重新提交资金执行",
          selections: feSelectionRefs2,
          idempotencyKey: randomUUID()
        },
        users.finance_staff.token
      );
      expect({ status: feEdit.status, body: feEdit.status === 200 ? "ok" : feEdit.body }).toEqual({
        status: 200,
        body: "ok"
      });
      const feSub2 = await request(
        `/fund-executions/cases/${feCaseId}/submit`,
        "POST",
        { expectedRevision: Number(feEdit.body.revision), idempotencyKey: randomUUID() },
        users.finance_staff.token
      );
      expect(feSub2.status).toBe(201);
      const feRound2 = await ownerDb.approvalInstance.findFirstOrThrow({
        where: { businessType: "fund_execution_case", businessId: feCaseId, status: "in_progress" }
      });
      expect(feRound2.id).not.toBe(feRound1.id);
      const feApprove = await request(
        `/fund-executions/cases/${feCaseId}/approval-actions`,
        "POST",
        { action: "approve", comment: "同意资金执行" },
        users.finance_director.token
      );
      expect(feApprove.status).toBe(201);
      expect(
        (await request(`/approval-progress/${feRound2.id}/withdraw`, "POST", {}, users.finance_staff.token)).status
      ).toBe(409);
    } finally {
      await app.close().catch(() => {});
      await ownerDb.$disconnect().catch(() => {});
    }
  },
  180_000
);
