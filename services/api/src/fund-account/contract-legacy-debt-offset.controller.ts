import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors
} from "@nestjs/common";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireGlobalPositions } from "../auth/decorators/require-positions.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import { UploadPrivateFileDto } from "../file/dto/upload-private-file.dto";
import {
  type DiskOrMemoryUploadedFile,
  FileInterceptor
} from "../file/uploaded-file";
import {
  CancelContractLegacyDebtOffsetDto,
  ConfirmContractLegacyDebtOffsetDto,
  ContractLegacyDebtOffsetSummaryQueryDto,
  CreateContractLegacyDebtOffsetDto,
  LegacyDebtOffsetOptionsQueryDto,
  ListContractLegacyDebtOffsetsQueryDto,
  ResubmitContractLegacyDebtOffsetDto,
  ReturnContractLegacyDebtOffsetDto,
  ReverseContractLegacyDebtOffsetDto,
  UpdateContractLegacyDebtOffsetDraftDto,
  WithdrawContractLegacyDebtOffsetDto
} from "./contract-legacy-debt-offset.dto";
import { ContractLegacyDebtOffsetService } from "./contract-legacy-debt-offset.service";

@Controller("contract-legacy-debt-offsets")
export class ContractLegacyDebtOffsetController {
  constructor(private readonly offsets: ContractLegacyDebtOffsetService) {}

  @Get()
  @ServiceScopedAuth("服务层按老项目旧欠抵扣核销查看权返回台账；无查看权岗位返回空只读结果以避免工作台探针 403")
  list(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: ListContractLegacyDebtOffsetsQueryDto
  ) {
    return this.offsets.list(actor.id, query);
  }

  @Get("options")
  @RequireGlobalPositions(
    "comprehensive_director",
    "comprehensive_staff",
    "contract_director",
    "contract_staff",
    "finance_staff",
    "finance_director"
  )
  options(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: LegacyDebtOffsetOptionsQueryDto
  ) {
    return this.offsets.options(actor.id, query.projectId);
  }

  @Get("contract-summary")
  @RequireGlobalPositions(
    "comprehensive_director",
    "comprehensive_staff",
    "contract_director",
    "contract_staff",
    "finance_staff",
    "finance_accountant",
    "finance_director",
    "chairman",
    "general_manager",
    "deputy_general_manager"
  )
  contractSummary(
    @CurrentUser() actor: AuthenticatedUser,
    @Query() query: ContractLegacyDebtOffsetSummaryQueryDto
  ) {
    return this.offsets.contractSummary(actor.id, query);
  }

  @Get(":id")
  @RequireGlobalPositions(
    "comprehensive_director",
    "comprehensive_staff",
    "contract_director",
    "contract_staff",
    "finance_staff",
    "finance_accountant",
    "finance_director",
    "chairman",
    "general_manager",
    "deputy_general_manager"
  )
  detail(@CurrentUser() actor: AuthenticatedUser, @Param("id") id: string) {
    return this.offsets.detail(actor.id, id);
  }

  @Post("evidence-file-uploads")
  @RequireGlobalPositions(
    "comprehensive_director",
    "comprehensive_staff",
    "contract_director",
    "contract_staff",
    "finance_staff",
    "finance_director"
  )
  @UseInterceptors(
    FileInterceptor("file", {
      limits: {
        fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600)
      }
    })
  )
  uploadEvidenceFile(
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: UploadPrivateFileDto = new UploadPrivateFileDto()
  ) {
    return this.offsets.uploadEvidenceFile(actor.id, file, body?.idempotencyKey);
  }

  @Post()
  @RequireGlobalPositions(
    "comprehensive_director",
    "comprehensive_staff",
    "contract_director",
    "contract_staff",
    "finance_staff",
    "finance_director"
  )
  create(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: CreateContractLegacyDebtOffsetDto
  ) {
    return this.offsets.create(actor.id, body);
  }

  @Post(":id/confirm")
  @RequireGlobalPositions("finance_director")
  confirm(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ConfirmContractLegacyDebtOffsetDto
  ) {
    return this.offsets.confirm(actor.id, id, body);
  }

  @Post(":id/return")
  @RequireGlobalPositions("finance_director")
  returnRecord(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ReturnContractLegacyDebtOffsetDto
  ) {
    return this.offsets.returnRecord(actor.id, id, body);
  }

  @Post(":id/withdraw")
  @RequireGlobalPositions(
    "comprehensive_director",
    "comprehensive_staff",
    "contract_director",
    "contract_staff",
    "finance_staff",
    "finance_director"
  )
  withdraw(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: WithdrawContractLegacyDebtOffsetDto = new WithdrawContractLegacyDebtOffsetDto()
  ) {
    return this.offsets.withdraw(actor.id, id, body);
  }

  @Patch(":id/draft")
  @RequireGlobalPositions(
    "comprehensive_director",
    "comprehensive_staff",
    "contract_director",
    "contract_staff",
    "finance_staff",
    "finance_director"
  )
  updateDraft(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: UpdateContractLegacyDebtOffsetDraftDto
  ) {
    return this.offsets.updateDraft(actor.id, id, body);
  }

  @Post(":id/resubmit")
  @RequireGlobalPositions(
    "comprehensive_director",
    "comprehensive_staff",
    "contract_director",
    "contract_staff",
    "finance_staff",
    "finance_director"
  )
  resubmit(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ResubmitContractLegacyDebtOffsetDto
  ) {
    return this.offsets.resubmit(actor.id, id, body);
  }

  @Post(":id/cancel")
  @RequireGlobalPositions(
    "comprehensive_director",
    "comprehensive_staff",
    "contract_director",
    "contract_staff",
    "finance_staff",
    "finance_director"
  )
  cancel(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: CancelContractLegacyDebtOffsetDto = new CancelContractLegacyDebtOffsetDto()
  ) {
    return this.offsets.cancel(actor.id, id, body);
  }

  @Post(":id/reversals")
  @RequireGlobalPositions("finance_director")
  reverse(
    @Param("id") id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: ReverseContractLegacyDebtOffsetDto
  ) {
    return this.offsets.reverse(actor.id, id, body);
  }
}
