import { SetMetadata } from "@nestjs/common";

export const ALLOW_SUPER_ADMIN_CLEANUP_KEY = "allow_super_admin_cleanup";

export const AllowSuperAdminCleanup = () =>
  SetMetadata(ALLOW_SUPER_ADMIN_CLEANUP_KEY, true);
