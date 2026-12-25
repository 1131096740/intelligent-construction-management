import "reflect-metadata";
import { BadRequestException } from "@nestjs/common";
import { IS_PUBLIC_KEY } from "../auth/decorators/public.decorator";
import { REQUIRED_POSITIONS_KEY } from "../auth/decorators/require-positions.decorator";
import { LEDGER_READ_POSITION_KEYS } from "../auth/ledger-read-positions";
import { REQUIRED_PROJECT_ACTION_KEY } from "../auth/decorators/require-project-role.decorator";
import { createApiValidationPipe } from "../validation/api-validation";
import { PaymentController } from "./payment.controller";

type PaymentBodyMethod =
  | "create"
  | "abandonRequest"
  | "reviewApproval"
  | "transferApproval"
  | "delegateApproval"
  | "recordExecution"
  | "recordFinance"
  | "recordPdfArchive"
  | "generatePdfArchive";

function paymentBodyMetatype(method: PaymentBodyMethod, bodyIndex: number) {
  const paramTypes = Reflect.getMetadata(
    "design:paramtypes",
    PaymentController.prototype,
    method
  ) as Array<new () => object> | undefined;
  expect(paramTypes).toBeDefined();
  const metatype = paramTypes?.[bodyIndex];
  expect(metatype).toBeDefined();
  expect(metatype).not.toBe(Object);
  return metatype as new () => object;
}

async function validatePaymentBody(
  method: PaymentBodyMethod,
  bodyIndex: number,
  value: unknown
) {
  return createApiValidationPipe().transform(value, {
    type: "body",
    metatype: paymentBodyMetatype(method, bodyIndex),
    data: undefined
  });
}

async function getPaymentValidationResponse(
  method: PaymentBodyMethod,
  bodyIndex: number,
  value: unknown
): Promise<Record<string, unknown>> {
  try {
    await validatePaymentBody(method, bodyIndex, value);
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    return (error as BadRequestException).getResponse() as Record<string, unknown>;
  }
  throw new Error("Expected payment body validation to reject the request");
}

const validPaymentCreateBody = {
  sourceType: "settlement",
  settlementId: "settlement-1",
  code: "FK-2026-001",
  requestedAmountCents: "10000"
};
const validPaymentReviewCoordinates = {
  expectedPaymentUpdatedAt: "2026-07-31T01:00:00.000Z",
  expectedApprovalInstanceId: "approval-instance-1",
  expectedNodeIndex: 0,
  expectedApprovalUpdatedAt: "2026-07-31T01:01:00.000Z"
};
const validPaymentExecutionCoordinates = {
  expectedPaymentUpdatedAt: "2026-07-31T02:00:00.000Z",
  idempotencyKey: "11111111-1111-4111-8111-111111111111"
};

describe("PaymentController authorization wiring", () => {
  it("保留付款领导自审原因和当前密码", async () => {
    const value = {
      ...validPaymentReviewCoordinates,
      decision: "approve",
      selfReviewReason: "项目紧急且由本人发起",
      confirmationPassword: "current-password"
    };

    await expect(validatePaymentBody("reviewApproval", 2, value)).resolves.toEqual(value);
  });

  it("按 Unicode code point 校验付款自审字段边界", async () => {
    const boundary = "❤️".repeat(250);
    await expect(
      validatePaymentBody("reviewApproval", 2, {
        ...validPaymentReviewCoordinates,
        decision: "approve",
        selfReviewReason: boundary,
        confirmationPassword: "❤️".repeat(128)
      })
    ).resolves.toBeDefined();

    const reasonResponse = await getPaymentValidationResponse("reviewApproval", 2, {
      ...validPaymentReviewCoordinates,
      decision: "approve",
      selfReviewReason: `${boundary}原`
    });
    expect(reasonResponse.errors).toContain("自审原因不能超过 500 个字符");

    const passwordResponse = await getPaymentValidationResponse("reviewApproval", 2, {
      ...validPaymentReviewCoordinates,
      decision: "approve",
      confirmationPassword: `${"❤️".repeat(128)}密`
    });
    expect(passwordResponse.errors).toContain("当前密码格式不正确");
  });

  it.each([
    ["selfReviewReason", null, "自审原因必须是文字"],
    ["selfReviewReason", [], "自审原因必须是文字"],
    ["selfReviewReason", {}, "自审原因必须是文字"],
    ["selfReviewReason", 123, "自审原因必须是文字"],
    ["selfReviewReason", "原".repeat(501), "自审原因不能超过 500 个字符"],
    ["confirmationPassword", null, "当前密码必须是文字"],
    ["confirmationPassword", [], "当前密码必须是文字"],
    ["confirmationPassword", {}, "当前密码必须是文字"],
    ["confirmationPassword", 123, "当前密码必须是文字"],
    ["confirmationPassword", "密".repeat(257), "当前密码格式不正确"]
  ] as const)("拒绝付款自审字段 %s 的非法值", async (field, value, message) => {
    const response = await getPaymentValidationResponse("reviewApproval", 2, {
      ...validPaymentReviewCoordinates,
      decision: "approve",
      [field]: value
    });

    expect(response.errors).toContain(message);
  });

  it("拒绝付款审批未知字段且不回显当前密码", async () => {
    const response = await getPaymentValidationResponse("reviewApproval", 2, {
      ...validPaymentReviewCoordinates,
      decision: "approve",
      selfReviewReason: "业务紧急",
      confirmationPassword: "current-password",
      internalSecret: "TOP-SECRET"
    });

    expect(response.errors).toEqual(["提交内容包含系统暂不支持的字段，请刷新页面后重试"]);
    expect(JSON.stringify(response)).not.toContain("current-password");
    expect(JSON.stringify(response)).not.toContain("TOP-SECRET");
  });
  it.each([
    ["settlement", { settlementId: "settlement-1" }],
    ["contract_advance", { contractVersionId: "contract-version-1" }],
    [
      "contract_due",
      {
        contractVersionId: "contract-version-1",
        paymentTermsVersionId: "payment-terms-version-1"
      }
    ]
  ] as const)("accepts a valid %s payment request through the controller runtime DTO", async (sourceType, source) => {
    const value = {
      ...validPaymentCreateBody,
      ...source,
      sourceType
    };
    const result = await validatePaymentBody("create", 0, value);

    expect(result).toEqual(value);
    expect(result).toBeInstanceOf(paymentBodyMetatype("create", 0));
  });

  it.each(["approve", "reject", "reject_previous", "return_to_applicant"] as const)(
    "accepts the %s approval decision through the controller runtime DTO",
    async (decision) => {
      const value = {
        ...validPaymentReviewCoordinates,
        decision,
        approvedAmountCents: "0",
        comment: "审批意见"
      };
      const result = await validatePaymentBody("reviewApproval", 2, value);

      expect(result).toEqual(value);
      expect(result).toBeInstanceOf(paymentBodyMetatype("reviewApproval", 2));
    }
  );

  it.each([
    ["expectedPaymentUpdatedAt", undefined, "缺少预期付款申请版本"],
    ["expectedPaymentUpdatedAt", "not-a-date", "预期付款申请版本格式不正确"],
    ["expectedApprovalInstanceId", undefined, "缺少预期审批实例"],
    ["expectedApprovalInstanceId", "   ", "预期审批实例不能为空白"],
    ["expectedNodeIndex", undefined, "预期审批节点必须是整数"],
    ["expectedNodeIndex", -1, "预期审批节点不能小于 0"],
    ["expectedApprovalUpdatedAt", undefined, "缺少预期审批版本"],
    ["expectedApprovalUpdatedAt", "not-a-date", "预期审批版本格式不正确"]
  ] as const)("付款审批拒绝非法坐标 %s=%p", async (field, value, message) => {
    const body: Record<string, unknown> = {
      ...validPaymentReviewCoordinates,
      decision: "approve",
      [field]: value
    };
    if (value === undefined) delete body[field];

    const response = await getPaymentValidationResponse("reviewApproval", 2, body);

    expect(response.errors).toContain(message);
  });

  it.each([
    [
      "abandonRequest",
      { expectedUpdatedAt: "2026-07-19T10:00:00.000Z", reason: "付款依据无法补齐" }
    ],
    ["transferApproval", { toUserId: "user-2" }],
    ["delegateApproval", { toUserId: "user-2" }],
    [
      "recordExecution",
      {
        ...validPaymentExecutionCoordinates,
        amountCents: "10000",
        paidAt: "2026-07-11",
        voucherFileId: "file-1",
        confirmationPassword: "current-password"
      }
    ],
    [
      "recordFinance",
      {
        amountCents: "10000",
        occurredAt: "2026-07-11T10:00:00.000Z",
        confirmationPassword: "current-password"
      }
    ],
    ["recordPdfArchive", { fileId: "file-1", templateKey: "payment", departmentScope: "finance" }],
    ["generatePdfArchive", {}]
  ] as const)("accepts a valid %s body through its runtime DTO", async (method, value) => {
    const result = await validatePaymentBody(method, 2, value);

    expect(result).toEqual(value);
    expect(result).toBeInstanceOf(paymentBodyMetatype(method, 2));
  });

  it("validates payment abandonment CAS and reason without exposing unknown values", async () => {
    const invalidDate = await getPaymentValidationResponse("abandonRequest", 2, {
      expectedUpdatedAt: "not-a-date",
      reason: "无法补齐"
    });
    expect(invalidDate.errors).toContain("付款申请更新时间不正确，请刷新后重试");

    const unknown = await getPaymentValidationResponse("abandonRequest", 2, {
      expectedUpdatedAt: "2026-07-19T10:00:00.000Z",
      reason: "无法补齐",
      internalSecret: "TOP-SECRET"
    });
    expect(unknown.errors).toEqual(["提交内容包含系统暂不支持的字段，请刷新页面后重试"]);
    expect(JSON.stringify(unknown)).not.toContain("TOP-SECRET");
  });

  it.each([100, -1, "-1", "1.2", "1e3", " 1", "01", ""])(
    "rejects a non-canonical requested amount: %p",
    async (requestedAmountCents) => {
      const response = await getPaymentValidationResponse("create", 0, {
        ...validPaymentCreateBody,
        requestedAmountCents
      });

      expect(response.errors).toEqual(expect.arrayContaining([expect.any(String)]));
    }
  );

  it("allows zero through the DTO so the existing service rule remains authoritative", async () => {
    const result = await validatePaymentBody("create", 0, {
      ...validPaymentCreateBody,
      requestedAmountCents: "0"
    });

    expect(result).toEqual({ ...validPaymentCreateBody, requestedAmountCents: "0" });
  });

  it("rejects unknown payment fields without exposing their values", async () => {
    const response = await getPaymentValidationResponse("create", 0, {
      ...validPaymentCreateBody,
      internalSecret: "TOP-SECRET"
    });

    expect(response.errors).toEqual(["提交内容包含系统暂不支持的字段，请刷新页面后重试"]);
    expect(JSON.stringify(response)).not.toContain("TOP-SECRET");
  });

  it.each(["not-a-date", "2026-13-40"])("rejects an invalid execution date: %s", async (paidAt) => {
    const response = await getPaymentValidationResponse("recordExecution", 2, {
      ...validPaymentExecutionCoordinates,
      amountCents: "10000",
      paidAt,
      voucherFileId: "file-1",
      confirmationPassword: "current-password"
    });

    expect(response.errors).toContain("付款日期格式不正确");
  });

  it.each([
    [
      "recordExecution",
      {
        ...validPaymentExecutionCoordinates,
        amountCents: "100",
        paidAt: "2026-02-30",
        voucherFileId: "file-1",
        confirmationPassword: "pwd"
      },
      "付款日期格式不正确"
    ],
    [
      "recordFinance",
      { amountCents: "100", occurredAt: "2026-02-30", confirmationPassword: "pwd" },
      "入账日期格式不正确"
    ]
  ] as const)("rejects a non-existent calendar date for %s", async (method, value, message) => {
    const response = await getPaymentValidationResponse(method, 2, value);

    expect(response.errors).toContain(message);
  });

  it.each(["2026-07-11", "2026-07-11T10:00:00.000Z"])(
    "accepts a supported execution date: %s",
    async (paidAt) => {
      await expect(
        validatePaymentBody("recordExecution", 2, {
          ...validPaymentExecutionCoordinates,
          amountCents: "10000",
          paidAt,
          voucherFileId: "file-1",
          confirmationPassword: "current-password"
        })
      ).resolves.toBeDefined();
    }
  );

  it.each([
    ["transferApproval", { toUserId: "" }],
    [
      "recordExecution",
      {
        ...validPaymentExecutionCoordinates,
        amountCents: "100",
        paidAt: "2026-07-11",
        voucherFileId: "",
        confirmationPassword: "pwd"
      }
    ],
    ["recordFinance", { amountCents: "100", occurredAt: "2026-07-11", confirmationPassword: "" }],
    ["recordPdfArchive", { fileId: "" }]
  ] as const)("rejects empty required fields for %s", async (method, value) => {
    const response = await getPaymentValidationResponse(method, 2, value);

    expect(response.errors).toEqual(expect.arrayContaining([expect.any(String)]));
  });

  it("rejects an unsupported payment source and approval decision", async () => {
    const sourceResponse = await getPaymentValidationResponse("create", 0, {
      ...validPaymentCreateBody,
      sourceType: "invoice"
    });
    const decisionResponse = await getPaymentValidationResponse("reviewApproval", 2, {
      ...validPaymentReviewCoordinates,
      decision: "skip"
    });

    expect(sourceResponse.errors).toContain("付款来源类型不正确");
    expect(decisionResponse.errors).toContain("审批决定不正确");
  });

  it("rejects an explicit null payment source instead of applying the service default", async () => {
    const response = await getPaymentValidationResponse("create", 0, {
      ...validPaymentCreateBody,
      sourceType: null
    });

    expect(response.errors).toContain("付款来源类型不正确");
  });

  it("allows an omitted payment source so the service keeps its settlement default", async () => {
    const value = {
      settlementId: "settlement-1",
      code: "FK-2026-001",
      requestedAmountCents: "10000"
    };
    const result = await validatePaymentBody("create", 0, value);

    expect(result).toEqual(value);
    expect((result as { sourceType?: string }).sourceType).toBeUndefined();
  });

  it("rejects whitespace-only payment business identifiers and passwords", async () => {
    const createResponse = await getPaymentValidationResponse("create", 0, {
      ...validPaymentCreateBody,
      code: "   ",
      settlementId: "   "
    });
    const assignResponse = await getPaymentValidationResponse("transferApproval", 2, {
      toUserId: "   "
    });
    const executionResponse = await getPaymentValidationResponse("recordExecution", 2, {
      ...validPaymentExecutionCoordinates,
      amountCents: "100",
      paidAt: "2026-07-11",
      voucherFileId: "   ",
      confirmationPassword: "   "
    });

    expect(createResponse.errors).toEqual(expect.arrayContaining([expect.any(String)]));
    expect(assignResponse.errors).toEqual(expect.arrayContaining([expect.any(String)]));
    expect(executionResponse.errors).toEqual(expect.arrayContaining([expect.any(String)]));
  });

  it.each([
    [{ ...validPaymentCreateBody, code: "   " }, "付款单号不能为空白"],
    [{ ...validPaymentCreateBody, requestedAmountCents: 100 }, "付款申请金额格式不正确"],
    [{ ...validPaymentCreateBody, settlementId: null }, "结算单编号必须是文字"]
  ])("returns one precise payment field error for %p", async (value, message) => {
    const response = await getPaymentValidationResponse("create", 0, value);

    expect(response.errors).toEqual([message]);
  });

  it.each([
    { settlementId: null },
    { contractVersionId: "   " },
    { paymentTermsVersionId: "   " }
  ])("rejects an invalid optional payment association: %p", async (association) => {
    const response = await getPaymentValidationResponse("create", 0, {
      ...validPaymentCreateBody,
      ...association
    });

    expect(response.errors).toEqual(expect.arrayContaining([expect.any(String)]));
  });

  it.each([
    ["reviewApproval", { decision: "approve", comment: null }],
    ["recordPdfArchive", { fileId: "file-1", templateKey: null }],
    ["generatePdfArchive", { departmentScope: null }]
  ] as const)("rejects explicit null for optional text in %s", async (method, value) => {
    const response = await getPaymentValidationResponse(method, 2, value);

    expect(response.errors).toEqual(expect.arrayContaining([expect.any(String)]));
  });

  it("passes the transformed runtime DTO to the payment service exactly once", async () => {
    const payments = { create: jest.fn().mockResolvedValue({ id: "payment-1" }) };
    const controller = new PaymentController({} as never, payments as never, {} as never);
    const body = await validatePaymentBody("create", 0, validPaymentCreateBody);

    await controller.create(body as never, { id: "user-1" } as never);

    expect(payments.create).toHaveBeenCalledTimes(1);
    expect(payments.create).toHaveBeenCalledWith(body, "user-1");
  });

  it("passes payment abandonment to the domain service as the current user", async () => {
    const payments = { abandonReturnedRequest: jest.fn().mockResolvedValue({ status: "abandoned" }) };
    const controller = new PaymentController({} as never, payments as never, {} as never);
    const body = await validatePaymentBody("abandonRequest", 2, {
      expectedUpdatedAt: "2026-07-19T10:00:00.000Z",
      reason: "付款依据无法补齐"
    });

    await controller.abandonRequest("payment-1", { id: "applicant-1" } as never, body as never);

    expect(payments.abandonReturnedRequest).toHaveBeenCalledWith(
      "payment-1",
      "applicant-1",
      body
    );
  });

  it("is not publicly accessible (auth guard must run)", () => {
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, PaymentController)).toBeFalsy();
  });

  it.each([
    ["create", "payment.create"],
    ["createCapability", "payment.create"],
    ["contractApplication", "payment.create"],
    ["reviewApproval", "payment.approve"],
    ["transferApproval", "payment.approve"],
    ["delegateApproval", "payment.approve"],
    ["recordExecution", "payment.execution"],
    ["recordFinance", "payment.finance_record"],
    ["recordPdfArchive", "payment.pdf_archive"],
    ["uploadPdfArchivePrivateFile", "payment.pdf_archive"],
    ["generatePdfArchive", "payment.pdf_archive"]
  ])("guards %s with the %s action", (method, action) => {
    const handler = (PaymentController.prototype as unknown as Record<string, object>)[method];

    expect(Reflect.getMetadata(REQUIRED_PROJECT_ACTION_KEY, handler)).toBe(action);
  });

  it.each([["withdrawApproval"], ["abandonRequest"]])(
    "allows the approval applicant to %s without project approval action metadata",
    (method) => {
      const handler = (PaymentController.prototype as unknown as Record<string, object>)[method];

      expect(Reflect.getMetadata(REQUIRED_PROJECT_ACTION_KEY, handler)).toBeUndefined();
    }
  );

  it("permanently removed retired remindApproval route", () => {
    expect(PaymentController.prototype).not.toHaveProperty("remindApproval");
  });

  it("guards the payment list with the shared ledger policy and lets detail enforce ledger-or-review access", () => {
    expect(Reflect.getMetadata(REQUIRED_POSITIONS_KEY, PaymentController.prototype.list)).toEqual(
      LEDGER_READ_POSITION_KEYS
    );
    expect(
      Reflect.getMetadata(REQUIRED_POSITIONS_KEY, PaymentController.prototype.detail)
    ).toBeUndefined();
  });

  it("forwards contract application preview requests to the payment read service", async () => {
    const paymentRead = {
      getContractApplication: jest.fn().mockResolvedValue({ contract: { contractVersionId: "contract-version-1" } })
    };
    const controller = new PaymentController(paymentRead as never, {} as never, {} as never);

    await expect(
      controller.contractApplication({ contractVersionId: "contract-version-1" }, { id: "user-1" } as never)
    ).resolves.toEqual({
      contract: { contractVersionId: "contract-version-1" }
    });
    expect(paymentRead.getContractApplication).toHaveBeenCalledWith(
      "contract-version-1",
      undefined,
      undefined,
      "user-1"
    );

    await controller.contractApplication(
      { contractVersionId: "contract-version-1", sourceType: "contract_advance" },
      { id: "user-1" } as never
    );
    expect(paymentRead.getContractApplication).toHaveBeenLastCalledWith(
      "contract-version-1",
      undefined,
      "contract_advance",
      "user-1"
    );
  });

  it("returns a project-scoped payment create capability", () => {
    const controller = new PaymentController({} as never, {} as never, {} as never);

    expect(controller.createCapability({ projectId: "project-1" })).toEqual(expect.objectContaining({
      projectId: "project-1",
      availableActions: ["create_payment"],
      businessEntry: { definition: expect.objectContaining({ key: "payment_request" }) }
    }));
  });

  it("returns fresh payment actions for a visible payment", async () => {
    const paymentRead = {
      getDetail: jest.fn().mockResolvedValue({
        id: "FK-2026-011",
        availableActionKeys: ["record_finance"]
      })
    };
    const projectVisibility = { visibleProjectIds: jest.fn().mockResolvedValue(["project-1"]) };
    const controller = new PaymentController(paymentRead as never, {} as never, projectVisibility as never);

    await expect(
      controller.capability("FK-2026-011", { id: "user-1" } as never)
    ).resolves.toEqual({
      paymentId: "FK-2026-011",
      availableActions: ["record_finance"]
    });
    expect(paymentRead.getDetail).toHaveBeenCalledWith(
      "FK-2026-011",
      ["project-1"],
      "user-1"
    );
  });

  it("uploads a payment PDF through the scoped file service after a fresh action check", async () => {
    const files = { uploadPrivateFile: jest.fn().mockResolvedValue({ id: "file-1" }) };
    const paymentRead = {
      getDetail: jest.fn().mockResolvedValue({
        id: "FK-2026-011",
        availableActionKeys: ["archive_pdf"]
      })
    };
    const projectVisibility = { visibleProjectIds: jest.fn().mockResolvedValue(["project-1"]) };
    const controller = new PaymentController(
      paymentRead as never,
      {} as never,
      projectVisibility as never,
      files as never
    );
    const file = {
      originalname: "付款归档.pdf",
      mimetype: "application/pdf",
      size: 12,
      buffer: Buffer.from("payment")
    };

    await expect(
      controller.uploadPdfArchivePrivateFile(
        "FK-2026-011",
        file,
        { id: "finance-1" } as never,
        { idempotencyKey: "upload-1" }
      )
    ).resolves.toEqual({ id: "file-1" });
    expect(files.uploadPrivateFile).toHaveBeenCalledWith(
      expect.objectContaining({ uploadedByUserId: "finance-1", idempotencyKey: "upload-1" })
    );
  });

  it("rejects payment PDF uploads before storage when the action is unavailable", async () => {
    const files = { uploadPrivateFile: jest.fn() };
    const paymentRead = {
      getDetail: jest.fn().mockResolvedValue({
        id: "FK-2026-011",
        availableActionKeys: []
      })
    };
    const projectVisibility = { visibleProjectIds: jest.fn().mockResolvedValue(["project-1"]) };
    const controller = new PaymentController(
      paymentRead as never,
      {} as never,
      projectVisibility as never,
      files as never
    );
    const file = {
      originalname: "付款归档.pdf",
      mimetype: "application/pdf",
      size: 12,
      buffer: Buffer.from("payment")
    };

    await expect(
      controller.uploadPdfArchivePrivateFile(
        "FK-2026-011",
        file,
        { id: "finance-1" } as never
      )
    ).rejects.toThrow("当前付款状态或操作权限不允许上传财务入账凭证");
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
  });

  it("forwards visible project ids to payment detail reads", async () => {
    const paymentRead = { getDetail: jest.fn().mockResolvedValue({ id: "payment-1" }) };
    const projectVisibility = { visibleProjectIds: jest.fn().mockResolvedValue(["project-1"]) };
    const controller = new PaymentController(paymentRead as never, {} as never, projectVisibility as never);

    await controller.detail("FK-2026-011", { id: "user-1" } as never);

    expect(projectVisibility.visibleProjectIds).toHaveBeenCalledWith("user-1");
    expect(paymentRead.getDetail).toHaveBeenCalledWith("FK-2026-011", ["project-1"], "user-1");
  });

  it("keeps legacy payment list calls and forwards server ledger paging only when requested", async () => {
    const paymentRead = {
      listRecent: jest.fn().mockResolvedValue({ rows: [] }),
      listLedger: jest.fn().mockResolvedValue({ rows: [] })
    };
    const projectVisibility = { visibleProjectIds: jest.fn().mockResolvedValue(["project-1"]) };
    const controller = new PaymentController(paymentRead as never, {} as never, projectVisibility as never);

    await controller.list({ id: "user-1" } as never, { limit: "50" });
    expect(paymentRead.listRecent).toHaveBeenCalledWith("50", ["project-1"], {actorUserId:"user-1"});
    expect(paymentRead.listLedger).not.toHaveBeenCalled();

    await controller.list({ id: "user-1" } as never, {
      view: "returned_for_revision",
      page: "2",
      pageSize: "20"
    });
    expect(paymentRead.listLedger).toHaveBeenCalledWith(
      { view: "returned_for_revision", page: "2", pageSize: "20" },
      ["project-1"],
      "user-1"
    );

    await controller.list({ id: "user-1" } as never, {
      view: "formal_ledger",
      projectId: "project-1",
      dateFrom: "2026-11-01",
      dateTo: "2026-11-30",
      keyword: "幕墙",
      sort: "updatedAt:asc"
    });
    expect(paymentRead.listLedger).toHaveBeenLastCalledWith(
      {
        view: "formal_ledger",
        projectId: "project-1",
        dateFrom: "2026-11-01",
        dateTo: "2026-11-30",
        keyword: "幕墙",
        sort: "updatedAt:asc"
      },
      ["project-1"],
      "user-1"
    );
  });

  it("forwards actorUserId to affiliateContractApplication preview (P1-1)", async () => {
    const paymentRead = {
      getAffiliateContractApplication: jest.fn().mockResolvedValue({ ok: true })
    };
    const controller = new PaymentController(paymentRead as never, {} as never, {} as never);

    await controller.affiliateContractApplication(
      { projectId: "project-a", affiliateContractFactId: "fact-1" },
      { id: "user-1" } as never
    );
    expect(paymentRead.getAffiliateContractApplication).toHaveBeenCalledWith(
      "project-a",
      "fact-1",
      "user-1"
    );
  });

  it("routes disk-spilled multipart payment voucher uploads through uploadPrivateFileFromTempFile", async () => {
    const files = {
      uploadPrivateFile: jest.fn(),
      uploadPrivateFileFromTempFile: jest.fn().mockResolvedValue({ id: "file-disk-1" })
    };
    const paymentRead = {
      getDetail: jest.fn().mockResolvedValue({
        id: "FK-2026-011",
        availableActionKeys: ["archive_pdf"]
      })
    };
    const projectVisibility = { visibleProjectIds: jest.fn().mockResolvedValue(["project-1"]) };
    const controller = new PaymentController(
      paymentRead as never,
      {} as never,
      projectVisibility as never,
      files as never
    );
    const spilledFile = {
      originalname: "大体积付款归档.pdf",
      mimetype: "application/pdf",
      size: 9 * 1024 * 1024,
      path: "/tmp/upload-spilled-payment.tmp"
    };

    await expect(
      controller.uploadPdfArchivePrivateFile(
        "FK-2026-011",
        spilledFile,
        { id: "finance-1" } as never,
        { idempotencyKey: "upload-disk-1" }
      )
    ).resolves.toEqual({ id: "file-disk-1" });
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
    expect(files.uploadPrivateFileFromTempFile).toHaveBeenCalledWith(
      expect.objectContaining({
        originalName: "大体积付款归档.pdf",
        sizeBytes: 9 * 1024 * 1024,
        tempFilePath: "/tmp/upload-spilled-payment.tmp",
        uploadedByUserId: "finance-1",
        idempotencyKey: "upload-disk-1"
      })
    );
  });
});
