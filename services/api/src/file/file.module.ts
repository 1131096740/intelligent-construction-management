import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { AuditModule } from "../audit/audit.module";
import { SecurityModule } from "../security/security.module";
import { SpotProcurementAccessModule } from "../spot-procurement/spot-procurement-access.module";
import { FileCleanupSeamService } from "./file-cleanup-seam.service";
import { FileController } from "./file.controller";
import { FileService, PrivateFileStorage } from "./file.service";
import { OfficePreviewMemoryCache } from "./office-preview-memory-cache";

@Module({
  imports: [AuditModule, AuthModule, SecurityModule, SpotProcurementAccessModule],
  controllers: [FileController],
  providers: [FileService, PrivateFileStorage, FileCleanupSeamService, OfficePreviewMemoryCache],
  exports: [FileService, PrivateFileStorage, FileCleanupSeamService, OfficePreviewMemoryCache]
})
export class FileModule {}
