import { Controller, Get } from "@nestjs/common";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import { VatRateOptionService } from "./vat-rate-option.service";

@Controller("vat-rate-options")
@ServiceScopedAuth("已登录用户读取启用的全局税率字典选项")
export class VatRateOptionController {
  constructor(private readonly vatRateOptions: VatRateOptionService) {}

  @Get()
  listEnabled() {
    return this.vatRateOptions.listEnabled();
  }
}
