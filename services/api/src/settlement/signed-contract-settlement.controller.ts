import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from "@nestjs/common";
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, MaxLength, Min, ValidateIf } from "class-validator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import { fileContentDisposition } from "../file/download-content-disposition";
import { CreateDownloadTicketDto } from "../file/dto/create-download-ticket.dto";
import { FileService } from "../file/file.service";
import { signedSettlementFileMime } from "../file/signed-settlement-file";
import {
  type DiskOrMemoryUploadedFile,
  FileInterceptor,
  normalizeUploadedOriginalName,
  readUploadedFileHeader,
  uploadMultipartPrivateFile
} from "../file/uploaded-file";
import { SignedContractSettlementService, signedContractKinds, signedSettlementCategories, type SignedContractKind, type SignedSettlementCategory } from "./signed-contract-settlement.service";

class SignedContractIdentityDto {
  @IsIn(signedContractKinds, { message: "请选择可登记的合同类别" })
  contractKind!: SignedContractKind;

  @IsString({ message: "请选择合同" })
  @IsNotEmpty({ message: "请选择合同" })
  @MaxLength(128, { message: "合同编号过长" })
  contractId!: string;
}

class SaveSignedSettlementDto extends SignedContractIdentityDto {
  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: "结算编号必须是文字" })
  @MaxLength(100, { message: "结算编号不能超过100个字符" })
  number?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: "本期金额格式不正确" })
  @MaxLength(32, { message: "本期金额过长" })
  amountYuan?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsArray({ message: "已签附件格式不正确" })
  @ArrayMaxSize(30, { message: "每单最多上传30份附件" })
  @IsString({ each: true, message: "已签附件编号格式不正确" })
  @MaxLength(128, { each: true, message: "已签附件编号过长" })
  fileIds?: string[];

  @ValidateIf((_object, value) => value !== undefined && value !== null && value !== "")
  @IsIn(signedSettlementCategories, { message: "结算分类只能是进度结算或最终结算" })
  settlementCategory?: SignedSettlementCategory | null;

  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsString({ message: "送审/扣前金额格式不正确" })
  @MaxLength(32, { message: "送审/扣前金额过长" })
  grossAmountYuan?: string | null;

  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsString({ message: "扣款金额格式不正确" })
  @MaxLength(32, { message: "扣款金额过长" })
  deductionAmountYuan?: string | null;

  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsString({ message: "质保金扣留金额格式不正确" })
  @MaxLength(32, { message: "质保金扣留金额过长" })
  retentionWithheldYuan?: string | null;

  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsString({ message: "核算备注必须是文字" })
  @MaxLength(1000, { message: "核算备注不能超过1000个字符" })
  accountingNote?: string | null;
}

class UpdateSignedSettlementDto extends SaveSignedSettlementDto {
  @IsInt({ message: "结算版本号必须是整数" })
  @Min(1, { message: "结算版本号无效" })
  revision!: number;

  @IsOptional()
  @IsString({ message: "目标项目编号格式不正确" })
  @IsNotEmpty({ message: "目标项目编号不能为空" })
  @MaxLength(128, { message: "目标项目编号过长" })
  targetProjectId?: string;
}

class DeleteSignedSettlementDto {
  @IsOptional()
  @IsInt({ message: "结算版本号必须是整数" })
  @Min(1, { message: "结算版本号无效" })
  revision?: number;
}

class SubmitSignedSettlementDto {
  @IsInt({ message: "结算版本号必须是整数" })
  @Min(1, { message: "结算版本号无效" })
  revision!: number;
}

class ReviewSignedSettlementDto extends SubmitSignedSettlementDto {
  @IsIn(["confirm", "return"], { message: "请选择通过或驳回" })
  decision!: "confirm" | "return";

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: "复核原因必须是文字" })
  @MaxLength(500, { message: "复核原因不能超过500个字符" })
  reason?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: "密码格式不正确" })
  @MaxLength(256, { message: "密码格式不正确" })
  confirmationPassword?: string;
}

class DownloadSignedSettlementAttachmentDto {
  @IsString()
  @IsNotEmpty()
  expiresAt!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  downloadReason!: string;

  @IsIn(["download", "preview"])
  accessMode!: "download" | "preview";

  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  token!: string;

  @IsOptional()
  @IsString({ message: "下载凭据标识格式不正确" })
  @IsNotEmpty({ message: "下载凭据标识不能为空" })
  @MaxLength(128, { message: "下载凭据标识过长" })
  jti?: string;
}

@Controller("projects/:projectId/signed-contract-settlements")
@ServiceScopedAuth("服务层按目标项目可见与经办复核岗位校验已签结算读写、附件下载及复核权限")
export class SignedContractSettlementController {
  constructor(
    private readonly settlements: SignedContractSettlementService,
    private readonly files: FileService
  ) {}

  @Get()
  list(@Param("projectId") projectId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.settlements.list(projectId, user.id);
  }

  @Get("contracts")
  contracts(@Param("projectId") projectId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.settlements.contracts(projectId, user.id);
  }

  @Get("payment-basis")
  paymentBasis(@Param("projectId") projectId: string, @CurrentUser() user: AuthenticatedUser, @Query() query: SignedContractIdentityDto) {
    return this.settlements.paymentBasis(projectId, user.id, query.contractKind, query.contractId);
  }

  @Get("contract-overview")
  overview(@Param("projectId") projectId: string, @CurrentUser() user: AuthenticatedUser, @Query() query: SignedContractIdentityDto) {
    return this.settlements.overview(projectId, user.id, query.contractKind, query.contractId);
  }

  @Get(":id/attachments/:fileId")
  attachmentMetadata(@Param("projectId") projectId: string, @Param("id") id: string, @Param("fileId") fileId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.settlements.attachmentMetadata(projectId, id, fileId, user.id);
  }

  @Post(":id/attachments/:fileId/download-ticket")
  async attachmentDownloadTicket(
    @Param("projectId") projectId: string, @Param("id") settlementId: string,
    @Param("fileId") fileId: string, @CurrentUser() user: AuthenticatedUser, @Body() body: CreateDownloadTicketDto
  ) {
    if (body.delegatorUserId) throw new BadRequestException("已签结算附件须由本人查阅");
    return this.files.createSignedSettlementDownloadTicket({ projectId, settlementId, fileId }, {
      actorUserId: user.id,
      ...(body.downloadReason?.trim() ? { downloadReason: body.downloadReason } : {}),
      accessMode: body.accessMode
    });
  }

  @Get(":id/attachments/:fileId/download")
  async attachmentDownload(
    @Param("projectId") projectId: string, @Param("id") settlementId: string,
    @Param("fileId") fileId: string, @CurrentUser() user: AuthenticatedUser, @Query() query: DownloadSignedSettlementAttachmentDto,
    @Res({ passthrough: true }) response: { set: (headers: Record<string, string>) => void }
  ) {
    const file = await this.files.readSignedSettlementFile({ projectId, settlementId, fileId }, { ...query, actorUserId: user.id });
    response.set({
      "Content-Type": file.mimeType,
      "Content-Length": String(file.buffer.length),
      "Content-Disposition": fileContentDisposition(file.originalName, file.accessMode === "preview" ? "inline" : "attachment"),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff"
    });
    return new StreamableFile(file.buffer);
  }

  @Post("files")
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) } }))
  async upload(@Param("projectId") projectId: string, @CurrentUser() user: AuthenticatedUser, @UploadedFile() file?: DiskOrMemoryUploadedFile) {
    await this.settlements.assertProjectAccess(projectId, user.id);
    if (!file) throw new BadRequestException("请上传已签 PDF 或照片");
    const originalName = normalizeUploadedOriginalName(file.originalname);
    const header = await readUploadedFileHeader(file, 512);
    const mimeType = signedSettlementFileMime(originalName, header);
    const saved = await uploadMultipartPrivateFile(this.files, file, {
      originalName,
      mimeType,
      sizeBytes: file.size,
      uploadedByUserId: user.id,
      signedSettlementProjectId: projectId
    });
    return { id: saved.id, originalName: saved.originalName, mimeType: saved.mimeType };
  }

  @Post()
  create(@Param("projectId") projectId: string, @CurrentUser() user: AuthenticatedUser, @Body() body: SaveSignedSettlementDto) {
    return this.settlements.save(projectId, user.id, body);
  }

  @Patch(":id")
  update(@Param("projectId") projectId: string, @Param("id") id: string, @CurrentUser() user: AuthenticatedUser, @Body() body: UpdateSignedSettlementDto) {
    return this.settlements.save(projectId, user.id, body, id, body.revision);
  }

  @Delete(":id")
  remove(
    @Param("projectId") projectId: string,
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query("revision") revisionQuery?: string,
    @Body() body?: DeleteSignedSettlementDto
  ) {
    const rawRevision = revisionQuery !== undefined ? Number(revisionQuery) : body?.revision;
    if (typeof rawRevision !== "number" || !Number.isInteger(rawRevision) || rawRevision < 1) {
      throw new BadRequestException("请提供有效的结算版本号");
    }
    return this.settlements.deleteDraft(projectId, id, user.id, rawRevision);
  }

  @Post(":id/submission")
  submit(@Param("projectId") projectId: string, @Param("id") id: string, @CurrentUser() user: AuthenticatedUser, @Body() body: SubmitSignedSettlementDto) {
    return this.settlements.submit(projectId, id, user.id, body.revision);
  }

  @Post(":id/withdrawal")
  withdraw(@Param("projectId") projectId: string, @Param("id") id: string, @CurrentUser() user: AuthenticatedUser, @Body() body: SubmitSignedSettlementDto) {
    return this.settlements.withdraw(projectId, id, user.id, body.revision);
  }

  @Post(":id/review")
  review(@Param("projectId") projectId: string, @Param("id") id: string, @CurrentUser() user: AuthenticatedUser, @Body() body: ReviewSignedSettlementDto) {
    return this.settlements.review(projectId, id, user.id, body.revision, body.decision, body.reason, body.confirmationPassword);
  }
}
