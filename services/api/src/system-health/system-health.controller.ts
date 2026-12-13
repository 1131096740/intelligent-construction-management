import { Controller, Get } from "@nestjs/common";
import { RequireGlobalPositions } from "../auth/decorators/require-positions.decorator";
import { SystemHealthService } from "./system-health.service";

@Controller("system-health")
export class SystemHealthController {
  constructor(private readonly health: SystemHealthService) {}

  @Get("overview")
  @RequireGlobalPositions("chairman", "general_manager", "super_admin")
  overview() {
    return this.health.getOverview();
  }
}
