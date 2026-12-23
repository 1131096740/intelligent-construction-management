import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors
} from "@nestjs/common";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireGlobalPositions } from "../auth/decorators/require-positions.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import { UploadPrivateFileDto } from "../file/dto/upload-private-file.dto";
import { FileInterceptor, type DiskOrMemoryUploadedFile } from "../file/uploaded-file";
import {
  AbandonOutboundLoanWriteOffDto,
  ActOutboundLoanWriteOffDto,
  CreateOutboundLoanWriteOffDto,
  ListOutboundLoanWriteOffsQueryDto,
  ResubmitOutboundLoanWriteOffDto,
  UpdateOutboundLoanWriteOffDraftDto
} from "./outbound-loan-write-off.dto";
import { OutboundLoanWriteOffService } from "./outbound-loan-write-off.service";

@Controller("outbound-loan-write-offs")
export class OutboundLoanWriteOffController {
  constructor(private readonly writeOffs: OutboundLoanWriteOffService) {}

  @Get("options")
  @RequireGlobalPositions("finance_director", "finance_staff", "comprehensive_director")
  options(@CurrentUser() actor: AuthenticatedUser) {
    return this.writeOffs.options(actor.id);
  }

  @Get()
  @ServiceScopedAuth(
    "服务层按 D11 借款总台账全局岗位或本人发起/项目经理/审批参与范围校验坏账核销列表权限"
  )
  list(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: ListOutboundLoanWriteOffsQueryDto
  ) {
    return this.writeOffs.list(actor.id, query);
  }

  @Get(":id")
  @ServiceScopedAuth(
    "服务层按 D11 借款总台账全局岗位或单据申请人/项目经理/审批节点校验坏账核销详情权限"
  )
  detail(@CurrentUser() actor: AuthenticatedUser, @Param("id") id: string) {
    return this.writeOffs.detail(actor.id, id);
  }

  @Post("evidence-file-uploads")
  @RequireGlobalPositions("finance_director", "finance_staff", "comprehensive_director")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: {
        fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600)
      }
    })
  )
  uploadEvidenceFile(
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: UploadPrivateFileDto = new UploadPrivateFileDto()
  ) {
    return this.writeOffs.uploadEvidenceFile(actor.id, file, body?.idempotencyKey);
  }

  @Post()
  @RequireGlobalPositions("finance_director", "finance_staff", "comprehensive_director")
  create(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: CreateOutboundLoanWriteOffDto
  ) {
    return this.writeOffs.create(actor.id, body);
  }

  @Post(":id/actions")
  @ServiceScopedAuth("服务层按当前登录人审批节点/委托/原申请人身份校验坏账核销审批动作权限")
  actApproval(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ActOutboundLoanWriteOffDto
  ) {
    return this.writeOffs.actApproval(actor.id, id, body);
  }

  @Patch(":id/draft")
  @ServiceScopedAuth("服务层按原发起人身份与坏账核销发起岗位校验草稿编辑权限")
  updateDraft(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: UpdateOutboundLoanWriteOffDraftDto
  ) {
    return this.writeOffs.updateDraft(actor.id, id, body);
  }

  @Post(":id/resubmit")
  @ServiceScopedAuth("服务层按原发起人身份与坏账核销发起岗位校验草稿重新提交审批权限")
  resubmit(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ResubmitOutboundLoanWriteOffDto = {}
  ) {
    return this.writeOffs.resubmit(actor.id, id, body);
  }

  @Post(":id/abandon")
  @ServiceScopedAuth("服务层按原发起人身份校验坏账核销草稿放弃权限")
  abandon(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: AbandonOutboundLoanWriteOffDto = {}
  ) {
    return this.writeOffs.abandon(actor.id, id, body);
  }
}
