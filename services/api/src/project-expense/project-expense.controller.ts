import { UploadPrivateFileDto } from "../file/dto/upload-private-file.dto";
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  GoneException,
  Get,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors
} from "@nestjs/common";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireScopedPositions } from "../auth/decorators/require-positions.decorator";
import { RequireProjectRole } from "../auth/decorators/require-project-role.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { FileService } from "../file/file.service";
import {
  type DiskOrMemoryUploadedFile,
  FileInterceptor,
  uploadMultipartPrivateFile
} from "../file/uploaded-file";
import { AbandonProjectExpenseDraftDto } from "./dto/abandon-project-expense-draft.dto";
import { CreateProjectExpenseDownloadTicketDto } from "./dto/create-project-expense-download-ticket.dto";
import { CreateProjectExpenseRequestDto } from "./dto/create-project-expense-request.dto";
import { RecordProjectExpenseExecutionDto } from "./dto/record-project-expense-execution.dto";
import { RecordProjectExpenseFinanceRecordDto } from "./dto/record-project-expense-finance-record.dto";
import { RecordProjectExpensePurchaseExecutionDto } from "./dto/record-project-expense-purchase-execution.dto";
import { ResubmitProjectExpenseDraftDto } from "./dto/resubmit-project-expense-draft.dto";
import { ReviewProjectExpenseApprovalDto } from "./dto/review-project-expense-approval.dto";
import { UpdateProjectExpenseDraftDto } from "./dto/update-project-expense-draft.dto";
import { VoidProjectExpenseRequestDto } from "./dto/void-project-expense-request.dto";
import { WithdrawProjectExpenseApprovalDto } from "./dto/withdraw-project-expense-approval.dto";
import { PROJECT_EMPLOYEE_LOAN_RETIRED } from "./project-employee-loan-retirement";
import { ProjectExpenseService } from "./project-expense.service";

const FUNDS_OVERVIEW_POSITIONS = [
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "project_manager",
  "contract_director",
  "budget_director",
  "engineering_director",
  "comprehensive_director",
  "comprehensive_staff",
  "finance_director",
  "finance_staff",
  "finance_accountant",
  "material_director",
  "material_staff"
] as const;

@Controller("projects/:projectId/expense-requests")
export class ProjectExpenseController {
  constructor(
    private readonly expenses: ProjectExpenseService,
    @Optional() private readonly files?: FileService
  ) {}

  @Get()
  @RequireScopedPositions(...FUNDS_OVERVIEW_POSITIONS)
  list(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query("view") view?: "formal_ledger" | "my_drafts" | "returned_for_revision" | "ended",
    @Query("page") page?: string,
    @Query("pageSize") pageSize?: string
  ) {
    return view !== undefined || page !== undefined || pageSize !== undefined
      ? this.expenses.list(projectId, user.id, { view, page, pageSize })
      : this.expenses.list(projectId, user.id);
  }

  @Get(":expenseRequestId/approval-detail")
  @ServiceScopedAuth("服务层按申请人或项目岗位与审批节点身份校验项目支出审批详情读取权限")
  getApprovalDetail(
    @Param("projectId") projectId: string,
    @Param("expenseRequestId") expenseRequestId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.expenses.getApprovalDetail(projectId, expenseRequestId, user.id);
  }

  @Post()
  @RequireProjectRole("project_expense.create")
  create(
    @Param("projectId") projectId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CreateProjectExpenseRequestDto
  ) {
    return this.expenses.create(projectId, user.id, body);
  }

  @Get("create-capability")
  @RequireProjectRole("project_expense.create")
  createCapability(@Param("projectId") projectId: string) {
    return {
      projectId,
      availableActions: []
    };
  }

  @Post("file-uploads")
  @RequireProjectRole("project_expense.create")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  uploadCreatePrivateFile(
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() { idempotencyKey }: UploadPrivateFileDto = new UploadPrivateFileDto()
  ) {
    if (!file) throw new BadRequestException("请选择要上传的项目支出附件");
    if (!this.files) {
      throw new BadRequestException("项目支出文件服务暂不可用，请稍后重试");
    }
    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: user.id,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey })
    });
  }

  @Get(":expenseRequestId/capability")
  @ServiceScopedAuth("服务层按申请人或项目岗位校验项目支出操作能力")
  actionCapability(
    @Param("projectId") projectId: string,
    @Param("expenseRequestId") expenseRequestId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.expenses.getActionCapability(projectId, expenseRequestId, user.id);
  }

  @Post(":expenseRequestId/approval")
  @RequireProjectRole("project_expense.approve")
  reviewApproval(
    @Param("projectId") projectId: string,
    @Param("expenseRequestId") expenseRequestId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ReviewProjectExpenseApprovalDto
  ) {
    return this.expenses.reviewApproval(projectId, expenseRequestId, user.id, body);
  }

  @Post(":expenseRequestId/approval-withdrawal")
  @ServiceScopedAuth("服务层校验项目支出申请人身份后允许撤回审批")
  withdrawApproval(
    @Param("projectId") projectId: string,
    @Param("expenseRequestId") expenseRequestId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: WithdrawProjectExpenseApprovalDto
  ) {
    return this.expenses.withdrawApproval(
      projectId,
      expenseRequestId,
      user.id,
      body
    );
  }

  @Patch(":expenseRequestId/draft")
  @ServiceScopedAuth("服务层校验原申请人或经办人身份后允许编辑草稿态项目支出")
  updateDraft(
    @Param("projectId") projectId: string,
    @Param("expenseRequestId") expenseRequestId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UpdateProjectExpenseDraftDto
  ) {
    return this.expenses.updateDraft(projectId, expenseRequestId, user.id, body);
  }

  @Post(":expenseRequestId/resubmit")
  @ServiceScopedAuth("服务层校验原申请人或经办人身份后允许草稿态项目支出重新提交审批")
  resubmitDraft(
    @Param("projectId") projectId: string,
    @Param("expenseRequestId") expenseRequestId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body?: ResubmitProjectExpenseDraftDto
  ) {
    return this.expenses.resubmitDraft(projectId, expenseRequestId, user.id, body);
  }

  @Post(":expenseRequestId/abandon")
  @ServiceScopedAuth("服务层校验原申请人或经办人身份后允许放弃草稿态项目支出")
  abandonDraft(
    @Param("projectId") projectId: string,
    @Param("expenseRequestId") expenseRequestId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body?: AbandonProjectExpenseDraftDto
  ) {
    return this.expenses.abandonDraft(projectId, expenseRequestId, user.id, body);
  }

  @Post(":expenseRequestId/attachment-download-ticket")
  @ServiceScopedAuth("服务层按申请人或项目岗位校验项目支出附件下载票据权限")
  createAttachmentDownloadTicket(
    @Param("projectId") projectId: string,
    @Param("expenseRequestId") expenseRequestId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CreateProjectExpenseDownloadTicketDto
  ) {
    if (body.accessMode) {
      return this.expenses.createAttachmentDownloadTicket(
        projectId,
        expenseRequestId,
        user.id,
        body.confirmationPassword,
        body.downloadReason,
        body.accessMode
      );
    }
    return this.expenses.createAttachmentDownloadTicket(
      projectId,
      expenseRequestId,
      user.id,
      body.confirmationPassword,
      body.downloadReason
    );
  }

  @Post(":expenseRequestId/approval-pdf-download-ticket")
  @ServiceScopedAuth("服务层按申请人或项目岗位校验项目支出审批单下载权限")
  async createApprovalPdfDownloadTicket(
    @Param("projectId") projectId: string,
    @Param("expenseRequestId") expenseRequestId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CreateProjectExpenseDownloadTicketDto,
    @Res({ passthrough: true }) response: { set: (headers: Record<string, string>) => void }
  ) {
    const result = await this.expenses.createApprovalPdfDownloadTicket(
      projectId,
      expenseRequestId,
      user.id,
      body.confirmationPassword,
      body.downloadReason
    );
    response.set({ "Content-Type": "application/pdf", "Content-Length": String(result.buffer.length),
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(result.fileName)}` });
    return new StreamableFile(result.buffer);
  }

  @Post(":expenseRequestId/voiding")
  @RequireProjectRole("project_expense.void")
  voidRequest(
    @Param("projectId") projectId: string,
    @Param("expenseRequestId") expenseRequestId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: VoidProjectExpenseRequestDto
  ) {
    return this.expenses.voidRequest(projectId, expenseRequestId, user.id, body.reason);
  }

  @Post(":expenseRequestId/executions")
  @RequireProjectRole("project_expense.execution")
  recordExecution(
    @Param("projectId") projectId: string,
    @Param("expenseRequestId") expenseRequestId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RecordProjectExpenseExecutionDto
  ) {
    return this.expenses.recordExecution(projectId, expenseRequestId, user.id, body);
  }

  @Post(":expenseRequestId/execution-voucher-file-uploads")
  @RequireProjectRole("project_expense.execution")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  async uploadExecutionVoucherPrivateFile(
    @Param("projectId") projectId: string,
    @Param("expenseRequestId") expenseRequestId: string,
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Body() { idempotencyKey }: UploadPrivateFileDto = new UploadPrivateFileDto()
  ) {
    const detail = await this.expenses.getApprovalDetail(
      projectId,
      expenseRequestId,
      user.id
    );
    if (detail.historicalEmployeeLoan) throw new GoneException(PROJECT_EMPLOYEE_LOAN_RETIRED);
    if (
      !detail.availableActions.some(
        (action) => action.key === "record_execution" && action.enabled
      )
    ) {
      throw new ForbiddenException("当前项目支出不可上传执行凭证");
    }
    if (!file) throw new BadRequestException("请选择项目支出实付凭证");
    if (!this.files) {
      throw new BadRequestException("项目支出文件服务暂不可用，请稍后重试");
    }
    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: user.id,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey })
    });
  }

  @Post(":expenseRequestId/purchase-execution")
  @RequireProjectRole("project_expense.purchase_execute")
  recordPurchaseExecution(
    @Param("projectId") projectId: string,
    @Param("expenseRequestId") expenseRequestId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RecordProjectExpensePurchaseExecutionDto
  ) {
    return this.expenses.recordPurchaseExecution(projectId, expenseRequestId, user.id, body);
  }

  @Post(":expenseRequestId/finance-records")
  @RequireProjectRole("project_expense.finance_record")
  recordFinance(
    @Param("projectId") projectId: string,
    @Param("expenseRequestId") expenseRequestId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RecordProjectExpenseFinanceRecordDto
  ) {
    return this.expenses.recordFinance(projectId, expenseRequestId, user.id, body);
  }
}
