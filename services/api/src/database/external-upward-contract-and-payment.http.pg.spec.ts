import "reflect-metadata";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import { randomUUID } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { AppModule } from "../app.module";
import { apiJsonReplacer } from "../api-json-replacer";
import { PrismaService } from "./prisma.service";
import { createApiValidationPipe } from "../validation/api-validation";

const acceptance = process.env.EXTERNAL_UPWARD_PG16_RUN === "1" ? test : test.skip;
const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAen63NgAAAAASUVORK5CYII=",
  "base64"
);
async function makeMinimalPdfBytes(): Promise<Uint8Array<ArrayBuffer>> {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  return new Uint8Array(await doc.save());
}

acceptance(
  "Batches 1-3 real PG16 HTTP E2E under restricted jiangkong_runtime: owner contracts, multi-tag BusinessParty auto-ingest, pre-seal BW-/DS- approvals, and off-book affiliate payment requests",
  async () => {
    const runtimeUrl = new URL(process.env.DATABASE_URL ?? "");
    const ownerUrl = new URL(process.env.EXTERNAL_UPWARD_PG16_OWNER_URL ?? "");
    if (
      process.env.NODE_ENV !== "test" ||
      runtimeUrl.hostname !== "127.0.0.1" ||
      ownerUrl.hostname !== "127.0.0.1" ||
      runtimeUrl.username !== "jiangkong_runtime" ||
      !runtimeUrl.port ||
      process.env.FILE_STORAGE_DRIVER !== "local" ||
      !process.env.FILE_STORAGE_ROOT
    ) {
      throw new Error("EXTERNAL_UPWARD_PG16_REQUIRES_ISOLATED_PG16");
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

      // 0. Verify non-superuser jiangkong_runtime role
      const [identity] = await db.$queryRaw<Array<{ actor: string; superuser: boolean }>>`
        SELECT current_user::text AS actor,
               (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser
      `;
      expect(identity).toEqual({ actor: "jiangkong_runtime", superuser: false });

      const suffix = randomUUID().slice(0, 8);
      const password = `Pw-${randomUUID()}`;
      const passwordHash = await hash(password, 4);
      const start = new Date("2026-01-01T00:00:00.000Z");

      const project = await ownerDb.project.create({
        data: {
          code: `JGXM-EU-${suffix}`,
          name: "表外对上真库验证项目",
          isActive: true
        }
      });

      const roleSpecs: Array<{
        key: string;
        positionKey?: string;
        name: string;
        projectScoped?: boolean;
      }> = [
        { key: "contract_staff", name: "合同专员" },
        { key: "contract_director", name: "合同部主管" },
        { key: "comprehensive_director", name: "综合部主管" },
        { key: "engineering_director", name: "项目技术总工", projectScoped: true },
        { key: "material_director", name: "物资部主管" },
        { key: "budget_staff", name: "预算员甲", projectScoped: true },
        { key: "budget_staff_checker", positionKey: "budget_staff", name: "预算员乙", projectScoped: true },
        { key: "project_manager", name: "项目经理", projectScoped: true },
        { key: "finance_director", name: "财务部主管" },
        { key: "finance_accountant", name: "财务会计" },
        { key: "finance_staff", name: "财务出纳" },
        { key: "deputy_general_manager", name: "副总经理" },
        { key: "chairman", name: "董事长" }
      ];

      const users: Record<string, { id: string; phone: string; name: string; token: string }> = {};
      for (const [index, spec] of roleSpecs.entries()) {
        const phone = `189${String(10000000 + index * 101 + (Number.parseInt(suffix.slice(0, 4), 16) % 70)).slice(0, 8)}`;
        const user = await ownerDb.user.create({
          data: {
            name: `真库${spec.name}`,
            phone,
            passwordHash,
            mustChangePassword: false,
            isActive: true
          }
        });
        const posKey = spec.positionKey ?? spec.key;
        const pos = await ownerDb.position.upsert({
          where: { key: posKey },
          update: {},
          create: { key: posKey, name: spec.name }
        });
        await ownerDb.userPosition.create({
          data: {
            userId: user.id,
            positionId: pos.id,
            projectId: spec.projectScoped ? project.id : null
          }
        });
        if (
          spec.key === "finance_staff" ||
          spec.key === "finance_accountant" ||
          spec.key === "contract_staff"
        ) {
          await ownerDb.userPosition.create({
            data: { userId: user.id, positionId: pos.id, projectId: project.id }
          });
        }
        users[spec.key] = { id: user.id, phone, name: user.name, token: "" };
      }

      // Seed active construction enterprise assignment & participating company
      const affiliate = await ownerDb.businessParty.create({
        data: {
          name: "中建测试施工企业有限公司",
          normalizedName: `aff-eu-${suffix}`,
          unifiedSocialCreditCode: `91530100EU${suffix.toUpperCase()}`,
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
          changeReason: "PG16验证绑定",
          assignedByUserId: users.chairman.id
        }
      });

      const company = await ownerDb.companyEntity.create({
        data: {
          name: "云南雄程测试建设有限公司",
          unifiedSocialCreditCode: `91530100CO${suffix.toUpperCase()}`,
          currentVersionNo: 1,
          dataStatus: "complete",
          isActive: true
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
          actorUserId: users.chairman.id
        }
      });
      await ownerDb.projectParticipatingCompany.create({
        data: {
          projectId: project.id,
          companyEntityId: company.id,
          companyEntityVersionId: companyVersion.id,
          companyNameSnapshot: company.name,
          companyCreditCodeSnapshot: company.unifiedSocialCreditCode,
          effectiveFrom: start,
          changeReason: "PG16验证参与公司",
          addedByUserId: users.chairman.id
        }
      });
      await ownerDb.project.update({
        where: { id: project.id },
        data: {
          contractingMode: "external_construction_enterprise",
          operatingLedgerEffectiveDate: start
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
        process.stdout.write(`EU_PG16 ${phase} ${method} ${path} -> ${response.status}\n`);
        if (response.status !== expected) {
          throw new Error(`HTTP ${phase} expected ${expected} got ${response.status}: ${text}`);
        }
        try {
          return text ? JSON.parse(text) : null;
        } catch {
          return text;
        }
      };

      const minimalPdf = await makeMinimalPdfBytes();
      const uploadPdf = async (phase: string, path: string, token: string, fileName: string) => {
        const form = new FormData();
        form.append("file", new Blob([minimalPdf], { type: "application/pdf" }), fileName);
        return exchange(phase, "POST", path, 201, token, form);
      };

      // Login all actors & enroll canvas signatures
      for (const [roleKey, actor] of Object.entries(users)) {
        const auth = await exchange(`LOGIN_${roleKey}`, "POST", "/auth/login", 201, undefined, {
          phone: actor.phone,
          password
        });
        actor.token = auth.tokens.accessToken;
        const sigForm = new FormData();
        sigForm.append("file", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), "signature.png");
        await exchange(`SIG_${roleKey}`, "POST", "/me/signature/canvas", 201, actor.token, sigForm);
      }

      // ============================================================
      // BATCH 1: Owner Main Contract + Supplement + Multi-Tag Party
      // ============================================================
      const ownerFile = await uploadPdf(
        "OWNER_UPLOAD",
        `/projects/${project.id}/owner-contracts/file-uploads`,
        users.contract_director.token,
        "owner-main.pdf"
      );
      const ownerContract = await exchange(
        "OWNER_CREATE_SELF_CONFIRM",
        "POST",
        `/projects/${project.id}/owner-contracts`,
        201,
        users.contract_director.token,
        {
          ownerName: "云南省测试业主单位",
          contractName: "真库业主总包主合同",
          contractCode: `YZ-PG16-${suffix}`,
          signedAt: "2026-06-01",
          amountNature: "fixed",
          amountCents: "500000000",
          taxRateBps: 900,
          pricingMethod: "固定总价",
          paymentTermsSummary: "按进度计量付款",
          retentionSummary: "质保金3%",
          fileId: ownerFile.id,
          confirmImmediately: true,
          confirmationPassword: password,
          selfConfirmReason: "主管核对原件无误直接确认"
        }
      );
      expect(ownerContract.status).toBe("effective");
      expect(ownerContract.selfConfirmed).toBe(true);

      const ownerSuppFile = await uploadPdf(
        "OWNER_SUPP_UPLOAD",
        `/projects/${project.id}/owner-contracts/file-uploads`,
        users.contract_director.token,
        "owner-supp.pdf"
      );
      const ownerSupp = await exchange(
        "OWNER_SUPP_CREATE",
        "POST",
        `/projects/${project.id}/owner-contracts/${ownerContract.id}/supplements`,
        201,
        users.contract_director.token,
        {
          supplementCode: `YZ-BC-${suffix}`,
          supplementName: "业主增项补充协议",
          signedAt: "2026-06-15",
          changeDirection: "increase",
          amountDeltaCents: "50000000",
          summary: "增加附属工程内容",
          fileId: ownerSuppFile.id,
          confirmImmediately: true,
          confirmationPassword: password,
          selfConfirmReason: "主管核对补充协议原件确认"
        }
      );
      expect(ownerSupp.status).toBe("effective");

      // Verify contract_staff can read owner contracts list & ledger
      const ownerListForStaff = await exchange(
        "OWNER_LIST_STAFF",
        "GET",
        `/projects/${project.id}/owner-contracts`,
        200,
        users.contract_staff.token
      );
      expect(ownerListForStaff.summary.effectiveFixedTotalCents).toBe("550000000");

      // Post-sign off-book contract recorded & self-confirmed by contract_director -> BusinessParty auto-ingest + multi-tag merge
      const postSignName = `真库钢材供应商甲-${suffix}`;
      const affFile1 = await uploadPdf(
        "POST_SIGN_UPLOAD_1",
        `/projects/${project.id}/affiliate-contract-facts/file-uploads`,
        users.contract_director.token,
        "post-sign-1.pdf"
      );
      const postSignFact1 = await exchange(
        "POST_SIGN_RECORD_1",
        "POST",
        `/projects/${project.id}/affiliate-contract-facts`,
        201,
        users.contract_director.token,
        {
          contractType: "material_purchase",
          externalContractReference: `BW-OLD-1-${suffix}`,
          counterpartyName: postSignName,
          signedAt: "2026-06-10",
          amountNature: "fixed",
          amountCents: "40000000",
          basisType: "written",
          evidenceFileId: affFile1.id,
          advanceAllowed: false,
          idempotencyKey: randomUUID(),
          entryKind: "original",
          description: "表外补录材料合同"
        }
      );
      await exchange(
        "POST_SIGN_CONFIRM_1",
        "POST",
        `/projects/${project.id}/affiliate-contract-facts/${postSignFact1.id}/confirmation`,
        201,
        users.contract_director.token,
        {
          confirmationPassword: password,
          confirmationActionId: randomUUID(),
          selfConfirmReason: "主管自录自认表外材料合同"
        }
      );

      const affFile2 = await uploadPdf(
        "POST_SIGN_UPLOAD_2",
        `/projects/${project.id}/affiliate-contract-facts/file-uploads`,
        users.contract_director.token,
        "post-sign-2.pdf"
      );
      const postSignFact2 = await exchange(
        "POST_SIGN_RECORD_2",
        "POST",
        `/projects/${project.id}/affiliate-contract-facts`,
        201,
        users.contract_director.token,
        {
          contractType: "equipment_rental",
          externalContractReference: `BW-OLD-2-${suffix}`,
          counterpartyName: postSignName,
          signedAt: "2026-06-12",
          amountNature: "fixed",
          amountCents: "20000000",
          basisType: "written",
          evidenceFileId: affFile2.id,
          advanceAllowed: false,
          idempotencyKey: randomUUID(),
          entryKind: "original",
          description: "同一供应商设备租赁合同"
        }
      );
      await exchange(
        "POST_SIGN_CONFIRM_2",
        "POST",
        `/projects/${project.id}/affiliate-contract-facts/${postSignFact2.id}/confirmation`,
        201,
        users.contract_director.token,
        {
          confirmationPassword: password,
          confirmationActionId: randomUUID(),
          selfConfirmReason: "主管自录自认表外租赁合同"
        }
      );

      const autoParty1 = await ownerDb.businessParty.findMany({ where: { name: postSignName } });
      expect(autoParty1).toHaveLength(1);
      expect(autoParty1[0].categories.sort()).toEqual(["equipment_lessor", "material_supplier"]);

      // Direct-payment off-book contract for Batch 3 direct payment test
      const directAffFile = await uploadPdf(
        "DIRECT_AFF_UPLOAD",
        `/projects/${project.id}/affiliate-contract-facts/file-uploads`,
        users.contract_director.token,
        "direct-aff.pdf"
      );
      const directAffFact = await exchange(
        "DIRECT_AFF_RECORD",
        "POST",
        `/projects/${project.id}/affiliate-contract-facts`,
        201,
        users.contract_director.token,
        {
          contractType: "general_direct_payment",
          externalContractReference: `BW-DIRECT-${suffix}`,
          counterpartyName: `真库直付服务商-${suffix}`,
          signedAt: "2026-06-14",
          amountNature: "fixed",
          amountCents: "5000000",
          basisType: "written",
          evidenceFileId: directAffFile.id,
          advanceAllowed: false,
          idempotencyKey: randomUUID(),
          entryKind: "original",
          description: "表外通用直接付款合同"
        }
      );
      await exchange(
        "DIRECT_AFF_CONFIRM",
        "POST",
        `/projects/${project.id}/affiliate-contract-facts/${directAffFact.id}/confirmation`,
        201,
        users.contract_director.token,
        {
          confirmationPassword: password,
          confirmationActionId: randomUUID(),
          selfConfirmReason: "主管确认直付表外合同"
        }
      );

      // Direct-payment off-book contract forbids advanceAllowed=true, while canonical "other" allows it
      await exchange(
        "DIRECT_AFF_FORBID_ADVANCE",
        "POST",
        `/projects/${project.id}/affiliate-contract-facts`,
        400,
        users.contract_director.token,
        {
          contractType: "general_direct_payment",
          externalContractReference: `BW-DIRECT-ADV-${suffix}`,
          counterpartyName: `真库直付拦截-${suffix}`,
          signedAt: "2026-06-14",
          amountNature: "fixed",
          amountCents: "5000000",
          basisType: "written",
          evidenceFileId: directAffFile.id,
          advanceAllowed: true,
          advanceLimitCents: "500000",
          advanceTermsSummary: "直付不应支持预付款",
          idempotencyKey: randomUUID(),
          entryKind: "original",
          description: "直付预付拦截测试"
        }
      );

      const otherAffFile = await uploadPdf(
        "OTHER_AFF_UPLOAD",
        `/projects/${project.id}/affiliate-contract-facts/file-uploads`,
        users.contract_director.token,
        "other-aff.pdf"
      );
      const otherAffFact = await exchange(
        "OTHER_AFF_RECORD",
        "POST",
        `/projects/${project.id}/affiliate-contract-facts`,
        201,
        users.contract_director.token,
        {
          contractType: "other",
          externalContractReference: `BW-OTHER-${suffix}`,
          counterpartyName: `真库其他服务商-${suffix}`,
          signedAt: "2026-06-14",
          amountNature: "fixed",
          amountCents: "8000000",
          basisType: "written",
          evidenceFileId: otherAffFile.id,
          advanceAllowed: true,
          advanceLimitCents: "1000000",
          advanceTermsSummary: "其他合同签约后可支付预付款",
          idempotencyKey: randomUUID(),
          entryKind: "original",
          description: "表外其他需结算合同"
        }
      );
      expect(otherAffFact.contractType).toBe("other");
      await exchange(
        "OTHER_AFF_CONFIRM",
        "POST",
        `/projects/${project.id}/affiliate-contract-facts/${otherAffFact.id}/confirmation`,
        201,
        users.contract_director.token,
        {
          confirmationPassword: password,
          confirmationActionId: randomUUID(),
          selfConfirmReason: "主管确认表外其他合同"
        }
      );

      // ============================================================
      // BATCH 2: Pre-seal BW- (outside) & DS- (upward) approval
      // ============================================================
      const outsideDraftFile = await uploadPdf(
        "EXT_OUT_DRAFT_UPLOAD",
        "/external-contract-applications/file-uploads",
        users.contract_staff.token,
        "bw-draft.pdf"
      );
      const newOutsidePartyName = `真库表外分包商乙-${suffix}`;
      const outsideApp = await exchange(
        "EXT_OUT_CREATE",
        "POST",
        "/external-contract-applications",
        201,
        users.contract_staff.token,
        {
          applicationType: "outside",
          projectId: project.id,
          contractTypeKey: "labor_subcontract",
          contractName: "真库表外劳务分包合同",
          counterpartyName: newOutsidePartyName,
          amountNature: "fixed",
          amountCents: "100000000",
          summary: "表外劳务分包送审",
          draftFileIds: [outsideDraftFile.id]
        }
      );
      expect(outsideApp.applicationCode).toMatch(/^BW-\d{4}-\d{3}$/);

      await exchange(
        "EXT_OUT_SUBMIT",
        "POST",
        `/external-contract-applications/${outsideApp.id}/submit`,
        201,
        users.contract_staff.token
      );

      // Must NOT auto-ingest before final archive confirmation!
      const partyBeforeArchive = await ownerDb.businessParty.findMany({
        where: { name: newOutsidePartyName }
      });
      expect(partyBeforeArchive).toHaveLength(0);

      // contract_staff must be able to read detail
      const outsideDetailStaff = await exchange(
        "EXT_OUT_DETAIL_STAFF",
        "GET",
        `/external-contract-applications/${outsideApp.id}`,
        200,
        users.contract_staff.token
      );
      expect(outsideDetailStaff.status).toBe("in_approval");

      // Walk frozen approval nodes dynamically
      const approverRoles = [
        "engineering_director",
        "material_director",
        "contract_director",
        "project_manager",
        "finance_director",
        "deputy_general_manager",
        "chairman"
      ];
      for (let step = 0; step < 8; step += 1) {
        const cur = await exchange(
          `EXT_OUT_POLL_${step}`,
          "GET",
          `/external-contract-applications/${outsideApp.id}`,
          200,
          users.chairman.token
        );
        if (cur.status !== "in_approval") break;
        const idx = cur.approval.currentNodeIndex;
        const node = cur.approval.nodes[idx];
        const roleKey = approverRoles.find((r) => node.roleKeys.includes(r));
        if (!roleKey) throw new Error(`No actor for node ${JSON.stringify(node)}`);
        await exchange(
          `EXT_OUT_APPROVE_${roleKey}`,
          "POST",
          `/external-contract-applications/${outsideApp.id}/review`,
          201,
          users[roleKey].token,
          { decision: "approve", comment: "同意" }
        );
      }

      const afterOutApprove = await exchange(
        "EXT_OUT_AFTER_APPROVE",
        "GET",
        `/external-contract-applications/${outsideApp.id}`,
        200,
        users.contract_staff.token
      );
      // Off-book contract skips comprehensive_director seal -> straight to seal_approved_pending_archive
      expect(afterOutApprove.status).toBe("seal_approved_pending_archive");

      const outsideSignedFile = await uploadPdf(
        "EXT_OUT_SIGNED_UPLOAD",
        "/external-contract-applications/file-uploads",
        users.contract_staff.token,
        "bw-signed.pdf"
      );
      await exchange(
        "EXT_OUT_ARCHIVE_UPLOAD",
        "POST",
        `/external-contract-applications/${outsideApp.id}/archive-upload`,
        201,
        users.contract_staff.token,
        {
          signedAt: "2026-06-20",
          paperContractNumber: `BW-PAPER-${suffix}`,
          signedFileIds: [outsideSignedFile.id]
        }
      );

      const confirmedOutside = await exchange(
        "EXT_OUT_ARCHIVE_CONFIRM",
        "POST",
        `/external-contract-applications/${outsideApp.id}/archive-confirm`,
        201,
        users.contract_director.token,
        { confirmationPassword: password }
      );
      expect(confirmedOutside.status).toBe("effective");
      expect(confirmedOutside.materializedAffiliateFactId).toBeTruthy();

      // Verify materialized ProjectAffiliateContractFact & BusinessParty auto-ingest
      const materializedFact = await ownerDb.projectAffiliateContractFact.findUnique({
        where: { id: confirmedOutside.materializedAffiliateFactId }
      });
      expect(materializedFact?.sourceMode).toBe("approved_new_contract");
      expect(materializedFact?.approvalApplicationId).toBe(outsideApp.id);

      const partyAfterArchive = await ownerDb.businessParty.findMany({
        where: { name: newOutsidePartyName }
      });
      expect(partyAfterArchive).toHaveLength(1);
      expect(partyAfterArchive[0].categories).toContain("labor_subcontractor");

      // Outside pre-seal supports both canonical "other" and "general_direct_payment", while upward rejects "general_direct_payment"
      const outsideOtherDraftFile = await uploadPdf(
        "EXT_OUT_OTHER_DRAFT_UPLOAD",
        "/external-contract-applications/file-uploads",
        users.contract_staff.token,
        "bw-other-draft.pdf"
      );
      const outsideOtherDraft = await exchange(
        "EXT_OUT_OTHER_CREATE",
        "POST",
        "/external-contract-applications",
        201,
        users.contract_staff.token,
        {
          applicationType: "outside",
          projectId: project.id,
          contractTypeKey: "other",
          contractName: "真库表外其他合同送审",
          counterpartyName: `表外其他单位-${suffix}`,
          amountNature: "fixed",
          amountCents: "6000000",
          summary: "表外其他合同送审草稿",
          draftFileIds: [outsideOtherDraftFile.id]
        }
      );
      const outsideOtherRow = await ownerDb.externalContractApplication.findUniqueOrThrow({
        where: { id: outsideOtherDraft.id }
      });
      expect(outsideOtherRow.contractTypeKey).toBe("other");
      const outsideDirectDraftFile = await uploadPdf(
        "EXT_OUT_DIRECT_DRAFT_UPLOAD",
        "/external-contract-applications/file-uploads",
        users.contract_staff.token,
        "bw-direct-draft.pdf"
      );
      const outsideDirectDraft = await exchange(
        "EXT_OUT_DIRECT_CREATE",
        "POST",
        "/external-contract-applications",
        201,
        users.contract_staff.token,
        {
          applicationType: "outside",
          projectId: project.id,
          contractTypeKey: "general_direct_payment",
          contractName: "真库表外直付合同送审",
          counterpartyName: `表外直付单位-${suffix}`,
          amountNature: "fixed",
          amountCents: "3000000",
          summary: "表外直付合同送审草稿",
          draftFileIds: [outsideDirectDraftFile.id]
        }
      );
      const outsideDirectRow = await ownerDb.externalContractApplication.findUniqueOrThrow({
        where: { id: outsideDirectDraft.id }
      });
      expect(outsideDirectRow.contractTypeKey).toBe("general_direct_payment");

      // Upward (DS-) flow with mandatory comprehensive_director seal
      const upwardDraftFile = await uploadPdf(
        "EXT_UP_DRAFT_UPLOAD",
        "/external-contract-applications/file-uploads",
        users.contract_staff.token,
        "ds-draft.pdf"
      );
      await exchange(
        "EXT_UP_FORBID_DIRECT",
        "POST",
        "/external-contract-applications",
        400,
        users.contract_staff.token,
        {
          applicationType: "upward",
          projectId: project.id,
          contractTypeKey: "general_direct_payment",
          contractName: "对上禁止直接付款合同",
          companyEntityId: company.id,
          amountNature: "fixed",
          amountCents: "50000000",
          summary: "验证对上拒绝直接付款合同",
          draftFileIds: [upwardDraftFile.id]
        }
      );
      const upwardApp = await exchange(
        "EXT_UP_CREATE",
        "POST",
        "/external-contract-applications",
        201,
        users.contract_staff.token,
        {
          applicationType: "upward",
          projectId: project.id,
          contractTypeKey: "professional_subcontract",
          contractName: "真库对上内部协议",
          companyEntityId: company.id,
          amountNature: "fixed",
          amountCents: "200000000",
          summary: "施工企业对我方参与公司协议送审",
          draftFileIds: [upwardDraftFile.id]
        }
      );
      expect(upwardApp.applicationCode).toMatch(/^DS-\d{4}-\d{3}$/);

      await exchange(
        "EXT_UP_SUBMIT",
        "POST",
        `/external-contract-applications/${upwardApp.id}/submit`,
        201,
        users.contract_staff.token
      );
      for (let step = 0; step < 8; step += 1) {
        const cur = await exchange(
          `EXT_UP_POLL_${step}`,
          "GET",
          `/external-contract-applications/${upwardApp.id}`,
          200,
          users.chairman.token
        );
        if (cur.status !== "in_approval") break;
        const idx = cur.approval.currentNodeIndex;
        const node = cur.approval.nodes[idx];
        const roleKey = approverRoles.find((r) => node.roleKeys.includes(r));
        if (!roleKey) throw new Error(`No actor for node ${JSON.stringify(node)}`);
        await exchange(
          `EXT_UP_APPROVE_${roleKey}`,
          "POST",
          `/external-contract-applications/${upwardApp.id}/review`,
          201,
          users[roleKey].token,
          { decision: "approve", comment: "同意" }
        );
      }
      const afterUpApprove = await exchange(
        "EXT_UP_AFTER_APPROVE",
        "GET",
        `/external-contract-applications/${upwardApp.id}`,
        200,
        users.comprehensive_director.token
      );
      expect(afterUpApprove.status).toBe("approved_pending_seal");

      await exchange(
        "EXT_UP_SEAL",
        "POST",
        `/external-contract-applications/${upwardApp.id}/confirm-seal`,
        201,
        users.comprehensive_director.token,
        { confirmationPassword: password, sealComment: "已线下用印" }
      );
      const upwardSignedFile = await uploadPdf(
        "EXT_UP_SIGNED_UPLOAD",
        "/external-contract-applications/file-uploads",
        users.contract_staff.token,
        "ds-signed.pdf"
      );
      await exchange(
        "EXT_UP_ARCHIVE_UPLOAD",
        "POST",
        `/external-contract-applications/${upwardApp.id}/archive-upload`,
        201,
        users.contract_staff.token,
        {
          signedAt: "2026-06-21",
          paperContractNumber: `DS-PAPER-${suffix}`,
          signedFileIds: [upwardSignedFile.id]
        }
      );
      const confirmedUpward = await exchange(
        "EXT_UP_ARCHIVE_CONFIRM",
        "POST",
        `/external-contract-applications/${upwardApp.id}/archive-confirm`,
        201,
        users.contract_director.token,
        { confirmationPassword: password }
      );
      expect(confirmedUpward.status).toBe("effective");
      expect(confirmedUpward.materializedAffiliateCompanyContractId).toBeTruthy();
      const materializedUpwardContract = await ownerDb.projectAffiliateCompanyContract.findUnique({
        where: { id: confirmedUpward.materializedAffiliateCompanyContractId }
      });
      expect(materializedUpwardContract?.contractType).toBe("professional_subcontract");

      // Upward signed backfill (ProjectAffiliateCompanyContract): rejects general_direct_payment, persists "other", defaults omitted to "other"
      const upwardBackfillFile1 = await uploadPdf(
        "UPWARD_BACKFILL_UPLOAD_1",
        `/projects/${project.id}/affiliate-company-contracts/file-uploads`,
        users.contract_director.token,
        "upward-backfill-1.pdf"
      );
      await exchange(
        "UPWARD_BACKFILL_FORBID_DIRECT",
        "POST",
        `/projects/${project.id}/affiliate-company-contracts`,
        400,
        users.contract_director.token,
        {
          contractType: "general_direct_payment",
          amountNature: "fixed",
          amountCents: "50000000",
          contractReference: `DS-DIR-${suffix}`,
          contractName: "对上补录直付应拦截",
          signedAt: "2026-06-22",
          rightsObligationsSummary: "验证对上补录拒绝直接付款合同",
          companyEntityId: company.id,
          fileId: upwardBackfillFile1.id,
          idempotencyKey: randomUUID()
        }
      );
      const upwardBackfillOther = await exchange(
        "UPWARD_BACKFILL_OTHER",
        "POST",
        `/projects/${project.id}/affiliate-company-contracts`,
        201,
        users.contract_director.token,
        {
          contractType: "other",
          amountNature: "fixed",
          amountCents: "60000000",
          contractReference: `DS-OTH-${suffix}`,
          contractName: "对上补录其他合同",
          signedAt: "2026-06-22",
          rightsObligationsSummary: "对上其他业务合作与结算约定",
          companyEntityId: company.id,
          fileId: upwardBackfillFile1.id,
          idempotencyKey: randomUUID(),
          confirmImmediately: true,
          confirmationPassword: password,
          selfConfirmReason: "主管核对原件自确认",
          confirmationActionId: randomUUID()
        }
      );
      expect(upwardBackfillOther.contractType).toBe("other");
      const upwardBackfillFile2 = await uploadPdf(
        "UPWARD_BACKFILL_UPLOAD_2",
        `/projects/${project.id}/affiliate-company-contracts/file-uploads`,
        users.contract_director.token,
        "upward-backfill-2.pdf"
      );
      const upwardBackfillDefault = await exchange(
        "UPWARD_BACKFILL_DEFAULT",
        "POST",
        `/projects/${project.id}/affiliate-company-contracts`,
        201,
        users.contract_director.token,
        {
          amountNature: "fixed",
          amountCents: "40000000",
          contractReference: `DS-DEF-${suffix}`,
          contractName: "对上补录缺省类型合同",
          signedAt: "2026-06-23",
          rightsObligationsSummary: "未传合同类型时默认其他合同",
          companyEntityId: company.id,
          fileId: upwardBackfillFile2.id,
          idempotencyKey: randomUUID()
        }
      );
      expect(upwardBackfillDefault.contractType).toBe("other");

      // ============================================================
      // BATCH 3: Payment Workbench for Effective Off-Book Contracts
      // ============================================================
      const settleFile = await uploadPdf(
        "AFF_SETTLE_UPLOAD",
        `/projects/${project.id}/affiliate-settlement-facts/file-uploads`,
        users.budget_staff.token,
        "aff-settle.pdf"
      );
      const affSettle = await exchange(
        "AFF_SETTLE_RECORD",
        "POST",
        `/projects/${project.id}/affiliate-settlement-facts`,
        201,
        users.budget_staff.token,
        {
          contractLedgerId: materializedFact!.ledgerId,
          counterpartyName: newOutsidePartyName,
          settledAt: "2026-06-25",
          periodLabel: "2026-06 第一期",
          amountCents: "30000000",
          basisType: "written",
          evidenceFileId: settleFile.id,
          idempotencyKey: randomUUID(),
          entryKind: "original",
          description: "表外新签合同第一期结算"
        }
      );
      await exchange(
        "AFF_SETTLE_CONFIRM",
        "POST",
        `/projects/${project.id}/affiliate-settlement-facts/${affSettle.id}/confirmation`,
        201,
        users.budget_staff_checker.token,
        { confirmationPassword: password, confirmationActionId: randomUUID() }
      );

      // 1. Payment create options include approved_new_contract & post_sign_record off-book contracts, never upward
      const paymentOptions = await exchange(
        "PAYMENT_CREATE_OPTIONS",
        "GET",
        `/contracts/payment-create-options?projectId=${encodeURIComponent(project.id)}`,
        200,
        users.project_manager.token
      );
      const optionFactIds = paymentOptions.map((o: { affiliateContractFactId?: string }) => o.affiliateContractFactId);
      expect(optionFactIds).toContain(materializedFact!.id);
      expect(optionFactIds).toContain(postSignFact1.id);
      expect(optionFactIds).toContain(directAffFact.id);
      expect(
        paymentOptions.some((o: { contractNo: string }) => o.contractNo.startsWith("DS-"))
      ).toBe(false);

      // 2. Affiliate contract payment preview returns exact remaining capacity
      const affPreview = await exchange(
        "AFF_PAY_PREVIEW",
        "GET",
        `/payments/affiliate-contract-application?projectId=${encodeURIComponent(project.id)}&affiliateContractFactId=${encodeURIComponent(materializedFact!.id)}`,
        200,
        users.project_manager.token
      );
      expect(affPreview.remainingSettlementPayableCents).toBe("30000000");

      // 3. Over-capacity request rejected (HTTP 400)
      await exchange(
        "AFF_PAY_OVER_CAP",
        "POST",
        "/payments",
        400,
        users.project_manager.token,
        {
          sourceType: "affiliate_settlement_fact",
          paymentSubjectType: "affiliate",
          affiliateContractFactId: materializedFact!.id,
          affiliateSettlementFactId: affSettle.id,
          code: `FK-OVER-${suffix}`,
          requestedAmountCents: "35000000"
        }
      );

      // 4. Valid affiliate_settlement_fact payment request created (HTTP 201)
      const affPayment = await exchange(
        "AFF_PAY_CREATE",
        "POST",
        "/payments",
        201,
        users.project_manager.token,
        {
          sourceType: "affiliate_settlement_fact",
          paymentSubjectType: "affiliate",
          affiliateContractFactId: materializedFact!.id,
          affiliateSettlementFactId: affSettle.id,
          code: `FK-BW-${suffix}`,
          requestedAmountCents: "20000000",
          paymentMatter: "施工企业支付一期劳务款",
          amountCalculationExplanation: "依据一期表外结算30万元申请施工企业对外支付20万元"
        }
      );

      const affPaymentRow = await ownerDb.paymentRequest.findUnique({
        where: { id: affPayment.id }
      });
      expect(affPaymentRow?.contractId).toBeNull();
      expect(affPaymentRow?.contractVersionId).toBeNull();
      expect(affPaymentRow?.paymentTermsVersionId).toBeNull();
      expect(affPaymentRow?.affiliateContractFactId).toBe(materializedFact!.id);
      expect(affPaymentRow?.paymentSubjectType).toBe("affiliate");

      // Verify detail page surfaces explicit non-cashier warning
      const payDetail = await exchange(
        "AFF_PAY_DETAIL",
        "GET",
        `/payments/${encodeURIComponent(affPayment.code)}`,
        200,
        users.project_manager.token
      );
      expect(payDetail.baseInfo).toContainEqual({
        label: "付款执行方式",
        value:
          "施工企业直接付款需求（由施工企业对外支付，非我方出纳出款；审批通过后由项目财务在项目工作台登记施工企业实际付款）"
      });
      expect(
        payDetail.baseInfo.some(
          (row: { label: string; value: string }) =>
            row.label === "关联结算" || row.value.includes("null")
        )
      ).toBe(false);

      // Approve payment request via real PG16 lockPaymentRequestForUpdate CTE
      const payApproverRoles = [
        "comprehensive_director",
        "project_manager",
        "contract_director",
        "finance_director",
        "deputy_general_manager",
        "chairman"
      ];
      for (let step = 0; step < 8; step += 1) {
        const cur = await ownerDb.paymentRequest.findUnique({ where: { id: affPayment.id } });
        if (cur?.status === "approved_pending_payment") break;
        const inst = await ownerDb.approvalInstance.findFirst({
          where: { businessType: "payment_request", businessId: affPayment.id },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }]
        });
        if (!inst || inst.status === "approved") break;
        const nodes = inst.frozenNodes as Array<{ roleKeys?: string[]; mode?: string; approvedRoleKeys?: string[] }>;
        const node = nodes[inst.currentNodeIndex];
        const approvedRoles = new Set(node?.approvedRoleKeys ?? []);
        const roleKey = payApproverRoles.find(
          (r) => (node?.roleKeys ?? []).includes(r) && !approvedRoles.has(r)
        );
        if (!roleKey) throw new Error(`No payment approver for node ${JSON.stringify(node)}`);
        const detailForActor = await exchange(
          `AFF_PAY_PREFLIGHT_${roleKey}_${step}`,
          "GET",
          `/payments/${encodeURIComponent(affPayment.id)}`,
          200,
          users[roleKey].token
        );
        const ctx = detailForActor.reviewApprovalContext;
        await exchange(
          `AFF_PAY_APPROVE_${roleKey}_${step}`,
          "POST",
          `/payments/${encodeURIComponent(affPayment.id)}/approval`,
          201,
          users[roleKey].token,
          {
            decision: "approve",
            comment: "同意施工企业对外付款",
            ...(roleKey === "project_manager"
              ? { selfReviewReason: "项目经理发起并按职责复核", confirmationPassword: password }
              : {}),
            expectedPaymentUpdatedAt: ctx.expectedPaymentUpdatedAt,
            expectedApprovalInstanceId: ctx.expectedApprovalInstanceId,
            expectedNodeIndex: ctx.expectedNodeIndex,
            expectedApprovalUpdatedAt: ctx.expectedApprovalUpdatedAt
          }
        );
      }

      const approvedPay = await ownerDb.paymentRequest.findUnique({ where: { id: affPayment.id } });
      expect(approvedPay?.status).toBe("approved_pending_payment");

      // Verify our-company cashier execution is strictly blocked on affiliate payment requests!
      await exchange(
        "AFF_PAY_CASHIER_BLOCKED",
        "POST",
        `/payment-executions/${encodeURIComponent(affPayment.id)}/registrations`,
        400,
        users.finance_staff.token,
        {
          idempotencyKey: randomUUID(),
          expectedPaymentUpdatedAt: approvedPay!.updatedAt.toISOString(),
          amountCents: "20000000",
          paidAt: "2026-06-28",
          scopeKey: `company:${company.id}`,
          expectedRegistrationId: randomUUID(),
          openingTreatment: "not_included",
          autoAllocateSources: true,
          confirmationPassword: password
        }
      );

      // Record & confirm ProjectAffiliatePaymentFact linked to paymentRequestId -> syncs PaymentRequest to paid
      const affPayVoucher = await uploadPdf(
        "AFF_PAY_FACT_UPLOAD",
        `/projects/${project.id}/affiliate-payment-facts/file-uploads`,
        users.finance_accountant.token,
        "aff-pay-voucher.pdf"
      );
      const affPayFact = await exchange(
        "AFF_PAY_FACT_RECORD",
        "POST",
        `/projects/${project.id}/affiliate-payment-facts`,
        201,
        users.finance_accountant.token,
        {
          contractLedgerId: materializedFact!.ledgerId,
          settlementLedgerId: affSettle.ledgerId,
          paymentRequestId: affPayment.id,
          counterpartyName: newOutsidePartyName,
          paidAt: "2026-06-28",
          amountCents: "20000000",
          paymentKind: "normal",
          externalPaymentReference: `AFF-BANK-${suffix}`,
          basisType: "written",
          evidenceFileId: affPayVoucher.id,
          idempotencyKey: randomUUID(),
          entryKind: "original",
          description: "施工企业实际对外支付一期款"
        }
      );
      await exchange(
        "AFF_PAY_FACT_CONFIRM",
        "POST",
        `/projects/${project.id}/affiliate-payment-facts/${affPayFact.id}/confirmation`,
        201,
        users.finance_director.token,
        { confirmationPassword: password, confirmationActionId: randomUUID() }
      );

      const syncedPay = await ownerDb.paymentRequest.findUnique({ where: { id: affPayment.id } });
      expect(syncedPay?.paidAmountCents).toBe(20000000n);
      expect(syncedPay?.status).toBe("paid");

      // 5. Direct-payment off-book contract (affiliate_direct_payment)
      await exchange(
        "AFF_DIRECT_PAY_OVER",
        "POST",
        "/payments",
        400,
        users.project_manager.token,
        {
          sourceType: "affiliate_direct_payment",
          paymentSubjectType: "affiliate",
          affiliateContractFactId: directAffFact.id,
          code: `FK-DIR-OVER-${suffix}`,
          requestedAmountCents: "6000000",
          paymentMatter: "超额直付测试",
          amountCalculationExplanation: "超合同上限测试"
        }
      );
      const directPay = await exchange(
        "AFF_DIRECT_PAY_OK",
        "POST",
        "/payments",
        201,
        users.project_manager.token,
        {
          sourceType: "affiliate_direct_payment",
          paymentSubjectType: "affiliate",
          affiliateContractFactId: directAffFact.id,
          code: `FK-DIR-OK-${suffix}`,
          requestedAmountCents: "4000000",
          paymentMatter: "表外通用合同服务费直付",
          amountCalculationExplanation: "按月度服务协议4万元"
        }
      );
      expect(directPay.code).toBe(`FK-DIR-OK-${suffix}`);
    } finally {
      await app.close();
      await ownerDb.$disconnect();
    }
  },
  180_000
);
