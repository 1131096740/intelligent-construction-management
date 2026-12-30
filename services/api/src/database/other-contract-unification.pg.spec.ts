import "reflect-metadata";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { AppModule } from "../app.module";
import { apiJsonReplacer } from "../api-json-replacer";
import { ContractWorkCompletionApprovalService } from "../contract/contract-work-completion-approval.service";
import { ContractWorkCompletionService } from "../contract/contract-work-completion.service";
import { fundBalanceWitnessBinding, signFundBalanceWitness } from "../fund-account/fund-balance-witness-signing";
import { SIGNED_SETTLEMENT_OPERATING_SOURCE_TYPE } from "../settlement/signed-settlement-operating-source.adapter";
import { SignedContractSettlementService } from "../settlement/signed-contract-settlement.service";
import { createApiValidationPipe } from "../validation/api-validation";
import { PrismaService } from "./prisma.service";

const run = process.env.OTHER_CONTRACT_UNIFICATION_PG16_RUN === "1" ? test : test.skip;
const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAen63NgAAAAASUVORK5CYII=",
  "base64"
);

async function makeMinimalPdfBytes(): Promise<Uint8Array<ArrayBuffer>> {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  return new Uint8Array(await doc.save());
}

/**
 * Focused real-PG16 T1 invariant verification for Migration #414 + "其他合同" / "直接付款合同" unification
 * under restricted `jiangkong_runtime` (non-superuser).
 *
 * Covers:
 *  (a) Inside & outside `other` signed settlement -> eligible in `jg_signed_settlement_contract_read_v1` /
 *      save / submit / review -> exact operating fact (`jg_validate_signed_settlement_exact_fact`) posts
 *      `other_project_cost`, and inside `other` allows `contract_advance`.
 *  (b) `general_direct_payment` blocked in signed settlement picker/save/submit/review (both `downstream`
 *      and `outside_fact` at service & SQL layer), blocked from `contract_advance`, allowed in
 *      `jg_guard_payment_text_agreement_v1` (`text_agreement_v1`) and `ContractWorkCompletion`.
 *  (c) `other` (`settlement_required`) blocked in `ContractWorkCompletion` (service + SQL) and
 *      `jg_guard_payment_text_agreement_v1`, while legacy `other` + `direct_payment` stays allowed.
 *  (d) Upward `ProjectAffiliateCompanyContract` persists 5-type `contractType`, legacy row defaults
 *      `'other'`, rejects `general_direct_payment` (service + DB CHECK), and passes `c."contractType"`
 *      into `jg_review_signed_settlement_draft_v1` (`confirmedContractSource.contractTypeKey`).
 */
run(
  "T1 real PG16 invariants under restricted jiangkong_runtime: other vs general_direct_payment across signed settlement, operating ledger, work completion, text agreement, advance, and upward contractType",
  async () => {
    const runtimeUrl = new URL(process.env.DATABASE_URL ?? "");
    const ownerHref = process.env.OWNER_DATABASE_URL ?? process.env.OTHER_CONTRACT_UNIFICATION_PG16_OWNER_URL ?? "";
    const ownerUrl = new URL(ownerHref);
    if (
      process.env.NODE_ENV !== "test" ||
      runtimeUrl.hostname !== "127.0.0.1" ||
      ownerUrl.hostname !== "127.0.0.1" ||
      runtimeUrl.username !== "jiangkong_runtime" ||
      !runtimeUrl.port ||
      process.env.FILE_STORAGE_DRIVER !== "local" ||
      !process.env.FILE_STORAGE_ROOT
    ) {
      throw new Error("OTHER_CONTRACT_UNIFICATION_PG16_REQUIRES_ISOLATED_PG16");
    }

    const previousEnv = {
      OPERATING_LEDGER_DB_WRITE_SECRET: process.env.OPERATING_LEDGER_DB_WRITE_SECRET,
      CONTRACT_WORK_COMPLETION_WITNESS_KEY: process.env.CONTRACT_WORK_COMPLETION_WITNESS_KEY,
      SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY: process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY,
      SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY: process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY
    };

    const ledgerSecret =
      process.env.OPERATING_LEDGER_DB_WRITE_SECRET && /^[a-f0-9]{64}$/u.test(process.env.OPERATING_LEDGER_DB_WRITE_SECRET)
        ? process.env.OPERATING_LEDGER_DB_WRITE_SECRET
        : randomBytes(32).toString("hex");
    const workCompletionKey =
      process.env.CONTRACT_WORK_COMPLETION_WITNESS_KEY && /^[a-f0-9]{64}$/u.test(process.env.CONTRACT_WORK_COMPLETION_WITNESS_KEY)
        ? process.env.CONTRACT_WORK_COMPLETION_WITNESS_KEY
        : randomBytes(32).toString("hex");
    const signedReadKey =
      process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY && /^[a-f0-9]{64}$/u.test(process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY)
        ? process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY
        : randomBytes(32).toString("hex");
    const signedDraftKey =
      process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY && /^[a-f0-9]{64}$/u.test(process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY)
        ? process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY
        : randomBytes(32).toString("hex");

    process.env.OPERATING_LEDGER_DB_WRITE_SECRET = ledgerSecret;
    process.env.CONTRACT_WORK_COMPLETION_WITNESS_KEY = workCompletionKey;
    process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY = signedReadKey;
    process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY = signedDraftKey;

    const ownerDb = new PrismaClient({ datasources: { db: { url: ownerUrl.href } } });
    let app: INestApplication | undefined;

    try {
      // Seed witness tables + operating ledger write secret as DB owner (jiangkong_runtime has no SELECT on witness tables)
      await ownerDb.$executeRaw`
        INSERT INTO public."OperatingLedgerWriteSecret" ("id", "secretHash")
        VALUES (1, public.crypt(${ledgerSecret}, public.gen_salt('bf')))
        ON CONFLICT ("id") DO UPDATE SET "secretHash" = EXCLUDED."secretHash"
      `;
      await ownerDb.$executeRaw`DELETE FROM public.jg_contract_work_completion_witness`;
      await ownerDb.$executeRaw`
        INSERT INTO public.jg_contract_work_completion_witness (singleton, "key", "databaseOid", "runtimeRoleOid")
        VALUES (
          true,
          decode(${workCompletionKey}, 'hex'),
          (SELECT oid FROM pg_database WHERE datname = current_database()),
          (SELECT oid FROM pg_roles WHERE rolname = 'jiangkong_runtime')
        )
      `;
      await ownerDb.$executeRaw`DELETE FROM public.jg_signed_settlement_attachment_witness_key`;
      await ownerDb.$executeRaw`
        INSERT INTO public.jg_signed_settlement_attachment_witness_key (singleton, "key")
        VALUES (true, decode(${signedReadKey}, 'hex'))
      `;
      await ownerDb.$executeRaw`DELETE FROM public.jg_signed_settlement_draft_witness_key`;
      await ownerDb.$executeRaw`
        INSERT INTO public.jg_signed_settlement_draft_witness_key (singleton, "key")
        VALUES (true, decode(${signedDraftKey}, 'hex'))
      `;

      const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
      app = moduleRef.createNestApplication({ logger: ["error"] });
      app.getHttpAdapter().getInstance().set("json replacer", apiJsonReplacer);
      app.useGlobalPipes(createApiValidationPipe());
      await app.listen(0, "127.0.0.1");

      const base = await app.getUrl();
      const db = app.get(PrismaService);
      const signedSettlements = app.get(SignedContractSettlementService);
      const workCompletionService = app.get(ContractWorkCompletionService);
      const workCompletionApproval = app.get(ContractWorkCompletionApprovalService);

      // 0. Confirm restricted non-superuser jiangkong_runtime identity
      const [identity] = await db.$queryRaw<Array<{ actor: string; superuser: boolean }>>`
        SELECT current_user::text AS actor,
               (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser
      `;
      expect(identity).toEqual({ actor: "jiangkong_runtime", superuser: false });

      const suffix = randomUUID().slice(0, 8);
      const password = `Pw-${randomUUID()}`;
      const passwordHash = await hash(password, 4);
      const start = new Date("2026-01-01T00:00:00.000Z");
      const effectiveAt = new Date("2026-02-01T00:00:00.000Z");

      const project = await ownerDb.project.create({
        data: {
          code: `XM-OTH-${suffix}`,
          name: `其他合同统一T1真库验证-${suffix}`,
          isActive: true
        }
      });

      const roleSpecs: Array<{ key: string; name: string; projectScoped?: boolean; projectMember?: boolean }> = [
        { key: "contract_staff", name: "合同专员", projectScoped: true, projectMember: true },
        { key: "contract_director", name: "合同部主管" },
        { key: "comprehensive_director", name: "综合部主管" },
        { key: "project_manager", name: "项目经理", projectScoped: true, projectMember: true },
        { key: "finance_director", name: "财务部主管" },
        { key: "finance_staff", name: "财务出纳", projectScoped: true, projectMember: true },
        { key: "deputy_general_manager", name: "副总经理" },
        { key: "chairman", name: "董事长" }
      ];

      const users: Record<string, { id: string; phone: string; token: string }> = {};
      for (const [index, spec] of roleSpecs.entries()) {
        const phone = `188${String(10000000 + index * 131 + (Number.parseInt(suffix.slice(0, 4), 16) % 80)).slice(0, 8)}`;
        const user = await ownerDb.user.create({
          data: {
            name: `统一验证${spec.name}`,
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
        await ownerDb.projectRosterMember.create({
          data: { projectId: project.id, userId: user.id }
        });
        if (spec.projectMember) {
          await ownerDb.projectMember.create({
            data: { projectId: project.id, userId: user.id, positionKey: spec.key }
          });
        }
        users[spec.key] = { id: user.id, phone, token: "" };
      }

      const affiliate = await ownerDb.businessParty.create({
        data: {
          name: `施工企业甲方-${suffix}`,
          normalizedName: `aff-oth-${suffix}`,
          unifiedSocialCreditCode: `91530100OA${suffix.toUpperCase()}`,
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
      const affiliateAssignment = await ownerDb.projectAffiliateAssignment.create({
        data: {
          projectId: project.id,
          businessPartyId: affiliate.id,
          businessPartyVersionId: affiliateVersion.id,
          affiliateNameSnapshot: affiliate.name,
          affiliateCreditCodeSnapshot: affiliate.unifiedSocialCreditCode,
          effectiveFrom: start,
          changeReason: "T1真库验证绑定施工企业",
          assignedByUserId: users.chairman.id
        }
      });

      const company = await ownerDb.companyEntity.create({
        data: {
          name: `我方参与建设公司-${suffix}`,
          unifiedSocialCreditCode: `91530100OC${suffix.toUpperCase()}`,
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
          changeReason: "T1真库验证绑定参与公司",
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

      const vendor = await ownerDb.businessParty.create({
        data: {
          name: `下游合作单位-${suffix}`,
          normalizedName: `vendor-oth-${suffix}`,
          unifiedSocialCreditCode: `91530100OV${suffix.toUpperCase()}`,
          createdByUserId: users.contract_staff.id
        }
      });
      const vendorVersion = await ownerDb.businessPartyVersion.create({
        data: {
          businessPartyId: vendor.id,
          versionNo: 1,
          snapshot: { name: vendor.name },
          createdByUserId: users.contract_staff.id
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
        if (response.status !== expected) {
          throw new Error(`HTTP ${phase} expected ${expected} got ${response.status}: ${text}`);
        }
        return text ? JSON.parse(text) : null;
      };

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

      const minimalPdf = await makeMinimalPdfBytes();
      const uploadPdf = async (phase: string, path: string, token: string, fileName: string) => {
        const form = new FormData();
        form.append("file", new Blob([minimalPdf], { type: "application/pdf" }), fileName);
        return exchange(phase, "POST", path, 201, token, form);
      };

      const seedDownstreamContract = async (input: {
        code: string;
        name: string;
        contractTypeKey: "other" | "general_direct_payment";
        settlementMode: "settlement_required" | "direct_payment";
        paymentText: string;
      }) => {
        const contract = await ownerDb.contract.create({
          data: {
            projectId: project.id,
            code: input.code,
            name: input.name,
            counterparty: vendor.name,
            contractTypeKey: input.contractTypeKey,
            companyEntityName: company.name
          }
        });
        const version = await ownerDb.contractVersion.create({
          data: {
            contractId: contract.id,
            versionNo: 1,
            changeType: "original",
            status: "effective",
            numericProtocolVersion: 2,
            amountCents: 100_000_000n,
            amountYuan: "1000000.0000",
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: company.id,
            companyEntityVersionId: companyVersion.id,
            companyEntityNameSnapshot: company.name,
            settlementMode: input.settlementMode,
            settlementModeSource: "rule",
            settlementModeConfirmedAt: effectiveAt,
            settlementModeConfirmedByUserId: users.contract_director.id,
            effectiveAt,
            paymentAgreementText: input.paymentText,
            draftData: {},
            templateSnapshot: {},
            clauseSnapshot: {}
          }
        });
        const terms = await ownerDb.paymentTermsVersion.create({
          data: {
            contractId: contract.id,
            contractVersionId: version.id,
            versionNo: 1,
            status: "effective",
            originalText: input.paymentText
          }
        });
        await ownerDb.contractPartySnapshot.create({
          data: {
            contractVersionId: version.id,
            roleKey: "party_b",
            displayOrder: 0,
            businessPartyVersionId: vendorVersion.id,
            snapshot: { name: vendor.name }
          }
        });
        return { contract, version, terms };
      };

      // Seed 3 downstream contracts:
      // 1) canonical "other" (settlement_required)
      // 2) canonical "general_direct_payment" (direct_payment)
      // 3) legacy "other" + "direct_payment"
      const insideOther = await seedDownstreamContract({
        code: `HT-OTH-${suffix}`,
        name: "表内其他需结算合同",
        contractTypeKey: "other",
        settlementMode: "settlement_required",
        paymentText: "按进度结算审核后支付"
      });
      const insideDirect = await seedDownstreamContract({
        code: `HT-DIR-${suffix}`,
        name: "表内直接付款合同",
        contractTypeKey: "general_direct_payment",
        settlementMode: "direct_payment",
        paymentText: "按服务验收确认后直付"
      });
      const legacyOtherDirect = await seedDownstreamContract({
        code: `HT-LEG-${suffix}`,
        name: "历史遗留其他直付合同",
        contractTypeKey: "other",
        settlementMode: "direct_payment",
        paymentText: "历史遗留按验收直付"
      });

      // Seed 2 outside contracts (ProjectAffiliateContractFact) via real HTTP under jiangkong_runtime:
      // 1) outside "other"
      // 2) outside "general_direct_payment"
      const outsideOtherPdf = await uploadPdf(
        "OUT_OTH_PDF",
        `/projects/${project.id}/affiliate-contract-facts/file-uploads`,
        users.contract_director.token,
        "out-other.pdf"
      );
      const outsideOther = await exchange(
        "OUT_OTH_CREATE",
        "POST",
        `/projects/${project.id}/affiliate-contract-facts`,
        201,
        users.contract_director.token,
        {
          contractType: "other",
          externalContractReference: `BW-OTH-${suffix}`,
          counterpartyName: vendor.name,
          counterpartyVersionId: vendorVersion.id,
          signedAt: "2026-02-05",
          amountNature: "fixed",
          amountCents: "50000000",
          basisType: "written",
          evidenceFileId: outsideOtherPdf.id,
          advanceAllowed: true,
          advanceLimitCents: "5000000",
          advanceTermsSummary: "表外其他合同可预付",
          idempotencyKey: randomUUID(),
          entryKind: "original",
          description: "表外其他需结算合同"
        }
      );
      await exchange(
        "OUT_OTH_CONFIRM",
        "POST",
        `/projects/${project.id}/affiliate-contract-facts/${outsideOther.id}/confirmation`,
        201,
        users.contract_director.token,
        {
          confirmationPassword: password,
          confirmationActionId: randomUUID(),
          selfConfirmReason: "主管确认表外其他合同"
        }
      );

      const outsideDirectPdf = await uploadPdf(
        "OUT_DIR_PDF",
        `/projects/${project.id}/affiliate-contract-facts/file-uploads`,
        users.contract_director.token,
        "out-direct.pdf"
      );
      const outsideDirect = await exchange(
        "OUT_DIR_CREATE",
        "POST",
        `/projects/${project.id}/affiliate-contract-facts`,
        201,
        users.contract_director.token,
        {
          contractType: "general_direct_payment",
          externalContractReference: `BW-DIR-${suffix}`,
          counterpartyName: vendor.name,
          counterpartyVersionId: vendorVersion.id,
          signedAt: "2026-02-06",
          amountNature: "fixed",
          amountCents: "30000000",
          basisType: "written",
          evidenceFileId: outsideDirectPdf.id,
          advanceAllowed: false,
          idempotencyKey: randomUUID(),
          entryKind: "original",
          description: "表外直接付款合同"
        }
      );
      await exchange(
        "OUT_DIR_CONFIRM",
        "POST",
        `/projects/${project.id}/affiliate-contract-facts/${outsideDirect.id}/confirmation`,
        201,
        users.contract_director.token,
        {
          confirmationPassword: password,
          confirmationActionId: randomUUID(),
          selfConfirmReason: "主管确认表外直付合同"
        }
      );

      // =========================================================================
      // Invariant (a) + (b) Signed settlement picker & full exact-fact flow
      // =========================================================================
      const pickerContracts = await signedSettlements.contracts(project.id, users.contract_staff.id);
      const pickerKeys = new Set(pickerContracts.map((item) => `${item.kind}:${item.id}`));
      expect(pickerKeys.has(`downstream:${insideOther.contract.id}`)).toBe(true);
      expect(pickerKeys.has(`outside_fact:${outsideOther.ledgerId}`)).toBe(true);
      // Direct-payment contracts MUST NOT appear in signed settlement picker (SQL + service)
      expect(pickerKeys.has(`downstream:${insideDirect.contract.id}`)).toBe(false);
      expect(pickerKeys.has(`downstream:${legacyOtherDirect.contract.id}`)).toBe(false);
      expect(pickerKeys.has(`outside_fact:${outsideDirect.ledgerId}`)).toBe(false);

      // (a.1) Inside "other" signed settlement -> save -> submit -> review("confirm") -> exact 4-decimal OperatingFact (other_project_cost)
      const insideSettleFile = await uploadPdf(
        "SIGNED_IN_OTH_FILE",
        `/projects/${project.id}/signed-contract-settlements/files`,
        users.contract_staff.token,
        "signed-inside-other.pdf"
      );
      const insideSaved = await exchange(
        "SIGNED_IN_OTH_SAVE",
        "POST",
        `/projects/${project.id}/signed-contract-settlements`,
        201,
        users.contract_staff.token,
        {
          contractKind: "downstream",
          contractId: insideOther.contract.id,
          number: `JS-IN-OTH-${suffix}`,
          amountYuan: "123.4567",
          fileIds: [insideSettleFile.id]
        }
      );
      const insideSubmitted = await exchange(
        "SIGNED_IN_OTH_SUBMIT",
        "POST",
        `/projects/${project.id}/signed-contract-settlements/${insideSaved.id}/submission`,
        201,
        users.contract_staff.token,
        { revision: insideSaved.revision }
      );
      const insideReviewed = await exchange(
        "SIGNED_IN_OTH_REVIEW",
        "POST",
        `/projects/${project.id}/signed-contract-settlements/${insideSaved.id}/review`,
        201,
        users.contract_director.token,
        {
          revision: insideSubmitted.revision,
          decision: "confirm",
          confirmationPassword: password
        }
      );
      expect(insideReviewed.state).toBe("confirmed");

      const insideOpFact = await ownerDb.operatingFact.findUniqueOrThrow({
        where: {
          sourceType_sourceBusinessId: {
            sourceType: SIGNED_SETTLEMENT_OPERATING_SOURCE_TYPE,
            sourceBusinessId: insideSaved.id
          }
        },
        include: { impacts: true }
      });
      expect(insideOpFact.numericProtocolVersion).toBe(2);
      expect(insideOpFact.amountYuan?.toString()).toBe("123.4567");
      expect(insideOpFact.impacts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            impactKind: "confirmed_cost",
            costCategoryCode: "other_project_cost",
            direction: "increase"
          })
        ])
      );

      // (a.2) Outside "other" signed settlement -> save -> submit -> review("confirm") -> exact OperatingFact (other_project_cost)
      const outsideSettleFile = await uploadPdf(
        "SIGNED_OUT_OTH_FILE",
        `/projects/${project.id}/signed-contract-settlements/files`,
        users.contract_staff.token,
        "signed-outside-other.pdf"
      );
      const outsideSaved = await exchange(
        "SIGNED_OUT_OTH_SAVE",
        "POST",
        `/projects/${project.id}/signed-contract-settlements`,
        201,
        users.contract_staff.token,
        {
          contractKind: "outside_fact",
          contractId: outsideOther.ledgerId,
          number: `JS-OUT-OTH-${suffix}`,
          amountYuan: "234.5678",
          fileIds: [outsideSettleFile.id]
        }
      );
      const outsideSubmitted = await exchange(
        "SIGNED_OUT_OTH_SUBMIT",
        "POST",
        `/projects/${project.id}/signed-contract-settlements/${outsideSaved.id}/submission`,
        201,
        users.contract_staff.token,
        { revision: outsideSaved.revision }
      );
      const outsideReviewed = await exchange(
        "SIGNED_OUT_OTH_REVIEW",
        "POST",
        `/projects/${project.id}/signed-contract-settlements/${outsideSaved.id}/review`,
        201,
        users.contract_director.token,
        {
          revision: outsideSubmitted.revision,
          decision: "confirm",
          confirmationPassword: password
        }
      );
      expect(outsideReviewed.state).toBe("confirmed");

      const outsideOpFact = await ownerDb.operatingFact.findUniqueOrThrow({
        where: {
          sourceType_sourceBusinessId: {
            sourceType: SIGNED_SETTLEMENT_OPERATING_SOURCE_TYPE,
            sourceBusinessId: outsideSaved.id
          }
        },
        include: { impacts: true }
      });
      expect(outsideOpFact.numericProtocolVersion).toBe(2);
      expect(outsideOpFact.impacts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            impactKind: "confirmed_cost",
            costCategoryCode: "other_project_cost",
            direction: "increase"
          })
        ])
      );

      // (a.3) Inside "other" allows contract_advance
      const otherAdvance = await exchange(
        "ADV_INSIDE_OTHER_OK",
        "POST",
        "/payments",
        201,
        users.contract_staff.token,
        {
          sourceType: "contract_advance",
          contractVersionId: insideOther.version.id,
          code: `FK-ADV-OTH-${suffix}`,
          requestedAmountCents: "10000000",
          paymentMatter: "表内其他合同预付款",
          amountCalculationExplanation: "按合同约定预付10万元"
        }
      );
      expect(otherAdvance.code).toBe(`FK-ADV-OTH-${suffix}`);

      // =========================================================================
      // Invariant (b): general_direct_payment blocked in signed settlement (service + SQL) & advance,
      // allowed in text_agreement_v1 & ContractWorkCompletion
      // =========================================================================
      await exchange(
        "SIGNED_DIRECT_DOWNSTREAM_BLOCKED",
        "POST",
        `/projects/${project.id}/signed-contract-settlements`,
        400,
        users.contract_staff.token,
        {
          contractKind: "downstream",
          contractId: insideDirect.contract.id,
          number: `JS-DIR-DN-${suffix}`,
          amountYuan: "100.0000"
        }
      );
      await exchange(
        "SIGNED_DIRECT_OUTSIDE_BLOCKED",
        "POST",
        `/projects/${project.id}/signed-contract-settlements`,
        400,
        users.contract_staff.token,
        {
          contractKind: "outside_fact",
          contractId: outsideDirect.ledgerId,
          number: `JS-DIR-OUT-${suffix}`,
          amountYuan: "100.0000"
        }
      );

      // Direct SQL verification: patched jg_save_signed_settlement_draft_v1 rejects direct-payment contracts (P0002)
      for (const [kind, targetId] of [
        ["downstream", insideDirect.contract.id],
        ["outside_fact", outsideDirect.ledgerId]
      ] as const) {
        await expect(
          db.$transaction(async (tx) => {
            const { database, role, xid, backend, expires } = await fundBalanceWitnessBinding(tx);
            const proof = signFundBalanceWitness(signedDraftKey, [
              "signed_settlement_draft_save_v1",
              database,
              role,
              xid,
              backend,
              expires,
              project.id,
              users.contract_staff.id,
              null,
              null,
              kind,
              targetId,
              `SQL-DIR-${suffix}`,
              "50.0000",
              "[]"
            ]);
            await tx.$queryRaw`
              SELECT public.jg_save_signed_settlement_draft_v1(
                ${project.id}, ${users.contract_staff.id}, ${null}, ${null}::integer,
                ${kind}, ${targetId}, ${`SQL-DIR-${suffix}`}, ${"50.0000"}, ${"[]"}, ${expires}, ${proof}
              )
            `;
          })
        ).rejects.toThrow(/SIGNED_SETTLEMENT_DRAFT_CONTRACT|P0002/u);
      }

      // Direct SQL verification: patched jg_submit_signed_settlement_draft_v1 & jg_review_signed_settlement_draft_v1
      // reject direct-payment contracts even if a synthetic draft/pending_review row existed
      const syntheticDirectDraft = await ownerDb.signedContractSettlement.create({
        data: {
          projectId: project.id,
          contractKind: "downstream",
          contractId: insideDirect.contract.id,
          ownerUserId: users.contract_staff.id,
          number: `JS-SYN-SUB-${suffix}`,
          amountYuan: "88.0000",
          state: "draft",
          revision: 1
        }
      });
      await expect(
        signedSettlements.submit(project.id, syntheticDirectDraft.id, users.contract_staff.id, 1)
      ).rejects.toThrow("该项目下未找到可登记结算的已生效合同");

      const syntheticDirectPending = await ownerDb.signedContractSettlement.create({
        data: {
          projectId: project.id,
          contractKind: "outside_fact",
          contractId: outsideDirect.ledgerId,
          ownerUserId: users.contract_staff.id,
          number: `JS-SYN-REV-${suffix}`,
          amountYuan: "99.0000",
          state: "pending_review",
          revision: 2,
          submittedAt: new Date("2026-03-01T00:00:00.000Z")
        }
      });
      await expect(
        signedSettlements.review(
          project.id,
          syntheticDirectPending.id,
          users.contract_director.id,
          2,
          "confirm",
          undefined,
          password
        )
      ).rejects.toThrow("该项目下未找到可登记结算的已生效合同");

      // general_direct_payment blocked from contract_advance
      await exchange(
        "ADV_DIRECT_BLOCKED",
        "POST",
        "/payments",
        400,
        users.contract_staff.token,
        {
          sourceType: "contract_advance",
          contractVersionId: insideDirect.version.id,
          code: `FK-ADV-DIR-${suffix}`,
          requestedAmountCents: "10000000",
          paymentMatter: "直接付款合同预付应被拦截",
          amountCalculationExplanation: "验证直付禁止预付"
        }
      );

      // general_direct_payment allowed in text_agreement_v1 (jg_guard_payment_text_agreement_v1)
      const directPreview = await exchange(
        "DIRECT_PAY_PREVIEW",
        "GET",
        `/payments/contract-application?contractVersionId=${encodeURIComponent(insideDirect.version.id)}`,
        200,
        users.contract_staff.token
      );
      expect(directPreview.paymentMode).toBe("text_agreement");
      const directPayment = await exchange(
        "DIRECT_PAY_CREATE",
        "POST",
        "/payments",
        201,
        users.contract_staff.token,
        {
          sourceType: "contract_due",
          contractVersionId: insideDirect.version.id,
          paymentTermsVersionId: insideDirect.terms.id,
          expectedAgreementFingerprint: directPreview.textAgreement.fingerprint,
          paymentMatter: "直接付款合同验收款",
          amountCalculationExplanation: "按服务协议验收申请10万元",
          code: `FK-DIR-TA-${suffix}`,
          requestedAmountCents: "10000000"
        }
      );
      expect(directPayment.contractDueBasis).toBe("text_agreement_v1");

      // general_direct_payment allowed in ContractWorkCompletion (createDraft + view)
      const directCompletion = await workCompletionService.createDraft(
        insideDirect.version.id,
        users.contract_staff.id,
        {
          requestKey: `wc-dir-${suffix}`,
          work: "完成一期专项检测服务",
          amountYuan: "5000.0000"
        }
      );
      expect(directCompletion.status).toBe("draft");
      const directCompletionView = await workCompletionApproval.view(
        insideDirect.version.id,
        users.contract_staff.id
      );
      expect(directCompletionView.canRegister).toBe(true);
      expect(directCompletionView.entries.some((entry) => entry.id === directCompletion.id)).toBe(true);

      // =========================================================================
      // Invariant (c): other (settlement_required) blocked in ContractWorkCompletion &
      // jg_guard_payment_text_agreement_v1, while legacy other + direct_payment stays allowed
      // =========================================================================
      const otherCompletionView = await workCompletionApproval.view(
        insideOther.version.id,
        users.contract_staff.id
      );
      expect(otherCompletionView).toEqual({ canRegister: false, entries: [] });

      // SQL routine jg_create_contract_work_completion_draft_v1 rejects other + settlement_required (23514 -> Conflict)
      await expect(
        workCompletionService.createDraft(insideOther.version.id, users.contract_staff.id, {
          requestKey: `wc-oth-blocked-${suffix}`,
          work: "需结算其他合同不得登记履约",
          amountYuan: "1000.0000"
        })
      ).rejects.toThrow("合同版本或登记资料已变化，请刷新后核对");

      // SQL trigger jg_guard_payment_text_agreement_v1 rejects text_agreement_v1 on other + settlement_required
      await expect(
        ownerDb.paymentRequest.create({
          data: {
            projectId: project.id,
            sourceType: "contract_due",
            contractId: insideOther.contract.id,
            contractVersionId: insideOther.version.id,
            paymentTermsVersionId: insideOther.terms.id,
            code: `FK-TA-BLOCKED-${suffix}`,
            status: "approval_pending",
            paymentSubjectType: "our_company",
            contractDueBasis: "text_agreement_v1",
            requestedAmountCents: 100_000n,
            paidAmountCents: 0n
          }
        })
      ).rejects.toThrow("付款申请未绑定已确认且无阶段的合同付款约定");

      // Legacy other + direct_payment remains allowed in ContractWorkCompletion AND text_agreement_v1
      const legacyCompletion = await workCompletionService.createDraft(
        legacyOtherDirect.version.id,
        users.contract_staff.id,
        {
          requestKey: `wc-leg-${suffix}`,
          work: "遗留直付合同履约登记",
          amountYuan: "3000.0000"
        }
      );
      expect(legacyCompletion.status).toBe("draft");
      const legacyCompletionView = await workCompletionApproval.view(
        legacyOtherDirect.version.id,
        users.contract_staff.id
      );
      expect(legacyCompletionView.canRegister).toBe(true);

      const legacyPreview = await exchange(
        "LEGACY_PAY_PREVIEW",
        "GET",
        `/payments/contract-application?contractVersionId=${encodeURIComponent(legacyOtherDirect.version.id)}`,
        200,
        users.contract_staff.token
      );
      expect(legacyPreview.paymentMode).toBe("text_agreement");
      const legacyPayment = await exchange(
        "LEGACY_PAY_CREATE",
        "POST",
        "/payments",
        201,
        users.contract_staff.token,
        {
          sourceType: "contract_due",
          contractVersionId: legacyOtherDirect.version.id,
          paymentTermsVersionId: legacyOtherDirect.terms.id,
          expectedAgreementFingerprint: legacyPreview.textAgreement.fingerprint,
          paymentMatter: "历史遗留其他直付合同付款",
          amountCalculationExplanation: "验证遗留 other+direct_payment 直付兼容",
          code: `FK-LEG-TA-${suffix}`,
          requestedAmountCents: "5000000"
        }
      );
      expect(legacyPayment.contractDueBasis).toBe("text_agreement_v1");

      // =========================================================================
      // Invariant (d): Upward ProjectAffiliateCompanyContract 5-type contractType,
      // DB default 'other', service + DB CHECK rejection of general_direct_payment,
      // and propagation of c."contractType" into jg_review_signed_settlement_draft_v1
      // =========================================================================
      const upwardPdf = await uploadPdf(
        "UPWARD_PDF",
        `/projects/${project.id}/affiliate-company-contracts/file-uploads`,
        users.contract_director.token,
        "upward-equip.pdf"
      );

      // Service/DTO rejects general_direct_payment
      await exchange(
        "UPWARD_FORBID_DIRECT_HTTP",
        "POST",
        `/projects/${project.id}/affiliate-company-contracts`,
        400,
        users.contract_director.token,
        {
          contractType: "general_direct_payment",
          amountNature: "fixed",
          amountCents: "20000000",
          contractReference: `DS-DIR-HTTP-${suffix}`,
          contractName: "对上直付应被接口拦截",
          signedAt: "2026-02-10",
          rightsObligationsSummary: "验证对上拒绝直接付款",
          companyEntityId: company.id,
          fileId: upwardPdf.id,
          idempotencyKey: randomUUID()
        }
      );

      // DB CHECK ProjectAffiliateCompanyContract_business_check rejects general_direct_payment
      const rawFileBad = await ownerDb.fileObject.create({
        data: {
          bucket: "private-local",
          objectKey: `tests/upward-bad-${suffix}.pdf`,
          originalName: "upward-bad.pdf",
          mimeType: "application/pdf",
          sizeBytes: 128,
          uploadedByUserId: users.contract_director.id,
          contentSha256: createHash("sha256").update(`bad-${suffix}`).digest("hex"),
          storageStatus: "active"
        }
      });
      await expect(
        ownerDb.$executeRaw`
          INSERT INTO public."ProjectAffiliateCompanyContract" (
            "id", "projectId", "contractReference", "contractName", "contractType",
            "signedAt", "amountNature", "amountCents", "rightsObligationsSummary",
            "affiliateAssignmentId", "affiliateBusinessPartyVersionId", "affiliateNameSnapshot",
            "companyEntityId", "companyEntityVersionId", "companyEntityNameSnapshot",
            "companyEntityCreditCodeSnapshot", "fileId", "documentVersion",
            "fileContentSha256Snapshot", "idempotencyKey", "requestFingerprint",
            "recordedByUserId", "recordedByRoleKey", "status", "updatedAt"
          ) VALUES (
            ${randomUUID()}, ${project.id}, ${`DS-DB-BAD-${suffix}`}, ${"DB CHECK 拦截"}, ${"general_direct_payment"},
            ${new Date("2026-02-10T00:00:00.000Z")}, ${"fixed"}, ${1000000n}, ${"摘要"},
            ${affiliateAssignment.id}, ${affiliateVersion.id}, ${affiliate.name},
            ${company.id}, ${companyVersion.id}, ${company.name},
            ${company.unifiedSocialCreditCode!}, ${rawFileBad.id}, ${1},
            ${rawFileBad.contentSha256!}, ${randomUUID()}, ${createHash("sha256").update(`fp-bad-${suffix}`).digest("hex")},
            ${users.contract_director.id}, ${"contract_director"}, ${"pending_confirm"}, ${new Date()}
          )
        `
      ).rejects.toThrow(/ProjectAffiliateCompanyContract_business_check|23514/u);

      // DB DEFAULT 'other' when omitting "contractType" (simulates legacy pre-#414 row default)
      const rawFileDefault = await ownerDb.fileObject.create({
        data: {
          bucket: "private-local",
          objectKey: `tests/upward-def-${suffix}.pdf`,
          originalName: "upward-def.pdf",
          mimeType: "application/pdf",
          sizeBytes: 128,
          uploadedByUserId: users.contract_director.id,
          contentSha256: createHash("sha256").update(`def-${suffix}`).digest("hex"),
          storageStatus: "active"
        }
      });
      const legacyDefaultId = randomUUID();
      await ownerDb.$executeRaw`
        INSERT INTO public."ProjectAffiliateCompanyContract" (
          "id", "projectId", "contractReference", "contractName",
          "signedAt", "amountNature", "amountCents", "rightsObligationsSummary",
          "affiliateAssignmentId", "affiliateBusinessPartyVersionId", "affiliateNameSnapshot",
          "companyEntityId", "companyEntityVersionId", "companyEntityNameSnapshot",
          "companyEntityCreditCodeSnapshot", "fileId", "documentVersion",
          "fileContentSha256Snapshot", "idempotencyKey", "requestFingerprint",
          "recordedByUserId", "recordedByRoleKey", "status", "updatedAt"
        ) VALUES (
          ${legacyDefaultId}, ${project.id}, ${`DS-DB-DEF-${suffix}`}, ${"缺省类型默认其他合同"},
          ${new Date("2026-02-11T00:00:00.000Z")}, ${"fixed"}, ${1000000n}, ${"摘要"},
          ${affiliateAssignment.id}, ${affiliateVersion.id}, ${affiliate.name},
          ${company.id}, ${companyVersion.id}, ${company.name},
          ${company.unifiedSocialCreditCode!}, ${rawFileDefault.id}, ${1},
          ${rawFileDefault.contentSha256!}, ${randomUUID()}, ${createHash("sha256").update(`fp-def-${suffix}`).digest("hex")},
          ${users.contract_director.id}, ${"contract_director"}, ${"pending_confirm"}, ${new Date()}
        )
      `;
      const legacyDefaultRow = await ownerDb.projectAffiliateCompanyContract.findUniqueOrThrow({
        where: { id: legacyDefaultId }
      });
      expect(legacyDefaultRow.contractType).toBe("other");

      // Record & confirm upward equipment_rental contract -> signed settlement review populates confirmedContractSource.contractTypeKey
      const upwardEquip = await exchange(
        "UPWARD_EQUIP_CREATE",
        "POST",
        `/projects/${project.id}/affiliate-company-contracts`,
        201,
        users.contract_director.token,
        {
          contractType: "equipment_rental",
          amountNature: "fixed",
          amountCents: "80000000",
          contractReference: `DS-EQ-${suffix}`,
          contractName: "对上设备租赁合同",
          signedAt: "2026-02-12",
          rightsObligationsSummary: "施工企业向我方租赁施工设备并按期结算",
          companyEntityId: company.id,
          fileId: upwardPdf.id,
          idempotencyKey: randomUUID(),
          confirmImmediately: true,
          confirmationPassword: password,
          selfConfirmReason: "主管核对原件确认对上设备租赁合同",
          confirmationActionId: randomUUID()
        }
      );
      expect(upwardEquip.contractType).toBe("equipment_rental");
      expect(upwardEquip.status).toBe("confirmed");

      const upwardSettleFile = await uploadPdf(
        "SIGNED_UPWARD_FILE",
        `/projects/${project.id}/signed-contract-settlements/files`,
        users.contract_staff.token,
        "signed-upward-equip.pdf"
      );
      const upwardSaved = await exchange(
        "SIGNED_UPWARD_SAVE",
        "POST",
        `/projects/${project.id}/signed-contract-settlements`,
        201,
        users.contract_staff.token,
        {
          contractKind: "upward",
          contractId: upwardEquip.id,
          number: `JS-UP-EQ-${suffix}`,
          amountYuan: "345.6789",
          fileIds: [upwardSettleFile.id]
        }
      );
      const upwardSubmitted = await exchange(
        "SIGNED_UPWARD_SUBMIT",
        "POST",
        `/projects/${project.id}/signed-contract-settlements/${upwardSaved.id}/submission`,
        201,
        users.contract_staff.token,
        { revision: upwardSaved.revision }
      );
      const upwardReviewed = await exchange(
        "SIGNED_UPWARD_REVIEW",
        "POST",
        `/projects/${project.id}/signed-contract-settlements/${upwardSaved.id}/review`,
        201,
        users.contract_director.token,
        {
          revision: upwardSubmitted.revision,
          decision: "confirm",
          confirmationPassword: password
        }
      );
      expect(upwardReviewed.state).toBe("confirmed");

      const upwardSettlementRow = await ownerDb.signedContractSettlement.findUniqueOrThrow({
        where: { id: upwardSaved.id }
      });
      const confirmedSource = upwardSettlementRow.confirmedContractSource as Record<string, unknown> | null;
      expect(confirmedSource?.relationship).toBe("upward");
      expect(confirmedSource?.contractTypeKey).toBe("equipment_rental");
    } finally {
      if (app) await app.close();
      await ownerDb.$disconnect();
      for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  },
  180_000
);
