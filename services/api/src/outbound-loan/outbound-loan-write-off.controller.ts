import {
  Body,
  Controller,
  Get,
  Param,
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
  ActOutboundLoanWriteOffDto,
  CreateOutboundLoanWriteOffDto,
  ListOutboundLoanWriteOffsQueryDto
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
}
