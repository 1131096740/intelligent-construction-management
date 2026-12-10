import {
  Controller,
  Get,
  Query,
  Req,
  Res
} from "@nestjs/common";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequirePositions } from "../auth/decorators/require-positions.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import {
  createRequestAbortSignal,
  XLSX_MIME,
  type AbortableHttpRequest,
  type AbortableHttpResponse
} from "../core-flow/ledger-excel";
import { FundFlowService } from "./fund-flow.service";

export const FUND_FLOW_READ_POSITION_KEYS = [
  "finance_staff",
  "finance_accountant",
  "finance_director",
  "comprehensive_director",
  "general_manager",
  "deputy_general_manager",
  "chairman",
  "project_manager"
] as const;

@Controller("fund-flows")
@RequirePositions(...FUND_FLOW_READ_POSITION_KEYS)
export class FundFlowController {
  constructor(private readonly fundFlow: FundFlowService) {}

  @Get()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: Record<string, unknown>
  ) {
    const projectId =
      typeof query.projectId === "string" && query.projectId.trim()
        ? query.projectId.trim()
        : null;
    return this.fundFlow.list(projectId, user.id, query);
  }

  @Get("export")
  async export(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) response: AbortableHttpResponse & {
      set: (headers: Record<string, string>) => void;
    },
    @Req() request?: AbortableHttpRequest
  ) {
    const projectId =
      typeof query.projectId === "string" && query.projectId.trim()
        ? query.projectId.trim()
        : null;
    const { signal, abort, dispose } = createRequestAbortSignal(request, response);
    try {
      const result = await this.fundFlow.exportStream(projectId, user.id, query, { signal });
      void result.done.finally(dispose).catch(() => undefined);
      response.set({
        "Content-Type": XLSX_MIME,
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(result.fileName)}`
      });
      return result.file;
    } catch (error) {
      abort();
      dispose();
      throw error;
    }
  }
}
