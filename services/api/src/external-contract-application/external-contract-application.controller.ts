import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors
} from "@nestjs/common";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import {
  RequireGlobalPositions,
  RequireScopedPositions
} from "../auth/decorators/require-positions.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import { LEDGER_READ_POSITION_KEYS } from "../auth/ledger-read-positions";
import { UploadPrivateFileDto } from "../file/dto/upload-private-file.dto";
import { FileService } from "../file/file.service";
import {
  type DiskOrMemoryUploadedFile,
  FileInterceptor,
  uploadMultipartPrivateFile
} from "../file/uploaded-file";
import {
  ConfirmExternalContractArchiveDto,
  ConfirmExternalContractSealDto,
  CreateExternalContractApplicationDto,
  ExternalContractLifecycleReasonDto,
  ReviewExternalContractApplicationDto,
  UpdateExternalContractApplicationDto,
  UploadExternalContractSignedArchiveDto
} from "./dto/external-contract-application.dto";
import { ExternalContractApplicationService } from "./external-contract-application.service";

const EXTERNAL_CONTRACT_READ_POSITION_KEYS = LEDGER_READ_POSITION_KEYS.filter(
  (role) => role !== "super_admin"
);

@Controller("external-contract-applications")
export class ExternalContractApplicationController {
  constructor(
    private readonly applications: ExternalContractApplicationService,
    @Optional() private readonly files?: FileService
  ) {}

  @Get()
  @RequireScopedPositions(...EXTERNAL_CONTRACT_READ_POSITION_KEYS)
  @ServiceScopedAuth("服务层按登录人可见项目与分项目角色过滤表外及对上合同申请列表")
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query("projectId") projectId?: string,
    @Query("applicationType") applicationType?: string,
    @Query("status") status?: string
  ) {
    return this.applications.list(user.id, { projectId, applicationType, status });
  }

  @Post("file-uploads")
  @RequireScopedPositions("contract_staff", "contract_director")
  @ServiceScopedAuth("草稿文件上传尚未绑定具体项目，由后续建单及服务层校验项目合同经办权限")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  uploadPrivateFile(
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() { idempotencyKey }: UploadPrivateFileDto = new UploadPrivateFileDto()
  ) {
    if (!file) throw new BadRequestException("请选择要上传的合同文档或扫描件");
    if (!this.files) {
      throw new BadRequestException("私有文件服务暂不可用，请稍后重试");
    }
    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: user.id,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey })
    });
  }

  @Get(":applicationId")
  @RequireScopedPositions(...EXTERNAL_CONTRACT_READ_POSITION_KEYS)
  @ServiceScopedAuth("服务层按登录人可见项目、申请人及分项目合同读权限校验详情查看")
  getDetail(
    @Param("applicationId") applicationId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.applications.getDetail(applicationId, user.id);
  }

  @Post()
  @RequireScopedPositions("contract_staff", "contract_director")
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CreateExternalContractApplicationDto
  ) {
    return this.applications.create(user.id, body);
  }

  @Patch(":applicationId")
  @RequireScopedPositions("contract_staff", "contract_director")
  @ServiceScopedAuth("服务层按申请单所属项目校验草稿修改权限")
  updateDraft(
    @Param("applicationId") applicationId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UpdateExternalContractApplicationDto
  ) {
    return this.applications.updateDraft(applicationId, user.id, body);
  }

  @Post(":applicationId/submit")
  @RequireScopedPositions("contract_staff", "contract_director")
  @ServiceScopedAuth("服务层按申请单所属项目校验提交审批权限")
  submit(
    @Param("applicationId") applicationId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.applications.submit(applicationId, user.id);
  }

  @Post(":applicationId/review")
  @RequireScopedPositions(...EXTERNAL_CONTRACT_READ_POSITION_KEYS)
  @ServiceScopedAuth("服务层按当前冻结审批节点候选人及有效委托身份校验审批权限")
  reviewApproval(
    @Param("applicationId") applicationId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ReviewExternalContractApplicationDto
  ) {
    return this.applications.reviewApproval(applicationId, user.id, body);
  }

  @Post(":applicationId/withdraw")
  @RequireScopedPositions("contract_staff", "contract_director")
  @ServiceScopedAuth("服务层按申请单所属项目与申请人身份校验撤回权限")
  withdraw(
    @Param("applicationId") applicationId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body?: ExternalContractLifecycleReasonDto
  ) {
    return this.applications.withdraw(applicationId, user.id, body?.reason);
  }

  @Post(":applicationId/abandon")
  @RequireScopedPositions("contract_staff", "contract_director")
  @ServiceScopedAuth("服务层按申请单所属项目与申请人身份校验作废权限")
  abandon(
    @Param("applicationId") applicationId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body?: ExternalContractLifecycleReasonDto
  ) {
    return this.applications.abandon(applicationId, user.id, body?.reason);
  }

  @Post(":applicationId/confirm-seal")
  @RequireGlobalPositions("comprehensive_director")
  confirmSeal(
    @Param("applicationId") applicationId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ConfirmExternalContractSealDto
  ) {
    return this.applications.confirmSeal(applicationId, user.id, body);
  }

  @Post(":applicationId/archive-upload")
  @RequireScopedPositions("contract_staff", "contract_director")
  @ServiceScopedAuth("服务层按申请单所属项目校验双方签章归档上传权限")
  uploadSignedArchive(
    @Param("applicationId") applicationId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UploadExternalContractSignedArchiveDto
  ) {
    return this.applications.uploadSignedArchive(applicationId, user.id, body);
  }

  @Post(":applicationId/archive-confirm")
  @RequireScopedPositions("contract_director")
  @ServiceScopedAuth("服务层按申请单所属项目校验合同部主管归档确认权限")
  confirmArchive(
    @Param("applicationId") applicationId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ConfirmExternalContractArchiveDto
  ) {
    return this.applications.confirmArchive(applicationId, user.id, body);
  }
}
