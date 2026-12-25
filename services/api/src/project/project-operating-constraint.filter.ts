import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  HttpException,
  HttpStatus,
  Logger
} from "@nestjs/common";
import { BaseExceptionFilter, HttpAdapterHost } from "@nestjs/core";
import {
  REQUEST_ID_RESPONSE_HEADER,
  type RequestWithId
} from "../common/request-id";
import {
  projectOperatingConstraintMessage
} from "./project-operating-constraint";

const CHINESE_CHARACTER = /[\u3400-\u9fff]/u;
const GENERIC_SERVER_ERROR_MESSAGE = "系统暂时出错了，请稍后重试或联系管理员";

function fallbackServerErrorMessage(requestId?: string): string {
  return requestId
    ? `${GENERIC_SERVER_ERROR_MESSAGE}（问题编号：${requestId}）`
    : GENERIC_SERVER_ERROR_MESSAGE;
}

@Catch()
export class ProjectOperatingConstraintFilter extends BaseExceptionFilter {
  private readonly filterLogger = new Logger(ProjectOperatingConstraintFilter.name);

  constructor(private readonly adapterHost: HttpAdapterHost) {
    super(adapterHost.httpAdapter);
  }

  override catch(exception: unknown, host: ArgumentsHost) {
    const message = projectOperatingConstraintMessage(exception);
    const mappedException = message ? new BadRequestException(message) : exception;

    if (host.getType() !== "http") {
      super.catch(mappedException, host);
      return;
    }

    const http = host.switchToHttp();
    const request = http.getRequest<RequestWithId | undefined>();
    const requestId = request?.requestId;

    const status =
      mappedException instanceof HttpException
        ? mappedException.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    if (status < HttpStatus.INTERNAL_SERVER_ERROR) {
      super.catch(mappedException, host);
      return;
    }

    const response = http.getResponse<{
      headersSent?: boolean;
      setHeader?: (name: string, value: string) => unknown;
    }>();
    const httpAdapter = this.applicationRef ?? this.adapterHost?.httpAdapter;
    const headersSent = Boolean(
      httpAdapter?.isHeadersSent?.(response) ?? response?.headersSent
    );

    this.filterLogger.error({
      event: "http_server_error",
      ...(requestId ? { requestId } : {}),
      method: request?.method,
      path: (request?.originalUrl ?? request?.url ?? "").split("?", 1)[0],
      statusCode: status,
      headersSent,
      errorName: mappedException instanceof Error ? mappedException.name : typeof mappedException
    });

    if (!httpAdapter) {
      super.catch(mappedException, host);
      return;
    }

    if (headersSent) {
      httpAdapter.end(response);
      return;
    }

    if (requestId) {
      response?.setHeader?.(REQUEST_ID_RESPONSE_HEADER, requestId);
    }

    const body = this.buildServerErrorPayload(mappedException, status, requestId);
    httpAdapter.reply(response, body, status);
  }

  private buildServerErrorPayload(
    exception: unknown,
    status: number,
    requestId?: string
  ): Record<string, unknown> {
    const fallbackMessage = fallbackServerErrorMessage(requestId);
    const requestIdField = requestId ? { requestId } : {};

    if (exception instanceof HttpException) {
      const raw = exception.getResponse();
      if (typeof raw === "string") {
        return {
          statusCode: status,
          message: CHINESE_CHARACTER.test(raw) ? raw : fallbackMessage,
          ...requestIdField
        };
      }
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        const record = raw as Record<string, unknown>;
        const rawMessage = record.message;
        const safeMessage =
          typeof rawMessage === "string" && CHINESE_CHARACTER.test(rawMessage)
            ? rawMessage
            : Array.isArray(rawMessage) &&
                rawMessage.length > 0 &&
                rawMessage.every(
                  (item) => typeof item === "string" && CHINESE_CHARACTER.test(item)
                )
              ? rawMessage
              : fallbackMessage;
        return {
          statusCode: status,
          ...record,
          message: safeMessage,
          ...requestIdField
        };
      }
    }
    return {
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      message: fallbackMessage,
      ...requestIdField
    };
  }
}
