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
import { BusinessPartyService } from "./business-party.service";
import type {
  CreateBusinessPartyDto,
  UpdateBusinessPartyDto
} from "./dto/business-party.dto";

@Controller()
export class BusinessPartyController {
  constructor(private readonly businessParties: BusinessPartyService) {}

  @Get("business-parties")
  list(
    @Query("query") query?: string,
    @Query("category") category?: string
  ) {
    return this.businessParties.list(query, category);
  }

  @Get("business-parties/create-capability")
  @RequireProjectRole("business_party.create")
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

  @Get("business-parties/:partyId")
  get(@Param("partyId") partyId: string) {
    return this.businessParties.get(partyId);
  }

  @Post("business-parties")
  @RequireProjectRole("business_party.create")
  create(
    @Body() body: CreateBusinessPartyDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    if (!body || typeof body !== "object" || !("values" in body)) {
      throw new BadRequestException("合作单位创建必须携带受控创建意图");
    }
    return this.businessParties.createPartyWithIntent(user.id, body as never);
  }

  @Get("business-parties/:partyId/maintenance-capability")
  @RequireProjectRole("business_party.create")
  maintenanceCapability(@Param("partyId") partyId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.businessParties.getMaintenanceCapability(partyId, user.id);
  }

  @Post("business-parties/:partyId/status")
  @RequireProjectRole("business_party.create")
  updateStatus(@Param("partyId") partyId: string, @CurrentUser() user: AuthenticatedUser,
    @Body() body: { isActive: boolean }) {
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
