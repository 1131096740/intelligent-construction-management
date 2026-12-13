import { Body, Controller, Get, Param, Post, Req, Res } from "@nestjs/common";
import { CurrentUser } from "./decorators/current-user.decorator";
import { RequireGlobalPositions } from "./decorators/require-positions.decorator";
import { Public } from "./decorators/public.decorator";
import { ServiceScopedAuth } from "./decorators/service-scoped-auth.decorator";
import type { AuthenticatedUser } from "./auth.types";
import {
  appendSetCookie,
  type CookieAwareRequest,
  type CookieAwareResponse,
  formatHttpOnlyCookie,
  isSecureCookieRequest,
  RECOVERY_ESCAPE_COOKIE_NAME,
  RECOVERY_ESCAPE_TTL_SECONDS
} from "./auth-cookies";
import { AccountSecurityService } from "./account-security.service";
import { AdminChangePhoneDto, AdminResetPasswordDto, ConfirmAccountPasswordDto, RecoveryCodeResetDto, SendSmsDto, SmsPasswordResetDto, SmsPhoneDto } from "./dto/account-security.dto";
import { accountClientAddress, type AccountHttpRequest } from "./auth-rate-limit.service";

@Controller("account-security")
export class AccountSecurityController {
  constructor(private readonly security: AccountSecurityService) {}
  @Public()
  @Get("options")
  options() { return this.security.options(); }
  @Public()
  @Post("sms")
  sendSms(@Body() input: SendSmsDto, @Req() request: AccountHttpRequest) { return this.security.sendSms(input, accountClientAddress(request)); }
  @ServiceScopedAuth("当前登录用户本人换绑手机短信验证")
  @Post("phone-change-sms")
  phoneChangeSms(@Body() input: SmsPhoneDto, @CurrentUser() actor: AuthenticatedUser, @Req() request: AccountHttpRequest) {
    return this.security.sendPhoneChange(input.phone, actor.id, accountClientAddress(request));
  }
  @Post("users/:id/phone-change-sms")
  @RequireGlobalPositions("chairman", "comprehensive_director")
  adminPhoneChangeSms(@Param("id") id: string, @Body() input: SmsPhoneDto,
    @CurrentUser() actor: AuthenticatedUser, @Req() request: AccountHttpRequest) {
    return this.security.sendAdminPhoneChange(id, actor.id, input.phone, accountClientAddress(request));
  }
  @Post("users/:id/change-phone")
  @RequireGlobalPositions("chairman", "comprehensive_director")
  changeUserPhone(@Param("id") id: string, @Body() input: AdminChangePhoneDto, @CurrentUser() actor: AuthenticatedUser) {
    return this.security.changeUserPhone(id, actor.id, input);
  }
  @Public()
  @Post("reset-with-sms")
  resetWithSms(@Body() input: SmsPasswordResetDto) { return this.security.resetWithSms(input); }
  @Post("users/:id/reset-password")
  @RequireGlobalPositions("chairman", "comprehensive_director")
  resetUser(@Param("id") id: string, @CurrentUser() actor: AuthenticatedUser, @Body() input: AdminResetPasswordDto) {
    return this.security.resetUser(id, actor.id, input);
  }
  @Post("applications/:id/reset-password")
  @RequireGlobalPositions("chairman", "comprehensive_director")
  resetApplication(@Param("id") id: string, @CurrentUser() actor: AuthenticatedUser, @Body() input: AdminResetPasswordDto) {
    return this.security.resetApplication(id, actor.id, input);
  }
  @Post("recovery-code")
  @RequireGlobalPositions("chairman")
  createRecoveryCode(@CurrentUser() actor: AuthenticatedUser, @Body() input: ConfirmAccountPasswordDto) {
    return this.security.createRecoveryCode(actor.id, input.confirmationPassword);
  }
  @Public()
  @Post("recover")
  async recover(
    @Body() input: RecoveryCodeResetDto,
    @Req() request?: CookieAwareRequest,
    @Res({ passthrough: true }) response?: CookieAwareResponse
  ) {
    const result = await this.security.recover(input);
    if (result.emergencyEscapeToken) {
      appendSetCookie(
        response,
        formatHttpOnlyCookie(RECOVERY_ESCAPE_COOKIE_NAME, result.emergencyEscapeToken, {
          maxAgeSeconds: RECOVERY_ESCAPE_TTL_SECONDS,
          secure: isSecureCookieRequest(request)
        })
      );
    }
    return result;
  }
}
