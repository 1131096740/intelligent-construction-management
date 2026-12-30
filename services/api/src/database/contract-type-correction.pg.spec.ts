import "reflect-metadata";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { AppModule } from "../app.module";
import { apiJsonReplacer } from "../api-json-replacer";
import {
  readSimpleForm,
  SIMPLE_FORM_KEY
} from "../contract-html-document/contract-simple-workbench.types";
import { ContractWorkCompletionApprovalService } from "../contract/contract-work-completion-approval.service";
import { ContractWorkCompletionService } from "../contract/contract-work-completion.service";
import { OperatingSourceReplayService } from "../operating-ledger/operating-source-replay.service";
import { PaymentPlanCandidateService } from "../payment-plan/payment-plan-candidate.service";
import { SignedContractSettlementService } from "../settlement/signed-contract-settlement.service";
import { createApiValidationPipe } from "../validation/api-validation";
import { PrismaService } from "./prisma.service";

const run = process.env.CONTRACT_TYPE_CORRECTION_PG16_RUN === "1" ? test : test.skip;
const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAen63NgAAAAASUVORK5CYII=",
  "base64"
);

async function makeMinimalPdfBytes(): Promise<Uint8Array<ArrayBuffer>> {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  return new Uint8Array(await doc.save());
}

function dateBefore(days: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

/**
 * Isolated real-PG16 T1 verification under restricted `jiangkong_runtime` (non-superuser) for:
 *  1) Forward correction `other -> general_direct_payment`:
 *     - Atomic Contract/ContractVersion/draftData sync (preserving code/owner/richBody/fingerprint/amount)
 *     - Immutable AuditLog (`contract.effective_type.correct`)
 *     - `OperatingSourceReplayService.compareProject()` zero differences
 *     - Post-correction signed settlement blocked, direct payment (`text_agreement_v1`) allowed,
 *       and `ContractWorkCompletion` allowed
 *  2) Real direct-payment execution -> `directPaymentCostReminder` & project
 *     `directPaymentUnconfirmedCostSummary` trigger with exact cents -> 3-duty work completion
 *     confirmation clears both reminders to null / count=0, and `compareProject()` remains zero-diff
 *  3) Reverse correction `general_direct_payment -> other`:
 *     - Restores signed settlement eligibility, blocks direct payment (`jg_guard_payment_text_agreement_v1`)
 *       and `ContractWorkCompletion`, and keeps `readSimpleForm()` synchronized with zero split
 *  4) All security & invariant guards:
 *     - Unauthorized roles (`contract_staff`, `super_admin`, project-only `contract_director`) -> 403
 *     - Wrong password -> 400; short reason -> 400; no-op -> 409
 *     - Staged `PaymentTermsStage` blocks switch to `general_direct_payment` -> 409
 *     - Non-zero downstream activity (`Settlement`, `SignedContractSettlement`, `PaymentRequest`,
 *       `ContractWorkCompletion`, `ContractSignedChange`, `PaymentPlanItem`) -> 409
 *  5) Legacy `other + direct_payment` detail `settlementBlockMessage`, `listCreateOptions`, and
 *     `PaymentPlanCandidateService` `settlementMode` fidelity.
 */
run(
  "T1 real PG16 under restricted jiangkong_runtime: controlled effective contract type correction (other <-> general_direct_payment), downstream guards, OperatingSourceReplayService zero-diff, and direct-payment unconfirmed cost reminders",
  async () => {
    const runtimeUrl = new URL(process.env.DATABASE_URL ?? "");
    const ownerHref =
      process.env.OWNER_DATABASE_URL ??
      process.env.CONTRACT_TYPE_CORRECTION_PG16_OWNER_URL ??
      "";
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
      throw new Error("CONTRACT_TYPE_CORRECTION_PG16_REQUIRES_ISOLATED_PG16");
    }

    const previousEnv = {
      OPERATING_LEDGER_DB_WRITE_SECRET: process.env.OPERATING_LEDGER_DB_WRITE_SECRET,
      CONTRACT_WORK_COMPLETION_WITNESS_KEY:
        process.env.CONTRACT_WORK_COMPLETION_WITNESS_KEY,
      SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY:
        process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY,
      SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY:
        process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY
    };

    const ledgerSecret =
      process.env.OPERATING_LEDGER_DB_WRITE_SECRET &&
      /^[a-f0-9]{64}$/u.test(process.env.OPERATING_LEDGER_DB_WRITE_SECRET)
        ? process.env.OPERATING_LEDGER_DB_WRITE_SECRET
        : randomBytes(32).toString("hex");
    const workCompletionKey =
      process.env.CONTRACT_WORK_COMPLETION_WITNESS_KEY &&
      /^[a-f0-9]{64}$/u.test(process.env.CONTRACT_WORK_COMPLETION_WITNESS_KEY)
        ? process.env.CONTRACT_WORK_COMPLETION_WITNESS_KEY
        : randomBytes(32).toString("hex");
    const signedReadKey =
      process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY &&
      /^[a-f0-9]{64}$/u.test(process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY)
        ? process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY
        : randomBytes(32).toString("hex");
    const signedDraftKey =
      process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY &&
      /^[a-f0-9]{64}$/u.test(process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY)
        ? process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY
        : randomBytes(32).toString("hex");

    process.env.OPERATING_LEDGER_DB_WRITE_SECRET = ledgerSecret;
    process.env.CONTRACT_WORK_COMPLETION_WITNESS_KEY = workCompletionKey;
    process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY = signedReadKey;
    process.env.SIGNED_SETTLEMENT_DRAFT_WITNESS_KEY = signedDraftKey;

    const ownerDb = new PrismaClient({ datasources: { db: { url: ownerUrl.href } } });
    let app: INestApplication | undefined;

    try {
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

      const moduleRef = await Test.createTestingModule({
        imports: [AppModule]
      }).compile();
      app = moduleRef.createNestApplication({ logger: ["error"] });
      app.getHttpAdapter().getInstance().set("json replacer", apiJsonReplacer);
      app.useGlobalPipes(createApiValidationPipe());
      await app.listen(0, "127.0.0.1");

      const base = await app.getUrl();
      const db = app.get(PrismaService);
      const signedSettlements = app.get(SignedContractSettlementService);
      const workCompletionService = app.get(ContractWorkCompletionService);
      const workCompletionApproval = app.get(ContractWorkCompletionApprovalService);
      const replayService = app.get(OperatingSourceReplayService);
      const paymentPlanCandidates = app.get(PaymentPlanCandidateService);

      // 0. Confirm restricted non-superuser jiangkong_runtime identity
      const [identity] = await db.$queryRaw<
        Array<{ actor: string; superuser: boolean }>
      >`
        SELECT current_user::text AS actor,
               (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser
      `;
      expect(identity).toEqual({ actor: "jiangkong_runtime", superuser: false });

      const suffix = randomUUID().slice(0, 8);
      const password = `Pw-${randomUUID()}`;
      const passwordHash = await hash(password, 4);
      const ledgerStartDate = dateBefore(20);
      const start = new Date(`${ledgerStartDate}T00:00:00.000Z`);
      const effectiveAt = new Date(`${dateBefore(10)}T00:00:00.000Z`);
      const openingDate = dateBefore(5);
      const paidDate = dateBefore(1);

      const project = await ownerDb.project.create({
        data: {
          code: `XM-CORR-${suffix}`,
          name: `合同类型纠偏T1真库验证-${suffix}`,
          isActive: true
        }
      });

      const roleSpecs: Array<{
        alias: string;
        key: string;
        name: string;
        projectScoped?: boolean;
        projectMember?: boolean;
      }> = [
        {
          alias: "contract_staff",
          key: "contract_staff",
          name: "合同专员",
          projectScoped: true,
          projectMember: true
        },
        {
          alias: "contract_director",
          key: "contract_director",
          name: "全局合同部主管"
        },
        {
          alias: "project_contract_director",
          key: "contract_director",
          name: "分项目合同部主管",
          projectScoped: true
        },
        {
          alias: "comprehensive_director",
          key: "comprehensive_director",
          name: "综合部主管"
        },
        {
          alias: "project_manager",
          key: "project_manager",
          name: "项目经理",
          projectScoped: true,
          projectMember: true
        },
        {
          alias: "finance_director",
          key: "finance_director",
          name: "财务部主管",
          projectMember: true
        },
        {
          alias: "finance_staff",
          key: "finance_staff",
          name: "财务出纳",
          projectMember: true
        },
        {
          alias: "deputy_general_manager",
          key: "deputy_general_manager",
          name: "副总经理"
        },
        { alias: "chairman", key: "chairman", name: "董事长" },
        { alias: "super_admin", key: "super_admin", name: "系统超级管理员" }
      ];

      const users: Record<string, { id: string; phone: string; token: string }> = {};
      for (const [index, spec] of roleSpecs.entries()) {
        const phone = `189${String(
          10000000 + index * 173 + (Number.parseInt(suffix.slice(0, 4), 16) % 70)
        ).slice(0, 8)}`;
        const user = await ownerDb.user.create({
          data: {
            name: `纠偏验证${spec.name}`,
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
        users[spec.alias] = { id: user.id, phone, token: "" };
      }

      const affiliate = await ownerDb.businessParty.create({
        data: {
          name: `施工企业甲方-${suffix}`,
          normalizedName: `aff-corr-${suffix}`,
          unifiedSocialCreditCode: `91530100CA${suffix.toUpperCase()}`,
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
          changeReason: "T1真库验证绑定施工企业",
          assignedByUserId: users.chairman.id
        }
      });

      const company = await ownerDb.companyEntity.create({
        data: {
          name: `我方参与建设公司-${suffix}`,
          unifiedSocialCreditCode: `91530100CC${suffix.toUpperCase()}`,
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
          name: `下游服务单位-${suffix}`,
          normalizedName: `vendor-corr-${suffix}`,
          unifiedSocialCreditCode: `91530100CV${suffix.toUpperCase()}`,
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
            ...(method === "GET" && path.startsWith("/contracts/")
              ? { "x-contract-numeric-protocol": "2" }
              : {}),
            ...(multipart || body === undefined
              ? {}
              : { "content-type": "application/json" })
          },
          ...(body === undefined
            ? {}
            : { body: multipart ? body : JSON.stringify(body) })
        });
        const text = await response.text();
        if (response.status !== expected) {
          throw new Error(
            `HTTP ${phase} expected ${expected} got ${response.status}: ${text}`
          );
        }
        return text ? JSON.parse(text) : null;
      };

      for (const [alias, actor] of Object.entries(users)) {
        const auth = await exchange(
          `LOGIN_${alias}`,
          "POST",
          "/auth/login",
          201,
          undefined,
          { phone: actor.phone, password }
        );
        actor.token = auth.tokens.accessToken;
        const sigForm = new FormData();
        sigForm.append(
          "file",
          new Blob([ONE_PIXEL_PNG], { type: "image/png" }),
          "signature.png"
        );
        await exchange(
          `SIG_${alias}`,
          "POST",
          "/me/signature/canvas",
          201,
          actor.token,
          sigForm
        );
      }

      const minimalPdf = await makeMinimalPdfBytes();
      const uploadPdf = async (
        phase: string,
        path: string,
        token: string,
        fileName: string
      ) => {
        const form = new FormData();
        form.append(
          "file",
          new Blob([minimalPdf], { type: "application/pdf" }),
          fileName
        );
        return exchange(phase, "POST", path, 201, token, form);
      };

      const seedEffectiveSystemContract = async (input: {
        code: string;
        name: string;
        contractTypeKey: "other" | "general_direct_payment";
        settlementMode: "settlement_required" | "direct_payment";
        paymentText: string;
        withStage?: boolean;
        withSimpleForm?: boolean;
        replayOperatingFact?: boolean;
      }) => {
        const contract = await ownerDb.contract.create({
          data: {
            projectId: project.id,
            source: "system",
            code: input.code,
            name: input.name,
            counterparty: vendor.name,
            contractTypeKey: input.contractTypeKey,
            companyEntityId: company.id,
            companyEntityName: company.name,
            ownerUserId: users.contract_staff.id
          }
        });
        const draftData = input.withSimpleForm
          ? {
              [SIMPLE_FORM_KEY]: {
                contractName: input.name,
                contractNo: input.code,
                contractTypeKey: input.contractTypeKey,
                contractRelationship: "in_ledger",
                amountYuan: 100000,
                advanceLimitYuan: "20000",
                paymentTermsText: input.paymentText
              },
              contractBasics: {
                relationship: "inside",
                businessType: input.contractTypeKey
              },
              richBody: {
                title: input.name,
                html: "<p>原签合同正文不可变</p>",
                revision: 1
              }
            }
          : {};
        const version = await ownerDb.contractVersion.create({
          data: {
            contractId: contract.id,
            versionNo: 1,
            changeType: "original",
            status: "effective",
            numericProtocolVersion: 2,
            amountCents: 10_000_000n,
            amountYuan: "100000.0000",
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: company.id,
            companyEntityVersionId: companyVersion.id,
            companyEntityNameSnapshot: company.name,
            companyEntityCreditCodeSnapshot: company.unifiedSocialCreditCode,
            settlementMode: input.settlementMode,
            settlementModeSource: "rule",
            settlementModeConfirmedAt: effectiveAt,
            settlementModeConfirmedByUserId: users.contract_director.id,
            effectiveAt,
            paymentAgreementText: input.paymentText,
            draftRevision: 2,
            documentContentRevision: 1,
            documentContentFingerprint: createHash("sha256")
              .update(`fp-${input.code}`)
              .digest("hex"),
            draftData,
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
        if (input.withStage) {
          await ownerDb.paymentTermsStage.create({
            data: {
              paymentTermsVersionId: terms.id,
              name: "进度款一期",
              stageType: "progress",
              basis: "settlement",
              ratioBps: 8000,
              triggerAnchor: "settlement_effective",
              triggerEvent: "结算生效后支付",
              dueDays: 30,
              originalText: "结算生效后30日内支付80%"
            }
          });
        }
        await ownerDb.contractPartySnapshot.create({
          data: {
            contractVersionId: version.id,
            roleKey: "party_b",
            displayOrder: 0,
            businessPartyVersionId: vendorVersion.id,
            snapshot: { name: vendor.name }
          }
        });
        const archiveFileObj = await ownerDb.fileObject.create({
          data: {
            bucket: "private-local",
            objectKey: `tests/corr-archive-${input.code}.pdf`,
            originalName: `${input.code}.pdf`,
            mimeType: "application/pdf",
            sizeBytes: minimalPdf.byteLength,
            uploadedByUserId: users.contract_staff.id,
            contentSha256: createHash("sha256")
              .update(`arch-${input.code}`)
              .digest("hex"),
            storageStatus: "active"
          }
        });
        await ownerDb.contractArchiveFile.create({
          data: {
            contractVersionId: version.id,
            fileId: archiveFileObj.id,
            uploadedByUserId: users.contract_staff.id,
            confirmedByUserId: users.contract_director.id,
            confirmedAt: effectiveAt,
            status: "confirmed",
            archiveProtocolVersion: 1
          }
        });
        if (input.replayOperatingFact !== false) {
          await replayService.replaySource(
            {
              projectId: project.id,
              sourceType: "contract_version",
              sourceBusinessId: version.id
            },
            users.finance_director.id
          );
        }
        return { contract, version, terms };
      };

      // Seed Contract A (other -> will forward-correct to general_direct_payment, then pay & confirm work completion)
      const contractA = await seedEffectiveSystemContract({
        code: `HT-CORR-A-${suffix}`,
        name: "专项检测咨询合同A",
        contractTypeKey: "other",
        settlementMode: "settlement_required",
        paymentText: "验收确认后直接支付服务费",
        withSimpleForm: true
      });

      // Seed Contract B (general_direct_payment -> will reverse-correct to other)
      const contractB = await seedEffectiveSystemContract({
        code: `HT-CORR-B-${suffix}`,
        name: "专项工程配套合同B",
        contractTypeKey: "general_direct_payment",
        settlementMode: "direct_payment",
        paymentText: "按期结算审核后付款",
        withSimpleForm: true
      });

      // Seed Contract C (other with PaymentTermsStage -> blocked from switching to general_direct_payment)
      const contractStaged = await seedEffectiveSystemContract({
        code: `HT-CORR-STG-${suffix}`,
        name: "含分期阶段合同",
        contractTypeKey: "other",
        settlementMode: "settlement_required",
        paymentText: "按阶段结算付款",
        withStage: true,
        withSimpleForm: true
      });

      // Seed Legacy Contract D (other + direct_payment -> verify read model & settlementBlockMessage fix)
      const contractLegacy = await seedEffectiveSystemContract({
        code: `HT-CORR-LEG-${suffix}`,
        name: "历史其他直付合同",
        contractTypeKey: "other",
        settlementMode: "direct_payment",
        paymentText: "按历史直付约定执行"
      });

      // =========================================================================
      // 1. Pre-correction read models & legacy other + direct_payment fidelity
      // =========================================================================
      const detailABefore = await exchange(
        "DETAIL_A_BEFORE_DIRECTOR",
        "GET",
        `/contracts/${contractA.contract.id}`,
        200,
        users.contract_director.token
      );
      expect(detailABefore.contractTypeKey).toBe("other");
      expect(detailABefore.settlementMode).toBe("settlement_required");
      expect(detailABefore.typeCorrectionContext).toEqual({
        canCorrect: true,
        currentContractTypeKey: "other",
        targetContractTypeKey: "general_direct_payment",
        currentSettlementMode: "settlement_required",
        targetSettlementMode: "direct_payment",
        blockedReason: null
      });
      expect(detailABefore.directPaymentCostReminder).toBeNull();

      // Non-global-director & super_admin MUST receive typeCorrectionContext = null
      const detailAStaff = await exchange(
        "DETAIL_A_STAFF",
        "GET",
        `/contracts/${contractA.contract.id}`,
        200,
        users.contract_staff.token
      );
      expect(detailAStaff.typeCorrectionContext).toBeNull();

      const detailALegacy = await exchange(
        "DETAIL_LEGACY_OTHER_DIRECT",
        "GET",
        `/contracts/${contractLegacy.contract.id}`,
        200,
        users.contract_director.token
      );
      expect(detailALegacy.contractTypeKey).toBe("other");
      expect(detailALegacy.settlementMode).toBe("direct_payment");
      expect(detailALegacy.settlementBlockMessage).toBe(
        "直接付款合同按合同约定申请付款，不办理结算"
      );

      // Verify payment-create-options & PaymentPlanCandidateService emit settlementMode
      const paymentOptions = await exchange(
        "PAYMENT_OPTIONS",
        "GET",
        `/contracts/payment-create-options?projectId=${encodeURIComponent(project.id)}`,
        200,
        users.contract_staff.token
      );
      const legacyOption = paymentOptions.find(
        (item: { contractId: string }) => item.contractId === contractLegacy.contract.id
      );
      expect(legacyOption?.settlementMode).toBe("direct_payment");

      const planCandidates = await paymentPlanCandidates.getProjectCandidates({
        projectId: project.id,
        actorUserId: users.contract_director.id
      });
      const legacyPlanCandidate = planCandidates.ourCompanyCandidates.find(
        (item) => item.contractId === contractLegacy.contract.id
      );
      expect(legacyPlanCandidate?.settlementMode).toBe("direct_payment");

      // =========================================================================
      // 2. Security & validation guards (403, 400, 409)
      // =========================================================================
      for (const [label, token] of [
        ["STAFF_403", users.contract_staff.token],
        ["SUPER_ADMIN_403", users.super_admin.token],
        ["PROJECT_DIRECTOR_403", users.project_contract_director.token]
      ] as const) {
        await exchange(
          label,
          "POST",
          `/contracts/${contractA.version.id}/type-correction`,
          403,
          token,
          {
            targetContractTypeKey: "general_direct_payment",
            reason: "测试越权拦截",
            confirmationPassword: password
          }
        );
      }

      // Wrong password -> 400
      await exchange(
        "WRONG_PASSWORD_400",
        "POST",
        `/contracts/${contractA.version.id}/type-correction`,
        400,
        users.contract_director.token,
        {
          targetContractTypeKey: "general_direct_payment",
          reason: "测试密码错误拦截",
          confirmationPassword: "definitely-wrong-password"
        }
      );

      // Short reason (< 2 chars after trim) -> 400
      await exchange(
        "SHORT_REASON_400",
        "POST",
        `/contracts/${contractA.version.id}/type-correction`,
        400,
        users.contract_director.token,
        {
          targetContractTypeKey: "general_direct_payment",
          reason: " 短 ",
          confirmationPassword: password
        }
      );

      // No-op target (already other + settlement_required) -> 409
      await exchange(
        "NOOP_TARGET_409",
        "POST",
        `/contracts/${contractA.version.id}/type-correction`,
        409,
        users.contract_director.token,
        {
          targetContractTypeKey: "other",
          reason: "重复纠偏为相同类型应拦截",
          confirmationPassword: password
        }
      );

      // Contract with PaymentTermsStage -> blocked from switching to general_direct_payment (409)
      const detailStaged = await exchange(
        "DETAIL_STAGED",
        "GET",
        `/contracts/${contractStaged.contract.id}`,
        200,
        users.contract_director.token
      );
      expect(detailStaged.typeCorrectionContext).toMatchObject({
        canCorrect: false,
        targetContractTypeKey: "general_direct_payment"
      });
      await exchange(
        "STAGED_TERMS_409",
        "POST",
        `/contracts/${contractStaged.version.id}/type-correction`,
        409,
        users.contract_director.token,
        {
          targetContractTypeKey: "general_direct_payment",
          reason: "含分期条款不应切直付",
          confirmationPassword: password
        }
      );

      // =========================================================================
      // 3. Forward correction: Contract A (other -> general_direct_payment)
      // =========================================================================
      const forwardResult = await exchange(
        "FORWARD_CORRECTION_A",
        "POST",
        `/contracts/${contractA.version.id}/type-correction`,
        201,
        users.contract_director.token,
        {
          targetContractTypeKey: "general_direct_payment",
          reason: "原合同属免结算技术服务，录入误选其他合同，现纠偏为直接付款合同",
          confirmationPassword: password
        }
      );
      expect(forwardResult).toMatchObject({
        contractId: contractA.contract.id,
        contractVersionId: contractA.version.id,
        previousContractTypeKey: "other",
        contractTypeKey: "general_direct_payment",
        previousSettlementMode: "settlement_required",
        settlementMode: "direct_payment",
        settlementModeSource: "contract_director",
        settlementModeConfirmedByUserId: users.contract_director.id
      });

      const updatedContractA = await ownerDb.contract.findUniqueOrThrow({
        where: { id: contractA.contract.id }
      });
      const updatedVersionA = await ownerDb.contractVersion.findUniqueOrThrow({
        where: { id: contractA.version.id }
      });
      expect(updatedContractA.contractTypeKey).toBe("general_direct_payment");
      expect(updatedContractA.code).toBe(contractA.contract.code);
      expect(updatedContractA.ownerUserId).toBe(users.contract_staff.id);
      expect(updatedContractA.voidedAt).toBeNull();
      expect(updatedVersionA.settlementMode).toBe("direct_payment");
      expect(updatedVersionA.settlementModeSource).toBe("contract_director");
      expect(updatedVersionA.documentContentFingerprint).toBe(
        contractA.version.documentContentFingerprint
      );
      expect(updatedVersionA.documentContentRevision).toBe(1);
      expect(updatedVersionA.draftRevision).toBe(2);
      expect(updatedVersionA.amountYuan?.toString()).toBe("100000");
      expect(updatedVersionA.amountCents).toBe(10_000_000n);
      expect(updatedVersionA.signingSubjectType).toBe("our_company");
      const draftA = updatedVersionA.draftData as Record<string, Record<string, unknown>>;
      expect(draftA[SIMPLE_FORM_KEY]?.contractTypeKey).toBe("general_direct_payment");
      expect(draftA[SIMPLE_FORM_KEY]).not.toHaveProperty("advanceLimitYuan");
      expect(draftA.contractBasics?.businessType).toBe("general_direct_payment");
      expect(draftA.richBody).toEqual({
        title: "专项检测咨询合同A",
        html: "<p>原签合同正文不可变</p>",
        revision: 1
      });

      // Immutable AuditLog recorded
      const auditA = await ownerDb.auditLog.findFirst({
        where: {
          action: "contract.effective_type.correct",
          businessType: "contract_version",
          businessId: contractA.version.id
        }
      });
      expect(auditA).toBeTruthy();
      expect(auditA?.actorUserId).toBe(users.contract_director.id);
      expect(auditA?.metadata).toMatchObject({
        previousContractTypeKey: "other",
        contractTypeKey: "general_direct_payment",
        previousSettlementMode: "settlement_required",
        settlementMode: "direct_payment"
      });

      // OperatingSourceReplayService.compareProject() MUST have ZERO differences!
      const compareAfterForward = await replayService.compareProject(
        project.id,
        users.finance_director.id
      );
      expect(compareAfterForward.consistent).toBe(true);
      expect(compareAfterForward.summary.differenceCount).toBe(0);

      // Post-correction: signed settlement BLOCKED on Contract A
      const pickerAfterA = await signedSettlements.contracts(
        project.id,
        users.contract_staff.id
      );
      expect(
        pickerAfterA.some(
          (item) => item.kind === "downstream" && item.id === contractA.contract.id
        )
      ).toBe(false);
      await exchange(
        "SIGNED_SETTLEMENT_BLOCKED_ON_A",
        "POST",
        `/projects/${project.id}/signed-contract-settlements`,
        400,
        users.contract_staff.token,
        {
          contractKind: "downstream",
          contractId: contractA.contract.id,
          number: `JS-BLOCKED-A-${suffix}`,
          amountYuan: "100.0000"
        }
      );

      // Post-correction: direct payment (`text_agreement_v1`) ALLOWED on Contract A
      const directPreviewA = await exchange(
        "DIRECT_PAY_PREVIEW_A",
        "GET",
        `/payments/contract-application?contractVersionId=${encodeURIComponent(
          contractA.version.id
        )}`,
        200,
        users.contract_staff.token
      );
      expect(directPreviewA.paymentMode).toBe("text_agreement");

      const directPaymentA = await exchange(
        "DIRECT_PAY_CREATE_A",
        "POST",
        "/payments",
        201,
        users.contract_staff.token,
        {
          sourceType: "contract_due",
          contractVersionId: contractA.version.id,
          paymentTermsVersionId: contractA.terms.id,
          expectedAgreementFingerprint: directPreviewA.textAgreement.fingerprint,
          paymentMatter: "纠偏后直付首期款",
          amountCalculationExplanation: "按验收确认支付 6000 元",
          code: `FK-CORR-A-${suffix}`,
          requestedAmountCents: "600000"
        }
      );
      expect(directPaymentA.contractDueBasis).toBe("text_agreement_v1");

      // Once PaymentRequest exists, type correction on Contract A MUST be blocked (409)!
      await exchange(
        "BLOCKED_AFTER_PAYMENT_REQUEST_409",
        "POST",
        `/contracts/${contractA.version.id}/type-correction`,
        409,
        users.contract_director.token,
        {
          targetContractTypeKey: "other",
          reason: "已有付款申请后不允许反向纠偏",
          confirmationPassword: password
        }
      );

      // =========================================================================
      // 4. Real PaymentExecution -> directPaymentCostReminder & Project overview
      //    summary trigger -> 3-duty ContractWorkCompletion clears both reminders!
      // =========================================================================
      // Approve directPaymentA serially across all frozen nodes
      const approvePaymentRequestSerially = async (paymentId: string) => {
        for (let step = 0; step < 10; step += 1) {
          const req = await ownerDb.paymentRequest.findUniqueOrThrow({
            where: { id: paymentId }
          });
          if (req.status === "approved_pending_payment") return;
          const round = await ownerDb.approvalInstance.findFirstOrThrow({
            where: {
              businessType: "payment_request",
              businessId: paymentId,
              status: "in_progress"
            },
            orderBy: { createdAt: "desc" }
          });
          const nodes = round.frozenNodes as Array<{ roleKeys: string[] }>;
          const currentNode = nodes[round.currentNodeIndex];
          const approverRole = currentNode.roleKeys.find((role) => users[role]);
          if (!approverRole) {
            throw new Error(
              `No test user for payment approval node ${JSON.stringify(currentNode)}`
            );
          }
          await exchange(
            `APPROVE_PAYMENT_${step}_${approverRole}`,
            "POST",
            `/payments/${paymentId}/approval`,
            201,
            users[approverRole].token,
            {
              decision: "approve",
              expectedPaymentUpdatedAt: req.updatedAt.toISOString(),
              expectedApprovalInstanceId: round.id,
              expectedNodeIndex: round.currentNodeIndex,
              expectedApprovalUpdatedAt: round.updatedAt.toISOString()
            }
          );
        }
        throw new Error("Payment request did not reach approved_pending_payment");
      };
      await approvePaymentRequestSerially(directPaymentA.id);

      // Open company fund account with project source funds and execute real payment (¥6,000.00 = 600000 cents)
      const scopeKey = `company:${company.id}`;
      await exchange(
        "OPEN_FUND_ACCOUNT",
        "POST",
        "/fund-accounts/openings",
        201,
        users.finance_staff.token,
        {
          scopeKey,
          balanceYuan: "20000",
          asOfDate: openingDate,
          evidenceReference: "T1纠偏真库期初资金凭证",
          reconciliationNote: "T1纠偏真库项目资金来源",
          reason: "初始化项目可用资金用于真实直付执行验证",
          idempotencyKey: randomUUID(),
          sources: [
            {
              projectId: project.id,
              amountYuan: "20000",
              sourceStatus: "known",
              sourceName: "项目自有资金",
              projectStatus: "project"
            }
          ]
        }
      );
      const account = await ownerDb.registeredFundAccount.findUniqueOrThrow({
        where: { scopeKey }
      });
      const regOptions = await exchange(
        "PAY_REG_OPTIONS",
        "GET",
        `/payment-executions/${directPaymentA.id}/registration-options`,
        200,
        users.finance_staff.token
      );
      const currentReg =
        await ownerDb.fundAccountBalanceRegistration.findFirstOrThrow({
          where: { accountId: account.id, status: "confirmed" },
          orderBy: { version: "desc" },
          include: { sources: { orderBy: { lineNo: "asc" } } }
        });
      await exchange(
        "PAY_EXEC_REGISTER",
        "POST",
        `/payment-executions/${directPaymentA.id}/registrations`,
        201,
        users.finance_staff.token,
        {
          idempotencyKey: randomUUID(),
          expectedPaymentUpdatedAt: regOptions.expectedPaymentUpdatedAt,
          amountCents: "600000",
          paidAt: paidDate,
          scopeKey,
          expectedRegistrationId: currentReg.id,
          openingTreatment: "not_included",
          openingReason: "接管后新增实际付款",
          openingEvidence: "T1纠偏真库实付凭据",
          confirmationPassword: password,
          sourceAllocations: [
            { sourceBatchId: currentReg.sources[0].id, amountCents: "600000" }
          ]
        }
      );

      // Verify single-contract directPaymentCostReminder triggered!
      const detailAPaidStaff = await exchange(
        "DETAIL_A_AFTER_PAY_STAFF",
        "GET",
        `/contracts/${contractA.contract.id}`,
        200,
        users.contract_staff.token
      );
      expect(detailAPaidStaff.directPaymentCostReminder).toMatchObject({
        paidCents: "600000",
        confirmedWorkCompletionCents: "0",
        unconfirmedPaidCents: "600000",
        canRegisterWorkCompletion: true
      });
      const detailAPaidFinance = await exchange(
        "DETAIL_A_AFTER_PAY_FINANCE",
        "GET",
        `/contracts/${contractA.contract.id}`,
        200,
        users.finance_director.token
      );
      expect(detailAPaidFinance.directPaymentCostReminder).toMatchObject({
        paidCents: "600000",
        confirmedWorkCompletionCents: "0",
        unconfirmedPaidCents: "600000",
        canRegisterWorkCompletion: false
      });

      // Verify project-level directPaymentUnconfirmedCostSummary triggered!
      const overviewAfterPay = await exchange(
        "PROJECT_OVERVIEW_AFTER_PAY",
        "GET",
        `/projects/${project.id}/operating-funds-overview`,
        200,
        users.finance_director.token
      );
      expect(overviewAfterPay.directPaymentUnconfirmedCostSummary).toEqual({
        count: 1,
        totalUnconfirmedPaidCents: "600000",
        items: [
          {
            contractId: contractA.contract.id,
            contractVersionId: contractA.version.id,
            contractCode: contractA.contract.code,
            contractName: contractA.contract.name,
            counterpartyName: vendor.name,
            paidCents: "600000",
            confirmedWorkCompletionCents: "0",
            unconfirmedPaidCents: "600000",
            detailPath: `/合同管理/${encodeURIComponent(contractA.contract.id)}`
          }
        ]
      });

      // Register & confirm 3-duty serial ContractWorkCompletion (including a return_to_previous
      // re-approval loop to verify migration #428 jg_check_contract_work_completion_fact_v1)
      // for ¥6,000.0000 -> auto-clears both reminders and keeps OperatingSourceReplay zero-diff!
      const wcDraft = await workCompletionService.createDraft(
        contractA.version.id,
        users.contract_staff.id,
        {
          requestKey: `wc-corr-a-${suffix}`,
          work: "完成一期专项检测服务并出具正式报告",
          amountYuan: "6000.0000"
        }
      );
      const wcSubmit = await workCompletionApproval.submit(
        contractA.version.id,
        wcDraft.id,
        users.contract_staff.id
      );
      await workCompletionApproval.review(
        contractA.version.id,
        wcDraft.id,
        users.project_manager.id,
        {
          approvalInstanceId: wcSubmit.approvalInstanceId,
          dutyIndex: 0,
          decision: "approve"
        }
      );
      const wcReturned = await workCompletionApproval.review(
        contractA.version.id,
        wcDraft.id,
        users.contract_director.id,
        {
          approvalInstanceId: wcSubmit.approvalInstanceId,
          dutyIndex: 1,
          decision: "return_to_previous",
          comment: "请项目经理复核验收工程量后重新同意"
        }
      );
      expect(wcReturned.status).toBe("in_approval");
      await workCompletionApproval.review(
        contractA.version.id,
        wcDraft.id,
        users.project_manager.id,
        {
          approvalInstanceId: wcSubmit.approvalInstanceId,
          dutyIndex: 0,
          decision: "approve"
        }
      );
      await workCompletionApproval.review(
        contractA.version.id,
        wcDraft.id,
        users.contract_director.id,
        {
          approvalInstanceId: wcSubmit.approvalInstanceId,
          dutyIndex: 1,
          decision: "approve"
        }
      );
      const wcFinal = await workCompletionApproval.review(
        contractA.version.id,
        wcDraft.id,
        users.finance_director.id,
        {
          approvalInstanceId: wcSubmit.approvalInstanceId,
          dutyIndex: 2,
          decision: "approve"
        }
      );
      expect(wcFinal.status).toBe("confirmed");

      // OperatingSourceReplayService.compareProject() MUST remain zero-diff after work completion cost posting!
      const compareAfterWc = await replayService.compareProject(
        project.id,
        users.finance_director.id
      );
      expect(compareAfterWc.consistent).toBe(true);
      expect(compareAfterWc.summary.differenceCount).toBe(0);

      // Reminders MUST now clear to null / count=0!
      const detailAAfterWc = await exchange(
        "DETAIL_A_AFTER_WC",
        "GET",
        `/contracts/${contractA.contract.id}`,
        200,
        users.contract_staff.token
      );
      expect(detailAAfterWc.directPaymentCostReminder).toBeNull();

      const overviewAfterWc = await exchange(
        "PROJECT_OVERVIEW_AFTER_WC",
        "GET",
        `/projects/${project.id}/operating-funds-overview`,
        200,
        users.finance_director.token
      );
      expect(overviewAfterWc.directPaymentUnconfirmedCostSummary).toEqual({
        count: 0,
        totalUnconfirmedPaidCents: "0",
        items: []
      });

      // =========================================================================
      // 5. Reverse correction: Contract B (general_direct_payment -> other)
      //    Restores signed settlement, blocks direct payment & work completion,
      //    and keeps readSimpleForm synchronized with ZERO split!
      // =========================================================================
      const reverseResult = await exchange(
        "REVERSE_CORRECTION_B",
        "POST",
        `/contracts/${contractB.version.id}/type-correction`,
        201,
        users.contract_director.token,
        {
          targetContractTypeKey: "other",
          reason: "该合同实际需办理工程结算，纠偏回其他合同",
          confirmationPassword: password
        }
      );
      expect(reverseResult).toMatchObject({
        contractId: contractB.contract.id,
        previousContractTypeKey: "general_direct_payment",
        contractTypeKey: "other",
        previousSettlementMode: "direct_payment",
        settlementMode: "settlement_required"
      });

      // Verify readSimpleForm + HTTP detail have zero split
      const updatedContractB = await ownerDb.contract.findUniqueOrThrow({
        where: { id: contractB.contract.id }
      });
      const updatedVersionB = await ownerDb.contractVersion.findUniqueOrThrow({
        where: { id: contractB.version.id }
      });
      const simpleFormB = readSimpleForm({
        contract: updatedContractB,
        version: updatedVersionB,
        parties: []
      });
      expect(simpleFormB.contractTypeKey).toBe("other");

      const detailBAfter = await exchange(
        "DETAIL_B_AFTER_REVERSE",
        "GET",
        `/contracts/${contractB.contract.id}`,
        200,
        users.contract_director.token
      );
      expect(detailBAfter.contractTypeKey).toBe("other");
      expect(detailBAfter.settlementMode).toBe("settlement_required");
      expect(detailBAfter.simpleForm?.contractTypeKey).toBe("other");

      // ContractWorkCompletion MUST be blocked now
      expect(
        await workCompletionApproval.view(
          contractB.version.id,
          users.contract_staff.id
        )
      ).toEqual({ canRegister: false, entries: [] });
      await expect(
        workCompletionService.createDraft(
          contractB.version.id,
          users.contract_staff.id,
          {
            requestKey: `wc-b-blocked-${suffix}`,
            work: "反向纠偏后不可登记履约",
            amountYuan: "1000.0000"
          }
        )
      ).rejects.toThrow("合同版本或登记资料已变化，请刷新后核对");

      // SQL trigger jg_guard_payment_text_agreement_v1 MUST block text_agreement_v1 now
      await expect(
        ownerDb.paymentRequest.create({
          data: {
            projectId: project.id,
            sourceType: "contract_due",
            contractId: contractB.contract.id,
            contractVersionId: contractB.version.id,
            paymentTermsVersionId: contractB.terms.id,
            code: `FK-B-TA-BLOCKED-${suffix}`,
            status: "approval_pending",
            paymentSubjectType: "our_company",
            contractDueBasis: "text_agreement_v1",
            requestedAmountCents: 100_000n,
            paidAmountCents: 0n
          }
        })
      ).rejects.toThrow("付款申请未绑定已确认且无阶段的合同付款约定");

      // Signed settlement MUST now succeed on Contract B!
      const pickerAfterB = await signedSettlements.contracts(
        project.id,
        users.contract_staff.id
      );
      expect(
        pickerAfterB.some(
          (item) => item.kind === "downstream" && item.id === contractB.contract.id
        )
      ).toBe(true);
      const settleFileB = await uploadPdf(
        "SETTLE_FILE_B",
        `/projects/${project.id}/signed-contract-settlements/files`,
        users.contract_staff.token,
        "settle-b.pdf"
      );
      const savedSettleB = await exchange(
        "SETTLE_SAVE_B",
        "POST",
        `/projects/${project.id}/signed-contract-settlements`,
        201,
        users.contract_staff.token,
        {
          contractKind: "downstream",
          contractId: contractB.contract.id,
          number: `JS-B-${suffix}`,
          amountYuan: "1500.0000",
          fileIds: [settleFileB.id]
        }
      );
      const submittedSettleB = await exchange(
        "SETTLE_SUBMIT_B",
        "POST",
        `/projects/${project.id}/signed-contract-settlements/${savedSettleB.id}/submission`,
        201,
        users.contract_staff.token,
        { revision: savedSettleB.revision }
      );
      await exchange(
        "SETTLE_REVIEW_B",
        "POST",
        `/projects/${project.id}/signed-contract-settlements/${savedSettleB.id}/review`,
        201,
        users.contract_director.token,
        {
          revision: submittedSettleB.revision,
          decision: "confirm",
          confirmationPassword: password
        }
      );

      // Once SignedContractSettlement exists on B, correction MUST be blocked (409)!
      await exchange(
        "BLOCKED_AFTER_SIGNED_SETTLEMENT_409",
        "POST",
        `/contracts/${contractB.version.id}/type-correction`,
        409,
        users.contract_director.token,
        {
          targetContractTypeKey: "general_direct_payment",
          reason: "已有已签结算后不允许纠偏",
          confirmationPassword: password
        }
      );

      // Final OperatingSourceReplayService.compareProject() check MUST STILL be 0 differences!
      const compareFinal = await replayService.compareProject(
        project.id,
        users.finance_director.id
      );
      expect(compareFinal.consistent).toBe(true);
      expect(compareFinal.summary.differenceCount).toBe(0);

      // =========================================================================
      // 6. Remaining non-zero downstream guards (WorkCompletion, SignedChange, PaymentPlanItem)
      // =========================================================================
      const contractWithWc = await seedEffectiveSystemContract({
        code: `HT-CORR-WC-${suffix}`,
        name: "含履约登记拦截测试合同",
        contractTypeKey: "general_direct_payment",
        settlementMode: "direct_payment",
        paymentText: "验收直付",
        replayOperatingFact: false
      });
      await workCompletionService.createDraft(
        contractWithWc.version.id,
        users.contract_staff.id,
        {
          requestKey: `wc-block-${suffix}`,
          work: "已起草履约登记",
          amountYuan: "100.0000"
        }
      );
      await exchange(
        "BLOCKED_BY_WORK_COMPLETION_409",
        "POST",
        `/contracts/${contractWithWc.version.id}/type-correction`,
        409,
        users.contract_director.token,
        {
          targetContractTypeKey: "other",
          reason: "已有履约完工草稿应拦截",
          confirmationPassword: password
        }
      );

      const contractWithPlan = await seedEffectiveSystemContract({
        code: `HT-CORR-PLAN-${suffix}`,
        name: "含资金计划拦截测试合同",
        contractTypeKey: "other",
        settlementMode: "settlement_required",
        paymentText: "按期结算",
        replayOperatingFact: false
      });
      const plan = await ownerDb.paymentPlan.create({
        data: {
          code: `ZJJH-CORR-${suffix}`,
          projectId: project.id,
          title: "纠偏拦截测试资金计划",
          periodType: "monthly",
          periodStartDate: "2026-06-01",
          periodEndDate: "2026-06-30",
          status: "draft",
          createdByUserId: users.contract_staff.id
        }
      });
      await ownerDb.paymentPlanItem.create({
        data: {
          paymentPlanId: plan.id,
          lineNo: 1,
          paymentSubjectType: "our_company",
          sourceType: "contract_advance",
          contractId: contractWithPlan.contract.id,
          contractVersionId: contractWithPlan.version.id,
          contractTypeKeySnapshot: "other",
          contractNameSnapshot: contractWithPlan.contract.name,
          payeeNameSnapshot: vendor.name,
          plannedPayerAccountScopeKey: scopeKey,
          plannedPayerAccountNameSnapshot: company.name,
          requestedAmountCents: 100_000n
        }
      });
      await exchange(
        "BLOCKED_BY_PAYMENT_PLAN_ITEM_409",
        "POST",
        `/contracts/${contractWithPlan.version.id}/type-correction`,
        409,
        users.contract_director.token,
        {
          targetContractTypeKey: "general_direct_payment",
          reason: "已入资金计划应拦截",
          confirmationPassword: password
        }
      );

      const contractWithChange = await seedEffectiveSystemContract({
        code: `HT-CORR-CHG-${suffix}`,
        name: "含补充协议拦截测试合同",
        contractTypeKey: "other",
        settlementMode: "settlement_required",
        paymentText: "按期结算",
        replayOperatingFact: false
      });
      const changeFile = await ownerDb.fileObject.create({
        data: {
          bucket: "private-local",
          objectKey: `tests/corr-chg-${suffix}.pdf`,
          originalName: "signed-change.pdf",
          mimeType: "application/pdf",
          sizeBytes: minimalPdf.byteLength,
          uploadedByUserId: users.contract_staff.id,
          contentSha256: createHash("sha256")
            .update(`chg-${suffix}`)
            .digest("hex"),
          storageStatus: "active"
        }
      });
      const changeFormal = await ownerDb.contractFormalFile.create({
        data: {
          contractVersionId: contractWithChange.version.id,
          purpose: "signed_change_appendix",
          fileId: changeFile.id,
          contentSha256: changeFile.contentSha256!,
          pageCount: 1,
          sourceRevision: 1,
          status: "active",
          uploadedByUserId: users.contract_staff.id,
          declarationSnapshot: {},
          declaredByUserId: users.contract_staff.id,
          declaredAt: effectiveAt
        }
      });
      await ownerDb.contractSignedChange.create({
        data: {
          contractId: contractWithChange.contract.id,
          baseVersionId: contractWithChange.version.id,
          appendixFormalFileId: changeFormal.id,
          sequenceNo: 1,
          status: "pending_review",
          summary: "补充协议增项",
          amountDeltaYuan: "1000.0000",
          submittedByUserId: users.contract_staff.id
        }
      });
      await exchange(
        "BLOCKED_BY_SIGNED_CHANGE_409",
        "POST",
        `/contracts/${contractWithChange.version.id}/type-correction`,
        409,
        users.contract_director.token,
        {
          targetContractTypeKey: "general_direct_payment",
          reason: "已有已签补充协议应拦截",
          confirmationPassword: password
        }
      );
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
