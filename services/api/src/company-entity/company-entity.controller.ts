import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query
} from "@nestjs/common";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import {
  CompanyEntityManagementQueryDto,
  CreateCompanyEntityDto,
  UpdateCompanyEntityDto,
  UpdateCompanyEntityStatusDto
} from "./dto/company-entity.dto";
import { CompanyEntityService } from "./company-entity.service";

@Controller("company-entities")
@ServiceScopedAuth("服务层通过CompanyEntityAccess校验全局公司主体读写与可选资格")
export class CompanyEntityController {
  constructor(private readonly companyEntities: CompanyEntityService) {}

  @Get()
  listActive(@CurrentUser() user: AuthenticatedUser) {
    return this.companyEntities.listActive(user.id);
  }

  @Get("management")
  listForManagement(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: CompanyEntityManagementQueryDto
  ) {
    return this.companyEntities.listForManagement(user.id, query);
  }

  @Get("management-capability")
  managementCapability(@CurrentUser() user: AuthenticatedUser) {
    return this.companyEntities.managementCapability(user.id);
  }

  @Get(":id/history")
  history(
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.companyEntities.history(id, user.id);
  }

  @Post()
  create(
    @Body() body: CreateCompanyEntityDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.companyEntities.create(user.id, body);
  }

  @Patch(":id")
  update(
    @Param("id") id: string,
    @Body() body: UpdateCompanyEntityDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.companyEntities.update(id, user.id, body);
  }

  @Post(":id/status")
  updateStatus(
    @Param("id") id: string,
    @Body() body: UpdateCompanyEntityStatusDto,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.companyEntities.updateStatus(id, user.id, body);
  }
}
