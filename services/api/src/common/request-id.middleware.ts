import { Injectable, NestMiddleware } from "@nestjs/common";
import {
  extractClientIp,
  normalizeUserAgent,
  REQUEST_ID_HEADER,
  REQUEST_ID_RESPONSE_HEADER,
  resolveRequestId,
  runWithRequestContext,
  type RequestWithId
} from "./request-id";

interface ResponseWithHeader {
  setHeader?(name: string, value: string): unknown;
}

@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  use(req: RequestWithId, res: ResponseWithHeader, next: () => void) {
    const incoming = req.headers?.[REQUEST_ID_HEADER];
    const requestId = resolveRequestId(incoming);
    const ipAddress = extractClientIp(req);
    const userAgent = normalizeUserAgent(req.headers?.["user-agent"]);
    req.requestId = requestId;
    req.clientIp = ipAddress;
    req.clientUserAgent = userAgent;
    res.setHeader?.(REQUEST_ID_RESPONSE_HEADER, requestId);
    runWithRequestContext(
      {
        requestId,
        ...(ipAddress ? { ipAddress } : {}),
        ...(userAgent ? { userAgent } : {})
      },
      () => next()
    );
  }
}
