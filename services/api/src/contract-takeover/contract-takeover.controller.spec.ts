import "reflect-metadata";
import { BadRequestException } from "@nestjs/common";
import { HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS } from "@jiangkong/shared-domain";
import { REQUIRED_POSITIONS_KEY } from "../auth/decorators/require-positions.decorator";
import { REQUIRED_PROJECT_ACTION_KEY } from "../auth/decorators/require-project-role.decorator";
import { createApiValidationPipe } from "../validation/api-validation";
import { ContractTakeoverController } from "./contract-takeover.controller";

type RuntimeDto = new () => object;

const takeoverBodyRoutes = [
  ["reviewImportBatch", 2],
  ["applyBatchAbandonment", 2],
  ["create", 1],
  ["precheckImport", 1],
  ["createDraftsFromImport", 1],
  ["previewExcelImport", 1],
  ["applyExcelImport", 1],
  ["updateDraft", 2],
  ["saveContractFacts", 2],
  ["saveFinanceFacts", 2],
  ["confirmContractSide", 2],
  ["withdrawContractSideConfirmation", 2],
  ["confirmFinanceSide", 2],
  ["withdrawFinanceSideConfirmation", 2],
  ["abandonDraft", 2],
  ["attachEvidence", 2],
  ["attachHistoricalPaymentVoucher", 2],
  ["recordCorrection", 2],
  ["reviewCorrection", 3],
  ["submitCompanyEntityCorrection", 2],
  ["reviewCompanyEntityCorrection", 3],
  ["createTaxFactRevision", 2],
  ["updateTaxFactRevision", 3],
  ["reviewTaxFactsByFinance", 3],
  ["confirmTaxFactsByContract", 3],
  ["abandonTaxFactRevision", 3],
  ["returnForSupplement", 3],
  ["returnFinanceForSupplement", 3],
  ["confirmChangeBaseline", 3]
] as const;

const validTakeover = {
  code: "HT-LS-001",
  name: "历史材料合同",
  counterparty: "历史供应商",
  amountCents: "100000000",
  signedAt: "2026-01-10",
  takeoverLevel: "C",
  lifecycleStatus: "disputed"
} as const;

const validContractSideFacts = {
  idempotencyKey: "11111111-1111-4111-8111-111111111111",
  expectedRevision: 0,
  signedAt: "2026-01-10",
  performanceStatus: "performing",
  historicalSettledCents: "600000",
  settlementEvidenceSummary: "历史结算台账和双方确认资料齐全。",
  settlementEvidenceFileIds: ["file-1"],
  paymentTerms: {
    originalText: "按历史累计结算余额继续办理后续付款。",
    stages: [
      {
        name: "历史结算尾款",
        ratioBps: 10000,
        dueDays: 0,
        requiresInvoice: false,
        allowsEarlyPayment: false,
        allowsInstallments: true
      }
    ]
  },
  contractFacts: {
    contractNo: "HT-LS-001",
    contractName: "历史材料合同",
    contractTypeKey: "material_purchase",
    counterparty: "历史供应商",
    originalAmountCents: "100000000",
    settlementCutoffDate: "2026-06-30",
    zeroSettlementDeclared: false
  }
} as const;

const validFinanceSideFacts = {
  idempotencyKey: "22222222-2222-4222-8222-222222222222",
  expectedRevision: 0,
  basedOnContractRevision: 1,
  basedOnFinanceBasisRevision: 1,
  zeroPaymentDeclared: false,
  excessTreatment: "historical_advance",
  excessReason: "经核对属于历史预付款。",
  excessEvidenceFileIds: ["excess-file-1"],
  payments: [
    {
      rowKey: "row-1",
      amountCents: "100000",
      paidAt: "2026-02-01",
      payerName: "项目公司",
      payeeName: "历史供应商",
      bankReference: "BANK-001",
      paymentMethod: "bank_transfer",
      note: "历史实付",
      voucherFileIds: ["voucher-file-1"]
    }
  ]
} as const;

const validContractSideConfirmation = {
  idempotencyKey: "33333333-3333-4333-8333-333333333333",
  expectedRevision: 1,
  currentPassword: "not-a-real-password"
} as const;

const validFinanceSideConfirmation = {
  ...validContractSideConfirmation,
  basedOnContractRevision: 1,
  basedOnFinanceBasisRevision: 1
} as const;

const validSideConfirmationWithdrawal = {
  idempotencyKey: "44444444-4444-4444-8444-444444444444",
  expectedRevision: 1,
  currentPassword: "not-a-real-password",
  reason: "发现资料仍需核对。"
} as const;

const validImportRow = {
  rowNo: 1,
  code: "HT-LS-001",
  name: "历史材料合同",
  counterparty: "历史供应商",
  amountCents: "100000000",
  signedAt: "2026-01-10",
  takeoverLevel: "C",
  lifecycleStatus: "disputed",
  excelDynamicBusinessColumn: "保留原始列"
};

const validTakeoverRouteBodies = [
  [
    "reviewImportBatch",
    2,
    {
      status: "limited_accepted",
      reviewComment: "资料缺口已确认",
      acceptanceConclusion: "允许受限接管"
    }
  ],
  ["create", 1, validTakeover],
  ["precheckImport", 1, { rows: [validImportRow] }],
  ["previewExcelImport", 1, { fileId: "file-1" }],
  [
    "applyExcelImport",
    1,
    {
      fileId: "file-1",
      fileSha256: "sha256-value",
      importFingerprint: "fingerprint",
      takeoverCutoffDate: "2026-07-10",
      responsibleUserId: "director-1",
      reviewComment: "完成批次复核",
      acceptanceConclusion: "待主管确认后接管"
    }
  ],
  [
    "createDraftsFromImport",
    1,
    {
      rows: [validImportRow],
      takeoverCutoffDate: "2026-07-10",
      responsibleUserId: "director-1",
      reviewComment: "完成批次复核",
      acceptanceConclusion: "待主管确认后接管"
    }
  ],
  ["updateDraft", 2, validTakeover],
  ["saveContractFacts", 2, validContractSideFacts],
  ["saveFinanceFacts", 2, validFinanceSideFacts],
  ["confirmContractSide", 2, validContractSideConfirmation],
  [
    "withdrawContractSideConfirmation",
    2,
    validSideConfirmationWithdrawal
  ],
  ["confirmFinanceSide", 2, validFinanceSideConfirmation],
  [
    "withdrawFinanceSideConfirmation",
    2,
    validSideConfirmationWithdrawal
  ],
  ["attachEvidence", 2, { fileId: "file-1", purpose: "historical_contract_scan" }],
  ["attachHistoricalPaymentVoucher", 2, { fileId: "file-1" }],
  [
    "recordCorrection",
    2,
    {
      correctionScope: "abnormal_overpay",
      correctionOperation: "correction",
      targetRevision: 2,
      targetBalanceRevision: 1,
      deltaCents: "-1",
      reason: "异常超付款项已退回",
      responsibleUserId: "finance-1",
      attachmentFileId: "file-1",
      applicationIdempotencyKey:
        "11111111-1111-4111-8111-111111111111",
      currentPassword: "current password"
    }
  ],
  [
    "reviewCorrection",
    3,
    {
      decision: "apply",
      reviewComment: "退款依据核验无误",
      currentPassword: "current password"
    }
  ],
  [
    "submitCompanyEntityCorrection",
    2,
    {
      targetCompanyEntityId: "entity-2",
      reason: "原主体匹配错误",
      responsibleUserId: "contract-user",
      attachmentFileId: "file-1",
      currentPassword: "current password"
    }
  ],
  [
    "reviewCompanyEntityCorrection",
    3,
    {
      decision: "approve",
      currentPassword: "current password",
      comment: "主体资料核对无误"
    }
  ],
  [
    "createTaxFactRevision",
    2,
    {
      kind: "supplement",
      invoiceType: "vat_special",
      taxMode: "single_rate",
      defaultTaxRatePercent: "13",
      source: "business_finance_confirmation",
      confirmationExplanation: "合同部与财务部已核对原合同"
    }
  ],
  [
    "updateTaxFactRevision",
    3,
    {
      kind: "supplement",
      invoiceType: "vat_general",
      taxMode: "single_rate",
      defaultTaxRatePercent: "3",
      source: "contract_document",
      evidenceFileId: "file-1"
    }
  ],
  ["reviewTaxFactsByFinance", 3, { decision: "approve", comment: "税务事实一致" }],
  ["confirmTaxFactsByContract", 3, { decision: "approve", comment: "合同事实确认" }],
  ["applyBatchAbandonment", 2, {
    previewHash: "a".repeat(64),
    reason: "整批录入错误"
  }],
  ["abandonDraft", 2, {
    expectedUpdatedAt: "2026-07-19T00:00:00.000Z",
    action: "delete_pristine_draft"
  }],
  ["abandonTaxFactRevision", 3, {
    expectedUpdatedAt: "2026-07-19T00:00:00.000Z",
    action: "delete_pristine_draft"
  }],
  ["returnForSupplement", 3, { reason: "缺少历史付款凭证，请补齐后重新提交" }],
  ["returnFinanceForSupplement", 3, { reason: "历史实付金额与凭证不一致，请制单人核对" }],
  ["confirmChangeBaseline", 3, {
    originalSignedAmountCents: "100000000",
    preTakeoverPositiveIncreaseCents: "5000000",
    currentPassword: "current password"
  }]
] as const;

function takeoverBodyMetatype(method: string, bodyIndex: number) {
  const paramTypes = Reflect.getMetadata(
    "design:paramtypes",
    ContractTakeoverController.prototype,
    method
  ) as RuntimeDto[] | undefined;
  return paramTypes?.[bodyIndex];
}

async function validateTakeoverBody(method: string, bodyIndex: number, value: unknown) {
  const metatype = takeoverBodyMetatype(method, bodyIndex);
  if (!metatype) throw new Error(`Missing takeover body metatype for ${method}`);
  return createApiValidationPipe().transform(value, {
    type: "body",
    metatype,
    data: undefined
  });
}

async function getTakeoverValidationResponse(
  method: string,
  bodyIndex: number,
  value: unknown,
  onValid?: (body: object) => unknown
) {
  try {
    const body = await validateTakeoverBody(method, bodyIndex, value);
    await onValid?.(body);
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    return (error as BadRequestException).getResponse() as Record<string, unknown>;
  }
  throw new Error(`Expected ${method} validation to reject the request`);
}

describe("ContractTakeoverController", () => {
  function expectProjectAction(handler: object, action: string) {
    expect(Reflect.getMetadata(REQUIRED_PROJECT_ACTION_KEY, handler)).toBe(action);
  }

  it.each([
    ["list"],
    ["capability"],
    ["detail"],
    ["listTaxFactRevisions"],
    ["exportLedger"],
    ["exportDetail"]
  ] as const)("allows the approved read-only positions to use %s", (method) => {
    expect(
      Reflect.getMetadata(
        REQUIRED_POSITIONS_KEY,
        ContractTakeoverController.prototype[method]
      )
    ).toEqual(HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS);
  });

  it.each([
    [
      ["contract_staff"],
      [
        "create_takeover",
        "precheck_import",
        "create_import_drafts",
        "preview_excel_import",
        "apply_excel_import",
        "preview_batch_abandonment",
        "apply_batch_abandonment",
        "upload_takeover_file",
        "update_takeover",
        "abandon_takeover",
        "submit_review",
        "attach_contract_evidence",
        "save_contract_side",
        "submit_correction",
        "submit_company_entity_correction",
        "create_tax_fact_revision",
        "update_tax_fact_revision",
        "submit_tax_fact_finance_review",
        "abandon_tax_fact_revision"
      ]
    ],
    [
      ["contract_director"],
      [
        "create_takeover",
        "precheck_import",
        "create_import_drafts",
        "preview_excel_import",
        "apply_excel_import",
        "preview_batch_abandonment",
        "apply_batch_abandonment",
        "review_import_batch",
        "upload_takeover_file",
        "update_takeover",
        "abandon_takeover",
        "submit_review",
        "register_handover",
        "return_for_supplement",
        "confirm_change_baseline",
        "attach_contract_evidence",
        "save_contract_side",
        "confirm_contract_side",
        "withdraw_contract_side_confirmation",
        "withdraw_finance_side_confirmation",
        "submit_correction",
        "review_correction",
        "submit_company_entity_correction",
        "review_company_entity_correction",
        "confirm_tax_fact_by_contract"
      ]
    ],
    [
      ["finance_staff"],
      []
    ],
    [
      ["finance_accountant"],
      []
    ],
    [
      ["finance_director"],
      [
        "upload_takeover_file",
        "return_finance_for_supplement",
        "attach_payment_voucher",
        "save_finance_side",
        "confirm_finance_side",
        "withdraw_contract_side_confirmation",
        "withdraw_finance_side_confirmation",
        "submit_correction",
        "review_correction",
        "review_tax_fact_by_finance"
      ]
    ],
    [["comprehensive_director"], []]
  ] as const)(
    "derives project capability actions from effective roles %j",
    async (roleKeys, expectedActions) => {
      const effectiveRoleKeys = jest.fn().mockResolvedValue([...roleKeys]);
      const controller = Object.assign(
        Object.create(ContractTakeoverController.prototype),
        { projectVisibility: { effectiveRoleKeys } }
      ) as ContractTakeoverController & {
        capability: (
          projectId: string,
          user: { id: string }
        ) => Promise<{ projectId: string; availableActions: string[] }>;
      };

      await expect(
        controller.capability("project-1", { id: "user-1" })
      ).resolves.toEqual({
        projectId: "project-1",
        availableActions: expectedActions
      });
      expect(effectiveRoleKeys).toHaveBeenCalledWith("user-1", "project-1");
    }
  );

  it.each([
    ["createTaxFactRevision", "contract.tax_fact.supplement"],
    ["updateTaxFactRevision", "contract.tax_fact.supplement"],
    ["submitTaxFactFinanceReview", "contract.tax_fact.supplement"],
    ["reviewTaxFactsByFinance", "contract.tax_fact.finance_review"],
    ["confirmTaxFactsByContract", "contract.tax_fact.confirm"]
  ])("protects %s with %s", (method, action) => {
    expectProjectAction(
      ContractTakeoverController.prototype[
        method as keyof ContractTakeoverController
      ] as object,
      action
    );
  });

  it("protects side-specific evidence attachments with their department actions", () => {
    expectProjectAction(
      ContractTakeoverController.prototype.uploadPrivateFile,
      "contract.takeover.file.upload"
    );
    expectProjectAction(
      ContractTakeoverController.prototype.attachEvidence,
      "contract.takeover.contract_facts.edit"
    );
    expectProjectAction(
      ContractTakeoverController.prototype.attachHistoricalPaymentVoucher,
      "contract.takeover.payment_evidence.upload"
    );
  });

  it("protects contract-side aggregate save with contract fact editing", () => {
    expectProjectAction(
      ContractTakeoverController.prototype.saveContractFacts,
      "contract.takeover.contract_facts.edit"
    );
  });

  it("protects finance-side aggregate save with finance fact editing", () => {
    expectProjectAction(
      ContractTakeoverController.prototype.saveFinanceFacts,
      "contract.takeover.finance_facts.edit"
    );
  });

  it("protects side confirmation and withdrawal with split department actions", () => {
    expectProjectAction(
      ContractTakeoverController.prototype.confirmContractSide,
      "contract.takeover.contract_facts.confirm"
    );
    expectProjectAction(
      ContractTakeoverController.prototype.confirmFinanceSide,
      "contract.takeover.finance_facts.confirm"
    );
    expectProjectAction(
      ContractTakeoverController.prototype.withdrawContractSideConfirmation,
      "contract.takeover.confirmation.withdraw"
    );
    expectProjectAction(
      ContractTakeoverController.prototype.withdrawFinanceSideConfirmation,
      "contract.takeover.confirmation.withdraw"
    );
  });

  it.each(takeoverBodyRoutes)("exposes a runtime DTO for %s", (method, bodyIndex) => {
    const metatype = takeoverBodyMetatype(method, bodyIndex);

    expect(metatype).toBeDefined();
    expect(metatype).not.toBe(Object);
  });

  it.each(validTakeoverRouteBodies)(
    "transforms a valid %s body into its runtime DTO",
    async (method, bodyIndex, value) => {
      const result = await validateTakeoverBody(method, bodyIndex, value);
      const metatype = takeoverBodyMetatype(method, bodyIndex);

      expect(result).toBeInstanceOf(metatype);
      expect(result).toEqual(value);
    }
  );

  it.each(validTakeoverRouteBodies)(
    "rejects an unknown top-level %s field before the service can run",
    async (method, bodyIndex, value) => {
      const service = jest.fn();
      const response = await getTakeoverValidationResponse(
        method,
        bodyIndex,
        { ...value, internalSecret: "TOP-SECRET" },
        service
      );

      expect(service).not.toHaveBeenCalled();
      expect(response.errors).toEqual(["提交内容包含系统暂不支持的字段，请刷新页面后重试"]);
      expect(JSON.stringify(response)).not.toContain("TOP-SECRET");
    }
  );

  it("validates takeover creation through the reflected body metatype", async () => {
    const response = await getTakeoverValidationResponse("create", 1, {
      name: "历史合同",
      counterparty: "供应商"
    });

    expect(response.errors).toContain("请填写合同编号");
  });

  it("keeps takeover updates complete instead of treating them as partial patches", async () => {
    const response = await getTakeoverValidationResponse("updateDraft", 2, {
      name: "不完整更新"
    });

    expect(response.errors).toContain("请填写合同编号");
  });

  it.each([
    ["signedAt", "2026-02-30", "签订日期必须按 YYYY-MM-DD 填写且日期必须有效"],
    ["signedAt", "2026-01-10T00:00:00.000Z", "签订日期必须按 YYYY-MM-DD 填写且日期必须有效"],
    ["takeoverCutoffDate", "2026-02-30", "接管截止日必须按 YYYY-MM-DD 填写且日期必须有效"],
    ["takeoverCutoffDate", "2026-07-10T00:00:00.000Z", "接管截止日必须按 YYYY-MM-DD 填写且日期必须有效"]
  ])("rejects invalid date-only %s=%s", async (field, value, message) => {
    const response = await getTakeoverValidationResponse("create", 1, {
      ...validTakeover,
      [field]: value
    });

    expect(response.errors).toEqual([message]);
  });

  it.each([
    [null, "接管截止日必须是文字"],
    [123, "接管截止日必须是文字"],
    ["", "接管截止日不能为空白"],
    ["   ", "接管截止日不能为空白"],
    ["2026-02-30", "接管截止日必须按 YYYY-MM-DD 填写且日期必须有效"],
    ["2026-07-10T00:00:00.000Z", "接管截止日必须按 YYYY-MM-DD 填写且日期必须有效"]
  ])("returns one precise optional cutoff error for %p", async (value, message) => {
    for (const [method, body] of [
      ["create", { ...validTakeover, takeoverCutoffDate: value }],
      ["precheckImport", { rows: [validImportRow], takeoverCutoffDate: value }]
    ] as const) {
      const response = await getTakeoverValidationResponse(
        method,
        method === "create" ? 1 : 1,
        body
      );
      expect(response.errors).toEqual([message]);
    }
  });

  it.each(["amountCents", "historicalSettledCents", "historicalApprovalPendingPaymentCents", "historicalApprovedPendingPaymentCents", "historicalPaidCents", "historicalProxyPaidCents", "historicalAdvancePaidCents", "historicalAdvanceDeductedCents", "historicalRetentionWithheldCents", "historicalRetentionReleasedCents", "otherConfirmedOccupancyCents"])(
    "rejects a non-canonical takeover money field: %s",
    async (field) => {
      const response = await getTakeoverValidationResponse("create", 1, {
        ...validTakeover,
        [field]: "1.0"
      });

      expect(response.errors).toHaveLength(1);
      expect((response.errors as string[])[0]).toContain("必须按分填写为 0 或更大的整数");
    }
  );

  it.each(["amountCents", "historicalSettledCents", "historicalApprovalPendingPaymentCents", "historicalApprovedPendingPaymentCents", "historicalPaidCents", "historicalProxyPaidCents", "historicalAdvancePaidCents", "historicalAdvanceDeductedCents", "historicalRetentionWithheldCents", "historicalRetentionReleasedCents", "otherConfirmedOccupancyCents"])(
    "enforces the BIGINT storage boundary for takeover money field: %s",
    async (field) => {
      await expect(
        validateTakeoverBody("create", 1, {
          ...validTakeover,
          [field]: "9223372036854775807"
        })
      ).resolves.toBeDefined();

      const response = await getTakeoverValidationResponse("create", 1, {
        ...validTakeover,
        [field]: "9223372036854775808"
      });
      expect(response.errors).toEqual(["金额超出系统可保存范围"]);
    }
  );

  it.each([
    [{ takeoverLevel: "D" }, "接管等级不在系统支持范围内"],
    [{ lifecycleStatus: "unknown" }, "履约状态不在系统支持范围内"]
  ])("rejects an invalid takeover enum: %p", async (patch, message) => {
    const response = await getTakeoverValidationResponse("create", 1, {
      ...validTakeover,
      ...patch
    });

    expect(response.errors).toEqual([message]);
  });

  it("requires review facts before accepting a limited import batch", async () => {
    const response = await getTakeoverValidationResponse("reviewImportBatch", 2, {
      status: "limited_accepted",
      reviewComment: "   "
    });

    expect(response.errors).toEqual(
      expect.arrayContaining([
        "请填写批次复核意见后再提交复核结果",
        "请填写批次验收结论后再提交复核结果"
      ])
    );
  });

  it("requires batch facts only when generating drafts, not during pure precheck", async () => {
    await expect(
      validateTakeoverBody("precheckImport", 1, { rows: [validImportRow] })
    ).resolves.toEqual({ rows: [validImportRow] });

    const response = await getTakeoverValidationResponse("createDraftsFromImport", 1, {
      rows: [validImportRow]
    });

    expect(response.errors).toEqual(
      expect.arrayContaining([
        "请填写接管截止日后再生成接管草稿",
        "请填写接管责任人后再生成接管草稿",
        "请填写批次复核意见后再生成接管草稿",
        "请填写批次验收结论后再生成接管草稿"
      ])
    );
  });

  it.each([
    ["attachEvidence", 2, { fileId: "file-1", purpose: "unknown" }, "接管资料类型不正确"],
    [
      "recordCorrection",
      2,
      {
        correctionScope: "unknown",
        correctionOperation: "correction",
        targetRevision: 2,
        deltaCents: "-1",
        reason: "更正",
        responsibleUserId: "finance-1",
        attachmentFileId: "file-1",
        applicationIdempotencyKey:
          "11111111-1111-4111-8111-111111111111",
        currentPassword: "password"
      },
      "历史更正范围不正确"
    ]
  ] as const)("rejects an invalid %s enum", async (method, bodyIndex, value, message) => {
    const response = await getTakeoverValidationResponse(method, bodyIndex, value);

    expect(response.errors).toEqual([message]);
  });

  it("requires a current password before reviewing a company entity correction", async () => {
    const response = await getTakeoverValidationResponse(
      "reviewCompanyEntityCorrection",
      3,
      { decision: "reject", currentPassword: "", comment: "依据不足" }
    );

    expect(response.errors).toEqual(["请填写当前登录密码后再处理主体更正"]);
  });

  it("protects create and submit with contract staff project roles", () => {
    expectProjectAction(ContractTakeoverController.prototype.create, "contract.create");
    expectProjectAction(
      ContractTakeoverController.prototype.listCompanyEntityCandidates,
      "contract.create"
    );
    expectProjectAction(ContractTakeoverController.prototype.listImportBatches, "contract.create");
    expectProjectAction(ContractTakeoverController.prototype.updateDraft, "contract.create");
    expectProjectAction(ContractTakeoverController.prototype.precheckImport, "contract.create");
    expectProjectAction(ContractTakeoverController.prototype.createDraftsFromImport, "contract.create");
    expectProjectAction(ContractTakeoverController.prototype.exportImportTemplate, "contract.create");
    expectProjectAction(ContractTakeoverController.prototype.previewExcelImport, "contract.create");
    expectProjectAction(ContractTakeoverController.prototype.applyExcelImport, "contract.create");
    expectProjectAction(
      ContractTakeoverController.prototype.submitCompanyEntityCorrection,
      "contract.create"
    );
    expectProjectAction(ContractTakeoverController.prototype.submitReview, "contract.submit");
  });

  it("does not reuse read-only access for any takeover write endpoint", () => {
    for (const method of [
      "create",
      "updateDraft",
      "saveContractFacts",
      "saveFinanceFacts",
      "confirmContractSide",
      "withdrawContractSideConfirmation",
      "confirmFinanceSide",
      "withdrawFinanceSideConfirmation",
      "previewExcelImport",
      "applyExcelImport",
      "uploadPrivateFile",
      "attachEvidence",
      "recordCorrection",
      "reviewCorrection",
      "submitCompanyEntityCorrection",
      "reviewCompanyEntityCorrection",
      "createTaxFactRevision",
      "updateTaxFactRevision",
      "submitTaxFactFinanceReview",
      "reviewTaxFactsByFinance",
      "confirmTaxFactsByContract",
      "submitReview",
      "returnForSupplement",
      "confirmChangeBaseline"
    ] as const) {
      expect(
        Reflect.getMetadata(
          REQUIRED_POSITIONS_KEY,
          ContractTakeoverController.prototype[method]
        )
      ).toBeUndefined();
    }
  });

  it("protects confirmation with contract archive confirmation role", () => {
    expectProjectAction(
      ContractTakeoverController.prototype.reviewImportBatch,
      "contract.archive.confirm"
    );
    expectProjectAction(
      ContractTakeoverController.prototype.returnForSupplement,
      "contract.archive.confirm"
    );
    expect(ContractTakeoverController.prototype).not.toHaveProperty("confirm");
    expectProjectAction(
      ContractTakeoverController.prototype.reviewCompanyEntityCorrection,
      "contract.archive.confirm"
    );
    expectProjectAction(
      ContractTakeoverController.prototype.confirmChangeBaseline,
      "contract.archive.confirm"
    );
  });

  it("protects correction submission and supervisor review with split actions", () => {
    expectProjectAction(
      ContractTakeoverController.prototype.recordCorrection,
      "contract.takeover.correction.submit"
    );
    expectProjectAction(
      ContractTakeoverController.prototype.reviewCorrection,
      "contract.takeover.correction.review"
    );
  });

  it("seals all legacy write routes with 410 GoneException while keeping read-only routes active", () => {
    const controller = new ContractTakeoverController(
      { detail: jest.fn().mockResolvedValue({ id: "tk-1" }) } as never,
      { effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_director"]) } as never,
      undefined,
      { list: jest.fn().mockResolvedValue({ current: null, revisions: [] }) } as never,
      undefined
    );

    const legacyWriteCalls: Array<() => unknown> = [
      () => controller.create("p1", {} as never, { id: "u1" } as never),
      () => controller.updateDraft("p1", "t1", {} as never, { id: "u1" } as never),
      () => controller.saveContractFacts("p1", "t1", {} as never, { id: "u1" } as never),
      () => controller.saveFinanceFacts("p1", "t1", {} as never, { id: "u1" } as never),
      () => controller.confirmContractSide("p1", "t1", {} as never, { id: "u1" } as never),
      () => controller.confirmFinanceSide("p1", "t1", {} as never, { id: "u1" } as never),
      () => controller.submitReview("p1", "t1", { id: "u1" } as never),
      () => controller.applyExcelImport("p1", {} as never, { id: "u1" } as never),
      () => controller.createTaxFactRevision("p1", "t1", {} as never, { id: "u1" } as never),
      () => controller.registerHandover("p1", "t1", {} as never, { id: "u1" } as never),
      () => controller.recordCorrection("p1", "t1", {} as never, { id: "u1" } as never),
      () => controller.reviewCorrection("p1", "t1", "c1", {} as never, { id: "u1" } as never)
    ];

    for (const invoke of legacyWriteCalls) {
      expect(invoke).toThrow("旧版历史合同接管写入入口已停用");
    }

    // Read-only routes remain functional
    expect(controller.detail("p1", "t1", { id: "u1" } as never)).resolves.toEqual({ id: "tk-1" });
    expect(controller.listTaxFactRevisions("p1", "t1", { id: "u1" } as never)).resolves.toEqual({
      current: null,
      revisions: []
    });
  });
});
