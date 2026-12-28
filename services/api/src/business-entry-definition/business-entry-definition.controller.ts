import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query
} from "@nestjs/common";
import {
  BUSINESS_ENTRY_OPERATIONS,
  type BusinessEntrySubmissionTarget,
  type BusinessEntryOperation
} from "@jiangkong/shared-domain";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireProjectRole } from "../auth/decorators/require-project-role.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { BusinessEntryDefinitionService } from "./business-entry-definition.service";
import { BusinessEntryDraftRequestDto } from "./dto/business-entry-draft-request.dto";
import {
  BusinessPartyCreateIntentDto,
  BusinessPartySubmissionIntentDto
} from "./dto/business-party-create-intent.dto";

function normalizeTarget(
  target: BusinessEntryDraftRequestDto["target"]
): BusinessEntrySubmissionTarget | undefined {
  if (!target) return undefined;
  return {
    entityType: target.entityType,
    ...(target.entityId !== undefined ? { entityId: target.entityId } : {}),
    ...(target.createTarget !== undefined ? { createTarget: target.createTarget } : {})
  } as BusinessEntrySubmissionTarget;
}

function normalizeQueryTarget(
  entityType: string | undefined,
  entityId: string | undefined,
  createTarget: string | undefined
): BusinessEntrySubmissionTarget | undefined {
  if (entityType === undefined) return undefined;
  return createTarget !== undefined
    ? { entityType, createTarget }
    : { entityType, entityId: entityId ?? "" };
}

@Controller("business-entry-definitions")
export class BusinessEntryDefinitionController {
  constructor(
    private readonly definitions: BusinessEntryDefinitionService
  ) {}

  @Get(":sceneKey")
  @ServiceScopedAuth("服务层按统一业务入口场景、项目与操作类型严格校验授权后返回字段定义")
  getSceneDefinition(
    @Param("sceneKey") sceneKey: string,
    @Query("projectId") projectId: string | undefined,
    @Query("operation") operation: string | undefined,
    @Query("targetEntityType") targetEntityType: string | undefined,
    @Query("targetEntityId") targetEntityId: string | undefined,
    @Query("targetCreateTarget") targetCreateTarget: string | undefined,
    @CurrentUser() user: AuthenticatedUser
  ) {
    if (operation && !BUSINESS_ENTRY_OPERATIONS.includes(operation as BusinessEntryOperation)) {
      throw new BadRequestException("业务字段用途不受支持");
    }
    return this.definitions.getSceneDefinitionForOperation(
      sceneKey,
      projectId,
      user.id,
      (operation as BusinessEntryOperation | undefined) ?? "view",
      normalizeQueryTarget(targetEntityType, targetEntityId, targetCreateTarget) as BusinessEntrySubmissionTarget
    );
  }

  @Post(":sceneKey/validate")
  @ServiceScopedAuth("服务层按统一业务入口场景、项目与目标实体严格校验授权后校验草稿")
  validateDraft(
    @Param("sceneKey") sceneKey: string,
    @Query("projectId") projectId: string | undefined,
    @Body() body: BusinessEntryDraftRequestDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.definitions.validateDraft(sceneKey, projectId, user.id, {
      ...body,
      target: normalizeTarget(body.target)
    });
  }

  @Post("business-party/create/probe")
  @RequireProjectRole("business_party.create")
  issueBusinessPartyDefinitionProbe(
    @Body() body: BusinessPartyCreateIntentDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.definitions.issueBusinessPartyDefinitionProbe(user.id, body);
  }

  @Post("business-party/create/submission-target")
  @RequireProjectRole("business_party.create")
  issueBusinessPartySubmissionTarget(
    @Body() body: BusinessPartySubmissionIntentDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.definitions.issueBusinessPartySubmissionTarget(user.id, body);
  }

  @Post("business-party/create/validate")
  @RequireProjectRole("business_party.create")
  validateBusinessPartyDraft(
    @Body() body: BusinessEntryDraftRequestDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.definitions.validateDraft("business_party", undefined, user.id, {
      ...body,
      target: normalizeTarget(body.target),
      operation: "edit"
    });
  }

  @Post(":sceneKey/freeze")
  @ServiceScopedAuth("服务层按统一业务入口场景、项目与目标实体严格校验授权后冻结提交快照")
  freezeSubmissionSnapshot(
    @Param("sceneKey") sceneKey: string,
    @Query("projectId") projectId: string | undefined,
    @Body() body: BusinessEntryDraftRequestDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.definitions.freezeSubmissionSnapshot(sceneKey, projectId, user.id, {
      ...body,
      target: normalizeTarget(body.target)
    });
  }
}
