import { Body, Controller, Get, Header, Param, ParseUUIDPipe, Post, Put, Query, StreamableFile } from "@nestjs/common";
import { IsIn, IsInt, IsString, MaxLength, Min, ValidateIf } from "class-validator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireProjectRole } from "../auth/decorators/require-project-role.decorator";
import { ContractCutoverSurface } from "../contract-cutover/contract-cutover.decorators";
import { ContractHtmlDocumentService } from "./contract-html-document.service";
import { CONTRACT_HTML_TEMPLATE_KEYS, RICH_BODY_MAX_LENGTH, type ContractHtmlTemplateKey } from "./contract-html-document.types";

class RichBodyRevisionInput {
  @ValidateIf((_input, value) => value !== undefined)
  @IsInt({ message: "当前正文版本无效，请刷新后重试" })
  @Min(0, { message: "当前正文版本无效，请刷新后重试" })
  expectedRevision?: number;
}

class GenerateRichBodyInput extends RichBodyRevisionInput {
  @ValidateIf((_input, value) => value !== undefined)
  @IsIn(CONTRACT_HTML_TEMPLATE_KEYS, { message: "请选择有效的合同正文模板" })
  templateKey?: ContractHtmlTemplateKey;
}

class SaveRichBodyInput extends RichBodyRevisionInput {
  @IsString({ message: "请输入合同正文" })
  @MaxLength(RICH_BODY_MAX_LENGTH, { message: "合同正文超出篇幅限制，请缩减后重试" })
  html!: string;

  @ValidateIf((_input, value) => value !== undefined)
  @IsString({ message: "请输入合同正文标题" })
  @MaxLength(200, { message: "合同正文标题不能超过二百字" })
  title?: string;
}

@ContractCutoverSurface()
@Controller("contract-drafts")
export class ContractHtmlDocumentController {
  constructor(private readonly documents: ContractHtmlDocumentService) {}

  @Get(":contractVersionId/rich-body")
  @RequireProjectRole("contract.create")
  @Header("Cache-Control", "no-store")
  getRichBody(@Param("contractVersionId", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.documents.get(id, user.id);
  }

  @Post(":contractVersionId/rich-body/generate")
  @RequireProjectRole("contract.create")
  generateRichBody(@Param("contractVersionId", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser,
    @Body() input: GenerateRichBodyInput = {}) {
    return this.documents.generate(id, user.id, input);
  }

  @Put(":contractVersionId/rich-body")
  @RequireProjectRole("contract.create")
  saveRichBody(@Param("contractVersionId", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser,
    @Body() input: SaveRichBodyInput) {
    return this.documents.save(id, user.id, input);
  }

  @Post(":contractVersionId/rich-body/pdf")
  @RequireProjectRole("contract.create")
  generateRichBodyPdf(@Param("contractVersionId", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.documents.generatePdf(id, user.id);
  }

  @Get(":contractVersionId/rich-body/counterparty-scans/:fileId")
  @Header("Cache-Control", "no-store")
  @Header("X-Content-Type-Options", "nosniff")
  async readCounterpartyScan(@Param("contractVersionId", ParseUUIDPipe) id: string, @Param("fileId", ParseUUIDPipe) fileId: string,
    @CurrentUser() user: AuthenticatedUser, @Query("download") download?: string) {
    const { buffer, fileName, mimeType } = await this.documents.readCounterpartyScan(id, fileId, user.id);
    const encoded = encodeURIComponent(fileName).replace(/['()*]/gu, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
    return new StreamableFile(buffer, {
      type: mimeType,
      disposition: `${download === "1" ? "attachment" : "inline"}; filename*=UTF-8''${encoded}`
    });
  }

  @Get(":contractVersionId/rich-body/pdf")
  @Header("Cache-Control", "no-store")
  @Header("X-Content-Type-Options", "nosniff")
  async readRichBodyPdf(@Param("contractVersionId", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser,
    @Query("download") download?: string) {
    const { buffer, fileName } = await this.documents.readPdf(id, user.id);
    const encoded = encodeURIComponent(Buffer.from(fileName).toString("utf8")).replace(/['()*]/gu, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
    return new StreamableFile(buffer, {
      type: "application/pdf",
      disposition: `${download === "1" ? "attachment" : "inline"}; filename*=UTF-8''${encoded}`
    });
  }
}
