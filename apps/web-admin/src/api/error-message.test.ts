import { describe, expect, it } from "vitest";
import {
  appendRequestIdHint,
  extractResponseRequestId,
  formatApiErrorMessage,
  formatUnknownApiError,
  splitRequestIdHint
} from "./error-message";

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
    ).toBe("未找到对应业务单据，请确认单据是否存在或你是否有权查看。");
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
  });
});
