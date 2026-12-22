import { ARCHIVE_READ_ROLE_KEYS } from "@jiangkong/shared-domain";
import { BadRequestException, Controller, Get, Header, HttpCode, Param, Post, Query, Req, Res, StreamableFile } from "@nestjs/common";
import type { Readable } from "node:stream";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireScopedPositions } from "../auth/decorators/require-positions.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { fileContentDisposition } from "../file/download-content-disposition";
import { ArchiveBundleService } from "./archive-bundle.service";
import { ArchiveService } from "./archive.service";

@Controller("archives")
@RequireScopedPositions(...ARCHIVE_READ_ROLE_KEYS)
export class ArchiveController {
  constructor(
    private readonly archives: ArchiveService,
    private readonly projectVisibility: ProjectVisibilityService,
    private readonly bundles: ArchiveBundleService
  ) {}

  @Post("contracts/:contractId/bundle/download")
  @HttpCode(200)
  async downloadContractBundle(
    @Param("contractId") contractId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) response: ArchiveDownloadResponse,
    @Req() request?: ArchiveDownloadRequest
  ) {
    if (typeof this.bundles.streamContract === "function") {
      const { signal, cleanup } = createArchiveAbortSignal(response, request);
      try {
        const result = await this.bundles.streamContract(contractId, user.id, { signal });
        return streamArchiveBundleReadable(result, response, cleanup);
      } catch (error) {
        cleanup();
        throw error;
      }
    }
    return streamArchiveBundle(await this.bundles.downloadContract(contractId, user.id), response);
  }

  @Post("projects/:projectId/bundle/download")
  @HttpCode(200)
  async downloadProjectBundle(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) response: ArchiveDownloadResponse,
    @Req() request?: ArchiveDownloadRequest
  ) {
    if (typeof this.bundles.streamProject === "function") {
      const { signal, cleanup } = createArchiveAbortSignal(response, request);
      try {
        const result = await this.bundles.streamProject(projectId, user.id, { signal });
        return streamArchiveBundleReadable(result, response, cleanup);
      } catch (error) {
        cleanup();
        throw error;
      }
    }
    return streamArchiveBundle(await this.bundles.downloadProject(projectId, user.id), response);
  }

  @Get()
  @ServiceScopedAuth("服务层按登录人可见项目与分项目归档读权限过滤档案列表")
  @Header("Cache-Control", "private, no-store")
  async list(
    @CurrentUser() user: AuthenticatedUser,
    @Query("limit") limit?: string,
    @Query("project") project?: string,
    @Query("contract") contract?: string,
    @Query("counterparty") counterparty?: string,
    @Query("documentType") documentType?: string,
    @Query("archiveStatus") archiveStatus?: string,
    @Query("dateFrom") dateFrom?: string,
    @Query("dateTo") dateTo?: string,
    @Query("keyword") keyword?: string,
    @Query("bundleScope") bundleScope?: string,
    @Query("bundleId") bundleId?: string
  ) {
    if (bundleScope !== undefined || bundleId !== undefined) {
      if ((bundleScope !== "contract" && bundleScope !== "project") || typeof bundleId !== "string" || !bundleId.trim()) {
        throw new BadRequestException("请选择有效的档案下载范围");
      }
      return this.bundles.getDownloadCapability(bundleScope, bundleId, user.id);
    }
    return this.archives.listRecent(
      limit,
      await this.projectVisibility.visibleProjectIds(user.id),
      { project, contract, counterparty, documentType, archiveStatus, dateFrom, dateTo, keyword },
      user.id
    );
  }
}

type ArchiveDownloadRequest = {
  on?: (event: string, listener: () => void) => void;
  off?: (event: string, listener: () => void) => void;
};

type ArchiveDownloadResponse = {
  set(headers: Record<string, string>): void;
  on?: (event: string, listener: () => void) => void;
  off?: (event: string, listener: () => void) => void;
  writableEnded?: boolean;
};

function createArchiveAbortSignal(
  response: ArchiveDownloadResponse,
  request?: ArchiveDownloadRequest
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

function streamArchiveBundleReadable(
  result: { stream: Readable; fileName: string },
  response: ArchiveDownloadResponse,
  cleanup: () => void
) {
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
}

function streamArchiveBundle(
  result: { buffer: Buffer; fileName: string },
  response: ArchiveDownloadResponse
) {
  response.set({
    "Content-Type": "application/zip",
    "Content-Disposition": fileContentDisposition(result.fileName),
    "Content-Length": String(result.buffer.length),
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff"
  });
  return new StreamableFile(result.buffer);
}
