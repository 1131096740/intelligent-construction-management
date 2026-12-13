import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { ContractModule } from "../contract/contract.module";
import { FileModule } from "../file/file.module";
import { SecurityModule } from "../security/security.module";
import { ContractHtmlDocumentController } from "./contract-html-document.controller";
import { ContractHtmlDocumentService } from "./contract-html-document.service";
import { ContractHtmlPdfService } from "./contract-html-pdf.service";

import { ContractRichTemplateController } from "./contract-rich-template.controller";
import { ContractRichTemplateService } from "./contract-rich-template.service";

import { ContractSimpleWorkbenchController } from "./contract-simple-workbench.controller";
import { ContractSimpleWorkbenchService } from "./contract-simple-workbench.service";

@Module({
  imports: [AuditModule, AuthModule, ContractModule, FileModule, SecurityModule],
  controllers: [ContractHtmlDocumentController, ContractRichTemplateController, ContractSimpleWorkbenchController],
  providers: [ContractHtmlDocumentService, ContractHtmlPdfService, ContractRichTemplateService, ContractSimpleWorkbenchService]
})
export class ContractHtmlDocumentModule {}
