import { SettlementArchiveNotificationService } from "./settlement-archive-notification.service";
import { Module } from "@nestjs/common";
import { ApprovalModule } from "../approval/approval.module";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { FileModule } from "../file/file.module";
import { MeModule } from "../me/me.module";
import { ContractTakeoverModule } from "../contract-takeover/contract-takeover.module";
import { ContractRelationshipLedgerModule } from "../contract-ledger/contract-relationship-ledger.module";
import { OperatingLedgerModule } from "../operating-ledger/operating-ledger.module";
import { SettlementController } from "./settlement.controller";
import { SettlementAttachmentTemplateService } from "./settlement-attachment-template.service";
import { SettlementReadService } from "./settlement-read.service";
import { SettlementWorkbenchUnifiedService } from "./settlement-workbench-unified.service";
import { SignedSettlementLedgerService } from "./signed-settlement-ledger.service";
import { SettlementService } from "./settlement.service";
import { SettlementSignedDocumentService } from "./settlement-signed-document.service";
import { SignedContractSettlementController } from "./signed-contract-settlement.controller";
import { SignedContractSettlementService } from "./signed-contract-settlement.service";

@Module({
  imports: [
    ApprovalModule,
    AuditModule,
    AuthModule,
    ContractTakeoverModule,
    ContractRelationshipLedgerModule,
    FileModule,
    MeModule,
    OperatingLedgerModule
  ],
  controllers: [
    SettlementController,
    SignedContractSettlementController
  ],
  providers: [
    SettlementService,
    SignedContractSettlementService,
    SettlementReadService,
    SettlementWorkbenchUnifiedService,
    SignedSettlementLedgerService,
    SettlementAttachmentTemplateService,
    SettlementSignedDocumentService,
    SettlementArchiveNotificationService
  ],
  exports: [
    SettlementService,
    SettlementReadService,
    SettlementWorkbenchUnifiedService,
    SettlementSignedDocumentService
  ]
})
export class SettlementModule {}
