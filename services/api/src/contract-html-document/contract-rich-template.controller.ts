import { BadRequestException, Body, Controller, Get, Header, Param, Post, Put, Query, StreamableFile } from "@nestjs/common";
import { IsInt, IsObject, Max, Min } from "class-validator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireGlobalPositions } from "../auth/decorators/require-positions.decorator";
import { isContractHtmlTemplateKey } from "./contract-html-document.types";
import { ContractRichTemplateService } from "./contract-rich-template.service";

class RichTemplateInput {
  @IsObject({ message: "请提供合同正文模板内容" })
  content!: Record<string, unknown>;
}

class RichTemplateRevisionInput {
  @IsInt({ message: "模板版本无效，请重新读取后重试" })
  @Min(0, { message: "模板版本无效，请重新读取后重试" })
  @Max(Number.MAX_SAFE_INTEGER, { message: "模板版本无效，请重新读取后重试" })
  expectedRevision!: number;
}

class PublishRichTemplateInput extends RichTemplateRevisionInput {
  @IsObject({ message: "请提供合同正文模板内容" })
  content!: Record<string, unknown>;
}

function templateKey(value: string) {
  if (!isContractHtmlTemplateKey(value)) throw new BadRequestException("请选择有效的合同正文模板");
  return value;
}

@Controller("contract-rich-templates")
export class ContractRichTemplateController {
  constructor(private readonly templates: ContractRichTemplateService) {}

  @Get()
  @RequireGlobalPositions("contract_director", "super_admin", "chairman")
  @Header("Cache-Control", "no-store")
  list(@CurrentUser() user: AuthenticatedUser, @Query("capability") capability?: string) {
    if (capability === "edit") return this.templates.getEditCapability(user.id);
    return this.templates.list(user.id);
  }

  @Put(":templateKey")
  @RequireGlobalPositions("contract_director", "super_admin")
  @Header("Cache-Control", "no-store")
  publish(@Param("templateKey") key: string, @CurrentUser() user: AuthenticatedUser, @Body() input: PublishRichTemplateInput) {
    return this.templates.publish(templateKey(key), user.id, input.expectedRevision, input.content);
  }

  @Post(":templateKey/reset")
  @RequireGlobalPositions("contract_director", "super_admin")
  @Header("Cache-Control", "no-store")
  reset(@Param("templateKey") key: string, @CurrentUser() user: AuthenticatedUser, @Body() input: RichTemplateRevisionInput) {
    return this.templates.reset(templateKey(key), user.id, input.expectedRevision);
  }

  @Post(":templateKey/preview-pdf")
  @RequireGlobalPositions("contract_director", "super_admin")
  @Header("Cache-Control", "no-store")
  @Header("X-Content-Type-Options", "nosniff")
  async preview(@Param("templateKey") key: string, @CurrentUser() user: AuthenticatedUser, @Body() input: RichTemplateInput) {
    const buffer = await this.templates.preview(templateKey(key), user.id, input.content);
    return new StreamableFile(buffer, { type: "application/pdf", disposition: "inline" });
  }
}
