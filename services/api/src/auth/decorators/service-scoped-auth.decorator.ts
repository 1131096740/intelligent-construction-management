import { SetMetadata } from "@nestjs/common";

export const SERVICE_SCOPED_AUTH_KEY = "serviceScopedAuth";

export const ServiceScopedAuth = (reason?: string) =>
  SetMetadata(SERVICE_SCOPED_AUTH_KEY, reason?.trim() || true);
