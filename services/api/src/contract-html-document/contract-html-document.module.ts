import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { ContractModule } from "../contract/contract.module";
import { FileModule } from "../file/file.module";
import { ContractHtmlDocumentController } from "./contract-html-document.controller";
import { ContractHtmlDocumentService } from "./contract-html-document.service";
import { ContractHtmlPdfService } from "./contract-html-pdf.service";

import { ContractRichTemplateController } from "./contract-rich-template.controller";
import { ContractRichTemplateService } from "./contract-rich-template.service";

@Module({
  imports: [AuditModule, AuthModule, ContractModule, FileModule],
  controllers: [ContractHtmlDocumentController, ContractRichTemplateController],
  providers: [ContractHtmlDocumentService, ContractHtmlPdfService, ContractRichTemplateService]
})
export class ContractHtmlDocumentModule {}
