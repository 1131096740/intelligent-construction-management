import { type CanActivate, type ExecutionContext, Injectable } from "@nestjs/common";
import { accountClientAddress, AuthRateLimitService, type AccountHttpRequest } from "../auth-rate-limit.service";

@Injectable()
export class AccountRateLimitGuard implements CanActivate {
  constructor(private readonly limits: AuthRateLimitService) {}
  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<AccountHttpRequest>();
    if (req.method !== "POST") return true;
    const path: string = req.route?.path ?? req.path ?? "";
    if (![
      "/auth/login",
      "/auth/login/verify-2fa",
      "/auth/login/resend-2fa",
      "/employee-onboarding/login",
      "/employee-onboarding/register",
      "/account-security/recover",
      "/account-security/reset-with-sms"
    ].includes(path)) return true;
    const registration = path.endsWith("/register");
    const twoFactor = path.startsWith("/auth/login/");
    const keySource = twoFactor
      ? (typeof req.body?.challengeToken === "string" ? req.body.challengeToken.slice(0, 64) : "invalid")
      : (typeof req.body?.phone === "string" ? req.body.phone.slice(0, 20) : "invalid");
    await this.limits.take([
      { scope: "account-ip", value: accountClientAddress(req), seconds: 900, max: 300 },
      {
        scope: registration ? "registration-phone" : twoFactor ? "login-2fa" : "login-phone",
        value: keySource,
        seconds: 900,
        max: registration ? 5 : twoFactor ? 15 : 30
      }
    ], req);
    return true;
  }
}
