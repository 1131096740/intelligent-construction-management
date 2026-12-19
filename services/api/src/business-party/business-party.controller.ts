import {
  Body,
  BadRequestException,
  Controller,
  Get,
  Param,
  Post,
  Query
} from "@nestjs/common";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireProjectRole } from "../auth/decorators/require-project-role.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import { BusinessPartyService } from "./business-party.service";
import {
  BusinessPartyCreateIntentDto,
  UpdateBusinessPartyDto,
  UpdateBusinessPartyStatusDto
} from "./dto/business-party.dto";

@Controller()
export class BusinessPartyController {
  constructor(private readonly businessParties: BusinessPartyService) {}

  @ServiceScopedAuth("服务层按当前登录用户业务读取范围及银行信息可见权限返回合作单位列表")
  @Get("business-parties")
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query("query") query?: string,
    @Query("category") category?: string
  ) {
    return this.businessParties.list(query, category, user.id);
  }

  @Get("business-parties/create-capability")
  @ServiceScopedAuth("能力探针：按当前登录人权限返回合作单位新建能力，无建档权返回空能力")
  createCapability(@CurrentUser() user: AuthenticatedUser) {
    return this.businessParties.getCreateCapability(user.id);
  }

  @Get("business-parties/creation-result")
  @RequireProjectRole("business_party.create")
  creationResult(
    @Query("idempotencyKey") idempotencyKey: string,
    @Query("fingerprint") fingerprint: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.businessParties.getCreationResult(user.id, idempotencyKey, fingerprint);
  }

  @ServiceScopedAuth("服务层按当前登录用户业务读取范围及银行信息可见权限返回合作单位详情")
  @Get("business-parties/:partyId")
  get(
    @Param("partyId") partyId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.businessParties.get(partyId, user.id);
  }

  @Post("business-parties")
  @RequireProjectRole("business_party.create")
  create(
    @Body() body: BusinessPartyCreateIntentDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    if (!body || typeof body !== "object" || !("values" in body)) {
      throw new BadRequestException("合作单位创建必须携带受控创建意图");
    }
    return this.businessParties.createPartyWithIntent(user.id, body);
  }

  @Get("business-parties/:partyId/maintenance-capability")
  @RequireProjectRole("business_party.create")
  maintenanceCapability(@Param("partyId") partyId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.businessParties.getMaintenanceCapability(partyId, user.id);
  }

  @Post("business-parties/:partyId/status")
  @RequireProjectRole("business_party.create")
  updateStatus(
    @Param("partyId") partyId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UpdateBusinessPartyStatusDto
  ) {
    return this.businessParties.updateStatus(partyId, user.id, body);
  }

  @Post("business-parties/:partyId/versions")
  @RequireProjectRole("business_party.create")
  createVersion(
    @Param("partyId") partyId: string,
    @Body() body: UpdateBusinessPartyDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.businessParties.createVersion(partyId, user.id, body);
  }
}
