import { withoutRichBodyDocument } from "../contract-html-document/contract-html-document.types";
import {
  isUpwardDraftData,
  loadTakeoverRootDraftDataForContract
} from "./contract-subject-guard";
import { discoverUpwardPendingSave } from "./contract-upward-pending-save-profile";
import { resolveGovernedFinalArchiveAccess } from "./contract-final-archive-access";
import { assertUpwardPendingCreateContinuity, qualifyUpwardPendingCreate, upwardPendingCreateMarker } from "./contract-upward-pending-create";
import { assertUpwardDirectPendingWriteClosed } from "./contract-upward-pending-read";
import { assertNotDirectPendingVersion } from "./contract-direct-pending-policy";
import { CONTRACT_PRECISE_SUBMISSION_REASON } from "../contract-workbench/contract-draft-numeric-protocol";
import { assertDirectPendingSourceQualification, assertDirectPendingSourceContinuity, hasDirectSigningInput } from "./contract-direct-pending-source";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Inject,
  InternalServerErrorException,
  NotFoundException,
  Optional
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { approvalDateTime } from "../approval/approval-date";
import { BusinessEntryTransactionService } from "../business-entry-definition/business-entry-transaction.service";
import { contractCommercialEntryDefinition, CONTRACT_PARTY_ENTRY_DEFINITION, CONTRACT_PAYMENT_STAGE_ENTRY_DEFINITION, CONTRACT_PAYMENT_TERMS_ENTRY_DEFINITION, contractBasicEntryValues, contractCommercialEntryValues, contractPartyRoleName, resolveContractTemplateEntry, resolveContractBillEntries } from "../contract-workbench/contract-business-entry-definition";
import {
  approvalElapsedHours,
  canRemindApproval,
  chinaDateOnly,
  isDirectPaymentContract,
  isSettlementRequiredContract,
  resolveEffectiveRoleKeys,
  suggestedContractSettlementMode,
  isContractSettlementMode,
  type RoleKey,
  type BusinessEntryFrozenSnapshot
} from "@jiangkong/shared-domain";
import { ApprovalDelegationService } from "../approval/approval-delegation.service";
import { timingSafeDigestEqual } from "../auth/token-digest";
import { ApprovalFormService } from "../approval/approval-form.service";
import { resolveContractOriginators } from "./contract-originators";
import {
  normalizePaymentAgreementText,
  resolveContractPaymentAgreementText
} from "./contract-payment-agreement";
import { confirmApprovalSelfReview } from "../approval/approval-self-review";
import { activeApprovalDelegatorIds } from "../approval/active-approval-delegations";
import {
  loadFrozenDelegateAssignmentVerification,
  resolveApprovalReviewIdentity,
  assertActiveApprovalRecipient,
  type ApprovalActorRoleScopes
} from "../approval/approval-review-identity";
import { clearApprovalRoundSignatureSnapshots, snapshotApprovalSignature, withApprovalIdentity } from "../approval/approval-signature-snapshot";
import { isLegacyContractParallelRound, readLegacyContractSignature } from "./contract-approval-cutover";
import { approvalEvidenceMetadata, finalApprovalEvidence } from "../approval/approval-evidence";
import { activeApprovalNodeIndexes, isParallelApprovalRound, isSerialApprovalRound } from "../approval/parallel-approval-protocol";
import { contractRoundSubmissionSnapshot } from "./contract-parallel-duty-access";
import { lockApprovalReviewRow } from "../approval/approval-review-lock";
import { assertCanWithdrawApprovalInstanceBeforeFirstApproval } from "../approval/approval-withdrawal-guard";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { BusinessNumberingService } from "../business-number/business-numbering.service";
import { assertFormalContractCodeNotTombstoned } from "../contract-workbench/contract-formal-code-tombstone";
import { ContractReadinessService } from "../contract-workbench/contract-readiness.service";
import { lockBusinessTemplateVersion } from "../contract-template/contract-template-locks";
import { PrismaService } from "../database/prisma.service";
import { FileService } from "../file/file.service";
import {
  dbMoneyToBigInt,
  formatMoneyCentsAsPlainYuan,
  formatMoneyCentsAsYuan,
  parseMoneyCentsInput
} from "../money/decimal-money";
import { isWithinPostgresBigIntRange } from "../money/money-storage-range";
import { renderSimplePdf } from "../pdf/simple-pdf";
import { ConfirmContractArchiveDto } from "./dto/confirm-contract-archive.dto";
import { AssignContractApprovalDto } from "./dto/assign-contract-approval.dto";
import {
  CreateContractDraftDto,
  type CreatePaymentTermsStageDto
} from "./dto/create-contract.dto";
import {
  ReviewContractApprovalDto,
  type ExpectedContractOwnerRiskDto
} from "./dto/review-contract-approval.dto";
import { WithdrawContractApprovalDto } from "./dto/withdraw-contract-approval.dto";
import { GenerateContractPdfArchiveDto } from "./dto/generate-contract-pdf-archive.dto";
import { UploadContractArchiveFileDto } from "./dto/upload-contract-archive-file.dto";
import { CreateContractChangeDraftDto } from "./dto/create-contract-change-draft.dto";
import { AbandonContractDraftDto } from "./dto/abandon-contract-draft.dto";
import { CopyContractDraftDto } from "./dto/copy-contract-draft.dto";
import { assertContractChangeContentAllowed } from "./contract-change-policy";
import { evaluateContractIncreaseLimit } from "./contract-change-limit-policy";
import { resolveContractVersionRoot } from "./contract-version-root";
import {
  ContractApprovalRouteService,
  type FrozenNewContractApprovalNode
} from "./contract-approval-route.service";
import {
  ContractFormalFileService,
  ContractGovernanceDenial
} from "./contract-formal-file.service";
import { ContractAuthorizationService } from "./contract-authorization.service";
import { ContractSealService } from "./contract-seal.service";
import { ContractBillLineageService } from "../contract-bill/contract-bill-lineage.service";
import { ContractVersionActivationService } from "./contract-version-activation.service";
import {
  resolveCurrentProjectAffiliate,
  type ContractSigningSubjectType
} from "../project/project-affiliate-subject";
import { translateProjectOperatingSerializationConflict } from "../project/project-operating-constraint";
import {
  formatContractOwnerRiskMessage,
  loadContractOwnerRisk,
  type ContractOwnerRisk
} from "./contract-owner-risk";
import {
  assertEndedContractApplicationReadOnly,
  assertGenericContractDraftVersion,
  loadContractDraftLifecycle,
  lockContractDraftMutationBoundary
} from "./contract-draft-lifecycle";

interface ContractApprovalAssignment {
  kind: "transfer" | "delegate";
  fromUserId: string;
  fromRoleKey: RoleKey;
  toUserId: string;
  delegationId?: string;
  startsAt?: string;
  endsAt?: string;
}

interface ContractApprovalNode {
  originatorUserIds?: string[];
  name: string;
  mode: "any";
  roleKeys: RoleKey[];
  approvedRoleKeys?: RoleKey[];
  assignments?: ContractApprovalAssignment[];
  candidateUserIds?: string[];
  candidateUserIdsByRole?: Partial<Record<RoleKey, string[]>>;
  roleScopesByRole?: Partial<Record<RoleKey, "global" | "project">>;
  selectedUserId?: string;
}

interface ContractApprovalActorRoles {
  projectId: string;
  roleKeys: RoleKey[];
  roleScopes: ApprovalActorRoleScopes;
}

const CONTRACT_APPROVAL_NODES = [
  {
    name: "董事长/总经理",
    mode: "any",
    roleKeys: ["chairman", "general_manager"],
    roleScopesByRole: { chairman: "global", general_manager: "global" }
  }
] satisfies ContractApprovalNode[];

const ENHANCED_CONTRACT_CHANGE_APPROVAL_NODES = [
  {
    name: "项目经理",
    mode: "any",
    roleKeys: ["project_manager"],
    roleScopesByRole: { project_manager: "project" }
  },
  {
    name: "合同部主管",
    mode: "any",
    roleKeys: ["contract_director"],
    roleScopesByRole: { contract_director: "global" }
  },
  {
    name: "财务主管",
    mode: "any",
    roleKeys: ["finance_director"],
    roleScopesByRole: { finance_director: "global" }
  },
  {
    name: "副总经理",
    mode: "any",
    roleKeys: ["deputy_general_manager"],
    roleScopesByRole: { deputy_general_manager: "global" }
  },
  {
    name: "董事长/总经理",
    mode: "any",
    roleKeys: ["chairman", "general_manager"],
    roleScopesByRole: { chairman: "global", general_manager: "global" }
  }
] satisfies ContractApprovalNode[];

const PAYMENT_STAGE_TYPES = new Set(["advance", "progress", "final", "retention", "other"]);
const PAYMENT_STAGE_BASES = new Set([
  "contract_amount",
  "current_settlement",
  "cumulative_settlement",
  "fixed_amount",
  "manual_amount"
]);

function isContractDraftSerializationConflict(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("code" in error)) {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  if (code === "P2034" || code === "40001" || code === "40P01") {
    return true;
  }
  if (code !== "P2010" || !("meta" in error)) {
    return false;
  }
  const meta = (error as { meta?: unknown }).meta;
  if (!meta || typeof meta !== "object" || !("code" in meta)) {
    return false;
  }
  const databaseCode = (meta as { code?: unknown }).code;
  return databaseCode === "40001" || databaseCode === "40P01";
}
const PAYMENT_STAGE_TRIGGER_ANCHORS = new Set([
  "contract_effective",
  "settlement_effective",
  "final_settlement_effective"
]);
const ADVANCE_DEDUCTION_MODES = new Set([
  "none",
  "per_settlement_ratio",
  "after_cumulative_settlement_ratio"
]);
const SETTLEMENT_CONTRACT_TYPES = new Set([
  "material_purchase",
  "equipment_rental",
  "labor_subcontract",
  "professional_subcontract",
  "other",
  "general_settlement"
]);

function normalizeContractSigningSubjectType(
  value: unknown
): ContractSigningSubjectType {
  if (value === undefined) return "our_company";
  if (value !== "affiliate" && value !== "our_company") {
    throw new BadRequestException("合同签约主体类型不正确");
  }
  return value;
}

const SELF_OPERATED_EXTERNAL_CONTRACT_FORBIDDEN_MESSAGE =
  "自营总包项目无外部施工企业，不支持表外、对上或已签直接登记合同";

function isExternalOrDirectSignedContract(input: {
  relationship?: string | null;
  signingSubjectType?: string | null;
  handlingMode?: string | null;
  draftData?: unknown;
}): boolean {
  if (
    input.relationship === "outside" ||
    input.relationship === "upward" ||
    input.signingSubjectType === "affiliate" ||
    input.signingSubjectType === "upward" ||
    input.handlingMode === "direct_signed"
  ) {
    return true;
  }
  if (input.draftData && typeof input.draftData === "object" && !Array.isArray(input.draftData)) {
    const draft = input.draftData as Record<string, unknown>;
    if (draft.relationship === "outside" || draft.relationship === "upward") {
      return true;
    }
    const basics =
      draft.contractBasics && typeof draft.contractBasics === "object" && !Array.isArray(draft.contractBasics)
        ? (draft.contractBasics as Record<string, unknown>)
        : null;
    if (basics?.relationship === "outside" || basics?.relationship === "upward") {
      return true;
    }
    const direct =
      draft.directSigningInput &&
      typeof draft.directSigningInput === "object" &&
      !Array.isArray(draft.directSigningInput)
        ? (draft.directSigningInput as Record<string, unknown>)
        : null;
    if (
      direct?.source === "direct_signed" ||
      direct?.relationship === "outside" ||
      direct?.relationship === "upward"
    ) {
      return true;
    }
  }
  return false;
}

async function assertContractAllowedForProjectMode(
  client: { project?: { findUnique?: unknown } },
  projectId: string,
  input: {
    relationship?: string | null;
    signingSubjectType?: string | null;
    handlingMode?: string | null;
    draftData?: unknown;
  },
  knownContractingMode?: string | null
): Promise<void> {
  if (!isExternalOrDirectSignedContract(input)) {
    return;
  }
  let contractingMode = knownContractingMode;
  if (contractingMode === undefined && typeof client.project?.findUnique === "function") {
    const project = await (
      client.project.findUnique as (args: {
        where: { id: string };
        select: { contractingMode: true };
      }) => Promise<{ contractingMode?: string | null } | null>
    )({
      where: { id: projectId },
      select: { contractingMode: true }
    });
    contractingMode = project?.contractingMode;
  }
  if (contractingMode === "self_operated") {
    throw new BadRequestException(SELF_OPERATED_EXTERNAL_CONTRACT_FORBIDDEN_MESSAGE);
  }
}

@Injectable()
export class ContractService {
  @Inject(BusinessEntryTransactionService)
  private readonly businessEntry!: BusinessEntryTransactionService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService = new AuditService(),
    @Optional()
    private readonly auth?: AuthService,
    @Optional()
    private readonly delegations?: ApprovalDelegationService,
    @Optional()
    private readonly files?: FileService,
    @Optional()
    private readonly approvalForms?: ApprovalFormService,
    @Optional()
    private readonly readiness?: ContractReadinessService,
    @Optional()
    private readonly businessNumbers?: BusinessNumberingService,
    @Optional()
    private readonly approvalRoutes?: ContractApprovalRouteService,
    @Optional()
    private readonly formalFiles?: ContractFormalFileService,
    @Optional()
    private readonly authorizations?: ContractAuthorizationService,
    @Optional()
    private readonly seals?: ContractSealService,
    private readonly lineage: ContractBillLineageService = new ContractBillLineageService(),
    private readonly activation: ContractVersionActivationService = new ContractVersionActivationService()
  ) {}

  async canCreateUpwardPendingDraft(projectId: string, actorUserId: string): Promise<boolean> {
    try {
      return await this.prisma.$transaction(async tx => {
        const project = await tx.project.findUnique({ where: { id: projectId }, select: { isActive: true, contractingMode: true } });
        if (!project?.isActive || project.contractingMode === "self_operated") return false;
        const access = await resolveGovernedFinalArchiveAccess(tx, { projectId, actorUserId, handlerUserId: actorUserId });
        if (!access.canUpload) return false;
        const saveWitness = await discoverUpwardPendingSave(tx);
        if (!saveWitness) return false;
        await qualifyUpwardPendingCreate(tx, saveWitness);
        return true;
      });
    } catch {
      return false;
    }
  }

  async createDraft(input: CreateContractDraftDto, actorUserId: string) {
    if (input.handlingMode === "direct_signed" && (input.numericProtocolVersion !== 2 || (input.relationship !== "outside" && input.relationship !== "upward"))) {
      throw new BadRequestException("已签合同直接登记只支持新版表外和对上合同");
    }
    if (input.numericProtocolVersion === 2) return this.createPreciseDraft(input, actorUserId);
    if (!input.businessTemplateVersionId?.trim()) throw new BadRequestException("请选择已发布的合同模板");
    const normalizedPaymentStages = this.normalizePaymentStages(input.paymentStages);
    const signingSubjectType = normalizeContractSigningSubjectType(input.signingSubjectType);
    if (Boolean(input.businessScenarioId) !== Boolean(input.scenarioTemplateMappingId)) {
      throw new BadRequestException("业务场景与场景模板映射必须同时选择或同时留空");
    }
    return this.prisma.$transaction(async (tx) => {
      const [project] = await tx.$queryRaw<Array<{ id: string; isActive: boolean; contractingMode?: string | null }>>(Prisma.sql`
        SELECT "id", "isActive", "contractingMode" FROM "Project"
        WHERE "id" = ${input.projectId}
        FOR UPDATE
      `);
      if (!project?.isActive) {
        throw new BadRequestException("项目不存在或已停用，不能新建合同草稿");
      }
      await assertContractAllowedForProjectMode(
        tx,
        input.projectId,
        {
          relationship: input.relationship,
          signingSubjectType,
          handlingMode: input.handlingMode
        },
        project.contractingMode
      );
      const affiliate = signingSubjectType === "affiliate"
        ? await resolveCurrentProjectAffiliate(tx, input.projectId)
        : null;
      const lockedTemplate = await lockBusinessTemplateVersion(
        tx,
        input.businessTemplateVersionId!
      );
      const templateVersion = lockedTemplate?.version;

      if (!templateVersion) {
        throw new Error("未找到所选合同模板，请重新选择后再新建合同");
      }

      if (templateVersion.status !== "published") {
        throw new Error("所选合同模板尚未发布，不能用于新建合同");
      }
      const template = lockedTemplate.template;
      if (!template) {
        throw new Error("未找到合同模板主信息，请重新选择模板后重试");
      }
      if (template.contractTypeKey !== input.contractTypeKey) {
        throw new BadRequestException("所选模板与合同类型不一致，请重新选择匹配的模板");
      }

      let scenarioSnapshot: Prisma.InputJsonValue | undefined;
      if (input.businessScenarioId && input.scenarioTemplateMappingId) {
        const [scenario] = await tx.$queryRaw<
          Array<NonNullable<Awaited<ReturnType<typeof tx.contractBusinessScenario.findUnique>>>>
        >(Prisma.sql`
          SELECT * FROM "ContractBusinessScenario"
          WHERE "id" = ${input.businessScenarioId}
          FOR UPDATE
        `);
        const [mapping] = await tx.$queryRaw<
          Array<NonNullable<Awaited<ReturnType<typeof tx.contractScenarioTemplateMapping.findUnique>>>>
        >(Prisma.sql`
          SELECT * FROM "ContractScenarioTemplateMapping"
          WHERE "id" = ${input.scenarioTemplateMappingId}
          FOR UPDATE
        `);
        if (!scenario?.active || !mapping?.active) {
          throw new BadRequestException("所选业务场景或模板映射已停用，请重新选择");
        }
        if (
          mapping.businessScenarioId !== scenario.id ||
          mapping.contractTypeKey !== input.contractTypeKey ||
          mapping.businessTemplateVersionId !== templateVersion.id
        ) {
          throw new BadRequestException("所选业务场景、合同类型与模板版本不是同一精确映射");
        }
        scenarioSnapshot = {
          scenario: {
            id: scenario.id,
            code: scenario.code,
            name: scenario.name,
            description: scenario.description,
            revision: scenario.revision
          },
          mapping: {
            id: mapping.id,
            revision: mapping.revision,
            reason: mapping.reason,
            contractTypeKey: mapping.contractTypeKey,
            businessTemplateVersionId: mapping.businessTemplateVersionId
          }
        } as Prisma.InputJsonValue;
      }

      // 模板快照：将模板五类 schema 整体冻结到合同版本中。
      const templateSnapshot = {
        fieldSchema: templateVersion.fieldSchema,
        billSchema: templateVersion.billSchema,
        clauseSchema: templateVersion.clauseSchema,
        attachmentSchema: templateVersion.attachmentSchema,
        validationSchema: templateVersion.validationSchema,
        supplementChangePolicy: templateVersion.supplementChangePolicy
      };
      const suggestedSettlementMode = suggestedContractSettlementMode({
        contractTypeKey: input.contractTypeKey,
        hasBill: Array.isArray(templateVersion.billSchema) && templateVersion.billSchema.length > 0
      });
      const expectedProgressBasis = suggestedSettlementMode === "direct_payment"
        ? "contract_amount"
        : "current_settlement";
      if (normalizedPaymentStages.some((stage) =>
        stage.stageType === "progress" && stage.basis !== expectedProgressBasis
      )) {
        throw new BadRequestException(
          suggestedSettlementMode === "direct_payment"
            ? "系统建议按合同直接付款，普通付款阶段必须按合同金额计算"
            : "系统建议需要结算，普通付款阶段必须按当期结算计算"
        );
      }

      // 从 fieldSchema 中初始化 draftData（每个字段取 defaultValue，否则为 null）。
      const fields = (templateVersion.fieldSchema as Array<{ key: string; defaultValue?: unknown }>) ?? [];
      const draftData: Record<string, unknown> = {};
      for (const field of fields) {
        draftData[field.key] = field.defaultValue ?? null;
      }

      // clauseSnapshot 初始化为模板 clauseSchema 中的所有条款定义。
      const clauseSnapshot = (templateVersion.clauseSchema as unknown[]) ?? [];

      // 生成临时编号：草稿-YYYYMMDD-<8位数字>
      const now = new Date();
      const datePart = chinaDateOnly(now).replaceAll("-", "");
      const randomPart = Math.floor(Math.random() * 100_000_000).toString().padStart(8, "0");
      const temporaryCode = `草稿-${datePart}-${randomPart}`;

      const [projectScopeDraft] = input.projectId === "legacy-project-business-scope" &&
        input.contractTypeKey === "generic_contract" && signingSubjectType === "our_company" &&
        (input.amountLimitType ?? "capped") === "capped" && !input.businessScenarioId && !input.scenarioTemplateMappingId &&
        !input.paymentTermsOriginalText?.trim() && normalizedPaymentStages.length === 0
        ? await tx.$queryRaw<Array<{ enabled: boolean }>>`
            SELECT current_user=session_user AND current_user='project_business_scope_runtime'
              AND COALESCE(pg_catalog.has_function_privilege(current_user,
                pg_catalog.to_regprocedure('public.jg_create_project_scope_initial_contract_version_v1(text,text,text)'),
                'EXECUTE'), false) AS enabled
          `
        : [];
      const [scopeDraftIds] = projectScopeDraft?.enabled
        ? await tx.$queryRaw<Array<{ contract_id: string; version_id: string }>>`
            SELECT contract_id, version_id FROM public.jg_create_project_scope_initial_contract_version_v1(
              ${temporaryCode}, ${actorUserId}, ${input.businessTemplateVersionId})
          `
        : [];
      if (projectScopeDraft?.enabled && !scopeDraftIds) throw new Error("合同草稿未登记初始版本");
      const scopedContract = scopeDraftIds
        ? await tx.contract.findUniqueOrThrow({ where: { id: scopeDraftIds.contract_id } })
        : undefined;
      const contract = scopedContract ?? await tx.contract.create({
        data: {
          projectId: input.projectId,
          contractTypeKey: input.contractTypeKey,
          ownerUserId: actorUserId,
          businessScenarioId: input.businessScenarioId ?? null,
          scenarioTemplateMappingId: input.scenarioTemplateMappingId ?? null,
          scenarioSnapshot,
          name: "",
          counterparty: "",
          code: null,
          temporaryCode
        }
      });

      const scopedVersion = scopeDraftIds
        ? await tx.contractVersion.findUniqueOrThrow({ where: { id: scopeDraftIds.version_id } })
        : undefined;
      const version = scopedVersion ?? await tx.contractVersion.create({
        data: {
          contractId: contract.id,
          versionNo: 1,
          changeType: "original",
          status: "draft",
          taxFactStatus: "draft",
          contractGovernanceVersion: 1,
          signingSubjectType,
          affiliateAssignmentId: affiliate?.assignmentId ?? null,
          affiliateBusinessPartyVersionId: affiliate?.businessPartyVersionId ?? null,
          affiliateNameSnapshot: affiliate?.name ?? null,
          affiliateCreditCodeSnapshot: affiliate?.unifiedSocialCreditCode ?? null,
          amountCents: 0n,
          amountLimitType: input.amountLimitType ?? "capped",
          settlementMode: suggestedSettlementMode,
          settlementModeSource: "rule",
          paymentAgreementText: normalizePaymentAgreementText(input.paymentTermsOriginalText),
          businessTemplateVersionId: input.businessTemplateVersionId,
          draftData: draftData as never,
          templateSnapshot: templateSnapshot as never,
          clauseSnapshot: clauseSnapshot as never
        }
      });

      // 每个 bill 定义创建对应的 ContractBill，金额列保持默认 0。
      const bills = (templateVersion.billSchema as Array<{
        key: string;
        name: string;
        amountRole: string;
        pricingMode: string;
        quantityScale: number;
        unitPriceScale: number;
        columns: unknown[];
      }>) ?? [];

      if (bills.length > 0) {
        await tx.contractBill.createMany({
          data: bills.map((bill) => ({
            contractVersionId: version.id,
            billKey: bill.key,
            name: bill.name,
            amountRole: bill.amountRole,
            pricingMode: "tax_inclusive",
            quantityScale: 2,
            unitPriceScale: 2,
            schemaSnapshot: { columns: bill.columns } as never
          }))
        });
      }

      // 创建空的付款条款版本（无阶段），兼容后续审批流。
      const terms = await tx.paymentTermsVersion.create({
        data: {
          contractId: contract.id,
          contractVersionId: version.id,
          versionNo: 1,
          status: "draft",
          originalText: input.paymentTermsOriginalText?.trim() ?? ""
        }
      });
      const paymentStages = normalizedPaymentStages.map((stage) => ({
        ...stage,
        paymentTermsVersionId: terms.id
      }));
      if (paymentStages.length > 0) {
        await tx.paymentTermsStage.createMany({ data: paymentStages });
      }

      await this.audit.record(tx, {
        actorUserId,
        action: "contract.draft.create",
        businessType: "contract",
        businessId: contract.id,
        metadata: {
          temporaryCode,
          projectId: input.projectId,
          contractTypeKey: input.contractTypeKey,
          businessTemplateVersionId: input.businessTemplateVersionId,
          businessScenarioId: input.businessScenarioId ?? null,
          scenarioTemplateMappingId: input.scenarioTemplateMappingId ?? null
        }
      });

      return { contract, version: { ...version, amountCents: String(version.amountCents ?? 0n) }, terms };
    });
  }

  private async createPreciseDraft(input: CreateContractDraftDto, actorUserId: string) {
    const businessTypes = [
      "material_purchase",
      "equipment_rental",
      "labor_subcontract",
      "professional_subcontract",
      "other",
      "general_direct_payment"
    ];
    if (!businessTypes.includes(input.contractTypeKey)) {
      throw new BadRequestException("请选择材料采购、机械租赁、劳务分包、专业分包、其他合同或直接付款合同");
    }
    if (input.relationship === "upward" && input.contractTypeKey === "general_direct_payment") {
      throw new BadRequestException("对上合同不支持直接付款合同类型");
    }
    if (input.relationship !== undefined && !["inside", "outside", "upward"].includes(input.relationship)) throw new BadRequestException("合同关系不正确，请重新选择");
    if (input.signingSubjectType !== undefined || input.businessTemplateVersionId !== undefined || input.businessScenarioId !== undefined || input.scenarioTemplateMappingId !== undefined || input.paymentStages !== undefined) {
      throw new BadRequestException("新版合同请先保存基础草稿，再手动选择模板和填写实际约定");
    }
    const upwardDirect = input.handlingMode === "direct_signed" && input.relationship === "upward";
    if (upwardDirect && input.paymentTermsOriginalText !== undefined) throw new BadRequestException("新建对上已签草稿时不能同时写入付款约定");
    await assertContractAllowedForProjectMode(this.prisma, input.projectId, {
      relationship: input.relationship,
      handlingMode: input.handlingMode
    });
    return this.prisma.$transaction(async tx => {
      const upwardQualification = upwardDirect ? await qualifyUpwardPendingCreate(tx) : null;
      const directQualification = !upwardDirect && input.handlingMode === "direct_signed" ? await assertDirectPendingSourceQualification(tx) : null;
      const [project] = await tx.$queryRaw<Array<{ id: string; isActive: boolean; contractingMode?: string | null }>>(Prisma.sql`
        SELECT "id", "isActive", "contractingMode" FROM "Project" WHERE "id" = ${input.projectId} FOR UPDATE
      `);
      if (!project?.isActive) throw new BadRequestException("项目不存在或已停用，不能新建合同草稿");
      await assertContractAllowedForProjectMode(
        tx,
        input.projectId,
        {
          relationship: input.relationship,
          handlingMode: input.handlingMode
        },
        project.contractingMode
      );
      const date = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()).replaceAll("-", "");
      const temporaryCode = `草稿-${date}-${Math.floor(Math.random() * 100_000_000).toString().padStart(8, "0")}`;
      if (directQualification) await assertDirectPendingSourceContinuity(tx, directQualification);
      if (upwardQualification) await assertUpwardPendingCreateContinuity(tx, upwardQualification);
      const contract = await tx.contract.create({ data: { projectId: input.projectId, contractTypeKey: input.contractTypeKey,
        ownerUserId: actorUserId, name: "", counterparty: "", code: null, temporaryCode } });
      const billDefinition = { key: "main", name: "合同清单", amountRole: "included", pricingMode: "tax_inclusive", quantityScale: 4, unitPriceScale: 4, columns: [] };
      let version = await tx.contractVersion.create({ data: {
        contractId: contract.id, versionNo: 1, changeType: "original", status: "draft", numericProtocolVersion: 2,
        signingSubjectType: "draft_unconfirmed", amountCents: 0n, amountYuan: null, amountLimitType: input.amountLimitType ?? "capped",
        pricingNature: "unit_price", amountSource: "bill_sum", contractGovernanceVersion: 1,
        taxFactStatus: "draft", invoiceType: null, defaultTaxRatePercent: null, taxMode: "single_rate", taxFactSource: "contract_document",
        businessTemplateVersionId: null, layoutTemplateVersionId: null,
        ...(!upwardQualification && !directQualification
          ? { paymentAgreementText: normalizePaymentAgreementText(input.paymentTermsOriginalText) }
          : {}),
        draftData: { ...(upwardQualification ? { directSigningInput: upwardPendingCreateMarker() } : directQualification ? { directSigningInput: { protocolVersion: 1, source: "direct_signed", relationship: "outside", signedOn: null, enterpriseParty: null, counterpartyParty: null, fixedPaymentTermsVersionId: null } } : {}), contractName: "", fieldValues: {}, partyValues: {}, contractBasics: {
          ...(input.relationship ? { relationship: input.relationship } : {}), businessType: input.contractTypeKey, amountBasis: "tax_inclusive", invoiceStatus: "pending", settlementText: ""
        } },
        templateSnapshot: { fieldSchema: [], billSchema: [billDefinition], clauseSchema: [], attachmentSchema: [], validationSchema: [] }, clauseSnapshot: []
      } });
      await tx.contractBill.createMany({ data: [{ contractVersionId: version.id, billKey: "main", name: billDefinition.name,
        amountRole: "included", pricingMode: "tax_inclusive", numericProtocolVersion: 2, quantityScale: 4, unitPriceScale: 4,
        schemaSnapshot: billDefinition, taxInclusiveAmountYuan: null, taxExclusiveAmountYuan: null, taxAmountYuan: null }] });
      const terms = upwardQualification || directQualification && input.paymentTermsOriginalText === undefined ? null : await tx.paymentTermsVersion.create({ data: { contractId: contract.id, contractVersionId: version.id, versionNo: 1, status: "draft", originalText: directQualification ? input.paymentTermsOriginalText ?? "" : input.paymentTermsOriginalText?.trim() ?? "" } });
      let originalSignedNumber: string | null = null;
      if (directQualification) {
        const rows = await tx.$queryRaw<unknown[]>(Prisma.sql`SELECT "id", "originalSignedNumber" FROM public."ContractVersion" WHERE "id" = ${version.id} AND "contractId" = ${contract.id}`);
        const row = rows.length === 1 && rows[0] !== null && typeof rows[0] === "object" && !Array.isArray(rows[0]) ? rows[0] : null;
        if (!row || Object.keys(row).length !== 2 || !("id" in row) || row.id !== version.id || !("originalSignedNumber" in row)
          || (row.originalSignedNumber !== null && (typeof row.originalSignedNumber !== "string" || row.originalSignedNumber === ""))) throw new InternalServerErrorException("原合同编号尚未核对，请保留资料稍后重试");
        originalSignedNumber = row.originalSignedNumber;
        if (terms) version = await tx.contractVersion.update({ where: { id: version.id }, data: { draftData: { contractName: "", fieldValues: {}, partyValues: {}, contractBasics: { relationship: "outside", businessType: input.contractTypeKey, amountBasis: "tax_inclusive", invoiceStatus: "pending", settlementText: "" }, directSigningInput: { protocolVersion: 1, source: "direct_signed", relationship: "outside", signedOn: null, enterpriseParty: null, counterpartyParty: null, fixedPaymentTermsVersionId: terms.id } } } });
        await assertDirectPendingSourceContinuity(tx, directQualification);
      }
      await this.audit.record(tx, { actorUserId, action: "contract.draft.create", businessType: "contract", businessId: contract.id,
        metadata: { projectId: input.projectId, numericProtocolVersion: 2, contractTypeKey: input.contractTypeKey, relationship: input.relationship ?? null, temporaryCode } });
      if (directQualification) await assertDirectPendingSourceContinuity(tx, directQualification);
      if (upwardQualification) await assertUpwardPendingCreateContinuity(tx, upwardQualification);
      return { contract, version: { ...version, ...(directQualification || upwardQualification ? { originalSignedNumber } : {}), amountCents: null, amountYuan: null }, terms };
    });
  }

  async copyAbandonedDraft(
    sourceVersionId: string,
    actorUserId: string,
    input: CopyContractDraftDto
  ) {
    return this.prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<Array<{
        id: string;
        contractId: string;
        status: string;
        changeType: string;
        versionNo: number;
        updatedAt: Date;
        firstSubmittedAt: Date | null;
        endedAt: Date | null;
        abandonedAt: Date | null;
        abandonedByUserId: string | null;
        abandonReason: string | null;
        ownerUserId: string | null;
        draftData: Prisma.JsonValue;
        hasHistoricalTakeoverRelation: boolean;
      }>>(Prisma.sql`
        SELECT
          cv."id", cv."contractId", cv."status", cv."changeType",
          cv."versionNo", cv."updatedAt", cv."firstSubmittedAt", cv."endedAt",
          cv."abandonedAt", cv."abandonedByUserId", cv."abandonReason",
          c."ownerUserId", cv."draftData",
          EXISTS (
            SELECT 1
            FROM "ContractTakeover" takeover
            WHERE takeover."contractVersionId" = cv."id"
          ) AS "hasHistoricalTakeoverRelation"
        FROM "Contract" c
        INNER JOIN "ContractVersion" cv ON cv."contractId" = c."id"
        WHERE cv."id" = ${sourceVersionId}
        FOR UPDATE OF c, cv
      `);
      if (!locked) throw new NotFoundException("未找到来源合同草稿");
      if (locked.ownerUserId !== actorUserId) {
        throw new ForbiddenException("只能复制本人已放弃的合同草稿");
      }
      assertNotDirectPendingVersion(locked);
      assertGenericContractDraftVersion({
        changeType: locked.changeType,
        hasHistoricalTakeoverRelation: locked.hasHistoricalTakeoverRelation
      });
      const lifecycle = await loadContractDraftLifecycle(tx, locked);
      if (lifecycle.contractLifecycleStage === "ended_retained") {
        assertEndedContractApplicationReadOnly(locked);
      }
      if (locked.status !== "abandoned") {
        throw new ConflictException("只有已放弃的合同草稿可以复制为新草稿");
      }
      if (locked.changeType !== "original" || locked.versionNo !== 1) {
        throw new ConflictException("合同变更不能复制为独立合同，请从当前有效合同发起新变更");
      }
      if (locked.updatedAt.toISOString() !== input.expectedUpdatedAt) {
        throw new ConflictException("来源合同草稿已变化，请刷新台账后重试");
      }
      const sourceContract = await tx.contract.findUnique({ where: { id: locked.contractId } });
      if (!sourceContract) throw new NotFoundException("未找到来源合同草稿");
      const source = await tx.contractVersion.findUnique({ where: { id: sourceVersionId } });
      if (!source) throw new NotFoundException("未找到来源合同草稿");
      const project = await tx.project.findUnique({ where: { id: sourceContract.projectId } });
      if (!project?.isActive) throw new ConflictException("来源合同所属项目已停用，不能复制");
      await assertContractAllowedForProjectMode(
        tx,
        sourceContract.projectId,
        {
          signingSubjectType: source.signingSubjectType,
          draftData: source.draftData
        },
        project.contractingMode
      );

      const now = new Date();
      const datePart = chinaDateOnly(now).replaceAll("-", "");
      const randomPart = Math.floor(Math.random() * 100_000_000).toString().padStart(8, "0");
      const contract = await tx.contract.create({
        data: {
          projectId: sourceContract.projectId,
          source: "system",
          name: `${sourceContract.name || "未命名合同"}（副本）`,
          counterparty: sourceContract.counterparty,
          companyEntityId: sourceContract.companyEntityId,
          companyEntityName: sourceContract.companyEntityName,
          contractTypeKey: sourceContract.contractTypeKey,
          ownerUserId: actorUserId,
          businessScenarioId: sourceContract.businessScenarioId,
          scenarioTemplateMappingId: sourceContract.scenarioTemplateMappingId,
          scenarioSnapshot: sourceContract.scenarioSnapshot ?? undefined,
          temporaryCode: `草稿-${datePart}-${randomPart}`
        }
      });
      const [sourceTerms, sourceBills, sourceParties] = await Promise.all([
        tx.paymentTermsVersion.findFirst({ where: { contractVersionId: source.id }, orderBy: { versionNo: "desc" } }),
        tx.contractBill.findMany({ where: { contractVersionId: source.id }, orderBy: { createdAt: "asc" } }),
        tx.contractPartySnapshot.findMany({ where: { contractVersionId: source.id }, orderBy: { displayOrder: "asc" } })
      ]);
      const version = await tx.contractVersion.create({
        data: {
          contractId: contract.id,
          versionNo: 1,
          changeType: "original",
          status: "draft",
          amountCents: source.amountCents,
          estimatedAmountCents: source.estimatedAmountCents,
          amountLimitType: source.amountLimitType,
          businessTemplateVersionId: source.businessTemplateVersionId,
          layoutTemplateVersionId: source.layoutTemplateVersionId,
          pricingNature: source.pricingNature,
          amountSource: source.amountSource,
          amountAdjustmentReason: source.amountAdjustmentReason,
          invoiceType: source.invoiceType,
          taxMode: source.taxMode,
          defaultTaxRatePercent: source.defaultTaxRatePercent,
          taxFactStatus: "draft",
          taxFactSource: source.taxFactSource,
          taxFactExplanation: source.taxFactExplanation,
          contractGovernanceVersion: 1,
          companyEntityIdSnapshot: source.companyEntityIdSnapshot,
          companyEntityVersionId: source.companyEntityVersionId,
          companyEntityNameSnapshot: source.companyEntityNameSnapshot,
          companyEntityCreditCodeSnapshot: source.companyEntityCreditCodeSnapshot,
          companyEntityRegisteredAddressSnapshot: source.companyEntityRegisteredAddressSnapshot,
          signingSubjectType: source.signingSubjectType,
          affiliateAssignmentId: source.affiliateAssignmentId,
          affiliateBusinessPartyVersionId: source.affiliateBusinessPartyVersionId,
          affiliateNameSnapshot: source.affiliateNameSnapshot,
          affiliateCreditCodeSnapshot: source.affiliateCreditCodeSnapshot,
          paymentAgreementText: resolveContractPaymentAgreementText(source, sourceTerms),
          draftData: withoutRichBodyDocument(source.draftData) as Prisma.InputJsonValue,
          templateSnapshot: source.templateSnapshot as Prisma.InputJsonValue,
          clauseSnapshot: source.clauseSnapshot as Prisma.InputJsonValue,
          copiedFromContractVersionId: source.id
        }
      });
      if (sourceTerms) {
        const terms = await tx.paymentTermsVersion.create({
          data: { contractId: contract.id, contractVersionId: version.id, versionNo: 1, status: "draft", originalText: sourceTerms.originalText }
        });
        const stages = await tx.paymentTermsStage.findMany({ where: { paymentTermsVersionId: sourceTerms.id } });
        if (stages.length) await tx.paymentTermsStage.createMany({
          data: stages.map((stage) => ({
            paymentTermsVersionId: terms.id,
            name: stage.name,
            stageType: stage.stageType,
            basis: stage.basis,
            ratioBps: stage.ratioBps,
            fixedAmountCents: stage.fixedAmountCents,
            triggerAnchor: stage.triggerAnchor,
            triggerEvent: stage.triggerEvent,
            dueDays: stage.dueDays,
            advanceDeductionMode: stage.advanceDeductionMode,
            advanceDeductionRatioBps: stage.advanceDeductionRatioBps,
            advanceDeductionStartRatioBps: stage.advanceDeductionStartRatioBps,
            requiresInvoice: stage.requiresInvoice,
            allowsEarlyPayment: stage.allowsEarlyPayment,
            allowsInstallments: stage.allowsInstallments,
            retentionBps: stage.retentionBps,
            originalText: stage.originalText
          }))
        });
      }
      for (const sourceBill of sourceBills) {
        const bill = await tx.contractBill.create({
          data: {
            contractVersionId: version.id,
            billKey: sourceBill.billKey,
            name: sourceBill.name,
            amountRole: sourceBill.amountRole,
            pricingMode: sourceBill.pricingMode,
            quantityScale: sourceBill.quantityScale,
            unitPriceScale: sourceBill.unitPriceScale,
            schemaSnapshot: sourceBill.schemaSnapshot as Prisma.InputJsonValue,
            revision: 1,
            taxInclusiveAmountCents: sourceBill.taxInclusiveAmountCents,
            taxExclusiveAmountCents: sourceBill.taxExclusiveAmountCents,
            taxAmountCents: sourceBill.taxAmountCents
          }
        });
        const rows = await tx.contractBillRow.findMany({ where: { contractBillId: sourceBill.id }, orderBy: { sortOrder: "asc" } });
        if (rows.length) await tx.contractBillRow.createMany({
          data: rows.map((row) => ({
            contractBillId: bill.id,
            rowKey: row.rowKey,
            sortOrder: row.sortOrder,
            itemCode: row.itemCode,
            itemName: row.itemName,
            specification: row.specification,
            unit: row.unit,
            quantity: row.quantity,
            unitPrice: row.unitPrice,
            taxRate: row.taxRate,
            taxRateSource: row.taxRateSource,
            pricingFactStatus: row.pricingFactStatus,
            precisionPolicy: row.precisionPolicy,
            taxInclusiveAmountCents: row.taxInclusiveAmountCents,
            taxExclusiveAmountCents: row.taxExclusiveAmountCents,
            taxAmountCents: row.taxAmountCents,
            taxExclusiveUnitPrice: row.taxExclusiveUnitPrice,
            isProvisional: row.isProvisional,
            settlementBasis: row.settlementBasis,
            customData: row.customData as Prisma.InputJsonValue
          }))
        });
        const targets = await tx.contractBillRow.findMany({
          where: { contractBillId: bill.id },
          orderBy: [{ sortOrder: "asc" }, { id: "asc" }]
        });
        const targetByKey = new Map(targets.map((row) => [row.rowKey, row]));
        for (const source of rows) {
          await this.lineage.cloneOneToOne(tx, {
            contractId: contract.id,
            fromContractVersionId: sourceBill.contractVersionId,
            toContractVersionId: version.id,
            source,
            target: targetByKey.get(source.rowKey)!,
            actorUserId
          });
        }
      }
      if (sourceParties.length) await tx.contractPartySnapshot.createMany({
        data: sourceParties.map((party) => ({
          contractVersionId: version.id,
          roleKey: party.roleKey,
          displayOrder: party.displayOrder,
          businessPartyVersionId: party.businessPartyVersionId,
          snapshot: party.snapshot as Prisma.InputJsonValue
        }))
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "contract.draft.copy",
        businessType: "contract",
        businessId: contract.id,
        metadata: { copiedFromContractVersionId: source.id, projectId: contract.projectId }
      });
      return { contract, version: { ...version, amountCents: String(version.amountCents) } };
    });
  }

  async createChangeDraft(
    effectiveVersionId: string,
    input: CreateContractChangeDraftDto,
    actorUserId: string
  ) {
    if (input.changeType !== "change") {
      throw new BadRequestException("新建流程仅支持合同变更；历史补充协议仅保留只读查看");
    }
    const reason = input.changeReason?.trim();
    if (!reason) throw new BadRequestException("合同变更必须填写变更原因");
    if (!new Set(["increase", "decrease", "unchanged"]).has(input.changeDirection)) {
      throw new BadRequestException("合同变更方向不在支持范围内");
    }
    const changeAmountCents = parseMoneyCentsInput(
      input.changeAmountCents,
      "变更金额",
      "变更金额必须是大于等于 0 的整数"
    );
    if (input.changeDirection === "unchanged" && changeAmountCents !== 0n) {
      throw new BadRequestException("金额不变的合同变更，其变更金额必须为 0");
    }
    if (input.changeDirection !== "unchanged" && changeAmountCents <= 0n) {
      throw new BadRequestException("合同增减金额必须大于 0");
    }
    return this.prisma.$transaction(async (tx) => {
      const target = await tx.contractVersion.findUnique({ where: { id: effectiveVersionId } });
      if (!target) throw new BadRequestException("未找到要变更的已生效合同版本");
      const [contract] = await tx.$queryRaw<
        Array<NonNullable<Awaited<ReturnType<typeof tx.contract.findUnique>>>>
      >(Prisma.sql`SELECT * FROM "Contract" WHERE "id" = ${target.contractId} FOR UPDATE`);
      if (!contract || contract.voidedAt) {
        throw new BadRequestException("合同不存在或已作废，不能发起变更");
      }
      if (contract.ownerUserId && contract.ownerUserId !== actorUserId) {
        throw new BadRequestException("只有合同经办人可以发起合同变更");
      }
      const latest = await tx.contractVersion.findFirst({
        where: { contractId: contract.id, status: "effective" },
        orderBy: { versionNo: "desc" }
      });
      if (!latest || latest.id !== effectiveVersionId) {
        throw new BadRequestException("只能从当前最新生效合同版本发起变更");
      }
      await assertContractAllowedForProjectMode(tx, contract.projectId, {
        signingSubjectType: latest.signingSubjectType,
        draftData: latest.draftData
      });
      const latestVersion = await tx.contractVersion.findFirst({
        where: { contractId: contract.id },
        orderBy: { versionNo: "desc" },
        select: { versionNo: true }
      });
      const activeChange = await tx.contractVersion.findFirst({
        where: {
          contractId: contract.id,
          changeType: { not: "original" },
          status: {
            in: [
              "draft", "in_approval", "approved_pending_seal",
              "in_seal", "seal_approved_pending_archive", "pending_archive_confirm"
            ]
          }
        },
        select: { id: true }
      });
      if (activeChange) throw new BadRequestException("当前生效版本已有进行中的合同变更");

      const lineage = await tx.contractVersion.findMany({
        where: { contractId: contract.id },
        orderBy: { versionNo: "asc" }
      });
      const rootResolution = resolveContractVersionRoot(lineage);
      if (!rootResolution.ok) throw new BadRequestException(rootResolution.reason);
      const root = rootResolution.root;
      const originalBaseAmountCents = root.changeType === "historical_takeover"
        ? root.originalBaseAmountCents
        : root.amountCents;
      const unlimitedFramework = latest.pricingNature === "framework" &&
        latest.amountLimitType === "unlimited";
      if (root.changeType === "historical_takeover" && originalBaseAmountCents === null) {
        throw new BadRequestException(
          "历史合同尚未确认历史变更基线，请先由合同部主管补录后再发起合同变更"
        );
      }
      const historicalPositiveIncreaseCents =
        (root.changeType === "historical_takeover" ? root.cumulativeIncreaseCents : 0n) +
        lineage.reduce((sum, item) =>
          item.baseVersionId !== null &&
          (item.changeType === "change" || item.changeType === "supplement") &&
          (item.status === "effective" || item.status === "superseded") &&
          item.effectiveAt !== null &&
          item.changeDirection === "increase" &&
          (item.changeAmountCents ?? 0n) > 0n
            ? sum + item.changeAmountCents!
            : sum, 0n);

      const [parties, bills, sourceTerms] = await Promise.all([
        tx.contractPartySnapshot.findMany({
          where: { contractVersionId: latest.id },
          orderBy: [{ roleKey: "asc" }, { displayOrder: "asc" }]
        }),
        tx.contractBill.findMany({ where: { contractVersionId: latest.id } }),
        tx.paymentTermsVersion.findFirst({
          where: { contractVersionId: latest.id },
          orderBy: { versionNo: "desc" }
        })
      ]);
      const preparedSource = this.prepareChangeDraftSource({
        contract,
        latest,
        parties,
        bills,
        sourceTerms
      });
      if (!preparedSource.ok) {
        throw new BadRequestException(preparedSource.reason);
      }

      const amountLimitType = latest.amountLimitType;
      const nextAmountCents = input.changeDirection === "increase"
        ? latest.amountCents + changeAmountCents
        : input.changeDirection === "decrease"
          ? latest.amountCents - changeAmountCents
          : latest.amountCents;
      if (nextAmountCents < 0n) throw new BadRequestException("合同减项金额不能超过当前合同金额");
      const baseVersionId = latest.id;
      const cumulativeIncreaseCents = historicalPositiveIncreaseCents +
        (input.changeDirection === "increase" ? changeAmountCents : 0n);
      const cumulativeDecreaseCents = latest.cumulativeDecreaseCents +
        (input.changeDirection === "decrease" ? changeAmountCents : 0n);
      if (
        !isWithinPostgresBigIntRange(nextAmountCents) ||
        !isWithinPostgresBigIntRange(cumulativeIncreaseCents) ||
        !isWithinPostgresBigIntRange(cumulativeDecreaseCents)
      ) {
        throw new BadRequestException("合同变更金额累计后超出系统可保存范围");
      }
      const nextVersionNo = (latestVersion?.versionNo ?? latest.versionNo) + 1;
      const takeoverRootDraftData = contract.source === "historical_takeover"
        ? await loadTakeoverRootDraftDataForContract(tx, contract.id)
        : undefined;
      const changeDraftData = preparedSource.templateSnapshotSynthesized
        ? this.buildSynthesizedHistoricalDraftData([
            latest.draftData,
            takeoverRootDraftData,
            root.draftData
          ])
        : this.preserveHistoricalUpwardIdentityInDraftData(
            withoutRichBodyDocument(latest.draftData),
            contract.source === "historical_takeover"
              ? [latest.draftData, takeoverRootDraftData, root.draftData]
              : []
          );

      const version = await tx.contractVersion.create({
        data: {
          contractId: contract.id,
          versionNo: nextVersionNo,
          changeType: input.changeType,
          status: "draft",
          amountCents: nextAmountCents,
          estimatedAmountCents: latest.estimatedAmountCents,
          baseVersionId,
          supersedesVersionId: null,
          changeReason: reason,
          changeDirection: input.changeDirection,
          changeAmountCents,
          originalBaseAmountCents: unlimitedFramework
            ? originalBaseAmountCents ?? 0n
            : originalBaseAmountCents,
          cumulativeIncreaseCents,
          cumulativeDecreaseCents,
          amountLimitType,
          settlementMode: latest.settlementMode,
          settlementModeSource: latest.settlementMode === null
            ? null
            : "inherited",
          settlementModeConfirmedByUserId: latest.settlementModeConfirmedByUserId,
          settlementModeConfirmedAt: latest.settlementModeConfirmedAt,
          paymentAgreementText: resolveContractPaymentAgreementText(latest, sourceTerms),
          businessTemplateVersionId: latest.businessTemplateVersionId,
          layoutTemplateVersionId: latest.layoutTemplateVersionId,
          pricingNature: latest.pricingNature,
          amountSource: latest.amountSource,
          amountAdjustmentReason: latest.amountAdjustmentReason,
          invoiceType: latest.invoiceType,
          taxMode: latest.taxMode,
          defaultTaxRatePercent: latest.defaultTaxRatePercent,
          taxFactStatus: "draft",
          contractGovernanceVersion: 1,
          taxFactSource: latest.taxFactSource,
          taxFactExplanation: latest.taxFactExplanation,
          taxFactEvidenceFileId: latest.taxFactEvidenceFileId,
          taxFactRevision: latest.taxFactRevision,
          taxFactsFrozenAt: null,
          companyEntityIdSnapshot: latest.companyEntityIdSnapshot,
          companyEntityVersionId: latest.companyEntityVersionId,
          companyEntityNameSnapshot: latest.companyEntityNameSnapshot,
          companyEntityCreditCodeSnapshot: latest.companyEntityCreditCodeSnapshot,
          companyEntityRegisteredAddressSnapshot:
            latest.companyEntityRegisteredAddressSnapshot,
          signingSubjectType: latest.signingSubjectType,
          affiliateAssignmentId: latest.affiliateAssignmentId,
          affiliateBusinessPartyVersionId: latest.affiliateBusinessPartyVersionId,
          affiliateNameSnapshot: latest.affiliateNameSnapshot,
          affiliateCreditCodeSnapshot: latest.affiliateCreditCodeSnapshot,
          draftData: changeDraftData,
          templateSnapshot: preparedSource.templateSnapshot,
          clauseSnapshot: preparedSource.templateSnapshotSynthesized
            ? []
            : latest.clauseSnapshot as Prisma.InputJsonValue
        }
      });

      if (preparedSource.parties.length) {
        await tx.contractPartySnapshot.createMany({
          data: preparedSource.parties.map((party) => ({
            contractVersionId: version.id,
            roleKey: party.roleKey,
            displayOrder: party.displayOrder,
            businessPartyVersionId: party.businessPartyVersionId,
            snapshot: party.snapshot as Prisma.InputJsonValue
          }))
        });
      }

      for (const bill of bills) {
        const clonedBill = await tx.contractBill.create({
          data: {
            contractVersionId: version.id,
            billKey: bill.billKey,
            name: bill.name,
            amountRole: bill.amountRole,
            pricingMode: bill.pricingMode,
            quantityScale: bill.quantityScale,
            unitPriceScale: bill.unitPriceScale,
            schemaSnapshot: bill.schemaSnapshot as Prisma.InputJsonValue,
            sourceExcelFileId: null,
            revision: bill.revision,
            taxInclusiveAmountCents: bill.taxInclusiveAmountCents,
            taxExclusiveAmountCents: bill.taxExclusiveAmountCents,
            taxAmountCents: bill.taxAmountCents
          }
        });
        const rows = await tx.contractBillRow.findMany({
          where: { contractBillId: bill.id },
          orderBy: [{ sortOrder: "asc" }, { id: "asc" }]
        });
        if (rows.length) {
          await tx.contractBillRow.createMany({
            data: rows.map((row) => ({
              contractBillId: clonedBill.id,
              rowKey: row.rowKey,
              sortOrder: row.sortOrder,
              itemCode: row.itemCode,
              itemName: row.itemName,
              specification: row.specification,
              unit: row.unit,
              quantity: row.quantity,
              unitPrice: row.unitPrice,
              taxRate: row.taxRate,
              taxRateSource: row.taxRateSource,
              pricingFactStatus: row.pricingFactStatus,
              precisionPolicy: row.precisionPolicy,
              taxInclusiveAmountCents: row.taxInclusiveAmountCents,
              taxExclusiveAmountCents: row.taxExclusiveAmountCents,
              taxAmountCents: row.taxAmountCents,
              taxExclusiveUnitPrice: row.taxExclusiveUnitPrice,
              isProvisional: row.isProvisional,
              settlementBasis: row.settlementBasis,
              customData: row.customData as Prisma.InputJsonValue
            }))
          });
          const targets = await tx.contractBillRow.findMany({
            where: { contractBillId: clonedBill.id },
            orderBy: [{ sortOrder: "asc" }, { id: "asc" }]
          });
          const targetByKey = new Map(targets.map((row) => [row.rowKey, row]));
          for (const source of rows) {
            await this.lineage.cloneOneToOne(tx, {
              contractId: contract.id,
              fromContractVersionId: bill.contractVersionId,
              toContractVersionId: version.id,
              source,
              target: targetByKey.get(source.rowKey)!,
              actorUserId
            });
          }
        }
      }

      if (sourceTerms) {
        const terms = await tx.paymentTermsVersion.create({
          data: {
            contractId: contract.id,
            contractVersionId: version.id,
            versionNo: nextVersionNo,
            status: "draft",
            originalText: sourceTerms.originalText
          }
        });
        const stages = await tx.paymentTermsStage.findMany({
          where: { paymentTermsVersionId: sourceTerms.id },
          orderBy: { createdAt: "asc" }
        });
        if (stages.length) {
          await tx.paymentTermsStage.createMany({
            data: stages.map((stage) => ({
              paymentTermsVersionId: terms.id,
              name: stage.name,
              stageType: stage.stageType,
              basis: stage.basis,
              ratioBps: stage.ratioBps,
              fixedAmountCents: stage.fixedAmountCents,
              triggerAnchor: stage.triggerAnchor,
              triggerEvent: stage.triggerEvent,
              dueDays: stage.dueDays,
              advanceDeductionMode: stage.advanceDeductionMode,
              advanceDeductionRatioBps: stage.advanceDeductionRatioBps,
              advanceDeductionStartRatioBps: stage.advanceDeductionStartRatioBps,
              requiresInvoice: stage.requiresInvoice,
              allowsEarlyPayment: stage.allowsEarlyPayment,
              allowsInstallments: stage.allowsInstallments,
              retentionBps: stage.retentionBps,
              originalText: stage.originalText
            }))
          });
        }
      }

      await this.audit.record(tx, {
        actorUserId,
        action: "contract.change_draft.create",
        businessType: "contract_version",
        businessId: version.id,
        metadata: {
          contractId: contract.id,
          baseVersionId,
          changeDirection: input.changeDirection,
          changeAmountCents: changeAmountCents.toString(),
          contractCode: contract.code,
          sourceType: preparedSource.sourceType,
          historicalFactsSynthesized: preparedSource.historicalFactsSynthesized
        }
      });
      return this.changeVersionProjection(version);
    });
  }

  async abandonDraft(
    contractVersionId: string,
    actorUserId: string,
    input: AbandonContractDraftDto
  ) {
    const reason = input.reason?.trim() ?? "";
    if (input.action === "abandon_application" && !reason) {
      throw new BadRequestException("放弃合同申请必须填写原因");
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        const [locked] = await tx.$queryRaw<Array<{
          id: string;
          contractId: string;
          versionNo: number;
          changeType: string;
          status: string;
          draftRevision: number;
          firstSubmittedAt: Date | null;
          abandonedAt: Date | null;
          abandonedByUserId: string | null;
          abandonReason: string | null;
          ownerUserId: string | null;
          draftData: Prisma.JsonValue;
          numericProtocolVersion: number;
          hasHistoricalTakeoverRelation: boolean;
        }>>(Prisma.sql`
          SELECT
            v."id", v."contractId", v."versionNo", v."changeType", v."status",
            v."draftRevision", v."firstSubmittedAt", v."abandonedAt",
            v."abandonedByUserId", v."abandonReason",
            c."ownerUserId", v."draftData", v."numericProtocolVersion",
            EXISTS (
              SELECT 1
              FROM "ContractTakeover" takeover
              WHERE takeover."contractVersionId" = v."id"
            ) AS "hasHistoricalTakeoverRelation"
          FROM "Contract" c
          JOIN "ContractVersion" v ON v."contractId" = c."id"
          WHERE v."id" = ${contractVersionId}
          FOR UPDATE OF c, v
        `);
        if (!locked) {
          throw new NotFoundException("未找到合同草稿，请刷新合同工作台后重试");
        }
        let proxyCleanup = false;
        if (locked.ownerUserId !== actorUserId) {
          if (input.action === "delete_pristine_draft") {
            if (!(await this.hasGlobalContractDraftCleanupRole(tx, actorUserId))) {
              throw new ForbiddenException("只有当前合同经办人或合同部主管可以删除纯净草稿");
            }
            proxyCleanup = true;
          } else {
            throw new ForbiddenException("只有当前合同经办人可以删除草稿或放弃申请");
          }
        }
        assertUpwardDirectPendingWriteClosed(locked.draftData);
        if (hasDirectSigningInput(locked.draftData)) {
          if (locked.numericProtocolVersion !== 2 || locked.changeType !== "original" || locked.ownerUserId !== actorUserId || input.action !== "abandon_application") throw new ConflictException("已签待登记资料仅支持经办人保留原件后放弃登记");
          const qualification = await assertDirectPendingSourceQualification(tx);
          if (locked.status === "abandoned") {
            if (locked.abandonReason !== reason) throw new ConflictException("原放弃记录与本次内容不同，请核对原记录");
            return { contractVersionId, status: "abandoned", action: "abandon_application", idempotent: true };
          }
          if (locked.status !== "draft" || locked.draftRevision !== input.expectedRevision) throw new ConflictException("待登记资料已变化，请刷新后核对");
          const boundary = await lockContractDraftMutationBoundary(tx, contractVersionId);
          if (!boundary || boundary.formalBlockers.length) throw new ConflictException("合同已有正式事实，不能从待登记入口放弃");
          await assertDirectPendingSourceContinuity(tx, qualification);
          const now = new Date();
          await tx.contractVersion.update({ where: { id: contractVersionId }, data: { status: "abandoned", abandonedAt: now, abandonedByUserId: actorUserId, abandonReason: reason, endedAt: now, draftRevision: { increment: 1 } } });
          await tx.contractDraftEditLease.deleteMany({ where: { contractVersionId } });
          await this.audit.record(tx, { actorUserId, action: "contract.draft.abandon", businessType: "contract_version", businessId: contractVersionId, metadata: { sourceKind: "direct_signed_pending", reason, retainedOriginals: true } });
          await assertDirectPendingSourceContinuity(tx, qualification);
          return { contractVersionId, status: "abandoned", action: "abandon_application", idempotent: false };
        }
        assertGenericContractDraftVersion({
          changeType: locked.changeType,
          hasHistoricalTakeoverRelation: locked.hasHistoricalTakeoverRelation
        });
        if (locked.abandonedAt || ["abandoned", "deleting"].includes(locked.status)) {
          const terminalAction = locked.status === "deleting" || !locked.abandonReason
            ? "delete_pristine_draft"
            : "abandon_application";
          if (input.action !== terminalAction) {
            throw new ConflictException(
              "合同草稿已按另一种方式结束，请刷新后核对"
            );
          }
          return {
            contractVersionId: locked.id,
            status: locked.status === "deleting" ? "deleting" : "abandoned",
            lifecycleKind: terminalAction === "delete_pristine_draft"
              ? "pristine_draft"
              : "approval_draft",
            action: terminalAction,
            abandonedAt: locked.status === "deleting" ? null : locked.abandonedAt,
            abandonedByUserId: locked.abandonedByUserId,
            reason: locked.abandonReason,
            idempotent: true
          };
        }
        if (locked.status !== "draft") {
          throw new ConflictException("合同状态已变化，请刷新页面后按当前状态处理");
        }
        if (locked.draftRevision !== input.expectedRevision) {
          throw new ConflictException("合同草稿已被更新，请刷新后再处理");
        }

        // 固定读取顺序：审批 -> 正式文件 -> 授权 -> 用章/归档 -> 下游业务。
        const lifecycle = await loadContractDraftLifecycle(tx, {
          id: locked.id,
          changeType: locked.changeType,
          versionNo: locked.versionNo,
          status: locked.status,
          firstSubmittedAt: locked.firstSubmittedAt
        });
        const blockers = lifecycle.blockers;
        const expectedAction = lifecycle.expectedAction;
        if (!expectedAction) {
          if (locked.changeType === "historical_takeover") {
            throw new ConflictException(
              "历史接管草稿必须在历史接管工作台使用专用关闭入口"
            );
          }
          throw new ConflictException(
            `合同已存在正式业务事实，不能通过草稿入口结束：${blockers.join("、")}`
          );
        }
        if (input.action !== expectedAction) {
          throw new ConflictException(
            expectedAction === "delete_pristine_draft"
              ? "当前合同仍是纯净草稿，请刷新后使用“删除草稿”"
              : `当前合同已留下业务记录，只能放弃申请：${blockers.join("、")}`
          );
        }

        const now = new Date();
        const updated = await tx.contractVersion.updateMany({
          where: {
            id: locked.id,
            status: locked.status,
            draftRevision: input.expectedRevision,
            abandonedAt: null
          },
          data: {
            status: "abandoned",
            abandonedAt: now,
            abandonedByUserId: actorUserId,
            abandonReason: expectedAction === "abandon_application" ? reason : null,
            endedAt: expectedAction === "abandon_application" ? now : null,
            draftRevision: { increment: 1 }
          }
        });
        if (updated.count !== 1) {
          throw new ConflictException("合同草稿已被其他操作更新，请刷新后重试");
        }

        if (
          expectedAction === "abandon_application" &&
          lifecycle.approvalInstanceIds.length > 0
        ) {
          await tx.approvalInstance.updateMany({
            where: {
              id: { in: lifecycle.approvalInstanceIds },
              status: {
                in: [
                  "approval_pending",
                  "in_progress",
                  "returned_to_applicant"
                ]
              }
            },
            data: { status: "cancelled" }
          });
        }

        const releasedLease = await tx.contractDraftEditLease.deleteMany({
          where: { contractVersionId: locked.id }
        });
        await tx.contractGeneratedDocument.updateMany({
          where: { contractVersionId: locked.id, status: { in: ["queued", "processing"] } },
          data: { status: "stale", completedAt: now, errorMessage: null }
        });
        const activeOfflineRevisions = await tx.contractOfflineRevision.findMany({
          where: {
            contractVersionId: locked.id,
            status: { in: ["queued", "processing"] }
          },
          orderBy: { id: "asc" },
          select: { id: true }
        });
        const activeOfflineRevisionIds = activeOfflineRevisions.map(
          (revision) => revision.id
        );
        const offlineRevisionsStaled = activeOfflineRevisionIds.length
          ? await tx.contractOfflineRevision.updateMany({
              where: {
                id: { in: activeOfflineRevisionIds },
                status: { in: ["queued", "processing"] }
              },
              data: {
                status: "stale",
                completedAt: now,
                errorMessage: null
              }
            })
          : { count: 0 };
        const activeComparisons = activeOfflineRevisionIds.length
          ? await tx.contractDocumentComparison.findMany({
              where: {
                status: { in: ["queued", "processing"] },
                offlineRevisionId: { in: activeOfflineRevisionIds }
              },
              orderBy: { id: "asc" },
              select: { id: true }
            })
          : [];
        const activeComparisonIds = activeComparisons.map(
          (comparison) => comparison.id
        );
        const documentComparisonsStaled = activeComparisonIds.length
          ? await tx.contractDocumentComparison.updateMany({
              where: {
                id: { in: activeComparisonIds },
                status: { in: ["queued", "processing"] }
              },
              data: {
                status: "stale",
                completedAt: now,
                errorMessage: null
              }
            })
          : { count: 0 };
        await tx.contractFormalFile.updateMany({
          where: { contractVersionId: locked.id, status: "active" },
          data: {
            status: "invalidated",
            invalidatedAt: now,
            invalidationReason: "合同申请已放弃，文件作为历史证据保留"
          }
        });
        await tx.contractAuthorization.updateMany({
          where: { originContractVersionId: locked.id, status: "active" },
          data: {
            status: "invalidated",
            invalidatedAt: now,
            invalidationReason: "合同申请已放弃，授权文件作为历史证据保留"
          }
        });

        await this.audit.record(tx, {
          actorUserId,
          action: expectedAction === "delete_pristine_draft"
            ? "contract.draft.delete"
            : "contract.application.abandon",
          businessType: "contract_version",
          businessId: locked.id,
          metadata: {
            lifecycleKind: expectedAction === "delete_pristine_draft"
              ? "pristine_draft"
              : "approval_draft",
            previousStatus: locked.status,
            blockers,
            reason: expectedAction === "abandon_application"
              ? reason
              : null,
            proxyCleanup,
            editLeaseClosedCount: releasedLease.count,
            negotiationRoundsClosedCount: 0,
            offlineRevisionsStaledCount: offlineRevisionsStaled.count,
            documentComparisonsStaledCount: documentComparisonsStaled.count,
            ...(proxyCleanup ? { ownerUserId: locked.ownerUserId } : {})
          }
        });

        return {
          contractVersionId: locked.id,
          status: "abandoned",
          lifecycleKind: expectedAction === "delete_pristine_draft"
            ? "pristine_draft"
            : "approval_draft",
          action: expectedAction,
          abandonedAt: now,
          abandonedByUserId: actorUserId,
          reason: expectedAction === "abandon_application"
            ? reason
            : null,
          blockers,
          idempotent: false
        };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (error instanceof BadRequestException || error instanceof ConflictException ||
          error instanceof ForbiddenException || error instanceof NotFoundException) {
        throw error;
      }
      if (isContractDraftSerializationConflict(error)) {
        throw new ConflictException("合同草稿正在被其他操作处理，请刷新后重试");
      }
      throw error;
    }
  }

  private async hasGlobalContractDraftCleanupRole(
    client: Pick<Prisma.TransactionClient, "userPosition" | "position">,
    actorUserId: string
  ) {
    const assignments = await client.userPosition.findMany({
      where: { userId: actorUserId, projectId: null }
    });
    if (!assignments.length) return false;
    const positions = await client.position.findMany({
      where: { id: { in: assignments.map((assignment) => assignment.positionId) } }
    });
    return positions.some((position) => position.key === "contract_director");
  }

  private prepareChangeDraftSource(input: {
    contract: {
      source: string;
      contractTypeKey: string | null;
      companyEntityName: string | null;
      counterparty: string;
    };
    latest: {
      templateSnapshot: Prisma.JsonValue;
      companyEntityIdSnapshot: string | null;
      companyEntityVersionId: string | null;
      companyEntityNameSnapshot: string | null;
      companyEntityCreditCodeSnapshot: string | null;
    };
    parties: Array<{
      roleKey: string;
      displayOrder: number;
      businessPartyVersionId: string | null;
      snapshot: Prisma.JsonValue;
    }>;
    bills: Array<{
      billKey: string;
      name: string;
      amountRole: string;
      pricingMode: string;
      quantityScale: number;
      unitPriceScale: number;
      schemaSnapshot: Prisma.JsonValue;
    }>;
    sourceTerms: { id: string } | null;
  }) {
    const sourceType = input.contract.source === "historical_takeover"
      ? "historical_takeover"
      : "system";
    if (!input.contract.contractTypeKey?.trim()) {
      return {
        ok: false as const,
        reason: sourceType === "historical_takeover"
          ? "历史接管合同缺少合同类型，需先完成历史事实补齐后再发起合同变更"
          : "当前生效合同缺少合同类型，不能发起合同变更"
      };
    }
    if (!input.sourceTerms) {
      return { ok: false as const, reason: "当前生效合同缺少付款条款快照，不能发起合同变更" };
    }

    let historicalFactsSynthesized = false;
    let templateSnapshotSynthesized = false;
    let templateSnapshot = this.sanitizedTemplateSnapshot(input.latest.templateSnapshot);
    if (!templateSnapshot) {
      if (sourceType !== "historical_takeover") {
        return {
          ok: false as const,
          reason: "当前生效合同的模板快照不完整，不能发起合同变更"
        };
      }
      templateSnapshot = this.historicalTemplateSnapshot(input.bills);
      historicalFactsSynthesized = true;
      templateSnapshotSynthesized = true;
    }

    const parties = input.parties.flatMap((party) => {
      const snapshot = this.sanitizedPartySnapshot(party.snapshot);
      return snapshot ? [{ ...party, snapshot }] : [];
    });
    const requiredPartyNames = {
      party_a: input.contract.companyEntityName?.trim() ?? "",
      party_b: input.contract.counterparty?.trim() ?? ""
    };
    const hasCompleteFrozenCompany = [
      input.latest.companyEntityIdSnapshot,
      input.latest.companyEntityVersionId,
      input.latest.companyEntityNameSnapshot,
      input.latest.companyEntityCreditCodeSnapshot
    ].every((value) => typeof value === "string" && value.trim().length > 0);
    for (const [roleKey, name] of Object.entries(requiredPartyNames)) {
      if (roleKey === "party_a" && hasCompleteFrozenCompany) continue;
      if (parties.some((party) => party.roleKey === roleKey)) continue;
      if (sourceType !== "historical_takeover") {
        return {
          ok: false as const,
          reason: "当前生效合同缺少完整签约主体快照，不能发起合同变更"
        };
      }
      if (!name) {
        return {
          ok: false as const,
          reason: `历史接管合同缺少已确认的${roleKey === "party_a" ? "甲方" : "乙方"}名称，需先完成历史事实补齐后再发起合同变更`
        };
      }
      parties.push({
        roleKey,
        displayOrder: 1,
        businessPartyVersionId: null,
        snapshot: { name, attachments: [] }
      });
      historicalFactsSynthesized = true;
    }

    return {
      ok: true as const,
      sourceType,
      historicalFactsSynthesized,
      templateSnapshotSynthesized,
      templateSnapshot,
      parties
    };
  }

  private buildSynthesizedHistoricalDraftData(
    sources: readonly unknown[]
  ): Prisma.InputJsonObject {
    const result: Record<string, unknown> = { historicalTakeover: true };
    const records = sources
      .map((source) => this.jsonObject(source))
      .filter((record) => Object.keys(record).length > 0);

    for (const record of records) {
      if (
        result.relationship === undefined &&
        typeof record.relationship === "string" &&
        record.relationship.trim()
      ) {
        result.relationship = record.relationship.trim();
      }
      if (result.historicalUpwardAuthority === undefined) {
        const authority = this.jsonObject(record.historicalUpwardAuthority);
        if (Object.keys(authority).length > 0) {
          result.historicalUpwardAuthority = structuredClone(authority);
        }
      }
      if (result.simpleForm === undefined) {
        const simpleForm = this.jsonObject(record.simpleForm);
        if (
          typeof simpleForm.contractRelationship === "string" &&
          simpleForm.contractRelationship.trim()
        ) {
          result.simpleForm = {
            contractRelationship: simpleForm.contractRelationship.trim()
          };
        }
      }
      if (result.contractBasics === undefined) {
        const contractBasics = this.jsonObject(record.contractBasics);
        if (
          typeof contractBasics.relationship === "string" &&
          contractBasics.relationship.trim()
        ) {
          result.contractBasics = {
            relationship: contractBasics.relationship.trim(),
            ...(typeof contractBasics.businessType === "string" &&
            contractBasics.businessType.trim()
              ? { businessType: contractBasics.businessType.trim() }
              : {})
          };
        }
      }
      if (result.simpleTakeover === undefined) {
        const simpleTakeover = this.jsonObject(record.simpleTakeover);
        if (Object.keys(simpleTakeover).length > 0) {
          const sanitizedTakeover: Record<string, unknown> = {};
          if (typeof simpleTakeover.entry === "string" && simpleTakeover.entry.trim()) {
            sanitizedTakeover.entry = simpleTakeover.entry.trim();
          }
          if (
            typeof simpleTakeover.historicalSettledYuan === "number" &&
            Number.isFinite(simpleTakeover.historicalSettledYuan)
          ) {
            sanitizedTakeover.historicalSettledYuan = simpleTakeover.historicalSettledYuan;
          }
          if (
            typeof simpleTakeover.historicalPaidYuan === "number" &&
            Number.isFinite(simpleTakeover.historicalPaidYuan)
          ) {
            sanitizedTakeover.historicalPaidYuan = simpleTakeover.historicalPaidYuan;
          }
          if (
            typeof simpleTakeover.originalContractTypeKey === "string" &&
            simpleTakeover.originalContractTypeKey.trim()
          ) {
            sanitizedTakeover.originalContractTypeKey =
              simpleTakeover.originalContractTypeKey.trim();
          }
          if (Object.keys(sanitizedTakeover).length > 0) {
            result.simpleTakeover = sanitizedTakeover;
          }
        }
      }
    }

    if (result.relationship === undefined && isUpwardDraftData(result)) {
      result.relationship = "upward";
    }

    return result as Prisma.InputJsonObject;
  }

  private preserveHistoricalUpwardIdentityInDraftData(
    baseDraft: unknown,
    historicalSources: readonly unknown[]
  ): Prisma.InputJsonValue {
    if (historicalSources.length === 0) {
      return baseDraft as Prisma.InputJsonValue;
    }
    const synthesized = this.buildSynthesizedHistoricalDraftData(historicalSources);
    if (!isUpwardDraftData(synthesized)) {
      return baseDraft as Prisma.InputJsonValue;
    }
    const base = this.jsonObject(baseDraft);
    const merged: Record<string, unknown> = {
      ...base,
      historicalTakeover: true
    };
    if (merged.relationship === undefined && synthesized.relationship !== undefined) {
      merged.relationship = synthesized.relationship;
    }
    if (
      merged.historicalUpwardAuthority === undefined &&
      synthesized.historicalUpwardAuthority !== undefined
    ) {
      merged.historicalUpwardAuthority = synthesized.historicalUpwardAuthority;
    }
    if (merged.simpleForm === undefined && synthesized.simpleForm !== undefined) {
      merged.simpleForm = synthesized.simpleForm;
    }
    if (merged.contractBasics === undefined && synthesized.contractBasics !== undefined) {
      merged.contractBasics = synthesized.contractBasics;
    }
    if (merged.simpleTakeover === undefined && synthesized.simpleTakeover !== undefined) {
      merged.simpleTakeover = synthesized.simpleTakeover;
    }
    return merged as Prisma.InputJsonValue;
  }

  private sanitizedTemplateSnapshot(value: Prisma.JsonValue): Prisma.InputJsonValue | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const snapshot = value as Prisma.JsonObject;
    if (
      !Array.isArray(snapshot.fieldSchema) ||
      !Array.isArray(snapshot.billSchema) ||
      !Array.isArray(snapshot.clauseSchema) ||
      !Array.isArray(snapshot.attachmentSchema) ||
      !Array.isArray(snapshot.validationSchema)
    ) {
      return null;
    }
    const policy = snapshot.supplementChangePolicy;
    const safePolicy = policy && typeof policy === "object" && !Array.isArray(policy)
      ? policy as Prisma.JsonObject
      : null;
    return {
      fieldSchema: this.stripPrivateFileReferences(snapshot.fieldSchema),
      billSchema: this.stripPrivateFileReferences(snapshot.billSchema),
      clauseSchema: this.stripPrivateFileReferences(snapshot.clauseSchema),
      attachmentSchema: this.stripPrivateFileReferences(snapshot.attachmentSchema),
      validationSchema: this.stripPrivateFileReferences(snapshot.validationSchema),
      ...(safePolicy &&
      safePolicy.version === 1 &&
      Array.isArray(safePolicy.editableFieldKeys) &&
      Array.isArray(safePolicy.editableClauseKeys) &&
      Array.isArray(safePolicy.coreClauseKeys)
        ? {
            supplementChangePolicy: {
              version: 1,
              editableFieldKeys: safePolicy.editableFieldKeys.filter(
                (key): key is string => typeof key === "string"
              ),
              editableClauseKeys: safePolicy.editableClauseKeys.filter(
                (key): key is string => typeof key === "string"
              ),
              coreClauseKeys: safePolicy.coreClauseKeys.filter(
                (key): key is string => typeof key === "string"
              )
            }
          }
        : {})
    } as Prisma.InputJsonValue;
  }

  private historicalTemplateSnapshot(
    bills: Array<{
      billKey: string;
      name: string;
      amountRole: string;
      pricingMode: string;
      quantityScale: number;
      unitPriceScale: number;
      schemaSnapshot: Prisma.JsonValue;
    }>
  ): Prisma.InputJsonValue {
    return {
      fieldSchema: [],
      billSchema: bills.map((bill) => {
        const schema = bill.schemaSnapshot &&
          typeof bill.schemaSnapshot === "object" &&
          !Array.isArray(bill.schemaSnapshot)
          ? bill.schemaSnapshot as Prisma.JsonObject
          : {};
        const columns = Array.isArray(schema.columns)
          ? schema.columns.flatMap((column) => {
              if (!column || typeof column !== "object" || Array.isArray(column)) return [];
              const item = column as Prisma.JsonObject;
              if (
                typeof item.key !== "string" ||
                typeof item.label !== "string" ||
                !["text", "number", "boolean"].includes(String(item.type))
              ) {
                return [];
              }
              return [{
                key: item.key,
                label: item.label,
                type: item.type as string,
                ...(typeof item.required === "boolean" ? { required: item.required } : {})
              }];
            })
          : [];
        return {
          key: bill.billKey,
          name: bill.name,
          amountRole: bill.amountRole,
          pricingMode: bill.pricingMode,
          quantityScale: bill.quantityScale,
          unitPriceScale: bill.unitPriceScale,
          columns
        };
      }),
      clauseSchema: [],
      attachmentSchema: [],
      validationSchema: []
    } as Prisma.InputJsonValue;
  }

  private sanitizedPartySnapshot(value: Prisma.JsonValue): Prisma.InputJsonValue | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const snapshot = value as Prisma.JsonObject;
    if (typeof snapshot.name !== "string" || !snapshot.name.trim()) return null;
    const optionalText = (key: string) =>
      typeof snapshot[key] === "string" && snapshot[key].trim()
        ? { [key]: snapshot[key].trim() }
        : {};
    return {
      name: snapshot.name.trim(),
      ...optionalText("unifiedSocialCreditCode"),
      ...optionalText("legalRepresentative"),
      ...optionalText("address"),
      ...optionalText("contactName"),
      ...optionalText("contactPhone"),
      attachments: []
    };
  }

  private stripPrivateFileReferences(value: Prisma.JsonValue): Prisma.JsonValue {
    if (Array.isArray(value)) {
      return value.map((item) => this.stripPrivateFileReferences(item));
    }
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value)
          .filter(([key, item]) =>
            item !== undefined &&
            key !== "submissionSnapshot" &&
            key !== "internalReviewDocument" &&
            !/fileIds?$/i.test(key)
          )
          .map(([key, item]) => [
            key,
            this.stripPrivateFileReferences(item as Prisma.JsonValue)
          ])
      );
    }
    return value;
  }

  async changeEligibility(effectiveVersionId: string) {
    const target = await this.prisma.contractVersion.findUnique({
      where: { id: effectiveVersionId },
      select: { id: true, contractId: true }
    });
    if (!target) throw new BadRequestException("未找到合同版本，请刷新后重试");
    const [currentEffective, activeChange] = await Promise.all([
      this.prisma.contractVersion.findFirst({
        where: { contractId: target.contractId, status: "effective" },
        orderBy: { versionNo: "desc" }
      }),
      this.prisma.contractVersion.findFirst({
        where: {
          contractId: target.contractId,
          changeType: { not: "original" },
          status: {
            in: [
              "draft", "in_approval", "approved_pending_seal",
              "in_seal", "seal_approved_pending_archive", "pending_archive_confirm"
            ]
          }
        },
        orderBy: { versionNo: "desc" }
      })
    ]);
    return {
      eligible: false,
      availableActions: [],
      reason: activeChange
        ? "旧版多版本合同变更入口已停用；当前合同存在历史在途变更记录，请在合同详情页查看并通过签后变更与补充协议办理"
        : "旧版多版本合同变更入口已停用，请在合同详情页使用「签后变更与补充协议」办理",
      currentEffective: currentEffective ? this.changeVersionProjection(currentEffective) : null,
      activeChange: activeChange ? this.changeVersionProjection(activeChange) : null
    };
  }

  private changeVersionProjection(version: {
    id: string;
    contractId: string;
    versionNo: number;
    changeType: string;
    status: string;
    amountCents: bigint;
    baseVersionId: string | null;
    supersedesVersionId: string | null;
    changeReason: string | null;
    changeDirection: string | null;
    changeAmountCents: bigint | null;
    originalBaseAmountCents: bigint | null;
    cumulativeIncreaseCents: bigint;
    cumulativeDecreaseCents: bigint;
    amountLimitType: string;
  }) {
    const route = version.changeType === "change"
      ? ENHANCED_CONTRACT_CHANGE_APPROVAL_NODES
      : version.changeType === "original"
        ? CONTRACT_APPROVAL_NODES
        : [];
    return {
      id: version.id,
      contractId: version.contractId,
      versionNo: version.versionNo,
      changeType: version.changeType,
      status: version.status,
      amountCents: version.amountCents.toString(),
      baseVersionId: version.baseVersionId,
      supersedesVersionId: version.supersedesVersionId,
      changeReason: version.changeReason,
      changeDirection: version.changeDirection,
      changeAmountCents: version.changeAmountCents?.toString() ?? null,
      originalBaseAmountCents: version.originalBaseAmountCents?.toString() ?? null,
      cumulativeIncreaseCents: version.cumulativeIncreaseCents.toString(),
      cumulativeDecreaseCents: version.cumulativeDecreaseCents.toString(),
      amountLimitType: version.amountLimitType,
      enhancedApproval: false,
      enhancedApprovalReasons: [],
      approvalRouteLabel: version.changeType === "supplement"
        ? "历史路线未冻结"
        : version.changeType === "change"
          ? "合同变更"
          : "原合同",
      approvalRoute: route.map((node) => ({ name: node.name, mode: node.mode, roleKeys: node.roleKeys }))
    };
  }

  async uploadArchiveFile(
    contractVersionId: string,
    actorUserId: string,
    input: UploadContractArchiveFileDto
  ) {
    const governed = await this.prisma.contractVersion?.findUnique({
      where: { id: contractVersionId },
      select: { contractGovernanceVersion: true }
    });
    if (governed?.contractGovernanceVersion === 1) {
      throw new BadRequestException("新合同请上传双方最终签署 PDF，不能使用旧归档入口");
    }
    return this.prisma.$transaction(async (tx) => {
      if (typeof (tx as { $queryRaw?: unknown }).$queryRaw === "function") {
        await tx.$queryRaw(Prisma.sql`
          SELECT "id" FROM "ContractVersion" WHERE "id" = ${contractVersionId} FOR UPDATE
        `);
      }
      const version = await tx.contractVersion.findUnique({
        where: { id: contractVersionId }
      });

      if (!version) {
        throw new NotFoundException("未找到合同版本，请刷新合同台账后重试");
      }

      if (version.status !== "seal_approved_pending_archive") {
        throw new Error("当前合同尚不能上传签字归档文件，请先完成合同审批和用章审批");
      }
      if (isExternalOrDirectSignedContract({ signingSubjectType: version.signingSubjectType, draftData: version.draftData })) {
        const archiveContract = await tx.contract.findUnique({
          where: { id: version.contractId },
          select: { projectId: true }
        });
        if (archiveContract) {
          await assertContractAllowedForProjectMode(tx, archiveContract.projectId, {
            signingSubjectType: version.signingSubjectType,
            draftData: version.draftData
          });
        }
      }

      if (!this.files) {
        throw new Error("合同归档文件服务暂不可用，请稍后重试或联系管理员");
      }
      await this.files.assertCanDownloadFile(tx, input.fileId, actorUserId);

      const archiveFile = await tx.contractArchiveFile.create({
        data: {
          contractVersionId: version.id,
          fileId: input.fileId,
          uploadedByUserId: actorUserId,
          status: "pending_confirm"
        }
      });

      await tx.contractVersion.update({
        where: { id: version.id },
        data: { status: "pending_archive_confirm" }
      });

      await this.audit.record(tx, {
        actorUserId,
        action: "contract.archive.upload",
        businessType: "contract_version",
        businessId: version.id,
        metadata: {
          fileId: input.fileId,
          archiveFileId: archiveFile.id
        }
      });

      return archiveFile;
    });
  }

  async submitApproval(
    contractVersionId: string,
    actorUserId: string,
    rawInput?: unknown,
    rawLeaseToken?: string
  ) {
    // The controller keeps accepting the legacy body during the staged client rollout.
    // New contracts no longer read a number-rule selection at submission time.
    const submissionRequest = this.contractDraftSubmissionRequest(rawInput);
    const requestSha256 = submissionRequest
      ? this.contractDraftSubmissionRequestSha256(
          contractVersionId,
          actorUserId,
          submissionRequest.expectedRevision
        )
      : null;
    try {
      return await this.prisma.$transaction(async (tx) => {
        const mutationBoundary =
          await lockContractDraftMutationBoundary<
            NonNullable<
              Awaited<ReturnType<typeof tx.contractVersion.findUnique>>
            >
          >(tx, contractVersionId);
        if (!mutationBoundary) {
          throw new Error("未找到要提交审批的合同版本，请刷新合同后重试");
        }
        const version = mutationBoundary.version;
        if (submissionRequest) {
          const receipt = await tx.contractDraftSubmissionRequest.findUnique({
            where: { idempotencyKey: submissionRequest.idempotencyKey }
          });
          if (receipt) {
            if (
              receipt.contractVersionId !== contractVersionId ||
              receipt.expectedRevision !== submissionRequest.expectedRevision ||
              receipt.applicantUserId !== actorUserId ||
              receipt.requestSha256 !== requestSha256
            ) {
              throw new ConflictException({
                statusCode: 409,
                code: "IDEMPOTENCY_KEY_REUSED",
                message: "提交幂等键已用于另一份合同审批请求，请重新提交"
              });
            }
            return receipt.responseSnapshot;
          }
        }
        if (mutationBoundary.formalBlockers.length > 0) {
          throw new ConflictException({
            statusCode: 409,
            code: "DRAFT_NOT_EDITABLE",
            message: "合同已存在正式业务事实，不能通过草稿入口提交审批"
          });
        }
        if (version.status !== "draft") {
          if (submissionRequest) {
            throw new ConflictException({
              statusCode: 409,
              code: "DRAFT_NOT_EDITABLE",
              message: "合同草稿当前不可提交，请刷新后按最新状态处理"
            });
          }
          throw new BadRequestException("当前合同版本不在草稿状态，不能重复提交审批");
        }

        const contract = await tx.contract.findUnique({
          where: { id: version.contractId }
        });
        if (!contract) throw new Error("未找到合同主信息，请刷新合同后重试");
        if (contract.voidedAt) throw new Error("作废合同不能提交审批，请重新选择有效合同");
        await assertContractAllowedForProjectMode(tx, contract.projectId, {
          signingSubjectType: version.signingSubjectType,
          draftData: version.draftData
        });
        if (
          submissionRequest
            ? contract.ownerUserId !== actorUserId
            : Boolean(
                contract.ownerUserId &&
                contract.ownerUserId !== actorUserId
              )
        ) {
          throw new ForbiddenException("只有合同经办人可以提交该合同审批");
        }
        if (version.numericProtocolVersion === 2) {
          throw new ConflictException(CONTRACT_PRECISE_SUBMISSION_REASON);
        }
        if (submissionRequest) {
          await tx.$queryRaw(Prisma.sql`
            SELECT "contractVersionId" FROM "ContractDraftEditLease"
            WHERE "contractVersionId" = ${contractVersionId}
            FOR UPDATE
          `);
          const lease = await tx.contractDraftEditLease.findUnique({
            where: { contractVersionId }
          });
          const now = new Date();
          if (version.draftRevision !== submissionRequest.expectedRevision) {
            throw new ConflictException({
              statusCode: 409,
              code: "DRAFT_REVISION_CONFLICT",
              message: "合同资料已变化，请刷新后重新提交",
              latestRevision: version.draftRevision,
              conflictReason: "draft_revision_changed",
              canReacquireLease:
                !lease || lease.expiresAt.getTime() <= now.getTime()
            });
          }
          if (!rawLeaseToken || !lease) {
            throw new ConflictException({
              statusCode: 409,
              code: "EDIT_LEASE_REQUIRED",
              message: "提交审批前请先取得合同草稿编辑权"
            });
          }
          const leaseConflictReason = lease.expiresAt.getTime() <= now.getTime()
            ? "lease_expired"
            : lease.holderUserId !== actorUserId
              ? "lease_taken_over"
              : !timingSafeDigestEqual(lease.tokenHash, this.sha256(rawLeaseToken))
                ? "lease_token_mismatch"
                : null;
          if (leaseConflictReason) {
            throw new ConflictException({
              statusCode: 409,
              code: "EDIT_LEASE_LOST",
              message: "合同草稿编辑权已失效，请保留当前内容并重新取得编辑权",
              latestRevision: version.draftRevision,
              conflictReason: leaseConflictReason,
              canReacquireLease: leaseConflictReason === "lease_expired"
            });
          }
        }
        if (version.changeType === "supplement") {
          throw new BadRequestException("历史补充协议仅保留只读查看，不能重新提交");
        }
        if (version.settlementMode !== undefined && (
          !isContractSettlementMode(version.settlementMode) ||
          !version.settlementModeConfirmedAt
        )) {
          throw new BadRequestException(
            "合同结算方式尚未由合同部主管确认，不能提交审批"
          );
        }
        if (isContractSettlementMode(version.settlementMode)) {
          const terms = await tx.paymentTermsVersion.findFirst({
            where: { contractVersionId: version.id },
            select: { id: true }
          });
          if (terms) {
            const stages = await tx.paymentTermsStage.findMany({
              where: { paymentTermsVersionId: terms.id },
              select: { stageType: true, basis: true }
            });
            const expectedBasis = version.settlementMode === "direct_payment"
              ? "contract_amount"
              : "current_settlement";
            if (stages.some((stage) =>
              stage.stageType === "progress" && stage.basis !== expectedBasis
            )) {
              throw new BadRequestException(
                "付款条款与已确认的合同结算方式不一致，请保存草稿后再提交审批"
              );
            }
          }
        }
        await this.assertChangeAmountProjection(tx, version);
        const projectLocks = await tx.$queryRaw<Array<{ id: string; isActive: boolean }>>(Prisma.sql`
          SELECT "id", "isActive"
          FROM "Project"
          WHERE "id" = ${contract.projectId}
          FOR UPDATE
        `);
        if (projectLocks.length !== 1 || projectLocks[0]?.isActive !== true) {
          throw new BadRequestException("合同所属项目不存在或已停用，不能提交审批");
        }
        const governedCompanySnapshot = version.contractGovernanceVersion === 1 &&
          contract.ownerUserId &&
          version.changeType !== "change" &&
          version.changeType !== "supplement"
          ? await this.lockCompanyEntityForSubmission(tx, version, contract)
          : null;
        let governanceSubmissionSnapshot: Prisma.JsonValue | null = null;
        if (version.contractGovernanceVersion === 1) {
          if (!this.formalFiles || !this.authorizations) {
            throw new Error("合同签前治理服务暂不可用，请稍后重试或联系管理员");
          }
          await tx.$queryRaw(Prisma.sql`
            SELECT a."id" FROM "ContractAuthorization" a
            WHERE a."originContractVersionId" = ${version.id} FOR UPDATE
          `);
          await tx.$queryRaw(Prisma.sql`
            SELECT f."id" FROM "ContractFormalFile" f
            WHERE f."contractVersionId" = ${version.id} FOR UPDATE
          `);
          let formalFileSnapshot = await this.formalFiles.freezeFromCounterparty(tx, version);
          if (!formalFileSnapshot) {
            // 乙方签章尚未确认时回退旧路径（release-a 兼容）：仍要求已上传完整审批 PDF。
            formalFileSnapshot = await this.formalFiles.freeze(tx, version);
          }
          const authorizationSnapshot = await this.authorizations.freeze(tx, version);
          governanceSubmissionSnapshot = {
            version: 1,
            authorizations: authorizationSnapshot,
            formalFile: formalFileSnapshot
          } as unknown as Prisma.JsonValue;
        }
        const requiresReadiness = Boolean(contract.ownerUserId);
        let formalCode = contract.code;
        let readinessSnapshot = version.readinessSnapshot;
        let templateSnapshot = version.templateSnapshot;
        if (requiresReadiness) {
          if (!this.readiness) {
            throw new Error("合同提交审批服务暂不可用，请稍后重试或联系管理员");
          }
          const readiness = await this.readiness.check(tx, version, contract);
          if (readiness.blocking.length > 0) {
            throw new BadRequestException({
              message: "合同资料尚未满足提交审批条件，请按阻断项补齐后再提交",
              readiness
            });
          }
          readinessSnapshot = readiness as unknown as Prisma.JsonValue;
        }

        this.assertContractSubmissionAmount(version);

        if (requiresReadiness) {
          const submissionSnapshot = await this.readiness!.freeze(tx, version);
          templateSnapshot = {
            ...(version.templateSnapshot as Prisma.JsonObject),
            submissionSnapshot
          } as unknown as Prisma.JsonValue;
        }

        const companySnapshot = version.contractGovernanceVersion === 1
          ? governedCompanySnapshot
          : !contract.ownerUserId ||
              version.changeType === "change" ||
              version.changeType === "supplement"
            ? null
            : await this.lockCompanyEntityForSubmission(tx, version, contract);

        if (governanceSubmissionSnapshot && requiresReadiness) {
          const existingTemplate = templateSnapshot as Prisma.JsonObject;
          templateSnapshot = {
            ...existingTemplate,
            submissionSnapshot: {
              ...((existingTemplate.submissionSnapshot as Prisma.JsonObject | undefined) ?? {}),
              governance: governanceSubmissionSnapshot
            }
          } as unknown as Prisma.JsonValue;
        }

        const originatorUserIds = await resolveContractOriginators(tx, version.id);
        const frozenNodes = (await this.approvalNodesForSubmission(
          tx,
          version,
          contract,
          actorUserId
        )).map(node => ({ ...node, originatorUserIds }));

        if (!formalCode) {
          if (!this.businessNumbers) {
            throw new Error("正式合同编号服务暂不可用，请稍后重试或联系管理员");
          }
          formalCode = await this.businessNumbers.allocateDaily(tx, "HT");
        }
        await assertFormalContractCodeNotTombstoned(tx, formalCode);
        if (requiresReadiness) {
          const existingTemplate = templateSnapshot as Prisma.JsonObject;
          templateSnapshot = {
            ...existingTemplate,
            submissionSnapshot: {
              ...((existingTemplate.submissionSnapshot as
                | Prisma.JsonObject
                | undefined) ?? {}),
              formalCode
            }
          } as unknown as Prisma.JsonValue;
        }

        const submittedAt = new Date();
        const previousEntry = await tx.businessEntrySubmissionSnapshot.findFirst({
          where: {
            projectId: contract.projectId, sceneKey: "contract_basic",
            entityType: "contract_version", entityId: version.id
          },
          orderBy: { revision: "desc" }, select: { revision: true }
        });
        const businessEntrySnapshot = await this.businessEntry.freezeSubmissionSnapshotInTransaction(
          tx, actorUserId, {
            sceneKey: "contract_basic", definitionVersion: 1,
            target: { projectId: contract.projectId, entityType: "contract_version", entityId: version.id },
            expectedRevision: previousEntry?.revision ?? 0,
            values: contractBasicEntryValues(version.draftData, contract.name)
          }, submittedAt.toISOString()
        );
        const templateEntry = await resolveContractTemplateEntry(tx, version);
        const previousTemplateEntry = templateEntry ? await tx.businessEntrySubmissionSnapshot.findFirst({
          where: { projectId: contract.projectId, sceneKey: templateEntry.definition.key, entityType: "contract_version", entityId: version.id },
          orderBy: { revision: "desc" }, select: { revision: true }
        }) : null;
        const templateEntrySnapshot = templateEntry ? await this.businessEntry.freezeSubmissionSnapshotInTransaction(
          tx, actorUserId, {
            sceneKey: templateEntry.definition.key, definitionVersion: templateEntry.definition.version,
            target: { projectId: contract.projectId, entityType: "contract_version", entityId: version.id },
            expectedRevision: previousTemplateEntry?.revision ?? 0, values: templateEntry.values
          }, submittedAt.toISOString()
        ) : null;
        const billEntrySnapshots: BusinessEntryFrozenSnapshot[] = [];
        for (const entry of await resolveContractBillEntries(tx, version)) {
          const rows = await tx.contractBillRow.findMany({ where: { contractBillId: entry.billId }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }] });
          for (const row of rows) {
            const previous = await tx.businessEntrySubmissionSnapshot.findFirst({
              where: { projectId: contract.projectId, sceneKey: entry.definition.key, entityType: "contract_bill_row", entityId: row.id },
              orderBy: { revision: "desc" }, select: { revision: true }
            });
            const custom = this.jsonObject(row.customData);
            const authoritativeValues: Record<string, unknown> = {
              ...custom, itemCode: row.itemCode, itemName: row.itemName, specification: row.specification,
              unit: row.unit, quantity: row.quantity?.toString() ?? null, unitPrice: row.unitPrice?.toString() ?? null,
              taxRateSource: row.taxRateSource, taxRatePercent: row.taxRate?.toString() ?? null,
              isProvisional: row.isProvisional, settlementBasis: row.settlementBasis
            };
            const values = Object.fromEntries(entry.definition.fields.map((field) => [field.key, authoritativeValues[field.key]]).filter(([, value]) => value !== undefined));
            billEntrySnapshots.push(await this.businessEntry.freezeSubmissionSnapshotInTransaction(tx, actorUserId, {
              sceneKey: entry.definition.key, definitionVersion: entry.definition.version,
              target: { projectId: contract.projectId, entityType: "contract_bill_row", entityId: row.id },
              expectedRevision: previous?.revision ?? 0, values
            }, submittedAt.toISOString()));
          }
        }
        const freezeEntry = async (sceneKey: string, definitionVersion: number, entityType: string, entityId: string, values: Record<string, unknown>) => {
          const previous = await tx.businessEntrySubmissionSnapshot.findFirst({
            where: { projectId: contract.projectId, sceneKey, entityType, entityId },
            orderBy: { revision: "desc" }, select: { revision: true }
          });
          return this.businessEntry.freezeSubmissionSnapshotInTransaction(tx, actorUserId, {
            sceneKey, definitionVersion,
            target: { projectId: contract.projectId, entityType, entityId },
            expectedRevision: previous?.revision ?? 0, values
          }, submittedAt.toISOString());
        };
        const commercialEntrySnapshot = await freezeEntry(
          contractCommercialEntryDefinition(version).key, contractCommercialEntryDefinition(version).version,
          "contract_version", version.id, contractCommercialEntryValues(version)
        );
        const parties = await tx.contractPartySnapshot.findMany({
          where: { contractVersionId: version.id }, orderBy: [{ displayOrder: "asc" }, { id: "asc" }]
        });
        const partyEntrySnapshots: BusinessEntryFrozenSnapshot[] = [];
        for (const party of parties) {
          const snapshot = this.jsonObject(party.snapshot);
          partyEntrySnapshots.push(await freezeEntry(
            CONTRACT_PARTY_ENTRY_DEFINITION.key, CONTRACT_PARTY_ENTRY_DEFINITION.version,
            "contract_party_snapshot", party.id,
            Object.fromEntries(Object.entries({
              roleName: contractPartyRoleName(party.roleKey), displayOrder: party.displayOrder,
              name: snapshot.name, unifiedSocialCreditCode: snapshot.unifiedSocialCreditCode,
              legalRepresentative: snapshot.legalRepresentative, address: snapshot.address,
              contactName: snapshot.contactName, contactPhone: snapshot.contactPhone
            }).filter(([, value]) => value !== null && value !== undefined && value !== ""))
          ));
        }
        const paymentTerms = await tx.paymentTermsVersion.findFirst({
          where: { contractVersionId: version.id }, orderBy: { versionNo: "desc" }
        });
        const paymentTermsEntrySnapshot = paymentTerms ? await freezeEntry(
          CONTRACT_PAYMENT_TERMS_ENTRY_DEFINITION.key, CONTRACT_PAYMENT_TERMS_ENTRY_DEFINITION.version,
          "payment_terms_version", paymentTerms.id, { originalText: paymentTerms.originalText }
        ) : null;
        const paymentStageEntrySnapshots: BusinessEntryFrozenSnapshot[] = [];
        if (paymentTerms) {
          const stages = await tx.paymentTermsStage.findMany({
            where: { paymentTermsVersionId: paymentTerms.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }]
          });
          for (const stage of stages) {
            paymentStageEntrySnapshots.push(await freezeEntry(
              CONTRACT_PAYMENT_STAGE_ENTRY_DEFINITION.key, CONTRACT_PAYMENT_STAGE_ENTRY_DEFINITION.version,
              "payment_terms_stage", stage.id,
              Object.fromEntries(Object.entries({
                name: stage.name, stageType: stage.stageType, basis: stage.basis,
                ratioBps: stage.ratioBps,
                fixedAmountYuan: stage.fixedAmountCents === null ? null : formatMoneyCentsAsPlainYuan(stage.fixedAmountCents),
                triggerAnchor: stage.triggerAnchor, triggerEvent: stage.triggerEvent,
                dueDays: stage.dueDays, advanceDeductionMode: stage.advanceDeductionMode,
                advanceDeductionRatioBps: stage.advanceDeductionRatioBps,
                advanceDeductionStartRatioBps: stage.advanceDeductionStartRatioBps,
                requiresInvoice: stage.requiresInvoice, allowsEarlyPayment: stage.allowsEarlyPayment,
                allowsInstallments: stage.allowsInstallments,
                retentionBps: stage.retentionBps,
                originalText: stage.originalText
              }).filter(([, value]) => value !== null && value !== undefined && value !== ""))
            ));
          }
        }
        const submitted = await tx.contractVersion.updateMany({
          where: {
            id: version.id,
            status: "draft",
            draftRevision: version.draftRevision
          },
          data: {
            status: "in_approval",
            taxFactStatus: "frozen",
            taxFactsFrozenAt: submittedAt,
            firstSubmittedAt: version.firstSubmittedAt ?? submittedAt,
            ...(companySnapshot ?? {}),
            ...(requiresReadiness
              ? {
                  readinessSnapshot: readinessSnapshot as Prisma.InputJsonValue,
                  templateSnapshot: templateSnapshot as Prisma.InputJsonValue,
                  clauseSnapshot: version.clauseSnapshot as Prisma.InputJsonValue
                }
              : {})
          }
        });
        if (submitted.count !== 1) {
          throw new Error("合同提交审批时数据已变化，请刷新合同后重试");
        }
        const parentGate = await tx.contract.updateMany({
          where: {
            id: contract.id,
            ownerUserId: contract.ownerUserId,
            voidedAt: null
          },
          data: {
            ownerUserId: contract.ownerUserId,
            code: formalCode
          }
        });
        if (parentGate.count !== 1) {
          throw new Error("合同提交审批时数据已变化，请刷新合同后重试");
        }

        const approvalInstance = await tx.approvalInstance.create({
          data: {
            flowType: "contract.approve",
            businessType: "contract_version",
            businessId: version.id,
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: frozenNodes as unknown as Prisma.InputJsonValue,
            applicantUserId: actorUserId
          }
        });

        await this.audit.record(tx, {
          actorUserId,
          action: "contract.approval.submit",
          businessType: "contract_version",
          businessId: version.id,
          metadata: {
            fromStatus: version.status,
            toStatus: "in_approval",
            formalCode,
            draftRevision: version.draftRevision,
            ...(governanceSubmissionSnapshot
              ? { governanceSubmissionSnapshot }
              : {}),
            ...(requiresReadiness
              ? {
                  submissionSnapshot: (templateSnapshot as Prisma.JsonObject)
                    .submissionSnapshot
                }
              : {})
          }
        });

        {
          const responseSnapshot = {
            contractVersionId: version.id,
            approvalInstanceId: approvalInstance.id,
            status: "in_approval",
            formalCode,
            draftRevision: version.draftRevision,
            firstSubmittedAt: (
              version.firstSubmittedAt ?? submittedAt
            ).toISOString(),
            businessEntrySnapshot,
            templateEntrySnapshot,
            billEntrySnapshots,
            commercialEntrySnapshot,
            partyEntrySnapshots,
            paymentTermsEntrySnapshot,
            paymentStageEntrySnapshots
          };
          await tx.contractDraftSubmissionRequest.create({
            data: {
              // Internal key for legacy success only. Legacy requests never
              // enter receipt replay and retain their original status rejection.
              idempotencyKey: submissionRequest?.idempotencyKey ?? randomUUID(),
              contractVersionId: version.id,
              expectedRevision: submissionRequest?.expectedRevision ?? version.draftRevision,
              applicantUserId: actorUserId,
              requestSha256: requestSha256 ?? this.contractDraftSubmissionRequestSha256(version.id, actorUserId, version.draftRevision),
              approvalInstanceId: approvalInstance.id,
              formalCode,
              responseSnapshot: JSON.parse(JSON.stringify(responseSnapshot)) as Prisma.InputJsonValue
            }
          });
          if (submissionRequest) return responseSnapshot;
        }
        return {
          ...version,
          amountCents: String(version.amountCents ?? 0n),
          status: "in_approval",
          readinessSnapshot,
          templateSnapshot,
          formalCode
        };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "P2002"
      ) {
        const target = "meta" in error &&
          error.meta !== null &&
          typeof error.meta === "object" &&
          "target" in error.meta
          ? JSON.stringify(error.meta.target)
          : "";
        if (
          target.includes("ContractDraftSubmissionRequest") ||
          target.includes("idempotencyKey")
        ) {
          throw new ConflictException({
            statusCode: 409,
            code: "IDEMPOTENCY_KEY_REUSED",
            message: "提交幂等键已用于另一份合同审批请求，请重新提交"
          });
        }
        throw new BadRequestException("正式合同编号已存在，请刷新后重新提交或选择其他编号");
      }
      if (isContractDraftSerializationConflict(error)) {
        if (submissionRequest) {
          const conflict = await this.contractSubmissionConflictSnapshot(
            contractVersionId,
            submissionRequest.expectedRevision
          );
          throw new ConflictException({
            statusCode: 409,
            code: "DRAFT_REVISION_CONFLICT",
            message: "合同资料已变化，请刷新后重新提交",
            latestRevision: conflict.latestRevision,
            conflictReason: "serialization_failure",
            canReacquireLease: conflict.canReacquireLease
          });
        }
        throw new BadRequestException("合同审批资料正在被更新，请稍后刷新并重新提交");
      }
      if (error instanceof ContractGovernanceDenial) {
        await this.prisma.$transaction((tx) => this.audit.record(tx, {
          actorUserId,
          action: error.action,
          businessType: "contract_version",
          businessId: contractVersionId,
          metadata: { reason: error.message }
        }));
      }
      throw error;
    }
  }

  private contractDraftSubmissionRequest(rawInput: unknown) {
    if (
      rawInput === null ||
      typeof rawInput !== "object" ||
      !("expectedRevision" in rawInput) ||
      !("idempotencyKey" in rawInput) ||
      typeof rawInput.expectedRevision !== "number" ||
      typeof rawInput.idempotencyKey !== "string"
    ) {
      return null;
    }
    return {
      expectedRevision: rawInput.expectedRevision,
      idempotencyKey: rawInput.idempotencyKey
    };
  }

  private contractDraftSubmissionRequestSha256(
    contractVersionId: string,
    applicantUserId: string,
    expectedRevision: number
  ) {
    return this.sha256(JSON.stringify({
      applicantUserId,
      contractVersionId,
      expectedRevision
    }));
  }

  private sha256(value: string) {
    return createHash("sha256").update(value).digest("hex");
  }

  private async contractSubmissionConflictSnapshot(
    contractVersionId: string,
    fallbackRevision: number
  ) {
    try {
      const [version, lease] = await Promise.all([
        this.prisma.contractVersion.findUnique({
          where: { id: contractVersionId },
          select: { draftRevision: true }
        }),
        this.prisma.contractDraftEditLease.findUnique({
          where: { contractVersionId },
          select: { expiresAt: true }
        })
      ]);
      return {
        latestRevision: version?.draftRevision ?? fallbackRevision,
        canReacquireLease:
          !lease || lease.expiresAt.getTime() <= Date.now()
      };
    } catch {
      return {
        latestRevision: fallbackRevision,
        canReacquireLease: false
      };
    }
  }

  private assertContractSubmissionAmount(
    version: {
      amountCents: bigint;
      pricingNature: string;
      amountLimitType: string;
    }
  ) {
    const requestedAmountCents = dbMoneyToBigInt(version.amountCents, "合同金额");
    if (version.pricingNature === "framework" && version.amountLimitType === "unlimited") {
      return;
    }
    if (requestedAmountCents <= 0n) {
      throw new BadRequestException("合同金额必须大于 0，不能提交零金额或负数合同审批");
    }
  }

  private async finalOwnerContractRisk(
    tx: Prisma.TransactionClient,
    contractId: string
  ): Promise<ContractOwnerRisk> {
    const runtime = tx as unknown as {
      projectOwnerContract?: { findMany?: unknown };
      contract?: { findUnique?: unknown; findMany?: unknown };
      contractVersion?: { findMany?: unknown };
    };
    if (
      typeof runtime.projectOwnerContract?.findMany !== "function" ||
      typeof runtime.contract?.findUnique !== "function" ||
      typeof runtime.contract?.findMany !== "function" ||
      typeof runtime.contractVersion?.findMany !== "function"
    ) {
      throw new InternalServerErrorException(
        "业主主合同风险核对能力不可用，不能完成最终审批"
      );
    }
    const contract = await tx.contract.findUnique({
      where: { id: contractId },
      select: { projectId: true }
    });
    if (!contract) {
      throw new NotFoundException("未找到合同主信息，无法核对业主主合同风险");
    }
    await tx.$queryRaw(Prisma.sql`
      SELECT "id"
      FROM "Project"
      WHERE "id" = ${contract.projectId}
      FOR UPDATE
    `);
    return loadContractOwnerRisk(tx, contract.projectId);
  }

  private async requireSignedLegacyExecutiveRisk(
    tx: Prisma.TransactionClient,
    approvalInstanceId: string,
    nodes: ContractApprovalNode[],
    risk: ContractOwnerRisk
  ): Promise<string> {
    const actions = await tx.approvalActionLog.findMany({
      where: { approvalInstanceId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }]
    });
    let evidence;
    try {
      evidence = finalApprovalEvidence("approval_pending", nodes, actions);
    } catch (error) {
      if (!(error instanceof BadRequestException)) throw error;
      throw legacyExecutiveRiskConflict();
    }
    const executive = evidence.find(action => action.approvedRoleKey === "chairman" || action.approvedRoleKey === "general_manager");
    const leader = nodes.at(-1);
    const role = executive?.approvedRoleKey as "chairman" | "general_manager" | undefined;
    if (!executive || !role || executive.representedUserId !== executive.actorUserId ||
        !leader?.candidateUserIdsByRole?.[role]?.includes(executive.actorUserId)) {
      throw legacyExecutiveRiskConflict();
    }
    const signed = approvalEvidenceMetadata(approvalEvidenceMetadata(executive.metadata).ownerContractRisk);
    if (!Object.entries(contractOwnerRiskToApi(risk)).every(([field, value]) => signed[field] === value) ||
        !this.files || typeof await readLegacyContractSignature(tx, this.files, executive) === "string") {
      throw legacyExecutiveRiskConflict();
    }
    return executive.id;
  }

  private async lockCompanyEntityForSubmission(
    tx: Prisma.TransactionClient,
    version: { draftData: Prisma.JsonValue },
    contract: { companyEntityId: string | null }
  ) {
    const draft = this.jsonObject(version.draftData);
    const selection = this.jsonObject(draft["companyEntitySelection"]);
    const selectedId = typeof selection["id"] === "string" ? selection["id"] : null;
    const selectedVersionNo = typeof selection["versionNo"] === "number" &&
      Number.isInteger(selection["versionNo"])
      ? selection["versionNo"]
      : null;
    if (!selectedId || selectedVersionNo === null || contract.companyEntityId !== selectedId) {
      throw new BadRequestException("我方公司主体选择尚未同步，请回到基本信息重新选择并保存");
    }
    await tx.$queryRaw(Prisma.sql`
      SELECT "id"
      FROM "CompanyEntity"
      WHERE "id" = ${selectedId}
      FOR UPDATE
    `);
    const entity = await tx.companyEntity.findUnique({ where: { id: selectedId } });
    if (!entity) {
      throw new BadRequestException("未找到所选我方公司主体，请回到基本信息重新选择");
    }
    if (!entity.isActive) {
      throw new BadRequestException("所选我方公司主体已停用，请回到基本信息重新选择");
    }
    if (entity.dataStatus !== "complete") {
      throw new BadRequestException("所选我方公司主体资料待补全，请先到我方公司主体页面完善信用代码");
    }
    if (entity.currentVersionNo !== selectedVersionNo) {
      throw new BadRequestException("所选我方公司主体资料已更新，请回到基本信息同步最新版本后重试");
    }
    const entityVersion = await tx.companyEntityVersion.findUnique({
      where: {
        companyEntityId_versionNo: {
          companyEntityId: selectedId,
          versionNo: selectedVersionNo
        }
      }
    });
    if (!entityVersion || !entityVersion.unifiedSocialCreditCode) {
      throw new BadRequestException("我方公司主体版本缺失，请联系合同部核对后重试");
    }
    return {
      companyEntityIdSnapshot: entityVersion.companyEntityId,
      companyEntityVersionId: entityVersion.id,
      companyEntityNameSnapshot: entityVersion.name,
      companyEntityCreditCodeSnapshot: entityVersion.unifiedSocialCreditCode,
      companyEntityRegisteredAddressSnapshot: entityVersion.registeredAddress
    };
  }

  private jsonObject(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown>
      : {};
  }

  private async assertChangeAmountProjection(
    tx: Prisma.TransactionClient,
    version: {
      id: string;
      changeType: string;
      baseVersionId: string | null;
      changeDirection: string | null;
      changeAmountCents: bigint | null;
      amountCents: bigint;
      contractId: string;
      pricingNature: string;
      amountLimitType: string;
      companyEntityIdSnapshot: string | null;
      companyEntityVersionId: string | null;
      companyEntityNameSnapshot: string | null;
      companyEntityCreditCodeSnapshot: string | null;
      companyEntityRegisteredAddressSnapshot: string | null;
      draftData: Prisma.JsonValue;
      clauseSnapshot: Prisma.JsonValue;
      templateSnapshot: Prisma.JsonValue;
    }
  ) {
    if (version.changeType !== "change" && version.changeType !== "supplement") return;
    if (!version.baseVersionId || !version.changeDirection || version.changeAmountCents === null) {
      throw new BadRequestException("合同变更金额声明不完整，不能提交审批");
    }
    const lineage = await tx.$queryRaw<Array<NonNullable<Awaited<ReturnType<typeof tx.contractVersion.findUnique>>>>>(Prisma.sql`
      SELECT * FROM "ContractVersion"
      WHERE "contractId" = ${version.contractId}
      ORDER BY "versionNo" ASC
      FOR UPDATE
    `);
    const base = lineage.find((item) => item.id === version.baseVersionId);
    if (!base) throw new BadRequestException("合同变更直接来源版本不存在，不能提交审批");
    const expected = version.changeDirection === "increase"
      ? base.amountCents + version.changeAmountCents
      : version.changeDirection === "decrease"
        ? base.amountCents - version.changeAmountCents
        : base.amountCents;
    if (version.amountCents !== expected) {
      throw new BadRequestException("合同当前金额与已声明变更金额不一致，请恢复清单或金额后再提交审批");
    }
    const subjectKeys = [
      "companyEntityIdSnapshot",
      "companyEntityVersionId",
      "companyEntityNameSnapshot",
      "companyEntityCreditCodeSnapshot",
      "companyEntityRegisteredAddressSnapshot"
    ] as const;
    for (const key of subjectKeys) {
      if (version[key] !== base[key]) {
        throw new ContractGovernanceDenial(
          "合同变更不能替换我方签约主体，需要变更主体时必须新签合同",
          "contract.change.subject_snapshot.denied"
        );
      }
    }

    const rootResolution = resolveContractVersionRoot(lineage);
    if (!rootResolution.ok) {
      throw new ContractGovernanceDenial(
        rootResolution.reason,
        "contract.change.limit.denied"
      );
    }
    const root = rootResolution.root;
    const historicalPositiveIncreaseCents =
      (root.changeType === "historical_takeover" ? root.cumulativeIncreaseCents : 0n) +
      lineage.reduce((sum, item) =>
        item.baseVersionId !== null && item.id !== version.id &&
        (item.changeType === "change" || item.changeType === "supplement") &&
        (item.status === "effective" || item.status === "superseded") &&
        item.effectiveAt !== null && item.changeDirection === "increase" &&
        (item.changeAmountCents ?? 0n) > 0n
          ? sum + item.changeAmountCents!
          : sum, 0n);
    const originalAmountCents = root.changeType === "historical_takeover"
      ? root.originalBaseAmountCents
      : root.amountCents;
    const limit = evaluateContractIncreaseLimit({
      originalAmountCents,
      historicalPositiveIncreaseCents,
      proposedChangeCents: version.changeDirection === "increase"
        ? version.changeAmountCents
        : -version.changeAmountCents,
      unlimitedFramework: version.pricingNature === "framework" &&
        version.amountLimitType === "unlimited"
    });
    if (!limit.allowed) {
      throw new ContractGovernanceDenial(
        limit.reason ?? "合同变更暂不能提交",
        "contract.change.limit.denied"
      );
    }
    const template = version.templateSnapshot as unknown as {
      fieldSchema: Array<{ key: string; label: string; type: "text" }>;
      clauseSchema: Array<{
        key: string;
        title: string;
        numberingMode: "automatic";
        content: unknown;
      }>;
      supplementChangePolicy?: {
        version: 1;
        editableFieldKeys: string[];
        editableClauseKeys: string[];
        coreClauseKeys: string[];
      };
    };
    if (!Array.isArray(template.fieldSchema) || !Array.isArray(template.clauseSchema)) {
      throw new BadRequestException("合同变更模板快照异常，不能提交审批");
    }
    assertContractChangeContentAllowed({
      baseDraftData: base.draftData,
      candidateDraftData: version.draftData,
      baseClauses: base.clauseSnapshot,
      candidateClauses: version.clauseSnapshot,
      template
    });
  }

  async reviewApproval(
    contractVersionId: string,
    actorUserId: string,
    input: ReviewContractApprovalDto
  ) {
    if (
      !["approve", "reject", "reject_previous", "return_to_previous", "return_to_applicant"].includes(
        input.decision
      )
    ) {
      throw new BadRequestException("不支持的合同审批处理方式，请刷新页面后重试");
    }
    requireApprovalCommentForReturn(input.decision, input.comment);
    const expectedContractUpdatedAt = new Date(input.expectedContractUpdatedAt);
    const expectedApprovalUpdatedAt = new Date(input.expectedApprovalUpdatedAt);
    const expectedApprovalInstanceId = input.expectedApprovalInstanceId?.trim();
    if (Number.isNaN(expectedContractUpdatedAt.getTime())) {
      throw new BadRequestException("预期合同版本格式不正确");
    }
    if (Number.isNaN(expectedApprovalUpdatedAt.getTime())) {
      throw new BadRequestException("预期审批版本格式不正确");
    }
    if (!expectedApprovalInstanceId) {
      throw new BadRequestException("预期审批实例不能空白");
    }
    if (!Number.isInteger(input.expectedNodeIndex) || input.expectedNodeIndex < 0) {
      throw new BadRequestException("预期审批节点格式不正确");
    }

    let completedInstanceId: string | undefined;
    const result = await this.prisma.$transaction(async (tx) => {
      await lockApprovalReviewRow(tx, Prisma.sql`
        SELECT "id" FROM "ContractVersion" WHERE "id" = ${contractVersionId} FOR UPDATE
      `);
      const version = await tx.contractVersion.findUnique({
        where: { id: contractVersionId }
      });

      if (!version) {
        throw new NotFoundException("未找到合同版本，请刷新合同台账后重试");
      }

      await lockApprovalReviewRow(tx, Prisma.sql`
        SELECT "id" FROM "ApprovalInstance"
        WHERE "businessType" = 'contract_version'
          AND "businessId" = ${version.id}
          AND "flowType" = 'contract.approve'
          AND (
            "id" = ${expectedApprovalInstanceId}
            OR "status" = 'in_progress'
          )
        ORDER BY "id"
        FOR UPDATE
      `);

      const expectedApprovalWhere = {
        id: expectedApprovalInstanceId,
        businessType: "contract_version",
        businessId: version.id,
        flowType: "contract.approve"
      } as const;
      const activeApprovalWhere = {
        businessType: "contract_version",
        businessId: version.id,
        flowType: "contract.approve",
        status: "in_progress"
      } as const;
      const expectedInstance = await tx.approvalInstance.findFirst({
        where: expectedApprovalWhere
      });
      const approvalClient = tx.approvalInstance as typeof tx.approvalInstance & {
        findMany?: typeof tx.approvalInstance.findMany;
      };
      const activeInstances = approvalClient.findMany
        ? await approvalClient.findMany({
            where: activeApprovalWhere,
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: 2
          })
        : [await tx.approvalInstance.findFirst({ where: activeApprovalWhere })].filter(
            (item): item is NonNullable<typeof item> => item !== null
          );

      const nodes = Array.isArray(expectedInstance?.frozenNodes)
        ? expectedInstance.frozenNodes as unknown as ContractApprovalNode[]
        : [];
      const legacyParallel = version.numericProtocolVersion === 1 && isLegacyContractParallelRound(expectedInstance?.frozenNodes);
      const currentNode = nodes[input.expectedNodeIndex];

      if (!expectedInstance || !currentNode) {
        throw new ForbiddenException("当前账号无权处理该合同审批节点");
      }

      const actorRoles = await this.loadActorRoleKeys(tx, actorUserId, version.contractId);
      const actorRoleKeys = actorRoles.roleKeys;
      if (legacyParallel && actorRoles.roleScopes.globalRoleKeys.includes("super_admin")) {
        throw new ForbiddenException("当前账号无权处理该合同审批节点");
      }
      const delegateAssignmentVerification = await loadFrozenDelegateAssignmentVerification(
        tx,
        expectedInstance.frozenNodes,
        { resourceType: "contract_version", resourceId: version.id }
      );
      let activeDelegatorsCache:
        | Array<{ userId: string; roleKeys: RoleKey[]; roleScopes: typeof actorRoles.roleScopes }>
        | undefined;
      const resolveIdentityForNode = async (targetNode: ContractApprovalNode) => {
        let resolved = resolveApprovalReviewIdentity({
          node: targetNode,
          actorUserId,
          actorRoleKeys,
          actorRoleScopes: actorRoles.roleScopes,
          legacyContractRoute: true,
          delegateAssignmentVerification
        });
        if (!resolved && !legacyParallel) {
          if (!activeDelegatorsCache) {
            const delegatorIds = this.delegations
              ? await this.delegations.activeDelegatorIds(tx, actorUserId)
              : await activeApprovalDelegatorIds(tx, actorUserId);
            activeDelegatorsCache = await Promise.all(
              delegatorIds.map(async (userId) => {
                const delegatorRoles = await this.loadActorRoleKeys(tx, userId, version.contractId);
                return {
                  userId,
                  roleKeys: delegatorRoles.roleKeys,
                  roleScopes: delegatorRoles.roleScopes
                };
              })
            );
          }
          resolved = resolveApprovalReviewIdentity({
            node: targetNode,
            actorUserId,
            actorRoleKeys,
            actorRoleScopes: actorRoles.roleScopes,
            activeDelegators: activeDelegatorsCache,
            legacyContractRoute: true,
            delegateAssignmentVerification
          });
        }
        return resolved;
      };

      const identityIgnoringApproved = await resolveIdentityForNode({
        ...currentNode,
        approvedRoleKeys: []
      });
      if (
        !identityIgnoringApproved ||
        (legacyParallel &&
          (identityIgnoringApproved.viaAssignment ||
            identityIgnoringApproved.representedUserId !== actorUserId))
      ) {
        throw new ForbiddenException("当前账号无权处理该合同审批节点");
      }

      const activeInstance = activeInstances.length === 1
        ? activeInstances[0]
        : null;
      if (
        !(version.updatedAt instanceof Date) ||
        version.updatedAt.getTime() !== expectedContractUpdatedAt.getTime() ||
        version.status !== "in_approval" ||
        !activeInstance ||
        activeInstance.id !== expectedInstance.id ||
        activeInstance.id !== expectedApprovalInstanceId ||
        (!legacyParallel && activeInstance.currentNodeIndex !== input.expectedNodeIndex) ||
        !(activeInstance.updatedAt instanceof Date) ||
        activeInstance.updatedAt.getTime() !== expectedApprovalUpdatedAt.getTime() ||
        (legacyParallel && Boolean(currentNode.approvedRoleKeys?.length))
      ) {
        throw contractApprovalReviewConflict();
      }

      const identity =
        input.decision === "approve" || legacyParallel
          ? await resolveIdentityForNode(currentNode)
          : identityIgnoringApproved;
      if (
        !identity ||
        (legacyParallel &&
          (identity.viaAssignment || identity.representedUserId !== actorUserId))
      ) {
        throw contractApprovalReviewConflict();
      }
      const approvedRoleKey = identity.approvedRoleKey;
      const instance = expectedInstance;

      const selfReview = await confirmApprovalSelfReview({
        applicantUserId: expectedInstance.applicantUserId,
        originatorUserIds: legacyParallel || expectedInstance.applicantUserId !== actorUserId
          ? await resolveContractOriginators(tx, version.id, expectedInstance.frozenNodes)
          : [],
        actorUserId,
        actorRoleKeys: identity.representedUserId === actorUserId &&
          !identity.viaAssignment
          ? Array.from(new Set([...actorRoleKeys, approvedRoleKey]))
          : actorRoleKeys,
        approvedRoleKey,
        representedUserId: identity.representedUserId,
        viaAssignment: identity.viaAssignment,
        allowContractDirectorSelfReview: true,
        selfReviewReason: input.selfReviewReason,
        confirmationPassword: input.confirmationPassword,
        confirmPassword: this.auth
          ? (password) => this.auth!.confirmPassword(actorUserId, password)
          : undefined
      });

      if (legacyParallel && (input.decision === "reject_previous" || input.decision === "return_to_previous")) {
        throw new BadRequestException("并联审批没有上一节点，请填写意见并退回经办人");
      }

      const auditCoordinates = {
        expectedContractUpdatedAt: expectedContractUpdatedAt.toISOString(),
        expectedApprovalInstanceId,
        expectedNodeIndex: input.expectedNodeIndex,
        expectedApprovalUpdatedAt: expectedApprovalUpdatedAt.toISOString()
      };
      const signature = await snapshotApprovalSignature(tx, actorUserId, {
        required: input.decision === "approve"
      });

      if (input.decision === "reject_previous" || input.decision === "return_to_previous") {
        if (instance.currentNodeIndex === 0) {
          throw new BadRequestException("当前已是第一个审批节点，不能退回上一节点");
        }

        const previousNodeIndex = instance.currentNodeIndex - 1;
        const nextNodes = nodes.map((node, index) =>
          index === previousNodeIndex || index === instance.currentNodeIndex
            ? { ...node, approvedRoleKeys: [] }
            : node
        );
        const updated = await tx.contractVersion.update({
          where: { id: version.id },
          data: { status: "in_approval" }
        });

        await tx.approvalInstance.update({
          where: { id: instance.id },
          data: {
            currentNodeIndex: previousNodeIndex,
            frozenNodes: nextNodes as unknown as Prisma.InputJsonValue,
            status: "in_progress"
          }
        });

        await tx.approvalActionLog.create({
          data: {
            approvalInstanceId: instance.id,
            action: "reject_previous",
            actorUserId,
            comment: input.comment?.trim() || undefined,
            approvedRoleKey,
            representedUserId: identity.representedUserId,
            ...(selfReview.isSelfReview ? { metadata: selfReview.metadata } : {})
          }
        });

        await this.audit.record(tx, {
          actorUserId,
          action: "contract.approval.reject_previous",
          businessType: "contract_version",
          businessId: version.id,
          metadata: {
            fromStatus: version.status,
            toStatus: "in_approval",
            fromNodeName: currentNode.name,
            toNodeName: nextNodes[previousNodeIndex].name,
            approvedRoleKey,
            representedUserId: identity.representedUserId,
            ...auditCoordinates,
            ...selfReview.metadata
          }
        });

        return updated;
      }

      if (input.decision === "return_to_applicant" || (legacyParallel && input.decision === "reject")) {
        const updated = await tx.contractVersion.update({
          where: { id: version.id },
          data: {
            status: "draft",
            taxFactStatus: "draft",
            taxFactsFrozenAt: null
          }
        });

        await tx.approvalInstance.update({
          where: { id: instance.id },
          data: { status: "returned_to_applicant" }
        });

        await tx.approvalActionLog.create({
          data: {
            approvalInstanceId: instance.id,
            action: "return_to_applicant",
            actorUserId,
            comment: input.comment?.trim() || undefined,
            approvedRoleKey,
            representedUserId: identity.representedUserId,
            ...(selfReview.isSelfReview ? { metadata: selfReview.metadata } : {})
          }
        });

        await this.audit.record(tx, {
          actorUserId,
          action: "contract.approval.return_to_applicant",
          businessType: "contract_version",
          businessId: version.id,
          metadata: {
            fromStatus: version.status,
            toStatus: "draft",
            nodeName: currentNode.name,
            approvedRoleKey,
            representedUserId: identity.representedUserId,
            ...auditCoordinates,
            ...selfReview.metadata
          }
        });

        return updated;
      }

      const parallelNodes = legacyParallel && input.decision === "approve"
        ? nodes.map((node, index) => index === input.expectedNodeIndex ? { ...node, approvedRoleKeys: [approvedRoleKey] } : node)
        : null;
      const pending = parallelNodes ? activeApprovalNodeIndexes(parallelNodes, instance.currentNodeIndex) : null;
      const isFinalApproval = input.decision === "approve" &&
        (pending ? pending.length === 0 : instance.currentNodeIndex === nodes.length - 1);
      const executiveReview = legacyParallel && (approvedRoleKey === "chairman" || approvedRoleKey === "general_manager");
      const useSignedExecutiveRisk = legacyParallel && isFinalApproval && !executiveReview;
      const confirmOwnerRisk = executiveReview || (isFinalApproval && !useSignedExecutiveRisk);
      const ownerContractRisk = confirmOwnerRisk || useSignedExecutiveRisk
        ? await this.finalOwnerContractRisk(tx, version.contractId)
        : null;
      const ownerContractRiskSnapshot = ownerContractRisk
        ? contractOwnerRiskReviewSnapshot(ownerContractRisk)
        : null;
      if (
        confirmOwnerRisk && ownerContractRisk &&
        (ownerContractRisk.status === "missing_owner_contract" ||
          ownerContractRisk.status === "exceeds_owner_contract") &&
        input.ownerContractRiskConfirmed !== true
      ) {
        const message = ownerContractRisk.status === "missing_owner_contract"
          ? "项目尚未登记生效业主主合同，董事长或总经理必须显式确认风险"
          : `我方对下合同累计金额超过业主主合同有效金额 ${formatMoneyCentsAsYuan(
              ownerContractRisk.excessAmountCents
            )} 元，董事长或总经理必须显式确认风险`;
        throw new BadRequestException({
          message,
          ownerContractRisk: contractOwnerRiskToApi(ownerContractRisk)
        });
      }
      if (
        confirmOwnerRisk &&
        input.ownerContractRiskConfirmed === true &&
        (
          !input.expectedOwnerContractRisk ||
          !contractOwnerRiskSnapshotMatches(
            input.expectedOwnerContractRisk,
            ownerContractRiskSnapshot!
          )
        )
      ) {
        throw contractOwnerRiskSnapshotConflict();
      }
      const ownerContractRiskMetadata = confirmOwnerRisk && ownerContractRisk
        ? { ownerContractRisk: contractOwnerRiskToApi(ownerContractRisk) }
        : {};
      const priorExecutiveRiskActionId = useSignedExecutiveRisk && ownerContractRisk
        ? await this.requireSignedLegacyExecutiveRisk(tx, instance.id, nodes, ownerContractRisk)
        : null;
      const nextStatus = input.decision === "approve"
        ? isFinalApproval ? "approved_pending_seal" : "in_approval"
        : "approval_rejected";
      const endedAt = nextStatus === "approval_rejected" ? new Date() : null;
      const [scopedReview] = !legacyParallel && actorRoles.projectId === "legacy-project-business-scope" && version.numericProtocolVersion === 1 &&
        input.decision === "approve" && !isFinalApproval && instance.currentNodeIndex === 0 && approvedRoleKey === "project_manager" && identity.representedUserId === actorUserId && !identity.viaAssignment
        ? await tx.$queryRaw<Array<{ enabled: boolean }>>`
            SELECT current_user=session_user AND current_user='project_business_scope_runtime'
              AND EXISTS (SELECT FROM public."Contract" WHERE id=${version.contractId}
                AND "projectId"='legacy-project-business-scope' AND "contractTypeKey"='generic_contract')
              AND COALESCE(pg_catalog.has_function_privilege(current_user,
                pg_catalog.to_regprocedure('public.jg_touch_project_scope_legacy_review_v1(text,text,text,timestamptz)'),
                'EXECUTE'), false) AS enabled
          `
        : [];
      const scopedUpdatedAt = scopedReview?.enabled ? new Date() : null;
      const updated = scopedUpdatedAt ? version : await tx.contractVersion.update({
        where: { id: version.id },
        data:
          nextStatus === "approval_rejected"
            ? {
                status: nextStatus,
                taxFactStatus: "draft",
                taxFactsFrozenAt: null,
                endedAt
              }
            : { status: nextStatus }
      });

      await tx.approvalInstance.update({
        where: { id: instance.id },
        data: {
          currentNodeIndex: pending ? pending[0] ?? nodes.length
            : input.decision === "approve" ? instance.currentNodeIndex + 1 : instance.currentNodeIndex,
          ...(parallelNodes ? { frozenNodes: parallelNodes as unknown as Prisma.InputJsonValue } : {}),
          status: input.decision === "approve"
            ? isFinalApproval ? "approved" : "in_progress"
            : "rejected"
        }
      });

      await tx.approvalActionLog.create({
        data: await withApprovalIdentity(tx, {
          approvalInstanceId: instance.id,
          action: input.decision === "approve" ? "approve" : "reject",
          actorUserId,
          comment: input.comment?.trim() || undefined,
          approvedRoleKey,
          representedUserId: identity.representedUserId,
          ...(input.decision === "approve"
            ? {
                signatureFileIdSnapshot: signature.fileId,
                signatureSha256Snapshot: signature.sha256,
                signatureVersionIdSnapshot: signature.versionId
              }
            : {}),
          ...(
            selfReview.isSelfReview || Object.keys(ownerContractRiskMetadata).length
              ? {
                  metadata: {
                    ...(selfReview.isSelfReview ? selfReview.metadata : {}),
                    ...ownerContractRiskMetadata
                  }
                }
              : {}
          )
        }, signature)
      });

      if (isFinalApproval) {
        if (version.contractGovernanceVersion === 1) {
          if (!this.seals) {
            throw new Error("合同用章任务服务暂不可用，请稍后重试或联系管理员");
          }
          await this.seals.ensurePendingTask(
            tx,
            updated,
            instance.id,
            instance.applicantUserId,
            actorUserId
          );
        }
        completedInstanceId = instance.id;
      }

      await this.audit.record(tx, {
        actorUserId,
        action:
          input.decision === "approve" ? "contract.approval.approve" : "contract.approval.reject",
        businessType: "contract_version",
        businessId: version.id,
        metadata: {
          fromStatus: version.status,
          toStatus: nextStatus,
          nodeName: currentNode.name,
          approvedRoleKey,
          representedUserId: identity.representedUserId,
          ...auditCoordinates,
          ...selfReview.metadata,
          ...ownerContractRiskMetadata,
          ...(priorExecutiveRiskActionId ? { ownerContractRiskApprovalActionId: priorExecutiveRiskActionId } : {})
        }
      });

      if (scopedUpdatedAt) {
        // The nonfinal status is unchanged. Keep the original round/action/audit sequence
        // and attach the owner-checked version timestamp once those facts exist in this transaction.
        const [touched] = await tx.$queryRaw<Array<{ updated: boolean }>>`
          SELECT public.jg_touch_project_scope_legacy_review_v1(
            ${version.id}, ${instance.id}, ${actorUserId}, ${scopedUpdatedAt}::timestamptz
          ) AS updated
        `;
        if (!touched?.updated) throw contractApprovalReviewConflict();
        return tx.contractVersion.findUniqueOrThrow({ where: { id: version.id } });
      }
      return updated;
    });

    if (completedInstanceId) {
      try {
        await this.approvalForms?.generateForInstance(completedInstanceId, actorUserId);
      } catch (error) {
        await this.audit.record(this.prisma, {
          actorUserId,
          action: "contract.approval_form.generate_failed",
          businessType: "contract_version",
          businessId: contractVersionId,
          metadata: {
            approvalInstanceId: completedInstanceId,
            errorType: error instanceof Error ? error.name : "UnknownError",
            retryAvailable: true
          }
        });
      }
    }

    return result;
  }

  private approvalNodesForVersion(version: {
    changeType: string;
    amountLimitType: string;
    changeAmountCents: bigint | null;
    originalBaseAmountCents: bigint | null;
    cumulativeIncreaseCents: bigint;
    cumulativeDecreaseCents: bigint;
  }): ContractApprovalNode[] {
    if (version.changeType === "original") return CONTRACT_APPROVAL_NODES.map((node) => ({ ...node }));
    if (version.changeType === "change") {
      return ENHANCED_CONTRACT_CHANGE_APPROVAL_NODES.map((node) => ({ ...node }));
    }
    return CONTRACT_APPROVAL_NODES.map((node) => ({ ...node }));
  }

  private async approvalNodesForSubmission(
    tx: Prisma.TransactionClient,
    version: Parameters<ContractService["approvalNodesForVersion"]>[0],
    contract: {
      id: string;
      projectId: string;
      contractTypeKey: string | null;
      ownerUserId: string | null;
    },
    actorUserId: string
  ): Promise<ContractApprovalNode[] | FrozenNewContractApprovalNode[]> {
    if (version.changeType === "change") {
      if (!this.approvalRoutes) {
        throw new Error("合同变更审批路线服务暂不可用，请稍后重试或联系管理员");
      }
      return this.approvalRoutes.freezeContractChangeRoute(
        tx,
        {
          id: contract.id,
          projectId: contract.projectId,
          contractTypeKey: contract.contractTypeKey
        },
        actorUserId
      );
    }
    if (!contract.ownerUserId) return this.approvalNodesForVersion(version);
    if (version.changeType !== "original") return this.approvalNodesForVersion(version);
    if (!this.approvalRoutes) {
      throw new Error("新合同审批路线服务暂不可用，请稍后重试或联系管理员");
    }
    return this.approvalRoutes.freezeNewContractRoute(
      tx,
      {
        id: contract.id,
        projectId: contract.projectId,
        contractTypeKey: contract.contractTypeKey
      },
      actorUserId
    );
  }

  // 申请人撤回进行中的合同审批：版本退回 draft 以便修改后重新提交（同一版本，不新建版本）。
  async withdrawApproval(
    contractVersionId: string,
    actorUserId: string,
    input: WithdrawContractApprovalDto
  ) {
    const expectedContractUpdatedAt = new Date(input.expectedContractUpdatedAt);
    const expectedApprovalUpdatedAt = new Date(input.expectedApprovalUpdatedAt);
    const expectedApprovalInstanceId = input.expectedApprovalInstanceId?.trim();
    if (Number.isNaN(expectedContractUpdatedAt.getTime())) {
      throw new BadRequestException("预期合同版本格式不正确");
    }
    if (Number.isNaN(expectedApprovalUpdatedAt.getTime())) {
      throw new BadRequestException("预期审批版本格式不正确");
    }
    if (!expectedApprovalInstanceId) {
      throw new BadRequestException("预期审批实例不能空白");
    }
    if (!Number.isInteger(input.expectedNodeIndex) || input.expectedNodeIndex < 0) {
      throw new BadRequestException("预期审批节点格式不正确");
    }

    // 先用客户端冻结的审批实例核实申请人与目标绑定，避免非申请人探测合同版本是否存在。
    // 该查询不加锁；通过后事务内仍按 ContractVersion -> ApprovalInstance 的固定顺序加锁并复核。
    const withdrawalIdentity = await this.prisma.approvalInstance.findFirst({
      where: {
        id: expectedApprovalInstanceId,
        applicantUserId: actorUserId,
        businessType: "contract_version",
        businessId: contractVersionId,
        flowType: "contract.approve"
      },
      select: { id: true }
    });
    if (!withdrawalIdentity) {
      throw new ForbiddenException("只有合同审批申请人可以撤回审批");
    }

    return this.prisma.$transaction(async (tx) => {
      await lockApprovalReviewRow(tx, Prisma.sql`
        SELECT "id" FROM "ContractVersion"
        WHERE "id" = ${contractVersionId}
        FOR UPDATE
      `);
      const version = await tx.contractVersion.findUnique({
        where: { id: contractVersionId }
      });

      if (!version) {
        throw new NotFoundException("未找到要撤回的合同审批任务，请刷新审批中心后重试");
      }

      await lockApprovalReviewRow(tx, Prisma.sql`
        SELECT "id" FROM "ApprovalInstance"
        WHERE "businessType" = 'contract_version'
          AND "businessId" = ${version.id}
          AND "flowType" = 'contract.approve'
          AND (
            "id" = ${expectedApprovalInstanceId}
            OR "status" = 'in_progress'
          )
        ORDER BY "id"
        FOR UPDATE
      `);

      const expectedInstance = await tx.approvalInstance.findFirst({
        where: {
          id: expectedApprovalInstanceId,
          applicantUserId: actorUserId,
          businessType: "contract_version",
          businessId: version.id,
          flowType: "contract.approve"
        }
      });

      if (!expectedInstance || expectedInstance.applicantUserId !== actorUserId) {
        throw new ForbiddenException("只有合同审批申请人可以撤回审批");
      }

      const activeInstances = await tx.approvalInstance.findMany({
        where: {
          businessType: "contract_version",
          businessId: version.id,
          flowType: "contract.approve",
          status: "in_progress"
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 2
      });
      const instance = activeInstances.length === 1 ? activeInstances[0] : null;
      if (
        !(version.updatedAt instanceof Date) ||
        version.updatedAt.getTime() !== expectedContractUpdatedAt.getTime() ||
        version.status !== "in_approval" ||
        !instance ||
        instance.id !== expectedInstance.id ||
        instance.id !== expectedApprovalInstanceId ||
        instance.applicantUserId !== actorUserId ||
        instance.currentNodeIndex !== input.expectedNodeIndex ||
        !(instance.updatedAt instanceof Date) ||
        instance.updatedAt.getTime() !== expectedApprovalUpdatedAt.getTime()
      ) {
        throw contractApprovalWithdrawalConflict();
      }

      await assertCanWithdrawApprovalInstanceBeforeFirstApproval(tx, instance);

      const auditCoordinates = {
        expectedContractUpdatedAt: expectedContractUpdatedAt.toISOString(),
        expectedApprovalInstanceId,
        expectedNodeIndex: input.expectedNodeIndex,
        expectedApprovalUpdatedAt: expectedApprovalUpdatedAt.toISOString()
      };

      const updated = await tx.contractVersion.update({
        where: { id: version.id },
        data: {
          status: "draft",
          taxFactStatus: "draft",
          taxFactsFrozenAt: null
        }
      });

      await tx.approvalInstance.update({
        where: { id: instance.id },
        data: { status: "withdrawn" }
      });
      if (version.numericProtocolVersion === 2 &&
          contractRoundSubmissionSnapshot(instance.frozenNodes)?.contractVersionId === version.id) {
        await clearApprovalRoundSignatureSnapshots(tx, instance.id);
      }

      const trimmedReason = input.reason?.trim() || undefined;
      await tx.approvalActionLog.create({
        data: {
          approvalInstanceId: instance.id,
          action: "withdraw",
          actorUserId,
          ...(trimmedReason ? { comment: trimmedReason } : {})
        }
      });

      await this.audit.record(tx, {
        actorUserId,
        action: "contract.approval.withdraw",
        businessType: "contract_version",
        businessId: version.id,
        metadata: {
          fromStatus: version.status,
          toStatus: "draft",
          applicantUserId: instance.applicantUserId,
          ...auditCoordinates
        }
      });

      return updated;
    });
  }

  // 超时催办：申请人督促当前冻结节点（董事长/总经理）处理；是否超时/重复节流由 shared-domain 判定。
  async remindApproval(
    contractVersionId: string,
    actorUserId: string,
    now: Date = new Date()
  ) {
    return this.prisma.$transaction(async (tx) => {
      const version = await tx.contractVersion.findUnique({
        where: { id: contractVersionId }
      });

      if (!version) {
        throw new NotFoundException("未找到要催办的合同审批任务，请刷新审批中心后重试");
      }

      if (version.status !== "in_approval") {
        throw new ConflictException("当前合同不在审批中，不能发起催办");
      }

      const instance = await tx.approvalInstance.findFirst({
        where: {
          businessType: "contract_version",
          businessId: version.id,
          flowType: "contract.approve",
          status: "in_progress"
        }
      });

      if (!instance) {
        throw new ConflictException("未找到进行中的合同审批流程，请刷新审批中心后重试");
      }

      if (instance.applicantUserId !== actorUserId) {
        throw new ForbiddenException("只有合同审批申请人可以发起催办");
      }

      const lastRemind = await tx.approvalActionLog.findFirst({
        where: { approvalInstanceId: instance.id, action: "remind" },
        orderBy: { createdAt: "desc" }
      });

      // 催办不改写实例（不影响 updatedAt），仅记动作日志；超时与重复节流见 shared-domain。
      if (
        !canRemindApproval({
          status: instance.status,
          lastActivityAt: instance.updatedAt,
          lastRemindedAt: lastRemind?.createdAt ?? null,
          now
        })
      ) {
        throw new ConflictException("当前合同审批还未达到催办时间，请稍后再试");
      }

      const nodes = instance.frozenNodes as unknown as typeof CONTRACT_APPROVAL_NODES;
      const currentNode = nodes[instance.currentNodeIndex];

      const log = await tx.approvalActionLog.create({
        data: {
          approvalInstanceId: instance.id,
          action: "remind",
          actorUserId
        }
      });

      await this.audit.record(tx, {
        actorUserId,
        action: "contract.approval.remind",
        businessType: "contract_version",
        businessId: version.id,
        metadata: {
          approvalInstanceId: instance.id,
          currentNodeIndex: instance.currentNodeIndex,
          nodeName: currentNode?.name,
          overdueHours: Math.floor(approvalElapsedHours(instance.updatedAt, now))
        }
      });

      return log;
    });
  }

  transferApproval(
    contractVersionId: string,
    actorUserId: string,
    input: AssignContractApprovalDto
  ) {
    return this.assignApproval("transfer", contractVersionId, actorUserId, input);
  }

  delegateApproval(
    contractVersionId: string,
    actorUserId: string,
    input: AssignContractApprovalDto
  ) {
    return this.assignApproval("delegate", contractVersionId, actorUserId, input);
  }

  async approveSeal(contractVersionId: string, actorUserId: string) {
    const governed = await this.prisma.contractVersion?.findUnique({
      where: { id: contractVersionId },
      select: { contractGovernanceVersion: true, numericProtocolVersion: true }
    });
    if (governed?.numericProtocolVersion === 2) {
      throw new ConflictException("新版合同请使用当前轮次的盖章确认入口");
    }
    if (governed?.contractGovernanceVersion === 1) {
      throw new ConflictException("受治理合同请使用用章确认入口");
    }
    return this.updateVersionStatus({
      contractVersionId,
      expectedStatus: "approved_pending_seal",
      nextStatus: "seal_approved_pending_archive",
      actorUserId,
      action: "contract.seal.approve"
    });
  }

  async confirmArchiveFile(
    contractVersionId: string,
    actorUserId: string,
    input: ConfirmContractArchiveDto
  ) {
    const governed = await this.prisma.contractVersion?.findUnique({
      where: { id: contractVersionId },
      select: { contractGovernanceVersion: true, status: true }
    });
    if (governed?.contractGovernanceVersion === 1) {
      throw new BadRequestException("新合同请在双方最终版中确认归档，不能使用旧归档入口");
    }
    if (!input.confirmationPassword?.trim()) {
      throw new BadRequestException("确认合同归档需要当前登录密码");
    }

    if (!this.auth) {
      throw new ConflictException("当前密码校验服务暂不可用，请稍后重试或联系管理员");
    }
    if (governed === null) {
      throw new BadRequestException("未找到合同版本，请刷新合同台账后重试");
    }
    if (governed && typeof governed.status === "string" && governed.status !== "pending_archive_confirm") {
      throw new ConflictException("当前合同版本尚不能确认归档，请先完成用印并上传已签署合同归档文件");
    }
    if (governed && typeof (this.prisma as unknown as { contractArchiveFile?: { findFirst?: unknown } })?.contractArchiveFile?.findFirst === "function") {
      const archiveFile = await this.prisma.contractArchiveFile.findFirst({
        where: { id: input.archiveFileId, contractVersionId }
      });
      if (archiveFile === null) {
        throw new BadRequestException("未找到待确认的合同归档文件，请刷新后重试");
      }
      if (archiveFile) {
        if (typeof archiveFile.status === "string" && archiveFile.status !== "pending_confirm") {
          throw new ConflictException("该合同归档文件已处理，不能重复确认");
        }
        if (archiveFile.uploadedByUserId === actorUserId) {
          throw new ForbiddenException("归档文件上传人不能自行确认归档，请由合同部主管确认");
        }
      }
    }

    await this.auth.confirmPassword(actorUserId, input.confirmationPassword);

    return translateProjectOperatingSerializationConflict(
      this.prisma.$transaction(async (tx) => {
      const target = await tx.contractVersion.findUnique({
        where: { id: contractVersionId }
      });
      if (!target) {
        throw new BadRequestException("未找到合同版本，请刷新合同台账后重试");
      }
      if (typeof (tx as { $queryRaw?: unknown }).$queryRaw === "function") {
        await tx.$queryRaw(Prisma.sql`
          SELECT "id" FROM "Contract" WHERE "id" = ${target.contractId} FOR UPDATE
        `);
      }
      const version = await tx.contractVersion.findUnique({ where: { id: contractVersionId } });
      if (!version) throw new BadRequestException("未找到合同版本，请刷新合同台账后重试");
      if (isExternalOrDirectSignedContract({ signingSubjectType: version.signingSubjectType, draftData: version.draftData })) {
        const archiveContract = await tx.contract.findUnique({
          where: { id: version.contractId },
          select: { projectId: true }
        });
        if (archiveContract) {
          await assertContractAllowedForProjectMode(tx, archiveContract.projectId, {
            signingSubjectType: version.signingSubjectType,
            draftData: version.draftData
          });
        }
      }

      if (version.status !== "pending_archive_confirm") {
        throw new ConflictException("当前合同版本尚不能确认归档，请先完成用印并上传已签署合同归档文件");
      }

      const archiveFile = await tx.contractArchiveFile.findFirst({
        where: {
          id: input.archiveFileId,
          contractVersionId: version.id
        }
      });

      if (!archiveFile) {
        throw new BadRequestException("未找到待确认的合同归档文件，请刷新后重试");
      }

      if (archiveFile.status !== "pending_confirm") {
        throw new ConflictException("该合同归档文件已处理，不能重复确认");
      }

      if (archiveFile.uploadedByUserId === actorUserId) {
        throw new ForbiddenException("归档文件上传人不能自行确认归档，请由合同部主管确认");
      }

      await this.assertStructuredSettlementPaymentStage(
        tx,
        version.id,
        version.contractId
      );

      const confirmedAt = new Date();
      await tx.contractArchiveFile.update({
        where: { id: archiveFile.id },
        data: {
          confirmedByUserId: actorUserId,
          confirmedAt,
          status: "confirmed"
        }
      });

      const { effectiveVersion, supersededVersionId } = await this.activation.activate(tx, {
        contractVersionId: version.id,
        actorUserId,
        effectiveAt: confirmedAt
      });

      await this.audit.record(tx, {
        actorUserId,
        action: "contract.archive.confirm",
        businessType: "contract_version",
        businessId: version.id,
        metadata: {
          archiveFileId: archiveFile.id,
          ...(supersededVersionId ? { supersedesVersionId: supersededVersionId } : {})
        }
      });

        return effectiveVersion;
      }),
      "合同归档生效遇到参与公司并发变化，请刷新后重试"
    );
  }

  private async assertStructuredSettlementPaymentStage(
    tx: Prisma.TransactionClient,
    contractVersionId: string,
    contractId: string
  ) {
    const [contract, version] = await Promise.all([
      tx.contract.findUnique({
        where: { id: contractId },
        select: { contractTypeKey: true }
      }),
      typeof tx.contractVersion?.findUnique === "function"
        ? tx.contractVersion.findUnique({
            where: { id: contractVersionId },
            select: { settlementMode: true }
          })
        : Promise.resolve(null)
    ]);
    const contractTypeKey = contract?.contractTypeKey?.trim() ?? "";
    const isDirectContract =
      isDirectPaymentContract(contractTypeKey, version?.settlementMode) ||
      (contractTypeKey === "generic_contract" &&
        version?.settlementMode !== "settlement_required");
    if (
      !isDirectContract &&
      !isSettlementRequiredContract(contractTypeKey, version?.settlementMode) &&
      !SETTLEMENT_CONTRACT_TYPES.has(contractTypeKey)
    ) {
      throw new BadRequestException("合同类型不在支持范围内，不能确认归档生效");
    }

    const terms = await tx.paymentTermsVersion.findFirst({
      where: { contractVersionId },
      select: { id: true }
    });
    if (!terms) {
      throw new BadRequestException(
        isDirectContract
          ? "直接付款合同付款条款还未结构化，不能确认归档生效。请先维护可执行的直接付款阶段。"
          : "合同付款条款还未结构化，不能确认归档生效。请先维护结算款、付款比例、付款期限和发票要求。"
      );
    }

    const stages = await tx.paymentTermsStage.findMany({
      where: { paymentTermsVersionId: terms.id },
      select: {
        id: true,
        stageType: true,
        basis: true,
        ratioBps: true,
        fixedAmountCents: true,
        triggerAnchor: true,
        dueDays: true
      }
    });
    const directStages = stages.filter((stage) => stage.stageType !== "advance");
    const hasValidStage = isDirectContract
      ? directStages.length > 0 && directStages.every((stage) => {
          const hasValidRatio =
            stage.ratioBps !== null &&
            Number.isInteger(stage.ratioBps) &&
            stage.ratioBps > 0 &&
            stage.ratioBps <= 10000;
          const hasValidFixedAmount =
            stage.fixedAmountCents !== null && stage.fixedAmountCents > 0n;
          return (
            stage.basis === "contract_amount" &&
            stage.triggerAnchor === "contract_effective" &&
            hasValidRatio !== hasValidFixedAmount &&
            Number.isSafeInteger(stage.dueDays) &&
            stage.dueDays >= 0
          );
        })
      : stages.some(
          (stage) =>
            stage.basis === "current_settlement" &&
            stage.ratioBps !== null &&
            stage.ratioBps > 0
        );
    if (!hasValidStage) {
      throw new BadRequestException(
        isDirectContract
          ? "直接付款合同付款条款缺少可执行的直接付款阶段，不能确认归档生效。请维护非预付款、按合同金额计算且以合同生效为触发点的付款阶段。"
          : "合同付款条款缺少结算款阶段，不能确认归档生效。请先维护结算款、付款比例、付款期限和发票要求。"
      );
    }
  }

  private normalizePaymentStages(
    stages: CreatePaymentTermsStageDto[] | undefined
  ): Array<Omit<Prisma.PaymentTermsStageCreateManyInput, "paymentTermsVersionId">> {
    if (stages === undefined) return [];
    if (!Array.isArray(stages) || stages.length === 0) {
      throw new BadRequestException(
        "付款条款至少要维护一条结算款、付款比例、付款期限和发票要求。"
      );
    }

    return stages.map((stage, index) => this.normalizePaymentStage(stage, index));
  }

  private normalizePaymentStage(
    stage: CreatePaymentTermsStageDto,
    index: number
  ): Omit<Prisma.PaymentTermsStageCreateManyInput, "paymentTermsVersionId"> {
    if (!stage || typeof stage !== "object") {
      throw new BadRequestException(`第 ${index + 1} 条付款条款格式不正确。`);
    }
    if (!stage.name?.trim()) {
      throw new BadRequestException(`第 ${index + 1} 条付款条款缺少阶段名称。`);
    }
    const stageType = stage.stageType ?? "progress";
    if (!PAYMENT_STAGE_TYPES.has(stageType)) {
      throw new BadRequestException(`第 ${index + 1} 条付款条款类型不在支持范围内。`);
    }
    if (!PAYMENT_STAGE_BASES.has(stage.basis)) {
      throw new BadRequestException(`第 ${index + 1} 条付款依据不在支持范围内。`);
    }
    if (
      stage.ratioBps !== undefined &&
      (!Number.isInteger(stage.ratioBps) || stage.ratioBps < 0 || stage.ratioBps > 10000)
    ) {
      throw new BadRequestException(`第 ${index + 1} 条付款比例必须在 0% 到 100% 之间。`);
    }
    let fixedAmountCents: bigint | undefined;
    if (stage.fixedAmountCents !== undefined) {
      fixedAmountCents = parseMoneyCentsInput(
        stage.fixedAmountCents,
        "固定金额",
        `第 ${index + 1} 条固定金额必须大于 0。`
      );
      if (fixedAmountCents <= 0n) {
        throw new BadRequestException(`第 ${index + 1} 条固定金额必须大于 0。`);
      }
    }
    const triggerAnchor = stage.triggerAnchor ?? "settlement_effective";
    if (!PAYMENT_STAGE_TRIGGER_ANCHORS.has(triggerAnchor)) {
      throw new BadRequestException(`第 ${index + 1} 条付款触发节点不在支持范围内。`);
    }
    if (!stage.triggerEvent?.trim()) {
      throw new BadRequestException(`第 ${index + 1} 条付款条款缺少触发说明。`);
    }
    if (
      !Number.isSafeInteger(stage.dueDays) ||
      stage.dueDays < 0 ||
      stage.dueDays > 2_147_483_647
    ) {
      throw new BadRequestException(`第 ${index + 1} 条付款期限必须是非负天数。`);
    }
    const advanceDeductionMode = stage.advanceDeductionMode ?? "none";
    if (!ADVANCE_DEDUCTION_MODES.has(advanceDeductionMode)) {
      throw new BadRequestException(`第 ${index + 1} 条预付款扣回方式不在支持范围内。`);
    }
    for (const [field, label] of [
      ["requiresInvoice", "是否要求发票"],
      ["allowsEarlyPayment", "是否允许提前付款"],
      ["allowsInstallments", "是否允许分次付款"]
    ] as const) {
      if (typeof stage[field] !== "boolean") {
        throw new BadRequestException(`第 ${index + 1} 条付款条款缺少${label}。`);
      }
    }

    return {
      name: stage.name.trim(),
      stageType,
      basis: stage.basis,
      ratioBps: stage.ratioBps,
      fixedAmountCents,
      triggerAnchor,
      triggerEvent: stage.triggerEvent.trim(),
      dueDays: stage.dueDays,
      advanceDeductionMode,
      advanceDeductionRatioBps: stage.advanceDeductionRatioBps,
      advanceDeductionStartRatioBps: stage.advanceDeductionStartRatioBps,
      requiresInvoice: stage.requiresInvoice,
      allowsEarlyPayment: stage.allowsEarlyPayment,
      allowsInstallments: stage.allowsInstallments,
      retentionBps: stage.retentionBps,
      originalText: stage.originalText?.trim() || stage.triggerEvent.trim()
    };
  }

  async generatePdfArchive(
    contractVersionId: string,
    actorUserId: string,
    input: GenerateContractPdfArchiveDto = {}
  ) {
    if (!this.files) {
      throw new ConflictException("合同归档 PDF 服务暂不可用，请稍后重试或联系管理员");
    }

    const templateKey = input.templateKey ?? "contract_archive";
    const departmentScope = input.departmentScope ?? "contract";
    const source = await this.prisma.$transaction(async (tx) => {
      const version = await tx.contractVersion.findUnique({
        where: { id: contractVersionId }
      });

      if (!version) {
        throw new BadRequestException("未找到合同版本，请刷新合同台账后重试");
      }

      if (version.status !== "effective") {
        throw new ConflictException("当前合同版本尚未生效，暂不能生成归档 PDF");
      }

      const contract = await tx.contract.findUnique({ where: { id: version.contractId } });

      if (!contract) {
        throw new BadRequestException("未找到合同主数据，请刷新合同台账后重试");
      }

      const existingPdf = await tx.pdfDocument.findFirst({
        where: {
          businessType: "contract_version",
          businessId: version.id,
          templateKey
        }
      });

      if (existingPdf) {
        throw new ConflictException("合同归档 PDF 已生成，请勿重复生成");
      }

      return { contract, version };
    });
    const buffer = renderSimplePdf([
      "合同归档单",
      `合同编号：${source.contract.code}`,
      `合同名称：${source.contract.name}`,
      `相对方：${source.contract.counterparty}`,
      `版本号：${source.version.versionNo}`,
      `合同金额：${this.formatYuan(source.version.amountCents)} 元`,
      `归档模板：${templateKey}`,
      `生成时间：${approvalDateTime(new Date())}`
    ]);
    const file = await this.files.uploadPrivateFile({
      originalName: `${source.contract.code}-v${source.version.versionNo}-${templateKey}.pdf`,
      mimeType: "application/pdf",
      sizeBytes: buffer.length,
      uploadedByUserId: actorUserId,
      buffer
    });

    return this.prisma.$transaction(async (tx) => {
      const pdfDocument = await tx.pdfDocument.create({
        data: {
          businessType: "contract_version",
          businessId: source.version.id,
          fileId: file.id,
          templateKey
        }
      });
      const archiveRecord = await tx.archiveRecord.create({
        data: {
          businessType: "contract_version",
          businessId: source.version.id,
          fileId: file.id,
          departmentScope
        }
      });

      await this.audit.record(tx, {
        actorUserId,
        action: "contract.pdf_archive.generate",
        businessType: "contract_version",
        businessId: source.version.id,
        metadata: {
          code: source.contract.code,
          pdfDocumentId: pdfDocument.id,
          archiveRecordId: archiveRecord.id,
          fileId: file.id,
          templateKey,
          departmentScope
        }
      });

      return { pdfDocument, archiveRecord };
    });
  }

  private async updateVersionStatus(input: {
    contractVersionId: string;
    expectedStatus: string;
    nextStatus: string;
    actorUserId: string;
    action: string;
  }) {
    return this.prisma.$transaction(async (tx) => {
      const version = await tx.contractVersion.findUnique({
        where: { id: input.contractVersionId }
      });

      if (!version) {
        throw new Error("未找到要用章确认的合同版本，请刷新合同台账后重试");
      }

      if (version.status !== input.expectedStatus) {
        throw new Error("当前合同尚不能用章确认，请先完成合同审批");
      }

      const updated = await tx.contractVersion.update({
        where: { id: version.id },
        data: { status: input.nextStatus }
      });

      await this.audit.record(tx, {
        actorUserId: input.actorUserId,
        action: input.action,
        businessType: "contract_version",
        businessId: version.id,
        metadata: {
          fromStatus: version.status,
          toStatus: input.nextStatus
        }
      });

      return updated;
    });
  }

  private async loadActorRoleKeys(
    tx: {
      contract: { findUnique(input: unknown): Promise<{ projectId: string } | null> };
      userPosition: {
        findMany(input: unknown): Promise<Array<{ positionId: string; projectId: string | null }>>;
      };
      projectMember: { findMany(input: unknown): Promise<Array<{ positionKey: string }>> };
      position: { findMany(input: unknown): Promise<Array<{ id: string; key: string }>> };
      user: { findUnique(input: unknown): Promise<{ isActive: boolean } | null> };
    },
    actorUserId: string,
    contractId: string
  ): Promise<ContractApprovalActorRoles> {
    const [actor, contract] = await Promise.all([
      tx.user.findUnique({ where: { id: actorUserId }, select: { isActive: true } }),
      tx.contract.findUnique({ where: { id: contractId } })
    ]);

    if (!actor?.isActive) {
      throw new ForbiddenException("当前账号已停用，不能处理合同审批");
    }
    if (!contract) {
      throw new Error("未找到合同主信息，请刷新合同后重试");
    }

    const [globalPositions, projectPositions, projectMembers] = await Promise.all([
      tx.userPosition.findMany({ where: { userId: actorUserId, projectId: null } }),
      tx.userPosition.findMany({ where: { userId: actorUserId, projectId: contract.projectId } }),
      tx.projectMember.findMany({ where: { userId: actorUserId, projectId: contract.projectId } })
    ]);
    const positionIds = Array.from(new Set([
      ...globalPositions,
      ...projectPositions
    ].map((position) => position.positionId)));
    const positions = positionIds.length
      ? await tx.position.findMany({ where: { id: { in: positionIds } } })
      : [];
    const positionKeyById = new Map(
      positions.map((position) => [position.id, position.key as RoleKey])
    );
    const globalRoleKeys = globalPositions
      .map((position) => positionKeyById.get(position.positionId))
      .filter((roleKey): roleKey is RoleKey => Boolean(roleKey));
    const projectRoleKeys = [
      ...projectPositions
        .map((position) => positionKeyById.get(position.positionId))
        .filter((roleKey): roleKey is RoleKey => Boolean(roleKey)),
      ...projectMembers.map((member) => member.positionKey as RoleKey)
    ];
    const roleScopes = {
      globalRoleKeys: Array.from(new Set(globalRoleKeys)),
      projectRoleKeys: Array.from(new Set(projectRoleKeys))
    };

    return {
      projectId: contract.projectId,
      roleKeys: resolveEffectiveRoleKeys(roleScopes.globalRoleKeys, roleScopes.projectRoleKeys),
      roleScopes
    };
  }

  private formatCents(value: bigint) {
    return `${formatMoneyCentsAsYuan(dbMoneyToBigInt(value, "合同金额"))} CNY`;
  }

  private formatYuan(value: bigint) {
    return this.formatCents(value).replace(" CNY", "");
  }

  private async assignApproval(
    kind: ContractApprovalAssignment["kind"],
    contractVersionId: string,
    actorUserId: string,
    input: AssignContractApprovalDto
  ) {
    if (!input.toUserId || input.toUserId === actorUserId) {
      throw new BadRequestException("请选择有效的审批接收人，不能选择当前操作人");
    }

    return this.prisma.$transaction(async (tx) => {
      await lockApprovalReviewRow(tx, Prisma.sql`SELECT "id" FROM "ContractVersion" WHERE "id" = ${contractVersionId} FOR UPDATE`);
      const version = await tx.contractVersion.findUnique({
        where: { id: contractVersionId }
      });

      if (!version) {
        throw new NotFoundException("未找到要处理的合同审批任务，请刷新审批中心后重试");
      }

      if (version.status !== "in_approval") {
        throw new ConflictException("当前合同不在审批中，不能转交或委托审批");
      }

      await lockApprovalReviewRow(tx, Prisma.sql`
        SELECT "id" FROM "ApprovalInstance" WHERE "businessType" = 'contract_version'
          AND "businessId" = ${version.id} AND "flowType" = 'contract.approve'
          AND "status" = 'in_progress' FOR UPDATE
      `);

      const instance = await tx.approvalInstance.findFirst({
        where: {
          businessType: "contract_version",
          businessId: version.id,
          flowType: "contract.approve",
          status: "in_progress"
        }
      });

      if (!instance) {
        throw new ConflictException("未找到进行中的合同审批流程，请刷新审批中心后重试");
      }

      const nodes = instance.frozenNodes as unknown as ContractApprovalNode[];
      if (isLegacyContractParallelRound(instance.frozenNodes)) {
        throw new BadRequestException("恢复接续的合同审批须由原冻结审批人办理");
      }
      if (isParallelApprovalRound(instance.frozenNodes)) {
        throw new ConflictException("并联合同审批需按当前职责办理，暂不支持旧转审入口");
      }
      if (version.numericProtocolVersion === 2 || isSerialApprovalRound(instance.frozenNodes)) {
        throw new ConflictException("新版合同审批需按当前职责办理，暂不支持旧转审或旧委托入口");
      }
      const currentNode = nodes[instance.currentNodeIndex];

      if (!currentNode) {
        throw new ConflictException("当前合同审批节点异常，请刷新后重试");
      }

      const actorRoles = await this.loadActorRoleKeys(tx, actorUserId, version.contractId);
      const actorRoleKeys = actorRoles.roleKeys;
      // 禁止受转交人/受托人二次转交或转委托，仅当前节点直接审批人可发起转交或委托。
      const identity = resolveApprovalReviewIdentity({
        node: { ...currentNode, assignments: [] },
        actorUserId,
        actorRoleKeys,
        actorRoleScopes: actorRoles.roleScopes,
        legacyContractRoute: true
      });
      if (!identity || identity.viaAssignment || identity.representedUserId !== actorUserId) {
        throw new ForbiddenException("当前账号无权转交或委托该合同审批节点");
      }
      if (instance.applicantUserId === input.toUserId) {
        throw new ForbiddenException("不能将审批委托或转交给单据申请人本人");
      }
      const fromRoleKey = identity.approvedRoleKey;
      await assertActiveApprovalRecipient(tx, input.toUserId);

      let delegationMeta: { delegationId?: string; startsAt: string; endsAt: string } | undefined;
      if (kind === "delegate") {
        const replacedDelegationIds = (currentNode.assignments ?? [])
          .filter(
            (existing) =>
              existing.kind === "delegate" &&
              existing.fromUserId === identity.representedUserId &&
              existing.fromRoleKey === fromRoleKey &&
              typeof existing.delegationId === "string" &&
              existing.delegationId.length > 0
          )
          .map((existing) => existing.delegationId as string);
        if (
          replacedDelegationIds.length > 0 &&
          typeof tx.approvalDelegation?.updateMany === "function"
        ) {
          await tx.approvalDelegation.updateMany({
            where: { id: { in: replacedDelegationIds }, enabled: true },
            data: { enabled: false }
          });
        }
        const startsAt = new Date();
        const endsAt = new Date(startsAt.getTime() + 30 * 24 * 60 * 60 * 1000);
        const createdDelegation = await tx.approvalDelegation.create({
          data: {
            fromUserId: identity.representedUserId,
            toUserId: input.toUserId,
            startsAt,
            endsAt,
            actionKey: "contract.approve",
            resourceType: "contract_version",
            resourceId: version.id
          }
        });
        const delegationId =
          createdDelegation &&
          typeof (createdDelegation as { id?: unknown }).id === "string"
            ? (createdDelegation as { id: string }).id
            : undefined;
        delegationMeta = {
          ...(delegationId ? { delegationId } : {}),
          startsAt: startsAt.toISOString(),
          endsAt: endsAt.toISOString()
        };
      }

      const assignment: ContractApprovalAssignment = {
        kind,
        fromUserId: identity.representedUserId,
        fromRoleKey,
        toUserId: input.toUserId,
        ...delegationMeta
      };
      const nextNodes = [...nodes];
      const nextAssignments = [
        ...(currentNode.assignments ?? []).filter(
          (existing) =>
            !(
              existing.kind === kind &&
              existing.fromUserId === identity.representedUserId &&
              existing.fromRoleKey === fromRoleKey
            )
        ),
        assignment
      ];
      nextNodes[instance.currentNodeIndex] = { ...currentNode, assignments: nextAssignments };

      const updated = await tx.approvalInstance.update({
        where: { id: instance.id },
        data: { frozenNodes: nextNodes as unknown as Prisma.InputJsonValue }
      });

      await tx.approvalActionLog.create({
        data: {
          approvalInstanceId: instance.id,
          action: kind,
          actorUserId,
          approvedRoleKey: fromRoleKey,
          representedUserId: identity.representedUserId,
          metadata: assignment as unknown as Prisma.InputJsonValue
        }
      });

      await this.audit.record(tx, {
        actorUserId,
        action: `contract.approval.${kind}`,
        businessType: "contract_version",
        businessId: version.id,
        metadata: {
          nodeName: currentNode.name,
          fromRoleKey,
          toUserId: input.toUserId,
          ...(delegationMeta ? delegationMeta : {})
        }
      });

      return updated;
    });
  }
}

function requireApprovalCommentForReturn(decision: ReviewContractApprovalDto["decision"], comment?: string) {
  if (decision !== "approve" && !comment?.trim()) {
    throw new BadRequestException("请填写审批意见，说明驳回或退回原因");
  }
}

function contractApprovalReviewConflict() {
  return new ConflictException({
    code: "CONTRACT_APPROVAL_REVIEW_CONFLICT",
    message: "合同审批状态或坐标已变化，请刷新页面后重试"
  });
}

function contractApprovalWithdrawalConflict() {
  return new ConflictException({
    code: "CONTRACT_APPROVAL_WITHDRAWAL_CONFLICT",
    message: "合同审批状态或撤回坐标已变化，请刷新页面后重试"
  });
}

function legacyExecutiveRiskConflict() {
  return new ConflictException({
    code: "CONTRACT_OWNER_RISK_SNAPSHOT_CONFLICT",
    message: "业主主合同风险已变化或原领导确认无法核对，暂不能完成该审批轮次"
  });
}

function contractOwnerRiskSnapshotConflict() {
  return new ConflictException({
    code: "CONTRACT_OWNER_RISK_SNAPSHOT_CONFLICT",
    message: "业主主合同风险快照已变化，请刷新合同详情后重新确认"
  });
}

function contractOwnerRiskReviewSnapshot(
  risk: ContractOwnerRisk
): ExpectedContractOwnerRiskDto {
  return {
    ...contractOwnerRiskToApi(risk),
    message: formatContractOwnerRiskMessage(risk),
    requiresExplicitConfirmation:
      risk.status === "missing_owner_contract" || risk.status === "exceeds_owner_contract"
  };
}

function contractOwnerRiskSnapshotMatches(
  expected: ExpectedContractOwnerRiskDto,
  current: ExpectedContractOwnerRiskDto
) {
  return (
    expected.status === current.status &&
    expected.ownerContractAmountCents === current.ownerContractAmountCents &&
    expected.downstreamContractAmountCents === current.downstreamContractAmountCents &&
    expected.excessAmountCents === current.excessAmountCents &&
    expected.message === current.message &&
    expected.requiresExplicitConfirmation === current.requiresExplicitConfirmation
  );
}

function contractOwnerRiskToApi(risk: ContractOwnerRisk) {
  return {
    status: risk.status,
    ownerContractAmountCents: risk.ownerContractAmountCents.toString(),
    downstreamContractAmountCents: risk.downstreamContractAmountCents.toString(),
    excessAmountCents: risk.excessAmountCents.toString()
  };
}
