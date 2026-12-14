import { ApprovalModule } from "../approval/approval.module";
import { CompanyTransferNotificationService } from "./company-transfer-notification.service";
import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module";
import { AuthModule } from "../auth/auth.module";
import { AuditModule } from "../audit/audit.module";
import { FileModule } from "../file/file.module";
import { FundAccountModule } from "../fund-account/fund-account.module";
import { OperatingLedgerModule } from "../operating-ledger/operating-ledger.module";
import { ProjectFundingModule } from "../project-funding/project-funding.module";
import { CompanyTransferService } from "./company-transfer.service";
import { CompanyTransferReadService } from "./company-transfer-read.service";
import { CompanyTransferCorrectionService } from "./company-transfer-correction.service";
import { CompanyTransferRegisteredExecutionService } from "./company-transfer-registered-execution.service";
import { CompanyTransferController } from "./company-transfer.controller";
@Module({ imports: [DatabaseModule, AuthModule, AuditModule, FileModule, FundAccountModule, OperatingLedgerModule, ProjectFundingModule, ApprovalModule], controllers: [CompanyTransferController], providers: [CompanyTransferNotificationService, CompanyTransferService, CompanyTransferReadService, CompanyTransferCorrectionService, CompanyTransferRegisteredExecutionService] })
export class CompanyTransferModule { }
