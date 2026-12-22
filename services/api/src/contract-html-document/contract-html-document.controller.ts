import { Body, Controller, Get, Header, NotFoundException, Param, Post, Put, Query, StreamableFile, type PipeTransform } from "@nestjs/common";
import { IsIn, IsInt, IsString, MaxLength, Min, ValidateIf } from "class-validator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireProjectRole } from "../auth/decorators/require-project-role.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import { ContractCutoverSurface } from "../contract-cutover/contract-cutover.decorators";
import { fileContentDisposition } from "../file/download-content-disposition";
import { ContractHtmlDocumentService } from "./contract-html-document.service";
import { CONTRACT_HTML_TEMPLATE_KEYS, RICH_BODY_MAX_LENGTH, SIMPLE_CONTRACT_BUSINESS_TYPE_KEYS, type ContractHtmlTemplateKey, type SimpleContractBusinessTypeKey } from "./contract-html-document.types";

const ACCEPTED_RICH_BODY_TEMPLATE_KEYS = [
  ...new Set([...CONTRACT_HTML_TEMPLATE_KEYS, ...SIMPLE_CONTRACT_BUSINESS_TYPE_KEYS])
] as const;

class RichBodyRevisionInput {
  @ValidateIf((_input, value) => value !== undefined)
  @IsInt({ message: "当前正文版本无效，请刷新后重试" })
  @Min(0, { message: "当前正文版本无效，请刷新后重试" })
  expectedRevision?: number;
}

class GenerateRichBodyInput extends RichBodyRevisionInput {
  @ValidateIf((_input, value) => value !== undefined)
  @IsIn(ACCEPTED_RICH_BODY_TEMPLATE_KEYS, { message: "请选择有效的合同正文模板" })
  templateKey?: ContractHtmlTemplateKey | SimpleContractBusinessTypeKey;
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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

class FriendlyRichDraftIdPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (typeof value !== "string" || !UUID_RE.test(value.trim())) {
      throw new NotFoundException("未找到该合同草稿");
    }
    return value.trim();
  }
}

class FriendlyRichFileIdPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (typeof value !== "string" || !UUID_RE.test(value.trim())) {
      throw new NotFoundException("未找到该合同草稿附件");
    }
    return value.trim();
  }
}

@ContractCutoverSurface()
@Controller("contract-drafts")
export class ContractHtmlDocumentController {
  constructor(private readonly documents: ContractHtmlDocumentService) {}

  @Get(":contractVersionId/rich-body")
  @ServiceScopedAuth("服务层按合同版本所属项目与参与者身份校验富文本正文读取权限")
  @Header("Cache-Control", "no-store")
  getRichBody(@Param("contractVersionId", FriendlyRichDraftIdPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.documents.get(id, user.id);
  }

  @Post(":contractVersionId/rich-body/generate")
  @RequireProjectRole("contract.create")
  generateRichBody(@Param("contractVersionId", FriendlyRichDraftIdPipe) id: string, @CurrentUser() user: AuthenticatedUser,
    @Body() input: GenerateRichBodyInput = {}) {
    return this.documents.generate(id, user.id, input);
  }

  @Put(":contractVersionId/rich-body")
  @RequireProjectRole("contract.create")
  saveRichBody(@Param("contractVersionId", FriendlyRichDraftIdPipe) id: string, @CurrentUser() user: AuthenticatedUser,
    @Body() input: SaveRichBodyInput) {
    return this.documents.save(id, user.id, input);
  }

  @Post(":contractVersionId/rich-body/pdf")
  @RequireProjectRole("contract.create")
  generateRichBodyPdf(@Param("contractVersionId", FriendlyRichDraftIdPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.documents.generatePdf(id, user.id);
  }

  @Get(":contractVersionId/rich-body/counterparty-scans/:fileId")
  @ServiceScopedAuth("服务层按合同版本所属项目与参与者身份校验对方盖章扫描件读取权限")
  @Header("Cache-Control", "no-store")
  @Header("X-Content-Type-Options", "nosniff")
  async readCounterpartyScan(@Param("contractVersionId", FriendlyRichDraftIdPipe) id: string, @Param("fileId", FriendlyRichFileIdPipe) fileId: string,
    @CurrentUser() user: AuthenticatedUser, @Query("download") download?: string) {
    const { buffer, fileName, mimeType } = await this.documents.readCounterpartyScan(id, fileId, user.id);
    return new StreamableFile(buffer, {
      type: mimeType,
      disposition: fileContentDisposition(fileName, download === "1" ? "attachment" : "inline")
    });
  }

  @Get(":contractVersionId/rich-body/pdf")
  @ServiceScopedAuth("服务层按合同版本所属项目与参与者身份校验富文本正文PDF读取权限")
  @Header("Cache-Control", "no-store")
  @Header("X-Content-Type-Options", "nosniff")
  async readRichBodyPdf(@Param("contractVersionId", FriendlyRichDraftIdPipe) id: string, @CurrentUser() user: AuthenticatedUser,
    @Query("download") download?: string) {
    const { buffer, fileName } = await this.documents.readPdf(id, user.id);
    return new StreamableFile(buffer, {
      type: "application/pdf",
      disposition: fileContentDisposition(fileName, download === "1" ? "attachment" : "inline")
    });
  }
}
