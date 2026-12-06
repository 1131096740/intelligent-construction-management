import { Module } from "@nestjs/common";
import { AuditModule } from "../../audit/audit.module";
import { JxcSsoController } from "./jxc-sso.controller";
import { JxcSsoService } from "./jxc-sso.service";

@Module({
  imports: [AuditModule],
  controllers: [JxcSsoController],
  providers: [JxcSsoService],
  exports: [JxcSsoService]
})
export class JxcSsoModule {}
