import { BadRequestException, Controller, Get, Header, HttpCode, Param, Post, Query, Res, StreamableFile } from "@nestjs/common";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequirePositions } from "../auth/decorators/require-positions.decorator";
import { ARCHIVE_READ_ROLE_KEYS } from "@jiangkong/shared-domain";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { fileContentDisposition } from "../file/download-content-disposition";
import { ArchiveBundleService } from "./archive-bundle.service";
import { ArchiveService } from "./archive.service";

@Controller("archives")
@RequirePositions(...ARCHIVE_READ_ROLE_KEYS)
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
    @Res({ passthrough: true }) response: ArchiveDownloadResponse
  ) {
    return streamArchiveBundle(await this.bundles.downloadContract(contractId, user.id), response);
  }

  @Post("projects/:projectId/bundle/download")
  @HttpCode(200)
  async downloadProjectBundle(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) response: ArchiveDownloadResponse
  ) {
    return streamArchiveBundle(await this.bundles.downloadProject(projectId, user.id), response);
  }

  @Get()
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
      { project, contract, counterparty, documentType, archiveStatus, dateFrom, dateTo, keyword }
    );
  }
}

type ArchiveDownloadResponse = { set(headers: Record<string, string>): void };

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
