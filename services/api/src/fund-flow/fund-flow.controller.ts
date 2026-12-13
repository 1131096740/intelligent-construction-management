import {
  Controller,
  Get,
  Query,
  Req,
  Res
} from "@nestjs/common";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireScopedPositions } from "../auth/decorators/require-positions.decorator";
import { ServiceScopedAuth } from "../auth/decorators/service-scoped-auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import {
  createRequestAbortSignal,
  XLSX_MIME,
  type AbortableHttpRequest,
  type AbortableHttpResponse
} from "../core-flow/ledger-excel";
import { toUnknownRecord } from "../validation/dto-input-helpers";
import { FundFlowQueryDto } from "./dto/fund-flow-query.dto";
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
@RequireScopedPositions(...FUND_FLOW_READ_POSITION_KEYS)
@ServiceScopedAuth("服务层按登录人全局与分项目授权范围严格过滤资金流水")
export class FundFlowController {
  constructor(private readonly fundFlow: FundFlowService) {}

  @Get()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: FundFlowQueryDto = new FundFlowQueryDto()
  ) {
    const queryRecord = toUnknownRecord(query);
    const projectId =
      typeof queryRecord.projectId === "string" && queryRecord.projectId.trim()
        ? queryRecord.projectId.trim()
        : null;
    return this.fundFlow.list(projectId, user.id, queryRecord);
  }

  @Get("export")
  async export(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: FundFlowQueryDto = new FundFlowQueryDto(),
    @Res({ passthrough: true }) response: AbortableHttpResponse & {
      set: (headers: Record<string, string>) => void;
    },
    @Req() request?: AbortableHttpRequest
  ) {
    const queryRecord = toUnknownRecord(query);
    const projectId =
      typeof queryRecord.projectId === "string" && queryRecord.projectId.trim()
        ? queryRecord.projectId.trim()
        : null;
    const { signal, abort, dispose } = createRequestAbortSignal(request, response);
    try {
      const result = await this.fundFlow.exportStream(projectId, user.id, queryRecord, { signal });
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
