import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Query
} from "@nestjs/common";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { RequireProjectRole } from "../auth/decorators/require-project-role.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import {
  ApplyContractTypeChangeDto,
  ConfirmContractSettlementModeDto,
  PreviewContractTypeChangeDto,
  TransferContractDraftDto
} from "./dto/contract-workbench.dto";
import { ContractCutoverSurface } from "../contract-cutover/contract-cutover.decorators";
import { stripUndefinedDtoFields } from "../validation/dto-input-helpers";
import { ContractWorkbenchService } from "./contract-workbench.service";

@ContractCutoverSurface()
@Controller("contract-workbench")
export class ContractWorkbenchController {
  constructor(private readonly workbench: ContractWorkbenchService) {}

  @Get()
  @ServiceScopedAuth("服务层按当前登录人本人经办与参与权限过滤合同工作台草稿")
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query("scope") scope: "my" | "voided" = "my",
    @Headers("x-contract-numeric-protocol") protocol?: string
  ) {
    return protocol === undefined ? this.workbench.listDrafts(user.id, scope) : this.workbench.listDrafts(user.id, scope, protocol);
  }

  @Get(":contractId")
  @ServiceScopedAuth("服务层按当前登录人经办与项目角色校验合同工作台草稿读取权限")
  get(@Param("contractId") contractId: string, @CurrentUser() user: AuthenticatedUser, @Headers("x-contract-numeric-protocol") protocol?: string) {
    return protocol === undefined ? this.workbench.getDraft(contractId, user.id) : this.workbench.getDraft(contractId, user.id, protocol);
  }

  @Post(":contractVersionId/settlement-mode/confirm")
  @RequireProjectRole("contract.create")
  confirmSettlementMode(
    @Param("contractVersionId") contractVersionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ConfirmContractSettlementModeDto,
    @Headers("x-contract-numeric-protocol") protocol?: string
  ) {
    return protocol === undefined ? this.workbench.confirmSettlementMode(contractVersionId, user.id, stripUndefinedDtoFields(body)) : this.workbench.confirmSettlementMode(contractVersionId, user.id, stripUndefinedDtoFields(body), protocol);
  }

  @Post(":contractVersionId/type-change-preview")
  @RequireProjectRole("contract.create")
  previewTypeChange(
    @Param("contractVersionId") contractVersionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: PreviewContractTypeChangeDto
  ) {
    return this.workbench.previewTypeChange(contractVersionId, user.id, stripUndefinedDtoFields(body));
  }

  @Post(":contractVersionId/type-change")
  @RequireProjectRole("contract.create")
  applyTypeChange(
    @Param("contractVersionId") contractVersionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ApplyContractTypeChangeDto,
    @Headers("x-contract-numeric-protocol") protocol?: string
  ) {
    return protocol === undefined ? this.workbench.applyTypeChange(contractVersionId, user.id, stripUndefinedDtoFields(body)) : this.workbench.applyTypeChange(contractVersionId, user.id, stripUndefinedDtoFields(body), protocol);
  }

  @Get(":contractId/transfer-capability")
  @RequireProjectRole("contract.create")
  transferCapability(
    @Param("contractId") contractId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.workbench.getTransferCapability(contractId, user.id);
  }

  @Post(":contractId/transfer")
  @RequireProjectRole("contract.create")
  transfer(
    @Param("contractId") contractId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: TransferContractDraftDto
  ) {
    return this.workbench.transferDraft(contractId, user.id, stripUndefinedDtoFields(body));
  }
}
