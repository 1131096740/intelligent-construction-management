import {
  Body, Controller, Delete, Get, Header, Param, ParseUUIDPipe, Post, Put, Query,
  StreamableFile, UploadedFile, UseInterceptors
} from "@nestjs/common";
import { IsIn, IsOptional } from "class-validator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireProjectRole } from "../auth/decorators/require-project-role.decorator";
import { ContractCutoverSurface } from "../contract-cutover/contract-cutover.decorators";
import { fileContentDisposition } from "../file/download-content-disposition";
import { FileInterceptor, type MemoryUploadedFile } from "../file/uploaded-file";
import { recordValue } from "./contract-html-document.types";
import { exportSimpleBill, importSimpleBill, SIMPLE_BILL_UPLOAD_LIMIT, SIMPLE_BILL_XLSX_MIME } from "./contract-simple-workbench-excel";
import { ContractSimpleWorkbenchService } from "./contract-simple-workbench.service";
import { normalizeNotionBill, simpleText } from "./contract-simple-workbench.types";

class SimpleContractFileUploadBodyDto {
  @IsOptional()
  @IsIn(["qualification", "counterparty_scan"], { message: "请选择合同附件用途" })
  purpose?: "qualification" | "counterparty_scan";
}

@ContractCutoverSurface()
@Controller("contract-drafts")
export class ContractSimpleWorkbenchController {
  constructor(private readonly workbench: ContractSimpleWorkbenchService) {}

  @Post("simple")
  @RequireProjectRole("contract.create")
  create(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    return this.workbench.create(user.id, body);
  }

  @Get(":contractVersionId/simple")
  @Header("Cache-Control", "no-store")
  get(@Param("contractVersionId", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.workbench.get(id, user.id);
  }

  @Put(":contractVersionId/simple")
  @RequireProjectRole("contract.create")
  save(@Param("contractVersionId", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    return this.workbench.save(id, user.id, body);
  }

  @Post(":contractVersionId/simple/files")
  @RequireProjectRole("contract.create")
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) } }))
  upload(@Param("contractVersionId", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser,
    @UploadedFile() file: MemoryUploadedFile | undefined, @Query("purpose") purpose?: string,
    @Body() body: SimpleContractFileUploadBodyDto = new SimpleContractFileUploadBodyDto()) {
    return this.workbench.upload(id, user.id, purpose ?? body?.purpose, file);
  }

  @Delete(":contractVersionId/simple/files/:fileId")
  @RequireProjectRole("contract.create")
  remove(@Param("contractVersionId", ParseUUIDPipe) id: string, @Param("fileId", ParseUUIDPipe) fileId: string,
    @CurrentUser() user: AuthenticatedUser) {
    return this.workbench.removeFile(id, user.id, fileId);
  }

  @Get(":contractVersionId/simple/files/:fileId")
  @Header("Cache-Control", "no-store")
  @Header("X-Content-Type-Options", "nosniff")
  async file(@Param("contractVersionId", ParseUUIDPipe) id: string, @Param("fileId", ParseUUIDPipe) fileId: string,
    @CurrentUser() user: AuthenticatedUser, @Query("download") download?: string) {
    const result = await this.workbench.readFile(id, user.id, fileId);
    return new StreamableFile(result.buffer, {
      type: result.mimeType, disposition: fileContentDisposition(result.fileName, download === "1" ? "attachment" : "inline")
    });
  }

  @Post(":contractVersionId/simple/bill/import-xlsx")
  @RequireProjectRole("contract.create")
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: SIMPLE_BILL_UPLOAD_LIMIT } }))
  async importBill(@Param("contractVersionId", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser,
    @UploadedFile() file: MemoryUploadedFile | undefined) {
    await this.workbench.assertCanImport(id, user.id);
    return { notionBill: await importSimpleBill(file) };
  }

  @Post(":contractVersionId/simple/bill/export-xlsx")
  @Header("Cache-Control", "no-store")
  @Header("X-Content-Type-Options", "nosniff")
  async exportBill(@Param("contractVersionId", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser, @Body() raw: unknown) {
    const snapshot = await this.workbench.get(id, user.id);
    const body = recordValue(raw);
    const bill = body.notionBill === undefined ? snapshot.notionBill : normalizeNotionBill(body.notionBill, snapshot.form.taxRatePercent);
    const name = Array.from((simpleText(body.contractName) || snapshot.form.contractName)
      .replace(/[<>:"/\\|?*\p{Control}\p{Format}\p{Surrogate}]/gu, " ")).slice(0, 100).join("");
    return new StreamableFile(await exportSimpleBill(bill), {
      type: SIMPLE_BILL_XLSX_MIME, disposition: fileContentDisposition(`${name || "合同"}-合同清单.xlsx`)
    });
  }
}
