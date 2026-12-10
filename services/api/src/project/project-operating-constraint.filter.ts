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

    if (!requestId) {
      super.catch(mappedException, host);
      return;
    }

    const status =
      mappedException instanceof HttpException
        ? mappedException.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    if (status < HttpStatus.INTERNAL_SERVER_ERROR) {
      super.catch(mappedException, host);
      return;
    }

    const response = http.getResponse<{ setHeader?: (name: string, value: string) => unknown }>();
    response?.setHeader?.(REQUEST_ID_RESPONSE_HEADER, requestId);

    this.filterLogger.error({
      event: "http_server_error",
      requestId,
      method: request?.method,
      path: (request?.originalUrl ?? request?.url ?? "").split("?", 1)[0],
      statusCode: status,
      errorName: mappedException instanceof Error ? mappedException.name : typeof mappedException
    });

    const httpAdapter = this.applicationRef ?? this.adapterHost?.httpAdapter;
    if (!httpAdapter) {
      super.catch(mappedException, host);
      return;
    }

    const body = this.buildServerErrorPayload(mappedException, status, requestId);
    httpAdapter.reply(response, body, status);
  }

  private buildServerErrorPayload(
    exception: unknown,
    status: number,
    requestId: string
  ): Record<string, unknown> {
    if (exception instanceof HttpException) {
      const raw = exception.getResponse();
      if (typeof raw === "string") {
        return { statusCode: status, message: raw, requestId };
      }
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        return {
          statusCode: status,
          ...(raw as Record<string, unknown>),
          requestId
        };
      }
    }
    return {
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      message: "Internal server error",
      requestId
    };
  }
}
