import type { INestApplication } from "@nestjs/common";
import type { ExpressAdapter } from "@nestjs/platform-express";
import type { IncomingMessage } from "node:http";
import { RICH_BODY_MAX_LENGTH } from "./contract-html-document.types";

export function configureContractRichBodyJson(app: INestApplication): void {
  // The default 100 KB JSON limit still applies to every other route.
  (app.getHttpAdapter() as ExpressAdapter).useBodyParser("json", false, {
    limit: 4 * RICH_BODY_MAX_LENGTH,
    inflate: false,
    type: (request: IncomingMessage) => request.method === "PUT" &&
      /^\/contract-drafts\/[^/?]+\/rich-body\/?(?:\?|$)/iu.test(request.url ?? "") &&
      /^application\/json(?:\s*;|$)/iu.test(request.headers["content-type"] ?? "")
  });
}
