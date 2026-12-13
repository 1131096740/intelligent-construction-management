import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Res,
  StreamableFile
} from "@nestjs/common";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { RequireProjectRole } from "../auth/decorators/require-project-role.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import { ContractCutoverSurface } from "../contract-cutover/contract-cutover.decorators";
import { ContractBillExcelService } from "./contract-bill-excel.service";
import { ContractDraftBillExcelImportPreviewBodyDto } from "./dto/contract-draft-bill-excel-import-preview.dto";
import { stripUndefinedDtoFields } from "../validation/dto-input-helpers";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

@ContractCutoverSurface()
@Controller()
export class ContractDraftBillExcelController {
  constructor(private readonly excel: ContractBillExcelService) {}

  @Get("contract-drafts/:contractVersionId/bills/:billKey/export")
  @ServiceScopedAuth("服务层校验合同草稿读取权限后导出清单数据")
  async exportData(@Param("contractVersionId") contractVersionId: string, @Param("billKey") billKey: string,
    @CurrentUser() user: AuthenticatedUser, @Res({ passthrough: true }) response: { set: (headers: Record<string, string>) => void }) {
    const result = await this.excel.exportDraftData(contractVersionId, billKey, user.id);
    response.set({ "Content-Type": XLSX_MIME, "Content-Length": String(result.buffer.length),
      "Content-Disposition": `attachment; filename="${this.asciiFallback(result.fileName)}"; filename*=UTF-8''${encodeURIComponent(result.fileName)}` });
    return new StreamableFile(result.buffer);
  }

  @Get("contract-drafts/:contractVersionId/bills/:billKey/template")
  @ServiceScopedAuth("服务层校验合同草稿经办权限后导出清单导入模板")
  async downloadTemplate(
    @Param("contractVersionId") contractVersionId: string,
    @Param("billKey") billKey: string,
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) response: {
      set: (headers: Record<string, string>) => void;
    },
    @Query("numericProtocolVersion") numericProtocol?: string
  ) {
    const result = await (numericProtocol === undefined
      ? this.excel.exportDraftTemplate(contractVersionId, billKey, user.id)
      : this.excel.exportDraftTemplate(contractVersionId, billKey, user.id, numericProtocol));
    response.set({
      "Content-Type": XLSX_MIME,
      "Content-Length": String(result.buffer.length),
      "Content-Disposition": [
        "attachment",
        `filename="${this.asciiFallback(result.fileName)}"`,
        `filename*=UTF-8''${encodeURIComponent(result.fileName)}`
      ].join("; ")
    });
    return new StreamableFile(result.buffer);
  }

  @Post("contract-drafts/:contractVersionId/bills/:billKey/import-preview")
  @RequireProjectRole("contract.create")
  previewImport(
    @Param("contractVersionId") contractVersionId: string,
    @Param("billKey") billKey: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ContractDraftBillExcelImportPreviewBodyDto
  ) {
    return this.excel.previewDraftImport(
      contractVersionId,
      billKey,
      user.id,
      stripUndefinedDtoFields(body)
    );
  }

  private asciiFallback(fileName: string): string {
    const ascii = fileName.replace(/[^\x20-\x7E]+/g, "_").replace(/"/g, "'");
    return ascii.trim() || "contract-bill-template.xlsx";
  }
}
