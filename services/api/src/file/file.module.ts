import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { AuditModule } from "../audit/audit.module";
import { SecurityModule } from "../security/security.module";
import { SpotProcurementAccessModule } from "../spot-procurement/spot-procurement-access.module";
import { FileCleanupSeamService } from "./file-cleanup-seam.service";
import { FileController } from "./file.controller";
import { FileService, PrivateFileStorage } from "./file.service";

@Module({
  imports: [AuditModule, AuthModule, SecurityModule, SpotProcurementAccessModule],
  controllers: [FileController],
  providers: [FileService, PrivateFileStorage, FileCleanupSeamService],
  exports: [FileService, PrivateFileStorage, FileCleanupSeamService]
})
export class FileModule {}
