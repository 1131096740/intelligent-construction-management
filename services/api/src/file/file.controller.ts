import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors
} from "@nestjs/common";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { Public } from "../auth/decorators/public.decorator";
import { RequireScopedPositions } from "../auth/decorators/require-positions.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { fileContentDisposition } from "./download-content-disposition";
import { CreateDownloadTicketDto } from "./dto/create-download-ticket.dto";
import { CreateFilePackageDto } from "./dto/create-file-package.dto";
import { UploadPrivateFileDto } from "./dto/upload-private-file.dto";
import { FileService } from "./file.service";
import {
  FileInterceptor,
  type DiskOrMemoryUploadedFile,
  normalizeUploadedOriginalName,
  resolveDiskUploadThresholdBytes
} from "./uploaded-file";

function parsePackageFileIds(raw: string | string[] | undefined): string[] {
  const values = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
  return values.flatMap((value) => value.split(",")).map((value) => value.trim()).filter(Boolean);
}

interface DownloadHttpRequest {
  headers?: Record<string, string | string[] | undefined>;
  on?: (event: string, listener: () => void) => void;
  off?: (event: string, listener: () => void) => void;
}

interface DownloadHttpResponse {
  set: (headers: Record<string, string>) => void;
  status?: (code: number) => void;
  end?: () => void;
  on?: (event: string, listener: () => void) => void;
  off?: (event: string, listener: () => void) => void;
  writableEnded?: boolean;
}

function createResponseAbortSignal(
  response: DownloadHttpResponse,
  request?: DownloadHttpRequest
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const onClose = () => {
    if (!response.writableEnded) {
      controller.abort();
    }
  };
  response.on?.("close", onClose);
  request?.on?.("aborted", onClose);
  return {
    signal: controller.signal,
    cleanup: () => {
      response.off?.("close", onClose);
      request?.off?.("aborted", onClose);
    }
  };
}

function shouldRedirectToPresignedCos(
  delivery: string | undefined,
  request?: DownloadHttpRequest
): boolean {
  const headers = request?.headers ?? {};
  // Never redirect Authorization-bearing fetch/XHR requests (avoids cross-origin CORS failure
  // and prevents auth-header forwarding even when delivery=redirect is requested).
  const hasAuthHeader = Boolean(headers.authorization ?? headers.Authorization);
  if (hasAuthHeader) {
    return false;
  }
  if (delivery === "redirect") {
    return true;
  }
  if (delivery === "stream") {
    return false;
  }
  if (process.env.FILE_DOWNLOAD_COS_PRESIGNED_REDIRECT !== "true") {
    return false;
  }
  const fetchMode = String(headers["sec-fetch-mode"] ?? "").toLowerCase();
  return fetchMode === "navigate";
}

@Controller("files")
export class FileController {
  constructor(private readonly files: FileService) {}

  @Post()
  @RequireScopedPositions(
    "contract_staff",
    "contract_director",
    "finance_staff",
    "finance_accountant",
    "finance_director"
  )
  @ServiceScopedAuth("私有文件上传按uploadedByUserId绑定上传人，并在后续业务单据绑定时执行项目/业务授权")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: {
        fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600)
      },
      diskThresholdBytes: resolveDiskUploadThresholdBytes()
    })
  )
  upload(
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UploadPrivateFileDto = new UploadPrivateFileDto()
  ) {
    if (!file) {
      throw new BadRequestException("请选择要上传的资料文件");
    }

    const baseInput = {
      originalName: normalizeUploadedOriginalName(file.originalname),
      mimeType: file.mimetype,
      sizeBytes: file.size,
      uploadedByUserId: user.id,
      ...(body.idempotencyKey === undefined
        ? {}
        : { idempotencyKey: body.idempotencyKey })
    };

    if (file.path) {
      return this.files.uploadPrivateFileFromTempFile({
        ...baseInput,
        tempFilePath: file.path
      });
    }

    return this.files.uploadPrivateFile({
      ...baseInput,
      buffer: file.buffer ?? Buffer.alloc(0)
    });
  }

  @Get("download-package-capability")
  @ServiceScopedAuth("服务层按当前登录用户业务单据与文件授权校验打包下载能力")
  downloadPackageCapability(
    @CurrentUser() user: AuthenticatedUser,
    @Query("fileIds") fileIds?: string | string[]
  ) {
    return this.files.getDownloadPackageCapability(parsePackageFileIds(fileIds), user.id);
  }

  @Post("download-package")
  @ServiceScopedAuth("服务层按当前登录用户业务单据与文件授权校验打包下载")
  async downloadPackage(
    @CurrentUser() user: AuthenticatedUser,
    @Body() input: CreateFilePackageDto,
    @Res({ passthrough: true }) response: DownloadHttpResponse,
    @Req() request?: DownloadHttpRequest
  ) {
    if (typeof this.files.createDownloadPackageStream === "function") {
      const { signal, cleanup } = createResponseAbortSignal(response, request);
      try {
        const result = await this.files.createDownloadPackageStream(input.fileIds, user.id, { signal });
        response.set({
          "Content-Type": "application/zip",
          "Content-Disposition": fileContentDisposition(result.fileName),
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff"
        });
        result.stream.once("close", cleanup);
        result.stream.once("end", cleanup);
        result.stream.once("error", cleanup);
        return new StreamableFile(result.stream);
      } catch (error) {
        cleanup();
        throw error;
      }
    }

    const result = await this.files.createDownloadPackage(input.fileIds, user.id);

    response.set({
      "Content-Type": "application/zip",
      "Content-Length": String(result.buffer.length),
      "Content-Disposition": fileContentDisposition(result.fileName),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff"
    });

    return new StreamableFile(result.buffer);
  }

  @Post(":fileId/download-ticket")
  @ServiceScopedAuth("服务层按当前登录用户业务单据权限或有效委托签发短时下载票据")
  async createDownloadTicket(
    @Param("fileId") fileId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() input: CreateDownloadTicketDto,
    @Query("delivery") delivery?: string
  ) {
    const ticketInput = {
      actorUserId: user.id,
      ...(input.downloadReason?.trim() ? { downloadReason: input.downloadReason } : {}),
      ...(input.delegatorUserId ? { delegatorUserId: input.delegatorUserId } : {}),
      ...(input.accessMode ? { accessMode: input.accessMode } : {})
    };
    if (delivery === "presigned" && typeof this.files.createPresignedDownload === "function") {
      return this.files.createPresignedDownload(fileId, ticketInput);
    }
    return this.files.createDownloadTicket(fileId, ticketInput);
  }

  @Get(":fileId/download-ticket-capability")
  @ServiceScopedAuth("服务层按当前登录用户业务单据权限或有效委托校验下载票据资格")
  downloadTicketCapability(
    @Param("fileId") fileId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query("delegatorUserId") delegatorUserId?: string
  ) {
    return this.files.getDownloadTicketCapability(fileId, user.id, delegatorUserId);
  }

  @Delete(":fileId")
  @ServiceScopedAuth("服务层按上传人本人、active 状态与全库零业务/草稿绑定校验后软标 discarded 并清理物理对象")
  discardUnboundUpload(
    @Param("fileId") fileId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.files.discardUnboundUploadedFile(fileId, user.id);
  }

  // 下载走短时效一次性票据（expiresAt + jti + token），用于可直接打开的链接，因此不强制 Bearer。
  @Public()
  @Get(":fileId/download")
  async download(
    @Param("fileId") fileId: string,
    @Query("actorUserId") actorUserId: string,
    @Query("expiresAt") expiresAt: string,
    @Query("downloadReason") downloadReason: string,
    @Query("accessMode") accessMode: "download" | "preview" | undefined,
    @Query("token") token: string,
    @Res({ passthrough: true }) response: DownloadHttpResponse,
    @Query("delegatorUserId") delegatorUserId?: string,
    @Query("delivery") delivery?: string,
    @Req() request?: DownloadHttpRequest,
    @Query("jti") jti?: string
  ) {
    const readInput = {
      actorUserId,
      expiresAt,
      downloadReason,
      accessMode,
      ...(delegatorUserId ? { delegatorUserId } : {}),
      ...(delivery !== undefined ? { delivery } : {}),
      ...(jti !== undefined ? { jti } : {}),
      token
    };

    if (typeof this.files.openPrivateFileDownload === "function") {
      const { signal, cleanup } = createResponseAbortSignal(response, request);
      try {
        const result = await this.files.openPrivateFileDownload(fileId, readInput, {
          signal,
          allowPresignedRedirect: shouldRedirectToPresignedCos(delivery, request)
        });

        if (result.mode === "redirect") {
          cleanup();
          response.set({
            Location: result.presignedUrl,
            "Cache-Control": "private, no-store",
            Vary: "Authorization, Sec-Fetch-Mode",
            "X-Content-Type-Options": "nosniff"
          });
          response.status?.(302);
          return undefined;
        }

        const headers: Record<string, string> = {
          "Content-Type": result.file.mimeType,
          "Content-Disposition": fileContentDisposition(
            result.file.originalName,
            result.accessMode === "preview" ? "inline" : "attachment"
          ),
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff"
        };

        if (result.mode === "buffer") {
          cleanup();
          headers["Content-Length"] = String(result.buffer.length);
          response.set(headers);
          return new StreamableFile(result.buffer);
        }

        if (Number.isSafeInteger(result.file.sizeBytes) && result.file.sizeBytes > 0) {
          headers["Content-Length"] = String(result.file.sizeBytes);
        }
        response.set(headers);
        result.stream.once("close", cleanup);
        result.stream.once("end", cleanup);
        result.stream.once("error", cleanup);
        return new StreamableFile(result.stream);
      } catch (error) {
        cleanup();
        throw error;
      }
    }

    const result = await this.files.readPrivateFile(fileId, readInput);

    response.set({
      "Content-Type": result.file.mimeType,
      "Content-Length": String(result.buffer.length),
      "Content-Disposition": fileContentDisposition(
        result.file.originalName,
        result.accessMode === "preview" ? "inline" : "attachment"
      ),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff"
    });

    return new StreamableFile(result.buffer);
  }
}
