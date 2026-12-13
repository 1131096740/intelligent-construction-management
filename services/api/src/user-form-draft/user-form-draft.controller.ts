import {
  Body,
  Controller,
  Delete,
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
  CreateUserFormDraftDto,
  ListUserFormDraftsQueryDto,
  UpdateUserFormDraftDto
} from "./dto/user-form-draft.dto";
import { UserFormDraftService } from "./user-form-draft.service";

@Controller("user-form-drafts")
@ServiceScopedAuth("服务层按当前登录用户隔离本人表单草稿")
export class UserFormDraftController {
  constructor(private readonly drafts: UserFormDraftService) {}

  @Get()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListUserFormDraftsQueryDto
  ) {
    return this.drafts.list(user.id, query);
  }

  @Get(":id")
  getById(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string
  ) {
    return this.drafts.getById(user.id, id);
  }

  @Post()
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateUserFormDraftDto
  ) {
    return this.drafts.create(user.id, dto);
  }

  @Patch(":id")
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string,
    @Body() dto: UpdateUserFormDraftDto
  ) {
    return this.drafts.update(user.id, id, dto);
  }

  @Delete(":id")
  remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string
  ) {
    return this.drafts.remove(user.id, id);
  }
}
