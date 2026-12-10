import { Injectable, NestMiddleware } from "@nestjs/common";
import {
  REQUEST_ID_HEADER,
  REQUEST_ID_RESPONSE_HEADER,
  resolveRequestId,
  runWithRequestId,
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
    req.requestId = requestId;
    res.setHeader?.(REQUEST_ID_RESPONSE_HEADER, requestId);
    runWithRequestId(requestId, () => next());
  }
}
