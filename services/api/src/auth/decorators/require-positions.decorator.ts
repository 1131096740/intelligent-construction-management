import { applyDecorators, SetMetadata } from "@nestjs/common";
import type { RoleKey } from "@jiangkong/shared-domain";

export const REQUIRED_POSITIONS_KEY = "requiredPositions";
export const POSITION_SCOPE_KEY = "requiredPositionScope";

export type PositionScope = "global" | "scoped" | "service_filtered_scoped";

export const RequireGlobalPositions = (...positions: RoleKey[]) =>
  applyDecorators(
    SetMetadata(REQUIRED_POSITIONS_KEY, positions),
    SetMetadata(POSITION_SCOPE_KEY, "global" satisfies PositionScope)
  );

export const RequireScopedPositions = (...positions: RoleKey[]) =>
  applyDecorators(
    SetMetadata(REQUIRED_POSITIONS_KEY, positions),
    SetMetadata(POSITION_SCOPE_KEY, "scoped" satisfies PositionScope)
  );
