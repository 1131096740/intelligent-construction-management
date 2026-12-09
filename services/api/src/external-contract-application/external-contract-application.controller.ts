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
import { RequirePositions } from "../auth/decorators/require-positions.decorator";
import { PROJECT_OVERVIEW_READ_POSITION_KEYS } from "../auth/ledger-read-positions";
import { UploadPrivateFileDto } from "../file/dto/upload-private-file.dto";
import { FileService } from "../file/file.service";
import {
  FileInterceptor,
  normalizeUploadedOriginalName,
  type MemoryUploadedFile
} from "../file/uploaded-file";
import {
  ConfirmExternalContractArchiveDto,
  ConfirmExternalContractSealDto,
  CreateExternalContractApplicationDto,
  ReviewExternalContractApplicationDto,
  UpdateExternalContractApplicationDto,
  UploadExternalContractSignedArchiveDto
} from "./dto/external-contract-application.dto";
import { ExternalContractApplicationService } from "./external-contract-application.service";

@Controller("external-contract-applications")
export class ExternalContractApplicationController {
  constructor(
    private readonly applications: ExternalContractApplicationService,
    @Optional() private readonly files?: FileService
  ) {}

  @Get()
  @RequirePositions(...PROJECT_OVERVIEW_READ_POSITION_KEYS)
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query("projectId") projectId?: string,
    @Query("applicationType") applicationType?: string,
    @Query("status") status?: string
  ) {
    return this.applications.list(user.id, { projectId, applicationType, status });
  }

  @Post("file-uploads")
  @RequirePositions("contract_staff", "contract_director")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  uploadPrivateFile(
    @UploadedFile() file: MemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() { idempotencyKey }: UploadPrivateFileDto = new UploadPrivateFileDto()
  ) {
    if (!file) throw new BadRequestException("请选择要上传的合同文档或扫描件");
    if (!this.files) {
      throw new BadRequestException("私有文件服务暂不可用，请稍后重试");
    }
    return this.files.uploadPrivateFile({
      originalName: normalizeUploadedOriginalName(file.originalname),
      mimeType: file.mimetype,
      sizeBytes: file.size,
      uploadedByUserId: user.id,
      buffer: file.buffer,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey })
    });
  }

  @Get(":applicationId")
  @RequirePositions(...PROJECT_OVERVIEW_READ_POSITION_KEYS)
  getDetail(
    @Param("applicationId") applicationId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.applications.getDetail(applicationId, user.id);
  }

  @Post()
  @RequirePositions("contract_staff", "contract_director")
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CreateExternalContractApplicationDto
  ) {
    return this.applications.create(user.id, body);
  }

  @Patch(":applicationId")
  @RequirePositions("contract_staff", "contract_director")
  updateDraft(
    @Param("applicationId") applicationId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UpdateExternalContractApplicationDto
  ) {
    return this.applications.updateDraft(applicationId, user.id, body);
  }

  @Post(":applicationId/submit")
  @RequirePositions("contract_staff", "contract_director")
  submit(
    @Param("applicationId") applicationId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.applications.submit(applicationId, user.id);
  }

  @Post(":applicationId/review")
  reviewApproval(
    @Param("applicationId") applicationId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ReviewExternalContractApplicationDto
  ) {
    return this.applications.reviewApproval(applicationId, user.id, body);
  }

  @Post(":applicationId/withdraw")
  @RequirePositions("contract_staff", "contract_director")
  withdraw(
    @Param("applicationId") applicationId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { reason?: string }
  ) {
    return this.applications.withdraw(applicationId, user.id, body?.reason);
  }

  @Post(":applicationId/abandon")
  @RequirePositions("contract_staff", "contract_director")
  abandon(
    @Param("applicationId") applicationId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { reason?: string }
  ) {
    return this.applications.abandon(applicationId, user.id, body?.reason);
  }

  @Post(":applicationId/confirm-seal")
  @RequirePositions("comprehensive_director")
  confirmSeal(
    @Param("applicationId") applicationId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ConfirmExternalContractSealDto
  ) {
    return this.applications.confirmSeal(applicationId, user.id, body);
  }

  @Post(":applicationId/archive-upload")
  @RequirePositions("contract_staff", "contract_director")
  uploadSignedArchive(
    @Param("applicationId") applicationId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UploadExternalContractSignedArchiveDto
  ) {
    return this.applications.uploadSignedArchive(applicationId, user.id, body);
  }

  @Post(":applicationId/archive-confirm")
  @RequirePositions("contract_director")
  confirmArchive(
    @Param("applicationId") applicationId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ConfirmExternalContractArchiveDto
  ) {
    return this.applications.confirmArchive(applicationId, user.id, body);
  }
}
