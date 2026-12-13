import { Global, Module } from "@nestjs/common";
import { ApprovalSmsService } from "../approval/approval-sms.service";
import { AuditModule } from "../audit/audit.module";
import { DatabaseModule } from "../database/database.module";
import { DownloadAnomalyMonitorService } from "./download-anomaly-monitor.service";

@Global()
@Module({
  imports: [DatabaseModule, AuditModule],
  providers: [ApprovalSmsService, DownloadAnomalyMonitorService],
  exports: [DownloadAnomalyMonitorService]
})
export class SecurityModule {}
