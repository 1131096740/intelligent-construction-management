import { createHash, createHmac } from "node:crypto";
import { Injectable, ServiceUnavailableException } from "@nestjs/common";

const TENCENT_SMS_ENDPOINT = "https://sms.tencentcloudapi.com/";
const TENCENT_SMS_HOST = "sms.tencentcloudapi.com";
const TENCENT_SMS_SERVICE = "sms";
const TENCENT_SMS_ACTION = "SendSms";
const TENCENT_SMS_VERSION = "2021-01-11";
const TENCENT_SMS_REGION = "ap-guangzhou";
const TENCENT_SMS_CONTENT_TYPE = "application/json; charset=utf-8";
const TENCENT_SMS_SIGNED_HEADERS = "content-type;host;x-tc-action";
const TENCENT_SMS_TIMEOUT_MS = 10_000;
const TENCENT_SMS_GENERIC_ERROR = "短信暂未发送成功，请稍后重试或联系管理员";

export interface TencentSmsV3RequestInput {
  phone: string;
  code: string;
  secretId: string;
  secretKey: string;
  smsSdkAppId: string;
  signName: string;
  templateId: string;
  nowMs?: number;
}

export interface TencentSmsV3Request {
  url: string;
  method: "POST";
  headers: Record<string, string>;
  body: string;
}

interface TencentSmsSendStatus {
  Code?: unknown;
}

interface TencentSmsApiResponse {
  Response?: {
    Error?: unknown;
    SendStatusSet?: TencentSmsSendStatus[];
  };
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function hmacSha256(key: string | Buffer, value: string): Buffer {
  return createHmac("sha256", key).update(value, "utf8").digest();
}

function hmacSha256Hex(key: Buffer, value: string): string {
  return createHmac("sha256", key).update(value, "utf8").digest("hex");
}

export function buildTencentSmsV3Request(
  input: TencentSmsV3RequestInput
): TencentSmsV3Request {
  const timestamp = Math.floor((input.nowMs ?? Date.now()) / 1000);
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
  const body = JSON.stringify({
    PhoneNumberSet: [`+86${input.phone}`],
    SmsSdkAppId: input.smsSdkAppId,
    SignName: input.signName,
    TemplateId: input.templateId,
    TemplateParamSet: [input.code, "5"]
  });

  const hashedPayload = sha256Hex(body);
  const canonicalHeaders =
    `content-type:${TENCENT_SMS_CONTENT_TYPE}\n` +
    `host:${TENCENT_SMS_HOST}\n` +
    `x-tc-action:${TENCENT_SMS_ACTION.toLowerCase()}\n`;
  const canonicalRequest = [
    "POST",
    "/",
    "",
    canonicalHeaders,
    TENCENT_SMS_SIGNED_HEADERS,
    hashedPayload
  ].join("\n");

  const credentialScope = `${date}/${TENCENT_SMS_SERVICE}/tc3_request`;
  const stringToSign = [
    "TC3-HMAC-SHA256",
    String(timestamp),
    credentialScope,
    sha256Hex(canonicalRequest)
  ].join("\n");

  const secretDate = hmacSha256(`TC3${input.secretKey}`, date);
  const secretService = hmacSha256(secretDate, TENCENT_SMS_SERVICE);
  const secretSigning = hmacSha256(secretService, "tc3_request");
  const signature = hmacSha256Hex(secretSigning, stringToSign);

  const authorization =
    `TC3-HMAC-SHA256 Credential=${input.secretId}/${credentialScope}, ` +
    `SignedHeaders=${TENCENT_SMS_SIGNED_HEADERS}, ` +
    `Signature=${signature}`;

  return {
    url: TENCENT_SMS_ENDPOINT,
    method: "POST",
    headers: {
      Authorization: authorization,
      "Content-Type": TENCENT_SMS_CONTENT_TYPE,
      Host: TENCENT_SMS_HOST,
      "X-TC-Action": TENCENT_SMS_ACTION,
      "X-TC-Version": TENCENT_SMS_VERSION,
      "X-TC-Region": TENCENT_SMS_REGION,
      "X-TC-Timestamp": String(timestamp)
    },
    body
  };
}

function readRequiredEnv(name: string): string {
  const value = process.env[name];
  if (!value || !value.trim()) {
    throw new ServiceUnavailableException("短信暂未发送成功，请稍后重试或联系管理员");
  }
  return value;
}

function isSuccessfulSmsResponse(payload: unknown): boolean {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return false;
  }
  const response = (payload as TencentSmsApiResponse).Response;
  if (!response || typeof response !== "object" || Array.isArray(response)) {
    return false;
  }
  if (response.Error !== undefined && response.Error !== null) {
    return false;
  }
  return (
    Array.isArray(response.SendStatusSet) &&
    response.SendStatusSet.length === 1 &&
    response.SendStatusSet[0]?.Code === "Ok"
  );
}

@Injectable()
export class TencentSmsGateway {
  async send(phone: string, code: string): Promise<void> {
    try {
      const request = buildTencentSmsV3Request({
        phone,
        code,
        secretId: readRequiredEnv("SMS_SECRET_ID"),
        secretKey: readRequiredEnv("SMS_SECRET_KEY"),
        smsSdkAppId: readRequiredEnv("SMS_SDK_APP_ID"),
        signName: readRequiredEnv("SMS_SIGN_NAME"),
        templateId: readRequiredEnv("SMS_TEMPLATE_ID")
      });

      const response = await fetch(request.url, {
        method: request.method,
        headers: request.headers,
        body: request.body,
        signal: AbortSignal.timeout(TENCENT_SMS_TIMEOUT_MS)
      });

      if (!response.ok) {
        await response.body?.cancel?.().catch(() => undefined);
        throw new Error("短信服务HTTP响应异常");
      }

      const payload: unknown = await response.json();
      if (!isSuccessfulSmsResponse(payload)) {
        throw new Error("短信服务未受理本次发送");
      }
    } catch {
      // 供应商错误可能含手机号、验证码、密钥或请求参数；不直接记录或返回，也不自动重发。
      throw new ServiceUnavailableException(TENCENT_SMS_GENERIC_ERROR);
    }
  }
}
