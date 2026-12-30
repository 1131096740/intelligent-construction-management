import { hasLedgerExportFilters, normalizeLedgerExportQuery } from "../core-flow/ledger-export-query";
import {
  ContractLedgerExportQueryDto,
  ContractLifecycleLedgerQueryDto
} from "../core-flow/dto/ledger-query.dto";
import { toQueryRecord } from "../validation/dto-input-helpers";
import { ContractWorkCompletionService } from "./contract-work-completion.service";
import { ContractWorkCompletionApprovalService } from "./contract-work-completion-approval.service";
import { ContractWorkCompletionNotificationService } from "./contract-work-completion-notification.service";
import {
  CreateContractWorkCompletionDraftDto,
  ReviewContractWorkCompletionDto,
  ReviseContractWorkCompletionDraftDto,
  WithdrawContractWorkCompletionDto
} from "./dto/contract-work-completion.dto";
import { RetryDutyNotificationDto } from "../approval/retry-duty-notification.dto";
import { ContractDutyNotificationService } from "./contract-duty-notification.service";
import { ContractV2ArchiveService } from "./contract-v2-archive.service";
import {
  ConfirmSignedContractArchiveV2Dto,
  ReturnSignedContractArchiveV2Dto,
  SignedContractArchiveV2Pipe,
  SignedContractArchiveV2RequestDto,
  SubmitSignedContractArchiveV2Dto,
  WithdrawSignedContractArchiveV2Dto,
  type SignedContractArchiveV2Request
} from "./dto/contract-lifecycle-v2.dto";
import { ContractV2SubmissionService } from "./contract-v2-submission.service";
import { ConfirmContractSealV2Dto } from "./dto/contract-lifecycle-v2.dto";
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  StreamableFile,
  Optional,
  InternalServerErrorException
} from "@nestjs/common";
import { IsNotEmpty, IsString } from "class-validator";
import {
  CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS,
  CONTRACT_SETTLEMENT_LEDGER_EXPORT_ROLE_KEYS,
  CONTRACT_WORKBENCH_VIEWS,
  DRAFT_LEDGER_VIEWS,
  type ContractWorkbenchView,
  type DraftLedgerView
} from "@jiangkong/shared-domain";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { RequireScopedPositions } from "../auth/decorators/require-positions.decorator";
import { RequireProjectRole } from "../auth/decorators/require-project-role.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { LEDGER_READ_POSITION_KEYS } from "../auth/ledger-read-positions";
import { XLSX_MIME } from "../core-flow/ledger-excel";
import { ContractNumberingService } from "../contract-workbench/contract-numbering.service";
import { ContractWorkbenchService } from "../contract-workbench/contract-workbench.service";
import { PristineDraftDeletionService } from "../contract-workbench/pristine-draft-deletion.service";
import { ContractReadService } from "./contract-read.service";
import { ContractWorkbenchUnifiedService } from "./contract-workbench-unified.service";
import {
  ContractLedgerCrossCountsQueryDto,
  ContractWorkbenchUnifiedExportQueryDto,
  ContractWorkbenchUnifiedQueryDto
} from "./dto/contract-workbench-unified.dto";
import { ContractEffectiveTaxService } from "./contract-effective-tax.service";
import { ContractTypeCorrectionService } from "./contract-type-correction.service";
import { ContractSignedChangeService } from "./contract-signed-change.service";
import { ContractService } from "./contract.service";
import { AssignContractApprovalDto } from "./dto/assign-contract-approval.dto";
import { ConfirmContractArchiveDto } from "./dto/confirm-contract-archive.dto";
import { CorrectContractTypeDto } from "./dto/correct-contract-type.dto";
import { CreateContractDraftDto } from "./dto/create-contract.dto";
import { GenerateContractPdfArchiveDto } from "./dto/generate-contract-pdf-archive.dto";
import { ReviewContractApprovalDto } from "./dto/review-contract-approval.dto";
import { WithdrawContractApprovalDto } from "./dto/withdraw-contract-approval.dto";
import { UploadContractArchiveFileDto } from "./dto/upload-contract-archive-file.dto";
import {
  AbandonSignedContractChangeDto,
  ReviewSignedContractChangeDto,
  SubmitSignedContractChangeDto,
  SubmitContractTaxRevisionDto,
  UpdateSignedContractChangeDraftDto,
  WithdrawSignedContractChangeDto
} from "./dto/signed-contract-change.dto";
import { AbandonContractDraftDto } from "./dto/abandon-contract-draft.dto";
import {
  ConfirmCounterpartySignedFileDto,
  UploadCounterpartySignedFileDto
} from "./dto/contract-formal-file.dto";
import { SetContractAuthorizationDto } from "./dto/contract-authorization.dto";
import { ContractFormalFileService } from "./contract-formal-file.service";
import { ContractAuthorizationService } from "./contract-authorization.service";
import { ContractSealService } from "./contract-seal.service";
import {
  ConfirmMutuallySignedContractDto,
  InvalidateContractSigningDto,
  ReturnContractFormalFileDto,
  UploadMutuallySignedContractDto
} from "./dto/contract-seal.dto";

export class ContractCreateOptionsQueryDto {
  @IsString({ message: "项目参数必须为字符串" })
  @IsNotEmpty({ message: "项目不能为空" })
  projectId!: string;
}

@Controller("contracts")
export class ContractController {
  constructor(
    private readonly contracts: ContractService,
    private readonly contractRead: ContractReadService,
    private readonly workbench: ContractWorkbenchService,
    private readonly projectVisibility: ProjectVisibilityService,
    @Optional() private readonly formalFiles?: ContractFormalFileService,
    @Optional() private readonly authorizations?: ContractAuthorizationService,
    @Optional() private readonly seals?: ContractSealService,
    @Optional() private readonly pristineDeletion?: PristineDraftDeletionService,
    @Optional() private readonly preciseLifecycle?: ContractV2SubmissionService,
    @Optional() private readonly signedArchives?: ContractV2ArchiveService,
    @Optional() private readonly dutyNotifications?: ContractDutyNotificationService,
    @Optional() private readonly signedChanges?: ContractSignedChangeService,
    @Optional() private readonly effectiveTax?: ContractEffectiveTaxService,
    @Optional() private readonly workCompletion?: ContractWorkCompletionService,
    @Optional() private readonly workCompletionApproval?: ContractWorkCompletionApprovalService,
    @Optional() private readonly workCompletionNotifications?: ContractWorkCompletionNotificationService,
    @Optional() private readonly unifiedWorkbench?: ContractWorkbenchUnifiedService,
    @Optional() private readonly typeCorrection?: ContractTypeCorrectionService
  ) {}

  @Get(":contractVersionId/duty-sms")
  @ServiceScopedAuth("服务层按当前待办与经办责任身份校验合同与履约短信状态查询权限")
  async dutySmsStatus(@Param("contractVersionId") versionId:string,@CurrentUser() user:AuthenticatedUser) {
    const [versionNotices,completionNotices]=await Promise.all([
      this.dutyNotifications?.notificationStatus(versionId,user.id)??[],
      this.workCompletionNotifications?.notificationStatusForVersion(versionId,user.id)??[]
    ]);
    return {notices:[...versionNotices,...completionNotices],configured:this.dutyNotifications?.isConfigured()??false};
  }

  @Post(":contractVersionId/duty-sms/retry")
  @ServiceScopedAuth("服务层按当前待办与经办责任身份校验合同与履约短信重发权限")
  async retryDutySms(@Param("contractVersionId") versionId:string,@CurrentUser() user:AuthenticatedUser,@Body() input:RetryDutyNotificationDto) {
    const completionNotice=await this.workCompletionNotifications?.retry(versionId,user.id,input.attemptId);
    if(completionNotice)return completionNotice;
    if(!this.dutyNotifications)throw new BadRequestException("短信通知暂不可用");
    return this.dutyNotifications.retry(versionId,user.id,input.attemptId);
  }

  // 创建合同草稿：合同员或合同部主管从已发布模板快照初始化工作台草稿。
  @Post()
  @RequireProjectRole("contract.create")
  create(
    @Body() body: CreateContractDraftDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.contracts.createDraft(body, user.id);
  }

  @Get("create-capability")
  @RequireProjectRole("contract.create")
  async createCapability(
    @Query("projectId") projectId: string,
    @Query("relationship") relationship: string | undefined,
    @CurrentUser() user: AuthenticatedUser
  ) {
    const availableActions = ["create_contract_draft"];
    if (relationship === "upward" && await this.contracts.canCreateUpwardPendingDraft(projectId, user.id)) {
      availableActions.push("create_upward_direct_draft");
    }
    return { projectId, availableActions };
  }

  @Get(":contractVersionId/work-completions")
  @ServiceScopedAuth("服务层按合同经办人、项目审批岗位及冻结审批节点身份校验履约登记读取权限")
  viewWorkCompletions(@Param("contractVersionId") versionId: string, @CurrentUser() user: AuthenticatedUser) {
    if (!this.workCompletionApproval) throw new InternalServerErrorException("履约确认服务尚未就绪");
    return this.workCompletionApproval.view(versionId, user.id);
  }

  @Post(":contractVersionId/work-completion-drafts")
  @RequireProjectRole("contract.create")
  createWorkCompletionDraft(
    @Param("contractVersionId") versionId: string,
    @Body() body: CreateContractWorkCompletionDraftDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    if (!this.workCompletion) throw new InternalServerErrorException("履约登记服务尚未就绪");
    return this.workCompletion.createDraft(versionId, user.id, body);
  }

  @Patch(":contractVersionId/work-completions/:completionId")
  @RequireProjectRole("contract.create")
  reviseWorkCompletionDraft(
    @Param("contractVersionId") versionId: string, @Param("completionId") completionId: string,
    @Body() body: ReviseContractWorkCompletionDraftDto, @CurrentUser() user: AuthenticatedUser
  ) {
    if (!this.workCompletion) throw new InternalServerErrorException("履约登记服务尚未就绪");
    return this.workCompletion.reviseDraft(versionId, completionId, user.id, body);
  }

  @Post(":contractVersionId/work-completions/:completionId/submission")
  @RequireProjectRole("contract.create")
  submitWorkCompletion(
    @Param("contractVersionId") versionId: string, @Param("completionId") completionId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    if (!this.workCompletionApproval) throw new InternalServerErrorException("履约确认服务尚未就绪");
    return this.workCompletionApproval.submit(versionId, completionId, user.id);
  }

  @Post(":contractVersionId/work-completions/:completionId/approval")
  @ServiceScopedAuth("服务层按当前冻结审批节点候选人及有效委托身份校验履约确认权限")
  reviewWorkCompletion(
    @Param("contractVersionId") versionId: string, @Param("completionId") completionId: string,
    @Body() body: ReviewContractWorkCompletionDto, @CurrentUser() user: AuthenticatedUser
  ) {
    if (!this.workCompletionApproval) throw new InternalServerErrorException("履约确认服务尚未就绪");
    return this.workCompletionApproval.review(versionId, completionId, user.id, body);
  }

  @Post(":contractVersionId/work-completions/:completionId/withdrawal")
  @ServiceScopedAuth("服务层按履约确认发起人及首位审批同意前规则校验撤回权限")
  withdrawWorkCompletion(
    @Param("contractVersionId") versionId: string,
    @Param("completionId") completionId: string,
    @Body() body: WithdrawContractWorkCompletionDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    if (!this.workCompletionApproval) throw new InternalServerErrorException("履约确认服务尚未就绪");
    return this.workCompletionApproval.withdraw(versionId, completionId, user.id, body);
  }

  @Get(":contractVersionId/tax-revisions")
  @ServiceScopedAuth("服务层按合同经办人及合同部主管身份校验税务资料读取权限")
  listTaxRevisions(@Param("contractVersionId") versionId: string, @CurrentUser() user: AuthenticatedUser) {
    if (!this.effectiveTax) throw new InternalServerErrorException("合同税务服务尚未就绪");
    return this.effectiveTax.list(versionId, user.id);
  }

  @Post(":contractVersionId/tax-revisions")
  @ServiceScopedAuth("服务层校验冻结经办人及合同部主管身份后允许提交税务修订")
  submitTaxRevision(
    @Param("contractVersionId") versionId: string, @CurrentUser() user: AuthenticatedUser,
    @Body() body: SubmitContractTaxRevisionDto
  ) {
    if (!this.effectiveTax) throw new InternalServerErrorException("合同税务服务尚未就绪");
    return this.effectiveTax.submit(versionId, user.id, body);
  }

  @Post(":contractVersionId/tax-revisions/:revisionId/review")
  @ServiceScopedAuth("服务层校验全局或项目合同部主管身份后允许复核税务修订")
  reviewTaxRevision(
    @Param("contractVersionId") versionId: string, @Param("revisionId") revisionId: string,
    @CurrentUser() user: AuthenticatedUser, @Body() body: ReviewSignedContractChangeDto
  ) {
    if (!this.effectiveTax) throw new InternalServerErrorException("合同税务服务尚未就绪");
    return this.effectiveTax.review(versionId, revisionId, user.id, body);
  }

  @Post(":contractVersionId/type-correction")
  @ServiceScopedAuth("服务层严格校验在任全局合同部主管（禁止 super_admin）与密码二次确认后，仅允许零业务已生效 v1 表内合同在 other 与 general_direct_payment 间受控纠偏")
  correctEffectiveContractType(
    @Param("contractVersionId") versionId: string,
    @Body() body: CorrectContractTypeDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    if (!this.typeCorrection) {
      throw new InternalServerErrorException("合同类型纠偏服务尚未就绪");
    }
    return this.typeCorrection.correctType(versionId, user.id, body);
  }

  @Get(":contractVersionId/signed-changes")
  @ServiceScopedAuth("服务层按合同经办人及合同部主管身份校验已签补充协议查看权限")
  listSignedChanges(@Param("contractVersionId") versionId: string, @CurrentUser() user: AuthenticatedUser) {
    if (!this.signedChanges) throw new InternalServerErrorException("补充协议服务尚未就绪");
    return this.signedChanges.list(versionId, user.id);
  }

  @Post(":contractVersionId/signed-changes")
  @RequireProjectRole("contract.create")
  submitSignedChange(
    @Param("contractVersionId") versionId: string,
    @Body() body: SubmitSignedContractChangeDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    if (!this.signedChanges) throw new InternalServerErrorException("补充协议服务尚未就绪");
    return this.signedChanges.submit(versionId, user.id, body);
  }

  @Post(":contractVersionId/signed-changes/:changeId/review")
  @RequireProjectRole("contract.archive.confirm")
  reviewSignedChange(
    @Param("contractVersionId") versionId: string,
    @Param("changeId") changeId: string,
    @Body() body: ReviewSignedContractChangeDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    if (!this.signedChanges) throw new InternalServerErrorException("补充协议服务尚未就绪");
    return this.signedChanges.review(versionId, changeId, user.id, body);
  }

  @Post(":contractVersionId/signed-changes/:changeId/withdraw")
  @RequireProjectRole("contract.create")
  withdrawSignedChange(
    @Param("contractVersionId") versionId: string,
    @Param("changeId") changeId: string,
    @Body() body: WithdrawSignedContractChangeDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    if (!this.signedChanges) throw new InternalServerErrorException("补充协议服务尚未就绪");
    return this.signedChanges.withdraw(versionId, changeId, user.id, body);
  }

  @Patch(":contractVersionId/signed-changes/:changeId/draft")
  @RequireProjectRole("contract.create")
  updateSignedChangeDraft(
    @Param("contractVersionId") versionId: string,
    @Param("changeId") changeId: string,
    @Body() body: UpdateSignedContractChangeDraftDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    if (!this.signedChanges) throw new InternalServerErrorException("补充协议服务尚未就绪");
    return this.signedChanges.updateDraft(versionId, changeId, user.id, body);
  }

  @Post(":contractVersionId/signed-changes/:changeId/resubmit")
  @RequireProjectRole("contract.create")
  resubmitSignedChangeDraft(
    @Param("contractVersionId") versionId: string,
    @Param("changeId") changeId: string,
    @Body() body: UpdateSignedContractChangeDraftDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    if (!this.signedChanges) throw new InternalServerErrorException("补充协议服务尚未就绪");
    return this.signedChanges.resubmitDraft(versionId, changeId, user.id, body);
  }

  @Post(":contractVersionId/signed-changes/:changeId/abandon")
  @RequireProjectRole("contract.create")
  abandonSignedChangeDraft(
    @Param("contractVersionId") versionId: string,
    @Param("changeId") changeId: string,
    @Body() body: AbandonSignedContractChangeDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    if (!this.signedChanges) throw new InternalServerErrorException("补充协议服务尚未就绪");
    return this.signedChanges.abandonDraft(versionId, changeId, user.id, body);
  }

  @Post(":contractVersionId/abandonment")
  @RequireProjectRole("contract.draft.delete")
  abandonDraft(
    @Param("contractVersionId") contractVersionId: string,
    @Body() body: AbandonContractDraftDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    if (body.action === "delete_pristine_draft") {
      if (!this.pristineDeletion) {
        throw new InternalServerErrorException("合同草稿删除服务不可用");
      }
      return this.pristineDeletion.deletePristineDraft(contractVersionId, user.id, {
        expectedRevision: body.expectedRevision,
        ...(body.reason ? { reason: body.reason } : {}),
        ...(body.currentPassword ? { currentPassword: body.currentPassword } : {})
      });
    }
    return this.contracts.abandonDraft(contractVersionId, user.id, body);
  }

  @Get(":contractVersionId/change-eligibility")
  @RequireProjectRole("contract.create")
  changeEligibility(@Param("contractVersionId") contractVersionId: string) {
    return this.contracts.changeEligibility(contractVersionId);
  }

  @Get()
  @RequireScopedPositions(...LEDGER_READ_POSITION_KEYS)
  @ServiceScopedAuth("服务层按登录人可见项目与分项目角色严格过滤近期合同列表")
  async list(@CurrentUser() user: AuthenticatedUser, @Query("limit") limit?: string, @Headers("x-contract-numeric-protocol") protocol?: string) {
    return this.contractRead.listRecent(
      limit,
      await this.projectVisibility.visibleProjectIds(user.id),
      { actorUserId: user.id, ...(protocol === undefined ? {} : { numericProtocol: protocol }) }
    );
  }

  @Get("lifecycle-ledger")
  @RequireScopedPositions(...LEDGER_READ_POSITION_KEYS)
  @ServiceScopedAuth("服务层按登录人可见项目与分项目角色严格过滤合同生命周期台账")
  async lifecycleLedger(
    @CurrentUser() user: AuthenticatedUser,
    @Query("view") rawView?: string,
    @Query("page") page?: string,
    @Query("pageSize") pageSize?: string,
    @Headers("x-contract-numeric-protocol") protocol?: string,
    @Query() query?: ContractLifecycleLedgerQueryDto
  ) {
    const view = DRAFT_LEDGER_VIEWS.includes(rawView as DraftLedgerView)
      ? rawView as DraftLedgerView
      : "formal_ledger";
    const queryRecord = query ? toQueryRecord(query) : undefined;
    const normalizedQuery = queryRecord && Object.keys(queryRecord).length > 0 ? normalizeLedgerExportQuery(queryRecord) : undefined;
    const args = [view, page, pageSize, await this.projectVisibility.visibleProjectIds(user.id), user.id] as const;
    if (
      normalizedQuery &&
      (queryRecord?.scope === "formal_ledger" ||
        hasLedgerExportFilters(normalizedQuery) ||
        normalizedQuery.sortField)
    ) {
      return this.contractRead.lifecycleLedger(...args, protocol, { query: normalizedQuery });
    }
    return protocol === undefined ? this.contractRead.lifecycleLedger(...args) : this.contractRead.lifecycleLedger(...args, protocol);
  }

  @Get("workbench")
  @RequireScopedPositions(...LEDGER_READ_POSITION_KEYS)
  @ServiceScopedAuth("服务层按登录人可见项目与分项目角色严格过滤合同工作台台账")
  async workbenchLedger(
    @CurrentUser() user: AuthenticatedUser,
    @Query("view") rawView?: string,
    @Query("page") page?: string,
    @Query("pageSize") pageSize?: string,
    @Headers("x-contract-numeric-protocol") protocol?: string
  ) {
    const view = CONTRACT_WORKBENCH_VIEWS.includes(rawView as ContractWorkbenchView)
      ? rawView as ContractWorkbenchView
      : "all";
    const args = [view, page, pageSize, await this.projectVisibility.visibleProjectIds(user.id), user.id] as const;
    return protocol === undefined ? this.contractRead.workbenchLedger(...args) : this.contractRead.workbenchLedger(...args, protocol);
  }

  @Get("workbench-unified")
  @RequireScopedPositions(...CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS)
  @ServiceScopedAuth("服务层按登录人可见项目、分项目角色与草稿隐私边界严格过滤统一合同工作台")
  async workbenchUnified(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query?: ContractWorkbenchUnifiedQueryDto
  ) {
    if (!this.unifiedWorkbench) {
      throw new InternalServerErrorException("统一合同工作台服务尚未就绪");
    }
    return this.unifiedWorkbench.listUnified(user.id, query ?? {});
  }

  @Get("workbench-unified/export")
  @RequireScopedPositions(...CONTRACT_SETTLEMENT_LEDGER_EXPORT_ROLE_KEYS)
  @ServiceScopedAuth("服务层按分项目导出岗位与当前筛选条件全量导出统一合同工作台")
  async exportWorkbenchUnified(
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true })
    response: { set: (headers: Record<string, string>) => void },
    @Query() query?: ContractWorkbenchUnifiedExportQueryDto
  ) {
    if (!this.unifiedWorkbench) {
      throw new InternalServerErrorException("统一合同工作台服务尚未就绪");
    }
    const exportableProjectIds = await this.exportableProjectIds(user.id);
    const result = await this.unifiedWorkbench.exportUnified(
      user.id,
      exportableProjectIds,
      query ?? {}
    );
    response.set({
      "Content-Type": XLSX_MIME,
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(result.fileName)}`,
      "Content-Length": String(result.buffer.length)
    });
    return new StreamableFile(result.buffer);
  }

  @Get("ledger-cross-counts")
  @RequireScopedPositions(...CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS)
  @ServiceScopedAuth("服务层按登录人可见项目返回工作台办理中与台账已生效同源对账计数")
  async ledgerCrossCounts(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query?: ContractLedgerCrossCountsQueryDto
  ) {
    if (!this.unifiedWorkbench) {
      throw new InternalServerErrorException("统一合同工作台服务尚未就绪");
    }
    return this.unifiedWorkbench.getLedgerCrossCounts(user.id, query?.projectId);
  }

  @Get("ledger-export")
  @RequireScopedPositions(...CONTRACT_SETTLEMENT_LEDGER_EXPORT_ROLE_KEYS)
  @ServiceScopedAuth("服务层通过exportableProjectIds按分项目导出岗位严格过滤并导出合同台账")
  async exportLedger(
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true })
    response: { set: (headers: Record<string, string>) => void },
    @Query() query?: ContractLedgerExportQueryDto,
    @Headers("x-contract-numeric-protocol") protocol?: string
  ) {
    const visibleProjectIds = await this.exportableProjectIds(user.id);
    const queryRecord = query ? toQueryRecord(query) : undefined;
    const result = (!queryRecord || Object.keys(queryRecord).length === 0) && protocol === undefined
      ? await this.contractRead.exportLedger(visibleProjectIds, user.id)
      : await this.contractRead.exportLedger(
          visibleProjectIds,
          user.id,
          queryRecord,
          protocol
        );
    response.set({
      "Content-Type": XLSX_MIME,
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(result.fileName)}`,
      "Content-Length": String(result.buffer.length)
    });
    return new StreamableFile(result.buffer);
  }

  private async exportableProjectIds(userId: string): Promise<string[]> {
    const visibleProjectIds = await this.projectVisibility.visibleProjectIds(userId);
    if (!visibleProjectIds.length || typeof this.projectVisibility.effectiveRoleKeysByProject !== "function") {
      return visibleProjectIds;
    }
    const rolesByProject = await this.projectVisibility.effectiveRoleKeysByProject(userId, visibleProjectIds);
    const exportable = visibleProjectIds.filter((projectId) =>
      (rolesByProject.get(projectId) ?? []).some((role) =>
        (CONTRACT_SETTLEMENT_LEDGER_EXPORT_ROLE_KEYS as readonly string[]).includes(role)
      )
    );
    if (!exportable.length) {
      throw new ForbiddenException("当前账号缺少导出所选项目合同台账的岗位权限");
    }
    return exportable;
  }

  @Get("settlement-create-options")
  @RequireProjectRole("settlement.create")
  settlementCreateOptions(
    @Query() query: ContractCreateOptionsQueryDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.contractRead.listCreateOptions(query.projectId, {
      actorUserId: user.id,
      requiredAction: "settlement.create"
    });
  }

  @Get("payment-create-options")
  @RequireProjectRole("payment.create")
  paymentCreateOptions(
    @Query() query: ContractCreateOptionsQueryDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.contractRead.listCreateOptions(query.projectId, {
      includeAffiliateFacts: true,
      actorUserId: user.id,
      requiredAction: "payment.create"
    });
  }

  @Get(":contractId")
  @ServiceScopedAuth("服务层按登录人可见项目与分项目角色过滤合同详情")
  async detail(
    @Param("contractId") contractId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query("versionId") versionId?: string,
    @Headers("x-contract-numeric-protocol") protocol?: string
  ) {
    const args = [contractId, await this.projectVisibility.visibleProjectIds(user.id), user.id, versionId] as const;
    return protocol === undefined ? this.contractRead.getDetail(...args) : this.contractRead.getDetail(...args, protocol);
  }

  @Post(":contractVersionId/readiness")
  @RequireProjectRole("contract.submit")
  checkReadiness(
    @Param("contractVersionId") contractVersionId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.workbench.checkReadiness(contractVersionId, user.id);
  }

  @Post(":contractVersionId/authorizations")
  @RequireProjectRole("contract.submit")
  setAuthorization(
    @Param("contractVersionId") contractVersionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: SetContractAuthorizationDto
  ) {
    if (!this.authorizations) throw new InternalServerErrorException("合同授权服务暂不可用，请稍后重试");
    return this.authorizations.setSide(contractVersionId, user.id, body);
  }

  @Get(":contractVersionId/authorizations/readiness")
  @RequireProjectRole("contract.submit")
  authorizationReadiness(@Param("contractVersionId") contractVersionId: string) {
    if (!this.authorizations) throw new InternalServerErrorException("合同授权服务暂不可用，请稍后重试");
    return this.authorizations.ready(contractVersionId);
  }

  @Post(":contractVersionId/approval")
  @RequireProjectRole("contract.approve")
  async reviewApproval(
    @Param("contractVersionId") contractVersionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ReviewContractApprovalDto
  ) {
    const precise = await this.preciseLifecycle?.reviewIfV2(contractVersionId, user.id, body);
    if (!precise && body.expectedParallelApprovalEpoch !== undefined) {
      throw new BadRequestException("当前合同不支持并联审批轮次");
    }
    return precise ?? this.contracts.reviewApproval(contractVersionId, user.id, body);
  }

  @Post(":contractVersionId/approval-transfer")
  @RequireProjectRole("contract.approve")
  transferApproval(
    @Param("contractVersionId") contractVersionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: AssignContractApprovalDto
  ) {
    return this.contracts.transferApproval(contractVersionId, user.id, body);
  }

  @Post(":contractVersionId/approval-delegation")
  @RequireProjectRole("contract.approve")
  delegateApproval(
    @Param("contractVersionId") contractVersionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: AssignContractApprovalDto
  ) {
    return this.contracts.delegateApproval(contractVersionId, user.id, body);
  }

  @Post(":contractVersionId/approval-withdrawal")
  @ServiceScopedAuth("服务层校验合同审批申请人身份后允许撤回")
  withdrawApproval(
    @Param("contractVersionId") contractVersionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: WithdrawContractApprovalDto
  ) {
    return this.contracts.withdrawApproval(contractVersionId, user.id, body);
  }

  @Get(":contractVersionId/archive-requests/:idempotencyKey")
  @RequireProjectRole("contract.submit")
  archiveResult(@Param("contractVersionId") id: string, @Param("idempotencyKey", new ParseUUIDPipe({ version: "4" })) key: string, @CurrentUser() user: AuthenticatedUser) {
    if (!this.signedArchives) throw new InternalServerErrorException("合同归档服务尚未就绪");
    return this.signedArchives.getArchiveResult(id, user.id, key);
  }

  @Post(":contractVersionId/signed-archive")
  @RequireProjectRole("contract.submit")
  archiveSignedContract(@Param("contractVersionId") id: string, @CurrentUser() user: AuthenticatedUser, @Body(SignedContractArchiveV2Pipe) body: SignedContractArchiveV2RequestDto) {
    if (!this.signedArchives) throw new InternalServerErrorException("合同归档服务暂不可用");
    const request = body as unknown as SignedContractArchiveV2Request;
    return request.archiveSource === "direct_signed"
      ? this.signedArchives.registerDirect(id, user.id, request)
      : this.signedArchives.archive(id, user.id, request);
  }

  @Post(":contractVersionId/signed-archive-submissions")
  @RequireProjectRole("contract.submit")
  submitSignedArchiveForDirectorConfirm(
    @Param("contractVersionId") id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: SubmitSignedContractArchiveV2Dto
  ) {
    if (!this.signedArchives) throw new InternalServerErrorException("合同归档服务暂不可用");
    return this.signedArchives.submitForDirectorConfirm(id, user.id, body);
  }

  @Post(":contractVersionId/signed-archive-submissions/:reviewId/confirm")
  @RequireProjectRole("contract.archive.confirm")
  confirmSignedArchiveSubmission(
    @Param("contractVersionId") id: string,
    @Param("reviewId", new ParseUUIDPipe({ version: "4" })) reviewId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ConfirmSignedContractArchiveV2Dto
  ) {
    if (!this.signedArchives) throw new InternalServerErrorException("合同归档服务暂不可用");
    return this.signedArchives.confirmSubmission(id, reviewId, user.id, body);
  }

  @Post(":contractVersionId/signed-archive-submissions/:reviewId/return")
  @RequireProjectRole("contract.archive.confirm")
  returnSignedArchiveSubmission(
    @Param("contractVersionId") id: string,
    @Param("reviewId", new ParseUUIDPipe({ version: "4" })) reviewId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ReturnSignedContractArchiveV2Dto
  ) {
    if (!this.signedArchives) throw new InternalServerErrorException("合同归档服务暂不可用");
    return this.signedArchives.returnSubmission(id, reviewId, user.id, body);
  }

  @Post(":contractVersionId/signed-archive-submissions/:reviewId/withdraw")
  @RequireProjectRole("contract.submit")
  withdrawSignedArchiveSubmission(
    @Param("contractVersionId") id: string,
    @Param("reviewId", new ParseUUIDPipe({ version: "4" })) reviewId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: WithdrawSignedContractArchiveV2Dto
  ) {
    if (!this.signedArchives) throw new InternalServerErrorException("合同归档服务暂不可用");
    return this.signedArchives.withdrawSubmission(id, reviewId, user.id, body);
  }

  @Post(":contractVersionId/seal-confirmation")
  @RequireProjectRole("contract.seal")
  confirmParallelContractSeal(
    @Param("contractVersionId") contractVersionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ConfirmContractSealV2Dto
  ) {
    if (!this.preciseLifecycle) throw new InternalServerErrorException("合同盖章确认服务暂不可用，请稍后重试");
    return this.preciseLifecycle.confirmSeal(contractVersionId, user.id, body);
  }

  @Post(":contractVersionId/formal-files/counterparty")
  @RequireProjectRole("contract.submit")
  uploadCounterpartySignedFiles(
    @Param("contractVersionId") contractVersionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UploadCounterpartySignedFileDto
  ) {
    if (!this.formalFiles) throw new InternalServerErrorException("合同正式文件服务暂不可用，请稍后重试");
    return this.formalFiles.uploadCounterpartySigned(contractVersionId, user.id, body);
  }

  @Post(":contractVersionId/formal-files/counterparty/confirmation")
  @RequireProjectRole("contract.submit")
  confirmCounterpartySignedFiles(
    @Param("contractVersionId") contractVersionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ConfirmCounterpartySignedFileDto
  ) {
    if (!this.formalFiles) throw new InternalServerErrorException("合同正式文件服务暂不可用，请稍后重试");
    return this.formalFiles.confirmCounterpartySigned(contractVersionId, user.id, body);
  }

  @Get(":contractVersionId/formal-files/counterparty")
  @RequireProjectRole("contract.submit")
  listCounterpartySignedFiles(
    @Param("contractVersionId") contractVersionId: string
  ) {
    if (!this.formalFiles) throw new InternalServerErrorException("合同正式文件服务暂不可用，请稍后重试");
    return this.formalFiles.listCounterpartySigned(contractVersionId);
  }

  @Post(":contractVersionId/formal-files/final")
  @RequireProjectRole("contract.archive.final.upload")
  uploadMutuallySignedFinal(
    @Param("contractVersionId") contractVersionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UploadMutuallySignedContractDto
  ) {
    if (!this.seals) throw new InternalServerErrorException("合同用章任务服务暂不可用，请稍后重试");
    return this.seals.uploadFinal(contractVersionId, user.id, body);
  }

  @Post(":contractVersionId/formal-files/final/return")
  @RequireProjectRole("contract.archive.confirm")
  returnMutuallySignedFinal(
    @Param("contractVersionId") contractVersionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ReturnContractFormalFileDto
  ) {
    if (!this.seals) throw new InternalServerErrorException("合同用章任务服务暂不可用，请稍后重试");
    return this.seals.returnForCorrection(contractVersionId, user.id, body);
  }

  @Post(":contractVersionId/formal-files/final/confirmation")
  @RequireProjectRole("contract.archive.confirm")
  confirmMutuallySignedFinal(
    @Param("contractVersionId") contractVersionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ConfirmMutuallySignedContractDto
  ) {
    if (!this.seals) throw new InternalServerErrorException("合同用章任务服务暂不可用，请稍后重试");
    return this.seals.confirmArchive(contractVersionId, user.id, body);
  }

  @Post(":contractVersionId/signing/material-change")
  @ServiceScopedAuth("服务层校验冻结经办人或合同部主管身份后允许申报签署文件实质变化")
  invalidateSigningForMaterialChange(
    @Param("contractVersionId") contractVersionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: InvalidateContractSigningDto
  ) {
    if (!this.seals) throw new InternalServerErrorException("合同用章任务服务暂不可用，请稍后重试");
    return this.seals.invalidateForMaterialChange(contractVersionId, user.id, body);
  }

  @Post(":contractVersionId/archive-files")
  @RequireProjectRole("contract.archive.upload")
  uploadArchiveFile(
    @Param("contractVersionId") contractVersionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UploadContractArchiveFileDto
  ) {
    return this.contracts.uploadArchiveFile(contractVersionId, user.id, body);
  }

  @Post(":contractVersionId/archive-confirmation")
  @RequireProjectRole("contract.archive.confirm")
  confirmArchiveFile(
    @Param("contractVersionId") contractVersionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ConfirmContractArchiveDto
  ) {
    return this.contracts.confirmArchiveFile(contractVersionId, user.id, body);
  }

  @Post(":contractVersionId/pdf-generation")
  @RequireProjectRole("contract.archive.upload")
  generatePdfArchive(
    @Param("contractVersionId") contractVersionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: GenerateContractPdfArchiveDto
  ) {
    return this.contracts.generatePdfArchive(contractVersionId, user.id, body);
  }
}

@Controller("contract-number-rules")
export class ContractNumberRuleController {
  constructor(private readonly numbering: ContractNumberingService) {}

  @Get()
  @ServiceScopedAuth("服务层按登录人合同业务岗位校验合同编号规则查看权限")
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.numbering.listActive(user.id);
  }
}
