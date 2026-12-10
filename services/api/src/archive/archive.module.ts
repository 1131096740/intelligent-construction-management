import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { ContractModule } from "../contract/contract.module";
import { FileModule } from "../file/file.module";
import { SecurityModule } from "../security/security.module";
import { SpotProcurementAccessModule } from "../spot-procurement/spot-procurement-access.module";
import { ArchiveBundleService } from "./archive-bundle.service";
import { AuthModule } from "../auth/auth.module";
import { DatabaseModule } from "../database/database.module";
import { ArchiveController } from "./archive.controller";
import { ArchiveService } from "./archive.service";

@Module({
  imports: [AuthModule, DatabaseModule, FileModule, AuditModule, ContractModule, SecurityModule, SpotProcurementAccessModule],
  controllers: [ArchiveController],
  providers: [ArchiveService, ArchiveBundleService]
})
export class ArchiveModule {}
