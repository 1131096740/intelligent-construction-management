import {
  Body,
  Controller,
  Delete,
  Get,
  Optional,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  Res,
  UnauthorizedException
} from "@nestjs/common";
import { AllowPasswordChange } from "./decorators/allow-password-change.decorator";
import { Public } from "./decorators/public.decorator";
import { ServiceScopedAuth } from "./decorators/service-scoped-auth.decorator";
import type { AuthenticatedRequest, AuthTokens } from "./auth.types";
import {
  appendSetCookie,
  type CookieAwareResponse,
  formatHttpOnlyCookie,
  isRefreshCookieOnlyMode,
  isSecureCookieRequest,
  readCookie,
  RECOVERY_ESCAPE_COOKIE_NAME,
  REFRESH_TOKEN_COOKIE_NAME,
  TRUSTED_DEVICE_COOKIE_NAME,
  TRUSTED_DEVICE_TTL_SECONDS
} from "./auth-cookies";
import { accountClientAddress, type AccountHttpRequest } from "./auth-rate-limit.service";
import { AuthService } from "./auth.service";
import { ChangePasswordDto } from "./dto/change-password.dto";
import { LoginDto } from "./dto/login.dto";
import { LogoutDto } from "./dto/logout.dto";
import { RefreshTokenDto } from "./dto/refresh-token.dto";
import { RevokeOtherSessionsDto } from "./dto/revoke-other-sessions.dto";
import { UpdateMyProfileDto } from "./dto/update-my-profile.dto";
import { VerifyPasswordDto } from "./dto/verify-password.dto";
import { ResendTwoFactorLoginDto, VerifyTwoFactorLoginDto } from "./dto/verify-two-factor.dto";
import { JwtTokenService } from "./jwt-token.service";

@Controller("auth")
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    @Optional() private readonly tokens?: JwtTokenService
  ) {}

  @Public()
  @Post("login")
  async login(
    @Body() body: LoginDto,
    @Req() request?: AuthenticatedRequest,
    @Res({ passthrough: true }) response?: CookieAwareResponse
  ) {
    const trustedDeviceToken = readCookie(request, TRUSTED_DEVICE_COOKIE_NAME);
    const cookieEscapeToken = readCookie(request, RECOVERY_ESCAPE_COOKIE_NAME);
    const emergencyEscapeToken = body.emergencyEscapeToken?.trim() || cookieEscapeToken;
    let result;
    try {
      result = await this.auth.loginWithSecurity(body, {
        trustedDeviceToken,
        emergencyEscapeToken,
        clientIp: request ? accountClientAddress(request as AccountHttpRequest) : undefined
      });
    } catch (error) {
      if (cookieEscapeToken) {
        this.clearCookie(request, response, RECOVERY_ESCAPE_COOKIE_NAME);
      }
      throw error;
    }
    if (result.requiresTwoFactor) {
      return result;
    }
    this.setRefreshCookie(request, response, result.tokens.refreshToken);
    if (cookieEscapeToken || emergencyEscapeToken) {
      this.clearCookie(request, response, RECOVERY_ESCAPE_COOKIE_NAME);
    }
    return this.shapeAuthTokensResponse(result);
  }

  @Public()
  @Post("login/verify-2fa")
  async verifyTwoFactor(
    @Body() body: VerifyTwoFactorLoginDto,
    @Req() request?: AuthenticatedRequest,
    @Res({ passthrough: true }) response?: CookieAwareResponse
  ) {
    const result = await this.auth.verifyTwoFactorLogin(body);
    this.setRefreshCookie(request, response, result.tokens.refreshToken);
    if (result.trustedDeviceToken) {
      appendSetCookie(
        response,
        formatHttpOnlyCookie(TRUSTED_DEVICE_COOKIE_NAME, result.trustedDeviceToken, {
          maxAgeSeconds: TRUSTED_DEVICE_TTL_SECONDS,
          secure: isSecureCookieRequest(request)
        })
      );
    }
    return this.shapeAuthTokensResponse({
      user: result.user,
      tokens: result.tokens
    });
  }

  @Public()
  @Post("login/resend-2fa")
  resendTwoFactor(
    @Body() body: ResendTwoFactorLoginDto,
    @Req() request?: AuthenticatedRequest
  ) {
    return this.auth.resendTwoFactorLogin(
      body,
      request ? accountClientAddress(request as AccountHttpRequest) : undefined
    );
  }

  @Public()
  @Post("refresh")
  async refresh(
    @Body() body: RefreshTokenDto,
    @Req() request?: AuthenticatedRequest,
    @Res({ passthrough: true }) response?: CookieAwareResponse
  ) {
    const cookieToken = readCookie(request, REFRESH_TOKEN_COOKIE_NAME);
    const result = await this.auth.refresh(body, cookieToken);
    this.setRefreshCookie(request, response, result.tokens.refreshToken);
    return this.shapeAuthTokensResponse(result);
  }

  @Public()
  @Post("logout")
  async logout(
    @Body() body: LogoutDto,
    @Req() request?: AuthenticatedRequest,
    @Res({ passthrough: true }) response?: CookieAwareResponse
  ) {
    const cookieToken = readCookie(request, REFRESH_TOKEN_COOKIE_NAME);
    const trustedDeviceToken = readCookie(request, TRUSTED_DEVICE_COOKIE_NAME);
    const result = await this.auth.logout(body, cookieToken, trustedDeviceToken);
    this.clearRefreshCookie(request, response);
    this.clearCookie(request, response, TRUSTED_DEVICE_COOKIE_NAME);
    return result;
  }

  @ServiceScopedAuth("当前登录用户会话与密码自服务")
  @Get("sessions")
  listSessions(@Req() request: AuthenticatedRequest) {
    if (!request.user) {
      throw new UnauthorizedException("未获取到登录用户，请重新登录");
    }
    const cookieToken = readCookie(request, REFRESH_TOKEN_COOKIE_NAME);
    return this.auth.listActiveSessions(request.user, cookieToken);
  }

  @ServiceScopedAuth("当前登录用户会话与密码自服务")
  @Delete("sessions/:sessionId")
  async revokeSession(
    @Req() request: AuthenticatedRequest,
    @Param("sessionId", ParseUUIDPipe) sessionId: string,
    @Res({ passthrough: true }) response?: CookieAwareResponse
  ) {
    if (!request.user) {
      throw new UnauthorizedException("未获取到登录用户，请重新登录");
    }
    const cookieToken = readCookie(request, REFRESH_TOKEN_COOKIE_NAME);
    const trustedDeviceToken = readCookie(request, TRUSTED_DEVICE_COOKIE_NAME);
    const result = await this.auth.revokeSession(
      request.user,
      sessionId,
      cookieToken,
      trustedDeviceToken
    );
    if (result.revokedCurrent) {
      this.clearRefreshCookie(request, response);
      this.clearCookie(request, response, TRUSTED_DEVICE_COOKIE_NAME);
    }
    return result;
  }

  @ServiceScopedAuth("当前登录用户会话与密码自服务")
  @Post("sessions/revoke-others")
  revokeOtherSessions(
    @Req() request: AuthenticatedRequest,
    @Body() body: RevokeOtherSessionsDto = {}
  ) {
    if (!request.user) {
      throw new UnauthorizedException("未获取到登录用户，请重新登录");
    }
    const cookieToken = readCookie(request, REFRESH_TOKEN_COOKIE_NAME);
    const trustedDeviceToken = readCookie(request, TRUSTED_DEVICE_COOKIE_NAME);
    return this.auth.revokeOtherSessions(request.user, {
      bodyRefreshToken: body?.refreshToken,
      cookieRefreshToken: cookieToken,
      trustedDeviceToken
    });
  }

  @ServiceScopedAuth("当前登录用户会话与密码自服务")
  @Post("verify-password")
  verifyPassword(
    @Req() request: AuthenticatedRequest,
    @Body() body: VerifyPasswordDto
  ) {
    if (!request.user) {
      throw new UnauthorizedException("未获取到登录用户，请重新登录");
    }
    return this.auth.verifyScreenUnlockPassword(request.user, body.password);
  }

  @AllowPasswordChange()
  @ServiceScopedAuth("当前登录用户会话与密码自服务")
  @Post("change-password")
  async changePassword(
    @Req() request: AuthenticatedRequest,
    @Body() body: ChangePasswordDto,
    @Res({ passthrough: true }) response?: CookieAwareResponse
  ) {
    if (!request.user) {
      throw new UnauthorizedException("未获取到登录用户，请重新登录");
    }

    const result = await this.auth.changePassword(request.user, body);
    this.setRefreshCookie(request, response, result.tokens.refreshToken);
    return this.shapeAuthTokensResponse(result);
  }

  @ServiceScopedAuth("当前登录用户个人资料自服务")
  @Patch("profile")
  async updateMyProfile(
    @Req() request: AuthenticatedRequest,
    @Body() body: UpdateMyProfileDto,
    @Res({ passthrough: true }) response?: CookieAwareResponse
  ) {
    if (!request.user) {
      throw new UnauthorizedException("未获取到登录用户，请重新登录");
    }

    const result = await this.auth.updateMyProfile(request.user, body);
    this.setRefreshCookie(request, response, result.tokens.refreshToken);
    return this.shapeAuthTokensResponse(result);
  }

  private setRefreshCookie(
    request: AuthenticatedRequest | undefined,
    response: CookieAwareResponse | undefined,
    refreshToken: string
  ) {
    appendSetCookie(
      response,
      formatHttpOnlyCookie(REFRESH_TOKEN_COOKIE_NAME, refreshToken, {
        maxAgeSeconds: this.tokens?.refreshTokenTtlSeconds() ?? Number(process.env.JWT_REFRESH_TTL_SECONDS ?? 7 * 24 * 60 * 60),
        secure: isSecureCookieRequest(request)
      })
    );
  }

  private clearRefreshCookie(
    request: AuthenticatedRequest | undefined,
    response: CookieAwareResponse | undefined
  ) {
    this.clearCookie(request, response, REFRESH_TOKEN_COOKIE_NAME);
  }

  private clearCookie(
    request: AuthenticatedRequest | undefined,
    response: CookieAwareResponse | undefined,
    name: string
  ) {
    appendSetCookie(
      response,
      formatHttpOnlyCookie(name, "", {
        maxAgeSeconds: 0,
        secure: isSecureCookieRequest(request)
      })
    );
  }

  private shapeAuthTokensResponse<T extends { tokens: AuthTokens }>(payload: T): T & {
    refreshCookieOnly?: true;
  } {
    if (isRefreshCookieOnlyMode()) {
      return {
        ...payload,
        tokens: {
          accessToken: payload.tokens.accessToken,
          refreshToken: "",
          expiresIn: payload.tokens.expiresIn
        },
        refreshCookieOnly: true
      };
    }
    return payload;
  }
}
