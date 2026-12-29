import { MODULE_METADATA } from "@nestjs/common/constants";
import { APP_GUARD } from "@nestjs/core";
import { AuthModule } from "../auth/auth.module";
import { AccountRateLimitGuard } from "../auth/guards/account-rate-limit.guard";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { PermissionGuard } from "../auth/guards/permission.guard";
import { OperationalWriteFreezeGuard } from "./operational-write-freeze.guard";

describe("operational write freeze global wiring", () => {
  it("authenticates first, then freezes current writes before rate limit and permission reads", () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AuthModule
    ) as Array<{ provide?: unknown; useClass?: unknown }>;
    const guards = providers
      .filter((provider) => provider.provide === APP_GUARD)
      .map((provider) => provider.useClass);

    expect(guards).toEqual([
      JwtAuthGuard,
      OperationalWriteFreezeGuard,
      AccountRateLimitGuard,
      PermissionGuard
    ]);
  });
});
