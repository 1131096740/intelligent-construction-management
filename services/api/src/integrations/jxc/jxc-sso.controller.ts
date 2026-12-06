import { Controller, Header, Post } from "@nestjs/common";
import { JXC_INTEGRATION_ALLOWED_ROLE_KEYS } from "@jiangkong/shared-domain";
import type { AuthenticatedUser } from "../../auth/auth.types";
import { CurrentUser } from "../../auth/decorators/current-user.decorator";
import { RequirePositions } from "../../auth/decorators/require-positions.decorator";
import { JxcSsoService } from "./jxc-sso.service";

@Controller("integrations/jxc")
export class JxcSsoController {
  constructor(private readonly jxcSso: JxcSsoService) {}

  @Post("sso-ticket")
  @Header("Cache-Control", "no-store")
  @RequirePositions(...JXC_INTEGRATION_ALLOWED_ROLE_KEYS)
  issueTicket(@CurrentUser() user: AuthenticatedUser) {
    return this.jxcSso.issueTicket(user);
  }
}
