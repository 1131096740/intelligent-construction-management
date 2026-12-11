import { Module } from "@nestjs/common";
import { UserFormDraftController } from "./user-form-draft.controller";
import { UserFormDraftService } from "./user-form-draft.service";

@Module({
  controllers: [UserFormDraftController],
  providers: [UserFormDraftService],
  exports: [UserFormDraftService]
})
export class UserFormDraftModule {}
