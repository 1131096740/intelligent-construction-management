import { Body, Controller, Get, Param, Patch, Post, Query } from "@nestjs/common";

import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireGlobalPositions } from "../auth/decorators/require-positions.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import { FUND_EXECUTION_READ_ROLE_KEYS, type RoleKey } from "@jiangkong/shared-domain";

const FUND_EXECUTION_WRITER_ROLE_KEYS = ["finance_staff", "finance_director"] as const satisfies readonly RoleKey[];
const FUND_EXECUTION_CAPABILITY_READ_ROLE_KEYS: readonly RoleKey[] = Array.from(
  new Set<RoleKey>([...FUND_EXECUTION_READ_ROLE_KEYS, "general_manager", "deputy_general_manager"])
);
import {
  CreateFundExecutionCaseDto,
  CreateFundExecutionReversalCaseDto,
  DeleteFundExecutionDraftDto,
  FundExecutionCaseCommandDto,
  ReturnFundExecutionCaseDto,
  ReviewFundExecutionApprovalDto,
  UpdateFundExecutionCaseDto,
  UpdateFundExecutionReversalCaseDto,
  WithdrawFundExecutionCaseDto
} from "./fund-execution.dto";
import { FundExecutionSelectionOptionsService } from "./fund-execution-selection-options.service";
import { FundExecutionService } from "./fund-execution.service";

@Controller("fund-executions")
export class FundExecutionController {
  constructor(
    private readonly executions: FundExecutionService,
    private readonly options: FundExecutionSelectionOptionsService
  ) {}

  @Get("cases")
  @ServiceScopedAuth("服务层按当前登录人全局岗位及有效审批委托校验资金执行案件读取权限")
  // Exact direct/delegated read authority is evaluated against live global
  // roles and active approval delegations by FundExecutionService.
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.executions.listCases(user.id);
  }

  @Get("capabilities")
  @RequireGlobalPositions(...FUND_EXECUTION_CAPABILITY_READ_ROLE_KEYS)
  capabilities(@CurrentUser() user: AuthenticatedUser) {
    return this.options.capabilities(user.id);
  }

  @Get("cases/:caseId")
  @ServiceScopedAuth("服务层按当前登录人全局岗位及有效审批委托校验资金执行案件详情权限")
  // Keep delegated readers on the same service-side authorization path as
  // the case list; a static role gate would reject a valid delegate early.
  detail(
    @CurrentUser() user: AuthenticatedUser,
    @Param("caseId") caseId: string
  ) {
    return this.executions.getCase(user.id, caseId);
  }

  @Get("observation-options")
  @RequireGlobalPositions(...FUND_EXECUTION_WRITER_ROLE_KEYS)
  observationOptions(
    @CurrentUser() user: AuthenticatedUser,
    @Query("purpose") purpose?: string
  ) {
    return this.options.listObservationCandidates(
      user.id,
      new Date(),
      purpose === "payment_execution" || purpose === "fund_execution_reversal" ? purpose : "fund_execution_case"
    );
  }

  @Get("cases/:caseId/classification-options")
  @RequireGlobalPositions(...FUND_EXECUTION_WRITER_ROLE_KEYS)
  classificationOptions(
    @CurrentUser() user: AuthenticatedUser,
    @Param("caseId") caseId: string
  ) {
    return this.options.listCasePlans(caseId, user.id);
  }

  @Get("reversal-options")
  @RequireGlobalPositions(...FUND_EXECUTION_WRITER_ROLE_KEYS)
  reversalOptions(@CurrentUser() user: AuthenticatedUser) {
    return this.options.listReversalTargets(user.id);
  }

  @Post("cases")
  @RequireGlobalPositions(...FUND_EXECUTION_WRITER_ROLE_KEYS)
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() input: CreateFundExecutionCaseDto
  ) {
    return this.executions.createCase(user.id, input);
  }

  @Patch("cases/:caseId")
  @RequireGlobalPositions(...FUND_EXECUTION_WRITER_ROLE_KEYS)
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param("caseId") caseId: string,
    @Body() input: UpdateFundExecutionCaseDto
  ) {
    return this.executions.updateCase(user.id, {
      caseId,
      expectedRevision: input.expectedRevision,
      reason: input.reason,
      selectionRefs: input.selections.map(({ selectionRef }) => selectionRef),
      idempotencyKey: input.idempotencyKey
    });
  }

  @Patch("cases/:caseId/reversal")
  @RequireGlobalPositions(...FUND_EXECUTION_WRITER_ROLE_KEYS)
  updateReversal(
    @CurrentUser() user: AuthenticatedUser,
    @Param("caseId") caseId: string,
    @Body() input: UpdateFundExecutionReversalCaseDto
  ) {
    return this.executions.updateReversalCase(user.id, { caseId, ...input });
  }

  @Post("cases/:caseId/submit")
  @RequireGlobalPositions(...FUND_EXECUTION_WRITER_ROLE_KEYS)
  submit(
    @CurrentUser() user: AuthenticatedUser,
    @Param("caseId") caseId: string,
    @Body() input: FundExecutionCaseCommandDto
  ) {
    return this.executions.submitCase(user.id, { caseId, ...input });
  }

  @Post("cases/:caseId/return")
  @ServiceScopedAuth("服务层事务内按退回节点冻结操作人身份校验权限")
  // Only the actor frozen on the returned ApprovalActionLog may execute this
  // command; FundExecutionService verifies that identity transactionally.
  returnCase(
    @CurrentUser() user: AuthenticatedUser,
    @Param("caseId") caseId: string,
    @Body() input: ReturnFundExecutionCaseDto
  ) {
    return this.executions.returnCase(user.id, { caseId, ...input });
  }

  @Post("cases/:caseId/withdraw")
  @ServiceScopedAuth("服务层事务内校验资金执行案件原提交发起人身份及首位审批同意前撤回条件")
  withdrawCase(
    @CurrentUser() user: AuthenticatedUser,
    @Param("caseId") caseId: string,
    @Body() input: WithdrawFundExecutionCaseDto
  ) {
    return this.executions.withdrawCase(user.id, { caseId, ...input });
  }

  @Post("cases/:caseId/confirm")
  @RequireGlobalPositions("finance_director")
  confirm(
    @CurrentUser() user: AuthenticatedUser,
    @Param("caseId") caseId: string,
    @Body() input: FundExecutionCaseCommandDto
  ) {
    return this.executions.confirmCase(user.id, { caseId, ...input });
  }

  @Post("cases/:caseId/approval-actions")
  @ServiceScopedAuth("服务层按当前冻结审批节点与有效审批委托校验并记录审批身份")
  // The service resolves direct or delegated identity against the current
  // frozen approval node and records both actor and represented user.
  review(
    @CurrentUser() user: AuthenticatedUser,
    @Param("caseId") caseId: string,
    @Body() input: ReviewFundExecutionApprovalDto
  ) {
    return this.executions.reviewApproval(user.id, { caseId, ...input });
  }

  @Post("cases/:caseId/draft-deletion")
  @RequireGlobalPositions(...FUND_EXECUTION_WRITER_ROLE_KEYS)
  deleteDraft(
    @CurrentUser() user: AuthenticatedUser,
    @Param("caseId") caseId: string,
    @Body() input: DeleteFundExecutionDraftDto
  ) {
    return this.executions.deleteDraft(user.id, caseId, input.expectedRevision);
  }

  @Post("reversals")
  @RequireGlobalPositions(...FUND_EXECUTION_WRITER_ROLE_KEYS)
  reverse(
    @CurrentUser() user: AuthenticatedUser,
    @Body() input: CreateFundExecutionReversalCaseDto
  ) {
    return this.executions.createReversalCase(user.id, input);
  }
}
