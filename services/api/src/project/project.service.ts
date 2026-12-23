import {
  ApprovalTransitionNotificationService
} from "../approval/approval-transition-notification.service";
import {
  activeApprovalNodeIndexes,
  isParallelApprovalRound
} from "../approval/parallel-approval-protocol";
import {
  getOwnerSettlementPaymentOverview,
  recordProjectOwnerPayment,
  recordProjectOwnerSettlement
} from "./project-owner-settlement-payment";
import { claimContractBankEvent } from "../contract-ledger/contract-bank-event";
import { hasProjectBusiness, lockMasterDataRow } from "../master-data/master-data-lifecycle";
import { CompanyRoleResolverService } from "../auth/company-role-resolver.service";
import { CompanyEntityAccess } from "../company-entity/company-entity-access";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  Optional
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { canPerform, resolveEffectiveRoleKeys, type RoleKey } from "@jiangkong/shared-domain";
import {
  PROJECT_CREATE_DEFINITION,
  freezeProjectCreation,
  validateProjectCreation
} from "./project-base-entry";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { prepareDeferredOutOfTxPasswordCheck } from "../auth/password-crypto";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { snapshotApprovalSignature, withApprovalIdentity } from "../approval/approval-signature-snapshot";
import { PrismaService } from "../database/prisma.service";
import { withSerializableRetry } from "../database/serializable-transaction";
import { moneyCentsToApi } from "../money/decimal-money";
import {
  ProjectFundingAvailabilityService
} from "../project-funding/project-funding-availability.service";
import { OperatingProjectionService } from "../operating-projection/operating-projection.service";
import {
  missingOperatingSourceReplayService,
  OperatingSourceReplayService,
  type OperatingSourceAppendPort
} from "../operating-ledger/operating-source-replay.service";
import {
  PROJECT_UPSTREAM_FUND_SOURCE_TYPE,
  PROJECT_UPSTREAM_SETTLEMENT_SOURCE_TYPE
} from "./project-operating-source.adapter";
import {
  CONSTRUCTION_ENTERPRISE_FEE_SOURCE_TYPE
} from "./project-construction-enterprise-fee-operating-source.adapter";
import { readAffiliateSnapshot } from "../operating-ledger/formal-operating-source.helpers";
import type { AdjustProjectConstructionEnterpriseEffectiveDateDto } from "./dto/adjust-project-construction-enterprise-effective-date.dto";
import type { AssignProjectAffiliateDto } from "./dto/assign-project-affiliate.dto";
import type { AssignProjectSelfOperatedGeneralContractorDto } from "./dto/assign-project-self-operated-general-contractor.dto";
import type { ConfirmProjectUpstreamSettlementDto } from "./dto/confirm-project-upstream-settlement.dto";
import type { ConfirmProjectUpstreamFundFactDto } from "./dto/confirm-project-upstream-fund-fact.dto";
import type { RecordProjectProxyPaymentDto } from "./dto/record-project-proxy-payment.dto";
import type { ConfirmProjectOwnerContractDto } from "./dto/confirm-project-owner-contract.dto";
import type { CreateProjectDto } from "./dto/create-project.dto";
import type { RecordProjectOwnerContractDto } from "./dto/record-project-owner-contract.dto";
import type { RecordProjectReceiptDto } from "./dto/record-project-receipt.dto";
import type { RecordProjectOwnerPaymentDto } from "./dto/record-project-owner-payment.dto";
import type { RecordProjectOwnerSettlementDto } from "./dto/record-project-owner-settlement.dto";
import type { RecordProjectUpstreamSettlementDto } from "./dto/record-project-upstream-settlement.dto";
import { type RecordProjectUpstreamFundFactDto } from "./dto/record-project-upstream-fund-fact.dto";
import {
  assertCanWithdrawApprovalInstanceBeforeFirstApproval,
  findApprovalInstanceIdsWithApprovals
} from "../approval/approval-withdrawal-guard";
import type {
  AbandonProjectQuotaDto,
  ResubmitProjectFinancingQuotaDto,
  ResubmitSettlementExceptionQuotaDto,
  UpdateProjectFinancingQuotaDraftDto,
  UpdateSettlementExceptionQuotaDraftDto,
  WithdrawProjectQuotaDto
} from "./dto/project-quota-draft.dto";
import type { RequestProjectFinancingQuotaDto } from "./dto/request-project-financing-quota.dto";
import type { RequestSettlementExceptionQuotaDto } from "./dto/request-settlement-exception-quota.dto";
import type { ReviewProjectFinancingQuotaDto } from "./dto/review-project-financing-quota.dto";
import type { ReviewSettlementExceptionQuotaDto } from "./dto/review-settlement-exception-quota.dto";
import type { TerminateProjectFinancingQuotaDto } from "./dto/terminate-project-financing-quota.dto";
import type { UpdateProjectDto } from "./dto/update-project.dto";
import {
  resolveCurrentProjectAffiliate,
  SELF_OPERATED_NO_EXTERNAL_AFFILIATE_MESSAGE
} from "./project-affiliate-subject";
import { ProjectUpstreamFundFactCursorCodec } from "./project-upstream-fund-fact-cursor";
import { ProjectUpstreamFundBusinessEntryService } from "./project-upstream-fund-business-entry.service";
import {
  lockSettlementLedger,
  measureSettlementEffectiveAmountCoverage,
  settlementCoverageToApi
} from "./project-affiliate-business.service";
import {
  locateUpwardRemittanceSettlement,
  lockUpwardRemittanceSettlement
} from "./upward-remittance-lineage";
import { assertProjectFinancingQuotaApprovalSnapshot } from "./project-financing-quota-approval";
import {
  isUniqueConstraintError,
  loadActorRoleKeys,
  normalizePositiveMoneyCents,
  optionalTrimmed,
  parseDateInput,
  projectMoneyToApi,
  requiredTrimmed,
  type SettlementExceptionQuotaApprovalNode
} from "./project-common";
import {
  abandonProjectFinancingQuota,
  requestProjectFinancingQuota,
  resubmitProjectFinancingQuota,
  terminateProjectFinancingQuota,
  updateProjectFinancingQuotaDraft,
  withdrawProjectFinancingQuota
} from "./project-financing-quota";
import {
  assertProjectFinancingQuotaReviewReplay,
  financingQuotaLifecycleToken,
  isProjectFinancingQuotaReviewActionIdConflict,
  isProjectFinancingQuotaReviewConcurrencyConflict,
  lockActiveProjectForFinancingQuotaMutation,
  lockProjectFinancingQuotaApprovalInstances,
  lockProjectFinancingQuotaForReview,
  normalizeLowercaseSha256,
  normalizeUuidV4,
  projectFinancingQuotaReviewReceipt,
  projectFinancingQuotaReviewRequestFingerprint
} from "./project-financing-quota-lifecycle";
import { getProjectFinancingQuotaWorkbench } from "./project-financing-quota-read";
import {
  getOperatingFundsOverview,
  getUpstreamFundReferenceOptions,
  listConstructionEnterprisePaidFacts,
  listUpstreamFundFacts
} from "./project-operating-read";
import { recordProxyPayment } from "./project-proxy-payment";
import {
  adjustConstructionEnterpriseEffectiveDate,
  assignAffiliate,
  assignSelfOperatedGeneralContractor,
  getAffiliateMappingReport,
  listRoster
} from "./project-roster";
import {
  bumpProjectLedgerWatermarks
} from "../operating-projection/projection-snapshot-cache";
import {
  CROSS_CORRECTION_CONFIRMATION_REQUIRED_CODE,
  assertUpwardRemittanceActorCanConfirm,
  assertUpwardRemittanceActorCanRecord,
  creditAccountForUpwardRemittance,
  debitAccountForUpwardRemittanceReversal,
  enforceUpwardRemittanceConstraintsImmediate,
  inspectRemittanceBatchAdjustment,
  lockCompanyFundAccountsInOrder,
  normalizeUpwardRemittanceOpeningTreatment,
  resolveUpwardRemittanceOpeningTreatment,
  resolveUpwardRemittanceOriginLinkage
} from "./project-upward-remittance-fund";
import {
  assertUpstreamFundAdjustment,
  getUpstreamFundFactConfirmationCapability,
  lockUpstreamRemittanceBankEvent,
  normalizeDeductionCategory,
  normalizeUpstreamFundBasisType,
  normalizeUpstreamFundEffectDirection,
  normalizeUpstreamFundEntryKind,
  normalizeUpstreamFundFactType,
  parseUpstreamFundDate,
  type RemittanceLineage,
  toUpstreamFundFactReadModel,
  upstreamFundRequestFingerprint,
  upstreamSettlementCoverage,
  validateRemittanceLineage
} from "./project-upstream-fund";

export { upstreamFundFactSnapshotQuery } from "./project-operating-read";
export { validateRemittanceLineage } from "./project-upstream-fund";
export { projectMoneyToApi } from "./project-common";
export { type FinancingQuotaUsageGroupProjection } from "./project-financing-quota-read";

const SETTLEMENT_EXCEPTION_QUOTA_APPROVAL_NODES: SettlementExceptionQuotaApprovalNode[] = [
  { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
  { name: "合同/预算负责人", mode: "any", roleKeys: ["contract_director", "budget_director"] },
  { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
];

function missingProjectUpstreamFundBusinessEntryService(): ProjectUpstreamFundBusinessEntryService {
  return {
    freeze: async () => {
      throw new InternalServerErrorException("上游资金统一录入快照服务未配置");
    }
  } as unknown as ProjectUpstreamFundBusinessEntryService;
}

@Injectable()
export class ProjectService {
  private readonly upstreamFundFactCursor = new ProjectUpstreamFundFactCursorCodec();
  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    private readonly audit: AuditService = new AuditService(),
    @Optional()
    private readonly auth?: AuthService,
    @Optional()
    private readonly funding: ProjectFundingAvailabilityService =
      new ProjectFundingAvailabilityService(),
    @Inject(OperatingSourceReplayService)
    private readonly operatingSources: OperatingSourceAppendPort =
      missingOperatingSourceReplayService(),
    @Optional()
    private readonly operatingProjection?: OperatingProjectionService,
    private readonly upstreamFundBusinessEntry: ProjectUpstreamFundBusinessEntryService =
      missingProjectUpstreamFundBusinessEntryService(),
    @Optional()
    private readonly masterDataAccess: CompanyEntityAccess = new CompanyEntityAccess(prisma),
    @Optional() private readonly approvalNotifications?: ApprovalTransitionNotificationService
  ) {}

  private get dependencies() {
    return {
      approvalNotifications: this.approvalNotifications,
      audit: this.audit,
      auth: this.auth,
      funding: this.funding,
      masterDataAccess: this.masterDataAccess,
      operatingProjection: this.operatingProjection,
      operatingSources: this.operatingSources,
      prisma: this.prisma,
      upstreamFundFactCursor: this.upstreamFundFactCursor
    };
  }

  private async assertCanMaintainBasics(actorUserId: string, tx: Prisma.TransactionClient | PrismaService = this.prisma) {
    let roles: RoleKey[];
    try {
      roles = await new CompanyRoleResolverService(this.prisma).resolveActiveRoleScopesInTransaction(tx, actorUserId);
    } catch {
      throw new ForbiddenException("当前账号不可用或公司岗位已变化，请刷新后重试");
    }
    if (!canPerform("project.basics.manage", roles)) {
      throw new ForbiddenException("仅董事长、总经理或公司级综合部主管可以维护项目基础资料");
    }
  }

  async assertCanRenameBusinessEntry(_projectId: string, actorUserId: string, tx?: Prisma.TransactionClient) {
    await this.assertCanMaintainBasics(actorUserId, tx ?? this.prisma);
  }

  async assertCanRecordUpstreamFundBusinessEntry(
    projectId: string,
    actorUserId: string,
    tx?: Prisma.TransactionClient
  ) {
    // Reuse the exact permission matrix and global/current-project role scope
    // enforced by the existing upstream-fund route guard.
    const visibility = new ProjectVisibilityService(this.prisma);
    const scopes = tx
      ? await visibility.effectiveRoleScopesInTransaction(tx, actorUserId, projectId)
      : await visibility.effectiveRoleScopes(actorUserId, projectId);
    const roles = resolveEffectiveRoleKeys(scopes.globalRoleKeys, scopes.projectRoleKeys);
    if (!canPerform("project.upstream_fund_fact.record", roles)) {
      throw new ForbiddenException("当前岗位无权登记项目上游资金事实");
    }
  }

  validateCreation(input: CreateProjectDto) {
    const code = requiredTrimmed(input.code, "请填写项目编号");
    const name = requiredTrimmed(input.name, "请填写项目名称");
    return validateProjectCreation({ code, name }, input.definitionVersion);
  }

  async validateCreationWithWarnings(actorUserId: string, input: CreateProjectDto) {
    await this.assertCanMaintainBasics(actorUserId);
    const validation = this.validateCreation(input);
    const matches = await this.prisma.project.findMany({
      where: { name: String(validation.values.name), code: { not: String(validation.values.code) } },
      select: { id: true }, take: 1
    });
    return { ...validation, warnings: matches.length ? ["已有同名项目，请核对项目编号；确认后仍可继续保存"] : [] };
  }

  async basicCapability(actorUserId: string, projectId?: string) {
    await this.assertCanMaintainBasics(actorUserId);
    const roles = await new CompanyRoleResolverService(this.prisma).resolveActiveRoleScopes(actorUserId);
    return projectId
      ? { projectId, availableActions: ["update_project", ...(canPerform("project.master_data.manage", roles) ? ["update_project_status"] : [])] }
      : { availableActions: ["create_project"], definition: PROJECT_CREATE_DEFINITION };
  }

  async createProject(actorUserId: string, input: CreateProjectDto) {
    const validation = this.validateCreation(input);
    if (!validation.valid) throw new BadRequestException(validation);
    const { code, name } = validation.values as { code: string; name: string };

    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.assertCanMaintainBasics(actorUserId, tx);
        const project = await tx.project.create({
          data: { code, name },
          select: { id: true, code: true, name: true }
        });
        const entrySnapshot = await freezeProjectCreation(tx, this.audit, actorUserId, project, input.definitionVersion);

        await this.audit.record(tx, {
          actorUserId,
          action: "project.create",
          businessType: "project",
          businessId: project.id,
          metadata: { code, name }
        });

        return { ...project, entrySnapshot };
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new BadRequestException("项目编号已存在");
      }
      throw error;
    }
  }

  async updateProject(projectId: string, actorUserId: string, input: UpdateProjectDto) {
    const name = requiredTrimmed(input.name, "请填写项目名称");

    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.assertCanMaintainBasics(actorUserId, tx);
        const project = await tx.project.update({
          where: { id: projectId },
          data: { name },
          select: { id: true, code: true, name: true }
        });

        await this.audit.record(tx, {
          actorUserId,
          action: "project.update",
          businessType: "project",
          businessId: project.id,
          metadata: { name }
        });

        return project;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
        throw new NotFoundException("项目不存在，请刷新后重试");
      }
      throw error;
    }
  }

  async listForManagement(actorUserId: string) {
    await this.assertCanMaintainBasics(actorUserId);
    return this.prisma.project.findMany({
      select: { id: true, code: true, name: true, isActive: true }, orderBy: { createdAt: "asc" }
    });
  }

  async updateStatus(projectId: string, actorUserId: string, input: { isActive: boolean }) {
    if (typeof input.isActive !== "boolean") throw new BadRequestException("请选择启用或停用状态");
    return this.prisma.$transaction(async (tx) => {
      await this.masterDataAccess.assertCanMaintain(actorUserId, tx);
      await lockMasterDataRow(tx, "Project", projectId);
      const project = await tx.project.findUnique({ where: { id: projectId } });
      if (!project) throw new NotFoundException("项目不存在，请刷新后重试");
      if (project.isActive === input.isActive) return { id: projectId, isActive: project.isActive, unchanged: true };
      if (!input.isActive && (project.constructionEnterpriseLockedAt || project.takeoverCompletedDate || project.takeoverStatus !== "preparing" || await hasProjectBusiness(tx, projectId))) {
        throw new ConflictException("项目已有业务，不能作为空项目停用；请使用结项流程，历史查询和尾款继续办理");
      }
      await tx.project.update({ where: { id: projectId }, data: { isActive: input.isActive } });
      await this.audit.record(tx, {
        actorUserId, action: input.isActive ? "project.enable" : "project.disable",
        businessType: "project", businessId: projectId,
        metadata: { previousIsActive: project.isActive, isActive: input.isActive }
      });
      return { id: projectId, isActive: input.isActive, unchanged: false };
    });
  }

  async listActiveOptions(userId: string) {
    const visibleProjectIds = await new ProjectVisibilityService(this.prisma).visibleProjectIds(userId);
    if (!visibleProjectIds.length) return [];
    return this.findActiveProjectOptions({ id: { in: visibleProjectIds } });
  }

  async listContractCreateOptions(userId: string) {
    const [globalUserPositions, projectUserPositions, projectMemberPositions, activeProjects] =
      await Promise.all([
        this.prisma.userPosition.findMany({ where: { userId, projectId: null } }),
        this.prisma.userPosition.findMany({ where: { userId, projectId: { not: null } } }),
        this.prisma.projectMember.findMany({ where: { userId } }),
        this.prisma.project.findMany({
          where: { isActive: true },
          select: { id: true, code: true, name: true },
          orderBy: [{ code: "asc" }, { name: "asc" }]
        })
      ]);
    const positionIds = Array.from(
      new Set([...globalUserPositions, ...projectUserPositions].map((position) => position.positionId))
    );
    const positions = positionIds.length
      ? await this.prisma.position.findMany({ where: { id: { in: positionIds } } })
      : [];
    const positionKeyById = new Map(positions.map((position) => [position.id, position.key as RoleKey]));
    const globalRoleKeys = globalUserPositions
      .map((position) => positionKeyById.get(position.positionId))
      .filter((role): role is RoleKey => Boolean(role));

    return activeProjects.filter((project) => {
      const projectRoleKeys = [
        ...projectUserPositions
          .filter((position) => position.projectId === project.id)
          .map((position) => positionKeyById.get(position.positionId))
          .filter((role): role is RoleKey => Boolean(role)),
        ...projectMemberPositions
          .filter((member) => member.projectId === project.id)
          .map((member) => member.positionKey as RoleKey)
      ];
      return canPerform("contract.create", resolveEffectiveRoleKeys(globalRoleKeys, projectRoleKeys));
    });
  }

  async getAffiliateMappingReport() {
    return getAffiliateMappingReport({ prisma: this.prisma });
  }

  async assignAffiliate(
    projectId: string,
    actorUserId: string,
    input: AssignProjectAffiliateDto
  ) {
    return assignAffiliate(this.dependencies, projectId, actorUserId, input);
  }

  async adjustConstructionEnterpriseEffectiveDate(
    projectId: string,
    actorUserId: string,
    input: AdjustProjectConstructionEnterpriseEffectiveDateDto
  ) {
    return adjustConstructionEnterpriseEffectiveDate(
      this.dependencies,
      projectId,
      actorUserId,
      input
    );
  }

  async assignSelfOperatedGeneralContractor(
    projectId: string,
    actorUserId: string,
    input: AssignProjectSelfOperatedGeneralContractorDto
  ) {
    return assignSelfOperatedGeneralContractor(
      this.dependencies,
      projectId,
      actorUserId,
      input
    );
  }

  private findActiveProjectOptions(extraWhere: object = {}) {
    return this.prisma.project.findMany({
      where: { isActive: true, ...extraWhere },
      select: { id: true, code: true, name: true },
      orderBy: [{ code: "asc" }, { name: "asc" }]
    });
  }

  async listRoster(userId: string) {
    return listRoster({ prisma: this.prisma }, userId);
  }

  async getOperatingFundsOverview(projectId: string, actorUserId: string) {
    return getOperatingFundsOverview({ operatingProjection: this.operatingProjection }, projectId, actorUserId);
  }

  async listUpstreamFundFacts(
    projectId: string,
    actorUserId: string,
    input: { cursor?: string; pageSize?: number } = {}
  ) {
    return listUpstreamFundFacts(this.dependencies, projectId, actorUserId, input);
  }

  async recordReceipt(projectId: string, actorUserId: string, input: RecordProjectReceiptDto) {
    void projectId;
    void actorUserId;
    void input;
    throw new GoneException(
      "旧项目收款入口已停止新增；请分别登记业主付款、施工企业向我方拨款、施工企业扣款或待核对到账差额"
    );
  }

  async listConstructionEnterprisePaidFacts(
    projectId: string,
    input: { cursor?: string; pageSize?: number } = {}
  ) {
    return listConstructionEnterprisePaidFacts({ prisma: this.prisma }, projectId, input);
  }

  async getUpstreamFundReferenceOptions(projectId: string) {
    return getUpstreamFundReferenceOptions({ prisma: this.prisma }, projectId);
  }

  async recordUpstreamFundFact(
    projectId: string,
    actorUserId: string,
    input: RecordProjectUpstreamFundFactDto
  ) {
    const factType = normalizeUpstreamFundFactType(input.factType);
    const basisType = normalizeUpstreamFundBasisType(input.basisType);
    const entryKind = normalizeUpstreamFundEntryKind(input.entryKind ?? "original");
    const occurredAt = parseUpstreamFundDate(input.occurredAt, factType !== "affiliate_deduction");
    const amountCents = normalizePositiveMoneyCents(
      input.amountCents,
      "上游资金金额必须大于零"
    );
    const counterpartyName = requiredTrimmed(input.counterpartyName, "请填写交易对方名称");
    const deductionCategory = normalizeDeductionCategory(
      factType,
      input.deductionCategory
    );
    const upstreamSettlementId = optionalTrimmed(input.upstreamSettlementId);
    const companyEntityId = optionalTrimmed(input.companyEntityId);
    const affiliateCompanyContractId = optionalTrimmed(
      input.affiliateCompanyContractId
    );
    const affiliateSettlementFactId = optionalTrimmed(
      input.affiliateSettlementFactId
    );
    const invoiceRecordId = optionalTrimmed(input.invoiceRecordId);
    const evidenceFileId = optionalTrimmed(input.evidenceFileId);
    const adjustsFactId = optionalTrimmed(input.adjustsFactId);
    const effectDirection = normalizeUpstreamFundEffectDirection(
      entryKind,
      input.effectDirection
    );
    const description =
      typeof input.description === "string" ? input.description.trim() || undefined : undefined;
    const idempotencyKey = requiredTrimmed(input.idempotencyKey, "请提供上游资金登记幂等键");
    const isUpwardRemittance = factType === "affiliate_remittance_to_company";
    const isOwnerDirectPayment = factType === "owner_payment_to_company";
    const isFundLinkedCompanyReceipt = isUpwardRemittance || isOwnerDirectPayment;
    const fundLinkedFactLabel = isOwnerDirectPayment
      ? "业主直付我方收款"
      : "施工企业向我方转款";
    const evidenceReference = optionalTrimmed(input.evidenceReference);
    const requestedOpeningTreatment = normalizeUpwardRemittanceOpeningTreatment(
      input.fundOpeningTreatment
    );
    const bankObservationReference = optionalTrimmed(input.bankObservationReference);

    if (isFundLinkedCompanyReceipt) {
      if (entryKind !== "original" && entryKind !== "reversal") {
        throw new BadRequestException(`${fundLinkedFactLabel}请通过更正流程修改，不支持直接追加单边更正`);
      }
      if (input.confirmedReceipt === false) {
        throw new BadRequestException(`${fundLinkedFactLabel}已取消待确认中间态，请由财务人员核实到账后密码二次确认一步生效`);
      }
      if (basisType !== "written") {
        throw new BadRequestException(`${fundLinkedFactLabel}禁用纯口头通知，请填写核对文字依据并按书面实收办理`);
      }
      if (entryKind === "original" && !evidenceReference) {
        throw new BadRequestException(`请填写${fundLinkedFactLabel}核对文字依据`);
      }
    }

    if (basisType === "written" && !isFundLinkedCompanyReceipt && !evidenceFileId) {
      throw new BadRequestException("书面依据的上游资金事实必须上传依据文件");
    }
    if (entryKind === "original" && adjustsFactId) {
      throw new BadRequestException("原始上游资金事实不能关联被调整记录");
    }
    if (entryKind !== "original" && !adjustsFactId) {
      throw new BadRequestException("更正、反向或重分类必须关联原上游资金事实");
    }
    if (
      factType === "unreconciled_receipt_difference" &&
      entryKind !== "original"
    ) {
      throw new BadRequestException("待核对到账差额只能追加重分类事实，不能直接覆盖");
    }
    if (companyEntityId && !isFundLinkedCompanyReceipt) {
      throw new BadRequestException("我方公司主体只能用于施工企业向我方拨款或业主直付我方收款事实");
    }
    if (
      factType !== "affiliate_remittance_to_company" &&
      (affiliateCompanyContractId || affiliateSettlementFactId || invoiceRecordId)
    ) {
      throw new BadRequestException("合同、结算和发票链路只能用于施工企业向我方拨款事实");
    }
    if (
      factType === "affiliate_remittance_to_company" &&
      entryKind === "original" &&
      (!companyEntityId || !affiliateCompanyContractId)
    ) {
      throw new BadRequestException(
        "施工企业向我方公司拨款必须指定收款我方公司和对应对上合同"
      );
    }

    const directReceipt = isFundLinkedCompanyReceipt || input.confirmedReceipt === true;
    const directPassword = directReceipt
      ? requiredTrimmed(input.confirmationPassword, "请输入当前登录密码")
      : undefined;
    if (directReceipt) {
      if (
        ![
          "owner_payment_to_affiliate",
          "affiliate_remittance_to_company",
          "owner_payment_to_company"
        ].includes(factType) ||
        basisType !== "written" ||
        (entryKind !== "original" && !(isFundLinkedCompanyReceipt && entryKind === "reversal"))
      ) {
        throw new BadRequestException("直接确认仅用于有书面实际到账依据的原始上游收款");
      }
      if (!this.auth) throw new InternalServerErrorException("到账身份确认服务不可用，请保留资料后重试");
    }

    const requestFingerprint = upstreamFundRequestFingerprint({
      bankObservationReference: bankObservationReference ?? undefined,
      projectId,
      actorUserId,
      ...(directReceipt ? { confirmedReceipt: true } : {}),
      ...(evidenceReference ? { evidenceReference } : {}),
      ...(requestedOpeningTreatment ? { fundOpeningTreatment: requestedOpeningTreatment } : {}),
      ...(input.skipFundBalanceOnCrossCorrection ? { skipFundBalanceOnCrossCorrection: true } : {}),
      ...(optionalTrimmed(input.fundBalanceSkippedReason)
        ? { fundBalanceSkippedReason: optionalTrimmed(input.fundBalanceSkippedReason) }
        : {}),
      factType,
      basisType,
      entryKind,
      adjustsFactId,
      effectDirection,
      occurredAt: occurredAt.toISOString(),
      amountCents: amountCents.toString(),
      counterpartyName,
      deductionCategory,
      upstreamSettlementId,
      companyEntityId,
      affiliateCompanyContractId,
      affiliateSettlementFactId,
      invoiceRecordId,
      evidenceFileId,
      description
    });
    let skipDirectPasswordForReplay = false;
    if (
      directReceipt &&
      typeof (this.prisma as unknown as { userPosition?: { findMany?: unknown } })?.userPosition?.findMany === "function" &&
      typeof (this.prisma as unknown as { projectUpstreamFundFact?: { findUnique?: unknown } })?.projectUpstreamFundFact?.findUnique === "function"
    ) {
      const receiptRoles = await loadActorRoleKeys(this.prisma as unknown as Prisma.TransactionClient, actorUserId, projectId);
      if (isFundLinkedCompanyReceipt) {
        assertUpwardRemittanceActorCanRecord(receiptRoles, {
          entryKind: entryKind as "original" | "reversal",
          openingTreatment: requestedOpeningTreatment,
          factType
        });
      } else if (!receiptRoles.some(role => role === "finance_staff" || role === "finance_director")) {
        throw new ForbiddenException("只有出纳或财务主管可以登记上游实际到账");
      }
      const existing = await this.prisma.projectUpstreamFundFact.findUnique({ where: { idempotencyKey } });
      if (existing) {
        if (existing.projectId !== projectId || existing.recordedByUserId !== actorUserId || existing.requestFingerprint !== requestFingerprint) {
          throw new ConflictException("上游资金登记幂等键已用于不同请求");
        }
        skipDirectPasswordForReplay = true;
      }
    }
    const assertDirectPasswordInTx = directReceipt && !skipDirectPasswordForReplay
      ? typeof (this.auth as unknown as { preparePasswordConfirmation?: unknown }).preparePasswordConfirmation === "function" &&
          typeof (this.auth as unknown as { assertConfirmedPasswordInTransaction?: unknown }).assertConfirmedPasswordInTransaction === "function"
        ? await prepareDeferredOutOfTxPasswordCheck(this.auth!, actorUserId, directPassword!)
        : (await this.auth!.confirmPassword(actorUserId, directPassword!), async () => undefined)
      : null;

    try {
      return await this.prisma.$transaction(async (tx) => {
        if (directReceipt) await lockMasterDataRow(tx, "Project", projectId);
        const receiptRoles = directReceipt ? await loadActorRoleKeys(tx, actorUserId, projectId) : null;
        if (receiptRoles) {
          if (isFundLinkedCompanyReceipt) {
            assertUpwardRemittanceActorCanRecord(receiptRoles, {
              entryKind: entryKind as "original" | "reversal",
              openingTreatment: requestedOpeningTreatment,
              factType
            });
          } else if (!receiptRoles.some(role => role === "finance_staff" || role === "finance_director")) {
            throw new ForbiddenException("只有出纳或财务主管可以登记上游实际到账");
          }
        }
        const existing = await tx.projectUpstreamFundFact.findUnique({
          where: { idempotencyKey }
        });
        if (existing) {
          if (
            existing.projectId !== projectId ||
            existing.recordedByUserId !== actorUserId ||
            existing.requestFingerprint !== requestFingerprint
          ) {
            throw new ConflictException("上游资金登记幂等键已用于不同请求");
          }
          return {
            ...toUpstreamFundFactReadModel(existing),
            settlementCoverage: await upstreamSettlementCoverage(
              tx,
              projectId,
              existing
            )
          };
        }
        if (assertDirectPasswordInTx) {
          await assertDirectPasswordInTx(tx);
        }

        if (!directReceipt) await lockMasterDataRow(tx, "Project", projectId);
        const project = await tx.project.findFirst({
          where: { id: projectId, isActive: true },
          select: {
            id: true,
            contractingMode: true,
            generalContractorCompanyEntityId: true
          }
        });
        if (!project) {
          throw new NotFoundException("项目不存在或已停用，请刷新后重试");
        }
        const isSelfOperatedProject = project.contractingMode === "self_operated";
        if (isSelfOperatedProject && !isOwnerDirectPayment) {
          throw new BadRequestException(SELF_OPERATED_NO_EXTERNAL_AFFILIATE_MESSAGE);
        }
        if (!isSelfOperatedProject && isOwnerDirectPayment) {
          throw new BadRequestException("非自营总包项目不支持登记业主向我方总包公司直接付款");
        }
        if (isOwnerDirectPayment) {
          if (!project.generalContractorCompanyEntityId) {
            throw new BadRequestException("项目缺少自营总包公司配置，请先在项目设置中完成绑定");
          }
          if (
            companyEntityId &&
            companyEntityId !== project.generalContractorCompanyEntityId
          ) {
            throw new BadRequestException("自营总包项目业主直付收款公司必须为项目绑定的自营总包公司");
          }
        }
        const roleKeys = receiptRoles ?? await loadActorRoleKeys(tx, actorUserId, projectId);
        const recordedByRoleKey = isFundLinkedCompanyReceipt
          ? (roleKeys.includes("finance_director")
              ? "finance_director"
              : roleKeys.includes("finance_staff")
                ? "finance_staff"
                : null)
          : roleKeys.includes("comprehensive_director")
            ? "comprehensive_director"
            : roleKeys.includes("finance_director")
              ? "finance_director"
              : directReceipt && roleKeys.includes("finance_staff")
                ? "finance_staff"
                : null;
        if (!recordedByRoleKey) {
          throw new ForbiddenException("只有综合部主管、财务人员或财务主管可以登记上游资金事实");
        }

        let adjustmentTarget: {
          id: string;
          projectId: string;
          factType: string;
          entryKind: string;
          adjustsFactId: string | null;
          status: string;
          amountCents: bigint;
          counterpartyName: string;
          affiliateAssignmentId: string;
          affiliateBusinessPartyVersionId: string;
          upstreamSettlementId: string | null;
          companyEntityId: string | null;
          affiliateCompanyContractId: string | null;
          affiliateSettlementFactId: string | null;
          invoiceRecordId: string | null;
          evidenceReference: string | null;
          fundOpeningTreatment: string | null;
          fundAnchorAsOfDate: string | null;
          fundAccountId: string | null;
          fundRegistrationId: string | null;
          fundSourceBatchId: string | null;
          fundBalanceSkippedReason: string | null;
          occurredAt: Date;
          affiliateNameSnapshot: string;
        } | null = null;
        if (adjustsFactId) {
          await tx.$queryRaw(Prisma.sql`
            SELECT "id"
            FROM "ProjectUpstreamFundFact"
            WHERE "id" = ${adjustsFactId}
              AND "projectId" = ${projectId}
            FOR UPDATE
          `);
          const target = await tx.projectUpstreamFundFact.findFirst({
            where: { id: adjustsFactId, projectId }
          });
          if (!target) {
            throw new NotFoundException("被调整的上游资金事实不存在");
          }
          adjustmentTarget = {
            id: target.id,
            projectId: target.projectId,
            factType: target.factType,
            entryKind: target.entryKind,
            adjustsFactId: target.adjustsFactId,
            status: target.status,
            amountCents: target.amountCents,
            counterpartyName: target.counterpartyName,
            affiliateAssignmentId: target.affiliateAssignmentId,
            affiliateBusinessPartyVersionId: target.affiliateBusinessPartyVersionId,
            upstreamSettlementId: target.upstreamSettlementId,
            companyEntityId: target.companyEntityId,
            affiliateCompanyContractId: target.affiliateCompanyContractId,
            affiliateSettlementFactId: target.affiliateSettlementFactId,
            invoiceRecordId: target.invoiceRecordId,
            evidenceReference: target.evidenceReference,
            fundOpeningTreatment: target.fundOpeningTreatment,
            fundAnchorAsOfDate: target.fundAnchorAsOfDate,
            fundAccountId: target.fundAccountId,
            fundRegistrationId: target.fundRegistrationId,
            fundSourceBatchId: target.fundSourceBatchId,
            fundBalanceSkippedReason: target.fundBalanceSkippedReason,
            occurredAt: target.occurredAt,
            affiliateNameSnapshot: target.affiliateNameSnapshot
          };
          if (
            (factType === "owner_payment_to_affiliate" ||
              factType === "owner_payment_to_company") &&
            target.factType === factType &&
            counterpartyName !== target.counterpartyName
          ) {
            throw new BadRequestException("业主付款更正不得改变原交易对方");
          }
          const existingAdjustments = await tx.projectUpstreamFundFact.findMany({
            where: {
              adjustsFactId,
              status: { in: ["pending_confirm", "confirmed"] }
            },
            select: {
              entryKind: true,
              effectDirection: true,
              amountCents: true
            }
          });
          assertUpstreamFundAdjustment(
            target,
            existingAdjustments,
            { factType, entryKind, effectDirection, amountCents }
          );
          if (
            upstreamSettlementId !== undefined &&
            upstreamSettlementId !== target.upstreamSettlementId
          ) {
            throw new BadRequestException("业主付款更正不得改变原上游结算关联");
          }
        }

        const resolvedUpstreamSettlementId =
          upstreamSettlementId ?? adjustmentTarget?.upstreamSettlementId ?? undefined;
        const resolvedCounterpartyName =
          (factType === "owner_payment_to_affiliate" ||
            factType === "owner_payment_to_company") &&
          adjustmentTarget
            ? adjustmentTarget.counterpartyName
            : counterpartyName;
        if (
          resolvedUpstreamSettlementId &&
          factType !== "owner_payment_to_affiliate" &&
          factType !== "owner_payment_to_company"
        ) {
          throw new BadRequestException("上游结算只能关联业主付款事实");
        }
        if (resolvedUpstreamSettlementId) {
          const settlement = await tx.projectUpstreamSettlement.findFirst({
            where: {
              id: resolvedUpstreamSettlementId,
              projectId,
              status: "confirmed",
              voidedAt: null
            },
            select: { id: true, approvingPartyName: true }
          });
          if (!settlement) {
            throw new BadRequestException("关联上游结算不存在、未确认或不属于当前项目");
          }
          if (settlement.approvingPartyName !== resolvedCounterpartyName) {
            throw new BadRequestException(
              "业主付款对象必须与关联上游结算的审批单位完全一致"
            );
          }
        }

        const affiliate = await readAffiliateSnapshot(tx, {
          projectId: project.id,
          occurredAt,
          assignmentId: adjustmentTarget?.affiliateAssignmentId,
          businessPartyVersionId:
            adjustmentTarget?.affiliateBusinessPartyVersionId
        });

        const remittanceLineage: RemittanceLineage = {
          companyEntityId:
            companyEntityId ??
            adjustmentTarget?.companyEntityId ??
            (isOwnerDirectPayment
              ? (project.generalContractorCompanyEntityId ?? undefined)
              : undefined),
          affiliateCompanyContractId:
            affiliateCompanyContractId ??
            adjustmentTarget?.affiliateCompanyContractId ??
            undefined,
          affiliateSettlementFactId:
            affiliateSettlementFactId ??
            adjustmentTarget?.affiliateSettlementFactId ??
            undefined,
          invoiceRecordId:
            invoiceRecordId ?? adjustmentTarget?.invoiceRecordId ?? undefined
        };
        let remittanceCoverage:
          | Awaited<ReturnType<typeof measureSettlementEffectiveAmountCoverage>>
          | null = null;
        if (factType === "affiliate_remittance_to_company") {
          if (
            !remittanceLineage.companyEntityId ||
            !remittanceLineage.affiliateCompanyContractId
          ) {
            throw new BadRequestException(
              "施工企业向我方公司拨款必须保留收款我方公司和对应对上合同"
            );
          }
          if (adjustmentTarget) {
            const targetLineage = {
              companyEntityId: adjustmentTarget.companyEntityId,
              affiliateCompanyContractId: adjustmentTarget.affiliateCompanyContractId,
              affiliateSettlementFactId: adjustmentTarget.affiliateSettlementFactId,
              invoiceRecordId: adjustmentTarget.invoiceRecordId
            };
            if (
              (companyEntityId && companyEntityId !== targetLineage.companyEntityId) ||
              (affiliateCompanyContractId &&
                affiliateCompanyContractId !== targetLineage.affiliateCompanyContractId) ||
              (affiliateSettlementFactId &&
                affiliateSettlementFactId !== targetLineage.affiliateSettlementFactId) ||
              (invoiceRecordId && invoiceRecordId !== targetLineage.invoiceRecordId)
            ) {
              throw new BadRequestException("拨款更正不得改变合同、结算、发票或我方公司主体");
            }
          }
          const validatedRemittanceLineage = await validateRemittanceLineage(tx, {
            projectId,
            counterpartyName,
            affiliate,
            companyEntityId: remittanceLineage.companyEntityId!,
            affiliateCompanyContractId: remittanceLineage.affiliateCompanyContractId!,
            affiliateSettlementFactId: remittanceLineage.affiliateSettlementFactId,
            invoiceRecordId: remittanceLineage.invoiceRecordId
          });
          remittanceCoverage = validatedRemittanceLineage.settlementLedgerId
            ? await measureSettlementEffectiveAmountCoverage(
                tx,
                projectId,
                validatedRemittanceLineage.settlementLedgerId,
                undefined,
                effectDirection === "decrease" ? -amountCents : amountCents
              )
            : null;
        }
        if (remittanceLineage.companyEntityId) {
          await tx.$queryRaw(Prisma.sql`
            SELECT "id" FROM "Project" WHERE "id" = ${projectId} FOR UPDATE
          `);
          const participant = await tx.projectParticipatingCompany.findFirst({
            where: {
              projectId,
              companyEntityId: remittanceLineage.companyEntityId,
              effectiveFrom: { lte: occurredAt },
              OR: [{ endedAt: null }, { endedAt: { gt: occurredAt } }]
            },
            select: { companyEntityId: true }
          });
          if (!participant) {
            throw new BadRequestException("上游资金指定的我方公司在事实日未参与当前项目");
          }
        }

        const evidence = evidenceFileId
          ? await tx.fileObject.findUnique({
              where: { id: evidenceFileId },
              select: {
                id: true,
                uploadedByUserId: true,
                storageStatus: true,
                contentSha256: true
              }
            })
          : null;
        if (evidenceFileId && !evidence) {
          throw new NotFoundException("上游资金依据文件不存在，请重新上传");
        }
        if (evidence && evidence.uploadedByUserId !== actorUserId) {
          throw new BadRequestException("只能使用本人上传的上游资金依据文件");
        }
        if (
          evidence &&
          (evidence.storageStatus !== "active" ||
            typeof evidence.contentSha256 !== "string" ||
            evidence.contentSha256.length !== 64)
        ) {
          throw new BadRequestException("上游资金依据文件尚未完成有效性校验");
        }

        const now = new Date();
        let remittanceFundLinkage: {
          evidenceReference: string | null;
          fundOpeningTreatment: string | null;
          fundAnchorAsOfDate: string | null;
          fundAccountId: string | null;
          fundRegistrationId: string | null;
          fundSourceBatchId: string | null;
          fundBalanceSkippedReason: string | null;
        } = {
          evidenceReference: evidenceReference ?? null,
          fundOpeningTreatment: null,
          fundAnchorAsOfDate: null,
          fundAccountId: null,
          fundRegistrationId: null,
          fundSourceBatchId: null,
          fundBalanceSkippedReason: null
        };

        const decreasesProjectCashOnRecord =
          isFundLinkedCompanyReceipt && effectDirection === "decrease";
        if (decreasesProjectCashOnRecord) {
          await this.funding.lockFundingContext(tx, projectId);
        }

        if (isFundLinkedCompanyReceipt) {
          const targetCompanyId = remittanceLineage.companyEntityId!;
          if (entryKind === "original") {
            const lockedAccounts = await lockCompanyFundAccountsInOrder(tx, [
              targetCompanyId
            ]);
            const accountState = lockedAccounts.get(targetCompanyId)!;
            const resolvedTreatment = resolveUpwardRemittanceOpeningTreatment({
              occurredAt,
              asOfDate: accountState.currentReg.asOfDate,
              currentBalanceKnown: accountState.currentReg.balanceYuan !== null,
              pendingReview: accountState.pendingReview,
              requestedTreatment: requestedOpeningTreatment,
              requireExplicitSameDateChoice: true,
              factType
            });
            assertUpwardRemittanceActorCanRecord(roleKeys, {
              entryKind: "original",
              openingTreatment: resolvedTreatment,
              factType
            });
            if (resolvedTreatment === "post_opening_add") {
              const credited = await creditAccountForUpwardRemittance({
                tx,
                accountState,
                projectId,
                affiliateName: affiliate.name,
                sourceCounterpartyName: isOwnerDirectPayment
                  ? resolvedCounterpartyName
                  : affiliate.name,
                factType,
                amountCents,
                evidenceReference: evidenceReference!,
                reason:
                  description ??
                  (isOwnerDirectPayment
                    ? `业主直付我方收款（${resolvedCounterpartyName} · ${evidenceReference!}）`
                    : `施工企业向我方转款（${affiliate.name} · ${evidenceReference!}）`),
                actorUserId,
                idempotencyKey,
                now
              });
              remittanceFundLinkage = {
                evidenceReference: evidenceReference!,
                fundOpeningTreatment: "post_opening_add",
                fundAnchorAsOfDate: credited.fundAnchorAsOfDate,
                fundAccountId: credited.fundAccountId,
                fundRegistrationId: credited.fundRegistrationId,
                fundSourceBatchId: credited.fundSourceBatchId,
                fundBalanceSkippedReason: null
              };
            } else {
              remittanceFundLinkage = {
                evidenceReference: evidenceReference!,
                fundOpeningTreatment: "included_in_opening",
                fundAnchorAsOfDate: accountState.currentReg.asOfDate,
                fundAccountId: accountState.accountId,
                fundRegistrationId: null,
                fundSourceBatchId: null,
                fundBalanceSkippedReason: null
              };
            }
          } else {
            const base = adjustmentTarget!;
            const resolvedReversalEvidence =
              evidenceReference ??
              base.evidenceReference ??
              description ??
              `${fundLinkedFactLabel}整笔红冲`;
            const originLinkage = await resolveUpwardRemittanceOriginLinkage(tx, base);
            if (originLinkage.hasLinkedFundHistory) {
              const lockedAccounts = await lockCompanyFundAccountsInOrder(tx, [
                targetCompanyId
              ]);
              const accountState = lockedAccounts.get(targetCompanyId)!;
              const check = await inspectRemittanceBatchAdjustment({
                tx,
                accountState,
                baseFact: base,
                requiredDebitCents: base.amountCents,
                originLinkage
              });
              if (check.crossedCorrection) {
                if (input.skipFundBalanceOnCrossCorrection !== true) {
                  throw new ConflictException({
                    code: CROSS_CORRECTION_CONFIRMATION_REQUIRED_CODE,
                    message: `${check.blockedReason}；如需仅作废业务台账不动当前余额，请勾选跨余额更正确认并填写原因`
                  });
                }
                const skipReason = requiredTrimmed(
                  input.fundBalanceSkippedReason,
                  "跨余额核对更正跳过余额回退时必须填写说明原因"
                );
                remittanceFundLinkage = {
                  evidenceReference: resolvedReversalEvidence,
                  fundOpeningTreatment: "post_opening_add",
                  fundAnchorAsOfDate: accountState.currentReg.asOfDate,
                  fundAccountId: accountState.accountId,
                  fundRegistrationId: null,
                  fundSourceBatchId: null,
                  fundBalanceSkippedReason: skipReason
                };
              } else if (check.blockedReason || !check.descendantBatchId) {
                throw new ConflictException(
                  check.blockedReason ?? "原收款来源批次状态不可红冲"
                );
              } else {
                const debited = await debitAccountForUpwardRemittanceReversal({
                  tx,
                  accountState,
                  baseFact: base,
                  descendantBatchId: check.descendantBatchId,
                  evidenceReference: resolvedReversalEvidence,
                  reason:
                    description ??
                    (isOwnerDirectPayment
                      ? `业主直付我方收款红冲（${resolvedCounterpartyName}）`
                      : `施工企业向我方转款红冲（${affiliate.name}）`),
                  actorUserId,
                  idempotencyKey,
                  now
                });
                remittanceFundLinkage = {
                  evidenceReference: resolvedReversalEvidence,
                  fundOpeningTreatment: "post_opening_add",
                  fundAnchorAsOfDate: debited.fundAnchorAsOfDate,
                  fundAccountId: debited.fundAccountId,
                  fundRegistrationId: debited.fundRegistrationId,
                  fundSourceBatchId: null,
                  fundBalanceSkippedReason: null
                };
              }
            } else {
              remittanceFundLinkage = {
                evidenceReference: resolvedReversalEvidence,
                fundOpeningTreatment:
                  base.fundOpeningTreatment ?? "included_in_opening",
                fundAnchorAsOfDate: base.fundAnchorAsOfDate,
                fundAccountId: base.fundAccountId,
                fundRegistrationId: null,
                fundSourceBatchId: null,
                fundBalanceSkippedReason: null
              };
            }
          }
        }

        const bank = directReceipt && isFundLinkedCompanyReceipt && bankObservationReference
          ? await lockUpstreamRemittanceBankEvent(tx, {
              projectId, bankObservationReference,
              companyEntityId: remittanceLineage.companyEntityId!, amountCents, occurredAt, effectDirection
            })
          : null;
        const signature = directReceipt ? await snapshotApprovalSignature(tx, actorUserId, { required: true }) : null;
        const status = signature ? "confirmed" : factType === "unreconciled_receipt_difference" ? "pending_reconciliation" : "pending_confirm";
        const created = await tx.projectUpstreamFundFact.create({
          data: {
            bankObservationReference: bankObservationReference ?? null,
            projectId,
            factType,
            entryKind,
            adjustsFactId,
            effectDirection,
            occurredAt,
            amountCents,
            counterpartyName: resolvedCounterpartyName,
            basisType,
            deductionCategory,
            upstreamSettlementId: resolvedUpstreamSettlementId,
            companyEntityId: remittanceLineage.companyEntityId,
            affiliateCompanyContractId: remittanceLineage.affiliateCompanyContractId,
            affiliateSettlementFactId: remittanceLineage.affiliateSettlementFactId,
            invoiceRecordId: remittanceLineage.invoiceRecordId,
            affiliateAssignmentId: affiliate.assignmentId,
            affiliateBusinessPartyVersionId: affiliate.businessPartyVersionId,
            affiliateNameSnapshot: affiliate.name,
            description,
            evidenceFileId,
            evidenceReference: remittanceFundLinkage.evidenceReference,
            fundOpeningTreatment: remittanceFundLinkage.fundOpeningTreatment,
            fundAnchorAsOfDate: remittanceFundLinkage.fundAnchorAsOfDate,
            fundAccountId: remittanceFundLinkage.fundAccountId,
            fundRegistrationId: remittanceFundLinkage.fundRegistrationId,
            fundSourceBatchId: remittanceFundLinkage.fundSourceBatchId,
            fundBalanceSkippedReason: remittanceFundLinkage.fundBalanceSkippedReason,
            documentVersion: 1,
            fileContentSha256Snapshot: evidence?.contentSha256 ?? null,
            idempotencyKey,
            requestFingerprint,
            recordedByUserId: actorUserId,
            recordedByRoleKey,
            status,
            ...(signature ? {
              confirmedByUserId: actorUserId,
              confirmedAt: now,
              confirmationActionId: idempotencyKey,
              confirmationSignatureVersionId: signature.versionId,
              confirmationSignatureFileId: signature.fileId,
              confirmationSignatureSha256: signature.sha256
            } : {})
          }
        });

        const entrySnapshot = await this.upstreamFundBusinessEntry.freeze(
          tx,
          actorUserId,
          created
        );

        if (isFundLinkedCompanyReceipt) {
          await enforceUpwardRemittanceConstraintsImmediate(tx);
        }

        if (decreasesProjectCashOnRecord) {
          await this.funding.assertPersistedProjectFundingLedgerCoverage(tx, projectId);
        }

        if (signature) {
          if (bank) {
            await claimContractBankEvent(tx, bank.id, "project_upstream_fund_fact", created.id, actorUserId);
          }
          await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(tx, {
            projectId, sourceType: PROJECT_UPSTREAM_FUND_SOURCE_TYPE, sourceBusinessId: created.id
          }, actorUserId);
          if (isFundLinkedCompanyReceipt) {
            await bumpProjectLedgerWatermarks(tx, [projectId]);
          }
        }
        await this.audit.record(tx, {
          actorUserId,
          action: "project.upstream_fund_fact.record",
          businessType: factType,
          businessId: created.id,
          metadata: {
            projectId,
            factType,
            entryKind,
            adjustsFactId,
            effectDirection,
            amountCents: moneyCentsToApi(amountCents),
            basisType,
            deductionCategory,
            upstreamSettlementId: resolvedUpstreamSettlementId,
            companyEntityId: remittanceLineage.companyEntityId,
            affiliateCompanyContractId: remittanceLineage.affiliateCompanyContractId,
            affiliateSettlementFactId: remittanceLineage.affiliateSettlementFactId,
            invoiceRecordId: remittanceLineage.invoiceRecordId,
            affiliateAssignmentId: affiliate.assignmentId,
            affiliateBusinessPartyVersionId: affiliate.businessPartyVersionId,
            evidenceFileId,
            fileContentSha256Snapshot: evidence?.contentSha256 ?? null,
            ...(signature ? { confirmationSignatureVersionId: signature.versionId, confirmationActionId: idempotencyKey } : {}),
            status
          }
        });
        return {
          ...toUpstreamFundFactReadModel(created),
          entrySnapshot,
          settlementCoverage: settlementCoverageToApi(remittanceCoverage)
        };
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        if (directReceipt) {
          const roles = await loadActorRoleKeys(this.prisma, actorUserId, projectId);
          if (!roles.some(role => role === "finance_staff" || role === "finance_accountant" || role === "finance_director")) {
            throw new ForbiddenException("只有项目财务人员或财务主管可以登记上游实际到账");
          }
          // 综合部主管按 OPS-04 也可登记施工企业已付事实，由权限矩阵兜底。
        }
        const existing = await this.prisma.projectUpstreamFundFact.findUnique({
          where: { idempotencyKey }
        });
        if (
          existing?.projectId === projectId &&
          existing.recordedByUserId === actorUserId &&
          existing.requestFingerprint === requestFingerprint
        ) {
          return {
            ...toUpstreamFundFactReadModel(existing),
            settlementCoverage: await upstreamSettlementCoverage(
              this.prisma,
              projectId,
              existing
            )
          };
        }
        throw new ConflictException("上游资金事实已登记，请刷新台账后核对");
      }
      throw error;
    }
  }

  async getUpstreamFundFactConfirmationCapability(
    projectId: string,
    factId: string,
    actorUserId: string
  ) {
    return getUpstreamFundFactConfirmationCapability({ prisma: this.prisma }, projectId, factId, actorUserId);
  }

  async confirmUpstreamFundFact(
    projectId: string,
    factId: string,
    actorUserId: string,
    input: ConfirmProjectUpstreamFundFactDto,
    now: Date = new Date()
  ) {
    const confirmationPassword = requiredTrimmed(
      input.confirmationPassword,
      "请输入当前登录密码"
    );
    const confirmationActionId = requiredTrimmed(
      input.confirmationActionId,
      "请提供上游资金确认幂等键"
    );
    if (!this.auth) {
      throw new Error("Auth service is required to confirm upstream fund fact");
    }
    let skipPasswordForReplay = false;
    if (
      typeof (this.prisma as unknown as { projectUpstreamFundFact?: { findUnique?: unknown; findFirst?: unknown } })?.projectUpstreamFundFact?.findUnique === "function" &&
      typeof (this.prisma as unknown as { projectUpstreamFundFact?: { findFirst?: unknown } })?.projectUpstreamFundFact?.findFirst === "function" &&
      typeof (this.prisma as unknown as { userPosition?: { findMany?: unknown } })?.userPosition?.findMany === "function"
    ) {
      const replay = await this.prisma.projectUpstreamFundFact.findUnique({
        where: { confirmationActionId }
      });
      if (replay) {
        if (replay.id !== factId || replay.projectId !== projectId || replay.confirmedByUserId !== actorUserId) {
          throw new ConflictException("上游资金确认幂等键已用于不同动作");
        }
        skipPasswordForReplay = true;
      } else {
        const fact = await this.prisma.projectUpstreamFundFact.findFirst({ where: { id: factId, projectId } });
        if (!fact) throw new NotFoundException("上游资金事实不存在");
        if (fact.factType === "unreconciled_receipt_difference") {
          throw new BadRequestException("待核对到账差额不能直接确认成收入或成本");
        }
        if (fact.status !== "pending_confirm") {
          throw new BadRequestException("当前上游资金事实状态不可确认");
        }
        const roleKeys = await loadActorRoleKeys(this.prisma as unknown as Prisma.TransactionClient, actorUserId, projectId);
        const canConfirmWritten = roleKeys.includes("finance_accountant") || roleKeys.includes("finance_director");
        const canConfirmOral = roleKeys.includes("finance_director");
        if (
          fact.factType === "affiliate_remittance_to_company" ||
          fact.factType === "owner_payment_to_company"
        ) {
          assertUpwardRemittanceActorCanConfirm(roleKeys, fact.factType);
        } else if ((fact.basisType === "written" && !canConfirmWritten) || (fact.basisType === "oral" && !canConfirmOral)) {
          throw new ForbiddenException(
            fact.basisType === "oral"
              ? "口头通知必须由财务主管执行独立确认"
              : "只有项目财务人员或财务主管可以确认书面依据资金事实"
          );
        }
      }
    }
    const assertPasswordInTx = skipPasswordForReplay
      ? null
      : typeof (this.auth as unknown as { preparePasswordConfirmation?: unknown }).preparePasswordConfirmation === "function" &&
          typeof (this.auth as unknown as { assertConfirmedPasswordInTransaction?: unknown }).assertConfirmedPasswordInTransaction === "function"
        ? await prepareDeferredOutOfTxPasswordCheck(this.auth, actorUserId, confirmationPassword)
        : (await this.auth.confirmPassword(actorUserId, confirmationPassword), async () => undefined);

    return this.prisma.$transaction(async (tx) => {
      const replay = await tx.projectUpstreamFundFact.findUnique({
        where: { confirmationActionId }
      });
      if (replay) {
        if (
          replay.id !== factId ||
          replay.projectId !== projectId ||
          replay.confirmedByUserId !== actorUserId
        ) {
          throw new ConflictException("上游资金确认幂等键已用于不同动作");
        }
        return {
          ...toUpstreamFundFactReadModel(replay),
          settlementCoverage: await upstreamSettlementCoverage(
            tx,
            projectId,
            replay
          )
        };
      }

      await tx.$queryRaw(Prisma.sql`
        SELECT "id"
        FROM "ProjectUpstreamFundFact"
        WHERE "id" = ${factId}
          AND "projectId" = ${projectId}
        FOR UPDATE
      `);
      const fact = await tx.projectUpstreamFundFact.findFirst({
        where: { id: factId, projectId }
      });
      if (!fact) {
        throw new NotFoundException("上游资金事实不存在");
      }
      if (fact.factType === "unreconciled_receipt_difference") {
        throw new BadRequestException("待核对到账差额不能直接确认成收入或成本");
      }
      if (fact.status !== "pending_confirm") {
        throw new BadRequestException("当前上游资金事实状态不可确认");
      }
      let remittanceCoverage:
        | Awaited<ReturnType<typeof measureSettlementEffectiveAmountCoverage>>
        | null = null;
      if (
        fact.factType === "affiliate_remittance_to_company" &&
        fact.affiliateSettlementFactId
      ) {
        const settlementReference = await locateUpwardRemittanceSettlement(
          tx,
          projectId,
          fact.affiliateSettlementFactId
        );
        if (!settlementReference) {
          throw new BadRequestException("施工企业拨款关联的结算不存在或尚未确认");
        }
        await lockUpwardRemittanceSettlement(
          tx,
          projectId,
          settlementReference,
          lockSettlementLedger
        );
        remittanceCoverage =
          await measureSettlementEffectiveAmountCoverage(
            tx,
            projectId,
            settlementReference.ledgerId
          );
      }

      const roleKeys = await loadActorRoleKeys(tx, actorUserId, projectId);
      const canConfirmWritten =
        roleKeys.includes("finance_accountant") || roleKeys.includes("finance_director");
      const canConfirmOral = roleKeys.includes("finance_director");
      if (
        fact.factType === "affiliate_remittance_to_company" ||
        fact.factType === "owner_payment_to_company"
      ) {
        assertUpwardRemittanceActorCanConfirm(roleKeys, fact.factType);
      } else if (
        (fact.basisType === "written" && !canConfirmWritten) ||
        (fact.basisType === "oral" && !canConfirmOral)
      ) {
        throw new ForbiddenException(
          fact.basisType === "oral"
            ? "口头通知必须由财务主管执行独立确认"
          : "只有项目财务人员或财务主管可以确认书面依据资金事实"
        );
      }
      if (assertPasswordInTx) {
        await assertPasswordInTx(tx);
      } else {
        await this.auth!.confirmPassword(actorUserId, confirmationPassword, tx);
      }

      const decreasesProjectCash =
        (fact.factType === "affiliate_remittance_to_company" ||
          fact.factType === "owner_payment_to_company") &&
        fact.effectDirection === "decrease";
      if (decreasesProjectCash) {
        await this.funding.lockFundingContext(tx, projectId);
      }

      if (
        (fact.factType === "affiliate_remittance_to_company" ||
          fact.factType === "owner_payment_to_company") &&
        fact.bankObservationReference
      ) {
        const bank = await lockUpstreamRemittanceBankEvent(tx, fact);
        await claimContractBankEvent(tx, bank.id, "project_upstream_fund_fact", fact.id, actorUserId);
      }
      const signature = await snapshotApprovalSignature(tx, actorUserId, {
        required: true
      });
      const updated = await tx.projectUpstreamFundFact.updateMany({
        where: {
          id: factId,
          projectId,
          status: "pending_confirm",
          confirmationActionId: null
        },
        data: {
          status: "confirmed",
          confirmedByUserId: actorUserId,
          confirmedAt: now,
          confirmationActionId,
          confirmationSignatureVersionId: signature.versionId,
          confirmationSignatureFileId: signature.fileId,
          confirmationSignatureSha256: signature.sha256
        }
      });
      if (updated.count !== 1) {
        throw new ConflictException("上游资金事实已被其他操作确认，请刷新后核对");
      }
      if (decreasesProjectCash) {
        await this.funding.assertPersistedProjectFundingLedgerCoverage(
          tx,
          projectId
        );
      }
      const confirmed = await tx.projectUpstreamFundFact.findUnique({
        where: { id: factId }
      });
      if (!confirmed) {
        throw new InternalServerErrorException("上游资金确认结果未正确保存，请稍后重试");
      }

      await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
        tx,
        {
          projectId,
          sourceType: PROJECT_UPSTREAM_FUND_SOURCE_TYPE,
          sourceBusinessId: confirmed.id
        },
        actorUserId
      );
      if (confirmed.factType === "affiliate_deduction") {
        // OPS-08：扣费确认时同一事务追加独立成本贡献；上游资金来源本身仍只
        // 减少施工企业持有资金，不产 confirmed_cost（POL-08 口径不变）。
        await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
          tx,
          {
            projectId,
            sourceType: CONSTRUCTION_ENTERPRISE_FEE_SOURCE_TYPE,
            sourceBusinessId: confirmed.id
          },
          actorUserId
        );
      }

      await this.audit.record(tx, {
        actorUserId,
        action: "project.upstream_fund_fact.confirm",
        businessType: confirmed.factType,
        businessId: confirmed.id,
        metadata: {
          projectId,
          factId,
          factType: confirmed.factType,
          entryKind: confirmed.entryKind,
          amountCents: moneyCentsToApi(confirmed.amountCents),
          basisType: confirmed.basisType,
          confirmationActionId,
          confirmationSignatureVersionId: signature.versionId,
          confirmedAt: now.toISOString()
        }
      });
      return {
        ...toUpstreamFundFactReadModel(confirmed),
        settlementCoverage: settlementCoverageToApi(remittanceCoverage)
      };
    });
  }

  async recordProxyPayment(projectId: string, actorUserId: string, input: RecordProjectProxyPaymentDto) {
    return recordProxyPayment(this.dependencies, projectId, actorUserId, input);
  }

  async recordOwnerSettlement(
    projectId: string,
    actorUserId: string,
    input: RecordProjectOwnerSettlementDto
  ) {
    return recordProjectOwnerSettlement(
      {
        audit: this.audit,
        auth: this.auth,
        operatingSources: this.operatingSources,
        prisma: this.prisma,
        upstreamFundBusinessEntry: this.upstreamFundBusinessEntry
      },
      projectId,
      actorUserId,
      input
    );
  }

  async recordOwnerPayment(
    projectId: string,
    actorUserId: string,
    input: RecordProjectOwnerPaymentDto,
    now: Date = new Date()
  ) {
    return recordProjectOwnerPayment(
      {
        audit: this.audit,
        auth: this.auth,
        operatingSources: this.operatingSources,
        prisma: this.prisma,
        upstreamFundBusinessEntry: this.upstreamFundBusinessEntry
      },
      projectId,
      actorUserId,
      input,
      now
    );
  }

  async getOwnerSettlementPaymentOverview(
    projectId: string,
    actorUserId: string
  ) {
    return getOwnerSettlementPaymentOverview(
      { prisma: this.prisma },
      projectId,
      actorUserId
    );
  }

  async recordUpstreamSettlement(
    projectId: string,
    actorUserId: string,
    input: RecordProjectUpstreamSettlementDto
  ) {
    const reportedAmountCents = normalizePositiveMoneyCents(
      input.reportedAmountCents,
      "对上结算报送金额必须大于零"
    );
    const approvedAmountCents = normalizePositiveMoneyCents(
      input.approvedAmountCents,
      "对上结算审定金额必须大于零"
    );
    const settledAt = parseUpstreamSettlementDate(input.settledAt);
    const approvingPartyName = requiredTrimmed(
      input.approvingPartyName,
      "请填写对上结算审定方名称"
    );
    const periodLabel = requiredTrimmed(input.periodLabel, "请填写对上结算期间");
    const isFinal = input.isFinal === true;
    const voucherFileId = requiredTrimmed(input.voucherFileId, "请上传对上结算凭证");
    const description =
      typeof input.description === "string" ? input.description.trim() || undefined : undefined;

    return this.prisma.$transaction(async (tx) => {
      await lockMasterDataRow(tx, "Project", projectId);
        const project = await tx.project.findFirst({
        where: { id: projectId, isActive: true },
        select: { id: true }
      });

      if (!project) {
        throw new NotFoundException("项目不存在或已停用，请刷新后重试");
      }

      const currentAffiliate = await resolveCurrentProjectAffiliate(tx, project.id);

      const voucher = await tx.fileObject.findUnique({
        where: { id: voucherFileId },
        select: {
          id: true,
          uploadedByUserId: true,
          storageStatus: true,
          contentSha256: true
        }
      });

      if (!voucher) {
        throw new NotFoundException("对上结算凭证不存在，请重新上传");
      }

      if (voucher.uploadedByUserId !== actorUserId) {
        throw new BadRequestException("只能使用本人上传的对上结算凭证");
      }
      if (voucher.storageStatus !== "active" || !voucher.contentSha256) {
        throw new BadRequestException("对上结算正式文件尚未完成摘要校验，不能登记");
      }

      const upstreamSettlement = await tx.projectUpstreamSettlement.create({
        data: {
          projectId: project.id,
          settledAt,
          reportedAmountCents,
          approvedAmountCents,
          approvingPartyName,
          periodLabel,
          isFinal,
          affiliateAssignmentId: currentAffiliate.assignmentId,
          affiliateBusinessPartyVersionId: currentAffiliate.businessPartyVersionId,
          affiliateNameSnapshot: currentAffiliate.name,
          description,
          voucherFileId,
          documentVersion: 1,
          fileContentSha256Snapshot: voucher.contentSha256,
          recordedByUserId: actorUserId,
          status: "pending_confirm"
        }
      });

      await this.audit.record(tx, {
        actorUserId,
        action: "project.upstream_settlement.record",
        businessType: "project_upstream_settlement",
        businessId: upstreamSettlement.id,
        metadata: {
          projectId: project.id,
          upstreamSettlementId: upstreamSettlement.id,
          reportedAmountCents: moneyCentsToApi(reportedAmountCents),
          approvedAmountCents: moneyCentsToApi(approvedAmountCents),
          approvingPartyName,
          periodLabel,
          isFinal,
          affiliateAssignmentId: currentAffiliate.assignmentId,
          affiliateBusinessPartyVersionId: currentAffiliate.businessPartyVersionId,
          affiliateNameSnapshot: currentAffiliate.name,
          voucherFileId,
          documentVersion: 1,
          fileContentSha256Snapshot: voucher.contentSha256,
          status: "pending_confirm"
        }
      });

      return toUpstreamSettlementReadModel(upstreamSettlement);
    });
  }

  async confirmUpstreamSettlement(
    projectId: string,
    upstreamSettlementId: string,
    actorUserId: string,
    input: ConfirmProjectUpstreamSettlementDto,
    now: Date = new Date()
  ) {
    const confirmationPassword = requiredTrimmed(
      input.confirmationPassword,
      "请输入当前登录密码"
    );
    if (!this.auth) {
      throw new Error("Auth service is required to confirm upstream settlement");
    }
    if (typeof (this.prisma as unknown as { projectUpstreamSettlement?: { findFirst?: unknown } })?.projectUpstreamSettlement?.findFirst === "function") {
      const target = await this.prisma.projectUpstreamSettlement.findFirst({
        where: { id: upstreamSettlementId, projectId, status: "pending_confirm", voidedAt: null },
        select: { id: true }
      });
      if (!target) {
        throw new BadRequestException("当前上游结算状态不可确认");
      }
    }
    const assertPasswordInTx =
      typeof (this.auth as unknown as { preparePasswordConfirmation?: unknown }).preparePasswordConfirmation === "function" &&
      typeof (this.auth as unknown as { assertConfirmedPasswordInTransaction?: unknown }).assertConfirmedPasswordInTransaction === "function"
        ? await prepareDeferredOutOfTxPasswordCheck(this.auth, actorUserId, confirmationPassword)
        : (await this.auth.confirmPassword(actorUserId, confirmationPassword), async () => undefined);

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`
        SELECT "id"
        FROM "ProjectUpstreamSettlement"
        WHERE "id" = ${upstreamSettlementId}
          AND "projectId" = ${projectId}
        FOR UPDATE
      `);
      const existing = await tx.projectUpstreamSettlement.findFirst?.({
        where: { id: upstreamSettlementId, projectId, status: "pending_confirm", voidedAt: null },
        select: { id: true }
      });
      if (existing === null) {
        throw new BadRequestException("当前上游结算状态不可确认");
      }
      await assertPasswordInTx(tx);
      const signature = await snapshotApprovalSignature(tx, actorUserId, {
        required: true
      });
      const updated = await tx.projectUpstreamSettlement.updateMany({
        where: {
          id: upstreamSettlementId,
          projectId,
          status: "pending_confirm",
          voidedAt: null
        },
        data: {
          status: "confirmed",
          confirmedByUserId: actorUserId,
          confirmedAt: now,
          confirmationSignatureVersionId: signature.versionId,
          confirmationSignatureFileId: signature.fileId,
          confirmationSignatureSha256: signature.sha256
        }
      });
      if (updated.count !== 1) {
        throw new BadRequestException("当前上游结算状态不可确认");
      }
      const confirmed = await tx.projectUpstreamSettlement.findUnique({
        where: { id: upstreamSettlementId }
      });
      if (!confirmed) {
        throw new InternalServerErrorException("上游结算确认结果未正确保存，请稍后重试");
      }
      await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
        tx,
        {
          projectId,
          sourceType: PROJECT_UPSTREAM_SETTLEMENT_SOURCE_TYPE,
          sourceBusinessId: confirmed.id
        },
        actorUserId
      );
      await this.audit.record(tx, {
        actorUserId,
        action: "project.upstream_settlement.confirm",
        businessType: "project_upstream_settlement",
        businessId: confirmed.id,
        metadata: {
          projectId,
          upstreamSettlementId: confirmed.id,
          documentVersion: confirmed.documentVersion,
          fileContentSha256Snapshot: confirmed.fileContentSha256Snapshot,
          confirmationSignatureVersionId: signature.versionId,
          confirmedAt: now.toISOString()
        }
      });
      return toUpstreamSettlementReadModel(confirmed);
    });
  }

  async recordOwnerContract(
    projectId: string,
    actorUserId: string,
    input: RecordProjectOwnerContractDto
  ) {
    const ownerName = requiredTrimmed(input.ownerName, "请填写业主名称");
    const contractName = requiredTrimmed(input.contractName, "请填写业主主合同名称");
    const contractCode = requiredTrimmed(input.contractCode, "请填写业主主合同编号");
    const signedAt = parseOwnerContractDate(input.signedAt);
    const amountNature = input.amountNature ?? "fixed";
    if (amountNature !== "fixed" && amountNature !== "uncapped") {
      throw new BadRequestException("业主主合同金额性质不正确");
    }
    if (amountNature === "uncapped" && input.amountCents !== undefined) {
      throw new BadRequestException("未约定总额的业主主合同不能填写固定合同金额");
    }
    if (amountNature === "fixed" && input.estimatedAmountCents !== undefined) {
      throw new BadRequestException("固定总价业主主合同不需要填写预估参考金额");
    }
    const amountCents =
      amountNature === "fixed"
        ? normalizePositiveMoneyCents(
            input.amountCents,
            "业主主合同金额必须大于零"
          )
        : null;
    const estimatedAmountCents =
      amountNature === "uncapped" && input.estimatedAmountCents !== undefined
        ? normalizePositiveMoneyCents(
            input.estimatedAmountCents,
            "业主主合同预估参考金额必须大于零"
          )
        : null;
    const taxRateBps = normalizeRequiredBps(
      input.taxRateBps,
      "业主主合同税率必须是 0 到 10000 之间的整数"
    );
    const pricingMethod = requiredTrimmed(input.pricingMethod, "请填写业主主合同计价方式");
    const paymentTermsSummary = requiredTrimmed(
      input.paymentTermsSummary,
      "请填写业主主合同付款条款摘要"
    );
    const retentionSummary = requiredTrimmed(
      input.retentionSummary,
      "请填写业主主合同质保金摘要"
    );
    const fileId = requiredTrimmed(input.fileId, "请上传业主主合同文件");
    const confirmImmediately = input.confirmImmediately === true;
    const immediatePassword = confirmImmediately
      ? requiredTrimmed(input.confirmationPassword, "主管自录自认必须输入当前登录密码")
      : undefined;
    const immediateSelfConfirmReason = confirmImmediately
      ? requiredTrimmed(input.selfConfirmReason, "合同部主管自录自认必须填写自确认说明")
      : undefined;
    if (confirmImmediately) {
      if (!this.auth) {
        throw new InternalServerErrorException("登录密码校验服务不可用，请稍后重试");
      }
      if (
        typeof (this.prisma as unknown as { project?: { findFirst?: unknown } })?.project?.findFirst === "function" &&
        typeof (this.prisma as unknown as { userPosition?: { findMany?: unknown } })?.userPosition?.findMany === "function"
      ) {
        const preProject = await this.prisma.project.findFirst({ where: { id: projectId, isActive: true }, select: { id: true } });
        if (!preProject) throw new NotFoundException("项目不存在或已停用，请刷新后重试");
        const preRole = await resolveOwnerContractRecorderRole(this.prisma as unknown as Prisma.TransactionClient, actorUserId, preProject.id);
        if (preRole !== "contract_director") {
          throw new ForbiddenException("只有合同部主管可以保存并立即自确认业主主合同");
        }
      }
    }
    const assertPasswordInTx = confirmImmediately
      ? typeof (this.auth as unknown as { preparePasswordConfirmation?: unknown }).preparePasswordConfirmation === "function" &&
          typeof (this.auth as unknown as { assertConfirmedPasswordInTransaction?: unknown }).assertConfirmedPasswordInTransaction === "function"
        ? await prepareDeferredOutOfTxPasswordCheck(this.auth!, actorUserId, immediatePassword!)
        : (await this.auth!.confirmPassword(actorUserId, immediatePassword!), async () => undefined)
      : null;

    try {
      const recorded = await this.prisma.$transaction(async (tx) => {
        await lockMasterDataRow(tx, "Project", projectId);
        const project = await tx.project.findFirst({
          where: { id: projectId, isActive: true },
          select: {
            id: true,
            contractingMode: true,
            generalContractorCompanyEntityId: true,
            generalContractorCompanyEntityVersionId: true
          }
        });

        if (!project) {
          throw new NotFoundException("项目不存在或已停用，请刷新后重试");
        }

        const isSelfOperated = project.contractingMode === "self_operated";
        let affiliate: Awaited<ReturnType<typeof resolveCurrentProjectAffiliate>> | null = null;
        let generalContractorSnapshot: {
          companyEntityId: string;
          companyEntityVersionId: string;
          name: string;
          creditCode: string | null;
        } | null = null;
        if (isSelfOperated) {
          if (
            !project.generalContractorCompanyEntityId ||
            !project.generalContractorCompanyEntityVersionId
          ) {
            throw new BadRequestException("项目缺少自营总包公司配置，请先在项目设置中完成绑定");
          }
          const anchor =
            typeof tx.projectAffiliateAssignment?.findFirst === "function"
              ? await tx.projectAffiliateAssignment.findFirst({
                  where: {
                    projectId: project.id,
                    endedAt: null,
                    assignmentKind: "self_operated_anchor"
                  },
                  orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }],
                  select: {
                    affiliateNameSnapshot: true,
                    affiliateCreditCodeSnapshot: true
                  }
                })
              : null;
          if (anchor) {
            generalContractorSnapshot = {
              companyEntityId: project.generalContractorCompanyEntityId,
              companyEntityVersionId: project.generalContractorCompanyEntityVersionId,
              name: anchor.affiliateNameSnapshot,
              creditCode: anchor.affiliateCreditCodeSnapshot
            };
          } else if (typeof tx.companyEntityVersion?.findUnique === "function") {
            const companyVersion = await tx.companyEntityVersion.findUnique({
              where: { id: project.generalContractorCompanyEntityVersionId },
              select: { name: true, unifiedSocialCreditCode: true }
            });
            if (companyVersion) {
              generalContractorSnapshot = {
                companyEntityId: project.generalContractorCompanyEntityId,
                companyEntityVersionId: project.generalContractorCompanyEntityVersionId,
                name: companyVersion.name,
                creditCode: companyVersion.unifiedSocialCreditCode ?? null
              };
            }
          }
          if (!generalContractorSnapshot) {
            throw new BadRequestException("项目自营总包公司版本信息不存在，请刷新后重试");
          }
        } else {
          affiliate = await resolveCurrentProjectAffiliate(tx, project.id);
        }

        const existing = await tx.projectOwnerContract.findFirst({
          where: {
            projectId: project.id,
            contractCode,
            voidedAt: null,
            status: { in: ["pending_confirm", "effective"] }
          },
          select: { id: true }
        });

        if (existing) {
          throw new BadRequestException("业主主合同编号已存在");
        }

        const existingFile = await tx.projectOwnerContract.findFirst({
          where: {
            fileId,
            voidedAt: null,
            status: { in: ["pending_confirm", "effective"] }
          },
          select: { id: true }
        });

        if (existingFile) {
          throw new BadRequestException("该业主主合同文件已登记");
        }

        const file = await tx.fileObject.findUnique({
          where: { id: fileId },
          select: {
            id: true,
            uploadedByUserId: true,
            storageStatus: true,
            contentSha256: true
          }
        });

        if (!file) {
          throw new NotFoundException("业主主合同文件不存在，请重新上传");
        }

        if (file.uploadedByUserId !== actorUserId) {
          throw new BadRequestException("只能使用本人上传的业主主合同文件");
        }
        if (file.storageStatus !== "active" || !file.contentSha256) {
          throw new BadRequestException("业主主合同正式文件尚未完成摘要校验，不能登记");
        }

        const recordedByRoleKey = await resolveOwnerContractRecorderRole(tx, actorUserId, project.id);
        if (confirmImmediately && recordedByRoleKey !== "contract_director") {
          throw new ForbiddenException("只有合同部主管可以保存并立即自确认业主主合同");
        }
        if (assertPasswordInTx) {
          await assertPasswordInTx(tx);
        }

        const ownerContract = await tx.projectOwnerContract.create({
          data: {
            projectId: project.id,
            ownerName,
            contractName,
            contractCode,
            signedAt,
            ...(input.amountNature !== undefined ? { amountNature } : {}),
            amountCents,
            ...(estimatedAmountCents !== null ? { estimatedAmountCents } : {}),
            taxRateBps,
            pricingMethod,
            paymentTermsSummary,
            retentionSummary,
            ...(generalContractorSnapshot
              ? {
                  affiliateAssignmentId: null,
                  affiliateBusinessPartyVersionId: null,
                  affiliateNameSnapshot: null,
                  affiliateCreditCodeSnapshot: null,
                  generalContractorCompanyEntityId: generalContractorSnapshot.companyEntityId,
                  generalContractorCompanyEntityVersionId:
                    generalContractorSnapshot.companyEntityVersionId,
                  generalContractorNameSnapshot: generalContractorSnapshot.name,
                  generalContractorCreditCodeSnapshot: generalContractorSnapshot.creditCode
                }
              : {
                  affiliateAssignmentId: affiliate!.assignmentId,
                  affiliateBusinessPartyVersionId: affiliate!.businessPartyVersionId,
                  affiliateNameSnapshot: affiliate!.name,
                  affiliateCreditCodeSnapshot: affiliate!.unifiedSocialCreditCode
                }),
            fileId,
            documentVersion: 1,
            fileContentSha256Snapshot: file.contentSha256,
            recordedByUserId: actorUserId,
            ...(recordedByRoleKey ? { recordedByRoleKey } : {}),
            status: "pending_confirm"
          }
        });

        await this.audit.record(tx, {
          actorUserId,
          action: "project.owner_contract.record",
          businessType: "project_owner_contract",
          businessId: ownerContract.id,
          metadata: {
            projectId: project.id,
            ownerContractId: ownerContract.id,
            amountNature,
            amountCents: amountCents === null ? null : moneyCentsToApi(amountCents),
            estimatedAmountCents:
              estimatedAmountCents === null ? null : moneyCentsToApi(estimatedAmountCents),
            ownerName,
            contractName,
            contractCode,
            ...(generalContractorSnapshot
              ? {
                  affiliateAssignmentId: null,
                  affiliateBusinessPartyVersionId: null,
                  affiliateNameSnapshot: null,
                  generalContractorCompanyEntityId: generalContractorSnapshot.companyEntityId,
                  generalContractorCompanyEntityVersionId:
                    generalContractorSnapshot.companyEntityVersionId,
                  generalContractorNameSnapshot: generalContractorSnapshot.name
                }
              : {
                  affiliateAssignmentId: affiliate!.assignmentId,
                  affiliateBusinessPartyVersionId: affiliate!.businessPartyVersionId,
                  affiliateNameSnapshot: affiliate!.name
                }),
            fileId,
            documentVersion: 1,
            fileContentSha256Snapshot: file.contentSha256,
            ...(recordedByRoleKey ? { recordedByRoleKey } : {})
          }
        });

        return toOwnerContractReadModel(ownerContract);
      });
      if (confirmImmediately && recorded.status === "pending_confirm") {
        return await this.confirmOwnerContract(projectId, recorded.id, actorUserId, {
          confirmationPassword: immediatePassword!,
          selfConfirmReason: immediateSelfConfirmReason!
        });
      }
      return recorded;
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new BadRequestException("当前项目已存在相同的业主主合同");
      }
      throw error;
    }
  }

  async confirmOwnerContract(
    projectId: string,
    ownerContractId: string,
    actorUserId: string,
    input: ConfirmProjectOwnerContractDto
  ) {
    const confirmationPassword = requiredTrimmed(
      input.confirmationPassword,
      "请输入当前登录密码"
    );

    if (!this.auth) {
      throw new Error("Auth service is required to confirm project owner contract");
    }
    if (typeof (this.prisma as unknown as { projectOwnerContract?: { findFirst?: unknown } })?.projectOwnerContract?.findFirst === "function") {
      const existingBeforeConfirm = await this.prisma.projectOwnerContract.findFirst({
        where: { id: ownerContractId, projectId, status: "pending_confirm", voidedAt: null },
        select: { id: true, recordedByUserId: true }
      });
      if (!existingBeforeConfirm) {
        throw new BadRequestException("当前业主主合同状态不可确认");
      }
      if (existingBeforeConfirm.recordedByUserId === actorUserId) {
        requiredTrimmed(input.selfConfirmReason, "合同部主管自录自认必须填写自确认说明");
      }
    }
    const assertPasswordInTx =
      typeof (this.auth as unknown as { preparePasswordConfirmation?: unknown }).preparePasswordConfirmation === "function" &&
      typeof (this.auth as unknown as { assertConfirmedPasswordInTransaction?: unknown }).assertConfirmedPasswordInTransaction === "function"
        ? await prepareDeferredOutOfTxPasswordCheck(this.auth, actorUserId, confirmationPassword)
        : (await this.auth.confirmPassword(actorUserId, confirmationPassword), async () => undefined);

    return this.prisma.$transaction(async (tx) => {
      const confirmedAt = new Date();
      await tx.$queryRaw(Prisma.sql`
        SELECT "id"
        FROM "Project"
        WHERE "id" = ${projectId}
        FOR UPDATE
      `);
      const existingBeforeConfirm =
        typeof tx.projectOwnerContract.findFirst === "function"
          ? await tx.projectOwnerContract.findFirst({
              where: { id: ownerContractId, projectId, status: "pending_confirm", voidedAt: null },
              select: { id: true, recordedByUserId: true }
            })
          : null;
      const isSelfConfirm = existingBeforeConfirm?.recordedByUserId === actorUserId;
      const selfConfirmReason = isSelfConfirm
        ? requiredTrimmed(
            input.selfConfirmReason,
            "合同部主管自录自认必须填写自确认说明"
          )
        : null;
      await assertPasswordInTx(tx);
      const updated = await tx.projectOwnerContract.updateMany({
        where: {
          id: ownerContractId,
          projectId,
          status: "pending_confirm",
          voidedAt: null
        },
        data: {
          status: "effective",
          confirmedByUserId: actorUserId,
          confirmedAt,
          ...(isSelfConfirm ? { selfConfirmed: true, selfConfirmReason } : {})
        }
      });

      if (updated.count !== 1) {
        throw new BadRequestException("当前业主主合同状态不可确认");
      }

      const confirmed = await tx.projectOwnerContract.findUnique({
        where: { id: ownerContractId }
      });
      if (!confirmed) {
        throw new InternalServerErrorException("业主主合同确认结果未正确保存，请稍后重试");
      }

      await this.audit.record(tx, {
        actorUserId,
        action: "project.owner_contract.confirm",
        businessType: "project_owner_contract",
        businessId: confirmed.id,
        metadata: {
          projectId,
          ownerContractId: confirmed.id,
          amountCents: confirmed.amountCents === null ? null : projectMoneyToApi(confirmed.amountCents),
          documentVersion: confirmed.documentVersion,
          fileContentSha256Snapshot: confirmed.fileContentSha256Snapshot,
          confirmedByUserId: actorUserId,
          confirmedAt: confirmedAt.toISOString(),
          ...(isSelfConfirm
            ? { selfConfirmed: true, selfConfirmReason, auditTag: "主管自录自认" }
            : {})
        }
      });

      return toOwnerContractReadModel(confirmed);
    });
  }

  async requestSettlementExceptionQuota(
    projectId: string,
    actorUserId: string,
    input: RequestSettlementExceptionQuotaDto
  ) {
    const contractId = requiredTrimmed(input.contractId, "请选择结算例外额度关联合同");
    const amountCents = normalizePositiveMoneyCents(
      input.amountCents,
      "结算例外额度必须大于零"
    );
    const reason = requiredTrimmed(input.reason, "请填写结算例外额度申请原因");
    const validUntil = parseFutureDate(
      input.validUntil,
      "结算例外额度有效期不正确，请重新选择",
      "结算例外额度有效期必须晚于当前时间"
    );
    const attachmentFileId = requiredTrimmed(
      input.attachmentFileId,
      "请上传结算例外额度附件"
    );

    let noticeQueued = false;
    const result = await this.prisma.$transaction(async (tx) => {
      const [project, contract, file] = await Promise.all([
        tx.project.findFirst({
          where: { id: projectId, isActive: true },
          select: { id: true }
        }),
        tx.contract.findFirst({
          where: { id: contractId, projectId, voidedAt: null },
          select: { id: true }
        }),
        tx.fileObject.findUnique({
          where: { id: attachmentFileId },
          select: { id: true, uploadedByUserId: true }
        })
      ]);

      if (!project) {
        throw new NotFoundException("项目不存在或已停用，请刷新后重试");
      }
      if (!contract) {
        throw new NotFoundException("关联合同不存在或不属于当前项目，请重新选择");
      }
      if (!file) {
        throw new NotFoundException("结算例外额度附件不存在，请重新上传");
      }
      if (file.uploadedByUserId !== actorUserId) {
        throw new BadRequestException("只能使用申请人本人上传的结算例外额度附件");
      }

      const quota = await tx.projectSettlementExceptionQuota.create({
        data: {
          projectId: project.id,
          contractId: contract.id,
          amountCents,
          reason,
          validUntil,
          attachmentFileId,
          requestedByUserId: actorUserId,
          status: "approval_pending"
        }
      });

      const round = await tx.approvalInstance.create({
        data: {
          flowType: "settlement_exception_quota.approve",
          businessType: "project_settlement_exception_quota",
          businessId: quota.id,
          status: "in_progress",
          currentNodeIndex: 0,
          frozenNodes: SETTLEMENT_EXCEPTION_QUOTA_APPROVAL_NODES as unknown as Prisma.InputJsonValue,
          applicantUserId: actorUserId
        }
      });

      await this.audit.record(tx, {
        actorUserId,
        action: "project.settlement_exception_quota.request",
        businessType: "project_settlement_exception_quota",
        businessId: quota.id,
        metadata: {
          projectId: project.id,
          contractId: contract.id,
          amountCents: moneyCentsToApi(amountCents),
          validUntil: validUntil.toISOString(),
          attachmentFileId
        }
      });

      noticeQueued = await this.approvalNotifications?.queue(tx, round.id, actorUserId) ?? false;
      return toSettlementExceptionQuotaReadModel(quota);
    });
    if (noticeQueued) void this.approvalNotifications?.afterCommit();
    return result;
  }

  async reviewSettlementExceptionQuota(
    projectId: string,
    quotaId: string,
    actorUserId: string,
    input: ReviewSettlementExceptionQuotaDto
  ) {
    if (
      !["approve", "reject", "return_to_previous", "reject_previous"].includes(
        input.decision
      )
    ) {
      throw new BadRequestException("结算例外额度审批动作无效");
    }
    const isReturnToPrevious =
      input.decision === "return_to_previous" || input.decision === "reject_previous";
    if (isReturnToPrevious && !input.comment?.trim()) {
      throw new BadRequestException("退回上一节点时必须填写审批意见");
    }
    const confirmationPassword = requiredTrimmed(
      input.confirmationPassword,
      "请输入当前登录密码"
    );
    if (!this.auth) {
      throw new Error("Auth service is required to review settlement exception quota");
    }
    if (
      typeof (this.prisma as unknown as { projectSettlementExceptionQuota?: { findFirst?: unknown } })?.projectSettlementExceptionQuota?.findFirst === "function" &&
      typeof (this.prisma as unknown as { approvalInstance?: { findFirst?: unknown } })?.approvalInstance?.findFirst === "function" &&
      typeof (this.prisma as unknown as { userPosition?: { findMany?: unknown } })?.userPosition?.findMany === "function"
    ) {
      const quota = await this.prisma.projectSettlementExceptionQuota.findFirst({
        where: { id: quotaId, projectId }
      });
      if (!quota) throw new NotFoundException("结算例外额度申请不存在");
      if (quota.status !== "approval_pending") throw new BadRequestException("当前结算例外额度状态不可审批");
      const instance = await this.prisma.approvalInstance.findFirst({
        where: {
          businessType: "project_settlement_exception_quota",
          businessId: quota.id,
          flowType: "settlement_exception_quota.approve",
          status: "in_progress"
        }
      });
      if (!instance) throw new BadRequestException("结算例外额度审批流程不存在");
      const nodes = instance.frozenNodes as unknown as SettlementExceptionQuotaApprovalNode[];
      const currentNode = nodes[instance.currentNodeIndex];
      if (!currentNode) throw new BadRequestException("结算例外额度当前审批节点不存在");
      const actorRoleKeys = await loadActorRoleKeys(this.prisma as unknown as Prisma.TransactionClient, actorUserId, quota.projectId);
      const approvedRoleKey = currentNode.roleKeys.find((role) => actorRoleKeys.includes(role));
      if (!approvedRoleKey) throw new BadRequestException("当前账号不能审批结算例外额度");
    }
    const assertPasswordInTx =
      typeof (this.auth as unknown as { preparePasswordConfirmation?: unknown }).preparePasswordConfirmation === "function" &&
      typeof (this.auth as unknown as { assertConfirmedPasswordInTransaction?: unknown }).assertConfirmedPasswordInTransaction === "function"
        ? await prepareDeferredOutOfTxPasswordCheck(this.auth, actorUserId, confirmationPassword)
        : (await this.auth.confirmPassword(actorUserId, confirmationPassword), async () => undefined);

    let noticeQueued = false;
    const result = await this.prisma.$transaction(async (tx) => {
      await this.lockActiveProjectForSettlementExceptionQuota(tx, projectId);
      const quota = await this.lockSettlementExceptionQuotaRow(tx, projectId, quotaId);
      if (!quota) {
        throw new NotFoundException("结算例外额度申请不存在");
      }
      if (quota.status !== "approval_pending") {
        throw new BadRequestException("当前结算例外额度状态不可审批");
      }

      await this.lockSettlementExceptionQuotaApprovalInstances(tx, quota.id);
      const instance = await tx.approvalInstance.findFirst({
        where: {
          businessType: "project_settlement_exception_quota",
          businessId: quota.id,
          flowType: "settlement_exception_quota.approve",
          status: "in_progress"
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }]
      });
      if (!instance) {
        throw new BadRequestException("结算例外额度审批流程不存在");
      }

      const nodes = instance.frozenNodes as unknown as SettlementExceptionQuotaApprovalNode[];
      const currentNode = nodes[instance.currentNodeIndex];
      if (!currentNode) {
        throw new BadRequestException("结算例外额度当前审批节点不存在");
      }

      const actorRoleKeys = await loadActorRoleKeys(tx, actorUserId, quota.projectId);
      const approvedRoleKey = currentNode.roleKeys.find((role) => actorRoleKeys.includes(role));
      if (!approvedRoleKey) {
        throw new BadRequestException("当前账号不能审批结算例外额度");
      }
      await assertPasswordInTx(tx);

      if (isReturnToPrevious) {
        if (instance.currentNodeIndex === 0) {
          throw new BadRequestException("当前已经是第一个审批节点，不能退回上一节点");
        }
        const previousNodeIndex = instance.currentNodeIndex - 1;
        const nextNodes = nodes.map((node, idx) =>
          idx === previousNodeIndex || idx === instance.currentNodeIndex
            ? { ...node, approvedRoleKeys: [] }
            : node
        );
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
            action: "return_to_previous",
            actorUserId,
            approvedRoleKey,
            comment: input.comment?.trim() || undefined,
            metadata: {
              nodeIndex: instance.currentNodeIndex,
              returnToNodeIndex: previousNodeIndex
            }
          }
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "project.settlement_exception_quota.return_to_previous",
          businessType: "project_settlement_exception_quota",
          businessId: quota.id,
          metadata: {
            projectId: quota.projectId,
            contractId: quota.contractId,
            fromNodeIndex: instance.currentNodeIndex,
            toNodeIndex: previousNodeIndex,
            nodeName: currentNode.name
          }
        });
        noticeQueued = await this.approvalNotifications?.queue(tx, instance.id, actorUserId) ?? false;
        return toSettlementExceptionQuotaReadModel(quota);
      }

      if (input.decision === "reject") {
        const rejected = await tx.projectSettlementExceptionQuota.update({
          where: { id: quota.id },
          data: { status: "rejected" }
        });
        await tx.approvalInstance.update({
          where: { id: instance.id },
          data: { status: "rejected" }
        });
        await tx.approvalActionLog.create({
          data: {
            approvalInstanceId: instance.id,
            action: "reject",
            actorUserId,
            comment: input.comment?.trim() || undefined
          }
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "project.settlement_exception_quota.reject",
          businessType: "project_settlement_exception_quota",
          businessId: quota.id,
          metadata: {
            projectId: quota.projectId,
            contractId: quota.contractId,
            nodeName: currentNode.name
          }
        });
        noticeQueued = await this.approvalNotifications?.queue(tx, instance.id, actorUserId, true) ?? false;
        return toSettlementExceptionQuotaReadModel(rejected);
      }

      const nextNodes = [...nodes];
      const nextNode = {
        ...currentNode,
        approvedRoleKeys: [...new Set([...(currentNode.approvedRoleKeys ?? []), approvedRoleKey])]
      };
      nextNodes[instance.currentNodeIndex] = nextNode;
      const nextNodeIndex = instance.currentNodeIndex + 1;
      const flowCompleted = nextNodeIndex >= nextNodes.length;
      const approvedAt = flowCompleted ? new Date() : undefined;
      const updated = await tx.projectSettlementExceptionQuota.update({
        where: { id: quota.id },
        data: flowCompleted
          ? {
              status: "approved",
              approvedByUserId: actorUserId,
              approvedAt
            }
          : { status: "approval_pending" }
      });
      await tx.approvalInstance.update({
        where: { id: instance.id },
        data: {
          currentNodeIndex: nextNodeIndex,
          frozenNodes: nextNodes as unknown as Prisma.InputJsonValue,
          status: flowCompleted ? "approved" : "in_progress"
        }
      });
      await tx.approvalActionLog.create({
        data: {
          approvalInstanceId: instance.id,
          action: "approve",
          actorUserId,
          comment: input.comment?.trim() || undefined
        }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "project.settlement_exception_quota.approve",
        businessType: "project_settlement_exception_quota",
        businessId: quota.id,
        metadata: {
          projectId: quota.projectId,
          contractId: quota.contractId,
          nodeName: currentNode.name,
          flowCompleted
        }
      });

      if (!flowCompleted) noticeQueued = await this.approvalNotifications?.queue(tx, instance.id, actorUserId) ?? false;
      return toSettlementExceptionQuotaReadModel(updated);
    });
    if (noticeQueued) void this.approvalNotifications?.afterCommit();
    return result;
  }

  async listSettlementExceptionQuotas(projectId: string, actorUserId: string) {
    return this.prisma.$transaction(async (tx) => {
      const project = await tx.project.findFirst({
        where: { id: projectId, isActive: true },
        select: { id: true }
      });
      if (!project) {
        throw new NotFoundException("项目不存在或已停用");
      }
      const quotas = await tx.projectSettlementExceptionQuota.findMany({
        where: { projectId: project.id },
        orderBy: [{ createdAt: "desc" }, { id: "asc" }]
      });
      const pendingIds = quotas
        .filter((item) => item.status === "approval_pending")
        .map((item) => item.id);
      const instances =
        pendingIds.length && typeof tx.approvalInstance?.findMany === "function"
          ? await tx.approvalInstance.findMany({
              where: {
                businessType: "project_settlement_exception_quota",
                flowType: "settlement_exception_quota.approve",
                businessId: { in: pendingIds },
                status: { in: ["in_progress", "approval_pending"] }
              },
              orderBy: [{ createdAt: "desc" }, { id: "desc" }]
            })
          : [];
      const activeByQuotaId = new Map<string, (typeof instances)[number]>();
      for (const instance of instances) {
        if (!activeByQuotaId.has(instance.businessId)) {
          activeByQuotaId.set(instance.businessId, instance);
        }
      }
      const approvedIds = await findApprovalInstanceIdsWithApprovals(tx, [
        ...activeByQuotaId.values()
      ]);
      return quotas.map((quota) => {
        const activeInstance = activeByQuotaId.get(quota.id) ?? null;
        const isRequester = quota.requestedByUserId === actorUserId;
        return {
          ...toSettlementExceptionQuotaReadModel(quota),
          approvalInstanceId: activeInstance?.id ?? null,
          canWithdrawApproval:
            quota.status === "approval_pending" &&
            isRequester &&
            Boolean(activeInstance) &&
            !approvedIds.has(activeInstance!.id),
          canEditDraft: quota.status === "draft" && isRequester,
          canResubmit: quota.status === "draft" && isRequester,
          canAbandonDraft: quota.status === "draft" && isRequester
        };
      });
    });
  }

  async withdrawSettlementExceptionQuotaById(
    quotaId: string,
    actorUserId: string,
    input: WithdrawProjectQuotaDto = {}
  ) {
    const quota = await this.prisma.projectSettlementExceptionQuota.findUnique({
      where: { id: quotaId },
      select: { projectId: true }
    });
    if (!quota) {
      throw new NotFoundException("结算例外额度申请不存在");
    }
    return this.withdrawSettlementExceptionQuota(quota.projectId, quotaId, actorUserId, input);
  }

  private async lockActiveProjectForSettlementExceptionQuota(
    tx: Prisma.TransactionClient,
    projectId: string
  ) {
    if (typeof tx.$queryRaw === "function") {
      const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT "id"
        FROM "Project"
        WHERE "id" = ${projectId} AND "isActive" = TRUE
        FOR UPDATE
      `);
      if (rows.length === 0) {
        throw new NotFoundException("项目不存在或已停用");
      }
      return rows[0];
    }
    if (typeof tx.project?.findFirst === "function") {
      const project = await tx.project.findFirst({
        where: { id: projectId, isActive: true },
        select: { id: true }
      });
      if (!project) {
        throw new NotFoundException("项目不存在或已停用");
      }
      return project;
    }
    return { id: projectId };
  }

  private async lockSettlementExceptionQuotaRow(
    tx: Prisma.TransactionClient,
    projectId: string,
    quotaId: string
  ) {
    if (typeof tx.$queryRaw === "function") {
      await tx.$queryRaw(Prisma.sql`
        SELECT "id"
        FROM "ProjectSettlementExceptionQuota"
        WHERE "id" = ${quotaId} AND "projectId" = ${projectId}
        FOR UPDATE
      `);
    }
    return tx.projectSettlementExceptionQuota.findFirst({
      where: { id: quotaId, projectId }
    });
  }

  private async lockSettlementExceptionQuotaApprovalInstances(
    tx: Prisma.TransactionClient,
    quotaId: string
  ) {
    if (typeof tx.$queryRaw === "function") {
      await tx.$queryRaw(Prisma.sql`
        SELECT "id"
        FROM "ApprovalInstance"
        WHERE "businessType" = 'project_settlement_exception_quota'
          AND "businessId" = ${quotaId}
          AND "flowType" = 'settlement_exception_quota.approve'
        ORDER BY "createdAt" DESC, "id" DESC
        FOR UPDATE
      `);
    }
  }

  async withdrawSettlementExceptionQuota(
    projectId: string,
    quotaId: string,
    actorUserId: string,
    input: WithdrawProjectQuotaDto = {}
  ) {
    const reason = input?.reason?.trim() || null;
    return this.prisma.$transaction(async (tx) => {
      await this.lockActiveProjectForSettlementExceptionQuota(tx, projectId);
      const quota = await this.lockSettlementExceptionQuotaRow(tx, projectId, quotaId);
      if (!quota) {
        throw new NotFoundException("结算例外额度申请不存在");
      }
      if (quota.status !== "approval_pending") {
        throw new ConflictException("当前结算例外额度状态不可撤回");
      }
      if (quota.requestedByUserId !== actorUserId) {
        throw new ForbiddenException("只有发起人可以撤回结算例外额度审批");
      }
      await this.lockSettlementExceptionQuotaApprovalInstances(tx, quota.id);
      const instance = await tx.approvalInstance.findFirst({
        where: {
          businessType: "project_settlement_exception_quota",
          businessId: quota.id,
          flowType: "settlement_exception_quota.approve",
          status: { in: ["in_progress", "approval_pending"] }
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }]
      });
      if (!instance) {
        throw new ConflictException("结算例外额度审批实例不存在或已结束");
      }
      await assertCanWithdrawApprovalInstanceBeforeFirstApproval(tx, instance);
      await tx.approvalInstance.update({
        where: { id: instance.id },
        data: { status: "withdrawn" }
      });
      await tx.approvalActionLog.create({
        data: {
          approvalInstanceId: instance.id,
          actorUserId,
          action: "withdraw",
          comment: reason,
          metadata: {
            nodeIndex: 0,
            projectId,
            quotaId: quota.id
          } as Prisma.InputJsonValue
        }
      });
      const updated = await tx.projectSettlementExceptionQuota.update({
        where: { id: quota.id },
        data: { status: "draft" }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "project.settlement_exception_quota.withdraw",
        businessType: "project_settlement_exception_quota",
        businessId: quota.id,
        metadata: {
          projectId,
          contractId: quota.contractId,
          approvalInstanceId: instance.id,
          reason
        }
      });
      return {
        ...toSettlementExceptionQuotaReadModel(updated),
        approvalInstanceId: instance.id,
        canWithdrawApproval: false,
        canEditDraft: true,
        canResubmit: true,
        canAbandonDraft: true
      };
    });
  }

  async updateSettlementExceptionQuotaDraft(
    projectId: string,
    quotaId: string,
    actorUserId: string,
    input: UpdateSettlementExceptionQuotaDraftDto
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockActiveProjectForSettlementExceptionQuota(tx, projectId);
      const quota = await this.lockSettlementExceptionQuotaRow(tx, projectId, quotaId);
      if (!quota) {
        throw new NotFoundException("结算例外额度申请不存在");
      }
      if (quota.status !== "draft") {
        throw new ConflictException("只有草稿状态的结算例外额度可以编辑");
      }
      if (quota.requestedByUserId !== actorUserId) {
        throw new ForbiddenException("只有发起人可以编辑结算例外额度草稿");
      }
      const contractId =
        input.contractId !== undefined
          ? requiredTrimmed(input.contractId, "请选择结算例外额度关联合同")
          : quota.contractId;
      if (contractId !== quota.contractId) {
        const contract = await tx.contract.findFirst({
          where: { id: contractId, projectId, voidedAt: null },
          select: { id: true }
        });
        if (!contract) {
          throw new NotFoundException("关联合同不存在或不属于当前项目，请重新选择");
        }
      }
      const amountCents =
        input.amountCents !== undefined
          ? normalizePositiveMoneyCents(input.amountCents, "结算例外额度必须大于零")
          : quota.amountCents;
      const reason =
        input.reason !== undefined
          ? requiredTrimmed(input.reason, "请填写结算例外额度申请原因")
          : quota.reason;
      const validUntil =
        input.validUntil !== undefined
          ? parseFutureDate(
              input.validUntil,
              "结算例外额度有效期不正确，请重新选择",
              "结算例外额度有效期必须晚于当前时间"
            )
          : quota.validUntil;
      let attachmentFileId = quota.attachmentFileId;
      if (input.attachmentFileId !== undefined) {
        const nextFileId = requiredTrimmed(input.attachmentFileId, "请上传结算例外额度附件");
        if (nextFileId !== quota.attachmentFileId) {
          const file = await tx.fileObject.findUnique({
            where: { id: nextFileId },
            select: { id: true, uploadedByUserId: true }
          });
          if (!file) throw new NotFoundException("结算例外额度附件不存在，请重新上传");
          if (file.uploadedByUserId !== actorUserId) {
            throw new BadRequestException("只能使用申请人本人上传的结算例外额度附件");
          }
          attachmentFileId = nextFileId;
        }
      }
      const updated = await tx.projectSettlementExceptionQuota.update({
        where: { id: quota.id },
        data: {
          contractId,
          amountCents,
          reason,
          validUntil,
          attachmentFileId
        }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "project.settlement_exception_quota.draft_update",
        businessType: "project_settlement_exception_quota",
        businessId: quota.id,
        metadata: {
          projectId,
          contractId,
          amountCents: projectMoneyToApi(amountCents),
          validUntil: validUntil.toISOString(),
          attachmentFileId
        }
      });
      return {
        ...toSettlementExceptionQuotaReadModel(updated),
        canWithdrawApproval: false,
        canEditDraft: true,
        canResubmit: true,
        canAbandonDraft: true
      };
    });
  }

  async resubmitSettlementExceptionQuota(
    projectId: string,
    quotaId: string,
    actorUserId: string,
    input: ResubmitSettlementExceptionQuotaDto = {}
  ) {
    let noticeQueued = false;
    const result = await this.prisma.$transaction(async (tx) => {
      await this.lockActiveProjectForSettlementExceptionQuota(tx, projectId);
      const quota = await this.lockSettlementExceptionQuotaRow(tx, projectId, quotaId);
      if (!quota) {
        throw new NotFoundException("结算例外额度申请不存在");
      }
      if (quota.status !== "draft") {
        throw new ConflictException("只有草稿状态的结算例外额度可以重新提交");
      }
      if (quota.requestedByUserId !== actorUserId) {
        throw new ForbiddenException("只有发起人可以重新提交结算例外额度");
      }
      await this.lockSettlementExceptionQuotaApprovalInstances(tx, quota.id);
      if (typeof tx.approvalInstance?.findFirst === "function") {
        const activeInstance = await tx.approvalInstance.findFirst({
          where: {
            businessType: "project_settlement_exception_quota",
            businessId: quota.id,
            flowType: "settlement_exception_quota.approve",
            status: { in: ["in_progress", "approval_pending"] }
          },
          select: { id: true }
        });
        if (activeInstance) {
          throw new ConflictException("结算例外额度已有进行中的审批实例，请刷新后重试");
        }
      }
      const contractId =
        input.contractId !== undefined
          ? requiredTrimmed(input.contractId, "请选择结算例外额度关联合同")
          : quota.contractId;
      if (contractId !== quota.contractId) {
        const contract = await tx.contract.findFirst({
          where: { id: contractId, projectId, voidedAt: null },
          select: { id: true }
        });
        if (!contract) {
          throw new NotFoundException("关联合同不存在或不属于当前项目，请重新选择");
        }
      }
      const amountCents =
        input.amountCents !== undefined
          ? normalizePositiveMoneyCents(input.amountCents, "结算例外额度必须大于零")
          : quota.amountCents;
      const reason =
        input.reason !== undefined
          ? requiredTrimmed(input.reason, "请填写结算例外额度申请原因")
          : quota.reason;
      const validUntil =
        input.validUntil !== undefined
          ? parseFutureDate(
              input.validUntil,
              "结算例外额度有效期不正确，请重新选择",
              "结算例外额度有效期必须晚于当前时间"
            )
          : quota.validUntil;
      if (validUntil.getTime() <= Date.now()) {
        throw new BadRequestException("结算例外额度有效期必须晚于当前时间");
      }
      let attachmentFileId = quota.attachmentFileId;
      if (input.attachmentFileId !== undefined) {
        const nextFileId = requiredTrimmed(input.attachmentFileId, "请上传结算例外额度附件");
        if (nextFileId !== quota.attachmentFileId) {
          const file = await tx.fileObject.findUnique({
            where: { id: nextFileId },
            select: { id: true, uploadedByUserId: true }
          });
          if (!file) throw new NotFoundException("结算例外额度附件不存在，请重新上传");
          if (file.uploadedByUserId !== actorUserId) {
            throw new BadRequestException("只能使用申请人本人上传的结算例外额度附件");
          }
          attachmentFileId = nextFileId;
        }
      }
      const updated = await tx.projectSettlementExceptionQuota.update({
        where: { id: quota.id },
        data: {
          status: "approval_pending",
          contractId,
          amountCents,
          reason,
          validUntil,
          attachmentFileId
        }
      });
      const round = await tx.approvalInstance.create({
        data: {
          flowType: "settlement_exception_quota.approve",
          businessType: "project_settlement_exception_quota",
          businessId: quota.id,
          status: "in_progress",
          currentNodeIndex: 0,
          frozenNodes: SETTLEMENT_EXCEPTION_QUOTA_APPROVAL_NODES as unknown as Prisma.InputJsonValue,
          applicantUserId: actorUserId
        }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "project.settlement_exception_quota.resubmit",
        businessType: "project_settlement_exception_quota",
        businessId: quota.id,
        metadata: {
          projectId,
          contractId,
          approvalInstanceId: round.id,
          amountCents: projectMoneyToApi(amountCents),
          validUntil: validUntil.toISOString(),
          attachmentFileId
        }
      });
      noticeQueued = (await this.approvalNotifications?.queue(tx, round.id, actorUserId)) ?? false;
      return {
        ...toSettlementExceptionQuotaReadModel(updated),
        approvalInstanceId: round.id,
        canWithdrawApproval: true,
        canEditDraft: false,
        canResubmit: false,
        canAbandonDraft: false
      };
    });
    if (noticeQueued) void this.approvalNotifications?.afterCommit();
    return result;
  }

  async abandonSettlementExceptionQuota(
    projectId: string,
    quotaId: string,
    actorUserId: string,
    input: AbandonProjectQuotaDto = {}
  ) {
    const reason = input?.reason?.trim() || null;
    return this.prisma.$transaction(async (tx) => {
      await this.lockActiveProjectForSettlementExceptionQuota(tx, projectId);
      const quota = await this.lockSettlementExceptionQuotaRow(tx, projectId, quotaId);
      if (!quota) {
        throw new NotFoundException("结算例外额度申请不存在");
      }
      if (quota.status !== "draft") {
        throw new ConflictException("只有草稿状态的结算例外额度可以放弃");
      }
      if (quota.requestedByUserId !== actorUserId) {
        throw new ForbiddenException("只有发起人可以放弃结算例外额度草稿");
      }
      const updated = await tx.projectSettlementExceptionQuota.update({
        where: { id: quota.id },
        data: { status: "abandoned" }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "project.settlement_exception_quota.abandon",
        businessType: "project_settlement_exception_quota",
        businessId: quota.id,
        metadata: {
          projectId,
          contractId: quota.contractId,
          reason
        }
      });
      return {
        ...toSettlementExceptionQuotaReadModel(updated),
        canWithdrawApproval: false,
        canEditDraft: false,
        canResubmit: false,
        canAbandonDraft: false
      };
    });
  }

  async getProjectFinancingQuotaWorkbench(projectId: string, actorUserId: string) {
    return getProjectFinancingQuotaWorkbench(
      { funding: this.funding, prisma: this.prisma },
      projectId,
      actorUserId
    );
  }

  async getProjectFinancingQuotaReviewCapability(
    projectId: string,
    quotaId: string,
    actorUserId: string
  ) {
    const workbench = await getProjectFinancingQuotaWorkbench(
      { funding: this.funding, prisma: this.prisma },
      projectId,
      actorUserId
    );
    const matchingRows = workbench.rows.filter((row) => row.id === quotaId);
    if (matchingRows.length === 0) {
      throw new NotFoundException("项目垫资额度不存在");
    }
    if (matchingRows.length !== 1) {
      throw new ConflictException("项目垫资额度存在重复的只读审批能力");
    }
    const row = matchingRows[0]!;
    return {
      projectId: workbench.project.id,
      quotaId: row.id,
      status: row.status,
      lifecycleToken: row.lifecycleToken,
      reviewAction: row.reviewAction
    };
  }

  async getProjectFinancingQuotaTerminationCapability(
    projectId: string,
    quotaId: string,
    actorUserId: string
  ) {
    const workbench = await getProjectFinancingQuotaWorkbench(
      { funding: this.funding, prisma: this.prisma },
      projectId,
      actorUserId
    );
    const matchingRows = workbench.rows.filter((row) => row.id === quotaId);
    if (matchingRows.length === 0) {
      throw new NotFoundException("项目垫资额度不存在");
    }
    if (matchingRows.length !== 1) {
      throw new ConflictException("项目垫资额度存在重复的只读终止能力");
    }
    const row = matchingRows[0]!;
    return {
      projectId: workbench.project.id,
      quotaId: row.id,
      status: row.status,
      lifecycleToken: row.lifecycleToken,
      terminateAction: row.terminateAction
    };
  }

  async requestProjectFinancingQuota(
    projectId: string,
    actorUserId: string,
    input: RequestProjectFinancingQuotaDto
  ) {
    return requestProjectFinancingQuota(this.dependencies, projectId, actorUserId, input);
  }

  async withdrawProjectFinancingQuotaById(
    quotaId: string,
    actorUserId: string,
    input: WithdrawProjectQuotaDto = {}
  ) {
    const quota = await this.prisma.projectFinancingQuota.findUnique({
      where: { id: quotaId },
      select: { projectId: true }
    });
    if (!quota) {
      throw new NotFoundException("项目垫资额度不存在");
    }
    return this.withdrawProjectFinancingQuota(quota.projectId, quotaId, actorUserId, input);
  }

  async withdrawProjectFinancingQuota(
    projectId: string,
    quotaId: string,
    actorUserId: string,
    input: WithdrawProjectQuotaDto = {}
  ) {
    return withdrawProjectFinancingQuota(this.dependencies, projectId, quotaId, actorUserId, input);
  }

  async updateProjectFinancingQuotaDraft(
    projectId: string,
    quotaId: string,
    actorUserId: string,
    input: UpdateProjectFinancingQuotaDraftDto
  ) {
    return updateProjectFinancingQuotaDraft(this.dependencies, projectId, quotaId, actorUserId, input);
  }

  async resubmitProjectFinancingQuota(
    projectId: string,
    quotaId: string,
    actorUserId: string,
    input: ResubmitProjectFinancingQuotaDto = {}
  ) {
    return resubmitProjectFinancingQuota(this.dependencies, projectId, quotaId, actorUserId, input);
  }

  async abandonProjectFinancingQuota(
    projectId: string,
    quotaId: string,
    actorUserId: string,
    input: AbandonProjectQuotaDto = {}
  ) {
    return abandonProjectFinancingQuota(this.dependencies, projectId, quotaId, actorUserId, input);
  }

  async reviewProjectFinancingQuota(
    projectId: string,
    quotaId: string,
    actorUserId: string,
    input: ReviewProjectFinancingQuotaDto
  ) {
    if (
      !["approve", "reject", "return_to_previous", "reject_previous"].includes(
        input.decision
      )
    ) {
      throw new BadRequestException("项目垫资额度审批动作无效");
    }
    const isReturnToPrevious =
      input.decision === "return_to_previous" || input.decision === "reject_previous";
    if (isReturnToPrevious && !input.comment?.trim()) {
      throw new BadRequestException("退回上一节点时必须填写审批意见");
    }
    const actionId = normalizeUuidV4(
      input.actionId,
      "项目垫资额度审批 actionId 必须是 UUIDv4"
    );
    const expectedLifecycleToken = normalizeLowercaseSha256(
      input.expectedLifecycleToken,
      "项目垫资额度审批生命周期令牌无效"
    );
    if (
      typeof input.confirmationPassword !== "string" ||
      !input.confirmationPassword.trim()
    ) {
      throw new BadRequestException(
        "项目垫资额度审批需要当前登录密码确认"
      );
    }
    const confirmationPassword = input.confirmationPassword;
    const comment = input.comment?.trim() || null;
    const submittedSelfReviewReason = input.selfReviewReason?.trim() || null;
    if (
      input.expectedNodeIndex !== undefined &&
      (!Number.isInteger(input.expectedNodeIndex) || input.expectedNodeIndex < 0)
    ) {
      throw new BadRequestException("审批节点序号必须是大于等于 0 的整数");
    }
    if (comment && Array.from(comment).length > 500) {
      throw new BadRequestException("审批意见不能超过 500 个字符");
    }
    if (
      submittedSelfReviewReason &&
      Array.from(submittedSelfReviewReason).length > 500
    ) {
      throw new BadRequestException("自审原因不能超过 500 个字符");
    }
    const requestFingerprint = projectFinancingQuotaReviewRequestFingerprint({
      actionId,
      projectId,
      quotaId,
      actorUserId,
      expectedLifecycleToken,
      decision: input.decision,
      comment,
      selfReviewReason: submittedSelfReviewReason,
      ...(input.expectedNodeIndex !== undefined
        ? { expectedNodeIndex: input.expectedNodeIndex }
        : {})
    });
    if (!this.auth) {
      throw new Error("Auth service is required to review project financing quota");
    }

    let skipPasswordForReplay = false;
    if (
      typeof (this.prisma as unknown as { project?: { findFirst?: unknown } })?.project?.findFirst === "function" &&
      typeof (this.prisma as unknown as { projectFinancingQuota?: { findFirst?: unknown } })?.projectFinancingQuota?.findFirst === "function" &&
      typeof (this.prisma as unknown as { approvalInstance?: { findMany?: unknown } })?.approvalInstance?.findMany === "function" &&
      typeof (this.prisma as unknown as { userPosition?: { findMany?: unknown } })?.userPosition?.findMany === "function" &&
      typeof (this.prisma as unknown as { approvalActionLog?: { findUnique?: unknown } })?.approvalActionLog?.findUnique === "function"
    ) {
      const project = await this.prisma.project.findFirst({ where: { id: projectId, isActive: true }, select: { id: true } });
      if (project === null) throw new NotFoundException("项目不存在或已停用");
      const quota = await this.prisma.projectFinancingQuota.findFirst({ where: { id: quotaId, projectId } });
      if (quota === null) throw new NotFoundException("项目垫资额度不存在");
      if (quota) {
        const actorRoleKeys = await loadActorRoleKeys(this.prisma as unknown as Prisma.TransactionClient, actorUserId, quota.projectId);
        if (!canPerform("project.financing_quota.approve", actorRoleKeys)) {
          throw new ForbiddenException("当前账号无项目垫资额度审批权限");
        }
        const approvalInstances = await this.prisma.approvalInstance.findMany({
          where: { businessType: "project_financing_quota", businessId: quota.id, flowType: "project_financing_quota.approve" }
        });
        if (approvalInstances.length !== 1) {
          throw new ConflictException(
            approvalInstances.length ? "项目垫资额度存在重复的生命周期审批实例" : "项目垫资额度缺少生命周期审批实例"
          );
        }
        const instance = approvalInstances[0]!;
        const existingAction = await this.prisma.approvalActionLog.findUnique({ where: { id: actionId } });
        if (existingAction) {
          assertProjectFinancingQuotaReviewReplay(existingAction, {
            actionId,
            projectId,
            quotaId,
            actorUserId,
            approvalInstanceId: instance.id,
            decision: input.decision,
            expectedLifecycleToken,
            requestFingerprint
          });
          skipPasswordForReplay = true;
        }
      }
    }

    const verifyPasswordInTx = skipPasswordForReplay
      ? null
      : await prepareDeferredOutOfTxPasswordCheck(
          this.auth!,
          actorUserId,
          confirmationPassword,
          { passTxToLegacyMock: true }
        );

    let noticeQueued = false;
    try {
      const result = await withSerializableRetry(this.prisma, async (tx) => {
        noticeQueued = false;
        const project = await lockActiveProjectForFinancingQuotaMutation(
          tx,
          projectId
        );
        if (!project) {
          throw new NotFoundException("项目不存在或已停用");
        }
        const quota = await lockProjectFinancingQuotaForReview(
          tx,
          projectId,
          quotaId
        );
        if (!quota) {
          throw new NotFoundException("项目垫资额度不存在");
        }
        const approvalInstances =
          await lockProjectFinancingQuotaApprovalInstances(tx, quota.id);
        const activeInstances = approvalInstances.filter(
          (item) => item.status !== "withdrawn"
        );
        if (activeInstances.length !== 1) {
          throw new ConflictException(
            activeInstances.length
              ? "项目垫资额度存在重复的生命周期审批实例"
              : "项目垫资额度缺少生命周期审批实例"
          );
        }
        const instance = activeInstances[0]!;

        const actorRoleKeys = await loadActorRoleKeys(
          tx,
          actorUserId,
          quota.projectId
        );
        if (!canPerform("project.financing_quota.approve", actorRoleKeys)) {
          throw new ForbiddenException("当前账号无项目垫资额度审批权限");
        }

        const existingAction = await tx.approvalActionLog.findUnique({
          where: { id: actionId }
        });
        if (existingAction) {
          assertProjectFinancingQuotaReviewReplay(existingAction, {
            actionId,
            projectId,
            quotaId,
            actorUserId,
            approvalInstanceId: instance.id,
            decision: input.decision,
            expectedLifecycleToken,
            requestFingerprint
          });
          return projectFinancingQuotaReviewReceipt({
            kind: "replayed",
            actionId,
            projectId,
            quotaId
          });
        }

        if (quota.status !== "approval_pending") {
          throw new ConflictException(
            "当前项目垫资额度状态已变化，请刷新后重试"
          );
        }
        const nodes = assertProjectFinancingQuotaApprovalSnapshot(
          instance,
          quota.requestedByUserId,
          quota.status
        );
        const isParallel = isParallelApprovalRound(nodes);
        const selfReview = instance.applicantUserId === actorUserId;
        const isFinanceDirectorSelfReview = (
          nodeIndex: number,
          roleKey: RoleKey
        ) =>
          selfReview &&
          quota.requestedByRoleKey === "finance_director" &&
          nodeIndex === 0 &&
          roleKey === "finance_director";

        let targetNodeIndex: number;
        let targetNode: (typeof nodes)[number];
        let approvedRoleKey: RoleKey;

        if (isParallel) {
          const activeIndexes = activeApprovalNodeIndexes(nodes, 0);
          if (activeIndexes.length === 0) {
            throw new ConflictException(
              "当前审批轮次所有岗位均已完成审批，请刷新核对"
            );
          }
          if (input.expectedNodeIndex !== undefined) {
            if (
              input.expectedNodeIndex < 0 ||
              input.expectedNodeIndex >= nodes.length
            ) {
              throw new ConflictException("指定的审批节点不存在，请刷新后重试");
            }
            if (!activeIndexes.includes(input.expectedNodeIndex)) {
              throw new ConflictException("该审批岗位已完成办理，请刷新核对");
            }
            const selectedNode = nodes[input.expectedNodeIndex]!;
            const selectedRoleKey = selectedNode.roleKeys.find((roleKey) =>
              actorRoleKeys.includes(roleKey)
            );
            if (!selectedRoleKey) {
              throw new ForbiddenException("当前账号不能审批项目垫资额度");
            }
            targetNodeIndex = input.expectedNodeIndex;
            targetNode = selectedNode;
            approvedRoleKey = selectedRoleKey;
          } else {
            const matchedDuties = activeIndexes.flatMap((idx) => {
              const candidateNode = nodes[idx];
              const candidateRoleKey = candidateNode?.roleKeys.find((roleKey) =>
                actorRoleKeys.includes(roleKey)
              );
              return candidateNode && candidateRoleKey
                ? [{ nodeIndex: idx, node: candidateNode, roleKey: candidateRoleKey }]
                : [];
            });
            if (matchedDuties.length === 0) {
              throw new ForbiddenException("当前账号不能审批项目垫资额度");
            }
            const eligibleDuties = selfReview
              ? matchedDuties.filter((duty) =>
                  isFinanceDirectorSelfReview(duty.nodeIndex, duty.roleKey)
                )
              : matchedDuties;
            if (eligibleDuties.length > 1) {
              throw new BadRequestException(
                "您同时兼任多个待审岗位，请先选择要办理的审批岗位"
              );
            }
            const chosen = eligibleDuties[0] ?? matchedDuties[0]!;
            targetNodeIndex = chosen.nodeIndex;
            targetNode = chosen.node;
            approvedRoleKey = chosen.roleKey;
          }
        } else {
          if (
            input.expectedNodeIndex !== undefined &&
            input.expectedNodeIndex !== instance.currentNodeIndex
          ) {
            throw new ConflictException(
              "项目垫资额度审批节点已变化，请刷新后重试"
            );
          }
          const currentNode = nodes[instance.currentNodeIndex];
          if (!currentNode) {
            throw new ConflictException("项目垫资额度当前审批节点不存在");
          }
          const currentRoleKey = currentNode.roleKeys.find((roleKey) =>
            actorRoleKeys.includes(roleKey)
          );
          if (!currentRoleKey) {
            throw new ForbiddenException("当前账号不能审批项目垫资额度");
          }
          targetNodeIndex = instance.currentNodeIndex;
          targetNode = currentNode;
          approvedRoleKey = currentRoleKey;
        }

        const selfReviewAllowed = isFinanceDirectorSelfReview(
          targetNodeIndex,
          approvedRoleKey
        );
        if (selfReview && !selfReviewAllowed) {
          throw new ForbiddenException(
            "只有以财务主管岗位发起的申请，才可由申请人独立审批财务主管节点"
          );
        }
        const selfReviewReason = selfReviewAllowed
          ? requiredTrimmed(
              input.selfReviewReason,
              "财务主管审批本人发起的项目垫资额度时，请填写独立自审原因"
            )
          : null;
        if (verifyPasswordInTx) {
          await verifyPasswordInTx(tx);
        } else {
          await this.auth!.confirmPassword(actorUserId, confirmationPassword, tx);
        }
        if (
          financingQuotaLifecycleToken(quota, instance) !==
          expectedLifecycleToken
        ) {
          throw new ConflictException(
            "项目垫资额度审批事实已变化，请刷新后重试"
          );
        }

        const signature = await snapshotApprovalSignature(tx, actorUserId, {
          required: !isReturnToPrevious
        });
        if (isReturnToPrevious) {
          if (isParallel) {
            throw new BadRequestException("并联审批只能退回原申请人修改");
          }
          if (targetNodeIndex === 0) {
            throw new BadRequestException("当前已经是第一个审批节点，不能退回上一节点");
          }
        }
        const nextNodes = [...nodes];
        if (isReturnToPrevious) {
          const prevIdx = targetNodeIndex - 1;
          nextNodes[prevIdx] = { ...nextNodes[prevIdx]!, approvedRoleKeys: [] };
          nextNodes[targetNodeIndex] = { ...targetNode, approvedRoleKeys: [] };
        } else if (input.decision === "approve") {
          nextNodes[targetNodeIndex] = {
            ...targetNode,
            approvedRoleKeys: [
              ...new Set([
                ...(targetNode.approvedRoleKeys ?? []),
                approvedRoleKey
              ])
            ]
          };
        }
        const remainingParallelIndexes = isParallel
          ? activeApprovalNodeIndexes(nextNodes, 0)
          : [];
        const flowCompleted =
          input.decision === "approve" &&
          (isParallel
            ? remainingParallelIndexes.length === 0
            : targetNodeIndex + 1 >= nextNodes.length);
        const nextNodeIndex = isReturnToPrevious
          ? targetNodeIndex - 1
          : isParallel
            ? (flowCompleted ? nextNodes.length : remainingParallelIndexes[0]!)
            : targetNodeIndex + 1;
        const approvedAt = flowCompleted ? new Date() : null;

        const quotaUpdate = await tx.projectFinancingQuota.updateMany({
          where: {
            id: quota.id,
            projectId: quota.projectId,
            status: "approval_pending",
            updatedAt: quota.updatedAt
          },
          data: input.decision === "reject"
            ? { status: "rejected" }
            : flowCompleted
              ? {
                  status: "approved",
                  approvedByUserId: actorUserId,
                  approvedAt: approvedAt!
                }
              : { status: "approval_pending" }
        });
        if (quotaUpdate.count !== 1) {
          throw new ConflictException(
            "项目垫资额度审批事实已变化，请刷新后重试"
          );
        }

        const approvalUpdate = await tx.approvalInstance.updateMany({
          where: {
            id: instance.id,
            status: "in_progress",
            currentNodeIndex: instance.currentNodeIndex,
            updatedAt: instance.updatedAt
          },
          data: input.decision === "reject"
            ? { status: "rejected" }
            : {
                currentNodeIndex: nextNodeIndex,
                frozenNodes: nextNodes as unknown as Prisma.InputJsonValue,
                status: flowCompleted ? "approved" : "in_progress"
              }
        });
        if (approvalUpdate.count !== 1) {
          throw new ConflictException(
            "项目垫资额度审批节点已变化，请刷新后重试"
          );
        }

        const actionName = isReturnToPrevious ? "return_to_previous" : input.decision;
        const actionMetadata = {
          actionId,
          projectId,
          quotaId,
          decision: input.decision,
          expectedLifecycleToken,
          requestFingerprint,
          ...(isParallel || isReturnToPrevious ? { nodeIndex: targetNodeIndex } : {}),
          ...(isReturnToPrevious ? { returnToNodeIndex: nextNodeIndex } : {}),
          ...(selfReviewAllowed
            ? { selfReview: true, selfReviewReason }
            : {})
        };
        await tx.approvalActionLog.create({
          data: await withApprovalIdentity(tx, {
            id: actionId,
            approvalInstanceId: instance.id,
            action: actionName,
            actorUserId,
            comment: comment ?? undefined,
            approvedRoleKey,
            signatureFileIdSnapshot: signature.fileId,
            signatureSha256Snapshot: signature.sha256,
            signatureVersionIdSnapshot: signature.versionId,
            metadata: actionMetadata
          }, signature)
        });
        await this.audit.record(tx, {
          actorUserId,
          action: `project.financing_quota.${actionName}`,
          businessType: "project_financing_quota",
          businessId: quota.id,
          metadata: {
            ...actionMetadata,
            nodeName: targetNode.name,
            flowCompleted,
            approvedRoleKey
          }
        });

        if (input.decision === "reject") {
          noticeQueued = await this.approvalNotifications?.queue(tx, instance.id, actorUserId, true) ?? false;
        } else if ((!isParallel && !flowCompleted) || isReturnToPrevious) {
          noticeQueued = await this.approvalNotifications?.queue(tx, instance.id, actorUserId, false) ?? false;
        }
        return projectFinancingQuotaReviewReceipt({
          kind: "applied",
          actionId,
          projectId,
          quotaId
        });
      }, { label: "project_financing_quota.review", rethrowRawOnExhausted: true });
      if (noticeQueued) void this.approvalNotifications?.afterCommit();
      return result;
    } catch (error) {
      if (isProjectFinancingQuotaReviewConcurrencyConflict(error)) {
        throw new ConflictException(
          "项目垫资额度审批发生并发冲突，请刷新后重试"
        );
      }
      if (isProjectFinancingQuotaReviewActionIdConflict(error)) {
        throw new ConflictException(
          "项目垫资额度审批 actionId 已被其他请求使用"
        );
      }
      throw error;
    }
  }

  async terminateProjectFinancingQuota(
    projectId: string,
    quotaId: string,
    actorUserId: string,
    input: TerminateProjectFinancingQuotaDto
  ) {
    return terminateProjectFinancingQuota(this.dependencies, projectId, quotaId, actorUserId, input);
  }
}

function parseUpstreamSettlementDate(value: unknown): Date {
  if (typeof value !== "string") {
    throw new BadRequestException("对上结算日期不正确，请重新选择");
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new BadRequestException("对上结算日期不正确，请重新选择");
  }
  return parsed;
}

function parseOwnerContractDate(value: unknown): Date {
  if (typeof value !== "string") {
    throw new BadRequestException("业主主合同签订日期不正确，请重新选择");
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new BadRequestException("业主主合同签订日期不正确，请重新选择");
  }
  return parsed;
}

function parseFutureDate(value: unknown, invalidMessage: string, pastMessage: string): Date {
  const parsed = parseDateInput(value, invalidMessage);
  if (parsed.getTime() <= Date.now()) {
    throw new BadRequestException(pastMessage);
  }
  return parsed;
}

function normalizeRequiredBps(value: unknown, message: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 10000) {
    throw new BadRequestException(message);
  }
  return value;
}

function toUpstreamSettlementReadModel(upstreamSettlement: {
  id: string;
  projectId: string;
  settledAt: Date;
  reportedAmountCents: bigint;
  approvedAmountCents: bigint;
  approvingPartyName: string;
  periodLabel: string;
  isFinal: boolean;
  affiliateAssignmentId?: string | null;
  affiliateBusinessPartyVersionId?: string | null;
  affiliateNameSnapshot?: string | null;
  description?: string | null;
  voucherFileId: string;
  documentVersion?: number;
  fileContentSha256Snapshot?: string | null;
  recordedByUserId: string;
  status?: string;
  confirmedByUserId?: string | null;
  confirmedAt?: Date | null;
  confirmationSignatureVersionId?: string | null;
  confirmationSignatureFileId?: string | null;
  confirmationSignatureSha256?: string | null;
  createdAt: Date;
}) {
  return {
    id: upstreamSettlement.id,
    projectId: upstreamSettlement.projectId,
    settledAt: upstreamSettlement.settledAt.toISOString(),
    reportedAmountCents: projectMoneyToApi(upstreamSettlement.reportedAmountCents),
    approvedAmountCents: projectMoneyToApi(upstreamSettlement.approvedAmountCents),
    approvingPartyName: upstreamSettlement.approvingPartyName,
    periodLabel: upstreamSettlement.periodLabel,
    isFinal: upstreamSettlement.isFinal,
    affiliateAssignmentId: upstreamSettlement.affiliateAssignmentId ?? null,
    affiliateBusinessPartyVersionId:
      upstreamSettlement.affiliateBusinessPartyVersionId ?? null,
    affiliateNameSnapshot: upstreamSettlement.affiliateNameSnapshot ?? null,
    description: upstreamSettlement.description ?? null,
    voucherFileId: upstreamSettlement.voucherFileId,
    documentVersion: upstreamSettlement.documentVersion ?? 1,
    fileContentSha256Snapshot: upstreamSettlement.fileContentSha256Snapshot ?? null,
    recordedByUserId: upstreamSettlement.recordedByUserId,
    status: upstreamSettlement.status ?? "legacy_recorded",
    confirmedByUserId: upstreamSettlement.confirmedByUserId ?? null,
    confirmedAt: upstreamSettlement.confirmedAt?.toISOString() ?? null,
    confirmationSignatureVersionId:
      upstreamSettlement.confirmationSignatureVersionId ?? null,
    confirmationSignatureFileId:
      upstreamSettlement.confirmationSignatureFileId ?? null,
    confirmationSignatureSha256:
      upstreamSettlement.confirmationSignatureSha256 ?? null,
    createdAt: upstreamSettlement.createdAt.toISOString()
  };
}

function toOwnerContractReadModel(ownerContract: {
  id: string;
  projectId: string;
  ownerName: string;
  contractName: string;
  contractCode: string;
  signedAt: Date;
  amountNature?: string;
  amountCents: bigint | null;
  estimatedAmountCents?: bigint | null;
  taxRateBps?: number | null;
  pricingMethod: string;
  paymentTermsSummary?: string | null;
  retentionSummary?: string | null;
  affiliateAssignmentId?: string | null;
  affiliateBusinessPartyVersionId?: string | null;
  affiliateNameSnapshot?: string | null;
  affiliateCreditCodeSnapshot?: string | null;
  generalContractorCompanyEntityId?: string | null;
  generalContractorCompanyEntityVersionId?: string | null;
  generalContractorNameSnapshot?: string | null;
  generalContractorCreditCodeSnapshot?: string | null;
  fileId: string;
  documentVersion?: number;
  fileContentSha256Snapshot?: string | null;
  recordedByUserId: string;
  recordedByRoleKey?: string | null;
  confirmedByUserId?: string | null;
  confirmedAt?: Date | null;
  selfConfirmed?: boolean;
  selfConfirmReason?: string | null;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}) {
  const isSelfOperatedContract = Boolean(ownerContract.generalContractorCompanyEntityId);
  return {
    id: ownerContract.id,
    projectId: ownerContract.projectId,
    ownerName: ownerContract.ownerName,
    contractName: ownerContract.contractName,
    contractCode: ownerContract.contractCode,
    signedAt: ownerContract.signedAt.toISOString(),
    amountNature: ownerContract.amountNature ?? "fixed",
    amountCents: ownerContract.amountCents === null ? null : projectMoneyToApi(ownerContract.amountCents),
    estimatedAmountCents:
      ownerContract.estimatedAmountCents === undefined || ownerContract.estimatedAmountCents === null
        ? null
        : projectMoneyToApi(ownerContract.estimatedAmountCents),
    taxRateBps: ownerContract.taxRateBps ?? null,
    pricingMethod: ownerContract.pricingMethod,
    paymentTermsSummary: ownerContract.paymentTermsSummary ?? null,
    retentionSummary: ownerContract.retentionSummary ?? null,
    affiliateAssignmentId: ownerContract.affiliateAssignmentId ?? null,
    affiliateBusinessPartyVersionId:
      ownerContract.affiliateBusinessPartyVersionId ?? null,
    affiliateNameSnapshot: ownerContract.affiliateNameSnapshot ?? null,
    affiliateCreditCodeSnapshot: ownerContract.affiliateCreditCodeSnapshot ?? null,
    generalContractorCompanyEntityId: ownerContract.generalContractorCompanyEntityId ?? null,
    generalContractorCompanyEntityVersionId:
      ownerContract.generalContractorCompanyEntityVersionId ?? null,
    generalContractorNameSnapshot: ownerContract.generalContractorNameSnapshot ?? null,
    generalContractorCreditCodeSnapshot: ownerContract.generalContractorCreditCodeSnapshot ?? null,
    contractorPartyKind: isSelfOperatedContract
      ? ("self_operated_company" as const)
      : ("external_construction_enterprise" as const),
    contractorPartyName: isSelfOperatedContract
      ? (ownerContract.generalContractorNameSnapshot ?? null)
      : (ownerContract.affiliateNameSnapshot ?? null),
    fileId: ownerContract.fileId,
    documentVersion: ownerContract.documentVersion ?? 1,
    fileContentSha256Snapshot: ownerContract.fileContentSha256Snapshot ?? null,
    recordedByUserId: ownerContract.recordedByUserId,
    recordedByRoleKey: ownerContract.recordedByRoleKey ?? "contract_staff",
    confirmedByUserId: ownerContract.confirmedByUserId ?? null,
    confirmedAt: ownerContract.confirmedAt?.toISOString() ?? null,
    selfConfirmed: ownerContract.selfConfirmed ?? false,
    selfConfirmReason: ownerContract.selfConfirmReason ?? null,
    status: ownerContract.status,
    createdAt: ownerContract.createdAt.toISOString(),
    updatedAt: ownerContract.updatedAt.toISOString()
  };
}

async function resolveOwnerContractRecorderRole(
  tx: Prisma.TransactionClient,
  actorUserId: string,
  projectId: string
): Promise<"contract_staff" | "contract_director" | null> {
  if (
    typeof tx.userPosition?.findMany !== "function" ||
    typeof tx.projectMember?.findMany !== "function" ||
    typeof tx.position?.findMany !== "function"
  ) {
    return null;
  }
  const [globalPositions, projectPositions, projectMembers] = await Promise.all([
    tx.userPosition.findMany({ where: { userId: actorUserId, projectId: null } }),
    tx.userPosition.findMany({ where: { userId: actorUserId, projectId } }),
    tx.projectMember.findMany({ where: { userId: actorUserId, projectId } })
  ]);
  const positionIds = [
    ...new Set([...globalPositions, ...projectPositions].map((item) => item.positionId))
  ];
  const positions = positionIds.length
    ? await tx.position.findMany({ where: { id: { in: positionIds } } })
    : [];
  const roles = new Set<string>([
    ...positions.map((item) => item.key),
    ...projectMembers.map((item) => item.positionKey)
  ]);
  if (roles.has("contract_director")) return "contract_director";
  if (roles.has("contract_staff")) return "contract_staff";
  return null;
}

function toSettlementExceptionQuotaReadModel(quota: {
  id: string;
  projectId: string;
  contractId: string;
  amountCents: bigint;
  reason: string;
  validUntil: Date;
  attachmentFileId: string;
  requestedByUserId: string;
  approvedByUserId?: string | null;
  approvedAt?: Date | null;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: quota.id,
    projectId: quota.projectId,
    contractId: quota.contractId,
    amountCents: projectMoneyToApi(quota.amountCents),
    reason: quota.reason,
    validUntil: quota.validUntil.toISOString(),
    attachmentFileId: quota.attachmentFileId,
    requestedByUserId: quota.requestedByUserId,
    approvedByUserId: quota.approvedByUserId ?? null,
    approvedAt: quota.approvedAt?.toISOString() ?? null,
    status: quota.status,
    createdAt: quota.createdAt.toISOString(),
    updatedAt: quota.updatedAt.toISOString()
  };
}
