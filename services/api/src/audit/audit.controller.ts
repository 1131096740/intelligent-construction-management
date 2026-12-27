import { Controller, Get, Query } from "@nestjs/common";
import { RequireGlobalPositions } from "../auth/decorators/require-positions.decorator";
import { AUDIT_READ_ROLE_KEYS } from "@jiangkong/shared-domain";
import { AuditService, type AuditLogListQuery, type FileDownloadAuditListQuery } from "./audit.service";

@Controller("audit-logs")
@RequireGlobalPositions(...AUDIT_READ_ROLE_KEYS)
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get("file-downloads")
  listFileDownloads(
    @Query("limit") limit?: string,
    @Query("page") page?: string,
    @Query("pageSize") pageSize?: string,
    @Query("projectId") projectId?: string,
    @Query("project") project?: string,
    @Query("keyword") keyword?: string,
    @Query("actor") actor?: string,
    @Query("fileName") fileName?: string,
    @Query("downloadReason") downloadReason?: string,
    @Query("dateFrom") dateFrom?: string,
    @Query("dateTo") dateTo?: string,
    @Query("sortBy") sortBy?: string,
    @Query("sortOrder") sortOrder?: string
  ) {
    const query: FileDownloadAuditListQuery = {
      limit,
      page,
      pageSize,
      projectId: projectId ?? project,
      keyword,
      actor,
      fileName,
      downloadReason,
      dateFrom,
      dateTo,
      sortBy,
      sortOrder
    };
    const hasExtendedQuery = Object.entries(query).some(
      ([key, value]) => key !== "limit" && typeof value === "string" && value.trim().length > 0
    );
    return hasExtendedQuery
      ? this.audit.listFileDownloads(limit, query)
      : this.audit.listFileDownloads(limit);
  }

  @Get()
  list(
    @Query("limit") limit?: string,
    @Query("page") page?: string,
    @Query("pageSize") pageSize?: string,
    @Query("projectId") projectId?: string,
    @Query("project") project?: string,
    @Query("keyword") keyword?: string,
    @Query("actionCategory") actionCategory?: string,
    @Query("actor") actor?: string,
    @Query("action") action?: string,
    @Query("businessType") businessType?: string,
    @Query("dateFrom") dateFrom?: string,
    @Query("dateTo") dateTo?: string,
    @Query("sortBy") sortBy?: string,
    @Query("sortOrder") sortOrder?: string
  ) {
    const query: AuditLogListQuery = {
      limit,
      page,
      pageSize,
      projectId: projectId ?? project,
      keyword,
      actionCategory,
      actor,
      action,
      businessType,
      dateFrom,
      dateTo,
      sortBy,
      sortOrder
    };
    const hasExtendedQuery = Object.entries(query).some(
      ([key, value]) => key !== "limit" && typeof value === "string" && value.trim().length > 0
    );
    return hasExtendedQuery
      ? this.audit.listRecent(limit, query)
      : this.audit.listRecent(limit);
  }
}
