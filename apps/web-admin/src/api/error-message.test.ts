import { describe, expect, it } from "vitest";
import {
  appendRequestIdHint,
  extractApiErrorCode,
  extractApiErrorMessage,
  extractResponseRequestId,
  formatApiErrorMessage,
  formatUnknownApiError,
  readApiErrorMessageFromResponse,
  readApiErrorResponse,
  splitRequestIdHint
} from "./error-message";
import { CoreFlowApiError } from "./core-flow-http.helpers";

describe("API error messages", () => {
  it("maps backend permission errors to Chinese business messages", () => {
    expect(formatApiErrorMessage("Missing required project role", 403, "提交失败")).toBe(
      "当前账号暂无该项目或当前审批环节的处理权限。"
    );
    expect(formatApiErrorMessage("Requires global role: contract_director", 403, "保存失败")).toBe(
      "当前账号暂无该功能所需岗位权限。"
    );
  });

  it("maps browser fetch failures to Chinese network messages", () => {
    expect(formatUnknownApiError(new TypeError("failed for fetch"), "网络请求失败")).toBe(
      "网络连接失败，请检查网络后重试。"
    );
    expect(formatUnknownApiError(new TypeError("Failed to fetch"), "网络请求失败")).toBe(
      "网络连接失败，请检查网络后重试。"
    );
  });

  it("does not expose unknown English backend messages", () => {
    expect(formatApiErrorMessage("Only the contract draft owner may edit", 403, "保存失败")).toBe(
      "只有当前合同草稿负责人可以编辑。"
    );
    expect(formatApiErrorMessage("Unexpected backend detail", 400, "提交失败")).toBe(
      "提交失败：填写内容或操作条件未通过校验，请核对后重试。"
    );
    expect(formatApiErrorMessage("Too Many Requests", 429, "提交失败")).toBe(
      "操作过于频繁，请稍等几秒后再试。"
    );
    expect(formatApiErrorMessage("Service Unavailable", 503, "提交失败")).toBe(
      "系统服务暂时繁忙，请稍后重试；如持续失败请联系管理员。"
    );
  });

  it("maps internal money units and coordination fields to a safe business fallback", () => {
    expect(formatApiErrorMessage("核销金额必须按分填写为正整数", 400, "保存失败")).toBe(
      "保存失败：填写内容或操作条件未通过校验，请核对后重试。"
    );
    expect(formatApiErrorMessage("金额必须为 PostgreSQL bigint 范围内的正整数分", 400, "保存失败")).toBe(
      "保存失败：填写内容或操作条件未通过校验，请核对后重试。"
    );
    expect(formatApiErrorMessage("工资应付案件修订号无效", 409, "保存失败")).toBe(
      "保存失败：当前记录状态已更新或存在重复操作，请刷新页面核对后重试。"
    );
    expect(formatApiErrorMessage("新建权威版本的 expectedRevision 必须为 0", 409, "保存失败")).toBe(
      "保存失败：当前记录状态已更新或存在重复操作，请刷新页面核对后重试。"
    );
    expect(formatApiErrorMessage("当前 B 级版本已完成实名 attest", 409, "提交失败")).toBe(
      "提交失败：当前记录状态已更新或存在重复操作，请刷新页面核对后重试。"
    );
    expect(
      formatApiErrorMessage("B级岗位汇总缺少独立实名 attest，禁止激活", 409, "激活失败")
    ).toBe("B级岗位汇总缺少独立实名核验，禁止激活");
    expect(
      formatApiErrorMessage("B级证据缺少独立实名 attest，不允许直接确认", 409, "确认失败")
    ).toBe("B级证据缺少独立实名核验，不允许直接确认");
  });

  it("formats insufficient project funding cents into yuan with actionable guidance", () => {
    expect(formatApiErrorMessage("项目可用资金不足，当前最多可实际支付 0 分", 400, "登记公司补付失败")).toBe(
      "项目可用资金不足（当前最多可实际支付 ¥0.00），请先录入项目收款/垫资额度，或在「资金账户」完成期初余额登记后勾选已登记账户付款。"
    );
    expect(formatApiErrorMessage("项目可用资金不足，当前最多可实际支付 12345 分", 400, "登记公司补付失败")).toBe(
      "项目可用资金不足（当前最多可实际支付 ¥123.45），请先录入项目收款/垫资额度，或在「资金账户」完成期初余额登记后勾选已登记账户付款。"
    );
  });
});


describe("upload validation messages", () => {
  const message = "文件格式不支持，请上传 PDF、Word、Excel 或图片资料";
  it("keeps the fixed supported-format explanation", () => {
    expect(formatApiErrorMessage(message, 400, "上传失败")).toBe(message);
    expect(formatUnknownApiError(new Error(message), "上传失败")).toBe(message);
  });
  it("continues hiding unknown technical details appended to a format message", () => {
    expect(formatApiErrorMessage(`${message} internalObjectId=123`, 400, "上传失败")).toBe(
      "上传失败：填写内容或操作条件未通过校验，请核对后重试。"
    );
  });
});


describe("multipart upload limits", () => {
  it("explains the actual multipart 413 response without raw framework English", () => {
    expect(formatApiErrorMessage("File too large", 413, "上传失败")).toBe("文件超过上传大小限制，请压缩或分拆后重新选择文件。");
  });
});

describe("narrowed technical filter and X-Request-Id tracing (#673)", () => {
  it("preserves legitimate Chinese business errors containing document codes, file formats, and REQ-ID", () => {
    expect(
      formatApiErrorMessage("合同 HT-2026-001 尚未完成双签归档，暂不可发起结算", 400, "提交失败")
    ).toBe("合同 HT-2026-001 尚未完成双签归档，暂不可发起结算");

    expect(
      formatApiErrorMessage("结算单 JS-2026-003 正在审批中，请勿重复提交", 409, "保存失败")
    ).toBe("结算单 JS-2026-003 正在审批中，请勿重复提交");

    expect(
      formatApiErrorMessage("仅支持上传 PDF、JPG、PNG、DOCX 或 XLSX 格式，单文件不超过 20MB", 400, "上传失败")
    ).toBe("仅支持上传 PDF、JPG、PNG、DOCX 或 XLSX 格式，单文件不超过 20MB");

    expect(
      formatApiErrorMessage("合同 V2 版本附件缺失，请补传 PDF 原件", 400, "提交失败")
    ).toBe("合同 V2 版本附件缺失，请补传 PDF 原件");

    expect(
      formatApiErrorMessage("发生日期必须为 YYYY-MM-DD 格式的有效日期", 400, "提交失败")
    ).toBe("发生日期必须为 YYYY-MM-DD 格式的有效日期");

    expect(
      formatApiErrorMessage(
        "系统暂时无法完成操作，请稍后重试或联系管理员。（排障编号：REQ-9F3A2C，可截图发给管理员快速定位）",
        500,
        "保存失败"
      )
    ).toBe("系统暂时无法完成操作，请稍后重试或联系管理员。（排障编号：REQ-9F3A2C，可截图发给管理员快速定位）");
  });

  it("still blocks technical jargon, stack details, Prisma/SQL terms, and internal identifiers", () => {
    expect(formatApiErrorMessage("Invalid status transition", 400, "提交失败")).toBe(
      "提交失败：填写内容或操作条件未通过校验，请核对后重试。"
    );
    expect(formatApiErrorMessage("保存失败：Prisma P2002 unique constraint", 400, "保存失败")).toBe(
      "保存失败：填写内容或操作条件未通过校验，请核对后重试。"
    );
    expect(formatApiErrorMessage("参数错误：selectionRef 无效", 400, "提交失败")).toBe(
      "提交失败：填写内容或操作条件未通过校验，请核对后重试。"
    );
    expect(formatApiErrorMessage("无法定位 paymentExecutionId 对应记录", 400, "提交失败")).toBe(
      "提交失败：填写内容或操作条件未通过校验，请核对后重试。"
    );
    expect(formatApiErrorMessage("系统异常：TypeError 读取失败", 500, "保存失败")).toBe(
      "系统暂时无法完成操作，请稍后重试或联系管理员。"
    );
    expect(formatApiErrorMessage("单据不存在：UUID 格式错误", 400, "查询失败")).toBe(
      "查询失败：填写内容或操作条件未通过校验，请核对后重试。"
    );
    expect(formatApiErrorMessage("数据库异常：SQL-ERROR", 500, "保存失败")).toBe(
      "系统暂时无法完成操作，请稍后重试或联系管理员。"
    );
    expect(formatApiErrorMessage("操作失败：INVALID-STATE", 400, "提交失败")).toBe(
      "提交失败：填写内容或操作条件未通过校验，请核对后重试。"
    );
    expect(formatApiErrorMessage("服务异常：BAD-GATEWAY", 502, "提交失败")).toBe(
      "系统服务暂时繁忙，请稍后重试；如持续失败请联系管理员。"
    );
    expect(formatApiErrorMessage("错误：ERR-500-INTERNAL", 500, "提交失败")).toBe(
      "系统暂时无法完成操作，请稍后重试或联系管理员。"
    );
    expect(
      formatApiErrorMessage("记录不存在：ABCDEF12-3456-7890-ABCD-EF1234567890", 404, "查询失败")
    ).toBe("未找到对应记录，请确认是否存在或您是否有权查看。");
    expect(formatApiErrorMessage("Record not found", 404, "查询失败")).toBe(
      "未找到对应记录，请确认是否存在或您是否有权查看。"
    );
    expect(formatApiErrorMessage("请求失败：HTTP 502", 502, "提交失败")).toBe(
      "系统服务暂时繁忙，请稍后重试；如持续失败请联系管理员。"
    );
    expect(formatApiErrorMessage("回调地址必须使用 HTTPS", 400, "提交失败")).toBe(
      "提交失败：填写内容或操作条件未通过校验，请核对后重试。"
    );
    expect(formatApiErrorMessage("remark must be at least 8 characters", 400, "保存失败")).toBe(
      "保存失败：填写内容或操作条件未通过校验，请核对后重试。"
    );
    expect(formatApiErrorMessage("password must be at least 8 characters", 400, "修改密码失败")).toBe(
      "新密码至少 8 位"
    );
  });

  it("appends requestId hint only for 5xx/unexpected errors and splits it cleanly for copyable UI", () => {
    expect(formatApiErrorMessage("Internal server error", 500, "保存失败", "REQ-9F3A2C")).toBe(
      "系统暂时无法完成操作，请稍后重试或联系管理员。（排障编号：REQ-9F3A2C，可截图发给管理员快速定位）"
    );
    expect(formatApiErrorMessage("合同 HT-2026-001 金额超限", 400, "保存失败", "REQ-9F3A2C")).toBe(
      "合同 HT-2026-001 金额超限"
    );
    expect(appendRequestIdHint("请求超时，请检查网络或稍后重试。", 0, "REQ-AB12CD")).toBe(
      "请求超时，请检查网络或稍后重试。（排障编号：REQ-AB12CD，可截图发给管理员快速定位）"
    );
    expect(
      splitRequestIdHint(
        "系统暂时无法完成操作，请稍后重试或联系管理员。（排障编号：REQ-9F3A2C，可截图发给管理员快速定位）"
      )
    ).toEqual({
      message: "系统暂时无法完成操作，请稍后重试或联系管理员。",
      requestId: "REQ-9F3A2C"
    });
    expect(
      extractResponseRequestId(
        new Response("", { status: 500, headers: { "X-Request-Id": "REQ-112233" } })
      )
    ).toBe("REQ-112233");
    expect(
      extractResponseRequestId(new Headers({ "X-Request-Id": "REQ-HDR01" }))
    ).toBe("REQ-HDR01");
  });
});

describe("extractApiErrorMessage and readApiErrorResponse", () => {
  it("surfaces clean Chinese validation error details alongside summary without double colons", () => {
    expect(
      extractApiErrorMessage(
        {
          message: "提交内容格式不正确，请检查后重试",
          errors: ["主管自确认说明必须是文字"]
        },
        400,
        "提交失败"
      )
    ).toBe("提交内容格式不正确，请检查后重试：主管自确认说明必须是文字");

    expect(
      extractApiErrorMessage(
        {
          message: "提交内容格式不正确，请检查后重试：",
          errors: ["主管自确认说明必须是文字"]
        },
        400,
        "提交失败"
      )
    ).toBe("提交内容格式不正确，请检查后重试：主管自确认说明必须是文字");
  });

  it("filters out English technical error items and preserves readable Chinese details without double colons", () => {
    const result = extractApiErrorMessage(
      {
        message: "提交内容格式不正确，请检查后重试",
        errors: ["fieldA 填写不正确", "请填写结算金额"]
      },
      400,
      "提交失败"
    );
    expect(result).toBe("提交内容格式不正确，请检查后重试：请填写结算金额");
    expect(result).not.toContain("：：");
    expect(result).not.toContain("fieldA");
  });

  it("cleanly falls back to payload.message when all errors contain English technical identifiers", () => {
    const result = extractApiErrorMessage(
      {
        message: "提交内容格式不正确，请检查后重试",
        errors: ["counterpartySignedFileIds 填写不正确"]
      },
      400,
      "提交失败"
    );
    expect(result).toBe("提交内容格式不正确，请检查后重试");
    expect(result).not.toContain("：：");
    expect(result).not.toContain("填写内容或操作条件未通过校验");
  });

  it("deduplicates multiple Chinese details and joins them with Chinese semicolons", () => {
    expect(
      extractApiErrorMessage(
        {
          message: "提交内容格式不正确，请检查后重试",
          errors: [
            "收款渠道备注必须是文字",
            "本次付款申请金额格式不正确",
            "收款渠道备注必须是文字",
            "   "
          ]
        },
        400,
        "提交失败"
      )
    ).toBe(
      "提交内容格式不正确，请检查后重试：收款渠道备注必须是文字；本次付款申请金额格式不正确"
    );
  });

  it("supports object arrays errors: [{ message }] and drops non-Chinese message summaries", () => {
    expect(
      extractApiErrorMessage(
        {
          message: "提交内容格式不正确，请检查后重试",
          errors: [{ message: "请填写结算金额" }, { message: "amountCents 填写不正确" }]
        },
        400,
        "办理结算失败"
      )
    ).toBe("提交内容格式不正确，请检查后重试：请填写结算金额");

    expect(
      extractApiErrorMessage(
        {
          message: "Bad Request",
          errors: [{ message: "请填写结算金额" }, { message: "请上传已签附件" }]
        },
        400,
        "办理结算失败"
      )
    ).toBe("请填写结算金额；请上传已签附件");
  });

  it("preserves formatApiErrorMessage behavior when errors is missing, empty, or non-array", () => {
    expect(
      extractApiErrorMessage({ message: "Missing required project role" }, 403, "提交失败")
    ).toBe("当前账号暂无该项目或当前审批环节的处理权限。");

    expect(
      extractApiErrorMessage(
        { message: "提交内容格式不正确，请检查后重试", errors: [] },
        400,
        "提交失败"
      )
    ).toBe("提交内容格式不正确，请检查后重试");

    expect(
      extractApiErrorMessage(
        { message: "提交内容格式不正确，请检查后重试", errors: "not-an-array" },
        400,
        "提交失败"
      )
    ).toBe("提交内容格式不正确，请检查后重试");

    expect(
      extractApiErrorMessage(
        { message: ["请填写公司主体名称", "请填写统一社会信用代码"] },
        400,
        "保存失败"
      )
    ).toBe("请填写公司主体名称；请填写统一社会信用代码");

    expect(
      extractApiErrorMessage(
        { message: "Internal server error", requestId: "REQ-500ABC" },
        500,
        "保存失败"
      )
    ).toBe(
      "系统暂时无法完成操作，请稍后重试或联系管理员。（排障编号：REQ-500ABC，可截图发给管理员快速定位）"
    );

    expect(extractApiErrorMessage(null, 400, "提交失败")).toBe(
      "提交失败：填写内容或操作条件未通过校验，请核对后重试。"
    );
  });

  it("reads JSON, plain text, and requestId safely from Response objects and partial mocks", async () => {
    const jsonRes = new Response(
      JSON.stringify({
        message: "提交内容格式不正确，请检查后重试",
        errors: ["fieldA 填写不正确", "请上传盖章扫描件"]
      }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
    await expect(readApiErrorMessageFromResponse(jsonRes, "提交失败")).resolves.toBe(
      "提交内容格式不正确，请检查后重试：请上传盖章扫描件"
    );

    const serverRes = new Response(
      JSON.stringify({ message: ["导出暂不可用", "请稍后再试"] }),
      { status: 500, headers: { "X-Request-Id": "REQ-EXP01" } }
    );
    const parts = await readApiErrorResponse(serverRes, "导出失败");
    expect(parts.requestId).toBe("REQ-EXP01");
    expect(parts.message).toBe(
      "导出暂不可用；请稍后再试（排障编号：REQ-EXP01，可截图发给管理员快速定位）"
    );

    const mockJsonOnly = {
      status: 400,
      headers: new Headers(),
      json: async () => ({
        message: "提交内容格式不正确，请检查后重试",
        errors: ["主管自确认说明必须是文字"]
      })
    } as unknown as Response;
    await expect(readApiErrorMessageFromResponse(mockJsonOnly, "提交失败")).resolves.toBe(
      "提交内容格式不正确，请检查后重试：主管自确认说明必须是文字"
    );

    const consumedRes = new Response(JSON.stringify({ message: "不会抛出 TypeError" }), {
      status: 400,
      headers: { "Content-Type": "application/json" }
    });
    await consumedRes.text();
    await expect(readApiErrorMessageFromResponse(consumedRes, "提交失败")).resolves.toBe(
      "提交失败：填写内容或操作条件未通过校验，请核对后重试。"
    );
  });

  it("extracts structured error codes from API errors, nested payloads, causes, and responses", async () => {
    expect(
      extractApiErrorCode(
        new CoreFlowApiError("当前密码不正确", 400, "INVALID_CONFIRMATION_PASSWORD")
      )
    ).toBe("INVALID_CONFIRMATION_PASSWORD");
    expect(extractApiErrorCode({ code: "  PASSWORD_CONFIRMATION_RATE_LIMITED  " })).toBe(
      "PASSWORD_CONFIRMATION_RATE_LIMITED"
    );
    expect(
      extractApiErrorCode({ payload: { code: "PASSWORD_CONFIRMATION_TOO_LONG" } })
    ).toBe("PASSWORD_CONFIRMATION_TOO_LONG");
    expect(
      extractApiErrorCode(
        new Error("包装错误", {
          cause: new CoreFlowApiError("当前密码不正确", 400, "INVALID_CONFIRMATION_PASSWORD")
        })
      )
    ).toBe("INVALID_CONFIRMATION_PASSWORD");
    expect(extractApiErrorCode({ code: "   " })).toBeNull();
    expect(extractApiErrorCode(new Error("普通错误"))).toBeNull();
    expect(extractApiErrorCode(null)).toBeNull();

    const codedRes = new Response(
      JSON.stringify({
        message: "当前密码不正确",
        code: "INVALID_CONFIRMATION_PASSWORD"
      }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
    const parts = await readApiErrorResponse(codedRes, "确认失败");
    expect(parts.code).toBe("INVALID_CONFIRMATION_PASSWORD");
    expect(parts.message).toBe("当前密码不正确");
  });
});
