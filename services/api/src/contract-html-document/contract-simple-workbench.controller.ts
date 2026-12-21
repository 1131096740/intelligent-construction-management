import {
  Body, Controller, Delete, Get, Header, NotFoundException, Param, Post, Put, Query,
  StreamableFile, UploadedFile, UseInterceptors, type PipeTransform
} from "@nestjs/common";
import { IsIn, IsOptional } from "class-validator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireProjectRole } from "../auth/decorators/require-project-role.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import { ContractCutoverSurface } from "../contract-cutover/contract-cutover.decorators";
import { fileContentDisposition } from "../file/download-content-disposition";
import { type DiskOrMemoryUploadedFile, FileInterceptor } from "../file/uploaded-file";
import { recordValue } from "./contract-html-document.types";
import { exportSimpleBill, importSimpleBill, SIMPLE_BILL_UPLOAD_LIMIT, SIMPLE_BILL_XLSX_MIME } from "./contract-simple-workbench-excel";
import { ContractSimpleWorkbenchService } from "./contract-simple-workbench.service";
import { normalizeNotionBill, simpleText } from "./contract-simple-workbench.types";
import {
  CreateSimpleContractWorkbenchDto,
  ExportSimpleBillDto,
  SaveSimpleContractWorkbenchDto
} from "./dto/contract-simple-workbench.dto";
import { stripUndefinedDtoFields } from "../validation/dto-input-helpers";

class SimpleContractFileUploadBodyDto {
  @IsOptional()
  @IsIn(["qualification", "counterparty_scan"], { message: "请选择合同附件用途" })
  purpose?: "qualification" | "counterparty_scan";
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export class FriendlyContractDraftIdPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (typeof value !== "string" || !UUID_RE.test(value.trim())) {
      throw new NotFoundException("未找到该合同草稿");
    }
    return value.trim();
  }
}

class FriendlyContractFileIdPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (typeof value !== "string" || !UUID_RE.test(value.trim())) {
      throw new NotFoundException("未找到该合同草稿附件");
    }
    return value.trim();
  }
}

@ContractCutoverSurface()
@Controller("contract-drafts")
export class ContractSimpleWorkbenchController {
  constructor(private readonly workbench: ContractSimpleWorkbenchService) {}

  @Post("simple")
  @RequireProjectRole("contract.create")
  create(@CurrentUser() user: AuthenticatedUser, @Body() body: CreateSimpleContractWorkbenchDto) {
    return this.workbench.create(user.id, stripUndefinedDtoFields(body));
  }

  @Get(":contractVersionId/simple")
  @ServiceScopedAuth("服务层按合同版本所属项目与参与者身份校验简易工作台读取权限")
  @Header("Cache-Control", "no-store")
  get(@Param("contractVersionId", FriendlyContractDraftIdPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.workbench.get(id, user.id);
  }

  @Put(":contractVersionId/simple")
  @RequireProjectRole("contract.create")
  save(@Param("contractVersionId", FriendlyContractDraftIdPipe) id: string, @CurrentUser() user: AuthenticatedUser, @Body() body: SaveSimpleContractWorkbenchDto) {
    return this.workbench.save(id, user.id, stripUndefinedDtoFields(body));
  }

  @Post(":contractVersionId/simple/files")
  @RequireProjectRole("contract.create")
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) } }))
  upload(@Param("contractVersionId", FriendlyContractDraftIdPipe) id: string, @CurrentUser() user: AuthenticatedUser,
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined, @Query("purpose") purpose?: string,
    @Body() body: SimpleContractFileUploadBodyDto = new SimpleContractFileUploadBodyDto()) {
    return this.workbench.upload(id, user.id, purpose ?? body?.purpose, file);
  }

  @Delete(":contractVersionId/simple/files/:fileId")
  @RequireProjectRole("contract.create")
  remove(@Param("contractVersionId", FriendlyContractDraftIdPipe) id: string, @Param("fileId", FriendlyContractFileIdPipe) fileId: string,
    @CurrentUser() user: AuthenticatedUser) {
    return this.workbench.removeFile(id, user.id, fileId);
  }

  @Get(":contractVersionId/simple/files/:fileId")
  @ServiceScopedAuth("服务层按合同版本所属项目与参与者身份校验简易工作台附件读取权限")
  @Header("Cache-Control", "no-store")
  @Header("X-Content-Type-Options", "nosniff")
  async file(@Param("contractVersionId", FriendlyContractDraftIdPipe) id: string, @Param("fileId", FriendlyContractFileIdPipe) fileId: string,
    @CurrentUser() user: AuthenticatedUser, @Query("download") download?: string) {
    const isDownload = download === "1";
    const result = await this.workbench.readFile(id, user.id, fileId, { preview: !isDownload });
    return new StreamableFile(result.buffer, {
      type: result.mimeType, disposition: fileContentDisposition(result.fileName, isDownload ? "attachment" : "inline")
    });
  }

  @Post(":contractVersionId/simple/bill/import-xlsx")
  @RequireProjectRole("contract.create")
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: SIMPLE_BILL_UPLOAD_LIMIT } }))
  async importBill(@Param("contractVersionId", FriendlyContractDraftIdPipe) id: string, @CurrentUser() user: AuthenticatedUser,
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined) {
    await this.workbench.assertCanImport(id, user.id);
    return { notionBill: await importSimpleBill(file) };
  }

  @Post(":contractVersionId/simple/bill/export-xlsx")
  @ServiceScopedAuth("服务层按合同版本读取权限校验简易清单导出")
  @Header("Cache-Control", "no-store")
  @Header("X-Content-Type-Options", "nosniff")
  async exportBill(@Param("contractVersionId", FriendlyContractDraftIdPipe) id: string, @CurrentUser() user: AuthenticatedUser, @Body() raw: ExportSimpleBillDto) {
    const snapshot = await this.workbench.get(id, user.id);
    const body = recordValue(stripUndefinedDtoFields(raw));
    const bill = body.notionBill === undefined ? snapshot.notionBill : normalizeNotionBill(body.notionBill, snapshot.form.taxRatePercent);
    const name = Array.from((simpleText(body.contractName) || snapshot.form.contractName)
      .replace(/[<>:"/\\|?*\p{Control}\p{Format}\p{Surrogate}]/gu, " ")).slice(0, 100).join("");
    return new StreamableFile(await exportSimpleBill(bill), {
      type: SIMPLE_BILL_XLSX_MIME, disposition: fileContentDisposition(`${name || "合同"}-合同清单.xlsx`)
    });
  }
}
