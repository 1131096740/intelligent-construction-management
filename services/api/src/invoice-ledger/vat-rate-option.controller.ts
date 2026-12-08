import { Controller, Get } from "@nestjs/common";
import { VatRateOptionService } from "./vat-rate-option.service";

@Controller("vat-rate-options")
export class VatRateOptionController {
  constructor(private readonly vatRateOptions: VatRateOptionService) {}

  @Get()
  listEnabled() {
    return this.vatRateOptions.listEnabled();
  }
}
