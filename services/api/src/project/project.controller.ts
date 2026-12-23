import { UploadAffiliateEvidenceFileDto } from "./dto/upload-affiliate-evidence-file.dto";
import { UploadPrivateFileDto } from "../file/dto/upload-private-file.dto";
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors
} from "@nestjs/common";
import { IsOptional, IsString } from "class-validator";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireProjectRole } from "../auth/decorators/require-project-role.decorator";
import {
  RequireGlobalPositions,
  RequireScopedPositions
} from "../auth/decorators/require-positions.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { OWNER_SETTLEMENT_PAYMENT_READ_ROLE_KEYS } from "@jiangkong/shared-domain";
import {
  LEDGER_READ_POSITION_KEYS,
  PROJECT_OVERVIEW_READ_POSITION_KEYS
} from "../auth/ledger-read-positions";
import { FileService } from "../file/file.service";
import {
  type DiskOrMemoryUploadedFile,
  FileInterceptor,
  uploadMultipartPrivateFile
} from "../file/uploaded-file";
import { AssignProjectAffiliateDto } from "./dto/assign-project-affiliate.dto";
import { AdjustProjectConstructionEnterpriseEffectiveDateDto } from "./dto/adjust-project-construction-enterprise-effective-date.dto";
import { AssignProjectConstructionEnterpriseDto } from "./dto/assign-project-construction-enterprise.dto";
import { AssignProjectSelfOperatedGeneralContractorDto } from "./dto/assign-project-self-operated-general-contractor.dto";
import { AddProjectParticipatingCompanyDto } from "./dto/add-project-participating-company.dto";
import { DeactivateProjectParticipatingCompanyDto } from "./dto/deactivate-project-participating-company.dto";
import { ConfirmProjectAffiliateBusinessFactDto } from "./dto/confirm-project-affiliate-business-fact.dto";
import { ConfirmProjectOwnerContractDto } from "./dto/confirm-project-owner-contract.dto";
import {
  AbandonProjectOwnerContractDto,
  RecordProjectOwnerContractSupplementDto,
  ResubmitProjectOwnerContractDto,
  ResubmitProjectOwnerContractSupplementDto,
  ReturnProjectOwnerContractDto,
  UpdateProjectOwnerContractDraftDto,
  UpdateProjectOwnerContractSupplementDraftDto,
  VoidProjectOwnerContractDto,
  WithdrawProjectOwnerContractDto
} from "./dto/project-owner-contract-actions.dto";
import { ConfirmProjectUpstreamSettlementDto } from "./dto/confirm-project-upstream-settlement.dto";
import { ConfirmProjectUpstreamFundFactDto } from "./dto/confirm-project-upstream-fund-fact.dto";
import { ListProjectUpstreamFundFactsDto } from "./dto/list-project-upstream-fund-facts.dto";
import { ListConstructionEnterprisePaidDto } from "./dto/list-construction-enterprise-paid.dto";
import {
  ListProjectConstructionEnterpriseDeductionsDto,
  RecordProjectConstructionEnterpriseDeductionDto
} from "./dto/record-project-construction-enterprise-deduction.dto";
import { CreateProjectDto } from "./dto/create-project.dto";
import { RecordProjectOwnerContractDto } from "./dto/record-project-owner-contract.dto";
import { RecordProjectAffiliateCompanyContractDto } from "./dto/record-project-affiliate-company-contract.dto";
import { RecordProjectAffiliateContractFactDto } from "./dto/record-project-affiliate-contract-fact.dto";
import { VoidProjectAffiliateContractFactDto } from "./dto/void-project-affiliate-contract-fact.dto";
import { RecordProjectAffiliatePaymentFactDto } from "./dto/record-project-affiliate-payment-fact.dto";
import { RecordProjectAffiliateSettlementFactDto } from "./dto/record-project-affiliate-settlement-fact.dto";
import { RecordProjectOwnerPaymentDto } from "./dto/record-project-owner-payment.dto";
import { RecordProjectOwnerSettlementDto } from "./dto/record-project-owner-settlement.dto";
import { RecordProjectUpstreamSettlementDto } from "./dto/record-project-upstream-settlement.dto";
import { RecordProjectUpstreamFundFactDto } from "./dto/record-project-upstream-fund-fact.dto";
import {
  AbandonProjectQuotaDto,
  ResubmitProjectFinancingQuotaDto,
  ResubmitSettlementExceptionQuotaDto,
  UpdateProjectFinancingQuotaDraftDto,
  UpdateSettlementExceptionQuotaDraftDto,
  WithdrawProjectQuotaDto
} from "./dto/project-quota-draft.dto";
import { ReviewProjectFinancingQuotaDto } from "./dto/review-project-financing-quota.dto";
import { TerminateProjectFinancingQuotaDto } from "./dto/terminate-project-financing-quota.dto";
import { SupplementProjectAffiliateBusinessEvidenceDto } from "./dto/supplement-project-affiliate-business-evidence.dto";
import { UpdateProjectDto } from "./dto/update-project.dto";
import { UpdateProjectStatusDto } from "./dto/update-project-status.dto";
import { stripUndefinedDtoFields } from "../validation/dto-input-helpers";
import { UpdateProjectOperatingProfileDto } from "./dto/update-project-operating-profile.dto";
import { ProjectAffiliateBusinessService } from "./project-affiliate-business.service";
import { ProjectConstructionPaymentCorrectionService } from "./project-construction-payment-correction.service";
import { ProjectConstructionEnterpriseDeductionService } from "./project-construction-enterprise-deduction.service";
import {
  ConfirmConstructionPaymentCorrectionDto,
  RequestConstructionPaymentCorrectionDto
} from "./dto/request-construction-payment-correction.dto";
import { ProjectAffiliateCompanyContractService } from "./project-affiliate-company-contract.service";
import { ProjectService } from "./project.service";
import { ProjectOperatingProfileService } from "./project-operating-profile.service";
import { ProjectOwnerContractService } from "./project-owner-contract.service";

export class ListVisibleOwnerContractsQueryDto {
  @IsOptional()
  @IsString({ message: "项目参数必须为字符串" })
  projectId?: string;
}

@Controller("projects")
export class ProjectController {
  constructor(
    private readonly projects: ProjectService,
    @Optional()
    private readonly affiliateBusiness?: ProjectAffiliateBusinessService,
    @Optional()
    private readonly affiliateCompanyContracts?: ProjectAffiliateCompanyContractService,
    @Optional()
    private readonly files?: FileService,
    @Optional()
    private readonly operatingProfiles?: ProjectOperatingProfileService,
    @Optional()
    private readonly constructionPaymentCorrections?: ProjectConstructionPaymentCorrectionService,
    @Optional()
    private readonly constructionDeductions?: ProjectConstructionEnterpriseDeductionService,
    @Optional()
    private readonly ownerContracts?: ProjectOwnerContractService
  ) {}

  private ownerContractService(): ProjectOwnerContractService {
    if (!this.ownerContracts) {
      throw new Error("业主主合同服务不可用");
    }
    return this.ownerContracts;
  }

  private constructionPaymentCorrectionService(): ProjectConstructionPaymentCorrectionService {
    if (!this.constructionPaymentCorrections) {
      throw new Error("施工企业付款更正服务不可用");
    }
    return this.constructionPaymentCorrections;
  }

  private constructionDeductionService(): ProjectConstructionEnterpriseDeductionService {
    if (!this.constructionDeductions) {
      throw new Error("施工企业扣款服务不可用");
    }
    return this.constructionDeductions;
  }

  private operatingProfileService(): ProjectOperatingProfileService {
    if (!this.operatingProfiles) {
      throw new Error("Project operating profile service is not available");
    }
    return this.operatingProfiles;
  }

  private affiliateBusinessService(): ProjectAffiliateBusinessService {
    if (!this.affiliateBusiness) {
      throw new Error("Affiliate business fact service is not available");
    }
    return this.affiliateBusiness;
  }

  private affiliateCompanyContractService(): ProjectAffiliateCompanyContractService {
    if (!this.affiliateCompanyContracts) {
      throw new Error("Affiliate-company contract service is not available");
    }
    return this.affiliateCompanyContracts;
  }

  @Post()
  @RequireProjectRole("project.basics.manage")
  create(@CurrentUser() user: AuthenticatedUser, @Body() body: CreateProjectDto) {
    return this.projects.createProject(user.id, stripUndefinedDtoFields(body));
  }

  @Get("create-capability")
  @RequireProjectRole("project.basics.manage")
  createCapability(@CurrentUser() user: AuthenticatedUser) {
    return this.projects.basicCapability(user.id);
  }

  @Post("create-validation")
  @RequireProjectRole("project.basics.manage")
  validateCreation(@CurrentUser() user: AuthenticatedUser, @Body() body: CreateProjectDto) {
    return this.projects.validateCreationWithWarnings(user.id, stripUndefinedDtoFields(body));
  }

  @Patch(":projectId")
  @RequireProjectRole("project.basics.manage")
  update(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UpdateProjectDto
  ) {
    return this.projects.updateProject(projectId, user.id, stripUndefinedDtoFields(body));
  }

  @Get(":projectId/update-capability")
  @RequireProjectRole("project.basics.manage")
  updateCapability(@Param("projectId") projectId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.projects.basicCapability(user.id, projectId);
  }

  @Get()
  @ServiceScopedAuth("服务层按登录人有权限查看的项目范围过滤有效项目列表")
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.projects.listActiveOptions(user.id);
  }

  @Get("management")
  @RequireProjectRole("project.basics.manage")
  management(@CurrentUser() user: AuthenticatedUser) {
    return this.projects.listForManagement(user.id);
  }

  @Post(":projectId/status")
  @RequireProjectRole("project.master_data.manage")
  updateStatus(@Param("projectId") projectId: string, @CurrentUser() user: AuthenticatedUser, @Body() body: UpdateProjectStatusDto) {
    return this.projects.updateStatus(projectId, user.id, stripUndefinedDtoFields(body));
  }

  @Get("contract-create-options")
  @ServiceScopedAuth("服务层按登录人在各项目的实际经办权限返回可新建合同项目选项")
  contractCreateOptions(@CurrentUser() user: AuthenticatedUser) {
    return this.projects.listContractCreateOptions(user.id);
  }

  @Get("affiliate-mapping-report")
  @RequireGlobalPositions("chairman", "general_manager", "deputy_general_manager", "contract_director")
  affiliateMappingReport() {
    return this.projects.getAffiliateMappingReport();
  }

  @Get("roster")
  @ServiceScopedAuth("服务层按登录人有权限查看的项目范围与角色过滤项目花名册")
  roster(@CurrentUser() user: AuthenticatedUser) {
    return this.projects.listRoster(user.id);
  }

  @Get("owner-contracts/ledger")
  @RequireScopedPositions(...LEDGER_READ_POSITION_KEYS)
  @ServiceScopedAuth("服务层按登录人可见项目与分项目角色过滤业主主合同台账")
  listVisibleOwnerContracts(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListVisibleOwnerContractsQueryDto
  ) {
    return this.ownerContractService().listVisibleLedger(user.id, query.projectId);
  }

  @Get(":projectId/operating-funds-overview")
  @RequireScopedPositions(...PROJECT_OVERVIEW_READ_POSITION_KEYS)
  operatingFundsOverview(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.projects.getOperatingFundsOverview(projectId, user.id);
  }

  @Get(":projectId/construction-enterprise-paid")
  @RequireScopedPositions(...PROJECT_OVERVIEW_READ_POSITION_KEYS)
  constructionEnterprisePaid(
    @Param("projectId") projectId: string,
    @Query() query: ListConstructionEnterprisePaidDto
  ) {
    const rawPageSize = query.pageSize?.trim();
    const pageSize = rawPageSize ? Number(rawPageSize) : undefined;
    if (
      pageSize !== undefined &&
      (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 200)
    ) {
      throw new BadRequestException("施工企业已付明细每页条数必须是 1 到 200 的整数");
    }
    return this.projects.listConstructionEnterprisePaidFacts(projectId, {
      cursor: query.cursor?.trim() || undefined,
      pageSize
    });
  }

  @Get(":projectId/operating-profile")
  @RequireScopedPositions(
    ...new Set([
      ...PROJECT_OVERVIEW_READ_POSITION_KEYS,
      ...OWNER_SETTLEMENT_PAYMENT_READ_ROLE_KEYS,
      "contract_staff" as const
    ])
  )
  getOperatingProfile(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.operatingProfileService().getProfile(projectId, user.id);
  }

  @Get(":projectId/participating-company-options")
  @RequireProjectRole("project.master_data.manage")
  participatingCompanyOptions(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.operatingProfileService().listParticipatingCompanyOptions(projectId, user.id);
  }

  @Get(":projectId/construction-enterprise-options")
  @RequireProjectRole("project.master_data.manage")
  constructionEnterpriseOptions(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.operatingProfileService().listConstructionEnterpriseOptions(projectId, user.id);
  }

  @Patch(":projectId/operating-profile")
  @RequireProjectRole("project.operating_profile.manage")
  updateOperatingProfile(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UpdateProjectOperatingProfileDto
  ) {
    return this.operatingProfileService().updateProfile(projectId, user.id, body);
  }

  @Post(":projectId/construction-enterprise")
  @RequireProjectRole("project.master_data.manage")
  assignConstructionEnterprise(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: AssignProjectConstructionEnterpriseDto
  ) {
    return this.projects.assignAffiliate(projectId, user.id, body);
  }

  @Patch(":projectId/construction-enterprise/effective-date")
  @RequireProjectRole("project.master_data.manage")
  adjustConstructionEnterpriseEffectiveDate(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: AdjustProjectConstructionEnterpriseEffectiveDateDto
  ) {
    return this.projects.adjustConstructionEnterpriseEffectiveDate(projectId, user.id, body);
  }

  @Post(":projectId/self-operated-general-contractor")
  @RequireProjectRole("project.master_data.manage")
  assignSelfOperatedGeneralContractor(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: AssignProjectSelfOperatedGeneralContractorDto
  ) {
    return this.projects.assignSelfOperatedGeneralContractor(projectId, user.id, body);
  }

  @Post(":projectId/participating-companies")
  @RequireProjectRole("project.master_data.manage")
  addParticipatingCompany(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: AddProjectParticipatingCompanyDto
  ) {
    return this.operatingProfileService().addParticipatingCompany(projectId, user.id, body);
  }

  @Patch(":projectId/participating-companies/:participantId/deactivation")
  @RequireProjectRole("project.master_data.manage")
  deactivateParticipatingCompany(
    @Param("projectId") projectId: string,
    @Param("participantId") participantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: DeactivateProjectParticipatingCompanyDto
  ) {
    return this.operatingProfileService().deactivateParticipatingCompany(
      projectId,
      participantId,
      user.id,
      body
    );
  }

  @Post(":projectId/participating-companies/:participantId/deactivation/validate")
  @RequireProjectRole("project.master_data.manage")
  validateParticipatingCompanyDeactivation(
    @Param("projectId") projectId: string,
    @Param("participantId") participantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: DeactivateProjectParticipatingCompanyDto
  ) {
    return this.operatingProfileService().validateParticipatingCompanyDeactivation(projectId, participantId, user.id, body);
  }

  @Delete(":projectId/participating-companies/:participantId")
  @RequireProjectRole("project.master_data.manage")
  removeParticipatingCompany(
    @Param("projectId") projectId: string,
    @Param("participantId") participantId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.operatingProfileService().removeParticipatingCompany(
      projectId,
      participantId,
      user.id
    );
  }

  @Get(":projectId/financing-quotas")
  @RequireScopedPositions(...PROJECT_OVERVIEW_READ_POSITION_KEYS)
  projectFinancingQuotaWorkbench(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.projects.getProjectFinancingQuotaWorkbench(projectId, user.id);
  }

  @Get(":projectId/financing-quotas/:quotaId/review-capability")
  @RequireProjectRole("project.financing_quota.approve")
  projectFinancingQuotaReviewCapability(
    @Param("projectId") projectId: string,
    @Param("quotaId") quotaId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.projects.getProjectFinancingQuotaReviewCapability(
      projectId,
      quotaId,
      user.id
    );
  }

  @Get(":projectId/financing-quotas/:quotaId/termination-capability")
  @RequireProjectRole("project.financing_quota.terminate")
  projectFinancingQuotaTerminationCapability(
    @Param("projectId") projectId: string,
    @Param("quotaId") quotaId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.projects.getProjectFinancingQuotaTerminationCapability(
      projectId,
      quotaId,
      user.id
    );
  }

  @Get(":projectId/affiliate-business-facts")
  @RequireScopedPositions(...PROJECT_OVERVIEW_READ_POSITION_KEYS, "contract_staff")
  affiliateBusinessFacts(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.affiliateBusinessService().listFacts(projectId, user.id);
  }

  @Get(":projectId/affiliate-business-facts/record-capability")
  @ServiceScopedAuth("服务层按登录人在目标项目上的岗位计算施工企业业务事实登记能力")
  affiliateBusinessRecordCapability(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query("businessType") businessType?: string,
    @Query("entryKind") entryKind?: string,
    @Query("adjustsFactId") adjustsFactId?: string
  ) {
    return this.affiliateBusinessService().getRecordCapability(
      projectId,
      user.id,
      businessType,
      entryKind,
      adjustsFactId
    );
  }

  @Get(":projectId/affiliate-business-facts/:factId/capability")
  @ServiceScopedAuth("服务层按登录人在目标项目上的岗位计算施工企业业务事实操作能力")
  affiliateBusinessFactCapability(
    @Param("projectId") projectId: string,
    @Param("factId") factId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query("businessType") businessType?: string
  ) {
    return this.affiliateBusinessService().getFactCapability(
      projectId,
      factId,
      user.id,
      businessType
    );
  }

  @Get(":projectId/affiliate-company-contracts")
  @RequireScopedPositions(...PROJECT_OVERVIEW_READ_POSITION_KEYS, "contract_staff")
  affiliateCompanyContractList(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.affiliateCompanyContractService().list(projectId, user.id);
  }

  @Post(":projectId/affiliate-company-contracts")
  @RequireProjectRole("project.affiliate_company_contract.record")
  recordAffiliateCompanyContract(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RecordProjectAffiliateCompanyContractDto
  ) {
    return this.affiliateCompanyContractService().record(projectId, user.id, body);
  }

  @Post(":projectId/affiliate-company-contracts/file-uploads")
  @RequireProjectRole("project.affiliate_company_contract.record")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  uploadAffiliateCompanyContractPrivateFile(
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() { idempotencyKey }: UploadPrivateFileDto = new UploadPrivateFileDto()
  ) {
    return this.uploadPrivateFile(file, user, idempotencyKey, "线下合同登记文件");
  }

  @Post(":projectId/affiliate-company-contracts/:contractId/confirmation")
  @RequireProjectRole("project.affiliate_company_contract.confirm")
  confirmAffiliateCompanyContract(
    @Param("projectId") projectId: string,
    @Param("contractId") contractId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ConfirmProjectAffiliateBusinessFactDto
  ) {
    return this.affiliateCompanyContractService().confirm(
      projectId,
      contractId,
      user.id,
      body
    );
  }

  @Post(":projectId/affiliate-assignment")
  @RequireProjectRole("project.master_data.manage")
  assignAffiliate(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: AssignProjectAffiliateDto
  ) {
    return this.projects.assignAffiliate(projectId, user.id, body);
  }

  @Get(":projectId/upstream-fund-facts")
  @RequireScopedPositions(...OWNER_SETTLEMENT_PAYMENT_READ_ROLE_KEYS)
  upstreamFundFacts(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListProjectUpstreamFundFactsDto
  ) {
    const rawPageSize = query.pageSize?.trim();
    const pageSize = rawPageSize ? Number(rawPageSize) : undefined;
    if (
      pageSize !== undefined &&
      (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 200)
    ) {
      throw new BadRequestException("上游资金明细每页条数必须是 1 到 200 的整数");
    }
    return this.projects.listUpstreamFundFacts(projectId, user.id, {
      cursor: query.cursor?.trim() || undefined,
      pageSize
    });
  }

  @Post(":projectId/upstream-fund-facts")
  @RequireProjectRole("project.upstream_fund_fact.record")
  recordUpstreamFundFact(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RecordProjectUpstreamFundFactDto
  ) {
    return this.projects.recordUpstreamFundFact(projectId, user.id, body);
  }

  @Get(":projectId/upstream-fund-facts/record-capability")
  @RequireProjectRole("project.upstream_fund_fact.record")
  upstreamFundRecordCapability(@Param("projectId") projectId: string) {
    return { projectId, availableActions: ["record_upstream_fund_fact"] };
  }

  @Get(":projectId/upstream-fund-facts/reference-options")
  @RequireProjectRole("project.upstream_fund_fact.record")
  upstreamFundReferenceOptions(@Param("projectId") projectId: string) {
    return this.projects.getUpstreamFundReferenceOptions(projectId);
  }

  @Post(":projectId/upstream-fund-facts/file-uploads")
  @RequireProjectRole("project.upstream_fund_fact.record")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  uploadUpstreamFundPrivateFile(
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() { idempotencyKey }: UploadPrivateFileDto = new UploadPrivateFileDto()
  ) {
    return this.uploadPrivateFile(file, user, idempotencyKey, "上游资金依据");
  }

  @Post(":projectId/upstream-fund-facts/:fundFactId/confirmation")
  @RequireProjectRole("project.upstream_fund_fact.confirm")
  confirmUpstreamFundFact(
    @Param("projectId") projectId: string,
    @Param("fundFactId") fundFactId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ConfirmProjectUpstreamFundFactDto
  ) {
    return this.projects.confirmUpstreamFundFact(projectId, fundFactId, user.id, body);
  }

  @Get(":projectId/upstream-fund-facts/:fundFactId/confirmation-capability")
  @RequireProjectRole("project.upstream_fund_fact.confirm")
  upstreamFundConfirmationCapability(
    @Param("projectId") projectId: string,
    @Param("fundFactId") fundFactId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.projects.getUpstreamFundFactConfirmationCapability(
      projectId,
      fundFactId,
      user.id
    );
  }

  @Get(":projectId/construction-enterprise-deductions/capability")
  @RequireProjectRole("project.construction_enterprise_deduction.record")
  constructionEnterpriseDeductionCapability(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.constructionDeductionService().getCapability(projectId, user.id);
  }

  @Get(":projectId/construction-enterprise-deductions")
  @RequireScopedPositions(...OWNER_SETTLEMENT_PAYMENT_READ_ROLE_KEYS)
  constructionEnterpriseDeductions(
    @Param("projectId") projectId: string,
    @Query() query: ListProjectConstructionEnterpriseDeductionsDto
  ) {
    const rawPageSize = query.pageSize?.trim();
    const pageSize = rawPageSize ? Number(rawPageSize) : undefined;
    if (
      pageSize !== undefined &&
      (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 200)
    ) {
      throw new BadRequestException("扣费明细每页条数必须是 1 到 200 的整数");
    }
    return this.constructionDeductionService().listDeductions(projectId, {
      cursor: query.cursor?.trim() || undefined,
      pageSize
    });
  }

  @Post(":projectId/construction-enterprise-deductions")
  @RequireProjectRole("project.construction_enterprise_deduction.record")
  recordConstructionEnterpriseDeduction(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RecordProjectConstructionEnterpriseDeductionDto
  ) {
    return this.constructionDeductionService().recordDeduction(
      projectId,
      user.id,
      body
    );
  }

  @Get(":projectId/construction-payment-corrections/capability")
  @RequireProjectRole("project.construction_payment_correction.request")
  constructionPaymentCorrectionCapability(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.constructionPaymentCorrectionService().getCorrectionCapability(
      projectId,
      user.id
    );
  }

  @Post(":projectId/construction-payment-corrections")
  @RequireProjectRole("project.construction_payment_correction.request")
  requestConstructionPaymentCorrection(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RequestConstructionPaymentCorrectionDto
  ) {
    return this.constructionPaymentCorrectionService().requestCorrection(
      projectId,
      user.id,
      body
    );
  }

  @Post(":projectId/construction-payment-corrections/:sourceType/:originalFactId/confirmation")
  @RequireProjectRole("project.construction_payment_correction.confirm")
  confirmConstructionPaymentCorrection(
    @Param("projectId") projectId: string,
    @Param("sourceType")
    sourceType: RequestConstructionPaymentCorrectionDto["sourceType"],
    @Param("originalFactId") originalFactId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ConfirmConstructionPaymentCorrectionDto
  ) {
    if (
      sourceType !== "downstream_payment" &&
      sourceType !== "affiliate_remittance_to_company" &&
      sourceType !== "owner_payment_to_company" &&
      sourceType !== "affiliate_deduction"
    ) {
      throw new BadRequestException("施工企业付款更正来源类型不正确");
    }
    return this.constructionPaymentCorrectionService().confirmCorrection(
      projectId,
      sourceType,
      originalFactId,
      user.id,
      body
    );
  }

  @Post(":projectId/affiliate-contract-facts")
  @RequireProjectRole("project.affiliate_contract_fact.record")
  recordAffiliateContractFact(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RecordProjectAffiliateContractFactDto
  ) {
    return this.affiliateBusinessService().recordContractFact(projectId, user.id, body);
  }

  @Post(":projectId/affiliate-contract-facts/file-uploads")
  @RequireProjectRole("project.affiliate_contract_fact.record")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  uploadAffiliateContractPrivateFile(
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() { idempotencyKey }: UploadPrivateFileDto = new UploadPrivateFileDto()
  ) {
    return this.uploadPrivateFile(file, user, idempotencyKey, "施工企业合同依据");
  }

  @Post(":projectId/affiliate-contract-facts/:factId/confirmation")
  @RequireProjectRole("project.affiliate_contract_fact.confirm")
  confirmAffiliateContractFact(
    @Param("projectId") projectId: string,
    @Param("factId") factId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ConfirmProjectAffiliateBusinessFactDto
  ) {
    return this.affiliateBusinessService().confirmContractFact(
      projectId,
      factId,
      user.id,
      body
    );
  }

  @Post(":projectId/affiliate-contract-facts/:factId/void")
  @ServiceScopedAuth("服务层按登录人在目标项目上的合同部主管岗位或原录入人身份校验待确认表外合同作废撤回")
  voidAffiliateContractFact(
    @Param("projectId") projectId: string,
    @Param("factId") factId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: VoidProjectAffiliateContractFactDto
  ) {
    return this.affiliateBusinessService().voidPendingContractFact(
      projectId,
      factId,
      user.id,
      body
    );
  }

  @Post(":projectId/affiliate-settlement-facts")
  @RequireProjectRole("project.affiliate_settlement_fact.record")
  recordAffiliateSettlementFact(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RecordProjectAffiliateSettlementFactDto
  ) {
    return this.affiliateBusinessService().recordSettlementFact(projectId, user.id, body);
  }

  @Post(":projectId/affiliate-settlement-facts/file-uploads")
  @RequireProjectRole("project.affiliate_settlement_fact.record")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  uploadAffiliateSettlementPrivateFile(
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() { idempotencyKey }: UploadPrivateFileDto = new UploadPrivateFileDto()
  ) {
    return this.uploadPrivateFile(file, user, idempotencyKey, "施工企业结算依据");
  }

  @Post(":projectId/affiliate-settlement-facts/:factId/confirmation")
  @RequireProjectRole("project.affiliate_settlement_fact.confirm")
  confirmAffiliateSettlementFact(
    @Param("projectId") projectId: string,
    @Param("factId") factId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ConfirmProjectAffiliateBusinessFactDto
  ) {
    return this.affiliateBusinessService().confirmSettlementFact(
      projectId,
      factId,
      user.id,
      body
    );
  }

  @Post(":projectId/affiliate-payment-facts")
  @RequireProjectRole("project.affiliate_payment_fact.record")
  recordAffiliatePaymentFact(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RecordProjectAffiliatePaymentFactDto
  ) {
    return this.affiliateBusinessService().recordPaymentFact(projectId, user.id, body);
  }

  @Post(":projectId/affiliate-payment-facts/file-uploads")
  @RequireProjectRole("project.affiliate_payment_fact.record")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  uploadAffiliatePaymentPrivateFile(
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() { idempotencyKey }: UploadPrivateFileDto = new UploadPrivateFileDto()
  ) {
    return this.uploadPrivateFile(file, user, idempotencyKey, "施工企业付款依据");
  }

  @Post(":projectId/affiliate-payment-facts/:factId/confirmation")
  @RequireProjectRole("project.affiliate_payment_fact.confirm")
  confirmAffiliatePaymentFact(
    @Param("projectId") projectId: string,
    @Param("factId") factId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ConfirmProjectAffiliateBusinessFactDto
  ) {
    return this.affiliateBusinessService().confirmPaymentFact(
      projectId,
      factId,
      user.id,
      body
    );
  }

  @Post(":projectId/affiliate-business-facts/:factId/evidence")
  @RequireProjectRole("project.affiliate_business_fact.evidence_supplement")
  supplementAffiliateBusinessEvidence(
    @Param("projectId") projectId: string,
    @Param("factId") factId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: SupplementProjectAffiliateBusinessEvidenceDto
  ) {
    return this.affiliateBusinessService().supplementEvidence(
      projectId,
      factId,
      user.id,
      body
    );
  }

  @Post(":projectId/affiliate-business-facts/:factId/evidence-file-uploads")
  @RequireProjectRole("project.affiliate_business_fact.evidence_supplement")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  async uploadAffiliateBusinessEvidencePrivateFile(
    @Param("projectId") projectId: string,
    @Param("factId") factId: string,
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() { businessType, idempotencyKey }: UploadAffiliateEvidenceFileDto = new UploadAffiliateEvidenceFileDto()
  ) {
    await this.affiliateBusinessService().assertEvidenceUploadAllowed(
      projectId,
      factId,
      user.id,
      businessType
    );
    return this.uploadPrivateFile(file, user, idempotencyKey, "施工企业业务补充依据");
  }

  @Get(":projectId/owner-settlement-payments")
  @RequireScopedPositions(...OWNER_SETTLEMENT_PAYMENT_READ_ROLE_KEYS)
  ownerSettlementPayments(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.projects.getOwnerSettlementPaymentOverview(projectId, user.id);
  }

  @Post(":projectId/owner-settlements")
  @RequireProjectRole("project.owner_settlement.record")
  recordOwnerSettlement(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RecordProjectOwnerSettlementDto
  ) {
    return this.projects.recordOwnerSettlement(projectId, user.id, body);
  }

  @Post(":projectId/owner-settlements/file-uploads")
  @RequireProjectRole("project.owner_settlement.record")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  uploadOwnerSettlementFile(
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() { idempotencyKey }: UploadPrivateFileDto = new UploadPrivateFileDto()
  ) {
    return this.uploadPrivateFile(file, user, idempotencyKey, "业主结算凭证");
  }

  @Get(":projectId/owner-settlements/record-capability")
  @RequireProjectRole("project.owner_settlement.record")
  ownerSettlementRecordCapability(@Param("projectId") projectId: string) {
    return { projectId, availableActions: ["record_owner_settlement"] };
  }

  @Post(":projectId/owner-payments")
  @RequireProjectRole("project.upstream_fund_fact.record")
  recordOwnerPayment(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RecordProjectOwnerPaymentDto
  ) {
    return this.projects.recordOwnerPayment(projectId, user.id, body);
  }

  @Post(":projectId/owner-payments/file-uploads")
  @RequireProjectRole("project.upstream_fund_fact.record")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  uploadOwnerPaymentFile(
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() { idempotencyKey }: UploadPrivateFileDto = new UploadPrivateFileDto()
  ) {
    return this.uploadPrivateFile(file, user, idempotencyKey, "业主付款凭证");
  }

  @Post(":projectId/upstream-settlements")
  @RequireProjectRole("project.upstream_settlement.record")
  recordUpstreamSettlement(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RecordProjectUpstreamSettlementDto
  ) {
    return this.projects.recordUpstreamSettlement(projectId, user.id, body);
  }

  @Post(":projectId/upstream-settlements/:upstreamSettlementId/confirmation")
  @RequireProjectRole("project.upstream_settlement.confirm")
  confirmUpstreamSettlement(
    @Param("projectId") projectId: string,
    @Param("upstreamSettlementId") upstreamSettlementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ConfirmProjectUpstreamSettlementDto
  ) {
    return this.projects.confirmUpstreamSettlement(
      projectId,
      upstreamSettlementId,
      user.id,
      body
    );
  }

  @Get(":projectId/owner-contracts")
  @RequireScopedPositions(...LEDGER_READ_POSITION_KEYS)
  listOwnerContracts(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.ownerContractService().listByProject(projectId, user.id);
  }

  @Get(":projectId/owner-contracts/:ownerContractId")
  @RequireScopedPositions(...LEDGER_READ_POSITION_KEYS)
  getOwnerContract(
    @Param("projectId") projectId: string,
    @Param("ownerContractId") ownerContractId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.ownerContractService().getDetail(projectId, ownerContractId, user.id);
  }

  @Post(":projectId/owner-contracts/file-uploads")
  @RequireProjectRole("project.owner_contract.record")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  uploadOwnerContractFile(
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() { idempotencyKey }: UploadPrivateFileDto = new UploadPrivateFileDto()
  ) {
    return this.uploadPrivateFile(file, user, idempotencyKey, "业主主合同文件");
  }

  @Post(":projectId/owner-contracts")
  @RequireProjectRole("project.owner_contract.record")
  recordOwnerContract(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RecordProjectOwnerContractDto
  ) {
    return this.projects.recordOwnerContract(projectId, user.id, body);
  }

  @Post(":projectId/owner-contracts/:ownerContractId/confirmation")
  @RequireProjectRole("project.owner_contract.confirm")
  confirmOwnerContract(
    @Param("projectId") projectId: string,
    @Param("ownerContractId") ownerContractId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ConfirmProjectOwnerContractDto
  ) {
    return this.projects.confirmOwnerContract(projectId, ownerContractId, user.id, body);
  }

  @Post(":projectId/owner-contracts/:ownerContractId/return")
  @RequireProjectRole("project.owner_contract.confirm")
  returnOwnerContract(
    @Param("projectId") projectId: string,
    @Param("ownerContractId") ownerContractId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ReturnProjectOwnerContractDto
  ) {
    return this.ownerContractService().returnOwnerContract(projectId, ownerContractId, user.id, body);
  }

  @Post(":projectId/owner-contracts/:ownerContractId/withdraw")
  @RequireProjectRole("project.owner_contract.record")
  withdrawOwnerContract(
    @Param("projectId") projectId: string,
    @Param("ownerContractId") ownerContractId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: WithdrawProjectOwnerContractDto
  ) {
    return this.ownerContractService().withdrawOwnerContract(projectId, ownerContractId, user.id, body);
  }

  @Patch(":projectId/owner-contracts/:ownerContractId/draft")
  @RequireProjectRole("project.owner_contract.record")
  updateOwnerContractDraft(
    @Param("projectId") projectId: string,
    @Param("ownerContractId") ownerContractId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UpdateProjectOwnerContractDraftDto
  ) {
    return this.ownerContractService().updateOwnerContractDraft(projectId, ownerContractId, user.id, body);
  }

  @Post(":projectId/owner-contracts/:ownerContractId/resubmit")
  @RequireProjectRole("project.owner_contract.record")
  resubmitOwnerContract(
    @Param("projectId") projectId: string,
    @Param("ownerContractId") ownerContractId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ResubmitProjectOwnerContractDto
  ) {
    return this.ownerContractService().resubmitOwnerContract(projectId, ownerContractId, user.id, body);
  }

  @Post(":projectId/owner-contracts/:ownerContractId/abandon")
  @RequireProjectRole("project.owner_contract.record")
  abandonOwnerContract(
    @Param("projectId") projectId: string,
    @Param("ownerContractId") ownerContractId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: AbandonProjectOwnerContractDto
  ) {
    return this.ownerContractService().abandonOwnerContract(projectId, ownerContractId, user.id, body);
  }

  @Post(":projectId/owner-contracts/:ownerContractId/void")
  @RequireProjectRole("project.owner_contract.confirm")
  voidOwnerContract(
    @Param("projectId") projectId: string,
    @Param("ownerContractId") ownerContractId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: VoidProjectOwnerContractDto
  ) {
    return this.ownerContractService().voidOwnerContract(projectId, ownerContractId, user.id, body);
  }

  @Post(":projectId/owner-contracts/:ownerContractId/supplements")
  @RequireProjectRole("project.owner_contract.record")
  recordOwnerContractSupplement(
    @Param("projectId") projectId: string,
    @Param("ownerContractId") ownerContractId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RecordProjectOwnerContractSupplementDto
  ) {
    return this.ownerContractService().recordSupplement(projectId, ownerContractId, user.id, body);
  }

  @Post(":projectId/owner-contracts/:ownerContractId/supplements/:supplementId/confirmation")
  @RequireProjectRole("project.owner_contract.confirm")
  confirmOwnerContractSupplement(
    @Param("projectId") projectId: string,
    @Param("ownerContractId") ownerContractId: string,
    @Param("supplementId") supplementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ConfirmProjectOwnerContractDto
  ) {
    return this.ownerContractService().confirmSupplement(
      projectId,
      ownerContractId,
      supplementId,
      user.id,
      body
    );
  }

  @Post(":projectId/owner-contracts/:ownerContractId/supplements/:supplementId/return")
  @RequireProjectRole("project.owner_contract.confirm")
  returnOwnerContractSupplement(
    @Param("projectId") projectId: string,
    @Param("ownerContractId") ownerContractId: string,
    @Param("supplementId") supplementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ReturnProjectOwnerContractDto
  ) {
    return this.ownerContractService().returnSupplement(
      projectId,
      ownerContractId,
      supplementId,
      user.id,
      body
    );
  }

  @Post(":projectId/owner-contracts/:ownerContractId/supplements/:supplementId/withdraw")
  @RequireProjectRole("project.owner_contract.record")
  withdrawOwnerContractSupplement(
    @Param("projectId") projectId: string,
    @Param("ownerContractId") ownerContractId: string,
    @Param("supplementId") supplementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: WithdrawProjectOwnerContractDto
  ) {
    return this.ownerContractService().withdrawSupplement(
      projectId,
      ownerContractId,
      supplementId,
      user.id,
      body
    );
  }

  @Patch(":projectId/owner-contracts/:ownerContractId/supplements/:supplementId/draft")
  @RequireProjectRole("project.owner_contract.record")
  updateOwnerContractSupplementDraft(
    @Param("projectId") projectId: string,
    @Param("ownerContractId") ownerContractId: string,
    @Param("supplementId") supplementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UpdateProjectOwnerContractSupplementDraftDto
  ) {
    return this.ownerContractService().updateSupplementDraft(
      projectId,
      ownerContractId,
      supplementId,
      user.id,
      body
    );
  }

  @Post(":projectId/owner-contracts/:ownerContractId/supplements/:supplementId/resubmit")
  @RequireProjectRole("project.owner_contract.record")
  resubmitOwnerContractSupplement(
    @Param("projectId") projectId: string,
    @Param("ownerContractId") ownerContractId: string,
    @Param("supplementId") supplementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ResubmitProjectOwnerContractSupplementDto
  ) {
    return this.ownerContractService().resubmitSupplement(
      projectId,
      ownerContractId,
      supplementId,
      user.id,
      body
    );
  }

  @Post(":projectId/owner-contracts/:ownerContractId/supplements/:supplementId/abandon")
  @RequireProjectRole("project.owner_contract.record")
  abandonOwnerContractSupplement(
    @Param("projectId") projectId: string,
    @Param("ownerContractId") ownerContractId: string,
    @Param("supplementId") supplementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: AbandonProjectOwnerContractDto
  ) {
    return this.ownerContractService().abandonSupplement(
      projectId,
      ownerContractId,
      supplementId,
      user.id,
      body
    );
  }

  @Post(":projectId/owner-contracts/:ownerContractId/supplements/:supplementId/void")
  @RequireProjectRole("project.owner_contract.confirm")
  voidOwnerContractSupplement(
    @Param("projectId") projectId: string,
    @Param("ownerContractId") ownerContractId: string,
    @Param("supplementId") supplementId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: VoidProjectOwnerContractDto
  ) {
    return this.ownerContractService().voidSupplement(
      projectId,
      ownerContractId,
      supplementId,
      user.id,
      body
    );
  }

  private uploadPrivateFile(
    file: DiskOrMemoryUploadedFile | undefined,
    user: AuthenticatedUser,
    idempotencyKey: string | undefined,
    label: string
  ) {
    if (!file) throw new BadRequestException(`请选择要上传的${label}文件`);
    if (!this.files) {
      throw new BadRequestException(`${label}文件服务暂不可用，请稍后重试`);
    }
    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: user.id,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey })
    });
  }

  @Post(":projectId/financing-quotas/:quotaId/approval")
  @RequireProjectRole("project.financing_quota.approve")
  reviewProjectFinancingQuota(
    @Param("projectId") projectId: string,
    @Param("quotaId") quotaId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ReviewProjectFinancingQuotaDto
  ) {
    return this.projects.reviewProjectFinancingQuota(projectId, quotaId, user.id, body);
  }

  @Post(":projectId/financing-quotas/:quotaId/termination")
  @RequireProjectRole("project.financing_quota.terminate")
  terminateProjectFinancingQuota(
    @Param("projectId") projectId: string,
    @Param("quotaId") quotaId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: TerminateProjectFinancingQuotaDto
  ) {
    return this.projects.terminateProjectFinancingQuota(projectId, quotaId, user.id, body);
  }

  @Post(":projectId/financing-quotas/:quotaId/withdrawal")
  @RequireScopedPositions(...PROJECT_OVERVIEW_READ_POSITION_KEYS)
  withdrawProjectFinancingQuota(
    @Param("projectId") projectId: string,
    @Param("quotaId") quotaId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: WithdrawProjectQuotaDto
  ) {
    return this.projects.withdrawProjectFinancingQuota(projectId, quotaId, user.id, body);
  }

  @Patch(":projectId/financing-quotas/:quotaId/draft")
  @RequireScopedPositions(...PROJECT_OVERVIEW_READ_POSITION_KEYS)
  updateProjectFinancingQuotaDraft(
    @Param("projectId") projectId: string,
    @Param("quotaId") quotaId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UpdateProjectFinancingQuotaDraftDto
  ) {
    return this.projects.updateProjectFinancingQuotaDraft(projectId, quotaId, user.id, body);
  }

  @Post(":projectId/financing-quotas/:quotaId/resubmission")
  @RequireScopedPositions(...PROJECT_OVERVIEW_READ_POSITION_KEYS)
  resubmitProjectFinancingQuota(
    @Param("projectId") projectId: string,
    @Param("quotaId") quotaId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ResubmitProjectFinancingQuotaDto
  ) {
    return this.projects.resubmitProjectFinancingQuota(projectId, quotaId, user.id, body);
  }

  @Post(":projectId/financing-quotas/:quotaId/abandonment")
  @RequireScopedPositions(...PROJECT_OVERVIEW_READ_POSITION_KEYS)
  abandonProjectFinancingQuota(
    @Param("projectId") projectId: string,
    @Param("quotaId") quotaId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: AbandonProjectQuotaDto
  ) {
    return this.projects.abandonProjectFinancingQuota(projectId, quotaId, user.id, body);
  }

  @Get(":projectId/settlement-exception-quotas")
  @RequireScopedPositions(...PROJECT_OVERVIEW_READ_POSITION_KEYS)
  listSettlementExceptionQuotas(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.projects.listSettlementExceptionQuotas(projectId, user.id);
  }

  @Post(":projectId/settlement-exception-quotas/:quotaId/withdrawal")
  @ServiceScopedAuth("服务层按结算例外额度发起人及首位审批同意前规则校验撤回权限")
  withdrawSettlementExceptionQuota(
    @Param("projectId") projectId: string,
    @Param("quotaId") quotaId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: WithdrawProjectQuotaDto
  ) {
    return this.projects.withdrawSettlementExceptionQuota(projectId, quotaId, user.id, body);
  }

  @Patch(":projectId/settlement-exception-quotas/:quotaId/draft")
  @ServiceScopedAuth("服务层按结算例外额度草稿发起人校验编辑权限")
  updateSettlementExceptionQuotaDraft(
    @Param("projectId") projectId: string,
    @Param("quotaId") quotaId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UpdateSettlementExceptionQuotaDraftDto
  ) {
    return this.projects.updateSettlementExceptionQuotaDraft(projectId, quotaId, user.id, body);
  }

  @Post(":projectId/settlement-exception-quotas/:quotaId/resubmission")
  @ServiceScopedAuth("服务层按结算例外额度草稿发起人校验重提权限")
  resubmitSettlementExceptionQuota(
    @Param("projectId") projectId: string,
    @Param("quotaId") quotaId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ResubmitSettlementExceptionQuotaDto
  ) {
    return this.projects.resubmitSettlementExceptionQuota(projectId, quotaId, user.id, body);
  }

  @Post(":projectId/settlement-exception-quotas/:quotaId/abandonment")
  @ServiceScopedAuth("服务层按结算例外额度草稿发起人校验放弃权限")
  abandonSettlementExceptionQuota(
    @Param("projectId") projectId: string,
    @Param("quotaId") quotaId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: AbandonProjectQuotaDto
  ) {
    return this.projects.abandonSettlementExceptionQuota(projectId, quotaId, user.id, body);
  }
}
