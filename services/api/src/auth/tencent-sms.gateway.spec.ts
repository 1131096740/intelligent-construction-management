import { createHash, createHmac } from "node:crypto";
import { ServiceUnavailableException } from "@nestjs/common";
import {
  buildTencentSmsV3Request,
  TencentSmsGateway
} from "./tencent-sms.gateway";

const GENERIC_ERROR_MESSAGE = "短信暂未发送成功，请稍后重试或联系管理员";

const REQUIRED_ENV_KEYS = [
  "SMS_SECRET_ID",
  "SMS_SECRET_KEY",
  "SMS_SDK_APP_ID",
  "SMS_SIGN_NAME",
  "SMS_TEMPLATE_ID"
] as const;

const VALID_ENV: Record<(typeof REQUIRED_ENV_KEYS)[number], string> = {
  SMS_SECRET_ID: "AKIDTEST000000",
  SMS_SECRET_KEY: "TESTKEY0000000",
  SMS_SDK_APP_ID: "1400009099",
  SMS_SIGN_NAME: "建工智管",
  SMS_TEMPLATE_ID: "1110"
};

describe("buildTencentSmsV3Request", () => {
  it("produces the exact deterministic TC3-HMAC-SHA256 known-answer vector", () => {
    const input = {
      phone: "13800138000",
      code: "482910",
      secretId: VALID_ENV.SMS_SECRET_ID,
      secretKey: VALID_ENV.SMS_SECRET_KEY,
      smsSdkAppId: VALID_ENV.SMS_SDK_APP_ID,
      signName: VALID_ENV.SMS_SIGN_NAME,
      templateId: VALID_ENV.SMS_TEMPLATE_ID,
      nowMs: 1735113600999
    };

    const request = buildTencentSmsV3Request(input);

    // 独立逐步推导校验（含中文 SignName 的 UTF-8 哈希与整数秒时间戳）
    const expectedTimestamp = 1735113600;
    const expectedDate = "2024-12-25";
    const expectedBody =
      '{"PhoneNumberSet":["+8613800138000"],"SmsSdkAppId":"1400009099","SignName":"建工智管","TemplateId":"1110","TemplateParamSet":["482910","5"]}';
    const expectedHashedPayload = createHash("sha256")
      .update(expectedBody, "utf8")
      .digest("hex");
    expect(expectedHashedPayload).toBe(
      "268b238a0e2ab4ce4f99cf59ee6a245ba52bf2f88a32503899ba1e379711b232"
    );

    const canonicalHeaders =
      "content-type:application/json; charset=utf-8\n" +
      "host:sms.tencentcloudapi.com\n" +
      "x-tc-action:sendsms\n";
    const signedHeaders = "content-type;host;x-tc-action";
    const canonicalRequest =
      `POST\n/\n\n${canonicalHeaders}\n${signedHeaders}\n${expectedHashedPayload}`;
    const credentialScope = `${expectedDate}/sms/tc3_request`;
    const stringToSign =
      `TC3-HMAC-SHA256\n${expectedTimestamp}\n${credentialScope}\n` +
      createHash("sha256").update(canonicalRequest, "utf8").digest("hex");
    const secretDate = createHmac("sha256", `TC3${input.secretKey}`)
      .update(expectedDate, "utf8")
      .digest();
    const secretService = createHmac("sha256", secretDate)
      .update("sms", "utf8")
      .digest();
    const secretSigning = createHmac("sha256", secretService)
      .update("tc3_request", "utf8")
      .digest();
    const derivedSignature = createHmac("sha256", secretSigning)
      .update(stringToSign, "utf8")
      .digest("hex");

    const knownAnswerSignature =
      "78ccba5a4b6b49fc1a53f2823c2767f2e5598bdf1fb1055f1da16ff38483dc7c";
    expect(derivedSignature).toBe(knownAnswerSignature);

    expect(request.url).toBe("https://sms.tencentcloudapi.com/");
    expect(request.method).toBe("POST");
    expect(request.body).toBe(expectedBody);
    expect(request.headers).toEqual({
      Authorization:
        "TC3-HMAC-SHA256 Credential=AKIDTEST000000/2024-12-25/sms/tc3_request, " +
        "SignedHeaders=content-type;host;x-tc-action, " +
        `Signature=${knownAnswerSignature}`,
      "Content-Type": "application/json; charset=utf-8",
      Host: "sms.tencentcloudapi.com",
      "X-TC-Action": "SendSms",
      "X-TC-Version": "2021-01-11",
      "X-TC-Region": "ap-guangzhou",
      "X-TC-Timestamp": "1735113600"
    });
  });

  it("formats UTC date from the floored timestamp at UTC midnight boundaries", () => {
    const justBeforeMidnight = buildTencentSmsV3Request({
      phone: "13900139000",
      code: "000123",
      secretId: VALID_ENV.SMS_SECRET_ID,
      secretKey: VALID_ENV.SMS_SECRET_KEY,
      smsSdkAppId: VALID_ENV.SMS_SDK_APP_ID,
      signName: VALID_ENV.SMS_SIGN_NAME,
      templateId: VALID_ENV.SMS_TEMPLATE_ID,
      nowMs: Date.parse("2026-12-25T23:59:59.999Z")
    });

    expect(justBeforeMidnight.headers["X-TC-Timestamp"]).toBe(
      String(Math.floor(Date.parse("2026-12-25T23:59:59.999Z") / 1000))
    );
    expect(justBeforeMidnight.headers.Authorization).toContain(
      "/2026-12-25/sms/tc3_request"
    );
  });
});

describe("TencentSmsGateway", () => {
  const originalEnv: Partial<Record<(typeof REQUIRED_ENV_KEYS)[number], string>> = {};
  let fetchSpy: jest.SpyInstance;
  let consoleErrorSpy: jest.SpyInstance;
  let consoleWarnSpy: jest.SpyInstance;
  let consoleLogSpy: jest.SpyInstance;

  beforeEach(() => {
    for (const key of REQUIRED_ENV_KEYS) {
      originalEnv[key] = process.env[key];
      process.env[key] = VALID_ENV[key];
    }
    fetchSpy = jest.spyOn(globalThis, "fetch");
    consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    consoleWarnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    consoleLogSpy = jest.spyOn(console, "log").mockImplementation(() => undefined);
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    consoleErrorSpy.mockRestore();
    consoleWarnSpy.mockRestore();
    consoleLogSpy.mockRestore();
    for (const key of REQUIRED_ENV_KEYS) {
      const prev = originalEnv[key];
      if (prev === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = prev;
      }
    }
  });

  function mockJsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" }
    });
  }

  async function expectGenericFailureWithoutSecrets(
    action: () => Promise<void>,
    forbiddenFragments: string[]
  ): Promise<void> {
    let caught: unknown;
    try {
      await action();
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ServiceUnavailableException);
    const exception = caught as ServiceUnavailableException;
    expect(exception.message).toBe(GENERIC_ERROR_MESSAGE);
    const serialized = JSON.stringify({
      message: exception.message,
      response: exception.getResponse(),
      stack: exception.stack
    });
    for (const secret of forbiddenFragments) {
      expect(serialized).not.toContain(secret);
    }
    expect(consoleErrorSpy).not.toHaveBeenCalled();
    expect(consoleWarnSpy).not.toHaveBeenCalled();
    expect(consoleLogSpy).not.toHaveBeenCalled();
  }

  it("sends required headers, exact payload, and AbortSignal and resolves on Ok", async () => {
    const nowSpy = jest.spyOn(Date, "now").mockReturnValue(1735113600999);
    try {
      fetchSpy.mockResolvedValue(
        mockJsonResponse({
          Response: {
            SendStatusSet: [{ SerialNo: "ser-1", PhoneNumber: "+8613800138000", Code: "Ok" }],
            RequestId: "req-1"
          }
        })
      );

      const gateway = new TencentSmsGateway();
      await expect(gateway.send("13800138000", "482910")).resolves.toBeUndefined();

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
      expect(url).toBe("https://sms.tencentcloudapi.com/");
      expect(init.method).toBe("POST");
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(JSON.parse(String(init.body))).toEqual({
        PhoneNumberSet: ["+8613800138000"],
        SmsSdkAppId: VALID_ENV.SMS_SDK_APP_ID,
        SignName: VALID_ENV.SMS_SIGN_NAME,
        TemplateId: VALID_ENV.SMS_TEMPLATE_ID,
        TemplateParamSet: ["482910", "5"]
      });
      expect(init.headers).toEqual({
        Authorization:
          "TC3-HMAC-SHA256 Credential=AKIDTEST000000/2024-12-25/sms/tc3_request, " +
          "SignedHeaders=content-type;host;x-tc-action, " +
          "Signature=78ccba5a4b6b49fc1a53f2823c2767f2e5598bdf1fb1055f1da16ff38483dc7c",
        "Content-Type": "application/json; charset=utf-8",
        Host: "sms.tencentcloudapi.com",
        "X-TC-Action": "SendSms",
        "X-TC-Version": "2021-01-11",
        "X-TC-Region": "ap-guangzhou",
        "X-TC-Timestamp": "1735113600"
      });
    } finally {
      nowSpy.mockRestore();
    }
  });

  it.each([
    ["empty SendStatusSet", { Response: { SendStatusSet: [] } }],
    [
      "multiple SendStatusSet items",
      { Response: { SendStatusSet: [{ Code: "Ok" }, { Code: "Ok" }] } }
    ],
    ["missing SendStatusSet", { Response: { RequestId: "req-missing" } }],
    [
      "non-Ok status code",
      {
        Response: {
          SendStatusSet: [
            {
              Code: "LimitExceeded.PhoneNumberThirtySecondLimit",
              Message: "phone 13800138000 exceeded limit with code 482910"
            }
          ]
        }
      }
    ],
    [
      "Response.Error present",
      {
        Response: {
          Error: {
            Code: "AuthFailure.SignatureFailure",
            Message: "secretKey TESTKEY0000000 signature mismatch"
          }
        }
      }
    ],
    [
      "Response.Error present alongside SendStatusSet",
      {
        Response: {
          Error: { Code: "InternalError", Message: "upstream error text" },
          SendStatusSet: [{ Code: "Ok" }]
        }
      }
    ],
    ["missing Response wrapper", {}],
    ["null JSON body", null]
  ])("rejects with generic ServiceUnavailableException on %s", async (_label, body) => {
    fetchSpy.mockResolvedValue(mockJsonResponse(body));
    const gateway = new TencentSmsGateway();

    await expectGenericFailureWithoutSecrets(
      () => gateway.send("13800138000", "482910"),
      [
        "13800138000",
        "482910",
        VALID_ENV.SMS_SECRET_KEY,
        VALID_ENV.SMS_SECRET_ID,
        "LimitExceeded",
        "AuthFailure",
        "upstream error text"
      ]
    );
  });

  it.each([500, 403])(
    "rejects with generic ServiceUnavailableException on HTTP %d without leaking body",
    async (status) => {
      const cancel = jest.fn().mockResolvedValue(undefined);
      fetchSpy.mockResolvedValue({
        ok: false,
        status,
        body: { cancel },
        json: jest.fn().mockResolvedValue({
          Response: {
            Error: {
              Code: "Forbidden",
              Message: "13800138000 482910 TESTKEY0000000"
            }
          }
        })
      } as unknown as Response);

      const gateway = new TencentSmsGateway();
      await expectGenericFailureWithoutSecrets(
        () => gateway.send("13800138000", "482910"),
        ["13800138000", "482910", VALID_ENV.SMS_SECRET_KEY, "Forbidden"]
      );
      expect(cancel).toHaveBeenCalledTimes(1);
    }
  );

  it("rejects with generic ServiceUnavailableException on malformed JSON response", async () => {
    fetchSpy.mockResolvedValue(
      new Response("<html>13800138000 bad gateway 482910</html>", { status: 200 })
    );
    const gateway = new TencentSmsGateway();

    await expectGenericFailureWithoutSecrets(
      () => gateway.send("13800138000", "482910"),
      ["13800138000", "482910", VALID_ENV.SMS_SECRET_KEY, "bad gateway"]
    );
  });

  it("rejects with generic ServiceUnavailableException on network rejection", async () => {
    fetchSpy.mockRejectedValue(
      new TypeError("fetch failed for 13800138000 with key TESTKEY0000000")
    );
    const gateway = new TencentSmsGateway();

    await expectGenericFailureWithoutSecrets(
      () => gateway.send("13800138000", "482910"),
      ["13800138000", "482910", VALID_ENV.SMS_SECRET_KEY, "fetch failed"]
    );
  });

  it.each(["AbortError", "TimeoutError"])(
    "rejects with generic ServiceUnavailableException on %s timeout",
    async (errorName) => {
      const timeoutError = new DOMException(
        `Timed out sending 482910 to 13800138000`,
        errorName
      );
      fetchSpy.mockRejectedValue(timeoutError);
      const gateway = new TencentSmsGateway();

      await expectGenericFailureWithoutSecrets(
        () => gateway.send("13800138000", "482910"),
        ["13800138000", "482910", VALID_ENV.SMS_SECRET_KEY, "Timed out"]
      );
    }
  );

  it.each(REQUIRED_ENV_KEYS)(
    "rejects with generic ServiceUnavailableException when %s is missing",
    async (missingKey) => {
      delete process.env[missingKey];
      const gateway = new TencentSmsGateway();

      await expectGenericFailureWithoutSecrets(
        () => gateway.send("13800138000", "482910"),
        ["13800138000", "482910", VALID_ENV.SMS_SECRET_KEY, missingKey]
      );
      expect(fetchSpy).not.toHaveBeenCalled();
    }
  );

  it("rejects with generic ServiceUnavailableException when an env var is blank whitespace", async () => {
    process.env.SMS_SECRET_KEY = "   ";
    const gateway = new TencentSmsGateway();

    await expectGenericFailureWithoutSecrets(
      () => gateway.send("13800138000", "482910"),
      ["13800138000", "482910", "SMS_SECRET_KEY"]
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
