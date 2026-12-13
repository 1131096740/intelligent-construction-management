import { Controller, Header, Post } from "@nestjs/common";
import { JXC_INTEGRATION_ALLOWED_ROLE_KEYS } from "@jiangkong/shared-domain";
import type { AuthenticatedUser } from "../../auth/auth.types";
import { CurrentUser } from "../../auth/decorators/current-user.decorator";
import { RequireScopedPositions } from "../../auth/decorators/require-positions.decorator";
import { ServiceScopedAuth } from "../../auth/decorators/service-scoped-auth.decorator";
import { JxcSsoService } from "./jxc-sso.service";

@Controller("integrations/jxc")
export class JxcSsoController {
  constructor(private readonly jxcSso: JxcSsoService) {}

  @Post("sso-ticket")
  @Header("Cache-Control", "no-store")
  @RequireScopedPositions(...JXC_INTEGRATION_ALLOWED_ROLE_KEYS)
  @ServiceScopedAuth("服务层按登录人全局与项目任职岗位聚合签发JXC单点登录票据")
  issueTicket(@CurrentUser() user: AuthenticatedUser) {
    return this.jxcSso.issueTicket(user);
  }
}
