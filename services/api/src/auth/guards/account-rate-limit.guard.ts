import { type CanActivate, type ExecutionContext, Injectable } from "@nestjs/common";
import { accountClientAddress, AuthRateLimitService, type AccountHttpRequest } from "../auth-rate-limit.service";

function normalizeRoutePath(req: AccountHttpRequest): string {
  const raw = req.route?.path ?? req.path ?? "";
  return raw.toLowerCase().replace(/\/+$/u, "") || "/";
}

function extractUserKey(req: AccountHttpRequest): string {
  return typeof req.user?.id === "string" && req.user.id.trim()
    ? req.user.id.trim().slice(0, 64)
    : "anonymous";
}

function extractPhoneKey(req: AccountHttpRequest): string {
  return typeof req.body?.phone === "string" ? req.body.phone.slice(0, 20) : "invalid";
}

@Injectable()
export class AccountRateLimitGuard implements CanActivate {
  constructor(private readonly limits: AuthRateLimitService) {}

  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<AccountHttpRequest>();
    const method = (req.method ?? "").toUpperCase();
    const path = normalizeRoutePath(req);
    const clientIp = accountClientAddress(req);

    if (method === "PATCH") {
      if (path !== "/auth/profile") return true;
      await this.limits.take([
        { scope: "account-ip", value: clientIp, seconds: 900, max: 300 },
        { scope: "profile-password-user", value: extractUserKey(req), seconds: 900, max: 15 }
      ], req);
      return true;
    }

    if (method !== "POST") return true;

    switch (path) {
      case "/auth/login":
        await this.limits.take([
          { scope: "account-ip", value: clientIp, seconds: 900, max: 300 },
          { scope: "login-phone", value: extractPhoneKey(req), seconds: 900, max: 30 }
        ], req);
        return true;

      case "/employee-onboarding/login":
        await this.limits.take([
          { scope: "account-ip", value: clientIp, seconds: 900, max: 300 },
          { scope: "onboarding-login-phone", value: extractPhoneKey(req), seconds: 900, max: 30 }
        ], req);
        return true;

      case "/account-security/reset-with-sms":
        await this.limits.take([
          { scope: "account-ip", value: clientIp, seconds: 900, max: 300 },
          { scope: "sms-reset-phone", value: extractPhoneKey(req), seconds: 900, max: 15 }
        ], req);
        return true;

      case "/account-security/recover":
        await this.limits.take([
          { scope: "account-ip", value: clientIp, seconds: 900, max: 300 },
          { scope: "recovery-code-phone", value: extractPhoneKey(req), seconds: 900, max: 10 }
        ], req);
        return true;

      case "/employee-onboarding/register":
        await this.limits.take([
          { scope: "registration-phone", value: extractPhoneKey(req), seconds: 900, max: 5 },
          { scope: "registration-ip", value: clientIp, seconds: 900, max: 15 }
        ], req);
        return true;

      // 2FA 路由绝不在验签前截断 challengeToken 作桶键（前 64 字符仅含用户 UUID 不含 nonce/签名）；
      // Guard 层仅做 IP 限流，按已验签 (sub, nonce) 的严格限流由 AuthService 在 HMAC 验签成功后执行。
      case "/auth/login/verify-2fa":
        await this.limits.take([
          { scope: "login-2fa-verify-ip", value: clientIp, seconds: 900, max: 60 }
        ], req);
        return true;

      case "/auth/login/resend-2fa":
        await this.limits.take([
          { scope: "login-2fa-resend-ip", value: clientIp, seconds: 900, max: 30 }
        ], req);
        return true;

      case "/auth/verify-password":
        await this.limits.take([
          { scope: "account-ip", value: clientIp, seconds: 900, max: 300 },
          { scope: "unlock-password-user", value: extractUserKey(req), seconds: 900, max: 10 }
        ], req);
        return true;

      case "/auth/change-password":
        await this.limits.take([
          { scope: "account-ip", value: clientIp, seconds: 900, max: 300 },
          { scope: "change-password-user", value: extractUserKey(req), seconds: 900, max: 10 }
        ], req);
        return true;

      case "/account-security/recovery-code":
        await this.limits.take([
          { scope: "account-ip", value: clientIp, seconds: 900, max: 300 },
          { scope: "recovery-code-gen-user", value: extractUserKey(req), seconds: 900, max: 10 }
        ], req);
        return true;

      case "/account-security/phone-change-sms": {
        const userKey = extractUserKey(req);
        await this.limits.take([
          { scope: "account-ip", value: clientIp, seconds: 900, max: 300 },
          { scope: "phone-change-sms-guard-user-minute", value: userKey, seconds: 60, max: 1 },
          { scope: "phone-change-sms-guard-user-hour", value: userKey, seconds: 3600, max: 5 },
          { scope: "phone-change-sms-guard-user-day", value: userKey, seconds: 86400, max: 10 }
        ], req);
        return true;
      }

      case "/employee-onboarding/mine":
      case "/employee-onboarding/mine/password":
        await this.limits.take([
          { scope: "onboarding-mine-ip", value: clientIp, seconds: 900, max: 60 }
        ], req);
        return true;

      default:
        if (
          path === "/account-security/users/:id/phone-change-sms" ||
          /^\/account-security\/users\/[^/]+\/phone-change-sms$/u.test(path)
        ) {
          const userKey = extractUserKey(req);
          await this.limits.take([
            { scope: "account-ip", value: clientIp, seconds: 900, max: 300 },
            { scope: "admin-phone-change-sms-guard-user-minute", value: userKey, seconds: 60, max: 1 },
            { scope: "admin-phone-change-sms-guard-user-hour", value: userKey, seconds: 3600, max: 5 },
            { scope: "admin-phone-change-sms-guard-user-day", value: userKey, seconds: 86400, max: 10 }
          ], req);
        }
        return true;
    }
  }
}
