import "reflect-metadata";
import { BadRequestException } from "@nestjs/common";
import { CONTRACT_SETTLEMENT_LEDGER_EXPORT_ROLE_KEYS } from "@jiangkong/shared-domain";
import { PATH_METADATA } from "@nestjs/common/constants";
import { IS_PUBLIC_KEY } from "../auth/decorators/public.decorator";
import { REQUIRED_POSITIONS_KEY } from "../auth/decorators/require-positions.decorator";
import { LEDGER_READ_POSITION_KEYS } from "../auth/ledger-read-positions";
import { REQUIRED_PROJECT_ACTION_KEY } from "../auth/decorators/require-project-role.decorator";
import { createApiValidationPipe } from "../validation/api-validation";
import {
  ContractController,
  ContractNumberRuleController
} from "./contract.controller";

type RuntimeDto = new () => object;

const contractBodyRoutes = [
  ["contract.create", ContractController, "create", 0],
  ["contract.abandonDraft", ContractController, "abandonDraft", 1],
  ["contract.setAuthorization", ContractController, "setAuthorization", 2],
  ["contract.reviewApproval", ContractController, "reviewApproval", 2],
  ["contract.withdrawApproval", ContractController, "withdrawApproval", 2],
  ["contract.transferApproval", ContractController, "transferApproval", 2],
  ["contract.delegateApproval", ContractController, "delegateApproval", 2],
  ["contract.uploadMutuallySignedFinal", ContractController, "uploadMutuallySignedFinal", 2],
  ["contract.returnMutuallySignedFinal", ContractController, "returnMutuallySignedFinal", 2],
  ["contract.confirmMutuallySignedFinal", ContractController, "confirmMutuallySignedFinal", 2],
  ["contract.invalidateSigningForMaterialChange", ContractController, "invalidateSigningForMaterialChange", 2],
  ["contract.uploadArchiveFile", ContractController, "uploadArchiveFile", 2],
  ["contract.confirmArchiveFile", ContractController, "confirmArchiveFile", 2],
  ["contract.generatePdfArchive", ContractController, "generatePdfArchive", 2],
  ["contract.correctEffectiveContractType", ContractController, "correctEffectiveContractType", 1]
] as const;

const validPaymentStage = {
  name: "当期结算款",
  stageType: "progress",
  basis: "current_settlement",
  ratioBps: 8_000,
  fixedAmountCents: "100",
  triggerAnchor: "settlement_effective",
  triggerEvent: "结算归档确认生效",
  dueDays: 30,
  advanceDeductionMode: "none",
  advanceDeductionRatioBps: 0,
  advanceDeductionStartRatioBps: 10_000,
  requiresInvoice: true,
  allowsEarlyPayment: false,
  allowsInstallments: true,
  retentionBps: 300,
  originalText: "结算归档确认后 30 天内付款"
} as const;

const validContractDraft = {
  projectId: "project-1",
  contractTypeKey: "material_purchase",
  businessTemplateVersionId: "template-version-1"
};

const validContractReviewCoordinates = {
  expectedContractUpdatedAt: "2026-08-02T01:00:00.000Z",
  expectedApprovalInstanceId: "approval-instance-1",
  expectedNodeIndex: 0,
  expectedApprovalUpdatedAt: "2026-08-02T01:00:01.000Z"
};
const validExpectedOwnerContractRisk = {
  status: "missing_owner_contract",
  ownerContractAmountCents: "0",
  downstreamContractAmountCents: "5000000",
  excessAmountCents: "5000000",
  message: "项目尚未登记生效业主主合同，本次合同终审必须显式确认风险。",
  requiresExplicitConfirmation: true
} as const;

const validContractRouteBodies = [
  ["contract.create", ContractController, "create", 0, validContractDraft],
  ["contract.abandonDraft", ContractController, "abandonDraft", 1, {
    expectedRevision: 1,
    action: "delete_pristine_draft"
  }],
  ["contract.setAuthorization", ContractController, "setAuthorization", 2, {
    side: "first_party",
    expectedRevision: 1,
    required: false
  }],
  ["contract.reviewApproval", ContractController, "reviewApproval", 2, {
    decision: "approve",
    ...validContractReviewCoordinates
  }],
  ["contract.withdrawApproval", ContractController, "withdrawApproval", 2, {
    ...validContractReviewCoordinates
  }],
  ["contract.transferApproval", ContractController, "transferApproval", 2, { toUserId: "user-2" }],
  ["contract.delegateApproval", ContractController, "delegateApproval", 2, { toUserId: "user-2" }],
  ["contract.uploadMutuallySignedFinal", ContractController, "uploadMutuallySignedFinal", 2, {
    fileId: "file-final",
    sourceRevision: 1,
    firstPartySignedOrStamped: true,
    companySealCompleted: true,
    crossPageSealCompleted: true,
    signingDateCompleted: true,
    onlyPermittedSignatureChanges: true,
    documentOrderConfirmed: true
  }],
  ["contract.returnMutuallySignedFinal", ContractController, "returnMutuallySignedFinal", 2, {
    formalFileId: "formal-final",
    reason: "第三页扫描不清晰"
  }],
  ["contract.confirmMutuallySignedFinal", ContractController, "confirmMutuallySignedFinal", 2, {
    formalFileId: "formal-final",
    firstPartySignedOrStamped: true,
    companySealCompleted: true,
    crossPageSealCompleted: true,
    signingDateCompleted: true,
    onlyPermittedSignatureChanges: true,
    documentOrderConfirmed: true
  }],
  ["contract.invalidateSigningForMaterialChange", ContractController, "invalidateSigningForMaterialChange", 2, {
    expectedRevision: 4,
    expectedSealTaskId: "seal-task-1",
    expectedStatus: "in_seal",
    reason: "合同金额发生实质变化"
  }],
  ["contract.uploadArchiveFile", ContractController, "uploadArchiveFile", 2, { fileId: "file-1" }],
  [
    "contract.confirmArchiveFile",
    ContractController,
    "confirmArchiveFile",
    2,
    { archiveFileId: "archive-1", confirmationPassword: "current password" }
  ],
  ["contract.generatePdfArchive", ContractController, "generatePdfArchive", 2, {}]
] as const;

function contractBodyMetatype(
  controller: typeof ContractController | typeof ContractNumberRuleController,
  method: string,
  bodyIndex: number
) {
  const paramTypes = Reflect.getMetadata(
    "design:paramtypes",
    controller.prototype,
    method
  ) as RuntimeDto[] | undefined;
  return paramTypes?.[bodyIndex];
}

async function validateContractBody(
  controller: typeof ContractController | typeof ContractNumberRuleController,
  method: string,
  bodyIndex: number,
  value: unknown
) {
  const metatype = contractBodyMetatype(controller, method, bodyIndex);
  if (!metatype) throw new Error(`Missing body metatype for ${controller.name}.${method}`);
  return createApiValidationPipe().transform(value, {
    type: "body",
    metatype,
    data: undefined
  });
}

async function getContractValidationResponse(
  controller: typeof ContractController | typeof ContractNumberRuleController,
  method: string,
  bodyIndex: number,
  value: unknown,
  onValid?: (body: object) => unknown
) {
  try {
    const body = await validateContractBody(controller, method, bodyIndex, value);
    await onValid?.(body);
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    return (error as BadRequestException).getResponse() as Record<string, unknown>;
  }
  throw new Error(`Expected ${controller.name}.${method} validation to reject the request`);
}

describe("ContractController authorization wiring", () => {
  it.each(contractBodyRoutes)(
    "exposes a runtime DTO for %s",
    (_label, controller, method, bodyIndex) => {
      const metatype = contractBodyMetatype(controller, method, bodyIndex);

      expect(metatype).toBeDefined();
      expect(metatype).not.toBe(Object);
    }
  );

  it.each(validContractRouteBodies)(
    "transforms a valid %s body into its runtime DTO",
    async (_label, controller, method, bodyIndex, value) => {
      const result = await validateContractBody(controller, method, bodyIndex, value);
      const metatype = contractBodyMetatype(controller, method, bodyIndex);

      expect(result).toBeInstanceOf(metatype);
      expect(result).toEqual(value);
    }
  );

  it("保留合同领导自审原因和当前密码", async () => {
    const value = {
      decision: "approve",
      ...validContractReviewCoordinates,
      selfReviewReason: "项目紧急且由本人发起",
      confirmationPassword: "current-password"
    };

    await expect(validateContractBody(ContractController, "reviewApproval", 2, value)).resolves.toEqual(value);
  });

  it.each([
    ["expectedContractUpdatedAt", undefined, "缺少预期合同版本"],
    ["expectedContractUpdatedAt", "not-a-date", "预期合同版本格式不正确"],
    ["expectedApprovalInstanceId", undefined, "缺少预期审批实例"],
    ["expectedApprovalInstanceId", "   ", "预期审批实例不能为空白"],
    ["expectedNodeIndex", undefined, "预期审批节点必须是整数"],
    ["expectedNodeIndex", -1, "预期审批节点不能小于 0"],
    ["expectedApprovalUpdatedAt", undefined, "缺少预期审批版本"],
    ["expectedApprovalUpdatedAt", "not-a-date", "预期审批版本格式不正确"]
  ] as const)("拒绝合同审批坐标 %s 的非法值", async (field, value, message) => {
    const response = await getContractValidationResponse(
      ContractController,
      "reviewApproval",
      2,
      {
        decision: "approve",
        ...validContractReviewCoordinates,
        [field]: value
      }
    );

    expect(response.errors).toContain(message);
  });

  it.each([
    ["expectedContractUpdatedAt", undefined, "缺少预期合同版本"],
    ["expectedContractUpdatedAt", "not-a-date", "预期合同版本格式不正确"],
    ["expectedApprovalInstanceId", undefined, "缺少预期审批实例"],
    ["expectedApprovalInstanceId", "   ", "预期审批实例不能为空白"],
    ["expectedNodeIndex", undefined, "预期审批节点必须是整数"],
    ["expectedNodeIndex", -1, "预期审批节点不能小于 0"],
    ["expectedApprovalUpdatedAt", undefined, "缺少预期审批版本"],
    ["expectedApprovalUpdatedAt", "not-a-date", "预期审批版本格式不正确"]
  ] as const)("拒绝合同撤回坐标 %s 的非法值", async (field, value, message) => {
    const response = await getContractValidationResponse(
      ContractController,
      "withdrawApproval",
      2,
      {
        ...validContractReviewCoordinates,
        [field]: value
      }
    );

    expect(response.errors).toContain(message);
  });

  it("仅接受显式布尔值作为业主主合同终审风险确认", async () => {
    await expect(
      validateContractBody(ContractController, "reviewApproval", 2, {
        decision: "approve",
        ...validContractReviewCoordinates,
        ownerContractRiskConfirmed: true
      })
    ).resolves.toMatchObject({ ownerContractRiskConfirmed: true });

    for (const value of ["true", 1, null]) {
      const response = await getContractValidationResponse(
        ContractController,
        "reviewApproval",
        2,
        {
          decision: "approve",
          ...validContractReviewCoordinates,
          ownerContractRiskConfirmed: value
        }
      );
      expect(response.errors).toContain("业主主合同风险确认必须是布尔值");
    }
  });

  it("保留并验证业主主合同终审风险快照", async () => {
    const value = {
      decision: "approve",
      ...validContractReviewCoordinates,
      ownerContractRiskConfirmed: true,
      expectedOwnerContractRisk: validExpectedOwnerContractRisk
    };

    await expect(
      validateContractBody(ContractController, "reviewApproval", 2, value)
    ).resolves.toEqual(value);
  });

  it.each([
    ["status", "unknown", "预期业主主合同风险状态不正确"],
    ["ownerContractAmountCents", "01", "预期业主主合同金额必须按分填写为 0 或更大的整数"],
    ["downstreamContractAmountCents", 1, "预期对下合同金额格式不正确"],
    ["excessAmountCents", "-1", "预期超额金额必须按分填写为 0 或更大的整数"],
    ["message", "   ", "预期业主主合同风险提示不能为空"],
    ["requiresExplicitConfirmation", "true", "预期业主主合同风险确认要求必须是布尔值"]
  ] as const)("拒绝业主主合同风险快照字段 %s 的非法值", async (field, value, message) => {
    const response = await getContractValidationResponse(
      ContractController,
      "reviewApproval",
      2,
      {
        decision: "approve",
        ...validContractReviewCoordinates,
        ownerContractRiskConfirmed: true,
        expectedOwnerContractRisk: {
          ...validExpectedOwnerContractRisk,
          [field]: value
        }
      }
    );

    expect(response.errors).toContain(message);
  });

  it("拒绝缺少必填字段的业主主合同风险快照", async () => {
    const response = await getContractValidationResponse(
      ContractController,
      "reviewApproval",
      2,
      {
        decision: "approve",
        ...validContractReviewCoordinates,
        ownerContractRiskConfirmed: true,
        expectedOwnerContractRisk: {}
      }
    );

    expect(response.errors).toEqual(expect.arrayContaining([
      "预期业主主合同风险状态不正确",
      "缺少预期业主主合同风险提示",
      "预期业主主合同风险确认要求必须是布尔值"
    ]));
  });

  it.each([null, [], "risk"])("拒绝非对象的业主主合同风险快照: %p", async (snapshot) => {
    const response = await getContractValidationResponse(
      ContractController,
      "reviewApproval",
      2,
      {
        decision: "approve",
        ...validContractReviewCoordinates,
        ownerContractRiskConfirmed: true,
        expectedOwnerContractRisk: snapshot
      }
    );

    expect(response.errors).toContain("预期业主主合同风险必须是对象");
  });

  it("拒绝业主主合同风险快照中的未知字段", async () => {
    const response = await getContractValidationResponse(
      ContractController,
      "reviewApproval",
      2,
      {
        decision: "approve",
        ...validContractReviewCoordinates,
        ownerContractRiskConfirmed: true,
        expectedOwnerContractRisk: {
          ...validExpectedOwnerContractRisk,
          internalRisk: "TOP-SECRET"
        }
      }
    );

    expect(response.errors).toEqual([
      "提交内容包含系统暂不支持的字段，请刷新页面后重试"
    ]);
    expect(JSON.stringify(response)).not.toContain("TOP-SECRET");
  });

  it("按 Unicode code point 校验合同自审字段边界", async () => {
    const boundary = "❤️".repeat(250);
    await expect(
      validateContractBody(ContractController, "reviewApproval", 2, {
        decision: "approve",
        ...validContractReviewCoordinates,
        selfReviewReason: boundary,
        confirmationPassword: "❤️".repeat(128)
      })
    ).resolves.toBeDefined();

    const reasonResponse = await getContractValidationResponse(
      ContractController,
      "reviewApproval",
      2,
      {
        decision: "approve",
        ...validContractReviewCoordinates,
        selfReviewReason: `${boundary}原`
      }
    );
    expect(reasonResponse.errors).toContain("自审原因不能超过 500 个字符");

    const passwordResponse = await getContractValidationResponse(
      ContractController,
      "reviewApproval",
      2,
      {
        decision: "approve",
        ...validContractReviewCoordinates,
        confirmationPassword: `${"❤️".repeat(128)}密`
      }
    );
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
  ] as const)("拒绝合同自审字段 %s 的非法值", async (field, value, message) => {
    const response = await getContractValidationResponse(
      ContractController,
      "reviewApproval",
      2,
      { decision: "approve", ...validContractReviewCoordinates, [field]: value }
    );

    expect(response.errors).toContain(message);
    expect(JSON.stringify(response)).not.toContain("current-password");
  });

  it("拒绝合同审批未知字段且不回显当前密码", async () => {
    const response = await getContractValidationResponse(
      ContractController,
      "reviewApproval",
      2,
      {
        decision: "approve",
        ...validContractReviewCoordinates,
        selfReviewReason: "业务紧急",
        confirmationPassword: "current-password",
        internalSecret: "TOP-SECRET"
      }
    );

    expect(response.errors).toEqual(["提交内容包含系统暂不支持的字段，请刷新页面后重试"]);
    expect(JSON.stringify(response)).not.toContain("current-password");
    expect(JSON.stringify(response)).not.toContain("TOP-SECRET");
  });

  it.each(validContractRouteBodies)(
    "rejects unknown %s fields before the service can run",
    async (_label, controller, method, bodyIndex, value) => {
      const service = jest.fn();
      const response = await getContractValidationResponse(
        controller,
        method,
        bodyIndex,
        {
          ...value,
          internalSecret: "TOP-SECRET"
        },
        service
      );

      expect(service).not.toHaveBeenCalled();
      expect(response.errors).toEqual(["提交内容包含系统暂不支持的字段，请刷新页面后重试"]);
      expect(JSON.stringify(response)).not.toContain("TOP-SECRET");
    }
  );

  it("validates a contract draft through the reflected body metatype", async () => {
    const response = await getContractValidationResponse(
      ContractController,
      "create",
      0,
      {
        contractTypeKey: "material_purchase",
        businessTemplateVersionId: "template-version-1"
      }
    );

    expect(response.errors).toEqual(["项目编号不能为空"]);
  });

  it("keeps omitted payment stages compatible and transforms valid nested stages", async () => {
    const omitted = await validateContractBody(
      ContractController,
      "create",
      0,
      validContractDraft
    );
    const nested = await validateContractBody(ContractController, "create", 0, {
      ...validContractDraft,
      paymentStages: [validPaymentStage]
    });

    expect(omitted).toEqual(validContractDraft);
    expect((omitted as { paymentStages?: unknown }).paymentStages).toBeUndefined();
    expect((nested as { paymentStages: object[] }).paymentStages[0].constructor).not.toBe(Object);
    expect(nested).toEqual({ ...validContractDraft, paymentStages: [validPaymentStage] });
  });

  it.each([
    [[], "付款阶段至少要填写一条"],
    [null, "付款阶段必须是数组"],
    ["stages", "付款阶段必须是数组"],
    [{}, "付款阶段必须是数组"],
    [[123], "部分填写项格式不正确，请检查后重试"]
  ])("rejects an invalid payment stage container: %p", async (paymentStages, message) => {
    const response = await getContractValidationResponse(ContractController, "create", 0, {
      ...validContractDraft,
      paymentStages
    });

    expect(response.errors).toEqual([message]);
  });

  it("rejects unknown nested payment stage fields without exposing their values", async () => {
    const response = await getContractValidationResponse(ContractController, "create", 0, {
      ...validContractDraft,
      paymentStages: [{ ...validPaymentStage, internalSecret: "TOP-SECRET" }]
    });

    expect(response.errors).toEqual([
      "提交内容包含系统暂不支持的字段，请刷新页面后重试"
    ]);
    expect(JSON.stringify(response)).not.toContain("TOP-SECRET");
  });

  it.each([
    [{ stageType: "unsupported" }, "付款阶段类型不正确"],
    [{ basis: "unsupported" }, "付款依据不正确"],
    [{ triggerAnchor: "unsupported" }, "付款触发节点不正确"],
    [{ advanceDeductionMode: "unsupported" }, "预付款扣回方式不正确"]
  ])("rejects an invalid payment stage enum: %p", async (patch, message) => {
    const response = await getContractValidationResponse(ContractController, "create", 0, {
      ...validContractDraft,
      paymentStages: [{ ...validPaymentStage, ...patch }]
    });

    expect(response.errors).toContain(message);
  });

  it.each([
    [{ ratioBps: 10_001 }, "付款比例必须在 0 到 10000 之间"],
    [{ advanceDeductionRatioBps: -1 }, "预付款扣回比例必须在 0 到 10000 之间"],
    [{ advanceDeductionStartRatioBps: 10_001 }, "预付款起扣比例必须在 0 到 10000 之间"],
    [{ retentionBps: -1 }, "质保金比例必须在 0 到 10000 之间"],
    [{ dueDays: -1 }, "付款期限必须在 0 到 2147483647 天之间"],
    [{ fixedAmountCents: 100 }, "固定金额格式不正确"],
    [{ requiresInvoice: "true" }, "是否要求发票必须是布尔值"]
  ])("rejects an invalid payment stage scalar: %p", async (patch, message) => {
    const response = await getContractValidationResponse(ContractController, "create", 0, {
      ...validContractDraft,
      paymentStages: [{ ...validPaymentStage, ...patch }]
    });

    expect(response.errors).toEqual([message]);
  });

  it.each([
    ["ratioBps", 10_000, "付款比例必须是整数", "付款比例必须在 0 到 10000 之间"],
    [
      "advanceDeductionRatioBps",
      10_000,
      "预付款扣回比例必须是整数",
      "预付款扣回比例必须在 0 到 10000 之间"
    ],
    [
      "advanceDeductionStartRatioBps",
      10_000,
      "预付款起扣比例必须是整数",
      "预付款起扣比例必须在 0 到 10000 之间"
    ],
    ["retentionBps", 10_000, "质保金比例必须是整数", "质保金比例必须在 0 到 10000 之间"],
    [
      "dueDays",
      2_147_483_647,
      "付款期限必须是整数天",
      "付款期限必须在 0 到 2147483647 天之间"
    ]
  ] as const)(
    "enforces one precise integer boundary for payment-stage %s",
    async (field, max, typeMessage, rangeMessage) => {
      await expect(
        validateContractBody(ContractController, "create", 0, {
          ...validContractDraft,
          paymentStages: [{ ...validPaymentStage, [field]: max }]
        })
      ).resolves.toBeDefined();

      for (const [value, message] of [
        [max + 1, rangeMessage],
        [1e100, typeMessage],
        ["1", typeMessage],
        [null, typeMessage]
      ] as const) {
        const response = await getContractValidationResponse(ContractController, "create", 0, {
          ...validContractDraft,
          paymentStages: [{ ...validPaymentStage, [field]: value }]
        });
        expect(response.errors).toEqual([message]);
      }
    }
  );

  it("enforces the BIGINT storage boundary for a fixed payment amount", async () => {
    await expect(
      validateContractBody(ContractController, "create", 0, {
        ...validContractDraft,
        paymentStages: [{ ...validPaymentStage, fixedAmountCents: "9223372036854775807" }]
      })
    ).resolves.toBeDefined();

    const response = await getContractValidationResponse(ContractController, "create", 0, {
      ...validContractDraft,
      paymentStages: [{ ...validPaymentStage, fixedAmountCents: "9223372036854775808" }]
    });
    expect(response.errors).toEqual(["金额超出系统可保存范围"]);
  });

  it.each([
    ["reviewApproval", {
      decision: "unsupported",
      ...validContractReviewCoordinates
    }, "合同审批决定不正确"],
    ["transferApproval", { toUserId: "   " }, "请选择接收人"],
    ["uploadArchiveFile", { fileId: "   " }, "合同归档文件不能为空白"],
    ["generatePdfArchive", { templateKey: 123 }, "模板标识必须是文字"]
  ] as const)("rejects an invalid %s field with one precise error", async (method, value, message) => {
    const response = await getContractValidationResponse(
      ContractController,
      method,
      2,
      value
    );

    expect(response.errors).toEqual([message]);
  });

  it("rejects an invalid archive password without exposing submitted content", async () => {
    const response = await getContractValidationResponse(
      ContractController,
      "confirmArchiveFile",
      2,
      {
        archiveFileId: "archive-1",
        confirmationPassword: { secret: "TOP-SECRET" }
      }
    );

    expect(response.errors).toEqual(["当前登录密码必须是文字"]);
    expect(JSON.stringify(response)).not.toContain("TOP-SECRET");
  });

  it("is not publicly accessible (auth guard must run)", () => {
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, ContractController)).toBeFalsy();
  });

  it("ContractNumberRuleController is not publicly accessible (auth guard must run)", () => {
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, ContractNumberRuleController)).toBeFalsy();
  });

  it.each([
    ["create", "contract.create"],
    ["createCapability", "contract.create"],
    ["abandonDraft", "contract.draft.delete"],
    ["changeEligibility", "contract.create"],
    ["settlementCreateOptions", "settlement.create"],
    ["paymentCreateOptions", "payment.create"],
    ["checkReadiness", "contract.submit"],
    ["setAuthorization", "contract.submit"],
    ["authorizationReadiness", "contract.submit"],
    ["reviewApproval", "contract.approve"],
    ["transferApproval", "contract.approve"],
    ["delegateApproval", "contract.approve"],
    ["uploadMutuallySignedFinal", "contract.archive.final.upload"],
    ["uploadArchiveFile", "contract.archive.upload"],
    ["confirmArchiveFile", "contract.archive.confirm"],
    ["returnMutuallySignedFinal", "contract.archive.confirm"],
    ["confirmMutuallySignedFinal", "contract.archive.confirm"],
    ["generatePdfArchive", "contract.archive.upload"]
  ])("guards %s with the %s action", (method, action) => {
    const handler = (ContractController.prototype as unknown as Record<string, object>)[method];

    expect(Reflect.getMetadata(REQUIRED_PROJECT_ACTION_KEY, handler as object)).toBe(action);
  });

  it("removes permanently retired legacy write handlers from ContractController and ContractNumberRuleController", () => {
    for (const removed of [
      "approveGovernedSeal",
      "approveSeal",
      "completeGovernedSeal",
      "copyAbandonedDraft",
      "createChangeDraft",
      "remindApproval",
      "submitApproval",
      "uploadFormalApprovalFile"
    ]) {
      expect(ContractController.prototype).not.toHaveProperty(removed);
    }
    for (const removed of ["create", "update", "stop"]) {
      expect(ContractNumberRuleController.prototype).not.toHaveProperty(removed);
    }
  });

  it.each(["abandonDraft", "changeEligibility"])(
    "keeps %s on the PermissionGuard contractVersionId route coordinate",
    (method) => {
      const handler = (ContractController.prototype as unknown as Record<string, object>)[method];
      expect(Reflect.getMetadata(PATH_METADATA, handler)).toContain(":contractVersionId");
      expect(Reflect.getMetadata(PATH_METADATA, handler)).not.toContain(":effectiveVersionId");
    }
  );

  it.each([
    "invalidateSigningForMaterialChange"
  ])("lets %s reach exact frozen-handler service authorization", (method) => {
    const handler = (ContractController.prototype as unknown as Record<string, object>)[method];
    expect(Reflect.getMetadata(REQUIRED_PROJECT_ACTION_KEY, handler as object)).toBeUndefined();
  });

  it("allows the approval applicant to withdrawApproval without project approval action metadata", () => {
    expect(
      Reflect.getMetadata(REQUIRED_PROJECT_ACTION_KEY, ContractController.prototype.withdrawApproval)
    ).toBeUndefined();
  });

  it("guards contract list and detail with the shared ledger read policy", () => {
    const handler = ContractController.prototype.list;

    expect(Reflect.getMetadata(REQUIRED_POSITIONS_KEY, handler)).toEqual(LEDGER_READ_POSITION_KEYS);
    expect(Reflect.getMetadata(REQUIRED_POSITIONS_KEY, ContractController.prototype.detail))
      .toBeUndefined();
  });

  it("limits contract ledger export to the approved contract, finance and comprehensive positions", () => {
    expect(
      Reflect.getMetadata(REQUIRED_POSITIONS_KEY, ContractController.prototype.exportLedger)
    ).toEqual(CONTRACT_SETTLEMENT_LEDGER_EXPORT_ROLE_KEYS);
  });

  it("forwards visible project ids and the actor to contract ledger export", async () => {
    const contractRead = {
      exportLedger: jest.fn().mockResolvedValue({
        buffer: Buffer.from("xlsx"),
        fileName: "合同台账.xlsx"
      })
    };
    const projectVisibility = { visibleProjectIds: jest.fn().mockResolvedValue(["project-1"]) };
    const response = { set: jest.fn() };
    const controller = new ContractController(
      {} as never,
      contractRead as never,
      {} as never,
      projectVisibility as never
    );

    await controller.exportLedger({ id: "user-1" } as never, response);

    expect(projectVisibility.visibleProjectIds).toHaveBeenCalledWith("user-1");
    expect(contractRead.exportLedger).toHaveBeenCalledWith(["project-1"], "user-1");
    expect(response.set).toHaveBeenCalledWith(
      expect.objectContaining({
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      })
    );
  });

  it("delegates the legacy pristine-delete action to the aggregate cleanup service", async () => {
    const contracts = { abandonDraft: jest.fn() };
    const deletion = {
      deletePristineDraft: jest.fn().mockResolvedValue({
        contractVersionId: "version-1",
        status: "deleted"
      })
    };
    const controller = new ContractController(
      contracts as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      undefined,
      undefined,
      deletion as never
    );

    await expect(controller.abandonDraft(
      "version-1",
      { action: "delete_pristine_draft", expectedRevision: 7 },
      { id: "owner-1" } as never
    )).resolves.toEqual({
      contractVersionId: "version-1",
      status: "deleted"
    });
    expect(deletion.deletePristineDraft).toHaveBeenCalledWith(
      "version-1",
      "owner-1",
      { expectedRevision: 7 }
    );
    expect(contracts.abandonDraft).not.toHaveBeenCalled();
  });

  it("forwards visible project ids to contract detail reads", async () => {
    const contractRead = { getDetail: jest.fn().mockResolvedValue({ id: "contract-1" }) };
    const projectVisibility = { visibleProjectIds: jest.fn().mockResolvedValue(["project-1"]) };
    const controller = new ContractController(
      {} as never,
      contractRead as never,
      {} as never,
      projectVisibility as never
    );

    await controller.detail("HT-2026-009", { id: "user-1" } as never, "version-ended");

    expect(projectVisibility.visibleProjectIds).toHaveBeenCalledWith("user-1");
    expect(contractRead.getDetail).toHaveBeenCalledWith(
      "HT-2026-009",
      ["project-1"],
      "user-1",
      "version-ended"
    );
  });

  it("forwards numericProtocol header in exportLedger even when query is omitted (P2-8)", async () => {
    const contractRead = {
      exportLedger: jest.fn().mockResolvedValue({
        fileName: "contracts.xlsx",
        buffer: Buffer.from("xlsx")
      })
    };
    const projectVisibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["project-1"])
    };
    const controller = new ContractController(
      {} as never,
      contractRead as never,
      {} as never,
      projectVisibility as never
    );
    const response = { set: jest.fn() };

    await controller.exportLedger({ id: "user-1" } as never, response, undefined, "2");

    expect(contractRead.exportLedger).toHaveBeenCalledWith(
      ["project-1"],
      "user-1",
      undefined,
      "2"
    );
  });

  it.each(["formal_ledger", "my_drafts", "returned_for_revision", "ended"] as const)(
    "unlocks server-side filtering on lifecycleLedger for view=%s without requiring scope=formal_ledger",
    async (view) => {
      const contractRead = {
        lifecycleLedger: jest.fn().mockResolvedValue({
          rows: [],
          meta: { page: 1, pageSize: 20, total: 0, totalPages: 0 },
          summary: { formal_ledger: 0, my_drafts: 0, returned_for_revision: 0, ended: 0 }
        })
      };
      const projectVisibility = {
        visibleProjectIds: jest.fn().mockResolvedValue(["project-1", "project-2"])
      };
      const controller = new ContractController(
        {} as never,
        contractRead as never,
        {} as never,
        projectVisibility as never
      );

      await controller.lifecycleLedger(
        { id: "user-1" } as never,
        view,
        "1",
        "20",
        "2",
        {
          view,
          page: "1",
          pageSize: "20",
          keyword: " 钢材 ",
          projectId: " project-1 ",
          status: "draft",
          dateFrom: "2026-07-01",
          dateTo: "2026-07-31",
          sort: "updatedAt:asc"
        }
      );

      expect(contractRead.lifecycleLedger).toHaveBeenCalledWith(
        view,
        "1",
        "20",
        ["project-1", "project-2"],
        "user-1",
        "2",
        {
          query: {
            projectId: "project-1",
            dateFrom: "2026-07-01",
            dateTo: "2026-07-31",
            status: "draft",
            keyword: "钢材",
            sortField: "updatedAt",
            sortDirection: "asc"
          }
        }
      );
    }
  );

  it("rejects invalid date filters on non-formal lifecycleLedger views and preserves default unfiltered calls", async () => {
    const contractRead = {
      lifecycleLedger: jest.fn().mockResolvedValue({ rows: [], meta: {}, summary: {} })
    };
    const projectVisibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["project-1"])
    };
    const controller = new ContractController(
      {} as never,
      contractRead as never,
      {} as never,
      projectVisibility as never
    );

    await expect(
      controller.lifecycleLedger({ id: "user-1" } as never, "my_drafts", "1", "20", "2", {
        view: "my_drafts",
        dateFrom: "2026-13-01"
      })
    ).rejects.toThrow("开始日期须为 YYYY-MM-DD 日期");
    expect(contractRead.lifecycleLedger).not.toHaveBeenCalled();

    await controller.lifecycleLedger({ id: "user-1" } as never, "ended", "1", "20", "2", {
      view: "ended",
      keyword: "   "
    });
    expect(contractRead.lifecycleLedger).toHaveBeenCalledWith(
      "ended",
      "1",
      "20",
      ["project-1"],
      "user-1",
      "2"
    );
  });

  it("crops contract ledger export strictly to projects where the actor holds an export role (P1-8)", async () => {
    const contractRead = {
      exportLedger: jest.fn().mockResolvedValue({
        buffer: Buffer.from("xlsx"),
        fileName: "合同台账.xlsx"
      })
    };
    const projectVisibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["project-a", "project-b"]),
      effectiveRoleKeysByProject: jest.fn().mockResolvedValue(
        new Map([
          ["project-a", ["contract_staff"]],
          ["project-b", ["project_manager"]]
        ])
      )
    };
    const response = { set: jest.fn() };
    const controller = new ContractController(
      {} as never,
      contractRead as never,
      {} as never,
      projectVisibility as never
    );

    await controller.exportLedger({ id: "staff-1" } as never, response);
    expect(contractRead.exportLedger).toHaveBeenCalledWith(["project-a"], "staff-1");
  });

  it("forwards actorUserId and requiredAction to listCreateOptions for settlement and payment create options (P1-1)", async () => {
    const contractRead = {
      listCreateOptions: jest.fn().mockResolvedValue([])
    };
    const controller = new ContractController(
      {} as never,
      contractRead as never,
      {} as never,
      {} as never
    );

    await controller.settlementCreateOptions({ projectId: "project-a" }, { id: "user-1" } as never);
    expect(contractRead.listCreateOptions).toHaveBeenCalledWith("project-a", {
      actorUserId: "user-1",
      requiredAction: "settlement.create"
    });

    await controller.paymentCreateOptions({ projectId: "project-a" }, { id: "user-1" } as never);
    expect(contractRead.listCreateOptions).toHaveBeenLastCalledWith("project-a", {
      includeAffiliateFacts: true,
      actorUserId: "user-1",
      requiredAction: "payment.create"
    });
  });

  it("forwards POST /contracts/:contractVersionId/type-correction to ContractTypeCorrectionService and validates DTO", async () => {
    const typeCorrection = {
      correctType: jest.fn().mockResolvedValue({
        contractId: "c-1",
        contractVersionId: "v-1",
        contractTypeKey: "general_direct_payment",
        settlementMode: "direct_payment"
      })
    };
    const controller = new ContractController(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      typeCorrection as never
    );

    const validPayload = {
      targetContractTypeKey: "general_direct_payment" as const,
      reason: "原合同为免结算服务，录入误选其他合同",
      confirmationPassword: "pw"
    };
    const pipe = createApiValidationPipe();
    const paramTypes = Reflect.getMetadata(
      "design:paramtypes",
      ContractController.prototype,
      "correctEffectiveContractType"
    ) as RuntimeDto[];
    await expect(
      pipe.transform(validPayload, { type: "body", metatype: paramTypes[1] })
    ).resolves.toMatchObject(validPayload);
    await expect(
      pipe.transform(
        { ...validPayload, targetContractTypeKey: "material_purchase" },
        { type: "body", metatype: paramTypes[1] }
      )
    ).rejects.toThrow(BadRequestException);

    await controller.correctEffectiveContractType(
      "v-1",
      validPayload,
      { id: "director-1" } as never
    );
    expect(typeCorrection.correctType).toHaveBeenCalledWith(
      "v-1",
      "director-1",
      validPayload
    );
  });
});
