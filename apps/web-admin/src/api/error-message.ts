const SAFE_REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{4,64}$/;
const REQUEST_ID_HINT_PATTERN =
  /（排障编号：([A-Za-z0-9._-]{4,64})，可截图发给管理员快速定位）$/;
const EMBEDDED_REQ_ID_PATTERN = /\bREQ-(?=[A-Z0-9-]*\d)[A-Z0-9-]{4,32}\b/g;

const INTERNAL_LEAK_MARKER_PATTERN =
  /(?:按分|整数分|正整数分|修订号|候选引用|幂等键|PostgreSQL|bigint|UUID|selectionRef|expectedRevision|paymentExecutionId|payableRef|internalObjectId|DecisionSeal|ROLE_SUMMARY|coverage_added|add_coverage|reverse_definition|technical_reversal|\battest\b|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/iu;

const TECHNICAL_JARGON_PATTERN =
  /\b(?:Prisma|PrismaClient|TypeError|SyntaxError|ReferenceError|RangeError|EvalError|URIError|Exception|Forbidden|Unauthorized|BadRequest|NotFound|InternalServerError|ECONNREFUSED|ETIMEDOUT|ECONNRESET|SQLSTATE|SELECT|INSERT|UPDATE|DELETE|DROP|TABLE|CONSTRAINT|undefined|null|NaN|stack)\b/i;

const TECHNICAL_ASSIGNMENT_OR_IDENTIFIER_PATTERN =
  /[A-Za-z_][A-Za-z0-9_]*\s*=\s*\S+|\b[a-z]+[A-Z][A-Za-z0-9]*\b|\b[A-Za-z0-9]+_[A-Za-z0-9_]+\b/;

const ALLOWED_BUSINESS_CODE_PATTERN =
  /\b(?!(?:ERR|SQL|HTTP|HTTPS|SYS|API|DB|AUTH|JWT|NET|BAD|NOT|INVALID|INTERNAL)\b)[A-Z]{2,6}(?:-\d{2,8})+(?:-[A-Z0-9]{1,8})*\b/g;
const ALLOWED_VERSION_TAG_PATTERN = /\bV\d{1,3}\b/g;
const ALLOWED_UNIT_WITH_NUMBER_PATTERN = /\b\d+(?:\.\d+)?\s*(?:KB|MB|GB)\b/gi;
const ALLOWED_BUSINESS_TOKEN_PATTERN =
  /\b(?:PDF|JPG|JPEG|PNG|WEBP|GIF|DOC|DOCX|XLS|XLSX|CSV|ZIP|Word|Excel|RMB|CNY|KB|MB|GB|SMS|APP|A4|A3)\b/gi;
const ALLOWED_DATE_FORMAT_TOKEN_PATTERN = /\bYYYY-MM(?:-DD)?\b/g;

export interface RequestIdHintParts {
  message: string;
  requestId: string | null;
}

export function sanitizeRequestId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return SAFE_REQUEST_ID_PATTERN.test(trimmed) ? trimmed : null;
}

export function extractResponseRequestId(
  source:
    | string
    | Pick<Response, "headers">
    | { get?(name: string): string | null }
    | { headers?: { get?(name: string): string | null }; requestId?: string | null }
    | null
    | undefined,
  body?: unknown
): string | null {
  if (body && typeof body === "object" && "requestId" in body) {
    const fromBody = sanitizeRequestId((body as { requestId?: unknown }).requestId);
    if (fromBody) return fromBody;
  }
  if (typeof source === "string") {
    return sanitizeRequestId(source);
  }
  if (source && typeof source === "object") {
    if ("requestId" in source) {
      const direct = sanitizeRequestId(source.requestId);
      if (direct) return direct;
    }
    if ("get" in source && typeof source.get === "function") {
      const directHeader = sanitizeRequestId(source.get("x-request-id"));
      if (directHeader) return directHeader;
    }
    if ("headers" in source && typeof source.headers?.get === "function") {
      return sanitizeRequestId(source.headers.get("x-request-id"));
    }
  }
  return null;
}

export function appendRequestIdHint(
  message: string,
  status: number,
  requestId?: string | null
): string {
  const cleanId = sanitizeRequestId(requestId);
  if (!cleanId) return message;
  if (status > 0 && status < 500) return message;
  if (message.includes("排障编号：")) return message;
  return `${message}（排障编号：${cleanId}，可截图发给管理员快速定位）`;
}

export function splitRequestIdHint(message: string): RequestIdHintParts {
  const match = REQUEST_ID_HINT_PATTERN.exec(message);
  if (!match) {
    return { message, requestId: null };
  }
  return {
    message: message.slice(0, match.index).trim(),
    requestId: match[1] ?? null
  };
}

function containsDisallowedTechnicalText(text: string): boolean {
  // Pure non-Chinese messages (raw English server/browser errors) never leak to end users.
  if (!/[\u4e00-\u9fff]/.test(text)) {
    return true;
  }

  if (INTERNAL_LEAK_MARKER_PATTERN.test(text)) {
    return true;
  }

  // Strip the formatted request-id suffix before running identifier heuristics.
  const withoutHint = splitRequestIdHint(text).message;

  if (TECHNICAL_JARGON_PATTERN.test(withoutHint)) {
    return true;
  }

  if (TECHNICAL_ASSIGNMENT_OR_IDENTIFIER_PATTERN.test(withoutHint)) {
    return true;
  }

  const stripped = withoutHint
    .replace(EMBEDDED_REQ_ID_PATTERN, " ")
    .replace(ALLOWED_BUSINESS_CODE_PATTERN, " ")
    .replace(ALLOWED_VERSION_TAG_PATTERN, " ")
    .replace(ALLOWED_UNIT_WITH_NUMBER_PATTERN, " ")
    .replace(ALLOWED_BUSINESS_TOKEN_PATTERN, " ")
    .replace(ALLOWED_DATE_FORMAT_TOKEN_PATTERN, " ");

  return /[A-Za-z_][A-Za-z0-9_]*/.test(stripped);
}

function normalizeBusinessDetailText(raw: unknown): string | null {
  const text =
    typeof raw === "string"
      ? raw.trim()
      : raw &&
          typeof raw === "object" &&
          "message" in raw &&
          typeof (raw as { message?: unknown }).message === "string"
        ? (raw as { message: string }).message.trim()
        : "";
  if (!text) return null;

  const insufficientProjectFundingMatch =
    /^项目可用资金不足，当前最多可实际支付\s*(\d+)\s*分$/u.exec(text);
  if (insufficientProjectFundingMatch) {
    const cents = BigInt(insufficientProjectFundingMatch[1]);
    const yuan = cents / 100n;
    const fraction = String(cents % 100n).padStart(2, "0");
    return `项目可用资金不足（当前最多可实际支付 ¥${yuan}.${fraction}），请先录入项目收款/垫资额度，或在「资金账户」完成期初余额登记后勾选已登记账户付款。`;
  }

  // This fixed business message contains familiar file format names, not server details.
  if (text === "文件格式不支持，请上传 PDF、Word、Excel 或图片资料") {
    return text;
  }

  // Preserve specific B-level missing-attestation business conflict errors in plain Chinese.
  if (/^B级(?:岗位汇总|证据)缺少独立实名\s*attest[，,](?:禁止激活|不允许直接确认)$/u.test(text)) {
    return text.replace(/实名\s*attest/iu, "实名核验");
  }

  if (containsDisallowedTechnicalText(text)) {
    return null;
  }

  return text;
}

function extractDetailMessages(rawList: unknown): string[] {
  if (!Array.isArray(rawList)) return [];
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    const cleaned = normalizeBusinessDetailText(item);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    unique.push(cleaned);
  }
  return unique;
}

function combineSummaryAndDetails(summary: string | null, joinedDetails: string): string {
  if (!joinedDetails) return summary ?? "";
  if (!summary) return joinedDetails;
  const trimmedSummary = summary.replace(/[:：]+$/u, "").trim();
  if (!trimmedSummary) return joinedDetails;
  if (
    joinedDetails === summary ||
    joinedDetails === trimmedSummary ||
    joinedDetails.includes(trimmedSummary)
  ) {
    return joinedDetails;
  }
  if (summary.includes(joinedDetails)) {
    return summary;
  }
  return `${trimmedSummary}：${joinedDetails}`;
}

export function extractApiErrorMessage(
  payload: unknown,
  status: number,
  fallback: string,
  requestId?: string | null
): string {
  const resolvedRequestId =
    sanitizeRequestId(requestId) ?? extractResponseRequestId(undefined, payload);

  if (payload == null) {
    return formatApiErrorMessage("", status, fallback, resolvedRequestId);
  }
  if (typeof payload === "string") {
    return formatApiErrorMessage(payload, status, fallback, resolvedRequestId);
  }
  if (typeof payload !== "object") {
    return formatApiErrorMessage("", status, fallback, resolvedRequestId);
  }

  const record = payload as { message?: unknown; errors?: unknown };
  const details = extractDetailMessages(record.errors);
  const joinedDetails = details.join("；");

  if (Array.isArray(record.message)) {
    const messageItems = extractDetailMessages(record.message);
    const joinedMessage = messageItems.join("；");
    if (joinedDetails) {
      return appendRequestIdHint(
        combineSummaryAndDetails(joinedMessage || null, joinedDetails),
        status,
        resolvedRequestId
      );
    }
    if (joinedMessage) {
      return appendRequestIdHint(joinedMessage, status, resolvedRequestId);
    }
    const rawJoined = record.message
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .map((item) => item.trim())
      .join("；");
    return formatApiErrorMessage(rawJoined, status, fallback, resolvedRequestId);
  }

  if (typeof record.message === "string") {
    if (joinedDetails) {
      const cleanSummary = normalizeBusinessDetailText(record.message);
      return appendRequestIdHint(
        combineSummaryAndDetails(cleanSummary, joinedDetails),
        status,
        resolvedRequestId
      );
    }
    return formatApiErrorMessage(record.message, status, fallback, resolvedRequestId);
  }

  if (joinedDetails) {
    return appendRequestIdHint(joinedDetails, status, resolvedRequestId);
  }

  return formatApiErrorMessage("", status, fallback, resolvedRequestId);
}

export interface ApiErrorResponseParts {
  message: string;
  payload: unknown;
  requestId: string | null;
  code: string | null;
}

export function extractApiErrorCode(error: unknown, depth = 0): string | null {
  if (!error || typeof error !== "object" || depth > 3) {
    return null;
  }
  const candidate = error as {
    code?: unknown;
    payload?: unknown;
    cause?: unknown;
  };
  if (typeof candidate.code === "string") {
    const trimmed = candidate.code.trim();
    if (trimmed) return trimmed;
  }
  if (candidate.payload && typeof candidate.payload === "object") {
    const fromPayload = extractApiErrorCode(candidate.payload, depth + 1);
    if (fromPayload) return fromPayload;
  }
  if (candidate.cause && typeof candidate.cause === "object") {
    return extractApiErrorCode(candidate.cause, depth + 1);
  }
  return null;
}

export async function readApiErrorResponse(
  response: Response,
  fallback: string
): Promise<ApiErrorResponseParts> {
  let payload: unknown = null;
  let target: Response | null = null;
  if (!response.bodyUsed) {
    if (typeof response.clone === "function") {
      try {
        target = response.clone();
      } catch {
        target = null;
      }
    } else {
      target = response;
    }
  }

  if (target && typeof target.text === "function") {
    try {
      const raw = await target.text();
      const trimmed = raw.trim();
      if (trimmed) {
        try {
          payload = JSON.parse(trimmed);
        } catch {
          payload = trimmed;
        }
      }
    } catch {
      payload = null;
    }
  } else if (target && typeof target.json === "function") {
    try {
      payload = await target.json();
    } catch {
      payload = null;
    }
  }

  const requestId = extractResponseRequestId(response, payload);
  return {
    message: extractApiErrorMessage(payload, response.status, fallback, requestId),
    payload,
    requestId,
    code: extractApiErrorCode(payload)
  };
}

export async function readApiErrorMessageFromResponse(
  response: Response,
  fallback: string
): Promise<string> {
  const { message } = await readApiErrorResponse(response, fallback);
  return message;
}

export function formatApiErrorMessage(
  message: string,
  status: number,
  fallback: string,
  requestId?: string | null
): string {
  const text = message.trim();
  const withTrace = (resolved: string) => appendRequestIdHint(resolved, status, requestId);

  if (!text) {
    return withTrace(statusText(status, fallback));
  }

  if (/Failed to fetch|fetch failed|failed for fetch|NetworkError|Load failed|ECONNREFUSED/i.test(text)) {
    return withTrace("网络连接失败，请检查网络后重试。");
  }

  if (/TimeoutError|signal timed out|request timed out/i.test(text)) {
    return withTrace("请求超时，请检查网络或稍后重试。");
  }

  if (/Invalid phone or password/i.test(text)) {
    return "手机号或密码错误";
  }

  if (/Password change required/i.test(text)) {
    return "请先完成初始密码修改，再继续办理业务。";
  }

  if (/old password|current password|Invalid password/i.test(text)) {
    return "当前密码不正确";
  }

  if (/new password/i.test(text) || (/password/i.test(text) && /at least 8/i.test(text))) {
    return "新密码至少 8 位";
  }

  if (/Missing required project role|Forbidden|File access denied/i.test(text)) {
    return "当前账号暂无该项目或当前审批环节的处理权限。";
  }

  if (/Missing required position|Requires global role/i.test(text)) {
    return "当前账号暂无该功能所需岗位权限。";
  }

  if (/Only the contract draft owner may edit|Only the draft owner/i.test(text)) {
    return "只有当前合同草稿负责人可以编辑。";
  }

  if (/Only the contract draft owner may manage documents/i.test(text)) {
    return "只有当前合同草稿负责人可以管理合同文件。";
  }

  if (/Layout source file must be uploaded by the actor/i.test(text)) {
    return "只能使用本人上传的版式文件。";
  }

  if (/Authenticated user is required/i.test(text)) {
    return "登录已失效，请重新登录。";
  }

  if (/Too Many Requests|rate limit/i.test(text)) {
    return "操作过于频繁，请稍等几秒后再试。";
  }

  if (/Unauthorized|jwt expired|invalid token/i.test(text)) {
    return "登录已失效，请重新登录。";
  }

  if (/Bad Gateway|Service Unavailable|Gateway Timeout/i.test(text)) {
    return withTrace("系统服务暂时繁忙，请稍后重试；如持续失败请联系管理员。");
  }

  if (/Internal server error/i.test(text)) {
    return withTrace("系统暂时无法完成操作，请稍后重试或联系管理员。");
  }

  if (/not found/i.test(text)) {
    return "未找到对应记录，请确认是否存在或您是否有权查看。";
  }

  if (/fileId|archiveFileId|voucherFileId/i.test(text)) {
    return "请选择当前单据下可用的业务文件后再提交。";
  }

  const insufficientProjectFundingMatch = /^项目可用资金不足，当前最多可实际支付\s*(\d+)\s*分$/u.exec(text);
  if (insufficientProjectFundingMatch) {
    const cents = BigInt(insufficientProjectFundingMatch[1]);
    const yuan = cents / 100n;
    const fraction = String(cents % 100n).padStart(2, "0");
    return `项目可用资金不足（当前最多可实际支付 ¥${yuan}.${fraction}），请先录入项目收款/垫资额度，或在「资金账户」完成期初余额登记后勾选已登记账户付款。`;
  }

  // This fixed business message contains familiar file format names, not server details.
  if (text === "文件格式不支持，请上传 PDF、Word、Excel 或图片资料") {
    return withTrace(text);
  }

  // Preserve specific B-level missing-attestation business conflict errors in plain Chinese.
  if (/^B级(?:岗位汇总|证据)缺少独立实名\s*attest[，,](?:禁止激活|不允许直接确认)$/u.test(text)) {
    return withTrace(text.replace(/实名\s*attest/iu, "实名核验"));
  }

  if (containsDisallowedTechnicalText(text)) {
    return withTrace(statusText(status, fallback));
  }

  return withTrace(text);
}

export function formatUnknownApiError(error: unknown, fallback: string): string {
  if (error instanceof Error) {
    const candidate = error as Error & { status?: unknown; requestId?: unknown };
    const status = typeof candidate.status === "number" ? candidate.status : 0;
    const requestId = sanitizeRequestId(candidate.requestId);
    return formatApiErrorMessage(error.message, status, fallback, requestId);
  }
  return fallback;
}

function statusText(status: number, fallback: string): string {
  if (status === 0) {
    return fallback;
  }
  if (status === 400) {
    return `${fallback}：填写内容或操作条件未通过校验，请核对后重试。`;
  }
  if (status === 408) {
    return "请求超时，请检查网络或稍后重试。";
  }
  if (status === 409) {
    return `${fallback}：当前记录状态已更新或存在重复操作，请刷新页面核对后重试。`;
  }
  if (status === 413) {
    return "文件超过上传大小限制，请压缩或分拆后重新选择文件。";
  }
  if (status === 401) {
    return "登录已失效，请重新登录。";
  }
  if (status === 403) {
    return "当前账号暂无该项目或当前审批环节的处理权限。";
  }
  if (status === 404) {
    return "未找到对应记录，请确认是否存在或您是否有权查看。";
  }
  if (status === 422) {
    return `${fallback}：提交内容未通过校验，请检查填写项后重试。`;
  }
  if (status === 429) {
    return "操作过于频繁，请稍等几秒后再试。";
  }
  if (status === 502 || status === 503 || status === 504) {
    return "系统服务暂时繁忙，请稍后重试；如持续失败请联系管理员。";
  }
  if (status >= 500) {
    return "系统暂时无法完成操作，请稍后重试或联系管理员。";
  }
  return `${fallback}：请稍后重试，如持续失败请联系管理员。`;
}
