import { Global, Module } from "@nestjs/common";
import { SharedChromiumService } from "./shared-chromium.service";

@Global()
@Module({
  providers: [SharedChromiumService],
  exports: [SharedChromiumService]
})
export class PdfModule {}
